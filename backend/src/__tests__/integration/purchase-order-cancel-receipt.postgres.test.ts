import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PrismaClient,
  MaterialRequestStatus,
  NotificationOutboxChannel,
  NotificationOutboxStatus,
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
import { resolveMaterialRequestAllowedActions } from '../../services/procurementAuthorizationService';
import { writeProcurementOutbox } from '../../services/procurementCommandService';
import {
  processNotificationOutboxRow,
  replayNotificationOutbox,
} from '../../services/notificationOutboxService';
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
  const ownedCompanyIds = new Set([companyId]);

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
    if (!db) return;
    const companyIds = [...ownedCompanyIds];
    try {
      await db.$transaction(async (tx) => {
        await tx.notification.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.purchaseReceiptLine.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.purchaseReceipt.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.stockMovement.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.inventoryCommand.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.procurementCommand.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.procurementAudit.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.purchaseOrderItem.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.purchaseOrder.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.materialRequestItem.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.materialRequest.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.emailDeliveryEvent.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.notificationOutbox.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.company.deleteMany({ where: { id: { in: companyIds } } });
      });
      expect(await db.company.count({ where: { id: { in: companyIds } } })).toBe(0);
      expect(await db.notificationOutbox.count({ where: { companyId: { in: companyIds } } })).toBe(0);
      expect(await db.purchaseReceipt.count({ where: { companyId: { in: companyIds } } })).toBe(0);
    } finally {
      await db.$disconnect();
    }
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

  it('commits cancellation without writing an outbox row for a recipient revoked before production', async () => {
    const recipientId = crypto.randomUUID();
    const requestId = crypto.randomUUID();
    await db.user.create({
      data: {
        id: recipientId,
        companyId,
        email: `revoked-before-${suffix}@example.test`,
        passwordHash: 'not-used',
        name: 'Revoked before producer',
        role: UserRole.TECHNICIAN,
      },
    });
    const assignment = await db.facilityAssignment.create({
      data: {
        id: crypto.randomUUID(),
        companyId,
        facilityId,
        userId: recipientId,
      },
    });
    await db.materialRequest.create({
      data: {
        id: requestId,
        companyId,
        facilityId,
        requestedById: recipientId,
        status: MaterialRequestStatus.DRAFT,
        reason: 'Producer revocation fixture',
        version: 1,
      },
    });
    await db.facilityAssignment.delete({
      where: { id: assignment.id },
    });

    const result = await cancelMaterialRequestDurable(
      db as any,
      { id: managerId, companyId, name: 'Task9 manager', role: UserRole.MANAGER },
      requestId,
      1,
      `revoked-before-producer-${suffix}`,
    );

    expect(await db.materialRequest.findUniqueOrThrow({
      where: { id_companyId: { id: requestId, companyId } },
    })).toMatchObject({ status: MaterialRequestStatus.CANCELLED, version: 2 });
    expect(await db.notificationOutbox.count({
      where: { companyId, domainEventId: result.commandId, recipientId },
    })).toBe(0);
    expect(await db.procurementAudit.count({
      where: { companyId, materialRequestId: requestId, action: 'CANCEL' },
    })).toBe(1);
    expect(await db.procurementCommand.count({
      where: { companyId, materialRequestId: requestId, status: ProcurementCommandStatus.COMPLETED },
    })).toBe(1);
  });

  it('filters cross-tenant/facility recipients, exempts admins, and keeps assigned recipients', async () => {
    const otherFacilityId = crypto.randomUUID();
    const otherCompanyId = crypto.randomUUID();
    ownedCompanyIds.add(otherCompanyId);
    const wrongFacilityRecipientId = crypto.randomUUID();
    const foreignRecipientId = crypto.randomUUID();
    const adminRecipientId = crypto.randomUUID();
    const assignedRecipientId = crypto.randomUUID();
    await db.facility.create({
      data: { id: otherFacilityId, companyId, name: 'Other Task9 facility' },
    });
    await db.company.create({
      data: {
        id: otherCompanyId,
        name: 'Task9 foreign tenant',
        subdomain: `${suffix}-foreign`,
      },
    });
    await db.user.createMany({
      data: [
        {
          id: wrongFacilityRecipientId,
          companyId,
          email: `wrong-facility-${suffix}@example.test`,
          passwordHash: 'not-used',
          name: 'Wrong facility',
          role: UserRole.TECHNICIAN,
        },
        {
          id: foreignRecipientId,
          companyId: otherCompanyId,
          email: `foreign-${suffix}@example.test`,
          passwordHash: 'not-used',
          name: 'Foreign recipient',
          role: UserRole.TECHNICIAN,
        },
        {
          id: adminRecipientId,
          companyId,
          email: `admin-recipient-${suffix}@example.test`,
          passwordHash: 'not-used',
          name: 'Tenant admin recipient',
          role: UserRole.ADMIN,
        },
        {
          id: assignedRecipientId,
          companyId,
          email: `assigned-recipient-${suffix}@example.test`,
          passwordHash: 'not-used',
          name: 'Assigned recipient',
          role: UserRole.TECHNICIAN,
        },
      ],
    });
    await db.facilityAssignment.createMany({
      data: [
        {
          id: crypto.randomUUID(),
          companyId,
          facilityId: otherFacilityId,
          userId: wrongFacilityRecipientId,
        },
        {
          id: crypto.randomUUID(),
          companyId,
          facilityId,
          userId: assignedRecipientId,
        },
      ],
    });
    const actor = {
      id: managerId,
      companyId,
      name: 'Task9 manager',
      role: UserRole.MANAGER,
    };
    const notification = (userId: string) => [{
      userId,
      actionUrl: '/material-requests/scope-test',
      title: 'Scope test',
      message: 'Scope test',
      eventType: 'MATERIAL_REQUEST_CANCELLED',
    }];
    const wrongFacilityEvent = crypto.randomUUID();
    const foreignEvent = crypto.randomUUID();
    const adminEvent = crypto.randomUUID();
    const assignedEvent = crypto.randomUUID();

    await db.$transaction(async (tx) => {
      await writeProcurementOutbox(
        tx as any,
        actor,
        companyId,
        facilityId,
        wrongFacilityEvent,
        notification(wrongFacilityRecipientId),
      );
      await writeProcurementOutbox(
        tx as any,
        actor,
        companyId,
        facilityId,
        foreignEvent,
        notification(foreignRecipientId),
      );
      await writeProcurementOutbox(
        tx as any,
        actor,
        companyId,
        facilityId,
        adminEvent,
        notification(adminRecipientId),
      );
      await writeProcurementOutbox(
        tx as any,
        actor,
        companyId,
        facilityId,
        assignedEvent,
        notification(assignedRecipientId),
      );
    });

    expect(await db.notificationOutbox.count({
      where: { companyId, domainEventId: { in: [wrongFacilityEvent, foreignEvent] } },
    })).toBe(0);
    expect(await db.notificationOutbox.count({
      where: { companyId, domainEventId: adminEvent, recipientId: adminRecipientId },
    })).toBe(1);
    expect(await db.notificationOutbox.count({
      where: { companyId, domainEventId: assignedEvent, recipientId: assignedRecipientId },
    })).toBe(1);
  });

  it('dead-letters both channels when access is revoked after PENDING and blocks replay', async () => {
    const recipientId = crypto.randomUUID();
    const requestId = crypto.randomUUID();
    await db.user.create({
      data: {
        id: recipientId,
        companyId,
        email: `revoked-after-${suffix}@example.test`,
        passwordHash: 'not-used',
        name: 'Revoked after producer',
        role: UserRole.TECHNICIAN,
      },
    });
    const assignment = await db.facilityAssignment.create({
      data: {
        id: crypto.randomUUID(),
        companyId,
        facilityId,
        userId: recipientId,
      },
    });
    await db.notificationPreference.create({
      data: {
        companyId,
        userId: recipientId,
        channel: NotificationOutboxChannel.EMAIL,
        type: 'MATERIAL_REQUEST_CANCELLED',
        enabled: true,
      },
    });
    await db.materialRequest.create({
      data: {
        id: requestId,
        companyId,
        facilityId,
        requestedById: recipientId,
        status: MaterialRequestStatus.DRAFT,
        reason: 'Dispatcher revocation fixture',
        version: 1,
      },
    });
    const result = await cancelMaterialRequestDurable(
      db as any,
      { id: managerId, companyId, name: 'Task9 manager', role: UserRole.MANAGER },
      requestId,
      1,
      `revoked-after-producer-${suffix}`,
    );
    const pending = await db.notificationOutbox.findMany({
      where: { companyId, domainEventId: result.commandId, recipientId },
      orderBy: { channel: 'asc' },
    });
    expect(pending.map((row) => row.channel).sort()).toEqual([
      NotificationOutboxChannel.EMAIL,
      NotificationOutboxChannel.IN_APP,
    ]);
    expect(pending.every((row) => row.status === NotificationOutboxStatus.PENDING)).toBe(true);
    await db.facilityAssignment.delete({
      where: { id: assignment.id },
    });

    for (const pendingRow of pending) {
      const lockToken = crypto.randomUUID();
      const claimed = await db.notificationOutbox.update({
        where: { id_companyId: { id: pendingRow.id, companyId } },
        data: {
          status: NotificationOutboxStatus.PROCESSING,
          lockToken,
          lockExpiresAt: new Date(Date.now() + 60_000),
          attemptCount: { increment: 1 },
          lastAttemptAt: new Date(),
        },
      });
      await expect(processNotificationOutboxRow(
        db as any,
        { ...claimed, lockToken } as any,
      )).resolves.toBe('dead');
    }

    const terminal = await db.notificationOutbox.findMany({
      where: { companyId, domainEventId: result.commandId, recipientId },
    });
    expect(terminal).toHaveLength(2);
    expect(terminal.every((row) => (
      row.status === NotificationOutboxStatus.DEAD_LETTER
      && row.lastError === 'NOTIFICATION_RECIPIENT_FACILITY_ACCESS_REVOKED'
      && row.lockToken === null
      && row.lockExpiresAt === null
    ))).toBe(true);
    expect(await db.notification.count({
      where: { companyId, outboxId: { in: terminal.map((row) => row.id) } },
    })).toBe(0);
    const email = terminal.find((row) => row.channel === NotificationOutboxChannel.EMAIL);
    expect(email).toMatchObject({
      deliveryStatus: null,
      submittedAt: null,
      providerMessageId: null,
      transportMessageId: null,
    });
    for (const row of terminal) {
      await expect(replayNotificationOutbox(db as any, companyId, row.id)).resolves.toBe(false);
    }
    expect((await db.notificationOutbox.findMany({
      where: { companyId, domainEventId: result.commandId, recipientId },
    })).every((row) => (
      row.status === NotificationOutboxStatus.DEAD_LETTER
      && row.lastError === 'NOTIFICATION_RECIPIENT_FACILITY_ACCESS_REVOKED'
    ))).toBe(true);
  });

  it.each([UserRole.VIEWER, UserRole.REQUESTER])(
    'keeps a %s owner out of submit/cancel/reopen service and UI contracts',
    async (role) => {
      const ownerId = crypto.randomUUID();
      const draftId = crypto.randomUUID();
      const rejectedId = crypto.randomUUID();
      await db.user.create({
        data: {
          id: ownerId,
          companyId,
          email: `${role.toLowerCase()}-owner-${suffix}@example.test`,
          passwordHash: 'not-used',
          name: `${role} owner`,
          role,
        },
      });
      await db.facilityAssignment.create({
        data: {
          id: crypto.randomUUID(),
          companyId,
          facilityId,
          userId: ownerId,
        },
      });
      await db.materialRequest.createMany({
        data: [
          {
            id: draftId,
            companyId,
            facilityId,
            requestedById: ownerId,
            status: MaterialRequestStatus.DRAFT,
            reason: `${role} draft`,
            version: 1,
          },
          {
            id: rejectedId,
            companyId,
            facilityId,
            requestedById: ownerId,
            status: MaterialRequestStatus.REJECTED,
            reason: `${role} rejected`,
            rejectionReason: 'Rejected',
            version: 1,
          },
        ],
      });
      const owner = { id: ownerId, companyId, name: `${role} owner`, role };

      await expect(cancelMaterialRequestDurable(
        db as any,
        owner,
        draftId,
        1,
        `${role}-owner-cancel-${suffix}`,
      )).rejects.toMatchObject({ code: 'PROCUREMENT_CANCEL_FORBIDDEN' });
      await expect(reopenMaterialRequestDurable(
        db as any,
        owner,
        rejectedId,
        1,
        `${role}-owner-reopen-${suffix}`,
      )).rejects.toMatchObject({ code: 'PROCUREMENT_REOPEN_FORBIDDEN' });
      await expect(resolveMaterialRequestAllowedActions(
        db as any,
        owner,
        { companyId, facilityId, status: 'DRAFT', requestedById: ownerId },
      )).resolves.toEqual([]);
      await expect(resolveMaterialRequestAllowedActions(
        db as any,
        owner,
        { companyId, facilityId, status: 'PENDING_APPROVAL', requestedById: ownerId },
      )).resolves.toEqual([]);
      await expect(resolveMaterialRequestAllowedActions(
        db as any,
        owner,
        { companyId, facilityId, status: 'REJECTED', requestedById: ownerId },
      )).resolves.toEqual([]);
      expect(await db.materialRequest.findMany({
        where: { companyId, id: { in: [draftId, rejectedId] } },
        select: { id: true, status: true, version: true },
        orderBy: { id: 'asc' },
      })).toEqual(expect.arrayContaining([
        { id: draftId, status: MaterialRequestStatus.DRAFT, version: 1 },
        { id: rejectedId, status: MaterialRequestStatus.REJECTED, version: 1 },
      ]));
      expect(await db.procurementCommand.count({
        where: { companyId, materialRequestId: { in: [draftId, rejectedId] } },
      })).toBe(0);
      expect(await db.procurementAudit.count({
        where: { companyId, materialRequestId: { in: [draftId, rejectedId] } },
      })).toBe(0);
    },
  );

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
