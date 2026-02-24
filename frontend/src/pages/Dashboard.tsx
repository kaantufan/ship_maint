import { useQuery } from '@tanstack/react-query';
import { dashboardAPI, fleetAPI } from '../services/api';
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
import { useTerminology } from '../hooks/useTerminology';

// UI Components
import GlassCard from '../components/ui/GlassCard';
import CustomTable, { Column } from '../components/ui/CustomTable';
import AnimatedButton from '../components/ui/AnimatedButton';

// Existing Components
import MaintenanceCalendar from '../components/MaintenanceCalendar';
import HealthScoreGauge from '../components/HealthScoreGauge';
import StatusBadge, { DaysBadge } from '../components/StatusBadge';

export default function Dashboard() {
    const t = useTerminology();
    const navigate = useNavigate();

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
    const { data: fleetOverviewData } = useQuery({
        queryKey: queryKeys.fleet.overview(),
        queryFn: () => fleetAPI.getOverview(),
    });

    const fleetOverview = fleetOverviewData?.data || null;

    const upcoming = upcomingData?.data || [];
    const overdue = overdueData?.data || [];
    const activities = activityData?.data || [];

    const calendarUpcoming = upcoming.map((item: any) => ({
        id: item.id, title: item.title || item.name, date: item.date,
        facility: item.facility, system: item.system, type: 'upcoming' as const,
        daysRemaining: item.daysRemaining,
    }));
    const calendarOverdue = overdue.map((item: any) => ({
        id: item.id, title: item.name, date: item.dueDate,
        facility: item.facility, system: item.system, type: 'overdue' as const,
        daysOverdue: item.daysOverdue,
    }));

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

    const unhandledActivities = activities.filter((a: any) => a.status === 'PENDING' || a.status === 'REJECTED');

    return (
        <div className="space-y-8 animate-fade-in relative z-10">
            {/* ================================================================
               PAGE HEADER
               ================================================================ */}
            <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
                <div>
                    <h1 className="text-3xl font-light tracking-tight text-n-text mb-1">
                        Fleet <strong className="font-bold">Overview</strong>
                    </h1>
                    <p className="text-sm text-n-text-sub flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-n-accent animate-pulse" />
                        Live tracking & analytics
                    </p>
                </div>
                <div className="flex items-center gap-4">
                    <span className="text-xs text-n-muted hidden sm:block">
                        {format(new Date(), 'dd MMMM yyyy, HH:mm', { locale: enUS })}
                    </span>
                    <AnimatedButton onClick={() => navigate('/work-orders')}>
                        <Plus size={16} />
                        New Work Order
                    </AnimatedButton>
                </div>
            </div>

            {/* ================================================================
               TOP ROW: HEALTH SCORE & CALENDAR
               ================================================================ */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

                {/* ── Health Score (Sağlık Skoru) ── */}
                <GlassCard className="flex flex-col items-center justify-center py-8 text-center relative overflow-hidden">
                    {/* Soft background glow */}
                    <div className="absolute inset-0 bg-radial-gradient from-n-accent/10 to-transparent opacity-50 pointer-events-none" />

                    <h3 className="text-sm font-semibold tracking-widest uppercase text-n-muted mb-6">
                        System Health
                    </h3>

                    <div className="relative z-10 scale-125 mb-4">
                        <HealthScoreGauge score={fleetOverview?.overallHealth || 100} size="lg" />
                    </div>

                    <div className="mt-4 z-10">
                        <p className="text-2xl font-bold text-n-text tabular-nums">
                            {fleetOverview?.totalFacilities || 0}
                        </p>
                        <p className="text-xs text-n-muted uppercase tracking-wider">Active {t.facilities}</p>
                    </div>
                </GlassCard>

                {/* ── Smart Calendar ── */}
                <GlassCard className="lg:col-span-2 flex flex-col p-6">
                    <div className="flex items-center justify-between mb-4">
                        <h3 className="text-sm font-semibold tracking-widest uppercase text-n-muted flex items-center gap-2">
                            <Calendar size={16} /> Schedule
                        </h3>
                        <Link to="/maintenance" className="text-xs font-semibold text-n-accent hover:text-white transition-colors flex items-center gap-1">
                            Full Calendar <ChevronRight size={14} />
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
                            <Inbox size={16} /> Action Center
                        </h3>
                        {unhandledActivities.length > 0 && (
                            <span className="bg-n-accent text-white text-[10px] font-bold px-2 py-0.5 rounded-full">
                                {unhandledActivities.length} PENDING
                            </span>
                        )}
                    </div>

                    <div className="p-2">
                        {unhandledActivities.length === 0 ? (
                            <div className="flex flex-col items-center justify-center py-16 text-center">
                                <CheckCircle2 size={32} className="text-n-muted/30 mb-3" />
                                <p className="text-sm text-n-muted">Inbox zero.</p>
                                <p className="text-xs text-n-muted/50 mt-1">No pending approvals or requests.</p>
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
                                <><AlertTriangle size={16} className="text-n-warn" /> Critical Attention</>
                            ) : (
                                <><Clock size={16} /> Upcoming Tasks</>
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
                                <p className="text-sm text-n-muted">All clear.</p>
                                <p className="text-xs text-n-muted/50 mt-1">No upcoming or overdue tasks.</p>
                            </div>
                        )}
                    </div>
                </GlassCard>

            </div>
        </div>
    );
}
