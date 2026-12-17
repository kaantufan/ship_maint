import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { CircleNotch, DownloadSimple, UploadSimple } from '@phosphor-icons/react';
import {
    equipmentImportAPI,
    type EquipmentDuplicateMode,
    type EquipmentImportPreview,
    type EquipmentImportRow,
    type EquipmentPlanSummary,
    type EquipmentWriteResult,
} from '../../services/api/equipmentImport';
import { apiErrorCode, apiErrorMessage, localizeApiErrorMessage } from '../../lib/apiError';
import PlanLimitLink from '../PlanLimitLink';

// File-format headers, not UI text: the server accepts exactly these Turkish and English names (equipmentCsv.ts).
const TEMPLATE_HEADERS = {
    en: ['System', 'Part name', 'Part number', 'Description', 'Maintenance interval (days)', 'Last maintenance date', 'Running hours tracked', 'Current counter', 'Interval (hours)', 'Counter at last maintenance', 'Warning window (hours)'],
    tr: ['Sistem', 'Parça adı', 'Parça numarası', 'Açıklama', 'Bakım aralığı (gün)', 'Son bakım tarihi', 'Çalışma saati takibi', 'Güncel sayaç', 'Bakım aralığı (saat)', 'Son bakımdaki sayaç', 'Uyarı penceresi (saat)'],
};

/**
 * Template in the user's language: Turkish headers for Turkish, English headers otherwise (the only
 * two the server reads); `;` and decimal comma where the locale writes 1,5 (as that locale's Excel does).
 */
