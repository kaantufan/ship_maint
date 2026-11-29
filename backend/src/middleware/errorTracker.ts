import { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/database';
import logger from '../config/logger';
import { INPUT_CAUSED_PRISMA_CODES } from '../utils/errors';
import { sanitizeErrorText } from '../utils/errorTextRedaction';

/**
 * Error tracking middleware — logs API errors to ErrorTrackingLog.
 * ALL sessions are tracked including god sessions for full audit trail.
 * Must be placed BEFORE the final errorHandler in the middleware chain.
 */
export const errorTracker = async (
    err: Error,
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> => {
    const statusCode = trackedStatus(err, res);
    // A malformed or oversized body is rejected before the rate limiter and before authentication, so an
    // anonymous client error would let anyone add rows without limit. No reader needs them: the operator
    // view shows server and browser rows only. errorHandler still logs each one.
    if (statusCode < 500 && !req.user?.id && !req.isGodSession) {
        next(err);
        return;
    }

    try {
        await prisma.errorTrackingLog.create({
            data: {
                type: categorizeError(statusCode),
                severity: getSeverity(statusCode),
                // Redacted before storage: the URL carries reset or invite tokens, and messages can echo the body.
                message: sanitizeErrorText(err.message, 2000) ?? '',
                stackTrace: process.env.NODE_ENV !== 'production' ? sanitizeErrorText(err.stack, 5000) ?? undefined : undefined,
                endpoint: sanitizeErrorText(req.originalUrl, 2000) ?? undefined,
                method: req.method,
                statusCode,
                userId: (req as any).user?.id || null,
                companyId: (req as any).tenantId || (req as any).user?.companyId || null,
                ipAddress: req.ip || undefined,
                userAgent: sanitizeErrorText(req.headers['user-agent'], 500) ?? undefined,
                metadata: {
                    errorCode: (err as any).code,
                    requestId: (req as any).requestId,
                    isGodSession: req.isGodSession || false,
                    godAdminId: req.godAdminId || undefined,
                    // Lets the operator error view tell which deploy produced the error.
                    release: process.env.NERYTH_RELEASE_SHA || undefined
                }
            }
        });
    } catch (trackingError) {
        // Never let error tracking break the response flow
        logger.error('Error tracking failed', { trackingError });
    }

    next(err);
};

/**
 * The status the response will get. The tracker runs before errorHandler sets it, so
 * res.statusCode is usually still 200: use the error's own status first, then the
 * client-caused classes errorHandler answers with 4xx. Otherwise a malformed JSON body
 * from anyone would be stored as SERVER_ERROR and fill the operator's server view.
 */
export function trackedStatus(err: unknown, res: Pick<Response, 'statusCode'>): number {
    const e = (err ?? {}) as { status?: unknown; statusCode?: unknown; name?: unknown; message?: unknown; code?: unknown };
    const own = typeof e.status === 'number' ? e.status : e.statusCode;
    if (typeof own === 'number' && own >= 400 && own < 600) return own;
    if (res.statusCode >= 400) return res.statusCode;
    const message = typeof e.message === 'string' ? e.message : '';
    if (err instanceof SyntaxError) return 400; // body parser
    if (message.includes('not allowed by CORS') || message.startsWith('Origin not allowed')) return 403;
    if (e.code === 'ENOENT' || /ENOENT/.test(message)) return 404;
    if (e.name === 'ValidationError') return 400;
    // Same split as errorHandler: a missing table or column, a pool timeout or a deadlock is a server fault.
    if (e.name === 'PrismaClientKnownRequestError' && INPUT_CAUSED_PRISMA_CODES.has(String(e.code))) return 400;
    return 500;
}

function categorizeError(statusCode: number): string {
    if (statusCode === 401) return 'AUTH_FAILED';
    if (statusCode === 403) return 'PERMISSION_DENIED';
    if (statusCode === 404) return 'NOT_FOUND';
    if (statusCode === 409) return 'CONFLICT';
    if (statusCode === 429) return 'RATE_LIMITED';
    if (statusCode >= 500) return 'SERVER_ERROR';
    return 'CLIENT_ERROR';
}

function getSeverity(statusCode: number): string {
    if (statusCode >= 500) return 'error';
    if (statusCode === 429) return 'warning';
    if (statusCode === 401 || statusCode === 403) return 'warning';
    return 'info';
}

/**
 * Helper to manually log specific error events (e.g., failed login attempts).
 * Use this in route handlers where you want explicit error tracking.
 */
export async function trackError(params: {
    type: string;
    severity?: string;
    message: string;
    endpoint?: string;
    method?: string;
    statusCode?: number;
    userId?: string | null;
    companyId?: string | null;
    ipAddress?: string;
    userAgent?: string;
    metadata?: Record<string, any>;
}): Promise<void> {
    try {
        await prisma.errorTrackingLog.create({
            data: {
                type: params.type,
                severity: params.severity || 'info',
                message: params.message,
                endpoint: params.endpoint,
                method: params.method,
                statusCode: params.statusCode,
                userId: params.userId || undefined,
                companyId: params.companyId || undefined,
                ipAddress: params.ipAddress,
                userAgent: params.userAgent,
                metadata: params.metadata
            }
        });
    } catch (error) {
        logger.error('Manual error tracking failed', { error });
    }
}
