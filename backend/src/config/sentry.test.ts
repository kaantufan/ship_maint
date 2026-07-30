import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    config: {
        sentryDsn: '',
        nodeEnv: 'test',
    },
    integration: { setupOnce: true } as { setupOnce?: boolean },
}));

const mocks = vi.hoisted(() => ({
    init: vi.fn(),
    expressIntegration: vi.fn(),
    withScope: vi.fn(),
    captureException: vi.fn(),
    setUser: vi.fn(),
    setTag: vi.fn(),
    close: vi.fn(),
    scope: {
        setExtra: vi.fn(),
        setUser: vi.fn(),
        setTag: vi.fn(),
    },
    logger: {
        info: vi.fn(),
    },
}));

vi.mock('@sentry/node', () => ({
    init: mocks.init,
    expressIntegration: mocks.expressIntegration,
    withScope: mocks.withScope,
    captureException: mocks.captureException,
    setUser: mocks.setUser,
    setTag: mocks.setTag,
    close: mocks.close,
}));
vi.mock('./index', () => ({ config: state.config }));
vi.mock('./logger', () => ({ default: mocks.logger }));

type BeforeSend = (
    event: {
        request?: {
            headers?: Record<string, string>;
        };
    },
    hint?: { originalException?: unknown },
) => unknown;

async function loadSentry() {
    vi.resetModules();
    return import('./sentry');
}

function configuredDsn() {
    state.config.sentryDsn = 'https://public@example.test/1';
}

function capturedBeforeSend(): BeforeSend {
    const options = mocks.init.mock.calls.at(-1)?.[0] as {
        beforeSend: BeforeSend;
    };
    return options.beforeSend;
}

