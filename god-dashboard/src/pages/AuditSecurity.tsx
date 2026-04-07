import React, { useState } from 'react';
import {
  Monitor,
  ShieldAlert,
  Eye,
  Activity,
  AlertCircle,
  Inbox,
  Trash2,
} from 'lucide-react';
import { KPICard } from '@/components/shared/KPICard';
import { Pagination } from '@/components/shared/Pagination';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { DateRangePicker } from '@/components/shared/DateRangePicker';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Tabs } from '@/components/ui/Tabs';
import { EmptyState } from '@/components/ui/EmptyState';
import {
  useGodDashboard,
  useGodSessions,
  useActivityLogs,
} from '@/hooks';
import { formatNumber, relativeTime } from '@/utils/formatters';

/* ---------- constants ---------- */

const TABS = [
  { key: 'god', label: 'God Audit Log' },
  { key: 'admin', label: 'Admin Audit Log' },
  { key: 'sessions', label: 'Active Sessions' },
];

const actionVariant: Record<string, 'danger' | 'warning' | 'info' | 'success' | 'default'> = {
  CREATE: 'success',
  UPDATE: 'info',
  DELETE: 'danger',
  LOGIN: 'info',
  LOGOUT: 'default',
  SUSPEND: 'danger',
  ACTIVATE: 'success',
  IMPERSONATE: 'warning',
};

/* ---------- skeleton ---------- */

const Skeleton: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div className={`animate-pulse rounded-xl bg-n-panel-alt ${className}`} />
);

/* ---------- component ---------- */

