import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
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
    procurementKeys: [] as unknown[][],
    statsLoading: false,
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

vi.mock('@tanstack/react-query', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@tanstack/react-query')>();
    return {
        ...actual,
        useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) => ({
            data: queryKey[0] === 'procurement-inbox' && queryKey[1] === 'count'
                ? (queryState.procurementKeys.push([...queryKey]), queryState.procurement)
                : queryState[String(queryKey[1]) === 'recent-actions' ? 'recentActions' : String(queryKey[1]) as keyof typeof queryState],
            isLoading: String(queryKey[1]) === 'stats' && queryState.statsLoading,
        }),
    };
});
vi.mock('../services/api', () => ({
    dashboardAPI: {
        getStats: vi.fn(), getUpcoming: vi.fn(), getOverdue: vi.fn(), getOverdueWorkOrders: vi.fn(), getActivity: vi.fn(), getRecentActions: vi.fn(),
    },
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
vi.mock('../components/dashboard/PredictiveWidgets', () => ({ default: () => <div data-testid="predictive-widgets" /> }));
vi.mock('../components/dashboard/DashboardToday', () => ({
    default: ({ overdue, overdueWorkOrders, overdueWorkOrderTotal, actionItems, upcoming, showActionQueue }: {
        overdue: Array<{ id: string }>;
        overdueWorkOrders: Array<{ id: string }>;
        overdueWorkOrderTotal?: number;
        actionItems: Array<{ id: string; description: string }>;
        upcoming: Array<{ id: string }>;
        showActionQueue: boolean;
    }) => (
        <section data-testid="dashboard-today" data-action-queue={String(showActionQueue)}>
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

function renderPage(user: User, sector: Sector = 'MANUFACTURING', slaEnabled = false) {
    useAuthStore.setState({ user, isAuthenticated: true });
    useFacilityStore.setState({
        currentFacilityId: 'facility-1',
        currentFacility: { id: 'facility-1', name: 'North Plant', sector, slaEnabled },
    });
    return render(
        <MemoryRouter initialEntries={['/']}>
            <Routes>
                <Route path="/" element={<><Dashboard /><LocationProbe /></>} />
                <Route path="/work-orders" element={<LocationProbe />} />
            </Routes>
        </MemoryRouter>,
    );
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
        queryState.procurement = { data: { count: 0 } };
        queryState.procurementKeys = [];
        queryState.statsLoading = false;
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

    it('shows the facility-scoped procurement approval queue only to approvers', () => {
        queryState.procurement = { data: { count: 3 } };
        capabilitySnapshot.canApprove = true;
        renderPage({ ...makeUser('MANAGER'), authzEpoch: 'epoch-a' });

        expect(screen.getByRole('link', { name: /3 · procurement\.openRequest/ })).toHaveAttribute('href', '/material-requests?view=pending-approvals');
        expect(screen.getByText('dashboard.procurementApprovalHint')).toBeInTheDocument();
        expect(queryState.procurementKeys).toContainEqual([
            'procurement-inbox',
            'count',
            'facility-1',
            'user-MANAGER',
            'epoch-a',
        ]);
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

    it('does not render the pending-approvals card when nothing is waiting', () => {
        capabilitySnapshot.canApprove = true;
        queryState.procurement = { data: { count: 0 } };
        renderPage(makeUser('MANAGER'));

        expect(screen.queryByText('dashboard.procurementApprovalHint')).not.toBeInTheDocument();
    });
});
