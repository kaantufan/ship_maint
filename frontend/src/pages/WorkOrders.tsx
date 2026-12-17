import { useState, useCallback, useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueries } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
    ClipboardText as ClipboardList, Plus, Calendar, Clock,
    CaretRight as ChevronRight,
    CaretDown,
    Funnel as Filter,
    User, Buildings as Building2, Wrench, ListDashes as LayoutList, Kanban
} from '@phosphor-icons/react';
import SearchInput from '../components/SearchInput';
import { workOrdersAPI, facilitiesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isAdmin, canWriteWithPermission, hasPermission } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import { useTerminology } from '../hooks/useTerminology';
import { usePageClamp } from '../hooks/usePageClamp';
import { resolveIdentityLabel } from '../config/routeLabelRegistry';
import WorkOrderCreateModal from '../components/WorkOrderCreateModal';
import EmptyState from '../components/EmptyState';
import ErrorState, { RefreshFailedNotice } from '../components/ui/ErrorState';
import HintButton from '../components/HintButton';
import StatusBadge from '../components/StatusBadge';
import { Button } from '../components/ui';
import { formatDate } from '../lib/format';

/* i18n keys for filter dropdowns — resolved inside component via useStatusConfig() */
const STATUS_KEYS: Record<string, string> = {
    DRAFT: 'workOrders.draft',
    OPEN: 'workOrders.open',
    IN_PROGRESS: 'workOrders.inProgress',
    ON_HOLD: 'status.ON_HOLD',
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

// Board columns, in workflow order. DRAFT is included so freshly created orders are visible.
const BOARD_COLUMNS = ['DRAFT', 'OPEN', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED'] as const;
// The API caps ?limit at 100 (backend routes/workOrders.ts); columns beyond it show "showing N of M".
const BOARD_PAGE_SIZE = 100;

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

/** A finished work order's priority no longer helps anyone decide what to do next. */
const isClosedStatus = (status: string) => status === 'COMPLETED' || status === 'CANCELLED';

export default function WorkOrders() {
    const { user } = useAuthStore();
    const { currentFacility } = useFacilityStore();
    const t = useTerminology();
    const { t: i18t } = useTranslation();
    const pageHeading = resolveIdentityLabel(
        'work-orders',
        'heading',
        t,
        i18t,
    ) || t.workOrders;
    const [searchParams, setSearchParams] = useSearchParams();
    const navigate = useNavigate();
    const [viewMode, setViewMode] = useState<'list' | 'kanban'>('list');
    const [filtersOpen, setFiltersOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState('');
    const [typeFilter, setTypeFilter] = useState('');
    const [priorityFilter, setPriorityFilter] = useState('');
    const [facilityFilter, setFacilityFilter] = useState(currentFacility?.id || '');
    // Quick filters, applied server-side: "mine" combines with either due window.
    const [mineOnly, setMineOnly] = useState(false);
    const [dueFilter, setDueFilter] = useState<'' | 'overdue' | 'week'>('');
    const [page, setPage] = useState(1);
    // Only technicians can be assignees (backend assignee rule).
    const canBeAssigned = user?.role === 'TECHNICIAN';
    const canCreate = canWriteWithPermission(user, 'WORK_ORDER_CREATE');
    // Open create modal immediately when URL has ?create=true (e.g. dashboard quick-action)
    const [showCreateModal, setShowCreateModal] = useState(
        () => canCreate && searchParams.get('create') === 'true',
    );

    // The header facility selector is the application-wide scope. Keep this
    // page's local filter aligned when users switch facilities after mount.
    useEffect(() => {
        setFacilityFilter(currentFacility?.id || '');
    }, [currentFacility?.id]);

    // Stable close handler — clears the ?create=true URL param so that
    // refreshing the page does not unexpectedly re-open the modal (B8).
    // useCallback also prevents identity churn into Modal's handleKeyDown effect.
    const closeCreateModal = useCallback(() => {
        setShowCreateModal(false);
        if (searchParams.get('create')) {
            const nextParams = new URLSearchParams(searchParams);
            nextParams.delete('create');
            setSearchParams(nextParams, { replace: true });
        }
    }, [searchParams, setSearchParams]);

    // Direct navigation must obey the same guard as the visible create button.
    // Clear a stale/deep-linked query param instead of presenting a form the API
    // will reject. `isOpen` below also keeps this flash-free on first render.
    useEffect(() => {
        if (canCreate || searchParams.get('create') !== 'true') return;
        setShowCreateModal(false);
        const nextParams = new URLSearchParams(searchParams);
        nextParams.delete('create');
        setSearchParams(nextParams, { replace: true });
    }, [canCreate, searchParams, setSearchParams]);

    // React Query: fetch work orders
    const filterParams = {
        ...(typeFilter && { type: typeFilter }),
        ...(priorityFilter && { priority: priorityFilter }),
        ...(facilityFilter && { facilityId: facilityFilter }),
        ...(searchQuery && { search: searchQuery }),
        ...(mineOnly && canBeAssigned && user?.id && { assignedToId: user.id }),
        ...(dueFilter && { due: dueFilter }),
    };
    const workOrderParams = {
        ...(statusFilter && { status: statusFilter }),
        ...filterParams,
        page,
    };

    // A new filter set starts from its first page.
    useEffect(() => {
        setPage(1);
    }, [statusFilter, typeFilter, priorityFilter, facilityFilter, searchQuery, mineOnly, dueFilter]);

    const isKanban = viewMode === 'kanban';

    // Only the active view's queries run. Everything shares the ['workOrders'] root, so a
    // mutation elsewhere that invalidates it refreshes the active view now and the other
    // one on its next mount.
    const { data: workOrdersData, isLoading: loading, isLoadingError: listFailed, isRefetchError: listRefreshFailed, refetch: refetchList } = useQuery({
        queryKey: queryKeys.workOrders.list(workOrderParams),
        enabled: !isKanban,
        queryFn: async () => {
            const woResponse = await workOrdersAPI.getAll(workOrderParams);
            return { workOrders: woResponse.data || [], pagination: woResponse.pagination };
        },
    });

    // v7.3 B3: stats respect the same facility scope as the list, so the cards can no
    // longer disagree with the visible rows. Shown in both views.
    const { data: stats = null } = useQuery({
        queryKey: queryKeys.workOrders.stats(facilityFilter || undefined),
        queryFn: async () => (await workOrdersAPI.getStats(facilityFilter || undefined)).data,
    });

    // Kanban board: one capped query per status column (FUN-07), so a failed column shows
    // its own error and retry while the others stay usable (REV-F-06). A status filter that
    // is not a board column (e.g. CANCELLED) gets a column of its own instead of an empty board.
    const boardColumns: readonly string[] =
        !statusFilter || (BOARD_COLUMNS as readonly string[]).includes(statusFilter) ? BOARD_COLUMNS : [statusFilter];
    const boardQueries = useQueries({
        queries: boardColumns.map((status) => ({
            queryKey: queryKeys.workOrders.list({ ...filterParams, status, view: 'board' }),
            enabled: isKanban && (!statusFilter || statusFilter === status),
            queryFn: async () => {
                const res = await workOrdersAPI.getAll({ ...filterParams, status, page: 1, limit: BOARD_PAGE_SIZE });
                const items: WorkOrder[] = res.data || [];
                return { items, total: Number(res.pagination?.total ?? items.length) };
            },
        })),
    });
    // Whole-board spinner only until the first column resolves; after that columns load on their own.
    const boardLoading = boardQueries.some((q) => q.isLoading) && boardQueries.every((q) => !q.data && !q.isError);
    // "No work orders" is only true when every column loaded and all are empty.
    const boardIsEmpty = boardQueries.every((q) => !q.isError && !q.isLoading && !q.data?.total);
    // As in the list: a column whose first load failed shows its own retry; a failed background refresh keeps
    // the cards and the count, and one notice at the top says they may be out of date.
    const boardRefreshFailed = boardQueries.some((q) => q.isRefetchError);
    const retryBoard = () => {
        for (const q of boardQueries) if (q.isError) void q.refetch();
    };
    const workOrders: WorkOrder[] = workOrdersData?.workOrders || [];
    const pagination = workOrdersData?.pagination as { limit: number; total: number } | undefined;
    usePageClamp(page, setPage, pagination?.total, pagination?.limit ?? 20);

    // React Query: fetch facilities
    const { data: facilitiesData } = useQuery({
        queryKey: queryKeys.facilities.all(),
        queryFn: () => facilitiesAPI.getAll(),
    });
    const facilities = facilitiesData?.data || [];

    const defaultFacilityFilter = currentFacility?.id || '';
    const activeFilterCount = [
        statusFilter,
        typeFilter,
        priorityFilter,
        facilityFilter !== defaultFacilityFilter ? facilityFilter : '',
        mineOnly && canBeAssigned,
        dueFilter,
    ].filter(Boolean).length;

    const clearFilters = () => {
        setStatusFilter('');
        setTypeFilter('');
        setPriorityFilter('');
        setFacilityFilter(defaultFacilityFilter);
        setMineOnly(false);
        setDueFilter('');
    };

    const quickFilters = [
        ...(canBeAssigned ? [{ key: 'mine', label: i18t('workOrders.quickFilters.mine'), active: mineOnly, toggle: () => setMineOnly((on) => !on) }] : []),
        { key: 'overdue', label: i18t('workOrders.quickFilters.overdue'), active: dueFilter === 'overdue', toggle: () => setDueFilter((d) => (d === 'overdue' ? '' : 'overdue')) },
        { key: 'week', label: i18t('workOrders.quickFilters.week'), active: dueFilter === 'week', toggle: () => setDueFilter((d) => (d === 'week' ? '' : 'week')) },
    ];

    const isOverdue = (wo: WorkOrder) => {
        if (!wo.dueDate) return false;
        // Matches the overdue stat: drafts and paused (ON_HOLD) orders are not overdue.
        if (!['OPEN', 'IN_PROGRESS'].includes(wo.status)) return false;
        return new Date(wo.dueDate) < new Date();
    };


    const getChecklistProgress = (checklist: WorkOrder['checklist']) => {
        if (!checklist || checklist.length === 0) return null;
        const completed = checklist.filter(c => c.isCompleted).length;
        return { completed, total: checklist.length, percent: Math.round((completed / checklist.length) * 100) };
    };

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="page-title">{pageHeading}</h1>
                        <HintButton hint={i18t('workOrders.listHint', { parts: t.parts })} />
                    </div>
                    <p className="text-sm text-n-muted mt-1">{i18t('workOrders.subtitle')}</p>
                </div>
                <div className="flex items-center gap-2">
                    {/* View toggle — pill style */}
                    <div className="flex rounded-md overflow-hidden p-0.5"
                        style={{ background: 'rgb(var(--n-panel-alt))', border: '1px solid rgb(var(--n-border))' }}>
                        <button
                            onClick={() => setViewMode('list')}
                            className="min-h-[44px] min-w-[44px] p-2 rounded-btn transition-colors duration-120"
                            style={viewMode === 'list' ? {
                                background: 'rgb(var(--n-accent) / 0.14)',
                                color: 'rgb(var(--n-accent))',
                            } : { color: 'rgb(var(--n-muted))' }}
                            title={i18t('workOrders.listView')}
                            aria-label={i18t('workOrders.listView')}
                            aria-pressed={viewMode === 'list'}
                        >
                            <LayoutList size={17} />
                        </button>
                        <button
                            onClick={() => setViewMode('kanban')}
                            className="min-h-[44px] min-w-[44px] p-2 rounded-btn transition-colors duration-120"
                            style={viewMode === 'kanban' ? {
                                background: 'rgb(var(--n-accent) / 0.14)',
                                color: 'rgb(var(--n-accent))',
                            } : { color: 'rgb(var(--n-muted))' }}
                            title={i18t('workOrders.kanbanView')}
                            aria-label={i18t('workOrders.kanbanView')}
                            aria-pressed={viewMode === 'kanban'}
                        >
                            <Kanban size={17} />
                        </button>
                    </div>
                    {canCreate && (
                        <button
                            onClick={() => setShowCreateModal(true)}
                            className="btn-primary min-h-[44px] whitespace-nowrap"
                        >
                            <Plus size={18} />
                            <span>{i18t('workOrders.create')}</span>
                        </button>
                    )}
                </div>
            </div>

            {/* Stats */}
            {stats && (
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                    {[
                        { label: i18t('workOrders.overdue'), value: stats.overdue, color: 'text-n-crit', critical: Number(stats.overdue) > 0 },
                        { label: i18t('workOrders.open'), value: stats.open, color: 'text-n-accent', critical: false },
                        { label: i18t('workOrders.inProgress'), value: stats.inProgress, color: 'text-n-warn', critical: false },
                        { label: i18t('workOrders.draft'), value: stats.draft, color: 'text-n-muted', critical: false },
                        { label: i18t('workOrders.completedLast30'), value: stats.completed, color: 'text-n-ok', critical: false },
                    ].map((s) => (
                        <div
                            key={s.label}
                            className={`card !p-3 text-center ${s.critical ? 'col-span-2 sm:col-span-1 !border-n-crit/30 bg-n-crit/5' : ''}`}
                        >
                            <p className={`text-2xl font-bold tabular-nums ${s.color}`}>{s.value}</p>
                            <p className="font-mono text-[9px] uppercase tracking-[0.08em] text-n-muted mt-1">{s.label}</p>
                        </div>
                    ))}
                </div>
            )}

            {/* Filters */}
            <div className="space-y-3">
                <SearchInput value={searchQuery} onChange={setSearchQuery} placeholder={i18t('workOrders.searchPlaceholder')} className="w-full" debounceMs={300} />
                <div role="group" aria-label={i18t('workOrders.quickFilters.label')} className="flex flex-wrap gap-2">
                    {quickFilters.map((f) => (
                        <button
                            key={f.key}
                            type="button"
                            onClick={f.toggle}
                            aria-pressed={f.active}
                            className={`min-h-11 rounded-lg border px-3 text-sm transition-colors duration-120 ${f.active ? 'border-n-accent text-n-accent bg-n-accent/10' : 'border-n-border text-n-text-sub'}`}
                        >
                            {f.label}
                        </button>
                    ))}
                </div>
                <div className="flex items-center justify-between gap-3 sm:hidden">
                    <button
                        type="button"
                        className="btn-secondary flex-1 justify-between"
                        aria-expanded={filtersOpen}
                        aria-controls="work-order-filters"
                        onClick={() => setFiltersOpen((open) => !open)}
                    >
                        <span className="flex items-center gap-2">
                            <Filter size={18} />
                            {i18t('common.filter')}
                            {activeFilterCount > 0 && (
                                <span className="inline-flex min-w-5 h-5 items-center justify-center rounded-full bg-n-accent text-[rgb(var(--n-on-accent))] text-[11px] font-semibold tabular-nums">
                                    {activeFilterCount}
                                </span>
                            )}
                        </span>
                        <CaretDown size={16} className={`transition-transform duration-120 ${filtersOpen ? 'rotate-180' : ''}`} />
                    </button>
                    {activeFilterCount > 0 && (
                        <button type="button" className="btn-ghost px-3" onClick={clearFilters}>
                            {i18t('common.clearFilters')}
                        </button>
                    )}
                </div>
                <div
                    id="work-order-filters"
                    className={`${filtersOpen ? 'grid' : 'hidden'} grid-cols-1 gap-3 sm:flex sm:flex-wrap`}
                >
                    <select aria-label={i18t('workOrders.status')} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="select w-full sm:w-auto sm:min-w-[150px]">
                        <option value="">{i18t('workOrders.allStatuses')}</option>
                        {Object.entries(STATUS_KEYS).map(([k, key]) => (
                            <option key={k} value={k}>{i18t(key)}</option>
                        ))}
                    </select>
                    <select aria-label={i18t('common.type')} value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="select w-full sm:w-auto sm:min-w-[140px]">
                        <option value="">{i18t('workOrders.allTypes')}</option>
                        {Object.entries(TYPE_KEYS).map(([k, v]) => (
                            <option key={k} value={k}>{i18t(v.key)}</option>
                        ))}
                    </select>
                    <select aria-label={i18t('workOrders.priority')} value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)} className="select w-full sm:w-auto sm:min-w-[140px]">
                        <option value="">{i18t('workOrders.allPriorities')}</option>
                        {Object.entries(PRIORITY_KEYS).map(([k, key]) => (
                            <option key={k} value={k}>{i18t(key)}</option>
                        ))}
                    </select>
                    <select aria-label={i18t('common.facility')} value={facilityFilter} onChange={(e) => setFacilityFilter(e.target.value)} className="select w-full sm:w-auto sm:min-w-[160px]">
                        {isAdmin(user) && <option value="">{i18t('common.all')} {t.facilities}</option>}
                        {facilities.map((f: any) => (
                            <option key={f.id} value={f.id}>{f.name}</option>
                        ))}
                    </select>
                    {activeFilterCount > 0 && (
                        <button type="button" className="btn-ghost hidden sm:inline-flex" onClick={clearFilters}>
                            {i18t('common.clearFilters')}
                        </button>
                    )}
                </div>
            </div>

            {/* Content */}
            {!isKanban && listRefreshFailed && <RefreshFailedNotice onRetry={() => void refetchList()} />}
            {isKanban && boardRefreshFailed && <RefreshFailedNotice onRetry={retryBoard} />}
            {(isKanban ? boardLoading : loading) ? (
                <div className="flex justify-center py-16">
                    <div className="w-8 h-8 border-2 border-n-accent border-t-transparent rounded-full animate-spin" />
                </div>
            ) : !isKanban && listFailed ? (
                // A failed first load is not an empty list (the kanban columns report their own failures).
                <ErrorState message={i18t('workOrders.loadFailed')} onRetry={() => void refetchList()} />
            ) : (isKanban ? boardIsEmpty : workOrders.length === 0) ? (
                <EmptyState
                    icon={ClipboardList}
                    title={i18t('workOrders.noWorkOrders')}
                    headingLevel={2}
                    description={i18t('workOrders.noWorkOrdersDesc')}
                />
            ) : !isKanban ? (
                /* LIST VIEW */
                <div className="space-y-3">
                    {workOrders.map((wo) => {
                        const progress = getChecklistProgress(wo.checklist);
                        const overdue = isOverdue(wo);
                        return (
                            <Link
                                key={wo.id}
                                to={`/work-orders/${wo.id}`}
                                className="card block p-4 border-s-[3px] hover:shadow-panel-hover transition-shadow duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-n-accent focus-visible:ring-offset-2 focus-visible:ring-offset-n-bg"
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
                            >
                                <div className="flex items-start gap-4">
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                            <span className="text-xs font-mono text-n-muted">{wo.workOrderNumber}</span>
                                            <StatusBadge status={wo.status} />
                                            {!isClosedStatus(wo.status) && <StatusBadge status={wo.priority} />}
                                            <span className={`text-xs ${TYPE_KEYS[wo.type]?.color}`}>
                                                {i18t(TYPE_KEYS[wo.type]?.key || '')}
                                            </span>
                                            {overdue && <StatusBadge status="OVERDUE" />}
                                            {wo.waitReasonCode && <StatusBadge status={wo.waitReasonCode} />}
                                        </div>
                                        <h3 className="text-sm font-semibold text-n-text mt-1.5">{wo.title}</h3>
                                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-2 text-xs text-n-muted">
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
                                                    <Clock size={12} /> {i18t('common.hoursShort', { hours: wo.estimatedHours })}
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                    {progress && (
                                        <div className="text-end flex-shrink-0">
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
                            </Link>
                        );
                    })}
                </div>
            ) : (
                /* KANBAN VIEW */
                <div className={`grid grid-cols-1 gap-4 ${boardColumns.length === 1 ? 'max-w-sm' : 'md:grid-cols-2 xl:grid-cols-5'}`}>
                    {boardColumns.map((colStatus, colIndex) => {
                        const colQuery = boardQueries[colIndex];
                        const colWOs = colQuery?.data?.items ?? [];
                        const colTotal = colQuery?.data?.total ?? 0;
                        return (
                            <div key={colStatus} className="space-y-3">
                                <div className="flex items-center justify-between px-3 py-2 rounded-md" style={{ background: 'rgb(var(--n-bg-deep))' }}>
                                    <StatusBadge status={colStatus} size="sm" />
                                    <span className="text-xs font-medium text-n-muted">{colQuery?.isLoadingError ? '–' : colTotal}</span>
                                </div>
                                {colTotal > colWOs.length && (
                                    <p className="px-1 text-xs text-n-muted">
                                        {i18t('workOrders.columnShowing', { shown: colWOs.length, total: colTotal })}
                                    </p>
                                )}
                                <div className="space-y-2 min-h-[100px]">
                                    {colWOs.map((wo) => {
                                        const overdue = isOverdue(wo);
                                        const progress = getChecklistProgress(wo.checklist);
                                        return (
                                            <Link
                                                key={wo.id}
                                                to={`/work-orders/${wo.id}`}
                                                className={`card block ${overdue ? '!border-n-crit' : ''} p-3 hover:shadow-panel-hover transition-shadow duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-n-accent focus-visible:ring-offset-2 focus-visible:ring-offset-n-bg`}
                                            >
                                                <div className="flex items-center gap-2 mb-1.5">
                                                    <span className="text-[10px] font-mono text-n-muted">{wo.workOrderNumber}</span>
                                                    {!isClosedStatus(wo.status) && <StatusBadge status={wo.priority} size="sm" />}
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
                                            </Link>
                                        );
                                    })}
                                    {colQuery?.isLoadingError ? (
                                        <div role="alert" className="text-center py-6 text-xs text-n-crit space-y-2">
                                            <p>{i18t('workOrders.columnLoadFailed')}</p>
                                            <Button variant="secondary" size="sm" onClick={() => colQuery.refetch()}>
                                                {i18t('common.retry')}
                                            </Button>
                                        </div>
                                    ) : colQuery?.isLoading ? (
                                        <div className="flex justify-center py-8">
                                            <div className="w-5 h-5 border-2 border-n-accent border-t-transparent rounded-full animate-spin" />
                                        </div>
                                    ) : colWOs.length === 0 && (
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

            {!isKanban && pagination && pagination.total > pagination.limit && (
                <div className="flex items-center justify-between">
                    <p className="text-sm text-n-muted">
                        {i18t('common.showing')} {(page - 1) * pagination.limit + 1} - {Math.min(page * pagination.limit, pagination.total)} {i18t('common.of')} {pagination.total}
                    </p>
                    <div className="flex gap-2">
                        <Button variant="secondary" size="sm" disabled={page === 1} onClick={() => setPage(p => p - 1)}>
                            {i18t('common.previous')}
                        </Button>
                        <Button variant="secondary" size="sm" disabled={page * pagination.limit >= pagination.total} onClick={() => setPage(p => p + 1)}>
                            {i18t('common.next')}
                        </Button>
                    </div>
                </div>
            )}

            {/* CREATE MODAL — v7.3: isolated component (B1 focus fix, B3 facility required, B7 state reset) */}
            <WorkOrderCreateModal
                isOpen={canCreate && showCreateModal}
                onClose={closeCreateModal}
                facilities={facilities}
                canAssign={hasPermission(user, 'WORK_ORDER_MANAGE')}
                selfAssignId={user?.role === 'TECHNICIAN' ? user.id : undefined}
                currentFacilityId={currentFacility?.id || null}
                defaultFacilityId={(user as any)?.primaryFacilityId}
                onCreated={(id) => navigate(`/work-orders/${id}`)}
            />
        </div>
    );
}
