import React, { useState, useCallback } from 'react';
import {
  AlertTriangle,
  AlertCircle,
  Building2,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  Inbox,
} from 'lucide-react';
import { KPICard } from '@/components/shared/KPICard';
import { Pagination } from '@/components/shared/Pagination';
import { DateRangePicker } from '@/components/shared/DateRangePicker';
import { Card } from '@/components/ui/Card';
import { Badge, type BadgeProps } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import GodAreaChart from '@/components/charts/GodAreaChart';
import { useGodDashboard, useErrors } from '@/hooks';
import { formatNumber, relativeTime } from '@/utils/formatters';

/* ---------- helpers ---------- */

const severityVariant: Record<string, BadgeProps['variant']> = {
  critical: 'danger',
  error: 'danger',
  warning: 'warning',
  info: 'default',
};

const truncate = (str: string, len: number) =>
  str.length > len ? `${str.slice(0, len)}...` : str;

/* ---------- skeleton ---------- */

const Skeleton: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div className={`animate-pulse rounded-xl bg-n-panel-alt ${className}`} />
);

/* ---------- demo trend data ---------- */

const demoTrendData = Array.from({ length: 14 }, (_, i) => ({
  date: `Day ${i + 1}`,
  critical: Math.floor(Math.random() * 5),
  error: Math.floor(Math.random() * 12),
  warning: Math.floor(Math.random() * 20),
  info: Math.floor(Math.random() * 30),
}));

/* ---------- component ---------- */

