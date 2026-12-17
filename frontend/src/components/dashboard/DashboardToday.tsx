import { Link } from 'react-router-dom';
import {
  Warning as AlertTriangle,
  Clock,
  Tray as Inbox,
  CheckCircle,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Badge, Card, CardContent, CardHeader } from '../ui';
import StatusBadge, { DaysBadge } from '../StatusBadge';
import ErrorState from '../ui/ErrorState';

export interface TodayMaintenanceItem {
  id: string;
  name?: string;
  title?: string;
  facility?: string;
  system?: string;
  daysOverdue?: number | null;
  daysRemaining?: number | null;
  criticality?: string | null;
  /** Due by running hours: hours past the threshold (overdue list) or hours left (upcoming list). */
  dueByHours?: boolean;
  hoursOverdue?: number | null;
  hoursRemaining?: number | null;
}

export interface TodayWorkOrderItem {
  id: string;
  workOrderNumber?: string;
  title: string;
  facility?: string;
  priority?: string | null;
  daysOverdue?: number | null;
}

export interface TodayActionItem {
  id: string;
  description: string;
  facility?: string;
  status: string;
}

interface DashboardTodayProps {
  overdue: TodayMaintenanceItem[];
  /** Overdue work orders (most overdue first) and their full count. */
  overdueWorkOrders?: TodayWorkOrderItem[];
  overdueWorkOrderTotal?: number;
  actionItems: TodayActionItem[];
  upcoming: TodayMaintenanceItem[];
  showActionQueue: boolean;
  /** Cards whose source failed to load: they show the failure and a retry, never an all-clear. */
  failed?: { critical?: boolean; actions?: boolean; upcoming?: boolean };
  /** Cards whose source has not answered yet: no badge and no all-clear until it does. */
  loading?: { critical?: boolean; actions?: boolean; upcoming?: boolean };
  onRetry?: () => void;
}

const criticalityRank: Record<string, number> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
};

function EmptyState({ kind }: { kind: 'critical' | 'actions' | 'upcoming' }) {
  const { t } = useTranslation();
  const copy = {
    critical: t('dashboard.allClear'),
    actions: t('dashboard.inboxZero'),
    upcoming: t('dashboard.noEventsThisWeek'),
  }[kind];

  return (
    <div className="flex min-h-28 items-center gap-3 rounded-lg border border-n-border bg-n-bg px-4 py-5">
      <CheckCircle size={20} className="shrink-0 text-n-ok" aria-hidden="true" />
      <p className="text-sm text-n-muted">{copy}</p>
    </div>
  );
}

