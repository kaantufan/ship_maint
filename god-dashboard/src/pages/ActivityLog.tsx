import React, { useState, useMemo } from 'react';
import { Inbox } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { Spinner } from '@/components/ui/Spinner';
import { Pagination } from '@/components/shared/Pagination';
import { DateRangePicker } from '@/components/shared/DateRangePicker';
import { useGodActivityLogs, useCompanies, useFacilities } from '@/hooks';
import { relativeTime } from '@/utils/formatters';

const actionVariant: Record<string, 'danger' | 'warning' | 'info' | 'success' | 'default'> = {
  CREATE: 'success',
  UPDATE: 'info',
  DELETE: 'danger',
  LOGIN: 'info',
  LOGOUT: 'default',
  APPROVE: 'success',
  REJECT: 'danger',
  UPLOAD: 'info',
  DOWNLOAD: 'default',
};

const ACTION_OPTIONS = [
  { value: '', label: 'All Actions' },
  { value: 'CREATE', label: 'Create' },
  { value: 'UPDATE', label: 'Update' },
  { value: 'DELETE', label: 'Delete' },
  { value: 'LOGIN', label: 'Login' },
  { value: 'LOGOUT', label: 'Logout' },
  { value: 'APPROVE', label: 'Approve' },
  { value: 'UPLOAD', label: 'Upload' },
];

const ENTITY_OPTIONS = [
  { value: '', label: 'All Entity Types' },
  { value: 'Facility', label: 'Facility' },
  { value: 'WorkOrder', label: 'Work Order' },
  { value: 'User', label: 'User' },
  { value: 'Part', label: 'Part' },
  { value: 'Document', label: 'Document' },
  { value: 'System', label: 'System' },
];

const selectClass =
  'h-9 rounded-lg bg-[color:var(--cm-surface-container-low)] px-3 py-1.5 text-sm text-[color:var(--cm-on-surface)] border border-[color:var(--cm-outline-variant)] outline-none transition-all duration-200 appearance-none focus:border-primary/50 focus:ring-1 focus:ring-primary/20 pr-7 bg-[length:14px_14px] bg-[right_0.5rem_center] bg-no-repeat bg-[url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'14\' height=\'14\' fill=\'none\' stroke=\'%23999\' stroke-width=\'2\' stroke-linecap=\'round\' stroke-linejoin=\'round\'%3E%3Cpath d=\'m3 5 4 4 4-4\'/%3E%3C/svg%3E")]';

