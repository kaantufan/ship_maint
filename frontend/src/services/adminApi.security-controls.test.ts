import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Callable like an axios instance, so the interceptor can re-send a request.
const transport = vi.hoisted(() => Object.assign(vi.fn(), {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
    interceptors: {
        request: { use: vi.fn() },
        response: { use: vi.fn() },
    },
}));

vi.mock('axios', () => ({
    default: { create: vi.fn(() => transport) },
}));

vi.mock('@simplewebauthn/browser', () => ({
    startRegistration: vi.fn(),
    startAuthentication: vi.fn(),
}));

import {
    adminActivityAPI,
    adminAiUsageAPI,
    adminAuthAPI,
    adminErrorsAPI,
    adminReleaseAPI,
    adminSupportAPI,
    adminUsageAPI,
    adminUsersAPI,
    analyticsAPI,
    auditLogsAPI,
    adminRegistrationsAPI,
    adminSecurityAPI,
    adminTenantUsersAPI,
    registerAdminStepUpPrompt,
    safeAdminReturnPath,
    tenantsAPI,
} from './adminApi';
import type { AdminUser } from '../store/adminStore';
import { useAdminStore } from '../store/adminStore';

// Captured before beforeEach clears the registration calls.
const rejectResponse = transport.interceptors.response.use.mock.calls[0][1] as (error: unknown) => Promise<unknown>;

beforeEach(() => {
    vi.clearAllMocks();
});

describe('adminSecurityAPI security controls', () => {
    it('uses the authenticated TOTP and recovery endpoints and unwraps their envelopes', async () => {
        transport.post
            .mockResolvedValueOnce({ data: { data: { secret: 'OTP-SECRET', qrDataUrl: 'data:image/png;base64,qr' } } })
            .mockResolvedValueOnce({ data: { data: { accessToken: 'totp-token', recoveryCodes: ['RECOVERY-1'] } } })
            .mockResolvedValueOnce({ data: { data: { codes: ['NEW-RECOVERY-1'] } } });
        transport.delete.mockResolvedValueOnce({ data: { data: { revoked: true } } });

        await expect(adminSecurityAPI.startTotpSetup()).resolves.toEqual({ secret: 'OTP-SECRET', qrDataUrl: 'data:image/png;base64,qr' });
        await expect(adminSecurityAPI.enableTotp('123456')).resolves.toEqual({ accessToken: 'totp-token', recoveryCodes: ['RECOVERY-1'] });
        await expect(adminSecurityAPI.regenerateTotpRecoveryCodes('654321')).resolves.toEqual({ codes: ['NEW-RECOVERY-1'] });
        await expect(adminSecurityAPI.revokeTrustedDevice('device-1')).resolves.toEqual({ revoked: true });

        expect(transport.post).toHaveBeenNthCalledWith(1, '/auth/admin/totp/setup');
        expect(transport.post).toHaveBeenNthCalledWith(2, '/auth/admin/totp/enable', { totpCode: '123456' });
        expect(transport.post).toHaveBeenNthCalledWith(3, '/auth/admin/recovery-codes/regenerate', { totpCode: '654321' });
        expect(transport.delete).toHaveBeenCalledWith('/auth/admin/trusted-devices/device-1');
    });

    it('retrieves the security inventory through the safe data envelope', async () => {
        transport.get.mockResolvedValueOnce({ data: { data: {
            authenticator: { enabled: true, setupPending: false, periodSeconds: 30, digits: 6 },
            recovery: { hasCodes: true, remainingCodes: 8, totalCodes: 16 },
            trustedDevices: [{ id: 'device-1' }],
            enrollmentRequired: false,
        } } });

        await expect(adminSecurityAPI.getSecurity()).resolves.toMatchObject({
            authenticator: { enabled: true },
            recovery: { remainingCodes: 8 },
            trustedDevices: [{ id: 'device-1' }],
        });
        expect(transport.get).toHaveBeenCalledWith('/auth/admin/security');
    });
});

