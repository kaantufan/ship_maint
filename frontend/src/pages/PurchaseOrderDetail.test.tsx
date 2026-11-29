import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '../services/queryKeys';

const state = vi.hoisted(() => ({
    isOnline: true,
    canWrite: true,
    canManage: true,
    navigate: vi.fn(),
    purchaseOrdersAPI: {
        getById: vi.fn(), submit: vi.fn(), approve: vi.fn(), order: vi.fn(),
        receiveDurable: vi.fn(), cancel: vi.fn(), reject: vi.fn(), reopen: vi.fn(), getPdf: vi.fn(), mapInventoryItem: vi.fn(),
    },
    inventoryAPI: { getAll: vi.fn() },
    toast: { error: vi.fn() },
}));

vi.mock('react-router-dom', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-router-dom')>()),
    useNavigate: () => state.navigate,
}));
vi.mock('../services/api', () => ({
    purchaseOrdersAPI: state.purchaseOrdersAPI,
    inventoryAPI: state.inventoryAPI,
}));
vi.mock('../services/api/materialRequests', () => ({
    createProcurementIdempotencyKey: (prefix: string) => `${prefix}:test-key`,
}));
vi.mock('../hooks/useCapabilities', () => ({
    useCapabilities: () => ({ can: (key: string) => key === 'procurement.create' ? state.canWrite : state.canManage }),
}));
vi.mock('../store/networkStore', () => ({
    useNetworkStore: (selector: (value: { isOnline: boolean }) => unknown) => selector({ isOnline: state.isOnline }),
}));
vi.mock('react-hot-toast', () => ({ default: state.toast }));
vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: vi.fn() },
    useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('../components/ui', () => {
    const Button = ({ children, leftIcon, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { leftIcon?: React.ReactNode }) => (
        <button {...props}>{leftIcon}{children}</button>
    );
    const Card = ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>;
    const CardHeader = ({ title, children }: { title?: string; children?: React.ReactNode }) => <div>{title}{children}</div>;
    const CardContent = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
    const Badge = ({ children }: { children?: React.ReactNode }) => <span>{children}</span>;
    const Dialog = ({ open, children }: { open?: boolean; children?: React.ReactNode }) => open ? <div role="dialog">{children}</div> : null;
    const DialogContent = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
    const DialogHeader = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
    const DialogTitle = ({ children }: { children?: React.ReactNode }) => <h2>{children}</h2>;
    return { Button, Card, CardHeader, CardContent, Badge, Dialog, DialogContent, DialogHeader, DialogTitle };
});

vi.mock('./PurchaseOrderCreate', () => ({
    default: ({ purchaseOrder, onClose }: { purchaseOrder: { id: string; version: number }; onClose: () => void }) => (
        <div data-testid="purchase-order-edit-form">
            {purchaseOrder.id}@{purchaseOrder.version}
            <button onClick={onClose}>close-edit</button>
        </div>
    ),
}));

import PurchaseOrderDetail from './PurchaseOrderDetail';

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((resolvePromise) => {
        resolve = resolvePromise;
    });
    return { promise, resolve };
}

const baseItem = {
    id: 'po-item-1',
    description: 'Spark plug',
    quantityDecimal: '2.5',
    receivedQuantityDecimal: '0.5',
    inventoryDisposition: 'STOCK',
    inventoryItemId: 'inventory-1',
    inventoryItem: { id: 'inventory-1', name: 'Spark Plug stock', unit: 'pcs', version: 3 },
    unitPriceDecimal: '12.50',
    totalPriceDecimal: '31.25',
    part: { partNumber: 'SP-001', name: 'Spark Plug' },
};

function makeOrder(status: string, version = 4) {
    const allowedActions = status === 'DRAFT'
        ? ['SUBMIT', 'CANCEL']
        : status === 'PENDING_APPROVAL'
            ? ['APPROVE', 'REJECT', 'CANCEL']
            : status === 'REJECTED'
                ? ['REOPEN', 'CANCEL']
            : status === 'APPROVED'
                ? ['ORDER', 'CANCEL']
                : status === 'SENT' || status === 'PARTIALLY_RECEIVED'
                    ? ['RECEIVE']
                    : [];
    return {
        id: 'po-1',
        poNumber: 'PO-2026-001',
        status,
        allowedActions,
        vendorName: 'Reliable Parts',
        vendorEmail: 'parts@example.test',
        facilityId: 'facility-1',
        facility: { id: 'facility-1', name: 'Main Facility' },
        notes: 'Deliver to workshop',
        currency: 'EUR',
        totalAmount: '31.25',
        version,
        createdAt: '2026-07-14T10:00:00.000Z',
        approvedAt: status === 'APPROVED' ? '2026-07-14T11:00:00.000Z' : null,
        approvedBy: status === 'APPROVED' ? { name: 'Ada Manager' } : null,
        items: [baseItem],
    };
}

function renderPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const rendered = render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={['/purchase-orders/po-1']}>
                <Routes>
                    <Route path="/purchase-orders/:id" element={<PurchaseOrderDetail />} />
                    <Route path="/purchase-orders" element={<div data-testid="purchase-orders-list" />} />
                </Routes>
            </MemoryRouter>
        </QueryClientProvider>,
    );
    return { ...rendered, client };
}

describe('PurchaseOrderDetail procurement workflow', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        state.isOnline = true;
        state.canWrite = true;
        state.canManage = true;
        state.purchaseOrdersAPI.getById.mockResolvedValue({ data: makeOrder('DRAFT') });
        state.purchaseOrdersAPI.submit.mockResolvedValue({ data: makeOrder('PENDING_APPROVAL') });
        state.purchaseOrdersAPI.approve.mockResolvedValue({ data: makeOrder('APPROVED') });
        state.purchaseOrdersAPI.order.mockResolvedValue({ data: makeOrder('SENT') });
        state.purchaseOrdersAPI.receiveDurable.mockResolvedValue({
            data: {
                receiptId: 'receipt-1',
                purchaseOrderId: 'po-1',
                status: 'PARTIALLY_RECEIVED',
                lines: [{
                    purchaseOrderItemId: 'po-item-1',
                    quantity: '1.25',
                    inventoryItemId: 'inventory-1',
                    stockMovementId: 'movement-1',
                }],
            },
        });
        state.purchaseOrdersAPI.mapInventoryItem.mockResolvedValue({ data: { id: 'po-item-1', inventoryDisposition: 'STOCK', inventoryItemId: 'inventory-1', version: 5 } });
        state.purchaseOrdersAPI.cancel.mockResolvedValue({ data: makeOrder('CANCELLED') });
        state.purchaseOrdersAPI.reject.mockResolvedValue({ data: makeOrder('DRAFT') });
        state.purchaseOrdersAPI.reopen.mockResolvedValue({ data: makeOrder('DRAFT', 5) });
        state.purchaseOrdersAPI.getPdf.mockResolvedValue(new Blob(['pdf'], { type: 'application/pdf' }));
        state.inventoryAPI.getAll.mockResolvedValue({ data: [{ id: 'inventory-1', name: 'Spark Plug stock', currentStock: '8', unit: 'pcs' }] });
        vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:test'), revokeObjectURL: vi.fn() });
    });

    it('renders a bounded loading and not-found state instead of an infinite spinner', async () => {
        state.purchaseOrdersAPI.getById.mockReturnValueOnce(new Promise(() => {}));
        renderPage();
        expect(document.querySelector('.animate-spin')).toBeInTheDocument();

        state.purchaseOrdersAPI.getById.mockRejectedValueOnce(new Error('not found'));
        // A fresh mount exercises the explicit error branch without relying on
        // query retries or an unbounded loading state.
        renderPage();
        expect(await screen.findByText('purchaseOrders.notFound')).toBeInTheDocument();
        await userEvent.setup().click(screen.getByRole('button', { name: 'common.back' }));
        expect(state.navigate).toHaveBeenCalledWith('/purchase-orders');
    });

    it('submits and cancels a draft with expected version and durable idempotency keys', async () => {
        const user = userEvent.setup();
        renderPage();
        expect(await screen.findByText('PO-2026-001')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'purchaseOrders.actions.submit' }));
        await waitFor(() => expect(state.purchaseOrdersAPI.submit).toHaveBeenCalledWith('po-1', { expectedVersion: 4, idempotencyKey: 'purchase-order-submit:test-key' }));
        await user.click(screen.getByRole('button', { name: 'purchaseOrders.actions.cancel' }));
        expect(state.purchaseOrdersAPI.cancel).not.toHaveBeenCalled();
        const confirmDialog = await screen.findByRole('dialog', { name: 'purchaseOrders.confirmCancelTitle' });
        await user.click(within(confirmDialog).getByRole('button', { name: 'purchaseOrders.confirmCancelAction' }));
        await waitFor(() => expect(state.purchaseOrdersAPI.cancel).toHaveBeenCalledWith('po-1', { expectedVersion: 4, idempotencyKey: 'purchase-order-cancel:test-key' }));
    });

    it('opens the create form in edit mode for a draft, for managers only', async () => {
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'purchaseOrders.actions.edit' }));
        expect(screen.getByTestId('purchase-order-edit-form')).toHaveTextContent('po-1@4');
        await user.click(screen.getByRole('button', { name: 'close-edit' }));
        expect(await screen.findByText('PO-2026-001')).toBeInTheDocument();
    });

    it.each([
        ['to a draft viewer who cannot see prices', 'DRAFT', false],
        ['outside the draft state', 'PENDING_APPROVAL', true],
    ])('offers no edit %s', async (_label, status, canManage) => {
        state.canManage = canManage;
        state.purchaseOrdersAPI.getById.mockResolvedValue({ data: makeOrder(status) });
        renderPage();
        await screen.findByText('PO-2026-001');
        expect(screen.queryByRole('button', { name: 'purchaseOrders.actions.edit' })).not.toBeInTheDocument();
    });

    it('keeps the purchase order when the cancellation dialog is dismissed', async () => {
        const user = userEvent.setup();
        renderPage();
        expect(await screen.findByText('PO-2026-001')).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'purchaseOrders.actions.cancel' }));
        const dialog = await screen.findByRole('dialog', { name: 'purchaseOrders.confirmCancelTitle' });
        await user.click(within(dialog).getByRole('button', { name: 'purchaseOrders.confirmCancelKeep' }));

        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(state.purchaseOrdersAPI.cancel).not.toHaveBeenCalled();
    });

    it('returns to the purchase-order list from the named back control of a loaded order', async () => {
        renderPage();
        expect(await screen.findByText('PO-2026-001')).toBeInTheDocument();

        await userEvent.setup().click(screen.getByRole('button', { name: 'common.back' }));

        expect(state.navigate).toHaveBeenCalledWith('/purchase-orders');
    });

    it('publishes a fail-closed transition response and keeps the mutation pending until root invalidations finish', async () => {
        const authoritative = deferred<{ data: ReturnType<typeof makeOrder> }>();
        state.purchaseOrdersAPI.getById
            .mockResolvedValueOnce({ data: makeOrder('DRAFT') })
            .mockReturnValueOnce(authoritative.promise);
        const user = userEvent.setup();
        const { client } = renderPage();

        await user.click(await screen.findByRole('button', { name: 'purchaseOrders.actions.submit' }));
        await waitFor(() => expect(state.purchaseOrdersAPI.submit).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(client.getQueryData<{ data: ReturnType<typeof makeOrder> }>(
            queryKeys.purchaseOrders.detail('po-1'),
        )?.data).toEqual(expect.objectContaining({
            status: 'PENDING_APPROVAL',
            allowedActions: [],
        })));
        expect(screen.queryByRole('button', { name: 'purchaseOrders.actions.submit' })).not.toBeInTheDocument();
        expect(client.isMutating()).toBe(1);

        authoritative.resolve({ data: makeOrder('PENDING_APPROVAL', 5) });
        await waitFor(() => expect(client.isMutating()).toBe(0));
        expect(client.getQueryData<{ data: ReturnType<typeof makeOrder> }>(
            queryKeys.purchaseOrders.detail('po-1'),
        )?.data.version).toBe(5);
    });

    it('refreshes the detail after approval so a stale approve action cannot be submitted twice', async () => {
        state.purchaseOrdersAPI.getById
            .mockResolvedValueOnce({ data: makeOrder('PENDING_APPROVAL') })
            .mockResolvedValueOnce({ data: makeOrder('APPROVED', 5) })
            .mockResolvedValue({ data: makeOrder('SENT', 6) });
        state.purchaseOrdersAPI.order.mockResolvedValue({ data: makeOrder('SENT', 6) });
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'purchaseOrders.actions.approve' }));
        await waitFor(() => expect(state.purchaseOrdersAPI.approve).toHaveBeenCalledWith('po-1', { expectedVersion: 4, idempotencyKey: 'purchase-order-approve:test-key' }));
        await waitFor(() => expect(screen.queryByRole('button', { name: 'purchaseOrders.actions.approve' })).not.toBeInTheDocument());
        expect(state.purchaseOrdersAPI.approve).toHaveBeenCalledTimes(1);
        expect(state.purchaseOrdersAPI.getById).toHaveBeenCalledTimes(2);
        await user.click(screen.getByRole('button', { name: 'purchaseOrders.actions.order' }));
        await waitFor(() => expect(state.purchaseOrdersAPI.order).toHaveBeenCalledWith('po-1', {
            expectedVersion: 5,
            idempotencyKey: 'purchase-order-send:test-key',
        }));
        await waitFor(() => expect(screen.queryByRole('button', { name: 'purchaseOrders.actions.order' })).not.toBeInTheDocument());
        expect(state.purchaseOrdersAPI.getById).toHaveBeenCalledTimes(3);
    });

    it('rejects pending orders through the manager-only action', async () => {
        state.purchaseOrdersAPI.getById.mockResolvedValue({ data: makeOrder('PENDING_APPROVAL') });
        const user = userEvent.setup();
        renderPage();
        await screen.findByRole('button', { name: 'procurement.rejectRequest' });
        await user.click(screen.getByRole('button', { name: 'procurement.rejectRequest' }));
        const dialog = screen.getByRole('dialog');
        const confirmButton = within(dialog).getByRole('button', { name: 'common.confirm' });
        expect(confirmButton).toBeDisabled();
        await user.type(within(dialog).getByLabelText('procurement.rejectionReason'), 'Supplier lead time is too long');
        await user.click(confirmButton);
        await waitFor(() => expect(state.purchaseOrdersAPI.reject).toHaveBeenCalledWith('po-1', 'Supplier lead time is too long', { expectedVersion: 4, idempotencyKey: 'purchase-order-reject:test-key' }));
    });

    it('shows semantic rejection data and reopens only when the server allows it', async () => {
        state.purchaseOrdersAPI.getById.mockResolvedValue({
            data: { ...makeOrder('REJECTED'), rejectionReason: 'Budget was not approved' },
        });
        const user = userEvent.setup();
        renderPage();
        expect(await screen.findByText('Budget was not approved')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'purchaseOrders.actions.reopen' }));
        await waitFor(() => expect(state.purchaseOrdersAPI.reopen).toHaveBeenCalledWith('po-1', {
            expectedVersion: 4,
            idempotencyKey: 'purchase-order-reopen:test-key',
        }));
        expect(screen.getByText('Deliver to workshop')).toBeInTheDocument();
    });

    it('honors server-authoritative actions when the actor is not an eligible approver', async () => {
        state.purchaseOrdersAPI.getById.mockResolvedValue({
            data: { ...makeOrder('PENDING_APPROVAL'), allowedActions: ['CANCEL'] },
        });
        renderPage();
        expect(await screen.findByText('PO-2026-001')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'purchaseOrders.actions.approve' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'procurement.rejectRequest' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'purchaseOrders.actions.cancel' })).toBeInTheDocument();
    });

    it('orders approved POs and keeps commercial values hidden without approval capability', async () => {
        state.purchaseOrdersAPI.getById.mockResolvedValue({ data: makeOrder('APPROVED') });
        state.canManage = false;
        const user = userEvent.setup();
        renderPage();
        expect(await screen.findByText('procurement.supplierRestricted')).toBeInTheDocument();
        expect(screen.queryByText('Reliable Parts')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'purchaseOrders.actions.order' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'purchaseOrders.actions.print' })).not.toBeInTheDocument();

        state.canManage = true;
        // The capability hook reads the shared snapshot; this second mount
        // covers the manager action branch without leaking commercial data.
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'purchaseOrders.actions.order' }));
        expect(screen.getByRole('button', { name: 'purchaseOrders.actions.print' })).toBeInTheDocument();
        await waitFor(() => expect(state.purchaseOrdersAPI.order).toHaveBeenCalledWith('po-1', { expectedVersion: 4, idempotencyKey: 'purchase-order-send:test-key' }));
    });

    it('uses the audited fixed inventory destination for stock receipts and sends decimal quantities', async () => {
        const authoritative = deferred<{ data: ReturnType<typeof makeOrder> }>();
        state.purchaseOrdersAPI.getById
            .mockResolvedValueOnce({ data: makeOrder('SENT') })
            .mockReturnValueOnce(authoritative.promise);
        const user = userEvent.setup();
        const { client } = renderPage();
        const inventoryListKey = queryKeys.inventory.list({ facilityId: 'facility-2', limit: 20 });
        const inventoryDetailKey = queryKeys.inventory.detail('inventory-1');
        client.setQueryData(inventoryListKey, { data: [] });
        client.setQueryData(inventoryDetailKey, { data: { id: 'inventory-1' } });
        await user.click(await screen.findByRole('button', { name: 'purchaseOrders.actions.receive' }));
        const dialog = await screen.findByRole('dialog');
        const quantity = within(dialog).getByPlaceholderText('0');
        const confirm = within(dialog).getByRole('button', { name: 'purchaseOrders.receive.confirm' });
        await user.type(quantity, '1.25');
        expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument();
        expect(confirm).toBeEnabled();
        await user.click(confirm);
        await waitFor(() => expect(state.purchaseOrdersAPI.receiveDurable).toHaveBeenCalledWith('po-1', [{ purchaseOrderItemId: 'po-item-1', quantity: '1.25', expectedReceivedQuantity: '0.5', inventoryItemId: 'inventory-1', expectedInventoryVersion: 3 }], { expectedVersion: 4, idempotencyKey: 'purchase-receipt:test-key' }));
        await waitFor(() => expect(client.getQueryData<{
            data: ReturnType<typeof makeOrder> & {
                receiptId: string;
                purchaseOrderId: string;
                lines: Array<{ purchaseOrderItemId: string; quantity: string }>;
            };
        }>(queryKeys.purchaseOrders.detail('po-1'))?.data).toEqual(expect.objectContaining({
            id: 'po-1',
            receiptId: 'receipt-1',
            purchaseOrderId: 'po-1',
            status: 'PARTIALLY_RECEIVED',
            allowedActions: [],
            lines: [expect.objectContaining({
                purchaseOrderItemId: 'po-item-1',
                quantity: '1.25',
            })],
        })));
        expect(client.isMutating()).toBe(1);
        await waitFor(() => {
            expect(client.getQueryState(inventoryListKey)?.isInvalidated).toBe(true);
            expect(client.getQueryState(inventoryDetailKey)?.isInvalidated).toBe(true);
        });
        authoritative.resolve({ data: makeOrder('PARTIALLY_RECEIVED', 5) });
        await waitFor(() => expect(client.isMutating()).toBe(0));
        expect(client.getQueryData<{ data: ReturnType<typeof makeOrder> }>(
            queryKeys.purchaseOrders.detail('po-1'),
        )?.data).toEqual(expect.objectContaining({
            id: 'po-1',
            status: 'PARTIALLY_RECEIVED',
            version: 5,
        }));
    });

    it('requires a manager mapping for unresolved legacy lines then refetches the new version', async () => {
        const unresolved: any = makeOrder('SENT');
        unresolved.items = [{ ...baseItem, inventoryDisposition: 'UNRESOLVED', inventoryItemId: null, inventoryItem: null, version: 7 }];
        const resolved: any = makeOrder('SENT', 5);
        resolved.items = [{ ...baseItem, version: 8 }];
        state.purchaseOrdersAPI.getById.mockReset().mockResolvedValueOnce({ data: unresolved }).mockResolvedValueOnce({ data: resolved });
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'purchaseOrders.actions.receive' }));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByRole('button', { name: 'purchaseOrders.receive.confirm' })).toBeDisabled();
        await user.selectOptions(within(dialog).getByRole('combobox', { name: 'purchaseOrders.receive.mappingLabel' }), 'inventory-1');
        await user.click(within(dialog).getByRole('button', { name: 'purchaseOrders.receive.mapInventory' }));
        await waitFor(() => expect(state.purchaseOrdersAPI.mapInventoryItem).toHaveBeenCalledWith('po-1', 'po-item-1', {
            inventoryItemId: 'inventory-1', expectedItemVersion: 7, idempotencyKey: 'purchase-order-inventory-mapping:test-key',
        }));
        await waitFor(() => expect(state.purchaseOrdersAPI.getById).toHaveBeenCalledTimes(2));
    });

    it('does not render an inventory selector or create stock movement input for non-stock receipts', async () => {
        const nonStock: any = makeOrder('SENT');
        nonStock.items = [{ ...baseItem, inventoryDisposition: 'NON_STOCK', inventoryItemId: null, inventoryItem: null }];
        state.purchaseOrdersAPI.getById.mockReset().mockResolvedValue({ data: nonStock });
        const user = userEvent.setup();
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'purchaseOrders.actions.receive' }));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument();
        await user.type(within(dialog).getByPlaceholderText('0'), '1');
        await user.click(within(dialog).getByRole('button', { name: 'purchaseOrders.receive.confirm' }));
        await waitFor(() => expect(state.purchaseOrdersAPI.receiveDurable).toHaveBeenCalledWith('po-1', [{ purchaseOrderItemId: 'po-item-1', quantity: '1', expectedReceivedQuantity: '0.5' }], { expectedVersion: 4, idempotencyKey: 'purchase-receipt:test-key' }));
    });

    it('blocks every state-changing action while offline and still allows read-only rendering', async () => {
        state.isOnline = false;
        const user = userEvent.setup();
        renderPage();
        await screen.findByText('PO-2026-001');
        const submit = screen.getByRole('button', { name: 'purchaseOrders.actions.submit' });
        expect(submit).toBeDisabled();
        await user.click(submit);
        expect(state.purchaseOrdersAPI.submit).not.toHaveBeenCalled();
        expect(state.toast.error).not.toHaveBeenCalled();
    });
});
