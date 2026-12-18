import { LogAction, MaintenanceStatus, NotificationType, Prisma, UserRole } from '@prisma/client';
import { TenantPrismaClient } from '../config/tenantPrisma';
import { getRoleCapabilities } from '../config/rbac';
import { BusinessRuleError, OptimisticLockError } from './workOrderService';
import { getAccessibleFacilityIds, isTenantAdmin } from './facilityScopeService';
import { notifyMobileRecordChanged } from './mobileDeliveryNotifier';

// ─── Types ─────────────────────────────────────────────────────────────

export interface CreateMaintenanceInput {
    partId: string;
    performedDate: string;
    performedTime?: string;
    workDescription: string;
    notes?: string;
    maintenanceTypeId?: string;
    runningHoursReading?: number;
}

export interface UpdateMaintenanceInput {
    workDescription?: string;
    notes?: string;
    performedDate?: string;
    performedTime?: string;
    maintenanceTypeId?: string;
}

export interface ReviewMaintenanceInput {
    status: 'APPROVED' | 'REJECTED';
    reviewComment?: string;
}

export interface ReviewWorkOrderPrecondition {
    workOrderId: string;
    expectedVersion: number;
    expectedAssignedToId: string | null;
    expectedStatus: string;
}

export type ReviewMaintenanceAuthorizationPolicy = 'MAINTENANCE_RANK' | 'WORK_ORDER_RBAC';

export interface ReviewMaintenanceTransactionOptions {
    authorizationPolicy: ReviewMaintenanceAuthorizationPolicy;
    workOrderPrecondition?: ReviewWorkOrderPrecondition;
}

interface UserContext {
    id: string;
    companyId: string;
    role: UserRole;
    name: string;
    rank?: { canApprove?: boolean } | null;
}

// ─── Standard includes ─────────────────────────────────────────────────

const RECORD_INCLUDE = {
    part: {
        include: {
            system: { include: { facility: { select: { id: true, name: true } } } }
        }
    },
    maintenanceType: { select: { id: true, name: true, color: true } },
    performedBy: { select: { id: true, name: true, rank: true } },
    approvedBy: { select: { id: true, name: true } },
    documents: true,
    photos: true
};

function scopedMaintenanceRecordWhere(
    id: string,
    companyId: string,
    accessibleFacilityIds: string[] | null,
) {
    return {
        id,
        companyId,
        part: {
            deletedAt: null,
            system: {
                deletedAt: null,
                ...(accessibleFacilityIds !== null
                    ? { facilityId: { in: accessibleFacilityIds } }
                    : {}),
                facility: { deletedAt: null, isActive: true },
            },
        },
    };
}

async function assertMaintenanceTypeScope(
    db: TenantPrismaClient,
    maintenanceTypeId: string | undefined,
    companyId: string,
): Promise<void> {
    if (!maintenanceTypeId) return;
    const maintenanceType = await db.maintenanceType.findFirst({
        where: { id: maintenanceTypeId, companyId },
        select: { id: true },
    });
    if (!maintenanceType) throw new BusinessRuleError('Maintenance type not found');
}

/** Resolve the active facility that owns a part through the canonical parent graph. */
async function resolveMaintenanceFacility(
    db: TenantPrismaClient,
    partId: string,
    companyId: string,
) {
    return db.facility.findFirst({
        where: {
            companyId,
            isActive: true,
            deletedAt: null,
            systems: {
                some: {
                    companyId,
                    deletedAt: null,
                    parts: { some: { id: partId, companyId, deletedAt: null } },
                },
            },
        },
        select: { id: true, name: true },
    });
}

/**
 * Lock and revalidate the actor boundary inside a mutation transaction.
 * The preflight facility list is intentionally not trusted after this point:
 * role deactivation, role changes, and assignment revocation all fail closed.
 */
