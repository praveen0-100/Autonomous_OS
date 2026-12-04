import hashlib
import hmac
import json
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from backend.api.main import create_app
from backend.core.config.settings import settings
from backend.core.db.database import Database
from backend.workflows.core_workflows import run_product_delivery
from backend.workflows.engine.durable import WorkflowEngine


class TestAPIAndWorkflows(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
        self.db = Database(self.tmp.name)
        self.app = create_app(database=self.db)
        self.client = TestClient(self.app)

    def tearDown(self) -> None:
        Path(self.tmp.name).unlink(missing_ok=True)

    def test_end_to_end_company_journey_and_evaluations(self) -> None:
        # 1. Health check
        h = self.client.get("/api/v1/health")
        self.assertEqual(h.status_code, 200)
        self.assertEqual(h.json()["agents_loaded"], 20)

        # 2. Create Founder & Customer Org
        founder_org = self.client.post(
            "/api/v1/organizations",
            json={"org_name": "ACOS", "org_slug": "acos", "email": "founder@acos.dev", "display_name": "Founder", "is_founder": True},
        ).json()
        cust_org = self.client.post(
            "/api/v1/organizations",
            json={"org_name": "Acme", "org_slug": "acme", "email": "cto@acme.com", "display_name": "Acme CTO", "is_founder": False},
        ).json()

        founder_token = self.client.post(
            "/api/v1/auth/token",
            json={"actor_type": "founder", "actor_id": founder_org["user_id"], "organization_id": founder_org["organization_id"], "is_founder": True},
        ).json()["access_token"]
        cust_token = self.client.post(
            "/api/v1/auth/token",
            json={"actor_type": "user", "actor_id": cust_org["user_id"], "organization_id": cust_org["organization_id"], "is_founder": False},
        ).json()["access_token"]

        # 3. Create Product & Process Signed Payment Webhook
        prod_id = self.client.post(
            "/api/v1/products",
            headers={"Authorization": f"Bearer {founder_token}"},
            json={"name": "ACOS Starter", "product_code": "starter", "price_usd": 29.0, "entitlements": ["core"]},
        ).json()["product_id"]

        webhook_body = json.dumps({
            "provider": "stripe",
            "provider_event_id": "evt_e2e_001",
            "organization_id": cust_org["organization_id"],
            "product_id": prod_id,
            "plan_code": "starter",
            "amount_usd": 29.0,
        }).encode()
        sig = hmac.new(settings.payment_webhook_secret.encode(), webhook_body, hashlib.sha256).hexdigest()
        wh_resp = self.client.post("/api/v1/billing/webhook", content=webhook_body, headers={"x-acos-signature": sig, "content-type": "application/json"})
        self.assertEqual(wh_resp.status_code, 200)
        self.assertFalse(wh_resp.json()["deduplicated"])

        # 4. Billing Reconciliation
        rec = self.client.get("/api/v1/billing/reconcile", headers={"Authorization": f"Bearer {founder_token}"}).json()
        self.assertEqual(rec["matched"], 1)
        self.assertEqual(rec["mismatches"], [])

        # 5. Support Ticket & AI Evaluation Suite
        t_resp = self.client.post(
            "/api/v1/support/tickets",
            headers={"Authorization": f"Bearer {cust_token}"},
            json={"subject": "Export issue", "description": "Cannot export report"},
        )
        self.assertEqual(t_resp.status_code, 200)

        eval_resp = self.client.post(
            "/api/v1/engineering/evaluations/support_resolution_v1",
            headers={"Authorization": f"Bearer {founder_token}"},
        )
        self.assertEqual(eval_resp.status_code, 200)
        self.assertEqual(eval_resp.json()["pass_rate"], 1.0)

        # 6. Analytics Dashboard
        dash = self.client.get("/api/v1/analytics/dashboard", headers={"Authorization": f"Bearer {founder_token}"}).json()
        self.assertGreaterEqual(dash["agent_runs_total"], 3)

    def test_bounded_repair_loop_blocks_after_three_failures(self) -> None:
        engine = WorkflowEngine(database=self.db)
        res = run_product_delivery(
            engine=engine,
            organization_id=None,
            verifier=lambda attempt: (False, {"error": f"failed attempt {attempt}"}),
        )
        self.assertEqual(res["status"], "blocked")
        self.assertEqual(res["attempts"], 3)


if __name__ == "__main__":
    unittest.main()
