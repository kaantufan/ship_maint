import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import MaintenancePlanView, { remainingLabels, statusLabel } from './MaintenancePlanView';
import type { MaintenancePlanResponse, MaintenancePlanRow } from '../../services/api/maintenance';
import { useAuthStore, type User, type UserRole } from '../../store/authStore';
import { useFacilityStore, type FacilityInfo } from '../../store/facilityStore';

const mocks = vi.hoisted(() => ({
    getPlan: vi.fn(),
    getSystems: vi.fn(),
    saveCsv: vi.fn(),
    openPrintDocument: vi.fn(),
    toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

vi.mock('../../services/api', () => ({
    maintenanceAPI: { getPlan: mocks.getPlan },
    systemsAPI: { getAll: mocks.getSystems },
}));
vi.mock('../../lib/maintenanceExport', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../lib/maintenanceExport')>()),
    saveCsv: mocks.saveCsv,
    openPrintDocument: mocks.openPrintDocument,
}));
vi.mock('react-hot-toast', () => ({ default: mocks.toast }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string, options?: { value?: unknown; facility?: string }) => (options?.value !== undefined ? `${key}:${options.value}` : options?.facility ? `${key}:${options.facility}` : key) }),
}));
vi.mock('../../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Vessel', facilities: 'Vessels', system: 'System', systems: 'Systems', part: 'Equipment' }),
}));
vi.mock('../WorkOrderCreateModal', () => ({
    default: ({ defaults, currentFacilityId, onClose, onCreated }: { defaults: unknown; currentFacilityId: string; onClose: () => void; onCreated: (id: string) => void }) => (
        <div data-testid="wo-modal" data-defaults={JSON.stringify(defaults)} data-facility={currentFacilityId}>
            <button type="button" onClick={() => onCreated('wo-new')}>created</button>
            <button type="button" onClick={onClose}>close</button>
        </div>
    ),
}));

function row(id: string, extra: Partial<MaintenancePlanRow> = {}): MaintenancePlanRow {
    return {
        id,
        name: `Item ${id}`,
        partNumber: null,
        facility: { id: 'facility-1', name: 'MV One' },
        system: { id: 'system-1', name: 'Propulsion' },
        hoursTracked: false,
        intervalDays: 90,
        intervalHours: null,
        lastMaintenanceDate: '2026-08-01T00:00:00.000Z',
        lastMaintenanceHours: null,
        nextMaintenanceDate: '2026-10-30T00:00:00.000Z',
        nextMaintenanceHours: null,
        currentRunningHours: null,
        status: 'PLANNED',
        daysRemaining: 30,
        daysOverdue: null,
        hoursRemaining: null,
        openWorkOrder: null,
        ...extra,
    };
}

function response(rows: MaintenancePlanRow[], extra: Partial<MaintenancePlanResponse> = {}): MaintenancePlanResponse {
    return {
        data: rows,
        pagination: { page: 1, limit: 25, total: rows.length, pages: 1 },
        counts: { OVERDUE: 1, DUE_SOON: 0, PLANNED: rows.length - 1 },
        scope: { equipment: 10, scheduled: 8 },
        ...extra,
    };
}

const makeUser = (role: UserRole, permissions: string[] = []): User => ({
    id: `user-${role}`, email: 'u@neryth.test', name: role, role,
    rank: { id: 'rank', name: role, level: 1, canApprove: false, permissions },
    companyId: 'company-1', companyName: 'Neryth',
});

function Probe() {
    const location = useLocation();
    return <output data-testid="location">{location.pathname}{location.search}</output>;
}

function renderView(path = '/maintenance', user = makeUser('TECHNICIAN', ['WORK_ORDER_CREATE'])) {
    useAuthStore.setState({ user, isAuthenticated: true });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[path]}>
                <Routes>
                    <Route path="/maintenance" element={<><MaintenancePlanView /><Probe /></>} />
                    <Route path="*" element={<Probe />} />
                </Routes>
            </MemoryRouter>
        </QueryClientProvider>,
    );
    return client;
}

const search = () => new URLSearchParams((screen.getByTestId('location').textContent ?? '').split('?')[1] ?? '');

beforeEach(() => {
    vi.clearAllMocks();
    useFacilityStore.setState({ currentFacilityId: 'facility-1', currentFacility: { id: 'facility-1', name: 'MV One' } as FacilityInfo });
    mocks.getSystems.mockResolvedValue({ data: [{ id: 'system-1', name: 'Propulsion' }, { id: 'system-2', name: 'Power' }] });
    mocks.getPlan.mockResolvedValue(response([
        row('a', { status: 'OVERDUE', daysOverdue: 3, daysRemaining: -2, hoursTracked: true, hoursRemaining: -40, intervalHours: 500, nextMaintenanceHours: 1500, openWorkOrder: { id: 'wo-1', workOrderNumber: 'WO-1', status: 'OPEN', awaitingApproval: false, maintenanceRecordId: null } }),
        row('b'),
    ]));
    mocks.openPrintDocument.mockReturnValue(true);
});

