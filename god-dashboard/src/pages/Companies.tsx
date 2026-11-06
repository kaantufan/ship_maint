import React, { useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { SlideOver } from '@/components/ui/SlideOver';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Spinner } from '@/components/ui/Spinner';
import { Table } from '@/components/ui/Table';
import { EmptyState } from '@/components/ui/EmptyState';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { FilterBar } from '@/components/shared/FilterBar';
import { Pagination } from '@/components/shared/Pagination';
import {
  useCompanies,
  useCreateCompany,
  useSuspendCompany,
  useActivateCompany,
  useImpersonate,
  useDashboardOverview,
} from '@/hooks';
import { formatNumber, relativeTime } from '@/utils/formatters';
import { useToastStore } from '@/stores/toastStore';
import type { Company } from '@/types/api';

const PLAN_BADGE_VARIANT: Record<string, 'default' | 'info' | 'warning' | 'success'> = {
  basic: 'default',
  pro: 'info',
  enterprise: 'warning',
};

const Skeleton: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div className={`animate-pulse rounded-xl bg-n-panel-alt ${className}`} />
);

const Companies: React.FC = () => {
  /* ---- state ---- */
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [planFilter, setPlanFilter] = useState('');

  const [selectedCompany, setSelectedCompany] = useState<Company | null>(null);
  const [slideOverOpen, setSlideOverOpen] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [shadowDialogOpen, setShadowDialogOpen] = useState(false);
  const [shadowPassword, setShadowPassword] = useState('');
  const [dropdownOpenId, setDropdownOpenId] = useState<string | null>(null);

  // Create form state
  const [formName, setFormName] = useState('');
  const [formSubdomain, setFormSubdomain] = useState('');
  const [formPlan, setFormPlan] = useState('basic');
  const [formAdminName, setFormAdminName] = useState('');
  const [formAdminEmail, setFormAdminEmail] = useState('');
  const [formTempPassword, setFormTempPassword] = useState('');

  /* ---- hooks ---- */
  const addToast = useToastStore((s) => s.addToast);

  const companiesQuery = useCompanies({
    page,
    limit: 15,
    search: search || undefined,
    status: statusFilter || undefined,
    plan: planFilter || undefined,
  });
  const overviewQuery = useDashboardOverview();
  const createCompany = useCreateCompany();
  const suspendCompany = useSuspendCompany();
  const activateCompany = useActivateCompany();
  const impersonate = useImpersonate();

  const companies = companiesQuery.data?.data ?? [];
  const pagination = companiesQuery.data?.pagination;
  const overview = overviewQuery.data;

  const isLoading = companiesQuery.isLoading || overviewQuery.isLoading;

  /* ---- helpers ---- */
  const openSlideOver = (company: Company) => {
    setSelectedCompany(company);
    setSlideOverOpen(true);
    setDropdownOpenId(null);
  };

  const closeSlideOver = () => {
    setSlideOverOpen(false);
    setSelectedCompany(null);
  };

  const handleShadowMode = () => {
    if (!selectedCompany) return;
    impersonate.mutate(
      { id: selectedCompany.id, confirmPassword: shadowPassword },
      {
        onSuccess: (data: { token?: string; url?: string }) => {
          setShadowDialogOpen(false);
          setShadowPassword('');
          addToast('success', `Shadow mode activated for ${selectedCompany.name}`);
          if (data?.url) window.open(data.url, '_blank');
        },
        onError: () => {
          addToast('error', 'Shadow mode failed. Check your password.');
        },
      },
    );
  };

  const handleSuspendToggle = (company: Company) => {
    if (company.status === 'suspended') {
      activateCompany.mutate(company.id, {
        onSuccess: () => addToast('success', `${company.name} activated.`),
        onError: () => addToast('error', 'Failed to activate company.'),
      });
    } else {
      suspendCompany.mutate(company.id, {
        onSuccess: () => addToast('success', `${company.name} suspended.`),
        onError: () => addToast('error', 'Failed to suspend company.'),
      });
    }
    setDropdownOpenId(null);
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    createCompany.mutate(
      {
        name: formName,
        subdomain: formSubdomain,
        plan: formPlan as Company['plan'],
      } as Partial<Company>,
      {
        onSuccess: () => {
          setCreateModalOpen(false);
          setFormName('');
          setFormSubdomain('');
          setFormPlan('basic');
          setFormAdminName('');
          setFormAdminEmail('');
          setFormTempPassword('');
          addToast('success', `Company "${formName}" created successfully.`);
        },
        onError: () => {
          addToast('error', 'Failed to create company.');
        },
      },
    );
  };

  const resetFilters = () => {
    setSearch('');
    setStatusFilter('');
    setPlanFilter('');
    setPage(1);
  };

  /* ---- loading skeleton ---- */
  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-48 mb-2" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-32" />
          ))}
        </div>
        <Skeleton className="h-14" />
        <Skeleton className="h-96" />
      </div>
    );
  }

  /* ---- derived KPI data ---- */
  const totalCompanies = overview?.totalCompanies ?? companies.length;
  const activeCompanies = overview?.activeCompanies ?? companies.filter(c => c.status === 'active').length;
  const suspendedCompanies = overview?.suspendedCompanies ?? companies.filter(c => c.status === 'suspended').length;
  const newThisMonth = overview?.recentTenants?.length ?? 0;

  return (
    <div className="space-y-8">
      {/* Breadcrumb */}
      <div className="text-xs font-semibold uppercase tracking-widest text-text-on-surface-variant">
        Dashboard &gt; Companies
      </div>

      {/* Page Header */}
      <div className="space-y-2">
        <h1 className="text-4xl font-extrabold tracking-tighter text-primary font-headline">
          Company Management
        </h1>
        <p className="text-text-on-surface-variant">
          Manage tenant organizations and their operational parameters.
        </p>
      </div>

      {/* Actions */}
      <div className="flex gap-3">
        <Button
          variant="secondary"
          size="md"
          className="bg-surface-container-high"
          onClick={() => setPage(1)}
        >
          <span className="material-symbols-outlined text-lg">tune</span>
          Filters
        </Button>
        <Button
          size="md"
          className="bg-gradient-to-r from-primary-container to-secondary text-white hover:opacity-90 transition-opacity"
          onClick={() => setCreateModalOpen(true)}
        >
          <span className="material-symbols-outlined text-lg">add</span>
          New Company
        </Button>
      </div>

      {/* KPI Cards - Glass Card Style */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Active Tenants */}
        <div className="glass-card ghost-border rounded-2xl p-6 relative overflow-hidden">
          <div className="absolute left-0 top-0 bottom-0 w-1 bg-primary"></div>
          <div className="flex items-start justify-between">
            <div className="flex-1">
              <p className="text-text-on-surface-variant text-sm font-medium mb-2">
                Active Tenants
              </p>
              <p className="text-3xl font-bold text-primary tracking-tight">
                {formatNumber(activeCompanies)}
              </p>
            </div>
            <span className="material-symbols-outlined text-primary text-2xl">
              business
            </span>
          </div>
        </div>

        {/* Fleet Total */}
        <div className="glass-card ghost-border rounded-2xl p-6 relative overflow-hidden">
          <div className="absolute left-0 top-0 bottom-0 w-1 bg-secondary"></div>
          <div className="flex items-start justify-between">
            <div className="flex-1">
              <p className="text-text-on-surface-variant text-sm font-medium mb-2">
                Platform Total
              </p>
              <p className="text-3xl font-bold text-secondary tracking-tight">
                {formatNumber(totalCompanies)}
              </p>
            </div>
            <span className="material-symbols-outlined text-secondary text-2xl">
              directions_boat
            </span>
          </div>
        </div>

        {/* Suspended */}
        <div className="glass-card ghost-border rounded-2xl p-6 relative overflow-hidden">
          <div className="absolute left-0 top-0 bottom-0 w-1 bg-error"></div>
          <div className="flex items-start justify-between">
            <div className="flex-1">
              <p className="text-text-on-surface-variant text-sm font-medium mb-2">
                Suspended
              </p>
              <p className="text-3xl font-bold text-error tracking-tight">
                {formatNumber(suspendedCompanies)}
              </p>
            </div>
            <span className="material-symbols-outlined text-error text-2xl">
              pause_circle
            </span>
          </div>
        </div>

        {/* New This Month */}
        <div className="glass-card ghost-border rounded-2xl p-6 relative overflow-hidden">
          <div className="absolute left-0 top-0 bottom-0 w-1 bg-tertiary"></div>
          <div className="flex items-start justify-between">
            <div className="flex-1">
              <p className="text-text-on-surface-variant text-sm font-medium mb-2">
                New This Month
              </p>
              <p className="text-3xl font-bold text-tertiary tracking-tight">
                {formatNumber(newThisMonth)}
              </p>
            </div>
            <span className="material-symbols-outlined text-tertiary text-2xl">
              calendar_today
            </span>
          </div>
        </div>
      </div>

      {/* Filter Bar */}
      <FilterBar
        searchValue={search}
        onSearchChange={(v) => {
          setSearch(v);
          setPage(1);
        }}
        searchPlaceholder="Search companies..."
        filters={[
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
              { value: 'active', label: 'Active' },
              { value: 'suspended', label: 'Suspended' },
              { value: 'trial', label: 'Trial' },
            ],
          },
          {
            key: 'plan',
            label: 'Plan',
            value: planFilter,
            onChange: (v) => {
              setPlanFilter(v);
              setPage(1);
            },
            options: [
              { value: '', label: 'All Plans' },
              { value: 'basic', label: 'Basic' },
              { value: 'pro', label: 'Pro' },
              { value: 'enterprise', label: 'Enterprise' },
            ],
          },
        ]}
      />

      {/* Company Table */}
      {companies.length === 0 ? (
        <div className="glass-card ghost-border rounded-2xl p-12 text-center">
          <span className="material-symbols-outlined text-5xl text-text-on-surface-variant mb-4 block">
            business
          </span>
          <h3 className="text-lg font-semibold text-primary mb-2">
            No companies found
          </h3>
          <p className="text-text-on-surface-variant mb-6">
            Try adjusting your filters or create a new company.
          </p>
          <Button variant="ghost" size="sm" onClick={resetFilters}>
            Clear Filters
          </Button>
        </div>
      ) : (
        <>
          <div className="glass-card ghost-border rounded-2xl overflow-hidden">
            <Table>
              <thead>
                <tr className="border-b border-surface-outline/30">
                  <th className="text-left font-semibold text-primary text-sm uppercase tracking-wide px-6 py-4">
                    Company Entity
                  </th>
                  <th className="text-left font-semibold text-primary text-sm uppercase tracking-wide px-6 py-4">
                    Plan
                  </th>
                  <th className="text-left font-semibold text-primary text-sm uppercase tracking-wide px-6 py-4">
                    Users
                  </th>
                  <th className="text-left font-semibold text-primary text-sm uppercase tracking-wide px-6 py-4">
                    Facilities
                  </th>
                  <th className="text-left font-semibold text-primary text-sm uppercase tracking-wide px-6 py-4">
                    Joined Date
                  </th>
                  <th className="text-left font-semibold text-primary text-sm uppercase tracking-wide px-6 py-4">
                    Status
                  </th>
                  <th className="text-right font-semibold text-primary text-sm uppercase tracking-wide px-6 py-4">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-outline/30">
                {companies.map((company) => (
                  <tr
                    key={company.id}
                    className="cursor-pointer hover:bg-surface-container-low/50 transition-colors"
                    onClick={() => openSlideOver(company)}
                  >
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-3">
                        <div className="flex items-center justify-center w-10 h-10 rounded-xl bg-surface-container-high text-primary text-sm font-bold uppercase shrink-0 font-headline">
                          {company.name.charAt(0)}
                        </div>
                        <div className="min-w-0">
                          <p className="text-primary font-semibold truncate font-headline">
                            {company.name}
                          </p>
                          <p className="text-xs text-text-on-surface-variant truncate">
                            {company.subdomain}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <Badge variant={PLAN_BADGE_VARIANT[company.plan] ?? 'default'}>
                        {company.plan}
                      </Badge>
                    </td>
                    <td className="px-6 py-4 text-primary">
                      {company._count?.users ?? 0}
                    </td>
                    <td className="px-6 py-4 text-primary">
                      {company._count?.facilities ?? 0}
                    </td>
                    <td className="px-6 py-4 text-text-on-surface-variant text-sm">
                      {company.createdAt ? relativeTime(company.createdAt) : '--'}
                    </td>
                    <td className="px-6 py-4">
                      <StatusBadge status={company.status} />
                    </td>
                    <td className="px-6 py-4 text-right">
                      <div className="relative inline-block">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setDropdownOpenId(
                              dropdownOpenId === company.id ? null : company.id,
                            );
                          }}
                          className="p-2 rounded-lg text-text-on-surface-variant hover:text-primary hover:bg-surface-container-high transition-colors"
                        >
                          <span className="material-symbols-outlined">
                            more_vert
                          </span>
                        </button>

                        {dropdownOpenId === company.id && (
                          <div className="absolute right-0 top-full mt-2 z-30 w-48 rounded-xl glass-card ghost-border py-1 shadow-xl">
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedCompany(company);
                                setShadowDialogOpen(true);
                                setDropdownOpenId(null);
                              }}
                              className="flex items-center gap-3 w-full px-4 py-2.5 text-sm text-primary hover:bg-surface-container-low transition-colors font-body"
                            >
                              <span className="material-symbols-outlined text-lg">
                                visibility
                              </span>
                              Shadow Mode
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                openSlideOver(company);
                              }}
                              className="flex items-center gap-3 w-full px-4 py-2.5 text-sm text-primary hover:bg-surface-container-low transition-colors font-body"
                            >
                              <span className="material-symbols-outlined text-lg">
                                edit
                              </span>
                              Edit
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                handleSuspendToggle(company);
                              }}
                              className="flex items-center gap-3 w-full px-4 py-2.5 text-sm text-primary hover:bg-surface-container-low transition-colors font-body"
                            >
                              {company.status === 'suspended' ? (
                                <>
                                  <span className="material-symbols-outlined text-lg">
                                    play_circle
                                  </span>
                                  Activate
                                </>
                              ) : (
                                <>
                                  <span className="material-symbols-outlined text-lg">
                                    pause_circle
                                  </span>
                                  Suspend
                                </>
                              )}
                            </button>
                          </div>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>

          {/* Pagination */}
          {pagination && pagination.totalPages > 1 && (
            <div className="flex justify-center pt-4">
              <Pagination
                page={pagination.page}
                totalPages={pagination.totalPages}
                onPageChange={setPage}
              />
            </div>
          )}
        </>
      )}

      {/* SlideOver - Company Detail */}
      <SlideOver
        isOpen={slideOverOpen}
        onClose={closeSlideOver}
        title={selectedCompany?.name ?? 'Company Details'}
      >
        {selectedCompany && (
          <div className="space-y-6">
            {/* Header */}
            <div className="flex items-center gap-4">
              <div className="flex items-center justify-center w-16 h-16 rounded-xl bg-surface-container-high text-primary text-2xl font-bold uppercase shrink-0 font-headline">
                {selectedCompany.name.charAt(0)}
              </div>
              <div className="flex-1">
                <h3 className="text-primary font-bold font-headline mb-2">
                  {selectedCompany.name}
                </h3>
                <div className="flex items-center gap-2">
                  <StatusBadge status={selectedCompany.status} />
                  <Badge
                    variant={
                      PLAN_BADGE_VARIANT[selectedCompany.plan] ?? 'default'
                    }
                  >
                    {selectedCompany.plan}
                  </Badge>
                </div>
              </div>
            </div>

            {/* Stats Grid */}
            <div className="space-y-3">
              <h4 className="text-sm font-semibold uppercase tracking-wide text-text-on-surface-variant">
                Operational Stats
              </h4>
              <div className="grid grid-cols-2 gap-3">
                <div className="glass-card ghost-border rounded-xl p-4">
                  <span className="material-symbols-outlined text-primary text-xl mb-2 block">
                    people
                  </span>
                  <p className="text-2xl font-bold text-primary tracking-tight">
                    {selectedCompany._count?.users ?? 0}
                  </p>
                  <p className="text-xs text-text-on-surface-variant mt-1">
                    Users
                  </p>
                </div>
                <div className="glass-card ghost-border rounded-xl p-4">
                  <span className="material-symbols-outlined text-secondary text-xl mb-2 block">
                    location_city
                  </span>
                  <p className="text-2xl font-bold text-secondary tracking-tight">
                    {selectedCompany._count?.facilities ?? 0}
                  </p>
                  <p className="text-xs text-text-on-surface-variant mt-1">
                    Facilities
                  </p>
                </div>
                <div className="glass-card ghost-border rounded-xl p-4">
                  <span className="material-symbols-outlined text-tertiary text-xl mb-2 block">
                    assignment
                  </span>
                  <p className="text-2xl font-bold text-tertiary tracking-tight">
                    --
                  </p>
                  <p className="text-xs text-text-on-surface-variant mt-1">
                    Work Orders
                  </p>
                </div>
                <div className="glass-card ghost-border rounded-xl p-4">
                  <span className="material-symbols-outlined text-error text-xl mb-2 block">
                    error
                  </span>
                  <p className="text-2xl font-bold text-error tracking-tight">
                    --
                  </p>
                  <p className="text-xs text-text-on-surface-variant mt-1">
                    Errors
                  </p>
                </div>
              </div>
            </div>

            {/* Company Info */}
            <div className="space-y-3">
              <h4 className="text-sm font-semibold uppercase tracking-wide text-text-on-surface-variant">
                Company Info
              </h4>
              <div className="glass-card ghost-border rounded-xl p-4 space-y-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-text-on-surface-variant mb-1">
                    Subdomain
                  </p>
                  <p className="text-primary font-body">
                    {selectedCompany.subdomain}
                  </p>
                </div>
                <div className="border-t border-surface-outline/30 pt-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-text-on-surface-variant mb-1">
                    Plan
                  </p>
                  <p className="text-primary font-body capitalize">
                    {selectedCompany.plan}
                  </p>
                </div>
                <div className="border-t border-surface-outline/30 pt-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-text-on-surface-variant mb-1">
                    Status
                  </p>
                  <p className="text-primary font-body capitalize">
                    {selectedCompany.status}
                  </p>
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="space-y-2 pt-4">
              <Button
                className="w-full"
                variant="secondary"
                onClick={() => {
                  setShadowDialogOpen(true);
                }}
              >
                <span className="material-symbols-outlined">visibility</span>
                Shadow Mode
              </Button>
              <Button className="w-full" variant="secondary">
                <span className="material-symbols-outlined">edit</span>
                Edit Details
              </Button>
              <Button
                className="w-full"
                variant={
                  selectedCompany.status === 'suspended' ? 'primary' : 'danger'
                }
                onClick={() => handleSuspendToggle(selectedCompany)}
              >
                {selectedCompany.status === 'suspended' ? (
                  <>
                    <span className="material-symbols-outlined">
                      play_circle
                    </span>
                    Activate
                  </>
                ) : (
                  <>
                    <span className="material-symbols-outlined">
                      pause_circle
                    </span>
                    Suspend
                  </>
                )}
              </Button>
            </div>
          </div>
        )}
      </SlideOver>

      {/* Shadow Mode Confirm Dialog */}
      <Modal
        isOpen={shadowDialogOpen}
        onClose={() => {
          setShadowDialogOpen(false);
          setShadowPassword('');
        }}
        title="Confirm Shadow Mode Access"
        size="sm"
      >
        <p className="text-sm text-text-on-surface-variant mb-4">
          Enter your password to confirm shadow access to{' '}
          <span className="text-primary font-semibold">
            {selectedCompany?.name}
          </span>
          . This action is logged for audit purposes.
        </p>
        <Input
          label="Password"
          type="password"
          value={shadowPassword}
          onChange={(e) => setShadowPassword(e.target.value)}
          placeholder="Enter your password"
        />
        <div className="flex items-center justify-end gap-3 mt-6">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setShadowDialogOpen(false);
              setShadowPassword('');
            }}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            loading={impersonate.isPending}
            disabled={!shadowPassword}
            onClick={handleShadowMode}
          >
            Confirm
          </Button>
        </div>
      </Modal>

      {/* Create Company Modal */}
      <Modal
        isOpen={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        title="Create New Company"
        size="lg"
      >
        <form onSubmit={handleCreateSubmit} className="space-y-4">
          <Input
            label="Company Name"
            value={formName}
            onChange={(e) => setFormName(e.target.value)}
            placeholder="Acme Operations Ltd."
            required
          />
          <Input
            label="Subdomain"
            value={formSubdomain}
            onChange={(e) => setFormSubdomain(e.target.value)}
            placeholder="acme"
            required
          />
          <Select
            label="Plan"
            value={formPlan}
            onChange={(e) => setFormPlan(e.target.value)}
            options={[
              { value: 'basic', label: 'Basic' },
              { value: 'pro', label: 'Pro' },
              { value: 'enterprise', label: 'Enterprise' },
            ]}
          />
          <Input
            label="Admin Name"
            value={formAdminName}
            onChange={(e) => setFormAdminName(e.target.value)}
            placeholder="John Doe"
            required
          />
          <Input
            label="Admin Email"
            type="email"
            value={formAdminEmail}
            onChange={(e) => setFormAdminEmail(e.target.value)}
            placeholder="admin@acme.com"
            required
          />
          <Input
            label="Temporary Password"
            type="password"
            value={formTempPassword}
            onChange={(e) => setFormTempPassword(e.target.value)}
            placeholder="Minimum 8 characters"
            required
          />

          <div className="flex items-center justify-end gap-3 pt-4">
            <Button
              variant="ghost"
              size="sm"
              type="button"
              onClick={() => setCreateModalOpen(false)}
            >
              Cancel
            </Button>
            <Button size="sm" type="submit" loading={createCompany.isPending}>
              Create Company
            </Button>
          </div>
        </form>
      </Modal>

      {/* Click-away listener for dropdowns */}
      {dropdownOpenId && (
        <div
          className="fixed inset-0 z-20"
          onClick={() => setDropdownOpenId(null)}
        />
      )}
    </div>
  );
};

export default Companies;
