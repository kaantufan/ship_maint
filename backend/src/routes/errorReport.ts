/**
 * POST /api/error-report — unauthenticated frontend error reporting.
 *
 * The endpoint must stay reachable during auth failures (it is CSRF-exempt
 * and unauthenticated), so it is hardened against storage abuse instead:
 *  - a small per-route body limit (the global JSON parser accepts far larger
 *    bodies, so the declared and parsed sizes are both checked before any
 *    work is done),
 *  - a per-IP limit plus a global (all-IP) limit,
 *  - bounded, shallow `metadata` (oversized or deep metadata is dropped),
 *  - message, stack, URL, user agent and metadata strings pass the same
 *    redaction as server error rows (tokens, JWTs, secrets, e-mail addresses),
 *  - rows expire via the error-tracking retention job.
 */
import { NextFunction, Request, Response, Router } from 'express';
import rateLimit from 'express-rate-limit';
import { createRateLimitStore } from '../middleware/redisRateLimitStore';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import logger from '../config/logger';
import { sanitizeErrorText } from '../utils/errorTextRedaction';

export const ERROR_REPORT_MAX_BODY_BYTES = 16 * 1024;
export const ERROR_REPORT_MAX_METADATA_BYTES = 4 * 1024;
export const ERROR_REPORT_MAX_METADATA_DEPTH = 3;
export const ERROR_REPORT_PER_IP_LIMIT = 30;
export const ERROR_REPORT_GLOBAL_LIMIT = 600;
const ERROR_REPORT_WINDOW_MS = 15 * 60 * 1000;

const SEVERITIES = ['info', 'warning', 'error', 'critical'];
// Client-chosen types live in their own FRONTEND_ namespace so a report can never
// claim a server type (SERVER_ERROR, LOGIN_FAILED, ...) in the error views.
const CLIENT_TYPE = /^FRONTEND_[A-Z0-9_]{1,41}$/;

function errorEnvelope(code: string, message: string) {
    return { success: false, error: { code, message } };
}

function parsedBodyBytes(body: unknown): number {
    if (body === undefined || body === null) return 0;
    try {
        return Buffer.byteLength(JSON.stringify(body), 'utf8');
    } catch {
        return Number.POSITIVE_INFINITY;
    }
}

/**
 * Reject oversized reports before any processing. The global express.json
 * parser has already run, so both the declared Content-Length and the
 * re-serialized parsed body are checked (chunked bodies have no header).
 */
export function enforceErrorReportBodyLimit(req: Request, res: Response, next: NextFunction): void {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > ERROR_REPORT_MAX_BODY_BYTES) {
        res.status(413).json(errorEnvelope('PAYLOAD_TOO_LARGE', 'Error report is too large'));
        return;
    }
    if (parsedBodyBytes(req.body) > ERROR_REPORT_MAX_BODY_BYTES) {
        res.status(413).json(errorEnvelope('PAYLOAD_TOO_LARGE', 'Error report is too large'));
        return;
    }
    next();
}

function depthWithin(value: unknown, maxDepth: number, depth = 1): boolean {
    if (value === null || typeof value !== 'object') return true;
    if (depth > maxDepth) return false;
    const children = Array.isArray(value) ? value : Object.values(value as Record<string, unknown>);
    return children.every((child) => depthWithin(child, maxDepth, depth + 1));
}

function redactStrings(value: unknown): unknown {
    // Each string is bounded by the whole metadata budget; anything larger is dropped below anyway.
    if (typeof value === 'string') return sanitizeErrorText(value, ERROR_REPORT_MAX_METADATA_BYTES) ?? '';
    if (Array.isArray(value)) return value.map(redactStrings);
    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, redactStrings(v)]),
        );
    }
    return value;
}

/**
 * Accept metadata only as a plain object of at most ERROR_REPORT_MAX_METADATA_DEPTH
 * nesting levels and ERROR_REPORT_MAX_METADATA_BYTES serialized. Anything else
 * is dropped rather than truncated, so no partial JSON is stored.
 */
export function boundErrorReportMetadata(metadata: unknown): Prisma.InputJsonObject | null {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
    if (!depthWithin(metadata, ERROR_REPORT_MAX_METADATA_DEPTH)) return null;
    let serialized: string;
    try {
        serialized = JSON.stringify(redactStrings(metadata));
    } catch {
        return null;
    }
    if (Buffer.byteLength(serialized, 'utf8') > ERROR_REPORT_MAX_METADATA_BYTES) return null;
    return JSON.parse(serialized) as Prisma.InputJsonObject;
}

export async function handleErrorReport(req: Request, res: Response): Promise<void> {
    try {
        const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
        const { type, severity, message, stackTrace, endpoint, metadata } = body;
        if (!message || typeof message !== 'string') {
            res.status(400).json(errorEnvelope('VALIDATION_ERROR', 'message is required'));
            return;
        }
        const boundedMetadata = boundErrorReportMetadata(metadata);
        await prisma.errorTrackingLog.create({
            data: {
                type: typeof type === 'string' && CLIENT_TYPE.test(type) ? type : 'FRONTEND_ERROR',
                severity: typeof severity === 'string' && SEVERITIES.includes(severity) ? severity : 'error',
                message: sanitizeErrorText(message, 2000) ?? '',
                stackTrace: stackTrace ? sanitizeErrorText(String(stackTrace), 5000) : null,
                endpoint: endpoint ? sanitizeErrorText(String(endpoint), 255) : null,
                ipAddress: req.ip || null,
                userAgent: sanitizeErrorText(req.headers['user-agent'], 500),
                metadata: boundedMetadata ?? Prisma.DbNull,
            }});
        res.json({ success: true });
    } catch (error) {
        logger.error('Failed to log frontend error', { error });
        res.status(500).json(errorEnvelope('ERROR_REPORT_FAILED', 'Could not record error report'));
    }
}

export interface ErrorReportRouterOptions {
    windowMs?: number;
    perIpLimit?: number;
    globalLimit?: number;
}

export function createErrorReportRouter(options: ErrorReportRouterOptions = {}): Router {
    const windowMs = options.windowMs ?? ERROR_REPORT_WINDOW_MS;

    const perIpLimiter = rateLimit({
        windowMs,
        max: options.perIpLimit ?? ERROR_REPORT_PER_IP_LIMIT,
        store: createRateLimitStore('error-report-ip'),
        standardHeaders: true,
        legacyHeaders: false,
        message: errorEnvelope('RATE_LIMIT_EXCEEDED', 'Too many error reports. Please try again later.'),
    });

    // A single shared bucket caps total write volume even when reports are
    // spread across many source IPs. The per-IP limiter runs first, so one
    // client cannot drain this budget beyond its own per-IP allowance.
    const globalLimiter = rateLimit({
        windowMs,
        max: options.globalLimit ?? ERROR_REPORT_GLOBAL_LIMIT,
        standardHeaders: false,
        legacyHeaders: false,
        keyGenerator: () => 'error-report:global',
        store: createRateLimitStore('error-report-global'),
        message: errorEnvelope('RATE_LIMIT_EXCEEDED', 'Error reporting is temporarily throttled.'),
    });

    const router = Router();
    router.post('/', perIpLimiter, globalLimiter, enforceErrorReportBodyLimit, handleErrorReport);
    return router;
}

export default createErrorReportRouter();
