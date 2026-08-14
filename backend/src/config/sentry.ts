import * as Sentry from '@sentry/node';
import { config } from './index';
import logger from './logger';
import { HttpError } from '../utils/errors';

let initialized = false;
const EXACT_RELEASE_SHA_PATTERN = /^[0-9a-f]{40}$/;

export function resolveSentryReleaseSha(
    value: string | undefined = process.env.NERYTH_RELEASE_SHA,
): string {
    if (!value || !EXACT_RELEASE_SHA_PATTERN.test(value)) {
        throw new Error(
            'NERYTH_RELEASE_SHA must be the exact lowercase 40-character commit SHA when Sentry is enabled.',
        );
    }
    return value;
}

/**
 * Initialize Sentry error tracking.
 * Must be called BEFORE any other imports that might throw.
 * Safe to call multiple times — only initializes once.
 */
export function initSentry(): void {
    if (initialized) return;
    if (!config.sentryDsn) {
        logger.info('Sentry DSN not configured — error tracking disabled');
        return;
    }

    const release = resolveSentryReleaseSha();

    Sentry.init({
        dsn: config.sentryDsn,
        environment: config.nodeEnv,
        release,
        tracesSampleRate: config.nodeEnv === 'production' ? 0.2 : 1.0,
        // Don't send PII unless user consents
        sendDefaultPii: false,
        // Filter out non-actionable noise
        beforeSend(event, hint) {
            // ── Drop client-caused 4xx situations entirely ──
            // Our `errorHandler.ts` already maps these to proper status codes
            // and Sentry shouldn't see them. We add a defensive filter here in
            // case @sentry/node's auto-instrumentation captures them earlier
            // in the express middleware chain (before errorHandler runs).
            const original = hint?.originalException as any;

            // 1. HttpError instances (NotFoundError, ForbiddenError, ...)
            if (original instanceof HttpError) {
                if (original.statusCode < 500) return null;
            }

            // 2. Body parser SyntaxError on JSON
            if (original instanceof SyntaxError) {
                if (
                    original.message.includes('JSON') ||
                    original.message.includes('Unexpected token') ||
                    (original as any).type === 'entity.parse.failed'
                ) {
                    return null;
                }
            }

            // 3. Filesystem ENOENT — bot scans
            if (original && (original.code === 'ENOENT' || /ENOENT/.test(original.message || ''))) {
                return null;
            }

            // 4. Strip sensitive headers (defense-in-depth — sendDefaultPii is already false)
            if (event.request?.headers) {
                delete event.request.headers['authorization'];
                delete event.request.headers['cookie'];
            }
            return event;
        },
        // Defensive string-match list for issues that bypass beforeSend
        // (e.g. CORS errors thrown synchronously inside cors middleware
        //  before the request gets a tagged HttpError type).
        ignoreErrors: [
            'ECONNRESET',
            'ECONNABORTED',
            'EPIPE',
            'Request aborted',
            'Origin not allowed',          // CORS — null origin
            'Origin not allowed by CORS',  // CORS — disallowed origin
            'Work order not found',        // legacy plain-Error throws (pre-fix paths)
            'Comment not found',
            'ENOENT: no such file or directory',
            'Expected property name',      // body parser JSON SyntaxError
            'Unexpected token',
            'entity.parse.failed',
        ],
    });

    initialized = true;
    logger.info('Sentry initialized', { environment: config.nodeEnv });
}

/**
 * Create Sentry request handler middleware for Express.
 * Returns a middleware function or a no-op if Sentry is not initialized.
 */
export function sentryRequestHandler() {
    if (!initialized) return (_req: any, _res: any, next: any) => next();
    return Sentry.expressIntegration().setupOnce ? 
        (_req: any, _res: any, next: any) => next() :
        (_req: any, _res: any, next: any) => next();
}

/**
 * Capture an exception in Sentry with optional context.
 * Safe to call even if Sentry is not initialized.
 */
export function captureException(error: Error | unknown, context?: Record<string, any>): void {
    if (!initialized) return;

    if (context) {
        Sentry.withScope((scope) => {
            Object.entries(context).forEach(([key, value]) => {
                scope.setExtra(key, value);
            });
            if (context.userId) scope.setUser({ id: context.userId });
            if (context.tenantId) scope.setTag('tenantId', context.tenantId);
            Sentry.captureException(error);
        });
    } else {
        Sentry.captureException(error);
    }
}

/**
 * Set user context for the current scope.
 */
export function setUserContext(userId: string, companyId?: string): void {
    if (!initialized) return;
    Sentry.setUser({ id: userId });
    if (companyId) Sentry.setTag('tenantId', companyId);
}

/**
 * Flush pending events before shutdown.
 */
export async function flushSentry(timeout = 2000): Promise<void> {
    if (!initialized) return;
    await Sentry.close(timeout);
}

export { Sentry };
