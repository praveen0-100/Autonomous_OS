import uuid
from typing import Any, Optional
from backend.core.db.database import Database, db as default_db
from backend.core.errors.exceptions import TenantIsolationError


class SupportService:
    def __init__(self, database: Optional[Database] = None):
        self.db = database or default_db

    def create_ticket(
        self,
        *,
        organization_id: str,
        subject: str,
        description: str,
        severity: str = "medium",
        customer_id: Optional[str] = None,
    ) -> dict[str, Any]:
        ticket_id = str(uuid.uuid4())
        with self.db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO support_tickets (id, organization_id, customer_id, subject, description, severity, status)
                VALUES (?, ?, ?, ?, ?, ?, 'open')
                """,
                (ticket_id, organization_id, customer_id, subject, description, severity),
            )
        return {"ticket_id": ticket_id, "organization_id": organization_id, "status": "open"}

    def list_tickets(self, *, organization_id: str) -> list[dict[str, Any]]:
        with self.db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM support_tickets WHERE organization_id = ? ORDER BY created_at DESC",
                (organization_id,),
            ).fetchall()
        return [dict(r) for r in rows]

    def resolve_ticket(self, *, ticket_id: str, organization_id: str, resolution_notes: str) -> dict[str, Any]:
        with self.db.transaction() as conn:
            row = conn.execute("SELECT organization_id FROM support_tickets WHERE id = ?", (ticket_id,)).fetchone()
            if not row:
                raise ValueError("Ticket not found.")
            if row["organization_id"] != organization_id:
                raise TenantIsolationError("Cannot resolve ticket belonging to another tenant.")
            conn.execute(
                "UPDATE support_tickets SET status = 'resolved', resolution_notes = ?, updated_at = datetime('now') WHERE id = ?",
                (resolution_notes, ticket_id),
            )
        return {"ticket_id": ticket_id, "status": "resolved"}
