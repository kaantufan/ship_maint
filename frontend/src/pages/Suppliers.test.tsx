import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { suppliersAPI, authState, toast } = vi.hoisted(() => ({
    suppliersAPI: {
        getAll: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
    },
    authState: {
        user: {
            id: 'admin-1',
            name: 'Admin',
            email: 'admin@example.test',
            role: 'ADMIN',
        },
    },
    toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('../services/api', () => ({ suppliersAPI }));
vi.mock('../store/authStore', () => ({
    useAuthStore: (selector: (state: typeof authState) => unknown) => selector(authState),
    isAdmin: (user: typeof authState.user) => (
        user.role === 'ADMIN' || user.role === 'SUPER_ADMIN'
    ),
}));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ part: 'Part' }),
}));
vi.mock('../components/HintButton', () => ({
    default: ({ hint }: { hint: string }) => <span>hint:{hint}</span>,
}));
vi.mock('react-hot-toast', () => ({ default: toast }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => key,
    }),
}));

import Suppliers from './Suppliers';

const supplier = {
    id: 'supplier-1',
    name: 'Ocean Spares',
    contactInfo: 'Ada Engineer',
    email: 'ada@ocean.test',
    phone: '+90 555 000 0000',
    address: 'Istanbul',
};

function renderPage() {
    const queryClient = new QueryClient({
        defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
        },
    });
    return render(
        <QueryClientProvider client={queryClient}>
            <Suppliers />
        </QueryClientProvider>,
    );
}

function supplierCard() {
    return screen.getByText(supplier.name).closest('.card') as HTMLElement;
}

function supplierForm() {
    return screen.getByLabelText(/common\.name/).closest('form') as HTMLFormElement;
}

