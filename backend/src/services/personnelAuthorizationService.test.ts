import { describe, expect, it, vi } from 'vitest';
import { LogAction, UserRole, UserStatus } from '@prisma/client';
import {
    authorizePersonnelMutation,
    ensureActiveAdminRemains,
    lockAndReloadPersonnelMutationContext,
    lockAndReloadPersonnelTargets,
    revokePersonnelSessions,
    resolveTenantRole,
    validatePersonnelAssignments,
    writePersonnelAudit,
} from './personnelAuthorizationService';

const adminActor = {
    id: 'admin-1',
    companyId: 'company-1',
    name: 'Admin One',
    role: UserRole.ADMIN,
    rank: null,
};

const technicianTarget = {
    id: 'tech-1',
    companyId: 'company-1',
    role: UserRole.TECHNICIAN,
    status: UserStatus.APPROVED,
    isActive: true,
    deletedAt: null,
    rank: { level: 5 },
};

describe('resolveTenantRole', () => {
    it('defaults only when the caller omitted the role', () => {
        expect(resolveTenantRole(undefined)).toBe(UserRole.TECHNICIAN);
    });

    it('rejects unknown roles instead of silently falling back', () => {
        expect(() => resolveTenantRole('OWNER')).toThrowError(
            expect.objectContaining({ statusCode: 400, code: 'INVALID_ROLE' }),
        );
    });

    it('rejects SUPER_ADMIN as a tenant assignment', () => {
        expect(() => resolveTenantRole('SUPER_ADMIN')).toThrowError(
            expect.objectContaining({ statusCode: 403, code: 'TENANT_SUPER_ADMIN_FORBIDDEN' }),
        );
    });
});

describe('authorizePersonnelMutation', () => {
    it('allows a tenant ADMIN to assign a peer ADMIN role', () => {
        expect(() => authorizePersonnelMutation(adminActor, technicianTarget, {
            operation: 'UPDATE',
            fields: ['role'],
            requestedRole: UserRole.ADMIN,
        })).not.toThrow();
    });

    it('denies self role and activation changes', () => {
        const self = { ...technicianTarget, id: adminActor.id, role: UserRole.ADMIN, rank: null };

        expect(() => authorizePersonnelMutation(adminActor, self, {
            operation: 'UPDATE',
            fields: ['role', 'isActive'],
            requestedRole: UserRole.MANAGER,
        })).toThrowError(expect.objectContaining({ code: 'SELF_ACCOUNT_CHANGE_FORBIDDEN' }));
    });

    it('denies the whole mixed change set when a rank manager includes canonical security', () => {
        const manager = {
            id: 'manager-1',
            companyId: 'company-1',
            name: 'Manager',
            role: UserRole.MANAGER,
            rank: {
                level: 1,
                maxManageableLevel: 10,
                canManagePersonnel: true,
            },
        };

        expect(() => authorizePersonnelMutation(manager, technicianTarget, {
            operation: 'UPDATE',
            fields: ['name', 'isActive'],
        })).toThrowError(expect.objectContaining({ code: 'TENANT_SECURITY_CHANGE_FORBIDDEN' }));
    });

    it('does not let a rank manager mutate a rank-less ADMIN target', () => {
        const manager = {
            id: 'manager-1',
            companyId: 'company-1',
            name: 'Manager',
            role: UserRole.MANAGER,
            rank: {
                level: 1,
                maxManageableLevel: 10,
                canManagePersonnel: true,
            },
        };
        const target = { ...technicianTarget, role: UserRole.ADMIN, rank: null };

        expect(() => authorizePersonnelMutation(manager, target, {
            operation: 'UPDATE',
            fields: ['name'],
        })).toThrowError(expect.objectContaining({ code: 'PERSONNEL_TARGET_FORBIDDEN' }));
    });

    it('allows a rank manager to make an operational change within the rank cascade', () => {
        const manager = {
            id: 'manager-1',
            companyId: 'company-1',
            name: 'Manager',
            role: UserRole.MANAGER,
            rank: {
                level: 1,
                maxManageableLevel: 10,
                canManagePersonnel: true,
            },
        };

        expect(() => authorizePersonnelMutation(manager, technicianTarget, {
            operation: 'UPDATE',
            fields: ['name', 'facilityIds'],
        })).not.toThrow();
    });

    it('reserves every rank assignment change for tenant ADMIN actors', () => {
        const manager = {
            id: 'manager-1',
            companyId: 'company-1',
            name: 'Manager',
            role: UserRole.MANAGER,
            rank: {
                level: 1,
                maxManageableLevel: 10,
                canManagePersonnel: true,
                permissions: ['MAINTENANCE_VIEW'],
                canApprove: false,
                canAssignPermissions: false,
                canCreateRanks: false,
            },
        };

        expect(() => authorizePersonnelMutation(manager, technicianTarget, {
            operation: 'UPDATE',
            fields: ['rankId'],
            requestedRank: {
                level: 6,
                maxManageableLevel: 10,
                canManagePersonnel: true,
                permissions: ['MAINTENANCE_VIEW', 'PERSONNEL_DELETE'],
                canApprove: true,
                canAssignPermissions: true,
                canCreateRanks: true,
            },
        })).toThrowError(expect.objectContaining({ code: 'TENANT_SECURITY_CHANGE_FORBIDDEN' }));
    });
});

