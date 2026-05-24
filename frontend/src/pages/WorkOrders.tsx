import { useState, useEffect, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import {
    ClipboardText as ClipboardList, Plus, Calendar, Clock,
    Warning as AlertTriangle, XCircle, CaretRight as ChevronRight,
    User, Buildings as Building2, Wrench, ListDashes as LayoutList, Kanban
} from '@phosphor-icons/react';
import SearchInput from '../components/SearchInput';
import { workOrdersAPI, facilitiesAPI, personnelAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isAdmin, hasPermission } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import { useTerminology } from '../hooks/useTerminology';
import Modal from '../components/Modal';
import EmptyState from '../components/EmptyState';
import HintButton from '../components/HintButton';
import StatusBadge from '../components/StatusBadge';
import toast from 'react-hot-toast';

/* i18n keys for filter dropdowns — resolved inside component via useStatusConfig() */
const STATUS_KEYS: Record<string, string> = {
    DRAFT: 'workOrders.draft',
    OPEN: 'workOrders.open',
    IN_PROGRESS: 'workOrders.inProgress',
    COMPLETED: 'workOrders.completed',
    CANCELLED: 'workOrders.cancelled',
};
const PRIORITY_KEYS: Record<string, string> = {
    LOW: 'workOrders.low',
    MEDIUM: 'workOrders.medium',
    HIGH: 'workOrders.high',
    CRITICAL: 'workOrders.critical',
};
const TYPE_KEYS: Record<string, { key: string; color: string }> = {
    PLANNED: { key: 'workOrders.planned', color: 'text-n-accent' },
    CORRECTIVE: { key: 'workOrders.corrective', color: 'text-n-warn' },
    EMERGENCY: { key: 'workOrders.emergency', color: 'text-n-crit' }
};

interface WorkOrder {
    id: string;
    workOrderNumber: string;
    type: string;
    priority: string;
    status: string;
    title: string;
    description?: string;
    scheduledDate?: string;
    dueDate?: string;
    completedDate?: string;
    estimatedHours?: number;
    actualHours?: number;
    notes?: string;
    waitReasonCode?: string;
    facility?: { id: string; name: string };
    system?: { id: string; name: string };
    part?: { id: string; name: string; partNumber?: string };
    assignedTo?: { id: string; name: string; rank?: { name: string } };
    assignedToNameSnapshot?: string | null;
    createdBy?: { id: string; name: string };
    createdByNameSnapshot?: string | null;
    checklist: Array<{
        id: string;
        description: string;
        isCompleted: boolean;
        sortOrder: number;
    }>;
    _count?: { documents: number; stockMovements: number };
    createdAt: string;
}

export default function WorkOrders() {
    const { user } = useAuthStore();
    const { currentFacility } = useFacilityStore();
    const t = useTerminology();
    const { t: i18t } = useTranslation();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const [viewMode, setViewMode] = useState<'list' | 'kanban'>('list');
    const [searchQuery, setSearchQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState('');
    const [typeFilter, setTypeFilter] = useState('');
    const [priorityFilter, setPriorityFilter] = useState('');
    const [facilityFilter, setFacilityFilter] = useState(currentFacility?.id || '');
    // Open create modal immediately when URL has ?create=true (e.g. dashboard quick-action)
    const [showCreateModal, setShowCreateModal] = useState(() => searchParams.get('create') === 'true');

    // Stable close handler — clears the ?create=true URL param so that
    // refreshing the page does not unexpectedly re-open the modal (B8).
    // useCallback also prevents identity churn into Modal's handleKeyDown effect.
    const closeCreateModal = useCallback(() => {
        setShowCreateModal(false);
        if (searchParams.get('create')) {
            searchParams.delete('create');
            setSearchParams(searchParams, { replace: true });
        }
    }, [searchParams, setSearchParams]);

    // Create form state
    const [form, setForm] = useState({
        title: '', description: '', type: 'PLANNED', priority: 'MEDIUM',
        scheduledDate: '', dueDate: '', estimatedHours: '',
        facilityId: (user as any)?.primaryFacilityId || localStorage.getItem('preferredFacility') || '',
        systemId: '', partId: '', assignedToId: '',
        notes: '', checklist: [] as string[]
    });
    const [systems, setSystems] = useState<any[]>([]);
    const [parts, setParts] = useState<any[]>([]);
    const [newChecklistItem, setNewChecklistItem] = useState('');
    const [submitting, setSubmitting] = useState(false);

    // Repeat issue alert state
    const [repeatAlert, setRepeatAlert] = useState<{ hasRepeat: boolean; count: number; lastSeenAt: string | null } | null>(null);

    // Technician suggestions state
    const [techSuggestions, setTechSuggestions] = useState<Array<{ id: string; name: string; score: number; reasons: string[] }>>([]);

    const canCreate = hasPermission(user, 'WORK_ORDER_CREATE') || isAdmin(user);
    const queryClient = useQueryClient();

    // React Query: fetch work orders
    const workOrderParams = {
        ...(statusFilter && { status: statusFilter }),
        ...(typeFilter && { type: typeFilter }),
        ...(priorityFilter && { priority: priorityFilter }),
        ...(facilityFilter && { facilityId: facilityFilter }),
        ...(searchQuery && { search: searchQuery }),
    };

    const { data: workOrdersData, isLoading: loading } = useQuery({
        queryKey: queryKeys.workOrders.all(workOrderParams),
        queryFn: async () => {
            const [woResponse, statsResponse] = await Promise.all([
                workOrdersAPI.getAll(workOrderParams),
                workOrdersAPI.getStats()
            ]);
            return { workOrders: woResponse.data || [], stats: statsResponse.data };
        },
    });

    const workOrders: WorkOrder[] = workOrdersData?.workOrders || [];
    const stats = workOrdersData?.stats || null;

    // React Query: fetch facilities
    const { data: facilitiesData } = useQuery({
        queryKey: queryKeys.facilities.all(),
        queryFn: () => facilitiesAPI.getAll(),
    });
    const facilities = facilitiesData?.data || [];

    // React Query: fetch personnel (admin only)
    const { data: personnelData } = useQuery({
        queryKey: queryKeys.personnel.all(),
        queryFn: () => personnelAPI.getAll(),
        enabled: isAdmin(user),
    });
    const personnel = personnelData?.data || [];

    // Load systems when facility changes in form
    useEffect(() => {
        if (!form.facilityId) { setSystems([]); setParts([]); return; }
        const loadSystems = async () => {
            try {
                const api = (await import('../services/client')).default;
                const { data } = await api.get('/systems', { params: { facilityId: form.facilityId } });
                setSystems(data.data || []);
            } catch (e) { console.error(e); }
        };
        loadSystems();
    }, [form.facilityId]);

    // Load parts when system changes in form
    useEffect(() => {
        if (!form.systemId) { setParts([]); return; }
        const loadParts = async () => {
            try {
                const api = (await import('../services/client')).default;
                const { data } = await api.get('/parts', { params: { systemId: form.systemId } });
                setParts(data.data || []);
            } catch (e) { console.error(e); }
        };
        loadParts();
    }, [form.systemId]);

    // Repeat issue check (debounced)
    useEffect(() => {
        setRepeatAlert(null);
        if (!['CORRECTIVE', 'EMERGENCY'].includes(form.type) || !form.partId || !form.title.trim()) return;
        const timer = setTimeout(async () => {
            try {
                const res = await workOrdersAPI.checkRepeatIssue(form.partId, form.title.trim());
                if (res.data?.hasRepeat) setRepeatAlert(res.data);
            } catch (_e) { /* ignore */ }
        }, 500);
        return () => clearTimeout(timer);
    }, [form.type, form.partId, form.title]);

    // Technician suggestions
    useEffect(() => {
        setTechSuggestions([]);
        if (!form.facilityId && !form.systemId && !form.partId) return;
        const timer = setTimeout(async () => {
            try {
                const res = await workOrdersAPI.getTechnicianSuggestions({
                    facilityId: form.facilityId || undefined,
                    systemId: form.systemId || undefined,
                    partId: form.partId || undefined,
                    limit: 3
                });
                setTechSuggestions(res.data || []);
            } catch (_e) { /* ignore */ }
        }, 300);
        return () => clearTimeout(timer);
    }, [form.facilityId, form.systemId, form.partId]);

    const handleCreate = async () => {
        if (!form.title.trim()) return;
        try {
            setSubmitting(true);
            const payload: Record<string, any> = {
                title: form.title,
                type: form.type,
                priority: form.priority,
            };
            if (form.description) payload.description = form.description;
            if (form.scheduledDate) payload.scheduledDate = form.scheduledDate;
            if (form.dueDate) payload.dueDate = form.dueDate;
            if (form.estimatedHours) payload.estimatedHours = Number(form.estimatedHours);
            if (form.facilityId) payload.facilityId = form.facilityId;
            if (form.systemId) payload.systemId = form.systemId;
            if (form.partId) payload.partId = form.partId;
            if (form.assignedToId) payload.assignedToId = form.assignedToId;
            if (form.notes) payload.notes = form.notes;
            if (form.checklist.length > 0) {
                payload.checklist = form.checklist.map((desc: string) => ({ description: desc }));
            }

            const result = await workOrdersAPI.create(payload);
            closeCreateModal();
            setForm({
                title: '', description: '', type: 'PLANNED', priority: 'MEDIUM',
                scheduledDate: '', dueDate: '', estimatedHours: '',
                facilityId: (user as any)?.primaryFacilityId || localStorage.getItem('preferredFacility') || '',
                systemId: '', partId: '', assignedToId: '',
                notes: '', checklist: []
            });
            setRepeatAlert(null);
            setTechSuggestions([]);
            toast.success('Work order created');
            if (result.repeatIssueAlert?.hasRepeat) {
                toast(`Repeat issue: this part had ${result.repeatIssueAlert.count} similar issue(s) in the last 90 days`, { icon: '⚠️', duration: 6000 });
            }
            queryClient.invalidateQueries({ queryKey: ['workOrders'] });
        } catch (error: any) {
            console.error('Failed to create work order:', error);
            toast.error(error.response?.data?.error || 'Could not create work order');
        } finally {
            setSubmitting(false);
        }
    };

    const isOverdue = (wo: WorkOrder) => {
        if (!wo.dueDate) return false;
        if (['COMPLETED', 'CANCELLED'].includes(wo.status)) return false;
        return new Date(wo.dueDate) < new Date();
    };

    const formatDate = (dateStr?: string) => {
        if (!dateStr) return '-';
        return new Date(dateStr).toLocaleDateString('en-US', { day: '2-digit', month: '2-digit', year: 'numeric' });
    };

    const getChecklistProgress = (checklist: WorkOrder['checklist']) => {
        if (!checklist || checklist.length === 0) return null;
        const completed = checklist.filter(c => c.isCompleted).length;
        return { completed, total: checklist.length, percent: Math.round((completed / checklist.length) * 100) };
    };

    // Kanban columns
    const kanbanColumns = ['OPEN', 'IN_PROGRESS', 'COMPLETED'];

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="text-2xl font-bold text-n-text">{i18t('workOrders.title')}</h1>
                        <HintButton hint={`Manage planned and corrective maintenance work orders here. Work orders follow the Draft → Open → In Progress → Completed workflow. Use the Kanban view to easily track your work orders. Automatic work orders are generated based on maintenance intervals defined for ${t.parts}.`} />
                    </div>
                    <p className="text-sm text-n-muted mt-1">{i18t('workOrders.subtitle')}</p>
                </div>
                <div className="flex items-center gap-2">
                    {/* View toggle — pill style */}
                    <div className="flex rounded-xl overflow-hidden p-0.5"
                        style={{ background: 'rgb(var(--n-panel-alt))', border: '1px solid var(--n-stroke-soft)' }}>
                        <button
                            onClick={() => setViewMode('list')}
                            className="p-2 rounded-lg transition-all duration-180"
                            style={viewMode === 'list' ? {
                                background: 'rgba(6, 182, 212, 0.18)',
                                color: '#5BADF7',
                            } : { color: 'rgb(var(--n-muted))' }}
                            title="List view"
                            aria-label={i18t('workOrders.listView')}
                        >
                            <LayoutList size={17} />
                        </button>
                        <button
                            onClick={() => setViewMode('kanban')}
                            className="p-2 rounded-lg transition-all duration-180"
                            style={viewMode === 'kanban' ? {
                                background: 'rgba(6, 182, 212, 0.18)',
                                color: '#5BADF7',
                            } : { color: 'rgb(var(--n-muted))' }}
                            title="Kanban view"
                            aria-label={i18t('workOrders.kanbanView')}
                        >
                            <Kanban size={17} />
                        </button>
                    </div>
                    {canCreate && (
                        <button
                            onClick={() => setShowCreateModal(true)}
                            className="btn-primary flex items-center gap-2"
                        >
                            <Plus size={18} />
                            <span className="hidden sm:inline">{i18t('workOrders.create')}</span>
                        </button>
                    )}
                </div>
            </div>

            {/* Stats */}
            {stats && (
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                    {[
                        { label: i18t('workOrders.draft'), value: stats.draft, color: 'text-n-accent' },
                        { label: i18t('workOrders.open'), value: stats.open, color: 'text-n-accent' },
                        { label: i18t('workOrders.inProgress'), value: stats.inProgress, color: 'text-n-warn' },
                        { label: i18t('workOrders.completedLast30'), value: stats.completed, color: 'text-n-ok' },
                        { label: i18t('workOrders.overdue'), value: stats.overdue, color: 'text-n-crit' },
                    ].map((s) => (
                        <div key={s.label} className="card p-3 text-center">
                            <p className={`text-2xl font-bold ${s.color}`}>{s.value}</p>
                            <p className="text-xs text-n-muted mt-0.5">{s.label}</p>
                        </div>
                    ))}
                </div>
            )}

            {/* Filters */}
            <div className="flex flex-col sm:flex-row flex-wrap gap-3">
                <SearchInput value={searchQuery} onChange={setSearchQuery} placeholder={i18t('workOrders.searchPlaceholder')} className="flex-1 w-full sm:w-auto min-w-[200px]" />
                <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="input w-full sm:w-auto min-w-[130px]">
                    <option value="">{i18t('workOrders.allStatuses')}</option>
                    {Object.entries(STATUS_KEYS).map(([k, key]) => (
                        <option key={k} value={k}>{i18t(key)}</option>
                    ))}
                </select>
                <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="input w-full sm:w-auto min-w-[120px]">
                    <option value="">{i18t('workOrders.allTypes')}</option>
                    {Object.entries(TYPE_KEYS).map(([k, v]) => (
                        <option key={k} value={k}>{i18t(v.key)}</option>
                    ))}
                </select>
                <select value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)} className="input w-full sm:w-auto min-w-[120px]">
                    <option value="">{i18t('workOrders.allPriorities')}</option>
                    {Object.entries(PRIORITY_KEYS).map(([k, key]) => (
                        <option key={k} value={k}>{i18t(key)}</option>
                    ))}
                </select>
                <select value={facilityFilter} onChange={(e) => setFacilityFilter(e.target.value)} className="input w-full sm:w-auto min-w-[140px]">
                    {isAdmin(user) && <option value="">{i18t('common.all')} {t.facilities}</option>}
                    {facilities.map((f: any) => (
                        <option key={f.id} value={f.id}>{f.name}</option>
                    ))}
                </select>
            </div>

            {/* Content */}
            {loading ? (
                <div className="flex justify-center py-16">
                    <div className="w-8 h-8 border-2 border-n-accent border-t-transparent rounded-full animate-spin" />
                </div>
            ) : workOrders.length === 0 ? (
                <EmptyState
                    icon={ClipboardList}
                    title={i18t('workOrders.noWorkOrders')}
                    description={i18t('workOrders.noWorkOrdersDesc')}
                />
            ) : viewMode === 'list' ? (
                /* LIST VIEW */
                <div className="space-y-3">
                    {workOrders.map((wo) => {
                        const progress = getChecklistProgress(wo.checklist);
                        const overdue = isOverdue(wo);
                        return (
                            <motion.div
                                key={wo.id}
                                initial={{ opacity: 0, y: 8 }}
                                animate={{ opacity: 1, y: 0 }}
                                className="card p-4 cursor-pointer border-l-[3px]"
                                style={{
                                    borderLeftColor: overdue
                                        ? '#EF4444'
                                        : wo.status === 'OPEN' ? '#3B82F6'
                                        : wo.status === 'IN_PROGRESS' ? '#06B6D4'
                                        : wo.status === 'COMPLETED' ? '#10B981'
                                        : wo.status === 'DRAFT' ? '#6B7280'
                                        : '#9CA3AF',
                                    ...(overdue ? {
                                        borderColor: 'rgba(195,138,44,0.25)',
                                        borderLeftColor: '#EF4444',
                                        background: 'rgba(195,138,44,0.03)',
                                    } : {}),
                                }}
                                onClick={() => navigate(`/work-orders/${wo.id}`)}
                            >
                                <div className="flex items-start gap-4">
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                            <span className="text-xs font-mono text-n-muted">{wo.workOrderNumber}</span>
                                            <StatusBadge status={wo.status} />
                                            <StatusBadge status={wo.priority} />
                                            <span className={`text-xs ${TYPE_KEYS[wo.type]?.color}`}>
                                                {i18t(TYPE_KEYS[wo.type]?.key || '')}
                                            </span>
                                            {overdue && <StatusBadge status="OVERDUE" />}
                                            {wo.waitReasonCode && <StatusBadge status={wo.waitReasonCode} />}
                                        </div>
                                        <h3 className="text-sm font-semibold text-n-text mt-1.5">{wo.title}</h3>
                                        <div className="flex items-center gap-4 mt-2 text-xs text-n-muted">
                                            {wo.facility && (
                                                <span className="flex items-center gap-1">
                                                    <Building2 size={12} /> {wo.facility.name}
                                                </span>
                                            )}
                                            {wo.part && (
                                                <span className="flex items-center gap-1">
                                                    <Wrench size={12} /> {wo.part.name}
                                                </span>
                                            )}
                                            {(wo.assignedTo || wo.assignedToNameSnapshot) && (
                                                <span className="flex items-center gap-1">
                                                    <User size={12} /> {wo.assignedTo?.name ?? wo.assignedToNameSnapshot ?? '—'}
                                                </span>
                                            )}
                                            {wo.dueDate && (
                                                <span className={`flex items-center gap-1 ${overdue ? 'text-n-crit font-medium' : ''}`}>
                                                    <Calendar size={12} /> {formatDate(wo.dueDate)}
                                                </span>
                                            )}
                                            {wo.estimatedHours && (
                                                <span className="flex items-center gap-1">
                                                    <Clock size={12} /> {wo.estimatedHours}s
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                    {progress && (
                                        <div className="text-right flex-shrink-0">
                                            <p className="text-xs text-n-muted mb-1">{progress.completed}/{progress.total}</p>
                                            <div className="w-20 h-1.5 bg-n-border/40 rounded-full overflow-hidden">
                                                <div
                                                    className="h-full bg-n-accent rounded-full transition-all duration-200 ease-maritime"
                                                    style={{ width: `${progress.percent}%` }}
                                                />
                                            </div>
                                        </div>
                                    )}
                                    <ChevronRight size={18} className="text-n-muted flex-shrink-0 mt-1" />
                                </div>
                            </motion.div>
                        );
                    })}
                </div>
            ) : (
                /* KANBAN VIEW */
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    {kanbanColumns.map((colStatus) => {
                        const colWOs = workOrders.filter(wo => wo.status === colStatus);
                        return (
                            <div key={colStatus} className="space-y-3">
                                <div className="flex items-center justify-between px-3 py-2 rounded-lg" style={{ background: 'rgba(127,147,166,0.06)' }}>
                                    <StatusBadge status={colStatus} size="sm" />
                                    <span className="text-xs font-medium text-n-muted">{colWOs.length}</span>
                                </div>
                                <div className="space-y-2 min-h-[100px]">
                                    {colWOs.map((wo) => {
                                        const overdue = isOverdue(wo);
                                        const progress = getChecklistProgress(wo.checklist);
                                        return (
                                            <motion.div
                                                key={wo.id}
                                                initial={{ opacity: 0 }}
                                                animate={{ opacity: 1 }}
                                                className={`card ${overdue ? '!border-n-crit' : ''} p-3 cursor-pointer hover:shadow-panel-hover transition-shadow duration-200 ease-maritime`}
                                                onClick={() => navigate(`/work-orders/${wo.id}`)}
                                            >
                                                <div className="flex items-center gap-2 mb-1.5">
                                                    <span className="text-[10px] font-mono text-n-muted">{wo.workOrderNumber}</span>
                                                    <StatusBadge status={wo.priority} size="sm" />
                                                </div>
                                                <p className="text-sm font-medium text-n-text line-clamp-2">{wo.title}</p>
                                                <div className="flex items-center justify-between mt-2">
                                                    <div className="flex items-center gap-2 text-[11px] text-n-muted">
                                                        {(wo.assignedTo || wo.assignedToNameSnapshot) && (
                                                            <span className="flex items-center gap-1">
                                                                <User size={10} /> {(wo.assignedTo?.name ?? wo.assignedToNameSnapshot ?? '—').split(' ')[0]}
                                                            </span>
                                                        )}
                                                        {wo.dueDate && (
                                                            <span className={overdue ? 'text-n-crit' : ''}>
                                                                {formatDate(wo.dueDate)}
                                                            </span>
                                                        )}
                                                    </div>
                                                    {progress && (
                                                        <span className="text-[10px] text-n-muted">{progress.completed}/{progress.total}</span>
                                                    )}
                                                </div>
                                                {progress && (
                                                    <div className="w-full h-1 bg-n-border/40 rounded-full mt-2 overflow-hidden">
                                                        <div className="h-full bg-n-accent rounded-full" style={{ width: `${progress.percent}%` }} />
                                                    </div>
                                                )}
                                            </motion.div>
                                        );
                                    })}
                                    {colWOs.length === 0 && (
                                        <div className="text-center py-8 text-xs text-n-muted">
                                            {i18t('workOrders.noWorkOrdersInColumn')}
                                        </div>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {/* CREATE MODAL */}
            <Modal
                isOpen={showCreateModal}
                onClose={closeCreateModal}
                title={i18t('workOrders.create')}
                size="lg"
            >
                <div className="space-y-4 max-h-[70vh] overflow-y-auto pr-1">
                    {/* Title */}
                    <div>
                        <label className="label">{i18t('workOrders.workOrderTitle')} *</label>
                        <input
                            type="text"
                            value={form.title}
                            onChange={(e) => setForm({ ...form, title: e.target.value })}
                            className="input w-full"
                            placeholder={i18t('workOrders.workOrderTitle')}
                        />
                    </div>

                    {/* Type + Priority */}
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="label">{i18t('workOrders.type')}</label>
                            <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} className="input w-full">
                                {Object.entries(TYPE_KEYS).map(([k, v]) => (
                                    <option key={k} value={k}>{i18t(v.key)}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="label">{i18t('workOrders.priority')}</label>
                            <select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} className="input w-full">
                                {Object.entries(PRIORITY_KEYS).map(([k, key]) => (
                                    <option key={k} value={k}>{i18t(key)}</option>
                                ))}
                            </select>
                        </div>
                    </div>

                    {/* Description */}
                    <div>
                        <label className="label">{i18t('common.description')}</label>
                        <textarea
                            value={form.description}
                            onChange={(e) => setForm({ ...form, description: e.target.value })}
                            className="input w-full"
                            rows={3}
                            placeholder={i18t('common.description')}
                        />
                    </div>

                    {/* Repeat Issue Alert */}
                    {repeatAlert?.hasRepeat && (
                        <div className="flex items-start gap-2 p-3 rounded-lg bg-n-warn/10 border border-n-warn/20">
                            <AlertTriangle size={16} className="text-n-warn flex-shrink-0 mt-0.5" />
                            <div>
                                <p className="text-sm font-medium text-n-warn">{i18t('workOrders.repeatIssueDetected')}</p>
                                <p className="text-xs text-n-warn/80 mt-0.5">
                                    This part had {repeatAlert.count} similar corrective/emergency issue(s) in the last 90 days.
                                    {repeatAlert.lastSeenAt && ` Last seen: ${new Date(repeatAlert.lastSeenAt).toLocaleDateString()}`}
                                </p>
                            </div>
                        </div>
                    )}

                    {/* Facility -> System -> Part cascade */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                            <label className="label">{t.facility}</label>
                            <select
                                value={form.facilityId}
                                onChange={(e) => setForm({ ...form, facilityId: e.target.value, systemId: '', partId: '' })}
                                className="input w-full"
                            >
                                <option value="">{i18t('common.select')}</option>
                                {facilities.map((f: any) => (
                                    <option key={f.id} value={f.id}>{f.name}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="label">{t.system}</label>
                            <select
                                value={form.systemId}
                                onChange={(e) => setForm({ ...form, systemId: e.target.value, partId: '' })}
                                className="input w-full"
                                disabled={!form.facilityId}
                            >
                                <option value="">{i18t('common.select')}</option>
                                {systems.map((s: any) => (
                                    <option key={s.id} value={s.id}>{s.name}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="label">{t.part}</label>
                            <select
                                value={form.partId}
                                onChange={(e) => setForm({ ...form, partId: e.target.value })}
                                className="input w-full"
                                disabled={!form.systemId}
                            >
                                <option value="">{i18t('common.select')}</option>
                                {parts.map((p: any) => (
                                    <option key={p.id} value={p.id}>{p.name}</option>
                                ))}
                            </select>
                        </div>
                    </div>

                    {/* Dates + Hours */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                            <label className="label">{i18t('workOrders.scheduledDate')}</label>
                            <input type="date" value={form.scheduledDate} onChange={(e) => setForm({ ...form, scheduledDate: e.target.value })} className="input w-full" />
                        </div>
                        <div>
                            <label className="label">{i18t('workOrders.dueDate')}</label>
                            <input type="date" value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} className="input w-full" />
                        </div>
                        <div>
                            <label className="label">{i18t('workOrders.estimatedDuration')}</label>
                            <input type="number" step="0.5" min="0" value={form.estimatedHours} onChange={(e) => setForm({ ...form, estimatedHours: e.target.value })} className="input w-full" />
                        </div>
                    </div>

                    {/* Assigned To */}
                    {isAdmin(user) && (
                        <div>
                            <label className="label">{i18t('workOrders.assignedPerson')}</label>
                            <select value={form.assignedToId} onChange={(e) => setForm({ ...form, assignedToId: e.target.value })} className="input w-full">
                                <option value="">{i18t('common.unassigned')}</option>
                                {personnel.map((p: any) => (
                                    <option key={p.id} value={p.id}>{p.name} {p.rank ? `(${p.rank.name})` : ''}</option>
                                ))}
                            </select>
                        </div>
                    )}

                    {/* Technician Suggestions */}
                    {isAdmin(user) && techSuggestions.length > 0 && (
                        <div className="p-3 rounded-lg bg-n-accent/5 border border-n-accent/10">
                            <p className="text-xs font-semibold text-n-text-sub mb-2">{i18t('workOrders.suggestedTechnicians')}</p>
                            <div className="space-y-1.5">
                                {techSuggestions.map((tech) => (
                                    <div key={tech.id} className="flex items-center justify-between py-1.5 px-2 rounded-lg bg-n-panel-alt">
                                        <div className="min-w-0">
                                            <p className="text-sm font-medium text-n-text">{tech.name}</p>
                                            <p className="text-[11px] text-n-muted truncate">{tech.reasons.join(' · ')}</p>
                                        </div>
                                        <div className="flex items-center gap-2 flex-shrink-0 ml-2">
                                            <span className="text-xs font-bold text-n-accent">Score: {tech.score}</span>
                                            <button
                                                type="button"
                                                onClick={() => setForm({ ...form, assignedToId: tech.id })}
                                                className={`text-xs px-2 py-1 rounded-lg transition-colors duration-200 ease-maritime ${form.assignedToId === tech.id
                                                        ? 'bg-n-ok/10 text-n-ok'
                                                        : 'bg-n-panel-alt text-n-text-sub hover:bg-n-border/30'
                                                    }`}
                                            >
                                                {form.assignedToId === tech.id ? i18t('workOrders.selected') : i18t('common.select')}
                                            </button>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Checklist */}
                    <div>
                        <label className="label">{i18t('workOrders.checklist')}</label>
                        <div className="space-y-2">
                            {form.checklist.map((item, idx) => (
                                <div key={idx} className="flex items-center gap-2">
                                    <span className="text-xs text-n-muted w-5">{idx + 1}.</span>
                                    <span className="text-sm text-n-text-sub flex-1">{item}</span>
                                    <button
                                        onClick={() => setForm({ ...form, checklist: form.checklist.filter((_, i) => i !== idx) })}
                                        className="text-n-crit/60 hover:text-n-crit text-xs transition-colors duration-200 ease-maritime"
                                        aria-label={i18t('common.delete')}
                                    >
                                        <XCircle size={14} />
                                    </button>
                                </div>
                            ))}
                            <div className="flex gap-2">
                                <input
                                    type="text"
                                    value={newChecklistItem}
                                    onChange={(e) => setNewChecklistItem(e.target.value)}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter' && newChecklistItem.trim()) {
                                            setForm({ ...form, checklist: [...form.checklist, newChecklistItem.trim()] });
                                            setNewChecklistItem('');
                                        }
                                    }}
                                    className="input flex-1"
                                    placeholder={i18t('workOrders.addNewStep')}
                                />
                                <button
                                    onClick={() => {
                                        if (newChecklistItem.trim()) {
                                            setForm({ ...form, checklist: [...form.checklist, newChecklistItem.trim()] });
                                            setNewChecklistItem('');
                                        }
                                    }}
                                    className="btn-secondary px-3"
                                    aria-label={i18t('common.add')}
                                >
                                    <Plus size={16} />
                                </button>
                            </div>
                        </div>
                    </div>

                    {/* Notes */}
                    <div>
                        <label className="label">{i18t('common.notes')}</label>
                        <textarea
                            value={form.notes}
                            onChange={(e) => setForm({ ...form, notes: e.target.value })}
                            className="input w-full"
                            rows={2}
                            placeholder={i18t('workOrders.notesPlaceholder') || 'Additional notes...'}
                        />
                    </div>
                </div>

                <div className="flex justify-end gap-3 mt-6 pt-4 border-t border-n-border">
                    <button onClick={closeCreateModal} className="btn-secondary">{i18t('common.cancel')}</button>
                    <button onClick={handleCreate} disabled={submitting || !form.title.trim()} className="btn-primary">
                        {submitting ? i18t('workOrders.creating') : i18t('common.create')}
                    </button>
                </div>
            </Modal>
        </div>
    );
}
