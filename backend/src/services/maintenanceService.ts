import { LogAction, MaintenanceStatus, NotificationType, UserRole } from '@prisma/client';
import { TenantPrismaClient } from '../config/tenantPrisma';
import { BusinessRuleError, OptimisticLockError } from './workOrderService';
import { getAccessibleFacilityIds } from './facilityScopeService';
import { applyLinkedStockDelta } from './inventoryService';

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

    const performer = await db.user.findFirst({ where: { id: user.id }, select: { name: true } });
    // V7.2 snapshot columns — Prisma client regenerated after migration is applied.
    const v72Snapshots: any = { performedByNameSnapshot: performer?.name ?? null };

    const record = await db.maintenanceRecord.create({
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

    return record;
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
    const record = await db.maintenanceRecord.findFirst({
        where: { id }
    });

    if (!record) {
        throw new BusinessRuleError('Record not found');
    }

    if (record.performedById !== user.id && user.role !== UserRole.ADMIN) {
        throw new BusinessRuleError('Cannot edit this record');
    }

    if (record.status !== MaintenanceStatus.PENDING) {
        throw new BusinessRuleError('Cannot edit a reviewed record');
    }

    // 24-hour edit window for non-admins
    if (user.role !== UserRole.ADMIN) {
        const hoursSinceCreation = (Date.now() - record.createdAt.getTime()) / (1000 * 60 * 60);
        if (hoursSinceCreation > 24) {
            throw new BusinessRuleError('Edit window has expired (24 hours)');
        }
    }

    const updateData: any = {};
    if (input.workDescription !== undefined) updateData.workDescription = input.workDescription;
    if (input.notes !== undefined) updateData.notes = input.notes;
    if (input.performedDate !== undefined) updateData.performedDate = new Date(input.performedDate);
    if (input.performedTime !== undefined) updateData.performedTime = input.performedTime;
    if (input.maintenanceTypeId !== undefined) updateData.maintenanceTypeId = input.maintenanceTypeId;

    const updated = await db.maintenanceRecord.update({
        where: { id },
        data: updateData,
        include: RECORD_INCLUDE
    });

    return updated;
}

/**
 * Review (approve/reject) a maintenance record.
 * 
 * CRITICAL: On APPROVED, also updates Part.lastMaintenanceDate / nextMaintenanceDate.
 * Both writes are wrapped in a SINGLE TRANSACTION to prevent inconsistency.
 * Part.version is checked for optimistic locking.
 */
export async function reviewMaintenanceRecord(
    db: TenantPrismaClient,
    id: string,
    input: ReviewMaintenanceInput,
    user: UserContext
) {
    const hasApprovalRights =
        user.role === UserRole.ADMIN ||
        (user.rank && user.rank.canApprove === true);
    if (!hasApprovalRights) {
        throw new BusinessRuleError('No approval rights');
    }

    const existing = await db.maintenanceRecord.findFirst({
        where: { id, companyId: user.companyId },
        include: { part: true }
    });
    if (!existing) {
        throw new BusinessRuleError('Record not found');
    }
    if (existing.status !== MaintenanceStatus.PENDING) {
        throw new BusinessRuleError('Record has already been reviewed');
    }

    return db.$transaction(async (tx: any) => {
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

        const approver = await tx.user.findFirst({
            where: { id: user.id, companyId: user.companyId, isActive: true, deletedAt: null },
            select: { id: true, name: true },
        });
        if (!approver) throw new BusinessRuleError('No approval rights');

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

        if (input.status === 'APPROVED') {
            const part = existing.part;
            const nextDate = new Date(existing.performedDate);
            nextDate.setDate(nextDate.getDate() + part.maintenanceIntervalDays);
            const partUpdateData: any = {
                lastMaintenanceDate: existing.performedDate,
                nextMaintenanceDate: nextDate,
                version: { increment: 1 }
            };
            if (part.runningHoursEnabled && (existing as any).runningHoursReading != null) {
                const hoursReading = (existing as any).runningHoursReading as number;
                partUpdateData.currentRunningHours = hoursReading;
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
                    version: (part as any).version
                },
                data: partUpdateData
            });
            if (updateResult.count === 0) {
                throw new OptimisticLockError(
                    'Part was modified by another user during approval. Please try again.'
                );
            }

            const bomEntries = await tx.billOfMaterial.findMany({
                where: { partId: existing.partId, companyId: user.companyId },
                include: { inventoryItem: true }
            });
            const lowStockItems: Array<{ id: string; name: string; stock: number; minimum: number }> = [];
            for (const bom of bomEntries) {
                const item = bom.inventoryItem;
                if (!item || item.companyId !== user.companyId || item.facilityId !== facility.id || item.deletedAt) {
                    throw new BusinessRuleError('Inventory mapping unavailable for maintenance BOM');
                }
                const stock = await applyLinkedStockDelta(tx, {
                    companyId: user.companyId,
                    facilityId: facility.id,
                    itemId: item.id,
                    direction: 'OUT',
                    quantity: bom.quantity,
                    expectedVersion: item.version,
                    actor: { id: approver.id, name: approver.name },
                    reason: `Maintenance approval - ${part.name} (BOM auto-deduction)`,
                    parent: { maintenanceRecordId: id },
                });
                if (stock.newStock <= item.minimumStock) {
                    lowStockItems.push({ id: item.id, name: item.name, stock: stock.newStock, minimum: item.minimumStock });
                }
            }

            if (lowStockItems.length) {
                const admins = await tx.user.findMany({
                    where: {
                        companyId: user.companyId,
                        role: { in: [UserRole.ADMIN, UserRole.SUPER_ADMIN] },
                        isActive: true,
                        deletedAt: null,
                    },
                    select: { id: true },
                });
                if (admins.length) await tx.notification.createMany({
                    data: lowStockItems.flatMap(item => admins.map((admin: { id: string }) => ({
                        type: NotificationType.LOW_STOCK,
                        title: 'Low Stock Alert (BOM)',
                        message: `${item.name} stock level dropped below minimum after maintenance (Current: ${item.stock}, Minimum: ${item.minimum}). Part: ${part.name}`,
                        metadata: { inventoryItemId: item.id, facilityId: facility.id, maintenanceRecordId: id },
                        userId: admin.id,
                        companyId: user.companyId,
                    }))),
                });
            }
        }

        if (input.status === 'REJECTED') {
            const part = existing.part;
            if (part.lastMaintenanceDate) {
                const correctedNextDate = new Date(part.lastMaintenanceDate);
                correctedNextDate.setDate(correctedNextDate.getDate() + part.maintenanceIntervalDays);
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
    });
}

/**
 * Delete a maintenance record.
 * - Owner-only (or ADMIN)
 * - Cannot delete APPROVED records unless ADMIN
 */
export async function deleteMaintenanceRecord(
    db: TenantPrismaClient,
    id: string,
    user: UserContext
) {
    const record = await db.maintenanceRecord.findFirst({
        where: { id }
    });

    if (!record) {
        throw new BusinessRuleError('Record not found');
    }

    if (record.performedById !== user.id && user.role !== UserRole.ADMIN) {
        throw new BusinessRuleError('Cannot delete this record');
    }

    if (record.status === MaintenanceStatus.APPROVED && user.role !== UserRole.ADMIN) {
        throw new BusinessRuleError('Cannot delete approved record');
    }

    await db.maintenanceRecord.delete({ where: { id } });
}
