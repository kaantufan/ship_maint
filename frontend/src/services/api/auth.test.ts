import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApi } = vi.hoisted(() => ({
    mockApi: {
        post: vi.fn(),
        get: vi.fn(),
        put: vi.fn(),
    },
}));

vi.mock('../client', () => ({ default: mockApi }));

import { authAPI } from './auth';

describe('auth API login routing', () => {
    beforeEach(() => {
        for (const method of Object.values(mockApi)) {
            method.mockReset();
            method.mockResolvedValue({ data: { success: true } });
        }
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

    it('covers the remaining authentication account endpoints with exact payloads', async () => {
        const registration = {
            companyName: 'Fleet Co', subdomain: 'fleet', name: 'Captain',
            email: 'captain@example.com',
            turnstileToken: 'turnstile-token',
            acceptedTerms: true as const,
            termsVersion: '2026-11-14' as const,
            acceptedPrivacy: true as const,
            privacyVersion: '2026-11-14' as const,
            marketingConsent: false,
        };

        await expect(authAPI.register(registration)).resolves.toEqual({ success: true });
        await expect(authAPI.refresh()).resolves.toEqual({ success: true });
        await expect(authAPI.logoutAll()).resolves.toEqual({ success: true });
        await expect(authAPI.me()).resolves.toEqual({ success: true });
        await expect(authAPI.getMyMaintenance({ page: 2, active: true })).resolves.toEqual({ success: true });
        await expect(authAPI.getMyMaintenance()).resolves.toEqual({ success: true });
        await expect(authAPI.changePassword('old', 'new')).resolves.toEqual({ success: true });
        await expect(authAPI.changeEmail('password', 'new@example.com')).resolves.toEqual({ success: true });
        await expect(authAPI.confirmEmailChange('confirm-token')).resolves.toEqual({ success: true });
        await expect(authAPI.branding()).resolves.toEqual({ success: true });
        await expect(authAPI.updateTerminology({ facility: 'Vessel' })).resolves.toEqual({ success: true });
        await expect(authAPI.verifyEmail('verify-token')).resolves.toEqual({ success: true });
        await expect(authAPI.setPassword('setup-token', 'new-password')).resolves.toEqual({ success: true });
        await expect(authAPI.resetPassword('reset-token', 'new-password')).resolves.toEqual({ success: true });

        expect(mockApi.post).toHaveBeenCalledWith('/register', registration, { skipOnlineGuard: true });
        expect(mockApi.post).toHaveBeenCalledWith('/auth/refresh', {});
        expect(mockApi.post).toHaveBeenCalledWith('/auth/logout-all');
        expect(mockApi.get).toHaveBeenCalledWith('/auth/me');
        expect(mockApi.get).toHaveBeenCalledWith('/auth/my-maintenance', {
            params: { page: '2', active: 'true' },
        });
        expect(mockApi.get).toHaveBeenCalledWith('/auth/my-maintenance', { params: undefined });
        expect(mockApi.post).toHaveBeenCalledWith('/auth/change-password', {
            currentPassword: 'old', newPassword: 'new',
        });
        expect(mockApi.post).toHaveBeenCalledWith('/auth/change-email', {
            currentPassword: 'password', newEmail: 'new@example.com',
        });
        expect(mockApi.post).toHaveBeenCalledWith('/auth/change-email/confirm', { token: 'confirm-token' });
        expect(mockApi.get).toHaveBeenCalledWith('/auth/branding');
        expect(mockApi.put).toHaveBeenCalledWith('/auth/terminology', { facility: 'Vessel' });
        expect(mockApi.post).toHaveBeenCalledWith('/auth/verify-email', { token: 'verify-token' });
        expect(mockApi.post).toHaveBeenCalledWith('/auth/set-password', {
            setupToken: 'setup-token', password: 'new-password',
        });
        expect(mockApi.post).toHaveBeenCalledWith('/auth/reset-password', {
            token: 'reset-token', newPassword: 'new-password',
        });
    });

    it('propagates an unconfirmed logout so the UI cannot claim the session ended', async () => {
        await expect(authAPI.logout()).resolves.toBeUndefined();
        mockApi.post.mockRejectedValueOnce(new Error('offline'));
        await expect(authAPI.logout()).rejects.toThrow('offline');
        expect(mockApi.post).toHaveBeenCalledWith('/auth/logout');
    });

    it('reads the public registration mode from GET /register/config and unwraps the envelope', async () => {
        mockApi.get.mockResolvedValueOnce({ data: { success: true, data: { mode: 'open', plan: 'free' } } });

        await expect(authAPI.registerConfig()).resolves.toEqual({ mode: 'open', plan: 'free' });
        expect(mockApi.get).toHaveBeenCalledWith('/register/config');
    });

    it('shares one /auth/me request between callers that ask at the same time', async () => {
        const [first, second] = await Promise.all([authAPI.me(), authAPI.me()]);

        expect(first).toEqual({ success: true });
        expect(second).toBe(first);
        expect(mockApi.get.mock.calls.filter(([url]) => url === '/auth/me')).toHaveLength(1);

        await authAPI.me();
        expect(mockApi.get.mock.calls.filter(([url]) => url === '/auth/me')).toHaveLength(2);
    });
});
