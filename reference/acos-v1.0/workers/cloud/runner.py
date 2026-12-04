"""Zone A — Cloud Worker Runner."""
import asyncio
from backend.core.db.database import db
from backend.autonomy.registry.agent_registry import AgentRegistry


async def main() -> None:
    registry = AgentRegistry(database=db)
    print(f"[ACOS Cloud Worker] Ready with {len(registry.list_agents())} registered agents.")


if __name__ == "__main__":
    asyncio.run(main())
