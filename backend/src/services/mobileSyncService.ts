import crypto from 'crypto';
import { LogAction, UserRole } from '@prisma/client';
import {
    MobileSyncBatchRequestSchema,
    type MobileOperationEnvelope,
    type MobileSyncBatchRequest,
} from '@neryth/shared/mobile';
import { config } from '../config';
import { getTenantPrisma } from '../config/tenantPrisma';
import { getFacilityCapabilities } from './capabilityService';
import { mobileAllowedOperationTypes } from './mobileAuthorizationService';
import { mobileAuthService, MobileApiError, type MobileAuthContext } from './mobileAuthService';
import { toMobileWireAuthzVersion, type MobileTokenService } from './mobileTokenService';
import {
    MOBILE_CURRENT_PROTOCOL_VERSION,
    MOBILE_MINIMUM_PROTOCOL_VERSION,
    MOBILE_SCHEMA_VERSION,
    assertSupportedMobileProtocol,
    computeCanonicalPayloadHash,
    createMobileCursorCodec,
    sortMobileOperations,
    verifyMobileOperationDeviceSignature,
} from './mobileSyncProtocol';
import { processDurableMobileBatch } from '../workers/mobileSyncWorker';

type RequestContext = { ipAddress: string; requestId?: string };
type TenantDb = ReturnType<typeof getTenantPrisma> | Record<string, any>;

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

