import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PrismaClient,
  MaterialRequestStatus,
  ProcurementCommandStatus,
  PurchaseOrderStatus,
  UserRole,
} from '@prisma/client';
import {
  cancelMaterialRequestDurable,
  cancelPurchaseOrderDurable,
  reopenMaterialRequestDurable,
  reopenPurchaseOrderDurable,
} from '../../services/procurementWorkflowService';
import { receivePurchaseOrder } from '../../services/purchaseReceiptService';

// This gate is opt-in and accepts only an explicitly supplied disposable
// database URL. It never falls back to DATABASE_URL or the production tunnel.
const integrationUrl = process.env.NERYTH_PO_CANCEL_RECEIPT_TEST_DATABASE_URL;
const integrationDescribe = integrationUrl ? describe : describe.skip;

integrationDescribe('purchase-order cancel versus receipt real PostgreSQL race', () => {
  let db: PrismaClient;
  const suffix = `po-cancel-receipt-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const companyId = crypto.randomUUID();
  const facilityId = crypto.randomUUID();
  const managerId = crypto.randomUUID();
  const technicianId = crypto.randomUUID();
  const otherTechnicianId = crypto.randomUUID();
  const inventoryItemId = crypto.randomUUID();
  const purchaseOrderId = crypto.randomUUID();
  const purchaseOrderItemId = crypto.randomUUID();
  const rejectedRequestId = crypto.randomUUID();
  const draftRequestId = crypto.randomUUID();
  const rejectedPurchaseOrderId = crypto.randomUUID();

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url: integrationUrl } } });
    await db.company.create({ data: { id: companyId, name: 'Task9 isolated', subdomain: suffix } });
    await db.facility.create({ data: { id: facilityId, companyId, name: 'Task9 facility' } });
    await db.user.create({
      data: {
        id: managerId,
        companyId,
        email: `manager-${suffix}@example.test`,
        passwordHash: 'not-used',
        name: 'Task9 manager',
        role: UserRole.MANAGER,
      },
    });
    await db.user.create({
      data: {
        id: technicianId,
        companyId,
        email: `technician-${suffix}@example.test`,
        passwordHash: 'not-used',
        name: 'Task9 technician',
        role: UserRole.TECHNICIAN,
      },
    });
    await db.user.create({
      data: {
        id: otherTechnicianId,
        companyId,
        email: `other-technician-${suffix}@example.test`,
        passwordHash: 'not-used',
        name: 'Other technician',
        role: UserRole.TECHNICIAN,
      },
    });
    await db.facilityAssignment.createMany({
      data: [
        { id: crypto.randomUUID(), companyId, facilityId, userId: managerId },
        { id: crypto.randomUUID(), companyId, facilityId, userId: technicianId },
        { id: crypto.randomUUID(), companyId, facilityId, userId: otherTechnicianId },
      ],
    });
    await db.inventoryItem.create({
      data: {
        id: inventoryItemId,
        companyId,
        facilityId,
        name: 'Task9 stock item',
        unit: 'piece',
        currentStock: 0,
        minimumStock: 0,
      },
    });
    await db.purchaseOrder.create({
      data: {
        id: purchaseOrderId,
        companyId,
        facilityId,
        poNumber: `PO-${suffix}`,
        vendorName: 'Task9 supplier',
        status: PurchaseOrderStatus.SENT,
        createdById: technicianId,
        createdByNameSnapshot: 'Task9 technician',
        version: 1,
        items: {
          create: {
            id: purchaseOrderItemId,
            facilityId,
            description: 'Task9 stock item',
            quantity: 1,
            unitPrice: 1,
            totalPrice: 1,
            receivedQty: 0,
            quantityDecimal: '1',
            unitPriceDecimal: '1',
            totalPriceDecimal: '1',
            receivedQuantityDecimal: '0',
            inventoryItemId,
            inventoryDisposition: 'STOCK',
          },
        },
      },
    });
    await db.materialRequest.createMany({
      data: [
        {
          id: rejectedRequestId,
          companyId,
          facilityId,
          requestedById: technicianId,
          approvedById: managerId,
          status: MaterialRequestStatus.REJECTED,
          reason: 'Rejected request',
          rejectionReason: 'Wrong specification',
          approvedAt: new Date(),
          submittedAt: new Date(),
          version: 1,
        },
        {
          id: draftRequestId,
          companyId,
          facilityId,
          requestedById: technicianId,
          status: MaterialRequestStatus.DRAFT,
          reason: 'Draft request',
          version: 1,
        },
      ],
    });
    await db.purchaseOrder.create({
      data: {
        id: rejectedPurchaseOrderId,
        companyId,
        facilityId,
        poNumber: `PO-REJECTED-${suffix}`,
        vendorName: 'Task9 rejected supplier',
        status: PurchaseOrderStatus.REJECTED,
        notes: 'Commercial note must survive',
        rejectionReason: 'Budget was not approved',
        createdById: technicianId,
        createdByNameSnapshot: 'Task9 technician',
        version: 1,
      },
    });
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  it('commits exactly one side and rolls every losing-side effect back', async () => {
    const manager = {
      id: managerId,
      companyId,
      name: 'Task9 manager',
      role: UserRole.MANAGER,
    };
    const technician = {
      id: technicianId,
      companyId,
      name: 'Task9 technician',
      role: UserRole.TECHNICIAN,
    };
    const cancelKey = `cancel-${suffix}`;
    const receiptKey = `receipt-${suffix}`;
    const receiptBody = {
      items: [{
        purchaseOrderItemId,
        quantity: '1',
        inventoryItemId,
      }],
    };

    const [cancel, receipt] = await Promise.allSettled([
      cancelPurchaseOrderDurable(db as any, manager, purchaseOrderId, 1, cancelKey),
      receivePurchaseOrder(db as any, technician, purchaseOrderId, receiptBody, receiptKey),
    ]);
    expect([cancel.status, receipt.status].sort()).toEqual(['fulfilled', 'rejected']);

    const order = await db.purchaseOrder.findUniqueOrThrow({
      where: { id_companyId: { id: purchaseOrderId, companyId } },
      include: { items: true },
    });
    const receiptCount = await db.purchaseReceipt.count({ where: { companyId, purchaseOrderId } });
    const receiptLineCount = await db.purchaseReceiptLine.count({ where: { companyId, purchaseOrderItemId } });
    const movementCount = await db.stockMovement.count({ where: { companyId, inventoryItemId } });
    const inventory = await db.inventoryItem.findUniqueOrThrow({
      where: { id_companyId: { id: inventoryItemId, companyId } },
    });
    const lifecycleAudits = await db.procurementAudit.findMany({
      where: { companyId, purchaseOrderId, action: { in: ['CANCEL', 'RECEIVE'] } },
    });
    const completedCommands = await db.procurementCommand.count({
      where: { companyId, purchaseOrderId, status: ProcurementCommandStatus.COMPLETED },
    });

    expect(order.version).toBe(2);
    expect(lifecycleAudits).toHaveLength(1);
    expect(completedCommands).toBe(1);

    if (cancel.status === 'fulfilled') {
      expect(order.status).toBe(PurchaseOrderStatus.CANCELLED);
      expect(receiptCount).toBe(0);
      expect(receiptLineCount).toBe(0);
      expect(movementCount).toBe(0);
      expect(inventory.currentStock.toString()).toBe('0');
      expect(order.items[0].receivedQuantityDecimal.toString()).toBe('0');
      expect(lifecycleAudits[0].action).toBe('CANCEL');
      const replay = await cancelPurchaseOrderDurable(db as any, manager, purchaseOrderId, 1, cancelKey);
      expect(replay).toMatchObject({ replayed: true, commandId: cancel.value.commandId });
    } else {
      if (receipt.status !== 'fulfilled') throw receipt.reason;
      expect(order.status).toBe(PurchaseOrderStatus.RECEIVED);
      expect(receiptCount).toBe(1);
      expect(receiptLineCount).toBe(1);
      expect(movementCount).toBe(1);
      expect(inventory.currentStock.toString()).toBe('1');
      expect(order.items[0].receivedQuantityDecimal.toString()).toBe('1');
      expect(lifecycleAudits[0].action).toBe('RECEIVE');
      const replay = await receivePurchaseOrder(db as any, technician, purchaseOrderId, receiptBody, receiptKey);
      expect(replay).toMatchObject({ replayed: true, commandId: receipt.value.commandId });
    }
  });

  it('replays MR reopen and cancel exactly once while terminal new keys fail', async () => {
    const manager = {
      id: managerId,
      companyId,
      name: 'Task9 manager',
      role: UserRole.MANAGER,
    };
    const otherTechnician = {
      id: otherTechnicianId,
      companyId,
      name: 'Other technician',
      role: UserRole.TECHNICIAN,
    };
    const reopenKey = `mr-reopen-${suffix}`;
    const firstReopen = await reopenMaterialRequestDurable(
      db as any,
      manager,
      rejectedRequestId,
      1,
      reopenKey,
    );
    const replayedReopen = await reopenMaterialRequestDurable(
      db as any,
      manager,
      rejectedRequestId,
      1,
      reopenKey,
    );
    expect(replayedReopen).toMatchObject({ replayed: true, commandId: firstReopen.commandId });
    await expect(reopenMaterialRequestDurable(
      db as any,
      manager,
      rejectedRequestId,
      2,
      reopenKey,
    )).rejects.toMatchObject({ code: 'PROCUREMENT_IDEMPOTENCY_KEY_REUSE' });
    await expect(reopenMaterialRequestDurable(
      db as any,
      manager,
      rejectedRequestId,
      2,
      `${reopenKey}-new`,
    )).rejects.toMatchObject({ code: 'PROCUREMENT_VERSION_CONFLICT' });
    await expect(cancelMaterialRequestDurable(
      db as any,
      otherTechnician,
      draftRequestId,
      1,
      `mr-cross-role-${suffix}`,
    )).rejects.toMatchObject({ code: 'PROCUREMENT_CANCEL_FORBIDDEN' });

    const cancelKey = `mr-cancel-${suffix}`;
    const firstCancel = await cancelMaterialRequestDurable(
      db as any,
      manager,
      draftRequestId,
      1,
      cancelKey,
    );
    const replayedCancel = await cancelMaterialRequestDurable(
      db as any,
      manager,
      draftRequestId,
      1,
      cancelKey,
    );
    expect(replayedCancel).toMatchObject({ replayed: true, commandId: firstCancel.commandId });
    await expect(cancelMaterialRequestDurable(
      db as any,
      manager,
      draftRequestId,
      2,
      cancelKey,
    )).rejects.toMatchObject({ code: 'PROCUREMENT_IDEMPOTENCY_KEY_REUSE' });
    await expect(cancelMaterialRequestDurable(
      db as any,
      manager,
      draftRequestId,
      2,
      `${cancelKey}-new`,
    )).rejects.toMatchObject({ code: 'PROCUREMENT_VERSION_CONFLICT' });

    const reopened = await db.materialRequest.findUniqueOrThrow({
      where: { id_companyId: { id: rejectedRequestId, companyId } },
    });
    expect(reopened).toMatchObject({
      status: MaterialRequestStatus.DRAFT,
      rejectionReason: null,
      approvedById: null,
      approvedAt: null,
      submittedAt: null,
      version: 2,
    });
    const cancelled = await db.materialRequest.findUniqueOrThrow({
      where: { id_companyId: { id: draftRequestId, companyId } },
    });
    expect(cancelled).toMatchObject({ status: MaterialRequestStatus.CANCELLED, version: 2 });
    expect(await db.procurementAudit.count({
      where: { companyId, materialRequestId: rejectedRequestId, action: 'REOPEN' },
    })).toBe(1);
    expect(await db.procurementAudit.count({
      where: { companyId, materialRequestId: draftRequestId, action: 'CANCEL' },
    })).toBe(1);
    expect(await db.notificationOutbox.count({
      where: {
        companyId,
        domainEventId: { in: [firstReopen.commandId, firstCancel.commandId] },
        channel: 'IN_APP',
      },
    })).toBe(2);
  });

  it('replays PO reopen exactly once, clears only rejection data, and preserves notes', async () => {
    const manager = {
      id: managerId,
      companyId,
      name: 'Task9 manager',
      role: UserRole.MANAGER,
    };
    const key = `po-reopen-${suffix}`;
    const first = await reopenPurchaseOrderDurable(
      db as any,
      manager,
      rejectedPurchaseOrderId,
      1,
      key,
    );
    const replay = await reopenPurchaseOrderDurable(
      db as any,
      manager,
      rejectedPurchaseOrderId,
      1,
      key,
    );
    expect(replay).toMatchObject({ replayed: true, commandId: first.commandId });
    await expect(reopenPurchaseOrderDurable(
      db as any,
      manager,
      rejectedPurchaseOrderId,
      2,
      key,
    )).rejects.toMatchObject({ code: 'PROCUREMENT_IDEMPOTENCY_KEY_REUSE' });
    await expect(reopenPurchaseOrderDurable(
      db as any,
      manager,
      rejectedPurchaseOrderId,
      2,
      `${key}-new`,
    )).rejects.toMatchObject({ code: 'PROCUREMENT_VERSION_CONFLICT' });

    const order = await db.purchaseOrder.findUniqueOrThrow({
      where: { id_companyId: { id: rejectedPurchaseOrderId, companyId } },
    });
    expect(order).toMatchObject({
      status: PurchaseOrderStatus.DRAFT,
      rejectionReason: null,
      notes: 'Commercial note must survive',
      version: 2,
    });
    expect(await db.procurementAudit.count({
      where: { companyId, purchaseOrderId: rejectedPurchaseOrderId, action: 'REOPEN' },
    })).toBe(1);
    expect(await db.notificationOutbox.count({
      where: { companyId, domainEventId: first.commandId, eventType: 'PURCHASE_ORDER_REOPENED' },
    })).toBe(1);
  });
});
