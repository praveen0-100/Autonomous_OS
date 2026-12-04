import hashlib
import json
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from backend.core.db.database import Database, db as default_db
from backend.core.errors.exceptions import AuthorizationDeniedError


def compute_payload_hash(action_type: str, resource_ref: str, payload: dict[str, Any]) -> str:
    canonical = json.dumps(
        {"action_type": action_type, "resource_ref": resource_ref, "payload": payload},
        sort_keys=True,
    )
    return hashlib.sha256(canonical.encode()).hexdigest()


class ApprovalService:
    def __init__(self, database: Optional[Database] = None):
        self.db = database or default_db

    def request_approval(
        self,
        *,
        organization_id: Optional[str],
        action_type: str,
        resource_ref: str,
        requested_by: str,
        payload: dict[str, Any],
        ttl_minutes: int = 60,
    ) -> str:
        approval_id = str(uuid.uuid4())
        payload_hash = compute_payload_hash(action_type, resource_ref, payload)
        expires_at = (datetime.now(timezone.utc) + timedelta(minutes=ttl_minutes)).isoformat()
        with self.db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO approvals (
                    id, organization_id, action_type, resource_ref, payload_hash,
                    requested_by, approval_payload, status, expires_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)
                """,
                (
                    approval_id,
                    organization_id,
                    action_type,
                    resource_ref,
                    payload_hash,
                    requested_by,
                    json.dumps(payload),
                    expires_at,
                ),
            )
        return approval_id

    def decide_approval(
        self,
        *,
        approval_id: str,
        approver_user_id: str,
        is_founder: bool,
        approved: bool,
    ) -> dict[str, Any]:
        if not is_founder:
            raise AuthorizationDeniedError("Only the founder can approve or reject critical actions.")
        status = "approved" if approved else "rejected"
        with self.db.transaction() as conn:
            row = conn.execute("SELECT * FROM approvals WHERE id = ?", (approval_id,)).fetchone()
            if not row:
                raise AuthorizationDeniedError("Approval record not found.")
            if row["status"] != "pending":
                raise AuthorizationDeniedError(f"Approval already decided ({row['status']}).")
            conn.execute(
                "UPDATE approvals SET status = ?, approved_by = ? WHERE id = ?",
                (status, approver_user_id, approval_id),
            )
        return {"approval_id": approval_id, "status": status}

    def validate_and_consume(
        self,
        *,
        approval_id: str,
        action_type: str,
        resource_ref: str,
        payload: dict[str, Any],
    ) -> bool:
        expected_hash = compute_payload_hash(action_type, resource_ref, payload)
        now_iso = datetime.now(timezone.utc).isoformat()
        with self.db.transaction() as conn:
            row = conn.execute("SELECT * FROM approvals WHERE id = ?", (approval_id,)).fetchone()
            if not row:
                return False
            if row["status"] != "approved":
                return False
            if row["expires_at"] and row["expires_at"] < now_iso:
                conn.execute("UPDATE approvals SET status = 'expired' WHERE id = ?", (approval_id,))
                return False
            if row["payload_hash"] != expected_hash:
                return False
            if row["action_type"] != action_type or row["resource_ref"] != resource_ref:
                return False
            conn.execute("UPDATE approvals SET status = 'consumed' WHERE id = ?", (approval_id,))
            return True
