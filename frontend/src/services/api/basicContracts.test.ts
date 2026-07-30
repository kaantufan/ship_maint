import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
    defaults: { baseURL: '/api' as string | undefined },
}));

vi.mock('../client', () => ({ default: api }));

import { aiAPI } from './ai';
import { brandingAPI } from './branding';
import { certificatesAPI } from './certificates';
import { checklistsAPI } from './checklists';
import { complianceAPI } from './compliance';
import { dashboardAPI, fleetAPI } from './dashboard';
import { demoAPI } from './demo';
import { devicesAPI } from './devices';
import { facilitiesAPI, facilityTypesAPI } from './facilities';
import { feedbackAPI } from './feedback';
import { apiKeysAPI, webhooksAPI } from './integrations';
import { maintenanceAPI, maintenanceTypesAPI } from './maintenance';
import { measurementsAPI } from './measurements';
import { notificationsAPI } from './notifications';
import { bomAPI, partsAPI, runningHoursAPI } from './parts';
import { personnelAPI, ranksAPI } from './personnel';
import { qrAPI } from './qr';
import { registrationAPI } from './registration';
import { searchAPI } from './search';
import { supportAPI } from './support';
import { systemsAPI } from './systems';
import { ClassSociety, SurveyStatus, SurveyType, surveysAPI } from './surveys';
import { workOrderCommentsAPI } from './workOrderComments';
import { workOrderMaterialsAPI } from './workOrderMaterials';
import { workOrdersAPI } from './workOrders';
import { parseQuantityDecimalString } from '../../lib/decimalString';

const envelope = { success: true, data: { marker: 'payload' } };

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

async function contract(
    method: Method,
    expectedArgs: unknown[],
    invoke: () => Promise<unknown>,
) {
    const result = await invoke();
    expect(api[method]).toHaveBeenLastCalledWith(...expectedArgs);
    return result;
}

