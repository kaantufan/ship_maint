import { describe, expect, it, vi } from 'vitest';
import { queryKeys } from '../queryKeys';

const { mockApi } = vi.hoisted(() => ({ mockApi: { get: vi.fn() } }));

vi.mock('../client', () => ({ default: mockApi }));

import { dashboardAPI } from './dashboard';

describe('dashboard systems status contract', () => {
    it('reads the room data for one facility and returns the response body', async () => {
        const body = { success: true, data: { truncated: false, systems: [] } };
        mockApi.get.mockResolvedValueOnce({ data: body });

        await expect(dashboardAPI.getSystemsStatus('facility-1')).resolves.toBe(body);
        expect(mockApi.get).toHaveBeenCalledWith('/dashboard/systems-status', { params: { facilityId: 'facility-1' } });
    });

    it('keys the room read by facility under the dashboard prefix', () => {
        expect(queryKeys.dashboard.room('facility-1')).toEqual(['dashboard', 'room', 'facility-1']);
        expect(queryKeys.dashboard.room('facility-1').slice(0, 1)).toEqual(queryKeys.dashboard.all());
    });
});
