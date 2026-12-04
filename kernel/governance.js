'use strict';
// Governance: agent registry, policy engine, approvals, budget controller, audit ledger.
// Ported from acos-v1.0 backend/autonomy/* (Python) to dependency-free Node.js.
const fs = require('fs');
const path = require('path');
const yaml = require('./yaml');
const { uuid, sha256, now, canonical, round } = require('./util');
const { AuthorizationDeniedError, BudgetExceededError } = require('./errors');

// ---------------------------------------------------------------- Audit ledger
// Every record carries the hash of the previous one, so any later edit to the
// ledger breaks the chain and verify() reports where.
class AuditLedger {
  constructor(store, bus) { this.store = store; this.bus = bus; }

  record(ev) {
    const log = this.store.col('audit');
    const prev = log.length ? log[log.length - 1].hash : 'GENESIS';
    const row = {
      id: uuid(),
      organization_id: ev.organization_id || null,
      actor_type: ev.actor_type || 'system',
      actor_id: ev.actor_id || 'kernel',
      action: ev.action,
      resource_type: ev.resource_type || 'system',
      resource_id: String(ev.resource_id ?? ''),
      decision: ev.decision || 'INFO',
      correlation_id: ev.correlation_id || uuid(),
      metadata: ev.metadata || {},
      occurred_at: now(),
      prev_hash: prev,
    };
    row.hash = sha256(prev + canonical({ ...row, hash: undefined }));
    this.store.insert('audit', row);
    this.bus.emit('audit', row);
    return row;
  }

  verify() {
    const log = this.store.col('audit');
    for (let i = 1; i < log.length; i++) {
      const r = log[i];
      if (r.prev_hash !== log[i - 1].hash) return { ok: false, broken_at: r.id, index: i, checked: log.length };
      if (sha256(r.prev_hash + canonical({ ...r, hash: undefined })) !== r.hash) return { ok: false, broken_at: r.id, index: i, checked: log.length };
    }
    return { ok: true, checked: log.length };
  }
}

// ---------------------------------------------------------------- Agent registry
class AgentRegistry {
  constructor(configDir, store) {
    this.store = store;
    this.manifests = new Map();
    const dir = path.join(configDir, 'agents');
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    for (const f of walk(dir).filter((f) => f.endsWith('.yaml'))) {
      const doc = yaml.parse(fs.readFileSync(f, 'utf8'));
      const a = doc && doc.agent;
      this.validate(a, f);
      a.source_file = path.relative(configDir, f).replace(/\\/g, '/');
      Object.freeze(a.capabilities); Object.freeze(a.denied_capabilities);
      this.manifests.set(a.id, Object.freeze(a));
    }
  }

  validate(a, f) {
    const need = ['id', 'name', 'department', 'version', 'capabilities', 'denied_capabilities', 'budget', 'runtime'];
    for (const k of need) if (!a || a[k] === undefined) throw new Error(`Invalid agent manifest ${f}: missing '${k}'`);
    const overlap = a.capabilities.filter((c) => a.denied_capabilities.includes(c));
    if (overlap.length) throw new Error(`Manifest ${a.id} both grants and denies: ${overlap.join(', ')}`);
  }

  status(id) { return this.store.obj('agent_status')[id] || 'active'; }

  get(id) {
    const m = this.manifests.get(id);
    return m ? { ...m, status: this.status(id) } : null;
  }

  list() { return [...this.manifests.keys()].map((id) => this.get(id)).sort((a, b) => String(a.code).localeCompare(String(b.code))); }

  // Only the founder (through the authenticated API) may change an agent's status.
  setStatus(id, status, auth) {
    if (!auth || !auth.is_founder) throw new AuthorizationDeniedError('Only the founder may enable or disable agents.');
    if (!this.manifests.has(id)) throw new AuthorizationDeniedError(`Unknown agent '${id}'.`);
    this.store.obj('agent_status')[id] = status === 'disabled' ? 'disabled' : 'active';
    this.store.save();
  }
}

// ---------------------------------------------------------------- Policy engine
class PolicyEngine {
  constructor(configDir) {
    const p = (n) => path.join(configDir, 'policies', n);
    this.raw = {};
    for (const n of ['autonomy.yaml', 'permissions.yaml', 'constitution.yaml', 'budgets.yaml', 'release-gates.yaml']) {
      this.raw[n] = fs.readFileSync(p(n), 'utf8');
    }
    this.autonomy = yaml.parse(this.raw['autonomy.yaml']);
    this.permissions = yaml.parse(this.raw['permissions.yaml']);
    this.constitution = yaml.parse(this.raw['constitution.yaml']);
    this.version = this.autonomy.policy_version;
  }

