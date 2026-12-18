import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import WorkOrders from './WorkOrders';
import { useAuthStore, type User, type UserRole } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';

const queryState = vi.hoisted(() => ({
    workOrders: undefined as any,
    facilities: undefined as any,
    personnel: undefined as any,
    board: undefined as Record<string, { items: unknown[]; total: number }> | undefined,
    workOrdersKey: undefined as readonly unknown[] | undefined,
    /** The list request fails (network). */
    listFails: false,
    /** Kanban columns whose request fails, and columns the page had no data for yet. */
    boardFails: [] as string[],
    boardUnseeded: [] as string[],
}));

vi.mock('@tanstack/react-query', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@tanstack/react-query')>();
    return {
        ...actual,
        // The board columns also run through the real hook; `initialData` is what each column already had.
        useQueries: ({ queries }: { queries: Array<{ queryKey: readonly unknown[] }> }) => actual.useQueries({
            queries: queries.map((options) => {
                const status = (options.queryKey[2] as { status: string }).status;
                return {
                    ...options,
                    initialData: queryState.boardUnseeded.includes(status) ? undefined : queryState.board?.[status] ?? { items: [], total: 0 },
                    staleTime: Infinity,
                    retry: false,
                };
            }),
        }),
        useQuery: (options: { queryKey: readonly unknown[] }) => {
            const { queryKey } = options;
            const root = queryKey[0];
            if (root === 'workOrders' && queryKey[1] === 'stats') {
                return { data: queryState.workOrders?.stats ?? null, isLoading: false };
            }
            if (root === 'workOrders') {
                queryState.workOrdersKey = queryKey;
                // The list runs through the real useQuery so its error states are TanStack's own;
                // `initialData` is what the page already had before (none: a first load).
                return actual.useQuery({ ...options, initialData: queryState.workOrders, staleTime: Infinity, retry: false });
            }
            if (root === 'facilities') return { data: queryState.facilities, isLoading: false };
            if (root === 'personnel') return { data: queryState.personnel, isLoading: false };
            return { data: undefined, isLoading: false };
        },
    };
});

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('../services/api', () => ({
    workOrdersAPI: {
        getAll: vi.fn((params?: { status?: string }) => (queryState.listFails || queryState.boardFails.includes(params?.status ?? '')
            ? Promise.reject(Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' }))
            : Promise.resolve({
                data: (queryState.workOrders?.workOrders ?? []).filter((row: { status: string }) => !params?.status || row.status === params.status),
                pagination: queryState.workOrders?.pagination,
            }))),
        getStats: vi.fn(),
    },
    facilitiesAPI: { getAll: vi.fn() },
    personnelAPI: { getAll: vi.fn() },
}));

vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({
        workOrders: 'Sector Work Orders',
        facilities: 'Facilities',
        parts: 'Parts',
    }),
}));

vi.mock('../components/WorkOrderCreateModal', () => ({
    default: ({ isOpen }: { isOpen: boolean }) =>
        isOpen ? <div data-testid="work-order-create-modal" /> : null,
}));

const makeUser = (role: UserRole, permissions: string[] = []): User => ({
    id: `user-${role}`,
    email: `${role.toLowerCase()}@example.com`,
    name: role,
    role,
    rank: {
        id: `rank-${role}`,
        name: role,
        level: 1,
        canApprove: false,
        permissions,
    },
    companyId: 'company-1',
    companyName: 'Neryth',
});

