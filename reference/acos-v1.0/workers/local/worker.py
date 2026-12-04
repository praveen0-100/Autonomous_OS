"""Zone B — Private Local Worker (Outbound-initiated polling only; never exposes local inference to public internet)."""
from backend.autonomy.model_router.router import LocalLlamaCppProvider, ModelRequest


async def process_confidential_task(prompt: str) -> str:
    provider = LocalLlamaCppProvider()
    resp = await provider.generate(
        ModelRequest(prompt=prompt, privacy_class="confidential", required_capability="reasoning")
    )
    # Return minimum required result only
    return resp.text
