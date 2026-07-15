import { describe, expect, it, vi } from 'vitest';
import { MaterialRequestStatus, PurchaseOrderStatus, UserRole } from '@prisma/client';

vi.mock('./facilityScopeService', () => ({
  getAccessibleFacilityIds: vi.fn().mockResolvedValue(['facility-1']),
  assertEntityFacilityAccess: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./procurementAuthorizationService', () => ({
  resolveMaterialRequestApprovers: vi.fn().mockResolvedValue({ managerIds: ['manager-1'], fallbackAdminIds: ['admin-1'], eligibleIds: ['manager-1'], mode: 'MANAGER' }),
  resolvePurchaseOrderApprovers: vi.fn().mockResolvedValue({ managerIds: ['manager-1'], fallbackAdminIds: ['admin-1'], eligibleIds: ['manager-1'], mode: 'MANAGER' }),
}));

import { listProcurementInbox, countProcurementApprovals } from './procurementInboxService';

function db() {
  return {
    materialRequest: { findMany: vi.fn().mockResolvedValue([{
      id: 'request-1', companyId: 'company-1', facilityId: 'facility-1', requestedById: 'technician-1',
      status: MaterialRequestStatus.PENDING_APPROVAL, reason: 'Need filter', createdAt: new Date(), updatedAt: new Date(),
      facility: { id: 'facility-1', name: 'Workshop' }, requestedBy: { id: 'technician-1', name: 'Tech' }, items: [{ id: 'item-1' }],
    }]) },
    purchaseOrder: { findMany: vi.fn().mockResolvedValue([{
      id: 'po-1', companyId: 'company-1', facilityId: 'facility-1', poNumber: 'PO-1', status: PurchaseOrderStatus.PENDING_APPROVAL,
      vendorName: 'Secret Vendor', totalAmount: 999, currency: 'USD', materialRequestId: null,
      createdAt: new Date(), updatedAt: new Date(), facility: { id: 'facility-1', name: 'Workshop' }, items: [{ id: 'po-item-1' }], materialRequest: null,
    }]) },
  } as any;
}

const manager = { id: 'manager-1', companyId: 'company-1', role: UserRole.MANAGER } as any;

describe('procurement inbox scope and disclosure', () => {
  it('counts only ordinarily approvable requests and POs', async () => {
    const count = await countProcurementApprovals(db(), manager);
    expect(count).toBe(2);
  });

  it('does not expose approval work to a technician', async () => {
    const items = await listProcurementInbox(db(), { ...manager, id: 'technician-1', role: UserRole.TECHNICIAN }, { view: 'pending-approvals' });
    expect(items).toEqual([]);
  });

  it('hides supplier and cost fields from lower roles while preserving safe deep links', async () => {
    const items = await listProcurementInbox(db(), { ...manager, role: UserRole.TECHNICIAN }, { view: 'purchase-orders' });
    expect(items).toHaveLength(1);
    expect(items[0]).not.toHaveProperty('vendorName');
    expect(items[0]).not.toHaveProperty('totalAmount');
    expect((items[0] as any).actionUrl).toBe('/purchase-orders/po-1');
    expect((items[0] as any).actionUrl).not.toMatch(/^\/\//);
  });

  it('returns requester-owned material requests with linked purchase-order summaries', async () => {
    const client = db();
    const request = {
      id: '\u0001', companyId: 'company-1', facilityId: 'facility-1', requestedById: 'manager-1',
      status: MaterialRequestStatus.APPROVED, reason: 'Need valve', createdAt: new Date(), updatedAt: new Date(),
      facility: null, requestedBy: null, items: [], purchaseOrder: {
        id: 'po-linked', companyId: 'company-1', facilityId: 'facility-1', poNumber: 'PO-LINKED',
        status: PurchaseOrderStatus.PENDING_APPROVAL, vendorName: 'Vendor', totalAmount: 12, currency: 'USD',
        materialRequestId: '\u0001', createdAt: new Date(), updatedAt: new Date(), facility: { id: 'facility-1', name: 'Workshop' }, items: [{ id: 'line' }],
      },
    };
    client.materialRequest.findMany.mockResolvedValue([request]);
    const items = await listProcurementInbox(client, manager, { view: 'my-requests', facilityId: 'facility-1' });
    expect(items).toHaveLength(1);
    expect((items[0] as any).purchaseOrder).toEqual(expect.objectContaining({ id: 'po-linked', actionUrl: '/purchase-orders/po-linked' }));
    expect((items[0] as any).actionUrl).toBe('/');
    expect(client.materialRequest.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ facilityId: 'facility-1', requestedById: 'manager-1' }) }));
  });
});