describe('MaintenancePlanView', () => {
    it('reads filters, sort and page from the URL and sends them to the API', async () => {
        renderView('/maintenance?system=system-2&status=OVERDUE&q=pump&hours=1&sort=name&dir=desc&page=2');
        await screen.findByText('Item a');
        expect(mocks.getPlan).toHaveBeenCalledWith({
            facilityId: 'facility-1', systemId: 'system-2', status: 'OVERDUE', q: 'pump', hoursOnly: 'true',
            sort: 'name', dir: 'desc', page: '2', limit: '25',
        });
        expect(screen.getByRole('button', { name: /maintenancePlan.status.OVERDUE/ })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByRole('checkbox', { name: 'maintenancePlan.hoursOnly' })).toBeChecked();
        expect(screen.getByRole('columnheader', { name: /Equipment/ })).toHaveAttribute('aria-sort', 'descending');
    });

    it('writes filter changes to the URL and starts again at page 1', async () => {
        renderView('/maintenance?page=3');
        await screen.findByText('Item a');
        fireEvent.click(screen.getByRole('button', { name: /maintenancePlan.status.OVERDUE/ }));
        expect(search().get('status')).toBe('OVERDUE');
        expect(search().get('page')).toBeNull();

        fireEvent.change(screen.getByRole('combobox', { name: 'System' }), { target: { value: 'system-2' } });
        expect(search().get('system')).toBe('system-2');
        fireEvent.click(screen.getByRole('checkbox', { name: 'maintenancePlan.hoursOnly' }));
        expect(search().get('hours')).toBe('1');
        fireEvent.click(screen.getByRole('checkbox', { name: 'maintenancePlan.hoursOnly' }));
        expect(search().get('hours')).toBeNull();

        fireEvent.change(screen.getByRole('combobox', { name: 'maintenancePlan.scope' }), { target: { value: 'all' } });
        expect(search().get('scope')).toBe('all');
        expect(search().get('system')).toBeNull();
        await waitFor(() => expect(mocks.getPlan).toHaveBeenLastCalledWith(expect.not.objectContaining({ facilityId: expect.anything() })));
        expect(screen.queryByRole('combobox', { name: 'System' })).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'common.all' }));
        expect(search().get('status')).toBeNull();
    });

    it('puts the search text in the URL after a pause', async () => {
        renderView();
        await screen.findByText('Item a');
        vi.useFakeTimers();
        try {
            fireEvent.change(screen.getByRole('textbox', { name: 'maintenancePlan.searchPlaceholder' }), { target: { value: ' seal ' } });
            expect(search().get('q')).toBeNull();
            act(() => { vi.advanceTimersByTime(300); });
            expect(search().get('q')).toBe('seal');
        } finally {
            vi.useRealTimers();
        }
    });

    it('cycles a column sort ascending, descending, off', async () => {
        renderView();
        await screen.findByText('Item a');
        const header = () => screen.getByRole('columnheader', { name: /maintenancePlan.nextDue/ });
        fireEvent.click(header());
        expect(search().get('sort')).toBe('nextDue');
        expect(search().get('dir')).toBe('asc');
        fireEvent.click(header());
        expect(search().get('dir')).toBe('desc');
        fireEvent.keyDown(header(), { key: 'Enter' });
        expect(search().get('sort')).toBeNull();
    });

    it('shows remaining days and hours, the open work order and a history link per row', async () => {
        renderView();
        const first = (await screen.findByText('Item a')).closest('tr')!;
        expect(within(first).getByText('maintenancePlan.overdueDays:3')).toBeInTheDocument();
        expect(within(first).getByText('maintenancePlan.overdueHours:40')).toBeInTheDocument();
        expect(within(first).getByRole('link', { name: /WO-1/ })).toHaveAttribute('href', '/work-orders/wo-1');
        expect(within(first).getByRole('link', { name: 'maintenancePlan.history: Item a' })).toHaveAttribute('href', '/maintenance?view=history&partId=a');
        expect(screen.getByRole('link', { name: /maintenancePlan.historyOfListed/ })).toHaveAttribute('href', '/maintenance?view=history&partIds=a,b');
    });

    it('offers a prefilled work order to users who may create one, and not to others', async () => {
        const client = renderView();
        const invalidate = vi.spyOn(client, 'invalidateQueries');
        const second = (await screen.findByText('Item b')).closest('tr')!;
        fireEvent.click(within(second).getByRole('button', { name: /maintenancePlan.createWorkOrder/ }));
        const modal = screen.getByTestId('wo-modal');
        expect(JSON.parse(modal.dataset.defaults!)).toEqual({ systemId: 'system-1', partId: 'b', title: 'Item b' });
        expect(modal.dataset.facility).toBe('facility-1');
        fireEvent.click(screen.getByRole('button', { name: 'created' }));
        expect(invalidate).toHaveBeenCalledWith({ queryKey: ['maintenance', 'plan'] });
        fireEvent.click(screen.getByRole('button', { name: 'close' }));
        expect(screen.queryByTestId('wo-modal')).not.toBeInTheDocument();
    });

    it('shows work that is done and awaiting approval as such, with links and no create action', async () => {
        mocks.getPlan.mockResolvedValue(response([
            row('done', {
                status: 'OVERDUE', daysOverdue: 2,
                openWorkOrder: { id: 'wo-7', workOrderNumber: 'WO-7', status: 'COMPLETED', awaitingApproval: true, maintenanceRecordId: 'rec-7' },
            }),
        ]));
        renderView();
        const line = (await screen.findByText('Item done')).closest('tr')!;
        expect(within(line).getByText('maintenancePlan.awaitingApproval')).toBeInTheDocument();
        expect(within(line).queryByText('maintenancePlan.status.OVERDUE')).not.toBeInTheDocument();
        expect(within(line).queryByRole('button', { name: /maintenancePlan.createWorkOrder/ })).not.toBeInTheDocument();
        expect(within(line).getByRole('link', { name: /WO-7/ })).toHaveAttribute('href', '/work-orders/wo-7');
        expect(within(line).getByRole('link', { name: 'maintenancePlan.openRecord' })).toHaveAttribute('href', '/maintenance?view=records&record=rec-7');
        expect(within(line).getByText('maintenancePlan.overdueDays:2').parentElement).not.toHaveClass('text-n-crit');
        expect(statusLabel(row('done', { status: 'OVERDUE', openWorkOrder: { id: 'w', workOrderNumber: 'W', status: 'COMPLETED', awaitingApproval: true, maintenanceRecordId: null } }), (key) => key))
            .toBe('maintenancePlan.awaitingApproval (maintenancePlan.status.OVERDUE)');
    });

    it('hides the create action from a viewer', async () => {
        renderView('/maintenance', makeUser('VIEWER', ['WORK_ORDER_CREATE']));
        await screen.findByText('Item b');
        expect(screen.queryByRole('button', { name: /maintenancePlan.createWorkOrder/ })).not.toBeInTheDocument();
    });

    it.each([
        [{ equipment: 0, scheduled: 0 }, 'maintenancePlan.emptyNoEquipmentTitle'],
        [{ equipment: 5, scheduled: 0 }, 'maintenancePlan.emptyNoIntervalsTitle'],
    ])('says what to do when the scope has %o', async (scope, title) => {
        mocks.getPlan.mockResolvedValue(response([], { scope }));
        renderView();
        expect(await screen.findByText(title)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'maintenancePlan.openFacility:vessel' }));
        expect(screen.getByTestId('location').textContent).toBe('/facilities/facility-1');
    });

    it('offers to clear the filters when nothing matches them', async () => {
        mocks.getPlan.mockResolvedValue(response([]));
        renderView('/maintenance?status=OVERDUE&q=x&sort=name');
        fireEvent.click(await screen.findByRole('button', { name: 'maintenancePlan.clearFilters' }));
        expect(screen.getByTestId('location').textContent).toBe('/maintenance');
    });

    it('says the facility is not accessible, without a Retry that cannot succeed', async () => {
        mocks.getPlan.mockRejectedValue({ response: { status: 403 } });
        renderView();
        expect(await screen.findByText('errors.FACILITY_ACCESS_DENIED')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /common.retry/ })).not.toBeInTheDocument();
    });

    it('shows how many items have no schedule, with a link to set one, and hours-only items without a day interval', async () => {
        mocks.getPlan.mockResolvedValue(response([
            row('h', { intervalDays: null, intervalHours: 480, hoursTracked: true, nextMaintenanceDate: null, daysRemaining: null, hoursRemaining: 120, nextMaintenanceHours: 5000 }),
        ], { scope: { equipment: 12, scheduled: 9 } }));
        renderView();
        const line = (await screen.findByText('Item h')).closest('tr')!;
        expect(within(line).getByText('maintenancePlan.hours:480')).toBeInTheDocument();
        expect(within(line).queryByText(/maintenancePlan.days:/)).not.toBeInTheDocument();
        expect(screen.getByText(/maintenancePlan.unscheduled:3/)).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'maintenancePlan.openFacility:vessel' })).toHaveAttribute('href', '/facilities/facility-1');
    });
    it('shows an error with a retry', async () => {
        mocks.getPlan.mockRejectedValueOnce(new Error('down'));
        renderView();
        fireEvent.click(await screen.findByRole('button', { name: /common.retry/ }));
        expect(await screen.findByText('Item a')).toBeInTheDocument();
    });

    it('exports the current filter to CSV in one request, and says when the bound cut it', async () => {
        mocks.getPlan.mockImplementation(async (params: Record<string, string>) => (params.export === 'true'
            ? { ...response([row('p1'), row('p2')]), pagination: { page: 1, limit: 1000, total: 2500, pages: 3 } }
            : response([row('a'), row('b')])));
        renderView('/maintenance?status=PLANNED');
        await screen.findByText('Item a');
        fireEvent.click(screen.getByRole('button', { name: /maintenancePlan.exportCsv/ }));
        await waitFor(() => expect(mocks.saveCsv).toHaveBeenCalled());
        const exportCalls = mocks.getPlan.mock.calls.filter(([params]) => params.export === 'true');
        expect(exportCalls).toHaveLength(1);
        expect(exportCalls[0][0]).toEqual({ facilityId: 'facility-1', status: 'PLANNED', export: 'true' });
        const [fileName, csv] = mocks.saveCsv.mock.calls[0];
        expect(fileName).toMatch(/^maintenance-plan-\d{4}-\d{2}-\d{2}\.csv$/);
        expect(csv.charCodeAt(0)).toBe(0xfeff);
        expect(csv).toContain('"Item p1"');
        expect(csv).toContain('"2026-10-30"');
        expect(mocks.toast).toHaveBeenCalledWith('maintenancePlan.exportTruncated:2');
        // The file itself says rows were left out: first row, before the header.
        expect(csv.slice(1).split('\n')[0]).toBe('"maintenancePlan.exportTruncated:2"');

        fireEvent.click(screen.getByRole('button', { name: /maintenancePlan.print/ }));
        await waitFor(() => expect(mocks.openPrintDocument).toHaveBeenCalled());
        expect(mocks.openPrintDocument.mock.calls[0][0].subtitle).toBe('MV One · maintenancePlan.exportTruncated:2');
    });

    it('prints the current filter and reports a blocked popup or a failed export', async () => {
        renderView();
        await screen.findByText('Item a');
        fireEvent.click(screen.getByRole('button', { name: /maintenancePlan.print/ }));
        await waitFor(() => expect(mocks.openPrintDocument).toHaveBeenCalled());
        const printed = mocks.openPrintDocument.mock.calls[0][0];
        expect(printed.subtitle).toBe('MV One');
        expect(printed.sections[0].table.notice).toBeUndefined();
        expect(printed.sections[0].table.rows).toHaveLength(2);

        mocks.openPrintDocument.mockReturnValueOnce(false);
        fireEvent.click(screen.getByRole('button', { name: /maintenancePlan.print/ }));
        await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('maintenancePlan.printBlocked'));

        mocks.getPlan.mockRejectedValueOnce(new Error('down'));
        fireEvent.click(screen.getByRole('button', { name: /maintenancePlan.exportCsv/ }));
        await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('maintenancePlan.exportFailed'));
    });

    it('pages through the server result', async () => {
        mocks.getPlan.mockResolvedValue({ ...response([row('a')]), pagination: { page: 1, limit: 25, total: 60, pages: 3 } });
        renderView();
        await screen.findByText('Item a');
        fireEvent.click(screen.getByRole('button', { name: '2' }));
        expect(search().get('page')).toBe('2');
    });
});

describe('remainingLabels', () => {
    const t = (key: string, options?: Record<string, unknown>) => `${key}${options ? `:${options.value}` : ''}`;
    it('describes days and hours, due now at the threshold', () => {
        expect(remainingLabels(row('x', { daysRemaining: 5 }), t)).toEqual(['maintenancePlan.daysLeft:5']);
        expect(remainingLabels(row('x', { daysRemaining: 0 }), t)).toEqual(['maintenancePlan.dueToday']);
        expect(remainingLabels(row('x', { daysRemaining: null, hoursRemaining: 0 }), t)).toEqual(['maintenancePlan.dueNow']);
        expect(remainingLabels(row('x', { daysRemaining: null, hoursRemaining: 120 }), t)).toEqual(['maintenancePlan.hoursLeft:120']);
        expect(remainingLabels(row('x', { daysRemaining: null }), t)).toEqual([]);
    });
});