describe('validatePersonnelAssignments', () => {
    it('rejects duplicate IDs before querying', async () => {
        const db = {
            $queryRaw: vi.fn(),
            facility: { findMany: vi.fn() },
            part: { findMany: vi.fn() },
            facilityAssignment: { findMany: vi.fn() },
        };

        await expect(validatePersonnelAssignments(db as any, adminActor, {
            facilityIds: ['facility-1', 'facility-1'],
            effectiveFacilityIds: ['facility-1'],
        })).rejects.toMatchObject({ code: 'DUPLICATE_ASSIGNMENT' });
        expect(db.facility.findMany).not.toHaveBeenCalled();
    });

    it('rejects a part outside the target facility set', async () => {
        const db = {
            $queryRaw: vi.fn().mockResolvedValue([]),
            facility: { findMany: vi.fn().mockResolvedValue([{ id: 'facility-1' }]) },
            part: {
                findMany: vi.fn().mockResolvedValue([
                    {
                        id: 'part-1',
                        systemId: 'system-1',
                        system: {
                            id: 'system-1',
                            companyId: 'company-1',
                            facilityId: 'facility-2',
                            deletedAt: null,
                        },
                    },
                ]),
            },
            facilityAssignment: { findMany: vi.fn() },
        };

        await expect(validatePersonnelAssignments(db as any, adminActor, {
            facilityIds: ['facility-1'],
            partIds: ['part-1'],
            effectiveFacilityIds: ['facility-1'],
        })).rejects.toMatchObject({ code: 'PART_FACILITY_MISMATCH' });
    });

    it('rejects assignment targets outside a rank manager facility scope', async () => {
        const db = {
            $queryRaw: vi.fn().mockResolvedValue([]),
            facility: { findMany: vi.fn().mockResolvedValue([{ id: 'facility-2' }]) },
            part: { findMany: vi.fn().mockResolvedValue([]) },
            facilityAssignment: {
                findMany: vi.fn().mockResolvedValue([{ facilityId: 'facility-1' }]),
            },
        };
        const manager = {
            id: 'manager-1',
            companyId: 'company-1',
            name: 'Manager',
            role: UserRole.MANAGER,
            rank: { level: 1, maxManageableLevel: 10, canManagePersonnel: true },
        };

        await expect(validatePersonnelAssignments(db as any, manager, {
            facilityIds: ['facility-2'],
            effectiveFacilityIds: ['facility-2'],
        })).rejects.toMatchObject({ code: 'ASSIGNMENT_SCOPE_FORBIDDEN' });
    });

    it('rejects an inactive facility as an assignment target', async () => {
        const db = {
            $queryRaw: vi.fn().mockResolvedValue([]),
            // The tenant has the requested row, but the active-facility
            // predicate correctly excludes it from this authorization read.
            facility: { findMany: vi.fn().mockResolvedValue([]) },
            part: { findMany: vi.fn().mockResolvedValue([]) },
            facilityAssignment: { findMany: vi.fn() },
        };

        await expect(validatePersonnelAssignments(db as any, adminActor, {
            facilityIds: ['facility-inactive'],
            effectiveFacilityIds: ['facility-inactive'],
        })).rejects.toMatchObject({ code: 'INVALID_FACILITY_ASSIGNMENT' });
        expect(db.facility.findMany).toHaveBeenCalledWith({
            where: {
                id: { in: ['facility-inactive'] },
                deletedAt: null,
                isActive: true,
            },
            select: { id: true },
        });
    });

    it('locks facility, part and system rows in deterministic order and re-reads parts', async () => {
        const part = {
            id: 'part-1',
            systemId: 'system-1',
            system: {
                id: 'system-1',
                companyId: 'company-1',
                facilityId: 'facility-1',
                deletedAt: null,
            },
        };
        const db = {
            $queryRaw: vi.fn().mockResolvedValue([]),
            facility: { findMany: vi.fn().mockResolvedValue([{ id: 'facility-1' }]) },
            part: { findMany: vi.fn().mockResolvedValue([part]) },
            facilityAssignment: { findMany: vi.fn() },
        };

        await validatePersonnelAssignments(db as any, adminActor, {
            facilityIds: ['facility-1'],
            partIds: ['part-1'],
            effectiveFacilityIds: ['facility-1'],
        });

        expect(db.$queryRaw).toHaveBeenCalledTimes(3);
        expect(db.part.findMany).toHaveBeenCalledTimes(2);
        expect(db.part.findMany.mock.calls[1][0]).toEqual(db.part.findMany.mock.calls[0][0]);
    });

    it('rejects a part whose system moves facilities before the locked re-read', async () => {
        const db = {
            $queryRaw: vi.fn().mockResolvedValue([]),
            facility: { findMany: vi.fn().mockResolvedValue([{ id: 'facility-1' }]) },
            part: {
                findMany: vi.fn()
                    .mockResolvedValueOnce([{
                        id: 'part-1',
                        systemId: 'system-1',
                        system: {
                            id: 'system-1',
                            companyId: 'company-1',
                            facilityId: 'facility-1',
                            deletedAt: null,
                        },
                    }])
                    .mockResolvedValueOnce([{
                        id: 'part-1',
                        systemId: 'system-1',
                        system: {
                            id: 'system-1',
                            companyId: 'company-1',
                            facilityId: 'facility-2',
                            deletedAt: null,
                        },
                    }]),
            },
            facilityAssignment: { findMany: vi.fn() },
        };

        await expect(validatePersonnelAssignments(db as any, adminActor, {
            facilityIds: ['facility-1'],
            partIds: ['part-1'],
            effectiveFacilityIds: ['facility-1'],
        })).rejects.toMatchObject({ code: 'PART_FACILITY_MISMATCH' });
    });
});

