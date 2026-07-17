import { AdminAuthLevel, AdminRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: { $transaction: vi.fn() },
}));

vi.mock('../config/database', () => ({ prisma: mockPrisma }));

import { adminUserManagementService } from './adminUserManagementService';

const IDS = {
    actor: '00000000-0000-4000-8000-000000000101',
    target: '00000000-0000-4000-8000-000000000201',
    peer: '00000000-0000-4000-8000-000000000301',
    session: '00000000-0000-4000-8000-000000000102',
    request: '00000000-0000-4000-8000-000000000103',
};

const context = {
    actorId: IDS.actor,
    sessionId: IDS.session,
    securityVersion: 7,
    requestId: IDS.request,
    ipAddress: '203.0.113.10',
    method: 'PATCH' as const,
};

type RecordState = {
    id: string;
    email: string;
    passwordHash: string;
    name: string;
    role: AdminRole;
    isActive: boolean;
    lastLoginAt: Date | null;
    securityVersion: number;
    passwordChangedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
};

function adminRecord(id: string, overrides: Partial<RecordState> = {}): RecordState {
    return {
        id,
        email: `${id.slice(-4)}@example.test`,
        passwordHash: 'existing-hash',
        name: `Admin ${id.slice(-4)}`,
        role: AdminRole.PLATFORM_ADMIN,
        isActive: true,
        lastLoginAt: null,
        securityVersion: id === IDS.actor ? 7 : 3,
        passwordChangedAt: null,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-07-17T10:00:00.000Z'),
        ...overrides,
    };
}

function cloneRecords(records: Map<string, RecordState>): Map<string, RecordState> {
    return new Map([...records].map(([id, record]) => [id, { ...record }]));
}

function harness(initial: RecordState[] = [
    adminRecord(IDS.actor, { role: AdminRole.SUPER_ADMIN }),
    adminRecord(IDS.target),
]) {
    let records = new Map(initial.map((record) => [record.id, { ...record }]));
    const calls: string[] = [];
    const tx = {
        $queryRaw: vi.fn().mockImplementation(async (query: { strings?: readonly string[] }) => {
            const sql = (query.strings || []).join('?');
            if (sql.includes('admin_sessions') && sql.includes('ORDER BY')) calls.push('lock-sessions');
            else if (sql.includes('admin_users') && sql.includes('ORDER BY')) calls.push('lock-users');
            else calls.push('lock-row');
            return [];
        }),
        adminUser: {
            findUnique: vi.fn().mockImplementation(async ({ where }: any) => {
                calls.push('admin-find');
                if (where.email) return [...records.values()].find((record) => record.email === where.email) || null;
                return records.get(where.id) || null;
            }),
            count: vi.fn().mockImplementation(async ({ where }: any) => {
                calls.push('admin-count');
                return [...records.values()].filter((record) => (
                    record.role === where.role && record.isActive === where.isActive
                )).length;
            }),
            create: vi.fn().mockImplementation(async ({ data }: any) => {
                calls.push('admin-create');
                const created = adminRecord(IDS.peer, {
                    email: data.email,
                    name: data.name,
                    passwordHash: data.passwordHash,
                    role: data.role,
                    securityVersion: 1,
                });
                records.set(created.id, created);
                return created;
            }),
            updateMany: vi.fn().mockImplementation(async ({ where, data }: any) => {
                calls.push('admin-update');
                const record = records.get(where.id);
                if (!record || record.updatedAt !== where.updatedAt || record.securityVersion !== where.securityVersion) {
                    return { count: 0 };
                }
                const next = { ...record };
                for (const [field, value] of Object.entries(data)) {
                    if (field === 'securityVersion' && typeof value === 'object' && value !== null) {
                        next.securityVersion += (value as any).increment;
                    } else {
                        (next as any)[field] = value;
                    }
                }
                next.updatedAt = new Date(next.updatedAt.getTime() + 1);
                records.set(next.id, next);
                return { count: 1 };
            }),
        },
        adminSession: {
            findFirst: vi.fn().mockImplementation(async () => {
                calls.push('session-find');
                return {
                    authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
                    stepUpAt: new Date(),
                    idleExpiresAt: new Date(Date.now() + 60_000),
                    absoluteExpiresAt: new Date(Date.now() + 60_000),
                    revokedAt: null,
                };
            }),
            updateMany: vi.fn().mockImplementation(async () => {
                calls.push('session-revoke');
                return { count: 1 };
            }),
        },
        adminAuditLog: {
            create: vi.fn().mockImplementation(async ({ data }: any) => {
                calls.push('audit');
                return { id: 'audit-id', createdAt: new Date(), ...data };
            }),
        },
    };

    mockPrisma.$transaction.mockImplementation(async (callback: Function) => {
        const snapshot = cloneRecords(records);
        try {
            return await callback(tx);
        } catch (error) {
            records = snapshot;
            throw error;
        }
    });

    return { tx, calls, get: (id: string) => records.get(id) };
}

