import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const { mockApi } = vi.hoisted(() => ({
    mockApi: {
        personnel: {
            getAll: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(),
            inlineUpdate: vi.fn(), resetPassword: vi.fn(), bulkDelete: vi.fn(),
            resendConfirmation: vi.fn(), approve: vi.fn(),
        },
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
vi.mock('../hooks/useUndoToast', () => ({ useUndoToast: () => ({ showUndo: vi.fn() }) }));
vi.mock('../store/selectionStore', () => ({
    useSelectionStore: () => ({
        isSelectionMode: false, selectedIds: [], setSelectionMode: vi.fn(),
        toggleSelection: vi.fn(), isSelected: () => false, hasSelection: () => false,
        clearSelection: vi.fn(),
    }),
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => ({
            'personnel.title': 'Personnel',
            'personnel.create': 'Create personnel',
            'personnel.editPersonnel': 'Edit personnel',
            'personnel.newPersonnel': 'New personnel',
            'personnel.fullName': 'Full name',
            'personnel.role': 'Role',
            'personnel.rank': 'Rank',
            'personnel.facilityAssignments': 'Facility assignments',
            'personnel.componentResponsibilities': 'Component responsibilities',
            'personnel.responsibilityFacility': 'Responsibility facility',
            'personnel.selectFacilityForResponsibilities': 'Select a facility to assign component responsibilities.',
            'personnel.responsibilitiesLoading': 'Loading component responsibilities...',
            'personnel.responsibilitiesLoadFailed': 'Could not load component responsibilities.',
            'personnel.responsibilitiesInvalid': 'Some selected responsibilities are no longer available. Review them before saving.',
            'personnel.removeUnavailableResponsibilities': 'Remove unavailable responsibilities',
            'personnel.noComponentsInFacility': 'No maintained components in this facility.',
            'components.responsibilityHelp': 'Responsibilities distribute work and never grant facility access.',
            'components.retry': 'Retry',
            'personnel.roleADMIN': 'Admin',
            'personnel.roleMANAGER': 'Manager',
            'personnel.roleTECHNICIAN': 'Technician',
            'personnel.roleVIEWER': 'Viewer',
            'personnel.roleREQUESTER': 'Requester',
            'register.fullNamePlaceholder': 'Full name',
            'common.email': 'Email',
            'common.edit': 'Edit',
            'common.update': 'Update',
            'common.add': 'Add',
            'common.cancel': 'Cancel',
            'roles.TECHNICIAN': 'Technician',
        } as Record<string, string>)[key] ?? key,
    }),
}));

import Personnel from './Personnel';
import { useAuthStore, type User } from '../store/authStore';
import { queryKeys } from '../services/queryKeys';

const facilities = [
    { id: 'facility-a', name: 'Facility A' },
    { id: 'facility-b', name: 'Facility B' },
];
const partsByFacility: Record<string, Array<{ id: string; name: string }>> = {
    'facility-a': [{ id: 'part-a', name: 'Main Engine' }],
    'facility-b': [{ id: 'part-b', name: 'Emergency Generator' }],
};
const person = {
    id: 'person-1',
    name: 'Ada Lovelace',
    email: 'ada@neryth.test',
    role: 'TECHNICIAN',
    rankId: 'rank-1',
    rank: { id: 'rank-1', name: 'Technician', level: 4 },
    status: 'ACTIVE',
    emailVerified: true,
    facilityAssignments: facilities.map((facility) => ({ facilityId: facility.id, facility })),
    partAssignments: [
        { partId: 'part-a', part: { id: 'part-a', name: 'Main Engine' } },
        { part: { id: 'part-b', name: 'Emergency Generator' } },
    ],
};

function actor(role: User['role']): User {
    return {
        id: 'actor-1', email: 'actor@neryth.test', name: 'Actor', role,
        companyId: 'company-1', companyName: 'Neryth',
        rank: role === 'MANAGER'
            ? { id: 'manager-rank', name: 'Personnel Lead', level: 2, canApprove: false, canManagePersonnel: true, maxManageableLevel: 5 }
            : null,
    };
}

function renderPage(client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })) {
    return render(
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <QueryClientProvider client={client}><Personnel /></QueryClientProvider>
        </MemoryRouter>,
    );
}

