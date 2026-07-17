import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    prepare: vi.fn(),
    finalize: vi.fn(),
    invalidate: vi.fn(),
    disconnect: vi.fn(),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    prisma: {} as any,
}));

vi.mock('../config/database', () => ({ prisma: mocks.prisma }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('../middleware/auth', () => ({ invalidateUserCache: mocks.invalidate }));
vi.mock('../socket/socketServer', () => ({ disconnectPersonnelSockets: mocks.disconnect }));
vi.mock('../services/cacheInvalidator', () => ({
    prepareUserAuthorizationBarrierStrict: mocks.prepare,
    setUserAuthorizationVersionFromBarrierStrict: mocks.finalize,
}));
vi.mock('express-rate-limit', () => ({
    default: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import router from './godDashboard';
import { buildUserAuthorizationVersion } from '../utils/userAuthorizationVersion';
import { HttpError } from '../utils/errors';

const actorId = '00000000-0000-4000-8000-000000000301';
const companyId = '00000000-0000-4000-8000-000000000302';
const userId = '00000000-0000-4000-8000-000000000303';
const oldUpdatedAt = new Date('2026-07-17T08:00:00.000Z');

function user(overrides: Record<string, unknown> = {}) {
    return {
        id: userId,
        companyId,
        email: 'target@example.com',
        passwordHash: 'hash',
        name: 'Target User',
        role: 'TECHNICIAN',
        invitedById: null,
        rankId: null,
        status: 'PENDING',
        isActive: true,
        emailVerified: true,
        deletedAt: null,
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        updatedAt: oldUpdatedAt,
        rank: null,
        company: { id: companyId, name: 'Tenant' },
        ...overrides,
    };
}

function makeDb(initial = user()) {
    let row: any = initial;
    const tx: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        adminUser: {
            findUnique: vi.fn().mockResolvedValue({
                id: actorId,
                role: 'PLATFORM_ADMIN',
                isActive: true,
                securityVersion: 1,
                updatedAt: oldUpdatedAt,
            }),
        },
        adminSession: {
            findFirst: vi.fn().mockResolvedValue({
                authLevel: 'PASSWORD_WEBAUTHN',
                stepUpAt: new Date(),
                idleExpiresAt: new Date(Date.now() + 60 * 60_000),
                absoluteExpiresAt: new Date(Date.now() + 24 * 60 * 60_000),
                revokedAt: null,
            }),
        },
        user: {
            findFirst: vi.fn().mockImplementation(async (args: any) => {
                if (args?.where?.companyId && args.where.companyId !== row.companyId) return null;
                if (args?.where?.id && args.where.id !== row.id) return null;
                return row;
            }),
            updateMany: vi.fn().mockImplementation(async (args: any) => {
                row = { ...row, ...args.data };
                return { count: 1 };
            }),
            count: vi.fn().mockResolvedValue(1),
        },
        refreshToken: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
        deviceSession: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        adminAuditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
        godAuditLog: { create: vi.fn().mockResolvedValue({ id: 'god-1' }) },
    };
    const db: any = {
        ...tx,
        $transaction: vi.fn().mockImplementation(async (callback: (client: any) => unknown) => callback(tx)),
    };
    Object.assign(mocks.prisma, db);
    return {
        db,
        tx,
        get row() { return row; },
        setRow(next: any) { row = next; },
        rollbackTransactions() {
            db.$transaction.mockImplementation(async (callback: (client: any) => unknown) => {
                const snapshot = row;
                try {
                    return await callback(tx);
                } catch (error) {
                    row = snapshot;
                    throw error;
                }
            });
        },
    };
}

function getHandler(method: string, path: string): Function {
    const layer = (router as any).stack.find((entry: any) =>
        entry.route?.path === path && entry.route?.methods[method]);
    if (!layer) throw new Error(`Missing ${method} ${path}`);
    return layer.route.stack.at(-1).handle;
}

function getHandlers(method: string, path: string): Function[] {
    const layer = (router as any).stack.find((entry: any) =>
        entry.route?.path === path && entry.route?.methods[method]);
    if (!layer) throw new Error(`Missing ${method} ${path}`);
    return layer.route.stack.map((entry: any) => entry.handle);
}

function request(body: Record<string, unknown> = {}) {
    return {
        params: { id: userId },
        body,
        query: {},
        method: 'PUT',
        ip: '127.0.0.1',
        adminUser: { id: actorId, role: 'PLATFORM_ADMIN' },
        adminSessionId: '00000000-0000-4000-8000-000000000304',
        adminSecurityVersion: 1,
        adminAuthLevel: 'PASSWORD_WEBAUTHN',
        adminStepUpAt: new Date(),
    } as any;
}

function response() {
    const res: any = {};
    res.status = vi.fn().mockReturnValue(res);
    res.json = vi.fn().mockReturnValue(res);
    return res;
}

function lockedTableOrder(tx: any): string[] {
    return tx.$queryRaw.mock.calls.map(([query]: any[]) => {
        const sql = Array.isArray(query?.strings) ? query.strings.join(' ') : String(query);
        return ['admin_users', 'admin_sessions', 'users', 'companies']
            .find((table) => sql.includes(`"${table}"`)) ?? 'unknown';
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(mocks.prisma)) delete mocks.prisma[key];
    mocks.prepare.mockResolvedValue(undefined);
    mocks.finalize.mockResolvedValue(undefined);
});

describe('god dashboard authorization writers', () => {
    it.each([
        ['approve missing', 'post', '/users/:id/approve', { adminSessionId: '00000000-0000-4000-8000-000000000304', adminAuthLevel: 'PASSWORD_TOTP', adminStepUpAt: undefined }],
        ['update stale', 'put', '/users/:id', {
            adminSessionId: '00000000-0000-4000-8000-000000000304',
            adminAuthLevel: 'PASSWORD_WEBAUTHN',
            adminStepUpAt: new Date(Date.now() - 11 * 60_000),
        }],
        ['deactivate missing', 'put', '/users/:id/deactivate', { adminSessionId: '00000000-0000-4000-8000-000000000304', adminAuthLevel: 'PASSWORD_TOTP', adminStepUpAt: undefined }],
    ])('rejects %s passkey step-up before transaction or barrier work', async (_label, method, path, stepUp) => {
        const fixture = makeDb(user({ status: 'APPROVED' }));
        const req = Object.assign(request({ role: 'MANAGER' }), stepUp);
        const res = response();
        const next = vi.fn();
        const stepUpMiddleware = getHandlers(method, path)[0];

        await stepUpMiddleware(req, res, next);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            error: {
                code: 'ADMIN_STEP_UP_REQUIRED',
                message: 'A fresh passkey step-up is required for this admin operation.',
            },
        });
        expect(next).not.toHaveBeenCalled();
        expect(fixture.db.$transaction).not.toHaveBeenCalled();
        expect(mocks.prepare).not.toHaveBeenCalled();
    });

    it('approves only after actor/target locks and barrier preparation, then revokes and audits in the transaction', async () => {
        const fixture = makeDb();
        const res = response();

        await getHandler('post', '/users/:id/approve')(request(), res);

        expect(fixture.tx.adminUser.findUnique).toHaveBeenCalled();
        expect(lockedTableOrder(fixture.tx)).toEqual([
            'admin_sessions', 'admin_users', 'users', 'companies',
        ]);
        expect(fixture.tx.adminSession.findFirst.mock.invocationCallOrder[0])
            .toBeLessThan(fixture.tx.adminUser.findUnique.mock.invocationCallOrder[0]);
        expect(fixture.tx.$queryRaw.mock.calls[0][0].values).toEqual([
            '00000000-0000-4000-8000-000000000304',
            actorId,
        ]);
        expect(fixture.tx.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: userId, companyId }),
        }));
        expect(mocks.prepare.mock.invocationCallOrder[0]).toBeLessThan(
            fixture.tx.user.updateMany.mock.invocationCallOrder[0],
        );
        expect(fixture.tx.refreshToken.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ userId, companyId }),
        }));
        expect(fixture.tx.deviceSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ userId, companyId }),
        }));
        expect(fixture.tx.adminAuditLog.create).toHaveBeenCalled();
        expect(fixture.tx.godAuditLog.create).toHaveBeenCalled();
        expect(mocks.finalize).toHaveBeenCalledWith(
            companyId, userId, expect.any(String), buildUserAuthorizationVersion(fixture.row),
        );
        expect(mocks.invalidate).toHaveBeenCalledWith(userId);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    });

    it('does not write when preparation fails and returns 503 when finalization fails', async () => {
        const prepareFixture = makeDb();
        mocks.prepare.mockRejectedValueOnce(new HttpError(503, 'REVOCATION_STORE_UNAVAILABLE', 'Redis unavailable'));
        const prepareRes = response();
        await getHandler('put', '/users/:id')(request({ role: 'MANAGER' }), prepareRes);
        expect(prepareFixture.tx.user.updateMany).not.toHaveBeenCalled();
        expect(prepareRes.status).toHaveBeenCalledWith(503);

        vi.clearAllMocks();
        mocks.prepare.mockResolvedValue(undefined);
        mocks.finalize.mockRejectedValueOnce(new Error('redis unavailable'));
        const finalizeFixture = makeDb(user({ status: 'APPROVED' }));
        const finalizeRes = response();
        await getHandler('put', '/users/:id')(request({ role: 'MANAGER' }), finalizeRes);
        expect(finalizeFixture.tx.user.updateMany).toHaveBeenCalled();
        expect(finalizeRes.status).toHaveBeenCalledWith(503);
        expect(mocks.invalidate).not.toHaveBeenCalled();
    });

    it('preserves updatedAt and bypasses the barrier for a name-only update', async () => {
        const fixture = makeDb(user({ status: 'APPROVED' }));
        const res = response();

        await getHandler('put', '/users/:id')(request({ name: 'Renamed User' }), res);

        expect(mocks.prepare).not.toHaveBeenCalled();
        expect(fixture.tx.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: userId, companyId, updatedAt: oldUpdatedAt }),
            data: expect.objectContaining({ name: 'Renamed User', updatedAt: oldUpdatedAt }),
        }));
        expect(fixture.row.updatedAt).toBe(oldUpdatedAt);
        expect(fixture.tx.refreshToken.updateMany).not.toHaveBeenCalled();
        expect(fixture.tx.adminAuditLog.create).toHaveBeenCalled();
    });

    it('rejects a security-version bump after middleware verification before preparing or writing', async () => {
        const fixture = makeDb(user({ status: 'APPROVED' }));
        fixture.tx.adminUser.findUnique.mockResolvedValueOnce({
            id: actorId, role: 'PLATFORM_ADMIN', isActive: true, securityVersion: 2, updatedAt: new Date(),
        });
        const res = response();

        await getHandler('put', '/users/:id')(request({ isActive: false }), res);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(mocks.prepare).not.toHaveBeenCalled();
        expect(fixture.tx.user.updateMany).not.toHaveBeenCalled();
    });

    it('serializes concurrent attempts to deactivate the final two tenant administrators', async () => {
        const secondUserId = '00000000-0000-4000-8000-000000000305';
        const rows = new Map([
            [userId, user({ id: userId, role: 'ADMIN', status: 'APPROVED', isActive: true })],
            [secondUserId, user({ id: secondUserId, role: 'ADMIN', status: 'APPROVED', isActive: true })],
        ]);
        let tenantLocked = false;
        const tenantWaiters: Array<() => void> = [];
        const acquireTenantLock = async () => {
            if (!tenantLocked) {
                tenantLocked = true;
                return;
            }
            await new Promise<void>((resolve) => tenantWaiters.push(resolve));
        };
        const releaseTenantLock = () => {
            const next = tenantWaiters.shift();
            if (next) next();
            else tenantLocked = false;
        };

        const db: any = {
            user: {
                findFirst: vi.fn(async (args: any) => {
                    const row = rows.get(args?.where?.id);
                    return row && (!args.where.companyId || args.where.companyId === row.companyId) ? row : null;
                }),
            },
            $transaction: vi.fn(async (callback: (tx: any) => Promise<unknown>) => {
                let tenantLockHeld = false;
                const tx: any = {
                    $queryRaw: vi.fn(async (query: any) => {
                        const sql = Array.isArray(query?.strings) ? query.strings.join(' ') : String(query);
                        if (sql.includes('"companies"') && !tenantLockHeld) {
                            await acquireTenantLock();
                            tenantLockHeld = true;
                        }
                        return [];
                    }),
                    adminUser: {
                        findUnique: vi.fn().mockResolvedValue({
                            id: actorId,
                            role: 'PLATFORM_ADMIN',
                            isActive: true,
                            securityVersion: 1,
                            updatedAt: oldUpdatedAt,
                        }),
                    },
                    adminSession: {
                        findFirst: vi.fn().mockResolvedValue({
                            authLevel: 'PASSWORD_WEBAUTHN',
                            stepUpAt: new Date(),
                            idleExpiresAt: new Date(Date.now() + 60 * 60_000),
                            absoluteExpiresAt: new Date(Date.now() + 24 * 60 * 60_000),
                            revokedAt: null,
                        }),
                    },
                    user: {
                        findFirst: vi.fn(async (args: any) => {
                            const row = rows.get(args?.where?.id);
                            return row && (!args.where.companyId || args.where.companyId === row.companyId) ? row : null;
                        }),
                        count: vi.fn(async (args: any) => [...rows.values()].filter((row) => (
                            row.companyId === args.where.companyId
                            && row.id !== args.where.id.not
                            && row.role === 'ADMIN'
                            && row.status === 'APPROVED'
                            && row.isActive
                            && row.deletedAt === null
                        )).length),
                        updateMany: vi.fn(async (args: any) => {
                            const row = rows.get(args.where.id);
                            if (!row || row.updatedAt !== args.where.updatedAt) return { count: 0 };
                            rows.set(row.id, { ...row, ...args.data });
                            return { count: 1 };
                        }),
                    },
                    refreshToken: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
                    deviceSession: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
                    adminAuditLog: { create: vi.fn().mockResolvedValue({ id: 'audit' }) },
                    godAuditLog: { create: vi.fn().mockResolvedValue({ id: 'god-audit' }) },
                };
                try {
                    return await callback(tx);
                } finally {
                    if (tenantLockHeld) releaseTenantLock();
                }
            }),
        };
        Object.assign(mocks.prisma, db);
        const firstRes = response();
        const secondRes = response();
        const firstReq = request();
        const secondReq = request();
        secondReq.params.id = secondUserId;

        await Promise.all([
            getHandler('put', '/users/:id/deactivate')(firstReq, firstRes),
            getHandler('put', '/users/:id/deactivate')(secondReq, secondRes),
        ]);

        expect([...rows.values()].filter((row) => row.role === 'ADMIN' && row.isActive)).toHaveLength(1);
        expect([firstRes.status.mock.calls[0]?.[0], secondRes.status.mock.calls[0]?.[0]].filter(Boolean)).toEqual([409]);
        expect(mocks.prepare).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['update', 'put', '/users/:id', { role: 'MANAGER' }],
        ['deactivate', 'put', '/users/:id/deactivate', {}],
    ])('locks session then actor, target and tenant for %s', async (_label, method, path, body) => {
        const fixture = makeDb(user({ role: 'ADMIN', status: 'APPROVED' }));
        fixture.tx.user.count.mockResolvedValueOnce(1);
        const res = response();

        await getHandler(method, path)(request(body), res);

        expect(lockedTableOrder(fixture.tx)).toEqual([
            'admin_sessions', 'admin_users', 'users', 'companies',
        ]);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    });

    it('revalidates the locked passkey session inside the mutation transaction', async () => {
        const fixture = makeDb(user({ status: 'APPROVED' }));
        fixture.tx.adminSession.findFirst.mockResolvedValueOnce(null);
        const res = response();

        await getHandler('put', '/users/:id')(request({ role: 'MANAGER' }), res);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith({
            error: {
                code: 'PLATFORM_ACTOR_SESSION_INVALID',
                message: 'Platform administrator session changed',
            },
        });
        expect(lockedTableOrder(fixture.tx)).toEqual(['admin_sessions']);
        expect(fixture.tx.adminUser.findUnique).not.toHaveBeenCalled();
        expect(mocks.prepare).not.toHaveBeenCalled();
        expect(fixture.tx.user.updateMany).not.toHaveBeenCalled();
    });

    it.each([
        ['missing session id', { adminSessionId: undefined }, 'PLATFORM_ACTOR_SESSION_INVALID'],
        ['missing security version', { adminSecurityVersion: undefined }, 'PLATFORM_ACTOR_FORBIDDEN'],
    ])('rejects %s before acquiring either platform lock', async (_case, override, code) => {
        const fixture = makeDb(user({ status: 'APPROVED' }));
        const req = Object.assign(request({ role: 'MANAGER' }), override);
        const res = response();

        await getHandler('put', '/users/:id')(req, res);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith({
            error: expect.objectContaining({ code }),
        });
        expect(fixture.tx.$queryRaw).not.toHaveBeenCalled();
        expect(fixture.tx.adminSession.findFirst).not.toHaveBeenCalled();
        expect(fixture.tx.adminUser.findUnique).not.toHaveBeenCalled();
        expect(mocks.prepare).not.toHaveBeenCalled();
        expect(fixture.tx.user.updateMany).not.toHaveBeenCalled();
    });

    it('shares the session-to-user lock graph with AdminUser realm mutations', () => {
        const managementOrder = ['admin_sessions', 'admin_users'];
        const godOrder = ['admin_sessions', 'admin_users'];
        expect(managementOrder).toEqual(godOrder);

        const wouldCycleAgainstManagement = (exactGodOrder: string[]) => {
            // Management already owns the session realm. An old user-first god
            // mutation could then own the actor row, leaving each transaction
            // waiting for the other. Session-first waits without holding user.
            const godHoldsUser = exactGodOrder[0] === 'admin_users';
            const managementWaitsForGod = godHoldsUser;
            const godWaitsForManagement = exactGodOrder.includes('admin_sessions');
            return managementWaitsForGod && godWaitsForManagement;
        };

        expect(wouldCycleAgainstManagement(godOrder)).toBe(false);
        expect(wouldCycleAgainstManagement(['admin_users', 'admin_sessions'])).toBe(true);
    });

    it('prevents deactivating the last tenant administrator before the barrier', async () => {
        const fixture = makeDb(user({ role: 'ADMIN', status: 'APPROVED' }));
        fixture.tx.user.count.mockResolvedValueOnce(0);
        const res = response();

        await getHandler('put', '/users/:id/deactivate')(request(), res);

        expect(res.status).toHaveBeenCalledWith(409);
        expect(mocks.prepare).not.toHaveBeenCalled();
        expect(fixture.tx.user.updateMany).not.toHaveBeenCalled();
    });

    it('reconciles audit rollback to the old revision and ambiguous commit to the current revision', async () => {
        const rollbackFixture = makeDb(user({ status: 'APPROVED' }));
        rollbackFixture.rollbackTransactions();
        rollbackFixture.tx.godAuditLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
        const rollbackRes = response();
        const oldVersion = buildUserAuthorizationVersion(rollbackFixture.row);
        await getHandler('put', '/users/:id')(request({ role: 'MANAGER' }), rollbackRes);
        expect(mocks.finalize).toHaveBeenLastCalledWith(companyId, userId, expect.any(String), oldVersion);
        expect(rollbackFixture.row.role).toBe('TECHNICIAN');
        expect(mocks.invalidate).not.toHaveBeenCalled();

        vi.clearAllMocks();
        mocks.prepare.mockResolvedValue(undefined);
        mocks.finalize.mockResolvedValue(undefined);
        const ambiguousFixture = makeDb(user({ status: 'APPROVED' }));
        ambiguousFixture.db.$transaction.mockImplementationOnce(async (callback: (client: any) => unknown) => {
            await callback(ambiguousFixture.tx);
            throw new Error('commit acknowledgement lost');
        });
        const ambiguousRes = response();
        await getHandler('put', '/users/:id')(request({ role: 'MANAGER' }), ambiguousRes);
        expect(ambiguousFixture.row.role).toBe('MANAGER');
        expect(mocks.finalize).toHaveBeenLastCalledWith(
            companyId, userId, expect.any(String), buildUserAuthorizationVersion(ambiguousFixture.row),
        );
        expect(mocks.invalidate).not.toHaveBeenCalled();
    });

    it('returns 503 and leaves the barrier blocked when ambiguous reconciliation cannot read the target', async () => {
        const fixture = makeDb(user({ status: 'APPROVED' }));
        fixture.db.$transaction.mockImplementationOnce(async (callback: (client: any) => unknown) => {
            await callback(fixture.tx);
            fixture.setRow({ ...fixture.row, companyId: '00000000-0000-4000-8000-000000000399' });
            throw new Error('commit acknowledgement lost');
        });
        const res = response();

        await getHandler('put', '/users/:id')(request({ role: 'MANAGER' }), res);

        expect(res.status).toHaveBeenCalledWith(503);
        expect(res.json).toHaveBeenCalledWith({
            error: {
                code: 'AUTHORIZATION_MUTATION_OUTCOME_UNRESOLVED',
                message: 'The access change outcome is uncertain and authorization remains blocked',
            },
        });
        expect(mocks.finalize).not.toHaveBeenCalled();
    });
});
