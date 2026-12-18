import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import Maintenance from './Maintenance';
import { useAuthStore, type User, type UserRole } from '../store/authStore';

const api = vi.hoisted(() => ({
    getAll: vi.fn(),
    remove: vi.fn(),
    toastError: vi.fn(),
}));

vi.mock('../services/api', () => ({
    maintenanceAPI: { getAll: api.getAll, delete: api.remove, create: vi.fn(), update: vi.fn(), review: vi.fn() },
    facilitiesAPI: { getAll: vi.fn().mockResolvedValue({ data: [] }) },
    systemsAPI: { getAll: vi.fn().mockResolvedValue({ data: [] }) },
    partsAPI: { getAll: vi.fn().mockResolvedValue({ data: [] }) },
    maintenanceTypesAPI: { getAll: vi.fn().mockResolvedValue({ data: [] }) },
    workOrdersAPI: {},
}));
vi.mock('../services/client', () => ({ default: { get: vi.fn().mockResolvedValue({ data: { data: [] } }) } }));
vi.mock('react-hot-toast', () => ({ default: { error: api.toastError, success: vi.fn() } }));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ maintenance: 'Maintenance', facility: 'Facility', facilities: 'Facilities', system: 'System', part: 'Part' }),
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string, fallback?: string) => fallback ?? key }),
}));
vi.mock('../components/HintButton', () => ({ default: () => null }));
vi.mock('../components/StatusBadge', () => ({ default: ({ status }: { status: string }) => <span>{status}</span> }));
vi.mock('../components/ConfirmDialog', () => ({
    default: ({ isOpen, onConfirm }: { isOpen: boolean; onConfirm: () => void }) =>
        isOpen ? <button type="button" onClick={onConfirm}>confirm-delete</button> : null,
}));

const makeUser = (role: UserRole): User => ({
    id: `user-${role}`, email: 'u@neryth.test', name: role, role,
    rank: { id: 'r', name: 'r', level: 1, canApprove: false, permissions: [] },
    companyId: 'company-1', companyName: 'Neryth',
});

const record = (id: string, status: string) => ({
    id, status, workDescription: `work ${id}`, performedDate: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z', performedBy: { id: 'someone', name: 'Someone' },
    part: { name: 'Pump', system: { name: 'Hydraulics', facility: { name: 'Plant' } } },
});

function renderAs(role: UserRole) {
    useAuthStore.setState({ user: makeUser(role), isAuthenticated: true });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    return render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={['/maintenance?view=records']}><Maintenance /></MemoryRouter>
        </QueryClientProvider>,
    );
}

describe('Maintenance delete control on approved records (REV-F-05)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        api.getAll.mockResolvedValue({
            data: [record('r-approved', 'APPROVED'), record('r-pending', 'PENDING')],
            pagination: { page: 1, pages: 1, total: 2 },
        });
    });

    it('hides delete on APPROVED for tenant ADMIN but keeps it on PENDING', async () => {
        renderAs('ADMIN');
        await screen.findByText('work r-approved');
        // One delete control only: the PENDING row.
        expect(screen.getAllByTitle('common.delete')).toHaveLength(1);
        const pendingRow = screen.getByText('work r-pending').closest('tr') as HTMLElement;
        expect(pendingRow.querySelector('[title="common.delete"]')).not.toBeNull();
    });

    it('shows delete on every record for SUPER_ADMIN', async () => {
        renderAs('SUPER_ADMIN');
        await screen.findByText('work r-approved');
        expect(screen.getAllByTitle('common.delete')).toHaveLength(2);
    });

    it('surfaces the server message from a 403 in the error toast', async () => {
        api.remove.mockRejectedValue({ response: { status: 403, data: { success: false, error: 'Cannot delete approved record' } } });
        renderAs('SUPER_ADMIN');
        await screen.findByText('work r-approved');
        fireEvent.click(screen.getAllByTitle('common.delete')[0]);
        fireEvent.click(await screen.findByText('confirm-delete'));
        await waitFor(() => expect(api.toastError).toHaveBeenCalledWith('Cannot delete approved record'));
    });
});
