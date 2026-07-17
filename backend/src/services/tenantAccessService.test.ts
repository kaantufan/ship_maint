import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LogAction, UserRole, UserStatus } from '@prisma/client';
import { ConflictError } from '../utils/errors';

const {
    lockContext,
    ensureActiveAdminRemains,
    revokePersonnelSessions,
    validatePersonnelAssignments,
    writePersonnelAudit,
    lockTenantQuota,
    getTenantPrisma,
    invalidateUserCacheAcrossInstances,
    disconnectPersonnelSocketsAcrossInstances,
    sendPasswordResetEmail,
    sendVerificationEmail,
    prepareUserAuthorizationBarrierStrict,
    setUserAuthorizationVersionFromBarrierStrict,
    mockLogger,
} = vi.hoisted(() => ({
    lockContext: vi.fn(),
    ensureActiveAdminRemains: vi.fn(),
    revokePersonnelSessions: vi.fn(),
    validatePersonnelAssignments: vi.fn(),
    writePersonnelAudit: vi.fn(),
    lockTenantQuota: vi.fn(),
    getTenantPrisma: vi.fn(),
    invalidateUserCacheAcrossInstances: vi.fn(),
    disconnectPersonnelSocketsAcrossInstances: vi.fn(),
    sendPasswordResetEmail: vi.fn(),
    sendVerificationEmail: vi.fn(),
    prepareUserAuthorizationBarrierStrict: vi.fn(),
    setUserAuthorizationVersionFromBarrierStrict: vi.fn(),
    mockLogger: { error: vi.fn() },
}));

vi.mock('./personnelAuthorizationService', () => ({
    lockAndReloadPersonnelMutationContext: lockContext,
    ensureActiveAdminRemains,
    revokePersonnelSessions,
    validatePersonnelAssignments,
    writePersonnelAudit,
}));
vi.mock('../middleware/auth', () => ({ invalidateUserCacheAcrossInstances }));
vi.mock('../socket/socketServer', () => ({ disconnectPersonnelSocketsAcrossInstances }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma }));
vi.mock('./tenantQuotaService', () => ({ lockAndCheckTenantQuota: lockTenantQuota }));
vi.mock('../utils/usernameGenerator', () => ({ generateUsername: vi.fn().mockResolvedValue('new.user') }));
vi.mock('./emailService', () => ({
    sendPasswordResetEmail,
    sendVerificationEmail,
}));
vi.mock('./cacheInvalidator', () => ({
    prepareUserAuthorizationBarrierStrict,
    setUserAuthorizationVersionFromBarrierStrict,
}));
vi.mock('../config/logger', () => ({ default: mockLogger }));

import {
    assertExactTenantAdmin,
    changeTenantAccessFacilities,
    changeTenantAccessRole,
    changeTenantAccessState,
    changeTenantOperationalRank,
    createTenantAccess,
    findLegacyTenantAccessFields,
    getTenantAccessUser,
    listTenantAccess,
    rejectLegacyTenantAccessPayload,
    rejectMovedTenantAccessEndpoint,
    requireExactTenantAdmin,
    resetTenantAccessPassword,
    resendTenantAccessConfirmation,
    resolveTenantAccessRole,
    tenantAccessDbForRequest,
} from './tenantAccessService';

const actor = {
    id: 'admin-1',
    companyId: 'company-1',
    name: 'Tenant Admin',
    role: UserRole.ADMIN,
};

const updatedAt = new Date('2026-07-14T10:00:00.000Z');

function target(overrides: Record<string, unknown> = {}) {
    return {
        id: 'user-2',
        companyId: 'company-1',
        name: 'Technician',
        email: 'tech@example.com',
        username: 'tech',
        passwordHash: 'secret',
        invitedById: null,
        role: UserRole.TECHNICIAN,
        status: UserStatus.APPROVED,
        isActive: true,
        emailVerified: true,
        twoFactorEnabled: false,
        deletedAt: null,
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        updatedAt,
        rankId: 'rank-1',
        rank: {
            id: 'rank-1',
            name: 'Technical Manager',
            level: 3,
            maxManageableLevel: 4,
            canManagePersonnel: true,
            permissions: [],
            canApprove: false,
            canAssignPermissions: false,
            canCreateRanks: false,
            updatedAt: new Date('2026-07-01T00:00:00.000Z'),
        },
        facilityAssignments: [{ facilityId: 'facility-1' }],
        partAssignments: [],
        deviceSessions: [{ lastActiveAt: new Date('2026-07-14T09:59:00.000Z') }],
        ...overrides,
    };
}

