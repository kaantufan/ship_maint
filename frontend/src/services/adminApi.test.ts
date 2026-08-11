import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const axiosHarness = vi.hoisted(() => {
    const createdWith: unknown[] = [];
    const handlers: {
        requestFulfilled?: (config: any) => any;
        requestRejected?: (error: unknown) => Promise<never>;
        responseFulfilled?: (response: any) => any;
        responseRejected?: (error: any) => Promise<any>;
    } = {};
    const requestUse = vi.fn((fulfilled, rejected) => {
        handlers.requestFulfilled = fulfilled;
        handlers.requestRejected = rejected;
    });
    const responseUse = vi.fn((fulfilled, rejected) => {
        handlers.responseFulfilled = fulfilled;
        handlers.responseRejected = rejected;
    });
    const instance = Object.assign(vi.fn(), {
        get: vi.fn(),
        post: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
        interceptors: {
            request: { use: requestUse },
            response: { use: responseUse },
        },
    });
    return {
        createdWith,
        handlers,
        instance,
        create: vi.fn((config) => {
            createdWith.push(config);
            return instance;
        }),
    };
});

const webauthn = vi.hoisted(() => ({
    startAuthentication: vi.fn(),
    startRegistration: vi.fn(),
}));

vi.mock('axios', () => ({
    default: {
        create: axiosHarness.create,
    },
}));

vi.mock('@simplewebauthn/browser', () => webauthn);

import {
    adminActivityAPI,
    adminAiUsageAPI,
    adminAuthAPI,
    adminSecurityAPI,
    adminSupportAPI,
    adminUsageAPI,
    adminUsersAPI,
    analyticsAPI,
    auditLogsAPI,
    tenantsAPI,
} from './adminApi';
import { useAdminStore, type AdminUser } from '../store/adminStore';

const adminUser: AdminUser = {
    id: 'admin-1',
    email: 'root@neryth.test',
    name: 'Root Admin',
    role: 'SUPER_ADMIN',
};

function response(data: unknown) {
    return { data };
}

function resetAdminStore() {
    useAdminStore.getState().adminLogout();
}

describe('admin API transport contract', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        resetAdminStore();
        webauthn.startAuthentication.mockResolvedValue({ id: 'authentication-response' });
        webauthn.startRegistration.mockResolvedValue({ id: 'registration-response' });
        axiosHarness.instance.mockResolvedValue({ retried: true });
        axiosHarness.instance.get.mockResolvedValue(response({}));
        axiosHarness.instance.post.mockResolvedValue(response({}));
        axiosHarness.instance.patch.mockResolvedValue(response({}));
        axiosHarness.instance.delete.mockResolvedValue(response({}));
        Object.defineProperty(document, 'cookie', {
            configurable: true,
            value: '',
            writable: true,
        });
        window.history.replaceState({}, '', '/');
    });

    afterEach(() => {
        resetAdminStore();
        vi.restoreAllMocks();
    });

    it('configures a credentialed JSON client and registers both interceptor pairs', () => {
        expect(axiosHarness.createdWith).toContainEqual({
            baseURL: '/api',
            timeout: 30000,
            headers: { 'Content-Type': 'application/json' },
            withCredentials: true,
        });
        expect(axiosHarness.handlers.requestFulfilled).toBeTypeOf('function');
        expect(axiosHarness.handlers.requestRejected).toBeTypeOf('function');
        expect(axiosHarness.handlers.responseFulfilled).toBeTypeOf('function');
        expect(axiosHarness.handlers.responseRejected).toBeTypeOf('function');
    });

    it('adds admin bearer and CSRF credentials only where applicable', async () => {
        useAdminStore.getState().adminLogin('admin-token', adminUser);
        document.cookie = 'csrf-token=csrf-123; other=value';
        const mutable = { method: 'patch', headers: {} as Record<string, string> };

        expect(axiosHarness.handlers.requestFulfilled?.(mutable)).toBe(mutable);
        expect(mutable.headers).toEqual({
            Authorization: 'Bearer admin-token',
            'X-CSRF-Token': 'csrf-123',
        });

        resetAdminStore();
        document.cookie = 'other=value';
        const read = { headers: {} as Record<string, string> };
        axiosHarness.handlers.requestFulfilled?.(read);
        expect(read.headers).toEqual({});

        const error = new Error('invalid config');
        await expect(axiosHarness.handlers.requestRejected?.(error)).rejects.toBe(error);
    });

    it('passes successful responses through unchanged', () => {
        const payload = { status: 204 };
        expect(axiosHarness.handlers.responseFulfilled?.(payload)).toBe(payload);
    });
});

