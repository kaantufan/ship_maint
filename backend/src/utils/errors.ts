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

/**
 * Prisma known-request codes caused by the caller's input: value too long, unique, foreign key, invalid or
 * missing value, relation rules, input and range errors, malformed id, record not found. errorHandler answers
 * these with 400 and errorTracker files them as client errors. P2011 (null constraint) is NOT here: the client
 * checks required fields itself, so the database refusing a null usually means schema drift, a server fault.
 */
export const INPUT_CAUSED_PRISMA_CODES: ReadonlySet<string> = new Set(['P2000', 'P2002', 'P2003', 'P2006', 'P2012', 'P2014', 'P2015', 'P2017', 'P2018', 'P2019', 'P2020', 'P2023', 'P2025', 'P2033']);

// ── HttpError class hierarchy ─────────────────────────────────────────
// Service/business code throws these; the global errorHandler maps them
// to the right status code WITHOUT logging to Sentry. Use plain `Error`
// only for genuinely unexpected failures (those still go to Sentry as 500).

export class HttpError extends Error {
    public readonly statusCode: number;
    public readonly code: ErrorCodeType | string;
    public readonly details?: unknown;

    constructor(
        statusCode: number,
        code: ErrorCodeType | string,
        message: string,
        details?: unknown
    ) {
        super(message);
        this.name = 'HttpError';
        this.statusCode = statusCode;
        this.code = code;
        this.details = details;
        // Preserve prototype chain for `instanceof` checks across ts-node / esbuild
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

export class BadRequestError extends HttpError {
    constructor(message = 'Bad request', code: ErrorCodeType | string = ErrorCode.VALIDATION_ERROR, details?: unknown) {
        super(400, code, message, details);
        this.name = 'BadRequestError';
    }
}

export class UnauthorizedError extends HttpError {
    constructor(message = 'Unauthorized', code: ErrorCodeType | string = ErrorCode.UNAUTHORIZED) {
        super(401, code, message);
        this.name = 'UnauthorizedError';
    }
}

export class ForbiddenError extends HttpError {
    constructor(message = 'Forbidden', code: ErrorCodeType | string = ErrorCode.FORBIDDEN) {
        super(403, code, message);
        this.name = 'ForbiddenError';
    }
}

export class NotFoundError extends HttpError {
    constructor(message = 'Not found', code: ErrorCodeType | string = ErrorCode.NOT_FOUND) {
        super(404, code, message);
        this.name = 'NotFoundError';
    }
}

export class ConflictError extends HttpError {
    constructor(message = 'Conflict', code: ErrorCodeType | string = ErrorCode.CONFLICT) {
        super(409, code, message);
        this.name = 'ConflictError';
    }
}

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

// ── Express Response Helpers ─────────────────────────────────────────

import { Response } from 'express';

/**
 * Send a standardized error response.
 */
export function errorResponse(
    res: Response,
    status: number,
    message: string,
    code?: ErrorCodeType | string
): Response {
    return res.status(status).json(
        buildErrorResponse(code || inferErrorCode(status), message)
    );
}

/**
 * Send a standardized success response.
 */
export function successResponse(res: Response, data?: unknown): Response {
    return res.status(200).json({ success: true, data });
}

function inferErrorCode(status: number): ErrorCodeType {
    switch (status) {
        case 400: return ErrorCode.VALIDATION_ERROR;
        case 401: return ErrorCode.UNAUTHORIZED;
        case 403: return ErrorCode.FORBIDDEN;
        case 404: return ErrorCode.NOT_FOUND;
        case 409: return ErrorCode.CONFLICT;
        case 429: return ErrorCode.RATE_LIMITED;
        default:  return ErrorCode.INTERNAL_ERROR;
    }
}
