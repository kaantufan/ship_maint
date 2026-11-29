import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApi } = vi.hoisted(() => ({
    mockApi: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

vi.mock('../client', () => ({ default: mockApi }));

import { workOrdersAPI } from './workOrders';

describe('work orders API contract', () => {
    beforeEach(() => {
        Object.values(mockApi).forEach((request) => request.mockReset().mockResolvedValue({ data: { success: true } }));
    });

    it('drops empty list filters and stringifies the rest, including the quick filters', async () => {
        await workOrdersAPI.getAll({ status: '', assignedToId: 'u1', due: 'week', page: 2, search: undefined });
        expect(mockApi.get).toHaveBeenCalledWith('/work-orders', { params: { assignedToId: 'u1', due: 'week', page: '2' } });
        await workOrdersAPI.getAll();
        expect(mockApi.get).toHaveBeenLastCalledWith('/work-orders', { params: undefined });
    });

    it('sends comment attachments as work-order document ids', async () => {
        await workOrdersAPI.addComment('wo-1', 'see photo', [{ documentId: 'doc-1' }]);
        expect(mockApi.post).toHaveBeenCalledWith('/work-orders/wo-1/comments', { content: 'see photo', attachments: [{ documentId: 'doc-1' }] });
        await workOrdersAPI.updateComment('wo-1', 'c-1', 'edited');
        expect(mockApi.put).toHaveBeenCalledWith('/work-orders/wo-1/comments/c-1', { content: 'edited', attachments: undefined });
    });

    it.each([
        ['getById', () => workOrdersAPI.getById('wo-1'), 'get', '/work-orders/wo-1'],
        ['create', () => workOrdersAPI.create({ title: 'x', status: 'OPEN' }), 'post', '/work-orders'],
        ['update', () => workOrdersAPI.update('wo-1', { title: 'y', version: 2 }), 'put', '/work-orders/wo-1'],
        ['delete', () => workOrdersAPI.delete('wo-1'), 'delete', '/work-orders/wo-1'],
        ['changeStatus', () => workOrdersAPI.changeStatus('wo-1', 'OPEN', 3), 'patch', '/work-orders/wo-1/status'],
        ['complete', () => workOrdersAPI.complete('wo-1', { version: 3 }), 'post', '/work-orders/wo-1/complete'],
        ['assign', () => workOrdersAPI.assign('wo-1', 'tech-1', 3), 'patch', '/work-orders/wo-1/assign'],
        ['addChecklistItem', () => workOrdersAPI.addChecklistItem('wo-1', 'step'), 'post', '/work-orders/wo-1/checklist'],
        ['toggleChecklistItem', () => workOrdersAPI.toggleChecklistItem('wo-1', 'c1'), 'patch', '/work-orders/wo-1/checklist/c1'],
        ['deleteChecklistItem', () => workOrdersAPI.deleteChecklistItem('wo-1', 'c1'), 'delete', '/work-orders/wo-1/checklist/c1'],
        ['getStats', () => workOrdersAPI.getStats('f1'), 'get', '/work-orders/stats/summary'],
        ['setWaitingReason', () => workOrdersAPI.setWaitingReason('wo-1', { waitReasonCode: null }), 'patch', '/work-orders/wo-1/waiting-reason'],
        ['checkRepeatIssue', () => workOrdersAPI.checkRepeatIssue('p1', 'Leak', 30), 'get', '/work-orders/repeat-check'],
        ['getTechnicianSuggestions', () => workOrdersAPI.getTechnicianSuggestions({ facilityId: 'f1' }), 'get', '/work-orders/technician-suggestions'],
        ['getAssignablePersonnel', () => workOrdersAPI.getAssignablePersonnel('f1'), 'get', '/work-orders/assignable-personnel'],
        ['getComments', () => workOrdersAPI.getComments('wo-1'), 'get', '/work-orders/wo-1/comments'],
        ['deleteComment', () => workOrdersAPI.deleteComment('wo-1', 'c-1'), 'delete', '/work-orders/wo-1/comments/c-1'],
    ] as const)('%s calls its endpoint', async (_name, call, method, url) => {
        await expect(call()).resolves.toEqual({ success: true });
        expect(mockApi[method].mock.calls[0][0]).toBe(url);
    });

    it('keeps the version on assignment and the stats scope optional', async () => {
        await workOrdersAPI.assign('wo-1', 'tech-1', 3);
        expect(mockApi.patch).toHaveBeenCalledWith('/work-orders/wo-1/assign', { assignedToId: 'tech-1', version: 3 });
        await workOrdersAPI.getStats();
        expect(mockApi.get).toHaveBeenCalledWith('/work-orders/stats/summary', { params: undefined });
        await workOrdersAPI.checkRepeatIssue('p1', 'Leak');
        expect(mockApi.get).toHaveBeenLastCalledWith('/work-orders/repeat-check', { params: { partId: 'p1', title: 'Leak' } });
    });
});
