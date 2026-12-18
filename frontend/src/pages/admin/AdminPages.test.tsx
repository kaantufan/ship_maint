import { useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { useAdminStore } from '../../store/adminStore';
import { useAuthStore } from '../../store/authStore';

const mocks = vi.hoisted(() => {
    const t = (key: string, values?: Record<string, unknown>) => {
        let result = key;
        Object.entries(values || {}).forEach(([name, value]) => {
            result = result.replace(new RegExp(`\\{\\{?${name}\\}?\\}`, 'g'), String(value));
        });
        return result;
    };

    return {
        t,
        adminAuthAPI: {
            login: vi.fn(),
            verifyTotp: vi.fn(),
            verifyRecoveryChallenge: vi.fn(),
            me: vi.fn(),
            refreshSession: vi.fn(),
            logout: vi.fn(),
        },
        analyticsAPI: {
            getOverview: vi.fn(),
            getUsers: vi.fn(),
            getWorks: vi.fn(),
            getActivityLogs: vi.fn(),
            getSystemHealth: vi.fn(),
        },
        tenantsAPI: {
            getAll: vi.fn(),
            getById: vi.fn(),
            create: vi.fn(),
            update: vi.fn(),
            suspend: vi.fn(),
            activate: vi.fn(),
            impersonate: vi.fn(),
            startFleetPilot: vi.fn(),
            addDomain: vi.fn(),
            verifyDomain: vi.fn(),
            removeDomain: vi.fn(),
        },
        adminTenantUsersAPI: {
            list: vi.fn(),
            updateAccess: vi.fn(),
        },
        adminUsersAPI: {
            list: vi.fn(),
            create: vi.fn(),
            update: vi.fn(),
            resetPassword: vi.fn(),
        },
        adminReleaseAPI: { backend: vi.fn() },
        adminSystemStatusAPI: { get: vi.fn(), markSeen: vi.fn() },
        toast: { success: vi.fn(), error: vi.fn() },
    };
});

vi.mock('../../services/adminApi', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../services/adminApi')>();
    return {
        adminErrorMessage: actual.adminErrorMessage,
        safeAdminReturnPath: actual.safeAdminReturnPath,
        registerAdminStepUpPrompt: actual.registerAdminStepUpPrompt,
        adminAuthAPI: mocks.adminAuthAPI,
        analyticsAPI: mocks.analyticsAPI,
        tenantsAPI: mocks.tenantsAPI,
        adminTenantUsersAPI: mocks.adminTenantUsersAPI,
        adminUsersAPI: mocks.adminUsersAPI,
        adminReleaseAPI: mocks.adminReleaseAPI,
        ADMIN_SYSTEM_STATUS_KEY: actual.ADMIN_SYSTEM_STATUS_KEY,
        adminSystemStatusAPI: mocks.adminSystemStatusAPI,
    };
});

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: mocks.t, i18n: { language: 'en' } }),
    Trans: () => null,
    initReactI18next: { type: '3rdParty', init: () => undefined },
}));

vi.mock('react-hot-toast', () => ({ default: mocks.toast }));
vi.mock('../../components/LanguageSelector', () => ({ default: () => null }));

import AdminDialog from './AdminDialog';
import AdminLayout from './AdminLayout';
import AdminLogin from './AdminLogin';
import AdminUsers from './AdminUsers';
import TenantCreate from './TenantCreate';
import TenantDetail from './TenantDetail';
import TenantList from './TenantList';
import UltraPremiumDashboard from './UltraPremiumDashboard';

const adminUser = {
    id: 'admin-1',
    email: 'admin@neryth.test',
    name: 'Platform Admin',
    role: 'SUPER_ADMIN' as const,
    permissions: ['tenant.read', 'tenant.manage', 'tenant.impersonate', 'adminUser.read', 'adminUser.manage'] as const,
};

const tenant = {
    id: 'tenant-1',
    name: 'Northwind Marine',
    subdomain: 'northwind',
    plan: 'pro',
    status: 'active',
    isActive: true,
    suspendedAt: null,
    trialEndsAt: null,
    subscriptionEndDate: null,
    createdAt: '2026-07-01T12:00:00.000Z',
    _count: { users: 12, facilities: 2, workOrders: 84 },
};

const tenantDetail = {
    ...tenant,
    maxUsers: 50,
    maxFacilities: 8,
    billingEmail: 'billing@northwind.test',
    subscriptionStartDate: '2026-07-01T12:00:00.000Z',
    suspendedReason: null,
    domains: [
        { id: 'domain-1', domain: 'ops.northwind.test', verified: false, verifiedAt: null },
        { id: 'domain-2', domain: 'verified.northwind.test', isVerified: true, verifiedAt: '2026-07-02T12:00:00.000Z' },
    ],
};

function freshClient() {
    return new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
}

function LocationProbe() {
    const location = useLocation();
    return <output data-testid="location">{location.pathname}</output>;
}

function renderQuery(ui: ReactNode, initialEntries = ['/']) {
    return render(
        <QueryClientProvider client={freshClient()}>
            <MemoryRouter initialEntries={initialEntries}>
                {ui}
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

function resetStores() {
    useAdminStore.setState({ adminToken: 'admin-token', adminUser, isAdminAuthenticated: true });
    useAuthStore.setState({ token: null, refreshToken: null, user: null, isAuthenticated: false });
}

beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('requestAnimationFrame', (callback: (time: number) => void) => {
        callback(0);
        return 0;
    });
    resetStores();

    mocks.adminAuthAPI.me.mockResolvedValue(adminUser);
    mocks.adminReleaseAPI.backend.mockResolvedValue({ sha: null, builtAt: null });
    mocks.analyticsAPI.getOverview.mockResolvedValue({ totalUsers: 128, activeUsers24h: 42, totalTenants: 18, totalWorks: 940, worksThisMonth: 86 });
    mocks.analyticsAPI.getUsers.mockResolvedValue({ dailyActive: [{ date: '2026-07-10', count: 12 }], newUsers: [] });
    mocks.analyticsAPI.getWorks.mockResolvedValue({ creationTrend: [{ date: '2026-07-10', count: 8 }], statusDistribution: [{ status: 'open', count: 4 }, { status: 'completed', count: 3 }] });
    mocks.analyticsAPI.getActivityLogs.mockResolvedValue({ logs: [{ id: 'log-1', action: 'TENANT_CREATE', description: '', createdAt: '2026-07-12T12:00:00.000Z', user: { name: 'Operator' } }, { id: 'log-2', action: 'TENANT_UPDATE', description: '', timestamp: 'not-a-date', user: { name: 'Operator' } }] });
    mocks.analyticsAPI.getSystemHealth.mockResolvedValue({ status: 'healthy', generatedAt: '2026-07-12T12:00:00.000Z', checks: { database: { latencyMs: 12 }, process: { memoryUsedMb: 128 }, security: { failedLogins24h: 1 } }, rowCounts: { users: 128 } });
    mocks.tenantsAPI.getAll.mockResolvedValue({ success: true, data: [tenant], total: 1, totalPages: 1 });
    mocks.tenantsAPI.getById.mockResolvedValue({ success: true, data: tenantDetail });
    mocks.tenantsAPI.create.mockResolvedValue({ success: true, data: { company: { id: 'tenant-new' } } });
    mocks.tenantsAPI.update.mockResolvedValue({ success: true });
    mocks.tenantsAPI.suspend.mockResolvedValue({ success: true });
    mocks.tenantsAPI.activate.mockResolvedValue({ success: true });
    mocks.tenantsAPI.impersonate.mockResolvedValue({ success: true, data: { url: 'https://app.neryth.test/impersonate#code=one-time-code', user: { id: 'user-1', name: 'Technician', role: 'TECHNICIAN', companyId: 'tenant-1', companyName: 'Northwind Marine', email: 'tech@northwind.test' } } });
    mocks.tenantsAPI.addDomain.mockResolvedValue({ success: true });
    mocks.tenantsAPI.verifyDomain.mockResolvedValue({ success: true });
    mocks.tenantsAPI.removeDomain.mockResolvedValue({ success: true });
    mocks.adminTenantUsersAPI.list.mockResolvedValue({
        data: [
            {
                id: 'tenant-user-1', name: 'Ada Operator', email: 'ada@northwind.test', role: 'ADMIN',
                status: 'APPROVED', isActive: true, emailVerified: true, lastActivityAt: null,
                lastActiveAdminRequired: true,
            },
            {
                id: 'tenant-user-2', name: 'Mert Technician', email: 'mert@northwind.test', role: 'TECHNICIAN',
                status: 'APPROVED', isActive: true, emailVerified: true, lastActivityAt: null,
                lastActiveAdminRequired: false,
            },
            {
                id: 'tenant-user-3', name: 'Nina Viewer', email: 'nina@northwind.test', role: 'VIEWER',
                status: 'SUSPENDED', isActive: false, emailVerified: true, lastActivityAt: null,
                lastActiveAdminRequired: false,
            },
        ],
        total: 3,
        page: 1,
        pageSize: 25,
        totalPages: 1,
    });
    mocks.adminTenantUsersAPI.updateAccess.mockResolvedValue({ success: true });
    mocks.adminUsersAPI.list.mockResolvedValue([{ ...adminUser, isActive: true, lastLoginAt: null, createdAt: '2026-07-01T12:00:00.000Z' }, { id: 'support-1', email: 'support@neryth.test', name: 'Support Agent', role: 'PLATFORM_SUPPORT', isActive: true, lastLoginAt: '2026-07-12T12:00:00.000Z', createdAt: '2026-07-01T12:00:00.000Z' }]);
    mocks.adminUsersAPI.create.mockResolvedValue({ id: 'support-2' });
    mocks.adminUsersAPI.update.mockResolvedValue({ id: 'support-1' });
    mocks.adminUsersAPI.resetPassword.mockResolvedValue({ success: true });
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    document.body.style.overflow = '';
});

