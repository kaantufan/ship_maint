import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

const { mockTenantAccessAPI, mockRanksAPI, mockToast } = vi.hoisted(() => ({
    mockRanksAPI: { getAll: vi.fn() },
    mockTenantAccessAPI: {
        getAll: vi.fn(),
        create: vi.fn(),
        changeRole: vi.fn(),
        changeState: vi.fn(),
        resetPassword: vi.fn(),
        resendConfirmation: vi.fn(),
        reconcileInvitation: vi.fn(),
    },
    mockToast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('../services/api', () => ({ tenantAccessAPI: mockTenantAccessAPI, ranksAPI: mockRanksAPI }));
vi.mock('react-hot-toast', () => ({ default: mockToast }));
vi.mock('../lib/format', () => ({
    formatDateTime: (value: string) => `formatted:${value}`,
}));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Facility', facilities: 'Facilities' }),
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallback?: string | { defaultValue?: string; [key: string]: unknown }) => {
            const options = typeof fallback === 'object' ? fallback : undefined;
            const value = ({
            'accessManagement.title': 'Access Management',
            'accessManagement.subtitle': 'Manage tenant account access',
            'accessManagement.create': 'Create user',
            'accessManagement.accessRole': 'Access role',
            'accessManagement.operationalRank': 'Operational rank',
            'accessManagement.noRank': 'No personnel duty assigned',
            'accessManagement.denial.lastActiveAdmin': 'Another administrator is required before this account can change role.',
            'accessManagement.denial.actionUnavailable': 'This action is not available for this account.',
            'accessManagement.status': 'Status',
            'accessManagement.actions': 'Actions',
            'accessManagement.pending': 'Pending',
            'accessManagement.approve': 'Approve',
            'accessManagement.resetPassword': 'Reset password',
            'accessManagement.resendConfirmation': 'Resend confirmation',
            'accessManagement.updatingUser': 'Updating {{name}}',
            'accessManagement.noUsers': 'No tenant users',
            'accessManagement.loadError': 'Could not load tenant access',
            'accessManagement.invitation.submittedToMailServer': 'Submitted to mail server',
            'accessManagement.invitation.nextNerythRetry': 'Next Neryth retry',
            'accessManagement.invitation.providerRetryReported': 'Provider retry reported',
            'accessManagement.invitation.providerRetryNotReported': 'Provider did not report a retry time',
            'accessManagement.invitation.noAttemptRecorded': 'No attempt recorded yet',
            'accessManagement.invitation.timestampUnavailable': 'Unavailable',
            'accessManagement.invitation.alreadyQueued': 'An invitation is already queued. Check the refreshed status before retrying.',
            'accessManagement.invitation.alreadyQueuedWithDate': 'An invitation is already queued. The refreshed status is authoritative; check it before retrying after {{date}}.',
            'accessManagement.invitation.queueOutcomeUnknown': 'Neryth could not confirm whether the invitation was queued. Check the refreshed status before retrying.',
            'accessManagement.invitation.requestRejected': 'The invitation request was not accepted. Check the refreshed status before trying again.',
            'accessManagement.userLimitReached': 'Operation-user limit reached. Requesters and viewers are free.',
            'accessManagement.invitation.targetIneligible': 'This account is not eligible for an invitation. Check the refreshed account status.',
            'accessManagement.invitation.explanation.deferred': 'The provider temporarily deferred delivery and may retry it.',
            'accessManagement.invitation.explanation.deferredNeryth': 'The delivery attempt was temporarily delayed. Neryth will retry automatically.',
            'accessManagement.invitation.explanation.deferredNerythProcessing': 'Neryth is retrying the temporarily delayed delivery.',
            'roles.TECHNICIAN': 'Technician',
            'roles.VIEWER': 'Viewer',
            'common.close': 'Close',
            'common.retry': 'Retry',
            } as Record<string, string>)[key]
            ?? (typeof fallback === 'string' ? fallback : fallback?.defaultValue)
            ?? key;
            return Object.entries(options ?? {}).reduce(
                (result, [name, replacement]) => result.split(`{{${name}}}`).join(String(replacement)),
                value,
            );
        },
    }),
}));

import AccessManagement, { isAccessConflict, isCanonicalIsoTimestamp } from './AccessManagement';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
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
    invitation: {
        outboxId: 'outbox-1',
        version: '2026-07-19T10:00:00.000Z',
        status: 'QUEUED' as const,
        executionStatus: 'FAILED' as const,
        lastAttemptAt: null,
        submittedAt: null,
        nextRetryAt: '2026-07-18T10:05:00.000Z',
        resendAvailableAt: null,
        resendAllowed: true,
        quarantinedAt: null,
        reconciliationDecision: null,
    },
};

