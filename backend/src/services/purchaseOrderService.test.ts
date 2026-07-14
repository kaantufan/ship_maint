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
        reason: `PO_RECEIPT purchaseOrderId=${PO_ID} purchaseOrderItemId=dddddddd-dddd-4ddd-8ddd-dddddddddddd poNumber=PO-2026-ABC123`,
      }),
    }));
  });

  it('receives two PO lines targeting one inventory item with rolling versions', async () => {
    const line1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const line2 = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const partId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const inventory = {
      id: 'inventory-1', currentStock: 3, version: 2,
      companyId: COMPANY_ID, facilityId: FACILITY_ID, deletedAt: null,
    };
    const tx = receiveTx([{ inventoryItem: inventory }]);
    tx.purchaseOrder.findFirst.mockResolvedValue({
      id: PO_ID, companyId: COMPANY_ID, facilityId: FACILITY_ID,
      poNumber: 'PO-2026-ABC123', status: PurchaseOrderStatus.SENT,
      items: [
        { id: line1, partId, description: 'Line one', quantity: 2, receivedQty: 0 },
        { id: line2, partId, description: 'Line two', quantity: 3, receivedQty: 0 },
      ],
    });
    tx.purchaseOrderItem.findMany.mockResolvedValue([
      { quantity: 2, receivedQty: 2 }, { quantity: 3, receivedQty: 3 },
    ]);
    tx.inventoryItem.findFirst
      .mockResolvedValueOnce(inventory)
      .mockResolvedValueOnce({ ...inventory, currentStock: 5, version: 3 });
    tx.stockMovement.create
      .mockResolvedValueOnce({ id: 'movement-1' })
      .mockResolvedValueOnce({ id: 'movement-2' });
    const db = tenantClient(tx);

    await purchaseOrderService.receive(db, COMPANY_ID, PO_ID, 'user-1', [
      { itemId: line1, receivedQty: 2 }, { itemId: line2, receivedQty: 3 },
    ]);

    expect(tx.purchaseOrderItem.updateMany).toHaveBeenCalledTimes(2);
    expect(tx.inventoryItem.updateMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: expect.objectContaining({ version: { equals: 2, lt: 2_147_483_647 } }),
    }));
    expect(tx.inventoryItem.updateMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: expect.objectContaining({ version: { equals: 3, lt: 2_147_483_647 } }),
    }));
    expect(tx.stockMovement.create).toHaveBeenNthCalledWith(2, { data: expect.objectContaining({
      previousStock: 5, newStock: 8,
      reason: `PO_RECEIPT purchaseOrderId=${PO_ID} purchaseOrderItemId=${line2} poNumber=PO-2026-ABC123`,
    }) });
    expect(tx.purchaseOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { status: PurchaseOrderStatus.RECEIVED },
    }));
  });

  it('rolls back a same-target multi-line receipt when the second inventory CAS loses a race', async () => {
    const line1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const line2 = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const partId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const inventory = {
      id: 'inventory-1', currentStock: 3, version: 2,
      companyId: COMPANY_ID, facilityId: FACILITY_ID, deletedAt: null,
    };
    const tx = receiveTx([{ inventoryItem: inventory }]);
    tx.purchaseOrder.findFirst.mockResolvedValue({
      id: PO_ID, companyId: COMPANY_ID, facilityId: FACILITY_ID,
      poNumber: 'PO-2026-ABC123', status: PurchaseOrderStatus.SENT,
      items: [
        { id: line1, partId, description: 'Line one', quantity: 1, receivedQty: 0 },
        { id: line2, partId, description: 'Line two', quantity: 1, receivedQty: 0 },
      ],
    });
    tx.inventoryItem.findFirst
      .mockResolvedValueOnce(inventory)
      .mockResolvedValueOnce({ ...inventory, currentStock: 4, version: 3 })
      .mockResolvedValueOnce({ ...inventory, currentStock: 4, version: 4 });
    tx.inventoryItem.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const db = tenantClient(tx);

    await expect(purchaseOrderService.receive(db, COMPANY_ID, PO_ID, 'user-1', [
      { itemId: line1, receivedQty: 1 }, { itemId: line2, receivedQty: 1 },
    ])).rejects.toMatchObject({ statusCode: 409, code: 'INVENTORY_VERSION_CONFLICT' });
    expect(tx.stockMovement.create).toHaveBeenCalledOnce();
    expect(tx.purchaseOrder.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    { quantity: 0, receivedQty: 0 },
    { quantity: -1, receivedQty: 0 },
    { quantity: 2, receivedQty: -1 },
    { quantity: 2, receivedQty: 3 },
  ])('rejects corrupt persisted line state %o before any write', async ({ quantity, receivedQty }) => {
    const tx = receiveTx([]);
    const po = await tx.purchaseOrder.findFirst();
    tx.purchaseOrder.findFirst.mockResolvedValue({
      ...po, items: [{ ...po.items[0], quantity, receivedQty }],
    });
    const db = tenantClient(tx);
    await expect(purchaseOrderService.receive(db, COMPANY_ID, PO_ID, 'user-1', [{
      itemId: po.items[0].id, receivedQty: 1,
    }])).rejects.toMatchObject({ statusCode: 409, code: 'PURCHASE_ORDER_QUANTITY_CORRUPT' });
    expect(tx.purchaseOrderItem.updateMany).not.toHaveBeenCalled();
    expect(tx.inventoryItem.updateMany).not.toHaveBeenCalled();
    expect(tx.purchaseOrder.updateMany).not.toHaveBeenCalled();
  });

  it('propagates final PO status CAS failure after stock work for full rollback', async () => {
    const inventoryItem = {
      id: 'inventory-1', currentStock: 3, version: 1,
      companyId: COMPANY_ID, facilityId: FACILITY_ID, deletedAt: null,
    };
    const tx = receiveTx([{ inventoryItem }]);
    tx.purchaseOrder.updateMany.mockResolvedValue({ count: 0 });
    const db = tenantClient(tx);
    await expect(purchaseOrderService.receive(db, COMPANY_ID, PO_ID, 'user-1', [{
      itemId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', receivedQty: 2,
    }])).rejects.toMatchObject({ statusCode: 409 });
    expect(tx.stockMovement.create).toHaveBeenCalledOnce();
    expect(tx.purchaseOrder.updateMany).toHaveBeenCalledOnce();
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

  it('rolls back both same-target lines when cumulative IN overflows on the second line', async () => {
    const line1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const line2 = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const partId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const initial = {
      status: PurchaseOrderStatus.SENT,
      stock: 2_147_483_646,
      version: 1,
      lines: [
        { id: line1, partId, description: 'Line one', quantity: 1, receivedQty: 0 },
        { id: line2, partId, description: 'Line two', quantity: 1, receivedQty: 0 },
      ],
      movements: [] as any[],
    };
    let committed = structuredClone(initial);
    const itemUpdate = vi.fn();
    const movementCreate = vi.fn();
    const lineUpdate = vi.fn();
    const statusUpdate = vi.fn();
    const itemRead = vi.fn();

    const db = {
      $transaction: vi.fn(async (callback: (tx: any) => Promise<unknown>) => {
        const draft = structuredClone(committed);
        const tx = {
          purchaseOrder: {
            findFirst: vi.fn().mockImplementation(() => Promise.resolve({
              id: PO_ID, companyId: COMPANY_ID, facilityId: FACILITY_ID,
              poNumber: 'PO-2026-ABC123', status: draft.status, items: structuredClone(draft.lines),
            })),
            updateMany: statusUpdate.mockImplementation(({ where, data }: any) => {
              if (where.status !== draft.status) return Promise.resolve({ count: 0 });
              draft.status = data.status;
              return Promise.resolve({ count: 1 });
            }),
          },
          facility: { findFirst: vi.fn().mockResolvedValue({ id: FACILITY_ID }) },
          user: { findFirst: vi.fn().mockResolvedValue({ id: 'user-1', name: 'Receiver' }) },
          part: { findFirst: vi.fn().mockResolvedValue({ id: partId }) },
          billOfMaterial: { findMany: vi.fn().mockImplementation(() => Promise.resolve([{
            inventoryItem: {
              id: 'inventory-1', companyId: COMPANY_ID, facilityId: FACILITY_ID,
              currentStock: draft.stock, version: draft.version, deletedAt: null,
            },
          }])) },
          purchaseOrderItem: {
            updateMany: lineUpdate.mockImplementation(({ where, data }: any) => {
              const line = draft.lines.find(candidate => candidate.id === where.id);
              if (!line || line.receivedQty !== where.receivedQty) return Promise.resolve({ count: 0 });
              line.receivedQty = data.receivedQty;
              return Promise.resolve({ count: 1 });
            }),
            findMany: vi.fn().mockImplementation(() => Promise.resolve(structuredClone(draft.lines))),
          },
          inventoryItem: {
            findFirst: itemRead.mockImplementation(() => Promise.resolve({
              id: 'inventory-1', facilityId: FACILITY_ID,
              currentStock: draft.stock, version: draft.version,
            })),
            updateMany: itemUpdate.mockImplementation(({ where, data }: any) => {
              if (draft.version !== where.version.equals || draft.stock > where.currentStock.lte) {
                return Promise.resolve({ count: 0 });
              }
              draft.stock += data.currentStock.increment;
              draft.version += data.version.increment;
              return Promise.resolve({ count: 1 });
            }),
          },
          stockMovement: {
            create: movementCreate.mockImplementation(({ data }: any) => {
              draft.movements.push(data);
              return Promise.resolve({ id: `movement-${draft.movements.length}` });
            }),
          },
        };
        try {
          const result = await callback(tx);
          committed = draft;
          return result;
        } catch (error) {
          throw error;
        }
      }),
    } as any;

    await expect(purchaseOrderService.receive(db, COMPANY_ID, PO_ID, 'user-1', [
      { itemId: line1, receivedQty: 1 }, { itemId: line2, receivedQty: 1 },
    ])).rejects.toMatchObject({ statusCode: 409, code: 'INVENTORY_STOCK_OVERFLOW' });

    expect(committed).toEqual(initial);
    expect(lineUpdate).toHaveBeenCalledTimes(2);
    expect(itemRead).toHaveBeenCalledTimes(2);
    expect(itemUpdate).toHaveBeenCalledOnce();
    expect(movementCreate).toHaveBeenCalledOnce();
    expect(statusUpdate).not.toHaveBeenCalled();
  });
});
