import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApi } = vi.hoisted(() => ({
    mockApi: {
        post: vi.fn(),
    },
}));

vi.mock('../client', () => ({ default: mockApi }));

import { authAPI } from './auth';

describe('auth API login routing', () => {
    beforeEach(() => {
        mockApi.post.mockReset();
        mockApi.post.mockResolvedValue({ data: { success: true } });
    });

    it('sends email credentials and Turnstile token without a workspace hint', async () => {
        await expect(authAPI.login(
            'chief.engineer@example.com',
            'correct horse battery staple',
            'turnstile-token',
        )).resolves.toEqual({ success: true });

        expect(mockApi.post).toHaveBeenCalledWith('/auth/login', {
            identifier: 'chief.engineer@example.com',
            password: 'correct horse battery staple',
            turnstileToken: 'turnstile-token',
        });
    });

    it('submits opaque workspace selection separately from password login', async () => {
        await authAPI.selectWorkspace('selection-token', 'opaque-workspace-id');

        expect(mockApi.post).toHaveBeenCalledWith('/auth/select-workspace', {
            workspaceSelectionToken: 'selection-token',
            workspaceOpaqueId: 'opaque-workspace-id',
        });
        expect(mockApi.post.mock.calls[0][1]).not.toHaveProperty('password');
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
