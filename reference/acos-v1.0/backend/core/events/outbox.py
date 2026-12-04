import json
import uuid
from typing import Any, Optional
from backend.core.db.database import Database, db as default_db


def record_audit_event(
    *,
    actor_type: str,
    actor_id: str,
    action: str,
    resource_type: str,
    resource_id: str,
    decision: str,
    correlation_id: Optional[str] = None,
    organization_id: Optional[str] = None,
    metadata: Optional[dict[str, Any]] = None,
    database: Optional[Database] = None,
) -> str:
    target_db = database or default_db
    event_id = str(uuid.uuid4())
    corr_id = correlation_id or str(uuid.uuid4())
    with target_db.transaction() as conn:
        conn.execute(
            """
            INSERT INTO audit_events (
                id, organization_id, actor_type, actor_id, action,
                resource_type, resource_id, decision, correlation_id, metadata
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                event_id,
                organization_id,
                actor_type,
                actor_id,
                action,
                resource_type,
                resource_id,
                decision,
                corr_id,
                json.dumps(metadata or {}),
            ),
        )
    return event_id
