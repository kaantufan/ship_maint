import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient, PurchaseOrderStatus, UserRole } from '@prisma/client';
import { buildNestedPurchaseOrderItems } from '../../services/purchaseOrderService';
import { receivePurchaseOrder } from '../../services/purchaseReceiptService';

// Opt in only with a URL produced by an isolated disposable pgvector:pg16
// container. This test never reads DATABASE_URL and therefore cannot reach the
// shared tunnel or production by accident.
const integrationUrl = process.env.NERYTH_MR_PO_MAPPING_TEST_DATABASE_URL;
const integrationDescribe = integrationUrl ? describe : describe.skip;

integrationDescribe('material request PO receipt real PostgreSQL contract', () => {
  let db: PrismaClient;
  const suffix = `mr-po-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const companyId = crypto.randomUUID();
  const facilityId = crypto.randomUUID();
  const actorId = crypto.randomUUID();
  const inventoryItemId = crypto.randomUUID();
  const poId = crypto.randomUUID();
  const itemId = crypto.randomUUID();

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url: integrationUrl } } });
    await db.company.create({ data: { id: companyId, name: 'Task4 isolated', subdomain: suffix } });
    await db.facility.create({ data: { id: facilityId, companyId, name: 'Task4 facility' } });
    await db.user.create({ data: { id: actorId, companyId, email: `${suffix}@example.test`, passwordHash: 'not-used', name: 'Task4 manager', role: UserRole.MANAGER } });
    await db.facilityAssignment.create({ data: { id: crypto.randomUUID(), companyId, facilityId, userId: actorId } });
    await db.inventoryItem.create({ data: { id: inventoryItemId, companyId, facilityId, name: 'Task4 filter', unit: 'piece', currentStock: 7, minimumStock: 0 } });
    await db.purchaseOrder.create({
      data: {
        id: poId, companyId, facilityId, poNumber: `PO-${suffix}`, vendorName: 'isolated', status: PurchaseOrderStatus.SENT, totalAmount: 0,
        items: { create: buildNestedPurchaseOrderItems([{
          id: itemId, description: 'Task4 filter', quantity: 1, unitPrice: 0, totalPrice: 0, receivedQty: 0,
          quantityDecimal: '1', unitPriceDecimal: '0', totalPriceDecimal: '0', receivedQuantityDecimal: '0',
          inventoryDisposition: 'STOCK', inventoryItemId,
        }], companyId, facilityId) },
      },
    });
  });

  afterAll(async () => {
    await db?.company.delete({ where: { id: companyId } }).catch(() => undefined);
    await db?.$disconnect();
  });

  it('persists checked STOCK mapping and receives exactly once across idempotent replay', async () => {
    const convertedLine = await db.purchaseOrderItem.findUniqueOrThrow({ where: { id_companyId: { id: itemId, companyId } } });
    expect(convertedLine).toMatchObject({ inventoryDisposition: 'STOCK', inventoryItemId });
    // Make the lifecycle state transition explicit in this isolated fixture;
    // receipt must never infer a receivable state from a draft/approval row.
    await db.purchaseOrder.update({ where: { id: poId }, data: { status: PurchaseOrderStatus.SENT } });
    const actor = { id: actorId, companyId, name: 'Task4 manager', role: UserRole.MANAGER };
    const body = { items: [{ purchaseOrderItemId: itemId, quantity: '1', inventoryItemId }] };
    const first = await receivePurchaseOrder(db as any, actor, poId, body, `receipt-${suffix}`);
    const replay = await receivePurchaseOrder(db as any, actor, poId, body, `receipt-${suffix}`);
    expect(first.replayed).toBe(false);
    expect(replay).toMatchObject({ replayed: true, result: first.result });
    const inventory = await db.inventoryItem.findUniqueOrThrow({ where: { id_companyId: { id: inventoryItemId, companyId } } });
    expect(inventory.currentStock.toString()).toBe('8');
    expect(await db.stockMovement.count({ where: { companyId, inventoryItemId } })).toBe(1);
    expect(await db.purchaseReceipt.count({ where: { companyId, purchaseOrderId: poId } })).toBe(1);
    expect(await db.purchaseReceiptLine.count({ where: { companyId, purchaseOrderItemId: itemId } })).toBe(1);
  });
});
