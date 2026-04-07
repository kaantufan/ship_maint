import React, { useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Table } from '@/components/ui/Table';
import { Pagination } from '@/components/shared/Pagination';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { Spinner } from '@/components/ui/Spinner';
import { useFacilities } from '@/hooks';
import type { GodFacility } from '@/hooks';

/**
 * Facilities.tsx - Global Facilities Management
 * Uses real API data from /admin/god/facilities
 */

const Facilities: React.FC = () => {
  const [currentPage, setCurrentPage] = useState(1);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('');

  const facilitiesQuery = useFacilities({
    page: currentPage,
    limit: 12,
    search: search || undefined,
    status: statusFilter || undefined,
  });

  const facilities = facilitiesQuery.data?.data ?? [];
  const pagination = facilitiesQuery.data?.pagination;
  const totalPages = pagination?.totalPages ?? 1;

  const getStatusVariant = (f: GodFacility): 'healthy' | 'attention' | 'risk' => {
    if (!f.isActive) return 'risk';
    if (f.taskCount > 15) return 'attention';
    return 'healthy';
  };

  const getStatusLabel = (f: GodFacility): string => {
    if (!f.isActive) return 'Inactive';
    if (f.taskCount > 15) return 'High Load';
    return 'Healthy';
  };

  return (
    <div className="min-h-screen bg-surface p-6 space-y-8">
      {/* Breadcrumb */}
      <div className="flex items-center gap-2 text-sm">
        <span className="text-on-surface-variant">Dashboard</span>
        <span className="text-on-surface-variant">/</span>
        <span className="text-on-surface font-medium">Facilities</span>
      </div>

      {/* Header */}
      <div className="space-y-2">
        <h1 className="text-4xl font-extrabold font-headline tracking-tighter text-primary">
          Global Facilities
        </h1>
        <p className="text-on-surface-variant">
          {facilitiesQuery.isLoading
            ? 'Loading facilities...'
            : `Showing ${pagination?.total ?? 0} facilities across all tenants`}
        </p>
      </div>

      {/* Action Buttons & Search */}
      <div className="flex gap-3 items-center flex-wrap">
        <div className="relative flex-1 max-w-xs">
          <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant w-5 h-5 text-lg leading-none">
            search
          </span>
          <input
            type="text"
            placeholder="Search facilities..."
            value={search}
            onChange={(e) => { setSearch(e.target.value); setCurrentPage(1); }}
            className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-surface-container-low border border-outline-variant/30 text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => { setStatusFilter(e.target.value); setCurrentPage(1); }}
          className="px-4 py-2.5 rounded-xl bg-surface-container-low border border-outline-variant/30 text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
        >
          <option value="">All Status</option>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
        </select>
      </div>

      {/* Loading state */}
      {facilitiesQuery.isLoading && (
        <div className="flex items-center justify-center py-20">
          <Spinner />
        </div>
      )}

      {/* Error state */}
      {facilitiesQuery.isError && (
        <Card className="glass-card ghost-border p-8 text-center">
          <span className="material-symbols-outlined text-4xl text-n-crit mb-2">error</span>
          <p className="text-on-surface font-medium">Failed to load facilities</p>
          <p className="text-on-surface-variant text-sm mt-1">Check that the backend is running</p>
        </Card>
      )}

      {/* Empty state */}
      {!facilitiesQuery.isLoading && !facilitiesQuery.isError && facilities.length === 0 && (
        <Card className="glass-card ghost-border p-8 text-center">
          <span className="material-symbols-outlined text-4xl text-on-surface-variant mb-2">domain_disabled</span>
          <p className="text-on-surface font-medium">No facilities found</p>
          <p className="text-on-surface-variant text-sm mt-1">
            {search ? 'Try adjusting your search' : 'No facilities exist yet'}
          </p>
        </Card>
      )}

      {/* Facility Cards Grid */}
      {facilities.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {facilities.map((facility) => (
            <Card
              key={facility.id}
              className="glass-card ghost-border p-6 space-y-4 hover:shadow-elevated transition-shadow duration-200"
            >
              {/* Header */}
              <div className="flex items-start justify-between">
                <div className="space-y-1 flex-1">
                  <h3 className="font-headline font-semibold text-on-surface truncate">
                    {facility.name}
                  </h3>
                  <p className="text-xs text-on-surface-variant">
                    {facility.identifier || 'No ID'}
                  </p>
                </div>
                <StatusBadge status={getStatusVariant(facility)} />
              </div>

              {/* Company */}
              <div className="flex items-center gap-2 text-on-surface">
                <span className="material-symbols-outlined w-5 h-5 text-lg leading-none text-on-surface-variant">
                  business
                </span>
                <span className="text-sm">{facility.companyName}</span>
              </div>

              {/* Type badge */}
              {facility.facilityType && (
                <div className="flex items-center gap-2">
                  <span className="text-xs px-2 py-1 rounded-full bg-surface-container-low text-on-surface-variant">
                    {facility.facilityType}
                  </span>
                </div>
              )}

              {/* Personnel & Tasks */}
              <div className="grid grid-cols-2 gap-3">
                <div className="bg-surface-container-low rounded-lg p-3">
                  <div className="flex items-center gap-1.5 mb-2">
                    <span className="material-symbols-outlined w-4 h-4 text-lg leading-none text-on-surface-variant">
                      people
                    </span>
                    <p className="text-xs font-medium text-on-surface-variant uppercase tracking-wide">
                      Personnel
                    </p>
                  </div>
                  <p className="text-lg font-bold text-on-surface">{facility.personnelCount}</p>
                </div>
                <div className="bg-surface-container-low rounded-lg p-3">
                  <div className="flex items-center gap-1.5 mb-2">
                    <span className="material-symbols-outlined w-4 h-4 text-lg leading-none text-on-surface-variant">
                      construction
                    </span>
                    <p className="text-xs font-medium text-on-surface-variant uppercase tracking-wide">
                      Tasks
                    </p>
                  </div>
                  <p className="text-lg font-bold text-on-surface">{facility.taskCount}</p>
                </div>
              </div>

              {/* Maintenance Load Bar */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-on-surface-variant font-medium">Maintenance Load</span>
                  <span className="text-on-surface font-bold">
                    {Math.min(Math.round((facility.taskCount / 25) * 100), 100)}%
                  </span>
                </div>
                <div className="w-full h-2 bg-surface-container-high rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-primary to-secondary transition-all duration-300"
                    style={{ width: `${Math.min((facility.taskCount / 25) * 100, 100)}%` }}
                  />
                </div>
              </div>

              {/* Footer */}
              <div className="pt-3 border-t border-outline-variant/30 flex items-center justify-between">
                <span className="text-xs text-on-surface-variant">
                  {facility.flag ? `Flag: ${facility.flag}` : getStatusLabel(facility)}
                </span>
                <button className="text-primary hover:text-primary-fixed transition-colors">
                  <span className="material-symbols-outlined w-4 h-4 text-lg leading-none">
                    arrow_outward
                  </span>
                </button>
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* Technical Performance Logs Table */}
      {facilities.length > 0 && (
        <div className="space-y-4">
          <h2 className="text-xl font-headline font-bold text-on-surface">
            Facility Overview
          </h2>
          <Card className="glass-card ghost-border overflow-hidden">
            <Table>
              <thead>
                <tr className="border-b border-outline-variant/30 bg-surface-container-lowest">
                  <th className="px-6 py-4 text-left text-sm font-semibold text-on-surface">Facility</th>
                  <th className="px-6 py-4 text-left text-sm font-semibold text-on-surface">Company</th>
                  <th className="px-6 py-4 text-left text-sm font-semibold text-on-surface">Type</th>
                  <th className="px-6 py-4 text-left text-sm font-semibold text-on-surface">Personnel</th>
                  <th className="px-6 py-4 text-left text-sm font-semibold text-on-surface">Tasks</th>
                  <th className="px-6 py-4 text-left text-sm font-semibold text-on-surface">Status</th>
                </tr>
              </thead>
              <tbody>
                {facilities.map((f, idx) => (
                  <tr
                    key={f.id}
                    className={`border-b border-outline-variant/20 transition-colors hover:bg-surface-container-low ${
                      idx % 2 === 0 ? 'bg-surface-container-lowest' : ''
                    }`}
                  >
                    <td className="px-6 py-4 text-sm">
                      <div>
                        <p className="font-medium text-on-surface">{f.name}</p>
                        <p className="text-xs text-on-surface-variant">{f.identifier || '—'}</p>
                      </div>
                    </td>
                    <td className="px-6 py-4 text-sm text-on-surface">{f.companyName}</td>
                    <td className="px-6 py-4 text-sm text-on-surface-variant">{f.facilityType || '—'}</td>
                    <td className="px-6 py-4 text-sm font-bold text-on-surface">{f.personnelCount}</td>
                    <td className="px-6 py-4 text-sm font-bold text-on-surface">{f.taskCount}</td>
                    <td className="px-6 py-4 text-sm">
                      <StatusBadge status={getStatusVariant(f)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
        </div>
      )}

      {/* Pagination */}
      {pagination && pagination.totalPages > 1 && (
        <div className="flex items-center justify-between">
          <p className="text-sm text-on-surface-variant">
            Page {currentPage} of {totalPages} — {pagination.total} facilities
          </p>
          <Pagination
            page={currentPage}
            totalPages={totalPages}
            onPageChange={setCurrentPage}
          />
        </div>
      )}
    </div>
  );
};

export default Facilities;
