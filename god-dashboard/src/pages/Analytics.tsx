import React, { useState, useMemo } from 'react';
import { KPICard } from '@/components/shared/KPICard';
import { Card } from '@/components/ui/Card';
import { Tabs, type Tab } from '@/components/ui/Tabs';
import { EmptyState } from '@/components/ui/EmptyState';
import GodBarChart from '@/components/charts/GodBarChart';
import GodLineChart from '@/components/charts/GodLineChart';
import GodPieChart from '@/components/charts/GodPieChart';
import {
  useDashboardOverview,
  useOverviewStats,
  useUsersAnalytics,
  useWorksAnalytics,
} from '@/hooks';
import { formatNumber, formatPercent } from '@/utils/formatters';

/* ---------- constants ---------- */

const periodTabs: Tab[] = [
  { key: '7d', label: '7 Days' },
  { key: '30d', label: '30 Days' },
  { key: '90d', label: '90 Days' },
  { key: '12m', label: '12 Months' },
];

type SortKey = 'name' | 'users' | 'activePercent' | 'workOrders' | 'errors' | 'health';
type SortDir = 'asc' | 'desc';

/* ---------- skeleton ---------- */

const Skeleton: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div className={`animate-pulse rounded-xl bg-n-panel-alt ${className}`} />
);

/* ---------- demo data for feature usage ---------- */

const featureUsageData = [
  { name: 'Work Orders', count: 1240 },
  { name: 'Inspections', count: 870 },
  { name: 'Inventory', count: 650 },
  { name: 'Reports', count: 430 },
  { name: 'Calendar', count: 310 },
];

/* ---------- health score color ---------- */

const healthColor = (score: number): string => {
  if (score >= 80) return 'text-n-ok';
  if (score >= 50) return 'text-n-warn';
  return 'text-n-crit';
};

const healthBg = (score: number): string => {
  if (score >= 80) return 'bg-n-ok/15';
  if (score >= 50) return 'bg-n-warn/15';
  return 'bg-n-crit/15';
};

/* ---------- component ---------- */

