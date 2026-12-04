from typing import Any, Optional
import uuid
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import HTMLResponse
from pydantic import BaseModel

from backend.autonomy.agent_runtime.runtime import AgentRuntime
from backend.autonomy.approvals.service import ApprovalService
from backend.autonomy.budget_controller.controller import BudgetController
from backend.autonomy.evaluations.runner import EvaluationRunner
from backend.autonomy.memory.store import MemoryStore
from backend.autonomy.policy_engine.engine import PolicyEngine
from backend.autonomy.registry.agent_registry import AgentRegistry
from backend.autonomy.tool_gateway.gateway import ToolCallRequest, ToolGateway
from backend.core.db.database import Database, db as default_db
from backend.core.errors.exceptions import AuthenticationError, AuthorizationDeniedError, TenantIsolationError
from backend.core.identity.auth import AuthContext, create_token, verify_token
from backend.modules.billing.service import BillingService
from backend.modules.customers.service import CustomerService
from backend.modules.support.service import SupportService
from backend.workflows.engine.durable import WorkflowEngine


def create_app(database: Optional[Database] = None) -> FastAPI:
    db = database or default_db
    app = FastAPI(title="ACOS — Autonomous Company Operating System", version="1.0.0")

    registry = AgentRegistry(database=db)
    policy_engine = PolicyEngine()
    approvals = ApprovalService(database=db)
    budgets = BudgetController(database=db)
    gateway = ToolGateway(registry=registry, policy_engine=policy_engine, approvals=approvals, budgets=budgets, database=db)
    runtime = AgentRuntime(registry=registry, gateway=gateway, database=db)
    billing = BillingService(database=db)
    support = SupportService(database=db)
    customers = CustomerService(database=db)
    workflows = WorkflowEngine(database=db)
    memory = MemoryStore(database=db)
    eval_runner = EvaluationRunner(database=db)

    # Register typed tools
    gateway.register_tool("knowledge.read", lambda auth, args: {"records": memory.retrieve(namespace=args.get("namespace", "company"), organization_id=auth.organization_id)})
    gateway.register_tool("support.ticket.create", lambda auth, args: support.create_ticket(organization_id=auth.organization_id or args["organization_id"], subject=args["subject"], description=args["description"]))
    gateway.register_tool("support.ticket.read", lambda auth, args: {"tickets": support.list_tickets(organization_id=auth.organization_id or "")})
    gateway.register_tool("support.ticket.resolve", lambda auth, args: support.resolve_ticket(ticket_id=args["ticket_id"], organization_id=auth.organization_id or "", resolution_notes=args.get("resolution_notes", "Resolved")))
    gateway.register_tool("billing.refund.execute", lambda auth, args: {"refunded": True, "amount_usd": args.get("amount_usd", 0.0), "transaction_id": args.get("transaction_id")})
    gateway.register_tool("engineering.production.deploy", lambda auth, args: {"deployed": True, "commit_sha": args.get("commit_sha", "HEAD")})
    gateway.register_tool("security.permissions.modify", lambda auth, args: {"modified": True})
    gateway.register_tool("finance.company_funds.transfer", lambda auth, args: {"transferred": True})

    def get_auth(authorization: Optional[str] = Header(default=None)) -> AuthContext:
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(status_code=401, detail="Missing Bearer token")
        token = authorization.split(" ", 1)[1]
        try:
            return verify_token(token)
        except AuthenticationError as exc:
            raise HTTPException(status_code=401, detail=str(exc))

    # 1. Health
    @app.get("/api/v1/health")
    def health() -> dict[str, Any]:
        return {"status": "ok", "version": "1.0.0", "operating_mode": budgets.get_operating_mode(), "agents_loaded": len(registry.list_agents())}

    # 2. Auth
    class TokenRequest(BaseModel):
        actor_type: str
        actor_id: str
        organization_id: Optional[str] = None
        role: str = "member"
        is_founder: bool = False

    @app.post("/api/v1/auth/token")
    def issue_token(req: TokenRequest) -> dict[str, str]:
        ctx = AuthContext(**req.dict())
        return {"access_token": create_token(ctx), "token_type": "bearer"}

    # 3. Organizations
    class OrgCreate(BaseModel):
        org_name: str
        org_slug: str
        email: str
        display_name: str
        is_founder: bool = False

    @app.post("/api/v1/organizations")
    def create_org(req: OrgCreate) -> dict[str, str]:
        return customers.create_organization_and_user(**req.dict())

    # 4. Customers
    class CustomerCreate(BaseModel):
        email: str
        full_name: str
        consent_marketing: bool = False

    @app.post("/api/v1/customers")
    def create_customer(req: CustomerCreate, auth: AuthContext = Depends(get_auth)) -> dict[str, Any]:
        if not auth.organization_id:
            raise HTTPException(status_code=400, detail="Tenant context required")
        return customers.create_customer(organization_id=auth.organization_id, **req.dict())

    # 5. Products
    class ProductCreate(BaseModel):
        name: str
        product_code: str
        price_usd: float
        entitlements: list[str] = []

    @app.post("/api/v1/products")
    def create_product(req: ProductCreate, auth: AuthContext = Depends(get_auth)) -> dict[str, str]:
        if not auth.is_founder:
            raise HTTPException(status_code=403, detail="Founder authority required")
        return {"product_id": billing.create_product(**req.dict())}

    # 6. Billing
    @app.post("/api/v1/billing/webhook")
    async def billing_webhook(request: Request, x_acos_signature: str = Header(default="")) -> dict[str, Any]:
        raw = await request.body()
        data = await request.json()
        try:
            return billing.process_payment_webhook(
                provider=data.get("provider", "stripe"),
                provider_event_id=data["provider_event_id"],
                organization_id=data["organization_id"],
                product_id=data["product_id"],
                plan_code=data.get("plan_code", "pro"),
                amount_usd=float(data["amount_usd"]),
                payload_bytes=raw,
                signature=x_acos_signature,
            )
        except AuthorizationDeniedError as exc:
            raise HTTPException(status_code=403, detail=str(exc))

    @app.get("/api/v1/billing/reconcile")
    def billing_reconcile(auth: AuthContext = Depends(get_auth)) -> dict[str, Any]:
        if not auth.is_founder:
            raise HTTPException(status_code=403, detail="Founder authority required")
        return billing.reconcile()

    # 7. Workflows
    class WorkflowStart(BaseModel):
        workflow_type: str
        workflow_version: str = "1.0"
        input: dict[str, Any] = {}

    @app.post("/api/v1/workflows")
    def start_workflow(req: WorkflowStart, auth: AuthContext = Depends(get_auth)) -> dict[str, Any]:
        wf_id = workflows.start_workflow(
            organization_id=auth.organization_id,
            workflow_type=req.workflow_type,
            workflow_version=req.workflow_version,
            initial_state=req.input,
        )
        return {"workflow_id": wf_id, "status": "queued", "status_url": f"/api/v1/workflows/{wf_id}", "correlation_id": str(uuid.uuid4())}

    @app.get("/api/v1/workflows/{wf_id}")
    def get_workflow(wf_id: str, auth: AuthContext = Depends(get_auth)) -> dict[str, Any]:
        wf = workflows.get_workflow(wf_id)
        if not wf:
            raise HTTPException(status_code=404, detail="Workflow not found")
        if auth.organization_id and wf["organization_id"] != auth.organization_id and not auth.is_founder:
            raise HTTPException(status_code=403, detail="Cross-tenant access denied")
        return wf

    # 8. Agents
    @app.get("/api/v1/agents")
    def list_agents(auth: AuthContext = Depends(get_auth)) -> list[dict[str, Any]]:
        return [a.dict() for a in registry.list_agents()]

    # 9. Tasks (Agent execution)
    class TaskSubmit(BaseModel):
        agent_id: str
        task_input: str

    @app.post("/api/v1/tasks")
    async def submit_task(req: TaskSubmit, auth: AuthContext = Depends(get_auth)) -> dict[str, Any]:
        res = await runtime.run(auth=auth, agent_id=req.agent_id, task_input=req.task_input)
        return res.dict()

    # 10. Approvals
    class ApprovalDecision(BaseModel):
        approved: bool

    @app.get("/api/v1/approvals")
    def list_approvals(auth: AuthContext = Depends(get_auth)) -> list[dict[str, Any]]:
        if not auth.is_founder:
            raise HTTPException(status_code=403, detail="Founder authority required")
        with db.connect() as conn:
            rows = conn.execute("SELECT * FROM approvals ORDER BY created_at DESC").fetchall()
        return [dict(r) for r in rows]

    @app.post("/api/v1/approvals/{approval_id}/decide")
    def decide_approval(approval_id: str, req: ApprovalDecision, auth: AuthContext = Depends(get_auth)) -> dict[str, Any]:
        try:
            return approvals.decide_approval(
                approval_id=approval_id,
                approver_user_id=auth.actor_id,
                is_founder=auth.is_founder,
                approved=req.approved,
            )
        except AuthorizationDeniedError as exc:
            raise HTTPException(status_code=403, detail=str(exc))

    # 11. Support
    class TicketCreate(BaseModel):
        subject: str
        description: str
        severity: str = "medium"

    @app.post("/api/v1/support/tickets")
    def create_ticket(req: TicketCreate, auth: AuthContext = Depends(get_auth)) -> dict[str, Any]:
        if not auth.organization_id:
            raise HTTPException(status_code=400, detail="Tenant context required")
        return support.create_ticket(organization_id=auth.organization_id, **req.dict())

    @app.get("/api/v1/support/tickets")
    def list_tickets(auth: AuthContext = Depends(get_auth)) -> list[dict[str, Any]]:
        if not auth.organization_id:
            raise HTTPException(status_code=400, detail="Tenant context required")
        return support.list_tickets(organization_id=auth.organization_id)

    # 12. Engineering & Evaluations
    @app.post("/api/v1/engineering/evaluations/{suite_id}")
    async def run_evaluation(suite_id: str, auth: AuthContext = Depends(get_auth)) -> dict[str, Any]:
        if not auth.is_founder:
            raise HTTPException(status_code=403, detail="Founder authority required")
        return await eval_runner.run_suite(suite_id, runtime, auth)

    # 13. Analytics
    @app.get("/api/v1/analytics/dashboard")
    def analytics_dashboard(auth: AuthContext = Depends(get_auth)) -> dict[str, Any]:
        with db.connect() as conn:
            wf_total = conn.execute("SELECT COUNT(*) AS c FROM workflow_instances").fetchone()["c"]
            wf_ok = conn.execute("SELECT COUNT(*) AS c FROM workflow_instances WHERE status = 'completed'").fetchone()["c"]
            runs_total = conn.execute("SELECT COUNT(*) AS c FROM agent_runs").fetchone()["c"]
            pending_approvals = conn.execute("SELECT COUNT(*) AS c FROM approvals WHERE status = 'pending'").fetchone()["c"]
        return {
            "operating_mode": budgets.get_operating_mode(),
            "workflows_total": wf_total,
            "workflows_completed": wf_ok,
            "agent_runs_total": runs_total,
            "pending_approvals": pending_approvals,
        }

    # 14. Security
    @app.get("/api/v1/security/audit")
    def list_audit_events(auth: AuthContext = Depends(get_auth)) -> list[dict[str, Any]]:
        if not auth.is_founder:
            raise HTTPException(status_code=403, detail="Founder authority required")
        with db.connect() as conn:
            rows = conn.execute("SELECT * FROM audit_events ORDER BY occurred_at DESC LIMIT 100").fetchall()
        return [dict(r) for r in rows]

    @app.get("/", response_class=HTMLResponse)
    def founder_console() -> str:
        return """<!doctype html>
<html><head><meta charset="utf-8"><title>ACOS Founder Console</title>
<style>body{font-family:system-ui,sans-serif;max-width:960px;margin:40px auto;padding:0 20px;background:#0f172a;color:#e2e8f0}
.card{background:#1e293b;border-radius:10px;padding:20px;margin:16px 0;border:1px solid #334155}
h1{color:#38bdf8} .badge{background:#0284c7;padding:4px 10px;border-radius:999px;font-size:12px}</style></head>
<body><h1>ACOS — Autonomous Company Operating System</h1><span class="badge">v1.0 · Guarded Autonomy</span>
<div class="card"><h2>Control Plane Status</h2><p>API endpoints active under <code>/api/v1/*</code>. See <code>/docs</code> for OpenAPI schema.</p></div>
</body></html>"""

    # Expose internal services for testing
    app.state.acos = {
        "db": db,
        "registry": registry,
        "policy_engine": policy_engine,
        "approvals": approvals,
        "budgets": budgets,
        "gateway": gateway,
        "runtime": runtime,
        "billing": billing,
        "support": support,
        "customers": customers,
        "workflows": workflows,
        "memory": memory,
    }
    return app


app = create_app()
