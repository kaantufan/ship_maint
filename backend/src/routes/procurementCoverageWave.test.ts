import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PurchaseOrderStatus, UserRole, UserStatus } from '@prisma/client';

const mocks = vi.hoisted(() => {
  class MaterialRequestError extends Error {
    constructor(public readonly status: number, public readonly code: string, message: string) {
      super(message);
      this.name = 'MaterialRequestError';
    }
  }
  class WorkOrderMaterialError extends Error {
    constructor(public readonly status: number, public readonly code: string, message: string) {
      super(message);
      this.name = 'WorkOrderMaterialError';
    }
  }
  class InventoryServiceError extends Error {
    constructor(public readonly status: number, public readonly code: string, message: string) {
      super(message);
      this.name = 'InventoryServiceError';
    }
  }
  return {
    MaterialRequestError,
    WorkOrderMaterialError,
    InventoryServiceError,
    getTenantPrisma: vi.fn(),
    listMaterialRequests: vi.fn(),
    getMaterialRequest: vi.fn(),
    createMaterialRequestDurable: vi.fn(),
    submitMaterialRequestDurable: vi.fn(),
    approveMaterialRequestDurable: vi.fn(),
    rejectMaterialRequestDurable: vi.fn(),
    reopenMaterialRequestDurable: vi.fn(),
    cancelMaterialRequestDurable: vi.fn(),
    convertMaterialRequestDurable: vi.fn(),
    listProcurementInbox: vi.fn(),
    countProcurementApprovals: vi.fn(),
    reconcileProcurement: vi.fn(),
    getWorkOrderMaterials: vi.fn(),
    consumeWorkOrderMaterials: vi.fn(),
    returnWorkOrderMaterial: vi.fn(),
    purchaseOrderService: {
      getAll: vi.fn(),
      getStats: vi.fn(),
      getById: vi.fn(),
      delete: vi.fn(),
      generatePdf: vi.fn(),
    },
    receivePurchaseOrder: vi.fn(),
    approvePurchaseOrderDurable: vi.fn(),
    cancelPurchaseOrderDurable: vi.fn(),
    createPurchaseOrderDurable: vi.fn(),
    rejectPurchaseOrderDurable: vi.fn(),
    reopenPurchaseOrderDurable: vi.fn(),
    sendPurchaseOrderDurable: vi.fn(),
    submitPurchaseOrderDurable: vi.fn(),
    updatePurchaseOrderDraftDurable: vi.fn(),
    mapPurchaseOrderItemInventoryDurable: vi.fn(),
    assertFacilityAccess: vi.fn(),
    getAssignedFacilityIds: vi.fn(),
    logger: { error: vi.fn() },
    resolvePurchaseOrderAllowedActions: vi.fn(),
    resolveMaterialRequestAllowedActions: vi.fn(),
  };
});

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mocks.getTenantPrisma }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('../middleware/auth', () => ({
  authenticate: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('../middleware/requireRole', () => ({
  requireRole: (minimum: string) => (req: any, res: any, next: any) => {
    const levels: Record<string, number> = {
      REQUESTER: 0,
      VIEWER: 1,
      TECHNICIAN: 2,
      MANAGER: 3,
      ADMIN: 4,
      SUPER_ADMIN: 5,
    };
    if (!req.user) {
      res.status(401).json({ error: { code: 'NOT_AUTHENTICATED', message: 'Authentication required' } });
      return;
    }
    if ((levels[req.user.role] ?? -1) < (levels[minimum] ?? Infinity)) {
      res.status(403).json({ error: { code: 'INSUFFICIENT_ROLE', message: `This action requires at least ${minimum} role` } });
      return;
    }
    next();
  },
}));
vi.mock('../middleware/facilityAccess', () => ({
  assertFacilityAccess: mocks.assertFacilityAccess,
  getAssignedFacilityIds: mocks.getAssignedFacilityIds,
}));
vi.mock('../config/rbac', async () => ({
  isAdminRole: (role: string) => role === UserRole.ADMIN || role === UserRole.SUPER_ADMIN,
  isRoleAtLeast: (await vi.importActual<typeof import('../config/rbac')>('../config/rbac')).isRoleAtLeast,
}));
vi.mock('../services/materialRequestService', () => ({
  MaterialRequestError: mocks.MaterialRequestError,
  listMaterialRequests: mocks.listMaterialRequests,
  getMaterialRequest: mocks.getMaterialRequest,
}));
vi.mock('../services/procurementWorkflowService', () => ({
  approveMaterialRequestDurable: mocks.approveMaterialRequestDurable,
  cancelMaterialRequestDurable: mocks.cancelMaterialRequestDurable,
  cancelPurchaseOrderDurable: mocks.cancelPurchaseOrderDurable,
  convertMaterialRequestDurable: mocks.convertMaterialRequestDurable,
  createMaterialRequestDurable: mocks.createMaterialRequestDurable,
  createPurchaseOrderDurable: mocks.createPurchaseOrderDurable,
  rejectMaterialRequestDurable: mocks.rejectMaterialRequestDurable,
  reopenMaterialRequestDurable: mocks.reopenMaterialRequestDurable,
  rejectPurchaseOrderDurable: mocks.rejectPurchaseOrderDurable,
  reopenPurchaseOrderDurable: mocks.reopenPurchaseOrderDurable,
  sendPurchaseOrderDurable: mocks.sendPurchaseOrderDurable,
  submitMaterialRequestDurable: mocks.submitMaterialRequestDurable,
  submitPurchaseOrderDurable: mocks.submitPurchaseOrderDurable,
  updatePurchaseOrderDraftDurable: mocks.updatePurchaseOrderDraftDurable,
  mapPurchaseOrderItemInventoryDurable: mocks.mapPurchaseOrderItemInventoryDurable,
  approvePurchaseOrderDurable: mocks.approvePurchaseOrderDurable,
}));
vi.mock('../services/procurementAuthorizationService', () => ({
  resolvePurchaseOrderAllowedActions: mocks.resolvePurchaseOrderAllowedActions,
  resolveMaterialRequestAllowedActions: mocks.resolveMaterialRequestAllowedActions,
}));
vi.mock('../services/procurementInboxService', () => ({
  listProcurementInbox: mocks.listProcurementInbox,
  countProcurementApprovals: mocks.countProcurementApprovals,
}));
vi.mock('../services/procurementReconciliationService', () => ({
  reconcileProcurement: mocks.reconcileProcurement,
}));
vi.mock('../services/purchaseOrderService', () => ({ purchaseOrderService: mocks.purchaseOrderService }));
vi.mock('../services/purchaseReceiptService', () => ({ receivePurchaseOrder: mocks.receivePurchaseOrder }));
vi.mock('../services/workOrderMaterialService', () => ({
  WorkOrderMaterialError: mocks.WorkOrderMaterialError,
  consumeWorkOrderMaterials: mocks.consumeWorkOrderMaterials,
  getWorkOrderMaterials: mocks.getWorkOrderMaterials,
  returnWorkOrderMaterial: mocks.returnWorkOrderMaterial,
}));
vi.mock('../services/inventoryService', () => ({ InventoryServiceError: mocks.InventoryServiceError }));

import materialRequestsRouter from './materialRequests';
import procurementInboxRouter from './procurementInbox';
import procurementReconciliationRouter from './procurementReconciliation';
import purchaseOrdersRouter from './purchaseOrders';
import workOrderMaterialsRouter from './workOrderMaterials';

const COMPANY_ID = 'company-1';
const FACILITY_ID = '11111111-1111-4111-8111-111111111111';
const TARGET_ID = '22222222-2222-4222-8222-222222222222';
const ITEM_ID = '33333333-3333-4333-8333-333333333333';

function response(): any {
  const res: any = { statusCode: 200, body: undefined, headers: {} };
  res.status = vi.fn((code: number) => { res.statusCode = code; return res; });
  res.json = vi.fn((body: unknown) => { res.body = body; return res; });
  res.send = vi.fn((body: unknown) => { res.body = body; return res; });
  res.setHeader = vi.fn((name: string, value: unknown) => { res.headers[name] = value; return res; });
  return res;
}

function request(overrides: Record<string, unknown> = {}): any {
  const headers: Record<string, string> = Object.prototype.hasOwnProperty.call(overrides, 'headers')
    ? (overrides.headers as Record<string, string>)
    : { 'idempotency-key': 'wave-key-1' };
  const req: any = {
    user: { id: 'admin-1', companyId: COMPANY_ID, name: 'Admin', role: UserRole.ADMIN },
    params: {},
    query: {},
    body: {},
    headers,
    header(name: string) { return headers[name.toLowerCase()]; },
    get(name: string) { return headers[name.toLowerCase()]; },
    ...overrides,
  };
  return req;
}

function routeStack(router: any, method: string, path: string): any[] {
  const layer = router.stack.find((entry: any) => entry.route?.path === path && entry.route.methods[method]);
  if (!layer) throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
  return layer.route.stack;
}

/** Execute an Express route stack while retaining errors passed to next(). */
async function run(stack: any[], req: any, res: any): Promise<any[]> {
  const errors: any[] = [];
  let index = 0;
  const dispatch = async (error?: unknown): Promise<void> => {
    if (error) {
      errors.push(error);
      return;
    }
    const layer = stack[index++];
    if (!layer) return;
    let calledNext = false;
    let nextPromise: Promise<void> | undefined;
    const next = (nextError?: unknown) => {
      calledNext = true;
      nextPromise = dispatch(nextError);
      return nextPromise;
    };
    try {
      const result = layer.handle(req, res, next);
      if (result && typeof result.then === 'function') await result;
      if (calledNext && nextPromise) await nextPromise;
    } catch (caught) {
      errors.push(caught);
    }
  };
  await dispatch();
  return errors;
}

const command = (result: unknown = { id: 'result-1' }, replayed = false) => ({
  result,
  replayed,
  commandId: 'command-1',
});

const purchaseOrder = {
  id: TARGET_ID,
  poNumber: 'PO-2026-TEST01',
  facilityId: FACILITY_ID,
  status: PurchaseOrderStatus.DRAFT,
  version: 3,
  createdAt: new Date('2026-07-28T10:00:00.000Z'),
  updatedAt: new Date('2026-07-28T11:00:00.000Z'),
  vendorName: 'Private Supplier',
  vendorEmail: 'sales@private.example',
  vendorPhone: '+90 555 111 22 33',
  totalAmount: 1250,
  facility: { id: FACILITY_ID, name: 'Main facility', address: 'not for this DTO' },
  _count: { items: 1, procurementCommands: 99 },
  approvedByUser: { id: 'manager-1', name: 'Procurement Manager', email: 'manager@private.example' },
  items: [{
    id: ITEM_ID,
    partId: 'part-1',
    part: { id: 'part-1', name: 'Filter assembly', partNumber: 'FLT-1', systemId: 'not for this DTO' },
    description: 'Filter',
    quantityDecimal: '1.500',
    receivedQuantityDecimal: '0.500',
    inventoryDisposition: 'STOCK',
    inventoryItemId: ITEM_ID,
    unitPrice: 500,
    unitPriceDecimal: '500.0000',
    totalPrice: 750,
    totalPriceDecimal: '750.0000',
  }],
};

const receipt = {
  receiptId: 'receipt-1',
  purchaseOrderId: TARGET_ID,
  status: PurchaseOrderStatus.PARTIALLY_RECEIVED,
  vendorName: 'Private Supplier',
  totalAmount: 1250,
  lines: [{ purchaseOrderItemId: ITEM_ID, quantity: '0.500', inventoryItemId: ITEM_ID, stockMovementId: 'movement-1', unitPrice: 500 }],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getTenantPrisma.mockReturnValue({ purchaseOrder: {
    findFirst: vi.fn().mockResolvedValue(purchaseOrder),
  } });
  mocks.assertFacilityAccess.mockResolvedValue(true);
  mocks.getAssignedFacilityIds.mockResolvedValue([FACILITY_ID]);
  mocks.listMaterialRequests.mockResolvedValue([]);
  mocks.getMaterialRequest.mockResolvedValue({ id: TARGET_ID });
  mocks.createMaterialRequestDurable.mockResolvedValue(command());
  mocks.submitMaterialRequestDurable.mockResolvedValue(command());
  mocks.approveMaterialRequestDurable.mockResolvedValue(command());
  mocks.rejectMaterialRequestDurable.mockResolvedValue(command());
  mocks.reopenMaterialRequestDurable.mockResolvedValue(command());
  mocks.cancelMaterialRequestDurable.mockResolvedValue(command());
  mocks.convertMaterialRequestDurable.mockResolvedValue(command());
  mocks.listProcurementInbox.mockResolvedValue([]);
  mocks.countProcurementApprovals.mockResolvedValue(3);
  mocks.reconcileProcurement.mockResolvedValue({ purchaseOrders: [], drift: [] });
  mocks.getWorkOrderMaterials.mockResolvedValue([]);
  mocks.consumeWorkOrderMaterials.mockResolvedValue({ consumed: 1 });
  mocks.returnWorkOrderMaterial.mockResolvedValue({ returned: 1 });
  mocks.purchaseOrderService.getAll.mockResolvedValue({ items: [], total: 0, page: 1, limit: 20 });
  mocks.purchaseOrderService.getStats.mockResolvedValue({ total: 0 });
  mocks.purchaseOrderService.getById.mockResolvedValue(purchaseOrder);
  mocks.resolvePurchaseOrderAllowedActions.mockResolvedValue([]);
  mocks.resolveMaterialRequestAllowedActions.mockResolvedValue([]);
  mocks.purchaseOrderService.delete.mockResolvedValue(undefined);
  mocks.purchaseOrderService.generatePdf.mockResolvedValue(Buffer.from('pdf'));
  mocks.receivePurchaseOrder.mockResolvedValue(command(receipt));
  mocks.approvePurchaseOrderDurable.mockResolvedValue(command());
  mocks.cancelPurchaseOrderDurable.mockResolvedValue(command());
  mocks.createPurchaseOrderDurable.mockResolvedValue(command());
  mocks.rejectPurchaseOrderDurable.mockResolvedValue(command());
  mocks.reopenPurchaseOrderDurable.mockResolvedValue(command());
  mocks.sendPurchaseOrderDurable.mockResolvedValue(command());
  mocks.submitPurchaseOrderDurable.mockResolvedValue(command());
  mocks.updatePurchaseOrderDraftDurable.mockResolvedValue(command());
  mocks.mapPurchaseOrderItemInventoryDurable.mockResolvedValue(command({ id: ITEM_ID, purchaseOrderId: TARGET_ID, inventoryDisposition: 'STOCK', inventoryItemId: ITEM_ID, version: 2 }));
});

describe('material request route contract', () => {
  it('lists valid statuses and rejects invalid status values', async () => {
    const ok = response();
    await run(routeStack(materialRequestsRouter, 'get', '/'), request({ query: { status: 'DRAFT', facilityId: ' facility-1 ' } }), ok);
    expect(ok.body).toEqual({ success: true, data: [] });
    expect(mocks.listMaterialRequests).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ companyId: COMPANY_ID }), { facilityId: 'facility-1', status: 'DRAFT' });

    const invalid = response();
    await run(routeStack(materialRequestsRouter, 'get', '/'), request({ query: { status: 'nope' } }), invalid);
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body.error.code).toBe('INVALID_MATERIAL_REQUEST');
  });

  it('covers list/get error normalization and create idempotency boundary', async () => {
    mocks.listMaterialRequests.mockRejectedValueOnce(new mocks.MaterialRequestError(404, 'MATERIAL_REQUEST_NOT_FOUND', 'missing'));
    const notFound = response();
    await run(routeStack(materialRequestsRouter, 'get', '/'), request(), notFound);
    expect(notFound.statusCode).toBe(404);
    expect(notFound.body.error.code).toBe('MATERIAL_REQUEST_NOT_FOUND');

    mocks.getMaterialRequest.mockRejectedValueOnce(new Error('boom'));
    const failed = response();
    await run(routeStack(materialRequestsRouter, 'get', '/:id'), request({ params: { id: TARGET_ID } }), failed);
    expect(failed.statusCode).toBe(500);
    expect(failed.body.error.code).toBe('MATERIAL_REQUEST_FAILED');

    const missingKey = response();
    await run(routeStack(materialRequestsRouter, 'post', '/'), request({ headers: {} }), missingKey);
    expect(missingKey.statusCode).toBe(400);
    expect(mocks.createMaterialRequestDurable).not.toHaveBeenCalled();

    const created = response();
    await run(routeStack(materialRequestsRouter, 'post', '/'), request({ body: { facilityId: 'facility-1', lines: [] } }), created);
    expect(created.statusCode).toBe(201);
    expect(created.body.commandId).toBe('command-1');
  });

  it.each([UserRole.REQUESTER, UserRole.VIEWER])('blocks %s from creating and submitting material requests', async (role) => {
    const createResponse = response();
    await run(routeStack(materialRequestsRouter, 'post', '/'), request({
      user: { ...request().user, role },
      body: { facilityId: FACILITY_ID, reason: 'Need filter', items: [{ inventoryItemId: ITEM_ID, quantity: '1' }] },
    }), createResponse);
    expect(createResponse.statusCode).toBe(403);
    expect(createResponse.body.error.code).toBe('INSUFFICIENT_ROLE');
    expect(mocks.createMaterialRequestDurable).not.toHaveBeenCalled();

    const submitResponse = response();
    await run(routeStack(materialRequestsRouter, 'post', '/:id/submit'), request({
      user: { ...request().user, role },
      params: { id: TARGET_ID },
      body: { expectedVersion: 1 },
    }), submitResponse);
    expect(submitResponse.statusCode).toBe(403);
    expect(submitResponse.body.error.code).toBe('INSUFFICIENT_ROLE');
    expect(mocks.submitMaterialRequestDurable).not.toHaveBeenCalled();

    for (const [path, service] of [
      ['/:id/reopen', mocks.reopenMaterialRequestDurable],
      ['/:id/cancel', mocks.cancelMaterialRequestDurable],
    ] as const) {
      const lifecycleResponse = response();
      await run(routeStack(materialRequestsRouter, 'post', path), request({
        user: { ...request().user, role },
        params: { id: TARGET_ID },
        body: { expectedVersion: 1 },
      }), lifecycleResponse);
      expect(lifecycleResponse.statusCode).toBe(403);
      expect(service).not.toHaveBeenCalled();
    }
  });

  it('allows a technician to create and submit their material request', async () => {
    const currentUser = { ...request().user, role: UserRole.TECHNICIAN };
    const createResponse = response();
    await run(routeStack(materialRequestsRouter, 'post', '/'), request({
      user: currentUser,
      body: { facilityId: FACILITY_ID, reason: 'Need filter', items: [{ inventoryItemId: ITEM_ID, quantity: '1' }] },
    }), createResponse);
    expect(createResponse.statusCode).toBe(201);
    expect(mocks.createMaterialRequestDurable).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      id: currentUser.id,
      role: UserRole.TECHNICIAN,
    }), expect.anything(), 'wave-key-1');

    const submitResponse = response();
    await run(routeStack(materialRequestsRouter, 'post', '/:id/submit'), request({
      user: currentUser,
      params: { id: TARGET_ID },
      body: { expectedVersion: 1 },
    }), submitResponse);
    expect(submitResponse.statusCode).toBe(200);
    expect(mocks.submitMaterialRequestDurable).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      id: currentUser.id,
      role: UserRole.TECHNICIAN,
    }), TARGET_ID, 1, 'wave-key-1');
  });

  it.each([
    ['submit', '/:id/submit', mocks.submitMaterialRequestDurable],
    ['approve', '/:id/approve', mocks.approveMaterialRequestDurable],
    ['reject', '/:id/reject', mocks.rejectMaterialRequestDurable],
    ['reopen', '/:id/reopen', mocks.reopenMaterialRequestDurable],
    ['cancel', '/:id/cancel', mocks.cancelMaterialRequestDurable],
    ['convert', '/:id/convert-to-purchase-order', mocks.convertMaterialRequestDurable],
  ])('runs %s command and returns the durable envelope', async (_name, path, service) => {
    const res = response();
    await run(routeStack(materialRequestsRouter, 'post', path), request({ params: { id: TARGET_ID }, body: { expectedVersion: 'v1', reason: 'not needed' } }), res);
    expect(res.statusCode).toBe(path.includes('convert') ? 201 : 200);
    expect(res.body).toEqual(expect.objectContaining({ success: true, replayed: false, commandId: 'command-1' }));
    expect(service).toHaveBeenCalled();
  });

  it('normalizes typed and unknown command failures', async () => {
    mocks.approveMaterialRequestDurable.mockRejectedValueOnce({ statusCode: 409, code: 'STALE_VERSION', message: 'reload' });
    const conflict = response();
    await run(routeStack(materialRequestsRouter, 'post', '/:id/approve'), request({ params: { id: TARGET_ID } }), conflict);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.body.error.code).toBe('STALE_VERSION');

    mocks.rejectMaterialRequestDurable.mockRejectedValueOnce(new Error('bad'));
    const unknown = response();
    await run(routeStack(materialRequestsRouter, 'post', '/:id/reject'), request({ params: { id: TARGET_ID } }), unknown);
    expect(unknown.statusCode).toBe(500);
    expect(unknown.body.error.code).toBe('MATERIAL_REQUEST_FAILED');
  });
});

