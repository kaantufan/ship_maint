import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const { mockApi } = vi.hoisted(() => ({
    mockApi: {
        personnel: { getAll: vi.fn(), update: vi.fn(), inlineUpdate: vi.fn() },
        ranks: { getAll: vi.fn() },
        facilities: { getAll: vi.fn() },
        parts: { getAll: vi.fn() },
    },
}));

vi.mock('../services/api', () => ({
    personnelAPI: mockApi.personnel,
    ranksAPI: mockApi.ranks,
    facilitiesAPI: mockApi.facilities,
    partsAPI: mockApi.parts,
}));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Facility', facilities: 'Facilities' }),
}));
vi.mock('../hooks/useSubscription', () => ({
    useSubscription: () => ({
        summary: undefined,
        usage: undefined,
        isLoading: true,
        isError: false,
        refetch: vi.fn(),
    }),
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: { defaultValue?: string }) => ({
            'personnel.title': 'Personnel',
            'personnel.subtitle': 'Operational responsibilities',
            'personnel.hint': 'Operational personnel',
            'personnel.tipDoubleClick': 'Use the Edit button',
            'personnel.editPersonnel': 'Edit personnel',
            'personnel.fullName': 'Full name',
            'register.fullNamePlaceholder': 'Full name',
            'personnel.rank': 'Rank',
            'personnel.facilityAssignments': 'Facility assignments',
            'personnel.componentResponsibilities': 'Component responsibilities',
            'personnel.responsibilitiesLoading': 'Loading component responsibilities...',
            'personnel.responsibilitiesLoadFailed': 'Could not load component responsibilities.',
            'personnel.noComponentsInFacility': 'No maintained components in this facility.',
            'personnel.selectFacilityForResponsibilities': 'Select a facility to assign component responsibilities.',
            'personnel.facilityAssignmentsUnassigned': 'Unassigned',
            'personnel.noFacilityAdded': 'No facility added yet',
            'personnel.noRanksDefined': 'No ranks defined yet.',
            'personnel.level': 'Level',
            'personnel.permissions': 'permissions',
            'personnel.responsibilityFacility': 'Responsibility facility',
            'personnel.noPersonnel': 'No personnel found',
            'personnel.startAdding': 'No operational personnel',
            'personnel.responsibilitiesInvalid': 'Some selected responsibilities are no longer available.',
            'personnel.removeUnavailableResponsibilities': 'Remove unavailable responsibilities',
            'accessManagement.title': 'Access Management',
            'roles.SUPER_ADMIN': 'Super Admin',
            'common.edit': 'Edit',
            'common.update': 'Update',
            'common.cancel': 'Cancel',
            'common.updated': 'Updated',
            'components.responsibilityHelp': 'Responsibilities do not grant access.',
            'components.retry': 'Retry',
        } as Record<string, string>)[key] ?? options?.defaultValue ?? key,
    }),
}));

import Personnel from './Personnel';
import { useAuthStore, type User } from '../store/authStore';

const targetPersonnel = {
    id: 'person-1',
    name: 'Ada Lovelace',
    email: 'ada@neryth.test',
    role: 'TECHNICIAN',
    rankId: 'rank-target',
    rank: { id: 'rank-target', name: 'Technician', level: 4 },
    status: 'PENDING',
    emailVerified: false,
    facilityAssignments: [{ facilityId: 'facility-a', facility: { id: 'facility-a', name: 'Facility A' } }],
    partAssignments: [],
};

function makeUser(role: User['role']): User {
    return {
        id: 'actor-1', email: 'actor@neryth.test', name: 'Actor', role,
        companyId: 'company-1', companyName: 'Neryth',
        rank: role === 'MANAGER'
            ? { id: 'rank-manager', name: 'Personnel Lead', level: 2, canApprove: false, canManagePersonnel: true, maxManageableLevel: 5 }
            : null,
    };
}

function renderPage() {
    const client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    return render(
        <MemoryRouter>
            <QueryClientProvider client={client}><Personnel /></QueryClientProvider>
        </MemoryRouter>,
    );
}

