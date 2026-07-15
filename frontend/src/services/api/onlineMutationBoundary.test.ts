import { beforeEach, describe, expect, it } from 'vitest';
import { certificatesAPI } from './certificates';
import { inventoryAPI } from './inventory';
import { maintenanceAPI } from './maintenance';
import { materialRequestsAPI } from './materialRequests';
import { purchaseOrdersAPI } from './purchaseOrders';
import { ClassSociety, SurveyType, surveysAPI } from './surveys';
import { workOrdersAPI } from './workOrders';
import { workOrderMaterialsAPI } from './workOrderMaterials';
import { parseQuantityDecimalString } from '../../lib/decimalString';

beforeEach(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
});

describe('shared online-only mutation boundary', () => {
    it('blocks every listed product mutation before a network adapter can run', async () => {
        const calls: Array<Promise<unknown>> = [
            workOrdersAPI.create({ title: 'WO', facilityId: 'facility-1' }),
            certificatesAPI.create({ name: 'Certificate', facilityId: 'facility-1' }),
            surveysAPI.create({ surveyType: SurveyType.ANNUAL, classSociety: ClassSociety.DNV, dueDate: '2026-08-01', facilityId: 'facility-1' }),
            purchaseOrdersAPI.create({ facilityId: 'facility-1', vendorName: 'Vendor', items: [] }),
            purchaseOrdersAPI.receive('po-1', []),
            materialRequestsAPI.create({ facilityId: 'facility-1', reason: 'Need stock', items: [] }),
            materialRequestsAPI.submit('request-1', 1),
            materialRequestsAPI.approve('request-1', 1),
            materialRequestsAPI.reject('request-1', 1, 'Reason'),
            materialRequestsAPI.convertToPurchaseOrder('request-1', { expectedVersion: 1, vendorName: 'Vendor' }),
            workOrderMaterialsAPI.consume('wo-1', {
                items: [{ inventoryItemId: 'item-1', quantity: parseQuantityDecimalString('1'), expectedVersion: 1 }],
                idempotencyKey: 'consume-1',
            }),
            workOrderMaterialsAPI.return('wo-1', {
                inventoryItemId: 'item-1', quantity: parseQuantityDecimalString('1'), lineExpectedVersion: 1,
                inventoryExpectedVersion: 1, idempotencyKey: 'return-1', reason: 'Unused',
            }),
            maintenanceAPI.create({ partId: 'part-1', performedDate: '2026-07-15', workDescription: 'Repair' }),
            maintenanceAPI.update('maintenance-1', { notes: 'Updated' }),
            maintenanceAPI.review('maintenance-1', 'APPROVED'),
            maintenanceAPI.delete('maintenance-1'),
            inventoryAPI.create({ name: 'Spark plug', facilityId: 'facility-1' }),
            inventoryAPI.update('item-1', { name: 'Spark plug', expectedVersion: 1 }),
            inventoryAPI.delete('item-1', 1),
            inventoryAPI.adjust('item-1', {
                type: 'RESTOCK', quantity: parseQuantityDecimalString('1'), expectedVersion: 1, idempotencyKey: 'adjust-1',
            }),
            inventoryAPI.assignFacility('item-1', {
                facilityId: 'facility-1', expectedVersion: 1, idempotencyKey: 'assign-1', reason: 'Scope',
            }),
        ];

        for (const call of calls) {
            await expect(call).rejects.toMatchObject({ code: 'ONLINE_REQUIRED' });
        }
    });

    it('checks the current network state rather than a stale form state', async () => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
        await expect(workOrdersAPI.create({ title: 'WO', facilityId: 'facility-1' }))
            .rejects.toMatchObject({ code: 'ONLINE_REQUIRED' });
    });
});
