import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole, UserStatus } from '@prisma/client';
import { ConflictError } from '../utils/errors';

const {
    lockContext,
    ensureActiveAdminRemains,
    revokePersonnelSessions,
    validatePersonnelAssignments,
    writePersonnelAudit,
} = vi.hoisted(() => ({
    lockContext: vi.fn(),
    ensureActiveAdminRemains: vi.fn(),
    revokePersonnelSessions: vi.fn(),
    validatePersonnelAssignments: vi.fn(),
    writePersonnelAudit: vi.fn(),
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
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: vi.fn() }));
vi.mock('../utils/usernameGenerator', () => ({ generateUsername: vi.fn().mockResolvedValue('new.user') }));
vi.mock('./emailService', () => ({
    sendPasswordResetEmail: vi.fn().mockResolvedValue(undefined),
    sendVerificationEmail: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../config/logger', () => ({ default: { error: vi.fn() } }));

import {
    changeTenantAccessRole,
    findLegacyTenantAccessFields,
    listTenantAccess,
    rejectLegacyTenantAccessPayload,
    requireExactTenantAdmin,
    resolveTenantAccessRole,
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
});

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
