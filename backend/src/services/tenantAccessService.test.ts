import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    LogAction,
    NotificationReconciliationDecision,
    Prisma,
    UserRole,
    UserStatus,
} from '@prisma/client';
import { ConflictError } from '../utils/errors';

const {
    lockContext,
    ensureActiveAdminRemains,
    revokePersonnelSessions,
    validatePersonnelAssignments,
    writePersonnelAudit,
    lockTenantQuota,
    getTenantPrisma,
    checkEmailDeliverability,
} = vi.hoisted(() => ({
    lockContext: vi.fn(),
    ensureActiveAdminRemains: vi.fn(),
    revokePersonnelSessions: vi.fn(),
    validatePersonnelAssignments: vi.fn(),
    writePersonnelAudit: vi.fn(),
    lockTenantQuota: vi.fn(),
    getTenantPrisma: vi.fn(),
    checkEmailDeliverability: vi.fn(),
}));

vi.mock('./personnelAuthorizationService', () => ({
    lockAndReloadPersonnelMutationContext: lockContext,
    ensureActiveAdminRemains,
    revokePersonnelSessions,
    validatePersonnelAssignments,
    writePersonnelAudit,
}));
vi.mock('../middleware/auth', () => ({ invalidateUserCache: vi.fn() }));
vi.mock('../socket/socketServer', () => ({ disconnectPersonnelSockets: vi.fn() }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma }));
vi.mock('../utils/emailDeliverability', () => ({ checkEmailDeliverability }));
vi.mock('./tenantQuotaService', () => ({ lockAndCheckTenantQuota: lockTenantQuota }));
vi.mock('../utils/usernameGenerator', () => ({ generateUsername: vi.fn().mockResolvedValue('new.user') }));
const { baseUserLookup } = vi.hoisted(() => ({ baseUserLookup: vi.fn() }));
vi.mock('../config/database', () => ({ prisma: { user: { findUnique: baseUserLookup } } }));
vi.mock('../config/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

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
    reconcileTenantAccessInvitation,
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

interface NotificationUpdateInput {
    where?: {
        eventType?: string;
        status?: string | { in?: string[] };
        [key: string]: unknown;
    };
    data?: Record<string, unknown>;
}

function notificationUpdateInputs(db: ReturnType<typeof dbWith>): NotificationUpdateInput[] {
    const calls = db.notificationOutbox.updateMany.mock.calls as Array<[NotificationUpdateInput]>;
    return calls.map(([input]) => input);
}

function target(overrides: Record<string, unknown> = {}) {
    return {
        id: 'user-2',
        companyId: 'company-1',
        name: 'Technician',
        email: 'tech@example.com',
        username: 'tech',
        passwordHash: 'secret',
        role: UserRole.TECHNICIAN,
        status: UserStatus.APPROVED,
        isActive: true,
        emailVerified: true,
        twoFactorEnabled: false,
        deletedAt: null,
        updatedAt,
        rankId: 'rank-1',
        rank: { id: 'rank-1', name: 'Technical Manager', level: 3 },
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
        notificationOutbox: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockImplementation(async ({ data }: any) => ({ id: data.id, ...data })),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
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
    lockTenantQuota.mockResolvedValue({ allowed: true, max: 100, current: 1 });
    getTenantPrisma.mockReturnValue({ tenant: true });
    checkEmailDeliverability.mockResolvedValue({ ok: true });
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
            select: expect.objectContaining({
                notificationOutbox: expect.objectContaining({
                    select: expect.objectContaining({ providerNextRetryAt: true }),
                }),
            }),
        }));
    });

    it('serializes invitation resend eligibility from the full user snapshot', async () => {
        const db = dbWith(target({
            status: UserStatus.PENDING,
            emailVerified: true,
            emailVerificationResendAvailableAt: null,
            notificationOutbox: [{
                status: 'SENT',
                deliveryStatus: 'CONFIRMED',
                invitationExpiresAt: new Date('2026-07-18T10:00:00.000Z'),
                lastAttemptAt: updatedAt,
                submittedAt: updatedAt,
                availableAt: updatedAt,
                providerNextRetryAt: new Date('2026-07-18T09:30:00.000Z'),
            }],
        }));

        const [row] = await listTenantAccess(db, actor);

        expect(row.invitation).toMatchObject({ status: 'CONFIRMED', resendAllowed: false });
        expect(Object.keys(row.invitation ?? {}).sort()).toEqual([
            'executionStatus',
            'lastAttemptAt',
            'nextRetryAt',
            'outboxId',
            'quarantinedAt',
            'reconciliationDecision',
            'resendAllowed',
            'resendAvailableAt',
            'status',
            'submittedAt',
            'version',
        ]);
        expect(row.invitation).not.toHaveProperty('providerNextRetryAt');
        expect(row.allowedActions).not.toContain('RESEND_CONFIRMATION');
    });

    it('denies resend capability after the latest invitation complaint', async () => {
        const db = dbWith(target({
            status: UserStatus.PENDING,
            emailVerified: false,
            emailVerificationInvitationId: 'invitation-complained',
            notificationOutbox: [{
                invitationId: 'invitation-complained',
                status: 'SENT',
                deliveryStatus: 'COMPLAINED',
                invitationExpiresAt: new Date('2099-07-18T10:00:00.000Z'),
                lastAttemptAt: updatedAt,
                submittedAt: updatedAt,
                availableAt: updatedAt,
                providerNextRetryAt: null,
            }],
        }));

        const [row] = await listTenantAccess(db, actor);

        expect(row.invitation).toMatchObject({ status: 'COMPLAINED', resendAllowed: false });
        expect(row.allowedActions).not.toContain('RESEND_CONFIRMATION');
        expect(row.allowedActions).not.toContain('APPROVE');
        expect(row.denialReasons.RESEND_CONFIRMATION).toBe('INVITATION_COMPLAINT_RECONSENT_REQUIRED');
        expect(row.denialReasons.APPROVE).toBe('INVITATION_COMPLAINT_RECONSENT_REQUIRED');
    });

    it('preserves complaint capability suppression after lifecycle identifiers are cleared', async () => {
        const db = dbWith(target({
            status: UserStatus.PENDING,
            emailVerified: false,
            emailVerificationInvitationId: null,
            emailVerificationResendAvailableAt: null,
            notificationOutbox: [{
                invitationId: 'invitation-prior-complaint',
                status: 'SENT',
                deliveryStatus: 'COMPLAINED',
                invitationExpiresAt: new Date('2099-07-18T10:00:00.000Z'),
                lastAttemptAt: updatedAt,
                submittedAt: updatedAt,
                availableAt: updatedAt,
                providerNextRetryAt: null,
            }],
        }));

        const [row] = await listTenantAccess(db, actor);

        expect(row.allowedActions).not.toContain('APPROVE');
        expect(row.allowedActions).not.toContain('RESEND_CONFIRMATION');
        expect(row.denialReasons.APPROVE).toBe('INVITATION_COMPLAINT_RECONSENT_REQUIRED');
        expect(row.denialReasons.RESEND_CONFIRMATION).toBe('INVITATION_COMPLAINT_RECONSENT_REQUIRED');
    });

    it.each([
        ['eligible terminal', 'SENT', 'SMTP_ACCEPTED', null, true],
        ['active intent', 'PENDING', 'QUEUED', null, false],
        ['cooldown', 'SENT', 'SMTP_ACCEPTED', new Date('2099-07-18T10:00:00.000Z'), false],
    ] as const)(
        'suppresses approve while exposing separate resend capability and availability for a %s current invitation',
        async (_label, executionStatus, deliveryStatus, resendAvailableAt, resendAllowed) => {
            const db = dbWith(target({
                status: UserStatus.PENDING,
                emailVerified: false,
                emailVerificationInvitationId: 'invitation-current',
                emailVerificationResendAvailableAt: resendAvailableAt,
                notificationOutbox: [{
                    invitationId: 'invitation-current',
                    status: executionStatus,
                    deliveryStatus,
                    invitationExpiresAt: new Date('2099-07-18T10:00:00.000Z'),
                    lastAttemptAt: updatedAt,
                    submittedAt: updatedAt,
                    availableAt: updatedAt,
                    providerNextRetryAt: null,
                }],
            }));

            const [row] = await listTenantAccess(db, actor);

            expect(row.allowedActions).not.toContain('APPROVE');
            expect(row.allowedActions).toContain('RESEND_CONFIRMATION');
            expect(row.invitation?.resendAllowed).toBe(resendAllowed);
        },
    );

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
            target({ id: 'inactive', isActive: false, status: UserStatus.PENDING, emailVerified: false }),
            target({ id: 'pending', status: UserStatus.PENDING, emailVerified: false }),
            target({ id: 'verified-pending', status: UserStatus.PENDING, emailVerified: true }),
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
        expect(pending.allowedActions).not.toContain('RESEND_CONFIRMATION');
        const verifiedPending = mapped.find((row) => row.id === 'verified-pending')!;
        expect(verifiedPending.allowedActions).not.toContain('APPROVE');
        expect(verifiedPending.allowedActions).not.toContain('RESEND_CONFIRMATION');
        expect(verifiedPending.denialReasons.APPROVE).toBe('INVITATION_ALREADY_VERIFIED');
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

