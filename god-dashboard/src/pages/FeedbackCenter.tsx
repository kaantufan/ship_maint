import React, { useState } from 'react';
import {
  MessageSquare,
  AlertCircle,
  Clock,
  Timer,
  Bug,
  Lightbulb,
  Sparkles,
  HelpCircle,
  Inbox,
} from 'lucide-react';
import { KPICard } from '@/components/shared/KPICard';
import { Pagination } from '@/components/shared/Pagination';
import { Card } from '@/components/ui/Card';
import { Badge, type BadgeProps } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { SlideOver } from '@/components/ui/SlideOver';
import { EmptyState } from '@/components/ui/EmptyState';
import { useFeedbackList, useUpdateFeedback } from '@/hooks';
import { useToastStore } from '@/stores/toastStore';
import { formatNumber, relativeTime } from '@/utils/formatters';
import type { Feedback } from '@/types/api';

/* ---------- constants ---------- */

const FEEDBACK_TYPES = ['BUG', 'FEATURE_REQUEST', 'IMPROVEMENT', 'OTHER'] as const;
const FEEDBACK_STATUSES = ['NEW', 'REVIEWED', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED'] as const;

const typeConfig: Record<
  Feedback['type'],
  { icon: React.FC<{ className?: string }>; variant: BadgeProps['variant']; label: string }
> = {
  BUG:             { icon: Bug,       variant: 'danger',  label: 'Bug' },
  FEATURE_REQUEST: { icon: Lightbulb, variant: 'info',    label: 'Feature' },
  IMPROVEMENT:     { icon: Sparkles,  variant: 'warning', label: 'Improvement' },
  OTHER:           { icon: HelpCircle, variant: 'default', label: 'Other' },
};

const statusVariant: Record<Feedback['status'], BadgeProps['variant']> = {
  NEW:         'danger',
  REVIEWED:    'info',
  IN_PROGRESS: 'warning',
  RESOLVED:    'success',
  DISMISSED:   'default',
};

/* ---------- skeleton ---------- */

const Skeleton: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div className={`animate-pulse rounded-xl bg-n-panel-alt ${className}`} />
);

/* ---------- component ---------- */