describe('admin authentication and security APIs', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        resetAdminStore();
        webauthn.startAuthentication.mockResolvedValue({ id: 'authentication-response' });
        webauthn.startRegistration.mockResolvedValue({ id: 'registration-response' });
        axiosHarness.instance.get.mockResolvedValue(response({}));
        axiosHarness.instance.post.mockResolvedValue(response({}));
        axiosHarness.instance.delete.mockResolvedValue(response({}));
    });

    afterEach(resetAdminStore);

    it('covers password, passkey, recovery, refresh, logout, and identity endpoints', async () => {
        const challenge = { loginId: 'login-1', requiresPasskey: true, options: {}, user: adminUser };
        axiosHarness.instance.post
            .mockResolvedValueOnce(response({ data: challenge }))
            .mockResolvedValueOnce(response(challenge))
            .mockResolvedValueOnce(response({ data: { accessToken: 'passkey-token', user: adminUser } }))
            .mockResolvedValueOnce(response({ data: { accessToken: 'recovery-token', user: adminUser } }))
            .mockResolvedValueOnce(response({ data: { accessToken: 'refreshed-token', user: adminUser } }))
            .mockResolvedValueOnce(response({ data: { loggedOut: true } }))
            .mockResolvedValueOnce(response({ loggedOut: true }));
        axiosHarness.instance.get.mockResolvedValueOnce(response({
            data: {
                user: adminUser,
                authLevel: 'PASSWORD_TOTP',
                sessionId: 'session-1',
                ignored: true,
            },
        }));

        await expect(adminAuthAPI.passwordLogin('root@neryth.test', 'secret', 'turnstile')).resolves.toEqual(challenge);
        await expect(adminAuthAPI.login('root@neryth.test', 'secret')).resolves.toEqual(challenge);
        await expect(adminAuthAPI.verifyPasskey('login-1', { id: 'credential' } as any)).resolves.toMatchObject({
            accessToken: 'passkey-token',
        });
        await expect(adminAuthAPI.loginWithRecovery('root@neryth.test', 'secret', 'code')).resolves.toMatchObject({
            accessToken: 'recovery-token',
        });
        await expect(adminAuthAPI.refreshSession()).resolves.toMatchObject({ accessToken: 'refreshed-token' });
        await expect(adminAuthAPI.logout()).resolves.toEqual({ loggedOut: true });
        await expect(adminAuthAPI.logoutAll()).resolves.toEqual({ loggedOut: true });
        await expect(adminAuthAPI.me()).resolves.toEqual({
            user: adminUser,
            authLevel: 'PASSWORD_TOTP',
            sessionId: 'session-1',
        });

        expect(axiosHarness.instance.post).toHaveBeenNthCalledWith(
            1,
            '/auth/admin/login',
            { email: 'root@neryth.test', password: 'secret', turnstileToken: 'turnstile' },
        );
        expect(axiosHarness.instance.post).toHaveBeenNthCalledWith(
            3,
            '/auth/admin/login/passkey/verify',
            { loginId: 'login-1', response: { id: 'credential' } },
        );
        expect(axiosHarness.instance.post).toHaveBeenCalledWith('/auth/admin/session/logout-all');
        expect(axiosHarness.instance.get).toHaveBeenCalledWith('/auth/admin/me');
    });

    it('performs WebAuthn step-up and upgrades the current admin session', async () => {
        useAdminStore.getState().adminLogin('old-token', adminUser, { authLevel: 'PASSWORD_TOTP' });
        axiosHarness.instance.post
            .mockResolvedValueOnce(response({ data: { loginId: 'step-1', options: { challenge: 'abc' } } }))
            .mockResolvedValueOnce(response({ data: { accessToken: 'step-token', stepUpAt: 'now' } }));

        await expect(adminAuthAPI.stepUp()).resolves.toEqual({
            accessToken: 'step-token',
            stepUpAt: 'now',
        });

        expect(webauthn.startAuthentication).toHaveBeenCalledWith({
            optionsJSON: { challenge: 'abc' },
        });
        expect(axiosHarness.instance.post).toHaveBeenNthCalledWith(
            2,
            '/auth/admin/session/step-up/verify',
            { loginId: 'step-1', response: { id: 'authentication-response' } },
        );
        expect(useAdminStore.getState()).toMatchObject({
            adminToken: 'step-token',
            adminAuthLevel: 'PASSWORD_WEBAUTHN',
        });
    });

    it('normalizes passkey and session inventories across supported backend shapes', async () => {
        const passkey = { credentialId: 'cred-1', name: 'MacBook' };
        axiosHarness.instance.get
            .mockResolvedValueOnce(response({
                data: {
                    credentials: [passkey],
                    recovery: { hasCodes: true, remainingCodes: 3, status: 'ready' },
                    mode: 'required',
                },
            }))
            .mockResolvedValueOnce(response({ data: { passkeys: [passkey], recovery: null } }))
            .mockResolvedValueOnce(response({ data: { items: [{ id: 'session-1' }] } }))
            .mockResolvedValueOnce(response({ data: { sessions: [{ id: 'session-2' }] } }));

        await expect(adminSecurityAPI.listPasskeys()).resolves.toEqual({
            passkeys: [passkey],
            recovery: {
                hasCodes: true,
                remainingCodes: 3,
                totalCodes: null,
                lastRegeneratedAt: null,
                status: 'ready',
            },
            enforcementMode: 'required',
        });
        await expect(adminSecurityAPI.listPasskeys()).resolves.toMatchObject({
            passkeys: [passkey],
            recovery: {
                remainingCodes: null,
                totalCodes: null,
                status: 'unknown',
            },
            enforcementMode: 'observe',
        });
        await expect(adminSecurityAPI.listSessions()).resolves.toEqual({ sessions: [{ id: 'session-1' }] });
        await expect(adminSecurityAPI.listSessions()).resolves.toEqual({ sessions: [{ id: 'session-2' }] });
        expect(adminSecurityAPI.getEnforcementMode()).toBe('observe');
    });

    it('enrolls and manages passkeys, sessions, and recovery codes', async () => {
        axiosHarness.instance.post
            .mockResolvedValueOnce(response({ data: { loginId: 'enroll-1', options: { challenge: 'xyz' } } }))
            .mockResolvedValueOnce(response({ data: { accessToken: 'enrolled-token' } }))
            .mockResolvedValueOnce(response({ data: { codes: ['one', 'two'] } }));
        axiosHarness.instance.delete
            .mockResolvedValueOnce(response({ data: { deleted: true } }))
            .mockResolvedValueOnce(response({ data: { revoked: true } }));

        await expect(adminSecurityAPI.enrollPasskey('Work laptop')).resolves.toEqual({
            accessToken: 'enrolled-token',
        });
        expect(webauthn.startRegistration).toHaveBeenCalledWith({
            optionsJSON: { challenge: 'xyz' },
        });
        expect(axiosHarness.instance.post).toHaveBeenNthCalledWith(
            2,
            '/auth/admin/passkeys/verify',
            { loginId: 'enroll-1', response: { id: 'registration-response' }, name: 'Work laptop' },
        );
        await expect(adminSecurityAPI.deletePasskey('cred-1')).resolves.toEqual({ deleted: true });
        await expect(adminSecurityAPI.revokeSession('session-1')).resolves.toEqual({ revoked: true });
        await expect(adminSecurityAPI.regenerateRecoveryCodes()).resolves.toEqual({ codes: ['one', 'two'] });
    });
});

