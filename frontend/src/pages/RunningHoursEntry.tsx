import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Gauge } from '@phosphor-icons/react';
import { facilitiesAPI, runningHoursAPI } from '../services/api';
import type { RunningHoursBulkResult, RunningHoursOverviewRow } from '../services/api/parts';
import { queryKeys } from '../services/queryKeys';
import { useTerminology } from '../hooks/useTerminology';
import ErrorState from '../components/ui/ErrorState';
import ConfirmDialog from '../components/ConfirmDialog';
import { formatDate } from '../lib/format';
import { isImplausibleRise } from '../lib/runningHoursPlausibility';

/** Rows per request, so each request stays well inside the client timeout. */
const BULK_CHUNK_SIZE = 25;

/** "N hours left" / "N hours overdue" for a part's distance to its next maintenance. */
export function HoursDue({ hours }: { hours: number | null }) {
    const { t } = useTranslation();
    if (hours === null) return <span className="text-n-muted">—</span>;
    const rounded = Math.round(Math.abs(hours));
    return hours <= 0
        ? <span className="font-semibold text-n-crit">{t('runningHours.hoursOverdue', { hours: rounded })}</span>
        : <span className="text-n-text-sub">{t('runningHours.hoursLeft', { hours: rounded })}</span>;
}

const BULK_ERROR_KEYS: Record<string, string> = {
    RUNNING_HOURS_READING_INVALID: 'runningHours.bulkRowTooLow',
    RUNNING_HOURS_CONFLICT: 'runningHours.bulkRowChanged',
    PART_NOT_FOUND: 'runningHours.bulkRowGone',
    RUNNING_HOURS_DISABLED: 'runningHours.bulkRowGone',
};

/**
 * Enter running hours for every tracked machine of one facility at once. Each filled row is
 * saved through the same rules as a single reading; each row shows its own result, and what
 * became due (with the planned work order it opened) is listed after saving.
 */