  actionRisk(action) { return (this.autonomy.actions[action] || {}).risk || 'R3'; }

  evaluate({ agent, action, args = {}, isFounder = false }) {
    const deny = (risk, reason) => ({ allowed: false, risk_level: risk, requires_approval: false, reason });
    if (agent.status !== 'active') return deny('R4', `Agent '${agent.id}' is disabled (status=${agent.status}).`);

    const globalDenied = this.permissions.denied_for_all_agents || [];
    if (globalDenied.includes(action) || agent.denied_capabilities.includes(action)) {
      return deny('R4', `Action '${action}' is explicitly denied for agent '${agent.id}'.`);
    }

    const cfg = (this.autonomy.actions || {})[action];
    if (!cfg) return deny('R3', `Action '${action}' is not defined in autonomy policy (default deny).`);

    const risk = cfg.risk || 'R3';
    const allowed = cfg.allowed_agents || [];
    if (!allowed.includes('*') && !allowed.includes(agent.id)) {
      return deny(risk, `Agent '${agent.id}' is not in allowed_agents for '${action}'.`);
    }
    if (!allowed.includes('*') && !agent.capabilities.includes(action)) {
      return deny(risk, `Agent '${agent.id}' lacks capability '${action}' in its manifest.`);
    }

    // Pre-conditions (e.g. production deploy needs passing gates, staging and rollback).
    for (const [cond, expected] of Object.entries(cfg.conditions || {})) {
      if (args[cond] !== expected) return deny(risk, `Condition '${cond}' not satisfied for '${action}'.`);
    }

    if (action === 'billing.refund.execute') {
      const c = cfg.constraints || {};
      const max = Number(c.max_amount_usd ?? 10);
      const amt = Number(args.amount_usd || 0);
      if (c.require_verified_payment && !args.verified_payment) return deny(risk, 'Refund requires a verified original payment.');
      if (c.require_original_transaction && !args.invoice_id) return deny(risk, 'Refund requires the original transaction (invoice_id).');
      if (!(amt > 0)) return deny(risk, 'Refund amount must be positive.');
      if (amt > max && !isFounder) {
        return { allowed: true, risk_level: risk, requires_approval: true, reason: `Refund $${amt.toFixed(2)} exceeds policy limit $${max.toFixed(2)}; founder approval required.` };
      }
    }

    const requiresApproval = cfg.approval === 'founder' && !isFounder;
    return { allowed: true, risk_level: risk, requires_approval: requiresApproval, reason: requiresApproval ? 'Founder approval required' : 'Permitted by policy' };
  }
}

// ---------------------------------------------------------------- Approvals
const payloadHash = (action, ref, payload) => sha256(canonical({ action_type: action, resource_ref: ref, payload }));

class ApprovalService {
  constructor(store, bus) { this.store = store; this.bus = bus; }

  request({ organization_id, action_type, resource_ref, requested_by, payload, risk, reason, context, ttlMinutes = 60 }) {
    const row = {
      id: uuid(), organization_id: organization_id || null, action_type, resource_ref, requested_by,
      payload, payload_hash: payloadHash(action_type, resource_ref, payload), risk: risk || null,
      reason: reason || '', context: context || null, status: 'pending', approved_by: null,
      expires_at: new Date(Date.now() + ttlMinutes * 60000).toISOString(), created_at: now(), decided_at: null,
    };
    this.store.insert('approvals', row);
    this.bus.emit('approval', row);
    return row.id;
  }

  decide({ id, approved, auth, note }) {
    if (!auth || !auth.is_founder) throw new AuthorizationDeniedError('Only the founder can approve or reject critical actions.');
    const row = this.store.find('approvals', id);
    if (!row) throw new AuthorizationDeniedError('Approval record not found.');
    this.expireIfNeeded(row);
    if (row.status !== 'pending') throw new AuthorizationDeniedError(`Approval already decided (${row.status}).`);
    row.status = approved ? 'approved' : 'rejected';
    row.approved_by = auth.user_id;
    row.decided_at = now();
    row.note = note || '';
    this.store.save();
    this.bus.emit('approval', row);
    this.bus.emit('approval.decided', row);
    return row;
  }

  expireIfNeeded(row) {
    if (row.status === 'pending' && row.expires_at < now()) { row.status = 'expired'; this.store.save(); this.bus.emit('approval', row); }
  }