async function assertLiveMaintenanceActorScope(
    tx: TenantPrismaClient,
    user: UserContext,
    facilityId: string,
): Promise<void> {
    if (typeof (tx as any).$queryRaw === 'function') {
        await (tx as any).$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${user.id} AND "companyId" = ${user.companyId} FOR UPDATE`;
        await (tx as any).$queryRaw`SELECT "id" FROM "facilities" WHERE "id" = ${facilityId} AND "companyId" = ${user.companyId} FOR UPDATE`;
        if (!isTenantAdmin(user.role)) {
            await (tx as any).$queryRaw`SELECT "id" FROM "facility_assignments" WHERE "userId" = ${user.id} AND "facilityId" = ${facilityId} AND "companyId" = ${user.companyId} FOR UPDATE`;
        }
    }

    const liveActor = await (tx as any).user.findFirst({
        where: { id: user.id, companyId: user.companyId, isActive: true, deletedAt: null },
        select: { id: true, role: true },
    });
    if (!liveActor || liveActor.role !== user.role) {
        throw new BusinessRuleError('No access to this facility');
    }

    if (!isTenantAdmin(user.role)) {
        const assignment = await (tx as any).facilityAssignment.findFirst({
            where: { userId: user.id, facilityId, companyId: user.companyId },
            select: { id: true },
        });
        if (!assignment) throw new BusinessRuleError('No access to this facility');
    }
}

/**
 * Lock a part row after its facility lock so a concurrent move cannot bypass the live scope.
 * NO KEY UPDATE still serialises with every writer of the part row, but not with the key-share
 * lock an insert of a child row (reading log, record) takes, which deadlocked with an approval.
 */
async function lockMaintenancePart(
    tx: TenantPrismaClient,
    partId: string,
    companyId: string,
): Promise<void> {
    if (typeof (tx as any).$queryRaw !== 'function') return;
    await tx.$queryRaw`SELECT "id" FROM "parts" WHERE "id" = ${partId} AND "companyId" = ${companyId} FOR NO KEY UPDATE`;
}

/** Lock a maintenance record row before checking owner/status and mutating it. */
async function lockMaintenanceRecord(
    tx: TenantPrismaClient,
    recordId: string,
    companyId: string,
): Promise<void> {
    if (typeof (tx as any).$queryRaw !== 'function') return;
    await (tx as any).$queryRaw`SELECT "id" FROM "maintenance_records" WHERE "id" = ${recordId} AND "companyId" = ${companyId} FOR UPDATE`;
}

/**
 * Maintenance intervals are elapsed-day contracts, not calendar-month rules.
 * UTC arithmetic keeps the stored instant stable across host timezones and DST.
 */
export function calculateNextMaintenanceDate(performedDate: Date, intervalDays: number): Date {
    const nextDate = new Date(performedDate.getTime());
    nextDate.setUTCDate(nextDate.getUTCDate() + intervalDays);
    return nextDate;
}

// ─── Service ───────────────────────────────────────────────────────────

/**
 * Create a new maintenance record.
 * The target part must belong to an active facility visible to the actor.
 */
export async function createMaintenanceRecord(
    db: TenantPrismaClient,
    input: CreateMaintenanceInput,
    user: UserContext
) {
    const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);

    // Resolve the active component through its authorization parents. A missing,
    // deleted, foreign-tenant, or inaccessible parent is deliberately identical.
    const part = await db.part.findFirst({
        where: {
            id: input.partId,
            deletedAt: null,
            system: {
                deletedAt: null,
                ...(accessibleFacilityIds !== null
                    ? { facilityId: { in: accessibleFacilityIds } }
                    : {}),
                facility: { deletedAt: null, isActive: true },
            },
        }
    });

    if (!part) {
        throw new BusinessRuleError('Part not found');
    }

    return db.$transaction(async (tx: any) => {
        // Resolve the parent again after the transaction begins. The preflight
        // result above is only a fast-fail check and must not authorize a stale
        // facility assignment or a part that moved during the request.
        const facility = await resolveMaintenanceFacility(tx, input.partId, user.companyId);
        if (!facility) throw new BusinessRuleError('Part not found');
        await assertLiveMaintenanceActorScope(tx, user, facility.id);
        await lockMaintenancePart(tx, input.partId, user.companyId);

        const livePart = await tx.part.findFirst({
            where: {
                id: input.partId,
                companyId: user.companyId,
                deletedAt: null,
                system: {
                    companyId: user.companyId,
                    deletedAt: null,
                    facilityId: facility.id,
                    facility: { id: facility.id, companyId: user.companyId, deletedAt: null, isActive: true },
                },
            },
        });
        if (!livePart) throw new BusinessRuleError('Part not found');

        await assertMaintenanceTypeScope(tx, input.maintenanceTypeId, user.companyId);
        const performer = await tx.user.findFirst({ where: { id: user.id }, select: { name: true } });
        // V7.2 snapshot columns — Prisma client regenerated after migration is applied.
        const v72Snapshots: any = { performedByNameSnapshot: performer?.name ?? null };

        return tx.maintenanceRecord.create({
            data: {
                partId: input.partId,
                performedDate: new Date(input.performedDate),
                performedTime: input.performedTime,
                workDescription: input.workDescription,
                notes: input.notes,
                maintenanceTypeId: input.maintenanceTypeId || null,
                runningHoursReading: input.runningHoursReading ?? null,
                performedById: user.id,
                status: MaintenanceStatus.PENDING,
                companyId: user.companyId,
                ...v72Snapshots
            },
            include: RECORD_INCLUDE
        });
    });
}

/**
 * Update a maintenance record.
 * - Owner-only (or ADMIN)
 * - Only PENDING records can be edited
 * - 24-hour edit window for non-admins
 */
export async function updateMaintenanceRecord(
    db: TenantPrismaClient,
    id: string,
    input: UpdateMaintenanceInput,
    user: UserContext
) {
    const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);
    const record = await db.maintenanceRecord.findFirst({
        where: scopedMaintenanceRecordWhere(id, user.companyId, accessibleFacilityIds),
    });

    if (!record) {
        throw new BusinessRuleError('Record not found');
    }

    const facility = await resolveMaintenanceFacility(db, record.partId, user.companyId);
    if (!facility) throw new BusinessRuleError('Record not found');

    return db.$transaction(async (tx: any) => {
        await assertLiveMaintenanceActorScope(tx, user, facility.id);
        await lockMaintenanceRecord(tx, id, user.companyId);
        await lockMaintenancePart(tx, record.partId, user.companyId);

        const liveRecord = await tx.maintenanceRecord.findFirst({
            where: {
                id,
                companyId: user.companyId,
                part: {
                    deletedAt: null,
                    system: {
                        companyId: user.companyId,
                        deletedAt: null,
                        facilityId: facility.id,
                        facility: { id: facility.id, companyId: user.companyId, deletedAt: null, isActive: true },
                    },
                },
            },
        });
        if (!liveRecord) throw new BusinessRuleError('Record not found');
        if (liveRecord.performedById !== user.id && !isTenantAdmin(user.role)) {
            throw new BusinessRuleError('Cannot edit this record');
        }
        if (liveRecord.status !== MaintenanceStatus.PENDING) {
            throw new BusinessRuleError('Cannot edit a reviewed record');
        }

        // 24-hour edit window for non-admins is evaluated against the locked row.
        if (!isTenantAdmin(user.role)) {
            const hoursSinceCreation = (Date.now() - liveRecord.createdAt.getTime()) / (1000 * 60 * 60);
            if (hoursSinceCreation > 24) {
                throw new BusinessRuleError('Edit window has expired (24 hours)');
            }
        }

        await assertMaintenanceTypeScope(tx, input.maintenanceTypeId, user.companyId);

        const updateData: any = {};
        if (input.workDescription !== undefined) updateData.workDescription = input.workDescription;
        if (input.notes !== undefined) updateData.notes = input.notes;
        if (input.performedDate !== undefined) updateData.performedDate = new Date(input.performedDate);
        if (input.performedTime !== undefined) updateData.performedTime = input.performedTime;
        if (input.maintenanceTypeId !== undefined) updateData.maintenanceTypeId = input.maintenanceTypeId;

        return tx.maintenanceRecord.update({
            where: { id },
            data: updateData,
            include: RECORD_INCLUDE,
        });
    });
}

/**
 * Review (approve/reject) a maintenance record.
 * 
 * CRITICAL: On APPROVED, also updates Part.lastMaintenanceDate / nextMaintenanceDate.
 * Both writes are wrapped in a SINGLE TRANSACTION to prevent inconsistency.
 * Part.version is checked for optimistic locking.
 */
function hasMaintenanceReviewRights(
    role: UserRole,
    rank: { canApprove?: boolean } | null | undefined,
    policy: ReviewMaintenanceAuthorizationPolicy,
): boolean {
    // Web rule: tenant admin or a rank with canApprove. The mobile (work-order RBAC) policy
    // keeps its role floor on top, so mobile never approves what web would refuse.
    const webRule = isTenantAdmin(role) || rank?.canApprove === true;
    return policy === 'WORK_ORDER_RBAC'
        ? getRoleCapabilities(role).canApproveWorkOrders && webRule
        : webRule;
}

export async function reviewMaintenanceRecordInTransaction(
    tx: TenantPrismaClient,
    id: string,
    input: ReviewMaintenanceInput,
    user: UserContext,
    options: ReviewMaintenanceTransactionOptions,
) {
    if (!hasMaintenanceReviewRights(user.role, user.rank, options.authorizationPolicy)) {
        throw new BusinessRuleError('No approval rights');
    }

    const accessibleFacilityIds = await getAccessibleFacilityIds(tx, user);
    const existing = await tx.maintenanceRecord.findFirst({
        where: scopedMaintenanceRecordWhere(id, user.companyId, accessibleFacilityIds),
        include: { part: true, workOrder: { select: { id: true } } }
    });
    if (!existing) {
        throw new BusinessRuleError('Record not found');
    }
    if (existing.status !== MaintenanceStatus.PENDING) {
        throw new BusinessRuleError('Record has already been reviewed');
    }

    const workOrderPrecondition = options.workOrderPrecondition;
        const facility = await tx.facility.findFirst({
            where: {
                companyId: user.companyId,
                isActive: true,
                deletedAt: null,
                systems: {
                    some: {
                        deletedAt: null,
                        parts: { some: { id: existing.partId, companyId: user.companyId, deletedAt: null } },
                    },
                },
            },
            select: { id: true, name: true },
        });
        if (!facility) throw new BusinessRuleError('Record not found');

        if (typeof tx.$queryRaw === 'function') {
            await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${user.id} AND "companyId" = ${user.companyId} FOR UPDATE`;
            await tx.$queryRaw`SELECT "id" FROM "facilities" WHERE "id" = ${facility.id} AND "companyId" = ${user.companyId} FOR UPDATE`;
            if (!isTenantAdmin(user.role)) {
                await tx.$queryRaw`SELECT "id" FROM "facility_assignments" WHERE "userId" = ${user.id} AND "facilityId" = ${facility.id} AND "companyId" = ${user.companyId} FOR UPDATE`;
            }
        }

        if (!isTenantAdmin(user.role)) {
            const assignment = await tx.facilityAssignment.findFirst({
                where: { userId: user.id, facilityId: facility.id, companyId: user.companyId },
                select: { id: true },
            });
            if (!assignment) throw new BusinessRuleError('No approval rights');
        }

        const approver = await tx.user.findFirst({
            where: { id: user.id, companyId: user.companyId, isActive: true, deletedAt: null },
            select: { id: true, name: true, role: true, rank: { select: { canApprove: true } } },
        });
        if (!approver) throw new BusinessRuleError('No approval rights');
        if (approver.role !== user.role
            || !hasMaintenanceReviewRights(approver.role, approver.rank, options.authorizationPolicy)) {
            throw new BusinessRuleError('No approval rights');
        }

        if (workOrderPrecondition) {
            if (existing.workOrder?.id !== workOrderPrecondition.workOrderId) {
                throw new OptimisticLockError('Work order changed before review; refresh and retry.');
            }
            const lockedRows = await tx.$queryRaw`
                SELECT "id", "version", "assignedToId", "status", "maintenanceRecordId"
                FROM "work_orders"
                WHERE "id" = ${workOrderPrecondition.workOrderId}
                  AND "companyId" = ${user.companyId}
                  AND "facilityId" = ${facility.id}
                  AND "deletedAt" IS NULL
                FOR UPDATE
            ` as Array<{
                id: string;
                version: number;
                assignedToId: string | null;
                status: string;
                maintenanceRecordId: string | null;
            }>;
            const locked = lockedRows[0];
            if (
                lockedRows.length !== 1
                || locked.id !== workOrderPrecondition.workOrderId
                || locked.version !== workOrderPrecondition.expectedVersion
                || locked.assignedToId !== workOrderPrecondition.expectedAssignedToId
                || locked.status !== workOrderPrecondition.expectedStatus
                || locked.maintenanceRecordId !== id
            ) {
                throw new OptimisticLockError('Work order changed before review; refresh and retry.');
            }
        }

        const reviewUpdate = await tx.maintenanceRecord.updateMany({
            where: { id, companyId: user.companyId, status: MaintenanceStatus.PENDING },
            data: {
                status: input.status as MaintenanceStatus,
                reviewComment: input.reviewComment,
                approvedById: user.id,
                approvedByNameSnapshot: approver.name,
                approvedAt: new Date()
            }
        });
        if (reviewUpdate.count !== 1) {
            throw new OptimisticLockError('Maintenance record was already reviewed; refresh and retry.');
        }

        // Same transaction as the review, so the work-order history cannot diverge from it.
        if (existing.workOrder) {
            await tx.workOrderAudit.create({
                data: {
                    workOrderId: existing.workOrder.id,
                    companyId: user.companyId,
                    action: 'APPROVAL',
                    oldValue: MaintenanceStatus.PENDING,
                    newValue: input.status,
                    reason: input.reviewComment ?? null,
                    changedById: approver.id,
                    changedByNameSnapshot: approver.name,
                    metadata: { maintenanceRecordId: id },
                },
            });
        }

        if (input.status === 'APPROVED') {
            // Decide on a locked, fresh row: the include above was read before any lock. Lock order
            // matches update/delete: user, facility, assignment, (work order), record, then part.
            await lockMaintenancePart(tx, existing.partId, user.companyId);
            const part = await tx.part.findFirst({
                where: { id: existing.partId, companyId: user.companyId, deletedAt: null },
            });
            if (!part) {
                throw new OptimisticLockError('Part was modified by another user during approval. Please try again.');
            }
            const hoursReading = part.runningHoursEnabled ? existing.runningHoursReading : null;
            // The record's date orders maintenance. An older record (e.g. offline work synced late)
            // joins the history and leaves the schedule alone; otherwise it is the latest
            // maintenance and its reading wins, even a lower one (repairs a typo or a new meter).
            const lastDate = part.lastMaintenanceDate?.getTime() ?? null;
            const performed = existing.performedDate.getTime();
            if (lastDate === null || performed >= lastDate) {
                const nextDate = calculateNextMaintenanceDate(
                    existing.performedDate,
                    part.maintenanceIntervalDays,
                );
                const partUpdateData: Prisma.PartUpdateManyMutationInput = {
                    lastMaintenanceDate: existing.performedDate,
                    nextMaintenanceDate: nextDate,
                    version: { increment: 1 }
                };
                // Same day with a lower reading: the date is unchanged, so a tie cannot move hours back.
                const sameDayLower = performed === lastDate && part.lastMaintenanceHours !== null
                    && hoursReading !== null && hoursReading < part.lastMaintenanceHours;
                if (hoursReading !== null && !sameDayLower) {
                    partUpdateData.lastMaintenanceHours = hoursReading;
                    if (part.maintenanceIntervalHours) {
                        partUpdateData.nextMaintenanceHours = hoursReading + part.maintenanceIntervalHours;
                    }
                }

                const updateResult = await tx.part.updateMany({
                    where: {
                        id: existing.partId,
                        companyId: user.companyId,
                        deletedAt: null,
                        version: part.version
                    },
                    data: partUpdateData
                });
                if (updateResult.count === 0) {
                    throw new OptimisticLockError(
                        'Part was modified by another user during approval. Please try again.'
                    );
                }
            }
            if (hoursReading !== null) {
                // The counter never goes down on approval; a higher reading raises it and is logged like any reading.
                const raised = await tx.part.updateMany({
                    where: { id: existing.partId, companyId: user.companyId, currentRunningHours: { lt: hoursReading } },
                    data: { currentRunningHours: hoursReading },
                });
                if (raised.count === 1) {
                    await tx.runningHoursLog.create({
                        data: {
                            reading: hoursReading,
                            notes: null,
                            partId: existing.partId,
                            recordedById: existing.performedById,
                            recordedByNameSnapshot: existing.performedByNameSnapshot ?? null,
                            companyId: user.companyId,
                        },
                    });
                }
            }

            // BOM is a planning/suggestion artifact only. Inventory consumption is
            // deliberately owned by an explicit work-order material command. A
            // maintenance approval must never mutate stock implicitly: that made
            // the same physical part get deducted twice when a work order was
            // linked, and made unlinked approvals impossible to audit or retry.
        }

        if (input.status === 'REJECTED') {
            const part = existing.part;
            if (part.lastMaintenanceDate) {
                const correctedNextDate = calculateNextMaintenanceDate(
                    part.lastMaintenanceDate,
                    part.maintenanceIntervalDays,
                );
                const rejectedPartUpdate = await tx.part.updateMany({
                    where: {
                        id: existing.partId,
                        companyId: user.companyId,
                        deletedAt: null,
                        version: (part as any).version
                    },
                    data: {
                        nextMaintenanceDate: correctedNextDate,
                        version: { increment: 1 }
                    }
                });
                if (rejectedPartUpdate.count !== 1) {
                    throw new OptimisticLockError('Part was modified by another user during review. Please try again.');
                }
            }
        }

        if (existing.performedById) await tx.notification.create({
            data: {
                type: input.status === 'APPROVED'
                    ? NotificationType.MAINTENANCE_APPROVED
                    : NotificationType.MAINTENANCE_REJECTED,
                title: `${input.status === 'APPROVED' ? 'Approved' : 'Rejected'}: ${existing.part.name}`,
                message: `${existing.part.name} maintenance record ${input.status.toLowerCase()} by ${approver.name}`,
                metadata: {
                    maintenanceRecordId: id,
                    partName: existing.part.name,
                    facilityName: facility.name,
                    status: input.status,
                    i18nKey: input.status === 'APPROVED'
                        ? 'notifications.events.maintenanceApproved'
                        : 'notifications.events.maintenanceRejected',
                    i18nParams: { part: existing.part.name, reviewer: approver.name },
                },
                userId: existing.performedById,
                companyId: user.companyId,
            },
        });
        await tx.activityLog.create({
            data: {
                action: LogAction.UPDATE,
                entityType: 'MaintenanceRecord',
                entityId: id,
                description: `Maintenance record ${input.status.toLowerCase()}`,
                metadata: { status: input.status, facilityId: facility.id },
                userId: approver.id,
                userNameSnapshot: approver.name,
                companyId: user.companyId,
            },
        });
        const reviewed = await tx.maintenanceRecord.findFirst({
            where: { id, companyId: user.companyId },
            include: RECORD_INCLUDE,
        });
        if (!reviewed) throw new OptimisticLockError('Maintenance record changed during review; refresh and retry.');
        return reviewed;
}

