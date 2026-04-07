import React, { useState } from 'react';
import GodLineChart from '@/components/charts/GodLineChart';
import {
  useDashboardOverview,
  useGodDashboard,
  useSystemHealth,
} from '@/hooks';
import { formatNumber, relativeTime } from '@/utils/formatters';

/* ── Color Constants — now using CSS custom properties for theme support ── */
const C = {
  primary: 'var(--cm-primary)',
  secondary: 'var(--cm-secondary)',
  tertiary: 'var(--cm-tertiary)',
  error: 'var(--cm-error)',
  onSurface: 'var(--cm-on-surface)',
  onSurfaceVariant: 'var(--cm-on-surface-variant)',
  surfaceContainerHigh: 'var(--cm-surface-container-high)',
  surfaceContainerLow: 'var(--cm-surface-container-low)',
  outlineVariant: 'var(--cm-outline-variant)',
  glass: 'var(--cm-glass)',
  primaryText: 'var(--cm-on-primary)',
};

type Period = '7d' | '30d' | '90d';

const severityVariant: Record<string, 'danger' | 'warning' | 'info' | 'default'> = {
  critical: 'danger',
  error: 'danger',
  warning: 'warning',
  info: 'info',
};

const Skeleton: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div className={`animate-pulse rounded-xl ${className}`} style={{ backgroundColor: C.surfaceContainerLow }} />
);

// KPI Card Component - Maritime Dashboard Style (matching reference exactly)
const KPICard: React.FC<{
  title: string;
  value: string | number;
  icon: string;
  iconBgStyle: string;
  iconColorStyle: string;
  barColor: string;
  trend?: { value: string; isPositive: boolean } | null;
  badge?: { text: string };
}> = ({ title, value, icon, iconBgStyle, iconColorStyle, barColor, trend, badge }) => (
  <div className="relative rounded-xl p-6 overflow-hidden shadow-sm"
    style={{
      background: C.glass,
      backdropFilter: 'blur(12px)',
      border: `1px solid ${C.outlineVariant}`,
    }}>
    {/* Left indicator bar */}
    <div className="absolute left-0 top-0 bottom-0 w-1" style={{ backgroundColor: barColor }} />

    <div className="flex justify-between items-start mb-4">
      <div className="p-2 rounded-lg" style={{ backgroundColor: iconBgStyle }}>
        <span className="material-symbols-outlined" style={{ color: iconColorStyle }}>{icon}</span>
      </div>
      {trend && (
        <span className="text-xs font-bold flex items-center gap-1"
          style={{ color: trend.isPositive ? C.primary : C.error }}>
          <span className="material-symbols-outlined text-xs">
            {trend.isPositive ? 'trending_up' : 'trending_down'}
          </span>
          {trend.value}
        </span>
      )}
      {badge && (
        <span className="px-2 py-0.5 rounded-full bg-red-600 text-white text-[10px] font-bold">
          {badge.text}
        </span>
      )}
    </div>
    <h3 className="text-sm font-semibold mb-1" style={{ color: 'var(--cm-on-surface-variant)' }}>{title}</h3>
    <p className="text-3xl font-extrabold font-headline tracking-tighter">{value}</p>
  </div>
);

