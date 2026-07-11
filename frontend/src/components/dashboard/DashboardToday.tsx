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

export interface TodayMaintenanceItem {
  id: string;
  name?: string;
  title?: string;
  facility?: string;
  system?: string;
  daysOverdue?: number | null;
  daysRemaining?: number | null;
  criticality?: string | null;
}

export interface TodayActionItem {
  id: string;
  description: string;
  facility?: string;
  status: string;
}

interface DashboardTodayProps {
  overdue: TodayMaintenanceItem[];
  actionItems: TodayActionItem[];
  upcoming: TodayMaintenanceItem[];
  showActionQueue: boolean;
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
  actionItems,
  upcoming,
  showActionQueue,
}: DashboardTodayProps) {
  const { t } = useTranslation();
  const prioritizedOverdue = [...overdue]
    .sort((a, b) => {
      const severity = (criticalityRank[a.criticality ?? ''] ?? 4)
        - (criticalityRank[b.criticality ?? ''] ?? 4);
      return severity || (b.daysOverdue ?? 0) - (a.daysOverdue ?? 0);
    })
    .slice(0, 3);
  const prioritizedActions = [...actionItems]
    .sort((a, b) => (a.status === 'PENDING' ? 0 : 1) - (b.status === 'PENDING' ? 0 : 1))
    .slice(0, 3);
  const prioritizedUpcoming = [...upcoming]
    .sort((a, b) => (a.daysRemaining ?? Number.MAX_SAFE_INTEGER) - (b.daysRemaining ?? Number.MAX_SAFE_INTEGER))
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
        <Card variant="alert" accent={prioritizedOverdue.length > 0 ? 'danger' : 'success'}>
          <CardHeader
            title={t('dashboard.criticalAttention')}
            icon={<AlertTriangle size={17} className="text-n-crit" />}
            action={prioritizedOverdue.length > 0 ? <Badge variant="danger">{prioritizedOverdue.length}</Badge> : undefined}
          />
          <CardContent>
            {prioritizedOverdue.length === 0 ? <EmptyState kind="critical" /> : (
              <ul className="space-y-2">
                {prioritizedOverdue.map((item) => (
                  <li key={item.id}>
                    <Link
                      to="/maintenance"
                      className="flex min-h-[52px] items-center justify-between gap-3 rounded-lg border border-n-crit/15 bg-n-crit/5 px-3 py-2 transition-colors hover:bg-n-crit/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-n-accent"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-n-text">{item.name ?? item.title}</span>
                        <span className="block truncate text-xs text-n-muted">{[item.facility, item.system].filter(Boolean).join(' · ')}</span>
                      </span>
                      {item.daysOverdue != null && <DaysBadge days={-item.daysOverdue} />}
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
              action={prioritizedActions.length > 0 ? <Badge variant="default">{prioritizedActions.length}</Badge> : undefined}
            />
            <CardContent>
              {prioritizedActions.length === 0 ? <EmptyState kind="actions" /> : (
                <ul className="space-y-2">
                  {prioritizedActions.map((item) => (
                    <li key={item.id}>
                      <Link
                        to="/maintenance"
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
            action={prioritizedUpcoming.length > 0 ? <Badge variant="default">{prioritizedUpcoming.length}</Badge> : undefined}
          />
          <CardContent>
            {prioritizedUpcoming.length === 0 ? <EmptyState kind="upcoming" /> : (
              <ul className="space-y-2">
                {prioritizedUpcoming.map((item) => (
                  <li key={item.id}>
                    <Link
                      to="/maintenance"
                      className="flex min-h-[52px] items-center justify-between gap-3 rounded-lg border border-n-border bg-n-bg px-3 py-2 transition-colors hover:bg-n-panel-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-n-accent"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-n-text">{item.name ?? item.title}</span>
                        <span className="block truncate text-xs text-n-muted">{[item.facility, item.system].filter(Boolean).join(' · ')}</span>
                      </span>
                      {item.daysRemaining != null && <DaysBadge days={item.daysRemaining} />}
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
