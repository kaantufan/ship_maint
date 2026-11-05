import { Prisma, InventoryDisposition, StockMovementType } from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';

export type ReconciliationDrift = {
  kind: 'PO_ITEM_AGGREGATE' | 'RECEIPT_MOVEMENT' | 'INVENTORY_STOCK' | 'CHECKPOINT_MISSING' | 'SCOPE';
  id: string;
  expected: string;
  actual: string;
  message: string;
};

export type ProcurementReconciliationReport = {
  companyId: string;
  purchaseOrderId?: string;
  checkedPurchaseOrders: number;
  checkedReceiptLines: number;
  checkedInventoryItems: number;
  driftCount: number;
  zeroDrift: boolean;
  alarm: { severity: 'NONE' | 'CRITICAL'; code: string; message: string };
  drifts: ReconciliationDrift[];
  generatedAt: string;
};

function decimal(value: unknown): Prisma.Decimal {
  return value instanceof Prisma.Decimal ? value : new Prisma.Decimal(String(value ?? '0'));
}

function wire(value: Prisma.Decimal): string {
  const fixed = value.toFixed(3);
  if (fixed.includes('.')) return fixed.replace(/0+$/, '').replace(/\.$/, '');
  return fixed;
}

function addDrift(drifts: ReconciliationDrift[], drift: ReconciliationDrift): void {
  drifts.push({ ...drift, expected: String(drift.expected), actual: String(drift.actual) });
}

async function reconcileInventory(
  db: TenantPrismaClient,
  companyId: string,
  inventoryItemId: string,
  facilityId: string,
  drifts: ReconciliationDrift[],
): Promise<void> {
  const item = await db.inventoryItem.findFirst({ where: { id: inventoryItemId, companyId, facilityId }, select: { id: true, currentStock: true } });
  if (!item) {
    addDrift(drifts, { kind: 'SCOPE', id: inventoryItemId, expected: facilityId, actual: 'missing-or-cross-scope', message: 'Receipt inventory item is missing or outside the receipt facility' });
    return;
  }
  const checkpoint = await db.inventoryBalanceCheckpoint.findFirst({
    where: { companyId, inventoryItemId },
    orderBy: [{ capturedAt: 'asc' }, { id: 'asc' }],
    select: { openingStock: true, capturedAt: true },
  });
  if (!checkpoint) {
    addDrift(drifts, { kind: 'CHECKPOINT_MISSING', id: inventoryItemId, expected: 'opening checkpoint', actual: 'missing', message: 'Inventory stock cannot be reconciled without an immutable cutover checkpoint' });
    return;
  }
  const movements = await db.stockMovement.findMany({
    where: { companyId, inventoryItemId, createdAt: { gte: checkpoint.capturedAt } },
    select: { type: true, quantity: true },
  });
  let expected = decimal(checkpoint.openingStock);
  for (const movement of movements as Array<{ type: StockMovementType; quantity: Prisma.Decimal }>) {
    const quantity = decimal(movement.quantity);
    if (movement.type === StockMovementType.IN) expected = expected.plus(quantity);
    else if (movement.type === StockMovementType.OUT) expected = expected.minus(quantity);
    else if (movement.type === StockMovementType.ADJUSTMENT) expected = expected.plus(quantity);
    // TRANSFER is represented by an outbound/inbound pair when it changes a
    // facility balance; a lone transfer row has no net local balance effect.
  }
  const actual = decimal(item.currentStock);
  if (!expected.equals(actual)) {
    addDrift(drifts, { kind: 'INVENTORY_STOCK', id: inventoryItemId, expected: wire(expected), actual: wire(actual), message: 'Current inventory stock differs from checkpoint plus immutable movements' });
  }
}

