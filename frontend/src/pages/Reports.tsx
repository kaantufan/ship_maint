import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../services/client';
import {
    FileText,
    DownloadSimple as Download,
    Trash as Trash2,
    CircleNotch as Loader2,
    Calendar,
    ChartBar as BarChart3,
    Clock,
    FileJs as FileJson,
    FileXls as FileSpreadsheet,
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import ConfirmDialog from '../components/ConfirmDialog';

type TabKey = 'generate' | 'saved' | 'scheduled';

const REPORT_TYPES = [
    'woSummary',
    'maintenanceCost',
    'inventoryStatus',
    'slaPerformance',
    'equipmentHealth',
] as const;

type ReportType = typeof REPORT_TYPES[number];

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
    createdAt: string;
    format: string;
    fileSize: number;
}

interface GeneratedResult {
    title: string;
    metrics: { label: string; value: string | number }[];
    rows: Record<string, unknown>[];
    columns: string[];
}

function formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getPresetRange(preset: 'last30d' | 'last90d' | 'ytd' | 'lastYear'): { from: string; to: string } {
    const today = new Date();
    const to = today.toISOString().split('T')[0];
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

    return { from: from.toISOString().split('T')[0], to };
}

export default function Reports() {
    const { t } = useTranslation();
    const queryClient = useQueryClient();
    const [activeTab, setActiveTab] = useState<TabKey>('generate');
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [generatedResult, setGeneratedResult] = useState<GeneratedResult | null>(null);

    const [form, setForm] = useState<GenerateForm>({
        reportType: 'woSummary',
        dateFrom: '',
        dateTo: '',
        facilityId: '',
    });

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
        queryKey: ['reports'],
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
        onSuccess: (data) => {
            setGeneratedResult(data.data || data);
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
            queryClient.invalidateQueries({ queryKey: ['reports'] });
            toast.success(t('report.deleted'));
            setDeleteId(null);
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error?.message || t('common.couldNotDelete'));
        },
    });

    const handleGenerate = () => {
        const filters: Record<string, unknown> = {};
        if (form.dateFrom) filters.dateFrom = form.dateFrom;
        if (form.dateTo) filters.dateTo = form.dateTo;
        if (form.facilityId) filters.facilityId = form.facilityId;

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
        const dataStr = format === 'json'
            ? JSON.stringify(generatedResult, null, 2)
            : [
                generatedResult.columns.join(','),
                ...generatedResult.rows.map((row) =>
                    generatedResult.columns.map((col) => `"${row[col] ?? ''}"`).join(',')
                ),
            ].join('\n');

        const blob = new Blob([dataStr], { type: format === 'json' ? 'application/json' : 'text/csv' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `report-${form.reportType}-${Date.now()}.${format}`;
        a.click();
        URL.revokeObjectURL(url);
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
        { key: 'generate', label: t('report.generate'), icon: <BarChart3 size={16} /> },
        { key: 'saved', label: t('report.saved'), icon: <FileText size={16} /> },
        { key: 'scheduled', label: t('report.scheduled'), icon: <Clock size={16} /> },
    ];

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                    <div className="p-2 rounded-lg bg-n-accent/10">
                        <BarChart3 className="text-n-accent" size={24} />
                    </div>
                    <h1 className="text-2xl font-bold text-n-text">{t('report.title')}</h1>
                </div>
            </div>

            {/* Tabs */}
            <div className="flex gap-1 p-1 bg-n-panel-alt rounded-lg w-fit">
                {tabs.map((tab) => (
                    <button
                        key={tab.key}
                        onClick={() => setActiveTab(tab.key)}
                        className={`flex items-center gap-2 px-4 py-2 rounded-md text-sm font-medium transition-colors ${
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
                            <label className="block text-sm font-medium text-n-text mb-1.5">
                                {t('report.generate')}
                            </label>
                            <select
                                value={form.reportType}
                                onChange={(e) => setForm((prev) => ({ ...prev, reportType: e.target.value as ReportType }))}
                                className="w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-n-text text-sm focus:ring-2 focus:ring-n-accent/30 focus:border-n-accent outline-none"
                            >
                                {REPORT_TYPES.map((type) => (
                                    <option key={type} value={type}>
                                        {t(`report.${type}`)}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {/* Date Range */}
                        <div>
                            <label className="block text-sm font-medium text-n-text mb-1.5">
                                {t('report.dateRange')}
                            </label>
                            <div className="flex flex-wrap gap-2 mb-3">
                                {(['last30d', 'last90d', 'ytd', 'lastYear'] as const).map((preset) => (
                                    <button
                                        key={preset}
                                        type="button"
                                        onClick={() => handlePreset(preset)}
                                        className="btn-outline text-xs px-3 py-1.5"
                                    >
                                        {t(`report.${preset}`)}
                                    </button>
                                ))}
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <input
                                    type="date"
                                    value={form.dateFrom}
                                    onChange={(e) => setForm((prev) => ({ ...prev, dateFrom: e.target.value }))}
                                    className="px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-n-text text-sm focus:ring-2 focus:ring-n-accent/30 focus:border-n-accent outline-none"
                                />
                                <input
                                    type="date"
                                    value={form.dateTo}
                                    onChange={(e) => setForm((prev) => ({ ...prev, dateTo: e.target.value }))}
                                    className="px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-n-text text-sm focus:ring-2 focus:ring-n-accent/30 focus:border-n-accent outline-none"
                                />
                            </div>
                        </div>

                        {/* Facility Filter */}
                        <div>
                            <label className="block text-sm font-medium text-n-text mb-1.5">
                                {t('report.facility')}
                            </label>
                            <select
                                value={form.facilityId}
                                onChange={(e) => setForm((prev) => ({ ...prev, facilityId: e.target.value }))}
                                className="w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-n-text text-sm focus:ring-2 focus:ring-n-accent/30 focus:border-n-accent outline-none"
                            >
                                <option value="">{t('reports.allFacilities') || 'All Facilities'}</option>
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
                            disabled={generateMutation.isPending}
                            className="btn-accent flex items-center gap-2 px-6 py-2.5"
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
                                            <p className="text-xs text-n-muted mb-1">{metric.label}</p>
                                            <p className="text-xl font-bold text-n-text">{metric.value}</p>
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
                                                        <th
                                                            key={col}
                                                            className="text-left px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider"
                                                        >
                                                            {col}
                                                        </th>
                                                    ))}
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-n-border">
                                                {generatedResult.rows.map((row, idx) => (
                                                    <tr key={idx} className="hover:bg-n-accent/[0.09] transition-colors">
                                                        {generatedResult.columns.map((col) => (
                                                            <td key={col} className="px-4 py-3 text-n-text">
                                                                {String(row[col] ?? '')}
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
                                        <th className="text-left px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{t('reports.table.type')}</th>
                                        <th className="text-left px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{t('reports.table.title')}</th>
                                        <th className="text-left px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{t('reports.table.date')}</th>
                                        <th className="text-left px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{t('reports.table.format')}</th>
                                        <th className="text-left px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{t('reports.table.size')}</th>
                                        <th className="text-right px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{t('common.actions')}</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-n-border">
                                    {savedReports.map((report) => (
                                        <tr key={report.id} className="hover:bg-n-accent/[0.09] transition-colors">
                                            <td className="px-4 py-3 text-n-text">{report.reportType}</td>
                                            <td className="px-4 py-3 text-n-text font-medium">{report.title}</td>
                                            <td className="px-4 py-3 text-n-muted">
                                                {new Date(report.createdAt).toLocaleDateString()}
                                            </td>
                                            <td className="px-4 py-3">
                                                <span className="px-2 py-0.5 bg-n-panel-alt rounded text-xs text-n-muted uppercase">
                                                    {report.format}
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
                                                    <button
                                                        onClick={() => setDeleteId(report.id)}
                                                        className="p-1.5 rounded-lg hover:bg-red-500/10 text-n-muted hover:text-red-500 transition-colors"
                                                        title={t('common.delete')}
                                                    >
                                                        <Trash2 size={16} />
                                                    </button>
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

            {activeTab === 'scheduled' && (
                <div className="bg-n-panel rounded-card border border-n-border p-12 text-center">
                    <div className="flex flex-col items-center gap-4">
                        <div className="p-4 rounded-full bg-n-panel-alt">
                            <Calendar size={40} className="text-n-muted" />
                        </div>
                        <div>
                            <h3 className="text-lg font-semibold text-n-text mb-2">
                                {t('report.scheduled')}
                            </h3>
                            <p className="text-sm text-n-muted max-w-md">
                                {t('report.scheduledSoon')}. {t('report.scheduledDesc')}
                            </p>
                        </div>
                    </div>
                </div>
            )}

            {/* Delete Confirmation */}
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
        </div>
    );
}
