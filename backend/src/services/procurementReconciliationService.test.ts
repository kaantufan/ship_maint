import { describe, expect, it } from 'vitest';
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
});
