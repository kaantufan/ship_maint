import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());

vi.mock('../client', () => ({ default: { get } }));

import procurementInboxAPI from './procurementInbox';

describe('procurementInboxAPI', () => {
    beforeEach(() => vi.clearAllMocks());

    it('lists a scoped view and returns the transport data unchanged', async () => {
        const response = { data: { view: 'pending-approvals' as const, items: [] } };
        get.mockResolvedValueOnce({ data: response });

        await expect(procurementInboxAPI.list({ view: 'pending-approvals', facilityId: 'facility-1' })).resolves.toEqual(response);
        expect(get).toHaveBeenCalledWith('/procurement-inbox', {
            params: { view: 'pending-approvals', facilityId: 'facility-1' },
        });
    });

    it('omits optional list params when no filter was supplied', async () => {
        get.mockResolvedValueOnce({ data: { view: 'my-requests', items: [] } });
        await procurementInboxAPI.list();
        expect(get).toHaveBeenCalledWith('/procurement-inbox', { params: {} });
    });

    it('only sends a count facility filter when explicitly scoped', async () => {
        get.mockResolvedValueOnce({ data: { count: 3 } });
        await expect(procurementInboxAPI.count('facility-1')).resolves.toEqual({ count: 3 });
        expect(get).toHaveBeenCalledWith('/procurement-inbox/count', { params: { facilityId: 'facility-1' } });

        get.mockResolvedValueOnce({ data: { count: 0 } });
        await procurementInboxAPI.count();
        expect(get).toHaveBeenLastCalledWith('/procurement-inbox/count', { params: undefined });
    });
});
