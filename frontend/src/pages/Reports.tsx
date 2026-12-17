import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { formatISO } from 'date-fns';
import api from '../services/client';
import { isAdmin, useAuthStore } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import {
    FileText,
    DownloadSimple as Download,
    Trash as Trash2,
    CircleNotch as Loader2,
    ChartBar as BarChart3,
    FileJs as FileJson,
    FileXls as FileSpreadsheet,
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import ConfirmDialog from '../components/ConfirmDialog';
import { formatDate, formatNumber } from '../lib/format';

type TabKey = 'generate' | 'saved';

const REPORT_TYPES = [
    'woSummary',
    'maintenanceCost',
    'inventoryStatus',
    'slaPerformance',
    'equipmentHealth',
] as const;

type ReportType = typeof REPORT_TYPES[number];

// Stock quantities (SQL numeric, Decimal(18,3) in the database) keep up to 3 decimals; other numbers (money, hours, %) 2.
const QUANTITY_COLUMNS = new Set(['consumed', 'remaining', 'totalValue']);

// A column key can mean different things per report: with no technician rows the work-order summary falls back to
// status counts as { category, value } (backend routes/reports.ts), while in the inventory report category is the unit.
const COLUMN_LABEL_KEY_BY_REPORT: Record<string, Record<string, string>> = {
    WO_SUMMARY: { category: 'status', value: 'woCount' },
};

/** i18n key suffix (under report.column) for a table column of the given API report type. */
export function reportColumnLabelKey(apiReportType: string | null, column: string): string {
    return COLUMN_LABEL_KEY_BY_REPORT[apiReportType ?? '']?.[column] ?? column;
}

/** Table cell text: localized numbers (no float noise) and dates; other values unchanged. */
export function formatReportCell(column: string, value: unknown): string {
    const maximumFractionDigits = QUANTITY_COLUMNS.has(column) ? 3 : 2;
    if (typeof value === 'number' && Number.isFinite(value)) return formatNumber(value, { maximumFractionDigits });
    if (typeof value === 'string' && QUANTITY_COLUMNS.has(column) && value.trim() !== '' && Number.isFinite(Number(value))) {
        return formatNumber(Number(value), { maximumFractionDigits });
    }
    if (typeof value === 'string' && column === 'lastFailure') return formatDate(value);
    return formatReportValue(value);
}

export const MAX_CLIENT_EXPORT_BYTES = 5 * 1024 * 1024;

export class ClientReportExportLimitError extends Error {
    constructor() {
        super('Report export exceeds the supported size boundary');
        this.name = 'ClientReportExportLimitError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

const REPORT_TYPE_API_MAP: Record<ReportType, string> = {
    // v7.3 B5: backend expects WO_SUMMARY — 'WORK_ORDER_SUMMARY' was rejected
    // with 400 "Invalid reportType", so this report could never be generated.
    woSummary: 'WO_SUMMARY',
    maintenanceCost: 'MAINTENANCE_COST',
    inventoryStatus: 'INVENTORY_STATUS',
    slaPerformance: 'SLA_PERFORMANCE',
    equipmentHealth: 'EQUIPMENT_HEALTH',
};

interface GenerateForm {
    reportType: ReportType;
    dateFrom: string;
    dateTo: string;
    facilityId: string;
}

interface SavedReport {
    id: string;
    reportType: string;
    title: string;
    createdAt?: string | null;
    generatedAt?: string | null;
    format?: string | null;
    fileSize?: number | null;
}

export interface GeneratedResult {
    title: string;
    summary: Record<string, unknown>;
    reportData: unknown;
    metrics: { label: string; value: string | number }[];
    rows: Record<string, unknown>[];
    columns: string[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeReportValue(value: unknown): unknown {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string') return value.trim() ? value : null;
    if (typeof value === 'boolean' || value === null) return value;
    if (Array.isArray(value)) return value.map(sanitizeReportValue);
    if (isPlainRecord(value)) {
        return Object.fromEntries(
            Object.entries(value).map(([key, child]) => [key, sanitizeReportValue(child)])
        );
    }
    return null;
}

function sanitizeReportRecord(value: Record<string, unknown>): Record<string, unknown> {
    return sanitizeReportValue(value) as Record<string, unknown>;
}

function formatReportValue(value: unknown): string {
    const sanitized = sanitizeReportValue(value);
    if (sanitized === null) return '—';
    if (typeof sanitized === 'string') return sanitized;
    if (typeof sanitized === 'number' || typeof sanitized === 'boolean') return String(sanitized);
    try {
        return JSON.stringify(sanitized) || '—';
    } catch {
        return '—';
    }
}

function deriveRows(reportData: unknown): Record<string, unknown>[] {
    if (Array.isArray(reportData)) {
        return reportData.filter(isPlainRecord).map(sanitizeReportRecord);
    }
    if (!isPlainRecord(reportData)) return [];

    const arrayCandidates = Object.values(reportData).filter(Array.isArray);
    const selectedArray = arrayCandidates.find((candidate) => candidate.length > 0)
        ?? arrayCandidates[0];
    if (selectedArray) {
        const rows = selectedArray.filter(isPlainRecord).map(sanitizeReportRecord);
        if (rows.length > 0) return rows;
    }

    const groupedData = Object.values(reportData).find((value) => (
        isPlainRecord(value) && Object.keys(value).length > 0
    ));
    if (!isPlainRecord(groupedData)) return [];
    return Object.entries(groupedData).map(([category, value]) => ({
        category,
        value: sanitizeReportValue(value),
    }));
}

export function normalizeGeneratedReport(
    rawValue: unknown,
    fallbackTitle = 'Report'
): GeneratedResult {
    const raw = isPlainRecord(rawValue) ? rawValue : {};
    const title = typeof raw.title === 'string' && raw.title.trim()
        ? raw.title
        : fallbackTitle;
    const summary = isPlainRecord(raw.summary) ? sanitizeReportRecord(raw.summary) : {};
    const canonicalData = raw.reportData ?? raw.data ?? {};
    const reportData = sanitizeReportValue(canonicalData);

    const compatibilityMetrics: GeneratedResult['metrics'] = Array.isArray(raw.metrics)
        ? raw.metrics.reduce<GeneratedResult['metrics']>((result, metric) => {
            if (!isPlainRecord(metric) || typeof metric.label !== 'string' || !metric.label.trim()) {
                return result;
            }
            const value = typeof metric.value === 'number' && Number.isFinite(metric.value)
                ? metric.value
                : formatReportValue(metric.value);
            result.push({ label: metric.label, value });
            return result;
        }, [])
        : [];
    const summaryMetrics = Object.entries(summary).reduce<GeneratedResult['metrics']>(
        (result, [label, value]) => {
            if (typeof value === 'number' && Number.isFinite(value)) {
                result.push({ label, value });
            } else if (typeof value === 'string' && value.trim()) {
                result.push({ label, value });
            } else if (typeof value === 'boolean') {
                result.push({ label, value: String(value) });
            }
            return result;
        },
        []
    );
    const metrics = compatibilityMetrics.length > 0 ? compatibilityMetrics : summaryMetrics;

    const compatibilityRows = Array.isArray(raw.rows)
        ? raw.rows.filter(isPlainRecord).map(sanitizeReportRecord)
        : [];
    const rows = compatibilityRows.length > 0 ? compatibilityRows : deriveRows(reportData);
    const derivedColumns = Array.from(new Set(rows.flatMap((row) => Object.keys(row))));
    const compatibilityColumns = Array.isArray(raw.columns)
        ? raw.columns.filter((column): column is string => (
            typeof column === 'string' && column.trim().length > 0 && derivedColumns.includes(column)
        ))
        : [];
    const columns = [
        ...new Set([...compatibilityColumns, ...derivedColumns]),
    ];

    return { title, summary, reportData, metrics, rows, columns };
}

function escapeCSVCell(value: unknown): string {
    const formatted = formatReportValue(value);
    // A `;`-locale Excel splits this comma file at `;` (and paste at tabs) even inside quotes, reads a quote there as
    // the start of a field and a line break as a new row: a trigger after any of them starts a cell, so it gets the apostrophe.
    const neutralized = formatted.replace(/(^|[;\t\r\n"])(?=[=+\-@\t\r])/g, "$1'");
    return `"${neutralized.replace(/"/g, '""')}"`;
}

export function serializeGeneratedReport(
    result: GeneratedResult,
    format: 'csv' | 'json'
): string {
    if (format === 'json') {
        const serialized = JSON.stringify(result, null, 2);
        if (new TextEncoder().encode(serialized).byteLength > MAX_CLIENT_EXPORT_BYTES) {
            throw new ClientReportExportLimitError();
        }
        return serialized;
    }

    const columns = result.columns.length > 0
        ? result.columns
        : result.metrics.length > 0
            ? ['label', 'value']
            : ['title'];
    const rows: Record<string, unknown>[] = result.rows.length > 0
        ? result.rows
        : result.metrics.length > 0
            ? result.metrics
            : [{ title: result.title }];

    const serialized = [
        columns.map(escapeCSVCell).join(','),
        ...rows.map((row) => columns.map((column) => escapeCSVCell(row[column])).join(',')),
    ].join('\n');
    if (new TextEncoder().encode(serialized).byteLength > MAX_CLIENT_EXPORT_BYTES) {
        throw new ClientReportExportLimitError();
    }
    return serialized;
}

export function formatFileSize(bytes?: number | null): string {
    // A saved report is a record of the request; no file is stored, so 0 means "no size", not "0 B".
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '—';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatSavedReportDate(report: Pick<SavedReport, 'generatedAt' | 'createdAt'>): string {
    const rawDate = report.generatedAt ?? report.createdAt;
    if (!rawDate) return '—';
    const date = new Date(rawDate);
    return formatDate(date);
}

// Local calendar date; toISOString() would shift to the previous day east of UTC.
const toLocalDateInput = (date: Date) => formatISO(date, { representation: 'date' });

export function getPresetRange(preset: 'last30d' | 'last90d' | 'ytd' | 'lastYear', today = new Date()): { from: string; to: string } {
    const to = toLocalDateInput(today);
    let from: Date;

    switch (preset) {
        case 'last30d':
            from = new Date(today);
            from.setDate(from.getDate() - 30);
            break;
        case 'last90d':
            from = new Date(today);
            from.setDate(from.getDate() - 90);
            break;
        case 'ytd':
            from = new Date(today.getFullYear(), 0, 1);
            break;
        case 'lastYear':
            from = new Date(today.getFullYear() - 1, 0, 1);
            break;
    }

    return { from: toLocalDateInput(from), to };
}

export default function Reports() {
    const { t } = useTranslation();
    // Summary keys (totalWOs, ...) and enum cells (DRAFT) come from the API; show them in the reader's language.
    const metricLabel = (key: string) => t(`report.metric.${key}`, {
        defaultValue: key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()),
    });
    const columnLabel = (key: string) => t(`report.column.${reportColumnLabelKey(generatedType, key)}`, { defaultValue: key });
    const cellValue = (column: string, value: unknown) => (
        typeof value === 'string' && /^[A-Z][A-Z_]+$/.test(value)
            ? t(`status.${value}`, { defaultValue: value })
            : formatReportCell(column, value)
    );
    const savedTypeLabel = (apiType: string) => {
        const key = (Object.keys(REPORT_TYPE_API_MAP) as ReportType[]).find((k) => REPORT_TYPE_API_MAP[k] === apiType);
        return key ? t(`report.${key}`) : apiType;
    };
    const queryClient = useQueryClient();
    const user = useAuthStore((state) => state.user);
    const currentFacilityId = useFacilityStore((state) => state.currentFacilityId);
    const isAdminUser = isAdmin(user);
    const canGenerateReports = user?.role === 'MANAGER'
        || user?.role === 'ADMIN'
        || user?.role === 'SUPER_ADMIN';
    const [activeTab, setActiveTab] = useState<TabKey>(() => (
        canGenerateReports ? 'generate' : 'saved'
    ));
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [generatedResult, setGeneratedResult] = useState<GeneratedResult | null>(null);
    // API type of the shown result; the form's select may have changed since it was generated.
    const [generatedType, setGeneratedType] = useState<string | null>(null);

    const [form, setForm] = useState<GenerateForm>({
        reportType: 'woSummary',
        dateFrom: '',
        dateTo: '',
        facilityId: currentFacilityId ?? '',
    });

    useEffect(() => {
        const nextFacilityId = currentFacilityId ?? '';
        setForm((previous) => previous.facilityId === nextFacilityId
            ? previous
            : { ...previous, facilityId: nextFacilityId });
    }, [currentFacilityId]);

    useEffect(() => {
        if (!canGenerateReports && activeTab === 'generate') {
            setActiveTab('saved');
        }
    }, [activeTab, canGenerateReports]);

    useEffect(() => {
        if (!isAdminUser && form.reportType === 'inventoryStatus') {
            setForm((previous) => ({ ...previous, reportType: 'woSummary' }));
        }
    }, [form.reportType, isAdminUser]);

    // Fetch facilities for filter
    const { data: facilitiesData } = useQuery({
        queryKey: ['facilities'],
        queryFn: async () => {
            const res = await api.get('/facilities');
            return res.data;
        },
    });

    const facilities = facilitiesData?.data || facilitiesData?.facilities || [];

    // Fetch saved reports
    const { data: savedReportsData, isLoading: savedLoading } = useQuery({
        queryKey: ['reports', currentFacilityId ?? 'all'],
        queryFn: async () => {
            const res = await api.get('/reports');
            return res.data;
        },
        enabled: activeTab === 'saved',
    });

    const savedReports: SavedReport[] = savedReportsData?.data || savedReportsData?.reports || [];

    // Generate report mutation
    const generateMutation = useMutation({
        mutationFn: async (payload: { reportType: string; filters: Record<string, unknown> }) => {
            const res = await api.post('/reports/generate', payload);
            return res.data;
        },
        onSuccess: (data, variables) => {
            setGeneratedType(variables.reportType);
            setGeneratedResult(normalizeGeneratedReport(data.data || data, t('report.title')));
            toast.success(t('report.generateSuccess'));
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error?.message || error.response?.data?.error || t('report.generateFailed'));
        },
    });

    // Delete report mutation
    const deleteMutation = useMutation({
        mutationFn: async (id: string) => {
            await api.delete(`/reports/${id}`);
        },
        onSuccess: () => {
            queryClient.invalidateQueries({
                queryKey: ['reports', currentFacilityId ?? 'all'],
            });
            toast.success(t('report.deleted'));
            setDeleteId(null);
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error?.message || t('common.couldNotDelete'));
        },
    });

    const handleGenerate = () => {
        if (!canGenerateReports) return;
        if (!isAdminUser && !form.facilityId) {
            toast.error(t('facilities.selectFacility'));
            return;
        }
        if (!isAdminUser && form.reportType === 'inventoryStatus') return;

        const filters: Record<string, unknown> = {};
        if (form.dateFrom) filters.dateFrom = form.dateFrom;
        if (form.dateTo) filters.dateTo = form.dateTo;
        // Inventory is currently company-global and the backend deliberately
        // rejects facilityId for that admin-only report type.
        if (form.reportType !== 'inventoryStatus' && form.facilityId) {
            filters.facilityId = form.facilityId;
        }

        generateMutation.mutate({
            reportType: REPORT_TYPE_API_MAP[form.reportType],
            filters,
        });
    };

    const handlePreset = (preset: 'last30d' | 'last90d' | 'ytd' | 'lastYear') => {
        const range = getPresetRange(preset);
        setForm((prev) => ({ ...prev, dateFrom: range.from, dateTo: range.to }));
    };

    const handleExport = (format: 'csv' | 'json') => {
        if (!generatedResult) return;
        try {
            const dataStr = serializeGeneratedReport(generatedResult, format);
            const blob = new Blob([dataStr], { type: format === 'json' ? 'application/json' : 'text/csv' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `report-${form.reportType}-${Date.now()}.${format}`;
            a.click();
            URL.revokeObjectURL(url);
        } catch {
            toast.error(t('report.generateFailed'));
        }
    };

    const handleDownloadSaved = async (id: string) => {
        try {
            const res = await api.get(`/reports/${id}/export/pdf`, { responseType: 'blob' });
            const url = URL.createObjectURL(res.data);
            const a = document.createElement('a');
            a.href = url;
            a.download = `report-${id}.pdf`;
            a.click();
            URL.revokeObjectURL(url);
        } catch {
            toast.error(t('qrPrint.downloadFailed'));
        }
    };

    const tabs: { key: TabKey; label: string; icon: React.ReactNode }[] = [
        ...(canGenerateReports
            ? [{ key: 'generate' as const, label: t('report.generate'), icon: <BarChart3 size={16} /> }]
            : []),
        { key: 'saved', label: t('report.saved'), icon: <FileText size={16} /> },
    ];

    const availableReportTypes = isAdminUser
        ? REPORT_TYPES
        : REPORT_TYPES.filter((type) => type !== 'inventoryStatus');

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                    <div className="p-2 rounded-lg bg-n-accent/10">
                        <BarChart3 className="text-n-accent" size={24} />
                    </div>
                    <h1 className="page-title">{t('report.title')}</h1>
                </div>
            </div>

            {/* Tabs */}
            <div className="flex gap-1 p-1 bg-n-panel-alt rounded-lg w-fit">
                {tabs.map((tab) => (
                    <button
                        key={tab.key}
                        onClick={() => setActiveTab(tab.key)}
                        className={`flex min-h-11 items-center gap-2 px-4 py-2 rounded-md text-sm font-medium transition-colors ${
                            activeTab === tab.key
                                ? 'bg-n-panel text-n-accent shadow-dropdown'
                                : 'text-n-muted hover:text-n-text'
                        }`}
                    >
                        {tab.icon}
                        {tab.label}
                    </button>
                ))}
            </div>

            {/* Tab Content */}
            {activeTab === 'generate' && (
                <div className="space-y-6">
                    {/* Generate Form */}
                    <div className="bg-n-panel rounded-card border border-n-border p-6 space-y-5">
                        {/* Report Type */}
                        <div>
                            <label htmlFor="report-type" className="block text-sm font-medium text-n-text mb-1.5">
                                {t('report.generate')}
                            </label>
                            <select
                                id="report-type"
                                value={form.reportType}
                                onChange={(e) => {
                                    const reportType = e.target.value as ReportType;
                                    setForm((previous) => ({
                                        ...previous,
                                        reportType,
                                        facilityId: reportType === 'inventoryStatus'
                                            ? ''
                                            : previous.facilityId || currentFacilityId || '',
                                    }));
                                }}
                                className="min-h-11 w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-n-text text-sm focus:ring-2 focus:ring-n-accent/30 focus:border-n-accent outline-none"
                            >
                                {availableReportTypes.map((type) => (
                                    <option key={type} value={type}>
                                        {t(`report.${type}`)}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Date Range */}
                        <fieldset>
                            <legend className="block text-sm font-medium text-n-text mb-1.5">
                                {t('report.dateRange')}
                            </legend>
                            <div className="flex flex-wrap gap-2 mb-3">
                                {(['last30d', 'last90d', 'ytd', 'lastYear'] as const).map((preset) => (
                                    <button
                                        key={preset}
                                        type="button"
                                        onClick={() => handlePreset(preset)}
                                        className="btn-outline min-h-11 text-xs px-3 py-1.5"
                                    >
                                        {t(`report.${preset}`)}
                                    </button>
                                ))}
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                  <label htmlFor="report-date-from" className="label">{t('report.dateFrom')}</label>
                                  <input
                                    id="report-date-from"
                                    type="date"
                                    value={form.dateFrom}
                                    onChange={(e) => setForm((prev) => ({ ...prev, dateFrom: e.target.value }))}
                                    className="min-h-11 w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-n-text text-sm focus:ring-2 focus:ring-n-accent/30 focus:border-n-accent outline-none"
                                  />
                                </div>
                                <div>
                                  <label htmlFor="report-date-to" className="label">{t('report.dateTo')}</label>
                                  <input
                                    id="report-date-to"
                                    type="date"
                                    value={form.dateTo}
                                    onChange={(e) => setForm((prev) => ({ ...prev, dateTo: e.target.value }))}
                                    className="min-h-11 w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-n-text text-sm focus:ring-2 focus:ring-n-accent/30 focus:border-n-accent outline-none"
                                  />
                                </div>
                            </div>
                        </fieldset>

                        {/* Facility Filter */}
                        <div>
                            <label htmlFor="report-facility" className="block text-sm font-medium text-n-text mb-1.5">
                                {t('report.facility')}
                            </label>
                            <select
                                id="report-facility"
                                value={form.facilityId}
                                onChange={(e) => setForm((prev) => ({ ...prev, facilityId: e.target.value }))}
                                disabled={form.reportType === 'inventoryStatus'}
                                className="min-h-11 w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-n-text text-sm focus:ring-2 focus:ring-n-accent/30 focus:border-n-accent outline-none"
                            >
                                {isAdminUser ? (
                                    <option value="">{t('reports.allFacilities')}</option>
                                ) : !form.facilityId ? (
                                    <option value="" disabled>{t('facilities.selectFacility')}</option>
                                ) : null}
                                {Array.isArray(facilities) && facilities.map((f: any) => (
                                    <option key={f.id} value={f.id}>
                                        {f.name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Generate Button */}
                        <button
                            onClick={handleGenerate}
                            disabled={generateMutation.isPending || (!isAdminUser && !form.facilityId)}
                            className="btn-accent flex min-h-11 items-center gap-2 px-6 py-2.5"
                        >
                            {generateMutation.isPending ? (
                                <>
                                    <Loader2 size={16} className="animate-spin" />
                                    {t('report.generating')}
                                </>
                            ) : (
                                <>
                                    <BarChart3 size={16} />
                                    {t('report.generate')}
                                </>
                            )}
                        </button>
                    </div>

                    {/* Results */}
                    {generatedResult && (
                        <div className="space-y-4">
                            {/* Metrics Cards */}
                            {generatedResult.metrics && generatedResult.metrics.length > 0 && (
                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                                    {generatedResult.metrics.map((metric, idx) => (
                                        <div
                                            key={idx}
                                            className="bg-n-panel rounded-card border border-n-border p-4"
                                        >
                                            <p className="text-xs text-n-muted mb-1">{metricLabel(metric.label)}</p>
                                            <p className="text-xl font-bold text-n-text">{formatReportValue(metric.value)}</p>
                                        </div>
                                    ))}
                                </div>
                            )}

                            {/* Data Table */}
                            {generatedResult.rows && generatedResult.rows.length > 0 && (
                                <div className="bg-n-panel rounded-card border border-n-border overflow-hidden">
                                    <div className="overflow-x-auto">
                                        <table className="w-full text-sm">
                                            <thead>
                                                <tr className="border-b border-n-border bg-n-bg-0">
                                                    {generatedResult.columns.map((col) => (
                                                        <th scope="col"
                                                            key={col}
                                                            className="text-left px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider"
                                                        >
                                                            {columnLabel(col)}
                                                        </th>
                                                    ))}
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-n-border">
                                                {generatedResult.rows.map((row, idx) => (
                                                    <tr key={idx} className="hover:bg-n-accent/[0.09] transition-colors">
                                                        {generatedResult.columns.map((col) => (
                                                            <td key={col} className="px-4 py-3 text-n-text">
                                                                {cellValue(col, row[col])}
                                                            </td>
                                                        ))}
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            )}

                            {/* Export Buttons */}
                            <div className="flex gap-3">
                                <button
                                    onClick={() => handleExport('csv')}
                                    className="btn-outline flex items-center gap-2 px-4 py-2 text-sm"
                                >
                                    <FileSpreadsheet size={16} />
                                    {t('report.exportCSV')}
                                </button>
                                <button
                                    onClick={() => handleExport('json')}
                                    className="btn-outline flex items-center gap-2 px-4 py-2 text-sm"
                                >
                                    <FileJson size={16} />
                                    {t('report.exportJSON')}
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {activeTab === 'saved' && (
                <div className="bg-n-panel rounded-card border border-n-border overflow-hidden">
                    {savedLoading ? (
                        <div className="flex items-center justify-center py-16">
                            <Loader2 size={24} className="animate-spin text-n-accent" />
                        </div>
                    ) : savedReports.length === 0 ? (
                        <div className="flex flex-col items-center justify-center py-16 text-n-muted">
                            <FileText size={48} className="mb-3 opacity-40" />
                            <p className="text-sm">{t('report.noReports')}</p>
                        </div>
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead>
                                    <tr className="border-b border-n-border bg-n-bg-0">
                                        <th scope="col" className="text-left px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{t('reports.table.type')}</th>
                                        <th scope="col" className="text-left px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{t('reports.table.title')}</th>
                                        <th scope="col" className="text-left px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{t('reports.table.date')}</th>
                                        <th scope="col" className="text-left px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{t('reports.table.format')}</th>
                                        <th scope="col" className="text-left px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{t('reports.table.size')}</th>
                                        <th scope="col" className="text-right px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{t('common.actions')}</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-n-border">
                                    {savedReports.map((report) => (
                                        <tr key={report.id} className="hover:bg-n-accent/[0.09] transition-colors">
                                            <td className="px-4 py-3 text-n-text">{savedTypeLabel(report.reportType)}</td>
                                            <td className="px-4 py-3 text-n-text font-medium">{report.title}</td>
                                            <td className="px-4 py-3 text-n-muted">
                                                {formatSavedReportDate(report)}
                                            </td>
                                            <td className="px-4 py-3">
                                                <span className="px-2 py-0.5 bg-n-panel-alt rounded text-xs text-n-muted uppercase">
                                                    {report.format || '—'}
                                                </span>
                                            </td>
                                            <td className="px-4 py-3 text-n-muted">{formatFileSize(report.fileSize)}</td>
                                            <td className="px-4 py-3 text-right">
                                                <div className="flex items-center justify-end gap-2">
                                                    <button
                                                        onClick={() => handleDownloadSaved(report.id)}
                                                        className="p-1.5 rounded-lg hover:bg-n-panel-alt text-n-muted hover:text-n-accent transition-colors"
                                                        title={t('report.export')}
                                                    >
                                                        <Download size={16} />
                                                    </button>
                                                    {isAdminUser && (
                                                        <button
                                                            onClick={() => setDeleteId(report.id)}
                                                            className="p-1.5 rounded-lg hover:bg-red-500/10 text-n-muted hover:text-red-500 transition-colors"
                                                            title={t('common.delete')}
                                                        >
                                                            <Trash2 size={16} />
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            )}

            {/* Delete Confirmation */}
            {isAdminUser && (
                <ConfirmDialog
                    isOpen={!!deleteId}
                    onClose={() => setDeleteId(null)}
                    onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                    title={t('report.deleteTitle')}
                    message={t('report.deleteConfirm')}
                    confirmText={t('common.delete')}
                    variant="danger"
                    isLoading={deleteMutation.isPending}
                />
            )}
        </div>
    );
}
