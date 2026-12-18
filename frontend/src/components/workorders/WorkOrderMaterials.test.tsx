import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    inventoryGetAll: vi.fn(),
    materialsGet: vi.fn(),
    applyBom: vi.fn(),
    consume: vi.fn(),
    returnMaterial: vi.fn(),
}));

vi.mock('../../services/api', () => ({
    inventoryAPI: { getAll: mocks.inventoryGetAll },
    workOrderMaterialsAPI: {
        get: mocks.materialsGet,
        applyBom: mocks.applyBom,
        consume: mocks.consume,
        return: mocks.returnMaterial,
    },
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('react-hot-toast', () => ({
    default: { success: vi.fn(), error: vi.fn() },
}));

import WorkOrderMaterials from './WorkOrderMaterials';
import { queryKeys } from '../../services/queryKeys';

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
}

function renderMaterials(partId: string | null | undefined = 'part-1') {
    const client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const rendered = render(
        <QueryClientProvider client={client}>
            <WorkOrderMaterials
                workOrderId="work-order-1"
                facilityId="facility-1"
                partId={partId ?? undefined}
                canEdit
                isFinished={false}
            />
        </QueryClientProvider>,
    );
    return { ...rendered, client };
}

describe('WorkOrderMaterials inventory state handling', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.materialsGet.mockResolvedValue({ data: { lines: [], movements: [] } });
    });

    it('shows a distinct inventory loading state while the consume selector is open', async () => {
        const pending = deferred<{ data: never[] }>();
        mocks.inventoryGetAll.mockReturnValue(pending.promise);
        renderMaterials();

        fireEvent.click(screen.getByRole('button', { name: 'common.add' }));

        expect(await screen.findByRole('status')).toHaveTextContent('inventory.loading');
        pending.resolve({ data: [] });
    });

    it('shows an inventory error with retry and does not present it as an empty list', async () => {
        mocks.inventoryGetAll
            .mockRejectedValueOnce(new Error('inventory unavailable'))
            .mockResolvedValueOnce({ data: [] });
        renderMaterials();

        fireEvent.click(screen.getByRole('button', { name: 'common.add' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('inventory.loadFailed');
        expect(screen.getByRole('button', { name: 'common.retry' })).toBeInTheDocument();
        expect(screen.queryByText('common.noData')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
        await waitFor(() => expect(mocks.inventoryGetAll).toHaveBeenCalledTimes(2));
        expect(await screen.findByText('inventory.emptyForFilters')).toBeInTheDocument();
    });

    it('uses one idempotency key while applying the BOM and blocks a second click', async () => {
        const pending = deferred<{ data: unknown }>();
        mocks.applyBom.mockReturnValue(pending.promise);
        renderMaterials();

        const button = await screen.findByRole('button', { name: 'workOrders.applyBom' });
        fireEvent.click(button);
        fireEvent.click(button);

        await waitFor(() => expect(mocks.applyBom).toHaveBeenCalledTimes(1));
        expect(mocks.applyBom.mock.calls[0][0]).toBe('work-order-1');
        expect(mocks.applyBom.mock.calls[0][1]).toEqual({
            idempotencyKey: expect.stringMatching(/^wo-bom-/),
        });

        pending.resolve({ data: {} });
        await waitFor(() => expect(mocks.applyBom).toHaveBeenCalledTimes(1));
    });

    it('locks the BOM action after a successful application', async () => {
        mocks.applyBom.mockResolvedValue({ data: { replayed: false } });
        renderMaterials();

        const button = await screen.findByRole('button', { name: 'workOrders.applyBom' });
        fireEvent.click(button);

        const appliedButton = await screen.findByRole('button', { name: 'workOrders.bomAlreadyApplied' });
        expect(appliedButton).toBeDisabled();
        fireEvent.click(appliedButton);
        expect(mocks.applyBom).toHaveBeenCalledTimes(1);
    });

    it('hydrates the BOM lock from the persisted material projection after reload', async () => {
        mocks.materialsGet.mockResolvedValue({ data: { lines: [], movements: [], bomApplied: true, bomAppliedAt: '2026-07-15T08:00:00.000Z' } });
        renderMaterials();
        const appliedButton = await screen.findByRole('button', { name: 'workOrders.bomAlreadyApplied' });
        expect(appliedButton).toBeDisabled();
        expect(mocks.applyBom).not.toHaveBeenCalled();
    });

    it('resets the BOM lock when the mounted detail changes work orders', async () => {
        mocks.applyBom.mockResolvedValue({ data: { replayed: false } });
        const { rerender } = renderMaterials();

        fireEvent.click(await screen.findByRole('button', { name: 'workOrders.applyBom' }));
        expect(await screen.findByRole('button', { name: 'workOrders.bomAlreadyApplied' })).toBeDisabled();

        rerender(
            <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
                <WorkOrderMaterials
                    workOrderId="work-order-2"
                    facilityId="facility-1"
                    partId="part-2"
                    canEdit
                    isFinished={false}
                />
            </QueryClientProvider>,
        );

        const nextButton = await screen.findByRole('button', { name: 'workOrders.applyBom' });
        expect(nextButton).toBeEnabled();
        fireEvent.click(nextButton);
        await waitFor(() => expect(mocks.applyBom).toHaveBeenCalledTimes(2));
        expect(mocks.applyBom.mock.calls[1][0]).toBe('work-order-2');
    });

    it('consumes selected inventory and returns an issued line with version guards', async () => {
        mocks.inventoryGetAll.mockResolvedValue({ data: [
            { id: 'item-1', name: 'Filter', unit: 'pcs', currentStock: '10', version: 5 },
            { id: 'item-invalid', name: 'Corrupt', unit: 'pcs', currentStock: 'not-a-number', version: 1 },
        ] });
        mocks.materialsGet.mockResolvedValue({ data: {
            lines: [
                {
                    id: 'line-1', inventoryItemId: 'item-1', itemNameSnapshot: 'Filter', unitSnapshot: 'pcs',
                    issuedQuantity: '3', returnedQuantity: '1', version: 7,
                    inventoryItem: { id: 'item-1', name: 'Filter', unit: 'pcs', version: 5 },
                },
                {
                    id: 'line-2', inventoryItemId: 'item-2', itemNameSnapshot: 'Consumed', unitSnapshot: 'pcs',
                    issuedQuantity: '1', returnedQuantity: '1', version: 2,
                },
            ],
            movements: [
                { id: 'movement-1', type: 'OUT', quantity: '2', inventoryItem: { name: 'Filter', unit: 'pcs' } },
                { id: 'movement-2', type: 'IN', quantity: '1', inventoryItem: { name: 'Filter', unit: 'pcs' } },
            ],
        } });
        mocks.consume.mockResolvedValue({ data: { replayed: false } });
        mocks.returnMaterial.mockResolvedValue({ data: { replayed: false } });
        const { client } = renderMaterials();
        const otherInventoryList = queryKeys.inventory.list({ facilityId: 'facility-2', limit: 20 });
        const inventoryDetail = queryKeys.inventory.detail('item-1');
        client.setQueryData(otherInventoryList, { data: [] });
        client.setQueryData(inventoryDetail, { data: { id: 'item-1' } });

        expect(await screen.findByText('-2 pcs · Filter')).toBeInTheDocument();
        expect(screen.getByText('+1 pcs · Filter')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'common.update' })).toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: 'common.update' })).toHaveLength(1);

        fireEvent.click(screen.getByRole('button', { name: 'common.add' }));
        await screen.findByRole('option', { name: /Filter \(10 pcs\)/ });
        fireEvent.change(screen.getByLabelText('common.label'), { target: { value: 'item-1' } });
        fireEvent.change(screen.getAllByRole('spinbutton')[0], { target: { value: '2.5' } });
        fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'Routine replacement' } });
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.consume).toHaveBeenCalledWith('work-order-1', {
            items: [{ inventoryItemId: 'item-1', quantity: '2.5', expectedVersion: 5 }],
            idempotencyKey: expect.stringMatching(/^wo-consume-/),
            reason: 'Routine replacement',
        }));
        await waitFor(() => {
            expect(client.getQueryState(otherInventoryList)?.isInvalidated).toBe(true);
            expect(client.getQueryState(inventoryDetail)?.isInvalidated).toBe(true);
        });

        fireEvent.click(await screen.findByRole('button', { name: 'common.update' }));
        const quantities = screen.getAllByRole('spinbutton');
        fireEvent.change(quantities[quantities.length - 1], { target: { value: '1.5' } });
        const reasons = screen.getAllByRole('textbox');
        fireEvent.change(reasons[reasons.length - 1], { target: { value: 'Unused filter' } });
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.returnMaterial).toHaveBeenCalledWith('work-order-1', {
            inventoryItemId: 'item-1', quantity: '1.5', lineExpectedVersion: 7, inventoryExpectedVersion: 5,
            idempotencyKey: expect.stringMatching(/^wo-return-/), reason: 'Unused filter',
        }));
    });

    it('handles conflict/error responses and refuses actions without editable inventory context', async () => {
        mocks.inventoryGetAll.mockResolvedValue({ data: [] });
        mocks.applyBom.mockRejectedValue({ response: {
            status: 409,
            data: { error: { code: 'BOM_ALREADY_APPLIED', message: 'BOM already consumed' } },
        } });
        const initial = renderMaterials();
        fireEvent.click(await screen.findByRole('button', { name: 'workOrders.applyBom' }));
        expect(await screen.findByRole('button', { name: 'workOrders.bomAlreadyApplied' })).toBeDisabled();

        fireEvent.click(screen.getByRole('button', { name: 'common.add' }));
        expect(await screen.findByText('inventory.emptyForFilters')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'common.save' })).toBeDisabled();

        initial.unmount();
        const { unmount } = renderMaterials(null);
        expect(screen.queryByRole('button', { name: 'workOrders.applyBom' })).not.toBeInTheDocument();
        unmount();
        render(
            <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
                <WorkOrderMaterials workOrderId="work-order-finished" facilityId="facility-1" canEdit={false} isFinished />
            </QueryClientProvider>,
        );
        expect(screen.queryByRole('button', { name: 'common.add' })).not.toBeInTheDocument();
    });

    it('offers return but not consume on a cancelled order', async () => {
        mocks.materialsGet.mockResolvedValue({ data: {
            lines: [{
                id: 'line-1', inventoryItemId: 'item-1', itemNameSnapshot: 'Filter', unitSnapshot: 'pcs',
                issuedQuantity: '2', returnedQuantity: '0', version: 1,
                inventoryItem: { id: 'item-1', name: 'Filter', unit: 'pcs', version: 5 },
            }],
            movements: [], bomApplied: false, bomAppliedAt: null,
        } });
        render(
            <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
                <WorkOrderMaterials workOrderId="work-order-cancelled" facilityId="facility-1" canEdit isFinished canReturn />
            </QueryClientProvider>,
        );
        expect(await screen.findByRole('button', { name: 'common.update' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'common.add' })).not.toBeInTheDocument();
        expect(mocks.inventoryGetAll).not.toHaveBeenCalled();
    });
});
