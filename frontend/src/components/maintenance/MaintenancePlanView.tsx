import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { CalendarCheck, ClockCounterClockwise, DownloadSimple, Printer, Wrench } from '@phosphor-icons/react';
import { maintenanceAPI, systemsAPI } from '../../services/api';
import type { MaintenancePlanRow, MaintenancePlanStatus } from '../../services/api/maintenance';
import { queryKeys } from '../../services/queryKeys';
import { canWriteWithPermission, hasPermission, useAuthStore } from '../../store/authStore';
import { useFacilityStore } from '../../store/facilityStore';
import { useTerminology } from '../../hooks/useTerminology';
import { formatDate, formatNumber, lowerCase } from '../../lib/format';
import { calendarDay, exportFileName, isoDate, openPrintDocument, saveCsv, toCsv, type ExportTable } from '../../lib/maintenanceExport';
import DataTable from '../DataTable';
import EmptyState from '../EmptyState';
import ErrorState from '../ui/ErrorState';
import SearchInput from '../SearchInput';
import StatusBadge from '../StatusBadge';
import WorkOrderCreateModal from '../WorkOrderCreateModal';

const PAGE_SIZE = 25;
const STATUSES: MaintenancePlanStatus[] = ['OVERDUE', 'DUE_SOON', 'PLANNED'];
const FILTER_KEYS = ['scope', 'system', 'status', 'q', 'hours', 'sort', 'dir', 'page'];

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** "3 d overdue" / "12 d left" and "40 h overdue" / "Due now" / "120 h left", one line each. */
export function remainingLabels(row: MaintenancePlanRow, t: Translate): string[] {
    const lines: string[] = [];
    if (row.daysOverdue !== null) lines.push(t('maintenancePlan.overdueDays', { value: row.daysOverdue }));
    // Due today is not overdue yet (product rule); it becomes overdue the next day.
    else if (row.daysRemaining === 0) lines.push(t('maintenancePlan.dueToday'));
    else if (row.daysRemaining !== null) lines.push(t('maintenancePlan.daysLeft', { value: row.daysRemaining }));
    if (row.hoursRemaining !== null) {
        lines.push(row.hoursRemaining < 0
            ? t('maintenancePlan.overdueHours', { value: -row.hoursRemaining })
            : row.hoursRemaining === 0 ? t('maintenancePlan.dueNow') : t('maintenancePlan.hoursLeft', { value: row.hoursRemaining }));
    }
    return lines;
}

/** Status words; a part whose work is done and awaits approval says so (nothing needs to be opened). */
export function statusLabel(row: MaintenancePlanRow, t: Translate): string {
    const due = t(`maintenancePlan.status.${row.status}`);
    return row.openWorkOrder?.awaitingApproval ? `${t('maintenancePlan.awaitingApproval')} (${due})` : due;
}

/** A 403: the facility is not (or no longer) the caller's. */
export const isForbidden = (error: unknown) => (error as { response?: { status?: number } } | null)?.response?.status === 403;

const hoursText = (t: Translate, hours: number | null) => (hours === null ? null : t('maintenancePlan.hours', { value: formatNumber(Math.round(hours)) }));

function planTable(rows: MaintenancePlanRow[], t: Translate, term: { facility: string; system: string; part: string }): ExportTable {
    return {
        title: t('maintenancePlan.printTitle'),
        columns: [term.facility, term.system, term.part, t('maintenancePlan.partNumber'), t('maintenancePlan.intervalDays'),
            t('maintenancePlan.intervalHours'), t('maintenancePlan.lastDone'), t('maintenancePlan.lastDoneHours'), t('maintenancePlan.nextDue'),
            t('maintenancePlan.nextDueHours'), t('maintenancePlan.remaining'), t('common.status'), t('maintenancePlan.workOrder')],
        rows: rows.map((row) => [row.facility.name, row.system.name, row.name, row.partNumber, row.intervalDays, row.intervalHours,
            isoDate(row.lastMaintenanceDate), row.lastMaintenanceHours, isoDate(row.nextMaintenanceDate), row.nextMaintenanceHours,
            remainingLabels(row, t).join(' / '), statusLabel(row, t), row.openWorkOrder?.workOrderNumber ?? null]),
    };
}

