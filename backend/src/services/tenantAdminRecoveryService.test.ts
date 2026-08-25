import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminRole, UserRole, UserStatus } from '@prisma/client';

const { bcryptCompare, totpVerify, invalidateUserCache, disconnectPersonnelSockets } = vi.hoisted(() => ({
    bcryptCompare: vi.fn(),
    totpVerify: vi.fn(),
    invalidateUserCache: vi.fn(),
    disconnectPersonnelSockets: vi.fn(),
}));

vi.mock('bcryptjs', () => ({ compare: bcryptCompare }));
vi.mock('./adminTotpService', () => ({ verifyAdminTotp: totpVerify }));
vi.mock('../middleware/auth', () => ({ invalidateUserCache }));
vi.mock('../socket/socketServer', () => ({ disconnectPersonnelSockets }));

import {
    recoverTenantAdmin,
    TenantAdminRecoveryError,
} from './tenantAdminRecoveryService';

const companyId = 'company-1';
const targetUserId = 'user-1';
const platformAdminId = 'platform-admin-1';
const previousUpdatedAt = new Date('2026-07-14T10:00:00.000Z');

function target(overrides: Record<string, unknown> = {}) {
    return {
        id: targetUserId,
        companyId,
        email: 'owner@example.com',
        name: 'Owner',
        role: UserRole.MANAGER,
        status: UserStatus.APPROVED,
        isActive: true,
        emailVerified: true,
        deletedAt: null,
        updatedAt: previousUpdatedAt,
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
        totpLastUsedStep: null,
        securityVersion: 1,
        ...overrides,
    };
}

function makeDb(targetRow = target(), actorRow = actor()) {
    const tx: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        adminUser: {
            findUnique: vi.fn().mockResolvedValue(actorRow),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        user: {
            findFirst: vi.fn().mockResolvedValue(targetRow),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        refreshToken: {
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        deviceSession: {
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        adminAuditLog: { create: vi.fn().mockResolvedValue({ id: 'admin-audit-1' }) },
        godAuditLog: { create: vi.fn().mockResolvedValue({ id: 'god-audit-1' }) },
    };
    const db: any = {
        ...tx,
        $transaction: vi.fn().mockImplementation(async (callback: (transaction: any) => unknown) => callback(tx)),
    };
    return { db, tx };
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
    totpVerify.mockReturnValue({ valid: true, timeStep: 123 });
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
                    reason: validInput.reason,
                    actor: expect.objectContaining({ id: platformAdminId }),
                    target: expect.objectContaining({ id: targetUserId }),
                    before: expect.objectContaining({ role: UserRole.MANAGER }),
                    after: expect.objectContaining({ role: UserRole.ADMIN }),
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
        const { db } = makeDb(target(), actor({ totpEnabled: true, totpSecret: 'encrypted-secret' }));

        await expect(recoverTenantAdmin(db, validInput)).rejects.toMatchObject({
            code: 'RECOVERY_TOTP_REQUIRED',
        });
        expect(totpVerify).not.toHaveBeenCalled();
    });

    it('consumes a valid platform TOTP exactly once inside the recovery transaction', async () => {
        const totpActor = actor({
            totpEnabled: true,
            totpSecret: 'encrypted-secret',
            totpLastUsedStep: 122,
        });
        const { db, tx } = makeDb(target(), totpActor);

        await expect(recoverTenantAdmin(db, { ...validInput, totpCode: '123456' }))
            .resolves.toMatchObject({ status: 'RECOVERED' });
        expect(totpVerify).toHaveBeenCalledWith({
            token: '123456',
            encryptedSecret: 'encrypted-secret',
            afterTimeStep: 122,
        });
        expect(tx.adminUser.updateMany).toHaveBeenCalledWith({
            where: {
                id: platformAdminId,
                isActive: true,
                securityVersion: 1,
                totpSecret: 'encrypted-secret',
                totpLastUsedStep: 122,
            },
            data: { totpLastUsedStep: 123 },
        });
    });

    it('aborts the recovery transaction when the TOTP step was consumed concurrently', async () => {
        const { db, tx } = makeDb(target(), actor({
            totpEnabled: true,
            totpSecret: 'encrypted-secret',
            totpLastUsedStep: 122,
        }));
        tx.adminUser.updateMany.mockResolvedValueOnce({ count: 0 });

        await expect(recoverTenantAdmin(db, { ...validInput, totpCode: '123456' }))
            .rejects.toMatchObject({ code: 'RECOVERY_TOTP_REPLAYED' });
        expect(tx.user.updateMany).not.toHaveBeenCalled();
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

        bcryptCompare.mockClear();
        await expect(recoverTenantAdmin(db, {
            ...validInput,
            password: `Aa1${'x'.repeat(70)}`,
        })).rejects.toMatchObject({ code: 'RECOVERY_PASSWORD_INVALID' });
        expect(bcryptCompare).not.toHaveBeenCalled();

        const totpDb = makeDb(target(), actor({ totpEnabled: true, totpSecret: 'encrypted-secret' })).db;
        totpVerify.mockReturnValueOnce({ valid: false });
        await expect(recoverTenantAdmin(totpDb, { ...validInput, totpCode: '000000' }))
            .rejects.toMatchObject({ code: 'RECOVERY_TOTP_INVALID' });
        totpVerify.mockReturnValueOnce({ valid: false });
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
});
