import base64
import hashlib
import hmac
import json
import time
from typing import Optional
from pydantic import BaseModel
from backend.core.config.settings import settings
from backend.core.errors.exceptions import AuthenticationError


class AuthContext(BaseModel):
    actor_type: str  # "founder" | "user" | "agent" | "system"
    actor_id: str
    organization_id: Optional[str] = None
    role: str = "member"
    is_founder: bool = False


def create_token(ctx: AuthContext, ttl_seconds: int = 86400) -> str:
    payload = ctx.dict()
    payload["exp"] = int(time.time()) + ttl_seconds
    raw = base64.urlsafe_b64encode(json.dumps(payload, sort_keys=True).encode()).decode()
    sig = hmac.new(settings.token_secret.encode(), raw.encode(), hashlib.sha256).hexdigest()
    return f"{raw}.{sig}"


def verify_token(token: str) -> AuthContext:
    try:
        raw, sig = token.split(".", 1)
    except ValueError as exc:
        raise AuthenticationError("Malformed token") from exc

    expected = hmac.new(settings.token_secret.encode(), raw.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        raise AuthenticationError("Invalid token signature")

    data = json.loads(base64.urlsafe_b64decode(raw.encode()).decode())
    if data.get("exp", 0) < int(time.time()):
        raise AuthenticationError("Token expired")

    return AuthContext(
        actor_type=data["actor_type"],
        actor_id=data["actor_id"],
        organization_id=data.get("organization_id"),
        role=data.get("role", "member"),
        is_founder=bool(data.get("is_founder", False)),
    )
