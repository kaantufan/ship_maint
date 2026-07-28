import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PurchaseOrderStatus, UserRole } from '@prisma/client';

const commandMocks = vi.hoisted(() => ({
  executeProcurementCommand: vi.fn(),
  writeProcurementAudit: vi.fn().mockResolvedValue(undefined),
  writeProcurementOutbox: vi.fn().mockResolvedValue(undefined),
  applyLinkedStockDelta: vi.fn().mockResolvedValue({ movementId: 'movement-1' }),
}));

vi.mock('./procurementCommandService', () => ({
  executeProcurementCommand: commandMocks.executeProcurementCommand,
  writeProcurementAudit: commandMocks.writeProcurementAudit,
  writeProcurementOutbox: commandMocks.writeProcurementOutbox,
}));
vi.mock('./inventoryService', () => ({ applyLinkedStockDelta: commandMocks.applyLinkedStockDelta }));

import { receivePurchaseOrder } from './purchaseReceiptService';

const actor = { id: 'receiver', companyId: 'company', name: 'Receiver', role: UserRole.TECHNICIAN } as const;

function db(order: any = null) {
  return { purchaseOrder: { findFirst: vi.fn().mockResolvedValue(order) } } as any;
}

function fullDb(order: any) {
  const client: any = {
    purchaseOrder: { findFirst: vi.fn().mockResolvedValue(order), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    purchaseReceipt: { create: vi.fn().mockResolvedValue({ id: 'receipt-1' }) },
    purchaseReceiptLine: { create: vi.fn().mockResolvedValue({ id: 'receipt-line-1' }) },
    purchaseOrderItem: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findMany: vi.fn().mockResolvedValue([{ quantityDecimal: '2', receivedQuantityDecimal: '2' }]),
    },
    inventoryItem: { findFirst: vi.fn().mockResolvedValue({ id: 'inventory-1', version: 4, name: 'Filter', unit: 'piece' }) },
    user: { findMany: vi.fn().mockResolvedValue([]) },
  };
  commandMocks.executeProcurementCommand.mockImplementation(async (_db: any, _actor: any, _input: any, authorize: any, handler: any) => {
    await authorize();
    return { result: await handler(client, 'command-1'), replayed: false, commandId: 'command-1' };
  });
  return client;
}