describe('lockAndReloadPersonnelTargets', () => {
    it('locks tenant user/rank rows and returns assignments from the in-transaction re-read', async () => {
        const currentTarget = {
            ...technicianTarget,
            email: 'tech@test.com',
            name: 'Tech',
            username: 'tech',
            rankId: 'rank-current',
            updatedAt: new Date('2026-07-14T00:00:00.000Z'),
            rank: { id: 'rank-current', level: 5 },
            facilityAssignments: [{ facilityId: 'facility-current' }],
            partAssignments: [{ partId: 'part-current' }],
        };
        const queryRaw = vi.fn().mockResolvedValue([]);
        const findMany = vi.fn()
            .mockResolvedValueOnce([{ id: currentTarget.id, rankId: currentTarget.rankId }])
            .mockResolvedValueOnce([currentTarget]);

        const result = await lockAndReloadPersonnelTargets({
            $queryRaw: queryRaw,
            user: { findMany },
        }, 'company-1', [currentTarget.id], ['rank-requested']);

        expect(queryRaw).toHaveBeenCalledTimes(2);
        expect(findMany).toHaveBeenCalledTimes(2);
        expect(findMany.mock.calls[1][0]).toEqual(expect.objectContaining({
            where: expect.objectContaining({ _includeDeleted: true }),
            select: expect.objectContaining({
                rank: expect.any(Object),
                facilityAssignments: expect.any(Object),
                partAssignments: expect.any(Object),
            }),
        }));
        expect(findMany.mock.calls[1][0].select.facilityAssignments).toEqual({
            where: {
                facility: { deletedAt: null, isActive: true },
            },
            select: { facilityId: true },
        });
        expect(result[0].facilityAssignments).toEqual([{ facilityId: 'facility-current' }]);
        expect(result[0].partAssignments).toEqual([{ partId: 'part-current' }]);
    });

    it('fails closed if the locked target disappears before the authorization re-read', async () => {
        const db = {
            $queryRaw: vi.fn().mockResolvedValue([]),
            user: {
                findMany: vi.fn()
                    .mockResolvedValueOnce([{ id: 'tech-1', rankId: null }])
                    .mockResolvedValueOnce([]),
            },
        };

        await expect(lockAndReloadPersonnelTargets(
            db,
            'company-1',
            ['tech-1'],
        )).rejects.toMatchObject({ statusCode: 409, code: 'PERSONNEL_STATE_CHANGED' });
    });
});

