import crypto from 'crypto';
import { UserRole } from '@prisma/client';
import { MobileMyWorkSnapshotPayloadSchema } from '@neryth/shared/mobile';
import { describe, expect, it, vi } from 'vitest';
import { createMobileTokenService, toMobileWireAuthzVersion } from './mobileTokenService';
import { type MobileAuthContext } from './mobileAuthService';
import { computeCanonicalPayloadHash, mobileOperationSigningBytes } from './mobileSyncProtocol';
import { createMobileSyncService } from './mobileSyncService';

const IDS = {
    company: '00000000-0000-4000-8000-000000000001',
    user: '00000000-0000-4000-8000-000000000002',
    device: '00000000-0000-4000-8000-000000000003',
    session: '00000000-0000-4000-8000-000000000004',
    facility: '00000000-0000-4000-8000-000000000005',
    batch: '00000000-0000-4000-8000-000000000006',
    operation: '00000000-0000-4000-8000-000000000007',
    entity: '00000000-0000-4000-8000-000000000008',
    entityTwo: '00000000-0000-4000-8000-000000000018',
    facilityTwo: '00000000-0000-4000-8000-000000000019',
    checklist: '00000000-0000-4000-8000-000000000020',
    assigneeTwo: '00000000-0000-4000-8000-000000000021',
};
const NOW = new Date('2026-08-05T01:00:00.000Z');
const FINGERPRINT = 'a'.repeat(64);

function auth(role: UserRole = UserRole.TECHNICIAN, userId = IDS.user): MobileAuthContext {
    return {
        claims: {} as never,
        accessToken: 'access',
        authzFingerprint: FINGERPRINT,
        device: { id: IDS.device, sessionId: IDS.session, userId, companyId: IDS.company, platform: 'IOS' },
        user: { id: userId, companyId: IDS.company, email: 'crew@example.com', name: 'Crew', role, rank: null },
    };
}

function database(publicKey: string) {
    const operations: Array<Record<string, unknown>> = [];
    const batches: Array<Record<string, unknown>> = [];
    const snapshots: Array<Record<string, any>> = [];
    const snapshotItems: Array<Record<string, any>> = [];
    const db: Record<string, any> = {
        company: { findFirst: vi.fn().mockResolvedValue({ id: IDS.company, features: {} }) },
        facility: { findFirst: vi.fn().mockResolvedValue({ id: IDS.facility, sector: 'MARITIME', slaEnabled: true }) },
        facilityAssignment: { findFirst: vi.fn().mockResolvedValue({ id: 'assignment' }) },
        mobileDevice: {
            findFirst: vi.fn().mockResolvedValue({ id: IDS.device, publicKey, sessionId: IDS.session, authzFingerprint: FINGERPRINT }),
        },
        mobileSyncBatch: {
            findFirst: vi.fn(async ({ where }: any) => batches.find((batch) => (
                batch.id === where.id
                && (where.userId === undefined || batch.userId === where.userId)
                && (where.deviceId === undefined || batch.deviceId === where.deviceId)
            )) ?? null),
            create: vi.fn(async ({ data }: any) => {
                const row = { status: 'ACCEPTED', acceptedAt: NOW, ...data };
                batches.push(row);
                return row;
            }),
        },
        mobileSyncOperation: {
            findMany: vi.fn(async ({ where }: any) => operations.filter((operation) => (
                where.opId?.in?.includes(operation.opId)
                || (where.batchId !== undefined && operation.batchId === where.batchId)
            ))),
            create: vi.fn(async ({ data }: any) => {
                const row = { id: crypto.randomUUID(), status: 'ACCEPTED', createdAt: NOW, ...data };
                operations.push(row);
                return row;
            }),
        },
        activityLog: { create: vi.fn().mockResolvedValue({}) },
        mobileChangeEvent: {
            aggregate: vi.fn().mockResolvedValue({ _max: { sequence: 12n } }),
            findMany: vi.fn().mockResolvedValue([]),
        },
        mobileSyncSnapshot: {
            deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
            findFirst: vi.fn(async ({ where }: any) => {
                if (where.id) return snapshots.find((snapshot) => snapshot.id === where.id) ?? null;
                return [...snapshots].reverse().find((snapshot) => (
                    snapshot.facilityId === where.facilityId
                    && snapshot.userId === where.userId
                    && snapshot.authzFingerprint === where.authzFingerprint
                )) ?? null;
            }),
            create: vi.fn(async ({ data }: any) => {
                const row = { createdAt: NOW, ...data };
                snapshots.push(row);
                return row;
            }),
        },
        mobileSyncSnapshotItem: {
            createMany: vi.fn(async ({ data }: any) => {
                snapshotItems.push(...data.map((item: any) => ({ id: crypto.randomUUID(), ...item })));
                return { count: data.length };
            }),
            findMany: vi.fn(async ({ where, take }: any) => {
                const rows = snapshotItems
                    .filter((item) => item.snapshotId === where.snapshotId
                        && (!where.sortKey?.gt || item.sortKey > where.sortKey.gt))
                    .sort((left, right) => left.sortKey.localeCompare(right.sortKey));
                return take === undefined ? rows : rows.slice(0, take);
            }),
        },
        workOrder: { findMany: vi.fn().mockResolvedValue([]) },
    };
    db.$transaction = vi.fn(async (callback: (tx: any) => Promise<unknown>) => {
        const batchLength = batches.length;
        const operationLength = operations.length;
        try {
            return await callback(db);
        } catch (error) {
            batches.splice(batchLength);
            operations.splice(operationLength);
            throw error;
        }
    });
    return { db, operations, batches };
}

