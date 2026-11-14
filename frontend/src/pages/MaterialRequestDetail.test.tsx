import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import MaterialRequestDetail from './MaterialRequestDetail';
import { queryKeys } from '../services/queryKeys';

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((resolvePromise) => {
        resolve = resolvePromise;
    });
    return { promise, resolve };
}

const { materialRequestsAPI, authState, networkState } = vi.hoisted(() => ({
    materialRequestsAPI: { get: vi.fn(), approve: vi.fn(), submit: vi.fn(), reject: vi.fn(), reopen: vi.fn(), cancel: vi.fn(), convertToPurchaseOrder: vi.fn() },
    authState: { user: { id: 'requester-1', role: 'MANAGER', name: 'Manager', companyId: 'company-1' } },
    networkState: { isOnline: true },
}));

vi.mock('../services/api', () => ({ materialRequestsAPI, createProcurementIdempotencyKey: () => 'key-1' }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallbackOrOptions?: unknown) => {
            if (typeof fallbackOrOptions === 'string') return fallbackOrOptions;
            const labels: Record<string, string> = {
                'procurement.openRequest': 'Open request',
                'procurement.noActionsAvailable': 'No actions are available',
            };
            return labels[key] ?? key;
        },
    }),
}));
vi.mock('../store/authStore', () => ({ useAuthStore: (selector: (state: typeof authState) => unknown) => selector(authState) }));
vi.mock('../store/networkStore', () => ({ useNetworkStore: (selector: (state: typeof networkState) => unknown) => selector(networkState) }));
vi.mock('../hooks/useCapabilities', () => ({ useCapabilities: () => ({ can: () => true }) }));

function LocationProbe() {
    const location = useLocation();
    return <output data-testid="location">{location.pathname}</output>;
}

function renderPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const rendered = render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/material-requests/request-1']}><Routes><Route path="/material-requests/:id" element={<><MaterialRequestDetail /><LocationProbe /></>} /><Route path="/material-requests" element={<LocationProbe />} /><Route path="/purchase-orders/:id" element={<LocationProbe />} /></Routes></MemoryRouter></QueryClientProvider>);
    return { ...rendered, client };
}

