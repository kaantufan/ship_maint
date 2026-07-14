import { describe, expect, it, vi } from 'vitest';
import { PurchaseOrderStatus } from '@prisma/client';
import { purchaseOrderService } from './purchaseOrderService';

const COMPANY_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FACILITY_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PO_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function transactionClient(overrides: Record<string, unknown> = {}) {
  return {
    purchaseOrder: {
      findFirst: vi.fn().mockResolvedValue({
        id: PO_ID,
        companyId: COMPANY_ID,
        facilityId: FACILITY_ID,
        status: PurchaseOrderStatus.DRAFT,
      }),
      update: vi.fn().mockResolvedValue({ id: PO_ID, items: [] }),
    },
    purchaseOrderItem: {
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    part: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    ...overrides,
  } as any;
}

function tenantClient(tx: any) {
  return {
    $transaction: vi.fn(async (callback: (client: any) => Promise<unknown>) => callback(tx)),
  } as any;
}

describe('purchaseOrderService.update hardening', () => {
  it('rejects replacement parts from another facility before deleting existing items', async () => {
    const tx = transactionClient();
    tx.part.findMany.mockResolvedValue([{
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      system: { facilityId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' },
    }]);
    const db = tenantClient(tx);

    await expect(purchaseOrderService.update(db, COMPANY_ID, PO_ID, {
      items: [{
        partId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        description: 'Wrong facility part',
        quantity: 1,
        unitPrice: 10,
      }],
    })).rejects.toMatchObject({ statusCode: 400 });

    expect(db.$transaction).toHaveBeenCalledOnce();
    expect(tx.purchaseOrderItem.deleteMany).not.toHaveBeenCalled();
    expect(tx.purchaseOrder.update).not.toHaveBeenCalled();
  });

  it('deletes and recreates draft items inside one transaction', async () => {
    const tx = transactionClient();
    tx.part.findMany.mockResolvedValue([{
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      system: { facilityId: FACILITY_ID },
    }]);
    const db = tenantClient(tx);

    await purchaseOrderService.update(db, COMPANY_ID, PO_ID, {
      items: [{
        partId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        description: 'Correct facility part',
        quantity: 2,
        unitPrice: 12.5,
      }],
    });

    expect(db.$transaction).toHaveBeenCalledOnce();
    expect(tx.purchaseOrderItem.deleteMany).toHaveBeenCalledWith({
      where: { purchaseOrderId: PO_ID },
    });
    expect(tx.purchaseOrder.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: PO_ID },
      data: expect.objectContaining({ totalAmount: 25 }),
    }));
  });
});

