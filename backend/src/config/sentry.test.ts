import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sentryMocks = vi.hoisted(() => ({
    init: vi.fn(),
    browserTracingIntegration: vi.fn(),
    expressIntegration: vi.fn(() => ({ setupOnce: undefined })),
    withScope: vi.fn(),
    captureException: vi.fn(),
    setUser: vi.fn(),
    setTag: vi.fn(),
    close: vi.fn(),
}));

const configMock = vi.hoisted(() => ({
    sentryDsn: 'https://public@example.test/1',
    nodeEnv: 'staging',
}));

vi.mock('@sentry/node', () => sentryMocks);
vi.mock('./index', () => ({ config: configMock }));
vi.mock('./logger', () => ({
    default: {
        info: vi.fn(),
    },
}));

const loadSubject = () => import('./sentry');
const releaseSha = 'b'.repeat(40);

describe('backend Sentry release identity', () => {
    beforeEach(() => {
        vi.resetModules();
        process.env.NERYTH_RELEASE_SHA = releaseSha;
        configMock.sentryDsn = 'https://public@example.test/1';
        configMock.nodeEnv = 'staging';
    });

    afterEach(() => {
        delete process.env.NERYTH_RELEASE_SHA;
        vi.clearAllMocks();
    });

    it('binds Sentry events to the exact immutable commit SHA', async () => {
        const { initSentry } = await loadSubject();

        initSentry();

        expect(sentryMocks.init).toHaveBeenCalledOnce();
        expect(sentryMocks.init).toHaveBeenCalledWith(expect.objectContaining({
            dsn: 'https://public@example.test/1',
            environment: 'staging',
            release: releaseSha,
        }));
    });

    it('fails closed before Sentry initialization for missing or malformed release identity', async () => {
        delete process.env.NERYTH_RELEASE_SHA;
        const missing = await loadSubject();
        expect(() => missing.initSentry()).toThrow('NERYTH_RELEASE_SHA');
        expect(sentryMocks.init).not.toHaveBeenCalled();

        vi.resetModules();
        process.env.NERYTH_RELEASE_SHA = 'B'.repeat(40);
        const malformed = await loadSubject();
        expect(() => malformed.initSentry()).toThrow('NERYTH_RELEASE_SHA');
        expect(sentryMocks.init).not.toHaveBeenCalled();
    });

    it('does not require a release SHA when telemetry is disabled', async () => {
        configMock.sentryDsn = '';
        delete process.env.NERYTH_RELEASE_SHA;
        const { initSentry } = await loadSubject();

        expect(() => initSentry()).not.toThrow();
        expect(sentryMocks.init).not.toHaveBeenCalled();
    });
});