function dbWith(targetRow = target()) {
    const db: any = {
        user: {
            findMany: vi.fn().mockResolvedValue([targetRow]),
            findFirst: vi.fn().mockResolvedValue(targetRow),
            count: vi.fn().mockResolvedValue(2),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            create: vi.fn().mockResolvedValue(targetRow),
        },
        rank: { findFirst: vi.fn().mockResolvedValue(targetRow.rank) },
        facility: { findMany: vi.fn().mockResolvedValue([{ id: 'facility-1' }]) },
        facilityAssignment: { deleteMany: vi.fn(), createMany: vi.fn() },
        partAssignment: { deleteMany: vi.fn(), createMany: vi.fn() },
        refreshToken: { updateMany: vi.fn() },
        deviceSession: { updateMany: vi.fn() },
        activityLog: { create: vi.fn() },
        $queryRaw: vi.fn().mockResolvedValue([]),
    };
    db.$transaction = vi.fn().mockImplementation((callback: (tx: any) => unknown) => callback(db));
    return db;
}

beforeEach(() => {
    vi.clearAllMocks();
    ensureActiveAdminRemains.mockResolvedValue(undefined);
    revokePersonnelSessions.mockResolvedValue(undefined);
    validatePersonnelAssignments.mockResolvedValue(undefined);
    writePersonnelAudit.mockResolvedValue(undefined);
    prepareUserAuthorizationBarrierStrict.mockResolvedValue(undefined);
    setUserAuthorizationVersionFromBarrierStrict.mockResolvedValue(undefined);
    lockTenantQuota.mockResolvedValue({ allowed: true, max: 100, current: 1 });
    getTenantPrisma.mockReturnValue({ tenant: true });
    invalidateUserCacheAcrossInstances.mockResolvedValue(undefined);
    disconnectPersonnelSocketsAcrossInstances.mockResolvedValue(0);
    sendPasswordResetEmail.mockResolvedValue(true);
    sendVerificationEmail.mockResolvedValue(true);
});

function lockFor(row = target(), currentActor = actor) {
    lockContext.mockResolvedValue({
        actor: { ...currentActor, rank: null, facilityIds: [] },
        targets: [row],
    });
}

function lockForCreate(currentActor = actor) {
    lockContext.mockResolvedValue({
        actor: { ...currentActor, rank: null, facilityIds: [] },
        targets: [],
    });
}

describe('tenant access contract', () => {
    it('never accepts SUPER_ADMIN as an assignable tenant role', () => {
        expect(() => resolveTenantAccessRole('SUPER_ADMIN')).toThrowError(
            expect.objectContaining({ code: 'TENANT_SUPER_ADMIN_FORBIDDEN' }),
        );
        expect(resolveTenantAccessRole('manager')).toBe(UserRole.MANAGER);
    });

    it('returns a redacted DTO with rank summary and device-session activity only', async () => {
        const db = dbWith();
        const [row] = await listTenantAccess(db, actor);

        expect(row).toMatchObject({
            id: 'user-2',
            accessRole: UserRole.TECHNICIAN,
            operationalRank: { id: 'rank-1', name: 'Technical Manager' },
            lastActiveAt: '2026-07-14T09:59:00.000Z',
            version: updatedAt.toISOString(),
        });
        expect(row).not.toHaveProperty('passwordHash');
        expect(row).not.toHaveProperty('username');
        expect(row).not.toHaveProperty('rank.level');
        expect(db.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ role: { not: UserRole.SUPER_ADMIN }, _includeDeleted: true }),
        }));
    });

    it('exposes only server-computed actions and never offers SUPER_ADMIN assignment', async () => {
        const db = dbWith(target({ id: actor.id, role: UserRole.ADMIN }));
        const [row] = await listTenantAccess(db, actor);

        expect(row.allowedActions).not.toContain('CHANGE_ROLE');
        expect(row.allowedActions).not.toContain('DEACTIVATE');
        expect(row.denialReasons.CHANGE_ROLE).toBe('SELF_ACCOUNT_CHANGE_FORBIDDEN');
        expect(row.assignableRoles).toEqual([
            UserRole.ADMIN,
            UserRole.MANAGER,
            UserRole.TECHNICIAN,
            UserRole.VIEWER,
            UserRole.REQUESTER,
        ]);
        expect(row.assignableRoles).not.toContain(UserRole.SUPER_ADMIN as never);
    });

    it('denies SUPER_ADMIN even though the global hierarchy treats it as above ADMIN', async () => {
        await expect(listTenantAccess(dbWith(), { ...actor, role: UserRole.SUPER_ADMIN }))
            .rejects.toMatchObject({ code: 'TENANT_ACCESS_ADMIN_REQUIRED' });
    });

    it('enforces the exact role at the route boundary, not just in the service', () => {
        const next = vi.fn();
        const res = { status: vi.fn().mockReturnThis(), json: vi.fn() } as any;
        requireExactTenantAdmin({ user: { role: UserRole.SUPER_ADMIN } } as any, res, next);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            error: { code: 'TENANT_ACCESS_ADMIN_REQUIRED', message: expect.any(String) },
        }));
        expect(next).not.toHaveBeenCalled();
    });
});

