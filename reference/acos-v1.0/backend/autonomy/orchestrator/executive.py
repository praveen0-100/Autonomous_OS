from typing import Any, Optional
from backend.autonomy.agent_runtime.runtime import AgentRuntime
from backend.core.identity.auth import AuthContext


class ExecutiveOrchestrator:
    """A01: Coordinates company workflows under policy constraints without unrestricted authority."""

    def __init__(self, runtime: AgentRuntime):
        self.runtime = runtime

    async def coordinate(self, auth: AuthContext, objective: str, target_agent_id: str, workflow_id: Optional[str] = None) -> dict[str, Any]:
        result = await self.runtime.run(
            auth=auth,
            agent_id=target_agent_id,
            task_input=objective,
            workflow_id=workflow_id,
        )
        return result.dict()
