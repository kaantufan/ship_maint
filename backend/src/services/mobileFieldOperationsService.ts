import { Department, LogAction, Prisma, Sector, UserRole } from '@prisma/client';
import type {
    MobileAssetSearchQuery,
    MobileContextualQrRequest,
    MobileDeepLinkAuthorizationRequest,
    MobileFieldListQuery,
    MobileFieldRequestCreate,
    MobileInboxQuery,
    MobileRealtimeSubscription,
    MobileSyncRecoveryCommand,
    MobileWorkOrderCommand,
    CanonicalJsonValue,
} from '@neryth/shared/mobile';
import {
    MobileSyncRecoveryCommandResponseSchema,
    MobileWorkOrderCommandResponseSchema,
} from '@neryth/shared/mobile';

import { getTenantPrisma, type TenantPrismaClient } from '../config/tenantPrisma';
import {
    BusinessRuleError,
    generateWorkOrderNumber,
    OptimisticLockError,
} from './workOrderService';
import { MobileApiError, type MobileAuthContext } from './mobileAuthService';
import {
    buildUserAuthorizationVersion,
    type UserAuthorizationState,
} from '../utils/userAuthorizationVersion';
import {
    assertMobileAssetReadRole,
    assertMobileMutationRole,
    assertMobileWorkReviewRole,
    assertMobileWorkReadRole,
    MOBILE_FIELD_CAPABILITIES,
    mobileExecutesAnyWorkOrder,
    mobileRequestScope,
    mobileWorkOrderScope,
    requireMobileCapability,
    resolveMobileFieldFacility,
    type MobileAuthorizedFacility,
} from './mobileFieldAccessService';
import { mobileAllowedOperationTypes } from './mobileAuthorizationService';
import { getFacilityCapabilities } from './capabilityService';
import { assertCurrentMobileProtocol, computeCanonicalPayloadHash } from './mobileSyncProtocol';
import {
    assertMobileDomainMutationAllowed,
    readMobileAccountAuthority,
    type MobileAccountAuthority,
    type MobileAccountAuthorityTransactionDb,
} from './mobileAccountAuthorityService';
import { notifyMobileRecordChanged, type MobileRecordChange } from './mobileDeliveryNotifier';
import { notifyMobileMaintenanceReviewed, reviewMaintenanceRecordInTransaction } from './maintenanceService';

const TENANT_ADMIN_ROLES = new Set<UserRole>([UserRole.SUPER_ADMIN, UserRole.ADMIN]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type DomainDependencies = {
    tenantDb: (companyId: string) => TenantPrismaClient;
    now?: () => Date;
    resolveFacility?: typeof resolveMobileFieldFacility;
    reviewMaintenanceRecord?: typeof reviewMaintenanceRecordInTransaction;
};

function asIso(value: unknown): string | null {
    if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
    if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
    return null;
}

type MobileRequestRow = {
    id: string;
    facilityId?: string | null;
    createdById?: string | null;
    title: string;
    description: string | null;
    priority: string;
    partId: string | null;
    partNameSnapshot: string | null;
    status: string;
    version: number;
    createdAt: Date | null;
    updatedAt: Date | null;
    part?: { name: string } | null;
};

type MobileWorkOrderRow = {
    id: string;
    workOrderNumber: string | null;
    title: string;
    description: string | null;
    type: string;
    priority: string;
    status: string;
    version: number;
    dueDate: Date | null;
    updatedAt: Date | null;
    waitReasonCode: string | null;
    waitReasonNote: string | null;
    waitingSince: Date | null;
    assignedToId: string | null;
    assignedToNameSnapshot: string | null;
    laborCost: number | null;
    partsSubtotal: number | null;
    otherCost: number | null;
    totalCost: number | null;
    facility: { id: string; name: string } | null;
    part: {
        id: string;
        name: string;
        partNumber: string | null;
        runningHoursEnabled: boolean;
        currentRunningHours: number;
        version: number;
    } | null;
    checklist: Array<{ id: string; description: string; isCompleted: boolean; sortOrder: number }>;
    comments?: Array<{ id: string; content: string; userNameSnapshot: string | null; createdAt: Date | null }>;
    maintenanceRecord: { id: string; status: string; reviewComment: string | null } | null;
};

function publicRequest(row: MobileRequestRow) {
    return {
        id: row.id,
        title: row.title,
        description: row.description ?? null,
        priority: row.priority,
        status: row.status,
        assetId: row.partId ?? null,
        assetName: row.part?.name ?? row.partNameSnapshot ?? null,
        version: row.version ?? 1,
        createdAt: asIso(row.createdAt),
        updatedAt: asIso(row.updatedAt),
    };
}

function requestMatches(row: MobileRequestRow, input: MobileFieldRequestCreate, principalId: string): boolean {
    return row.facilityId === input.facilityId
        && row.createdById === principalId
        && row.title === input.title
        && row.description === input.description
        && row.priority === input.priority
        && row.partId === input.assetId;
}

function canSeeCosts(role: UserRole): boolean {
    return role === UserRole.SUPER_ADMIN || role === UserRole.ADMIN || role === UserRole.MANAGER;
}

function publicWorkOrder(row: MobileWorkOrderRow, role: UserRole) {
    const projected: Record<string, unknown> = {
        id: row.id,
        workOrderNumber: row.workOrderNumber,
        title: row.title,
        description: row.description ?? null,
        type: row.type,
        priority: row.priority,
        status: row.status,
        version: row.version,
        dueDate: asIso(row.dueDate),
        updatedAt: asIso(row.updatedAt),
        waitReasonCode: row.waitReasonCode ?? null,
        waitReasonNote: row.waitReasonNote ?? null,
        waitingSince: asIso(row.waitingSince),
        facility: row.facility ? { id: row.facility.id, name: row.facility.name } : null,
        asset: row.part ? {
            id: row.part.id,
            name: row.part.name,
            partNumber: row.part.partNumber ?? null,
            metered: row.part.runningHoursEnabled === true,
            meterReading: row.part.runningHoursEnabled === true ? row.part.currentRunningHours : null,
            expectedVersion: row.part.runningHoursEnabled === true ? row.part.version : null,
        } : null,
        checklistItems: row.checklist.map((item: {
            id: string;
            description: string;
            isCompleted: boolean;
            sortOrder: number;
        }) => ({
            id: item.id,
            description: item.description,
            isCompleted: item.isCompleted,
            sortOrder: item.sortOrder,
        })),
        comments: (row.comments ?? []).slice(0, 50).map((comment) => ({
            id: comment.id,
            // A web photo-only comment has no text; installed apps require non-empty content.
            content: comment.content.trim() ? comment.content : 'Photo attached',
            authorName: comment.userNameSnapshot ?? null,
            createdAt: asIso(comment.createdAt),
        })),
        approval: row.maintenanceRecord ? {
            recordId: row.maintenanceRecord.id,
            status: row.maintenanceRecord.status,
            reviewComment: row.maintenanceRecord.reviewComment ?? null,
        } : null,
    };
    if (role !== UserRole.REQUESTER) {
        projected.assignee = row.assignedToId
            ? { id: row.assignedToId, name: row.assignedToNameSnapshot ?? null }
            : null;
    }
    if (canSeeCosts(role)) {
        projected.costs = {
            labor: row.laborCost ?? 0,
            parts: row.partsSubtotal ?? 0,
            other: row.otherCost ?? 0,
            total: row.totalCost ?? 0,
        };
    }
    return projected;
}

function mapDomainError(error: unknown): never {
    if (error instanceof MobileApiError) throw error;
    if (error instanceof OptimisticLockError) {
        throw new MobileApiError(409, 'MOBILE_VERSION_CONFLICT', error.message);
    }
    if (error instanceof BusinessRuleError) {
        const notFound = error.message.toLowerCase().includes('not found');
        const forbidden = error.message.toLowerCase().includes('approval rights');
        throw new MobileApiError(
            notFound ? 404 : forbidden ? 403 : 409,
            notFound ? 'MOBILE_RECORD_NOT_FOUND' : forbidden ? 'MOBILE_APPROVAL_FORBIDDEN' : 'MOBILE_COMMAND_REJECTED',
            error.message,
        );
    }
    throw error;
}

const CORRECTABLE_OPERATION_TYPES = new Set([
    'WORK_ORDER_START',
    'WORK_ORDER_PAUSE',
    'WORK_ORDER_COMPLETION_SUBMIT',
    'CHECKLIST_ITEM_CAS',
    'MEASUREMENT_APPEND',
    'INVENTORY_CONSUMPTION_APPEND',
]);

function recoveryActions(status: string, operationType: string, errorCode: string | null): string[] {
    if (errorCode === 'MOBILE_OPERATION_OMITTED') return [];
    if (status === 'RETRYABLE') return ['RETRY', 'DEFER'];
    if (status === 'CONFLICT' || status === 'REJECTED') {
        return CORRECTABLE_OPERATION_TYPES.has(operationType) ? ['CORRECT', 'OMIT'] : ['OMIT'];
    }
    if (status === 'QUARANTINED') return ['OMIT'];
    return [];
}

function recoveryRequestHash(command: MobileSyncRecoveryCommand): string {
    return computeCanonicalPayloadHash(command as unknown as CanonicalJsonValue);
}

type MobileReviewCommand = Extract<MobileWorkOrderCommand, { command: 'APPROVE' | 'REQUEST_CORRECTION' }>;

function reviewRequestHash(workOrderId: string, command: MobileReviewCommand): string {
    return computeCanonicalPayloadHash({ workOrderId, ...command } as unknown as CanonicalJsonValue);
}

function advisoryLockPart(hex: string): number {
    const unsigned = Number.parseInt(hex, 16);
    return unsigned > 0x7fff_ffff ? unsigned - 0x1_0000_0000 : unsigned;
}

async function lockReviewIdempotencyKey(
    tx: TenantPrismaClient,
    scope: { companyId: string; userId: string; deviceId: string; idempotencyKey: string },
): Promise<void> {
    const lockHash = computeCanonicalPayloadHash(scope as unknown as CanonicalJsonValue);
    const first = advisoryLockPart(lockHash.slice(0, 8));
    const second = advisoryLockPart(lockHash.slice(8, 16));
    await tx.$queryRaw(Prisma.sql`SELECT pg_advisory_xact_lock(${first}::integer, ${second}::integer)::text AS "locked"`);
}

function isTransactionConflict(error: unknown): boolean {
    if (!error || typeof error !== 'object' || !('code' in error)) return false;
    if (error.code === 'P2034') return true;
    if (error.code !== 'P2010' || !('meta' in error)) return false;
    const meta = error.meta;
    // Raw SQL row locks expose PostgreSQL serialization failures through P2010.
    return Boolean(meta && typeof meta === 'object' && 'code' in meta && meta.code === '40001');
}

function p2002(error: unknown): boolean {
    return Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'P2002');
}