export default function DashboardToday({
  overdue,
  overdueWorkOrders = [],
  overdueWorkOrderTotal,
  actionItems,
  upcoming,
  showActionQueue,
  failed = {},
  loading = {},
  onRetry,
}: DashboardTodayProps) {
  const { t } = useTranslation();
  const loadFailed = <ErrorState message={t('dashboard.loadFailed')} onRetry={onRetry} />;
  const loadingPlaceholder = <div className="h-28 skeleton rounded-lg" aria-hidden="true" />;
  const settled = (kind: 'critical' | 'actions' | 'upcoming') => !failed[kind] && !loading[kind];
  // Overdue parts and overdue work orders share one "needs attention" list.
  const criticalItems = [
    ...overdue.map((item) => ({
      key: `part-${item.id}`,
      to: '/maintenance',
      title: item.name ?? item.title ?? '',
      subtitle: [item.facility, item.system].filter(Boolean).join(' · '),
      rank: criticalityRank[item.criticality ?? ''] ?? 4,
      daysOverdue: item.daysOverdue ?? null,
      hoursOverdue: item.dueByHours ? item.hoursOverdue ?? null : null,
    })),
    ...overdueWorkOrders.map((wo) => ({
      key: `wo-${wo.id}`,
      to: `/work-orders/${wo.id}`,
      title: wo.title,
      subtitle: [wo.workOrderNumber, wo.facility].filter(Boolean).join(' · '),
      rank: criticalityRank[wo.priority ?? ''] ?? 4,
      daysOverdue: wo.daysOverdue ?? null,
      hoursOverdue: null,
    })),
  ];
  const criticalTotal = overdue.length + (overdueWorkOrderTotal ?? overdueWorkOrders.length);
  const prioritizedOverdue = criticalItems
    .sort((a, b) => (a.rank - b.rank) || (b.daysOverdue ?? 0) - (a.daysOverdue ?? 0))
    .slice(0, 3);
  const prioritizedActions = [...actionItems]
    .sort((a, b) => (a.status === 'PENDING' ? 0 : 1) - (b.status === 'PENDING' ? 0 : 1))
    .slice(0, 3);
  const prioritizedUpcoming = [...upcoming]
    // Due by hours means already inside its warning window: list it with the most urgent.
    .sort((a, b) => (a.daysRemaining ?? (a.dueByHours ? 0 : Number.MAX_SAFE_INTEGER)) - (b.daysRemaining ?? (b.dueByHours ? 0 : Number.MAX_SAFE_INTEGER)))
    .slice(0, 3);

  return (
    <section aria-labelledby="dashboard-today-title" className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h2 id="dashboard-today-title" className="text-lg font-semibold text-n-text">
          {t('dashboard.today')}
        </h2>
        <span className="text-xs text-n-muted">{t('dashboard.scopeThisFacility')}</span>
      </div>
      <div className={`grid grid-cols-1 gap-4 ${showActionQueue ? 'lg:grid-cols-3' : 'lg:grid-cols-2'}`}>
        <Card variant="alert" accent={!settled('critical') ? 'default' : prioritizedOverdue.length > 0 ? 'danger' : 'success'}>
          <CardHeader
            title={t('dashboard.criticalAttention')}
            icon={<AlertTriangle size={17} className="text-n-crit" />}
            action={settled('critical') && prioritizedOverdue.length > 0 ? <Badge variant="danger">{criticalTotal}</Badge> : undefined}
          />
          <CardContent aria-busy={loading.critical || undefined}>
            {failed.critical ? loadFailed : loading.critical ? loadingPlaceholder : prioritizedOverdue.length === 0 ? <EmptyState kind="critical" /> : (
              <ul className="space-y-2">
                {prioritizedOverdue.map((item) => (
                  <li key={item.key}>
                    <Link
                      to={item.to}
                      className="flex min-h-[52px] items-center justify-between gap-3 rounded-lg border border-n-crit/15 bg-n-crit/5 px-3 py-2 transition-colors hover:bg-n-crit/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-n-accent"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-n-text">{item.title}</span>
                        <span className="block truncate text-xs text-n-muted">{item.subtitle}</span>
                      </span>
                      {item.daysOverdue != null && <DaysBadge days={-item.daysOverdue} />}
                      {item.daysOverdue == null && item.hoursOverdue != null && (
                        <span className="whitespace-nowrap text-xs font-semibold text-n-crit">{t('runningHours.hoursOverdue', { hours: item.hoursOverdue })}</span>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {showActionQueue && (
          <Card variant="alert" accent="info">
            <CardHeader
              title={t('dashboard.actionCenter')}
              icon={<Inbox size={17} className="text-n-accent" />}
              action={settled('actions') && prioritizedActions.length > 0 ? <Badge variant="default">{actionItems.length}</Badge> : undefined}
            />
            <CardContent aria-busy={loading.actions || undefined}>
              {failed.actions ? loadFailed : loading.actions ? loadingPlaceholder : prioritizedActions.length === 0 ? <EmptyState kind="actions" /> : (
                <ul className="space-y-2">
                  {prioritizedActions.map((item) => (
                    <li key={item.id}>
                      <Link
                        to={`/maintenance?record=${encodeURIComponent(item.id)}`}
                        className="flex min-h-[52px] items-center justify-between gap-3 rounded-lg border border-n-border bg-n-bg px-3 py-2 transition-colors hover:bg-n-panel-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-n-accent"
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium text-n-text">{item.description}</span>
                          <span className="block truncate text-xs text-n-muted">{item.facility}</span>
                        </span>
                        <StatusBadge status={item.status} size="sm" />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        )}

        <Card variant="alert" accent="default">
          <CardHeader
            title={t('dashboard.upcomingTasks')}
            icon={<Clock size={17} className="text-n-accent" />}
            action={settled('upcoming') && prioritizedUpcoming.length > 0 ? <Badge variant="default">{upcoming.length}</Badge> : undefined}
          />
          <CardContent aria-busy={loading.upcoming || undefined}>
            {failed.upcoming ? loadFailed : loading.upcoming ? loadingPlaceholder : prioritizedUpcoming.length === 0 ? <EmptyState kind="upcoming" /> : (
              <ul className="space-y-2">
                {prioritizedUpcoming.map((item) => (
                  <li key={item.id}>
                    <Link
                      to="/maintenance"
                      className="flex min-h-[52px] items-center justify-between gap-3 rounded-lg border border-n-border bg-n-bg px-3 py-2 transition-colors hover:bg-n-panel-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-n-accent"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-n-text">{item.name ? t('dashboard.activityMaintenance', { part: item.name }) : item.title}</span>
                        <span className="block truncate text-xs text-n-muted">{[item.facility, item.system].filter(Boolean).join(' · ')}</span>
                      </span>
                      {item.daysRemaining != null && <DaysBadge days={item.daysRemaining} />}
                      {item.daysRemaining == null && item.dueByHours && item.hoursRemaining != null && (
                        <span className="whitespace-nowrap text-xs font-semibold text-n-warn">{t('runningHours.hoursLeft', { hours: item.hoursRemaining })}</span>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </section>
  );
}
