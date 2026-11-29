import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import Maintenance from './Maintenance';
import WorkOrderCreateModal from '../components/WorkOrderCreateModal';
import { useAuthStore, type User, type UserRole } from '../store/authStore';

const api = vi.hoisted(() => ({
    maintenance: { getAll: vi.fn(), getById: vi.fn(), create: vi.fn(), update: vi.fn(), review: vi.fn(), delete: vi.fn() },
    facilities: { getAll: vi.fn() },
    systems: { getAll: vi.fn() },
    parts: { getAll: vi.fn() },
    maintenanceTypes: { getAll: vi.fn() },
    workOrders: {
        getAssignablePersonnel: vi.fn(),
        getTechnicianSuggestions: vi.fn(),
        checkRepeatIssue: vi.fn(),
        create: vi.fn(),
    },
    clientGet: vi.fn(),
}));

vi.mock('../services/api', () => ({
    maintenanceAPI: api.maintenance,
    facilitiesAPI: api.facilities,
    systemsAPI: api.systems,
    partsAPI: api.parts,
    maintenanceTypesAPI: api.maintenanceTypes,
    workOrdersAPI: api.workOrders,
}));
vi.mock('../services/client', () => ({
    default: { get: api.clientGet },
}));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({
        maintenance: 'Sector Maintenance',
        facility: 'Facility',
        facilities: 'Facilities',
        system: 'System',
        part: 'Part',
    }),
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string, fallback?: unknown) => (typeof fallback === 'string' ? fallback : key) }),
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

function renderPage(user: User, path = '/maintenance', providedClient?: QueryClient) {
    useAuthStore.setState({ user, isAuthenticated: true });
    const client = providedClient || new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const rendered = render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[path]}>
                <Routes>
                    <Route path="/maintenance" element={<><Maintenance /><LocationProbe /></>} />
                </Routes>
            </MemoryRouter>
        </QueryClientProvider>,
    );
    return { ...rendered, client };
}

