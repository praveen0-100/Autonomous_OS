from pathlib import Path
import os
from pydantic import BaseModel


class Settings(BaseModel):
    app_name: str = "ACOS — Autonomous Company Operating System"
    version: str = "1.0.0"
    env: str = os.getenv("ACOS_ENV", "development")
    base_dir: Path = Path(__file__).resolve().parents[3]
    policies_dir: Path = base_dir / "policies"
    agents_dir: Path = base_dir / "agents"
    evaluations_dir: Path = base_dir / "evaluations"
    db_path: str = os.getenv("ACOS_LOCAL_DB_PATH", str(base_dir / "acos_runtime.db"))
    token_secret: str = os.getenv("ACOS_TOKEN_SECRET", "acos-dev-secret-change-in-prod")
    payment_webhook_secret: str = os.getenv("ACOS_PAYMENT_WEBHOOK_SECRET", "acos-stripe-test-secret")
    local_llama_url: str = os.getenv("ACOS_LOCAL_LLAMA_URL", "http://127.0.0.1:8080/v1")


settings = Settings()
