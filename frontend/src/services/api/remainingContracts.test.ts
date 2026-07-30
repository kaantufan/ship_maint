import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
}));

vi.mock('../client', () => ({ default: api }));

import { authAPI } from './auth';
import { inventoryAPI, suppliersAPI } from './inventory';
import { purchaseOrdersAPI } from './purchaseOrders';
import { slaAPI } from './sla';
import { parseQuantityDecimalString, parseStockDecimalString } from '../../lib/decimalString';

const payload = { success: true, data: { marker: 'payload' } };

describe('remaining API wrapper contracts', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
            api[method].mockResolvedValue({ data: payload });
        }
    });

    it('maps every auth lifecycle endpoint and preserves optional security context', async () => {
        await authAPI.login('captain@neryth.test', 'secret', 'turnstile');
        expect(api.post).toHaveBeenLastCalledWith('/auth/login', {
            identifier: 'captain@neryth.test',
            password: 'secret',
            turnstileToken: 'turnstile',
        });
        await authAPI.login('captain@neryth.test', 'secret');
        expect(api.post).toHaveBeenLastCalledWith('/auth/login', {
            identifier: 'captain@neryth.test',
            password: 'secret',
        });
        await authAPI.refresh('refresh-token');
        expect(api.post).toHaveBeenLastCalledWith('/auth/refresh', { refreshToken: 'refresh-token' });

        const controller = new AbortController();
        await expect(authAPI.logout({ signal: controller.signal })).resolves.toBeUndefined();
        expect(api.post).toHaveBeenLastCalledWith('/auth/logout', undefined, {
            signal: controller.signal,
            skipAuthRefresh: true,
        });
        api.post.mockRejectedValueOnce(new Error('already logged out'));
        await expect(authAPI.logout()).resolves.toBeUndefined();

        await authAPI.logoutAll();
        expect(api.post).toHaveBeenLastCalledWith('/auth/logout-all');
        await authAPI.me({ signal: controller.signal });
        expect(api.get).toHaveBeenLastCalledWith('/auth/me', { signal: controller.signal });
        await authAPI.getMyMaintenance({ page: 2, overdue: false });
        expect(api.get).toHaveBeenLastCalledWith('/auth/my-maintenance', {
            params: { page: '2', overdue: 'false' },
        });
        await authAPI.getMyMaintenance();
        expect(api.get).toHaveBeenLastCalledWith('/auth/my-maintenance', { params: undefined });
        await authAPI.changePassword('old', 'new');
        expect(api.post).toHaveBeenLastCalledWith('/auth/change-password', {
            currentPassword: 'old',
            newPassword: 'new',
        });
        await authAPI.branding();
        expect(api.get).toHaveBeenLastCalledWith('/auth/branding');
        await authAPI.updateTerminology({ facility: 'Vessel' });
        expect(api.put).toHaveBeenLastCalledWith('/auth/terminology', { facility: 'Vessel' });
        await authAPI.verifyEmail('verify-token');
        expect(api.post).toHaveBeenLastCalledWith('/auth/verify-email', { token: 'verify-token' });
        await authAPI.setPassword('setup-token', 'new-secret');
        expect(api.post).toHaveBeenLastCalledWith('/auth/set-password', {
            setupToken: 'setup-token',
            password: 'new-secret',
        });
        await authAPI.forgotPassword('captain@neryth.test');
        expect(api.post).toHaveBeenLastCalledWith('/auth/forgot-password', {
            email: 'captain@neryth.test',
        });
        await authAPI.resetPassword('reset-token', 'replacement');
        expect(api.post).toHaveBeenLastCalledWith('/auth/reset-password', {
            token: 'reset-token',
            newPassword: 'replacement',
        });
    });

    it('maps complete inventory and supplier read/write surfaces', async () => {
        await inventoryAPI.getCapabilities();
        expect(api.get).toHaveBeenLastCalledWith('/inventory/capabilities');
        await inventoryAPI.getAll({ facilityId: 'facility-1' });
        expect(api.get).toHaveBeenLastCalledWith('/inventory', {
            params: { facilityId: 'facility-1' },
        });
        await inventoryAPI.getLegacyUnassigned();
        expect(api.get).toHaveBeenLastCalledWith('/inventory/legacy-unassigned');
        await inventoryAPI.getById('item-1');
        expect(api.get).toHaveBeenLastCalledWith('/inventory/item-1');
        const create = {
            name: 'Filter',
            unit: 'pcs',
            minimumStock: parseStockDecimalString('2'),
            facilityId: 'facility-1',
        };
        await inventoryAPI.create(create);
        expect(api.post).toHaveBeenLastCalledWith('/inventory', create);
        const update = { name: 'Fine filter', expectedVersion: 2 };
        await inventoryAPI.update('item-1', update);
        expect(api.put).toHaveBeenLastCalledWith('/inventory/item-1', update);
        await inventoryAPI.delete('item-1', 2);
        expect(api.delete).toHaveBeenLastCalledWith('/inventory/item-1', {
            data: { expectedVersion: 2 },
        });
        const adjustment = {
            type: 'RESTOCK' as const,
            quantity: parseQuantityDecimalString('3'),
            expectedVersion: 2,
            idempotencyKey: 'adjust-1',
        };
        await inventoryAPI.adjust('item-1', adjustment);
        expect(api.post).toHaveBeenLastCalledWith('/inventory/item-1/movements', adjustment);
        const assignment = {
            facilityId: 'facility-1',
            expectedVersion: 3,
            idempotencyKey: 'assign-1',
            reason: 'Verified',
        };
        await inventoryAPI.assignFacility('item-1', assignment);
        expect(api.post).toHaveBeenLastCalledWith('/inventory/item-1/assign-facility', assignment);
        await inventoryAPI.getMovements('item-1');
        expect(api.get).toHaveBeenLastCalledWith('/inventory/item-1/movements');
        await inventoryAPI.getLowStock('facility-1');
        expect(api.get).toHaveBeenLastCalledWith('/inventory', {
            params: { lowStock: 'true', facilityId: 'facility-1' },
        });
        await inventoryAPI.getLowStock();
        expect(api.get).toHaveBeenLastCalledWith('/inventory', {
            params: { lowStock: 'true', facilityId: undefined },
        });

        await suppliersAPI.getAll();
        expect(api.get).toHaveBeenLastCalledWith('/suppliers');
        await suppliersAPI.getById('supplier-1');
        expect(api.get).toHaveBeenLastCalledWith('/suppliers/supplier-1');
        await suppliersAPI.create({ name: 'Supplier' });
        expect(api.post).toHaveBeenLastCalledWith('/suppliers', { name: 'Supplier' });
        await suppliersAPI.update('supplier-1', { name: 'Updated' });
        expect(api.put).toHaveBeenLastCalledWith('/suppliers/supplier-1', { name: 'Updated' });
        await suppliersAPI.delete('supplier-1');
        expect(api.delete).toHaveBeenLastCalledWith('/suppliers/supplier-1');
    });

    it('maps purchase-order CRUD, durable transitions, receipts, PDF, and stats', async () => {
        await purchaseOrdersAPI.getAll({ facilityId: 'facility-1', status: 'DRAFT' });
        expect(api.get).toHaveBeenLastCalledWith('/purchase-orders', {
            params: { facilityId: 'facility-1', status: 'DRAFT' },
        });
        await purchaseOrdersAPI.getById('po-1');
        expect(api.get).toHaveBeenLastCalledWith('/purchase-orders/po-1');
        const create = {
            facilityId: 'facility-1',
            vendorName: 'Vendor',
            items: [{ description: 'Seal', quantity: 2, unitPrice: 1.25 }],
        };
        await purchaseOrdersAPI.create(create, { idempotencyKey: 'create-key' });
        expect(api.post).toHaveBeenLastCalledWith('/purchase-orders', {
            ...create,
            items: [{ description: 'Seal', quantity: '2', unitPrice: '1.25' }],
        }, { headers: { 'Idempotency-Key': 'create-key' } });

        await purchaseOrdersAPI.update('po-1', {
            expectedVersion: 3,
            notes: 'Updated',
        }, { idempotencyKey: 'update-key' });
        expect(api.put).toHaveBeenLastCalledWith('/purchase-orders/po-1', {
            notes: 'Updated',
            expectedVersion: 3,
        }, { headers: { 'Idempotency-Key': 'update-key' } });
        await purchaseOrdersAPI.delete('po-1');
        expect(api.delete).toHaveBeenLastCalledWith('/purchase-orders/po-1');

        const transitions = [
            ['submit', '/purchase-orders/po-1/submit', { expectedVersion: 3 }, 'submit-key'],
            ['approve', '/purchase-orders/po-1/approve', { expectedVersion: 4 }, 'approve-key'],
            ['reopen', '/purchase-orders/po-1/reopen', { expectedVersion: 5 }, 'reopen-key'],
            ['order', '/purchase-orders/po-1/order', { expectedVersion: 6 }, 'order-key'],
            ['cancel', '/purchase-orders/po-1/cancel', { expectedVersion: 7 }, 'cancel-key'],
        ] as const;
        for (const [method, path, body, key] of transitions) {
            await purchaseOrdersAPI[method]('po-1', {
                expectedVersion: body.expectedVersion,
                idempotencyKey: key,
            });
            expect(api.post).toHaveBeenLastCalledWith(path, body, {
                headers: { 'Idempotency-Key': key },
            });
        }
        await purchaseOrdersAPI.reject('po-1', 'Insufficient detail', {
            expectedVersion: 8,
            idempotencyKey: 'reject-key',
        });
        expect(api.post).toHaveBeenLastCalledWith('/purchase-orders/po-1/reject', {
            expectedVersion: 8,
            reason: 'Insufficient detail',
        }, { headers: { 'Idempotency-Key': 'reject-key' } });

        const mapping = {
            inventoryItemId: 'item-1',
            expectedItemVersion: 2,
            idempotencyKey: 'mapping-key',
        };
        await purchaseOrdersAPI.mapInventoryItem('po-1', 'line-1', mapping);
        expect(api.post).toHaveBeenLastCalledWith(
            '/purchase-orders/po-1/items/line-1/inventory-mapping',
            mapping,
        );
        const receipts = [{
            purchaseOrderItemId: 'line-1',
            quantity: parseQuantityDecimalString('2'),
            inventoryItemId: 'item-1',
        }];
        await purchaseOrdersAPI.receiveDurable('po-1', receipts, {
            idempotencyKey: 'receipt-key',
        });
        expect(api.post).toHaveBeenLastCalledWith(
            '/purchase-orders/po-1/receive',
            { items: receipts },
            { headers: { 'Idempotency-Key': 'receipt-key' } },
        );
        await purchaseOrdersAPI.receive('po-1', receipts, {
            idempotencyKey: 'alias-key',
        });
        expect(api.post).toHaveBeenLastCalledWith(
            '/purchase-orders/po-1/receive',
            { items: receipts },
            { headers: { 'Idempotency-Key': 'alias-key' } },
        );

        api.get.mockResolvedValueOnce({ data: new Uint8Array([1, 2, 3]) });
        const pdf = await purchaseOrdersAPI.getPdf('po-1');
        expect(api.get).toHaveBeenLastCalledWith('/purchase-orders/po-1/pdf', {
            responseType: 'blob',
        });
        expect(pdf).toBeInstanceOf(Blob);
        expect(pdf.type).toBe('application/pdf');
        await purchaseOrdersAPI.getStats('facility-1');
        expect(api.get).toHaveBeenLastCalledWith('/purchase-orders/stats', {
            params: { facilityId: 'facility-1' },
        });
        await purchaseOrdersAPI.getStats();
        expect(api.get).toHaveBeenLastCalledWith('/purchase-orders/stats', {
            params: undefined,
        });
    });

    it('unwraps nested and legacy SLA envelopes across all operations', async () => {
        const config = {
            id: 'sla-1',
            name: 'Critical',
            responseTimeMin: 30,
            resolutionTimeMin: 120,
            escalation1Pct: 75,
            escalation2Pct: 100,
            escalation3Pct: 150,
            isActive: true,
            facilityId: 'facility-1',
            companyId: 'company-1',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
        };
        api.get
            .mockResolvedValueOnce({ data: { data: [config] } })
            .mockResolvedValueOnce({ data: config })
            .mockResolvedValueOnce({ data: { data: { id: 'tracking-1' } } })
            .mockResolvedValueOnce({ data: [{ id: 'breach-1' }] });
        await expect(slaAPI.list('facility-1')).resolves.toEqual([config]);
        expect(api.get).toHaveBeenNthCalledWith(1, '/sla', {
            params: { facilityId: 'facility-1' },
        });
        await expect(slaAPI.get('sla-1')).resolves.toEqual(config);
        expect(api.get).toHaveBeenNthCalledWith(2, '/sla/sla-1');

        api.post.mockResolvedValueOnce({ data: { data: config } });
        await expect(slaAPI.create(config)).resolves.toEqual(config);
        expect(api.post).toHaveBeenLastCalledWith('/sla', config);
        api.put.mockResolvedValueOnce({ data: config });
        await expect(slaAPI.update('sla-1', { isActive: false })).resolves.toEqual(config);
        expect(api.put).toHaveBeenLastCalledWith('/sla/sla-1', { isActive: false });
        api.post.mockResolvedValueOnce({ data: { data: { id: 'tracking-1' } } });
        await expect(slaAPI.attach('work-1', 'sla-1')).resolves.toEqual({ id: 'tracking-1' });
        expect(api.post).toHaveBeenLastCalledWith('/sla/attach', {
            workOrderId: 'work-1',
            slaConfigId: 'sla-1',
        });
        await expect(slaAPI.getWorkOrderSLA('work-1')).resolves.toEqual({ id: 'tracking-1' });
        await expect(slaAPI.breaches('facility-1')).resolves.toEqual([{ id: 'breach-1' }]);
    });
});