const FeedbackCenter: React.FC = () => {
  const [page, setPage] = useState(1);
  const [typeFilter, setTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [companyFilter, setCompanyFilter] = useState('');
  const [selectedFeedback, setSelectedFeedback] = useState<Feedback | null>(null);
  const [adminNote, setAdminNote] = useState('');

  const addToast = useToastStore((s) => s.addToast);

  const feedbackQuery = useFeedbackList({
    page,
    limit: 20,
    type: typeFilter || undefined,
    status: statusFilter || undefined,
    companyId: companyFilter || undefined,
  });

  const updateMutation = useUpdateFeedback();

  const isLoading = feedbackQuery.isLoading;

  /* ---------- derived ---------- */

  const feedbackList = feedbackQuery.data?.data ?? [];
  const pagination = feedbackQuery.data?.pagination;

  // KPI calculations
  const totalCount = pagination?.total ?? 0;
  const newCount = feedbackList.filter((f) => f.status === 'NEW').length;
  const inProgressCount = feedbackList.filter((f) => f.status === 'IN_PROGRESS').length;

  // Unique companies for filter
  const companies = Array.from(
    new Map(
      feedbackList
        .filter((f) => f.company)
        .map((f) => [f.company!.id, f.company!.name]),
    ),
  );

  /* ---------- handlers ---------- */

  const openSlideOver = (fb: Feedback) => {
    setSelectedFeedback(fb);
    setAdminNote(fb.adminNote ?? '');
  };

  const closeSlideOver = () => {
    setSelectedFeedback(null);
    setAdminNote('');
  };

  const handleStatusChange = (id: string, status: string) => {
    updateMutation.mutate(
      { id, data: { status } },
      {
        onSuccess: () => {
          addToast('success', `Status updated to ${status}`);
          if (selectedFeedback?.id === id) {
            setSelectedFeedback((prev) => (prev ? { ...prev, status: status as Feedback['status'] } : null));
          }
        },
        onError: () => addToast('error', 'Failed to update status'),
      },
    );
  };

  const handleSaveNote = () => {
    if (!selectedFeedback) return;
    updateMutation.mutate(
      { id: selectedFeedback.id, data: { adminNote } },
      {
        onSuccess: () => {
          addToast('success', 'Admin note saved');
          setSelectedFeedback((prev) => (prev ? { ...prev, adminNote } : null));
        },
        onError: () => addToast('error', 'Failed to save note'),
      },
    );
  };

  /* ---------- loading ---------- */

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-56 mb-2" />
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

  if (feedbackQuery.isError) {
    return (
      <div className="flex items-center gap-3 rounded-xl bg-red-500/10 p-5 text-n-crit">
        <AlertCircle className="w-5 h-5 shrink-0" />
        <p className="text-sm">Failed to load feedback data. Please try refreshing the page.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Title */}
      <div>
        <h1 className="text-2xl font-bold text-n-text">Feedback Center</h1>
        <p className="mt-1 text-sm text-n-muted">
          User feedback, feature requests, and bug reports
        </p>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KPICard
          title="Total Feedback"
          value={formatNumber(totalCount)}
          icon={MessageSquare}
          accentColor="cyan"
          trend={null}
        />
        <KPICard
          title="New / Unreviewed"
          value={formatNumber(newCount)}
          icon={AlertCircle}
          accentColor="red"
          trend={null}
        />
        <KPICard
          title="In Progress"
          value={formatNumber(inProgressCount)}
          icon={Clock}
          accentColor="gold"
          trend={null}
        />
        <KPICard
          title="Avg Resolution Time"
          value="--"
          icon={Timer}
          accentColor="green"
          trend={null}
        />
      </div>

      {/* Filters + Table */}
      <Card>
        <div className="flex flex-wrap items-center gap-3 mb-4">
          <select
            value={typeFilter}
            onChange={(e) => { setTypeFilter(e.target.value); setPage(1); }}
            className="rounded-lg bg-n-panel-alt px-3 py-2 text-sm text-n-text outline-none appearance-none focus:ring-2 focus:ring-[var(--n-accent)]/40 pr-8"
            aria-label="Type filter"
          >
            <option value="">All Types</option>
            {FEEDBACK_TYPES.map((t) => (
              <option key={t} value={t}>{typeConfig[t].label}</option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
            className="rounded-lg bg-n-panel-alt px-3 py-2 text-sm text-n-text outline-none appearance-none focus:ring-2 focus:ring-[var(--n-accent)]/40 pr-8"
            aria-label="Status filter"
          >
            <option value="">All Statuses</option>
            {FEEDBACK_STATUSES.map((s) => (
              <option key={s} value={s}>{s.replace('_', ' ')}</option>
            ))}
          </select>

          <select
            value={companyFilter}
            onChange={(e) => { setCompanyFilter(e.target.value); setPage(1); }}
            className="rounded-lg bg-n-panel-alt px-3 py-2 text-sm text-n-text outline-none appearance-none focus:ring-2 focus:ring-[var(--n-accent)]/40 pr-8"
            aria-label="Company filter"
          >
            <option value="">All Companies</option>
            {companies.map(([id, name]) => (
              <option key={id} value={id}>{name}</option>
            ))}
          </select>
        </div>

        {feedbackList.length === 0 ? (
          <EmptyState
            icon={Inbox}
            title="No feedback found"
            description="No feedback matches the current filters."
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-n-muted">
                    <th className="py-3 pr-3 font-medium">Type</th>
                    <th className="py-3 pr-3 font-medium">Title</th>
                    <th className="py-3 pr-3 font-medium">Company</th>
                    <th className="py-3 pr-3 font-medium">Submitted By</th>
                    <th className="py-3 pr-3 font-medium">Date</th>
                    <th className="py-3 pr-3 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="text-n-text-sub">
                  {feedbackList.map((fb) => {
                    const tc = typeConfig[fb.type];
                    const TypeIcon = tc.icon;
                    return (
                      <tr
                        key={fb.id}
                        onClick={() => openSlideOver(fb)}
                        className="cursor-pointer transition-colors hover:bg-n-bg-deep/50"
                      >
                        <td className="py-3 pr-3">
                          <Badge variant={tc.variant} className="inline-flex items-center gap-1">
                            <TypeIcon className="w-3 h-3" />
                            {tc.label}
                          </Badge>
                        </td>
                        <td className="py-3 pr-3 max-w-xs truncate text-n-text">
                          {fb.title}
                        </td>
                        <td className="py-3 pr-3 whitespace-nowrap">
                          {fb.company?.name ?? '-'}
                        </td>
                        <td className="py-3 pr-3 whitespace-nowrap">
                          {fb.user?.name ?? '-'}
                        </td>
                        <td className="py-3 pr-3 whitespace-nowrap text-n-muted text-xs">
                          {relativeTime(fb.createdAt)}
                        </td>
                        <td className="py-3 pr-3">
                          <Badge variant={statusVariant[fb.status]}>
                            {fb.status.replace('_', ' ')}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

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

      {/* SlideOver */}
      <SlideOver
        isOpen={!!selectedFeedback}
        onClose={closeSlideOver}
        title={selectedFeedback?.title}
      >
        {selectedFeedback && (() => {
          const tc = typeConfig[selectedFeedback.type];
          const TypeIcon = tc.icon;
          return (
            <div className="space-y-6">
              {/* Header badges */}
              <div className="flex items-center gap-2">
                <Badge variant={tc.variant} className="inline-flex items-center gap-1">
                  <TypeIcon className="w-3 h-3" />
                  {tc.label}
                </Badge>
                <Badge variant={statusVariant[selectedFeedback.status]}>
                  {selectedFeedback.status.replace('_', ' ')}
                </Badge>
              </div>

              {/* Metadata */}
              <div className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-n-muted">Submitted by</span>
                  <span className="text-n-text">{selectedFeedback.user?.name ?? '-'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-n-muted">Company</span>
                  <span className="text-n-text">{selectedFeedback.company?.name ?? '-'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-n-muted">Date</span>
                  <span className="text-n-text">{relativeTime(selectedFeedback.createdAt)}</span>
                </div>
              </div>

              {/* Status change */}
              <div>
                <label className="block text-xs font-medium text-n-muted mb-2">
                  Change Status
                </label>
                <select
                  value={selectedFeedback.status}
                  onChange={(e) => handleStatusChange(selectedFeedback.id, e.target.value)}
                  className="w-full rounded-lg bg-n-panel-alt px-3 py-2 text-sm text-n-text outline-none appearance-none focus:ring-2 focus:ring-[var(--n-accent)]/40"
                >
                  {FEEDBACK_STATUSES.map((s) => (
                    <option key={s} value={s}>{s.replace('_', ' ')}</option>
                  ))}
                </select>
              </div>

              {/* Description */}
              <div>
                <label className="block text-xs font-medium text-n-muted mb-2">
                  Description
                </label>
                <div className="rounded-lg bg-n-bg p-3 text-sm text-n-text-sub whitespace-pre-wrap">
                  {selectedFeedback.description || 'No description provided.'}
                </div>
              </div>

              {/* Admin Note */}
              <div>
                <label className="block text-xs font-medium text-n-muted mb-2">
                  Admin Note
                </label>
                <textarea
                  value={adminNote}
                  onChange={(e) => setAdminNote(e.target.value)}
                  rows={4}
                  placeholder="Add an internal note..."
                  className="w-full rounded-lg bg-n-panel-alt px-3 py-2 text-sm text-n-text outline-none resize-none focus:ring-2 focus:ring-[var(--n-accent)]/40 placeholder:text-n-muted"
                />
                <div className="flex justify-end mt-2">
                  <Button
                    size="sm"
                    onClick={handleSaveNote}
                    loading={updateMutation.isPending}
                  >
                    Save Note
                  </Button>
                </div>
              </div>

              {/* Quick status action buttons */}
              <div>
                <label className="block text-xs font-medium text-n-muted mb-2">
                  Quick Actions
                </label>
                <div className="flex flex-wrap gap-2">
                  {selectedFeedback.status !== 'REVIEWED' && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => handleStatusChange(selectedFeedback.id, 'REVIEWED')}
                    >
                      Mark Reviewed
                    </Button>
                  )}
                  {selectedFeedback.status !== 'IN_PROGRESS' && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => handleStatusChange(selectedFeedback.id, 'IN_PROGRESS')}
                    >
                      Start Progress
                    </Button>
                  )}
                  {selectedFeedback.status !== 'RESOLVED' && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => handleStatusChange(selectedFeedback.id, 'RESOLVED')}
                    >
                      Resolve
                    </Button>
                  )}
                  {selectedFeedback.status !== 'DISMISSED' && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleStatusChange(selectedFeedback.id, 'DISMISSED')}
                    >
                      Dismiss
                    </Button>
                  )}
                </div>
              </div>
            </div>
          );
        })()}
      </SlideOver>
    </div>
  );
};

export default FeedbackCenter;
