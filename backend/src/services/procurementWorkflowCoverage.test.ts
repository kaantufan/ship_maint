import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MaterialRequestStatus, Prisma, PurchaseOrderStatus, UserRole } from '@prisma/client';

const mocks = vi.hoisted(() => ({
  executeProcurementCommand: vi.fn(),
  writeProcurementAudit: vi.fn(),
  writeProcurementOutbox: vi.fn(),
  assertCanApproveMaterialRequest: vi.fn(),
  assertCanApprovePurchaseOrder: vi.fn(),
  isMaterialRequestWriterRole: vi.fn((role: UserRole) => (
    [UserRole.TECHNICIAN, UserRole.MANAGER, UserRole.ADMIN, UserRole.SUPER_ADMIN] as UserRole[]
  ).includes(role)),
  resolveMaterialRequestApprovers: vi.fn(),
  resolvePurchaseOrderApprovers: vi.fn(),
  buildNestedPurchaseOrderItems: vi.fn((items: unknown[]) => items),
  purchaseOrderService: { create: vi.fn(), update: vi.fn() },
}));

vi.mock('./procurementCommandService', () => ({
  executeProcurementCommand: mocks.executeProcurementCommand,
  writeProcurementAudit: mocks.writeProcurementAudit,
  writeProcurementOutbox: mocks.writeProcurementOutbox,
}));
vi.mock('./procurementAuthorizationService', () => ({
  assertCanApproveMaterialRequest: mocks.assertCanApproveMaterialRequest,
  assertCanApprovePurchaseOrder: mocks.assertCanApprovePurchaseOrder,
  isMaterialRequestWriterRole: mocks.isMaterialRequestWriterRole,
  resolveMaterialRequestApprovers: mocks.resolveMaterialRequestApprovers,
  resolvePurchaseOrderApprovers: mocks.resolvePurchaseOrderApprovers,
}));
vi.mock('./purchaseOrderService', () => ({
  buildNestedPurchaseOrderItems: mocks.buildNestedPurchaseOrderItems,
  purchaseOrderService: mocks.purchaseOrderService,
}));

import {
  approveMaterialRequestDurable,
  approvePurchaseOrderDurable,
  cancelMaterialRequestDurable,
  cancelPurchaseOrderDurable,
  convertMaterialRequestDurable,
  createMaterialRequestDurable,
  createPurchaseOrderDurable,
  rejectMaterialRequestDurable,
  rejectPurchaseOrderDurable,
  reopenMaterialRequestDurable,
  reopenPurchaseOrderDurable,
  sendPurchaseOrderDurable,
  submitMaterialRequestDurable,
  submitPurchaseOrderDurable,
  updatePurchaseOrderDraftDurable,
} from './procurementWorkflowService';

const companyId = 'company-1';
const facilityId = 'facility-1';
const requestId = 'request-1';
const orderId = 'order-1';

const technician = { id: 'tech-1', companyId, name: 'Tech', role: UserRole.TECHNICIAN } as const;
const manager = { id: 'manager-1', companyId, name: 'Manager', role: UserRole.MANAGER } as const;
const viewer = { id: 'viewer-1', companyId, name: 'Viewer', role: UserRole.VIEWER } as const;
const requester = { id: 'requester-1', companyId, name: 'Requester', role: UserRole.REQUESTER } as const;

function requestRow(overrides: Record<string, unknown> = {}): any {
  return {
    id: requestId,
    companyId,
    facilityId,
    requestedById: technician.id,
    status: MaterialRequestStatus.DRAFT,
    version: 1,
    reason: 'Need filters',
    requestedBy: { id: technician.id, name: technician.name, email: 'tech@example.test' },
    facility: { id: facilityId, name: 'Workshop' },
    items: [{ id: 'request-line', inventoryItemId: 'inventory-1', quantity: new Prisma.Decimal('2'), itemNameSnapshot: 'Filter', partNumberSnapshot: 'F-1', unitSnapshot: 'piece' }],
    purchaseOrder: null,
    ...overrides,
  };
}

