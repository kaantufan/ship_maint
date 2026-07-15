import { describe, expect, it, vi } from 'vitest';
import { PurchaseOrderStatus, UserRole } from '@prisma/client';
import { receivePurchaseOrder } from './purchaseReceiptService';

const actor = { id: 'receiver', companyId: 'company', name: 'Receiver', role: UserRole.TECHNICIAN } as const;

function db(order: any = null) {
  return { purchaseOrder: { findFirst: vi.fn().mockResolvedValue(order) } } as any;
}

describe('purchase receipt safety boundary', () => {
  it('requires an idempotency key before any stock mutation', async () => {
    const client = db({ id: 'po', companyId: 'company', facilityId: 'facility', status: PurchaseOrderStatus.SENT, items: [] });
    await expect(receivePurchaseOrder(client, actor, 'po', { items: [{ purchaseOrderItemId: 'line', quantity: '1' }] }, '')).rejects.toMatchObject({ code: 'PROCUREMENT_IDEMPOTENCY_REQUIRED' });
  });

  it('rejects JSON numeric quantities instead of converting through native float', async () => {
    const client = db({ id: 'po', companyId: 'company', facilityId: 'facility', status: PurchaseOrderStatus.SENT, items: [] });
    await expect(receivePurchaseOrder(client, actor, 'po', { items: [{ purchaseOrderItemId: 'line', quantity: 1 }] }, 'receipt-key')).rejects.toMatchObject({ code: 'INVALID_DECIMAL' });
  });

  it('rejects receipt on a non-receivable order before opening a command', async () => {
    const client = db({ id: 'po', companyId: 'company', facilityId: 'facility', status: PurchaseOrderStatus.DRAFT, items: [] });
    await expect(receivePurchaseOrder(client, actor, 'po', { items: [{ purchaseOrderItemId: 'line', quantity: '1' }] }, 'receipt-key')).rejects.toMatchObject({ code: 'PROCUREMENT_RECEIPT_STATE_CONFLICT' });
  });
});
