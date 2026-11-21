import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Tree, NodeApi } from 'react-arborist';
import { CaretRight as ChevronRight, CaretDown as ChevronDown, FileText, Folder, FolderOpen, CheckCircle as CheckCircle2, WarningCircle as AlertCircle, XCircle, Question as HelpCircle, MinusCircle } from '@phosphor-icons/react';
import { cn } from '../../lib/utils';
import type { CheckStatus } from '../../services/api/compliance';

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
  status: CheckStatus;
  assessedDate: string | null;
  assessedBy: string | null;
  notes: string | null;
  priority: string;
}

interface ComplianceTreeProps {
  data: ComplianceNode[];
  facilityId: string;
  onCheckClick?: (check: ComplianceCheck, sectionId: string) => void;
  selectedCheckId?: string | null;
  className?: string;
}

const statusConfig: Record<CheckStatus, { icon: typeof CheckCircle2; color: string; label: string }> = {
  compliant: { icon: CheckCircle2, color: 'text-emerald-500', label: 'Compliant' },
  non_compliant: { icon: XCircle, color: 'text-rose-500', label: 'Non-Compliant' },
  partially_compliant: { icon: AlertCircle, color: 'text-amber-500', label: 'Partial' },
  not_assessed: { icon: HelpCircle, color: 'text-slate-400', label: 'Not Assessed' },
  not_applicable: { icon: MinusCircle, color: 'text-slate-500', label: 'N/A' }
};

function getNodeStatus(node: ComplianceNode): CheckStatus | null {
  if (node.checks && node.checks.length > 0) {
    // Return the most critical status
    const statuses = node.checks.map(c => c.status);
    if (statuses.includes('non_compliant')) return 'non_compliant';
    if (statuses.includes('partially_compliant')) return 'partially_compliant';
    if (statuses.includes('not_assessed')) return 'not_assessed';
    if (statuses.includes('compliant')) return 'compliant';
    return 'not_applicable';
  }

  // Aggregate from children
  if (node.children && node.children.length > 0) {
    const childStatuses = node.children.map(getNodeStatus).filter(Boolean) as CheckStatus[];
    if (childStatuses.includes('non_compliant')) return 'non_compliant';
    if (childStatuses.includes('partially_compliant')) return 'partially_compliant';
    if (childStatuses.includes('not_assessed')) return 'not_assessed';
    if (childStatuses.includes('compliant')) return 'compliant';
  }

  return null;
}

interface NodeRowProps {
  node: NodeApi<ComplianceNode>;
  style: React.CSSProperties;
  facilityId: string;
  onCheckClick?: (check: ComplianceCheck, sectionId: string) => void;
  selectedCheckId?: string | null;
}

