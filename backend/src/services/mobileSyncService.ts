import crypto from 'crypto';
import { Department, LogAction, Prisma, Sector, UserRole, type MobileSyncOperation } from '@prisma/client';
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
import { mobileExecutesAnyWorkOrder } from './mobileFieldAccessService';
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
    orderMobileOperationsForExecution,
    verifyMobileOperationDeviceSignature,
} from './mobileSyncProtocol';
import { processDurableMobileBatch } from '../workers/mobileSyncWorker';
import { insertMobileSyncOperation } from './mobileSyncPersistence';
import {
    buildUserAuthorizationVersion,
    type UserAuthorizationState,
} from '../utils/userAuthorizationVersion';
import {
    assertMobileDomainMutationAllowed,
    readMobileAccountAuthority,
    type MobileAccountAuthority,
    type MobileAccountAuthorityTransactionDb,
} from './mobileAccountAuthorityService';

const CORRECTABLE_MOBILE_OPERATION_TYPES = new Set([
    'WORK_ORDER_START',
    'WORK_ORDER_PAUSE',
    'WORK_ORDER_COMPLETION_SUBMIT',
    'CHECKLIST_ITEM_CAS',
    'MEASUREMENT_APPEND',
    'INVENTORY_CONSUMPTION_APPEND',
]);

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
    // My Work is what the app lets the user execute: a manager without WORK_ORDER_MANAGE only
    // executes assigned work, like on the web. The facility board still shows them everything.
    if (auth.user.role === UserRole.MANAGER && !mobileExecutesAnyWorkOrder(auth.user)) {
        return { assignedToId: auth.user.id };
    }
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

// The app always starts work with WORK_ORDER_START, which needs OPEN; a DRAFT is not released yet
// (web promotes DRAFT -> OPEN on assignment), so only a requester's own DRAFT requests are listed.
function myWorkStatusFilter(auth: MobileAuthContext): Prisma.EnumWorkOrderStatusFilter {
    return auth.user.role === UserRole.REQUESTER
        ? { notIn: ['COMPLETED', 'CANCELLED'] }
        : { notIn: ['DRAFT', 'COMPLETED', 'CANCELLED'] };
}

