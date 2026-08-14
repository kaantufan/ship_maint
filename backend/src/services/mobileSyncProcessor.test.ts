import { UserRole } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { buildUserAuthorizationVersion } from '../utils/userAuthorizationVersion';
import * as inventoryService from './inventoryService';
import {
    applyMobileOperation,
    createMobileSyncProcessor,
    mobileEntitySerializationKey,
} from './mobileSyncProcessor';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000002';
const FACILITY_ID = '00000000-0000-4000-8000-000000000003';
const ENTITY_ID = '00000000-0000-4000-8000-000000000004';
const actor = { id: USER_ID, companyId: COMPANY_ID, name: 'Crew', role: UserRole.TECHNICIAN };

vi.mock('./inventoryService', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./inventoryService')>();
    return { ...actual, applyLinkedStockDelta: vi.fn() };
});

function operation(operationType: string, payload: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
    return {
        id: 'receipt-id',
        opId: '00000000-0000-4000-8000-000000000010',
        operationType,
        entityType: 'WorkOrder',
        entityId: ENTITY_ID,
        facilityId: FACILITY_ID,
        companyId: COMPANY_ID,
        userId: USER_ID,
        batchId: 'batch-id',
        baseVersion: null,
        payloadHash: 'a'.repeat(64),
        clientTimestamp: new Date('2026-08-12T10:00:00.000Z'),
        dependencyIds: [],
        payload,
        ...overrides,
    };
}

