import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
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
            'personnel.rank': 'Rank',
            'personnel.facilityAssignments': 'Facility assignments',
            'personnel.componentResponsibilities': 'Component responsibilities',
            'personnel.responsibilityFacility': 'Responsibility facility',
            'personnel.selectFacilityForResponsibilities': 'Select a facility to assign component responsibilities.',
            'personnel.responsibilitiesLoading': 'Loading component responsibilities...',
            'personnel.responsibilitiesLoadFailed': 'Could not load component responsibilities.',
            'personnel.noComponentsInFacility': 'No maintained components in this facility.',
            'personnel.responsibilitiesInvalid': 'Some selected responsibilities are no longer available. Review them before saving.',
            'personnel.removeUnavailableResponsibilities': 'Remove unavailable responsibilities',
            'personnel.facilityAssignmentsUnassigned': 'Unassigned',
            'personnel.noFacilityAdded': 'No facility added yet',
            'personnel.noRanksDefined': 'No ranks defined yet.',
            'personnel.level': 'Level',
            'personnel.permissions': 'permissions',
            'personnel.noPersonnel': 'No personnel found',
            'personnel.startAdding': 'No operational personnel',
            'components.responsibilityHelp': 'Responsibilities do not grant access.',
            'components.retry': 'Retry',
            'common.edit': 'Edit',
            'common.update': 'Update',
            'common.cancel': 'Cancel',
            'common.updated': 'Updated',
            'accessManagement.title': 'Access Management',
            'roles.SUPER_ADMIN': 'Super Admin',
        } as Record<string, string>)[key] ?? options?.defaultValue ?? key,
    }),
}));

import Personnel from './Personnel';
import { useAuthStore } from '../store/authStore';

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
    rankId: 'rank-1',
    rank: { id: 'rank-1', name: 'Technician', level: 4 },
    facilityAssignments: facilities.map((facility) => ({ facilityId: facility.id, facility })),
    partAssignments: [
        { partId: 'part-a', part: { id: 'part-a', name: 'Main Engine' } },
        { partId: 'part-b', part: { id: 'part-b', name: 'Emergency Generator' } },
    ],
};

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

describe('Personnel component responsibilities', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        useAuthStore.setState({
            token: 'token', refreshToken: 'refresh', isAuthenticated: true,
            user: {
                id: 'admin-1', email: 'admin@neryth.test', name: 'Admin', role: 'ADMIN',
                companyId: 'company-1', companyName: 'Neryth', rank: null,
            },
        });
        mockApi.personnel.getAll.mockResolvedValue({ data: [person] });
        mockApi.personnel.update.mockResolvedValue({ data: person });
        mockApi.ranks.getAll.mockResolvedValue({ data: [{ id: 'rank-1', name: 'Technician', level: 4, permissions: [] }] });
        mockApi.facilities.getAll.mockResolvedValue({ data: facilities });
        mockApi.parts.getAll.mockImplementation(async ({ facilityId }: { facilityId: string }) => ({ data: partsByFacility[facilityId] ?? [] }));
    });

    it('hydrates exact edit IDs and sends only operational fields', async () => {
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'Edit: Ada Lovelace' }));
        expect(await screen.findByRole('checkbox', { name: 'Main Engine' })).toBeChecked();
        await user.click(screen.getByRole('button', { name: 'Facility B' }));
        expect(await screen.findByRole('checkbox', { name: 'Emergency Generator' })).toBeChecked();
        await user.click(screen.getByRole('button', { name: 'Update' }));

        await waitFor(() => expect(mockApi.personnel.update).toHaveBeenCalledWith('person-1', {
            name: 'Ada Lovelace', rankId: 'rank-1', facilityIds: ['facility-a', 'facility-b'], partIds: ['part-a', 'part-b'],
        }));
    });

    it('preserves other-facility selections and clears only removed-facility IDs', async () => {
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'Edit: Ada Lovelace' }));
        await screen.findByRole('checkbox', { name: 'Main Engine' });
        await user.click(screen.getByRole('button', { name: 'Facility B' }));
        await screen.findByRole('checkbox', { name: 'Emergency Generator' });
        await user.click(screen.getByRole('checkbox', { name: 'Facility A' }));
        expect(screen.queryByRole('checkbox', { name: 'Main Engine' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('checkbox', { name: 'Facility A' }));
        await user.click(screen.getByRole('button', { name: 'Facility A' }));
        expect(await screen.findByRole('checkbox', { name: 'Main Engine' })).not.toBeChecked();
        await user.click(screen.getByRole('button', { name: 'Update' }));
        await waitFor(() => expect(mockApi.personnel.update).toHaveBeenCalledWith('person-1', expect.objectContaining({ partIds: ['part-b'] })));
    });

    it('fails closed while the authoritative responsibility fetch is pending or fails', async () => {
        let resolveParts!: (value: { data: Array<{ id: string; name: string }> }) => void;
        mockApi.parts.getAll.mockReturnValueOnce(new Promise((resolve) => { resolveParts = resolve; }));
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'Edit: Ada Lovelace' }));
        expect(await screen.findByText('Loading component responsibilities...')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Update' })).toBeDisabled();
        resolveParts({ data: partsByFacility['facility-a'] });
        expect(await screen.findByRole('checkbox', { name: 'Main Engine' })).toBeChecked();
        await waitFor(() => expect(screen.getByRole('button', { name: 'Update' })).toBeEnabled());
    });

    it('blocks an unknown hydrated part until the user removes it', async () => {
        mockApi.personnel.getAll.mockResolvedValue({
            data: [{
                ...person,
                facilityAssignments: [{ facilityId: facilities[0].id, facility: facilities[0] }],
                partAssignments: [{ partId: 'stale-part' }],
            }],
        });
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'Edit: Ada Lovelace' }));
        await screen.findByRole('checkbox', { name: 'Main Engine' });
        expect(screen.getByRole('button', { name: 'Update' })).toBeDisabled();
        expect(screen.getByText(/Some selected responsibilities/)).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Remove unavailable responsibilities' }));
        await user.click(screen.getByRole('button', { name: 'Update' }));
        await waitFor(() => expect(mockApi.personnel.update).toHaveBeenCalledWith('person-1', expect.objectContaining({ partIds: [] })));
    });

    it('does not leak responsibility selections after closing and reopening an edit', async () => {
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'Edit: Ada Lovelace' }));
        await screen.findByRole('checkbox', { name: 'Main Engine' });
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
        await user.click(await screen.findByRole('button', { name: 'Edit: Ada Lovelace' }));
        expect(await screen.findByRole('checkbox', { name: 'Main Engine' })).toBeChecked();
        await user.click(screen.getByRole('button', { name: 'Facility B' }));
        expect(screen.getByRole('checkbox', { name: 'Emergency Generator' })).toBeChecked();
    });

    it('keeps the responsibility facility selector keyboard-operable and narrow-screen safe', async () => {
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