function orderRow(overrides: Record<string, unknown> = {}): any {
  return {
    id: orderId,
    companyId,
    facilityId,
    status: PurchaseOrderStatus.DRAFT,
    version: 1,
    poNumber: 'PO-1',
    createdById: technician.id,
    createdByName: technician.name,
    submittedById: technician.id,
    materialRequest: { requestedById: technician.id },
    facility: { id: facilityId, name: 'Workshop' },
    items: [{
      id: 'order-line',
      quantityDecimal: new Prisma.Decimal('2'),
      unitPriceDecimal: new Prisma.Decimal('1.5'),
      totalPriceDecimal: new Prisma.Decimal('3'),
      receivedQty: 0,
      receivedQuantityDecimal: new Prisma.Decimal('0'),
    }],
    _count: { receipts: 0 },
    ...overrides,
  };
}

function dbWith(rows: { request?: any; order?: any } = {}): any {
  const db: any = {
    facility: { findFirst: vi.fn().mockResolvedValue({ id: facilityId }) },
    facilityAssignment: { findFirst: vi.fn().mockResolvedValue({ id: 'assignment-1' }) },
    inventoryItem: {
      findMany: vi.fn().mockResolvedValue([{
        id: 'inventory-1', companyId, facilityId, deletedAt: null, name: 'Filter', unit: 'piece', partNumber: 'F-1',
      }]),
    },
    materialRequest: {
      findFirst: vi.fn().mockResolvedValue(rows.request ?? requestRow()),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      create: vi.fn().mockResolvedValue(requestRow()),
    },
    purchaseOrder: {
      findFirst: vi.fn().mockResolvedValue(rows.order ?? orderRow()),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      create: vi.fn().mockResolvedValue(orderRow({ status: PurchaseOrderStatus.PENDING_APPROVAL })),
    },
  };
  return db;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveMaterialRequestApprovers.mockResolvedValue({ managerIds: [manager.id], fallbackAdminIds: [], eligibleIds: [manager.id], mode: 'MANAGER' });
  mocks.resolvePurchaseOrderApprovers.mockResolvedValue({ managerIds: [manager.id], fallbackAdminIds: [], eligibleIds: [manager.id], mode: 'MANAGER' });
  mocks.assertCanApproveMaterialRequest.mockResolvedValue(undefined);
  mocks.assertCanApprovePurchaseOrder.mockResolvedValue(undefined);
  mocks.writeProcurementAudit.mockResolvedValue(undefined);
  mocks.writeProcurementOutbox.mockResolvedValue(undefined);
  mocks.purchaseOrderService.create.mockResolvedValue(orderRow());
  mocks.purchaseOrderService.update.mockResolvedValue(orderRow({ vendorName: 'Updated' }));
  mocks.executeProcurementCommand.mockImplementation(async (db: any, _actor: any, _input: any, authorize: any, handler: any, options: any = {}) => {
    await authorize();
    await options.authorizeInTransaction?.(db);
    const prepared = options.prepare ? await options.prepare(db) : undefined;
    return { result: await handler(db, 'command-1', prepared), replayed: false, commandId: 'command-1' };
  });
});

