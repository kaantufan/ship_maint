import type { Request } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';
import type { MockResponse } from '../__tests__/helpers/mockExpress';

const mocks = vi.hoisted(() => ({
    getTenantPrisma: vi.fn(),
    invalidateUserCache: vi.fn(),
    disconnectPersonnelSockets: vi.fn(),
    clearDemoData: vi.fn(),
    seedDemoData: vi.fn(),
    checkAccountLock: vi.fn(),
    recordLoginAttempt: vi.fn(),
    bcryptCompare: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mocks.getTenantPrisma,
}));
vi.mock('../middleware/auth', () => ({
    invalidateUserCache: mocks.invalidateUserCache,
}));
vi.mock('../socket/socketServer', () => ({
    disconnectPersonnelSockets: mocks.disconnectPersonnelSockets,
}));
vi.mock('../middleware', () => ({
    authenticate: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
    requireRole: vi.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()),
}));
vi.mock('../services/demoSeedService', () => ({
    clearDemoData: mocks.clearDemoData,
    seedDemoData: mocks.seedDemoData,
}));
vi.mock('../services/authService', () => ({
    authService: {
        checkAccountLock: mocks.checkAccountLock,
        recordLoginAttempt: mocks.recordLoginAttempt,
    },
}));
vi.mock('bcryptjs', () => ({
    default: { compare: mocks.bcryptCompare },
}));

import router from './demo';

type DemoRouteHandler = (req: Request, res: MockResponse) => Promise<void> | void;
type DemoRouteLayer = {
    route?: {
        path: string;
        methods: Record<string, boolean>;
        stack: Array<{ handle: DemoRouteHandler }>;
    };
};

function getHandler(method: string, path: string) {
    const expressRouter = router as unknown as { stack: DemoRouteLayer[] };
    const layer = expressRouter.stack.find((candidate) => (
        candidate.route?.path === path && candidate.route.methods[method]
    ));
    if (!layer?.route) throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
    return layer.route.stack[layer.route.stack.length - 1].handle;
}

const ADMIN: NonNullable<Request['user']> = {
    id: 'admin-1',
    email: 'admin@trial.example',
    name: 'Ada Admin',
    role: 'ADMIN',
    companyId: 'company-trial',
};

function createDb(status = 'trial') {
    return {
        company: { findFirst: vi.fn().mockResolvedValue({ status }) },
        user: {
            findFirst: vi.fn().mockResolvedValue({
                id: ADMIN.id,
                email: ADMIN.email,
                name: ADMIN.name,
                passwordHash: '$2a$12$storedhash',
            }),
        },
    };
}

function clearRequest(body: unknown) {
    return createMockReq({
        method: 'DELETE',
        ip: '203.0.113.5',
        body,
        user: ADMIN,
        headers: { 'content-type': 'application/json', 'user-agent': 'vitest' },
    });
}