describe('MaterialRequestDetail', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        materialRequestsAPI.get.mockResolvedValue({ data: {
            id: 'request-1', facilityId: 'facility-1', facility: { id: 'facility-1', name: 'Dock' }, requestedBy: { id: 'requester-1', name: 'Manager' }, approvedBy: null,
            status: 'PENDING_APPROVAL', allowedActions: ['APPROVE', 'REJECT'], reason: 'Need a filter', version: 3, items: [{ id: 'line-1', inventoryItemId: 'item-1', quantity: '2', itemNameSnapshot: 'Filter', unitSnapshot: 'pcs' }],
        } });
    });

    it('does not offer self-approval even when the actor has approval capability', async () => {
        renderPage();
        expect(await screen.findByText('Need a filter')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /approve request/i })).not.toBeInTheDocument();
        expect(screen.getByText(/no actions are available/i)).toBeInTheDocument();
    });

    it('submits a draft with the server version and idempotency key', async () => {
        materialRequestsAPI.get.mockResolvedValue({ data: {
            id: 'request-1', facilityId: 'facility-1', facility: { name: 'Dock' }, requestedBy: { id: 'requester-2', name: 'Technician' },
            approvedBy: null, allowedActions: ['SUBMIT'], status: 'DRAFT', reason: 'Need a filter', version: 7, items: [],
        } });
        materialRequestsAPI.submit.mockResolvedValue({ data: { status: 'PENDING_APPROVAL' } });

        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: 'Submit for approval' }));
        await waitFor(() => expect(materialRequestsAPI.submit).toHaveBeenCalledWith('request-1', 7, 'key-1'));
    });

    it('reconciles a transition before another action and awaits authoritative root invalidations', async () => {
        const draft = {
            id: 'request-1', facilityId: 'facility-1', facility: { name: 'Dock' }, requestedBy: { id: 'requester-2', name: 'Technician' },
            approvedBy: null, allowedActions: ['SUBMIT'], status: 'DRAFT', reason: 'Need a filter', version: 7, items: [],
        };
        const authoritative = deferred<{ data: typeof draft }>();
        materialRequestsAPI.get
            .mockResolvedValueOnce({ data: draft })
            .mockReturnValueOnce(authoritative.promise);
        materialRequestsAPI.submit.mockResolvedValue({
            data: { ...draft, allowedActions: undefined, status: 'PENDING_APPROVAL', version: 8 },
        });

        const { client } = renderPage();
        fireEvent.click(await screen.findByRole('button', { name: 'Submit for approval' }));
        await waitFor(() => expect(client.getQueryData<{ data: typeof draft }>(
            queryKeys.materialRequests.detail('request-1'),
        )?.data).toEqual(expect.objectContaining({
            status: 'PENDING_APPROVAL',
            allowedActions: [],
        })));
        expect(screen.queryByRole('button', { name: 'Submit for approval' })).not.toBeInTheDocument();
        expect(client.isMutating()).toBe(1);

        authoritative.resolve({
            data: { ...draft, status: 'PENDING_APPROVAL', version: 8, allowedActions: ['APPROVE'] },
        });
        await waitFor(() => expect(client.isMutating()).toBe(0));
    });

    it('approves directly and rejects only after a non-empty reason is confirmed', async () => {
        materialRequestsAPI.get.mockResolvedValue({ data: {
            id: 'request-1', facilityId: 'facility-1', facility: { name: 'Dock' }, requestedBy: { id: 'requester-2', name: 'Technician' },
            approvedBy: null, allowedActions: ['APPROVE', 'REJECT'], status: 'PENDING_APPROVAL', reason: 'Need a filter', version: 8, items: [],
        } });
        materialRequestsAPI.approve.mockResolvedValue({ data: { status: 'APPROVED' } });
        materialRequestsAPI.reject.mockResolvedValue({ data: { status: 'REJECTED' } });

        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: /approve request/i }));
        await waitFor(() => expect(materialRequestsAPI.approve).toHaveBeenCalledWith('request-1', 8, 'key-1'));

        fireEvent.click(screen.getByRole('button', { name: /reject request/i }));
        const reason = await screen.findByRole('textbox');
        fireEvent.change(reason, { target: { value: 'Duplicate request' } });
        fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
        await waitFor(() => expect(materialRequestsAPI.reject).toHaveBeenCalledWith('request-1', 8, 'Duplicate request', 'key-1'));
    });

    it('uses server actions to reopen a rejected request and cancel a pending request', async () => {
        materialRequestsAPI.get.mockResolvedValueOnce({ data: {
            id: 'request-1', facilityId: 'facility-1', facility: { name: 'Dock' }, requestedBy: { id: 'requester-1', name: 'Manager' },
            approvedBy: { id: 'approver-1', name: 'Approver' }, allowedActions: ['REOPEN'], status: 'REJECTED',
            reason: 'Need a filter', rejectionReason: 'Wrong specification', version: 9, items: [],
        } });
        materialRequestsAPI.reopen.mockResolvedValue({ data: { status: 'DRAFT', rejectionReason: null, version: 10 } });
        const { unmount } = renderPage();
        expect(await screen.findByText('Wrong specification')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Reopen as draft' }));
        await waitFor(() => expect(materialRequestsAPI.reopen).toHaveBeenCalledWith('request-1', 9, 'key-1'));
        unmount();

        materialRequestsAPI.get.mockResolvedValueOnce({ data: {
            id: 'request-1', facilityId: 'facility-1', facility: { name: 'Dock' }, requestedBy: { id: 'requester-1', name: 'Manager' },
            approvedBy: null, allowedActions: ['CANCEL'], status: 'PENDING_APPROVAL',
            reason: 'Need a filter', version: 11, items: [],
        } });
        materialRequestsAPI.cancel.mockResolvedValue({ data: { status: 'CANCELLED', version: 12 } });
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: 'Cancel request' }));
        // Cancelling needs an explicit in-app confirmation (no native confirm()).
        expect(materialRequestsAPI.cancel).not.toHaveBeenCalled();
        const confirmDialog = await screen.findByRole('dialog');
        fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Cancel request' }));
        await waitFor(() => expect(materialRequestsAPI.cancel).toHaveBeenCalledWith('request-1', 11, 'key-1'));
    });

    it('keeps a pending request when the cancellation dialog is dismissed', async () => {
        materialRequestsAPI.get.mockResolvedValueOnce({ data: {
            id: 'request-1', facilityId: 'facility-1', facility: { name: 'Dock' }, requestedBy: { id: 'requester-1', name: 'Manager' },
            approvedBy: null, allowedActions: ['CANCEL'], status: 'PENDING_APPROVAL',
            reason: 'Need a filter', version: 11, items: [],
        } });
        renderPage();

        fireEvent.click(await screen.findByRole('button', { name: 'Cancel request' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: 'procurement.confirmCancelRequestKeep' }));

        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(materialRequestsAPI.cancel).not.toHaveBeenCalled();
    });

    it('converts an approved request and follows the created purchase order', async () => {
        const approvedRequest = {
            id: 'request-1', facilityId: 'facility-1', facility: { name: 'Dock' }, requestedBy: { id: 'requester-2', name: 'Technician' },
            approvedBy: { id: 'manager-1', name: 'Manager' }, allowedActions: ['CONVERT'], status: 'APPROVED', reason: 'Need a filter', version: 9, items: [],
        };
        const authoritative = deferred<{ data: typeof approvedRequest & { purchaseOrder: { id: string } } }>();
        materialRequestsAPI.get
            .mockResolvedValueOnce({ data: approvedRequest })
            .mockReturnValueOnce(authoritative.promise);
        materialRequestsAPI.convertToPurchaseOrder.mockResolvedValue({
            data: {
                id: 'po-9',
                poNumber: 'PO-2026-009',
                status: 'PENDING_APPROVAL',
            },
        });

        const { client } = renderPage();
        fireEvent.click(await screen.findByRole('button', { name: /create purchase order/i }));
        fireEvent.change(screen.getByLabelText('Supplier'), { target: { value: 'Acme Parts' } });
        fireEvent.change(screen.getByLabelText('Supplier email'), { target: { value: 'orders@acme.test' } });
        fireEvent.change(screen.getByLabelText('Supplier phone'), { target: { value: '+90 555' } });
        fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Deliver to dock' } });
        fireEvent.click(screen.getByRole('button', { name: /confirm/i }));

        await waitFor(() => expect(materialRequestsAPI.convertToPurchaseOrder).toHaveBeenCalledWith('request-1', {
            expectedVersion: 9,
            vendorName: 'Acme Parts',
            vendorEmail: 'orders@acme.test',
            vendorPhone: '+90 555',
            notes: 'Deliver to dock',
            idempotencyKey: 'key-1',
        }));
        await waitFor(() => expect(client.getQueryData<{ data: { id: string; status: string; purchaseOrder?: { id: string } } }>(
            queryKeys.materialRequests.detail('request-1'),
        )?.data).toEqual(expect.objectContaining({
            id: 'request-1',
            status: 'CONVERTED',
            purchaseOrder: expect.objectContaining({ id: 'po-9' }),
        })));
        expect(client.isMutating()).toBe(1);
        authoritative.resolve({
            data: {
                ...approvedRequest,
                status: 'CONVERTED',
                version: 10,
                allowedActions: [],
                purchaseOrder: { id: 'po-9' },
            },
        });
        await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/purchase-orders/po-9'));
        expect(client.isMutating()).toBe(0);
    });

    it('fails closed when the request cannot be loaded and supports the back action', async () => {
        materialRequestsAPI.get.mockRejectedValue(new Error('not found'));
        renderPage();

        expect(await screen.findByText('Material request could not be loaded.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Back' }));
        expect(screen.getByTestId('location')).toHaveTextContent('/material-requests');
    });

    it('does not call a mutation while offline', async () => {
        networkState.isOnline = false;
        authState.user = { id: 'manager-1', role: 'MANAGER', name: 'Manager', companyId: 'company-1' };
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: /approve request/i }));
        expect(materialRequestsAPI.approve).not.toHaveBeenCalled();
    });
});
