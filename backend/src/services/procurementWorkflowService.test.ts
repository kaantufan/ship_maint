import { describe, expect, it, vi } from 'vitest';
import { Prisma, ProcurementCommandStatus, ProcurementCommandType, PurchaseOrderStatus, UserRole } from '@prisma/client';
import { cancelPurchaseOrderDurable, createMaterialRequestDurable } from './procurementWorkflowService';
import { procurementPayloadHash } from './procurementCommandService';

const actor = {
  id: 'requester-1',
  companyId: 'company-1',
  name: 'Requester',
  role: UserRole.TECHNICIAN,
} as const;
const facilityId = 'facility-1';
const inventoryItemId = 'inventory-1';

function requestResult(id = 'request-1') {
  return {
    id,
    companyId: actor.companyId,
    facilityId,
    requestedById: actor.id,
    status: 'DRAFT',
    reason: 'Two spark plugs',
    items: [{
      id: 'request-item-1',
      inventoryItemId,
      quantity: new Prisma.Decimal('2.500'),
      unitSnapshot: 'piece',
      itemNameSnapshot: 'Spark plug',
      partNumberSnapshot: 'SP-1',
    }],
  };
}

function mockDb() {
  const db: any = {
    facility: { findFirst: vi.fn().mockResolvedValue({ id: facilityId }) },
    facilityAssignment: { findFirst: vi.fn().mockResolvedValue({ id: 'assignment-1' }) },
    user: {
      findMany: vi.fn().mockResolvedValue([
        { id: 'manager-1', role: UserRole.MANAGER, facilityAssignments: [{ id: 'manager-assignment' }] },
      ]),
    },
    inventoryItem: {
      findMany: vi.fn().mockResolvedValue([{ id: inventoryItemId, name: 'Spark plug', unit: 'piece', partNumber: 'SP-1' }]),
    },
    materialRequest: { create: vi.fn().mockImplementation(async ({ data }: any) => requestResult(data.id)) },
    procurementAudit: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    procurementCommand: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 'command-1' }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  db.$transaction = vi.fn(async (callback: (tx: any) => Promise<unknown>) => callback(db));
  return db;
}

function cancelDb() {
  let order = {
    id: 'purchase-order-1',
    companyId: actor.companyId,
    facilityId,
    status: PurchaseOrderStatus.APPROVED,
    version: 3,
    poNumber: 'PO-1',
    createdById: actor.id,
    items: [],
    _count: { receipts: 0 },
    materialRequest: null,
  };
  const commands = new Map<string, any>();
  const db: any = {
    facility: { findFirst: vi.fn().mockResolvedValue({ id: facilityId }) },
    facilityAssignment: { findFirst: vi.fn().mockResolvedValue({ id: 'assignment-1' }) },
    purchaseOrder: {
      findFirst: vi.fn().mockImplementation(async () => ({ ...order })),
      updateMany: vi.fn().mockImplementation(async ({ where, data }: any) => {
        if (
          where.id !== order.id
          || where.companyId !== order.companyId
          || where.version !== order.version
          || (typeof where.status === 'string'
            ? where.status !== order.status
            : !where.status.in.includes(order.status))
        ) return { count: 0 };
        order = { ...order, status: data.status, version: order.version + 1 };
        return { count: 1 };
      }),
    },
    procurementAudit: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    procurementCommand: {
      findFirst: vi.fn().mockImplementation(async ({ where }: any) => commands.get(where.idempotencyKey) ?? null),
      create: vi.fn().mockImplementation(async ({ data }: any) => {
        commands.set(data.idempotencyKey, { ...data });
        return { ...data };
      }),
      updateMany: vi.fn().mockImplementation(async ({ where, data }: any) => {
        const entry = [...commands.values()].find((candidate) => candidate.id === where.id);
        if (!entry) return { count: 0 };
        Object.assign(entry, data);
        return { count: 1 };
      }),
    },
  };
  db.$transaction = vi.fn(async (callback: (tx: any) => Promise<unknown>) => callback(db));
  return { db, currentOrder: () => ({ ...order }) };
}

const body = {
  facilityId,
  reason: 'Two spark plugs',
  items: [{ inventoryItemId, quantity: '2.5' }],
};

