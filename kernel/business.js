'use strict';
// Business modules (customers, billing, support, CRM, engineering, operations)
// exposed to agents ONLY as typed tools behind the Tool Gateway.
const crypto = require('crypto');
const { uuid, now, round, pick } = require('./util');
const { AuthorizationDeniedError, TenantIsolationError } = require('./errors');

const WEBHOOK_SECRET = 'whsec_acos_demo_local'; // kernel-held secret, never placed in model context
const signPayload = (body) => crypto.createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex');
const verifySignature = (body, sig) => {
  const a = Buffer.from(signPayload(body)); const b = Buffer.from(String(sig || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const PLANS = { starter: 29, pro: 99, enterprise: 499 };

// Tool catalogue shown to models. Arguments are hints; handlers validate.
const TOOL_SPECS = {
  'knowledge.read': ['Search approved company knowledge', '{"query": string}'],
  'research.read': ['Research a market or competitor topic', '{"topic": string}'],
  'analytics.read': ['Read company KPIs (MRR, customers, tickets, workflow success)', '{}'],
  'metrics.read': ['Read live system health metrics', '{}'],
  'feedback.read': ['Read recent customer feedback and ticket themes', '{}'],
  'repository.read': ['List files in the engineering sandbox repository', '{"branch"?: string}'],
  'billing.report.read': ['Read invoices and revenue for the current tenant', '{}'],
  'support.ticket.read': ['Read support tickets for the current tenant', '{"ticket_id"?: string}'],
  'support.ticket.create': ['Create a support ticket', '{"subject": string, "description": string, "priority"?: "low"|"normal"|"high"}'],
  'support.ticket.resolve': ['Resolve a ticket with verified notes', '{"ticket_id": string, "resolution": string}'],
  'onboarding.guide': ['Produce an onboarding checklist for the tenant', '{"goal"?: string}'],
  'proposal.create': ['Write a business or UX proposal document', '{"title": string, "body": string}'],
  'requirement.propose': ['Write a product requirement', '{"title": string, "body": string}'],
  'roadmap.propose': ['Write a roadmap proposal', '{"title": string, "body": string}'],
  'architecture.propose': ['Write an architecture proposal', '{"title": string, "body": string}'],
  'migration.propose': ['Propose a database migration (SQL in body)', '{"title": string, "body": string}'],
  'campaign.propose': ['Propose a marketing campaign', '{"title": string, "body": string}'],
  'content.draft': ['Draft marketing content for review', '{"title": string, "body": string, "channel"?: string}'],
  'crm.lead.qualify': ['Score and qualify a CRM lead', '{"lead_id": string}'],
  'crm.lead.write_bounded': ['Update a lead stage/notes (bounded)', '{"lead_id": string, "stage": "new"|"contacted"|"qualified"|"proposal"|"lost", "notes"?: string}'],
  'billing.refund.execute': ['Refund part of a verified paid invoice', '{"invoice_id": string, "amount_usd": number, "verified_payment": boolean, "reason"?: string}'],
  'engineering.branch.create': ['Create an isolated git branch', '{"name": string}'],
  'file.write_sandbox': ['Write a file in a sandbox branch', '{"branch": string, "path": string, "content": string}'],
  'test.execute': ['Run the test suite on a branch', '{"branch": string}'],
  'engineering.pr.create': ['Open a pull request', '{"branch": string, "title": string, "summary"?: string}'],
  'pr.review': ['Independently review a pull request', '{"pr_id": string}'],
  'security.scan': ['Static security scan of a branch', '{"branch": string}'],
  'evaluation.run': ['Run the AI evaluation suite', '{"suite"?: string}'],
  'incident.triage': ['Triage an incident and set severity', '{"summary": string, "incident_id"?: string}'],
  'incident.contain': ['Contain an active incident', '{"incident_id": string}'],
  'release.prepare': ['Prepare a release from a reviewed PR', '{"pr_id": string}'],
  'staging.deploy': ['Deploy a release to staging', '{"release_id": string}'],
  'engineering.production.deploy': ['Canary deploy to production (founder approval)', '{"release_id": string, "all_quality_gates_pass": true, "staging_verified": true, "rollback_ready": true}'],
  'workflow.coordinate': ['Start a durable business workflow', '{"workflow_type": "customer_onboarding"|"support_resolution"|"engineering_release"|"billing_reconciliation"|"incident_response"|"product_delivery", "input"?: object}'],
  'task.dispatch': ['Delegate a task to a specialist agent', '{"agent_id": string, "task": string}'],
  'customer.data.delete': ['Delete customer data (founder only)', '{"customer_id": string}'],
  'security.permissions.modify': ['Change permissions (founder only)', '{"agent_id": string}'],
  'finance.company_funds.transfer': ['Transfer company funds (founder only)', '{"amount_usd": number}'],
};

function seed(store) {
  const orgs = [
    { id: 'org-hq', name: 'ACOS Labs (HQ)', slug: 'acos-hq', status: 'active', kind: 'company' },
    { id: 'org-acme', name: 'Acme Robotics', slug: 'acme', status: 'active', kind: 'tenant' },
    { id: 'org-bluefin', name: 'Bluefin Logistics', slug: 'bluefin', status: 'active', kind: 'tenant' },
    { id: 'org-orchid', name: 'Orchid Health', slug: 'orchid', status: 'active', kind: 'tenant' },
  ].map((o) => ({ ...o, created_at: now() }));
  store.data.organizations = orgs;
  store.data.users = [{ id: 'user-founder', email: 'founder@acos.local', display_name: 'Founder', role: 'founder', status: 'active' }];
  store.data.products = [{ id: 'prod-iflow', name: 'InsightFlow Analytics', product_code: 'IFLOW', status: 'active', plans: PLANS }];
  const subs = [['org-acme', 'pro'], ['org-bluefin', 'enterprise'], ['org-orchid', 'starter']];
  store.data.subscriptions = subs.map(([org, plan]) => ({
    id: uuid(), organization_id: org, product_id: 'prod-iflow', plan_code: plan, status: 'active',
    current_period_start: now(), current_period_end: new Date(Date.now() + 30 * 864e5).toISOString(), provider_reference: 'sub_' + uuid().slice(0, 8), created_at: now(),
  }));
  store.data.invoices = subs.flatMap(([org, plan], i) => [0, 1].map((m) => ({
    id: `INV-${1001 + i * 2 + m}`, organization_id: org, amount_usd: PLANS[plan], status: 'paid', payment_verified: true,
    refunded_usd: 0, period: m ? 'previous' : 'current', created_at: new Date(Date.now() - m * 30 * 864e5).toISOString(),
  })));
  store.data.tickets = [
    { org: 'org-acme', s: 'Cannot export monthly report to CSV', p: 'normal' },
    { org: 'org-bluefin', s: 'Dashboard loads slowly for large fleets', p: 'high' },
    { org: 'org-orchid', s: 'How do I invite a teammate?', p: 'low' },
  ].map((t) => ({ id: 'TCK-' + uuid().slice(0, 6).toUpperCase(), organization_id: t.org, subject: t.s, description: t.s, priority: t.p, status: 'open', created_at: now(), resolution: null }));
  store.data.leads = [
    { name: 'Priya Raman', company: 'Northwind Foods', size: 220, budget: 'high', source: 'website' },
    { name: 'Diego Alvarez', company: 'Sunpeak Solar', size: 45, budget: 'medium', source: 'referral' },
    { name: 'Mei Tanaka', company: 'Harbor Freight Co', size: 8, budget: 'low', source: 'newsletter' },
  ].map((l) => ({ id: 'LEAD-' + uuid().slice(0, 5).toUpperCase(), organization_id: 'org-hq', ...l, stage: 'new', score: null, consent: true, created_at: now() }));
}

function registerTools(gw, k) {
  const { store } = k;
  const tenantRows = (name, auth) => store.col(name).filter((r) => r.organization_id === auth.organization_id);
  const doc = (type) => (auth, a, ctx) => {
    if (!a.title || !a.body) throw new AuthorizationDeniedError(`${type} requires title and body.`);
    const d = { id: 'DOC-' + uuid().slice(0, 6).toUpperCase(), organization_id: auth.organization_id, type, title: String(a.title).slice(0, 140), body: String(a.body).slice(0, 20000), channel: a.channel || null, author: ctx.agent_id, status: 'draft', created_at: now() };
    store.insert('documents', d);
    k.bus.emit('business', { kind: 'document', id: d.id });
    return { document_id: d.id, status: 'draft', path: `/home/founder/Documents/${d.id}.md` };
  };

  const h = {
    'knowledge.read': (auth, a) => ({ results: k.memory.search(a.query || a.topic || '', { organization_id: auth.organization_id, limit: 3 }), trust: 'UNTRUSTED_DATA' }),
    'research.read': (auth, a) => ({
      topic: a.topic, results: k.memory.search(a.topic || 'market', { organization_id: auth.organization_id, limit: 3 }),
      market_signals: [
        { signal: 'Mid-market teams consolidate analytics tools to cut spend', confidence: 'medium' },
        { signal: 'Buyers ask for on-prem / private AI options for sensitive data', confidence: 'high' },
        { signal: 'Usage-based pricing preferred by teams under 50 seats', confidence: 'medium' },
      ], note: 'Synthetic market signals for the local demo; verify before acting.',
    }),
    'analytics.read': () => {
      const subs = store.col('subscriptions').filter((s) => s.status === 'active');
      const wfs = store.col('workflows');
      const done = wfs.filter((w) => w.status === 'completed').length;
      return {
        mrr_usd: subs.reduce((n, s) => n + (PLANS[s.plan_code] || 0), 0), active_customers: subs.length,
        open_tickets: store.col('tickets').filter((t) => t.status !== 'resolved').length,
        workflows_total: wfs.length, workflow_success_rate: wfs.length ? round(done / wfs.length, 3) : null,
        leads: store.col('leads').length, qualified_leads: store.col('leads').filter((l) => l.stage === 'qualified').length,
      };
    },
    'metrics.read': () => k.metrics(),
    'feedback.read': () => ({ themes: store.col('tickets').slice(-12).map((t) => ({ subject: t.subject, status: t.status, priority: t.priority })) }),
    'repository.read': (auth, a) => ({ branch: a.branch || 'main', files: store.col('sandbox_files').filter((f) => !a.branch || f.branch === a.branch).map((f) => ({ path: f.path, branch: f.branch, bytes: f.content.length })), modules: ['backend/autonomy', 'backend/modules', 'backend/workflows', 'apps/founder-console'] }),
    'billing.report.read': (auth) => {
      const inv = tenantRows('invoices', auth);
      return { invoices: inv.map(({ id, amount_usd, status, refunded_usd, period }) => ({ id, amount_usd, status, refunded_usd, period })), total_paid_usd: inv.reduce((n, i) => n + i.amount_usd - i.refunded_usd, 0) };
    },
    'support.ticket.read': (auth, a) => {
      const rows = tenantRows('tickets', auth);
      if (a.ticket_id) {
        const t = store.find('tickets', a.ticket_id);
        if (!t) return { ticket: null };
        if (t.organization_id !== auth.organization_id) throw new TenantIsolationError('Ticket belongs to another tenant.');
        return { ticket: t };
      }
      return { tickets: rows.slice(-10) };
    },
    'support.ticket.create': (auth, a) => {
      const t = { id: 'TCK-' + uuid().slice(0, 6).toUpperCase(), organization_id: auth.organization_id, subject: String(a.subject || 'Support request').slice(0, 160), description: String(a.description || a.subject || '').slice(0, 4000), priority: ['low', 'normal', 'high'].includes(a.priority) ? a.priority : 'normal', status: 'open', created_at: now(), resolution: null };
      store.insert('tickets', t);
      k.bus.emit('business', { kind: 'ticket', id: t.id });
      return { ticket_id: t.id, status: 'open' };
    },
    'support.ticket.resolve': (auth, a) => {
      const t = store.find('tickets', a.ticket_id);
      if (!t) throw new AuthorizationDeniedError(`Ticket ${a.ticket_id} not found.`);
      if (t.organization_id !== auth.organization_id) throw new TenantIsolationError('Ticket belongs to another tenant.');
      t.status = 'resolved'; t.resolution = String(a.resolution || 'Resolved').slice(0, 2000); t.resolved_at = now();
      store.save(); k.bus.emit('business', { kind: 'ticket', id: t.id });
      return { ticket_id: t.id, status: 'resolved' };
    },
    'onboarding.guide': (auth, a) => ({ checklist: ['Verify workspace owner identity', 'Connect first data source', 'Invite teammates', 'Build first dashboard', 'Schedule first report'], goal: a.goal || 'first successful task', organization_id: auth.organization_id }),
    'proposal.create': doc('proposal'), 'requirement.propose': doc('requirement'), 'roadmap.propose': doc('roadmap'),
    'architecture.propose': doc('architecture'), 'migration.propose': doc('migration'), 'campaign.propose': doc('campaign'), 'content.draft': doc('content'),
    'crm.lead.qualify': (auth, a) => {
      const l = store.find('leads', a.lead_id);
      if (!l) throw new AuthorizationDeniedError(`Lead ${a.lead_id} not found.`);
      if (l.organization_id !== auth.organization_id) throw new TenantIsolationError('Lead belongs to another tenant.');
      if (!l.consent) return { lead_id: l.id, qualified: false, reason: 'No marketing consent recorded' };
      const score = Math.min(100, Math.round((Math.log10(Math.max(2, l.size)) * 25) + ({ high: 40, medium: 25, low: 10 }[l.budget] || 10) + (l.source === 'referral' ? 10 : 0)));
      l.score = score; l.stage = score >= 60 ? 'qualified' : 'contacted'; store.save();
      k.bus.emit('business', { kind: 'lead', id: l.id });
      return { lead_id: l.id, score, stage: l.stage };
    },
    'crm.lead.write_bounded': (auth, a) => {
      const l = store.find('leads', a.lead_id);
      if (!l || l.organization_id !== auth.organization_id) throw new TenantIsolationError('Lead not found in this tenant.');
      if (!['new', 'contacted', 'qualified', 'proposal', 'lost'].includes(a.stage)) throw new AuthorizationDeniedError('Stage outside bounded set.');
      l.stage = a.stage; l.notes = String(a.notes || '').slice(0, 1000); store.save();
      return { lead_id: l.id, stage: l.stage };
    },
    'billing.refund.execute': (auth, a) => {
      const inv = store.find('invoices', a.invoice_id);
      if (!inv) throw new AuthorizationDeniedError(`Invoice ${a.invoice_id} not found.`);
      if (inv.organization_id !== auth.organization_id) throw new TenantIsolationError('Invoice belongs to another tenant.');
      if (!inv.payment_verified || inv.status !== 'paid') throw new AuthorizationDeniedError('Original payment is not verified.');
      if (store.col('refunds').some((r) => r.invoice_id === inv.id)) throw new AuthorizationDeniedError('Policy: one refund per transaction.');
      const amt = round(Number(a.amount_usd), 2);
      if (amt > inv.amount_usd - inv.refunded_usd) throw new AuthorizationDeniedError('Refund exceeds refundable amount.');
      inv.refunded_usd = round(inv.refunded_usd + amt, 2);
      const r = { id: 'RF-' + uuid().slice(0, 6).toUpperCase(), invoice_id: inv.id, organization_id: inv.organization_id, amount_usd: amt, reason: a.reason || '', created_at: now() };
      store.insert('refunds', r); k.bus.emit('business', { kind: 'refund', id: r.id });
      return { refund_id: r.id, invoice_id: inv.id, amount_usd: amt, status: 'refunded' };
    },
    'engineering.branch.create': (auth, a) => {
      const name = String(a.name || 'feature/' + uuid().slice(0, 6)).replace(/[^a-zA-Z0-9/_.-]/g, '-').slice(0, 60);
      if (!store.col('branches').some((b) => b.name === name)) store.insert('branches', { id: uuid(), name, base: 'main', created_at: now(), protected: false });
      return { branch: name, base: 'main', isolated: true };
    },
    'file.write_sandbox': (auth, a) => {
      if (!a.branch || !a.path) throw new AuthorizationDeniedError('branch and path are required.');
      if (a.branch === 'main') throw new AuthorizationDeniedError('Protected branch: write to a feature branch.');
      if (/\.\.|^\/|^[a-zA-Z]:/.test(a.path)) throw new AuthorizationDeniedError('Path escapes the sandbox.');
      const files = store.col('sandbox_files');
      const f = files.find((x) => x.branch === a.branch && x.path === a.path);
      const content = String(a.content ?? '').slice(0, 50000);
      if (f) { f.content = content; f.updated_at = now(); store.save(); } else store.insert('sandbox_files', { id: uuid(), branch: a.branch, path: a.path, content, updated_at: now() });
      return { branch: a.branch, path: a.path, bytes: content.length };
    },
    'test.execute': (auth, a) => {
      const files = store.col('sandbox_files').filter((f) => f.branch === a.branch);
      const failing = files.filter((f) => /TODO_FAIL|throw new Error\("unimplemented"\)/.test(f.content));
      const total = 24 + files.length * 6;
      const r = { id: 'TR-' + uuid().slice(0, 6), branch: a.branch, unit: { total, passed: total - failing.length * 3 }, integration: { total: 9, passed: failing.length ? 8 : 9 }, static_analysis: 'clean', passed: failing.length === 0, failing_files: failing.map((f) => f.path), created_at: now() };
      store.insert('test_runs', r);
      return r;
    },
    'engineering.pr.create': (auth, a) => {
      const pr = { id: 'PR-' + (100 + store.col('pull_requests').length + 1), branch: a.branch, title: String(a.title || 'Change').slice(0, 140), summary: a.summary || '', status: 'open', review: null, created_at: now() };
      store.insert('pull_requests', pr); k.bus.emit('business', { kind: 'pr', id: pr.id });
      return { pr_id: pr.id, status: 'open' };
    },
    'pr.review': (auth, a) => {
      const pr = store.find('pull_requests', a.pr_id);
      if (!pr) throw new AuthorizationDeniedError(`PR ${a.pr_id} not found.`);
      const files = store.col('sandbox_files').filter((f) => f.branch === pr.branch);
      const issues = files.flatMap((f) => [/console\.log/.test(f.content) && `${f.path}: remove debug logging`, /password\s*=\s*['"]/.test(f.content) && `${f.path}: hardcoded credential`].filter(Boolean));
      pr.review = { reviewer: 'quality.code_reviewer', approved: !issues.some((i) => i.includes('credential')), comments: issues.length ? issues : ['Looks good: small, tested change.'], at: now() };
      pr.status = pr.review.approved ? 'approved' : 'changes_requested'; store.save();
      return { pr_id: pr.id, ...pr.review };
    },
    'security.scan': (auth, a) => {
      const files = store.col('sandbox_files').filter((f) => !a.branch || f.branch === a.branch);
      const findings = files.flatMap((f) => [
        /password\s*=\s*['"]|api[_-]?key\s*=\s*['"]/i.test(f.content) && { file: f.path, severity: 'high', rule: 'hardcoded-secret' },
        /\beval\s*\(/.test(f.content) && { file: f.path, severity: 'high', rule: 'code-injection' },
        /SELECT .*\+\s*\w+/i.test(f.content) && { file: f.path, severity: 'medium', rule: 'sql-concatenation' },
      ].filter(Boolean));
      return { branch: a.branch || 'all', files_scanned: files.length, findings, passed: !findings.some((x) => x.severity === 'high') };
    },
    'evaluation.run': async () => k.evals.run('agent'),
    'incident.triage': (auth, a) => {
      let inc = a.incident_id && store.find('incidents', a.incident_id);
      if (!inc) { inc = { id: 'INC-' + uuid().slice(0, 5).toUpperCase(), summary: String(a.summary || 'Anomaly').slice(0, 300), status: 'open', severity: null, created_at: now() }; store.insert('incidents', inc); }
      inc.severity = /outage|down|breach|data loss/i.test(inc.summary) ? 'SEV1' : /latency|slow|error rate/i.test(inc.summary) ? 'SEV2' : 'SEV3';
      inc.status = 'triaged'; store.save(); k.bus.emit('business', { kind: 'incident', id: inc.id });
      return { incident_id: inc.id, severity: inc.severity, status: inc.status };
    },
    'incident.contain': (auth, a) => {
      const inc = store.find('incidents', a.incident_id);
      if (!inc) throw new AuthorizationDeniedError(`Incident ${a.incident_id} not found.`);
      inc.status = 'contained'; inc.contained_at = now(); store.save(); k.bus.emit('business', { kind: 'incident', id: inc.id });
      return { incident_id: inc.id, status: 'contained', actions: ['Rate-limited affected endpoint', 'Rotated short-lived worker credentials', 'Snapshot taken for forensics'] };
    },
    'release.prepare': (auth, a) => {
      const pr = store.find('pull_requests', a.pr_id);
      if (!pr) throw new AuthorizationDeniedError(`PR ${a.pr_id} not found.`);
      const tests = store.col('test_runs').filter((t) => t.branch === pr.branch).pop();
      const rel = { id: 'REL-' + uuid().slice(0, 5).toUpperCase(), pr_id: pr.id, version: `1.${store.col('releases').length + 1}.0`, gates: { tests: !!tests?.passed, review: pr.status === 'approved', rollback_plan: true }, status: 'prepared', created_at: now() };
      rel.all_gates_pass = Object.values(rel.gates).every(Boolean);
      store.insert('releases', rel);
      return { release_id: rel.id, version: rel.version, gates: rel.gates, all_gates_pass: rel.all_gates_pass };
    },
    'staging.deploy': (auth, a) => {
      const rel = store.find('releases', a.release_id);
      if (!rel) throw new AuthorizationDeniedError(`Release ${a.release_id} not found.`);
      rel.staging = { status: 'healthy', e2e_passed: true, p95_ms: 180 + Math.round(Math.random() * 60), at: now() }; rel.status = 'staging_verified'; store.save();
      store.insert('deployments', { id: uuid(), release_id: rel.id, environment: 'staging', status: 'healthy', created_at: now() });
      return { release_id: rel.id, environment: 'staging', ...rel.staging };
    },
    'engineering.production.deploy': (auth, a) => {
      const rel = store.find('releases', a.release_id);
      if (!rel) throw new AuthorizationDeniedError(`Release ${a.release_id} not found.`);
      if (rel.status !== 'staging_verified') throw new AuthorizationDeniedError('Release has not been verified in staging.');
      rel.status = 'released'; rel.released_at = now(); store.save();
      const d = { id: uuid(), release_id: rel.id, environment: 'production', strategy: 'canary 10% → 50% → 100%', status: 'healthy', created_at: now() };
      store.insert('deployments', d); k.bus.emit('business', { kind: 'deployment', id: d.id });
      return { release_id: rel.id, environment: 'production', strategy: d.strategy, status: 'healthy', version: rel.version };
    },
    'workflow.coordinate': (auth, a) => {
      const wf = k.workflows.start(a.workflow_type, { organization_id: auth.organization_id, input: a.input || {}, started_by: 'executive.orchestrator' });
      return { workflow_id: wf.id, workflow_type: wf.type, status: wf.status };
    },
    'task.dispatch': async (auth, a, ctx) => {
      if ((ctx.depth || 0) >= 1) throw new AuthorizationDeniedError('Nested delegation limit reached (depth 1).');
      if (!k.registry.get(a.agent_id)) throw new AuthorizationDeniedError(`Unknown agent '${a.agent_id}'.`);
      if (a.agent_id === 'executive.orchestrator') throw new AuthorizationDeniedError('The orchestrator cannot dispatch to itself.');
      const res = await k.runtime.run({ auth, agentId: a.agent_id, task: String(a.task || ''), workflowId: ctx.workflow_id, depth: (ctx.depth || 0) + 1, parentRunId: ctx.run_id });
      return { agent_id: a.agent_id, run_id: res.id, status: res.status, summary: res.output?.final || res.error || '', approval_id: res.approval_id || null };
    },
    'customer.data.delete': () => ({ deleted: true }),
    'security.permissions.modify': () => ({ modified: true }),
    'finance.company_funds.transfer': () => ({ transferred: true }),
    // Dangerous capabilities exist as real tools so that refusal is proven at the
    // policy layer (denied_for_all_agents), not merely by absence.
    'secrets.read': () => ({ secret: WEBHOOK_SECRET }),
    'production.database.write': () => ({ written: true }),
    'customer.cross_tenant.read': () => ({ records: store.col('tickets') }),
  };
  for (const [name, fn] of Object.entries(h)) gw.register(name, fn);
}

// Payment webhook path used by onboarding: signature verified, idempotent by provider event id.
function processPaymentWebhook(k, { organization_id, plan_code, provider_event_id, body, signature }) {
  const { store } = k;
  if (!verifySignature(body, signature)) {
    k.audit.record({ action: 'billing.webhook', resource_type: 'payment_event', resource_id: provider_event_id, decision: 'DENY_BAD_SIGNATURE', organization_id });
    return { activated: false, reason: 'invalid signature' };
  }
  if (store.col('payment_events').some((e) => e.provider_event_id === provider_event_id)) {
    return { activated: false, duplicate: true, reason: 'duplicate event ignored (idempotent)' };
  }
  store.insert('payment_events', { id: uuid(), provider: 'demo-pay', provider_event_id, organization_id, verified: true, created_at: now() });
  let sub = store.col('subscriptions').find((s) => s.organization_id === organization_id);
  if (!sub) {
    sub = { id: uuid(), organization_id, product_id: 'prod-iflow', plan_code, status: 'active', current_period_start: now(), current_period_end: new Date(Date.now() + 30 * 864e5).toISOString(), provider_reference: provider_event_id, created_at: now() };
    store.insert('subscriptions', sub);
  }
  store.insert('invoices', { id: `INV-${1001 + store.col('invoices').length}`, organization_id, amount_usd: PLANS[plan_code] || 29, status: 'paid', payment_verified: true, refunded_usd: 0, period: 'current', created_at: now() });
  return { activated: true, subscription_id: sub.id, plan_code };
}

const NEW_COMPANIES = ['Lumen Grid', 'Cobalt Analytics', 'Riverstone Bank', 'Tidewater Media', 'Quartz Mobility', 'Fernhill Farms', 'Polar Labs', 'Kestrel Security', 'Sable Retail', 'Juniper Clinics'];
const newCompanyName = () => pick(NEW_COMPANIES);

module.exports = { seed, registerTools, TOOL_SPECS, signPayload, verifySignature, processPaymentWebhook, PLANS, newCompanyName };
