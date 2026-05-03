import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { dashboardAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import PersonalAssistant from '../components/PersonalAssistant';
import { useFacilityStore } from '../store/facilityStore';
import {
    Warning as AlertTriangle,
    CaretRight as ChevronRight,
    Clock,
    Plus,
    Tray as Inbox,
    ClipboardText as ClipboardList,
    CheckCircle as CheckCircle2,
    Boat as Ship,
    Wrench,
    Pulse as Activity,
    Lightning as Zap,
    Calendar,
} from '@phosphor-icons/react';
import { formatDistanceToNow, format } from 'date-fns';
import { enUS } from 'date-fns/locale';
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
import MaintenanceCalendar from '../components/MaintenanceCalendar';
import LastActions from '../components/LastActions';
import StatusBadge, { DaysBadge } from '../components/StatusBadge';
import QuickActionsBar from "../components/QuickActionsBar";
import SetupChecklist from "../components/SetupChecklist";

// ============================================
// DASHBOARD V2.0 - Ultra Premium Dense Layout
// ============================================

export default function Dashboard() {
    const navigate = useNavigate();
    const { t } = useTranslation();
    const currentFacility = useFacilityStore((s) => s.currentFacility);

    const facilityId = currentFacility?.id;

    const { data: statsData, isLoading: statsLoading } = useQuery({
        queryKey: queryKeys.dashboard.stats(facilityId),
        queryFn: () => dashboardAPI.getStats(facilityId),
    });
    const { data: upcomingData } = useQuery({
        queryKey: queryKeys.dashboard.upcoming(facilityId),
        queryFn: () => dashboardAPI.getUpcoming(30, facilityId),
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
    const upcoming = upcomingData?.data || [];
    const overdue = overdueData?.data || [];
    const activities = activityData?.data || [];
    const stats = statsData?.data || {};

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
                        <div key={i} className="h-28 skeleton rounded-xl" />
                    ))}
                </div>
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                    <div className="h-96 skeleton rounded-xl lg:col-span-2" />
                    <div className="h-96 skeleton rounded-xl" />
                </div>
            </div>
        );
    }

    return (
        <div className="space-y-8 animate-fade-in">
            {/* V6: Personal Assistant Greeting (first visit of session) */}
            <PersonalAssistant />
            <QuickActionsBar />
            <SetupChecklist facilityCount={1} personnelCount={0} partsCount={0} workOrderCount={0} slaCount={0} />

            {/* ==========================================
               PAGE HEADER - Premium Style
               ========================================== */}
            <div data-tour="dashboard-header" className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
                <div className="space-y-1">
                    <div className="flex items-center gap-3">
                        <h1 className="text-4xl font-bold tracking-tight text-[rgb(var(--n-text-0))]">
                            {t('dashboard.fleetOverview')}
                        </h1>
                        <Badge variant="outline" dot dotPosition="left" className="hidden sm:flex">
                            {t('dashboard.liveTracking')}
                        </Badge>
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
                            </>
                        )}
                        <span className="flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full bg-[rgb(var(--n-ok))] animate-pulse" />
                            {t('dashboard.liveConnection')}
                        </span>
                        <span className="text-[rgb(var(--n-border))]">|</span>
                        <span className="tabular-nums">
                            {format(new Date(), 'dd MMMM yyyy, HH:mm', { locale: enUS })}
                        </span>
                    </p>
                </div>
                <div className="flex items-center gap-3">
                    <Button
                        data-tour="new-workorder"
                        variant="premium"
                        size="lg"
                        glow
                        leftIcon={<Plus size={18} />}
                        onClick={() => navigate('/work-orders')}
                        className="shadow-[0_0_20px_rgba(34,211,238,0.2)]"
                    >
                        {t('dashboard.newWorkOrder')}
                    </Button>
                </div>
            </div>

            {/* ==========================================
               KPI STATS ROW
               ========================================== */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCard
                    title={t('dashboard.totalVessels')}
                    value={stats.totalVessels || 0}
                    trend={{ value: 8, label: t('dashboard.vsLastMonth') }}
                    icon={<Ship size={18} />}
                    iconColor="default"
                />
                <StatCard
                    title={t('dashboard.activeWorkOrders')}
                    value={stats.activeWorkOrders || 0}
                    trend={{ value: -3, label: t('dashboard.vsLastWeek') }}
                    icon={<Wrench size={18} />}
                    iconColor="warning"
                />
                <StatCard
                    title={t('dashboard.criticalAlerts')}
                    value={stats.criticalAlerts || overdue.length}
                    trend={{ value: overdue.length > 0 ? 1 : 0, label: t('dashboard.needsAttention') }}
                    icon={<AlertTriangle size={18} />}
                    iconColor={overdue.length > 0 ? 'danger' : 'success'}
                />
                <StatCard
                    title={t('dashboard.fleetHealth')}
                    value={`${stats.fleetHealth || 94}%`}
                    trend={{ value: 2.1, label: t('dashboard.vsLastMonth') }}
                    icon={<Activity size={18} />}
                    iconColor="success"
                />
            </div>

            {/* ==========================================
               MAIN CONTENT GRID (BENTO LAYOUT)
               ========================================== */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 auto-rows-fr">
                
                {/* ── Fleet Health & Calendar ── */}
                <SpotlightCard className="lg:col-span-2 flex flex-col">
                    <CardHeader
                        title={t('dashboard.schedule')}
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
                    <CardContent className="flex-1 min-h-[320px]">
                        <MaintenanceCalendar upcoming={calendarUpcoming} overdue={calendarOverdue} />
                    </CardContent>
                </SpotlightCard>

                {/* ── Recent Activity Timeline ── */}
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
                
                {/* ── Action Center ── */}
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
                                                        {formatDistanceToNow(new Date(activity.date), { addSuffix: true, locale: enUS })}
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

                {/* ── Critical Status ── */}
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
               QUICK ACTIONS BAR - Premium Style
               ========================================== */}
            <div className="flex flex-wrap items-center gap-2 pt-4 border-t border-[rgb(var(--n-border))]/30">
                <span className="text-xs font-semibold text-[rgb(var(--n-muted))] uppercase tracking-wider mr-2">
                    {t('dashboard.quickActions')}
                </span>
                <Button 
                    variant="secondary" 
                    size="sm" 
                    leftIcon={<Ship size={14} />}
                    onClick={() => navigate('/fleet')}
                    className="rounded-full"
                >
                    {t('nav.fleet')}
                </Button>
                <Button 
                    variant="secondary" 
                    size="sm" 
                    leftIcon={<Wrench size={14} />}
                    onClick={() => navigate('/maintenance')}
                    className="rounded-full"
                >
                    {t('nav.maintenance')}
                </Button>
                <Button 
                    variant="secondary" 
                    size="sm" 
                    leftIcon={<Zap size={14} />}
                    onClick={() => navigate('/inventory')}
                    className="rounded-full"
                >
                    {t('nav.inventory')}
                </Button>
            </div>
        </div>
    );
}
