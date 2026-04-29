// B-16: Frontend Sentry bootstrap (activated when VITE_SENTRY_DSN set).
// Requires: npm install @sentry/react @sentry/browser
import * as Sentry from '@sentry/react';

export function initSentry(): void {
    const dsn = (import.meta as any).env?.VITE_SENTRY_DSN;
    if (!dsn) {
        if ((import.meta as any).env?.PROD) {
            console.warn(
                '[PROD WARNING] VITE_SENTRY_DSN not set — frontend errors not reported to Sentry.'
            );
        }
        return;
    }

    Sentry.init({
        dsn,
        environment: (import.meta as any).env?.MODE || 'production',
        integrations: [
            Sentry.browserTracingIntegration(),
            Sentry.replayIntegration({ maskAllText: true, blockAllMedia: true }),
        ],
        // Performance monitoring sampling
        tracesSampleRate: 0.2,
        // Session replay sampling
        replaysSessionSampleRate: 0.1,
        replaysOnErrorSampleRate: 1.0,
        // Filter sensitive data
        beforeSend(event) {
            // Strip Authorization headers
            if (event.request?.headers) {
                delete (event.request.headers as any)['Authorization'];
                delete (event.request.headers as any)['authorization'];
                delete (event.request.headers as any)['Cookie'];
                delete (event.request.headers as any)['cookie'];
            }
            return event;
        },
        // Ignore common noise
        ignoreErrors: [
            'ResizeObserver loop limit exceeded',
            'Non-Error promise rejection captured',
            'Network request failed',
        ],
    });
}

export function captureFrontendError(error: Error, context?: Record<string, any>): void {
    if ((import.meta as any).env?.VITE_SENTRY_DSN) {
        Sentry.captureException(error, { extra: context });
    } else {
        console.error('[ErrorTracking]', error.message, context);
    }
}
