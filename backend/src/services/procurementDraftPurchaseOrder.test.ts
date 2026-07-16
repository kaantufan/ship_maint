import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PurchaseOrderStatus, UserRole } from '@prisma/client';
import {
  createPurchaseOrderDurable,
  updatePurchaseOrderDraftDurable,
} from './procurementWorkflowService';

const companyId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const facilityId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const poId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const actor = {
  id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  companyId,
  name: 'Draft editor',
  role: UserRole.TECHNICIAN,
} as const;

function order(id = poId) {
  return {
    id,
    companyId,
    facilityId,
    status: PurchaseOrderStatus.DRAFT,
    createdById: actor.id,
    version: 1,
    vendorName: 'Supplier',
    items: [],
  };
}

function mockDb() {
  const db: any = {
    facility: { findFirst: vi.fn().mockResolvedValue({ id: facilityId }) },
    facilityAssignment: { findFirst: vi.fn().mockResolvedValue({ id: 'assignment-1' }) },
    part: { findMany: vi.fn().mockResolvedValue([]) },
    purchaseOrder: {
      findFirst: vi.fn().mockResolvedValue(order()),
      create: vi.fn().mockImplementation(async ({ data }: any) => ({
        ...order(data.id),
        ...data,
        items: data.items?.create ?? [],
      })),
      update: vi.fn().mockResolvedValue({ ...order(), version: 2, items: [] }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    purchaseOrderItem: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    procurementAudit: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    procurementCommand: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockImplementation(async ({ data }: any) => ({ id: data.id })),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    $executeRaw: vi.fn().mockResolvedValue(1),
  };
  db.$transaction = vi.fn(async (callback: (tx: any) => Promise<unknown>) => callback(db));
  return db;
}

const createBody = {
  facilityId,
  vendorName: 'Supplier',
  items: [{ description: 'Lubricant', quantity: '2.5', unitPrice: '1.25' }],
};

describe('durable draft purchase-order commands', () => {
  let db: ReturnType<typeof mockDb>;

  beforeEach(() => { db = mockDb(); });

  it('creates the PO before the command FK and replays the same key without a second PO', async () => {
    const first = await createPurchaseOrderDurable(db, actor, createBody, 'po-create-001');
    expect(first.replayed).toBe(false);
    expect(db.purchaseOrder.create).toHaveBeenCalledOnce();
    expect(db.procurementCommand.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        commandType: 'PURCHASE_ORDER_CREATE',
        purchaseOrderId: expect.any(String),
      }),
    }));
    expect(db.procurementAudit.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: 'CREATE', purchaseOrderId: expect.any(String) }),
    }));

    const commandData = db.procurementCommand.create.mock.calls[0][0].data;
    db.procurementCommand.findFirst.mockResolvedValue({
      id: commandData.id,
      payloadHash: commandData.payloadHash,
      status: 'COMPLETED',
      result: first.result,
    });
    const replay = await createPurchaseOrderDurable(db, actor, createBody, 'po-create-001');
    expect(replay.replayed).toBe(true);
    expect(replay.commandId).toBe(commandData.id);
    expect(db.purchaseOrder.create).toHaveBeenCalledOnce();
  });

  it('uses expectedVersion as a durable CAS boundary for draft edits', async () => {
    const result = await updatePurchaseOrderDraftDurable(
      db,
      actor,
      poId,
      1,
      { notes: 'Updated', items: [{ description: 'Seal', quantity: '0.125', unitPrice: '4.2' }] },
      'po-update-001',
    );
    expect(result.replayed).toBe(false);
    expect(db.purchaseOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ companyId, id: poId, status: PurchaseOrderStatus.DRAFT, version: 1 }),
      data: expect.objectContaining({ version: { increment: 1 } }),
    }));
    expect(db.procurementCommand.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ commandType: 'PURCHASE_ORDER_UPDATE', expectedVersion: 1 }),
    }));
    expect(db.procurementAudit.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: 'UPDATE', fromState: 'DRAFT', toState: 'DRAFT' }),
    }));
  });

  it('rejects unsupported update fields before any command is written', async () => {
    await expect(updatePurchaseOrderDraftDurable(
      db,
      actor,
      poId,
      1,
      { facilityId, notes: 'must not move facility' },
      'po-update-002',
    )).rejects.toMatchObject({ statusCode: 400, code: 'PROCUREMENT_INVALID_INPUT' });
    expect(db.procurementCommand.create).not.toHaveBeenCalled();
  });
});
