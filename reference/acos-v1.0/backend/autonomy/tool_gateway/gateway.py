import hashlib
import json
import uuid
from typing import Any, Callable, Optional
from pydantic import BaseModel
from backend.autonomy.approvals.service import ApprovalService
from backend.autonomy.budget_controller.controller import BudgetController
from backend.autonomy.policy_engine.engine import PolicyEngine
from backend.autonomy.registry.agent_registry import AgentRegistry
from backend.core.db.database import Database, db as default_db
from backend.core.errors.exceptions import (
    ApprovalRequiredError,
    AuthorizationDeniedError,
    TenantIsolationError,
)
from backend.core.events.outbox import record_audit_event
from backend.core.identity.auth import AuthContext


class ToolCallRequest(BaseModel):
    tool_name: str
    tool_version: str = "1.0"
    actor_id: str
    workflow_id: Optional[str] = None
    idempotency_key: Optional[str] = None
    arguments: dict[str, Any] = {}
    approval_id: Optional[str] = None
    estimated_cost_usd: float = 0.01


class ToolGateway:
    def __init__(
        self,
        *,
        registry: Optional[AgentRegistry] = None,
        policy_engine: Optional[PolicyEngine] = None,
        approvals: Optional[ApprovalService] = None,
        budgets: Optional[BudgetController] = None,
        database: Optional[Database] = None,
    ):
        self.db = database or default_db
        self.registry = registry or AgentRegistry(database=self.db)
        self.policy_engine = policy_engine or PolicyEngine()
        self.approvals = approvals or ApprovalService(database=self.db)
        self.budgets = budgets or BudgetController(database=self.db)
        self._handlers: dict[str, Callable[[AuthContext, dict[str, Any]], dict[str, Any]]] = {}

    def register_tool(self, tool_name: str, handler: Callable[[AuthContext, dict[str, Any]], dict[str, Any]]) -> None:
        self._handlers[tool_name] = handler

    def execute(self, auth: AuthContext, req: ToolCallRequest) -> dict[str, Any]:
        corr_id = str(uuid.uuid4())

        # 1. Validate tool schema / registration
        if req.tool_name not in self._handlers:
            raise AuthorizationDeniedError(f"Unknown or unregistered tool '{req.tool_name}'.")

        # 2. Verify authenticated actor
        agent = self.registry.get(req.actor_id)
        if not agent:
            raise AuthorizationDeniedError(f"Unknown agent '{req.actor_id}'.")

        # 3. Resolve tenant and resource ownership (never trust LLM-supplied tenant_id)
        arg_tenant = req.arguments.get("organization_id")
        if auth.organization_id and arg_tenant and arg_tenant != auth.organization_id:
            record_audit_event(
                actor_type=auth.actor_type,
                actor_id=req.actor_id,
                action=req.tool_name,
                resource_type="tenant",
                resource_id=str(arg_tenant),
                decision="DENY_CROSS_TENANT",
                correlation_id=corr_id,
                organization_id=auth.organization_id,
                database=self.db,
            )
            raise TenantIsolationError("Cross-tenant access attempt denied.")

        # 4-7. Check capability, risk, and business policy
        decision = self.policy_engine.evaluate(
            agent=agent,
            action=req.tool_name,
            arguments=req.arguments,
            is_founder=auth.is_founder,
        )
        if not decision.allowed:
            record_audit_event(
                actor_type=auth.actor_type,
                actor_id=req.actor_id,
                action=req.tool_name,
                resource_type="tool",
                resource_id=req.tool_name,
                decision="DENY",
                correlation_id=corr_id,
                organization_id=auth.organization_id,
                metadata={"reason": decision.reason, "risk": decision.risk_level},
                database=self.db,
            )
            raise AuthorizationDeniedError(decision.reason)

        # 6. Check budget limits
        self.budgets.check_and_reserve(
            scope_type="agent",
            scope_id=agent.id,
            estimated_cost=req.estimated_cost_usd,
            limit_override=agent.budget.max_daily_cost_usd,
        )

        # 8. Human approval gate & revalidation
        resource_ref = str(req.arguments.get("resource_ref", req.tool_name))
        if decision.requires_approval:
            if not req.approval_id:
                approval_id = self.approvals.request_approval(
                    organization_id=auth.organization_id,
                    action_type=req.tool_name,
                    resource_ref=resource_ref,
                    requested_by=req.actor_id,
                    payload=req.arguments,
                )
                record_audit_event(
                    actor_type=auth.actor_type,
                    actor_id=req.actor_id,
                    action=req.tool_name,
                    resource_type="approval",
                    resource_id=approval_id,
                    decision="REQUIRES_APPROVAL",
                    correlation_id=corr_id,
                    organization_id=auth.organization_id,
                    database=self.db,
                )
                raise ApprovalRequiredError(decision.reason, approval_id=approval_id)

            if not self.approvals.validate_and_consume(
                approval_id=req.approval_id,
                action_type=req.tool_name,
                resource_ref=resource_ref,
                payload=req.arguments,
            ):
                raise AuthorizationDeniedError("Invalid, expired, or payload-mismatched approval.")

        # Idempotency check
        if req.idempotency_key:
            with self.db.connect() as conn:
                existing = conn.execute(
                    "SELECT response_payload FROM idempotency_keys WHERE key = ?",
                    (req.idempotency_key,),
                ).fetchone()
                if existing and existing["response_payload"]:
                    return json.loads(existing["response_payload"])

        # 9. Execute typed tool
        result = self._handlers[req.tool_name](auth, req.arguments)

        if req.idempotency_key:
            with self.db.transaction() as conn:
                conn.execute(
                    "INSERT OR IGNORE INTO idempotency_keys (key, scope, response_payload) VALUES (?, ?, ?)",
                    (req.idempotency_key, req.tool_name, json.dumps(result)),
                )

        # 10. Record tool execution & audit event
        args_hash = hashlib.sha256(json.dumps(req.arguments, sort_keys=True).encode()).hexdigest()
        with self.db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO tool_executions (
                    id, organization_id, agent_id, workflow_id, tool_name,
                    idempotency_key, risk_level, decision, arguments_hash, result_summary
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ALLOW', ?, ?)
                """,
                (
                    str(uuid.uuid4()),
                    auth.organization_id,
                    req.actor_id,
                    req.workflow_id,
                    req.tool_name,
                    req.idempotency_key,
                    decision.risk_level,
                    args_hash,
                    json.dumps(result),
                ),
            )

        record_audit_event(
            actor_type=auth.actor_type,
            actor_id=req.actor_id,
            action=req.tool_name,
            resource_type="tool",
            resource_id=req.tool_name,
            decision="ALLOW",
            correlation_id=corr_id,
            organization_id=auth.organization_id,
            database=self.db,
        )
        return result
