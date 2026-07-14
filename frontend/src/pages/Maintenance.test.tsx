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
    const rendered = render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <Routes>
                    <Route path="/maintenance" element={<><Maintenance /><LocationProbe /></>} />
                </Routes>
            </MemoryRouter>
        </QueryClientProvider>,
    );
    return { ...rendered, client };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
}

function apiError(status: number) {
    return { response: { status } };
}

async function openCreateCascade() {
    fireEvent.click(await screen.findByRole('button', { name: 'maintenance.create' }));
    await screen.findByRole('dialog', { name: 'maintenance.newMaintenanceRecord' });
    return {
        facility: screen.getByRole('combobox', { name: /^Facility \*$/ }),
        system: screen.getByRole('combobox', { name: /^System \*$/ }),
        part: screen.getByRole('combobox', { name: /^Part \*$/ }),
    };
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

describe('Maintenance deterministic component cascade', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        api.maintenance.getAll.mockResolvedValue({ data: [], pagination: { page: 1, pages: 1, total: 0 } });
        api.facilities.getAll.mockResolvedValue({ data: [
            { id: 'facility-1', name: 'North Plant' },
            { id: 'facility-2', name: 'South Plant' },
        ] });
        api.maintenanceTypes.getAll.mockResolvedValue({ data: [] });
        api.systems.getAll.mockResolvedValue({ data: [] });
        api.parts.getAll.mockResolvedValue({ data: [] });
        useAuthStore.setState({ user: null, isAuthenticated: false, token: null, refreshToken: null });
    });

    it('shows explicit facility prerequisites and makes no cascade request', async () => {
        renderPage(makeUser('TECHNICIAN', ['MAINTENANCE_CREATE']));
        const { system, part } = await openCreateCascade();

        expect(system).toBeDisabled();
        expect(system).toHaveTextContent('components.selectFacilityFirst');
        expect(part).toBeDisabled();
        expect(part).toHaveTextContent('components.selectFacilityFirst');
        expect(api.systems.getAll).not.toHaveBeenCalled();
        expect(api.parts.getAll).not.toHaveBeenCalled();
    });

    it('renders distinct system loading, empty, and error states with retry', async () => {
        const pending = deferred<{ data: never[] }>();
        api.systems.getAll.mockReturnValueOnce(pending.promise);
        renderPage(makeUser('TECHNICIAN', ['MAINTENANCE_CREATE']));
        const { facility } = await openCreateCascade();

        fireEvent.change(facility, { target: { value: 'facility-1' } });
        expect(await screen.findByText('components.systemsLoading')).toBeInTheDocument();
        pending.resolve({ data: [] });
        expect(await screen.findByText('components.systemsEmpty')).toBeInTheDocument();

        api.systems.getAll.mockRejectedValueOnce(new Error('systems unavailable'));
        fireEvent.change(facility, { target: { value: 'facility-2' } });
        expect(await screen.findByText('components.systemsLoadError')).toBeInTheDocument();
        api.systems.getAll.mockResolvedValueOnce({ data: [{ id: 'system-2', name: 'South Engine' }] });
        fireEvent.click(screen.getByRole('button', { name: 'components.retry' }));
        expect(await screen.findByRole('option', { name: 'South Engine' })).toBeInTheDocument();
    });

    it('renders component prerequisite, loading, empty, and error states with retry', async () => {
        const pending = deferred<{ data: never[] }>();
        api.systems.getAll.mockResolvedValue({ data: [
            { id: 'system-1', name: 'Engine' },
            { id: 'system-2', name: 'Auxiliary' },
        ] });
        api.parts.getAll.mockReturnValueOnce(pending.promise);
        renderPage(makeUser('TECHNICIAN', ['MAINTENANCE_CREATE']));
        const { facility, system, part } = await openCreateCascade();

        fireEvent.change(facility, { target: { value: 'facility-1' } });
        expect(part).toHaveTextContent('components.selectSystemFirst');
        await screen.findByRole('option', { name: 'Engine' });
        fireEvent.change(system, { target: { value: 'system-1' } });
        expect(await screen.findByText('components.partsLoading')).toBeInTheDocument();
        pending.resolve({ data: [] });
        expect(await screen.findByText('components.partsEmpty')).toBeInTheDocument();

        api.parts.getAll.mockRejectedValueOnce(new Error('parts unavailable'));
        fireEvent.change(system, { target: { value: 'system-2' } });
        expect(await screen.findByText('components.partsLoadError')).toBeInTheDocument();
        api.parts.getAll.mockResolvedValueOnce({ data: [{ id: 'part-2', name: 'Filter' }] });
        fireEvent.click(screen.getByRole('button', { name: 'components.retry' }));
        expect(await screen.findByRole('option', { name: 'Filter' })).toBeInTheDocument();
    });

    it('clears the affected selection and reports access changes on exact 403', async () => {
        api.systems.getAll.mockResolvedValue({ data: [{ id: 'system-1', name: 'Engine' }] });
        api.parts.getAll.mockRejectedValue(apiError(403));
        renderPage(makeUser('TECHNICIAN', ['MAINTENANCE_CREATE']));
        const { facility, system, part } = await openCreateCascade();

        fireEvent.change(facility, { target: { value: 'facility-1' } });
        await screen.findByRole('option', { name: 'Engine' });
        fireEvent.change(system, { target: { value: 'system-1' } });

        expect(await screen.findByText('components.accessChanged')).toBeInTheDocument();
        expect(system).toHaveValue('');
        expect(part).toHaveValue('');
        expect(screen.getByRole('button', { name: 'components.retry' })).toBeInTheDocument();
    });

    it('fails closed when system access changes with an exact 403 response', async () => {
        api.systems.getAll.mockRejectedValue(apiError(403));
        renderPage(makeUser('TECHNICIAN', ['MAINTENANCE_CREATE']));
        const { facility, system, part } = await openCreateCascade();

        fireEvent.change(facility, { target: { value: 'facility-1' } });

        expect(await screen.findByText('components.accessChanged')).toBeInTheDocument();
        expect(system).toHaveValue('');
        expect(part).toHaveValue('');
        expect(screen.getByRole('button', { name: 'components.retry' })).toBeInTheDocument();
    });

    it('ignores stale deferred responses after rapid facility and system changes', async () => {
        const oldSystems = deferred<{ data: Array<{ id: string; name: string }> }>();
        const oldParts = deferred<{ data: Array<{ id: string; name: string }> }>();
        api.systems.getAll.mockImplementation((facilityId: string) => facilityId === 'facility-1'
            ? oldSystems.promise
            : Promise.resolve({ data: [
                { id: 'system-old', name: 'Old South Engine' },
                { id: 'system-2', name: 'South Engine' },
            ] }));
        api.parts.getAll.mockImplementation(({ systemId }: { systemId: string }) => systemId === 'system-old'
            ? oldParts.promise
            : Promise.resolve({ data: [{ id: 'part-2', name: 'South Filter' }] }));
        const view = renderPage(makeUser('TECHNICIAN', ['MAINTENANCE_CREATE']));
        const { facility, system } = await openCreateCascade();

        fireEvent.change(facility, { target: { value: 'facility-1' } });
        fireEvent.change(facility, { target: { value: 'facility-2' } });
        expect(await screen.findByRole('option', { name: 'South Engine' })).toBeInTheDocument();
        oldSystems.resolve({ data: [{ id: 'system-old', name: 'Stale Engine' }] });
        await waitFor(() => expect(view.client.getQueryData(['systems', 'facility-1'])).toEqual({ data: [{ id: 'system-old', name: 'Stale Engine' }] }));
        expect(screen.queryByRole('option', { name: 'Stale Engine' })).not.toBeInTheDocument();

        fireEvent.change(system, { target: { value: 'system-old' } });
        fireEvent.change(system, { target: { value: 'system-2' } });
        expect(await screen.findByRole('option', { name: 'South Filter' })).toBeInTheDocument();
        oldParts.resolve({ data: [{ id: 'part-old', name: 'Stale Filter' }] });
        await waitFor(() => expect(view.client.getQueryData(['parts', 'system-old'])).toEqual({ data: [{ id: 'part-old', name: 'Stale Filter' }] }));
        expect(screen.queryByRole('option', { name: 'Stale Filter' })).not.toBeInTheDocument();
    });

    it('clears facility, system, and component across close and reopen', async () => {
        api.systems.getAll.mockResolvedValue({ data: [{ id: 'system-1', name: 'Engine' }] });
        api.parts.getAll.mockResolvedValue({ data: [{ id: 'part-1', name: 'Spark Plug' }] });
        renderPage(makeUser('TECHNICIAN', ['MAINTENANCE_CREATE']));
        const { facility, system, part } = await openCreateCascade();

        fireEvent.change(facility, { target: { value: 'facility-1' } });
        await screen.findByRole('option', { name: 'Engine' });
        fireEvent.change(system, { target: { value: 'system-1' } });
        await screen.findByRole('option', { name: 'Spark Plug' });
        fireEvent.change(part, { target: { value: 'part-1' } });
        fireEvent.click(screen.getByRole('button', { name: 'Close test modal' }));
        fireEvent.click(screen.getByRole('button', { name: 'maintenance.create' }));

        expect(screen.getByRole('combobox', { name: /^Facility \*$/ })).toHaveValue('');
        expect(screen.getByRole('combobox', { name: /^System \*$/ })).toHaveValue('');
        expect(screen.getByRole('combobox', { name: /^Part \*$/ })).toHaveValue('');
    });
});