describe('operation seats (only ADMIN, MANAGER, TECHNICIAN use one)', () => {
    const full = { allowed: false, max: 3, current: 3 };

    it('refuses a viewer or requester becoming an operation role when the seats are full', async () => {
        for (const from of [UserRole.VIEWER, UserRole.REQUESTER]) {
            const db = dbWith();
            lockFor(target({ role: from }));
            lockTenantQuota.mockResolvedValueOnce(full);

            await expect(changeTenantAccessRole(db, actor, 'user-2', updatedAt.toISOString(), UserRole.TECHNICIAN))
                .rejects.toMatchObject({ statusCode: 403, code: 'USER_LIMIT_REACHED' });
            expect(lockTenantQuota).toHaveBeenLastCalledWith(db, actor.companyId, 'user');
            expect(lockTenantQuota.mock.invocationCallOrder.at(-1)).toBeLessThan(lockContext.mock.invocationCallOrder.at(-1)!);
            expect(db.user.updateMany).not.toHaveBeenCalled();
        }
    });

    it('lets an operation role change, a move to a free role, and an inactive viewer promotion through a full quota', async () => {
        for (const [row, role] of [
            [target({ role: UserRole.TECHNICIAN }), UserRole.MANAGER],
            [target({ role: UserRole.TECHNICIAN }), UserRole.VIEWER],
            [target({ role: UserRole.VIEWER, isActive: false }), UserRole.TECHNICIAN],
        ] as const) {
            const db = dbWith();
            lockFor(row);
            lockTenantQuota.mockResolvedValue(full);
            await expect(changeTenantAccessRole(db, actor, 'user-2', updatedAt.toISOString(), role))
                .resolves.toMatchObject({ id: 'user-2' });
            expect(db.user.updateMany).toHaveBeenCalledOnce();
        }
    });

    it('activates a viewer without a seat but refuses a technician when the seats are full', async () => {
        const viewerDb = dbWith();
        lockFor(target({ role: UserRole.VIEWER, isActive: false }));
        lockTenantQuota.mockResolvedValueOnce(full);
        await changeTenantAccessState(viewerDb, actor, 'user-2', updatedAt.toISOString(), { action: 'ACTIVATE' });
        expect(viewerDb.user.updateMany).toHaveBeenCalledOnce();

        const technicianDb = dbWith();
        lockFor(target({ role: UserRole.TECHNICIAN, isActive: false }));
        lockTenantQuota.mockResolvedValueOnce(full);
        await expect(changeTenantAccessState(technicianDb, actor, 'user-2', updatedAt.toISOString(), { action: 'ACTIVATE' }))
            .rejects.toMatchObject({ code: 'USER_LIMIT_REACHED' });
        expect(technicianDb.user.updateMany).not.toHaveBeenCalled();
    });

    it('creates a viewer or requester at a full seat limit but not a technician', async () => {
        for (const accessRole of [UserRole.VIEWER, UserRole.REQUESTER]) {
            const db = dbWith();
            const newUser = target({ id: 'new-user', role: accessRole, status: UserStatus.PENDING, emailVerified: false });
            db.user.findFirst.mockReset();
            db.user.findFirst.mockResolvedValueOnce(null).mockResolvedValue(newUser);
            db.user.create.mockResolvedValue(newUser);
            lockForCreate();
            lockTenantQuota.mockResolvedValueOnce(full);
            await createTenantAccess(db, actor, { name: 'Free Seat', email: 'free@example.com', accessRole });
            expect(db.user.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ role: accessRole }) }));
        }

        const db = dbWith();
        db.user.findFirst.mockResolvedValueOnce(null);
        lockForCreate();
        lockTenantQuota.mockResolvedValueOnce(full);
        await expect(createTenantAccess(db, actor, {
            name: 'Paid Seat', email: 'paid@example.com', accessRole: UserRole.TECHNICIAN, operationalRankId: 'rank-1',
        })).rejects.toMatchObject({ code: 'USER_LIMIT_REACHED' });
        expect(db.user.create).not.toHaveBeenCalled();
    });
});

