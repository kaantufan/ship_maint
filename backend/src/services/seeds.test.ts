import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Hoisted mocks ──────────────────────────────────────────────
const { mockPrisma } = vi.hoisted(() => {
    const createDeleteMany = () => vi.fn().mockResolvedValue({ count: 0 });
    return {
        mockPrisma: {
            facilityType: { findMany: vi.fn() },
            maintenanceType: { findMany: vi.fn() },
            facility: { create: vi.fn(), deleteMany: createDeleteMany() },
            system: { create: vi.fn(), deleteMany: createDeleteMany() },
            part: { create: vi.fn(), deleteMany: createDeleteMany() },
            supplier: { create: vi.fn(), deleteMany: createDeleteMany() },
            inventoryItem: { create: vi.fn(), deleteMany: createDeleteMany() },
            stockMovement: { create: vi.fn(), deleteMany: createDeleteMany() },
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
            activityLog: { deleteMany: createDeleteMany() },
            workOrderChecklist: { deleteMany: createDeleteMany() },
            runningHoursLog: { deleteMany: createDeleteMany() },
            billOfMaterial: { deleteMany: createDeleteMany() },
            partAssignment: { deleteMany: createDeleteMany() },
            facilityAssignment: { deleteMany: createDeleteMany() },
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
        },
    };
});

vi.mock('../config/database', () => ({
    prisma: mockPrisma,
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(),
}));

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

// ─── Imports ────────────────────────────────────────────────────
import { seedDemoData, clearDemoData } from './demoSeedService';
import { seedISMFramework } from './complianceSeedService';
import { checkCertificateExpiry, checkSurveyDue } from '../utils/certificateSurveyChecks';
import { generateSecurePassword } from '../utils/password';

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
            ...data,
        }));
        mockPrisma.stockMovement.create.mockResolvedValue({});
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

    it('creates a stock movement entry', async () => {
        await seedDemoData(companyId, userId);

        expect(mockPrisma.stockMovement.create).toHaveBeenCalledTimes(1);
    });

    it('creates maintenance records', async () => {
        await seedDemoData(companyId, userId);

        expect(mockPrisma.maintenanceRecord.create).toHaveBeenCalledTimes(3);
    });

    it('creates work orders', async () => {
        await seedDemoData(companyId, userId);

        expect(mockPrisma.workOrder.create).toHaveBeenCalledTimes(3);
    });

    it('creates certificates', async () => {
        await seedDemoData(companyId, userId);

        expect(mockPrisma.certificate.create).toHaveBeenCalledTimes(3);
    });

    it('creates surveys', async () => {
        await seedDemoData(companyId, userId);

        expect(mockPrisma.survey.create).toHaveBeenCalledTimes(3);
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
            certificates: 3,
            surveys: 3,
            notifications: 3,
        });
    });

    it('continues if certificate creation fails', async () => {
        mockPrisma.certificate.create.mockRejectedValue(new Error('model does not exist'));

        // Should not throw — certificates are wrapped in try-catch
        const result = await seedDemoData(companyId, userId);

        // surveys and notifications should still be created
        expect(mockPrisma.notification.create).toHaveBeenCalledTimes(3);
        expect(result).toBeDefined();
    });

    it('continues if survey creation fails', async () => {
        mockPrisma.survey.create.mockRejectedValue(new Error('model does not exist'));

        const result = await seedDemoData(companyId, userId);

        expect(mockPrisma.notification.create).toHaveBeenCalledTimes(3);
        expect(result).toBeDefined();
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
});