describe('procurement workflow durable command coverage', () => {
  it('rejects invalid actors, payloads, keys, and facilities before opening a command', async () => {
    const db = dbWith();
    await expect(createMaterialRequestDurable(db, viewer, { facilityId, reason: 'x', items: [] }, 'key')).rejects.toMatchObject({ code: 'PROCUREMENT_REQUEST_FORBIDDEN' });
    await expect(createMaterialRequestDurable(db, requester, { facilityId, reason: 'x', items: [] }, 'requester-key')).rejects.toMatchObject({ code: 'PROCUREMENT_REQUEST_FORBIDDEN' });
    await expect(createMaterialRequestDurable(db, technician, { facilityId, reason: 'x', items: [{ inventoryItemId: 'inventory-1', quantity: 1 }] }, 'key')).rejects.toMatchObject({ code: 'INVALID_DECIMAL' });
    await expect(createMaterialRequestDurable(db, technician, { facilityId, reason: 'x', items: [{ inventoryItemId: 'inventory-1', quantity: '1' }] }, '')).rejects.toMatchObject({ code: 'PROCUREMENT_IDEMPOTENCY_REQUIRED' });
    db.facility.findFirst.mockResolvedValueOnce(null);
    await expect(createMaterialRequestDurable(db, technician, { facilityId, reason: 'x', items: [{ inventoryItemId: 'inventory-1', quantity: '1' }] }, 'key')).rejects.toMatchObject({ code: 'FACILITY_NOT_FOUND' });

    await expect(createPurchaseOrderDurable(db, viewer, {}, 'key')).rejects.toMatchObject({ code: 'PROCUREMENT_CREATE_FORBIDDEN' });
    await expect(createPurchaseOrderDurable(db, technician, { facilityId, vendorName: 'Vendor', items: [] }, 'key')).rejects.toMatchObject({ code: 'PROCUREMENT_INVALID_INPUT' });
    await expect(updatePurchaseOrderDraftDurable(db, technician, orderId, 0, {}, 'key')).rejects.toMatchObject({ code: 'PROCUREMENT_INVALID_VERSION' });
  });

  it('creates material requests and purchase-order drafts through one command preparation', async () => {
    const db = dbWith();
    const material = await createMaterialRequestDurable(db, technician, {
      facilityId, reason: 'Need filters', items: [{ inventoryItemId: 'inventory-1', quantity: '2.5' }],
    }, 'material-create');
    expect(material.result.items).toBeDefined();
    expect(db.materialRequest.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: MaterialRequestStatus.DRAFT, requestedById: technician.id }) }));

    const order = await createPurchaseOrderDurable(db, technician, {
      facilityId, vendorName: 'Vendor', vendorEmail: 'vendor@example.test', expectedDate: '2026-07-20T00:00:00.000Z',
      items: [{ description: 'Filter', quantity: '2.5', unitPrice: '1.5' }],
    }, 'po-create');
    expect(order.result.items).toBeDefined();
    expect(mocks.purchaseOrderService.create).toHaveBeenCalledWith(expect.anything(), companyId, technician.id, expect.objectContaining({ id: expect.any(String), facilityId }));
  });

  it('updates a draft, submits material and purchase orders, and covers authorization guards', async () => {
    const db = dbWith();
    const updated = await updatePurchaseOrderDraftDurable(db, technician, orderId, 1, { vendorName: 'Updated', items: [{ description: 'Filter', quantity: '2', unitPrice: '1.5' }] }, 'update-key');
    expect(updated.result.vendorName).toBe('Updated');
    expect(mocks.purchaseOrderService.update).toHaveBeenCalledWith(expect.anything(), companyId, orderId, expect.objectContaining({ vendorName: 'Updated' }), true, 1);

    const submittedRequest = await submitMaterialRequestDurable(db, technician, requestId, 1, 'submit-request');
    expect(submittedRequest.result).toBeDefined();
    const submittedOrder = await submitPurchaseOrderDurable(db, technician, orderId, 1, 'submit-order');
    expect(submittedOrder.result).toBeDefined();

    await expect(updatePurchaseOrderDraftDurable(db, { ...technician, id: 'other-tech' }, orderId, 1, {}, 'forbidden')).rejects.toMatchObject({ code: 'PROCUREMENT_EDIT_FORBIDDEN' });
    await expect(submitMaterialRequestDurable(db, viewer, requestId, 1, 'viewer-submit')).rejects.toMatchObject({ code: 'PROCUREMENT_SUBMIT_FORBIDDEN' });
    await expect(submitMaterialRequestDurable(db, requester, requestId, 1, 'requester-submit')).rejects.toMatchObject({ code: 'PROCUREMENT_SUBMIT_FORBIDDEN' });
    await expect(submitPurchaseOrderDurable(db, { ...technician, id: 'other-tech' }, orderId, 1, 'other-submit')).rejects.toMatchObject({ code: 'PROCUREMENT_SUBMIT_FORBIDDEN' });
  });

  it('approves, rejects, converts, and propagates CAS conflicts for material requests', async () => {
    const db = dbWith({ request: requestRow({ status: MaterialRequestStatus.PENDING_APPROVAL, version: 2 }) });
    mocks.assertCanApproveMaterialRequest.mockClear();
    const approved = await approveMaterialRequestDurable(db, manager, requestId, 2, 'approve');
    expect(approved.result).toBeDefined();
    expect(mocks.assertCanApproveMaterialRequest).toHaveBeenCalledTimes(2);
    const rejected = await rejectMaterialRequestDurable(db, manager, requestId, 2, 'Already stocked', 'reject');
    expect(rejected.result).toBeDefined();
    await expect(rejectMaterialRequestDurable(db, manager, requestId, 2, '', 'bad-reason')).rejects.toMatchObject({ code: 'PROCUREMENT_INVALID_INPUT' });

    const convertible = dbWith({ request: requestRow({ status: MaterialRequestStatus.APPROVED, version: 2 }) });
    const converted = await convertMaterialRequestDurable(convertible, manager, requestId, 2, { vendorName: 'Vendor', notes: 'Quote' }, 'convert');
    expect(converted.result).toBeDefined();
    expect(convertible.purchaseOrder.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: PurchaseOrderStatus.PENDING_APPROVAL, materialRequestId: requestId }) }));
    expect(convertible.purchaseOrder.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        items: expect.objectContaining({
          create: [expect.objectContaining({ inventoryItemId: 'inventory-1', inventoryDisposition: 'STOCK' })],
        }),
      }),
    }));

    convertible.materialRequest.findFirst.mockResolvedValue(requestRow({ status: MaterialRequestStatus.DRAFT, version: 2 }));
    await expect(convertMaterialRequestDurable(convertible, manager, requestId, 2, { vendorName: 'Vendor' }, 'bad-state')).rejects.toMatchObject({ code: 'PROCUREMENT_VERSION_CONFLICT' });
  });

  it('reopens and cancels material requests with semantic metadata, audit, and outbox writes', async () => {
    const rejectedDb = dbWith({
      request: requestRow({
        status: MaterialRequestStatus.REJECTED,
        version: 4,
        rejectionReason: 'Wrong specification',
        approvedById: manager.id,
        approvedAt: new Date(),
        submittedAt: new Date(),
      }),
    });
    expect((await reopenMaterialRequestDurable(rejectedDb, technician, requestId, 4, 'mr-reopen')).result).toBeDefined();
    expect(rejectedDb.materialRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: MaterialRequestStatus.REJECTED, version: 4 }),
      data: expect.objectContaining({
        status: MaterialRequestStatus.DRAFT,
        rejectionReason: null,
        approvedById: null,
        approvedAt: null,
        submittedAt: null,
      }),
    }));
    expect(mocks.writeProcurementAudit).toHaveBeenCalledWith(expect.anything(), technician, expect.objectContaining({
      action: 'REOPEN',
      fromState: MaterialRequestStatus.REJECTED,
      toState: MaterialRequestStatus.DRAFT,
    }));

    const pendingDb = dbWith({
      request: requestRow({ status: MaterialRequestStatus.PENDING_APPROVAL, version: 2 }),
    });
    expect((await cancelMaterialRequestDurable(pendingDb, manager, requestId, 2, 'mr-cancel')).result).toBeDefined();
    expect(pendingDb.materialRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        status: { in: [MaterialRequestStatus.DRAFT, MaterialRequestStatus.PENDING_APPROVAL] },
        version: 2,
      }),
      data: expect.objectContaining({ status: MaterialRequestStatus.CANCELLED }),
    }));
    expect(mocks.writeProcurementOutbox).toHaveBeenCalledWith(
      expect.anything(),
      manager,
      companyId,
      facilityId,
      'command-1',
      [expect.objectContaining({ eventType: 'MATERIAL_REQUEST_CANCELLED', userId: technician.id })],
    );

    await expect(reopenMaterialRequestDurable(rejectedDb, { ...technician, id: 'other-tech' }, requestId, 4, 'forbidden-reopen'))
      .rejects.toMatchObject({ code: 'PROCUREMENT_REOPEN_FORBIDDEN' });
    await expect(cancelMaterialRequestDurable(pendingDb, viewer, requestId, 2, 'forbidden-cancel'))
      .rejects.toMatchObject({ code: 'PROCUREMENT_CANCEL_FORBIDDEN' });
  });

  it.each([UserRole.VIEWER, UserRole.REQUESTER])(
    'does not elevate a %s material-request owner into a lifecycle writer',
    async (role) => {
      const owner = { id: `${role.toLowerCase()}-owner`, companyId, name: role, role };
      const rejectedDb = dbWith({
        request: requestRow({
          requestedById: owner.id,
          requestedBy: { id: owner.id, name: owner.name, email: `${owner.id}@example.test` },
          status: MaterialRequestStatus.REJECTED,
          version: 3,
        }),
      });
      const draftDb = dbWith({
        request: requestRow({
          requestedById: owner.id,
          requestedBy: { id: owner.id, name: owner.name, email: `${owner.id}@example.test` },
          status: MaterialRequestStatus.DRAFT,
          version: 2,
        }),
      });

      await expect(reopenMaterialRequestDurable(
        rejectedDb,
        owner,
        requestId,
        3,
        `${owner.id}-reopen`,
      )).rejects.toMatchObject({ code: 'PROCUREMENT_REOPEN_FORBIDDEN' });
      await expect(cancelMaterialRequestDurable(
        draftDb,
        owner,
        requestId,
        2,
        `${owner.id}-cancel`,
      )).rejects.toMatchObject({ code: 'PROCUREMENT_CANCEL_FORBIDDEN' });
      expect(rejectedDb.materialRequest.updateMany).not.toHaveBeenCalled();
      expect(draftDb.materialRequest.updateMany).not.toHaveBeenCalled();
    },
  );

  it('rechecks the canonical lifecycle writer role inside the transaction callback', async () => {
    const mutableOwner: any = {
      id: technician.id,
      companyId,
      name: technician.name,
      role: UserRole.TECHNICIAN,
    };
    const db = dbWith({
      request: requestRow({
        requestedById: mutableOwner.id,
        status: MaterialRequestStatus.DRAFT,
        version: 2,
      }),
    });
    mocks.executeProcurementCommand.mockImplementationOnce(async (
      transactionDb: any,
      _actor: any,
      _input: any,
      authorize: any,
      _handler: any,
      options: any = {},
    ) => {
      await authorize();
      mutableOwner.role = UserRole.VIEWER;
      await options.authorizeInTransaction?.(transactionDb);
      throw new Error('handler must not run');
    });

    await expect(cancelMaterialRequestDurable(
      db,
      mutableOwner,
      requestId,
      2,
      'role-downgraded-in-transaction',
    )).rejects.toMatchObject({ code: 'PROCUREMENT_CANCEL_FORBIDDEN' });
    expect(db.materialRequest.updateMany).not.toHaveBeenCalled();
  });

  it('approves/rejects/sends/cancels purchase orders and blocks forbidden states', async () => {
    const approvalDb = dbWith({ order: orderRow({ status: PurchaseOrderStatus.PENDING_APPROVAL, version: 2 }) });
    mocks.assertCanApprovePurchaseOrder.mockClear();
    expect((await approvePurchaseOrderDurable(approvalDb, manager, orderId, 2, 'approve-po')).result).toBeDefined();
    expect(mocks.assertCanApprovePurchaseOrder).toHaveBeenCalledTimes(2);
    expect((await rejectPurchaseOrderDurable(approvalDb, manager, orderId, 2, 'No budget', 'reject-po')).result).toBeDefined();
    expect(approvalDb.purchaseOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ rejectionReason: 'No budget' }),
    }));
    expect(approvalDb.purchaseOrder.updateMany.mock.calls.some((call: any[]) => Object.prototype.hasOwnProperty.call(call[0].data, 'notes'))).toBe(false);
    await expect(rejectPurchaseOrderDurable(approvalDb, manager, orderId, 2, '', 'bad-reason')).rejects.toMatchObject({ code: 'PROCUREMENT_INVALID_INPUT' });

    const sendDb = dbWith({ order: orderRow({ status: PurchaseOrderStatus.APPROVED, version: 3 }) });
    expect((await sendPurchaseOrderDurable(sendDb, manager, orderId, 3, 'send-po')).result).toBeDefined();
    const cancelDb = dbWith({ order: orderRow({ status: PurchaseOrderStatus.APPROVED, version: 3, createdById: 'creator' }) });
    expect((await cancelPurchaseOrderDurable(cancelDb, manager, orderId, 3, 'cancel-po')).result).toBeDefined();

    const reopenDb = dbWith({ order: orderRow({ status: PurchaseOrderStatus.REJECTED, version: 3, rejectionReason: 'No budget', notes: 'Keep this' }) });
    expect((await reopenPurchaseOrderDurable(reopenDb, manager, orderId, 3, 'reopen-po')).result).toBeDefined();
    expect(reopenDb.purchaseOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: PurchaseOrderStatus.DRAFT, rejectionReason: null }),
    }));
    expect(reopenDb.purchaseOrder.updateMany.mock.calls.some((call: any[]) => Object.prototype.hasOwnProperty.call(call[0].data, 'notes'))).toBe(false);
    await expect(reopenPurchaseOrderDurable(
      reopenDb,
      technician,
      orderId,
      3,
      'forbidden-po-reopen',
    )).rejects.toMatchObject({ code: 'PROCUREMENT_REOPEN_FORBIDDEN' });

    await expect(sendPurchaseOrderDurable(sendDb, technician, orderId, 3, 'bad-send')).rejects.toMatchObject({ code: 'PROCUREMENT_SEND_FORBIDDEN' });
    const terminalDb = dbWith({ order: orderRow({ status: PurchaseOrderStatus.SENT, items: [{ receivedQty: 0, receivedQuantityDecimal: new Prisma.Decimal(0) }], _count: { receipts: 0 } }) });
    terminalDb.purchaseOrder.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(cancelPurchaseOrderDurable(terminalDb, manager, orderId, 1, 'bad-cancel')).rejects.toMatchObject({ code: 'PROCUREMENT_VERSION_CONFLICT' });

    for (const unsafe of [
      orderRow({ status: PurchaseOrderStatus.SENT, items: [{ receivedQty: 1, receivedQuantityDecimal: new Prisma.Decimal(0) }], _count: { receipts: 0 } }),
      orderRow({ status: PurchaseOrderStatus.SENT, items: [{ receivedQty: 0, receivedQuantityDecimal: new Prisma.Decimal('0.5') }], _count: { receipts: 0 } }),
      orderRow({ status: PurchaseOrderStatus.SENT, items: [{ receivedQty: 0, receivedQuantityDecimal: new Prisma.Decimal(0) }], _count: { receipts: 1 } }),
    ]) {
      await expect(cancelPurchaseOrderDurable(
        dbWith({ order: unsafe }),
        manager,
        orderId,
        1,
        `unsafe-${String(unsafe.items[0].receivedQuantityDecimal)}-${unsafe._count.receipts}`,
      )).rejects.toMatchObject({ code: 'PROCUREMENT_CANCEL_RECEIPT_EXISTS' });
    }
  });
});
