import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma, UserRole } from '@prisma/client';
import {
    applyLinkedStockDelta,
    assignLegacyInventoryFacility,
    createInventoryItem,
    deleteInventoryItem,
    deleteSupplierWithInventoryCleanup,
    InventoryServiceError,
    recordInventoryAdjustment,
    updateInventoryItem,
} from './inventoryService';
import { parseQuantityDecimalString, parseStockDecimalString } from '../lib/decimalString';

const actor = { id: 'actor-1', name: 'Admin', companyId: 'company-1', role: UserRole.ADMIN };
const facilityId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const key = 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22';
const decimal = (value: number | string) => new Prisma.Decimal(String(value));
const quantity = (value: number | string) => parseQuantityDecimalString(String(value));
const stock = (value: number | string) => parseStockDecimalString(String(value));

function mockDb() {
    const db: any = {
        facility: { findFirst: vi.fn().mockResolvedValue({ id: facilityId }) },
        facilityAssignment: { findMany: vi.fn().mockResolvedValue([]) },
        supplier: { findFirst: vi.fn().mockResolvedValue(undefined) },
        inventoryItem: {
            create: vi.fn().mockResolvedValue({ id: 'item-1', currentStock: decimal(0), facilityId }),
            findFirst: vi.fn().mockResolvedValue({ id: 'item-1', name: 'Bolt', currentStock: decimal(10), minimumStock: decimal(3), version: 1, facilityId, deletedAt: null }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        inventoryCommand: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({ id: 'command-1' }),
            update: vi.fn().mockResolvedValue({}),
        },
        stockMovement: {
            create: vi.fn().mockResolvedValue({ id: 'movement-1' }),
            findMany: vi.fn().mockResolvedValue([]),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        billOfMaterial: { count: vi.fn().mockResolvedValue(0), findMany: vi.fn().mockResolvedValue([]) },
        activityLog: { create: vi.fn().mockResolvedValue({}) },
        user: { findMany: vi.fn().mockResolvedValue([]) },
        notification: { createMany: vi.fn().mockResolvedValue({ count: 0 }) },
        $queryRaw: vi.fn().mockResolvedValue([]),
        $transaction: vi.fn().mockImplementation(async (fn: any) => fn(db)),
    };
    return db;
}

describe('CP2 inventory service contract', () => {
    let db: ReturnType<typeof mockDb>;
    beforeEach(() => { db = mockDb(); });

    it('creates facility-owned catalog at zero without manufacturing a movement', async () => {
        await createInventoryItem(db, { name: ' Bolt ', facilityId, partNumber: '  SKU-1 ' }, actor);
        expect(db.inventoryItem.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ currentStock: decimal(0), facilityId, partNumber: 'SKU-1' }),
        }));
        expect(db.stockMovement.create).not.toHaveBeenCalled();
    });

    it('fails closed for a foreign/deleted supplier instead of silently clearing it', async () => {
        await expect(createInventoryItem(db, { name: 'Bolt', facilityId, supplierId: 'supplier-1' }, actor))
            .rejects.toMatchObject({ status: 404, code: 'SUPPLIER_NOT_FOUND' });
        expect(db.inventoryItem.create).not.toHaveBeenCalled();
    });

    it('serializes catalog suppliers only after a tenant-scoped key-share lock', async () => {
        db.$queryRaw.mockResolvedValue([{ id: 'supplier-1', name: 'Safe supplier' }]);
        const created = await createInventoryItem(db, {
            name: 'Bolt', facilityId, supplierId: 'supplier-1',
        }, actor);
        expect(db.inventoryItem.create.mock.calls[0][0]).not.toHaveProperty('include.supplier');
        expect(created.supplier).toEqual({ id: 'supplier-1', name: 'Safe supplier' });
        const lockQuery = db.$queryRaw.mock.calls[0][0];
        expect(lockQuery.strings.join('?')).toContain('FOR KEY SHARE');
        expect(lockQuery.strings.join('?')).toContain('"companyId"');
        expect(lockQuery.values).toEqual(['supplier-1', actor.companyId]);
        expect(db.$queryRaw.mock.invocationCallOrder[0])
            .toBeLessThan(db.inventoryItem.create.mock.invocationCallOrder[0]);
    });

    it('rejects false/zero catalog strings on direct service entry', async () => {
        await expect(createInventoryItem(db, { name: false, facilityId } as any, actor))
            .rejects.toMatchObject({ status: 400, code: 'INVALID_INVENTORY_COMMAND' });
        await expect(createInventoryItem(db, { name: 'Bolt', facilityId, partNumber: 0 } as any, actor))
            .rejects.toMatchObject({ status: 400, code: 'INVALID_INVENTORY_COMMAND' });
        await expect(updateInventoryItem(db, 'item-1', { description: false, expectedVersion: 1 } as any, actor))
            .rejects.toMatchObject({ status: 400, code: 'INVALID_INVENTORY_COMMAND' });
    });

    it.each([UserRole.MANAGER, UserRole.TECHNICIAN, UserRole.VIEWER, UserRole.REQUESTER])(
        'repeats mutation authorization for %s inside the service', async (role) => {
            await expect(recordInventoryAdjustment(db, 'item-1', {
                type: 'RESTOCK', quantity: quantity(1), expectedVersion: 1, idempotencyKey: key,
            }, { ...actor, role })).rejects.toMatchObject({ status: 403, code: 'INSUFFICIENT_ROLE' });
            expect(db.$transaction).not.toHaveBeenCalled();
        },
    );

    it('serializes RESTOCK as command, CAS, immutable movement, audit and completion', async () => {
        const result = await recordInventoryAdjustment(db, 'item-1', {
            type: 'RESTOCK', quantity: quantity(4), reason: ' received ', expectedVersion: 1, idempotencyKey: key,
        }, actor);
        expect(result).toEqual(expect.objectContaining({ kind: 'ADJUSTMENT', newStock: '14', version: 2, replayed: false }));
        expect(db.inventoryItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ facilityId, currentStock: { lte: decimal('999999999999995.999') } }),
            data: { currentStock: decimal(14), version: { increment: 1 } },
        }));
        expect(db.stockMovement.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                type: 'IN',
                source: 'ADJUSTMENT',
                quantity: decimal(4),
                facilityId,
                inventoryCommandId: 'command-1',
            }),
        }));
        expect(db.activityLog.create).toHaveBeenCalledTimes(1);
        expect(db.inventoryCommand.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'COMPLETED' }) }));
    });

    it('keeps REMOVE sufficiency in the database predicate', async () => {
        await recordInventoryAdjustment(db, 'item-1', {
            type: 'REMOVE', quantity: quantity(4), reason: 'used', expectedVersion: 1, idempotencyKey: key,
        }, actor);
        expect(db.inventoryItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ currentStock: { gte: decimal(4) } }),
        }));
        expect(db.stockMovement.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ type: 'OUT', newStock: decimal(6) }) }));
    });

    it('stores COUNT_CORRECTION as a signed delta and rejects a no-op', async () => {
        await recordInventoryAdjustment(db, 'item-1', {
            type: 'COUNT_CORRECTION', newQuantity: stock(3), reason: 'count', expectedVersion: 1, idempotencyKey: key,
        }, actor);
        expect(db.stockMovement.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ type: 'ADJUSTMENT', quantity: decimal(-7), newStock: decimal(3) }),
        }));
        await expect(recordInventoryAdjustment(mockDb(), 'item-1', {
            type: 'COUNT_CORRECTION', newQuantity: stock(10), reason: 'count', expectedVersion: 1, idempotencyKey: key,
        }, actor)).rejects.toMatchObject({ status: 400, code: 'INVALID_INVENTORY_COMMAND' });
    });

    it('replays only a completed same-actor same-payload command after authorization', async () => {
        const first = await recordInventoryAdjustment(db, 'item-1', {
            type: 'RESTOCK', quantity: quantity(4), reason: ' received ', expectedVersion: 1, idempotencyKey: key,
        }, actor);
        db.inventoryCommand.findFirst.mockResolvedValue({
            id: 'command-1', kind: 'RESTOCK',
            actorId: actor.id, payloadHash: db.inventoryCommand.create.mock.calls[0][0].data.payloadHash,
            status: 'COMPLETED', result: first,
        });
        const replay = await recordInventoryAdjustment(db, 'item-1', {
            type: 'RESTOCK', quantity: quantity(4), reason: 'received', expectedVersion: 1, idempotencyKey: key,
        }, actor);
        expect(replay.replayed).toBe(true);
        expect(db.$transaction).toHaveBeenCalledTimes(1);
    });

    it('rejects a PENDING or different-actor idempotency key', async () => {
        db.inventoryCommand.findFirst.mockResolvedValue({ actorId: 'other', payloadHash: 'other', status: 'PENDING' });
        await expect(recordInventoryAdjustment(db, 'item-1', {
            type: 'RESTOCK', quantity: quantity(1), expectedVersion: 1, idempotencyKey: key,
        }, actor)).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
    });

    it('rejects a malformed or identity-mismatched persisted replay result', async () => {
        const input = { type: 'RESTOCK' as const, quantity: quantity(1), expectedVersion: 1, idempotencyKey: key };
        const first = await recordInventoryAdjustment(db, 'item-1', input, actor);
        const payloadHash = db.inventoryCommand.create.mock.calls[0][0].data.payloadHash;
        db.inventoryCommand.findFirst.mockResolvedValue({
            id: 'command-1', actorId: actor.id, payloadHash, kind: 'RESTOCK', status: 'COMPLETED',
            result: { ...first, commandId: 'different-command' },
        });
        await expect(recordInventoryAdjustment(db, 'item-1', input, actor))
            .rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
    });

    it('turns the concurrent idempotency P2002 loser into an authorized replay', async () => {
        const input = { type: 'RESTOCK' as const, quantity: quantity(1), expectedVersion: 1, idempotencyKey: key };
        const first = await recordInventoryAdjustment(db, 'item-1', input, actor);
        const winner = {
            id: 'command-1', kind: 'RESTOCK',
            actorId: actor.id,
            payloadHash: db.inventoryCommand.create.mock.calls[0][0].data.payloadHash,
            status: 'COMPLETED',
            result: first,
        };
        db.inventoryCommand.findFirst.mockReset().mockResolvedValueOnce(null).mockResolvedValueOnce(winner);
        db.$transaction.mockRejectedValueOnce({ code: 'P2002' });
        const replay = await recordInventoryAdjustment(db, 'item-1', input, actor);
        expect(replay.replayed).toBe(true);
    });

    it('authorizes before replay and hides a deleted or access-lost item', async () => {
        db.inventoryItem.findFirst.mockResolvedValue(null);
        db.inventoryCommand.findFirst.mockResolvedValue({ actorId: actor.id, status: 'COMPLETED', result: {} });
        await expect(recordInventoryAdjustment(db, 'item-1', {
            type: 'RESTOCK', quantity: quantity(1), expectedVersion: 1, idempotencyKey: key,
        }, actor)).rejects.toMatchObject({ status: 404, code: 'INVENTORY_ITEM_NOT_FOUND' });
        expect(db.inventoryCommand.findFirst).not.toHaveBeenCalled();
    });

    it('distinguishes an admin-visible null legacy item from an unknown direct ID', async () => {
        db.inventoryItem.findFirst.mockReset()
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({ id: 'item-1' });
        await expect(recordInventoryAdjustment(db, 'item-1', {
            type: 'RESTOCK', quantity: quantity(1), expectedVersion: 1, idempotencyKey: key,
        }, actor)).rejects.toMatchObject({ status: 409, code: 'INVENTORY_FACILITY_UNASSIGNED' });
    });

    it('rejects result overflow before opening a transaction', async () => {
        db.inventoryItem.findFirst.mockResolvedValue({
            id: 'item-1', name: 'Bolt', currentStock: decimal('999999999999999.999'),
            minimumStock: decimal(0), version: 1, facilityId,
        });
        await expect(recordInventoryAdjustment(db, 'item-1', {
            type: 'RESTOCK', quantity: quantity(1), expectedVersion: 1, idempotencyKey: key,
        }, actor)).rejects.toMatchObject({ status: 400, code: 'INVALID_INVENTORY_COMMAND' });
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('reports a stale new command as version conflict before stock semantics', async () => {
        db.inventoryItem.findFirst.mockResolvedValue({
            id: 'item-1', name: 'Bolt', currentStock: decimal(0), minimumStock: decimal(0), version: 2, facilityId,
        });
        await expect(recordInventoryAdjustment(db, 'item-1', {
            type: 'REMOVE', quantity: quantity(1), reason: 'used', expectedVersion: 1, idempotencyKey: key,
        }, actor)).rejects.toMatchObject({ status: 409, code: 'INVENTORY_VERSION_CONFLICT' });
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('maps INT_MAX adjustment and mapping versions to domain conflicts before a transaction', async () => {
        await expect(recordInventoryAdjustment(db, 'item-1', {
            type: 'RESTOCK', quantity: quantity(1), expectedVersion: 2_147_483_647, idempotencyKey: key,
        }, actor)).rejects.toMatchObject({ status: 409, code: 'INVENTORY_VERSION_CONFLICT' });
        await expect(assignLegacyInventoryFacility(db, 'item-1', {
            facilityId, expectedVersion: 2_147_483_647, idempotencyKey: key, reason: 'map',
        }, actor)).rejects.toMatchObject({ status: 409, code: 'INVENTORY_VERSION_CONFLICT' });
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('maps null legacy scope with a pending proof and no fake movement', async () => {
        db.inventoryItem.findFirst.mockResolvedValue({ id: 'item-1', currentStock: decimal(10), version: 1, facilityId: null });
        const result = await assignLegacyInventoryFacility(db, 'item-1', {
            facilityId, expectedVersion: 1, idempotencyKey: key, reason: 'legacy reconciliation',
        }, actor);
        expect(result).toEqual(expect.objectContaining({ kind: 'ASSIGN_FACILITY', movementId: null, facilityId }));
        expect(db.$queryRaw).toHaveBeenCalledTimes(1);
        expect(db.inventoryItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ facilityId: null }) }));
        expect(db.stockMovement.updateMany).toHaveBeenCalledWith({ where: { inventoryItemId: 'item-1', facilityId: null }, data: { facilityId } });
        expect(db.stockMovement.create).not.toHaveBeenCalled();
    });

    it('replays the same mapping after the item is mapped but rejects a new key', async () => {
        db.inventoryItem.findFirst.mockResolvedValue({ id: 'item-1', currentStock: decimal(10), version: 1, facilityId: null });
        const input = { facilityId, expectedVersion: 1, idempotencyKey: key, reason: ' map ' };
        const first = await assignLegacyInventoryFacility(db, 'item-1', input, actor);
        const winner = {
            id: 'command-1', kind: 'ASSIGN_FACILITY', mappingItemId: 'item-1', mappingFacilityId: facilityId,
            actorId: actor.id,
            payloadHash: db.inventoryCommand.create.mock.calls[0][0].data.payloadHash,
            status: 'COMPLETED', result: first,
        };
        db.inventoryItem.findFirst.mockResolvedValue({ id: 'item-1', currentStock: decimal(10), version: 2, facilityId });
        db.inventoryCommand.findFirst.mockResolvedValue(winner);
        expect((await assignLegacyInventoryFacility(db, 'item-1', { ...input, reason: 'map' }, actor)).replayed).toBe(true);
        db.inventoryCommand.findFirst.mockResolvedValue(null);
        await expect(assignLegacyInventoryFacility(db, 'item-1', { ...input, idempotencyKey: 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33' }, actor))
            .rejects.toMatchObject({ status: 409, code: 'INVENTORY_FACILITY_IMMUTABLE' });
    });

    it('reauthorizes item and target before replaying a mapping P2002 winner', async () => {
        const input = { facilityId, expectedVersion: 1, idempotencyKey: key, reason: 'map' };
        db.inventoryItem.findFirst.mockResolvedValue({ id: 'item-1', currentStock: decimal(10), version: 1, facilityId: null });
        const first = await assignLegacyInventoryFacility(db, 'item-1', input, actor);
        const winner = {
            id: 'command-1', actorId: actor.id, kind: 'ASSIGN_FACILITY', mappingItemId: 'item-1',
            mappingFacilityId: facilityId, payloadHash: db.inventoryCommand.create.mock.calls[0][0].data.payloadHash,
            status: 'COMPLETED', result: first,
        };
        db.inventoryItem.findFirst.mockReset()
            .mockResolvedValueOnce({ id: 'item-1', currentStock: decimal(10), version: 1, facilityId: null })
            .mockResolvedValueOnce({ id: 'item-1', currentStock: decimal(10), version: 2, facilityId });
        db.inventoryCommand.findFirst.mockReset().mockResolvedValueOnce(null).mockResolvedValueOnce(winner);
        db.facility.findFirst.mockClear();
        db.$transaction.mockRejectedValueOnce({ code: 'P2002' });
        expect((await assignLegacyInventoryFacility(db, 'item-1', input, actor)).replayed).toBe(true);
        expect(db.inventoryItem.findFirst).toHaveBeenCalledTimes(2);
        expect(db.facility.findFirst.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it('maps P2034 to a deterministic conflict without partial result replay', async () => {
        db.inventoryItem.findFirst.mockResolvedValue({ id: 'item-1', currentStock: decimal(10), version: 1, facilityId: null });
        db.$transaction.mockRejectedValueOnce({ code: 'P2034' });
        await expect(assignLegacyInventoryFacility(db, 'item-1', {
            facilityId, expectedVersion: 1, idempotencyKey: key, reason: 'map',
        }, actor)).rejects.toMatchObject({ status: 409, code: 'LEGACY_INVENTORY_MAPPING_CONFLICT' });
    });

    it('blocks mapping when BOM or movement history points elsewhere', async () => {
        db.inventoryItem.findFirst.mockResolvedValue({ id: 'item-1', currentStock: decimal(0), version: 1, facilityId: null });
        db.billOfMaterial.findMany.mockResolvedValue([{ part: { system: { facilityId: 'other-facility' } } }]);
        await expect(assignLegacyInventoryFacility(db, 'item-1', {
            facilityId, expectedVersion: 1, idempotencyKey: key, reason: 'map',
        }, actor)).rejects.toMatchObject({ status: 409, code: 'LEGACY_INVENTORY_MAPPING_CONFLICT' });
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('blocks soft delete while any BOM relation exists and preserves the ledger', async () => {
        db.billOfMaterial.count.mockResolvedValue(1);
        await expect(deleteInventoryItem(db, 'item-1', 1, actor)).rejects.toMatchObject({ status: 409, code: 'INVENTORY_ITEM_IN_USE' });
        expect(db.inventoryItem.updateMany).not.toHaveBeenCalled();
        expect(db.stockMovement.updateMany).not.toHaveBeenCalled();
    });

    it('uses CAS for catalog updates and maps SKU uniqueness errors', async () => {
        await updateInventoryItem(db, 'item-1', { partNumber: ' SKU-2 ', expectedVersion: 1 }, actor);
        expect(db.inventoryItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ version: { equals: 1, lt: 2_147_483_647 } }),
            data: expect.objectContaining({ partNumber: 'SKU-2', version: { increment: 1 } }),
        }));
        db.$transaction.mockRejectedValueOnce({ code: 'P2002' });
        await expect(updateInventoryItem(db, 'item-1', { partNumber: 'sku-2', expectedVersion: 1 }, actor))
            .rejects.toMatchObject({ status: 409, code: 'PART_NUMBER_CONFLICT' });
    });

    it('takes the shared supplier key lock before associating an updated catalog item', async () => {
        db.$queryRaw.mockResolvedValue([{ id: 'supplier-1', name: 'Safe supplier' }]);

        await updateInventoryItem(db, 'item-1', {
            supplierId: 'supplier-1',
            expectedVersion: 1,
        }, actor);

        const lockQuery = db.$queryRaw.mock.calls[0][0];
        expect(lockQuery.strings.join('?')).toContain('FOR KEY SHARE');
        expect(lockQuery.values).toEqual(['supplier-1', actor.companyId]);
        expect(db.$queryRaw.mock.invocationCallOrder[0])
            .toBeLessThan(db.inventoryItem.updateMany.mock.invocationCallOrder[0]);
        expect(db.inventoryItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                supplierId: 'supplier-1',
                supplierNameSnapshot: 'Safe supplier',
            }),
        }));
    });

    it('rejects semantic catalog no-ops and maps INT_MAX to a domain conflict', async () => {
        await expect(updateInventoryItem(db, 'item-1', { name: ' Bolt ', expectedVersion: 1 }, actor))
            .rejects.toMatchObject({ status: 400, code: 'INVALID_INVENTORY_COMMAND' });
        await expect(updateInventoryItem(db, 'item-1', { name: 'Changed', expectedVersion: 2_147_483_647 }, actor))
            .rejects.toMatchObject({ status: 409, code: 'INVENTORY_VERSION_CONFLICT' });
        await expect(deleteInventoryItem(db, 'item-1', 2_147_483_647, actor))
            .rejects.toMatchObject({ status: 409, code: 'INVENTORY_VERSION_CONFLICT' });
    });

    it('rolls every post-CAS write failure out through the transaction', async () => {
        db.stockMovement.create.mockRejectedValueOnce(new Error('movement insert failed'));
        await expect(recordInventoryAdjustment(db, 'item-1', {
            type: 'RESTOCK', quantity: quantity(1), expectedVersion: 1, idempotencyKey: key,
        }, actor)).rejects.toThrow('movement insert failed');
        expect(db.inventoryCommand.update).not.toHaveBeenCalled();
    });

    it.each([
        ['audit', (testDb: any) => testDb.activityLog.create.mockRejectedValueOnce(new Error('audit failed'))],
        ['completion', (testDb: any) => testDb.inventoryCommand.update.mockRejectedValueOnce(new Error('completion failed'))],
        ['notification', (testDb: any) => {
            testDb.user.findMany.mockResolvedValue([{ id: 'admin-2' }]);
            testDb.notification.createMany.mockRejectedValueOnce(new Error('notification failed'));
        }],
    ])('propagates %s write failure so the interactive transaction can roll back', async (_name, arrange) => {
        arrange(db);
        await expect(recordInventoryAdjustment(db, 'item-1', {
            type: 'REMOVE', quantity: quantity(8), reason: 'used', expectedVersion: 1, idempotencyKey: key,
        }, actor)).rejects.toThrow(/failed/);
    });

    it('uses typed service errors', () => {
        expect(new InventoryServiceError(409, 'X', 'x')).toMatchObject({ status: 409, code: 'X' });
    });
});