describe('tenant access mutation guards', () => {
    it('rejects stale expectedVersion before any write', async () => {
        const db = dbWith();
        lockContext.mockResolvedValue({
            actor: { ...actor, rank: null, facilityIds: [] },
            targets: [target()],
        });

        await expect(changeTenantAccessRole(
            db,
            actor,
            'user-2',
            '2026-07-14T09:00:00.000Z',
            UserRole.MANAGER,
        )).rejects.toMatchObject({ code: 'STALE_VERSION' });
        expect(db.user.updateMany).not.toHaveBeenCalled();
    });

    it('rejects self role mutation and does not touch the database', async () => {
        const db = dbWith(target({ id: actor.id, role: UserRole.ADMIN }));
        lockContext.mockResolvedValue({
            actor: { ...actor, rank: null, facilityIds: [] },
            targets: [target({ id: actor.id, role: UserRole.ADMIN })],
        });

        await expect(changeTenantAccessRole(
            db,
            actor,
            actor.id,
            updatedAt.toISOString(),
            UserRole.MANAGER,
        )).rejects.toMatchObject({ code: 'SELF_ACCOUNT_CHANGE_FORBIDDEN' });
        expect(db.user.updateMany).not.toHaveBeenCalled();
    });

    it('returns a tenant-safe not-found for a foreign or missing target before locking', async () => {
        const db = dbWith();
        db.user.findFirst.mockResolvedValueOnce(null);

        await expect(changeTenantAccessRole(
            db,
            actor,
            'foreign-user',
            updatedAt.toISOString(),
            UserRole.MANAGER,
        )).rejects.toMatchObject({ code: 'TENANT_ACCESS_TARGET_NOT_FOUND', statusCode: 404 });
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('never allows a SUPER_ADMIN target through the tenant surface', async () => {
        const db = dbWith();
        db.user.findFirst.mockResolvedValueOnce(target({ role: UserRole.SUPER_ADMIN }));

        await expect(changeTenantAccessRole(
            db,
            actor,
            'platform-user',
            updatedAt.toISOString(),
            UserRole.MANAGER,
        )).rejects.toMatchObject({ code: 'TENANT_SUPER_ADMIN_FORBIDDEN', statusCode: 403 });
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('passes the last-active-admin invariant to the transaction guard', async () => {
        const db = dbWith(target({ id: 'peer-admin', role: UserRole.ADMIN }));
        lockContext.mockResolvedValue({
            actor: { ...actor, rank: null, facilityIds: [] },
            targets: [target({ id: 'peer-admin', role: UserRole.ADMIN })],
        });
        ensureActiveAdminRemains.mockRejectedValueOnce(
            new ConflictError('At least one active tenant ADMIN must remain', 'LAST_ACTIVE_ADMIN_REQUIRED'),
        );

        await expect(changeTenantAccessRole(
            db,
            actor,
            'peer-admin',
            updatedAt.toISOString(),
            UserRole.MANAGER,
        )).rejects.toMatchObject({ code: 'LAST_ACTIVE_ADMIN_REQUIRED' });
        expect(db.user.updateMany).not.toHaveBeenCalled();
    });
});

describe('legacy personnel payload boundary', () => {
    it('identifies security fields without treating operational name as legacy', () => {
        expect(findLegacyTenantAccessFields({ name: 'A', email: 'a@example.com', role: 'ADMIN' }))
            .toEqual(['email', 'role']);
        expect(findLegacyTenantAccessFields({ name: 'A', facilityIds: [] })).toEqual([]);
    });

    it('returns a standard 400 and never calls next for moved fields', () => {
        const next = vi.fn();
        const res = { status: vi.fn().mockReturnThis(), json: vi.fn() } as any;
        rejectLegacyTenantAccessPayload({ body: { name: 'A', email: 'a@example.com' } } as any, res, next);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            error: { code: 'FIELD_MOVED_TO_TENANT_ACCESS', message: expect.any(String) },
        }));
        expect(next).not.toHaveBeenCalled();
    });
});

describe('tenant access helper and DTO edge cases', () => {
    it('covers exact-admin, route, role, endpoint, and assignment validation guards', () => {
        expect(() => assertExactTenantAdmin(actor)).not.toThrow();
        expect(() => assertExactTenantAdmin({ role: UserRole.MANAGER })).toThrowError(
            expect.objectContaining({ code: 'TENANT_ACCESS_ADMIN_REQUIRED' }),
        );
        expect(resolveTenantAccessRole(undefined)).toBe(UserRole.TECHNICIAN);
        expect(resolveTenantAccessRole(' viewer ')).toBe(UserRole.VIEWER);
        expect(() => resolveTenantAccessRole(42)).toThrowError(
            expect.objectContaining({ code: 'INVALID_ACCESS_ROLE' }),
        );
        expect(() => resolveTenantAccessRole('unknown')).toThrowError(
            expect.objectContaining({ code: 'INVALID_ACCESS_ROLE' }),
        );

        const next = vi.fn();
        const res = { status: vi.fn().mockReturnThis(), json: vi.fn() } as any;
        requireExactTenantAdmin({} as any, res, next);
        expect(res.status).toHaveBeenCalledWith(401);
        requireExactTenantAdmin({ user: actor } as any, res, next);
        expect(next).toHaveBeenCalledOnce();
        requireExactTenantAdmin({ user: { role: UserRole.MANAGER } } as any, res, next);
        expect(res.status).toHaveBeenLastCalledWith(403);

        rejectMovedTenantAccessEndpoint({} as any, res, next);
        expect(res.status).toHaveBeenLastCalledWith(400);
        expect(findLegacyTenantAccessFields({ field: 'role', value: 'VIEWER' })).toEqual(['role']);
        expect(findLegacyTenantAccessFields(null)).toEqual([]);
        expect(findLegacyTenantAccessFields(['role'])).toEqual([]);

        const noLegacyNext = vi.fn();
        rejectLegacyTenantAccessPayload({ body: { name: 'Operational name', field: 'facilityIds' } } as any, res, noLegacyNext);
        expect(noLegacyNext).toHaveBeenCalledOnce();
    });

    it('maps deleted, inactive, pending, and active-admin users to safe capabilities', async () => {
        const rows = [
            target({ id: 'deleted', deletedAt: new Date('2026-07-13T00:00:00.000Z'), isActive: false }),
            target({ id: 'inactive', isActive: false, status: UserStatus.PENDING }),
            target({ id: 'pending', status: UserStatus.PENDING }),
            target({ id: 'active-admin', role: UserRole.ADMIN }),
            target({ id: 'no-session', deviceSessions: [], rank: null, updatedAt: 'legacy-version' }),
        ];
        const db = dbWith();
        db.user.findMany.mockResolvedValue(rows);
        db.user.count.mockResolvedValue(1);

        const mapped = await listTenantAccess(db, actor);
        const deleted = mapped.find((row) => row.id === 'deleted')!;
        expect(deleted.allowedActions).toContain('RESTORE');
        expect(deleted.allowedActions).not.toContain('RESET_PASSWORD');
        expect(deleted.denialReasons.ACTIVATE).toBe('RESTORE_REQUIRED');
        expect(deleted.denialReasons.DEACTIVATE).toBe('PERSONNEL_ALREADY_DELETED');

        const inactive = mapped.find((row) => row.id === 'inactive')!;
        expect(inactive.allowedActions).toContain('ACTIVATE');
        expect(inactive.denialReasons.DEACTIVATE).toBe('PERSONNEL_ALREADY_INACTIVE');
        const pending = mapped.find((row) => row.id === 'pending')!;
        expect(pending.allowedActions).toContain('APPROVE');
        expect(pending.allowedActions).toContain('RESEND_CONFIRMATION');
        const activeAdmin = mapped.find((row) => row.id === 'active-admin')!;
        expect(activeAdmin.denialReasons.DEACTIVATE).toBe('LAST_ACTIVE_ADMIN_REQUIRED');
        expect(activeAdmin.denialReasons.CHANGE_ROLE).toBe('LAST_ACTIVE_ADMIN_REQUIRED');
        expect(mapped.find((row) => row.id === 'no-session')!.lastActiveAt).toBeNull();

        db.user.findFirst.mockResolvedValueOnce({ ...target(), role: UserRole.SUPER_ADMIN });
        await expect(getTenantAccessUser(db, actor, 'platform-user')).rejects.toMatchObject({
            code: 'TENANT_SUPER_ADMIN_FORBIDDEN',
        });
        db.user.findFirst.mockResolvedValueOnce(null);
        await expect(getTenantAccessUser(db, actor, 'missing')).rejects.toMatchObject({
            code: 'TENANT_ACCESS_TARGET_NOT_FOUND',
        });
    });
});

describe('tenant access role mutations', () => {
    it('changes a role atomically, revokes sessions, and returns the refreshed DTO', async () => {
        const db = dbWith();
        lockFor(target({ role: UserRole.TECHNICIAN }));

        await expect(changeTenantAccessRole(
            db,
            actor,
            'user-2',
            updatedAt.toISOString(),
            UserRole.MANAGER,
        )).resolves.toMatchObject({ id: 'user-2' });
        expect(db.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: 'user-2', updatedAt }),
            data: expect.objectContaining({ role: UserRole.MANAGER, updatedAt: expect.any(Date) }),
        }));
        expect(revokePersonnelSessions).toHaveBeenCalledWith(db, ['user-2']);
        expect(writePersonnelAudit).toHaveBeenCalledWith(
            db,
            expect.objectContaining({ id: actor.id }),
            LogAction.UPDATE,
            'user-2',
            expect.any(String),
            expect.objectContaining({ previousRole: UserRole.TECHNICIAN }),
        );
    });

    it('keeps an already-equal role idempotent and rejects invalid or deleted targets', async () => {
        const db = dbWith();
        lockFor(target({ role: UserRole.TECHNICIAN }));
        await changeTenantAccessRole(db, actor, 'user-2', updatedAt.toISOString(), UserRole.TECHNICIAN);
        expect(ensureActiveAdminRemains).not.toHaveBeenCalled();
        expect(db.user.updateMany).not.toHaveBeenCalled();

        await expect(changeTenantAccessRole(db, actor, 'user-2', undefined, UserRole.MANAGER))
            .rejects.toMatchObject({ code: 'EXPECTED_VERSION_REQUIRED' });
        lockFor(target({ deletedAt: new Date('2026-07-13T00:00:00.000Z') }));
        await expect(changeTenantAccessRole(db, actor, 'user-2', updatedAt.toISOString(), UserRole.MANAGER))
            .rejects.toMatchObject({ code: 'PERSONNEL_DELETED' });
    });
});

