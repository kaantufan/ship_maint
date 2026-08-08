import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient, UserRole, MaterialRequestStatus } from '@prisma/client';
import { receivePurchaseOrder } from '../../services/purchaseReceiptService';
import { approvePurchaseOrderDurable, convertMaterialRequestDurable, sendPurchaseOrderDurable } from '../../services/procurementWorkflowService';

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
  const requesterId = crypto.randomUUID();
  const adminId = crypto.randomUUID();
  const inventoryItemId = crypto.randomUUID();
  const requestId = crypto.randomUUID();

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url: integrationUrl } } });
    await db.company.create({ data: { id: companyId, name: 'Task4 isolated', subdomain: suffix } });
    await db.facility.create({ data: { id: facilityId, companyId, name: 'Task4 facility' } });
    await db.user.create({ data: { id: actorId, companyId, email: `${suffix}@example.test`, passwordHash: 'not-used', name: 'Task4 manager', role: UserRole.MANAGER } });
    await db.user.create({ data: { id: requesterId, companyId, email: `requester-${suffix}@example.test`, passwordHash: 'not-used', name: 'Task4 requester', role: UserRole.TECHNICIAN } });
    await db.user.create({ data: { id: adminId, companyId, email: `admin-${suffix}@example.test`, passwordHash: 'not-used', name: 'Task4 admin', role: UserRole.ADMIN } });
    await db.facilityAssignment.create({ data: { id: crypto.randomUUID(), companyId, facilityId, userId: actorId } });
    await db.inventoryItem.create({ data: { id: inventoryItemId, companyId, facilityId, name: 'Task4 filter', unit: 'piece', currentStock: 7, minimumStock: 0 } });
    await db.materialRequest.create({ data: { id: requestId, companyId, facilityId, requestedById: requesterId, approvedById: adminId, approvedAt: new Date(), status: MaterialRequestStatus.APPROVED, reason: 'Task4 filter', items: { create: { id: crypto.randomUUID(), inventoryItemId, quantity: '1', unitSnapshot: 'piece', itemNameSnapshot: 'Task4 filter' } } } });
  });

  afterAll(async () => {
    if (!db) return;
    try {
      await db.$transaction(async (tx) => {
        await tx.notification.deleteMany({ where: { companyId } });
        await tx.purchaseReceiptLine.deleteMany({ where: { companyId } });
        await tx.purchaseReceipt.deleteMany({ where: { companyId } });
        await tx.stockMovement.deleteMany({ where: { companyId } });
        await tx.inventoryCommand.deleteMany({ where: { companyId } });
        await tx.procurementCommand.deleteMany({ where: { companyId } });
        await tx.procurementAudit.deleteMany({ where: { companyId } });
        await tx.purchaseOrderItem.deleteMany({ where: { companyId } });
        await tx.purchaseOrder.deleteMany({ where: { companyId } });
        await tx.materialRequestItem.deleteMany({ where: { companyId } });
        await tx.materialRequest.deleteMany({ where: { companyId } });
        await tx.emailDeliveryEvent.deleteMany({ where: { companyId } });
        await tx.notificationOutbox.deleteMany({ where: { companyId } });
        await tx.company.delete({ where: { id: companyId } });
      });
      expect(await db.company.count({ where: { id: companyId } })).toBe(0);
      expect(await db.stockMovement.count({ where: { companyId } })).toBe(0);
      expect(await db.purchaseReceipt.count({ where: { companyId } })).toBe(0);
    } finally {
      await db.$disconnect();
    }
  });

  it('persists checked STOCK mapping and receives exactly once across idempotent replay', async () => {
    const manager = { id: actorId, companyId, name: 'Task4 manager', role: UserRole.MANAGER };
    const admin = { id: adminId, companyId, name: 'Task4 admin', role: UserRole.ADMIN };
    const converted = await convertMaterialRequestDurable(db as any, manager, requestId, 1, { vendorName: 'isolated' }, `convert-${suffix}`);
    const poId = (converted.result as any).id;
    const convertedLine = await db.purchaseOrderItem.findFirstOrThrow({ where: { purchaseOrderId: poId, companyId } });
    expect(convertedLine).toMatchObject({ inventoryDisposition: 'STOCK', inventoryItemId });
    const approved = await approvePurchaseOrderDurable(db as any, admin, poId, 1, `approve-${suffix}`);
    await sendPurchaseOrderDurable(db as any, manager, poId, (approved.result as any).version, `send-${suffix}`);
    const body = { items: [{ purchaseOrderItemId: convertedLine.id, quantity: '1', inventoryItemId }] };
    const first = await receivePurchaseOrder(db as any, manager, poId, body, `receipt-${suffix}`);
    const replay = await receivePurchaseOrder(db as any, manager, poId, body, `receipt-${suffix}`);
    expect(first.replayed).toBe(false);
    expect(replay).toMatchObject({ replayed: true, result: first.result });
    expect(replay.commandId).toBe(first.commandId);
    await expect(receivePurchaseOrder(db as any, manager, poId, body, `receipt-other-${suffix}`))
      .rejects.toMatchObject({ statusCode: 409, code: 'PROCUREMENT_RECEIPT_STATE_CONFLICT' });
    await expect(receivePurchaseOrder(db as any, manager, poId, {
      items: [{ purchaseOrderItemId: convertedLine.id, quantity: '0.5', inventoryItemId }],
    }, `receipt-${suffix}`)).rejects.toMatchObject({
      statusCode: 409,
      code: 'PROCUREMENT_IDEMPOTENCY_KEY_REUSE',
    });
    const inventory = await db.inventoryItem.findUniqueOrThrow({ where: { id_companyId: { id: inventoryItemId, companyId } } });
    expect(inventory.currentStock.toString()).toBe('8');
    expect(await db.stockMovement.count({ where: { companyId, inventoryItemId } })).toBe(1);
    expect(await db.purchaseReceipt.count({ where: { companyId, purchaseOrderId: poId } })).toBe(1);
    expect(await db.purchaseReceiptLine.count({ where: { companyId, purchaseOrderItemId: convertedLine.id } })).toBe(1);
  });
});
