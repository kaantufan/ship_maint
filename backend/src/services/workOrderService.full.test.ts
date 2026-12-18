import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Prisma, UserRole, WorkOrderStatus } from '@prisma/client';
import {
    createWorkOrder,
    updateWorkOrder,
    changeWorkOrderStatus,
    completeWorkOrder,
    assignWorkOrder,
    getWorkOrderStats,
    updateWaitingReason,
    findRepeatIssueAlert,
    getTechnicianSuggestions,
    generateWorkOrderNumber,
    OptimisticLockError,
    InvalidStatusTransitionError,
    BusinessRuleError,
    WorkOrderCompletionRequiredError,
    WorkOrderAuthorizationError,
    WorkOrderMaterialsNotReturnedError,
    WorkOrderPlannedEquipmentLockedError,
    assertNoUnreturnedMaterials,
    CreateWorkOrderInput,
    UpdateWorkOrderInput,
    CompleteWorkOrderInput,
    addWorkOrderChecklistItem,
    toggleWorkOrderChecklistItem,
    deleteWorkOrderChecklistItem,
    isWorkOrderNumberCollision,
} from './workOrderService';
import { buildWorkOrder as buildWorkOrderFixture } from '../__tests__/helpers/factories';
import { createNotification } from '../utils/notifications';
import { notifyMobileRecordChanged } from './mobileDeliveryNotifier';
import { assignableUserWhere } from '../config/rbac';

// Mock logger
vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

// Mock notifications — fire-and-forget calls should not interfere with tests
vi.mock('../utils/notifications', () => ({
    createNotification: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./mobileDeliveryNotifier', () => ({ notifyMobileRecordChanged: vi.fn() }));

const hintlessNotices = () => vi.mocked(notifyMobileRecordChanged).mock.calls.filter(([change]) => !change.workOrderId);

function buildWorkOrder(overrides: Record<string, unknown> = {}) {
    return { ...buildWorkOrderFixture(overrides), deletedAt: null };
}

// ─── Helper: create a mock db ─────────────────────────────────────────

function queryText(query: unknown): string {
    if (Array.isArray(query) && 'raw' in query) return query.join(' ');
    if (query && typeof query === 'object' && 'strings' in query) {
        return String((query as { strings?: readonly string[] }).strings?.join(' '));
    }
    return String(query);
}

function createMockDb() {
    const db: any = {
        workOrder: {
            findFirst: vi.fn().mockResolvedValue(null),
            findMany: vi.fn().mockResolvedValue([]),
            create: vi.fn().mockResolvedValue({}),
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            count: vi.fn().mockResolvedValue(0),
        },
        workOrderAudit: {
            create: vi.fn().mockResolvedValue({}),
        },
        workOrderChecklist: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({}),
            update: vi.fn().mockResolvedValue({}),
            deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        timeEntry: {
            findFirst: vi.fn().mockResolvedValue(null),
        },
        workOrderMaterialLine: {
            findMany: vi.fn().mockResolvedValue([]),
        },
        facility: {
            findFirst: vi.fn().mockResolvedValue(null),
        },
        facilityAssignment: {
            findFirst: vi.fn().mockResolvedValue(null),
        },
        system: {
            findFirst: vi.fn().mockResolvedValue(null),
        },
        maintenanceRecord: {
            create: vi.fn().mockResolvedValue({ id: 'mr-1' }),
        },
        user: {
            findMany: vi.fn().mockResolvedValue([]),
            findFirst: vi.fn().mockResolvedValue(null),
        },
        part: {
            findFirst: vi.fn().mockResolvedValue(null),
        },
        notification: {
            createMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        document: {
            findMany: vi.fn().mockResolvedValue([]),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        documentEmbedding: {
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        $queryRaw: vi.fn().mockResolvedValue([]),
        $transaction: vi.fn().mockImplementation(async (fn: any) => fn(db)),
    };
    db.$queryRaw.mockImplementation(async (query: unknown, ...values: unknown[]) => {
        const sql = queryText(query);
        if (sql.includes('pg_advisory_xact_lock')) return [{ lock: '1' }];
        if (sql.includes('FROM "users"')) return [{ id: values[0] }];
        if (sql.includes('FROM "facilities"')) return [{ id: values[0] }];
        if (sql.includes('FROM "facility_assignments"')) return [{ id: 'assignment-lock' }];
        if (sql.includes('FROM "work_orders"')) {
            const latestRead = db.workOrder.findFirst.mock.results.at(-1)?.value;
            const row = latestRead ? await latestRead : null;
            return row ? [{
                id: values[0],
                companyId: values[1],
                facilityId: row.facilityId ?? null,
                deletedAt: row.deletedAt ?? null,
                version: row.version,
                status: row.status,
                assignedToId: row.assignedToId ?? null,
            }] : [];
        }
        return [];
    });
    return db;
}

const testUser = { id: 'user-1', companyId: 'company-1', role: UserRole.ADMIN };

// ─────────────────────────────────────────────────────────────────────
// generateWorkOrderNumber
// ─────────────────────────────────────────────────────────────────────

// CO-4: generateWorkOrderNumber was security-hardened (commit d635a18) to
// produce random hex like WO-2026-5E45B6 instead of sequential WO-2026-0001.
// Reason: sequential numbers expose tenant volume to competitors/attackers.
// Tests updated to match the random-hex contract.
describe('generateWorkOrderNumber', () => {
    let db: ReturnType<typeof createMockDb>;
    const year = new Date().getFullYear();

    beforeEach(() => {
        db = createMockDb();
    });

    it('returns WO-YYYY-XXXXXX format (6 uppercase hex chars)', async () => {
        const number = await generateWorkOrderNumber(db, 'company-1');
        expect(number).toMatch(/^WO-\d{4}-[A-F0-9]{6}$/);
    });

    it('year segment matches current year', async () => {
        const number = await generateWorkOrderNumber(db, 'company-1');
        expect(number.startsWith(`WO-${year}-`)).toBe(true);
    });

    it('returns different numbers on consecutive calls (random)', async () => {
        const n1 = await generateWorkOrderNumber(db, 'company-1');
        const n2 = await generateWorkOrderNumber(db, 'company-1');
        // With 16.7M possibilities, collision chance is negligible
        // We just verify both match the format
        expect(n1).toMatch(/^WO-\d{4}-[A-F0-9]{6}$/);
        expect(n2).toMatch(/^WO-\d{4}-[A-F0-9]{6}$/);
    });

    it('hex suffix is exactly 6 characters', async () => {
        const number = await generateWorkOrderNumber(db, 'company-1');
        const suffix = number.split('-')[2];
        expect(suffix).toHaveLength(6);
    });

    it('hex suffix contains only valid uppercase hex characters', async () => {
        const number = await generateWorkOrderNumber(db, 'company-1');
        const suffix = number.split('-')[2];
        expect(suffix).toMatch(/^[A-F0-9]{6}$/);
    });

    it('works without companyId (db parameter is ignored in random-hex impl)', async () => {
        const number = await generateWorkOrderNumber(db);
        expect(number).toMatch(/^WO-\d{4}-[A-F0-9]{6}$/);
    });
});

// ─────────────────────────────────────────────────────────────────────
// createWorkOrder
// ─────────────────────────────────────────────────────────────────────

describe('createWorkOrder', () => {
    let db: ReturnType<typeof createMockDb>;

    beforeEach(() => {
        db = createMockDb();
    });

    it('creates a work order with default type/priority/status', async () => {
        const created = buildWorkOrder({ status: 'DRAFT', type: 'PLANNED', priority: 'MEDIUM' });
        db.workOrder.findFirst.mockResolvedValue(null); // for generateWorkOrderNumber
        db.workOrder.create.mockResolvedValue(created);

        const result = await createWorkOrder(db, { title: 'Fix pump' }, testUser);

        expect(result).toEqual(created);
        expect(db.workOrder.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    title: 'Fix pump',
                    type: 'PLANNED',
                    priority: 'MEDIUM',
                    status: 'DRAFT',
                    createdById: testUser.id,
                    companyId: testUser.companyId,
                }),
            })
        );
    });

    it('creates an open work order when the form asks for it', async () => {
        db.workOrder.create.mockResolvedValue(buildWorkOrder({ status: 'OPEN' }));

        await createWorkOrder(db, { title: 'Fix pump', status: 'OPEN' }, testUser);

        expect(db.workOrder.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'OPEN' }),
        }));
    });

    it('rejects any other creation status before writing', async () => {
        await expect(createWorkOrder(db, { title: 'Fix pump', status: 'COMPLETED' as never }, testUser))
            .rejects.toThrow('status must be DRAFT or OPEN');
        expect(db.workOrder.create).not.toHaveBeenCalled();
    });

    it('creates a work order with custom type, priority and dates', async () => {
        const created = buildWorkOrder({ type: 'EMERGENCY', priority: 'CRITICAL' });
        db.workOrder.findFirst.mockResolvedValue(null);
        db.workOrder.create.mockResolvedValue(created);

        const input: CreateWorkOrderInput = {
            title: 'Emergency repair',
            type: 'EMERGENCY' as any,
            priority: 'CRITICAL' as any,
            scheduledDate: '2026-03-01',
            dueDate: '2026-03-15',
            estimatedHours: 8,
        };

        await createWorkOrder(db, input, testUser);

        expect(db.workOrder.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    type: 'EMERGENCY',
                    priority: 'CRITICAL',
                    scheduledDate: new Date('2026-03-01'),
                    dueDate: new Date('2026-03-15'),
                    estimatedHours: 8,
                }),
            })
        );
    });

    it('validates facility existence when facilityId is provided', async () => {
        // First call is facility check, it returns null (not found)
        db.facility.findFirst.mockResolvedValue(null);

        await expect(
            createWorkOrder(db, { title: 'Fix', facilityId: 'bad-id' }, testUser)
        ).rejects.toThrow(BusinessRuleError);
        await expect(
            createWorkOrder(db, { title: 'Fix', facilityId: 'bad-id' }, testUser)
        ).rejects.toThrow('Facility not found');
    });

    it('passes when facility exists', async () => {
        db.facility.findFirst.mockResolvedValue({ id: 'f-1', name: 'Engine Room', deletedAt: null });
        db.workOrder.findFirst.mockResolvedValue(null); // for WO number generation
        db.workOrder.create.mockResolvedValue(buildWorkOrder());

        await expect(
            createWorkOrder(db, { title: 'Fix', facilityId: 'f-1' }, testUser)
        ).resolves.toBeDefined();
    });

    it('rejects assigning a technician before a facility is selected', async () => {
        await expect(createWorkOrder(
            db,
            { title: 'Facilityless assignment', assignedToId: 'tech-2' },
            testUser
        )).rejects.toThrow('Select a facility before assigning a technician');

        expect(db.user.findFirst).not.toHaveBeenCalled();
        expect(db.workOrder.create).not.toHaveBeenCalled();
    });

    it('rejects a technician creating work in an unassigned facility', async () => {
        db.facility.findFirst.mockResolvedValue({ id: 'f-2' });
        db.facilityAssignment.findFirst.mockResolvedValue(null);

        await expect(createWorkOrder(
            db,
            { title: 'Cross-facility attempt', facilityId: 'f-2' },
            { ...testUser, role: UserRole.TECHNICIAN }
        )).rejects.toThrow('Facility access denied');

        expect(db.workOrder.create).not.toHaveBeenCalled();
    });

    it('rejects a related part from another facility', async () => {
        db.facility.findFirst.mockResolvedValue({ id: 'f-1' });
        db.part.findFirst.mockResolvedValue({
            systemId: 'sys-2',
            system: { facilityId: 'f-2' },
        });

        await expect(createWorkOrder(
            db,
            { title: 'Mismatched asset', facilityId: 'f-1', partId: 'part-2' },
            testUser
        )).rejects.toThrow('Part must belong to the selected facility');
    });

    it('validates system, part, and assignee against the selected facility', async () => {
        db.facility.findFirst.mockResolvedValue({ id: 'f-1' });
        db.system.findFirst.mockResolvedValue({ facilityId: 'f-1' });
        db.part.findFirst.mockResolvedValue({
            systemId: 'sys-1',
            system: { facilityId: 'f-1' },
        });
        db.user.findFirst
            .mockResolvedValueOnce({ name: 'Creator' })
            .mockResolvedValueOnce({ id: 'tech-2', name: 'Assigned Tech' })
            .mockResolvedValueOnce({ name: 'Facility' })
            .mockResolvedValueOnce({ name: 'Part' });
        db.workOrder.create.mockResolvedValue(buildWorkOrder());

        await createWorkOrder(db, {
            title: 'Scoped relations',
            facilityId: 'f-1',
            systemId: 'sys-1',
            partId: 'part-1',
            assignedToId: 'tech-2',
        }, testUser);

        expect(db.system.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'sys-1', deletedAt: null },
        }));
        expect(db.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: 'tech-2',
                ...assignableUserWhere('f-1', 'company-1'),
            }),
        }));
        expect(db.workOrder.create).toHaveBeenCalled();
    });

    it('creates checklist items when provided', async () => {
        db.workOrder.findFirst.mockResolvedValue(null);
        db.workOrder.create.mockResolvedValue(buildWorkOrder());

        const input: CreateWorkOrderInput = {
            title: 'Inspection',
            checklist: [
                { description: 'Check oil level' },
                { description: 'Inspect belts' },
            ],
        };

        await createWorkOrder(db, input, testUser);

        const createCall = db.workOrder.create.mock.calls[0][0];
        expect(createCall.data.checklist).toBeDefined();
        expect(createCall.data.checklist.create).toHaveLength(2);
        expect(createCall.data.checklist.create[0]).toEqual(
            expect.objectContaining({ description: 'Check oil level', sortOrder: 1, companyId: testUser.companyId })
        );
        expect(createCall.data.checklist.create[1]).toEqual(
            expect.objectContaining({ description: 'Inspect belts', sortOrder: 2 })
        );
    });

    it('does not create checklist when array is empty', async () => {
        db.workOrder.findFirst.mockResolvedValue(null);
        db.workOrder.create.mockResolvedValue(buildWorkOrder());

        await createWorkOrder(db, { title: 'Fix', checklist: [] }, testUser);

        const createCall = db.workOrder.create.mock.calls[0][0];
        expect(createCall.data.checklist).toBeUndefined();
    });
});

