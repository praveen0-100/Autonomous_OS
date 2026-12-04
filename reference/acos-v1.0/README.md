# ACOS — Autonomous Company Operating System (v1.0)

**One founder. One operating system. Multiple autonomous departments.**

ACOS is a modular, event-driven, AI-native enterprise operating platform designed to run a technology company with coordinated AI agents and deterministic automation under guarded founder authority.

## Architecture Highlights
- **Core Architecture**: Modular monolith (`backend/`) + isolated cloud/local workers (`workers/`).
- **Backend**: Python 3.11 + FastAPI + Pydantic.
- **Database**: PostgreSQL with Row-Level Security (RLS) (`database/migrations/001_initial_schema.sql`), plus a zero-dependency SQLite runtime adapter for local development and automated verification.
- **Autonomy Control Plane (`backend/autonomy/`)**:
  - **20-Agent Registry (`agents/`)**: Versioned YAML manifests with explicit capabilities, denied capabilities, and budget caps.
  - **Policy Engine & Tool Gateway**: 11-step server-side authorization decision algorithm (`R0–R4` risk classification, `P0–P5` permission levels, tenant isolation, and founder approvals bound to payload hash & expiry).
  - **Budget Controller**: Normal, Economy, and Emergency operating modes with per-task, per-agent, and daily limits.
  - **Model Router**: Provider-independent gateway (`OpenAICompatibleProvider`, `LocalLlamaCppProvider`, `OllamaProvider`, `CloudModelProvider`, `EmbeddingProvider`).
  - **Memory**: 6-namespace knowledge store (`company`, `customer`, `product`, `technical`, `operations`, `learning`) treating retrieved content strictly as untrusted data.
- **Durable Workflows (`backend/workflows/`)**: Temporal-compatible workflow engine with idempotency, event outbox, bounded 3-attempt repair loops, and 5 core business workflows (Customer Acquisition/Onboarding, Product Delivery, Engineering Release, Support Resolution, Billing Reconciliation).

## Quickstart (Local Verification)

```bash
# Run the full test suite (unit, integration, security acceptance, evaluations)
PYTHONPATH=. python3 -m unittest discover -s tests -p "test_*.py" -v

# Start the ACOS API server
PYTHONPATH=. python3 -m uvicorn backend.api.main:app --host 0.0.0.0 --port 8000
```