export function buildEquipmentTemplate(language: string, t: TFunction): string {
    const lang = language.toLowerCase();
    const commaDecimal = new Intl.NumberFormat(language).format(1.5).includes(',');
    const separator = commaDecimal ? ';' : ',';
    const [yes, no] = lang.startsWith('tr') ? ['evet', 'hayır'] : ['yes', 'no'];
    const rows = [
        lang.startsWith('tr') ? TEMPLATE_HEADERS.tr : TEMPLATE_HEADERS.en,
        [
            t('equipmentImport.template.system1'), t('equipmentImport.template.part1'), 'FI-4471', t('equipmentImport.template.description1'),
            '180', lang.startsWith('en') ? '2026-06-15' : '15.06.2026', yes, commaDecimal ? '12500,5' : '12500.5', '1000', '12000', '50',
        ],
        [t('equipmentImport.template.system2'), t('equipmentImport.template.part2'), 'OF-220', '', '90', '', no, '', '', '', ''],
    ];
    const cell = (value: string) => (value.includes(separator) || /["\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
    // The BOM makes Excel open the file as UTF-8.
    return `${BOM}${rows.map((row) => row.map(cell).join(separator)).join('\r\n')}\r\n`;
}

const BOM = String.fromCharCode(0xfeff);

const STATUS_ORDER ={ error: 0, duplicate: 1, ok: 2 } as const;

const STATUS_CLASS = {
    error: 'bg-n-crit/10 text-n-crit',
    duplicate: 'bg-n-warn/10 text-n-warn',
    ok: 'bg-n-ok/10 text-n-ok',
} as const;

export function useEquipmentErrorText() {
    const { t, i18n } = useTranslation();
    return (error: unknown): string => {
        const code = apiErrorCode(error);
        const key = `equipmentImport.errors.${code}`;
        if (code && i18n.exists(key)) {
            const details = (error as { response?: { data?: { details?: Record<string, unknown> } } }).response?.data?.details ?? {};
            const columns = Array.isArray(details.columns)
                ? details.columns.map((column) => t(`equipmentImport.columns.${String(column)}`)).join(', ')
                : undefined;
            const column = typeof details.column === 'string' ? t(`equipmentImport.columns.${details.column}`) : undefined;
            return t(key, { ...details, columns, column });
        }
        return localizeApiErrorMessage(code, apiErrorMessage(error, t('equipmentImport.errors.generic')));
    };
}

export function PlanSummary({ summary, duplicates }: { summary: EquipmentPlanSummary; duplicates: EquipmentDuplicateMode }) {
    const { t } = useTranslation();
    const target = duplicates === 'skip' ? summary.ifSkip : summary.ifImport;
    return (
        <div className="space-y-2">
            <dl className="grid grid-cols-3 gap-2 text-center">
                {([['summaryReady', summary.ok, 'text-n-ok'], ['summaryDuplicates', summary.duplicates, 'text-n-warn'], ['summaryErrors', summary.errors, 'text-n-crit']] as const).map(([label, value, tone]) => (
                    <div key={label} className="rounded-[var(--n-radius-card)] bg-n-panel-alt p-2">
                        <dt className="text-xs text-n-muted">{t(`equipmentImport.${label}`)}</dt>
                        <dd className={`text-lg font-semibold ${tone}`}>{value}</dd>
                    </div>
                ))}
            </dl>
            <p className="text-sm font-medium text-n-text">
                {t('equipmentImport.willCreate', { parts: target.parts, systems: target.systems, newSystems: summary.newSystems })}
            </p>
        </div>
    );
}

export function DuplicateChoice({ value, onChange }: { value: EquipmentDuplicateMode; onChange: (value: EquipmentDuplicateMode) => void }) {
    const { t } = useTranslation();
    return (
        <fieldset className="space-y-1">
            <legend className="text-sm font-medium text-n-text">{t('equipmentImport.duplicatesLabel')}</legend>
            <p className="text-xs text-n-muted">{t('equipmentImport.duplicateRule')}</p>
            {(['skip', 'import'] as const).map((mode) => (
                <label key={mode} className="flex min-h-11 items-center gap-2 text-sm text-n-text">
                    <input type="radio" name="equipment-duplicates" value={mode} checked={value === mode} onChange={() => onChange(mode)} />
                    {t(mode === 'skip' ? 'equipmentImport.duplicatesSkip' : 'equipmentImport.duplicatesImport')}
                </label>
            ))}
        </fieldset>
    );
}

export function WriteResult({ result }: { result: EquipmentWriteResult }) {
    const { t } = useTranslation();
    return (
        <div role="status" className="space-y-1 rounded-[var(--n-radius-card)] border border-n-ok/30 bg-n-ok/5 p-3 text-sm text-n-text">
            <p className="font-medium">{t('equipmentImport.resultTitle')}</p>
            <p>{t('equipmentImport.result', { parts: result.partsCreated, systems: result.systemsCreated, skipped: result.duplicatesSkipped, errors: result.errorRows })}</p>
            {!!result.trackingOff && <p className="text-n-warn">{t('equipmentImport.copyTrackingOffResult', { machines: result.trackingOff })}</p>}
            {result.replayed && <p className="text-n-muted">{t('equipmentImport.replayed')}</p>}
        </div>
    );
}

function rowMessages(row: EquipmentImportRow, t: TFunction): string {
    if (row.status === 'duplicate' && row.duplicateOf) {
        return row.duplicateOf.kind === 'file'
            ? t('equipmentImport.duplicateOfRow', { row: row.duplicateOf.rowNumber })
            : t('equipmentImport.duplicateExisting');
    }
    return row.issues
        .map((issue) => `${t(`equipmentImport.columns.${issue.column}`)}: ${t(`equipmentImport.issues.${issue.code}`, { max: issue.max, defaultValue: issue.message })}`)
        .join(' · ');
}

interface EquipmentImportPanelProps {
    facilityId: string;
    /** Called after a successful import so the page can refresh its systems and parts. */
    onImported: () => void;
}

/** CSV import into one facility: upload → preview (nothing written) → confirm → result. */
export default function EquipmentImportPanel({ facilityId, onImported }: EquipmentImportPanelProps) {
    const { t, i18n } = useTranslation();
    const errorText = useEquipmentErrorText();
    const inputId = useId();
    const [file, setFile] = useState<File | null>(null);
    const [phase, setPhase] = useState<'idle' | 'checking' | 'preview' | 'importing' | 'done'>('idle');
    const [preview, setPreview] = useState<EquipmentImportPreview | null>(null);
    const [duplicates, setDuplicates] = useState<EquipmentDuplicateMode>('skip');
    // One id per confirmed preview: retrying after a lost response cannot import twice.
    const [operationId, setOperationId] = useState('');
    // The failure itself, so a package-limit refusal can offer the way to the packages.
    const [error, setError] = useState<unknown>(null);
    const [result, setResult] = useState<EquipmentWriteResult | null>(null);
    const locale = i18n.language || 'en';

    const downloadTemplate = () => {
        const url = URL.createObjectURL(new Blob([buildEquipmentTemplate(locale, t)], { type: 'text/csv;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'equipment-import-template.csv';
        link.click();
        URL.revokeObjectURL(url);
    };

    const check = async (chosen: File) => {
        setFile(chosen);
        setPreview(null);
        setResult(null);
        setError(null);
        setPhase('checking');
        try {
            const data = await equipmentImportAPI.preview(facilityId, chosen, locale);
            setPreview(data);
            setDuplicates('skip');
            setOperationId(crypto.randomUUID());
            setPhase('preview');
        } catch (failure) {
            setError(failure);
            setPhase('idle');
        }
    };

    const runImport = async () => {
        if (!file || !preview) return;
        setError(null);
        setPhase('importing');
        try {
            setResult(await equipmentImportAPI.import(facilityId, file, { locale, fileSha256: preview.fileSha256, duplicates, operationId }));
            setPhase('done');
            onImported();
        } catch (failure) {
            setError(failure);
            // The preview no longer matches what the server has (or already did): check again, with a new operation id.
            if (['FILE_CHANGED', 'OPERATION_REUSED'].includes(apiErrorCode(failure) ?? '')) {
                setPreview(null);
                setPhase('idle');
            } else {
                setPhase('preview');
            }
        }
    };

    const rows = preview
        ? [...preview.rows].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.rowNumber - b.rowNumber)
        : [];
    const selected = rows.filter((row) => row.status === 'ok' || (row.status === 'duplicate' && duplicates === 'import'));
    const dueNow = selected.filter((row) => row.dueNow).length;
    const busy = phase === 'checking' || phase === 'importing';

    return (
        <div className="space-y-4">
            <p className="text-sm text-n-text-sub">{t('equipmentImport.importIntro')}</p>
            <p className="text-xs text-n-muted">{t('equipmentImport.rulesHint')}</p>
            <div className="flex flex-wrap gap-2">
                <button type="button" onClick={downloadTemplate} className="btn-secondary btn-sm !min-h-11">
                    <DownloadSimple className="mr-1 h-4 w-4" />
                    {t('equipmentImport.downloadTemplate')}
                </button>
                {phase !== 'done' && (
                    <label htmlFor={inputId} className={`btn-primary btn-sm !min-h-11 cursor-pointer ${busy ? 'pointer-events-none opacity-60' : ''}`}>
                        {phase === 'checking' ? <CircleNotch className="mr-1 h-4 w-4 animate-spin" /> : <UploadSimple className="mr-1 h-4 w-4" />}
                        {phase === 'checking' ? t('equipmentImport.checking') : t(preview ? 'equipmentImport.chooseAnother' : 'equipmentImport.chooseFile')}
                    </label>
                )}
                <input
                    id={inputId}
                    type="file"
                    accept=".csv,text/csv"
                    className="sr-only"
                    disabled={busy}
                    onChange={(event) => {
                        const chosen = event.target.files?.[0];
                        event.target.value = '';
                        if (chosen) void check(chosen);
                    }}
                />
            </div>

            {error !== null && (
                <div role="alert" className="rounded-[var(--n-radius-card)] border border-n-crit/30 bg-n-crit/5 p-3 text-sm text-n-crit">
                    <p>{errorText(error)}</p>
                    <PlanLimitLink error={error} />
                </div>
            )}

            {result && <WriteResult result={result} />}

            {preview && phase !== 'done' && (
                <div className="space-y-4">
                    <p className="text-xs text-n-muted">
                        {t('equipmentImport.fileInfo', { rows: preview.summary.rows, encoding: preview.encoding === 'utf-8' ? 'UTF-8' : 'Windows-1254' })}
                        {preview.ignoredColumns.length > 0 && <> · {t('equipmentImport.ignoredColumns', { columns: preview.ignoredColumns.join(', ') })}</>}
                    </p>
                    <PlanSummary summary={preview.summary} duplicates={duplicates} />
                    {dueNow > 0 && <p className="text-sm text-n-warn">{t('equipmentImport.dueNow', { due: dueNow })}</p>}
                    {preview.summary.errors > 0 && <p className="text-sm text-n-muted">{t('equipmentImport.errorRowsNote')}</p>}
                    {preview.summary.duplicates > 0 && <DuplicateChoice value={duplicates} onChange={setDuplicates} />}

                    <div className="max-h-80 overflow-auto rounded-[var(--n-radius-card)] border border-n-border">
                        <table className="w-full text-left text-sm">
                            <thead className="sticky top-0 bg-n-panel-alt text-xs text-n-muted">
                                <tr>
                                    <th scope="col" className="px-2 py-2">{t('equipmentImport.tableRow')}</th>
                                    <th scope="col" className="px-2 py-2">{t('equipmentImport.tableStatus')}</th>
                                    <th scope="col" className="px-2 py-2">{t('equipmentImport.columns.systemName')}</th>
                                    <th scope="col" className="px-2 py-2">{t('equipmentImport.columns.name')}</th>
                                    <th scope="col" className="px-2 py-2">{t('equipmentImport.columns.partNumber')}</th>
                                    <th scope="col" className="px-2 py-2">{t('equipmentImport.tableDetails')}</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-n-border/50">
                                {rows.map((row) => (
                                    <tr key={row.rowNumber}>
                                        <td className="px-2 py-2 tabular-nums text-n-muted">{row.rowNumber}</td>
                                        <td className="px-2 py-2">
                                            <span className={`rounded px-2 py-0.5 text-xs font-medium ${STATUS_CLASS[row.status]}`}>{t(`equipmentImport.status.${row.status}`)}</span>
                                        </td>
                                        <td className="px-2 py-2 break-words">
                                            {row.systemName}
                                            {row.newSystem && row.status !== 'error' && <span className="ml-1 text-xs text-n-muted">({t('equipmentImport.newSystem')})</span>}
                                        </td>
                                        <td className="px-2 py-2 break-words">{row.name}</td>
                                        <td className="px-2 py-2 break-words">{row.partNumber}</td>
                                        <td className="px-2 py-2 text-xs text-n-text-sub">{rowMessages(row, t)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    {selected.length === 0 ? (
                        <p className="text-sm text-n-muted">{t('equipmentImport.nothingToImport')}</p>
                    ) : (
                        <button type="button" onClick={() => void runImport()} disabled={busy} className="btn-primary !min-h-11">
                            {phase === 'importing' && <CircleNotch className="mr-1 h-4 w-4 animate-spin" />}
                            {phase === 'importing' ? t('equipmentImport.importing') : t('equipmentImport.confirmImport', { parts: selected.length })}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}
