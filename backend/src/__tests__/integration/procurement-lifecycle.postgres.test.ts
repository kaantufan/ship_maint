import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MaterialRequestStatus,
  Prisma,
  PrismaClient,
  ProcurementCommandStatus,
  PurchaseOrderStatus,
  UserRole,
} from '@prisma/client';
import {
  approveMaterialRequestDurable,
  approvePurchaseOrderDurable,
  convertMaterialRequestDurable,
  createMaterialRequestDurable,
  sendPurchaseOrderDurable,
  submitMaterialRequestDurable,
} from '../../services/procurementWorkflowService';
import { listMaterialRequests } from '../../services/materialRequestService';
import { purchaseOrderService } from '../../services/purchaseOrderService';
import { receivePurchaseOrder, type PurchaseReceiptInput } from '../../services/purchaseReceiptService';
import type { TenantPrismaClient } from '../../config/tenantPrisma';
import { parseQuantityDecimalString, parseStockDecimalString } from '../../lib/decimalString';

// Opt in only with a URL for an isolated disposable PostgreSQL database. This
// suite never reads DATABASE_URL, so it cannot reach a shared or production DB.
const integrationUrl = process.env.NERYTH_PROCUREMENT_LIFECYCLE_TEST_DATABASE_URL;
const integrationDescribe = integrationUrl ? describe : describe.skip;

type InteractiveTransactionOptions = {
  maxWait?: number;
  timeout?: number;
  isolationLevel?: Prisma.TransactionIsolationLevel;
};

type TransactionCallback = (tx: Prisma.TransactionClient) => Promise<unknown>;

function boundValue(value: unknown, owner: object): unknown {
  return typeof value === 'function'
    ? (value as (...args: unknown[]) => unknown).bind(owner)
    : value;
}

