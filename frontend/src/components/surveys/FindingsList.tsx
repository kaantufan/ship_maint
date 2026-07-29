import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/utils';
import { Warning as AlertTriangle, CheckCircle, Clock, Plus, Trash as Trash2, PencilSimple as Edit2 } from '@phosphor-icons/react';
import { formatDateTime } from '../../lib/format';
import {
    FINDING_SEVERITY_DEFINITIONS,
    FINDING_STATUS_DEFINITIONS,
    findingSeverityColorClass,
    findingStatusColorClass,
    resolveFindingSeverityLabel,
    resolveFindingStatusLabel,
} from '../../lib/surveyLabels';

// Simple UUID generator
const generateId = () => Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);

export interface SurveyFinding {
    id: string;
    description: string;
    severity: 'minor' | 'major' | 'critical';
    status: 'open' | 'in_progress' | 'resolved';
    resolvedDate?: string;
    notes?: string;
}

interface FindingsListProps {
    findings: SurveyFinding[];
    onChange: (findings: SurveyFinding[]) => void;
    readOnly?: boolean;
}

const severityIcons: Record<SurveyFinding['severity'], typeof AlertTriangle> = {
    minor: AlertTriangle,
    major: AlertTriangle,
    critical: AlertTriangle,
};

const statusIcons: Record<SurveyFinding['status'], typeof AlertTriangle> = {
    open: AlertTriangle,
    in_progress: Clock,
    resolved: CheckCircle,
};

