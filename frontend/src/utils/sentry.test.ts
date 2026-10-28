import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sentryMocks = vi.hoisted(() => ({
    init: vi.fn(),
    browserTracingIntegration: vi.fn(() => ({ name: 'browser-tracing' })),
    replayIntegration: vi.fn(() => ({ name: 'replay' })),
    captureException: vi.fn(),
    clientOn: vi.fn(),
    getClient: vi.fn(),
}));

vi.mock('@sentry/react', () => ({
    init: sentryMocks.init,
    browserTracingIntegration: sentryMocks.browserTracingIntegration,
    replayIntegration: sentryMocks.replayIntegration,
    captureException: sentryMocks.captureException,
    getClient: sentryMocks.getClient,
}));

const loadSubject = () => import('./sentry');
const releaseSha = 'a'.repeat(40);

describe('frontend error tracking', () => {
    beforeEach(() => {
        vi.resetModules();
        sentryMocks.getClient.mockReturnValue({ on: sentryMocks.clientOn });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        for (const mock of Object.values(sentryMocks)) {
            mock.mockReset();
        }
        sentryMocks.browserTracingIntegration.mockReturnValue({ name: 'browser-tracing' });
        sentryMocks.replayIntegration.mockReturnValue({ name: 'replay' });
        sentryMocks.getClient.mockReturnValue({ on: sentryMocks.clientOn });
    });

    it('does not load Sentry when no DSN is configured outside production', async () => {
        const { initSentry } = await loadSubject();
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        await expect(initSentry()).resolves.toBeUndefined();

        expect(sentryMocks.init).not.toHaveBeenCalled();
        expect(warnSpy).not.toHaveBeenCalled();
    });

    it('warns in production when error reporting is not configured', async () => {
        const { initSentry } = await loadSubject();
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        await initSentry({ PROD: true });

        expect(warnSpy).toHaveBeenCalledWith(
            '[PROD WARNING] VITE_SENTRY_DSN not set — frontend errors not reported to Sentry.'
        );
        expect(sentryMocks.init).not.toHaveBeenCalled();
    });

    it('initializes Sentry in the background and strips sensitive request headers', async () => {
        const { initSentry } = await loadSubject();

        await initSentry({
            VITE_SENTRY_DSN: 'https://public@example.test/1',
            VITE_NERYTH_RELEASE_SHA: releaseSha,
            MODE: 'staging',
        });

        expect(sentryMocks.browserTracingIntegration).toHaveBeenCalledOnce();
        expect(sentryMocks.replayIntegration).toHaveBeenCalledWith({
            maskAllText: true,
            blockAllMedia: true,
            useCompression: false,
            beforeAddRecordingEvent: expect.any(Function),
        });
        expect(sentryMocks.init).toHaveBeenCalledOnce();

        const options = sentryMocks.init.mock.calls[0][0];
        expect(options).toMatchObject({
            dsn: 'https://public@example.test/1',
            release: releaseSha,
            environment: 'staging',
            tracesSampleRate: 0.2,
            replaysSessionSampleRate: 0.1,
            replaysOnErrorSampleRate: 1,
        });

        const event = {
            request: {
                headers: {
                    Authorization: 'Bearer secret',
                    authorization: 'Bearer lowercase-secret',
                    Cookie: 'session=secret',
                    cookie: 'refresh=secret',
                    'X-Request-ID': 'safe-id',
                },
            },
        };

        expect(options.beforeSend(event)).toBe(event);
        expect(event.request.headers).toEqual({ 'X-Request-ID': 'safe-id' });
    });

    it('surfaces initialization failures to the non-blocking caller', async () => {
        const { initSentry } = await loadSubject();
        sentryMocks.init.mockImplementationOnce(() => {
            throw new Error('invalid Sentry configuration');
        });

        await expect(initSentry({
            VITE_SENTRY_DSN: 'https://public@example.test/1',
            VITE_NERYTH_RELEASE_SHA: releaseSha,
        })).rejects.toThrow('invalid Sentry configuration');
    });

    it('captures an error with structured context when Sentry is enabled', async () => {
        const { captureFrontendError } = await loadSubject();
        const error = new Error('render failed');
        const context = { component: 'Dashboard' };

        await captureFrontendError(error, context, {
            VITE_SENTRY_DSN: 'https://public@example.test/1',
            VITE_NERYTH_RELEASE_SHA: releaseSha,
        });

        expect(sentryMocks.captureException).toHaveBeenCalledWith(error, {
            extra: context,
        });
    });

    it('logs locally when Sentry is disabled', async () => {
        const { captureFrontendError } = await loadSubject();
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const error = new Error('render failed');
        const context = { component: 'Dashboard' };

        await captureFrontendError(error, context, {});

        expect(errorSpy).toHaveBeenCalledWith(
            '[ErrorTracking]',
            'render failed',
            context
        );
        expect(sentryMocks.captureException).not.toHaveBeenCalled();
    });

    it('fails closed before loading Sentry when the release SHA is absent or malformed', async () => {
        const { initSentry } = await loadSubject();

        await expect(initSentry({
            VITE_SENTRY_DSN: 'https://public@example.test/1',
            MODE: 'staging',
        })).rejects.toThrow('VITE_NERYTH_RELEASE_SHA');
        await expect(initSentry({
            VITE_SENTRY_DSN: 'https://public@example.test/1',
            VITE_NERYTH_RELEASE_SHA: 'A'.repeat(40),
            PROD: true,
        })).rejects.toThrow('VITE_NERYTH_RELEASE_SHA');

        expect(sentryMocks.init).not.toHaveBeenCalled();
    });
    async function initializedOptions() {
        const { initSentry } = await loadSubject();
        await initSentry({
            VITE_SENTRY_DSN: 'https://public@example.test/1',
            VITE_NERYTH_RELEASE_SHA: releaseSha,
        });
        return sentryMocks.init.mock.calls[0][0];
    }

    it('scrubs verification and reset tokens from the event request, transaction and breadcrumbs', async () => {
        const options = await initializedOptions();
        const event = {
            transaction: '/reset-password?token=reset-secret',
            request: {
                url: 'https://app.neryth.com/verify-email?token=verify-secret&lang=tr#code=frag-secret',
                query_string: 'token=verify-secret&lang=tr',
                headers: { Referer: 'https://app.neryth.com/reset-password?token=ref-secret', 'X-Request-ID': 'safe-id' },
            },
            breadcrumbs: [
                { category: 'navigation', data: { from: '/verify-email?token=nav-from', to: '/dashboard' } },
                { category: 'fetch', data: { url: '/api/auth/verify?code=fetch-secret&next=%2Fhome', method: 'GET' } },
                { category: 'xhr', data: { url: 'https://s3.example/logo.png?X-Amz-Signature=sig-secret&X-Amz-Date=1' } },
                { category: 'console', message: 'opened /invite?invitation_token=msg-secret' },
            ],
        };

        const result = options.beforeSend(event);
        const serialized = JSON.stringify(result);

        for (const secret of ['reset-secret', 'verify-secret', 'frag-secret', 'ref-secret', 'nav-from', 'fetch-secret', 'sig-secret', 'msg-secret']) {
            expect(serialized).not.toContain(secret);
        }
        expect(result.request.url).toBe('https://app.neryth.com/verify-email?token=[Filtered]&lang=tr#code=[Filtered]');
        expect(result.request.query_string).toBe('token=[Filtered]&lang=tr');
        expect(result.transaction).toBe('/reset-password?token=[Filtered]');
        expect(result.breadcrumbs[1].data.url).toBe('/api/auth/verify?code=[Filtered]&next=%2Fhome');
        expect(result.breadcrumbs[2].data.url).toContain('X-Amz-Date=1');
        expect(result.request.headers['X-Request-ID']).toBe('safe-id');
    });

    it('scrubs query_string in object and pair-list form', async () => {
        const options = await initializedOptions();
        const asObject = options.beforeSend({ request: { query_string: { token: 's1', page: '2' } } });
        const asPairs = options.beforeSend({ request: { query_string: [['code', 's2'], ['page', '2']] } });

        expect(asObject.request.query_string).toEqual({ token: '[Filtered]', page: '2' });
        expect(asPairs.request.query_string).toEqual([['code', '[Filtered]'], ['page', '2']]);
    });

    it('scrubs breadcrumbs as they are recorded', async () => {
        const options = await initializedOptions();
        const crumb = options.beforeBreadcrumb({
            category: 'navigation',
            data: { from: '/reset-password?token=live-secret', to: '/reset-password' },
        });
        expect(crumb.data.from).toBe('/reset-password?token=[Filtered]');
    });

    it('scrubs transaction names and span descriptions', async () => {
        const options = await initializedOptions();
        const tx = options.beforeSendTransaction({
            transaction: '/verify-email?token=tx-secret',
            request: { url: 'https://app.neryth.com/verify-email?token=tx-secret' },
            spans: [{ description: 'GET /api/x?token=span-secret', data: { 'http.query': '?token=span-secret' } }],
        });
        expect(JSON.stringify(tx)).not.toContain('secret');
    });

    it('scrubs replay URLs and replay recording custom events', async () => {
        await initializedOptions();
        expect(sentryMocks.clientOn).toHaveBeenCalledWith('preprocessEvent', expect.any(Function));
        const preprocess = sentryMocks.clientOn.mock.calls[0][1];
        const replayEvent = { type: 'replay_event', urls: ['https://app.neryth.com/verify-email?token=replay-secret'] };
        preprocess(replayEvent);
        expect(replayEvent.urls).toEqual(['https://app.neryth.com/verify-email?token=[Filtered]']);

        const replayOptions = (sentryMocks.replayIntegration.mock.calls[0] as unknown[])[0] as {
            beforeAddRecordingEvent: (event: unknown) => unknown;
        };
        const recording = {
            type: 5,
            data: { tag: 'performanceSpan', payload: { op: 'navigation.push', description: '/reset-password?token=rec-secret' } },
        };
        replayOptions.beforeAddRecordingEvent(recording);
        expect(recording.data.payload.description).toBe('/reset-password?token=[Filtered]');
    });

    it('leaves URLs without sensitive parameters untouched', async () => {
        const { scrubSensitiveUrl } = await loadSubject();
        expect(scrubSensitiveUrl('/work-orders?status=open&page=2&eventCode=X1')).toBe('/work-orders?status=open&page=2&eventCode=X1');
        expect(scrubSensitiveUrl('/facilities/123')).toBe('/facilities/123');
    });
});
