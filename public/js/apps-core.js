/* Core apps: Copilot, Command Center, Agents, Workflows, Approvals. */
'use strict';
(function (A) {
  const E = A.esc;
  const TERMINAL = ['COMPLETED', 'FAILED', 'BLOCKED', 'CANCELLED', 'EXPIRED', 'REQUIRES_APPROVAL'];
  const LIFECYCLE = ['CREATED', 'VALIDATING_INPUT', 'AUTHORIZED', 'PLANNING', 'EXECUTING', 'VERIFYING', 'COMPLETED'];

  // ------------------------------------------------------------ shared: agent run trace
  A.renderRun = function (run, children = []) {
    const lc = LIFECYCLE.map((s) => `<span class="${run.status === s ? 'cur' : ''}">${s}</span>`).join('');
    const steps = run.steps.map((s) => {
      if (s.type === 'route') return `<div class="st dim">⇢ ${E(s.text)}</div>`;
      if (s.type === 'thought') return `<div class="st"><span class="badge info">think</span><span class="muted">${E(s.text)}</span></div>`;
      if (s.type === 'security') return `<div class="st"><span class="badge bad">security</span><span>${E(s.text)}</span></div>`;
      if (s.type === 'error') return `<div class="st"><span class="badge bad">error</span><span>${E(s.text)}</span></div>`;
      if (s.type === 'tool') {
        const child = s.tool === 'task.dispatch' ? children.find((c) => c.agent_id === s.args?.agent_id) : null;
        const st = s.status === 'running' ? '<span class="spin"></span>' : A.badge(s.status === 'allowed' ? 'ALLOW' : s.status === 'approval' ? 'APPROVAL' : 'DENY');
        const detail = s.error ? `<div class="small" style="color:#fca5a5">${E(s.error)}</div>` : s.result ? `<div class="small dim mono ellipsis" style="max-width:560px">${E(JSON.stringify(s.result).slice(0, 220))}</div>` : '';
        return `<div class="st">${st}<div><span class="mono">${E(s.tool)}</span> <span class="dim mono small">${E(JSON.stringify(s.args || {}).slice(0, 120))}</span>${detail}
          ${child ? `<div class="child"><b>${E(child.agent_name)}</b> ${A.badge(child.status)}${A.renderRun(child)}</div>` : ''}</div></div>`;
      }
      return '';
    }).join('');
    const out = TERMINAL.includes(run.status) && run.output?.final ? `<div class="md" style="margin-top:8px">${A.md(run.output.final)}</div>` : '';
    const appr = run.status === 'REQUIRES_APPROVAL' ? `<div style="margin-top:8px"><button class="btn sm primary" data-open="approvals">Review in Approvals</button></div>` : '';
    return `<div class="lifecycle">${lc}${['FAILED', 'BLOCKED', 'CANCELLED', 'REQUIRES_APPROVAL'].includes(run.status) ? `<span class="cur" style="background:rgba(248,113,113,.35)">${run.status}</span>` : ''}</div><div class="trace">${steps || '<div class="st dim">starting…</div>'}</div>${run.error ? `<div class="small" style="color:#fca5a5;margin-top:6px">${E(run.error)}</div>` : ''}${out}${appr}`;
  };
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-open]'); if (b) A.open(b.dataset.open, b.dataset.arg ? { arg: b.dataset.arg } : {}); });

  // Watches a run and its children via the live stream.
  A.watchRun = function (win, runId, onUpdate) {
    const runs = new Map();
    const paint = () => { const root = runs.get(runId); if (root) onUpdate(root, [...runs.values()].filter((r) => r.parent_run_id === runId)); };
    win.on('run', (r) => { if (r.id === runId || r.parent_run_id === runId) { runs.set(r.id, r); paint(); } });
    A.get('/api/runs/' + runId).then((r) => { if (!runs.has(r.id)) runs.set(r.id, r); paint(); }).catch(() => {});
  };

  // ------------------------------------------------------------ Copilot
  const copilotLog = [];
  A.registerApp({
    id: 'copilot', title: 'ACOS Copilot', icon: 'copilot', colors: ['#8b5cf6', '#22d3ee'], w: 820, h: 680, pinned: true, desktop: true,
    mount(win, opts) {
      let mode = 'act';
      win.body.innerHTML = `<div class="cp">
        <div class="cp-head"><div class="seg"><button data-m="ask">Ask</button><button data-m="act" class="on">Act</button></div>
          <select class="input" style="width:190px" data-tenant></select>
          <span class="small muted grow" data-hint></span><span class="small" data-model></span></div>
        <div class="cp-log" data-log></div>
        <div class="cp-input"><textarea class="input" rows="1" data-in placeholder="Tell the company what to do…"></textarea><button class="btn primary" data-send><span class="i">${A.icons.send}</span></button></div></div>`;
      const $ = (s) => win.body.querySelector(s);
      const log = $('[data-log]'), input = $('[data-in]');
      const hint = () => { $('[data-hint]').textContent = mode === 'act' ? 'Act: the Executive Orchestrator plans and dispatches agents through the policy gateway.' : 'Ask: answers from live state and company knowledge. Nothing is executed.'; input.placeholder = mode === 'act' ? 'Tell the company what to do…' : 'Ask about the company, policies, the blueprint…'; };
      win.body.querySelectorAll('[data-m]').forEach((b) => b.onclick = () => { mode = b.dataset.m; win.body.querySelectorAll('[data-m]').forEach((x) => x.classList.toggle('on', x === b)); hint(); input.focus(); });
      const sel = $('[data-tenant]');
      sel.innerHTML = A.state.tenants.map((t) => `<option value="${t.id}" ${t.id === A.tenant ? 'selected' : ''}>${E(t.name)}</option>`).join('');
      sel.onchange = () => { A.tenant = sel.value; localStorage.setItem('acos.tenant', A.tenant); };
      const paintModel = () => { const m = A.state.system?.models?.active; if (m) $('[data-model]').innerHTML = `<span class="dot ${m.provider === 'builtin' ? 'warn' : 'ok'}"></span> ${E(m.label)}`; };
      paintModel(); win.on('system', paintModel); hint();

      const scroll = () => { log.scrollTop = log.scrollHeight; };
      const bubble = (cls, html) => { const d = document.createElement('div'); d.className = 'msg ' + cls; d.innerHTML = html; log.appendChild(d); scroll(); return d; };
      const welcome = () => {
        const d = bubble('ai', `<div class="md">${A.md('**Good to see you, founder.** I coordinate ACOS Labs\' 20 AI agents under your authority.\n\nIn **Act** mode your request goes to the Executive Orchestrator. It routes work to specialist agents and durable workflows. Every action passes the policy gateway, and high-impact actions wait for your approval.')}</div>
          <div class="suggest" style="margin-top:10px">${['Qualify our new leads and research the AI analytics market', 'A customer says: refund $8, I was overcharged', 'Build a feature: add Slack alerts for KPI thresholds', 'Refund $45 to the customer for last month', 'Give me a company status summary', 'Onboard a new customer for Lumen Grid'].map((s) => `<button>${E(s)}</button>`).join('')}</div>`);
        d.querySelectorAll('.suggest button').forEach((b) => b.onclick = () => { if (/status summary/.test(b.textContent)) win.body.querySelector('[data-m="ask"]').click(); input.value = b.textContent; send(); });
      };
      if (!copilotLog.length) welcome();
      else copilotLog.forEach((m) => { if (m.role === 'user') bubble('user', E(m.content)); else bubble('ai', `<div class="md">${A.md(m.content)}</div>`); });

      async function ask(text) {
        copilotLog.push({ role: 'user', content: text });
        const d = bubble('ai', '<div class="md cursor"></div>');
        const body = d.querySelector('.md');
        let acc = '';
        try {
          const res = await fetch('/api/copilot/ask', { method: 'POST', headers: { 'content-type': 'application/json', 'x-acos-token': A.token, 'x-acos-tenant': A.tenant }, body: JSON.stringify({ messages: copilotLog.filter((m) => !m.act).slice(-12).map(({ role, content }) => ({ role, content })) }) });
          const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
          for (;;) {
            const { value, done } = await reader.read(); if (done) break;
            buf += dec.decode(value, { stream: true });
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, i); buf = buf.slice(i + 1);
              if (!line.trim()) continue;
              const j = JSON.parse(line);
              if (j.t === 'tok') { acc += j.v; body.innerHTML = A.md(acc); scroll(); }
              else if (j.t === 'done') d.insertAdjacentHTML('beforeend', `<div class="meta"><span>${E(j.provider)} · ${E(j.model)}</span>${j.tokens ? `<span>${j.tokens} tokens</span>` : ''}${(j.sources || []).map((s) => `<span class="chip">${E(s.title)}</span>`).join('')}</div>`);
              else if (j.t === 'error') { acc += `\n\n**Error:** ${j.v}`; body.innerHTML = A.md(acc); }
            }
          }
        } catch (e) { acc += `\n\n**Error:** ${e.message}`; body.innerHTML = A.md(acc); }
        body.classList.remove('cursor');
        copilotLog.push({ role: 'assistant', content: acc });
      }

      async function act(text) {
        copilotLog.push({ role: 'user', content: text, act: true });
        const d = bubble('ai', `<div class="row"><b>Executive Orchestrator</b><span data-st></span><span class="small dim right" data-tenantlbl>${E(A.tenantName(A.tenant))}</span></div><div data-trace><span class="spin"></span></div>`);
        try {
          const { run_id } = await A.post('/api/copilot/act', { message: text });
          A.watchRun(win, run_id, (run, children) => {
            d.querySelector('[data-st]').innerHTML = A.badge(run.status);
            d.querySelector('[data-trace]').innerHTML = A.renderRun(run, children);
            if (TERMINAL.includes(run.status) && !d.dataset.done) { d.dataset.done = 1; copilotLog.push({ role: 'assistant', content: run.output?.final || run.status, act: true }); }
            scroll();
          });
        } catch (e) { d.querySelector('[data-trace]').innerHTML = `<span style="color:#fca5a5">${E(e.message)}</span>`; }
      }

      function send() {
        const text = input.value.trim();
        if (!text) return;
        input.value = ''; input.style.height = '';
        bubble('user', E(text));
        (mode === 'act' ? act : ask)(text);
      }
      $('[data-send]').onclick = send;
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
      input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(160, input.scrollHeight) + 'px'; });
      win.onReopen = (o) => { if (o.prompt) { input.value = o.prompt; if (o.mode) win.body.querySelector(`[data-m="${o.mode}"]`).click(); send(); } };
      if (opts.prompt) win.onReopen(opts);
      setTimeout(() => input.focus(), 50);
    },
  });

  // ------------------------------------------------------------ Command Center
  A.registerApp({
    id: 'command', title: 'Command Center', icon: 'command', colors: ['#6366f1', '#0ea5e9'], w: 1080, h: 700, pinned: true, desktop: true,
    mount(win) {
      win.body.innerHTML = `<div class="app"><div class="row"><div><h2>Command Center</h2><p class="sub">One founder. One operating system. Twenty autonomous agents.</p></div>
        <div class="right row"><span class="small muted">Autonomous mode</span><button class="toggle" data-ap></button><button class="btn sm" data-tick><span class="i">${A.icons.bolt}</span>Trigger event</button></div></div>
        <div class="grid g4" data-kpis></div>
        <div class="grid" style="grid-template-columns:1.4fr 1fr;margin-top:12px">
          <div class="card"><div class="row"><b>Live operations feed</b><span class="right small dim" data-rate></span></div><div data-feed style="height:300px;overflow:auto;margin-top:8px"></div></div>
          <div class="grid" style="align-content:start">
            <div class="card"><b>Workflows</b><div class="row" style="margin-top:8px" data-wf></div></div>
            <div class="card"><b>Autonomy controls</b><div data-ctl class="small" style="margin-top:8px"></div></div>
          </div></div>
        <h3>Departments</h3><div class="grid g4" data-depts></div></div>`;
      const $ = (s) => win.body.querySelector(s);
      const feed = $('[data-feed]');
      const line = (html, at) => { const d = document.createElement('div'); d.className = 'feed-line'; d.innerHTML = `<time>${A.time(at)}</time><div>${html}</div>`; feed.prepend(d); while (feed.children.length > 120) feed.lastChild.remove(); };
      A.get('/api/audit?limit=40').then((rows) => rows.reverse().forEach((a) => line(auditText(a), a.occurred_at)));
      win.on('audit', (a) => line(auditText(a), a.occurred_at));
      win.on('autopilot', (a) => line(`<span class="badge info">autopilot</span> ${E(a.event)}`, a.at));
      $('[data-ap]').onclick = async () => { const s = A.state.system.autopilot; await A.post('/api/autopilot', { enabled: !s.enabled }); A.refreshSystem(); };
      $('[data-tick]').onclick = () => A.post('/api/autopilot/tick').then(A.refreshSystem);

      async function paint() {
        const s = A.state.system; if (!s) return;
        const c = s.counts, b = s.budget;
        $('[data-ap]').classList.toggle('on', s.autopilot.enabled);
        $('[data-kpis]').innerHTML = [
          ['MRR', A.money(c.mrr_usd, 0), `${c.tenants} customer tenants`],
          ['Workflow reliability', A.pct(c.workflow_reliability), `${c.workflows_completed}/${c.workflows} completed`],
          ['Pending approvals', c.approvals_pending, 'founder decisions', 'approvals'],
          ['Spend today', A.money(b.company.spent, 3), `of ${A.money(b.company.limit)} · ${b.mode.toUpperCase()}`, 'finance'],
          ['Agent runs', c.runs, `${c.runs_completed} completed`, 'agents'],
          ['Tool calls', c.tool_calls, 'through the policy gateway', 'audit'],
          ['Actions denied', c.denied_actions, 'by policy / tenancy', 'security'],
          ['Injections flagged', c.injections_blocked, 'contained as untrusted data', 'security'],
        ].map(([l, v, sub, app]) => `<div class="card kpi ${app ? 'click' : ''}" ${app ? `data-open="${app}"` : ''}><small>${l}</small><b>${v}</b><em>${sub}</em></div>`).join('');
        $('[data-rate]').textContent = `${s.metrics.events_per_min} events/min`;
        const wfs = await A.get('/api/workflows');
        const cnt = (st) => wfs.filter((w) => w.status === st).length;
        const parts = [{ l: 'completed', v: cnt('completed'), color: '#34d399' }, { l: 'running', v: cnt('running'), color: '#8b6cff' }, { l: 'waiting approval', v: cnt('waiting_approval'), color: '#fbbf24' }, { l: 'blocked/cancelled', v: cnt('blocked') + cnt('cancelled'), color: '#f87171' }];
        $('[data-wf]').innerHTML = A.donut(parts, 110) + `<div class="small" style="display:grid;gap:4px">${parts.map((p) => `<div class="row"><span class="dot" style="background:${p.color}"></span>${p.l}<b class="right">${p.v}</b></div>`).join('')}<button class="btn sm" data-open="workflows" style="margin-top:6px">Open Workflows</button></div>`;
        $('[data-ctl]').innerHTML = `<div class="row"><span>AI model</span><b class="right">${E(s.models.active.label)}</b></div>
          <div class="row" style="margin-top:4px"><span>Operating mode</span><span class="right">${A.badge(s.mode.toUpperCase())}</span></div>
          <div class="row" style="margin-top:4px"><span>Autopilot</span><span class="right">${s.autopilot.enabled ? `every ${s.autopilot.interval}s · ${s.autopilot.ticks} events` : 'off'}</span></div>
          <div class="muted" style="margin-top:6px">${s.autopilot.last ? 'Last: ' + E(s.autopilot.last.event) : 'No autonomous events yet.'}</div>`;
        const agents = await A.get('/api/agents');
        const deps = {};
        agents.forEach((a) => { const d = deps[a.department] = deps[a.department] || { n: 0, runs: 0, spent: 0 }; d.n++; d.runs += a.runs; d.spent += a.spent_today; });
        $('[data-depts]').innerHTML = Object.entries(deps).map(([d, v]) => `<div class="card click" data-open="agents"><b style="text-transform:capitalize">${E(d)}</b><div class="small muted">${v.n} agent${v.n > 1 ? 's' : ''} · ${v.runs} runs · ${A.money(v.spent, 3)}</div></div>`).join('');
      }
      paint(); win.on('system', paint);
    },
  });
  function auditText(a) {
    const dec = A.badge(a.decision);
    const who = `<span class="mono small">${E(a.actor_id)}</span>`;
    return `${dec} ${who} → <span class="mono small">${E(a.action)}</span>${a.metadata?.reason ? ` <span class="small muted">${E(a.metadata.reason)}</span>` : ''}${a.organization_id && a.organization_id !== 'org-hq' ? ` <span class="small dim">@${E(A.tenantName(a.organization_id))}</span>` : ''}`;
  }
  A.auditText = auditText;

  // ------------------------------------------------------------ Agents
  A.registerApp({
    id: 'agents', title: 'Agents', icon: 'agents', colors: ['#10b981', '#0ea5e9'], w: 1060, h: 700, pinned: true, desktop: true,
    mount(win, opts) {
      win.body.innerHTML = `<div class="split"><div class="side" data-list></div><div class="main" data-detail><div class="empty">Select an agent</div></div></div>`;
      const $ = (s) => win.body.querySelector(s);
      let agents = [], sel = opts.arg || 'executive.orchestrator';
      async function load() {
        agents = await A.get('/api/agents');
        const by = {};
        agents.forEach((a) => (by[a.department] = by[a.department] || []).push(a));
        $('[data-list]').innerHTML = Object.entries(by).map(([d, list]) => `<div class="sm-label" style="margin:12px 14px 4px">${E(d)}</div>` + list.map((a) => `<div class="list-item ${a.id === sel ? 'on' : ''}" data-id="${a.id}"><div class="row"><span class="dot ${a.status === 'active' ? 'ok' : 'bad'}"></span><b>${E(a.name)}</b><span class="right mono small dim">${E(a.code)}</span></div><div class="small dim mono">${E(a.id)}</div></div>`).join('')).join('');
        $('[data-list]').querySelectorAll('[data-id]').forEach((el) => el.onclick = () => { sel = el.dataset.id; load(); });
        detail();
      }
      async function detail() {
        const a = agents.find((x) => x.id === sel); if (!a) return;
        const runs = (await A.get('/api/runs?limit=200')).filter((r) => r.agent_id === a.id).slice(0, 12);
        const placeholder = { 'executive.orchestrator': 'Qualify new leads and draft a campaign for mid-market teams', 'support.agent': 'Customer says the CSV export of the monthly report fails', 'engineering.backend': 'Add rate limiting to the reports API', 'release.manager': 'Release the latest approved pull request', 'sales.agent': 'Qualify our new leads', 'security.analyst': 'Scan the latest branch for vulnerabilities' }[a.id] || `Give ${a.name} a task…`;
        $('[data-detail]').innerHTML = `<div class="app">
          <div class="row"><div class="app-ico" style="width:46px;height:46px;--c1:#10b981;--c2:#0ea5e9">${A.icons.agents}</div><div><h2>${E(a.name)} <span class="mono small dim">${E(a.code)} · v${E(a.version)}</span></h2><div class="muted">${E(a.purpose)}</div></div>
            <div class="right row"><span class="small muted">${a.status === 'active' ? 'Active' : 'Disabled'}</span><button class="toggle ${a.status === 'active' ? 'on' : ''}" data-toggle title="Founder control: enable/disable"></button></div></div>
          <div class="grid g4" style="margin-top:14px">
            <div class="card kpi"><small>Department</small><b style="font-size:16px;text-transform:capitalize">${E(a.department)}</b></div>
            <div class="card kpi"><small>Execution zone</small><b style="font-size:14px" class="mono">${E(a.runtime.execution_zone)}</b><em>max ${a.runtime.max_steps} steps · ${a.runtime.timeout_seconds}s</em></div>
            <div class="card kpi"><small>Model tier</small><b style="font-size:16px">${E(a.model_policy.tier)}</b><em>${a.model_policy.max_context_tokens} ctx tokens</em></div>
            <div class="card kpi"><small>Budget today</small><b style="font-size:16px">${A.money(a.spent_today, 3)} / ${A.money(a.budget.max_daily_cost_usd)}</b>${A.bar(a.spent_today, a.budget.max_daily_cost_usd)}</div></div>
          <h3>Capabilities (granted by manifest)</h3><div class="chips">${a.capabilities.map((c) => `<span class="chip">${E(c)}</span>`).join('')}</div>
          <h3>Denied capabilities</h3><div class="chips">${a.denied_capabilities.map((c) => `<span class="chip deny">${E(c)}</span>`).join('')}</div>
          <h3>Run a task</h3><div class="row"><input class="input" data-task placeholder="${E(placeholder)}"><select class="input" style="width:180px" data-tn>${A.state.tenants.map((t) => `<option value="${t.id}" ${t.id === A.tenant ? 'selected' : ''}>${E(t.name)}</option>`).join('')}</select><button class="btn primary" data-run><span class="i">${A.icons.play}</span>Run</button></div>
          <div class="card" data-live style="margin-top:10px;display:none"></div>
          <h3>Recent runs</h3>${runs.length ? `<table class="t"><thead><tr><th>Started</th><th>Task</th><th>Model</th><th>Tools</th><th>Status</th></tr></thead><tbody>${runs.map((r) => `<tr class="click" data-run-id="${r.id}"><td class="nowrap">${A.ago(r.started_at)}</td><td class="ellipsis" style="max-width:340px">${E(r.task)}</td><td class="small mono">${E(r.provider || '')}</td><td>${r.tool_calls}</td><td>${A.badge(r.status)}</td></tr>`).join('')}</tbody></table>` : '<div class="muted small">No runs yet.</div>'}
          <details style="margin-top:14px"><summary class="muted" style="cursor:pointer">Manifest (${E(a.source_file)})</summary><pre class="code">${E(JSON.stringify({ ...a, spent_today: undefined, runs: undefined, last_run: undefined }, null, 2))}</pre></details></div>`;
        $('[data-toggle]').onclick = async () => { try { await A.post(`/api/agents/${a.id}/status`, { status: a.status === 'active' ? 'disabled' : 'active' }); A.toast({ title: `${a.name} ${a.status === 'active' ? 'disabled' : 'enabled'}`, level: 'ok' }); load(); } catch (e) { A.toast({ title: 'Denied', body: e.message, level: 'error' }); } };
        const live = $('[data-live]');
        const runTask = async () => {
          const task = $('[data-task]').value.trim() || placeholder;
          A.tenant = $('[data-tn]').value; localStorage.setItem('acos.tenant', A.tenant);
          live.style.display = ''; live.innerHTML = '<span class="spin"></span>';
          const { run_id } = await A.post(`/api/agents/${a.id}/run`, { task });
          A.watchRun(win, run_id, (run, ch) => { live.innerHTML = `<div class="row"><b>${E(a.name)}</b>${A.badge(run.status)}<span class="small dim right">${E(run.provider || '')} ${E(run.model || '')}</span></div>${A.renderRun(run, ch)}`; });
        };
        $('[data-run]').onclick = runTask;
        $('[data-task]').onkeydown = (e) => { if (e.key === 'Enter') runTask(); };
        win.body.querySelectorAll('[data-run-id]').forEach((tr) => tr.onclick = async () => { const r = await A.get('/api/runs/' + tr.dataset.runId); live.style.display = ''; live.innerHTML = `<div class="row"><b>${E(r.task.slice(0, 90))}</b>${A.badge(r.status)}</div>${A.renderRun(r)}`; live.scrollIntoView({ behavior: 'smooth' }); });
      }
      load();
      win.onReopen = (o) => { if (o.arg) { sel = o.arg; load(); } };
    },
  });

  // ------------------------------------------------------------ Workflows
  const WF_INPUTS = {
    customer_onboarding: [['company', 'Company name', 'Lumen Grid'], ['plan', 'Plan (starter/pro/enterprise)', 'pro']],
    support_resolution: [['subject', 'Subject', 'Cannot export monthly report'], ['description', 'Description', 'The CSV export spins forever.']],
    engineering_release: [['requirement', 'Requirement', 'Add Slack alerts for KPI thresholds']],
    billing_reconciliation: [],
    incident_response: [['summary', 'Incident summary', 'Full outage of reports API']],
    product_delivery: [['request', 'Customer request', 'Monthly usage report for October']],
  };
  A.registerApp({
    id: 'workflows', title: 'Workflows', icon: 'workflows', colors: ['#f59e0b', '#ef4444'], w: 1100, h: 700, pinned: true, desktop: true,
    mount(win, opts) {
      win.body.innerHTML = `<div class="split"><div class="side" style="width:360px"><div style="padding:12px;border-bottom:1px solid var(--line)"><button class="btn primary" data-new style="width:100%">+ Start workflow</button><div data-form style="display:none;margin-top:10px"></div></div><div data-list></div></div><div class="main" data-detail><div class="empty">Select a workflow to see its durable execution history.</div></div></div>`;
      const $ = (s) => win.body.querySelector(s);
      let defs = {}, list = [], sel = opts.arg || null;
      A.get('/api/workflows/defs').then((d) => { defs = d; });
      $('[data-new]').onclick = () => {
        const f = $('[data-form]');
        f.style.display = f.style.display === 'none' ? '' : 'none';
        const types = Object.keys(WF_INPUTS);
        const render = (t) => {
          f.innerHTML = `<label class="f"><span>Workflow</span><select class="input" data-type>${types.map((x) => `<option value="${x}" ${x === t ? 'selected' : ''}>${E(defs[x]?.title || x)}</option>`).join('')}</select></label>
            <label class="f"><span>Tenant</span><select class="input" data-org>${A.state.tenants.map((o) => `<option value="${o.id}" ${o.id === (t === 'support_resolution' ? 'org-acme' : 'org-hq') ? 'selected' : ''}>${E(o.name)}</option>`).join('')}</select></label>
            ${WF_INPUTS[t].map(([k, l, v]) => `<label class="f"><span>${l}</span><input class="input" data-k="${k}" value="${E(v)}"></label>`).join('')}<button class="btn primary" data-go>Start</button>`;
          f.querySelector('[data-type]').onchange = (e) => render(e.target.value);
          f.querySelector('[data-go]').onclick = async () => {
            const input = {}; f.querySelectorAll('[data-k]').forEach((i) => { input[i.dataset.k] = i.value; });
            const r = await A.post('/api/workflows', { type: f.querySelector('[data-type]').value, organization_id: f.querySelector('[data-org]').value, input });
            sel = r.id; f.style.display = 'none'; load();
          };
        };
        render('engineering_release');
      };
      async function load() {
        list = await A.get('/api/workflows');
        $('[data-list]').innerHTML = list.length ? list.map((w) => `<div class="list-item ${w.id === sel ? 'on' : ''}" data-id="${w.id}"><div class="row"><b class="ellipsis">${E(w.title)}</b><span class="right">${A.badge(w.status)}</span></div>
          <div class="row small dim" style="margin:3px 0 5px"><span>${E(A.tenantName(w.organization_id))}</span><span class="right">${A.ago(w.created_at)}</span></div><div class="mini-pipe">${w.steps.map((s) => `<i class="${s.status}"></i>`).join('')}</div></div>`).join('') : '<div class="empty">No workflows yet.</div>';
        $('[data-list]').querySelectorAll('[data-id]').forEach((el) => el.onclick = () => { sel = el.dataset.id; load(); });
        if (sel) detail();
      }
      async function detail() {
        const w = await A.get('/api/workflows/' + sel).catch(() => null); if (!w) return;
        const sum = (d) => { if (!d || typeof d !== 'object') return ''; const s = JSON.stringify(d); return s.length > 2 ? s.slice(0, 200) : ''; };
        $('[data-detail]').innerHTML = `<div class="app"><div class="row"><div><h2>${E(w.title)}</h2><div class="small muted mono">${E(w.type)} v${E(w.version)} · ${E(w.id)}</div></div><div class="right">${A.badge(w.status)}</div></div>
          <div class="row small muted" style="margin:8px 0 14px;gap:16px"><span>Tenant: <b>${E(A.tenantName(w.organization_id))}</b></span><span>Started by: <b class="mono">${E(w.started_by)}</b></span><span>Updated ${A.ago(w.updated_at)}</span></div>
          ${w.status === 'waiting_approval' ? `<div class="card" style="border-color:rgba(251,191,36,.5);margin-bottom:12px"><b>Paused, waiting for founder approval</b><div class="small muted">${E(w.pending?.reason || '')}</div><button class="btn primary sm" data-open="approvals" style="margin-top:8px">Open Approvals</button></div>` : ''}
          ${w.result && w.result.reason ? `<div class="card" style="margin-bottom:12px"><b>Result</b><div class="small">${E(w.result.reason || w.result.note || '')}</div></div>` : ''}
          <div class="grid" style="grid-template-columns:1.2fr 1fr"><div><h3>Steps</h3><div class="pipe">${w.steps.map((s, i) => `<div class="pstep ${s.status}"><div class="pnode">${s.status === 'completed' ? '✓' : i + 1}</div><div class="pbody"><div class="row"><b>${E(s.label)}</b><span class="right small">${s.status === 'pending' ? '' : A.badge(s.status)}</span></div>${s.agent ? `<div class="small mono" style="color:#a5b4fc">${E(s.agent)}</div>` : '<div class="small dim">deterministic service</div>'}${w.state[s.id] ? `<div class="small mono dim ellipsis">${E(sum(w.state[s.id]))}</div>` : ''}</div></div>`).join('')}</div></div>
          <div><h3>Event history (durable)</h3><div style="max-height:460px;overflow:auto">${w.events.slice().reverse().map((e) => `<div class="feed-line"><time>${A.time(e.at)}</time><div><span class="mono small">${E(e.event_type)}</span>${e.payload && e.payload.step ? ` <span class="dim small">${E(e.payload.step)}</span>` : ''}${e.payload && e.payload.error ? `<div class="small" style="color:#fca5a5">${E(e.payload.error)}</div>` : ''}</div></div>`).join('')}</div></div></div></div>`;
      }
      load();
      let t = null;
      win.on('workflow', (w) => { clearTimeout(t); t = setTimeout(() => { if (!sel) sel = null; load(); }, 250); });
      win.onReopen = (o) => { if (o.arg) { sel = o.arg; load(); } };
    },
  });

  // ------------------------------------------------------------ Approvals
  A.registerApp({
    id: 'approvals', title: 'Approvals', icon: 'approvals', colors: ['#f43f5e', '#f59e0b'], w: 860, h: 640, pinned: true, desktop: true,
    mount(win) {
      let tab = 'pending';
      win.body.innerHTML = `<div class="app flush"><div class="tabs"><button class="tab on" data-t="pending">Pending</button><button class="tab" data-t="history">History</button></div><div data-list style="overflow:auto;flex:1;padding:14px 18px"></div></div>`;
      win.body.querySelectorAll('[data-t]').forEach((b) => b.onclick = () => { tab = b.dataset.t; win.body.querySelectorAll('[data-t]').forEach((x) => x.classList.toggle('on', x === b)); load(); });
      async function load() {
        const all = await A.get('/api/approvals');
        const rows = all.filter((a) => (tab === 'pending' ? a.status === 'pending' : a.status !== 'pending'));
        const el = win.body.querySelector('[data-list]');
        if (!rows.length) { el.innerHTML = `<div class="empty">${tab === 'pending' ? '<div style="font-size:34px">✓</div>Nothing needs your decision. Agents are operating within policy.' : 'No decisions yet.'}</div>`; return; }
        el.innerHTML = (tab === 'pending' ? `<p class="sub">Each approval is bound to one action, one resource, a SHA-256 hash of the exact payload, and a 60-minute expiry. It can be used once. A changed payload is rejected.</p>` : '') +
          rows.map((a) => `<div class="card" style="margin-bottom:10px"><div class="row"><b class="mono">${E(a.action_type)}</b>${a.risk ? A.risk(a.risk) : ''}<span class="right">${A.badge(a.status)}</span></div>
            <div style="margin:6px 0">${E(a.reason)}</div>
            <div class="row small muted wrap" style="gap:14px"><span>Requested by <b class="mono">${E(a.requested_by)}</b></span><span>Tenant <b>${E(A.tenantName(a.organization_id))}</b></span><span>Resource <b class="mono">${E(a.resource_ref)}</b></span><span>${a.status === 'pending' ? 'Expires ' + new Date(a.expires_at).toLocaleTimeString() : 'Decided ' + A.ago(a.decided_at || a.created_at)}</span></div>
            <pre class="code">${E(JSON.stringify(a.payload, null, 2))}</pre><div class="small dim mono">payload sha256 ${E(a.payload_hash.slice(0, 32))}…</div>
            ${a.status === 'pending' ? `<div class="row" style="margin-top:10px"><button class="btn ok" data-ok="${a.id}">Approve</button><button class="btn danger" data-no="${a.id}">Reject</button>${a.context?.workflow_id ? `<button class="btn sm right" data-open="workflows" data-arg="${a.context.workflow_id}">View workflow</button>` : ''}</div>` : ''}</div>`).join('');
        el.querySelectorAll('[data-ok],[data-no]').forEach((b) => b.onclick = async () => {
          b.disabled = true;
          try { const r = await A.post(`/api/approvals/${b.dataset.ok || b.dataset.no}/decide`, { approved: !!b.dataset.ok }); A.toast({ title: `Approval ${r.status}`, body: r.action_type, level: r.status === 'approved' ? 'ok' : 'warn' }); }
          catch (e) { A.toast({ title: 'Could not decide', body: e.message, level: 'error' }); }
          load(); A.refreshSystem();
        });
      }
      load();
      win.on('approval', () => load());
    },
  });
})(window.ACOS);
