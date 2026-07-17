import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockUser } from '../__tests__/helpers';

const mocks = vi.hoisted(() => ({
    confirmDeviceSessionRemoval: vi.fn(),
    removeDeviceSession: vi.fn(),
    sendDeviceDeletionConfirmation: vi.fn(),
    invalidateUserCache: vi.fn(),
    disconnectPersonnelSockets: vi.fn(),
    getTenantPrisma: vi.fn(),
}));

vi.mock('../middleware', () => ({
    authenticate: vi.fn((_req: unknown, _res: unknown, next: (error?: unknown) => void) => next()),
}));

vi.mock('../services/emailService', () => ({
    sendDeviceDeletionConfirmation: mocks.sendDeviceDeletionConfirmation,
}));

vi.mock('../config/logger', () => ({
    default: {
        error: vi.fn(),
        warn: vi.fn(),
        info: vi.fn(),
        debug: vi.fn(),
    },
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mocks.getTenantPrisma,
}));

vi.mock('../services/authService', () => ({
    authService: {
        confirmDeviceSessionRemoval: mocks.confirmDeviceSessionRemoval,
        removeDeviceSession: mocks.removeDeviceSession,
    },
}));

vi.mock('../middleware/auth', () => ({
    invalidateUserCache: mocks.invalidateUserCache,
}));

vi.mock('../socket/socketServer', () => ({
    disconnectPersonnelSockets: mocks.disconnectPersonnelSockets,
}));

import devicesRouter from './devices';

interface TestResponse {
    statusCode: number;
    body: unknown;
    headers: Record<string, unknown>;
    status(code: number): TestResponse;
    json(body: unknown): TestResponse;
    send(body: unknown): TestResponse;
    setHeader(name: string, value: unknown): TestResponse;
    getHeader(name: string): unknown;
}

function createResponse(): TestResponse {
    return {
        statusCode: 200,
        body: undefined,
        headers: {},
        status(code: number) {
            this.statusCode = code;
            return this;
        },
        json(body: unknown) {
            this.body = body;
            return this;
        },
        send(body: unknown) {
            this.body = body;
            return this;
        },
        setHeader(name: string, value: unknown) {
            this.headers[name.toLowerCase()] = value;
            return this;
        },
        getHeader(name: string) {
            return this.headers[name.toLowerCase()];
        },
    };
}

function routeHandlers(method: string, path: string): Array<(...args: any[]) => unknown> {
    const layer = (devicesRouter as any).stack.find((candidate: any) => (
        candidate.route?.path === path && candidate.route.methods[method]
    ));
    if (!layer) throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
    return layer.route.stack.map((entry: any) => entry.handle);
}

async function executeRoute(
    method: string,
    path: string,
    request: any,
    response: TestResponse,
): Promise<void> {
    for (const handler of routeHandlers(method, path)) {
        let nextCalled = false;
        await new Promise<void>((resolve, reject) => {
            let settled = false;
            const settle = (action: () => void) => {
                if (settled) return;
                settled = true;
                action();
            };
            const next = (error?: unknown) => {
                if (error) {
                    settle(() => reject(error));
                    return;
                }
                nextCalled = true;
                settle(resolve);
            };
            try {
                Promise.resolve(handler(request, response, next)).then(
                    () => settle(resolve),
                    (error) => settle(() => reject(error)),
                );
            } catch (error) {
                settle(() => reject(error));
            }
        });
        if (!nextCalled) return;
    }
}