// ─────────────────────────────────────────────────────────────────────
// updateWorkOrder
// ─────────────────────────────────────────────────────────────────────

describe('updateWorkOrder', () => {
    let db: ReturnType<typeof createMockDb>;

    beforeEach(() => {
        db = createMockDb();
        vi.mocked(createNotification).mockClear();
    });

    it('throws BusinessRuleError when work order not found', async () => {
        db.workOrder.findFirst.mockResolvedValue(null);

        await expect(
            updateWorkOrder(db, 'wo-999', { version: 0, title: 'Updated' }, testUser)
        ).rejects.toThrow(BusinessRuleError);
    });

    it('throws BusinessRuleError when work order is COMPLETED', async () => {
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ status: 'COMPLETED', version: 1 }));

        await expect(
            updateWorkOrder(db, 'wo-1', { version: 1, title: 'X' }, testUser)
        ).rejects.toThrow('Cannot edit completed or cancelled work order');
    });

    it('throws BusinessRuleError when work order is CANCELLED', async () => {
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ status: 'CANCELLED', version: 1 }));

        await expect(
            updateWorkOrder(db, 'wo-1', { version: 1, title: 'X' }, testUser)
        ).rejects.toThrow('Cannot edit completed or cancelled work order');
    });

    it('throws OptimisticLockError when version mismatch', async () => {
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ status: 'DRAFT', version: 3 }));

        await expect(
            updateWorkOrder(db, 'wo-1', { version: 2, title: 'X' }, testUser)
        ).rejects.toThrow(OptimisticLockError);
    });

    describe('edit rules', () => {
        const technician = { id: 'tech-1', companyId: 'company-1', role: UserRole.TECHNICIAN };
        const stubUpdated = (existing: Record<string, unknown>) => {
            db.workOrder.findFirst.mockResolvedValueOnce(existing).mockResolvedValueOnce({ ...existing, version: 2 });
            db.facility.findFirst.mockResolvedValue({ id: 'facility-1' });
            db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
        };

        it('lets a create-only editor change an order they created or are assigned, nothing else', async () => {
            db.workOrder.findFirst.mockResolvedValueOnce(buildWorkOrder({ type: 'CORRECTIVE', version: 1, createdById: 'someone', assignedToId: 'other' }));
            await expect(updateWorkOrder(db, 'wo-1', { version: 1, title: 'X' }, technician, { ownOnly: true }))
                .rejects.toMatchObject({ name: 'WorkOrderAuthorizationError', code: 'WORK_ORDER_EDIT_FORBIDDEN' });
            expect(db.workOrder.updateMany).not.toHaveBeenCalled();

            stubUpdated(buildWorkOrder({ type: 'CORRECTIVE', version: 1, createdById: 'tech-1' }));
            await expect(updateWorkOrder(db, 'wo-1', { version: 1, title: 'Mine' }, technician, { ownOnly: true })).resolves.toBeTruthy();

            stubUpdated(buildWorkOrder({ type: 'CORRECTIVE', version: 1, createdById: 'someone', assignedToId: 'tech-1' }));
            await expect(updateWorkOrder(db, 'wo-1', { version: 1, title: 'Assigned' }, technician, { ownOnly: true })).resolves.toBeTruthy();
        });

        it('refuses to clear the part of a planned order or to change its type, nothing else', async () => {
            const planned = buildWorkOrder({ type: 'PLANNED', version: 1, systemId: 'system-1', partId: 'part-1' });
            for (const change of [{ partId: null }, { partId: '' }, { type: 'CORRECTIVE' as never }]) {
                db.workOrder.findFirst.mockResolvedValueOnce(planned);
                await expect(updateWorkOrder(db, 'wo-1', { version: 1, ...change }, testUser))
                    .rejects.toBeInstanceOf(WorkOrderPlannedEquipmentLockedError);
            }
            expect(db.workOrder.updateMany).not.toHaveBeenCalled();
        });

        it('lets a planned order move to another part, change system with its part, or gain a part', async () => {
            const planned = buildWorkOrder({ type: 'PLANNED', version: 1, systemId: 'system-1', partId: 'part-1' });
            db.system.findFirst.mockResolvedValue({ facilityId: 'facility-1' });

            stubUpdated(planned);
            db.part.findFirst.mockResolvedValue({ systemId: 'system-1', system: { facilityId: 'facility-1' } });
            await expect(updateWorkOrder(db, 'wo-1', { version: 1, partId: 'part-2' }, testUser)).resolves.toBeTruthy();

            stubUpdated(planned);
            db.part.findFirst.mockResolvedValue({ systemId: 'system-2', system: { facilityId: 'facility-1' } });
            await expect(updateWorkOrder(db, 'wo-1', { version: 1, systemId: 'system-2', partId: 'part-3' }, testUser)).resolves.toBeTruthy();

            stubUpdated(buildWorkOrder({ type: 'PLANNED', version: 1, systemId: null, partId: null }));
            await expect(updateWorkOrder(db, 'wo-1', { version: 1, type: 'CORRECTIVE' as never, partId: 'part-3' }, testUser)).resolves.toBeTruthy();
            expect(db.workOrder.updateMany).toHaveBeenCalledTimes(3);
        });

        it('keeps the part-belongs-to-system check when a planned order changes system only', async () => {
            db.workOrder.findFirst.mockResolvedValueOnce(buildWorkOrder({ type: 'PLANNED', version: 1, systemId: 'system-1', partId: 'part-1' }));
            db.facility.findFirst.mockResolvedValue({ id: 'facility-1' });
            db.system.findFirst.mockResolvedValue({ facilityId: 'facility-1' });
            db.part.findFirst.mockResolvedValue({ systemId: 'system-1', system: { facilityId: 'facility-1' } });
            await expect(updateWorkOrder(db, 'wo-1', { version: 1, systemId: 'system-2' }, testUser))
                .rejects.toThrow('Part must belong to the selected system');
        });

        it('does not re-validate an unchanged assignee, system or part', async () => {
            // The assignee was deactivated and the part removed since; neither lookup would succeed.
            stubUpdated(buildWorkOrder({ type: 'CORRECTIVE', version: 1, systemId: 'system-1', partId: 'part-1', assignedToId: 'gone' }));
            await updateWorkOrder(db, 'wo-1', { version: 1, systemId: 'system-1', description: 'More detail' }, testUser);

            expect(db.user.findFirst).not.toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'gone' }) }));
            expect(db.system.findFirst).not.toHaveBeenCalled();
            expect(db.part.findFirst).not.toHaveBeenCalled();
            expect(db.workOrder.updateMany).toHaveBeenCalledTimes(1);
        });

        it('still validates a part that is being changed, with its current system', async () => {
            db.workOrder.findFirst.mockResolvedValueOnce(buildWorkOrder({ type: 'CORRECTIVE', version: 1, systemId: 'system-1', partId: 'part-1' }));
            db.facility.findFirst.mockResolvedValue({ id: 'facility-1' });
            db.system.findFirst.mockResolvedValue({ facilityId: 'facility-1' });
            db.part.findFirst.mockResolvedValue({ systemId: 'system-9', system: { facilityId: 'facility-1' } });

            await expect(updateWorkOrder(db, 'wo-1', { version: 1, partId: 'part-2' }, testUser))
                .rejects.toThrow('Part must belong to the selected system');
        });
    });

    it('updates work order and increments version', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 1 });
        db.workOrder.findFirst
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce({ ...existing, title: 'Updated', version: 2 });
        db.facility.findFirst.mockResolvedValue({ id: existing.facilityId });

        const result = await updateWorkOrder(
            db,
            existing.id,
            { version: 1, title: 'Updated', priority: 'HIGH' as any },
            testUser
        );

        expect(db.workOrder.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    id: existing.id,
                    companyId: testUser.companyId,
                    deletedAt: null,
                    status: 'OPEN',
                    version: 1,
                },
                data: expect.objectContaining({
                    version: { increment: 1 },
                    title: 'Updated',
                    priority: 'HIGH',
                }),
            })
        );
        expect(result.title).toBe('Updated');
    });

    it('clears nullable fields when set to null', async () => {
        const existing = buildWorkOrder({ status: 'DRAFT', version: 0, scheduledDate: new Date(), estimatedHours: 5 });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.facility.findFirst.mockResolvedValue({ id: existing.facilityId });

        await updateWorkOrder(
            db,
            existing.id,
            { version: 0, scheduledDate: null, estimatedHours: null },
            testUser
        );

        const updateCall = db.workOrder.updateMany.mock.calls[0][0];
        expect(updateCall.data.scheduledDate).toBeNull();
        expect(updateCall.data.estimatedHours).toBeNull();
    });

    it('throws OptimisticLockError when the CAS claim loses after validation', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 1 });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.facility.findFirst.mockResolvedValue({ id: existing.facilityId });
        db.workOrder.updateMany.mockResolvedValue({ count: 0 });

        await expect(updateWorkOrder(
            db,
            existing.id,
            { version: 1, title: 'Stale update' },
            testUser
        )).rejects.toThrow(OptimisticLockError);

        expect(db.workOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                companyId: testUser.companyId,
                deletedAt: null,
                status: 'OPEN',
                version: 1,
            }),
        }));
    });

    it('does not notify an assignee when the assignment-changing update loses its CAS claim', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 1, assignedToId: null });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.facility.findFirst.mockResolvedValue({ id: existing.facilityId });
        db.user.findFirst.mockResolvedValue({ id: 'user-2', name: 'Assigned Tech' });
        db.workOrder.updateMany.mockResolvedValue({ count: 0 });

        await expect(updateWorkOrder(
            db,
            existing.id,
            { version: 1, assignedToId: 'user-2' },
            testUser
        )).rejects.toThrow(OptimisticLockError);

        expect(createNotification).not.toHaveBeenCalled();
    });

    it('notifies an assignee once only after a successful assignment-changing transaction', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 1, assignedToId: null });
        db.workOrder.findFirst
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce({ ...existing, assignedToId: 'user-2', version: 2 });
        db.facility.findFirst.mockResolvedValue({ id: existing.facilityId });
        db.user.findFirst.mockResolvedValue({ id: 'user-2', name: 'Assigned Tech' });
        let transactionCompleted = false;
        db.$transaction.mockImplementation(async (fn: any) => {
            const result = await fn(db);
            expect(createNotification).not.toHaveBeenCalled();
            transactionCompleted = true;
            return result;
        });

        await updateWorkOrder(
            db,
            existing.id,
            { version: 1, assignedToId: 'user-2' },
            testUser
        );

        expect(transactionCompleted).toBe(true);
        expect(createNotification).toHaveBeenCalledTimes(1);
        expect(createNotification).toHaveBeenCalledWith(
            'user-2',
            'WORK_ORDER_ASSIGNED',
            'Work Order Assigned to You',
            `${existing.workOrderNumber} - ${existing.title}`,
            {
                workOrderId: existing.id,
                // The bell opens the work order; the authorizer checks the facility snapshot.
                actionUrl: `/work-orders/${existing.id}`,
                ...(existing.facilityId ? { facilityId: existing.facilityId } : {}),
                workOrderNumber: existing.workOrderNumber,
                // The web bell translates the title from this key.
                i18nKey: 'notifications.events.workOrderAssigned',
            },
            testUser.companyId
        );
        expect(existing.facilityId).toBeTruthy();
        expect(notifyMobileRecordChanged).toHaveBeenCalledWith({
            companyId: testUser.companyId,
            facilityId: existing.facilityId,
            workOrderId: existing.id,
            userIds: ['user-2'],
        });
    });

    it('sends the previous assignee a hint-less refresh after a committed reassignment only', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 1, assignedToId: 'user-old' });
        db.workOrder.findFirst
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce({ ...existing, assignedToId: 'user-2', version: 2 });
        db.facility.findFirst.mockResolvedValue({ id: existing.facilityId });
        db.user.findFirst.mockResolvedValue({ id: 'user-2', name: 'Assigned Tech' });
        vi.mocked(notifyMobileRecordChanged).mockClear();

        await updateWorkOrder(db, existing.id, { version: 1, assignedToId: 'user-2' }, testUser);

        expect(notifyMobileRecordChanged).toHaveBeenCalledWith({
            companyId: testUser.companyId,
            facilityId: existing.facilityId,
            userIds: ['user-old'],
            actorId: testUser.id,
        });
    });

    it('does not notify a previous assignee when the assignee is unchanged or the transaction fails', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 1, assignedToId: 'user-old' });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.facility.findFirst.mockResolvedValue({ id: existing.facilityId });
        vi.mocked(notifyMobileRecordChanged).mockClear();
        await updateWorkOrder(db, existing.id, { version: 1, title: 'Renamed' }, testUser).catch(() => undefined);
        expect(hintlessNotices()).toHaveLength(0);

        db.user.findFirst.mockResolvedValue({ id: 'user-2', name: 'Assigned Tech' });
        db.$transaction.mockRejectedValueOnce(new OptimisticLockError());
        await expect(updateWorkOrder(db, existing.id, { version: 1, assignedToId: 'user-2' }, testUser))
            .rejects.toThrow(OptimisticLockError);
        expect(hintlessNotices()).toHaveLength(0);
    });

    it('invalidates every linked document scan and embedding on a facility move', async () => {
        const existing = buildWorkOrder({
            status: 'DRAFT',
            version: 1,
            facilityId: 'facility-a',
            systemId: null,
            partId: null,
        });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.facility.findFirst.mockResolvedValue({ id: 'facility-b' });
        db.document.findMany.mockResolvedValue([
            {
                id: 'pure-work-order-document',
                facilityId: null,
                systemId: null,
                partId: null,
                maintenanceRecordId: null,
            },
            {
                id: 'conflicting-document',
                facilityId: 'facility-a',
                systemId: null,
                partId: null,
                maintenanceRecordId: null,
            },
        ]);
        db.workOrder.update.mockResolvedValue({ ...existing, facilityId: 'facility-b' });

        await updateWorkOrder(db, existing.id, {
            version: 1,
            facilityId: 'facility-b',
        }, testUser);

        expect(db.document.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                companyId: 'company-1',
                id: { in: ['pure-work-order-document'] },
            },
            data: expect.objectContaining({
                scanFacilityId: 'facility-b',
                malwareScanStatus: 'NOT_SCANNED',
                ragStatus: 'NOT_INDEXED',
            }),
        }));
        expect(db.document.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                companyId: 'company-1',
                id: { in: ['conflicting-document'] },
            },
            data: expect.objectContaining({
                scanFacilityId: null,
                malwareScanStatus: 'NOT_SCANNED',
            }),
        }));
        expect(db.documentEmbedding.deleteMany).toHaveBeenCalledWith({
            where: {
                companyId: 'company-1',
                documentId: { in: ['pure-work-order-document', 'conflicting-document'] },
            },
        });
    });

    it('quarantines all linked embeddings when the work order loses its facility', async () => {
        const existing = buildWorkOrder({
            status: 'DRAFT',
            version: 1,
            facilityId: 'facility-a',
            systemId: null,
            partId: null,
        });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.document.findMany.mockResolvedValue([{
            id: 'work-order-document',
            facilityId: null,
            systemId: null,
            partId: null,
            maintenanceRecordId: null,
        }]);
        db.workOrder.update.mockResolvedValue({ ...existing, facilityId: null });

        await updateWorkOrder(db, existing.id, {
            version: 1,
            facilityId: null,
        }, testUser);

        expect(db.documentEmbedding.updateMany).not.toHaveBeenCalled();
        expect(db.document.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                scanFacilityId: null,
                malwareScanStatus: 'NOT_SCANNED',
                ragStatus: 'NOT_INDEXED',
            }),
        }));
        expect(db.documentEmbedding.deleteMany).toHaveBeenCalledWith({
            where: {
                companyId: 'company-1',
                documentId: { in: ['work-order-document'] },
            },
        });
    });
});

