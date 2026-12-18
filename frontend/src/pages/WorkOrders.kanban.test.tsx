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
    CANCELLED: { rows: [wo('x1', 'CANCELLED')], total: 1 },
    COMPLETED: { rows: Array.from({ length: 100 }, (_, i) => wo(`c${i}`, 'COMPLETED')), total: 150 },
};

function renderPage() {
    useAuthStore.setState({ user, isAuthenticated: true });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={['/work-orders']}><WorkOrders /></MemoryRouter>
        </QueryClientProvider>,
    );
    return client;
}

const boardCalls = () => api.getAll.mock.calls.map(([p]) => p).filter((p) => p.limit === 100);
const listCalls = () => api.getAll.mock.calls.map(([p]) => p).filter((p) => p.limit !== 100);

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

    describe('failed columns, filters and query gating (REV-F-06)', () => {
        const defaultImpl = () => api.getAll.getMockImplementation()!;

        it('shows an inline error and retry for a failed column while the others stay usable', async () => {
            const ok = defaultImpl();
            api.getAll.mockImplementation(async (params: Record<string, unknown>) => {
                if (params.status === 'OPEN') throw new Error('boom');
                return ok(params);
            });
            renderPage();
            fireEvent.click(await screen.findByRole('button', { name: 'workOrders.kanbanView' }));

            const alert = await screen.findByRole('alert');
            expect(within(alert).getByText('workOrders.columnLoadFailed')).toBeInTheDocument();
            // Other columns render their cards; the page-level empty state is not shown.
            expect(screen.getByRole('link', { name: /DRAFT d1/ })).toBeInTheDocument();
            expect(screen.queryByText('workOrders.noWorkOrders')).not.toBeInTheDocument();

            // Retry re-requests only the failed column and recovers.
            api.getAll.mockImplementation(ok);
            api.getAll.mockClear();
            fireEvent.click(within(alert).getByRole('button', { name: 'common.retry' }));
            await waitFor(() => expect(screen.getByRole('link', { name: /OPEN o1/ })).toBeInTheDocument());
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
            expect(api.getAll.mock.calls.map(([p]) => p.status)).toEqual(['OPEN']);
        });

        it('shows the page-level empty state only when every column loaded and all are empty', async () => {
            api.getAll.mockImplementation(async (params: Record<string, unknown>) => ({
                data: [], pagination: { page: 1, limit: Number(params.limit ?? 20), total: 0, pages: 0 },
            }));
            renderPage();
            fireEvent.click(await screen.findByRole('button', { name: 'workOrders.kanbanView' }));
            expect(await screen.findByText('workOrders.noWorkOrders')).toBeInTheDocument();
        });

        it('does not show the empty state when all columns are empty but one failed', async () => {
            api.getAll.mockImplementation(async (params: Record<string, unknown>) => {
                if (params.status === 'COMPLETED') throw new Error('boom');
                return { data: [], pagination: { page: 1, limit: 100, total: 0, pages: 0 } };
            });
            renderPage();
            fireEvent.click(await screen.findByRole('button', { name: 'workOrders.kanbanView' }));
            await screen.findByRole('alert');
            expect(screen.queryByText('workOrders.noWorkOrders')).not.toBeInTheDocument();
        });

        it('gives a status filter that has no board column (CANCELLED) a column of its own', async () => {
            renderPage();
            fireEvent.change(screen.getByLabelText('workOrders.status'), { target: { value: 'CANCELLED' } });
            fireEvent.click(screen.getByRole('button', { name: 'workOrders.kanbanView' }));
            await waitFor(() => expect(boardCalls().map((p) => p.status)).toEqual(['CANCELLED']));
            expect(await screen.findByRole('link', { name: /CANCELLED x1/ })).toBeInTheDocument();
        });

        it('runs only the active view\'s queries and refreshes the right ones on invalidation', async () => {
            const client = renderPage();
            // List view: one list call, no board calls; stats always loaded.
            await waitFor(() => expect(listCalls()).toHaveLength(1));
            expect(boardCalls()).toHaveLength(0);
            expect(api.getStats).toHaveBeenCalledTimes(1);

            // Kanban: five board calls, no new list call.
            fireEvent.click(screen.getByRole('button', { name: 'workOrders.kanbanView' }));
            await waitFor(() => expect(boardCalls()).toHaveLength(5));
            expect(listCalls()).toHaveLength(1);

            // A status change elsewhere invalidates ['workOrders']: only the board (+ stats) refetch.
            api.getAll.mockClear();
            api.getStats.mockClear();
            await client.invalidateQueries({ queryKey: ['workOrders'] });
            await waitFor(() => expect(boardCalls()).toHaveLength(5));
            expect(listCalls()).toHaveLength(0);
            expect(api.getStats).toHaveBeenCalledTimes(1);

            // Back to the list: the stale list query refetches on mount, board stays quiet.
            api.getAll.mockClear();
            fireEvent.click(screen.getByRole('button', { name: 'workOrders.listView' }));
            await waitFor(() => expect(listCalls()).toHaveLength(1));
            expect(boardCalls()).toHaveLength(0);
        });
    });
});

const lastOf = <T,>(calls: T[]): T | undefined => calls[calls.length - 1];

describe('WorkOrders quick filters', () => {
    it('sends the due window to the list and to every board column, one window at a time', async () => {
        renderPage();
        await waitFor(() => expect(listCalls()).toHaveLength(1));
        expect(screen.queryByRole('button', { name: 'workOrders.quickFilters.mine' })).not.toBeInTheDocument();

        const overdue = screen.getByRole('button', { name: 'workOrders.quickFilters.overdue' });
        const week = screen.getByRole('button', { name: 'workOrders.quickFilters.week' });
        fireEvent.click(overdue);
        expect(overdue).toHaveAttribute('aria-pressed', 'true');
        await waitFor(() => expect(lastOf(listCalls())).toEqual(expect.objectContaining({ due: 'overdue', page: 1 })));

        fireEvent.click(week);
        expect(overdue).toHaveAttribute('aria-pressed', 'false');
        expect(week).toHaveAttribute('aria-pressed', 'true');
        await waitFor(() => expect(lastOf(listCalls())).toEqual(expect.objectContaining({ due: 'week' })));

        api.getAll.mockClear();
        fireEvent.click(screen.getByRole('button', { name: 'workOrders.kanbanView' }));
        await waitFor(() => expect(boardCalls()).toHaveLength(5));
        expect(boardCalls().every((p) => p.due === 'week')).toBe(true);

        fireEvent.click(week);
        expect(week).toHaveAttribute('aria-pressed', 'false');
        await waitFor(() => expect(lastOf(boardCalls())).not.toHaveProperty('due'));
    });

    it('lets a technician combine "assigned to me" with a due window and clear both', async () => {
        renderPage();
        useAuthStore.setState({ user: { ...user, id: 'tech-1', role: 'TECHNICIAN' } });
        const mine = await screen.findByRole('button', { name: 'workOrders.quickFilters.mine' });
        fireEvent.click(mine);
        fireEvent.click(screen.getByRole('button', { name: 'workOrders.quickFilters.overdue' }));
        await waitFor(() => expect(lastOf(listCalls())).toEqual(expect.objectContaining({ assignedToId: 'tech-1', due: 'overdue' })));

        fireEvent.click(screen.getAllByRole('button', { name: 'common.clearFilters' })[0]);
        expect(mine).toHaveAttribute('aria-pressed', 'false');
        await waitFor(() => {
            const last = lastOf(listCalls());
            expect(last).not.toHaveProperty('assignedToId');
            expect(last).not.toHaveProperty('due');
        });
    });
});