const ActivityLog: React.FC = () => {
  const [page, setPage] = useState(1);
  const [companyFilter, setCompanyFilter] = useState('');
  const [facilityFilter, setFacilityFilter] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [entityTypeFilter, setEntityTypeFilter] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  // Fetch companies for cascading filter
  const companiesQuery = useCompanies({ limit: 100 });
  const companyOptions = companiesQuery.data?.data ?? [];

  // Fetch facilities filtered by selected company (cascading)
  const facilitiesQuery = useFacilities({
    companyId: companyFilter || undefined,
    limit: 100,
  });
  const facilityOptions = facilitiesQuery.data?.data ?? [];

  // Main activity logs query
  const logsQuery = useGodActivityLogs({
    page,
    limit: 25,
    companyId: companyFilter || undefined,
    facilityId: facilityFilter || undefined,
    action: actionFilter || undefined,
    entityType: entityTypeFilter || undefined,
    startDate: startDate || undefined,
    endDate: endDate || undefined,
  });

  const logs = logsQuery.data?.data ?? [];
  const pagination = logsQuery.data?.pagination;

  const handleCompanyChange = (val: string) => {
    setCompanyFilter(val);
    setFacilityFilter(''); // Reset facility when company changes
    setPage(1);
  };

  const handleFacilityChange = (val: string) => {
    setFacilityFilter(val);
    setPage(1);
  };

  const resetFilters = () => {
    setCompanyFilter('');
    setFacilityFilter('');
    setActionFilter('');
    setEntityTypeFilter('');
    setStartDate('');
    setEndDate('');
    setPage(1);
  };

  const hasActiveFilters = companyFilter || facilityFilter || actionFilter || entityTypeFilter || startDate || endDate;

  return (
    <div className="space-y-6">
      {/* Title */}
      <div>
        <h1 className="text-2xl font-bold font-headline text-[color:var(--cm-on-surface)]">
          Activity Log
        </h1>
        <p className="mt-1 text-sm text-[color:var(--cm-on-surface-variant)]">
          Track all system changes across companies and facilities
        </p>
      </div>

      {/* Cascading Filters */}
      <Card className="!p-4">
        <div className="flex flex-wrap items-end gap-3">
          {/* Company Filter */}
          <div className="flex flex-col gap-1">
            <label className="text-[10px] font-semibold uppercase tracking-wider text-[color:var(--cm-on-surface-variant)]">
              Company
            </label>
            <select
              value={companyFilter}
              onChange={(e) => handleCompanyChange(e.target.value)}
              className={selectClass}
              aria-label="Company"
            >
              <option value="">All Companies</option>
              {companyOptions.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>

          {/* Facility Filter (cascading from company) */}
          <div className="flex flex-col gap-1">
            <label className="text-[10px] font-semibold uppercase tracking-wider text-[color:var(--cm-on-surface-variant)]">
              Facility
            </label>
            <select
              value={facilityFilter}
              onChange={(e) => handleFacilityChange(e.target.value)}
              className={selectClass}
              disabled={!companyFilter}
              aria-label="Facility"
            >
              <option value="">
                {companyFilter ? 'All Facilities' : 'Select company first'}
              </option>
              {facilityOptions.map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
          </div>

          {/* Action Filter */}
          <div className="flex flex-col gap-1">
            <label className="text-[10px] font-semibold uppercase tracking-wider text-[color:var(--cm-on-surface-variant)]">
              Action
            </label>
            <select
              value={actionFilter}
              onChange={(e) => { setActionFilter(e.target.value); setPage(1); }}
              className={selectClass}
              aria-label="Action"
            >
              {ACTION_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </div>

          {/* Entity Type Filter */}
          <div className="flex flex-col gap-1">
            <label className="text-[10px] font-semibold uppercase tracking-wider text-[color:var(--cm-on-surface-variant)]">
              Entity Type
            </label>
            <select
              value={entityTypeFilter}
              onChange={(e) => { setEntityTypeFilter(e.target.value); setPage(1); }}
              className={selectClass}
              aria-label="Entity type"
            >
              {ENTITY_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </div>

          {/* Date Range */}
          <div className="flex flex-col gap-1">
            <label className="text-[10px] font-semibold uppercase tracking-wider text-[color:var(--cm-on-surface-variant)]">
              Date Range
            </label>
            <DateRangePicker
              startDate={startDate}
              endDate={endDate}
              onStartChange={(v) => { setStartDate(v); setPage(1); }}
              onEndChange={(v) => { setEndDate(v); setPage(1); }}
            />
          </div>

          {/* Clear Filters */}
          {hasActiveFilters && (
            <button
              onClick={resetFilters}
              className="h-9 px-3 rounded-lg text-xs font-medium text-[color:var(--cm-on-surface-variant)] hover:bg-[color:var(--cm-surface-container-low)] transition-colors"
            >
              Clear All
            </button>
          )}
        </div>
      </Card>

      {/* Results */}
      <Card>
        {logsQuery.isLoading ? (
          <div className="flex items-center justify-center py-12">
            <Spinner />
          </div>
        ) : logs.length === 0 ? (
          <EmptyState
            icon={Inbox}
            title="No activity found"
            description={hasActiveFilters
              ? 'No activity logs match the current filters. Try adjusting your filters.'
              : 'No activity logs recorded yet.'}
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left border-b border-[color:var(--cm-outline-variant)]/30">
                    <th className="py-3 pr-3 text-xs font-semibold text-[color:var(--cm-on-surface-variant)] uppercase tracking-wide">
                      Timestamp
                    </th>
                    <th className="py-3 pr-3 text-xs font-semibold text-[color:var(--cm-on-surface-variant)] uppercase tracking-wide">
                      User
                    </th>
                    <th className="py-3 pr-3 text-xs font-semibold text-[color:var(--cm-on-surface-variant)] uppercase tracking-wide">
                      Company
                    </th>
                    <th className="py-3 pr-3 text-xs font-semibold text-[color:var(--cm-on-surface-variant)] uppercase tracking-wide">
                      Action
                    </th>
                    <th className="py-3 pr-3 text-xs font-semibold text-[color:var(--cm-on-surface-variant)] uppercase tracking-wide">
                      Entity
                    </th>
                    <th className="py-3 text-xs font-semibold text-[color:var(--cm-on-surface-variant)] uppercase tracking-wide">
                      Description
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((log) => (
                    <tr
                      key={log.id}
                      className="border-b border-[color:var(--cm-outline-variant)]/10 transition-colors hover:bg-[color:var(--cm-surface-container-low)]/40"
                    >
                      <td className="py-3 pr-3 whitespace-nowrap text-xs text-[color:var(--cm-on-surface-variant)]">
                        {relativeTime(log.createdAt)}
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap text-[color:var(--cm-on-surface)]">
                        {log.userName}
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap text-[color:var(--cm-on-surface-variant)]">
                        {log.companyName}
                      </td>
                      <td className="py-3 pr-3">
                        <Badge variant={actionVariant[log.action] ?? 'default'}>
                          {log.action}
                        </Badge>
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap">
                        <span className="inline-block px-2 py-0.5 rounded-md bg-primary/10 text-primary text-xs font-medium">
                          {log.entityType}
                        </span>
                      </td>
                      <td className="py-3 max-w-sm truncate text-[color:var(--cm-on-surface-variant)]">
                        {log.description}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {pagination && pagination.totalPages > 1 && (
              <div className="flex items-center justify-between pt-4 border-t border-[color:var(--cm-outline-variant)]/20 mt-2">
                <p className="text-xs text-[color:var(--cm-on-surface-variant)]">
                  Showing {logs.length} of {pagination.total} entries
                </p>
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

export default ActivityLog;
