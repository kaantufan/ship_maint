import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { mockApi, mockUseSubscription } = vi.hoisted(() => ({
    mockApi: {
        personnel: { getAll: vi.fn() },
        ranks: { getAll: vi.fn() },
        facilities: { getAll: vi.fn() },
        parts: { getAll: vi.fn() },
    },
    mockUseSubscription: vi.fn(),
}));

vi.mock('../services/api', () => ({
    personnelAPI: {
        ...mockApi.personnel,
        create: vi.fn(), update: vi.fn(), delete: vi.fn(), inlineUpdate: vi.fn(),
        resetPassword: vi.fn(), bulkDelete: vi.fn(), resendConfirmation: vi.fn(), approve: vi.fn(),
    },
    ranksAPI: mockApi.ranks,
    facilitiesAPI: mockApi.facilities,
    partsAPI: mockApi.parts,
}));
vi.mock('../hooks/useSubscription', () => ({ useSubscription: mockUseSubscription }));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Facility', facilities: 'Facilities', personnel: 'Personnel' }),
}));
vi.mock('../hooks/useCreateQueryModal', () => ({
    useCreateQueryModal: () => ({ isOpen: false, open: vi.fn(), close: vi.fn() }),
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown>) => {
            const values: Record<string, string> = {
                'personnel.capacity.title': 'Personnel capacity',
                'personnel.capacity.used': `${options?.used ?? 0} of ${options?.limit ?? 0} used`,
                'personnel.capacity.available': `${options?.count ?? 0} place available`,
                'personnel.capacity.full': 'No places available',
                'personnel.capacity.description': 'Only active accounts use a place.',
                'personnel.capacity.loadFailed': 'Capacity is unavailable.',
            };
            return values[key] ?? key;
        },
    }),
}));

import Personnel from './Personnel';
import { useAuthStore, type User } from '../store/authStore';

const usage = {
    usage: { activeUsers: 1 },
    limits: { maxUsers: 2 },
    percentages: { users: 50 },
};

function setUser(role: User['role']) {
    useAuthStore.setState({
        token: 'token',
        refreshToken: 'refresh',
        isAuthenticated: true,
        user: {
            id: 'actor-1',
            email: 'actor@neryth.test',
            name: 'Actor',
            role,
            companyId: 'company-1',
            companyName: 'Neryth',
            rank: role === 'MANAGER'
                ? { id: 'rank-1', name: 'Personnel Manager', level: 2, canApprove: false, canManagePersonnel: true }
                : null,
        },
    });
}

function renderPage() {
    const client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    return render(
        <MemoryRouter>
            <QueryClientProvider client={client}>
                <Personnel />
            </QueryClientProvider>
        </MemoryRouter>,
    );
}

describe('Personnel subscription capacity', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockApi.personnel.getAll.mockResolvedValue({ data: [] });
        mockApi.ranks.getAll.mockResolvedValue({ data: [] });
        mockApi.facilities.getAll.mockResolvedValue({ data: [] });
        mockApi.parts.getAll.mockResolvedValue({ data: [] });
        mockUseSubscription.mockReturnValue({
            summary: { planCode: 'evaluation' },
            usage,
            isLoading: false,
            isError: false,
            refetch: vi.fn(),
        });
    });

    it('shows used and available personnel places from the server-authoritative subscription usage', async () => {
        setUser('ADMIN');
        renderPage();

        const capacity = await screen.findByRole('region', { name: 'Personnel capacity' });
        expect(capacity).toHaveTextContent('1 of 2 used');
        expect(capacity).toHaveTextContent('1 place available');
        expect(screen.getByRole('progressbar', { name: 'Personnel capacity' })).toHaveAttribute('aria-valuenow', '50');
        expect(mockUseSubscription).toHaveBeenCalledWith({ enabled: true });
    });

    it('shows "no user limit" for an Enterprise tenant instead of 999 and the places left', async () => {
        mockUseSubscription.mockReturnValue({
            summary: { planCode: 'pro' },
            usage: { usage: { activeUsers: 3 }, limits: { maxUsers: 999 }, percentages: { users: 0.3 } },
            isLoading: false,
            isError: false,
            refetch: vi.fn(),
        });
        setUser('ADMIN');
        renderPage();

        const capacity = await screen.findByRole('region', { name: 'Personnel capacity' });
        expect(capacity).toHaveTextContent('3 · subscription.noUserLimit');
        expect(capacity).not.toHaveTextContent(/999|996|place available/);
        expect(screen.queryByRole('progressbar', { name: 'Personnel capacity' })).not.toBeInTheDocument();
    });

    it('does not request or expose company-wide subscription capacity to a personnel manager', async () => {
        setUser('MANAGER');
        renderPage();

        expect(await screen.findByText('personnel.noPersonnel')).toBeInTheDocument();
        expect(screen.queryByRole('region', { name: 'Personnel capacity' })).not.toBeInTheDocument();
        expect(mockUseSubscription).toHaveBeenCalledWith({ enabled: false });
    });
});
