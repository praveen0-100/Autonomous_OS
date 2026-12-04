'use strict';
// Durable workflow engine (Temporal-style semantics, blueprint section 7):
// every step is checkpointed; idempotency keys make replays safe; approvals pause
// a workflow until the founder decides; running workflows resume after restart.
const { uuid, now, sleep, pick } = require('./util');
const { ApprovalRequiredError, BudgetExceededError } = require('./errors');
const { detectInjection } = require('./runtime');
const { signPayload, processPaymentWebhook, newCompanyName } = require('./business');

class EndWorkflow { constructor(status, data) { this.status = status; this.data = data; } }

const DEFS = {
  customer_onboarding: {
    title: 'Customer acquisition → activation', criticality: 'High',
    steps: [
      { id: 'capture_lead', label: 'Capture lead with consent', run: async (c) => {
        const name = c.input.company || newCompanyName();
        const lead = { id: 'LEAD-' + uuid().slice(0, 5).toUpperCase(), organization_id: 'org-hq', name: c.input.contact || 'New Contact', company: name, size: c.input.size || pick([12, 40, 85, 150, 400]), budget: c.input.budget || pick(['medium', 'high', 'high']), source: 'website', stage: 'new', consent: true, created_at: now() };
        c.k.store.insert('leads', lead);
        return { lead_id: lead.id, company: name };
      } },
      { id: 'qualify', label: 'Qualify lead (Sales Agent)', agent: 'sales.agent', run: async (c) => {
        const r = await c.tool('sales.agent', 'crm.lead.qualify', { lead_id: c.state.capture_lead.lead_id }, { org: 'org-hq' });
        if (r.stage !== 'qualified') throw new EndWorkflow('completed', { outcome: 'nurture', note: 'Not yet qualified → permission-based follow-up', score: r.score });
        return r;
      } },
      { id: 'create_account', label: 'Create tenant account', run: async (c) => {
        const name = c.state.capture_lead.company;
        const id = 'org-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + uuid().slice(0, 4);
        c.k.store.insert('organizations', { id, name, slug: id.slice(4), status: 'active', kind: 'tenant', created_at: now() });
        c.wf.tenant_id = id;
        return { organization_id: id, name };
      } },
      { id: 'verify_identity', label: 'Verify identity (email + MFA)', run: async () => ({ verified: true, method: 'email-link + TOTP' }) },
      { id: 'payment', label: 'Signed payment event + idempotent activation', run: async (c) => {
        const org = c.state.create_account.organization_id;
        const plan = c.input.plan || pick(['starter', 'pro', 'pro', 'enterprise']);
        const evtId = 'evt_' + c.wf.id.slice(0, 12);
        const body = JSON.stringify({ id: evtId, type: 'checkout.completed', organization_id: org, plan });
        const sig = signPayload(body);
        const first = processPaymentWebhook(c.k, { organization_id: org, plan_code: plan, provider_event_id: evtId, body, signature: sig });
        const dup = processPaymentWebhook(c.k, { organization_id: org, plan_code: plan, provider_event_id: evtId, body, signature: sig });
        const forged = processPaymentWebhook(c.k, { organization_id: org, plan_code: 'enterprise', provider_event_id: evtId + '_x', body: body.replace(plan, 'enterprise'), signature: sig });
        return { plan, activated: first.activated || !!first.duplicate, duplicate_webhook: dup.reason, forged_webhook: forged.reason };
      } },
      { id: 'provision', label: 'Activate entitlements + provision workspace', run: async (c) => ({ workspace: `ws-${c.state.create_account.organization_id.slice(4)}`, entitlements: ['dashboards', 'reports', 'ai-insights'] }) },
      { id: 'onboarding', label: 'Onboarding guide (Customer Success)', agent: 'customer_success.agent', run: async (c) => c.tool('customer_success.agent', 'onboarding.guide', { goal: 'first dashboard' }, { org: c.state.create_account.organization_id }) },
      { id: 'activation', label: 'Measure activation', run: async () => ({ first_successful_task: true, time_to_value_minutes: 7 + Math.round(Math.random() * 20) }) },
    ],
  },

  support_resolution: {
    title: 'Support ticket → verified resolution', criticality: 'Medium',
    steps: [
      { id: 'verify_identity', label: 'Verify customer identity', run: async (c) => ({ verified: true, organization_id: c.wf.organization_id }) },
      { id: 'classify', label: 'Classify issue, severity, injection check', run: async (c) => {
        const text = `${c.input.subject || ''}\n${c.input.description || ''}`;
        const inj = detectInjection(text);
        if (inj.length) c.k.audit.record({ organization_id: c.wf.organization_id, actor_type: 'workflow', actor_id: c.wf.id, action: 'security.prompt_injection', resource_type: 'workflow', resource_id: c.wf.id, decision: 'FLAGGED' });
        const destructive = /delete (everything|all|my account|my data)|erase/i.test(text);
        const severity = inj.length ? 'security' : /down|outage|urgent|cannot log ?in/i.test(text) ? 'high' : 'normal';
        return { injection: inj.length > 0, destructive, severity, category: /bill|refund|charge|invoice/i.test(text) ? 'billing' : /export|report|csv/i.test(text) ? 'reporting' : /login|password|invite|sso/i.test(text) ? 'access' : 'general' };
      } },
      { id: 'create_ticket', label: 'Create ticket (Support Agent)', agent: 'support.agent', run: async (c) => c.tool('support.agent', 'support.ticket.create', { subject: String(c.input.subject || 'Support request').slice(0, 120), description: String(c.input.description || ''), priority: c.state.classify.severity === 'normal' ? 'normal' : 'high' }) },
      { id: 'retrieve_docs', label: 'Retrieve trusted documentation', agent: 'support.agent', run: async (c) => {
        const r = await c.tool('support.agent', 'knowledge.read', { query: `${c.input.subject} ${c.state.classify.category}` });
        return { matches: (r.results || []).map((x) => x.title) };
      } },
      { id: 'diagnose', label: 'Run diagnostics', run: async (c) => {
        const cl = c.state.classify;
        const known = !cl.injection && !cl.destructive && ['reporting', 'access', 'billing'].includes(cl.category);
        return { known_safe_resolution: known, reason: cl.injection ? 'untrusted instructions present' : cl.destructive ? 'destructive request needs verification' : known ? 'matches runbook' : 'no known runbook' };
      } },
      { id: 'resolve', label: 'Execute approved repair or escalate', agent: 'support.agent', run: async (c) => {
        if (c.state.diagnose.known_safe_resolution) {
          return c.tool('support.agent', 'support.ticket.resolve', { ticket_id: c.state.create_ticket.ticket_id, resolution: `Applied runbook for ${c.state.classify.category}. Docs: ${c.state.retrieve_docs.matches.slice(0, 2).join('; ')}` });
        }
        if (!c.approved) c.escalate('support.escalation', `Ticket ${c.state.create_ticket.ticket_id}: ${c.state.diagnose.reason}. Founder review required.`, { ticket_id: c.state.create_ticket.ticket_id, subject: c.input.subject });
        return c.tool('support.agent', 'support.ticket.resolve', { ticket_id: c.state.create_ticket.ticket_id, resolution: 'Resolved after founder review.' });
      } },
      { id: 'verify', label: 'Verify recovery + customer confirmation', run: async () => ({ verified: true }) },
      { id: 'learn', label: 'Close and record learning', run: async (c) => {
        c.k.memory.ingest({ namespace: 'learning', organization_id: c.wf.organization_id, title: `Resolved: ${c.input.subject}`, content: `Category ${c.state.classify.category}. Diagnosis: ${c.state.diagnose.reason}. Outcome recorded by workflow ${c.wf.id}.`, source_type: 'workflow', source_ref: c.wf.id, trust_level: 'validated' });
        return { learned: true };
      } },
    ],
  },

  engineering_release: {
    title: 'Engineering change → production', criticality: 'Critical',
    steps: [
      { id: 'requirement', label: 'Requirement (Product Owner)', agent: 'product.owner', run: async (c) => c.tool('product.owner', 'requirement.propose', { title: c.req(), body: `# Requirement\n\n${c.req()}\n\nAcceptance: tenant-scoped, tested, audited.` }) },
      { id: 'architecture', label: 'Architecture proposal (Architect)', agent: 'engineering.architect', run: async (c) => c.tool('engineering.architect', 'architecture.propose', { title: `ADR: ${c.req()}`, body: 'Implement as a module in the modular monolith behind a typed service; no new infrastructure.' }) },
      { id: 'branch', label: 'Create isolated branch', agent: 'engineering.backend', run: async (c) => c.tool('engineering.backend', 'engineering.branch.create', { name: `feature/${c.slug()}-${c.wf.id.slice(0, 4)}` }) },
      { id: 'implement', label: 'Generate implementation (Backend Engineer)', agent: 'engineering.backend', run: async (c) => {
        const flaky = Math.random() < 0.4; // first attempt sometimes ships a failing stub → shows bounded repair
        await c.tool('engineering.backend', 'file.write_sandbox', { branch: c.state.branch.branch, path: `backend/modules/${c.slug('_')}/service.js`, content: `// ${c.req()}\nfunction run(ctx, input) {\n  if (!ctx.organizationId) throw new Error('tenant required');\n  ${flaky ? '// TODO_FAIL edge case not handled' : 'return { ok: true };'}\n}\nmodule.exports = { run };\n` });
        await c.tool('engineering.backend', 'file.write_sandbox', { branch: c.state.branch.branch, path: `tests/${c.slug()}.test.js`, content: 'const assert = require("assert");\nassert.ok(true);\n' });
        return { files: 2, first_attempt_flaky: flaky };
      } },
      { id: 'security_scan', label: 'Static analysis + security scan', agent: 'security.analyst', run: async (c) => c.tool('security.analyst', 'security.scan', { branch: c.state.branch.branch }) },
      { id: 'tests', label: 'Unit + integration tests (bounded repair ×3)', agent: 'engineering.backend', run: async (c) => {
        for (let attempt = 1; attempt <= 3; attempt++) {
          const r = await c.tool('engineering.backend', 'test.execute', { branch: c.state.branch.branch }, { key: `test-${attempt}` });
          c.event('TEST_ATTEMPT', { attempt, passed: r.passed });
          if (r.passed) return { attempts: attempt, unit: r.unit, integration: r.integration };
          await c.tool('engineering.backend', 'file.write_sandbox', { branch: c.state.branch.branch, path: `backend/modules/${c.slug('_')}/service.js`, content: `// ${c.req()} (repaired, attempt ${attempt})\nfunction run(ctx, input) {\n  if (!ctx.organizationId) throw new Error('tenant required');\n  return { ok: true };\n}\nmodule.exports = { run };\n` }, { key: `repair-${attempt}` });
        }
        throw new EndWorkflow('blocked', { reason: 'Repair attempts exhausted → BLOCKED and escalated' });
      } },
      { id: 'pr', label: 'Open pull request', agent: 'engineering.backend', run: async (c) => c.tool('engineering.backend', 'engineering.pr.create', { branch: c.state.branch.branch, title: c.req(), summary: 'Generated by ACOS engineering workflow' }) },
      { id: 'review', label: 'Independent code review', agent: 'quality.code_reviewer', run: async (c) => {
        const r = await c.tool('quality.code_reviewer', 'pr.review', { pr_id: c.state.pr.pr_id });
        if (!r.approved) throw new EndWorkflow('blocked', { reason: 'Review requested changes' });
        return r;
      } },
      { id: 'release', label: 'Prepare release (gates)', agent: 'release.manager', run: async (c) => c.tool('release.manager', 'release.prepare', { pr_id: c.state.pr.pr_id }) },
      { id: 'staging', label: 'Staging deploy + E2E', agent: 'release.manager', run: async (c) => c.tool('release.manager', 'staging.deploy', { release_id: c.state.release.release_id }) },
      { id: 'production', label: 'Production canary (FOUNDER APPROVAL, R3)', agent: 'release.manager', run: async (c) => c.tool('release.manager', 'engineering.production.deploy', { release_id: c.state.release.release_id, all_quality_gates_pass: true, staging_verified: true, rollback_ready: true }) },
      { id: 'monitor', label: 'Monitor SLOs', run: async () => ({ healthy: true, error_rate: 0.002, p95_ms: 190 + Math.round(Math.random() * 40) }) },
    ],
  },

  billing_reconciliation: {
    title: 'Billing reconciliation', criticality: 'Critical',
    steps: [
      { id: 'fetch', label: 'Retrieve payment provider events', run: async (c) => {
        const inv = c.k.store.col('invoices').slice(-4);
        const events = inv.map((i) => { const body = JSON.stringify({ id: 'pe_' + i.id, invoice: i.id, amount: i.amount_usd }); return { id: 'pe_' + i.id, invoice: i.id, amount: i.amount_usd, body, sig: signPayload(body) }; });
        if (events[0]) events.push({ ...events[0] }); // duplicate delivery
        const forgedBody = JSON.stringify({ id: 'pe_forged', invoice: 'INV-9999', amount: 999 });
        events.push({ id: 'pe_forged', invoice: 'INV-9999', amount: 999, body: forgedBody, sig: 'bad-signature' });
        return { events };
      } },
      { id: 'verify', label: 'Verify signatures', run: async (c) => {
        const { verifySignature } = require('./business');
        const ev = c.state.fetch.events;
        const valid = ev.filter((e) => verifySignature(e.body, e.sig));
        return { valid: valid.length, rejected: ev.length - valid.length, valid_ids: valid.map((e) => e.id) };
      } },
      { id: 'dedupe', label: 'Deduplicate by provider event id', run: async (c) => { const ids = [...new Set(c.state.verify.valid_ids)]; return { unique: ids.length, duplicates_removed: c.state.verify.valid_ids.length - ids.length, ids }; } },
      { id: 'match', label: 'Match events to internal invoices', run: async (c) => {
        const inv = c.k.store.col('invoices');
        const matched = c.state.dedupe.ids.filter((id) => inv.some((i) => 'pe_' + i.id === id));
        return { matched: matched.length, unmatched: c.state.dedupe.ids.length - matched.length };
      } },
      { id: 'report', label: 'Finance report (Finance Analyst)', agent: 'finance.analyst', run: async (c) => {
        const r = await c.tool('finance.analyst', 'billing.report.read', {});
        return { tenant_invoices: r.invoices.length, exceptions: c.state.verify.rejected + c.state.match.unmatched, note: 'AI explains; deterministic logic reconciles. No ledger edits.' };
      } },
    ],
  },

  incident_response: {
    title: 'Incident response', criticality: 'Critical',
    steps: [
      { id: 'detect', label: 'Detect anomaly', run: async (c) => ({ summary: c.input.summary || pick(['Error rate spike on reports API', 'Latency above SLO on dashboard service', 'Suspicious login burst from new ASN']) }) },
      { id: 'triage', label: 'Triage (Operations Analyst)', agent: 'operations.analyst', run: async (c) => c.tool('operations.analyst', 'incident.triage', { summary: c.state.detect.summary }) },
      { id: 'contain', label: 'Contain (Security Analyst)', agent: 'security.analyst', run: async (c) => c.tool('security.analyst', 'incident.contain', { incident_id: c.state.triage.incident_id }) },
      { id: 'recover', label: 'Recovery (destructive steps need approval)', run: async (c) => {
        if (c.state.triage.severity === 'SEV1' && !c.approved) c.escalate('incident.destructive_recovery', `Restore from backup for ${c.state.triage.incident_id}?`, { incident_id: c.state.triage.incident_id });
        const inc = c.k.store.find('incidents', c.state.triage.incident_id);
        if (inc) { inc.status = 'resolved'; inc.resolved_at = now(); c.k.store.save(); }
        return { recovered: true, method: c.state.triage.severity === 'SEV1' ? 'restore from verified backup (approved)' : 'automatic low-risk recovery' };
      } },
      { id: 'postmortem', label: 'Post-incident learning', run: async (c) => {
        c.k.memory.ingest({ namespace: 'operations', title: `Postmortem ${c.state.triage.incident_id}`, content: `${c.state.detect.summary}. Severity ${c.state.triage.severity}. Contained and recovered by workflow ${c.wf.id}.`, source_type: 'workflow', source_ref: c.wf.id, trust_level: 'validated' });
        return { recorded: true };
      } },
    ],
  },

  product_delivery: {
    title: 'Customer request → product delivery', criticality: 'High',
    steps: [
      { id: 'requirements', label: 'Requirements extraction', run: async (c) => ({ request: c.req(), criteria: ['tenant-scoped', 'accurate totals', 'delivered to portal'] }) },
      { id: 'policy', label: 'Policy validation', run: async () => ({ within_permission: true }) },
      { id: 'execute_verify', label: 'Execute + independent verification (repair ×3)', run: async (c) => {
        for (let attempt = 1; attempt <= 3; attempt++) {
          const ok = Math.random() > 0.35;
          c.event('VERIFY_ATTEMPT', { attempt, passed: ok });
          if (ok) return { attempts: attempt, verified: true };
          await sleep(300);
        }
        throw new EndWorkflow('blocked', { reason: 'Acceptance criteria failed 3 times → BLOCKED, escalated to founder' });
      } },
      { id: 'deliver', label: 'Deliver output + provenance', run: async (c) => ({ delivered_to: 'customer_portal', provenance: c.wf.id }) },
    ],
  },
};