describe('basic API wrapper contracts', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
            api[method].mockResolvedValue({ data: envelope });
        }
        api.defaults.baseURL = '/api';
    });

    it('maps AI conversation operations to their server routes', async () => {
        const chat = {
            message: 'Show overdue work',
            chatbotType: 'MAINTENANCE' as const,
            facilityId: 'facility-1',
            conversationId: 'conversation-1',
        };
        await contract('post', ['/ai/chat', chat], () => aiAPI.chat(chat));
        await contract('get', ['/ai/conversations'], () => aiAPI.getConversations());
        await contract('get', ['/ai/conversations/conversation-1'], () => aiAPI.getConversation('conversation-1'));
        await contract('delete', ['/ai/conversations/conversation-1'], () => aiAPI.deleteConversation('conversation-1'));
        await contract('get', ['/ai/status'], () => aiAPI.getStatus());
    });

    it('handles branding envelopes, updates, uploads, deletion, and reset', async () => {
        await expect(contract(
            'get',
            ['/branding/public', { params: { subdomain: 'demo' } }],
            () => brandingAPI.getPublic('demo'),
        )).resolves.toEqual({ marker: 'payload' });
        await expect(contract('get', ['/branding'], () => brandingAPI.get())).resolves.toEqual({ marker: 'payload' });
        const update = { primaryColor: '#123456', supportEmail: 'help@neryth.test' };
        await expect(contract('put', ['/branding', update], () => brandingAPI.update(update))).resolves.toEqual({ marker: 'payload' });

        const file = new File(['asset'], 'asset.png', { type: 'image/png' });
        for (const [path, upload] of [
            ['/branding/logo', () => brandingAPI.uploadLogo(file)],
            ['/branding/favicon', () => brandingAPI.uploadFavicon(file)],
            ['/branding/login-bg', () => brandingAPI.uploadLoginBg(file)],
        ] as const) {
            await upload();
            const [calledPath, formData, config] = api.post.mock.calls[api.post.mock.calls.length - 1] ?? [];
            expect(calledPath).toBe(path);
            expect(formData).toBeInstanceOf(FormData);
            expect((formData as FormData).get('file')).toBe(file);
            expect(config).toEqual({ headers: { 'Content-Type': 'multipart/form-data' } });
        }
        await contract('delete', ['/branding/logo'], () => brandingAPI.deleteLogo());
        await expect(contract('put', ['/branding/reset'], () => brandingAPI.reset())).resolves.toEqual({ marker: 'payload' });
    });

    it('normalizes certificate query parameters and preserves certificate commands', async () => {
        await contract(
            'get',
            ['/certificates', { params: { page: '2', active: 'false' } }],
            () => certificatesAPI.getAll({ page: 2, active: false, empty: '', missing: undefined }),
        );
        await contract('get', ['/certificates', { params: undefined }], () => certificatesAPI.getAll());
        await contract('get', ['/certificates/certificate-1'], () => certificatesAPI.getById('certificate-1'));
        await contract('post', ['/certificates', { name: 'Safety certificate' }], () => certificatesAPI.create({ name: 'Safety certificate' }));
        await contract('put', ['/certificates/certificate-1', { name: 'Updated' }], () => certificatesAPI.update('certificate-1', { name: 'Updated' }));
        await contract('delete', ['/certificates/certificate-1'], () => certificatesAPI.delete('certificate-1'));
        await contract('get', ['/certificates/stats/summary', { params: { facilityId: 'facility-1' } }], () => certificatesAPI.getStats('facility-1'));
        await contract('get', ['/certificates/stats/summary', { params: undefined }], () => certificatesAPI.getStats());
        await contract('post', ['/certificates/check-expiry'], () => certificatesAPI.checkExpiry());
    });

    it('unwraps checklist envelopes and maps template lifecycle endpoints', async () => {
        const field = { id: 'field-1', label: 'Pressure', type: 'NUMBER' as const, required: true };
        const input = { name: 'Daily checks', fields: [field], facilityId: 'facility-1' };
        await expect(contract('get', ['/checklists', { params: { facilityId: 'facility-1' } }], () => checklistsAPI.list('facility-1'))).resolves.toEqual({ marker: 'payload' });
        await contract('get', ['/checklists', { params: {} }], () => checklistsAPI.list());
        await contract('get', ['/checklists/template-1'], () => checklistsAPI.get('template-1'));
        await contract('post', ['/checklists', input], () => checklistsAPI.create(input));
        await contract('put', ['/checklists/template-1', { isActive: false }], () => checklistsAPI.update('template-1', { isActive: false }));
        await contract('post', ['/checklists/template-1/clone', { name: 'Copy' }], () => checklistsAPI.clone('template-1', 'Copy'));
        await contract(
            'post',
            ['/checklists/template-1/responses', { workOrderId: 'work-1', values: { 'field-1': 12 } }],
            () => checklistsAPI.submitResponse('template-1', 'work-1', { 'field-1': 12 }),
        );

        api.get.mockResolvedValueOnce({ data: ['raw-template'] });
        await expect(checklistsAPI.list()).resolves.toEqual(['raw-template']);
    });

    it('maps compliance framework, section, check, and facility queries', async () => {
        await contract('get', ['/compliance/frameworks', { params: { facilityId: 'facility-1' } }], () => complianceAPI.getFrameworks('facility-1'));
        await contract('get', ['/compliance/frameworks', { params: {} }], () => complianceAPI.getFrameworks());
        await contract('get', ['/compliance/frameworks/framework-1'], () => complianceAPI.getFramework('framework-1'));
        await contract('get', ['/compliance/frameworks/framework-1/sections', { params: { facilityId: 'facility-1' } }], () => complianceAPI.getFrameworkSections('framework-1', 'facility-1'));
        await contract('get', ['/compliance/frameworks/framework-1/sections', { params: {} }], () => complianceAPI.getFrameworkSections('framework-1'));
        await contract('get', ['/compliance/frameworks/framework-1/stats', { params: { facilityId: 'facility-1' } }], () => complianceAPI.getFrameworkStats('framework-1', 'facility-1'));
        await contract('get', ['/compliance/sections/section-1/checks', { params: { facilityId: 'facility-1' } }], () => complianceAPI.getSectionChecks('section-1', 'facility-1'));
        await contract('get', ['/compliance/checks/check-1'], () => complianceAPI.getCheck('check-1'));
        const update = { status: 'non_compliant' as const, notes: 'Repair needed' };
        await contract('put', ['/compliance/checks/check-1', update], () => complianceAPI.updateCheck('check-1', update));
        await contract('get', ['/compliance/facility/facility-1/overview'], () => complianceAPI.getFacilityOverview('facility-1'));
    });

    it('preserves dashboard optional parameters and fleet routes', async () => {
        await contract('get', ['/dashboard/stats', { params: { facilityId: 'facility-1' } }], () => dashboardAPI.getStats('facility-1'));
        await contract('get', ['/dashboard/stats', { params: undefined }], () => dashboardAPI.getStats());
        await contract('get', ['/dashboard/upcoming', { params: { days: 14, facilityId: 'facility-1' } }], () => dashboardAPI.getUpcoming(14, 'facility-1'));
        await contract('get', ['/dashboard/upcoming', { params: undefined }], () => dashboardAPI.getUpcoming());
        await contract('get', ['/dashboard/overdue', { params: { facilityId: 'facility-1' } }], () => dashboardAPI.getOverdue('facility-1'));
        await contract('get', ['/dashboard/activity', { params: { limit: 8, facilityId: 'facility-1' } }], () => dashboardAPI.getActivity(8, 'facility-1'));
        await contract('get', ['/dashboard/activity', { params: undefined }], () => dashboardAPI.getActivity());
        await contract('get', ['/dashboard/recent-actions', { params: undefined }], () => dashboardAPI.getRecentActions());
        await contract('get', ['/fleet/overview'], () => fleetAPI.getOverview());
        await contract('get', ['/fleet/health-scores'], () => fleetAPI.getHealthScores());
        await contract('get', ['/fleet/alerts', { params: { limit: 5 } }], () => fleetAPI.getAlerts(5));
        await contract('get', ['/fleet/alerts', { params: undefined }], () => fleetAPI.getAlerts());
        await contract('get', ['/fleet/comparison'], () => fleetAPI.getComparison());
    });

    it('maps demo and device lifecycle operations', async () => {
        await contract('post', ['/demo/seed', { sector: 'MARITIME' }], () => demoAPI.seedDemoData('MARITIME'));
        await contract('post', ['/demo/seed', {}], () => demoAPI.seedDemoData());
        await contract('delete', ['/demo/clear'], () => demoAPI.clearDemoData());
        await contract('post', ['/demo/onboarding-complete'], () => demoAPI.completeOnboarding());
        await contract('get', ['/devices'], () => devicesAPI.list());
        await contract('delete', ['/devices/device-1'], () => devicesAPI.requestRemoval('device-1'));
        await contract('post', ['/devices/confirm-delete', { token: 'confirmation' }], () => devicesAPI.confirmRemoval('confirmation'));
        await contract('post', ['/devices/device-1/force-remove'], () => devicesAPI.forceRemove('device-1'));
    });

    it('maps facilities, SLA module toggles, and facility type CRUD', async () => {
        await contract('get', ['/facilities'], () => facilitiesAPI.getAll());
        await contract('get', ['/facilities/facility-1'], () => facilitiesAPI.getById('facility-1'));
        await contract('get', ['/facilities/facility-1/features'], () => facilitiesAPI.getFeatures('facility-1'));
        await contract('get', ['/facilities/meta/sectors'], () => facilitiesAPI.getSectors());
        await contract('post', ['/facilities', { name: 'MV Test' }], () => facilitiesAPI.create({ name: 'MV Test' }));
        await contract('put', ['/facilities/facility-1', { name: 'MV Updated' }], () => facilitiesAPI.update('facility-1', { name: 'MV Updated' }));
        await contract('patch', ['/facilities/facility-1/modules/sla', { enabled: true }], () => facilitiesAPI.setSlaModule('facility-1', true));
        await contract('delete', ['/facilities/facility-1'], () => facilitiesAPI.delete('facility-1'));
        await contract('get', ['/facility-types'], () => facilityTypesAPI.getAll());
        await contract('post', ['/facility-types', { name: 'Vessel' }], () => facilityTypesAPI.create({ name: 'Vessel' }));
        await contract('put', ['/facility-types/type-1', { name: 'Ship' }], () => facilityTypesAPI.update('type-1', { name: 'Ship' }));
        await contract('delete', ['/facility-types/type-1'], () => facilityTypesAPI.delete('type-1'));
    });

    it('maps feedback and integration management contracts', async () => {
        const feedback = { type: 'BUG' as const, title: 'Broken', description: 'Details' };
        await contract('post', ['/feedback', feedback], () => feedbackAPI.create(feedback));
        await contract('get', ['/feedback', { params: { status: 'OPEN' } }], () => feedbackAPI.list({ status: 'OPEN' }));
        await contract('get', ['/feedback/stats'], () => feedbackAPI.stats());
        await contract('patch', ['/feedback/feedback-1', { adminNote: 'Reviewed' }], () => feedbackAPI.update('feedback-1', { adminNote: 'Reviewed' }));
        await contract('delete', ['/feedback/feedback-1'], () => feedbackAPI.delete('feedback-1'));

        await expect(contract('get', ['/api-keys'], () => apiKeysAPI.list())).resolves.toEqual({ marker: 'payload' });
        await contract('post', ['/api-keys', { name: 'Automation' }], () => apiKeysAPI.create({ name: 'Automation' }));
        await contract('put', ['/api-keys/key-1', { rateLimit: 100 }], () => apiKeysAPI.update('key-1', { rateLimit: 100 }));
        await contract('delete', ['/api-keys/key-1'], () => apiKeysAPI.revoke('key-1'));
        await contract('get', ['/api-keys/key-1/usage'], () => apiKeysAPI.getUsage('key-1'));
        await contract('get', ['/webhooks'], () => webhooksAPI.list());
        await contract('post', ['/webhooks', { url: 'https://example.test/hook', events: ['work.created'] }], () => webhooksAPI.create({ url: 'https://example.test/hook', events: ['work.created'] }));
        await contract('put', ['/webhooks/hook-1', { isActive: false }], () => webhooksAPI.update('hook-1', { isActive: false }));
        await contract('delete', ['/webhooks/hook-1'], () => webhooksAPI.delete('hook-1'));
        await contract('post', ['/webhooks/hook-1/test'], () => webhooksAPI.test('hook-1'));
    });

    it('maps maintenance records, photos, and maintenance type CRUD', async () => {
        await contract('get', ['/maintenance', { params: { page: '2', status: 'PENDING' } }], () => maintenanceAPI.getAll({ page: 2, status: 'PENDING' }));
        await contract('get', ['/maintenance', { params: undefined }], () => maintenanceAPI.getAll());
        await contract('get', ['/maintenance/record-1'], () => maintenanceAPI.getById('record-1'));
        await contract('post', ['/maintenance', { notes: 'Done' }], () => maintenanceAPI.create({ notes: 'Done' }));
        await contract('put', ['/maintenance/record-1', { notes: 'Updated' }], () => maintenanceAPI.update('record-1', { notes: 'Updated' }));
        await contract('delete', ['/maintenance/record-1'], () => maintenanceAPI.delete('record-1'));
        await contract('patch', ['/maintenance/record-1/review', { status: 'APPROVED', reviewComment: 'Good' }], () => maintenanceAPI.review('record-1', 'APPROVED', 'Good'));
        await contract('get', ['/maintenance/record-1/photos'], () => maintenanceAPI.getPhotos('record-1'));

        const files = [new File(['one'], 'one.jpg'), new File(['two'], 'two.jpg')];
        await maintenanceAPI.uploadPhotos('record-1', files);
        const [photoPath, photoData, photoConfig] = api.post.mock.calls[api.post.mock.calls.length - 1] ?? [];
        expect(photoPath).toBe('/maintenance/record-1/photos');
        expect((photoData as FormData).getAll('photos')).toEqual(files);
        expect(photoConfig).toEqual({ headers: { 'Content-Type': 'multipart/form-data' } });
        await contract('delete', ['/maintenance/record-1/photos/photo-1'], () => maintenanceAPI.deletePhoto('record-1', 'photo-1'));
        await contract('get', ['/maintenance-types'], () => maintenanceTypesAPI.getAll());
        await contract('post', ['/maintenance-types', { name: 'Corrective' }], () => maintenanceTypesAPI.create({ name: 'Corrective' }));
        await contract('put', ['/maintenance-types/type-1', { name: 'Preventive' }], () => maintenanceTypesAPI.update('type-1', { name: 'Preventive' }));
        await contract('delete', ['/maintenance-types/type-1'], () => maintenanceTypesAPI.delete('type-1'));
    });

    it('maps measurements and notification lifecycle operations', async () => {
        const measurement = { partId: 'part-1', sensorType: 'TEMPERATURE' as const, value: 80, unit: 'C' };
        await contract('post', ['/measurements', measurement], () => measurementsAPI.create(measurement));
        await contract('get', ['/measurements/part-1/history', { params: { limit: 20 } }], () => measurementsAPI.getHistory('part-1', { limit: 20 }));
        await contract('get', ['/notifications', { params: { page: 2 } }], () => notificationsAPI.getAll({ page: 2 }));
        await contract('patch', ['/notifications/notification-1/read'], () => notificationsAPI.markAsRead('notification-1'));
        await contract('patch', ['/notifications/read-all'], () => notificationsAPI.markAllRead());
        await contract('delete', ['/notifications/notification-1'], () => notificationsAPI.delete('notification-1'));
        await contract('get', ['/notifications/unread-count'], () => notificationsAPI.getUnreadCount());
    });

    it('maps parts, running hours, and bill-of-material operations', async () => {
        await contract('get', ['/parts', { params: { systemId: 'system-1' } }], () => partsAPI.getBySystem('system-1'));
        await contract('get', ['/parts', { params: { search: 'pump' } }], () => partsAPI.getAll({ search: 'pump' }));
        await contract('get', ['/parts/part-1'], () => partsAPI.getById('part-1'));
        await contract('post', ['/parts', { name: 'Pump' }], () => partsAPI.create({ name: 'Pump' }));
        await contract('put', ['/parts/part-1', { expectedVersion: 2, name: 'Pump' }], () => partsAPI.update('part-1', { expectedVersion: 2, name: 'Pump' }));
        await contract('delete', ['/parts/part-1'], () => partsAPI.delete('part-1'));
        await contract('post', ['/parts/part-1/running-hours', { reading: 120, notes: 'Manual reading' }], () => runningHoursAPI.update('part-1', 120, 'Manual reading'));
        await contract('get', ['/parts/part-1/running-hours', { params: { page: 2 } }], () => runningHoursAPI.getHistory('part-1', { page: 2 }));
        await contract('get', ['/parts/part-1/bom'], () => bomAPI.getByPart('part-1'));
        const bomQuantity = parseQuantityDecimalString('2.5');
        const updatedBomQuantity = parseQuantityDecimalString('3');
        await contract('post', ['/parts/part-1/bom', { inventoryItemId: 'item-1', quantity: bomQuantity }], () => bomAPI.create('part-1', { inventoryItemId: 'item-1', quantity: bomQuantity }));
        await contract('put', ['/parts/part-1/bom/bom-1', { quantity: updatedBomQuantity }], () => bomAPI.update('part-1', 'bom-1', { quantity: updatedBomQuantity }));
        await contract('delete', ['/parts/part-1/bom/bom-1'], () => bomAPI.delete('part-1', 'bom-1'));
    });

    it('maps personnel, rank, system, and registration operations', async () => {
        await contract('get', ['/personnel'], () => personnelAPI.getAll());
        await contract('get', ['/personnel/user-1'], () => personnelAPI.getById('user-1'));
        await contract('put', ['/personnel/user-1', { name: 'Engineer' }], () => personnelAPI.update('user-1', { name: 'Engineer' }));
        await contract('patch', ['/personnel/user-1/inline', { field: 'name', value: 'Chief' }], () => personnelAPI.inlineUpdate('user-1', 'name', 'Chief'));
        await contract('get', ['/ranks'], () => ranksAPI.getAll());
        await contract('post', ['/ranks', { name: 'Chief' }], () => ranksAPI.create({ name: 'Chief' }));
        await contract('put', ['/ranks/rank-1', { name: 'Second' }], () => ranksAPI.update('rank-1', { name: 'Second' }));
        await contract('delete', ['/ranks/rank-1'], () => ranksAPI.delete('rank-1'));
        await contract('get', ['/systems', { params: { facilityId: 'facility-1' } }], () => systemsAPI.getByFacility('facility-1'));
        await contract('get', ['/systems', { params: undefined }], () => systemsAPI.getAll());
        await contract('get', ['/systems/system-1'], () => systemsAPI.getById('system-1'));
        await contract('post', ['/systems', { name: 'Engine' }], () => systemsAPI.create({ name: 'Engine' }));
        await contract('put', ['/systems/system-1', { name: 'Main engine' }], () => systemsAPI.update('system-1', { name: 'Main engine' }));
        await contract('delete', ['/systems/system-1'], () => systemsAPI.delete('system-1'));
        await contract('get', ['/register/check-subdomain/demo'], () => registrationAPI.checkSubdomain('demo'));
        const registration = { companyName: 'Demo', subdomain: 'demo', email: 'owner@demo.test', password: 'secret', fullName: 'Owner' };
        await contract('post', ['/register', registration], () => registrationAPI.register(registration));
    });

    it('builds QR routes, binary batch requests, and labels contracts', async () => {
        await contract('get', ['/qr/part/part-1/info'], () => qrAPI.getQRInfo('part', 'part-1'));
        expect(qrAPI.getQRPngUrl('part', 'part-1', 320)).toBe('/api/qr/part/part-1?width=320');
        expect(qrAPI.getQRPngUrl('part', 'part-1')).toBe('/api/qr/part/part-1');
        expect(qrAPI.getQRSvgUrl('system', 'system-1')).toBe('/api/qr/system/system-1/svg');
        api.defaults.baseURL = undefined;
        expect(qrAPI.getQRSvgUrl('system', 'system-1')).toBe('/qr/system/system-1/svg');
        const items = [{ entityType: 'part', entityId: 'part-1' }];
        await contract('post', ['/qr/batch', { items }, { responseType: 'blob' }], () => qrAPI.batchGenerate(items));
        await contract('get', ['/qr/labels/facility-1'], () => qrAPI.getLabels('facility-1'));
    });

    it('passes global-search query and cancellation signal', async () => {
        const controller = new AbortController();
        await contract('get', ['/search', { params: { q: 'pump' }, signal: controller.signal }], () => searchAPI.global('pump', controller.signal));
    });

    it('maps survey filters, schedule views, lifecycle, and status transitions', async () => {
        await contract(
            'get',
            ['/surveys?facilityId=facility-1&status=OVERDUE&surveyType=ANNUAL'],
            () => surveysAPI.getAll({
                facilityId: 'facility-1',
                status: SurveyStatus.OVERDUE,
                surveyType: SurveyType.ANNUAL,
                search: '',
            }),
        );
        await contract('get', ['/surveys'], () => surveysAPI.getAll());
        await contract('get', ['/surveys/survey-1'], () => surveysAPI.getById('survey-1'));
        await contract('get', ['/surveys/stats?facilityId=facility-1'], () => surveysAPI.getStats('facility-1'));
        await contract('get', ['/surveys/stats'], () => surveysAPI.getStats());
        await contract('get', ['/surveys/upcoming?facilityId=facility-1&days=30'], () => surveysAPI.getUpcoming('facility-1', 30));
        await contract('get', ['/surveys/upcoming'], () => surveysAPI.getUpcoming());
        const survey = {
            surveyType: SurveyType.ANNUAL,
            classSociety: ClassSociety.DNV,
            dueDate: '2026-12-31',
            facilityId: 'facility-1',
        };
        await contract('post', ['/surveys', survey], () => surveysAPI.create(survey));
        await contract('put', ['/surveys/survey-1', { notes: 'Rescheduled' }], () => surveysAPI.update('survey-1', { notes: 'Rescheduled' }));
        await contract('patch', ['/surveys/survey-1/status', { status: SurveyStatus.COMPLETED }], () => surveysAPI.updateStatus('survey-1', SurveyStatus.COMPLETED));
        await contract('delete', ['/surveys/survey-1'], () => surveysAPI.delete('survey-1'));
    });

    it('unwraps support thread envelopes and maps messages', async () => {
        const thread = { id: 'thread-1' };
        api.get
            .mockResolvedValueOnce({ data: { data: [thread] } })
            .mockResolvedValueOnce({ data: { data: thread } });
        api.post
            .mockResolvedValueOnce({ data: { data: thread } })
            .mockResolvedValueOnce({ data: { data: { id: 'message-1' } } });

        await expect(supportAPI.list()).resolves.toEqual([thread]);
        expect(api.get).toHaveBeenNthCalledWith(1, '/support/threads');
        await expect(supportAPI.get('thread-1')).resolves.toEqual(thread);
        expect(api.get).toHaveBeenNthCalledWith(2, '/support/threads/thread-1');
        await expect(supportAPI.create({ subject: 'Help', body: 'Details' })).resolves.toEqual(thread);
        expect(api.post).toHaveBeenNthCalledWith(1, '/support/threads', { subject: 'Help', body: 'Details' });
        await expect(supportAPI.reply('thread-1', 'Reply')).resolves.toEqual({ id: 'message-1' });
        expect(api.post).toHaveBeenNthCalledWith(2, '/support/threads/thread-1/messages', { body: 'Reply' });
    });

    it('maps work-order lifecycle, recommendations, checklists, and repeat detection', async () => {
        await contract('get', ['/work-orders', { params: { page: '2', active: 'false' } }], () => workOrdersAPI.getAll({ page: 2, active: false, empty: '' }));
        await contract('get', ['/work-orders', { params: undefined }], () => workOrdersAPI.getAll());
        await contract('get', ['/work-orders/work-1'], () => workOrdersAPI.getById('work-1'));
        await contract('post', ['/work-orders', { title: 'Repair pump' }], () => workOrdersAPI.create({ title: 'Repair pump' }));
        await contract('put', ['/work-orders/work-1', { title: 'Updated' }], () => workOrdersAPI.update('work-1', { title: 'Updated' }));
        await contract('delete', ['/work-orders/work-1'], () => workOrdersAPI.delete('work-1'));
        await contract('patch', ['/work-orders/work-1/status', { status: 'IN_PROGRESS', version: 2 }], () => workOrdersAPI.changeStatus('work-1', 'IN_PROGRESS', 2));
        await contract('post', ['/work-orders/work-1/complete', { notes: 'Done' }], () => workOrdersAPI.complete('work-1', { notes: 'Done' }));
        await contract('patch', ['/work-orders/work-1/assign', { assignedToId: null, version: 2 }], () => workOrdersAPI.assign('work-1', null, 2));
        await contract('post', ['/work-orders/work-1/checklist', { description: 'Inspect' }], () => workOrdersAPI.addChecklistItem('work-1', 'Inspect'));
        await contract('patch', ['/work-orders/work-1/checklist/check-1'], () => workOrdersAPI.toggleChecklistItem('work-1', 'check-1'));
        await contract('delete', ['/work-orders/work-1/checklist/check-1'], () => workOrdersAPI.deleteChecklistItem('work-1', 'check-1'));
        await contract('get', ['/work-orders/stats/summary', { params: { facilityId: 'facility-1' } }], () => workOrdersAPI.getStats('facility-1'));
        await contract('get', ['/work-orders/stats/summary', { params: undefined }], () => workOrdersAPI.getStats());
        const waiting = { waitReasonCode: 'PARTS', waitReasonNote: 'Awaiting delivery' };
        await contract('patch', ['/work-orders/work-1/waiting-reason', waiting], () => workOrdersAPI.setWaitingReason('work-1', waiting));
        await contract('get', ['/work-orders/repeat-check', { params: { partId: 'part-1', title: 'Leak', days: 30 } }], () => workOrdersAPI.checkRepeatIssue('part-1', 'Leak', 30));
        await contract('get', ['/work-orders/repeat-check', { params: { partId: 'part-1', title: 'Leak' } }], () => workOrdersAPI.checkRepeatIssue('part-1', 'Leak'));
        const suggestions = { facilityId: 'facility-1', limit: 4 };
        await contract('get', ['/work-orders/technician-suggestions', { params: suggestions }], () => workOrdersAPI.getTechnicianSuggestions(suggestions));
        await contract('get', ['/work-orders/assignable-personnel', { params: { facilityId: 'facility-1' } }], () => workOrdersAPI.getAssignablePersonnel('facility-1'));
    });

    it('maps both work-order comment facades and material commands', async () => {
        const attachments = [{ url: '/one.jpg', type: 'image/jpeg', name: 'one.jpg' }];
        for (const comments of [workOrdersAPI, workOrderCommentsAPI]) {
            await contract('get', ['/work-orders/work-1/comments', { params: { limit: 10 } }], () => comments.getComments('work-1', { limit: 10 }));
            await contract('post', ['/work-orders/work-1/comments', { content: 'Note', attachments }], () => comments.addComment('work-1', 'Note', attachments));
            await contract('put', ['/work-orders/work-1/comments/comment-1', { content: 'Updated', attachments }], () => comments.updateComment('work-1', 'comment-1', 'Updated', attachments));
            await contract('delete', ['/work-orders/work-1/comments/comment-1'], () => comments.deleteComment('work-1', 'comment-1'));
        }

        await contract('get', ['/work-orders/work-1/materials'], () => workOrderMaterialsAPI.get('work-1'));
        const apply = { idempotencyKey: 'apply-1', reason: 'Planned work' };
        await contract('post', ['/work-orders/work-1/materials/apply-bom', apply], () => workOrderMaterialsAPI.applyBom('work-1', apply));
        const consume = {
            idempotencyKey: 'consume-1',
            items: [{
                inventoryItemId: 'item-1',
                quantity: parseQuantityDecimalString('2'),
                expectedVersion: 1,
            }],
        };
        await contract('post', ['/work-orders/work-1/materials/consume', consume], () => workOrderMaterialsAPI.consume('work-1', consume));
        const returned = {
            inventoryItemId: 'item-1',
            quantity: parseQuantityDecimalString('1'),
            lineExpectedVersion: 1,
            inventoryExpectedVersion: 2,
            idempotencyKey: 'return-1',
            reason: 'Unused',
        };
        await contract('post', ['/work-orders/work-1/materials/return', returned], () => workOrderMaterialsAPI.return('work-1', returned));
    });
});
