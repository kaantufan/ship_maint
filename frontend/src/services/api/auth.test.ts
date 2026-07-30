import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApi } = vi.hoisted(() => ({
    mockApi: {
        get: vi.fn(),
        post: vi.fn(),
    },
}));

vi.mock('../client', () => ({ default: mockApi }));

import { authAPI } from './auth';

describe('auth API capability transport', () => {
    beforeEach(() => {
        mockApi.get.mockReset();
        mockApi.get.mockResolvedValue({ data: { data: { id: 'user-a' } } });
        mockApi.post.mockReset();
        mockApi.post.mockResolvedValue({ data: { success: true } });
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

    it('marks logout as terminal and threads its AbortSignal without surfacing server errors', async () => {
        const controller = new AbortController();

        await authAPI.logout({ signal: controller.signal });

        expect(mockApi.post).toHaveBeenCalledWith('/auth/logout', undefined, {
            signal: controller.signal,
            skipAuthRefresh: true,
        });
    });
});