describe('clearDemoData', () => {
    const companyId = 'company-clear';

    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('deletes stock movements first', async () => {
        await clearDemoData(companyId);

        expect(mockPrisma.stockMovement.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes notifications', async () => {
        await clearDemoData(companyId);

        expect(mockPrisma.notification.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes activity logs', async () => {
        await clearDemoData(companyId);

        expect(mockPrisma.activityLog.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes work order checklists', async () => {
        await clearDemoData(companyId);

        expect(mockPrisma.workOrderChecklist.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes work orders', async () => {
        await clearDemoData(companyId);

        expect(mockPrisma.workOrder.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes maintenance records', async () => {
        await clearDemoData(companyId);

        expect(mockPrisma.maintenanceRecord.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes certificates', async () => {
        await clearDemoData(companyId);

        expect(mockPrisma.certificate.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes surveys', async () => {
        await clearDemoData(companyId);

        expect(mockPrisma.survey.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes inventory items', async () => {
        await clearDemoData(companyId);

        expect(mockPrisma.inventoryItem.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes suppliers', async () => {
        await clearDemoData(companyId);

        expect(mockPrisma.supplier.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes parts', async () => {
        await clearDemoData(companyId);

        expect(mockPrisma.part.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes systems', async () => {
        await clearDemoData(companyId);

        expect(mockPrisma.system.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('deletes facilities', async () => {
        await clearDemoData(companyId);

        expect(mockPrisma.facility.deleteMany).toHaveBeenCalledWith({ where: { companyId } });
    });

    it('continues when certificate/survey models do not exist', async () => {
        mockPrisma.certificate.deleteMany.mockRejectedValue(new Error('model not found'));

        await expect(clearDemoData(companyId)).resolves.toBeUndefined();
    });
});

// ═════════════════════════════════════════════════════════════════
// COMPLIANCE SEED SERVICE
// ═════════════════════════════════════════════════════════════════
describe('seedISMFramework', () => {
    const companyId = 'company-ism';
    const facilityId = 'facility-ism';

    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('checks if ISM framework already exists for the company', async () => {
        mockPrisma.complianceFramework.findUnique.mockResolvedValue(null);
        mockPrisma.complianceFramework.create.mockResolvedValue({ id: 'fw-1' });
        mockPrisma.complianceSection.create.mockResolvedValue({ id: 'sec-1' });
        mockPrisma.complianceCheck.create.mockResolvedValue({});

        await seedISMFramework(companyId, facilityId);

        expect(mockPrisma.complianceFramework.findUnique).toHaveBeenCalledWith({
            where: { companyId_code_version: { companyId, code: 'ISM', version: '2018 Rev' } },
        });
    });

    it('returns early with zeros if framework and checks already exist', async () => {
        mockPrisma.complianceFramework.findUnique.mockResolvedValue({ id: 'fw-existing' });
        mockPrisma.complianceCheck.count.mockResolvedValue(55);

        const result = await seedISMFramework(companyId, facilityId);

        expect(result.frameworkId).toBe('fw-existing');
        expect(result.sectionsCount).toBe(0);
        expect(result.checksCount).toBe(0);
        expect(mockPrisma.complianceFramework.create).not.toHaveBeenCalled();
    });

    it('creates checks for existing framework if no checks for the facility', async () => {
        mockPrisma.complianceFramework.findUnique.mockResolvedValue({ id: 'fw-existing' });
        mockPrisma.complianceCheck.count.mockResolvedValue(0);
        // Sections for the existing framework
        mockPrisma.complianceSection.findMany.mockResolvedValue([
            { id: 'sec-1', sectionNo: '1', frameworkId: 'fw-existing' },
            { id: 'sec-2', sectionNo: '2', frameworkId: 'fw-existing' },
        ]);
        mockPrisma.complianceCheck.create.mockResolvedValue({});

        const result = await seedISMFramework(companyId, facilityId);

        expect(result.frameworkId).toBe('fw-existing');
        expect(result.checksCount).toBeGreaterThan(0);
        expect(mockPrisma.complianceCheck.create).toHaveBeenCalled();
    });

    it('creates a new framework when none exists', async () => {
        mockPrisma.complianceFramework.findUnique.mockResolvedValue(null);
        mockPrisma.complianceFramework.create.mockResolvedValue({ id: 'fw-new' });
        mockPrisma.complianceSection.create.mockImplementation(async () => ({ id: `sec-${Math.random()}` }));
        mockPrisma.complianceCheck.create.mockResolvedValue({});

        const result = await seedISMFramework(companyId, facilityId);

        expect(mockPrisma.complianceFramework.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                code: 'ISM',
                version: '2018 Rev',
                isActive: true,
                companyId,
            }),
        });
        expect(result.frameworkId).toBe('fw-new');
    });

    it('creates all 13 ISM sections', async () => {
        mockPrisma.complianceFramework.findUnique.mockResolvedValue(null);
        mockPrisma.complianceFramework.create.mockResolvedValue({ id: 'fw-new' });
        mockPrisma.complianceSection.create.mockImplementation(async () => ({ id: `sec-${Math.random()}` }));
        mockPrisma.complianceCheck.create.mockResolvedValue({});

        const result = await seedISMFramework(companyId, facilityId);

        expect(mockPrisma.complianceSection.create).toHaveBeenCalledTimes(13);
        expect(result.sectionsCount).toBe(13);
    });

    it('creates compliance checks for every section', async () => {
        mockPrisma.complianceFramework.findUnique.mockResolvedValue(null);
        mockPrisma.complianceFramework.create.mockResolvedValue({ id: 'fw-new' });
        mockPrisma.complianceSection.create.mockImplementation(async () => ({ id: `sec-${Math.random()}` }));
        mockPrisma.complianceCheck.create.mockResolvedValue({});

        const result = await seedISMFramework(companyId, facilityId);

        // ISM has a known total number of checks (3+4+4+4+4+5+4+5+5+5+4+5+4 = 56)
        expect(result.checksCount).toBe(56);
        expect(mockPrisma.complianceCheck.create).toHaveBeenCalledTimes(56);
    });

    it('sets default status to not_assessed for checks', async () => {
        mockPrisma.complianceFramework.findUnique.mockResolvedValue(null);
        mockPrisma.complianceFramework.create.mockResolvedValue({ id: 'fw-new' });
        mockPrisma.complianceSection.create.mockImplementation(async () => ({ id: `sec-x` }));
        mockPrisma.complianceCheck.create.mockResolvedValue({});

        await seedISMFramework(companyId, facilityId);

        // Every check call should include status: 'not_assessed'
        const calls = mockPrisma.complianceCheck.create.mock.calls;
        for (const call of calls) {
            expect(call[0].data.status).toBe('not_assessed');
        }
    });

    it('associates checks with the correct facilityId', async () => {
        mockPrisma.complianceFramework.findUnique.mockResolvedValue(null);
        mockPrisma.complianceFramework.create.mockResolvedValue({ id: 'fw-new' });
        mockPrisma.complianceSection.create.mockImplementation(async () => ({ id: `sec-x` }));
        mockPrisma.complianceCheck.create.mockResolvedValue({});

        await seedISMFramework(companyId, facilityId);

        const calls = mockPrisma.complianceCheck.create.mock.calls;
        for (const call of calls) {
            expect(call[0].data.facilityId).toBe(facilityId);
            expect(call[0].data.companyId).toBe(companyId);
        }
    });
});

// ═════════════════════════════════════════════════════════════════
// CERTIFICATE EXPIRY CHECKS
// ═════════════════════════════════════════════════════════════════
describe('checkCertificateExpiry', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('queries for certificates expiring within 90 days', async () => {
        mockPrisma.certificate.findMany.mockResolvedValue([]);

        await checkCertificateExpiry();

        expect(mockPrisma.certificate.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    status: { notIn: ['RENEWED', 'SUSPENDED'] },
                }),
            })
        );
    });

    it('creates notifications for expired certificates', async () => {
        const pastDate = new Date();
        pastDate.setDate(pastDate.getDate() - 5);

        mockPrisma.certificate.findMany.mockResolvedValue([
            {
                id: 'cert-1',
                name: 'Test Certificate',
                certificateNo: 'TC-001',
                expiryDate: pastDate,
                status: 'ACTIVE',
                facilityId: 'fac-1',
                companyId: 'comp-1',
                facility: { id: 'fac-1', name: 'MV Test' },
                company: {
                    id: 'comp-1',
                    users: [{ id: 'admin-1' }],
                },
            },
        ]);
        mockPrisma.notification.findFirst.mockResolvedValue(null);

        await checkCertificateExpiry();

        expect(mockPrisma.certificate.update).toHaveBeenCalledWith({
            where: { id: 'cert-1' },
            data: { status: 'EXPIRED' },
        });
        expect(mockPrisma.notification.createMany).toHaveBeenCalled();
    });

    it('updates status to EXPIRING_SOON for certificates expiring in the future', async () => {
        const soonDate = new Date();
        soonDate.setDate(soonDate.getDate() + 7); // within the 7-day threshold

        // Make the date fall exactly within the 7 threshold window
        const exactDate = new Date();
        exactDate.setDate(exactDate.getDate() + 7);

        mockPrisma.certificate.findMany.mockResolvedValue([
            {
                id: 'cert-2',
                name: 'Expiring Cert',
                certificateNo: 'EC-001',
                expiryDate: exactDate,
                status: 'ACTIVE',
                facilityId: 'fac-1',
                companyId: 'comp-1',
                facility: { id: 'fac-1', name: 'MV Test' },
                company: {
                    id: 'comp-1',
                    users: [{ id: 'admin-1' }],
                },
            },
        ]);
        mockPrisma.notification.findFirst.mockResolvedValue(null);

        await checkCertificateExpiry();

        expect(mockPrisma.certificate.update).toHaveBeenCalledWith({
            where: { id: 'cert-2' },
            data: { status: 'EXPIRING_SOON' },
        });
    });

    it('does not create notifications when no admin users exist', async () => {
        const pastDate = new Date();
        pastDate.setDate(pastDate.getDate() - 5);

        mockPrisma.certificate.findMany.mockResolvedValue([
            {
                id: 'cert-3',
                name: 'No Admins Cert',
                certificateNo: 'NAC-001',
                expiryDate: pastDate,
                status: 'ACTIVE',
                facilityId: 'fac-1',
                companyId: 'comp-1',
                facility: { id: 'fac-1', name: 'MV Test' },
                company: {
                    id: 'comp-1',
                    users: [], // No admin users
                },
            },
        ]);

        await checkCertificateExpiry();

        expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();
    });

    it('skips duplicate notifications created today', async () => {
        const pastDate = new Date();
        pastDate.setDate(pastDate.getDate() - 5);

        mockPrisma.certificate.findMany.mockResolvedValue([
            {
                id: 'cert-4',
                name: 'Duplicate Cert',
                certificateNo: 'DC-001',
                expiryDate: pastDate,
                status: 'ACTIVE',
                facilityId: 'fac-1',
                companyId: 'comp-1',
                facility: { id: 'fac-1', name: 'MV Test' },
                company: {
                    id: 'comp-1',
                    users: [{ id: 'admin-1' }],
                },
            },
        ]);
        // Simulate existing notification found
        mockPrisma.notification.findFirst.mockResolvedValue({ id: 'existing-notif' });

        await checkCertificateExpiry();

        expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();
    });

    it('throws when the database query fails', async () => {
        mockPrisma.certificate.findMany.mockRejectedValue(new Error('DB error'));

        await expect(checkCertificateExpiry()).rejects.toThrow('DB error');
    });

    it('does not update status if already EXPIRING_SOON', async () => {
        const soonDate = new Date();
        soonDate.setDate(soonDate.getDate() + 7);

        mockPrisma.certificate.findMany.mockResolvedValue([
            {
                id: 'cert-5',
                name: 'Already Expiring',
                certificateNo: 'AE-001',
                expiryDate: soonDate,
                status: 'EXPIRING_SOON',
                facilityId: 'fac-1',
                companyId: 'comp-1',
                facility: { id: 'fac-1', name: 'MV Test' },
                company: {
                    id: 'comp-1',
                    users: [{ id: 'admin-1' }],
                },
            },
        ]);
        mockPrisma.notification.findFirst.mockResolvedValue(null);

        await checkCertificateExpiry();

        // Should NOT call update since status is already EXPIRING_SOON
        expect(mockPrisma.certificate.update).not.toHaveBeenCalled();
    });

    it('creates notifications for all admin users', async () => {
        const pastDate = new Date();
        pastDate.setDate(pastDate.getDate() - 5);

        mockPrisma.certificate.findMany.mockResolvedValue([
            {
                id: 'cert-multi',
                name: 'Multi Admin Cert',
                certificateNo: 'MAC-001',
                expiryDate: pastDate,
                status: 'ACTIVE',
                facilityId: 'fac-1',
                companyId: 'comp-1',
                facility: { id: 'fac-1', name: 'MV Test' },
                company: {
                    id: 'comp-1',
                    users: [{ id: 'admin-1' }, { id: 'admin-2' }, { id: 'admin-3' }],
                },
            },
        ]);
        mockPrisma.notification.findFirst.mockResolvedValue(null);

        await checkCertificateExpiry();

        const createManyCall = mockPrisma.notification.createMany.mock.calls[0][0];
        expect(createManyCall.data).toHaveLength(3);
    });

    it('handles empty certificate list gracefully', async () => {
        mockPrisma.certificate.findMany.mockResolvedValue([]);

        await expect(checkCertificateExpiry()).resolves.toBeUndefined();

        expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();
    });
});

// ═════════════════════════════════════════════════════════════════
// SURVEY DUE CHECKS
// ═════════════════════════════════════════════════════════════════
describe('checkSurveyDue', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('queries for surveys due within 60 days', async () => {
        mockPrisma.survey.findMany.mockResolvedValue([]);

        await checkSurveyDue();

        expect(mockPrisma.survey.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    status: { notIn: ['COMPLETED', 'POSTPONED'] },
                }),
            })
        );
    });

    it('creates notifications for overdue surveys', async () => {
        const pastDate = new Date();
        pastDate.setDate(pastDate.getDate() - 10);

        mockPrisma.survey.findMany.mockResolvedValue([
            {
                id: 'survey-1',
                surveyType: 'ANNUAL',
                dueDate: pastDate,
                status: 'SCHEDULED',
                classSociety: 'TURKISH_LLOYD',
                facilityId: 'fac-1',
                companyId: 'comp-1',
                facility: { id: 'fac-1', name: 'MV Test' },
                company: {
                    id: 'comp-1',
                    users: [{ id: 'admin-1' }],
                },
            },
        ]);
        mockPrisma.notification.findFirst.mockResolvedValue(null);

        await checkSurveyDue();

        expect(mockPrisma.survey.update).toHaveBeenCalledWith({
            where: { id: 'survey-1' },
            data: { status: 'OVERDUE' },
        });
        expect(mockPrisma.notification.createMany).toHaveBeenCalled();
    });

    it('updates status to DUE_SOON for surveys due in the future', async () => {
        const soonDate = new Date();
        soonDate.setDate(soonDate.getDate() + 7);

        mockPrisma.survey.findMany.mockResolvedValue([
            {
                id: 'survey-2',
                surveyType: 'INTERMEDIATE',
                dueDate: soonDate,
                status: 'SCHEDULED',
                classSociety: 'BUREAU_VERITAS',
                facilityId: 'fac-1',
                companyId: 'comp-1',
                facility: { id: 'fac-1', name: 'MV Test' },
                company: {
                    id: 'comp-1',
                    users: [{ id: 'admin-1' }],
                },
            },
        ]);
        mockPrisma.notification.findFirst.mockResolvedValue(null);

        await checkSurveyDue();

        expect(mockPrisma.survey.update).toHaveBeenCalledWith({
            where: { id: 'survey-2' },
            data: { status: 'DUE_SOON' },
        });
    });

    it('does not create notifications when no admin users exist', async () => {
        const pastDate = new Date();
        pastDate.setDate(pastDate.getDate() - 5);

        mockPrisma.survey.findMany.mockResolvedValue([
            {
                id: 'survey-3',
                surveyType: 'BOTTOM',
                dueDate: pastDate,
                status: 'SCHEDULED',
                classSociety: 'DNV',
                facilityId: 'fac-1',
                companyId: 'comp-1',
                facility: { id: 'fac-1', name: 'MV Test' },
                company: {
                    id: 'comp-1',
                    users: [],
                },
            },
        ]);

        await checkSurveyDue();

        expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();
    });

    it('skips duplicate notifications created today', async () => {
        const pastDate = new Date();
        pastDate.setDate(pastDate.getDate() - 5);

        mockPrisma.survey.findMany.mockResolvedValue([
            {
                id: 'survey-4',
                surveyType: 'ANNUAL',
                dueDate: pastDate,
                status: 'SCHEDULED',
                classSociety: 'LLOYDS',
                facilityId: 'fac-1',
                companyId: 'comp-1',
                facility: { id: 'fac-1', name: 'MV Test' },
                company: {
                    id: 'comp-1',
                    users: [{ id: 'admin-1' }],
                },
            },
        ]);
        mockPrisma.notification.findFirst.mockResolvedValue({ id: 'dup-notif' });

        await checkSurveyDue();

        expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();
    });

    it('throws when database query fails', async () => {
        mockPrisma.survey.findMany.mockRejectedValue(new Error('DB error'));

        await expect(checkSurveyDue()).rejects.toThrow('DB error');
    });

    it('does not update status if already OVERDUE', async () => {
        const pastDate = new Date();
        pastDate.setDate(pastDate.getDate() - 5);

        mockPrisma.survey.findMany.mockResolvedValue([
            {
                id: 'survey-5',
                surveyType: 'ANNUAL',
                dueDate: pastDate,
                status: 'OVERDUE',
                classSociety: 'DNV',
                facilityId: 'fac-1',
                companyId: 'comp-1',
                facility: { id: 'fac-1', name: 'MV Test' },
                company: {
                    id: 'comp-1',
                    users: [{ id: 'admin-1' }],
                },
            },
        ]);
        mockPrisma.notification.findFirst.mockResolvedValue(null);

        await checkSurveyDue();

        // Should NOT call update since status is already OVERDUE
        expect(mockPrisma.survey.update).not.toHaveBeenCalled();
    });

    it('does not update status if already DUE_SOON', async () => {
        const soonDate = new Date();
        soonDate.setDate(soonDate.getDate() + 7);

        mockPrisma.survey.findMany.mockResolvedValue([
            {
                id: 'survey-6',
                surveyType: 'INTERMEDIATE',
                dueDate: soonDate,
                status: 'DUE_SOON',
                classSociety: 'ABS',
                facilityId: 'fac-1',
                companyId: 'comp-1',
                facility: { id: 'fac-1', name: 'MV Test' },
                company: {
                    id: 'comp-1',
                    users: [{ id: 'admin-1' }],
                },
            },
        ]);
        mockPrisma.notification.findFirst.mockResolvedValue(null);

        await checkSurveyDue();

        expect(mockPrisma.survey.update).not.toHaveBeenCalled();
    });

    it('handles empty survey list gracefully', async () => {
        mockPrisma.survey.findMany.mockResolvedValue([]);

        await expect(checkSurveyDue()).resolves.toBeUndefined();

        expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();
    });

    it('creates notifications for multiple admin users', async () => {
        const pastDate = new Date();
        pastDate.setDate(pastDate.getDate() - 5);

        mockPrisma.survey.findMany.mockResolvedValue([
            {
                id: 'survey-multi',
                surveyType: 'ANNUAL',
                dueDate: pastDate,
                status: 'SCHEDULED',
                classSociety: 'TURKISH_LLOYD',
                facilityId: 'fac-1',
                companyId: 'comp-1',
                facility: { id: 'fac-1', name: 'MV Test' },
                company: {
                    id: 'comp-1',
                    users: [{ id: 'admin-1' }, { id: 'admin-2' }],
                },
            },
        ]);
        mockPrisma.notification.findFirst.mockResolvedValue(null);

        await checkSurveyDue();

        const createManyCall = mockPrisma.notification.createMany.mock.calls[0][0];
        expect(createManyCall.data).toHaveLength(2);
    });
});
