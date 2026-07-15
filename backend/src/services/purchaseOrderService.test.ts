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
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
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

  it('persists a fractional quantity in Decimal fields without an integer mirror', async () => {
    const create = vi.fn().mockResolvedValue({ id: PO_ID, items: [] });
    const db = {
      part: { findMany: vi.fn().mockResolvedValue([]) },
      purchaseOrder: { create },
    } as any;

    await purchaseOrderService.create(db, COMPANY_ID, 'user-1', {
      facilityId: FACILITY_ID,
      vendorName: 'Decimal supplier',
      items: [{ description: 'Lubricant', quantity: '2.5', unitPrice: '1.25' }],
    });

    const line = create.mock.calls[0][0].data.items.create[0];
    expect(line.quantity).toBeNull();
    expect(line.quantityDecimal.toString()).toBe('2.5');
    expect(line.totalPriceDecimal.toString()).toBe('3.125');
    expect(line.receivedQuantityDecimal.toString()).toBe('0');
  });

  it('keeps fractional quantities intact when replacing draft items', async () => {
    const tx = transactionClient();
    const db = tenantClient(tx);

    await purchaseOrderService.update(db, COMPANY_ID, PO_ID, {
      items: [{ description: 'Sealant', quantity: '0.125', unitPrice: '4.2' }],
    });

    const line = tx.purchaseOrder.update.mock.calls[0][0].data.items.create[0];
    expect(line.quantity).toBeNull();
    expect(line.quantityDecimal.toString()).toBe('0.125');
    expect(line.unitPriceDecimal.toString()).toBe('4.2');
    expect(line.totalPriceDecimal.toString()).toBe('0.525');
  });

  it('rejects a stale draft version before persisting a second edit', async () => {
    const tx = transactionClient();
    tx.purchaseOrder.updateMany.mockResolvedValue({ count: 0 });
    const db = tenantClient(tx);

    await expect(purchaseOrderService.update(db, COMPANY_ID, PO_ID, {
      notes: 'stale edit',
    }, false, 4)).rejects.toMatchObject({
      statusCode: 409,
      code: 'PROCUREMENT_VERSION_CONFLICT',
    });
    expect(tx.purchaseOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ companyId: COMPANY_ID, version: 4, status: PurchaseOrderStatus.DRAFT }),
    }));
    expect(tx.purchaseOrder.update).not.toHaveBeenCalled();
  });

  it('advances the version atomically for a successful draft edit', async () => {
    const tx = transactionClient();
    const db = tenantClient(tx);

    await purchaseOrderService.update(db, COMPANY_ID, PO_ID, {
      notes: 'CAS edit',
    }, false, 1);

    expect(tx.purchaseOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ companyId: COMPANY_ID, version: 1, status: PurchaseOrderStatus.DRAFT }),
      data: expect.objectContaining({ version: { increment: 1 }, notes: 'CAS edit' }),
    }));
  });
});

describe('purchaseOrderService.receive compatibility boundary', () => {
  it('fails closed instead of exposing the pre-CP3 reason-only mutation path', async () => {
    const db = tenantClient({});

    await expect(purchaseOrderService.receive(
      db,
      COMPANY_ID,
      PO_ID,
      'user-1',
      [{ itemId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', receivedQty: 2 }],
    )).rejects.toMatchObject({
      statusCode: 409,
      code: 'LEGACY_RECEIPT_UNSUPPORTED',
    });
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});
