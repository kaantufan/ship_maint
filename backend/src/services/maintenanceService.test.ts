import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UserRole, MaintenanceStatus } from '@prisma/client';
import { createMockPrisma, MockPrismaClient } from '../__tests__/helpers/mockPrisma';
import {
    buildUser,
    buildPart,
    buildMaintenanceRecord,
    resetFactoryCounters,
} from '../__tests__/helpers/factories';

// ─── Mocks ──────────────────────────────────────────────────────────────────

vi.mock('../config/logger', () => ({
    default: {
        error: vi.fn(),
        warn: vi.fn(),
        info: vi.fn(),
        debug: vi.fn(),
    },
}));

// Import after mocks
import {
    createMaintenanceRecord,
    updateMaintenanceRecord,
    reviewMaintenanceRecord,
    deleteMaintenanceRecord,
} from './maintenanceService';
import { BusinessRuleError, OptimisticLockError } from './workOrderService';

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Build a mock db (TenantPrismaClient) using createMockPrisma.
 * We add extra models that maintenanceService uses and that aren't in the
 * default MODELS list (billOfMaterial, stockMovement, photo).
 */
function createMockDb() {
    const db = createMockPrisma();

    // Add billOfMaterial model
    (db as any).billOfMaterial = {
        findUnique: vi.fn().mockResolvedValue(null),
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({}),
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
        update: vi.fn().mockResolvedValue({}),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        delete: vi.fn().mockResolvedValue({}),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        count: vi.fn().mockResolvedValue(0),
    };

    // Ensure photo model exists
    (db as any).photo = (db as any).photo || {
        findMany: vi.fn().mockResolvedValue([]),
    };

    // Re-wire $transaction so that the callback gets the same db reference
    db.$transaction.mockImplementation((fn: any) => {
        if (typeof fn === 'function') return fn(db);
        return Promise.all(fn);
    });

    return db;
}

function buildAdminUser(overrides: Record<string, any> = {}) {
    return {
        id: 'admin-1',
        companyId: 'company-1',
        role: UserRole.ADMIN,
        name: 'Admin User',
        rank: null,
        ...overrides,
    };
}

function buildPersonnelUser(overrides: Record<string, any> = {}) {
    return {
        id: 'personnel-1',
        companyId: 'company-1',
        role: UserRole.TECHNICIAN,
        name: 'Crew Member',
        rank: { canApprove: false },
        ...overrides,
    };
}