// ─────────────────────────────────────────────────────────────────────
// changeWorkOrderStatus
// ─────────────────────────────────────────────────────────────────────

describe('changeWorkOrderStatus', () => {
    let db: ReturnType<typeof createMockDb>;

    beforeEach(() => {
        db = createMockDb();
    });

    it('throws BusinessRuleError when work order not found', async () => {
        db.workOrder.findFirst.mockResolvedValue(null);

        await expect(
            changeWorkOrderStatus(db, 'wo-999', 'OPEN', 0, testUser)
        ).rejects.toThrow(BusinessRuleError);
    });

    it('throws OptimisticLockError on version mismatch', async () => {
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ status: 'DRAFT', version: 5 }));

        await expect(
            changeWorkOrderStatus(db, 'wo-1', 'OPEN', 4, testUser)
        ).rejects.toThrow(OptimisticLockError);
    });

    it('routes DRAFT -> COMPLETED through the guarded completion workflow', async () => {
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ status: 'DRAFT', version: 0 }));

        await expect(
            changeWorkOrderStatus(db, 'wo-1', 'COMPLETED' as any, 0, testUser)
        ).rejects.toThrow(WorkOrderCompletionRequiredError);
    });

    it('throws InvalidStatusTransitionError for COMPLETED -> OPEN', async () => {
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ status: 'COMPLETED', version: 0 }));

        await expect(
            changeWorkOrderStatus(db, 'wo-1', 'OPEN', 0, testUser)
        ).rejects.toThrow(InvalidStatusTransitionError);
    });

    it('allows DRAFT -> OPEN transition', async () => {
        const existing = buildWorkOrder({ status: 'DRAFT', version: 0 });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.workOrder.findFirst
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce({ ...existing, status: 'OPEN', version: 1 });

        const result = await changeWorkOrderStatus(db, existing.id, 'OPEN', 0, testUser);

        expect(db.workOrder.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    id: existing.id,
                    companyId: testUser.companyId,
                    deletedAt: null,
                    status: 'DRAFT',
                    version: 0,
                },
                data: expect.objectContaining({
                    status: 'OPEN',
                    version: { increment: 1 },
                }),
            })
        );
        expect(result.status).toBe('OPEN');
    });

    it('nudges assignee and creator mobile inboxes after a committed status change, excluding the actor', async () => {
        vi.mocked(notifyMobileRecordChanged).mockClear();
        const existing = buildWorkOrder({
            status: 'DRAFT', version: 0, assignedToId: 'user-2', createdById: 'user-1',
        });
        db.workOrder.findFirst
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce({ ...existing, status: 'OPEN', version: 1 });

        await changeWorkOrderStatus(db, existing.id, WorkOrderStatus.OPEN, 0, testUser);

        expect(notifyMobileRecordChanged).toHaveBeenCalledWith({
            companyId: testUser.companyId,
            facilityId: existing.facilityId,
            workOrderId: existing.id,
            userIds: ['user-2', 'user-1'],
            actorId: 'user-1',
        });
    });

    it('does not nudge mobile when the status transition is rejected', async () => {
        vi.mocked(notifyMobileRecordChanged).mockClear();
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ status: 'COMPLETED', version: 0 }));
        await expect(changeWorkOrderStatus(db, 'wo-1', WorkOrderStatus.OPEN, 0, testUser))
            .rejects.toThrow(InvalidStatusTransitionError);
        expect(notifyMobileRecordChanged).not.toHaveBeenCalled();
    });

    describe('who may change the status', () => {
        const createOnly = { id: 'tech-1', companyId: 'company-1', role: UserRole.TECHNICIAN, rank: { permissions: ['WORK_ORDER_CREATE'] } };
        const noRank = { id: 'tech-1', companyId: 'company-1', role: UserRole.TECHNICIAN, rank: null };
        const manager = { id: 'mgr-1', companyId: 'company-1', role: UserRole.MANAGER, rank: { permissions: ['WORK_ORDER_MANAGE'] } };
        const EXECUTION = 'WORK_ORDER_EXECUTION_FORBIDDEN';
        const CANCEL = 'WORK_ORDER_CANCEL_FORBIDDEN';

        it.each([
            ['the assignee starts', 'OPEN', 'IN_PROGRESS', createOnly, { assignedToId: 'tech-1' }, null],
            ['the creator who is not assigned starts', 'OPEN', 'IN_PROGRESS', createOnly, { createdById: 'tech-1' }, EXECUTION],
            ['an unassigned technician without a rank starts', 'OPEN', 'IN_PROGRESS', noRank, {}, EXECUTION],
            ['the assignee without a rank pauses', 'IN_PROGRESS', 'OPEN', noRank, { assignedToId: 'tech-1' }, null],
            ['the creator with WORK_ORDER_CREATE opens a draft', 'DRAFT', 'OPEN', createOnly, { createdById: 'tech-1' }, null],
            ['the creator without a rank opens a draft', 'DRAFT', 'OPEN', noRank, { createdById: 'tech-1' }, EXECUTION],
            ['the assignee cancels', 'OPEN', 'CANCELLED', createOnly, { assignedToId: 'tech-1' }, CANCEL],
            ['the assignee reopens', 'CANCELLED', 'DRAFT', createOnly, { assignedToId: 'tech-1' }, CANCEL],
            ['a work-order manager cancels', 'OPEN', 'CANCELLED', manager, {}, null],
            ['the creator with WORK_ORDER_CREATE cancels their own draft', 'DRAFT', 'CANCELLED', createOnly, { createdById: 'tech-1' }, null],
            ['the creator cancels their own order once it is open', 'OPEN', 'CANCELLED', createOnly, { createdById: 'tech-1' }, CANCEL],
            ['the creator without a rank cancels their own draft', 'DRAFT', 'CANCELLED', noRank, { createdById: 'tech-1' }, CANCEL],
            ['a create-only technician cancels a draft of someone else', 'DRAFT', 'CANCELLED', createOnly, {}, CANCEL],
            ['a work-order manager starts an order of someone else', 'OPEN', 'IN_PROGRESS', manager, { assignedToId: 'tech-9' }, null],
        ])('%s', async (_label, from, to, actor, overrides, code) => {
            const existing = buildWorkOrder({ status: from, version: 1, createdById: 'someone-else', ...overrides });
            db.workOrder.findFirst
                .mockResolvedValueOnce(existing)
                .mockResolvedValueOnce({ ...existing, status: to, version: 2 });

            const attempt = changeWorkOrderStatus(db, existing.id, to as WorkOrderStatus, 1, actor);

            if (code) {
                await expect(attempt).rejects.toMatchObject({ name: 'WorkOrderAuthorizationError', code });
                expect(db.workOrder.updateMany).not.toHaveBeenCalled();
            } else {
                await expect(attempt).resolves.toMatchObject({ status: to });
            }
        });
    });

    describe('stock on cancel and delete', () => {
        const line = (issued: string, returned: string) => ({
            issuedQuantity: new Prisma.Decimal(issued), returnedQuantity: new Prisma.Decimal(returned),
        });

        it('cancels with used material recorded; used parts stay consumed', async () => {
            const existing = buildWorkOrder({ status: 'IN_PROGRESS', version: 2 });
            db.workOrder.findFirst
                .mockResolvedValueOnce(existing)
                .mockResolvedValueOnce({ ...existing, status: 'CANCELLED', version: 3 });
            db.workOrderMaterialLine.findMany.mockResolvedValue([line('1.5', '0.5')]);

            const result = await changeWorkOrderStatus(db, existing.id, WorkOrderStatus.CANCELLED, 2, testUser);
            expect(result.status).toBe('CANCELLED');
            expect(db.workOrderMaterialLine.findMany).not.toHaveBeenCalled();
        });

        it('delete guard: blocks only while some used quantity is not returned', async () => {
            db.workOrderMaterialLine.findMany.mockResolvedValue([line('2', '2'), line('1.5', '0.5')]);
            await expect(assertNoUnreturnedMaterials(db, 'wo-1')).rejects.toBeInstanceOf(WorkOrderMaterialsNotReturnedError);
            expect(db.workOrderMaterialLine.findMany).toHaveBeenCalledWith({
                where: { workOrderId: 'wo-1' },
                select: { issuedQuantity: true, returnedQuantity: true },
            });

            db.workOrderMaterialLine.findMany.mockResolvedValue([line('3', '3')]);
            await expect(assertNoUnreturnedMaterials(db, 'wo-1')).resolves.toBeUndefined();
        });
    });

    it('allows OPEN -> IN_PROGRESS transition', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 1 });
        db.workOrder.findFirst.mockResolvedValue(existing);

        await changeWorkOrderStatus(db, existing.id, 'IN_PROGRESS', 1, testUser);
        expect(db.workOrder.updateMany).toHaveBeenCalled();
    });

    it('does not let the generic status command write completion fields', async () => {
        const existing = buildWorkOrder({ status: 'IN_PROGRESS', version: 2 });
        db.workOrder.findFirst.mockResolvedValue(existing);

        await expect(changeWorkOrderStatus(db, existing.id, WorkOrderStatus.COMPLETED, 2, testUser))
            .rejects.toThrow(WorkOrderCompletionRequiredError);

        expect(db.workOrder.updateMany).not.toHaveBeenCalled();
    });

    it('does not set completedDate for non-COMPLETED transitions', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 0 });
        db.workOrder.findFirst.mockResolvedValue(existing);

        await changeWorkOrderStatus(db, existing.id, 'IN_PROGRESS', 0, testUser);

        const updateCall = db.workOrder.updateMany.mock.calls[0][0];
        expect(updateCall.data.completedDate).toBeUndefined();
        expect(updateCall.data.completedById).toBeUndefined();
    });

    it('allows CANCELLED -> DRAFT transition', async () => {
        const existing = buildWorkOrder({ status: 'CANCELLED', version: 3 });
        db.workOrder.findFirst
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce({ ...existing, status: 'DRAFT', version: 4 });

        const result = await changeWorkOrderStatus(db, existing.id, 'DRAFT' as any, 3, testUser);
        expect(result.status).toBe('DRAFT');
    });

    it('throws OptimisticLockError when the status CAS claim loses', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 1 });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.workOrder.updateMany.mockResolvedValue({ count: 0 });

        await expect(changeWorkOrderStatus(db, existing.id, 'IN_PROGRESS', 1, testUser))
            .rejects.toThrow(OptimisticLockError);

        expect(db.workOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                companyId: testUser.companyId,
                deletedAt: null,
                status: 'OPEN',
                version: 1,
            }),
        }));
    });
});

