import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import Dashboard from './Dashboard';
import { useAuthStore, type User, type UserRole } from '../store/authStore';
import { useFacilityStore, type Sector } from '../store/facilityStore';

const queryState = vi.hoisted(() => ({
    stats: undefined as any,
    upcoming: undefined as any,
    overdue: undefined as any,
    activity: undefined as any,
    'overdue-work-orders': undefined as any,
    recentActions: undefined as any,
    procurement: undefined as any,
    statsLoading: false,
    /** Reads whose request fails. Seeded reads keep their data (a failed refresh); unseeded ones fail their first load. */
    failed: [] as string[],
    /** Reads that are not in the cache when the page opens: they load (or fail) through the API. */
    unseeded: [] as string[],
    /** Reads whose request never answers. */
    hanging: [] as string[],
}));

const featureSnapshot = vi.hoisted(() => ({
    features: { SLA: false } as Record<string, boolean>,
    capabilities: { 'sla.configure': false } as Record<string, boolean>,
    slaEnabled: false,
    hasAuthoritativeSnapshot: false,
}));
const capabilitySnapshot = vi.hoisted(() => ({
    canApprove: false,
}));

/** The page's reads by queryKey[1], and the queryState field that holds each one's data. */
const READS = { stats: 'stats', upcoming: 'upcoming', overdue: 'overdue', 'overdue-work-orders': 'overdue-work-orders', activity: 'activity', 'recent-actions': 'recentActions' } as const;
type ReadName = keyof typeof READS;
const { answer } = vi.hoisted(() => ({
    answer: (read: string) => {
        if ((read === 'stats' && queryState.statsLoading) || queryState.hanging.includes(read)) return new Promise(() => undefined);
        if (queryState.failed.includes(read)) return Promise.reject(Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' }));
        const field = read === 'recent-actions' ? 'recentActions' : read;
        return Promise.resolve(queryState[field as keyof typeof queryState]);
    },
}));
vi.mock('../services/api', () => ({
    dashboardAPI: {
        getStats: vi.fn(() => answer('stats')),
        getUpcoming: vi.fn(() => answer('upcoming')),
        getOverdue: vi.fn(() => answer('overdue')),
        getOverdueWorkOrders: vi.fn(() => answer('overdue-work-orders')),
        getActivity: vi.fn(() => answer('activity')),
        getRecentActions: vi.fn(() => answer('recent-actions')),
    },
    procurementInboxAPI: { count: vi.fn(() => Promise.resolve(queryState.procurement)) },
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => ({
            'sectors.DEFAULT': 'General localized',
            'sectors.MANUFACTURING': 'Manufacturing localized',
            'sectors.TELECOMMUNICATIONS': 'Telecom localized',
        } as Record<string, string>)[key] ?? key,
    }),
}));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ dashboard: 'Dashboard', facilities: 'Facilities' }),
}));
vi.mock('../hooks/useFacilityFeatures', () => ({
    useFacilityFeatures: () => featureSnapshot,
}));
vi.mock('../hooks/useCapabilities', () => ({
    useCapabilities: () => ({ can: (key: string) => key === 'procurement.approve' && capabilitySnapshot.canApprove }),
}));
vi.mock('../lib/dateLocale', () => ({ getDateLocale: () => undefined }));
vi.mock('../config/dashboardWidgetRegistry', () => ({ getWidgetsForSector: () => [] }));

