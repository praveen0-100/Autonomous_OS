import json
import uuid
from typing import Any, Callable, Optional
from backend.core.db.database import Database, db as default_db


class WorkflowEngine:
    """Temporal-compatible durable workflow engine with checkpoints, retries, and recovery."""

    def __init__(self, database: Optional[Database] = None):
        self.db = database or default_db

    def start_workflow(
        self,
        *,
        organization_id: Optional[str],
        workflow_type: str,
        workflow_version: str = "1.0",
        initial_state: Optional[dict[str, Any]] = None,
        external_execution_id: Optional[str] = None,
    ) -> str:
        wf_id = str(uuid.uuid4())
        ext_id = external_execution_id or f"wf-{wf_id}"
        with self.db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO workflow_instances (
                    id, organization_id, workflow_type, workflow_version,
                    external_execution_id, status, state, attempts
                ) VALUES (?, ?, ?, ?, ?, 'running', ?, 0)
                """,
                (wf_id, organization_id, workflow_type, workflow_version, ext_id, json.dumps(initial_state or {})),
            )
            conn.execute(
                "INSERT INTO workflow_events (id, workflow_id, event_type, payload) VALUES (?, ?, 'WORKFLOW_STARTED', ?)",
                (str(uuid.uuid4()), wf_id, json.dumps(initial_state or {})),
            )
        return wf_id

    def checkpoint(self, wf_id: str, step_name: str, state_patch: dict[str, Any], status: str = "running") -> None:
        with self.db.transaction() as conn:
            row = conn.execute("SELECT state FROM workflow_instances WHERE id = ?", (wf_id,)).fetchone()
            if not row:
                raise ValueError(f"Workflow {wf_id} not found")
            state = json.loads(row["state"])
            state.update(state_patch)
            state["last_checkpoint"] = step_name
            conn.execute(
                "UPDATE workflow_instances SET state = ?, status = ?, updated_at = datetime('now') WHERE id = ?",
                (json.dumps(state), status, wf_id),
            )
            conn.execute(
                "INSERT INTO workflow_events (id, workflow_id, event_type, payload) VALUES (?, ?, ?, ?)",
                (str(uuid.uuid4()), wf_id, f"STEP_{step_name.upper()}", json.dumps(state_patch)),
            )

    def run_with_bounded_repair(
        self,
        wf_id: str,
        step_fn: Callable[[int], tuple[bool, dict[str, Any]]],
        max_attempts: int = 3,
    ) -> dict[str, Any]:
        for attempt in range(1, max_attempts + 1):
            with self.db.transaction() as conn:
                conn.execute("UPDATE workflow_instances SET attempts = ? WHERE id = ?", (attempt, wf_id))
            ok, output = step_fn(attempt)
            if ok:
                self.checkpoint(wf_id, f"verified_attempt_{attempt}", {"result": output}, status="completed")
                return {"workflow_id": wf_id, "status": "completed", "attempts": attempt, "output": output}
            self.checkpoint(wf_id, f"repair_attempt_{attempt}", {"failed_attempt": attempt, "details": output}, status="running")

        self.checkpoint(wf_id, "repair_exhausted", {"escalated": True}, status="blocked")
        return {"workflow_id": wf_id, "status": "blocked", "attempts": max_attempts}

    def get_workflow(self, wf_id: str) -> Optional[dict[str, Any]]:
        with self.db.connect() as conn:
            row = conn.execute("SELECT * FROM workflow_instances WHERE id = ?", (wf_id,)).fetchone()
            if not row:
                return None
            events = conn.execute("SELECT event_type, payload, created_at FROM workflow_events WHERE workflow_id = ? ORDER BY created_at ASC", (wf_id,)).fetchall()
        data = dict(row)
        data["state"] = json.loads(data["state"])
        data["events"] = [{"event_type": e["event_type"], "payload": json.loads(e["payload"]), "created_at": e["created_at"]} for e in events]
        return data
