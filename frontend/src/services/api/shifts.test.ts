import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApi } = vi.hoisted(() => ({
    mockApi: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
}));

vi.mock('../client', () => ({ default: mockApi }));

import { shiftsAPI } from './shifts';

describe('shifts API', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        for (const method of Object.values(mockApi)) method.mockResolvedValue({ data: { success: true } });
    });

    it('maps list and lifecycle operations to their exact transport contracts', async () => {
        const params = { facilityId: 'facility-1', from: '2026-08-01', to: '2026-08-02' };
        const input = {
            facilityId: 'facility-1', startsAt: '2026-08-01T00:00:00Z',
            endsAt: '2026-08-01T08:00:00Z', timezone: 'Europe/Istanbul',
        };
        const handover = {
            incomingUserId: 'user-2', criticalNote: 'Pump watch',
            expectedVersion: 3, idempotencyKey: 'handover-key',
        };
        const acknowledge = { expectedVersion: 1, idempotencyKey: 'ack-key' };

        await expect(shiftsAPI.list(params)).resolves.toEqual({ success: true });
        await expect(shiftsAPI.list()).resolves.toEqual({ success: true });
        await expect(shiftsAPI.create(input)).resolves.toEqual({ success: true });
        await expect(shiftsAPI.transition('shift-1', 'ACTIVE', 2)).resolves.toEqual({ success: true });
        await expect(shiftsAPI.createHandover('shift-1', handover)).resolves.toEqual({ success: true });
        await expect(shiftsAPI.acknowledge('handover-1', acknowledge)).resolves.toEqual({ success: true });

        expect(mockApi.get).toHaveBeenNthCalledWith(1, '/shifts', { params });
        expect(mockApi.get).toHaveBeenNthCalledWith(2, '/shifts', { params: undefined });
        expect(mockApi.post).toHaveBeenCalledWith('/shifts', input);
        expect(mockApi.patch).toHaveBeenCalledWith('/shifts/shift-1/status', {
            status: 'ACTIVE', expectedVersion: 2,
        });
        expect(mockApi.post).toHaveBeenCalledWith('/shifts/shift-1/handover', handover);
        expect(mockApi.post).toHaveBeenCalledWith('/shifts/handovers/handover-1/acknowledge', acknowledge);
    });
});