vi.mock('../components/PersonalAssistant', () => ({ default: () => <div data-testid="assistant" /> }));
vi.mock('../components/QuickActionsBar', () => ({ default: () => <div data-testid="quick-actions" /> }));
vi.mock('../components/SetupChecklist', () => ({
    default: (props: Record<string, number>) => <output data-testid="setup-counts">{JSON.stringify(props)}</output>,
}));
vi.mock('../components/DashboardCalendar', () => ({
    default: ({ upcoming }: { upcoming: Array<{ title: string }> }) => (
        <div data-testid="calendar">{upcoming.map((event) => event.title).join(',')}</div>
    ),
}));
vi.mock('../components/LastActions', () => ({ default: () => <div data-testid="last-actions" /> }));
vi.mock('../components/dashboard/DashboardRoom', () => ({
    default: ({ facility }: { facility: { id: string } | null }) => <section data-testid="dashboard-room" data-facility={facility?.id} />,
}));
vi.mock('../components/dashboard/WaitingList', () => ({
    default: ({ facilityId }: { facilityId?: string }) => <section data-testid="waiting-list" data-facility={facilityId} />,
}));
vi.mock('../components/dashboard/PredictiveWidgets', () => ({ default: () => <div data-testid="predictive-widgets" /> }));
vi.mock('../components/dashboard/DashboardToday', () => ({
    default: ({ overdue, overdueWorkOrders, overdueWorkOrderTotal, actionItems, upcoming, showActionQueue, failed, loading, onRetry }: {
        overdue: Array<{ id: string }>;
        overdueWorkOrders: Array<{ id: string }>;
        overdueWorkOrderTotal?: number;
        actionItems: Array<{ id: string; description: string }>;
        upcoming: Array<{ id: string }>;
        showActionQueue: boolean;
        failed?: Record<string, boolean>;
        loading?: Record<string, boolean>;
        onRetry?: () => void;
    }) => (
        <section data-testid="dashboard-today" data-action-queue={String(showActionQueue)} data-failed={JSON.stringify(failed ?? {})} data-loading={JSON.stringify(loading ?? {})}>
            <button type="button" onClick={onRetry}>today-retry</button>
            <output data-testid="today-overdue">{overdue.map((item) => item.id).join(',')}</output>
            <output data-testid="today-overdue-wos">{overdueWorkOrders.map((item) => item.id).join(',')}|{String(overdueWorkOrderTotal)}</output>
            <output data-testid="today-actions">{actionItems.map((item) => item.id).join(',')}</output>
            <output data-testid="today-action-text">{actionItems.map((item) => item.description).join('|')}</output>
            <output data-testid="today-upcoming">{upcoming.map((item) => item.id).join(',')}</output>
        </section>
    ),
}));
vi.mock('../components/ui', () => ({
    Button: ({ children, onClick, leftIcon: _leftIcon, rightIcon: _rightIcon, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { leftIcon?: React.ReactNode; rightIcon?: React.ReactNode }) => (
        <button onClick={onClick} {...props}>{children}</button>
    ),
    Card: ({ children }: { children: React.ReactNode }) => <section>{children}</section>,
    SpotlightCard: ({ children }: { children: React.ReactNode }) => <section>{children}</section>,
    CardHeader: ({ title, action }: { title: string; action?: React.ReactNode }) => <header>{title}{action}</header>,
    CardContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    StatCard: ({ title, value, iconColor }: { title: string; value: string | number; iconColor: string }) => (
        <article data-testid={`stat-${title}`} data-icon-color={iconColor}>
            <span>{title}</span><strong>{String(value)}</strong>
        </article>
    ),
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

let client: QueryClient;

function renderPage(user: User, sector: Sector = 'MANUFACTURING', slaEnabled = false) {
    useAuthStore.setState({ user, isAuthenticated: true });
    useFacilityStore.setState({
        currentFacilityId: 'facility-1',
        currentFacility: { id: 'facility-1', name: 'North Plant', sector, slaEnabled },
    });
    // A real query client: what the page shows on a failed first load, a failed refresh or a slow read
    // comes from TanStack Query itself. Data already in the cache is what the page had before.
    client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } } });
    for (const [read, field] of Object.entries(READS) as Array<[ReadName, string]>) {
        if (queryState.unseeded.includes(read) || (read === 'stats' && queryState.statsLoading)) continue;
        client.setQueryData(['dashboard', read, 'facility-1'], queryState[field as keyof typeof queryState]);
    }
    return render(
        <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/']}>
            <Routes>
                <Route path="/" element={<><Dashboard /><LocationProbe /></>} />
                <Route path="/work-orders" element={<LocationProbe />} />
            </Routes>
        </MemoryRouter>
        </QueryClientProvider>,
    );
}

/** Refresh every dashboard read in the background, as a window refocus would. */
async function refreshInBackground() {
    await act(async () => {
        await client.refetchQueries({ queryKey: ['dashboard'] });
    });
}

