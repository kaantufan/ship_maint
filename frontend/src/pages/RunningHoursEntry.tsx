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
import { formatDate } from '../lib/format';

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
        setSaving(true);
        try {
            const response = await runningHoursAPI.bulkUpdate(facilityId, readings);
            const saved = response.data.results;
            setResults(saved);
            setValues((current) => {
                const next = { ...current };
                for (const result of saved) if (result.ok) delete next[result.partId];
                return next;
            });
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: queryKeys.facilities.runningHours(facilityId) }),
                queryClient.invalidateQueries({ queryKey: queryKeys.facilities.detail(facilityId) }),
            ]);
        } catch {
            setRowErrors({ _form: t('runningHours.updateFailed') });
        } finally {
            setSaving(false);
        }
    };

    const savedCount = results?.filter((result) => result.ok).length ?? 0;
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
                                            aria-describedby={error || result?.ok ? `${inputId}-status` : undefined}
                                        />
                                        {error ? (
                                            <p id={`${inputId}-status`} className="mt-1 text-xs text-n-crit">{error}</p>
                                        ) : result?.ok ? (
                                            <p id={`${inputId}-status`} className="mt-1 text-xs text-n-ok">{t('runningHours.bulkRowSaved')}</p>
                                        ) : null}
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    {rowErrors._form && <p role="alert" className="text-sm text-n-crit">{rowErrors._form}</p>}
                    <div className="flex justify-end">
                        <button type="button" onClick={handleSave} disabled={saving} className="btn-primary min-h-11">
                            {saving ? t('runningHours.bulkSaving') : t('runningHours.bulkSave')}
                        </button>
                    </div>
                </>
            )}
        </div>
    );
}