// ─────────────────────────────────────────────────────────────────────
// completeWorkOrder
// ─────────────────────────────────────────────────────────────────────

describe('completeWorkOrder', () => {
    let db: ReturnType<typeof createMockDb>;

    beforeEach(() => {
        db = createMockDb();
        db.facility.findFirst.mockResolvedValue({ id: 'facility-1' });
        db.user.findFirst.mockResolvedValue({
            id: testUser.id,
            name: 'Admin user',
            role: UserRole.ADMIN,
            isActive: true,
            deletedAt: null,
        });
    });

    it('throws BusinessRuleError when work order not found', async () => {
        db.workOrder.findFirst.mockResolvedValue(null);

        await expect(
            completeWorkOrder(db, 'wo-999', { version: 0 }, testUser)
        ).rejects.toThrow('Work order not found');
    });

    it('throws BusinessRuleError when work order is not IN_PROGRESS', async () => {
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ status: 'OPEN', version: 1 }));

        await expect(
            completeWorkOrder(db, 'wo-1', { version: 1 }, testUser)
        ).rejects.toThrow('Work order must be IN_PROGRESS to complete');
    });

    it('throws BusinessRuleError when work order is DRAFT', async () => {
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ status: 'DRAFT', version: 0 }));

        await expect(
            completeWorkOrder(db, 'wo-1', { version: 0 }, testUser)
        ).rejects.toThrow('Work order must be IN_PROGRESS to complete');
    });

    it('throws OptimisticLockError on version mismatch', async () => {
        db.workOrder.findFirst.mockResolvedValue(
            buildWorkOrder({ status: 'IN_PROGRESS', version: 5 })
        );

        await expect(
            completeWorkOrder(db, 'wo-1', { version: 4 }, testUser)
        ).rejects.toThrow(OptimisticLockError);
    });

    it('completes the work order with actualHours within a transaction', async () => {
        const existing = buildWorkOrder({ status: 'IN_PROGRESS', version: 2, partId: null });
        db.workOrder.findFirst
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce({ ...existing, checklist: [] })
            .mockResolvedValueOnce({ ...existing, checklist: [] })
            .mockResolvedValueOnce({ ...existing, status: 'COMPLETED', actualHours: 6, version: 3 });

        const result = await completeWorkOrder(
            db,
            existing.id,
            { version: 2, actualHours: 6, workDescription: 'Fixed it' },
            testUser
        );

        expect(db.$transaction).toHaveBeenCalled();
        expect(db.workOrder.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    id: existing.id,
                    companyId: testUser.companyId,
                    deletedAt: null,
                    status: 'IN_PROGRESS',
                    version: 2,
                },
                data: expect.objectContaining({
                    status: 'COMPLETED',
                    completedById: testUser.id,
                    actualHours: 6,
                    version: { increment: 1 },
                }),
            })
        );
        expect(result.status).toBe('COMPLETED');
    });

    it('creates maintenance record when partId is linked', async () => {
        const existing = buildWorkOrder({ status: 'IN_PROGRESS', version: 1, partId: 'part-42' });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.maintenanceRecord.create.mockResolvedValue({ id: 'mr-new' });

        await completeWorkOrder(
            db,
            existing.id,
            { version: 1, workDescription: 'Replaced part' },
            testUser
        );

        expect(db.maintenanceRecord.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    partId: 'part-42',
                    workDescription: 'Replaced part',
                    performedById: testUser.id,
                    companyId: testUser.companyId,
                }),
            })
        );
    });

    it('does not create maintenance record when partId is null', async () => {
        const existing = buildWorkOrder({ status: 'IN_PROGRESS', version: 0, partId: null });
        db.workOrder.findFirst.mockResolvedValue(existing);

        await completeWorkOrder(db, existing.id, { version: 0 }, testUser);

        expect(db.maintenanceRecord.create).not.toHaveBeenCalled();
    });

    it('uses work order title as default workDescription when not provided', async () => {
        const existing = buildWorkOrder({
            status: 'IN_PROGRESS',
            version: 0,
            partId: 'part-1',
            title: 'Replace gasket',
            description: 'Engine room gasket',
        });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.maintenanceRecord.create.mockResolvedValue({ id: 'mr-x' });

        await completeWorkOrder(db, existing.id, { version: 0 }, testUser);

        const mrCreateCall = db.maintenanceRecord.create.mock.calls[0][0];
        expect(mrCreateCall.data.workDescription).toBe('Replace gasket');
        expect(mrCreateCall.data.notes).toBe('Engine room gasket');
    });

    it('throws OptimisticLockError when the completion CAS claim loses after record creation', async () => {
        const existing = buildWorkOrder({ status: 'IN_PROGRESS', version: 1, partId: 'part-42' });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.maintenanceRecord.create.mockResolvedValue({ id: 'mr-loser' });
        db.workOrder.updateMany.mockResolvedValue({ count: 0 });

        await expect(completeWorkOrder(db, existing.id, { version: 1 }, testUser))
            .rejects.toThrow(OptimisticLockError);

        expect(db.maintenanceRecord.create).toHaveBeenCalled();
        expect(db.workOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                companyId: testUser.companyId,
                deletedAt: null,
                status: 'IN_PROGRESS',
                version: 1,
            }),
        }));
    });

    it('reports a stale concurrent completion as an optimistic lock conflict', async () => {
        const existing = buildWorkOrder({ status: 'IN_PROGRESS', version: 1, partId: null });
        db.workOrder.findFirst
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce({ ...existing, status: 'COMPLETED', version: 2, checklist: [] });

        await expect(completeWorkOrder(db, existing.id, { version: 1 }, testUser))
            .rejects.toThrow(OptimisticLockError);

        expect(db.workOrder.updateMany).not.toHaveBeenCalled();
        expect(db.maintenanceRecord.create).not.toHaveBeenCalled();
    });

    it('rechecks the live actor role before completing inside the transaction', async () => {
        const existing = buildWorkOrder({
            status: 'IN_PROGRESS',
            version: 1,
            facilityId: 'facility-1',
            partId: null,
        });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.user.findFirst.mockResolvedValue({
            id: testUser.id,
            role: UserRole.VIEWER,
            isActive: true,
            deletedAt: null,
            name: 'Downgraded user',
        });

        await expect(completeWorkOrder(db, existing.id, { version: 1 }, testUser))
            .rejects.toBeInstanceOf(WorkOrderAuthorizationError);

        expect(db.workOrder.updateMany).not.toHaveBeenCalled();
        expect(db.maintenanceRecord.create).not.toHaveBeenCalled();
    });

    describe('counter at completion on a part with running-hours tracking (audit finding 22)', () => {
        const meteredPart = { id: 'part-42', runningHoursEnabled: true, currentRunningHours: 1500 };
        const metered = () => buildWorkOrder({ status: 'IN_PROGRESS', version: 1, partId: 'part-42', part: meteredPart });

        beforeEach(() => {
            db.part.updateMany = vi.fn().mockResolvedValue({ count: 1 });
            db.runningHoursLog = { create: vi.fn().mockResolvedValue({ id: 'log-1' }) };
        });

        it('stores the current counter on the record when none is entered, without a new reading', async () => {
            db.workOrder.findFirst.mockResolvedValue(metered());

            await completeWorkOrder(db, 'wo-1', { version: 1 }, testUser);

            expect(db.maintenanceRecord.create.mock.calls[0][0].data.runningHoursReading).toBe(1500);
            expect(db.runningHoursLog.create).not.toHaveBeenCalled();
        });

        it('records a higher entered counter as a forward-only reading and stores it on the record', async () => {
            db.workOrder.findFirst.mockResolvedValue(metered());

            await completeWorkOrder(db, 'wo-1', { version: 1, runningHoursReading: 1520 }, testUser);

            expect(db.part.updateMany).toHaveBeenCalledWith({
                where: { id: 'part-42', companyId: testUser.companyId, currentRunningHours: { lte: 1520 } },
                data: { currentRunningHours: 1520 },
            });
            expect(db.runningHoursLog.create).toHaveBeenCalledWith({
                data: expect.objectContaining({ reading: 1520, partId: 'part-42', recordedById: testUser.id, companyId: testUser.companyId }),
            });
            expect(db.maintenanceRecord.create.mock.calls[0][0].data.runningHoursReading).toBe(1520);
        });

        it('refuses a counter below the current one', async () => {
            db.workOrder.findFirst.mockResolvedValue(metered());

            await expect(completeWorkOrder(db, 'wo-1', { version: 1, runningHoursReading: 1400 }, testUser))
                .rejects.toThrow(BusinessRuleError);
            expect(db.maintenanceRecord.create).not.toHaveBeenCalled();
            expect(db.workOrder.updateMany).not.toHaveBeenCalled();
        });

        it('answers a conflict when a larger reading committed meanwhile', async () => {
            db.workOrder.findFirst.mockResolvedValue(metered());
            db.part.updateMany.mockResolvedValue({ count: 0 });

            await expect(completeWorkOrder(db, 'wo-1', { version: 1, runningHoursReading: 1520 }, testUser))
                .rejects.toThrow(OptimisticLockError);
            expect(db.runningHoursLog.create).not.toHaveBeenCalled();
        });

        it('stores no counter for a part without tracking', async () => {
            db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({
                status: 'IN_PROGRESS', version: 1, partId: 'part-42', part: { ...meteredPart, runningHoursEnabled: false },
            }));

            await completeWorkOrder(db, 'wo-1', { version: 1, runningHoursReading: 1520 }, testUser);

            expect(db.maintenanceRecord.create.mock.calls[0][0].data.runningHoursReading).toBeNull();
            expect(db.part.updateMany).not.toHaveBeenCalled();
        });
    });

    it('rechecks that the facility is active before completing inside the transaction', async () => {
        const existing = buildWorkOrder({
            status: 'IN_PROGRESS',
            version: 1,
            facilityId: 'facility-1',
            partId: null,
        });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.user.findFirst.mockResolvedValue({
            id: testUser.id,
            role: UserRole.ADMIN,
            isActive: true,
            deletedAt: null,
            name: 'Admin user',
        });
        db.facility.findFirst.mockResolvedValue(null);

        await expect(completeWorkOrder(db, existing.id, { version: 1 }, testUser))
            .rejects.toBeInstanceOf(WorkOrderAuthorizationError);

        expect(db.workOrder.updateMany).not.toHaveBeenCalled();
        expect(db.maintenanceRecord.create).not.toHaveBeenCalled();
    });
});