describe('Personnel capability-aware controls', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockApi.personnel.getAll.mockResolvedValue({ data: [targetPersonnel] });
        mockApi.personnel.update.mockResolvedValue({ data: targetPersonnel });
        mockApi.ranks.getAll.mockResolvedValue({ data: [{ id: 'rank-target', name: 'Technician', level: 4, permissions: [] }] });
        mockApi.facilities.getAll.mockResolvedValue({ data: [{ id: 'facility-a', name: 'Facility A' }] });
        mockApi.parts.getAll.mockResolvedValue({ data: [] });
        useAuthStore.setState({ token: 'token', refreshToken: 'refresh', isAuthenticated: true, user: makeUser('ADMIN') });
    });

    it('keeps operational rank editing available to a rank personnel manager while hiding account access fields', async () => {
        useAuthStore.setState({ user: makeUser('MANAGER') });
        const user = userEvent.setup();
        renderPage();

        const editButton = await screen.findByRole('button', { name: 'Edit: Ada Lovelace' });
        expect(mockApi.ranks.getAll).toHaveBeenCalledOnce();
        expect(screen.queryByRole('link', { name: 'Access Management' })).not.toBeInTheDocument();
        expect(screen.queryByText('ada@neryth.test')).not.toBeInTheDocument();
        expect(screen.queryByText('Pending')).not.toBeInTheDocument();

        await user.click(editButton);
        expect(await screen.findByRole('dialog', { name: 'Edit personnel' })).toBeInTheDocument();
        expect(screen.queryByPlaceholderText('user@example.com')).not.toBeInTheDocument();
        expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
        expect(screen.getByText('Rank', { selector: 'label' })).toBeInTheDocument();

        fireEvent.change(screen.getByPlaceholderText('Full name'), { target: { value: 'Grace Hopper' } });
        await user.click(screen.getByRole('button', { name: 'Update' }));
        await waitFor(() => expect(mockApi.personnel.update).toHaveBeenCalledWith('person-1', {
            name: 'Grace Hopper', rankId: 'rank-target', facilityIds: ['facility-a'], partIds: [],
        }));
    });

    it('shows the exact tenant ADMIN access link but no account lifecycle controls', async () => {
        renderPage();
        expect(await screen.findByRole('link', { name: 'Access Management' })).toHaveAttribute('href', '/access-management');
        expect(screen.queryByRole('button', { name: /Create personnel|Delete|Reset password|Approve|Resend confirmation|Select multiple/ })).not.toBeInTheDocument();
        // The API only sends account metadata to tenant admins, so only they see e-mail and account status on the card.
        expect(await screen.findByText('ada@neryth.test')).toBeInTheDocument();
        expect(screen.getByText('personnel.statusPending')).toBeInTheDocument();
        expect(mockApi.ranks.getAll).toHaveBeenCalledOnce();
    });

    it('searches personnel by e-mail as well as by name (tenant admin)', async () => {
        mockApi.personnel.getAll.mockResolvedValue({ data: [
            targetPersonnel,
            { ...targetPersonnel, id: 'person-2', name: 'Grace Hopper', email: 'grace@neryth.test' },
        ] });
        const user = userEvent.setup();
        renderPage();
        await screen.findByText('Grace Hopper');

        await user.type(screen.getByPlaceholderText('personnel.searchPlaceholder'), 'GRACE@');

        expect(screen.getByText('Grace Hopper')).toBeInTheDocument();
        expect(screen.queryByText('Ada Lovelace')).not.toBeInTheDocument();
    });

    it('does not expose operational edit controls to a viewer', async () => {
        useAuthStore.setState({ user: makeUser('VIEWER') });
        renderPage();
        await screen.findByText('Ada Lovelace');
        expect(screen.queryByRole('button', { name: 'Edit: Ada Lovelace' })).not.toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Access Management' })).not.toBeInTheDocument();
        expect(mockApi.ranks.getAll).not.toHaveBeenCalled();
    });
});