const MY_WORK_ORDER_SELECT = {
    id: true,
    version: true,
    title: true,
    priority: true,
    dueDate: true,
    updatedAt: true,
    part: {
        select: {
            id: true,
            name: true,
            version: true,
            runningHoursEnabled: true,
            currentRunningHours: true,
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
        priority: workOrder.priority,
        dueDate: workOrder.dueDate?.toISOString?.() ?? null,
        // Running hours are the only metered quantity a part carries.
        meterReading: workOrder.part?.runningHoursEnabled === true ? workOrder.part.currentRunningHours : null,
        meterUnit: workOrder.part?.runningHoursEnabled === true ? 'HOURS' : null,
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

function leaseStale(): never {
    throw new MobileApiError(
        403,
        'MOBILE_LEASE_STALE',
        'Offline authorization lease no longer matches current authorization',
    );
}

function assertLeaseScope(claims: ReturnType<MobileTokenService['verifyLeaseToken']>, batch: MobileSyncBatchRequest, auth: MobileAuthContext): void {
    if (claims.companyId !== auth.user.companyId
        || claims.userId !== auth.user.id
        || claims.facilityId !== batch.facilityId
        || claims.deviceId !== auth.device.id
        || claims.deviceSessionId !== auth.device.sessionId
        || claims.authzVersion !== auth.authzFingerprint
        || claims.protocolVersion !== batch.protocolVersion) {
        return leaseStale();
    }
    assertSupportedMobileProtocol(claims.protocolVersion);
}

function fullAccessBoundary(authority: MobileAccountAuthority): Date | null {
    const subscription = authority.principal?.company?.subscription;
    if (authority.accountAccess.state === 'TRIAL') {
        return validAuthorityDate(subscription?.trialEndsAt) ? subscription.trialEndsAt : leaseStale();
    }
    if (authority.accountAccess.state === 'ACTIVE') {
        if (subscription?.currentPeriodEnd === null) return null;
        return validAuthorityDate(subscription?.currentPeriodEnd)
            ? subscription.currentPeriodEnd
            : leaseStale();
    }
    return leaseStale();
}

function latestLegacyLifecycleUpdate(authority: MobileAccountAuthority): Date {
    const principal = authority.principal;
    const company = principal?.company;
    const subscription = company?.subscription;
    const enrollment = company?.selfServiceEnrollment;
    const candidates: unknown[] = [
        principal?.updatedAt,
        company?.updatedAt,
        subscription?.updatedAt,
    ];
    if (enrollment) {
        candidates.push(enrollment.updatedAt, enrollment.ownerUser?.updatedAt);
    }
    if (candidates.some((candidate) => !validAuthorityDate(candidate))) return leaseStale();
    return new Date(Math.max(...(candidates as Date[]).map((candidate) => candidate.getTime())));
}

/**
 * V2 leases carry the exact lifecycle revision. Drain-only v1 cannot change its
 * signed shape, so it is accepted only when minted after every authoritative
 * graph update and when its expiry stays inside the currently known FULL window.
 */
function assertLeaseAccountLifecycle(
    claims: ReturnType<MobileTokenService['verifyLeaseToken']>,
    authority: MobileAccountAuthority,
): void {
    if (!/^[a-f0-9]{64}$/.test(authority.accountAccessRevision)) return leaseStale();
    if (claims.protocolVersion === MOBILE_CURRENT_PROTOCOL_VERSION) {
        if (claims.accountAccessRevision !== authority.accountAccessRevision) return leaseStale();
        return;
    }

    if (claims.accountAccessRevision !== undefined
        && claims.accountAccessRevision !== authority.accountAccessRevision) {
        return leaseStale();
    }
    const latestUpdate = latestLegacyLifecycleUpdate(authority);
    if (claims.iat * 1_000 <= latestUpdate.getTime()) return leaseStale();
    const boundary = fullAccessBoundary(authority);
    if (boundary && claims.exp * 1_000 > boundary.getTime()) return leaseStale();
}

function validAuthorityDate(value: unknown): value is Date {
    return value instanceof Date && Number.isFinite(value.getTime());
}

function validAuthorityRank(
    value: unknown,
    expectedRankId: string,
): value is NonNullable<MobileAuthContext['user']['rank']> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const rank = value as Record<string, unknown>;
    return rank.id === expectedRankId
        && typeof rank.name === 'string' && rank.name.length > 0
        && Number.isSafeInteger(rank.level)
        && (rank.maxManageableLevel === null || Number.isSafeInteger(rank.maxManageableLevel))
        && typeof rank.canManagePersonnel === 'boolean'
        && Array.isArray(rank.permissions)
        && rank.permissions.every((permission) => typeof permission === 'string')
        && typeof rank.canApprove === 'boolean'
        && typeof rank.canAssignPermissions === 'boolean'
        && typeof rank.canCreateRanks === 'boolean'
        && validAuthorityDate(rank.updatedAt)
        && (Object.values(Department) as unknown[]).includes(rank.department);
}

function denyMalformedMobileAuthority(): never {
    throw new MobileApiError(
        403,
        'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
        'Mobile account access is restricted',
    );
}

/** Bind every authorization decision to the principal materialized under the account lock. */
function bindLiveMobilePrincipal(
    auth: MobileAuthContext,
    authority: MobileAccountAuthority,
): MobileAuthContext {
    const principal = authority.principal;
    const roleIsKnown = principal
        ? (Object.values(UserRole) as string[]).includes(principal.role)
        : false;
    const rankMatches = principal
        ? (principal.rankId === null
            ? principal.rank === null
            : typeof principal.rankId === 'string'
                && principal.rankId.length > 0
                && validAuthorityRank(principal.rank, principal.rankId))
        : false;
    if (authority.graphStatus !== 'SCOPED'
        || authority.accountAccess.mode !== 'FULL'
        || !principal
        || principal.id !== auth.user.id
        || principal.companyId !== auth.user.companyId
        || auth.device.userId !== auth.user.id
        || auth.device.companyId !== auth.user.companyId
        || principal.company?.id !== auth.user.companyId
        || typeof principal.email !== 'string' || principal.email.length === 0
        || typeof principal.passwordHash !== 'string' || principal.passwordHash.length === 0
        || typeof principal.name !== 'string' || principal.name.length === 0
        || typeof principal.status !== 'string' || principal.status.length === 0
        || (principal.invitedById !== null && typeof principal.invitedById !== 'string')
        || typeof principal.isActive !== 'boolean'
        || !Number.isSafeInteger(principal.securityVersion) || principal.securityVersion < 1
        || typeof principal.emailVerified !== 'boolean'
        || (principal.deletedAt !== null && !validAuthorityDate(principal.deletedAt))
        || (principal.mobileDeletionRequestedAt !== null
            && principal.mobileDeletionRequestedAt !== undefined
            && !validAuthorityDate(principal.mobileDeletionRequestedAt))
        || !validAuthorityDate(principal.createdAt)
        || !validAuthorityDate(principal.updatedAt)
        || !validAuthorityDate(authority.databaseNow)
        || !roleIsKnown
        || !rankMatches) {
        return denyMalformedMobileAuthority();
    }

    let authzFingerprint: string;
    try {
        authzFingerprint = buildUserAuthorizationVersion(principal as unknown as UserAuthorizationState);
    } catch {
        return denyMalformedMobileAuthority();
    }
    const role = principal.role as UserRole;
    const rank = principal.rank === null ? null : {
        id: principal.rank.id,
        name: principal.rank.name,
        level: principal.rank.level,
        maxManageableLevel: principal.rank.maxManageableLevel,
        canManagePersonnel: principal.rank.canManagePersonnel,
        permissions: [...principal.rank.permissions],
        canApprove: principal.rank.canApprove,
        canAssignPermissions: principal.rank.canAssignPermissions,
        canCreateRanks: principal.rank.canCreateRanks,
        updatedAt: principal.rank.updatedAt,
        department: principal.rank.department,
    };
    return {
        ...auth,
        claims: {
            ...auth.claims,
            companyId: principal.companyId,
            userId: principal.id,
            email: principal.email,
            role,
            deviceId: auth.device.id,
            deviceSessionId: auth.device.sessionId,
            authzVersion: authzFingerprint,
        },
        authzFingerprint,
        accountAccess: authority.accountAccess,
        device: {
            ...auth.device,
            userId: principal.id,
            companyId: principal.companyId,
        },
        user: {
            id: principal.id,
            companyId: principal.companyId,
            email: principal.email,
            name: principal.name,
            role,
            rank,
        },
    };
}

async function lockCurrentSyncDevice(
    tx: TenantPrismaClient,
    auth: MobileAuthContext,
    databaseNow: Date,
): Promise<{ id: string; publicKey: string }> {
    const device = await tx.mobileDevice.findFirst({
        where: {
            id: auth.device.id,
            companyId: auth.user.companyId,
            userId: auth.user.id,
            sessionId: auth.device.sessionId,
            isActive: true,
            revokedAt: null,
            refreshExpiresAt: { gt: databaseNow },
            authzFingerprint: auth.authzFingerprint,
        },
        select: { id: true, publicKey: true },
    });
    if (!device || typeof device.publicKey !== 'string' || device.publicKey.length === 0) {
        throw new MobileApiError(401, 'MOBILE_DEVICE_NOT_AUTHORIZED', 'Mobile device session is not authorized');
    }
    const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id"
        FROM "mobile_devices"
        WHERE "id" = ${auth.device.id}
          AND "companyId" = ${auth.user.companyId}
          AND "userId" = ${auth.user.id}
          AND "sessionId" = ${auth.device.sessionId}
          AND "isActive" = TRUE
          AND "revokedAt" IS NULL
          AND "refreshExpiresAt" > ${databaseNow}
          AND "authzFingerprint" = ${auth.authzFingerprint}
        FOR UPDATE
    `);
    if (!Array.isArray(locked) || locked.length !== 1 || locked[0]?.id !== device.id) {
        throw new MobileApiError(401, 'MOBILE_DEVICE_NOT_AUTHORIZED', 'Mobile device session is not authorized');
    }
    return { id: device.id, publicKey: device.publicKey };
}

async function lockCurrentSyncFacility(
    tx: TenantPrismaClient,
    auth: MobileAuthContext,
    facilityId: string,
): Promise<{ id: string; sector: Sector; slaEnabled: boolean }> {
    const facilities = await tx.$queryRaw<Array<{ id: string; sector: Sector; slaEnabled: boolean }>>(Prisma.sql`
        SELECT "id", "sector", "slaEnabled"
        FROM "facilities"
        WHERE "id" = ${facilityId}
          AND "companyId" = ${auth.user.companyId}
          AND "isActive" = TRUE
          AND "deletedAt" IS NULL
        FOR UPDATE
    `);
    const facility = Array.isArray(facilities) && facilities.length === 1 ? facilities[0] : null;
    if (!facility
        || facility.id !== facilityId
        || !(Object.values(Sector) as unknown[]).includes(facility.sector)
        || typeof facility.slaEnabled !== 'boolean') {
        throw new MobileApiError(403, 'MOBILE_BATCH_SCOPE_MISMATCH', 'Current mobile authorization scope is invalid');
    }
    if (auth.user.role !== UserRole.ADMIN && auth.user.role !== UserRole.SUPER_ADMIN) {
        const assignments = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT "id"
            FROM "facility_assignments"
            WHERE "companyId" = ${auth.user.companyId}
              AND "userId" = ${auth.user.id}
              AND "facilityId" = ${facilityId}
            FOR UPDATE
        `);
        if (!Array.isArray(assignments) || assignments.length !== 1 || typeof assignments[0]?.id !== 'string') {
            throw new MobileApiError(403, 'MOBILE_BATCH_SCOPE_MISMATCH', 'Current mobile authorization scope is invalid');
        }
    }
    return facility;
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
        const batchPayloadHash = computeCanonicalPayloadHash(
            batch as unknown as Parameters<typeof computeCanonicalPayloadHash>[0],
        );
        const idempotencyKeys = new Set(batch.operations.map(
            (operation: MobileOperationEnvelope) => operation.idempotencyKey,
        ));
        if (idempotencyKeys.size !== batch.operations.length) {
            throw new MobileApiError(409, 'IDEMPOTENCY_MISMATCH', 'Idempotency key is reused within this batch');
        }
        const orderedOperations = orderMobileOperationsForExecution(batch.operations);

        let accepted;
        try {
            accepted = await db.$transaction(async (transaction) => {
                const tx = transaction as unknown as TenantPrismaClient;
                // This must remain the first database authority action. In
                // particular, exact replay cannot bypass an account downgrade.
                const authority = await assertMobileDomainMutationAllowed(
                    tx as unknown as MobileAccountAuthorityTransactionDb,
                    { companyId: auth.user.companyId, principalId: auth.user.id },
                );
                const currentAuth = bindLiveMobilePrincipal(auth, authority);
                let lease;
                try {
                    lease = dependencies.tokenService.verifyLeaseToken(
                        batch.offlineLeaseToken,
                        Math.floor(authority.databaseNow.getTime() / 1_000),
                    );
                    assertLeaseScope(lease, batch, currentAuth);
                    assertLeaseAccountLifecycle(lease, authority);
                } catch (error) {
                    await writeSecurityAudit(tx, currentAuth, context, 'LEASE_INVALID_OR_STALE');
                    return {
                        error: error instanceof MobileApiError
                            ? error
                            : new MobileApiError(403, 'MOBILE_LEASE_INVALID', 'Offline authorization lease is invalid or expired'),
                    };
                }
                const mismatch = assertionMismatch(batch, currentAuth);
                if (mismatch) {
                    await writeSecurityAudit(tx, currentAuth, context, mismatch);
                    return { error: new MobileApiError(403, 'MOBILE_BATCH_SCOPE_MISMATCH', 'Mobile batch does not match current authorization') };
                }
                const device = await lockCurrentSyncDevice(tx, currentAuth, authority.databaseNow);
                const facility = await lockCurrentSyncFacility(tx, currentAuth, batch.facilityId);
                const features = featureRecord(authority.principal?.company?.features);
                if (features.mobileOfflineWritesDisabled === true) {
                    return { error: new MobileApiError(403, 'MOBILE_OFFLINE_DISABLED', 'Offline writes are disabled') };
                }

                const allowed = new Set(mobileAllowedOperationTypes(
                    currentAuth.user.role,
                    getFacilityCapabilities(currentAuth.user, facility),
                ));
                const correctionTargets = new Set<string>();
                for (const operation of batch.operations) {
                    assertSupportedMobileProtocol(operation.protocolVersion);
                    if (computeCanonicalPayloadHash(operation.payload) !== operation.payloadHash) {
                        await writeSecurityAudit(tx, currentAuth, context, 'PAYLOAD_HASH_MISMATCH');
                        return { error: new MobileApiError(409, 'IDEMPOTENCY_MISMATCH', 'Operation payload hash does not match the canonical payload') };
                    }
                    if (!INITIAL_OFFLINE_OPERATION_TYPES.has(operation.operationType)) {
                        return { error: new MobileApiError(403, 'MOBILE_OPERATION_ONLINE_ONLY', 'This operation requires an online workflow') };
                    }
                    if (!allowed.has(operation.operationType)) {
                        return { error: new MobileApiError(403, 'MOBILE_OPERATION_FORBIDDEN', 'Current role or facility capability forbids this operation') };
                    }
                    try {
                        verifyMobileOperationDeviceSignature(operation as unknown as Record<string, unknown>, device.publicKey);
                    } catch (error) {
                        await writeSecurityAudit(tx, currentAuth, context, 'DEVICE_SIGNATURE_INVALID');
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
                    if (operation.correctionForOperationId) {
                        if (!CORRECTABLE_MOBILE_OPERATION_TYPES.has(operation.operationType)
                            || correctionTargets.has(operation.correctionForOperationId)) {
                            return {
                                error: new MobileApiError(
                                    409,
                                    'MOBILE_CORRECTION_LINEAGE_INVALID',
                                    'Correction successor lineage is invalid',
                                ),
                            };
                        }
                        correctionTargets.add(operation.correctionForOperationId);
                        const original = await tx.mobileSyncOperation.findFirst({
                            where: {
                                opId: operation.correctionForOperationId,
                                facilityId: batch.facilityId,
                                userId: currentAuth.user.id,
                                deviceId: currentAuth.device.id,
                            },
                            select: {
                                id: true,
                                operationType: true,
                                entityType: true,
                                entityId: true,
                                status: true,
                                errorCode: true,
                            },
                        });
                        if (!original
                            || !['CONFLICT', 'REJECTED'].includes(original.status)
                            || original.errorCode === 'MOBILE_OPERATION_OMITTED'
                            || original.operationType !== operation.operationType
                            || original.entityType !== operation.entityType
                            || original.entityId !== operation.entityId) {
                            return {
                                error: new MobileApiError(
                                    409,
                                    'MOBILE_CORRECTION_LINEAGE_INVALID',
                                    'Correction successor does not match a correctable terminal operation',
                                ),
                            };
                        }
                        const lockedOriginal = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
                            SELECT "id"
                            FROM "mobile_sync_operations"
                            WHERE "id" = ${original.id}
                              AND "companyId" = ${currentAuth.user.companyId}
                              AND "facilityId" = ${batch.facilityId}
                              AND "userId" = ${currentAuth.user.id}
                              AND "deviceId" = ${currentAuth.device.id}
                            FOR UPDATE
                        `);
                        if (!Array.isArray(lockedOriginal)
                            || lockedOriginal.length !== 1
                            || lockedOriginal[0]?.id !== original.id) {
                            return {
                                error: new MobileApiError(
                                    409,
                                    'MOBILE_CORRECTION_LINEAGE_INVALID',
                                    'Correction successor lineage changed before acceptance',
                                ),
                            };
                        }
                        const correctionIntent = await tx.mobileSyncRecoveryReceipt.findFirst({
                            where: {
                                facilityId: batch.facilityId,
                                userId: currentAuth.user.id,
                                deviceId: currentAuth.device.id,
                                originalOperationId: original.id,
                                action: 'CORRECT',
                                outcome: 'CORRECTION_REQUIRED',
                            },
                            select: { id: true },
                        });
                        if (!correctionIntent) {
                            return {
                                error: new MobileApiError(
                                    409,
                                    'MOBILE_CORRECTION_INTENT_REQUIRED',
                                    'A current recovery correction intent is required',
                                ),
                            };
                        }
                        const omittedResolution = await tx.mobileSyncRecoveryReceipt.findFirst({
                            where: {
                                facilityId: batch.facilityId,
                                userId: currentAuth.user.id,
                                deviceId: currentAuth.device.id,
                                originalOperationId: original.id,
                                action: 'OMIT',
                                outcome: 'OMITTED',
                            },
                            select: { id: true },
                        });
                        if (omittedResolution) {
                            return {
                                error: new MobileApiError(
                                    409,
                                    'MOBILE_CORRECTION_LINEAGE_INVALID',
                                    'An omitted operation cannot accept a correction successor',
                                ),
                            };
                        }
                    }
                }

                const existingBatch = await tx.mobileSyncBatch.findFirst({
                    where: { id: batch.batchId, userId: currentAuth.user.id, deviceId: currentAuth.device.id },
                });
                if (existingBatch) {
                    if (existingBatch.payloadHash !== batchPayloadHash) {
                        return { error: new MobileApiError(409, 'IDEMPOTENCY_MISMATCH', 'Batch ID was already used with different content') };
                    }
                    const stored = await tx.mobileSyncOperation.findMany({ where: { batchId: batch.batchId }, orderBy: { batchOrder: 'asc' } });
                    return {
                        batch: existingBatch,
                        operations: stored,
                        replayed: true,
                        databaseNow: authority.databaseNow,
                        companyId: currentAuth.user.companyId,
                    };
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
                        companyId: currentAuth.user.companyId,
                        userId: currentAuth.user.id,
                        deviceId: currentAuth.device.id,
                        deviceSessionId: currentAuth.device.sessionId,
                        facilityId: batch.facilityId,
                        protocolVersion: batch.protocolVersion,
                        schemaVersion: batch.schemaVersion,
                        authzFingerprint: currentAuth.authzFingerprint,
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
                    createdOperations.push(await insertMobileSyncOperation(tx, {
                        companyId: currentAuth.user.companyId,
                        facilityId: batch.facilityId,
                        userId: currentAuth.user.id,
                        deviceId: currentAuth.device.id,
                        batchId: batch.batchId,
                    }, operation, batchOrder));
                }
                await tx.activityLog.create({
                    data: {
                        userId: currentAuth.user.id,
                        userNameSnapshot: currentAuth.user.name,
                        action: LogAction.CREATE,
                        entityType: 'MobileSyncBatch',
                        entityId: batch.batchId,
                        description: 'MOBILE_SYNC_BATCH_ACCEPTED',
                        eventCode: 'MOBILE_SYNC_BATCH_ACCEPTED',
                        category: 'MOBILE_SYNC',
                        companyId: currentAuth.user.companyId,
                        facilityId: batch.facilityId,
                        requestId: context.requestId,
                        ipAddress: context.ipAddress,
                        outcome: 'ACCEPTED',
                        metadata: { operationCount: batch.operations.length, protocolVersion: batch.protocolVersion },
                    },
                });
                return {
                    batch: createdBatch,
                    operations: createdOperations,
                    replayed: false,
                    databaseNow: authority.databaseNow,
                    companyId: currentAuth.user.companyId,
                };
            });
        } catch (error) {
            if (isP2002(error)) throw new MobileApiError(409, 'IDEMPOTENCY_MISMATCH', 'Batch or operation identity was already used');
            throw error;
        }
        if (accepted.error) throw accepted.error;
        if (dependencies.wakeBatch) {
            void dependencies.wakeBatch(accepted.companyId, batch.batchId).catch(() => undefined);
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
                receipt(byOpId.get(operation.opId), accepted.databaseNow, responseProtocolVersion)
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
            let mayWake = false;
            try {
                const authority = await readMobileAccountAuthority(db, {
                    companyId: auth.user.companyId,
                    principalId: auth.user.id,
                });
                if (authority.accountAccess.mode === 'FULL') {
                    const currentAuth = bindLiveMobilePrincipal(auth, authority);
                    mayWake = auth.authzFingerprint === currentAuth.authzFingerprint
                        && batch.authzFingerprint === currentAuth.authzFingerprint;
                }
            } catch {
                // Poll remains a harmless receipt read. Authority uncertainty
                // disables the side effect and the worker independently
                // rechecks authority before processing any durable operation.
                mayWake = false;
            }
            if (mayWake) {
                void dependencies.wakeBatch(auth.user.companyId, batchId).catch(() => undefined);
            }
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
                        status: myWorkStatusFilter(auth),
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
                    status: myWorkStatusFilter(auth),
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
