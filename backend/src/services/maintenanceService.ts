import { MaintenanceStatus, UserRole, StockMovementType } from '@prisma/client';
import { TenantPrismaClient } from '../config/tenantPrisma';
import { notifyMaintenanceReview } from '../utils/notifications';
import logger from '../config/logger';
import { BusinessRuleError, OptimisticLockError } from './workOrderService';
import { getAccessibleFacilityIds } from './facilityScopeService';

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
    // Check approval rights
    const hasApprovalRights =
        user.role === UserRole.ADMIN ||
        (user.rank && user.rank.canApprove === true);

    if (!hasApprovalRights) {
        throw new BusinessRuleError('No approval rights');
    }

    const existing = await db.maintenanceRecord.findFirst({
        where: { id },
        include: { part: true }
    });

    if (!existing) {
        throw new BusinessRuleError('Record not found');
    }

    if (existing.status !== MaintenanceStatus.PENDING) {
        throw new BusinessRuleError('Record has already been reviewed');
    }

    // Atomic transaction: update record + update part dates
    const result = await db.$transaction(async (tx: any) => {
        // Update maintenance record
        const approver = await tx.user.findFirst({ where: { id: user.id }, select: { name: true } });

        const record = await tx.maintenanceRecord.update({
            where: { id },
            data: {
                status: input.status as MaintenanceStatus,
                reviewComment: input.reviewComment,
                approvedById: user.id,
                approvedByNameSnapshot: approver?.name ?? null,
                approvedAt: new Date()
            },
            include: RECORD_INCLUDE
        });

        // Update part dates on APPROVED
        if (input.status === 'APPROVED') {
            const part = existing.part;
            const nextDate = new Date(existing.performedDate);
            nextDate.setDate(nextDate.getDate() + part.maintenanceIntervalDays);

            // Build update data for Part
            const partUpdateData: any = {
                lastMaintenanceDate: existing.performedDate,
                nextMaintenanceDate: nextDate,
                version: { increment: 1 }
            };

            // Running Hours: update hours-based fields if reading was provided
            if (part.runningHoursEnabled && (record as any).runningHoursReading != null) {
                const hoursReading = (record as any).runningHoursReading as number;
                partUpdateData.currentRunningHours = hoursReading;
                partUpdateData.lastMaintenanceHours = hoursReading;

                if (part.maintenanceIntervalHours) {
                    partUpdateData.nextMaintenanceHours = hoursReading + part.maintenanceIntervalHours;
                }
            }

            // Optimistic lock on Part version
            const updateResult = await tx.part.updateMany({
                where: {
                    id: existing.partId,
                    version: (part as any).version // Only update if version matches
                },
                data: partUpdateData
            });

            if (updateResult.count === 0) {
                throw new OptimisticLockError(
                    'Part was modified by another user during approval. Please try again.'
                );
            }

            // ─── BOM Auto Stock Deduction ──────────────────────────────
            // When maintenance is approved, auto-deduct all BOM items from inventory
            const bomEntries = await tx.billOfMaterial.findMany({
                where: { partId: existing.partId },
                include: { inventoryItem: true }
            });

            for (const bom of bomEntries) {
                const item = bom.inventoryItem;
                if (!item || item.deletedAt) continue;

                const newStock = item.currentStock - bom.quantity;

                // Create OUT movement — allow negative stock to surface actual shortage
                await tx.stockMovement.create({
                    data: {
                        type: StockMovementType.OUT,
                        quantity: bom.quantity,
                        previousStock: item.currentStock,
                        newStock,
                        reason: `Maintenance approval - ${part.name} (BOM auto-deduction)`,
                        inventoryItemId: item.id,
                        maintenanceRecordId: id,
                        performedById: user.id,
                        companyId: user.companyId
                    }
                });

                // Update inventory stock — negative value = shortage
                await tx.inventoryItem.update({
                    where: { id: item.id },
                    data: {
                        currentStock: newStock,
                        version: { increment: 1 }
                    }
                });

                // Log shortage warning
                if (newStock < 0) {
                    logger.warn('BOM deduction caused stock shortage', {
                        inventoryItemId: item.id,
                        name: item.name,
                        shortage: Math.abs(newStock),
                        minimumStock: item.minimumStock
                    });
                } else if (newStock < item.minimumStock) {
                    logger.warn('BOM deduction caused low stock', {
                        inventoryItemId: item.id,
                        name: item.name,
                        newStock,
                        minimumStock: item.minimumStock
                    });
                }
            }
        }

        // On REJECTED, recalculate nextMaintenanceDate based on lastMaintenanceDate
        // This rolls back any incorrect date assumptions
        if (input.status === 'REJECTED') {
            const part = existing.part;
            // Recalculate from the last approved maintenance date
            if (part.lastMaintenanceDate) {
                const correctedNextDate = new Date(part.lastMaintenanceDate);
                correctedNextDate.setDate(correctedNextDate.getDate() + part.maintenanceIntervalDays);

                await tx.part.updateMany({
                    where: {
                        id: existing.partId,
                        version: (part as any).version
                    },
                    data: {
                        nextMaintenanceDate: correctedNextDate,
                        version: { increment: 1 }
                    }
                });
            }
        }

        return record;
    });

    // Notification (fire-and-forget, outside transaction)
    try {
        await notifyMaintenanceReview(id, input.status, user.name);
    } catch (notifErr) {
        logger.error('Failed to send review notification', { error: notifErr });
    }

    // BOM low stock notifications (fire-and-forget, after approval)
    if (input.status === 'APPROVED') {
        sendBomLowStockNotifications(db, existing.partId, user.companyId)
            .catch(e => logger.error('Failed to send BOM low stock notifications', { error: e }));
    }

    return result;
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

/**
 * Send low stock notifications for BOM items that fell below minimum after deduction.
 */
async function sendBomLowStockNotifications(
    db: TenantPrismaClient,
    partId: string,
    companyId: string
): Promise<void> {
    const bomEntries = await db.billOfMaterial.findMany({
        where: { partId },
        include: { inventoryItem: true, part: { select: { name: true } } }
    });

    const lowStockItems = bomEntries.filter(
        bom => bom.inventoryItem && !bom.inventoryItem.deletedAt &&
               bom.inventoryItem.currentStock <= bom.inventoryItem.minimumStock
    );

    if (lowStockItems.length === 0) return;

    const admins = await db.user.findMany({
        where: { role: UserRole.ADMIN, isActive: true }
    });

    if (admins.length === 0) return;

    const notifications = lowStockItems.flatMap(bom =>
        admins.map(admin => ({
            type: 'LOW_STOCK' as any,
            title: 'Low Stock Alert (BOM)',
            message: `${bom.inventoryItem.name} stock level dropped below minimum after maintenance (Current: ${bom.inventoryItem.currentStock}, Minimum: ${bom.inventoryItem.minimumStock}). Part: ${bom.part.name}`,
            userId: admin.id,
            companyId
        }))
    );

    await db.notification.createMany({ data: notifications });
}
