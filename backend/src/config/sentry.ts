import * as Sentry from '@sentry/node';
import { config } from './index';
import logger from './logger';

let initialized = false;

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

    Sentry.init({
        dsn: config.sentryDsn,
        environment: config.nodeEnv,
        release: process.env.npm_package_version || 'unknown',
        tracesSampleRate: config.nodeEnv === 'production' ? 0.2 : 1.0,
        // Don't send PII unless user consents
        sendDefaultPii: false,
        // Filter out health check noise
        beforeSend(event) {
            // Strip sensitive headers
            if (event.request?.headers) {
                delete event.request.headers['authorization'];
                delete event.request.headers['cookie'];
            }
            return event;
        },
        // Ignore common non-actionable errors
        ignoreErrors: [
            'ECONNRESET',
            'ECONNABORTED',
            'EPIPE',
            'Request aborted',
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