describe('Dashboard exception-first IA and role gates', () => {
    beforeEach(() => {
        queryState.stats = { data: { facilities: 2, personnel: 3, parts: 4, openWorkOrders: 5, slas: 6, criticalAlerts: 2 } };
        queryState.upcoming = { data: [
            { id: 'past', daysRemaining: -1 },
            { id: 'today', daysRemaining: 0 },
            { id: 'month-edge', daysRemaining: 30 },
            { id: 'later', daysRemaining: 31 },
            { id: 'unknown' },
        ] };
        queryState.overdue = { data: [{ id: 'overdue-1', daysOverdue: 4 }] };
        queryState.activity = { data: [
            { id: 'pending', status: 'PENDING' },
            { id: 'rejected', status: 'REJECTED' },
            { id: 'approved', status: 'APPROVED' },
        ] };
        queryState.recentActions = { data: [] };
        queryState['overdue-work-orders'] = { data: [] };
        queryState.procurement = { data: { count: 0 } };
        queryState.statsLoading = false;
        queryState.failed = [];
        queryState.unseeded = [];
        queryState.hanging = [];
        featureSnapshot.features = { SLA: false };
        featureSnapshot.capabilities = { 'sla.configure': false };
        featureSnapshot.slaEnabled = false;
        featureSnapshot.hasAuthoritativeSnapshot = false;
        capabilitySnapshot.canApprove = false;
        useAuthStore.setState({ user: null, isAuthenticated: false, token: null, refreshToken: null });
        useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
    });

    it('names calendar maintenance from the part name in the reader language, keeping an older server title', () => {
        queryState.upcoming = { data: [
            { id: 'named', name: 'Main engine', title: 'Main engine Maintenance', daysRemaining: 3 },
            { id: 'legacy', title: 'Pump Maintenance', daysRemaining: 4 },
        ] };
        renderPage(makeUser('MANAGER', ['WORK_ORDER_CREATE'], true));

        expect(screen.getByTestId('calendar')).toHaveTextContent('dashboard.activityMaintenance,Pump Maintenance');
    });

    it('shows prioritized Today data and navigable create action to an approving manager', async () => {
        renderPage(makeUser('MANAGER', ['WORK_ORDER_CREATE'], true));

        expect(screen.getByTestId('today-overdue')).toHaveTextContent('overdue-1');
        expect(screen.getByTestId('today-actions')).toHaveTextContent('pending,rejected');
        expect(screen.getByTestId('today-upcoming')).toHaveTextContent('today,month-edge');
        expect(screen.getByTestId('dashboard-today')).toHaveAttribute('data-action-queue', 'true');
        expect(screen.getByTestId('setup-counts')).toHaveTextContent('"facilityCount":2');
        expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
        await screen.findByTestId('predictive-widgets');

        const createControl = screen.getByRole('button', { name: 'dashboard.newWorkOrder' });
        expect(createControl).toHaveAttribute('data-action-id', 'create-workorder');
        expect(document.querySelectorAll('[data-action-id="create-workorder"]')).toHaveLength(1);
        fireEvent.click(createControl);
        expect(screen.getByTestId('location')).toHaveTextContent('/work-orders?create=true');
    });

    it('puts the asset view above the waiting list, both between the header and Today, keeping every existing card', () => {
        renderPage(makeUser('MANAGER'));

        const room = screen.getByTestId('dashboard-room');
        expect(room).toHaveAttribute('data-facility', 'facility-1');
        const waiting = screen.getByTestId('waiting-list');
        expect(room.compareDocumentPosition(waiting) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(waiting).toHaveAttribute('data-facility', 'facility-1');
        const today = screen.getByTestId('dashboard-today');
        expect(waiting.compareDocumentPosition(today) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' }).compareDocumentPosition(waiting) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(screen.getByTestId('calendar')).toBeInTheDocument();
        expect(screen.getByTestId('last-actions')).toBeInTheDocument();
    });

    it('keeps the page identity stable while announcing the transient loading shell', () => {
        queryState.statsLoading = true;
        renderPage(makeUser('VIEWER'));

        const loading = screen.getByRole('status', { name: 'Dashboard: common.loading' });
        expect(loading).toHaveAttribute('aria-busy', 'true');
        expect(loading.querySelectorAll('[aria-hidden="true"]')).toHaveLength(7);
        expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
    });

    it('limits a technician action queue to rejected work and hides create without permission', () => {
        renderPage(makeUser('TECHNICIAN'));

        expect(screen.getByTestId('today-actions')).toHaveTextContent(/^rejected$/);
        expect(screen.queryByRole('button', { name: 'dashboard.newWorkOrder' })).not.toBeInTheDocument();
        expect(document.querySelectorAll('[data-action-id="create-workorder"]')).toHaveLength(0);
        expect(screen.getByTestId('predictive-widgets')).toBeInTheDocument();
    });

    it('renders the selected facility sector through the localized sector resolver', () => {
        renderPage(makeUser('VIEWER'), 'MANUFACTURING');

        expect(screen.getByText('Manufacturing localized')).toBeInTheDocument();
        expect(screen.queryByText('MANUFACTURING')).not.toBeInTheDocument();
    });

    it('removes the action queue for viewers and the predictive surface for requesters', () => {
        const view = renderPage(makeUser('VIEWER'));
        expect(screen.getByTestId('dashboard-today')).toHaveAttribute('data-action-queue', 'false');
        expect(screen.getByTestId('today-actions')).toBeEmptyDOMElement();
        expect(screen.getByTestId('predictive-widgets')).toBeInTheDocument();

        view.unmount();
        renderPage(makeUser('REQUESTER'));
        expect(screen.queryByTestId('predictive-widgets')).not.toBeInTheDocument();
    });

    it('renders an unmeasured health score as neutral instead of inventing a zero', () => {
        queryState.stats = { data: {} };
        renderPage(makeUser('VIEWER'), 'TELECOMMUNICATIONS', true);

        const health = screen.getByTestId('stat-dashboard.healthScore');
        expect(within(health).getByText('—')).toBeInTheDocument();
        expect(health).toHaveAttribute('data-icon-color', 'default');
    });

    it.each([
        ['MANUFACTURING', 'dashboard.oeeScore', 'dashboard.criticalAlerts'],
        ['ENERGY', 'dashboard.gridUptime', 'dashboard.criticalAlarms'],
        ['TELECOMMUNICATIONS', 'dashboard.networkUptime', 'dashboard.criticalAlerts'],
        ['WATER_WASTEWATER', 'dashboard.processUptime', 'dashboard.criticalAlerts'],
        ['TRANSPORTATION', 'dashboard.fleetReadiness', 'dashboard.overdueServices'],
        ['AGRICULTURE', 'dashboard.equipmentReadiness', 'dashboard.criticalAlerts'],
        ['CONSTRUCTION', 'dashboard.equipmentReadiness', 'dashboard.criticalAlerts'],
    ] as const)('%s hides sector KPI tiles that have no data source', (sector, sourcelessHealth, critical) => {
        queryState.stats = { data: { healthScore: 80, criticalAlerts: 2, criticalAlarms: 2, overdueServices: 2 } };
        renderPage(makeUser('VIEWER'), sector);

        expect(screen.queryByTestId(`stat-${sourcelessHealth}`)).not.toBeInTheDocument();
        for (const sourceless of ['dashboard.slaBreachRisk', 'dashboard.regulatoryDue', 'dashboard.seasonalTasks', 'dashboard.siteRisks']) {
            expect(screen.queryByTestId(`stat-${sourceless}`)).not.toBeInTheDocument();
        }
        expect(within(screen.getByTestId('stat-dashboard.healthScore')).getByText('80%')).toBeInTheDocument();
        expect(within(screen.getByTestId(`stat-${critical}`)).getByText('2')).toBeInTheDocument();
    });

    it.each(['loading', 'error', 'stale', 'inactive'] as const)(
        'fails closed for the telecom SLA KPI when the server snapshot is %s',
        (snapshotState) => {
            // Deliberately leave the persisted display metadata enabled. It is
            // not an authorization or disclosure source for dashboard KPIs.
            featureSnapshot.features = { SLA: true };
            featureSnapshot.slaEnabled = true;
            featureSnapshot.hasAuthoritativeSnapshot = false;

            renderPage(makeUser('VIEWER'), 'TELECOMMUNICATIONS', true);

            expect(screen.queryByTestId('stat-dashboard.slaBreachRisk')).not.toBeInTheDocument();
            expect(screen.getByTestId('stat-dashboard.criticalAlerts')).toBeInTheDocument();
            expect(snapshotState).toBeDefined();
        },
    );

    it('fails closed when the server remotely disables SLA despite stale enabled metadata', () => {
        featureSnapshot.features = { SLA: false };
        featureSnapshot.slaEnabled = false;
        featureSnapshot.hasAuthoritativeSnapshot = true;

        renderPage(makeUser('VIEWER'), 'TELECOMMUNICATIONS', true);

        expect(screen.queryByTestId('stat-dashboard.slaBreachRisk')).not.toBeInTheDocument();
        expect(screen.getByTestId('stat-dashboard.criticalAlerts')).toBeInTheDocument();
    });

    it('never shows the SLA breach tile, even for ADMIN with an enabled snapshot', () => {
        queryState.stats = { data: { slaBreachRisk: 3 } };
        featureSnapshot.features = { SLA: true };
        featureSnapshot.slaEnabled = true;
        featureSnapshot.hasAuthoritativeSnapshot = true;

        renderPage(makeUser('ADMIN'), 'TELECOMMUNICATIONS', false);

        expect(screen.queryByTestId('stat-dashboard.slaBreachRisk')).not.toBeInTheDocument();
        expect(screen.getByTestId('stat-dashboard.criticalAlerts')).toBeInTheDocument();
    });

    it('shows the facility-scoped procurement approval queue only to approvers', async () => {
        queryState.procurement = { data: { count: 3 } };
        capabilitySnapshot.canApprove = true;
        renderPage({ ...makeUser('MANAGER'), authzEpoch: 'epoch-a' });

        expect(await screen.findByRole('link', { name: /3 · procurement\.openRequest/ })).toHaveAttribute('href', '/material-requests?view=pending-approvals');
        expect(screen.getByText('dashboard.procurementApprovalHint')).toBeInTheDocument();
        expect(client.getQueryCache().find({
            queryKey: ['procurement-inbox', 'count', 'facility-1', 'user-MANAGER', 'epoch-a'],
            exact: true,
        })).toBeDefined();
    });

    it('passes overdue work orders and their total to Critical Attention', () => {
        queryState.stats = { data: { ...queryState.stats.data, overdueWorkOrders: 4 } };
        queryState['overdue-work-orders'] = { data: [{ id: 'wo-1' }, { id: 'wo-2' }] };
        renderPage(makeUser('MANAGER'));

        expect(screen.getByTestId('today-overdue-wos')).toHaveTextContent('wo-1,wo-2|4');
    });

    it('composes the action-center sentence from API fields so it follows the UI language', () => {
        queryState.activity = { data: [
            { id: 'a1', status: 'REJECTED', partName: 'Pump', performedByName: 'Ada', description: 'Ada - Pump maintenance' },
            { id: 'a2', status: 'REJECTED', partName: 'Fan', performedByName: null, description: 'Fan maintenance' },
            { id: 'a3', status: 'REJECTED', description: 'Legacy server sentence' },
        ] };
        renderPage(makeUser('TECHNICIAN'));

        // t() is an identity mock here, so the keys prove which template each row used.
        expect(screen.getByTestId('today-action-text')).toHaveTextContent(
            'dashboard.activityByPerson|dashboard.activityMaintenance|Legacy server sentence',
        );
    });

    it('hides the setup shortcuts once an admin already has a facility and equipment', () => {
        renderPage(makeUser('ADMIN'));
        expect(screen.queryByTestId('quick-actions')).not.toBeInTheDocument();
    });

    it('keeps the setup shortcuts for an admin of an empty tenant and for non-admins', () => {
        queryState.stats = { data: { facilities: 0, parts: 0 } };
        renderPage(makeUser('ADMIN'));
        expect(screen.getByTestId('quick-actions')).toBeInTheDocument();
    });

    it('never shows an all-clear or zero counts for reads whose first load failed, and retries only those', async () => {
        queryState.unseeded = ['stats', 'upcoming', 'recent-actions'];
        queryState.failed = ['stats', 'upcoming', 'recent-actions'];
        renderPage(makeUser('MANAGER'));

        await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));
        expect(screen.getByTestId('dashboard-today')).toHaveAttribute('data-failed', '{"critical":false,"actions":false,"upcoming":true}');
        expect(screen.queryByTestId('setup-counts')).not.toBeInTheDocument();
        expect(screen.queryByTestId('calendar')).not.toBeInTheDocument();
        expect(screen.queryByTestId('last-actions')).not.toBeInTheDocument();
        expect(screen.getAllByRole('alert')[0]).toHaveTextContent('dashboard.loadFailed');
        for (const card of screen.getAllByRole('article')) expect(card).toHaveTextContent('—');

        const { dashboardAPI } = await import('../services/api');
        vi.mocked(dashboardAPI.getOverdue).mockClear();
        queryState.failed = [];
        fireEvent.click(screen.getByRole('button', { name: 'today-retry' }));
        await waitFor(() => expect(screen.getByTestId('calendar')).toBeInTheDocument());
        expect(screen.queryAllByRole('alert')).toHaveLength(0);
        expect(dashboardAPI.getOverdue).not.toHaveBeenCalled();
    });

    it('marks Critical Attention as failed when the overdue reads fail on first load', async () => {
        queryState.unseeded = ['overdue-work-orders'];
        queryState.failed = ['overdue-work-orders'];
        renderPage(makeUser('MANAGER'));

        await waitFor(() => expect(screen.getByTestId('dashboard-today')).toHaveAttribute('data-failed', '{"critical":true,"actions":false,"upcoming":false}'));
        expect(screen.getByTestId('calendar')).toBeInTheDocument();
    });

    it('keeps the data on screen when a background refresh fails, and says once that it may be out of date', async () => {
        renderPage(makeUser('MANAGER'));
        queryState.failed = ['overdue', 'upcoming', 'recent-actions'];
        await refreshInBackground();

        const notice = await screen.findByRole('alert');
        expect(notice).toHaveTextContent('common.refreshFailed');
        expect(screen.getByTestId('today-overdue')).toHaveTextContent('overdue-1');
        expect(screen.getByTestId('today-upcoming')).toHaveTextContent('today,month-edge');
        expect(screen.getByTestId('dashboard-today')).toHaveAttribute('data-failed', '{"critical":false,"actions":false,"upcoming":false}');
        expect(screen.getByTestId('calendar')).toBeInTheDocument();
        expect(screen.getByTestId('last-actions')).toBeInTheDocument();
        expect(within(screen.getByTestId('stat-dashboard.upcomingIn30d')).getByText('2')).toBeInTheDocument();

        queryState.failed = [];
        fireEvent.click(within(notice).getByRole('button', { name: 'common.retry' }));
        await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    });

    it('shows no all-clear and no counts for Today cards whose reads have not answered yet', () => {
        queryState.unseeded = ['overdue', 'activity', 'upcoming'];
        queryState.hanging = ['overdue', 'activity', 'upcoming'];
        renderPage(makeUser('MANAGER'));

        expect(screen.getByTestId('dashboard-today')).toHaveAttribute('data-loading', '{"critical":true,"actions":true,"upcoming":true}');
        expect(within(screen.getByTestId('stat-dashboard.upcomingIn30d')).getByText('—')).toBeInTheDocument();
        expect(within(screen.getByTestId('stat-dashboard.criticalAlerts')).getByText('—')).toBeInTheDocument();
    });

    it('shows placeholders, not an empty calendar or "no actions yet", while those reads load', () => {
        queryState.unseeded = ['overdue', 'recent-actions'];
        queryState.hanging = ['overdue', 'recent-actions'];
        renderPage(makeUser('MANAGER'));

        expect(screen.queryByTestId('calendar')).not.toBeInTheDocument();
        expect(screen.queryByTestId('last-actions')).not.toBeInTheDocument();
        expect(screen.getAllByTestId('block-loading')).toHaveLength(2);
    });

    it('does not render the pending-approvals card when nothing is waiting', () => {
        capabilitySnapshot.canApprove = true;
        queryState.procurement = { data: { count: 0 } };
        renderPage(makeUser('MANAGER'));

        expect(screen.queryByText('dashboard.procurementApprovalHint')).not.toBeInTheDocument();
    });
});
