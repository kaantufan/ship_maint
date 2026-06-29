import { useState, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import {
    ClipboardText as ClipboardList, Plus, Calendar, Clock,
    CaretRight as ChevronRight,
    User, Buildings as Building2, Wrench, ListDashes as LayoutList, Kanban
} from '@phosphor-icons/react';
import SearchInput from '../components/SearchInput';
import { workOrdersAPI, facilitiesAPI, personnelAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isAdmin, hasPermission } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import { useTerminology } from '../hooks/useTerminology';
import WorkOrderCreateModal from '../components/WorkOrderCreateModal';
import EmptyState from '../components/EmptyState';
import HintButton from '../components/HintButton';
import StatusBadge from '../components/StatusBadge';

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

    const canCreate = hasPermission(user, 'WORK_ORDER_CREATE') || isAdmin(user);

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
                // v7.3 B3: stats now respect the same facility scope as the list,
                // so the cards can no longer disagree with the visible rows
                workOrdersAPI.getStats(facilityFilter || undefined)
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
                    <div className="flex rounded-md overflow-hidden p-0.5"
                        style={{ background: 'rgb(var(--n-panel-alt))', border: '1px solid rgb(var(--n-border))' }}>
                        <button
                            onClick={() => setViewMode('list')}
                            className="p-2 rounded-lg transition-all duration-180"
                            style={viewMode === 'list' ? {
                                background: 'rgb(var(--n-accent) / 0.14)',
                                color: 'rgb(var(--n-accent))',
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
                                background: 'rgb(var(--n-accent) / 0.14)',
                                color: 'rgb(var(--n-accent))',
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
                        <div key={s.label} className="card !p-3 text-center">
                            <p className={`text-2xl font-bold tabular-nums ${s.color}`}>{s.value}</p>
                            <p className="font-mono text-[9px] uppercase tracking-[0.08em] text-n-muted mt-1">{s.label}</p>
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
                                        ? 'rgb(var(--n-crit))'
                                        : wo.status === 'OPEN' ? 'rgb(var(--n-accent))'
                                        : wo.status === 'IN_PROGRESS' ? 'rgb(var(--n-accent))'
                                        : wo.status === 'COMPLETED' ? 'rgb(var(--n-ok))'
                                        : wo.status === 'DRAFT' ? 'rgb(var(--n-muted))'
                                        : 'rgb(var(--n-muted))',
                                    ...(overdue ? {
                                        borderColor: 'rgb(var(--n-crit) / 0.25)',
                                        borderLeftColor: 'rgb(var(--n-crit))',
                                        background: 'rgb(var(--n-crit) / 0.03)',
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
                                <div className="flex items-center justify-between px-3 py-2 rounded-md" style={{ background: 'rgb(var(--n-bg-deep))' }}>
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

            {/* CREATE MODAL — v7.3: isolated component (B1 focus fix, B3 facility required, B7 state reset) */}
            <WorkOrderCreateModal
                isOpen={showCreateModal}
                onClose={closeCreateModal}
                facilities={facilities}
                personnel={personnel}
                canAssign={isAdmin(user)}
                currentFacilityId={currentFacility?.id || null}
                defaultFacilityId={(user as any)?.primaryFacilityId}
            />
        </div>
    );
}
