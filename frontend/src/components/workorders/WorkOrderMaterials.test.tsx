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

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
}

function renderMaterials(partId = 'part-1') {
    const client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const rendered = render(
        <QueryClientProvider client={client}>
            <WorkOrderMaterials
                workOrderId="work-order-1"
                facilityId="facility-1"
                partId={partId}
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
});