export default function RunningHoursEntry() {
    const { id } = useParams<{ id: string }>();
    const facilityId = id?.trim() ?? '';
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const { t } = useTranslation();
    const terms = useTerminology();
    const [values, setValues] = useState<Record<string, string>>({});
    const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
    const [results, setResults] = useState<RunningHoursBulkResult[] | null>(null);
    const [saving, setSaving] = useState(false);
    const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
    const [unconfirmed, setUnconfirmed] = useState<Array<{ partId: string; reading: number }> | null>(null);
    // Rows of a chunk that failed (the server may still have saved them) and rows never sent.
    const [incomplete, setIncomplete] = useState<Record<string, 'unconfirmed' | 'notSent'>>({});

    const { data: facility } = useQuery({
        queryKey: queryKeys.facilities.detail(facilityId),
        queryFn: () => facilitiesAPI.getById(facilityId),
        enabled: !!facilityId,
    });
    const overview = useQuery({
        queryKey: queryKeys.facilities.runningHours(facilityId),
        queryFn: () => runningHoursAPI.getOverview(facilityId),
        enabled: !!facilityId,
    });
    const rows: RunningHoursOverviewRow[] = overview.data?.data ?? [];
    const resultFor = (partId: string) => results?.find((result) => result.partId === partId);

    const handleSave = async () => {
        const errors: Record<string, string> = {};
        const readings: Array<{ partId: string; reading: number }> = [];
        for (const row of rows) {
            const raw = values[row.id]?.trim();
            if (!raw) continue;
            const reading = Number(raw);
            if (!Number.isFinite(reading) || reading < 0) errors[row.id] = t('runningHours.invalidValue');
            else if (reading < row.currentRunningHours) errors[row.id] = t('runningHours.valueTooLow', { current: row.currentRunningHours });
            else readings.push({ partId: row.id, reading });
        }
        setRowErrors(errors);
        if (readings.length === 0) {
            if (Object.keys(errors).length === 0) setRowErrors({ _form: t('runningHours.bulkNothingToSave') });
            return;
        }
        const rowOf = (partId: string) => rows.find((row) => row.id === partId)!;
        if (readings.some(({ partId, reading }) => isImplausibleRise(rowOf(partId).currentRunningHours, reading, rowOf(partId).lastReadingAt))) {
            setUnconfirmed(readings);
            return;
        }
        await send(readings);
    };

    // Chunk by chunk; each saved row leaves the inputs at once, so a retry never sends it again.
    const send = async (requested: Array<{ partId: string; reading: number }>) => {
        setSaving(true);
        setResults([]);
        let readings = requested;
        let start = 0;
        try {
            if (Object.keys(incomplete).length > 0) {
                // After a failed chunk: a row whose stored counter already equals the typed value was
                // saved by that request, so it is reported as saved rather than sent again.
                const fresh = (await overview.refetch()).data?.data ?? [];
                // Only rows of the failed chunk: a newly typed value equal to the stored counter is still sent.
                const alreadySaved = readings.filter(({ partId, reading }) => incomplete[partId] === 'unconfirmed'
                    && fresh.find((row) => row.id === partId)?.currentRunningHours === reading);
                setResults(alreadySaved.map(({ partId, reading }) => {
                    const row = fresh.find((candidate) => candidate.id === partId)!;
                    return {
                        partId, ok: true, reading, hoursRemaining: row.hoursRemaining, workOrder: null,
                        due: row.hoursRemaining !== null && row.hoursRemaining <= row.warningHoursBefore,
                    };
                }));
                setValues((current) => {
                    const next = { ...current };
                    for (const { partId } of alreadySaved) delete next[partId];
                    return next;
                });
                readings = readings.filter((reading) => !alreadySaved.includes(reading));
            }
            setIncomplete({});
            setProgress({ done: 0, total: readings.length });
            for (; start < readings.length; start += BULK_CHUNK_SIZE) {
                const response = await runningHoursAPI.bulkUpdate(facilityId, readings.slice(start, start + BULK_CHUNK_SIZE));
                const saved = response.data.results;
                setResults((current) => [...(current ?? []), ...saved]);
                setValues((current) => {
                    const next = { ...current };
                    for (const result of saved) if (result.ok) delete next[result.partId];
                    return next;
                });
                setProgress({ done: Math.min(start + BULK_CHUNK_SIZE, readings.length), total: readings.length });
            }
        } catch {
            setRowErrors({ _form: t('runningHours.updateFailed') });
            setIncomplete(Object.fromEntries(readings.slice(start).map(({ partId }, index) => (
                [partId, index < BULK_CHUNK_SIZE ? 'unconfirmed' : 'notSent'] as const
            ))));
        } finally {
            setSaving(false);
            setProgress(null);
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: queryKeys.facilities.runningHours(facilityId) }),
                queryClient.invalidateQueries({ queryKey: queryKeys.facilities.detail(facilityId) }),
            ]);
        }
    };

    const savedCount = results?.filter((result) => result.ok).length ?? 0;
    const unconfirmedCount = Object.values(incomplete).filter((state) => state === 'unconfirmed').length;
    const notSentCount = Object.values(incomplete).filter((state) => state === 'notSent').length;
    const failedCount = (results?.length ?? 0) - savedCount;
    const becameDue = (results ?? []).filter((result): result is Extract<RunningHoursBulkResult, { ok: true }> => result.ok && result.due);
    const nameOf = (partId: string) => rows.find((row) => row.id === partId)?.name ?? partId;

    return (
        <div className="space-y-6">
            <div className="flex items-start gap-3">
                <button
                    type="button"
                    onClick={() => navigate(`/facilities/${facilityId}`)}
                    className="inline-flex min-h-11 min-w-11 flex-shrink-0 items-center justify-center rounded-[var(--n-radius-btn)] text-n-muted transition-colors duration-150 hover:bg-n-panel-alt hover:text-n-text"
                    aria-label={t('common.back')}
                >
                    <ArrowLeft size={20} />
                </button>
                <div className="min-w-0 pt-0.5">
                    <h1 className="page-title break-words">{t('runningHours.bulkTitle')}</h1>
                    <p className="page-subtitle break-words">{facility?.data?.name ?? terms.facility}</p>
                </div>
            </div>

            {overview.isLoading ? (
                <div className="h-64 skeleton rounded-lg" />
            ) : overview.isError ? (
                <ErrorState message={t('runningHours.bulkLoadFailed')} onRetry={() => overview.refetch()} />
            ) : rows.length === 0 ? (
                <div className="card flex flex-col items-center py-12 text-center">
                    <Gauge size={24} className="mb-3 text-n-muted" />
                    <p className="text-sm font-medium text-n-text">{t('runningHours.bulkEmpty')}</p>
                </div>
            ) : (
                <>
                    {results && (
                        <section className="card space-y-2 p-4" aria-live="polite" aria-labelledby="running-hours-result-heading">
                            <h2 id="running-hours-result-heading" className="font-semibold text-n-text">
                                {t('runningHours.bulkSummary', { saved: savedCount, failed: failedCount })}
                            </h2>
                            {unconfirmedCount + notSentCount > 0 && (
                                <p className="text-sm text-n-warn">
                                    {t('runningHours.bulkSummaryIncomplete', { unconfirmed: unconfirmedCount, notSent: notSentCount })}
                                </p>
                            )}
                            {becameDue.length > 0 && (
                                <div>
                                    <p className="text-sm text-n-text-sub">{t('runningHours.bulkBecameDue')}</p>
                                    <ul className="mt-1 space-y-1 text-sm">
                                        {becameDue.map((result) => (
                                            <li key={result.partId} className="flex flex-wrap items-center gap-2">
                                                <span className="font-medium text-n-text">{nameOf(result.partId)}</span>
                                                <HoursDue hours={result.hoursRemaining} />
                                                {result.workOrder && (
                                                    <Link to={`/work-orders/${result.workOrder.id}`} className="text-n-accent underline">
                                                        {t('runningHours.bulkWorkOrderOpened', { number: result.workOrder.workOrderNumber })}
                                                    </Link>
                                                )}
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </section>
                    )}

                    <div className="card divide-y divide-n-border/50">
                        <div className="hidden grid-cols-[2fr_1fr_1fr_1fr_1.2fr] gap-3 px-4 py-3 text-left text-xs uppercase text-n-muted md:grid">
                            <span>{terms.part}</span>
                            <span>{t('runningHours.currentCounter')}</span>
                            <span>{t('runningHours.bulkLastReading')}</span>
                            <span>{t('runningHours.bulkRemaining')}</span>
                            <span>{t('runningHours.newValueLabel')}</span>
                        </div>
                        {rows.map((row) => {
                            const result = resultFor(row.id);
                            const error = rowErrors[row.id]
                                ?? (result && !result.ok ? t(BULK_ERROR_KEYS[result.code] ?? 'runningHours.updateFailed') : undefined);
                            const inputId = `running-hours-${row.id}`;
                            return (
                                <div key={row.id} className="grid grid-cols-2 gap-3 px-4 py-3 md:grid-cols-[2fr_1fr_1fr_1fr_1.2fr] md:items-center">
                                    <div className="col-span-2 min-w-0 md:col-span-1">
                                        <p className="font-medium text-n-text break-words">{row.name}</p>
                                        <p className="text-xs text-n-muted break-words">{row.systemName}{row.partNumber ? ` • ${row.partNumber}` : ''}</p>
                                    </div>
                                    <p className="text-sm tabular-nums text-n-text">
                                        <span className="text-xs text-n-muted md:hidden">{t('runningHours.currentCounter')}: </span>
                                        {Math.round(row.currentRunningHours)}
                                    </p>
                                    <p className="text-sm text-n-text-sub">
                                        <span className="text-xs text-n-muted md:hidden">{t('runningHours.bulkLastReading')}: </span>
                                        {formatDate(row.lastReadingAt)}
                                    </p>
                                    <p className="text-sm"><HoursDue hours={row.hoursRemaining} /></p>
                                    <div className="col-span-2 md:col-span-1">
                                        <label htmlFor={inputId} className="sr-only">{`${t('runningHours.newValueLabel')}: ${row.name}`}</label>
                                        <input
                                            id={inputId}
                                            type="number"
                                            inputMode="decimal"
                                            step="0.1"
                                            min={row.currentRunningHours}
                                            value={values[row.id] ?? ''}
                                            placeholder={`>= ${Math.round(row.currentRunningHours)}`}
                                            onChange={(event) => setValues((current) => ({ ...current, [row.id]: event.target.value }))}
                                            className="input min-h-11 w-full"
                                            aria-invalid={error ? true : undefined}
                                            aria-describedby={error || result?.ok || incomplete[row.id] ? `${inputId}-status` : undefined}
                                        />
                                        {error ? (
                                            <p id={`${inputId}-status`} className="mt-1 text-xs text-n-crit">{error}</p>
                                        ) : result?.ok ? (
                                            <p id={`${inputId}-status`} className="mt-1 text-xs text-n-ok">{t('runningHours.bulkRowSaved')}</p>
                                        ) : incomplete[row.id] ? (
                                            <p id={`${inputId}-status`} className="mt-1 text-xs text-n-warn">
                                                {t(incomplete[row.id] === 'unconfirmed' ? 'runningHours.bulkRowUnconfirmed' : 'runningHours.bulkRowNotSent')}
                                            </p>
                                        ) : null}
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    {rowErrors._form && <p role="alert" className="text-sm text-n-crit">{rowErrors._form}</p>}
                    <div className="flex justify-end">
                        <button type="button" onClick={handleSave} disabled={saving} className="btn-primary min-h-11">
                            {progress
                                ? t('runningHours.bulkProgress', { done: progress.done, total: progress.total })
                                : saving ? t('runningHours.bulkSaving') : t('runningHours.bulkSave')}
                        </button>
                    </div>
                </>
            )}

            <ConfirmDialog
                isOpen={unconfirmed !== null}
                onClose={() => setUnconfirmed(null)}
                onConfirm={() => { const readings = unconfirmed ?? []; setUnconfirmed(null); void send(readings); }}
                title={t('runningHours.implausibleTitle')}
                message={t('runningHours.implausibleMessage', {
                    parts: (unconfirmed ?? [])
                        .filter(({ partId, reading }) => {
                            const row = rows.find((candidate) => candidate.id === partId);
                            return !!row && isImplausibleRise(row.currentRunningHours, reading, row.lastReadingAt);
                        })
                        .map(({ partId }) => nameOf(partId))
                        .join(', '),
                })}
                confirmText={t('runningHours.implausibleConfirm')}
                variant="warning"
            />
        </div>
    );
}
