import { useSearchParams, Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { ClockCounterClockwise, DownloadSimple, Image, Paperclip, Printer } from '@phosphor-icons/react';
import { documentsAPI, maintenanceAPI } from '../../services/api';
import type { EquipmentHistory, HistoryEvent, HistoryFile } from '../../services/api/maintenance';
import { queryKeys } from '../../services/queryKeys';
import { useTerminology } from '../../hooks/useTerminology';
import { formatDate, formatDateTime, formatNumber, lowerCase } from '../../lib/format';
import { calendarDay, exportFileName, isoDate, isoDateTime, openPrintDocument, saveCsv, toCsv, type ExportCell, type PrintSection } from '../../lib/maintenanceExport';
import { isForbidden } from './MaintenancePlanView';
import EmptyState from '../EmptyState';
import ErrorState from '../ui/ErrorState';
import StatusBadge from '../StatusBadge';

type Translate = (key: string, options?: Record<string, unknown>) => string;
type Part = EquipmentHistory['parts'][number];
const TARGETS = ['partId', 'partIds', 'systemId', 'facilityId'] as const;

/** One event as display/export fields; the same rows feed the screen, the CSV and the print. */
export function historyRow(event: HistoryEvent, t: Translate) {
    const hours = (value: number) => t('maintenancePlan.hours', { value: formatNumber(Math.round(value * 10) / 10) });
    switch (event.kind) {
        case 'maintenance':
            return {
                date: event.performedTime ? `${isoDate(event.at)} ${event.performedTime}` : isoDate(event.at),
                entry: t('equipmentHistory.kind.maintenance'),
                details: [
                    event.maintenanceType ? `${event.maintenanceType}: ${event.description}` : event.description,
                    event.notes,
                    event.reviewComment ? `${t('maintenance.reviewNote')}: ${event.reviewComment}` : null,
                ].filter(Boolean).join(' — '),
                workOrder: event.workOrder,
                by: event.performedBy,
                counter: event.counter,
                status: t(`status.${event.status}`),
                approval: [event.approvedBy, isoDateTime(event.approvedAt)].filter(Boolean).join(', '),
                files: [...event.documents, ...event.photos],
            };
        case 'workOrder':
            return {
                date: isoDateTime(event.at), entry: t('equipmentHistory.kind.workOrder'), details: event.title, workOrder: { id: event.id, workOrderNumber: event.workOrderNumber },
                by: event.completedBy, counter: null, status: t('status.COMPLETED'), approval: '', files: event.documents,
            };
        case 'reading':
            return {
                date: isoDateTime(event.at),
                entry: t(event.correction ? 'equipmentHistory.kind.correction' : 'equipmentHistory.kind.reading'),
                details: [
                    event.correction && event.previousReading !== null ? t('equipmentHistory.previous', { value: hours(event.previousReading) }) : null,
                    event.notes ? (event.correction ? t('equipmentHistory.reason', { value: event.notes }) : event.notes) : null,
                ].filter(Boolean).join(' — '),
                workOrder: null, by: event.recordedBy, counter: event.reading, status: '', approval: '', files: [] as HistoryFile[],
            };
        default:
            return {
                date: isoDateTime(event.at), entry: t('equipmentHistory.kind.document'), details: event.name, workOrder: null,
                by: null, counter: null, status: '', approval: '', files: [{ id: event.id, name: event.name, scan: event.scan }],
            };
    }
}

/** A document that has not passed its malware scan (photos carry no scan state). */
const blocked = (file: HistoryFile) => file.scan !== undefined && file.scan !== 'CLEAN';
const fileLabel = (file: HistoryFile, t: Translate) => (blocked(file) ? `${file.name} (${t(`manuals.malwareStatus.${file.scan}`)})` : file.name);

function partLabel(part: Part) {
    return `${part.facility.name} › ${part.system.name} › ${part.name}${part.partNumber ? ` (#${part.partNumber})` : ''}`;
}

function partMeta(part: Part, t: Translate) {
    const hours = (value: number | null) => (value === null ? '' : ` / ${t('maintenancePlan.hours', { value: formatNumber(Math.round(value)) })}`);
    return [
        `${t('maintenancePlan.interval')}: ${[part.intervalDays === null ? null : t('maintenancePlan.days', { value: part.intervalDays }), part.intervalHours === null ? null : t('maintenancePlan.hours', { value: formatNumber(Math.round(part.intervalHours)) })].filter(Boolean).join(' / ')}`,
        `${t('maintenancePlan.lastDone')}: ${isoDate(part.lastMaintenanceDate) || '—'}`,
        `${t('maintenancePlan.nextDue')}: ${isoDate(part.nextMaintenanceDate) || '—'}${hours(part.nextMaintenanceHours)}`,
        part.currentRunningHours === null ? null : `${t('runningHours.currentCounter')}: ${formatNumber(Math.round(part.currentRunningHours))}`,
    ].filter(Boolean).join(' · ');
}

export default function EquipmentHistoryView() {
    const { t } = useTranslation();
    const term = useTerminology();
    const navigate = useNavigate();
    const [params] = useSearchParams();
    const target = TARGETS.find((key) => params.get(key));
    const query = useQuery({
        queryKey: queryKeys.maintenance.all('history', target, target ? params.get(target) : null),
        queryFn: () => maintenanceAPI.getHistory({ [target!]: params.get(target!)! }),
        enabled: Boolean(target),
    });

    if (!target) {
        return (
            <div className="card">
                <EmptyState
                    icon={ClockCounterClockwise}
                    title={t('equipmentHistory.chooseTitle')}
                    description={t('equipmentHistory.chooseDesc', { facility: lowerCase(term.facility) })}
                    action={{ label: t('equipmentHistory.openPlan'), onClick: () => navigate('/maintenance') }}
                />
            </div>
        );
    }
    if (query.isError) {
        return isForbidden(query.error)
            ? <div className="card"><ErrorState message={t('errors.FACILITY_ACCESS_DENIED')} /></div>
            : <div className="card"><ErrorState message={t('equipmentHistory.loadFailed')} onRetry={() => void query.refetch()} /></div>;
    }
    if (query.isLoading || !query.data) return <div className="card p-6"><div className="h-24 skeleton rounded-lg" /></div>;

    const history = query.data.data;
    if (history.parts.length === 0) {
        return <div className="card"><EmptyState icon={ClockCounterClockwise} title={t('equipmentHistory.noParts')} /></div>;
    }

    const columns = [t('equipmentHistory.date'), t('equipmentHistory.entry'), t('equipmentHistory.details'), t('maintenancePlan.workOrder'), t('equipmentHistory.by'),
        t('equipmentHistory.counter'), t('common.status'), t('equipmentHistory.approval'), t('equipmentHistory.attachments')];
    const sections = history.parts.map((part) => ({ part, events: history.events.filter((event) => event.partId === part.id) }));
    // What the caps left out, said on screen and in every export (an inspection document must not look complete).
    const notices = [
        history.truncated.parts ? t('equipmentHistory.truncatedParts', { value: history.limits.parts }) : null,
        history.truncated.events ? t('equipmentHistory.truncatedEvents', { value: history.limits.events }) : null,
        history.truncated.attachments ? t('equipmentHistory.truncatedAttachments', { value: history.limits.events }) : null,
    ].filter((notice): notice is string => Boolean(notice));
    const notice = notices.length ? notices.join(' ') : undefined;
    // With the entry cap reached, an item without entries may only have older ones.
    const emptyText = history.truncated.events ? t('equipmentHistory.olderNotShown') : t('equipmentHistory.empty');
    const exportCells = (event: HistoryEvent): ExportCell[] => {
        const row = historyRow(event, t);
        return [row.date, row.entry, row.details, row.workOrder?.workOrderNumber, row.by, row.counter, row.status, row.approval, row.files.map((file) => fileLabel(file, t)).join('; ')];
    };
    const exportCsv = () => {
        const nameOf = new Map(history.parts.map((part) => [part.id, partLabel(part)]));
        try {
            saveCsv(exportFileName('equipment-history'), toCsv({
                title: t('equipmentHistory.title'),
                columns: [term.part, ...columns],
                rows: history.events.map((event) => [nameOf.get(event.partId), ...exportCells(event)]),
                notice,
            }));
        } catch {
            toast.error(t('maintenancePlan.exportFailed'));
        }
    };
    const print = () => {
        const printSections: PrintSection[] = sections.map(({ part, events }) => ({
            heading: partLabel(part),
            meta: [partMeta(part, t), events.length === 0 ? emptyText : null].filter(Boolean).join(' · '),
            table: { title: part.name, columns, rows: events.map(exportCells) },
        }));
        if (!openPrintDocument({ title: t('equipmentHistory.title'), subtitle: notice ?? '', sections: printSections })) toast.error(t('maintenancePlan.printBlocked'));
    };
    const openFile = (file: HistoryFile) => {
        if (file.url) {
            window.open(file.url, '_blank', 'noopener,noreferrer');
            return;
        }
        documentsAPI.openDownload(file.id).catch(() => toast.error(t('equipmentHistory.downloadFailed')));
    };

    return (
        <div className="space-y-4">
            <div className="card p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1 text-sm text-n-muted">
                    {notices.map((line) => <p key={line} role="status">{line}</p>)}
                    <p>{t('equipmentHistory.order')}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <button type="button" className="btn-secondary btn-sm !min-h-11" onClick={exportCsv}>
                        <DownloadSimple size={16} className="mr-1" /> {t('maintenancePlan.exportCsv')}
                    </button>
                    <button type="button" className="btn-secondary btn-sm !min-h-11" onClick={print}>
                        <Printer size={16} className="mr-1" /> {t('maintenancePlan.print')}
                    </button>
                </div>
            </div>

            {sections.map(({ part, events }) => (
                <section key={part.id} className="card overflow-hidden" aria-label={part.name}>
                    <div className="border-b border-n-border px-5 py-4">
                        <h2 className="font-semibold text-n-text break-words">{partLabel(part)}</h2>
                        <p className="mt-1 text-xs text-n-muted">{partMeta(part, t)}</p>
                    </div>
                    {events.length === 0 ? (
                        <p className="px-5 py-6 text-sm text-n-muted">{emptyText}</p>
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead>
                                    <tr className="border-b border-n-border">
                                        {columns.map((column) => (
                                            <th key={column} scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-n-muted">{column}</th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-n-border/50">
                                    {events.map((event) => {
                                        const row = historyRow(event, t);
                                        return (
                                            <tr key={`${event.kind}-${event.id}`} className="align-top">
                                                <td className="px-4 py-3 whitespace-nowrap text-n-text">
                                                    {event.kind === 'maintenance' ? formatDate(calendarDay(event.at)) : formatDateTime(event.at)}
                                                </td>
                                                <td className="px-4 py-3 text-n-text">{row.entry}</td>
                                                <td className="px-4 py-3 text-n-text-sub min-w-[14rem]">{row.details}</td>
                                                <td className="px-4 py-3 whitespace-nowrap">
                                                    {row.workOrder
                                                        ? <Link to={`/work-orders/${row.workOrder.id}`} className="inline-flex min-h-11 items-center text-n-accent hover:underline">{row.workOrder.workOrderNumber}</Link>
                                                        : '—'}
                                                </td>
                                                <td className="px-4 py-3 text-n-text-sub">{row.by ?? '—'}</td>
                                                <td className="px-4 py-3 text-n-text-sub">{row.counter === null ? '—' : formatNumber(row.counter)}</td>
                                                <td className="px-4 py-3">
                                                    {event.kind === 'maintenance' ? <StatusBadge status={event.status} /> : row.status || '—'}
                                                </td>
                                                <td className="px-4 py-3 text-n-text-sub">{row.approval || '—'}</td>
                                                <td className="px-4 py-3">
                                                    <div className="flex flex-col items-start">
                                                        {row.files.map((file) => (blocked(file) ? (
                                                            // Like the documents list: shown with its scan state, not downloadable.
                                                            <span key={file.id} className="inline-flex min-h-11 items-center gap-1.5 text-n-muted" title={t('manuals.downloadBlocked')}>
                                                                <Paperclip size={14} /> {file.name}
                                                                <span className={`badge text-xs ${file.scan === 'INFECTED' ? 'badge-danger' : 'badge-warning'}`}>{t(`manuals.malwareStatus.${file.scan}`)}</span>
                                                            </span>
                                                        ) : (
                                                            <button key={file.id} type="button" onClick={() => openFile(file)} className="inline-flex min-h-11 items-center gap-1.5 text-left text-n-accent hover:underline">
                                                                {file.url ? <Image size={14} /> : <Paperclip size={14} />} {file.name}
                                                            </button>
                                                        )))}
                                                    </div>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    )}
                </section>
            ))}
        </div>
    );
}