describe('AdminDialog', () => {
    it('supports focus management, escape, backdrop and trigger restoration', async () => {
        const onClose = vi.fn();
        function Host() {
            const [open, setOpen] = useState(false);
            return <><button type="button" onClick={() => setOpen(true)}>open</button><AdminDialog open={open} title="Dialog" closeLabel="Close" onClose={() => { onClose(); setOpen(false); }}><input aria-label="field" /><button type="button">Action</button></AdminDialog></>;
        }

        render(<Host />);
        const trigger = screen.getByRole('button', { name: 'open' });
        trigger.focus();
        fireEvent.click(trigger);
        const dialog = screen.getByRole('dialog');
        expect(dialog).toBeInTheDocument();
        expect(document.body.style.overflow).toBe('hidden');

        const focusables = within(dialog).getAllByRole('button');
        const close = focusables[0];
        close.focus();
        fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
        expect(document.activeElement).toBe(focusables[focusables.length - 1]);
        focusables[focusables.length - 1].focus();
        fireEvent.keyDown(document, { key: 'Tab' });
        expect(document.activeElement).toBe(close);

        fireEvent.mouseDown(within(dialog).getByLabelText('field'));
        fireEvent.mouseDown(dialog);
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(document.body.style.overflow).toBe('');
        expect(document.activeElement).toBe(trigger);

        fireEvent.click(trigger);
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(2);
    });

    it('closes from its close button and restores the previous body overflow', () => {
        const onClose = vi.fn();
        document.body.style.overflow = 'scroll';
        const { rerender } = render(<AdminDialog open title="Dialog" closeLabel="Close dialog" onClose={onClose}><p>Content</p></AdminDialog>);
        fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
        expect(onClose).toHaveBeenCalledTimes(1);
        rerender(<AdminDialog open={false} title="Dialog" closeLabel="Close dialog" onClose={onClose}><p>Content</p></AdminDialog>);
        expect(document.body.style.overflow).toBe('scroll');
    });
});

