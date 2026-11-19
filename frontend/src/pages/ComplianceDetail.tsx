import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams, useSearchParams, Link } from 'react-router-dom';
import { complianceAPI, manualsAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useFacilityStore } from '../store/facilityStore';
import { useAuthStore, isAdmin } from '../store/authStore';
import {
  ArrowLeft,
  Shield,
  CheckCircle as CheckCircle2,
  XCircle,
  WarningCircle as AlertCircle,
  Question as HelpCircle,
  MinusCircle,
  FileText,
  Calendar,
  User,
  ChatText as MessageSquare,
  FloppyDisk as Save,
  CircleNotch as Loader2,
  MagnifyingGlass as Search,
  CaretRight as ChevronRight,
  Buildings as Building2
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import { format } from 'date-fns';
import { ComplianceProgressBar } from '../components/compliance/ComplianceProgressBar';
import Modal from '../components/Modal';
import { cn } from '../lib/utils';
import type { CheckStatus } from '../services/api/compliance';
import type { ManualDocument } from '../services/api/documents';
import { foldForSearch } from '../lib/format';

interface ComplianceNode {
  id: string;
  sectionNo: string;
  title: string;
  description: string | null;
  checks: ComplianceCheck[];
  children: ComplianceNode[];
  _count: {
    checks: number;
    children: number;
  };
}

interface ComplianceCheck {
  id: string;
  requirement: string;
  evidence: string | null;
  status: CheckStatus;
  assessedDate: string | null;
  assessedBy: string | null;
  nextReviewDate: string | null;
  documentUrl: string | null;
  evidenceDocumentId: string | null;
  notes: string | null;
  priority: string;
}

// `label` holds an i18n key (not display text) — resolve with t(opt.label) at render time.
const STATUS_OPTIONS: { value: CheckStatus; label: string; icon: typeof CheckCircle2; color: string }[] = [
  { value: 'compliant', label: 'compliance.status.compliant', icon: CheckCircle2, color: 'bg-emerald-500 text-white' },
  { value: 'partially_compliant', label: 'compliance.status.partiallyCompliant', icon: AlertCircle, color: 'bg-amber-500 text-white' },
  { value: 'non_compliant', label: 'compliance.status.nonCompliant', icon: XCircle, color: 'bg-rose-500 text-white' },
  { value: 'not_applicable', label: 'compliance.status.notApplicable', icon: MinusCircle, color: 'bg-slate-500 text-white' },
  { value: 'not_assessed', label: 'compliance.status.notAssessed', icon: HelpCircle, color: 'bg-slate-300 text-slate-700' }
];

function flattenSections(nodes: ComplianceNode[]): ComplianceNode[] {
  const result: ComplianceNode[] = [];
  function traverse(node: ComplianceNode) {
    result.push(node);
    if (node.children) {
      node.children.forEach(traverse);
    }
  }
  nodes.forEach(traverse);
  return result;
}

export default function ComplianceDetail() {
  const { t } = useTranslation();
  const { id: frameworkId } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const facilityId = searchParams.get('facilityId');
  const currentFacility = useFacilityStore((state) => state.currentFacility);
  const user = useAuthStore((state) => state.user);
  const queryClient = useQueryClient();

  const canEdit = isAdmin(user) || user?.role === 'MANAGER';

  const [selectedCheck, setSelectedCheck] = useState<(ComplianceCheck & { sectionId?: string; sectionTitle?: string }) | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<CheckStatus | 'all'>('all');
  const [expandedSections, setExpandedSections] = useState<Set<string>>(new Set());

  // Fetch framework sections
  const { data: sectionsData, isLoading: sectionsLoading } = useQuery({
    queryKey: queryKeys.compliance.frameworkSections(frameworkId!, facilityId || undefined),
    queryFn: () => complianceAPI.getFrameworkSections(frameworkId!, facilityId || undefined),
    enabled: !!frameworkId
  });

  // Fetch framework stats
  const { data: statsData, isLoading: statsLoading } = useQuery({
    queryKey: queryKeys.compliance.frameworkStats(frameworkId!, facilityId!),
    queryFn: () => complianceAPI.getFrameworkStats(frameworkId!, facilityId!),
    enabled: !!frameworkId && !!facilityId
  });

  const { data: evidenceData } = useQuery({
    queryKey: queryKeys.manuals.all('', facilityId || ''),
    queryFn: () => manualsAPI.getAll({ facilityId: facilityId! }),
    enabled: !!facilityId,
  });
  const evidenceDocuments = ((evidenceData?.data || []) as ManualDocument[])
    .filter((document) => document.malwareScanStatus === 'CLEAN');

  const sections = useMemo<ComplianceNode[]>(
    () => sectionsData?.data || [],
    [sectionsData?.data]
  );
  const stats = statsData?.data;

  // Flatten and filter checks
  const allChecks = useMemo(() => {
    const flatSections = flattenSections(sections);
    const checks: (ComplianceCheck & { sectionId: string; sectionTitle: string; sectionNo: string })[] = [];
    flatSections.forEach(section => {
      section.checks?.forEach(check => {
        checks.push({
          ...check,
          sectionId: section.id,
          sectionTitle: section.title,
          sectionNo: section.sectionNo
        });
      });
    });
    return checks;
  }, [sections]);

  const filteredChecks = useMemo(() => {
    return allChecks.filter(check => {
      const matchesSearch = !searchQuery ||
        foldForSearch(check.requirement).includes(foldForSearch(searchQuery)) ||
        foldForSearch(check.sectionTitle).includes(foldForSearch(searchQuery)) ||
        foldForSearch(check.sectionNo).includes(foldForSearch(searchQuery));
      const matchesStatus = statusFilter === 'all' || check.status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [allChecks, searchQuery, statusFilter]);

  // Update check mutation
  const updateMutation = useMutation({
    mutationFn: ({ checkId, data }: {
      checkId: string;
      data: {
        status: CheckStatus;
        notes?: string;
        evidence?: string;
        evidenceDocumentId?: string;
      };
    }) =>
      complianceAPI.updateCheck(checkId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.compliance.frameworkSections(frameworkId!) });
      queryClient.invalidateQueries({ queryKey: queryKeys.compliance.frameworkStats(frameworkId!, facilityId!) });
      toast.success(t('compliance.checkUpdated'));
      setSelectedCheck(null);
    },
    onError: () => {
      toast.error(t('compliance.checkUpdateFailed'));
    }
  });

  const toggleSection = (sectionId: string) => {
    const newSet = new Set(expandedSections);
    if (newSet.has(sectionId)) {
      newSet.delete(sectionId);
    } else {
      newSet.add(sectionId);
    }
    setExpandedSections(newSet);
  };

  const expandAll = () => {
    const allIds = flattenSections(sections).map(s => s.id);
    setExpandedSections(new Set(allIds));
  };

  const collapseAll = () => {
    setExpandedSections(new Set());
  };

  if (sectionsLoading || statsLoading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-48 skeleton" />
        <div className="h-64 skeleton rounded-lg" />
      </div>
    );
  }

  if (!facilityId) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-center">
        <Building2 className="w-12 h-12 text-[rgb(var(--n-muted))] mb-4" />
        <p className="text-lg font-semibold text-[rgb(var(--n-text))]">{t('compliance.selectFacility')}</p>
        <p className="text-sm text-[rgb(var(--n-muted))] mt-2">{t('compliance.facilityRequiredDetail')}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-[rgb(var(--n-stroke-soft))] bg-[rgb(var(--n-panel-alt))] p-3 text-sm text-[rgb(var(--n-muted))]" role="note">
        {t('common.classWorkflowDisclaimer')}
      </div>
      {/* Breadcrumb & Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <Link
            to="/compliance"
            className="flex items-center gap-1 text-sm text-[rgb(var(--n-muted))] hover:text-[rgb(var(--n-text))] transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            {t('compliance.backToCompliance')}
          </Link>
          <h1 className="page-title mt-2 flex items-center gap-2">
            <Shield className="w-5 h-5" />
            {sections[0]?.title || t('compliance.frameworkFallback')}
          </h1>
          <p className="page-subtitle">
            {currentFacility?.name} · {t('compliance.checksSuffix', { count: stats?.totalChecks || 0 })}
          </p>
        </div>

        {/* Stats Summary */}
        {stats && (
          <div className="flex items-center gap-4 bg-[rgb(var(--n-panel))] p-3 rounded-lg">
            <div className="text-center">
              <p className="text-2xl font-bold text-emerald-500">{stats.compliantChecks}</p>
              <p className="text-xs text-[rgb(var(--n-muted))]">{t('compliance.status.compliant')}</p>
            </div>
            <div className="w-px h-8 bg-[rgb(var(--n-stroke-soft))]" />
            <div className="text-center">
              <p className="text-2xl font-bold text-rose-500">{stats.nonCompliantChecks}</p>
              <p className="text-xs text-[rgb(var(--n-muted))]">{t('compliance.status.nonCompliant')}</p>
            </div>
            <div className="w-px h-8 bg-[rgb(var(--n-stroke-soft))]" />
            <div className="text-center">
              <p className="text-2xl font-bold text-[rgb(var(--n-text))]">{stats.compliancePercentage}%</p>
              <p className="text-xs text-[rgb(var(--n-muted))]">{t('compliance.overallShort')}</p>
            </div>
          </div>
        )}
      </div>

      {/* Progress Bar */}
      {stats && (
        <div className="card p-4">
          <ComplianceProgressBar percentage={stats.compliancePercentage} size="lg" />
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-4">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[rgb(var(--n-muted))]" />
          <input
            type="text"
            placeholder={t('compliance.searchPlaceholder')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="input pl-9 w-full"
          />
        </div>
        <div className="flex gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as CheckStatus | 'all')}
            className="input"
          >
            <option value="all">{t('workOrders.allStatuses')}</option>
            {STATUS_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>{t(opt.label)}</option>
            ))}
          </select>
          <button onClick={expandAll} className="btn-secondary text-sm">{t('compliance.expandAll')}</button>
          <button onClick={collapseAll} className="btn-secondary text-sm">{t('nav.collapseMenu')}</button>
        </div>
      </div>

      {/* Hierarchical Tree View */}
      <div className="card overflow-hidden">
        <div className="p-4 border-b border-[rgb(var(--n-stroke-soft))] flex items-center justify-between">
          <h2 className="font-semibold text-[rgb(var(--n-text))]">{t('compliance.frameworkStructure')}</h2>
          <span className="text-sm text-[rgb(var(--n-muted))]">
            {t('compliance.checksShownOfTotal', { shown: filteredChecks.length, total: allChecks.length })}
          </span>
        </div>
        <div className="divide-y divide-[rgb(var(--n-stroke-soft))]">
          {sections.map((section) => (
            <SectionNode
              key={section.id}
              node={section}
              level={0}
              expandedSections={expandedSections}
              onToggle={toggleSection}
              onCheckClick={(check) => setSelectedCheck(check)}
              searchQuery={searchQuery}
              statusFilter={statusFilter}
            />
          ))}
        </div>
      </div>

      {/* Check Detail Modal */}
      <CheckDetailModal
        check={selectedCheck}
        isOpen={!!selectedCheck}
        onClose={() => setSelectedCheck(null)}
        canEdit={canEdit}
        evidenceDocuments={evidenceDocuments}
        onUpdate={(status, notes, evidence, evidenceDocumentId) => {
          if (selectedCheck) {
            updateMutation.mutate({
              checkId: selectedCheck.id,
              data: { status, notes, evidence, evidenceDocumentId },
            });
          }
        }}
        isUpdating={updateMutation.isPending}
      />
    </div>
  );
}

interface SectionNodeProps {
  node: ComplianceNode;
  level: number;
  expandedSections: Set<string>;
  onToggle: (id: string) => void;
  onCheckClick: (check: ComplianceCheck & { sectionId: string; sectionTitle: string; sectionNo: string }) => void;
  searchQuery: string;
  statusFilter: CheckStatus | 'all';
}

function SectionNode({ node, level, expandedSections, onToggle, onCheckClick, searchQuery, statusFilter }: SectionNodeProps) {
  const { t } = useTranslation();
  const isExpanded = expandedSections.has(node.id);
  const hasChildren = node.children && node.children.length > 0;
  const hasChecks = node.checks && node.checks.length > 0;
  const paddingLeft = level * 24;

  // Filter checks based on search and status
  const visibleChecks = node.checks?.filter(check => {
    const matchesSearch = !searchQuery ||
      foldForSearch(check.requirement).includes(foldForSearch(searchQuery));
    const matchesStatus = statusFilter === 'all' || check.status === statusFilter;
    return matchesSearch && matchesStatus;
  }) || [];

  // Check if any children match
  const hasMatchingChildren = hasChildren && node.children.some(child => {
    const childMatches = foldForSearch(child.title).includes(foldForSearch(searchQuery)) ||
      child.checks?.some(c => foldForSearch(c.requirement).includes(foldForSearch(searchQuery)));
    return childMatches;
  });

  if (visibleChecks.length === 0 && !hasMatchingChildren && searchQuery) {
    return null;
  }

  return (
    <div>
      <div
        className={cn(
          'flex items-center gap-2 py-3 px-4 cursor-pointer transition-colors hover:bg-[rgb(var(--n-panel-alt))]',
          level === 0 && 'bg-[rgb(var(--n-panel-alt))]/50'
        )}
        style={{ paddingLeft: 16 + paddingLeft }}
        onClick={() => onToggle(node.id)}
      >
        <button
          type="button"
          aria-expanded={hasChildren ? isExpanded : undefined}
          aria-label={`${isExpanded ? t('common.collapse') : t('common.expand')}: ${node.title}`}
          className={cn(
            'w-5 h-5 flex items-center justify-center rounded transition-colors',
            hasChildren ? 'hover:bg-[rgb(var(--n-stroke-soft))]' : 'invisible'
          )}
          onClick={(e) => {
            e.stopPropagation();
            onToggle(node.id);
          }}
        >
          {isExpanded ? (
            <ChevronRight className="w-4 h-4 rotate-90 text-[rgb(var(--n-muted))] transition-transform" />
          ) : (
            <ChevronRight className="w-4 h-4 text-[rgb(var(--n-muted))] transition-transform" />
          )}
        </button>

        <div className={cn(
          'w-8 h-8 rounded-lg flex items-center justify-center',
          level === 0 ? 'bg-[rgb(var(--n-accent))]/10' : 'bg-[rgb(var(--n-panel))]'
        )}>
          <FileText className={cn('w-4 h-4', level === 0 ? 'text-[rgb(var(--n-accent))]' : 'text-[rgb(var(--n-muted))]')} />
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-[rgb(var(--n-muted))]">{node.sectionNo}</span>
            <span className="text-sm font-medium text-[rgb(var(--n-text))] truncate">{node.title}</span>
          </div>
          {node.description && (
            <p className="text-xs text-[rgb(var(--n-muted))] truncate">{node.description}</p>
          )}
        </div>

        <div className="flex items-center gap-2">
          {hasChecks && (
            <span className="text-xs px-2 py-1 rounded-full bg-[rgb(var(--n-panel))] text-[rgb(var(--n-muted))]">
              {t('compliance.checksBadge', { count: node.checks.length })}
            </span>
          )}
        </div>
      </div>

      {/* Checks */}
      {isExpanded && visibleChecks.length > 0 && (
        <div className="bg-[rgb(var(--n-panel-alt))]/30">
          {visibleChecks.map((check) => {
            const status = STATUS_OPTIONS.find(s => s.value === check.status);
            const StatusIcon = status?.icon || HelpCircle;

            return (
              <div
                key={check.id}
                className="flex items-center gap-3 py-3 px-4 cursor-pointer transition-colors hover:bg-[rgb(var(--n-accent))]/5"
                style={{ paddingLeft: 56 + paddingLeft }}
                onClick={() => onCheckClick({
                  ...check,
                  sectionId: node.id,
                  sectionTitle: node.title,
                  sectionNo: node.sectionNo
                })}
              >
                <StatusIcon className={cn('w-4 h-4 flex-shrink-0', status?.color.split(' ')[0].replace('bg-', 'text-'))} />
                <span className="text-sm text-[rgb(var(--n-text))] flex-1 truncate">{check.requirement}</span>
                {check.priority === 'critical' && (
                  <span className="px-2 py-0.5 bg-rose-500/10 text-rose-500 text-xs rounded-full">
                    {t('workOrders.critical')}
                  </span>
                )}
                <span className={cn('text-xs px-2 py-1 rounded-full', status?.color)}>
                  {status && t(status.label)}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Children */}
      {isExpanded && hasChildren && (
        <div>
          {node.children.map(child => (
            <SectionNode
              key={child.id}
              node={child}
              level={level + 1}
              expandedSections={expandedSections}
              onToggle={onToggle}
              onCheckClick={onCheckClick}
              searchQuery={searchQuery}
              statusFilter={statusFilter}
            />
          ))}
        </div>
      )}
    </div>
  );
}

interface CheckDetailModalProps {
  check: (ComplianceCheck & { sectionId?: string; sectionTitle?: string; sectionNo?: string }) | null;
  isOpen: boolean;
  onClose: () => void;
  canEdit: boolean;
  evidenceDocuments: ManualDocument[];
  onUpdate: (
    status: CheckStatus,
    notes: string,
    evidence: string,
    evidenceDocumentId: string,
  ) => void;
  isUpdating: boolean;
}

function CheckDetailModal({
  check,
  isOpen,
  onClose,
  canEdit,
  evidenceDocuments,
  onUpdate,
  isUpdating,
}: CheckDetailModalProps) {
  const { t } = useTranslation();
  const [selectedStatus, setSelectedStatus] = useState<CheckStatus>(check?.status || 'not_assessed');
  const [notes, setNotes] = useState(check?.notes || '');
  const [evidence, setEvidence] = useState(check?.evidence || '');
  const [evidenceDocumentId, setEvidenceDocumentId] = useState(check?.evidenceDocumentId || '');

  // Reset when check changes
  if (check && check.status !== selectedStatus) {
    setSelectedStatus(check.status);
    setNotes(check.notes || '');
    setEvidence(check.evidence || '');
    setEvidenceDocumentId(check.evidenceDocumentId || '');
  }

  if (!check) return null;

  const currentStatus = STATUS_OPTIONS.find(s => s.value === check.status);
  const StatusIcon = currentStatus?.icon || HelpCircle;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t('compliance.checkDetailTitle')}>
      <div className="space-y-6">
        {/* Header Info */}
        <div className="flex items-start gap-3">
          <div className={cn('w-10 h-10 rounded-lg flex items-center justify-center', currentStatus?.color)}>
            <StatusIcon className="w-5 h-5" />
          </div>
          <div className="flex-1">
            <p className="text-xs text-[rgb(var(--n-muted))]">
              {check.sectionNo} · {check.sectionTitle}
            </p>
            <h3 className="font-medium text-[rgb(var(--n-text))]">{check.requirement}</h3>
          </div>
        </div>

        {/* Current Status */}
        <div className="grid grid-cols-2 gap-4">
          <div className="p-3 rounded-lg bg-[rgb(var(--n-panel-alt))]">
            <div className="flex items-center gap-2 text-[rgb(var(--n-muted))] mb-1">
              <Calendar className="w-4 h-4" />
              <span className="text-xs">{t('compliance.lastAssessed')}</span>
            </div>
            <p className="text-sm text-[rgb(var(--n-text))]">
              {check.assessedDate
                ? format(new Date(check.assessedDate), 'PPP')
                : t('compliance.never')}
            </p>
          </div>
          <div className="p-3 rounded-lg bg-[rgb(var(--n-panel-alt))]">
            <div className="flex items-center gap-2 text-[rgb(var(--n-muted))] mb-1">
              <User className="w-4 h-4" />
              <span className="text-xs">{t('compliance.assessedBy')}</span>
            </div>
            <p className="text-sm text-[rgb(var(--n-text))]">
              {check.assessedBy || 'N/A'}
            </p>
          </div>
        </div>

        {/* Status Selection */}
        {canEdit && (
          <div>
            <label className="label">{t('surveys.updateStatus')}</label>
            <div className="grid grid-cols-2 gap-2">
              {STATUS_OPTIONS.map((option) => {
                const Icon = option.icon;
                return (
                  <button
                    key={option.value}
                    onClick={() => setSelectedStatus(option.value)}
                    className={cn(
                      'flex items-center gap-2 p-3 rounded-lg border transition-all',
                      selectedStatus === option.value
                        ? 'border-[rgb(var(--n-accent))] bg-[rgb(var(--n-accent))]/10'
                        : 'border-[rgb(var(--n-stroke-soft))] hover:border-[rgb(var(--n-accent))]/50'
                    )}
                  >
                    <div className={cn('w-6 h-6 rounded-full flex items-center justify-center', option.color)}>
                      <Icon className="w-3.5 h-3.5" />
                    </div>
                    <span className="text-sm text-[rgb(var(--n-text))]">{t(option.label)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Notes */}
        <div>
          <label className="label flex items-center gap-2">
            <FileText className="w-4 h-4" />
            {t('surveys.document')}
          </label>
          <select
            value={evidenceDocumentId}
            onChange={(event) => setEvidenceDocumentId(event.target.value)}
            disabled={!canEdit}
            className="select w-full"
          >
            <option value="">{t('common.select')}</option>
            {evidenceDocuments.map((document) => (
              <option key={document.id} value={document.id}>
                {document.title || document.fileName} · {t('manuals.revision', { revision: document.revision })}
              </option>
            ))}
          </select>
          <textarea
            value={evidence}
            onChange={(event) => setEvidence(event.target.value)}
            disabled={!canEdit}
            rows={2}
            className="input mt-2 w-full resize-none"
            placeholder={t('compliance.notesPlaceholder')}
          />
        </div>

        {/* Notes */}
        <div>
          <label className="label flex items-center gap-2">
            <MessageSquare className="w-4 h-4" />
            {t('common.notes')}
          </label>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            disabled={!canEdit}
            rows={4}
            className="input w-full resize-none"
            placeholder={t('compliance.notesPlaceholder')}
          />
        </div>

        {/* Actions */}
        {canEdit && (
          <div className="flex justify-end gap-3 pt-4 border-t border-[rgb(var(--n-stroke-soft))]">
            <button onClick={onClose} className="btn-secondary">
              {t('common.cancel')}
            </button>
            <button
              onClick={() => onUpdate(selectedStatus, notes, evidence, evidenceDocumentId)}
              disabled={
                isUpdating
                || (selectedStatus === 'compliant' && (!evidence.trim() || !evidenceDocumentId))
                || (
                  selectedStatus === check.status
                  && notes === (check.notes || '')
                  && evidence === (check.evidence || '')
                  && evidenceDocumentId === (check.evidenceDocumentId || '')
                )
              }
              className="btn-primary"
            >
              {isUpdating ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  {t('common.saving')}
                </>
              ) : (
                <>
                  <Save className="w-4 h-4 mr-2" />
                  {t('common.saveChanges')}
                </>
              )}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
