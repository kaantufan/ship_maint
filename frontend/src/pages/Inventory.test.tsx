import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React, { useEffect } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Inventory from './Inventory';
import {
    clearInventoryCommandRegistry,
    getInventoryCommand,
    getUnresolvedInventoryCommands,
    type InventoryCommandPayload,
} from '../services/inventoryCommandRegistry';
import { useAuthStore, type User, type UserRole } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import { parseQuantityDecimalString, parseStockDecimalString } from '../lib/decimalString';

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
    dashboardAPI: { getStats: vi.fn().mockResolvedValue({ data: { quarantinedInventoryItems: 2 } }) },
    inventoryAPI: mocks.inventoryAPI,
    suppliersAPI: mocks.suppliersAPI,
    facilitiesAPI: mocks.facilitiesAPI,
}));

vi.mock('react-hot-toast', () => ({ default: mocks.toast }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown> | string) => {
            if (typeof options === 'object' && typeof options.name === 'string') return `${key}:${options.name}`;
            if (typeof options === 'object' && options.count !== undefined) return `${key}:${options.count}`;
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
    default: ({ isOpen, onClose, onConfirm, title, confirmText, cancelText, isLoading }: {
        isOpen: boolean;
        onClose: () => void;
        onConfirm: () => void;
        title: string;
        confirmText: string;
        cancelText: string;
        isLoading?: boolean;
    }) => {
        useEffect(() => {
            if (!isOpen) return undefined;
            const closeOnEscape = (event: KeyboardEvent) => {
                if (event.key === 'Escape') onClose();
            };
            document.addEventListener('keydown', closeOnEscape);
            return () => document.removeEventListener('keydown', closeOnEscape);
        }, [isOpen, onClose]);
        return isOpen ? (
            <section role="dialog" aria-label={title} onClick={(event) => {
                if (event.target === event.currentTarget) onClose();
            }}>
                <button type="button" onClick={onClose} disabled={isLoading}>{cancelText}</button>
                <button type="button" onClick={onConfirm} disabled={isLoading}>{isLoading ? 'common.processing' : confirmText}</button>
            </section>
        ) : null;
    },
}));
vi.mock('../components/Modal', () => ({
    default: function MockModal({ isOpen, onClose, title, children }: {
        isOpen: boolean;
        onClose: () => void;
        title: string;
        children: React.ReactNode;
    }) {
        useEffect(() => {
            if (!isOpen) return undefined;
            const closeOnEscape = (event: KeyboardEvent) => {
                if (event.key === 'Escape') onClose();
            };
            document.addEventListener('keydown', closeOnEscape);
            return () => document.removeEventListener('keydown', closeOnEscape);
        }, [isOpen, onClose]);
        return isOpen ? (
            <section role="dialog" aria-label={title} onClick={(event) => {
                if (event.target === event.currentTarget) onClose();
            }}>
                <div>
                    <button type="button" onClick={onClose}>test.close</button>
                    {children}
                </div>
            </section>
        ) : null;
    },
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
    currentStock: '10',
    minimumStock: '2',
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

const adjustmentResult = {
    kind: 'ADJUSTMENT' as const,
    commandId: 'command-adjust-1',
    movementId: 'movement-1',
    itemId: 'item-1',
    facilityId: 'facility-1',
    previousStock: '10',
    newStock: '11',
    version: 8,
    replayed: false,
};

const mappingResult = {
    kind: 'ASSIGN_FACILITY' as const,
    commandId: 'command-map-1',
    movementId: null,
    itemId: 'legacy-1',
    facilityId: 'facility-1',
    previousStock: '10',
    newStock: '10',
    version: 5,
    replayed: false,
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

async function openMapping() {
    const user = userEvent.setup();
    const legacyToggle = await screen.findByRole('button', { name: 'inventory.legacyReconciliation' });
    if (!screen.queryByText('Legacy Seal')) await user.click(legacyToggle);
    await user.click(await screen.findByRole('button', { name: 'inventory.assignFacilityTitle:Legacy Seal' }));
    return {
        user,
        dialog: screen.getByRole('dialog', { name: 'inventory.assignFacilityTitle:Legacy Seal' }) as HTMLElement,
    };
}

async function fillAndSubmitMapping(dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>, facilityId = 'facility-1', reason = 'Physical register') {
    await user.selectOptions(within(dialog).getByLabelText('inventory.facility'), facilityId);
    await user.clear(within(dialog).getByLabelText('inventory.mappingReason'));
    await user.type(within(dialog).getByLabelText('inventory.mappingReason'), reason);
    await user.click(within(dialog).getByRole('button', { name: /inventory\.(assignFacilityAction|retrySameCommand)/ }));
}

describe('Inventory facility-safe operations', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // The product intentionally refuses every mutation while offline.
        // happy-dom inherits the previous onlineMutationBoundary test's
        // navigator state, so these interaction tests explicitly model the
        // online precondition and keep offline behavior covered separately.
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
        clearInventoryCommandRegistry();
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
        mocks.inventoryAPI.adjust.mockResolvedValue({ success: true, data: adjustmentResult });
        mocks.inventoryAPI.assignFacility.mockResolvedValue({ success: true, data: mappingResult });
        mocks.suppliersAPI.getAll.mockResolvedValue({ data: [] });
        mocks.facilitiesAPI.getAll.mockResolvedValue({ data: facilities });
        useFacilityStore.setState({ currentFacilityId: 'facility-1', currentFacility: null });
    });

    it('keeps mutations closed while capabilities load and obeys server capabilities over local role', async () => {
        let resolveCapabilities!: (value: unknown) => void;
        mocks.inventoryAPI.getCapabilities.mockReturnValueOnce(new Promise((resolve) => { resolveCapabilities = resolve; }));
        const { queryClient, unmount } = renderPage('SUPER_ADMIN');

        expect((await screen.findAllByText('Spark Plug')).length).toBeGreaterThan(0);
        expect(screen.queryByRole('button', { name: 'common.newItem' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /inventory.adjustItem/ })).not.toBeInTheDocument();

        resolveCapabilities({ success: true, data: { view: true, manageCatalog: false, adjust: true, assignLegacyFacility: false } });
        await waitFor(() => expect(queryClient.getQueryState(['inventory', 'capabilities'])?.status).toBe('success'));
        expect((await screen.findAllByRole('button', { name: 'inventory.adjustItemTitle:Spark Plug' })).length)
            .toBeGreaterThan(0);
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
        await waitFor(() => expect(screen.getAllByText('Main Facility')).toHaveLength(3));
        expect(mocks.inventoryAPI.getAll).toHaveBeenCalledWith(expect.objectContaining({ facilityId: 'facility-1' }));

        const user = userEvent.setup();
        await user.selectOptions(screen.getByRole('combobox', { name: 'inventory.facilityFilter' }), 'facility-2');
        await waitFor(() => expect(mocks.inventoryAPI.getAll).toHaveBeenLastCalledWith(
            expect.objectContaining({ facilityId: 'facility-2' }),
        ));
        expect(screen.getByTestId('inventory-desktop')).toHaveClass('md:block');
        expect(screen.getByTestId('inventory-mobile')).toHaveClass('md:hidden');
        expect(screen.getByRole('combobox', { name: 'inventory.facilityFilter' }).closest('section')).toHaveClass('xl:grid-cols-[minmax(240px,1fr)_280px_auto_auto]');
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
        expect(payload).toStrictEqual({
            name: 'New Item',
            partNumber: null,
            description: null,
            unit: 'pcs',
            minimumStock: parseStockDecimalString('0'),
            location: null,
            supplierId: null,
            facilityId: 'facility-2',
        });
        expect(JSON.parse(JSON.stringify(payload))).toStrictEqual(payload);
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
        const reason = type === 'RESTOCK' ? {} : { reason: 'Cycle count' };
        expect(command).toStrictEqual({
            type,
            [amountField]: type === 'COUNT_CORRECTION'
                ? parseStockDecimalString(amount)
                : parseQuantityDecimalString(amount),
            ...reason,
            expectedVersion: 7,
            idempotencyKey: expect.any(String),
        });
        expect(JSON.parse(JSON.stringify(command))).toStrictEqual(command);
        expect(screen.queryByRole('option', { name: /transfer/i })).not.toBeInTheDocument();
    });

    it.each(['REMOVE', 'COUNT_CORRECTION'] as const)('requires a reason for %s', async (type) => {
        renderPage();
        const { user, dialog } = await openAdjustment();
        await user.selectOptions(within(dialog).getByLabelText('inventory.movementType'), type);
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        expect(await within(dialog).findByText('inventory.reasonRequired')).toBeInTheDocument();
        expect(mocks.inventoryAPI.adjust).not.toHaveBeenCalled();
    });

    it('keeps one idempotency key for uncertain retry and rotates it after payload change', async () => {
        mocks.inventoryAPI.adjust
            .mockRejectedValueOnce({ request: {}, message: 'Network Error' })
            .mockRejectedValueOnce({ request: {}, message: 'Network Error' })
            .mockResolvedValue({ success: true, data: adjustmentResult });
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
            .mockResolvedValueOnce({ success: true, data: adjustmentResult });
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
        await act(async () => { resolve({ success: true, data: adjustmentResult }); });
    });

    it('closes and refetches on a version conflict', async () => {
        mocks.inventoryAPI.adjust.mockRejectedValueOnce({
            response: { status: 409, data: { error: 'Stock changed', errorCode: 'INVENTORY_VERSION_CONFLICT' } },
        });
        renderPage();
        const { user, dialog } = await openAdjustment();
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'inventory.adjustItemTitle:Spark Plug' })).not.toBeInTheDocument());
        await waitFor(() => expect(mocks.inventoryAPI.getAll.mock.calls.length).toBeGreaterThan(1));
    });

    it('refreshes the canonical version but keeps the modal actionable on insufficient stock', async () => {
        mocks.inventoryAPI.adjust.mockRejectedValueOnce({
            response: { status: 409, data: { error: 'Insufficient stock', errorCode: 'INSUFFICIENT_STOCK' } },
        });
        mocks.inventoryAPI.getById.mockResolvedValueOnce({ success: true, data: { ...inventoryItem, currentStock: '1', version: 9 } });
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
            response: { status: 409, data: { error: 'Key reused', errorCode: 'IDEMPOTENCY_KEY_REUSED' } },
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
            .mockResolvedValueOnce({ success: true, data: mappingResult });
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

    it('fails closed while fresh capabilities are refetching and after a refetch error', async () => {
        let rejectCapabilities!: (reason: unknown) => void;
        mocks.inventoryAPI.getCapabilities
            .mockResolvedValueOnce({ success: true, data: { view: true, manageCatalog: true, adjust: true, assignLegacyFacility: true } })
            .mockReturnValueOnce(new Promise((_, reject) => { rejectCapabilities = reject; }));
        const { queryClient } = renderPage();
        expect(await screen.findByRole('button', { name: 'common.newItem' })).toBeInTheDocument();

        void queryClient.invalidateQueries({ queryKey: ['inventory', 'capabilities'] });
        await waitFor(() => expect(screen.queryByRole('button', { name: 'common.newItem' })).not.toBeInTheDocument());
        rejectCapabilities(new Error('capability endpoint offline'));
        expect(await screen.findByText('inventory.capabilitiesFailed')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'common.newItem' })).not.toBeInTheDocument();
    });

    it.each(['catalog', 'adjustment', 'mapping', 'delete'] as const)('closes an open %s workflow when its capability is revoked', async (workflow) => {
        const { queryClient } = renderPage();
        const user = userEvent.setup();
        if (workflow === 'catalog') {
            await user.click(await screen.findByRole('button', { name: 'common.newItem' }));
            expect(screen.getByRole('dialog', { name: 'inventory.newItem' })).toBeInTheDocument();
        } else if (workflow === 'adjustment') {
            await openAdjustment();
        } else if (workflow === 'mapping') {
            await openMapping();
        } else {
            const row = (await screen.findAllByText('Spark Plug'))[0].closest('[data-inventory-item]');
            if (!row) throw new Error('Inventory item row missing');
            await user.click(within(row as HTMLElement).getByRole('button', { name: 'inventory.deleteItemTitle:Spark Plug' }));
            expect(screen.getByRole('dialog', { name: 'inventory.deleteItem' })).toBeInTheDocument();
        }

        queryClient.setQueryData(['inventory', 'capabilities'], {
            success: true,
            data: {
                view: true,
                manageCatalog: workflow === 'adjustment' || workflow === 'mapping',
                adjust: workflow !== 'adjustment',
                assignLegacyFacility: workflow !== 'mapping',
            },
        });
        await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
    });

    it('renders distinct facility loading, error with retry, and empty states while create stays fail-closed', async () => {
        let rejectFacilities!: (reason: unknown) => void;
        mocks.facilitiesAPI.getAll.mockReturnValueOnce(new Promise((_, reject) => { rejectFacilities = reject; }));
        renderPage();
        expect(await screen.findByText('inventory.facilitiesLoading')).toBeInTheDocument();
        expect((await screen.findAllByRole('button', { name: 'common.newItem' })).every((button) => (button as HTMLButtonElement).disabled)).toBe(true);

        rejectFacilities(new Error('facility endpoint offline'));
        expect(await screen.findByText('inventory.facilitiesLoadFailed')).toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: 'common.newItem' }).every((button) => (button as HTMLButtonElement).disabled)).toBe(true);

        mocks.facilitiesAPI.getAll.mockResolvedValueOnce({ data: [] });
        await userEvent.setup().click(screen.getByRole('button', { name: 'inventory.retryFacilities' }));
        expect(await screen.findByText('inventory.noAccessibleFacilities')).toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: 'common.newItem' }).every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
    });

    it('shows an explicit legacy mapping blocker when facilities are unusable', async () => {
        mocks.facilitiesAPI.getAll.mockRejectedValueOnce(new Error('offline'));
        renderPage();
        const user = userEvent.setup();
        await user.click(await screen.findByRole('button', { name: 'inventory.legacyReconciliation' }));
        expect(await screen.findByText('inventory.mappingFacilitiesBlocked')).toBeInTheDocument();
        expect(await screen.findByRole('button', { name: 'inventory.assignFacilityTitle:Legacy Seal' })).toBeDisabled();
    });

    it.each([408, 425, 429, 500, 502, 503, 504])('treats HTTP %s as uncertain and retries an adjustment with the same key', async (status) => {
        mocks.inventoryAPI.adjust
            .mockRejectedValueOnce({ response: { status, data: { error: { code: 'UPSTREAM_FAILURE', message: 'raw upstream text' } } } })
            .mockResolvedValueOnce({ success: true, data: adjustmentResult });
        renderPage();
        const { user, dialog } = await openAdjustment();
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledTimes(1));
        const firstKey = mocks.inventoryAPI.adjust.mock.calls[0][1].idempotencyKey;
        expect(await within(dialog).findByText('inventory.uncertainRetry')).toBeInTheDocument();
        expect(mocks.toast.error).not.toHaveBeenCalledWith('raw upstream text');
        await user.click(within(dialog).getByRole('button', { name: 'inventory.retrySameCommand' }));
        await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledTimes(2));
        expect(mocks.inventoryAPI.adjust.mock.calls[1][1].idempotencyKey).toBe(firstKey);
    });

    it.each(['cancel', 'escape', 'backdrop', 'route'] as const)('retains an uncertain adjustment key across %s close and reopen', async (closeMode) => {
        mocks.inventoryAPI.adjust.mockRejectedValue({ response: { status: 503, data: { error: { code: 'SERVICE_UNAVAILABLE' } } } });
        const firstRender = renderPage();
        let { user, dialog } = await openAdjustment();
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledTimes(1));
        const firstKey = mocks.inventoryAPI.adjust.mock.calls[0][1].idempotencyKey;

        if (closeMode === 'cancel') await user.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
        else if (closeMode === 'escape') fireEvent.keyDown(document, { key: 'Escape' });
        else if (closeMode === 'backdrop') fireEvent.click(dialog);
        else firstRender.unmount();

        if (closeMode === 'route') renderPage();
        ({ user, dialog } = await openAdjustment());
        await user.click(within(dialog).getByRole('button', { name: 'inventory.retrySameCommand' }));
        await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledTimes(2));
        expect(mocks.inventoryAPI.adjust.mock.calls[1][1].idempotencyKey).toBe(firstKey);
    });

    it.each([
        ['REMOVE', 'inventory.quantity', 5, 'Issued to WO-42', 'cancel'],
        ['REMOVE', 'inventory.quantity', 5, 'Issued to WO-42', 'escape'],
        ['REMOVE', 'inventory.quantity', 5, 'Issued to WO-42', 'backdrop'],
        ['COUNT_CORRECTION', 'inventory.countedStock', 6, 'Cycle count', 'cancel'],
        ['COUNT_CORRECTION', 'inventory.countedStock', 6, 'Cycle count', 'escape'],
        ['COUNT_CORRECTION', 'inventory.countedStock', 6, 'Cycle count', 'backdrop'],
    ] as const)('restores exact same-mount %s payload after %s close', async (type, amountLabel, amount, reason, closeMode) => {
        mocks.inventoryAPI.adjust.mockRejectedValue({
            response: { status: 503, data: { error: 'temporary', errorCode: 'SERVICE_UNAVAILABLE' } },
        });
        renderPage();
        let { user, dialog } = await openAdjustment();
        await user.selectOptions(within(dialog).getByLabelText('inventory.movementType'), type);
        const amountInput = within(dialog).getByLabelText(amountLabel);
        await user.clear(amountInput);
        await user.type(amountInput, String(amount));
        await user.type(within(dialog).getByLabelText('inventory.movementReason'), reason);
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledTimes(1));
        const first = mocks.inventoryAPI.adjust.mock.calls[0][1];

        if (closeMode === 'cancel') await user.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
        else if (closeMode === 'escape') fireEvent.keyDown(document, { key: 'Escape' });
        else fireEvent.click(dialog);
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

        ({ user, dialog } = await openAdjustment());
        expect(within(dialog).getByText('inventory.uncertainRetry')).toBeInTheDocument();
        expect(within(dialog).getByLabelText('inventory.movementType')).toHaveValue(type);
        expect(within(dialog).getByLabelText(amountLabel)).toHaveValue(amount);
        expect(within(dialog).getByLabelText('inventory.movementReason')).toHaveValue(reason);
        await user.click(within(dialog).getByRole('button', { name: 'inventory.retrySameCommand' }));
        await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledTimes(2));
        expect(mocks.inventoryAPI.adjust.mock.calls[1][1]).toStrictEqual(first);
    });

    it.each(['cancel', 'escape', 'backdrop', 'route'] as const)('retains an uncertain mapping key across %s close and reopen', async (closeMode) => {
        mocks.inventoryAPI.assignFacility.mockRejectedValue({ response: { status: 504, data: { error: { code: 'GATEWAY_TIMEOUT' } } } });
        const firstRender = renderPage();
        let { user, dialog } = await openMapping();
        await fillAndSubmitMapping(dialog, user);
        await waitFor(() => expect(mocks.inventoryAPI.assignFacility).toHaveBeenCalledTimes(1));
        const firstKey = mocks.inventoryAPI.assignFacility.mock.calls[0][1].idempotencyKey;

        if (closeMode === 'cancel') await user.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
        else if (closeMode === 'escape') fireEvent.keyDown(document, { key: 'Escape' });
        else if (closeMode === 'backdrop') fireEvent.click(dialog);
        else firstRender.unmount();

        if (closeMode === 'route') renderPage();
        ({ user, dialog } = await openMapping());
        await fillAndSubmitMapping(dialog, user);
        await waitFor(() => expect(mocks.inventoryAPI.assignFacility).toHaveBeenCalledTimes(2));
        expect(mocks.inventoryAPI.assignFacility.mock.calls[1][1].idempotencyKey).toBe(firstKey);
    });

    it.each(['cancel', 'escape', 'backdrop'] as const)('restores exact same-mount mapping after %s close', async (closeMode) => {
        mocks.inventoryAPI.assignFacility.mockRejectedValue({
            response: { status: 503, data: { error: 'temporary', errorCode: 'SERVICE_UNAVAILABLE' } },
        });
        renderPage();
        let { user, dialog } = await openMapping();
        await fillAndSubmitMapping(dialog, user, 'facility-2', 'Verified quarantine register');
        await waitFor(() => expect(mocks.inventoryAPI.assignFacility).toHaveBeenCalledTimes(1));
        const first = mocks.inventoryAPI.assignFacility.mock.calls[0][1];

        if (closeMode === 'cancel') await user.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
        else if (closeMode === 'escape') fireEvent.keyDown(document, { key: 'Escape' });
        else fireEvent.click(dialog);
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

        ({ user, dialog } = await openMapping());
        expect(within(dialog).getByText('inventory.uncertainRetry')).toBeInTheDocument();
        expect(within(dialog).getByLabelText('inventory.facility')).toHaveValue('facility-2');
        expect(within(dialog).getByLabelText('inventory.mappingReason')).toHaveValue('Verified quarantine register');
        await user.click(within(dialog).getByRole('button', { name: 'inventory.retrySameCommand' }));
        await waitFor(() => expect(mocks.inventoryAPI.assignFacility).toHaveBeenCalledTimes(2));
        expect(mocks.inventoryAPI.assignFacility.mock.calls[1][1]).toStrictEqual(first);
    });

    it('rotates mapping keys on payload change and after a definitive rejection', async () => {
        mocks.inventoryAPI.assignFacility
            .mockRejectedValueOnce({ response: { status: 503, data: { error: { code: 'SERVICE_UNAVAILABLE' } } } })
            .mockRejectedValueOnce({ response: { status: 409, data: { error: { code: 'LEGACY_INVENTORY_MAPPING_CONFLICT' } } } })
            .mockResolvedValueOnce({ success: true, data: mappingResult });
        renderPage();
        const { user, dialog } = await openMapping();
        await fillAndSubmitMapping(dialog, user);
        await waitFor(() => expect(mocks.inventoryAPI.assignFacility).toHaveBeenCalledTimes(1));
        const uncertainKey = mocks.inventoryAPI.assignFacility.mock.calls[0][1].idempotencyKey;

        await fillAndSubmitMapping(dialog, user, 'facility-2', 'Different verified source');
        await waitFor(() => expect(mocks.inventoryAPI.assignFacility).toHaveBeenCalledTimes(2));
        const rejectedKey = mocks.inventoryAPI.assignFacility.mock.calls[1][1].idempotencyKey;
        expect(rejectedKey).not.toBe(uncertainKey);
        await user.click(within(dialog).getByRole('button', { name: 'inventory.assignFacilityAction' }));
        await waitFor(() => expect(mocks.inventoryAPI.assignFacility).toHaveBeenCalledTimes(3));
        expect(mocks.inventoryAPI.assignFacility.mock.calls[2][1].idempotencyKey).not.toBe(rejectedKey);
    });

    it('blocks a synchronous mapping double submit and sends an exact payload', async () => {
        let resolve!: (value: unknown) => void;
        mocks.inventoryAPI.assignFacility.mockReturnValue(new Promise((done) => { resolve = done; }));
        renderPage();
        const { user, dialog } = await openMapping();
        await user.selectOptions(within(dialog).getByLabelText('inventory.facility'), 'facility-2');
        await user.type(within(dialog).getByLabelText('inventory.mappingReason'), 'Verified source');
        const form = within(dialog).getByRole('button', { name: 'inventory.assignFacilityAction' }).closest('form');
        if (!form) throw new Error('Mapping form missing');
        await act(async () => {
            fireEvent.submit(form);
            fireEvent.submit(form);
            await Promise.resolve();
        });
        await waitFor(() => expect(mocks.inventoryAPI.assignFacility).toHaveBeenCalledTimes(1));
        expect(mocks.inventoryAPI.assignFacility.mock.calls[0]).toStrictEqual(['legacy-1', {
            facilityId: 'facility-2',
            expectedVersion: 4,
            reason: 'Verified source',
            idempotencyKey: expect.any(String),
        }]);
        expect(JSON.parse(JSON.stringify(mocks.inventoryAPI.assignFacility.mock.calls[0][1])))
            .toStrictEqual(mocks.inventoryAPI.assignFacility.mock.calls[0][1]);
        await act(async () => { resolve({ success: true, data: mappingResult }); });
    });

    it('uses exact update and delete versions and localizes application rejections without raw messages', async () => {
        mocks.inventoryAPI.update.mockRejectedValueOnce({
            response: { status: 400, data: { error: 'raw duplicate text', errorCode: 'PART_NUMBER_CONFLICT' } },
        });
        mocks.inventoryAPI.delete.mockRejectedValueOnce({
            response: { status: 409, data: { error: 'raw relation text', errorCode: 'INVENTORY_ITEM_IN_USE' } },
        });
        renderPage();
        const user = userEvent.setup();
        const row = (await screen.findAllByText('Spark Plug'))[0].closest('[data-inventory-item]');
        if (!row) throw new Error('Inventory item row missing');
        await user.click(within(row as HTMLElement).getByRole('button', { name: 'inventory.editItemTitle:Spark Plug' }));
        const editDialog = screen.getByRole('dialog', { name: 'common.editItem' });
        const name = within(editDialog).getByLabelText('inventory.itemName');
        await user.clear(name);
        await user.type(name, 'Updated Spark Plug');
        await user.click(within(editDialog).getByRole('button', { name: 'common.update' }));
        await waitFor(() => expect(mocks.inventoryAPI.update).toHaveBeenCalledTimes(1));
        expect(mocks.inventoryAPI.update.mock.calls[0]).toStrictEqual(['item-1', {
            name: 'Updated Spark Plug',
            unit: 'pcs',
            minimumStock: '2',
            partNumber: 'SP-001',
            description: 'Ignition component',
            location: 'Shelf A',
            supplierId: null,
            expectedVersion: 7,
        }]);
        expect(JSON.parse(JSON.stringify(mocks.inventoryAPI.update.mock.calls[0][1])))
            .toStrictEqual(mocks.inventoryAPI.update.mock.calls[0][1]);
        expect(mocks.toast.error).toHaveBeenCalledWith('inventory.partNumberConflict');
        expect(mocks.toast.error).not.toHaveBeenCalledWith('raw duplicate text');

        await user.click(within(row as HTMLElement).getByRole('button', { name: 'inventory.deleteItemTitle:Spark Plug' }));
        const deleteDialog = screen.getByRole('dialog', { name: 'inventory.deleteItem' });
        expect(within(deleteDialog).getByRole('button', { name: 'common.cancel' })).toBeInTheDocument();
        await user.click(within(deleteDialog).getByRole('button', { name: 'common.delete' }));
        await waitFor(() => expect(mocks.inventoryAPI.delete).toHaveBeenCalledWith('item-1', 7));
        expect(mocks.toast.error).toHaveBeenCalledWith('inventory.itemInUse');
        expect(mocks.toast.error).not.toHaveBeenCalledWith('raw relation text');
    });

    it('closes and refetches legacy inventory after an immutable facility rejection', async () => {
        mocks.inventoryAPI.assignFacility.mockRejectedValueOnce({
            response: { status: 409, data: { error: 'raw immutable text', errorCode: 'INVENTORY_FACILITY_IMMUTABLE' } },
        });
        renderPage();
        const { user, dialog } = await openMapping();
        await fillAndSubmitMapping(dialog, user);
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'inventory.assignFacilityTitle:Legacy Seal' })).not.toBeInTheDocument());
        expect(mocks.toast.error).toHaveBeenCalledWith('inventory.facilityImmutable');
        expect(mocks.toast.error).not.toHaveBeenCalledWith('raw immutable text');
        await waitFor(() => expect(mocks.inventoryAPI.getLegacyUnassigned.mock.calls.length).toBeGreaterThan(1));
    });

    it.each([
        ['INVENTORY_FACILITY_UNASSIGNED', 'inventory.facilityUnassigned'],
        ['FACILITY_ACCESS_DENIED', 'inventory.facilityAccessDenied'],
        ['INVENTORY_STOCK_OVERFLOW', 'inventory.stockOverflow'],
    ] as const)('maps %s to localized actionable copy without exposing backend text', async (code, translationKey) => {
        mocks.inventoryAPI.adjust.mockRejectedValueOnce({
            response: { status: 409, data: { error: { code, message: 'raw backend detail' } } },
        });
        renderPage();
        const { user, dialog } = await openAdjustment();
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(translationKey));
        expect(mocks.toast.error).not.toHaveBeenCalledWith('raw backend detail');
    });

    it.each(['update', 'delete'] as const)('closes and refetches after a %s version conflict', async (operation) => {
        const conflict = {
            response: { status: 409, data: { error: { code: 'INVENTORY_VERSION_CONFLICT', message: 'raw conflict' } } },
        };
        if (operation === 'update') mocks.inventoryAPI.update.mockRejectedValueOnce(conflict);
        else mocks.inventoryAPI.delete.mockRejectedValueOnce(conflict);
        renderPage();
        const user = userEvent.setup();
        const row = (await screen.findAllByText('Spark Plug'))[0].closest('[data-inventory-item]');
        if (!row) throw new Error('Inventory item row missing');

        if (operation === 'update') {
            await user.click(within(row as HTMLElement).getByRole('button', { name: 'inventory.editItemTitle:Spark Plug' }));
            const dialog = screen.getByRole('dialog', { name: 'common.editItem' });
            await user.click(within(dialog).getByRole('button', { name: 'common.update' }));
        } else {
            await user.click(within(row as HTMLElement).getByRole('button', { name: 'inventory.deleteItemTitle:Spark Plug' }));
            await user.click(within(screen.getByRole('dialog', { name: 'inventory.deleteItem' })).getByRole('button', { name: 'common.delete' }));
        }

        await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
        await waitFor(() => expect(mocks.inventoryAPI.getAll.mock.calls.length).toBeGreaterThan(1));
        expect(mocks.toast.error).toHaveBeenCalledWith('inventory.versionConflict');
        expect(mocks.toast.error).not.toHaveBeenCalledWith('raw conflict');
    });

    it('keeps mapping open without guessing after a mapping conflict', async () => {
        mocks.inventoryAPI.assignFacility.mockRejectedValueOnce({
            response: { status: 409, data: { error: 'raw mapping detail', errorCode: 'LEGACY_INVENTORY_MAPPING_CONFLICT' } },
        });
        renderPage();
        const { user, dialog } = await openMapping();
        await fillAndSubmitMapping(dialog, user, 'facility-2', 'Verified source');
        await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('inventory.mappingConflict'));
        expect(dialog).toBeInTheDocument();
        expect(within(dialog).getByLabelText('inventory.facility')).toHaveValue('facility-2');
        expect(mocks.toast.error).not.toHaveBeenCalledWith('raw mapping detail');
    });

    it('clears unresolved command keys when the authenticated session is cleared', async () => {
        mocks.inventoryAPI.adjust.mockRejectedValue({ response: { status: 502, data: { error: { code: 'BAD_GATEWAY' } } } });
        const firstRender = renderPage('VIEWER');
        let { user, dialog } = await openAdjustment();
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledTimes(1));
        const firstPrincipalKey = mocks.inventoryAPI.adjust.mock.calls[0][1].idempotencyKey;
        firstRender.unmount();

        useAuthStore.getState().logout();
        renderPage('ADMIN');
        ({ user, dialog } = await openAdjustment());
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledTimes(2));
        expect(mocks.inventoryAPI.adjust.mock.calls[1][1].idempotencyKey).not.toBe(firstPrincipalKey);
    });

    it.each([
        ['REMOVE', { quantity: parseQuantityDecimalString('3'), reason: 'Issued to WO-7' }, 'inventory.quantity', 3],
        ['COUNT_CORRECTION', { newQuantity: parseStockDecimalString('8'), reason: 'Cycle count' }, 'inventory.countedStock', 8],
    ] as const)('rehydrates an unresolved %s draft and uncertain banner after reload', async (type, amount, amountLabel, amountValue) => {
        const user = makeUser('VIEWER');
        useAuthStore.setState({ user, isAuthenticated: true });
        const principal = `${user.companyId}:${user.id}`;
        const unresolved = getInventoryCommand(principal, 'adjustment', inventoryItem.id, {
            type,
            ...amount,
            expectedVersion: inventoryItem.version,
        } as InventoryCommandPayload);
        mocks.inventoryAPI.getById.mockResolvedValueOnce({
            success: true,
            data: { ...inventoryItem, version: 99 },
        });

        renderPage();
        const dialog = await screen.findByRole('dialog', { name: 'inventory.adjustItemTitle:Spark Plug' });
        expect(within(dialog).getByText('inventory.uncertainRetry')).toBeInTheDocument();
        expect(within(dialog).getByLabelText('inventory.movementType')).toHaveValue(type);
        expect(within(dialog).getByLabelText(amountLabel)).toHaveValue(amountValue);
        expect(within(dialog).getByLabelText('inventory.movementReason')).toHaveValue(amount.reason);
        await userEvent.setup().click(within(dialog).getByRole('button', { name: 'inventory.retrySameCommand' }));
        await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledTimes(1));
        expect(mocks.inventoryAPI.adjust.mock.calls[0][1]).toStrictEqual({
            type,
            ...amount,
            expectedVersion: inventoryItem.version,
            idempotencyKey: unresolved.idempotencyKey,
        });
    });

    it('shows a deterministic unresolved queue and surfaces the next command after definitive clear', async () => {
        const user = makeUser('VIEWER');
        useAuthStore.setState({ user, isAuthenticated: true });
        const principal = `${user.companyId}:${user.id}`;
        const adjustment = getInventoryCommand(principal, 'adjustment', inventoryItem.id, {
            type: 'REMOVE', quantity: parseQuantityDecimalString('2'), reason: 'Queue first', expectedVersion: 7,
        });
        const mapping = getInventoryCommand(principal, 'facility-mapping', legacyItem.id, {
            facilityId: 'facility-2', reason: 'Queue second', expectedVersion: 4,
        });

        renderPage();
        expect(await screen.findByText('inventory.unresolvedCommandsPending:2')).toBeInTheDocument();
        const adjustmentDialog = await screen.findByRole('dialog', { name: 'inventory.adjustItemTitle:Spark Plug' });
        await userEvent.setup().click(within(adjustmentDialog).getByRole('button', { name: 'inventory.retrySameCommand' }));
        await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledWith('item-1', {
            ...adjustment.payload,
            idempotencyKey: adjustment.idempotencyKey,
        }));

        const mappingDialog = await screen.findByRole('dialog', { name: 'inventory.assignFacilityTitle:Legacy Seal' });
        expect(within(mappingDialog).getByText('inventory.uncertainRetry')).toBeInTheDocument();
        expect(within(mappingDialog).getByLabelText('inventory.mappingReason')).toHaveValue('Queue second');
        expect(screen.getByText('inventory.unresolvedCommandsPending:1')).toBeInTheDocument();
        expect(mapping.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/i);
    });

    it('shows a targeted retry when recovery fetch fails instead of silently latching', async () => {
        const user = makeUser('VIEWER');
        useAuthStore.setState({ user, isAuthenticated: true });
        getInventoryCommand(`${user.companyId}:${user.id}`, 'adjustment', inventoryItem.id, {
            type: 'REMOVE', quantity: parseQuantityDecimalString('2'), reason: 'Recover me', expectedVersion: 7,
        });
        mocks.inventoryAPI.getById
            .mockRejectedValueOnce(new Error('recovery offline'))
            .mockResolvedValueOnce({ success: true, data: inventoryItem });

        renderPage();
        expect(await screen.findByText('inventory.recoveryFailed:item-1')).toBeInTheDocument();
        expect(screen.getByText('inventory.unresolvedCommandsPending:1')).toBeInTheDocument();
        await userEvent.setup().click(screen.getByRole('button', { name: 'inventory.retryRecovery' }));
        const dialog = await screen.findByRole('dialog', { name: 'inventory.adjustItemTitle:Spark Plug' });
        expect(within(dialog).getByText('inventory.uncertainRetry')).toBeInTheDocument();
        expect(mocks.inventoryAPI.getById).toHaveBeenCalledTimes(2);
    });

    it('rehydrates an unresolved legacy mapping only through the reconciliation list contract', async () => {
        const user = makeUser('VIEWER');
        useAuthStore.setState({ user, isAuthenticated: true });
        const principal = `${user.companyId}:${user.id}`;
        const unresolved = getInventoryCommand(principal, 'facility-mapping', legacyItem.id, {
            facilityId: 'facility-2', reason: 'Verified register', expectedVersion: 4,
        });
        mocks.inventoryAPI.getById.mockRejectedValue(new Error('operational getById must not read quarantined inventory'));
        mocks.inventoryAPI.getLegacyUnassigned.mockResolvedValueOnce({ success: true, data: [legacyItem] });

        renderPage();
        const dialog = await screen.findByRole('dialog', { name: 'inventory.assignFacilityTitle:Legacy Seal' });
        expect(within(dialog).getByText('inventory.uncertainRetry')).toBeInTheDocument();
        expect(within(dialog).getByLabelText('inventory.facility')).toHaveValue('facility-2');
        expect(within(dialog).getByLabelText('inventory.mappingReason')).toHaveValue('Verified register');
        await userEvent.setup().click(within(dialog).getByRole('button', { name: 'inventory.retrySameCommand' }));
        await waitFor(() => expect(mocks.inventoryAPI.assignFacility).toHaveBeenCalledTimes(1));
        expect(mocks.inventoryAPI.assignFacility.mock.calls[0][1]).toStrictEqual({
            facilityId: 'facility-2',
            reason: 'Verified register',
            expectedVersion: 4,
            idempotencyKey: unresolved.idempotencyKey,
        });
        expect(mocks.inventoryAPI.getById).not.toHaveBeenCalled();
        expect(mocks.inventoryAPI.getLegacyUnassigned).toHaveBeenCalled();
    });

    it('invalidates only mutable inventory roots and never capabilities or legacy after adjustment', async () => {
        const { queryClient } = renderPage();
        const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
        const { user, dialog } = await openAdjustment();
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledTimes(1));
        expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toStrictEqual([
            ['inventory', 'list'],
            ['inventory', 'detail'],
            ['inventory', 'bom'],
            ['inventory', 'movements'],
        ]);
        expect(mocks.inventoryAPI.getCapabilities).toHaveBeenCalledTimes(1);
        expect(mocks.inventoryAPI.getLegacyUnassigned).not.toHaveBeenCalled();
    });

    it('keeps insufficient-stock recovery actionable without triggering a capability refresh', async () => {
        mocks.inventoryAPI.adjust
            .mockRejectedValueOnce({ response: { status: 409, data: { error: 'low', errorCode: 'INSUFFICIENT_STOCK' } } })
            .mockResolvedValueOnce({ success: true, data: adjustmentResult });
        mocks.inventoryAPI.getById.mockResolvedValueOnce({ success: true, data: { ...inventoryItem, currentStock: '1', version: 9 } });
        renderPage();
        const { user, dialog } = await openAdjustment();
        await user.selectOptions(within(dialog).getByLabelText('inventory.movementType'), 'REMOVE');
        await user.type(within(dialog).getByLabelText('inventory.movementReason'), 'Issued');
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        expect(await within(dialog).findByText('inventory.availableStockValue:1')).toBeInTheDocument();
        expect(mocks.inventoryAPI.getCapabilities).toHaveBeenCalledTimes(1);
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.inventoryAPI.adjust.mock.calls[1][1].expectedVersion).toBe(9));
    });

    it('normalizes a stale initial facility filter and never sends it', async () => {
        useFacilityStore.setState({ currentFacilityId: 'revoked-facility', currentFacility: null });
        renderPage();
        const filter = await screen.findByRole('combobox', { name: 'inventory.facilityFilter' });
        await waitFor(() => expect(filter).toHaveValue(''));
        await waitFor(() => expect(mocks.inventoryAPI.getAll).toHaveBeenCalled());
        expect(mocks.inventoryAPI.getAll.mock.calls.every(([params]) => (
            params.facilityId !== 'revoked-facility'
        ))).toBe(true);
    });

    it.each(['create', 'mapping'] as const)('closes a %s draft when its selected facility is revoked live and never submits it', async (workflow) => {
        const { queryClient } = renderPage();
        const user = userEvent.setup();
        let dialog: HTMLElement;
        if (workflow === 'create') {
            await user.click(await screen.findByRole('button', { name: 'common.newItem' }));
            dialog = screen.getByRole('dialog', { name: 'inventory.newItem' });
            await user.selectOptions(within(dialog).getByLabelText('inventory.facility'), 'facility-2');
        } else {
            ({ dialog } = await openMapping());
            await user.selectOptions(within(dialog).getByLabelText('inventory.facility'), 'facility-2');
            await user.type(within(dialog).getByLabelText('inventory.mappingReason'), 'Register');
        }
        queryClient.setQueryData(['facilities'], { data: [facilities[0]] });
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(mocks.inventoryAPI.create).not.toHaveBeenCalled();
        expect(mocks.inventoryAPI.assignFacility).not.toHaveBeenCalled();
    });

    it('rejects a whitespace-only mapping reason without an API call', async () => {
        renderPage();
        const { user, dialog } = await openMapping();
        await user.selectOptions(within(dialog).getByLabelText('inventory.facility'), 'facility-1');
        await user.type(within(dialog).getByLabelText('inventory.mappingReason'), '   ');
        await user.click(within(dialog).getByRole('button', { name: 'inventory.assignFacilityAction' }));
        expect(await within(dialog).findByText('inventory.reasonRequired')).toBeInTheDocument();
        expect(mocks.inventoryAPI.assignFacility).not.toHaveBeenCalled();
    });

    it.each(['1.2345', 'Infinity', '999999999999999.9999'])('rejects invalid adjustment quantity %s without locking the modal', async (quantity) => {
        renderPage();
        const { user, dialog } = await openAdjustment();
        const input = within(dialog).getByLabelText('inventory.quantity');
        fireEvent.change(input, { target: { value: quantity } });
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        expect(mocks.inventoryAPI.adjust).not.toHaveBeenCalled();
        expect(within(dialog).getByRole('button', { name: 'common.cancel' })).toBeEnabled();
        await user.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('rejects overlong adjustment and mapping reasons without API calls or submit deadlocks', async () => {
        const overlong = 'x'.repeat(1001);
        renderPage();
        let { user, dialog } = await openAdjustment();
        await user.selectOptions(within(dialog).getByLabelText('inventory.movementType'), 'REMOVE');
        fireEvent.change(within(dialog).getByLabelText('inventory.movementReason'), { target: { value: overlong } });
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        expect(mocks.inventoryAPI.adjust).not.toHaveBeenCalled();
        expect(within(dialog).getByRole('button', { name: 'common.cancel' })).toBeEnabled();
        await user.click(within(dialog).getByRole('button', { name: 'common.cancel' }));

        ({ user, dialog } = await openMapping());
        await user.selectOptions(within(dialog).getByLabelText('inventory.facility'), 'facility-1');
        fireEvent.change(within(dialog).getByLabelText('inventory.mappingReason'), { target: { value: overlong } });
        await user.click(within(dialog).getByRole('button', { name: 'inventory.assignFacilityAction' }));
        expect(mocks.inventoryAPI.assignFacility).not.toHaveBeenCalled();
        expect(within(dialog).getByRole('button', { name: 'common.cancel' })).toBeEnabled();
    });

    it('reserves a mobile safe lane between inventory actions and the assistant dock', async () => {
        renderPage();
        expect(await screen.findByTestId('inventory-mobile-actions-item-1'))
            .toHaveClass('pr-16', 'sm:pr-0');
    });

    it('serializes delete confirmation and stays fail-safe against pending Escape/backdrop closes', async () => {
        let resolve!: (value: unknown) => void;
        mocks.inventoryAPI.delete.mockReturnValue(new Promise((done) => { resolve = done; }));
        renderPage();
        const user = userEvent.setup();
        const row = (await screen.findAllByText('Spark Plug'))[0].closest('[data-inventory-item]');
        if (!row) throw new Error('Inventory row missing');
        await user.click(within(row as HTMLElement).getByRole('button', { name: 'inventory.deleteItemTitle:Spark Plug' }));
        const dialog = screen.getByRole('dialog', { name: 'inventory.deleteItem' });
        const confirm = within(dialog).getByRole('button', { name: 'common.delete' });
        fireEvent.click(confirm);
        fireEvent.click(confirm);
        await waitFor(() => expect(mocks.inventoryAPI.delete).toHaveBeenCalledTimes(1));
        expect(within(dialog).getByRole('button', { name: 'common.processing' })).toBeDisabled();
        fireEvent.keyDown(document, { key: 'Escape' });
        fireEvent.click(dialog);
        expect(screen.getByRole('dialog', { name: 'inventory.deleteItem' })).toBeInTheDocument();
        await act(async () => { resolve({ success: true, data: { id: 'item-1', version: 8 } }); });
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'inventory.deleteItem' })).not.toBeInTheDocument());
    });

    it('does not accept a resolved success-false mutation as success', async () => {
        mocks.inventoryAPI.adjust.mockResolvedValueOnce({
            success: false,
            error: { code: 'INVENTORY_VERSION_CONFLICT', message: 'raw' },
        } as never);
        renderPage();
        const { user, dialog } = await openAdjustment();
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('inventory.versionConflict'));
        expect(mocks.toast.success).not.toHaveBeenCalledWith('inventory.movementSaved');
        expect(screen.queryByRole('dialog', { name: 'inventory.adjustItemTitle:Spark Plug' })).not.toBeInTheDocument();
    });

    it('surfaces the online-only policy when catalog creation is rejected offline', async () => {
        mocks.inventoryAPI.create.mockRejectedValueOnce({
            response: { data: { errorCode: 'ONLINE_REQUIRED' } },
        });
        renderPage();
        const user = userEvent.setup();
        await user.click(await screen.findByRole('button', { name: 'common.newItem' }));
        const dialog = screen.getByRole('dialog', { name: 'inventory.newItem' });
        await user.type(within(dialog).getByLabelText('inventory.itemName'), 'Offline item');
        await user.click(within(dialog).getByRole('button', { name: 'common.add' }));

        await waitFor(() => expect(mocks.inventoryAPI.create).toHaveBeenCalledTimes(1));
        expect(mocks.toast.error).toHaveBeenCalledWith('offline.onlineRequired');
        expect(screen.getByRole('dialog', { name: 'inventory.newItem' })).toBeInTheDocument();
    });

    it.each([
        null,
        {},
        '<html>proxy fallback</html>',
        { success: true, data: null },
        { success: true, data: { ...adjustmentResult, kind: 'ASSIGN_FACILITY' } },
        { success: true, data: { ...adjustmentResult, itemId: 'other-item' } },
        { success: true, data: { ...adjustmentResult, version: 1.5 } },
        { success: true, data: { kind: 'ADJUSTMENT', itemId: 'item-1' } },
    ])('keeps the exact adjustment key and success toast closed for malformed 2xx %#', async (response) => {
        mocks.inventoryAPI.adjust.mockResolvedValueOnce(response as never);
        renderPage();
        const { user, dialog } = await openAdjustment();
        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));
        expect(await within(dialog).findByText('inventory.uncertainRetry')).toBeInTheDocument();
        expect(mocks.toast.success).not.toHaveBeenCalledWith('inventory.movementSaved');
        expect(getUnresolvedInventoryCommands('company-1:user-VIEWER')).toHaveLength(1);
    });

    it('keeps a mapping unresolved when a 2xx result names the wrong item', async () => {
        mocks.inventoryAPI.assignFacility.mockResolvedValueOnce({
            success: true,
            data: { ...mappingResult, itemId: 'other-item' },
        });
        renderPage();
        const { user, dialog } = await openMapping();
        await fillAndSubmitMapping(dialog, user);
        expect(await within(dialog).findByText('inventory.uncertainRetry')).toBeInTheDocument();
        expect(mocks.toast.success).not.toHaveBeenCalledWith('inventory.facilityAssigned');
        expect(getUnresolvedInventoryCommands('company-1:user-VIEWER')).toHaveLength(1);
    });
});
