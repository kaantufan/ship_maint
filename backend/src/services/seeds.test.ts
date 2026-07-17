import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// ─── Hoisted mocks ──────────────────────────────────────────────
const { mockPrisma, mockPrepareBarrier, mockFinalizeBarrier } = vi.hoisted(() => {
    const createDeleteMany = () => vi.fn().mockResolvedValue({ count: 0 });
    return {
        mockPrepareBarrier: vi.fn(),
        mockFinalizeBarrier: vi.fn(),
        mockPrisma: {
            facilityType: { findMany: vi.fn() },
            maintenanceType: { findMany: vi.fn() },
            facility: { create: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), deleteMany: createDeleteMany() },
            system: { create: vi.fn(), findMany: vi.fn(), deleteMany: createDeleteMany() },
            part: { create: vi.fn(), findMany: vi.fn(), deleteMany: createDeleteMany() },
            supplier: { create: vi.fn(), deleteMany: createDeleteMany() },
            inventoryItem: {
                create: vi.fn(),
                findFirst: vi.fn(),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                deleteMany: createDeleteMany(),
            },
            inventoryCommand: {
                create: vi.fn(),
                findFirst: vi.fn(),
                update: vi.fn(),
                deleteMany: createDeleteMany(),
            },
            stockMovement: {
                create: vi.fn(),
                findMany: vi.fn(),
                deleteMany: createDeleteMany(),
            },
            maintenanceRecord: { create: vi.fn(), deleteMany: createDeleteMany() },
            workOrder: { create: vi.fn(), deleteMany: createDeleteMany() },
            notification: {
                create: vi.fn(),
                createMany: vi.fn().mockResolvedValue({ count: 1 }),
                findFirst: vi.fn(),
                deleteMany: createDeleteMany(),
            },
            certificate: {
                create: vi.fn(),
                findMany: vi.fn(),
                update: vi.fn(),
                deleteMany: createDeleteMany(),
            },
            survey: {
                create: vi.fn(),
                findMany: vi.fn(),
                update: vi.fn(),
                deleteMany: createDeleteMany(),
            },
            activityLog: { create: vi.fn(), deleteMany: createDeleteMany() },
            workOrderChecklist: { deleteMany: createDeleteMany() },
            runningHoursLog: { deleteMany: createDeleteMany() },
            billOfMaterial: { deleteMany: createDeleteMany() },
            partAssignment: { deleteMany: createDeleteMany() },
            facilityAssignment: { deleteMany: createDeleteMany() },
            user: {
                findFirst: vi.fn(),
                findMany: vi.fn().mockResolvedValue([]),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
            company: { findFirst: vi.fn() },
            refreshToken: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
            deviceSession: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
            photo: { deleteMany: createDeleteMany() },
            document: { deleteMany: createDeleteMany() },
            complianceFramework: {
                findUnique: vi.fn(),
                create: vi.fn(),
            },
            complianceSection: {
                create: vi.fn(),
                findMany: vi.fn(),
            },
            complianceCheck: {
                create: vi.fn(),
                count: vi.fn(),
            },
            $queryRaw: vi.fn().mockResolvedValue([]),
            $transaction: vi.fn(),
        },
    };
});

vi.mock('../config/database', () => ({
    prisma: mockPrisma,
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(() => mockPrisma),
}));

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('./cacheInvalidator', () => ({
    prepareUserAuthorizationBarrierStrict: mockPrepareBarrier,
    setUserAuthorizationVersionFromBarrierStrict: mockFinalizeBarrier,
}));

// ─── Imports ────────────────────────────────────────────────────
import { seedDemoData, clearDemoData } from './demoSeedService';
import { generateSecurePassword } from '../utils/password';
import { getTenantPrisma } from '../config/tenantPrisma';
import { buildUserAuthorizationVersion } from '../utils/userAuthorizationVersion';