describe('tenant access state, scope, and rank mutations', () => {
    it('supports only named activate, deactivate, approve, and restore actions', async () => {
        const cases: Array<{ action: 'ACTIVATE' | 'DEACTIVATE' | 'APPROVE' | 'RESTORE'; row: any; queued: boolean }> = [
            { action: 'ACTIVATE', row: target({ isActive: false }), queued: false },
            { action: 'DEACTIVATE', row: target(), queued: false },
            { action: 'APPROVE', row: target({ status: UserStatus.PENDING, emailVerified: false }), queued: true },
            { action: 'RESTORE', row: target({ deletedAt: new Date('2026-07-13T00:00:00.000Z'), isActive: false }), queued: false },
            { action: 'RESTORE', row: target({
                deletedAt: new Date('2026-07-13T00:00:00.000Z'),
                isActive: false,
                status: UserStatus.PENDING,
                emailVerified: false,
            }), queued: true },
        ];
        for (const entry of cases) {
            const db = dbWith();
            lockFor(entry.row);
            const result = await changeTenantAccessState(
                db, actor, 'user-2', updatedAt.toISOString(), { action: entry.action },
            );
            expect(result).toMatchObject({ data: { id: 'user-2' } });
            expect(result.invitationQueued).toBe(entry.queued);
            expect(db.user.updateMany).toHaveBeenCalledOnce();
            expect(revokePersonnelSessions).toHaveBeenCalledWith(db, ['user-2']);
        }
    });

    it('rejects every inactive-to-active transition when the user quota is full', async () => {
        for (const entry of [
            { action: 'ACTIVATE' as const, row: target({ isActive: false }) },
            {
                action: 'APPROVE' as const,
                row: target({ status: UserStatus.PENDING, emailVerified: false, isActive: false }),
            },
            {
                action: 'RESTORE' as const,
                row: target({ deletedAt: new Date('2026-07-13T00:00:00.000Z'), isActive: false }),
            },
        ]) {
            const db = dbWith();
            lockFor(entry.row);
            lockTenantQuota.mockResolvedValueOnce({ allowed: false, max: 2, current: 2 });

            await expect(changeTenantAccessState(
                db,
                actor,
                'user-2',
                updatedAt.toISOString(),
                { action: entry.action },
            )).rejects.toMatchObject({ code: 'USER_LIMIT_REACHED' });
            expect(db.user.updateMany).not.toHaveBeenCalled();
        }
    });

    it('rejects invalid state payloads and state transitions before writes', async () => {
        const db = dbWith();
        lockFor(target());
        for (const payload of [
            {},
            { isActive: true },
            { status: UserStatus.APPROVED },
            { action: 'ACTIVATE', isActive: true },
        ]) {
            await expect(changeTenantAccessState(
                db, actor, 'user-2', updatedAt.toISOString(), payload as any,
            )).rejects.toMatchObject({ code: 'INVALID_ACCESS_STATE_PAYLOAD' });
        }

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
        const verifiedPendingDb = dbWith();
        lockFor(target({ status: UserStatus.PENDING, emailVerified: true }));
        await expect(changeTenantAccessState(
            verifiedPendingDb, actor, 'user-2', updatedAt.toISOString(), { action: 'APPROVE' },
        )).rejects.toMatchObject({ code: 'INVITATION_TARGET_INELIGIBLE' });
        expect(verifiedPendingDb.user.updateMany).not.toHaveBeenCalled();
        expect(verifiedPendingDb.notificationOutbox.create).not.toHaveBeenCalled();
    });

    it.each([
        ['APPROVE', null],
        ['RESTORE', new Date('2026-07-13T00:00:00.000Z')],
    ] as const)('enforces invitation cooldown for direct %s without side effects', async (action, deletedAt) => {
        const cooling = target({
            status: UserStatus.PENDING,
            isActive: deletedAt === null,
            deletedAt,
            emailVerified: false,
            emailVerificationInvitationId: 'invitation-current',
            emailVerificationResendAvailableAt: new Date('2099-07-18T10:00:00.000Z'),
        });
        const db = dbWith(cooling);
        lockFor(cooling);

        await expect(changeTenantAccessState(
            db,
            actor,
            cooling.id,
            updatedAt.toISOString(),
            { action },
        )).rejects.toMatchObject({ code: 'INVITATION_RESEND_COOLDOWN' });

        expect(db.user.updateMany).not.toHaveBeenCalled();
        expect(db.notificationOutbox.create).not.toHaveBeenCalled();
        expect(revokePersonnelSessions).not.toHaveBeenCalled();
        expect(writePersonnelAudit).not.toHaveBeenCalled();
    });

    it('rejects direct approve for a complained invitation without user, outbox, or audit mutations', async () => {
        const complained = target({
            status: UserStatus.PENDING,
            emailVerified: false,
            emailVerificationInvitationId: 'invitation-complained',
        });
        const db = dbWith(complained);
        db.notificationOutbox.findFirst.mockResolvedValueOnce({ id: 'outbox-complained' });
        lockFor(complained);

        await expect(changeTenantAccessState(
            db,
            actor,
            complained.id,
            updatedAt.toISOString(),
            { action: 'APPROVE' },
        )).rejects.toMatchObject({ code: 'INVITATION_COMPLAINT_RECONSENT_REQUIRED' });

        expect(db.user.updateMany).not.toHaveBeenCalled();
        expect(db.notificationOutbox.create).not.toHaveBeenCalled();
        expect(db.notificationOutbox.updateMany).not.toHaveBeenCalled();
        expect(revokePersonnelSessions).not.toHaveBeenCalled();
        expect(writePersonnelAudit).not.toHaveBeenCalled();
    });

    it('keeps legacy pending personnel with no current invitation approvable', async () => {
        const legacyPending = target({
            status: UserStatus.PENDING,
            emailVerified: false,
            emailVerificationInvitationId: null,
            emailVerificationResendAvailableAt: null,
        });
        const db = dbWith(legacyPending);
        lockFor(legacyPending);

        await expect(changeTenantAccessState(
            db,
            actor,
            legacyPending.id,
            updatedAt.toISOString(),
            { action: 'APPROVE' },
        )).resolves.toMatchObject({ invitationQueued: true });

        expect(db.user.updateMany).toHaveBeenCalledOnce();
        expect(db.notificationOutbox.create).toHaveBeenCalledOnce();
        expect(writePersonnelAudit).toHaveBeenCalledOnce();
    });

    it('queues direct approve for a current lifecycle only after its cooldown has elapsed', async () => {
        const elapsed = target({
            status: UserStatus.PENDING,
            emailVerified: false,
            emailVerificationToken: 'valid-current-token',
            emailVerificationExpires: new Date('2099-07-18T10:00:00.000Z'),
            emailVerificationInvitationId: 'invitation-current',
            emailVerificationResendAvailableAt: new Date('2020-07-18T10:00:00.000Z'),
        });
        const db = dbWith(elapsed);
        lockFor(elapsed);

        await expect(changeTenantAccessState(
            db,
            actor,
            elapsed.id,
            updatedAt.toISOString(),
            { action: 'APPROVE' },
        )).resolves.toMatchObject({ invitationQueued: true });

        expect(db.user.updateMany).toHaveBeenCalledOnce();
        expect(db.notificationOutbox.create).toHaveBeenCalledOnce();
        expect(writePersonnelAudit).toHaveBeenCalledOnce();
    });

    it('blocks approve after complaint history survives deactivate and lifecycle clearing', async () => {
        const complained = target({
            status: UserStatus.PENDING,
            emailVerified: false,
            emailVerificationToken: 'current-token',
            emailVerificationExpires: new Date('2099-07-18T10:00:00.000Z'),
            emailVerificationInvitationId: 'invitation-complained',
            emailVerificationResendAvailableAt: new Date('2020-07-18T10:00:00.000Z'),
        });
        const db = dbWith(complained);
        lockFor(complained);

        await changeTenantAccessState(
            db,
            actor,
            complained.id,
            updatedAt.toISOString(),
            { action: 'DEACTIVATE' },
        );
        expect(db.user.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                emailVerificationToken: null,
                emailVerificationInvitationId: null,
                emailVerificationResendAvailableAt: null,
            }),
        }));

        vi.clearAllMocks();
        const inactiveCleared = target({
            status: UserStatus.PENDING,
            isActive: false,
            deletedAt: null,
            emailVerified: false,
            emailVerificationToken: null,
            emailVerificationExpires: null,
            emailVerificationInvitationId: null,
            emailVerificationResendAvailableAt: null,
        });
        lockFor(inactiveCleared);
        await changeTenantAccessState(
            db,
            actor,
            inactiveCleared.id,
            updatedAt.toISOString(),
            { action: 'ACTIVATE' },
        );

        vi.clearAllMocks();
        const activeCleared = { ...inactiveCleared, isActive: true };
        lockFor(activeCleared);
        db.notificationOutbox.findFirst.mockResolvedValueOnce({ id: 'outbox-prior-complaint' });

        await expect(changeTenantAccessState(
            db,
            actor,
            activeCleared.id,
            updatedAt.toISOString(),
            { action: 'APPROVE' },
        )).rejects.toMatchObject({ code: 'INVITATION_COMPLAINT_RECONSENT_REQUIRED' });

        expect(db.user.updateMany).not.toHaveBeenCalled();
        expect(db.notificationOutbox.create).not.toHaveBeenCalled();
        expect(db.notificationOutbox.updateMany).not.toHaveBeenCalled();
        expect(revokePersonnelSessions).not.toHaveBeenCalled();
        expect(writePersonnelAudit).not.toHaveBeenCalled();
    });

    it('invalidates pending and processing invitation rows without stealing a processing lease', async () => {
        const row = target({
            status: UserStatus.PENDING,
            emailVerified: false,
            emailVerificationInvitationId: 'invitation-1',
            passwordResetToken: 'reset-digest',
            passwordResetExpires: new Date('2099-07-18T10:00:00.000Z'),
            pendingEmail: 'new@example.com',
            pendingEmailChangeToken: 'email-change-digest',
            pendingEmailChangeExpires: new Date('2099-07-18T10:00:00.000Z'),
            pendingEmailChangeIntentId: 'email-change-intent-1',
        });
        const db = dbWith(row);
        lockFor(row);

        await changeTenantAccessState(db, actor, row.id, updatedAt.toISOString(), { action: 'DEACTIVATE' });

        expect(db.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                passwordResetToken: null,
                passwordResetExpires: null,
                pendingEmail: null,
                pendingEmailChangeToken: null,
                pendingEmailChangeExpires: null,
                pendingEmailChangeIntentId: null,
            }),
        }));
        const pendingInvitation = notificationUpdateInputs(db)
            .find((input) => input.where?.eventType === 'TENANT_ACCESS_INVITATION'
                && typeof input.where.status === 'object'
                && input.where.status.in);
        expect(pendingInvitation).toMatchObject({
            where: { status: { in: ['PENDING', 'QUARANTINED'] }, invitationId: 'invitation-1' },
            data: { status: 'DEAD_LETTER', deliveryStatus: 'EXPIRED' },
        });
        const processing = notificationUpdateInputs(db)
            .find((input) => input.where?.eventType === 'TENANT_ACCESS_INVITATION'
                && input.where?.status === 'PROCESSING');
        expect(processing).toBeDefined();
        if (!processing) throw new Error('Expected processing invitation update');
        expect(processing.where).toMatchObject({ status: 'PROCESSING', invitationId: 'invitation-1' });
        expect(processing.data).toMatchObject({ deliveryStatus: 'EXPIRED' });
        expect(processing.data).not.toHaveProperty('status');
        expect(processing.data).not.toHaveProperty('lockToken');
        expect(processing.data).not.toHaveProperty('lockExpiresAt');
        expect(db.notificationOutbox.updateMany.mock.calls).toEqual(expect.arrayContaining([
            [expect.objectContaining({
                where: expect.objectContaining({
                    companyId: actor.companyId,
                    recipientId: row.id,
                    eventType: 'SECURITY_PASSWORD_RESET',
                }),
                data: expect.objectContaining({ deliveryStatus: 'EXPIRED' }),
            })],
            [expect.objectContaining({
                where: expect.objectContaining({
                    companyId: actor.companyId,
                    recipientId: row.id,
                    eventType: { in: ['SECURITY_EMAIL_CHANGE_NEW', 'SECURITY_EMAIL_CHANGE_OLD'] },
                    invitationId: 'email-change-intent-1',
                }),
                data: expect.objectContaining({ deliveryStatus: 'EXPIRED' }),
            })],
        ]));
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
        const storedDigest = db.user.updateMany.mock.calls[0][0].data.passwordResetToken;
        expect(storedDigest).toMatch(/^[0-9a-f]{64}$/);
        expect(db.notificationOutbox.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                eventType: 'SECURITY_PASSWORD_RESET',
                recipientId: 'user-2',
                recipientEmailSnapshot: null,
                payload: Prisma.DbNull,
            }),
        }));

        const pendingDb = dbWith(target({ status: UserStatus.PENDING, emailVerified: false }));
        lockFor(target({ status: UserStatus.PENDING, emailVerified: false }));
        await expect(resendTenantAccessConfirmation(pendingDb, actor, 'user-2', updatedAt.toISOString()))
            .resolves.toMatchObject({ id: 'user-2' });
        expect(pendingDb.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ emailVerificationToken: expect.any(String), emailVerificationExpires: expect.any(Date) }),
        }));
        expect(writePersonnelAudit.mock.calls.at(-1)?.[5]).toEqual(expect.objectContaining({
            expiresAt: expect.any(Date),
        }));
        expect(writePersonnelAudit.mock.calls.at(-1)?.[5]).not.toHaveProperty('invitationId');

        const inactiveDb = dbWith(target({ isActive: false }));
        lockFor(target({ isActive: false }));
        await expect(resetTenantAccessPassword(inactiveDb, actor, 'user-2', updatedAt.toISOString()))
            .rejects.toMatchObject({ code: 'PERSONNEL_INACTIVE' });
        const nonPendingDb = dbWith(target({ status: UserStatus.APPROVED }));
        lockFor(target({ status: UserStatus.APPROVED }));
        await expect(resendTenantAccessConfirmation(nonPendingDb, actor, 'user-2', updatedAt.toISOString()))
            .rejects.toMatchObject({ code: 'INVALID_PERSONNEL_STATUS' });

        const verifiedPendingDb = dbWith(target({ status: UserStatus.PENDING, emailVerified: true }));
        lockFor(target({ status: UserStatus.PENDING, emailVerified: true }));
        await expect(resendTenantAccessConfirmation(
            verifiedPendingDb, actor, 'user-2', updatedAt.toISOString(),
        )).rejects.toMatchObject({ code: 'INVITATION_TARGET_INELIGIBLE' });
        expect(verifiedPendingDb.user.updateMany).not.toHaveBeenCalled();
        expect(verifiedPendingDb.notificationOutbox.create).not.toHaveBeenCalled();
    });

    it('rejects tenant-admin reset suppression before token, session, audit, or outbox mutation', async () => {
        const complained = target({ emailDeliveryComplaintAt: new Date('2026-07-19T08:00:00.000Z') });
        const db = dbWith(complained);
        lockFor(complained);

        await expect(resetTenantAccessPassword(db, actor, complained.id, updatedAt.toISOString()))
            .rejects.toMatchObject({ code: 'SECURITY_EMAIL_COMPLAINT_SUPPRESSED' });

        expect(db.user.updateMany).not.toHaveBeenCalled();
        expect(revokePersonnelSessions).not.toHaveBeenCalled();
        expect(db.notificationOutbox.create).not.toHaveBeenCalled();
        expect(db.notificationOutbox.updateMany).not.toHaveBeenCalled();
        expect(writePersonnelAudit).not.toHaveBeenCalled();
    });

    it('propagates outbox failure so the enclosing reset transaction can roll back', async () => {
        const db = dbWith();
        db.notificationOutbox.create.mockRejectedValueOnce(new Error('outbox unavailable'));
        lockFor();

        await expect(resetTenantAccessPassword(db, actor, 'user-2', updatedAt.toISOString()))
            .rejects.toThrow('outbox unavailable');
        expect(db.user.updateMany).toHaveBeenCalledOnce();
        expect(revokePersonnelSessions).toHaveBeenCalledOnce();
        expect(writePersonnelAudit).not.toHaveBeenCalled();
    });

    it('rejects a direct resend bypass for the current complained invitation without mutations', async () => {
        const complained = target({
            status: UserStatus.PENDING,
            emailVerified: false,
            emailVerificationInvitationId: 'invitation-complained',
        });
        const db = dbWith(complained);
        db.notificationOutbox.findFirst.mockResolvedValueOnce({ id: 'outbox-complained' });
        lockFor(complained);

        await expect(resendTenantAccessConfirmation(db, actor, complained.id, updatedAt.toISOString()))
            .rejects.toMatchObject({ code: 'INVITATION_COMPLAINT_RECONSENT_REQUIRED' });

        expect(db.notificationOutbox.findFirst).toHaveBeenCalledWith({
            where: {
                companyId: actor.companyId,
                recipientId: complained.id,
                eventType: 'TENANT_ACCESS_INVITATION',
                channel: 'EMAIL',
                deliveryStatus: 'COMPLAINED',
            },
            select: { id: true },
        });
        expect(db.notificationOutbox.create).not.toHaveBeenCalled();
        expect(db.user.updateMany).not.toHaveBeenCalled();
        expect(writePersonnelAudit).not.toHaveBeenCalled();
    });

    it('skips a username still held by a soft-deleted user instead of failing on the unique index', async () => {
        const { generateUsername } = await import('../utils/usernameGenerator');
        const actual = await vi.importActual<typeof import('../utils/usernameGenerator')>('../utils/usernameGenerator');
        const run = async (taken: string[]) => {
            vi.mocked(generateUsername).mockImplementationOnce(actual.generateUsername);
            baseUserLookup.mockReset();
            // The base client sees deleted rows; the tenant client would have hidden this one.
            baseUserLookup.mockImplementation(async ({ where }: { where: { username_companyId: { username: string; companyId: string } } }) => (
                taken.includes(where.username_companyId.username) ? { id: 'deleted-user', deletedAt: new Date('2026-10-01') } : null
            ));
            const db = dbWith();
            const newUser = target({ id: 'new-user', status: UserStatus.PENDING, emailVerified: false });
            db.user.findFirst.mockReset();
            db.user.findFirst.mockResolvedValueOnce(null).mockResolvedValue(newUser);
            db.user.create.mockResolvedValue(newUser);
            lockForCreate();
            await createTenantAccess(db, actor, { name: 'Mehmet Yılmaz', email: 'mehmet2@example.com', operationalRankId: 'rank-1' });
            expect(baseUserLookup).toHaveBeenCalledWith({
                where: { username_companyId: { username: 'mehmet.yilmaz', companyId: actor.companyId } },
                // Existence only: a base-client lookup never loads the password hash.
                select: { id: true },
            });
            return db.user.create.mock.calls[0][0].data.username;
        };

        expect(await run(['mehmet.yilmaz'])).toBe('mehmet.yilmaz2');
        // Non-colliding names are unchanged.
        expect(await run([])).toBe('mehmet.yilmaz');
    });

    describe('when a concurrent invite takes the username first', () => {
        const usernameTaken = Object.assign(new Error('Unique constraint failed'), {
            code: 'P2002', meta: { target: ['username', 'companyId'] },
        });

        async function invite(createResults: unknown[], usernames: string[]) {
            const { generateUsername } = await import('../utils/usernameGenerator');
            for (const name of usernames) vi.mocked(generateUsername).mockResolvedValueOnce(name);
            const db = dbWith();
            const newUser = target({ id: 'new-user', status: UserStatus.PENDING, emailVerified: false });
            db.user.findFirst.mockReset();
            // One email-existence check per attempt, then the created account is read back.
            createResults.forEach(() => db.user.findFirst.mockResolvedValueOnce(null));
            db.user.findFirst.mockResolvedValue(newUser);
            for (const result of createResults) {
                if (result instanceof Error) db.user.create.mockRejectedValueOnce(result);
                else db.user.create.mockResolvedValueOnce(result);
            }
            lockForCreate();
            const outcome = createTenantAccess(db, actor, { name: 'Ada Lovelace', email: 'ada@example.com', operationalRankId: 'rank-1' });
            return { db, outcome, newUser };
        }

        it('retries once in a new transaction with a regenerated username', async () => {
            const { db, outcome, newUser } = await invite([usernameTaken, target({ id: 'new-user', status: UserStatus.PENDING, emailVerified: false })], ['ada.lovelace', 'ada.lovelace2']);

            await expect(outcome).resolves.toMatchObject({ id: newUser.id });
            expect(db.$transaction).toHaveBeenCalledTimes(2);
            expect(db.user.create.mock.calls.map((call: Array<{ data: { username: string } }>) => call[0].data.username))
                .toEqual(['ada.lovelace', 'ada.lovelace2']);
        });

        it('answers a coded 409 when the regenerated username is taken too', async () => {
            const { db, outcome } = await invite([usernameTaken, usernameTaken], ['ada.lovelace', 'ada.lovelace2']);

            await expect(outcome).rejects.toMatchObject({ statusCode: 409, code: 'TENANT_ACCESS_USERNAME_CONFLICT' });
            expect(db.$transaction).toHaveBeenCalledTimes(2);
        });

        it('does not retry another unique violation', async () => {
            const emailTaken = Object.assign(new Error('Unique constraint failed'), {
                code: 'P2002', meta: { target: ['email', 'companyId'] },
            });
            const { db, outcome } = await invite([emailTaken], ['ada.lovelace']);

            await expect(outcome).rejects.toBe(emailTaken);
            expect(db.$transaction).toHaveBeenCalledTimes(1);
        });
    });

    it('creates a pending account with assignments and handles quota, email, and rank guards', async () => {
        const db = dbWith();
        const newUser = target({ id: 'new-user', status: UserStatus.PENDING, emailVerified: false });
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
        expect(db.notificationOutbox.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                eventType: 'TENANT_ACCESS_INVITATION',
                recipientId: 'new-user',
                payload: Prisma.DbNull,
                deliveryStatus: 'QUEUED',
            }),
        }));
        expect(lockTenantQuota.mock.invocationCallOrder[0]).toBeLessThan(
            lockContext.mock.invocationCallOrder[0],
        );

        const duplicate = dbWith();
        await expect(createTenantAccess(duplicate, actor, { name: 'Existing', email: 'existing@example.com', operationalRankId: 'rank-1' }))
            .rejects.toMatchObject({ code: 'EMAIL_ALREADY_IN_USE' });

        const quotaDb = dbWith();
        quotaDb.user.findFirst.mockResolvedValueOnce(null);
        lockForCreate();
        lockTenantQuota.mockResolvedValueOnce({ allowed: false, max: 1, current: 1 });
        await expect(createTenantAccess(quotaDb, actor, { name: 'Quota User', email: 'quota@example.com', operationalRankId: 'rank-1' }))
            .rejects.toMatchObject({ code: 'USER_LIMIT_REACHED' });
        expect(quotaDb.user.create).not.toHaveBeenCalled();

        await expect(createTenantAccess(db, actor, { name: 'x', email: 'bad' }))
            .rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
        await expect(createTenantAccess(db, actor, { name: 'Valid', email: 'valid@example.com', facilityIds: ['x', 'x'] }))
            .rejects.toMatchObject({ code: 'DUPLICATE_ASSIGNMENT' });
        await expect(createTenantAccess(db, actor, { name: 'Valid', email: 'valid@example.com', operationalRankId: 5 as any }))
            .rejects.toMatchObject({ code: 'INVALID_OPERATIONAL_RANK' });
        for (const accessRole of ['TECHNICIAN', 'MANAGER', undefined]) {
            await expect(createTenantAccess(db, actor, { name: 'No Duty', email: 'noduty@example.com', accessRole, operationalRankId: null }))
                .rejects.toMatchObject({ statusCode: 400, code: 'OPERATIONAL_RANK_REQUIRED' });
        }
    });

    it('preserves a plus tag while canonicalizing Unicode and surrounding whitespace', async () => {
        const db = dbWith();
        const newUser = target({ id: 'unicode-user', status: UserStatus.PENDING, emailVerified: false });
        db.user.findFirst.mockReset();
        db.user.findFirst.mockResolvedValueOnce(null).mockResolvedValue(newUser);
        db.user.create.mockResolvedValue(newUser);
        lockForCreate();

        await createTenantAccess(db, actor, {
            name: 'Unicode Technician',
            email: '  Üser+Ops@Example.COM  ',
            operationalRankId: 'rank-1',
        });

        expect(db.user.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ email: 'üser+ops@example.com' }),
        }));
    });

    it('checks deliverability of the canonical address before anything is read or written', async () => {
        const db = dbWith();
        const newUser = target({ id: 'checked-user', status: UserStatus.PENDING, emailVerified: false });
        db.user.findFirst.mockReset();
        db.user.findFirst.mockResolvedValueOnce(null).mockResolvedValue(newUser);
        db.user.create.mockResolvedValue(newUser);
        lockForCreate();

        await createTenantAccess(db, actor, { name: 'Checked User', email: '  Checked@Example.COM ', operationalRankId: 'rank-1' });

        expect(checkEmailDeliverability).toHaveBeenCalledTimes(1);
        expect(checkEmailDeliverability).toHaveBeenCalledWith('checked@example.com');
    });

    it.each([
        'INVALID_SYNTAX', 'DISPOSABLE_DOMAIN', 'DOMAIN_NOT_FOUND',
        'DOMAIN_NO_MAIL', 'MAILBOX_NOT_FOUND', 'PREVIOUSLY_BOUNCED',
    ] as const)('rejects an undeliverable address (%s) with a 400 EMAIL_UNDELIVERABLE before any write or queue', async (reason) => {
        checkEmailDeliverability.mockResolvedValue({ ok: false, reason });
        const db = dbWith();

        await expect(createTenantAccess(db, actor, { name: 'Nobody', email: 'nobody@nowhere.example' }))
            .rejects.toMatchObject({
                statusCode: 400,
                code: 'EMAIL_UNDELIVERABLE',
                details: { reason },
            });

        expect(checkEmailDeliverability).toHaveBeenCalledWith('nobody@nowhere.example');
        expect(db.user.findFirst).not.toHaveBeenCalled();
        expect(db.$transaction).not.toHaveBeenCalled();
        expect(db.user.create).not.toHaveBeenCalled();
        expect(db.notificationOutbox.create).not.toHaveBeenCalled();
        expect(lockTenantQuota).not.toHaveBeenCalled();
    });

    it('fails the account transaction when durable invitation intent cannot be persisted', async () => {
        const db = dbWith();
        const newUser = target({ id: 'new-user', status: UserStatus.PENDING, emailVerified: false });
        db.user.findFirst.mockReset();
        db.user.findFirst.mockResolvedValueOnce(null);
        db.user.create.mockResolvedValue(newUser);
        db.notificationOutbox.create.mockRejectedValue(new Error('outbox unavailable'));
        lockForCreate();

        await expect(createTenantAccess(db, actor, {
            name: 'New Technician',
            email: 'new@example.com',
            operationalRankId: 'rank-1',
        })).rejects.toThrow('outbox unavailable');
        expect(db.$transaction).toHaveBeenCalledTimes(1);
    });

    it('returns the tenant-scoped Prisma client for request handlers', () => {
        expect(tenantAccessDbForRequest(actor.companyId)).toEqual({ tenant: true });
        expect(getTenantPrisma).toHaveBeenCalledWith(actor.companyId);
    });
});

