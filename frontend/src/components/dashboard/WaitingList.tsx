import { Link } from 'react-router-dom';
import { CheckCircle } from '@phosphor-icons/react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { workOrdersAPI } from '../../services/api';
import { queryKeys } from '../../services/queryKeys';
import { formatDate } from '../../lib/format';
import { Card, CardContent } from '../ui';
import StatusBadge from '../StatusBadge';
import ErrorState, { RefreshFailedNotice } from '../ui/ErrorState';

const MAX_ROWS = 8;

interface WaitingWorkOrder {
  id: string;
  workOrderNumber?: string;
  title: string;
  dueDate?: string | null;
  facility?: { name: string } | null;
  system?: { name: string } | null;
}

interface WorkOrderPage {
  data?: WaitingWorkOrder[];
}

/** Overdue work first, then work due within the week; both lists come from the work order endpoint. */
async function fetchWaiting(facilityId?: string) {
  const params = { limit: MAX_ROWS, facilityId };
  const [overdue, soon] = await Promise.all([
    workOrdersAPI.getAll({ ...params, due: 'overdue' }) as Promise<WorkOrderPage>,
    workOrdersAPI.getAll({ ...params, due: 'week' }) as Promise<WorkOrderPage>,
  ]);
  return [
    ...(overdue.data ?? []).map((workOrder) => ({ workOrder, overdue: true })),
    ...(soon.data ?? []).map((workOrder) => ({ workOrder, overdue: false })),
  ].slice(0, MAX_ROWS);
}

export default function WaitingList({ facilityId }: { facilityId?: string }) {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: queryKeys.workOrders.list({ waiting: true, facilityId, limit: MAX_ROWS }),
    queryFn: () => fetchWaiting(facilityId),
  });
  const rows = query.data;

  let body;
  if (query.isLoadingError) {
    // A failed read must never look like an empty list.
    body = <ErrorState message={t('dashboard.waiting.loadFailed')} onRetry={() => void query.refetch()} />;
  } else if (!rows) {
    body = <div className="h-28 skeleton" aria-hidden="true" />;
  } else if (rows.length === 0) {
    body = (
      <div className="flex min-h-28 items-center gap-3 px-3 py-5">
        <CheckCircle size={20} className="shrink-0 text-n-ok-strong" aria-hidden="true" />
        <p className="text-sm text-n-muted">{t('dashboard.waiting.empty')}</p>
      </div>
    );
  } else {
    body = (
      <ul className="space-y-1">
        {rows.map(({ workOrder, overdue }) => (
          <li key={workOrder.id}>
            <Link
              to={`/work-orders/${workOrder.id}`}
              className="flex min-h-[52px] items-center justify-between gap-3 rounded-control px-3 py-2 transition-colors hover:bg-n-hover"
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium text-n-text">{workOrder.title}</span>
                <span className="block truncate text-xs text-n-muted">
                  {[workOrder.workOrderNumber, workOrder.system?.name, workOrder.facility?.name].filter(Boolean).join(' · ')}
                </span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-3">
                <StatusBadge
                  status={overdue ? 'OVERDUE' : 'DUE_SOON'}
                  label={t(overdue ? 'dashboard.room.legend.overdue' : 'dashboard.room.legend.soon')}
                />
                <span className="whitespace-nowrap text-xs tabular-nums text-n-muted">{formatDate(workOrder.dueDate)}</span>
                <span className="hidden min-h-11 items-center rounded-btn border border-n-border px-3 text-sm font-medium text-n-text sm:inline-flex">
                  {t('dashboard.room.openJob')}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <section aria-labelledby="dashboard-waiting-title" className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h2 id="dashboard-waiting-title" className="text-n-text">
          {t('dashboard.waiting.title')}
        </h2>
        <Link to="/work-orders" className="inline-flex min-h-11 items-center text-sm font-medium text-n-accent hover:underline">
          {t('dashboard.waiting.seeAll')}
        </Link>
      </div>
      {query.isRefetchError && <RefreshFailedNotice onRetry={() => void query.refetch()} />}
      <Card>
        <CardContent aria-busy={query.isPending || undefined} className="py-3">
          {body}
        </CardContent>
      </Card>
    </section>
  );
}