function NodeRow({ node, style, onCheckClick, selectedCheckId }: NodeRowProps) {
  const { t } = useTranslation();
  const data = node.data;
  const hasChildren = data._count.children > 0 || (data.children && data.children.length > 0);
  const hasChecks = data.checks && data.checks.length > 0;
  const status = getNodeStatus(data);
  const StatusIcon = status ? statusConfig[status].icon : null;

  return (
    <div style={style} className="group">
      <div
        className={cn(
          'flex items-center gap-2 py-2 px-2 rounded-lg transition-colors cursor-pointer',
          node.isSelected ? 'bg-[rgb(var(--n-accent))]/10' : 'hover:bg-[rgb(var(--n-panel-alt))]'
        )}
        onClick={() => node.toggle()}
      >
        {/* Indentation spacer */}
        <div style={{ width: node.level * 12 }} />

        {/* Expand/collapse button */}
        <button
          type="button"
          aria-expanded={hasChildren ? node.isOpen : undefined}
          aria-label={`${node.isOpen ? t('common.collapse') : t('common.expand')}: ${data.title}`}
          className={cn(
            'w-5 h-5 flex items-center justify-center rounded transition-colors',
            hasChildren ? 'hover:bg-[rgb(var(--n-stroke-soft))]' : 'invisible'
          )}
          onClick={(e) => {
            e.stopPropagation();
            node.toggle();
          }}
        >
          {node.isOpen ? (
            <ChevronDown className="w-4 h-4 text-[rgb(var(--n-muted))]" />
          ) : (
            <ChevronRight className="w-4 h-4 text-[rgb(var(--n-muted))]" />
          )}
        </button>

        {/* Folder/File icon */}
        {hasChildren ? (
          node.isOpen ? (
            <FolderOpen className="w-4 h-4 text-[rgb(var(--n-accent))]" />
          ) : (
            <Folder className="w-4 h-4 text-[rgb(var(--n-muted))]" />
          )
        ) : (
          <FileText className="w-4 h-4 text-[rgb(var(--n-muted))]" />
        )}

        {/* Section number and title */}
        <div className="flex-1 min-w-0 flex items-center gap-2">
          <span className="text-xs font-medium text-[rgb(var(--n-muted))] whitespace-nowrap">
            {data.sectionNo}
          </span>
          <span className="text-sm text-[rgb(var(--n-text))] truncate">
            {data.title}
          </span>
        </div>

        {/* Status indicator */}
        {StatusIcon && status && (
          <StatusIcon className={cn('w-4 h-4 flex-shrink-0', statusConfig[status].color)} />
        )}
      </div>

      {/* Checks list */}
      {hasChecks && node.isOpen && (
        <div className="ml-4 pl-4 border-l border-[rgb(var(--n-stroke-soft))]">
          {data.checks.map((check) => {
            const checkStatus = statusConfig[check.status];
            const CheckIcon = checkStatus.icon;
            const isSelected = selectedCheckId === check.id;

            return (
              <div
                key={check.id}
                className={cn(
                  'flex items-center gap-2 py-2 px-3 rounded-lg cursor-pointer transition-colors',
                  isSelected
                    ? 'bg-[rgb(var(--n-accent))]/10 border border-[rgb(var(--n-accent))]/30'
                    : 'hover:bg-[rgb(var(--n-panel-alt))]'
                )}
                onClick={() => onCheckClick?.(check, data.id)}
              >
                <CheckIcon className={cn('w-4 h-4 flex-shrink-0', checkStatus.color)} />
                <span className="text-sm text-[rgb(var(--n-text))] flex-1 truncate">
                  {check.requirement}
                </span>
                <span className={cn(
                  'text-xs px-2 py-0.5 rounded-full',
                  check.status === 'compliant' && 'bg-emerald-500/10 text-emerald-500',
                  check.status === 'non_compliant' && 'bg-rose-500/10 text-rose-500',
                  check.status === 'partially_compliant' && 'bg-amber-500/10 text-amber-500',
                  check.status === 'not_assessed' && 'bg-slate-500/10 text-slate-500',
                  check.status === 'not_applicable' && 'bg-slate-500/10 text-slate-400'
                )}>
                  {checkStatus.label}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ComplianceTree({
  data,
  facilityId,
  onCheckClick,
  selectedCheckId,
  className
}: ComplianceTreeProps) {
  const [openByDefault, setOpenByDefault] = useState<string[]>([]);

  // Auto-expand first level
  if (openByDefault.length === 0 && data.length > 0) {
    setOpenByDefault(data.map(d => d.id));
  }

  if (!data || data.length === 0) {
    return (
      <div className={cn('p-4 text-center text-[rgb(var(--n-muted))]', className)}>
        <Folder className="w-8 h-8 mx-auto mb-2 opacity-50" />
        <p className="text-sm">No sections available</p>
      </div>
    );
  }

  return (
    <div className={cn('h-full', className)}>
      <Tree
        data={data}
        openByDefault={false}
        indent={12}
        rowHeight={40}
      >
        {({ node, style }) => (
          <NodeRow
            node={node as NodeApi<ComplianceNode>}
            style={style}
            facilityId={facilityId}
            onCheckClick={onCheckClick}
            selectedCheckId={selectedCheckId}
          />
        )}
      </Tree>
    </div>
  );
}

export type { ComplianceNode, ComplianceCheck };