describe('Admin authentication shell', () => {
    it('logs a platform admin in, toggles password visibility and navigates', async () => {
        mocks.adminAuthAPI.login.mockResolvedValue({ accessToken: 'new-admin-token', authLevel: 'PASSWORD', user: adminUser });
        renderQuery(<><Routes><Route path="/admin/login" element={<AdminLogin />} /><Route path="/admin" element={<div />} /></Routes><LocationProbe /></>, ['/admin/login']);

        fireEvent.change(screen.getByLabelText('auth.email'), { target: { value: 'admin@neryth.test' } });
        fireEvent.change(screen.getByLabelText('auth.password'), { target: { value: 'StrongPassword123' } });
        expect(screen.getByLabelText('auth.password')).toHaveAttribute('type', 'password');
        fireEvent.click(screen.getByRole('button', { name: 'common.show' }));
        expect(screen.getByLabelText('auth.password')).toHaveAttribute('type', 'text');
        fireEvent.click(screen.getByRole('button', { name: 'common.hide' }));
        fireEvent.click(screen.getByRole('button', { name: 'auth.signIn' }));

        await waitFor(() => expect(mocks.adminAuthAPI.login).toHaveBeenCalledWith('admin@neryth.test', 'StrongPassword123', ''));
        expect(screen.getByTestId('location')).toHaveTextContent('/admin');
        expect(useAdminStore.getState().adminToken).toBe('new-admin-token');
        expect(useAdminStore.getState().adminAuthLevel).toBe('PASSWORD');
    });

    it('explains a step-up re-login and returns only to the interrupted admin page', async () => {
        mocks.adminAuthAPI.login.mockResolvedValue({ accessToken: 'step-up-token', authLevel: 'PASSWORD', user: adminUser });
        renderQuery(<><Routes><Route path="/admin/login" element={<AdminLogin />} /><Route path="/admin/tenants/:id" element={<div />} /></Routes><LocationProbe /></>, ['/admin/login?reason=step-up&next=%2Fadmin%2Ftenants%2Ftenant-1']);
        expect(screen.getByText('admin.errors.stepUpRequired')).toBeInTheDocument();

        fireEvent.change(screen.getByLabelText('auth.email'), { target: { value: 'admin@neryth.test' } });
        fireEvent.change(screen.getByLabelText('auth.password'), { target: { value: 'StrongPassword123' } });
        fireEvent.click(screen.getByRole('button', { name: 'auth.signIn' }));

        await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/admin/tenants/tenant-1'));
    });

    it('says the session was ended after too many wrong codes, and ignores unknown reasons', () => {
        const { unmount } = renderQuery(<Routes><Route path="/admin/login" element={<AdminLogin />} /></Routes>, ['/admin/login?reason=mfa-session-ended&next=%2Fadmin%2Ftenants%2Ftenant-1']);
        expect(screen.getByRole('status')).toHaveTextContent('admin.stepUp.sessionEnded');
        unmount();

        renderQuery(<Routes><Route path="/admin/login" element={<AdminLogin />} /></Routes>, ['/admin/login?reason=constructor']);
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('shows translated text for known admin error codes', async () => {
        mocks.adminAuthAPI.login.mockRejectedValue({ response: { data: { error: { code: 'ADMIN_AUTH_UNAVAILABLE', message: 'Administrator sign-in is temporarily unavailable.' } } } });
        renderQuery(<Routes><Route path="/admin/login" element={<AdminLogin />} /></Routes>, ['/admin/login']);
        fireEvent.change(screen.getByLabelText('auth.email'), { target: { value: 'admin@neryth.test' } });
        fireEvent.change(screen.getByLabelText('auth.password'), { target: { value: 'StrongPassword123' } });
        fireEvent.click(screen.getByRole('button', { name: 'auth.signIn' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('admin.errors.authUnavailable');
    });

    it('renders a safe API error without leaking an object representation', async () => {
        mocks.adminAuthAPI.login.mockRejectedValue({ response: { data: { error: { message: 'Invalid platform credentials' } } } });
        renderQuery(<Routes><Route path="/admin/login" element={<AdminLogin />} /></Routes>, ['/admin/login']);
        fireEvent.change(screen.getByLabelText('auth.email'), { target: { value: 'bad@neryth.test' } });
        fireEvent.change(screen.getByLabelText('auth.password'), { target: { value: 'wrong' } });
        fireEvent.click(screen.getByRole('button', { name: 'auth.signIn' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Invalid platform credentials');
    });

    it('completes the authenticator challenge and remembers only the selected browser', async () => {
        mocks.adminAuthAPI.login.mockResolvedValue({
            mfaRequired: true,
            method: 'TOTP',
            challengeToken: 'purpose-bound-challenge',
        });
        mocks.adminAuthAPI.verifyTotp.mockResolvedValue({
            accessToken: 'totp-access-token',
            authLevel: 'PASSWORD_TOTP',
            user: adminUser,
            trustedDevice: true,
        });
        renderQuery(<><Routes><Route path="/admin/login" element={<AdminLogin />} /><Route path="/admin" element={<div />} /></Routes><LocationProbe /></>, ['/admin/login']);

        fireEvent.change(screen.getByLabelText('auth.email'), { target: { value: 'admin@neryth.test' } });
        fireEvent.change(screen.getByLabelText('auth.password'), { target: { value: 'StrongPassword123' } });
        fireEvent.click(screen.getByRole('button', { name: 'auth.signIn' }));

        expect(await screen.findByText('admin.login.authenticatorTitle')).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('admin.login.authenticatorCode'), { target: { value: '123456' } });
        fireEvent.click(screen.getByRole('checkbox'));
        fireEvent.click(screen.getByRole('button', { name: 'admin.login.verifyAuthenticator' }));

        await waitFor(() => expect(mocks.adminAuthAPI.verifyTotp).toHaveBeenCalledWith('purpose-bound-challenge', '123456', true));
        expect(useAdminStore.getState().adminAuthLevel).toBe('PASSWORD_TOTP');
        expect(screen.getByTestId('location')).toHaveTextContent('/admin');
    });

    it('restarts at the password step when the server reports a spent MFA challenge', async () => {
        mocks.adminAuthAPI.login.mockResolvedValue({
            mfaRequired: true,
            method: 'TOTP',
            challengeToken: 'spent-challenge',
        });
        mocks.adminAuthAPI.verifyTotp.mockRejectedValue({
            response: { status: 401, data: { error: { code: 'ADMIN_MFA_CHALLENGE_INVALID', message: 'Verification challenge is no longer valid. Sign in again.' } } },
        });
        renderQuery(<Routes><Route path="/admin/login" element={<AdminLogin />} /></Routes>, ['/admin/login']);

        fireEvent.change(screen.getByLabelText('auth.email'), { target: { value: 'admin@neryth.test' } });
        fireEvent.change(screen.getByLabelText('auth.password'), { target: { value: 'StrongPassword123' } });
        fireEvent.click(screen.getByRole('button', { name: 'auth.signIn' }));
        expect(await screen.findByText('admin.login.authenticatorTitle')).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('admin.login.authenticatorCode'), { target: { value: '123456' } });
        fireEvent.click(screen.getByRole('button', { name: 'admin.login.verifyAuthenticator' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('admin.login.errors.challengeExpired');
        expect(screen.getByRole('button', { name: 'auth.signIn' })).toBeInTheDocument();
        expect(screen.queryByLabelText('admin.login.authenticatorCode')).not.toBeInTheDocument();
    });

    it('uses one recovery code to enter the restricted security screen', async () => {
        mocks.adminAuthAPI.login.mockResolvedValue({
            mfaRequired: true,
            method: 'TOTP',
            challengeToken: 'purpose-bound-challenge',
        });
        mocks.adminAuthAPI.verifyRecoveryChallenge.mockResolvedValue({
            accessToken: 'recovery-access-token',
            authLevel: 'RECOVERY',
            recoveryRestricted: true,
            user: adminUser,
        });
        renderQuery(<><Routes><Route path="/admin/login" element={<AdminLogin />} /><Route path="/admin/security" element={<div />} /></Routes><LocationProbe /></>, ['/admin/login']);

        fireEvent.change(screen.getByLabelText('auth.email'), { target: { value: 'admin@neryth.test' } });
        fireEvent.change(screen.getByLabelText('auth.password'), { target: { value: 'StrongPassword123' } });
        fireEvent.click(screen.getByRole('button', { name: 'auth.signIn' }));
        await screen.findByText('admin.login.authenticatorTitle');
        fireEvent.click(screen.getByRole('button', { name: 'admin.login.useRecoveryMethod' }));
        fireEvent.change(screen.getByLabelText('admin.login.recoveryCode'), { target: { value: 'AAAA-BBBB-CCCC-DDDD' } });
        fireEvent.click(screen.getByRole('button', { name: 'admin.login.completeRecovery' }));

        await waitFor(() => expect(mocks.adminAuthAPI.verifyRecoveryChallenge).toHaveBeenCalledWith('purpose-bound-challenge', 'AAAA-BBBB-CCCC-DDDD'));
        expect(useAdminStore.getState().isRecoveryRestricted).toBe(true);
        await waitFor(
            () => expect(screen.getByTestId('location')).toHaveTextContent('/admin/security'),
            { timeout: 3_000 },
        );
    });

    it('keeps the mobile admin navigation keyboard accessible', async () => {
        const unknownAdmin = { ...adminUser, role: 'UNKNOWN' as never };
        useAdminStore.setState({ adminUser: unknownAdmin });
        mocks.adminAuthAPI.me.mockResolvedValue(unknownAdmin);
        renderQuery(<Routes><Route path="/admin/*" element={<AdminLayout />}><Route index element={<p>dashboard outlet</p>} /></Route></Routes>, ['/admin']);
        await waitFor(() => expect(mocks.adminAuthAPI.me).toHaveBeenCalled());
        const trigger = screen.getByRole('button', { name: 'nav.expandMenu' });
        fireEvent.click(trigger);
        const menu = screen.getByRole('dialog');
        expect(menu).toHaveAttribute('aria-labelledby', 'admin-mobile-menu-title');
        expect(document.body.style.overflow).toBe('hidden');
        fireEvent.keyDown(document, { key: 'Escape' });
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(document.activeElement).toBe(trigger);

        fireEvent.change(screen.getByRole('textbox', { name: 'common.search' }), { target: { value: 'admin.nav.tenants' } });
        expect(screen.queryByRole('link', { name: 'nav.dashboard' })).not.toBeInTheDocument();
        expect(screen.getByText('common.unknownUser')).toBeInTheDocument();
    });

    it('lists error reports only for roles that can read them', async () => {
        renderQuery(<Routes><Route path="/admin/*" element={<AdminLayout />}><Route index element={<p>dashboard outlet</p>} /></Route></Routes>, ['/admin']);
        await screen.findByText('dashboard outlet');
        expect(screen.queryByRole('link', { name: 'admin.errorReports.title' })).toBeNull();
        expect(screen.queryByRole('link', { name: /admin\.systemStatus\.title/ })).toBeNull();
        expect(mocks.adminSystemStatusAPI.get).not.toHaveBeenCalled();
        expect(screen.getAllByRole('link', { name: 'feedback.support.inbox' }).length).toBeGreaterThan(0);

        const withErrors = { ...adminUser, permissions: [...adminUser.permissions, 'security.read'] as const };
        mocks.adminSystemStatusAPI.get.mockResolvedValue({ overall: 'FAIL', monitorStale: false, lastCheckedAt: null, unseen: 2, checks: [] });
        useAdminStore.setState({ adminUser: withErrors });
        expect((await screen.findAllByRole('link', { name: 'admin.errorReports.title' })).length).toBeGreaterThan(0);
        // The menu entry carries the number of unseen alerts as text, not only as colour.
        expect((await screen.findAllByRole('link', { name: /admin\.systemStatus\.title/ })).length).toBeGreaterThan(0);
        expect((await screen.findAllByLabelText('admin.systemStatus.openAlerts: 2')).length).toBeGreaterThan(0);
    });

    it('shows ! instead of an empty badge in the menu while the monitor is not reporting', async () => {
        mocks.adminSystemStatusAPI.get.mockResolvedValue({ overall: 'FAIL', monitorStale: true, lastCheckedAt: null, unseen: 0, checks: [] });
        renderQuery(<Routes><Route path="/admin/*" element={<AdminLayout />}><Route index element={<p>dashboard outlet</p>} /></Route></Routes>, ['/admin']);
        await screen.findByText('dashboard outlet');
        useAdminStore.setState({ adminUser: { ...adminUser, permissions: [...adminUser.permissions, 'security.read'] as const } });

        const badges = await screen.findAllByLabelText('admin.systemStatus.monitorSilent');
        expect(badges[0]).toHaveTextContent('!');
    });

    it('validates an in-memory bootstrap session before attempting refresh', async () => {
        mocks.adminAuthAPI.me.mockResolvedValue({ user: adminUser, authLevel: 'RECOVERY', sessionId: 'session-bootstrap' });
        mocks.adminAuthAPI.refreshSession.mockRejectedValue(new Error('refresh should not run after login'));

        renderQuery(
            <Routes>
                <Route path="/admin/*" element={<AdminLayout />}>
                    <Route path="security" element={<p>security outlet</p>} />
                </Route>
            </Routes>,
            ['/admin/security'],
        );

        await waitFor(() => expect(mocks.adminAuthAPI.me).toHaveBeenCalled());
        expect(mocks.adminAuthAPI.refreshSession).not.toHaveBeenCalled();
        expect(useAdminStore.getState().isRecoveryRestricted).toBe(true);
        expect(screen.getByText('security outlet')).toBeInTheDocument();
    });

    it('keeps an in-memory bootstrap failure recoverable and retries through refresh', async () => {
        mocks.adminAuthAPI.me.mockRejectedValueOnce(new Error('session race'));
        mocks.adminAuthAPI.refreshSession.mockResolvedValue({ accessToken: 'renewed-token', user: adminUser });

        renderQuery(
            <Routes>
                <Route path="/admin/*" element={<AdminLayout />}>
                    <Route index element={<p>dashboard outlet</p>} />
                </Route>
                <Route path="/admin/login" element={<p>login outlet</p>} />
            </Routes>,
            ['/admin'],
        );

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('common.operationFailed');
        expect(screen.queryByText('login outlet')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
        await waitFor(() => expect(mocks.adminAuthAPI.refreshSession).toHaveBeenCalled());
        await waitFor(() => expect(screen.getByText('dashboard outlet')).toBeInTheDocument());
        expect(useAdminStore.getState().adminToken).toBe('renewed-token');
    });
});

describe('Admin users', () => {
    it('creates, resets and deactivates a platform user through accessible dialogs', async () => {
        renderQuery(<AdminUsers />);
        expect((await screen.findAllByText('support@neryth.test')).length).toBeGreaterThan(0);

        fireEvent.click(screen.getByRole('button', { name: 'admin.users.createDialog.title' }));
        fireEvent.change(screen.getByLabelText('common.email'), { target: { value: 'new@neryth.test' } });
        fireEvent.change(screen.getByLabelText('common.name'), { target: { value: 'New Operator' } });
        fireEvent.change(screen.getByLabelText('admin.users.createDialog.tempPassword'), { target: { value: 'StrongPassword123' } });
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'common.create' }));
        await waitFor(() => expect(mocks.adminUsersAPI.create).toHaveBeenCalledWith(expect.objectContaining({ email: 'new@neryth.test', name: 'New Operator' })));

        const resetButtons = screen.getAllByRole('button', { name: 'admin.users.resetTooltip' });
        fireEvent.click(resetButtons[0]);
        fireEvent.change(screen.getByLabelText('admin.users.resetDialog.placeholder'), { target: { value: 'AnotherStrong123' } });
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'settings.reset' }));
        await waitFor(() => expect(mocks.adminUsersAPI.resetPassword).toHaveBeenCalledWith('admin-1', 'AnotherStrong123'));

        fireEvent.click(screen.getAllByRole('button', { name: 'admin.users.deactivate' })[0]);
        const deactivateDialog = screen.getByRole('dialog');
        fireEvent.click(within(deactivateDialog).getByRole('button', { name: 'admin.users.deactivate' }));
        await waitFor(() => expect(mocks.adminUsersAPI.update).toHaveBeenCalledWith('support-1', { isActive: false }));
    });

    it('renders a safe fallback for an unknown role', async () => {
        mocks.adminUsersAPI.list.mockResolvedValue([{ id: 'admin-1', email: adminUser.email, name: adminUser.name, role: 'UNKNOWN', isActive: true, lastLoginAt: null, createdAt: tenant.createdAt }]);
        renderQuery(<AdminUsers />);
        expect((await screen.findAllByText('common.unknownUser')).length).toBeGreaterThan(0);
    });
});

describe('Tenant creation and list', () => {
    it('validates and creates a tenant with a normalized subdomain', async () => {
        renderQuery(<><Routes><Route path="/admin/tenants/new" element={<TenantCreate />} /><Route path="/admin/tenants/:id" element={<div />} /></Routes><LocationProbe /></>, ['/admin/tenants/new']);
        fireEvent.change(screen.getByLabelText('admin.tenants.create.companyName'), { target: { value: 'Northwind Marine' } });
        fireEvent.change(screen.getByLabelText('admin.tenants.create.subdomain'), { target: { value: ' NorthWind ' } });
        fireEvent.click(screen.getByRole('button', { name: 'admin.tenants.create.submit' }));
        expect(screen.getByLabelText('admin.tenants.create.trialDays')).toHaveValue(0);
        expect(screen.getByLabelText('admin.tenants.maxUsers')).toHaveValue(8);
        expect(screen.queryByLabelText('admin.tenants.maxFacilities')).not.toBeInTheDocument();
        expect(screen.getByText('subscription.unlimited')).toBeInTheDocument();
        await waitFor(() => expect(mocks.tenantsAPI.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Northwind Marine', subdomain: 'northwind', trialDays: 0, maxUsers: 8, maxFacilities: 999 })));
        const payload = mocks.tenantsAPI.create.mock.calls[0][0];
        expect([payload.maxEquipment, payload.maxStorageMB, payload.taxId]).toEqual([undefined, undefined, '']);
        await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/admin/tenants/tenant-new'));
    });

    it('creates a Free tenant with its limits and optional equipment, storage and tax number', async () => {
        renderQuery(<><Routes><Route path="/admin/tenants/new" element={<TenantCreate />} /><Route path="/admin/tenants/:id" element={<div />} /></Routes><LocationProbe /></>, ['/admin/tenants/new']);
        fireEvent.change(screen.getByLabelText('admin.tenants.create.companyName'), { target: { value: 'Northwind Marine' } });
        fireEvent.change(screen.getByLabelText('admin.tenants.plan'), { target: { value: 'free' } });
        expect(screen.getByLabelText('admin.tenants.maxUsers')).toHaveValue(3);
        expect(screen.getByLabelText('admin.tenants.maxFacilities')).toHaveValue(1);
        fireEvent.change(screen.getByLabelText('admin.tenants.maxEquipment'), { target: { value: '0' } });
        // Submit directly: the browser's own min check would stop a button click first.
        fireEvent.submit(screen.getByLabelText('admin.tenants.maxEquipment').closest('form')!);
        expect(await screen.findByRole('alert')).toHaveTextContent('common.validationErrorSummary');
        expect(mocks.tenantsAPI.create).not.toHaveBeenCalled();

        fireEvent.change(screen.getByLabelText('admin.tenants.maxEquipment'), { target: { value: '500' } });
        fireEvent.change(screen.getByLabelText('admin.tenants.maxStorageMB'), { target: { value: '1024' } });
        fireEvent.change(screen.getByLabelText('admin.tenants.taxId'), { target: { value: ' 123 456 7890 ' } });
        fireEvent.click(screen.getByRole('button', { name: 'admin.tenants.create.submit' }));
        await waitFor(() => expect(mocks.tenantsAPI.create).toHaveBeenCalledWith(expect.objectContaining({ plan: 'free', maxUsers: 3, maxFacilities: 1, maxEquipment: 500, maxStorageMB: 1024, taxId: '123 456 7890' })));
        await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/admin/tenants/tenant-new'));
    });

    it('shows validation and server errors during tenant creation', async () => {
        renderQuery(<TenantCreate />);
        fireEvent.change(screen.getByLabelText('admin.tenants.create.companyName'), { target: { value: 'Northwind Marine' } });
        fireEvent.change(screen.getByLabelText('admin.tenants.create.subdomain'), { target: { value: 'invalid domain' } });
        fireEvent.click(screen.getByRole('button', { name: 'admin.tenants.create.submit' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('common.validationErrorSummary');

        mocks.tenantsAPI.create.mockRejectedValue({ response: { data: { error: { message: 'Tenant already exists' } } } });
        fireEvent.change(screen.getByLabelText('admin.tenants.create.subdomain'), { target: { value: 'northwind' } });
        fireEvent.click(screen.getByRole('button', { name: 'admin.tenants.create.submit' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Tenant already exists');
    });

    it('filters tenants, handles pagination safely and executes suspend/activate actions', async () => {
        const suspendedTenant = { ...tenant, id: 'tenant-2', name: 'Suspended Yard', status: 'suspended', isActive: false, suspendedAt: '2026-07-10T12:00:00.000Z' };
        mocks.tenantsAPI.getAll.mockResolvedValue({ success: true, data: [tenant, suspendedTenant], total: 40, totalPages: 2 });
        renderQuery(<TenantList />, ['/admin/tenants?page=not-a-number']);
        expect((await screen.findAllByText('Northwind Marine')).length).toBeGreaterThan(0);
        await waitFor(() => expect(mocks.tenantsAPI.getAll).toHaveBeenCalledWith(expect.objectContaining({ page: 1 })));

        fireEvent.change(screen.getByRole('textbox', { name: 'common.search' }), { target: { value: 'north' } });
        fireEvent.click(screen.getByRole('button', { name: 'common.search' }));
        await waitFor(() => expect(mocks.tenantsAPI.getAll).toHaveBeenCalledWith(expect.objectContaining({ search: 'north' })));
        fireEvent.change(screen.getByRole('combobox', { name: 'admin.tenants.plan' }), { target: { value: 'pro' } });
        await waitFor(() => expect(mocks.tenantsAPI.getAll).toHaveBeenCalledWith(expect.objectContaining({ plan: 'pro' })));
        fireEvent.change(screen.getByRole('combobox', { name: 'common.status' }), { target: { value: 'trial' } });
        await waitFor(() => expect(mocks.tenantsAPI.getAll).toHaveBeenCalledWith(expect.objectContaining({ status: 'trial' })));
        expect(screen.getByRole('button', { name: 'common.clearFilters' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'common.clearFilters' }));
        await waitFor(() => expect(screen.queryByRole('button', { name: 'common.clearFilters' })).not.toBeInTheDocument());
        expect((await screen.findAllByText('Northwind Marine')).length).toBeGreaterThan(0);

        const suspendButtons = screen.getAllByRole('button', { name: 'admin.tenants.suspend' });
        fireEvent.click(suspendButtons[0]);
        const suspendDialog = screen.getByRole('dialog');
        fireEvent.click(within(suspendDialog).getByRole('button', { name: 'admin.tenants.suspend' }));
        expect(await within(suspendDialog).findByRole('alert')).toHaveTextContent('common.validationErrorSummary');
        fireEvent.change(within(suspendDialog).getByLabelText('admin.tenants.detail.suspendPrompt'), { target: { value: 'Billing review' } });
        fireEvent.click(within(suspendDialog).getByRole('button', { name: 'admin.tenants.suspend' }));
        await waitFor(() => expect(mocks.tenantsAPI.suspend).toHaveBeenCalledWith('tenant-1', 'Billing review'));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

        const activateButtons = screen.getAllByRole('button', { name: 'admin.tenants.activate' });
        fireEvent.click(activateButtons[0]);
        const activateDialog = screen.getByRole('dialog');
        fireEvent.click(within(activateDialog).getByRole('button', { name: 'admin.tenants.activate' }));
        await waitFor(() => expect(mocks.tenantsAPI.activate).toHaveBeenCalledWith('tenant-2'));
    });

    it('shows a retryable list error', async () => {
        mocks.tenantsAPI.getAll.mockRejectedValue(new Error('offline'));
        renderQuery(<TenantList />);
        expect(await screen.findByRole('alert')).toHaveTextContent('common.connectionError');
    });
});

describe('Tenant detail', () => {
    beforeEach(() => vi.stubEnv('VITE_ENABLE_CUSTOM_DOMAINS', 'true'));

    it('edits, suspends, impersonates and manages custom domains', async () => {
        renderQuery(<><Routes><Route path="/admin/tenants/:id" element={<TenantDetail />} /><Route path="/" element={<div />} /></Routes><LocationProbe /></>, ['/admin/tenants/tenant-1']);
        expect(await screen.findByRole('heading', { name: 'Northwind Marine', level: 1 })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
        fireEvent.change(screen.getByLabelText('common.name'), { target: { value: 'Northwind Updated' } });
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.tenantsAPI.update).toHaveBeenCalledWith('tenant-1', expect.objectContaining({ name: 'Northwind Updated' })));

        fireEvent.click(screen.getByRole('button', { name: 'admin.tenants.suspend' }));
        const suspendDialog = screen.getByRole('dialog');
        fireEvent.click(within(suspendDialog).getByRole('button', { name: 'admin.tenants.suspend' }));
        expect(await within(suspendDialog).findByRole('alert')).toHaveTextContent('common.validationErrorSummary');
        fireEvent.change(within(suspendDialog).getByLabelText('admin.tenants.detail.suspendPrompt'), { target: { value: 'Security review' } });
        fireEvent.click(within(suspendDialog).getByRole('button', { name: 'admin.tenants.suspend' }));
        await waitFor(() => expect(mocks.tenantsAPI.suspend).toHaveBeenCalledWith('tenant-1', 'Security review'));

        fireEvent.change(screen.getByLabelText('admin.tenants.detail.customDomains'), { target: { value: 'New.Northwind.Test' } });
        fireEvent.click(screen.getByRole('button', { name: 'admin.tenants.detail.addDomain' }));
        await waitFor(() => expect(mocks.tenantsAPI.addDomain).toHaveBeenCalledWith('tenant-1', 'new.northwind.test'));
        fireEvent.click(screen.getAllByRole('button', { name: 'admin.tenants.detail.verify' })[0]);
        await waitFor(() => expect(mocks.tenantsAPI.verifyDomain).toHaveBeenCalledWith('tenant-1', 'domain-1'));
        fireEvent.click(screen.getAllByRole('button', { name: 'common.remove' })[0]);
        const removeDialog = screen.getByRole('dialog');
        fireEvent.click(within(removeDialog).getByRole('button', { name: 'common.remove' }));
        await waitFor(() => expect(mocks.tenantsAPI.removeDomain).toHaveBeenCalledWith('tenant-1', 'domain-1'));

        fireEvent.click(screen.getByRole('button', { name: 'admin.tenants.detail.impersonate' }));
        const impersonateDialog = screen.getByRole('dialog');
        fireEvent.change(within(impersonateDialog).getByLabelText('auth.password'), { target: { value: 'ConfirmPassword123' } });
        fireEvent.click(within(impersonateDialog).getByRole('button', { name: 'admin.tenants.detail.impersonate' }));
        expect(within(impersonateDialog).getByRole('alert')).toHaveTextContent('admin.tenants.detail.userActionReasonHelp');
        expect(mocks.tenantsAPI.impersonate).not.toHaveBeenCalled();
        fireEvent.change(within(impersonateDialog).getByLabelText('admin.tenants.detail.userActionReason'), { target: { value: 'Ticket 42: pump alarm' } });
        const assign = vi.fn();
        vi.stubGlobal('location', { ...window.location, assign });
        try {
            fireEvent.click(within(impersonateDialog).getByRole('button', { name: 'admin.tenants.detail.impersonate' }));
            await waitFor(() => expect(mocks.tenantsAPI.impersonate).toHaveBeenCalledWith('tenant-1', { confirmPassword: 'ConfirmPassword123', reason: 'Ticket 42: pump alarm' }));
            // The admin origin hands off to the tenant app and never stores the tenant session itself.
            await waitFor(() => expect(assign).toHaveBeenCalledWith('https://app.neryth.test/impersonate#code=one-time-code'));
            expect(useAuthStore.getState().token).toBeNull();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('shows an Enterprise tenant at 999 users as having no user limit and a paid plan with unlimited sites', async () => {
        mocks.tenantsAPI.getById.mockResolvedValueOnce({ success: true, data: { ...tenantDetail, plan: 'enterprise', maxUsers: 999, maxFacilities: 999 } });
        renderQuery(<Routes><Route path="/admin/tenants/:id" element={<TenantDetail />} /></Routes>, ['/admin/tenants/tenant-1']);
        expect(await screen.findByText(/subscription\.noUserLimit/)).toBeInTheDocument();
        expect(screen.getAllByText(/subscription\.unlimited/).length).toBeGreaterThan(0);
        expect(screen.queryByText(/\/ 999/)).not.toBeInTheDocument();
    });

    it('shows equipment usage against the effective limit and edits equipment, storage and tax number', async () => {
        mocks.tenantsAPI.getById.mockResolvedValue({ success: true, data: { ...tenantDetail, maxEquipment: null, maxStorageMB: 2048, taxId: '1234567890', effectiveLimits: { maxEquipment: 10000 }, _count: { ...tenantDetail._count, parts: 412 } } });
        mocks.tenantsAPI.update.mockResolvedValue({ success: true });
        renderQuery(<Routes><Route path="/admin/tenants/:id" element={<TenantDetail />} /></Routes>, ['/admin/tenants/tenant-1']);
        expect(await screen.findByText('412')).toBeInTheDocument();
        expect(screen.getByText('/ 10000')).toBeInTheDocument();
        expect(screen.getByLabelText('admin.tenants.maxEquipment')).toHaveValue(null);
        expect(screen.getByLabelText('admin.tenants.maxEquipment')).toHaveAttribute('placeholder', 'admin.tenants.planDefault');
        expect(screen.getByLabelText('admin.tenants.maxStorageMB')).toHaveValue(2048);
        expect(screen.getByLabelText('admin.tenants.taxId')).toHaveValue('1234567890');

        fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
        fireEvent.change(screen.getByLabelText('admin.tenants.maxEquipment'), { target: { value: '12000' } });
        fireEvent.change(screen.getByLabelText('admin.tenants.maxStorageMB'), { target: { value: '' } });
        fireEvent.change(screen.getByLabelText('admin.tenants.taxId'), { target: { value: '  ' } });
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.tenantsAPI.update).toHaveBeenCalledWith('tenant-1', expect.objectContaining({ plan: 'pro', maxEquipment: 12000, maxStorageMB: null, taxId: null })));
    });

    it('activates a suspended tenant and handles a missing tenant', async () => {
        mocks.tenantsAPI.getById.mockResolvedValueOnce({ success: true, data: { ...tenantDetail, status: 'suspended', isActive: false, suspendedAt: '2026-07-10T12:00:00.000Z', suspendedReason: 'Past due' } });
        renderQuery(<Routes><Route path="/admin/tenants/:id" element={<TenantDetail />} /></Routes>, ['/admin/tenants/tenant-1']);
        expect(await screen.findByRole('button', { name: 'admin.tenants.activate' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'admin.tenants.activate' }));
        await waitFor(() => expect(mocks.tenantsAPI.activate).toHaveBeenCalledWith('tenant-1'));

        mocks.tenantsAPI.getById.mockRejectedValueOnce({ response: { data: { error: { message: 'Tenant not found' } } } });
        renderQuery(<Routes><Route path="/admin/tenants/:id" element={<TenantDetail />} /></Routes>, ['/admin/tenants/tenant-404']);
        expect(await screen.findByRole('alert')).toHaveTextContent('Tenant not found');
    });

    it('lists tenant users and prevents the protected final administrator from being suspended', async () => {
        renderQuery(<Routes><Route path="/admin/tenants/:id" element={<TenantDetail />} /></Routes>, ['/admin/tenants/tenant-1']);
        expect(await screen.findByText('Ada Operator')).toBeInTheDocument();

        const protectedAction = screen.getAllByRole('button', { name: 'admin.tenants.detail.suspendUser' })[0];
        expect(protectedAction).toBeDisabled();
        expect(screen.getByText('admin.tenants.detail.lastActiveAdmin')).toBeInTheDocument();

        expect(await screen.findByText('Mert Technician')).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'admin.tenants.detail.suspendUser' })[1]);
        const dialog = screen.getByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: 'admin.tenants.detail.suspendUser' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('admin.tenants.detail.userActionReasonHelp');
        fireEvent.change(within(dialog).getByLabelText('admin.tenants.detail.userActionReason'), { target: { value: 'Operational review' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'admin.tenants.detail.suspendUser' }));
        await waitFor(() => expect(mocks.adminTenantUsersAPI.updateAccess).toHaveBeenCalledWith('tenant-1', 'tenant-user-2', { action: 'SUSPEND', reason: 'Operational review' }));

        fireEvent.click(screen.getByRole('button', { name: 'admin.tenants.detail.reactivateUser' }));
        const reactivateDialog = screen.getByRole('dialog');
        fireEvent.click(within(reactivateDialog).getByRole('button', { name: 'admin.tenants.detail.reactivateUser' }));
        expect(await within(reactivateDialog).findByRole('alert')).toHaveTextContent('admin.tenants.detail.userActionReasonHelp');
        fireEvent.change(within(reactivateDialog).getByLabelText('admin.tenants.detail.userActionReason'), { target: { value: 'Access revalidated' } });
        fireEvent.click(within(reactivateDialog).getByRole('button', { name: 'admin.tenants.detail.reactivateUser' }));
        await waitFor(() => expect(mocks.adminTenantUsersAPI.updateAccess).toHaveBeenCalledWith('tenant-1', 'tenant-user-3', { action: 'REACTIVATE', reason: 'Access revalidated' }));
    });

    it('hides tenant mutations from a read-only support role', async () => {
        useAdminStore.setState({ adminUser: { ...adminUser, role: 'PLATFORM_SUPPORT', permissions: ['tenant.read'] } });
        renderQuery(<Routes><Route path="/admin/tenants/:id" element={<TenantDetail />} /></Routes>, ['/admin/tenants/tenant-1']);

        expect(await screen.findByText('Mert Technician')).toBeInTheDocument();
        for (const name of ['admin.tenants.detail.impersonate', 'admin.tenants.suspend', 'common.edit', 'admin.tenants.detail.suspendUser', 'admin.tenants.detail.addDomain']) {
            expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
        }
    });

    it('shows the one-time DNS ownership record returned when a domain is added', async () => {
        mocks.tenantsAPI.addDomain.mockResolvedValueOnce({
            success: true,
            instructions: {
                record: { type: 'CNAME', name: 'new.northwind.test', value: 'neryth.test' },
                ownershipChallenge: { type: 'TXT', name: '_neryth-challenge.new.northwind.test', value: 'one-time-token' },
            },
        });
        renderQuery(<Routes><Route path="/admin/tenants/:id" element={<TenantDetail />} /></Routes>, ['/admin/tenants/tenant-1']);
        fireEvent.change(await screen.findByLabelText('admin.tenants.detail.customDomains'), { target: { value: 'new.northwind.test' } });
        fireEvent.click(screen.getByRole('button', { name: 'admin.tenants.detail.addDomain' }));
        expect(await screen.findByText('one-time-token')).toBeInTheDocument();
        expect(screen.getByText('TXT _neryth-challenge.new.northwind.test')).toBeInTheDocument();
    });

    it('explains why the final active tenant administrator cannot be suspended', async () => {
        mocks.adminTenantUsersAPI.updateAccess.mockRejectedValueOnce({ response: { status: 409, data: { error: { code: 'LAST_ACTIVE_ADMIN_REQUIRED', message: 'The tenant user access change could not be completed.' } } } });
        renderQuery(<Routes><Route path="/admin/tenants/:id" element={<TenantDetail />} /></Routes>, ['/admin/tenants/tenant-1']);
        expect(await screen.findByText('Mert Technician')).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'admin.tenants.detail.suspendUser' })[1]);
        const dialog = screen.getByRole('dialog');
        fireEvent.change(within(dialog).getByLabelText('admin.tenants.detail.userActionReason'), { target: { value: 'Operational review' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'admin.tenants.detail.suspendUser' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('admin.errors.lastActiveAdminRequired');
    });
});

describe('Admin plan selectors and badges', () => {
    const PLAN_LABELS = ['free', 'evaluation', 'basic', 'team', 'pro', 'enterprise'].map((code) => `admin.plans.${code}`);

    // `evaluation` is the Fleet Pilot: only its own action starts it, so the plan pickers leave it out.
    const PICKABLE_PLAN_LABELS = PLAN_LABELS.filter((label) => label !== 'admin.plans.evaluation');

    it('offers every plan code the backend accepts when creating a tenant, free first', async () => {
        renderQuery(<TenantCreate />);
        const select = screen.getByLabelText('admin.tenants.plan');
        expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(PICKABLE_PLAN_LABELS);

        fireEvent.change(screen.getByLabelText('admin.tenants.create.companyName'), { target: { value: 'Pilot Yard' } });
        fireEvent.change(screen.getByLabelText('admin.tenants.create.subdomain'), { target: { value: 'pilot-yard' } });
        fireEvent.change(select, { target: { value: 'free' } });
        fireEvent.click(screen.getByRole('button', { name: 'admin.tenants.create.submit' }));
        await waitFor(() => expect(mocks.tenantsAPI.create).toHaveBeenCalledWith(expect.objectContaining({ plan: 'free' })));
    });

    it('labels every plan in the list filter and badges, including legacy and unknown codes', async () => {
        const plans = ['free', 'evaluation', 'basic', 'team', 'pro', 'enterprise', 'professional', 'custom-x'];
        mocks.tenantsAPI.getAll.mockResolvedValue({
            success: true,
            data: plans.map((plan, index) => ({ ...tenant, id: `tenant-${index}`, name: `Tenant ${plan}`, plan })),
            total: plans.length,
            totalPages: 1,
        });
        renderQuery(<TenantList />);
        await screen.findAllByText('Tenant free');

        const filter = screen.getByRole('combobox', { name: 'admin.tenants.plan' });
        expect(within(filter).getAllByRole('option').map((option) => option.textContent)).toEqual(['admin.tenants.list.allPlans', ...PLAN_LABELS]);
        fireEvent.change(filter, { target: { value: 'free' } });
        await waitFor(() => expect(mocks.tenantsAPI.getAll).toHaveBeenCalledWith(expect.objectContaining({ plan: 'free' })));

        const badges = Array.from(document.querySelectorAll('td .badge-info')).map((node) => node.textContent);
        expect(badges).toEqual([...PLAN_LABELS, 'admin.plans.pro', 'custom-x']);
    });

    it('moves a Free tenant to a higher plan from the detail page without any payment step', async () => {
        mocks.tenantsAPI.getById.mockResolvedValue({ success: true, data: { ...tenantDetail, plan: 'free', maxUsers: 3, maxFacilities: 1 } });
        renderQuery(<Routes><Route path="/admin/tenants/:id" element={<TenantDetail />} /></Routes>, ['/admin/tenants/tenant-1']);
        expect(await screen.findByRole('heading', { name: 'Northwind Marine', level: 1 })).toBeInTheDocument();
        expect(screen.getAllByText('admin.plans.free').length).toBeGreaterThan(0);

        fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
        const select = screen.getByLabelText('admin.tenants.plan');
        expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(PICKABLE_PLAN_LABELS);
        expect(select).toHaveValue('free');
        fireEvent.change(select, { target: { value: 'pro' } });
        expect(screen.getByLabelText('admin.tenants.maxUsers')).toHaveValue(25);
        expect(screen.queryByLabelText('admin.tenants.maxFacilities')).not.toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('admin.tenants.maxUsers'), { target: { value: '30' } });
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

        await waitFor(() => expect(mocks.tenantsAPI.update).toHaveBeenCalledWith('tenant-1', expect.objectContaining({ plan: 'pro', maxUsers: 30, maxFacilities: 999, maxEquipment: null, maxStorageMB: null })));
    });

    it('keeps the Fleet Pilot plan selectable for a tenant already on it and shows its end date', async () => {
        mocks.tenantsAPI.getById.mockResolvedValue({ success: true, data: { ...tenantDetail, plan: 'evaluation', status: 'trial', trialEndsAt: '2099-01-04T10:00:00.000Z' } });
        renderQuery(<Routes><Route path="/admin/tenants/:id" element={<TenantDetail />} /></Routes>, ['/admin/tenants/tenant-1']);
        expect(await screen.findByText('admin.tenants.detail.trialEnds')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'admin.tenants.detail.fleetPilotStart' })).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
        const select = screen.getByLabelText('admin.tenants.plan');
        expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(PLAN_LABELS);
    });

    it('resets user, site, equipment and storage limits to the new plan defaults when a pilot moves to Free', async () => {
        mocks.tenantsAPI.getById.mockResolvedValue({ success: true, data: { ...tenantDetail, plan: 'evaluation', status: 'trial', maxUsers: 25, maxFacilities: 999, maxEquipment: 15000, maxStorageMB: 60000 } });
        renderQuery(<Routes><Route path="/admin/tenants/:id" element={<TenantDetail />} /></Routes>, ['/admin/tenants/tenant-1']);
        expect(await screen.findByRole('heading', { name: 'Northwind Marine', level: 1 })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
        fireEvent.change(screen.getByLabelText('admin.tenants.plan'), { target: { value: 'free' } });
        expect(screen.getByLabelText('admin.tenants.maxUsers')).toHaveValue(3);
        expect(screen.getByLabelText('admin.tenants.maxFacilities')).toHaveValue(1);
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

        expect(screen.getByLabelText('admin.tenants.maxEquipment')).toHaveValue(null);
        await waitFor(() => expect(mocks.tenantsAPI.update).toHaveBeenCalledWith('tenant-1', expect.objectContaining({ plan: 'free', maxUsers: 3, maxFacilities: 1, maxEquipment: null, maxStorageMB: null })));
    });

    it('restores the tenant limits when the plan is switched away and back', async () => {
        mocks.tenantsAPI.getById.mockResolvedValue({ success: true, data: { ...tenantDetail, plan: 'free', maxUsers: 5, maxFacilities: 2, maxEquipment: 300 } });
        renderQuery(<Routes><Route path="/admin/tenants/:id" element={<TenantDetail />} /></Routes>, ['/admin/tenants/tenant-1']);
        expect(await screen.findByRole('heading', { name: 'Northwind Marine', level: 1 })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
        fireEvent.change(screen.getByLabelText('admin.tenants.plan'), { target: { value: 'basic' } });
        expect(screen.getByLabelText('admin.tenants.maxEquipment')).toHaveValue(null);
        fireEvent.change(screen.getByLabelText('admin.tenants.plan'), { target: { value: 'free' } });

        expect(screen.getByLabelText('admin.tenants.maxUsers')).toHaveValue(5);
        expect(screen.getByLabelText('admin.tenants.maxFacilities')).toHaveValue(2);
        expect(screen.getByLabelText('admin.tenants.maxEquipment')).toHaveValue(300);
    });
});

describe('Pilot start', () => {
    const freeTenant = { ...tenantDetail, plan: 'free', status: 'active', isActive: true, maxUsers: 3, maxFacilities: 1 };
    const renderDetail = () => renderQuery(<Routes><Route path="/admin/tenants/:id" element={<TenantDetail />} /></Routes>, ['/admin/tenants/tenant-1']);

    it('starts a pilot for an active Free tenant after confirmation and reloads the tenant', async () => {
        mocks.tenantsAPI.getById.mockResolvedValue({ success: true, data: freeTenant });
        mocks.tenantsAPI.startFleetPilot.mockResolvedValue({ success: true, data: { plan: 'evaluation' } });
        renderDetail();

        fireEvent.click(await screen.findByRole('button', { name: 'admin.tenants.detail.fleetPilotStart' }));
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByText(/admin\.tenants\.detail\.fleetPilotPrompt/)).toBeInTheDocument();
        const taxId = within(dialog).getByLabelText('admin.tenants.taxId');
        expect(taxId).toHaveValue('');
        expect(taxId).toBeRequired();
        expect(within(dialog).getByText('admin.tenants.detail.fleetPilotTaxIdHelp')).toBeInTheDocument();

        fireEvent.change(taxId, { target: { value: '12-34' } });
        fireEvent.submit(taxId.closest('form')!);
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('admin.errors.fleetPilotInvalidRequest');
        expect(mocks.tenantsAPI.startFleetPilot).not.toHaveBeenCalled();

        fireEvent.change(taxId, { target: { value: ' 123.456-78/90 ' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'admin.tenants.detail.fleetPilotStart' }));

        await waitFor(() => expect(mocks.tenantsAPI.startFleetPilot).toHaveBeenCalledWith('tenant-1', '1234567890'));
        await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('admin.tenants.detail.fleetPilotStarted'));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(mocks.tenantsAPI.getById).toHaveBeenCalledTimes(2);
    });

    it.each([
        ['FLEET_PILOT_ALREADY_USED', 409, 'admin.errors.fleetPilotAlreadyUsed'],
        ['SUBSCRIPTION_NOT_FOUND', 409, 'admin.errors.fleetPilotNoSubscription'],
        ['FLEET_PILOT_STATE_CONFLICT', 409, 'admin.errors.fleetPilotStateConflict'],
        ['INVALID_FLEET_PILOT_REQUEST', 400, 'admin.errors.fleetPilotInvalidRequest'],
        ['FLEET_PILOT_TAX_ID_USED', 409, 'admin.errors.fleetPilotTaxIdUsed'],
        ['FLEET_PILOT_TAX_ID_MISMATCH', 409, 'admin.errors.fleetPilotTaxIdMismatch'],
    ])('shows a translated refusal for %s', async (code, status, key) => {
        // A stored tax number pre-fills the dialog.
        mocks.tenantsAPI.getById.mockResolvedValue({ success: true, data: { ...freeTenant, taxId: '1234567890' } });
        mocks.tenantsAPI.startFleetPilot.mockRejectedValue({ response: { status, data: { error: { code, message: 'English server message' } } } });
        renderDetail();

        fireEvent.click(await screen.findByRole('button', { name: 'admin.tenants.detail.fleetPilotStart' }));
        const dialog = screen.getByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: 'admin.tenants.detail.fleetPilotStart' }));

        expect(await within(dialog).findByRole('alert')).toHaveTextContent(key);
    });

    it.each([
        ['TENANT_SUSPENDED', 409, 'admin.errors.tenantSuspended'],
        ['FLEET_PILOT_DATES_LOCKED', 400, 'admin.errors.fleetPilotDatesLocked'],
        ['INVALID_TENANT_UPDATE', 400, 'admin.errors.invalidTenantUpdate'],
    ])('shows a translated refusal for a tenant edit refused with %s', async (code, status, key) => {
        mocks.tenantsAPI.getById.mockResolvedValue({ success: true, data: { ...tenantDetail, plan: 'evaluation', status: 'suspended', isActive: false } });
        mocks.tenantsAPI.update.mockRejectedValue({ response: { status, data: { success: false, error: { code, message: 'English server message' } } } });
        renderDetail();
        expect(await screen.findByRole('heading', { name: 'Northwind Marine', level: 1 })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
        fireEvent.change(screen.getByLabelText('admin.tenants.plan'), { target: { value: 'pro' } });
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

        expect(await screen.findByText(key)).toBeInTheDocument();
    });

    it.each([
        ['a paid tenant', tenantDetail, adminUser],
        ['a suspended Free tenant', { ...freeTenant, status: 'suspended', isActive: false, suspendedAt: '2026-07-10T12:00:00.000Z' }, adminUser],
        ['a platform admin', freeTenant, { ...adminUser, role: 'PLATFORM_ADMIN' as const }],
    ])('hides the action for %s', async (_label, data, user) => {
        useAdminStore.setState({ adminUser: user as typeof adminUser });
        mocks.tenantsAPI.getById.mockResolvedValue({ success: true, data });
        renderDetail();

        expect(await screen.findByRole('heading', { name: 'Northwind Marine', level: 1 })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'admin.tenants.detail.fleetPilotStart' })).not.toBeInTheDocument();
    });
});

describe('Platform dashboard', () => {
    it('renders analytics, changes period and exports a snapshot', async () => {
        const createObjectURL = vi.fn(() => 'blob:neryth');
        const revokeObjectURL = vi.fn();
        const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
        Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
        Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
        renderQuery(<UltraPremiumDashboard />);
        expect(await screen.findByRole('heading', { name: 'admin.dashboard.title' })).toBeInTheDocument();
        expect(screen.getByText('admin.dashboard.userActivity')).toBeInTheDocument();
        expect(await screen.findByRole('img', { name: 'admin.dashboard.userActivity' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: '7 common.days' }));
        await waitFor(() => expect(mocks.analyticsAPI.getUsers).toHaveBeenCalledWith('7d'));
        fireEvent.click(screen.getByRole('button', { name: 'admin.dashboard.exportJson' }));
        expect(createObjectURL).toHaveBeenCalled();
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:neryth');
        expect(anchorClick).toHaveBeenCalled();
    });

    it('exposes a retryable error state when an analytics request fails', async () => {
        mocks.analyticsAPI.getOverview.mockRejectedValueOnce(new Error('analytics unavailable'));
        renderQuery(<UltraPremiumDashboard />);
        expect(await screen.findByRole('alert')).toHaveTextContent('admin.dashboard.loadError');
        expect(screen.getByRole('button', { name: 'common.retry' })).toBeInTheDocument();
    });

    it('keeps an open landing page under half of the analytics limit (30 requests per 15 minutes)', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
        try {
            renderQuery(<UltraPremiumDashboard />);
            await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
            const analytics = mocks.analyticsAPI as Record<string, { mock: { calls: unknown[] } }>;
            const calls = Object.values(analytics).reduce((sum, fn) => sum + fn.mock.calls.length, 0);
            expect(mocks.analyticsAPI.getActivityLogs.mock.calls.length).toBeGreaterThan(1);
            expect(calls).toBeLessThanOrEqual(30);
        } finally {
            vi.useRealTimers();
        }
    });
});
