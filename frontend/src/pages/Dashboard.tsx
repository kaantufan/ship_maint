import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { dashboardAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import {
    AlertTriangle,
    Calendar,
    ChevronRight,
    Clock,
    Plus,
    Inbox,
    ClipboardList,
    CheckCircle2
} from 'lucide-react';
import { formatDistanceToNow, format } from 'date-fns';
import { enUS } from 'date-fns/locale';
import { Link, useNavigate } from 'react-router-dom';
// UI Components
import GlassCard from '../components/ui/GlassCard';
import CustomTable, { Column } from '../components/ui/CustomTable';
import AnimatedButton from '../components/ui/AnimatedButton';

// Existing Components
import MaintenanceCalendar from '../components/MaintenanceCalendar';
import LastActions from '../components/LastActions';
import StatusBadge, { DaysBadge } from '../components/StatusBadge';

export default function Dashboard() {
    const navigate = useNavigate();
    const { t } = useTranslation();

    const { isLoading: statsLoading } = useQuery({
        queryKey: queryKeys.dashboard.stats(),
        queryFn: () => dashboardAPI.getStats(),
    });
    const { data: upcomingData } = useQuery({
        queryKey: queryKeys.dashboard.upcoming(),
        queryFn: () => dashboardAPI.getUpcoming(30),
    });
    const { data: overdueData } = useQuery({
        queryKey: queryKeys.dashboard.overdue(),
        queryFn: () => dashboardAPI.getOverdue(),
    });
    const { data: activityData } = useQuery({
        queryKey: queryKeys.dashboard.activity(),
        queryFn: () => dashboardAPI.getActivity(10),
    });
    const { data: recentActionsData } = useQuery({
        queryKey: queryKeys.dashboard.recentActions(),
        queryFn: () => dashboardAPI.getRecentActions(),
    });

    const recentActions = recentActionsData?.data || [];

    const upcoming = upcomingData?.data || [];
    const overdue = overdueData?.data || [];
    const activities = activityData?.data || [];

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

    /* ── Columns for Critical Status Table ── */
    const criticalColumns: Column<any>[] = [
        {
            header: 'Task',
            accessor: (row) => (
                <div className="flex flex-col">
                    <span className="font-semibold text-n-text">{row.name || row.title}</span>
                    <span className="text-[11px] text-n-muted">{row.facility} · {row.system}</span>
                </div>
            )
        },
        {
            header: 'Status',
            accessor: (row) => row.daysOverdue ? (
                <DaysBadge days={-row.daysOverdue} />
            ) : (
                <DaysBadge days={row.daysRemaining} />
            ),
            width: '120px'
        },
        {
            header: '',
            accessor: () => <ChevronRight size={16} className="text-n-muted group-hover:text-n-accent transition-colors ml-auto" />,
            width: '40px'
        }
    ];

    /* ── Columns for Action Center Table ── */
    const actionColumns: Column<any>[] = [
        {
            header: 'Update',
            accessor: (row) => (
                <div className="flex flex-col">
                    <span className="font-medium text-n-text">{row.description}</span>
                    <span className="text-[11px] text-n-muted mt-0.5">
                        {row.facility} · {row.date ? formatDistanceToNow(new Date(row.date), { addSuffix: true, locale: enUS }) : ''}
                    </span>
                </div>
            )
        },
        {
            header: 'State',
            accessor: (row) => <StatusBadge status={row.status} size="sm" />,
            width: '100px'
        }
    ];

    if (statsLoading) {
        return (
            <div className="space-y-6">
                <div className="h-8 w-48 skeleton" />
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                    <div className="h-80 skeleton rounded-3xl lg:col-span-2" />
                    <div className="h-80 skeleton rounded-3xl" />
                </div>
            </div>
        );
    }

    const unhandledActivities = useMemo(() => activities.filter((a: any) => a.status === 'PENDING' || a.status === 'REJECTED'), [activities]);

    return (
        <div className="space-y-8 animate-fade-in relative z-10">
            {/* ================================================================
               PAGE HEADER
               ================================================================ */}
            <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
                <div>
                    <h1 className="text-3xl font-light tracking-tight text-n-text mb-1">
                        {t('dashboard.fleetOverview')}
                    </h1>
                    <p className="text-sm text-n-text-sub flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-n-accent animate-pulse" />
                        {t('dashboard.liveTracking')}
                    </p>
                </div>
                <div className="flex items-center gap-4">
                    <span className="text-xs text-n-muted hidden sm:block">
                        {format(new Date(), 'dd MMMM yyyy, HH:mm', { locale: enUS })}
                    </span>
                    <AnimatedButton onClick={() => navigate('/work-orders')}>
                        <Plus size={16} />
                        {t('dashboard.newWorkOrder')}
                    </AnimatedButton>
                </div>
            </div>

            {/* ================================================================
               TOP ROW: HEALTH SCORE & CALENDAR
               ================================================================ */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

                {/* ── Last Actions (Timeline) ── */}
                <GlassCard className="flex flex-col p-1">
                    <div className="flex items-center justify-between p-5 border-b border-n-border/10">
                        <h3 className="text-sm font-semibold tracking-widest uppercase text-n-muted flex items-center gap-2">
                            <Clock size={16} /> {t('dashboard.recentActivity')}
                        </h3>
                    </div>
                    <div className="p-3 overflow-y-auto max-h-[400px]">
                        <LastActions actions={recentActions} />
                    </div>
                </GlassCard>

                {/* ── Smart Calendar ── */}
                <GlassCard className="lg:col-span-2 flex flex-col p-6">
                    <div className="flex items-center justify-between mb-4">
                        <h3 className="text-sm font-semibold tracking-widest uppercase text-n-muted flex items-center gap-2">
                            <Calendar size={16} /> {t('dashboard.schedule')}
                        </h3>
                        <Link to="/maintenance" className="text-xs font-semibold text-n-accent hover:text-n-text transition-colors flex items-center gap-1">
                            {t('dashboard.fullCalendar')} <ChevronRight size={14} />
                        </Link>
                    </div>
                    {/* The MaintenanceCalendar already has a dot indicator system implicitly through its events mapping */}
                    <div className="flex-1 min-h-[300px] relative -mx-2">
                        <MaintenanceCalendar upcoming={calendarUpcoming} overdue={calendarOverdue} />
                    </div>
                </GlassCard>
            </div>

            {/* ================================================================
               BOTTOM ROW: ACTION CENTER & CRITICAL STATUS
               ================================================================ */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">

                {/* ── Action Center (Inbox Style) ── */}
                <GlassCard className="flex flex-col p-1">
                    <div className="flex items-center justify-between p-5 border-b border-n-border/10">
                        <h3 className="text-sm font-semibold tracking-widest uppercase text-n-muted flex items-center gap-2">
                            <Inbox size={16} /> {t('dashboard.actionCenter')}
                        </h3>
                        {unhandledActivities.length > 0 && (
                            <span className="bg-n-accent text-white text-[10px] font-bold px-2 py-0.5 rounded-full">
                                {unhandledActivities.length} {t('dashboard.pending')}
                            </span>
                        )}
                    </div>

                    <div className="p-2">
                        {unhandledActivities.length === 0 ? (
                            <div className="flex flex-col items-center justify-center py-16 text-center">
                                <CheckCircle2 size={32} className="text-n-muted/30 mb-3" />
                                <p className="text-sm text-n-muted">{t('dashboard.inboxZero')}</p>
                                <p className="text-xs text-n-muted/50 mt-1">{t('dashboard.noPendingApprovals')}</p>
                            </div>
                        ) : (
                            <CustomTable
                                data={unhandledActivities.slice(0, 5)}
                                columns={actionColumns}
                                keyExtractor={(item) => item.id}
                            />
                        )}
                    </div>
                </GlassCard>

                {/* ── Critical Status (Delayed / Upcoming) ── */}
                <GlassCard className="flex flex-col p-1 py-0 px-0" warnAccent={overdue.length > 0}>
                    <div className="flex items-center justify-between p-5 border-b border-n-border/10">
                        <h3 className="text-sm font-semibold tracking-widest uppercase text-n-muted flex items-center gap-2">
                            {overdue.length > 0 ? (
                                <><AlertTriangle size={16} className="text-n-warn" /> {t('dashboard.criticalAttention')}</>
                            ) : (
                                <><Clock size={16} /> {t('dashboard.upcomingTasks')}</>
                            )}
                        </h3>
                    </div>

                    <div className="p-2">
                        {overdue.length > 0 ? (
                            <CustomTable
                                data={overdue.slice(0, 5)}
                                columns={criticalColumns}
                                keyExtractor={(item) => item.id}
                                onRowClick={() => navigate('/maintenance')}
                            />
                        ) : upcoming.length > 0 ? (
                            <CustomTable
                                data={upcoming.slice(0, 5)}
                                columns={criticalColumns}
                                keyExtractor={(item) => item.id}
                                onRowClick={() => navigate('/maintenance')}
                            />
                        ) : (
                            <div className="flex flex-col items-center justify-center py-16 text-center">
                                <ClipboardList size={32} className="text-n-muted/30 mb-3" />
                                <p className="text-sm text-n-muted">{t('dashboard.allClear')}</p>
                                <p className="text-xs text-n-muted/50 mt-1">{t('dashboard.noUpcomingOrOverdue')}</p>
                            </div>
                        )}
                    </div>
                </GlassCard>

            </div>
        </div>
    );
}
