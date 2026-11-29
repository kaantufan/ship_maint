import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    buildLegacyUserAuthorizationVersion,
    buildUserAuthorizationVersion,
} from '../utils/userAuthorizationVersion';
import * as inventoryService from './inventoryService';
import { notifyMobileRecordChanged } from './mobileDeliveryNotifier';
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
                ...workOrderOverrides,
            }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        maintenanceRecord: { create: vi.fn().mockResolvedValue({ id: 'maintenance-record' }) },
        workOrderChecklist: {
            findFirst: vi.fn().mockResolvedValue({ id: ENTITY_ID, isCompleted: false, workOrder: { status: 'IN_PROGRESS' } }),
            findMany: vi.fn().mockResolvedValue([{ id: ENTITY_ID, description: 'Check seal' }]),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        mobileSyncOperation: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null) },
        part: {
            findFirst: vi.fn().mockResolvedValue({ id: ENTITY_ID, version: 4, currentRunningHours: 10, runningHoursEnabled: true }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        runningHoursLog: { create: vi.fn().mockResolvedValue({ id: 'reading-id' }) },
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

    it('records offline work at the device time when it is plausible and at server time otherwise', async () => {
        vi.useFakeTimers();
        try {
            const serverNow = new Date('2026-08-12T12:00:00.000Z');
            vi.setSystemTime(serverNow);
            const created = new Date('2026-08-10T00:00:00.000Z');
            const completion = (clientTimestamp: string) => operation('WORK_ORDER_COMPLETION_SUBMIT', { expectedVersion: 4 }, {
                clientTimestamp: new Date(clientTimestamp),
            }) as never;
            const cases = [
                ['2026-08-12T10:00:00.000Z', new Date('2026-08-12T10:00:00.000Z')],
                ['2026-08-12T12:03:00.000Z', serverNow], // within skew: clamped to now
                ['2026-08-12T13:00:00.000Z', serverNow], // device clock ahead
                ['2026-08-09T23:00:00.000Z', serverNow], // before the work order existed
                ['2026-07-01T10:00:00.000Z', serverNow], // older than any offline grant
            ] as const;
            for (const [clientTimestamp, recorded] of cases) {
                const tx = domainDb({ status: 'IN_PROGRESS', partId: 'part-id', createdAt: created });
                tx.workOrderChecklist.findFirst.mockResolvedValue(null);
                await applyMobileOperation(tx as never, completion(clientTimestamp), actor);
                expect(tx.workOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({ completedDate: recorded }),
                }));
                expect(tx.maintenanceRecord.create).toHaveBeenCalledWith({ data: expect.objectContaining({ performedDate: recorded }) });
            }

            const interval = (startTime: string, endTime: string) => operation('TIME_ENTRY_APPEND', { startTime, endTime }) as never;
            const plausible = domainDb({ status: 'IN_PROGRESS', createdAt: created });
            await applyMobileOperation(plausible as never, interval('2026-08-12T09:00:00.000Z', '2026-08-12T10:00:00.000Z'), actor);
            expect(plausible.timeEntry.create).toHaveBeenCalledWith({ data: expect.objectContaining({
                startTime: new Date('2026-08-12T09:00:00.000Z'), endTime: new Date('2026-08-12T10:00:00.000Z'), duration: 60,
            }) });
            const ahead = domainDb({ status: 'IN_PROGRESS', createdAt: created });
            await applyMobileOperation(ahead as never, interval('2026-08-12T13:00:00.000Z', '2026-08-12T13:30:00.000Z'), actor);
            expect(ahead.timeEntry.create).toHaveBeenCalledWith({ data: expect.objectContaining({
                startTime: new Date('2026-08-12T11:30:00.000Z'), endTime: serverNow, duration: 30,
            }) });
        } finally {
            vi.useRealTimers();
        }
    });

    it('treats a start of an already started work order as satisfied and keeps the completion version check', async () => {
        const started = domainDb({ status: 'IN_PROGRESS', version: 4 });
        await expect(applyMobileOperation(started as never, operation('WORK_ORDER_START', { expectedVersion: 3 }) as never, actor))
            .resolves.toMatchObject({ serverVersion: '4', payload: { status: 'IN_PROGRESS', version: 4 } });
        expect(started.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ assignedToId: USER_ID }),
        }));
        expect(started.workOrder.updateMany).not.toHaveBeenCalled();
        await expect(applyMobileOperation(domainDb({ status: 'COMPLETED' }) as never,
            operation('WORK_ORDER_START', { expectedVersion: 4 }) as never, actor))
            .rejects.toMatchObject({ state: 'CONFLICT', code: 'WORK_ORDER_STATE_CONFLICT' });

        // The app read version 4 already IN_PROGRESS and expects 5 at completion; its start was satisfied at 4.
        const completion = operation('WORK_ORDER_COMPLETION_SUBMIT', { expectedVersion: 5 }, { deviceId: 'device-id' }) as never;
        const afterSatisfiedStart = domainDb({ status: 'IN_PROGRESS', version: 4 });
        afterSatisfiedStart.workOrderChecklist.findFirst.mockResolvedValue(null);
        afterSatisfiedStart.mobileSyncOperation.findFirst.mockResolvedValue({ id: 'start-receipt' });
        await expect(applyMobileOperation(afterSatisfiedStart as never, completion, actor))
            .resolves.toMatchObject({ serverVersion: '5', payload: { status: 'COMPLETED', version: 5 } });
        expect(afterSatisfiedStart.mobileSyncOperation.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                userId: USER_ID, deviceId: 'device-id', operationType: 'WORK_ORDER_START', entityId: ENTITY_ID,
                status: 'APPLIED', baseVersion: '4', serverVersion: '4',
            }),
        }));
        expect(afterSatisfiedStart.workOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ status: 'IN_PROGRESS', version: 4 }),
        }));

        const changedSince = domainDb({ status: 'IN_PROGRESS', version: 4 });
        changedSince.workOrderChecklist.findFirst.mockResolvedValue(null);
        await expect(applyMobileOperation(changedSince as never, completion, actor))
            .rejects.toMatchObject({ state: 'CONFLICT', code: 'WORK_ORDER_STATE_CONFLICT' });
        expect(changedSince.workOrder.updateMany).not.toHaveBeenCalled();
    });

    it('completes a job whose open checklist items were answered No on the phone and records the finding', async () => {
        const completion = operation('WORK_ORDER_COMPLETION_SUBMIT', { expectedVersion: 4 }) as never;
        const answeredNo = domainDb({ status: 'IN_PROGRESS', partId: 'part-id' });
        answeredNo.mobileSyncOperation.findMany.mockResolvedValue([
            { entityId: ENTITY_ID, payload: { workOrderId: ENTITY_ID, expectedCompleted: false, newCompleted: false } },
            { entityId: ENTITY_ID, payload: { workOrderId: ENTITY_ID, expectedCompleted: false, newCompleted: true } },
        ]);
        await expect(applyMobileOperation(answeredNo as never, completion, actor))
            .resolves.toMatchObject({ payload: { status: 'COMPLETED' } });
        expect(answeredNo.mobileSyncOperation.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                companyId: COMPANY_ID, facilityId: FACILITY_ID, userId: USER_ID,
                operationType: 'CHECKLIST_ITEM_CAS', status: 'APPLIED', entityId: { in: [ENTITY_ID] },
            }),
        }));
        expect(answeredNo.workOrderChecklist.updateMany).not.toHaveBeenCalled();
        expect(answeredNo.workOrderComment.create).toHaveBeenCalledWith({ data: expect.objectContaining({
            workOrderId: ENTITY_ID, content: 'Checklist answered No:\n- Check seal',
        }) });
        expect(answeredNo.maintenanceRecord.create).toHaveBeenCalledWith({ data: expect.objectContaining({
            notes: 'Routine check\n\nChecklist answered No:\n- Check seal',
        }) });

        // The latest answer wins, and an answer for another work order never counts.
        for (const answers of [
            [{ entityId: ENTITY_ID, payload: { workOrderId: ENTITY_ID, expectedCompleted: true, newCompleted: true } }],
            [{ entityId: ENTITY_ID, payload: { workOrderId: 'other-work-order', expectedCompleted: false, newCompleted: false } }],
        ]) {
            const unanswered = domainDb({ status: 'IN_PROGRESS' });
            unanswered.mobileSyncOperation.findMany.mockResolvedValue(answers);
            await expect(applyMobileOperation(unanswered as never, completion, actor))
                .rejects.toMatchObject({ state: 'CONFLICT', code: 'WORK_ORDER_COMPLETION_REQUIRED' });
            expect(unanswered.workOrder.updateMany).not.toHaveBeenCalled();
            expect(unanswered.workOrderComment.create).not.toHaveBeenCalled();
        }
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
});
