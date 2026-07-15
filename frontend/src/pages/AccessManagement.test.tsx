import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const { mockTenantAccessAPI, mockToast } = vi.hoisted(() => ({
    mockTenantAccessAPI: {
        getAll: vi.fn(),
        create: vi.fn(),
        changeRole: vi.fn(),
        changeState: vi.fn(),
        resetPassword: vi.fn(),
        resendConfirmation: vi.fn(),
    },
    mockToast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('../services/api', () => ({ tenantAccessAPI: mockTenantAccessAPI }));
vi.mock('react-hot-toast', () => ({ default: mockToast }));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Facility', facilities: 'Facilities' }),
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallback?: string | { defaultValue?: string }) => ({
            'accessManagement.title': 'Access Management',
            'accessManagement.subtitle': 'Manage tenant account access',
            'accessManagement.create': 'Create user',
            'accessManagement.accessRole': 'Access role',
            'accessManagement.operationalRank': 'Operational rank',
            'accessManagement.status': 'Status',
            'accessManagement.actions': 'Actions',
            'accessManagement.pending': 'Pending',
            'accessManagement.approve': 'Approve',
            'accessManagement.resetPassword': 'Reset password',
            'accessManagement.resendConfirmation': 'Resend confirmation',
            'accessManagement.noUsers': 'No tenant users',
            'accessManagement.loadError': 'Could not load tenant access',
            'roles.TECHNICIAN': 'Technician',
            'roles.VIEWER': 'Viewer',
            'common.retry': 'Retry',
        } as Record<string, string>)[key]
            ?? (typeof fallback === 'string' ? fallback : fallback?.defaultValue)
            ?? key,
    }),
}));

import AccessManagement, { isAccessConflict } from './AccessManagement';
import { useAuthStore, type User } from '../store/authStore';
import { getSidebarItemsForSector } from '../config/sidebarRegistry';
import { buildPaletteCommands } from '../lib/paletteCommands';
import { CAPABILITY_KEYS, type CapabilityMap } from '../config/capabilityRegistry';

const accessUser = {
    id: 'user-2',
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    accessRole: 'TECHNICIAN' as const,
    operationalRank: { id: 'rank-1', name: 'Maintenance Lead' },
    status: 'PENDING' as const,
    isActive: true,
    emailVerified: false,
    twoFactorEnabled: false,
    lastActiveAt: null,
    version: 'v-1',
    allowedActions: ['CHANGE_ROLE', 'APPROVE', 'RESEND_CONFIRMATION'] as const,
    assignableRoles: ['TECHNICIAN', 'VIEWER'] as const,
    denialReasons: {},
};

function makeUser(role: User['role']): User {
    return {
        id: 'actor-1',
        email: 'actor@example.com',
        name: 'Actor',
        role,
        companyId: 'company-1',
        companyName: 'Neryth',
        rank: role === 'MANAGER'
            ? {
                id: 'rank-manager',
                name: 'Personnel Manager',
                level: 2,
                canApprove: false,
                canManagePersonnel: true,
            }
            : null,
    };
}

function capabilitiesFor(role: User['role']): CapabilityMap {
    const capabilities = Object.fromEntries(Object.values(CAPABILITY_KEYS).map((key) => [key, false])) as CapabilityMap;
    if (role === 'ADMIN') {
        Object.values(CAPABILITY_KEYS).forEach((key) => { capabilities[key] = true; });
    } else if (role === 'SUPER_ADMIN') {
        capabilities[CAPABILITY_KEYS.SETTINGS_MANAGE] = true;
        capabilities[CAPABILITY_KEYS.PERSONNEL_OPERATIONAL_MANAGE] = true;
    }
    return capabilities;
}