function receipt(operation: any, now: Date) {
    if (!operation?.id) {
        throw new MobileApiError(500, 'MOBILE_RECEIPT_INVALID', 'Durable mobile operation receipt is unavailable');
    }
    if (operation.status === 'APPLIED' && !operation.serverVersion) {
        throw new MobileApiError(500, 'MOBILE_RECEIPT_INVALID', 'Applied mobile operation is missing its server version');
    }
    return {
        protocolVersion: MOBILE_CURRENT_PROTOCOL_VERSION,
        schemaVersion: MOBILE_SCHEMA_VERSION,
        opId: operation.opId,
        state: operation.status,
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
    db: any,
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
    const lastByEntity = new Map<string, string>();
    return operations.map((operation) => {
        const entityKey = `${operation.entityType}\u0000${operation.entityId}`;
        const previous = lastByEntity.get(entityKey);
        lastByEntity.set(entityKey, operation.opId);
        return {
            ...operation,
            dependencyIds: previous
                ? [...new Set([...operation.dependencyIds, previous])]
                : operation.dependencyIds,
        };
    });
}

function assertLeaseScope(claims: ReturnType<MobileTokenService['verifyLeaseToken']>, batch: MobileSyncBatchRequest, auth: MobileAuthContext): void {
    if (claims.companyId !== auth.user.companyId
        || claims.userId !== auth.user.id
        || claims.facilityId !== batch.facilityId
        || claims.deviceId !== auth.device.id
        || claims.deviceSessionId !== auth.device.sessionId
        || claims.authzVersion !== auth.authzFingerprint) {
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
        const db = dependencies.tenantDb(auth.user.companyId) as any;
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
        const batchPayloadHash = computeCanonicalPayloadHash(batch as any);
        const idempotencyKeys = new Set(batch.operations.map((operation) => operation.idempotencyKey));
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
            accepted = await db.$transaction(async (tx: any) => {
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
                    getFacilityCapabilities(auth.user, facility as any),
                ));
                for (const operation of batch.operations) {
                    if (!INITIAL_OFFLINE_OPERATION_TYPES.has(operation.operationType)) {
                        return { error: new MobileApiError(403, 'MOBILE_OPERATION_ONLINE_ONLY', 'This operation requires an online workflow') };
                    }
                    if (!allowed.has(operation.operationType)) {
                        return { error: new MobileApiError(403, 'MOBILE_OPERATION_FORBIDDEN', 'Current role or facility capability forbids this operation') };
                    }
                    try {
                        verifyMobileOperationDeviceSignature(operation as any, device.publicKey);
                    } catch (error) {
                        await writeSecurityAudit(tx, auth, context, 'DEVICE_SIGNATURE_INVALID');
                        return { error: error instanceof MobileApiError ? error : new MobileApiError(403, 'MOBILE_DEVICE_SIGNATURE_INVALID', 'Mobile operation signature is invalid') };
                    }
                }
                const existingOperations = await tx.mobileSyncOperation.findMany({
                    where: { opId: { in: batch.operations.map((operation) => operation.opId) } },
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
                        facilityId: batch.facilityId,
                        protocolVersion: batch.protocolVersion,
                        schemaVersion: batch.schemaVersion,
                        authzFingerprint: auth.authzFingerprint,
                        leaseId: lease.leaseId,
                        payloadHash: batchPayloadHash,
                        operationOrder: batch.operations.map((operation) => operation.opId),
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
        const byOpId = new Map(accepted.operations.map((operation: any) => [operation.opId, operation]));
        return {
            protocolVersion: MOBILE_CURRENT_PROTOCOL_VERSION,
            schemaVersion: MOBILE_SCHEMA_VERSION,
            batchId: batch.batchId,
            status: accepted.batch.status,
            replayed: accepted.replayed,
            operations: batch.operations.map((operation) => receipt(byOpId.get(operation.opId), now())),
        };
    }

    async function getBatch(auth: MobileAuthContext, batchId: string) {
        const db = dependencies.tenantDb(auth.user.companyId) as any;
        const batch = await db.mobileSyncBatch.findFirst({
            where: { id: batchId, userId: auth.user.id, deviceId: auth.device.id },
        });
        if (!batch) throw new MobileApiError(404, 'MOBILE_BATCH_NOT_FOUND', 'Mobile sync batch not found');
        const stored = await db.mobileSyncOperation.findMany({ where: { batchId }, orderBy: { batchOrder: 'asc' } });
        const byOpId = new Map(stored.map((operation: any) => [operation.opId, operation]));
        const operationOrder = Array.isArray(batch.operationOrder) ? batch.operationOrder : [...byOpId.keys()];
        if (dependencies.wakeBatch && (batch.status === 'ACCEPTED' || batch.status === 'PROCESSING')) {
            void dependencies.wakeBatch(auth.user.companyId, batchId).catch(() => undefined);
        }
        return {
            protocolVersion: MOBILE_CURRENT_PROTOCOL_VERSION,
            schemaVersion: MOBILE_SCHEMA_VERSION,
            batchId,
            status: batch.status,
            operations: operationOrder.map((opId: string) => receipt(byOpId.get(opId), now())),
        };
    }

    async function getChanges(auth: MobileAuthContext, facilityId: string, input: { cursor?: string; limit?: number }) {
        const db = dependencies.tenantDb(auth.user.companyId) as any;
        const facility = await db.facility.findFirst({ where: { id: facilityId, isActive: true, deletedAt: null }, select: { id: true } });
        const assigned = auth.user.role === UserRole.ADMIN || auth.user.role === UserRole.SUPER_ADMIN
            ? Boolean(facility)
            : Boolean(facility && await db.facilityAssignment.findFirst({ where: { userId: auth.user.id, facilityId }, select: { id: true } }));
        if (!assigned) throw new MobileApiError(404, 'MOBILE_FACILITY_NOT_FOUND', 'Facility not found');
        const cursorState = input.cursor
            ? cursorCodec.verify(input.cursor, { companyId: auth.user.companyId, principalId: auth.user.id, facilityId })
            : null;
        const limit = Math.max(1, Math.min(200, input.limit ?? 100));
        if (!cursorState || cursorState.snapshotOffset !== undefined) {
            const watermark = cursorState?.sequence ?? ((await db.mobileChangeEvent.aggregate({
                where: { facilityId },
                _max: { sequence: true },
            }))._max.sequence ?? 0n);
            const snapshotOffset = cursorState?.snapshotOffset ?? 0;
            const allFacilityWork = auth.user.role === UserRole.ADMIN
                || auth.user.role === UserRole.SUPER_ADMIN
                || auth.user.role === UserRole.MANAGER;
            const visibility = allFacilityWork
                ? {}
                : auth.user.role === UserRole.REQUESTER
                    ? { createdById: auth.user.id }
                    : { assignedToId: auth.user.id };
            const workOrders = await db.workOrder.findMany({
                where: {
                    facilityId,
                    deletedAt: null,
                    status: { not: 'CANCELLED' },
                    ...visibility,
                },
                select: {
                    id: true,
                    status: true,
                    version: true,
                    title: true,
                    priority: true,
                    dueDate: true,
                    assignedToId: true,
                    checklist: {
                        select: { id: true, description: true, isCompleted: true, sortOrder: true },
                        orderBy: { sortOrder: 'asc' },
                    },
                },
                orderBy: { id: 'asc' },
                skip: snapshotOffset,
                take: limit + 1,
            });
            const hasMore = workOrders.length > limit;
            const page = workOrders.slice(0, limit);
            const nextCursor = hasMore
                ? cursorCodec.issue({
                    companyId: auth.user.companyId,
                    principalId: auth.user.id,
                    facilityId,
                    sequence: watermark,
                    snapshotOffset: snapshotOffset + page.length,
                })
                : cursorCodec.issue({
                    companyId: auth.user.companyId,
                    principalId: auth.user.id,
                    facilityId,
                    sequence: watermark,
                });
            const snapshotSequence = watermark > 0n ? watermark.toString() : '1';
            return {
                protocolVersion: MOBILE_CURRENT_PROTOCOL_VERSION,
                schemaVersion: MOBILE_SCHEMA_VERSION,
                cursor: input.cursor ?? null,
                nextCursor,
                changes: page.map((workOrder: any) => ({
                    sequence: snapshotSequence,
                    changeId: deterministicSnapshotId(`${auth.user.companyId}:${auth.user.id}:${facilityId}:WorkOrder:${workOrder.id}:${watermark}`),
                    companyId: auth.user.companyId,
                    facilityId,
                    entityType: 'WorkOrder',
                    entityId: workOrder.id,
                    serverVersion: String(workOrder.version),
                    tombstone: false,
                    payload: {
                        id: workOrder.id,
                        status: workOrder.status,
                        version: workOrder.version,
                        title: workOrder.title,
                        priority: workOrder.priority,
                        dueDate: workOrder.dueDate?.toISOString() ?? null,
                        assignedToId: workOrder.assignedToId,
                        checklist: workOrder.checklist,
                        snapshot: true,
                    },
                    changedAt: now().toISOString(),
                })),
            };
        }
        const sequence = cursorState.sequence;
        const allFacilityChanges = auth.user.role === UserRole.ADMIN
            || auth.user.role === UserRole.SUPER_ADMIN
            || auth.user.role === UserRole.MANAGER;
        const changes = await db.mobileChangeEvent.findMany({
            where: {
                facilityId,
                sequence: { gt: sequence },
                ...(allFacilityChanges ? {} : { operation: { is: { userId: auth.user.id } } }),
            },
            orderBy: { sequence: 'asc' },
            take: limit,
        });
        const nextCursor = changes.length > 0
            ? cursorCodec.issue({ companyId: auth.user.companyId, principalId: auth.user.id, facilityId, sequence: changes[changes.length - 1].sequence })
            : null;
        return {
            protocolVersion: MOBILE_CURRENT_PROTOCOL_VERSION,
            schemaVersion: MOBILE_SCHEMA_VERSION,
            cursor: input.cursor ?? null,
            nextCursor,
            changes: changes.map((change: any) => ({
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

    return { acceptBatch, getBatch, getChanges };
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
