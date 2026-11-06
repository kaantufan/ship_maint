import React, { useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { SlideOver } from '@/components/ui/SlideOver';
import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import { Table } from '@/components/ui/Table';
import { EmptyState } from '@/components/ui/EmptyState';
import { KPICard } from '@/components/shared/KPICard';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { FilterBar } from '@/components/shared/FilterBar';
import { Pagination } from '@/components/shared/Pagination';
import Heatmap from '@/components/charts/Heatmap';
import { usePersonnel, useActivityHours, useCompanies, useUpdatePersonnel, useDeactivatePersonnel } from '@/hooks';
import { useToastStore } from '@/stores/toastStore';
import { formatNumber, relativeTime } from '@/utils/formatters';
import type { Personnel } from '@/types/api';

const Skeleton: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div className={`animate-pulse rounded-xl bg-n-panel-alt ${className}`} />
);

// Must match the tenant UserRole values accepted by /admin/god/personnel and PUT /admin/god/users/:id.
const TENANT_ROLE_OPTIONS = [
  { value: 'SUPER_ADMIN', label: 'Super Admin' },
  { value: 'ADMIN', label: 'Admin' },
  { value: 'MANAGER', label: 'Manager' },
  { value: 'TECHNICIAN', label: 'Technician' },
  { value: 'VIEWER', label: 'Viewer' },
  { value: 'REQUESTER', label: 'Requester' },
];

