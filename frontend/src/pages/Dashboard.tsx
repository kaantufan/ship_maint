import { useMemo, Suspense, lazy } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { dashboardAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import PersonalAssistant from '../components/PersonalAssistant';
import { useFacilityStore, type Sector } from '../store/facilityStore';
import { useTerminology } from '../hooks/useTerminology';
import {
    Warning as AlertTriangle,
    CaretRight as ChevronRight,
    Clock,
    Plus,
    Tray as Inbox,
    ClipboardText as ClipboardList,
    CheckCircle as CheckCircle2,
    Wrench,
    Pulse as Activity,
    Lightning as Zap,
    Calendar,
    ShieldCheck,
} from '@phosphor-icons/react';
import { formatDistanceToNow, format } from 'date-fns';
import { getDateLocale } from '../lib/dateLocale';
import { Link, useNavigate } from 'react-router-dom';

// Neryth 4.0 UI Components
import {
    Button,
    Card,
    CardHeader,
    CardContent,
    StatCard,
    Badge,
    SpotlightCard,
} from '../components/ui';

// Legacy Components
import DashboardCalendar from '../components/DashboardCalendar';
import LastActions from '../components/LastActions';
import StatusBadge, { DaysBadge } from '../components/StatusBadge';
import QuickActionsBar from "../components/QuickActionsBar";
import SetupChecklist from "../components/SetupChecklist";
import { getWidgetsForSector } from "../config/dashboardWidgetRegistry";

const PredictiveWidgets = lazy(() => import('../components/dashboard/PredictiveWidgets'));

// ============================================
// DASHBOARD V7.4 — Sector-Aware Premium Layout
// ============================================

// Sektörel KPI #4 (sağ üst KPI kartı) etiketi/değer kaynağı
function getHealthKpi(sector: Sector | undefined, t: (k: string) => string, stats: any) {
    switch (sector) {
        case 'MANUFACTURING':
            return { label: t('dashboard.oeeScore'), value: stats.oee != null ? `${stats.oee}%` : '—', icon: <Activity size={18} /> };
        case 'ENERGY':
            return { label: t('dashboard.gridUptime'), value: stats.gridUptime != null ? `${stats.gridUptime}%` : '—', icon: <Zap size={18} /> };
        case 'TELECOMMUNICATIONS':
            return { label: t('dashboard.networkUptime'), value: stats.networkUptime != null ? `${stats.networkUptime}%` : '—', icon: <Activity size={18} /> };
        case 'WATER_WASTEWATER':
            return { label: t('dashboard.processUptime'), value: stats.processUptime != null ? `${stats.processUptime}%` : '—', icon: <Activity size={18} /> };
        case 'TRANSPORTATION':
            return { label: t('dashboard.fleetReadiness'), value: stats.fleetReadiness != null ? `${stats.fleetReadiness}%` : '—', icon: <Activity size={18} /> };
        case 'AGRICULTURE':
        case 'CONSTRUCTION':
            return { label: t('dashboard.equipmentReadiness'), value: stats.equipmentReadiness != null ? `${stats.equipmentReadiness}%` : '—', icon: <Activity size={18} /> };
        case 'MARITIME':
        case 'AVIATION':
        default:
            return { label: t('dashboard.healthScore'), value: stats.healthScore != null ? `${stats.healthScore}%` : '—', icon: <Activity size={18} /> };
    }
}

// Sektörel KPI #3 (kritik) etiketi/değer kaynağı
function getCriticalKpi(sector: Sector | undefined, t: (k: string) => string, stats: any, overdueLen: number) {
    switch (sector) {
        case 'MARITIME':
        case 'AVIATION':
            return { label: t('dashboard.expiringCerts'), value: stats.expiringCerts ?? 0, icon: <ShieldCheck size={18} /> };
        case 'TELECOMMUNICATIONS':
            return { label: t('dashboard.slaBreachRisk'), value: stats.slaBreachRisk ?? 0, icon: <AlertTriangle size={18} /> };
        case 'ENERGY':
            return { label: t('dashboard.criticalAlarms'), value: stats.criticalAlarms ?? overdueLen, icon: <AlertTriangle size={18} /> };
        case 'WATER_WASTEWATER':
            return { label: t('dashboard.regulatoryDue'), value: stats.regulatoryDue ?? 0, icon: <ShieldCheck size={18} /> };
        case 'AGRICULTURE':
            return { label: t('dashboard.seasonalTasks'), value: stats.seasonalTasks ?? 0, icon: <Calendar size={18} /> };
        case 'CONSTRUCTION':
            return { label: t('dashboard.siteRisks'), value: stats.siteRisks ?? 0, icon: <AlertTriangle size={18} /> };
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
    const currentFacility = useFacilityStore((s) => s.currentFacility);
    const sector = currentFacility?.sector;

    const facilityId = currentFacility?.id;

    const { data: statsData, isLoading: statsLoading } = useQuery({
        queryKey: queryKeys.dashboard.stats(facilityId),
        queryFn: () => dashboardAPI.getStats(facilityId),
    });
    const { data: upcomingData } = useQuery({
        queryKey: queryKeys.dashboard.upcoming(facilityId),
        queryFn: () => dashboardAPI.getUpcoming(365, facilityId),
    });
    const { data: overdueData } = useQuery({
        queryKey: queryKeys.dashboard.overdue(facilityId),
        queryFn: () => dashboardAPI.getOverdue(facilityId),
    });
    const { data: activityData } = useQuery({
        queryKey: queryKeys.dashboard.activity(facilityId),
        queryFn: () => dashboardAPI.getActivity(10, facilityId),
    });
    const { data: recentActionsData } = useQuery({
        queryKey: queryKeys.dashboard.recentActions(facilityId),
        queryFn: () => dashboardAPI.getRecentActions(facilityId),
    });

    const recentActions = recentActionsData?.data || [];
    const upcoming = useMemo(() => upcomingData?.data || [], [upcomingData?.data]);
    const overdue = useMemo(() => overdueData?.data || [], [overdueData?.data]);
    const activities = useMemo(() => activityData?.data || [], [activityData?.data]);
    const stats = statsData?.data || {};

    // V7.4: Sektörel KPI çözümleyiciler
    const healthKpi = getHealthKpi(sector, t, stats);
    const criticalKpi = getCriticalKpi(sector, t, stats, overdue.length);
    const activeWorkKpi = getActiveWorkKpi(sector, t, stats);
    const sectorWidgets = getWidgetsForSector(sector);

    const calendarUpcoming = useMemo(() => upcoming.map((item: any) => ({
        id: item.id, title: item.title || item.name, date: item.date,
        facility: item.facility, system: item.system, type: 'upcoming' as const,
        daysRemaining: item.daysRemaining,
    })), [upcoming]);

    const calendarOverdue = useMemo(() => overdue.map((item: any) => ({
        id: item.id, title: item.name, date: item.dueDate,
        facility: item.facility, system: item.system, type: 'overdue' as const,
        daysOverdue: item.daysOverdue,
    })), [overdue]);

    const unhandledActivities = useMemo(
        () => activities.filter((a: any) => a.status === 'PENDING' || a.status === 'REJECTED'),
        [activities]
    );

    // ============================================
    // LOADING STATE
    // ============================================
    if (statsLoading) {
        return (
            <div className="space-y-6">
                <div className="h-8 w-48 skeleton rounded-lg" />
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                    {[...Array(4)].map((_, i) => (
                        <div key={i} className="h-28 skeleton rounded-card" />
                    ))}
                </div>
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                    <div className="h-96 skeleton rounded-card lg:col-span-2" />
                    <div className="h-96 skeleton rounded-card" />
                </div>
            </div>
        );
    }

    return (
        <div className="space-y-8 animate-fade-in">
            {/* V6: Personal Assistant Greeting (first visit of session) */}
            <PersonalAssistant />
            <QuickActionsBar />
            {/* v7.4 A10: real counts from stats (was hard-coded) */}
            <SetupChecklist
                facilityCount={stats.facilities ?? 0}
                personnelCount={stats.personnel ?? 0}
                partsCount={stats.parts ?? 0}
                workOrderCount={stats.openWorkOrders ?? 0}
                slaCount={stats.slas ?? 0}
            />

            {/* ==========================================
               PAGE HEADER — Sector-aware
               ========================================== */}
            <div data-tour="dashboard-header" className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
                <div className="space-y-1">
                    <div className="flex items-center gap-3">
                        <h1 className="text-2xl lg:text-3xl font-bold tracking-tight text-[rgb(var(--n-text-0))]">
                            {t('dashboard.overviewTitle', { entity: term.facilities })}
                        </h1>
                    </div>
                    <p className="text-sm text-[rgb(var(--n-muted))] flex items-center gap-3 flex-wrap">
                        {currentFacility && (
                            <>
                                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[rgb(var(--n-accent)/0.1)] text-[rgb(var(--n-accent))] text-xs font-medium">
                                    {currentFacility.name}
                                    <span className="text-[10px] opacity-70">
                                        {currentFacility.sector.replace(/_/g, ' ')}
                                    </span>
                                </span>
                                <span className="text-[rgb(var(--n-border))]">|</span>
                                <span className="text-xs">{t('dashboard.scopeThisFacility')}</span>
                                <span className="text-[rgb(var(--n-border))]">|</span>
                            </>
                        )}
                        <span className="tabular-nums">
                            {format(new Date(), 'dd MMMM yyyy, HH:mm', { locale: getDateLocale() })}
                        </span>
                    </p>
                </div>
                <div className="flex items-center gap-3">
                    <Button
                        data-tour="new-workorder"
                        variant="default"
                        size="lg"
                        leftIcon={<Plus size={18} />}
                        onClick={() => navigate('/work-orders?create=true')}
                    >
                        {t('dashboard.newWorkOrder')}
                    </Button>
                </div>
            </div>

            {/* ==========================================
               KPI STATS ROW — Sector-aware, facility-scoped (v7.4 A6)
               ========================================== */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCard
                    title={t('dashboard.upcomingIn30d')}
                    value={upcoming.filter((i: any) => (i.daysRemaining ?? 0) <= 30).length}
                    icon={<Calendar size={18} />}
                    iconColor="default"
                />
                <StatCard
                    title={activeWorkKpi.label}
                    value={activeWorkKpi.value}
                    trend={stats.activeWorkOrdersTrend ? { value: stats.activeWorkOrdersTrend, label: t('dashboard.vsLastWeek') } : undefined}
                    icon={<Wrench size={18} />}
                    iconColor="warning"
                />
                <StatCard
                    title={criticalKpi.label}
                    value={criticalKpi.value}
                    trend={Number(criticalKpi.value) > 0 ? { value: 1, label: t('dashboard.needsAttention') } : undefined}
                    icon={criticalKpi.icon}
                    iconColor={Number(criticalKpi.value) > 0 ? 'danger' : 'success'}
                />
                <StatCard
                    title={healthKpi.label}
                    value={healthKpi.value}
                    trend={stats.healthTrend ? { value: stats.healthTrend, label: t('dashboard.vsLastMonth') } : undefined}
                    icon={healthKpi.icon}
                    iconColor="success"
                />
            </div>

            {/* ==========================================
               MAIN CONTENT GRID (BENTO LAYOUT)
               ========================================== */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 auto-rows-fr">
                <SpotlightCard className="lg:col-span-2 flex flex-col">
                    <CardHeader
                        title={t('calendar.title', 'Calendar')}
                        icon={<Calendar size={18} className="text-[rgb(var(--n-accent))]" />}
                        action={
                            <Link to="/maintenance">
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    rightIcon={<ChevronRight size={16} />}
                                    className="text-[rgb(var(--n-accent))] hover:text-[rgb(var(--n-accent-light))]"
                                >
                                    {t('dashboard.fullCalendar')}
                                </Button>
                            </Link>
                        }
                    />
                    <CardContent className="flex-1 min-h-[280px]">
                        <DashboardCalendar upcoming={calendarUpcoming} overdue={calendarOverdue} />
                    </CardContent>
                </SpotlightCard>

                <Card variant="elevated" className="flex flex-col">
                    <CardHeader
                        title={t('dashboard.recentActivity')}
                        icon={<Clock size={16} className="text-[rgb(var(--n-muted))]" />}
                    />
                    <CardContent className="flex-1 overflow-y-auto max-h-[400px] p-3">
                        <LastActions actions={recentActions} />
                    </CardContent>
                </Card>
            </div>

            {/* ==========================================
               ACTION CENTER & CRITICAL STATUS
               ========================================== */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <Card variant="elevated" className="flex flex-col">
                    <CardHeader
                        title={t('dashboard.actionCenter')}
                        icon={<Inbox size={16} className="text-[rgb(var(--n-muted))]" />}
                        action={
                            unhandledActivities.length > 0 && (
                                <Badge variant="default" dot>
                                    {unhandledActivities.length} {t('dashboard.pending')}
                                </Badge>
                            )
                        }
                    />
                    <CardContent className="flex-1">
                        {unhandledActivities.length === 0 ? (
                            <div className="flex flex-col items-center justify-center py-12 text-center">
                                <div className="w-12 h-12 rounded-full bg-[rgb(var(--n-ok))]/10 flex items-center justify-center mb-3">
                                    <CheckCircle2 size={24} className="text-[rgb(var(--n-ok))]" />
                                </div>
                                <p className="text-sm font-medium text-[rgb(var(--n-text-0))]">
                                    {t('dashboard.inboxZero')}
                                </p>
                                <p className="text-xs text-[rgb(var(--n-muted))] mt-1">
                                    {t('dashboard.noPendingApprovals')}
                                </p>
                            </div>
                        ) : (
                            <div className="space-y-2">
                                {unhandledActivities.slice(0, 5).map((activity: any) => (
                                    <div
                                        key={activity.id}
                                        className="flex items-center justify-between p-3 rounded-lg bg-[rgb(var(--n-panel-alt))]/50 hover:bg-[rgb(var(--n-panel-alt))] transition-colors cursor-pointer group"
                                        onClick={() => navigate(`/work-orders/${activity.id}`)}
                                    >
                                        <div className="flex-1 min-w-0">
                                            <p className="text-sm font-medium text-[rgb(var(--n-text-0))] truncate">
                                                {activity.description}
                                            </p>
                                            <p className="text-xs text-[rgb(var(--n-muted))] mt-0.5">
                                                {activity.facility}
                                                {activity.date && (
                                                    <>
                                                        <span className="mx-1">·</span>
                                                        {formatDistanceToNow(new Date(activity.date), { addSuffix: true, locale: getDateLocale() })}
                                                    </>
                                                )}
                                            </p>
                                        </div>
                                        <StatusBadge status={activity.status} size="sm" />
                                    </div>
                                ))}
                            </div>
                        )}
                    </CardContent>
                </Card>

                <Card
                    variant="elevated"
                    className="flex flex-col"
                    accent={overdue.length > 0 ? 'danger' : 'default'}
                >
                    <CardHeader
                        title={overdue.length > 0 ? t('dashboard.criticalAttention') : t('dashboard.upcomingTasks')}
                        icon={
                            overdue.length > 0
                                ? <AlertTriangle size={16} className="text-[rgb(var(--n-crit))]" />
                                : <Clock size={16} className="text-[rgb(var(--n-muted))]" />
                        }
                    />
                    <CardContent className="flex-1">
                        {overdue.length > 0 ? (
                            <div className="space-y-2">
                                {overdue.slice(0, 5).map((item: any) => (
                                    <div
                                        key={item.id}
                                        className="flex items-center justify-between p-3 rounded-lg bg-[rgb(var(--n-crit))]/5 border border-[rgb(var(--n-crit))]/10 hover:bg-[rgb(var(--n-crit))]/10 transition-colors cursor-pointer"
                                        onClick={() => navigate('/maintenance')}
                                    >
                                        <div className="flex-1 min-w-0">
                                            <p className="text-sm font-medium text-[rgb(var(--n-text-0))] truncate">
                                                {item.name}
                                            </p>
                                            <p className="text-xs text-[rgb(var(--n-muted))] mt-0.5">
                                                {item.facility} · {item.system}
                                            </p>
                                        </div>
                                        <DaysBadge days={-item.daysOverdue} />
                                    </div>
                                ))}
                            </div>
                        ) : upcoming.length > 0 ? (
                            <div className="space-y-2">
                                {upcoming.slice(0, 5).map((item: any) => (
                                    <div
                                        key={item.id}
                                        className="flex items-center justify-between p-3 rounded-lg bg-[rgb(var(--n-panel-alt))]/50 hover:bg-[rgb(var(--n-panel-alt))] transition-colors cursor-pointer group"
                                        onClick={() => navigate('/maintenance')}
                                    >
                                        <div className="flex-1 min-w-0">
                                            <p className="text-sm font-medium text-[rgb(var(--n-text-0))] truncate">
                                                {item.name || item.title}
                                            </p>
                                            <p className="text-xs text-[rgb(var(--n-muted))] mt-0.5">
                                                {item.facility} · {item.system}
                                            </p>
                                        </div>
                                        <DaysBadge days={item.daysRemaining} />
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <div className="flex flex-col items-center justify-center py-12 text-center">
                                <div className="w-12 h-12 rounded-full bg-[rgb(var(--n-accent))]/10 flex items-center justify-center mb-3">
                                    <ClipboardList size={24} className="text-[rgb(var(--n-accent))]" />
                                </div>
                                <p className="text-sm font-medium text-[rgb(var(--n-text-0))]">
                                    {t('dashboard.allClear')}
                                </p>
                                <p className="text-xs text-[rgb(var(--n-muted))] mt-1">
                                    {t('dashboard.noUpcomingOrOverdue')}
                                </p>
                            </div>
                        )}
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
                            'certs-expiring': { count: stats.expiringCerts ?? 0 },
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
            <div className="space-y-4">
                <h2 className="text-lg font-semibold text-[rgb(var(--n-text-0))]">
                    {t('dashboard.predictive.sectionTitle')}
                </h2>
                <Suspense fallback={<div className="h-64 skeleton rounded-card" />}>
                    <PredictiveWidgets />
                </Suspense>
            </div>
        </div>
    );
}
