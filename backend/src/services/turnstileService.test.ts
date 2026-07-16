import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config', () => ({
    config: {
        nodeEnv: 'production',
        turnstile: {
            secretKey: 'turnstile-secret',
            expectedHostname: 'admin.example.test',
            expectedHostnames: ['admin.example.test', 'app.example.test'],
            expectedAction: 'admin-login',
            allowNonProductionBypass: false,
        },
    },
}));

import { verifyTurnstile } from './turnstileService';

describe('verifyTurnstile', () => {
    const fetchMock = vi.fn();

    beforeEach(() => {
        vi.stubGlobal('fetch', fetchMock);
        fetchMock.mockReset();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('rejects missing token', async () => {
        await expect(verifyTurnstile(undefined, '127.0.0.1')).resolves.toMatchObject({ success: false, reason: 'token-missing' });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects API failures instead of failing open', async () => {
        fetchMock.mockResolvedValue({ ok: false, status: 503 });
        await expect(verifyTurnstile('token', '127.0.0.1')).resolves.toMatchObject({ success: false, reason: 'api-error' });
    });

    it('requires the expected hostname and action', async () => {
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true, hostname: 'evil.example.test', action: 'admin-login' }) });
        await expect(verifyTurnstile('token')).resolves.toMatchObject({ success: false, reason: 'hostname-mismatch' });

        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true, hostname: 'admin.example.test', action: 'wrong-action' }) });
        await expect(verifyTurnstile('token')).resolves.toMatchObject({ success: false, reason: 'action-mismatch' });
    });

    it('accepts only a matching successful response', async () => {
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true, hostname: 'admin.example.test', action: 'admin-login' }) });
        await expect(verifyTurnstile('token', '127.0.0.1')).resolves.toEqual({ success: true });
    });

    it('accepts an allowed app hostname with the route-specific action', async () => {
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true, hostname: 'app.example.test', action: 'user-login' }) });
        await expect(verifyTurnstile('token', '127.0.0.1', 'user-login')).resolves.toEqual({ success: true });
    });

    it('rejects a valid token from a hostname outside the allow-list', async () => {
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true, hostname: 'other.example.test', action: 'user-login' }) });
        await expect(verifyTurnstile('token', '127.0.0.1', 'user-login')).resolves.toMatchObject({ success: false, reason: 'hostname-mismatch' });
    });
});