describe('lockAndReloadPersonnelMutationContext', () => {
    const lockedActor = {
        ...technicianTarget,
        id: adminActor.id,
        email: 'admin@test.com',
        name: 'Admin One',
        username: 'admin',
        passwordHash: 'hashed-password',
        invitedById: null,
        emailVerified: true,
        mobileDeletionRequestedAt: null,
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        role: UserRole.ADMIN,
        rankId: null,
        rank: null,
        updatedAt: new Date('2026-07-14T00:00:00.000Z'),
        facilityAssignments: [{ facilityId: 'facility-1' }],
        partAssignments: [],
    };

    it('uses the locked current actor instead of the request-time role snapshot', async () => {
        const demotedActor = { ...lockedActor, role: UserRole.MANAGER, rank: null };
        const target = {
            ...lockedActor,
            id: 'tech-1',
            email: 'tech@test.com',
            role: UserRole.TECHNICIAN,
        };
        const db = {
            $queryRaw: vi.fn().mockResolvedValue([]),
            user: {
                findMany: vi.fn()
                    .mockResolvedValueOnce([
                        { id: adminActor.id, rankId: null },
                        { id: target.id, rankId: null },
                    ])
                    .mockResolvedValueOnce([demotedActor, target]),
            },
        };

        const context = await lockAndReloadPersonnelMutationContext(
            db,
            adminActor,
            [target.id],
        );

        expect(() => authorizePersonnelMutation(
            context.actor,
            context.targets[0],
            { operation: 'UPDATE', fields: ['role'], requestedRole: UserRole.MANAGER },
        )).toThrowError(expect.objectContaining({ code: 'TENANT_SECURITY_CHANGE_FORBIDDEN' }));
    });

    it('rejects a deactivated actor from the locked transaction snapshot', async () => {
        const db = {
            $queryRaw: vi.fn().mockResolvedValue([]),
            user: {
                findMany: vi.fn()
                    .mockResolvedValueOnce([{ id: adminActor.id, rankId: null }])
                    .mockResolvedValueOnce([{ ...lockedActor, isActive: false }]),
            },
        };

        await expect(lockAndReloadPersonnelMutationContext(
            db,
            adminActor,
            [],
        )).rejects.toMatchObject({ code: 'PERSONNEL_ACTOR_STATE_CHANGED' });
    });
});

