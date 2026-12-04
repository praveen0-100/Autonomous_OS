class ACOSError(Exception):
    """Base exception for ACOS."""


class AuthenticationError(ACOSError):
    """Raised when identity verification fails."""


class AuthorizationDeniedError(ACOSError):
    """Raised when PolicyEngine or ToolGateway denies an action."""


class TenantIsolationError(ACOSError):
    """Raised on cross-tenant access attempt."""


class ApprovalRequiredError(ACOSError):
    """Raised when an action requires human/founder approval before execution."""
    def __init__(self, message: str, approval_id: str):
        super().__init__(message)
        self.approval_id = approval_id


class BudgetExceededError(ACOSError):
    """Raised when a task, agent, or company budget limit is exceeded."""


class IdempotencyConflictError(ACOSError):
    """Raised when a duplicate side-effect operation is attempted."""


class NoPermittedModelAvailable(ACOSError):
    """Raised when no model satisfies quality, privacy, and budget constraints."""
