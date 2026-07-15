import { describe, expect, it, vi } from 'vitest';
import { Prisma, ProcurementCommandStatus, ProcurementCommandType, UserRole } from '@prisma/client';
import { createMaterialRequestDurable } from './procurementWorkflowService';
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

const body = {
  facilityId,
  reason: 'Two spark plugs',
  items: [{ inventoryItemId, quantity: '2.5' }],
};

describe('durable material-request creation', () => {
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
