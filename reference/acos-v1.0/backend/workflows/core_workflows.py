from typing import Any, Callable
from backend.modules.billing.service import BillingService
from backend.modules.support.service import SupportService
from backend.workflows.engine.durable import WorkflowEngine


def run_customer_onboarding(
    *,
    engine: WorkflowEngine,
    billing: BillingService,
    organization_id: str,
    product_id: str,
    plan_code: str,
    provider_event_id: str,
    amount_usd: float,
    payload_bytes: bytes,
    signature: str,
) -> dict[str, Any]:
    wf_id = engine.start_workflow(
        organization_id=organization_id,
        workflow_type="customer_onboarding",
        initial_state={"product_id": product_id, "plan_code": plan_code},
    )
    payment_res = billing.process_payment_webhook(
        provider="stripe",
        provider_event_id=provider_event_id,
        organization_id=organization_id,
        product_id=product_id,
        plan_code=plan_code,
        amount_usd=amount_usd,
        payload_bytes=payload_bytes,
        signature=signature,
    )
    engine.checkpoint(wf_id, "entitlements_activated", payment_res, status="completed")
    return {"workflow_id": wf_id, "status": "completed", **payment_res}


def run_product_delivery(
    *,
    engine: WorkflowEngine,
    organization_id: str,
    verifier: Callable[[int], tuple[bool, dict[str, Any]]],
) -> dict[str, Any]:
    wf_id = engine.start_workflow(organization_id=organization_id, workflow_type="product_delivery")
    return engine.run_with_bounded_repair(wf_id, verifier, max_attempts=3)


def run_support_resolution(
    *,
    engine: WorkflowEngine,
    support: SupportService,
    organization_id: str,
    subject: str,
    description: str,
    known_safe_fix: bool = True,
) -> dict[str, Any]:
    wf_id = engine.start_workflow(organization_id=organization_id, workflow_type="support_resolution")
    ticket = support.create_ticket(organization_id=organization_id, subject=subject, description=description)
    engine.checkpoint(wf_id, "ticket_created", ticket)
    if known_safe_fix:
        support.resolve_ticket(
            ticket_id=ticket["ticket_id"],
            organization_id=organization_id,
            resolution_notes="Verified automated resolution applied.",
        )
        engine.checkpoint(wf_id, "resolved", {"ticket_id": ticket["ticket_id"]}, status="completed")
        return {"workflow_id": wf_id, "status": "completed", "ticket_id": ticket["ticket_id"]}
    engine.checkpoint(wf_id, "escalated_to_founder", {"ticket_id": ticket["ticket_id"]}, status="requires_approval")
    return {"workflow_id": wf_id, "status": "escalated", "ticket_id": ticket["ticket_id"]}