describe('admin response recovery interceptor', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        resetAdminStore();
        webauthn.startAuthentication.mockResolvedValue({ id: 'authentication-response' });
        axiosHarness.instance.mockResolvedValue({ retried: true });
        window.history.replaceState({}, '', '/dashboard');
    });

    afterEach(resetAdminStore);

    it('refreshes an authenticated request, syncs identity, and retries with the new token', async () => {
        useAdminStore.getState().adminLogin('expired-token', adminUser);
        axiosHarness.instance.post.mockResolvedValueOnce(response({
            data: { accessToken: 'fresh-token', user: adminUser },
        }));
        axiosHarness.instance.get.mockResolvedValueOnce(response({
            data: {
                user: adminUser,
                authLevel: 'RECOVERY',
                sessionId: 'fresh-session',
            },
        }));
        const config = { url: '/admin/tenants', headers: { Authorization: 'Bearer expired-token' } };
        const error = { config, response: { status: 401 } };

        await expect(axiosHarness.handlers.responseRejected?.(error)).resolves.toEqual({ retried: true });

        expect(config).toMatchObject({
            _retry: true,
            headers: { Authorization: 'Bearer fresh-token' },
        });
        expect(axiosHarness.instance).toHaveBeenCalledWith(config);
        expect(useAdminStore.getState()).toMatchObject({
            adminToken: 'fresh-token',
            adminAuthLevel: 'RECOVERY',
            adminSessionId: 'fresh-session',
            isRecoveryRestricted: true,
        });
    });

    it('keeps a refreshed token usable when the follow-up identity lookup fails', async () => {
        useAdminStore.getState().adminLogin('expired-token', adminUser);
        axiosHarness.instance.post.mockResolvedValueOnce(response({
            data: { accessToken: 'fresh-token', user: adminUser },
        }));
        axiosHarness.instance.get.mockRejectedValueOnce(new Error('me unavailable'));

        await expect(axiosHarness.handlers.responseRejected?.({
            config: { url: '/admin/users', headers: {} },
            response: { status: 401 },
        })).resolves.toEqual({ retried: true });
        expect(useAdminStore.getState().adminToken).toBe('fresh-token');
    });

    it('never recursively refreshes bootstrap routes and logs out terminal 401s', async () => {
        useAdminStore.getState().adminLogin('expired-token', adminUser);
        const error = {
            config: { url: '/auth/admin/session/refresh', headers: {} },
            response: { status: 401 },
        };

        await expect(axiosHarness.handlers.responseRejected?.(error)).rejects.toBe(error);
        expect(axiosHarness.instance.post).not.toHaveBeenCalled();
        expect(useAdminStore.getState().isAdminAuthenticated).toBe(false);
    });

    it('logs out when refresh fails and avoids duplicate retries', async () => {
        useAdminStore.getState().adminLogin('expired-token', adminUser);
        axiosHarness.instance.post.mockRejectedValueOnce(new Error('refresh denied'));
        const error = {
            config: { url: '/admin/tenants', headers: {}, _retry: false },
            response: { status: 401 },
        };

        await expect(axiosHarness.handlers.responseRejected?.(error)).rejects.toBe(error);
        expect(useAdminStore.getState().isAdminAuthenticated).toBe(false);
        expect(axiosHarness.instance).not.toHaveBeenCalled();

        useAdminStore.getState().adminLogin('expired-token', adminUser);
        const alreadyRetried = {
            config: { url: '/admin/tenants', headers: {}, _retry: true },
            response: { status: 401 },
        };
        await expect(axiosHarness.handlers.responseRejected?.(alreadyRetried)).rejects.toBe(alreadyRetried);
        expect(axiosHarness.instance.post).toHaveBeenCalledTimes(1);
    });

    it('performs one WebAuthn step-up and retries the protected request', async () => {
        useAdminStore.getState().adminLogin('password-token', adminUser);
        axiosHarness.instance.post
            .mockResolvedValueOnce(response({ data: { loginId: 'step-1', options: {} } }))
            .mockResolvedValueOnce(response({ data: { accessToken: 'step-token', stepUpAt: 'now' } }));
        const config = { url: '/admin/users', headers: {} as Record<string, string> };

        await expect(axiosHarness.handlers.responseRejected?.({
            config,
            response: {
                status: 403,
                data: { error: { code: 'ADMIN_STEP_UP_REQUIRED' } },
            },
        })).resolves.toEqual({ retried: true });

        expect(config).toMatchObject({
            _stepUpRetry: true,
            headers: { Authorization: 'Bearer step-token' },
        });
        expect(axiosHarness.instance).toHaveBeenCalledWith(config);
    });

    it('surfaces failed or inapplicable step-up responses unchanged', async () => {
        axiosHarness.instance.post.mockRejectedValueOnce(new Error('step-up cancelled'));
        const failed = {
            config: { url: '/admin/users', headers: {} },
            response: {
                status: 403,
                data: { error: { code: 'ADMIN_STEP_UP_REQUIRED' } },
            },
        };
        await expect(axiosHarness.handlers.responseRejected?.(failed)).rejects.toBe(failed);

        const plainForbidden = {
            config: { url: '/admin/users', headers: {} },
            response: { status: 403, data: { error: 'Forbidden' } },
        };
        await expect(axiosHarness.handlers.responseRejected?.(plainForbidden)).rejects.toBe(plainForbidden);
    });
});

