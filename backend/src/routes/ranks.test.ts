import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const mocks = vi.hoisted(() => ({
    getTenantPrisma: vi.fn(),
    invalidateUserCache: vi.fn(),
    disconnectPersonnelSockets: vi.fn(),
    validationResult: vi.fn(() => ({ isEmpty: () => true, array: () => [] })),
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
    validateRankCreate: [],
    validateRankUpdate: [],
}));
vi.mock('express-validator', () => ({
    validationResult: mocks.validationResult,
}));

import router from './ranks';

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

function createDb() {
    const db: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        $transaction: vi.fn(),
        user: {
            findFirst: vi.fn(),
            findMany: vi.fn().mockResolvedValue([]),
        },
        rank: {
            findMany: vi.fn().mockResolvedValue([]),
            findFirst: vi.fn(),
            create: vi.fn(),
            update: vi.fn(),
            delete: vi.fn(),
        },
        activityLog: { create: vi.fn().mockResolvedValue({}) },
    };
    db.$transaction.mockImplementation((callback: (tx: any) => unknown) => callback(db));
    return db;
}

function currentActor(overrides: Record<string, unknown> = {}): any {
    return {
        id: 'actor-1',
        companyId: 'company-1',
        name: 'Current Actor',
        role: 'TECHNICIAN',
        email: 'actor@example.com',
        passwordHash: 'hashed-password',
        invitedById: 'admin-1',
        status: 'APPROVED',
        isActive: true,
        emailVerified: true,
        deletedAt: null,
        mobileDeletionRequestedAt: null,
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        updatedAt: new Date('2026-07-14T00:00:00.123Z'),
        rankId: 'rank-actor',
        rank: {
            level: 1,
            maxManageableLevel: 10,
            permissions: ['RANK_ASSIGN'],
            canCreateRanks: true,
            canManagePersonnel: false,
            canApprove: false,
            canAssignPermissions: false,
            updatedAt: new Date('2026-07-14T00:00:00.123Z'),
        },
        company: {
            isActive: true,
            status: 'active',
            subscriptionEndDate: null,
            trialEndsAt: null,
        },
        ...overrides,
    };
}

function seedLockedActor(db: any, actor = currentActor()) {
    db.user.findFirst
        .mockResolvedValueOnce({ rankId: actor.rankId })
        .mockResolvedValueOnce(actor);
}