describe('procurement inbox and reconciliation routes', () => {
  it('lists aliases, counts approvals, and rejects an invalid view', async () => {
    const count = response();
    await run(routeStack(procurementInboxRouter, 'get', '/count'), request({ query: { facilityId: ' facility-1 ' } }), count);
    expect(count.body).toEqual({ success: true, data: { count: 3 } });

    const aliases = ['pending', 'approvals', 'requests', 'orders'] as const;
    for (const view of aliases) {
      const res = response();
      await run(routeStack(procurementInboxRouter, 'get', '/'), request({ query: { view } }), res);
      expect(res.body.data.view).toBe(view === 'requests' ? 'my-requests' : view === 'orders' ? 'purchase-orders' : 'pending-approvals');
    }
    const invalid = response();
    await run(routeStack(procurementInboxRouter, 'get', '/'), request({ query: { view: 'unknown' } }), invalid);
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body.error.code).toBe('INVALID_INBOX_VIEW');
  });

  it('keeps REQUESTER out of the purchase-order view but in its own requests', async () => {
    const requester = { user: { ...request().user, role: UserRole.REQUESTER } };
    const orders = response();
    await run(routeStack(procurementInboxRouter, 'get', '/'), request({ ...requester, query: { view: 'purchase-orders' } }), orders);
    expect(orders.statusCode).toBe(403);
    expect(mocks.listProcurementInbox).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ view: 'purchase-orders' }));
    const own = response();
    await run(routeStack(procurementInboxRouter, 'get', '/'), request({ ...requester, query: { view: 'my-requests' } }), own);
    expect(own.body.data.view).toBe('my-requests');
  });

  it('enforces approval role and normalizes inbox failures', async () => {
    const forbidden = response();
    await run(routeStack(procurementInboxRouter, 'get', '/approvals'), request({ user: { ...request().user, role: UserRole.VIEWER } }), forbidden);
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.body.error.code).toBe('PROCUREMENT_APPROVAL_INBOX_FORBIDDEN');

    mocks.listProcurementInbox.mockRejectedValueOnce({ status: 409, code: 'INBOX_STALE', message: 'stale' });
    const typed = response();
    await run(routeStack(procurementInboxRouter, 'get', '/'), request(), typed);
    expect(typed.statusCode).toBe(409);
    expect(typed.body.error.code).toBe('INBOX_STALE');

    mocks.countProcurementApprovals.mockRejectedValueOnce(new Error('db'));
    const unknown = response();
    await run(routeStack(procurementInboxRouter, 'get', '/count'), request(), unknown);
    expect(unknown.statusCode).toBe(500);
    expect(unknown.body.error.code).toBe('PROCUREMENT_INBOX_FAILED');

    const approvals = response();
    await run(routeStack(procurementInboxRouter, 'get', '/approvals'), request({ user: { ...request().user, role: UserRole.MANAGER } }), approvals);
    expect(approvals.body.data.view).toBe('pending-approvals');
  });

  it('limits a manager to assigned facilities and refuses an unassigned one', async () => {
    const manager = { user: { ...request().user, role: UserRole.MANAGER } };
    mocks.getAssignedFacilityIds.mockResolvedValueOnce(['facility-1']);
    const scoped = response();
    await run(routeStack(procurementReconciliationRouter, 'get', '/'), request(manager), scoped);
    expect(mocks.reconcileProcurement).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ facilityIds: ['facility-1'] }));

    mocks.assertFacilityAccess.mockResolvedValueOnce(false);
    mocks.reconcileProcurement.mockClear();
    const denied = response();
    await run(routeStack(procurementReconciliationRouter, 'get', '/'), request({ ...manager, query: { facilityId: 'facility-9' } }), denied);
    expect(denied.statusCode).toBe(403);
    expect(mocks.reconcileProcurement).not.toHaveBeenCalled();
  });

  it('returns reconciliation reports and both typed and unknown failures', async () => {
    const ok = response();
    await run(routeStack(procurementReconciliationRouter, 'get', '/'), request({ query: { purchaseOrderId: ' po-1 ', facilityId: ' facility-1 ' } }), ok);
    expect(ok.statusCode).toBe(200);
    expect(mocks.reconcileProcurement).toHaveBeenCalledWith(expect.anything(), { companyId: COMPANY_ID, purchaseOrderId: 'po-1', facilityId: 'facility-1' });

    mocks.reconcileProcurement.mockRejectedValueOnce({ statusCode: 422, code: 'RECONCILIATION_INVALID', message: 'invalid' });
    const typed = response();
    await run(routeStack(procurementReconciliationRouter, 'get', '/'), request(), typed);
    expect(typed.statusCode).toBe(422);
    expect(typed.body.error.code).toBe('RECONCILIATION_INVALID');

    mocks.reconcileProcurement.mockRejectedValueOnce(new Error('offline'));
    const failed = response();
    await run(routeStack(procurementReconciliationRouter, 'get', '/'), request(), failed);
    expect(failed.statusCode).toBe(500);
    expect(failed.body.error.code).toBe('PROCUREMENT_RECONCILIATION_FAILED');
  });
});