function domainDb(workOrderOverrides: Record<string, unknown> = {}) {
    return {
        workOrder: {
            findFirst: vi.fn().mockResolvedValue({
                id: ENTITY_ID,
                status: 'IN_PROGRESS',
                version: 4,
                facilityId: FACILITY_ID,
                partId: null,
                title: 'Inspect pump',
                description: 'Routine check',
                ...workOrderOverrides,
            }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        maintenanceRecord: { create: vi.fn().mockResolvedValue({ id: 'maintenance-record' }) },
        workOrderChecklist: {
            findFirst: vi.fn().mockResolvedValue({ id: ENTITY_ID, isCompleted: false }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        part: {
            findFirst: vi.fn().mockResolvedValue({ id: ENTITY_ID, version: 4, currentRunningHours: 10, runningHoursEnabled: true }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        runningHoursLog: { create: vi.fn().mockResolvedValue({ id: 'reading-id' }) },
        workOrderComment: { create: vi.fn().mockResolvedValue({ id: 'comment-id', createdAt: new Date('2026-08-12T10:01:00.000Z') }) },
        timeEntry: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: 'time-entry-id' }) },
        mobileAttachmentUpload: {
            findFirst: vi.fn().mockResolvedValue({
                id: 'attachment-id', state: 'AVAILABLE', declaredMimeType: 'image/jpeg', declaredSha256: 'b'.repeat(64), fileName: 'proof.jpg',
            }),
        },
        inventoryCommand: {
            create: vi.fn().mockResolvedValue({ id: 'command-id' }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        inventoryItem: { findFirst: vi.fn().mockResolvedValue({ id: 'inventory-id', name: 'Filter', unit: 'EA', partNumber: 'F-1' }) },
        workOrderMaterialLine: {
            findFirst: vi.fn().mockResolvedValue(null),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            create: vi.fn().mockResolvedValue({ id: 'material-line' }),
        },
    };
}

function authorizationUser(role: UserRole = UserRole.ADMIN) {
    return {
        id: USER_ID,
        companyId: COMPANY_ID,
        email: 'crew@example.com',
        passwordHash: 'hash',
        role,
        invitedById: null,
        rankId: null,
        status: 'APPROVED',
        isActive: true,
        securityVersion: 1,
        emailVerified: true,
        deletedAt: null,
        mobileDeletionRequestedAt: null,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-08-12T09:00:00.000Z'),
        rank: null,
        name: 'Crew',
    };
}

function processorDatabase(options: { operationOverrides?: Record<string, unknown>; transactionError?: unknown; outstanding?: number } = {}) {
    const user = authorizationUser();
    const fingerprint = buildUserAuthorizationVersion(user);
    const stored = operation('COMMENT_APPEND', { content: 'Applied offline' }, {
        id: 'receipt-id',
        deviceId: 'device-id',
        status: 'ACCEPTED',
        availableAt: new Date('2026-08-12T09:00:00.000Z'),
        attemptCount: 1,
        batchOrder: 0,
        batch: { deviceSessionId: 'session-id', authzFingerprint: fingerprint },
        ...options.operationOverrides,
    }) as ReturnType<typeof operation> & { attemptCount: number };
    const domain = domainDb({ status: 'OPEN' });
    const db = {
        ...domain,
        mobileSyncOperation: {
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            findFirst: vi.fn(async (input: unknown) => {
                const select = (input as { select?: Record<string, unknown> })?.select;
                return select?.attemptCount ? { attemptCount: stored.attemptCount } : stored;
            }),
            findMany: vi.fn().mockResolvedValue([stored]),
            count: vi.fn().mockResolvedValue(options.outstanding ?? 0),
        },
        mobileSyncBatch: {
            findFirst: vi.fn().mockResolvedValue({ id: 'batch-id', status: 'ACCEPTED' }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        user: { findFirst: vi.fn().mockResolvedValue(user) },
        company: {
            findFirst: vi.fn().mockResolvedValue({
                id: COMPANY_ID,
                isActive: true,
                status: 'active',
                subscriptionEndDate: null,
                trialEndsAt: null,
                features: {},
            }),
        },
        facility: { findFirst: vi.fn().mockResolvedValue({ id: FACILITY_ID, sector: 'MARITIME', slaEnabled: true }) },
        mobileDevice: { findFirst: vi.fn().mockResolvedValue({ id: 'device-id', sessionId: 'session-id', authzFingerprint: fingerprint }) },
        facilityAssignment: { findFirst: vi.fn().mockResolvedValue({ id: 'assigned' }) },
        activityLog: { create: vi.fn().mockResolvedValue({}) },
        mobileChangeEvent: { create: vi.fn().mockResolvedValue({}) },
        $executeRaw: vi.fn().mockResolvedValue(undefined),
        $queryRaw: vi.fn().mockResolvedValue([{ id: ENTITY_ID, assignedToId: USER_ID, createdById: 'requester-id' }]),
        $transaction: vi.fn(),
    };
    db.$transaction.mockImplementation(async (work: unknown) => {
        if (options.transactionError !== undefined) throw options.transactionError;
        if (typeof work !== 'function') throw new TypeError('transaction callback required');
        return (work as (transaction: typeof db) => Promise<unknown>)(db);
    });
    return { db, stored, fingerprint };
}

describe('mobile durable-sync processor', () => {
    it('builds unambiguous advisory-lock keys across tenant, facility and entity boundaries', () => {
        const first = mobileEntitySerializationKey(operation('COMMENT_APPEND', { content: 'x' }, {
            companyId: 'tenant|a', facilityId: 'facility', entityId: 'entity|one\u0000tail',
        }) as never);
        const collidedDelimiter = mobileEntitySerializationKey(operation('COMMENT_APPEND', { content: 'x' }, {
            companyId: 'tenant', facilityId: 'a|facility', entityId: 'entity|one\u0000tail',
        }) as never);
        const foreignFacility = mobileEntitySerializationKey(operation('COMMENT_APPEND', { content: 'x' }, {
            companyId: 'tenant|a', facilityId: 'facility-other', entityId: 'entity|one\u0000tail',
        }) as never);
        expect(first).not.toBe(collidedDelimiter);
        expect(first).not.toBe(foreignFacility);
        expect(first).not.toContain('\u0000');
    });

    it('rejects entity-type confusion and enforces work-order state CAS inside the facility scope', async () => {
        await expect(applyMobileOperation({} as never, operation('COMMENT_APPEND', {}, { entityType: 'Part' }) as never, actor))
            .rejects.toMatchObject({ state: 'REJECTED', code: 'MOBILE_OPERATION_ENTITY_TYPE_MISMATCH' });

        const tx = {
            workOrder: {
                findFirst: vi.fn().mockResolvedValue({ id: ENTITY_ID, status: 'OPEN', version: 4, facilityId: FACILITY_ID, partId: null }),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
        };
        await expect(applyMobileOperation(tx as never, operation('WORK_ORDER_START', { expectedVersion: 4 }) as never, actor))
            .resolves.toMatchObject({ serverVersion: '5', payload: { status: 'IN_PROGRESS' } });
        expect(tx.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ facilityId: FACILITY_ID, assignedToId: USER_ID }),
        }));
        expect(tx.workOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ facilityId: FACILITY_ID, status: 'OPEN', version: 4 }),
        }));
    });

    it('applies every supported typed domain operation with authoritative CAS and append semantics', async () => {
        const cases = [
            ['WORK_ORDER_PAUSE', { expectedVersion: 4 }, { status: 'IN_PROGRESS' }, { serverVersion: '5' }],
            ['WORK_ORDER_COMPLETION_SUBMIT', { expectedVersion: 4, workDescription: 'Completed', actualHours: 1.5, notes: 'All clear' }, { status: 'IN_PROGRESS', partId: 'part-id' }, { payload: { status: 'COMPLETED' } }],
            ['CHECKLIST_ITEM_CAS', { workOrderId: ENTITY_ID, expectedCompleted: false, newCompleted: true }, {}, { serverVersion: 'completed' }],
            ['MEASUREMENT_APPEND', { expectedVersion: 4, reading: 12, notes: 'Observed' }, {}, { payload: { readingId: 'reading-id' } }],
            ['COMMENT_APPEND', { content: 'Pump inspected' }, {}, { payload: { commentId: 'comment-id' } }],
            ['TIME_ENTRY_APPEND', { startTime: '2026-08-12T09:00:00.000Z', endTime: '2026-08-12T10:00:00.000Z' }, {}, { payload: { timeEntryId: 'time-entry-id' } }],
            ['EVIDENCE_DESCRIPTOR_APPEND', { attachmentId: 'attachment-id', caption: 'Seal' }, {}, { payload: { attachmentId: 'attachment-id' } }],
        ] as const;

        for (const [operationType, payload, workOrderOverrides, expected] of cases) {
            const tx = domainDb(workOrderOverrides);
            const entityType = operationType === 'CHECKLIST_ITEM_CAS'
                ? 'WorkOrderChecklist'
                : operationType === 'MEASUREMENT_APPEND' ? 'Part' : 'WorkOrder';
            await expect(applyMobileOperation(tx as never, operation(operationType, payload, { entityType }) as never, actor))
                .resolves.toMatchObject(expected);
        }

        vi.mocked(inventoryService.applyLinkedStockDelta).mockResolvedValue({
            movementId: 'movement-id', itemId: 'inventory-id', previousStock: '3', newStock: '2', version: 5,
        } as never);
        const inventoryDb = domainDb({ status: 'OPEN' });
        await expect(applyMobileOperation(inventoryDb as never, operation('INVENTORY_CONSUMPTION_APPEND', {
            items: [{ inventoryItemId: 'inventory-id', quantity: '1', expectedVersion: 4 }],
            reason: 'Consumed during repair',
        }) as never, actor)).resolves.toMatchObject({
            serverVersion: 'command-id',
            payload: { movementIds: ['movement-id'] },
        });
        expect(inventoryDb.workOrderMaterialLine.create).toHaveBeenCalledOnce();
    });

    it('rejects invalid payloads, conflicts and unavailable evidence without partial success', async () => {
        const failures: Array<{ type: string; payload: Record<string, unknown>; tx: ReturnType<typeof domainDb>; expected: Record<string, unknown>; entityType?: string }> = [
            { type: 'WORK_ORDER_START', payload: { expectedVersion: 3 }, tx: domainDb({ status: 'OPEN', version: 4 }), expected: { state: 'CONFLICT', code: 'WORK_ORDER_STATE_CONFLICT' } },
            { type: 'WORK_ORDER_START', payload: { expectedVersion: 4, injected: true }, tx: domainDb({ status: 'OPEN' }), expected: { code: 'MOBILE_OPERATION_PAYLOAD_INVALID' } },
            { type: 'CHECKLIST_ITEM_CAS', payload: { workOrderId: ENTITY_ID, expectedCompleted: 'no', newCompleted: true }, tx: domainDb(), expected: { code: 'MOBILE_OPERATION_PAYLOAD_INVALID' }, entityType: 'WorkOrderChecklist' },
            { type: 'MEASUREMENT_APPEND', payload: { expectedVersion: 4, reading: -1 }, tx: domainDb(), expected: { code: 'MOBILE_OPERATION_PAYLOAD_INVALID' }, entityType: 'Part' },
            { type: 'TIME_ENTRY_APPEND', payload: { startTime: 'bad', endTime: 'also-bad' }, tx: domainDb({ status: 'OPEN' }), expected: { code: 'MOBILE_OPERATION_PAYLOAD_INVALID' } },
            { type: 'INVENTORY_CONSUMPTION_APPEND', payload: { items: [] }, tx: domainDb({ status: 'OPEN' }), expected: { code: 'MOBILE_OPERATION_PAYLOAD_INVALID' } },
        ];
        for (const failure of failures) {
            await expect(applyMobileOperation(failure.tx as never, operation(failure.type, failure.payload, {
                entityType: failure.entityType ?? 'WorkOrder',
            }) as never, actor)).rejects.toMatchObject(failure.expected);
        }

        const terminal = domainDb({ status: 'COMPLETED' });
        await expect(applyMobileOperation(terminal as never, operation('TIME_ENTRY_APPEND', {
            startTime: '2026-08-12T09:00:00.000Z', endTime: '2026-08-12T10:00:00.000Z',
        }) as never, actor)).rejects.toMatchObject({ code: 'WORK_ORDER_STATE_CONFLICT' });

        const unavailable = domainDb();
        unavailable.mobileAttachmentUpload.findFirst.mockResolvedValue({
            id: 'attachment-id', state: 'QUARANTINED', declaredMimeType: 'image/jpeg', declaredSha256: 'b'.repeat(64), fileName: 'proof.jpg',
        });
        await expect(applyMobileOperation(unavailable as never, operation('EVIDENCE_DESCRIPTOR_APPEND', {
            attachmentId: 'attachment-id',
        }) as never, actor)).rejects.toMatchObject({ state: 'QUARANTINED', code: 'MOBILE_ATTACHMENT_NOT_CLEARED' });
    });

    it('writes facility, assignee and redacted requester change events', async () => {
        const create = vi.fn().mockResolvedValue({});
        const tx = { mobileChangeEvent: { create } };
        const source = operation('COMMENT_APPEND', { content: 'x' }) as never;
        const result = {
            serverVersion: '7',
            payload: { status: 'IN_PROGRESS', actorId: USER_ID, completedByNameSnapshot: 'Crew' },
        } as never;

        const { writeOperationChangeEvents } = await import('./mobileSyncProcessor');
        await expect(writeOperationChangeEvents(tx as never, source, result, [
            { id: ENTITY_ID, assignedToId: USER_ID, createdById: 'requester-id' },
            { id: 'second', assignedToId: USER_ID, createdById: 'requester-id' },
        ])).resolves.toEqual(expect.any(String));
        expect(create).toHaveBeenCalledTimes(3);
        expect(create).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                audienceType: 'REQUESTER',
                audienceUserId: 'requester-id',
                payload: { status: 'IN_PROGRESS' },
            }),
        }));
    });

    it('quarantines a claimed operation when the facility is no longer active before any domain mutation', async () => {
        const stale = operation('COMMENT_APPEND', { content: 'x' }, {
            batch: { deviceSessionId: 'session-id', authzFingerprint: 'a'.repeat(64) },
            deviceId: 'device-id',
        });
        const updateMany = vi.fn().mockResolvedValue({ count: 1 });
        const findFirst = vi.fn()
            .mockResolvedValueOnce(stale)
            .mockResolvedValueOnce({
                id: stale.id,
                opId: stale.opId,
                userId: stale.userId,
                facilityId: stale.facilityId,
                entityType: stale.entityType,
                entityId: stale.entityId,
                operationType: stale.operationType,
            });
        const db = {
            mobileSyncOperation: { updateMany, findFirst, findMany: vi.fn() },
            user: { findFirst: vi.fn().mockResolvedValue({ id: USER_ID }) },
            company: { findFirst: vi.fn().mockResolvedValue({ id: COMPANY_ID }) },
            facility: { findFirst: vi.fn().mockResolvedValue(null) },
            mobileDevice: { findFirst: vi.fn().mockResolvedValue({ id: 'device-id' }) },
            facilityAssignment: { findFirst: vi.fn() },
            activityLog: { create: vi.fn().mockResolvedValue({}) },
            workOrder: { findFirst: vi.fn() },
            $executeRaw: vi.fn().mockResolvedValue(undefined),
            $transaction: async (work: unknown) => {
                if (typeof work !== 'function') throw new TypeError('transaction callback required');
                return (work as (transaction: typeof db) => Promise<unknown>)(db);
            },
        };
        const processor = createMobileSyncProcessor({ tenantDb: () => db as never, now: () => new Date('2026-08-12T10:00:00.000Z') });

        await expect(processor.processOperation(COMPANY_ID, String(stale.id))).resolves.toEqual({
            state: 'QUARANTINED',
            operationId: stale.id,
        });
        expect(db.facility.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: FACILITY_ID, companyId: COMPANY_ID, isActive: true, deletedAt: null }),
        }));
        expect(db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'QUARANTINED', errorCode: 'MOBILE_AUTHORIZATION_STALE' }),
        }));
    });

    it('does not process a queue race that loses the durable claim compare-and-swap', async () => {
        const updateMany = vi.fn().mockResolvedValue({ count: 0 });
        const db = { mobileSyncOperation: { updateMany } };
        const processor = createMobileSyncProcessor({ tenantDb: () => db as never });
        await expect(processor.processOperation(COMPANY_ID, 'receipt-id')).resolves.toBeNull();
        expect(updateMany).toHaveBeenCalledOnce();
    });

    it('revalidates authorization, serializes the parent and atomically applies a claimed operation', async () => {
        const state = processorDatabase();
        const processor = createMobileSyncProcessor({
            tenantDb: () => state.db as never,
            now: () => new Date('2026-08-12T10:00:00.000Z'),
        });

        await expect(processor.processOperation(COMPANY_ID, 'receipt-id')).resolves.toEqual({
            state: 'APPLIED', opId: state.stored.opId,
        });
        expect(state.db.$queryRaw).toHaveBeenCalledOnce();
        expect(state.db.mobileChangeEvent.create).toHaveBeenCalledTimes(3);
        expect(state.db.mobileSyncOperation.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'APPLIED', serverVersion: expect.any(String) }),
        }));
    });

    it('binds database CDC writes to the server durable operation identity inside the transaction', async () => {
        const state = processorDatabase({
            operationOverrides: {
                operationType: 'WORK_ORDER_START',
                payload: { expectedVersion: 4 },
            },
        });
        const processor = createMobileSyncProcessor({
            tenantDb: () => state.db as never,
            now: () => new Date('2026-08-12T10:00:00.000Z'),
        });

        await expect(processor.processOperation(COMPANY_ID, 'receipt-id')).resolves.toEqual({
            state: 'APPLIED', opId: state.stored.opId,
        });
        expect(state.db.$queryRaw).toHaveBeenCalledTimes(2);
        const contextQuery = state.db.$queryRaw.mock.calls[1]?.[0] as { strings?: readonly string[]; values?: readonly unknown[] };
        expect(contextQuery.strings?.join(' ')).toContain("set_config('neryth.mobile_operation_id'");
        expect(contextQuery.values).toContain('receipt-id');
        expect(state.db.mobileChangeEvent.create).not.toHaveBeenCalled();
        expect(state.db.workOrder.updateMany).toHaveBeenCalledOnce();
    });

    it('records terminal entity confusion and schedules unexpected failures for retry', async () => {
        const mismatch = processorDatabase({ operationOverrides: { entityType: 'Part' } });
        const mismatchProcessor = createMobileSyncProcessor({ tenantDb: () => mismatch.db as never, now: () => new Date('2026-08-12T10:00:00.000Z') });
        await expect(mismatchProcessor.processOperation(COMPANY_ID, 'receipt-id')).resolves.toEqual({ state: 'REJECTED', operationId: 'receipt-id' });
        expect(mismatch.db.activityLog.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ outcome: 'REJECTED', metadata: expect.objectContaining({ errorCode: 'MOBILE_OPERATION_ENTITY_TYPE_MISMATCH' }) }),
        }));

        const retry = processorDatabase({ transactionError: { retryAfter: '5' } });
        const retryProcessor = createMobileSyncProcessor({ tenantDb: () => retry.db as never, now: () => new Date('2026-08-12T10:00:00.000Z'), random: () => 0.5 });
        await expect(retryProcessor.processOperation(COMPANY_ID, 'receipt-id')).resolves.toEqual({ state: 'RETRYABLE', operationId: 'receipt-id' });
        expect(retry.db.mobileSyncOperation.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'RETRYABLE', retryAfterSeconds: 5 }),
        }));
    });

    it('processes a durable batch to completion and reports missing batches', async () => {
        const state = processorDatabase();
        const processor = createMobileSyncProcessor({ tenantDb: () => state.db as never, now: () => new Date('2026-08-12T10:00:00.000Z'), concurrency: 99 });
        await expect(processor.processBatch(COMPANY_ID, 'batch-id')).resolves.toEqual({ processed: 1, outstanding: 0 });
        expect(state.db.mobileSyncBatch.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'COMPLETED' }),
        }));

        const missing = processorDatabase();
        missing.db.mobileSyncBatch.findFirst.mockResolvedValue(null);
        const missingProcessor = createMobileSyncProcessor({ tenantDb: () => missing.db as never });
        await expect(missingProcessor.processBatch(COMPANY_ID, 'missing')).resolves.toEqual({ processed: 0, missing: true });
    });
});
