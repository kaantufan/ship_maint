import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { mockApi } = vi.hoisted(() => ({
    mockApi: {
        personnel: { getAll: vi.fn() },
        ranks: { getAll: vi.fn() },
        facilities: { getAll: vi.fn() },
        parts: { getAll: vi.fn() },
    },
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
vi.mock('../hooks/useUndoToast', () => ({ useUndoToast: () => ({ showUndo: vi.fn() }) }));
vi.mock('../hooks/useCreateQueryModal', () => ({
    useCreateQueryModal: () => ({ isOpen: false, open: vi.fn(), close: vi.fn() }),
}));
vi.mock('../store/selectionStore', () => ({
    useSelectionStore: () => ({
        isSelectionMode: false,
        selectedIds: [],
        setSelectionMode: vi.fn(),
        toggleSelection: vi.fn(),
        isSelected: () => false,
        hasSelection: () => false,
        clearSelection: vi.fn(),
    }),
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => ({
            'personnel.tipDoubleClick': 'Use the Edit button on a personnel card to update details',
            'common.edit': 'Edit',
            'common.delete': 'Delete',
            'personnel.resetPassword': 'Reset password',
            'personnel.active': 'Active',
        } as Record<string, string>)[key] ?? key,
    }),
}));

import Personnel from './Personnel';
import { useAuthStore } from '../store/authStore';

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

describe('Personnel mobile edit affordance', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        useAuthStore.setState({
            token: 'token',
            refreshToken: 'refresh',
            isAuthenticated: true,
            user: {
                id: 'admin-1',
                email: 'admin@neryth.test',
                name: 'Admin',
                role: 'ADMIN',
                companyId: 'company-1',
                companyName: 'Neryth',
                rank: null,
            },
        });
        mockApi.personnel.getAll.mockResolvedValue({
            data: [{
                id: 'person-1',
                name: 'Ada Lovelace',
                email: 'ada@neryth.test',
                role: 'TECHNICIAN',
                status: 'ACTIVE',
                emailVerified: true,
                facilityAssignments: [],
            }],
        });
        mockApi.ranks.getAll.mockResolvedValue({ data: [] });
        mockApi.facilities.getAll.mockResolvedValue({ data: [] });
        mockApi.parts.getAll.mockResolvedValue({ data: [] });
    });

    it('replaces pointer-specific double-click guidance with a visible coarse-pointer edit action', async () => {
        renderPage();

        expect(await screen.findByText(/Use the Edit button on a personnel card/)).toBeInTheDocument();
        expect(screen.queryByText(/double-click/i)).not.toBeInTheDocument();

        const edit = await screen.findByRole('button', { name: 'Edit: Ada Lovelace' });
        expect(edit).toHaveClass('min-h-11', 'min-w-11', '[@media(pointer:coarse)]:w-auto');
        expect(edit).toHaveTextContent('Edit');

        expect(screen.queryByRole('button', { name: 'Delete: Ada Lovelace' })).not.toBeInTheDocument();
    });
});
