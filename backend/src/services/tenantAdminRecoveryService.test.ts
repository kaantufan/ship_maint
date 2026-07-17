import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminRole, Prisma, UserRole, UserStatus } from '@prisma/client';

const {
    bcryptCompare,
    totpVerify,
    invalidateUserCache,
    disconnectPersonnelSockets,
    prepareBarrier,
    finalizeBarrier,
} = vi.hoisted(() => ({
    bcryptCompare: vi.fn(),
    totpVerify: vi.fn(),
    invalidateUserCache: vi.fn(),
    disconnectPersonnelSockets: vi.fn(),
    prepareBarrier: vi.fn(),
    finalizeBarrier: vi.fn(),
}));

vi.mock('bcryptjs', () => ({ compare: bcryptCompare }));
vi.mock('otplib', () => ({ verifySync: totpVerify }));
vi.mock('../middleware/auth', () => ({ invalidateUserCache }));
vi.mock('../socket/socketServer', () => ({ disconnectPersonnelSockets }));
vi.mock('./cacheInvalidator', () => ({
    prepareUserAuthorizationBarrierStrict: prepareBarrier,
    setUserAuthorizationVersionFromBarrierStrict: finalizeBarrier,
}));

import {
    recoverTenantAdmin,
    TenantAdminRecoveryError,
} from './tenantAdminRecoveryService';
import { buildUserAuthorizationVersion } from '../utils/userAuthorizationVersion';

const companyId = '00000000-0000-4000-8000-000000000102';
const targetUserId = '00000000-0000-4000-8000-000000000103';
const platformAdminId = '00000000-0000-4000-8000-000000000104';
const previousUpdatedAt = new Date('2026-07-14T10:00:00.000Z');

function target(overrides: Record<string, unknown> = {}) {
    return {
        id: targetUserId,
        companyId,
        email: 'owner@example.com',
        passwordHash: 'tenant-password-hash',
        name: 'Owner',
        role: UserRole.MANAGER,
        status: UserStatus.APPROVED,
        isActive: true,
        emailVerified: true,
        deletedAt: null,
        invitedById: null,
        rankId: null,
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        updatedAt: previousUpdatedAt,
        rank: null,
        ...overrides,
    };
}

function actor(overrides: Record<string, unknown> = {}) {
    return {
        id: platformAdminId,
        email: 'platform@example.com',
        name: 'Platform Admin',
        passwordHash: 'bcrypt-hash',
        role: AdminRole.PLATFORM_ADMIN,
        isActive: true,
        totpEnabled: false,
        totpSecret: null,
        ...overrides,
    };
}

function makeDb(targetRow = target(), actorRow = actor()) {
    let currentTarget = targetRow;
    const tx: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        adminUser: {
            findUnique: vi.fn().mockResolvedValue(actorRow),
        },
        user: {
            findFirst: vi.fn().mockImplementation(async () => currentTarget),
            updateMany: vi.fn().mockImplementation(async (args: any) => {
                currentTarget = { ...currentTarget, ...args.data };
                return { count: 1 };
            }),
        },
        refreshToken: {
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        deviceSession: {
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        adminAuditLog: { create: vi.fn().mockResolvedValue({ id: 'admin-audi00000000-0000-4000-8000-000000000203' }) },
        godAuditLog: { create: vi.fn().mockResolvedValue({ id: 'god-audi00000000-0000-4000-8000-000000000203' }) },
    };
    const db: any = {
        ...tx,
        $transaction: vi.fn().mockImplementation(async (callback: (transaction: any) => unknown) => callback(tx)),
    };
    return { db, tx };
}

function lockedTableOrder(tx: any): string[] {
    return tx.$queryRaw.mock.calls.map(([query]: any[]) => {
        const sql = Array.isArray(query?.strings) ? query.strings.join(' ') : String(query);
        return ['admin_users', 'users', 'companies']
            .find((table) => sql.includes(`"${table}"`)) ?? 'unknown';
    });
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => { resolve = done; });
    return { promise, resolve };
}

