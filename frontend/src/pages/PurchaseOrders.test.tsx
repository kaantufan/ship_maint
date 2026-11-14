import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    currentFacility: { id: 'facility-1', name: 'Dock' } as { id: string; name: string } | null,
    isOnline: true,
    canWrite: true,
    canManage: true,
    navigate: vi.fn(),
    purchaseOrdersAPI: { getAll: vi.fn(), cancel: vi.fn() },
    suppliersAPI: { getAll: vi.fn() },
}));

vi.mock('react-router-dom', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-router-dom')>()),
    useNavigate: () => state.navigate,
}));
vi.mock('../services/api', () => ({
    purchaseOrdersAPI: state.purchaseOrdersAPI,
    suppliersAPI: state.suppliersAPI,
    createProcurementIdempotencyKey: () => 'idempotency-1',
}));
vi.mock('../store/facilityStore', () => ({
    useFacilityStore: (selector: (value: { currentFacility: typeof state.currentFacility }) => unknown) => selector({ currentFacility: state.currentFacility }),
}));
vi.mock('../store/networkStore', () => ({
    useNetworkStore: (selector: (value: { isOnline: boolean }) => unknown) => selector({ isOnline: state.isOnline }),
}));
vi.mock('../hooks/useCapabilities', () => ({
    useCapabilities: () => ({ can: (key: string) => key === 'procurement.create' ? state.canWrite : state.canManage }),
}));
vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: vi.fn() },
    useTranslation: () => ({ t: (key: string) => key }),
}));

import PurchaseOrders from './PurchaseOrders';

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((resolvePromise) => {
        resolve = resolvePromise;
    });
    return { promise, resolve };
}

const purchaseOrder = {
    id: 'po-1',
    poNumber: 'PO-2026-001',
    status: 'DRAFT',
    vendorName: 'Reliable Parts',
    facility: { id: 'facility-1', name: 'Dock' },
    _count: { items: 2 },
    totalAmount: '120.50',
    currency: 'EUR',
    createdAt: '2026-07-14T10:00:00.000Z',
    version: 4,
};

function renderPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const rendered = render(
        <QueryClientProvider client={client}>
            <MemoryRouter>
                <PurchaseOrders />
            </MemoryRouter>
        </QueryClientProvider>,
    );
    return { ...rendered, client };
}