describe('manual evaluation and tenant-user control adapters', () => {
    it('uses bounded registration mutation payloads and preserves the reviewed response envelope', async () => {
        const mutation = { success: true, data: {
            registration: { id: 'enrollment-1', status: 'APPROVED', reviewedAt: '2026-08-25T10:00:00.000Z', reviewedByAdminId: 'admin-1', decisionReason: null, approvedTrialDays: 30 },
            subscription: { id: 'subscription-1', status: 'TRIALING', trialStartedAt: '2026-08-25T10:00:00.000Z', trialEndsAt: '2026-09-24T10:00:00.000Z' },
            replayed: false,
        } };
        const page = { success: true, data: [], total: 0, page: 2, pageSize: 25, totalPages: 1 };
        transport.get.mockResolvedValueOnce({ data: page });
        transport.post.mockResolvedValueOnce({ data: mutation }).mockResolvedValueOnce({ data: mutation });
        transport.patch.mockResolvedValueOnce({ data: mutation });

        await expect(adminRegistrationsAPI.list({ page: 2, pageSize: 25, status: 'PENDING_ADMIN_APPROVAL' })).resolves.toEqual(page);
        await expect(adminRegistrationsAPI.approve('enrollment-1', { trialDays: 30 })).resolves.toEqual(mutation);
        await expect(adminRegistrationsAPI.reject('enrollment-1', { reason: 'Pilot approved elsewhere' })).resolves.toEqual(mutation);
        await expect(adminRegistrationsAPI.setRemainingDays('enrollment-1', { daysRemaining: 14 })).resolves.toEqual(mutation);
        expect(transport.post).toHaveBeenNthCalledWith(1, '/admin/registrations/enrollment-1/approve', { trialDays: 30 });
        expect(transport.post).toHaveBeenNthCalledWith(2, '/admin/registrations/enrollment-1/reject', { reason: 'Pilot approved elsewhere' });
        expect(transport.patch).toHaveBeenNthCalledWith(1, '/admin/registrations/enrollment-1/remaining-days', { daysRemaining: 14 });
        expect(transport.get).toHaveBeenCalledWith('/admin/registrations', { params: { page: 2, pageSize: 25, status: 'PENDING_ADMIN_APPROVAL' } });
    });

    it('passes tenant binding, pagination, and a mandatory access-action reason to the API', async () => {
        const page = { success: true, data: [{ id: 'tenant-user-1', name: 'Ada', email: 'ada@example.com', role: 'ADMIN', status: 'APPROVED', isActive: true, emailVerified: true, lastActivityAt: null, lastActiveAdminRequired: true }], total: 1, page: 2, pageSize: 25, totalPages: 2 };
        transport.get.mockResolvedValueOnce({ data: page });
        transport.patch.mockResolvedValueOnce({ data: { success: true, data: page.data[0] } });

        await expect(adminTenantUsersAPI.list('tenant-1', { page: 2, pageSize: 25, search: 'Ada' })).resolves.toEqual(page);
        await expect(adminTenantUsersAPI.updateAccess('tenant-1', 'tenant-user-1', { action: 'SUSPEND', reason: 'Security review' })).resolves.toEqual({ success: true, data: page.data[0] });
        expect(transport.get).toHaveBeenCalledWith('/admin/tenants/tenant-1/users', { params: { page: 2, pageSize: 25, search: 'Ada' } });
        expect(transport.patch).toHaveBeenLastCalledWith('/admin/tenants/tenant-1/users/tenant-user-1/access', { action: 'SUSPEND', reason: 'Security review' });
    });
});