describe('CP2 linked stock delta contract', () => {
    const input = {
        companyId: actor.companyId,
        facilityId,
        itemId: 'item-1',
        direction: 'OUT' as const,
        quantity: quantity(2),
        expectedVersion: 1,
        actor: { id: actor.id, name: actor.name },
        reason: 'Maintenance approval',
        parent: { maintenanceRecordId: 'maintenance-1' },
    };

    it('uses a transaction-local scoped CAS and writes one immutable movement snapshot', async () => {
        const tx = mockDb();

        const result = await applyLinkedStockDelta(tx, input);

        expect(tx.$transaction).not.toHaveBeenCalled();
        expect(tx.inventoryItem.updateMany).toHaveBeenCalledWith({
            where: {
                id: 'item-1', companyId: actor.companyId, facilityId, deletedAt: null,
                facility: { isActive: true, deletedAt: null },
                version: { equals: 1, lt: 2_147_483_647 }, currentStock: { gte: decimal(2) },
            },
            data: { currentStock: { decrement: decimal(2) }, version: { increment: 1 } },
        });
        expect(tx.stockMovement.create).toHaveBeenCalledTimes(1);
        expect(tx.stockMovement.create).toHaveBeenCalledWith({ data: expect.objectContaining({
            facilityId, companyId: actor.companyId, inventoryItemId: 'item-1',
            maintenanceRecordId: 'maintenance-1', performedById: actor.id,
            performedByNameSnapshot: actor.name, type: 'OUT', quantity: decimal(2),
            source: 'LEGACY_MAINTENANCE_BOM',
            previousStock: decimal(10), newStock: decimal(8),
        }) });
        expect(result).toEqual(expect.objectContaining({ previousStock: '10', newStock: '8', version: 2 }));
    });

    it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])('rejects unsafe quantity %s before touching stock', async (quantity) => {
        const tx = mockDb();
        await expect(applyLinkedStockDelta(tx, { ...input, quantity }))
            .rejects.toMatchObject({ status: 400, code: 'INVALID_INVENTORY_COMMAND' });
        expect(tx.inventoryItem.updateMany).not.toHaveBeenCalled();
    });

    it('fails closed for a null, foreign, deleted, or inactive item mapping', async () => {
        const tx = mockDb();
        tx.inventoryItem.findFirst.mockResolvedValue(null);
        await expect(applyLinkedStockDelta(tx, input))
            .rejects.toMatchObject({ status: 404, code: 'INVENTORY_ITEM_NOT_FOUND' });
        expect(tx.inventoryItem.updateMany).not.toHaveBeenCalled();
    });

    it('rejects insufficient stock without creating a movement', async () => {
        const tx = mockDb();
        tx.inventoryItem.findFirst.mockResolvedValue({
            id: 'item-1', name: 'Bolt', currentStock: decimal(1), minimumStock: decimal(0),
            version: 1, facilityId, deletedAt: null,
        });
        await expect(applyLinkedStockDelta(tx, input))
            .rejects.toMatchObject({ status: 409, code: 'INSUFFICIENT_STOCK' });
        expect(tx.stockMovement.create).not.toHaveBeenCalled();
    });

    it('rejects IN overflow and version exhaustion before CAS', async () => {
        const overflowTx = mockDb();
        overflowTx.inventoryItem.findFirst.mockResolvedValue({
            id: 'item-1', name: 'Bolt', currentStock: decimal('999999999999999.999'),
            minimumStock: decimal(0), version: 1, facilityId, deletedAt: null,
        });
        await expect(applyLinkedStockDelta(overflowTx, { ...input, direction: 'IN', quantity: quantity(1) }))
            .rejects.toMatchObject({ status: 409, code: 'INVENTORY_STOCK_OVERFLOW' });

        const versionTx = mockDb();
        versionTx.inventoryItem.findFirst.mockResolvedValue({
            id: 'item-1', name: 'Bolt', currentStock: decimal(10),
            minimumStock: decimal(0), version: 2_147_483_647, facilityId, deletedAt: null,
        });
        await expect(applyLinkedStockDelta(versionTx, { ...input, expectedVersion: 2_147_483_647 }))
            .rejects.toMatchObject({ status: 409, code: 'INVENTORY_VERSION_CONFLICT' });
    });

    it('classifies a zero-row CAS from a safe scoped re-read', async () => {
        const tx = mockDb();
        tx.inventoryItem.updateMany.mockResolvedValue({ count: 0 });
        tx.inventoryItem.findFirst
            .mockResolvedValueOnce({ id: 'item-1', name: 'Bolt', currentStock: decimal(10), minimumStock: decimal(0), version: 1, facilityId })
            .mockResolvedValueOnce({ id: 'item-1', name: 'Bolt', currentStock: decimal(10), minimumStock: decimal(0), version: 2, facilityId });
        await expect(applyLinkedStockDelta(tx, input))
            .rejects.toMatchObject({ status: 409, code: 'INVENTORY_VERSION_CONFLICT' });
        expect(tx.stockMovement.create).not.toHaveBeenCalled();
    });

    it('propagates movement failure so the caller transaction can roll back the CAS', async () => {
        const tx = mockDb();
        const failure = new Error('ledger unavailable');
        tx.stockMovement.create.mockRejectedValue(failure);
        await expect(applyLinkedStockDelta(tx, input)).rejects.toBe(failure);
    });

    it.each([
        ['missing PO item id', { purchaseOrderId: 'po-1' }],
        ['blank PO item id', { purchaseOrderId: 'po-1', purchaseOrderItemId: ' ' }],
        ['missing PO id', { purchaseOrderItemId: 'line-1' }],
        ['mixed PO and maintenance evidence', {
            purchaseOrderId: 'po-1', purchaseOrderItemId: 'line-1', maintenanceRecordId: 'maintenance-1',
        }],
        ['extra PO parent field', {
            purchaseOrderId: 'po-1', purchaseOrderItemId: 'line-1', workOrderId: '',
        }],
        ['unsupported parent field', { maintenanceRecordId: 'maintenance-1', extraEvidence: 'bypass' }],
    ])('rejects malformed runtime parent shape: %s', async (_name, parent) => {
        const tx = mockDb();
        await expect(applyLinkedStockDelta(tx, { ...input, parent } as any))
            .rejects.toMatchObject({ status: 400, code: 'INVALID_INVENTORY_COMMAND' });
        expect(tx.inventoryItem.findFirst).not.toHaveBeenCalled();
        expect(tx.inventoryItem.updateMany).not.toHaveBeenCalled();
        expect(tx.stockMovement.create).not.toHaveBeenCalled();
    });

    it.each([
        ['direction', { direction: 'SIDEWAYS' }],
        ['expected version zero', { expectedVersion: 0 }],
        ['unsafe expected version', { expectedVersion: Number.MAX_SAFE_INTEGER + 1 }],
        ['missing company', { companyId: '' }],
        ['missing facility', { facilityId: '' }],
        ['missing item', { itemId: '' }],
        ['missing actor', { actor: null }],
        ['missing actor id', { actor: { id: '', name: actor.name } }],
        ['blank actor name', { actor: { id: actor.id, name: ' ' } }],
        ['non-string reason', { reason: null }],
        ['blank reason', { reason: ' ' }],
        ['oversized reason', { reason: 'x'.repeat(1001) }],
        ['missing parent', { parent: null }],
        ['array parent', { parent: [] }],
    ])('rejects malformed linked command envelope: %s', async (_name, override) => {
        const tx = mockDb();
        await expect(applyLinkedStockDelta(tx, { ...input, ...override } as any))
            .rejects.toMatchObject({ status: 400, code: 'INVALID_INVENTORY_COMMAND' });
        expect(tx.inventoryItem.updateMany).not.toHaveBeenCalled();
        expect(tx.stockMovement.create).not.toHaveBeenCalled();
    });

    it('fails closed when the owning inventory command is missing or crosses tenant/facility scope', async () => {
        const commandInput = {
            ...input,
            parent: { workOrderId: 'work-order-1' },
            inventoryCommandId: 'inventory-command-1',
        };

        const missing = mockDb();
        missing.inventoryCommand.findFirst.mockResolvedValue(null);
        await expect(applyLinkedStockDelta(missing, commandInput))
            .rejects.toMatchObject({ status: 409, code: 'INVENTORY_COMMAND_CONTEXT_INVALID' });

        const foreign = mockDb();
        foreign.inventoryCommand.findFirst.mockResolvedValue({
            id: 'inventory-command-1',
            companyId: 'other-company',
            workOrderFacilityId: facilityId,
        });
        await expect(applyLinkedStockDelta(foreign, commandInput))
            .rejects.toMatchObject({ status: 409, code: 'INVENTORY_COMMAND_CONTEXT_INVALID' });

        const wrongFacility = mockDb();
        wrongFacility.inventoryCommand.findFirst.mockResolvedValue({
            id: 'inventory-command-1',
            companyId: actor.companyId,
            workOrderFacilityId: 'other-facility',
        });
        await expect(applyLinkedStockDelta(wrongFacility, commandInput))
            .rejects.toMatchObject({ status: 409, code: 'INVENTORY_COMMAND_CONTEXT_INVALID' });
    });

    it('persists return and purchase-receipt provenance without losing command ownership', async () => {
        const workOrderTx = mockDb();
        workOrderTx.inventoryCommand.findFirst.mockResolvedValue({
            id: 'inventory-command-1',
            companyId: actor.companyId,
            workOrderFacilityId: facilityId,
        });
        const returned = await applyLinkedStockDelta(workOrderTx, {
            ...input,
            direction: 'IN',
            parent: { workOrderId: 'work-order-1' },
            inventoryCommandId: 'inventory-command-1',
            reason: 'Unused part returned',
        });
        expect(returned).toMatchObject({
            type: 'IN',
            inventoryCommandId: 'inventory-command-1',
            workOrderId: 'work-order-1',
            maintenanceRecordId: null,
            newStock: '12',
        });
        expect(workOrderTx.stockMovement.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ source: 'WORK_ORDER_RETURN' }),
        });

        const purchaseTx = mockDb();
        const received = await applyLinkedStockDelta(purchaseTx, {
            ...input,
            direction: 'IN',
            parent: { purchaseOrderId: 'purchase-order-1', purchaseOrderItemId: 'line-1' },
            procurementCommandId: 'procurement-command-1',
            reason: 'Dock receipt',
        });
        expect(received.reason).toContain('PO_RECEIPT purchaseOrderId=purchase-order-1');
        expect(purchaseTx.stockMovement.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                source: 'PURCHASE_RECEIPT',
                procurementCommandId: 'procurement-command-1',
            }),
        });
    });

    it('rejects a purchase receipt whose canonical evidence would exceed the ledger limit', async () => {
        const tx = mockDb();
        await expect(applyLinkedStockDelta(tx, {
            ...input,
            direction: 'IN',
            parent: { purchaseOrderId: 'purchase-order-1', purchaseOrderItemId: 'line-1' },
            reason: 'x'.repeat(980),
        })).rejects.toMatchObject({ status: 400, code: 'INVALID_INVENTORY_COMMAND' });
        expect(tx.stockMovement.create).not.toHaveBeenCalled();
    });

    it.each([
        ['item disappeared', null, 'INVENTORY_ITEM_NOT_FOUND'],
        ['stock was consumed', {
            id: 'item-1', currentStock: decimal(1), version: 1, facilityId,
        }, 'INSUFFICIENT_STOCK'],
    ])('classifies a zero-row OUT CAS when %s', async (_name, latest, code) => {
        const tx = mockDb();
        tx.inventoryItem.updateMany.mockResolvedValue({ count: 0 });
        tx.inventoryItem.findFirst
            .mockResolvedValueOnce({
                id: 'item-1', currentStock: decimal(2), version: 1, facilityId,
            })
            .mockResolvedValueOnce(latest);
        await expect(applyLinkedStockDelta(tx, input))
            .rejects.toMatchObject({ code });
        expect(tx.stockMovement.create).not.toHaveBeenCalled();
    });

    it('classifies an IN overflow introduced between the scoped read and CAS', async () => {
        const tx = mockDb();
        tx.inventoryItem.updateMany.mockResolvedValue({ count: 0 });
        tx.inventoryItem.findFirst
            .mockResolvedValueOnce({
                id: 'item-1',
                currentStock: decimal('999999999999998.999'),
                version: 1,
                facilityId,
            })
            .mockResolvedValueOnce({
                id: 'item-1',
                currentStock: decimal('999999999999999.999'),
                version: 1,
                facilityId,
            });
        await expect(applyLinkedStockDelta(tx, { ...input, direction: 'IN', quantity: quantity(1) }))
            .rejects.toMatchObject({ status: 409, code: 'INVENTORY_STOCK_OVERFLOW' });
        expect(tx.stockMovement.create).not.toHaveBeenCalled();
    });
});

