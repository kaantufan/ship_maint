import { Request, Response, NextFunction } from 'express';
import { ErrorCode } from '../utils/errors';

/**
 * Middleware that intercepts res.json() and transforms legacy string error
 * responses (with or without a `success: false` field) into the canonical
 * `{ error: { code, message } }` contract. A string `error` field in a 2xx
 * response is left untouched because it is not an HTTP error response.
 *
 * This avoids touching 400+ individual error sites across routes/middleware.
 * New code should use buildErrorResponse() directly.
 */
export function normalizeErrorResponse(req: Request, res: Response, next: NextFunction): void {
    const originalJson = res.json.bind(res);

    res.json = function (body: any) {
        if (body && typeof body.error === 'string' && (body.success === false || res.statusCode >= 400)) {
            const statusCode = res.statusCode;
            body.error = {
                code: inferErrorCode(statusCode, body.error, body.code),
                message: body.error,
            };
            // Remove the legacy top-level 'code' field if it was present
            delete body.code;
        }
        return originalJson(body);
    } as any;

    next();
}

/**
 * Infer a machine-readable error code from HTTP status and message context.
 * If a legacy `code` field was already set (e.g. ACCOUNT_LOCKED), preserve it.
 */
function inferErrorCode(status: number, message: string, existingCode?: string): string {
    if (existingCode) return existingCode;

    const msgLower = message.toLowerCase();

    // Status-based mapping
    switch (status) {
        case 400:
            if (msgLower.includes('validation') || msgLower.includes('invalid input'))
                return ErrorCode.VALIDATION_ERROR;
            if (msgLower.includes('already exists') || msgLower.includes('already in use') || msgLower.includes('already taken') || msgLower.includes('already registered'))
                return ErrorCode.ALREADY_EXISTS;
            if (msgLower.includes('database'))
                return ErrorCode.DATABASE_ERROR;
            return ErrorCode.VALIDATION_ERROR;

        case 401:
            if (msgLower.includes('expired'))
                return ErrorCode.TOKEN_EXPIRED;
            if (msgLower.includes('invalid token') || msgLower.includes('no token'))
                return ErrorCode.INVALID_TOKEN;
            if (msgLower.includes('credentials') || msgLower.includes('password'))
                return ErrorCode.INVALID_CREDENTIALS;
            return ErrorCode.UNAUTHORIZED;

        case 403:
            if (msgLower.includes('feature'))
                return ErrorCode.FEATURE_NOT_AVAILABLE;
            if (msgLower.includes('plan') || msgLower.includes('limit'))
                return ErrorCode.PLAN_LIMIT_REACHED;
            return ErrorCode.FORBIDDEN;

        case 404:
            return ErrorCode.NOT_FOUND;

        case 409:
            if (msgLower.includes('version') || msgLower.includes('modified'))
                return ErrorCode.OPTIMISTIC_LOCK;
            return ErrorCode.CONFLICT;

        case 422:
            return ErrorCode.BUSINESS_RULE;

        case 429:
            if (msgLower.includes('locked'))
                return ErrorCode.ACCOUNT_LOCKED;
            return ErrorCode.RATE_LIMITED;

        case 500:
            return ErrorCode.INTERNAL_ERROR;

        case 503:
            return ErrorCode.SERVICE_UNAVAILABLE;

        default:
            return ErrorCode.INTERNAL_ERROR;
    }
}