describe('tenant access state, scope, and rank mutations', () => {
    it('supports activate, deactivate, approve, and restore through explicit actions only', async () => {
        const cases: Array<{ action: 'ACTIVATE' | 'DEACTIVATE' | 'APPROVE' | 'RESTORE'; row: any }> = [
            { action: 'ACTIVATE', row: target({ isActive: false }) },
            { action: 'DEACTIVATE', row: target() },
            { action: 'APPROVE', row: target({ status: UserStatus.PENDING }) },
            { action: 'RESTORE', row: target({ deletedAt: new Date('2026-07-13T00:00:00.000Z'), isActive: false }) },
        ];
        for (const entry of cases) {
            const db = dbWith();
            lockFor(entry.row);
            await expect(changeTenantAccessState(db, actor, 'user-2', updatedAt.toISOString(), { action: entry.action }))
                .resolves.toMatchObject({ id: 'user-2' });
            expect(db.user.updateMany).toHaveBeenCalledOnce();
            expect(revokePersonnelSessions).toHaveBeenCalledWith(db, ['user-2']);
        }

        const db = dbWith();
        lockFor(target());
        await expect(changeTenantAccessState(db, actor, 'user-2', updatedAt.toISOString(), {
            action: 'DEACTIVATE',
            isActive: true,
        })).rejects.toMatchObject({ code: 'AMBIGUOUS_ACCESS_STATE' });
        expect(db.user.updateMany).not.toHaveBeenCalled();
    });

    it('rejects invalid state payloads and state transitions before writes', async () => {
        const db = dbWith();
        await expect(changeTenantAccessState(db, actor, 'user-2', updatedAt.toISOString(), {}))
            .rejects.toMatchObject({ code: 'NO_ACCESS_CHANGES' });
        await expect(changeTenantAccessState(db, actor, 'user-2', updatedAt.toISOString(), { isActive: 'yes' as any }))
            .rejects.toMatchObject({ code: 'AMBIGUOUS_ACCESS_STATE' });
        await expect(changeTenantAccessState(db, actor, 'user-2', updatedAt.toISOString(), { status: 'NOT_A_STATUS' as any }))
            .rejects.toMatchObject({ code: 'AMBIGUOUS_ACCESS_STATE' });

        const transitions: Array<{ action: 'ACTIVATE' | 'DEACTIVATE' | 'APPROVE' | 'RESTORE'; row: any; code: string }> = [
            { action: 'RESTORE', row: target(), code: 'INVALID_ACCESS_STATE' },
            { action: 'DEACTIVATE', row: target({ deletedAt: new Date('2026-07-13T00:00:00.000Z') }), code: 'INVALID_ACCESS_STATE' },
            { action: 'ACTIVATE', row: target({ deletedAt: new Date('2026-07-13T00:00:00.000Z'), isActive: false }), code: 'INVALID_ACCESS_STATE' },
            { action: 'APPROVE', row: target({ status: UserStatus.APPROVED }), code: 'INVALID_PERSONNEL_STATUS' },
        ];
        for (const entry of transitions) {
            const stateDb = dbWith();
            lockFor(entry.row);
            await expect(changeTenantAccessState(stateDb, actor, 'user-2', updatedAt.toISOString(), { action: entry.action }))
                .rejects.toMatchObject({ code: entry.code });
            expect(stateDb.user.updateMany).not.toHaveBeenCalled();
        }
    });

    it('replaces facility scope with tenant-scoped assignments and validates inputs', async () => {
        const db = dbWith();
        lockFor(target({ partAssignments: [{ partId: 'part-1' }] }));
        await expect(changeTenantAccessFacilities(db, actor, 'user-2', updatedAt.toISOString(), ['facility-1', 'facility-2']))
            .resolves.toMatchObject({ id: 'user-2' });
        expect(validatePersonnelAssignments).toHaveBeenCalledWith(db, expect.objectContaining({ id: actor.id }), {
            facilityIds: ['facility-1', 'facility-2'],
            partIds: ['part-1'],
            effectiveFacilityIds: ['facility-1', 'facility-2'],
        });
        expect(db.facilityAssignment.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-2' } });
        expect(db.facilityAssignment.createMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.arrayContaining([{ userId: 'user-2', facilityId: 'facility-1', companyId: actor.companyId }]),
        }));

        await expect(changeTenantAccessFacilities(db, actor, 'user-2', updatedAt.toISOString(), ['facility-1', 'facility-1']))
            .rejects.toMatchObject({ code: 'DUPLICATE_ASSIGNMENT' });
        await expect(changeTenantAccessFacilities(db, actor, 'user-2', updatedAt.toISOString(), 'facility-1' as any))
            .rejects.toMatchObject({ code: 'INVALID_ASSIGNMENTS' });
        lockFor(target({ deletedAt: new Date('2026-07-13T00:00:00.000Z') }));
        await expect(changeTenantAccessFacilities(db, actor, 'user-2', updatedAt.toISOString(), []))
            .rejects.toMatchObject({ code: 'PERSONNEL_DELETED' });
    });

    it('changes and clears operational ranks with tenant-safe validation', async () => {
        const db = dbWith();
        lockFor();
        await changeTenantOperationalRank(db, actor, 'user-2', updatedAt.toISOString(), 'rank-2');
        expect(db.rank.findFirst).toHaveBeenCalledWith({ where: { id: 'rank-2' } });
        expect(db.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ rankId: 'rank-2' }),
        }));

        lockFor();
        await changeTenantOperationalRank(db, actor, 'user-2', updatedAt.toISOString(), null);
        expect(db.user.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({ rankId: null }),
        }));

        await expect(changeTenantOperationalRank(db, actor, 'user-2', updatedAt.toISOString(), 123 as any))
            .rejects.toMatchObject({ code: 'INVALID_OPERATIONAL_RANK' });
        db.rank.findFirst.mockResolvedValueOnce(null);
        lockFor();
        await expect(changeTenantOperationalRank(db, actor, 'user-2', updatedAt.toISOString(), 'missing-rank'))
            .rejects.toMatchObject({ code: 'INVALID_OPERATIONAL_RANK' });
    });

    it('rejects self-scoping changes before assignment or rank writes', async () => {
        const db = dbWith(target({ id: actor.id }));
        lockFor(target({ id: actor.id }));
        await expect(changeTenantAccessFacilities(db, actor, actor.id, updatedAt.toISOString(), ['facility-1']))
            .rejects.toMatchObject({ code: 'SELF_ACCOUNT_CHANGE_FORBIDDEN' });
        expect(validatePersonnelAssignments).not.toHaveBeenCalled();

        lockFor(target({ id: actor.id }));
        await expect(changeTenantOperationalRank(db, actor, actor.id, updatedAt.toISOString(), 'rank-2'))
            .rejects.toMatchObject({ code: 'SELF_ACCOUNT_CHANGE_FORBIDDEN' });
        expect(db.rank.findFirst).not.toHaveBeenCalled();
    });
});