describe('rank role and capability matrix', () => {
    let db: ReturnType<typeof createDb>;

    beforeEach(() => {
        vi.clearAllMocks();
        db = createDb();
        mocks.getTenantPrisma.mockReturnValue(db);
    });

    it.each([
        ['SUPER_ADMIN', false],
        ['ADMIN', false],
        ['MANAGER', true],
        ['TECHNICIAN', true],
    ])('allows %s with the required capability state', (role, canCreateRanks) => {
        const middleware = getRouteHandlers('post', '/')[1];
        const req = createMockReq({
            user: currentActor({
                role,
                rank: role === 'ADMIN' || role === 'SUPER_ADMIN'
                    ? null
                    : { ...currentActor().rank, canCreateRanks },
            }),
        });
        const res = createMockRes();
        const next = vi.fn();

        middleware(req, res, next);

        expect(next).toHaveBeenCalledOnce();
        expect(res.statusCode).toBe(200);
    });

    it.each([
        ['MANAGER', false],
        ['TECHNICIAN', false],
        ['VIEWER', true],
        ['REQUESTER', true],
    ])('denies %s even when an invalid capability combination is presented', (role, canCreateRanks) => {
        const middleware = getRouteHandlers('post', '/')[1];
        const req = createMockReq({
            user: currentActor({
                role,
                rank: { ...currentActor().rank, canCreateRanks },
            }),
        });
        const res = createMockRes();
        const next = vi.fn();

        middleware(req, res, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({ success: false, error: 'Insufficient permissions' });
    });

    it.each(['VIEWER', 'REQUESTER'])('blocks %s from rank authorization metadata', (role) => {
        const middleware = getRouteHandlers('get', '/')[1];
        const req = createMockReq({
            user: currentActor({
                role,
                rank: { ...currentActor().rank, canCreateRanks: true },
            }),
        });
        const res = createMockRes();
        const next = vi.fn();

        middleware(req, res, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(db.rank.findMany).not.toHaveBeenCalled();
    });

    it('allows a MANAGER through the locked create re-check when canCreateRanks remains true', async () => {
        const manager = currentActor({ role: 'MANAGER' });
        seedLockedActor(db, manager);
        db.rank.create.mockResolvedValue({ id: 'rank-new', name: 'Shift Lead', level: 5 });
        const req = createMockReq({
            user: manager,
            body: { name: 'Shift Lead', level: 5, permissions: ['RANK_ASSIGN'] },
        });
        const res = createMockRes();

        await getHandler('post', '/')(req, res);

        expect(res.statusCode).toBe(201);
        expect(db.rank.create).toHaveBeenCalledOnce();
    });

    it('gives a locked SUPER_ADMIN the same create and cascade bypass as ADMIN', async () => {
        const superAdmin = currentActor({ role: 'SUPER_ADMIN', rankId: null, rank: null });
        seedLockedActor(db, superAdmin);
        db.rank.create.mockResolvedValue({ id: 'rank-new', name: 'Executive', level: 1 });
        const req = createMockReq({
            user: superAdmin,
            body: {
                name: 'Executive',
                level: 1,
                canApprove: true,
                permissions: ['PERMISSION_NOT_HELD_BY_ACTOR'],
            },
        });
        const res = createMockRes();

        await getHandler('post', '/')(req, res);

        expect(res.statusCode).toBe(201);
        expect(db.rank.create).toHaveBeenCalledOnce();
    });

    it('gives a locked SUPER_ADMIN the same delete authorization as ADMIN', async () => {
        const superAdmin = currentActor({ role: 'SUPER_ADMIN', rankId: null, rank: null });
        seedLockedActor(db, superAdmin);
        db.rank.findFirst.mockResolvedValue({
            id: 'rank-target', level: 5, _count: { users: 0 },
        });
        const req = createMockReq({
            user: superAdmin,
            params: { id: 'rank-target' },
        });
        const res = createMockRes();

        await getHandler('delete', '/:id')(req, res);

        expect(res.statusCode).toBe(200);
        expect(db.rank.delete).toHaveBeenCalledWith({ where: { id: 'rank-target' } });
    });

    it.each(['VIEWER', 'REQUESTER'])('denies a locked %s actor with a forged rank capability', async (role) => {
        const forgedActor = currentActor({ role });
        seedLockedActor(db, forgedActor);
        const req = createMockReq({
            user: forgedActor,
            body: { name: 'Forged Rank', level: 5, permissions: [] },
        });
        const res = createMockRes();

        await getHandler('post', '/')(req, res);

        expect(res.statusCode).toBe(403);
        expect(db.rank.create).not.toHaveBeenCalled();
    });
});

describe('rank mutation authorization locking', () => {
    let db: ReturnType<typeof createDb>;

    beforeEach(() => {
        vi.clearAllMocks();
        db = createDb();
        mocks.getTenantPrisma.mockReturnValue(db);
    });

    it('denies update when canCreateRanks was revoked after middleware authorization', async () => {
        const target = {
            id: 'rank-target', level: 5, updatedAt: new Date('2026-07-14T00:00:00Z'),
        };
        db.rank.findFirst.mockResolvedValue(target);
        seedLockedActor(db, currentActor({
            rank: { ...currentActor().rank, canCreateRanks: false },
        }));

        const req = createMockReq({
            user: currentActor(),
            params: { id: 'rank-target' },
            body: { level: 6 },
        });
        const res = createMockRes();

        await getHandler('put', '/:id')(req, res);

        expect(res.statusCode).toBe(403);
        expect(db.rank.update).not.toHaveBeenCalled();
        // Actor row + company authorization state + actor/target rank rows.
        expect(db.$queryRaw).toHaveBeenCalledTimes(3);
    });

    it('invalidates every dependent user after a locked policy update', async () => {
        const target = {
            id: 'rank-target', level: 5, updatedAt: new Date('2026-07-14T00:00:00Z'),
        };
        db.rank.findFirst.mockResolvedValue(target);
        db.rank.update.mockResolvedValue({ ...target, level: 6 });
        db.user.findMany.mockResolvedValue([{ id: 'user-a' }, { id: 'user-b' }]);
        seedLockedActor(db);

        const req = createMockReq({
            user: currentActor(),
            params: { id: 'rank-target' },
            body: { level: 6, permissions: ['RANK_ASSIGN'] },
        });
        const res = createMockRes();

        await getHandler('put', '/:id')(req, res);

        expect(res.statusCode).toBe(200);
        expect(mocks.invalidateUserCache).toHaveBeenCalledTimes(2);
        expect(mocks.disconnectPersonnelSockets).toHaveBeenCalledWith(
            'company-1',
            ['user-a', 'user-b'],
            'rank-authorization-changed',
        );
    });

    it('preserves rank authorization revision for a name-only update', async () => {
        const updatedAt = new Date('2026-07-14T00:00:00Z');
        const target = { id: 'rank-target', level: 5, updatedAt };
        db.rank.findFirst.mockResolvedValue(target);
        db.rank.update.mockResolvedValue({ ...target, name: 'Renamed' });
        seedLockedActor(db);

        const req = createMockReq({
            user: currentActor(),
            params: { id: 'rank-target' },
            body: { name: 'Renamed' },
        });
        const res = createMockRes();

        await getHandler('put', '/:id')(req, res);

        expect(res.statusCode).toBe(200);
        expect(db.rank.update).toHaveBeenCalledWith({
            where: { id: 'rank-target' },
            data: { name: 'Renamed', updatedAt },
        });
        expect(mocks.disconnectPersonnelSockets).not.toHaveBeenCalled();
    });

    it('denies delete after an ADMIN actor is concurrently demoted', async () => {
        db.rank.findFirst.mockResolvedValue({
            id: 'rank-target', level: 5, _count: { users: 0 },
        });
        seedLockedActor(db, currentActor());
        const req = createMockReq({
            user: { ...currentActor(), role: 'ADMIN', rank: null },
            params: { id: 'rank-target' },
        });
        const res = createMockRes();

        await getHandler('delete', '/:id')(req, res);

        expect(res.statusCode).toBe(403);
        expect(db.rank.delete).not.toHaveBeenCalled();
    });

    it('denies a rank mutation when the locked tenant becomes suspended', async () => {
        const actor = currentActor({
            role: 'ADMIN',
            rankId: null,
            rank: null,
            company: {
                isActive: true,
                status: 'suspended',
                subscriptionEndDate: null,
                trialEndsAt: null,
            },
        });
        seedLockedActor(db, actor);
        const req = createMockReq({
            user: currentActor({ role: 'ADMIN', rankId: null, rank: null }),
            body: { name: 'Must Not Exist', level: 4 },
        });
        const res = createMockRes();

        await getHandler('post', '/')(req, res);

        expect(res.statusCode).toBe(403);
        expect(db.rank.create).not.toHaveBeenCalled();
        expect(db.$queryRaw).toHaveBeenCalledTimes(2);
    });
});

describe('rank refusal codes for the translated client message', () => {
    let db: ReturnType<typeof createDb>;

    beforeEach(() => {
        vi.clearAllMocks();
        db = createDb();
        mocks.getTenantPrisma.mockReturnValue(db);
    });

    it('answers a rank that still has users with 400 RANK_IN_USE', async () => {
        const admin = currentActor({ role: 'ADMIN', rankId: null, rank: null });
        seedLockedActor(db, admin);
        db.rank.findFirst.mockResolvedValue({ id: 'rank-target', level: 5, _count: { users: 2 } });
        const res = createMockRes();

        await getHandler('delete', '/:id')(createMockReq({ user: admin, params: { id: 'rank-target' } }), res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toEqual({ code: 'RANK_IN_USE', message: 'Cannot delete: rank is assigned to users' });
        expect(db.rank.delete).not.toHaveBeenCalled();
    });

    it('answers an unknown rank with 404 NOT_FOUND', async () => {
        const admin = currentActor({ role: 'ADMIN', rankId: null, rank: null });
        seedLockedActor(db, admin);
        db.rank.findFirst.mockResolvedValue(null);
        const res = createMockRes();

        await getHandler('delete', '/:id')(createMockReq({ user: admin, params: { id: 'rank-x' } }), res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error).toEqual({ code: 'NOT_FOUND', message: 'Rank not found' });
    });

    it('answers a duplicate rank name with 400 NAME_ALREADY_EXISTS', async () => {
        const admin = currentActor({ role: 'ADMIN', rankId: null, rank: null });
        seedLockedActor(db, admin);
        db.rank.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));
        const res = createMockRes();

        await getHandler('post', '/')(createMockReq({ user: admin, body: { name: 'Bosun', level: 5 } }), res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toEqual({ code: 'NAME_ALREADY_EXISTS', message: 'Rank name already exists' });
    });

    it.each([
        [{ name: 'Approver', level: 5, canApprove: true }, 'RANK_APPROVAL_ADMIN_ONLY'],
        [{ name: 'Wide', level: 5, permissions: ['WORK_ORDER_MANAGE'] }, 'RANK_PERMISSION_FORBIDDEN'],
    ])('answers a manager rank grant beyond their own with 403 %s', async (body, code) => {
        const manager = currentActor({ role: 'MANAGER' });
        seedLockedActor(db, manager);
        const res = createMockRes();

        await getHandler('post', '/')(createMockReq({ user: manager, body }), res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe(code);
        expect(db.rank.create).not.toHaveBeenCalled();
    });
});