describe('purchase receipt safety boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    commandMocks.writeProcurementAudit.mockResolvedValue(undefined);
    commandMocks.writeProcurementOutbox.mockResolvedValue(undefined);
    commandMocks.applyLinkedStockDelta.mockResolvedValue({ movementId: 'movement-1' });
  });

  it('requires an idempotency key before any stock mutation', async () => {
    const client = db({ id: 'po', companyId: 'company', facilityId: 'facility', status: PurchaseOrderStatus.SENT, items: [] });
    await expect(receivePurchaseOrder(client, actor, 'po', { items: [{ purchaseOrderItemId: 'line', quantity: '1' }] }, '')).rejects.toMatchObject({ code: 'PROCUREMENT_IDEMPOTENCY_REQUIRED' });
  });

  it('rejects JSON numeric quantities instead of converting through native float', async () => {
    const client = db({ id: 'po', companyId: 'company', facilityId: 'facility', status: PurchaseOrderStatus.SENT, items: [] });
    await expect(receivePurchaseOrder(client, actor, 'po', { items: [{ purchaseOrderItemId: 'line', quantity: 1 }] }, 'receipt-key')).rejects.toMatchObject({ code: 'INVALID_DECIMAL' });
  });

  it('rejects a new receipt on a non-receivable order inside the command handler', async () => {
    const transactional = fullDb({ id: 'po', companyId: 'company', facilityId: 'facility', status: PurchaseOrderStatus.DRAFT, version: 1, materialRequest: null, items: [] });
    await expect(receivePurchaseOrder(transactional, actor, 'po', { items: [{ purchaseOrderItemId: 'line', quantity: '1' }] }, 'receipt-key')).rejects.toMatchObject({ code: 'PROCUREMENT_RECEIPT_STATE_CONFLICT' });
  });

  it('lets the command boundary replay a completed receipt after the order becomes terminal', async () => {
    const stored = { receiptId: 'receipt-1', purchaseOrderId: 'po', status: PurchaseOrderStatus.RECEIVED, lines: [] };
    commandMocks.executeProcurementCommand.mockResolvedValueOnce({ result: stored, replayed: true, commandId: 'command-1' });
    const client = db({ id: 'po', companyId: 'company', facilityId: 'facility', status: PurchaseOrderStatus.RECEIVED, items: [] });

    await expect(receivePurchaseOrder(client, actor, 'po', {
      items: [{ purchaseOrderItemId: 'line', quantity: '1' }],
    }, 'receipt-key')).resolves.toEqual({ result: stored, replayed: true, commandId: 'command-1' });
  });

  it('receives audited stock lines atomically and records exact receipt evidence', async () => {
    const order = {
      id: 'po', companyId: 'company', facilityId: 'facility', status: PurchaseOrderStatus.SENT, version: 1,
      materialRequest: { id: 'request-1', requestedById: 'requester-1' },
      items: [{ id: 'line', companyId: 'company', facilityId: 'facility', quantityDecimal: '2', receivedQuantityDecimal: '0',
        inventoryDisposition: 'STOCK', inventoryItemId: 'inventory-1', description: 'Filter', version: 4 }],
    };
    const client = fullDb(order);
    const result = await receivePurchaseOrder(client, actor, 'po', {
      items: [{ purchaseOrderItemId: 'line', quantity: '2', inventoryItemId: 'inventory-1' }],
    }, 'receipt-key');
    expect(result.result.status).toBe(PurchaseOrderStatus.RECEIVED);
    expect(result.result.lines[0]).toEqual(expect.objectContaining({ purchaseOrderItemId: 'line', quantity: '2', inventoryItemId: 'inventory-1', stockMovementId: 'movement-1' }));
    expect(client.purchaseReceipt.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ procurementCommandId: 'command-1', purchaseOrderId: 'po' }) }));
    expect(client.purchaseReceiptLine.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ itemNameSnapshot: 'Filter', unitSnapshot: 'piece', stockMovementId: 'movement-1' }) }));
    expect(commandMocks.applyLinkedStockDelta).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ procurementCommandId: 'command-1', direction: 'IN' }));
    expect(commandMocks.writeProcurementOutbox).toHaveBeenCalledWith(expect.anything(), actor, 'company', 'facility', 'command-1', expect.arrayContaining([expect.objectContaining({ userId: 'requester-1', eventType: 'PURCHASE_ORDER_RECEIVED' })]));
  });

  it('rejects duplicate, missing, and mismatched receipt mappings before stock mutation', async () => {
    const order = {
      id: 'po', companyId: 'company', facilityId: 'facility', status: PurchaseOrderStatus.SENT, version: 1,
      materialRequest: null,
      items: [{ id: 'line', companyId: 'company', facilityId: 'facility', quantityDecimal: '2', receivedQuantityDecimal: '0',
        inventoryDisposition: 'UNRESOLVED', inventoryItemId: null, description: 'Unmapped', version: 1 }],
    };
    const client = fullDb(order);
    await expect(receivePurchaseOrder(client, actor, 'po', {
      items: [{ purchaseOrderItemId: 'line', quantity: '1' }, { purchaseOrderItemId: 'line', quantity: '1' }],
    }, 'duplicate-key')).rejects.toMatchObject({ code: 'PROCUREMENT_DUPLICATE_ITEM' });
    await expect(receivePurchaseOrder(client, actor, 'po', {
      items: [{ purchaseOrderItemId: 'line', quantity: '1' }],
    }, 'unresolved-key')).rejects.toMatchObject({ code: 'INVENTORY_MAPPING_REQUIRED' });
    expect(commandMocks.applyLinkedStockDelta).not.toHaveBeenCalled();
  });
});
