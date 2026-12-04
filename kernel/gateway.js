'use strict';
// Tool Gateway: the single path through which any agent touches the business.
// Implements the blueprint's authorization algorithm (section 6.3).
const { uuid, sha256, canonical, now } = require('./util');
const { AuthorizationDeniedError, TenantIsolationError, ApprovalRequiredError } = require('./errors');

const COST_BY_RISK = { R0: 0.001, R1: 0.002, R2: 0.005, R3: 0.01, R4: 0.01 };

class ToolGateway {
  constructor(k) { this.k = k; this.handlers = new Map(); }

  register(name, fn) { this.handlers.set(name, fn); }

  // auth: { actor_type, user_id, organization_id, is_founder }
  // req:  { tool, actor_id, args, workflow_id, idempotency_key, approval_id, context }
  async execute(auth, req) {
    const { k } = this;
    const corr = uuid();
    const args = req.args && typeof req.args === 'object' ? req.args : {};
    const audit = (decision, extra = {}) => k.audit.record({
      organization_id: auth.organization_id, actor_type: 'agent', actor_id: req.actor_id, action: req.tool,
      resource_type: extra.resource_type || 'tool', resource_id: extra.resource_id || req.tool, decision, correlation_id: corr,
      metadata: { workflow_id: req.workflow_id || null, run_id: req.context?.run_id || null, ...extra.metadata },
    });
    const emit = (decision, detail) => k.bus.emit('tool', { at: now(), tool: req.tool, agent: req.actor_id, decision, detail, organization_id: auth.organization_id, run_id: req.context?.run_id || null, workflow_id: req.workflow_id || null });

    // 1. Validate tool schema / registration
    if (!this.handlers.has(req.tool)) {
      audit('DENY', { metadata: { reason: 'unregistered tool' } }); emit('DENY', 'unregistered tool');
      throw new AuthorizationDeniedError(`Unknown or unregistered tool '${req.tool}'.`);
    }
    // 2. Verify authenticated actor
    const agent = k.registry.get(req.actor_id);
    if (!agent) { audit('DENY', { metadata: { reason: 'unknown agent' } }); throw new AuthorizationDeniedError(`Unknown agent '${req.actor_id}'.`); }

    // 3. Resolve tenant: derived from the authenticated context, never from model arguments.
    if (args.organization_id && args.organization_id !== auth.organization_id) {
      audit('DENY_CROSS_TENANT', { resource_type: 'tenant', resource_id: args.organization_id });
      emit('DENY_CROSS_TENANT', `attempted ${args.organization_id}`);
      throw new TenantIsolationError('Cross-tenant access attempt denied.');
    }

    // 4-7. Capability, risk classification, business policy
    const decision = k.policy.evaluate({ agent, action: req.tool, args, isFounder: false });
    if (!decision.allowed) {
      audit('DENY', { metadata: { reason: decision.reason, risk: decision.risk_level } }); emit('DENY', decision.reason);
      throw new AuthorizationDeniedError(decision.reason);
    }

    // Idempotency replay: a repeated side effect returns the stored result.
    if (req.idempotency_key) {
      const prior = k.store.col('idempotency_keys').find((r) => r.key === req.idempotency_key);
      if (prior) { emit('REPLAY', 'idempotent replay'); return prior.response; }
    }

    // 8. Human approval gate, bound to action + resource + payload hash + expiry
    const resourceRef = String(args.resource_ref || args.invoice_id || args.release_id || req.tool);
    if (decision.requires_approval) {
      if (!req.approval_id) {
        const approvalId = k.approvals.request({
          organization_id: auth.organization_id, action_type: req.tool, resource_ref: resourceRef, requested_by: req.actor_id,
          payload: args, risk: decision.risk_level, reason: decision.reason, context: req.context || null,
        });
        audit('REQUIRES_APPROVAL', { resource_type: 'approval', resource_id: approvalId, metadata: { reason: decision.reason } });
        emit('REQUIRES_APPROVAL', decision.reason);
        throw new ApprovalRequiredError(decision.reason, approvalId);
      }
      const v = k.approvals.validateAndConsume({ id: req.approval_id, action_type: req.tool, resource_ref: resourceRef, payload: args });
      if (!v.ok) {
        audit('DENY_APPROVAL', { resource_type: 'approval', resource_id: req.approval_id, metadata: { reason: v.reason } });
        emit('DENY', `approval invalid: ${v.reason}`);
        throw new AuthorizationDeniedError(`Invalid, expired, or payload-mismatched approval (${v.reason}).`);
      }
    }

    // 6. Budget: reserve before execution; agents cannot raise their own limits.
    k.budget.checkAndReserve({ scopeType: 'agent', scopeId: agent.id, amount: COST_BY_RISK[decision.risk_level] || 0.01, limit: agent.budget.max_daily_cost_usd });

    // 9. Execute the typed tool
    let result;
    try {
      result = await this.handlers.get(req.tool)(auth, args, { agent_id: agent.id, workflow_id: req.workflow_id, depth: req.context?.depth || 0, run_id: req.context?.run_id });
    } catch (e) {
      audit(e instanceof TenantIsolationError ? 'DENY_CROSS_TENANT' : 'ERROR', { metadata: { error: e.message } });
      emit('ERROR', e.message);
      throw e;
    }

    if (req.idempotency_key) k.store.insert('idempotency_keys', { key: req.idempotency_key, scope: req.tool, response: result, created_at: now() });

    // 10. Record execution + audit event
    k.store.insert('tool_executions', {
      id: uuid(), organization_id: auth.organization_id, agent_id: agent.id, workflow_id: req.workflow_id || null, tool_name: req.tool,
      idempotency_key: req.idempotency_key || null, risk_level: decision.risk_level, decision: 'ALLOW',
      arguments_hash: sha256(canonical(args)), created_at: now(),
    });
    audit('ALLOW', { metadata: { risk: decision.risk_level, approval_id: req.approval_id || null } });
    emit('ALLOW', decision.risk_level);
    return result;
  }
}

module.exports = { ToolGateway, COST_BY_RISK };
