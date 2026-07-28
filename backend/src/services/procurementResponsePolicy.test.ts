import { describe, expect, it } from 'vitest';
import { UserRole } from '@prisma/client';
import {
  serializePurchaseOrderForActor,
  serializePurchaseOrderStatsForActor,
} from './procurementResponsePolicy';

const purchaseOrder = {
  id: 'po-1',
  poNumber: 'PO-2026-ABC123',
  facilityId: 'facility-1',
  status: 'DRAFT',
  version: 4,
  currency: 'USD',
  notes: 'Deliver to the workshop',
  rejectionReason: 'Budget was not approved',
  vendorName: 'Secret Vendor',
  vendorEmail: 'purchasing@secret.example',
  vendorPhone: '+90 555 555 55 55',
  totalAmount: 1234.56,
  facility: { id: 'facility-1', name: 'Workshop' },
  _count: { items: 1, procurementCommands: 99 },
  approvedByUser: { id: 'manager-1', name: 'Procurement Manager', email: 'manager@secret.example' },
  items: [{
    id: 'line-1',
    partId: 'part-1',
    part: { id: 'part-1', name: 'Hydraulic assembly', partNumber: 'HYD-01', systemId: 'system-private' },
    description: 'Hydraulic seal',
    quantityDecimal: { toString: () => '2.500' },
    receivedQuantityDecimal: { toString: () => '0' },
    unitPrice: 493.824,
    unitPriceDecimal: { toString: () => '493.8240' },
    totalPrice: 1234.56,
    totalPriceDecimal: { toString: () => '1234.5600' },
    inventoryDisposition: 'STOCK',
    inventoryItemId: 'inventory-1',
    inventoryItem: { id: 'inventory-1', name: 'Mapped filter', unit: 'piece', version: 3, supplierNameSnapshot: 'must-not-leak' },
  }],
};

describe('procurement response policy', () => {
  it.each([UserRole.VIEWER, UserRole.TECHNICIAN])('removes commercial fields for %s without mutating the source', (role) => {
    const response = serializePurchaseOrderForActor({ role }, purchaseOrder);

    expect(response).not.toHaveProperty('vendorName');
    expect(response).not.toHaveProperty('vendorEmail');
    expect(response).not.toHaveProperty('vendorPhone');
    expect(response).not.toHaveProperty('totalAmount');
    expect(response.items[0]).not.toHaveProperty('unitPrice');
    expect(response.items[0]).not.toHaveProperty('unitPriceDecimal');
    expect(response.items[0]).not.toHaveProperty('totalPrice');
    expect(response.items[0]).not.toHaveProperty('totalPriceDecimal');
    expect(response.items[0]).toMatchObject({
      id: 'line-1',
      partId: 'part-1',
      part: { id: 'part-1', name: 'Hydraulic assembly', partNumber: 'HYD-01' },
      quantityDecimal: '2.500',
      receivedQuantityDecimal: '0',
      inventoryItem: { id: 'inventory-1', name: 'Mapped filter', unit: 'piece', version: 3 },
    });
    expect(response).toMatchObject({
      rejectionReason: 'Budget was not approved',
      _count: { items: 1 },
      approvedBy: { id: 'manager-1', name: 'Procurement Manager' },
    });
    expect(response._count).not.toHaveProperty('procurementCommands');
    expect(response.approvedBy).not.toHaveProperty('email');
    expect(response.items[0].inventoryItem).not.toHaveProperty('supplierNameSnapshot');
    expect(purchaseOrder.vendorName).toBe('Secret Vendor');
    expect(purchaseOrder.items[0].unitPriceDecimal.toString()).toBe('493.8240');
  });

  it.each([UserRole.MANAGER, UserRole.ADMIN, UserRole.SUPER_ADMIN])('retains commercial fields for %s', (role) => {
    const response = serializePurchaseOrderForActor({ role }, purchaseOrder);

    expect(response).toMatchObject({
      rejectionReason: 'Budget was not approved',
      vendorName: 'Secret Vendor',
      vendorEmail: 'purchasing@secret.example',
      vendorPhone: '+90 555 555 55 55',
      totalAmount: 1234.56,
    });
    expect(response.items[0]).toMatchObject({
      unitPrice: 493.824,
      unitPriceDecimal: '493.8240',
      totalPrice: 1234.56,
      totalPriceDecimal: '1234.5600',
    });
  });

  it('removes monetary aggregates from statistics for low roles', () => {
    const response = serializePurchaseOrderStatsForActor({ role: UserRole.VIEWER }, {
      totalOrders: 2,
      totalAmount: 999,
      byStatus: { DRAFT: { count: 2, totalAmount: 999 } },
    });

    expect(response).toEqual({ totalOrders: 2, byStatus: { DRAFT: { count: 2 } } });
  });

  it('does not admit unreviewed fields on a receipt command response', async () => {
    const { serializePurchaseOrderReceiptForActor } = await import('./procurementResponsePolicy');
    const response = serializePurchaseOrderReceiptForActor({ role: UserRole.TECHNICIAN }, {
      receiptId: 'receipt-1',
      purchaseOrderId: 'po-1',
      status: 'PARTIALLY_RECEIVED',
      vendorName: 'Hidden vendor',
      totalAmount: 999,
      lines: [{ purchaseOrderItemId: 'line-1', quantity: { toString: () => '1.250' }, inventoryItemId: 'item-1', stockMovementId: 'movement-1', unitPrice: 50 }],
    });

    expect(response).toEqual({
      receiptId: 'receipt-1',
      purchaseOrderId: 'po-1',
      status: 'PARTIALLY_RECEIVED',
      lines: [{ purchaseOrderItemId: 'line-1', quantity: '1.250', inventoryItemId: 'item-1', stockMovementId: 'movement-1' }],
    });
  });
});
