import json
from pathlib import Path
from typing import Any, Optional
import yaml
from pydantic import BaseModel, Field
from backend.core.config.settings import settings
from backend.core.db.database import Database, db as default_db


class AgentRuntimeConfig(BaseModel):
    type: str = "python_agent"
    execution_zone: str = "cloud_worker"
    timeout_seconds: int = 900
    max_steps: int = 30


class AgentModelPolicy(BaseModel):
    tier: str = "general"
    fallback_allowed: bool = True
    max_context_tokens: int = 32000


class AgentBudget(BaseModel):
    max_task_cost_usd: float = 0.50
    max_daily_cost_usd: float = 3.00


class AgentManifest(BaseModel):
    id: str
    code: str
    version: str
    name: str
    department: str
    owner: str
    purpose: str
    runtime: AgentRuntimeConfig = Field(default_factory=AgentRuntimeConfig)
    model_policy: AgentModelPolicy = Field(default_factory=AgentModelPolicy)
    capabilities: list[str] = Field(default_factory=list)
    denied_capabilities: list[str] = Field(default_factory=list)
    budget: AgentBudget = Field(default_factory=AgentBudget)
    status: str = "active"


class AgentRegistry:
    def __init__(self, agents_dir: Optional[Path] = None, database: Optional[Database] = None):
        self.agents_dir = agents_dir or settings.agents_dir
        self.db = database or default_db
        self._manifests: dict[str, AgentManifest] = {}
        self.load_all()

    def load_all(self) -> dict[str, AgentManifest]:
        self._manifests.clear()
        for yaml_file in sorted(self.agents_dir.rglob("*.yaml")):
            data = yaml.safe_load(yaml_file.read_text(encoding="utf-8"))
            if not data or "agent" not in data:
                continue
            manifest = AgentManifest(**data["agent"])
            self._manifests[manifest.id] = manifest
        self._sync_to_db()
        return self._manifests

    def _sync_to_db(self) -> None:
        with self.db.transaction() as conn:
            for m in self._manifests.values():
                existing = conn.execute("SELECT status FROM agents WHERE id = ?", (m.id,)).fetchone()
                status = existing["status"] if existing else m.status
                conn.execute(
                    """
                    INSERT INTO agents (id, name, department, version, manifest, status)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                        name = excluded.name,
                        department = excluded.department,
                        version = excluded.version,
                        manifest = excluded.manifest
                    """,
                    (m.id, m.name, m.department, m.version, json.dumps(m.dict()), status),
                )

    def get(self, agent_id: str) -> Optional[AgentManifest]:
        manifest = self._manifests.get(agent_id)
        if not manifest:
            return None
        with self.db.connect() as conn:
            row = conn.execute("SELECT status FROM agents WHERE id = ?", (agent_id,)).fetchone()
            if row:
                manifest.status = row["status"]
        return manifest

    def list_agents(self) -> list[AgentManifest]:
        return [self.get(aid) for aid in sorted(self._manifests.keys()) if self.get(aid) is not None]

    def set_status(self, agent_id: str, status: str, is_founder: bool) -> None:
        if not is_founder:
            raise PermissionError("Only the founder/policy administrator can change agent status.")
        with self.db.transaction() as conn:
            conn.execute("UPDATE agents SET status = ? WHERE id = ?", (status, agent_id))
        if agent_id in self._manifests:
            self._manifests[agent_id].status = status