function fixture(protocolVersion = 2) {
    const keys = crypto.generateKeyPairSync('ed25519');
    const publicKey = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
    const tokenService = createMobileTokenService('mobile-sync-test-secret-at-least-32-characters');
    const offlineLeaseToken = tokenService.issueLeaseToken({
        companyId: IDS.company,
        userId: IDS.user,
        facilityId: IDS.facility,
        deviceId: IDS.device,
        deviceSessionId: IDS.session,
        leaseId: '00000000-0000-4000-8000-000000000009',
        authzVersion: FINGERPRINT,
        protocolVersion,
        expiresAtSeconds: Math.floor(NOW.getTime() / 1_000) + 3_600,
    }, Math.floor(NOW.getTime() / 1_000));
    const operation: Record<string, any> = {
        protocolVersion,
        schemaVersion: 1,
        opId: IDS.operation,
        batchId: IDS.batch,
        deviceId: IDS.device,
        principalId: IDS.user,
        companyId: IDS.company,
        facilityId: IDS.facility,
        authzVersion: toMobileWireAuthzVersion(FINGERPRINT),
        operationType: 'COMMENT_APPEND',
        entityType: 'WorkOrder',
        entityId: IDS.entity,
        baseVersion: null,
        clientTimestamp: NOW.toISOString(),
        payload: { content: 'Inspected pump' },
        payloadHash: '',
        dependencyIds: [],
        idempotencyKey: 'mobile-comment-operation-1',
        deviceSignature: '',
        state: 'QUEUED',
    };
    operation.payloadHash = computeCanonicalPayloadHash(operation.payload);
    operation.deviceSignature = crypto.sign(null, mobileOperationSigningBytes(operation), keys.privateKey).toString('base64url');
    const batch = {
        protocolVersion,
        schemaVersion: 1,
        batchId: IDS.batch,
        deviceId: IDS.device,
        principalId: IDS.user,
        companyId: IDS.company,
        facilityId: IDS.facility,
        authzVersion: toMobileWireAuthzVersion(FINGERPRINT),
        offlineLeaseToken,
        clientTimestamp: NOW.toISOString(),
        operations: [operation],
    };
    return { keys, publicKey, tokenService, operation, batch };
}