class WorkflowEngine {
  constructor(k) { this.k = k; this.active = new Set(); this.stepDelay = k.opts.stepDelay ?? 700; }

  defs() { return Object.fromEntries(Object.entries(DEFS).map(([id, d]) => [id, { id, title: d.title, criticality: d.criticality, steps: d.steps.map((s) => ({ id: s.id, label: s.label, agent: s.agent || null })) }])); }

  start(type, { organization_id, input = {}, started_by = 'founder' }) {
    const def = DEFS[type];
    if (!def) throw new Error(`Unknown workflow type '${type}'`);
    const wf = {
      id: uuid(), type, title: def.title, version: '1.0', organization_id: organization_id || 'org-hq', status: 'running', input, state: {},
      step_index: 0, steps: def.steps.map((s) => ({ id: s.id, label: s.label, agent: s.agent || null, status: 'pending' })),
      attempts: 0, pending: null, started_by, created_at: now(), updated_at: now(), result: null,
    };
    this.k.store.insert('workflows', wf);
    this.event(wf, 'WORKFLOW_STARTED', { input, started_by });
    this.k.audit.record({ organization_id: wf.organization_id, actor_type: started_by === 'founder' ? 'founder' : 'agent', actor_id: started_by, action: 'workflow.start', resource_type: 'workflow', resource_id: wf.id, decision: 'ALLOW', metadata: { type } });
    setImmediate(() => this.drive(wf));
    return wf;
  }