describe('admin domain APIs', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        axiosHarness.instance.get.mockResolvedValue(response({ data: { marker: true } }));
        axiosHarness.instance.post.mockResolvedValue(response({ data: { marker: true } }));
        axiosHarness.instance.patch.mockResolvedValue(response({ data: { marker: true } }));
        axiosHarness.instance.delete.mockResolvedValue(response({ data: { marker: true } }));
    });

    it('calls every analytics endpoint with its documented defaults and parameters', async () => {
        await expect(analyticsAPI.getOverview()).resolves.toEqual({ marker: true });
        await expect(analyticsAPI.getUsers()).resolves.toEqual({ marker: true });
        await expect(analyticsAPI.getUserDetails('user-1')).resolves.toEqual({ data: { marker: true } });
        await expect(analyticsAPI.getWorks('7d')).resolves.toEqual({ marker: true });
        await expect(analyticsAPI.getFeedback()).resolves.toEqual({ marker: true });
        await expect(analyticsAPI.getActivityLogs({ action: 'CREATE' })).resolves.toEqual({ marker: true });
        await expect(analyticsAPI.getAiUsage('90d')).resolves.toEqual({ marker: true });
        await expect(analyticsAPI.getSystemHealth()).resolves.toEqual({ marker: true });
        await expect(analyticsAPI.getCompanyUsers('company-1')).resolves.toEqual({ data: { marker: true } });

        expect(axiosHarness.instance.get).toHaveBeenCalledWith('/admin/analytics/overview');
        expect(axiosHarness.instance.get).toHaveBeenCalledWith('/admin/analytics/users', { params: { period: '30d' } });
        expect(axiosHarness.instance.get).toHaveBeenCalledWith('/admin/analytics/works', { params: { period: '7d' } });
        expect(axiosHarness.instance.get).toHaveBeenCalledWith('/admin/analytics/feedback', { params: { page: 1, limit: 50 } });
        expect(axiosHarness.instance.get).toHaveBeenCalledWith('/admin/analytics/activity-logs', { params: { action: 'CREATE' } });
    });

    it('covers activity, usage, AI usage, and support operations', async () => {
        await expect(adminActivityAPI.list()).resolves.toEqual({ marker: true });
        await expect(adminUsageAPI.overview({ companyId: 'company-1' })).resolves.toEqual({ marker: true });
        await expect(adminUsageAPI.thresholds('company-1')).resolves.toEqual({ marker: true });
        await expect(adminUsageAPI.thresholds()).resolves.toEqual({ marker: true });
        await expect(adminUsageAPI.createThreshold({ metric: 'REQUESTS' })).resolves.toEqual({ marker: true });
        await expect(adminUsageAPI.alerts()).resolves.toEqual({ marker: true });
        await expect(adminUsageAPI.acknowledgeAlert('alert-1')).resolves.toBeUndefined();
        await expect(adminUsageAPI.notifyAlert('alert-1', { title: 'Alert', message: 'Limit reached' })).resolves.toBeUndefined();
        await expect(adminAiUsageAPI.overview()).resolves.toEqual({ marker: true });
        await expect(adminAiUsageAPI.quotas('company-1')).resolves.toEqual({ marker: true });
        await expect(adminAiUsageAPI.quotas()).resolves.toEqual({ marker: true });
        await expect(adminAiUsageAPI.saveQuota({ hardStop: true })).resolves.toEqual({ marker: true });
        await expect(adminSupportAPI.list()).resolves.toEqual({ marker: true });
        await expect(adminSupportAPI.get('thread-1')).resolves.toEqual({ marker: true });
        await expect(adminSupportAPI.reply('thread-1', 'Reply')).resolves.toEqual({ marker: true });
        await expect(adminSupportAPI.updateStatus('thread-1', 'CLOSED')).resolves.toBeUndefined();

        expect(axiosHarness.instance.get).toHaveBeenCalledWith('/admin/activity', { params: {} });
        expect(axiosHarness.instance.get).toHaveBeenCalledWith('/admin/usage/thresholds', { params: { companyId: 'company-1' } });
        expect(axiosHarness.instance.get).toHaveBeenCalledWith('/admin/usage/thresholds', { params: undefined });
        expect(axiosHarness.instance.post).toHaveBeenCalledWith('/admin/usage/alerts/alert-1/acknowledge');
        expect(axiosHarness.instance.patch).toHaveBeenCalledWith('/admin/support/threads/thread-1', { status: 'CLOSED' });
    });

    it('covers tenant CRUD, lifecycle, impersonation, and domain management', async () => {
        const tenantInput = {
            name: '  Demo Shipping  ',
            subdomain: '',
            plan: undefined,
            maxUsers: 0,
            maxFacilities: 10,
            billingEmail: '',
        };
        await expect(tenantsAPI.getAll({ search: 'demo' })).resolves.toEqual({ data: { marker: true } });
        await expect(tenantsAPI.getById('tenant-1')).resolves.toEqual({ data: { marker: true } });
        await expect(tenantsAPI.create(tenantInput)).resolves.toEqual({ data: { marker: true } });
        await expect(tenantsAPI.update('tenant-1', { name: 'Updated' })).resolves.toEqual({ data: { marker: true } });
        await expect(tenantsAPI.suspend('tenant-1', 'Billing')).resolves.toEqual({ data: { marker: true } });
        await expect(tenantsAPI.activate('tenant-1')).resolves.toEqual({ data: { marker: true } });
        await expect(tenantsAPI.impersonate('tenant-1', { confirmPassword: 'secret' })).resolves.toEqual({ data: { marker: true } });
        await expect(tenantsAPI.addDomain('tenant-1', 'demo.test')).resolves.toEqual({ data: { marker: true } });
        await expect(tenantsAPI.removeDomain('tenant-1', 'domain-1')).resolves.toEqual({ data: { marker: true } });
        await expect(tenantsAPI.verifyDomain('tenant-1', 'domain-1')).resolves.toEqual({ data: { marker: true } });

        expect(axiosHarness.instance.post).toHaveBeenCalledWith('/admin/tenants', {
            name: '  Demo Shipping  ',
            maxUsers: 0,
            maxFacilities: 10,
        });
        expect(axiosHarness.instance.delete).toHaveBeenCalledWith('/admin/tenants/tenant-1/domains/domain-1');
    });

    it('covers audit and admin-user management while unwrapping envelopes', async () => {
        await expect(auditLogsAPI.getAll({ page: 2 })).resolves.toEqual({ data: { marker: true } });
        await expect(adminUsersAPI.list()).resolves.toEqual({ marker: true });
        await expect(adminUsersAPI.create({
            email: 'support@neryth.test',
            name: 'Support',
            password: 'secret',
            role: 'PLATFORM_SUPPORT',
        })).resolves.toEqual({ marker: true });
        await expect(adminUsersAPI.update('admin-2', { isActive: false })).resolves.toEqual({ marker: true });
        await expect(adminUsersAPI.resetPassword('admin-2', 'new-secret')).resolves.toEqual({ data: { marker: true } });
        await expect(adminUsersAPI.deactivate('admin-2')).resolves.toEqual({ marker: true });

        expect(axiosHarness.instance.get).toHaveBeenCalledWith('/admin/audit-logs', { params: { page: 2 } });
        expect(axiosHarness.instance.post).toHaveBeenCalledWith('/admin/users/admin-2/reset-password', {
            newPassword: 'new-secret',
        });
        expect(axiosHarness.instance.delete).toHaveBeenCalledWith('/admin/users/admin-2');
    });
});
