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

vi.mock('./mobileDeliveryNotifier', () => ({ notifyMobileRecordChanged: vi.fn() }));

// Import after mocks
import {
    createMaintenanceRecord,
    updateMaintenanceRecord,
    reviewMaintenanceRecord,
    reviewMaintenanceRecordInTransaction,
    notifyMobileMaintenanceReviewed,
    deleteMaintenanceRecord,
    calculateNextMaintenanceDate,
} from './maintenanceService';
import { BusinessRuleError, OptimisticLockError } from './workOrderService';
import { notifyMobileRecordChanged } from './mobileDeliveryNotifier';

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Build a mock db (TenantPrismaClient) using createMockPrisma.
 * We add extra models that maintenanceService uses and that aren't in the
 * default MODELS list (billOfMaterial, stockMovement, photo).
 */
function createMockDb() {
    // `workOrderAudit` is not in the shared mock's model list; add it with its type.
    const db = Object.assign(createMockPrisma(), {
        workOrderAudit: { create: vi.fn().mockResolvedValue({}) },
        runningHoursLog: { create: vi.fn().mockResolvedValue({ id: 'log-1' }) },
    });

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

describe('maintenance recurrence calendar contract', () => {
    it('adds elapsed UTC days without drifting across a DST boundary', () => {
        expect(calculateNextMaintenanceDate(
            new Date('2026-03-08T06:30:00.000Z'),
            1,
        ).toISOString()).toBe('2026-03-09T06:30:00.000Z');
    });

    it('defines month-end recurrence as exact configured days', () => {
        expect(calculateNextMaintenanceDate(
            new Date('2026-01-31T12:00:00.000Z'),
            30,
        ).toISOString()).toBe('2026-03-02T12:00:00.000Z');
    });
});

describe('maintenanceService', () => {
    let db: ReturnType<typeof createMockDb>;

    beforeEach(() => {
        vi.clearAllMocks();
        resetFactoryCounters();
        db = createMockDb();
        db.facility.findFirst.mockResolvedValue({ id: 'facility-1', name: 'Main Facility' });
        db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
        db.user.findFirst.mockImplementation(({ where }: any) => {
            const isTechnician = where.id === 'approver-1' || where.id === 'personnel-1';
            return Promise.resolve({
                id: where.id,
                name: where.id === 'approver-1' ? 'Chief Engineer' : 'Admin User',
                role: isTechnician ? UserRole.TECHNICIAN : UserRole.ADMIN,
                rank: where.id === 'approver-1' ? { canApprove: true } : isTechnician ? { canApprove: false } : null,
            });
        });
        db.maintenanceRecord.updateMany.mockResolvedValue({ count: 1 });
        // An approval re-reads its part under lock: serve the part of the record under review.
        db.part.findFirst.mockImplementation(async () => (await db.maintenanceRecord.findFirst.mock.results.at(-1)?.value)?.part ?? null);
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

        it('rechecks a technician assignment inside the create transaction', async () => {
            db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
            db.facilityAssignment.findFirst.mockResolvedValue(null);
            db.part.findFirst.mockResolvedValue(buildPart({ id: 'part-1' }));

            await expect(
                createMaintenanceRecord(db as any, validInput, buildPersonnelUser()),
            ).rejects.toThrow('No access to this facility');
            expect(db.maintenanceRecord.create).not.toHaveBeenCalled();
        });

        it('should not check part assignment for ADMIN', async () => {
            db.part.findFirst.mockResolvedValue(buildPart({ id: 'part-1' }));
            db.maintenanceRecord.create.mockResolvedValue(buildMaintenanceRecord());

            await createMaintenanceRecord(db as any, validInput, buildAdminUser());

            expect((db as any).partAssignment.findFirst).not.toHaveBeenCalled();
        });

        it('should pass optional fields (notes, maintenanceTypeId, runningHoursReading)', async () => {
            db.part.findFirst.mockResolvedValue(buildPart({ id: 'part-1' }));
            db.maintenanceType.findFirst.mockResolvedValue({ id: 'mt-oil' });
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

        it('rejects a maintenance type owned by another tenant', async () => {
            db.part.findFirst.mockResolvedValue(buildPart({ id: 'part-1' }));
            db.maintenanceType.findFirst.mockResolvedValue(null);

            await expect(createMaintenanceRecord(db as any, { ...validInput, maintenanceTypeId: 'foreign-type' }, buildAdminUser()))
                .rejects.toThrow('Maintenance type not found');
            expect(db.maintenanceType.findFirst).toHaveBeenCalledWith({
                where: { id: 'foreign-type', companyId: 'company-1' },
                select: { id: true },
            });
            expect(db.maintenanceRecord.create).not.toHaveBeenCalled();
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // updateMaintenanceRecord
    // ═══════════════════════════════════════════════════════════════════════

    describe('updateMaintenanceRecord', () => {
        it('rejects a cross-tenant maintenance type before updating', async () => {
            const record = buildMaintenanceRecord({
                id: 'mr-1', performedById: 'admin-1', status: MaintenanceStatus.PENDING, createdAt: new Date(),
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.maintenanceType.findFirst.mockResolvedValue(null);

            await expect(updateMaintenanceRecord(db as any, 'mr-1', { maintenanceTypeId: 'foreign-type' }, buildAdminUser()))
                .rejects.toThrow('Maintenance type not found');
            expect(db.maintenanceRecord.update).not.toHaveBeenCalled();
        });

        it('fails closed when the actor no longer has access to the record facility', async () => {
            const record = buildMaintenanceRecord({
                id: 'mr-1',
                performedById: 'personnel-1',
                status: MaintenanceStatus.PENDING,
                createdAt: new Date(),
            });
            db.facilityAssignment.findMany.mockResolvedValue([]);
            db.maintenanceRecord.findFirst.mockImplementation(({ where }: any) =>
                Promise.resolve(where?.part ? null : record));

            await expect(
                updateMaintenanceRecord(
                    db as any,
                    'mr-1',
                    { workDescription: 'stale facility edit' },
                    buildPersonnelUser(),
                ),
            ).rejects.toThrow('Record not found');
        });

        it('rechecks a technician assignment inside the update transaction', async () => {
            const record = buildMaintenanceRecord({
                id: 'mr-1',
                performedById: 'personnel-1',
                status: MaintenanceStatus.PENDING,
                createdAt: new Date(),
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.facilityAssignment.findFirst.mockResolvedValue(null);

            await expect(
                updateMaintenanceRecord(db as any, 'mr-1', { workDescription: 'stale edit' }, buildPersonnelUser()),
            ).rejects.toThrow('No access to this facility');
            expect(db.maintenanceRecord.update).not.toHaveBeenCalled();
        });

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
        it('uses the work-order RBAC policy inside the caller transaction for a manager whose rank can approve', async () => {
            const part = buildPart({ id: 'part-1', version: 1, runningHoursEnabled: false });
            const record = buildMaintenanceRecord({
                id: 'mr-mobile-manager',
                status: MaintenanceStatus.PENDING,
                partId: part.id,
                part,
                workOrder: { id: 'wo-mobile-manager' },
            });
            db.maintenanceRecord.findFirst
                .mockResolvedValueOnce(record)
                .mockResolvedValueOnce({ ...record, status: MaintenanceStatus.APPROVED, approvedAt: new Date() });
            db.user.findFirst.mockResolvedValue({
                id: 'manager-1', name: 'Manager', role: UserRole.MANAGER, rank: { canApprove: true },
            });
            db.part.updateMany.mockResolvedValue({ count: 1 });
            db.$queryRaw.mockImplementation((strings: TemplateStringsArray) => (
                strings.join('').includes('FROM "work_orders"')
                    ? Promise.resolve([{
                        id: 'wo-mobile-manager', version: 7, assignedToId: 'crew-1',
                        status: 'COMPLETED', maintenanceRecordId: record.id,
                    }])
                    : Promise.resolve([])
            ));

            await expect(reviewMaintenanceRecordInTransaction(
                db as unknown as Parameters<typeof reviewMaintenanceRecordInTransaction>[0],
                record.id,
                { status: 'APPROVED' },
                buildAdminUser({ id: 'manager-1', role: UserRole.MANAGER, rank: { canApprove: true } }),
                {
                    authorizationPolicy: 'WORK_ORDER_RBAC',
                    workOrderPrecondition: {
                        workOrderId: 'wo-mobile-manager', expectedVersion: 7,
                        expectedAssignedToId: 'crew-1', expectedStatus: 'COMPLETED',
                    },
                },
            )).resolves.toMatchObject({ status: MaintenanceStatus.APPROVED });
            expect(db.$transaction).not.toHaveBeenCalled();
            // Web and mobile share this order; the mobile caller takes user, facility, assignment first.
            const lockedTables = db.$queryRaw.mock.calls.map((call) => (
                (call[0] as TemplateStringsArray).join('?').match(/FROM "(\w+)"/)?.[1]
            ));
            expect(lockedTables).toEqual(['users', 'facilities', 'facility_assignments', 'work_orders', 'parts']);
        });

        describe('work order audit (DB-01)', () => {
            function reviewFixture(workOrder: { id: string } | null) {
                const part = buildPart({ id: 'part-1', version: 1, runningHoursEnabled: false });
                const record = buildMaintenanceRecord({
                    id: 'mr-audit', status: MaintenanceStatus.PENDING, partId: part.id, part, workOrder,
                });
                db.maintenanceRecord.findFirst
                    .mockResolvedValueOnce(record)
                    .mockResolvedValueOnce({ ...record, status: MaintenanceStatus.APPROVED });
                db.user.findFirst.mockResolvedValue({ id: 'admin-1', name: 'Admin User', role: UserRole.ADMIN, rank: null });
                db.part.updateMany.mockResolvedValue({ count: 1 });
                return record;
            }
            const run = (record: { id: string }, status: 'APPROVED' | 'REJECTED') => reviewMaintenanceRecordInTransaction(
                db as unknown as Parameters<typeof reviewMaintenanceRecordInTransaction>[0],
                record.id,
                { status, reviewComment: 'ok' },
                buildAdminUser(),
                { authorizationPolicy: 'MAINTENANCE_RANK' },
            );

            it.each(['APPROVED', 'REJECTED'] as const)('writes one APPROVAL row for the linked work order on %s', async (status) => {
                const record = reviewFixture({ id: 'wo-1' });
                await run(record, status);
                expect(db.workOrderAudit.create).toHaveBeenCalledTimes(1);
                expect(db.workOrderAudit.create.mock.calls[0][0].data).toEqual(expect.objectContaining({
                    workOrderId: 'wo-1',
                    companyId: 'company-1',
                    action: 'APPROVAL',
                    oldValue: 'PENDING',
                    newValue: status,
                    reason: 'ok',
                    changedById: 'admin-1',
                    changedByNameSnapshot: 'Admin User',
                    metadata: { maintenanceRecordId: 'mr-audit' },
                }));
            });

            it('writes nothing for a record with no work order, or when the review claim loses', async () => {
                const unlinked = reviewFixture(null);
                await run(unlinked, 'APPROVED');
                expect(db.workOrderAudit.create).not.toHaveBeenCalled();

                const linked = reviewFixture({ id: 'wo-1' });
                db.maintenanceRecord.updateMany.mockResolvedValue({ count: 0 });
                await expect(run(linked, 'APPROVED')).rejects.toThrow(OptimisticLockError);
                expect(db.workOrderAudit.create).not.toHaveBeenCalled();
            });
        });

        it('denies a manager whose rank cannot approve under the work-order RBAC policy, like web', async () => {
            const part = buildPart({ id: 'part-1', version: 1, runningHoursEnabled: false });
            const record = buildMaintenanceRecord({
                id: 'mr-mobile-manager-norank', status: MaintenanceStatus.PENDING,
                partId: part.id, part, workOrder: { id: 'wo-mobile-manager' },
            });
            db.maintenanceRecord.findFirst.mockResolvedValueOnce(record);
            db.user.findFirst.mockResolvedValue({
                id: 'manager-1', name: 'Manager', role: UserRole.MANAGER, rank: { canApprove: false },
            });

            await expect(reviewMaintenanceRecordInTransaction(
                db as unknown as Parameters<typeof reviewMaintenanceRecordInTransaction>[0],
                record.id,
                { status: 'APPROVED' },
                buildAdminUser({ id: 'manager-1', role: UserRole.MANAGER, rank: { canApprove: false } }),
                { authorizationPolicy: 'WORK_ORDER_RBAC' },
            )).rejects.toThrow('No approval rights');
            expect(db.part.updateMany).not.toHaveBeenCalled();
        });

        it('denies a rank approver technician under the work-order RBAC policy', async () => {
            await expect(reviewMaintenanceRecordInTransaction(
                db as unknown as Parameters<typeof reviewMaintenanceRecordInTransaction>[0],
                'mr-mobile-technician',
                { status: 'APPROVED' },
                buildApproverUser(),
                { authorizationPolicy: 'WORK_ORDER_RBAC' },
            )).rejects.toThrow('No approval rights');
            expect(db.maintenanceRecord.findFirst).not.toHaveBeenCalled();
            expect(db.$transaction).not.toHaveBeenCalled();
        });

        it.each([
            ['concurrent version update', { version: 8, assignedToId: 'crew-1', status: 'COMPLETED' }],
            ['concurrent reassignment', { version: 7, assignedToId: 'crew-2', status: 'COMPLETED' }],
            ['concurrent cancellation', { version: 7, assignedToId: 'crew-1', status: 'CANCELLED' }],
        ])('rejects a %s inside the review transaction', async (_scenario, lockedWorkOrder) => {
            const part = buildPart({ id: 'part-1', version: 1, runningHoursEnabled: false });
            const record = buildMaintenanceRecord({
                id: 'mr-atomic',
                status: MaintenanceStatus.PENDING,
                partId: part.id,
                part,
                workOrder: { id: 'wo-1' },
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.$queryRaw.mockImplementation((strings: TemplateStringsArray) => (
                strings.join('').includes('FROM "work_orders"')
                    ? Promise.resolve([{ id: 'wo-1', maintenanceRecordId: record.id, ...lockedWorkOrder }])
                    : Promise.resolve([])
            ));

            await expect(reviewMaintenanceRecord(
                db as unknown as Parameters<typeof reviewMaintenanceRecord>[0],
                record.id,
                { status: 'APPROVED' },
                buildAdminUser(),
                {
                    workOrderId: 'wo-1',
                    expectedVersion: 7,
                    expectedAssignedToId: 'crew-1',
                    expectedStatus: 'COMPLETED',
                },
            )).rejects.toThrow(OptimisticLockError);
            expect(db.maintenanceRecord.updateMany).not.toHaveBeenCalled();
            expect(db.part.updateMany).not.toHaveBeenCalled();
        });

        it('holds the scoped work-order precondition through the successful review transaction', async () => {
            const part = buildPart({ id: 'part-1', version: 1, runningHoursEnabled: false });
            const record = buildMaintenanceRecord({
                id: 'mr-atomic-success',
                status: MaintenanceStatus.PENDING,
                partId: part.id,
                part,
                workOrder: { id: 'wo-1' },
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.part.updateMany.mockResolvedValue({ count: 1 });
            db.$queryRaw.mockImplementation((strings: TemplateStringsArray) => (
                strings.join('').includes('FROM "work_orders"')
                    ? Promise.resolve([{
                        id: 'wo-1',
                        version: 7,
                        assignedToId: 'crew-1',
                        status: 'COMPLETED',
                        maintenanceRecordId: record.id,
                    }])
                    : Promise.resolve([])
            ));

            await expect(reviewMaintenanceRecord(
                db as unknown as Parameters<typeof reviewMaintenanceRecord>[0],
                record.id,
                { status: 'APPROVED' },
                buildAdminUser(),
                {
                    workOrderId: 'wo-1',
                    expectedVersion: 7,
                    expectedAssignedToId: 'crew-1',
                    expectedStatus: 'COMPLETED',
                },
            )).resolves.toBeDefined();
            expect(db.maintenanceRecord.updateMany).toHaveBeenCalledTimes(1);
            expect(notifyMobileRecordChanged).toHaveBeenCalledTimes(1);
        });

        it('does not nudge mobile when the review transaction fails', async () => {
            vi.mocked(notifyMobileRecordChanged).mockClear();
            db.maintenanceRecord.findFirst.mockResolvedValue(null);
            await expect(reviewMaintenanceRecord(
                db as unknown as Parameters<typeof reviewMaintenanceRecord>[0],
                'missing',
                { status: 'APPROVED' },
                buildAdminUser(),
            )).rejects.toThrow('Record not found');
            expect(notifyMobileRecordChanged).not.toHaveBeenCalled();
        });

        it('addresses the performer, excluding the reviewer, within the record facility', () => {
            vi.mocked(notifyMobileRecordChanged).mockClear();
            notifyMobileMaintenanceReviewed(
                { performedById: 'tech-1', part: { system: { facilityId: 'facility-1' } } },
                { id: 'manager-1', companyId: 'company-1' },
            );
            expect(notifyMobileRecordChanged).toHaveBeenCalledWith({
                companyId: 'company-1',
                facilityId: 'facility-1',
                userIds: ['tech-1'],
                actorId: 'manager-1',
            });
        });

        it('allows SUPER_ADMIN to approve a pending record', async () => {
            const part = buildPart({ id: 'part-1', version: 1, runningHoursEnabled: false });
            const record = buildMaintenanceRecord({
                id: 'mr-super-admin',
                status: MaintenanceStatus.PENDING,
                partId: 'part-1',
                performedDate: new Date('2026-02-15'),
                part,
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.maintenanceRecord.updateMany.mockResolvedValue({ count: 1 });
            db.part.updateMany.mockResolvedValue({ count: 1 });
            db.user.findFirst.mockImplementationOnce(() => Promise.resolve({
                id: 'admin-1',
                name: 'Admin User',
                role: UserRole.SUPER_ADMIN,
                rank: null,
            }));

            await expect(
                reviewMaintenanceRecord(
                    db as any,
                    record.id,
                    { status: 'APPROVED' },
                    buildAdminUser({ role: UserRole.SUPER_ADMIN }),
                ),
            ).resolves.toBeDefined();
        });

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
                    metadata: expect.objectContaining({
                        i18nKey: 'notifications.events.maintenanceApproved',
                        i18nParams: { part: part.name, reviewer: expect.any(String) },
                    }),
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

        it('approves maintenance without mutating stock even when a BOM suggestion exists', async () => {
            const part = buildPart({ id: 'part-1', version: 1, runningHoursEnabled: false });
            const record = buildMaintenanceRecord({
                id: 'mr-1', status: MaintenanceStatus.PENDING, partId: 'part-1',
                performedDate: new Date('2026-02-15'), part,
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.part.updateMany.mockResolvedValue({ count: 1 });
            (db as any).billOfMaterial.findMany.mockResolvedValue([{
                id: 'bom-1', partId: 'part-1', inventoryItemId: 'inv-1', quantity: 2,
                inventoryItem: { id: 'inv-1', currentStock: 10, facilityId: 'facility-1' },
            }]);

            await expect(reviewMaintenanceRecord(
                db as any, 'mr-1', { status: 'APPROVED' }, buildAdminUser(),
            )).resolves.toBeDefined();

            // BOM rows may be displayed as suggestions elsewhere, but approval is
            // never allowed to create a stock movement or change the balance.
            expect((db as any).billOfMaterial.findMany).not.toHaveBeenCalled();
            expect(db.inventoryItem.updateMany).not.toHaveBeenCalled();
            expect((db as any).stockMovement.create).not.toHaveBeenCalled();
            expect(db.notification.createMany).not.toHaveBeenCalled();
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
            expect(partUpdateCall.data.currentRunningHours).toBeUndefined();
            expect(partUpdateCall.data.lastMaintenanceHours).toBe(1200);
            expect(partUpdateCall.data.nextMaintenanceHours).toBe(1700); // 1200 + 500
        });

        describe('running-hours counter on approval never goes down (review point C)', () => {
            async function approveWithReading(currentRunningHours: number, reading: number, counterRaised: boolean) {
                const part = buildPart({ id: 'part-1', version: 1, runningHoursEnabled: true, maintenanceIntervalHours: 500, currentRunningHours });
                const record = buildMaintenanceRecord({
                    id: 'mr-1', status: MaintenanceStatus.PENDING, partId: 'part-1', performedById: 'personnel-1',
                    performedByNameSnapshot: 'Tech One', performedDate: new Date('2026-02-15'), runningHoursReading: reading, part,
                });
                db.maintenanceRecord.findFirst.mockResolvedValue(record);
                db.maintenanceRecord.update.mockResolvedValue({ ...record, status: 'APPROVED' });
                db.part.updateMany
                    .mockResolvedValueOnce({ count: 1 })
                    .mockResolvedValueOnce({ count: counterRaised ? 1 : 0 });

                await reviewMaintenanceRecord(db as unknown as Parameters<typeof reviewMaintenanceRecord>[0], 'mr-1', { status: 'APPROVED' }, buildAdminUser());

                const [schedule, counter] = db.part.updateMany.mock.calls.map((call) => call[0]);
                expect(schedule.data).toMatchObject({ lastMaintenanceHours: reading, nextMaintenanceHours: reading + 500 });
                expect(schedule.data).not.toHaveProperty('currentRunningHours');
                expect(counter).toEqual({
                    where: { id: 'part-1', companyId: 'company-1', currentRunningHours: { lt: reading } },
                    data: { currentRunningHours: reading },
                });
            }

            it('keeps a higher stored counter when the record reading is lower', async () => {
                await approveWithReading(1500, 1200, false);
                expect(db.runningHoursLog.create).not.toHaveBeenCalled();
            });

            it('leaves an equal counter alone without a reading row', async () => {
                await approveWithReading(1200, 1200, false);
                expect(db.runningHoursLog.create).not.toHaveBeenCalled();
            });

            it('raises a lower stored counter and logs it as a reading by the performer', async () => {
                await approveWithReading(1000, 1200, true);
                expect(db.runningHoursLog.create).toHaveBeenCalledWith({
                    data: {
                        reading: 1200, notes: null, partId: 'part-1', recordedById: 'personnel-1',
                        recordedByNameSnapshot: 'Tech One', companyId: 'company-1',
                    },
                });
            });
        });

        describe('approvals are ordered by the record date', () => {
            type PartState = {
                lastMaintenanceDate: Date | null; nextMaintenanceDate: Date | null;
                lastMaintenanceHours: number | null; nextMaintenanceHours: number | null; currentRunningHours: number;
            };
            /** Approve one record against the part as it stands, then apply what the service wrote. */
            async function approve(part: PartState, performedDate: string, reading: number | null, hours: boolean) {
                vi.clearAllMocks();
                db.maintenanceRecord.updateMany.mockResolvedValue({ count: 1 });
                db.facility.findFirst.mockResolvedValue({ id: 'facility-1', name: 'Main Facility' });
                const stored = buildPart({
                    id: 'part-1', version: 1, maintenanceIntervalDays: 30, runningHoursEnabled: hours,
                    maintenanceIntervalHours: hours ? 500 : null, ...part,
                });
                db.maintenanceRecord.findFirst.mockResolvedValue(buildMaintenanceRecord({
                    id: 'mr-x', status: MaintenanceStatus.PENDING, partId: 'part-1', performedDate: new Date(performedDate),
                    runningHoursReading: reading, part: stored,
                }));
                // The counter raise only matches when the reading is above the stored counter, like the real CAS.
                db.part.updateMany.mockImplementation(async (args: { where: { currentRunningHours?: { lt: number } }; data: object }) => ({
                    count: 'currentRunningHours' in args.data ? Number(args.where.currentRunningHours!.lt > part.currentRunningHours) : 1,
                }));
                await reviewMaintenanceRecord(db as unknown as Parameters<typeof reviewMaintenanceRecord>[0], 'mr-x', { status: 'APPROVED' }, buildAdminUser());

                // The record itself is always approved and kept.
                expect(db.maintenanceRecord.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({ status: 'APPROVED' }),
                }));
                const calls = db.part.updateMany.mock.calls.map((call) => call[0]);
                const schedule = calls.find((call) => 'lastMaintenanceDate' in call.data);
                const counter = calls.find((call) => 'currentRunningHours' in call.data);
                const next: PartState = { ...part };
                if (schedule) Object.assign(next, {
                    lastMaintenanceDate: schedule.data.lastMaintenanceDate,
                    nextMaintenanceDate: schedule.data.nextMaintenanceDate,
                    ...(schedule.data.lastMaintenanceHours !== undefined ? {
                        lastMaintenanceHours: schedule.data.lastMaintenanceHours,
                        nextMaintenanceHours: schedule.data.nextMaintenanceHours,
                    } : {}),
                });
                if (counter && counter.where.currentRunningHours.lt > next.currentRunningHours) next.currentRunningHours = counter.data.currentRunningHours;
                return { next, scheduleMoved: Boolean(schedule), counterTried: Boolean(counter) };
            }
            const fresh = (): PartState => ({
                lastMaintenanceDate: new Date('2026-01-01'), nextMaintenanceDate: new Date('2026-01-31'),
                lastMaintenanceHours: 1000, nextMaintenanceHours: 1500, currentRunningHours: 1000,
            });

            it('newer then older (dates only): the older approval leaves the schedule on the newer record', async () => {
                const first = await approve(fresh(), '2026-03-01', null, false);
                expect(first.scheduleMoved).toBe(true);
                const second = await approve(first.next, '2026-02-01', null, false);
                expect(second.scheduleMoved).toBe(false);
                expect(second.next.lastMaintenanceDate).toEqual(new Date('2026-03-01'));
                expect(second.next.nextMaintenanceDate).toEqual(new Date('2026-03-31'));
            });

            it('older then newer (dates only): each approval moves the schedule forward', async () => {
                const first = await approve(fresh(), '2026-02-01', null, false);
                const second = await approve(first.next, '2026-03-01', null, false);
                expect([first.scheduleMoved, second.scheduleMoved]).toEqual([true, true]);
                expect(second.next.lastMaintenanceDate).toEqual(new Date('2026-03-01'));
            });

            it('newer then older (counters): hours schedule stays on the newer reading, the counter never goes down', async () => {
                const first = await approve(fresh(), '2026-03-01', 1400, true);
                expect(first.next).toMatchObject({ lastMaintenanceHours: 1400, nextMaintenanceHours: 1900, currentRunningHours: 1400 });
                const second = await approve(first.next, '2026-02-01', 1200, true);
                expect(second.scheduleMoved).toBe(false);
                expect(second.next).toMatchObject({
                    lastMaintenanceDate: new Date('2026-03-01'), lastMaintenanceHours: 1400, nextMaintenanceHours: 1900, currentRunningHours: 1400,
                });
                // Second-wave rule intact: the raise is still attempted and only a higher reading would win.
                expect(second.counterTried).toBe(true);
                expect(db.runningHoursLog.create).not.toHaveBeenCalled();
            });

            it('older then newer (counters): both move the hours schedule forward', async () => {
                const first = await approve(fresh(), '2026-02-01', 1200, true);
                const second = await approve(first.next, '2026-03-01', 1400, true);
                expect([first.scheduleMoved, second.scheduleMoved]).toEqual([true, true]);
                expect(second.next).toMatchObject({ lastMaintenanceHours: 1400, nextMaintenanceHours: 1900, currentRunningHours: 1400 });
            });

            it('older date with a higher reading: nothing in the schedule moves', async () => {
                const result = await approve(fresh(), '2025-12-01', 1800, true);
                expect(result.scheduleMoved).toBe(false);
                expect(result.next).toMatchObject({ lastMaintenanceDate: new Date('2026-01-01'), lastMaintenanceHours: 1000, nextMaintenanceHours: 1500 });
                // The counter rule is separate: a higher reading still raises the counter.
                expect(result.next.currentRunningHours).toBe(1800);
            });

            it('newer date with a lower reading: both move (repairs a mistyped reading), the counter does not go down', async () => {
                // A 15000 typo was approved, then the counter was corrected down to 1600 by an admin.
                const typo = { ...fresh(), lastMaintenanceHours: 15000, nextMaintenanceHours: 15500, currentRunningHours: 1600 };
                const result = await approve(typo, '2026-03-01', 1700, true);
                expect(result.scheduleMoved).toBe(true);
                expect(result.next).toMatchObject({
                    lastMaintenanceDate: new Date('2026-03-01'), lastMaintenanceHours: 1700, nextMaintenanceHours: 2200, currentRunningHours: 1700,
                });
                const lower = await approve({ ...fresh(), lastMaintenanceHours: 1400, currentRunningHours: 1400 }, '2026-03-01', 1200, true);
                expect(lower.next).toMatchObject({ lastMaintenanceHours: 1200, nextMaintenanceHours: 1700, currentRunningHours: 1400 });
            });

            it('same date with a lower reading: the hour fields stay', async () => {
                const result = await approve(fresh(), '2026-01-01', 900, true);
                expect(result.next).toMatchObject({ lastMaintenanceDate: new Date('2026-01-01'), lastMaintenanceHours: 1000, nextMaintenanceHours: 1500 });
            });

            it('same date with a higher reading: the hour fields move', async () => {
                const result = await approve(fresh(), '2026-01-01', 1100, true);
                expect(result.scheduleMoved).toBe(true);
                expect(result.next).toMatchObject({ lastMaintenanceHours: 1100, nextMaintenanceHours: 1600 });
            });

            it('hours tracking off: dates move and the hour fields are never written', async () => {
                const result = await approve(fresh(), '2026-03-01', 50, false);
                expect(result.next).toMatchObject({ lastMaintenanceDate: new Date('2026-03-01'), lastMaintenanceHours: 1000, nextMaintenanceHours: 1500 });
                expect(result.counterTried).toBe(false);
            });

            it('every schedule write keeps the part version check', async () => {
                await approve(fresh(), '2026-01-01', 900, true);
                const schedule = db.part.updateMany.mock.calls.map((call) => call[0]).find((call) => 'lastMaintenanceDate' in call.data);
                expect(schedule.where).toEqual({ id: 'part-1', companyId: 'company-1', deletedAt: null, version: 1 });
            });

            it('decides on the locked part row, not the copy read before the lock', async () => {
                db.$queryRaw.mockResolvedValue([]);
                const stale = buildPart({ id: 'part-1', version: 1, lastMaintenanceDate: new Date('2026-01-01'), runningHoursEnabled: false });
                db.maintenanceRecord.findFirst.mockResolvedValue(buildMaintenanceRecord({
                    id: 'mr-x', status: MaintenanceStatus.PENDING, partId: 'part-1', performedDate: new Date('2026-02-01'), part: stale,
                }));
                // Meanwhile an admin set the last maintenance to March: the February record is now older.
                db.part.findFirst.mockResolvedValue({ ...stale, version: 2, lastMaintenanceDate: new Date('2026-03-01') });
                db.part.updateMany.mockResolvedValue({ count: 1 });

                await reviewMaintenanceRecord(db as unknown as Parameters<typeof reviewMaintenanceRecord>[0], 'mr-x', { status: 'APPROVED' }, buildAdminUser());

                const sql = db.$queryRaw.mock.calls.map((call) => (call[0] as TemplateStringsArray).join('?'));
                const lockAt = sql.findIndex((text) => text.includes('FROM "parts"'));
                expect(lockAt).toBeGreaterThan(sql.findIndex((text) => text.includes('FROM "facilities"')));
                // Not FOR UPDATE: that would conflict with the key-share lock of a child-row insert.
                expect(sql[lockAt]).toMatch(/FOR NO KEY UPDATE$/);
                expect(db.part.findFirst).toHaveBeenCalledWith({ where: { id: 'part-1', companyId: 'company-1', deletedAt: null } });
                expect(db.part.updateMany).not.toHaveBeenCalled();
            });

            it('fails the approval when the part was deleted mid-approval', async () => {
                const part = buildPart({ id: 'part-1', version: 1, runningHoursEnabled: false });
                db.maintenanceRecord.findFirst.mockResolvedValue(buildMaintenanceRecord({
                    id: 'mr-x', status: MaintenanceStatus.PENDING, partId: 'part-1', performedDate: new Date('2026-02-01'), part,
                }));
                db.part.findFirst.mockResolvedValue(null);

                await expect(reviewMaintenanceRecord(
                    db as unknown as Parameters<typeof reviewMaintenanceRecord>[0], 'mr-x', { status: 'APPROVED' }, buildAdminUser(),
                )).rejects.toThrow(OptimisticLockError);
                expect(db.notification.create).not.toHaveBeenCalled();
            });

            it('a part with no last maintenance yet takes the first approved record', async () => {
                const result = await approve({ ...fresh(), lastMaintenanceDate: null, lastMaintenanceHours: null }, '2025-06-01', 900, true);
                expect(result.scheduleMoved).toBe(true);
                expect(result.next.lastMaintenanceHours).toBe(900);
            });

            it('an hours-driven part with no prior maintenance takes the reading and its due point', async () => {
                const result = await approve({ ...fresh(), lastMaintenanceDate: null, lastMaintenanceHours: null, nextMaintenanceHours: null, currentRunningHours: 0 }, '2026-02-01', 250, true);
                expect(result.next).toMatchObject({ lastMaintenanceHours: 250, nextMaintenanceHours: 750, currentRunningHours: 250 });
            });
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

        it('propagates activity audit failure without an implicit stock side effect', async () => {
            const part = buildPart({ id: 'part-1', version: 1, runningHoursEnabled: false });
            const record = buildMaintenanceRecord({
                id: 'mr-1', status: MaintenanceStatus.PENDING, partId: 'part-1',
                performedDate: new Date('2026-02-15'), part,
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.part.updateMany.mockResolvedValue({ count: 1 });
            const failure = new Error('audit unavailable');
            db.activityLog.create.mockRejectedValue(failure);

            await expect(reviewMaintenanceRecord(
                db as any, 'mr-1', { status: 'APPROVED' }, buildAdminUser()
            )).rejects.toBe(failure);
            expect((db as any).billOfMaterial.findMany).not.toHaveBeenCalled();
            expect(db.inventoryItem.updateMany).not.toHaveBeenCalled();
            expect(db.stockMovement.create).not.toHaveBeenCalled();
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // deleteMaintenanceRecord
    // ═══════════════════════════════════════════════════════════════════════

    describe('deleteMaintenanceRecord', () => {
        it('fails closed when the actor no longer has access to the record facility', async () => {
            const record = buildMaintenanceRecord({
                id: 'mr-1',
                performedById: 'personnel-1',
                status: MaintenanceStatus.PENDING,
            });
            db.facilityAssignment.findMany.mockResolvedValue([]);
            db.maintenanceRecord.findFirst.mockImplementation(({ where }: any) =>
                Promise.resolve(where?.part ? null : record));

            await expect(
                deleteMaintenanceRecord(db as any, 'mr-1', buildPersonnelUser()),
            ).rejects.toThrow('Record not found');
        });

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

        it('rechecks a technician assignment inside the delete transaction', async () => {
            const record = buildMaintenanceRecord({
                id: 'mr-1',
                performedById: 'personnel-1',
                status: MaintenanceStatus.PENDING,
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.facilityAssignment.findFirst.mockResolvedValue(null);

            await expect(
                deleteMaintenanceRecord(db as any, 'mr-1', buildPersonnelUser()),
            ).rejects.toThrow('No access to this facility');
            expect(db.maintenanceRecord.delete).not.toHaveBeenCalled();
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

        it('refuses to delete an APPROVED record for a tenant ADMIN (approved history is immutable)', async () => {
            const record = buildMaintenanceRecord({
                performedById: 'other-user',
                status: MaintenanceStatus.APPROVED,
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);

            await expect(
                deleteMaintenanceRecord(db as any, 'mr-1', buildAdminUser())
            ).rejects.toThrow('Cannot delete approved record');
            expect(db.maintenanceRecord.delete).not.toHaveBeenCalled();
        });

        it('still lets SUPER_ADMIN delete an APPROVED record', async () => {
            const record = buildMaintenanceRecord({
                performedById: 'other-user',
                status: MaintenanceStatus.APPROVED,
            });
            db.maintenanceRecord.findFirst.mockResolvedValue(record);
            db.user.findFirst.mockResolvedValue({ id: 'admin-1', role: UserRole.SUPER_ADMIN });

            await deleteMaintenanceRecord(db as unknown as Parameters<typeof deleteMaintenanceRecord>[0], 'mr-1', buildAdminUser({ role: UserRole.SUPER_ADMIN }));
            expect(db.maintenanceRecord.delete).toHaveBeenCalledWith({ where: { id: 'mr-1' } });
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
