import { describe, expect, it, vi } from 'vitest';
import { PurchaseOrderStatus } from '@prisma/client';

const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }));
vi.mock('../config/logger', () => ({ default: logger }));

import { buildNestedPurchaseOrderItems, purchaseOrderService } from './purchaseOrderService';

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
  it('uses checked tenant relation connects for a source inventory mapping', () => {
    const [line] = buildNestedPurchaseOrderItems([{
      description: 'Mapped filter',
      inventoryItemId: 'inventory-1',
      inventoryDisposition: 'STOCK',
    }], COMPANY_ID, FACILITY_ID);

    expect(line).not.toHaveProperty('inventoryItemId');
    expect(line).toMatchObject({
      inventoryDisposition: 'STOCK',
      inventoryItem: { connect: { id_companyId: { id: 'inventory-1', companyId: COMPANY_ID } } },
      company: { connect: { id: COMPANY_ID } },
      facility: { connect: { id_companyId: { id: FACILITY_ID, companyId: COMPANY_ID } } },
    });
  });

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

function lifecycleClient(overrides: Record<string, unknown> = {}) {
  const purchaseOrder = {
    findFirst: vi.fn().mockResolvedValue({
      id: PO_ID,
      companyId: COMPANY_ID,
      facilityId: FACILITY_ID,
      poNumber: 'PO-2026-ABC123',
      vendorName: 'Supplier',
      currency: 'EUR',
      totalAmount: 12.5,
      status: PurchaseOrderStatus.DRAFT,
      items: [],
      materialRequest: null,
    }),
    findMany: vi.fn().mockResolvedValue([]),
    count: vi.fn().mockResolvedValue(0),
    groupBy: vi.fn().mockResolvedValue([]),
    aggregate: vi.fn().mockResolvedValue({ _count: { _all: 0 }, _sum: { totalAmount: null } }),
    create: vi.fn().mockResolvedValue({ id: PO_ID, items: [] }),
    update: vi.fn().mockResolvedValue({ id: PO_ID, poNumber: 'PO-2026-ABC123', items: [] }),
    delete: vi.fn().mockResolvedValue({ id: PO_ID }),
  };
  return {
    purchaseOrder,
    facility: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue({ id: FACILITY_ID, name: 'Main facility' }),
    },
    part: { findMany: vi.fn().mockResolvedValue([]) },
    notification: { create: vi.fn().mockResolvedValue({ id: 'notification-1' }) },
    ...overrides,
  } as any;
}