export async function reconcileProcurement(
  db: TenantPrismaClient,
  input: { companyId: string; purchaseOrderId?: string; facilityId?: string; facilityIds?: string[] } | string,
): Promise<ProcurementReconciliationReport> {
  const companyId = typeof input === 'string' ? input : input.companyId;
  const purchaseOrderId = typeof input === 'string' ? undefined : input.purchaseOrderId;
  const facilityId = typeof input === 'string' ? undefined : input.facilityId;
  // Non-admin callers pass their assigned facilities; undefined means company-wide.
  const facilityIds = typeof input === 'string' ? undefined : input.facilityIds;
  const drifts: ReconciliationDrift[] = [];
  const where: Record<string, unknown> = {
    companyId,
    ...(purchaseOrderId ? { id: purchaseOrderId } : {}),
    ...(facilityId ? { facilityId } : facilityIds ? { facilityId: { in: facilityIds } } : {}),
  };
  const orders = await db.purchaseOrder.findMany({
    where,
    include: {
      items: { select: { id: true, companyId: true, facilityId: true, quantityDecimal: true, receivedQuantityDecimal: true, inventoryDisposition: true, inventoryItemId: true } },
      receipts: { include: { lines: true } },
    },
    orderBy: { id: 'asc' },
  });
  if (purchaseOrderId && orders.length === 0) {
    addDrift(drifts, { kind: 'SCOPE', id: purchaseOrderId, expected: 'purchase order in company/facility', actual: 'missing', message: 'Purchase order is missing or outside the requested tenant/facility scope' });
  }
  const inventoryKeys = new Map<string, string>();
  let checkedLines = 0;
  for (const order of orders as any[]) {
    const receiptLines = (order.receipts ?? []).flatMap((receipt: any) => receipt.lines ?? []);
    const linesByItem = new Map<string, Prisma.Decimal>();
    for (const line of receiptLines) {
      checkedLines += 1;
      const sum = linesByItem.get(line.purchaseOrderItemId) ?? new Prisma.Decimal(0);
      linesByItem.set(line.purchaseOrderItemId, sum.plus(decimal(line.quantity)));
      const item = (order.items as any[]).find((candidate) => candidate.id === line.purchaseOrderItemId);
      if (!item || line.companyId !== companyId || line.facilityId !== order.facilityId) {
        addDrift(drifts, { kind: 'SCOPE', id: line.id, expected: `${companyId}/${order.facilityId}`, actual: `${line.companyId}/${line.facilityId}`, message: 'Receipt line crosses purchase-order tenant/facility scope' });
        continue;
      }
      const stock = line.inventoryDisposition === InventoryDisposition.STOCK;
      if (stock && (!line.stockMovementId || !line.inventoryItemId)) {
        addDrift(drifts, { kind: 'RECEIPT_MOVEMENT', id: line.id, expected: 'exactly one stock movement', actual: 'missing', message: 'Stock receipt line has no linked movement' });
      } else if (!stock && line.stockMovementId) {
        addDrift(drifts, { kind: 'RECEIPT_MOVEMENT', id: line.id, expected: 'zero stock movements', actual: line.stockMovementId, message: 'Non-stock receipt line has a stock movement' });
      } else if (stock) {
        const movements = await db.stockMovement.findMany({ where: { companyId, id: line.stockMovementId, source: 'PURCHASE_RECEIPT', inventoryItemId: line.inventoryItemId, facilityId: order.facilityId }, select: { id: true, quantity: true, type: true } });
        if (movements.length !== 1) {
          addDrift(drifts, { kind: 'RECEIPT_MOVEMENT', id: line.id, expected: '1', actual: String(movements.length), message: 'Stock receipt line must map to exactly one PURCHASE_RECEIPT movement' });
        } else if (!decimal((movements as any[])[0].quantity).equals(decimal(line.quantity)) || (movements as any[])[0].type !== StockMovementType.IN) {
          addDrift(drifts, { kind: 'RECEIPT_MOVEMENT', id: line.id, expected: wire(decimal(line.quantity)), actual: wire(decimal((movements as any[])[0].quantity)), message: 'Receipt quantity and stock movement quantity differ' });
        }
      }
      if (stock && line.inventoryItemId) inventoryKeys.set(line.inventoryItemId, order.facilityId);
    }
    for (const item of order.items as any[]) {
      const aggregate = linesByItem.get(item.id) ?? new Prisma.Decimal(0);
      const recorded = decimal(item.receivedQuantityDecimal);
      if (!aggregate.equals(recorded)) {
        addDrift(drifts, { kind: 'PO_ITEM_AGGREGATE', id: item.id, expected: wire(aggregate), actual: wire(recorded), message: 'Purchase-order received aggregate differs from receipt-line source of truth' });
      }
    }
  }
  for (const [inventoryItemId, itemFacilityId] of inventoryKeys) {
    await reconcileInventory(db, companyId, inventoryItemId, itemFacilityId, drifts);
  }
  const driftCount = drifts.length;
  return {
    companyId,
    ...(purchaseOrderId ? { purchaseOrderId } : {}),
    checkedPurchaseOrders: orders.length,
    checkedReceiptLines: checkedLines,
    checkedInventoryItems: inventoryKeys.size,
    driftCount,
    zeroDrift: driftCount === 0,
    alarm: driftCount === 0
      ? { severity: 'NONE', code: 'PROCUREMENT_RECONCILIATION_OK', message: 'No procurement receipt or stock drift detected' }
      : { severity: 'CRITICAL', code: 'PROCUREMENT_RECONCILIATION_DRIFT', message: 'Procurement reconciliation detected drift; no automatic repair was applied' },
    drifts,
    generatedAt: new Date().toISOString(),
  };
}

export const reconcilePurchaseOrder = reconcileProcurement;
export const reconcileReceiptLedger = reconcileProcurement;
