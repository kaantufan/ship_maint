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

describe('auth API organization routing', () => {
    beforeEach(() => {
        mockApi.post.mockReset();
        mockApi.post.mockResolvedValue({ data: { success: true } });
    });

    it('sends the explicit organization and turnstile token only on login', async () => {
        await expect(authAPI.login(
            'chief.engineer@example.com',
            'correct horse battery staple',
            'turnstile-token',
            'north-sea-fleet',
        )).resolves.toEqual({ success: true });

        expect(mockApi.post).toHaveBeenCalledWith('/auth/login', {
            identifier: 'chief.engineer@example.com',
            password: 'correct horse battery staple',
            turnstileToken: 'turnstile-token',
            organization: 'north-sea-fleet',
        });
    });

    it('omits absent routing and challenge fields instead of serializing secrets as undefined', async () => {
        await authAPI.login('captain@example.com', 'another strong password');

        expect(mockApi.post).toHaveBeenCalledWith('/auth/login', {
            identifier: 'captain@example.com',
            password: 'another strong password',
        });
        expect(mockApi.post.mock.calls[0][1]).not.toHaveProperty('organization');
        expect(mockApi.post.mock.calls[0][1]).not.toHaveProperty('turnstileToken');
        expect(mockApi.post.mock.calls[0][1]).not.toHaveProperty('refreshToken');
    });

    it('routes forgot-password explicitly without adding authentication secrets', async () => {
        await authAPI.forgotPassword('chief.engineer@example.com', 'north-sea-fleet');

        expect(mockApi.post).toHaveBeenCalledWith('/auth/forgot-password', {
            email: 'chief.engineer@example.com',
            organization: 'north-sea-fleet',
        });
        expect(mockApi.post.mock.calls[0][1]).not.toHaveProperty('password');
        expect(mockApi.post.mock.calls[0][1]).not.toHaveProperty('token');
    });

    it('omits organization when forgot-password has no explicit tenant route', async () => {
        await authAPI.forgotPassword('chief.engineer@example.com');

        expect(mockApi.post).toHaveBeenCalledWith('/auth/forgot-password', {
            email: 'chief.engineer@example.com',
        });
        expect(mockApi.post.mock.calls[0][1]).not.toHaveProperty('organization');
    });
});