describe('purchaseOrderService read and lifecycle coverage', () => {
  it('builds tenant-scoped list filters and attaches facility names', async () => {
    const db = lifecycleClient();
    db.purchaseOrder.findMany.mockResolvedValue([{
      id: PO_ID,
      facilityId: FACILITY_ID,
      status: PurchaseOrderStatus.DRAFT,
      vendorName: 'Supplier',
    }]);
    db.purchaseOrder.count.mockResolvedValue(1);
    db.facility.findMany.mockResolvedValue([{ id: FACILITY_ID, name: 'Main facility' }]);
    const startDate = new Date('2026-01-01T00:00:00.000Z');
    const endDate = new Date('2026-01-31T23:59:59.999Z');

    await expect(purchaseOrderService.getAll(db, COMPANY_ID, {
      status: PurchaseOrderStatus.DRAFT,
      facilityId: FACILITY_ID,
      facilityIds: [FACILITY_ID],
      vendorName: 'Supplier',
      search: 'abc',
      startDate,
      endDate,
    }, { page: 2, limit: 10 })).resolves.toMatchObject({
      total: 1,
      page: 2,
      limit: 10,
      items: [{ facility: { id: FACILITY_ID, name: 'Main facility' } }],
    });
    expect(db.purchaseOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        companyId: COMPANY_ID,
        facility: { is: { isActive: true, deletedAt: null } },
        facilityId: { in: [FACILITY_ID] },
        vendorName: 'Supplier',
        OR: expect.any(Array),
        createdAt: { gte: startDate, lte: endDate },
      }),
      skip: 10,
      take: 10,
    }));
    expect(db.purchaseOrder.count).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ companyId: COMPANY_ID, facility: { is: { isActive: true, deletedAt: null } } }),
    }));
    expect(db.facility.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyId: COMPANY_ID, id: { in: [FACILITY_ID] }, isActive: true, deletedAt: null },
    }));
  });

  it('returns a purchase order with its tenant facility or a stable not-found error', async () => {
    const db = lifecycleClient();
    db.purchaseOrder.findFirst.mockResolvedValueOnce({
      id: PO_ID,
      facilityId: FACILITY_ID,
      items: [{ id: 'line-1', part: null }],
    });
    await expect(purchaseOrderService.getById(db, COMPANY_ID, PO_ID)).resolves.toMatchObject({
      id: PO_ID,
      facility: { id: FACILITY_ID, name: 'Main facility' },
    });
    expect(db.purchaseOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: PO_ID, companyId: COMPANY_ID, facility: { is: { isActive: true, deletedAt: null } } },
    }));
    expect(db.facility.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: FACILITY_ID, companyId: COMPANY_ID, isActive: true, deletedAt: null },
    }));

    db.purchaseOrder.findFirst.mockResolvedValueOnce(null);
    await expect(purchaseOrderService.getById(db, COMPANY_ID, PO_ID)).rejects.toMatchObject({
      statusCode: 404,
      code: 'PURCHASE_ORDER_NOT_FOUND',
    });
  });

  it('aggregates status and amount statistics with facility scope', async () => {
    const db = lifecycleClient();
    db.purchaseOrder.groupBy.mockResolvedValue([
      { status: PurchaseOrderStatus.APPROVED, _count: { _all: 2 }, _sum: { totalAmount: 24.5 } },
      { status: PurchaseOrderStatus.DRAFT, _count: { _all: 1 }, _sum: { totalAmount: null } },
    ]);
    db.purchaseOrder.aggregate.mockResolvedValue({ _count: { _all: 3 }, _sum: { totalAmount: 24.5 } });

    await expect(purchaseOrderService.getStats(db, COMPANY_ID, FACILITY_ID, [FACILITY_ID])).resolves.toEqual({
      totalOrders: 3,
      totalAmount: 24.5,
      byStatus: {
        APPROVED: { count: 2, totalAmount: 24.5 },
        DRAFT: { count: 1, totalAmount: 0 },
      },
    });
    expect(db.purchaseOrder.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyId: COMPANY_ID, facility: { is: { isActive: true, deletedAt: null } }, facilityId: { in: [FACILITY_ID] } },
    }));
  });

  it('rejects a cross-facility part before creating the order', async () => {
    const db = lifecycleClient();
    db.part.findMany.mockResolvedValue([{ id: 'part-1', system: { facilityId: 'other-facility' } }]);
    await expect(purchaseOrderService.create(db, COMPANY_ID, 'user-1', {
      facilityId: FACILITY_ID,
      vendorName: 'Supplier',
      items: [{ partId: 'part-1', description: 'Bearing', quantity: '1', unitPrice: '10' }],
    })).rejects.toMatchObject({ statusCode: 400 });
    expect(db.purchaseOrder.create).not.toHaveBeenCalled();
  });

  it('creates a durable draft with actor snapshot and checked relation connects', async () => {
    const db = lifecycleClient();
    db.part.findMany.mockResolvedValue([{ id: 'part-1', system: { facilityId: FACILITY_ID } }]);
    await purchaseOrderService.create(db, COMPANY_ID, 'user-1', {
      id: 'command-po-1',
      facilityId: FACILITY_ID,
      vendorName: 'Supplier',
      createdById: 'user-1',
      createdByName: 'A Technician',
      items: [{ partId: 'part-1', description: 'Bearing', quantity: '2', unitPrice: '10.25' }],
    });
    const args = db.purchaseOrder.create.mock.calls[0][0];
    expect(args.data).toMatchObject({
      id: 'command-po-1',
      companyId: COMPANY_ID,
      facilityId: FACILITY_ID,
      status: PurchaseOrderStatus.DRAFT,
      createdById: 'user-1',
      createdByNameSnapshot: 'A Technician',
    });
    expect(args.data.items.create[0]).toMatchObject({
      part: { connect: { id_companyId: { id: 'part-1', companyId: COMPANY_ID } } },
      company: { connect: { id: COMPANY_ID } },
      facility: { connect: { id_companyId: { id: FACILITY_ID, companyId: COMPANY_ID } } },
    });
  });

  it('does not expose the legacy unaudited hard-delete mutator', () => {
    expect(purchaseOrderService).not.toHaveProperty('delete');
  });

  it('submits a draft and rejects missing or already submitted orders', async () => {
    const db = lifecycleClient();
    db.purchaseOrder.update.mockResolvedValueOnce({ id: PO_ID, status: PurchaseOrderStatus.PENDING_APPROVAL, items: [] });
    await expect(purchaseOrderService.submit(db, COMPANY_ID, PO_ID)).resolves.toMatchObject({
      status: PurchaseOrderStatus.PENDING_APPROVAL,
    });
    expect(db.purchaseOrder.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: PO_ID },
      data: { status: PurchaseOrderStatus.PENDING_APPROVAL },
    }));

    db.purchaseOrder.findFirst.mockResolvedValueOnce(null);
    await expect(purchaseOrderService.submit(db, COMPANY_ID, PO_ID)).rejects.toMatchObject({ statusCode: 404 });
    db.purchaseOrder.findFirst.mockResolvedValueOnce({ status: PurchaseOrderStatus.APPROVED });
    await expect(purchaseOrderService.submit(db, COMPANY_ID, PO_ID)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('approves converted orders and keeps notification failures non-blocking', async () => {
    const db = lifecycleClient();
    db.purchaseOrder.findFirst.mockResolvedValue({
      id: PO_ID,
      status: PurchaseOrderStatus.PENDING_APPROVAL,
      materialRequest: { id: 'request-1', requestedById: 'requester-1', facilityId: FACILITY_ID },
    });
    db.purchaseOrder.update.mockResolvedValue({ id: PO_ID, poNumber: 'PO-1', status: PurchaseOrderStatus.APPROVED, items: [] });
    db.notification.create.mockRejectedValue(new Error('notification transport down'));
    await expect(purchaseOrderService.approve(db, COMPANY_ID, PO_ID, 'manager-1')).resolves.toMatchObject({
      status: PurchaseOrderStatus.APPROVED,
    });
    expect(db.notification.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ userId: 'requester-1', companyId: COMPANY_ID }),
    }));
    expect(logger.error).toHaveBeenCalledWith(
      'Purchase order approved but requester notification failed',
      expect.objectContaining({ poId: PO_ID, companyId: COMPANY_ID }),
    );

    db.purchaseOrder.findFirst.mockResolvedValueOnce({ status: PurchaseOrderStatus.DRAFT });
    await expect(purchaseOrderService.approve(db, COMPANY_ID, PO_ID, 'manager-1')).rejects.toMatchObject({ statusCode: 409 });
    db.purchaseOrder.findFirst.mockResolvedValueOnce(null);
    await expect(purchaseOrderService.approve(db, COMPANY_ID, PO_ID, 'manager-1')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('orders approved POs, cancels allowed states, and blocks terminal states', async () => {
    const db = lifecycleClient();
    db.purchaseOrder.findFirst.mockResolvedValue({ status: PurchaseOrderStatus.APPROVED });
    db.purchaseOrder.update.mockResolvedValue({ status: PurchaseOrderStatus.SENT, items: [] });
    await expect(purchaseOrderService.order(db, COMPANY_ID, PO_ID)).resolves.toMatchObject({ status: PurchaseOrderStatus.SENT });

    db.purchaseOrder.findFirst.mockResolvedValue({ status: PurchaseOrderStatus.PENDING_APPROVAL });
    db.purchaseOrder.update.mockResolvedValue({ status: PurchaseOrderStatus.CANCELLED, items: [] });
    await expect(purchaseOrderService.cancel(db, COMPANY_ID, PO_ID)).resolves.toMatchObject({ status: PurchaseOrderStatus.CANCELLED });
    expect(db.purchaseOrder.update).toHaveBeenLastCalledWith(expect.objectContaining({
      data: { status: PurchaseOrderStatus.CANCELLED },
    }));

    for (const status of [PurchaseOrderStatus.SENT, PurchaseOrderStatus.RECEIVED, PurchaseOrderStatus.CANCELLED]) {
      db.purchaseOrder.findFirst.mockResolvedValueOnce({ status });
      await expect(purchaseOrderService.cancel(db, COMPANY_ID, PO_ID)).rejects.toMatchObject({ statusCode: 409 });
    }
    db.purchaseOrder.findFirst.mockResolvedValueOnce(null);
    await expect(purchaseOrderService.order(db, COMPANY_ID, PO_ID)).rejects.toMatchObject({ statusCode: 404 });
    db.purchaseOrder.findFirst.mockResolvedValueOnce({ status: PurchaseOrderStatus.DRAFT });
    await expect(purchaseOrderService.order(db, COMPANY_ID, PO_ID)).rejects.toMatchObject({ statusCode: 409 });
  });
});