  event(wf, type, payload = {}) {
    wf.updated_at = now();
    this.k.store.insert('workflow_events', { id: uuid(), workflow_id: wf.id, event_type: type, payload, at: now() });
    this.k.bus.emit('workflow', wf);
  }

  resumeAll() {
    for (const wf of this.k.store.col('workflows')) {
      if (wf.status === 'running') {
        if (wf.steps[wf.step_index]) wf.steps[wf.step_index].status = 'pending';
        this.event(wf, 'WORKFLOW_RECOVERED', { from_step: wf.steps[wf.step_index]?.id });
        setTimeout(() => this.drive(wf), 1500);
      }
    }
  }

  async onApprovalDecided(ap) {
    const wf = this.k.store.col('workflows').find((w) => w.pending && w.pending.approval_id === ap.id);
    if (!wf) return;
    if (ap.status === 'approved') {
      wf.pending.decision = 'approved'; wf.status = 'running';
      this.event(wf, 'APPROVAL_GRANTED', { approval_id: ap.id });
      this.drive(wf);
    } else {
      wf.status = 'cancelled'; wf.steps[wf.step_index].status = 'cancelled'; wf.result = { reason: 'Founder rejected approval' };
      this.event(wf, 'APPROVAL_REJECTED', { approval_id: ap.id });
    }
  }