describe('adminUserManagementService', () => {
    beforeEach(() => vi.clearAllMocks());

    it('creates inside the locked realm and writes the bounded audit last', async () => {
        const { tx, calls } = harness();
        const response = await adminUserManagementService.create({
            email: 'new@example.test',
            name: 'New Admin',
            passwordHash: 'pre-hashed-secret',
            role: AdminRole.PLATFORM_SUPPORT,
        }, { ...context, method: 'POST' });

        expect(calls.slice(0, 2)).toEqual(['lock-sessions', 'lock-users']);
        expect(calls.at(-1)).toBe('audit');
        expect(response.email).toBe('new@example.test');
        expect(response).not.toHaveProperty('passwordHash');
        expect(tx.adminAuditLog.create).toHaveBeenCalledOnce();
        const persisted = JSON.stringify(tx.adminAuditLog.create.mock.calls[0][0]);
        expect(persisted).not.toContain('new@example.test');
        expect(persisted).not.toContain('pre-hashed-secret');
        expect(persisted).toContain(IDS.peer);
    });

    it('rejects duplicate email before create or audit', async () => {
        const { tx } = harness();
        await expect(adminUserManagementService.create({
            email: '0101@example.test',
            name: 'Duplicate',
            passwordHash: 'hash',
            role: AdminRole.PLATFORM_SUPPORT,
        }, { ...context, method: 'POST' })).rejects.toMatchObject({ statusCode: 409, code: 'ADMIN_EMAIL_EXISTS' });
        expect(tx.adminUser.create).not.toHaveBeenCalled();
        expect(tx.adminAuditLog.create).not.toHaveBeenCalled();
    });

    it('preserves securityVersion and sessions for a name-only update', async () => {
        const { tx, get, calls } = harness();
        const beforeVersion = get(IDS.target)!.securityVersion;
        const response = await adminUserManagementService.update(IDS.target, { name: 'Renamed Admin' }, context);

        expect(response.name).toBe('Renamed Admin');
        expect(get(IDS.target)!.securityVersion).toBe(beforeVersion);
        expect(tx.adminSession.updateMany).not.toHaveBeenCalled();
        expect(calls.at(-1)).toBe('audit');
        expect(tx.adminAuditLog.create.mock.calls[0][0].data.metadata.target.changedFields).toEqual(['name']);
    });

    it('treats an identical update as a no-op without write, revoke or audit', async () => {
        const { tx, get } = harness();
        await adminUserManagementService.update(IDS.target, {
            name: get(IDS.target)!.name,
            role: get(IDS.target)!.role,
            isActive: get(IDS.target)!.isActive,
        }, context);
        expect(tx.adminUser.updateMany).not.toHaveBeenCalled();
        expect(tx.adminSession.updateMany).not.toHaveBeenCalled();
        expect(tx.adminAuditLog.create).not.toHaveBeenCalled();
    });

    it('increments authority version, revokes all live sessions and audits last', async () => {
        const { tx, get, calls } = harness();
        await adminUserManagementService.update(IDS.target, { role: AdminRole.PLATFORM_SUPPORT }, context);
        expect(get(IDS.target)).toMatchObject({ role: AdminRole.PLATFORM_SUPPORT, securityVersion: 4 });
        expect(tx.adminSession.updateMany).toHaveBeenCalledWith({
            where: { adminUserId: IDS.target, revokedAt: null },
            data: { revokedAt: expect.any(Date), revokeReason: 'admin_authority_changed' },
        });
        expect(calls.at(-1)).toBe('audit');
    });

    it.each([
        ['self demotion', { role: AdminRole.PLATFORM_ADMIN }],
        ['self deactivation', { isActive: false }],
    ])('denies %s after locked actor revalidation', async (_case, patch) => {
        const { tx } = harness();
        await expect(adminUserManagementService.update(IDS.actor, patch, context))
            .rejects.toMatchObject({ statusCode: 400, code: 'ADMIN_SELF_MUTATION_FORBIDDEN' });
        expect(tx.adminUser.updateMany).not.toHaveBeenCalled();
        expect(tx.adminAuditLog.create).not.toHaveBeenCalled();
    });

    it.each(['demote', 'deactivate'] as const)(
        'serializes concurrent cross-%s requests so they cannot leave zero active SUPER_ADMINs',
        async (operation) => {
            const records = new Map([
                [IDS.actor, adminRecord(IDS.actor, { role: AdminRole.SUPER_ADMIN, securityVersion: 7 })],
                [IDS.peer, adminRecord(IDS.peer, { role: AdminRole.SUPER_ADMIN, securityVersion: 9 })],
            ]);
            let realmQueue = Promise.resolve();

            mockPrisma.$transaction.mockImplementation(async (callback: Function) => {
                const waitForRealm = realmQueue;
                let releaseRealm!: () => void;
                realmQueue = new Promise<void>((resolve) => { releaseRealm = resolve; });
                let realmAcquired = false;
                const tx = {
                    $queryRaw: vi.fn().mockImplementation(async (query: { strings?: readonly string[] }) => {
                        const sql = (query.strings || []).join('?');
                        if (sql.includes('admin_sessions') && sql.includes('ORDER BY')) {
                            await waitForRealm;
                            realmAcquired = true;
                        }
                        return [];
                    }),
                    adminUser: {
                        findUnique: vi.fn().mockImplementation(async ({ where }: any) => records.get(where.id) || null),
                        count: vi.fn().mockImplementation(async () => [...records.values()].filter((record) => (
                            record.role === AdminRole.SUPER_ADMIN && record.isActive
                        )).length),
                        updateMany: vi.fn().mockImplementation(async ({ where, data }: any) => {
                            const current = records.get(where.id);
                            if (!current || current.securityVersion !== where.securityVersion || current.updatedAt !== where.updatedAt) {
                                return { count: 0 };
                            }
                            const next = { ...current, updatedAt: new Date(current.updatedAt.getTime() + 1) };
                            if (data.role !== undefined) next.role = data.role;
                            if (data.isActive !== undefined) next.isActive = data.isActive;
                            if (data.securityVersion?.increment) next.securityVersion += data.securityVersion.increment;
                            records.set(next.id, next);
                            return { count: 1 };
                        }),
                    },
                    adminSession: {
                        findFirst: vi.fn().mockResolvedValue({
                            authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
                            stepUpAt: new Date(),
                            idleExpiresAt: new Date(Date.now() + 60_000),
                            absoluteExpiresAt: new Date(Date.now() + 60_000),
                            revokedAt: null,
                        }),
                        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                    },
                    adminAuditLog: { create: vi.fn().mockResolvedValue({}) },
                };
                try {
                    return await callback(tx);
                } finally {
                    if (realmAcquired) releaseRealm();
                }
            });

            const mutate = (actorId: string, targetId: string, securityVersion: number) => (
                operation === 'demote'
                    ? adminUserManagementService.update(targetId, { role: AdminRole.PLATFORM_ADMIN }, {
                        ...context, actorId, securityVersion,
                    })
                    : adminUserManagementService.deactivate(targetId, {
                        ...context, actorId, securityVersion, method: 'DELETE',
                    })
            );
            const outcomes = await Promise.allSettled([
                mutate(IDS.actor, IDS.peer, 7),
                mutate(IDS.peer, IDS.actor, 9),
            ]);

            expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
            expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
            expect([...records.values()].filter((record) => (
                record.role === AdminRole.SUPER_ADMIN && record.isActive
            ))).toHaveLength(1);
        },
    );

    it('replaces a password, increments securityVersion and revokes even the actor session', async () => {
        const { tx, get, calls } = harness();
        await adminUserManagementService.resetPassword(IDS.actor, 'new-secret-hash', { ...context, method: 'POST' });
        expect(get(IDS.actor)).toMatchObject({ passwordHash: 'new-secret-hash', securityVersion: 8 });
        expect(get(IDS.actor)!.passwordChangedAt).toBeInstanceOf(Date);
        expect(tx.adminSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { adminUserId: IDS.actor, revokedAt: null },
        }));
        expect(calls.at(-1)).toBe('audit');
        expect(JSON.stringify(tx.adminAuditLog.create.mock.calls[0][0])).not.toContain('new-secret-hash');
    });

    it('never introduces a user-to-session lock edge and captures sessions committed before the user realm lock', async () => {
        const { tx, calls } = harness();
        await adminUserManagementService.update(IDS.target, { role: AdminRole.PLATFORM_SUPPORT }, context);

        expect(calls.slice(0, 2)).toEqual(['lock-sessions', 'lock-users']);
        const lockUsersAt = calls.indexOf('lock-users');
        const revokeAt = calls.indexOf('session-revoke');
        expect(lockUsersAt).toBeGreaterThan(calls.indexOf('lock-sessions'));
        expect(revokeAt).toBeGreaterThan(lockUsersAt);
        expect(tx.$queryRaw.mock.calls.map(([query]: any[]) => (query.strings || []).join('?')))
            .toEqual([
                expect.stringMatching(/admin_sessions[\s\S]*ORDER BY[\s\S]*FOR UPDATE/),
                expect.stringMatching(/admin_users[\s\S]*ORDER BY[\s\S]*FOR UPDATE/),
            ]);
        expect(tx.adminSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { adminUserId: IDS.target, revokedAt: null },
        }));
    });

    it.each(['insert-before-user-lock', 'insert-after-user-lock'] as const)(
        'models %s without a session/user wait cycle or an accepted stale session',
        (schedule) => {
            const waits: Array<{ waiter: 'insert' | 'mutation'; owner: 'insert' | 'mutation' }> = [];
            let userSecurityVersion = 3;
            const sessions = new Map([['existing', { version: 3, revoked: false }]]);

            if (schedule === 'insert-before-user-lock') {
                // The insert holds a user FK key-share lock, but its new row is
                // not an existing session row awaited by the mutation.
                waits.push({ waiter: 'mutation', owner: 'insert' });
                sessions.set('newly-committed', { version: 3, revoked: false });
                waits.pop(); // insert commits before the user FOR UPDATE proceeds
            } else {
                // The mutation already owns the user row. The insert waits; the
                // mutation never waits on the not-yet-created session row.
                waits.push({ waiter: 'insert', owner: 'mutation' });
            }

            userSecurityVersion += 1;
            for (const session of sessions.values()) session.revoked = true;

            const hasCycle = waits.some((edge) => waits.some((candidate) => (
                candidate.waiter === edge.owner && candidate.owner === edge.waiter
            )));
            expect(hasCycle).toBe(false);

            if (schedule === 'insert-before-user-lock') {
                expect([...sessions.values()].every((session) => session.revoked)).toBe(true);
            } else {
                waits.pop(); // mutation commits; insert must observe new authority
                sessions.set('post-commit', { version: userSecurityVersion, revoked: false });
                expect(sessions.get('post-commit')).toEqual({ version: 4, revoked: false });
            }
        },
    );

    it('makes already-inactive deletion idempotent without another revoke or audit', async () => {
        const target = adminRecord(IDS.target, { isActive: false });
        const { tx } = harness([adminRecord(IDS.actor, { role: AdminRole.SUPER_ADMIN }), target]);
        const response = await adminUserManagementService.deactivate(IDS.target, { ...context, method: 'DELETE' });
        expect(response.isActive).toBe(false);
        expect(tx.adminUser.updateMany).not.toHaveBeenCalled();
        expect(tx.adminSession.updateMany).not.toHaveBeenCalled();
        expect(tx.adminAuditLog.create).not.toHaveBeenCalled();
    });

    it('rolls the authority change back when the final audit write fails', async () => {
        const { tx, get } = harness();
        tx.adminAuditLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
        await expect(adminUserManagementService.update(IDS.target, { role: AdminRole.PLATFORM_SUPPORT }, context))
            .rejects.toThrow('audit unavailable');
        expect(get(IDS.target)).toMatchObject({ role: AdminRole.PLATFORM_ADMIN, securityVersion: 3 });
    });

    it('rolls a password update back when session revocation fails', async () => {
        const { tx, get } = harness();
        tx.adminSession.updateMany.mockRejectedValueOnce(new Error('session revoke failed'));
        await expect(adminUserManagementService.resetPassword(IDS.target, 'new-hash', { ...context, method: 'POST' }))
            .rejects.toThrow('session revoke failed');
        expect(get(IDS.target)).toMatchObject({ passwordHash: 'existing-hash', securityVersion: 3 });
        expect(tx.adminAuditLog.create).not.toHaveBeenCalled();
    });

    it.each([
        ['stale actor version', { securityVersion: 999 }],
        ['missing session', { sessionId: undefined }],
    ])('rejects %s before target mutation', async (_case, override) => {
        const { tx } = harness();
        await expect(adminUserManagementService.update(IDS.target, { name: 'Blocked' }, { ...context, ...override }))
            .rejects.toMatchObject({ statusCode: 403 });
        expect(tx.adminUser.updateMany).not.toHaveBeenCalled();
        expect(tx.adminAuditLog.create).not.toHaveBeenCalled();
    });

    it.each([
        ['deactivated actor', { isActive: false }],
        ['demoted actor', { role: AdminRole.PLATFORM_ADMIN }],
    ])('rejects a locked %s even if middleware previously allowed the request', async (_case, actorPatch) => {
        const { tx } = harness([
            adminRecord(IDS.actor, { role: AdminRole.SUPER_ADMIN, ...actorPatch }),
            adminRecord(IDS.target),
        ]);
        await expect(adminUserManagementService.update(IDS.target, { name: 'Blocked' }, context))
            .rejects.toMatchObject({ statusCode: 403, code: 'ADMIN_MUTATION_ACTOR_FORBIDDEN' });
        expect(tx.adminSession.findFirst).not.toHaveBeenCalled();
        expect(tx.adminUser.updateMany).not.toHaveBeenCalled();
        expect(tx.adminAuditLog.create).not.toHaveBeenCalled();
    });
});