export async function reviewMaintenanceRecord(
    db: TenantPrismaClient,
    id: string,
    input: ReviewMaintenanceInput,
    user: UserContext,
    workOrderPrecondition?: ReviewWorkOrderPrecondition,
) {
    const reviewed = await db.$transaction((transaction) => reviewMaintenanceRecordInTransaction(
        transaction as unknown as TenantPrismaClient,
        id,
        input,
        user,
        {
            authorizationPolicy: 'MAINTENANCE_RANK',
            ...(workOrderPrecondition ? { workOrderPrecondition } : {}),
        },
    ));
    notifyMobileMaintenanceReviewed(reviewed, user);
    return reviewed;
}

/** Post-commit, best effort: tell the performer's phone their record was reviewed. */
export function notifyMobileMaintenanceReviewed(
    reviewed: { performedById: string | null; part?: { system?: { facilityId?: string | null } | null } | null },
    reviewer: { id: string; companyId: string },
): void {
    notifyMobileRecordChanged({
        companyId: reviewer.companyId,
        facilityId: reviewed.part?.system?.facilityId,
        userIds: [reviewed.performedById],
        actorId: reviewer.id,
    });
}

/**
 * Delete a maintenance record.
 * - Owner-only (or ADMIN)
 * - Cannot delete APPROVED records unless SUPER_ADMIN
 */
