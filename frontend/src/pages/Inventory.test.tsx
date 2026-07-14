import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Inventory from './Inventory';
import { useAuthStore, type User, type UserRole } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';

const mocks = vi.hoisted(() => ({
    inventoryAPI: {
        getCapabilities: vi.fn(),
        getAll: vi.fn(),
        getLegacyUnassigned: vi.fn(),
        getById: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
        adjust: vi.fn(),
        assignFacility: vi.fn(),
    },
    suppliersAPI: { getAll: vi.fn() },
    facilitiesAPI: { getAll: vi.fn() },
    toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('../services/api', () => ({
    inventoryAPI: mocks.inventoryAPI,
    suppliersAPI: mocks.suppliersAPI,
    facilitiesAPI: mocks.facilitiesAPI,
}));

vi.mock('react-hot-toast', () => ({ default: mocks.toast }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown> | string) => {
            if (typeof options === 'object' && typeof options.name === 'string') return `${key}:${options.name}`;
            if (typeof options === 'object' && typeof options.count === 'number') return `${key}:${options.count}`;
            return key;
        },
    }),
}));
vi.mock('../hooks/useTerminology', () => ({ useTerminology: () => ({ part: 'Part' }) }));
vi.mock('../components/SearchInput', () => ({
    default: ({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) => (
        <input aria-label={placeholder} value={value} onChange={(event) => onChange(event.target.value)} />
    ),
}));
vi.mock('../components/HintButton', () => ({ default: () => null }));
vi.mock('../components/StockLevelBar', () => ({ default: () => null }));
vi.mock('../components/ConfirmDialog', () => ({
    default: ({ isOpen, onConfirm, title, confirmText }: {
        isOpen: boolean;
        onConfirm: () => void;
        title: string;
        confirmText: string;
    }) => isOpen ? (
        <section role="dialog" aria-label={title}>
            <button type="button" onClick={onConfirm}>{confirmText}</button>
        </section>
    ) : null,
}));
vi.mock('../components/Modal', () => ({
    default: ({ isOpen, onClose, title, children }: {
        isOpen: boolean;
        onClose: () => void;
        title: string;
        children: React.ReactNode;
    }) => isOpen ? (
        <section role="dialog" aria-label={title}>
            <button type="button" onClick={onClose}>test.close</button>
            {children}
        </section>
    ) : null,
}));

const facilities = [
    { id: 'facility-1', name: 'Main Facility' },
    { id: 'facility-2', name: 'Remote Facility' },
];

const inventoryItem = {
    id: 'item-1',
    name: 'Spark Plug',
    description: 'Ignition component',
    partNumber: 'SP-001',
    unit: 'pcs',
    currentStock: 10,
    minimumStock: 2,
    location: 'Shelf A',
    supplierId: null,
    supplier: null,
    supplierNameSnapshot: null,
    version: 7,
    facilityId: 'facility-1',
    facility: facilities[0],
    deletedAt: null,
    companyId: 'company-1',
    createdAt: new Date('2026-07-14'),
    updatedAt: new Date('2026-07-14'),
};

const legacyItem = {
    ...inventoryItem,
    id: 'legacy-1',
    name: 'Legacy Seal',
    facilityId: null,
    facility: null,
    version: 4,
};

const makeUser = (role: UserRole): User => ({
    id: `user-${role}`,
    email: `${role.toLowerCase()}@neryth.test`,
    name: role,
    role,
    companyId: 'company-1',
    companyName: 'Neryth',
});

function renderPage(role: UserRole = 'VIEWER') {
    useAuthStore.setState({ user: makeUser(role), isAuthenticated: true });
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    return {
        queryClient,
        ...render(
            <QueryClientProvider client={queryClient}>
                <Inventory />
            </QueryClientProvider>,
        ),
    };
}

async function openAdjustment(itemName = 'Spark Plug') {
    const user = userEvent.setup();
    const row = (await screen.findAllByText(itemName))[0].closest('[data-inventory-item]');
    if (!row) throw new Error(`Inventory item not found: ${itemName}`);
    await user.click(within(row as HTMLElement).getByRole('button', { name: `inventory.adjustItemTitle:${itemName}` }));
    return { user, dialog: screen.getByRole('dialog', { name: `inventory.adjustItemTitle:${itemName}` }) as HTMLElement };
}

describe('Inventory facility-safe operations', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.inventoryAPI.getCapabilities.mockResolvedValue({
            success: true,
            data: { view: true, manageCatalog: true, adjust: true, assignLegacyFacility: true },
        });
        mocks.inventoryAPI.getAll.mockResolvedValue({ success: true, data: [inventoryItem] });
        mocks.inventoryAPI.getLegacyUnassigned.mockResolvedValue({ success: true, data: [legacyItem] });
        mocks.inventoryAPI.getById.mockResolvedValue({ success: true, data: inventoryItem });
        mocks.inventoryAPI.create.mockResolvedValue({ success: true, data: inventoryItem });
        mocks.inventoryAPI.update.mockResolvedValue({ success: true, data: inventoryItem });
        mocks.inventoryAPI.delete.mockResolvedValue({ success: true, data: { id: 'item-1', version: 8 } });
        mocks.inventoryAPI.adjust.mockResolvedValue({ success: true, data: { kind: 'ADJUSTMENT' } });
        mocks.inventoryAPI.assignFacility.mockResolvedValue({ success: true, data: { kind: 'ASSIGN_FACILITY' } });
        mocks.suppliersAPI.getAll.mockResolvedValue({ data: [] });
        mocks.facilitiesAPI.getAll.mockResolvedValue({ data: facilities });
        useFacilityStore.setState({ currentFacilityId: 'facility-1', currentFacility: null });
    });

    it('keeps mutations closed while capabilities load and obeys server capabilities over local role', async () => {
        let resolveCapabilities!: (value: unknown) => void;
        mocks.inventoryAPI.getCapabilities.mockReturnValueOnce(new Promise((resolve) => { resolveCapabilities = resolve; }));
        const { unmount } = renderPage('SUPER_ADMIN');

        expect((await screen.findAllByText('Spark Plug')).length).toBeGreaterThan(0);
        expect(screen.queryByRole('button', { name: 'common.newItem' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /inventory.adjustItem/ })).not.toBeInTheDocument();

        resolveCapabilities({ success: true, data: { view: true, manageCatalog: false, adjust: false, assignLegacyFacility: false } });
        await waitFor(() => expect(mocks.inventoryAPI.getCapabilities).toHaveBeenCalledTimes(1));
        expect(screen.queryByRole('button', { name: 'common.newItem' })).not.toBeInTheDocument();

        unmount();
        mocks.inventoryAPI.getCapabilities.mockResolvedValueOnce({
            success: true,
            data: { view: true, manageCatalog: true, adjust: true, assignLegacyFacility: true },
        });
        renderPage('VIEWER');
        expect(await screen.findByRole('button', { name: 'common.newItem' })).toBeInTheDocument();
    });

    it('scopes the list by the selected facility and renders facility context in desktop and mobile views', async () => {
        renderPage();
        expect(await screen.findAllByText('Main Facility')).toHaveLength(3);
        expect(mocks.inventoryAPI.getAll).toHaveBeenCalledWith(expect.objectContaining({ facilityId: 'facility-1' }));

        const user = userEvent.setup();
        await user.selectOptions(screen.getByRole('combobox', { name: 'inventory.facilityFilter' }), 'facility-2');
        await waitFor(() => expect(mocks.inventoryAPI.getAll).toHaveBeenLastCalledWith(
            expect.objectContaining({ facilityId: 'facility-2' }),
        ));
        expect(screen.getByTestId('inventory-desktop')).toHaveClass('md:block');
        expect(screen.getByTestId('inventory-mobile')).toHaveClass('md:hidden');
    });

    it('creates in an explicitly selected facility without submitting canonical stock state', async () => {
        renderPage('VIEWER');
        const user = userEvent.setup();
        await user.click(await screen.findByRole('button', { name: 'common.newItem' }));
        const dialog = screen.getByRole('dialog', { name: 'inventory.newItem' });
        expect(within(dialog).getByText('inventory.openingStockZero')).toBeInTheDocument();
        await user.type(within(dialog).getByLabelText('inventory.itemName'), 'New Item');
        await user.selectOptions(within(dialog).getByLabelText('inventory.facility'), 'facility-2');
        await user.click(within(dialog).getByRole('button', { name: 'common.add' }));

        await waitFor(() => expect(mocks.inventoryAPI.create).toHaveBeenCalledTimes(1));
        const payload = mocks.inventoryAPI.create.mock.calls[0][0];
        expect(payload).toEqual(expect.objectContaining({ name: 'New Item', facilityId: 'facility-2' }));
        expect(payload).not.toHaveProperty('currentStock');
        expect(payload).not.toHaveProperty('version');
    });

    it.each([
        ['RESTOCK', 'quantity', '3'],
        ['REMOVE', 'quantity', '2'],
        ['COUNT_CORRECTION', 'newQuantity', '8'],
    ] as const)('submits the exact %s command contract', async (type, amountField, amount) => {
        renderPage();
        const { user, dialog } = await openAdjustment();
        await user.selectOptions(within(dialog).getByLabelText('inventory.movementType'), type);
        const amountInput = within(dialog).getByLabelText(type === 'COUNT_CORRECTION' ? 'inventory.countedStock' : 'inventory.quantity');
        await user.clear(amountInput);
        await user.type(amountInput, amount);
        if (type !== 'RESTOCK') await user.type(within(dialog).getByLabelText('inventory.movementReason'), 'Cycle count');
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));

        await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledTimes(1));
        const command = mocks.inventoryAPI.adjust.mock.calls[0][1];
        expect(command).toEqual(expect.objectContaining({ type, [amountField]: Number(amount), expectedVersion: 7, idempotencyKey: expect.any(String) }));
        expect(command).not.toHaveProperty(type === 'COUNT_CORRECTION' ? 'quantity' : 'newQuantity');
        expect(command).not.toHaveProperty('currentStock');
        expect(command).not.toHaveProperty('facilityId');
        expect(screen.queryByRole('option', { name: /transfer/i })).not.toBeInTheDocument();
    });

    it('requires a reason for remove and count correction', async () => {
        renderPage();
        const { user, dialog } = await openAdjustment();
        await user.selectOptions(within(dialog).getByLabelText('inventory.movementType'), 'REMOVE');
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        expect(await within(dialog).findByText('inventory.reasonRequired')).toBeInTheDocument();
        expect(mocks.inventoryAPI.adjust).not.toHaveBeenCalled();
    });

    it('keeps one idempotency key for uncertain retry and rotates it after payload change', async () => {
        mocks.inventoryAPI.adjust
            .mockRejectedValueOnce({ request: {}, message: 'Network Error' })
            .mockRejectedValueOnce({ request: {}, message: 'Network Error' })
            .mockResolvedValue({ success: true, data: {} });
        renderPage();
        const { user, dialog } = await openAdjustment();
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledTimes(1));
        const firstKey = mocks.inventoryAPI.adjust.mock.calls[0][1].idempotencyKey;
        expect(within(dialog).getByText('inventory.uncertainRetry')).toBeInTheDocument();

        await user.click(within(dialog).getByRole('button', { name: 'inventory.retrySameCommand' }));
        await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledTimes(2));
        expect(mocks.inventoryAPI.adjust.mock.calls[1][1].idempotencyKey).toBe(firstKey);

        const quantity = within(dialog).getByLabelText('inventory.quantity');
        await user.clear(quantity);
        await user.type(quantity, '4');
        await user.click(within(dialog).getByRole('button', { name: 'inventory.retrySameCommand' }));
        await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledTimes(3));
        expect(mocks.inventoryAPI.adjust.mock.calls[2][1].idempotencyKey).not.toBe(firstKey);
    });

    it('rotates the command key after a definitive HTTP response', async () => {
        mocks.inventoryAPI.adjust
            .mockRejectedValueOnce({ response: { status: 400, data: { error: { code: 'INVALID_INVENTORY_COMMAND', message: 'Invalid' } } } })
            .mockResolvedValueOnce({ success: true, data: {} });
        renderPage();
        const { user, dialog } = await openAdjustment();
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledTimes(1));
        const rejectedKey = mocks.inventoryAPI.adjust.mock.calls[0][1].idempotencyKey;
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledTimes(2));
        expect(mocks.inventoryAPI.adjust.mock.calls[1][1].idempotencyKey).not.toBe(rejectedKey);
    });

    it('blocks a synchronous double submit', async () => {
        let resolve!: (value: unknown) => void;
        mocks.inventoryAPI.adjust.mockReturnValue(new Promise((done) => { resolve = done; }));
        renderPage();
        const { dialog } = await openAdjustment();
        const form = within(dialog).getByRole('button', { name: 'common.save' }).closest('form');
        if (!form) throw new Error('Adjustment form missing');
        await act(async () => {
            fireEvent.submit(form);
            fireEvent.submit(form);
            await Promise.resolve();
        });
        await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledTimes(1));
        await act(async () => { resolve({ success: true, data: {} }); });
    });

    it('closes and refetches on a version conflict', async () => {
        mocks.inventoryAPI.adjust.mockRejectedValueOnce({
            response: { status: 409, data: { error: { code: 'INVENTORY_VERSION_CONFLICT', message: 'Stock changed' } } },
        });
        renderPage();
        const { user, dialog } = await openAdjustment();
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'inventory.adjustItemTitle:Spark Plug' })).not.toBeInTheDocument());
        await waitFor(() => expect(mocks.inventoryAPI.getAll.mock.calls.length).toBeGreaterThan(1));
    });

    it('refreshes the canonical version but keeps the modal actionable on insufficient stock', async () => {
        mocks.inventoryAPI.adjust.mockRejectedValueOnce({
            response: { status: 409, data: { error: { code: 'INSUFFICIENT_STOCK', message: 'Insufficient stock' } } },
        });
        mocks.inventoryAPI.getById.mockResolvedValueOnce({ success: true, data: { ...inventoryItem, currentStock: 1, version: 9 } });
        renderPage();
        const { user, dialog } = await openAdjustment();
        await user.selectOptions(within(dialog).getByLabelText('inventory.movementType'), 'REMOVE');
        await user.type(within(dialog).getByLabelText('inventory.movementReason'), 'Issued');
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));

        expect(await within(dialog).findByText('inventory.insufficientStockRetry')).toBeInTheDocument();
        expect(within(dialog).getByText('inventory.availableStockValue:1')).toBeInTheDocument();
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.inventoryAPI.adjust.mock.calls[1][1].expectedVersion).toBe(9));
    });

    it('shows an explicit idempotency reuse error', async () => {
        mocks.inventoryAPI.adjust.mockRejectedValueOnce({
            response: { status: 409, data: { error: { code: 'IDEMPOTENCY_KEY_REUSED', message: 'Key reused' } } },
        });
        renderPage();
        const { user, dialog } = await openAdjustment();
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('inventory.idempotencyKeyReused'));
    });

    it('maps a quarantined item only from an explicit facility, reason, version, and key', async () => {
        renderPage();
        const user = userEvent.setup();
        await user.click(await screen.findByRole('button', { name: 'inventory.legacyReconciliation' }));
        expect(await screen.findByText('inventory.legacyBlocker')).toBeInTheDocument();
        expect(screen.getByText('Legacy Seal')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'inventory.assignFacilityTitle:Legacy Seal' }));
        const dialog = screen.getByRole('dialog', { name: 'inventory.assignFacilityTitle:Legacy Seal' });
        expect(within(dialog).getByLabelText('inventory.facility')).toHaveValue('');
        await user.selectOptions(within(dialog).getByLabelText('inventory.facility'), 'facility-2');
        await user.type(within(dialog).getByLabelText('inventory.mappingReason'), 'Verified warehouse register');
        await user.click(within(dialog).getByRole('button', { name: 'inventory.assignFacilityAction' }));

        await waitFor(() => expect(mocks.inventoryAPI.assignFacility).toHaveBeenCalledWith('legacy-1', {
            facilityId: 'facility-2',
            expectedVersion: 4,
            idempotencyKey: expect.any(String),
            reason: 'Verified warehouse register',
        }));
    });

    it('retries an uncertain mapping with the same key', async () => {
        mocks.inventoryAPI.assignFacility
            .mockRejectedValueOnce({ request: {}, message: 'Network Error' })
            .mockResolvedValueOnce({ success: true, data: {} });
        renderPage();
        const user = userEvent.setup();
        await user.click(await screen.findByRole('button', { name: 'inventory.legacyReconciliation' }));
        await user.click(await screen.findByRole('button', { name: 'inventory.assignFacilityTitle:Legacy Seal' }));
        const dialog = screen.getByRole('dialog', { name: 'inventory.assignFacilityTitle:Legacy Seal' });
        await user.selectOptions(within(dialog).getByLabelText('inventory.facility'), 'facility-1');
        await user.type(within(dialog).getByLabelText('inventory.mappingReason'), 'Physical register');
        await user.click(within(dialog).getByRole('button', { name: 'inventory.assignFacilityAction' }));
        await waitFor(() => expect(mocks.inventoryAPI.assignFacility).toHaveBeenCalledTimes(1));
        const firstKey = mocks.inventoryAPI.assignFacility.mock.calls[0][1].idempotencyKey;
        await user.click(within(dialog).getByRole('button', { name: 'inventory.retrySameCommand' }));
        await waitFor(() => expect(mocks.inventoryAPI.assignFacility).toHaveBeenCalledTimes(2));
        expect(mocks.inventoryAPI.assignFacility.mock.calls[1][1].idempotencyKey).toBe(firstKey);
    });

    it('does not fetch or expose legacy reconciliation without the capability', async () => {
        mocks.inventoryAPI.getCapabilities.mockResolvedValueOnce({
            success: true,
            data: { view: true, manageCatalog: true, adjust: true, assignLegacyFacility: false },
        });
        renderPage('SUPER_ADMIN');
        expect((await screen.findAllByText('Spark Plug')).length).toBeGreaterThan(0);
        expect(screen.queryByRole('button', { name: 'inventory.legacyReconciliation' })).not.toBeInTheDocument();
        expect(mocks.inventoryAPI.getLegacyUnassigned).not.toHaveBeenCalled();
    });

    it('renders an actionable list error and retries', async () => {
        mocks.inventoryAPI.getAll.mockRejectedValueOnce(new Error('offline'));
        renderPage();
        expect(await screen.findByText('inventory.loadFailed')).toBeInTheDocument();
        const user = userEvent.setup();
        await user.click(screen.getByRole('button', { name: 'common.retry' }));
        await waitFor(() => expect(mocks.inventoryAPI.getAll).toHaveBeenCalledTimes(2));
    });
});