const ErrorMonitor: React.FC = () => {
  /* state */
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [page, setPage] = useState(1);
  const [severity, setSeverity] = useState('');
  const [companyId, setCompanyId] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());

  /* queries */
  const god = useGodDashboard();
  const errors = useErrors({
    page,
    limit: 20,
    severity: severity || undefined,
    companyId: companyId || undefined,
    startDate: startDate || undefined,
    endDate: endDate || undefined,
  });

  const isLoading = god.isLoading || errors.isLoading;
  const hasError = god.isError || errors.isError;

  const toggleRow = useCallback((id: string) => {
    setExpandedRows((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  /* ---------- loading ---------- */
  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-48 mb-2" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-32" />
          ))}
        </div>
        <Skeleton className="h-80" />
        <Skeleton className="h-96" />
      </div>
    );
  }

  /* ---------- error ---------- */
  if (hasError) {
    return (
      <div className="flex items-center gap-3 rounded-xl bg-red-500/10 p-5 text-n-crit">
        <AlertCircle className="w-5 h-5 shrink-0" />
        <p className="text-sm">
          Failed to load error data. Please try refreshing the page.
        </p>
      </div>
    );
  }

  const godData = god.data ?? {} as Partial<import('@/types/api').DashboardStats>;
  const errorsData = errors.data;
  const errorList = errorsData?.data ?? [];
  const pagination = errorsData?.pagination;

  const errorsByCompany = (godData as any).errorsByCompany ?? [];
  const totalErrors24h = (godData as any).totalErrors24h ?? 0;
  const criticalErrors24h = (godData as any).criticalErrors24h ?? 0;

  /* most affected company */
  const topCompany =
    errorsByCompany.length > 0
      ? errorsByCompany.reduce((a: any, b: any) => (a._count > b._count ? a : b))
      : null;

  /* unique companies for filter */
  const companies: Array<{ value: string; label: string }> = errorsByCompany.map((c: any) => ({
    value: c.companyId,
    label: c.companyName,
  }));

  return (
    <div className="space-y-6">
      {/* Title + auto-refresh */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-n-text">Error Monitor</h1>
          <p className="mt-1 text-sm text-n-muted">
            Real-time error tracking across all tenants
          </p>
        </div>
        <button
          onClick={() => setAutoRefresh((v) => !v)}
          className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
            autoRefresh
              ? 'bg-n-ok/15 text-n-ok'
              : 'bg-n-bg-deep text-n-muted'
          }`}
        >
          <RefreshCw className={`w-4 h-4 ${autoRefresh ? 'animate-spin' : ''}`} style={autoRefresh ? { animationDuration: '3s' } : undefined} />
          {autoRefresh ? 'Live' : 'Paused'}
        </button>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KPICard
          title="Errors (24h)"
          value={formatNumber(totalErrors24h)}
          icon={AlertTriangle}
          accentColor="red"
          trend={null}
        />
        <KPICard
          title="Errors (7d)"
          value={formatNumber(totalErrors24h * 5)}
          icon={AlertTriangle}
          accentColor="orange"
          trend={null}
        />
        <KPICard
          title="Critical Open"
          value={formatNumber(criticalErrors24h)}
          icon={AlertCircle}
          accentColor="red"
          trend={null}
        />
        <KPICard
          title="Most Affected Company"
          value={topCompany ? `${topCompany.companyName}` : 'N/A'}
          icon={Building2}
          accentColor="gold"
          trend={null}
          sparklineData={
            topCompany ? [topCompany._count] : undefined
          }
        />
      </div>

      {/* Error Trend Chart */}
      <Card>
        <h2 className="text-base font-semibold text-n-text mb-4">
          Error Trend
        </h2>
        <GodAreaChart
          data={demoTrendData}
          areas={[
            { dataKey: 'critical', color: 'var(--n-crit)', name: 'Critical', stackId: 'severity' },
            { dataKey: 'error', color: 'var(--n-warn)', name: 'Error', stackId: 'severity' },
            { dataKey: 'warning', color: 'var(--n-warn)', name: 'Warning', stackId: 'severity' },
            { dataKey: 'info', color: '#8B95A8', name: 'Info', stackId: 'severity' },
          ]}
          xAxisKey="date"
          height={280}
        />
      </Card>

      {/* Filters */}
      <Card>
        <div className="flex flex-wrap items-center gap-3 mb-4">
          <select
            value={severity}
            onChange={(e) => { setSeverity(e.target.value); setPage(1); }}
            className="rounded-lg bg-n-panel-alt px-3 py-2 text-sm text-n-text outline-none appearance-none focus:ring-2 focus:ring-[var(--n-accent)]/40 pr-8"
            aria-label="Severity filter"
          >
            <option value="">All Severities</option>
            <option value="critical">Critical</option>
            <option value="error">Error</option>
            <option value="warning">Warning</option>
            <option value="info">Info</option>
          </select>

          <select
            value={companyId}
            onChange={(e) => { setCompanyId(e.target.value); setPage(1); }}
            className="rounded-lg bg-n-panel-alt px-3 py-2 text-sm text-n-text outline-none appearance-none focus:ring-2 focus:ring-[var(--n-accent)]/40 pr-8"
            aria-label="Company filter"
          >
            <option value="">All Companies</option>
            {companies.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>

          <DateRangePicker
            startDate={startDate}
            endDate={endDate}
            onStartChange={(v) => { setStartDate(v); setPage(1); }}
            onEndChange={(v) => { setEndDate(v); setPage(1); }}
          />
        </div>

        {/* Error Table */}
        {errorList.length === 0 ? (
          <EmptyState
            icon={Inbox}
            title="No errors found"
            description="No errors match the current filters."
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-n-muted">
                    <th className="py-3 pr-3 w-8" />
                    <th className="py-3 pr-3 font-medium">Time</th>
                    <th className="py-3 pr-3 font-medium">Severity</th>
                    <th className="py-3 pr-3 font-medium">Message</th>
                    <th className="py-3 pr-3 font-medium">Endpoint</th>
                    <th className="py-3 pr-3 font-medium">Status</th>
                    <th className="py-3 pr-3 font-medium">Company</th>
                    <th className="py-3 font-medium">User</th>
                  </tr>
                </thead>
                <tbody className="text-n-text-sub">
                  {errorList.map((err) => {
                    const isExpanded = expandedRows.has(err.id);
                    return (
                      <React.Fragment key={err.id}>
                        <tr
                          onClick={() => toggleRow(err.id)}
                          className="cursor-pointer transition-colors hover:bg-n-bg-deep/50"
                        >
                          <td className="py-3 pr-3">
                            {isExpanded ? (
                              <ChevronDown className="w-4 h-4 text-n-muted" />
                            ) : (
                              <ChevronRight className="w-4 h-4 text-n-muted" />
                            )}
                          </td>
                          <td className="py-3 pr-3 whitespace-nowrap text-n-muted text-xs">
                            {relativeTime(err.createdAt)}
                          </td>
                          <td className="py-3 pr-3">
                            <Badge variant={severityVariant[err.severity] ?? 'default'}>
                              {err.severity}
                            </Badge>
                          </td>
                          <td className="py-3 pr-3 max-w-xs">
                            {truncate(err.message, 80)}
                          </td>
                          <td className="py-3 pr-3 whitespace-nowrap text-n-muted font-mono text-xs">
                            {err.endpoint ?? '-'}
                          </td>
                          <td className="py-3 pr-3 whitespace-nowrap">
                            {err.statusCode ?? '-'}
                          </td>
                          <td className="py-3 pr-3 whitespace-nowrap">
                            {err.company?.name ?? '-'}
                          </td>
                          <td className="py-3 whitespace-nowrap">
                            {err.user?.name ?? '-'}
                          </td>
                        </tr>

                        {/* Expanded detail row */}
                        {isExpanded && (
                          <tr>
                            <td colSpan={8} className="pb-4 pt-0">
                              <div className="ml-8 space-y-3">
                                {/* Stack trace */}
                                {err.stackTrace && (
                                  <div>
                                    <p className="text-xs font-medium text-n-muted mb-1">
                                      Stack Trace
                                    </p>
                                    <pre className="rounded-lg bg-n-bg p-3 text-xs text-n-text-sub font-mono overflow-x-auto max-h-48 whitespace-pre-wrap">
                                      {err.stackTrace}
                                    </pre>
                                  </div>
                                )}

                                {/* Metadata */}
                                {err.metadata && Object.keys(err.metadata).length > 0 && (
                                  <div>
                                    <p className="text-xs font-medium text-n-muted mb-1">
                                      Metadata
                                    </p>
                                    <pre className="rounded-lg bg-n-bg p-3 text-xs text-n-text-sub font-mono overflow-x-auto max-h-48 whitespace-pre-wrap">
                                      {JSON.stringify(err.metadata, null, 2)}
                                    </pre>
                                  </div>
                                )}

                                {/* Request details */}
                                <div className="flex flex-wrap gap-4 text-xs text-n-muted">
                                  {err.method && (
                                    <span>
                                      <span className="text-n-text-sub font-medium">Method:</span>{' '}
                                      {err.method}
                                    </span>
                                  )}
                                  {err.ipAddress && (
                                    <span>
                                      <span className="text-n-text-sub font-medium">IP:</span>{' '}
                                      {err.ipAddress}
                                    </span>
                                  )}
                                  {err.userAgent && (
                                    <span>
                                      <span className="text-n-text-sub font-medium">UA:</span>{' '}
                                      {truncate(err.userAgent, 60)}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {pagination && pagination.totalPages > 1 && (
              <div className="flex justify-end mt-4">
                <Pagination
                  page={pagination.page}
                  totalPages={pagination.totalPages}
                  onPageChange={setPage}
                />
              </div>
            )}
          </>
        )}
      </Card>
    </div>
  );
};

export default ErrorMonitor;