describe('Personnel component responsibilities', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        useAuthStore.setState({
            token: 'token', refreshToken: 'refresh', isAuthenticated: true, user: actor('ADMIN'),
        });
        mockApi.personnel.getAll.mockResolvedValue({ data: [person] });
        mockApi.personnel.create.mockResolvedValue({ data: {} });
        mockApi.personnel.update.mockResolvedValue({ data: person });
        mockApi.ranks.getAll.mockResolvedValue({ data: [{ id: 'rank-1', name: 'Technician', level: 4, permissions: [] }] });
        mockApi.facilities.getAll.mockResolvedValue({ data: facilities });
        mockApi.parts.getAll.mockImplementation(async ({ facilityId, responsibility }: Record<string, string>) => ({
            data: partsByFacility[facilityId] ?? [],
            responsibility,
        }));
    });

    it('starts create empty and submits facilityIds plus partIds atomically as an admin', async () => {
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'Create personnel' }));
        expect(screen.getByText('Select a facility to assign component responsibilities.')).toBeInTheDocument();

        await user.type(screen.getByPlaceholderText('Full name'), 'Grace Hopper');
        await user.type(screen.getByPlaceholderText('user@example.com'), 'grace@neryth.test');
        await user.click(screen.getByRole('checkbox', { name: 'Facility A' }));
        expect(await screen.findByRole('checkbox', { name: 'Main Engine' })).not.toBeChecked();
        await user.click(screen.getByRole('checkbox', { name: 'Main Engine' }));
        await user.click(screen.getByRole('button', { name: 'Add' }));

        await waitFor(() => expect(mockApi.personnel.create).toHaveBeenCalledWith(expect.objectContaining({
            facilityIds: ['facility-a'], partIds: ['part-a'],
        })));
        expect(mockApi.parts.getAll).toHaveBeenCalledWith({ facilityId: 'facility-a', responsibility: 'all' });
    });

    it('hydrates exact edit IDs and includes them in the operational manager payload', async () => {
        useAuthStore.setState({ user: actor('MANAGER') });
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'Edit: Ada Lovelace' }));

        expect(await screen.findByRole('checkbox', { name: 'Main Engine' })).toBeChecked();
        await user.click(screen.getByRole('button', { name: 'Facility B' }));
        expect(await screen.findByRole('checkbox', { name: 'Emergency Generator' })).toBeChecked();
        await user.click(screen.getByRole('button', { name: 'Update' }));

        await waitFor(() => expect(mockApi.personnel.update).toHaveBeenCalledWith('person-1', {
            name: 'Ada Lovelace',
            facilityIds: ['facility-a', 'facility-b'],
            partIds: ['part-a', 'part-b'],
        }));
    });

    it('preserves other-facility selections, clears only removed-facility IDs, and never restores them on re-add', async () => {
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'Edit: Ada Lovelace' }));
        await screen.findByRole('checkbox', { name: 'Main Engine' });
        await user.click(screen.getByRole('button', { name: 'Facility B' }));
        await screen.findByRole('checkbox', { name: 'Emergency Generator' });

        await user.click(screen.getByRole('checkbox', { name: 'Facility A' }));
        expect(screen.queryByRole('checkbox', { name: 'Main Engine' })).not.toBeInTheDocument();
        expect(screen.getByRole('checkbox', { name: 'Facility B' })).toBeChecked();
        await user.click(screen.getByRole('checkbox', { name: 'Facility A' }));
        await user.click(screen.getByRole('button', { name: 'Facility A' }));
        expect(await screen.findByRole('checkbox', { name: 'Main Engine' })).not.toBeChecked();

        await user.click(screen.getByRole('button', { name: 'Update' }));
        await waitFor(() => expect(mockApi.personnel.update).toHaveBeenCalledWith(
            'person-1', expect.objectContaining({ partIds: ['part-b'] }),
        ));
    });

    it('renders loading, error with retry, and empty states without allowing an ambiguous submit', async () => {
        let resolveParts!: (value: { data: never[] }) => void;
        mockApi.parts.getAll.mockReturnValueOnce(new Promise((resolve) => { resolveParts = resolve; }));
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'Create personnel' }));
        await user.click(screen.getByRole('checkbox', { name: 'Facility A' }));
        expect(screen.getByText('Loading component responsibilities...')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
        resolveParts({ data: [] });
        expect(await screen.findByText('No maintained components in this facility.')).toBeInTheDocument();

        mockApi.parts.getAll.mockRejectedValueOnce(new Error('boom'));
        await user.click(screen.getByRole('checkbox', { name: 'Facility B' }));
        await user.click(screen.getByRole('button', { name: 'Facility B' }));
        expect(await screen.findByText('Could not load component responsibilities.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
        mockApi.parts.getAll.mockResolvedValueOnce({ data: partsByFacility['facility-b'] });
        await user.click(screen.getByRole('button', { name: 'Retry' }));
        expect(await screen.findByRole('checkbox', { name: 'Emergency Generator' })).toBeInTheDocument();
    });

    it('surfaces a hidden-facility fetch failure and retries that exact facility while A remains active', async () => {
        let rejectFacilityB!: (reason: Error) => void;
        let facilityBAttempts = 0;
        mockApi.parts.getAll.mockImplementation(({ facilityId }: Record<string, string>) => {
            if (facilityId === 'facility-a') return Promise.resolve({ data: partsByFacility['facility-a'] });
            facilityBAttempts += 1;
            if (facilityBAttempts === 1) {
                return new Promise((_, reject) => { rejectFacilityB = reject; });
            }
            return Promise.resolve({ data: partsByFacility['facility-b'] });
        });
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'Create personnel' }));
        await user.click(screen.getByRole('checkbox', { name: 'Facility A' }));
        await screen.findByRole('checkbox', { name: 'Main Engine' });
        await user.click(screen.getByRole('checkbox', { name: 'Facility B' }));

        expect(screen.getByRole('button', { name: 'Facility A' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByText('Loading component responsibilities...')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
        rejectFacilityB(new Error('facility B failed'));
        expect(await screen.findByText('Could not load component responsibilities.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();

        await user.click(screen.getByRole('button', { name: 'Retry' }));
        await waitFor(() => expect(facilityBAttempts).toBe(2));
        expect(mockApi.parts.getAll.mock.calls.filter(([params]) => params.facilityId === 'facility-b')).toEqual([
            [{ facilityId: 'facility-b', responsibility: 'all' }],
            [{ facilityId: 'facility-b', responsibility: 'all' }],
        ]);
        await waitFor(() => expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled());
    });

    it('fails closed for an edit-hydrated unknown part and cannot be bypassed by direct submit', async () => {
        mockApi.personnel.getAll.mockResolvedValue({
            data: [{ ...person, facilityAssignments: [person.facilityAssignments[0]], partAssignments: [{ partId: 'stale-part' }] }],
        });
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'Edit: Ada Lovelace' }));
        await screen.findByRole('checkbox', { name: 'Main Engine' });
        expect(screen.getByRole('button', { name: 'Update' })).toBeDisabled();
        expect(screen.getByText('Some selected responsibilities are no longer available. Review them before saving.')).toBeInTheDocument();

        fireEvent.submit(screen.getByRole('button', { name: 'Update' }).closest('form')!);
        expect(mockApi.personnel.update).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: 'Remove unavailable responsibilities' }));
        expect(screen.queryByText('Some selected responsibilities are no longer available. Review them before saving.')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Update' })).toBeEnabled();
    });

    it('makes hydrated responsibilities actionable when the edited person has no facilities', async () => {
        mockApi.personnel.getAll.mockResolvedValue({
            data: [{
                ...person,
                facilityAssignments: [],
                partAssignments: [{ partId: 'orphaned-part' }],
            }],
        });
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'Edit: Ada Lovelace' }));

        expect(screen.getByText('Select a facility to assign component responsibilities.')).toBeInTheDocument();
        expect(screen.getByText('Some selected responsibilities are no longer available. Review them before saving.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Update' })).toBeDisabled();
        fireEvent.submit(screen.getByRole('button', { name: 'Update' }).closest('form')!);
        expect(mockApi.personnel.update).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: 'Remove unavailable responsibilities' }));
        expect(screen.queryByText('Some selected responsibilities are no longer available. Review them before saving.')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Update' })).toBeEnabled();
        await user.click(screen.getByRole('button', { name: 'Update' }));

        await waitFor(() => expect(mockApi.personnel.update).toHaveBeenCalledWith(
            'person-1', expect.objectContaining({ facilityIds: [], partIds: [] }),
        ));
    });

    it('hides stale cached options and fails closed until an authoritative refetch resolves', async () => {
        mockApi.personnel.getAll.mockResolvedValue({
            data: [{
                ...person,
                facilityAssignments: [person.facilityAssignments[0]],
                partAssignments: [{ partId: 'part-a', part: { id: 'part-a', name: 'Main Engine' } }],
            }],
        });
        let resolveParts!: (value: { data: Array<{ id: string; name: string }> }) => void;
        mockApi.parts.getAll.mockReturnValueOnce(new Promise((resolve) => { resolveParts = resolve; }));
        const client = new QueryClient({
            defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
        });
        client.setQueryData(
            queryKeys.parts.byFacilityResponsibility('facility-a', 'all'),
            { data: [{ id: 'stale-part', name: 'Stale cached component' }] },
        );
        const user = userEvent.setup();
        renderPage(client);
        await user.click(await screen.findByRole('button', { name: 'Edit: Ada Lovelace' }));

        expect(await screen.findByText('Loading component responsibilities...')).toBeInTheDocument();
        expect(screen.queryByRole('checkbox', { name: 'Stale cached component' })).not.toBeInTheDocument();
        expect(screen.getByRole('checkbox', { name: 'Facility A' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Update' })).toBeDisabled();
        fireEvent.submit(screen.getByRole('button', { name: 'Update' }).closest('form')!);
        expect(mockApi.personnel.update).not.toHaveBeenCalled();

        resolveParts({ data: partsByFacility['facility-a'] });
        expect(await screen.findByRole('checkbox', { name: 'Main Engine' })).toBeChecked();
        await waitFor(() => {
            expect(screen.getByRole('checkbox', { name: 'Facility A' })).toBeEnabled();
            expect(screen.getByRole('button', { name: 'Update' })).toBeEnabled();
        });
    });

    it('does not leak selections after closing and reopening the modal', async () => {
        mockApi.personnel.getAll.mockResolvedValue({ data: [] });
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'Create personnel' }));
        await user.click(screen.getByRole('checkbox', { name: 'Facility A' }));
        await user.click(await screen.findByRole('checkbox', { name: 'Main Engine' }));
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
        await user.click(screen.getByRole('button', { name: 'Create personnel' }));
        expect(screen.getByRole('checkbox', { name: 'Facility A' })).not.toBeChecked();
        expect(screen.queryByRole('checkbox', { name: 'Main Engine' })).not.toBeInTheDocument();
    });

    it('keeps the facility selector keyboard operable and the responsibility panel narrow-screen safe', async () => {
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'Edit: Ada Lovelace' }));
        const selector = await screen.findByRole('group', { name: 'Responsibility facility' });
        expect(selector).toHaveClass('flex-wrap', 'min-w-0');
        const facilityB = within(selector).getByRole('button', { name: 'Facility B' });
        facilityB.focus();
        await user.keyboard('{Enter}');
        expect(await screen.findByRole('checkbox', { name: 'Emergency Generator' })).toBeInTheDocument();
        expect(screen.getByTestId('component-responsibilities')).toHaveClass('min-w-0', 'overflow-hidden');
    });
});