describe('work-order material routes', () => {
  it('rejects malformed UUIDs before service access', async () => {
    const res = response();
    await run(routeStack(workOrderMaterialsRouter, 'get', '/:id/materials'), request({ params: { id: 'bad-id' } }), res);
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(mocks.getWorkOrderMaterials).not.toHaveBeenCalled();
  });

  it('reads, consumes, and returns materials with tenant-scoped actor context', async () => {
    const read = response();
    await run(routeStack(workOrderMaterialsRouter, 'get', '/:id/materials'), request({ params: { id: TARGET_ID } }), read);
    expect(read.body).toEqual({ success: true, data: [] });

    const consume = response();
    await run(routeStack(workOrderMaterialsRouter, 'post', '/:id/materials/consume'), request({ params: { id: TARGET_ID }, body: { lines: [] } }), consume);
    expect(consume.body.data).toEqual({ consumed: 1 });

    const returned = response();
    await run(routeStack(workOrderMaterialsRouter, 'post', '/:id/materials/return'), request({ params: { id: TARGET_ID }, body: { lineId: ITEM_ID } }), returned);
    expect(returned.body.data).toEqual({ returned: 1 });
    expect(mocks.consumeWorkOrderMaterials).toHaveBeenCalledWith(expect.anything(), TARGET_ID, { lines: [] }, expect.objectContaining({ companyId: COMPANY_ID }));
  });

  it('maps domain and unknown errors to the stable error contract', async () => {
    mocks.getWorkOrderMaterials.mockRejectedValueOnce(new mocks.WorkOrderMaterialError(409, 'MATERIALS_STALE', 'reload'));
    const domain = response();
    await run(routeStack(workOrderMaterialsRouter, 'get', '/:id/materials'), request({ params: { id: TARGET_ID } }), domain);
    expect(domain.statusCode).toBe(409);
    expect(domain.body.error.code).toBe('MATERIALS_STALE');

    mocks.consumeWorkOrderMaterials.mockRejectedValueOnce(new mocks.InventoryServiceError(422, 'INSUFFICIENT_STOCK', 'not enough'));
    const inventory = response();
    await run(routeStack(workOrderMaterialsRouter, 'post', '/:id/materials/consume'), request({ params: { id: TARGET_ID }, body: {} }), inventory);
    expect(inventory.statusCode).toBe(422);

    mocks.returnWorkOrderMaterial.mockRejectedValueOnce(new Error('db'));
    const unknown = response();
    await run(routeStack(workOrderMaterialsRouter, 'post', '/:id/materials/return'), request({ params: { id: TARGET_ID }, body: {} }), unknown);
    expect(unknown.statusCode).toBe(500);
    expect(unknown.body.error.code).toBe('WORK_ORDER_MATERIAL_FAILED');
  });
});

