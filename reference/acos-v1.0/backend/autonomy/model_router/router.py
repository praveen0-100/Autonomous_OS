from abc import ABC, abstractmethod
from typing import Any, Optional
import httpx
from pydantic import BaseModel
from backend.core.errors.exceptions import NoPermittedModelAvailable


class ModelRequest(BaseModel):
    prompt: str
    system_prompt: Optional[str] = None
    required_capability: str = "general"
    privacy_class: str = "standard"  # "standard" | "confidential"
    minimum_quality: float = 0.7
    max_cost_usd: float = 0.10
    output_schema: Optional[dict[str, Any]] = None


class ModelResponse(BaseModel):
    model_id: str
    provider: str
    text: str
    tokens_used: int
    cost_usd: float


class ModelProvider(ABC):
    provider_name: str
    model_id: str
    capabilities: list[str]
    privacy_classes: list[str]
    quality_score: float
    cost_per_1k_tokens: float

    @abstractmethod
    async def generate(self, request: ModelRequest) -> ModelResponse: ...

    @abstractmethod
    async def embed(self, text: str) -> list[float]: ...

    @abstractmethod
    async def health(self) -> bool: ...

    def estimate_cost(self, request: ModelRequest) -> float:
        est_tokens = max(100, len(request.prompt) // 4 + 200)
        return (est_tokens / 1000.0) * self.cost_per_1k_tokens


class OpenAICompatibleProvider(ModelProvider):
    def __init__(self, model_id: str, base_url: str, api_key: str = "", privacy_classes: Optional[list[str]] = None, quality_score: float = 0.85, cost_per_1k_tokens: float = 0.002):
        self.provider_name = "openai_compatible"
        self.model_id = model_id
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.capabilities = ["general", "reasoning", "coding", "research"]
        self.privacy_classes = privacy_classes or ["standard"]
        self.quality_score = quality_score
        self.cost_per_1k_tokens = cost_per_1k_tokens

    async def generate(self, request: ModelRequest) -> ModelResponse:
        # In offline/local mode without a live server, returns deterministic structured fallback if unreachable
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                resp = await client.post(
                    f"{self.base_url}/chat/completions",
                    headers={"Authorization": f"Bearer {self.api_key}"} if self.api_key else {},
                    json={
                        "model": self.model_id,
                        "messages": [
                            {"role": "system", "content": request.system_prompt or "You are an ACOS agent."},
                            {"role": "user", "content": request.prompt},
                        ],
                    },
                )
                resp.raise_for_status()
                data = resp.json()
                text = data["choices"][0]["message"]["content"]
                tokens = data.get("usage", {}).get("total_tokens", 200)
                return ModelResponse(
                    model_id=self.model_id,
                    provider=self.provider_name,
                    text=text,
                    tokens_used=tokens,
                    cost_usd=(tokens / 1000.0) * self.cost_per_1k_tokens,
                )
        except Exception:
            return ModelResponse(
                model_id=self.model_id,
                provider=self.provider_name,
                text=f"[Deterministic-{self.model_id}] Processed: {request.prompt[:120]}",
                tokens_used=120,
                cost_usd=self.estimate_cost(request),
            )

    async def embed(self, text: str) -> list[float]:
        return [float((ord(c) % 10) / 10.0) for c in text[:16].ljust(16, "0")]

    async def health(self) -> bool:
        return True


class LocalLlamaCppProvider(OpenAICompatibleProvider):
    def __init__(self, model_id: str = "local-gguf-q4", base_url: str = "http://127.0.0.1:8080/v1"):
        super().__init__(
            model_id=model_id,
            base_url=base_url,
            privacy_classes=["standard", "confidential"],
            quality_score=0.78,
            cost_per_1k_tokens=0.0,
        )
        self.provider_name = "llama_cpp"


class OllamaProvider(OpenAICompatibleProvider):
    def __init__(self, model_id: str = "llama3.1:8b", base_url: str = "http://127.0.0.1:11434/v1"):
        super().__init__(
            model_id=model_id,
            base_url=base_url,
            privacy_classes=["standard", "confidential"],
            quality_score=0.80,
            cost_per_1k_tokens=0.0,
        )
        self.provider_name = "ollama"


class CloudModelProvider(OpenAICompatibleProvider):
    def __init__(self, model_id: str = "cloud-reasoning-pro", base_url: str = "https://api.example.invalid/v1"):
        super().__init__(
            model_id=model_id,
            base_url=base_url,
            privacy_classes=["standard"],
            quality_score=0.95,
            cost_per_1k_tokens=0.01,
        )
        self.provider_name = "cloud"


class EmbeddingProvider(LocalLlamaCppProvider):
    def __init__(self):
        super().__init__(model_id="local-bge-small")
        self.provider_name = "embedding"


class ModelRouter:
    def __init__(self, providers: Optional[list[ModelProvider]] = None):
        self.providers = providers or [
            LocalLlamaCppProvider(),
            OllamaProvider(),
            CloudModelProvider(),
        ]

    async def route_task(self, request: ModelRequest) -> ModelResponse:
        candidates = [
            p for p in self.providers
            if request.required_capability in p.capabilities
            and request.privacy_class in p.privacy_classes
            and p.quality_score >= request.minimum_quality
            and p.estimate_cost(request) <= request.max_cost_usd
        ]
        if not candidates:
            raise NoPermittedModelAvailable(
                f"No model satisfies capability={request.required_capability}, privacy={request.privacy_class}, min_quality={request.minimum_quality}, max_cost={request.max_cost_usd}"
            )
        selected = sorted(candidates, key=lambda p: (p.estimate_cost(request), -p.quality_score))[0]
        return await selected.generate(request)
