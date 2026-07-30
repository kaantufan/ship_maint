import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApi } = vi.hoisted(() => ({
    mockApi: {
        get: vi.fn(),
    },
}));

vi.mock('../client', () => ({ default: mockApi }));

import { authAPI } from './auth';

describe('auth API capability transport', () => {
    beforeEach(() => {
        mockApi.get.mockReset();
        mockApi.get.mockResolvedValue({ data: { data: { id: 'user-a' } } });
    });

    it('threads an AbortSignal through the current-user request', async () => {
        const controller = new AbortController();

        await authAPI.me({ signal: controller.signal });

        expect(mockApi.get).toHaveBeenCalledWith('/auth/me', {
            signal: controller.signal,
        });
    });

    it('preserves direct callers that do not supply a signal', async () => {
        await authAPI.me();

        expect(mockApi.get).toHaveBeenCalledWith('/auth/me', {
            signal: undefined,
        });
    });
});