const quarantinedUser = {
    ...accessUser,
    allowedActions: ['RECONCILE_INVITATION'] as const,
    invitation: {
        ...accessUser.invitation,
        status: 'SUBMISSION_UNKNOWN' as const,
        executionStatus: 'QUARANTINED' as const,
        lastAttemptAt: '2026-07-19T09:59:00.000Z',
        quarantinedAt: '2026-07-19T10:00:00.000Z',
        resendAllowed: false,
    },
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

function LocationProbe() {
    const location = useLocation();
    return (
        <div
            data-testid="location"
            data-pathname={location.pathname}
            data-search={location.search}
        >
            {location.pathname}{location.search}
        </div>
    );
}

function renderPage(role: User['role'] = 'ADMIN', initialEntry = '/access-management') {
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
                initialEntries={[initialEntry]}
            >
                <LocationProbe />
                <Routes>
                    <Route path="/access-management" element={<AccessManagement />} />
                    <Route path="/" element={<div data-testid="home-route">Home</div>} />
                </Routes>
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

describe('Access Management', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    beforeEach(() => {
        vi.clearAllMocks();
        mockTenantAccessAPI.getAll.mockResolvedValue({ data: [accessUser] });
        mockRanksAPI.getAll.mockResolvedValue({
            data: [
                { id: 'rank-junior', name: 'Junior Technician', level: 3 },
                { id: 'rank-lead', name: 'Maintenance Lead', level: 1 },
            ],
        });
        useAuthStore.setState({
            token: null,
            refreshToken: null,
            isAuthenticated: false,
            user: null,
            sessionEpoch: 0,
        });
    });

    it('pins copy-critical retry ownership to the committed English resource', () => {
        expect(en.accessManagement.invitation).toMatchObject({
            nextNerythRetry: 'Next Neryth retry',
            providerRetryReported: 'Provider retry reported',
            providerRetryNotReported: 'Provider did not report a retry time',
            submittedToMailServer: 'Handed to the email provider',
        });
        expect(en.accessManagement.invitation.explanation.deferredNerythProcessing)
            .toBe('Neryth is retrying the temporarily delayed delivery.');
        expect(tr.accessManagement.invitation.explanation.deferredNerythProcessing)
            .toBe('Neryth geçici olarak ertelenen teslimatı yeniden deniyor.');
    });

    it('renders server-provided role/rank data and only allowed row actions', async () => {
        renderPage('ADMIN');

        expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
        expect(screen.getByText('ada@example.com')).toBeInTheDocument();
        expect(screen.getAllByText('Access role').length).toBeGreaterThan(0);
        expect(screen.getAllByText('Operational rank').length).toBeGreaterThan(0);
        expect(screen.getByText('Maintenance Lead')).toBeInTheDocument();
        expect(screen.getByRole('combobox', { name: /access role/i })).toHaveValue('TECHNICIAN');
        expect(screen.getByRole('option', { name: 'Viewer' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: /super admin/i })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Approve Ada Lovelace' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Resend confirmation Ada Lovelace' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Reset password Ada Lovelace' })).not.toBeInTheDocument();
    });

    it('gives each invitation delivery landmark a unique visible owner name', async () => {
        mockTenantAccessAPI.getAll.mockResolvedValue({
            data: [
                accessUser,
                {
                    ...accessUser,
                    id: 'user-3',
                    name: 'Grace Hopper',
                    email: 'grace@example.com',
                    invitation: { ...accessUser.invitation, outboxId: 'outbox-2' },
                },
            ],
        });

        renderPage('ADMIN');

        expect(await screen.findByRole('region', { name: 'Email verification Ada Lovelace' })).toBeVisible();
        expect(screen.getByRole('region', { name: 'Email verification Grace Hopper' })).toBeVisible();
        expect(screen.queryByRole('region', { name: 'Email verification' })).not.toBeInTheDocument();
    });

    it('never exposes backend denial codes and hides an empty personnel duty on compact cards', async () => {
        mockTenantAccessAPI.getAll.mockResolvedValue({
            data: [{
                ...accessUser,
                accessRole: 'ADMIN',
                operationalRank: null,
                status: 'APPROVED',
                emailVerified: true,
                allowedActions: [],
                assignableRoles: ['ADMIN'],
                denialReasons: { CHANGE_ROLE: 'LAST_ACTIVE_ADMIN_REQUIRED' },
                invitation: null,
            }],
        });

        renderPage('ADMIN');

        expect(await screen.findByText('Another administrator is required before this account can change role.')).toBeVisible();
        expect(document.body).not.toHaveTextContent('LAST_ACTIVE_ADMIN_REQUIRED');
        expect(screen.queryByText('No personnel duty assigned')).not.toBeInTheDocument();
    });

    it('keeps the page heading available while tenant access is loading', () => {
        mockTenantAccessAPI.getAll.mockReturnValue(new Promise(() => undefined));

        renderPage('ADMIN');

        expect(screen.getByRole('heading', { level: 1, name: 'Access Management' })).toBeVisible();
        expect(screen.getByRole('status')).toHaveTextContent('Loading tenant access...');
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
        // One menu entry for people: the tenant admin opens Personnel from here.
        expect(adminIds).not.toContain('personnel');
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

    it('shows the operation-user limit when a role change would exceed it', async () => {
        mockTenantAccessAPI.changeRole.mockRejectedValue({
            response: { status: 403, data: { error: { code: 'USER_LIMIT_REACHED', message: 'limit' } } },
        });
        renderPage('ADMIN');

        const roleSelect = await screen.findByRole('combobox', { name: /access role ada lovelace/i });
        fireEvent.change(roleSelect, { target: { value: 'MANAGER' } });

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Operation-user limit reached. Requesters and viewers are free.'));
        // The page alert, not only the passing toast, leads the admin to the packages.
        expect(within(screen.getByRole('alert')).getByRole('link', { name: 'subscription.contactUpgrade' }))
            .toHaveAttribute('href', '/settings/subscription');
    });

    it('creates a user from the dedicated account-lifecycle surface', async () => {
        mockTenantAccessAPI.create.mockResolvedValue({ data: accessUser });
        renderPage('ADMIN');

        fireEvent.click(await screen.findByRole('button', { name: 'Create user' }));
        fireEvent.change(await screen.findByLabelText('Operational rank'), { target: { value: 'rank-junior' } });
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Grace Hopper' } });
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'grace@example.com' } });
        fireEvent.submit(screen.getByRole('dialog').querySelector('form') as HTMLFormElement);

        await waitFor(() => expect(mockTenantAccessAPI.create.mock.calls[0]?.[0]).toEqual({
            name: 'Grace Hopper',
            email: 'grace@example.com',
            accessRole: 'TECHNICIAN',
            operationalRankId: 'rank-junior',
        }));
        expect(mockToast.success).toHaveBeenCalledWith('Invitation request queued. Current status: Queued. Inbox placement is not confirmed.');
    });

    it('preselects no duty and sends only an explicit choice', async () => {
        mockTenantAccessAPI.create.mockResolvedValue({ data: accessUser });
        renderPage('ADMIN');

        fireEvent.click(await screen.findByRole('button', { name: 'Create user' }));
        const rank = await screen.findByLabelText('Operational rank');
        expect(rank).toHaveValue('');
        expect(screen.getByRole('dialog').querySelector('button[type="submit"]')).toBeDisabled();
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Grace Hopper' } });
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'grace@example.com' } });
        fireEvent.submit(screen.getByRole('dialog').querySelector('form') as HTMLFormElement);
        expect(mockTenantAccessAPI.create).not.toHaveBeenCalled();

        fireEvent.change(rank, { target: { value: 'rank-lead' } });
        fireEvent.change(screen.getByLabelText('Access role'), { target: { value: 'MANAGER' } });
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Grace Hopper' } });
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'grace@example.com' } });
        fireEvent.submit(screen.getByRole('dialog').querySelector('form') as HTMLFormElement);

        await waitFor(() => expect(mockTenantAccessAPI.create.mock.calls[0]?.[0]).toEqual({
            name: 'Grace Hopper',
            email: 'grace@example.com',
            accessRole: 'MANAGER',
            operationalRankId: 'rank-lead',
        }));
    });

    it('does not ask for a duty for read-only roles', async () => {
        mockTenantAccessAPI.create.mockResolvedValue({ data: accessUser });
        renderPage('ADMIN');

        fireEvent.click(await screen.findByRole('button', { name: 'Create user' }));
        fireEvent.change(screen.getByLabelText('Access role'), { target: { value: 'VIEWER' } });
        expect(screen.queryByLabelText('Operational rank')).not.toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Grace Hopper' } });
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'grace@example.com' } });
        fireEvent.submit(screen.getByRole('dialog').querySelector('form') as HTMLFormElement);

        await waitFor(() => expect(mockTenantAccessAPI.create.mock.calls[0]?.[0]).toEqual({
            name: 'Grace Hopper',
            email: 'grace@example.com',
            accessRole: 'VIEWER',
        }));
    });

    it('blocks an operational invite when no duty exists and links to the rank settings', async () => {
        mockRanksAPI.getAll.mockResolvedValue({ data: [] });
        renderPage('ADMIN');

        fireEvent.click(await screen.findByRole('button', { name: 'Create user' }));
        const link = await screen.findByRole('link', { name: 'Create a duty' });
        expect(link).toHaveAttribute('href', '/settings?tab=ranks');
        expect(screen.getByRole('link', { name: 'Add a facility' })).toHaveAttribute('href', '/facilities?create=true');
        expect(screen.getByText(/A duty you create starts with nothing ticked/)).toBeInTheDocument();
        expect(screen.getByRole('dialog').querySelector('button[type="submit"]')).toBeDisabled();
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Grace Hopper' } });
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'grace@example.com' } });
        fireEvent.submit(screen.getByRole('dialog').querySelector('form') as HTMLFormElement);
        expect(mockTenantAccessAPI.create).not.toHaveBeenCalled();
    });

    it('offers a retry instead of "no duties" when the duty list fails to load', async () => {
        mockRanksAPI.getAll.mockRejectedValueOnce(new Error('network reset'));
        renderPage('ADMIN');

        fireEvent.click(await screen.findByRole('button', { name: 'Create user' }));
        expect(await screen.findByText('Personnel duties could not be loaded.')).toBeInTheDocument();
        expect(screen.queryByText(/No personnel duties exist yet/)).not.toBeInTheDocument();
        expect(screen.getByRole('dialog').querySelector('button[type="submit"]')).toBeDisabled();

        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        expect(await screen.findByLabelText('Operational rank')).toBeInTheDocument();
        expect(mockRanksAPI.getAll).toHaveBeenCalledTimes(2);
    });

    it('explains a server-side missing-duty rejection', async () => {
        mockTenantAccessAPI.create.mockRejectedValue({
            response: { status: 400, data: { error: 'x', errorCode: 'OPERATIONAL_RANK_REQUIRED' } },
        });
        renderPage('ADMIN');

        fireEvent.click(await screen.findByRole('button', { name: 'Create user' }));
        fireEvent.change(await screen.findByLabelText('Operational rank'), { target: { value: 'rank-junior' } });
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Grace Hopper' } });
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'grace@example.com' } });
        fireEvent.submit(screen.getByRole('dialog').querySelector('form') as HTMLFormElement);

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(
            'Choose a personnel duty. Managers and technicians cannot work without one.',
        ));
    });

    it('warns that a technician without a duty cannot work yet', async () => {
        mockTenantAccessAPI.getAll.mockResolvedValue({ data: [{ ...accessUser, operationalRank: null }] });
        renderPage('ADMIN');

        expect(await screen.findByText(/No personnel duty: this person cannot create work orders/)).toBeVisible();
        expect(screen.getByRole('link', { name: 'Assign a duty' })).toHaveAttribute('href', '/personnel');
    });

    it('shows the actionable plan limit instead of a generic invitation rejection', async () => {
        mockTenantAccessAPI.create.mockRejectedValue({
            response: {
                status: 403,
                data: {
                    error: 'User limit reached (2). Please upgrade your plan.',
                    errorCode: 'USER_LIMIT_REACHED',
                },
            },
        });
        renderPage('ADMIN');

        fireEvent.click(await screen.findByRole('button', { name: 'Create user' }));
        fireEvent.change(await screen.findByLabelText('Operational rank'), { target: { value: 'rank-junior' } });
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Limit Test' } });
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'limit@example.com' } });
        fireEvent.submit(screen.getByRole('dialog').querySelector('form') as HTMLFormElement);

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(
            'Operation-user limit reached. Requesters and viewers are free.',
        ));
        expect(within(screen.getByRole('dialog')).getByRole('link', { name: 'subscription.contactUpgrade' }))
            .toHaveAttribute('href', '/settings/subscription');
    });

    it('tells the admin the email already exists in this workspace on a create 409', async () => {
        mockTenantAccessAPI.create.mockRejectedValue({
            response: { status: 409, data: { error: { code: 'EMAIL_ALREADY_IN_USE', message: 'A tenant user with this email already exists' } } },
        });
        renderPage('ADMIN');

        fireEvent.click(await screen.findByRole('button', { name: 'Create user' }));
        fireEvent.change(await screen.findByLabelText('Operational rank'), { target: { value: 'rank-junior' } });
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Dup Test' } });
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'dup@example.com' } });
        fireEvent.submit(screen.getByRole('dialog').querySelector('form') as HTMLFormElement);

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(
            'A user with this email already exists in this workspace. Find that account in the list instead of inviting again.',
        ));
    });

    it('opens the deep-linked create dialog with initial focus inside its first form control', async () => {
        renderPage('ADMIN', '/access-management?create=true');

        expect(await screen.findByRole('dialog')).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Create tenant user' })).toBeInTheDocument();
        await waitFor(() => expect(screen.getByLabelText('Name')).toHaveFocus());
    });

    it('closes a deep-linked create dialog on Escape and clears the create query without reopening', async () => {
        renderPage('ADMIN', '/access-management?create=true');

        expect(await screen.findByRole('dialog')).toBeInTheDocument();
        fireEvent.keyDown(document, { key: 'Escape' });

        await waitFor(
            () => expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
            { timeout: 3_000 },
        );
        expect(screen.getByTestId('location')).toHaveTextContent('/access-management');
        expect(screen.getByTestId('location')).not.toHaveTextContent('create=true');
        await waitFor(
            () => expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
            { timeout: 3_000 },
        );
    });

    it('clears the create query and draft on cancel, then restores focus after a local reopen', async () => {
        renderPage('ADMIN', '/access-management?create=true');

        const name = await screen.findByLabelText('Name');
        fireEvent.change(name, { target: { value: 'Draft Name' } });
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'draft@example.com' } });
        fireEvent.change(screen.getByLabelText('Access role'), { target: { value: 'VIEWER' } });
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(screen.getByTestId('location')).toHaveAttribute('data-pathname', '/access-management');
        expect(screen.getByTestId('location')).toHaveAttribute('data-search', '');
        expect(screen.getByTestId('location')).not.toHaveTextContent('create=true');

        const createButton = screen.getByRole('button', { name: 'Create user' });
        createButton.focus();
        fireEvent.click(createButton);
        expect(await screen.findByRole('dialog')).toBeInTheDocument();
        expect(screen.getByLabelText('Name')).toHaveValue('');
        expect(screen.getByLabelText('Email')).toHaveValue('');
        expect(screen.getByLabelText('Access role')).toHaveValue('TECHNICIAN');

        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(createButton).toHaveFocus());
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('clears the create query and draft after success without a modal reopen loop', async () => {
        mockTenantAccessAPI.create.mockResolvedValue({ data: accessUser });
        renderPage('ADMIN', '/access-management?create=true');

        fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Grace Hopper' } });
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'grace@example.com' } });
        fireEvent.change(screen.getByLabelText('Access role'), { target: { value: 'VIEWER' } });
        fireEvent.submit(screen.getByRole('dialog').querySelector('form') as HTMLFormElement);

        await waitFor(() => expect(mockTenantAccessAPI.create).toHaveBeenCalledTimes(1));
        await waitFor(() => {
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            expect(screen.getByTestId('location')).toHaveAttribute('data-pathname', '/access-management');
            expect(screen.getByTestId('location')).toHaveAttribute('data-search', '');
        });

        fireEvent.click(screen.getByRole('button', { name: 'Create user' }));
        expect(await screen.findByLabelText('Name')).toHaveValue('');
        expect(screen.getByLabelText('Email')).toHaveValue('');
        expect(screen.getByLabelText('Access role')).toHaveValue('TECHNICIAN');
    });

    it('renders quarantined submission truth, timestamp, recovery guidance, and only reconciliation actions', async () => {
        mockTenantAccessAPI.getAll.mockResolvedValue({ data: [quarantinedUser] });

        renderPage('ADMIN');

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('The sending result is unknown');
        expect(alert).toHaveTextContent('may already have received the invitation');
        expect(screen.getByText('formatted:2026-07-19T10:00:00.000Z')).toBeInTheDocument();
        expect(screen.getAllByText(/check Spam or Junk and allowlist the sender/i).length).toBeGreaterThan(0);
        expect(screen.getAllByText(/does not guarantee inbox delivery/i).length).toBeGreaterThan(0);
        expect(screen.getByRole('button', { name: /approve one retry ada lovelace/i })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /cancel this attempt ada lovelace/i })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /resend confirmation/i })).not.toBeInTheDocument();
    });

    it('renders SUBMITTING as neutral progress without resend or reconciliation controls', async () => {
        mockTenantAccessAPI.getAll.mockResolvedValue({
            data: [{
                ...accessUser,
                allowedActions: ['RESEND_CONFIRMATION', 'RECONCILE_INVITATION'],
                invitation: {
                    ...accessUser.invitation,
                    status: 'SUBMITTING',
                    executionStatus: 'PROCESSING',
                    resendAllowed: true,
                },
            }],
        });

        renderPage('ADMIN');

        expect(await screen.findByText('Sending in progress')).toBeInTheDocument();
        expect(screen.getByText(/SMTP submission is currently in progress/i)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /resend confirmation/i })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /approve one retry/i })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /cancel this attempt/i })).not.toBeInTheDocument();
    });

    it('keeps an administrator-cancelled ambiguous outcome visible without offering another action', async () => {
        mockTenantAccessAPI.getAll.mockResolvedValue({
            data: [{
                ...quarantinedUser,
                allowedActions: [],
                invitation: {
                    ...quarantinedUser.invitation,
                    executionStatus: 'DEAD_LETTER' as const,
                    reconciliationDecision: 'CANCELLED' as const,
                },
            }],
        });
        renderPage('ADMIN');

        expect(await screen.findByText('Attempt cancelled by administrator')).toBeInTheDocument();
        expect(screen.getByText('Operator decision')).toBeInTheDocument();
        expect(screen.getByText('Cancelled')).toBeInTheDocument();
        expect(screen.getByText(/without inferring whether the invitation was delivered or failed/i)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /resend confirmation/i })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /approve one retry/i })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /cancel this attempt/i })).not.toBeInTheDocument();
    });

    it('requires a decision-compatible allowlisted reason and submits one retry with exact versions', async () => {
        let resolveReconciliation!: (value: unknown) => void;
        mockTenantAccessAPI.getAll.mockResolvedValue({ data: [quarantinedUser] });
        mockTenantAccessAPI.reconcileInvitation.mockReturnValue(new Promise((resolve) => {
            resolveReconciliation = resolve;
        }));
        renderPage('ADMIN');

        const retryTrigger = await screen.findByRole('button', { name: /approve one retry ada lovelace/i });
        fireEvent.click(retryTrigger);
        const dialog = screen.getByRole('dialog');
        expect(dialog).toHaveAccessibleName('Approve one invitation retry');
        expect(dialog).toHaveAccessibleDescription(/recipient may already have received/i);

        expect(screen.getByLabelText('Evidence basis')).toHaveValue('');
        expect(screen.getByRole('option', { name: 'Provider evidence confirms the message was not accepted' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'Reliable delivery evidence is unavailable' })).not.toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'Cancelled as a security response' })).not.toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'Cancelled at the recipient request' })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Approve one retry' }));
        expect(mockTenantAccessAPI.reconcileInvitation).not.toHaveBeenCalled();
        expect(screen.getByText('Select an evidence basis before continuing.')).toBeInTheDocument();

        fireEvent.change(screen.getByLabelText('Evidence basis'), {
            target: { value: 'PROVIDER_CONFIRMED_NOT_ACCEPTED' },
        });
        await waitFor(() => expect(screen.getByLabelText('Evidence basis')).toHaveValue('PROVIDER_CONFIRMED_NOT_ACCEPTED'));
        const confirm = screen.getByRole('button', { name: 'Approve one retry' });
        fireEvent.click(confirm);
        await waitFor(() => expect(mockTenantAccessAPI.reconcileInvitation).toHaveBeenCalledTimes(1));
        fireEvent.click(confirm);
        expect(mockTenantAccessAPI.reconcileInvitation).toHaveBeenCalledTimes(1);
        expect(mockTenantAccessAPI.reconcileInvitation).toHaveBeenCalledWith('user-2', {
            outboxId: 'outbox-1',
            expectedVersion: 'v-1',
            expectedOutboxVersion: '2026-07-19T10:00:00.000Z',
            decision: 'RETRY_APPROVED',
            reasonCode: 'PROVIDER_CONFIRMED_NOT_ACCEPTED',
        });

        await act(async () => resolveReconciliation({ data: quarantinedUser }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(mockToast.success).toHaveBeenCalledWith('One invitation retry was approved. The latest delivery state has been loaded.');
        await waitFor(() => expect(mockTenantAccessAPI.getAll).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(retryTrigger).toHaveFocus());
    });

    it('cancels or escapes from either reconciliation modal without a request', async () => {
        mockTenantAccessAPI.getAll.mockResolvedValue({ data: [quarantinedUser] });
        renderPage('ADMIN');

        fireEvent.click(await screen.findByRole('button', { name: /approve one retry ada lovelace/i }));
        fireEvent.click(screen.getByRole('button', { name: 'Keep current state' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

        fireEvent.click(screen.getByRole('button', { name: /cancel this attempt ada lovelace/i }));
        fireEvent.keyDown(document, { key: 'Escape' });
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(mockTenantAccessAPI.reconcileInvitation).not.toHaveBeenCalled();
    });

    it('submits cancellation with exact evidence and keeps the decision truthful', async () => {
        mockTenantAccessAPI.getAll.mockResolvedValue({ data: [quarantinedUser] });
        mockTenantAccessAPI.reconcileInvitation.mockResolvedValue({
            data: {
                ...quarantinedUser,
                invitation: {
                    ...quarantinedUser.invitation,
                    executionStatus: 'DEAD_LETTER',
                    reconciliationDecision: 'CANCELLED',
                },
            },
        });
        renderPage('ADMIN');

        fireEvent.click(await screen.findByRole('button', { name: /cancel this attempt ada lovelace/i }));
        expect(screen.getByRole('dialog')).toHaveAccessibleName('Cancel ambiguous invitation attempt');
        const reason = screen.getByLabelText('Evidence basis');
        expect(screen.getByRole('option', { name: 'Provider evidence confirms the message was not accepted' })).toBeInTheDocument();
        expect(screen.getByRole('option', { name: 'Reliable delivery evidence is unavailable' })).toBeInTheDocument();
        expect(screen.getByRole('option', { name: 'Cancelled as a security response' })).toBeInTheDocument();
        expect(screen.getByRole('option', { name: 'Cancelled at the recipient request' })).toBeInTheDocument();
        fireEvent.change(reason, {
            target: { value: 'EVIDENCE_UNAVAILABLE' },
        });
        fireEvent.click(screen.getByRole('button', { name: 'Cancel this attempt' }));

        await waitFor(() => expect(mockTenantAccessAPI.reconcileInvitation).toHaveBeenCalledWith('user-2', {
            outboxId: 'outbox-1',
            expectedVersion: 'v-1',
            expectedOutboxVersion: '2026-07-19T10:00:00.000Z',
            decision: 'CANCELLED',
            reasonCode: 'EVIDENCE_UNAVAILABLE',
        }));
        expect(mockToast.success).toHaveBeenCalledWith('The ambiguous invitation attempt was cancelled. No delivery outcome was inferred.');
    });

    it.each([
        [
            { response: { status: 409, data: { error: { code: 'INVITATION_RECONCILIATION_STALE' } } } },
            'The invitation state changed before this decision was applied. The latest state has been loaded; review it before acting again.',
        ],
        [
            { response: { status: 503, data: { error: { code: 'SERVICE_UNAVAILABLE' } } } },
            'Neryth could not confirm whether the decision was applied. The latest state has been loaded; verify it before acting again.',
        ],
    ])('refreshes after uncertain reconciliation without claiming success', async (failure, message) => {
        mockTenantAccessAPI.getAll.mockResolvedValue({ data: [quarantinedUser] });
        mockTenantAccessAPI.reconcileInvitation.mockRejectedValue(failure);
        renderPage('ADMIN');

        fireEvent.click(await screen.findByRole('button', { name: /approve one retry ada lovelace/i }));
        fireEvent.change(screen.getByLabelText('Evidence basis'), {
            target: { value: 'PROVIDER_CONFIRMED_NOT_ACCEPTED' },
        });
        fireEvent.click(screen.getByRole('button', { name: 'Approve one retry' }));

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(message));
        expect(mockToast.success).not.toHaveBeenCalled();
        await waitFor(() => expect(mockTenantAccessAPI.getAll).toHaveBeenCalledTimes(2));
    });

    it('does not expose reconciliation controls when a capability is forged or absent', async () => {
        mockTenantAccessAPI.getAll.mockResolvedValue({
            data: [{ ...quarantinedUser, allowedActions: ['RESEND_CONFIRMATION'] }],
        });

        renderPage('ADMIN');

        expect(await screen.findByText('Sending result unknown')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /approve one retry/i })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /cancel this attempt/i })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /resend confirmation/i })).not.toBeInTheDocument();
    });

    it.each([
        ['QUEUED', 'PENDING', 'Queued', 'queued for processing'],
        ['SMTP_ACCEPTED', 'SENT', 'Accepted by sending mail server', 'Inbox or Spam/Junk placement is not confirmed'],
        ['PROVIDER_DELIVERED', 'SENT', 'Provider reported delivery', 'does not prove inbox placement'],
        ['DEFERRED', 'PENDING', 'Delivery deferred', 'temporarily delayed'],
        ['BOUNCED', 'FAILED', 'Bounced', 'could not deliver'],
        ['DROPPED', 'FAILED', 'Dropped', 'stopped the delivery attempt'],
        ['COMPLAINED', 'FAILED', 'Recipient reported spam', 'reported a spam complaint'],
        ['CONFIRMED', 'SENT', 'Confirmed', 'confirmed their email address'],
        ['EXPIRED', 'SENT', 'Expired', 'confirmation link expired'],
    ] as const)('renders truthful %s invitation state', async (status, executionStatus, label, explanation) => {
        mockTenantAccessAPI.getAll.mockResolvedValue({
            data: [{
                ...accessUser,
                invitation: { ...accessUser.invitation, status, executionStatus, resendAllowed: false },
            }],
        });

        renderPage('ADMIN');

        expect(await screen.findByText(label)).toBeInTheDocument();
        expect(screen.getAllByText(new RegExp(explanation, 'i')).length).toBeGreaterThan(0);
        const invitationRegion = screen.getByText(label).closest('section');
        expect(invitationRegion).not.toHaveTextContent(/Inbox delivery confirmed|Message read confirmed|Delivered to the inbox/i);
    });

    it.each([
        ['PENDING', 'The delivery attempt was temporarily delayed. Neryth will retry automatically.', 'The provider temporarily deferred delivery and may retry it.', 'Next Neryth retry'],
        ['PROCESSING', 'Neryth is retrying the temporarily delayed delivery.', 'The provider temporarily deferred delivery and may retry it.', 'Next Neryth retry'],
        ['SENT', 'The provider temporarily deferred delivery and may retry it.', 'Neryth is retrying the temporarily delayed delivery.', 'Provider retry reported'],
    ] as const)('attributes DEFERRED + %s to the truthful retry owner', async (executionStatus, expectedCopy, forbiddenCopy, ownerLabel) => {
        mockTenantAccessAPI.getAll.mockResolvedValue({
            data: [{
                ...accessUser,
                invitation: {
                    ...accessUser.invitation,
                    status: 'DEFERRED',
                    executionStatus,
                    nextRetryAt: null,
                },
            }],
        });

        renderPage('ADMIN');

        expect(await screen.findByText(ownerLabel)).toBeInTheDocument();
        const invitationRegion = screen.getByText(ownerLabel).closest('section');
        expect(invitationRegion).toHaveTextContent(expectedCopy);
        expect(invitationRegion).not.toHaveTextContent(forbiddenCopy);
        if (executionStatus === 'SENT') {
            expect(invitationRegion).toHaveTextContent('Provider did not report a retry time');
            expect(invitationRegion).not.toHaveTextContent('Next Neryth retry');
        } else {
            expect(invitationRegion).not.toHaveTextContent('Provider retry reported');
        }
    });

    it('renders null and malformed lifecycle timestamps without invalid time elements', async () => {
        mockTenantAccessAPI.getAll.mockResolvedValue({
            data: [{
                ...accessUser,
                invitation: {
                    ...accessUser.invitation,
                    lastAttemptAt: '2026-07-18 09:00:00',
                    submittedAt: 'not-a-date',
                    nextRetryAt: null,
                    resendAvailableAt: null,
                },
            }],
        });

        renderPage('ADMIN');

        expect(await screen.findByText('Last attempt')).toBeInTheDocument();
        expect(screen.getAllByText('Unavailable')).toHaveLength(2);
        expect(document.querySelectorAll('time')).toHaveLength(0);

        expect(isCanonicalIsoTimestamp('2026-07-18T09:00:00.000Z')).toBe(true);
        expect(isCanonicalIsoTimestamp('2026-07-18T09:00:00Z')).toBe(false);
        expect(isCanonicalIsoTimestamp('2026-07-18 09:00:00')).toBe(false);
        expect(isCanonicalIsoTimestamp(null)).toBe(false);
    });

    it.each([
        [true, true, true],
        [true, false, false],
        [false, true, false],
        [false, false, false],
    ] as const)('double-gates resend: capability=%s serverAllowed=%s', async (hasCapability, resendAllowed, expectedVisible) => {
        mockTenantAccessAPI.getAll.mockResolvedValue({
            data: [{
                ...accessUser,
                allowedActions: hasCapability ? ['RESEND_CONFIRMATION'] : [],
                invitation: { ...accessUser.invitation, executionStatus: 'FAILED', resendAllowed },
            }],
        });

        renderPage('ADMIN');
        await screen.findByText('Ada Lovelace');

        const button = screen.queryByRole('button', { name: 'Resend confirmation Ada Lovelace' });
        expect(Boolean(button)).toBe(expectedVisible);
        if (button) expect(button).toBeEnabled();
    });

    it.each(['PENDING', 'PROCESSING'] as const)('suppresses resend during an active %s execution', async (executionStatus) => {
        mockTenantAccessAPI.getAll.mockResolvedValue({
            data: [{
                ...accessUser,
                invitation: { ...accessUser.invitation, executionStatus, resendAllowed: true },
            }],
        });

        renderPage('ADMIN');

        expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Resend confirmation Ada Lovelace' })).not.toBeInTheDocument();
    });

    it('shows dead-letter recovery without leaking diagnostics', async () => {
        mockTenantAccessAPI.getAll.mockResolvedValue({
            data: [{
                ...accessUser,
                invitation: {
                    ...accessUser.invitation,
                    status: 'BOUNCED',
                    executionStatus: 'DEAD_LETTER',
                    resendAllowed: false,
                    providerPayload: 'secret-provider-payload',
                    rawHeaders: 'secret-raw-headers',
                    token: 'secret-token',
                    diagnostic: 'internal-smtp-diagnostic',
                },
            }],
        });

        renderPage('ADMIN');

        expect(await screen.findByText('Delivery needs attention')).toBeInTheDocument();
        expect(screen.getByText(/processing stopped after repeated attempts/i)).toBeInTheDocument();
        expect(screen.getAllByText(/Spam or Junk/i).length).toBeGreaterThan(0);
        expect(screen.getAllByText(/Resending does not guarantee inbox delivery/i).length).toBeGreaterThan(0);
        expect(screen.queryByText(/secret-provider-payload|secret-raw-headers|secret-token|internal-smtp-diagnostic/i)).not.toBeInTheDocument();
        expect(screen.getByText(/Check the address/i).closest('[role="alert"]')).toBeInTheDocument();
    });

    it('shows safe lifecycle timestamps and gates resend on both server signals', async () => {
        mockTenantAccessAPI.getAll.mockResolvedValue({
            data: [{
                ...accessUser,
                invitation: {
                    ...accessUser.invitation,
                    status: 'DEFERRED',
                    executionStatus: 'PENDING',
                    lastAttemptAt: '2026-07-18T09:00:00.000Z',
                    submittedAt: '2026-07-18T09:00:01.000Z',
                    nextRetryAt: '2026-07-18T09:05:00.000Z',
                    resendAvailableAt: '2099-07-18T09:10:00.000Z',
                    resendAllowed: false,
                },
            }],
        });

        renderPage('ADMIN');

        expect(await screen.findByText('Last attempt')).toBeInTheDocument();
        expect(screen.getByText('Submitted to mail server')).toBeInTheDocument();
        expect(screen.getByText('Next Neryth retry')).toBeInTheDocument();
        expect(screen.getByText('Resend available')).toBeInTheDocument();
        expect(screen.getByText(/Resend available in .* seconds/i)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Resend confirmation Ada Lovelace' })).not.toBeInTheDocument();
    });

    it('shows a disabled resend action only for a real future cooldown', async () => {
        mockTenantAccessAPI.getAll.mockResolvedValue({
            data: [{
                ...accessUser,
                invitation: {
                    ...accessUser.invitation,
                    executionStatus: 'FAILED',
                    resendAvailableAt: '2099-07-18T09:10:00.000Z',
                    resendAllowed: false,
                },
            }],
        });

        renderPage('ADMIN');

        const button = await screen.findByRole('button', { name: 'Resend confirmation Ada Lovelace' });
        expect(button).toBeDisabled();
        expect(button).toHaveAttribute('aria-describedby', 'invitation-user-2');
        expect(screen.getByText(/Resend available in .* seconds/i)).toBeInTheDocument();
    });

    it('refetches server authority when the nearest cooldown boundary passes', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-18T09:00:00.000Z'));
        mockTenantAccessAPI.getAll.mockResolvedValueOnce({
            data: [{
                ...accessUser,
                invitation: {
                    ...accessUser.invitation,
                    executionStatus: 'FAILED',
                    resendAvailableAt: '2026-07-18T09:00:05.000Z',
                    resendAllowed: false,
                },
            }],
        });
        mockTenantAccessAPI.getAll.mockResolvedValue({ data: [accessUser] });
        const view = renderPage('ADMIN');
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });

        expect(screen.getByRole('button', { name: 'Resend confirmation Ada Lovelace' })).toBeDisabled();
        await act(async () => { vi.advanceTimersByTime(5_025); });
        expect(mockTenantAccessAPI.getAll).toHaveBeenCalledTimes(2);
        view.unmount();
        vi.useRealTimers();
    });

    it('chunks far-future cooldown timers and reschedules until the real boundary', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-18T09:00:00.000Z'));
        const boundary = new Date(Date.now() + 2_147_000_000 + 5_000).toISOString();
        const timeoutSpy = vi.spyOn(window, 'setTimeout');
        mockTenantAccessAPI.getAll.mockResolvedValueOnce({
            data: [{
                ...accessUser,
                invitation: {
                    ...accessUser.invitation,
                    executionStatus: 'FAILED',
                    resendAvailableAt: boundary,
                    resendAllowed: false,
                },
            }],
        });
        mockTenantAccessAPI.getAll.mockResolvedValue({ data: [accessUser] });
        const view = renderPage('ADMIN');
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });

        expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 2_147_000_000);
        await act(async () => { vi.advanceTimersByTime(2_147_000_000); });
        expect(mockTenantAccessAPI.getAll).toHaveBeenCalledTimes(1);
        await act(async () => { vi.advanceTimersByTime(5_025); });
        expect(mockTenantAccessAPI.getAll).toHaveBeenCalledTimes(2);

        view.unmount();
        timeoutSpy.mockRestore();
    });

    it('cleans up cooldown timers when the page unmounts', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-18T09:00:00.000Z'));
        mockTenantAccessAPI.getAll.mockResolvedValue({
            data: [{
                ...accessUser,
                invitation: {
                    ...accessUser.invitation,
                    executionStatus: 'FAILED',
                    resendAvailableAt: '2026-07-18T09:00:05.000Z',
                    resendAllowed: false,
                },
            }],
        });
        const view = renderPage('ADMIN');
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(mockTenantAccessAPI.getAll).toHaveBeenCalledTimes(1);

        view.unmount();
        await act(async () => { vi.advanceTimersByTime(10_000); });
        expect(mockTenantAccessAPI.getAll).toHaveBeenCalledTimes(1);
    });

    it('does not render invitation controls for verified or legacy users without a summary', async () => {
        mockTenantAccessAPI.getAll.mockResolvedValue({
            data: [{ ...accessUser, emailVerified: true, invitation: null }],
        });

        renderPage('ADMIN');

        expect(await screen.findByText('Email verified')).toBeInTheDocument();
        expect(screen.queryByText('Email verification')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Resend confirmation Ada Lovelace' })).not.toBeInTheDocument();
    });

    it('renders an unverified legacy user without inventing delivery history', async () => {
        mockTenantAccessAPI.getAll.mockResolvedValue({ data: [{ ...accessUser, invitation: null }] });
        renderPage('ADMIN');

        expect(await screen.findByText(/No invitation delivery status is available/i)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Resend confirmation Ada Lovelace' })).toHaveTextContent('Queue invitation');
        expect(screen.queryByText('Failed')).not.toBeInTheDocument();
    });

    it('renders sanitized schema drift as unavailable without legacy inference or diagnostic leakage', async () => {
        mockTenantAccessAPI.getAll.mockResolvedValue({
            data: [{
                ...accessUser,
                invitation: {
                    ...accessUser.invitation,
                    status: 'UNAVAILABLE',
                    executionStatus: 'FAILED',
                    resendAllowed: false,
                    providerPayload: 'secret-provider-payload',
                },
            }],
        });
        const unknown = renderPage('ADMIN');
        expect(await screen.findByText('Status unavailable')).toBeInTheDocument();
        expect(screen.getByText('No safe invitation delivery status is available.')).toBeInTheDocument();
        expect(screen.queryByText(/legacy account/i)).not.toBeInTheDocument();
        expect(screen.queryByText(/secret-provider-payload/i)).not.toBeInTheDocument();
        const unavailableRegion = screen.getByText('Status unavailable').closest('section');
        expect(unavailableRegion).toHaveTextContent('Last attemptUnavailable');
        expect(unavailableRegion).not.toHaveTextContent('No attempt recorded yet');
        expect(unavailableRegion).not.toHaveTextContent('Resending does not guarantee inbox delivery.');
        expect(screen.queryByRole('button', { name: 'Resend confirmation Ada Lovelace' })).not.toBeInTheDocument();
        unknown.unmount();

        mockTenantAccessAPI.getAll.mockResolvedValue({
            data: [{
                ...accessUser,
                invitation: { ...accessUser.invitation, status: 'CONFIRMED', executionStatus: 'DEAD_LETTER', resendAllowed: false },
            }],
        });
        renderPage('ADMIN');
        expect(await screen.findByText('Confirmed')).toBeInTheDocument();
        expect(screen.queryByText('Delivery needs attention')).not.toBeInTheDocument();
        expect(screen.queryByText(/processing stopped after repeated attempts/i)).not.toBeInTheDocument();
    });

    it('uses one responsive row presenter instead of an always-wide mobile table', async () => {
        renderPage('ADMIN');
        const table = await screen.findByRole('table');
        expect(table.parentElement?.parentElement).toHaveClass('overflow-visible');
        expect(table.parentElement?.parentElement).not.toHaveClass('overflow-hidden');
        expect(table.parentElement?.parentElement).not.toHaveClass('overflow-x-auto', 'lg:overflow-x-auto');
        expect(table).toHaveClass('block', '2xl:table');
        expect(table).not.toHaveClass('md:table');
        expect(table).not.toHaveClass('md:min-w-[880px]');
        expect(table).not.toHaveClass('md:min-w-[960px]');
        expect(table).not.toHaveClass('min-w-[960px]');
        expect(screen.getByText('Actions', { selector: 'p' }).nextElementSibling).not.toHaveClass('md:min-w-56');
        expect(table.querySelector('thead')).toHaveClass('bg-n-panel-alt');
        expect(table.querySelector('thead')).not.toHaveClass('bg-n-panel-alt/50');
        expect(screen.getByText('Actions', { selector: 'p' })).toHaveClass('2xl:hidden');
    });

    it('reports resend as queued/current state without claiming inbox delivery', async () => {
        mockTenantAccessAPI.resendConfirmation.mockResolvedValue({
            data: { ...accessUser, invitation: { ...accessUser.invitation, status: 'SMTP_ACCEPTED', executionStatus: 'SENT' } },
        });
        renderPage('ADMIN');

        fireEvent.click(await screen.findByRole('button', { name: 'Resend confirmation Ada Lovelace' }));

        await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith(
            'Invitation request queued. Current status: Accepted by sending mail server. Inbox placement is not confirmed.',
        ));
        expect(mockToast.success.mock.calls.flat().join(' ')).not.toMatch(/delivered to|sent to|inbox confirmed/i);
        const message = 'Invitation request queued. Current status: Accepted by sending mail server. Inbox placement is not confirmed.';
        expect(screen.getByText(message).closest('[aria-live="polite"]')).toBeInTheDocument();
    });

    it.each([
        ['resend', new Error('network reset')],
        ['resend', { response: { status: 503, data: { error: { message: 'unsafe server text' } } } }],
        ['approve', new Error('network reset')],
        ['create', new Error('network reset')],
        ['create', { response: { status: 500, data: { error: { message: 'unsafe server text' } } } }],
    ] as const)('treats an unknown %s outcome as uncertain and reconciles server state', async (operation, failure) => {
        if (operation === 'resend') {
            mockTenantAccessAPI.resendConfirmation.mockRejectedValue(failure);
        } else if (operation === 'approve') {
            mockTenantAccessAPI.changeState.mockRejectedValue(failure);
        } else {
            mockTenantAccessAPI.create.mockRejectedValue(failure);
        }
        renderPage('ADMIN');

        if (operation === 'resend') {
            fireEvent.click(await screen.findByRole('button', { name: 'Resend confirmation Ada Lovelace' }));
        } else if (operation === 'approve') {
            fireEvent.click(await screen.findByRole('button', { name: 'Approve Ada Lovelace' }));
        } else {
            fireEvent.click(await screen.findByRole('button', { name: 'Create user' }));
            fireEvent.change(await screen.findByLabelText('Operational rank'), { target: { value: 'rank-junior' } });
            fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Grace Hopper' } });
            fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'grace@example.com' } });
            fireEvent.submit(screen.getByRole('dialog').querySelector('form') as HTMLFormElement);
        }

        const message = 'Neryth could not confirm whether the invitation was queued. Check the refreshed status before retrying.';
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(message);
        expect(mockToast.error).toHaveBeenCalledWith(message);
        expect(alert).not.toHaveTextContent('The invitation could not be queued');
        expect(alert).not.toHaveTextContent('Invitation queued for processing');
        expect(alert).not.toHaveTextContent('unsafe server text');
        await waitFor(() => expect(mockTenantAccessAPI.getAll).toHaveBeenCalledTimes(2));
    });

    it('uses a safe rejection result for an arbitrary 409 without leaking backend text', async () => {
        mockTenantAccessAPI.resendConfirmation.mockRejectedValue({
            response: { status: 409, data: { error: { code: 'FUTURE_CONFLICT', message: 'unsafe backend conflict' } } },
        });
        renderPage('ADMIN');

        fireEvent.click(await screen.findByRole('button', { name: 'Resend confirmation Ada Lovelace' }));

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('The invitation request was not accepted. Check the refreshed status before trying again.');
        expect(alert).not.toHaveTextContent('unsafe backend conflict');
        expect(alert).not.toHaveTextContent('could not confirm whether');
        await waitFor(() => expect(mockTenantAccessAPI.getAll).toHaveBeenCalledTimes(2));
    });

    it.each(['INVITATION_TARGET_INELIGIBLE', 'INVALID_PERSONNEL_STATUS'] as const)(
        'maps %s to the safe eligibility guidance and refreshes authority',
        async (code) => {
            mockTenantAccessAPI.resendConfirmation.mockRejectedValue({
                response: { status: 409, data: { error: { code, message: 'unsafe eligibility diagnostic' } } },
            });
            renderPage('ADMIN');

            fireEvent.click(await screen.findByRole('button', { name: 'Resend confirmation Ada Lovelace' }));

            const alert = await screen.findByRole('alert');
            expect(alert).toHaveTextContent('This account is not eligible for an invitation. Check the refreshed account status.');
            expect(alert).not.toHaveTextContent('unsafe eligibility diagnostic');
            await waitFor(() => expect(mockTenantAccessAPI.getAll).toHaveBeenCalledTimes(2));
        },
    );

    it.each([
        ['INVITATION_RESEND_COOLDOWN', 'Invitation cannot be queued yet. Try again after'],
        ['INVITATION_ALREADY_QUEUED', 'An invitation is already queued. The refreshed status is authoritative'],
    ] as const)('handles %s without misclassifying it as stale data', async (code, message) => {
        mockTenantAccessAPI.resendConfirmation.mockRejectedValue({
            response: {
                status: 409,
                data: {
                    error: { code, message: 'unsafe backend diagnostic' },
                    details: { retryAt: '2099-07-18T09:10:00.000Z' },
                },
            },
        });
        renderPage('ADMIN');

        fireEvent.click(await screen.findByRole('button', { name: 'Resend confirmation Ada Lovelace' }));

        await waitFor(() => expect(mockToast.error.mock.calls[mockToast.error.mock.calls.length - 1]?.[0]).toContain(message));
        expect(mockToast.error.mock.calls.flat()).not.toContain('unsafe backend diagnostic');
        expect(mockToast.error).not.toHaveBeenCalledWith('This account changed. The latest data has been loaded.');
        await waitFor(() => expect(mockTenantAccessAPI.getAll).toHaveBeenCalledTimes(2));
    });

    it.each([
        [{ retryAt: 'not-a-date' }, false],
        [{ retryAt: '2099-07-18 09:10:00' }, false],
        [{}, false],
    ] as const)('does not trust malformed or absent already-queued retry metadata: %j', async (details, expectsDate) => {
        mockTenantAccessAPI.resendConfirmation.mockRejectedValue({
            response: {
                status: 409,
                data: { error: { code: 'INVITATION_ALREADY_QUEUED', message: 'unsafe' }, details },
            },
        });
        renderPage('ADMIN');

        fireEvent.click(await screen.findByRole('button', { name: 'Resend confirmation Ada Lovelace' }));

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('An invitation is already queued. Check the refreshed status before retrying.');
        expect(alert.textContent?.includes('formatted:')).toBe(expectsDate);
        expect(alert).not.toHaveTextContent('unsafe');
    });

    it('suppresses resend after a complaint and handles the re-consent policy error safely', async () => {
        mockTenantAccessAPI.getAll.mockResolvedValue({
            data: [{
                ...accessUser,
                invitation: { ...accessUser.invitation, status: 'COMPLAINED', executionStatus: 'FAILED', resendAllowed: true },
            }],
        });
        const view = renderPage('ADMIN');
        expect(await screen.findByText('Recipient reported spam')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Resend confirmation Ada Lovelace' })).not.toBeInTheDocument();
        view.unmount();

        mockTenantAccessAPI.resendConfirmation.mockRejectedValue({
            response: { status: 409, data: { error: { code: 'INVITATION_COMPLAINT_RECONSENT_REQUIRED', message: 'unsafe diagnostic' } } },
        });
        mockTenantAccessAPI.getAll.mockResolvedValue({ data: [accessUser] });
        renderPage('ADMIN');
        fireEvent.click(await screen.findByRole('button', { name: 'Resend confirmation Ada Lovelace' }));
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(
            'Do not resend yet. Contact the recipient through another channel and obtain consent first.',
        ));
        expect(mockToast.error.mock.calls.flat()).not.toContain('unsafe diagnostic');
    });

    it('classifies stale-version and authorization-epoch conflicts without treating arbitrary errors as conflicts', () => {
        expect(isAccessConflict({ response: { status: 409 } })).toBe(false);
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
        expect(screen.getByRole('heading', { level: 1, name: 'Access Management' })).toBeVisible();
        mockTenantAccessAPI.getAll.mockResolvedValueOnce({ data: [accessUser] });
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        await waitFor(() => expect(mockTenantAccessAPI.getAll).toHaveBeenCalled());
        view.unmount();
    });

    it('owns accessible mutation feedback and announces the specific busy user', async () => {
        let resolveMutation!: (value: { data: typeof accessUser }) => void;
        mockTenantAccessAPI.changeState.mockReturnValue(new Promise((resolve) => { resolveMutation = resolve; }));
        renderPage('ADMIN');

        const approve = await screen.findByRole('button', { name: 'Approve Ada Lovelace' });
        expect(approve).toHaveClass('min-h-11');
        fireEvent.click(approve);

        const row = screen.getByText('Ada Lovelace').closest('tr');
        await waitFor(() => expect(row).toHaveAttribute('aria-busy', 'true'));
        expect(screen.getByText('Updating Ada Lovelace')).toHaveClass('sr-only');
        const spinner = row?.querySelector('svg.animate-spin');
        expect(spinner).toHaveAttribute('aria-hidden', 'true');

        resolveMutation({ data: accessUser });
        await waitFor(() => expect(row).toHaveAttribute('aria-busy', 'false'));
        const success = screen.getByText('Account state updated');
        expect(success.closest('[aria-live="polite"]')).toBeInTheDocument();
        expect(mockToast.success).toHaveBeenCalledWith('Account state updated');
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

    it('treats an approve 5xx as uncertain and supports cancelling account creation', async () => {
        mockTenantAccessAPI.changeState.mockRejectedValue({ response: { status: 500, data: { error: { message: 'Service unavailable' } } } });
        renderPage('ADMIN');
        fireEvent.click(await screen.findByRole('button', { name: 'Approve Ada Lovelace' }));
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(
            'Neryth could not confirm whether the invitation was queued. Check the refreshed status before retrying.',
        ));

        fireEvent.click(screen.getByRole('button', { name: 'Create user' }));
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });
});