describe('writePersonnelAudit', () => {
    it('writes through the tenant delegate and removes secret material', async () => {
        const create = vi.fn().mockResolvedValue({});

        await writePersonnelAudit(
            { activityLog: { create } },
            adminActor,
            LogAction.UPDATE,
            'tech-1',
            'Personnel reset initiated',
            {
                flow: 'one-time-link',
                passwordResetToken: 'must-not-be-logged',
                nested: { secret: 'must-not-be-logged', safe: true },
            },
        );

        expect(create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                companyId: 'company-1',
                entityId: 'tech-1',
                metadata: {
                    flow: 'one-time-link',
                    nested: { safe: true },
                },
            }),
        }));
    });
});

describe('revokePersonnelSessions', () => {
    it('revokes refresh tokens and active device sessions for unique users', async () => {
        const revokedAt = new Date('2026-07-14T00:00:00.000Z');
        const refreshTokenUpdateMany = vi.fn().mockResolvedValue({ count: 2 });
        const deviceSessionUpdateMany = vi.fn().mockResolvedValue({ count: 2 });

        await revokePersonnelSessions({
            refreshToken: { updateMany: refreshTokenUpdateMany },
            deviceSession: { updateMany: deviceSessionUpdateMany },
        }, ['user-1', 'user-1', 'user-2'], revokedAt);

        expect(refreshTokenUpdateMany).toHaveBeenCalledWith({
            where: { userId: { in: ['user-1', 'user-2'] }, revokedAt: null },
            data: { revokedAt },
        });
        expect(deviceSessionUpdateMany).toHaveBeenCalledWith({
            where: { userId: { in: ['user-1', 'user-2'] }, isActive: true },
            data: { isActive: false },
        });
    });
});

describe('ensureActiveAdminRemains', () => {
    it('includes a deleted non-admin target while evaluating an exact restore transition', async () => {
        const deletedTarget = {
            id: 'viewer-1',
            companyId: 'company-1',
            role: UserRole.VIEWER,
            status: UserStatus.APPROVED,
            isActive: false,
            deletedAt: new Date('2026-08-23T00:00:00.000Z'),
        };
        const findMany = vi.fn(async (args: { where?: { _includeDeleted?: boolean } }) => (
            args.where?._includeDeleted === true ? [deletedTarget] : []
        ));
        const db = {
            $queryRaw: vi.fn().mockResolvedValue([{ id: 'company-1' }]),
            user: {
                findMany,
                count: vi.fn(),
            },
        };

        await expect(ensureActiveAdminRemains(
            db as Parameters<typeof ensureActiveAdminRemains>[0],
            'company-1',
            ['viewer-1'],
            { isActive: true, deletedAt: null },
        )).resolves.toBeUndefined();
        expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: { in: ['viewer-1'] },
                _includeDeleted: true,
            }),
        }));
        expect(db.user.count).not.toHaveBeenCalled();
    });

    it('locks the tenant and rejects removal of its last active ADMIN', async () => {
        const db = {
            $queryRaw: vi.fn().mockResolvedValue([{ id: 'company-1' }]),
            user: {
                findMany: vi.fn().mockResolvedValue([{
                    id: 'admin-2',
                    companyId: 'company-1',
                    role: UserRole.ADMIN,
                    status: UserStatus.APPROVED,
                    isActive: true,
                    deletedAt: null,
                }]),
                count: vi.fn().mockResolvedValue(1),
            },
        };

        await expect(ensureActiveAdminRemains(
            db as any,
            'company-1',
            ['admin-2'],
            { isActive: false },
        )).rejects.toMatchObject({
            statusCode: 409,
            code: 'LAST_ACTIVE_ADMIN_REQUIRED',
        });
        expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    });
});
