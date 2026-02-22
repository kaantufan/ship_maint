/**
 * Unified Error Codes & Response Helpers
 *
 * All API errors follow this contract:
 * {
 *   success: false,
 *   error: { code: string, message: string }
 * }
 */

// ── Machine-readable error codes ──────────────────────────────────────

export const ErrorCode = {
    // Client errors
    VALIDATION_ERROR: 'VALIDATION_ERROR',
    NOT_FOUND: 'NOT_FOUND',
    ALREADY_EXISTS: 'ALREADY_EXISTS',
    CONFLICT: 'CONFLICT',

    // Auth errors
    UNAUTHORIZED: 'UNAUTHORIZED',
    FORBIDDEN: 'FORBIDDEN',
    TOKEN_EXPIRED: 'TOKEN_EXPIRED',
    INVALID_TOKEN: 'INVALID_TOKEN',
    ACCOUNT_LOCKED: 'ACCOUNT_LOCKED',
    INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',

    // Business logic errors
    BUSINESS_RULE: 'BUSINESS_RULE',
    INVALID_STATUS_TRANSITION: 'INVALID_STATUS_TRANSITION',
    OPTIMISTIC_LOCK: 'OPTIMISTIC_LOCK',
    PLAN_LIMIT_REACHED: 'PLAN_LIMIT_REACHED',
    FEATURE_NOT_AVAILABLE: 'FEATURE_NOT_AVAILABLE',
    INSUFFICIENT_STOCK: 'INSUFFICIENT_STOCK',

    // Server errors
    INTERNAL_ERROR: 'INTERNAL_ERROR',
    DATABASE_ERROR: 'DATABASE_ERROR',
    SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',

    // Rate limiting
    RATE_LIMITED: 'RATE_LIMITED',
} as const;

export type ErrorCodeType = (typeof ErrorCode)[keyof typeof ErrorCode];

// ── Response builder ──────────────────────────────────────────────────

export interface ApiError {
    code: ErrorCodeType | string;
    message: string;
}

export interface ErrorResponse {
    success: false;
    error: ApiError;
    details?: unknown;
}

/**
 * Build a unified error response body.
 */
export function buildErrorResponse(
    code: ErrorCodeType | string,
    message: string,
    details?: unknown
): ErrorResponse {
    const response: ErrorResponse = {
        success: false,
        error: { code, message },
    };
    if (details !== undefined) {
        response.details = details;
    }
    return response;
}
