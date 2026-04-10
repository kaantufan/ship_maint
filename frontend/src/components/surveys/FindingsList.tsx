import { useState } from 'react';
import { cn } from '../../lib/utils';
import { Warning as AlertTriangle, CheckCircle, Clock, Plus, Trash as Trash2, PencilSimple as Edit2 } from '@phosphor-icons/react';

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

const severityConfig = {
    minor: {
        label: 'Minor',
        color: 'bg-yellow-500/10 text-yellow-500 border-yellow-500/20',
        icon: AlertTriangle,
    },
    major: {
        label: 'Major',
        color: 'bg-orange-500/10 text-orange-500 border-orange-500/20',
        icon: AlertTriangle,
    },
    critical: {
        label: 'Critical',
        color: 'bg-red-500/10 text-red-500 border-red-500/20',
        icon: AlertTriangle,
    },
};

const statusConfig = {
    open: {
        label: 'Open',
        color: 'bg-red-500/10 text-red-500',
        icon: AlertTriangle,
    },
    in_progress: {
        label: 'In Progress',
        color: 'bg-blue-500/10 text-blue-500',
        icon: Clock,
    },
    resolved: {
        label: 'Resolved',
        color: 'bg-green-500/10 text-green-500',
        icon: CheckCircle,
    },
};

