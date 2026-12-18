import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// ─── Hoisted mocks ──────────────────────────────────────────────
const { mockPrisma } = vi.hoisted(() => {
    const createDeleteMany = () => vi.fn().mockResolvedValue({ count: 0 });
    return {
        mockPrisma: {
            // Read by the real tenant quota helper; Starter (basic) has unlimited sites and 2,000 equipment.
            company: {
                findUnique: vi.fn().mockResolvedValue({
                    plan: 'basic', maxUsers: 8, maxFacilities: 999, maxEquipment: null, maxStorageMB: null,
                    features: null, subscriptionEndDate: null, trialEndsAt: null, status: 'active',
                }),
            },
            facilityType: { findMany: vi.fn() },
            maintenanceType: { findMany: vi.fn() },
            facility: { create: vi.fn(), count: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), deleteMany: createDeleteMany() },
            system: { create: vi.fn(), deleteMany: createDeleteMany() },
            part: { create: vi.fn(), count: vi.fn().mockResolvedValue(0), deleteMany: createDeleteMany() },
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
                count: vi.fn(),
                deleteMany: createDeleteMany(),
            },
            activityLog: { create: vi.fn().mockResolvedValue({}), deleteMany: createDeleteMany() },
            workOrderChecklist: { deleteMany: createDeleteMany() },
            runningHoursLog: { count: vi.fn(), deleteMany: createDeleteMany() },
            billOfMaterial: { deleteMany: createDeleteMany() },
            partAssignment: { deleteMany: createDeleteMany() },
            facilityAssignment: { deleteMany: createDeleteMany() },
            user: {
                findFirst: vi.fn(),
                findMany: vi.fn().mockResolvedValue([]),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
            photo: { count: vi.fn(), deleteMany: createDeleteMany() },
            document: { count: vi.fn(), deleteMany: createDeleteMany() },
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

// ─── Imports ────────────────────────────────────────────────────
import { seedDemoData, clearDemoData } from './demoSeedService';
import { generateSecurePassword } from '../utils/password';
import { getTenantPrisma } from '../config/tenantPrisma';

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
        mockPrisma.$queryRaw.mockResolvedValue([{
            id: 'supplier-1',
            name: 'Marine Spare Parts Inc.',
        }]);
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
        mockPrisma.facility.count.mockResolvedValue(0);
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

    it('creates the facilities under the tenant row lock after re-checking the count', async () => {
        await seedDemoData(companyId, userId);

        expect(mockPrisma.facility.count).toHaveBeenCalledWith({ where: { companyId, deletedAt: null } });
        const lockCall = mockPrisma.$queryRaw.mock.invocationCallOrder[0];
        expect(lockCall).toBeLessThan(mockPrisma.facility.count.mock.invocationCallOrder[0]);
        expect(mockPrisma.facility.count.mock.invocationCallOrder[0])
            .toBeLessThan(mockPrisma.facility.create.mock.invocationCallOrder[0]);
    });

    it('refuses to create anything when a parallel seed already created facilities', async () => {
        mockPrisma.facility.count.mockResolvedValue(2);

        await expect(seedDemoData(companyId, userId)).rejects.toMatchObject({ code: 'DEMO_ALREADY_SEEDED' });
        expect(mockPrisma.facility.create).not.toHaveBeenCalled();
        expect(mockPrisma.system.create).not.toHaveBeenCalled();
    });

    it('creates only the first demo site on a one-site plan and puts all demo data there', async () => {
        mockPrisma.company.findUnique.mockResolvedValueOnce({
            plan: 'free', maxUsers: 3, maxFacilities: 1, maxEquipment: null, maxStorageMB: null,
            features: null, subscriptionEndDate: null, trialEndsAt: null, status: 'active',
        });

        const result = await seedDemoData(companyId, userId);

        expect(mockPrisma.facility.create).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({ facilities: 1, systems: 4, parts: 6 });
        const facilityIds = new Set([
            ...mockPrisma.system.create.mock.calls.map(([args]: any[]) => args.data.facilityId),
            ...mockPrisma.inventoryItem.create.mock.calls.map(([args]: any[]) => args.data.facilityId),
        ]);
        expect([...facilityIds]).toEqual(['fac-mv-demo-star']);
    });

    it('checks the equipment limit for all demo parts under the tenant lock and creates none when they do not fit', async () => {
        mockPrisma.part.count.mockResolvedValueOnce(97);
        mockPrisma.company.findUnique
            .mockResolvedValueOnce({
                plan: 'free', maxUsers: 3, maxFacilities: 1, maxEquipment: null, maxStorageMB: null,
                features: null, subscriptionEndDate: null, trialEndsAt: null, status: 'active',
            })
            .mockResolvedValueOnce({
                plan: 'free', maxUsers: 3, maxFacilities: 1, maxEquipment: null, maxStorageMB: null,
                features: null, subscriptionEndDate: null, trialEndsAt: null, status: 'active',
            });

        await expect(seedDemoData(companyId, userId)).rejects.toMatchObject({ code: 'EQUIPMENT_LIMIT_REACHED' });
        expect(mockPrisma.part.count).toHaveBeenCalledWith({ where: { companyId, deletedAt: null, system: { deletedAt: null, facility: { deletedAt: null } } } });
        expect(mockPrisma.part.create).not.toHaveBeenCalled();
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
        mockPrisma.$queryRaw.mockResolvedValue([{
            id: 'supplier-1',
            name: 'Industrial Components Co.',
        }]);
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
    const actor = { userId: 'admin-1', userNameSnapshot: 'Ada Admin', ipAddress: '203.0.113.5' };

    beforeEach(() => {
        vi.clearAllMocks();
        mockPrisma.$transaction.mockImplementation((callback: any) => callback(mockPrisma));
        mockPrisma.user.findMany.mockResolvedValue([]);
        mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
        mockPrisma.facility.findMany.mockResolvedValue([
            { name: 'MV Demo Star', identifier: 'IMO-1234567' },
            { name: 'Main Workshop', identifier: 'WSH-DEMO-001' },
        ]);
        for (const model of ['document', 'photo', 'survey', 'runningHoursLog'] as const) {
            mockPrisma[model].count.mockResolvedValue(0);
        }
        (getTenantPrisma as any).mockReturnValue(mockPrisma);
    });

    it.each(['document', 'photo', 'survey', 'runningHoursLog'] as const)(
        'refuses when the tenant holds a %s, which demo seeding never creates',
        async (model) => {
            mockPrisma[model].count.mockResolvedValue(1);

            await expect(clearDemoData(companyId, actor)).rejects.toMatchObject({ code: 'DEMO_CLEAR_NOT_ALLOWED' });

            expect(mockPrisma[model].count).toHaveBeenCalledWith({ where: { companyId } });
            expect(mockPrisma.stockMovement.deleteMany).not.toHaveBeenCalled();
            expect(mockPrisma.facility.deleteMany).not.toHaveBeenCalled();
        },
    );

    it('keeps the load-then-clear flow: every unseeded model is checked and found empty', async () => {
        await clearDemoData(companyId, actor);

        for (const model of ['document', 'photo', 'survey', 'runningHoursLog'] as const) {
            expect(mockPrisma[model].count).toHaveBeenCalledWith({ where: { companyId } });
        }
        expect(mockPrisma.facility.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('seeding writes none of the models the clear treats as real data', () => {
        const source = readFileSync(path.resolve(__dirname, './demoSeedService.ts'), 'utf8');
        const seed = source.slice(source.indexOf('export async function seedDemoData'), source.indexOf('export interface DemoClearActor'));
        for (const model of ['document', 'photo', 'survey', 'runningHoursLog']) {
            expect(seed).not.toMatch(new RegExp(`\\.${model}\\.(create|createMany|upsert)\\(`));
        }
    });

    it('checks every facility, soft-deleted ones included, under the tenant lock before deleting', async () => {
        await clearDemoData(companyId, actor);

        expect(mockPrisma.facility.findMany).toHaveBeenCalledWith({
            where: { companyId, _includeDeleted: true },
            select: { name: true, identifier: true },
        });
        expect(mockPrisma.$queryRaw.mock.invocationCallOrder[0])
            .toBeLessThan(mockPrisma.facility.findMany.mock.invocationCallOrder[0]);
        expect(mockPrisma.facility.deleteMany).toHaveBeenCalled();
    });

    it.each([
        ['a customer facility beside the demo ones', [
            { name: 'MV Demo Star', identifier: 'IMO-1234567' },
            { name: 'MV Real Ship', identifier: 'IMO-9876543' },
        ]],
        ['a renamed demo facility', [{ name: 'MV Our Ship', identifier: 'IMO-1234567' }]],
        ['no facilities at all', []],
    ])('refuses to wipe a tenant with %s and deletes nothing', async (_label, facilities) => {
        mockPrisma.facility.findMany.mockResolvedValue(facilities);

        await expect(clearDemoData(companyId, actor)).rejects.toMatchObject({ code: 'DEMO_CLEAR_NOT_ALLOWED' });

        expect(mockPrisma.stockMovement.deleteMany).not.toHaveBeenCalled();
        expect(mockPrisma.facility.deleteMany).not.toHaveBeenCalled();
        expect(mockPrisma.activityLog.create).not.toHaveBeenCalled();
    });

    it('accepts the manufacturing template facilities as demo data', async () => {
        mockPrisma.facility.findMany.mockResolvedValue([
            { name: 'Demo Plant Alpha', identifier: 'PLANT-DEMO-001' },
            { name: 'Central Maintenance Workshop', identifier: 'WSH-DEMO-002' },
        ]);

        await clearDemoData(companyId, actor);

        expect(mockPrisma.facility.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('skips the demo-only check for the operator override', async () => {
        mockPrisma.facility.findMany.mockResolvedValue([{ name: 'MV Real Ship', identifier: 'IMO-9876543' }]);

        await clearDemoData(companyId, actor, { allowNonDemoData: true });

        expect(mockPrisma.facility.findMany).not.toHaveBeenCalled();
        expect(mockPrisma.facility.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes surveys (and their findings) before the work orders those findings restrict', async () => {
        await clearDemoData(companyId, actor, { allowNonDemoData: true });

        expect(mockPrisma.survey.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
        expect(mockPrisma.survey.deleteMany.mock.invocationCallOrder[0])
            .toBeLessThan(mockPrisma.workOrder.deleteMany.mock.invocationCallOrder[0]);
    });

    it('deletes stock movements first', async () => {
        await clearDemoData(companyId, actor);

        expect(mockPrisma.stockMovement.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes movement then command before inventory item inside the tenant transaction', async () => {
        await clearDemoData(companyId, actor);

        expect(mockPrisma.stockMovement.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
        expect(mockPrisma.inventoryCommand.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
        expect(mockPrisma.inventoryItem.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
        expect(mockPrisma.stockMovement.deleteMany.mock.invocationCallOrder[0])
            .toBeLessThan(mockPrisma.inventoryCommand.deleteMany.mock.invocationCallOrder[0]);
        expect(mockPrisma.inventoryCommand.deleteMany.mock.invocationCallOrder[0])
            .toBeLessThan(mockPrisma.inventoryItem.deleteMany.mock.invocationCallOrder[0]);
    });

    it('deletes notifications', async () => {
        await clearDemoData(companyId, actor);

        expect(mockPrisma.notification.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('N-7: never deletes activity/audit log rows', async () => {
        await clearDemoData(companyId, actor);

        expect(mockPrisma.activityLog.deleteMany).not.toHaveBeenCalled();
    });

    it('N-7: records an attributable activity entry inside the clear transaction', async () => {
        mockPrisma.facility.deleteMany.mockResolvedValueOnce({ count: 2 });
        mockPrisma.user.findMany.mockResolvedValue([{ id: 'user-a', updatedAt: new Date() }]);

        await clearDemoData(companyId, { ...actor, isGodSession: false });

        expect(mockPrisma.activityLog.create).toHaveBeenCalledTimes(1);
        expect(mockPrisma.activityLog.create).toHaveBeenCalledWith({
            data: {
                action: 'DELETE',
                entityType: 'DemoData',
                entityId: companyId,
                description: 'Demo data cleared after password re-authentication',
                metadata: {
                    reauthenticated: true,
                    deletedFacilityCount: 2,
                    affectedUserCount: 1,
                    isGodSession: false,
                },
                userId: 'admin-1',
                userNameSnapshot: 'Ada Admin',
                companyId,
                ipAddress: '203.0.113.5',
            },
        });
        expect(mockPrisma.facility.deleteMany.mock.invocationCallOrder[0])
            .toBeLessThan(mockPrisma.activityLog.create.mock.invocationCallOrder[0]);
    });

    it('deletes work order checklists', async () => {
        await clearDemoData(companyId, actor);

        expect(mockPrisma.workOrderChecklist.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes work orders', async () => {
        await clearDemoData(companyId, actor);

        expect(mockPrisma.workOrder.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes maintenance records', async () => {
        await clearDemoData(companyId, actor);

        expect(mockPrisma.maintenanceRecord.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes inventory items', async () => {
        await clearDemoData(companyId, actor);

        expect(mockPrisma.inventoryItem.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes suppliers', async () => {
        await clearDemoData(companyId, actor);

        expect(mockPrisma.supplier.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes parts', async () => {
        await clearDemoData(companyId, actor);

        expect(mockPrisma.part.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes systems', async () => {
        await clearDemoData(companyId, actor);

        expect(mockPrisma.system.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes facilities', async () => {
        await clearDemoData(companyId, actor);

        expect(mockPrisma.facility.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('bumps every affected user authorization revision in the clear transaction', async () => {
        const firstUpdatedAt = new Date('2026-07-14T00:00:00.000Z');
        const secondUpdatedAt = new Date('2026-07-14T00:00:00.500Z');
        mockPrisma.user.findMany.mockResolvedValue([
            { id: 'user-a', updatedAt: firstUpdatedAt },
            { id: 'user-b', updatedAt: secondUpdatedAt },
        ]);

        const result = await clearDemoData(companyId, actor);

        // Tenant row lock for the demo-only check, then the affected-user lock.
        expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(2);
        expect(mockPrisma.user.updateMany).toHaveBeenNthCalledWith(1, {
            where: { id: 'user-a', updatedAt: firstUpdatedAt },
            data: { updatedAt: expect.any(Date) },
        });
        expect(mockPrisma.user.updateMany).toHaveBeenNthCalledWith(2, {
            where: { id: 'user-b', updatedAt: secondUpdatedAt },
            data: { updatedAt: expect.any(Date) },
        });
        expect(result).toEqual({ affectedUserIds: ['user-a', 'user-b'] });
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
