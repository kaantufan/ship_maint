import { UserRole } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { createMobileFieldOperationsService } from './mobileFieldOperationsService';

const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const FACILITY_ID = '33333333-3333-4333-8333-333333333333';
const FOREIGN_FACILITY_ID = '44444444-4444-4444-8444-444444444444';
const RECORD_ID = '55555555-5555-4555-8555-555555555555';
const OPERATION_ID = '66666666-6666-4666-8666-666666666666';

function auth(role: UserRole, overrides: Record<string, unknown> = {}) {
    return {
        authzFingerprint: 'authz-v1',
        device: { id: 'device-1', sessionId: 'session-1', userId: USER_ID, companyId: COMPANY_ID, platform: 'IOS' },
        user: {
            id: USER_ID,
            companyId: COMPANY_ID,
            email: 'crew@example.test',
            name: 'Crew',
            role,
            rank: role === UserRole.MANAGER ? { canApprove: true } : null,
            ...overrides,
        },
    } as any;
}

function fixture(resolveFacility?: (...args: any[]) => Promise<any>) {
    const facility = {
        id: FACILITY_ID,
        name: 'Plant 1',
        sector: 'MANUFACTURING',
        slaEnabled: false,
        isActive: true,
        deletedAt: null,
    };
    const db: any = {
        company: { findFirst: vi.fn().mockResolvedValue({ id: COMPANY_ID, features: {} }) },
        facilityAssignment: { findMany: vi.fn().mockResolvedValue([{ facilityId: FACILITY_ID }]) },
        facility: { findFirst: vi.fn().mockImplementation(({ where }: any) => where.id === FACILITY_ID ? facility : null) },
        $transaction: vi.fn(async (work: (tx: any) => Promise<unknown>) => work(db)),
        workOrder: {
            findFirst: vi.fn(),
            findMany: vi.fn().mockResolvedValue([]),
            count: vi.fn().mockResolvedValue(0),
            create: vi.fn(),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            groupBy: vi.fn().mockResolvedValue([]),
        },
        part: { findFirst: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
        maintenanceRecord: { count: vi.fn().mockResolvedValue(0) },
        mobileSyncOperation: { count: vi.fn().mockResolvedValue(0), findMany: vi.fn().mockResolvedValue([]) },
        mobileSyncBatch: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        workOrderChecklist: { findFirst: vi.fn().mockResolvedValue(null) },
        inventoryItem: { count: vi.fn().mockResolvedValue(0), findMany: vi.fn().mockResolvedValue([]) },
        activityLog: { create: vi.fn().mockResolvedValue({}), findFirst: vi.fn().mockResolvedValue(null) },
        timeEntry: { findFirst: vi.fn().mockResolvedValue(null) },
        mobileDevice: { findFirst: vi.fn().mockResolvedValue(null) },
        user: { findFirst: vi.fn().mockResolvedValue(null) },
    };
    const createWorkOrderCommand = vi.fn(async (_db: any, input: any, actor: any) => db.workOrder.create({
        data: { ...input, createdById: actor.id, companyId: actor.companyId },
    }));
    const reviewMaintenanceCommand = vi.fn().mockResolvedValue({ id: 'maintenance-1', status: 'APPROVED' });
    const tenantDb = vi.fn((_companyId: string) => db);
    return {
        db,
        tenantDb,
        reviewMaintenanceCommand,
        service: createMobileFieldOperationsService({
            tenantDb,
            now: () => new Date('2026-08-05T09:00:00.000Z'),
            createWorkOrderCommand: createWorkOrderCommand as any,
            reviewMaintenanceCommand,
            ...(resolveFacility ? { resolveFacility: resolveFacility as any } : {}),
        }),
    };
}

function workOrder(checklistCount: number, overrides: Record<string, unknown> = {}) {
    return {
        id: RECORD_ID,
        workOrderNumber: 'WO-0001',
        title: 'Inspect pump',
        description: null,
        type: 'CORRECTIVE',
        priority: 'HIGH',
        status: 'COMPLETED',
        version: 7,
        dueDate: null,
        updatedAt: new Date('2026-08-05T09:00:00.000Z'),
        assignedToId: USER_ID,
        assignedToNameSnapshot: 'Crew',
        facility: { id: FACILITY_ID, name: 'Plant 1' },
        part: null,
        checklist: Array.from({ length: checklistCount }, (_, index) => ({
            id: `checklist-${index}`,
            description: `Step ${index}`,
            isCompleted: true,
            sortOrder: index,
        })),
        comments: [],
        maintenanceRecord: { id: 'maintenance-1', status: 'PENDING', reviewComment: null },
        ...overrides,
    };
}

describe('mobile field operations authorization', () => {
    it.each([
        UserRole.SUPER_ADMIN,
        UserRole.ADMIN,
        UserRole.MANAGER,
        UserRole.TECHNICIAN,
        UserRole.REQUESTER,
    ])('allows %s to create a facility-bound request but denies VIEWER', async (role) => {
        const { db, service } = fixture();
        db.workOrder.findFirst.mockResolvedValue(null);
        db.workOrder.create.mockResolvedValue({
            id: RECORD_ID,
            title: 'Leak',
            description: 'Pump leak',
            priority: 'HIGH',
            status: 'DRAFT',
            createdAt: new Date('2026-08-05T09:00:00.000Z'),
            updatedAt: new Date('2026-08-05T09:00:00.000Z'),
        });
        await expect(service.createRequest(auth(role), {
            protocolVersion: 2,
            schemaVersion: 1,
            requestId: RECORD_ID,
            facilityId: FACILITY_ID,
            title: 'Leak',
            description: 'Pump leak',
            priority: 'HIGH',
            assetId: null,
        })).resolves.toMatchObject({ id: RECORD_ID, status: 'DRAFT' });
        expect(db.workOrder.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ facilityId: FACILITY_ID, createdById: USER_ID }),
        }));
    });

    it('denies VIEWER writes before touching the domain model', async () => {
        const { db, service } = fixture();
        await expect(service.createRequest(auth(UserRole.VIEWER), {
            protocolVersion: 2,
            schemaVersion: 1,
            requestId: RECORD_ID,
            facilityId: FACILITY_ID,
            title: 'Leak',
            description: 'Pump leak',
            priority: 'HIGH',
            assetId: null,
        })).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_MUTATION_FORBIDDEN' });
        expect(db.workOrder.create).not.toHaveBeenCalled();
    });

    it('returns the authoritative request when concurrent retries race on the same idempotency ID', async () => {
        const { db, service } = fixture();
        const authoritative = {
            id: RECORD_ID,
            facilityId: FACILITY_ID,
            createdById: USER_ID,
            title: 'Leak',
            description: 'Pump leak',
            priority: 'HIGH',
            partId: null,
            status: 'DRAFT',
            version: 1,
            createdAt: new Date('2026-08-05T09:00:00.000Z'),
            updatedAt: new Date('2026-08-05T09:00:00.000Z'),
            partNameSnapshot: null,
        };
        db.workOrder.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(authoritative);
        db.workOrder.create.mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));

        await expect(service.createRequest(auth(UserRole.REQUESTER), {
            protocolVersion: 2,
            schemaVersion: 1,
            requestId: RECORD_ID,
            facilityId: FACILITY_ID,
            title: 'Leak',
            description: 'Pump leak',
            priority: 'HIGH',
            assetId: null,
        })).resolves.toMatchObject({ id: RECORD_ID, status: 'DRAFT' });
    });

    it('fails closed on foreign facility selectors for every non-admin role', async () => {
        for (const role of [UserRole.MANAGER, UserRole.TECHNICIAN, UserRole.VIEWER, UserRole.REQUESTER]) {
            const { db, service } = fixture();
            await expect(service.getInbox(auth(role), { facilityId: FOREIGN_FACILITY_ID, limit: 20 }))
                .rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_FACILITY_NOT_FOUND' });
            expect(db.workOrder.findMany).not.toHaveBeenCalled();
        }
    });

    it('keeps SUPER_ADMIN inside the authenticated tenant and exact facility', async () => {
        const { db, service } = fixture();
        db.part.findFirst.mockResolvedValue(null);
        await expect(service.getAsset(auth(UserRole.SUPER_ADMIN), FOREIGN_FACILITY_ID, RECORD_ID))
            .rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_FACILITY_NOT_FOUND' });
        expect(db.part.findFirst).not.toHaveBeenCalled();
        expect(db.facility.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: FOREIGN_FACILITY_ID }),
        }));
    });

    it('limits technician work detail to assigned work and hides requester personnel/cost fields', async () => {
        const { db, service } = fixture();
        db.workOrder.findFirst.mockImplementation(({ where }: any) => {
            if (where.assignedToId === USER_ID) return null;
            if (where.createdById === USER_ID) return {
                id: RECORD_ID,
                title: 'Leak',
                description: 'Pump leak',
                priority: 'HIGH',
                status: 'OPEN',
                createdAt: new Date(),
                updatedAt: new Date(),
                assignedToId: 'secret-assignee',
                assignedToNameSnapshot: 'Secret Person',
                totalCost: 100,
            };
            return null;
        });
        await expect(service.getWorkOrder(auth(UserRole.TECHNICIAN), FACILITY_ID, RECORD_ID))
            .rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_WORK_ORDER_NOT_FOUND' });

        const request = await service.getRequest(auth(UserRole.REQUESTER), FACILITY_ID, RECORD_ID);
        expect(request).not.toHaveProperty('assignedToId');
        expect(request).not.toHaveProperty('assignedToName');
        expect(request).not.toHaveProperty('totalCost');
    });

    it('authorizes deep links only after exact record, role and facility checks', async () => {
        const { db, service } = fixture();
        db.workOrder.findFirst.mockResolvedValue(null);
        await expect(service.authorizeDeepLink(auth(UserRole.TECHNICIAN), {
            protocolVersion: 2,
            schemaVersion: 1,
            facilityId: FACILITY_ID,
            target: 'WORK_ORDER',
            recordId: RECORD_ID,
        })).rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_WORK_ORDER_NOT_FOUND' });
    });

    it('returns exactly 500 checklist items while fetching the overflow sentinel row', async () => {
        const { db, service } = fixture();
        db.workOrder.findFirst.mockResolvedValue(workOrder(500));

        const result = await service.getWorkOrder(auth(UserRole.ADMIN), FACILITY_ID, RECORD_ID);

        expect((result.workOrder as { checklistItems: unknown[] }).checklistItems).toHaveLength(500);
        expect(db.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            include: expect.objectContaining({
                checklist: expect.objectContaining({ take: 501 }),
            }),
        }));
    });

    it('rejects 501 checklist items with the canonical projection error before secondary reads', async () => {
        const { db, service } = fixture();
        db.workOrder.findFirst.mockResolvedValue(workOrder(501));

        await expect(service.getWorkOrder(auth(UserRole.ADMIN), FACILITY_ID, RECORD_ID))
            .rejects.toMatchObject({ statusCode: 409, code: 'MOBILE_WORK_PROJECTION_TOO_LARGE' });
        expect(db.timeEntry.findFirst).not.toHaveBeenCalled();
        expect(db.inventoryItem.findMany).not.toHaveBeenCalled();
    });

    it.each([
        ['APPROVE', undefined],
        ['REQUEST_CORRECTION', 'Checklist evidence is incomplete'],
    ] as const)('binds %s to the loaded work-order state for atomic domain review', async (command, reviewComment) => {
        const { db, service, reviewMaintenanceCommand } = fixture();
        db.workOrder.findFirst.mockResolvedValue(workOrder(0));

        await service.commandWorkOrder(auth(UserRole.ADMIN), RECORD_ID, {
            protocolVersion: 2,
            schemaVersion: 1,
            facilityId: FACILITY_ID,
            command,
            expectedVersion: 7,
            ...(reviewComment ? { reviewComment } : {}),
        });

        expect(reviewMaintenanceCommand).toHaveBeenCalledWith(
            db,
            'maintenance-1',
            expect.objectContaining({
                status: command === 'APPROVE' ? 'APPROVED' : 'REJECTED',
            }),
            expect.objectContaining({ id: USER_ID, companyId: COMPANY_ID }),
            {
                workOrderId: RECORD_ID,
                expectedVersion: 7,
                expectedAssignedToId: USER_ID,
                expectedStatus: 'COMPLETED',
            },
        );
    });

    it.each([
        UserRole.SUPER_ADMIN,
        UserRole.ADMIN,
        UserRole.MANAGER,
        UserRole.TECHNICIAN,
        UserRole.VIEWER,
        UserRole.REQUESTER,
    ])('keeps sync-attention recovery actions deny-by-default for %s', async (role) => {
        const { db, service } = fixture();
        db.mobileSyncOperation.findMany.mockResolvedValue([{
            id: 'sync-1',
            opId: 'operation-1',
            entityType: 'WorkOrder',
            entityId: RECORD_ID,
            operationType: 'WORK_ORDER_START',
            status: 'CONFLICT',
            baseVersion: '7',
            errorCode: 'MOBILE_VERSION_CONFLICT',
            updatedAt: new Date('2026-08-05T09:00:00.000Z'),
        }]);

        const result = await service.getInbox(auth(role), { facilityId: FACILITY_ID, limit: 20 });
        const attention = result.items.find((item) => item.kind === 'SYNC_ATTENTION');

        expect(attention?.allowedActions).toEqual(
            role === UserRole.VIEWER || role === UserRole.REQUESTER ? [] : ['CORRECT', 'OMIT'],
        );
    });

    it('keeps actionable sync attention visible when ordinary work fills the inbox limit', async () => {
        const { db, service } = fixture();
        db.workOrder.findMany.mockResolvedValue(Array.from({ length: 20 }, (_, index) => ({
            id: `work-${index}`,
            title: `Work ${index}`,
            status: 'OPEN',
            priority: 'MEDIUM',
            updatedAt: new Date('2026-08-05T09:00:00.000Z'),
        })));
        db.mobileSyncOperation.findMany.mockResolvedValue([{
            id: 'sync-1',
            opId: OPERATION_ID,
            entityType: 'WorkOrder',
            entityId: RECORD_ID,
            operationType: 'WORK_ORDER_START',
            status: 'CONFLICT',
            baseVersion: '7',
            errorCode: 'MOBILE_VERSION_CONFLICT',
            updatedAt: new Date('2026-08-05T09:00:00.000Z'),
        }]);

        const result = await service.getInbox(auth(UserRole.TECHNICIAN), { facilityId: FACILITY_ID, limit: 20 });

        expect(result.items).toHaveLength(20);
        expect(result.items[0]).toMatchObject({ kind: 'SYNC_ATTENTION', recordId: OPERATION_ID });
    });

    it('denies an operational projection when the authoritative facility capability is disabled before aggregates', async () => {
        const resolveFacility = vi.fn().mockResolvedValue({
            id: FACILITY_ID,
            capabilities: { 'work-orders.read': false },
        });
        const { db, service } = fixture(resolveFacility);

        await expect(service.getOperationalProjection(auth(UserRole.ADMIN), { facilityId: FACILITY_ID, limit: 20 }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_CAPABILITY_FORBIDDEN' });
        expect(resolveFacility).toHaveBeenCalled();
        expect(db.workOrder.groupBy).not.toHaveBeenCalled();
        expect(db.maintenanceRecord.count).not.toHaveBeenCalled();
        expect(db.mobileSyncOperation.count).not.toHaveBeenCalled();
        expect(db.inventoryItem.count).not.toHaveBeenCalled();
    });

    it('rejects a revoked device before authorizing realtime rooms', async () => {
        const { service } = fixture();
        await expect(service.assertRealtimeEnabled(auth(UserRole.TECHNICIAN)))
            .rejects.toMatchObject({ statusCode: 401, code: 'MOBILE_DEVICE_NOT_AUTHORIZED' });
    });
});