describe('tenant access email and account lifecycle mutations', () => {
    it('resets active passwords and resends pending confirmations', async () => {
        const db = dbWith();
        lockFor();
        await expect(resetTenantAccessPassword(db, actor, 'user-2', updatedAt.toISOString()))
            .resolves.toMatchObject({ id: 'user-2' });
        expect(db.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ passwordResetToken: expect.any(String), passwordResetExpires: expect.any(Date) }),
        }));

        const pendingDb = dbWith(target({ status: UserStatus.PENDING }));
        lockFor(target({ status: UserStatus.PENDING }));
        await expect(resendTenantAccessConfirmation(pendingDb, actor, 'user-2', updatedAt.toISOString()))
            .resolves.toMatchObject({ id: 'user-2' });
        expect(pendingDb.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ emailVerificationToken: expect.any(String), emailVerificationExpires: expect.any(Date) }),
        }));

        const inactiveDb = dbWith(target({ isActive: false }));
        lockFor(target({ isActive: false }));
        await expect(resetTenantAccessPassword(inactiveDb, actor, 'user-2', updatedAt.toISOString()))
            .rejects.toMatchObject({ code: 'PERSONNEL_INACTIVE' });
        const nonPendingDb = dbWith(target({ status: UserStatus.APPROVED }));
        lockFor(target({ status: UserStatus.APPROVED }));
        await expect(resendTenantAccessConfirmation(nonPendingDb, actor, 'user-2', updatedAt.toISOString()))
            .rejects.toMatchObject({ code: 'INVALID_PERSONNEL_STATUS' });
    });

    it('creates a pending account with assignments and handles quota, email, and rank guards', async () => {
        const db = dbWith();
        const newUser = target({ id: 'new-user', status: UserStatus.PENDING });
        db.user.findFirst.mockReset();
        db.user.findFirst.mockResolvedValueOnce(null).mockResolvedValue(newUser);
        db.user.create.mockResolvedValue(newUser);
        lockForCreate();
        await expect(createTenantAccess(db, actor, {
            name: 'New Technician',
            email: 'NEW@EXAMPLE.COM',
            accessRole: 'technician',
            operationalRankId: 'rank-1',
            facilityIds: ['facility-1'],
            partIds: ['part-1'],
        })).resolves.toMatchObject({ id: 'new-user' });
        expect(db.user.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                name: 'New Technician',
                email: 'new@example.com',
                role: UserRole.TECHNICIAN,
                status: UserStatus.PENDING,
                rankId: 'rank-1',
            }),
        }));
        expect(db.facilityAssignment.createMany).toHaveBeenCalled();
        expect(db.partAssignment.createMany).toHaveBeenCalled();

        const duplicate = dbWith();
        await expect(createTenantAccess(duplicate, actor, { name: 'Existing', email: 'existing@example.com' }))
            .rejects.toMatchObject({ code: 'EMAIL_ALREADY_IN_USE' });

        const quotaDb = dbWith();
        quotaDb.user.findFirst.mockResolvedValueOnce(null);
        lockForCreate();
        lockTenantQuota.mockResolvedValueOnce({ allowed: false, max: 1, current: 1 });
        await expect(createTenantAccess(quotaDb, actor, { name: 'Quota User', email: 'quota@example.com' }))
            .rejects.toMatchObject({ code: 'USER_LIMIT_REACHED' });
        expect(quotaDb.user.create).not.toHaveBeenCalled();

        await expect(createTenantAccess(db, actor, { name: 'x', email: 'bad' }))
            .rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
        await expect(createTenantAccess(db, actor, { name: 'Valid', email: 'valid@example.com', facilityIds: ['x', 'x'] }))
            .rejects.toMatchObject({ code: 'DUPLICATE_ASSIGNMENT' });
        await expect(createTenantAccess(db, actor, { name: 'Valid', email: 'valid@example.com', operationalRankId: 5 as any }))
            .rejects.toMatchObject({ code: 'INVALID_OPERATIONAL_RANK' });
    });

    it('returns the tenant-scoped Prisma client for request handlers', () => {
        expect(tenantAccessDbForRequest(actor.companyId)).toEqual({ tenant: true });
        expect(getTenantPrisma).toHaveBeenCalledWith(actor.companyId);
    });

    it.each([
        ['create', 'false'],
        ['create', 'reject'],
        ['approve', 'false'],
        ['approve', 'reject'],
        ['reset', 'false'],
        ['reset', 'reject'],
        ['resend', 'false'],
        ['resend', 'reject'],
    ] as const)('fails closed and durably records %s email %s outcomes', async (flow, failureMode) => {
        const pending = target({ status: UserStatus.PENDING });
        const db = dbWith(flow === 'approve' || flow === 'resend' ? pending : target());
        const emailMock = flow === 'reset' ? sendPasswordResetEmail : sendVerificationEmail;
        if (failureMode === 'false') emailMock.mockResolvedValueOnce(false);
        else emailMock.mockRejectedValueOnce(new Error('provider failure containing client_secret=redacted'));

        let operation: Promise<unknown>;
        if (flow === 'create') {
            const created = target({ id: 'new-user', status: UserStatus.PENDING });
            db.user.findFirst.mockReset();
            db.user.findFirst.mockResolvedValueOnce(null).mockResolvedValue(created);
            db.user.create.mockResolvedValue(created);
            lockForCreate();
            operation = createTenantAccess(db, actor, {
                name: 'New User',
                email: 'new@example.com',
            });
        } else if (flow === 'approve') {
            lockFor(pending);
            operation = changeTenantAccessState(db, actor, 'user-2', updatedAt.toISOString(), { action: 'APPROVE' });
        } else if (flow === 'reset') {
            lockFor();
            operation = resetTenantAccessPassword(db, actor, 'user-2', updatedAt.toISOString());
        } else {
            lockFor(pending);
            operation = resendTenantAccessConfirmation(db, actor, 'user-2', updatedAt.toISOString());
        }

        await expect(operation).rejects.toMatchObject({
            statusCode: 503,
            code: 'TENANT_ACCESS_EMAIL_DELIVERY_FAILED',
        });
        expect(writePersonnelAudit).toHaveBeenCalledWith(
            db,
            expect.objectContaining({ companyId: actor.companyId }),
            LogAction.UPDATE,
            flow === 'create' ? 'new-user' : 'user-2',
            'Tenant access external effect outcome',
            expect.objectContaining({
                effect: flow === 'reset' ? 'password-reset-email' : 'verification-email',
                outcome: 'failed',
            }),
        );
        expect(mockLogger.error).toHaveBeenCalledWith(
            'Tenant access email delivery failed',
            expect.objectContaining({ userId: flow === 'create' ? 'new-user' : 'user-2' }),
        );
        expect(JSON.stringify(mockLogger.error.mock.calls)).not.toContain('client_secret');
    });
});

