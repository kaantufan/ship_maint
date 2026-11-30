import { Prisma, UserRole, type WorkOrder } from '@prisma/client';
import { getTenantPrisma, type TenantPrismaClient } from '../config/tenantPrisma';
import logger from '../config/logger';
import { isRoleAtLeast } from '../config/rbac';
import { isTenantAdmin, type FacilityScopeUser } from './facilityScopeService';
import { generateWorkOrderNumber } from './workOrderService';
import { coveringPlannedWorkOrderWhere, lockPlannedWorkOrderPart } from '../utils/workOrderScheduler';

export type PMActor = FacilityScopeUser;

type LivePMActor = PMActor & {
    name: string;
    rankId: string | null;
    rank: { permissions: string[] } | null;
};

export interface CreatePMThresholdInput {
    partId: string;
    /** Compatibility assertion only; the persisted facility is derived from the Part parent. */
    facilityId?: string;
    name: string;
    triggerValue: number;
    unit?: string;
}

export interface UpdatePMThresholdInput {
    name?: string;
    triggerValue?: number;
    unit?: string;
    /** Compatibility assertion only; callers cannot re-parent a threshold. */
    facilityId?: string;
}

export class PMThresholdError extends Error {
    readonly status: number;
    readonly statusCode: number;
    readonly code: string;

