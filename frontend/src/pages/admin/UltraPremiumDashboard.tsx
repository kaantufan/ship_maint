import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { format, formatDistanceToNow } from 'date-fns';
import type { Locale } from 'date-fns';
import {
    Pulse as Activity,
    ArrowClockwise,
    ChartLineUp,
    CheckCircle,
    Clock,
    Database,
    DownloadSimple,
    Pulse,
    ShieldCheck,
    UsersThree,
    Warning,
    Wrench,
} from '@phosphor-icons/react';
import { analyticsAPI } from '../../services/adminApi';
import { Button } from '../../components/ui/button';
import { getDateLocale } from '../../lib/dateLocale';
import AdminOperatorSignals from './AdminOperatorSignals';

type Period = '7d' | '30d' | '90d';

// The analytics API allows 60 requests per 15 minutes per IP; one open landing page must stay
// under half of that (about 2 a minute): 5 reads on load, then overview and health every 3
// minutes, activity every 2 minutes, trends only when 5 minutes stale. TanStack Query does not
// run refetchInterval while the tab is hidden (refetchIntervalInBackground is false).
const SLOW_POLL_MS = 180_000;
const ACTIVITY_POLL_MS = 120_000;
const TREND_STALE_MS = 300_000;

interface OverviewData {
    totalUsers: number;
    activeUsers24h: number;
    totalTenants: number;
    totalWorks: number;
    worksThisMonth: number;
    userTrend?: number;
    workTrend?: number;
}

interface SeriesPoint {
    date: string;
    count: number;
}

interface UsersAnalytics {
    dailyActive?: SeriesPoint[];
    monthlyActive?: SeriesPoint[];
    newUsers?: SeriesPoint[];
}

interface WorksAnalytics {
    creationTrend?: SeriesPoint[];
    completionTrend?: SeriesPoint[];
    statusDistribution?: Array<{ status: string; count: number }>;
}

interface ActivityLog {
    id: string;
    action: string;
    description: string;
    timestamp?: string;
    createdAt?: string;
    user?: { name?: string; email?: string };
    tenant?: { name?: string };
}

interface SystemHealth {
    status?: 'healthy' | 'degraded' | 'unhealthy';
    generatedAt?: string;
    checks?: {
        database?: { latencyMs?: number; status?: string };
        process?: { uptimeSec?: number; memoryUsedMb?: number; memoryHeapMb?: number };
        security?: { failedLogins24h?: number; accountsLockedNow?: number };
    };
    rowCounts?: { companies?: number; users?: number; workOrders?: number; embeddings?: number; aiLogs24h?: number };
}

function Panel({ children, className = '' }: { children: React.ReactNode; className?: string }) {
    return <section className={`card ${className}`}>{children}</section>;
}

function PanelHeader({ title, description, action }: { title: string; description?: string; action?: React.ReactNode }) {
    return (
        <div className="flex items-start justify-between gap-4 border-b border-n-border px-5 py-4">
            <div className="min-w-0">
                <h2 className="text-sm font-semibold text-n-text">{title}</h2>
                {description && <p className="mt-1 text-xs text-n-muted">{description}</p>}
            </div>
            {action}
        </div>
    );
}

function Skeleton({ className = '' }: { className?: string }) {
    return <div className={`skeleton ${className}`} aria-hidden="true" />;
}

function Metric({ label, value, detail, icon: Icon, tone = 'accent', loading = false }: {
    label: string;
    value: number;
    detail: string;
    icon: typeof UsersThree;
    tone?: 'accent' | 'ok' | 'warn' | 'crit';
    loading?: boolean;
}) {
    const toneClass = {
        accent: 'text-n-accent bg-n-accent/10 border-n-accent/20',
        ok: 'text-n-ok bg-n-ok/10 border-n-ok/20',
        warn: 'text-n-warn bg-n-warn/10 border-n-warn/20',
        crit: 'text-n-crit bg-n-crit/10 border-n-crit/20',
    }[tone];
    return (
        <div className="card p-5">
            <div className="flex items-start justify-between gap-4">
                <div>
                    <p className="label">{label}</p>
                    {loading ? <Skeleton className="mt-3 h-9 w-24" /> : <p className="mt-2 text-3xl font-semibold tabular-nums text-n-text">{value.toLocaleString()}</p>}
                    {!loading && <p className="mt-2 text-xs text-n-muted">{detail}</p>}
                </div>
                <span className={`flex h-9 w-9 items-center justify-center rounded-btn border ${toneClass}`}><Icon size={18} aria-hidden="true" /></span>
            </div>
        </div>
    );
}