describe('remaining platform control-plane adapters', () => {
    it('keeps the typed API wrappers connected to their authenticated HTTP methods', async () => {
        const envelope = { data: { data: {} } };
        transport.get.mockResolvedValue(envelope);
        transport.post.mockResolvedValue(envelope);
        transport.patch.mockResolvedValue(envelope);
        transport.delete.mockResolvedValue(envelope);

        await adminAuthAPI.passwordLogin('admin@example.com', 'password', 'turnstile');
        await adminAuthAPI.verifyTotp('challenge', '123456', true);
        await adminAuthAPI.verifyRecoveryChallenge('challenge', 'recovery');
        await adminAuthAPI.verifyPasskey('login', {} as never);
        await adminAuthAPI.loginWithRecovery('admin@example.com', 'password', 'recovery');
        await adminAuthAPI.refreshSession();
        await adminAuthAPI.logout();
        await adminAuthAPI.logoutAll();
        await adminAuthAPI.me();

        await adminSecurityAPI.listPasskeys();
        await adminSecurityAPI.deletePasskey('credential-1');
        await adminSecurityAPI.listSessions();
        await adminSecurityAPI.revokeSession('session-1');
        await adminSecurityAPI.regenerateRecoveryCodes();
        await adminSecurityAPI.stepUpTotp('123456');

        await analyticsAPI.getOverview();
        await analyticsAPI.getUsers('7d');
        await analyticsAPI.getUserDetails('user-1');
        await analyticsAPI.getWorks('30d');
        await analyticsAPI.getFeedback(2, 25);
        await analyticsAPI.getActivityLogs({ limit: 20 });
        await analyticsAPI.getAiUsage('90d');
        await analyticsAPI.getSystemHealth();
        await analyticsAPI.getCompanyUsers('company-1');
        await adminActivityAPI.list({ companyId: 'company-1', pageSize: 25 });
        await adminUsageAPI.overview({ companyId: 'company-1' });
        await adminUsageAPI.thresholds('company-1');
        await adminUsageAPI.createThreshold({ name: 'threshold' });
        await adminUsageAPI.alerts({ status: 'OPEN' });
        await adminUsageAPI.acknowledgeAlert('alert-1');
        await adminUsageAPI.notifyAlert('alert-1', { title: 'Usage', message: 'Threshold exceeded', userId: 'user-1' });
        await adminAiUsageAPI.overview({ companyId: 'company-1' });
        await adminAiUsageAPI.quotas('company-1');
        await adminAiUsageAPI.saveQuota({ companyId: 'company-1', hardStop: true });
        await adminSupportAPI.list({ status: 'OPEN' });
        await adminSupportAPI.get('thread-1');
        await adminSupportAPI.reply('thread-1', 'Reply');
        await adminSupportAPI.updateStatus('thread-1', 'CLOSED');
        await tenantsAPI.getAll({ page: 2, pageSize: 25 });
        await tenantsAPI.getById('company-1');
        await tenantsAPI.create({ name: 'Northwind', subdomain: '', billingEmail: '', plan: 'basic' });
        await tenantsAPI.update('company-1', { name: 'Northwind Updated' });
        await tenantsAPI.suspend('company-1', 'Review');
        await tenantsAPI.activate('company-1');
        await tenantsAPI.impersonate('company-1', { confirmPassword: 'password', reason: 'Ticket 42' });
        await tenantsAPI.addDomain('company-1', 'ops.example.com');
        await tenantsAPI.removeDomain('company-1', 'domain-1');
        await tenantsAPI.verifyDomain('company-1', 'domain-1');
        await auditLogsAPI.getAll({ page: 2, action: 'TENANT_UPDATE' });
        await adminUsersAPI.list();
        await adminUsersAPI.create({ email: 'operator@example.com', name: 'Operator', password: 'StrongPassword123', role: 'PLATFORM_SUPPORT' });
        await adminUsersAPI.update('admin-1', { isActive: false });
        await adminUsersAPI.resetPassword('admin-1', 'AnotherStrong123');
        await adminUsersAPI.deactivate('admin-1');

        expect(transport.post).toHaveBeenCalledWith('/auth/admin/login', { email: 'admin@example.com', password: 'password', turnstileToken: 'turnstile' });
        expect(transport.get).toHaveBeenCalledWith('/admin/analytics/users', { params: { period: '7d' } });
        expect(transport.post).toHaveBeenCalledWith('/admin/usage/alerts/alert-1/notify', { title: 'Usage', message: 'Threshold exceeded', userId: 'user-1' });
        expect(transport.post).toHaveBeenCalledWith('/admin/tenants', { name: 'Northwind', plan: 'basic' });
        expect(transport.delete).toHaveBeenCalledWith('/admin/users/admin-1');
    });

    it('calls the operator inbox, error-report and release endpoints', async () => {
        transport.get.mockResolvedValue({ data: { data: [] } });
        transport.patch.mockResolvedValue({ data: {} });

        await adminSupportAPI.summary();
        await adminSupportAPI.updateFeedbackStatus('feedback-1', 'RESOLVED');
        await analyticsAPI.getFeedback(1, 25, { companyId: 'company-1', status: 'NEW' });
        await adminErrorsAPI.summary();
        await adminErrorsAPI.groups({ source: 'browser', days: 7, limit: 50 });
        await adminErrorsAPI.get('error-1');

        expect(transport.get).toHaveBeenCalledWith('/admin/support/summary');
        expect(transport.patch).toHaveBeenCalledWith('/admin/support/feedback/feedback-1', { status: 'RESOLVED' });
        expect(transport.get).toHaveBeenCalledWith('/admin/analytics/feedback', { params: { page: 1, limit: 25, companyId: 'company-1', status: 'NEW' } });
        expect(transport.get).toHaveBeenCalledWith('/admin/errors/summary');
        expect(transport.get).toHaveBeenCalledWith('/admin/errors/groups', { params: { source: 'browser', days: 7, limit: 50 } });
        expect(transport.get).toHaveBeenCalledWith('/admin/errors/error-1');

        // Support threads come one page at a time; a missing pagination block means no next page.
        transport.get.mockResolvedValueOnce({ data: { data: [{ id: 'thread-1' }], pagination: { page: 2, pageSize: 50, hasMore: true } } });
        await expect(adminSupportAPI.list({ status: 'OPEN', page: 2 })).resolves.toEqual({ threads: [{ id: 'thread-1' }], hasMore: true });
        expect(transport.get).toHaveBeenLastCalledWith('/admin/support/threads', { params: { status: 'OPEN', page: 2 } });
        transport.get.mockResolvedValueOnce({ data: { data: [] } });
        await expect(adminSupportAPI.list()).resolves.toEqual({ threads: [], hasMore: false });

        // A degraded (503) detailed health still carries the release, so it is read, not thrown.
        transport.get.mockResolvedValueOnce({ data: { status: 'degraded', release: { sha: 'a'.repeat(40), builtAt: null } } });
        await expect(adminReleaseAPI.backend()).resolves.toEqual({ sha: 'a'.repeat(40), builtAt: null });
        const [path, options] = transport.get.mock.calls[transport.get.mock.calls.length - 1] as [string, { validateStatus: (status: number) => boolean }];
        expect(path).toBe('/health/detailed');
        expect([200, 503, 401, 500].map(options.validateStatus)).toEqual([true, true, false, false]);
        transport.get.mockResolvedValueOnce({ data: {} });
        await expect(adminReleaseAPI.backend()).resolves.toEqual({ sha: null, builtAt: null });
    });
});