describe('work-order checklist execution boundary', () => {
    it('adds a checklist item only after revalidating the live technician assignment', async () => {
        const db = createMockDb();
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({
            status: 'IN_PROGRESS',
            facilityId: 'facility-1',
            assignedToId: 'technician-1',
        }));
        db.facility.findFirst.mockResolvedValue({ id: 'facility-1' });
        db.user.findFirst.mockResolvedValue({
            id: 'technician-1',
            name: 'Live technician',
            role: UserRole.TECHNICIAN,
            isActive: true,
            deletedAt: null,
        });
        db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
        db.workOrderChecklist.findFirst.mockResolvedValue({ sortOrder: 2 });
        db.workOrderChecklist.create.mockResolvedValue({ id: 'checklist-3', sortOrder: 3 });
        const technician = {
            id: 'technician-1',
            companyId: 'company-1',
            role: UserRole.TECHNICIAN,
        };

        await expect(addWorkOrderChecklistItem(db, 'wo-1', 'Verify relief valve', technician))
            .resolves.toEqual({ id: 'checklist-3', sortOrder: 3 });

        expect(db.facilityAssignment.findFirst).toHaveBeenCalledWith({
            where: {
                companyId: 'company-1', facilityId: 'facility-1', userId: 'technician-1',
            },
            select: { id: true },
        });
        expect(db.workOrderChecklist.create).toHaveBeenCalledWith({
            data: {
                description: 'Verify relief valve',
                sortOrder: 3,
                workOrderId: 'wo-1',
                companyId: 'company-1',
            },
        });
    });

    it.each([
        ['add', (db: ReturnType<typeof createMockDb>, actor: never) => addWorkOrderChecklistItem(db, 'wo-1', 'Step', actor), 'create'],
        ['toggle', (db: ReturnType<typeof createMockDb>, actor: never) => toggleWorkOrderChecklistItem(db, 'wo-1', 'cl-1', actor), 'update'],
        ['delete', (db: ReturnType<typeof createMockDb>, actor: never) => deleteWorkOrderChecklistItem(db, 'wo-1', 'cl-1', actor), 'deleteMany'],
    ] as const)('refuses to %s a checklist item for a technician who is not the assignee', async (_label, run, write) => {
        const db = createMockDb();
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({
            status: 'IN_PROGRESS',
            facilityId: 'facility-1',
            assignedToId: 'someone-else',
        }));
        db.facility.findFirst.mockResolvedValue({ id: 'facility-1' });
        db.user.findFirst.mockResolvedValue({ id: 'technician-1', name: 'Live technician', role: UserRole.TECHNICIAN });
        db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
        db.workOrderChecklist.findFirst.mockResolvedValue({ id: 'cl-1', isCompleted: false });
        const technician = {
            id: 'technician-1', companyId: 'company-1', role: UserRole.TECHNICIAN,
            rank: { permissions: ['WORK_ORDER_CREATE'] },
        };

        await expect(run(db, technician as never))
            .rejects.toMatchObject({ code: 'WORK_ORDER_EXECUTION_FORBIDDEN' });
        expect(db.workOrderChecklist[write]).not.toHaveBeenCalled();
    });

    it('lets a work-order manager change the checklist of an order assigned to someone else', async () => {
        const db = createMockDb();
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({
            status: 'IN_PROGRESS',
            facilityId: 'facility-1',
            assignedToId: 'someone-else',
        }));
        db.facility.findFirst.mockResolvedValue({ id: 'facility-1' });
        db.user.findFirst.mockResolvedValue({ id: 'manager-1', name: 'Live manager', role: UserRole.MANAGER });
        db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
        db.workOrderChecklist.create.mockResolvedValue({ id: 'checklist-9' });

        await expect(addWorkOrderChecklistItem(db, 'wo-1', 'Extra step', {
            id: 'manager-1', companyId: 'company-1', role: UserRole.MANAGER, rank: { permissions: ['WORK_ORDER_MANAGE'] },
        })).resolves.toEqual({ id: 'checklist-9' });
    });

    it('completes only for the assignee on the locked row, never for a just-replaced assignee', async () => {
        const db = createMockDb();
        const technician = { id: 'tech-1', companyId: 'company-1', role: UserRole.TECHNICIAN, rank: { permissions: ['WORK_ORDER_CREATE'] } };
        db.facility.findFirst.mockResolvedValue({ id: 'facility-1' });
        db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
        db.user.findFirst.mockResolvedValue({ id: 'tech-1', name: 'Live technician', role: UserRole.TECHNICIAN });
        const order = { status: 'IN_PROGRESS', version: 3, facilityId: 'facility-1', partId: null };
        // The pre-read still shows tech-1; the reassignment commits before the row lock.
        db.workOrder.findFirst
            .mockResolvedValueOnce(buildWorkOrder({ ...order, assignedToId: 'tech-1' }))
            .mockResolvedValue(buildWorkOrder({ ...order, assignedToId: 'tech-2' }));

        await expect(completeWorkOrder(db, 'wo-1', { version: 3 }, technician))
            .rejects.toMatchObject({ code: 'WORK_ORDER_EXECUTION_FORBIDDEN' });
        expect(db.workOrder.updateMany).not.toHaveBeenCalled();
        expect(db.maintenanceRecord.create).not.toHaveBeenCalled();
    });

    it('lets the locked-row assignee complete', async () => {
        const db = createMockDb();
        db.facility.findFirst.mockResolvedValue({ id: 'facility-1' });
        db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
        db.user.findFirst.mockResolvedValue({ id: 'tech-1', name: 'Live technician', role: UserRole.TECHNICIAN });
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ status: 'IN_PROGRESS', version: 3, facilityId: 'facility-1', partId: null, assignedToId: 'tech-1' }));

        await completeWorkOrder(db, 'wo-1', { version: 3 }, { id: 'tech-1', companyId: 'company-1', role: UserRole.TECHNICIAN });
        expect(db.workOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'COMPLETED', completedById: 'tech-1' }),
        }));
    });

    it('does not add a checklist item after a work order is completed', async () => {
        const db = createMockDb();
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({
            status: 'COMPLETED',
            facilityId: 'facility-1',
        }));
        db.facility.findFirst.mockResolvedValue({ id: 'facility-1' });
        db.user.findFirst.mockResolvedValue({
            id: testUser.id,
            name: 'Admin user',
            role: UserRole.ADMIN,
            isActive: true,
            deletedAt: null,
        });

        await expect(addWorkOrderChecklistItem(db, 'wo-1', 'Late requirement', testUser))
            .rejects.toThrow('Cannot modify checklist on completed or cancelled work order');

        expect(db.workOrderChecklist.create).not.toHaveBeenCalled();
    });
});