describe('Sentry configuration', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        state.config.sentryDsn = '';
        state.config.nodeEnv = 'test';
        state.integration = { setupOnce: true };
        mocks.expressIntegration.mockImplementation(() => state.integration);
        mocks.withScope.mockImplementation((callback: (scope: typeof mocks.scope) => void) => {
            callback(mocks.scope);
        });
        mocks.close.mockResolvedValue(true);
    });

    it('stays disabled without a DSN and can initialize later', async () => {
        const sentry = await loadSentry();
        sentry.initSentry();
        expect(mocks.init).not.toHaveBeenCalled();
        expect(mocks.logger.info).toHaveBeenCalledWith(
            'Sentry DSN not configured — error tracking disabled',
        );

        configuredDsn();
        sentry.initSentry();
        sentry.initSentry();

        expect(mocks.init).toHaveBeenCalledTimes(1);
        expect(mocks.init).toHaveBeenCalledWith(expect.objectContaining({
            dsn: state.config.sentryDsn,
            environment: 'test',
            tracesSampleRate: 1,
            sendDefaultPii: false,
            ignoreErrors: expect.arrayContaining(['ECONNRESET', 'Unexpected token']),
        }));
        expect(mocks.logger.info).toHaveBeenCalledWith(
            'Sentry initialized',
            { environment: 'test' },
        );
    });

    it('uses production sampling and package release metadata', async () => {
        const previousVersion = process.env.npm_package_version;
        process.env.npm_package_version = '7.6.99';
        state.config.nodeEnv = 'production';
        configuredDsn();

        try {
            const sentry = await loadSentry();
            sentry.initSentry();
        } finally {
            process.env.npm_package_version = previousVersion;
        }

        expect(mocks.init).toHaveBeenCalledWith(expect.objectContaining({
            release: '7.6.99',
            tracesSampleRate: 0.2,
        }));
    });

    it('falls back to an unknown release when package metadata is absent', async () => {
        const previousVersion = process.env.npm_package_version;
        delete process.env.npm_package_version;
        configuredDsn();

        try {
            const sentry = await loadSentry();
            sentry.initSentry();
        } finally {
            process.env.npm_package_version = previousVersion;
        }

        expect(mocks.init).toHaveBeenCalledWith(expect.objectContaining({
            release: 'unknown',
        }));
    });

    it('drops expected client, parser, and missing-file failures', async () => {
        configuredDsn();
        const sentry = await loadSentry();
        const { HttpError } = await import('../utils/errors');
        sentry.initSentry();
        const beforeSend = capturedBeforeSend();
        const event = {};

        expect(beforeSend(event, {
            originalException: new HttpError(404, 'NOT_FOUND', 'not found'),
        })).toBeNull();
        expect(beforeSend(event, {
            originalException: new SyntaxError('Unexpected token at position 1'),
        })).toBeNull();
        expect(beforeSend(event, {
            originalException: new SyntaxError('Malformed JSON body'),
        })).toBeNull();
        expect(beforeSend(event, {
            originalException: Object.assign(new SyntaxError('parse failed'), {
                type: 'entity.parse.failed',
            }),
        })).toBeNull();
        expect(beforeSend(event, {
            originalException: { code: 'ENOENT', message: 'missing upload' },
        })).toBeNull();
        expect(beforeSend(event, {
            originalException: { message: 'ENOENT while opening file' },
        })).toBeNull();
    });

    it('keeps actionable errors and strips sensitive request headers', async () => {
        configuredDsn();
        const sentry = await loadSentry();
        const { HttpError } = await import('../utils/errors');
        sentry.initSentry();
        const beforeSend = capturedBeforeSend();
        const event = {
            request: {
                headers: {
                    authorization: 'Bearer secret',
                    cookie: 'session=secret',
                    accept: 'application/json',
                },
            },
        };

        expect(beforeSend(event, {
            originalException: new HttpError(503, 'SERVICE_UNAVAILABLE', 'down'),
        })).toBe(event);
        expect(event.request.headers).toEqual({ accept: 'application/json' });
        expect(beforeSend({}, {
            originalException: new SyntaxError('unrelated syntax issue'),
        })).toEqual({});
        expect(beforeSend({}, { originalException: null })).toEqual({});
        expect(beforeSend({})).toEqual({});
    });

    it('returns no-op request middleware before and after initialization', async () => {
        let sentry = await loadSentry();
        let next = vi.fn();
        sentry.sentryRequestHandler()({}, {}, next);
        expect(next).toHaveBeenCalledTimes(1);

        configuredDsn();
        sentry.initSentry();
        next = vi.fn();
        sentry.sentryRequestHandler()({}, {}, next);
        expect(next).toHaveBeenCalledTimes(1);

        state.integration = {};
        sentry = await loadSentry();
        sentry.initSentry();
        next = vi.fn();
        sentry.sentryRequestHandler()({}, {}, next);
        expect(next).toHaveBeenCalledTimes(1);
    });

    it('captures exceptions directly or with scoped metadata', async () => {
        configuredDsn();
        const sentry = await loadSentry();
        const error = new Error('boom');

        sentry.captureException(error, { ignored: true });
        expect(mocks.captureException).not.toHaveBeenCalled();

        sentry.initSentry();
        sentry.captureException(error);
        expect(mocks.captureException).toHaveBeenCalledWith(error);

        sentry.captureException(error, {
            operation: 'manual-index',
            userId: 'user-1',
            tenantId: 'company-1',
        });
        expect(mocks.scope.setExtra).toHaveBeenCalledWith('operation', 'manual-index');
        expect(mocks.scope.setExtra).toHaveBeenCalledWith('userId', 'user-1');
        expect(mocks.scope.setExtra).toHaveBeenCalledWith('tenantId', 'company-1');
        expect(mocks.scope.setUser).toHaveBeenCalledWith({ id: 'user-1' });
        expect(mocks.scope.setTag).toHaveBeenCalledWith('tenantId', 'company-1');
        expect(mocks.captureException).toHaveBeenLastCalledWith(error);

        vi.clearAllMocks();
        mocks.withScope.mockImplementation((callback: (scope: typeof mocks.scope) => void) => {
            callback(mocks.scope);
        });
        sentry.captureException(error, { operation: 'health-check' });
        expect(mocks.scope.setUser).not.toHaveBeenCalled();
        expect(mocks.scope.setTag).not.toHaveBeenCalled();
    });

    it('sets and clears user context only after initialization', async () => {
        configuredDsn();
        const sentry = await loadSentry();

        sentry.setUserContext('user-1', 'company-1');
        expect(mocks.setUser).not.toHaveBeenCalled();

        sentry.initSentry();
        sentry.setUserContext('user-1', 'company-1');
        expect(mocks.setUser).toHaveBeenCalledWith({ id: 'user-1' });
        expect(mocks.setTag).toHaveBeenCalledWith('tenantId', 'company-1');

        vi.clearAllMocks();
        sentry.setUserContext('user-2');
        expect(mocks.setUser).toHaveBeenCalledWith({ id: 'user-2' });
        expect(mocks.setTag).not.toHaveBeenCalled();
    });

    it('flushes with default and explicit timeouts only after initialization', async () => {
        configuredDsn();
        const sentry = await loadSentry();

        await sentry.flushSentry();
        expect(mocks.close).not.toHaveBeenCalled();

        sentry.initSentry();
        await sentry.flushSentry();
        await sentry.flushSentry(5000);
        expect(mocks.close).toHaveBeenNthCalledWith(1, 2000);
        expect(mocks.close).toHaveBeenNthCalledWith(2, 5000);
    });
});
