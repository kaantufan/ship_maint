import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApi } = vi.hoisted(() => ({ mockApi: { get: vi.fn() } }));
vi.mock('../client', () => ({ default: mockApi }));

import { subscriptionAPI } from './subscription';

describe('subscription API', () => {
    beforeEach(() => mockApi.get.mockReset());

    it('unwraps the tenant subscription summary', async () => {
        const summary = { id: 'subscription-id', planCode: 'evaluation' };
        mockApi.get.mockResolvedValueOnce({ data: { success: true, data: summary } });
        await expect(subscriptionAPI.getSummary()).resolves.toBe(summary);
        expect(mockApi.get).toHaveBeenCalledWith('/subscription');
    });

    it('unwraps the measured tenant usage', async () => {
        const usage = { subscriptionId: 'subscription-id', day: '2026-08-25' };
        mockApi.get.mockResolvedValueOnce({ data: { success: true, data: usage } });
        await expect(subscriptionAPI.getUsage()).resolves.toBe(usage);
        expect(mockApi.get).toHaveBeenCalledWith('/subscription/usage');
    });
});
