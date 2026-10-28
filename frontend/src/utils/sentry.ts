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

// ── URL / token scrubbing ─────────────────────────────────────────────────
// Email-verification, password-reset and invitation tokens (and signed
// storage URLs) travel in query strings. Sentry records URLs in the event
// request, breadcrumbs (navigation / fetch / xhr), transaction and span
// names, and session replays, so every one of those paths is scrubbed.

const SENSITIVE_PARAM_NAME =
    '(?:(?:access|refresh|id|reset|verification|verify|invite|invitation|auth|session)_?)?token'
    + '|code|otp|password|passwd|secret|signature|sig|state|key|api_?key|session_state'
    + '|x-amz-(?:signature|credential|security-token)';

const SENSITIVE_PARAM_IN_STRING = new RegExp(
    `([?&#;])(${SENSITIVE_PARAM_NAME})=([^&#\\s"'<>]*)`,
    'gi',
);
const SENSITIVE_PARAM_EXACT = new RegExp(`^(?:${SENSITIVE_PARAM_NAME})$`, 'i');

export const SCRUBBED_VALUE = '[Filtered]';

/** Replace the value of every token-like query/fragment parameter in a string. */
export function scrubSensitiveUrl(value: string): string {
    if (!value || (value.indexOf('=') === -1)) return value;
    return value.replace(SENSITIVE_PARAM_IN_STRING, (_m, sep: string, name: string) => `${sep}${name}=${SCRUBBED_VALUE}`);
}

/** Deeply scrub string values of a small JSON-like structure (bounded depth). */
export function scrubDeep<T>(value: T, depth = 0): T {
    if (typeof value === 'string') return scrubSensitiveUrl(value) as unknown as T;
    if (depth > 6 || value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i += 1) value[i] = scrubDeep(value[i], depth + 1);
        return value;
    }
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) record[key] = scrubDeep(record[key], depth + 1);
    return value;
}

function scrubQueryString(query: unknown): unknown {
    if (typeof query === 'string') {
        const prefixed = query.startsWith('?') ? query : `?${query}`;
        const scrubbed = scrubSensitiveUrl(prefixed);
        return query.startsWith('?') ? scrubbed : scrubbed.slice(1);
    }
    if (Array.isArray(query)) {
        return query.map((pair) => (
            Array.isArray(pair) && typeof pair[0] === 'string' && SENSITIVE_PARAM_EXACT.test(pair[0])
                ? [pair[0], SCRUBBED_VALUE]
                : pair
        ));
    }
    if (query && typeof query === 'object') {
        const record = query as Record<string, unknown>;
        for (const key of Object.keys(record)) {
            if (SENSITIVE_PARAM_EXACT.test(key)) record[key] = SCRUBBED_VALUE;
        }
    }
    return query;
}

interface ScrubbableBreadcrumb {
    message?: string;
    data?: Record<string, unknown>;
}

/** Scrub a breadcrumb in place (navigation from/to, fetch/xhr url, message). */
export function scrubBreadcrumb<T extends ScrubbableBreadcrumb>(breadcrumb: T): T {
    if (typeof breadcrumb.message === 'string') breadcrumb.message = scrubSensitiveUrl(breadcrumb.message);
    if (breadcrumb.data) scrubDeep(breadcrumb.data);
    return breadcrumb;
}

interface ScrubbableEvent {
    request?: { url?: string; query_string?: unknown; headers?: Record<string, string> };
    transaction?: string;
    breadcrumbs?: ScrubbableBreadcrumb[];
    spans?: Array<{ description?: string; data?: Record<string, unknown> }>;
    urls?: string[];
    tags?: Record<string, unknown>;
    contexts?: Record<string, unknown>;
}

/**
 * Strip credentials headers and scrub token-like URL parameters from an
 * error, transaction or replay event (in place).
 */
export function scrubSentryEvent<T extends ScrubbableEvent>(event: T): T {
    const request = event.request;
    if (request) {
        if (request.headers) {
            for (const header of Object.keys(request.headers)) {
                const lower = header.toLowerCase();
                if (lower === 'authorization' || lower === 'cookie') {
                    delete request.headers[header];
                } else if (lower === 'referer' || lower === 'referrer') {
                    request.headers[header] = scrubSensitiveUrl(request.headers[header]);
                }
            }
        }
        if (typeof request.url === 'string') request.url = scrubSensitiveUrl(request.url);
        if (request.query_string !== undefined) request.query_string = scrubQueryString(request.query_string);
    }
    if (typeof event.transaction === 'string') event.transaction = scrubSensitiveUrl(event.transaction);
    if (Array.isArray(event.breadcrumbs)) event.breadcrumbs.forEach(scrubBreadcrumb);
    if (Array.isArray(event.spans)) {
        for (const span of event.spans) {
            if (typeof span.description === 'string') span.description = scrubSensitiveUrl(span.description);
            if (span.data) scrubDeep(span.data);
        }
    }
    if (Array.isArray(event.urls)) event.urls = event.urls.map((url) => scrubSensitiveUrl(String(url)));
    if (event.tags) scrubDeep(event.tags);
    if (event.contexts) scrubDeep(event.contexts);
    return event;
}

const RRWEB_CUSTOM_EVENT = 5;

/**
 * Replay recordings carry navigation / network performance spans and
 * breadcrumbs as rrweb custom events. Scrub only those small payloads; DOM
 * snapshots are already masked (maskAllText / blockAllMedia).
 */
export function scrubReplayRecordingEvent<T extends { type?: number; data?: unknown }>(event: T): T {
    if (event && event.type === RRWEB_CUSTOM_EVENT && event.data) scrubDeep(event.data);
    return event;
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
                beforeAddRecordingEvent: (recordingEvent) => scrubReplayRecordingEvent(recordingEvent),
            }),
        ],
        // Performance monitoring sampling
        tracesSampleRate: 0.2,
        // Session replay sampling
        replaysSessionSampleRate: 0.1,
        replaysOnErrorSampleRate: 1.0,
        // Filter sensitive data: credential headers and token-like URL params
        // (verify-email / reset-password tokens arrive in query strings).
        beforeSend(event) {
            return scrubSentryEvent(event as ScrubbableEvent) as typeof event;
        },
        beforeSendTransaction(event) {
            return scrubSentryEvent(event as ScrubbableEvent) as typeof event;
        },
        beforeBreadcrumb(breadcrumb) {
            return scrubBreadcrumb(breadcrumb as ScrubbableBreadcrumb) as typeof breadcrumb;
        },
        // Ignore common noise
        ignoreErrors: [
            'ResizeObserver loop limit exceeded',
            'Non-Error promise rejection captured',
            'Network request failed',
        ],
    });

    // Replay events (replay_event.urls holds every visited URL) bypass
    // beforeSend, but every event passes the client's preprocessEvent hook.
    Sentry.getClient?.()?.on('preprocessEvent', (event) => {
        scrubSentryEvent(event as ScrubbableEvent);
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