  // Single use, payload-bound, expiring. Anything else is refused.
  validateAndConsume({ id, action_type, resource_ref, payload }) {
    const row = this.store.find('approvals', id);
    if (!row) return { ok: false, reason: 'not found' };
    if (row.status === 'approved' && row.expires_at < now()) { row.status = 'expired'; this.store.save(); }
    if (row.status !== 'approved') return { ok: false, reason: `status is ${row.status}` };
    if (row.action_type !== action_type || row.resource_ref !== resource_ref) return { ok: false, reason: 'action/resource mismatch' };
    if (row.payload_hash !== payloadHash(action_type, resource_ref, payload)) return { ok: false, reason: 'payload hash mismatch' };
    row.status = 'consumed';
    row.consumed_at = now();
    this.store.save();
    this.bus.emit('approval', row);
    return { ok: true };
  }

  list() {
    const rows = this.store.col('approvals');
    rows.forEach((r) => this.expireIfNeeded(r));
    return rows.slice().reverse();
  }
}

// ---------------------------------------------------------------- Budget controller
class BudgetController {
  constructor(configDir, store, bus) {
    this.store = store; this.bus = bus;
    this.config = yaml.parse(fs.readFileSync(path.join(configDir, 'policies', 'budgets.yaml'), 'utf8'));
  }

  period() { return new Date().toISOString().slice(0, 10); }

  row(scopeType, scopeId, limit) {
    const period = this.period();
    const rows = this.store.col('budgets');
    let r = rows.find((b) => b.scope_type === scopeType && b.scope_id === scopeId && b.period_start === period);
    if (!r) {
      r = { id: uuid(), scope_type: scopeType, scope_id: scopeId, period_start: period, limit_amount: limit, spent_amount: 0, currency: 'USD' };
      this.store.insert('budgets', r);
    }
    return r;
  }

  companyRow() { return this.row('company', 'global', Number(this.config.limits.company_daily_usd)); }

  mode() {
    const r = this.companyRow();
    const ratio = r.limit_amount > 0 ? r.spent_amount / r.limit_amount : 1;
    if (ratio >= 1) return 'emergency';
    if (ratio >= Number(this.config.operating_modes.economy.threshold_pct || 0.9)) return 'economy';
    return 'normal';
  }

  checkAndReserve({ scopeType, scopeId, amount, limit }) {
    const company = this.companyRow();
    const scoped = this.row(scopeType, scopeId, Number(limit ?? this.config.limits.default_agent_daily_usd));
    if (company.spent_amount + amount > company.limit_amount) {
      throw new BudgetExceededError(`Company daily budget exhausted (spent $${company.spent_amount.toFixed(4)} of $${company.limit_amount.toFixed(2)}).`);
    }
    if (scoped.spent_amount + amount > scoped.limit_amount) {
      throw new BudgetExceededError(`Budget exceeded for ${scopeType}:${scopeId} (spent $${scoped.spent_amount.toFixed(4)}, requested $${amount.toFixed(4)}, limit $${scoped.limit_amount.toFixed(2)}).`);
    }
    const before = this.mode();
    company.spent_amount = round(company.spent_amount + amount, 6);
    scoped.spent_amount = round(scoped.spent_amount + amount, 6);
    this.store.save();
    const after = this.mode();
    if (after !== before) this.bus.emit('budget.mode', { from: before, to: after });
    this.bus.emit('budget', this.summary());
  }

  // Founder-only: agents can never change budgets (constitution.authority).
  reset(auth) {
    if (!auth || !auth.is_founder) throw new AuthorizationDeniedError('Only the founder may reset budgets.');
    const p = this.period();
    for (const b of this.store.col('budgets')) if (b.period_start === p) b.spent_amount = 0;
    this.store.save();
    this.bus.emit('budget', this.summary());
  }

  summary() {
    const p = this.period();
    const rows = this.store.col('budgets').filter((b) => b.period_start === p);
    const company = this.companyRow();
    return {
      period: p, mode: this.mode(), currency: 'USD',
      company: { limit: company.limit_amount, spent: company.spent_amount },
      monthly_envelope: this.config.planning_envelope_monthly_usd,
      agents: rows.filter((r) => r.scope_type === 'agent').map((r) => ({ id: r.scope_id, limit: r.limit_amount, spent: r.spent_amount })),
      limits: this.config.limits,
    };
  }
}

module.exports = { AuditLedger, AgentRegistry, PolicyEngine, ApprovalService, BudgetController, payloadHash };