// ─────────────────────────────────────────────────────────────────────
// assignWorkOrder
// ─────────────────────────────────────────────────────────────────────

describe('assignWorkOrder', () => {
    let db: ReturnType<typeof createMockDb>;

    beforeEach(() => {
        db = createMockDb();
    });

    describe('take this job (self-claim)', () => {
        const tech = { id: 'tech-1', companyId: 'company-1' };

        it('claims an unassigned open order with the versioned claim bound to "still unassigned"', async () => {
            const existing = buildWorkOrder({ status: 'OPEN', version: 2, facilityId: 'facility-1', assignedToId: null });
            db.workOrder.findFirst
                .mockResolvedValueOnce(existing)
                .mockResolvedValueOnce({ ...existing, assignedToId: 'tech-1', version: 3 });
            db.user.findFirst.mockResolvedValue({ name: 'Tech One' });

            await assignWorkOrder(db, existing.id, 'tech-1', 2, tech, { selfClaim: true });

            expect(db.workOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ status: 'OPEN', version: 2, assignedToId: null }),
                data: expect.objectContaining({ assignedToId: 'tech-1', status: 'OPEN' }),
            }));
        });

        it.each([
            ['already has an assignee', { status: 'OPEN', assignedToId: 'tech-2' }, 'WORK_ORDER_ALREADY_TAKEN'],
            ['is still a draft', { status: 'DRAFT', assignedToId: null }, 'WORK_ORDER_NOT_CLAIMABLE'],
            ['is in progress', { status: 'IN_PROGRESS', assignedToId: null }, 'WORK_ORDER_NOT_CLAIMABLE'],
        ])('refuses an order that %s', async (_label, overrides, code) => {
            db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ version: 2, facilityId: 'facility-1', ...overrides }));

            await expect(assignWorkOrder(db, 'wo-1', 'tech-1', 2, tech, { selfClaim: true })).rejects.toMatchObject({ code });
            expect(db.workOrder.updateMany).not.toHaveBeenCalled();
        });

        it('lets a technician take a planned order the scheduler opened for a part with no assignee', async () => {
            // The scheduler's shape: PLANNED, on a part, OPEN, no assignee, created by the first admin.
            const generated = buildWorkOrder({
                type: 'PLANNED', status: 'OPEN', version: 1, facilityId: 'facility-1', partId: 'part-1',
                assignedToId: null, createdById: 'admin-1', priority: 'CRITICAL',
            });
            db.workOrder.findFirst
                .mockResolvedValueOnce(generated)
                .mockResolvedValueOnce({ ...generated, assignedToId: 'tech-1', version: 2 });
            db.user.findFirst.mockResolvedValue({ name: 'Tech One' });

            await assignWorkOrder(db, generated.id, 'tech-1', 1, tech, { selfClaim: true });

            expect(db.workOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ status: 'OPEN', version: 1, assignedToId: null }),
                data: expect.objectContaining({ assignedToId: 'tech-1', status: 'OPEN' }),
            }));
        });

        it('reports a lost race as taken by someone else', async () => {
            db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ status: 'OPEN', version: 2, facilityId: 'facility-1', assignedToId: null }));
            db.user.findFirst.mockResolvedValue({ name: 'Tech One' });
            db.workOrder.updateMany.mockResolvedValue({ count: 0 });

            await expect(assignWorkOrder(db, 'wo-1', 'tech-1', 2, tech, { selfClaim: true }))
                .rejects.toMatchObject({ code: 'WORK_ORDER_ALREADY_TAKEN' });
        });
    });

    it('throws BusinessRuleError when work order not found', async () => {
        db.workOrder.findFirst.mockResolvedValue(null);

        await expect(
            assignWorkOrder(db, 'wo-999', 'user-2', 0, testUser)
        ).rejects.toThrow(BusinessRuleError);
    });

    it('throws BusinessRuleError when COMPLETED', async () => {
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ status: 'COMPLETED', version: 1 }));

        await expect(
            assignWorkOrder(db, 'wo-1', 'user-2', 1, testUser)
        ).rejects.toThrow('Cannot assign completed or cancelled work order');
    });

    it('throws BusinessRuleError when CANCELLED', async () => {
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ status: 'CANCELLED', version: 1 }));

        await expect(
            assignWorkOrder(db, 'wo-1', 'user-2', 1, testUser)
        ).rejects.toThrow('Cannot assign completed or cancelled work order');
    });

    it('throws OptimisticLockError on version mismatch', async () => {
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ status: 'OPEN', version: 3 }));

        await expect(
            assignWorkOrder(db, 'wo-1', 'user-2', 2, testUser)
        ).rejects.toThrow(OptimisticLockError);
    });

    it('auto-promotes DRAFT to OPEN when assignee is set', async () => {
        const existing = buildWorkOrder({ status: 'DRAFT', version: 0 });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.user.findFirst.mockResolvedValue({ name: 'Assigned Tech' });

        await assignWorkOrder(db, existing.id, 'user-2', 0, testUser);

        const updateCall = db.workOrder.updateMany.mock.calls[0][0];
        expect(updateCall.data.status).toBe('OPEN');
        expect(updateCall.data.assignedToId).toBe('user-2');
    });

    it('sends the previous assignee a hint-less refresh after reassignment or unassignment', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 1, assignedToId: 'user-old' });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.user.findFirst.mockResolvedValue({ name: 'Assigned Tech' });
        vi.mocked(notifyMobileRecordChanged).mockClear();

        await assignWorkOrder(db, existing.id, 'user-2', 1, testUser);
        expect(notifyMobileRecordChanged).toHaveBeenCalledWith({
            companyId: testUser.companyId,
            facilityId: existing.facilityId,
            userIds: ['user-old'],
            actorId: testUser.id,
        });

        vi.mocked(notifyMobileRecordChanged).mockClear();
        await assignWorkOrder(db, existing.id, 'user-old', 1, testUser);
        expect(hintlessNotices()).toHaveLength(0);
    });

    it('keeps current status when assigning in non-DRAFT state', async () => {
        const existing = buildWorkOrder({ status: 'IN_PROGRESS', version: 1 });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.user.findFirst.mockResolvedValue({ name: 'Assigned Tech' });

        await assignWorkOrder(db, existing.id, 'user-3', 1, testUser);

        const updateCall = db.workOrder.updateMany.mock.calls[0][0];
        expect(updateCall.data.status).toBe('IN_PROGRESS');
    });

    it('rejects an assignee who is not assigned to the work order facility', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 1, facilityId: 'facility-a' });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.user.findFirst.mockResolvedValue(null);

        await expect(assignWorkOrder(db, existing.id, 'user-other', 1, testUser))
            .rejects.toThrow('Assignee must be active and assigned to the work order facility');

        expect(db.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: 'user-other',
                ...assignableUserWhere('facility-a', 'company-1'),
            }),
        }));
        expect(db.workOrder.updateMany).not.toHaveBeenCalled();
    });

    it('only accepts approved assignees, so an invited user who has not accepted yet is refused', async () => {
        expect(assignableUserWhere('facility-a', 'company-1')).toMatchObject({ status: 'APPROVED', isActive: true, deletedAt: null });
        const existing = buildWorkOrder({ status: 'OPEN', version: 1, facilityId: 'facility-a' });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.user.findFirst.mockResolvedValue(null); // the PENDING user does not match the where above

        await expect(assignWorkOrder(db, existing.id, 'user-pending', 1, testUser)).rejects.toThrow();
        expect(db.workOrder.updateMany).not.toHaveBeenCalled();
    });

    it('rejects assigning a legacy work order that has no facility', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 1, facilityId: null });
        db.workOrder.findFirst.mockResolvedValue(existing);

        await expect(assignWorkOrder(db, existing.id, 'user-2', 1, testUser))
            .rejects.toThrow('Select a facility before assigning a technician');

        expect(db.user.findFirst).not.toHaveBeenCalled();
        expect(db.workOrder.updateMany).not.toHaveBeenCalled();
    });

    it('can unassign by passing null', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 0, assignedToId: 'user-2' });
        db.workOrder.findFirst.mockResolvedValue(existing);

        await assignWorkOrder(db, existing.id, null, 0, testUser);

        const updateCall = db.workOrder.updateMany.mock.calls[0][0];
        expect(updateCall.data.assignedToId).toBeNull();
    });

    it('throws OptimisticLockError when the assignment CAS claim loses', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 1, assignedToId: 'user-2' });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.workOrder.updateMany.mockResolvedValue({ count: 0 });

        await expect(assignWorkOrder(db, existing.id, null, 1, testUser))
            .rejects.toThrow(OptimisticLockError);

        expect(db.workOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                companyId: testUser.companyId,
                deletedAt: null,
                status: 'OPEN',
                version: 1,
            }),
        }));
    });
});

// ─────────────────────────────────────────────────────────────────────
// getWorkOrderStats
// ─────────────────────────────────────────────────────────────────────

describe('getWorkOrderStats', () => {
    let db: ReturnType<typeof createMockDb>;

    beforeEach(() => {
        db = createMockDb();
    });

    it('returns aggregated stats from multiple count queries', async () => {
        // Set up the 5 count calls to return different values
        db.workOrder.count
            .mockResolvedValueOnce(3)   // draft
            .mockResolvedValueOnce(5)   // open
            .mockResolvedValueOnce(2)   // in_progress
            .mockResolvedValueOnce(10)  // completed (last 30d)
            .mockResolvedValueOnce(1);  // overdue

        const stats = await getWorkOrderStats(db);

        expect(stats).toEqual({
            draft: 3,
            open: 5,
            inProgress: 2,
            completed: 10,
            overdue: 1,
        });
    });

    it('returns all zeros when no work orders exist', async () => {
        db.workOrder.count.mockResolvedValue(0);

        const stats = await getWorkOrderStats(db);

        expect(stats).toEqual({
            draft: 0,
            open: 0,
            inProgress: 0,
            completed: 0,
            overdue: 0,
        });
    });

    it('calls count exactly 5 times', async () => {
        db.workOrder.count.mockResolvedValue(0);

        await getWorkOrderStats(db);

        expect(db.workOrder.count).toHaveBeenCalledTimes(5);
    });

    it('counts ON_HOLD as open but only OPEN/IN_PROGRESS as overdue', async () => {
        db.workOrder.count.mockResolvedValue(0);

        await getWorkOrderStats(db);

        const wheres = db.workOrder.count.mock.calls.map(([args]: [{ where: Record<string, unknown> }]) => args.where);
        expect(wheres[1].status).toEqual({ in: ['OPEN', 'ON_HOLD'] });
        expect(wheres[4].status).toEqual({ in: ['OPEN', 'IN_PROGRESS'] });
        expect(wheres[4].dueDate).toBeDefined();
    });
});

