import crypto from 'crypto';
import { LogAction, Prisma, UserRole, type MobileSyncOperation } from '@prisma/client';
import {
    MobileMyWorkSnapshotPayloadSchema,
    MobileSyncBatchRequestSchema,
    type MobileOperationEnvelope,
    type MobileSyncBatchRequest,
} from '@neryth/shared/mobile';
import { config } from '../config';
import { getTenantPrisma, type TenantPrismaClient } from '../config/tenantPrisma';
import { getFacilityCapabilities } from './capabilityService';
import { mobileAllowedOperationTypes } from './mobileAuthorizationService';
import { mobileAuthService, MobileApiError, type MobileAuthContext } from './mobileAuthService';
import { toMobileWireAuthzVersion, type MobileTokenService } from './mobileTokenService';
import {
    MOBILE_CURRENT_PROTOCOL_VERSION,
    MOBILE_MINIMUM_PROTOCOL_VERSION,
    MOBILE_SCHEMA_VERSION,
    assertMatchingMobileProtocol,
    assertSupportedMobileProtocol,
    computeCanonicalPayloadHash,
    createMobileCursorCodec,
    mobileExpectedEntityType,
    sortMobileOperations,
    verifyMobileOperationDeviceSignature,
} from './mobileSyncProtocol';
import { processDurableMobileBatch } from '../workers/mobileSyncWorker';

type RequestContext = { ipAddress: string; requestId?: string };
type TenantDb = TenantPrismaClient;

const INITIAL_OFFLINE_OPERATION_TYPES = new Set([
    'WORK_ORDER_START',
    'WORK_ORDER_PAUSE',
    'WORK_ORDER_COMPLETION_SUBMIT',
    'CHECKLIST_ITEM_CAS',
    'MEASUREMENT_APPEND',
    'COMMENT_APPEND',
    'TIME_ENTRY_APPEND',
    'EVIDENCE_DESCRIPTOR_APPEND',
    'INVENTORY_CONSUMPTION_APPEND',
]);

function isP2002(error: unknown): boolean {
    return Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'P2002');
}

function featureRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : {};
}

