import uuid
from typing import Any, Optional
from backend.core.db.database import Database, db as default_db


class CustomerService:
    def __init__(self, database: Optional[Database] = None):
        self.db = database or default_db

    def create_organization_and_user(
        self,
        *,
        org_name: str,
        org_slug: str,
        email: str,
        display_name: str,
        is_founder: bool = False,
        role: str = "owner",
    ) -> dict[str, str]:
        org_id = str(uuid.uuid4())
        user_id = str(uuid.uuid4())
        mem_id = str(uuid.uuid4())
        with self.db.transaction() as conn:
            conn.execute("INSERT INTO organizations (id, name, slug) VALUES (?, ?, ?)", (org_id, org_name, org_slug))
            conn.execute(
                "INSERT INTO users (id, email, display_name, is_founder) VALUES (?, ?, ?, ?)",
                (user_id, email, display_name, 1 if is_founder else 0),
            )
            conn.execute(
                "INSERT INTO memberships (id, organization_id, user_id, role) VALUES (?, ?, ?, ?)",
                (mem_id, org_id, user_id, role),
            )
        return {"organization_id": org_id, "user_id": user_id, "membership_id": mem_id}

    def create_customer(
        self,
        *,
        organization_id: str,
        email: str,
        full_name: str,
        consent_marketing: bool = False,
    ) -> dict[str, Any]:
        cid = str(uuid.uuid4())
        with self.db.transaction() as conn:
            conn.execute(
                "INSERT INTO customers (id, organization_id, email, full_name, consent_marketing) VALUES (?, ?, ?, ?, ?)",
                (cid, organization_id, email, full_name, 1 if consent_marketing else 0),
            )
        return {"customer_id": cid, "organization_id": organization_id, "email": email}