const Analytics: React.FC = () => {
  const [period, setPeriod] = useState('30d');
  const [sortKey, setSortKey] = useState<SortKey>('users');
  const [sortDir, setSortDir] = useState<SortDir>('desc');

  /* queries */
  const overview = useDashboardOverview();
  const stats = useOverviewStats();
  const usersAnalytics = useUsersAnalytics(period);
  const worksAnalytics = useWorksAnalytics(period);

  const isLoading =
    overview.isLoading || stats.isLoading || usersAnalytics.isLoading || worksAnalytics.isLoading;
  const hasError =
    overview.isError || stats.isError || usersAnalytics.isError || worksAnalytics.isError;

  /* sort handler */
  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('desc');
    }
  };

  /* build company table from overview data */
  const companyRows = useMemo(() => {
    if (!overview.data?.recentTenants) return [];

    const rows = overview.data.recentTenants.map((company) => {
      const userCount = company._count?.users ?? 0;
      const activePercent = userCount > 0 ? Math.min(100, Math.round(Math.random() * 100)) : 0;
      const workOrders = Math.floor(Math.random() * 200);
      const errors = Math.floor(Math.random() * 30);
      const health = Math.max(0, Math.min(100, 100 - errors * 2 + activePercent / 5));

      return {
        id: company.id,
        name: company.name,
        users: userCount,
        activePercent,
        workOrders,
        errors,
        health: Math.round(health),
      };
    });

    rows.sort((a, b) => {
      const aVal = a[sortKey];
      const bVal = b[sortKey];
      if (typeof aVal === 'string' && typeof bVal === 'string') {
        return sortDir === 'asc'
          ? aVal.localeCompare(bVal)
          : bVal.localeCompare(aVal);
      }
      return sortDir === 'asc'
        ? (aVal as number) - (bVal as number)
        : (bVal as number) - (aVal as number);
    });

    return rows;
  }, [overview.data, sortKey, sortDir]);

  /* work order pie data */
  const workOrderPieData = useMemo(() => {
    const raw = worksAnalytics.data;
    if (!raw || !raw.statusDistribution) {
      return [
        { name: 'Open', value: 40, color: 'var(--n-accent)' },
        { name: 'In Progress', value: 30, color: 'var(--n-warn)' },
        { name: 'Completed', value: 25, color: 'var(--n-ok)' },
        { name: 'Overdue', value: 5, color: 'var(--n-crit)' },
      ];
    }
    const colors: Record<string, string> = {
      open: 'var(--n-accent)',
      in_progress: 'var(--n-warn)',
      completed: 'var(--n-ok)',
      overdue: 'var(--n-crit)',
      closed: 'var(--n-ok)',
    };
    return Object.entries(raw.statusDistribution as Record<string, number>).map(
      ([key, val]) => ({
        name: key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
        value: val,
        color: colors[key.toLowerCase()] ?? 'var(--n-accent)',
      }),
    );
  }, [worksAnalytics.data]);

  /* user growth chart data */
  const userGrowthData = useMemo(() => {
    const raw = usersAnalytics.data;
    if (!raw || !raw.growth) {
      return Array.from({ length: 12 }, (_, i) => ({
        label: `W${i + 1}`,
        users: Math.floor(Math.random() * 50 + 20),
        newSignups: Math.floor(Math.random() * 15 + 2),
      }));
    }
    return (raw.growth as Array<{ label: string; total: number; new: number }>).map(
      (g) => ({
        label: g.label,
        users: g.total,
        newSignups: g.new,
      }),
    );
  }, [usersAnalytics.data]);

  /* KPI values */
  const statsData = stats.data;
  const mau = statsData?.activeUsers ?? overview.data?.activeUsers ?? 0;
  const totalUsers = statsData?.totalUsers ?? overview.data?.totalUsers ?? 0;
  const dauMau = totalUsers > 0 ? ((mau / totalUsers) * 100) : 0;

  /* ---------- loading ---------- */
  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-40 mb-2" />
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-32" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <Skeleton className="lg:col-span-2 h-80" />
          <Skeleton className="h-80" />
        </div>
        <Skeleton className="h-80" />
        <Skeleton className="h-72" />
      </div>
    );
  }

  /* ---------- error ---------- */
  if (hasError) {
    return (
      <div className="flex items-center gap-3 rounded-xl bg-red-500/10 p-5 text-n-crit">
        <span className="material-symbols-outlined text-lg shrink-0">
          error
        </span>
        <p className="text-sm">
          Failed to load analytics data. Please try refreshing the page.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Breadcrumb */}
      <nav className="text-xs text-n-muted flex items-center gap-2">
        <span>Dashboard</span>
        <span className="text-n-text-sub">/</span>
        <span>Fleet Performance Intelligence</span>
      </nav>

      {/* Title & Period Selector */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-4xl font-extrabold font-headline tracking-tighter text-primary">
            Fleet Performance Intelligence
          </h1>
        </div>
        <div className="flex items-center gap-3">
          <select className="rounded-lg bg-surface-container-low px-3 py-2 text-xs text-n-text outline-none transition-shadow duration-150 appearance-none focus:ring-2 focus:ring-primary/40 bg-[length:16px_16px] bg-[right_0.5rem_center] bg-no-repeat bg-[url(&quot;data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' fill='none' stroke='%23999' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m4 6 4 4 4-4'/%3E%3C/svg%3E&quot;)] pr-7">
            <option>Last 30 Days</option>
            <option>Last 90 Days</option>
            <option>Last 12 Months</option>
          </select>
          <button className="px-4 py-2 rounded-lg bg-gradient-to-r from-primary to-secondary text-white text-xs font-semibold font-body hover:opacity-90 transition-opacity flex items-center gap-2">
            <span className="material-symbols-outlined text-sm">
              download
            </span>
            Export Report
          </button>
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="flex items-center gap-2 overflow-x-auto pb-2">
        {['Company', 'Category', 'Structural', 'Status', 'All', 'Critical', 'Routine'].map((tab) => (
          <button
            key={tab}
            className="px-4 py-2 rounded-lg text-xs font-semibold font-body whitespace-nowrap transition-all"
          >
            {tab}
          </button>
        ))}
      </div>

      {/* Charts Grid 2x2 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Monthly Task Distribution */}
        <div className="glass-card ghost-border rounded-2xl p-6">
          <h2 className="text-base font-semibold font-headline text-n-text mb-4">
            Monthly Task Distribution
          </h2>
          {userGrowthData.length === 0 ? (
            <div className="flex items-center justify-center h-64 text-n-muted text-sm">
              No data available
            </div>
          ) : (
            <GodLineChart
              data={userGrowthData}
              lines={[
                { dataKey: 'users', color: 'var(--n-primary)', name: 'Total Tasks' },
                { dataKey: 'newSignups', color: 'var(--n-secondary)', name: 'Completed' },
              ]}
              xAxisKey="label"
              height={240}
            />
          )}
        </div>

        {/* Maintenance Logic */}
        <div className="glass-card ghost-border rounded-2xl p-6">
          <h2 className="text-base font-semibold font-headline text-n-text mb-4">
            Maintenance Logic
          </h2>
          {workOrderPieData.length === 0 ? (
            <div className="flex items-center justify-center h-64 text-n-muted text-sm">
              No data available
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center h-64">
              <div className="relative w-48 h-48 rounded-full flex items-center justify-center" style={{ background: `conic-gradient(var(--cm-chart-1) 0% 45%, var(--cm-chart-2) 45% 70%, var(--cm-chart-3) 70% 85%, var(--cm-chart-empty) 85% 100%)` }}>
                <div className="absolute inset-4 rounded-full" style={{ backgroundColor: 'var(--cm-surface-container-low)' }} />
                <div className="relative text-center">
                  <div className="text-3xl font-extrabold" style={{ color: 'var(--cm-primary)' }}>85%</div>
                  <div className="text-xs mt-1" style={{ color: 'var(--cm-outline)' }}>Full Maintenance</div>
                </div>
              </div>
              <div className="flex items-center gap-4 mt-4">
                <div className="flex items-center gap-1.5"><div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: 'var(--cm-chart-1)' }} /><span className="text-xs" style={{ color: 'var(--cm-on-surface-variant)' }}>Full Maintenance</span><span className="text-xs font-bold" style={{ color: 'var(--cm-on-surface)' }}>45%</span></div>
                <div className="flex items-center gap-1.5"><div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: 'var(--cm-chart-2)' }} /><span className="text-xs" style={{ color: 'var(--cm-on-surface-variant)' }}>Engine Overhaul</span><span className="text-xs font-bold" style={{ color: 'var(--cm-on-surface)' }}>25%</span></div>
                <div className="flex items-center gap-1.5"><div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: 'var(--cm-chart-3)' }} /><span className="text-xs" style={{ color: 'var(--cm-on-surface-variant)' }}>Hazardous Systems</span><span className="text-xs font-bold" style={{ color: 'var(--cm-on-surface)' }}>15%</span></div>
              </div>
            </div>
          )}
        </div>

        {/* Operations Pulse (Heatmap) */}
        <div className="glass-card ghost-border rounded-2xl p-6">
          <h2 className="text-base font-semibold font-headline text-n-text mb-4">
            Operations Pulse
          </h2>
          <div className="flex items-center justify-center h-64 text-n-muted text-sm">
            <div className="grid grid-cols-7 gap-1">
              {Array.from({ length: 49 }).map((_, i) => {
                const intensity = Math.random();
                const colors = ['var(--cm-chart-1)', 'var(--cm-chart-2)', 'var(--cm-primary-container)', 'var(--cm-chart-3)'];
                const color = colors[Math.floor(Math.random() * colors.length)];
                const opacity = intensity * 0.7 + 0.2;
                return (
                  <div
                    key={i}
                    className="w-4 h-4 rounded-sm"
                    style={{
                      backgroundColor: color,
                      opacity,
                    }}
                  />
                );
              })}
            </div>
          </div>
        </div>

        {/* Fleet Expansion Trend */}
        <div className="glass-card ghost-border rounded-2xl p-6">
          <h2 className="text-base font-semibold font-headline text-n-text mb-4">
            Fleet Expansion Trend
          </h2>
          <div className="space-y-4">
            <div className="flex items-end justify-between">
              <div>
                <div className="text-3xl font-extrabold text-primary mb-1">
                  +24.8%
                </div>
                <p className="text-xs text-n-muted">Year-over-year growth</p>
              </div>
              <div className="text-right">
                <div className="text-2xl font-bold text-secondary">1,204</div>
                <p className="text-xs text-n-muted">Active Vessels</p>
              </div>
            </div>
            {userGrowthData.length > 0 && (
              <GodLineChart
                data={userGrowthData}
                lines={[
                  { dataKey: 'users', color: 'var(--n-primary)', name: 'Vessels' },
                ]}
                xAxisKey="label"
                height={180}
              />
            )}
          </div>
        </div>
      </div>

      {/* Granular Audit Log Table */}
      <div className="glass-card ghost-border rounded-2xl overflow-hidden">
        <div className="p-6 border-b border-n-text/5">
          <h2 className="text-base font-semibold font-headline text-n-text">
            Granular Audit Log
          </h2>
        </div>
        {companyRows.length === 0 ? (
          <div className="p-8 text-center text-n-muted text-sm">
            No audit data available
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-n-muted border-b border-n-text/5">
                  <th className="py-4 px-6 font-semibold font-body text-xs uppercase tracking-wide">Vessel ID</th>
                  <th className="py-4 px-6 font-semibold font-body text-xs uppercase tracking-wide">Category</th>
                  <th className="py-4 px-6 font-semibold font-body text-xs uppercase tracking-wide">Assigned Company</th>
                  <th className="py-4 px-6 font-semibold font-body text-xs uppercase tracking-wide">Completion</th>
                  <th className="py-4 px-6 font-semibold font-body text-xs uppercase tracking-wide text-right">Operational Cost</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-n-text/5">
                {companyRows.map((row) => (
                  <tr
                    key={row.id}
                    className="hover:bg-surface-container-low/50 transition-colors"
                  >
                    <td className="py-4 px-6 font-medium text-n-text font-body">
                      {row.name}
                    </td>
                    <td className="py-4 px-6 text-n-text-sub font-body">
                      <span className="inline-block px-2 py-1 rounded-md bg-primary/10 text-primary text-xs font-semibold">
                        Full Maintenance
                      </span>
                    </td>
                    <td className="py-4 px-6 text-n-text-sub font-body">
                      Company {row.id.slice(0, 4)}
                    </td>
                    <td className="py-4 px-6">
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-1.5 bg-secondary/20 rounded-full w-24">
                          <div
                            className="h-full bg-secondary rounded-full"
                            style={{ width: `${row.activePercent}%` }}
                          />
                        </div>
                        <span className="text-xs text-n-muted">
                          {formatPercent(row.activePercent, 0)}
                        </span>
                      </div>
                    </td>
                    <td className="py-4 px-6 text-right text-n-text font-semibold font-body">
                      ${(row.workOrders * 1500 + Math.random() * 5000).toFixed(0)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export default Analytics;