export function FindingsList({ findings, onChange, readOnly = false }: FindingsListProps) {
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
        setEditingId(null);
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
            <div className="text-sm text-muted-foreground italic">
                No findings recorded
            </div>
        );
    }

    return (
        <div className="space-y-3">
            {findings.map((finding) => {
                const severity = severityConfig[finding.severity];
                const status = statusConfig[finding.status];
                const SeverityIcon = severity.icon;
                const StatusIcon = status.icon;
                const isEditing = editingId === finding.id;

                return (
                    <div
                        key={finding.id}
                        className={cn(
                            'p-3 rounded-lg border bg-card',
                            finding.severity === 'critical' && 'border-red-500/30',
                            finding.severity === 'major' && 'border-orange-500/30',
                            finding.severity === 'minor' && 'border-yellow-500/30'
                        )}
                    >
                        {isEditing ? (
                            <div className="space-y-3">
                                <textarea
                                    className="w-full p-2 text-sm bg-background border rounded-md"
                                    value={finding.description}
                                    onChange={(e) =>
                                        handleUpdate(finding.id, { description: e.target.value })
                                    }
                                    rows={2}
                                />
                                <div className="flex gap-2">
                                    <select
                                        className="text-sm p-1 border rounded"
                                        value={finding.severity}
                                        onChange={(e) =>
                                            handleUpdate(finding.id, {
                                                severity: e.target.value as SurveyFinding['severity'],
                                            })
                                        }
                                    >
                                        <option value="minor">Minor</option>
                                        <option value="major">Major</option>
                                        <option value="critical">Critical</option>
                                    </select>
                                    <select
                                        className="text-sm p-1 border rounded"
                                        value={finding.status}
                                        onChange={(e) =>
                                            handleUpdate(finding.id, {
                                                status: e.target.value as SurveyFinding['status'],
                                            })
                                        }
                                    >
                                        <option value="open">Open</option>
                                        <option value="in_progress">In Progress</option>
                                        <option value="resolved">Resolved</option>
                                    </select>
                                    <button
                                        onClick={() => setEditingId(null)}
                                        className="ml-auto px-2 py-1 text-xs bg-primary text-primary-foreground rounded"
                                    >
                                        Done
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <div className="flex items-start gap-3">
                                <div className={cn('p-1.5 rounded', severity.color)}>
                                    <SeverityIcon className="w-4 h-4" />
                                </div>
                                <div className="flex-1 min-w-0">
                                    <p className="text-sm font-medium">{finding.description}</p>
                                    <div className="flex items-center gap-2 mt-1.5">
                                        <span className={cn('text-xs px-1.5 py-0.5 rounded', severity.color)}>
                                            {severity.label}
                                        </span>
                                        <span className={cn('text-xs px-1.5 py-0.5 rounded flex items-center gap-1', status.color)}>
                                            <StatusIcon className="w-3 h-3" />
                                            {status.label}
                                        </span>
                                        {finding.resolvedDate && (
                                            <span className="text-xs text-muted-foreground">
                                                Resolved {new Date(finding.resolvedDate).toLocaleDateString()}
                                            </span>
                                        )}
                                    </div>
                                    {finding.notes && (
                                        <p className="text-xs text-muted-foreground mt-1.5">
                                            {finding.notes}
                                        </p>
                                    )}
                                </div>
                                {!readOnly && (
                                    <div className="flex items-center gap-1">
                                        {finding.status !== 'resolved' && (
                                            <button
                                                onClick={() => handleResolve(finding.id)}
                                                className="p-1.5 text-muted-foreground hover:text-green-500 transition-colors"
                                                title="Mark as resolved"
                                            >
                                                <CheckCircle className="w-4 h-4" />
                                            </button>
                                        )}
                                        <button
                                            onClick={() => setEditingId(finding.id)}
                                            className="p-1.5 text-muted-foreground hover:text-foreground transition-colors"
                                            title="Edit"
                                        >
                                            <Edit2 className="w-4 h-4" />
                                        </button>
                                        <button
                                            onClick={() => handleDelete(finding.id)}
                                            className="p-1.5 text-muted-foreground hover:text-destructive transition-colors"
                                            title="Delete"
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
                        <div className="p-3 rounded-lg border bg-card space-y-3">
                            <textarea
                                className="w-full p-2 text-sm bg-background border rounded-md"
                                placeholder="Finding description..."
                                value={newFinding.description || ''}
                                onChange={(e) =>
                                    setNewFinding({ ...newFinding, description: e.target.value })
                                }
                                rows={2}
                            />
                            <div className="flex gap-2">
                                <select
                                    className="text-sm p-1 border rounded"
                                    value={newFinding.severity}
                                    onChange={(e) =>
                                        setNewFinding({
                                            ...newFinding,
                                            severity: e.target.value as SurveyFinding['severity'],
                                        })
                                    }
                                >
                                    <option value="minor">Minor</option>
                                    <option value="major">Major</option>
                                    <option value="critical">Critical</option>
                                </select>
                                <select
                                    className="text-sm p-1 border rounded"
                                    value={newFinding.status}
                                    onChange={(e) =>
                                        setNewFinding({
                                            ...newFinding,
                                            status: e.target.value as SurveyFinding['status'],
                                        })
                                    }
                                >
                                    <option value="open">Open</option>
                                    <option value="in_progress">In Progress</option>
                                    <option value="resolved">Resolved</option>
                                </select>
                            </div>
                            <input
                                type="text"
                                className="w-full p-2 text-sm bg-background border rounded-md"
                                placeholder="Additional notes (optional)..."
                                value={newFinding.notes || ''}
                                onChange={(e) =>
                                    setNewFinding({ ...newFinding, notes: e.target.value })
                                }
                            />
                            <div className="flex gap-2">
                                <button
                                    onClick={handleAdd}
                                    disabled={!newFinding.description?.trim()}
                                    className="px-3 py-1.5 text-xs bg-primary text-primary-foreground rounded disabled:opacity-50"
                                >
                                    Add Finding
                                </button>
                                <button
                                    onClick={() => {
                                        setIsAdding(false);
                                        setNewFinding({ severity: 'minor', status: 'open' });
                                    }}
                                    className="px-3 py-1.5 text-xs bg-secondary text-secondary-foreground rounded"
                                >
                                    Cancel
                                </button>
                            </div>
                        </div>
                    ) : (
                        <button
                            onClick={() => setIsAdding(true)}
                            className="flex items-center gap-2 w-full p-3 text-sm text-muted-foreground hover:text-foreground border border-dashed rounded-lg hover:border-solid transition-colors"
                        >
                            <Plus className="w-4 h-4" />
                            Add Finding
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}
