from pathlib import Path
from typing import Any, Optional
import yaml
from pydantic import BaseModel
from backend.autonomy.registry.agent_registry import AgentManifest
from backend.core.config.settings import settings


class PolicyDecision(BaseModel):
    allowed: bool
    risk_level: str
    requires_approval: bool
    reason: str


class PolicyEngine:
    def __init__(self, policies_dir: Optional[Path] = None):
        self.policies_dir = policies_dir or settings.policies_dir
        self.autonomy = yaml.safe_load((self.policies_dir / "autonomy.yaml").read_text(encoding="utf-8"))
        self.permissions = yaml.safe_load((self.policies_dir / "permissions.yaml").read_text(encoding="utf-8"))
        self.constitution = yaml.safe_load((self.policies_dir / "constitution.yaml").read_text(encoding="utf-8"))

    def evaluate(
        self,
        *,
        agent: AgentManifest,
        action: str,
        arguments: dict[str, Any],
        is_founder: bool = False,
    ) -> PolicyDecision:
        if agent.status != "active":
            return PolicyDecision(
                allowed=False,
                risk_level="R4",
                requires_approval=False,
                reason=f"Agent '{agent.id}' is disabled (status={agent.status}).",
            )

        # Global denied capabilities check
        global_denied = set(self.permissions.get("denied_for_all_agents", []))
        if action in global_denied or action in set(agent.denied_capabilities):
            return PolicyDecision(
                allowed=False,
                risk_level="R4",
                requires_approval=False,
                reason=f"Action '{action}' is explicitly denied for agent '{agent.id}'.",
            )

        # Action policy lookup (default deny)
        action_cfg = self.autonomy.get("actions", {}).get(action)
        if not action_cfg:
            return PolicyDecision(
                allowed=False,
                risk_level="R3",
                requires_approval=False,
                reason=f"Action '{action}' is not defined in autonomy policy (default deny).",
            )

        risk = action_cfg.get("risk", "R3")
        allowed_agents = action_cfg.get("allowed_agents", [])

        if "*" not in allowed_agents and agent.id not in allowed_agents:
            return PolicyDecision(
                allowed=False,
                risk_level=risk,
                requires_approval=False,
                reason=f"Agent '{agent.id}' is not in allowed_agents for '{action}'.",
            )

        if action not in agent.capabilities and "*" not in allowed_agents:
            return PolicyDecision(
                allowed=False,
                risk_level=risk,
                requires_approval=False,
                reason=f"Agent '{agent.id}' lacks capability '{action}' in its manifest.",
            )

        # Business constraints check (e.g., billing.refund.execute)
        constraints = action_cfg.get("constraints", {})
        if action == "billing.refund.execute":
            max_amt = float(constraints.get("max_amount_usd", 10.0))
            amt = float(arguments.get("amount_usd", 0.0))
            if not arguments.get("verified_payment", False):
                return PolicyDecision(
                    allowed=False,
                    risk_level=risk,
                    requires_approval=False,
                    reason="Refund requires a verified original payment.",
                )
            if amt > max_amt and not is_founder:
                return PolicyDecision(
                    allowed=True,
                    risk_level=risk,
                    requires_approval=True,
                    reason=f"Refund amount ${amt:.2f} exceeds policy limit ${max_amt:.2f}; founder approval required.",
                )

        approval_mode = action_cfg.get("approval", "none")
        requires_approval = approval_mode == "founder" and not is_founder

        return PolicyDecision(
            allowed=True,
            risk_level=risk,
            requires_approval=requires_approval,
            reason="Permitted by policy" if not requires_approval else "Founder approval required",
        )
