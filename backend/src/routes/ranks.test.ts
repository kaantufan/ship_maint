import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { createMockReq, createMockRes } from '../__tests__/helpers';
import { HttpError } from '../utils/errors';

const mocks = vi.hoisted(() => ({
    getTenantPrisma: vi.fn(),
    invalidateUserCacheAcrossInstances: vi.fn(),
    disconnectPersonnelSocketsAcrossInstances: vi.fn(),
    runUsersAuthorizationMutation: vi.fn(),
    beginBarriers: vi.fn(),
    validationResult: vi.fn(() => ({ isEmpty: () => true, array: () => [] })),
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mocks.getTenantPrisma,
}));
vi.mock('../middleware/auth', () => ({
    invalidateUserCacheAcrossInstances: mocks.invalidateUserCacheAcrossInstances,
}));
vi.mock('../socket/socketServer', () => ({
    disconnectPersonnelSocketsAcrossInstances: mocks.disconnectPersonnelSocketsAcrossInstances,
}));
vi.mock('../services/authorizationBarrierService', () => ({
    runUsersAuthorizationMutation: mocks.runUsersAuthorizationMutation,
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

function installBatchBarrierMock() {
    mocks.beginBarriers.mockReset().mockResolvedValue(undefined);
    mocks.runUsersAuthorizationMutation.mockReset().mockImplementation(
        async (db: any, _companyId: string, mutation: any) => db.$transaction(async (tx: any) => {
            const result = await mutation(tx, mocks.beginBarriers);
            return result.value;
        }),
    );
    mocks.invalidateUserCacheAcrossInstances.mockReset().mockResolvedValue(undefined);
    mocks.disconnectPersonnelSocketsAcrossInstances.mockReset().mockResolvedValue(0);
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

type RankMutationCase = {
    label: string;
    method: 'post' | 'put' | 'delete';
    path: '/' | '/:id';
    operation: 'create' | 'update' | 'delete';
};

const rankMutationCases: RankMutationCase[] = [
    { label: 'create', method: 'post', path: '/', operation: 'create' },
    { label: 'update', method: 'put', path: '/:id', operation: 'update' },
    { label: 'delete', method: 'delete', path: '/:id', operation: 'delete' },
];

const rankNameConflictCases = rankMutationCases.filter(
    ({ operation }) => operation === 'create' || operation === 'update',
);

function prismaRankNameConflict(): Prisma.PrismaClientKnownRequestError {
    return new Prisma.PrismaClientKnownRequestError('unique-value-secret', {
        code: 'P2002',
        clientVersion: '5.22.0',
        meta: { target: ['companyId', 'name'] },
    });
}

function rejectRankMutation(
    db: ReturnType<typeof createDb>,
    operation: RankMutationCase['operation'],
    error: unknown,
): void {
    if (operation === 'update') {
        mocks.runUsersAuthorizationMutation.mockRejectedValueOnce(error);
        return;
    }
    db.$transaction.mockRejectedValueOnce(error);
}

describe('rank mutation error containment', () => {
    let db: ReturnType<typeof createDb>;

    beforeEach(() => {
        vi.clearAllMocks();
        db = createDb();
        mocks.getTenantPrisma.mockReturnValue(db);
        installBatchBarrierMock();
    });

    it.each(rankMutationCases)(
        'preserves a genuine typed HttpError for $label',
        async ({ method, path, operation }) => {
            rejectRankMutation(
                db,
                operation,
                new HttpError(503, 'AUTHORIZATION_BARRIER_PREPARATION_FAILED', 'Retry safely'),
            );
            const req = createMockReq({
                user: currentActor(),
                params: { id: 'rank-target' },
                body: { name: 'Rank', level: 6 },
            });
            const res = createMockRes();

            await getHandler(method, path)(req, res);

            expect(res.statusCode).toBe(503);
            expect(res.body).toEqual({
                error: {
                    code: 'AUTHORIZATION_BARRIER_PREPARATION_FAILED',
                    message: 'Retry safely',
                },
            });
        },
    );

    it.each(rankMutationCases)(
        'contains a duck-typed hostile error for $label',
        async ({ method, path, operation }) => {
            rejectRankMutation(db, operation, {
                statusCode: 503,
                code: 'AUTHORIZATION_BARRIER_PREPARATION_FAILED',
                message: 'database-secret-should-not-leak',
            });
            const req = createMockReq({
                user: currentActor(),
                params: { id: 'rank-target' },
                body: { name: 'Rank', level: 6 },
            });
            const res = createMockRes();

            await getHandler(method, path)(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                error: {
                    code: 'RANK_OPERATION_FAILED',
                    message: `Failed to ${operation} rank`,
                },
            });
            expect(JSON.stringify(res.body)).not.toContain('database-secret-should-not-leak');
            expect(JSON.stringify(res.body)).not.toContain('AUTHORIZATION_BARRIER_PREPARATION_FAILED');
        },
    );

    it.each(rankNameConflictCases)(
        'maps a genuine Prisma P2002 to a safe conflict for $label',
        async ({ method, path, operation }) => {
            rejectRankMutation(db, operation, prismaRankNameConflict());
            const req = createMockReq({
                user: currentActor(),
                params: { id: 'rank-target' },
                body: { name: 'Duplicate', level: 6 },
            });
            const res = createMockRes();

            await getHandler(method, path)(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body).toEqual({
                error: {
                    code: 'RANK_NAME_EXISTS',
                    message: 'Rank name already exists',
                },
            });
            expect(JSON.stringify(res.body)).not.toContain('unique-value-secret');
        },
    );

    it.each(rankNameConflictCases)(
        'contains a fake Prisma P2002 for $label',
        async ({ method, path, operation }) => {
            rejectRankMutation(db, operation, Object.assign(
                new Error('fake-p2002-secret'),
                { code: 'P2002' },
            ));
            const req = createMockReq({
                user: currentActor(),
                params: { id: 'rank-target' },
                body: { name: 'Duplicate', level: 6 },
            });
            const res = createMockRes();

            await getHandler(method, path)(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                error: {
                    code: 'RANK_OPERATION_FAILED',
                    message: `Failed to ${operation} rank`,
                },
            });
            expect(JSON.stringify(res.body)).not.toContain('fake-p2002-secret');
        },
    );

    it.each([200, 503.5, 600])(
        'contains a genuine HttpError with invalid status %s',
        async (statusCode) => {
            rejectRankMutation(
                db,
                'update',
                new HttpError(statusCode, 'INVALID_STATUS', 'invalid-status-secret'),
            );
            const req = createMockReq({
                user: currentActor(),
                params: { id: 'rank-target' },
                body: { level: 6 },
            });
            const res = createMockRes();

            await getHandler('put', '/:id')(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                error: {
                    code: 'RANK_OPERATION_FAILED',
                    message: 'Failed to update rank',
                },
            });
            expect(JSON.stringify(res.body)).not.toContain('invalid-status-secret');
        },
    );
});

describe('rank role and capability matrix', () => {
    let db: ReturnType<typeof createDb>;

    beforeEach(() => {
        vi.clearAllMocks();
        db = createDb();
        mocks.getTenantPrisma.mockReturnValue(db);
        installBatchBarrierMock();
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
        installBatchBarrierMock();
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
        expect(mocks.invalidateUserCacheAcrossInstances).toHaveBeenCalledTimes(2);
        expect(mocks.disconnectPersonnelSocketsAcrossInstances).toHaveBeenCalledTimes(2);
        expect(mocks.disconnectPersonnelSocketsAcrossInstances).toHaveBeenNthCalledWith(
            1, 'company-1', ['user-a'], 'rank-authorization-changed',
        );
        expect(mocks.disconnectPersonnelSocketsAcrossInstances).toHaveBeenNthCalledWith(
            2, 'company-1', ['user-b'], 'rank-authorization-changed',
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
        expect(mocks.beginBarriers).not.toHaveBeenCalled();
        expect(mocks.disconnectPersonnelSocketsAcrossInstances).not.toHaveBeenCalled();
    });

    it('does not inspect or barrier assigned users for a name-only update', async () => {
        const updatedAt = new Date('2026-07-14T00:00:00Z');
        const target = { id: 'rank-target', level: 5, updatedAt };
        db.rank.findFirst.mockResolvedValue(target);
        db.rank.update.mockResolvedValue({ ...target, name: 'Renamed' });
        db.user.findMany.mockResolvedValue([{ id: 'assigned-user' }]);
        seedLockedActor(db);
        const req = createMockReq({
            user: currentActor(),
            params: { id: 'rank-target' },
            body: { name: 'Renamed' },
        });
        const res = createMockRes();

        await getHandler('put', '/:id')(req, res);

        expect(res.statusCode).toBe(200);
        expect(db.user.findMany).not.toHaveBeenCalled();
        expect(mocks.beginBarriers).not.toHaveBeenCalled();
        expect(mocks.invalidateUserCacheAcrossInstances).not.toHaveBeenCalled();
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

    it('locks sorted users then ranks then company and prepares barriers before the policy write', async () => {
        const target = {
            id: 'rank-target', level: 5, updatedAt: new Date('2026-07-14T00:00:00Z'),
        };
        db.rank.findFirst.mockResolvedValue(target);
        db.rank.update.mockResolvedValue({ ...target, level: 6 });
        db.user.findMany.mockResolvedValue([
            { id: 'user-b' }, { id: 'user-a' },
        ]);
        seedLockedActor(db);
        const req = createMockReq({
            user: currentActor(),
            params: { id: 'rank-target' },
            body: { level: 6 },
        });
        const res = createMockRes();

        await getHandler('put', '/:id')(req, res);

        expect(res.statusCode).toBe(200);
        const lockSql = db.$queryRaw.mock.calls.map(([query]: any[]) => query.strings.join(' '));
        expect(lockSql[0]).toContain('FROM "users"');
        expect(lockSql[1]).toContain('FROM "ranks"');
        expect(lockSql[2]).toContain('FROM "companies"');
        expect(mocks.beginBarriers).toHaveBeenCalledWith(['user-a', 'user-b']);
        expect(mocks.beginBarriers.mock.invocationCallOrder[0])
            .toBeLessThan(db.rank.update.mock.invocationCallOrder[0]);
        expect(db.rank.update.mock.invocationCallOrder[0])
            .toBeLessThan(db.activityLog.create.mock.invocationCallOrder[0]);
    });

    it('retries a changed rank membership only before preparing barriers', async () => {
        const target = {
            id: 'rank-target', level: 5, updatedAt: new Date('2026-07-14T00:00:00Z'),
        };
        db.rank.findFirst.mockResolvedValue(target);
        db.rank.update.mockResolvedValue({ ...target, level: 6 });
        db.user.findMany
            .mockResolvedValueOnce([{ id: 'user-a' }])
            .mockResolvedValueOnce([{ id: 'user-b' }])
            .mockResolvedValueOnce([{ id: 'user-a' }])
            .mockResolvedValueOnce([{ id: 'user-a' }]);
        const actor = currentActor();
        db.user.findFirst
            .mockResolvedValueOnce({ rankId: actor.rankId })
            .mockResolvedValueOnce(actor)
            .mockResolvedValueOnce({ rankId: actor.rankId })
            .mockResolvedValueOnce(actor);
        const req = createMockReq({
            user: actor,
            params: { id: 'rank-target' },
            body: { level: 6 },
        });
        const res = createMockRes();

        await getHandler('put', '/:id')(req, res);

        expect(res.statusCode).toBe(200);
        expect(mocks.runUsersAuthorizationMutation).toHaveBeenCalledTimes(2);
        expect(mocks.beginBarriers).toHaveBeenCalledOnce();
        expect(db.rank.update).toHaveBeenCalledOnce();
    });

    it('stops after three pre-barrier membership changes without writing', async () => {
        const target = {
            id: 'rank-target', level: 5, updatedAt: new Date('2026-07-14T00:00:00Z'),
        };
        db.rank.findFirst.mockResolvedValue(target);
        db.user.findMany
            .mockResolvedValueOnce([{ id: 'user-a' }])
            .mockResolvedValueOnce([{ id: 'user-b' }])
            .mockResolvedValueOnce([{ id: 'user-a' }])
            .mockResolvedValueOnce([{ id: 'user-b' }])
            .mockResolvedValueOnce([{ id: 'user-a' }])
            .mockResolvedValueOnce([{ id: 'user-b' }]);
        const actor = currentActor();
        for (let attempt = 0; attempt < 3; attempt += 1) {
            db.user.findFirst
                .mockResolvedValueOnce({ rankId: actor.rankId })
                .mockResolvedValueOnce(actor);
        }
        const req = createMockReq({
            user: actor,
            params: { id: 'rank-target' },
            body: { level: 6 },
        });
        const res = createMockRes();

        await getHandler('put', '/:id')(req, res);

        expect(res.statusCode).toBe(409);
        expect(res.body).toEqual({
            error: {
                code: 'RANK_MEMBERSHIP_CHANGED',
                message: 'Rank membership changed; retry the update',
            },
        });
        expect(mocks.beginBarriers).not.toHaveBeenCalled();
        expect(db.rank.update).not.toHaveBeenCalled();
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it('updates an unassigned rank policy without preparing a barrier', async () => {
        const target = {
            id: 'rank-target', level: 5, updatedAt: new Date('2026-07-14T00:00:00Z'),
        };
        db.rank.findFirst.mockResolvedValue(target);
        db.rank.update.mockResolvedValue({ ...target, level: 6 });
        db.user.findMany.mockResolvedValue([]);
        seedLockedActor(db);
        const req = createMockReq({
            user: currentActor(),
            params: { id: 'rank-target' },
            body: { level: 6 },
        });
        const res = createMockRes();

        await getHandler('put', '/:id')(req, res);

        expect(res.statusCode).toBe(200);
        expect(mocks.beginBarriers).not.toHaveBeenCalled();
        expect(db.rank.update).toHaveBeenCalledOnce();
        expect(db.activityLog.create).toHaveBeenCalledOnce();
    });

    it('does not write when barrier preparation fails', async () => {
        const target = {
            id: 'rank-target', level: 5, updatedAt: new Date('2026-07-14T00:00:00Z'),
        };
        db.rank.findFirst.mockResolvedValue(target);
        db.user.findMany.mockResolvedValue([{ id: 'user-a' }]);
        seedLockedActor(db);
        mocks.beginBarriers.mockRejectedValueOnce(new HttpError(
            503,
            'AUTHORIZATION_BARRIER_PREPARATION_FAILED',
            'The access change could not be safely started',
        ));
        const req = createMockReq({
            user: currentActor(),
            params: { id: 'rank-target' },
            body: { level: 6 },
        });
        const res = createMockRes();

        await getHandler('put', '/:id')(req, res);

        expect(res.statusCode).toBe(503);
        expect(db.rank.update).not.toHaveBeenCalled();
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it('attempts cross-instance propagation for every user and reports a committed failure truthfully', async () => {
        const target = {
            id: 'rank-target', level: 5, updatedAt: new Date('2026-07-14T00:00:00Z'),
        };
        db.rank.findFirst.mockResolvedValue(target);
        db.rank.update.mockResolvedValue({ ...target, level: 6 });
        db.user.findMany.mockResolvedValue([{ id: 'user-a' }, { id: 'user-b' }]);
        seedLockedActor(db);
        mocks.invalidateUserCacheAcrossInstances.mockImplementation(async (userId: string) => {
            if (userId === 'user-a') throw new Error('publisher unavailable');
        });
        const req = createMockReq({
            user: currentActor(),
            params: { id: 'rank-target' },
            body: { level: 6 },
        });
        const res = createMockRes();

        await getHandler('put', '/:id')(req, res);

        expect(res.statusCode).toBe(503);
        expect(res.body).toEqual({
            error: {
                code: 'RANK_AUTHORIZATION_PROPAGATION_FAILED',
                message: 'The rank update committed but realtime authorization propagation is incomplete',
            },
        });
        expect(mocks.invalidateUserCacheAcrossInstances).toHaveBeenCalledTimes(2);
        expect(mocks.disconnectPersonnelSocketsAcrossInstances).toHaveBeenCalledTimes(2);
    });

    it('bounds cross-instance propagation concurrency while attempting every affected user', async () => {
        const target = {
            id: 'rank-target', level: 5, updatedAt: new Date('2026-07-14T00:00:00Z'),
        };
        const affectedUsers = Array.from({ length: 50 }, (_, index) => ({
            id: `user-${String(index).padStart(3, '0')}`,
        }));
        db.rank.findFirst.mockResolvedValue(target);
        db.rank.update.mockResolvedValue({ ...target, level: 6 });
        db.user.findMany.mockResolvedValue(affectedUsers);
        seedLockedActor(db);
        let activeInvalidations = 0;
        let maxActiveInvalidations = 0;
        mocks.invalidateUserCacheAcrossInstances.mockImplementation(async () => {
            activeInvalidations += 1;
            maxActiveInvalidations = Math.max(maxActiveInvalidations, activeInvalidations);
            await new Promise((resolve) => setTimeout(resolve, 1));
            activeInvalidations -= 1;
        });
        const req = createMockReq({
            user: currentActor(),
            params: { id: 'rank-target' },
            body: { level: 6 },
        });
        const res = createMockRes();

        await getHandler('put', '/:id')(req, res);

        expect(res.statusCode).toBe(200);
        expect(mocks.invalidateUserCacheAcrossInstances).toHaveBeenCalledTimes(affectedUsers.length);
        expect(mocks.disconnectPersonnelSocketsAcrossInstances).toHaveBeenCalledTimes(affectedUsers.length);
        expect(maxActiveInvalidations).toBeLessThanOrEqual(16);
    });
});