describe('durable material-request creation', () => {
  it.each([UserRole.REQUESTER, UserRole.VIEWER])('rejects %s through the explicit create allowlist', async (role) => {
    await expect(createMaterialRequestDurable(mockDb(), { ...actor, role }, body, `create-${role}`))
      .rejects.toMatchObject({ code: 'PROCUREMENT_REQUEST_FORBIDDEN' });
  });

  it('rejects unknown root and item fields before opening a transaction', async () => {
    const rootDb = mockDb();
    await expect(createMaterialRequestDurable(rootDb, actor, { ...body, unexpected: true }, 'unknown-root'))
      .rejects.toMatchObject({ code: 'PROCUREMENT_INVALID_INPUT' });
    expect(rootDb.$transaction).not.toHaveBeenCalled();

    const itemDb = mockDb();
    await expect(createMaterialRequestDurable(itemDb, actor, {
      ...body,
      items: [{ ...body.items[0], unexpected: true }],
    }, 'unknown-item')).rejects.toMatchObject({ code: 'PROCUREMENT_INVALID_INPUT' });
    expect(itemDb.$transaction).not.toHaveBeenCalled();
  });

  it('prepares the aggregate before inserting the FK-constrained command', async () => {
    const db = mockDb();
    const order: string[] = [];
    let preparedId = '';
    db.materialRequest.create.mockImplementation(async ({ data }: any) => {
      preparedId = data.id;
      order.push('request');
      return requestResult(data.id);
    });
    db.procurementCommand.create.mockImplementation(async ({ data }: any) => {
      order.push(`command:${data.materialRequestId}`);
      return { id: data.id };
    });

    const result = await createMaterialRequestDurable(db, actor, body, 'create-key-1');

    expect(order).toEqual(['request', `command:${preparedId}`]);
    expect(db.procurementAudit.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ materialRequestId: preparedId, action: 'CREATE' }),
    }));
    expect(result.replayed).toBe(false);
    expect(result.result.items[0].quantity).toBe('2.5');
  });

  it('does not hash the server-generated request id into a create idempotency key', () => {
    const base = {
      idempotencyKey: 'same-key',
      commandType: ProcurementCommandType.MATERIAL_REQUEST_CREATE,
      companyId: actor.companyId,
      facilityId,
      payload: body,
    };
    expect(procurementPayloadHash({ ...base, materialRequestId: 'request-a' }, actor))
      .toBe(procurementPayloadHash({ ...base, materialRequestId: 'request-b' }, actor));
  });

  it('rolls back the prepared aggregate without leaving a dangling failed command', async () => {
    const db = mockDb();
    db.procurementCommand.updateMany.mockRejectedValueOnce(Object.assign(new Error('audit failure'), { code: 'PROCUREMENT_AUDIT_FAILED' }));
    db.$transaction.mockImplementationOnce(async (callback: (tx: any) => Promise<unknown>) => {
      // A real Prisma transaction rolls this write back when the callback
      // rejects.  The mock still records the order so the no-dangling-marker
      // assertion remains explicit.
      return callback(db);
    });

    await expect(createMaterialRequestDurable(db, actor, body, 'failing-key'))
      .rejects.toMatchObject({ code: 'PROCUREMENT_AUDIT_FAILED' });
    expect(db.procurementCommand.create).toHaveBeenCalledTimes(1);
    expect(db.procurementCommand.create.mock.calls[0][0].data.status).toBe(ProcurementCommandStatus.PENDING);
    expect(db.procurementCommand.create.mock.calls.every((call: any[]) => call[0].data.status !== ProcurementCommandStatus.FAILED)).toBe(true);
  });
});

describe('durable purchase-order cancellation replay', () => {
  it('replays the same completed command before evaluating terminal aggregate state', async () => {
    const harness = cancelDb();
    const manager = { ...actor, role: UserRole.MANAGER };

    const first = await cancelPurchaseOrderDurable(harness.db, manager, 'purchase-order-1', 3, 'cancel-key');
    const replay = await cancelPurchaseOrderDurable(harness.db, manager, 'purchase-order-1', 3, 'cancel-key');

    expect(first.replayed).toBe(false);
    expect(replay.replayed).toBe(true);
    expect(replay.commandId).toBe(first.commandId);
    expect(replay.result).toEqual(first.result);
    expect(harness.currentOrder()).toMatchObject({ status: PurchaseOrderStatus.CANCELLED, version: 4 });
    expect(harness.db.purchaseOrder.updateMany).toHaveBeenCalledTimes(1);
  });

  it('keeps a new key and same-key payload drift deterministic after cancellation', async () => {
    const harness = cancelDb();
    const manager = { ...actor, role: UserRole.MANAGER };
    await cancelPurchaseOrderDurable(harness.db, manager, 'purchase-order-1', 3, 'cancel-key');

    await expect(cancelPurchaseOrderDurable(harness.db, manager, 'purchase-order-1', 4, 'different-key'))
      .rejects.toMatchObject({ statusCode: 409 });
    await expect(cancelPurchaseOrderDurable(harness.db, manager, 'purchase-order-1', 4, 'cancel-key'))
      .rejects.toMatchObject({ code: 'PROCUREMENT_IDEMPOTENCY_KEY_REUSE' });
  });
});