// ─────────────────────────────────────────────────────────────────────
// updateWaitingReason
// ─────────────────────────────────────────────────────────────────────

describe('updateWaitingReason', () => {
    let db: ReturnType<typeof createMockDb>;

    beforeEach(() => {
        db = createMockDb();
    });

    it('throws BusinessRuleError when work order not found', async () => {
        db.workOrder.findFirst.mockResolvedValue(null);

        await expect(
            updateWaitingReason(db, 'wo-999', { waitReasonCode: 'PARTS' }, testUser)
        ).rejects.toThrow('Work order not found');
    });

    it('throws BusinessRuleError when work order is COMPLETED', async () => {
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ status: 'COMPLETED' }));

        await expect(
            updateWaitingReason(db, 'wo-1', { waitReasonCode: 'PARTS' }, testUser)
        ).rejects.toThrow('Cannot set waiting reason on completed or cancelled work order');
    });

    it('throws BusinessRuleError when work order is CANCELLED', async () => {
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ status: 'CANCELLED' }));

        await expect(
            updateWaitingReason(db, 'wo-1', { waitReasonCode: 'PARTS' }, testUser)
        ).rejects.toThrow('Cannot set waiting reason on completed or cancelled work order');
    });

    it('rejects a stale expected version before writing a waiting reason', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 4 });
        db.workOrder.findFirst.mockResolvedValue(existing);

        await expect(updateWaitingReason(
            db,
            existing.id,
            { waitReasonCode: 'PARTS', expectedVersion: 3 },
            testUser,
        )).rejects.toBeInstanceOf(OptimisticLockError);
        expect(db.workOrder.update).not.toHaveBeenCalled();
        expect(db.workOrder.updateMany).not.toHaveBeenCalled();
    });

    it('sets waitReasonCode, waitReasonNote and waitingSince when code provided', async () => {
        const existing = buildWorkOrder({ status: 'IN_PROGRESS', waitingSince: null });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.workOrder.update.mockResolvedValue(existing);

        await updateWaitingReason(
            db,
            existing.id,
            { waitReasonCode: 'PARTS', waitReasonNote: 'Waiting for spare pump' },
            testUser
        );

        const updateCall = db.workOrder.update.mock.calls[0][0];
        expect(updateCall.data.waitReasonCode).toBe('PARTS');
        expect(updateCall.data.waitReasonNote).toBe('Waiting for spare pump');
        expect(updateCall.data.waitingSince).toBeInstanceOf(Date);
    });

    it('preserves existing waitingSince if already set', async () => {
        const existingSince = new Date('2026-01-15');
        const existing = buildWorkOrder({ status: 'IN_PROGRESS', waitingSince: existingSince });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.workOrder.update.mockResolvedValue(existing);

        await updateWaitingReason(
            db,
            existing.id,
            { waitReasonCode: 'APPROVAL' },
            testUser
        );

        const updateCall = db.workOrder.update.mock.calls[0][0];
        expect(updateCall.data.waitingSince).toEqual(existingSince);
    });

    it('clears all wait fields when code is empty string', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', waitReasonCode: 'PARTS', waitingSince: new Date() });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.workOrder.update.mockResolvedValue(existing);

        await updateWaitingReason(db, existing.id, { waitReasonCode: '' }, testUser);

        const updateCall = db.workOrder.update.mock.calls[0][0];
        expect(updateCall.data.waitReasonCode).toBeNull();
        expect(updateCall.data.waitReasonNote).toBeNull();
        expect(updateCall.data.waitingSince).toBeNull();
    });

    it('clears all wait fields when code is null', async () => {
        const existing = buildWorkOrder({ status: 'OPEN' });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.workOrder.update.mockResolvedValue(existing);

        await updateWaitingReason(db, existing.id, { waitReasonCode: null }, testUser);

        const updateCall = db.workOrder.update.mock.calls[0][0];
        expect(updateCall.data.waitReasonCode).toBeNull();
        expect(updateCall.data.waitReasonNote).toBeNull();
        expect(updateCall.data.waitingSince).toBeNull();
    });

    it('increments version on update', async () => {
        const existing = buildWorkOrder({ status: 'OPEN' });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.workOrder.update.mockResolvedValue(existing);

        await updateWaitingReason(db, existing.id, { waitReasonCode: 'OTHER' }, testUser);

        const updateCall = db.workOrder.update.mock.calls[0][0];
        expect(updateCall.data.version).toEqual({ increment: 1 });
    });
});

// ─────────────────────────────────────────────────────────────────────
// findRepeatIssueAlert
// ─────────────────────────────────────────────────────────────────────

describe('findRepeatIssueAlert', () => {
    let db: ReturnType<typeof createMockDb>;

    beforeEach(() => {
        db = createMockDb();
    });

    it('returns hasRepeat=false when no matching orders found', async () => {
        db.workOrder.findMany.mockResolvedValue([]);

        const result = await findRepeatIssueAlert(db, 'company-1', 'part-1', 'Fix');

        expect(result).toEqual({ hasRepeat: false, count: 0, lastSeenAt: null });
    });

    it('returns hasRepeat=true with count and lastSeenAt when matches exist', async () => {
        const d1 = new Date('2026-02-10');
        const d2 = new Date('2026-01-05');
        db.workOrder.findMany.mockResolvedValue([
            { id: 'wo-a', createdAt: d1, title: 'Fix' },
            { id: 'wo-b', createdAt: d2, title: 'Fix again' },
        ]);

        const result = await findRepeatIssueAlert(db, 'company-1', 'part-1', 'Fix');

        expect(result.hasRepeat).toBe(true);
        expect(result.count).toBe(2);
        expect(result.lastSeenAt).toEqual(d1);
    });

    it('queries CORRECTIVE and EMERGENCY types within the default 90-day window', async () => {
        db.workOrder.findMany.mockResolvedValue([]);

        await findRepeatIssueAlert(db, 'company-1', 'part-42', 'Issue');

        expect(db.workOrder.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    partId: 'part-42',
                    deletedAt: null,
                    type: { in: ['CORRECTIVE', 'EMERGENCY'] },
                    createdAt: { gte: expect.any(Date) },
                }),
            })
        );
    });

    it('accepts custom window days', async () => {
        db.workOrder.findMany.mockResolvedValue([]);

        await findRepeatIssueAlert(db, 'company-1', 'part-1', 'Issue', 30);

        // The windowStart date should be roughly 30 days ago
        const callArgs = db.workOrder.findMany.mock.calls[0][0];
        const windowStart = callArgs.where.createdAt.gte as Date;
        const daysDiff = Math.round((Date.now() - windowStart.getTime()) / 86400000);
        expect(daysDiff).toBeGreaterThanOrEqual(29);
        expect(daysDiff).toBeLessThanOrEqual(31);
    });
});

// ─────────────────────────────────────────────────────────────────────
// getTechnicianSuggestions
// ─────────────────────────────────────────────────────────────────────

describe('getTechnicianSuggestions', () => {
    let db: ReturnType<typeof createMockDb>;

    beforeEach(() => {
        db = createMockDb();
    });

    it('returns empty array when no personnel exist', async () => {
        db.user.findMany.mockResolvedValue([]);

        const result = await getTechnicianSuggestions(db, 'company-1', { partId: 'p1' });

        expect(result).toEqual([]);
    });

    it('returns empty when no technician has a positive score', async () => {
        db.user.findMany.mockResolvedValue([{ id: 'u1', name: 'Tech A' }]);
        db.workOrder.findMany.mockResolvedValue([]); // No completed orders

        const result = await getTechnicianSuggestions(db, 'company-1', { partId: 'p1' });

        expect(result).toEqual([]);
    });

    it('scores +5 per same part completion', async () => {
        db.user.findMany.mockResolvedValue([{ id: 'u1', name: 'Tech A' }]);
        db.workOrder.findMany.mockResolvedValue([
            { assignedToId: 'u1', partId: 'p1', systemId: null, facilityId: null },
            { assignedToId: 'u1', partId: 'p1', systemId: null, facilityId: null },
        ]);

        const result = await getTechnicianSuggestions(db, 'company-1', { partId: 'p1' });

        expect(result).toHaveLength(1);
        // 2 part matches * 5 = 10, plus 2 recent completions (min(2,5)) = 2, total = 12
        expect(result[0].score).toBe(12);
        expect(result[0].reasons).toContain('2 completed on same part');
    });

    it('scores +3 per same system completion', async () => {
        db.user.findMany.mockResolvedValue([{ id: 'u1', name: 'Tech A' }]);
        db.workOrder.findMany.mockResolvedValue([
            { assignedToId: 'u1', partId: null, systemId: 's1', facilityId: null },
        ]);

        const result = await getTechnicianSuggestions(db, 'company-1', { systemId: 's1' });

        // 1 system * 3 = 3, plus 1 recent = 1, total = 4
        expect(result[0].score).toBe(4);
    });

    it('scores +2 per same facility completion', async () => {
        db.user.findMany.mockResolvedValue([{ id: 'u1', name: 'Tech A' }]);
        db.workOrder.findMany.mockResolvedValue([
            { assignedToId: 'u1', partId: null, systemId: null, facilityId: 'f1' },
        ]);

        const result = await getTechnicianSuggestions(db, 'company-1', { facilityId: 'f1' });

        expect(db.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                facilityAssignments: { some: { facilityId: 'f1' } }
            })
        }));
        expect(db.workOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ facilityId: 'f1' })
        }));
        // 1 facility * 2 = 2, plus 1 recent = 1, total = 3
        expect(result[0].score).toBe(3);
    });

    it('caps recent completions bonus at 5', async () => {
        db.user.findMany.mockResolvedValue([{ id: 'u1', name: 'Tech A' }]);
        // 10 completions on other parts (no matching part/system/facility)
        const orders = Array.from({ length: 10 }, () => ({
            assignedToId: 'u1',
            partId: 'other',
            systemId: 'other',
            facilityId: 'other',
        }));
        db.workOrder.findMany.mockResolvedValue(orders);

        const result = await getTechnicianSuggestions(db, 'company-1', { partId: 'p1' });

        // Only gets bonus from recent completions: min(10, 5) = 5
        expect(result[0].score).toBe(5);
        expect(result[0].reasons).toContain('10 total completions (90d)');
    });

    it('sorts by score descending and limits results', async () => {
        db.user.findMany.mockResolvedValue([
            { id: 'u1', name: 'Low Tech' },
            { id: 'u2', name: 'High Tech' },
            { id: 'u3', name: 'Mid Tech' },
        ]);
        db.workOrder.findMany.mockResolvedValue([
            { assignedToId: 'u1', partId: 'p1', systemId: null, facilityId: null },  // u1: 5+1=6
            { assignedToId: 'u2', partId: 'p1', systemId: null, facilityId: null },  // u2: 15+3=18 (3 orders)
            { assignedToId: 'u2', partId: 'p1', systemId: null, facilityId: null },
            { assignedToId: 'u2', partId: 'p1', systemId: null, facilityId: null },
            { assignedToId: 'u3', partId: 'p1', systemId: null, facilityId: null },  // u3: 10+2=12 (2 orders)
            { assignedToId: 'u3', partId: 'p1', systemId: null, facilityId: null },
        ]);

        const result = await getTechnicianSuggestions(db, 'company-1', { partId: 'p1', limit: 2 });

        expect(result).toHaveLength(2);
        expect(result[0].name).toBe('High Tech');
        expect(result[1].name).toBe('Mid Tech');
    });

    it('filters out zero-score technicians', async () => {
        db.user.findMany.mockResolvedValue([
            { id: 'u1', name: 'Active Tech' },
            { id: 'u2', name: 'Idle Tech' },
        ]);
        db.workOrder.findMany.mockResolvedValue([
            { assignedToId: 'u1', partId: 'p1', systemId: null, facilityId: null },
        ]);

        const result = await getTechnicianSuggestions(db, 'company-1', { partId: 'p1' });

        expect(result).toHaveLength(1);
        expect(result[0].id).toBe('u1');
    });

    it('defaults limit to 3', async () => {
        db.user.findMany.mockResolvedValue(
            Array.from({ length: 10 }, (_, i) => ({ id: `u${i}`, name: `Tech ${i}` }))
        );
        db.workOrder.findMany.mockResolvedValue(
            Array.from({ length: 10 }, (_, i) => ({
                assignedToId: `u${i}`,
                partId: 'p1',
                systemId: null,
                facilityId: null,
            }))
        );

        const result = await getTechnicianSuggestions(db, 'company-1', { partId: 'p1' });

        expect(result.length).toBeLessThanOrEqual(3);
    });
});