function buildApproverUser(overrides: Record<string, any> = {}) {
    return {
        id: 'approver-1',
        companyId: 'company-1',
        role: UserRole.TECHNICIAN,
        name: 'Chief Engineer',
        rank: { canApprove: true },
        ...overrides,
    };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('maintenanceService', () => {
    let db: ReturnType<typeof createMockDb>;

    beforeEach(() => {
        vi.clearAllMocks();
        resetFactoryCounters();
        db = createMockDb();
        db.facility.findFirst.mockResolvedValue({ id: 'facility-1', name: 'Main Facility' });
        db.user.findFirst.mockImplementation(({ where }: any) => Promise.resolve({
            id: where.id,
            name: where.id === 'approver-1' ? 'Chief Engineer' : 'Admin User',
        }));
        db.maintenanceRecord.updateMany.mockResolvedValue({ count: 1 });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // createMaintenanceRecord
    // ═══════════════════════════════════════════════════════════════════════

    describe('createMaintenanceRecord', () => {
        const validInput = {
            partId: 'part-1',
            performedDate: '2026-02-15',
            workDescription: 'Replaced oil filter',
        };

        it('should create a maintenance record for an admin user', async () => {
            const part = buildPart({ id: 'part-1' });
            db.part.findFirst.mockResolvedValue(part);

            const createdRecord = buildMaintenanceRecord({ id: 'mr-new' });
            db.maintenanceRecord.create.mockResolvedValue(createdRecord);

            const result = await createMaintenanceRecord(db as any, validInput, buildAdminUser());

            expect(db.maintenanceRecord.create).toHaveBeenCalledTimes(1);
            expect(result.id).toBe('mr-new');
        });

        it('should set status to PENDING on creation', async () => {
            const part = buildPart({ id: 'part-1' });
            db.part.findFirst.mockResolvedValue(part);
            db.maintenanceRecord.create.mockResolvedValue(buildMaintenanceRecord());

            await createMaintenanceRecord(db as any, validInput, buildAdminUser());

            const createArgs = db.maintenanceRecord.create.mock.calls[0][0];
            expect(createArgs.data.status).toBe(MaintenanceStatus.PENDING);
        });

        it('should throw BusinessRuleError when part does not exist', async () => {
            db.part.findFirst.mockResolvedValue(null);

            await expect(
                createMaintenanceRecord(db as any, validInput, buildAdminUser())
            ).rejects.toThrow(BusinessRuleError);
            await expect(
                createMaintenanceRecord(db as any, validInput, buildAdminUser())
            ).rejects.toThrow('Part not found');
        });

        it('allows a TECHNICIAN assigned to the facility with zero part assignments', async () => {
            db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
            db.part.findFirst.mockResolvedValue(buildPart({ id: 'part-1' }));
            db.maintenanceRecord.create.mockResolvedValue(buildMaintenanceRecord());

            await expect(
                createMaintenanceRecord(db as any, validInput, buildPersonnelUser())
            ).resolves.not.toThrow();

            expect((db as any).partAssignment.findFirst).not.toHaveBeenCalled();
            expect(db.part.findFirst).toHaveBeenCalledWith({
                where: {
                    id: 'part-1',
                    deletedAt: null,
                    system: {
                        deletedAt: null,
                        facilityId: { in: ['facility-1'] },
                        facility: { deletedAt: null, isActive: true },
                    },
                },
            });
        });

        it('returns metadata-safe not found when the part is outside the assigned facility', async () => {
            db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
            db.part.findFirst.mockResolvedValue(null);

            await expect(
                createMaintenanceRecord(db as any, validInput, buildPersonnelUser())
            ).rejects.toThrow('Part not found');
        });

        it('should not check part assignment for ADMIN', async () => {
            db.part.findFirst.mockResolvedValue(buildPart({ id: 'part-1' }));
            db.maintenanceRecord.create.mockResolvedValue(buildMaintenanceRecord());

            await createMaintenanceRecord(db as any, validInput, buildAdminUser());

            expect((db as any).partAssignment.findFirst).not.toHaveBeenCalled();
        });

        it('should pass optional fields (notes, maintenanceTypeId, runningHoursReading)', async () => {
            db.part.findFirst.mockResolvedValue(buildPart({ id: 'part-1' }));
            db.maintenanceRecord.create.mockResolvedValue(buildMaintenanceRecord());

            const input = {
                ...validInput,
                notes: 'Filter was heavily clogged',
                maintenanceTypeId: 'mt-oil',
                runningHoursReading: 1250,
                performedTime: '14:30',
            };

            await createMaintenanceRecord(db as any, input, buildAdminUser());

            const createArgs = db.maintenanceRecord.create.mock.calls[0][0];
            expect(createArgs.data.notes).toBe('Filter was heavily clogged');
            expect(createArgs.data.maintenanceTypeId).toBe('mt-oil');
            expect(createArgs.data.runningHoursReading).toBe(1250);
            expect(createArgs.data.performedTime).toBe('14:30');
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // updateMaintenanceRecord
    // ═══════════════════════════════════════════════════════════════════════

    describe('updateMaintenanceRecord', () => {
        it('should update a PENDING record owned by the user', async () => {
            const record = buildMaintenanceRecord({
                id: 'mr-1',
                performedById: 'personnel-1',
                status: MaintenanceStatus.PENDING,
                createdAt: new Date(), // just created
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.maintenanceRecord.update.mockResolvedValue({ ...record, workDescription: 'Updated' });

            const result = await updateMaintenanceRecord(
                db as any, 'mr-1', { workDescription: 'Updated' }, buildPersonnelUser()
            );

            expect(db.maintenanceRecord.update).toHaveBeenCalledTimes(1);
            expect(result.workDescription).toBe('Updated');
        });

        it('should throw BusinessRuleError when record does not exist', async () => {
            db.maintenanceRecord.findFirst.mockResolvedValue(null);

            await expect(
                updateMaintenanceRecord(db as any, 'mr-999', { workDescription: 'x' }, buildAdminUser())
            ).rejects.toThrow('Record not found');
        });

        it('should throw BusinessRuleError when a non-admin tries to edit someone elses record', async () => {
            const record = buildMaintenanceRecord({
                performedById: 'other-user',
                status: MaintenanceStatus.PENDING,
                createdAt: new Date(),
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);

            await expect(
                updateMaintenanceRecord(db as any, 'mr-1', { workDescription: 'x' }, buildPersonnelUser())
            ).rejects.toThrow('Cannot edit this record');
        });

        it('should allow ADMIN to edit any record', async () => {
            const record = buildMaintenanceRecord({
                performedById: 'other-user',
                status: MaintenanceStatus.PENDING,
                createdAt: new Date(),
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.maintenanceRecord.update.mockResolvedValue(record);

            await expect(
                updateMaintenanceRecord(db as any, 'mr-1', { workDescription: 'Admin fix' }, buildAdminUser())
            ).resolves.not.toThrow();
        });

        it('should throw when record is not PENDING (e.g. APPROVED)', async () => {
            const record = buildMaintenanceRecord({
                performedById: 'admin-1',
                status: MaintenanceStatus.APPROVED,
                createdAt: new Date(),
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);

            await expect(
                updateMaintenanceRecord(db as any, 'mr-1', { workDescription: 'x' }, buildAdminUser())
            ).rejects.toThrow('Cannot edit a reviewed record');
        });

        it('should throw when 24-hour edit window has expired for non-admin', async () => {
            const record = buildMaintenanceRecord({
                performedById: 'personnel-1',
                status: MaintenanceStatus.PENDING,
                createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000), // 25 hours ago
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);

            await expect(
                updateMaintenanceRecord(db as any, 'mr-1', { workDescription: 'late edit' }, buildPersonnelUser())
            ).rejects.toThrow('Edit window has expired (24 hours)');
        });

        it('should allow ADMIN to edit after 24-hour window', async () => {
            const record = buildMaintenanceRecord({
                performedById: 'admin-1',
                status: MaintenanceStatus.PENDING,
                createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000), // 48 hours ago
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.maintenanceRecord.update.mockResolvedValue(record);

            await expect(
                updateMaintenanceRecord(db as any, 'mr-1', { workDescription: 'late but admin' }, buildAdminUser())
            ).resolves.not.toThrow();
        });

        it('should only update provided fields', async () => {
            const record = buildMaintenanceRecord({
                performedById: 'admin-1',
                status: MaintenanceStatus.PENDING,
                createdAt: new Date(),
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.maintenanceRecord.update.mockResolvedValue(record);

            await updateMaintenanceRecord(
                db as any, 'mr-1', { notes: 'Just notes' }, buildAdminUser()
            );

            const updateArgs = db.maintenanceRecord.update.mock.calls[0][0];
            expect(updateArgs.data).toEqual({ notes: 'Just notes' });
            expect(updateArgs.data.workDescription).toBeUndefined();
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // reviewMaintenanceRecord
    // ═══════════════════════════════════════════════════════════════════════

    describe('reviewMaintenanceRecord', () => {
        it('should throw when user has no approval rights', async () => {
            const user = buildPersonnelUser({ rank: { canApprove: false } });

            await expect(
                reviewMaintenanceRecord(db as any, 'mr-1', { status: 'APPROVED' }, user)
            ).rejects.toThrow('No approval rights');
        });

        it('should throw when user has no rank at all', async () => {
            const user = buildPersonnelUser({ rank: null });

            await expect(
                reviewMaintenanceRecord(db as any, 'mr-1', { status: 'APPROVED' }, user)
            ).rejects.toThrow('No approval rights');
        });

        it('should throw when record does not exist', async () => {
            db.maintenanceRecord.findFirst.mockResolvedValue(null);

            await expect(
                reviewMaintenanceRecord(db as any, 'mr-999', { status: 'APPROVED' }, buildAdminUser())
            ).rejects.toThrow('Record not found');
        });

        it('should throw when record is already reviewed', async () => {
            const record = buildMaintenanceRecord({
                status: MaintenanceStatus.APPROVED,
                part: buildPart(),
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);

            await expect(
                reviewMaintenanceRecord(db as any, 'mr-1', { status: 'REJECTED' }, buildAdminUser())
            ).rejects.toThrow('Record has already been reviewed');
        });

        it('should approve a PENDING record and update part dates', async () => {
            const part = buildPart({
                id: 'part-1',
                maintenanceIntervalDays: 90,
                version: 3,
                runningHoursEnabled: false,
            });
            const record = buildMaintenanceRecord({
                id: 'mr-1',
                status: MaintenanceStatus.PENDING,
                partId: 'part-1',
                performedDate: new Date('2026-02-15'),
                part,
            });

            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.maintenanceRecord.update.mockResolvedValue({ ...record, status: 'APPROVED' });
            db.part.updateMany.mockResolvedValue({ count: 1 }); // optimistic lock success
            (db as any).billOfMaterial.findMany.mockResolvedValue([]); // no BOM entries

            const result = await reviewMaintenanceRecord(
                db as any, 'mr-1', { status: 'APPROVED', reviewComment: 'Looks good' }, buildAdminUser()
            );

            // Verify part dates were updated
            expect(db.part.updateMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'part-1', companyId: 'company-1', deletedAt: null, version: 3 },
                    data: expect.objectContaining({
                        lastMaintenanceDate: record.performedDate,
                        version: { increment: 1 },
                    }),
                })
            );

            expect(db.notification.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    type: 'MAINTENANCE_APPROVED',
                    companyId: 'company-1',
                }),
            }));
        });

        it('should throw OptimisticLockError when part version conflicts on approval', async () => {
            const part = buildPart({
                id: 'part-1', version: 3, runningHoursEnabled: false,
            });
            const record = buildMaintenanceRecord({
                id: 'mr-1',
                status: MaintenanceStatus.PENDING,
                partId: 'part-1',
                performedDate: new Date('2026-02-15'),
                part,
            });

            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.maintenanceRecord.update.mockResolvedValue({ ...record, status: 'APPROVED' });
            db.part.updateMany.mockResolvedValue({ count: 0 }); // version conflict!

            await expect(
                reviewMaintenanceRecord(db as any, 'mr-1', { status: 'APPROVED' }, buildAdminUser())
            ).rejects.toThrow(OptimisticLockError);
        });

        it('uses a PENDING status CAS to reject a concurrent second approval', async () => {
            const part = buildPart({ id: 'part-1', version: 1, runningHoursEnabled: false });
            const record = buildMaintenanceRecord({
                id: 'mr-1', status: MaintenanceStatus.PENDING, partId: 'part-1',
                performedDate: new Date('2026-02-15'), part,
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.maintenanceRecord.updateMany.mockResolvedValue({ count: 0 });

            await expect(reviewMaintenanceRecord(
                db as any, 'mr-1', { status: 'APPROVED' }, buildAdminUser()
            )).rejects.toThrow(OptimisticLockError);
            expect(db.part.updateMany).not.toHaveBeenCalled();
            expect(db.stockMovement.create).not.toHaveBeenCalled();
            expect(db.notification.create).not.toHaveBeenCalled();
        });

        it('fails closed when the authoritative part facility is inactive or deleted', async () => {
            const part = buildPart({ id: 'part-1', version: 1 });
            db.maintenanceRecord.findFirst.mockResolvedValue(buildMaintenanceRecord({
                id: 'mr-1', status: MaintenanceStatus.PENDING, partId: part.id, part,
            }));
            db.facility.findFirst.mockResolvedValue(null);
            await expect(reviewMaintenanceRecord(
                db as any, 'mr-1', { status: 'APPROVED' }, buildAdminUser()
            )).rejects.toThrow('Record not found');
            expect(db.maintenanceRecord.updateMany).not.toHaveBeenCalled();
            expect(db.stockMovement.create).not.toHaveBeenCalled();
        });

        it('should auto-deduct BOM inventory on APPROVED', async () => {
            const part = buildPart({
                id: 'part-1', version: 1, runningHoursEnabled: false,
            });
            const record = buildMaintenanceRecord({
                id: 'mr-1',
                status: MaintenanceStatus.PENDING,
                partId: 'part-1',
                performedDate: new Date('2026-02-15'),
                part,
            });

            const bomEntries = [
                {
                    id: 'bom-1',
                    partId: 'part-1',
                    inventoryItemId: 'inv-1',
                    quantity: 2,
                    inventoryItem: {
                        id: 'inv-1',
                        name: 'Oil Filter',
                        currentStock: 10,
                        minimumStock: 3,
                        version: 4,
                        companyId: 'company-1',
                        facilityId: 'facility-1',
                        deletedAt: null,
                    },
                },
            ];

            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.maintenanceRecord.update.mockResolvedValue({ ...record, status: 'APPROVED' });
            db.part.updateMany.mockResolvedValue({ count: 1 });
            (db as any).billOfMaterial.findMany.mockResolvedValue(bomEntries);
            db.inventoryItem.findFirst.mockResolvedValue(bomEntries[0].inventoryItem);
            db.inventoryItem.updateMany.mockResolvedValue({ count: 1 });
            (db as any).stockMovement.create.mockResolvedValue({ id: 'movement-1' });

            await reviewMaintenanceRecord(
                db as any, 'mr-1', { status: 'APPROVED' }, buildAdminUser()
            );

            // Should create an OUT stock movement
            expect((db as any).stockMovement.create).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    type: 'OUT',
                    quantity: 2,
                    previousStock: 10,
                    newStock: 8,
                    inventoryItemId: 'inv-1',
                    maintenanceRecordId: 'mr-1',
                    facilityId: 'facility-1',
                    performedById: 'admin-1',
                    performedByNameSnapshot: 'Admin User',
                }),
            });

            expect(db.inventoryItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({
                    id: 'inv-1', companyId: 'company-1', facilityId: 'facility-1',
                    version: { equals: 4, lt: 2_147_483_647 }, currentStock: { gte: 2 },
                }),
                data: { currentStock: { decrement: 2 }, version: { increment: 1 } },
            }));
        });

        it('rejects insufficient BOM stock instead of writing a negative balance', async () => {
            const part = buildPart({
                id: 'part-1', version: 1, runningHoursEnabled: false,
            });
            const record = buildMaintenanceRecord({
                id: 'mr-1',
                status: MaintenanceStatus.PENDING,
                partId: 'part-1',
                performedDate: new Date('2026-02-15'),
                part,
            });

            const bomEntries = [
                {
                    id: 'bom-1',
                    partId: 'part-1',
                    inventoryItemId: 'inv-1',
                    quantity: 5,
                    inventoryItem: {
                        id: 'inv-1',
                        name: 'Gasket',
                        currentStock: 2,
                        minimumStock: 1,
                        version: 1,
                        companyId: 'company-1',
                        facilityId: 'facility-1',
                        deletedAt: null,
                    },
                },
            ];

            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.maintenanceRecord.update.mockResolvedValue({ ...record, status: 'APPROVED' });
            db.part.updateMany.mockResolvedValue({ count: 1 });
            (db as any).billOfMaterial.findMany.mockResolvedValue(bomEntries);
            db.inventoryItem.findFirst.mockResolvedValue(bomEntries[0].inventoryItem);

            await expect(reviewMaintenanceRecord(
                db as any, 'mr-1', { status: 'APPROVED' }, buildAdminUser()
            )).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
            expect((db as any).stockMovement.create).not.toHaveBeenCalled();
            expect(db.notification.create).not.toHaveBeenCalled();
        });

        it('writes low-stock notifications inside the approval transaction', async () => {
            const part = buildPart({
                id: 'part-1', version: 1, runningHoursEnabled: false,
            });
            const record = buildMaintenanceRecord({
                id: 'mr-1',
                status: MaintenanceStatus.PENDING,
                partId: 'part-1',
                performedDate: new Date('2026-02-15'),
                part,
            });

            const bomEntries = [
                {
                    id: 'bom-1',
                    partId: 'part-1',
                    inventoryItemId: 'inv-1',
                    quantity: 3,
                    inventoryItem: {
                        id: 'inv-1',
                        name: 'Bearing',
                        currentStock: 5,
                        minimumStock: 4,
                        version: 1,
                        companyId: 'company-1',
                        facilityId: 'facility-1',
                        deletedAt: null,
                    },
                },
            ];

            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.maintenanceRecord.update.mockResolvedValue({ ...record, status: 'APPROVED' });
            db.part.updateMany.mockResolvedValue({ count: 1 });
            (db as any).billOfMaterial.findMany.mockResolvedValue(bomEntries);
            db.inventoryItem.findFirst.mockResolvedValue(bomEntries[0].inventoryItem);
            db.inventoryItem.updateMany.mockResolvedValue({ count: 1 });
            (db as any).stockMovement.create.mockResolvedValue({ id: 'movement-1' });
            db.user.findMany.mockResolvedValue([{ id: 'admin-1' }]);

            await reviewMaintenanceRecord(
                db as any, 'mr-1', { status: 'APPROVED' }, buildAdminUser()
            );

            expect(db.notification.createMany).toHaveBeenCalledWith({
                data: [expect.objectContaining({
                    type: 'LOW_STOCK', userId: 'admin-1', companyId: 'company-1',
                    metadata: expect.objectContaining({ facilityId: 'facility-1', maintenanceRecordId: 'mr-1' }),
                })],
            });
        });

        it('fails closed for a deleted BOM inventory item', async () => {
            const part = buildPart({
                id: 'part-1', version: 1, runningHoursEnabled: false,
            });
            const record = buildMaintenanceRecord({
                id: 'mr-1',
                status: MaintenanceStatus.PENDING,
                partId: 'part-1',
                performedDate: new Date('2026-02-15'),
                part,
            });

            const bomEntries = [
                {
                    id: 'bom-1',
                    partId: 'part-1',
                    inventoryItemId: 'inv-1',
                    quantity: 2,
                    inventoryItem: {
                        id: 'inv-1',
                        name: 'Deleted Item',
                        currentStock: 10,
                        minimumStock: 1,
                        version: 1,
                        companyId: 'company-1',
                        facilityId: 'facility-1',
                        deletedAt: new Date(), // soft-deleted
                    },
                },
            ];

            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.maintenanceRecord.update.mockResolvedValue({ ...record, status: 'APPROVED' });
            db.part.updateMany.mockResolvedValue({ count: 1 });
            (db as any).billOfMaterial.findMany.mockResolvedValue(bomEntries);

            await expect(reviewMaintenanceRecord(
                db as any, 'mr-1', { status: 'APPROVED' }, buildAdminUser()
            )).rejects.toThrow('Inventory mapping unavailable');

            expect((db as any).stockMovement.create).not.toHaveBeenCalled();
        });

        it.each([
            ['null mapping', null],
            ['cross-facility mapping', {
                id: 'inv-1', name: 'Foreign', currentStock: 10, minimumStock: 1, version: 1,
                companyId: 'company-1', facilityId: 'facility-2', deletedAt: null,
            }],
        ])('fails closed for %s in the maintenance BOM', async (_name, inventoryItem) => {
            const part = buildPart({ id: 'part-1', version: 1, runningHoursEnabled: false });
            const record = buildMaintenanceRecord({
                id: 'mr-1', status: MaintenanceStatus.PENDING, partId: 'part-1',
                performedDate: new Date('2026-02-15'), part,
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.part.updateMany.mockResolvedValue({ count: 1 });
            (db as any).billOfMaterial.findMany.mockResolvedValue([{
                id: 'bom-1', partId: 'part-1', inventoryItemId: 'inv-1', quantity: 1, inventoryItem,
            }]);
            await expect(reviewMaintenanceRecord(
                db as any, 'mr-1', { status: 'APPROVED' }, buildAdminUser()
            )).rejects.toThrow('Inventory mapping unavailable');
            expect(db.inventoryItem.updateMany).not.toHaveBeenCalled();
        });

        it('rejects an invalid persisted BOM quantity before stock or movement writes', async () => {
            const part = buildPart({ id: 'part-1', version: 1, runningHoursEnabled: false });
            const record = buildMaintenanceRecord({
                id: 'mr-1', status: MaintenanceStatus.PENDING, partId: 'part-1',
                performedDate: new Date('2026-02-15'), part,
            });
            const item = {
                id: 'inv-1', name: 'Filter', currentStock: 10, minimumStock: 1, version: 1,
                companyId: 'company-1', facilityId: 'facility-1', deletedAt: null,
            };
            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.part.updateMany.mockResolvedValue({ count: 1 });
            (db as any).billOfMaterial.findMany.mockResolvedValue([{
                id: 'bom-1', partId: 'part-1', inventoryItemId: item.id, quantity: 0, inventoryItem: item,
            }]);
            await expect(reviewMaintenanceRecord(
                db as any, 'mr-1', { status: 'APPROVED' }, buildAdminUser()
            )).rejects.toMatchObject({ code: 'INVALID_INVENTORY_COMMAND' });
            expect(db.inventoryItem.updateMany).not.toHaveBeenCalled();
            expect(db.stockMovement.create).not.toHaveBeenCalled();
        });

        it('should reject a PENDING record and recalculate nextMaintenanceDate', async () => {
            const part = buildPart({
                id: 'part-1',
                version: 2,
                maintenanceIntervalDays: 30,
                lastMaintenanceDate: new Date('2026-01-01'),
                runningHoursEnabled: false,
            });
            const record = buildMaintenanceRecord({
                id: 'mr-1',
                status: MaintenanceStatus.PENDING,
                partId: 'part-1',
                performedDate: new Date('2026-02-15'),
                part,
            });

            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.maintenanceRecord.update.mockResolvedValue({ ...record, status: 'REJECTED' });
            db.part.updateMany.mockResolvedValue({ count: 1 });

            await reviewMaintenanceRecord(
                db as any, 'mr-1', { status: 'REJECTED', reviewComment: 'Incomplete work' }, buildAdminUser()
            );

            // Should recalculate nextMaintenanceDate from lastMaintenanceDate
            const expectedNextDate = new Date('2026-01-01');
            expectedNextDate.setDate(expectedNextDate.getDate() + 30); // 2026-01-31

            expect(db.part.updateMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'part-1', companyId: 'company-1', deletedAt: null, version: 2 },
                    data: expect.objectContaining({
                        nextMaintenanceDate: expectedNextDate,
                        version: { increment: 1 },
                    }),
                })
            );
        });

        it('should allow an approver with canApprove rank to review', async () => {
            const part = buildPart({
                id: 'part-1', version: 1, runningHoursEnabled: false,
            });
            const record = buildMaintenanceRecord({
                id: 'mr-1',
                status: MaintenanceStatus.PENDING,
                partId: 'part-1',
                performedDate: new Date('2026-02-15'),
                part,
            });

            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.maintenanceRecord.update.mockResolvedValue({ ...record, status: 'APPROVED' });
            db.part.updateMany.mockResolvedValue({ count: 1 });
            (db as any).billOfMaterial.findMany.mockResolvedValue([]);

            await expect(
                reviewMaintenanceRecord(db as any, 'mr-1', { status: 'APPROVED' }, buildApproverUser())
            ).resolves.not.toThrow();
        });

        it('should update running hours fields when part has runningHoursEnabled', async () => {
            const part = buildPart({
                id: 'part-1',
                version: 1,
                runningHoursEnabled: true,
                maintenanceIntervalHours: 500,
                currentRunningHours: 1000,
                lastMaintenanceHours: 800,
            });
            const record = buildMaintenanceRecord({
                id: 'mr-1',
                status: MaintenanceStatus.PENDING,
                partId: 'part-1',
                performedDate: new Date('2026-02-15'),
                runningHoursReading: 1200,
                part,
            });

            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            // The update mock returns the record with runningHoursReading
            db.maintenanceRecord.update.mockResolvedValue({
                ...record,
                status: 'APPROVED',
                runningHoursReading: 1200,
            });
            db.part.updateMany.mockResolvedValue({ count: 1 });
            (db as any).billOfMaterial.findMany.mockResolvedValue([]);

            await reviewMaintenanceRecord(
                db as any, 'mr-1', { status: 'APPROVED' }, buildAdminUser()
            );

            const partUpdateCall = db.part.updateMany.mock.calls[0][0];
            expect(partUpdateCall.data.currentRunningHours).toBe(1200);
            expect(partUpdateCall.data.lastMaintenanceHours).toBe(1200);
            expect(partUpdateCall.data.nextMaintenanceHours).toBe(1700); // 1200 + 500
        });

        it('propagates notification failure so the approval transaction rolls back', async () => {
            const part = buildPart({
                id: 'part-1', version: 1, runningHoursEnabled: false,
            });
            const record = buildMaintenanceRecord({
                id: 'mr-1',
                status: MaintenanceStatus.PENDING,
                partId: 'part-1',
                performedDate: new Date('2026-02-15'),
                part,
            });

            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.maintenanceRecord.update.mockResolvedValue({ ...record, status: 'APPROVED' });
            db.part.updateMany.mockResolvedValue({ count: 1 });
            (db as any).billOfMaterial.findMany.mockResolvedValue([]);

            const failure = new Error('Notification service down');
            db.notification.create.mockRejectedValue(failure);

            await expect(reviewMaintenanceRecord(
                db as any, 'mr-1', { status: 'APPROVED' }, buildAdminUser()
            )).rejects.toBe(failure);
            expect(db.activityLog.create).not.toHaveBeenCalled();
        });

        it('propagates activity audit failure after stock work for full transaction rollback', async () => {
            const part = buildPart({ id: 'part-1', version: 1, runningHoursEnabled: false });
            const record = buildMaintenanceRecord({
                id: 'mr-1', status: MaintenanceStatus.PENDING, partId: 'part-1',
                performedDate: new Date('2026-02-15'), part,
            });
            const item = {
                id: 'inv-1', name: 'Filter', currentStock: 4, minimumStock: 1, version: 1,
                companyId: 'company-1', facilityId: 'facility-1', deletedAt: null,
            };
            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.part.updateMany.mockResolvedValue({ count: 1 });
            (db as any).billOfMaterial.findMany.mockResolvedValue([{
                id: 'bom-1', partId: 'part-1', inventoryItemId: item.id, quantity: 1, inventoryItem: item,
            }]);
            db.inventoryItem.findFirst.mockResolvedValue(item);
            db.inventoryItem.updateMany.mockResolvedValue({ count: 1 });
            db.stockMovement.create.mockResolvedValue({ id: 'movement-1' });
            const failure = new Error('audit unavailable');
            db.activityLog.create.mockRejectedValue(failure);

            await expect(reviewMaintenanceRecord(
                db as any, 'mr-1', { status: 'APPROVED' }, buildAdminUser()
            )).rejects.toBe(failure);
            expect(db.stockMovement.create).toHaveBeenCalledOnce();
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // deleteMaintenanceRecord
    // ═══════════════════════════════════════════════════════════════════════

    describe('deleteMaintenanceRecord', () => {
        it('should delete a PENDING record owned by the user', async () => {
            const record = buildMaintenanceRecord({
                id: 'mr-1',
                performedById: 'personnel-1',
                status: MaintenanceStatus.PENDING,
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);

            await deleteMaintenanceRecord(db as any, 'mr-1', buildPersonnelUser());

            expect(db.maintenanceRecord.delete).toHaveBeenCalledWith({ where: { id: 'mr-1' } });
        });

        it('should throw when record does not exist', async () => {
            db.maintenanceRecord.findFirst.mockResolvedValue(null);

            await expect(
                deleteMaintenanceRecord(db as any, 'mr-999', buildAdminUser())
            ).rejects.toThrow('Record not found');
        });

        it('should throw when non-admin tries to delete someone elses record', async () => {
            const record = buildMaintenanceRecord({
                performedById: 'other-user',
                status: MaintenanceStatus.PENDING,
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);

            await expect(
                deleteMaintenanceRecord(db as any, 'mr-1', buildPersonnelUser())
            ).rejects.toThrow('Cannot delete this record');
        });

        it('should throw when non-admin tries to delete an APPROVED record', async () => {
            const record = buildMaintenanceRecord({
                performedById: 'personnel-1',
                status: MaintenanceStatus.APPROVED,
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);

            await expect(
                deleteMaintenanceRecord(db as any, 'mr-1', buildPersonnelUser())
            ).rejects.toThrow('Cannot delete approved record');
        });

        it('should allow ADMIN to delete an APPROVED record', async () => {
            const record = buildMaintenanceRecord({
                performedById: 'other-user',
                status: MaintenanceStatus.APPROVED,
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);

            await expect(
                deleteMaintenanceRecord(db as any, 'mr-1', buildAdminUser())
            ).resolves.not.toThrow();
            expect(db.maintenanceRecord.delete).toHaveBeenCalled();
        });

        it('should allow ADMIN to delete a REJECTED record', async () => {
            const record = buildMaintenanceRecord({
                performedById: 'other-user',
                status: MaintenanceStatus.REJECTED,
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);

            await expect(
                deleteMaintenanceRecord(db as any, 'mr-1', buildAdminUser())
            ).resolves.not.toThrow();
        });

        it('should allow owner to delete a REJECTED record', async () => {
            const record = buildMaintenanceRecord({
                performedById: 'personnel-1',
                status: MaintenanceStatus.REJECTED,
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);

            await expect(
                deleteMaintenanceRecord(db as any, 'mr-1', buildPersonnelUser())
            ).resolves.not.toThrow();
        });
    });
});