const PersonnelTracking: React.FC = () => {
  /* ---- state ---- */
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [companyFilter, setCompanyFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const [heatmapCompanyFilter, setHeatmapCompanyFilter] = useState('');

  const [selectedPerson, setSelectedPerson] = useState<Personnel | null>(null);
  const [slideOverOpen, setSlideOverOpen] = useState(false);

  // Edit mode state
  const [editMode, setEditMode] = useState(false);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState('');
  const [confirmDeactivate, setConfirmDeactivate] = useState(false);

  const addToast = useToastStore((s) => s.addToast);
  const updateMutation = useUpdatePersonnel();
  const deactivateMutation = useDeactivatePersonnel();

  /* ---- hooks ---- */
  const personnelQuery = usePersonnel({
    page,
    limit: 15,
    search: search || undefined,
    companyId: companyFilter || undefined,
    role: roleFilter || undefined,
    status: statusFilter || undefined,
  });

  const activityHoursQuery = useActivityHours({
    companyId: heatmapCompanyFilter || undefined,
  });

  const companiesQuery = useCompanies({ limit: 100 });

  const personnel = personnelQuery.data?.data ?? [];
  const pagination = personnelQuery.data?.pagination;
  const activityData = activityHoursQuery.data;
  const companyOptions = companiesQuery.data?.data ?? [];

  const isLoading = personnelQuery.isLoading;

  /* ---- helpers ---- */
  const openSlideOver = (person: Personnel) => {
    setSelectedPerson(person);
    setSlideOverOpen(true);
    setEditMode(false);
    setConfirmDeactivate(false);
  };

  const closeSlideOver = () => {
    setSlideOverOpen(false);
    setSelectedPerson(null);
    setEditMode(false);
    setConfirmDeactivate(false);
  };

  const startEdit = () => {
    if (!selectedPerson) return;
    setEditName(selectedPerson.name);
    setEditRole(selectedPerson.role);
    setEditMode(true);
  };

  const handleSaveProfile = async () => {
    if (!selectedPerson) return;
    const changes: Record<string, string> = {};
    if (editName.trim() && editName.trim() !== selectedPerson.name) changes.name = editName.trim();
    if (editRole && editRole !== selectedPerson.role) changes.role = editRole;

    if (Object.keys(changes).length === 0) {
      setEditMode(false);
      return;
    }

    try {
      await updateMutation.mutateAsync({ id: selectedPerson.id, ...changes });
      addToast('success', `${selectedPerson.name} updated successfully`);
      setEditMode(false);
      closeSlideOver();
    } catch (err: any) {
      addToast('error', err?.message || 'Failed to update personnel');
    }
  };

  const handleDeactivate = async () => {
    if (!selectedPerson) return;
    try {
      await deactivateMutation.mutateAsync(selectedPerson.id);
      addToast('success', `${selectedPerson.name} has been deactivated`);
      closeSlideOver();
    } catch (err: any) {
      addToast('error', err?.message || 'Failed to deactivate personnel');
    }
  };

  const resetFilters = () => {
    setSearch('');
    setCompanyFilter('');
    setRoleFilter('');
    setStatusFilter('');
    setPage(1);
  };

  /* ---- derived KPI data ---- */
  const totalPersonnel = pagination?.total ?? personnel.length;
  const activeToday = personnel.filter((p) => {
    if (!p.lastLoginAt) return false;
    const lastLogin = new Date(p.lastLoginAt);
    const today = new Date();
    return lastLogin.toDateString() === today.toDateString();
  }).length;
  const inactiveThisWeek = personnel.filter((p) => {
    if (!p.lastLoginAt) return true;
    const lastLogin = new Date(p.lastLoginAt);
    const oneWeekAgo = new Date();
    oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);
    return lastLogin < oneWeekAgo;
  }).length;
  const pendingApproval = personnel.filter(
    (p) => p.status === 'PENDING',
  ).length;

  /* ---- loading skeleton ---- */
  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-56 mb-2" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-32" />
          ))}
        </div>
        <Skeleton className="h-64" />
        <Skeleton className="h-14" />
        <Skeleton className="h-96" />
      </div>
    );
  }

  /* ---- company filter options for select ---- */
  const companySelectOptions = [
    { value: '', label: 'All Companies' },
    ...companyOptions.map((c) => ({ value: c.id, label: c.name })),
  ];

  return (
    <div className="space-y-6">
      {/* Breadcrumb */}
      <nav className="text-xs text-n-muted flex items-center gap-2">
        <span>Dashboard</span>
        <span className="text-n-text-sub">/</span>
        <span>Operational Personnel</span>
      </nav>

      {/* Title & Active Crew Badge */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-4xl font-extrabold font-headline tracking-tighter text-primary">
            Operational Personnel
          </h1>
          <p className="text-sm text-n-muted mt-2">
            Manage crew certifications and facility assignments across the fleet.
          </p>
        </div>
        <div className="glass-card ghost-border px-4 py-2 rounded-xl">
          <div className="text-xs text-n-muted">Active Crew</div>
          <div className="text-2xl font-bold text-primary mt-1">
            {formatNumber(personnel.length)}
          </div>
        </div>
      </div>

      {/* KPI Cards - 3 column */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {/* Total Personnel */}
        <div className="glass-card ghost-border rounded-2xl p-6">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-body text-n-text-sub">Total Personnel</h3>
            <span className="material-symbols-outlined text-primary opacity-70">
              group
            </span>
          </div>
          <div className="text-3xl font-extrabold text-primary mb-3">
            {formatNumber(totalPersonnel)}
          </div>
          <div className="w-full h-1.5 bg-primary/20 rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-primary to-primary"
              style={{
                width: '85%',
              }}
            />
          </div>
          <p className="text-xs text-n-muted mt-2">Operational fleet strength</p>
        </div>

        {/* Certified */}
        <div className="glass-card ghost-border rounded-2xl p-6">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-body text-n-text-sub">Certified</h3>
            <span className="material-symbols-outlined text-secondary opacity-70">
              verified
            </span>
          </div>
          <div className="text-3xl font-extrabold text-secondary mb-3">
            {formatNumber(totalPersonnel - pendingApproval)}
          </div>
          <div className="flex gap-2 items-center mb-2">
            <div className="flex-1 h-1.5 bg-secondary/20 rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-secondary to-secondary"
                style={{
                  width: `${((totalPersonnel - pendingApproval) / totalPersonnel) * 100}%`,
                }}
              />
            </div>
            <div className="w-8 h-8 rounded-full bg-secondary/15 flex items-center justify-center">
              <span className="text-xs font-bold text-secondary">
                {Math.round(((totalPersonnel - pendingApproval) / totalPersonnel) * 100)}%
              </span>
            </div>
          </div>
          <p className="text-xs text-n-muted">Active certifications</p>
        </div>

        {/* Inactive (7d+) */}
        <div className="glass-card ghost-border rounded-2xl p-6">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-body text-n-text-sub">Inactive (7d+)</h3>
            <span className="material-symbols-outlined text-tertiary opacity-70">
              schedule
            </span>
          </div>
          <div className="text-3xl font-extrabold text-tertiary mb-3">
            {formatNumber(inactiveThisWeek)}
          </div>
          <div className="w-full h-1.5 bg-tertiary/20 rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-tertiary to-tertiary"
              style={{
                width: totalPersonnel > 0 ? `${Math.round((inactiveThisWeek / totalPersonnel) * 100)}%` : '0%',
              }}
            />
          </div>
          <p className="text-xs text-n-muted mt-2">No login in last 7 days</p>
        </div>
      </div>

      {/* Activity Hours Heatmap */}
      <div className="glass-card ghost-border rounded-2xl p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold font-headline text-n-text">
            Activity Hours
          </h2>
          <select
            value={heatmapCompanyFilter}
            onChange={(e) => setHeatmapCompanyFilter(e.target.value)}
            className="rounded-lg bg-surface-container-low px-3 py-1.5 text-xs text-n-text outline-none transition-shadow duration-150 appearance-none focus:ring-2 focus:ring-primary/40 bg-[length:16px_16px] bg-[right_0.5rem_center] bg-no-repeat bg-[url(&quot;data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' fill='none' stroke='%23999' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m4 6 4 4 4-4'/%3E%3C/svg%3E&quot;)] pr-7"
          >
            <option value="">All Companies</option>
            {companyOptions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        {activityHoursQuery.isLoading ? (
          <div className="flex items-center justify-center h-48">
            <Spinner />
          </div>
        ) : activityData?.heatmap && activityData.heatmap.length > 0 ? (
          <Heatmap data={activityData.heatmap} />
        ) : (
          <div className="flex items-center justify-center h-48 text-sm text-n-muted">
            No activity data available
          </div>
        )}

        {activityData?.peakHours && (
          <div className="flex items-center gap-6 mt-4 text-xs text-n-muted">
            <span>
              Peak hours:{' '}
              <span className="text-n-text font-medium">
                {activityData.peakHours.start}:00 -{' '}
                {activityData.peakHours.end}:00
              </span>
            </span>
            {activityData.averageDailyActive != null && (
              <span>
                Avg daily active:{' '}
                <span className="text-n-text font-medium">
                  {activityData.averageDailyActive}
                </span>
              </span>
            )}
            {activityData.totalActions != null && (
              <span>
                Total actions:{' '}
                <span className="text-n-text font-medium">
                  {formatNumber(activityData.totalActions)}
                </span>
              </span>
            )}
          </div>
        )}
      </div>

      {/* Filter Bar */}
      <FilterBar
        searchValue={search}
        onSearchChange={(v) => {
          setSearch(v);
          setPage(1);
        }}
        searchPlaceholder="Search personnel..."
        filters={[
          {
            key: 'company',
            label: 'Company',
            value: companyFilter,
            onChange: (v) => {
              setCompanyFilter(v);
              setPage(1);
            },
            options: companySelectOptions,
          },
          {
            key: 'role',
            label: 'Role',
            value: roleFilter,
            onChange: (v) => {
              setRoleFilter(v);
              setPage(1);
            },
            options: [
              { value: '', label: 'All Roles' },
              ...TENANT_ROLE_OPTIONS,
            ],
          },
          {
            key: 'status',
            label: 'Status',
            value: statusFilter,
            onChange: (v) => {
              setStatusFilter(v);
              setPage(1);
            },
            options: [
              { value: '', label: 'All Statuses' },
              { value: 'online', label: 'Online' },
              { value: 'offline', label: 'Offline' },
              { value: 'PENDING', label: 'Pending' },
            ],
          },
        ]}
      />

      {/* Personnel Table */}
      <div className="glass-card ghost-border rounded-2xl overflow-hidden">
        {personnel.length === 0 ? (
          <div className="p-8 flex flex-col items-center justify-center py-16 text-center">
            <span className="material-symbols-outlined text-4xl text-n-muted mb-4">
              group
            </span>
            <h3 className="text-base font-semibold text-n-text mb-1">
              No personnel found
            </h3>
            <p className="text-sm text-n-muted max-w-xs mb-4">
              Try adjusting your filters to see results.
            </p>
            <Button variant="ghost" size="sm" onClick={resetFilters}>
              Clear Filters
            </Button>
          </div>
        ) : (
          <>
            <Table>
              <thead>
                <tr className="border-b border-n-text/5">
                  <th className="text-left py-4 px-6 text-xs font-semibold font-body text-n-text-sub uppercase tracking-wide">Personnel</th>
                  <th className="text-left py-4 px-6 text-xs font-semibold font-body text-n-text-sub uppercase tracking-wide">Role</th>
                  <th className="text-left py-4 px-6 text-xs font-semibold font-body text-n-text-sub uppercase tracking-wide">Assigned Facility</th>
                  <th className="text-right py-4 px-6 text-xs font-semibold font-body text-n-text-sub uppercase tracking-wide">View</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-n-text/5">
                {personnel.map((person) => {
                  const isOnline = person.lastLoginAt
                    ? new Date(person.lastLoginAt).getTime() >
                      Date.now() - 15 * 60 * 1000
                    : false;

                  return (
                    <tr
                      key={person.id}
                      className="cursor-pointer hover:bg-surface-container-low/50 transition-colors"
                      onClick={() => openSlideOver(person)}
                    >
                      <td className="py-4 px-6">
                        <div className="flex items-center gap-3">
                          <div className="flex items-center justify-center w-10 h-10 rounded-lg bg-primary/15 text-primary text-sm font-bold uppercase shrink-0">
                            {person.name.charAt(0)}
                          </div>
                          <div className="min-w-0">
                            <p className="text-n-text font-medium truncate font-body">
                              {person.name}
                            </p>
                            <p className="text-xs text-n-muted truncate">
                              {person.email}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="py-4 px-6 text-n-text font-body">
                        <span className="inline-block px-2.5 py-1 rounded-lg bg-primary/10 text-primary text-xs font-medium">
                          {person.rankName ?? person.role}
                        </span>
                      </td>
                      <td className="py-4 px-6 text-n-text-sub font-body">
                        {person.companyName}
                      </td>
                      <td className="py-4 px-6 text-right">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            openSlideOver(person);
                          }}
                          className="p-1.5 rounded-lg text-n-muted hover:text-primary hover:bg-primary/10 transition-colors"
                        >
                          <span className="material-symbols-outlined text-base">
                            visibility
                          </span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>

            {/* Pagination */}
            {pagination && pagination.totalPages > 1 && (
              <div className="flex justify-center pt-4 pb-4">
                <Pagination
                  page={pagination.page}
                  totalPages={pagination.totalPages}
                  onPageChange={setPage}
                />
              </div>
            )}
          </>
        )}
      </div>

      {/* SlideOver - Person Detail */}
      <SlideOver
        isOpen={slideOverOpen}
        onClose={closeSlideOver}
        title={selectedPerson?.name ?? 'Personnel Details'}
      >
        {selectedPerson && (
          <div className="space-y-6">
            {/* Header - Photo/Avatar */}
            <div>
              <div className="flex items-center justify-center w-20 h-20 rounded-2xl bg-primary/15 text-primary text-3xl font-bold uppercase mb-4">
                {selectedPerson.name.charAt(0)}
              </div>
              <h3 className="text-xl font-bold font-headline text-n-text mb-1">
                {selectedPerson.name}
              </h3>
              <p className="text-sm font-body text-n-text-sub mb-0.5">
                {selectedPerson.rankName ?? selectedPerson.role}
              </p>
              <p className="text-xs text-n-muted">
                {selectedPerson.companyName}
              </p>
            </div>

            {/* Role Badge */}
            <div className="inline-block px-3 py-1 rounded-lg bg-primary/10 text-primary text-xs font-semibold font-body">
              {selectedPerson.rankName ?? selectedPerson.role}
            </div>

            {/* Performance Score */}
            <div className="glass-card ghost-border rounded-xl p-4">
              <div className="flex items-center justify-between mb-2">
                <h4 className="text-xs font-semibold font-body text-n-text-sub uppercase">
                  Performance Score
                </h4>
                <span className="text-lg font-bold text-n-muted">
                  --
                </span>
              </div>
              <div className="w-full h-2 bg-primary/20 rounded-full overflow-hidden">
                <div className="h-full bg-gradient-to-r from-primary to-primary w-0" />
              </div>
              <p className="text-xs text-n-muted mt-1">Performance data not yet available</p>
            </div>

            {/* Training Progress */}
            <div className="glass-card ghost-border rounded-xl p-4">
              <h4 className="text-xs font-semibold font-body text-n-text-sub uppercase mb-3">
                Training Progress
              </h4>
              <div className="space-y-3">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xs font-body text-n-text">Basic Safety</span>
                    <span className="text-xs text-n-muted">100%</span>
                  </div>
                  <div className="w-full h-1.5 bg-secondary/20 rounded-full overflow-hidden">
                    <div className="h-full bg-secondary w-full" />
                  </div>
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xs font-body text-n-text">Advanced Systems</span>
                    <span className="text-xs text-n-muted">75%</span>
                  </div>
                  <div className="w-full h-1.5 bg-tertiary/20 rounded-full overflow-hidden">
                    <div className="h-full bg-tertiary w-3/4" />
                  </div>
                </div>
              </div>
            </div>

            {/* Details */}
            <div className="glass-card ghost-border rounded-xl p-4">
              <h4 className="text-xs font-semibold font-body text-n-text-sub uppercase mb-3">
                Details
              </h4>
              <div className="space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-n-text-sub">Organization</span>
                  <span className="text-n-text font-medium">{selectedPerson.companyName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-n-text-sub">Facility</span>
                  <span className="text-n-text font-medium">Main Port</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-n-text-sub">Email</span>
                  <span className="text-n-text font-medium">{selectedPerson.email}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-n-text-sub">Last Active</span>
                  <span className="text-n-text font-medium">
                    {selectedPerson.lastLoginAt
                      ? relativeTime(selectedPerson.lastLoginAt)
                      : 'Never'}
                  </span>
                </div>
              </div>
            </div>

            {/* Recent Activity */}
            <div>
              <h4 className="text-xs font-semibold font-body text-n-text-sub uppercase mb-3">
                Recent Activity
              </h4>
              <div className="flex flex-col items-center justify-center py-6 text-center">
                <span className="material-symbols-outlined text-2xl text-n-muted mb-2">history</span>
                <p className="text-xs text-n-muted">
                  Activity tracking coming soon
                </p>
              </div>
            </div>

            {/* Edit Form */}
            {editMode && (
              <div className="glass-card ghost-border rounded-xl p-4 space-y-3">
                <h4 className="text-xs font-semibold font-body text-n-text-sub uppercase mb-2">
                  Edit Profile
                </h4>
                <div>
                  <label className="text-xs text-n-text-sub block mb-1">Name</label>
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="w-full h-9 rounded-lg bg-surface-container-low px-3 text-sm text-[color:var(--cm-on-surface)] border border-[color:var(--cm-outline-variant)] focus:border-primary/50 focus:ring-1 focus:ring-primary/20 outline-none transition-all"
                  />
                </div>
                <div>
                  <label className="text-xs text-n-text-sub block mb-1">Role</label>
                  <select
                    value={editRole}
                    onChange={(e) => setEditRole(e.target.value)}
                    className="w-full h-9 rounded-lg bg-surface-container-low px-3 text-sm text-[color:var(--cm-on-surface)] border border-[color:var(--cm-outline-variant)] focus:border-primary/50 focus:ring-1 focus:ring-primary/20 outline-none transition-all appearance-none"
                  >
                    {TENANT_ROLE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </div>
                <div className="flex gap-2 pt-2">
                  <Button
                    variant="primary"
                    size="sm"
                    className="flex-1"
                    loading={updateMutation.isPending}
                    onClick={handleSaveProfile}
                  >
                    Save Changes
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="flex-1"
                    onClick={() => setEditMode(false)}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {/* Deactivate Confirmation */}
            {confirmDeactivate && (
              <div className="glass-card ghost-border rounded-xl p-4 border-red-500/30">
                <p className="text-sm text-[color:var(--cm-on-surface)] mb-3">
                  Are you sure you want to deactivate <strong>{selectedPerson.name}</strong>? This will revoke all their active sessions.
                </p>
                <div className="flex gap-2">
                  <Button
                    variant="danger"
                    size="sm"
                    className="flex-1"
                    loading={deactivateMutation.isPending}
                    onClick={handleDeactivate}
                  >
                    Confirm Deactivate
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="flex-1"
                    onClick={() => setConfirmDeactivate(false)}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {/* Action Buttons */}
            {!editMode && !confirmDeactivate && (
              <div className="flex gap-2 pt-4">
                <Button variant="primary" className="flex-1" onClick={startEdit}>
                  Update Profile
                </Button>
                <Button
                  variant="ghost"
                  className="flex-1"
                  onClick={() => setConfirmDeactivate(true)}
                  disabled={!selectedPerson.isActive}
                >
                  {selectedPerson.isActive ? 'Deactivate' : 'Already Inactive'}
                </Button>
              </div>
            )}
          </div>
        )}
      </SlideOver>
    </div>
  );
};

export default PersonnelTracking;