describe('PurchaseOrders list', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        state.currentFacility = { id: 'facility-1', name: 'Dock' };
        state.isOnline = true;
        state.canWrite = true;
        state.canManage = true;
        state.purchaseOrdersAPI.getAll.mockResolvedValue({ data: { items: [purchaseOrder], total: 1 } });
        state.purchaseOrdersAPI.cancel.mockResolvedValue({ data: purchaseOrder });
        state.suppliersAPI.getAll.mockResolvedValue({ data: [{ id: 'supplier-1', name: 'Reliable Parts' }] });
    });

    it('shows a loading state while the list request is pending', () => {
        state.purchaseOrdersAPI.getAll.mockReturnValue(new Promise(() => {}));
        renderPage();
        expect(document.querySelector('.animate-spin')).toBeInTheDocument();
    });

    it('renders an actionable empty state for a user allowed to create POs', async () => {
        state.purchaseOrdersAPI.getAll.mockResolvedValue({ data: { items: [], total: 0 } });
        renderPage();

        expect(await screen.findByText('purchaseOrders.emptyTitle')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'purchaseOrders.createFirst' }));
        expect(state.navigate).toHaveBeenCalledWith('/purchase-orders/new');
    });

    it('hides commercial values and write actions when capability snapshot denies them', async () => {
        state.canWrite = false;
        state.canManage = false;
        renderPage();

        const card = await screen.findByText('PO-2026-001');
        const container = card.closest('[class*="transition-colors"]') ?? card.parentElement?.parentElement;
        expect(container).toBeTruthy();
        expect(within(container as HTMLElement).getByText('procurement.supplierRestricted')).toBeInTheDocument();
        expect(within(container as HTMLElement).queryByText('Reliable Parts')).not.toBeInTheDocument();
        expect(within(container as HTMLElement).queryByText('purchaseOrders.total')).not.toBeInTheDocument();
        expect(within(container as HTMLElement).queryByRole('button')).not.toBeInTheDocument();
    });

    it('filters by search and supplier, then cancels a draft with version and idempotency key', async () => {
        const user = userEvent.setup();
        renderPage();
        await screen.findByText('PO-2026-001');

        fireEvent.change(screen.getByPlaceholderText('purchaseOrders.searchPlaceholder'), { target: { value: 'pump' } });
        await waitFor(() => expect(screen.getAllByRole('combobox')).toHaveLength(2));
        fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'Reliable Parts' } });
        await waitFor(() => expect(state.purchaseOrdersAPI.getAll).toHaveBeenCalledWith(expect.objectContaining({ search: 'pump', vendorName: 'Reliable Parts', facilityId: 'facility-1' })));
        await screen.findByText('PO-2026-001');

        const card = screen.getByText('PO-2026-001').closest('[class*="transition-colors"]') ?? screen.getByText('PO-2026-001').parentElement?.parentElement;
        const cancelButton = within(card as HTMLElement).getAllByRole('button')[0];
        await user.click(cancelButton);
        expect(state.purchaseOrdersAPI.cancel).not.toHaveBeenCalled();
        const confirmDialog = await screen.findByRole('dialog', { name: 'purchaseOrders.confirmCancelTitle' });
        await user.click(within(confirmDialog).getByRole('button', { name: 'purchaseOrders.confirmCancelAction' }));
        await waitFor(() => expect(state.purchaseOrdersAPI.cancel).toHaveBeenCalledWith('po-1', { expectedVersion: 4, idempotencyKey: 'idempotency-1' }));
    });

    it('leaves a draft untouched when the list cancellation dialog is dismissed', async () => {
        const user = userEvent.setup();
        renderPage();
        const card = (await screen.findByText('PO-2026-001')).closest('[class*="transition-colors"]') ?? screen.getByText('PO-2026-001').parentElement?.parentElement;

        await user.click(within(card as HTMLElement).getAllByRole('button')[0]);
        const dialog = await screen.findByRole('dialog', { name: 'purchaseOrders.confirmCancelTitle' });
        await user.click(within(dialog).getByRole('button', { name: 'purchaseOrders.confirmCancelKeep' }));

        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(state.purchaseOrdersAPI.cancel).not.toHaveBeenCalled();
    });

    it('keeps list cancellation pending until the authoritative root refetch finishes', async () => {
        const authoritative = deferred<{ data: { items: typeof purchaseOrder[]; total: number } }>();
        state.purchaseOrdersAPI.getAll
            .mockResolvedValueOnce({ data: { items: [purchaseOrder], total: 1 } })
            .mockReturnValueOnce(authoritative.promise);
        const user = userEvent.setup();
        const { client } = renderPage();
        const card = (await screen.findByText('PO-2026-001')).closest('[class*="transition-colors"]')
            ?? screen.getByText('PO-2026-001').parentElement?.parentElement;

        await user.click(within(card as HTMLElement).getAllByRole('button')[0]);
        const confirmDialog = await screen.findByRole('dialog', { name: 'purchaseOrders.confirmCancelTitle' });
        await user.click(within(confirmDialog).getByRole('button', { name: 'purchaseOrders.confirmCancelAction' }));
        await waitFor(() => expect(state.purchaseOrdersAPI.cancel).toHaveBeenCalledTimes(1));
        expect(client.isMutating()).toBe(1);

        authoritative.resolve({
            data: { items: [{ ...purchaseOrder, status: 'CANCELLED' }], total: 1 },
        });
        await waitFor(() => expect(client.isMutating()).toBe(0));
    });

    it('does not mutate a draft while offline even when the user confirms', async () => {
        state.isOnline = false;
        renderPage();
        const card = await screen.findByText('PO-2026-001');
        const container = card.closest('[class*="transition-colors"]') ?? card.parentElement?.parentElement;
        const cancelButton = within(container as HTMLElement).getAllByRole('button')[0];
        // Offline: the cancel control is disabled, so no dialog opens and nothing is sent.
        expect(cancelButton).toBeDisabled();
        fireEvent.click(cancelButton);
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(state.purchaseOrdersAPI.cancel).not.toHaveBeenCalled();
    });
});

describe('PurchaseOrders pagination (FUN-08)', () => {
    const pageRow = (n: number) => ({ ...purchaseOrder, id: `po-${n}`, poNumber: `PO-${n}` });

    beforeEach(() => {
        vi.clearAllMocks();
        state.currentFacility = { id: 'facility-1', name: 'Dock' };
        state.isOnline = true;
        state.canWrite = true;
        state.canManage = true;
        state.suppliersAPI.getAll.mockResolvedValue({ data: [] });
    });

    it('returns to page 1 when a filter changes while on a later page', async () => {
        state.purchaseOrdersAPI.getAll.mockImplementation(async (p: { page: number; search?: string }) => (
            p.search ? { data: { items: [pageRow(900)], total: 1 } }
                : { data: { items: [pageRow(p.page)], total: 45 } }
        ));
        renderPage();
        await screen.findByText('PO-1');
        fireEvent.click(screen.getByRole('button', { name: 'common.next' }));
        await screen.findByText('PO-2');

        fireEvent.change(screen.getByPlaceholderText('purchaseOrders.searchPlaceholder'), { target: { value: 'pump' } });

        await waitFor(() => expect(state.purchaseOrdersAPI.getAll).toHaveBeenLastCalledWith(
            expect.objectContaining({ search: 'pump', page: 1 }),
        ));
        expect(await screen.findByText('PO-900')).toBeInTheDocument();
    });

    it('clamps to the last existing page when the total shrinks under the current page', async () => {
        state.purchaseOrdersAPI.getAll.mockImplementation(async (p: { page: number }) => (
            p.page === 1 ? { data: { items: [pageRow(1)], total: 45 } }
                // Page 2 no longer exists once the total has shrunk to 20.
                : { data: { items: [], total: 20 } }
        ));
        renderPage();
        await screen.findByText('PO-1');
        fireEvent.click(screen.getByRole('button', { name: 'common.next' }));

        await waitFor(() => expect(state.purchaseOrdersAPI.getAll).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 })));
        expect(await screen.findByText('PO-1')).toBeInTheDocument();
    });
});