export async function deleteMaintenanceRecord(
    db: TenantPrismaClient,
    id: string,
    user: UserContext
) {
    const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);
    const record = await db.maintenanceRecord.findFirst({
        where: scopedMaintenanceRecordWhere(id, user.companyId, accessibleFacilityIds),
    });

    if (!record) {
        throw new BusinessRuleError('Record not found');
    }

    const facility = await resolveMaintenanceFacility(db, record.partId, user.companyId);
    if (!facility) throw new BusinessRuleError('Record not found');

    await db.$transaction(async (tx: any) => {
        await assertLiveMaintenanceActorScope(tx, user, facility.id);
        await lockMaintenanceRecord(tx, id, user.companyId);
        await lockMaintenancePart(tx, record.partId, user.companyId);

        const liveRecord = await tx.maintenanceRecord.findFirst({
            where: {
                id,
                companyId: user.companyId,
                part: {
                    deletedAt: null,
                    system: {
                        companyId: user.companyId,
                        deletedAt: null,
                        facilityId: facility.id,
                        facility: { id: facility.id, companyId: user.companyId, deletedAt: null, isActive: true },
                    },
                },
            },
        });
        if (!liveRecord) throw new BusinessRuleError('Record not found');
        if (liveRecord.performedById !== user.id && !isTenantAdmin(user.role)) {
            throw new BusinessRuleError('Cannot delete this record');
        }
        // Approved maintenance history is the evidentiary record; only SUPER_ADMIN may remove it.
        if (liveRecord.status === MaintenanceStatus.APPROVED && user.role !== UserRole.SUPER_ADMIN) {
            throw new BusinessRuleError('Cannot delete approved record');
        }

        await tx.maintenanceRecord.delete({ where: { id } });
    });
}
