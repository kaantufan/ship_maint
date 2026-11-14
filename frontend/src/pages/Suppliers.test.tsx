import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockSuppliersAPI, mockAuthState } = vi.hoisted(() => ({
    mockSuppliersAPI: { getAll: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    mockAuthState: { user: { id: 'u-1', role: 'ADMIN' } },
}));

vi.mock('../services/api', () => ({ suppliersAPI: mockSuppliersAPI }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../store/authStore', () => ({
    useAuthStore: (selector: (state: typeof mockAuthState) => unknown) => selector(mockAuthState),
    isAdmin: (user: { role: string }) => user.role === 'ADMIN' || user.role === 'SUPER_ADMIN',
}));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ part: 'Part', parts: 'Parts' }),
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

import Suppliers from './Suppliers';

function renderSuppliers() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    return render(
        <QueryClientProvider client={client}>
            <Suppliers />
        </QueryClientProvider>,
    );
}

describe('Suppliers row actions', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthState.user = { id: 'u-1', role: 'ADMIN' };
        mockSuppliersAPI.getAll.mockResolvedValue({ data: [
            { id: 'sup-1', name: 'Reliable Parts', email: 'sales@reliable.test', phone: '+90 555 0100' },
        ] });
        mockSuppliersAPI.delete.mockResolvedValue({});
    });

    it('names each row action after the supplier it affects', async () => {
        renderSuppliers();

        expect(await screen.findByRole('button', { name: 'common.edit: Reliable Parts' })).toHaveAttribute('type', 'button');
        expect(screen.getByRole('button', { name: 'common.delete: Reliable Parts' })).toHaveAttribute('type', 'button');
    });

    it('opens the edit form pre-filled with the supplier from its edit control', async () => {
        renderSuppliers();

        fireEvent.click(await screen.findByRole('button', { name: 'common.edit: Reliable Parts' }));

        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByDisplayValue('Reliable Parts')).toBeInTheDocument();
        expect(within(dialog).getByDisplayValue('sales@reliable.test')).toBeInTheDocument();
    });

    it('deletes a supplier only after the confirmation dialog is accepted', async () => {
        renderSuppliers();
        fireEvent.click(await screen.findByRole('button', { name: 'common.delete: Reliable Parts' }));

        const dialog = await screen.findByRole('dialog', { name: 'suppliers.deleteSupplier' });
        expect(mockSuppliersAPI.delete).not.toHaveBeenCalled();
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(mockSuppliersAPI.delete).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'common.delete: Reliable Parts' }));
        fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'common.delete' }));
        await waitFor(() => expect(mockSuppliersAPI.delete).toHaveBeenCalledWith('sup-1'));
    });

    it('hides the row actions from users who cannot manage suppliers', async () => {
        mockAuthState.user = { id: 'u-2', role: 'VIEWER' };
        renderSuppliers();

        expect(await screen.findByText('Reliable Parts')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'common.edit: Reliable Parts' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'common.delete: Reliable Parts' })).not.toBeInTheDocument();
    });
});