function failReceiptAudit(db: PrismaClient): TenantPrismaClient {
  return new Proxy(db, {
    get(target, property, receiver) {
      if (property === '$transaction') {
        return (callback: TransactionCallback, options?: InteractiveTransactionOptions) => target.$transaction(
          async (tx) => callback(new Proxy(tx, {
            get(txTarget, txProperty, txReceiver) {
              if (txProperty === 'procurementAudit') {
                return new Proxy(txTarget.procurementAudit, {
                  get(delegate, operation, delegateReceiver) {
                    if (operation === 'create') {
                      return async () => { throw Object.assign(new Error('injected audit failure'), { code: 'PROCUREMENT_AUDIT_FAILED' }); };
                    }
                    return boundValue(Reflect.get(delegate, operation, delegateReceiver), delegate);
                  },
                });
              }
              return boundValue(Reflect.get(txTarget, txProperty, txReceiver), txTarget);
            },
          })),
          options,
        );
      }
      return boundValue(Reflect.get(target, property, receiver), target);
    },
  }) as unknown as TenantPrismaClient;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function pauseBeforeTransaction(db: PrismaClient) {
  const observed = deferred();
  const release = deferred();
  let paused = false;
  const client = new Proxy(db, {
    get(target, property, receiver) {
      if (property === '$transaction') {
        return async (callback: TransactionCallback, options?: InteractiveTransactionOptions) => {
          if (!paused) {
            paused = true;
            observed.resolve();
            await release.promise;
          }
          return target.$transaction(callback, options);
        };
      }
      return boundValue(Reflect.get(target, property, receiver), target);
    },
  }) as unknown as TenantPrismaClient;
  return { client, observed: observed.promise, release: release.resolve };
}

integrationDescribe('Task 31 procurement lifecycle against disposable PostgreSQL', () => {
  let db: PrismaClient;
  const suffix = `task31-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const companyId = crypto.randomUUID();
  const otherCompanyId = crypto.randomUUID();
  const facilityId = crypto.randomUUID();
  const inactiveFacilityId = crypto.randomUUID();
  const technicianId = crypto.randomUUID();
  const managerId = crypto.randomUUID();
  const adminId = crypto.randomUUID();
  const inventoryItemId = crypto.randomUUID();
  const technician = { id: technicianId, companyId, name: 'Task31 technician', role: UserRole.TECHNICIAN };
  const manager = { id: managerId, companyId, name: 'Task31 manager', role: UserRole.MANAGER };
  const admin = { id: adminId, companyId, name: 'Task31 admin', role: UserRole.ADMIN };
  const tenantDb = () => db as unknown as TenantPrismaClient;

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url: integrationUrl! } } });
    await db.company.createMany({ data: [
      { id: companyId, name: 'Task31 company', subdomain: suffix },
      { id: otherCompanyId, name: 'Task31 other', subdomain: `other-${suffix}` },
    ] });
    await db.facility.createMany({ data: [
      { id: facilityId, companyId, name: 'Task31 active facility' },
      { id: inactiveFacilityId, companyId, name: 'Task31 inactive facility', isActive: false },
    ] });
    await db.user.createMany({ data: [
      { id: technicianId, companyId, email: `tech-${suffix}@example.test`, passwordHash: 'not-used', name: technician.name, role: technician.role },
      { id: managerId, companyId, email: `manager-${suffix}@example.test`, passwordHash: 'not-used', name: manager.name, role: manager.role },
      { id: adminId, companyId, email: `admin-${suffix}@example.test`, passwordHash: 'not-used', name: admin.name, role: admin.role },
    ] });
    await db.facilityAssignment.createMany({ data: [
      { id: crypto.randomUUID(), companyId, facilityId, userId: technicianId },
      { id: crypto.randomUUID(), companyId, facilityId, userId: managerId },
    ] });
    await db.inventoryItem.create({ data: {
      id: inventoryItemId,
      companyId,
      facilityId,
      name: 'Task31 filter',
      unit: 'piece',
      currentStock: 5,
      minimumStock: 0,
    } });
  });

  afterAll(async () => {
    // The database is disposable and removed by the guarded runner. Avoid a
    // misleading partial cascade here: stock/audit evidence intentionally has
    // restrictive FKs so ordinary application code cannot erase history.
    await db?.$disconnect();
  });

  async function createSentOrder(label: string, quantity = '2') {
    const purchaseOrderId = crypto.randomUUID();
    const purchaseOrderItemId = crypto.randomUUID();
    await db.purchaseOrder.create({ data: {
      id: purchaseOrderId,
      companyId,
      facilityId,
      poNumber: `PO-${label}-${suffix}`,
      vendorName: 'Task31 supplier',
      status: PurchaseOrderStatus.SENT,
      createdById: managerId,
      createdByNameSnapshot: manager.name,
      version: 1,
      items: { create: {
        id: purchaseOrderItemId,
        facilityId,
        description: `Task31 ${label}`,
        quantity: Number(quantity),
        unitPrice: 1,
        totalPrice: Number(quantity),
        receivedQty: 0,
        quantityDecimal: quantity,
        unitPriceDecimal: '1',
        totalPriceDecimal: quantity,
        receivedQuantityDecimal: '0',
        inventoryItemId,
        inventoryDisposition: 'STOCK',
      } },
    } });
    const inventory = await db.inventoryItem.findUniqueOrThrow({ where: { id_companyId: { id: inventoryItemId, companyId } } });
    return {
      purchaseOrderId,
      purchaseOrderItemId,
      body: {
        expectedPurchaseOrderVersion: 1,
        items: [{
          purchaseOrderItemId,
          quantity: parseQuantityDecimalString('1'),
          expectedReceivedQuantity: parseStockDecimalString('0'),
          inventoryItemId,
          expectedInventoryVersion: inventory.version,
        }],
      } satisfies PurchaseReceiptInput,
    };
  }

  async function purchaseOrderMovementCount(purchaseOrderId: string) {
    const commands = await db.procurementCommand.findMany({
      where: { companyId, purchaseOrderId },
      select: { id: true },
    });
    return db.stockMovement.count({
      where: { companyId, procurementCommandId: { in: commands.map((command) => command.id) } },
    });
  }

  it('runs request through approval, conversion, commercial approval, send, and exact receipt evidence', async () => {
    const created = await createMaterialRequestDurable(tenantDb(), technician, {
      facilityId,
      reason: 'Task31 full lifecycle',
      items: [{ inventoryItemId, quantity: '1.25' }],
    }, `mr-create-${suffix}`);
    const requestId = (created.result as { id: string }).id;
    const submitted = await submitMaterialRequestDurable(tenantDb(), technician, requestId, 1, `mr-submit-${suffix}`);
    const approved = await approveMaterialRequestDurable(tenantDb(), manager, requestId, (submitted.result as { version: number }).version, `mr-approve-${suffix}`);
    const converted = await convertMaterialRequestDurable(tenantDb(), manager, requestId, (approved.result as { version: number }).version, {
      vendorName: 'Task31 supplier',
      vendorEmail: null,
      vendorPhone: null,
      notes: 'Task31 audited conversion',
    }, `mr-convert-${suffix}`);
    const purchaseOrderId = (converted.result as { id: string }).id;
    const approvedPo = await approvePurchaseOrderDurable(tenantDb(), admin, purchaseOrderId, 1, `po-approve-${suffix}`);
    const sent = await sendPurchaseOrderDurable(tenantDb(), manager, purchaseOrderId, (approvedPo.result as { version: number }).version, `po-send-${suffix}`);
    const line = await db.purchaseOrderItem.findFirstOrThrow({ where: { companyId, purchaseOrderId } });
    const inventory = await db.inventoryItem.findUniqueOrThrow({ where: { id_companyId: { id: inventoryItemId, companyId } } });
    const received = await receivePurchaseOrder(tenantDb(), manager, purchaseOrderId, {
      expectedPurchaseOrderVersion: (sent.result as { version: number }).version,
      items: [{
        purchaseOrderItemId: line.id,
        quantity: parseQuantityDecimalString('1.25'),
        expectedReceivedQuantity: parseStockDecimalString('0'),
        inventoryItemId,
        expectedInventoryVersion: inventory.version,
      }],
    }, `receipt-full-${suffix}`);

    expect(received.result).toMatchObject({ status: PurchaseOrderStatus.RECEIVED, lines: [{ quantity: '1.25' }] });
    const finalRequest = await db.materialRequest.findUniqueOrThrow({ where: { id_companyId: { id: requestId, companyId } } });
    const finalOrder = await db.purchaseOrder.findUniqueOrThrow({ where: { id_companyId: { id: purchaseOrderId, companyId } }, include: { items: true } });
    expect(finalRequest.status).toBe(MaterialRequestStatus.CONVERTED);
    expect(finalOrder.status).toBe(PurchaseOrderStatus.RECEIVED);
    expect(finalOrder.items[0].receivedQuantityDecimal.toString()).toBe('1.25');
    expect(await db.purchaseReceipt.count({ where: { companyId, purchaseOrderId } })).toBe(1);
    expect(await db.purchaseReceiptLine.count({ where: { companyId, purchaseOrderItemId: line.id } })).toBe(1);
    expect(await purchaseOrderMovementCount(purchaseOrderId)).toBe(1);
    expect(await db.procurementAudit.count({ where: { companyId, OR: [{ materialRequestId: requestId }, { purchaseOrderId }] } })).toBeGreaterThanOrEqual(8);
    expect(await db.procurementCommand.count({ where: { companyId, status: ProcurementCommandStatus.COMPLETED, OR: [{ materialRequestId: requestId }, { purchaseOrderId }] } })).toBe(7);
  });

  it('denies technician receipt before command, stock, receipt, or audit mutation', async () => {
    const fixture = await createSentOrder('TECH-DENY');
    await expect(receivePurchaseOrder(tenantDb(), technician, fixture.purchaseOrderId, fixture.body, `tech-deny-${suffix}`))
      .rejects.toMatchObject({ code: 'PROCUREMENT_RECEIPT_FORBIDDEN' });
    expect(await db.purchaseReceipt.count({ where: { companyId, purchaseOrderId: fixture.purchaseOrderId } })).toBe(0);
    expect(await db.procurementCommand.count({ where: { companyId, purchaseOrderId: fixture.purchaseOrderId } })).toBe(0);
    expect(await db.procurementAudit.count({ where: { companyId, purchaseOrderId: fixture.purchaseOrderId } })).toBe(0);
  });

  it('rejects stale aggregate, line, and inventory expectations without partial receipt effects', async () => {
    for (const [label, mutate] of [
      ['ORDER', (body: PurchaseReceiptInput) => { body.expectedPurchaseOrderVersion = 2; }],
      ['LINE', (body: PurchaseReceiptInput) => { body.items[0].expectedReceivedQuantity = parseStockDecimalString('0.5'); }],
      ['INVENTORY', (body: PurchaseReceiptInput) => { body.items[0].expectedInventoryVersion = (body.items[0].expectedInventoryVersion ?? 0) + 1; }],
    ] as const) {
      const fixture = await createSentOrder(`STALE-${label}`);
      mutate(fixture.body);
      await expect(receivePurchaseOrder(tenantDb(), manager, fixture.purchaseOrderId, fixture.body, `stale-${label}-${suffix}`))
        .rejects.toMatchObject({ code: 'PROCUREMENT_RECEIPT_VERSION_CONFLICT' });
      expect(await db.purchaseReceipt.count({ where: { companyId, purchaseOrderId: fixture.purchaseOrderId } })).toBe(0);
      expect(await purchaseOrderMovementCount(fixture.purchaseOrderId)).toBe(0);
      const order = await db.purchaseOrder.findUniqueOrThrow({ where: { id_companyId: { id: fixture.purchaseOrderId, companyId } }, include: { items: true } });
      expect(order).toMatchObject({ status: PurchaseOrderStatus.SENT, version: 1 });
      expect(order.items[0].receivedQuantityDecimal.toString()).toBe('0');
    }
  });

  it('serializes concurrent same-key receipts into one result and one immutable effect set', async () => {
    const fixture = await createSentOrder('CONCURRENT');
    const key = `concurrent-receipt-${suffix}`;
    const [first, second] = await Promise.all([
      receivePurchaseOrder(tenantDb(), manager, fixture.purchaseOrderId, fixture.body, key),
      receivePurchaseOrder(tenantDb(), manager, fixture.purchaseOrderId, fixture.body, key),
    ]);
    expect(first.commandId).toBe(second.commandId);
    expect([first.replayed, second.replayed].sort()).toEqual([false, true]);
    expect(first.result).toEqual(second.result);
    expect(await db.purchaseReceipt.count({ where: { companyId, purchaseOrderId: fixture.purchaseOrderId } })).toBe(1);
    expect(await db.purchaseReceiptLine.count({ where: { companyId, purchaseOrderItemId: fixture.purchaseOrderItemId } })).toBe(1);
    expect(await purchaseOrderMovementCount(fixture.purchaseOrderId)).toBe(1);
    expect(await db.procurementAudit.count({ where: { companyId, purchaseOrderId: fixture.purchaseOrderId, action: 'RECEIVE' } })).toBe(1);
    expect(await db.procurementCommand.count({ where: { companyId, purchaseOrderId: fixture.purchaseOrderId, status: ProcurementCommandStatus.COMPLETED } })).toBe(1);
    await expect(receivePurchaseOrder(tenantDb(), manager, fixture.purchaseOrderId, {
      ...fixture.body,
      items: [{ ...fixture.body.items[0], quantity: parseQuantityDecimalString('0.5') }],
    }, key)).rejects.toMatchObject({ code: 'PROCUREMENT_IDEMPOTENCY_KEY_REUSE' });
  });

  it('rolls receipt, stock, aggregate, and audit writes back together when audit persistence fails', async () => {
    const fixture = await createSentOrder('ROLLBACK');
    await expect(receivePurchaseOrder(failReceiptAudit(db), manager, fixture.purchaseOrderId, fixture.body, `rollback-${suffix}`))
      .rejects.toMatchObject({ code: 'PROCUREMENT_AUDIT_FAILED' });
    const order = await db.purchaseOrder.findUniqueOrThrow({ where: { id_companyId: { id: fixture.purchaseOrderId, companyId } }, include: { items: true } });
    expect(order).toMatchObject({ status: PurchaseOrderStatus.SENT, version: 1 });
    expect(order.items[0].receivedQuantityDecimal.toString()).toBe('0');
    expect(await db.purchaseReceipt.count({ where: { companyId, purchaseOrderId: fixture.purchaseOrderId } })).toBe(0);
    expect(await db.purchaseReceiptLine.count({ where: { companyId, purchaseOrderItemId: fixture.purchaseOrderItemId } })).toBe(0);
    expect(await purchaseOrderMovementCount(fixture.purchaseOrderId)).toBe(0);
    expect(await db.procurementAudit.count({ where: { companyId, purchaseOrderId: fixture.purchaseOrderId } })).toBe(0);
    expect(await db.procurementCommand.count({ where: { companyId, purchaseOrderId: fixture.purchaseOrderId, status: ProcurementCommandStatus.FAILED } })).toBe(1);
  });

  it('rechecks live manager role after preflight and rejects a concurrent downgrade with no receipt effects', async () => {
    const fixture = await createSentOrder('ROLE-DOWNGRADE');
    const paused = pauseBeforeTransaction(db);
    const receiptPromise = receivePurchaseOrder(paused.client, manager, fixture.purchaseOrderId, fixture.body, `role-downgrade-${suffix}`);
    await paused.observed;
    await db.user.update({ where: { id: managerId }, data: { role: UserRole.TECHNICIAN } });
    paused.release();
    try {
      await expect(receiptPromise).rejects.toMatchObject({ code: 'PROCUREMENT_ACTOR_ROLE_CHANGED' });
      expect(await db.purchaseReceipt.count({ where: { companyId, purchaseOrderId: fixture.purchaseOrderId } })).toBe(0);
      expect(await purchaseOrderMovementCount(fixture.purchaseOrderId)).toBe(0);
      expect(await db.procurementAudit.count({ where: { companyId, purchaseOrderId: fixture.purchaseOrderId } })).toBe(0);
    } finally {
      await db.user.update({ where: { id: managerId }, data: { role: UserRole.MANAGER } });
    }
  });

  it('omits inactive-facility procurement rows from organization-wide reads', async () => {
    const requestId = crypto.randomUUID();
    const purchaseOrderId = crypto.randomUUID();
    await db.materialRequest.create({ data: {
      id: requestId,
      companyId,
      facilityId: inactiveFacilityId,
      requestedById: technicianId,
      status: MaterialRequestStatus.DRAFT,
      reason: 'Must remain invisible',
    } });
    await db.purchaseOrder.create({ data: {
      id: purchaseOrderId,
      companyId,
      facilityId: inactiveFacilityId,
      poNumber: `PO-INACTIVE-${suffix}`,
      vendorName: 'Invisible supplier',
      status: PurchaseOrderStatus.DRAFT,
      createdById: managerId,
      createdByNameSnapshot: manager.name,
    } });
    const requests = await listMaterialRequests(tenantDb(), admin);
    const orders = await purchaseOrderService.getAll(tenantDb(), companyId, {}, { page: 1, limit: 100 });
    const stats = await purchaseOrderService.getStats(tenantDb(), companyId);
    expect(requests.some((request) => request.id === requestId)).toBe(false);
    expect(orders.items.some((order) => order.id === purchaseOrderId)).toBe(false);
    expect(stats.totalOrders).toBe(orders.total);
    await expect(purchaseOrderService.getById(tenantDb(), companyId, purchaseOrderId))
      .rejects.toMatchObject({ code: 'PURCHASE_ORDER_NOT_FOUND' });
  });
});
