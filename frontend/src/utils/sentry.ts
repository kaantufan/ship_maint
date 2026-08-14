// B-16: Frontend Sentry bootstrap (activated when VITE_SENTRY_DSN set).
// Requires: npm install @sentry/react @sentry/browser

export interface FrontendTelemetryEnvironment {
    VITE_SENTRY_DSN?: string;
    VITE_NERYTH_RELEASE_SHA?: string;
    PROD?: boolean;
    MODE?: string;
}

const EXACT_RELEASE_SHA_PATTERN = /^[0-9a-f]{40}$/;

export function resolveFrontendSentryRelease(
    value: string | undefined,
): string {
    if (!value || !EXACT_RELEASE_SHA_PATTERN.test(value)) {
        throw new Error(
            'VITE_NERYTH_RELEASE_SHA must be the exact lowercase 40-character commit SHA when Sentry is enabled.',
        );
    }
    return value;
}

function runtimeEnvironment(): FrontendTelemetryEnvironment {
    return (import.meta as any).env || {};
}

export async function initSentry(
    runtime: FrontendTelemetryEnvironment = runtimeEnvironment()
): Promise<void> {
    const dsn = runtime.VITE_SENTRY_DSN;
    if (!dsn) {
        if (runtime.PROD) {
            console.warn(
                '[PROD WARNING] VITE_SENTRY_DSN not set — frontend errors not reported to Sentry.'
            );
        }
        return;
    }

    const release = resolveFrontendSentryRelease(runtime.VITE_NERYTH_RELEASE_SHA);

    // Keep monitoring out of the application shell. main.tsx intentionally starts this
    // import after scheduling React's first render so telemetry can never block the UI.
    const Sentry = await import('@sentry/react');

    Sentry.init({
        dsn,
        release,
        environment: runtime.MODE || 'production',
        integrations: [
            Sentry.browserTracingIntegration(),
            // The production CSP intentionally disallows blob-backed workers. Keep
            // replay functional with its safe main-thread fallback instead of
            // emitting a blocked compression-worker error in the browser console.
            Sentry.replayIntegration({
                maskAllText: true,
                blockAllMedia: true,
                useCompression: false,
            }),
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

export async function captureFrontendError(
    error: Error,
    context?: Record<string, any>,
    runtime: FrontendTelemetryEnvironment = runtimeEnvironment()
): Promise<void> {
    if (runtime.VITE_SENTRY_DSN) {
        const Sentry = await import('@sentry/react');
        Sentry.captureException(error, { extra: context });
    } else {
        console.error('[ErrorTracking]', error.message, context);
    }
}
