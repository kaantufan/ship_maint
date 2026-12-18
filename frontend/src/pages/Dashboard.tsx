import { useMemo, Suspense, lazy } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { dashboardAPI, procurementInboxAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import PersonalAssistant from '../components/PersonalAssistant';
import { useFacilityStore, type Sector } from '../store/facilityStore';
import {
    canApprove,
    canWriteWithPermission,
    isAdmin,
    isRoleAtLeast,
    useAuthStore,
} from '../store/authStore';
import { useTerminology } from '../hooks/useTerminology';
import {
    Warning as AlertTriangle,
    CaretRight as ChevronRight,
    Clock,
    Tray as Inbox,
    Plus,
    Wrench,
    Pulse as Activity,
    Calendar,
    ShieldCheck,
} from '@phosphor-icons/react';
import { Link, useNavigate } from 'react-router-dom';
import { useCapabilities } from '../hooks/useCapabilities';
import { resolveIdentityLabel } from '../config/routeLabelRegistry';

// Neryth 4.0 UI Components
import {
    Button,
    Card,
    CardHeader,
    CardContent,
    StatCard,
} from '../components/ui';

// Legacy Components
import DashboardCalendar from '../components/DashboardCalendar';
import LastActions from '../components/LastActions';
import QuickActionsBar from "../components/QuickActionsBar";
import SetupChecklist from "../components/SetupChecklist";
import DashboardToday from '../components/dashboard/DashboardToday';
import DashboardRoom from '../components/dashboard/DashboardRoom';
import WaitingList from '../components/dashboard/WaitingList';
import ErrorState, { RefreshFailedNotice } from '../components/ui/ErrorState';
import { getWidgetsForSector } from "../config/dashboardWidgetRegistry";
import { formatDateTime } from '../lib/format';

const PredictiveWidgets = lazy(() => import('../components/dashboard/PredictiveWidgets'));

// ============================================
// DASHBOARD V7.4 — Sector-Aware Premium Layout
// ============================================

// KPI #4 (sağ üst kart). Sector variants (OEE, grid/network/process uptime,
// fleet/equipment readiness) are hidden until the API has a source for them;
// the overdue-based health score is computed for every sector.
function getHealthKpi(t: (k: string) => string, stats: Record<string, number | null | undefined>) {
    return { label: t('dashboard.healthScore'), value: stats.healthScore != null ? `${stats.healthScore}%` : '—', icon: <Activity size={18} /> };
}

// Sektörel KPI #3 (kritik) etiketi/değer kaynağı. SLA breach risk, regulatory
// due, seasonal tasks and site risks have no source yet, so those sectors use
// the default critical-alerts count.
function getCriticalKpi(sector: Sector | undefined, t: (k: string) => string, stats: Record<string, number | null | undefined>, overdueLen: number) {
    switch (sector) {
        case 'MARITIME':
        case 'AVIATION':
            return { label: t('dashboard.expiringCerts'), value: stats.expiringCerts ?? 0, icon: <ShieldCheck size={18} /> };
        case 'ENERGY':
            return { label: t('dashboard.criticalAlarms'), value: stats.criticalAlarms ?? overdueLen, icon: <AlertTriangle size={18} /> };
        case 'TRANSPORTATION':
            return { label: t('dashboard.overdueServices'), value: stats.overdueServices ?? overdueLen, icon: <AlertTriangle size={18} /> };
        case 'FACILITY_MANAGEMENT':
            return { label: t('dashboard.pendingRequests'), value: stats.pendingRequests ?? 0, icon: <Inbox size={18} /> };
        case 'MANUFACTURING':
        default:
            return { label: t('dashboard.criticalAlerts'), value: stats.criticalAlerts ?? overdueLen, icon: <AlertTriangle size={18} /> };
    }
}

// Sektörel KPI #2 (aktif iş) etiketi/değer kaynağı
function getActiveWorkKpi(sector: Sector | undefined, t: (k: string) => string, stats: any) {
    switch (sector) {
        case 'MARITIME':
        case 'AVIATION':
            return { label: t('dashboard.activeJobs'), value: stats.activeWorkOrders ?? 0 };
        case 'TRANSPORTATION':
            return { label: t('dashboard.activeServiceOrders'), value: stats.activeWorkOrders ?? 0 };
        case 'TELECOMMUNICATIONS':
            return { label: t('dashboard.openTickets'), value: stats.activeWorkOrders ?? 0 };
        default:
            return { label: t('dashboard.activeWorkOrders'), value: stats.activeWorkOrders ?? 0 };
    }
}

export default function Dashboard() {
    const navigate = useNavigate();
    const { t } = useTranslation();
    const term = useTerminology();
    const pageHeading = resolveIdentityLabel(
        'dashboard',
        'heading',
        term,
        t,
    ) || term.dashboard;
    const user = useAuthStore((state) => state.user);
    const currentFacility = useFacilityStore((s) => s.currentFacility);
    const sector = currentFacility?.sector;

    const facilityId = currentFacility?.id;
    const actorId = user?.id ?? null;
    const authzEpoch = user?.authzEpoch ?? null;
    const { can: canCapability } = useCapabilities(null);

    const statsQuery = useQuery({
        queryKey: queryKeys.dashboard.stats(facilityId),
        queryFn: () => dashboardAPI.getStats(facilityId),
    });
    const upcomingQuery = useQuery({
        queryKey: queryKeys.dashboard.upcoming(facilityId),
        queryFn: () => dashboardAPI.getUpcoming(365, facilityId),
    });
    const overdueQuery = useQuery({
        queryKey: queryKeys.dashboard.overdue(facilityId),
        queryFn: () => dashboardAPI.getOverdue(facilityId),
    });
    const overdueWorkOrdersQuery = useQuery({
        queryKey: queryKeys.dashboard.overdueWorkOrders(facilityId),
        queryFn: () => dashboardAPI.getOverdueWorkOrders(5, facilityId),
    });
    const activityQuery = useQuery({
        queryKey: queryKeys.dashboard.activity(facilityId),
        queryFn: () => dashboardAPI.getActivity(10, facilityId),
    });
    const recentActionsQuery = useQuery({
        queryKey: queryKeys.dashboard.recentActions(facilityId),
        queryFn: () => dashboardAPI.getRecentActions(facilityId),
    });
    const { data: statsData, isLoading: statsLoading } = statsQuery;
    const { data: upcomingData } = upcomingQuery;
    const { data: overdueData } = overdueQuery;
    const { data: overdueWorkOrdersData } = overdueWorkOrdersQuery;
    const { data: activityData } = activityQuery;
    const { data: recentActionsData } = recentActionsQuery;
    // A first load that failed (no data) replaces its block with a retry; a failed background refresh
    // keeps the data on screen and says once, at the top, that it may be out of date.
    const statsFailed = statsQuery.isLoadingError;
    const upcomingFailed = upcomingQuery.isLoadingError;
    const overdueFailed = overdueQuery.isLoadingError;
    const recentActionsFailed = recentActionsQuery.isLoadingError;
    const dashboardReads = [statsQuery, upcomingQuery, overdueQuery, overdueWorkOrdersQuery, activityQuery, recentActionsQuery];
    const refreshFailed = dashboardReads.some((query) => query.isRefetchError);
    const { data: procurementCountData } = useQuery({
        queryKey: queryKeys.procurementInbox.count(facilityId, actorId, authzEpoch),
        queryFn: () => procurementInboxAPI.count(facilityId),
        enabled: canCapability('procurement.approve'),
        refetchInterval: 30000,
    });

    const recentActions = recentActionsData?.data || [];
    const upcoming = useMemo(() => upcomingData?.data || [], [upcomingData?.data]);
    const overdue = useMemo(() => overdueData?.data || [], [overdueData?.data]);
    const overdueWorkOrders = useMemo(() => overdueWorkOrdersData?.data || [], [overdueWorkOrdersData?.data]);
    const activities = useMemo(() => activityData?.data || [], [activityData?.data]);
    const stats = statsData?.data || {};
    const procurementApprovalCount = procurementCountData?.data?.count ?? 0;
    // A failed read must never look like an all-clear: its block says so with a retry, its numbers read "—".
    const retryFailedReads = () => {
        for (const query of dashboardReads) if (query.isError) void query.refetch();
    };
    const loadFailedText = t('dashboard.loadFailed');
    // Until a read answers, its block shows a placeholder, never an empty calendar or "no actions yet".
    const calendarLoading = upcomingQuery.isPending || overdueQuery.isPending;
    const recentActionsLoading = recentActionsQuery.isPending;
    const loadingPlaceholder = <div className="h-full min-h-[240px] skeleton rounded-lg" aria-hidden="true" data-testid="block-loading" />;

    // V7.4: Sektörel KPI çözümleyiciler
    const healthKpi = getHealthKpi(t, statsFailed ? {} : stats);
    const criticalKpi = statsFailed || overdueFailed || overdueQuery.isPending
        ? { ...getCriticalKpi(sector, t, stats, overdue.length), value: '—' }
        : getCriticalKpi(sector, t, stats, overdue.length);
    const criticalValue = Number(criticalKpi.value);
    const hasCriticalValue = Number.isFinite(criticalValue);
    const activeWorkKpi = getActiveWorkKpi(sector, t, stats);
    const sectorWidgets = getWidgetsForSector(sector);
    const canCreateWorkOrder = canWriteWithPermission(user, 'WORK_ORDER_CREATE');
    const sectorLabel = sector
        ? t(`sectors.${sector}`, { defaultValue: t('sectors.DEFAULT') })
        : t('sectors.DEFAULT');

    const calendarUpcoming = useMemo(() => upcoming.map((item: any) => ({
        id: item.id,
        title: item.name ? t('dashboard.activityMaintenance', { part: item.name }) : item.title, date: item.date,
        facility: item.facility, system: item.system, type: 'upcoming' as const,
        daysRemaining: item.daysRemaining,
    // The calendar places items on their date; parts due only by running hours have none there.
    })).filter((event: { daysRemaining?: number | null }) => event.daysRemaining != null), [upcoming, t]);

    const calendarOverdue = useMemo(() => overdue.map((item: any) => ({
        id: item.id, title: item.name, date: item.dueDate,
        facility: item.facility, system: item.system, type: 'overdue' as const,
        daysOverdue: item.daysOverdue,
    })).filter((event: { daysOverdue?: number | null }) => event.daysOverdue != null), [overdue]);

    const showActionQueue = isRoleAtLeast(user, 'TECHNICIAN');
    const actionableActivities = useMemo(() => {
        if (!showActionQueue) return [];
        const actionable = canApprove(user)
            ? activities.filter((activity: any) =>
                activity.status === 'PENDING' || activity.status === 'REJECTED'
            )
            : activities.filter((activity: any) => activity.status === 'REJECTED');
        // The API sends fields; the sentence is composed here so it follows the UI language.
        return actionable.map((activity: any) => ({
            ...activity,
            description: activity.partName
                ? activity.performedByName
                    ? t('dashboard.activityByPerson', { name: activity.performedByName, part: activity.partName })
                    : t('dashboard.activityMaintenance', { part: activity.partName })
                : activity.description ?? '',
        }));
    }, [activities, showActionQueue, t, user]);
    // An admin who already has a facility and equipment no longer needs the setup shortcuts.
    const setupComplete = isAdmin(user) && (stats.facilities ?? 0) > 0 && (stats.parts ?? 0) > 0;
    const approaching = useMemo(
        () => upcoming.filter((item: any) =>
            item.dueByHours === true
            || (typeof item.daysRemaining === 'number' && item.daysRemaining >= 0 && item.daysRemaining <= 30)
        ),
        [upcoming]
    );

    const dashboardHeader = (
        <div data-tour="dashboard-header" className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
            <div className="space-y-1">
                <div className="flex items-center gap-3">
                    <h1 className="page-title">
                        {pageHeading}
                    </h1>
                </div>
                <p className="text-sm text-[rgb(var(--n-muted))] flex items-center gap-3 flex-wrap">
                    {currentFacility && (
                        <>
                            <span className="badge-info">
                                {currentFacility.name}
                                <span className="text-[rgb(var(--n-text-1))]">
                                    {sectorLabel}
                                </span>
                            </span>
                            <span className="text-[rgb(var(--n-border))]">|</span>
                            <span className="text-xs">{t('dashboard.scopeThisFacility')}</span>
                            <span className="text-[rgb(var(--n-border))]">|</span>
                        </>
                    )}
                    <span className="tabular-nums">
                        {formatDateTime(new Date())}
                    </span>
                </p>
            </div>
            {canCreateWorkOrder && (
                <div className="flex items-center gap-3">
                    <Button
                        data-action-id="create-workorder"
                        data-tour="new-workorder"
                        variant="default"
                        size="lg"
                        leftIcon={<Plus size={18} />}
                        onClick={() => navigate('/work-orders?create=true')}
                        className="min-w-[44px] flex-shrink-0"
                    >
                        {t('dashboard.newWorkOrder')}
                    </Button>
                </div>
            )}
        </div>
    );

    // ============================================
    // LOADING STATE
    // ============================================
    if (statsLoading) {
        return (
            <div className="dashboard-page space-y-6">
                {dashboardHeader}
                <div
                    className="space-y-6"
                    role="status"
                    aria-busy="true"
                    aria-label={`${pageHeading}: ${t('common.loading')}`}
                >
                    <div className="h-8 w-48 skeleton" aria-hidden="true" />
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                        {[...Array(4)].map((_, i) => (
                            <div key={i} className="h-28 skeleton rounded-card" aria-hidden="true" />
                        ))}
                    </div>
                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                        <div className="h-96 skeleton rounded-card lg:col-span-2" aria-hidden="true" />
                        <div className="h-96 skeleton rounded-card" aria-hidden="true" />
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="dashboard-page space-y-8 animate-fade-in">
            {dashboardHeader}

            {refreshFailed && <RefreshFailedNotice onRetry={retryFailedReads} />}

            {/* V6: Personal Assistant Greeting (first visit of session) */}
            <PersonalAssistant />

            {!setupComplete && <QuickActionsBar />}

            <DashboardRoom facility={currentFacility} />

            <WaitingList facilityId={facilityId} />

            <DashboardToday
                overdue={overdue}
                overdueWorkOrders={overdueWorkOrders}
                overdueWorkOrderTotal={stats.overdueWorkOrders}
                actionItems={actionableActivities}
                upcoming={approaching}
                showActionQueue={showActionQueue}
                failed={{ critical: overdueFailed || overdueWorkOrdersQuery.isLoadingError, actions: activityQuery.isLoadingError, upcoming: upcomingFailed }}
                loading={{ critical: overdueQuery.isPending || overdueWorkOrdersQuery.isPending, actions: activityQuery.isPending, upcoming: upcomingQuery.isPending }}
                onRetry={retryFailedReads}
            />

            {/* Real counts only; the guide exposes one next-best action at a time. */}
            {!statsFailed && (
                <SetupChecklist
                    facilityCount={stats.facilities ?? 0}
                    personnelCount={stats.personnel ?? 0}
                    partsCount={stats.parts ?? 0}
                    workOrderCount={stats.openWorkOrders ?? 0}
                    slaCount={stats.slas ?? 0}
                />
            )}

            {/* ==========================================
               KPI STATS ROW — Sector-aware, facility-scoped (v7.4 A6)
               ========================================== */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCard
                    title={criticalKpi.label}
                    value={criticalKpi.value}
                    icon={criticalKpi.icon}
                    iconColor={!hasCriticalValue ? 'default' : criticalValue > 0 ? 'danger' : 'success'}
                />
                <StatCard
                    title={activeWorkKpi.label}
                    value={statsFailed ? '—' : activeWorkKpi.value}
                    trend={stats.activeWorkOrdersTrend ? { value: stats.activeWorkOrdersTrend, label: t('dashboard.vsLastWeek') } : undefined}
                    icon={<Wrench size={18} />}
                    iconColor="warning"
                />
                <StatCard
                    title={t('dashboard.upcomingIn30d')}
                    value={upcomingFailed || upcomingQuery.isPending ? '—' : approaching.length}
                    icon={<Calendar size={18} />}
                    iconColor="default"
                />
                <StatCard
                    title={healthKpi.label}
                    value={healthKpi.value}
                    trend={stats.healthTrend ? { value: stats.healthTrend, label: t('dashboard.vsLastMonth') } : undefined}
                    icon={healthKpi.icon}
                    iconColor={healthKpi.value === '—' ? 'default' : 'success'}
                />
            </div>

            {canCapability('procurement.approve') && procurementApprovalCount > 0 && (
                <Card className="border-n-warn/40">
                    <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                            <p className="text-sm font-semibold text-n-text">{t('procurement.pendingApprovals', 'Pending approvals')}</p>
                            <p className="text-sm text-n-muted">{t('dashboard.procurementApprovalHint', 'Review material and purchase requests assigned to you.')}</p>
                        </div>
                        <Link to="/material-requests?view=pending-approvals" className="inline-flex min-h-11 items-center justify-center rounded-btn border border-n-warn/50 px-4 text-sm font-semibold text-n-warn hover:bg-n-warn/10">
                            {procurementApprovalCount} · {t('procurement.openRequest', 'Open requests')}
                        </Link>
                    </CardContent>
                </Card>
            )}

            {/* ==========================================
               MAIN CONTENT GRID (BENTO LAYOUT)
               ========================================== */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 auto-rows-fr">
                <Card className="lg:col-span-2 flex flex-col">
                    <CardHeader
                        title={t('calendar.title', 'Calendar')}
                        icon={<Calendar size={18} className="text-[rgb(var(--n-accent))]" />}
                        action={
                            <Link to="/maintenance">
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    rightIcon={<ChevronRight size={16} />}
                                    className="min-h-11 text-[rgb(var(--n-accent))] hover:text-[rgb(var(--n-accent-light))]"
                                >
                                    {t('dashboard.fullCalendar')}
                                </Button>
                            </Link>
                        }
                    />
                    <CardContent className="flex-1 min-h-[280px]" aria-busy={calendarLoading}>
                        {upcomingFailed || overdueFailed
                            ? <ErrorState message={loadFailedText} onRetry={retryFailedReads} />
                            : calendarLoading
                                ? loadingPlaceholder
                                : <DashboardCalendar upcoming={calendarUpcoming} overdue={calendarOverdue} />}
                    </CardContent>
                </Card>

                <Card className="flex flex-col">
                    <CardHeader
                        title={t('dashboard.recentActivity')}
                        icon={<Clock size={16} className="text-[rgb(var(--n-muted))]" />}
                    />
                    <CardContent className="flex-1 overflow-y-auto max-h-[400px] p-3" aria-busy={recentActionsLoading}>
                        {recentActionsFailed
                            ? <ErrorState message={loadFailedText} onRetry={retryFailedReads} />
                            : recentActionsLoading
                                ? loadingPlaceholder
                                : <LastActions actions={recentActions} />}
                    </CardContent>
                </Card>
            </div>

            {/* ==========================================
               SECTOR-SPECIFIC WIDGETS (V7.1)
               ========================================== */}
            {sectorWidgets.length > 0 && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    {(() => {
                        // Real data wiring — widgets without props render an empty state
                        const widgetProps: Record<string, object> = {
                            'certs-expiring': { count: stats.expiringCerts ?? 0, expiredCount: stats.expiredCerts ?? 0 },
                        };
                        return sectorWidgets.map((W) => {
                            const Comp = W.component;
                            return (
                                <Suspense
                                    key={W.id}
                                    fallback={<div className="h-64 skeleton rounded-card" />}
                                >
                                    <Comp {...(widgetProps[W.id] ?? {})} />
                                </Suspense>
                            );
                        });
                    })()}
                </div>
            )}

            {/* ==========================================
               PREDICTIVE AI WIDGETS (V7.6 — universal, all sectors)
               ========================================== */}
            {isRoleAtLeast(user, 'VIEWER') && <div className="space-y-4">
                <h2 className="text-lg font-semibold text-[rgb(var(--n-text-0))]">
                    {t('dashboard.predictive.sectionTitle')}
                </h2>
                <Suspense fallback={<div className="h-64 skeleton rounded-card" />}>
                    <PredictiveWidgets />
                </Suspense>
            </div>}
        </div>
    );
}