export default function MaintenancePlanView() {
    const { t } = useTranslation();
    const term = useTerminology();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const user = useAuthStore((state) => state.user);
    const { currentFacilityId, currentFacility } = useFacilityStore();
    const [params, setParams] = useSearchParams();
    const [search, setSearch] = useState(params.get('q') ?? '');
    const [createFor, setCreateFor] = useState<MaintenancePlanRow | null>(null);
    const [exporting, setExporting] = useState(false);

    const scopeAll = params.get('scope') === 'all' || !currentFacilityId;
    const systemId = scopeAll ? '' : params.get('system') ?? '';
    const status = STATUSES.find((value) => value === params.get('status')) ?? '';
    const sortKey = params.get('sort');
    const sortDir = params.get('dir') === 'desc' ? 'desc' : 'asc';
    const page = Math.max(1, Number(params.get('page')) || 1);

    const update = (changes: Record<string, string | null>, keepPage = false) => setParams((prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(changes)) {
            if (value) next.set(key, value);
            else next.delete(key);
        }
        if (!keepPage) next.delete('page');
        return next;
    }, { replace: true });

    // Typing goes to the URL after a pause, so a link reproduces the search without a request per key.
    useEffect(() => {
        if (search === (params.get('q') ?? '')) return undefined;
        const timer = setTimeout(() => update({ q: search.trim() || null }), 300);
        return () => clearTimeout(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [search]);

    const apiParams: Record<string, string> = {
        ...(!scopeAll && currentFacilityId ? { facilityId: currentFacilityId } : {}),
        ...(systemId ? { systemId } : {}),
        ...(status ? { status } : {}),
        ...(params.get('q') ? { q: params.get('q')! } : {}),
        ...(params.get('hours') === '1' ? { hoursOnly: 'true' } : {}),
        ...(sortKey ? { sort: sortKey, dir: sortDir } : {}),
    };
    const planQuery = useQuery({
        queryKey: queryKeys.maintenance.all('plan', apiParams, page),
        queryFn: () => maintenanceAPI.getPlan({ ...apiParams, page: String(page), limit: String(PAGE_SIZE) }),
        // Keep the rows on screen while a new filter, sort or page loads.
        placeholderData: keepPreviousData,
    });
    const systemsQuery = useQuery({
        queryKey: queryKeys.systems.byFacility(currentFacilityId ?? undefined),
        queryFn: async () => (await systemsAPI.getAll(currentFacilityId!)).data ?? [],
        enabled: !scopeAll && Boolean(currentFacilityId),
    });
    const systems: Array<{ id: string; name: string }> = systemsQuery.data ?? [];

    const plan = planQuery.data;
    const rows = plan?.data ?? [];
    const canCreateWorkOrder = canWriteWithPermission(user, 'WORK_ORDER_CREATE');
    const facilityPage = currentFacilityId ? `/facilities/${currentFacilityId}` : '/facilities';
    const facilityWord = lowerCase(term.facility);

    const runExport = async (kind: 'csv' | 'print') => {
        setExporting(true);
        try {
            // One request: the server returns the first rows of this filter up to its export cap.
            const result = await maintenanceAPI.getPlan({ ...apiParams, export: 'true' });
            const all = result.data;
            const total = result.pagination.total;
            // Rows left out are stated in the file itself, not only on screen.
            const notice = total > all.length ? t('maintenancePlan.exportTruncated', { value: all.length, total }) : undefined;
            if (notice) toast(notice);
            const table = { ...planTable(all, t, term), notice };
            const scopeName = scopeAll ? `${t('common.all')} ${term.facilities}` : currentFacility?.name ?? '';
            if (kind === 'csv') {
                saveCsv(exportFileName('maintenance-plan'), toCsv(table));
            } else if (!openPrintDocument({ title: table.title, subtitle: [scopeName, notice].filter(Boolean).join(' · '), sections: [{ heading: '', table }] })) {
                toast.error(t('maintenancePlan.printBlocked'));
            }
        } catch {
            toast.error(t('maintenancePlan.exportFailed'));
        } finally {
            setExporting(false);
        }
    };

    const columns = [
        {
            key: 'name', title: term.part, sortable: true,
            render: (row: MaintenancePlanRow) => (
                <div className="min-w-[10rem]">
                    <div className="font-medium text-n-text">{row.name}</div>
                    {row.partNumber && <div className="text-xs text-n-muted">#{row.partNumber}</div>}
                </div>
            ),
        },
        { key: 'facility', title: term.facility, sortable: true, render: (row: MaintenancePlanRow) => row.facility.name },
        { key: 'system', title: term.system, sortable: true, render: (row: MaintenancePlanRow) => row.system.name },
        {
            key: 'interval', title: t('maintenancePlan.interval'), sortable: true,
            render: (row: MaintenancePlanRow) => <Lines lines={[row.intervalDays === null ? null : t('maintenancePlan.days', { value: row.intervalDays }), hoursText(t, row.intervalHours)]} />,
        },
        {
            key: 'lastMaintenance', title: t('maintenancePlan.lastDone'), sortable: true,
            render: (row: MaintenancePlanRow) => <Lines lines={[row.lastMaintenanceDate ? formatDate(calendarDay(row.lastMaintenanceDate)) : null, hoursText(t, row.lastMaintenanceHours)]} />,
        },
        {
            key: 'nextDue', title: t('maintenancePlan.nextDue'), sortable: true,
            render: (row: MaintenancePlanRow) => <Lines lines={[row.nextMaintenanceDate ? formatDate(calendarDay(row.nextMaintenanceDate)) : null, hoursText(t, row.nextMaintenanceHours)]} />,
        },
        {
            key: 'remaining', title: t('maintenancePlan.remaining'), sortable: true,
            render: (row: MaintenancePlanRow) => <Lines lines={remainingLabels(row, t)} strong={row.status === 'OVERDUE' && !row.openWorkOrder?.awaitingApproval} />,
        },
        {
            key: 'status', title: t('common.status'), sortable: true,
            render: (row: MaintenancePlanRow) => row.openWorkOrder?.awaitingApproval ? (
                <StatusBadge status="PENDING" label={t('maintenancePlan.awaitingApproval')} />
            ) : (
                <StatusBadge status={row.status === 'PLANNED' ? 'UPCOMING' : row.status} label={t(`maintenancePlan.status.${row.status}`)} />
            ),
        },
        {
            key: 'workOrder', title: t('maintenancePlan.workOrder'),
            render: (row: MaintenancePlanRow) => row.openWorkOrder ? (
                <div className="flex flex-col items-start">
                    <Link to={`/work-orders/${row.openWorkOrder.id}`} className="inline-flex min-h-11 items-center gap-2 text-n-accent hover:underline">
                        {row.openWorkOrder.workOrderNumber}
                        <StatusBadge status={row.openWorkOrder.status} />
                    </Link>
                    {row.openWorkOrder.maintenanceRecordId && (
                        <Link
                            to={`/maintenance?view=records&record=${encodeURIComponent(row.openWorkOrder.maintenanceRecordId)}`}
                            className="inline-flex min-h-11 items-center text-sm text-n-accent hover:underline"
                        >
                            {t('maintenancePlan.openRecord')}
                        </Link>
                    )}
                </div>
            ) : canCreateWorkOrder ? (
                <button type="button" className="btn-secondary btn-sm !min-h-11 whitespace-nowrap" onClick={() => setCreateFor(row)}>
                    <Wrench size={14} className="mr-1" /> {t('maintenancePlan.createWorkOrder')}
                </button>
            ) : <span className="text-n-muted">—</span>,
        },
        {
            key: 'history', title: '',
            render: (row: MaintenancePlanRow) => (
                <Link
                    to={`/maintenance?view=history&partId=${encodeURIComponent(row.id)}`}
                    className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--n-radius-btn)] text-n-muted hover:bg-n-panel-alt hover:text-n-text"
                    aria-label={`${t('maintenancePlan.history')}: ${row.name}`}
                    title={t('maintenancePlan.history')}
                >
                    <ClockCounterClockwise size={18} />
                </Link>
            ),
        },
    ];

    let body: JSX.Element;
    if (planQuery.isError) {
        // A refused facility cannot succeed on retry: say so, without a Retry button.
        body = isForbidden(planQuery.error)
            ? <div className="card"><ErrorState message={t('errors.FACILITY_ACCESS_DENIED')} /></div>
            : <div className="card"><ErrorState message={t('maintenancePlan.loadFailed')} onRetry={() => void planQuery.refetch()} /></div>;
    } else if (plan && plan.scope.equipment === 0) {
        body = (
            <div className="card">
                <EmptyState
                    icon={Wrench}
                    title={t('maintenancePlan.emptyNoEquipmentTitle')}
                    description={t('maintenancePlan.emptyNoEquipmentDesc', { facility: facilityWord })}
                    action={{ label: t('maintenancePlan.openFacility', { facility: facilityWord }), onClick: () => navigate(facilityPage) }}
                />
            </div>
        );
    } else if (plan && plan.scope.scheduled === 0) {
        body = (
            <div className="card">
                <EmptyState
                    icon={CalendarCheck}
                    title={t('maintenancePlan.emptyNoIntervalsTitle')}
                    description={t('maintenancePlan.emptyNoIntervalsDesc', { facility: facilityWord })}
                    action={{ label: t('maintenancePlan.openFacility', { facility: facilityWord }), onClick: () => navigate(facilityPage) }}
                />
            </div>
        );
    } else if (plan && plan.pagination.total === 0) {
        body = (
            <div className="card">
                <EmptyState
                    icon={CalendarCheck}
                    title={t('maintenancePlan.emptyFilteredTitle')}
                    action={{ label: t('maintenancePlan.clearFilters'), onClick: () => { setSearch(''); update(Object.fromEntries(FILTER_KEYS.map((key) => [key, null]))); } }}
                />
            </div>
        );
    } else {
        body = (
            <DataTable
                columns={columns}
                data={rows}
                loading={planQuery.isLoading}
                serverPagination
                pageSize={PAGE_SIZE}
                currentPage={page}
                totalItems={plan?.pagination.total ?? 0}
                onPageChange={(next) => update({ page: String(next) }, true)}
                sort={sortKey ? { key: sortKey, dir: sortDir } : null}
                onSortChange={(next) => update({ sort: next?.key ?? null, dir: next?.dir ?? null })}
                compact
            />
        );
    }

    const chip = (value: MaintenancePlanStatus | '', label: string, count?: number) => (
        <button
            key={value || 'all'}
            type="button"
            aria-pressed={status === value}
            onClick={() => update({ status: value || null })}
            className={`min-h-11 rounded-[var(--n-radius-btn)] border px-3 text-sm font-medium ${status === value
                ? 'border-n-accent bg-n-accent/10 text-n-accent'
                : 'border-n-border text-n-text-sub hover:bg-n-panel-alt'}`}
        >
            {label}{count !== undefined && <span className="ml-1.5 text-n-muted">{count}</span>}
        </button>
    );

    return (
        <div className="space-y-4">
            <div className="card p-4 space-y-3">
                <div className="flex flex-col gap-3 md:flex-row md:items-center">
                    <SearchInput value={search} onChange={setSearch} placeholder={t('maintenancePlan.searchPlaceholder')} className="flex-1" />
                    <select
                        className="select min-h-11 w-full md:w-auto"
                        aria-label={t('maintenancePlan.scope')}
                        value={scopeAll ? 'all' : 'current'}
                        onChange={(event) => update({ scope: event.target.value === 'all' ? 'all' : null, system: null })}
                    >
                        {currentFacilityId && <option value="current">{currentFacility?.name ?? term.facility}</option>}
                        <option value="all">{`${t('common.all')} ${term.facilities}`}</option>
                    </select>
                    {!scopeAll && (
                        <select
                            className="select min-h-11 w-full md:w-auto"
                            aria-label={term.system}
                            value={systemId}
                            onChange={(event) => update({ system: event.target.value || null })}
                        >
                            <option value="">{`${t('common.all')} ${term.systems}`}</option>
                            {systems.map((system) => <option key={system.id} value={system.id}>{system.name}</option>)}
                        </select>
                    )}
                </div>
                <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('common.status')}>
                    {chip('', t('common.all'))}
                    {STATUSES.map((value) => chip(value, t(`maintenancePlan.status.${value}`), plan?.counts[value]))}
                    <label className="inline-flex min-h-11 items-center gap-2 px-2 text-sm text-n-text-sub">
                        <input
                            type="checkbox"
                            className="h-5 w-5"
                            checked={params.get('hours') === '1'}
                            onChange={(event) => update({ hours: event.target.checked ? '1' : null })}
                        />
                        {t('maintenancePlan.hoursOnly')}
                    </label>
                    <div className="ml-auto flex flex-wrap gap-2">
                        {rows.length > 0 && (
                            <Link
                                to={`/maintenance?view=history&partIds=${rows.map((row) => encodeURIComponent(row.id)).join(',')}`}
                                className="btn-secondary btn-sm !min-h-11"
                            >
                                <ClockCounterClockwise size={16} className="mr-1" /> {t('maintenancePlan.historyOfListed')}
                            </Link>
                        )}
                        <button type="button" className="btn-secondary btn-sm !min-h-11" disabled={exporting || rows.length === 0} onClick={() => void runExport('csv')}>
                            <DownloadSimple size={16} className="mr-1" /> {t('maintenancePlan.exportCsv')}
                        </button>
                        <button type="button" className="btn-secondary btn-sm !min-h-11" disabled={exporting || rows.length === 0} onClick={() => void runExport('print')}>
                            <Printer size={16} className="mr-1" /> {t('maintenancePlan.print')}
                        </button>
                    </div>
                </div>
                <p className="text-xs text-n-muted">{t('maintenancePlan.orderRule')}</p>
                {plan && plan.scope.scheduled > 0 && plan.scope.equipment > plan.scope.scheduled && (
                    <p className="text-sm text-n-text-sub" role="status">
                        {t('maintenancePlan.unscheduled', { value: plan.scope.equipment - plan.scope.scheduled })}{' '}
                        <Link to={facilityPage} className="inline-flex min-h-11 items-center text-n-accent hover:underline">
                            {t('maintenancePlan.openFacility', { facility: facilityWord })}
                        </Link>
                    </p>
                )}
            </div>

            {body}

            {createFor && (
                <WorkOrderCreateModal
                    isOpen
                    onClose={() => setCreateFor(null)}
                    facilities={[createFor.facility]}
                    canAssign={hasPermission(user, 'WORK_ORDER_MANAGE')}
                    selfAssignId={user?.role === 'TECHNICIAN' ? user.id : undefined}
                    currentFacilityId={createFor.facility.id}
                    defaults={{ systemId: createFor.system.id, partId: createFor.id, title: createFor.name }}
                    onCreated={() => void queryClient.invalidateQueries({ queryKey: queryKeys.maintenance.all('plan') })}
                />
            )}
        </div>
    );
}

function Lines({ lines, strong = false }: { lines: Array<string | null>; strong?: boolean }) {
    const shown = lines.filter((line): line is string => Boolean(line));
    if (shown.length === 0) return <span className="text-n-muted">—</span>;
    return (
        <div className={`whitespace-nowrap ${strong ? 'font-semibold text-n-crit' : ''}`}>
            {shown.map((line) => <div key={line}>{line}</div>)}
        </div>
    );
}