    constructor(status: number, code: string, message: string) {
        super(message);
        this.name = 'PMThresholdError';
        this.status = status;
        this.statusCode = status;
        this.code = code;
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

type TenantTransactionCallback = Parameters<TenantPrismaClient['$transaction']>[0];
type PrismaLike = TenantTransactionCallback extends (
    client: infer Client,
) => Promise<unknown> ? Client : never;

const scopedThresholdInclude = {
    part: {
        select: {
            id: true,
            system: { select: { facilityId: true } },
        },
    },
} satisfies Prisma.PMThresholdInclude;

type ScopedThreshold = Prisma.PMThresholdGetPayload<{
    include: typeof scopedThresholdInclude;
}>;

type AuthorizedPart = {
    id: string;
    name: string;
    system: {
        id: string;
        facilityId: string;
        facility: { id: string; name: string };
    };
};

async function resolveLiveActor(
    db: PrismaLike,
    requestActor: PMActor,
    minimumRole?: UserRole,
    requiredPermission?: string,
): Promise<LivePMActor> {
    // Mutation callers invoke this inside their interactive transaction. The
    // row lock serializes concurrent role/rank changes with the protected write.
    if (typeof db.$queryRaw === 'function') {
        await db.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${requestActor.id} AND "companyId" = ${requestActor.companyId} FOR UPDATE`;
    }

    const liveUser = await db.user.findFirst({
        where: {
            id: requestActor.id,
            companyId: requestActor.companyId,
            isActive: true,
            deletedAt: null,
        },
        select: { id: true, name: true, role: true, rankId: true },
    });
    if (!liveUser) {
        throw new PMThresholdError(403, 'PM_ACCESS_DENIED', 'PM threshold access denied');
    }

    if (minimumRole && !isRoleAtLeast(liveUser.role, minimumRole)) {
        throw new PMThresholdError(
            403,
            'INSUFFICIENT_ROLE',
            `This action requires at least ${minimumRole} role`,
        );
    }

    let rank: { permissions: string[] } | null = null;
    if (liveUser.rankId) {
        if (typeof db.$queryRaw === 'function') {
            await db.$queryRaw`SELECT "id" FROM "ranks" WHERE "id" = ${liveUser.rankId} AND "companyId" = ${requestActor.companyId} FOR UPDATE`;
        }
        rank = await db.rank.findFirst({
            where: { id: liveUser.rankId, companyId: requestActor.companyId },
            select: { permissions: true },
        });
    }

    if (
        requiredPermission
        && !isTenantAdmin(liveUser.role)
        && !rank?.permissions.includes(requiredPermission)
    ) {
        throw new PMThresholdError(
            403,
            'INSUFFICIENT_PERMISSION',
            `${requiredPermission} permission is required`,
        );
    }

    return {
        id: liveUser.id,
        companyId: requestActor.companyId,
        name: liveUser.name,
        role: liveUser.role,
        rankId: liveUser.rankId,
        rank,
    };
}

function assertMinimumRole(actor: PMActor, minimumRole: UserRole): void {
    if (!isRoleAtLeast(actor.role, minimumRole)) {
        throw new PMThresholdError(
            403,
            'INSUFFICIENT_ROLE',
            `This action requires at least ${minimumRole} role`,
        );
    }
}

/**
 * Facility authorization is always derived from the Part parent graph. The
 * nullable PMThreshold.facilityId column is legacy denormalized data and must
 * never become an authorization source.
 */
function buildOperationalFacilityWhere(actor: PMActor): Record<string, unknown> {
    return {
        companyId: actor.companyId,
        deletedAt: null,
        isActive: true,
        ...(!isTenantAdmin(actor.role)
            ? {
                assignments: {
                    some: {
                        userId: actor.id,
                        companyId: actor.companyId,
                    },
                },
            }
            : {}),
    };
}

function buildAuthorizedPartWhere(actor: PMActor, partId?: string): Record<string, unknown> {
    return {
        companyId: actor.companyId,
        deletedAt: null,
        ...(partId ? { id: partId } : {}),
        system: {
            companyId: actor.companyId,
            deletedAt: null,
            facility: buildOperationalFacilityWhere(actor),
        },
    };
}

function buildScopedThresholdWhere(
    actor: PMActor,
    filters: { id?: string; partId?: string; enabled?: boolean } = {},
): Record<string, unknown> {
    return {
        companyId: actor.companyId,
        ...(filters.id ? { id: filters.id } : {}),
        ...(filters.partId ? { partId: filters.partId } : {}),
        ...(filters.enabled !== undefined ? { enabled: filters.enabled } : {}),
        part: buildAuthorizedPartWhere(actor, filters.partId),
    };
}

async function resolveAuthorizedPart(
    db: PrismaLike,
    actor: PMActor,
    partId: string,
): Promise<AuthorizedPart> {
    const part = await db.part.findFirst({
        where: buildAuthorizedPartWhere(actor, partId),
        select: {
            id: true,
            name: true,
            system: {
                select: {
                    id: true,
                    facilityId: true,
                    facility: { select: { id: true, name: true } },
                },
            },
        },
    });

    if (!part) {
        throw new PMThresholdError(404, 'PART_NOT_FOUND', 'Part not found');
    }

    return part as AuthorizedPart;
}

/**
 * Lock the parent chain top-down, in the order maintenance record create/update/delete and
 * approvals use (the caller has already locked the user): facility, assignment, system, then
 * the part with FOR NO KEY UPDATE. The facility is read before it is locked, so the chain is
 * resolved again afterwards and a part or system that moved in between fails closed.
 */
async function lockAndResolveAuthorizedPart(
    tx: PrismaLike,
    actor: LivePMActor,
    partId: string,
): Promise<AuthorizedPart> {
    const part = await resolveAuthorizedPart(tx, actor, partId);
    if (typeof tx.$queryRaw !== 'function') return part;

    const { facilityId } = part.system;
    await tx.$queryRaw`SELECT "id" FROM "facilities" WHERE "id" = ${facilityId} AND "companyId" = ${actor.companyId} FOR UPDATE`;
    if (!isTenantAdmin(actor.role)) {
        await tx.$queryRaw`SELECT "id" FROM "facility_assignments" WHERE "userId" = ${actor.id} AND "facilityId" = ${facilityId} AND "companyId" = ${actor.companyId} FOR UPDATE`;
    }
    await tx.$queryRaw`SELECT "id" FROM "systems" WHERE "id" = ${part.system.id} AND "companyId" = ${actor.companyId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "parts" WHERE "id" = ${partId} AND "companyId" = ${actor.companyId} FOR NO KEY UPDATE`;

    const locked = await resolveAuthorizedPart(tx, actor, partId);
    if (locked.system.id !== part.system.id || locked.system.facilityId !== facilityId) {
        throw new PMThresholdError(404, 'PART_NOT_FOUND', 'Part not found');
    }
    return locked;
}

function assertFacilityAssertion(
    suppliedFacilityId: string | undefined,
    canonicalFacilityId: string,
): void {
    if (suppliedFacilityId && suppliedFacilityId !== canonicalFacilityId) {
        throw new PMThresholdError(
            400,
            'PM_FACILITY_MISMATCH',
            'facilityId must match the facility that owns the part',
        );
    }
}

async function resolveScopedThreshold(
    db: PrismaLike,
    actor: PMActor,
    thresholdId: string,
): Promise<ScopedThreshold> {
    const threshold = await db.pMThreshold.findFirst({
        where: buildScopedThresholdWhere(actor, { id: thresholdId, enabled: true }),
        include: scopedThresholdInclude,
    });

    if (!threshold) {
        throw new PMThresholdError(404, 'PM_THRESHOLD_NOT_FOUND', 'PM threshold not found');
    }

    return threshold;
}

function isWorkOrderNumberCollision(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const candidate = error as { code?: unknown; meta?: { target?: unknown } };
    if (candidate.code !== 'P2002') return false;
    const target = candidate.meta?.target;
    return Array.isArray(target)
        ? target.some((field) => String(field).includes('workOrderNumber'))
        : String(target ?? '').includes('workOrderNumber');
}

/** Create a threshold only after resolving its canonical, actor-visible Part facility. */
export async function createPMThreshold(actor: PMActor, data: CreatePMThresholdInput) {
    assertMinimumRole(actor, UserRole.MANAGER);
    const db = getTenantPrisma(actor.companyId);

    try {
        const threshold = await db.$transaction(async (tx: PrismaLike) => {
            const liveActor = await resolveLiveActor(tx, actor, UserRole.MANAGER);
            const part = await lockAndResolveAuthorizedPart(tx, liveActor, data.partId);
            const canonicalFacilityId = part.system.facilityId;
            assertFacilityAssertion(data.facilityId, canonicalFacilityId);

            return tx.pMThreshold.create({
                data: {
                    partId: part.id,
                    facilityId: canonicalFacilityId,
                    name: data.name,
                    triggerValue: data.triggerValue,
                    unit: data.unit,
                    enabled: true,
                    companyId: actor.companyId,
                },
            });
        });

        logger.info('PM threshold created', {
            thresholdId: threshold.id,
            partId: data.partId,
            facilityId: threshold.facilityId,
            companyId: actor.companyId,
            actorId: actor.id,
        });
        return threshold;
    } catch (error) {
        logger.error('Failed to create PM threshold', { error, companyId: actor.companyId, actorId: actor.id });
        throw error;
    }
}

/** Update an actor-visible threshold without permitting facility re-parenting. */
export async function updatePMThreshold(
    actor: PMActor,
    thresholdId: string,
    data: UpdatePMThresholdInput,
) {
    assertMinimumRole(actor, UserRole.MANAGER);
    const db = getTenantPrisma(actor.companyId);

    try {
        const threshold = await db.$transaction(async (tx: PrismaLike) => {
            const liveActor = await resolveLiveActor(tx, actor, UserRole.MANAGER);
            const existing = await resolveScopedThreshold(tx, liveActor, thresholdId);
            const canonicalFacilityId = existing.part.system.facilityId as string;
            assertFacilityAssertion(data.facilityId, canonicalFacilityId);
            const triggerValueChanged = data.triggerValue !== undefined
                && data.triggerValue !== existing.triggerValue;

            const update = await tx.pMThreshold.updateMany({
                where: {
                    ...buildScopedThresholdWhere(liveActor, { id: thresholdId, enabled: true }),
                    partId: existing.partId,
                    triggerValue: existing.triggerValue,
                },
                data: {
                    ...(data.name !== undefined ? { name: data.name } : {}),
                    ...(data.triggerValue !== undefined ? { triggerValue: data.triggerValue } : {}),
                    ...(triggerValueChanged
                        ? { lastTriggeredAt: null, lastTriggeredVal: null }
                        : {}),
                    ...(data.unit !== undefined ? { unit: data.unit } : {}),
                    // Repair legacy null/mismatched denormalized values, but never trust them.
                    facilityId: canonicalFacilityId,
                },
            });
            if (update.count !== 1) {
                throw new PMThresholdError(404, 'PM_THRESHOLD_NOT_FOUND', 'PM threshold not found');
            }

            const updated = await tx.pMThreshold.findFirst({
                where: buildScopedThresholdWhere(liveActor, { id: thresholdId, enabled: true }),
            });
            if (!updated) {
                throw new PMThresholdError(
                    409,
                    'PM_THRESHOLD_SCOPE_CONFLICT',
                    'PM threshold scope changed; refresh and retry',
                );
            }
            return updated;
        });

        logger.info('PM threshold updated', {
            thresholdId,
            facilityId: threshold.facilityId,
            companyId: actor.companyId,
            actorId: actor.id,
        });
        return threshold;
    } catch (error) {
        logger.error('Failed to update PM threshold', {
            error,
            thresholdId,
            companyId: actor.companyId,
            actorId: actor.id,
        });
        throw error;
    }
}

/** List only thresholds whose canonical Part facility is visible to the actor. */
export async function listPMThresholds(actor: PMActor, partId?: string) {
    const db = getTenantPrisma(actor.companyId);

    try {
        return await db.$transaction(async (tx: PrismaLike) => {
            const liveActor = await resolveLiveActor(tx, actor);
            if (partId) await resolveAuthorizedPart(tx, liveActor, partId);

            return tx.pMThreshold.findMany({
                where: buildScopedThresholdWhere(liveActor, { partId, enabled: true }),
                orderBy: { createdAt: 'desc' },
            });
        });
    } catch (error) {
        logger.error('Failed to list PM thresholds', {
            error,
            companyId: actor.companyId,
            actorId: actor.id,
            partId,
        });
        throw error;
    }
}

/** Soft-disable one actor-visible threshold with an atomic authorization predicate. */
export async function deletePMThreshold(actor: PMActor, thresholdId: string) {
    assertMinimumRole(actor, UserRole.MANAGER);
    const db = getTenantPrisma(actor.companyId);

    try {
        const threshold = await db.$transaction(async (tx: PrismaLike) => {
            const liveActor = await resolveLiveActor(tx, actor, UserRole.MANAGER);
            const existing = await resolveScopedThreshold(tx, liveActor, thresholdId);
            const update = await tx.pMThreshold.updateMany({
                where: {
                    ...buildScopedThresholdWhere(liveActor, { id: thresholdId, enabled: true }),
                    partId: existing.partId,
                },
                data: { enabled: false },
            });
            if (update.count !== 1) {
                throw new PMThresholdError(404, 'PM_THRESHOLD_NOT_FOUND', 'PM threshold not found');
            }

            return { ...existing, enabled: false };
        });
        logger.info('PM threshold disabled', {
            thresholdId,
            companyId: actor.companyId,
            actorId: actor.id,
        });
        return threshold;
    } catch (error) {
        logger.error('Failed to disable PM threshold', {
            error,
            thresholdId,
            companyId: actor.companyId,
            actorId: actor.id,
        });
        throw error;
    }
}

async function runTriggerTransaction(
    db: TenantPrismaClient,
    actor: PMActor,
    partId: string,
    currentReading: number,
): Promise<{ breached: number; triggered: WorkOrder[] }> {
    return db.$transaction(async (tx: PrismaLike) => {
        // The scheduler's per-part lock before any row lock, so the two cannot both open an order.
        if (typeof tx.$executeRaw === 'function') {
            await lockPlannedWorkOrderPart(tx, actor.companyId, partId);
        }
        const liveActor = await resolveLiveActor(
            tx,
            actor,
            UserRole.TECHNICIAN,
            'WORK_ORDER_CREATE',
        );
        const part = await lockAndResolveAuthorizedPart(tx, liveActor, partId);
        const canonicalFacilityId = part.system.facilityId;

        // The scheduler's de-duplication rule: one open or awaiting-approval planned order per
        // part. Thresholds are left armed, so a later check fires them once that order is closed.
        const covering = await tx.workOrder.findFirst({
            where: coveringPlannedWorkOrderWhere(actor.companyId, part.id),
            select: { id: true },
        });
        if (covering) return { breached: 0, triggered: [] };

        const thresholds = await tx.pMThreshold.findMany({
            where: {
                ...buildScopedThresholdWhere(liveActor, { partId, enabled: true }),
                // Legacy null/mismatched rows fail closed until an authorized manager repairs them.
                facilityId: canonicalFacilityId,
                lastTriggeredAt: null,
                triggerValue: { lte: currentReading },
            },
            orderBy: { id: 'asc' },
        });

        const triggered: WorkOrder[] = [];
        for (const threshold of thresholds) {
            const claim = await tx.pMThreshold.updateMany({
                where: {
                    ...buildScopedThresholdWhere(liveActor, {
                        id: threshold.id,
                        partId,
                        enabled: true,
                    }),
                    facilityId: canonicalFacilityId,
                    lastTriggeredAt: null,
                    triggerValue: { lte: currentReading },
                },
                data: {
                    lastTriggeredAt: new Date(),
                    lastTriggeredVal: currentReading,
                },
            });
            if (claim.count !== 1) continue;

            const workOrderNumber = await generateWorkOrderNumber(tx, actor.companyId);
            const unitLabel = threshold.unit || '';
            const workOrder = await tx.workOrder.create({
                data: {
                    workOrderNumber,
                    title: `${threshold.name} - PM Trigger (${currentReading} ${unitLabel})`.trim(),
                    type: 'PLANNED',
                    priority: 'MEDIUM',
                    status: 'OPEN',
                    partId: part.id,
                    partNameSnapshot: part.name,
                    facilityId: canonicalFacilityId,
                    facilityNameSnapshot: part.system.facility.name,
                    createdById: actor.id,
                    createdByNameSnapshot: liveActor.name,
                    companyId: actor.companyId,
                },
            });
            triggered.push(workOrder);
            // This order now covers the part: further breached thresholds stay armed (same rule).
            break;
        }

        return { breached: triggered.length, triggered };
    });
}

/**
 * Atomically claim breached thresholds, create their work orders, and persist
 * trigger tracking. A replay or concurrent request can win each threshold CAS
 * only once. Changing triggerValue explicitly re-arms the threshold.
 */
export async function checkAndTriggerPM(
    actor: PMActor,
    partId: string,
    currentReading: number,
): Promise<{ breached: number; triggered: WorkOrder[] }> {
    assertMinimumRole(actor, UserRole.TECHNICIAN);
    const db = getTenantPrisma(actor.companyId);

    try {
        for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
                const result = await runTriggerTransaction(db, actor, partId, currentReading);
                logger.info('PM threshold check completed', {
                    companyId: actor.companyId,
                    actorId: actor.id,
                    partId,
                    currentReading,
                    breachedCount: result.breached,
                });
                return result;
            } catch (error) {
                if (attempt === 0 && isWorkOrderNumberCollision(error)) continue;
                throw error;
            }
        }
    } catch (error) {
        logger.error('Failed to check and trigger PM thresholds', {
            error,
            companyId: actor.companyId,
            actorId: actor.id,
            partId,
        });
        throw error;
    }

    throw new PMThresholdError(409, 'PM_TRIGGER_CONFLICT', 'PM trigger could not be completed');
}
