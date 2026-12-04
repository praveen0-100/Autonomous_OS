'use strict';
// ACOS OS server: hosts the kernel, a JSON API, a live event stream (SSE) and
// the desktop shell. Binds to 127.0.0.1 only: nothing is exposed to the network.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createKernel } = require('./kernel');
const { runAcceptance, runEvaluations } = require('./kernel/acceptance');

const PORT = Number(process.env.ACOS_PORT || 7777);
const HOST = process.env.ACOS_HOST || '127.0.0.1';
const PASSWORD = process.env.ACOS_FOUNDER_PASSWORD || 'founder';
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const HOME = path.join(ROOT, 'data', 'home');
const REFERENCE = [path.join(ROOT, 'reference', 'acos-v1.0'), path.join(ROOT, '..', 'acos-reference')].find((p) => fs.existsSync(p)) || path.join(ROOT, 'reference', 'acos-v1.0');

const k = createKernel({ autopilot: process.env.ACOS_AUTOPILOT !== '0' });
const sessions = new Map();
const clients = new Set();

fs.mkdirSync(HOME, { recursive: true });
const welcome = path.join(HOME, 'Welcome.md');
if (!fs.existsSync(welcome)) fs.writeFileSync(welcome, '# Welcome to ACOS\n\nThis is your home folder. Files here are stored in `acos-os/data/home` on your computer.\n\n- Open **Copilot** and switch to **Act** to give the company a goal.\n- Open **Approvals** to decide high-impact actions.\n- Open **Security Center** to run the acceptance suite.\n');

// ------------------------------------------------------------------ helpers
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2' };
const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};
const readBody = (req) => new Promise((resolve, reject) => {
  let size = 0; const chunks = [];
  req.on('data', (c) => { size += c.length; if (size > 2e6) { reject(new Error('Body too large')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('Invalid JSON')); } });
  req.on('error', reject);
});
const founderAuth = (req, url) => {
  const token = req.headers['x-acos-token'] || url.searchParams.get('token');
  if (!token || !sessions.has(token)) return null;
  const tenant = req.headers['x-acos-tenant'] || url.searchParams.get('tenant') || 'org-hq';
  return { actor_type: 'founder', user_id: 'user-founder', organization_id: k.store.find('organizations', tenant) ? tenant : 'org-hq', is_founder: true };
};
// Agents never inherit founder authority: they run with a non-founder context in the chosen tenant.
const agentAuth = (auth) => ({ actor_type: 'agent', user_id: null, organization_id: auth.organization_id, is_founder: false });

