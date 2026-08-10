import { Prisma, UserRole } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { buildUserAuthorizationVersion } from '../utils/userAuthorizationVersion';
import {
    applyMobileOperation,
    createMobileSyncProcessor,
    mobileEntitySerializationKey,
    writeOperationChangeEvents,
} from './mobileSyncProcessor';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000002';
const FACILITY_ID = '00000000-0000-4000-8000-000000000003';
const ENTITY_ID = '00000000-0000-4000-8000-000000000004';
const actor = { id: USER_ID, companyId: COMPANY_ID, name: 'Crew', role: UserRole.TECHNICIAN };

function operation(operationType: string, payload: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
    return {
        id: 'receipt-id',
        opId: '00000000-0000-4000-8000-000000000010',
        operationType,
        entityType: 'WorkOrder',
        entityId: ENTITY_ID,
        facilityId: FACILITY_ID,
        companyId: COMPANY_ID,
        baseVersion: null,
        payloadHash: 'a'.repeat(64),
        clientTimestamp: new Date('2026-08-05T01:00:00.000Z'),
        payload,
        ...overrides,
    };
}

describe('mobile operation processors', () => {
    it('builds PostgreSQL-safe unambiguous advisory-lock keys for every scope component', () => {
        const first = mobileEntitySerializationKey(operation('COMMENT_APPEND', { content: 'x' }, {
            companyId: 'tenant|a',
            facilityId: 'facility',
            entityId: 'entity|one\u0000tail',
        }));
        const delimiterCollision = mobileEntitySerializationKey(operation('COMMENT_APPEND', { content: 'x' }, {
            companyId: 'tenant',
            facilityId: 'a|facility',
            entityId: 'entity|one\u0000tail',
        }));
        const foreignFacility = mobileEntitySerializationKey(operation('COMMENT_APPEND', { content: 'x' }, {
            companyId: 'tenant|a',
            facilityId: 'facility-other',
            entityId: 'entity|one\u0000tail',
        }));

        expect(first).not.toContain('\u0000');
        expect(first).not.toBe(delimiterCollision);
        expect(first).not.toBe(foreignFacility);
        expect(first).toBe(mobileEntitySerializationKey(operation('COMMENT_APPEND', { content: 'x' }, {
            companyId: 'tenant|a',
            facilityId: 'facility',
            entityId: 'entity|one\u0000tail',
        })));
    });

    it('rejects every P0 operation when its signed entity type is mismatched', async () => {
        const operationTypes = [
            'WORK_ORDER_START',
            'WORK_ORDER_PAUSE',
            'WORK_ORDER_COMPLETION_SUBMIT',
            'CHECKLIST_ITEM_CAS',
            'MEASUREMENT_APPEND',
            'COMMENT_APPEND',
            'TIME_ENTRY_APPEND',
            'EVIDENCE_DESCRIPTOR_APPEND',
            'INVENTORY_CONSUMPTION_APPEND',
        ];
        for (const operationType of operationTypes) {
            await expect(applyMobileOperation(
                {},
                operation(operationType, {}, { entityType: 'PoisonedEntity' }),
                actor,
            ), operationType).rejects.toMatchObject({
                state: 'REJECTED',
                code: 'MOBILE_OPERATION_ENTITY_TYPE_MISMATCH',
            });
        }
    });

    it('uses the server FSM and optimistic version for start/pause instead of client status overwrite', async () => {
        const tx = {
            workOrder: {
                findFirst: vi.fn().mockResolvedValue({ id: ENTITY_ID, status: 'OPEN', version: 4, facilityId: FACILITY_ID, partId: null }),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
        };
        const result = await applyMobileOperation(tx, operation('WORK_ORDER_START', { expectedVersion: 4 }), actor);
        expect(result).toMatchObject({ serverVersion: '5', payload: { status: 'IN_PROGRESS', version: 5 } });
        expect(tx.workOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ status: 'OPEN', version: 4, facilityId: FACILITY_ID }),
            data: { status: 'IN_PROGRESS', version: { increment: 1 } },
        }));
        expect(tx.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ assignedToId: USER_ID, facilityId: FACILITY_ID }),
        }));
    });

    it('fails checklist compare-and-set when the server value changed', async () => {
        const tx = {
            workOrderChecklist: {
                findFirst: vi.fn().mockResolvedValue({ id: ENTITY_ID, isCompleted: true }),
                updateMany: vi.fn(),
            },
        };
        await expect(applyMobileOperation(tx, operation('CHECKLIST_ITEM_CAS', {
            workOrderId: '00000000-0000-4000-8000-000000000011',
            expectedCompleted: false,
            newCompleted: true,
        }, { entityType: 'WorkOrderChecklist' }), actor)).rejects.toMatchObject({ state: 'CONFLICT', code: 'CHECKLIST_CAS_CONFLICT' });
        expect(tx.workOrderChecklist.updateMany).not.toHaveBeenCalled();
        expect(tx.workOrderChecklist.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                workOrder: expect.objectContaining({ assignedToId: USER_ID, facilityId: FACILITY_ID }),
            }),
        }));
    });

    it('returns a canonical conflict instead of forcing an invalid work-order FSM transition', async () => {
        const tx = {
            workOrder: {
                findFirst: vi.fn().mockResolvedValue({ id: ENTITY_ID, status: 'COMPLETED', version: 4, facilityId: FACILITY_ID, partId: null }),
                updateMany: vi.fn(),
            },
        };
        await expect(applyMobileOperation(tx, operation('WORK_ORDER_START', { expectedVersion: 4 }), actor))
            .rejects.toMatchObject({ state: 'CONFLICT', code: 'WORK_ORDER_STATE_CONFLICT' });
        expect(tx.workOrder.updateMany).not.toHaveBeenCalled();
    });

    it('never applies a lower meter value or stale part version as last-write-wins', async () => {
        const tx = {
            part: {
                findFirst: vi.fn().mockResolvedValue({ id: ENTITY_ID, version: 7, currentRunningHours: 900, runningHoursEnabled: true }),
                updateMany: vi.fn(),
            },
            runningHoursLog: { create: vi.fn() },
        };
        await expect(applyMobileOperation(tx, operation('MEASUREMENT_APPEND', {
            reading: 899,
            expectedVersion: 7,
        }, { entityType: 'Part' }), actor)).rejects.toMatchObject({ state: 'CONFLICT', code: 'MEASUREMENT_VERSION_CONFLICT' });
        expect(tx.part.updateMany).not.toHaveBeenCalled();
        expect(tx.runningHoursLog.create).not.toHaveBeenCalled();
    });

    it('uses inventory version CAS and an immutable command/movement instead of stock LWW', async () => {
        const commandId = '00000000-0000-4000-8000-000000000020';
        const itemId = '00000000-0000-4000-8000-000000000021';
        const tx = {
            workOrder: {
                findFirst: vi.fn().mockResolvedValue({ id: ENTITY_ID, status: 'IN_PROGRESS', version: 2, facilityId: FACILITY_ID, partId: null }),
            },
            inventoryCommand: {
                create: vi.fn().mockResolvedValue({ id: commandId }),
                findFirst: vi.fn().mockResolvedValue({ id: commandId, companyId: COMPANY_ID, kind: 'WORK_ORDER_CONSUME', workOrderFacilityId: FACILITY_ID }),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
            inventoryItem: {
                findFirst: vi.fn()
                    .mockResolvedValueOnce({ id: itemId, name: 'Seal', unit: 'pcs', partNumber: 'S-1' })
                    .mockResolvedValueOnce({ id: itemId, currentStock: new Prisma.Decimal('10'), version: 3, facilityId: FACILITY_ID }),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
            stockMovement: { create: vi.fn().mockResolvedValue({ id: 'movement-1' }) },
            workOrderMaterialLine: {
                findFirst: vi.fn().mockResolvedValue(null),
                create: vi.fn().mockResolvedValue({ id: 'line-1' }),
                updateMany: vi.fn(),
            },
        };
        const result = await applyMobileOperation(tx, operation('INVENTORY_CONSUMPTION_APPEND', {
            items: [{ inventoryItemId: itemId, quantity: '2', expectedVersion: 3 }],
            reason: 'Pump overhaul',
        }), actor);
        expect(result.payload).toMatchObject({ commandId, movementIds: ['movement-1'] });
        expect(tx.inventoryItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: itemId,
                version: { equals: 3, lt: 2_147_483_647 },
                currentStock: expect.objectContaining({ gte: expect.any(Prisma.Decimal) }),
            }),
            data: expect.objectContaining({ currentStock: { decrement: expect.any(Prisma.Decimal) }, version: { increment: 1 } }),
        }));
        expect(tx.stockMovement.create).toHaveBeenCalledTimes(1);
        expect(tx.workOrderMaterialLine.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ inventoryItemId: itemId, issuedQuantity: expect.any(Prisma.Decimal) }),
        }));
    });

    it('keeps uncleared evidence quarantined when scanner/provider evidence is absent', async () => {
        const tx = {
            workOrder: { findFirst: vi.fn().mockResolvedValue({ id: ENTITY_ID, status: 'IN_PROGRESS', version: 1, facilityId: FACILITY_ID }) },
            mobileAttachmentUpload: {
                findFirst: vi.fn().mockResolvedValue({ id: 'attachment', state: 'PENDING_SCAN', declaredMimeType: 'image/jpeg', declaredSha256: 'a'.repeat(64), fileName: 'evidence.jpg' }),
            },
            workOrderComment: { create: vi.fn() },
        };
        await expect(applyMobileOperation(tx, operation('EVIDENCE_DESCRIPTOR_APPEND', {
            attachmentId: 'attachment',
        }), actor)).rejects.toMatchObject({ state: 'QUARANTINED', code: 'MOBILE_ATTACHMENT_NOT_CLEARED' });
        expect(tx.workOrderComment.create).not.toHaveBeenCalled();
    });

    it('routes every manager-authored append event to the current assignee and requester, not the actor', async () => {
        const tx = { mobileChangeEvent: { create: vi.fn().mockResolvedValue({}) } };
        const managerId = '00000000-0000-4000-8000-000000000050';
        const assigneeId = '00000000-0000-4000-8000-000000000051';
        const requesterId = '00000000-0000-4000-8000-000000000052';
        for (const operationType of [
            'COMMENT_APPEND',
            'TIME_ENTRY_APPEND',
            'EVIDENCE_DESCRIPTOR_APPEND',
            'INVENTORY_CONSUMPTION_APPEND',
            'MEASUREMENT_APPEND',
        ]) {
            tx.mobileChangeEvent.create.mockClear();
            await writeOperationChangeEvents(
                tx,
                operation(operationType, { content: 'Manager append' }, {
                    userId: managerId,
                    ...(operationType === 'MEASUREMENT_APPEND' ? { entityType: 'Part' } : {}),
                }),
                {
                    serverVersion: `${operationType}-1`,
                    payload: {
                        workOrderId: ENTITY_ID,
                        actorId: managerId,
                        assignedToId: assigneeId,
                    },
                },
                [{ id: ENTITY_ID, assignedToId: assigneeId, createdById: requesterId }],
            );

            expect(tx.mobileChangeEvent.create.mock.calls.map(([input]) => ({
                audienceType: input.data.audienceType,
                audienceUserId: input.data.audienceUserId,
            })), operationType).toEqual([
                { audienceType: 'FACILITY', audienceUserId: null },
                { audienceType: 'ASSIGNEE', audienceUserId: assigneeId },
                { audienceType: 'REQUESTER', audienceUserId: requesterId },
            ]);
            const requesterPayload = tx.mobileChangeEvent.create.mock.calls[2][0].data.payload;
            expect(requesterPayload, operationType).not.toHaveProperty('actorId');
            expect(requesterPayload, operationType).not.toHaveProperty('assignedToId');
        }
    });

    it('rolls back partial domain writes before persisting a terminal conflict receipt', async () => {
        const timestamp = new Date('2026-08-05T01:00:00.000Z');
        const deviceId = '00000000-0000-4000-8000-000000000030';
        const user = {
            id: USER_ID,
            companyId: COMPANY_ID,
            email: 'crew@example.com',
            passwordHash: 'hash',
            role: UserRole.TECHNICIAN,
            invitedById: null,
            rankId: null,
            status: 'APPROVED',
            isActive: true,
            emailVerified: true,
            deletedAt: null,
            mobileDeletionRequestedAt: null,
            createdAt: timestamp,
            updatedAt: timestamp,
            rank: null,
            name: 'Crew',
        };
        const authzFingerprint = buildUserAuthorizationVersion(user);
        const durableOperation = {
            ...operation('WORK_ORDER_COMPLETION_SUBMIT', { expectedVersion: 1 }),
            userId: USER_ID,
            deviceId,
            dependencyIds: [],
            status: 'ACCEPTED',
            availableAt: timestamp,
            batch: { authzFingerprint, deviceSessionId: 'mobile-session-1' },
        };
        const partialMaintenanceRows: Array<{ id: string }> = [];
        const db: any = {
            mobileSyncOperation: {
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                findFirst: vi.fn(async (args: any) => args.include
                    ? durableOperation
                    : {
                        id: durableOperation.id,
                        opId: durableOperation.opId,
                        userId: USER_ID,
                        facilityId: FACILITY_ID,
                        entityType: durableOperation.entityType,
                        entityId: durableOperation.entityId,
                        operationType: durableOperation.operationType,
                    }),
                findMany: vi.fn().mockResolvedValue([]),
            },
            user: { findFirst: vi.fn().mockResolvedValue(user) },
            company: {
                findFirst: vi.fn().mockResolvedValue({
                    features: {},
                    isActive: true,
                    status: 'active',
                    subscriptionEndDate: null,
                    trialEndsAt: null,
                }),
            },
            facility: { findFirst: vi.fn().mockResolvedValue({ id: FACILITY_ID, sector: 'MARITIME', slaEnabled: true }) },
            mobileDevice: {
                findFirst: vi.fn().mockResolvedValue({
                    id: deviceId,
                    sessionId: 'mobile-session-1',
                    authzFingerprint,
                }),
            },
            facilityAssignment: { findFirst: vi.fn().mockResolvedValue({ id: 'assignment' }) },
            workOrder: {
                findFirst: vi.fn().mockResolvedValue({
                    id: ENTITY_ID,
                    status: 'IN_PROGRESS',
                    version: 1,
                    facilityId: FACILITY_ID,
                    partId: '00000000-0000-4000-8000-000000000031',
                    title: 'Pump overhaul',
                    description: null,
                }),
                updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            },
            maintenanceRecord: {
                create: vi.fn(async () => {
                    const row = { id: 'maintenance-record-1' };
                    partialMaintenanceRows.push(row);
                    return row;
                }),
            },
            mobileChangeEvent: { create: vi.fn() },
            activityLog: { create: vi.fn().mockResolvedValue({}) },
            $executeRaw: vi.fn().mockResolvedValue(1),
            $queryRaw: vi.fn().mockResolvedValue([{
                id: ENTITY_ID,
                assignedToId: USER_ID,
                createdById: null,
            }]),
        };
        db.$transaction = vi.fn(async (callback: (tx: any) => Promise<unknown>) => {
            const previousLength = partialMaintenanceRows.length;
            try {
                return await callback(db);
            } catch (error) {
                partialMaintenanceRows.splice(previousLength);
                throw error;
            }
        });
        const processor = createMobileSyncProcessor({ tenantDb: () => db, now: () => timestamp });
        await expect(processor.processOperation(COMPANY_ID, durableOperation.id))
            .resolves.toMatchObject({ state: 'CONFLICT', operationId: durableOperation.id });
        expect(partialMaintenanceRows).toHaveLength(0);
        expect(db.mobileChangeEvent.create).not.toHaveBeenCalled();
        expect(db.mobileSyncOperation.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'CONFLICT', errorCode: 'WORK_ORDER_STATE_CONFLICT' }),
        }));
        expect(db.$executeRaw).toHaveBeenCalledTimes(1);
        expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('commits each claim attempt outside the rolled-back domain transaction and escalates bounded retry backoff', async () => {
        let attemptCount = 0;
        let status = 'ACCEPTED';
        const retrySeconds: number[] = [];
        const operationUpdates = vi.fn(async ({ data }: any) => {
            if (data.status === 'PROCESSING') {
                status = 'PROCESSING';
                attemptCount += 1;
            } else if (data.status === 'RETRYABLE') {
                status = 'RETRYABLE';
                retrySeconds.push(data.retryAfterSeconds);
            }
            return { count: 1 };
        });
        const db: any = {
            mobileSyncOperation: {
                updateMany: operationUpdates,
                findFirst: vi.fn().mockImplementation(async () => ({ attemptCount })),
            },
            $transaction: vi.fn().mockRejectedValue(new Error('simulated rolled-back domain transaction')),
        };
        const retryNow = new Date('2026-08-05T01:00:00.000Z');
        const processor = createMobileSyncProcessor({ tenantDb: () => db, now: () => retryNow, random: () => 1 });

        for (let index = 0; index < 10; index += 1) {
            await expect(processor.processOperation(COMPANY_ID, 'retry-operation'))
                .resolves.toMatchObject({ state: 'RETRYABLE' });
            expect(status).toBe('RETRYABLE');
        }
        expect(attemptCount).toBe(10);
        expect(retrySeconds.slice(0, 3)).toEqual([2, 4, 8]);
        expect(retrySeconds.at(-1)).toBe(300);
        expect(db.$transaction).toHaveBeenCalledTimes(10);
        for (let index = 0; index < operationUpdates.mock.calls.length; index += 2) {
            const claim = operationUpdates.mock.calls[index][0];
            const retry = operationUpdates.mock.calls[index + 1][0];
            expect(claim.data.lockToken).toMatch(/^[0-9a-f-]{36}$/i);
            expect(retry.where.lockToken).toBe(claim.data.lockToken);
            expect(retry.data.lockToken).toBeNull();
        }
    });

    it('rechecks every worker-time lifecycle and authorization boundary before touching the entity', async () => {
        const timestamp = new Date('2026-08-05T01:00:00.000Z');
        const baseUser = {
            id: USER_ID,
            companyId: COMPANY_ID,
            email: 'crew@example.com',
            passwordHash: 'hash',
            role: UserRole.TECHNICIAN,
            invitedById: null,
            rankId: null,
            status: 'APPROVED',
            isActive: true,
            emailVerified: true,
            deletedAt: null,
            mobileDeletionRequestedAt: null,
            createdAt: timestamp,
            updatedAt: timestamp,
            rank: null,
            name: 'Crew',
        };
        const cases = [
            { label: 'company suspended', company: { status: 'suspended' } },
            { label: 'mobile kill switch', company: { features: { mobileAccessDisabled: true } } },
            { label: 'deletion pending', user: { mobileDeletionRequestedAt: timestamp } },
            { label: 'device session revoked', device: null },
            { label: 'facility assignment removed', assignment: null },
            { label: 'work order reassigned before row lock', parentRows: [], expectedState: 'REJECTED' },
        ];
        for (const hostile of cases) {
            const currentUser = { ...baseUser, ...(hostile.user ?? {}) };
            const authzFingerprint = buildUserAuthorizationVersion(currentUser);
            const durableOperation = {
                ...operation('COMMENT_APPEND', { content: 'Inspection complete' }),
                userId: USER_ID,
                deviceId: '00000000-0000-4000-8000-000000000030',
                dependencyIds: [],
                status: 'PROCESSING',
                availableAt: timestamp,
                batchId: '00000000-0000-4000-8000-000000000040',
                batch: { authzFingerprint, deviceSessionId: 'mobile-session-1' },
            };
            const workOrderFind = vi.fn();
            const db: any = {
                mobileSyncOperation: {
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                    findFirst: vi.fn(async (args: any) => args.include ? durableOperation : durableOperation),
                    findMany: vi.fn().mockResolvedValue([]),
                },
                user: { findFirst: vi.fn().mockResolvedValue(currentUser) },
                company: {
                    findFirst: vi.fn().mockResolvedValue({
                        features: {},
                        isActive: true,
                        status: 'active',
                        subscriptionEndDate: null,
                        trialEndsAt: null,
                        ...(hostile.company ?? {}),
                    }),
                },
                facility: { findFirst: vi.fn().mockResolvedValue({ id: FACILITY_ID, sector: 'MARITIME', slaEnabled: true }) },
                mobileDevice: {
                    findFirst: vi.fn().mockResolvedValue(hostile.device === null ? null : {
                        id: durableOperation.deviceId,
                        sessionId: 'mobile-session-1',
                        authzFingerprint,
                    }),
                },
                facilityAssignment: {
                    findFirst: vi.fn().mockResolvedValue(hostile.assignment === null ? null : { id: 'assignment' }),
                },
                workOrder: { findFirst: workOrderFind },
                activityLog: { create: vi.fn().mockResolvedValue({}) },
                $executeRaw: vi.fn().mockResolvedValue(1),
                $queryRaw: vi.fn().mockResolvedValueOnce(hostile.parentRows ?? [{
                    id: ENTITY_ID,
                    assignedToId: USER_ID,
                    createdById: null,
                }]),
            };
            db.$transaction = vi.fn(async (callback: (tx: any) => Promise<unknown>) => callback(db));
            const processor = createMobileSyncProcessor({ tenantDb: () => db, now: () => timestamp });
            await expect(processor.processOperation(COMPANY_ID, durableOperation.id), hostile.label)
                .resolves.toMatchObject({ state: hostile.expectedState ?? 'QUARANTINED' });
            expect(workOrderFind, hostile.label).not.toHaveBeenCalled();
            expect(db.mobileDevice.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({
                    sessionId: 'mobile-session-1',
                    refreshExpiresAt: { gt: timestamp },
                    revokedAt: null,
                }),
            }));
        }
    });
});
