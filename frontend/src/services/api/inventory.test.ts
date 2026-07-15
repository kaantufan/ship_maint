import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApi } = vi.hoisted(() => ({
    mockApi: {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        delete: vi.fn(),
    },
}));

vi.mock('../client', () => ({
    default: mockApi,
}));

import { inventoryAPI } from './inventory';
import { parseQuantityDecimalString, parseStockDecimalString } from '../../lib/decimalString';

describe('inventory API contract', () => {
    beforeEach(() => {
        Object.values(mockApi).forEach((request) => request.mockReset());
        Object.values(mockApi).forEach((request) => request.mockResolvedValue({
            data: { success: true, data: {} },
        }));
    });

    it('passes the exact facility selector to inventory list requests', async () => {
        await inventoryAPI.getAll({ facilityId: 'facility-1', limit: 500 });

        expect(mockApi.get).toHaveBeenCalledWith('/inventory', {
            params: { facilityId: 'facility-1', limit: 500 },
        });
    });

    it('sends only catalog fields on create and update', async () => {
        await inventoryAPI.create({
            name: 'Spark plug',
            partNumber: null,
            description: null,
            unit: 'pcs',
            minimumStock: parseStockDecimalString('4'),
            location: null,
            supplierId: null,
            facilityId: 'facility-1',
        });
        await inventoryAPI.update('item-1', {
            description: null,
            location: null,
            supplierId: null,
            expectedVersion: 7,
        });

        expect(mockApi.post).toHaveBeenNthCalledWith(1, '/inventory', {
            name: 'Spark plug',
            partNumber: null,
            description: null,
            unit: 'pcs',
            minimumStock: parseStockDecimalString('4'),
            location: null,
            supplierId: null,
            facilityId: 'facility-1',
        });
        expect(mockApi.put).toHaveBeenCalledWith('/inventory/item-1', {
            description: null,
            location: null,
            supplierId: null,
            expectedVersion: 7,
        });

        if (false) {
            // @ts-expect-error Opening stock must be a RESTOCK command.
            inventoryAPI.create({ name: 'Unsafe', facilityId: 'facility-1', currentStock: 5 });
            // @ts-expect-error Facility ownership is immutable through catalog update.
            inventoryAPI.update('item-1', { facilityId: 'facility-2', expectedVersion: 7 });
            // @ts-expect-error At least one mutable catalog field is required.
            inventoryAPI.update('item-1', { expectedVersion: 7 });
        }
    });

    it('always sends expectedVersion in the delete body', async () => {
        await inventoryAPI.delete('item-1', 9);

        expect(mockApi.delete).toHaveBeenCalledWith('/inventory/item-1', {
            data: { expectedVersion: 9 },
        });

        if (false) {
            // @ts-expect-error Deleting without the observed version is forbidden.
            inventoryAPI.delete('item-1');
        }
    });

    it('preserves each discriminated adjustment payload without legacy mapping', async () => {
        const restock = {
            type: 'RESTOCK' as const,
            quantity: parseQuantityDecimalString('3'),
            expectedVersion: 1,
            idempotencyKey: '00000000-0000-4000-8000-000000000001',
        };
        const remove = {
            type: 'REMOVE' as const,
            quantity: parseQuantityDecimalString('2'),
            reason: 'Used in maintenance',
            expectedVersion: 2,
            idempotencyKey: '00000000-0000-4000-8000-000000000002',
        };
        const correction = {
            type: 'COUNT_CORRECTION' as const,
            newQuantity: parseStockDecimalString('8'),
            reason: 'Physical count',
            expectedVersion: 3,
            idempotencyKey: '00000000-0000-4000-8000-000000000003',
        };

        await inventoryAPI.adjust('item-1', restock);
        await inventoryAPI.adjust('item-1', remove);
        await inventoryAPI.adjust('item-1', correction);

        expect(mockApi.post).toHaveBeenNthCalledWith(1, '/inventory/item-1/movements', restock);
        expect(mockApi.post).toHaveBeenNthCalledWith(2, '/inventory/item-1/movements', remove);
        expect(mockApi.post).toHaveBeenNthCalledWith(3, '/inventory/item-1/movements', correction);
    });

    it('preserves the exact legacy facility assignment payload', async () => {
        const assignment = {
            facilityId: 'facility-1',
            expectedVersion: 4,
            idempotencyKey: '00000000-0000-4000-8000-000000000004',
            reason: 'Verified warehouse ownership',
        };

        await inventoryAPI.assignFacility('item-1', assignment);

        expect(mockApi.post).toHaveBeenCalledWith(
            '/inventory/item-1/assign-facility',
            assignment,
        );
    });
});