function renderWorkOrder(client: QueryClient) {
    return render(
        <QueryClientProvider client={client}>
            <WorkOrderCreateModal
                isOpen
                onClose={vi.fn()}
                facilities={[{ id: 'facility-1', name: 'North Plant' }]}
                canAssign={false}
                currentFacilityId="facility-1"
            />
        </QueryClientProvider>,
    );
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
        api.clientGet.mockResolvedValue({ data: { data: [] } });
        api.workOrders.getTechnicianSuggestions.mockResolvedValue({ data: [] });
        api.workOrders.getAssignablePersonnel.mockResolvedValue({ data: [] });
        useAuthStore.setState({ user: null, isAuthenticated: false, token: null, refreshToken: null });
    });

    it('opens the record detail for a ?record=<id> deep link and removes the parameter', async () => {
        api.maintenance.getById.mockResolvedValue({ data: {
            id: 'rec-1', status: 'PENDING', workDescription: 'Replace seal', createdAt: '2026-11-19T10:00:00.000Z',
            part: { name: 'Pump', system: { name: 'Cooling', facility: { name: 'North Plant' } } },
        } });
        renderPage(makeUser('MANAGER'), '/maintenance?record=rec-1');

        expect(await screen.findByRole('dialog', { name: 'maintenance.detail' })).toBeInTheDocument();
        expect(api.maintenance.getById).toHaveBeenCalledWith('rec-1');
        await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/maintenance$/));
    });

    it('uses the sector terminology identity for the page heading', async () => {
        renderPage(makeUser('VIEWER'));

        expect(await screen.findByRole('heading', { level: 1, name: 'Sector Maintenance' }))
            .toBeInTheDocument();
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
        renderPage(makeUser(role, [...permissions]), '/maintenance?view=records&create=true');

        await screen.findByText('maintenance.noRecords');
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'maintenance.create' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'maintenance.addFirstRecord' })).not.toBeInTheDocument();
    });

    it('exposes named, full-width mobile filters and a 44px create target', async () => {
        renderPage(makeUser('ADMIN'), '/maintenance?view=records');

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
        renderPage(makeUser(role, [], true), '/maintenance?view=records');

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

    it('writes canonical arrays to the shared systems and parts cache keys', async () => {
        api.systems.getAll.mockResolvedValue({ data: [{ id: 'system-1', name: 'Engine' }] });
        api.parts.getAll.mockResolvedValue({ data: [{ id: 'part-1', name: 'Spark Plug' }] });
        const view = renderPage(makeUser('TECHNICIAN', ['MAINTENANCE_CREATE']));
        const { facility, system } = await openCreateCascade();

        fireEvent.change(facility, { target: { value: 'facility-1' } });
        await screen.findByRole('option', { name: 'Engine' });
        fireEvent.change(system, { target: { value: 'system-1' } });
        await screen.findByRole('option', { name: 'Spark Plug' });

        expect(view.client.getQueryData(['systems', 'facility-1'])).toEqual([{ id: 'system-1', name: 'Engine' }]);
        expect(view.client.getQueryData(['parts', 'system-1', 'facility-1'])).toEqual([{ id: 'part-1', name: 'Spark Plug' }]);
    });

    it('keeps shared cascade cache compatible in both consumer navigation directions', async () => {
        const maintenanceFirstClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        api.systems.getAll.mockResolvedValueOnce({ data: [{ id: 'shared-system', name: 'Maintenance Engine' }] });
        api.parts.getAll.mockResolvedValueOnce({ data: [{ id: 'maintenance-part', name: 'Maintenance Filter' }] });
        const maintenanceView = renderPage(makeUser('TECHNICIAN', ['MAINTENANCE_CREATE']), '/maintenance', maintenanceFirstClient);
        const maintenanceCascade = await openCreateCascade();
        fireEvent.change(maintenanceCascade.facility, { target: { value: 'facility-1' } });
        await screen.findByRole('option', { name: 'Maintenance Engine' });
        fireEvent.change(maintenanceCascade.system, { target: { value: 'shared-system' } });
        await screen.findByRole('option', { name: 'Maintenance Filter' });
        expect(maintenanceFirstClient.getQueryData(['systems', 'facility-1'])).toEqual([{ id: 'shared-system', name: 'Maintenance Engine' }]);
        expect(maintenanceFirstClient.getQueryData(['parts', 'shared-system', 'facility-1'])).toEqual([{ id: 'maintenance-part', name: 'Maintenance Filter' }]);
        maintenanceView.unmount();

        api.clientGet.mockImplementation((url: string) => Promise.resolve({ data: { data: url === '/systems'
            ? [{ id: 'shared-system', name: 'Work Order Engine' }]
            : [{ id: 'work-order-part', name: 'Work Order Filter' }] } }));
        const workOrderAfterMaintenance = renderWorkOrder(maintenanceFirstClient);
        await screen.findByRole('option', { name: 'Work Order Engine' });
        fireEvent.change(screen.getByRole('combobox', { name: 'System' }), { target: { value: 'shared-system' } });
        await screen.findByRole('option', { name: 'Work Order Filter' });
        expect(maintenanceFirstClient.getQueryData(['systems', 'facility-1'])).toEqual([{ id: 'shared-system', name: 'Work Order Engine' }]);
        expect(maintenanceFirstClient.getQueryData(['parts', 'shared-system', 'facility-1'])).toEqual([{ id: 'work-order-part', name: 'Work Order Filter' }]);
        workOrderAfterMaintenance.unmount();

        const workOrderFirstClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        api.clientGet.mockImplementation((url: string) => Promise.resolve({ data: { data: url === '/systems'
            ? [{ id: 'shared-system', name: 'Origin Engine' }]
            : [{ id: 'origin-part', name: 'Origin Filter' }] } }));
        const workOrderView = renderWorkOrder(workOrderFirstClient);
        await screen.findByRole('option', { name: 'Origin Engine' });
        fireEvent.change(screen.getByRole('combobox', { name: 'System' }), { target: { value: 'shared-system' } });
        await screen.findByRole('option', { name: 'Origin Filter' });
        expect(workOrderFirstClient.getQueryData(['systems', 'facility-1'])).toEqual([{ id: 'shared-system', name: 'Origin Engine' }]);
        expect(workOrderFirstClient.getQueryData(['parts', 'shared-system', 'facility-1'])).toEqual([{ id: 'origin-part', name: 'Origin Filter' }]);
        workOrderView.unmount();

        api.systems.getAll.mockResolvedValueOnce({ data: [{ id: 'shared-system', name: 'Updated Engine' }] });
        api.parts.getAll.mockResolvedValueOnce({ data: [{ id: 'updated-part', name: 'Updated Filter' }] });
        renderPage(makeUser('TECHNICIAN', ['MAINTENANCE_CREATE']), '/maintenance', workOrderFirstClient);
        const updatedMaintenanceCascade = await openCreateCascade();
        fireEvent.change(updatedMaintenanceCascade.facility, { target: { value: 'facility-1' } });
        await screen.findByRole('option', { name: 'Updated Engine' });
        fireEvent.change(updatedMaintenanceCascade.system, { target: { value: 'shared-system' } });
        await screen.findByRole('option', { name: 'Updated Filter' });
        expect(workOrderFirstClient.getQueryData(['systems', 'facility-1'])).toEqual([{ id: 'shared-system', name: 'Updated Engine' }]);
        expect(workOrderFirstClient.getQueryData(['parts', 'shared-system', 'facility-1'])).toEqual([{ id: 'updated-part', name: 'Updated Filter' }]);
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
        const partCallsBeforeRetry = api.parts.getAll.mock.calls.length;
        fireEvent.click(screen.getByRole('button', { name: 'components.retry' }));
        await waitFor(() => expect(api.parts.getAll).toHaveBeenCalledTimes(partCallsBeforeRetry + 1));
        expect(api.parts.getAll).toHaveBeenLastCalledWith({ systemId: 'system-2' });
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
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
        const retry = screen.getByRole('button', { name: 'components.retry' });
        const callsBeforeRetry = api.systems.getAll.mock.calls.length;
        fireEvent.click(retry);
        await waitFor(() => expect(api.systems.getAll).toHaveBeenCalledTimes(callsBeforeRetry + 1));
        expect(api.systems.getAll).toHaveBeenLastCalledWith('facility-1');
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
        await waitFor(() => expect(view.client.getQueryData(['systems', 'facility-1'])).toEqual([{ id: 'system-old', name: 'Stale Engine' }]));
        expect(screen.queryByRole('option', { name: 'Stale Engine' })).not.toBeInTheDocument();

        fireEvent.change(system, { target: { value: 'system-old' } });
        fireEvent.change(system, { target: { value: 'system-2' } });
        expect(await screen.findByRole('option', { name: 'South Filter' })).toBeInTheDocument();
        oldParts.resolve({ data: [{ id: 'part-old', name: 'Stale Filter' }] });
        await waitFor(() => expect(view.client.getQueryData(['parts', 'system-old', 'facility-2'])).toEqual([{ id: 'part-old', name: 'Stale Filter' }]));
        expect(screen.queryByRole('option', { name: 'Stale Filter' })).not.toBeInTheDocument();
    });

    it('hides preseeded options during authoritative reopen and fails closed on deferred 403', async () => {
        const firstRequest = deferred<never>();
        const secondRequest = deferred<never>();
        api.systems.getAll.mockReturnValueOnce(firstRequest.promise).mockReturnValueOnce(secondRequest.promise);
        const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
        client.setQueryData(['systems', 'facility-1'], [{ id: 'stale-system', name: 'Revoked Engine' }]);
        const view = renderPage(makeUser('TECHNICIAN', ['MAINTENANCE_CREATE']), '/maintenance', client);
        const { facility, system } = await openCreateCascade();
        fireEvent.change(facility, { target: { value: 'facility-1' } });
        expect(system).toBeDisabled();
        expect(screen.queryByRole('option', { name: 'Revoked Engine' })).not.toBeInTheDocument();
        await waitFor(() => expect(api.systems.getAll).toHaveBeenCalledTimes(1));
        firstRequest.reject(apiError(403));
        expect(await screen.findByText('components.accessChanged')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Close test modal' }));
        fireEvent.click(screen.getByRole('button', { name: 'maintenance.create' }));
        fireEvent.change(screen.getByRole('combobox', { name: /^Facility \*$/ }), { target: { value: 'facility-1' } });
        await waitFor(() => expect(api.systems.getAll).toHaveBeenCalledTimes(2));
        expect(screen.getByRole('combobox', { name: /^System \*$/ })).toBeDisabled();
        expect(screen.queryByRole('option', { name: 'Revoked Engine' })).not.toBeInTheDocument();
        secondRequest.reject(apiError(403));
        await screen.findByText('components.accessChanged');
        expect(view.client.getQueryData(['systems', 'facility-1'])).toEqual([{ id: 'stale-system', name: 'Revoked Engine' }]);
    });

    it('hides preseeded component options until authoritative access is confirmed', async () => {
        const partsRequest = deferred<never>();
        api.systems.getAll.mockResolvedValue({ data: [{ id: 'system-1', name: 'Engine' }] });
        api.parts.getAll.mockReturnValue(partsRequest.promise);
        const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
        client.setQueryData(['parts', 'system-1', 'facility-1'], [{ id: 'revoked-part', name: 'Revoked Filter' }]);
        renderPage(makeUser('TECHNICIAN', ['MAINTENANCE_CREATE']), '/maintenance', client);
        const { facility, system, part } = await openCreateCascade();

        fireEvent.change(facility, { target: { value: 'facility-1' } });
        await screen.findByRole('option', { name: 'Engine' });
        fireEvent.change(system, { target: { value: 'system-1' } });
        expect(part).toBeDisabled();
        expect(screen.queryByRole('option', { name: 'Revoked Filter' })).not.toBeInTheDocument();
        await waitFor(() => expect(api.parts.getAll).toHaveBeenCalledWith({ systemId: 'system-1' }));
        partsRequest.reject(apiError(403));
        expect(await screen.findByText('components.accessChanged')).toBeInTheDocument();
        expect(system).toHaveValue('');
        expect(part).toHaveValue('');
    });

    it('clears selected descendants synchronously on facility and system changes', async () => {
        const nextSystems = deferred<{ data: never[] }>();
        api.systems.getAll.mockImplementation((facilityId: string) => facilityId === 'facility-2'
            ? nextSystems.promise
            : Promise.resolve({ data: [{ id: 'system-1', name: 'Engine' }, { id: 'system-2', name: 'Auxiliary' }] }));
        api.parts.getAll.mockResolvedValue({ data: [{ id: 'part-1', name: 'Spark Plug' }] });
        renderPage(makeUser('TECHNICIAN', ['MAINTENANCE_CREATE']));
        const { facility, system, part } = await openCreateCascade();
        fireEvent.change(facility, { target: { value: 'facility-1' } });
        await screen.findByRole('option', { name: 'Engine' });
        fireEvent.change(system, { target: { value: 'system-1' } });
        await screen.findByRole('option', { name: 'Spark Plug' });
        fireEvent.change(part, { target: { value: 'part-1' } });

        fireEvent.change(system, { target: { value: 'system-2' } });
        expect(part).toHaveValue('');
        await screen.findByRole('option', { name: 'Spark Plug' });
        fireEvent.change(part, { target: { value: 'part-1' } });
        fireEvent.change(facility, { target: { value: 'facility-2' } });
        expect(system).toHaveValue('');
        expect(part).toHaveValue('');
    });

    it('blocks preselected cascade submission during a deferred refetch and after a 500 error', async () => {
        api.systems.getAll.mockResolvedValue({ data: [{ id: 'system-1', name: 'Engine' }] });
        api.parts.getAll.mockResolvedValue({ data: [{ id: 'part-1', name: 'Spark Plug' }] });
        api.maintenance.create.mockResolvedValue({});
        const view = renderPage(makeUser('TECHNICIAN', ['MAINTENANCE_CREATE']));
        const { facility, system, part } = await openCreateCascade();

        fireEvent.change(facility, { target: { value: 'facility-1' } });
        await screen.findByRole('option', { name: 'Engine' });
        fireEvent.change(system, { target: { value: 'system-1' } });
        await screen.findByRole('option', { name: 'Spark Plug' });
        fireEvent.change(part, { target: { value: 'part-1' } });
        fireEvent.change(view.container.querySelector('input[name="performedDate"]')!, { target: { value: '2026-07-14' } });
        fireEvent.change(view.container.querySelector('textarea[name="workDescription"]')!, { target: { value: 'Replace spark plug' } });

        const refetch = deferred<{ data: never[] }>();
        api.systems.getAll.mockReturnValue(refetch.promise);
        const refetchPromise = view.client.refetchQueries({ queryKey: ['systems', 'facility-1'], exact: true });
        await screen.findByText('components.systemsLoading');

        const save = screen.getByRole('button', { name: 'Save' });
        expect(save).toBeDisabled();
        fireEvent.submit(save.closest('form')!);
        expect(api.maintenance.create).not.toHaveBeenCalled();

        refetch.reject(new Error('systems unavailable'));
        await refetchPromise;
        await screen.findByText('components.systemsLoadError');
        expect(save).toBeDisabled();
        fireEvent.submit(save.closest('form')!);
        expect(api.maintenance.create).not.toHaveBeenCalled();
    });

    it('clears a selected system omitted by an authoritative 200 and never submits its stale IDs', async () => {
        api.systems.getAll.mockResolvedValue({ data: [{ id: 'system-1', name: 'Engine' }] });
        api.parts.getAll.mockResolvedValue({ data: [{ id: 'part-1', name: 'Spark Plug' }] });
        api.maintenance.create.mockResolvedValue({});
        const view = renderPage(makeUser('TECHNICIAN', ['MAINTENANCE_CREATE']));
        const { facility, system, part } = await openCreateCascade();

        fireEvent.change(facility, { target: { value: 'facility-1' } });
        await screen.findByRole('option', { name: 'Engine' });
        fireEvent.change(system, { target: { value: 'system-1' } });
        await screen.findByRole('option', { name: 'Spark Plug' });
        fireEvent.change(part, { target: { value: 'part-1' } });
        fireEvent.change(view.container.querySelector('input[name="performedDate"]')!, { target: { value: '2026-07-14' } });
        fireEvent.change(view.container.querySelector('textarea[name="workDescription"]')!, { target: { value: 'Reconcile system' } });

        api.systems.getAll.mockResolvedValue({ data: [{ id: 'system-2', name: 'Auxiliary' }] });
        await view.client.refetchQueries({ queryKey: ['systems', 'facility-1'], exact: true });

        await waitFor(() => expect(system).toHaveValue(''));
        expect(part).toHaveValue('');
        fireEvent.submit(screen.getByRole('button', { name: 'Save' }).closest('form')!);
        expect(api.maintenance.create).not.toHaveBeenCalled();
    });

    it('clears a selected component omitted by an authoritative 200 and never submits its stale ID', async () => {
        api.systems.getAll.mockResolvedValue({ data: [{ id: 'system-1', name: 'Engine' }] });
        api.parts.getAll.mockResolvedValue({ data: [{ id: 'part-1', name: 'Spark Plug' }] });
        api.maintenance.create.mockResolvedValue({});
        const view = renderPage(makeUser('TECHNICIAN', ['MAINTENANCE_CREATE']));
        const { facility, system, part } = await openCreateCascade();

        fireEvent.change(facility, { target: { value: 'facility-1' } });
        await screen.findByRole('option', { name: 'Engine' });
        fireEvent.change(system, { target: { value: 'system-1' } });
        await screen.findByRole('option', { name: 'Spark Plug' });
        fireEvent.change(part, { target: { value: 'part-1' } });
        fireEvent.change(view.container.querySelector('input[name="performedDate"]')!, { target: { value: '2026-07-14' } });
        fireEvent.change(view.container.querySelector('textarea[name="workDescription"]')!, { target: { value: 'Reconcile component' } });

        api.parts.getAll.mockResolvedValue({ data: [{ id: 'part-2', name: 'Oil Filter' }] });
        await view.client.refetchQueries({ queryKey: ['parts', 'system-1', 'facility-1'], exact: true });

        await waitFor(() => expect(part).toHaveValue(''));
        fireEvent.submit(screen.getByRole('button', { name: 'Save' }).closest('form')!);
        expect(api.maintenance.create).not.toHaveBeenCalled();
    });

    it('gates cached components until parent and child scopes are authoritative again', async () => {
        const systemsRefetch = deferred<{ data: Array<{ id: string; name: string }> }>();
        const partsRefetch = deferred<{ data: Array<{ id: string; name: string }> }>();
        let systemsMode: 'initial' | 'deferred' | 'recovered' = 'initial';
        let partsMode: 'initial' | 'deferred' = 'initial';
        api.systems.getAll.mockImplementation(() => {
            if (systemsMode === 'deferred') return systemsRefetch.promise;
            return Promise.resolve({ data: [{ id: 'system-1', name: 'Engine' }] });
        });
        api.parts.getAll.mockImplementation(() => {
            if (partsMode === 'deferred') return partsRefetch.promise;
            return Promise.resolve({ data: [{ id: 'part-1', name: 'Spark Plug' }] });
        });
        const view = renderPage(makeUser('TECHNICIAN', ['MAINTENANCE_CREATE']));
        const { facility, system, part } = await openCreateCascade();

        fireEvent.change(facility, { target: { value: 'facility-1' } });
        await screen.findByRole('option', { name: 'Engine' });
        fireEvent.change(system, { target: { value: 'system-1' } });
        await screen.findByRole('option', { name: 'Spark Plug' });
        fireEvent.change(part, { target: { value: 'part-1' } });

        systemsMode = 'deferred';
        partsMode = 'deferred';
        const parentRefetch = view.client.refetchQueries({ queryKey: ['systems', 'facility-1'], exact: true });
        await screen.findByText('components.systemsLoading');
        expect(part).toBeDisabled();
        expect(screen.queryByRole('option', { name: 'Spark Plug' })).not.toBeInTheDocument();
        expect(screen.queryByText('components.partsLoading')).not.toBeInTheDocument();
        expect(screen.queryByText('components.partsEmpty')).not.toBeInTheDocument();
        expect(screen.queryByText('components.partsLoadError')).not.toBeInTheDocument();

        systemsRefetch.reject(new Error('systems unavailable'));
        await parentRefetch;
        await screen.findByText('components.systemsLoadError');
        expect(part).toBeDisabled();
        expect(screen.queryByRole('option', { name: 'Spark Plug' })).not.toBeInTheDocument();
        expect(screen.queryByText('components.partsLoading')).not.toBeInTheDocument();
        expect(screen.queryByText('components.partsEmpty')).not.toBeInTheDocument();
        expect(screen.queryByText('components.partsLoadError')).not.toBeInTheDocument();

        systemsMode = 'recovered';
        fireEvent.click(screen.getByRole('button', { name: 'components.retry' }));
        await waitFor(() => expect(api.parts.getAll).toHaveBeenCalledTimes(2));
        expect(await screen.findByText('components.partsLoading')).toBeInTheDocument();
        expect(part).toBeDisabled();
        expect(screen.queryByRole('option', { name: 'Spark Plug' })).not.toBeInTheDocument();

        partsRefetch.resolve({ data: [{ id: 'part-1', name: 'Spark Plug' }] });
        expect(await screen.findByRole('option', { name: 'Spark Plug' })).toBeInTheDocument();
        expect(part).not.toBeDisabled();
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

describe('Maintenance tabs (plan, records, history)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        api.maintenance.getAll.mockResolvedValue({ data: [], pagination: { page: 1, pages: 1, total: 0 } });
        api.facilities.getAll.mockResolvedValue({ data: [] });
        api.maintenanceTypes.getAll.mockResolvedValue({ data: [] });
        api.systems.getAll.mockResolvedValue({ data: [] });
    });

    it('opens on the plan, keeps the record log one tab away and loads records only there', async () => {
        renderPage(makeUser('MANAGER'));
        expect(await screen.findByRole('tab', { name: 'maintenancePlan.tab.plan' })).toHaveAttribute('aria-selected', 'true');
        expect(screen.getByText('maintenancePlan.subtitle')).toBeInTheDocument();
        expect(api.maintenance.getAll).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('tab', { name: 'maintenancePlan.tab.records' }));
        expect(screen.getByTestId('location')).toHaveTextContent('/maintenance?view=records');
        expect(await screen.findByText('maintenance.noRecords')).toBeInTheDocument();
        expect(api.maintenance.getAll).toHaveBeenCalled();

        fireEvent.click(screen.getByRole('tab', { name: 'equipmentHistory.tab' }));
        expect(screen.getByTestId('location')).toHaveTextContent('/maintenance?view=history');
        expect(screen.getByText('equipmentHistory.subtitle')).toBeInTheDocument();
        expect(screen.getByText('equipmentHistory.chooseTitle')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('tab', { name: 'maintenancePlan.tab.plan' }));
        expect(screen.getByTestId('location').textContent).toBe('/maintenance');
    });
});