function renderPage(role: User['role'] = 'ADMIN') {
    const client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    useAuthStore.setState({
        token: 'token',
        refreshToken: 'refresh',
        isAuthenticated: true,
        user: makeUser(role),
    });
    return render(
        <QueryClientProvider client={client}>
            <MemoryRouter
                initialEntries={['/access-management']}
                future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
            >
                <Routes>
                    <Route path="/access-management" element={<AccessManagement />} />
                    <Route path="/" element={<div data-testid="home-route">Home</div>} />
                </Routes>
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

describe('Access Management', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockTenantAccessAPI.getAll.mockResolvedValue({ data: [accessUser] });
        useAuthStore.setState({
            token: null,
            refreshToken: null,
            isAuthenticated: false,
            user: null,
            sessionEpoch: 0,
        });
    });

    it('renders server-provided role/rank data and only allowed row actions', async () => {
        renderPage('ADMIN');

        expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
        expect(screen.getByText('ada@example.com')).toBeInTheDocument();
        expect(screen.getByText('Access role')).toBeInTheDocument();
        expect(screen.getByText('Operational rank')).toBeInTheDocument();
        expect(screen.getByText('Maintenance Lead')).toBeInTheDocument();
        expect(screen.getByRole('combobox', { name: /access role/i })).toHaveValue('TECHNICIAN');
        expect(screen.getByRole('option', { name: 'Viewer' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: /super admin/i })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Approve Ada Lovelace' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Resend confirmation Ada Lovelace' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Reset password Ada Lovelace' })).not.toBeInTheDocument();
    });

    it.each(['MANAGER', 'SUPER_ADMIN', 'TECHNICIAN', 'VIEWER', 'REQUESTER'] as const)(
        'redirects %s away from the tenant access surface', async (role) => {
            renderPage(role);

            await waitFor(() => expect(screen.getByTestId('home-route')).toBeInTheDocument());
            expect(mockTenantAccessAPI.getAll).not.toHaveBeenCalled();
        },
    );

    it('shows the access-management item only to an exact tenant ADMIN', () => {
        const adminIds = getSidebarItemsForSector('DEFAULT', 'MANAGEMENT', makeUser('ADMIN'), {
            capabilities: capabilitiesFor('ADMIN'), facilityId: null, slaEnabled: false,
        })
            .map((item) => item.id);
        const managerIds = getSidebarItemsForSector('DEFAULT', 'MANAGEMENT', makeUser('MANAGER'), {
            capabilities: capabilitiesFor('MANAGER'), facilityId: null, slaEnabled: false,
        })
            .map((item) => item.id);
        const superAdminIds = getSidebarItemsForSector('DEFAULT', 'MANAGEMENT', makeUser('SUPER_ADMIN'), {
            capabilities: capabilitiesFor('SUPER_ADMIN'), facilityId: null, slaEnabled: false,
        })
            .map((item) => item.id);

        expect(adminIds).toContain('access-management');
        expect(managerIds).not.toContain('access-management');
        expect(superAdminIds).not.toContain('access-management');
    });

    it('does not expose the access-management command to non-admin users', () => {
        const term = {
            dashboard: 'Dashboard', workOrders: 'Work Orders', maintenance: 'Maintenance',
            fleet: 'Fleet', facilities: 'Facilities', inventory: 'Inventory', suppliers: 'Suppliers',
            manuals: 'Manuals', personnel: 'Personnel', settings: 'Settings',
        } as never;
        const translate = (key: string, fallback?: string) => fallback ?? key;

        const adminCommands = buildPaletteCommands(term, translate, false, capabilitiesFor('ADMIN'));
        const managerCommands = buildPaletteCommands(term, translate, false, capabilitiesFor('MANAGER'));

        expect(adminCommands.map((command) => command.id)).toContain('access-management');
        expect(managerCommands.map((command) => command.id)).not.toContain('access-management');
    });

    it('sends the observed version for role changes and never performs a client-side role guess', async () => {
        mockTenantAccessAPI.changeRole.mockResolvedValue({ data: accessUser });
        renderPage('ADMIN');

        const roleSelect = await screen.findByRole('combobox', { name: /access role ada lovelace/i });
        fireEvent.change(roleSelect, { target: { value: 'VIEWER' } });

        await waitFor(() => expect(mockTenantAccessAPI.changeRole).toHaveBeenCalledWith('user-2', {
            accessRole: 'VIEWER',
            expectedVersion: 'v-1',
        }));
    });

    it('invalidates the list and keeps the server value after a stale-version 409', async () => {
        mockTenantAccessAPI.changeRole.mockRejectedValue({
            response: { status: 409, data: { error: { code: 'STALE_VERSION', message: 'stale' } } },
        });
        renderPage('ADMIN');

        const roleSelect = await screen.findByRole('combobox', { name: /access role ada lovelace/i });
        fireEvent.change(roleSelect, { target: { value: 'VIEWER' } });

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(
            'This account changed. The latest data has been loaded.',
        ));
        await waitFor(() => expect(mockTenantAccessAPI.getAll).toHaveBeenCalledTimes(2));
        expect(screen.getByRole('combobox', { name: /access role ada lovelace/i })).toHaveValue('TECHNICIAN');
    });

    it('creates a user from the dedicated account-lifecycle surface', async () => {
        mockTenantAccessAPI.create.mockResolvedValue({ data: accessUser });
        renderPage('ADMIN');

        fireEvent.click(await screen.findByRole('button', { name: 'Create user' }));
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Grace Hopper' } });
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'grace@example.com' } });
        fireEvent.submit(screen.getByRole('dialog').querySelector('form') as HTMLFormElement);

        await waitFor(() => expect(mockTenantAccessAPI.create.mock.calls[0]?.[0]).toEqual({
            name: 'Grace Hopper',
            email: 'grace@example.com',
            accessRole: 'TECHNICIAN',
        }));
    });

    it('classifies stale-version and authorization-epoch conflicts without treating arbitrary errors as conflicts', () => {
        expect(isAccessConflict({ response: { status: 409 } })).toBe(true);
        expect(isAccessConflict({ response: { data: { error: { code: 'STALE_VERSION' } } } })).toBe(true);
        expect(isAccessConflict({ response: { data: { error: { code: 'AUTHORIZATION_CHANGED' } } } })).toBe(true);
        expect(isAccessConflict({ response: { data: { error: 'stale' } } })).toBe(false);
        expect(isAccessConflict(new Error('network'))).toBe(false);
    });

    it('covers loading and retryable server error states', async () => {
        let resolveUsers!: (value: { data: typeof accessUser[] }) => void;
        mockTenantAccessAPI.getAll.mockReturnValueOnce(new Promise((resolve) => { resolveUsers = resolve; }));
        const first = renderPage('ADMIN');
        expect(screen.getByRole('status')).toHaveTextContent('Loading tenant access...');
        resolveUsers({ data: [accessUser] });
        expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
        first.unmount();

        mockTenantAccessAPI.getAll.mockRejectedValueOnce(new Error('server down'));
        const view = renderPage('ADMIN');
        expect(await screen.findByRole('alert')).toHaveTextContent('Could not load tenant access');
        mockTenantAccessAPI.getAll.mockResolvedValueOnce({ data: [accessUser] });
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        await waitFor(() => expect(mockTenantAccessAPI.getAll).toHaveBeenCalled());
        view.unmount();
    });

    it('executes every server-authorized account action and renders inactive security state', async () => {
        const fullUser = {
            ...accessUser,
            accessRole: 'MANAGER' as const,
            assignableRoles: [] as const,
            status: 'ACTIVE' as const,
            isActive: false,
            emailVerified: true,
            twoFactorEnabled: true,
            lastActiveAt: '2026-07-15T08:00:00.000Z',
            allowedActions: ['ACTIVATE', 'APPROVE', 'RESTORE', 'RESET_PASSWORD', 'RESEND_CONFIRMATION'] as const,
            denialReasons: {},
        };
        mockTenantAccessAPI.getAll.mockResolvedValue({ data: [fullUser] });
        mockTenantAccessAPI.changeState.mockResolvedValue({ data: fullUser });
        mockTenantAccessAPI.resetPassword.mockResolvedValue({ data: fullUser });
        mockTenantAccessAPI.resendConfirmation.mockResolvedValue({ data: fullUser });
        renderPage('ADMIN');

        expect(await screen.findByText('Email verified')).toBeInTheDocument();
        expect(screen.getByText('2FA enabled')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Activate' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Approve Ada Lovelace' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Restore' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Reset password Ada Lovelace' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Resend confirmation Ada Lovelace' })).toBeInTheDocument();
        expect(screen.queryByRole('combobox', { name: /access role/i })).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Activate' }));
        await waitFor(() => expect(mockTenantAccessAPI.changeState).toHaveBeenCalledWith('user-2', { action: 'ACTIVATE', expectedVersion: 'v-1' }));
        fireEvent.click(screen.getByRole('button', { name: 'Approve Ada Lovelace' }));
        await waitFor(() => expect(mockTenantAccessAPI.changeState).toHaveBeenCalledWith('user-2', { action: 'APPROVE', expectedVersion: 'v-1' }));
        fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
        await waitFor(() => expect(mockTenantAccessAPI.changeState).toHaveBeenCalledWith('user-2', { action: 'RESTORE', expectedVersion: 'v-1' }));
        fireEvent.click(screen.getByRole('button', { name: 'Reset password Ada Lovelace' }));
        await waitFor(() => expect(mockTenantAccessAPI.resetPassword).toHaveBeenCalledWith('user-2', 'v-1'));
        fireEvent.click(screen.getByRole('button', { name: 'Resend confirmation Ada Lovelace' }));
        await waitFor(() => expect(mockTenantAccessAPI.resendConfirmation).toHaveBeenCalledWith('user-2', 'v-1'));
    });

    it('surfaces non-conflict mutation errors and supports cancelling account creation', async () => {
        mockTenantAccessAPI.changeState.mockRejectedValue({ response: { status: 500, data: { error: { message: 'Service unavailable' } } } });
        renderPage('ADMIN');
        fireEvent.click(await screen.findByRole('button', { name: 'Approve Ada Lovelace' }));
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Service unavailable'));

        fireEvent.click(screen.getByRole('button', { name: 'Create user' }));
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
});