async function serializableRecovery<T>(
    db: TenantPrismaClient,
    work: (tx: TenantPrismaClient) => Promise<T>,
): Promise<T> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
            return await db.$transaction((tx) => work(tx as unknown as TenantPrismaClient), { isolationLevel: 'Serializable' });
        } catch (error) {
            if (!isTransactionConflict(error) && !p2002(error)) throw error;
            if (attempt === 2) {
                throw new MobileApiError(409, 'MOBILE_RECOVERY_CONCURRENT_UPDATE', 'Recovery command raced with another operation update');
            }
        }
    }
    throw new Error('Unreachable recovery transaction state');
}

async function serializableWorkReview<T>(
    db: TenantPrismaClient,
    work: (tx: TenantPrismaClient) => Promise<T>,
): Promise<T> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
            return await db.$transaction((tx) => work(tx as unknown as TenantPrismaClient), { isolationLevel: 'Serializable' });
        } catch (error) {
            if (!isTransactionConflict(error) && !p2002(error)) throw error;
            if (attempt === 2) {
                throw new MobileApiError(409, 'MOBILE_WORK_REVIEW_CONCURRENT_UPDATE', 'Work-order review raced with another update');
            }
        }
    }
    throw new Error('Unreachable work-review transaction state');
}

function assertWorkProjectionSize(row: { checklist?: unknown[] | null }): void {
    if ((row.checklist?.length ?? 0) > 500) {
        throw new MobileApiError(
            409,
            'MOBILE_WORK_PROJECTION_TOO_LARGE',
            'Assigned work has more checklist items than the mobile projection can safely carry',
        );
    }
}

function denyMalformedMobileAuthority(): never {
    throw new MobileApiError(
        403,
        'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
        'Mobile account access is restricted',
    );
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

/**
 * Replace request-time authorization fields with the principal read from the
 * central account authority. Device identifiers remain those proven by the
 * access token and are revalidated separately before facility or entity access.
 */
function bindMobilePrincipal(
    auth: MobileAuthContext,
    authority: MobileAccountAuthority,
    access: 'FULL_ONLY' | 'READ_ONLY_ALLOWED',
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
    const accountModeAllowed = authority.accountAccess.mode === 'FULL'
        || (access === 'READ_ONLY_ALLOWED'
            && auth.contractVersion === 2
            && authority.accountAccess.mode === 'READ_ONLY');
    if (authority.graphStatus !== 'SCOPED'
        || !accountModeAllowed
        || !principal
        || principal.id !== auth.user.id
        || principal.companyId !== auth.user.companyId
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
    const currentRole = principal.role as UserRole;
    const currentRank = principal.rank === null ? null : {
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
            role: currentRole,
            deviceId: auth.device.id,
            deviceSessionId: auth.device.sessionId,
            authzVersion: authzFingerprint,
        },
        authzFingerprint,
        accountAccess: authority.accountAccess,
        accountAccessRevision: authority.accountAccessRevision,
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
            role: currentRole,
            rank: currentRank,
        },
    };
}

function bindLockedMobilePrincipal(
    auth: MobileAuthContext,
    authority: MobileAccountAuthority,
): MobileAuthContext {
    return bindMobilePrincipal(auth, authority, 'FULL_ONLY');
}