describe('inventory catalog branch and cleanup contract', () => {
    let db: ReturnType<typeof mockDb>;
    beforeEach(() => { db = mockDb(); });

    it.each([
        ['missing name', { facilityId }],
        ['blank unit', { name: 'Bolt', unit: ' ', facilityId }],
        ['oversized name', { name: 'x'.repeat(256), facilityId }],
        ['invalid minimum', { name: 'Bolt', minimumStock: -1, facilityId }],
        ['opening stock injection', { name: 'Bolt', currentStock: 1, facilityId }],
    ])('rejects invalid catalog creation input: %s', async (_name, value) => {
        await expect(createInventoryItem(db, value as any, actor))
            .rejects.toMatchObject({ status: 400, code: 'INVALID_INVENTORY_COMMAND' });
        expect(db.inventoryItem.create).not.toHaveBeenCalled();
    });

    it('maps inactive facilities and unique conflicts without leaking raw persistence errors', async () => {
        db.facility.findFirst.mockResolvedValueOnce(null);
        await expect(createInventoryItem(db, { name: 'Bolt', facilityId }, actor))
            .rejects.toMatchObject({ status: 403, code: 'FACILITY_ACCESS_DENIED' });

        const conflict = mockDb();
        conflict.$transaction.mockRejectedValueOnce({ code: 'P2002' });
        await expect(createInventoryItem(conflict, { name: 'Bolt', facilityId }, actor))
            .rejects.toMatchObject({ status: 409, code: 'PART_NUMBER_CONFLICT' });
    });

    it('locks supplier deletion, clears active links, and preserves the supplier name snapshot', async () => {
        db.$queryRaw.mockResolvedValueOnce([{ id: 'supplier-1', name: 'Legacy Supplier' }]);
        db.supplier.update = vi.fn().mockResolvedValue({ id: 'supplier-1' });

        await expect(deleteSupplierWithInventoryCleanup(db, 'supplier-1', actor))
            .resolves.toEqual({ id: 'supplier-1' });
        expect(db.$queryRaw.mock.calls[0][0].strings.join('?')).toContain('FOR UPDATE');
        expect(db.inventoryItem.updateMany).toHaveBeenCalledWith({
            where: {
                companyId: actor.companyId,
                supplierId: 'supplier-1',
                deletedAt: null,
            },
            data: {
                supplierId: null,
                supplierNameSnapshot: 'Legacy Supplier',
            },
        });
    });

    it('does not delete an absent supplier or any linked inventory rows', async () => {
        db.supplier.update = vi.fn();
        await expect(deleteSupplierWithInventoryCleanup(db, 'missing-supplier', actor))
            .rejects.toMatchObject({ status: 404, code: 'SUPPLIER_NOT_FOUND' });
        expect(db.inventoryItem.updateMany).not.toHaveBeenCalled();
        expect(db.supplier.update).not.toHaveBeenCalled();
    });

    it('fails catalog updates closed on empty commands, lost CAS, and disappeared rows', async () => {
        await expect(updateInventoryItem(db, 'item-1', { expectedVersion: 1 }, actor))
            .rejects.toMatchObject({ status: 400, code: 'INVALID_INVENTORY_COMMAND' });

        const lostCas = mockDb();
        lostCas.inventoryItem.updateMany.mockResolvedValueOnce({ count: 0 });
        await expect(updateInventoryItem(lostCas, 'item-1', { name: 'Changed', expectedVersion: 1 }, actor))
            .rejects.toMatchObject({ status: 409, code: 'INVENTORY_VERSION_CONFLICT' });

        const disappeared = mockDb();
        disappeared.inventoryItem.findFirst
            .mockResolvedValueOnce({
                id: 'item-1', name: 'Bolt', currentStock: decimal(10),
                minimumStock: decimal(3), version: 1, facilityId,
            })
            .mockResolvedValueOnce(null);
        await expect(updateInventoryItem(disappeared, 'item-1', { name: 'Changed', expectedVersion: 1 }, actor))
            .rejects.toMatchObject({ status: 404, code: 'INVENTORY_ITEM_NOT_FOUND' });
    });

    it('deletes an unreferenced item through a version-scoped CAS', async () => {
        await expect(deleteInventoryItem(db, 'item-1', 1, actor))
            .resolves.toEqual({ id: 'item-1', version: 2 });
        expect(db.inventoryItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: 'item-1', version: { equals: 1, lt: 2_147_483_647 } }),
        }));
    });
});
