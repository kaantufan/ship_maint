import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import Maintenance from './Maintenance';
import { useAuthStore, type User, type UserRole } from '../store/authStore';

const api = vi.hoisted(() => ({
    maintenance: { getAll: vi.fn(), create: vi.fn(), update: vi.fn(), review: vi.fn(), delete: vi.fn() },
    facilities: { getAll: vi.fn() },
    systems: { getAll: vi.fn() },
    parts: { getAll: vi.fn() },
    maintenanceTypes: { getAll: vi.fn() },
}));

vi.mock('../services/api', () => ({
    maintenanceAPI: api.maintenance,
    facilitiesAPI: api.facilities,
    systemsAPI: api.systems,
    partsAPI: api.parts,
    maintenanceTypesAPI: api.maintenanceTypes,
}));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Facility', facilities: 'Facilities', system: 'System', part: 'Part' }),
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string, fallback?: string) => fallback ?? key }),
}));
vi.mock('../components/SearchInput', () => ({
    default: ({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) => (
        <input aria-label={placeholder} value={value} onChange={(event) => onChange(event.target.value)} />
    ),
}));
vi.mock('../components/HintButton', () => ({ default: () => null }));
vi.mock('../components/StatusBadge', () => ({ default: ({ status }: { status: string }) => <span>{status}</span> }));
vi.mock('../components/PhotoUploader', () => ({ default: () => null }));
vi.mock('../components/ConfirmDialog', () => ({ default: () => null }));
vi.mock('../components/Modal', () => ({
    default: ({ isOpen, onClose, title, children }: { isOpen: boolean; onClose: () => void; title: string; children: React.ReactNode }) => isOpen ? (
        <section role="dialog" aria-label={title}>
            <button type="button" onClick={onClose}>Close test modal</button>
            {children}
        </section>
    ) : null,
}));

const makeUser = (role: UserRole, permissions: string[] = [], canApprove = false): User => ({
    id: `user-${role}`,
    email: `${role.toLowerCase()}@neryth.test`,
    name: role,
    role,
    rank: { id: `rank-${role}`, name: role, level: 1, canApprove, permissions },
    companyId: 'company-1',
    companyName: 'Neryth',
});

function LocationProbe() {
    const location = useLocation();
    return <output data-testid="location">{location.pathname}{location.search}</output>;
}

function renderPage(user: User, path = '/maintenance') {
    useAuthStore.setState({ user, isAuthenticated: true });
    const client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    return render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <Routes>
                    <Route path="/maintenance" element={<><Maintenance /><LocationProbe /></>} />
                </Routes>
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

describe('Maintenance create deep-link, RBAC, and mobile controls', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        api.maintenance.getAll.mockResolvedValue({ data: [], pagination: { page: 1, pages: 1, total: 0 } });
        api.facilities.getAll.mockResolvedValue({ data: [{ id: 'facility-1', name: 'North Plant' }] });
        api.maintenanceTypes.getAll.mockResolvedValue({ data: [] });
        api.systems.getAll.mockResolvedValue({ data: [] });
        api.parts.getAll.mockResolvedValue({ data: [] });
        useAuthStore.setState({ user: null, isAuthenticated: false, token: null, refreshToken: null });
    });

    it('opens an authorized create deep-link and preserves unrelated query state on close', async () => {
        renderPage(makeUser('TECHNICIAN', ['MAINTENANCE_CREATE']), '/maintenance?create=true&source=today');

        expect(await screen.findByRole('dialog', { name: 'maintenance.newMaintenanceRecord' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Close test modal' }));

        await waitFor(() => {
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            expect(screen.getByTestId('location')).toHaveTextContent('/maintenance?source=today');
        });
    });

    it.each([
        ['REQUESTER', ['MAINTENANCE_CREATE']],
        ['VIEWER', ['MAINTENANCE_CREATE']],
        ['TECHNICIAN', []],
    ] as const)('denies create UI and deep-link to %s without effective write permission', async (role, permissions) => {
        renderPage(makeUser(role, [...permissions]), '/maintenance?create=true');

        await screen.findByText('maintenance.noRecords');
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'maintenance.create' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'maintenance.addFirstRecord' })).not.toBeInTheDocument();
    });

    it('exposes named, full-width mobile filters and a 44px create target', async () => {
        renderPage(makeUser('ADMIN'));

        const createButton = await screen.findByRole('button', { name: 'maintenance.create' });
        expect(createButton).toHaveClass('min-h-11');
        expect(screen.getByRole('combobox', { name: 'maintenance.allStatuses' })).toHaveClass('min-h-11', 'w-full');
        expect(screen.getByRole('combobox', { name: 'common.all Facilities' })).toHaveClass('min-h-11', 'w-full');
    });

    it.each([
        ['MANAGER', true],
        ['TECHNICIAN', true],
        ['VIEWER', false],
        ['REQUESTER', false],
    ] as const)('applies the approval role floor to %s review controls', async (role, shouldApprove) => {
        api.maintenance.getAll.mockResolvedValue({
            data: [{
                id: 'maintenance-pending',
                status: 'PENDING',
                performedDate: '2026-07-14T00:00:00.000Z',
                workDescription: 'Pending maintenance',
                performedBy: { id: 'technician-1', name: 'Technician' },
                part: {
                    id: 'part-1',
                    name: 'Spark Plug',
                    system: {
                        id: 'system-1',
                        name: 'Engine',
                        facility: { id: 'facility-1', name: 'North Plant' },
                    },
                },
            }],
            pagination: { page: 1, pages: 1, total: 1 },
        });
        renderPage(makeUser(role, [], true));

        fireEvent.click(await screen.findByTitle('common.details'));

        if (shouldApprove) {
            expect(await screen.findByRole('button', { name: 'maintenance.approve' })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'maintenance.reject' })).toBeInTheDocument();
        } else {
            expect(screen.queryByRole('button', { name: 'maintenance.approve' })).not.toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'maintenance.reject' })).not.toBeInTheDocument();
        }
    });
});
