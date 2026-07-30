import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    create: vi.fn(),
    logger: { error: vi.fn() },
}));

vi.mock('../config/database', () => ({
    prisma: {
        errorTrackingLog: { create: mocks.create },
    },
}));
vi.mock('../config/logger', () => ({ default: mocks.logger }));

import { errorTracker, trackError } from './errorTracker';

function response(statusCode = 200) {
    return { statusCode };
}

function request(overrides: Record<string, unknown> = {}) {
    return {
        originalUrl: '/api/work-orders/wo-1',
        method: 'POST',
        ip: '127.0.0.1',
        headers: { 'user-agent': 'vitest' },
        user: { id: 'user-1', companyId: 'company-from-user' },
        tenantId: 'company-from-tenant',
        requestId: 'request-1',
        isGodSession: true,
        godAdminId: 'god-1',
        ...overrides,
    };
}

describe('errorTracker', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.create.mockResolvedValue({ id: 'log-1' });
    });

    it.each([
        [401, 'AUTH_FAILED', 'warning'],
        [403, 'PERMISSION_DENIED', 'warning'],
        [404, 'NOT_FOUND', 'info'],
        [409, 'CONFLICT', 'info'],
        [422, 'CLIENT_ERROR', 'info'],
        [429, 'RATE_LIMITED', 'warning'],
        [500, 'SERVER_ERROR', 'error'],
    ])('categorizes HTTP %s as %s with %s severity', async (
        statusCode,
        type,
        severity,
    ) => {
        const next = vi.fn();
        const error = Object.assign(new Error(`failure-${statusCode}`), {
            code: `CODE_${statusCode}`,
        });

        await errorTracker(
            error,
            request() as never,
            response(statusCode) as never,
            next,
        );

        expect(mocks.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                type,
                severity,
                message: `failure-${statusCode}`,
                statusCode,
                userId: 'user-1',
                companyId: 'company-from-tenant',
                ipAddress: '127.0.0.1',
                userAgent: 'vitest',
                metadata: {
                    errorCode: `CODE_${statusCode}`,
                    requestId: 'request-1',
                    isGodSession: true,
                    godAdminId: 'god-1',
                },
            }),
        });
        expect(next).toHaveBeenCalledWith(error);
    });

    it('defaults uncommitted response errors to 500 and omits production stacks', async () => {
        const previousNodeEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        const next = vi.fn();
        const error = new Error('production failure');

        try {
            await errorTracker(
                error,
                request({
                    tenantId: undefined,
                    ip: undefined,
                    headers: {},
                    isGodSession: false,
                    godAdminId: undefined,
                }) as never,
                response(200) as never,
                next,
            );
        } finally {
            process.env.NODE_ENV = previousNodeEnv;
        }

        expect(mocks.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                type: 'SERVER_ERROR',
                severity: 'error',
                statusCode: 500,
                stackTrace: undefined,
                companyId: 'company-from-user',
                ipAddress: undefined,
                userAgent: undefined,
                metadata: expect.objectContaining({
                    isGodSession: false,
                    godAdminId: undefined,
                }),
            }),
        });
    });

    it('keeps development stack traces and allows anonymous requests', async () => {
        const previousNodeEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'test';
        const error = new Error('anonymous failure');

        try {
            await errorTracker(
                error,
                request({
                    user: undefined,
                    tenantId: undefined,
                    requestId: undefined,
                    isGodSession: undefined,
                }) as never,
                response(400) as never,
                vi.fn(),
            );
        } finally {
            process.env.NODE_ENV = previousNodeEnv;
        }

        expect(mocks.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                type: 'CLIENT_ERROR',
                userId: null,
                companyId: null,
                stackTrace: expect.stringContaining('anonymous failure'),
                metadata: expect.objectContaining({ isGodSession: false }),
            }),
        });
    });

    it('never lets persistence failures interrupt the error pipeline', async () => {
        const trackingFailure = new Error('audit database unavailable');
        mocks.create.mockRejectedValueOnce(trackingFailure);
        const error = new Error('original failure');
        const next = vi.fn();

        await errorTracker(
            error,
            request() as never,
            response(503) as never,
            next,
        );

        expect(mocks.logger.error).toHaveBeenCalledWith(
            'Error tracking failed',
            { trackingError: trackingFailure },
        );
        expect(next).toHaveBeenCalledWith(error);
    });
});

describe('trackError', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.create.mockResolvedValue({ id: 'log-1' });
    });

    it('persists explicit values and defaults optional severity and identities', async () => {
        await trackError({
            type: 'LOGIN_FAILED',
            message: 'Invalid password',
            userId: null,
            companyId: null,
        });

        expect(mocks.create).toHaveBeenCalledWith({
            data: {
                type: 'LOGIN_FAILED',
                severity: 'info',
                message: 'Invalid password',
                endpoint: undefined,
                method: undefined,
                statusCode: undefined,
                userId: undefined,
                companyId: undefined,
                ipAddress: undefined,
                userAgent: undefined,
                metadata: undefined,
            },
        });

        await trackError({
            type: 'RATE_LIMITED',
            severity: 'warning',
            message: 'Too many attempts',
            endpoint: '/api/auth/login',
            method: 'POST',
            statusCode: 429,
            userId: 'user-1',
            companyId: 'company-1',
            ipAddress: '127.0.0.1',
            userAgent: 'vitest',
            metadata: { attempts: 10 },
        });

        expect(mocks.create).toHaveBeenLastCalledWith({
            data: expect.objectContaining({
                severity: 'warning',
                userId: 'user-1',
                companyId: 'company-1',
                metadata: { attempts: 10 },
            }),
        });
    });

    it('contains manual tracking failures', async () => {
        const error = new Error('database unavailable');
        mocks.create.mockRejectedValueOnce(error);

        await expect(trackError({
            type: 'LOGIN_FAILED',
            message: 'Invalid password',
        })).resolves.toBeUndefined();

        expect(mocks.logger.error).toHaveBeenCalledWith(
            'Manual error tracking failed',
            { error },
        );
    });
});