describe('POST /demo/seed', () => {
    const handler = getHandler('post', '/seed');

    beforeEach(() => {
        vi.clearAllMocks();
        mocks.getTenantPrisma.mockReturnValue({ facility: { count: vi.fn().mockResolvedValue(0) } });
    });

    it('answers 409 when the locked re-check inside the seed finds facilities from a parallel request', async () => {
        mocks.seedDemoData.mockRejectedValue(Object.assign(new Error('Demo data already loaded'), { code: 'DEMO_ALREADY_SEEDED' }));
        const res = createMockRes();

        await handler(createMockReq({ method: 'POST', body: {}, user: ADMIN }), res);

        expect(res.statusCode).toBe(409);
        expect(res.body.error.code).toBe('DEMO_ALREADY_SEEDED');
    });

    it('answers 409 DEMO_ALREADY_SEEDED without seeding when the workspace already has facilities', async () => {
        mocks.getTenantPrisma.mockReturnValue({ facility: { count: vi.fn().mockResolvedValue(2) } });
        const res = createMockRes();

        await handler(createMockReq({ method: 'POST', body: {}, user: ADMIN }), res);

        expect(res.statusCode).toBe(409);
        expect(res.body.error).toEqual({ code: 'DEMO_ALREADY_SEEDED', message: 'Demo data already loaded. Clear existing data first.' });
        expect(mocks.seedDemoData).not.toHaveBeenCalled();
    });

    it.each(['EQUIPMENT_LIMIT_REACHED', 'FACILITY_LIMIT_REACHED'])('answers 403 %s when the demo data does not fit the package', async (code) => {
        mocks.seedDemoData.mockRejectedValue(Object.assign(new Error('limit'), { code }));
        const res = createMockRes();

        await handler(createMockReq({ method: 'POST', body: {}, user: ADMIN }), res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe(code);
    });

    it('keeps unexpected seed failures as 500', async () => {
        mocks.seedDemoData.mockRejectedValue(new Error('boom'));
        const res = createMockRes();

        await handler(createMockReq({ method: 'POST', body: {}, user: ADMIN }), res);

        expect(res.statusCode).toBe(500);
    });
});

describe('DELETE /demo/clear (N-7 step-up)', () => {
    const handler = getHandler('delete', '/clear');
    let db: ReturnType<typeof createDb>;

    beforeEach(() => {
        vi.clearAllMocks();
        db = createDb();
        mocks.getTenantPrisma.mockReturnValue(db);
        mocks.checkAccountLock.mockResolvedValue({ locked: false });
        mocks.recordLoginAttempt.mockResolvedValue(undefined);
        mocks.clearDemoData.mockResolvedValue({ affectedUserIds: ['tech-1'] });
        mocks.bcryptCompare.mockResolvedValue(true);
    });

    it.each([
        ['no body', undefined],
        ['an empty body', {}],
        ['an empty password', { currentPassword: '' }],
        ['a non-string password', { currentPassword: 12345678 }],
        ['an over-long password', { currentPassword: 'x'.repeat(73) }],
    ])('rejects %s before touching data', async (_label, body) => {
        const res = createMockRes();

        await handler(clearRequest(body), res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('CURRENT_PASSWORD_REQUIRED');
        expect(mocks.bcryptCompare).not.toHaveBeenCalled();
        expect(mocks.clearDemoData).not.toHaveBeenCalled();
    });

    it('rejects a wrong password with 403, records a failed attempt, and clears nothing', async () => {
        mocks.bcryptCompare.mockResolvedValue(false);
        const res = createMockRes();

        await handler(clearRequest({ currentPassword: 'WrongPass123' }), res);

        // 403, not 401: the SPA refresh-and-retry interceptor must not fire.
        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('CURRENT_PASSWORD_INVALID');
        expect(mocks.bcryptCompare).toHaveBeenCalledWith('WrongPass123', '$2a$12$storedhash');
        expect(mocks.recordLoginAttempt).toHaveBeenCalledWith(
            ADMIN.email, '203.0.113.5', false, ADMIN.companyId, 'vitest',
        );
        expect(mocks.clearDemoData).not.toHaveBeenCalled();
    });

    it('refuses to act as an unthrottled password oracle once the lockout trips', async () => {
        mocks.checkAccountLock.mockResolvedValue({ locked: true, retryAfterMs: 60_000, scope: 'source' });
        const res = createMockRes();

        await handler(clearRequest({ currentPassword: 'Guess12345' }), res);

        expect(res.statusCode).toBe(429);
        expect(res.body.error.code).toBe('ACCOUNT_LOCKED');
        expect(mocks.checkAccountLock).toHaveBeenCalledWith(ADMIN.email, ADMIN.companyId, '203.0.113.5');
        expect(mocks.bcryptCompare).not.toHaveBeenCalled();
        expect(mocks.clearDemoData).not.toHaveBeenCalled();
    });

    it('fails closed when the account has no password hash', async () => {
        db.user.findFirst.mockResolvedValue({ id: ADMIN.id, email: ADMIN.email, name: ADMIN.name, passwordHash: '' });
        const res = createMockRes();

        await handler(clearRequest({ currentPassword: 'AnyPass123' }), res);

        expect(res.statusCode).toBe(403);
        expect(mocks.clearDemoData).not.toHaveBeenCalled();
    });

    it('keeps the trial-tenant guard ahead of password verification', async () => {
        db = createDb('active');
        mocks.getTenantPrisma.mockReturnValue(db);
        const res = createMockRes();

        await handler(clearRequest({ currentPassword: 'StrongPass123' }), res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('DEMO_CLEAR_NOT_ALLOWED');
        expect(mocks.bcryptCompare).not.toHaveBeenCalled();
        expect(mocks.clearDemoData).not.toHaveBeenCalled();
    });

    it('answers 403 when the trial tenant also holds non-demo facilities', async () => {
        mocks.clearDemoData.mockRejectedValue(Object.assign(new Error('not demo'), { code: 'DEMO_CLEAR_NOT_ALLOWED' }));
        const res = createMockRes();

        await handler(clearRequest({ currentPassword: 'StrongPass123' }), res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('DEMO_CLEAR_NOT_ALLOWED');
        expect(mocks.clearDemoData).toHaveBeenCalledWith(ADMIN.companyId, expect.any(Object), { allowNonDemoData: false });
        expect(mocks.invalidateUserCache).not.toHaveBeenCalled();
    });

    it('lets the operator override clear a non-trial tenant without the demo-only check', async () => {
        db = createDb('active');
        mocks.getTenantPrisma.mockReturnValue(db);
        vi.stubEnv('ALLOW_DEMO_CLEAR', 'true');
        const res = createMockRes();

        try {
            await handler(clearRequest({ currentPassword: 'StrongPass123' }), res);
        } finally {
            vi.unstubAllEnvs();
        }

        expect(res.statusCode).toBe(200);
        expect(mocks.clearDemoData).toHaveBeenCalledWith(ADMIN.companyId, expect.any(Object), { allowNonDemoData: true });
    });

    it('clears demo data after a successful re-authentication and attributes the audit entry', async () => {
        const res = createMockRes();

        await handler(clearRequest({ currentPassword: 'StrongPass123' }), res);

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
        expect(db.user.findFirst).toHaveBeenCalledWith({
            where: { id: ADMIN.id },
            select: { id: true, email: true, name: true, passwordHash: true },
        });
        expect(mocks.clearDemoData).toHaveBeenCalledWith(ADMIN.companyId, {
            userId: ADMIN.id,
            userNameSnapshot: ADMIN.name,
            ipAddress: '203.0.113.5',
            isGodSession: false,
        }, { allowNonDemoData: false });
        expect(mocks.recordLoginAttempt).not.toHaveBeenCalled();
        expect(mocks.invalidateUserCache).toHaveBeenCalledWith('tech-1');
        expect(mocks.disconnectPersonnelSockets).toHaveBeenCalledWith(
            ADMIN.companyId, ['tech-1'], 'demo-assignments-cleared',
        );
    });
});
