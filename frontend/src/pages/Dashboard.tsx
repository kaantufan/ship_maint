import { useQuery } from '@tanstack/react-query';
import { dashboardAPI, certificatesAPI, surveysAPI, fleetAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { DashboardStats } from '../../../shared/types';
import {
    Building2,
    AlertTriangle,
    CheckCircle,
    Calendar,
    Activity,
    ChevronRight,
    Gauge,
    Award,
    ShieldCheck,
    Ship,
    Clock,
    ClipboardList,
    Plus,
} from 'lucide-react';
import { formatDistanceToNow, format } from 'date-fns';
import { enUS } from 'date-fns/locale';
import { Link, useNavigate } from 'react-router-dom';
import MaintenanceCalendar from '../components/MaintenanceCalendar';
import HintButton from '../components/HintButton';
import HealthScoreGauge from '../components/HealthScoreGauge';
import StatusBadge, { DaysBadge } from '../components/StatusBadge';
import { useTerminology } from '../hooks/useTerminology';
import {
    PieChart, Pie, Cell, ResponsiveContainer, Tooltip,
} from 'recharts';

const CHART_COLORS = {
    pending:  '#C38A2C',
    approved: '#2F7D6D',
    rejected: '#9E3D3D',
    overdue:  '#9E3D3D',
    upcoming: '#1C6FD4',
};

const statusLabels: Record<string, string> = {
    PENDING:  'Pending',
    APPROVED: 'Approved',
    REJECTED: 'Rejected',
};

/* ── Metric chip used in hero strip ── */
function HeroChip({ label, value, sub, icon: Icon, accent = false, warn = false }: {
    label: string;
    value: number | string;
    sub?: string;
    icon: any;
    accent?: boolean;
    warn?: boolean;
}) {
    return (
        <div className="flex flex-col min-w-0">
            <span className="text-[11px] font-semibold uppercase tracking-wider flex items-center gap-1.5 mb-1.5"
                  style={{ color: warn ? 'rgb(195,138,44)' : 'rgba(127,147,166,0.8)' }}>
                <Icon size={11} />
                {label}
            </span>
            <span
                className="text-2xl lg:text-3xl font-bold tabular-nums leading-none"
                style={{ color: warn && typeof value === 'number' && value > 0
                    ? 'rgb(195,138,44)'
                    : accent
                        ? '#5BADF7'
                        : '#EDF3F9' }}
            >
                {value}
            </span>
            {sub && (
                <span className="text-xs mt-1" style={{ color: 'rgba(127,147,166,0.65)' }}>{sub}</span>
            )}
        </div>
    );
}

export default function Dashboard() {
    const t = useTerminology();
    const navigate = useNavigate();

    const { data: statsData, isLoading: statsLoading } = useQuery({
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
    const { data: certSummaryData } = useQuery({
        queryKey: queryKeys.certificates.summary(),
        queryFn: () => certificatesAPI.getSummary(),
    });
    const { data: surveySummaryData } = useQuery({
        queryKey: queryKeys.surveys.summary(),
        queryFn: () => surveysAPI.getSummary(),
    });
    const { data: expiringCertsData } = useQuery({
        queryKey: queryKeys.certificates.expiring(),
        queryFn: () => certificatesAPI.getExpiring(90),
    });
    const { data: upcomingSurveysData } = useQuery({
        queryKey: queryKeys.surveys.upcoming(),
        queryFn: () => surveysAPI.getUpcoming(90),
    });
    const { data: fleetOverviewData } = useQuery({
        queryKey: queryKeys.fleet.overview(),
        queryFn: () => fleetAPI.getOverview(),
    });

    const fleetOverview = fleetOverviewData?.data || null;
    const certSummary = certSummaryData?.data || { total: 0, active: 0, expiringSoon: 0, expired: 0 };
    const surveySummary = surveySummaryData?.data || { total: 0, scheduled: 0, dueSoon: 0, overdue: 0, completed: 0 };
    const expiringCerts = expiringCertsData?.data || [];
    const upcomingSurveys = upcomingSurveysData?.data || [];

    const stats: DashboardStats = statsData?.data || {
        facilities: 0, parts: 0, upcomingMaintenance: 0,
        overdueMaintenance: 0, pendingApprovals: 0, lowStockItems: 0,
    };

    const upcoming = upcomingData?.data || [];
    const overdue = overdueData?.data || [];
    const activities = activityData?.data || [];

    const dueThisWeek = upcoming.filter((item: any) => item.daysRemaining <= 7).length;
    const scheduledMonth = upcoming.length;

    const totalScheduled = scheduledMonth + stats.pendingApprovals + (overdue.length > 0 ? overdue.length : 0);
    const completionPct = totalScheduled > 0
        ? Math.round(((totalScheduled - stats.overdueMaintenance - stats.pendingApprovals) / totalScheduled) * 100)
        : 100;

    const pieData = [
        { name: 'Pending', value: stats.pendingApprovals, color: CHART_COLORS.pending },
        { name: 'Overdue', value: stats.overdueMaintenance, color: CHART_COLORS.overdue },
        { name: 'Upcoming', value: upcoming.length, color: CHART_COLORS.upcoming },
    ].filter(d => d.value > 0);
    const totalMaintenance = pieData.reduce((sum, d) => sum + d.value, 0);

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

    /* ── Loading skeleton ── */
    if (statsLoading) {
        return (
            <div className="space-y-6">
                <div className="h-8 w-48 skeleton" />
                <div className="h-32 skeleton rounded-xl" />
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    <div className="h-80 skeleton rounded-xl" />
                    <div className="h-80 skeleton rounded-xl" />
                </div>
            </div>
        );
    }

    return (
        <div className="space-y-6">
            {/* ================================================================
               PAGE HEADER — Orchestration Center
               ================================================================ */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="page-title">Maintenance Overview</h1>
                        <HintButton hint="Displays upcoming scheduled maintenance tasks and active work orders. Overdue items are highlighted as readiness-impacting alerts. Readiness reflects completion ratio across scheduled tasks." />
                    </div>
                    <p className="page-subtitle">{t.facility} maintenance orchestration center</p>
                </div>
                <div className="flex items-center gap-3">
                    <span className="text-xs text-n-muted flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-n-ok animate-pulse inline-block" />
                        {format(new Date(), 'dd MMM yyyy, HH:mm', { locale: enUS })}
                    </span>
                    <button
                        onClick={() => navigate('/work-orders')}
                        className="btn-primary text-sm"
                    >
                        <Plus size={15} />
                        Create Work Order
                    </button>
                </div>
            </div>

            {/* ================================================================
               HERO ORCHESTRATION STRIP — Full-width command band
               ================================================================ */}
            <section
                className="relative rounded-xl overflow-hidden"
                style={{
                    background: 'rgb(var(--n-panel))',
                    border: '1px solid rgba(255,255,255,0.07)',
                    boxShadow: 'var(--n-shadow-panel)',
                }}
            >
                {/* Warm amber top glow */}
                <div
                    className="absolute inset-0 pointer-events-none"
                    style={{
                        background: 'radial-gradient(ellipse at 50% -20%, rgba(195, 138, 44, 0.07) 0%, transparent 65%)',
                    }}
                />

                <div className="relative px-6 py-6">
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-6 lg:gap-8">
                        <HeroChip
                            label="Due This Week"
                            value={dueThisWeek}
                            sub="next 7 days"
                            icon={Clock}
                            accent
                        />
                        <HeroChip
                            label="Scheduled"
                            value={scheduledMonth}
                            sub="next 30 days"
                            icon={Calendar}
                        />
                        <HeroChip
                            label="Pending Review"
                            value={stats.pendingApprovals}
                            sub="awaiting approval"
                            icon={ClipboardList}
                        />
                        <HeroChip
                            label={t.facilities}
                            value={stats.facilities}
                            sub="active"
                            icon={Building2}
                        />
                        <HeroChip
                            label="Overdue"
                            value={stats.overdueMaintenance}
                            sub={stats.overdueMaintenance > 0 ? 'requires attention' : 'all on schedule'}
                            icon={AlertTriangle}
                            warn={stats.overdueMaintenance > 0}
                        />
                    </div>
                </div>
            </section>

            {/* ================================================================
               OVERDUE ALERT LAYER — Amber accent, not red card
               ================================================================ */}
            {stats.overdueMaintenance > 0 && (
                <Link to="/maintenance" className="block group">
                    <div
                        className="relative flex items-center gap-4 px-5 py-4 rounded-xl overflow-hidden transition-all duration-220"
                        style={{
                            background: 'rgba(195, 138, 44, 0.06)',
                            border: '1px solid rgba(195, 138, 44, 0.18)',
                        }}
                        onMouseEnter={e => {
                            (e.currentTarget as HTMLDivElement).style.background = 'rgba(195, 138, 44, 0.09)';
                        }}
                        onMouseLeave={e => {
                            (e.currentTarget as HTMLDivElement).style.background = 'rgba(195, 138, 44, 0.06)';
                        }}
                    >
                        {/* Amber left accent glow */}
                        <div
                            className="absolute left-0 top-3 bottom-3 w-[3px] rounded-r-full"
                            style={{
                                background: 'linear-gradient(180deg, #E9B04A, rgb(195,138,44))',
                                boxShadow: '0 0 8px rgba(195,138,44,0.5)',
                            }}
                        />
                        <div className="pl-2 flex items-center gap-4 flex-1 min-w-0">
                            <AlertTriangle size={18} className="text-n-warn flex-shrink-0" />
                            <div className="flex-1 min-w-0">
                                <span className="text-sm font-semibold text-n-warn">{stats.overdueMaintenance} overdue</span>
                                <span className="text-sm text-n-text-sub ml-1.5">
                                    maintenance {stats.overdueMaintenance === 1 ? 'task requires' : 'tasks require'} attention
                                </span>
                                {overdue.slice(0, 3).length > 0 && (
                                    <span className="hidden sm:inline text-xs text-n-muted ml-2">
                                        — {overdue.slice(0, 3).map((o: any) => o.name).join(', ')}
                                        {overdue.length > 3 && ` +${overdue.length - 3} more`}
                                    </span>
                                )}
                            </div>
                        </div>
                        <span className="text-xs font-medium text-n-warn flex items-center gap-1 group-hover:gap-1.5 transition-all duration-180 flex-shrink-0">
                            View all <ChevronRight size={14} />
                        </span>
                    </div>
                </Link>
            )}

            {/* ================================================================
               MAIN CONTENT — Two balanced surfaces
               ================================================================ */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* ── Upcoming Maintenance Timeline ── */}
                <div
                    className="rounded-xl overflow-hidden"
                    style={{
                        background: 'rgb(var(--n-panel))',
                        border: '1px solid rgba(255,255,255,0.07)',
                        boxShadow: 'var(--n-shadow-panel)',
                    }}
                >
                    <div className="flex items-center justify-between px-5 py-4"
                         style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                        <div className="flex items-center gap-2.5">
                            <div className="icon-container icon-container-amber">
                                <Calendar size={16} className="text-n-warn" />
                            </div>
                            <h3 className="font-semibold text-n-text text-[15px]">Upcoming Maintenance</h3>
                            <HintButton hint="Lists scheduled tasks sorted by due date. Displays remaining days until execution deadline. Selecting an item opens the maintenance record." />
                            {upcoming.length > 0 && (
                                <span className="badge-info">{upcoming.length}</span>
                            )}
                        </div>
                        <Link to="/maintenance" className="link-arrow">
                            View All <ChevronRight size={13} />
                        </Link>
                    </div>
                    <div>
                        {upcoming.length === 0 ? (
                            <div className="flex flex-col items-center py-12">
                                <div className="p-3 rounded-xl mb-3" style={{ background: 'rgba(47,125,109,0.1)' }}>
                                    <Calendar size={24} className="text-n-ok" />
                                </div>
                                <p className="text-sm font-medium text-n-text">No scheduled maintenance</p>
                                <p className="text-xs text-n-muted mt-0.5">No maintenance planned for the next 30 days</p>
                            </div>
                        ) : (
                            upcoming.slice(0, 6).map((item: any, idx: number) => (
                                <div
                                    key={item.id}
                                    className="flex items-center gap-3 px-5 py-3.5 transition-colors duration-180"
                                    style={{ borderTop: idx === 0 ? 'none' : '1px solid rgba(255,255,255,0.05)' }}
                                    onMouseEnter={e => (e.currentTarget as HTMLDivElement).style.background = 'rgb(var(--n-panel-alt))'}
                                    onMouseLeave={e => (e.currentTarget as HTMLDivElement).style.background = 'transparent'}
                                >
                                    <div className={`w-[3px] h-8 rounded-full flex-shrink-0`}
                                         style={{
                                             background: item.daysRemaining <= 3
                                                 ? 'linear-gradient(180deg, #C06060, #9E3D3D)'
                                                 : item.daysRemaining <= 7
                                                     ? 'linear-gradient(180deg, #E9B04A, rgb(195,138,44))'
                                                     : 'linear-gradient(180deg, #5BADF7, #1C6FD4)',
                                             boxShadow: item.daysRemaining <= 7
                                                 ? '0 0 6px rgba(195,138,44,0.4)'
                                                 : '0 0 6px rgba(28,111,212,0.3)',
                                         }} />
                                    <div className="flex-1 min-w-0">
                                        <p className="text-sm font-medium text-n-text truncate">{item.title || item.name}</p>
                                        <p className="text-xs text-n-muted mt-0.5">{item.facility} · {item.system}</p>
                                    </div>
                                    <div className="flex flex-col items-end gap-1">
                                        <DaysBadge days={item.daysRemaining} />
                                        {item.runningHoursEnabled && item.hoursRemaining != null && (
                                            <DaysBadge days={item.hoursRemaining > 0 ? item.hoursRemaining : -Math.abs(item.hoursRemaining)} unit="hours" />
                                        )}
                                    </div>
                                </div>
                            ))
                        )}
                    </div>
                </div>

                {/* ── Right column: Status + Overdue ── */}
                <div className="space-y-5">
                    {/* Maintenance Status Donut */}
                    <div
                        className="rounded-xl p-5"
                        style={{
                            background: 'rgb(var(--n-panel))',
                            border: '1px solid rgba(255,255,255,0.07)',
                            boxShadow: 'var(--n-shadow-panel)',
                        }}
                    >
                        <h3 className="text-[15px] font-semibold text-n-text mb-0.5 flex items-center gap-2">
                            Maintenance Status
                            <HintButton hint="This chart shows the distribution of your active maintenance records by status: pending approvals, overdue, and upcoming maintenance at a glance." />
                        </h3>
                        <p className="text-xs text-n-muted mb-4">Distribution of active maintenance records</p>

                        {totalMaintenance === 0 ? (
                            <div className="flex items-center justify-center h-36">
                                <div className="text-center">
                                    <CheckCircle size={28} className="text-n-ok mx-auto mb-2" />
                                    <p className="text-sm text-n-muted">All maintenance up to date</p>
                                </div>
                            </div>
                        ) : (
                            <div className="flex items-center gap-6">
                                <div className="relative w-36 h-36 flex-shrink-0">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <PieChart>
                                            <Pie
                                                data={pieData}
                                                cx="50%" cy="50%"
                                                innerRadius={44} outerRadius={62}
                                                paddingAngle={3}
                                                dataKey="value"
                                                strokeWidth={0}
                                            >
                                                {pieData.map((entry, index) => (
                                                    <Cell key={index} fill={entry.color} />
                                                ))}
                                            </Pie>
                                            <Tooltip
                                                formatter={(value, name) => [value, name]}
                                                contentStyle={{
                                                    borderRadius: '10px',
                                                    border: '1px solid rgba(230,238,245,0.08)',
                                                    background: 'rgba(15,36,55,0.97)',
                                                    fontSize: '13px',
                                                    color: '#EDF3F9',
                                                    boxShadow: '0 16px 48px rgba(0,0,0,0.5)',
                                                    backdropFilter: 'blur(16px)',
                                                }}
                                                itemStyle={{ color: '#7F93A6' }}
                                                labelStyle={{ color: '#EDF3F9', fontWeight: 600 }}
                                            />
                                        </PieChart>
                                    </ResponsiveContainer>
                                    <div className="absolute inset-0 flex flex-col items-center justify-center">
                                        <span className="text-xl font-bold text-n-text tabular-nums">{totalMaintenance}</span>
                                        <span className="text-[10px] text-n-muted uppercase tracking-wider font-medium">Total</span>
                                    </div>
                                </div>
                                <div className="space-y-3 flex-1">
                                    {pieData.map((d) => (
                                        <div key={d.name} className="flex items-center justify-between">
                                            <div className="flex items-center gap-2">
                                                <div className="w-2 h-2 rounded-full" style={{ backgroundColor: d.color }} />
                                                <span className="text-sm text-n-text-sub">{d.name}</span>
                                            </div>
                                            <span className="text-sm font-semibold text-n-text tabular-nums">{d.value}</span>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Overdue Maintenance List */}
                    <div
                        className="rounded-xl overflow-hidden"
                        style={{
                            background: 'rgb(var(--n-panel))',
                            border: '1px solid rgba(255,255,255,0.07)',
                            boxShadow: 'var(--n-shadow-panel)',
                        }}
                    >
                        <div className="flex items-center justify-between px-5 py-4"
                             style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                            <div className="flex items-center gap-2.5">
                                <div className="icon-container icon-container-red">
                                    <AlertTriangle size={16} className="text-n-crit" />
                                </div>
                                <h3 className="font-semibold text-n-text text-[15px]">Overdue Maintenance</h3>
                                <HintButton hint="Lists maintenance items past their scheduled date. Risk increases as delay grows — prioritize intervention." />
                                {overdue.length > 0 && (
                                    <span className="badge-danger">{overdue.length}</span>
                                )}
                            </div>
                            <Link to="/maintenance" className="link-arrow">
                                View All <ChevronRight size={13} />
                            </Link>
                        </div>
                        <div>
                            {overdue.length === 0 ? (
                                <div className="flex flex-col items-center py-10">
                                    <div className="p-3 rounded-xl mb-3" style={{ background: 'rgba(47,125,109,0.1)' }}>
                                        <CheckCircle size={24} className="text-n-ok" />
                                    </div>
                                    <p className="text-sm font-medium text-n-text">No overdue maintenance</p>
                                    <p className="text-xs text-n-muted mt-0.5">All maintenance is on schedule</p>
                                </div>
                            ) : (
                                overdue.slice(0, 4).map((item: any, idx: number) => (
                                    <div
                                        key={item.id}
                                        className="flex items-center gap-3 px-5 py-3.5 transition-colors duration-180"
                                        style={{ borderTop: idx === 0 ? 'none' : '1px solid rgba(255,255,255,0.05)' }}
                                        onMouseEnter={e => (e.currentTarget as HTMLDivElement).style.background = 'rgb(var(--n-panel-alt))'}
                                        onMouseLeave={e => (e.currentTarget as HTMLDivElement).style.background = 'transparent'}
                                    >
                                        <div className="w-[3px] h-8 rounded-full flex-shrink-0"
                                             style={{
                                                 background: 'linear-gradient(180deg, #C06060, #9E3D3D)',
                                                 boxShadow: '0 0 6px rgba(158,61,61,0.4)',
                                             }} />
                                        <div className="flex-1 min-w-0">
                                            <p className="text-sm font-medium text-n-text truncate">{item.name}</p>
                                            <p className="text-xs text-n-muted mt-0.5">{item.facility} · {item.system}</p>
                                        </div>
                                        <div className="flex flex-col items-end gap-1">
                                            <DaysBadge days={-item.daysOverdue} />
                                            {item.runningHoursEnabled && item.hoursOverdue != null && (
                                                <DaysBadge days={-item.hoursOverdue} unit="hours" />
                                            )}
                                        </div>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                </div>
            </div>

            {/* ================================================================
               CALENDAR ENGINE — Planning surface
               ================================================================ */}
            <div className="relative">
                <div className="absolute top-4 right-4 z-10">
                    <HintButton hint="Displays scheduled tasks by date with workload density cues. Supports drill-down to daily task view." />
                </div>
                <MaintenanceCalendar upcoming={calendarUpcoming} overdue={calendarOverdue} />
            </div>

            {/* ================================================================
               FLEET OVERVIEW — Compact bar
               ================================================================ */}
            {fleetOverview && (
                <Link to="/fleet" className="block group">
                    <div
                        className="flex items-center gap-4 px-5 py-4 rounded-xl transition-all duration-220"
                        style={{
                            background: 'rgb(var(--n-panel))',
                            border: '1px solid rgba(255,255,255,0.07)',
                            boxShadow: 'var(--n-shadow-panel)',
                        }}
                        onMouseEnter={e => {
                            const el = e.currentTarget as HTMLDivElement;
                            el.style.transform = 'translateY(-1px)';
                            el.style.boxShadow = '0 8px 32px rgba(28,111,212,0.12), 0 4px 12px rgba(0,0,0,0.4)';
                        }}
                        onMouseLeave={e => {
                            const el = e.currentTarget as HTMLDivElement;
                            el.style.transform = 'translateY(0)';
                            el.style.boxShadow = 'var(--n-shadow-panel)';
                        }}
                    >
                        <div className="p-2.5 rounded-xl flex-shrink-0"
                             style={{ background: 'rgba(28,111,212,0.12)' }}>
                            <Ship className="w-5 h-5 text-[#5BADF7]" />
                        </div>
                        <div className="flex-1 min-w-0">
                            <h3 className="font-semibold text-n-text text-sm">Fleet Overview</h3>
                            <p className="text-xs text-n-muted mt-0.5">
                                {fleetOverview.totalFacilities} facilities · {fleetOverview.totalSystems} systems · {fleetOverview.totalParts} parts
                            </p>
                        </div>
                        <div className="flex items-center gap-4">
                            <HealthScoreGauge score={fleetOverview.overallHealth} size="sm" showLabel={false} />
                            <ChevronRight className="w-4 h-4 text-n-muted group-hover:text-[#5BADF7] transition-colors duration-180" />
                        </div>
                    </div>
                </Link>
            )}

            {/* ================================================================
               CERT/SURVEY ALERTS — Conditional secondary panels
               ================================================================ */}
            {(certSummary.expiringSoon > 0 || certSummary.expired > 0 || surveySummary.dueSoon > 0 || surveySummary.overdue > 0) && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    {/* Expiring Certificates */}
                    <div
                        className="rounded-xl overflow-hidden"
                        style={{
                            background: 'rgb(var(--n-panel))',
                            border: '1px solid rgba(255,255,255,0.07)',
                            boxShadow: 'var(--n-shadow-panel)',
                        }}
                    >
                        <div className="flex items-center justify-between px-5 py-4"
                             style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                            <div className="flex items-center gap-2.5">
                                <div className="icon-container icon-container-amber">
                                    <Award size={16} className="text-n-warn" />
                                </div>
                                <h3 className="font-semibold text-n-text text-[15px]">Expiring Certificates</h3>
                                {expiringCerts.length > 0 && (
                                    <span className="badge-warning">{expiringCerts.length}</span>
                                )}
                            </div>
                            <Link to="/certificates" className="link-arrow">
                                View All <ChevronRight size={13} />
                            </Link>
                        </div>
                        <div>
                            {expiringCerts.length === 0 ? (
                                <div className="flex flex-col items-center py-10">
                                    <div className="p-3 rounded-xl mb-3" style={{ background: 'rgba(47,125,109,0.1)' }}>
                                        <CheckCircle size={24} className="text-n-ok" />
                                    </div>
                                    <p className="text-sm font-medium text-n-text">No expiring certificates</p>
                                    <p className="text-xs text-n-muted mt-0.5">All certificates are up to date</p>
                                </div>
                            ) : (
                                expiringCerts.slice(0, 5).map((cert: any, idx: number) => {
                                    const days = Math.ceil((new Date(cert.expiryDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
                                    return (
                                        <div key={cert.id}
                                             className="flex items-center gap-3 px-5 py-3.5 transition-colors duration-180"
                                             style={{ borderTop: idx === 0 ? 'none' : '1px solid rgba(255,255,255,0.05)' }}
                                             onMouseEnter={e => (e.currentTarget as HTMLDivElement).style.background = 'rgb(var(--n-panel-alt))'}
                                             onMouseLeave={e => (e.currentTarget as HTMLDivElement).style.background = 'transparent'}
                                        >
                                            <div className="w-[3px] h-8 rounded-full flex-shrink-0"
                                                 style={{
                                                     background: days <= 0
                                                         ? 'linear-gradient(180deg, #C06060, #9E3D3D)'
                                                         : days <= 30
                                                             ? 'linear-gradient(180deg, #E9B04A, rgb(195,138,44))'
                                                             : 'linear-gradient(180deg, #5BADF7, #1C6FD4)',
                                                 }} />
                                            <div className="flex-1 min-w-0">
                                                <p className="text-sm font-medium text-n-text truncate">{cert.name}</p>
                                                <p className="text-xs text-n-muted mt-0.5">{cert.facility?.name} · {cert.issuingAuthority}</p>
                                            </div>
                                            <DaysBadge days={days <= 0 ? -Math.abs(days) : days} />
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    </div>

                    {/* Upcoming Surveys */}
                    <div
                        className="rounded-xl overflow-hidden"
                        style={{
                            background: 'rgb(var(--n-panel))',
                            border: '1px solid rgba(255,255,255,0.07)',
                            boxShadow: 'var(--n-shadow-panel)',
                        }}
                    >
                        <div className="flex items-center justify-between px-5 py-4"
                             style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                            <div className="flex items-center gap-2.5">
                                <div className="icon-container icon-container-cyan">
                                    <ShieldCheck size={16} className="text-[#5BADF7]" />
                                </div>
                                <h3 className="font-semibold text-n-text text-[15px]">Upcoming Surveys</h3>
                                {upcomingSurveys.length > 0 && (
                                    <span className="badge-info">{upcomingSurveys.length}</span>
                                )}
                            </div>
                            <Link to="/surveys" className="link-arrow">
                                View All <ChevronRight size={13} />
                            </Link>
                        </div>
                        <div>
                            {upcomingSurveys.length === 0 ? (
                                <div className="flex flex-col items-center py-10">
                                    <div className="p-3 rounded-xl mb-3" style={{ background: 'rgba(47,125,109,0.1)' }}>
                                        <CheckCircle size={24} className="text-n-ok" />
                                    </div>
                                    <p className="text-sm font-medium text-n-text">No upcoming surveys</p>
                                    <p className="text-xs text-n-muted mt-0.5">All surveys are scheduled</p>
                                </div>
                            ) : (
                                upcomingSurveys.slice(0, 5).map((survey: any, idx: number) => {
                                    const days = Math.ceil((new Date(survey.dueDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
                                    const typeLabels: Record<string, string> = { ANNUAL: 'Annual', INTERMEDIATE: 'Intermediate', SPECIAL: 'Special', BOTTOM: 'Bottom', CONTINUOUS: 'Continuous' };
                                    return (
                                        <div key={survey.id}
                                             className="flex items-center gap-3 px-5 py-3.5 transition-colors duration-180"
                                             style={{ borderTop: idx === 0 ? 'none' : '1px solid rgba(255,255,255,0.05)' }}
                                             onMouseEnter={e => (e.currentTarget as HTMLDivElement).style.background = 'rgb(var(--n-panel-alt))'}
                                             onMouseLeave={e => (e.currentTarget as HTMLDivElement).style.background = 'transparent'}
                                        >
                                            <div className="w-[3px] h-8 rounded-full flex-shrink-0"
                                                 style={{
                                                     background: days <= 0
                                                         ? 'linear-gradient(180deg, #C06060, #9E3D3D)'
                                                         : days <= 30
                                                             ? 'linear-gradient(180deg, #E9B04A, rgb(195,138,44))'
                                                             : 'linear-gradient(180deg, #5BADF7, #1C6FD4)',
                                                 }} />
                                            <div className="flex-1 min-w-0">
                                                <p className="text-sm font-medium text-n-text truncate">{typeLabels[survey.surveyType] || survey.surveyType}</p>
                                                <p className="text-xs text-n-muted mt-0.5">{survey.facility?.name} · {survey.classSociety}</p>
                                            </div>
                                            <DaysBadge days={days <= 0 ? -Math.abs(days) : days} />
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* ================================================================
               RECENT ACTIVITY — Timeline
               ================================================================ */}
            <div
                className="rounded-xl overflow-hidden"
                style={{
                    background: 'rgb(var(--n-panel))',
                    border: '1px solid rgba(255,255,255,0.07)',
                    boxShadow: 'var(--n-shadow-panel)',
                }}
            >
                <div className="flex items-center justify-between px-5 py-4"
                     style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                    <div className="flex items-center gap-2.5">
                        <div className="icon-container icon-container-cyan">
                            <Activity size={16} className="text-[#5BADF7]" />
                        </div>
                        <h3 className="font-semibold text-n-text text-[15px]">Recent Activity</h3>
                        <HintButton hint="Shows the most recent maintenance records in chronological order. Track the approval status and timing of each record." />
                    </div>
                </div>
                <div>
                    {activities.length === 0 ? (
                        <div className="flex flex-col items-center py-12">
                            <div className="p-3 rounded-xl mb-3" style={{ background: 'rgba(127,147,166,0.08)' }}>
                                <Activity size={24} className="text-n-muted" />
                            </div>
                            <p className="text-sm font-medium text-n-text">No activity yet</p>
                        </div>
                    ) : (
                        activities.map((a: any, index: number) => (
                            <div
                                key={a.id}
                                className="flex items-start gap-3 px-5 py-3.5 transition-colors duration-180"
                                style={{ borderTop: index === 0 ? 'none' : '1px solid rgba(255,255,255,0.05)' }}
                                onMouseEnter={e => (e.currentTarget as HTMLDivElement).style.background = 'rgb(var(--n-panel-alt))'}
                                onMouseLeave={e => (e.currentTarget as HTMLDivElement).style.background = 'transparent'}
                            >
                                <div className="flex flex-col items-center flex-shrink-0 pt-1">
                                    <div className={`w-2 h-2 rounded-full ring-2 ${
                                        a.status === 'APPROVED' ? 'bg-n-ok ring-n-ok/20' :
                                        a.status === 'PENDING'  ? 'bg-n-warn ring-n-warn/20' :
                                        a.status === 'REJECTED' ? 'bg-n-crit ring-n-crit/20' : 'bg-n-muted ring-n-muted/20'
                                    }`} />
                                    {index < activities.length - 1 && (
                                        <div className="w-px flex-1 mt-1.5" style={{ background: 'rgba(230,238,245,0.06)', minHeight: '16px' }} />
                                    )}
                                </div>
                                <div className="flex-1 min-w-0 pb-1">
                                    <div className="flex items-center gap-2">
                                        <p className="text-sm text-n-text truncate flex-1">{a.description}</p>
                                        <StatusBadge status={a.status} size="sm" />
                                    </div>
                                    <div className="flex items-center gap-2 mt-1">
                                        <span className="text-xs text-n-muted">{a.facility}</span>
                                        <span className="text-n-muted opacity-40">·</span>
                                        <span className="text-xs text-n-muted">
                                            {a.date && formatDistanceToNow(new Date(a.date), { addSuffix: true, locale: enUS })}
                                        </span>
                                    </div>
                                </div>
                            </div>
                        ))
                    )}
                </div>
            </div>
        </div>
    );
}