describe('Suppliers', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        authState.user.role = 'ADMIN';
        suppliersAPI.getAll.mockResolvedValue({ data: [supplier] });
        suppliersAPI.create.mockResolvedValue({ success: true });
        suppliersAPI.update.mockResolvedValue({ success: true });
        suppliersAPI.delete.mockResolvedValue({ success: true });
    });

    it('renders loading, empty, and viewer-safe list states', async () => {
        let resolveList!: (value: unknown) => void;
        suppliersAPI.getAll.mockReturnValueOnce(new Promise((resolve) => {
            resolveList = resolve;
        }));
        const { container, unmount } = renderPage();
        expect(container.querySelectorAll('.skeleton')).toHaveLength(3);
        resolveList({ data: [] });
        expect(await screen.findByText('suppliers.noSuppliers')).toBeInTheDocument();
        unmount();

        authState.user.role = 'VIEWER';
        suppliersAPI.getAll.mockResolvedValueOnce({ data: [] });
        renderPage();
        expect(await screen.findByText('suppliers.noSuppliersDesc')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'suppliers.create' })).toBeNull();
    });

    it('renders supplier contact channels and hides all mutations from a viewer', async () => {
        authState.user.role = 'VIEWER';
        renderPage();

        expect(await screen.findByText('Ocean Spares')).toBeInTheDocument();
        expect(screen.getByText('Ada Engineer')).toBeInTheDocument();
        expect(screen.getByText('ada@ocean.test')).toBeInTheDocument();
        expect(screen.getByText('+90 555 000 0000')).toBeInTheDocument();
        expect(screen.getByText('Istanbul')).toBeInTheDocument();
        expect(supplierCard().querySelectorAll('button')).toHaveLength(0);
    });

    it('gives supplier mutation controls and form fields accessible names', async () => {
        renderPage();
        expect(await screen.findByRole('button', {
            name: 'common.edit Ocean Spares',
        })).toBeInTheDocument();
        expect(screen.getByRole('button', {
            name: 'common.delete Ocean Spares',
        })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'suppliers.create' }));
        expect(screen.getByLabelText(/common\.name/)).toHaveAttribute('id', 'supplier-name');
        expect(screen.getByLabelText('suppliers.contactPerson')).toHaveAttribute(
            'id',
            'supplier-contact-info',
        );
        expect(screen.getByLabelText('common.email')).toHaveAttribute('id', 'supplier-email');
        expect(screen.getByLabelText('suppliers.phone')).toHaveAttribute('id', 'supplier-phone');
        expect(screen.getByLabelText('suppliers.address')).toHaveAttribute(
            'id',
            'supplier-address',
        );
    });

    it('validates and creates a normalized supplier record', async () => {
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: 'suppliers.create' }));
        const form = supplierForm();
        fireEvent.submit(form);
        expect(await screen.findByText('common.nameRequired')).toBeInTheDocument();
        expect(suppliersAPI.create).not.toHaveBeenCalled();

        fireEvent.change(form.querySelector<HTMLInputElement>('input[name="name"]')!, {
            target: { value: 'Engine Parts Ltd' },
        });
        fireEvent.change(form.querySelector<HTMLInputElement>('input[name="contactInfo"]')!, {
            target: { value: '  Chief Buyer  ' },
        });
        fireEvent.change(form.querySelector<HTMLInputElement>('input[name="email"]')!, {
            target: { value: '  buyer@example.test  ' },
        });
        fireEvent.change(form.querySelector<HTMLInputElement>('input[name="phone"]')!, {
            target: { value: '   ' },
        });
        fireEvent.change(form.querySelector<HTMLTextAreaElement>('textarea[name="address"]')!, {
            target: { value: '  Tuzla  ' },
        });
        fireEvent.submit(form);

        await waitFor(() => expect(suppliersAPI.create).toHaveBeenCalledWith({
            name: 'Engine Parts Ltd',
            contactInfo: 'Chief Buyer',
            email: 'buyer@example.test',
            phone: undefined,
            address: 'Tuzla',
        }));
        await waitFor(() => expect(screen.queryByRole('dialog', {
            name: 'suppliers.newSupplier',
        })).not.toBeInTheDocument());
        expect(toast.success).toHaveBeenCalledWith('suppliers.create');
    });

    it('keeps create drafts recoverable on API failure and supports explicit cancel', async () => {
        suppliersAPI.create.mockRejectedValueOnce({
            response: {
                data: {
                    error: {
                        code: 'SUPPLIER_ALREADY_EXISTS',
                        message: 'Supplier name already exists',
                    },
                },
            },
        });
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: 'suppliers.create' }));
        const form = supplierForm();
        const name = form.querySelector<HTMLInputElement>('input[name="name"]')!;
        fireEvent.change(name, { target: { value: 'Duplicate supplier' } });
        fireEvent.submit(form);
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith(
            'Supplier name already exists',
        ));
        expect(name).toHaveValue('Duplicate supplier');

        fireEvent.click(within(form).getByRole('button', { name: 'common.cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog', {
            name: 'suppliers.newSupplier',
        })).not.toBeInTheDocument());
    });

    it('prefills, updates, and clears missing optional supplier fields', async () => {
        suppliersAPI.getAll.mockResolvedValueOnce({
            data: [{ ...supplier, contactInfo: null, email: null, phone: null, address: null }],
        });
        renderPage();
        await screen.findByText('Ocean Spares');
        const [edit] = supplierCard().querySelectorAll('button');
        fireEvent.click(edit);
        const form = supplierForm();
        expect(form.querySelector('input[name="name"]')).toHaveValue('Ocean Spares');
        expect(form.querySelector('input[name="email"]')).toHaveValue('');
        fireEvent.change(form.querySelector<HTMLInputElement>('input[name="name"]')!, {
            target: { value: 'Ocean Spares Europe' },
        });
        fireEvent.submit(form);

        await waitFor(() => expect(suppliersAPI.update).toHaveBeenCalledWith('supplier-1', {
            name: 'Ocean Spares Europe',
            contactInfo: undefined,
            email: undefined,
            phone: undefined,
            address: undefined,
        }));
        expect(toast.success).toHaveBeenCalledWith('common.update');
    });

    it('reports update failures and confirms supplier deletion', async () => {
        suppliersAPI.update.mockRejectedValueOnce(new Error('offline'));
        renderPage();
        await screen.findByText('Ocean Spares');
        const [edit, remove] = supplierCard().querySelectorAll('button');
        fireEvent.click(edit);
        fireEvent.submit(supplierForm());
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('errors.generic'));
        fireEvent.click(within(supplierForm()).getByRole('button', { name: 'common.cancel' }));

        fireEvent.click(remove);
        const dialog = await screen.findByRole('dialog', { name: 'suppliers.deleteSupplier' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.delete' }));
        await waitFor(() => expect(suppliersAPI.delete).toHaveBeenCalledWith('supplier-1'));
        await waitFor(() => expect(screen.queryByRole('dialog', {
            name: 'suppliers.deleteSupplier',
        })).not.toBeInTheDocument());
        expect(toast.success).toHaveBeenCalledWith('common.delete');
    });

    it('keeps the delete confirmation actionable after a server rejection', async () => {
        suppliersAPI.delete.mockRejectedValueOnce({
            response: { data: { error: 'Supplier is referenced by inventory' } },
        });
        renderPage();
        await screen.findByText('Ocean Spares');
        const remove = supplierCard().querySelectorAll('button')[1];
        fireEvent.click(remove);
        const dialog = await screen.findByRole('dialog', { name: 'suppliers.deleteSupplier' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.delete' }));
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith(
            'Supplier is referenced by inventory',
        ));
        expect(dialog).toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog', {
            name: 'suppliers.deleteSupplier',
        })).not.toBeInTheDocument());
    });
});