function EmptyState({ message }: { message: string }) {
    return <div className="flex min-h-[180px] items-center justify-center px-5 text-center text-sm text-n-muted">{message}</div>;
}

function parseDate(value: string | undefined): Date | null {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

function relativeDate(value: string | undefined, locale: Locale, fallback: string): string {
    const date = parseDate(value);
    return date ? formatDistanceToNow(date, { addSuffix: true, locale }) : fallback;
}

function TrendBars({ points, tone = 'accent', label, locale }: { points: SeriesPoint[]; tone?: 'accent' | 'ok'; label: string; locale: Locale }) {
    const descriptionId = useId();
    const validPoints = points.filter((point) => parseDate(point.date));
    if (!validPoints.length) return null;
    const max = Math.max(...validPoints.map((point) => point.count), 1);
    const description = validPoints.map((point) => `${format(parseDate(point.date)!, 'PP', { locale })}: ${point.count}`).join('; ');
    return (
        <div role="img" aria-label={label} aria-describedby={descriptionId} className="flex h-[180px] items-end gap-1.5 px-5 py-5">
            <span id={descriptionId} className="sr-only">{description}</span>
            {validPoints.map((point) => (
                <div key={point.date} className="group flex h-full flex-1 flex-col justify-end gap-2">
                    <div className="relative flex-1">
                        <div
                            className={`absolute bottom-0 w-full rounded-t-sm ${tone === 'ok' ? 'bg-n-ok/70' : 'bg-n-accent/75'} transition-[height] duration-300 group-hover:bg-n-accent`}
                            style={{ height: `${Math.max(4, (point.count / max) * 100)}%` }}
                            title={`${format(parseDate(point.date)!, 'PP', { locale })}: ${point.count}`}
                        />
                    </div>
                    <span className="truncate text-center text-[9px] text-n-muted">{format(parseDate(point.date)!, 'dd MMM', { locale })}</span>
                </div>
            ))}
        </div>
    );
}

function statusTone(status: string) {
    const normalized = status.toLowerCase();
    if (normalized.includes('complete') || normalized.includes('approve')) return 'badge-success';
    if (normalized.includes('pending') || normalized.includes('hold')) return 'badge-warning';
    if (normalized.includes('cancel') || normalized.includes('critical')) return 'badge-danger';
    return 'badge-info';
}

function statusLabel(status: string, t: (key: string) => string) {
    const labels: Record<string, string> = {
        open: t('workOrders.open'),
        in_progress: t('workOrders.inProgress'),
        completed: t('workOrders.completed'),
        cancelled: t('workOrders.cancelled'),
        overdue: t('workOrders.overdue'),
        pending: t('personnel.pending'),
    };
    return labels[status.toLowerCase()] || t('common.action');
}

function activityLabel(action: string, t: (key: string) => string) {
    const labels: Record<string, string> = {
        TENANT_CREATE: t('admin.tenants.create.title'),
        TENANT_UPDATE: t('common.update'),
        TENANT_SUSPEND: t('admin.tenants.suspend'),
        TENANT_ACTIVATE: t('admin.tenants.activate'),
        IMPERSONATE: t('admin.tenants.detail.impersonate'),
        USER_CREATE: t('admin.users.createDialog.title'),
        USER_UPDATE: t('common.update'),
    };
    return labels[action] || t('common.action');
}

function periodLabel(period: Period, t: (key: string) => string) {
    return `${period.replace('d', '')} ${t('common.days')}`;
}

export default function UltraPremiumDashboard() {
    const { t } = useTranslation();
    const dateLocale = getDateLocale();
    const [period, setPeriod] = useState<Period>('30d');
    const overviewQuery = useQuery<OverviewData>({
        queryKey: ['admin', 'overview'],
        queryFn: () => analyticsAPI.getOverview(),
        refetchInterval: SLOW_POLL_MS,
        staleTime: SLOW_POLL_MS,
    });
    const usersQuery = useQuery<UsersAnalytics>({
        queryKey: ['admin', 'users', period],
        queryFn: () => analyticsAPI.getUsers(period),
        staleTime: TREND_STALE_MS,
    });
    const worksQuery = useQuery<WorksAnalytics>({
        queryKey: ['admin', 'works', period],
        queryFn: () => analyticsAPI.getWorks(period),
        staleTime: TREND_STALE_MS,
    });
    const logsQuery = useQuery<unknown>({
        queryKey: ['admin', 'logs'],
        queryFn: () => analyticsAPI.getActivityLogs({ limit: 8 }),
        refetchInterval: ACTIVITY_POLL_MS,
        staleTime: ACTIVITY_POLL_MS,
    });
    const healthQuery = useQuery<SystemHealth>({
        queryKey: ['admin', 'system-health'],
        queryFn: () => analyticsAPI.getSystemHealth(),
        refetchInterval: SLOW_POLL_MS,
        staleTime: SLOW_POLL_MS,
    });

    const overview = overviewQuery.data;
    const users = usersQuery.data;
    const works = worksQuery.data;
    const health = healthQuery.data;
    const logs = useMemo(() => {
        const raw = logsQuery.data as { data?: { logs?: ActivityLog[] }; logs?: ActivityLog[] } | undefined;
        const response = raw && 'data' in raw && raw.data ? raw.data : raw;
        return (response?.logs || []).map((log) => ({
            ...log,
            // The analytics API returns Prisma's createdAt field. Keep
            // timestamp as a compatibility alias for older payloads.
            timestamp: log.timestamp || log.createdAt,
        }));
    }, [logsQuery.data]);
    const activityPoints = useMemo(() => (users?.dailyActive || []).slice(-14), [users]);
    const workPoints = useMemo(() => (works?.creationTrend || []).slice(-14), [works]);
    const statusDistribution = works?.statusDistribution || [];
    const totalStatuses = Math.max(statusDistribution.reduce((sum, item) => sum + item.count, 0), 1);
    const hasError = overviewQuery.isError || usersQuery.isError || worksQuery.isError || logsQuery.isError || healthQuery.isError;
    const retry = () => {
        void overviewQuery.refetch();
        void usersQuery.refetch();
        void worksQuery.refetch();
        void logsQuery.refetch();
        void healthQuery.refetch();
    };

    const exportSnapshot = () => {
        const blob = new Blob([JSON.stringify({ generatedAt: new Date().toISOString(), period, overview, users, works, health, logs }, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `neryth-platform-${period}-${format(new Date(), 'yyyy-MM-dd')}.json`;
        anchor.click();
        URL.revokeObjectURL(url);
    };

    return (
        <div className="space-y-6">
            <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
                <div>
                    <p className="nav-section mb-2">{t('admin.login.title')}</p>
                    <h1 className="text-2xl font-semibold tracking-tight text-n-text sm:text-3xl">{t('admin.dashboard.title')}</h1>
                    <p className="mt-1 max-w-2xl text-sm text-n-muted">{t('admin.dashboard.subtitle')}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <div className="flex rounded-btn border border-n-border bg-n-panel p-1" role="group" aria-label={t('admin.dashboard.title')}>
                        {(['7d', '30d', '90d'] as Period[]).map((value) => (
                            <Button key={value} type="button" size="sm" variant={period === value ? 'default' : 'ghost'} className="h-9 px-3 text-xs" onClick={() => setPeriod(value)} aria-pressed={period === value}>{periodLabel(value, t)}</Button>
                        ))}
                    </div>
                    <Button variant="outline" size="icon" onClick={retry} aria-label={t('common.refresh')}><ArrowClockwise size={17} aria-hidden="true" /></Button>
                    <Button variant="outline" size="sm" leftIcon={<DownloadSimple size={16} />} onClick={exportSnapshot}>{t('admin.dashboard.exportJson')}</Button>
                </div>
            </div>

            <AdminOperatorSignals />

            {hasError && (
                <div className="flex flex-col gap-3 rounded-card border border-n-crit/30 bg-n-crit/10 px-4 py-3 text-sm text-n-crit sm:flex-row sm:items-center sm:justify-between" role="alert">
                    <span>{t('admin.dashboard.loadError')}</span>
                    <Button variant="outline" size="sm" onClick={retry}>{t('common.retry')}</Button>
                </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <Metric label={t('admin.dashboard.totalUsers')} value={overview?.totalUsers || 0} detail={t('admin.dashboard.activeNowDesc')} icon={UsersThree} loading={overviewQuery.isLoading} />
                <Metric label={t('admin.dashboard.activeNow')} value={overview?.activeUsers24h || 0} detail={t('admin.dashboard.liveLower')} icon={Pulse} tone="ok" loading={overviewQuery.isLoading} />
                <Metric label={t('admin.nav.tenants')} value={overview?.totalTenants || 0} detail={t('admin.dashboard.topCompaniesDesc')} icon={Database} tone="accent" loading={overviewQuery.isLoading} />
                <Metric label={t('admin.dashboard.worksThisMonth')} value={overview?.worksThisMonth || 0} detail={t('admin.dashboard.worksThisMonthDesc')} icon={Wrench} tone="warn" loading={overviewQuery.isLoading} />
            </div>

            <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(320px,0.6fr)]">
                <Panel>
                    <PanelHeader title={t('admin.dashboard.userActivity')} description={t('admin.dashboard.userActivityDesc')} action={<ChartLineUp size={18} className="text-n-accent" aria-hidden="true" />} />
                    {usersQuery.isLoading ? <Skeleton className="m-5 h-[180px]" /> : activityPoints.length ? <TrendBars points={activityPoints} label={t('admin.dashboard.userActivity')} locale={dateLocale} /> : <EmptyState message={t('admin.dashboard.noUserActivity')} />}
                </Panel>
                <Panel>
                    <PanelHeader title={t('admin.dashboard.worksByStatus')} description={t('admin.dashboard.worksByStatusDesc')} action={<Wrench size={18} className="text-n-accent" aria-hidden="true" />} />
                    {worksQuery.isLoading ? <Skeleton className="m-5 h-[180px]" /> : statusDistribution.length ? (
                        <div className="space-y-4 px-5 py-5">
                            {statusDistribution.slice(0, 6).map((item) => (
                                <div key={item.status}>
                                    <div className="mb-1.5 flex items-center justify-between gap-3 text-xs">
                                        <span className="truncate text-n-text-sub">{statusLabel(item.status, t)}</span>
                                        <span className="font-mono text-n-muted">{item.count.toLocaleString()}</span>
                                    </div>
                                    <div className="h-1.5 overflow-hidden rounded-full bg-n-bg"><div className="h-full rounded-full bg-n-accent" style={{ width: `${(item.count / totalStatuses) * 100}%` }} /></div>
                                </div>
                            ))}
                        </div>
                    ) : <EmptyState message={t('admin.dashboard.noWorkStatus')} />}
                </Panel>
            </div>

            <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(320px,0.6fr)]">
                <Panel>
                    <PanelHeader title={t('admin.dashboard.workTrends')} description={t('admin.dashboard.workTrendsDesc')} action={<Clock size={18} className="text-n-accent" aria-hidden="true" />} />
                    {worksQuery.isLoading ? <Skeleton className="m-5 h-[180px]" /> : workPoints.length ? <TrendBars points={workPoints} tone="ok" label={t('admin.dashboard.workTrends')} locale={dateLocale} /> : <EmptyState message={t('admin.dashboard.noWorkTrend')} />}
                </Panel>
                <Panel>
                    <PanelHeader title={t('admin.dashboard.systemHealth')} description={t('admin.dashboard.systemHealthDesc')} action={<ShieldCheck size={18} className="text-n-accent" aria-hidden="true" />} />
                    {healthQuery.isLoading ? <Skeleton className="m-5 h-[180px]" /> : health ? (
                        <div className="space-y-4 px-5 py-5">
                            <div className="flex items-center justify-between gap-3">
                                <span className={`badge ${health.status === 'healthy' ? 'badge-success' : health.status === 'degraded' ? 'badge-warning' : 'badge-danger'}`}>
                                    {health.status === 'healthy' ? <CheckCircle size={13} aria-hidden="true" /> : health.status === 'degraded' ? <Warning size={13} aria-hidden="true" /> : <Warning size={13} aria-hidden="true" />}
                                    {health.status === 'healthy' ? t('admin.dashboard.health.healthy') : health.status === 'degraded' ? t('admin.dashboard.health.degraded') : t('admin.dashboard.health.unhealthy')}
                                </span>
                                <span className="text-[11px] text-n-muted">{relativeDate(health.generatedAt, dateLocale, t('common.unknownUser'))}</span>
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div className="rounded-btn bg-n-bg p-3"><p className="label">{t('admin.dashboard.health.dbLatency')}</p><p className="mt-1 font-mono text-lg text-n-text">{health.checks?.database?.latencyMs ?? t('common.unknownUser')}<span className="ml-1 text-xs text-n-muted">ms</span></p></div>
                                <div className="rounded-btn bg-n-bg p-3"><p className="label">{t('admin.dashboard.health.memory')}</p><p className="mt-1 font-mono text-lg text-n-text">{health.checks?.process?.memoryUsedMb ?? t('common.unknownUser')}<span className="ml-1 text-xs text-n-muted">MB</span></p></div>
                                <div className="rounded-btn bg-n-bg p-3"><p className="label">{t('admin.dashboard.health.failedLogins')}</p><p className="mt-1 font-mono text-lg text-n-text">{health.checks?.security?.failedLogins24h ?? 0}</p></div>
                                <div className="rounded-btn bg-n-bg p-3"><p className="label">{t('admin.dashboard.rowCounts.users')}</p><p className="mt-1 font-mono text-lg text-n-text">{health.rowCounts?.users ?? t('common.unknownUser')}</p></div>
                            </div>
                        </div>
                    ) : <EmptyState message={t('admin.dashboard.noSystemHealth')} />}
                </Panel>
            </div>

            <Panel>
                <PanelHeader title={t('admin.dashboard.liveActivity')} description={t('admin.dashboard.liveActivityDesc')} action={<Activity size={18} className="text-n-accent" aria-hidden="true" />} />
                {logsQuery.isLoading ? <div className="space-y-3 p-5"><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div> : logs.length ? (
                    <div className="divide-y divide-n-border">
                        {logs.map((log) => (
                            <div key={log.id} className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                                <div className="flex min-w-0 items-start gap-3">
                                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-btn bg-n-accent/10 text-n-accent"><Activity size={14} aria-hidden="true" /></span>
                                    <div className="min-w-0"><p className="truncate text-sm text-n-text">{log.description || activityLabel(log.action, t)}</p><p className="mt-1 truncate text-xs text-n-muted">{log.user?.name || log.user?.email || t('common.unknownUser')}</p></div>
                                </div>
                                <div className="flex items-center gap-3 pl-10 sm:pl-0"><span className={statusTone(log.action)}>{activityLabel(log.action, t)}</span><time className="text-xs text-n-muted" dateTime={log.timestamp || undefined}>{relativeDate(log.timestamp, dateLocale, t('common.unknownUser'))}</time></div>
                            </div>
                        ))}
                    </div>
                ) : <EmptyState message={t('admin.dashboard.noActivityLogs')} />}
            </Panel>
        </div>
    );
}