// ═════════════════════════════════════════════════════════════════
// PASSWORD UTILITIES
// ═════════════════════════════════════════════════════════════════
describe('generateSecurePassword', () => {
    it('returns a string of default length 12', () => {
        const pw = generateSecurePassword();
        expect(pw).toHaveLength(12);
    });

    it('returns a string of specified length', () => {
        const pw = generateSecurePassword(16);
        expect(pw).toHaveLength(16);
    });

    it('returns a string of length 8 (minimum)', () => {
        const pw = generateSecurePassword(8);
        expect(pw).toHaveLength(8);
    });

    it('throws when length is less than 8', () => {
        expect(() => generateSecurePassword(7)).toThrow('Password length must be at least 8');
    });

    it('throws for length 0', () => {
        expect(() => generateSecurePassword(0)).toThrow();
    });

    it('contains at least one uppercase letter', () => {
        // Run multiple times to cover randomness
        for (let i = 0; i < 10; i++) {
            const pw = generateSecurePassword(12);
            expect(pw).toMatch(/[A-Z]/);
        }
    });

    it('contains at least one digit', () => {
        for (let i = 0; i < 10; i++) {
            const pw = generateSecurePassword(12);
            expect(pw).toMatch(/[0-9]/);
        }
    });

    it('contains at least one special character', () => {
        for (let i = 0; i < 10; i++) {
            const pw = generateSecurePassword(12);
            expect(pw).toMatch(/[!@#$%&*]/);
        }
    });

    it('very likely contains lowercase letters in longer passwords', () => {
        // The remaining characters are drawn from all charsets (including lowercase).
        // With a length of 64, the probability of zero lowercase chars is vanishingly small.
        const pw = generateSecurePassword(64);
        expect(pw).toMatch(/[a-z]/);
    });

    it('generates different passwords each time', () => {
        const passwords = new Set<string>();
        for (let i = 0; i < 20; i++) {
            passwords.add(generateSecurePassword(20));
        }
        // Extremely unlikely to get duplicates
        expect(passwords.size).toBe(20);
    });

    it('generates a long password correctly', () => {
        const pw = generateSecurePassword(64);
        expect(pw).toHaveLength(64);
        expect(pw).toMatch(/[A-Z]/);
        expect(pw).toMatch(/[a-z]/);
        expect(pw).toMatch(/[0-9]/);
        expect(pw).toMatch(/[!@#$%&*]/);
    });

    it('does not contain confusable characters I, O, 0, 1, i, l, o', () => {
        // The charset explicitly excludes I, O, 0, 1, i, l, o to avoid confusion
        for (let i = 0; i < 50; i++) {
            const pw = generateSecurePassword(20);
            expect(pw).not.toMatch(/[IO01ilo]/);
        }
    });
});

// ═════════════════════════════════════════════════════════════════
// DEMO SEED SERVICE
// ═════════════════════════════════════════════════════════════════
describe('seedDemoData', () => {
    const companyId = 'company-demo';
    const userId = 'user-demo';

    beforeEach(() => {
        vi.clearAllMocks();

        // Setup default findMany returns for facility/maintenance types
        mockPrisma.facilityType.findMany.mockResolvedValue([
            { id: 'ft-1', name: 'Vessel', companyId },
            { id: 'ft-2', name: 'Workshop', companyId },
        ]);
        mockPrisma.maintenanceType.findMany.mockResolvedValue([
            { id: 'mt-1', name: 'Periodic Maintenance', companyId },
            { id: 'mt-2', name: 'Corrective Maintenance', companyId },
        ]);

        // Default create return values
        mockPrisma.facility.create.mockImplementation(async ({ data }: any) => ({
            id: `fac-${data.name.replace(/\s/g, '-').toLowerCase()}`,
            ...data,
        }));
        mockPrisma.system.create.mockImplementation(async ({ data }: any) => ({
            id: `sys-${Math.random().toString(36).substring(7)}`,
            ...data,
        }));
        mockPrisma.part.create.mockImplementation(async ({ data }: any) => ({
            id: `part-${Math.random().toString(36).substring(7)}`,
            ...data,
        }));
        mockPrisma.supplier.create.mockImplementation(async ({ data }: any) => ({
            id: 'supplier-1',
            ...data,
        }));
        mockPrisma.inventoryItem.create.mockImplementation(async ({ data }: any) => ({
            id: `inv-${Math.random().toString(36).substring(7)}`,
            version: 1,
            ...data,
        }));
        mockPrisma.inventoryItem.findFirst.mockResolvedValue(null);
        mockPrisma.inventoryCommand.findFirst.mockResolvedValue(null);
        mockPrisma.inventoryCommand.create.mockImplementation(async ({ data }: any) => ({
            id: `cmd-${mockPrisma.inventoryCommand.create.mock.calls.length}`,
            ...data,
        }));
        mockPrisma.stockMovement.create.mockImplementation(async ({ data }: any) => ({
            id: `movement-${mockPrisma.stockMovement.create.mock.calls.length}`,
            ...data,
        }));
        mockPrisma.stockMovement.findMany.mockResolvedValue([]);
        mockPrisma.user.findFirst.mockResolvedValue({
            id: userId,
            companyId,
            name: 'Demo Admin',
            role: 'ADMIN',
            status: 'APPROVED',
            isActive: true,
        });
        mockPrisma.facility.findFirst = vi.fn().mockImplementation(async ({ where }: any) => ({ id: where.id }));
        mockPrisma.$transaction.mockImplementation((callback: any) => callback(mockPrisma));
        mockPrisma.maintenanceRecord.create.mockResolvedValue({});
        mockPrisma.workOrder.create.mockResolvedValue({});
        mockPrisma.certificate.create.mockResolvedValue({});
        mockPrisma.survey.create.mockResolvedValue({});
        mockPrisma.notification.create.mockResolvedValue({});
    });

    it('fetches facility types for the given company', async () => {
        await seedDemoData(companyId, userId);

        expect(mockPrisma.facilityType.findMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('fetches maintenance types for the given company', async () => {
        await seedDemoData(companyId, userId);

        expect(mockPrisma.maintenanceType.findMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('throws when default facility types not found', async () => {
        mockPrisma.facilityType.findMany.mockResolvedValue([]);
        mockPrisma.maintenanceType.findMany.mockResolvedValue([]);

        await expect(seedDemoData(companyId, userId)).rejects.toThrow('Default facility types or maintenance types not found');
    });

    it('throws when maintenance types not found', async () => {
        mockPrisma.facilityType.findMany.mockResolvedValue([{ id: 'ft-1', name: 'Vessel', companyId }]);
        mockPrisma.maintenanceType.findMany.mockResolvedValue([]);

        await expect(seedDemoData(companyId, userId)).rejects.toThrow();
    });

    it('creates two facilities', async () => {
        await seedDemoData(companyId, userId);

        expect(mockPrisma.facility.create).toHaveBeenCalledTimes(2);
    });

    it('creates facilities with correct companyId', async () => {
        await seedDemoData(companyId, userId);

        const calls = mockPrisma.facility.create.mock.calls;
        for (const call of calls) {
            expect(call[0].data.companyId).toBe(companyId);
        }
    });

    it('creates four systems', async () => {
        await seedDemoData(companyId, userId);

        expect(mockPrisma.system.create).toHaveBeenCalledTimes(4);
    });

    it('creates six parts', async () => {
        await seedDemoData(companyId, userId);

        expect(mockPrisma.part.create).toHaveBeenCalledTimes(6);
    });

    it('creates a supplier', async () => {
        await seedDemoData(companyId, userId);

        expect(mockPrisma.supplier.create).toHaveBeenCalledTimes(1);
        expect(mockPrisma.supplier.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ companyId }),
            })
        );
    });

    it('creates inventory items', async () => {
        await seedDemoData(companyId, userId);

        expect(mockPrisma.inventoryItem.create).toHaveBeenCalledTimes(3);
    });

    it('creates one command-backed opening movement for every non-zero item and none for zero stock', async () => {
        await seedDemoData(companyId, userId);

        expect(mockPrisma.inventoryCommand.create).toHaveBeenCalledTimes(2);
        expect(mockPrisma.stockMovement.create).toHaveBeenCalledTimes(2);
        expect(mockPrisma.inventoryCommand.update).toHaveBeenCalledTimes(2);
        for (const call of mockPrisma.stockMovement.create.mock.calls) {
            expect(call[0].data).toMatchObject({
                type: 'IN',
                previousStock: 0,
                companyId,
                performedById: userId,
                performedByNameSnapshot: 'Demo Admin',
            });
            expect(call[0].data.quantity).toBeGreaterThan(0);
            expect(call[0].data.newStock).toBe(call[0].data.quantity);
            expect(call[0].data.inventoryCommandId).toEqual(expect.any(String));
            expect(call[0].data.facilityId).toEqual(expect.any(String));
        }
    });

    it('creates every inventory catalog row at zero stock in its explicit deterministic facility', async () => {
        await seedDemoData(companyId, userId);

        const data = mockPrisma.inventoryItem.create.mock.calls.map(([args]: any[]) => args.data);
        expect(data).toHaveLength(3);
        expect(data.map((item: any) => item.currentStock)).toEqual([0, 0, 0]);
        expect(data.map((item: any) => item.facilityId)).toEqual([
            'fac-mv-demo-star',
            'fac-mv-demo-star',
            'fac-main-workshop',
        ]);
    });

    it('requires the canonical active approved administrator as the opening-stock actor', async () => {
        await seedDemoData(companyId, userId);

        expect(mockPrisma.user.findFirst).toHaveBeenCalledWith({
            where: {
                id: userId,
                companyId,
                deletedAt: null,
                isActive: true,
                status: 'APPROVED',
                role: { in: ['ADMIN', 'SUPER_ADMIN'] },
            },
            select: { id: true, name: true, role: true },
        });
    });

    it('creates maintenance records', async () => {
        await seedDemoData(companyId, userId);

        expect(mockPrisma.maintenanceRecord.create).toHaveBeenCalledTimes(3);
    });

    it('creates work orders', async () => {
        await seedDemoData(companyId, userId);

        expect(mockPrisma.workOrder.create).toHaveBeenCalledTimes(3);
    });

    it('creates notifications', async () => {
        await seedDemoData(companyId, userId);

        expect(mockPrisma.notification.create).toHaveBeenCalledTimes(3);
    });

    it('returns correct summary counts', async () => {
        const result = await seedDemoData(companyId, userId);

        expect(result).toEqual({
            facilities: 2,
            systems: 4,
            parts: 6,
            workOrders: 3,
            inventoryItems: 3,
            maintenanceRecords: 3,
            notifications: 3,
            sector: 'MARITIME',
        });
    });

    it('uses Turkish name variants if English types not found', async () => {
        mockPrisma.facilityType.findMany.mockResolvedValue([
            { id: 'ft-1', name: 'Gemi', companyId },
            { id: 'ft-2', name: 'Atölye', companyId },
        ]);
        mockPrisma.maintenanceType.findMany.mockResolvedValue([
            { id: 'mt-1', name: 'Periyodik Bakım', companyId },
            { id: 'mt-2', name: 'Arıza Giderme', companyId },
        ]);

        const result = await seedDemoData(companyId, userId);

        expect(result.facilities).toBe(2);
    });

    it('defaults to MARITIME sector when no sector argument is given', async () => {
        const result = await seedDemoData(companyId, userId);

        expect(result.sector).toBe('MARITIME');
    });

    it('sets sector MARITIME on the vessel facility and DEFAULT on the workshop', async () => {
        await seedDemoData(companyId, userId);

        const calls = mockPrisma.facility.create.mock.calls;
        expect(calls[0][0].data.sector).toBe('MARITIME');
        expect(calls[1][0].data.sector).toBe('DEFAULT');
    });

    it('creates 2 certificates for MARITIME', async () => {
        await seedDemoData(companyId, userId, 'MARITIME');

        expect(mockPrisma.certificate.create).toHaveBeenCalledTimes(2);
    });
});

// ═════════════════════════════════════════════════════════════════
// DEMO SEED SERVICE — MANUFACTURING SECTOR
// ═════════════════════════════════════════════════════════════════
describe('seedDemoData (MANUFACTURING sector)', () => {
    const companyId = 'company-demo-mfg';
    const userId = 'user-demo-mfg';

    beforeEach(() => {
        vi.clearAllMocks();

        mockPrisma.facilityType.findMany.mockResolvedValue([
            { id: 'ft-1', name: 'Plant', companyId },
            { id: 'ft-2', name: 'Workshop', companyId },
        ]);
        mockPrisma.maintenanceType.findMany.mockResolvedValue([
            { id: 'mt-1', name: 'Periodic Maintenance', companyId },
            { id: 'mt-2', name: 'Corrective Maintenance', companyId },
        ]);

        mockPrisma.facility.create.mockImplementation(async ({ data }: any) => ({
            id: `fac-${data.name.replace(/\s/g, '-').toLowerCase()}`,
            ...data,
        }));
        mockPrisma.system.create.mockImplementation(async ({ data }: any) => ({
            id: `sys-${Math.random().toString(36).substring(7)}`,
            ...data,
        }));
        mockPrisma.part.create.mockImplementation(async ({ data }: any) => ({
            id: `part-${Math.random().toString(36).substring(7)}`,
            ...data,
        }));
        mockPrisma.supplier.create.mockImplementation(async ({ data }: any) => ({
            id: 'supplier-1',
            ...data,
        }));
        mockPrisma.inventoryItem.create.mockImplementation(async ({ data }: any) => ({
            id: `inv-${Math.random().toString(36).substring(7)}`,
            version: 1,
            ...data,
        }));
        mockPrisma.inventoryItem.findFirst.mockResolvedValue(null);
        mockPrisma.inventoryCommand.findFirst.mockResolvedValue(null);
        mockPrisma.inventoryCommand.create.mockImplementation(async ({ data }: any) => ({ id: 'cmd-mfg', ...data }));
        mockPrisma.stockMovement.create.mockImplementation(async ({ data }: any) => ({ id: 'movement-mfg', ...data }));
        mockPrisma.stockMovement.findMany.mockResolvedValue([]);
        mockPrisma.user.findFirst.mockResolvedValue({
            id: userId,
            companyId,
            name: 'Manufacturing Admin',
            role: 'ADMIN',
            status: 'APPROVED',
            isActive: true,
        });
        mockPrisma.facility.findFirst = vi.fn().mockImplementation(async ({ where }: any) => ({ id: where.id }));
        mockPrisma.$transaction.mockImplementation((callback: any) => callback(mockPrisma));
        mockPrisma.maintenanceRecord.create.mockResolvedValue({});
        mockPrisma.workOrder.create.mockResolvedValue({});
        mockPrisma.certificate.create.mockResolvedValue({});
        mockPrisma.survey.create.mockResolvedValue({});
        mockPrisma.notification.create.mockResolvedValue({});
    });

    it('creates two facilities', async () => {
        await seedDemoData(companyId, userId, 'MANUFACTURING');

        expect(mockPrisma.facility.create).toHaveBeenCalledTimes(2);
    });

    it('sets sector MANUFACTURING on the plant facility and DEFAULT on the workshop', async () => {
        await seedDemoData(companyId, userId, 'MANUFACTURING');

        const calls = mockPrisma.facility.create.mock.calls;
        expect(calls[0][0].data.sector).toBe('MANUFACTURING');
        expect(calls[0][0].data.name).toBe('Demo Plant Alpha');
        expect(calls[1][0].data.sector).toBe('DEFAULT');
    });

    it('creates four systems', async () => {
        await seedDemoData(companyId, userId, 'MANUFACTURING');

        expect(mockPrisma.system.create).toHaveBeenCalledTimes(4);
    });

    it('creates six parts', async () => {
        await seedDemoData(companyId, userId, 'MANUFACTURING');

        expect(mockPrisma.part.create).toHaveBeenCalledTimes(6);
    });

    it('creates a supplier named Industrial Components Co.', async () => {
        await seedDemoData(companyId, userId, 'MANUFACTURING');

        expect(mockPrisma.supplier.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ companyId, name: 'Industrial Components Co.' }),
            })
        );
    });

    it('creates three work orders', async () => {
        await seedDemoData(companyId, userId, 'MANUFACTURING');

        expect(mockPrisma.workOrder.create).toHaveBeenCalledTimes(3);
    });

    it('does not create certificates for MANUFACTURING (no template certificates)', async () => {
        await seedDemoData(companyId, userId, 'MANUFACTURING');

        expect(mockPrisma.certificate.create).not.toHaveBeenCalled();
    });

    it('returns sector in the result summary', async () => {
        const result = await seedDemoData(companyId, userId, 'MANUFACTURING');

        expect(result).toEqual({
            facilities: 2,
            systems: 4,
            parts: 6,
            workOrders: 3,
            inventoryItems: 3,
            maintenanceRecords: 3,
            notifications: 3,
            sector: 'MANUFACTURING',
        });
    });
});

describe('clearDemoData', () => {
    const companyId = 'company-clear';
    const actorId = 'user-admin';
    const context = {
        actorId,
        actorAuthorizationVersion: '',
        ipAddress: '203.0.113.10',
        requestId: 'request-clear-1',
    };
    const initialUpdatedAt = new Date('2026-07-14T00:00:00.000Z');
    let candidateUsers: any[];
    let authorizationUsers: Map<string, any>;

    function rank(id: string) {
        return {
            id,
            level: 10,
            maxManageableLevel: null,
            canManagePersonnel: true,
            permissions: [],
            canApprove: true,
            canAssignPermissions: true,
            canCreateRanks: true,
            updatedAt: new Date('2026-07-10T00:00:00.000Z'),
        };
    }

    function authorizationUser(id: string, overrides: Record<string, unknown> = {}) {
        const role = id === actorId ? 'ADMIN' : 'TECHNICIAN';
        const rankId = id === actorId ? 'rank-admin' : 'rank-tech';
        return {
            id,
            companyId,
            email: `${id}@example.com`,
            passwordHash: 'hashed-password',
            name: id === actorId ? 'Demo Admin' : 'Demo Technician',
            role,
            invitedById: id === actorId ? null : actorId,
            rankId,
            status: 'APPROVED',
            isActive: true,
            emailVerified: true,
            deletedAt: null,
            createdAt: new Date('2026-07-01T00:00:00.000Z'),
            updatedAt: initialUpdatedAt,
            rank: rank(rankId),
            ...overrides,
        };
    }

    function candidateUser(
        id: string,
        assignments: { facility?: string[]; part?: string[] } = {},
    ) {
        const authorization = authorizationUsers.get(id)!;
        return {
            id,
            rankId: authorization.rankId,
            updatedAt: authorization.updatedAt,
            facilityAssignments: (assignments.facility ?? []).map((assignmentId) => ({ id: assignmentId })),
            partAssignments: (assignments.part ?? []).map((assignmentId) => ({ id: assignmentId })),
        };
    }

    function installClearDb(affected = true) {
        authorizationUsers = new Map([
            [actorId, authorizationUser(actorId)],
            ['user-tech', authorizationUser('user-tech')],
        ]);
        context.actorAuthorizationVersion = buildUserAuthorizationVersion(
            authorizationUsers.get(actorId),
        );
        candidateUsers = [
            candidateUser(actorId),
            candidateUser('user-tech', affected ? { facility: ['fa-1'], part: ['pa-1'] } : {}),
        ];
        mockPrisma.user.findMany.mockImplementation(async (args: any) => {
            if (args.where?._includeDeleted) {
                return args.where.id.in
                    .map((id: string) => authorizationUsers.get(id))
                    .filter(Boolean);
            }
            return candidateUsers.map((user) => ({
                ...user,
                facilityAssignments: [...user.facilityAssignments],
                partAssignments: [...user.partAssignments],
            }));
        });
        mockPrisma.user.findFirst.mockImplementation(async ({ where }: any) => (
            where.id === actorId ? authorizationUsers.get(actorId) : null
        ));
        mockPrisma.user.updateMany.mockImplementation(async ({ where, data }: any) => {
            const current = authorizationUsers.get(where.id);
            if (!current || current.updatedAt.getTime() !== where.updatedAt.getTime()) return { count: 0 };
            authorizationUsers.set(where.id, { ...current, updatedAt: data.updatedAt });
            return { count: 1 };
        });
        mockPrisma.facility.findMany.mockResolvedValue([{ id: 'facility-1' }]);
        mockPrisma.part.findMany.mockResolvedValue([{ id: 'part-1' }]);
        mockPrisma.system.findMany.mockResolvedValue([{ id: 'system-1' }]);
        mockPrisma.company.findFirst.mockResolvedValue({
            isActive: true,
            status: 'trial',
            subscriptionEndDate: null,
            trialEndsAt: new Date('2026-08-01T00:00:00.000Z'),
        });
        mockPrisma.$transaction.mockImplementation((callback: any) => callback(mockPrisma));
        mockPrisma.activityLog.create.mockResolvedValue({ id: 'audit-1' });
        mockPrepareBarrier.mockResolvedValue(undefined);
        mockFinalizeBarrier.mockResolvedValue(undefined);
    }

    beforeEach(() => {
        vi.clearAllMocks();
        (getTenantPrisma as any).mockReturnValue(mockPrisma);
        installClearDb();
    });

    it('deletes demo records in dependency order without deleting security audit history', async () => {
        await clearDemoData(companyId, context);

        expect(mockPrisma.stockMovement.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
        expect(mockPrisma.inventoryCommand.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
        expect(mockPrisma.inventoryItem.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
        expect(mockPrisma.stockMovement.deleteMany.mock.invocationCallOrder[0])
            .toBeLessThan(mockPrisma.inventoryCommand.deleteMany.mock.invocationCallOrder[0]);
        expect(mockPrisma.inventoryCommand.deleteMany.mock.invocationCallOrder[0])
            .toBeLessThan(mockPrisma.inventoryItem.deleteMany.mock.invocationCallOrder[0]);
        expect(mockPrisma.activityLog.deleteMany).not.toHaveBeenCalled();
    });

    it('uses the canonical lock order and the explicit 30 second transaction timeout', async () => {
        await clearDemoData(companyId, context);

        const lockTables = mockPrisma.$queryRaw.mock.calls.map(([query]: any[]) => (
            query.strings.join(' ')
        ));
        expect(lockTables).toEqual([
            expect.stringContaining('FROM "users"'),
            expect.stringContaining('FROM "ranks"'),
            expect.stringContaining('FROM "facilities"'),
            expect.stringContaining('FROM "parts"'),
            expect.stringContaining('FROM "systems"'),
            expect.stringContaining('FROM "companies"'),
        ]);
        expect(mockPrisma.$transaction).toHaveBeenCalledWith(
            expect.any(Function),
            { timeout: 30_000 },
        );
    });

    it('prepares the sorted affected-user barrier before the first delete and finalizes the new fingerprint', async () => {
        const oldVersion = buildUserAuthorizationVersion(authorizationUsers.get('user-tech'));

        const result = await clearDemoData(companyId, context);

        expect(result).toEqual({ affectedUserIds: ['user-tech'] });
        expect(mockPrepareBarrier).toHaveBeenCalledWith(
            companyId,
            'user-tech',
            expect.stringMatching(/^[0-9a-f]{32}$/),
        );
        expect(mockPrepareBarrier.mock.invocationCallOrder[0])
            .toBeLessThan(mockPrisma.stockMovement.deleteMany.mock.invocationCallOrder[0]);
        const finalizedVersion = mockFinalizeBarrier.mock.calls[0][3];
        expect(finalizedVersion).toBe(buildUserAuthorizationVersion(authorizationUsers.get('user-tech')));
        expect(finalizedVersion).not.toBe(oldVersion);
    });

    it('revokes refresh tokens and deactivates device sessions without deleting their evidence', async () => {
        await clearDemoData(companyId, context);

        expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
            where: {
                companyId,
                userId: { in: ['user-tech'] },
                revokedAt: null,
            },
            data: { revokedAt: expect.any(Date) },
        });
        expect(mockPrisma.deviceSession.updateMany).toHaveBeenCalledWith({
            where: {
                companyId,
                userId: { in: ['user-tech'] },
                isActive: true,
            },
            data: { isActive: false },
        });
        expect((mockPrisma.deviceSession as any).deleteMany).toBeUndefined();
    });

    it('writes a secret-free durable audit as the final transaction write', async () => {
        await clearDemoData(companyId, context);

        expect(mockPrisma.activityLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                action: 'DELETE',
                entityType: 'CompanyDemoData',
                entityId: companyId,
                userId: actorId,
                userNameSnapshot: 'Demo Admin',
                companyId,
                ipAddress: context.ipAddress,
                requestId: context.requestId,
                eventCode: 'DEMO_DATA_CLEARED',
                outcome: 'committed',
            }),
        });
        const serializedAudit = JSON.stringify(mockPrisma.activityLog.create.mock.calls[0]);
        expect(serializedAudit).not.toMatch(/password|token|secret|credential/i);
        expect(mockPrisma.activityLog.create.mock.invocationCallOrder[0])
            .toBeGreaterThan(mockPrisma.deviceSession.updateMany.mock.invocationCallOrder[0]);
        expect(mockPrisma.activityLog.create.mock.invocationCallOrder[0])
            .toBeGreaterThan(mockPrisma.facility.deleteMany.mock.invocationCallOrder[0]);
    });

    it('supports a zero-assignment clear without preparing or finalizing a barrier', async () => {
        installClearDb(false);

        await expect(clearDemoData(companyId, context)).resolves.toEqual({ affectedUserIds: [] });

        expect(mockPrepareBarrier).not.toHaveBeenCalled();
        expect(mockFinalizeBarrier).not.toHaveBeenCalled();
        expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
        expect(mockPrisma.refreshToken.updateMany).not.toHaveBeenCalled();
        expect(mockPrisma.deviceSession.updateMany).not.toHaveBeenCalled();
        expect(mockPrisma.activityLog.create).toHaveBeenCalledOnce();
    });

    it('retries a candidate race only before any barrier and then clears the stable set', async () => {
        const third = authorizationUser('user-third');
        authorizationUsers.set('user-third', third);
        const firstSet = candidateUsers;
        const secondSet = [
            ...candidateUsers,
            candidateUser('user-third', { facility: ['fa-third'] }),
        ].sort((left, right) => left.id.localeCompare(right.id));
        let candidateRead = 0;
        mockPrisma.user.findMany.mockImplementation(async (args: any) => {
            if (args.where?._includeDeleted) {
                return args.where.id.in.map((id: string) => authorizationUsers.get(id)).filter(Boolean);
            }
            candidateRead += 1;
            return (candidateRead === 1 ? firstSet : secondSet).map((user) => ({ ...user }));
        });

        await expect(clearDemoData(companyId, context)).resolves.toEqual({
            affectedUserIds: ['user-tech', 'user-third'],
        });

        expect(mockPrisma.$transaction).toHaveBeenCalledTimes(2);
        expect(mockPrepareBarrier.mock.calls.map((call) => call[1]).sort())
            .toEqual(['user-tech', 'user-third']);
        expect(mockPrisma.stockMovement.deleteMany).toHaveBeenCalledOnce();
    });

    it('stops after three pre-barrier candidate races without deleting data', async () => {
        let candidateRead = 0;
        mockPrisma.user.findMany.mockImplementation(async (args: any) => {
            if (args.where?._includeDeleted) return [];
            candidateRead += 1;
            const extraCount = Math.floor(candidateRead / 2);
            return [
                ...candidateUsers,
                ...Array.from({ length: extraCount }, (_, index) => ({
                    id: `race-${index}`,
                    rankId: null,
                    updatedAt: initialUpdatedAt,
                    facilityAssignments: [{ id: `fa-race-${index}` }],
                    partAssignments: [],
                })),
            ].sort((left, right) => left.id.localeCompare(right.id));
        });

        await expect(clearDemoData(companyId, context)).rejects.toMatchObject({
            statusCode: 409,
            code: 'DEMO_CLEAR_CONCURRENT_CHANGE',
        });
        expect(mockPrisma.$transaction).toHaveBeenCalledTimes(3);
        expect(mockPrepareBarrier).not.toHaveBeenCalled();
        expect(mockPrisma.stockMovement.deleteMany).not.toHaveBeenCalled();
    });

    it('fails before deletes when barrier preparation is unavailable', async () => {
        mockPrepareBarrier.mockRejectedValue(new Error('redis unavailable'));

        await expect(clearDemoData(companyId, context)).rejects.toMatchObject({
            statusCode: 503,
            code: 'AUTHORIZATION_BARRIER_PREPARATION_FAILED',
        });

        expect(mockPrisma.stockMovement.deleteMany).not.toHaveBeenCalled();
        expect(mockPrisma.activityLog.create).not.toHaveBeenCalled();
    });

    it('returns a typed 503 when the committed barrier cannot be finalized', async () => {
        mockFinalizeBarrier.mockRejectedValue(new Error('redis unavailable'));

        await expect(clearDemoData(companyId, context)).rejects.toMatchObject({
            statusCode: 503,
            code: 'AUTHORIZATION_BARRIER_FINALIZATION_FAILED',
        });

        expect(mockPrisma.activityLog.create).toHaveBeenCalledOnce();
    });

    it('reconciles an ambiguous commit to the fresh fingerprint instead of the old one', async () => {
        const oldVersion = buildUserAuthorizationVersion(authorizationUsers.get('user-tech'));
        mockPrisma.$transaction.mockImplementation(async (callback: any) => {
            await callback(mockPrisma);
            throw new Error('commit acknowledgement lost');
        });

        await expect(clearDemoData(companyId, context)).rejects.toThrow('commit acknowledgement lost');

        const reconciledVersion = mockFinalizeBarrier.mock.calls[0][3];
        expect(reconciledVersion).toBe(buildUserAuthorizationVersion(authorizationUsers.get('user-tech')));
        expect(reconciledVersion).not.toBe(oldVersion);
    });

    it('aborts the request when the final durable audit write fails', async () => {
        mockPrisma.activityLog.create.mockRejectedValue(new Error('audit unavailable'));

        await expect(clearDemoData(companyId, context)).rejects.toThrow('audit unavailable');

        expect(mockPrisma.activityLog.create).toHaveBeenCalledOnce();
        expect(mockFinalizeBarrier).toHaveBeenCalledOnce();
    });

    it('revalidates the locked actor and tenant before preparing barriers or deleting', async () => {
        authorizationUsers.set(actorId, authorizationUser(actorId, { role: 'TECHNICIAN' }));

        await expect(clearDemoData(companyId, context)).rejects.toMatchObject({
            statusCode: 403,
            code: 'DEMO_CLEAR_ACTOR_FORBIDDEN',
        });
        expect(mockPrepareBarrier).not.toHaveBeenCalled();
        expect(mockPrisma.stockMovement.deleteMany).not.toHaveBeenCalled();
    });

    it('rejects a stale in-flight administrator authorization version before barriers or deletes', async () => {
        context.actorAuthorizationVersion = 'stale-authorization-version';

        await expect(clearDemoData(companyId, context)).rejects.toMatchObject({
            statusCode: 409,
            code: 'DEMO_CLEAR_ACTOR_AUTHORIZATION_STALE',
        });
        expect(mockPrepareBarrier).not.toHaveBeenCalled();
        expect(mockPrisma.stockMovement.deleteMany).not.toHaveBeenCalled();
        expect(mockPrisma.activityLog.create).not.toHaveBeenCalled();
    });

    it('rejects a missing administrator authorization version before barriers or deletes', async () => {
        context.actorAuthorizationVersion = '';

        await expect(clearDemoData(companyId, context)).rejects.toMatchObject({
            statusCode: 403,
            code: 'DEMO_CLEAR_ACTOR_VERSION_REQUIRED',
        });
        expect(mockPrepareBarrier).not.toHaveBeenCalled();
        expect(mockPrisma.stockMovement.deleteMany).not.toHaveBeenCalled();
    });

    it('requires trial status unless the controlled server-side override is enabled', async () => {
        mockPrisma.company.findFirst.mockResolvedValue({
            isActive: true,
            status: 'active',
            subscriptionEndDate: null,
            trialEndsAt: null,
        });

        await expect(clearDemoData(companyId, context)).rejects.toMatchObject({
            statusCode: 403,
            code: 'DEMO_CLEAR_TENANT_FORBIDDEN',
        });
        await expect(clearDemoData(companyId, {
            ...context,
            allowNonTrialTenant: true,
        })).resolves.toEqual({ affectedUserIds: ['user-tech'] });
        expect(mockPrisma.activityLog.create).toHaveBeenLastCalledWith({
            data: expect.objectContaining({
                metadata: expect.objectContaining({ overrideUsed: true }),
            }),
        });
    });
});

describe('root seed inventory source contract', () => {
    it('does not directly create non-zero stock or commandless opening movements', () => {
        const source = readFileSync(path.resolve(__dirname, '../../prisma/seed.ts'), 'utf8');
        const inventoryBlock = source.slice(
            source.indexOf('// INVENTORY ITEMS'),
            source.indexOf('// Document template'),
        );

        expect(inventoryBlock).not.toMatch(/currentStock:\s*[1-9]/);
        expect(inventoryBlock).not.toContain('prisma.stockMovement.create');
        expect(inventoryBlock).toContain('seedInventoryItemWithOpeningBalance');
    });

    it('routes demo opening stock through the same ledger helper', () => {
        const source = readFileSync(path.resolve(__dirname, './demoSeedService.ts'), 'utf8');
        const inventoryBlock = source.slice(
            source.indexOf('// SUPPLIER & INVENTORY'),
            source.indexOf('// MAINTENANCE RECORDS'),
        );

        expect(inventoryBlock).not.toContain('prisma.inventoryItem.create');
        expect(inventoryBlock).not.toContain('prisma.stockMovement.create');
        expect(inventoryBlock).toContain('seedInventoryItemWithOpeningBalance');
        expect(source).toContain('facilityIndex: number');
    });
});
