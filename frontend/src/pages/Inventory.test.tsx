import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Inventory from './Inventory';
import { useAuthStore, type User, type UserRole } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';

const mocks = vi.hoisted(() => ({
    inventoryAPI: {
        getAll: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
        adjust: vi.fn(),
    },
    suppliersAPI: { getAll: vi.fn() },
    toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('../services/api', () => ({
    inventoryAPI: mocks.inventoryAPI,
    suppliersAPI: mocks.suppliersAPI,
}));

vi.mock('react-hot-toast', () => ({ default: mocks.toast }));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string, fallback?: string) => fallback ?? key }),
}));

vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ part: 'Part' }),
}));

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
            <button type="button" onClick={onClose}>Close test modal</button>
            {children}
        </section>
    ) : null,
}));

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
};

const secondInventoryItem = {
    ...inventoryItem,
    id: 'item-2',
    name: 'Oil Filter',
    partNumber: 'OF-002',
    version: 3,
};

const makeUser = (role: UserRole): User => ({
    id: `user-${role}`,
    email: `${role.toLowerCase()}@neryth.test`,
    name: role,
    role,
    companyId: 'company-1',
    companyName: 'Neryth',
});

function renderPage(user: User) {
    useAuthStore.setState({ user, isAuthenticated: true });
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    return render(
        <QueryClientProvider client={queryClient}>
            <Inventory />
        </QueryClientProvider>,
    );
}

async function openMovementModal(itemName = 'Spark Plug') {
    const user = userEvent.setup();
    const itemCell = await screen.findByText(itemName);
    const row = itemCell.closest('tr');
    if (!row) throw new Error(`Inventory row not found for ${itemName}`);
    await user.click(within(row).getByRole('button', { name: `inventory.movements: ${itemName}` }));
    return { user, dialog: screen.getByRole('dialog', { name: `inventory.movements: ${itemName}` }) };
}

describe('Inventory stock movement authorization and concurrency', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.inventoryAPI.getAll.mockResolvedValue({ data: [inventoryItem] });
        mocks.inventoryAPI.adjust.mockResolvedValue({ data: { id: 'movement-1' } });
        mocks.suppliersAPI.getAll.mockResolvedValue({ data: [] });
        useAuthStore.setState({ user: null, isAuthenticated: false, token: null, refreshToken: null });
        useFacilityStore.setState({ currentFacilityId: 'facility-1' });
    });

    it.each(['VIEWER', 'REQUESTER', 'TECHNICIAN', 'MANAGER'] as const)(
        'does not expose the stock movement control to %s',
        async (role) => {
            renderPage(makeUser(role));

            expect(await screen.findByText('Spark Plug')).toBeInTheDocument();
            expect(screen.queryByRole('button', { name: /inventory\.movements/ })).not.toBeInTheDocument();
        },
    );

    it.each(['ADMIN', 'SUPER_ADMIN'] as const)(
        'submits the inventory item version as expectedVersion for %s',
        async (role) => {
            renderPage(makeUser(role));
            const { user, dialog } = await openMovementModal();

            const quantity = within(dialog).getByRole('spinbutton');
            await user.clear(quantity);
            await user.type(quantity, '2');
            await user.click(within(dialog).getByRole('button', { name: 'common.save' }));

            await waitFor(() => expect(mocks.inventoryAPI.adjust).toHaveBeenCalledWith(
                'item-1',
                expect.objectContaining({
                    type: 'RESTOCK',
                    quantity: 2,
                    expectedVersion: 7,
                    idempotencyKey: expect.any(String),
                }),
            ));
        },
    );

    it('gives each movement control an item-specific accessible name and title', async () => {
        mocks.inventoryAPI.getAll.mockResolvedValue({ data: [inventoryItem, secondInventoryItem] });
        renderPage(makeUser('ADMIN'));

        const sparkPlugMovement = await screen.findByRole('button', {
            name: 'inventory.movements: Spark Plug',
        });
        const oilFilterMovement = screen.getByRole('button', {
            name: 'inventory.movements: Oil Filter',
        });

        expect(sparkPlugMovement).toHaveAttribute('title', 'inventory.movements: Spark Plug');
        expect(oilFilterMovement).toHaveAttribute('title', 'inventory.movements: Oil Filter');
    });

    it('shows the canonical 400 message instead of passing an error object to toast', async () => {
        mocks.inventoryAPI.adjust.mockRejectedValueOnce({
            response: {
                status: 400,
                data: { error: { code: 'INVALID_STOCK_MOVEMENT', message: 'Movement is invalid' } },
            },
        });
        renderPage(makeUser('ADMIN'));
        const { user, dialog } = await openMovementModal();

        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));

        await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Movement is invalid'));
    });

    it.each([
        [{ response: { status: 400, data: { error: 'Legacy movement failure' } } }, 'Legacy movement failure'],
        [{ response: { status: 500, data: {} } }, 'common.operationFailed'],
    ])('falls back safely for non-canonical movement errors', async (error, expectedMessage) => {
        mocks.inventoryAPI.adjust.mockRejectedValueOnce(error);
        renderPage(makeUser('ADMIN'));
        const { user, dialog } = await openMovementModal();

        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));

        await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(expectedMessage));
    });

    it.each([
        ['create', 'Could not create item'],
        ['update', 'Could not update item'],
        ['delete', 'Could not delete item'],
    ] as const)('shows the canonical message for %s failures', async (operation, message) => {
        mocks.inventoryAPI[operation].mockRejectedValueOnce({
            response: { status: 400, data: { error: { code: 'INVALID_INPUT', message } } },
        });
        renderPage(makeUser('ADMIN'));
        const user = userEvent.setup();
        await screen.findByText('Spark Plug');

        if (operation === 'create') {
            await user.click(screen.getByRole('button', { name: 'common.newItem' }));
            const dialog = screen.getByRole('dialog', { name: 'inventory.newItem' });
            await user.type(within(dialog).getByPlaceholderText('common.filter'), 'New Item');
            await user.click(within(dialog).getByRole('button', { name: 'common.add' }));
        } else {
            const row = screen.getByText('Spark Plug').closest('tr');
            if (!row) throw new Error('Spark Plug row not found');
            await user.click(within(row).getByRole('button', {
                name: operation === 'update' ? 'common.edit' : 'common.delete',
            }));

            if (operation === 'update') {
                await user.click(within(
                    screen.getByRole('dialog', { name: 'common.editItem' }),
                ).getByRole('button', { name: 'common.update' }));
            } else {
                await user.click(within(
                    screen.getByRole('dialog', { name: 'inventory.deleteItem' }),
                ).getByRole('button', { name: 'common.delete' }));
            }
        }

        await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(message));
    });

    it('reports a 409, closes stale input, and refetches inventory', async () => {
        mocks.inventoryAPI.adjust.mockRejectedValueOnce({
            response: {
                status: 409,
                data: { error: { code: 'OPTIMISTIC_LOCK_CONFLICT', message: 'Stock changed' } },
            },
        });
        renderPage(makeUser('ADMIN'));
        const { user, dialog } = await openMovementModal();

        await user.click(within(dialog).getByRole('button', { name: 'common.save' }));

        await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('inventory.stockDataChanged'));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'inventory.movements: Spark Plug' })).not.toBeInTheDocument());
        await waitFor(() => expect(mocks.inventoryAPI.getAll.mock.calls.length).toBeGreaterThanOrEqual(2));
    });
});
