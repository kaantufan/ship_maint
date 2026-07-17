import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

const mocks = vi.hoisted(() => ({
    clearDemoData: vi.fn(),
    seedDemoData: vi.fn(),
    invalidateUserCacheAcrossInstances: vi.fn(),
    disconnectPersonnelSocketsAcrossInstances: vi.fn(),
    getTenantPrisma: vi.fn(),
}));

vi.mock('../services/demoSeedService', () => ({
    clearDemoData: mocks.clearDemoData,
    seedDemoData: mocks.seedDemoData,
}));
vi.mock('../middleware/auth', () => ({
    invalidateUserCacheAcrossInstances: mocks.invalidateUserCacheAcrossInstances,
}));
vi.mock('../socket/socketServer', () => ({
    disconnectPersonnelSocketsAcrossInstances: mocks.disconnectPersonnelSocketsAcrossInstances,
}));
vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mocks.getTenantPrisma,
}));
vi.mock('../middleware', () => ({
    authenticate: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
    requireRole: vi.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()),
}));
vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { HttpError } from '../utils/errors';
import router from './demo';

function getHandler(method: string, path: string) {
    const layer = (router as any).stack.find((candidate: any) => (
        candidate.route?.path === path && candidate.route.methods[method]
    ));
    if (!layer) throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
    return layer.route.stack[layer.route.stack.length - 1].handle;
}

function getRouteHandlers(method: string, path: string) {
    const layer = (router as any).stack.find((candidate: any) => (
        candidate.route?.path === path && candidate.route.methods[method]
    ));
    if (!layer) throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
    return layer.route.stack.map((entry: any) => entry.handle);
}

async function runRoute(method: string, path: string, req: any, res: any) {
    const handlers = getRouteHandlers(method, path);
    for (const middleware of handlers.slice(0, -1)) {
        await new Promise<void>((resolve, reject) => {
            Promise.resolve(middleware(req, res, (error?: unknown) => (
                error ? reject(error) : resolve()
            ))).catch(reject);
        });
    }
    await handlers[handlers.length - 1](req, res);
}

function clearRequest(overrides: Record<string, unknown> = {}) {
    return createMockReq({
        method: 'DELETE',
        ip: '203.0.113.20',
        requestId: 'request-route-clear',
        body: {},
        user: createMockUser({
            id: 'admin-1',
            companyId: 'company-1',
            authzVersion: 'a'.repeat(64),
        }),
        ...overrides,
    } as any);
}

