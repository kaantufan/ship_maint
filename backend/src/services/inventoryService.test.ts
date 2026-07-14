import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createInventoryItem, recordStockMovement } from './inventoryService';
import { BusinessRuleError, OptimisticLockError } from './workOrderService';

// Mock logger
vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

/**
 * Create a mock TenantPrismaClient with $transaction support.
 * The transaction callback receives the same mock, so `tx.xxx` calls hit our fakes.
 */
function createMockDb() {
    const db: any = {
        inventoryItem: {
            create: vi.fn().mockResolvedValue({}),
            findFirst: vi.fn().mockResolvedValue(null),
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        stockMovement: {
            create: vi.fn().mockResolvedValue({}),
        },
        user: {
            findMany: vi.fn().mockResolvedValue([]),
            findFirst: vi.fn().mockResolvedValue(null),
        },
        supplier: {
            findFirst: vi.fn().mockResolvedValue(null),
        },
        notification: {
            createMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        $transaction: vi.fn().mockImplementation(async (fn: any) => fn(db)),
    };
    return db;
}

const testUser = { id: 'user-1', companyId: 'company-1' };

describe('createInventoryItem', () => {
    let db: ReturnType<typeof createMockDb>;

    beforeEach(() => {
        db = createMockDb();
    });

    it('creates item with initial stock and movement', async () => {
        const createdItem = { id: 'inv-1', name: 'Bolt', currentStock: 50, version: 0 };
        db.inventoryItem.create.mockResolvedValue(createdItem);

        const result = await createInventoryItem(
            db,
            { name: 'Bolt', currentStock: 50, unit: 'adet' },
            testUser
        );

        expect(result).toEqual(createdItem);
        expect(db.inventoryItem.create).toHaveBeenCalled();
        // Initial stock > 0, so a movement should be created
        expect(db.stockMovement.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    type: 'IN',
                    quantity: 50,
                    previousStock: 0,
                    newStock: 50,
                }),
            })
        );
    });

    it('creates item without movement when stock is 0', async () => {
        const createdItem = { id: 'inv-1', name: 'Bolt', currentStock: 0, version: 0 };
        db.inventoryItem.create.mockResolvedValue(createdItem);

        await createInventoryItem(db, { name: 'Bolt', currentStock: 0 }, testUser);

        expect(db.stockMovement.create).not.toHaveBeenCalled();
    });
});

describe('recordStockMovement', () => {
    let db: ReturnType<typeof createMockDb>;

    beforeEach(() => {
        db = createMockDb();
    });

    it('records IN movement and increases stock', async () => {
        const item = { id: 'inv-1', name: 'Bolt', currentStock: 100, minimumStock: 10, version: 3 };
        db.inventoryItem.findFirst.mockResolvedValue(item);
        const createdMovement = { id: 'sm-1', type: 'IN', quantity: 20, previousStock: 100, newStock: 120 };
        db.stockMovement.create.mockResolvedValue(createdMovement);

        const result = await recordStockMovement(
            db, 'inv-1',
            { type: 'IN' as any, quantity: 20, expectedVersion: 3 },
            testUser
        );

        expect(result).toEqual(createdMovement);
        expect(db.inventoryItem.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: 'inv-1', deletedAt: null, version: 3 },
                data: expect.objectContaining({
                    currentStock: 120,
                    version: { increment: 1 },
                }),
            })
        );
    });

    it('records OUT movement and decreases stock', async () => {
        const item = { id: 'inv-1', name: 'Bolt', currentStock: 100, minimumStock: 10, version: 0 };
        db.inventoryItem.findFirst.mockResolvedValue(item);
        db.stockMovement.create.mockResolvedValue({ newStock: 80 });

        await recordStockMovement(
            db, 'inv-1',
            { type: 'OUT' as any, quantity: 20, expectedVersion: 0 },
            testUser
        );

        expect(db.inventoryItem.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: 'inv-1', deletedAt: null, version: 0 },
                data: expect.objectContaining({ currentStock: 80 }),
            })
        );
    });

    it('throws BusinessRuleError for insufficient OUT stock', async () => {
        const item = { id: 'inv-1', name: 'Bolt', currentStock: 5, minimumStock: 10, version: 0 };
        db.inventoryItem.findFirst.mockResolvedValue(item);

        await expect(
            recordStockMovement(
                db, 'inv-1',
                { type: 'OUT' as any, quantity: 20, expectedVersion: 0 },
                testUser
            )
        ).rejects.toThrow(BusinessRuleError);
    });

    it('throws BusinessRuleError for insufficient TRANSFER stock', async () => {
        const item = { id: 'inv-1', name: 'Bolt', currentStock: 3, minimumStock: 1, version: 0 };
        db.inventoryItem.findFirst.mockResolvedValue(item);

        await expect(
            recordStockMovement(
                db, 'inv-1',
                { type: 'TRANSFER' as any, quantity: 10, expectedVersion: 0 },
                testUser
            )
        ).rejects.toThrow('Insufficient stock');
    });

    it('handles ADJUSTMENT by setting exact quantity', async () => {
        const item = { id: 'inv-1', name: 'Bolt', currentStock: 100, minimumStock: 10, version: 1 };
        db.inventoryItem.findFirst.mockResolvedValue(item);
        db.stockMovement.create.mockResolvedValue({});

        await recordStockMovement(
            db, 'inv-1',
            { type: 'ADJUSTMENT' as any, quantity: 50, expectedVersion: 1 },
            testUser
        );

        expect(db.inventoryItem.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: 'inv-1', deletedAt: null, version: 1 },
                data: expect.objectContaining({ currentStock: 50 }),
            })
        );
    });

    it('throws OptimisticLockError on version mismatch', async () => {
        const item = { id: 'inv-1', name: 'Bolt', currentStock: 100, minimumStock: 10, version: 5 };
        db.inventoryItem.findFirst.mockResolvedValue(item);

        await expect(
            recordStockMovement(
                db, 'inv-1',
                { type: 'IN' as any, quantity: 10, expectedVersion: 3 }, // version mismatch!
                testUser
            )
        ).rejects.toThrow(OptimisticLockError);
    });

    it('rolls back the movement when the atomic version compare-and-swap loses a race', async () => {
        const item = { id: 'inv-1', name: 'Bolt', currentStock: 100, minimumStock: 10, version: 3 };
        db.inventoryItem.findFirst.mockResolvedValue(item);
        db.inventoryItem.updateMany.mockResolvedValue({ count: 0 });

        await expect(
            recordStockMovement(
                db, 'inv-1',
                { type: 'OUT' as any, quantity: 20, expectedVersion: 3 },
                testUser
            )
        ).rejects.toThrow(OptimisticLockError);

        expect(db.inventoryItem.updateMany).toHaveBeenCalledWith({
            where: { id: 'inv-1', deletedAt: null, version: 3 },
            data: {
                currentStock: 80,
                version: { increment: 1 },
            },
        });
        expect(db.stockMovement.create).not.toHaveBeenCalled();
    });

    it('throws BusinessRuleError when item not found', async () => {
        db.inventoryItem.findFirst.mockResolvedValue(null);

        await expect(
            recordStockMovement(
                db, 'inv-nonexistent',
                { type: 'IN' as any, quantity: 10, expectedVersion: 0 },
                testUser
            )
        ).rejects.toThrow('Inventory item not found');
    });
});