function LocationProbe() {
    const location = useLocation();
    return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

function renderFor(user: User, path = '/work-orders?create=true') {
    useAuthStore.setState({ user, isAuthenticated: true });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const view = render(
        <QueryClientProvider client={client}>
        <MemoryRouter
            initialEntries={[path]}
        >
            <Routes>
                <Route path="/work-orders" element={<><WorkOrders /><LocationProbe /></>} />
            </Routes>
        </MemoryRouter>
        </QueryClientProvider>,
    );
    return { ...view, client };
}

beforeEach(() => {
    // An empty list the page already had; set to undefined for a first load.
    queryState.workOrders = { workOrders: [] };
    queryState.board = undefined;
    queryState.listFails = false;
    queryState.boardFails = [];
    queryState.boardUnseeded = [];
    queryState.facilities = { data: [{ id: 'facility-1', name: 'North Plant' }] };
    queryState.personnel = { data: [] };
    useAuthStore.setState({ user: null, isAuthenticated: false, token: null, refreshToken: null });
    useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
});

describe('WorkOrders premium task surface', () => {
    it('uses the sector terminology identity for the page heading', () => {
        renderFor(makeUser('VIEWER'), '/work-orders');

        expect(screen.getByRole('heading', { level: 1, name: 'Sector Work Orders' }))
            .toBeInTheDocument();
    });

    it('keeps the empty-state heading directly below the page heading', () => {
        renderFor(makeUser('VIEWER'), '/work-orders');

        expect(screen.getByRole('heading', { level: 2, name: 'workOrders.noWorkOrders' }))
            .toBeInTheDocument();
        expect(screen.queryByRole('heading', { level: 3, name: 'workOrders.noWorkOrders' }))
            .not.toBeInTheDocument();
    });

    it('says the list failed to load, with a retry, instead of "no work orders"', async () => {
        queryState.workOrders = undefined;
        queryState.listFails = true;
        renderFor(makeUser('VIEWER'), '/work-orders');

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('workOrders.loadFailed');
        expect(screen.queryByText('workOrders.noWorkOrders')).not.toBeInTheDocument();

        queryState.listFails = false;
        fireEvent.click(within(alert).getByRole('button', { name: 'common.retry' }));
        expect(await screen.findByText('workOrders.noWorkOrders')).toBeInTheDocument();
    });

    it('keeps the listed work orders when a background refresh fails, and says they may be out of date', async () => {
        queryState.workOrders = {
            workOrders: [{ id: 'wo-1', workOrderNumber: 'WO-1', title: 'Pump seal', status: 'OPEN', priority: 'HIGH', type: 'CORRECTIVE', checklist: [] }],
            pagination: { page: 1, limit: 20, total: 1, pages: 1 },
        };
        const { client } = renderFor(makeUser('VIEWER'), '/work-orders');
        expect(screen.getByText('Pump seal')).toBeInTheDocument();

        queryState.listFails = true;
        await act(async () => {
            await client.refetchQueries({ queryKey: ['workOrders'] });
        });

        const notice = await screen.findByRole('alert');
        expect(notice).toHaveTextContent('common.refreshFailed');
        expect(screen.getByText('Pump seal')).toBeInTheDocument();
        expect(screen.queryByText('workOrders.loadFailed')).not.toBeInTheDocument();

        queryState.listFails = false;
        fireEvent.click(within(notice).getByRole('button', { name: 'common.retry' }));
        await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    });

    it('keeps kanban cards on a failed background refresh; only a column that never loaded shows its own retry', async () => {
        const row = { id: 'wo-1', workOrderNumber: 'WO-1', title: 'Pump seal', status: 'OPEN', priority: 'HIGH', type: 'CORRECTIVE', checklist: [] };
        queryState.workOrders = { workOrders: [row], stats: null };
        queryState.board = { OPEN: { items: [row], total: 1 } };
        queryState.boardUnseeded = ['IN_PROGRESS'];
        queryState.boardFails = ['OPEN', 'IN_PROGRESS'];
        const { client } = renderFor(makeUser('ADMIN'), '/work-orders');
        fireEvent.click(screen.getByRole('button', { name: 'workOrders.kanbanView' }));
        expect(await screen.findByText('workOrders.columnLoadFailed')).toBeInTheDocument();

        await act(async () => {
            await client.refetchQueries({ queryKey: ['workOrders'] });
        });

        const notice = (await screen.findByText('common.refreshFailed')).closest('[role="alert"]') as HTMLElement;
        expect(screen.getByRole('link', { name: /Pump seal/ })).toBeInTheDocument();
        expect(screen.getAllByText('workOrders.columnLoadFailed')).toHaveLength(1);

        queryState.boardFails = [];
        fireEvent.click(within(notice).getByRole('button', { name: 'common.retry' }));
        await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
        expect(screen.getByRole('link', { name: /Pump seal/ })).toBeInTheDocument();
    });

    it('renders list and kanban work-order cards as real links', () => {
        queryState.workOrders = {
            workOrders: [{
                id: 'wo-1',
                workOrderNumber: 'WO-001',
                type: 'CORRECTIVE',
                priority: 'HIGH',
                status: 'OPEN',
                title: 'Replace hydraulic pump',
                dueDate: '2099-01-01T00:00:00.000Z',
                checklist: [],
                createdAt: '2026-01-01T00:00:00.000Z',
            }],
            stats: null,
        };
        queryState.board = { OPEN: { items: queryState.workOrders.workOrders, total: 1 } };
        renderFor(makeUser('TECHNICIAN', ['WORK_ORDER_CREATE']), '/work-orders');

        const listLink = screen.getByRole('link', { name: /Replace hydraulic pump/ });
        expect(listLink).toHaveAttribute('href', '/work-orders/wo-1');

        fireEvent.click(screen.getByRole('button', { name: 'workOrders.kanbanView' }));
        const kanbanLink = screen.getByRole('link', { name: /Replace hydraulic pump/ });
        expect(kanbanLink).toHaveAttribute('href', '/work-orders/wo-1');
    });

    it('provides named filters behind a mobile disclosure with an active count', () => {
        renderFor(makeUser('ADMIN'), '/work-orders');

        const filterButton = screen.getByRole('button', { name: 'common.filter' });
        expect(filterButton).toHaveAttribute('aria-expanded', 'false');
        expect(screen.getByLabelText('workOrders.status')).toBeInTheDocument();
        expect(screen.getByLabelText('common.type')).toBeInTheDocument();
        expect(screen.getByLabelText('workOrders.priority')).toBeInTheDocument();
        expect(screen.getByLabelText('common.facility')).toBeInTheDocument();

        fireEvent.click(filterButton);
        expect(filterButton).toHaveAttribute('aria-expanded', 'true');
        fireEvent.change(screen.getByLabelText('workOrders.status'), { target: { value: 'OPEN' } });
        expect(within(filterButton).getByText('1')).toBeInTheDocument();
    });

    it('keeps its facility filter synchronized with the global facility selector', () => {
        queryState.facilities = {
            data: [
                { id: 'facility-1', name: 'North Plant' },
                { id: 'facility-2', name: 'South Plant' },
            ],
        };
        useFacilityStore.setState({
            currentFacilityId: 'facility-1',
            currentFacility: { id: 'facility-1', name: 'North Plant', sector: 'MANUFACTURING' },
        });
        renderFor(makeUser('ADMIN'), '/work-orders');
        const facilitySelect = screen.getByLabelText('common.facility') as HTMLSelectElement;
        expect(facilitySelect.value).toBe('facility-1');

        act(() => useFacilityStore.setState({
            currentFacilityId: 'facility-2',
            currentFacility: { id: 'facility-2', name: 'South Plant', sector: 'DEFAULT' },
        }));

        expect(facilitySelect.value).toBe('facility-2');
    });

    it('keeps the mobile create CTA named and at least 44px high', () => {
        renderFor(makeUser('TECHNICIAN', ['WORK_ORDER_CREATE']), '/work-orders');

        const createButton = screen.getByRole('button', { name: 'workOrders.create' });
        expect(createButton.className).toContain('min-h-[44px]');
        expect(screen.getByText('workOrders.create').className).not.toContain('hidden');
    });

    it('places a non-zero overdue KPI first and gives it exception weight', () => {
        queryState.workOrders = {
            workOrders: [],
            stats: { overdue: 3, open: 7, inProgress: 2, draft: 1, completed: 9 },
        };
        renderFor(makeUser('VIEWER'), '/work-orders');

        const overdueLabel = screen.getByText('workOrders.overdue');
        const statsGrid = overdueLabel.parentElement?.parentElement;
        expect(statsGrid?.firstElementChild).toBe(overdueLabel.parentElement);
        expect(overdueLabel.parentElement?.className).toContain('col-span-2');
        expect(overdueLabel.previousElementSibling).toHaveTextContent('3');
    });
});

describe('WorkOrders direct create guard', () => {
    it('does not open the modal and removes the query param for REQUESTER', async () => {
        renderFor(makeUser('REQUESTER', ['WORK_ORDER_CREATE']));

        expect(screen.queryByTestId('work-order-create-modal')).toBeNull();
        expect(screen.queryByText('workOrders.create')).toBeNull();
        await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/work-orders'));
        expect(screen.getByTestId('location')).not.toHaveTextContent('create=true');
    });

    it('opens the modal for a technician with WORK_ORDER_CREATE permission', () => {
        renderFor(makeUser('TECHNICIAN', ['WORK_ORDER_CREATE']));

        expect(screen.getByTestId('work-order-create-modal')).toBeInTheDocument();
        expect(screen.getByText('workOrders.create')).toBeInTheDocument();
    });

    it('keeps the modal closed for a technician without the permission', async () => {
        renderFor(makeUser('TECHNICIAN'));

        expect(screen.queryByTestId('work-order-create-modal')).toBeNull();
        await waitFor(() => expect(screen.getByTestId('location')).not.toHaveTextContent('create=true'));
    });

    it('pages through work orders beyond the API page size', () => {
        queryState.workOrders = { workOrders: [], pagination: { page: 1, limit: 20, total: 45, pages: 3 }, stats: null };
        renderFor(makeUser('ADMIN'), '/work-orders');

        expect(screen.getByText(/1 - 20 common\.of 45/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'common.previous' })).toBeDisabled();

        fireEvent.click(screen.getByRole('button', { name: 'common.next' }));
        expect(screen.getByText(/21 - 40 common\.of 45/)).toBeInTheDocument();
        // The requested page must reach the API params, not just the label.
        expect(queryState.workOrdersKey?.[2]).toEqual(expect.objectContaining({ page: 2 }));
    });

    it('flags only OPEN/IN_PROGRESS rows as overdue and gives ON_HOLD its own Kanban column', () => {
        const past = '2020-01-01T00:00:00.000Z';
        const row = (id: string, status: string) => ({
            id, workOrderNumber: id, type: 'CORRECTIVE', priority: 'LOW', status, title: `${status} order`,
            dueDate: past, checklist: [], createdAt: past,
        });
        queryState.workOrders = {
            workOrders: [row('wo-open', 'OPEN'), row('wo-draft', 'DRAFT'), row('wo-hold', 'ON_HOLD')],
            stats: null,
        };
        queryState.board = {
            OPEN: { items: [queryState.workOrders.workOrders[0]], total: 1 },
            DRAFT: { items: [queryState.workOrders.workOrders[1]], total: 1 },
            ON_HOLD: { items: [queryState.workOrders.workOrders[2]], total: 1 },
        };
        renderFor(makeUser('ADMIN'), '/work-orders');

        const overdueRows = screen.getAllByRole('link').filter((link) => within(link).queryByText('status.OVERDUE'));
        expect(overdueRows.map((link) => link.getAttribute('href'))).toEqual(['/work-orders/wo-open']);

        fireEvent.click(screen.getByRole('button', { name: 'workOrders.kanbanView' }));
        expect(screen.getByRole('link', { name: /ON_HOLD order/ })).toHaveAttribute('href', '/work-orders/wo-hold');
    });
});