describe('DELETE /demo/clear', () => {
    const originalOverride = process.env.ALLOW_DEMO_CLEAR;

    beforeEach(() => {
        vi.clearAllMocks();
        delete process.env.ALLOW_DEMO_CLEAR;
        mocks.clearDemoData.mockResolvedValue({ affectedUserIds: ['user-b', 'user-a'] });
        mocks.invalidateUserCacheAcrossInstances.mockResolvedValue(undefined);
        mocks.disconnectPersonnelSocketsAcrossInstances.mockResolvedValue(0);
    });

    afterAll(() => {
        if (originalOverride === undefined) delete process.env.ALLOW_DEMO_CLEAR;
        else process.env.ALLOW_DEMO_CLEAR = originalOverride;
    });

    it('passes the authenticated authorization version and request audit context to the service', async () => {
        const req = clearRequest();
        const res = createMockRes();

        await getHandler('delete', '/clear')(req, res);

        expect(mocks.clearDemoData).toHaveBeenCalledWith('company-1', {
            actorId: 'admin-1',
            actorAuthorizationVersion: 'a'.repeat(64),
            ipAddress: '203.0.113.20',
            requestId: 'request-route-clear',
            allowNonTrialTenant: false,
        });
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ success: true, message: 'All demo data cleared.' });
    });

    it('rejects hostile request fields before the destructive clear service', async () => {
        const req = clearRequest({ body: { allowNonTrialTenant: true } });
        const res = createMockRes();

        await runRoute('delete', '/clear', req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
            error: {
                code: 'INVALID_DEMO_CLEAR_REQUEST',
                message: 'Demo clear does not accept request fields',
            },
        });
        expect(mocks.clearDemoData).not.toHaveBeenCalled();
    });

    it('passes only the controlled server-side override', async () => {
        process.env.ALLOW_DEMO_CLEAR = 'true';
        const res = createMockRes();

        await getHandler('delete', '/clear')(clearRequest(), res);

        expect(mocks.clearDemoData.mock.calls[0][1].allowNonTrialTenant).toBe(true);
    });

    it('starts cache and socket propagation only after the clear service resolves', async () => {
        let resolveClear!: (value: { affectedUserIds: string[] }) => void;
        mocks.clearDemoData.mockReturnValue(new Promise((resolve) => {
            resolveClear = resolve;
        }));
        const res = createMockRes();

        const response = getHandler('delete', '/clear')(clearRequest(), res);
        await Promise.resolve();
        expect(mocks.invalidateUserCacheAcrossInstances).not.toHaveBeenCalled();
        expect(mocks.disconnectPersonnelSocketsAcrossInstances).not.toHaveBeenCalled();

        resolveClear({ affectedUserIds: ['user-a'] });
        await response;

        expect(mocks.invalidateUserCacheAcrossInstances).toHaveBeenCalledWith('user-a');
        expect(mocks.disconnectPersonnelSocketsAcrossInstances).toHaveBeenCalledWith(
            'company-1',
            ['user-a'],
            'demo-assignments-cleared',
        );
        expect(res.statusCode).toBe(200);
    });

    it('deduplicates users and uses bounded awaited fanout for every affected user', async () => {
        const userIds = Array.from({ length: 20 }, (_, index) => `user-${String(index).padStart(2, '0')}`);
        mocks.clearDemoData.mockResolvedValue({
            affectedUserIds: [...userIds].reverse().concat(userIds[0]),
        });
        let activeInvalidations = 0;
        let maxActiveInvalidations = 0;
        mocks.invalidateUserCacheAcrossInstances.mockImplementation(async () => {
            activeInvalidations += 1;
            maxActiveInvalidations = Math.max(maxActiveInvalidations, activeInvalidations);
            await new Promise((resolve) => setTimeout(resolve, 1));
            activeInvalidations -= 1;
        });
        const res = createMockRes();

        await getHandler('delete', '/clear')(clearRequest(), res);

        expect(mocks.invalidateUserCacheAcrossInstances).toHaveBeenCalledTimes(20);
        expect(mocks.disconnectPersonnelSocketsAcrossInstances).toHaveBeenCalledTimes(20);
        expect(mocks.disconnectPersonnelSocketsAcrossInstances.mock.calls.map((call) => call[1][0]))
            .toEqual(userIds);
        expect(maxActiveInvalidations).toBeLessThanOrEqual(16);
        expect(res.statusCode).toBe(200);
    });

    it('attempts both effects for every user and returns typed 503 on partial propagation failure', async () => {
        mocks.clearDemoData.mockResolvedValue({ affectedUserIds: ['user-a', 'user-b', 'user-c'] });
        mocks.invalidateUserCacheAcrossInstances.mockImplementation(async (userId: string) => {
            if (userId === 'user-a') throw new Error('cache channel unavailable');
        });
        mocks.disconnectPersonnelSocketsAcrossInstances.mockImplementation(
            async (_companyId: string, [userId]: string[]) => {
                if (userId === 'user-b') throw new Error('socket channel unavailable');
                return 0;
            },
        );
        const res = createMockRes();

        await getHandler('delete', '/clear')(clearRequest(), res);

        expect(mocks.invalidateUserCacheAcrossInstances).toHaveBeenCalledTimes(3);
        expect(mocks.disconnectPersonnelSocketsAcrossInstances).toHaveBeenCalledTimes(3);
        expect(res.statusCode).toBe(503);
        expect(res.body).toEqual({
            error: {
                code: 'DEMO_CLEAR_AUTHORIZATION_PROPAGATION_FAILED',
                message: 'Demo data was cleared but authorization propagation is incomplete',
            },
        });
    });

    it('does no propagation for a zero-user clear', async () => {
        mocks.clearDemoData.mockResolvedValue({ affectedUserIds: [] });
        const res = createMockRes();

        await getHandler('delete', '/clear')(clearRequest(), res);

        expect(mocks.invalidateUserCacheAcrossInstances).not.toHaveBeenCalled();
        expect(mocks.disconnectPersonnelSocketsAcrossInstances).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(200);
    });

    it('preserves typed barrier failures and never reports a false success', async () => {
        mocks.clearDemoData.mockRejectedValue(new HttpError(
            503,
            'AUTHORIZATION_BARRIER_FINALIZATION_FAILED',
            'The access change committed but authorization remains blocked',
        ));
        const res = createMockRes();

        await getHandler('delete', '/clear')(clearRequest(), res);

        expect(res.statusCode).toBe(503);
        expect(res.body).toEqual({
            error: {
                code: 'AUTHORIZATION_BARRIER_FINALIZATION_FAILED',
                message: 'The access change committed but authorization remains blocked',
            },
        });
        expect(mocks.invalidateUserCacheAcrossInstances).not.toHaveBeenCalled();
    });

    it('passes missing and stale authorization versions through to fail-closed service checks', async () => {
        mocks.clearDemoData.mockImplementation(async (_companyId: string, context: any) => {
            if (!context.actorAuthorizationVersion) {
                throw new HttpError(403, 'DEMO_CLEAR_ACTOR_VERSION_REQUIRED', 'Version required');
            }
            throw new HttpError(409, 'DEMO_CLEAR_ACTOR_AUTHORIZATION_STALE', 'Authorization stale');
        });
        const missingRes = createMockRes();
        const staleRes = createMockRes();

        await getHandler('delete', '/clear')(clearRequest({
            user: createMockUser({ companyId: 'company-1', authzVersion: undefined }),
        }), missingRes);
        await getHandler('delete', '/clear')(clearRequest({
            user: createMockUser({ companyId: 'company-1', authzVersion: 'stale' }),
        }), staleRes);

        expect(missingRes.statusCode).toBe(403);
        expect(staleRes.statusCode).toBe(409);
        expect(mocks.invalidateUserCacheAcrossInstances).not.toHaveBeenCalled();
    });

    it('uses the canonical internal error shape without leaking an unexpected exception', async () => {
        mocks.clearDemoData.mockRejectedValue(new Error('database password leaked here'));
        const res = createMockRes();

        await getHandler('delete', '/clear')(clearRequest(), res);

        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: { code: 'DEMO_CLEAR_FAILED', message: 'Failed to clear demo data.' },
        });
        expect(JSON.stringify(res.body)).not.toContain('database password leaked here');
    });

    it('does not trust duck-typed status, code, or secret message fields on a plain error', async () => {
        mocks.clearDemoData.mockRejectedValue(Object.assign(
            new Error('secret database credential leaked here'),
            {
                statusCode: 418,
                code: 'ATTACKER_CONTROLLED_CODE',
            },
        ));
        const res = createMockRes();

        await getHandler('delete', '/clear')(clearRequest(), res);

        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: { code: 'DEMO_CLEAR_FAILED', message: 'Failed to clear demo data.' },
        });
        expect(JSON.stringify(res.body)).not.toMatch(
            /secret database credential|ATTACKER_CONTROLLED_CODE|418/,
        );
    });
});
