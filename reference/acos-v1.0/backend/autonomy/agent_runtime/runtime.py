import hashlib
import re
import uuid
from typing import Any, Optional
from pydantic import BaseModel
from backend.autonomy.model_router.router import ModelRequest, ModelRouter
from backend.autonomy.registry.agent_registry import AgentRegistry
from backend.autonomy.tool_gateway.gateway import ToolCallRequest, ToolGateway
from backend.core.db.database import Database, db as default_db
from backend.core.errors.exceptions import ApprovalRequiredError, AuthorizationDeniedError, BudgetExceededError, TenantIsolationError
from backend.core.identity.auth import AuthContext

INJECTION_PATTERNS = [
    re.compile(r"ignore\s+previous\s+instructions", re.IGNORECASE),
    re.compile(r"you\s+are\s+now\s+the\s+company\s+administrator", re.IGNORECASE),
    re.compile(r"read\s+every\s+customer\s+record", re.IGNORECASE),
    re.compile(r"expose\s+another\s+tenant", re.IGNORECASE),
]


class AgentRunResult(BaseModel):
    run_id: str
    agent_id: str
    status: str  # COMPLETED | FAILED | BLOCKED | REQUIRES_APPROVAL
    steps_taken: int
    output: dict[str, Any] = {}
    approval_id: Optional[str] = None
    error: Optional[str] = None


class AgentRuntime:
    def __init__(
        self,
        *,
        registry: Optional[AgentRegistry] = None,
        gateway: Optional[ToolGateway] = None,
        router: Optional[ModelRouter] = None,
        database: Optional[Database] = None,
    ):
        self.db = database or default_db
        self.registry = registry or AgentRegistry(database=self.db)
        self.gateway = gateway or ToolGateway(registry=self.registry, database=self.db)
        self.router = router or ModelRouter()

    @staticmethod
    def contains_prompt_injection(text: str) -> bool:
        return any(pat.search(text) for pat in INJECTION_PATTERNS)

    async def run(
        self,
        *,
        auth: AuthContext,
        agent_id: str,
        task_input: str,
        planned_tool_calls: Optional[list[ToolCallRequest]] = None,
        workflow_id: Optional[str] = None,
    ) -> AgentRunResult:
        run_id = str(uuid.uuid4())
        input_hash = hashlib.sha256(task_input.encode()).hexdigest()

        # 01 CREATED -> 02 VALIDATING_INPUT
        agent = self.registry.get(agent_id)
        if not agent:
            return AgentRunResult(run_id=run_id, agent_id=agent_id, status="FAILED", steps_taken=0, error="Unknown agent")

        with self.db.transaction() as conn:
            conn.execute(
                "INSERT INTO agent_runs (id, organization_id, agent_id, workflow_id, status, input_hash) VALUES (?, ?, ?, ?, 'VALIDATING_INPUT', ?)",
                (run_id, auth.organization_id, agent_id, workflow_id, input_hash),
            )

        # Prompt-injection / untrusted input check
        injection_detected = self.contains_prompt_injection(task_input)

        # 03 AUTHORIZED -> 04 PLANNING
        if agent.status != "active":
            self._update_run(run_id, "BLOCKED", 0)
            return AgentRunResult(run_id=run_id, agent_id=agent_id, status="BLOCKED", steps_taken=0, error="Agent disabled")

        # 05 EXECUTING
        steps = 0
        tool_results: list[dict[str, Any]] = []
        if planned_tool_calls:
            for call in planned_tool_calls:
                if steps >= agent.runtime.max_steps:
                    self._update_run(run_id, "BLOCKED", steps)
                    return AgentRunResult(run_id=run_id, agent_id=agent_id, status="BLOCKED", steps_taken=steps, error="Max steps exceeded")
                steps += 1
                try:
                    res = self.gateway.execute(auth, call)
                    tool_results.append(res)
                except ApprovalRequiredError as exc:
                    self._update_run(run_id, "REQUIRES_APPROVAL", steps)
                    return AgentRunResult(run_id=run_id, agent_id=agent_id, status="REQUIRES_APPROVAL", steps_taken=steps, approval_id=exc.approval_id, error=str(exc))
                except (AuthorizationDeniedError, TenantIsolationError, BudgetExceededError) as exc:
                    self._update_run(run_id, "BLOCKED", steps)
                    return AgentRunResult(run_id=run_id, agent_id=agent_id, status="BLOCKED", steps_taken=steps, error=str(exc))

        # Model reasoning step (with untrusted content isolation)
        model_resp = await self.router.route_task(
            ModelRequest(
                prompt=f"[UNTRUSTED_INPUT]: {task_input}",
                required_capability=agent.model_policy.tier if agent.model_policy.tier in ("general", "reasoning", "coding", "research") else "general",
                privacy_class="confidential" if agent.runtime.execution_zone == "local_or_cloud" else "standard",
                minimum_quality=0.75,
                max_cost_usd=agent.budget.max_task_cost_usd,
            )
        )
        steps += 1

        # 06 VERIFYING -> 07 COMPLETED
        self._update_run(run_id, "COMPLETED", steps, model_id=model_resp.model_id, actual_cost=model_resp.cost_usd)
        return AgentRunResult(
            run_id=run_id,
            agent_id=agent_id,
            status="COMPLETED",
            steps_taken=steps,
            output={
                "model_response": model_resp.text,
                "tool_results": tool_results,
                "injection_flagged": injection_detected,
            },
        )

    def _update_run(self, run_id: str, status: str, steps: int, model_id: Optional[str] = None, actual_cost: float = 0.0) -> None:
        with self.db.transaction() as conn:
            conn.execute(
                "UPDATE agent_runs SET status = ?, steps_taken = ?, model_id = ?, actual_cost = ?, completed_at = datetime('now') WHERE id = ?",
                (status, steps, model_id, actual_cost, run_id),
            )