async function within<T>(promise: Promise<T>, label: string): Promise<T> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            promise,
            new Promise<never>((_resolve, reject) => {
                timeout = setTimeout(() => reject(new Error(`${label} deadlocked`)), 5_000);
            }),
        ]);
    } finally {
        if (timeout) clearTimeout(timeout);
    }
}

const validInput = {
    companyId,
    targetUserId,
    platformAdminId,
    password: 'not-logged-anywhere',
    reason: 'Restore the tenant primary administrator after account lockout',
    now: new Date('2026-07-14T12:00:00.000Z'),
};

beforeEach(() => {
    vi.clearAllMocks();
    bcryptCompare.mockResolvedValue(true);
    totpVerify.mockReturnValue({ valid: true });
    prepareBarrier.mockResolvedValue(undefined);
    finalizeBarrier.mockResolvedValue(undefined);
});

describe('tenantAdminRecoveryService', () => {
    it('returns deterministic ALREADY_ACTIVE_ADMIN without mutating or revoking anything', async () => {
        const { db, tx } = makeDb(target({ role: UserRole.ADMIN }));

        const result = await recoverTenantAdmin(db, validInput);

        expect(result).toMatchObject({ status: 'ALREADY_ACTIVE_ADMIN', targetUserId, companyId });
        expect(tx.user.updateMany).not.toHaveBeenCalled();
        expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
        expect(tx.deviceSession.updateMany).not.toHaveBeenCalled();
        expect(tx.adminAuditLog.create).not.toHaveBeenCalled();
        expect(tx.godAuditLog.create).not.toHaveBeenCalled();
        expect(invalidateUserCache).not.toHaveBeenCalled();
        expect(disconnectPersonnelSockets).not.toHaveBeenCalled();
    });

    it('authenticates the platform actor, promotes only to ADMIN, revokes sessions, and audits atomically', async () => {
        const { db, tx } = makeDb();

        const result = await recoverTenantAdmin(db, validInput);

        expect(result).toMatchObject({ status: 'RECOVERED', targetUserId, companyId, previousRole: UserRole.MANAGER });
        expect(bcryptCompare).toHaveBeenCalledWith(validInput.password, 'bcrypt-hash');
        expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
        expect(lockedTableOrder(tx)).toEqual(['admin_users', 'users', 'companies']);
        expect(tx.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: targetUserId,
                companyId,
                updatedAt: previousUpdatedAt,
            }),
            data: expect.objectContaining({
                role: UserRole.ADMIN,
                updatedAt: validInput.now,
            }),
        }));
        expect(tx.refreshToken.updateMany).toHaveBeenCalledWith({
            where: { userId: targetUserId, companyId, revokedAt: null },
            data: { revokedAt: validInput.now },
        });
        expect(tx.deviceSession.updateMany).toHaveBeenCalledWith({
            where: { userId: targetUserId, companyId, isActive: true },
            data: { isActive: false },
        });
        expect(tx.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                adminUserId: platformAdminId,
                action: 'TENANT_ADMIN_RECOVERY',
                targetCompanyId: companyId,
                targetUserId,
                metadata: expect.objectContaining({
                    auth: expect.objectContaining({ actorRole: 'PLATFORM_ADMIN' }),
                }),
            }),
        }));
        expect(tx.godAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                adminUserId: platformAdminId,
                action: 'TENANT_ADMIN_RECOVERY',
                targetCompanyId: companyId,
                targetUserId,
            }),
        }));
        expect(invalidateUserCache).toHaveBeenCalledWith(targetUserId);
        expect(disconnectPersonnelSockets).toHaveBeenCalledWith(companyId, [targetUserId], 'tenant-admin-recovery');
        expect(prepareBarrier).toHaveBeenCalledBefore(finalizeBarrier);
        expect(finalizeBarrier).toHaveBeenCalledWith(
            companyId,
            targetUserId,
            expect.any(String),
            buildUserAuthorizationVersion(target({ role: UserRole.ADMIN, updatedAt: validInput.now }) as any),
        );
    });

    it('cannot deadlock or overwrite state when a god/personnel-compatible target-then-company writer interleaves', async () => {
        let currentTarget = target();
        const actorLocked = deferred();
        const continueRecovery = deferred();
        const adminAuditCreate = vi.fn().mockResolvedValue({ id: 'audit' });
        const godAuditCreate = vi.fn().mockResolvedValue({ id: 'god-audit' });
        const refreshTokenRevoke = vi.fn().mockResolvedValue({ count: 0 });
        const deviceSessionRevoke = vi.fn().mockResolvedValue({ count: 0 });
        const lockTails = new Map<string, Promise<void>>();
        const transactionTraces: string[][] = [];
        let transactionIndex = 0;

        const acquire = async (key: string): Promise<() => void> => {
            const previous = lockTails.get(key) ?? Promise.resolve();
            let release!: () => void;
            const held = new Promise<void>((resolve) => { release = resolve; });
            const tail = previous.then(() => held);
            lockTails.set(key, tail);
            await previous;
            return release;
        };

        const db: any = {
            adminUser: { findUnique: vi.fn().mockResolvedValue(actor()) },
            user: {
                findFirst: vi.fn(async (args: any) => (
                    args.where.id === currentTarget.id && args.where.companyId === currentTarget.companyId
                        ? currentTarget
                        : null
                )),
            },
            $transaction: vi.fn(async (callback: (tx: any) => Promise<unknown>) => {
                const index = transactionIndex++;
                const trace: string[] = [];
                transactionTraces[index] = trace;
                const releases: Array<() => void> = [];
                const tx: any = {
                    $queryRaw: vi.fn(async (query: any) => {
                        const sql = Array.isArray(query?.strings) ? query.strings.join(' ') : String(query);
                        const table = ['admin_users', 'users', 'companies']
                            .find((candidate) => sql.includes(`"${candidate}"`));
                        if (!table) return [];
                        releases.push(await acquire(table));
                        trace.push(table);
                        if (index === 0 && table === 'admin_users') {
                            actorLocked.resolve();
                            await continueRecovery.promise;
                        }
                        return [];
                    }),
                    adminUser: { findUnique: vi.fn().mockResolvedValue(actor()) },
                    user: {
                        findFirst: vi.fn(async (args: any) => (
                            args.where.id === currentTarget.id && args.where.companyId === currentTarget.companyId
                                ? currentTarget
                                : null
                        )),
                        updateMany: vi.fn(async (args: any) => {
                            if (
                                args.where.id !== currentTarget.id
                                || args.where.companyId !== currentTarget.companyId
                                || args.where.updatedAt !== currentTarget.updatedAt
                            ) return { count: 0 };
                            currentTarget = { ...currentTarget, ...args.data };
                            return { count: 1 };
                        }),
                    },
                    refreshToken: { updateMany: refreshTokenRevoke },
                    deviceSession: { updateMany: deviceSessionRevoke },
                    adminAuditLog: { create: adminAuditCreate },
                    godAuditLog: { create: godAuditCreate },
                };
                try {
                    return await callback(tx);
                } finally {
                    for (const release of releases.reverse()) release();
                }
            }),
        };

        const recovery = recoverTenantAdmin(db, validInput);
        await within(actorLocked.promise, 'recovery actor lock');
        // This is the shared tail of a god writer with a different platform
        // actor and of a personnel writer: both lock target before company.
        const competingPersonnelWrite = db.$transaction(async (tx: any) => {
            await tx.$queryRaw(Prisma.sql`
                SELECT "id" FROM "users"
                WHERE "companyId" = ${companyId} AND "id" = ${targetUserId}
                FOR UPDATE
            `);
            const locked = await tx.user.findFirst({
                where: { id: targetUserId, companyId },
                select: { id: true, role: true, updatedAt: true },
            });
            await tx.$queryRaw(Prisma.sql`
                SELECT "id" FROM "companies" WHERE "id" = ${companyId} FOR UPDATE
            `);
            await tx.user.updateMany({
                where: { id: targetUserId, companyId, updatedAt: locked.updatedAt },
                data: { role: UserRole.ADMIN, updatedAt: validInput.now },
            });
        });

        await within(competingPersonnelWrite, 'personnel-compatible writer');
        continueRecovery.resolve();
        const result = await within(recovery, 'tenant admin recovery');

        expect(result.status).toBe('ALREADY_ACTIVE_ADMIN');
        expect(currentTarget.role).toBe(UserRole.ADMIN);
        expect(currentTarget.updatedAt).toBe(validInput.now);
        expect(transactionTraces).toEqual([
            ['admin_users', 'users', 'companies'],
            ['users', 'companies'],
        ]);
        expect(prepareBarrier).not.toHaveBeenCalled();
        expect(refreshTokenRevoke).not.toHaveBeenCalled();
        expect(deviceSessionRevoke).not.toHaveBeenCalled();
        expect(adminAuditCreate).not.toHaveBeenCalled();
        expect(godAuditCreate).not.toHaveBeenCalled();
        expect(invalidateUserCache).not.toHaveBeenCalled();
        expect(disconnectPersonnelSockets).not.toHaveBeenCalled();
    });

    it.each([
        ['inactive', { isActive: false }],
        ['pending', { status: UserStatus.PENDING }],
        ['deleted', { deletedAt: new Date('2026-07-13T00:00:00.000Z') }],
        ['unverified', { emailVerified: false }],
    ])('rejects %s targets before opening a mutation transaction', async (_label, overrides) => {
        const { db, tx } = makeDb(target(overrides));

        await expect(recoverTenantAdmin(db, validInput)).rejects.toMatchObject({
            code: 'RECOVERY_TARGET_INELIGIBLE',
        });
        expect(db.$transaction).not.toHaveBeenCalled();
        expect(tx.user.updateMany).not.toHaveBeenCalled();
    });

    it('requires a TOTP code when the platform actor has TOTP enabled', async () => {
        const { db } = makeDb(target(), actor({ totpEnabled: true, totpSecret: 'secret' }));

        await expect(recoverTenantAdmin(db, validInput)).rejects.toMatchObject({
            code: 'RECOVERY_TOTP_REQUIRED',
        });
        expect(totpVerify).not.toHaveBeenCalled();
    });

    it('rejects an unauthorized platform actor and never reveals target state', async () => {
        const { db } = makeDb(target(), actor({ role: AdminRole.PLATFORM_SUPPORT }));

        await expect(recoverTenantAdmin(db, validInput)).rejects.toMatchObject({
            code: 'RECOVERY_PLATFORM_ACTOR_FORBIDDEN',
        });
        expect(bcryptCompare).not.toHaveBeenCalled();
    });

    it('does not accept a caller-controlled role or a blank reason', async () => {
        const { db } = makeDb();

        await expect(recoverTenantAdmin(db, { ...validInput, reason: ' ' })).rejects.toMatchObject({
            code: 'RECOVERY_REASON_REQUIRED',
        });
        await expect(recoverTenantAdmin(db, { ...validInput, role: UserRole.SUPER_ADMIN } as any))
            .rejects.toBeInstanceOf(TenantAdminRecoveryError);
    });

    it('validates required fields, timestamps, password, and TOTP failures', async () => {
        const { db } = makeDb();
        await expect(recoverTenantAdmin(db, null as any)).rejects.toMatchObject({ code: 'RECOVERY_INPUT_INVALID' });
        await expect(recoverTenantAdmin(db, { ...validInput, companyId: ' ' })).rejects.toMatchObject({ code: 'RECOVERY_COMPANY_REQUIRED' });
        await expect(recoverTenantAdmin(db, { ...validInput, targetUserId: '' })).rejects.toMatchObject({ code: 'RECOVERY_TARGET_REQUIRED' });
        await expect(recoverTenantAdmin(db, { ...validInput, platformAdminId: '' })).rejects.toMatchObject({ code: 'RECOVERY_PLATFORM_ADMIN_REQUIRED' });
        await expect(recoverTenantAdmin(db, { ...validInput, password: '' })).rejects.toMatchObject({ code: 'RECOVERY_PASSWORD_REQUIRED' });
        await expect(recoverTenantAdmin(db, { ...validInput, reason: 'x'.repeat(2001) })).rejects.toMatchObject({ code: 'RECOVERY_REASON_TOO_LONG' });
        await expect(recoverTenantAdmin(db, { ...validInput, now: new Date('invalid') })).rejects.toMatchObject({ code: 'RECOVERY_TIMESTAMP_INVALID' });

        bcryptCompare.mockResolvedValueOnce(false);
        await expect(recoverTenantAdmin(db, validInput)).rejects.toMatchObject({ code: 'RECOVERY_PASSWORD_INVALID' });
        bcryptCompare.mockRejectedValueOnce(new Error('bcrypt unavailable'));
        await expect(recoverTenantAdmin(db, validInput)).rejects.toMatchObject({ code: 'RECOVERY_PASSWORD_INVALID' });

        const totpDb = makeDb(target(), actor({ totpEnabled: true, totpSecret: 'secret' })).db;
        totpVerify.mockReturnValueOnce({ valid: false });
        await expect(recoverTenantAdmin(totpDb, { ...validInput, totpCode: '000000' }))
            .rejects.toMatchObject({ code: 'RECOVERY_TOTP_INVALID' });
        totpVerify.mockImplementationOnce(() => { throw new Error('totp unavailable'); });
        await expect(recoverTenantAdmin(totpDb, { ...validInput, totpCode: '000000' }))
            .rejects.toMatchObject({ code: 'RECOVERY_TOTP_INVALID' });
    });

    it('hides missing or legacy SUPER_ADMIN targets before opening a transaction', async () => {
        const missing = makeDb(null as any);
        await expect(recoverTenantAdmin(missing.db, validInput)).rejects.toMatchObject({
            code: 'RECOVERY_TARGET_NOT_FOUND',
        });
        expect(missing.db.$transaction).not.toHaveBeenCalled();

        const legacy = makeDb(target({ role: UserRole.SUPER_ADMIN }));
        await expect(recoverTenantAdmin(legacy.db, validInput)).rejects.toMatchObject({
            code: 'RECOVERY_LEGACY_SUPER_ADMIN_TARGET_FORBIDDEN',
        });
        expect(legacy.db.$transaction).not.toHaveBeenCalled();
    });

    it('fails closed when actor or target changes under the transaction lock', async () => {
        const actorChanged = makeDb();
        actorChanged.tx.adminUser.findUnique.mockResolvedValueOnce(null);
        await expect(recoverTenantAdmin(actorChanged.db, validInput)).rejects.toMatchObject({
            code: 'RECOVERY_PLATFORM_ACTOR_FORBIDDEN',
        });

        const missingTarget = makeDb();
        missingTarget.tx.user.findFirst.mockResolvedValueOnce(null);
        await expect(recoverTenantAdmin(missingTarget.db, validInput)).rejects.toMatchObject({
            code: 'RECOVERY_TARGET_NOT_FOUND',
        });

        const ineligibleTarget = makeDb();
        ineligibleTarget.tx.user.findFirst.mockResolvedValueOnce(target({ isActive: false }));
        await expect(recoverTenantAdmin(ineligibleTarget.db, validInput)).rejects.toMatchObject({
            code: 'RECOVERY_TARGET_INELIGIBLE',
        });

        const alreadyAdmin = makeDb();
        alreadyAdmin.tx.user.findFirst.mockResolvedValueOnce(target({ role: UserRole.ADMIN }));
        await expect(recoverTenantAdmin(alreadyAdmin.db, validInput)).resolves.toMatchObject({
            status: 'ALREADY_ACTIVE_ADMIN',
        });
        expect(alreadyAdmin.tx.user.updateMany).not.toHaveBeenCalled();

        const changed = makeDb();
        changed.tx.user.updateMany.mockResolvedValueOnce({ count: 0 });
        await expect(recoverTenantAdmin(changed.db, validInput)).rejects.toMatchObject({
            code: 'RECOVERY_TARGET_CHANGED',
        });
        expect(changed.tx.refreshToken.updateMany).not.toHaveBeenCalled();
    });

    it('performs no write when barrier preparation fails', async () => {
        const { db, tx } = makeDb();
        prepareBarrier.mockRejectedValueOnce(Object.assign(new Error('redis unavailable before command'), {
            outcome: 'not-applied',
            code: 'AUTHORIZATION_BARRIER_PREPARE_NOT_APPLIED',
        }));

        await expect(recoverTenantAdmin(db, validInput)).rejects.toMatchObject({
            statusCode: 503,
            code: 'AUTHORIZATION_BARRIER_PREPARATION_FAILED',
        });
        expect(tx.user.updateMany).not.toHaveBeenCalled();
        expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
        expect(tx.adminAuditLog.create).not.toHaveBeenCalled();
        expect(finalizeBarrier).not.toHaveBeenCalled();
    });

    it('reconciles an uncertain barrier prepare acknowledgement without writing', async () => {
        const { db, tx } = makeDb();
        prepareBarrier.mockRejectedValueOnce(Object.assign(new Error('prepare acknowledgement lost'), {
            outcome: 'uncertain',
            code: 'AUTHORIZATION_BARRIER_PREPARE_UNCERTAIN',
        }));

        await expect(recoverTenantAdmin(db, validInput)).rejects.toMatchObject({
            statusCode: 503,
            code: 'AUTHORIZATION_BARRIER_PREPARATION_FAILED',
        });
        expect(tx.user.updateMany).not.toHaveBeenCalled();
        expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
        expect(tx.adminAuditLog.create).not.toHaveBeenCalled();
        expect(finalizeBarrier).toHaveBeenCalledWith(
            companyId,
            targetUserId,
            expect.any(String),
            buildUserAuthorizationVersion(target() as any),
        );
    });

    it('keeps the committed authorization blocked and skips fan-out when finalization fails', async () => {
        const { db, tx } = makeDb();
        finalizeBarrier.mockRejectedValueOnce(new Error('redis unavailable'));

        await expect(recoverTenantAdmin(db, validInput)).rejects.toMatchObject({
            code: 'AUTHORIZATION_BARRIER_FINALIZATION_FAILED',
            statusCode: 503,
        });
        expect(tx.user.updateMany).toHaveBeenCalledTimes(1);
        expect(invalidateUserCache).not.toHaveBeenCalled();
        expect(disconnectPersonnelSockets).not.toHaveBeenCalled();
    });

    it('reconciles an ambiguous commit from a fresh company-bound current revision', async () => {
        const { db, tx } = makeDb();
        db.$transaction.mockImplementationOnce(async (callback: (transaction: any) => unknown) => {
            await callback(tx);
            throw new Error('commit acknowledgement lost');
        });

        await expect(recoverTenantAdmin(db, validInput)).rejects.toThrow('commit acknowledgement lost');
        expect(finalizeBarrier).toHaveBeenCalledWith(
            companyId,
            targetUserId,
            expect.any(String),
            buildUserAuthorizationVersion(target({ role: UserRole.ADMIN, updatedAt: validInput.now }) as any),
        );
        const freshRead = tx.user.findFirst.mock.calls.at(-1)?.[0];
        expect(freshRead.where).toEqual({ id: targetUserId, companyId });
        expect(invalidateUserCache).not.toHaveBeenCalled();
    });
});
