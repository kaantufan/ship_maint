import { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/database';
import logger from '../config/logger';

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

    try {
        await prisma.errorTrackingLog.create({
            data: {
                type: categorizeError(statusCode),
                severity: getSeverity(statusCode),
                message: err.message,
                stackTrace: process.env.NODE_ENV !== 'production' ? err.stack : undefined,
                endpoint: req.originalUrl,
                method: req.method,
                statusCode,
                userId: (req as any).user?.id || null,
                companyId: (req as any).tenantId || (req as any).user?.companyId || null,
                ipAddress: req.ip || undefined,
                userAgent: req.headers['user-agent'] || undefined,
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
 * Value too long, unique, foreign key, invalid or missing value, relation rules, input and range errors,
 * malformed id, record not found. P2011 (null constraint) is NOT here: the client checks required fields
 * itself, so the database refusing a null usually means schema drift, which the operator must see.
 */
const INPUT_CAUSED_PRISMA_CODES = new Set(['P2000', 'P2002', 'P2003', 'P2006', 'P2012', 'P2014', 'P2015', 'P2017', 'P2018', 'P2019', 'P2020', 'P2023', 'P2025', 'P2033']);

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
    // errorHandler answers every Prisma known error with 400, but only these are caused by the caller's input.
    // A missing table or column, a pool timeout or a deadlock is a server fault the operator must see.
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
