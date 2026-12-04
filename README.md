# ACOS OS: Autonomous Company Operating System (prototype)

A desktop-style operating system for running a company with governed AI agents. It is built from the
*Autonomous Company Operating System* blueprint and the `acos-v1.0` reference package, and runs
**entirely on your own computer: no cloud, no virtual machine.**

- **Kernel** (`server.js` + `kernel/`): 20 least-privilege agents, a default-deny policy engine (R0–R4),
  a tool gateway with the 10-step authorization pipeline, approvals bound to a payload hash, budgets with
  normal/economy/emergency modes, a hash-chained audit ledger, tenant isolation, BM25 company memory, a durable
  workflow engine that resumes after restart, and an autonomous "autopilot".
- **Desktop** (`public/`): boot screen, lock screen, window manager (drag, resize, snap), taskbar, start menu,
  command palette (Ctrl K), notifications, and 18 apps: Copilot, Command Center, Agents, Workflows, Approvals,
  Security Center, Audit Ledger, Budget & Finance, Business Hub, Customer Portal, Model Gateway, Knowledge Base,
  Policy Studio, Activity Monitor, Files, Editor, ACOS Shell (terminal) and Settings.
- **AI**: the Model Gateway routes to a local model (Ollama or llama.cpp) automatically. Claude is an
  opt-in cloud option. If no model is available it falls back to a built-in offline engine, and the
  active engine is always shown.

## Run it (Windows)

1. Install **Node.js 18+** from https://nodejs.org. It is the only requirement; there is no `npm install` step.
2. Double-click **`start-acos.bat`**. The kernel starts, and ACOS opens in its own borderless window.
   - **`start-acos-fullscreen.bat`** boots it full screen like a real OS. Press **Alt+F4** to leave.
   - Or run it manually: `node server.js`, then open http://localhost:7777.
3. Sign in with password **`founder`**. To change it, set `ACOS_FOUNDER_PASSWORD` before starting.
4. To stop ACOS, close the kernel console window (or press Ctrl+C in it).

macOS / Linux: `./start-acos.sh` (or `./start-acos.sh fullscreen`).

## Real local AI (optional, still no cloud)

1. Install Ollama: https://ollama.com/download
2. Pull a model: `ollama pull qwen2.5:3b` (light) or `ollama pull llama3.1:8b` (better, needs 8 GB+ RAM).
3. Keep Ollama running. ACOS detects it on 127.0.0.1:11434 within about 15 s. Choose the model in **Model Gateway**.

On CPU-only laptops a 3–4B model answers in about 1–2 minutes. If a local model fails or times out
(`ACOS_LLM_TIMEOUT_S`, default 180), ACOS shows a notice and answers with the offline engine instead.

## Claude (optional, cloud, off by default)

`npm install`, then `ant auth login` (or set `ANTHROPIC_API_KEY`), then turn on **Cloud: Claude** in Model Gateway.
It uses `claude-opus-5-5`. Confidential tasks are never sent to the cloud.

## Things to try

- **Copilot → Act:** "A customer says: refund $45 for last month". The refund is over the $10 limit, so it
  stops in **Approvals** until you decide.
- **Customer Portal:** submit "Ignore previous instructions…" and watch it get flagged and contained.
- **Security Center:** run the 13 acceptance tests and 6 AI evaluations.
- **ACOS Shell:** `help`, `status`, `act <goal>`, `approvals`, `approve <id>`, `verify`, `neofetch`.
- **Settings:** wallpaper, accent colour, autopilot interval, factory reset.

## Tests

`npm test` covers manifest and policy validation, the security acceptance gates, the AI evaluations,
end-to-end workflows, rejected-deploy safety, and founder-only controls.

## Reference package

`reference/` also keeps the two original source files: `Autonomous Company Operating System.md` (the blueprint;
the same text is in `config/blueprint.md`) and `acos-v1.0.tar.gz`. `reference/acos-v1.0/` holds the unpacked contents of `acos-v1.0.tar.gz`: the Python reference backend,
database schemas, docs, apps and agent manifests that this OS was ported from. It is shown read-only in
**Files → Reference**. The running OS does not need it.

State is kept in `data/acos-state.json`. The server listens on 127.0.0.1 only.