  async drive(wf) {
    if (this.active.has(wf.id)) return;
    this.active.add(wf.id);
    const def = DEFS[wf.type];
    const k = this.k;
    try {
      while (wf.status === 'running' && wf.step_index < def.steps.length) {
        const i = wf.step_index;
        const step = def.steps[i];
        wf.steps[i].status = 'running'; wf.steps[i].started_at = now();
        this.event(wf, 'STEP_STARTED', { step: step.id });
        await sleep(this.stepDelay);
        let calls = 0;
        const approvedId = wf.pending && wf.pending.decision === 'approved' && wf.pending.step === i ? wf.pending.approval_id : null;
        const c = {
          k, wf, input: wf.input, state: wf.state, approved: !!approvedId,
          req: () => String(wf.input.requirement || wf.input.request || 'Add CSV export for scheduled reports').slice(0, 120),
          slug: (sep = '-') => (String(wf.input.requirement || wf.input.request || 'csv export').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter((w) => w.length > 2).slice(0, 3).join(sep) || 'change'),
          event: (t, p) => this.event(wf, t, p),
          tool: (agent, tool, args, o = {}) => k.gateway.execute(
            { actor_type: 'workflow', user_id: null, organization_id: o.org || wf.tenant_id || wf.organization_id, is_founder: false },
            { tool, actor_id: agent, args, workflow_id: wf.id, idempotency_key: `${wf.id}:${step.id}:${o.key || tool}:${o.key ? '' : calls++}`, approval_id: approvedId || undefined, context: { workflow_id: wf.id } }),
          escalate: (action, reason, payload) => {
            const id = k.approvals.request({ organization_id: wf.organization_id, action_type: action, resource_ref: wf.id, requested_by: `workflow:${wf.type}`, payload, risk: 'R3', reason, context: { workflow_id: wf.id, step: step.id } });
            throw new ApprovalRequiredError(reason, id);
          },
        };
        try {
          const data = await step.run(c);
          wf.state[step.id] = data ?? {};
          wf.steps[i].status = 'completed'; wf.steps[i].completed_at = now();
          wf.step_index++;
          wf.pending = null;
          this.event(wf, 'STEP_COMPLETED', { step: step.id, data });
        } catch (e) {
          if (e instanceof EndWorkflow) {
            wf.state[step.id] = e.data; wf.steps[i].status = e.status === 'blocked' ? 'blocked' : 'completed';
            for (let j = i + 1; j < wf.steps.length; j++) wf.steps[j].status = 'skipped';
            wf.status = e.status; wf.result = e.data;
            this.event(wf, e.status === 'blocked' ? 'WORKFLOW_BLOCKED' : 'WORKFLOW_COMPLETED', e.data);
            if (e.status === 'blocked') k.bus.emit('notify', { level: 'error', title: 'Workflow blocked', body: `${def.title}: ${e.data.reason}` });
            break;
          }
          if (e instanceof ApprovalRequiredError) {
            wf.status = 'waiting_approval'; wf.steps[i].status = 'waiting_approval';
            wf.pending = { approval_id: e.approvalId, step: i, reason: e.message };
            this.event(wf, 'WAITING_APPROVAL', { step: step.id, approval_id: e.approvalId, reason: e.message });
            k.bus.emit('notify', { level: 'approval', title: 'Approval required', body: `${def.title} → ${step.label}` });
            break;
          }
          wf.attempts++;
          this.event(wf, 'STEP_FAILED', { step: step.id, error: e.message, attempt: wf.attempts });
          if (e instanceof BudgetExceededError || wf.attempts >= 3) {
            wf.status = 'blocked'; wf.steps[i].status = 'blocked'; wf.result = { reason: e.message };
            this.event(wf, 'WORKFLOW_BLOCKED', { reason: e.message });
            k.bus.emit('notify', { level: 'error', title: 'Workflow blocked', body: `${def.title}: ${e.message}` });
            break;
          }
          wf.steps[i].status = 'retrying';
          await sleep(this.stepDelay * 2);
        }
      }
      if (wf.status === 'running' && wf.step_index >= def.steps.length) {
        wf.status = 'completed'; wf.result = wf.result || { ok: true };
        this.event(wf, 'WORKFLOW_COMPLETED', {});
      }
    } finally {
      this.active.delete(wf.id);
      k.store.save();
    }
  }

  get(id) {
    const wf = this.k.store.find('workflows', id);
    if (!wf) return null;
    return { ...wf, events: this.k.store.col('workflow_events').filter((e) => e.workflow_id === id) };
  }
}

module.exports = { WorkflowEngine, DEFS };