describe('admin step-up redirect', () => {
    it('sends a stale-step-up admin to login with the reason and the interrupted path', async () => {
        const assign = vi.fn();
        vi.stubGlobal('location', { ...window.location, pathname: '/admin/tenants/tenant-1', assign });
        try {
            await expect(rejectResponse({
                config: { url: '/admin/tenants/tenant-1/suspend' },
                response: { status: 403, data: { error: { code: 'ADMIN_STEP_UP_REQUIRED' } } },
            })).rejects.toBeDefined();
            expect(assign).toHaveBeenCalledWith('/admin/login?reason=step-up&next=%2Fadmin%2Ftenants%2Ftenant-1');
        } finally {
            vi.unstubAllGlobals();
        }
    });

    describe('in-place authenticator step-up', () => {
        const stepUpRequired = (config: Record<string, unknown> = { url: '/admin/tenants/tenant-1/suspend', headers: {} }) => ({
            config,
            response: { status: 403, data: { error: { code: 'ADMIN_STEP_UP_REQUIRED' } } },
        });
        let assign: ReturnType<typeof vi.fn>;
        let unregister: (() => void) | undefined;

        beforeEach(() => {
            assign = vi.fn();
            vi.stubGlobal('location', { ...window.location, pathname: '/admin/tenants/tenant-1', assign });
            useAdminStore.getState().adminLogin('session-token', { id: 'admin-1' } as AdminUser, { authLevel: 'PASSWORD_TOTP' });
        });

        afterEach(() => {
            unregister?.();
            unregister = undefined;
            vi.unstubAllGlobals();
            useAdminStore.getState().adminLogout();
        });

        it('asks for a code and re-sends the blocked request with the token the server returned', async () => {
            const prompt = vi.fn(async () => {
                useAdminStore.getState().adminSyncSession({ adminToken: 'stepped-up-token' });
                return true;
            });
            unregister = registerAdminStepUpPrompt(prompt);
            transport.mockResolvedValueOnce({ data: { success: true } });

            await expect(rejectResponse(stepUpRequired())).resolves.toEqual({ data: { success: true } });

            expect(prompt).toHaveBeenCalledTimes(1);
            expect(transport).toHaveBeenCalledWith(expect.objectContaining({
                url: '/admin/tenants/tenant-1/suspend',
                _stepUpRetry: true,
                headers: { Authorization: 'Bearer stepped-up-token' },
            }));
            expect(useAdminStore.getState().isAdminAuthenticated).toBe(true);
            expect(assign).not.toHaveBeenCalled();
        });

        it('does not prompt again when the re-sent request is still refused, so there is no loop', async () => {
            const prompt = vi.fn(async () => true);
            unregister = registerAdminStepUpPrompt(prompt);

            await expect(rejectResponse(stepUpRequired({ url: '/admin/tenants/tenant-1/suspend', _stepUpRetry: true }))).rejects.toBeDefined();

            expect(prompt).not.toHaveBeenCalled();
            expect(transport).not.toHaveBeenCalled();
            expect(assign).toHaveBeenCalledWith('/admin/login?reason=step-up&next=%2Fadmin%2Ftenants%2Ftenant-1');
        });

        it('keeps the session and drops the action when the admin cancels', async () => {
            unregister = registerAdminStepUpPrompt(async () => false);

            await expect(rejectResponse(stepUpRequired())).rejects.toBeDefined();

            expect(transport).not.toHaveBeenCalled();
            expect(useAdminStore.getState().adminToken).toBe('session-token');
            expect(assign).not.toHaveBeenCalled();
        });

        it('shares one prompt between concurrent blocked requests', async () => {
            let confirm: (value: boolean) => void = () => undefined;
            const prompt = vi.fn(() => new Promise<boolean>((resolve) => { confirm = resolve; }));
            unregister = registerAdminStepUpPrompt(prompt);
            transport.mockResolvedValue({ data: { success: true } });

            const first = rejectResponse(stepUpRequired());
            const second = rejectResponse(stepUpRequired({ url: '/admin/tenants/tenant-2/suspend', headers: {} }));
            confirm(true);
            await Promise.all([first, second]);

            expect(prompt).toHaveBeenCalledTimes(1);
            expect(transport).toHaveBeenCalledTimes(2);
        });

        it('still signs out to the passkey login when the session is not an authenticator session', async () => {
            const prompt = vi.fn(async () => true);
            unregister = registerAdminStepUpPrompt(prompt);
            useAdminStore.getState().adminSyncSession({ adminAuthLevel: 'PASSWORD_WEBAUTHN' });

            await expect(rejectResponse(stepUpRequired())).rejects.toBeDefined();

            expect(prompt).not.toHaveBeenCalled();
            expect(assign).toHaveBeenCalledWith('/admin/login?reason=step-up&next=%2Fadmin%2Ftenants%2Ftenant-1');
        });

        it.each(['/auth/admin/totp/step-up', '/auth/admin/totp/enable', '/auth/admin/recovery-codes/regenerate'])(
            'signs out without a refresh or retry when %s answers that the session was ended',
            async (url) => {
                await expect(rejectResponse({
                    config: { url, headers: { Authorization: 'Bearer session-token' } },
                    response: { status: 401, data: { error: { code: 'ADMIN_MFA_SESSION_ENDED' } } },
                })).rejects.toBeDefined();

                expect(transport.post).not.toHaveBeenCalled();
                expect(transport).not.toHaveBeenCalled();
                expect(useAdminStore.getState().isAdminAuthenticated).toBe(false);
                expect(useAdminStore.getState().adminToken).toBeNull();
                expect(assign).toHaveBeenCalledTimes(1);
                expect(assign).toHaveBeenCalledWith('/admin/login?reason=mfa-session-ended&next=%2Fadmin%2Ftenants%2Ftenant-1');
            },
        );

        it.each([
            [429, { error: { code: 'ADMIN_MFA_RATE_LIMITED' }, retryAfterMs: 23 * 60 * 60_000 }],
            [503, { error: { code: 'ADMIN_AUTH_UNAVAILABLE' } }],
        ])('keeps the session when the step-up call answers %i', async (status, data) => {
            await expect(rejectResponse({
                config: { url: '/auth/admin/totp/step-up', headers: {} },
                response: { status, data },
            })).rejects.toBeDefined();

            expect(transport.post).not.toHaveBeenCalled();
            expect(transport).not.toHaveBeenCalled();
            expect(useAdminStore.getState().adminToken).toBe('session-token');
            expect(assign).not.toHaveBeenCalled();
        });

        it('leaves a wrong code to the prompt: no refresh, no sign-out, no retry', async () => {
            await expect(rejectResponse({
                config: { url: '/auth/admin/totp/step-up', headers: {} },
                response: { status: 401, data: { error: { code: 'ADMIN_TOTP_INVALID' } } },
            })).rejects.toBeDefined();

            expect(transport.post).not.toHaveBeenCalled();
            expect(transport).not.toHaveBeenCalled();
            expect(useAdminStore.getState().isAdminAuthenticated).toBe(true);
            expect(assign).not.toHaveBeenCalled();
        });
    });

    it('switches to the security-only layout when MFA enrollment is incomplete', async () => {
        useAdminStore.getState().adminSyncSession({ isRecoveryRestricted: false });
        await expect(rejectResponse({
            config: { url: '/admin/analytics/overview' },
            response: { status: 403, data: { error: { code: 'ADMIN_MFA_ENROLLMENT_REQUIRED' } } },
        })).rejects.toBeDefined();
        expect(useAdminStore.getState().isRecoveryRestricted).toBe(true);
    });

    it('accepts only admin paths as the post-login destination', () => {
        expect(safeAdminReturnPath('/admin/tenants/tenant-1')).toBe('/admin/tenants/tenant-1');
        expect(safeAdminReturnPath('/admin')).toBe('/admin');
        expect(safeAdminReturnPath('//evil.example/admin')).toBeNull();
        expect(safeAdminReturnPath('https://evil.example/admin')).toBeNull();
        expect(safeAdminReturnPath('/administrator')).toBeNull();
        expect(safeAdminReturnPath('/admin/login')).toBeNull();
        expect(safeAdminReturnPath(null)).toBeNull();
    });
});
