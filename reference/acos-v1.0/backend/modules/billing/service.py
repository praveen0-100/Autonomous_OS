import hashlib
import hmac
import json
import uuid
from typing import Any, Optional
from backend.core.config.settings import settings
from backend.core.db.database import Database, db as default_db
from backend.core.errors.exceptions import AuthorizationDeniedError


class BillingService:
    def __init__(self, database: Optional[Database] = None):
        self.db = database or default_db

    @staticmethod
    def verify_webhook_signature(payload_bytes: bytes, signature: str) -> bool:
        expected = hmac.new(
            settings.payment_webhook_secret.encode(),
            payload_bytes,
            hashlib.sha256,
        ).hexdigest()
        return hmac.compare_digest(expected, signature)

    def create_product(self, *, name: str, product_code: str, price_usd: float, entitlements: list[str]) -> str:
        pid = str(uuid.uuid4())
        with self.db.transaction() as conn:
            conn.execute(
                "INSERT INTO products (id, name, product_code, price_usd, entitlements) VALUES (?, ?, ?, ?, ?)",
                (pid, name, product_code, price_usd, json.dumps(entitlements)),
            )
        return pid

    def process_payment_webhook(
        self,
        *,
        provider: str,
        provider_event_id: str,
        organization_id: str,
        product_id: str,
        plan_code: str,
        amount_usd: float,
        payload_bytes: bytes,
        signature: str,
    ) -> dict[str, Any]:
        if not self.verify_webhook_signature(payload_bytes, signature):
            raise AuthorizationDeniedError("Invalid payment provider webhook signature.")

        with self.db.transaction() as conn:
            existing = conn.execute(
                "SELECT id FROM payment_events WHERE provider_event_id = ?",
                (provider_event_id,),
            ).fetchone()
            if existing:
                sub = conn.execute(
                    "SELECT id, status FROM subscriptions WHERE organization_id = ? AND provider_reference = ?",
                    (organization_id, provider_event_id),
                ).fetchone()
                return {
                    "deduplicated": True,
                    "payment_event_id": existing["id"],
                    "subscription_id": sub["id"] if sub else None,
                }

            pe_id = str(uuid.uuid4())
            conn.execute(
                """
                INSERT INTO payment_events (id, organization_id, provider, provider_event_id, event_type, amount_usd, signature_verified, payload)
                VALUES (?, ?, ?, ?, 'payment.succeeded', ?, 1, ?)
                """,
                (pe_id, organization_id, provider, provider_event_id, amount_usd, payload_bytes.decode("utf-8", errors="replace")),
            )

            sub_id = str(uuid.uuid4())
            conn.execute(
                """
                INSERT INTO subscriptions (id, organization_id, product_id, plan_code, status, provider_reference)
                VALUES (?, ?, ?, ?, 'active', ?)
                """,
                (sub_id, organization_id, product_id, plan_code, provider_event_id),
            )

            inv_id = str(uuid.uuid4())
            conn.execute(
                """
                INSERT INTO invoices (id, organization_id, subscription_id, amount_usd, status, provider_invoice_id, paid_at)
                VALUES (?, ?, ?, ?, 'paid', ?, datetime('now'))
                """,
                (inv_id, organization_id, sub_id, amount_usd, f"inv_{provider_event_id}"),
            )

        return {
            "deduplicated": False,
            "payment_event_id": pe_id,
            "subscription_id": sub_id,
            "invoice_id": inv_id,
        }

    def reconcile(self) -> dict[str, Any]:
        with self.db.connect() as conn:
            events = conn.execute("SELECT * FROM payment_events WHERE signature_verified = 1").fetchall()
            matched = 0
            mismatches = []
            for ev in events:
                inv = conn.execute(
                    "SELECT * FROM invoices WHERE provider_invoice_id = ?",
                    (f"inv_{ev['provider_event_id']}",),
                ).fetchone()
                if inv and abs(float(inv["amount_usd"]) - float(ev["amount_usd"] or 0.0)) < 0.01:
                    matched += 1
                else:
                    mismatches.append(ev["provider_event_id"])
        return {"total_events": len(events), "matched": matched, "mismatches": mismatches}