const AuditSecurity: React.FC = () => {
  const [activeTab, setActiveTab] = useState('god');
  const [godActionFilter, setGodActionFilter] = useState('');
  const [godStartDate, setGodStartDate] = useState('');
  const [godEndDate, setGodEndDate] = useState('');
  const [adminActionFilter, setAdminActionFilter] = useState('');
  const [adminStartDate, setAdminStartDate] = useState('');
  const [adminEndDate, setAdminEndDate] = useState('');
  const [terminateTarget, setTerminateTarget] = useState<string | null>(null);

  /* queries */
  const god = useGodDashboard();
  const sessions = useGodSessions();

  const godLogs = useActivityLogs({
    action: godActionFilter || undefined,
    startDate: godStartDate || undefined,
    endDate: godEndDate || undefined,
    limit: 50,
  });

  const adminLogs = useActivityLogs({
    action: adminActionFilter || undefined,
    startDate: adminStartDate || undefined,
    endDate: adminEndDate || undefined,
    limit: 50,
  });

  const isLoading = god.isLoading || sessions.isLoading;
  const hasError = god.isError || sessions.isError;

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
        <Skeleton className="h-12" />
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
          Failed to load audit data. Please try refreshing the page.
        </p>
      </div>
    );
  }

  const godData = god.data ?? {} as Partial<import('@/types/api').DashboardStats>;
  const sessionList = sessions.data ?? [];
  const godLogList = godLogs.data?.data ?? [];
  const adminLogList = adminLogs.data?.data ?? [];

  // KPI values
  const activeSessions = sessionList.length;
  const failedLogins24h = (godData as any).totalErrors24h ?? 0; // proxy
  const godActionsToday = (godData as any).recentGodActivity?.length ?? 0;

  const handleTerminate = () => {
    // Placeholder - would call an API to terminate session
    setTerminateTarget(null);
  };

  return (
    <div className="space-y-6">
      {/* Title */}
      <div>
        <h1 className="text-2xl font-bold text-n-text">Audit &amp; Security</h1>
        <p className="mt-1 text-sm text-n-muted">
          Activity logs, session management, and security monitoring
        </p>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KPICard
          title="Active Sessions"
          value={formatNumber(activeSessions)}
          icon={Monitor}
          accentColor="cyan"
          trend={null}
        />
        <KPICard
          title="Failed Logins (24h)"
          value={formatNumber(failedLogins24h)}
          icon={ShieldAlert}
          accentColor="red"
          trend={null}
        />
        <KPICard
          title="Last Shadow Mode"
          value="--"
          icon={Eye}
          accentColor="gold"
          trend={null}
        />
        <KPICard
          title="God Actions Today"
          value={formatNumber(godActionsToday)}
          icon={Activity}
          accentColor="green"
          trend={null}
        />
      </div>

      {/* Tabs */}
      <Tabs tabs={TABS} activeKey={activeTab} onChange={setActiveTab} />

      {/* Tab Content */}
      {activeTab === 'god' && (
        <Card>
          <div className="flex flex-wrap items-center gap-3 mb-4">
            <select
              value={godActionFilter}
              onChange={(e) => setGodActionFilter(e.target.value)}
              className="rounded-lg bg-n-panel-alt px-3 py-2 text-sm text-n-text outline-none appearance-none focus:ring-2 focus:ring-[var(--n-accent)]/40 pr-8"
              aria-label="Action filter"
            >
              <option value="">All Actions</option>
              {Object.keys(actionVariant).map((a) => (
                <option key={a} value={a}>{a}</option>
              ))}
            </select>
            <DateRangePicker
              startDate={godStartDate}
              endDate={godEndDate}
              onStartChange={setGodStartDate}
              onEndChange={setGodEndDate}
            />
          </div>

          {godLogs.isLoading ? (
            <div className="space-y-3">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-10" />
              ))}
            </div>
          ) : godLogList.length === 0 ? (
            <EmptyState
              icon={Inbox}
              title="No audit logs"
              description="No god audit logs match the current filters."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-n-muted">
                    <th className="py-3 pr-3 font-medium">Timestamp</th>
                    <th className="py-3 pr-3 font-medium">Admin</th>
                    <th className="py-3 pr-3 font-medium">Action</th>
                    <th className="py-3 pr-3 font-medium">Target Company</th>
                    <th className="py-3 pr-3 font-medium">IP</th>
                    <th className="py-3 font-medium">Detail</th>
                  </tr>
                </thead>
                <tbody className="text-n-text-sub">
                  {godLogList.map((log) => (
                    <tr key={log.id} className="transition-colors hover:bg-n-bg-deep/50">
                      <td className="py-3 pr-3 whitespace-nowrap text-n-muted text-xs">
                        {relativeTime(log.createdAt)}
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap text-n-text">
                        {log.adminUser?.name ?? '-'}
                      </td>
                      <td className="py-3 pr-3">
                        <Badge variant={actionVariant[log.action] ?? 'default'}>
                          {log.action}
                        </Badge>
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap">
                        {(log as any).targetCompany?.name ?? '-'}
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap font-mono text-xs text-n-muted">
                        {log.ipAddress ?? '-'}
                      </td>
                      <td className="py-3 max-w-xs truncate">
                        {log.description ?? '-'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {activeTab === 'admin' && (
        <Card>
          <div className="flex flex-wrap items-center gap-3 mb-4">
            <select
              value={adminActionFilter}
              onChange={(e) => setAdminActionFilter(e.target.value)}
              className="rounded-lg bg-n-panel-alt px-3 py-2 text-sm text-n-text outline-none appearance-none focus:ring-2 focus:ring-[var(--n-accent)]/40 pr-8"
              aria-label="Action filter"
            >
              <option value="">All Actions</option>
              {Object.keys(actionVariant).map((a) => (
                <option key={a} value={a}>{a}</option>
              ))}
            </select>
            <DateRangePicker
              startDate={adminStartDate}
              endDate={adminEndDate}
              onStartChange={setAdminStartDate}
              onEndChange={setAdminEndDate}
            />
          </div>

          {adminLogs.isLoading ? (
            <div className="space-y-3">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-10" />
              ))}
            </div>
          ) : adminLogList.length === 0 ? (
            <EmptyState
              icon={Inbox}
              title="No audit logs"
              description="No admin audit logs match the current filters."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-n-muted">
                    <th className="py-3 pr-3 font-medium">Timestamp</th>
                    <th className="py-3 pr-3 font-medium">Admin</th>
                    <th className="py-3 pr-3 font-medium">Action</th>
                    <th className="py-3 pr-3 font-medium">IP</th>
                    <th className="py-3 font-medium">Detail</th>
                  </tr>
                </thead>
                <tbody className="text-n-text-sub">
                  {adminLogList.map((log) => (
                    <tr key={log.id} className="transition-colors hover:bg-n-bg-deep/50">
                      <td className="py-3 pr-3 whitespace-nowrap text-n-muted text-xs">
                        {relativeTime(log.createdAt)}
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap text-n-text">
                        {log.adminUser?.name ?? '-'}
                      </td>
                      <td className="py-3 pr-3">
                        <Badge variant={actionVariant[log.action] ?? 'default'}>
                          {log.action}
                        </Badge>
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap font-mono text-xs text-n-muted">
                        {log.ipAddress ?? '-'}
                      </td>
                      <td className="py-3 max-w-xs truncate">
                        {log.description ?? '-'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {activeTab === 'sessions' && (
        <Card>
          {sessionList.length === 0 ? (
            <EmptyState
              icon={Inbox}
              title="No active sessions"
              description="There are no active user sessions at this time."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-n-muted">
                    <th className="py-3 pr-3 font-medium">User</th>
                    <th className="py-3 pr-3 font-medium">Company</th>
                    <th className="py-3 pr-3 font-medium">IP</th>
                    <th className="py-3 pr-3 font-medium">Device / UA</th>
                    <th className="py-3 pr-3 font-medium">Started</th>
                    <th className="py-3 pr-3 font-medium">Expires</th>
                    <th className="py-3 font-medium" />
                  </tr>
                </thead>
                <tbody className="text-n-text-sub">
                  {sessionList.map((session) => (
                    <tr key={session.id} className="transition-colors hover:bg-n-bg-deep/50">
                      <td className="py-3 pr-3 whitespace-nowrap text-n-text">
                        {session.user?.name ?? '-'}
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap">
                        {session.company?.name ?? '-'}
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap font-mono text-xs text-n-muted">
                        {session.ipAddress ?? '-'}
                      </td>
                      <td className="py-3 pr-3 max-w-[200px] truncate text-xs text-n-muted">
                        {session.userAgent ?? '-'}
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap text-n-muted text-xs">
                        {relativeTime(session.createdAt)}
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap text-n-muted text-xs">
                        {relativeTime(session.expiresAt)}
                      </td>
                      <td className="py-3">
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => setTerminateTarget(session.id)}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Terminate
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* Terminate Confirm Dialog */}
      <ConfirmDialog
        isOpen={!!terminateTarget}
        onClose={() => setTerminateTarget(null)}
        onConfirm={handleTerminate}
        title="Terminate Session"
        message="Are you sure you want to terminate this session? The user will be logged out immediately."
        confirmText="Terminate"
        confirmVariant="danger"
      />
    </div>
  );
};

export default AuditSecurity;
