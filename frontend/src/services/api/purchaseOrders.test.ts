import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApi } = vi.hoisted(() => ({
    mockApi: {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        delete: vi.fn(),
    },
}));

vi.mock('../client', () => ({ default: mockApi }));

import { purchaseOrdersAPI } from './purchaseOrders';
import { parseStockDecimalString, parseQuantityDecimalString } from '../../lib/decimalString';

describe('purchase-order commercial decimal wire', () => {
    beforeEach(() => {
        Object.values(mockApi).forEach((request) => {
            request.mockReset();
            request.mockResolvedValue({ data: { success: true, data: {} } });
        });
    });

    it('sends fractional create quantities as canonical strings', async () => {
        await purchaseOrdersAPI.create({
            facilityId: 'facility-1',
            vendorName: 'Supplier',
            items: [{ description: 'Fluid', quantity: '2.5', unitPrice: '1.25' }],
        });

        expect(mockApi.post).toHaveBeenCalledWith('/purchase-orders', expect.objectContaining({
            items: [{ description: 'Fluid', quantity: '2.5', unitPrice: '1.25' }],
        }), expect.objectContaining({ headers: { 'Idempotency-Key': expect.stringMatching(/^purchase-order-create:/) } }));
    });

    it('normalizes legacy numeric update inputs without losing their decimal text', async () => {
        await purchaseOrdersAPI.update('po-1', {
            items: [{ description: 'Sealant', quantity: 0.125, unitPrice: 4.2 }],
        });

        expect(mockApi.put).toHaveBeenCalledWith('/purchase-orders/po-1', expect.objectContaining({
            items: [{ description: 'Sealant', quantity: '0.125', unitPrice: '4.2' }],
        }), expect.objectContaining({ headers: { 'Idempotency-Key': expect.stringMatching(/^purchase-order-update:/) } }));
    });

    it('sends the draft edit expected version separately from the changes', async () => {
        await purchaseOrdersAPI.update('po-1', { notes: 'CAS edit' }, { expectedVersion: 7, idempotencyKey: 'po-update-key' });

        expect(mockApi.put).toHaveBeenCalledWith('/purchase-orders/po-1', {
            notes: 'CAS edit',
            expectedVersion: 7,
        }, { headers: { 'Idempotency-Key': 'po-update-key' } });
    });

    it('sends reopen as a versioned durable lifecycle command', async () => {
        await purchaseOrdersAPI.reopen('po-1', { expectedVersion: 9, idempotencyKey: 'po-reopen-key' });

        expect(mockApi.post).toHaveBeenCalledWith('/purchase-orders/po-1/reopen', {
            expectedVersion: 9,
        }, { headers: { 'Idempotency-Key': 'po-reopen-key' } });
    });

    it('sends receipt optimistic-lock expectations in the command body', async () => {
        await purchaseOrdersAPI.receiveDurable('po-1', [{
            purchaseOrderItemId: 'po-item-1',
            quantity: parseQuantityDecimalString('1.25'),
            expectedReceivedQuantity: parseStockDecimalString('0.5'),
            inventoryItemId: 'inventory-1',
            expectedInventoryVersion: 3,
        }], { expectedVersion: 4, idempotencyKey: 'receipt-key' });

        expect(mockApi.post).toHaveBeenCalledWith('/purchase-orders/po-1/receive', {
            expectedPurchaseOrderVersion: 4,
            items: [{
                purchaseOrderItemId: 'po-item-1',
                quantity: '1.25',
                expectedReceivedQuantity: '0.5',
                inventoryItemId: 'inventory-1',
                expectedInventoryVersion: 3,
            }],
        }, { headers: { 'Idempotency-Key': 'receipt-key' } });
    });
});