describe('purchaseOrderService.receive inventory mapping', () => {
  function receiveTx(bomMappings: any[]) {
    return {
      purchaseOrder: {
        findFirst: vi.fn().mockResolvedValue({
          id: PO_ID,
          companyId: COMPANY_ID,
          facilityId: FACILITY_ID,
          poNumber: 'PO-2026-ABC123',
          status: PurchaseOrderStatus.SENT,
          items: [{
            id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            partId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
            description: 'Mapped part',
            quantity: 2,
            receivedQty: 0,
          }],
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      facility: {
        findFirst: vi.fn().mockResolvedValue({ id: FACILITY_ID }),
      },
      user: {
        findFirst: vi.fn().mockResolvedValue({ id: 'user-1', name: 'Receiver' }),
      },
      part: {
        findFirst: vi.fn().mockResolvedValue({ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }),
      },
      purchaseOrderItem: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findMany: vi.fn().mockResolvedValue([{ quantity: 2, receivedQty: 2 }]),
      },
      billOfMaterial: {
        findMany: vi.fn().mockResolvedValue(bomMappings),
      },
      inventoryItem: {
        findFirst: vi.fn().mockImplementation(({ where }: any) => Promise.resolve(
          bomMappings[0]?.inventoryItem?.id === where.id ? bomMappings[0].inventoryItem : null
        )),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      stockMovement: {
        create: vi.fn().mockResolvedValue({ id: 'movement-1' }),
      },
    } as any;
  }

  it('rejects ambiguous BOM inventory mappings with 409', async () => {
    const tx = receiveTx([
      { inventoryItem: { id: 'inventory-1', currentStock: 3 } },
      { inventoryItem: { id: 'inventory-2', currentStock: 7 } },
    ]);
    const db = tenantClient(tx);

    await expect(purchaseOrderService.receive(db, COMPANY_ID, PO_ID, 'user-1', [{
      itemId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      receivedQty: 2,
    }])).rejects.toMatchObject({ statusCode: 409 });

    expect(db.$transaction).toHaveBeenCalledOnce();
    expect(tx.inventoryItem.updateMany).not.toHaveBeenCalled();
    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });

  it('updates the single explicitly BOM-mapped inventory item', async () => {
    const tx = receiveTx([{
      inventoryItem: {
        id: 'inventory-1', currentStock: 3, version: 2,
        companyId: COMPANY_ID, facilityId: FACILITY_ID, deletedAt: null,
      },
    }]);
    const db = tenantClient(tx);

    await purchaseOrderService.receive(db, COMPANY_ID, PO_ID, 'user-1', [{
      itemId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      receivedQty: 2,
    }]);

    expect(tx.inventoryItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'inventory-1', companyId: COMPANY_ID, facilityId: FACILITY_ID,
        version: { equals: 2, lt: 2_147_483_647 }, currentStock: { lte: 2_147_483_645 },
      }),
      data: { currentStock: { increment: 2 }, version: { increment: 1 } },
    }));
    expect(tx.stockMovement.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        inventoryItemId: 'inventory-1', facilityId: FACILITY_ID,
        previousStock: 3, newStock: 5, performedByNameSnapshot: 'Receiver',
        workOrderId: undefined, maintenanceRecordId: undefined,
      }),
    }));
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'rejects unsafe direct-service received quantity %s before any receipt write', async (receivedQty) => {
      const tx = receiveTx([]);
      const db = tenantClient(tx);
      await expect(purchaseOrderService.receive(db, COMPANY_ID, PO_ID, 'user-1', [{
        itemId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', receivedQty,
      }])).rejects.toMatchObject({ statusCode: 400 });
      expect(tx.purchaseOrderItem.updateMany).not.toHaveBeenCalled();
      expect(tx.inventoryItem.updateMany).not.toHaveBeenCalled();
    },
  );

  it('fails closed when a stock-linked PO part has no BOM mapping', async () => {
    const tx = receiveTx([]);
    const db = tenantClient(tx);
    await expect(purchaseOrderService.receive(db, COMPANY_ID, PO_ID, 'user-1', [{
      itemId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', receivedQty: 1,
    }])).rejects.toMatchObject({ statusCode: 409 });
    expect(tx.purchaseOrderItem.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a cross-facility inventory mapping before receipt writes', async () => {
    const tx = receiveTx([{ inventoryItem: {
      id: 'inventory-1', currentStock: 3, version: 1,
      companyId: COMPANY_ID, facilityId: 'other-facility', deletedAt: null,
    } }]);
    const db = tenantClient(tx);
    await expect(purchaseOrderService.receive(db, COMPANY_ID, PO_ID, 'user-1', [{
      itemId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', receivedQty: 1,
    }])).rejects.toMatchObject({ statusCode: 409 });
    expect(tx.purchaseOrderItem.updateMany).not.toHaveBeenCalled();
    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });

  it('rejects stock overflow and never advances PO status', async () => {
    const inventoryItem = {
      id: 'inventory-1', currentStock: 2_147_483_647, version: 1,
      companyId: COMPANY_ID, facilityId: FACILITY_ID, deletedAt: null,
    };
    const tx = receiveTx([{ inventoryItem }]);
    const db = tenantClient(tx);
    await expect(purchaseOrderService.receive(db, COMPANY_ID, PO_ID, 'user-1', [{
      itemId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', receivedQty: 1,
    }])).rejects.toMatchObject({ statusCode: 409, code: 'INVENTORY_STOCK_OVERFLOW' });
    expect(tx.stockMovement.create).not.toHaveBeenCalled();
    expect(tx.purchaseOrder.updateMany).not.toHaveBeenCalled();
  });

  it('propagates ledger failure so receipt quantity and status roll back with stock', async () => {
    const inventoryItem = {
      id: 'inventory-1', currentStock: 3, version: 1,
      companyId: COMPANY_ID, facilityId: FACILITY_ID, deletedAt: null,
    };
    const tx = receiveTx([{ inventoryItem }]);
    const failure = new Error('ledger unavailable');
    tx.stockMovement.create.mockRejectedValue(failure);
    const db = tenantClient(tx);
    await expect(purchaseOrderService.receive(db, COMPANY_ID, PO_ID, 'user-1', [{
      itemId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', receivedQty: 1,
    }])).rejects.toBe(failure);
    expect(tx.purchaseOrder.updateMany).not.toHaveBeenCalled();
    expect(tx.purchaseOrderItem.findMany).not.toHaveBeenCalled();
  });
});