function deterministicSnapshotId(scope: string): string {
    const bytes = crypto.createHash('sha256').update(scope).digest().subarray(0, 16);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function myWorkVisibility(auth: MobileAuthContext): Record<string, unknown> {
    const allFacilityWork = new Set<UserRole>([
        UserRole.ADMIN,
        UserRole.SUPER_ADMIN,
        UserRole.MANAGER,
        UserRole.VIEWER,
    ]).has(auth.user.role);
    if (allFacilityWork) return {};
    return auth.user.role === UserRole.REQUESTER
        ? { createdById: auth.user.id }
        : { assignedToId: auth.user.id };
}

const MY_WORK_ORDER_SELECT = {
    id: true,
    version: true,
    title: true,
    updatedAt: true,
    part: {
        select: {
            id: true,
            name: true,
            version: true,
            runningHoursEnabled: true,
        },
    },
    checklist: {
        select: { id: true, description: true, isCompleted: true, sortOrder: true },
        orderBy: { sortOrder: 'asc' },
        take: 501,
    },
} as const;

type MyWorkOrder = Prisma.WorkOrderGetPayload<{ select: typeof MY_WORK_ORDER_SELECT }>;

function myWorkProjection(auth: MobileAuthContext, facilityId: string, workOrder: MyWorkOrder, changedAt: Date) {
    if (workOrder.checklist.length > 500) {
        throw new MobileApiError(
            409,
            'MOBILE_WORK_PROJECTION_TOO_LARGE',
            'Assigned work has more checklist items than the mobile projection can safely carry',
        );
    }
    return MobileMyWorkSnapshotPayloadSchema.parse({
        snapshot: true,
        projection: auth.user.role === UserRole.REQUESTER
            ? 'OWN_REQUEST'
            : auth.user.role === UserRole.TECHNICIAN
                ? 'ASSIGNED_WORK'
                : 'FACILITY_WORK',
        companyId: auth.user.companyId,
        principalId: auth.user.id,
        facilityId,
        workOrderId: workOrder.id,
        baseVersion: String(workOrder.version),
        title: workOrder.title,
        assetName: workOrder.part?.name ?? null,
        checklistItems: workOrder.checklist,
        meteredPartId: workOrder.part?.runningHoursEnabled === true ? workOrder.part.id : null,
        expectedVersion: workOrder.part?.runningHoursEnabled === true ? workOrder.part.version : null,
        updatedAt: workOrder.updatedAt?.toISOString?.() ?? changedAt.toISOString(),
        authzVersion: toMobileWireAuthzVersion(auth.authzFingerprint),
    });
}

function publicMobileStatus(status: string): string {
    return status === 'PROCESSING' ? 'ACCEPTED' : status;
}

function receipt(
    operation: Pick<MobileSyncOperation, 'id' | 'opId' | 'status' | 'serverVersion' | 'retryAfterSeconds' | 'errorCode' | 'errorMessage' | 'processedAt' | 'createdAt'> | null | undefined,
    now: Date,
    protocolVersion: number,
) {
    if (!operation?.id) {
        throw new MobileApiError(500, 'MOBILE_RECEIPT_INVALID', 'Durable mobile operation receipt is unavailable');
    }
    if (operation.status === 'APPLIED' && !operation.serverVersion) {
        throw new MobileApiError(500, 'MOBILE_RECEIPT_INVALID', 'Applied mobile operation is missing its server version');
    }
    return {
        protocolVersion,
        schemaVersion: MOBILE_SCHEMA_VERSION,
        opId: operation.opId,
        state: publicMobileStatus(operation.status),
        receiptId: operation.id,
        ...(operation.serverVersion ? { serverVersion: operation.serverVersion } : {}),
        ...(operation.retryAfterSeconds !== null && operation.retryAfterSeconds !== undefined
            ? { retryAfterSeconds: operation.retryAfterSeconds }
            : {}),
        ...(operation.errorCode ? {
            error: { code: operation.errorCode, message: operation.errorMessage || 'Mobile operation could not be applied' },
        } : {}),
        processedAt: (operation.processedAt ?? operation.createdAt ?? now).toISOString(),
    };
}

async function writeSecurityAudit(
    db: Pick<TenantPrismaClient, 'activityLog'>,
    auth: MobileAuthContext,
    context: RequestContext,
    reasonCode: string,
): Promise<void> {
    await db.activityLog.create({
        data: {
            userId: auth.user.id,
            userNameSnapshot: auth.user.name,
            action: LogAction.REJECT,
            entityType: 'MobileSyncBatch',
            description: 'MOBILE_SYNC_SECURITY_REJECTED',
            eventCode: 'MOBILE_SYNC_SECURITY_REJECTED',
            category: 'SECURITY',
            companyId: auth.user.companyId,
            requestId: context.requestId,
            ipAddress: context.ipAddress,
            outcome: 'REJECTED',
            metadata: { reasonCode },
        },
    });
}

function assertionMismatch(batch: MobileSyncBatchRequest, auth: MobileAuthContext): string | null {
    if (batch.companyId !== auth.user.companyId) return 'COMPANY_ASSERTION_MISMATCH';
    if (batch.principalId !== auth.user.id) return 'PRINCIPAL_ASSERTION_MISMATCH';
    if (batch.deviceId !== auth.device.id) return 'DEVICE_ASSERTION_MISMATCH';
    if (batch.authzVersion !== toMobileWireAuthzVersion(auth.authzFingerprint)) return 'AUTHZ_ASSERTION_MISMATCH';
    return null;
}

function materializeOperationDependencies(operations: readonly MobileOperationEnvelope[]) {
    const materialized = operations.map((operation) => ({
        ...operation,
        dependencyIds: [...operation.dependencyIds],
    }));
    const groups = new Map<string, typeof materialized>();
    for (const operation of materialized) {
        const entityKey = `${operation.entityType}\u0000${operation.entityId}`;
        const group = groups.get(entityKey) ?? [];
        group.push(operation);
        groups.set(entityKey, group);
    }
    for (const group of groups.values()) {
        group.sort((left, right) => left.clientTimestamp.localeCompare(right.clientTimestamp) || left.opId.localeCompare(right.opId));
        for (let index = 1; index < group.length; index += 1) {
            group[index].dependencyIds = [...new Set([...group[index].dependencyIds, group[index - 1].opId])];
        }
    }
    return materialized;
}

function assertLeaseScope(claims: ReturnType<MobileTokenService['verifyLeaseToken']>, batch: MobileSyncBatchRequest, auth: MobileAuthContext): void {
    if (claims.companyId !== auth.user.companyId
        || claims.userId !== auth.user.id
        || claims.facilityId !== batch.facilityId
        || claims.deviceId !== auth.device.id
        || claims.deviceSessionId !== auth.device.sessionId
        || claims.authzVersion !== auth.authzFingerprint
        || claims.protocolVersion !== batch.protocolVersion) {
        throw new MobileApiError(403, 'MOBILE_LEASE_STALE', 'Offline authorization lease no longer matches current authorization');
    }
    assertSupportedMobileProtocol(claims.protocolVersion);
}

export function createMobileSyncService(dependencies: {
    tenantDb: (companyId: string) => TenantDb;
    tokenService: MobileTokenService;
    cursorSecret: string;
    now?: () => Date;
    wakeBatch?: (companyId: string, batchId: string) => Promise<void>;
}) {
    const now = dependencies.now ?? (() => new Date());
    const cursorCodec = createMobileCursorCodec(dependencies.cursorSecret);

    async function acceptBatch(auth: MobileAuthContext, input: unknown, context: RequestContext) {
        const parsed = MobileSyncBatchRequestSchema.safeParse(input);
        if (!parsed.success) throw new MobileApiError(400, 'MOBILE_BATCH_INVALID', 'Mobile sync batch is invalid');
        const batch = parsed.data as MobileSyncBatchRequest;
        assertSupportedMobileProtocol(batch.protocolVersion);
        if (batch.schemaVersion !== MOBILE_SCHEMA_VERSION) {
            throw new MobileApiError(426, 'MOBILE_SCHEMA_UNSUPPORTED', 'Mobile schema version is unsupported');
        }
        const db = dependencies.tenantDb(auth.user.companyId);
        const mismatch = assertionMismatch(batch, auth);
        if (mismatch) {
            await writeSecurityAudit(db, auth, context, mismatch);
            throw new MobileApiError(403, 'MOBILE_BATCH_SCOPE_MISMATCH', 'Mobile batch does not match current authorization');
        }
        let lease;
        try {
            lease = dependencies.tokenService.verifyLeaseToken(batch.offlineLeaseToken, Math.floor(now().getTime() / 1_000));
            assertLeaseScope(lease, batch, auth);
        } catch (error) {
            await writeSecurityAudit(db, auth, context, 'LEASE_INVALID_OR_STALE');
            if (error instanceof MobileApiError) throw error;
            throw new MobileApiError(403, 'MOBILE_LEASE_INVALID', 'Offline authorization lease is invalid or expired');
        }
        const batchPayloadHash = computeCanonicalPayloadHash(
            batch as unknown as Parameters<typeof computeCanonicalPayloadHash>[0],
        );
        const idempotencyKeys = new Set(batch.operations.map(
            (operation: MobileOperationEnvelope) => operation.idempotencyKey,
        ));
        if (idempotencyKeys.size !== batch.operations.length) {
            throw new MobileApiError(409, 'IDEMPOTENCY_MISMATCH', 'Idempotency key is reused within this batch');
        }
        for (const operation of batch.operations) {
            assertSupportedMobileProtocol(operation.protocolVersion);
            if (computeCanonicalPayloadHash(operation.payload) !== operation.payloadHash) {
                await writeSecurityAudit(db, auth, context, 'PAYLOAD_HASH_MISMATCH');
                throw new MobileApiError(409, 'IDEMPOTENCY_MISMATCH', 'Operation payload hash does not match the canonical payload');
            }
        }
        const orderedOperations = sortMobileOperations(materializeOperationDependencies(batch.operations));

        let accepted;
        try {
            accepted = await db.$transaction(async (tx) => {
                const existingBatch = await tx.mobileSyncBatch.findFirst({
                    where: { id: batch.batchId, userId: auth.user.id, deviceId: auth.device.id },
                });
                if (existingBatch) {
                    if (existingBatch.payloadHash !== batchPayloadHash) {
                        return { error: new MobileApiError(409, 'IDEMPOTENCY_MISMATCH', 'Batch ID was already used with different content') };
                    }
                    const stored = await tx.mobileSyncOperation.findMany({ where: { batchId: batch.batchId }, orderBy: { batchOrder: 'asc' } });
                    return { batch: existingBatch, operations: stored, replayed: true };
                }
                const company = await tx.company.findFirst({ where: { id: auth.user.companyId }, select: { features: true } });
                const facility = await tx.facility.findFirst({
                    where: { id: batch.facilityId, isActive: true, deletedAt: null },
                    select: { id: true, sector: true, slaEnabled: true },
                });
                const device = await tx.mobileDevice.findFirst({
                    where: {
                        id: auth.device.id,
                        userId: auth.user.id,
                        sessionId: auth.device.sessionId,
                        isActive: true,
                        revokedAt: null,
                        refreshExpiresAt: { gt: now() },
                        authzFingerprint: auth.authzFingerprint,
                    },
                    select: { id: true, publicKey: true },
                });
                const assigned = auth.user.role === UserRole.ADMIN || auth.user.role === UserRole.SUPER_ADMIN
                    ? Boolean(facility)
                    : Boolean(await tx.facilityAssignment.findFirst({
                        where: { userId: auth.user.id, facilityId: batch.facilityId },
                        select: { id: true },
                    }));
                const features = featureRecord(company?.features);
                if (!company || !facility || !assigned || !device) {
                    await writeSecurityAudit(tx, auth, context, 'CURRENT_SCOPE_OR_DEVICE_INVALID');
                    return { error: new MobileApiError(403, 'MOBILE_BATCH_SCOPE_MISMATCH', 'Current mobile authorization scope is invalid') };
                }
                if (features.mobileOfflineWritesDisabled === true) {
                    return { error: new MobileApiError(403, 'MOBILE_OFFLINE_DISABLED', 'Offline writes are disabled') };
                }
                const allowed = new Set(mobileAllowedOperationTypes(
                    auth.user.role,
                    getFacilityCapabilities(auth.user, facility as unknown as Parameters<typeof getFacilityCapabilities>[1]),
                ));
                for (const operation of batch.operations) {
                    if (!INITIAL_OFFLINE_OPERATION_TYPES.has(operation.operationType)) {
                        return { error: new MobileApiError(403, 'MOBILE_OPERATION_ONLINE_ONLY', 'This operation requires an online workflow') };
                    }
                    if (!allowed.has(operation.operationType)) {
                        return { error: new MobileApiError(403, 'MOBILE_OPERATION_FORBIDDEN', 'Current role or facility capability forbids this operation') };
                    }
                    try {
                        verifyMobileOperationDeviceSignature(operation as unknown as Record<string, unknown>, device.publicKey);
                    } catch (error) {
                        await writeSecurityAudit(tx, auth, context, 'DEVICE_SIGNATURE_INVALID');
                        return { error: error instanceof MobileApiError ? error : new MobileApiError(403, 'MOBILE_DEVICE_SIGNATURE_INVALID', 'Mobile operation signature is invalid') };
                    }
                    if (mobileExpectedEntityType(operation.operationType) !== operation.entityType) {
                        return {
                            error: new MobileApiError(
                                400,
                                'MOBILE_OPERATION_ENTITY_TYPE_MISMATCH',
                                'Operation type does not match its authoritative entity type',
                            ),
                        };
                    }
                }
                const existingOperations = await tx.mobileSyncOperation.findMany({
                    where: {
                        opId: {
                            in: batch.operations.map((operation: MobileOperationEnvelope) => operation.opId),
                        },
                    },
                });
                if (existingOperations.length > 0) {
                    return {
                        error: new MobileApiError(
                            409,
                            'IDEMPOTENCY_MISMATCH',
                            'An operation ID is already bound to another immutable batch; retry the original batch or poll its status',
                        ),
                    };
                }
                const createdBatch = await tx.mobileSyncBatch.create({
                    data: {
                        id: batch.batchId,
                        companyId: auth.user.companyId,
                        userId: auth.user.id,
                        deviceId: auth.device.id,
                        deviceSessionId: auth.device.sessionId,
                        facilityId: batch.facilityId,
                        protocolVersion: batch.protocolVersion,
                        schemaVersion: batch.schemaVersion,
                        authzFingerprint: auth.authzFingerprint,
                        leaseId: lease.leaseId,
                        payloadHash: batchPayloadHash,
                        operationOrder: batch.operations.map(
                            (operation: MobileOperationEnvelope) => operation.opId,
                        ),
                        clientTimestamp: new Date(batch.clientTimestamp),
                    },
                });
                const createdOperations = [];
                for (const [batchOrder, operation] of orderedOperations.entries()) {
                    createdOperations.push(await tx.mobileSyncOperation.create({
                        data: {
                            opId: operation.opId,
                            batchId: batch.batchId,
                            companyId: auth.user.companyId,
                            facilityId: batch.facilityId,
                            userId: auth.user.id,
                            deviceId: auth.device.id,
                            idempotencyKey: operation.idempotencyKey,
                            payloadHash: operation.payloadHash,
                            operationType: operation.operationType,
                            entityType: operation.entityType,
                            entityId: operation.entityId,
                            baseVersion: operation.baseVersion,
                            batchOrder,
                            dependencyIds: operation.dependencyIds,
                            payload: operation.payload,
                            clientTimestamp: new Date(operation.clientTimestamp),
                        },
                    }));
                }
                await tx.activityLog.create({
                    data: {
                        userId: auth.user.id,
                        userNameSnapshot: auth.user.name,
                        action: LogAction.CREATE,
                        entityType: 'MobileSyncBatch',
                        entityId: batch.batchId,
                        description: 'MOBILE_SYNC_BATCH_ACCEPTED',
                        eventCode: 'MOBILE_SYNC_BATCH_ACCEPTED',
                        category: 'MOBILE_SYNC',
                        companyId: auth.user.companyId,
                        facilityId: batch.facilityId,
                        requestId: context.requestId,
                        ipAddress: context.ipAddress,
                        outcome: 'ACCEPTED',
                        metadata: { operationCount: batch.operations.length, protocolVersion: batch.protocolVersion },
                    },
                });
                return { batch: createdBatch, operations: createdOperations, replayed: false };
            });
        } catch (error) {
            if (isP2002(error)) throw new MobileApiError(409, 'IDEMPOTENCY_MISMATCH', 'Batch or operation identity was already used');
            throw error;
        }
        if (accepted.error) throw accepted.error;
        if (dependencies.wakeBatch) {
            void dependencies.wakeBatch(auth.user.companyId, batch.batchId).catch(() => undefined);
        }
        const responseProtocolVersion = accepted.batch.protocolVersion;
        assertSupportedMobileProtocol(responseProtocolVersion);
        const byOpId = new Map(accepted.operations.map((operation) => [operation.opId, operation]));
        return {
            protocolVersion: responseProtocolVersion,
            schemaVersion: MOBILE_SCHEMA_VERSION,
            batchId: batch.batchId,
            status: publicMobileStatus(accepted.batch.status),
            replayed: accepted.replayed,
            operations: batch.operations.map((operation: MobileOperationEnvelope) => (
                receipt(byOpId.get(operation.opId), now(), responseProtocolVersion)
            )),
        };
    }

    async function getBatch(auth: MobileAuthContext, batchId: string, expectedProtocolVersion?: number) {
        const db = dependencies.tenantDb(auth.user.companyId);
        const batch = await db.mobileSyncBatch.findFirst({
            where: { id: batchId, userId: auth.user.id, deviceId: auth.device.id },
        });
        if (!batch) throw new MobileApiError(404, 'MOBILE_BATCH_NOT_FOUND', 'Mobile sync batch not found');
        assertSupportedMobileProtocol(batch.protocolVersion);
        if (expectedProtocolVersion !== undefined) {
            assertMatchingMobileProtocol(expectedProtocolVersion, batch.protocolVersion);
        }
        const stored = await db.mobileSyncOperation.findMany({ where: { batchId }, orderBy: { batchOrder: 'asc' } });
        const byOpId = new Map(stored.map((operation) => [operation.opId, operation]));
        const operationOrder = Array.isArray(batch.operationOrder)
            ? batch.operationOrder
            : [...byOpId.keys()];
        if (!operationOrder.every((opId): opId is string => typeof opId === 'string')) {
            throw new MobileApiError(500, 'MOBILE_RECEIPT_INVALID', 'Durable mobile operation order is invalid');
        }
        if (dependencies.wakeBatch && (batch.status === 'ACCEPTED' || batch.status === 'PROCESSING')) {
            void dependencies.wakeBatch(auth.user.companyId, batchId).catch(() => undefined);
        }
        return {
            protocolVersion: batch.protocolVersion,
            schemaVersion: MOBILE_SCHEMA_VERSION,
            batchId,
            status: publicMobileStatus(batch.status),
            operations: operationOrder.map((opId: string) => receipt(byOpId.get(opId), now(), batch.protocolVersion)),
        };
    }

    async function getChanges(
        auth: MobileAuthContext,
        facilityId: string,
        input: { cursor?: string; limit?: number },
        protocolVersion = MOBILE_CURRENT_PROTOCOL_VERSION,
    ) {
        assertSupportedMobileProtocol(protocolVersion);
        const db = dependencies.tenantDb(auth.user.companyId);
        const facility = await db.facility.findFirst({ where: { id: facilityId, isActive: true, deletedAt: null }, select: { id: true } });
        const assigned = auth.user.role === UserRole.ADMIN || auth.user.role === UserRole.SUPER_ADMIN
            ? Boolean(facility)
            : Boolean(facility && await db.facilityAssignment.findFirst({ where: { userId: auth.user.id, facilityId }, select: { id: true } }));
        if (!assigned) throw new MobileApiError(404, 'MOBILE_FACILITY_NOT_FOUND', 'Facility not found');
        const cursorState = input.cursor
            ? cursorCodec.verify(input.cursor, { companyId: auth.user.companyId, principalId: auth.user.id, facilityId })
            : null;
        const limit = Math.max(1, Math.min(200, input.limit ?? 100));
        await db.mobileSyncSnapshot.deleteMany({ where: { userId: auth.user.id, expiresAt: { lte: now() } } });

        let snapshot = cursorState?.snapshotId
            ? await db.mobileSyncSnapshot.findFirst({
                where: {
                    id: cursorState.snapshotId,
                    facilityId,
                    userId: auth.user.id,
                    authzFingerprint: auth.authzFingerprint,
                    expiresAt: { gt: now() },
                },
            })
            : null;
        if (cursorState?.snapshotId && !snapshot) {
            throw new MobileApiError(410, 'MOBILE_SNAPSHOT_EXPIRED', 'Mobile snapshot expired; start a new synchronization');
        }
        if (!cursorState) {
            snapshot = await db.$transaction(async (tx) => {
                const watermark = (await tx.mobileChangeEvent.aggregate({
                    where: { facilityId },
                    _max: { sequence: true },
                }))._max.sequence ?? 0n;
                const workOrders = await tx.workOrder.findMany({
                    where: {
                        facilityId,
                        deletedAt: null,
                        status: { notIn: ['COMPLETED', 'CANCELLED'] },
                        ...myWorkVisibility(auth),
                    },
                    select: MY_WORK_ORDER_SELECT,
                    orderBy: { id: 'asc' },
                });
                if (workOrders.some((workOrder) => workOrder.checklist.length > 500)) {
                    throw new MobileApiError(
                        409,
                        'MOBILE_WORK_PROJECTION_TOO_LARGE',
                        'Assigned work has more checklist items than the mobile projection can safely carry',
                    );
                }
                const previousSnapshot = await tx.mobileSyncSnapshot.findFirst({
                    where: {
                        facilityId,
                        userId: auth.user.id,
                        authzFingerprint: auth.authzFingerprint,
                        expiresAt: { gt: now() },
                    },
                    select: { id: true },
                    orderBy: { createdAt: 'desc' },
                });
                const previousItems = previousSnapshot
                    ? await tx.mobileSyncSnapshotItem.findMany({
                        where: { snapshotId: previousSnapshot.id },
                        select: { entityType: true, entityId: true, payload: true },
                    })
                    : [];
                const currentWorkOrderIds = new Set(workOrders.map((workOrder) => workOrder.id));
                const tombstones = previousItems.filter((item) => {
                    const payload = featureRecord(item.payload);
                    return item.entityType === 'WorkOrder'
                        && payload.tombstone !== true
                        && !currentWorkOrderIds.has(item.entityId);
                });
                const snapshotId = crypto.randomUUID();
                const createdAt = now();
                const created = await tx.mobileSyncSnapshot.create({
                    data: {
                        id: snapshotId,
                        companyId: auth.user.companyId,
                        facilityId,
                        userId: auth.user.id,
                        authzFingerprint: auth.authzFingerprint,
                        watermark,
                        expiresAt: new Date(createdAt.getTime() + 30 * 60 * 1_000),
                    },
                });
                if (workOrders.length > 0 || tombstones.length > 0) {
                    await tx.mobileSyncSnapshotItem.createMany({
                        data: [
                            ...workOrders.map((workOrder) => {
                            const projection = myWorkProjection(auth, facilityId, workOrder, createdAt);
                            return {
                                companyId: auth.user.companyId,
                                facilityId,
                                userId: auth.user.id,
                                snapshotId,
                                entityType: 'WorkOrder',
                                entityId: workOrder.id,
                                sortKey: `WorkOrder:${workOrder.id}`,
                                payload: {
                                    sequence: (watermark > 0n ? watermark : 1n).toString(),
                                    changeId: deterministicSnapshotId(`${auth.user.companyId}:${auth.user.id}:${facilityId}:WorkOrder:${workOrder.id}:${watermark}`),
                                    serverVersion: String(workOrder.version),
                                    changedAt: createdAt.toISOString(),
                                    tombstone: false,
                                    data: projection,
                                },
                            };
                            }),
                            ...tombstones.map((item) => {
                                const previousPayload = featureRecord(item.payload);
                                return {
                                    companyId: auth.user.companyId,
                                    facilityId,
                                    userId: auth.user.id,
                                    snapshotId,
                                    entityType: 'WorkOrder',
                                    entityId: item.entityId,
                                    sortKey: `WorkOrder:${item.entityId}`,
                                    payload: {
                                        sequence: (watermark > 0n ? watermark : 1n).toString(),
                                        changeId: deterministicSnapshotId(`${auth.user.companyId}:${auth.user.id}:${facilityId}:WorkOrder:${item.entityId}:${watermark}:tombstone`),
                                        serverVersion: typeof previousPayload.serverVersion === 'string' ? previousPayload.serverVersion : 'deleted',
                                        changedAt: createdAt.toISOString(),
                                        tombstone: true,
                                        data: {},
                                    },
                                };
                            }),
                        ],
                    });
                }
                return created;
            }, { isolationLevel: 'RepeatableRead' });
        }

        if (snapshot) {
            const lastKey = cursorState?.lastKey ?? '';
            const items = await db.mobileSyncSnapshotItem.findMany({
                where: { snapshotId: snapshot.id, sortKey: { gt: lastKey } },
                orderBy: { sortKey: 'asc' },
                take: limit + 1,
            });
            const page = items.slice(0, limit);
            const hasMore = items.length > limit;
            const nextCursor = hasMore
                ? cursorCodec.issue({
                    companyId: auth.user.companyId,
                    principalId: auth.user.id,
                    facilityId,
                    sequence: snapshot.watermark,
                    snapshotId: snapshot.id,
                    lastKey: page[page.length - 1].sortKey,
                })
                : cursorCodec.issue({
                    companyId: auth.user.companyId,
                    principalId: auth.user.id,
                    facilityId,
                    sequence: snapshot.watermark,
                });
            return {
                protocolVersion,
                schemaVersion: MOBILE_SCHEMA_VERSION,
                cursor: input.cursor ?? null,
                nextCursor,
                changes: page.map((item) => {
                    const payload = featureRecord(item.payload);
                    if (typeof payload.sequence !== 'string'
                        || typeof payload.changeId !== 'string'
                        || typeof payload.serverVersion !== 'string'
                        || typeof payload.changedAt !== 'string') {
                        throw new MobileApiError(500, 'MOBILE_SNAPSHOT_INVALID', 'Durable mobile snapshot item is invalid');
                    }
                    return {
                        sequence: payload.sequence,
                        changeId: payload.changeId,
                        companyId: auth.user.companyId,
                        facilityId,
                        entityType: item.entityType,
                        entityId: item.entityId,
                        serverVersion: payload.serverVersion,
                        tombstone: payload.tombstone === true,
                        payload: featureRecord(payload.data),
                        changedAt: payload.changedAt,
                    };
                }),
            };
        }
        if (!cursorState) throw new MobileApiError(500, 'MOBILE_CURSOR_STATE_INVALID', 'Mobile cursor state is unavailable');
        const sequence = cursorState.sequence;
        const allFacilityChanges = new Set<UserRole>([
            UserRole.ADMIN,
            UserRole.SUPER_ADMIN,
            UserRole.MANAGER,
            UserRole.VIEWER,
        ]).has(auth.user.role);
        const audienceVisibility = allFacilityChanges
            ? { audienceType: 'FACILITY' }
            : auth.user.role === UserRole.REQUESTER
                ? { audienceType: 'REQUESTER', audienceUserId: auth.user.id }
                : { audienceType: 'ASSIGNEE', audienceUserId: auth.user.id };
        const changeRows = await db.mobileChangeEvent.findMany({
            where: {
                facilityId,
                sequence: { gt: sequence },
                ...audienceVisibility,
            },
            orderBy: { sequence: 'asc' },
            take: limit + 1,
        });
        const changes = changeRows.slice(0, limit);
        const nextCursor = changes.length > 0
            ? cursorCodec.issue({ companyId: auth.user.companyId, principalId: auth.user.id, facilityId, sequence: changes[changes.length - 1].sequence })
            : input.cursor!;
        return {
            protocolVersion,
            schemaVersion: MOBILE_SCHEMA_VERSION,
            cursor: input.cursor ?? null,
            nextCursor,
            changes: changes.map((change) => ({
                sequence: change.sequence.toString(),
                changeId: change.id,
                companyId: change.companyId,
                facilityId: change.facilityId,
                entityType: change.entityType,
                entityId: change.entityId,
                serverVersion: change.serverVersion,
                tombstone: change.tombstone,
                payload: change.payload,
                changedAt: change.changedAt.toISOString(),
            })),
        };
    }

    /**
     * My Work deliberately reuses the durable snapshot cursor rather than
     * inventing a second change stream. The projection remains server-derived
     * from the authenticated user, facility and current authorization state.
     */
    async function getMyWork(
        auth: MobileAuthContext,
        facilityId: string,
        input: { cursor?: string; limit?: number },
        protocolVersion = MOBILE_CURRENT_PROTOCOL_VERSION,
    ) {
        const db = dependencies.tenantDb(auth.user.companyId);
        const company = await db.company.findFirst({
            where: { id: auth.user.companyId },
            select: { id: true, features: true },
        });
        const features = featureRecord(company?.features);
        if (!company || features.mobileAccessDisabled === true) {
            throw new MobileApiError(403, 'MOBILE_ACCESS_DISABLED', 'Mobile access is disabled');
        }
        if (features.mobileFieldOperationsDisabled === true) {
            throw new MobileApiError(503, 'MOBILE_FIELD_OPERATIONS_DISABLED', 'Mobile field operations are temporarily disabled');
        }

        const cursorState = input.cursor
            ? cursorCodec.verify(input.cursor, {
                companyId: auth.user.companyId,
                principalId: auth.user.id,
                facilityId,
            })
            : null;
        const page = await getChanges(auth, facilityId, input, protocolVersion);
        if (!cursorState || cursorState.snapshotId) return page;
        if (page.changes.length === 0) {
            const refreshed = await getChanges(auth, facilityId, { limit: input.limit }, protocolVersion);
            return { ...refreshed, cursor: input.cursor ?? null };
        }
        const incremental = page.changes.filter((change) => featureRecord(change.payload).snapshot !== true);

        const directWorkOrderIds = new Set<string>();
        const partIds = new Set<string>();
        for (const change of incremental) {
            if (change.entityType === 'WorkOrder') {
                directWorkOrderIds.add(change.entityId);
                continue;
            }
            if (change.entityType === 'Part') {
                partIds.add(change.entityId);
                continue;
            }
            const payload = featureRecord(change.payload);
            if (typeof payload.workOrderId === 'string') directWorkOrderIds.add(payload.workOrderId);
        }

        const workOrders: MyWorkOrder[] = directWorkOrderIds.size === 0 && partIds.size === 0
            ? []
            : await db.workOrder.findMany({
                where: {
                    facilityId,
                    deletedAt: null,
                    status: { notIn: ['COMPLETED', 'CANCELLED'] },
                    ...myWorkVisibility(auth),
                    OR: [
                        ...(directWorkOrderIds.size > 0 ? [{ id: { in: [...directWorkOrderIds] } }] : []),
                        ...(partIds.size > 0 ? [{ partId: { in: [...partIds] } }] : []),
                    ],
                },
                select: MY_WORK_ORDER_SELECT,
                orderBy: { id: 'asc' },
            });
        const workOrdersById = new Map(workOrders.map((workOrder) => [workOrder.id, workOrder]));

        const projectedChanges: typeof page.changes = [];
        for (const change of incremental) {
            const payload = featureRecord(change.payload);
            let targetIds: string[] = [];
            if (change.entityType === 'WorkOrder') {
                targetIds = [change.entityId];
            } else if (change.entityType === 'Part') {
                targetIds = workOrders
                    .filter((workOrder) => workOrder.part?.id === change.entityId)
                    .map((workOrder) => workOrder.id);
            } else if (typeof payload.workOrderId === 'string') {
                targetIds = [payload.workOrderId];
            }

            for (const workOrderId of targetIds) {
                const workOrder = workOrdersById.get(workOrderId);
                projectedChanges.push({
                    ...change,
                    changeId: deterministicSnapshotId(`${change.changeId}:my-work:${workOrderId}`),
                    entityType: 'WorkOrder',
                    entityId: workOrderId,
                    serverVersion: workOrder ? String(workOrder.version) : change.serverVersion,
                    tombstone: !workOrder,
                    payload: workOrder
                        ? myWorkProjection(auth, facilityId, workOrder, new Date(change.changedAt))
                        : {},
                });
            }
        }
        return { ...page, changes: projectedChanges };
    }

    return { acceptBatch, getBatch, getChanges, getMyWork };
}

export const mobileSyncService = createMobileSyncService({
    tenantDb: getTenantPrisma,
    tokenService: mobileAuthService.tokenService,
    cursorSecret: config.jwtSecret || 'unconfigured-mobile-cursor-secret-do-not-use',
    wakeBatch: async (companyId, batchId) => {
        await processDurableMobileBatch(companyId, batchId);
    },
});

export const MOBILE_PROTOCOL_SUPPORT = {
    current: MOBILE_CURRENT_PROTOCOL_VERSION,
    minimum: MOBILE_MINIMUM_PROTOCOL_VERSION,
    supported: [MOBILE_MINIMUM_PROTOCOL_VERSION, MOBILE_CURRENT_PROTOCOL_VERSION],
} as const;
