import { StockMovementType, UserRole } from '@prisma/client';
import { TenantPrismaClient } from '../config/tenantPrisma';
import logger from '../config/logger';
import { BusinessRuleError, OptimisticLockError } from './workOrderService';

// ─── Types ─────────────────────────────────────────────────────────────

export interface CreateInventoryItemInput {
    name: string;
    partNumber?: string;
    description?: string;
    unit?: string;
    currentStock?: number;
    minimumStock?: number;
    location?: string;
    supplierId?: string;
}

export interface StockMovementInput {
    type: StockMovementType;
    quantity: number;
    reason?: string;
    maintenanceRecordId?: string;
    workOrderId?: string;
    expectedVersion: number; // Required for optimistic locking
}

// ─── Service ───────────────────────────────────────────────────────────

const ITEM_INCLUDE = {
    supplier: { select: { id: true, name: true } }
};

/**
 * Create a new inventory item.
 * If initialStock > 0, creates an IN movement in the same transaction.
 */
export async function createInventoryItem(
    db: TenantPrismaClient,
    input: CreateInventoryItemInput,
    user: { id: string; companyId: string }
) {
    const initialStock = input.currentStock || 0;

    // Transaction: create item + initial movement if stock > 0
    const result = await db.$transaction(async (tx: any) => {
        // Snapshot supplier name if supplierId provided
        const supplierName = input.supplierId
            ? (await tx.supplier.findFirst({ where: { id: input.supplierId }, select: { name: true } }))?.name ?? null
            : null;

        const performer = await tx.user.findFirst({ where: { id: user.id }, select: { name: true } });

        const item = await tx.inventoryItem.create({
            data: {
                name: input.name,
                partNumber: input.partNumber,
                description: input.description,
                unit: input.unit || 'adet',
                currentStock: initialStock,
                minimumStock: input.minimumStock || 0,
                location: input.location,
                supplierId: input.supplierId,
                supplierNameSnapshot: supplierName,
                companyId: user.companyId
            },
            include: ITEM_INCLUDE
        });

        if (initialStock > 0) {
            await tx.stockMovement.create({
                data: {
                    type: StockMovementType.IN,
                    quantity: initialStock,
                    previousStock: 0,
                    newStock: initialStock,
                    reason: 'Initial stock',
                    inventoryItemId: item.id,
                    performedById: user.id,
                    performedByNameSnapshot: performer?.name ?? null,
                    companyId: user.companyId
                }
            });
        }

        return item;
    });

    return result;
}

/**
 * Record a stock movement with optimistic locking.
 * 
 * The entire read-compute-write cycle happens inside a single transaction
 * with version checking to prevent lost updates (TOCTOU race).
 * 
 * @throws OptimisticLockError if item.version doesn't match expectedVersion
 * @throws BusinessRuleError if insufficient stock for OUT/TRANSFER
 */
export async function recordStockMovement(
    db: TenantPrismaClient,
    itemId: string,
    input: StockMovementInput,
    user: { id: string; companyId: string }
) {
    // Perform everything inside a transaction for atomicity
    const result = await db.$transaction(async (tx: any) => {
        // Read current item state (inside transaction)
        const item = await tx.inventoryItem.findFirst({
            where: { id: itemId, deletedAt: null }
        });

        if (!item) {
            throw new BusinessRuleError('Inventory item not found');
        }

        // Optimistic lock check
        if (input.expectedVersion !== item.version) {
            throw new OptimisticLockError(
                'Stock was modified by another user. Please refresh and try again.'
            );
        }

        // Calculate new stock
        let newStock = item.currentStock;
        switch (input.type) {
            case StockMovementType.IN:
                newStock += input.quantity;
                break;
            case StockMovementType.OUT:
                newStock -= input.quantity;
                if (newStock < 0) {
                    throw new BusinessRuleError('Insufficient stock');
                }
                break;
            case StockMovementType.TRANSFER:
                newStock -= input.quantity;
                if (newStock < 0) {
                    throw new BusinessRuleError('Insufficient stock for transfer');
                }
                break;
            case StockMovementType.ADJUSTMENT:
                newStock = input.quantity;
                break;
        }

        // Compare-and-swap the exact snapshot used above. A transaction alone
        // does not serialize two READ COMMITTED callers that read the same
        // version, so the version must be part of the write predicate.
        const stockUpdate = await tx.inventoryItem.updateMany({
            where: {
                id: item.id,
                deletedAt: null,
                version: input.expectedVersion,
            },
            data: {
                currentStock: newStock,
                version: { increment: 1 }
            }
        });

        if (stockUpdate.count !== 1) {
            throw new OptimisticLockError(
                'Stock was modified by another user. Please refresh and try again.'
            );
        }

        const performer = await tx.user.findFirst({ where: { id: user.id }, select: { name: true } });

        // Create the immutable ledger row only after winning the CAS. If this
        // insert fails, the enclosing transaction rolls the stock update back.
        const movement = await tx.stockMovement.create({
            data: {
                type: input.type,
                quantity: input.quantity,
                previousStock: item.currentStock,
                newStock,
                reason: input.reason,
                inventoryItemId: item.id,
                performedById: user.id,
                performedByNameSnapshot: performer?.name ?? null,
                maintenanceRecordId: input.maintenanceRecordId,
                workOrderId: input.workOrderId,
                companyId: user.companyId
            },
            include: {
                performedBy: { select: { id: true, name: true } }
            }
        });

        return { movement, item, newStock };
    });

    // Low stock notification (fire-and-forget, outside transaction)
    if (
        result.newStock <= result.item.minimumStock &&
        input.type !== StockMovementType.IN
    ) {
        checkLowStockNotification(db, result.item, result.newStock, user.companyId)
            .catch(e => logger.error('Failed to send low stock notification', { error: e }));
    }

    return result.movement;
}

/**
 * Send low stock notifications to all company admins.
 */
async function checkLowStockNotification(
    db: TenantPrismaClient,
    item: { id: string; name: string; minimumStock: number },
    currentStock: number,
    companyId: string
): Promise<void> {
    const admins = await db.user.findMany({
        where: { role: UserRole.ADMIN, isActive: true }
    });

    if (admins.length === 0) return;

    await db.notification.createMany({
        data: admins.map(admin => ({
            type: 'LOW_STOCK' as any,
            title: 'Low Stock Warning',
            message: `${item.name} stock level has dropped below minimum (Current: ${currentStock}, Minimum: ${item.minimumStock})`,
            userId: admin.id,
            companyId
        }))
    });
}
