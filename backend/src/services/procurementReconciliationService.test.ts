import { describe, expect, it, vi } from 'vitest';
import { Prisma, PurchaseOrderStatus, StockMovementType } from '@prisma/client';
import { reconcileProcurement } from './procurementReconciliationService';

function fakeDb(currentStock = '1.3') {
  const checkpointAt = new Date('2026-07-01T00:00:00.000Z');
  const lines = [
    { id: 'line-1', companyId: 'company-1', facilityId: 'facility-1', purchaseOrderItemId: 'poi-1', quantity: new Prisma.Decimal('0.1'), inventoryDisposition: 'STOCK', inventoryItemId: 'inventory-1', stockMovementId: 'movement-1' },
    { id: 'line-2', companyId: 'company-1', facilityId: 'facility-1', purchaseOrderItemId: 'poi-1', quantity: new Prisma.Decimal('0.2'), inventoryDisposition: 'STOCK', inventoryItemId: 'inventory-1', stockMovementId: 'movement-2' },
  ];
  return {
    purchaseOrder: { findMany: async () => [{
      id: 'po-1', companyId: 'company-1', facilityId: 'facility-1', status: PurchaseOrderStatus.PARTIALLY_RECEIVED,
      items: [{ id: 'poi-1', companyId: 'company-1', facilityId: 'facility-1', quantityDecimal: new Prisma.Decimal('1.0'), receivedQuantityDecimal: new Prisma.Decimal('0.3'), inventoryDisposition: 'STOCK', inventoryItemId: 'inventory-1' }],
      receipts: [{ lines }],
    }] },
    stockMovement: {
      findMany: async (args: any) => args.where?.id === 'movement-1'
        ? [{ id: 'movement-1', quantity: new Prisma.Decimal('0.1'), type: StockMovementType.IN }]
        : args.where?.id === 'movement-2'
          ? [{ id: 'movement-2', quantity: new Prisma.Decimal('0.2'), type: StockMovementType.IN }]
          : [{ type: StockMovementType.IN, quantity: new Prisma.Decimal('0.1') }, { type: StockMovementType.IN, quantity: new Prisma.Decimal('0.2') }],
    },
    inventoryItem: { findFirst: async () => ({ id: 'inventory-1', currentStock: new Prisma.Decimal(currentStock) }) },
    inventoryBalanceCheckpoint: { findFirst: async () => ({ openingStock: new Prisma.Decimal('1.0'), capturedAt: checkpointAt }) },
  } as any;
}

describe('procurement reconciliation', () => {
  it('restricts purchase orders to the caller-provided facility set', async () => {
    const db = fakeDb();
    const original = db.purchaseOrder.findMany;
    const findMany = vi.fn((args: { where: unknown }) => original(args));
    db.purchaseOrder.findMany = findMany;
    await reconcileProcurement(db, { companyId: 'company-1', facilityIds: ['facility-1'] });
    expect(findMany.mock.calls[0][0].where).toEqual({ companyId: 'company-1', facilityId: { in: ['facility-1'] } });
  });

  it('uses receipt lines as source of truth with exact decimal arithmetic', async () => {
    const report = await reconcileProcurement(fakeDb(), { companyId: 'company-1', purchaseOrderId: 'po-1' });
    expect(report.driftCount).toBe(0);
    expect(report.zeroDrift).toBe(true);
    expect(report.alarm.code).toBe('PROCUREMENT_RECONCILIATION_OK');
  });

  it('raises an explicit alarm for stock drift without repairing it', async () => {
    const report = await reconcileProcurement(fakeDb('1.4'), { companyId: 'company-1', purchaseOrderId: 'po-1' });
    expect(report.driftCount).toBe(1);
    expect(report.alarm.severity).toBe('CRITICAL');
    expect(report.alarm.code).toBe('PROCUREMENT_RECONCILIATION_DRIFT');
    expect(report.drifts[0].kind).toBe('INVENTORY_STOCK');
    expect(report.drifts[0].expected).toBe('1.3');
    expect(report.drifts[0].actual).toBe('1.4');
  });

  it('reports tenant scope, receipt movement, aggregate, and checkpoint drift without repairing rows', async () => {
    const db: any = {
      purchaseOrder: {
        findMany: async () => [{
          id: 'po-1', companyId: 'company-1', facilityId: 'facility-1',
          items: [{ id: 'line-1', companyId: 'company-1', facilityId: 'facility-1', quantityDecimal: '2', receivedQuantityDecimal: '9', inventoryDisposition: 'STOCK', inventoryItemId: 'inventory-1' }],
          receipts: [{ lines: [
            { id: 'scope-line', purchaseOrderItemId: 'line-1', companyId: 'other-company', facilityId: 'facility-1', quantity: '1', inventoryDisposition: 'STOCK', inventoryItemId: 'inventory-1', stockMovementId: 'movement-scope' },
            { id: 'missing-movement', purchaseOrderItemId: 'line-1', companyId: 'company-1', facilityId: 'facility-1', quantity: '1', inventoryDisposition: 'STOCK', inventoryItemId: 'inventory-1', stockMovementId: null },
            { id: 'non-stock-movement', purchaseOrderItemId: 'line-1', companyId: 'company-1', facilityId: 'facility-1', quantity: '1', inventoryDisposition: 'NON_STOCK', inventoryItemId: null, stockMovementId: 'movement-nonstock' },
            { id: 'unlinked-movement', purchaseOrderItemId: 'line-1', companyId: 'company-1', facilityId: 'facility-1', quantity: '1', inventoryDisposition: 'STOCK', inventoryItemId: 'inventory-1', stockMovementId: 'movement-missing' },
          ] }],
        }],
      },
      stockMovement: { findMany: vi.fn().mockResolvedValue([]) },
      inventoryItem: { findFirst: vi.fn().mockResolvedValue(null) },
      inventoryBalanceCheckpoint: { findFirst: vi.fn().mockResolvedValue(null) },
    };
    const report = await reconcileProcurement(db, { companyId: 'company-1', purchaseOrderId: 'po-1', facilityId: 'facility-1' });
    expect(report.zeroDrift).toBe(false);
    expect(report.drifts.map((drift: any) => drift.kind)).toEqual(expect.arrayContaining(['SCOPE', 'RECEIPT_MOVEMENT', 'PO_ITEM_AGGREGATE']));
    expect(db.stockMovement.findMany).toHaveBeenCalled();

    db.purchaseOrder.findMany = async () => [];
    const missingOrder = await reconcileProcurement(db, { companyId: 'company-1', purchaseOrderId: 'missing-po' });
    expect(missingOrder.drifts[0]).toMatchObject({ kind: 'SCOPE', id: 'missing-po' });
  });

  it('reports a missing immutable inventory checkpoint when the receipt mapping is otherwise valid', async () => {
    const db = fakeDb();
    const base = await db.purchaseOrder.findMany();
    base[0].receipts[0].lines[0].stockMovementId = 'movement-1';
    db.purchaseOrder.findMany = async () => base;
    db.inventoryItem.findFirst = async () => ({ id: 'inventory-1', currentStock: new Prisma.Decimal('1.3') });
    db.inventoryBalanceCheckpoint.findFirst = async () => null;
    const report = await reconcileProcurement(db, { companyId: 'company-1', purchaseOrderId: 'po-1' });
    expect(report.drifts.some((drift: any) => drift.kind === 'CHECKPOINT_MISSING')).toBe(true);
  });
});