function buildTenantDb() {
    const db: any = {
        deviceSession: {
            findFirst: vi.fn().mockResolvedValue({
                id: '11111111-1111-4111-8111-111111111111',
                browser: 'Chrome',
                os: 'macOS',
                deviceType: 'desktop',
            }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        user: {
            findFirst: vi.fn().mockResolvedValue({
                email: 'user@example.com',
                name: 'Test User',
            }),
        },
        activityLog: {
            create: vi.fn().mockResolvedValue({}),
        },
        $queryRaw: vi.fn().mockResolvedValue([]),
        $transaction: vi.fn(),
    };
    db.$transaction.mockImplementation((callback: (tx: any) => unknown) => callback(db));
    return db;
}

const DEVICE_ID = '11111111-1111-4111-8111-111111111111';
const CONFIRMATION_TOKEN = 'a'.repeat(64);
let requestSequence = 0;

function runtimeRequest(overrides: Record<string, unknown> = {}) {
    requestSequence += 1;
    return createMockReq({
        ...overrides,
        ip: (overrides.ip as string | undefined) ?? `198.51.100.${requestSequence}`,
        app: { get: () => false },
    } as any);
}

describe('device route runtime validation', () => {
    let db: ReturnType<typeof buildTenantDb>;

    beforeEach(() => {
        vi.clearAllMocks();
        requestSequence += 1;
        db = buildTenantDb();
        mocks.getTenantPrisma.mockReturnValue(db);
        mocks.sendDeviceDeletionConfirmation.mockResolvedValue(true);
        mocks.confirmDeviceSessionRemoval.mockResolvedValue({
            sessionId: DEVICE_ID,
            userId: 'user-1',
            companyId: 'company-1',
        });
        mocks.removeDeviceSession.mockResolvedValue(true);
    });

    it('accepts an undefined DELETE body and reaches the audited email flow', async () => {
        const req = runtimeRequest({
            method: 'DELETE',
            params: { id: DEVICE_ID },
            body: undefined,
            user: createMockUser(),
        });
        const res = createResponse();

        await executeRoute('delete', '/:id', req, res);

        expect(res.statusCode).toBe(200);
        expect(db.$transaction).toHaveBeenCalledOnce();
        expect(mocks.sendDeviceDeletionConfirmation).toHaveBeenCalledOnce();
    });

    it.each([
        ['invalid UUID', { id: 'not-a-uuid' }, undefined],
        ['null body', { id: DEVICE_ID }, null],
        ['extra body field', { id: DEVICE_ID }, { role: 'ADMIN' }],
    ])('rejects DELETE %s before mutation or email', async (_name, params, body) => {
        const req = runtimeRequest({
            method: 'DELETE',
            params,
            body,
            user: createMockUser(),
        });
        const res = createResponse();

        await executeRoute('delete', '/:id', req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
            error: { code: 'VALIDATION_ERROR', message: 'Request validation failed' },
        });
        expect(db.$transaction).not.toHaveBeenCalled();
        expect(mocks.sendDeviceDeletionConfirmation).not.toHaveBeenCalled();
    });

    it('accepts an undefined force-remove body and reaches the audited service', async () => {
        const req = runtimeRequest({
            method: 'POST',
            params: { id: DEVICE_ID },
            body: undefined,
            user: createMockUser(),
        });
        const res = createResponse();

        await executeRoute('post', '/:id/force-remove', req, res);

        expect(res.statusCode).toBe(200);
        expect(mocks.removeDeviceSession).toHaveBeenCalledOnce();
    });

    it.each([
        ['invalid UUID', { id: 'not-a-uuid' }, undefined],
        ['null body', { id: DEVICE_ID }, null],
        ['extra body field', { id: DEVICE_ID }, { targetUserId: 'other-user' }],
    ])('rejects force-remove %s before the service', async (_name, params, body) => {
        const req = runtimeRequest({
            method: 'POST',
            params,
            body,
            user: createMockUser(),
        });
        const res = createResponse();

        await executeRoute('post', '/:id/force-remove', req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
            error: { code: 'VALIDATION_ERROR', message: 'Request validation failed' },
        });
        expect(mocks.removeDeviceSession).not.toHaveBeenCalled();
    });

    it('accepts exactly one 64-character lowercase hex confirmation token', async () => {
        const req = runtimeRequest({
            method: 'POST',
            body: { token: CONFIRMATION_TOKEN },
        });
        const res = createResponse();

        await executeRoute('post', '/confirm-delete', req, res);

        expect(res.statusCode).toBe(200);
        expect(mocks.confirmDeviceSessionRemoval).toHaveBeenCalledWith(
            CONFIRMATION_TOKEN,
            { ipAddress: expect.stringMatching(/^198\.51\.100\./), requestId: undefined },
        );
    });

    it.each([
        ['missing token', {}],
        ['undefined body', undefined],
        ['null body', null],
        ['short token', { token: 'a'.repeat(63) }],
        ['long token', { token: 'a'.repeat(65) }],
        ['non-hex token', { token: 'g'.repeat(64) }],
        ['extra field', { token: CONFIRMATION_TOKEN, role: 'ADMIN' }],
        ['unknown-only field', { confirmation: CONFIRMATION_TOKEN }],
    ])('rejects confirm-delete %s before the service', async (_name, body) => {
        const req = runtimeRequest({ method: 'POST', body });
        const res = createResponse();

        await executeRoute('post', '/confirm-delete', req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
            error: { code: 'VALIDATION_ERROR', message: 'Request validation failed' },
        });
        expect(mocks.confirmDeviceSessionRemoval).not.toHaveBeenCalled();
    });

    it('returns the canonical 429 envelope on the twenty-first public confirmation attempt', async () => {
        const ip = '203.0.113.250';
        for (let attempt = 0; attempt < 20; attempt += 1) {
            const allowedResponse = createResponse();
            await executeRoute(
                'post',
                '/confirm-delete',
                runtimeRequest({ method: 'POST', body: { token: CONFIRMATION_TOKEN }, ip }),
                allowedResponse,
            );
            expect(allowedResponse.statusCode).toBe(200);
        }
        mocks.confirmDeviceSessionRemoval.mockClear();
        const limitedResponse = createResponse();

        await executeRoute(
            'post',
            '/confirm-delete',
            runtimeRequest({ method: 'POST', body: { token: CONFIRMATION_TOKEN }, ip }),
            limitedResponse,
        );

        expect(limitedResponse.statusCode).toBe(429);
        expect(limitedResponse.body).toEqual({
            error: {
                code: 'RATE_LIMIT_EXCEEDED',
                message: 'Too many device confirmation attempts. Please try again later.',
            },
        });
        expect(mocks.confirmDeviceSessionRemoval).not.toHaveBeenCalled();
    });
});