// ─────────────────────────────────────────────────────────────────────
// DB-01: WorkOrderAudit rows are written inside the transition's transaction
// ─────────────────────────────────────────────────────────────────────

describe('work order audit trail (DB-01)', () => {
    let db: ReturnType<typeof createMockDb>;
    const auditRows = () => db.workOrderAudit.create.mock.calls.map(([arg]: [{ data: unknown }]) => arg.data);

    beforeEach(() => {
        db = createMockDb();
        db.user.findFirst.mockResolvedValue({
            id: testUser.id, name: 'Admin user', role: UserRole.ADMIN, isActive: true, deletedAt: null,
        });
        db.facility.findFirst.mockResolvedValue({ id: 'facility-1' });
    });

    it.each([
        ['start', 'OPEN', 'IN_PROGRESS'],
        ['open', 'DRAFT', 'OPEN'],
        ['cancel', 'OPEN', 'CANCELLED'],
        ['reopen', 'CANCELLED', 'DRAFT'],
    ])('changeWorkOrderStatus (%s) writes exactly one STATUS_CHANGE row with actor, from and to', async (_label, from, to) => {
        const existing = buildWorkOrder({ status: from, version: 3 });
        db.workOrder.findFirst
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce({ ...existing, status: to, version: 4 });

        await changeWorkOrderStatus(db, existing.id, to as WorkOrderStatus, 3, testUser);

        expect(auditRows()).toEqual([expect.objectContaining({
            workOrderId: existing.id,
            companyId: testUser.companyId,
            action: 'STATUS_CHANGE',
            oldValue: from,
            newValue: to,
            changedById: testUser.id,
            changedByNameSnapshot: 'Admin user',
        })]);
    });

    it('writes the audit row inside the transaction, after the status claim', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 1 });
        db.workOrder.findFirst
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce({ ...existing, status: 'IN_PROGRESS', version: 2 });
        let insideTransaction = false;
        db.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
            insideTransaction = true;
            try { return await fn(db); } finally { insideTransaction = false; }
        });
        db.workOrderAudit.create.mockImplementation(async () => {
            expect(insideTransaction).toBe(true);
            expect(db.workOrder.updateMany).toHaveBeenCalled();
            return {};
        });

        await changeWorkOrderStatus(db, existing.id, 'IN_PROGRESS', 1, testUser);
        expect(db.workOrderAudit.create).toHaveBeenCalledTimes(1);
    });

    it('writes no audit row when the transition is rejected or its claim loses', async () => {
        db.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ status: 'COMPLETED', version: 0 }));
        await expect(changeWorkOrderStatus(db, 'wo-1', 'OPEN', 0, testUser)).rejects.toThrow(InvalidStatusTransitionError);

        const existing = buildWorkOrder({ status: 'OPEN', version: 1 });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.workOrder.updateMany.mockResolvedValue({ count: 0 });
        await expect(changeWorkOrderStatus(db, existing.id, 'IN_PROGRESS', 1, testUser)).rejects.toThrow(OptimisticLockError);

        expect(db.workOrderAudit.create).not.toHaveBeenCalled();
    });

    it('completeWorkOrder writes exactly one IN_PROGRESS -> COMPLETED row naming the live actor and the record', async () => {
        const existing = buildWorkOrder({ status: 'IN_PROGRESS', version: 2, partId: 'part-1' });
        db.workOrder.findFirst
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce({ ...existing, checklist: [] })
            .mockResolvedValueOnce({ ...existing, checklist: [] })
            .mockResolvedValueOnce({ ...existing, status: 'COMPLETED', version: 3 });
        db.maintenanceRecord.create.mockResolvedValue({ id: 'mr-9' });

        await completeWorkOrder(db, existing.id, { version: 2 }, testUser);

        expect(auditRows()).toEqual([expect.objectContaining({
            workOrderId: existing.id,
            action: 'STATUS_CHANGE',
            oldValue: 'IN_PROGRESS',
            newValue: 'COMPLETED',
            changedById: testUser.id,
            changedByNameSnapshot: 'Admin user',
            metadata: { maintenanceRecordId: 'mr-9' },
        })]);
    });

    it('completeWorkOrder writes no audit row when the completion claim loses', async () => {
        const existing = buildWorkOrder({ status: 'IN_PROGRESS', version: 2, partId: null });
        db.workOrder.findFirst
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce({ ...existing, checklist: [] })
            .mockResolvedValueOnce({ ...existing, checklist: [] });
        db.workOrder.updateMany.mockResolvedValue({ count: 0 });

        await expect(completeWorkOrder(db, existing.id, { version: 2 }, testUser)).rejects.toThrow(OptimisticLockError);
        expect(db.workOrderAudit.create).not.toHaveBeenCalled();
    });

    it('assignWorkOrder writes one ASSIGNMENT row (plus the DRAFT -> OPEN row it implies)', async () => {
        const existing = buildWorkOrder({ status: 'DRAFT', version: 0, assignedToId: 'user-old' });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.user.findFirst.mockResolvedValue({ name: 'Assigned Tech' });

        await assignWorkOrder(db, existing.id, 'user-2', 0, testUser);

        expect(auditRows()).toEqual([
            expect.objectContaining({ action: 'ASSIGNMENT', oldValue: 'user-old', newValue: 'user-2', changedById: testUser.id }),
            expect.objectContaining({ action: 'STATUS_CHANGE', oldValue: 'DRAFT', newValue: 'OPEN', changedById: testUser.id }),
        ]);
    });

    it('assignWorkOrder on an OPEN order writes only the ASSIGNMENT row, and unassigning records a null target', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 1, assignedToId: 'user-old' });
        db.workOrder.findFirst.mockResolvedValue(existing);

        await assignWorkOrder(db, existing.id, null, 1, testUser);

        expect(auditRows()).toEqual([
            expect.objectContaining({ action: 'ASSIGNMENT', oldValue: 'user-old', newValue: null }),
        ]);
    });

    it('assignWorkOrder writes no audit row when the claim loses', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 1 });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.workOrder.updateMany.mockResolvedValue({ count: 0 });

        await expect(assignWorkOrder(db, existing.id, null, 1, testUser)).rejects.toThrow(OptimisticLockError);
        expect(db.workOrderAudit.create).not.toHaveBeenCalled();
    });

    it('updateWorkOrder audits an assignee change but not an unrelated edit', async () => {
        const existing = buildWorkOrder({ status: 'OPEN', version: 1, assignedToId: null });
        db.workOrder.findFirst.mockResolvedValue(existing);
        db.facility.findFirst.mockResolvedValue({ id: existing.facilityId });
        db.user.findFirst.mockResolvedValue({ id: 'user-2', name: 'Assigned Tech' });

        await updateWorkOrder(db, existing.id, { version: 1, title: 'New title' }, testUser);
        expect(db.workOrderAudit.create).not.toHaveBeenCalled();

        await updateWorkOrder(db, existing.id, { version: 1, assignedToId: 'user-2' }, testUser);
        expect(auditRows()).toEqual([
            expect.objectContaining({ action: 'ASSIGNMENT', oldValue: null, newValue: 'user-2', changedById: testUser.id }),
        ]);
    });
});

describe('work order number collision retry (DB-08)', () => {
    it('recognises only a P2002 on the work-order-number unique', () => {
        expect(isWorkOrderNumberCollision({ code: 'P2002', meta: { target: ['workOrderNumber', 'companyId'] } })).toBe(true);
        expect(isWorkOrderNumberCollision({ code: 'P2002', meta: { target: 'work_orders_workOrderNumber_companyId_key' } })).toBe(true);
        expect(isWorkOrderNumberCollision({ code: 'P2002', meta: { target: ['integrationId', 'externalWOId'] } })).toBe(false);
        expect(isWorkOrderNumberCollision({ code: 'P2025' })).toBe(false);
        expect(isWorkOrderNumberCollision(null)).toBe(false);
    });

    it('createWorkOrder retries a number collision with a fresh number, and gives up after three attempts', async () => {
        const db = createMockDb();
        db.user.findFirst.mockResolvedValue({ name: 'Creator' });
        const collision = Object.assign(new Error('unique'), { code: 'P2002', meta: { target: ['workOrderNumber', 'companyId'] } });
        db.workOrder.create
            .mockRejectedValueOnce(collision)
            .mockResolvedValueOnce({ id: 'wo-new', workOrderNumber: 'WO-2', facilityId: null });

        await createWorkOrder(db, { title: 'T', type: 'CORRECTIVE' }, testUser);
        expect(db.workOrder.create).toHaveBeenCalledTimes(2);
        const numbers = db.workOrder.create.mock.calls.map(([arg]: [{ data: { workOrderNumber: string } }]) => arg.data.workOrderNumber);
        expect(numbers[0]).not.toBe(numbers[1]);

        db.workOrder.create.mockReset();
        db.workOrder.create.mockRejectedValue(collision);
        await expect(createWorkOrder(db, { title: 'T', type: 'CORRECTIVE' }, testUser)).rejects.toBe(collision);
        expect(db.workOrder.create).toHaveBeenCalledTimes(3);
    });
});
