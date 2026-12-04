'use strict';

class AcosError extends Error {
  constructor(message, code) { super(message); this.code = code || 'ACOS_ERROR'; }
}
class AuthorizationDeniedError extends AcosError { constructor(m) { super(m, 'AUTHORIZATION_DENIED'); } }
class TenantIsolationError extends AcosError { constructor(m) { super(m, 'TENANT_ISOLATION'); } }
class BudgetExceededError extends AcosError { constructor(m) { super(m, 'BUDGET_EXCEEDED'); } }
class NoPermittedModelAvailable extends AcosError { constructor(m) { super(m, 'NO_MODEL'); } }
class ApprovalRequiredError extends AcosError {
  constructor(m, approvalId) { super(m, 'REQUIRES_APPROVAL'); this.approvalId = approvalId; }
}

module.exports = {
  AcosError, AuthorizationDeniedError, TenantIsolationError, BudgetExceededError,
  NoPermittedModelAvailable, ApprovalRequiredError,
};