describe('invitation submission reconciliation', () => {
    const reconciliationNow = new Date('2026-07-19T12:00:00.000Z');
    const validInvitationExpiry = new Date(reconciliationNow.getTime() + 22 * 60 * 60 * 1000);
    const outboxUpdatedAt = new Date(reconciliationNow.getTime() - 2 * 60 * 60 * 1000);

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(reconciliationNow);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    const eligibleTarget = () => target({
        status: UserStatus.PENDING,
        isActive: true,
        deletedAt: null,
        emailVerified: false,
        emailDeliveryComplaintAt: null,
        emailVerificationInvitationId: 'invitation-1',
        emailVerificationToken: 'never-audit-this-token',
        emailVerificationExpires: validInvitationExpiry,
        notificationOutbox: [],
    });
    const ambiguousOutbox = (overrides: Record<string, unknown> = {}) => ({
        id: 'outbox-1',
        companyId: actor.companyId,
        recipientId: 'user-2',
        status: 'QUARANTINED',
        deliveryStatus: 'SUBMISSION_UNKNOWN',
        invitationId: 'invitation-1',
        invitationExpiresAt: validInvitationExpiry,
        updatedAt: outboxUpdatedAt,
        ...overrides,
    });
    const input = (overrides: Record<string, unknown> = {}) => ({
        outboxId: 'outbox-1',
        expectedVersion: updatedAt.toISOString(),
        expectedOutboxVersion: outboxUpdatedAt.toISOString(),
        decision: NotificationReconciliationDecision.RETRY_APPROVED,
        reasonCode: 'PROVIDER_CONFIRMED_NOT_ACCEPTED',
        ...overrides,
    });

    it.each([
        UserRole.MANAGER,
        UserRole.TECHNICIAN,
        UserRole.VIEWER,
        UserRole.REQUESTER,
        UserRole.SUPER_ADMIN,
    ])('rejects non-exact ADMIN role %s before tenant reads', async (role) => {
        const db = dbWith(eligibleTarget());
        await expect(reconcileTenantAccessInvitation(
            db,
            { ...actor, role },
            'user-2',
            input(),
        )).rejects.toMatchObject({ code: 'TENANT_ACCESS_ADMIN_REQUIRED' });
        expect(db.user.findFirst).not.toHaveBeenCalled();
        expect(db.notificationOutbox.findFirst).not.toHaveBeenCalled();
    });

    it('requeues the same row once and writes only secret-free audit metadata in the transaction', async () => {
        const recipient = eligibleTarget();
        const outbox = ambiguousOutbox();
        const db = dbWith(recipient);
        db.notificationOutbox.findFirst.mockResolvedValue(outbox);
        lockFor(recipient);

        await expect(reconcileTenantAccessInvitation(db, actor, recipient.id, input()))
            .resolves.toMatchObject({ id: recipient.id });
        expect(db.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: outbox.id,
                companyId: actor.companyId,
                recipientId: recipient.id,
                status: 'QUARANTINED',
                deliveryStatus: 'SUBMISSION_UNKNOWN',
                updatedAt: outboxUpdatedAt,
            }),
            data: expect.objectContaining({
                status: 'PENDING',
                deliveryStatus: 'QUEUED',
                submissionAttemptId: null,
                reconciledById: actor.id,
                reconciliationDecision: 'RETRY_APPROVED',
                reconciliationReasonCode: input().reasonCode,
            }),
        }));
        expect(writePersonnelAudit).toHaveBeenCalledTimes(1);
        const auditArguments = writePersonnelAudit.mock.calls[0];
        expect(auditArguments[0]).toBe(db);
        const serializedAudit = JSON.stringify(auditArguments.slice(1));
        expect(serializedAudit).not.toContain(recipient.email);
        expect(serializedAudit).not.toContain((recipient as any).emailVerificationToken);
        expect(serializedAudit).not.toContain('Body');
        expect(serializedAudit).not.toContain('<correlation@example.test>');
        expect(serializedAudit).not.toContain('secret');
    });

    it('cancels without pretending SMTP rejection', async () => {
        const recipient = eligibleTarget();
        const db = dbWith(recipient);
        db.notificationOutbox.findFirst.mockResolvedValue(ambiguousOutbox());
        lockFor(recipient);
        await reconcileTenantAccessInvitation(db, actor, recipient.id, input({
            decision: NotificationReconciliationDecision.CANCELLED,
            reasonCode: 'RECIPIENT_REQUEST',
        }));
        expect(db.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                status: 'DEAD_LETTER',
                deliveryStatus: 'SUBMISSION_UNKNOWN',
                lastError: 'EMAIL_SUBMISSION_CANCELLED',
                reconciliationDecision: 'CANCELLED',
            }),
        }));
    });

    it('returns tenant-safe not-found for a foreign outbox id', async () => {
        const recipient = eligibleTarget();
        const db = dbWith(recipient);
        db.notificationOutbox.findFirst.mockResolvedValue(null);
        await expect(reconcileTenantAccessInvitation(db, actor, recipient.id, input({ outboxId: 'foreign-outbox' })))
            .rejects.toMatchObject({ code: 'INVITATION_RECONCILIATION_NOT_FOUND', statusCode: 404 });
        expect(lockContext).not.toHaveBeenCalled();
    });

    it('rejects stale outbox evidence and a reason code outside the decision allowlist', async () => {
        const recipient = eligibleTarget();
        const db = dbWith(recipient);
        db.notificationOutbox.findFirst.mockResolvedValue(ambiguousOutbox());
        lockFor(recipient);
        await expect(reconcileTenantAccessInvitation(db, actor, recipient.id, input({
            expectedOutboxVersion: '2026-07-19T09:59:59.000Z',
        }))).rejects.toMatchObject({ code: 'INVITATION_RECONCILIATION_STALE' });
        await expect(reconcileTenantAccessInvitation(db, actor, recipient.id, input({
            reasonCode: 'EVIDENCE_UNAVAILABLE',
        }))).rejects.toMatchObject({ code: 'INVITATION_RECONCILIATION_REASON_CODE_INVALID' });
    });

    it.each([
        ['complained', { emailDeliveryComplaintAt: new Date('2026-07-19T09:00:00.000Z') }, {}],
        ['expired', { emailVerificationExpires: new Date('2026-07-18T09:00:00.000Z') }, {}],
        ['verified', { emailVerified: true }, {}],
        ['deactivated', { isActive: false }, {}],
        ['superseded', { emailVerificationInvitationId: 'other-invitation' }, {}],
        ['not quarantined', {}, { status: 'DEAD_LETTER' }],
    ])('fails closed for %s recipient/outbox state', async (_label, targetOverrides, outboxOverrides) => {
        const recipient = eligibleTarget();
        Object.assign(recipient, targetOverrides);
        const db = dbWith(recipient);
        db.notificationOutbox.findFirst.mockResolvedValue(ambiguousOutbox(outboxOverrides));
        lockFor(recipient);
        await expect(reconcileTenantAccessInvitation(db, actor, recipient.id, input()))
            .rejects.toMatchObject({ code: 'INVITATION_RECONCILIATION_INELIGIBLE' });
        expect(writePersonnelAudit).not.toHaveBeenCalled();
    });

    it('propagates audit failure so mutation and append-only event share one rollback boundary', async () => {
        const recipient = eligibleTarget();
        const db = dbWith(recipient);
        db.notificationOutbox.findFirst.mockResolvedValue(ambiguousOutbox());
        lockFor(recipient);
        writePersonnelAudit.mockRejectedValueOnce(new Error('audit unavailable'));
        await expect(reconcileTenantAccessInvitation(db, actor, recipient.id, input()))
            .rejects.toThrow('audit unavailable');
        expect(db.$transaction).toHaveBeenCalledTimes(1);
        expect(db.notificationOutbox.updateMany).toHaveBeenCalledTimes(1);
        expect(writePersonnelAudit).toHaveBeenCalledTimes(1);
    });
});