async function assertCurrentFieldDevice(
    tx: TenantPrismaClient,
    auth: MobileAuthContext,
    databaseNow: Date,
): Promise<void> {
    const device = await tx.mobileDevice.findFirst({
        where: {
            id: auth.device.id,
            companyId: auth.user.companyId,
            userId: auth.user.id,
            sessionId: auth.device.sessionId,
            isActive: true,
            revokedAt: null,
            refreshExpiresAt: { gt: databaseNow },
        },
        select: { id: true },
    });
    if (!device) {
        throw new MobileApiError(
            401,
            'MOBILE_DEVICE_NOT_AUTHORIZED',
            'Mobile device session is not authorized',
        );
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
        FOR UPDATE
    `);
    if (!Array.isArray(locked) || locked.length !== 1 || locked[0]?.id !== device.id) {
        throw new MobileApiError(
            401,
            'MOBILE_DEVICE_NOT_AUTHORIZED',
            'Mobile device session is not authorized',
        );
    }
}

async function lockCurrentFieldFacility(
    tx: TenantPrismaClient,
    auth: MobileAuthContext,
    facility: MobileAuthorizedFacility,
): Promise<MobileAuthorizedFacility> {
    const facilities = await tx.$queryRaw<Array<{ id: string; sector: Sector; slaEnabled: boolean }>>(Prisma.sql`
        SELECT "id", "sector", "slaEnabled"
        FROM "facilities"
        WHERE "id" = ${facility.id}
          AND "companyId" = ${auth.user.companyId}
          AND "isActive" = TRUE
          AND "deletedAt" IS NULL
        FOR UPDATE
    `);
    const locked = Array.isArray(facilities) && facilities.length === 1 ? facilities[0] : null;
    if (!locked
        || locked.id !== facility.id
        || !(Object.values(Sector) as unknown[]).includes(locked.sector)
        || typeof locked.slaEnabled !== 'boolean') {
        throw new MobileApiError(404, 'MOBILE_FACILITY_NOT_FOUND', 'Facility not found');
    }
    if (!TENANT_ADMIN_ROLES.has(auth.user.role)) {
        const assignments = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT "id"
            FROM "facility_assignments"
            WHERE "companyId" = ${auth.user.companyId}
              AND "userId" = ${auth.user.id}
              AND "facilityId" = ${facility.id}
            FOR UPDATE
        `);
        if (!Array.isArray(assignments)
            || assignments.length !== 1
            || typeof assignments[0]?.id !== 'string') {
            throw new MobileApiError(404, 'MOBILE_FACILITY_NOT_FOUND', 'Facility not found');
        }
    }
    return {
        ...facility,
        sector: locked.sector,
        slaEnabled: locked.slaEnabled,
        capabilities: getFacilityCapabilities(auth.user, locked),
    };
}