export function FindingsList({ findings, onChange, readOnly = false }: FindingsListProps) {
    const { t: i18t } = useTranslation();
    const [isAdding, setIsAdding] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [newFinding, setNewFinding] = useState<Partial<SurveyFinding>>({
        severity: 'minor',
        status: 'open',
    });

    const handleAdd = () => {
        if (!newFinding.description?.trim()) return;

        const finding: SurveyFinding = {
            id: generateId(),
            description: newFinding.description.trim(),
            severity: newFinding.severity as 'minor' | 'major' | 'critical',
            status: newFinding.status as 'open' | 'in_progress' | 'resolved',
            notes: newFinding.notes?.trim(),
        };

        onChange([...findings, finding]);
        setIsAdding(false);
        setNewFinding({ severity: 'minor', status: 'open' });
    };

    const handleUpdate = (id: string, updates: Partial<SurveyFinding>) => {
        const updated = findings.map((f) =>
            f.id === id ? { ...f, ...updates } : f
        );
        onChange(updated);
    };

    const handleDelete = (id: string) => {
        onChange(findings.filter((f) => f.id !== id));
    };

    const handleResolve = (id: string) => {
        const updated = findings.map((f) =>
            f.id === id
                ? { ...f, status: 'resolved' as const, resolvedDate: new Date().toISOString() }
                : f
        );
        onChange(updated);
    };

    if (readOnly && findings.length === 0) {
        return (
            <div className="text-sm text-n-muted italic">
                {i18t('surveys.noFindings')}
            </div>
        );
    }

    return (
        <div className="space-y-3">
            {findings.map((finding) => {
                const severityColor = findingSeverityColorClass(finding.severity);
                const statusColor = findingStatusColorClass(finding.status);
                const SeverityIcon = severityIcons[finding.severity] ?? AlertTriangle;
                const StatusIcon = statusIcons[finding.status] ?? AlertTriangle;
                const isEditing = editingId === finding.id;

                return (
                    <div
                        key={finding.id}
                        className={cn(
                            'p-3 rounded-lg border bg-n-panel',
                            finding.severity === 'critical' && 'border-n-crit/30',
                            finding.severity !== 'critical' && 'border-n-warn/30',
                        )}
                    >
                        {isEditing ? (
                            <div className="space-y-3">
                                <textarea
                                    className="input w-full text-sm"
                                    aria-label={i18t('surveys.findingDescription')}
                                    value={finding.description}
                                    onChange={(e) =>
                                        handleUpdate(finding.id, { description: e.target.value })
                                    }
                                    rows={2}
                                />
                                <div className="flex gap-2">
                                    <select
                                        className="input text-sm"
                                        aria-label={i18t('surveys.findingSeverity')}
                                        value={finding.severity}
                                        onChange={(e) =>
                                            handleUpdate(finding.id, {
                                                severity: e.target.value as SurveyFinding['severity'],
                                            })
                                        }
                                    >
                                        {FINDING_SEVERITY_DEFINITIONS.map(({ value }) => (
                                            <option key={value} value={value}>
                                                {resolveFindingSeverityLabel(value, i18t)}
                                            </option>
                                        ))}
                                    </select>
                                    <select
                                        className="input text-sm"
                                        aria-label={i18t('surveys.findingStatus')}
                                        value={finding.status}
                                        onChange={(e) =>
                                            handleUpdate(finding.id, {
                                                status: e.target.value as SurveyFinding['status'],
                                            })
                                        }
                                    >
                                        {FINDING_STATUS_DEFINITIONS.map(({ value }) => (
                                            <option key={value} value={value}>
                                                {resolveFindingStatusLabel(value, i18t)}
                                            </option>
                                        ))}
                                    </select>
                                    <button
                                        type="button"
                                        onClick={() => setEditingId(null)}
                                        className="ml-auto btn-primary text-xs px-2 py-1"
                                    >
                                        {i18t('common.done')}
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <div className="flex items-start gap-3">
                                <div className={cn('p-1.5 rounded', severityColor)}>
                                    <SeverityIcon className="w-4 h-4" />
                                </div>
                                <div className="flex-1 min-w-0">
                                    <p className="text-sm font-medium">{finding.description}</p>
                                    <div className="flex items-center gap-2 mt-1.5">
                                        <span className={cn('text-xs px-1.5 py-0.5 rounded', severityColor)}>
                                            {resolveFindingSeverityLabel(finding.severity, i18t)}
                                        </span>
                                        <span className={cn('text-xs px-1.5 py-0.5 rounded flex items-center gap-1', statusColor)}>
                                            <StatusIcon className="w-3 h-3" />
                                            {resolveFindingStatusLabel(finding.status, i18t)}
                                        </span>
                                        {finding.resolvedDate && (
                                            <span className="text-xs text-n-muted">
                                                {i18t('surveys.findingResolvedOn', {
                                                    date: formatDateTime(finding.resolvedDate),
                                                })}
                                            </span>
                                        )}
                                    </div>
                                    {finding.notes && (
                                        <p className="text-xs text-n-muted mt-1.5">
                                            {finding.notes}
                                        </p>
                                    )}
                                </div>
                                {!readOnly && (
                                    <div className="flex items-center gap-1">
                                        {finding.status !== 'resolved' && (
                                            <button
                                                type="button"
                                                onClick={() => handleResolve(finding.id)}
                                                className="p-1.5 text-n-muted hover:text-n-ok transition-colors"
                                                title={i18t('surveys.markFindingResolved')}
                                                aria-label={i18t('surveys.markFindingResolved')}
                                            >
                                                <CheckCircle className="w-4 h-4" />
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => setEditingId(finding.id)}
                                            className="p-1.5 text-n-muted hover:text-n-text transition-colors"
                                            title={i18t('common.edit')}
                                            aria-label={i18t('common.edit')}
                                        >
                                            <Edit2 className="w-4 h-4" />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => handleDelete(finding.id)}
                                            className="p-1.5 text-n-muted hover:text-n-crit transition-colors"
                                            title={i18t('common.delete')}
                                            aria-label={i18t('common.delete')}
                                        >
                                            <Trash2 className="w-4 h-4" />
                                        </button>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                );
            })}

            {!readOnly && (
                <div>
                    {isAdding ? (
                        <div className="p-3 rounded-lg border border-n-border bg-n-panel space-y-3">
                            <textarea
                                className="input w-full text-sm"
                                placeholder={i18t('surveys.findingDescriptionPlaceholder')}
                                aria-label={i18t('surveys.findingDescription')}
                                value={newFinding.description || ''}
                                onChange={(e) =>
                                    setNewFinding({ ...newFinding, description: e.target.value })
                                }
                                rows={2}
                            />
                            <div className="flex gap-2">
                                <select
                                    className="input text-sm"
                                    aria-label={i18t('surveys.findingSeverity')}
                                    value={newFinding.severity}
                                    onChange={(e) =>
                                        setNewFinding({
                                            ...newFinding,
                                            severity: e.target.value as SurveyFinding['severity'],
                                        })
                                    }
                                >
                                    {FINDING_SEVERITY_DEFINITIONS.map(({ value }) => (
                                        <option key={value} value={value}>
                                            {resolveFindingSeverityLabel(value, i18t)}
                                        </option>
                                    ))}
                                </select>
                                <select
                                    className="input text-sm"
                                    aria-label={i18t('surveys.findingStatus')}
                                    value={newFinding.status}
                                    onChange={(e) =>
                                        setNewFinding({
                                            ...newFinding,
                                            status: e.target.value as SurveyFinding['status'],
                                        })
                                    }
                                >
                                    {FINDING_STATUS_DEFINITIONS.map(({ value }) => (
                                        <option key={value} value={value}>
                                            {resolveFindingStatusLabel(value, i18t)}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <input
                                type="text"
                                className="input w-full text-sm"
                                placeholder={i18t('surveys.findingNotesPlaceholder')}
                                aria-label={i18t('surveys.findingNotes')}
                                value={newFinding.notes || ''}
                                onChange={(e) =>
                                    setNewFinding({ ...newFinding, notes: e.target.value })
                                }
                            />
                            <div className="flex gap-2">
                                <button
                                    type="button"
                                    onClick={handleAdd}
                                    disabled={!newFinding.description?.trim()}
                                    className="btn-primary text-xs px-3 py-1.5 disabled:opacity-50"
                                >
                                    {i18t('surveys.addFinding')}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setIsAdding(false);
                                        setNewFinding({ severity: 'minor', status: 'open' });
                                    }}
                                    className="btn-secondary text-xs px-3 py-1.5"
                                >
                                    {i18t('common.cancel')}
                                </button>
                            </div>
                        </div>
                    ) : (
                        <button
                            type="button"
                            onClick={() => setIsAdding(true)}
                            className="flex items-center gap-2 w-full p-3 text-sm text-n-muted hover:text-n-text border border-dashed border-n-border rounded-lg hover:border-solid transition-colors"
                        >
                            <Plus className="w-4 h-4" />
                            {i18t('surveys.addFinding')}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}
