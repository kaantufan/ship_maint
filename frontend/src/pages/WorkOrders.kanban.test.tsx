import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import WorkOrders from './WorkOrders';
import { useAuthStore, type User } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';

const api = vi.hoisted(() => ({
    getAll: vi.fn(),
    getStats: vi.fn(),
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key}|${JSON.stringify(opts)}` : key),
    }),
}));
vi.mock('../services/api', () => ({
    workOrdersAPI: api,
    facilitiesAPI: { getAll: vi.fn().mockResolvedValue({ data: [] }) },
    personnelAPI: { getAll: vi.fn() },
}));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ workOrders: 'Work Orders', facilities: 'Facilities', parts: 'Parts' }),
}));
vi.mock('../components/WorkOrderCreateModal', () => ({ default: () => null }));

const user: User = {
    id: 'u1', email: 'a@b.c', name: 'Admin', role: 'ADMIN',
    rank: { id: 'r', name: 'r', level: 1, canApprove: false, permissions: [] },
    companyId: 'c1', companyName: 'Neryth',
};

const wo = (id: string, status: string) => ({
    id, workOrderNumber: id.toUpperCase(), type: 'CORRECTIVE', priority: 'LOW', status,
    title: `${status} ${id}`, checklist: [], createdAt: '2026-01-01T00:00:00.000Z',
});

// Server fixture: 150 COMPLETED orders (cap is 100 per request), 1 DRAFT, 1 OPEN.
const fixture: Record<string, { rows: ReturnType<typeof wo>[]; total: number }> = {
    DRAFT: { rows: [wo('d1', 'DRAFT')], total: 1 },
    OPEN: { rows: [wo('o1', 'OPEN')], total: 1 },
    IN_PROGRESS: { rows: [], total: 0 },
    ON_HOLD: { rows: [], total: 0 },
    COMPLETED: { rows: Array.from({ length: 100 }, (_, i) => wo(`c${i}`, 'COMPLETED')), total: 150 },
};

function renderPage() {
    useAuthStore.setState({ user, isAuthenticated: true });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={['/work-orders']}><WorkOrders /></MemoryRouter>
        </QueryClientProvider>,
    );
}

beforeEach(() => {
    api.getAll.mockReset();
    api.getStats.mockReset().mockResolvedValue({ data: null });
    api.getAll.mockImplementation(async (params: Record<string, unknown>) => {
        const col = fixture[params.status as string] ?? { rows: [wo('x', 'OPEN')], total: 1 };
        return { data: col.rows, pagination: { page: 1, limit: Number(params.limit ?? 20), total: col.total, pages: 1 } };
    });
    useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
});

describe('WorkOrders Kanban board (FUN-07)', () => {
    it('queries every status column separately at the server page cap, including DRAFT', async () => {
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: 'workOrders.kanbanView' }));
        await waitFor(() => expect(screen.getByRole('link', { name: /DRAFT d1/ })).toBeInTheDocument());

        const boardCalls = api.getAll.mock.calls.map(([p]) => p).filter((p) => p.limit === 100);
        expect(boardCalls.map((p) => p.status).sort()).toEqual(['COMPLETED', 'DRAFT', 'IN_PROGRESS', 'ON_HOLD', 'OPEN']);
    });

    it('shows an explicit "showing N of M" indicator when a column exceeds the cap', async () => {
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: 'workOrders.kanbanView' }));
        const indicator = await screen.findByText(/workOrders\.columnShowing\|.*"shown":100.*"total":150/);
        expect(indicator).toBeInTheDocument();
        // Complete columns do not get the indicator.
        expect(screen.getAllByText(/workOrders\.columnShowing/)).toHaveLength(1);
    });

    it('reports the true column total, not the loaded row count', async () => {
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: 'workOrders.kanbanView' }));
        await screen.findByText('150');
        const doneHeader = screen.getByText('150').parentElement as HTMLElement;
        expect(within(doneHeader).getByText('150')).toBeInTheDocument();
    });

    it('applies the active filters to every column query', async () => {
        renderPage();
        fireEvent.change(screen.getByLabelText('workOrders.priority'), { target: { value: 'HIGH' } });
        fireEvent.click(screen.getByRole('button', { name: 'workOrders.kanbanView' }));
        await waitFor(() => expect(screen.getByRole('link', { name: /DRAFT d1/ })).toBeInTheDocument());
        const boardCalls = api.getAll.mock.calls.map(([p]) => p).filter((p) => p.limit === 100);
        expect(boardCalls.length).toBe(5);
        expect(boardCalls.every((p) => p.priority === 'HIGH')).toBe(true);
    });
});