describe('mobile durable batch acceptance', () => {
    it('durably accepts the complete batch before returning receipts', async () => {
        const data = fixture();
        const state = database(data.publicKey);
        const service = createMobileSyncService({
            tenantDb: () => state.db,
            tokenService: data.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });
        const receipt = await service.acceptBatch(auth(), data.batch, { ipAddress: '127.0.0.1', requestId: 'request-1' });

        expect(receipt).toMatchObject({ protocolVersion: 2, batchId: IDS.batch, status: 'ACCEPTED' });
        expect(receipt.operations).toEqual([
            expect.objectContaining({ protocolVersion: 2, opId: IDS.operation, state: 'ACCEPTED', receiptId: expect.any(String) }),
        ]);
        expect(state.db.$transaction).toHaveBeenCalledTimes(1);
        expect(state.batches).toHaveLength(1);
        expect(state.operations).toHaveLength(1);
        expect(state.db.activityLog.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ eventCode: 'MOBILE_SYNC_BATCH_ACCEPTED', metadata: { operationCount: 1, protocolVersion: 2 } }),
        }));

        const resent = await service.acceptBatch(auth(), data.batch, { ipAddress: '127.0.0.1', requestId: 'request-2' });
        expect(resent).toMatchObject({ batchId: IDS.batch, replayed: true });
        expect(resent.operations[0].receiptId).toBe(receipt.operations[0].receiptId);
        expect(state.batches).toHaveLength(1);
        expect(state.operations).toHaveLength(1);

        state.batches[0].status = 'PROCESSING';
        state.operations[0].status = 'PROCESSING';
        await expect(service.getBatch(auth(), IDS.batch, 2)).resolves.toMatchObject({
            protocolVersion: 2,
            status: 'ACCEPTED',
            operations: [expect.objectContaining({ protocolVersion: 2, state: 'ACCEPTED' })],
        });

        state.operations[0].status = 'APPLIED';
        state.operations[0].serverVersion = null;
        await expect(service.getBatch(auth(), IDS.batch))
            .rejects.toMatchObject({ statusCode: 500, code: 'MOBILE_RECEIPT_INVALID' });
        state.operations[0].serverVersion = '2';
        await expect(service.getBatch(auth(), IDS.batch)).resolves.toMatchObject({
            operations: [expect.objectContaining({ receiptId: receipt.operations[0].receiptId, serverVersion: '2' })],
        });

        const foreignDevice = {
            ...auth(),
            device: { ...auth().device, id: '00000000-0000-4000-8000-000000000099' },
        };
        await expect(service.getBatch(foreignDevice, IDS.batch))
            .rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_BATCH_NOT_FOUND' });
    });

    it('produces a paginated authoritative My Work snapshot for a fresh cursor with role/facility scoping', async () => {
        const data = fixture();
        const state = database(data.publicKey);
        state.db.workOrder.findMany.mockResolvedValue([
            {
                id: IDS.entity,
                status: 'OPEN',
                version: 3,
                title: 'Inspect pump',
                priority: 'HIGH',
                dueDate: NOW,
                updatedAt: NOW,
                assignedToId: IDS.user,
                part: {
                    id: '00000000-0000-4000-8000-000000000030',
                    name: 'Pump P-01',
                    version: 7,
                    runningHoursEnabled: true,
                },
                checklist: [],
            },
        ]);
        const service = createMobileSyncService({ tenantDb: () => state.db, tokenService: data.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
        const page = await service.getChanges(auth(), IDS.facility, { limit: 100 });
        expect(page.protocolVersion).toBe(2);
        expect(page).not.toHaveProperty('hasMore');
        expect(page.cursor).toBeNull();
        expect(page.nextCursor).toEqual(expect.any(String));
        expect(page.changes).toEqual([
            expect.objectContaining({
                entityId: IDS.entity,
                sequence: '12',
                tombstone: false,
                serverVersion: '3',
                payload: expect.objectContaining({
                    snapshot: true,
                    projection: 'ASSIGNED_WORK',
                    companyId: IDS.company,
                    principalId: IDS.user,
                    facilityId: IDS.facility,
                    workOrderId: IDS.entity,
                    baseVersion: '3',
                    title: 'Inspect pump',
                    assetName: 'Pump P-01',
                    checklistItems: [],
                    meteredPartId: '00000000-0000-4000-8000-000000000030',
                    expectedVersion: 7,
                    authzVersion: expect.any(Number),
                }),
            }),
        ]);
        expect(state.db.workOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ facilityId: IDS.facility, assignedToId: IDS.user }),
            orderBy: { id: 'asc' },
        }));
        expect(state.db.mobileSyncSnapshotItem.createMany).toHaveBeenCalledTimes(1);
    });

    it('fails closed instead of silently truncating a 501-item authoritative checklist', async () => {
        const data = fixture();
        const state = database(data.publicKey);
        state.db.workOrder.findMany.mockResolvedValue([{
            id: IDS.entity,
            status: 'OPEN',
            version: 3,
            title: 'Oversized work',
            priority: 'HIGH',
            dueDate: NOW,
            updatedAt: NOW,
            assignedToId: IDS.user,
            part: null,
            checklist: Array.from({ length: 501 }, (_, index) => ({
                id: `00000000-0000-4000-8${String(index).padStart(3, '0')}-${String(index).padStart(12, '0')}`,
                description: `Step ${index + 1}`,
                isCompleted: false,
                sortOrder: index,
            })),
        }]);
        const service = createMobileSyncService({
            tenantDb: () => state.db,
            tokenService: data.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });

        await expect(service.getChanges(auth(), IDS.facility, { limit: 50 }))
            .rejects.toMatchObject({ statusCode: 409, code: 'MOBILE_WORK_PROJECTION_TOO_LARGE' });
        expect(state.db.mobileSyncSnapshot.create).not.toHaveBeenCalled();
        expect(state.db.workOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
            select: expect.objectContaining({ checklist: expect.objectContaining({ take: 501 }) }),
        }));
    });

    it('reprojects incremental operation events into strict My Work payloads and truthful tombstones', async () => {
        const data = fixture();
        const state = database(data.publicKey);
        const assignedWork = {
            id: IDS.entity,
            version: 3,
            title: 'Inspect pump',
            updatedAt: NOW,
            part: {
                id: '00000000-0000-4000-8000-000000000030',
                name: 'Pump P-01',
                version: 7,
                runningHoursEnabled: true,
            },
            checklist: [],
        };
        state.db.workOrder.findMany.mockResolvedValueOnce([assignedWork]);
        const service = createMobileSyncService({
            tenantDb: () => state.db,
            tokenService: data.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });
        const initial = await service.getMyWork(auth(), IDS.facility, { limit: 50 });

        state.db.mobileChangeEvent.findMany.mockResolvedValueOnce([{
            sequence: 13n,
            id: IDS.entityTwo,
            companyId: IDS.company,
            facilityId: IDS.facility,
            entityType: 'WorkOrder',
            entityId: IDS.entity,
            serverVersion: '4',
            tombstone: false,
            payload: { status: 'IN_PROGRESS', version: 4, actorId: IDS.user },
            changedAt: NOW,
        }]);
        state.db.workOrder.findMany.mockResolvedValueOnce([{ ...assignedWork, version: 4 }]);
        const incremental = await service.getMyWork(auth(), IDS.facility, {
            cursor: initial.nextCursor,
            limit: 50,
        });
        expect(incremental.changes).toHaveLength(1);
        expect(MobileMyWorkSnapshotPayloadSchema.safeParse(incremental.changes[0].payload).success).toBe(true);
        expect(incremental.changes[0]).toMatchObject({
            entityType: 'WorkOrder',
            entityId: IDS.entity,
            serverVersion: '4',
            tombstone: false,
        });
        expect(incremental.changes[0].payload).not.toHaveProperty('actorId');
        expect(incremental.changes[0].payload).not.toHaveProperty('status');

        state.db.mobileChangeEvent.findMany.mockResolvedValueOnce([{
            sequence: 14n,
            id: '00000000-0000-4000-8000-000000000028',
            companyId: IDS.company,
            facilityId: IDS.facility,
            entityType: 'WorkOrder',
            entityId: IDS.entity,
            serverVersion: '5',
            tombstone: false,
            payload: { status: 'COMPLETED', version: 5 },
            changedAt: NOW,
        }]);
        state.db.workOrder.findMany.mockResolvedValueOnce([]);
        const completed = await service.getMyWork(auth(), IDS.facility, {
            cursor: incremental.nextCursor,
            limit: 50,
        });
        expect(completed.changes).toEqual([
            expect.objectContaining({ entityId: IDS.entity, tombstone: true, payload: {} }),
        ]);
    });

    it('reconciles web-side assignment drift with a fresh authoritative snapshot and removal tombstones', async () => {
        const data = fixture();
        const state = database(data.publicKey);
        const work = (id: string, title: string) => ({
            id,
            version: 1,
            title,
            updatedAt: NOW,
            part: null,
            checklist: [],
        });
        state.db.workOrder.findMany.mockResolvedValueOnce([work(IDS.entity, 'Old assignment')]);
        const service = createMobileSyncService({
            tenantDb: () => state.db,
            tokenService: data.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });
        const initial = await service.getMyWork(auth(), IDS.facility, { limit: 50 });

        state.db.workOrder.findMany.mockResolvedValueOnce([work(IDS.entityTwo, 'New assignment')]);
        const reconciled = await service.getMyWork(auth(), IDS.facility, {
            cursor: initial.nextCursor,
            limit: 50,
        });

        expect(reconciled.cursor).toBe(initial.nextCursor);
        expect(reconciled.changes).toEqual(expect.arrayContaining([
            expect.objectContaining({ entityId: IDS.entity, tombstone: true, payload: {} }),
            expect.objectContaining({
                entityId: IDS.entityTwo,
                tombstone: false,
                payload: expect.objectContaining({ workOrderId: IDS.entityTwo, title: 'New assignment' }),
            }),
        ]));
        const current = reconciled.changes.find((change: any) => change.entityId === IDS.entityTwo);
        expect(MobileMyWorkSnapshotPayloadSchema.safeParse(current?.payload).success).toBe(true);
    });

    it('keeps snapshot pagination stable across live inserts/deletes and returns a stable empty incremental cursor', async () => {
        const data = fixture();
        const state = database(data.publicKey);
        const firstRows = [IDS.entity, IDS.entityTwo].map((id, index) => ({
            id,
            status: 'OPEN',
            version: index + 1,
            title: `Work ${index + 1}`,
            priority: 'HIGH',
            dueDate: NOW,
            assignedToId: IDS.user,
            checklist: [],
        }));
        state.db.workOrder.findMany.mockResolvedValue(firstRows);
        const service = createMobileSyncService({ tenantDb: () => state.db, tokenService: data.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });

        const first = await service.getChanges(auth(), IDS.facility, { limit: 1 });
        expect(first.changes.map((change: any) => change.entityId)).toEqual([IDS.entity]);
        expect(first).not.toHaveProperty('hasMore');
        state.db.workOrder.findMany.mockResolvedValue([{
            ...firstRows[0],
            id: '00000000-0000-4000-8000-000000000099',
            title: 'Inserted after snapshot',
        }]);
        const second = await service.getChanges(auth(), IDS.facility, { cursor: first.nextCursor, limit: 1 });
        expect(second.changes.map((change: any) => change.entityId)).toEqual([IDS.entityTwo]);
        expect(second).not.toHaveProperty('hasMore');
        expect(state.db.workOrder.findMany).toHaveBeenCalledTimes(1);

        const emptyIncremental = await service.getChanges(auth(), IDS.facility, { cursor: second.nextCursor, limit: 10 });
        expect(emptyIncremental.changes).toEqual([]);
        expect(emptyIncremental).not.toHaveProperty('hasMore');
        expect(emptyIncremental.nextCursor).toBe(second.nextCursor);
    });

    it('converges parent and checklist visibility across facility moves without accepting a cross-facility cursor', async () => {
        const data = fixture();
        const state = database(data.publicKey);
        const service = createMobileSyncService({ tenantDb: () => state.db, tokenService: data.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
        const oldCursor = (await service.getChanges(auth(), IDS.facility, { limit: 10 })).nextCursor;
        const newCursor = (await service.getChanges(auth(), IDS.facilityTwo, { limit: 10 })).nextCursor;
        const event = (sequence: bigint, facilityId: string, entityType: string, entityId: string, tombstone: boolean) => ({
            id: `change-${sequence}`,
            sequence,
            companyId: IDS.company,
            facilityId,
            entityType,
            entityId,
            serverVersion: sequence.toString(),
            tombstone,
            payload: tombstone ? { reason: 'VISIBILITY_REVOKED' } : { title: 'Moved work', isCompleted: false },
            changedAt: NOW,
        });
        state.db.mobileChangeEvent.findMany.mockImplementation(async ({ where }: any) => (
            where.facilityId === IDS.facility
                ? [
                    event(13n, IDS.facility, 'WorkOrder', IDS.entity, true),
                    event(14n, IDS.facility, 'WorkOrderChecklist', IDS.checklist, true),
                ]
                : [
                    event(15n, IDS.facilityTwo, 'WorkOrder', IDS.entity, false),
                    event(16n, IDS.facilityTwo, 'WorkOrderChecklist', IDS.checklist, false),
                ]
        ));

        const removed = await service.getChanges(auth(), IDS.facility, { cursor: oldCursor, limit: 10 });
        expect(removed.changes.map((change: any) => [change.entityType, change.tombstone])).toEqual([
            ['WorkOrder', true],
            ['WorkOrderChecklist', true],
        ]);
        const added = await service.getChanges(auth(), IDS.facilityTwo, { cursor: newCursor, limit: 10 });
        expect(added.changes.map((change: any) => [change.entityType, change.tombstone])).toEqual([
            ['WorkOrder', false],
            ['WorkOrderChecklist', false],
        ]);
        await expect(service.getChanges(auth(), IDS.facilityTwo, { cursor: oldCursor, limit: 10 }))
            .rejects.toMatchObject({ code: 'MOBILE_CURSOR_INVALID' });
    });

    it('converges the parent and checklist when the assigned technician changes', async () => {
        const data = fixture();
        const state = database(data.publicKey);
        const service = createMobileSyncService({ tenantDb: () => state.db, tokenService: data.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
        const oldAuth = auth(UserRole.TECHNICIAN, IDS.user);
        const newAuth = auth(UserRole.TECHNICIAN, IDS.assigneeTwo);
        const oldCursor = (await service.getChanges(oldAuth, IDS.facility, { limit: 10 })).nextCursor;
        const newCursor = (await service.getChanges(newAuth, IDS.facility, { limit: 10 })).nextCursor;
        const event = (sequence: bigint, entityType: string, entityId: string, tombstone: boolean) => ({
            id: `change-${sequence}`,
            sequence,
            companyId: IDS.company,
            facilityId: IDS.facility,
            entityType,
            entityId,
            serverVersion: sequence.toString(),
            tombstone,
            payload: tombstone ? { reason: 'VISIBILITY_REVOKED' } : { title: 'Reassigned work', isCompleted: false },
            changedAt: NOW,
        });
        state.db.mobileChangeEvent.findMany.mockImplementation(async ({ where }: any) => (
            where.audienceUserId === IDS.user
                ? [event(13n, 'WorkOrder', IDS.entity, true), event(14n, 'WorkOrderChecklist', IDS.checklist, true)]
                : [event(15n, 'WorkOrder', IDS.entity, false), event(16n, 'WorkOrderChecklist', IDS.checklist, false)]
        ));

        const removed = await service.getChanges(oldAuth, IDS.facility, { cursor: oldCursor, limit: 10 });
        const added = await service.getChanges(newAuth, IDS.facility, { cursor: newCursor, limit: 10 });
        expect(removed.changes.map((change: any) => [change.entityType, change.tombstone])).toEqual([
            ['WorkOrder', true],
            ['WorkOrderChecklist', true],
        ]);
        expect(added.changes.map((change: any) => [change.entityType, change.tombstone])).toEqual([
            ['WorkOrder', false],
            ['WorkOrderChecklist', false],
        ]);
    });

    it('uses role audiences rather than operation authors and never exposes assignee identity to requester snapshots', async () => {
        const audienceCases: Array<[UserRole, Record<string, unknown>]> = [
            [UserRole.SUPER_ADMIN, { audienceType: 'FACILITY' }],
            [UserRole.ADMIN, { audienceType: 'FACILITY' }],
            [UserRole.MANAGER, { audienceType: 'FACILITY' }],
            [UserRole.VIEWER, { audienceType: 'FACILITY' }],
            [UserRole.TECHNICIAN, { audienceType: 'ASSIGNEE', audienceUserId: IDS.user }],
            [UserRole.REQUESTER, { audienceType: 'REQUESTER', audienceUserId: IDS.user }],
        ];
        for (const [role, expectedAudience] of audienceCases) {
            const data = fixture();
            const state = database(data.publicKey);
            const service = createMobileSyncService({ tenantDb: () => state.db, tokenService: data.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
            const initial = await service.getChanges(auth(role), IDS.facility, { limit: 10 });
            await service.getChanges(auth(role), IDS.facility, { cursor: initial.nextCursor, limit: 10 });
            expect(state.db.mobileChangeEvent.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
                where: expect.objectContaining(expectedAudience),
            }));
        }

        const data = fixture();
        const state = database(data.publicKey);
        state.db.workOrder.findMany.mockResolvedValue([{
            id: IDS.entity,
            status: 'OPEN',
            version: 3,
            title: 'Requester work',
            priority: 'MEDIUM',
            dueDate: NOW,
            updatedAt: NOW,
            assignedToId: '00000000-0000-4000-8000-000000000055',
            part: null,
            checklist: [],
        }]);
        const service = createMobileSyncService({ tenantDb: () => state.db, tokenService: data.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
        const page = await service.getChanges(auth(UserRole.REQUESTER), IDS.facility, { limit: 10 });
        expect(page.changes[0].payload).not.toHaveProperty('assignedToId');
        expect(page.changes[0].payload).toMatchObject({
            projection: 'OWN_REQUEST',
            companyId: IDS.company,
            principalId: IDS.user,
            facilityId: IDS.facility,
            workOrderId: IDS.entity,
            assetName: null,
        });
        expect(state.db.workOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ createdById: IDS.user, facilityId: IDS.facility }),
        }));
    });

    it('rejects payload hash tamper, foreign assertions, stale lease authz and device signatures before any ledger write', async () => {
        const cases = [
            (data: ReturnType<typeof fixture>) => ({ ...data.batch, operations: [{ ...data.operation, payloadHash: 'b'.repeat(64) }] }),
            (data: ReturnType<typeof fixture>) => ({ ...data.batch, companyId: '00000000-0000-4000-8000-000000000099', operations: [{ ...data.operation, companyId: '00000000-0000-4000-8000-000000000099' }] }),
            (data: ReturnType<typeof fixture>) => ({ ...data.batch, operations: [{ ...data.operation, payload: { content: 'tampered' } }] }),
        ];
        for (const mutate of cases) {
            const data = fixture();
            const state = database(data.publicKey);
            const service = createMobileSyncService({ tenantDb: () => state.db, tokenService: data.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
            await expect(service.acceptBatch(auth(), mutate(data), { ipAddress: 'x' })).rejects.toMatchObject({ statusCode: expect.any(Number) });
            expect(state.batches).toHaveLength(0);
            expect(state.operations).toHaveLength(0);
        }
    });

    it('rejects moving an operation receipt to another batch even when the payload hash matches', async () => {
        const data = fixture();
        const state = database(data.publicKey);
        state.operations.push({
            id: '00000000-0000-4000-8000-000000000077',
            opId: IDS.operation,
            batchId: '00000000-0000-4000-8000-000000000077',
            payloadHash: data.operation.payloadHash,
            status: 'APPLIED',
            processedAt: NOW,
            serverVersion: '2',
        });
        const service = createMobileSyncService({ tenantDb: () => state.db, tokenService: data.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
        await expect(service.acceptBatch(auth(), data.batch, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_MISMATCH' });
        expect(state.operations).toHaveLength(1);

        state.operations[0].payloadHash = 'c'.repeat(64);
        const mismatchedOperation: Record<string, any> = { ...data.operation, batchId: '00000000-0000-4000-8000-000000000088' };
        mismatchedOperation.deviceSignature = crypto.sign(null, mobileOperationSigningBytes(mismatchedOperation), data.keys.privateKey).toString('base64url');
        await expect(service.acceptBatch(auth(), { ...data.batch, batchId: '00000000-0000-4000-8000-000000000088', operations: [mismatchedOperation] }, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_MISMATCH' });
    });

    it('negotiates protocol N-1 across submit, poll and changes without adding v2-only pagination fields', async () => {
        const compatible = fixture(1);
        const compatibleState = database(compatible.publicKey);
        const compatibleService = createMobileSyncService({
            tenantDb: () => compatibleState.db,
            tokenService: compatible.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });
        const accepted = await compatibleService.acceptBatch(auth(), compatible.batch, { ipAddress: 'x' });
        expect(accepted).toMatchObject({ protocolVersion: 1, batchId: IDS.batch, status: 'ACCEPTED' });
        expect(accepted.operations).toEqual([
            expect.objectContaining({ protocolVersion: 1, opId: IDS.operation, state: 'ACCEPTED' }),
        ]);

        await expect(compatibleService.getBatch(auth(), IDS.batch, 1)).resolves.toMatchObject({
            protocolVersion: 1,
            operations: [expect.objectContaining({ protocolVersion: 1 })],
        });

        compatibleState.db.mobileSyncOperation.findMany.mockClear();
        await expect(compatibleService.getBatch(auth(), IDS.batch, 2)).rejects.toMatchObject({
            statusCode: 426,
            code: 'MOBILE_PROTOCOL_UNSUPPORTED',
        });
        expect(compatibleState.db.mobileSyncOperation.findMany).not.toHaveBeenCalled();

        const changes = await compatibleService.getChanges(auth(), IDS.facility, { limit: 10 }, 1);
        expect(changes.protocolVersion).toBe(1);
        expect(changes).not.toHaveProperty('hasMore');
    });

    it('rejects an expired lease before durable writes', async () => {

        const expired = fixture();
        const expiredState = database(expired.publicKey);
        const expiredService = createMobileSyncService({
            tenantDb: () => expiredState.db,
            tokenService: expired.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => new Date(NOW.getTime() + 3_601_000),
        });
        await expect(expiredService.acceptBatch(auth(), expired.batch, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 403 });
        expect(expiredState.batches).toHaveLength(0);
        expect(expiredState.operations).toHaveLength(0);
    });

    it('rejects protocol ambiguity between a v1 batch and a v2 offline lease', async () => {
        const compatible = fixture(1);
        const current = fixture(2);
        const state = database(compatible.publicKey);
        const service = createMobileSyncService({
            tenantDb: () => state.db,
            tokenService: compatible.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });

        await expect(service.acceptBatch(auth(), {
            ...compatible.batch,
            offlineLeaseToken: current.batch.offlineLeaseToken,
        }, { ipAddress: 'x' })).rejects.toMatchObject({
            statusCode: 403,
            code: 'MOBILE_LEASE_STALE',
        });
        expect(state.batches).toHaveLength(0);
        expect(state.operations).toHaveLength(0);
    });

    it('rejects unsupported change response negotiation with the canonical protocol error', async () => {
        const data = fixture();
        const state = database(data.publicKey);
        const service = createMobileSyncService({
            tenantDb: () => state.db,
            tokenService: data.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });

        await expect(service.getChanges(auth(), IDS.facility, { limit: 10 }, 3)).rejects.toMatchObject({
            statusCode: 426,
            code: 'MOBILE_PROTOCOL_UNSUPPORTED',
        });
        expect(state.db.facility.findFirst).not.toHaveBeenCalled();
    });

    it('persists same-entity ordering and rolls the complete ledger back if any operation insert fails', async () => {
        const data = fixture();
        const second: Record<string, any> = {
            ...data.operation,
            opId: '00000000-0000-4000-8000-000000000017',
            idempotencyKey: 'mobile-comment-operation-2',
            payload: { content: 'Second inspection' },
        };
        second.payloadHash = computeCanonicalPayloadHash(second.payload);
        second.deviceSignature = crypto.sign(null, mobileOperationSigningBytes(second), data.keys.privateKey).toString('base64url');
        const batch = { ...data.batch, operations: [data.operation, second] };

        const state = database(data.publicKey);
        const service = createMobileSyncService({ tenantDb: () => state.db, tokenService: data.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
        await service.acceptBatch(auth(), batch, { ipAddress: 'x' });
        expect(state.operations).toHaveLength(2);
        expect(state.operations[1]).toMatchObject({
            batchOrder: 1,
            dependencyIds: [data.operation.opId],
        });

        const rollbackData = fixture();
        const rollbackSecond: Record<string, any> = { ...second, batchId: rollbackData.batch.batchId };
        rollbackSecond.deviceSignature = crypto.sign(null, mobileOperationSigningBytes(rollbackSecond), rollbackData.keys.privateKey).toString('base64url');
        const rollbackState = database(rollbackData.publicKey);
        rollbackState.db.mobileSyncOperation.create
            .mockImplementationOnce(async ({ data: operationData }: any) => {
                const row = { id: crypto.randomUUID(), status: 'ACCEPTED', createdAt: NOW, ...operationData };
                rollbackState.operations.push(row);
                return row;
            })
            .mockRejectedValueOnce(new Error('injected insert failure'));
        const rollbackService = createMobileSyncService({ tenantDb: () => rollbackState.db, tokenService: rollbackData.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
        await expect(rollbackService.acceptBatch(auth(), { ...rollbackData.batch, operations: [rollbackData.operation, rollbackSecond] }, { ipAddress: 'x' }))
            .rejects.toThrow('injected insert failure');
        expect(rollbackState.batches).toHaveLength(0);
        expect(rollbackState.operations).toHaveLength(0);
    });

    it('derives same-entity order only from signed fields and is invariant to outer array reorder', async () => {
        const data = fixture();
        const later: Record<string, any> = {
            ...data.operation,
            opId: '00000000-0000-4000-8000-000000000027',
            idempotencyKey: 'mobile-comment-operation-later',
            clientTimestamp: new Date(NOW.getTime() + 1_000).toISOString(),
            payload: { content: 'Later signed operation' },
        };
        later.payloadHash = computeCanonicalPayloadHash(later.payload);
        later.deviceSignature = crypto.sign(null, mobileOperationSigningBytes(later), data.keys.privateKey).toString('base64url');
        const state = database(data.publicKey);
        const service = createMobileSyncService({ tenantDb: () => state.db, tokenService: data.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });

        await service.acceptBatch(auth(), { ...data.batch, operations: [later, data.operation] }, { ipAddress: 'x' });

        const earlierStored = state.operations.find((item) => item.opId === data.operation.opId);
        const laterStored = state.operations.find((item) => item.opId === later.opId);
        expect(earlierStored).toMatchObject({ batchOrder: 0, dependencyIds: [] });
        expect(laterStored).toMatchObject({ batchOrder: 1, dependencyIds: [data.operation.opId] });
    });

    it('rejects online-only operation types and current role downgrade regardless of old lease assertions', async () => {
        const data = fixture();
        const state = database(data.publicKey);
        const service = createMobileSyncService({ tenantDb: () => state.db, tokenService: data.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
        const operation: Record<string, any> = { ...data.operation, operationType: 'WORK_ORDER_APPROVE' };
        operation.deviceSignature = crypto.sign(null, mobileOperationSigningBytes(operation), data.keys.privateKey).toString('base64url');
        await expect(service.acceptBatch(auth(), { ...data.batch, operations: [operation] }, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_OPERATION_ONLINE_ONLY' });
        await expect(service.acceptBatch(auth(UserRole.VIEWER), data.batch, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 403 });
    });

    it('rejects a signed operation whose entity type does not match its operation type', async () => {
        const data = fixture();
        const state = database(data.publicKey);
        const poisoned: Record<string, any> = { ...data.operation, entityType: 'Part' };
        poisoned.deviceSignature = crypto.sign(
            null,
            mobileOperationSigningBytes(poisoned),
            data.keys.privateKey,
        ).toString('base64url');
        const service = createMobileSyncService({
            tenantDb: () => state.db,
            tokenService: data.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });

        await expect(service.acceptBatch(
            auth(),
            { ...data.batch, operations: [poisoned] },
            { ipAddress: 'x' },
        )).rejects.toMatchObject({
            statusCode: 400,
            code: 'MOBILE_OPERATION_ENTITY_TYPE_MISMATCH',
        });
        expect(state.operations).toHaveLength(0);
        expect(state.batches).toHaveLength(0);
    });
});
