import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    buildLegacyUserAuthorizationVersion,
    buildUserAuthorizationVersion,
} from '../utils/userAuthorizationVersion';
import * as inventoryService from './inventoryService';
import { notifyMobileRecordChanged } from './mobileDeliveryNotifier';
import { generatePlannedWorkOrderForPart } from '../utils/workOrderScheduler';
import * as accountAuthorityService from './mobileAccountAuthorityService';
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

vi.mock('./mobileDeliveryNotifier', () => ({ notifyMobileRecordChanged: vi.fn() }));
vi.mock('../utils/workOrderScheduler', () => ({ generatePlannedWorkOrderForPart: vi.fn().mockResolvedValue(null) }));

vi.mock('./inventoryService', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./inventoryService')>();
    return { ...actual, applyLinkedStockDelta: vi.fn() };
});

vi.mock('./mobileAccountAuthorityService', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./mobileAccountAuthorityService')>();
    return { ...actual, lockMobileAccountAuthority: vi.fn() };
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
                createdAt: new Date('2026-01-01T00:00:00.000Z'),
                ...workOrderOverrides,
            }),
            findMany: vi.fn().mockResolvedValue([]),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        workOrderAudit: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: 'audit-id' }) },
        maintenanceRecord: { create: vi.fn().mockResolvedValue({ id: 'maintenance-record' }) },
        workOrderChecklist: {
            findFirst: vi.fn().mockResolvedValue({
                id: ENTITY_ID, isCompleted: false, createdAt: new Date('2026-01-01T00:00:00.000Z'),
                workOrder: { id: ENTITY_ID, status: 'IN_PROGRESS', createdAt: new Date('2026-01-01T00:00:00.000Z') },
            }),
            findMany: vi.fn().mockResolvedValue([{ id: ENTITY_ID, description: 'Check seal' }]),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        mobileSyncOperation: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null) },
        part: {
            findFirst: vi.fn().mockResolvedValue({ id: ENTITY_ID, version: 4, currentRunningHours: 10, runningHoursEnabled: true }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        runningHoursLog: { create: vi.fn().mockResolvedValue({ id: 'reading-id' }), findFirst: vi.fn().mockResolvedValue(null) },
        workOrderComment: { create: vi.fn().mockResolvedValue({ id: 'comment-id', createdAt: new Date('2026-08-12T10:01:00.000Z') }) },
        timeEntry: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: 'time-entry-id' }) },
        mobileAttachmentUpload: {
            findFirst: vi.fn().mockResolvedValue({
                id: 'attachment-id', state: 'AVAILABLE', evidenceKind: 'PHOTO',
                declaredMimeType: 'image/jpeg', detectedMimeType: 'image/jpeg',
                declaredSha256: 'b'.repeat(64), observedSha256: 'b'.repeat(64), scannerStatus: 'CLEAN', fileName: 'proof.jpg',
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

function accountAuthority(
    mode: 'FULL' | 'READ_ONLY' | 'BLOCKED' = 'FULL',
    role: UserRole = UserRole.ADMIN,
    features: Record<string, unknown> = {},
) {
    const user = authorizationUser(role);
    return {
        accountAccess: {
            state: mode === 'FULL' ? 'ACTIVE' : mode === 'READ_ONLY' ? 'READ_ONLY_GRACE' : 'SUSPENDED',
            mode,
            dates: {},
            support: {},
            checkoutEnabled: false,
        },
        accountAccessRevision: 'f'.repeat(64),
        databaseNow: new Date('2026-08-12T10:00:00.000Z'),
        graphStatus: 'SCOPED',
        principal: {
            ...user,
            company: {
                id: COMPANY_ID,
                isActive: true,
                status: 'active',
                subscriptionEndDate: null,
                trialEndsAt: null,
                suspendedAt: null,
                subscriptionStartDate: new Date('2026-01-01T00:00:00.000Z'),
                supportEmail: null,
                supportUrl: null,
                features,
                updatedAt: new Date('2026-08-12T09:00:00.000Z'),
                subscription: {
                    id: 'subscription-id',
                    companyId: COMPANY_ID,
                    status: 'ACTIVE',
                    source: 'ADMIN',
                    trialStartedAt: null,
                    trialEndsAt: null,
                    readOnlyEndsAt: null,
                    currentPeriodEnd: null,
                    canceledAt: null,
                    endedAt: null,
                    version: 1,
                    updatedAt: new Date('2026-08-12T09:00:00.000Z'),
                },
                selfServiceEnrollment: null,
            },
        },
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
        batch: {
            id: 'batch-id',
            companyId: COMPANY_ID,
            userId: USER_ID,
            deviceId: 'device-id',
            deviceSessionId: 'session-id',
            facilityId: FACILITY_ID,
            protocolVersion: 2,
            schemaVersion: 1,
            authzFingerprint: fingerprint,
            leaseId: '00000000-0000-4000-8000-000000000099',
            status: 'ACCEPTED',
        },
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
            findFirst: vi.fn().mockResolvedValue({
                id: 'batch-id',
                companyId: COMPANY_ID,
                userId: USER_ID,
                deviceId: 'device-id',
                facilityId: FACILITY_ID,
                authzFingerprint: fingerprint,
                status: 'ACCEPTED',
            }),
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
        $queryRaw: vi.fn(async (query: { strings?: readonly string[] }) => {
            const sql = query.strings?.join(' ') ?? '';
            if (sql.includes('FROM "mobile_devices"')) return [{ id: 'device-id' }];
            if (sql.includes('FROM "facilities"')) return [{ id: FACILITY_ID }];
            if (sql.includes('FROM "facility_assignments"')) return [{ id: 'assigned' }];
            if (sql.includes("set_config('neryth.mobile_operation_id'")) return [{}];
            return [{ id: ENTITY_ID, assignedToId: USER_ID, createdById: 'requester-id' }];
        }),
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
    beforeEach(() => {
        vi.mocked(notifyMobileRecordChanged).mockClear();
        vi.mocked(accountAuthorityService.lockMobileAccountAuthority).mockReset();
        vi.mocked(accountAuthorityService.lockMobileAccountAuthority).mockResolvedValue(accountAuthority() as never);
    });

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

    it('stores the counter at completion on the maintenance record of a metered part, as the web does', async () => {
        const tx = domainDb({ status: 'IN_PROGRESS', partId: 'part-id' });
        tx.workOrderChecklist.findFirst.mockResolvedValue(null);
        tx.part.findFirst.mockResolvedValue({ runningHoursEnabled: true, currentRunningHours: 1520 } as never);

        await applyMobileOperation(tx as never, operation('WORK_ORDER_COMPLETION_SUBMIT', { expectedVersion: 4 }) as never, actor);

        expect(tx.maintenanceRecord.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ partId: 'part-id', runningHoursReading: 1520 }),
        }));

        const unmetered = domainDb({ status: 'IN_PROGRESS', partId: 'part-id' });
        unmetered.workOrderChecklist.findFirst.mockResolvedValue(null);
        unmetered.part.findFirst.mockResolvedValue({ runningHoursEnabled: false, currentRunningHours: 0 } as never);

        await applyMobileOperation(unmetered as never, operation('WORK_ORDER_COMPLETION_SUBMIT', { expectedVersion: 4 }) as never, actor);

        expect(unmetered.maintenanceRecord.create.mock.calls[0][0].data.runningHoursReading).toBeNull();
    });

    it('pairs the record date with the counter as of that date (review: device date, server counter)', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-08-12T12:00:00.000Z'));
            const window = { offlineWindowDays: 7 };
            const complete = async (clientTimestamp: string, setUp: (tx: ReturnType<typeof domainDb>) => void) => {
                const tx = domainDb({ status: 'IN_PROGRESS', partId: 'part-id', createdAt: new Date('2026-08-01T00:00:00.000Z') });
                tx.workOrderChecklist.findFirst.mockResolvedValue(null);
                setUp(tx);
                await applyMobileOperation(tx as never, operation('WORK_ORDER_COMPLETION_SUBMIT', { expectedVersion: 4 }, {
                    clientTimestamp: new Date(clientTimestamp), createdAt: new Date('2026-08-12T11:59:00.000Z'),
                }) as never, actor, window);
                const data = tx.maintenanceRecord.create.mock.calls[0][0].data;
                return { tx, pair: [data.performedDate.toISOString(), data.runningHoursReading] };
            };

            // The batch's own reading was applied first: the record keeps that reading.
            const sameBatch = await complete('2026-08-12T10:00:00.000Z', (tx) => {
                tx.part.findFirst.mockResolvedValue({ runningHoursEnabled: true, currentRunningHours: 1030 } as never);
                tx.mobileSyncOperation.findFirst.mockImplementation(async (input: { where?: { operationType?: string } }) => (
                    input?.where?.operationType === 'MEASUREMENT_APPEND' ? { payload: { reading: 1010, expectedVersion: 4 } } : null
                ));
                tx.runningHoursLog.findFirst.mockResolvedValue({ reading: 1005 });
            });
            expect(sameBatch.pair).toEqual(['2026-08-12T10:00:00.000Z', 1010]);
            expect(sameBatch.tx.mobileSyncOperation.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ operationType: 'MEASUREMENT_APPEND', entityId: 'part-id', status: 'APPLIED' }),
            }));

            // A colleague logged 1050 after the work; this technician's 1012 was refused as backwards.
            const colleague = await complete('2026-08-12T10:00:00.000Z', (tx) => {
                tx.part.findFirst.mockResolvedValue({ runningHoursEnabled: true, currentRunningHours: 1050 } as never);
                tx.runningHoursLog.findFirst.mockResolvedValue({ reading: 1000 });
            });
            expect(colleague.pair).toEqual(['2026-08-12T10:00:00.000Z', 1000]);
            expect(colleague.tx.runningHoursLog.findFirst).toHaveBeenCalledWith({
                where: { companyId: COMPANY_ID, partId: 'part-id', recordedAt: { lte: new Date('2026-08-12T10:00:00.000Z') } },
                orderBy: { recordedAt: 'desc' },
                select: { reading: true },
            });

            // Synced three days late, no reading in the batch: the counter logged before the work.
            const late = await complete('2026-08-09T12:00:00.000Z', (tx) => {
                tx.part.findFirst.mockResolvedValue({ runningHoursEnabled: true, currentRunningHours: 1100 } as never);
                tx.runningHoursLog.findFirst.mockResolvedValue({ reading: 980 });
            });
            expect(late.pair).toEqual(['2026-08-09T12:00:00.000Z', 980]);

            // Nothing logged before the work: the current counter, as before.
            const unlogged = await complete('2026-08-09T12:00:00.000Z', (tx) => {
                tx.part.findFirst.mockResolvedValue({ runningHoursEnabled: true, currentRunningHours: 1100 } as never);
            });
            expect(unlogged.pair).toEqual(['2026-08-09T12:00:00.000Z', 1100]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('applies every supported typed domain operation with authoritative CAS and append semantics', async () => {
        const cases = [
            ['WORK_ORDER_PAUSE', { expectedVersion: 4 }, { status: 'IN_PROGRESS' }, { serverVersion: '5' }],
            ['WORK_ORDER_COMPLETION_SUBMIT', { expectedVersion: 4, workDescription: 'Completed', actualHours: 1.5, notes: 'All clear' }, { status: 'IN_PROGRESS', partId: 'part-id' }, { payload: { status: 'COMPLETED' } }],
            ['CHECKLIST_ITEM_CAS', { workOrderId: ENTITY_ID, expectedCompleted: false, newCompleted: true }, {}, { serverVersion: 'completed' }],
            ['MEASUREMENT_APPEND', { expectedVersion: 4, reading: 12, notes: 'Observed' }, {}, { payload: { readingId: 'reading-id' } }],
            ['COMMENT_APPEND', { content: 'Pump inspected' }, {}, { payload: { commentId: 'comment-id' } }],
            ['TIME_ENTRY_APPEND', { startTime: '2026-08-12T09:00:00.000Z', endTime: '2026-08-12T10:00:00.000Z' }, {}, { payload: { timeEntryId: 'time-entry-id' } }],
            ['EVIDENCE_DESCRIPTOR_APPEND', { attachmentId: 'attachment-id', evidenceKind: 'PHOTO', caption: 'Seal' }, {}, { payload: { attachmentId: 'attachment-id' } }],
        ] as const;

        for (const [operationType, payload, workOrderOverrides, expected] of cases) {
            const tx = domainDb(workOrderOverrides);
            // Completion looks up an unchecked item; none may exist for it to apply.
            if (operationType === 'WORK_ORDER_COMPLETION_SUBMIT') tx.workOrderChecklist.findFirst.mockResolvedValue(null);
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

        const kindMismatch = domainDb();
        await expect(applyMobileOperation(kindMismatch as never, operation('EVIDENCE_DESCRIPTOR_APPEND', {
            attachmentId: 'attachment-id', evidenceKind: 'FILE',
        }, { batch: { protocolVersion: 2 } }) as never, actor)).rejects.toMatchObject({
            state: 'REJECTED', code: 'MOBILE_ATTACHMENT_KIND_MISMATCH',
        });
    });

    it('enforces the web completion and checklist invariants on offline operations', async () => {
        const completion = operation('WORK_ORDER_COMPLETION_SUBMIT', { expectedVersion: 4 }) as never;

        const openChecklist = domainDb({ status: 'IN_PROGRESS' });
        await expect(applyMobileOperation(openChecklist as never, completion, actor))
            .rejects.toMatchObject({ state: 'CONFLICT', code: 'WORK_ORDER_COMPLETION_REQUIRED' });
        expect(openChecklist.workOrderChecklist.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { workOrderId: ENTITY_ID, isCompleted: false },
        }));
        expect(openChecklist.workOrder.updateMany).not.toHaveBeenCalled();

        const runningTimer = domainDb({ status: 'IN_PROGRESS', partId: 'part-id' });
        runningTimer.workOrderChecklist.findFirst.mockResolvedValue(null);
        runningTimer.timeEntry.findFirst.mockResolvedValue({ id: 'active-timer' });
        await expect(applyMobileOperation(runningTimer as never, completion, actor))
            .rejects.toMatchObject({ state: 'CONFLICT', code: 'WORK_ORDER_COMPLETION_REQUIRED' });
        expect(runningTimer.timeEntry.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { workOrderId: ENTITY_ID, companyId: COMPANY_ID, endTime: null },
        }));
        expect(runningTimer.maintenanceRecord.create).not.toHaveBeenCalled();
        expect(runningTimer.workOrder.updateMany).not.toHaveBeenCalled();

        for (const status of ['COMPLETED', 'CANCELLED']) {
            const terminal = domainDb();
            terminal.workOrderChecklist.findFirst.mockResolvedValue({ id: ENTITY_ID, isCompleted: true, workOrder: { status } });
            await expect(applyMobileOperation(terminal as never, operation('CHECKLIST_ITEM_CAS', {
                workOrderId: ENTITY_ID, expectedCompleted: true, newCompleted: false,
            }, { entityType: 'WorkOrderChecklist' }) as never, actor))
                .rejects.toMatchObject({ state: 'CONFLICT', code: 'WORK_ORDER_STATE_CONFLICT' });
            expect(terminal.workOrderChecklist.updateMany).not.toHaveBeenCalled();
        }
    });

    it('records offline work at the device time only between its floor, the tenant window and now', async () => {
        vi.useFakeTimers();
        try {
            const serverNow = new Date('2026-08-12T12:00:00.000Z');
            vi.setSystemTime(serverNow);
            const created = new Date('2026-08-10T00:00:00.000Z');
            const assigned = new Date('2026-08-12T08:00:00.000Z');
            const at = (value: string) => ({ clientTimestamp: new Date(value), createdAt: new Date('2026-08-12T11:59:00.000Z') });
            const oneDay = { offlineWindowDays: 1 };
            const setUp = (floorAudit: Date | null = assigned) => {
                const tx = domainDb({ status: 'IN_PROGRESS', partId: 'part-id', createdAt: created });
                tx.workOrderAudit.findFirst.mockResolvedValue(floorAudit ? { createdAt: floorAudit } : null);
                tx.workOrderChecklist.findFirst.mockResolvedValue({
                    id: ENTITY_ID, isCompleted: false, createdAt: created,
                    workOrder: { id: ENTITY_ID, status: 'IN_PROGRESS', createdAt: created },
                });
                tx.workOrder.findMany.mockResolvedValue([{ id: ENTITY_ID, createdAt: created, assignedToId: USER_ID }]);
                return tx;
            };
            const recordAll = async (clientTimestamp: string, recorded: Date, floorAudit: Date | null, context: { offlineWindowDays: number }) => {
                const done = setUp(floorAudit);
                done.workOrderChecklist.findFirst.mockResolvedValue(null);
                await applyMobileOperation(done as never, operation('WORK_ORDER_COMPLETION_SUBMIT', { expectedVersion: 4 }, at(clientTimestamp)) as never, actor, context);
                expect(done.workOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({ completedDate: recorded }),
                }));
                expect(done.maintenanceRecord.create).toHaveBeenCalledWith({ data: expect.objectContaining({ performedDate: recorded }) });
                expect(done.workOrderAudit.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                    where: expect.objectContaining({ OR: [
                        { action: 'ASSIGNMENT', newValue: USER_ID },
                        { action: 'STATUS_CHANGE', newValue: 'IN_PROGRESS' },
                    ] }),
                }));
                expect(done.workOrderAudit.create).toHaveBeenCalledWith({ data: expect.objectContaining({
                    action: 'STATUS_CHANGE', oldValue: 'IN_PROGRESS', newValue: 'COMPLETED',
                    metadata: expect.objectContaining({
                        source: 'MOBILE',
                        deviceCompletedAt: clientTimestamp,
                        recordedCompletedAt: recorded.toISOString(),
                        serverReceivedAt: '2026-08-12T11:59:00.000Z',
                    }),
                }) });

                const checked = setUp(floorAudit);
                await applyMobileOperation(checked as never, operation('CHECKLIST_ITEM_CAS', {
                    workOrderId: ENTITY_ID, expectedCompleted: false, newCompleted: true,
                }, { entityType: 'WorkOrderChecklist', ...at(clientTimestamp) }) as never, actor, context);
                expect(checked.workOrderChecklist.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({ completedAt: recorded }),
                }));

                const metered = setUp(floorAudit);
                await applyMobileOperation(metered as never, operation('MEASUREMENT_APPEND', { expectedVersion: 4, reading: 12 }, {
                    entityType: 'Part', ...at(clientTimestamp),
                }) as never, actor, context);
                expect(metered.runningHoursLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ recordedAt: recorded }) });
            };
            await recordAll('2026-08-12T10:00:00.000Z', new Date('2026-08-12T10:00:00.000Z'), assigned, oneDay);
            await recordAll('2026-08-12T12:03:00.000Z', serverNow, assigned, oneDay); // within skew: clamped to now
            await recordAll('2026-08-12T13:00:00.000Z', serverNow, assigned, oneDay); // ahead of now
            await recordAll('2026-08-12T07:00:00.000Z', serverNow, assigned, oneDay); // before the assignment floor
            await recordAll('2026-08-09T23:00:00.000Z', serverNow, null, { offlineWindowDays: 7 }); // before the order existed
            await recordAll('2026-08-11T06:00:00.000Z', serverNow, null, oneDay); // older than the tenant window
            await recordAll('2026-08-11T06:00:00.000Z', new Date('2026-08-11T06:00:00.000Z'), null, { offlineWindowDays: 3 });

            // A checklist item added after the work can only have been answered after it existed.
            const lateItem = setUp();
            lateItem.workOrderChecklist.findFirst.mockResolvedValue({
                id: ENTITY_ID, isCompleted: false, createdAt: new Date('2026-08-12T11:00:00.000Z'),
                workOrder: { id: ENTITY_ID, status: 'IN_PROGRESS', createdAt: created },
            });
            await applyMobileOperation(lateItem as never, operation('CHECKLIST_ITEM_CAS', {
                workOrderId: ENTITY_ID, expectedCompleted: false, newCompleted: true,
            }, { entityType: 'WorkOrderChecklist', ...at('2026-08-12T10:00:00.000Z') }) as never, actor, oneDay);
            expect(lateItem.workOrderChecklist.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ completedAt: serverNow }),
            }));
            // A meter with no order the actor may execute has no floor: server time.
            const noParent = setUp();
            noParent.workOrder.findMany.mockResolvedValue([]);
            await applyMobileOperation(noParent as never, operation('MEASUREMENT_APPEND', { expectedVersion: 4, reading: 12 }, {
                entityType: 'Part', ...at('2026-08-12T10:00:00.000Z'),
            }) as never, actor, oneDay);
            expect(noParent.runningHoursLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ recordedAt: serverNow }) });

            // [sent start, sent end, floor audit, recorded start, recorded end, minutes]
            const timeCases = [
                ['2026-08-12T09:00:00.000Z', '2026-08-12T10:00:00.000Z', assigned, '2026-08-12T09:00:00.000Z', '2026-08-12T10:00:00.000Z', 60],
                ['2026-08-12T13:00:00.000Z', '2026-08-12T13:30:00.000Z', assigned, '2026-08-12T11:30:00.000Z', '2026-08-12T12:00:00.000Z', 30],
                ['2026-08-12T07:00:00.000Z', '2026-08-12T07:30:00.000Z', assigned, '2026-08-12T11:30:00.000Z', '2026-08-12T12:00:00.000Z', 30],
                ['2026-08-11T06:00:00.000Z', '2026-08-11T06:30:00.000Z', null, '2026-08-12T11:30:00.000Z', '2026-08-12T12:00:00.000Z', 30],
            ] as const;
            for (const [startTime, endTime, floorAudit, recordedStart, recordedEnd, duration] of timeCases) {
                const timed = setUp(floorAudit);
                await applyMobileOperation(timed as never, operation('TIME_ENTRY_APPEND', { startTime, endTime }) as never, actor, oneDay);
                expect(timed.timeEntry.create).toHaveBeenCalledWith({ data: expect.objectContaining({
                    startTime: new Date(recordedStart), endTime: new Date(recordedEnd), duration,
                }) });
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it('takes a meter reading floor from its own order, else the latest of the own orders of the user', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-08-12T12:00:00.000Z'));
            const manager = { ...actor, role: UserRole.MANAGER, rank: { permissions: ['WORK_ORDER_MANAGE'] } };
            const OTHER_ORDER = '00000000-0000-4000-8000-000000000044';
            // Two active orders on the meter: the manager's own (assigned 09:00) and a colleague's (created 01:00).
            const floors: Record<string, Date> = {
                [ENTITY_ID]: new Date('2026-08-12T09:00:00.000Z'),
                [OTHER_ORDER]: new Date('2026-08-12T01:00:00.000Z'),
            };
            const reading = async (sentAt: string, batchOrder: string | null) => {
                const tx = domainDb();
                tx.workOrder.findMany.mockResolvedValue([
                    { id: ENTITY_ID, createdAt: new Date('2026-08-12T00:00:00.000Z'), assignedToId: USER_ID },
                    { id: OTHER_ORDER, createdAt: floors[OTHER_ORDER], assignedToId: 'colleague' },
                ]);
                tx.workOrderAudit.findFirst.mockImplementation(async (input: { where: { workOrderId: string } }) => (
                    input.where.workOrderId === ENTITY_ID ? { createdAt: floors[ENTITY_ID] } : null
                ));
                tx.mobileSyncOperation.findFirst.mockResolvedValue(batchOrder ? { entityId: batchOrder } : null);
                await applyMobileOperation(tx as never, operation('MEASUREMENT_APPEND', { expectedVersion: 4, reading: 12 }, {
                    entityType: 'Part', clientTimestamp: new Date(sentAt),
                }) as never, manager);
                expect(tx.mobileSyncOperation.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                    where: { companyId: COMPANY_ID, batchId: 'batch-id', entityType: 'WorkOrder' },
                }));
                return (tx.runningHoursLog.create.mock.calls[0]![0] as { data: { recordedAt: Date } }).data.recordedAt.toISOString();
            };
            const serverNow = '2026-08-12T12:00:00.000Z';
            // 05:00 is after the colleague's order existed but before the manager's own order was assigned.
            expect(await reading('2026-08-12T05:00:00.000Z', ENTITY_ID)).toBe(serverNow); // sent with the manager's order
            expect(await reading('2026-08-12T05:00:00.000Z', null)).toBe(serverNow); // latest of the manager's own orders
            expect(await reading('2026-08-12T05:00:00.000Z', OTHER_ORDER)).toBe('2026-08-12T05:00:00.000Z'); // sent with the colleague's order
            expect(await reading('2026-08-12T10:00:00.000Z', null)).toBe('2026-08-12T10:00:00.000Z');
        } finally {
            vi.useRealTimers();
        }
    });

    it('accepts an offline start after an hours-reached escalation but not after a human edit', async () => {
        // The scheduler's escalation changes due date and priority and keeps the version (pinned in
        // utils.test.ts), so the phone that downloaded version 4 can still start the order.
        const escalated = domainDb({ status: 'OPEN', version: 4, priority: 'CRITICAL', dueDate: new Date('2026-08-12T10:00:00.000Z') });
        await expect(applyMobileOperation(escalated as never, operation('WORK_ORDER_START', { expectedVersion: 4 }) as never, actor))
            .resolves.toMatchObject({ serverVersion: '5', payload: { status: 'IN_PROGRESS', version: 5 } });
        expect(escalated.workOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ status: 'OPEN', version: 4 }),
        }));

        // An office edit bumps the version: the start from the older download is still refused.
        const edited = domainDb({ status: 'OPEN', version: 5 });
        await expect(applyMobileOperation(edited as never, operation('WORK_ORDER_START', { expectedVersion: 4 }) as never, actor))
            .rejects.toMatchObject({ state: 'CONFLICT', code: 'WORK_ORDER_STATE_CONFLICT' });
        expect(edited.workOrder.updateMany).not.toHaveBeenCalled();
    });

    it('accepts a start of an already started work order only at the version the app read', async () => {
        const started = domainDb({ status: 'IN_PROGRESS', version: 4 });
        await expect(applyMobileOperation(started as never, operation('WORK_ORDER_START', { expectedVersion: 4 }) as never, actor))
            .resolves.toMatchObject({ serverVersion: '4', payload: { status: 'IN_PROGRESS', version: 4 }, changed: false });
        expect(started.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ assignedToId: USER_ID }),
        }));
        expect(started.workOrder.updateMany).not.toHaveBeenCalled();
        await expect(applyMobileOperation(domainDb({ status: 'COMPLETED' }) as never,
            operation('WORK_ORDER_START', { expectedVersion: 4 }) as never, actor))
            .rejects.toMatchObject({ state: 'CONFLICT', code: 'WORK_ORDER_STATE_CONFLICT' });

        // Review probe: the phone read v3 IN_PROGRESS, the office then changed the order (v4). The
        // start must conflict, or the completion (expecting 4) would close over the office change.
        const officeChanged = domainDb({ status: 'IN_PROGRESS', version: 4 });
        officeChanged.workOrderChecklist.findFirst.mockResolvedValue(null);
        await expect(applyMobileOperation(officeChanged as never, operation('WORK_ORDER_START', { expectedVersion: 3 }) as never, actor))
            .rejects.toMatchObject({ state: 'CONFLICT', code: 'WORK_ORDER_STATE_CONFLICT' });
        expect(officeChanged.workOrder.updateMany).not.toHaveBeenCalled();

        // After a no-op start at 4 the app expects 5: only exactly 4 completes.
        const completion = operation('WORK_ORDER_COMPLETION_SUBMIT', { expectedVersion: 5 }, { deviceId: 'device-id' }) as never;
        const unchanged = domainDb({ status: 'IN_PROGRESS', version: 4 });
        unchanged.workOrderChecklist.findFirst.mockResolvedValue(null);
        unchanged.mobileSyncOperation.findFirst.mockResolvedValue({ id: 'start-receipt' });
        await expect(applyMobileOperation(unchanged as never, completion, actor))
            .resolves.toMatchObject({ serverVersion: '5', payload: { status: 'COMPLETED', version: 5 } });
        expect(unchanged.mobileSyncOperation.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                userId: USER_ID, deviceId: 'device-id', entityType: 'WorkOrder', entityId: ENTITY_ID,
                operationType: 'WORK_ORDER_START', status: 'APPLIED', baseVersion: '4', serverVersion: '4',
            }),
        }));
        expect(unchanged.workOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ status: 'IN_PROGRESS', version: 4 }),
        }));
        // The office changed it after that no-op start (v5): the completion must not close over it.
        const changedAfterStart = domainDb({ status: 'IN_PROGRESS', version: 5 });
        changedAfterStart.workOrderChecklist.findFirst.mockResolvedValue(null);
        changedAfterStart.mobileSyncOperation.findFirst.mockResolvedValue({ id: 'start-receipt' });
        await expect(applyMobileOperation(changedAfterStart as never, completion, actor))
            .rejects.toMatchObject({ state: 'CONFLICT', code: 'WORK_ORDER_STATE_CONFLICT' });
        expect(changedAfterStart.workOrder.updateMany).not.toHaveBeenCalled();
        // Without a no-op start the normal expected version applies; a correction never looks one up.
        const normal = domainDb({ status: 'IN_PROGRESS', version: 5 });
        normal.workOrderChecklist.findFirst.mockResolvedValue(null);
        await expect(applyMobileOperation(normal as never, completion, actor)).resolves.toMatchObject({ serverVersion: '6' });
        const correction = domainDb({ status: 'IN_PROGRESS', version: 5 });
        correction.workOrderChecklist.findFirst.mockResolvedValue(null);
        correction.mobileSyncOperation.findFirst.mockResolvedValue({ id: 'start-receipt' });
        await expect(applyMobileOperation(correction as never, operation('WORK_ORDER_COMPLETION_SUBMIT', { expectedVersion: 5 }, {
            deviceId: 'device-id', correctionForOperationId: 'original-op',
        }) as never, actor)).resolves.toMatchObject({ serverVersion: '6' });
        expect(correction.mobileSyncOperation.findFirst).not.toHaveBeenCalled();
    });

    it('closes a job on No answers only from this device after its latest start, and records the finding', async () => {
        const startedAt = new Date('2026-08-12T09:00:00.000Z');
        const completion = operation('WORK_ORDER_COMPLETION_SUBMIT', { expectedVersion: 4 }, { deviceId: 'device-id' }) as never;
        const answering = (answers: unknown[], items = [{ id: ENTITY_ID, description: 'Check seal' }]) => {
            const tx = domainDb({ status: 'IN_PROGRESS', partId: 'part-id' });
            // The no-op start lookup (it filters on baseVersion) finds nothing; the latest start does.
            tx.mobileSyncOperation.findFirst.mockImplementation(async (input: { where: Record<string, unknown> }) => (
                'baseVersion' in input.where ? null : { processedAt: startedAt }
            ));
            tx.workOrderChecklist.findMany.mockResolvedValue(items);
            tx.mobileSyncOperation.findMany.mockResolvedValue(answers);
            return tx;
        };
        const no = { entityId: ENTITY_ID, payload: { workOrderId: ENTITY_ID, expectedCompleted: false, newCompleted: false } };
        const answeredNo = answering([no, { ...no, payload: { ...no.payload, newCompleted: true } }]);
        await expect(applyMobileOperation(answeredNo as never, completion, actor))
            .resolves.toMatchObject({ payload: { status: 'COMPLETED' } });
        expect(answeredNo.mobileSyncOperation.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                userId: USER_ID, deviceId: 'device-id', entityType: 'WorkOrder', entityId: ENTITY_ID,
                operationType: 'WORK_ORDER_START', status: 'APPLIED',
            }),
        }));
        expect(answeredNo.mobileSyncOperation.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                companyId: COMPANY_ID, facilityId: FACILITY_ID, userId: USER_ID, deviceId: 'device-id',
                entityType: 'WorkOrderChecklist', entityId: { in: [ENTITY_ID] },
                operationType: 'CHECKLIST_ITEM_CAS', status: 'APPLIED', processedAt: { gt: startedAt },
            }),
        }));
        expect(answeredNo.workOrderChecklist.updateMany).not.toHaveBeenCalled();
        expect(answeredNo.workOrderComment.create).toHaveBeenCalledWith({ data: expect.objectContaining({
            workOrderId: ENTITY_ID, content: 'Checklist answered No (1):\n- Check seal',
        }) });
        // The record note starts with the finding, so an approver cannot miss it.
        expect(answeredNo.maintenanceRecord.create).toHaveBeenCalledWith({ data: expect.objectContaining({
            notes: 'Checklist answered No (1):\n- Check seal\n\nRoutine check',
        }) });

        // A long list is cut with a visible marker.
        const many = Array.from({ length: 40 }, (_, index) => ({ id: `item-${index}`, description: `${index} `.padEnd(400, 'x') }));
        const longList = answering(many.map((item) => ({ entityId: item.id, payload: { ...no.payload } })), many);
        await applyMobileOperation(longList as never, completion, actor);
        const content = (longList.workOrderComment.create.mock.calls[0]![0] as { data: { content: string } }).data.content;
        expect(content.startsWith('Checklist answered No (40):\n')).toBe(true);
        expect(content).toMatch(/\n…and \d+ more$/);
        expect(content.length).toBeLessThanOrEqual(9_100);

        // No start from this device, the latest answer is Yes, or the answer is for another order: still open.
        const noStart = answering([no]);
        noStart.mobileSyncOperation.findFirst.mockResolvedValue(null);
        for (const unanswered of [
            noStart,
            answering([{ ...no, payload: { ...no.payload, expectedCompleted: true, newCompleted: true } }]),
            answering([{ ...no, payload: { ...no.payload, workOrderId: 'other-work-order' } }]),
        ]) {
            await expect(applyMobileOperation(unanswered as never, completion, actor))
                .rejects.toMatchObject({ state: 'CONFLICT', code: 'WORK_ORDER_COMPLETION_REQUIRED' });
            expect(unanswered.workOrder.updateMany).not.toHaveBeenCalled();
            expect(unanswered.workOrderComment.create).not.toHaveBeenCalled();
        }
    });

    it('lets a manager execute only assigned work unless the rank holds WORK_ORDER_MANAGE', async () => {
        const manager = { ...actor, role: UserRole.MANAGER };
        const rankless = domainDb({ status: 'OPEN', version: 4 });
        await applyMobileOperation(rankless as never, operation('WORK_ORDER_START', { expectedVersion: 4 }) as never, manager);
        expect(rankless.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ assignedToId: USER_ID }),
        }));
        const managing = domainDb({ status: 'OPEN', version: 4 });
        await applyMobileOperation(managing as never, operation('WORK_ORDER_START', { expectedVersion: 4 }) as never, {
            ...manager, rank: { permissions: ['WORK_ORDER_MANAGE'] },
        });
        expect(managing.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.not.objectContaining({ assignedToId: expect.anything() }),
        }));
        const admin = domainDb({ status: 'OPEN', version: 4 });
        await applyMobileOperation(admin as never, operation('WORK_ORDER_START', { expectedVersion: 4 }) as never, { ...actor, role: UserRole.ADMIN });
        expect(admin.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.not.objectContaining({ assignedToId: expect.anything() }),
        }));
        // A technician stays assignee-only even with the rank permission.
        const technician = domainDb({ status: 'OPEN', version: 4 });
        await applyMobileOperation(technician as never, operation('WORK_ORDER_START', { expectedVersion: 4 }) as never, {
            ...actor, rank: { permissions: ['WORK_ORDER_MANAGE'] },
        });
        expect(technician.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ assignedToId: USER_ID }),
        }));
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

    it('atomically quarantines the whole batch when the facility is no longer active before any domain mutation or audit', async () => {
        const fingerprint = buildUserAuthorizationVersion(authorizationUser());
        const stale = operation('COMMENT_APPEND', { content: 'x' }, {
            batch: {
                id: 'batch-id',
                companyId: COMPANY_ID,
                userId: USER_ID,
                deviceId: 'device-id',
                deviceSessionId: 'session-id',
                facilityId: FACILITY_ID,
                protocolVersion: 2,
                schemaVersion: 1,
                authzFingerprint: fingerprint,
                leaseId: '00000000-0000-4000-8000-000000000099',
                status: 'ACCEPTED',
            },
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
            mobileSyncBatch: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
            user: { findFirst: vi.fn().mockResolvedValue({ id: USER_ID }) },
            company: { findFirst: vi.fn().mockResolvedValue({ id: COMPANY_ID }) },
            facility: { findFirst: vi.fn().mockResolvedValue(null) },
            mobileDevice: { findFirst: vi.fn().mockResolvedValue({ id: 'device-id' }) },
            facilityAssignment: { findFirst: vi.fn() },
            activityLog: { create: vi.fn().mockResolvedValue({}) },
            workOrder: { findFirst: vi.fn() },
            $executeRaw: vi.fn().mockResolvedValue(undefined),
            $queryRaw: vi.fn(async (query: { strings?: readonly string[] }) => {
                const sql = query.strings?.join(' ') ?? '';
                if (sql.includes('FROM "mobile_devices"')) return [{ id: 'device-id' }];
                if (sql.includes('FROM "facilities"')) return [];
                return [{ id: ENTITY_ID, assignedToId: USER_ID, createdById: 'requester-id' }];
            }),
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
        expect(db.$queryRaw).toHaveBeenCalledWith(expect.objectContaining({
            strings: expect.arrayContaining([expect.stringContaining('FROM "facilities"')]),
        }));
        expect(db.facility.findFirst).not.toHaveBeenCalled();
        expect(db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                batchId: 'batch-id',
                status: { in: ['ACCEPTED', 'PROCESSING', 'RETRYABLE'] },
            }),
            data: expect.objectContaining({ status: 'QUARANTINED', errorCode: 'MOBILE_AUTHORIZATION_STALE' }),
        }));
        expect(db.mobileSyncBatch.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: 'batch-id', status: { in: ['ACCEPTED', 'PROCESSING'] } }),
            data: expect.objectContaining({ status: 'COMPLETED' }),
        }));
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it.each([
        ['device or session revocation', UserRole.ADMIN, 'device'],
        ['facility assignment revocation', UserRole.TECHNICIAN, 'assignment'],
        ['capability revocation', UserRole.VIEWER, 'capability'],
    ] as const)('atomically quarantines nonterminal siblings on %s while preserving terminal receipts', async (
        _label,
        role,
        drift,
    ) => {
        const state = processorDatabase();
        const authorityUser = authorizationUser(role);
        const fingerprint = buildUserAuthorizationVersion(authorityUser);
        (state.stored as typeof state.stored & { batch: { authzFingerprint: string } })
            .batch.authzFingerprint = fingerprint;
        state.db.mobileDevice.findFirst.mockResolvedValue({
            id: 'device-id', sessionId: 'session-id', authzFingerprint: fingerprint,
        });
        if (drift === 'device') state.db.mobileDevice.findFirst.mockResolvedValue(null);
        if (drift === 'assignment') {
            state.db.$queryRaw.mockImplementation(async (query: { strings?: readonly string[] }) => {
                const sql = query.strings?.join(' ') ?? '';
                if (sql.includes('FROM "mobile_devices"')) return [{ id: 'device-id' }];
                if (sql.includes('FROM "facilities"')) return [{ id: FACILITY_ID }];
                if (sql.includes('FROM "facility_assignments"')) return [];
                return [{ id: ENTITY_ID, assignedToId: USER_ID, createdById: 'requester-id' }];
            });
        }
        vi.mocked(accountAuthorityService.lockMobileAccountAuthority).mockResolvedValueOnce(
            accountAuthority('FULL', role) as never,
        );
        const processor = createMobileSyncProcessor({
            tenantDb: () => state.db as never,
            now: () => new Date('2026-08-12T10:00:00.000Z'),
        });

        await expect(processor.processOperation(COMPANY_ID, 'receipt-id')).resolves.toEqual({
            state: 'QUARANTINED', operationId: 'receipt-id',
        });
        expect(state.db.mobileSyncOperation.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                batchId: 'batch-id',
                status: { in: ['ACCEPTED', 'PROCESSING', 'RETRYABLE'] },
            }),
            data: expect.objectContaining({
                status: 'QUARANTINED',
                errorCode: 'MOBILE_AUTHORIZATION_STALE',
            }),
        }));
        expect(state.db.mobileSyncBatch.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'COMPLETED' }),
        }));
        expect(state.db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(state.db.mobileChangeEvent.create).not.toHaveBeenCalled();
        expect(state.db.activityLog.create).not.toHaveBeenCalled();
    });

    it('preserves terminal sibling receipts while batch-wide stale quarantine completes', async () => {
        const state = processorDatabase();
        const statuses = new Map([
            ['receipt-id', 'ACCEPTED'],
            ['applied-sibling', 'APPLIED'],
            ['rejected-sibling', 'REJECTED'],
            ['retryable-sibling', 'RETRYABLE'],
        ]);
        state.db.mobileSyncOperation.updateMany.mockImplementation(async (input: {
            where: { id?: string; batchId?: string; status?: string | { in: string[] } };
            data: { status?: string };
        }) => {
            if (input.where.id === 'receipt-id' && input.data.status === 'PROCESSING') {
                statuses.set('receipt-id', 'PROCESSING');
                return { count: 1 };
            }
            if (input.where.batchId === 'batch-id'
                && input.data.status === 'QUARANTINED'
                && typeof input.where.status === 'object') {
                let count = 0;
                for (const [id, status] of statuses) {
                    if (input.where.status.in.includes(status)) {
                        statuses.set(id, 'QUARANTINED');
                        count += 1;
                    }
                }
                return { count };
            }
            return { count: 1 };
        });
        state.db.mobileDevice.findFirst.mockResolvedValue(null);
        const processor = createMobileSyncProcessor({
            tenantDb: () => state.db as never,
            now: () => new Date('2026-08-12T10:00:00.000Z'),
        });

        await expect(processor.processOperation(COMPANY_ID, 'receipt-id')).resolves.toEqual({
            state: 'QUARANTINED', operationId: 'receipt-id',
        });
        expect(Object.fromEntries(statuses)).toEqual({
            'receipt-id': 'QUARANTINED',
            'applied-sibling': 'APPLIED',
            'rejected-sibling': 'REJECTED',
            'retryable-sibling': 'QUARANTINED',
        });
        expect(state.db.mobileSyncBatch.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'COMPLETED' }),
        }));
        expect(state.db.activityLog.create).not.toHaveBeenCalled();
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
        expect(state.db.$queryRaw).toHaveBeenCalledTimes(3);
        expect(state.db.mobileChangeEvent.create).toHaveBeenCalledTimes(3);
        expect(state.db.mobileSyncOperation.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'APPLIED', serverVersion: expect.any(String) }),
        }));
    });

    it('notifies assignee and creator only after a status transition commits, excluding the actor', async () => {
        const state = processorDatabase({
            operationOverrides: { operationType: 'WORK_ORDER_START', payload: { expectedVersion: 4 } },
        });
        state.db.$transaction.mockImplementation(async (work: unknown) => {
            const result = await (work as (transaction: typeof state.db) => Promise<unknown>)(state.db);
            expect(notifyMobileRecordChanged).not.toHaveBeenCalled();
            return result;
        });
        const processor = createMobileSyncProcessor({
            tenantDb: () => state.db as never,
            now: () => new Date('2026-08-12T10:00:00.000Z'),
        });

        await processor.processOperation(COMPANY_ID, 'receipt-id');

        expect(notifyMobileRecordChanged).toHaveBeenCalledTimes(1);
        expect(notifyMobileRecordChanged).toHaveBeenCalledWith({
            companyId: COMPANY_ID,
            facilityId: FACILITY_ID,
            workOrderId: ENTITY_ID,
            userIds: [USER_ID, 'requester-id'],
            actorId: USER_ID,
        });
    });

    it('sends no notice, change event or second audit for a start that changed nothing', async () => {
        const state = processorDatabase({
            operationOverrides: { operationType: 'WORK_ORDER_START', payload: { expectedVersion: 4 } },
        });
        state.db.workOrder.findFirst.mockResolvedValue({
            id: ENTITY_ID, status: 'IN_PROGRESS', version: 4, facilityId: FACILITY_ID, partId: null,
            title: 'Inspect pump', description: 'Routine check', createdAt: new Date('2026-01-01T00:00:00.000Z'),
        });
        const processor = createMobileSyncProcessor({
            tenantDb: () => state.db as never,
            now: () => new Date('2026-08-12T10:00:00.000Z'),
        });

        await expect(processor.processOperation(COMPANY_ID, 'receipt-id')).resolves.toMatchObject({ state: 'APPLIED' });

        expect(state.db.workOrder.updateMany).not.toHaveBeenCalled();
        expect(state.db.mobileChangeEvent.create).not.toHaveBeenCalled();
        expect(notifyMobileRecordChanged).not.toHaveBeenCalled();
        expect(state.db.activityLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
            metadata: expect.objectContaining({ operationType: 'WORK_ORDER_START', unchanged: true, changeId: null }),
        }) });
    });

    it('sends nothing for non-transition operations, lost claims, rollbacks or terminal outcomes', async () => {
        const comment = processorDatabase();
        await createMobileSyncProcessor({ tenantDb: () => comment.db as never, now: () => new Date('2026-08-12T10:00:00.000Z') })
            .processOperation(COMPANY_ID, 'receipt-id');

        const replay = processorDatabase({ operationOverrides: { operationType: 'WORK_ORDER_START', payload: { expectedVersion: 4 } } });
        replay.db.mobileSyncOperation.updateMany.mockResolvedValueOnce({ count: 0 });
        await createMobileSyncProcessor({ tenantDb: () => replay.db as never })
            .processOperation(COMPANY_ID, 'receipt-id');

        const rolledBack = processorDatabase({
            operationOverrides: { operationType: 'WORK_ORDER_START', payload: { expectedVersion: 4 } },
            transactionError: new Error('serialization failure'),
        });
        await createMobileSyncProcessor({ tenantDb: () => rolledBack.db as never, now: () => new Date('2026-08-12T10:00:00.000Z') })
            .processOperation(COMPANY_ID, 'receipt-id');

        const conflict = processorDatabase({
            operationOverrides: { operationType: 'WORK_ORDER_START', payload: { expectedVersion: 99 } },
        });
        await createMobileSyncProcessor({ tenantDb: () => conflict.db as never, now: () => new Date('2026-08-12T10:00:00.000Z') })
            .processOperation(COMPANY_ID, 'receipt-id');

        expect(notifyMobileRecordChanged).not.toHaveBeenCalled();
    });

    it('drains an exact pre-bump legacy batch without minting a replacement fingerprint', async () => {
        const state = processorDatabase();
        const legacyFingerprint = buildLegacyUserAuthorizationVersion(authorizationUser());
        (state.stored as typeof state.stored & { batch: { authzFingerprint: string } })
            .batch.authzFingerprint = legacyFingerprint;
        state.db.mobileDevice.findFirst.mockResolvedValue({
            id: 'device-id', sessionId: 'session-id', authzFingerprint: legacyFingerprint,
        });
        const processor = createMobileSyncProcessor({
            tenantDb: () => state.db as never,
            now: () => new Date('2026-08-12T10:00:00.000Z'),
        });

        await expect(processor.processOperation(COMPANY_ID, 'receipt-id')).resolves.toEqual({
            state: 'APPLIED', opId: state.stored.opId,
        });
        expect(state.db.mobileSyncOperation.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'APPLIED' }),
        }));
    });

    it.each([
        ['security epoch bump', buildLegacyUserAuthorizationVersion(authorizationUser()), 2],
        ['malformed prefix collision', `v2::${'a'.repeat(64)}`, 1],
    ])('quarantines a legacy batch after %s before domain writes or audit', async (_label, fingerprint, securityVersion) => {
        const state = processorDatabase();
        (state.stored as typeof state.stored & { batch: { authzFingerprint: string } })
            .batch.authzFingerprint = fingerprint;
        state.db.mobileDevice.findFirst.mockResolvedValue({
            id: 'device-id', sessionId: 'session-id', authzFingerprint: fingerprint,
        });
        const authority = accountAuthority();
        authority.principal.securityVersion = securityVersion;
        vi.mocked(accountAuthorityService.lockMobileAccountAuthority).mockResolvedValueOnce(authority as never);
        const processor = createMobileSyncProcessor({
            tenantDb: () => state.db as never,
            now: () => new Date('2026-08-12T10:00:00.000Z'),
        });

        await expect(processor.processOperation(COMPANY_ID, 'receipt-id')).resolves.toEqual({
            state: 'QUARANTINED', operationId: 'receipt-id',
        });
        expect(state.db.mobileSyncOperation.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                status: 'QUARANTINED',
                errorCode: 'MOBILE_AUTHORIZATION_STALE',
            }),
        }));
        expect(state.db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(state.db.mobileChangeEvent.create).not.toHaveBeenCalled();
        expect(state.db.activityLog.create).not.toHaveBeenCalled();
    });

    it('quarantines an accepted legacy batch at the worker wake gate after a security bump', async () => {
        const state = processorDatabase({ outstanding: 1 });
        const legacyFingerprint = buildLegacyUserAuthorizationVersion(authorizationUser());
        state.db.mobileSyncBatch.findFirst.mockResolvedValue({
            id: 'batch-id',
            companyId: COMPANY_ID,
            userId: USER_ID,
            deviceId: 'device-id',
            facilityId: FACILITY_ID,
            authzFingerprint: legacyFingerprint,
            status: 'ACCEPTED',
        });
        const bumpedAuthority = accountAuthority();
        bumpedAuthority.principal.securityVersion = 2;
        vi.mocked(accountAuthorityService.lockMobileAccountAuthority).mockResolvedValueOnce(
            bumpedAuthority as never,
        );
        const processor = createMobileSyncProcessor({
            tenantDb: () => state.db as never,
            now: () => new Date('2026-08-12T10:00:00.000Z'),
        });

        await expect(processor.processBatch(COMPANY_ID, 'batch-id')).resolves.toEqual({
            processed: 0,
            outstanding: 0,
            restricted: true,
        });
        expect(state.db.mobileSyncOperation.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                status: 'QUARANTINED',
                errorCode: 'MOBILE_AUTHORIZATION_STALE',
            }),
        }));
        expect(state.db.mobileSyncOperation.findMany).not.toHaveBeenCalled();
        expect(state.db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(state.db.activityLog.create).not.toHaveBeenCalled();
    });

    it('honors the live field-operations kill switch at the batch wake gate before domain work', async () => {
        const state = processorDatabase({ outstanding: 1 });
        vi.mocked(accountAuthorityService.lockMobileAccountAuthority).mockResolvedValueOnce(
            accountAuthority('FULL', UserRole.ADMIN, { mobileFieldOperationsDisabled: true }) as never,
        );
        const processor = createMobileSyncProcessor({
            tenantDb: () => state.db as never,
            now: () => new Date('2026-08-12T10:00:00.000Z'),
        });

        await expect(processor.processBatch(COMPANY_ID, 'batch-id')).resolves.toEqual({
            processed: 0,
            outstanding: 0,
            restricted: true,
        });
        expect(state.db.mobileSyncOperation.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                batchId: 'batch-id',
                status: { in: ['ACCEPTED', 'PROCESSING', 'RETRYABLE'] },
            }),
            data: expect.objectContaining({
                status: 'QUARANTINED',
                errorCode: 'MOBILE_AUTHORIZATION_STALE',
            }),
        }));
        expect(state.db.mobileSyncOperation.findMany).not.toHaveBeenCalled();
        expect(state.db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(state.db.mobileChangeEvent.create).not.toHaveBeenCalled();
        expect(state.db.activityLog.create).not.toHaveBeenCalled();
    });

    it('atomically quarantines every nonterminal operation and completes the batch when grace expires before an exact retry', async () => {
        const state = processorDatabase({
            operationOverrides: {
                status: 'RETRYABLE',
                availableAt: new Date('2026-08-12T09:59:00.000Z'),
            },
        });
        vi.mocked(accountAuthorityService.lockMobileAccountAuthority).mockResolvedValueOnce(
            accountAuthority('READ_ONLY') as never,
        );
        const processor = createMobileSyncProcessor({
            tenantDb: () => state.db as never,
            now: () => new Date('2026-08-12T10:00:30.000Z'),
        });

        await expect(processor.processOperation(COMPANY_ID, 'receipt-id')).resolves.toEqual({
            state: 'QUARANTINED', operationId: 'receipt-id',
        });
        expect(accountAuthorityService.lockMobileAccountAuthority).toHaveBeenCalledWith(
            state.db,
            { companyId: COMPANY_ID, principalId: USER_ID },
        );
        expect(state.db.mobileSyncOperation.updateMany).toHaveBeenCalledWith({
            where: {
                batchId: 'batch-id',
                companyId: COMPANY_ID,
                userId: USER_ID,
                deviceId: 'device-id',
                facilityId: FACILITY_ID,
                status: { in: ['ACCEPTED', 'PROCESSING', 'RETRYABLE'] },
            },
            data: {
                status: 'QUARANTINED',
                processedAt: new Date('2026-08-12T10:00:00.000Z'),
                lockedAt: null,
                lockToken: null,
                retryAfterSeconds: null,
                errorCode: 'MOBILE_ACCOUNT_READ_ONLY',
                errorMessage: 'Mobile account is read only',
            },
        });
        expect(state.db.mobileSyncBatch.updateMany).toHaveBeenCalledWith({
            where: {
                id: 'batch-id',
                companyId: COMPANY_ID,
                userId: USER_ID,
                deviceId: 'device-id',
                facilityId: FACILITY_ID,
                status: { in: ['ACCEPTED', 'PROCESSING'] },
            },
            data: { status: 'COMPLETED', completedAt: new Date('2026-08-12T10:00:00.000Z') },
        });
        expect(state.db.$executeRaw).not.toHaveBeenCalled();
        expect(state.db.$queryRaw).not.toHaveBeenCalled();
        expect(state.db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(state.db.mobileChangeEvent.create).not.toHaveBeenCalled();
        expect(state.db.activityLog.create).not.toHaveBeenCalled();
    });

    it('fails closed to a technical retry when central account authority is unavailable', async () => {
        const state = processorDatabase();
        vi.mocked(accountAuthorityService.lockMobileAccountAuthority).mockRejectedValueOnce(
            new Error('authority database unavailable'),
        );
        const processor = createMobileSyncProcessor({
            tenantDb: () => state.db as never,
            now: () => new Date('2026-08-12T10:00:00.000Z'),
            random: () => 0,
        });

        await expect(processor.processOperation(COMPANY_ID, 'receipt-id')).resolves.toEqual({
            state: 'RETRYABLE', operationId: 'receipt-id',
        });
        expect(state.db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(state.db.mobileChangeEvent.create).not.toHaveBeenCalled();
        expect(state.db.activityLog.create).not.toHaveBeenCalled();
        expect(state.db.mobileSyncOperation.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'RETRYABLE', errorCode: 'MOBILE_OPERATION_RETRYABLE' }),
        }));
    });

    it('rolls an authorization-lock outage back to retry instead of quarantining the batch', async () => {
        const state = processorDatabase();
        state.db.$queryRaw.mockRejectedValueOnce(new Error('authorization lock database unavailable'));
        const processor = createMobileSyncProcessor({
            tenantDb: () => state.db as never,
            now: () => new Date('2026-08-12T10:00:00.000Z'),
            random: () => 0,
        });

        await expect(processor.processOperation(COMPANY_ID, 'receipt-id')).resolves.toEqual({
            state: 'RETRYABLE', operationId: 'receipt-id',
        });
        expect(state.db.mobileSyncOperation.updateMany.mock.calls).not.toEqual(expect.arrayContaining([
            [expect.objectContaining({ data: expect.objectContaining({ status: 'QUARANTINED' }) })],
        ]));
        expect(state.db.mobileSyncBatch.updateMany).not.toHaveBeenCalled();
        expect(state.db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(state.db.mobileChangeEvent.create).not.toHaveBeenCalled();
        expect(state.db.activityLog.create).not.toHaveBeenCalled();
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
        expect(state.db.$queryRaw).toHaveBeenCalledTimes(4);
        const contextQuery = state.db.$queryRaw.mock.calls
            .map((call) => call[0] as { strings?: readonly string[]; values?: readonly unknown[] })
            .find((query) => query.strings?.join(' ').includes("set_config('neryth.mobile_operation_id'"))!;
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

    it('quarantines and finalizes a restricted batch before waking future domain retries', async () => {
        const state = processorDatabase({ outstanding: 1 });
        state.db.mobileSyncOperation.findMany.mockResolvedValueOnce([{
            ...state.stored,
            status: 'RETRYABLE',
            availableAt: new Date('2026-08-13T10:00:00.000Z'),
        }]);
        vi.mocked(accountAuthorityService.lockMobileAccountAuthority).mockResolvedValueOnce(
            accountAuthority('BLOCKED') as never,
        );
        const processor = createMobileSyncProcessor({
            tenantDb: () => state.db as never,
            now: () => new Date('2026-08-12T10:00:00.000Z'),
        });

        await expect(processor.processBatch(COMPANY_ID, 'batch-id')).resolves.toEqual({
            processed: 0, outstanding: 0, restricted: true,
        });
        expect(state.db.mobileSyncOperation.findMany).not.toHaveBeenCalled();
        expect(state.db.mobileSyncOperation.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                batchId: 'batch-id',
                companyId: COMPANY_ID,
                userId: USER_ID,
                deviceId: 'device-id',
                facilityId: FACILITY_ID,
                status: { in: ['ACCEPTED', 'PROCESSING', 'RETRYABLE'] },
            }),
            data: expect.objectContaining({
                status: 'QUARANTINED',
                errorCode: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
            }),
        }));
        expect(state.db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(state.db.mobileChangeEvent.create).not.toHaveBeenCalled();
        expect(state.db.activityLog.create).not.toHaveBeenCalled();
    });

    describe('meter reading and completion in one batch (review points 4 and 6)', () => {
        const PART_ID = '00000000-0000-4000-8000-000000000020';

        function batchOf(order: 'measurement-first' | 'completion-first') {
            const state = processorDatabase();
            // A stored operation always has its server receipt time; the audit row records it next to the device time.
            const base = { ...state.stored, createdAt: new Date('2026-08-12T10:00:00.000Z') };
            const measurement = {
                ...base, id: 'measurement-row', opId: '00000000-0000-4000-8000-000000000011',
                operationType: 'MEASUREMENT_APPEND', entityType: 'Part', entityId: PART_ID,
                payload: { expectedVersion: 4, reading: 1010 }, batchOrder: 0,
            };
            const completion = {
                ...base, id: 'completion-row', opId: '00000000-0000-4000-8000-000000000012',
                operationType: 'WORK_ORDER_COMPLETION_SUBMIT', entityType: 'WorkOrder', entityId: ENTITY_ID,
                payload: { expectedVersion: 4 }, batchOrder: 1,
            };
            const events: string[] = [];
            state.db.mobileSyncOperation.findMany.mockResolvedValue(
                order === 'measurement-first' ? [measurement, completion] : [completion, measurement],
            );
            state.db.mobileSyncOperation.findFirst.mockImplementation(async (input: unknown) => {
                const { where, select } = input as { where?: { id?: string }; select?: Record<string, unknown> };
                const row = where?.id === completion.id ? completion : measurement;
                if (select?.attemptCount) return { attemptCount: 1 };
                events.push(`load:${row.operationType}`);
                return row;
            });
            state.db.activityLog.create.mockImplementation(async (input: { data: { metadata?: { operationType?: string } } }) => {
                events.push(`applied:${input.data.metadata?.operationType}`);
                return {};
            });
            state.db.workOrder.findFirst.mockResolvedValue({
                id: ENTITY_ID, status: 'IN_PROGRESS', version: 4, facilityId: FACILITY_ID, partId: PART_ID,
                title: 'Main engine', description: null, createdAt: new Date('2026-01-01T00:00:00.000Z'),
            });
            state.db.workOrderChecklist.findFirst.mockResolvedValue(null);
            return { state, events };
        }

        it.each(['measurement-first', 'completion-first'] as const)(
            'holds the completion until the earlier reading has been applied (%s arrival)',
            async (arrival) => {
                const { state, events } = batchOf(arrival);
                const processor = createMobileSyncProcessor({
                    tenantDb: () => state.db as never, now: () => new Date('2026-08-12T10:00:00.000Z'), concurrency: 4,
                });

                await processor.processBatch(COMPANY_ID, 'batch-id');

                expect(events.indexOf('applied:MEASUREMENT_APPEND')).toBeGreaterThanOrEqual(0);
                expect(events.indexOf('load:WORK_ORDER_COMPLETION_SUBMIT'))
                    .toBeGreaterThan(events.indexOf('applied:MEASUREMENT_APPEND'));
            },
        );

        it('keeps holding the completion while the reading waits for a retry, and releases it when the reading fails for good', async () => {
            const retrying = batchOf('measurement-first');
            retrying.state.db.part.findFirst.mockRejectedValue(new Error('database briefly unavailable'));
            await createMobileSyncProcessor({
                tenantDb: () => retrying.state.db as never, now: () => new Date('2026-08-12T10:00:00.000Z'), random: () => 0, concurrency: 4,
            }).processBatch(COMPANY_ID, 'batch-id');
            expect(retrying.events).toContain('load:MEASUREMENT_APPEND');
            expect(retrying.events).not.toContain('load:WORK_ORDER_COMPLETION_SUBMIT');

            const rejected = batchOf('measurement-first');
            rejected.state.db.part.findFirst.mockResolvedValue({ id: PART_ID, version: 4, currentRunningHours: 10, runningHoursEnabled: false });
            await createMobileSyncProcessor({
                tenantDb: () => rejected.state.db as never, now: () => new Date('2026-08-12T10:00:00.000Z'), concurrency: 4,
            }).processBatch(COMPANY_ID, 'batch-id');
            expect(rejected.events).toContain('load:WORK_ORDER_COMPLETION_SUBMIT');
        });

        it('stops holding the completion once the retrying reading has had 5 attempts', async () => {
            const stuck = batchOf('measurement-first');
            const rows = await stuck.state.db.mobileSyncOperation.findMany();
            for (const row of rows as Array<{ operationType: string; attemptCount: number }>) {
                if (row.operationType === 'MEASUREMENT_APPEND') row.attemptCount = 5;
            }
            stuck.state.db.part.findFirst.mockRejectedValue(new Error('same failure every time'));
            await createMobileSyncProcessor({
                tenantDb: () => stuck.state.db as never, now: () => new Date('2026-08-12T10:00:00.000Z'), random: () => 0, concurrency: 4,
            }).processBatch(COMPANY_ID, 'batch-id');
            expect(stuck.events).toContain('load:WORK_ORDER_COMPLETION_SUBMIT');
        });

        it('runs the planned-work-order rule for the measured part once the reading has committed', async () => {
            const { state } = batchOf('measurement-first');
            const processor = createMobileSyncProcessor({
                tenantDb: () => state.db as never, now: () => new Date('2026-08-12T10:00:00.000Z'),
            });

            await expect(processor.processOperation(COMPANY_ID, 'measurement-row')).resolves.toMatchObject({ state: 'APPLIED' });

            expect(generatePlannedWorkOrderForPart).toHaveBeenCalledWith(COMPANY_ID, PART_ID);
        });

        it('does not run it for other operations, and a scheduler failure does not touch the applied reading', async () => {
            vi.mocked(generatePlannedWorkOrderForPart).mockClear();
            const comment = processorDatabase();
            await createMobileSyncProcessor({ tenantDb: () => comment.db as never, now: () => new Date('2026-08-12T10:00:00.000Z') })
                .processOperation(COMPANY_ID, 'receipt-id');
            expect(generatePlannedWorkOrderForPart).not.toHaveBeenCalled();

            vi.mocked(generatePlannedWorkOrderForPart).mockRejectedValueOnce(new Error('scheduler down'));
            const { state } = batchOf('measurement-first');
            await expect(createMobileSyncProcessor({ tenantDb: () => state.db as never, now: () => new Date('2026-08-12T10:00:00.000Z') })
                .processOperation(COMPANY_ID, 'measurement-row')).resolves.toMatchObject({ state: 'APPLIED' });
        });
    });
});