export function createMobileFieldOperationsService(dependencies: DomainDependencies) {
    const now = dependencies.now ?? (() => new Date());
    const resolveFacility = dependencies.resolveFacility ?? resolveMobileFieldFacility;
    const reviewMaintenanceRecord = dependencies.reviewMaintenanceRecord ?? reviewMaintenanceRecordInTransaction;

    async function createRequest(auth: MobileAuthContext, input: MobileFieldRequestCreate) {
        assertCurrentMobileProtocol(input.protocolVersion);
        const db = dependencies.tenantDb(auth.user.companyId);
        // Set only when this call inserted the row: an idempotent replay or P2002 race notifies nobody.
        const committedNotices: MobileRecordChange[] = [];
        try {
            const request = await db.$transaction(async (transaction) => {
                committedNotices.length = 0;
                const tx = transaction as unknown as TenantPrismaClient;
                const authority = await assertMobileDomainMutationAllowed(
                    tx as unknown as MobileAccountAuthorityTransactionDb,
                    { companyId: auth.user.companyId, principalId: auth.user.id },
                );
                const currentAuth = bindLockedMobilePrincipal(auth, authority);
                await assertCurrentFieldDevice(tx, currentAuth, authority.databaseNow);
                assertMobileMutationRole(currentAuth);
                const facility = await resolveFacility(tx, currentAuth, input.facilityId);
                if (currentAuth.user.role !== UserRole.REQUESTER) {
                    requireMobileCapability(facility, MOBILE_FIELD_CAPABILITIES.WORK_WRITE);
                }
                let asset: { id: string; name: string } | null = null;
                if (input.assetId) {
                    asset = await tx.part.findFirst({
                        where: { id: input.assetId, deletedAt: null, system: { facilityId: facility.id, deletedAt: null } },
                        select: { id: true, name: true },
                    });
                    if (!asset) throw new MobileApiError(404, 'MOBILE_ASSET_NOT_FOUND', 'Asset not found');
                }

                const existing = await tx.workOrder.findFirst({
                    where: { id: input.requestId },
                    select: {
                        id: true, facilityId: true, createdById: true, title: true, description: true,
                        priority: true, partId: true, status: true, version: true, createdAt: true, updatedAt: true,
                        partNameSnapshot: true,
                    },
                });
                if (existing) {
                    if (!requestMatches(existing, input, currentAuth.user.id)) {
                        throw new MobileApiError(409, 'IDEMPOTENCY_MISMATCH', 'Request ID was already used for a different request');
                    }
                    return publicRequest(existing);
                }

                const created = await tx.workOrder.create({
                    data: {
                        id: input.requestId,
                        workOrderNumber: await generateWorkOrderNumber(tx, currentAuth.user.companyId),
                        type: 'CORRECTIVE',
                        priority: input.priority,
                        status: 'DRAFT',
                        title: input.title,
                        description: input.description,
                        facilityId: input.facilityId,
                        partId: asset?.id ?? null,
                        createdById: currentAuth.user.id,
                        companyId: currentAuth.user.companyId,
                        facilityNameSnapshot: facility.name,
                        partNameSnapshot: asset?.name ?? null,
                        createdByNameSnapshot: currentAuth.user.name,
                    },
                    select: {
                        id: true, facilityId: true, createdById: true, title: true, description: true,
                        priority: true, partId: true, status: true, version: true, createdAt: true, updatedAt: true,
                        partNameSnapshot: true,
                    },
                });
                committedNotices.push({
                    companyId: currentAuth.user.companyId,
                    facilityId: created.facilityId,
                    workOrderId: created.id,
                    userIds: [],
                    includeFacilityReviewers: true,
                    actorId: currentAuth.user.id,
                });
                return publicRequest(created);
            });
            for (const notice of committedNotices) notifyMobileRecordChanged(notice);
            return request;
        } catch (error) {
            if ((error as { code?: string })?.code === 'P2002') {
                return db.$transaction(async (transaction) => {
                    const tx = transaction as unknown as TenantPrismaClient;
                    const authority = await assertMobileDomainMutationAllowed(
                        tx as unknown as MobileAccountAuthorityTransactionDb,
                        { companyId: auth.user.companyId, principalId: auth.user.id },
                    );
                    const currentAuth = bindLockedMobilePrincipal(auth, authority);
                    await assertCurrentFieldDevice(tx, currentAuth, authority.databaseNow);
                    assertMobileMutationRole(currentAuth);
                    const facility = await resolveFacility(tx, currentAuth, input.facilityId);
                    if (currentAuth.user.role !== UserRole.REQUESTER) {
                        requireMobileCapability(facility, MOBILE_FIELD_CAPABILITIES.WORK_WRITE);
                    }
                    if (input.assetId) {
                        const asset = await tx.part.findFirst({
                            where: { id: input.assetId, deletedAt: null, system: { facilityId: facility.id, deletedAt: null } },
                            select: { id: true },
                        });
                        if (!asset) throw new MobileApiError(404, 'MOBILE_ASSET_NOT_FOUND', 'Asset not found');
                    }
                    const raced = await tx.workOrder.findFirst({
                        where: { id: input.requestId },
                        select: {
                            id: true, facilityId: true, createdById: true, title: true, description: true,
                            priority: true, partId: true, status: true, version: true, createdAt: true, updatedAt: true,
                            partNameSnapshot: true,
                        },
                    });
                    if (raced && requestMatches(raced, input, currentAuth.user.id)) return publicRequest(raced);
                    throw new MobileApiError(409, 'MOBILE_REQUEST_ID_CONFLICT', 'Request could not be created with this request ID');
                });
            }
            return mapDomainError(error);
        }
    }

    async function listRequests(auth: MobileAuthContext, query: MobileFieldListQuery) {
        const db = dependencies.tenantDb(auth.user.companyId);
        await resolveFacility(db, auth, query.facilityId);
        const rows = await db.workOrder.findMany({
            where: mobileRequestScope(auth, query.facilityId),
            select: {
                id: true, title: true, description: true, priority: true, status: true,
                partId: true, partNameSnapshot: true, version: true, createdAt: true, updatedAt: true,
            },
            orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
            take: query.limit,
        });
        return { requests: rows.map(publicRequest) };
    }

    async function getRequest(auth: MobileAuthContext, facilityId: string, requestId: string) {
        const db = dependencies.tenantDb(auth.user.companyId);
        await resolveFacility(db, auth, facilityId);
        const row = await db.workOrder.findFirst({
            where: mobileRequestScope(auth, facilityId, requestId),
            select: {
                id: true, title: true, description: true, priority: true, status: true,
                partId: true, partNameSnapshot: true, version: true, createdAt: true, updatedAt: true,
            },
        });
        if (!row) throw new MobileApiError(404, 'MOBILE_REQUEST_NOT_FOUND', 'Request not found');
        return publicRequest(row);
    }

    async function searchAssets(auth: MobileAuthContext, query: MobileAssetSearchQuery) {
        assertMobileAssetReadRole(auth);
        const db = dependencies.tenantDb(auth.user.companyId);
        const facility = await resolveFacility(db, auth, query.facilityId);
        requireMobileCapability(facility, MOBILE_FIELD_CAPABILITIES.ASSET_READ);
        const rows = await db.part.findMany({
            where: {
                deletedAt: null,
                system: { facilityId: query.facilityId, deletedAt: null },
                ...(query.query ? {
                    OR: [
                        { name: { contains: query.query, mode: 'insensitive' } },
                        { partNumber: { contains: query.query, mode: 'insensitive' } },
                    ],
                } : {}),
            },
            select: {
                id: true, name: true, partNumber: true, criticality: true,
                runningHoursEnabled: true, currentRunningHours: true, version: true,
                updatedAt: true, system: { select: { id: true, name: true } },
            },
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            take: query.limit,
        });
        return { assets: rows.map((row) => ({ ...row, updatedAt: asIso(row.updatedAt) })) };
    }

    async function getAsset(auth: MobileAuthContext, facilityId: string, assetId: string) {
        assertMobileAssetReadRole(auth);
        const db = dependencies.tenantDb(auth.user.companyId);
        const facility = await resolveFacility(db, auth, facilityId);
        requireMobileCapability(facility, MOBILE_FIELD_CAPABILITIES.ASSET_READ);
        const row = await db.part.findFirst({
            where: { id: assetId, deletedAt: null, system: { facilityId, deletedAt: null } },
            select: {
                id: true, name: true, partNumber: true, description: true, criticality: true,
                runningHoursEnabled: true, currentRunningHours: true, version: true,
                lastMaintenanceDate: true, nextMaintenanceDate: true, updatedAt: true,
                system: { select: { id: true, name: true } },
            },
        });
        if (!row) throw new MobileApiError(404, 'MOBILE_ASSET_NOT_FOUND', 'Asset not found');
        return {
            ...row,
            lastMaintenanceDate: asIso(row.lastMaintenanceDate),
            nextMaintenanceDate: asIso(row.nextMaintenanceDate),
            updatedAt: asIso(row.updatedAt),
        };
    }

    async function authorizeQr(auth: MobileAuthContext, input: MobileContextualQrRequest) {
        assertMobileAssetReadRole(auth);
        const db = dependencies.tenantDb(auth.user.companyId);
        await resolveFacility(db, auth, input.facilityId);
        let parsed: URL;
        try {
            parsed = new URL(input.qrValue, 'https://mobile.invalid');
        } catch {
            throw new MobileApiError(400, 'MOBILE_QR_INVALID', 'QR value is invalid');
        }
        if (parsed.search || parsed.hash) throw new MobileApiError(400, 'MOBILE_QR_INVALID', 'QR value is invalid');
        const match = parsed.pathname.match(/^\/scan\/(facility|system|part)\/([0-9a-f-]+)$/i);
        if (!match || !UUID_PATTERN.test(match[2])) throw new MobileApiError(400, 'MOBILE_QR_INVALID', 'QR value is invalid');
        const [, entityType, entityId] = match;
        let record: { id: string; name: string } | null;
        if (entityType === 'facility') {
            record = entityId === input.facilityId
                ? await db.facility.findFirst({ where: { id: entityId, isActive: true, deletedAt: null }, select: { id: true, name: true } })
                : null;
        } else if (entityType === 'system') {
            record = await db.system.findFirst({ where: { id: entityId, facilityId: input.facilityId, deletedAt: null }, select: { id: true, name: true } });
        } else {
            record = await db.part.findFirst({ where: { id: entityId, deletedAt: null, system: { facilityId: input.facilityId, deletedAt: null } }, select: { id: true, name: true } });
        }
        if (!record) throw new MobileApiError(404, 'MOBILE_QR_RECORD_NOT_FOUND', 'QR record not found');
        const target = entityType === 'part' ? 'ASSET' : entityType.toUpperCase();
        return { target, recordId: record.id, displayName: record.name, authorized: true };
    }

    async function loadWorkOrderFrom(
        db: TenantPrismaClient,
        auth: MobileAuthContext,
        facilityId: string,
        workOrderId: string,
        authorizedFacility?: MobileAuthorizedFacility,
    ) {
        assertMobileWorkReadRole(auth);
        const facility = authorizedFacility ?? await resolveFacility(db, auth, facilityId);
        if (!authorizedFacility) requireMobileCapability(facility, MOBILE_FIELD_CAPABILITIES.WORK_READ);
        const row = await db.workOrder.findFirst({
            where: mobileWorkOrderScope(auth, facilityId, workOrderId),
            include: {
                facility: { select: { id: true, name: true } },
                part: { select: { id: true, name: true, partNumber: true, runningHoursEnabled: true, currentRunningHours: true, version: true } },
                checklist: { select: { id: true, description: true, isCompleted: true, sortOrder: true }, orderBy: { sortOrder: 'asc' }, take: 501 },
                comments: { select: { id: true, content: true, userNameSnapshot: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 50 },
                maintenanceRecord: { select: { id: true, status: true, reviewComment: true } },
            },
        });
        if (!row) throw new MobileApiError(404, 'MOBILE_WORK_ORDER_NOT_FOUND', 'Work order not found');
        return { db, facility, row };
    }

    async function loadWorkOrder(auth: MobileAuthContext, facilityId: string, workOrderId: string) {
        return loadWorkOrderFrom(dependencies.tenantDb(auth.user.companyId), auth, facilityId, workOrderId);
    }

    async function getWorkOrder(auth: MobileAuthContext, facilityId: string, workOrderId: string) {
        const loaded = await loadWorkOrder(auth, facilityId, workOrderId);
        assertWorkProjectionSize(loaded.row);
        const timer = await loaded.db.timeEntry.findFirst({
            where: { workOrderId, userId: auth.user.id, endTime: null },
            select: { id: true, startTime: true },
            orderBy: { startTime: 'desc' },
        });
        const inventoryItems = loaded.facility.capabilities[MOBILE_FIELD_CAPABILITIES.INVENTORY_READ]
            ? await loaded.db.inventoryItem.findMany({
                where: { facilityId, deletedAt: null },
                select: { id: true, name: true, partNumber: true, unit: true, currentStock: true, version: true },
                orderBy: { name: 'asc' },
                take: 200,
            })
            : [];
        return {
            workOrder: publicWorkOrder(loaded.row, auth.user.role),
            timer: timer ? { id: timer.id, startedAt: asIso(timer.startTime) } : null,
            inventoryItems: inventoryItems.map((item) => ({ ...item, currentStock: String(item.currentStock) })),
        };
    }

    async function reviewWorkOrder(
        auth: MobileAuthContext,
        workOrderId: string,
        command: MobileReviewCommand,
    ) {
        const db = dependencies.tenantDb(auth.user.companyId);
        const requestHash = reviewRequestHash(workOrderId, command);
        let reviewedRecord: Parameters<typeof notifyMobileMaintenanceReviewed>[0] | null = null;
        try {
            const reviewResponse = await serializableWorkReview(db, async (tx) => {
                reviewedRecord = null; // a retried attempt must not inherit a rolled-back review
                const authority = await assertMobileDomainMutationAllowed(
                    tx as unknown as MobileAccountAuthorityTransactionDb,
                    { companyId: auth.user.companyId, principalId: auth.user.id },
                );
                const currentAuth = bindLockedMobilePrincipal(auth, authority);
                await assertCurrentFieldDevice(tx, currentAuth, authority.databaseNow);
                assertMobileWorkReviewRole(currentAuth);
                const resolvedFacility = await resolveFacility(tx, currentAuth, command.facilityId);
                // The web review's order: user, then facility and assignment. The account lock above
                // holds the user row only when the company has a subscription, so lock it here too.
                await tx.$queryRaw(Prisma.sql`
                    SELECT "id" FROM "users"
                    WHERE "id" = ${currentAuth.user.id} AND "companyId" = ${currentAuth.user.companyId}
                    FOR UPDATE
                `);
                const facility = await lockCurrentFieldFacility(tx, currentAuth, resolvedFacility);
                requireMobileCapability(facility, MOBILE_FIELD_CAPABILITIES.WORK_WRITE);

                await lockReviewIdempotencyKey(tx, {
                    companyId: currentAuth.user.companyId,
                    userId: currentAuth.user.id,
                    deviceId: currentAuth.device.id,
                    idempotencyKey: command.idempotencyKey,
                });
                const receipt = await tx.mobileWorkOrderReviewReceipt.findFirst({
                    where: {
                        userId: currentAuth.user.id,
                        deviceId: currentAuth.device.id,
                        idempotencyKey: command.idempotencyKey,
                    },
                    select: {
                        requestHash: true,
                        responseHash: true,
                        response: true,
                        facilityId: true,
                        workOrderId: true,
                        maintenanceRecordId: true,
                        command: true,
                        reviewStatus: true,
                        expectedVersion: true,
                        reviewedAt: true,
                    },
                });
                if (receipt) {
                    if (receipt.requestHash !== requestHash) {
                        throw new MobileApiError(409, 'IDEMPOTENCY_MISMATCH', 'Review idempotency key was already used with different content');
                    }
                    const replay = MobileWorkOrderCommandResponseSchema.safeParse(receipt.response);
                    const expectedReviewStatus = command.command === 'APPROVE' ? 'APPROVED' : 'REJECTED';
                    const receiptReviewedAt = asIso(receipt.reviewedAt);
                    if (!replay.success
                        || !('review' in replay.data)
                        || replay.data.replayed !== false
                        || receipt.facilityId !== command.facilityId
                        || receipt.workOrderId !== workOrderId
                        || receipt.maintenanceRecordId !== replay.data.review.recordId
                        || receipt.command !== command.command
                        || receipt.command !== replay.data.review.command
                        || receipt.reviewStatus !== expectedReviewStatus
                        || receipt.reviewStatus !== replay.data.review.status
                        || receipt.expectedVersion !== command.expectedVersion
                        || receipt.expectedVersion !== replay.data.review.expectedVersion
                        || !receiptReviewedAt
                        || receiptReviewedAt !== replay.data.review.reviewedAt
                        || replay.data.review.workOrderId !== workOrderId
                        || replay.data.review.command !== command.command
                        || replay.data.review.expectedVersion !== command.expectedVersion
                        || computeCanonicalPayloadHash(replay.data as unknown as CanonicalJsonValue) !== receipt.responseHash) {
                        throw new MobileApiError(500, 'MOBILE_WORK_REVIEW_RECEIPT_INVALID', 'Work-order review receipt is invalid');
                    }
                    return { ...replay.data, replayed: true };
                }

                const loaded = await loadWorkOrderFrom(
                    tx,
                    currentAuth,
                    command.facilityId,
                    workOrderId,
                    facility,
                );
                assertWorkProjectionSize(loaded.row);
                if (loaded.row.version !== command.expectedVersion) {
                    throw new MobileApiError(409, 'MOBILE_VERSION_CONFLICT', 'Work order changed before the review was submitted');
                }
                if (loaded.row.status !== 'COMPLETED'
                    || !loaded.row.maintenanceRecord
                    || loaded.row.maintenanceRecord.status !== 'PENDING') {
                    throw new MobileApiError(409, 'MOBILE_WORK_REVIEW_NOT_PENDING', 'Work order has no pending review');
                }

                const reviewStatus = command.command === 'APPROVE' ? 'APPROVED' : 'REJECTED';
                const reviewed = await reviewMaintenanceRecord(
                    tx,
                    loaded.row.maintenanceRecord.id,
                    {
                        status: reviewStatus,
                        ...(command.command === 'REQUEST_CORRECTION'
                            ? { reviewComment: command.reviewComment }
                            : {}),
                    },
                    currentAuth.user,
                    {
                        authorizationPolicy: 'WORK_ORDER_RBAC',
                        workOrderPrecondition: {
                            workOrderId,
                            expectedVersion: command.expectedVersion,
                            expectedAssignedToId: loaded.row.assignedToId,
                            expectedStatus: 'COMPLETED',
                        },
                    },
                );
                reviewedRecord = reviewed;
                const reviewedAt = asIso(reviewed.approvedAt);
                if (reviewed.id !== loaded.row.maintenanceRecord.id
                    || reviewed.status !== reviewStatus
                    || !reviewedAt) {
                    throw new MobileApiError(500, 'MOBILE_WORK_REVIEW_RESULT_INVALID', 'Work-order review result is invalid');
                }
                const response = MobileWorkOrderCommandResponseSchema.parse({
                    review: {
                        workOrderId,
                        recordId: reviewed.id,
                        command: command.command,
                        status: reviewStatus,
                        expectedVersion: command.expectedVersion,
                        reviewedAt,
                    },
                    replayed: false,
                });
                if (!('review' in response)) {
                    throw new MobileApiError(500, 'MOBILE_WORK_REVIEW_RESULT_INVALID', 'Work-order review result is invalid');
                }
                const responseHash = computeCanonicalPayloadHash(response as unknown as CanonicalJsonValue);
                const storedReceipt = await tx.mobileWorkOrderReviewReceipt.create({
                    data: {
                        companyId: currentAuth.user.companyId,
                        facilityId: command.facilityId,
                        workOrderId,
                        maintenanceRecordId: reviewed.id,
                        userId: currentAuth.user.id,
                        deviceId: currentAuth.device.id,
                        idempotencyKey: command.idempotencyKey,
                        requestHash,
                        command: command.command,
                        reviewStatus,
                        expectedVersion: command.expectedVersion,
                        response,
                        responseHash,
                        reviewedAt: new Date(reviewedAt),
                    },
                    select: { id: true },
                });
                await tx.activityLog.create({
                    data: {
                        userId: currentAuth.user.id,
                        userNameSnapshot: currentAuth.user.name,
                        action: LogAction.UPDATE,
                        entityType: 'WorkOrder',
                        entityId: workOrderId,
                        description: command.command === 'APPROVE'
                            ? 'MOBILE_WORK_ORDER_APPROVED'
                            : 'MOBILE_WORK_ORDER_CORRECTION_REQUESTED',
                        eventCode: command.command === 'APPROVE'
                            ? 'MOBILE_WORK_ORDER_APPROVED'
                            : 'MOBILE_WORK_ORDER_CORRECTION_REQUESTED',
                        category: 'MOBILE_WORK_REVIEW',
                        companyId: currentAuth.user.companyId,
                        facilityId: command.facilityId,
                        outcome: reviewStatus,
                        metadata: { receiptId: storedReceipt.id, responseHash },
                    },
                });
                return response;
            });
            if (reviewedRecord) notifyMobileMaintenanceReviewed(reviewedRecord, auth.user);
            return reviewResponse;
        } catch (error) {
            return mapDomainError(error);
        }
    }

    async function commandWorkOrder(auth: MobileAuthContext, workOrderId: string, command: MobileWorkOrderCommand) {
        assertCurrentMobileProtocol(command.protocolVersion);
        if (command.command === 'APPROVE' || command.command === 'REQUEST_CORRECTION') {
            return reviewWorkOrder(auth, workOrderId, command);
        }
        const db = dependencies.tenantDb(auth.user.companyId);
        const committedNotices: MobileRecordChange[] = [];
        try {
            const commandResponse = await db.$transaction(async (transaction) => {
                committedNotices.length = 0;
                const tx = transaction as unknown as TenantPrismaClient;
                const authority = await assertMobileDomainMutationAllowed(
                    tx as unknown as MobileAccountAuthorityTransactionDb,
                    { companyId: auth.user.companyId, principalId: auth.user.id },
                );
                const currentAuth = bindLockedMobilePrincipal(auth, authority);
                await assertCurrentFieldDevice(tx, currentAuth, authority.databaseNow);
                assertMobileMutationRole(currentAuth);
                const loaded = await loadWorkOrderFrom(tx, currentAuth, command.facilityId, workOrderId);
                requireMobileCapability(loaded.facility, MOBILE_FIELD_CAPABILITIES.WORK_WRITE);
                assertWorkProjectionSize(loaded.row);
                if (loaded.row.version !== command.expectedVersion) {
                    throw new MobileApiError(409, 'MOBILE_VERSION_CONFLICT', 'Work order changed before the command was submitted');
                }
                if (command.command === 'DEFER' || command.command === 'RESUME') {
                    // Pausing and resuming is execution: the web rule (assignee, WORK_ORDER_MANAGE, admin).
                    if (!mobileExecutesAnyWorkOrder(currentAuth.user) && loaded.row.assignedToId !== currentAuth.user.id) {
                        throw new MobileApiError(403, 'MOBILE_WORK_EXECUTION_FORBIDDEN', 'Only the assignee or a work-order manager can change this work order');
                    }
                    const updated = await tx.workOrder.updateMany({
                        where: {
                            ...mobileWorkOrderScope(currentAuth, command.facilityId, workOrderId),
                            version: command.expectedVersion,
                            status: { notIn: ['COMPLETED', 'CANCELLED'] },
                        },
                        data: {
                            waitReasonCode: command.command === 'DEFER' ? command.reasonCode : null,
                            waitReasonNote: command.command === 'DEFER' ? command.note : null,
                            waitingSince: command.command === 'DEFER'
                                ? (loaded.row.waitingSince ?? authority.databaseNow)
                                : null,
                            version: { increment: 1 },
                        },
                    });
                    if (updated.count !== 1) {
                        throw new MobileApiError(409, 'MOBILE_VERSION_CONFLICT', 'Work order changed before the command was committed');
                    }
                    const refreshed = await loadWorkOrderFrom(tx, currentAuth, command.facilityId, workOrderId);
                    assertWorkProjectionSize(refreshed.row);
                    committedNotices.push({
                        companyId: currentAuth.user.companyId,
                        facilityId: command.facilityId,
                        workOrderId,
                        userIds: [loaded.row.assignedToId, loaded.row.createdById],
                        actorId: currentAuth.user.id,
                    });
                    return { workOrder: publicWorkOrder(refreshed.row, currentAuth.user.role) };
                }
                throw new MobileApiError(400, 'MOBILE_WORK_COMMAND_INVALID', 'Work-order command is invalid');
            });
            for (const notice of committedNotices) notifyMobileRecordChanged(notice);
            return commandResponse;
        } catch (error) {
            return mapDomainError(error);
        }
    }

    async function getInbox(auth: MobileAuthContext, query: MobileInboxQuery) {
        const db = dependencies.tenantDb(auth.user.companyId);
        const facility = await resolveFacility(db, auth, query.facilityId);
        requireMobileCapability(facility, MOBILE_FIELD_CAPABILITIES.WORK_READ);
        const visibility = auth.user.role === UserRole.REQUESTER
            ? { createdById: auth.user.id }
            : auth.user.role === UserRole.TECHNICIAN
                ? { assignedToId: auth.user.id }
                : {};
        const work = await db.workOrder.findMany({
            where: { facilityId: query.facilityId, deletedAt: null, status: { notIn: ['CANCELLED'] }, ...visibility },
            select: {
                id: true, title: true, status: true, priority: true, updatedAt: true, assignedToNameSnapshot: true,
                maintenanceRecord: { select: { status: true } },
            },
            orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
            take: query.limit,
        });
        const syncAttention = await db.mobileSyncOperation.findMany({
            where: {
                facilityId: query.facilityId,
                userId: auth.user.id,
                deviceId: auth.device.id,
                status: { in: ['RETRYABLE', 'CONFLICT', 'REJECTED', 'QUARANTINED'] },
                OR: [
                    { errorCode: null },
                    { errorCode: { not: 'MOBILE_OPERATION_OMITTED' } },
                ],
                originalRecoveryReceipts: {
                    none: { userId: auth.user.id, deviceId: auth.device.id, action: 'OMIT', outcome: 'OMITTED' },
                },
                correctionSuccessor: null,
            },
            select: {
                id: true, opId: true, entityType: true, entityId: true, operationType: true,
                status: true, baseVersion: true, errorCode: true, availableAt: true, updatedAt: true,
            },
            orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
            take: query.limit,
        });
        return {
            items: [
                ...syncAttention.map((row) => ({
                    kind: 'SYNC_ATTENTION',
                    recordId: row.opId,
                    entityType: row.entityType,
                    entityId: row.entityId,
                    state: row.status,
                    baseVersion: row.baseVersion ?? null,
                    errorCode: row.errorCode ?? null,
                    retryAt: row.status === 'RETRYABLE' ? asIso(row.availableAt) : null,
                    updatedAt: asIso(row.updatedAt),
                    allowedActions: mobileAllowedOperationTypes(auth.user.role, facility.capabilities).includes(row.operationType)
                        ? recoveryActions(row.status, row.operationType, row.errorCode ?? null)
                        : [],
                })),
                ...work.map((row) => ({
                    kind: auth.user.role === UserRole.REQUESTER ? 'OWN_REQUEST' : 'WORK_ORDER',
                    recordId: row.id,
                    title: row.title,
                    state: row.status,
                    priority: row.priority,
                    updatedAt: asIso(row.updatedAt),
                    approvalStatus: row.maintenanceRecord?.status ?? null,
                    // Same rule as the work-order detail: requesters never see technician assignments.
                    ...(auth.user.role === UserRole.REQUESTER ? {} : { assigneeName: row.assignedToNameSnapshot ?? null }),
                    allowedActions: auth.user.role === UserRole.VIEWER ? [] : ['OPEN'],
                })),
            ].slice(0, query.limit),
        };
    }

    async function getOperationalProjection(auth: MobileAuthContext, query: MobileFieldListQuery) {
        if (!TENANT_ADMIN_ROLES.has(auth.user.role)) {
            throw new MobileApiError(403, 'MOBILE_OPERATIONAL_VIEW_FORBIDDEN', 'Administrator field-operation access is required');
        }
        const db = dependencies.tenantDb(auth.user.companyId);
        const facility = await resolveFacility(db, auth, query.facilityId);
        requireMobileCapability(facility, MOBILE_FIELD_CAPABILITIES.WORK_READ);
        const [workByStatus, pendingApprovals, syncAttention, lowStock] = await Promise.all([
            db.workOrder.groupBy({
                by: ['status'],
                where: { facilityId: query.facilityId, deletedAt: null },
                _count: { _all: true },
            }),
            db.maintenanceRecord.count({
                where: { status: 'PENDING', part: { system: { facilityId: query.facilityId, deletedAt: null } } },
            }),
            db.mobileSyncOperation.count({
                where: {
                    facilityId: query.facilityId,
                    status: { in: ['RETRYABLE', 'CONFLICT', 'REJECTED', 'QUARANTINED'] },
                    originalRecoveryReceipts: { none: { action: 'OMIT', outcome: 'OMITTED' } },
                    correctionSuccessor: null,
                },
            }),
            db.inventoryItem.count({
                where: { facilityId: query.facilityId, deletedAt: null, currentStock: { lte: 0 } },
            }),
        ]);
        return {
            facilityId: query.facilityId,
            workByStatus: Object.fromEntries(workByStatus.map((entry) => [entry.status, entry._count._all])),
            pendingApprovals,
            syncAttention,
            outOfStockItems: lowStock,
            generatedAt: now().toISOString(),
        };
    }

    async function recoverSyncOperation(auth: MobileAuthContext, command: MobileSyncRecoveryCommand) {
        assertCurrentMobileProtocol(command.protocolVersion);
        const db = dependencies.tenantDb(auth.user.companyId);
        const requestHash = recoveryRequestHash(command);

        return serializableRecovery(db, async (tx) => {
            const authority = await assertMobileDomainMutationAllowed(
                tx as unknown as MobileAccountAuthorityTransactionDb,
                { companyId: auth.user.companyId, principalId: auth.user.id },
            );
            const currentAuth = bindLockedMobilePrincipal(auth, authority);
            await assertCurrentFieldDevice(tx, currentAuth, authority.databaseNow);
            assertMobileMutationRole(currentAuth);
            const resolvedFacility = await resolveFacility(tx, currentAuth, command.facilityId);
            const facility = await lockCurrentFieldFacility(tx, currentAuth, resolvedFacility);
            const allowedOperationTypes = mobileAllowedOperationTypes(currentAuth.user.role, facility.capabilities);
            const receipt = await tx.mobileSyncRecoveryReceipt.findFirst({
                where: {
                    userId: currentAuth.user.id,
                    deviceId: currentAuth.device.id,
                    idempotencyKey: command.idempotencyKey,
                },
                select: { requestHash: true, responseHash: true, response: true },
            });
            if (receipt) {
                if (receipt.requestHash !== requestHash) {
                    throw new MobileApiError(409, 'IDEMPOTENCY_MISMATCH', 'Recovery idempotency key was already used with different content');
                }
                const replay = MobileSyncRecoveryCommandResponseSchema.safeParse(receipt.response);
                if (!replay.success
                    || computeCanonicalPayloadHash(replay.data as unknown as CanonicalJsonValue) !== receipt.responseHash) {
                    throw new MobileApiError(500, 'MOBILE_RECOVERY_RECEIPT_INVALID', 'Recovery receipt is invalid');
                }
                return { ...replay.data, replayed: true };
            }

            const operation = await tx.mobileSyncOperation.findFirst({
                where: {
                    opId: command.operationId,
                    facilityId: command.facilityId,
                    userId: currentAuth.user.id,
                    deviceId: currentAuth.device.id,
                },
                select: {
                    id: true, opId: true, batchId: true, facilityId: true, userId: true, deviceId: true,
                    operationType: true, entityId: true, status: true, baseVersion: true,
                    payload: true, payloadHash: true, availableAt: true, errorCode: true,
                },
            });
            if (!operation) throw new MobileApiError(404, 'MOBILE_SYNC_OPERATION_NOT_FOUND', 'Sync operation was not found');
            if (!allowedOperationTypes.includes(operation.operationType)) {
                throw new MobileApiError(403, 'MOBILE_RECOVERY_FORBIDDEN', 'Current role and facility cannot recover this operation');
            }
            const lockedOperations = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
                SELECT "id"
                FROM "mobile_sync_operations"
                WHERE "id" = ${operation.id}
                  AND "companyId" = ${currentAuth.user.companyId}
                  AND "facilityId" = ${operation.facilityId}
                  AND "userId" = ${currentAuth.user.id}
                  AND "deviceId" = ${currentAuth.device.id}
                FOR UPDATE
            `);
            if (!Array.isArray(lockedOperations)
                || lockedOperations.length !== 1
                || typeof lockedOperations[0]?.id !== 'string') {
                throw new MobileApiError(409, 'MOBILE_RECOVERY_STALE', 'Sync operation changed before recovery committed');
            }
            const omittedResolution = await tx.mobileSyncRecoveryReceipt.findFirst({
                where: {
                    facilityId: operation.facilityId,
                    userId: currentAuth.user.id,
                    deviceId: currentAuth.device.id,
                    originalOperationId: operation.id,
                    action: 'OMIT',
                    outcome: 'OMITTED',
                },
                select: { id: true },
            });
            if (omittedResolution) {
                throw new MobileApiError(
                    409,
                    'MOBILE_RECOVERY_ALREADY_RESOLVED',
                    'Sync operation recovery was already resolved',
                );
            }
            if (command.action === 'OMIT') {
                const successorCount = await tx.mobileSyncOperation.count({
                    where: {
                        correctionForOperationId: operation.opId,
                        facilityId: operation.facilityId,
                        userId: currentAuth.user.id,
                        deviceId: currentAuth.device.id,
                    },
                });
                if (successorCount !== 0) {
                    throw new MobileApiError(
                        409,
                        'MOBILE_RECOVERY_ALREADY_RESOLVED',
                        'A correction successor is already bound to this operation',
                    );
                }
            }

            if (operation.status !== command.expectedState || operation.baseVersion !== command.expectedBaseVersion) {
                throw new MobileApiError(409, 'MOBILE_RECOVERY_STALE', 'Sync operation state or base version changed before recovery');
            }
            const actions = recoveryActions(operation.status, operation.operationType, operation.errorCode ?? null);
            if (!actions.includes(command.action)) {
                throw new MobileApiError(409, 'MOBILE_RECOVERY_ACTION_FORBIDDEN', 'Recovery action is not valid for the current operation state');
            }

            const processedAt = authority.databaseNow;
            let outcome: 'REQUEUED' | 'DEFERRED' | 'CORRECTION_REQUIRED' | 'OMITTED';
            const state = operation.status;
            const baseVersion = operation.baseVersion ?? null;
            let availableAt = operation.availableAt;
            const terminal = command.action === 'OMIT';
            if (command.action === 'RETRY') {
                outcome = 'REQUEUED';
                availableAt = processedAt;
            } else if (command.action === 'DEFER') {
                if (operation.status !== 'RETRYABLE') {
                    throw new MobileApiError(
                        409,
                        'MOBILE_RECOVERY_ACTION_FORBIDDEN',
                        'Only retryable operations can be deferred',
                    );
                }
                availableAt = new Date(command.deferUntil);
                if (availableAt <= processedAt || availableAt.getTime() > processedAt.getTime() + 7 * 24 * 60 * 60_000) {
                    throw new MobileApiError(400, 'MOBILE_RECOVERY_DEFER_INVALID', 'Recovery deferral must be within the next seven days');
                }
                outcome = 'DEFERRED';
            } else if (command.action === 'CORRECT') {
                outcome = 'CORRECTION_REQUIRED';
            } else {
                outcome = 'OMITTED';
            }

            if (command.action === 'RETRY' || command.action === 'DEFER') {
                const updated = await tx.mobileSyncOperation.updateMany({
                    where: {
                        id: operation.id,
                        opId: operation.opId,
                        facilityId: operation.facilityId,
                        userId: currentAuth.user.id,
                        deviceId: currentAuth.device.id,
                        status: 'RETRYABLE',
                        baseVersion: command.expectedBaseVersion,
                    },
                    data: { availableAt },
                });
                if (updated.count !== 1) {
                    throw new MobileApiError(409, 'MOBILE_RECOVERY_STALE', 'Sync operation changed before recovery committed');
                }
            }
            const response = MobileSyncRecoveryCommandResponseSchema.parse({
                operationId: operation.opId,
                action: command.action,
                outcome,
                state,
                baseVersion,
                availableAt: availableAt.toISOString(),
                processedAt: processedAt.toISOString(),
                terminal,
                replayed: false,
            });
            const responseHash = computeCanonicalPayloadHash(response as unknown as CanonicalJsonValue);
            await tx.mobileSyncRecoveryReceipt.create({
                data: {
                    companyId: currentAuth.user.companyId,
                    facilityId: operation.facilityId,
                    userId: currentAuth.user.id,
                    deviceId: currentAuth.device.id,
                    idempotencyKey: command.idempotencyKey,
                    requestHash,
                    action: command.action,
                    outcome,
                    originalOperationId: operation.id,
                    successorOperationId: null,
                    response,
                    responseHash,
                    resolvedAt: processedAt,
                },
            });
            await tx.activityLog.create({
                data: {
                    userId: currentAuth.user.id,
                    userNameSnapshot: currentAuth.user.name,
                    action: LogAction.UPDATE,
                    entityType: 'MobileSyncOperation',
                    entityId: operation.opId,
                    description: command.action === 'OMIT' ? 'MOBILE_SYNC_OPERATION_OMITTED' : 'MOBILE_SYNC_RECOVERY_COMMAND',
                    eventCode: command.action === 'OMIT' ? 'MOBILE_SYNC_OPERATION_OMITTED' : 'MOBILE_SYNC_RECOVERY_COMMAND',
                    category: 'MOBILE_SYNC_RECOVERY',
                    companyId: currentAuth.user.companyId,
                    facilityId: command.facilityId,
                    outcome,
                    metadata: { recoveryReceiptHash: responseHash, originalOperationId: operation.opId },
                },
            });
            return response;
        });
    }

    async function authorizeDeepLink(auth: MobileAuthContext, input: MobileDeepLinkAuthorizationRequest) {
        if (input.target === 'INBOX') {
            const db = dependencies.tenantDb(auth.user.companyId);
            await resolveFacility(db, auth, input.facilityId);
            return { authorized: true, path: `/inbox?facilityId=${encodeURIComponent(input.facilityId)}` };
        }
        if (input.target === 'WORK_ORDER') {
            await getWorkOrder(auth, input.facilityId, input.recordId!);
            return { authorized: true, path: `/work/${input.recordId}` };
        }
        if (input.target === 'REQUEST') {
            await getRequest(auth, input.facilityId, input.recordId!);
            return { authorized: true, path: `/requests/${input.recordId}` };
        }
        await getAsset(auth, input.facilityId, input.recordId!);
        return { authorized: true, path: `/assets/${input.recordId}` };
    }

    async function assertRealtimeEnabled(auth: MobileAuthContext): Promise<MobileAuthContext> {
        const db = dependencies.tenantDb(auth.user.companyId);
        const authority = await readMobileAccountAuthority(db, {
            companyId: auth.user.companyId,
            principalId: auth.user.id,
        });
        const currentAuth = bindMobilePrincipal(auth, authority, 'READ_ONLY_ALLOWED');
        const features = authority.principal?.company.features
            && typeof authority.principal.company.features === 'object'
            && !Array.isArray(authority.principal.company.features)
            ? authority.principal.company.features as Record<string, unknown>
            : {};
        if (features.mobileAccessDisabled === true || features.mobileRealtimeDisabled === true) {
            throw new MobileApiError(503, 'MOBILE_REALTIME_DISABLED', 'Mobile realtime is temporarily disabled');
        }
        const device = await db.mobileDevice.findFirst({
            where: {
                id: currentAuth.device.id,
                companyId: currentAuth.user.companyId,
                userId: currentAuth.user.id,
                sessionId: currentAuth.device.sessionId,
                isActive: true,
                revokedAt: null,
                refreshExpiresAt: { gt: authority.databaseNow },
            },
            select: {
                id: true,
                companyId: true,
                userId: true,
                sessionId: true,
                authzFingerprint: true,
            },
        });
        if (!device
            || device.id !== currentAuth.device.id
            || device.companyId !== currentAuth.user.companyId
            || device.userId !== currentAuth.user.id
            || device.sessionId !== currentAuth.device.sessionId) {
            throw new MobileApiError(401, 'MOBILE_DEVICE_NOT_AUTHORIZED', 'Mobile device session is not authorized');
        }
        if (currentAuth.authzFingerprint !== auth.authzFingerprint
            || device.authzFingerprint !== currentAuth.authzFingerprint) {
            throw new MobileApiError(401, 'MOBILE_AUTHORIZATION_CHANGED', 'Authorization changed; sign in again');
        }
        return currentAuth;
    }

    async function authorizeRealtimeSubscription(auth: MobileAuthContext, subscription: MobileRealtimeSubscription) {
        const db = dependencies.tenantDb(auth.user.companyId);
        await resolveFacility(db, auth, subscription.facilityId);
        if (subscription.topic === 'WORK_ORDER') {
            await loadWorkOrder(auth, subscription.facilityId, subscription.recordId!);
        }
        const room = subscription.topic === 'INBOX'
            ? `mobile:${auth.user.companyId}:${subscription.facilityId}:inbox:${auth.user.id}`
            : `mobile:${auth.user.companyId}:${subscription.facilityId}:work:${subscription.recordId}`;
        return { room };
    }

    return {
        createRequest,
        listRequests,
        getRequest,
        searchAssets,
        getAsset,
        authorizeQr,
        getWorkOrder,
        commandWorkOrder,
        getInbox,
        recoverSyncOperation,
        getOperationalProjection,
        authorizeDeepLink,
        assertRealtimeEnabled,
        authorizeRealtimeSubscription,
    };
}

export const mobileFieldOperationsService = createMobileFieldOperationsService({ tenantDb: getTenantPrisma });