const DashboardOverview: React.FC = () => {
  const [period, setPeriod] = useState<Period>('7d');

  const overview = useDashboardOverview();
  const god = useGodDashboard();
  const health = useSystemHealth();

  const isLoading = overview.isLoading || god.isLoading || health.isLoading;
  const hasError = overview.isError || god.isError || health.isError;

  if (isLoading) {
    return (
      <div className="space-y-8">
        {/* Title skeleton */}
        <div className="flex items-center justify-between">
          <div>
            <Skeleton className="h-10 w-64 mb-2" />
            <Skeleton className="h-5 w-80" />
          </div>
          <div className="flex gap-2">
            <Skeleton className="h-10 w-24" />
            <Skeleton className="h-10 w-32" />
          </div>
        </div>

        {/* KPI skeletons - 4 columns */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-40" />
          ))}
        </div>

        {/* Charts section skeletons */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <Skeleton className="lg:col-span-2 h-80" />
          <Skeleton className="h-80" />
        </div>

        {/* Bottom section skeletons */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Skeleton className="h-96" />
          <Skeleton className="h-96" />
        </div>
      </div>
    );
  }

  if (hasError) {
    return (
      <div className="flex items-center gap-3 rounded-xl p-5" style={{ background: 'rgba(186,26,26,0.1)', color: C.error }}>
        <span className="material-symbols-outlined">error</span>
        <p className="text-sm">
          Failed to load dashboard data. Please try refreshing the page.
        </p>
      </div>
    );
  }

  // Safely extract data with fallbacks for missing fields
  const overviewData = overview.data ?? {} as any;
  const godData = god.data ?? {} as any;
  const healthData = health.data ?? {} as any;

  const errorRate =
    healthData?.apiStats?.totalRequests24h > 0
      ? (
          (healthData.apiStats.totalErrors24h /
            healthData.apiStats.totalRequests24h) *
          100
        ).toFixed(2)
      : '0.00';

  // Map recent god activity to ActivityFeed items
  const activityItems = (godData.recentGodActivity ?? [])
    .slice(0, 15)
    .map((log: any) => ({
      id: log.id,
      description: log.description || log.action,
      timestamp: log.createdAt,
      user: log.adminUser?.name,
      company: log.targetCompany?.name,
    }));

  return (
    <div className="space-y-8">
      {/* Header with Title and Actions */}
      <div className="flex items-start justify-between gap-6">
        <div>
          <h1 className="text-3xl font-extrabold font-headline tracking-tight mb-2" style={{ color: C.primary }}>
            Fleet Dashboard
          </h1>
          <p className="text-base" style={{ color: C.onSurfaceVariant }}>
            Real-time maritime operational monitoring
          </p>
        </div>
        <div className="flex gap-3">
          <button className="px-4 py-2.5 rounded-lg transition-colors flex items-center opacity-50 cursor-not-allowed"
            disabled
            title="Filters coming soon"
            style={{ backgroundColor: C.surfaceContainerLow, border: `1px solid ${C.outlineVariant}`, color: C.onSurface }}>
            <span className="material-symbols-outlined text-xl mr-2">tune</span>
            Filter
          </button>
        </div>
      </div>

      {/* KPI Cards - 4 columns (Bento Style) */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        <KPICard
          title="Total Companies"
          value={formatNumber(overviewData.totalTenants ?? 0)}
          icon="business"
          iconBgStyle="rgba(175,242,196,0.3)"
          iconColorStyle="var(--cm-primary)"
          barColor="var(--cm-primary)"
          trend={overviewData.tenantGrowth ? { value: overviewData.tenantGrowth, isPositive: !overviewData.tenantGrowth.startsWith('-') } : null}
        />
        <KPICard
          title="Active Users (24h)"
          value={formatNumber(overviewData.activeUsers24h ?? 0)}
          icon="anchor"
          iconBgStyle="rgba(134,242,228,0.3)"
          iconColorStyle="var(--cm-secondary)"
          barColor="var(--cm-secondary)"
        />
        <KPICard
          title="Total Personnel"
          value={formatNumber(overviewData.totalUsers ?? 0)}
          icon="group"
          iconBgStyle="rgba(255,224,143,0.3)"
          iconColorStyle="var(--cm-tertiary)"
          barColor="var(--cm-tertiary)"
        />
        <KPICard
          title="Open Work Orders"
          value={formatNumber(overviewData.totalWorks ?? 0)}
          icon="warning"
          iconBgStyle="rgba(255,218,214,0.3)"
          iconColorStyle="var(--cm-error)"
          barColor="var(--cm-error)"
          badge={(overviewData.totalWorks ?? 0) > 0 ? { text: 'ACTIVE' } : undefined}
        />
      </div>

      {/* Charts Section - 2/3 + 1/3 grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Fleet Operation Trends */}
        <div className="lg:col-span-2 rounded-xl p-6"
          style={{ background: C.glass, backdropFilter: 'blur(12px)', border: `1px solid ${C.outlineVariant}` }}>
          <div className="flex items-center justify-between mb-6">
            <h2 className="text-lg font-semibold font-headline" style={{ color: C.onSurface }}>
              Fleet Operation Trends
            </h2>
            <div className="flex gap-2">
              {(['7d', '30d', '90d'] as Period[]).map((p) => (
                <button
                  key={p}
                  onClick={() => setPeriod(p)}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg transition-colors"
                  style={period === p
                    ? { backgroundColor: C.primary, color: '#fff' }
                    : { color: C.onSurfaceVariant }}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>

          {/* Chart Legend */}
          <div className="flex gap-6 mb-4 text-xs">
            <div className="flex items-center gap-2">
              <div className="w-3 h-3 rounded-full" style={{ backgroundColor: C.primary }} />
              <span style={{ color: C.onSurfaceVariant }}>Maintenance</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-3 h-3 rounded-full" style={{ backgroundColor: C.secondary }} />
              <span style={{ color: C.onSurfaceVariant }}>Logistics</span>
            </div>
          </div>

          <div className="flex items-center justify-center h-64 text-sm" style={{ color: C.onSurfaceVariant }}>
            <GodLineChart
              data={[]}
              lines={[
                { dataKey: 'maintenance', color: C.primary, name: 'Maintenance' },
                { dataKey: 'logistics', color: C.secondary, name: 'Logistics' },
              ]}
              xAxisKey="date"
              height={240}
            />
          </div>
        </div>

        {/* Asset Allocation */}
        <div className="rounded-xl p-6"
          style={{ background: C.glass, backdropFilter: 'blur(12px)', border: `1px solid ${C.outlineVariant}` }}>
          <h2 className="text-lg font-semibold font-headline mb-6" style={{ color: C.onSurface }}>
            Asset Allocation
          </h2>

          {/* Donut Chart */}
          <div className="flex items-center justify-center relative my-6">
            <div className="w-48 h-48 rounded-full relative flex items-center justify-center"
              style={{ background: `conic-gradient(${C.primary} 0% 64%, ${C.secondary} 64% 86%, #c0c9bf 86% 100%)` }}>
              <div className="w-32 h-32 rounded-full flex items-center justify-center"
                style={{ backgroundColor: 'var(--cm-surface-container-lowest)' }}>
                <div className="text-center">
                  <p className="text-3xl font-black font-headline">64%</p>
                  <p className="text-[10px] font-bold" style={{ color: C.onSurfaceVariant }}>CARGO</p>
                </div>
              </div>
            </div>
          </div>

          {/* Legend */}
          <div className="mt-8 space-y-3">
            {[
              { color: C.primary, label: 'Cargo Vessels', value: '1,240' },
              { color: C.secondary, label: 'Support Craft', value: '428' },
              { color: C.tertiary, label: 'Research Units', value: '184' },
            ].map((item) => (
              <div key={item.label} className="flex justify-between items-center">
                <span className="flex items-center gap-2 text-sm">
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: item.color }} />
                  {item.label}
                </span>
                <span className="font-bold">{item.value}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Bottom Section - 2 column grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Recent Activity Log */}
        <div className="rounded-xl p-6"
          style={{ background: C.glass, backdropFilter: 'blur(12px)', border: `1px solid ${C.outlineVariant}` }}>
          <div className="flex items-center justify-between mb-6">
            <h2 className="text-lg font-semibold font-headline" style={{ color: C.onSurface }}>
              Recent Activity Log
            </h2>
            <button className="text-xs font-semibold" style={{ color: C.primary }}>View All</button>
          </div>

          {activityItems.length === 0 ? (
            <p className="text-sm py-8 text-center" style={{ color: C.onSurfaceVariant }}>
              No recent activity
            </p>
          ) : (
            <div>
              {activityItems.slice(0, 5).map((item: any, idx: number) => {
                const icons = ['build', 'person_add', 'file_download', 'anchor', 'settings'];
                const iconBgs = [
                  'rgba(0,67,38,0.1)', 'rgba(117,91,0,0.1)', 'rgba(0,106,97,0.1)',
                  'rgba(0,106,97,0.1)', 'rgba(117,91,0,0.1)',
                ];
                const iconColors = [C.primary, C.tertiary, C.secondary, C.secondary, C.tertiary];
                return (
                  <div key={item.id} className="py-4 flex gap-4 transition-colors"
                    style={{ borderBottom: idx < 4 ? `1px solid ${C.outlineVariant}` : 'none' }}>
                    <div className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0"
                      style={{ backgroundColor: iconBgs[idx % 5] }}>
                      <span className="material-symbols-outlined" style={{ color: iconColors[idx % 5] }}>
                        {icons[idx % 5]}
                      </span>
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex justify-between items-start">
                        <h4 className="text-sm font-bold truncate">{item.description}</h4>
                        <span className="text-[10px] font-medium shrink-0 ml-2" style={{ color: C.onSurfaceVariant }}>
                          {relativeTime(item.timestamp)}
                        </span>
                      </div>
                      {item.company && (
                        <p className="text-xs mt-1" style={{ color: C.onSurfaceVariant }}>
                          Company: {item.company}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Work Order Performance */}
        <div className="rounded-xl p-6"
          style={{ background: C.glass, backdropFilter: 'blur(12px)', border: `1px solid ${C.outlineVariant}` }}>
          <div className="flex items-center justify-between mb-6">
            <h2 className="text-lg font-semibold font-headline" style={{ color: C.onSurface }}>
              Work Order Performance
            </h2>
            <div className="flex items-center gap-3">
              <span className="text-xs" style={{ color: C.onSurfaceVariant }}>Last 30 Days</span>
              <div className="w-10 h-10 rounded-full flex items-center justify-center"
                style={{ background: `conic-gradient(${C.primary} 0% 92%, ${C.surfaceContainerHigh} 92% 100%)` }}>
                <div className="w-7 h-7 rounded-full flex items-center justify-center"
                  style={{ backgroundColor: 'var(--cm-surface-container-lowest)' }}>
                  <span className="material-symbols-outlined text-sm" style={{ color: C.primary }}>check</span>
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-6">
            {[
              { label: 'EMERGENCY REPAIRS', pct: 92, color: C.error },
              { label: 'ROUTINE MAINTENANCE', pct: 78, color: C.primary },
              { label: 'HULL INSPECTION', pct: 100, color: C.secondary },
            ].map((bar) => (
              <div key={bar.label}>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-bold uppercase tracking-wide">{bar.label}</span>
                  <span className="text-xs font-bold">{bar.pct}% Met SLA</span>
                </div>
                <div className="h-3 rounded-full overflow-hidden" style={{ backgroundColor: C.surfaceContainerHigh }}>
                  <div className="h-full rounded-full" style={{ width: `${bar.pct}%`, backgroundColor: bar.color }} />
                </div>
              </div>
            ))}
          </div>

          {/* Stats */}
          <div className="mt-6 pt-6 grid grid-cols-3 gap-4" style={{ borderTop: `1px solid ${C.outlineVariant}` }}>
            {[
              { value: '4.2d', label: 'Avg Duration' },
              { value: '12%', label: 'Overdue' },
              { value: '$14k', label: 'Total Cost' },
            ].map((stat) => (
              <div key={stat.label}>
                <p className="text-2xl font-extrabold font-headline" style={{ color: C.onSurface }}>{stat.value}</p>
                <p className="text-xs mt-1" style={{ color: C.onSurfaceVariant }}>{stat.label}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export default DashboardOverview;