// ------------------------------------------------------------------ live event stream
const FORWARD = ['audit', 'tool', 'run', 'workflow', 'approval', 'budget', 'models', 'notify', 'autopilot', 'business', 'memory', 'model.call'];
for (const ev of FORWARD) {
  k.bus.on(ev, (data) => {
    const payload = `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(payload);
  });
}
setInterval(() => { const m = `event: metrics\ndata: ${JSON.stringify(k.metrics())}\n\n`; for (const c of clients) c.write(m); }, 2000);

// ------------------------------------------------------------------ virtual file system
// Read-only system areas, read-write /Home. Every path is resolved and checked
// against its root, so '..' cannot escape the sandbox.
function underRoot(root, rel) {
  const p = path.resolve(root, '.' + path.sep + rel);
  if (p !== root && !p.startsWith(root + path.sep)) throw new Error('Path escapes sandbox');
  return p;
}
const MOUNTS = {
  System: { root: path.join(ROOT, 'config'), rw: false },
  Reference: { root: REFERENCE, rw: false },
  Home: { root: HOME, rw: true },
};
function vfs(vpath) {
  const parts = String(vpath || '/').split('/').filter(Boolean);
  if (!parts.length) return { kind: 'root' };
  if (parts[0] === 'Agent Documents') return { kind: 'docs', rest: parts.slice(1) };
  if (parts[0] === 'Sandbox Repo') return { kind: 'sandbox', rest: parts.slice(1) };
  const m = MOUNTS[parts[0]];
  if (!m) throw new Error('No such location');
  return { kind: 'disk', mount: m, abs: underRoot(m.root, parts.slice(1).join('/')) };
}
function fsList(vpath) {
  const v = vfs(vpath);
  if (v.kind === 'root') return [
    { name: 'Home', type: 'dir', note: 'Your files (read-write)' }, { name: 'Agent Documents', type: 'dir', note: 'Written by agents' },
    { name: 'Sandbox Repo', type: 'dir', note: 'Engineering sandbox branches' }, { name: 'System', type: 'dir', note: 'Policies, agent manifests, blueprint (read-only)' },
    ...(fs.existsSync(REFERENCE) ? [{ name: 'Reference', type: 'dir', note: 'Original acos-v1.0 source (read-only)' }] : []),
  ];
  if (v.kind === 'docs') return k.store.col('documents').slice().reverse().map((d) => ({ name: `${d.id} ${d.title.replace(/[\\/:*?"<>|]/g, '')}.md`.slice(0, 90), type: 'file', size: d.body.length, modified: d.created_at, note: `${d.type} by ${d.author}` }));
  if (v.kind === 'sandbox') {
    const files = k.store.col('sandbox_files');
    if (!v.rest.length) return [...new Set(files.map((f) => f.branch))].map((b) => ({ name: b.replace(/\//g, '∕'), type: 'dir' }));
    const branch = v.rest[0].replace(/∕/g, '/');
    return files.filter((f) => f.branch === branch).map((f) => ({ name: f.path.replace(/\//g, '∕'), type: 'file', size: f.content.length, modified: f.updated_at }));
  }
  if (!fs.existsSync(v.abs)) throw new Error('Not found');
  return fs.readdirSync(v.abs, { withFileTypes: true }).filter((e) => !e.name.startsWith('.')).map((e) => {
    const st = fs.statSync(path.join(v.abs, e.name));
    return { name: e.name, type: e.isDirectory() ? 'dir' : 'file', size: st.size, modified: st.mtime.toISOString() };
  }).sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
}
function fsRead(vpath) {
  const v = vfs(vpath);
  if (v.kind === 'docs') {
    const id = (v.rest[0] || '').split(' ')[0];
    const d = k.store.find('documents', id);
    if (!d) throw new Error('Not found');
    return { content: `<!-- ${d.type} · author: ${d.author} · status: ${d.status} · ${d.created_at} -->\n${d.body}`, readonly: true };
  }
  if (v.kind === 'sandbox') {
    const branch = (v.rest[0] || '').replace(/∕/g, '/'), p = (v.rest[1] || '').replace(/∕/g, '/');
    const f = k.store.col('sandbox_files').find((x) => x.branch === branch && x.path === p);
    if (!f) throw new Error('Not found');
    return { content: f.content, readonly: true };
  }
  if (v.kind !== 'disk') throw new Error('Not a file');
  const st = fs.statSync(v.abs);
  if (st.isDirectory()) throw new Error('Is a directory');
  if (st.size > 1e6) throw new Error('File too large to open');
  return { content: fs.readFileSync(v.abs, 'utf8'), readonly: !v.mount.rw };
}
function fsWrite(vpath, content, auth) {
  const v = vfs(vpath);
  if (v.kind !== 'disk' || !v.mount.rw) throw new Error('Read-only location');
  fs.mkdirSync(path.dirname(v.abs), { recursive: true });
  fs.writeFileSync(v.abs, String(content ?? ''));
  k.audit.record({ actor_type: 'founder', actor_id: auth.user_id, action: 'file.write', resource_type: 'file', resource_id: vpath, decision: 'ALLOW' });
}

// ------------------------------------------------------------------ routes
const routes = [];
const route = (method, pattern, fn, open = false) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn, open });

route('POST', '/api/auth/login', async ({ body }) => {
  const a = Buffer.from(String(body.password || '')), b = Buffer.from(PASSWORD);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    k.audit.record({ actor_type: 'user', actor_id: 'unknown', action: 'auth.login', decision: 'DENY' });
    await new Promise((r) => setTimeout(r, 400));
    return [401, { error: 'Incorrect password' }];
  }
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, { created: Date.now() });
  k.audit.record({ actor_type: 'founder', actor_id: 'user-founder', action: 'auth.login', decision: 'ALLOW' });
  return { token, user: { name: 'Founder', email: 'founder@acos.local' } };
}, true);
route('POST', '/api/auth/logout', ({ req }) => { sessions.delete(req.headers['x-acos-token']); return { ok: true }; });
route('GET', '/api/health', () => {
  const v = k.audit.verify();
  return {
    ok: true, version: '1.0.0', uptime_s: Math.round(process.uptime()), agents: k.registry.manifests.size,
    policy_version: k.policy.version, policy_actions: Object.keys(k.policy.autonomy.actions).length, mode: k.budget.mode(),
    audit_ok: v.ok, audit_records: v.checked, workflows: k.store.col('workflows').length, model: k.models.status().active.label,
  };
}, true);

route('GET', '/api/system', () => k.overview());
route('GET', '/api/metrics', () => k.metrics());
route('GET', '/api/notifications', () => k.store.col('notifications').slice(-50).reverse());
route('GET', '/api/tenants', () => k.store.col('organizations'));

route('GET', '/api/agents', () => k.registry.list().map((a) => {
  const runs = k.store.col('agent_runs').filter((r) => r.agent_id === a.id);
  const b = k.budget.summary().agents.find((x) => x.id === a.id);
  return { ...a, runs: runs.length, last_run: runs.at(-1)?.started_at || null, spent_today: b ? b.spent : 0 };
}));
route('POST', '/api/agents/:id/status', ({ params, body, auth }) => { k.registry.setStatus(params.id, body.status, auth); k.audit.record({ actor_type: 'founder', actor_id: auth.user_id, action: 'agent.status', resource_type: 'agent', resource_id: params.id, decision: body.status }); return k.registry.get(params.id); });
route('POST', '/api/agents/:id/run', ({ params, body, auth }) => {
  if (!k.registry.get(params.id)) return [404, { error: 'Unknown agent' }];
  // runtime.run records the run synchronously before its first await, so the id is available immediately.
  k.runtime.run({ auth: agentAuth(auth), agentId: params.id, task: String(body.task || '').slice(0, 4000), source: 'founder' }).catch(() => {});
  return { run_id: k.store.col('agent_runs').filter((r) => r.agent_id === params.id).at(-1).id };
});
route('GET', '/api/runs', ({ url }) => {
  const lim = Number(url.searchParams.get('limit') || 60);
  return k.store.col('agent_runs').slice(-lim).reverse();
});
route('GET', '/api/runs/:id', ({ params }) => k.store.find('agent_runs', params.id) || [404, { error: 'Not found' }]);

route('POST', '/api/copilot/act', ({ body, auth }) => {
  const task = String(body.message || '').slice(0, 4000);
  if (!task.trim()) return [400, { error: 'Empty request' }];
  k.runtime.run({ auth: agentAuth(auth), agentId: 'executive.orchestrator', task, source: 'founder' }).catch(() => {});
  const run = k.store.col('agent_runs').filter((r) => r.agent_id === 'executive.orchestrator').at(-1);
  return { run_id: run.id };
});

route('GET', '/api/approvals', () => k.approvals.list());
route('POST', '/api/approvals/:id/decide', ({ params, body, auth }) => {
  const r = k.approvals.decide({ id: params.id, approved: !!body.approved, auth, note: body.note });
  k.audit.record({ actor_type: 'founder', actor_id: auth.user_id, action: 'approval.decide', resource_type: 'approval', resource_id: r.id, decision: r.status.toUpperCase(), metadata: { action_type: r.action_type } });
  return r;
});

route('GET', '/api/workflows/defs', () => k.workflows.defs());
route('GET', '/api/workflows', () => k.store.col('workflows').slice(-80).reverse());
route('GET', '/api/workflows/:id', ({ params }) => k.workflows.get(params.id) || [404, { error: 'Not found' }]);
route('POST', '/api/workflows', ({ body, auth }) => {
  const wf = k.workflows.start(body.type, { organization_id: body.organization_id || auth.organization_id, input: body.input || {}, started_by: 'founder' });
  return { id: wf.id };
});

route('GET', '/api/audit', ({ url }) => {
  const lim = Math.min(1000, Number(url.searchParams.get('limit') || 300));
  return k.store.col('audit').slice(-lim).reverse();
});
route('GET', '/api/audit/verify', () => k.audit.verify());
route('GET', '/api/tools', () => k.store.col('tool_executions').slice(-200).reverse());

route('GET', '/api/policies', () => ({ version: k.policy.version, raw: k.policy.raw, actions: k.policy.autonomy.actions, denied_for_all_agents: k.policy.permissions.denied_for_all_agents, constitution: k.policy.constitution }));
route('POST', '/api/policies/simulate', ({ body }) => {
  const agent = k.registry.get(body.agent_id);
  if (!agent) return [404, { error: 'Unknown agent' }];
  return k.policy.evaluate({ agent, action: body.action, args: body.args || {}, isFounder: false });
});

route('GET', '/api/budget', () => k.budget.summary());
route('POST', '/api/budget/reset', ({ auth }) => { k.budget.reset(auth); k.audit.record({ actor_type: 'founder', actor_id: auth.user_id, action: 'budget.reset', decision: 'ALLOW' }); return k.budget.summary(); });

route('GET', '/api/models', async () => k.models.refresh(true));
route('POST', '/api/models/config', async ({ body, auth }) => { const r = await k.models.setConfig(body, auth); k.audit.record({ actor_type: 'founder', actor_id: auth.user_id, action: 'models.configure', decision: 'ALLOW', metadata: body }); return r; });
route('GET', '/api/models/calls', () => k.store.col('model_calls').slice(-100).reverse());

route('GET', '/api/business', ({ auth }) => {
  const s = k.store;
  return {
    organizations: s.col('organizations'), subscriptions: s.col('subscriptions'), invoices: s.col('invoices').slice(-60).reverse(),
    tickets: s.col('tickets').slice(-80).reverse(), leads: s.col('leads').slice(-60).reverse(), refunds: s.col('refunds').slice(-40).reverse(),
    pull_requests: s.col('pull_requests').slice(-40).reverse(), releases: s.col('releases').slice(-30).reverse(), deployments: s.col('deployments').slice(-30).reverse(),
    incidents: s.col('incidents').slice(-30).reverse(), documents: s.col('documents').slice(-60).reverse().map(({ body, ...d }) => d), tenant: auth.organization_id,
  };
});
route('POST', '/api/portal/ticket', ({ body }) => {
  const org = k.store.find('organizations', body.organization_id);
  if (!org || org.kind !== 'tenant') return [400, { error: 'Choose a customer tenant' }];
  const wf = k.workflows.start('support_resolution', { organization_id: org.id, input: { subject: String(body.subject || '').slice(0, 200), description: String(body.description || '').slice(0, 4000) }, started_by: `customer:${org.slug}` });
  return { workflow_id: wf.id };
});

route('GET', '/api/memory', ({ url }) => {
  const q = url.searchParams.get('q');
  return q ? k.memory.search(q, { organization_id: url.searchParams.get('tenant') || null, limit: 10 }) : k.memory.list().slice(0, 300);
});
route('POST', '/api/memory', ({ body, auth }) => {
  const r = k.memory.ingest({ namespace: body.namespace || 'company', title: body.title || 'Note', content: String(body.content || ''), source_type: 'founder', trust_level: 'verified', organization_id: body.organization_id || null });
  k.audit.record({ actor_type: 'founder', actor_id: auth.user_id, action: 'memory.ingest', resource_type: 'knowledge', resource_id: r.id, decision: 'ALLOW' });
  return { id: r.id };
});

route('POST', '/api/security/acceptance', async ({ auth }) => {
  const r = await runAcceptance();
  k.store.insert('acceptance_runs', r);
  k.audit.record({ actor_type: 'founder', actor_id: auth.user_id, action: 'security.acceptance_suite', decision: r.gate, metadata: { passed: r.passed, total: r.total } });
  return r;
});
route('GET', '/api/security/acceptance', () => k.store.col('acceptance_runs').at(-1) || null);
route('POST', '/api/evals/run', async ({ auth }) => {
  const r = await runEvaluations(k.configDir);
  k.store.insert('eval_runs', r);
  k.audit.record({ actor_type: 'founder', actor_id: auth.user_id, action: 'evaluation.run', decision: r.passed === r.total ? 'PASS' : 'FAIL', metadata: { passed: r.passed, total: r.total } });
  return r;
});
route('GET', '/api/evals', () => k.store.col('eval_runs').slice(-10).reverse());

route('GET', '/api/autopilot', () => k.autopilot.state());
route('POST', '/api/autopilot', ({ body, auth }) => k.autopilot.set(body, auth));
route('POST', '/api/autopilot/tick', async () => { await k.autopilot.tick(); return k.autopilot.state(); });

route('GET', '/api/fs', ({ url }) => fsList(url.searchParams.get('path')));
route('GET', '/api/fs/read', ({ url }) => fsRead(url.searchParams.get('path')));
route('POST', '/api/fs/write', ({ body, auth }) => { fsWrite(body.path, body.content, auth); return { ok: true }; });

route('POST', '/api/system/reset', ({ auth }) => {
  if (!auth.is_founder) return [403, { error: 'Founder only' }];
  k.shutdown();
  const f = path.join(ROOT, 'data', 'acos-state.json');
  if (fs.existsSync(f)) fs.renameSync(f, f + '.bak-' + Date.now());
  setTimeout(() => process.exit(3), 300);
  return { ok: true, message: 'State archived. Restarting kernel…' };
});

// ------------------------------------------------------------------ server
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname === '/api/stream') {
      if (!founderAuth(req, url)) return send(res, 401, { error: 'Unauthorized' });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`event: hello\ndata: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 20000);
      req.on('close', () => { clients.delete(res); clearInterval(ping); });
      return;
    }

    if (url.pathname === '/api/copilot/ask' && req.method === 'POST') {
      const auth = founderAuth(req, url);
      if (!auth) return send(res, 401, { error: 'Unauthorized' });
      const body = await readBody(req);
      const messages = (Array.isArray(body.messages) ? body.messages : []).filter((m) => ['user', 'assistant'].includes(m.role) && typeof m.content === 'string').map((m) => ({ role: m.role, content: m.content.slice(0, 8000) }));
      if (!messages.length || messages[messages.length - 1].role !== 'user') return send(res, 400, { error: 'Last message must be from the user' });
      res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
      try {
        const out = await k.ask({ messages, organization_id: auth.organization_id, onToken: (t) => res.write(JSON.stringify({ t: 'tok', v: t }) + '\n') });
        res.end(JSON.stringify({ t: 'done', provider: out.provider, model: out.model, sources: out.sources, tokens: (out.tokens_in || 0) + (out.tokens_out || 0) }) + '\n');
      } catch (e) {
        res.end(JSON.stringify({ t: 'error', v: e.message }) + '\n');
      }
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = url.pathname.match(r.re);
        if (!m) continue;
        const auth = founderAuth(req, url);
        if (!r.open && !auth) return send(res, 401, { error: 'Unauthorized' });
        const body = req.method === 'POST' ? await readBody(req) : {};
        let out = await r.fn({ req, url, body, auth, params: m.groups || {} });
        if (Array.isArray(out) && typeof out[0] === 'number') return send(res, out[0], out[1]);
        return send(res, 200, out);
      }
      return send(res, 404, { error: 'No such endpoint' });
    }

    // static files
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    const abs = path.resolve(PUBLIC, '.' + p);
    if (!abs.startsWith(PUBLIC + path.sep) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) return send(res, 404, 'Not found', 'text/plain');
    res.writeHead(200, { 'content-type': MIME[path.extname(abs)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    fs.createReadStream(abs).pipe(res);
  } catch (e) {
    const code = /Unauthorized/.test(e.message) ? 401 : e.code === 'AUTHORIZATION_DENIED' || /Only the founder/.test(e.message) ? 403 : 400;
    send(res, code, { error: e.message });
  }
});

server.listen(PORT, HOST, () => {
  k.start();
  const line = '─'.repeat(58);
  console.log(`\n  ${line}\n   ACOS · Autonomous Company Operating System  v1.0\n  ${line}`);
  console.log(`   Desktop:   http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`   Password:  ${PASSWORD === 'founder' ? 'founder  (set ACOS_FOUNDER_PASSWORD to change)' : '(custom, from ACOS_FOUNDER_PASSWORD)'}`);
  console.log(`   Agents:    ${k.registry.manifests.size} loaded · policy v${k.policy.version}`);
  console.log(`   State:     ${path.join(ROOT, 'data', 'acos-state.json')}`);
  console.log(`   AI:        local models auto-detected (Ollama :11434, llama.cpp :8080)`);
  console.log(`  ${line}\n   Press Ctrl+C to shut down.\n`);
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`\n  Port ${PORT} is already in use. ACOS may already be running: open http://localhost:${PORT}\n  Or start on another port:  set ACOS_PORT=7788  (then run again)\n`);
  else console.error(e);
  process.exit(1);
});
const shutdown = () => { console.log('\n  Saving state and shutting down…'); k.shutdown(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
