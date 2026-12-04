import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional
import yaml
from backend.core.config.settings import settings
from backend.core.db.database import Database, db as default_db
from backend.core.errors.exceptions import BudgetExceededError


class BudgetController:
    def __init__(self, policies_dir: Optional[Path] = None, database: Optional[Database] = None):
        self.policies_dir = policies_dir or settings.policies_dir
        self.db = database or default_db
        self.config = yaml.safe_load((self.policies_dir / "budgets.yaml").read_text(encoding="utf-8"))

    def _today_period(self) -> str:
        return datetime.now(timezone.utc).strftime("%Y-%m-%d")

    def get_operating_mode(self) -> str:
        period = self._today_period()
        daily_limit = float(self.config["limits"]["company_daily_usd"])
        with self.db.connect() as conn:
            row = conn.execute(
                "SELECT spent_amount FROM budgets WHERE scope_type = 'company' AND scope_id = 'global' AND period_start = ?",
                (period,),
            ).fetchone()
        spent = float(row["spent_amount"]) if row else 0.0
        ratio = spent / daily_limit if daily_limit > 0 else 1.0
        if ratio >= 1.0:
            return "emergency"
        if ratio >= 0.90:
            return "economy"
        return "normal"

    def check_and_reserve(
        self,
        *,
        scope_type: str,
        scope_id: str,
        estimated_cost: float,
        limit_override: Optional[float] = None,
    ) -> None:
        period = self._today_period()
        limits = self.config["limits"]
        default_limit = float(
            limit_override
            if limit_override is not None
            else limits.get(f"{scope_type}_daily_usd", limits.get("default_task_usd", 0.50))
        )
        with self.db.transaction() as conn:
            row = conn.execute(
                "SELECT id, limit_amount, spent_amount FROM budgets WHERE scope_type = ? AND scope_id = ? AND period_start = ?",
                (scope_type, scope_id, period),
            ).fetchone()
            if not row:
                conn.execute(
                    "INSERT INTO budgets (id, scope_type, scope_id, period_start, limit_amount, spent_amount) VALUES (?, ?, ?, ?, ?, 0.0)",
                    (str(uuid.uuid4()), scope_type, scope_id, period, default_limit),
                )
                limit_amt = default_limit
                spent_amt = 0.0
            else:
                limit_amt = float(row["limit_amount"])
                spent_amt = float(row["spent_amount"])

            if spent_amt + estimated_cost > limit_amt:
                raise BudgetExceededError(
                    f"Budget exceeded for {scope_type}:{scope_id} (spent={spent_amt:.4f}, requested={estimated_cost:.4f}, limit={limit_amt:.4f})"
                )

            conn.execute(
                "UPDATE budgets SET spent_amount = spent_amount + ? WHERE scope_type = ? AND scope_id = ? AND period_start = ?",
                (estimated_cost, scope_type, scope_id, period),
            )