describe('purchase-order route workflow', () => {
  const validItem = {
    description: 'Filter',
    quantity: '1.5',
    unitPrice: '12.5',
    partId: ITEM_ID,
  };
  const createBody = { facilityId: FACILITY_ID, vendorName: 'Vendor', vendorEmail: 'vendor@example.com', items: [validItem] };

  it('covers list/stats scopes, validation, and access guards', async () => {
    mocks.purchaseOrderService.getAll.mockResolvedValueOnce({
      items: [purchaseOrder],
      total: 1,
      page: 2,
      limit: 10,
      futureCommercialAmount: 1000000,
      futureInternalCursor: 'do-not-egress',
    });
    const list = response();
    await run(routeStack(purchaseOrdersRouter, 'get', '/'), request({ user: { ...request().user, role: UserRole.VIEWER }, query: { facilityId: FACILITY_ID, page: '2', limit: '10', status: PurchaseOrderStatus.DRAFT } }), list);
    expect(list.body.success).toBe(true);
    expect(list.body.data.items[0]).toMatchObject({ id: TARGET_ID, status: PurchaseOrderStatus.DRAFT, version: 3, facility: { id: FACILITY_ID, name: 'Main facility' }, _count: { items: 1 } });
    expect(list.body.data.items[0]).not.toHaveProperty('vendorName');
    expect(list.body.data.items[0]._count).not.toHaveProperty('procurementCommands');
    expect(list.body.data.items[0].items[0]).not.toHaveProperty('unitPriceDecimal');
    expect(list.body.data).toEqual(expect.objectContaining({ items: expect.any(Array), total: 1, page: 2, limit: 10 }));
    expect(list.body.data).not.toHaveProperty('futureCommercialAmount');
    expect(list.body.data).not.toHaveProperty('futureInternalCursor');
    expect(mocks.purchaseOrderService.getAll).toHaveBeenCalledWith(expect.anything(), COMPANY_ID, expect.objectContaining({ facilityId: FACILITY_ID }), { page: 2, limit: 10 });
    expect(mocks.purchaseOrderService.getAll).toHaveBeenCalledWith(expect.anything(), COMPANY_ID, expect.objectContaining({ canSeeCommercial: false }), expect.anything());

    const scopedList = response();
    await run(routeStack(purchaseOrdersRouter, 'get', '/'), request({ user: { ...request().user, role: UserRole.VIEWER }, query: {} }), scopedList);
    expect(mocks.getAssignedFacilityIds).toHaveBeenCalled();

    const vendorOracle = response();
    await run(routeStack(purchaseOrdersRouter, 'get', '/'), request({ user: { ...request().user, role: UserRole.VIEWER }, query: { vendorName: 'Private Supplier' } }), vendorOracle);
    expect(vendorOracle.statusCode).toBe(403);
    expect(vendorOracle.body.error.code).toBe('PROCUREMENT_COMMERCIAL_FILTER_FORBIDDEN');

    mocks.assertFacilityAccess.mockResolvedValueOnce(false);
    const denied = response();
    await run(routeStack(purchaseOrdersRouter, 'get', '/stats'), request({ query: { facilityId: FACILITY_ID } }), denied);
    expect(denied.statusCode).toBe(403);
    expect(denied.body.error.code).toBe('FACILITY_ACCESS_DENIED');

    const invalid = response();
    await run(routeStack(purchaseOrdersRouter, 'get', '/'), request({ query: { facilityId: 'not-uuid' } }), invalid);
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('covers detail, missing/denied access, PDF, and status preconditions', async () => {
    mocks.getTenantPrisma.mockReturnValueOnce({ purchaseOrder: { findFirst: vi.fn().mockResolvedValue(null) } });
    const missing = response();
    await run(routeStack(purchaseOrdersRouter, 'get', '/:id'), request({ params: { id: TARGET_ID } }), missing);
    expect(missing.statusCode).toBe(404);

    const detail = response();
    await run(routeStack(purchaseOrdersRouter, 'get', '/:id'), request({ params: { id: TARGET_ID } }), detail);
    expect(detail.body.data).toMatchObject({
      id: TARGET_ID,
      status: PurchaseOrderStatus.DRAFT,
      version: 3,
      vendorName: 'Private Supplier',
      allowedActions: [],
      approvedBy: { id: 'manager-1', name: 'Procurement Manager' },
      items: [{ id: ITEM_ID, part: { id: 'part-1', name: 'Filter assembly', partNumber: 'FLT-1' }, inventoryDisposition: 'STOCK', inventoryItemId: ITEM_ID, unitPriceDecimal: '500.0000' }],
    });

    const restrictedDetail = response();
    await run(routeStack(purchaseOrdersRouter, 'get', '/:id'), request({ user: { ...request().user, role: UserRole.TECHNICIAN }, params: { id: TARGET_ID } }), restrictedDetail);
    expect(restrictedDetail.body.data).toMatchObject({ id: TARGET_ID, status: PurchaseOrderStatus.DRAFT, version: 3, allowedActions: [] });
    expect(restrictedDetail.body.data).not.toHaveProperty('vendorName');
    expect(restrictedDetail.body.data.approvedBy).toEqual({ id: 'manager-1', name: 'Procurement Manager' });
    expect(restrictedDetail.body.data.approvedBy).not.toHaveProperty('email');
    expect(restrictedDetail.body.data.items[0].part).toEqual({ id: 'part-1', name: 'Filter assembly', partNumber: 'FLT-1' });
    expect(restrictedDetail.body.data.items[0].part).not.toHaveProperty('systemId');
    expect(restrictedDetail.body.data.items[0]).not.toHaveProperty('unitPriceDecimal');

    mocks.assertFacilityAccess.mockResolvedValueOnce(false);
    const accessDenied = response();
    await run(routeStack(purchaseOrdersRouter, 'get', '/:id'), request({ params: { id: TARGET_ID } }), accessDenied);
    expect(accessDenied.statusCode).toBe(403);

    for (const role of [UserRole.TECHNICIAN, UserRole.VIEWER, UserRole.REQUESTER]) {
      const forbiddenPdf = response();
      await run(routeStack(purchaseOrdersRouter, 'get', '/:id/pdf'), request({ user: { ...request().user, role }, params: { id: TARGET_ID } }), forbiddenPdf);
      expect(forbiddenPdf.statusCode).toBe(403);
      expect(forbiddenPdf.body.error.code).toBe('INSUFFICIENT_ROLE');
    }
    for (const role of [UserRole.MANAGER, UserRole.ADMIN]) {
      const pdf = response();
      await run(routeStack(purchaseOrdersRouter, 'get', '/:id/pdf'), request({ user: { ...request().user, role }, params: { id: TARGET_ID } }), pdf);
      expect(pdf.headers['Content-Type']).toBe('application/pdf');
      expect(pdf.body).toEqual(Buffer.from('pdf'));
    }

    const badId = response();
    await run(routeStack(purchaseOrdersRouter, 'get', '/:id/pdf'), request({ params: { id: 'bad' } }), badId);
    expect(badId.statusCode).toBe(400);
  });

  it('creates and edits drafts with canonical decimal validation and idempotency', async () => {
    const missingKey = response();
    await run(routeStack(purchaseOrdersRouter, 'post', '/'), request({ body: createBody, headers: {} }), missingKey);
    expect(missingKey.statusCode).toBe(400);

    const created = response();
    await run(routeStack(purchaseOrdersRouter, 'post', '/'), request({ body: createBody }), created);
    expect(created.statusCode).toBe(201);
    expect(mocks.createPurchaseOrderDurable).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ role: UserRole.ADMIN }), createBody, 'wave-key-1');

    const invalidQuantity = response();
    await run(routeStack(purchaseOrdersRouter, 'post', '/'), request({ body: { ...createBody, items: [{ ...validItem, quantity: 1.5 }] } }), invalidQuantity);
    expect(invalidQuantity.statusCode).toBe(400);

    const numericIntegerQuantity = response();
    await run(routeStack(purchaseOrdersRouter, 'post', '/'), request({ body: { ...createBody, items: [{ ...validItem, quantity: 1 }] } }), numericIntegerQuantity);
    expect(numericIntegerQuantity.statusCode).toBe(400);

    const numericMoney = response();
    await run(routeStack(purchaseOrdersRouter, 'post', '/'), request({ body: { ...createBody, items: [{ ...validItem, unitPrice: 1 }] } }), numericMoney);
    expect(numericMoney.statusCode).toBe(400);

    const updated = response();
    await run(routeStack(purchaseOrdersRouter, 'put', '/:id'), request({ params: { id: TARGET_ID }, body: { expectedVersion: 1, vendorName: 'Changed', items: [validItem] } }), updated);
    expect(updated.body.success).toBe(true);
    expect(mocks.updatePurchaseOrderDraftDurable).toHaveBeenCalledWith(expect.anything(), expect.anything(), TARGET_ID, 1, expect.objectContaining({ vendorName: 'Changed' }), 'wave-key-1');

    const noKey = response();
    await run(routeStack(purchaseOrdersRouter, 'put', '/:id'), request({ params: { id: TARGET_ID }, body: { expectedVersion: 1 }, headers: {} }), noKey);
    expect(noKey.statusCode).toBe(400);

    const statusDb = mocks.getTenantPrisma.mock.results.at(-1)?.value;
    statusDb.purchaseOrder.findFirst.mockResolvedValue({ ...purchaseOrder, status: PurchaseOrderStatus.APPROVED });
    const invalidStatus = response();
    await run(routeStack(purchaseOrdersRouter, 'put', '/:id'), request({ params: { id: TARGET_ID }, body: { expectedVersion: 1 } }), invalidStatus);
    expect(invalidStatus.statusCode).toBe(400);
    expect(invalidStatus.body.error.code).toBe('INVALID_PURCHASE_ORDER_STATUS');
  });

  it('runs delete, submit, approve, reject, order, cancel, receive, and their guards', async () => {
    const deleted = response();
    await run(routeStack(purchaseOrdersRouter, 'delete', '/:id'), request({ params: { id: TARGET_ID } }), deleted);
    expect(deleted.statusCode).toBe(410);
    expect(deleted.body).toEqual({
      error: {
        code: 'PROCUREMENT_LEGACY_MUTATOR_DISABLED',
        message: 'Purchase order deletion is disabled; use the audited cancel transition',
      },
    });
    expect(mocks.purchaseOrderService.delete).not.toHaveBeenCalled();

    const submitNoKey = response();
    await run(routeStack(purchaseOrdersRouter, 'post', '/:id/submit'), request({ params: { id: TARGET_ID }, body: { expectedVersion: 1 }, headers: {} }), submitNoKey);
    expect(submitNoKey.statusCode).toBe(400);
    const submit = response();
    await run(routeStack(purchaseOrdersRouter, 'post', '/:id/submit'), request({ params: { id: TARGET_ID }, body: { expectedVersion: 1 } }), submit);
    expect(submit.body.commandId).toBe('command-1');

    for (const [path, body, service] of [
      ['/:id/approve', { expectedVersion: 1 }, mocks.approvePurchaseOrderDurable],
      ['/:id/reject', { expectedVersion: 1, reason: 'too expensive' }, mocks.rejectPurchaseOrderDurable],
      ['/:id/reopen', { expectedVersion: 1 }, mocks.reopenPurchaseOrderDurable],
      ['/:id/order', { expectedVersion: 1 }, mocks.sendPurchaseOrderDurable],
      ['/:id/cancel', { expectedVersion: 1 }, mocks.cancelPurchaseOrderDurable],
    ] as const) {
      const res = response();
      await run(routeStack(purchaseOrdersRouter, 'post', path), request({ params: { id: TARGET_ID }, body }), res);
      expect(res.body.success).toBe(true);
      expect(service).toHaveBeenCalled();
    }

    const receiveMissingKey = response();
    await run(routeStack(purchaseOrdersRouter, 'post', '/:id/receive'), request({ params: { id: TARGET_ID }, body: { expectedPurchaseOrderVersion: 1, items: [{ purchaseOrderItemId: ITEM_ID, quantity: '1', expectedReceivedQuantity: '0' }] }, headers: {} }), receiveMissingKey);
    expect(receiveMissingKey.statusCode).toBe(400);

    const technicianDenied = response();
    await run(routeStack(purchaseOrdersRouter, 'post', '/:id/receive'), request({ user: { ...request().user, role: UserRole.TECHNICIAN }, params: { id: TARGET_ID }, body: { expectedPurchaseOrderVersion: 1, items: [{ purchaseOrderItemId: ITEM_ID, quantity: '1', expectedReceivedQuantity: '0', inventoryItemId: ITEM_ID, expectedInventoryVersion: 1 }] } }), technicianDenied);
    expect(technicianDenied.statusCode).toBe(403);
    expect(mocks.receivePurchaseOrder).not.toHaveBeenCalled();

    mocks.receivePurchaseOrder.mockResolvedValueOnce(command(receipt));
    const received = response();
    const receiptBody = { expectedPurchaseOrderVersion: 1, items: [{ purchaseOrderItemId: ITEM_ID, quantity: '1', expectedReceivedQuantity: '0', inventoryItemId: ITEM_ID, expectedInventoryVersion: 1 }] };
    await run(routeStack(purchaseOrdersRouter, 'post', '/:id/receive'), request({ user: { ...request().user, role: UserRole.MANAGER }, params: { id: TARGET_ID }, body: receiptBody }), received);
    expect(received.body.data).toEqual({
      receiptId: 'receipt-1',
      purchaseOrderId: TARGET_ID,
      status: PurchaseOrderStatus.PARTIALLY_RECEIVED,
      lines: [{ purchaseOrderItemId: ITEM_ID, quantity: '0.500', inventoryItemId: ITEM_ID, stockMovementId: 'movement-1' }],
    });
    expect(received.body).toEqual(expect.objectContaining({ success: true, replayed: false, commandId: 'command-1' }));

    mocks.receivePurchaseOrder.mockResolvedValueOnce(command(receipt, true));
    const replayedReceipt = response();
    await run(routeStack(purchaseOrdersRouter, 'post', '/:id/receive'), request({ user: { ...request().user, role: UserRole.MANAGER }, params: { id: TARGET_ID }, body: receiptBody }), replayedReceipt);
    expect(replayedReceipt.body).toEqual({
      success: true,
      data: received.body.data,
      replayed: true,
      commandId: 'command-1',
    });
  });

  it('guards and forwards durable legacy inventory mapping by role, facility, validation, and replay envelope', async () => {
    const stack = routeStack(purchaseOrdersRouter, 'post', '/:purchaseOrderId/items/:itemId/inventory-mapping');
    const body = { inventoryItemId: ITEM_ID, expectedItemVersion: 1, idempotencyKey: 'mapping-key' };
    for (const role of [UserRole.TECHNICIAN, UserRole.VIEWER, UserRole.REQUESTER]) {
      const res = response();
      await run(stack, request({ user: { ...request().user, role }, params: { purchaseOrderId: TARGET_ID, itemId: ITEM_ID }, body }), res);
      expect(res.statusCode).toBe(403);
      expect(res.body.error.code).toBe('INSUFFICIENT_ROLE');
    }
    for (const role of [UserRole.MANAGER, UserRole.ADMIN]) {
      mocks.mapPurchaseOrderItemInventoryDurable.mockResolvedValueOnce(command({ id: ITEM_ID, purchaseOrderId: TARGET_ID, inventoryDisposition: 'STOCK', inventoryItemId: ITEM_ID, version: 2 }, role === UserRole.ADMIN));
      const res = response();
      await run(stack, request({ user: { ...request().user, role }, params: { purchaseOrderId: TARGET_ID, itemId: ITEM_ID }, body }), res);
      expect(res.body).toEqual(expect.objectContaining({ success: true, replayed: role === UserRole.ADMIN, commandId: 'command-1', data: expect.objectContaining({ inventoryDisposition: 'STOCK', inventoryItemId: ITEM_ID }) }));
    }
    expect(mocks.mapPurchaseOrderItemInventoryDurable).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ role: UserRole.MANAGER }), TARGET_ID, ITEM_ID, body);

    const invalid = response();
    await run(stack, request({ params: { purchaseOrderId: 'bad', itemId: ITEM_ID }, body }), invalid);
    expect(invalid.statusCode).toBe(400);

    mocks.assertFacilityAccess.mockResolvedValueOnce(false);
    const denied = response();
    await run(stack, request({ params: { purchaseOrderId: TARGET_ID, itemId: ITEM_ID }, body }), denied);
    expect(denied.statusCode).toBe(403);
    expect(denied.body.error.code).toBe('FACILITY_ACCESS_DENIED');

    const typed = new mocks.MaterialRequestError(409, 'PROCUREMENT_VERSION_CONFLICT', 'stale');
    mocks.mapPurchaseOrderItemInventoryDurable.mockRejectedValueOnce(typed);
    const failure = response();
    const errors = await run(stack, request({ params: { purchaseOrderId: TARGET_ID, itemId: ITEM_ID }, body }), failure);
    expect(errors).toEqual([typed]);
  });

  it.each([
    ['create', 'post', '/', UserRole.TECHNICIAN, createBody, mocks.createPurchaseOrderDurable, false],
    ['update', 'put', '/:id', UserRole.TECHNICIAN, { expectedVersion: 1, notes: 'updated' }, mocks.updatePurchaseOrderDraftDurable, false],
    ['submit', 'post', '/:id/submit', UserRole.TECHNICIAN, { expectedVersion: 1 }, mocks.submitPurchaseOrderDurable, false],
    ['approve', 'post', '/:id/approve', UserRole.MANAGER, { expectedVersion: 1 }, mocks.approvePurchaseOrderDurable, true],
    ['reject', 'post', '/:id/reject', UserRole.MANAGER, { expectedVersion: 1, reason: 'too expensive' }, mocks.rejectPurchaseOrderDurable, true],
    ['reopen', 'post', '/:id/reopen', UserRole.MANAGER, { expectedVersion: 1 }, mocks.reopenPurchaseOrderDurable, true],
    ['send', 'post', '/:id/order', UserRole.MANAGER, { expectedVersion: 1 }, mocks.sendPurchaseOrderDurable, true],
    ['cancel', 'post', '/:id/cancel', UserRole.MANAGER, { expectedVersion: 1 }, mocks.cancelPurchaseOrderDurable, true],
  ])('serializes a %s command by actor commercial scope, including replay envelopes', async (_name, method, path, role, body, service, canSeeCommercial) => {
    service.mockResolvedValueOnce(command(purchaseOrder, true));
    const res = response();
    await run(routeStack(purchaseOrdersRouter, method, path), request({ user: { ...request().user, role }, params: { id: TARGET_ID }, body }), res);

    expect(res.body).toEqual(expect.objectContaining({ success: true, replayed: true, commandId: 'command-1' }));
    expect(Object.keys(res.body).sort()).toEqual(['commandId', 'data', 'replayed', 'success']);
    expect(res.body.data).toMatchObject({ id: TARGET_ID, status: PurchaseOrderStatus.DRAFT, version: 3 });
    if (canSeeCommercial) {
      expect(res.body.data).toMatchObject({
        vendorName: 'Private Supplier',
        vendorEmail: 'sales@private.example',
        vendorPhone: '+90 555 111 22 33',
        totalAmount: 1250,
        items: [{ unitPrice: 500, unitPriceDecimal: '500.0000', totalPrice: 750, totalPriceDecimal: '750.0000' }],
      });
    } else {
      for (const field of ['vendorName', 'vendorEmail', 'vendorPhone', 'totalAmount']) {
        expect(res.body.data).not.toHaveProperty(field);
      }
      for (const field of ['unitPrice', 'unitPriceDecimal', 'totalPrice', 'totalPriceDecimal']) {
        expect(res.body.data.items[0]).not.toHaveProperty(field);
      }
    }
  });

  it('passes handler failures to Express error middleware instead of changing the error contract', async () => {
    mocks.purchaseOrderService.getAll.mockRejectedValueOnce(new Error('database unavailable'));
    const list = response();
    const listErrors = await run(routeStack(purchaseOrdersRouter, 'get', '/'), request(), list);
    expect(listErrors).toHaveLength(1);

    mocks.receivePurchaseOrder.mockRejectedValueOnce(new Error('receipt failed'));
    const receive = response();
    const receiveErrors = await run(routeStack(purchaseOrdersRouter, 'post', '/:id/receive'), request({
      params: { id: TARGET_ID },
      body: {
        expectedPurchaseOrderVersion: 1,
        items: [{ purchaseOrderItemId: ITEM_ID, quantity: '1', expectedReceivedQuantity: '0' }],
      },
    }), receive);
    expect(receiveErrors).toHaveLength(1);
  });
});