describe('tenant access distributed authorization propagation', () => {
    it('keeps the durable gate authoritative when best-effort fanout has no acknowledgement', async () => {
        const db = dbWith();
        lockFor(target({ role: UserRole.TECHNICIAN }));
        invalidateUserCacheAcrossInstances.mockRejectedValueOnce(new Error('redis unavailable'));

        await expect(changeTenantAccessRole(
            db,
            actor,
            'user-2',
            updatedAt.toISOString(),
            UserRole.MANAGER,
        )).resolves.toMatchObject({ id: 'user-2' });
        expect(disconnectPersonnelSocketsAcrossInstances).toHaveBeenCalledWith(
            actor.companyId,
            ['user-2'],
            'authorization-changed',
        );
        expect(writePersonnelAudit).toHaveBeenCalledWith(
            db,
            expect.objectContaining({ id: actor.id }),
            LogAction.UPDATE,
            'user-2',
            'Tenant access external effect outcome',
            expect.objectContaining({ effect: 'authorization-fanout', outcome: 'failed' }),
        );
    });

    it('does not attempt external completion when the transactional audit fails', async () => {
        const db = dbWith();
        lockFor(target({ role: UserRole.TECHNICIAN }));
        writePersonnelAudit.mockRejectedValueOnce(new Error('audit unavailable'));

        await expect(changeTenantAccessRole(
            db,
            actor,
            'user-2',
            updatedAt.toISOString(),
            UserRole.MANAGER,
        )).rejects.toThrow('audit unavailable');
        expect(prepareUserAuthorizationBarrierStrict).toHaveBeenCalledOnce();
        expect(setUserAuthorizationVersionFromBarrierStrict).toHaveBeenCalledOnce();
        expect(invalidateUserCacheAcrossInstances).not.toHaveBeenCalled();
        expect(disconnectPersonnelSocketsAcrossInstances).not.toHaveBeenCalled();
    });

    it('fails closed after commit when the durable barrier cannot be finalized', async () => {
        const db = dbWith();
        lockFor(target({ role: UserRole.TECHNICIAN }));
        setUserAuthorizationVersionFromBarrierStrict.mockRejectedValueOnce(new Error('redis unavailable'));

        await expect(changeTenantAccessRole(
            db,
            actor,
            'user-2',
            updatedAt.toISOString(),
            UserRole.MANAGER,
        )).rejects.toMatchObject({
            statusCode: 503,
            code: 'AUTHORIZATION_BARRIER_FINALIZATION_FAILED',
        });
        expect(invalidateUserCacheAcrossInstances).not.toHaveBeenCalled();
        expect(disconnectPersonnelSocketsAcrossInstances).not.toHaveBeenCalled();
        expect(writePersonnelAudit).toHaveBeenCalledWith(
            db,
            expect.objectContaining({ id: actor.id }),
            LogAction.UPDATE,
            'user-2',
            'Tenant access external effect outcome',
            expect.objectContaining({ effect: 'authorization-propagation', outcome: 'failed' }),
        );
    });

    it('reports compensation failure while leaving authorization blocked', async () => {
        const db = dbWith();
        lockFor(target({ role: UserRole.TECHNICIAN }));
        writePersonnelAudit.mockRejectedValueOnce(new Error('audit unavailable'));
        setUserAuthorizationVersionFromBarrierStrict.mockRejectedValueOnce(new Error('redis unavailable'));

        await expect(changeTenantAccessRole(
            db,
            actor,
            'user-2',
            updatedAt.toISOString(),
            UserRole.MANAGER,
        )).rejects.toMatchObject({
            statusCode: 503,
            code: 'AUTHORIZATION_BARRIER_RECONCILIATION_FAILED',
        });
        expect(invalidateUserCacheAcrossInstances).not.toHaveBeenCalled();
    });
});
