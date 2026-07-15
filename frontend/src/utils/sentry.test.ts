import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sentryMocks = vi.hoisted(() => ({
    init: vi.fn(),
    browserTracingIntegration: vi.fn(() => ({ name: 'browser-tracing' })),
    replayIntegration: vi.fn(() => ({ name: 'replay' })),
    captureException: vi.fn(),
}));

vi.mock('@sentry/react', () => sentryMocks);

const loadSubject = () => import('./sentry');

describe('frontend error tracking', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        for (const mock of Object.values(sentryMocks)) {
            mock.mockReset();
        }
        sentryMocks.browserTracingIntegration.mockReturnValue({ name: 'browser-tracing' });
        sentryMocks.replayIntegration.mockReturnValue({ name: 'replay' });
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
            MODE: 'staging',
        });

        expect(sentryMocks.browserTracingIntegration).toHaveBeenCalledOnce();
        expect(sentryMocks.replayIntegration).toHaveBeenCalledWith({
            maskAllText: true,
            blockAllMedia: true,
            useCompression: false,
        });
        expect(sentryMocks.init).toHaveBeenCalledOnce();

        const options = sentryMocks.init.mock.calls[0][0];
        expect(options).toMatchObject({
            dsn: 'https://public@example.test/1',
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
        })).rejects.toThrow('invalid Sentry configuration');
    });

    it('captures an error with structured context when Sentry is enabled', async () => {
        const { captureFrontendError } = await loadSubject();
        const error = new Error('render failed');
        const context = { component: 'Dashboard' };

        await captureFrontendError(error, context, {
            VITE_SENTRY_DSN: 'https://public@example.test/1',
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
});