describe('mobile sync-attention recovery commands', () => {
    const resolveFacility = vi.fn(async (_db: any, _auth: any, facilityId: string) => {
        if (facilityId !== FACILITY_ID) {
            const error = new Error('Facility not found');
            Object.assign(error, { statusCode: 404, code: 'MOBILE_FACILITY_NOT_FOUND' });
            throw error;
        }
        return {
            id: FACILITY_ID,
            name: 'Plant 1',
            sector: 'MANUFACTURING',
            slaEnabled: false,
            capabilities: {
                'work-orders.read': true,
                'work-orders.write': true,
                'maintenance.write': true,
                'inventory.write': true,
            },
        };
    });

    function recoveryFixture(overrides: Record<string, unknown> = {}) {
        const state = fixture(resolveFacility);
        const operation = {
            id: 'sync-row-1',
            opId: OPERATION_ID,
            batchId: 'batch-1',
            facilityId: FACILITY_ID,
            userId: USER_ID,
            deviceId: 'device-1',
            operationType: 'WORK_ORDER_START',
            entityId: RECORD_ID,
            status: 'RETRYABLE',
            baseVersion: '7',
            payload: { expectedVersion: 7 },
            payloadHash: 'a'.repeat(64),
            availableAt: new Date('2026-08-05T08:00:00.000Z'),
            errorCode: 'MOBILE_RETRYABLE',
            ...overrides,
        };
        const receipts: Array<{ metadata: unknown }> = [];
        state.db.mobileDevice.findFirst.mockResolvedValue({ id: 'device-1' });
        state.db.mobileSyncOperation.findFirst = vi.fn().mockResolvedValue(operation);
        state.db.mobileSyncOperation.updateMany = vi.fn().mockResolvedValue({ count: 1 });
        state.db.activityLog.findFirst.mockImplementation(async ({ where }: any) => receipts.find((receipt) => (
            (receipt.metadata as { idempotencyKey?: string })?.idempotencyKey === where.metadata.equals
        )) ?? null);
        state.db.activityLog.create.mockImplementation(async ({ data }: any) => {
            receipts.unshift({ metadata: data.metadata });
            return data;
        });
        return { ...state, operation, receipts };
    }

    function command(action: 'RETRY' | 'DEFER' | 'CORRECT' | 'OMIT', overrides: Record<string, unknown> = {}) {
        return {
            protocolVersion: 2,
            schemaVersion: 1,
            facilityId: FACILITY_ID,
            operationId: OPERATION_ID,
            action,
            expectedState: action === 'RETRY' ? 'RETRYABLE' : 'CONFLICT',
            expectedBaseVersion: '7',
            idempotencyKey: `recovery-${action.toLowerCase()}-0001`,
            ...(action === 'DEFER' ? { deferUntil: '2026-08-06T09:00:00.000Z' } : {}),
            ...overrides,
        } as any;
    }

    it('requeues a retryable operation and replays the exact idempotent response', async () => {
        const { db, service } = recoveryFixture();
        const input = command('RETRY');

        await expect(service.recoverSyncOperation(auth(UserRole.TECHNICIAN), input))
            .resolves.toMatchObject({ operationId: OPERATION_ID, outcome: 'REQUEUED', state: 'ACCEPTED', replayed: false });
        await expect(service.recoverSyncOperation(auth(UserRole.TECHNICIAN), input))
            .resolves.toMatchObject({ operationId: OPERATION_ID, outcome: 'REQUEUED', replayed: true });
        expect(db.mobileSyncOperation.updateMany).toHaveBeenCalledTimes(1);
        expect(db.mobileSyncBatch.updateMany).toHaveBeenCalledWith({
            where: expect.objectContaining({ id: 'batch-1', status: 'COMPLETED' }),
            data: { status: 'ACCEPTED', completedAt: null },
        });
    });

    it('defers quarantined work without making it worker-eligible', async () => {
        const { db, service } = recoveryFixture({ status: 'QUARANTINED', errorCode: 'MOBILE_ATTACHMENT_NOT_CLEARED' });
        await expect(service.recoverSyncOperation(auth(UserRole.TECHNICIAN), command('DEFER', {
            expectedState: 'QUARANTINED',
        }))).resolves.toMatchObject({ outcome: 'DEFERRED', state: 'QUARANTINED', terminal: false });
        expect(db.mobileSyncOperation.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ data: { availableAt: new Date('2026-08-06T09:00:00.000Z') } }),
        );
        expect(db.mobileSyncBatch.updateMany).not.toHaveBeenCalled();
    });

    it('corrects only the stored typed payload against authoritative entity version and requeues CAS processing', async () => {
        const { db, service } = recoveryFixture({ status: 'CONFLICT', errorCode: 'WORK_ORDER_STATE_CONFLICT' });
        db.workOrder.findFirst.mockResolvedValue(workOrder(0, { version: 9, status: 'OPEN' }));

        await expect(service.recoverSyncOperation(auth(UserRole.TECHNICIAN), command('CORRECT')))
            .resolves.toMatchObject({ outcome: 'CORRECTED', state: 'ACCEPTED', baseVersion: '9' });
        expect(db.mobileSyncOperation.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                status: 'ACCEPTED',
                baseVersion: '9',
                payload: { expectedVersion: 9 },
                payloadHash: expect.stringMatching(/^[a-f0-9]{64}$/),
            }),
        }));
        expect(db.mobileSyncBatch.updateMany).toHaveBeenCalledTimes(1);
    });

    it('omits an operation as explicit terminal truth and emits the dedicated audit event', async () => {
        const { db, service } = recoveryFixture({ status: 'CONFLICT', errorCode: 'WORK_ORDER_STATE_CONFLICT' });

        await expect(service.recoverSyncOperation(auth(UserRole.TECHNICIAN), command('OMIT')))
            .resolves.toMatchObject({ outcome: 'OMITTED', state: 'REJECTED', terminal: true });
        expect(db.mobileSyncOperation.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'REJECTED', errorCode: 'MOBILE_OPERATION_OMITTED' }),
        }));
        expect(db.activityLog.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ eventCode: 'MOBILE_SYNC_OPERATION_OMITTED', outcome: 'OMITTED' }),
        }));
    });

    it('rejects unsupported operation and stored-payload correction attempts canonically', async () => {
        const unsupportedOperation = recoveryFixture({
            status: 'CONFLICT',
            operationType: 'COMMENT_APPEND',
            errorCode: 'MOBILE_VERSION_CONFLICT',
        });
        await expect(unsupportedOperation.service.recoverSyncOperation(
            auth(UserRole.TECHNICIAN),
            command('CORRECT'),
        )).rejects.toMatchObject({ statusCode: 409, code: 'MOBILE_RECOVERY_ACTION_FORBIDDEN' });

        const unsupportedPayload = recoveryFixture({
            status: 'CONFLICT',
            payload: { expectedVersion: 7, attackerReplacement: { status: 'COMPLETED' } },
            errorCode: 'MOBILE_VERSION_CONFLICT',
        });
        await expect(unsupportedPayload.service.recoverSyncOperation(
            auth(UserRole.TECHNICIAN),
            command('CORRECT'),
        )).rejects.toMatchObject({ statusCode: 409, code: 'MOBILE_RECOVERY_CORRECTION_UNSUPPORTED' });
        expect(unsupportedPayload.db.mobileSyncOperation.updateMany).not.toHaveBeenCalled();
    });

    it('denies forbidden roles and foreign operation ownership before mutation', async () => {
        const viewer = recoveryFixture();
        await expect(viewer.service.recoverSyncOperation(auth(UserRole.VIEWER), command('RETRY')))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_MUTATION_FORBIDDEN' });
        expect(viewer.db.mobileSyncOperation.findFirst).not.toHaveBeenCalled();

        for (const foreign of ['operation', 'principal', 'device']) {
            const state = recoveryFixture();
            state.db.mobileSyncOperation.findFirst.mockResolvedValue(null);
            await expect(state.service.recoverSyncOperation(auth(UserRole.TECHNICIAN), command('RETRY')))
                .rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_SYNC_OPERATION_NOT_FOUND' });
            expect(state.tenantDb).toHaveBeenCalledWith(COMPANY_ID);
            expect(state.db.mobileSyncOperation.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                where: {
                    opId: OPERATION_ID,
                    facilityId: FACILITY_ID,
                    userId: USER_ID,
                    deviceId: 'device-1',
                },
            }));
            expect(state.db.mobileSyncOperation.updateMany).not.toHaveBeenCalled();
            expect(foreign).toBeTruthy();
        }
    });

    it('denies foreign facilities before operation lookup and rejects stale state/base versions', async () => {
        const foreign = recoveryFixture();
        await expect(foreign.service.recoverSyncOperation(auth(UserRole.TECHNICIAN), command('RETRY', {
            facilityId: FOREIGN_FACILITY_ID,
        }))).rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_FACILITY_NOT_FOUND' });
        expect(foreign.db.mobileSyncOperation.findFirst).not.toHaveBeenCalled();

        for (const stale of [
            { expectedState: 'CONFLICT' },
            { expectedBaseVersion: '6' },
        ]) {
            const state = recoveryFixture();
            await expect(state.service.recoverSyncOperation(auth(UserRole.TECHNICIAN), command('RETRY', stale)))
                .rejects.toMatchObject({ statusCode: 409, code: 'MOBILE_RECOVERY_STALE' });
            expect(state.db.mobileSyncOperation.updateMany).not.toHaveBeenCalled();
        }
    });

    it('rejects an idempotency key replayed with different command content', async () => {
        const { service } = recoveryFixture();
        const first = command('RETRY');
        await service.recoverSyncOperation(auth(UserRole.TECHNICIAN), first);
        await expect(service.recoverSyncOperation(auth(UserRole.TECHNICIAN), {
            ...first,
            expectedBaseVersion: '8',
        })).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_MISMATCH' });
    });

    it('bounds serializable transaction retries with a canonical concurrency error', async () => {
        const { db, service } = recoveryFixture();
        db.$transaction.mockRejectedValue(Object.assign(new Error('serialization failure'), { code: 'P2034' }));

        await expect(service.recoverSyncOperation(auth(UserRole.TECHNICIAN), command('RETRY')))
            .rejects.toMatchObject({ statusCode: 409, code: 'MOBILE_RECOVERY_CONCURRENT_UPDATE' });
        expect(db.$transaction).toHaveBeenCalledTimes(3);
    });
});
