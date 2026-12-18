import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { mockApi, mockAuthState, mockFacilityState, mockToast } = vi.hoisted(() => ({
    mockApi: {
        get: vi.fn(),
        post: vi.fn(),
        delete: vi.fn(),
    },
    mockAuthState: {
        user: null as null | { id: string; role: string },
    },
    mockFacilityState: {
        currentFacilityId: null as string | null,
    },
    mockToast: {
        success: vi.fn(),
        error: vi.fn(),
    },
}));

vi.mock('../services/client', () => ({ default: mockApi }));
vi.mock('../store/authStore', () => ({
    useAuthStore: <T,>(selector: (state: typeof mockAuthState) => T): T => selector(mockAuthState),
    isAdmin: (user: typeof mockAuthState.user) => (
        user?.role === 'ADMIN' || user?.role === 'SUPER_ADMIN'
    ),
}));
vi.mock('../store/facilityStore', () => ({
    useFacilityStore: <T,>(selector: (state: typeof mockFacilityState) => T): T =>
        selector(mockFacilityState),
}));
vi.mock('react-hot-toast', () => ({ default: mockToast }));
vi.mock('../components/ConfirmDialog', () => ({
    default: ({ isOpen, onConfirm }: { isOpen: boolean; onConfirm: () => void }) => isOpen
        ? <button data-testid="confirm-dialog" onClick={onConfirm}>Confirm</button>
        : null,
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => ({
            'report.title': 'Reports',
            'report.generate': 'Generate Report',
            'report.saved': 'Saved Reports',
            'report.woSummary': 'Work Order Summary',
            'report.maintenanceCost': 'Maintenance Cost',
            'report.inventoryStatus': 'Inventory Status',
            'report.slaPerformance': 'SLA Performance',
            'report.equipmentHealth': 'Equipment Health',
            'report.dateRange': 'Date Range',
            'report.facility': 'Facility',
            'report.generating': 'Generating report...',
            'report.generateSuccess': 'Report generated',
            'report.generateFailed': 'Failed to generate report',
            'report.noReports': 'No saved reports yet',
            'report.export': 'Export',
            'report.exportCSV': 'Export CSV',
            'report.exportJSON': 'Export JSON',
            'reports.allFacilities': 'All Facilities',
            'facilities.selectFacility': 'Select Facility',
            'common.delete': 'Delete',
            'common.actions': 'Actions',
        } as Record<string, string>)[key] ?? key,
    }),
}));

import Reports, {
    ClientReportExportLimitError,
    MAX_CLIENT_EXPORT_BYTES,
    formatFileSize,
    formatReportCell,
    formatSavedReportDate,
    getPresetRange,
    reportColumnLabelKey,
    normalizeGeneratedReport,
    serializeGeneratedReport,
} from './Reports';

const facilities = [
    { id: 'facility-a', name: 'Facility A' },
    { id: 'facility-b', name: 'Facility B' },
];

function savedReportFor(facilityId: string | null) {
    return {
        id: `report-${facilityId ?? 'all'}`,
        reportType: 'WO_SUMMARY',
        title: `Saved ${facilityId ?? 'all'}`,
        generatedAt: '2026-07-10T10:00:00.000Z',
        createdAt: 'invalid-legacy-date',
        format: null,
        fileSize: null,
    };
}

function makeQueryClient() {
    return new QueryClient({
        defaultOptions: {
            queries: { retry: false, gcTime: Infinity },
            mutations: { retry: false },
        },
    });
}

function renderReports(queryClient = makeQueryClient()) {
    const content = (
        <QueryClientProvider client={queryClient}>
            <Reports />
        </QueryClientProvider>
    );
    return { queryClient, content, ...render(content) };
}

function getSelects() {
    const selects = screen.getAllByRole('combobox') as HTMLSelectElement[];
    return { reportType: selects[0], facility: selects[1] };
}

function getGenerateAction(): HTMLButtonElement {
    const button = screen.getAllByRole('button', { name: 'Generate Report' })
        .find((candidate) => candidate.classList.contains('btn-accent'));
    if (!button) throw new Error('Generate action not found');
    return button as HTMLButtonElement;
}

describe('Reports response normalization', () => {
    it('maps canonical summary/reportData into non-blank metrics, rows and exports', () => {
        const result = normalizeGeneratedReport({
            title: 'Canonical report',
            summary: {
                totalWOs: 4,
                invalidNumber: Number.NaN,
                emptyValue: '',
            },
            reportData: {
                byStatus: { OPEN: 3, COMPLETED: 1 },
            },
        });

        expect(result.metrics).toEqual([{ label: 'totalWOs', value: 4 }]);
        expect(result.rows).toEqual([
            { category: 'OPEN', value: 3 },
            { category: 'COMPLETED', value: 1 },
        ]);
        expect(result.columns).toEqual(['category', 'value']);

        const csv = serializeGeneratedReport(result, 'csv');
        const json = serializeGeneratedReport(result, 'json');
        expect(csv).toContain('"category","value"');
        expect(csv).toContain('"OPEN","3"');
        expect(csv).not.toContain('NaN');
        expect(json).not.toContain('NaN');
    });

    it('preserves compatibility metrics/rows/columns and safely formats saved metadata', () => {
        const result = normalizeGeneratedReport({
            title: 'Legacy report',
            metrics: [{ label: 'Legacy total', value: 7 }],
            rows: [{ name: 'Pump', cost: 12 }],
            columns: ['name', 'cost', 'missing'],
        });

        expect(result.metrics).toEqual([{ label: 'Legacy total', value: 7 }]);
        expect(result.rows).toEqual([{ name: 'Pump', cost: 12 }]);
        expect(result.columns).toEqual(['name', 'cost']);
        expect(formatFileSize(null)).toBe('—');
        expect(formatFileSize(Number.NaN)).toBe('—');
        expect(formatFileSize(0)).toBe('—');
        expect(formatFileSize(2048)).toBe('2.0 KB');
        expect(formatSavedReportDate({
            generatedAt: '2026-07-10T10:00:00.000Z',
            createdAt: 'invalid',
        })).toMatch(/^\d{2} Jul 2026$/);
        expect(formatSavedReportDate({ generatedAt: null, createdAt: 'invalid' })).toBe('—');
    });

    it('covers array data, fallback titles, mixed summaries and non-blank CSV fallbacks', () => {
        const result = normalizeGeneratedReport({
            title: '',
            summary: { status: 'Ready', active: true },
            reportData: [
                { name: 'Pump', reading: undefined },
                'discard non-row values',
            ],
            metrics: [
                null,
                { label: '', value: 1 },
                { label: 'Details', value: { nested: 1 } },
                { label: 'Missing', value: undefined },
            ],
        }, 'Fallback report');

        expect(result.title).toBe('Fallback report');
        expect(result.metrics).toEqual([
            { label: 'Details', value: '{"nested":1}' },
            { label: 'Missing', value: '—' },
        ]);
        expect(result.rows).toEqual([{ name: 'Pump', reading: null }]);
        expect(result.columns).toEqual(['name', 'reading']);

        const metricsCSV = serializeGeneratedReport({
            title: result.title,
            summary: result.summary,
            reportData: result.reportData,
            metrics: [{ label: 'Status', value: 'Ready' }],
            rows: [],
            columns: [],
        }, 'csv');
        const titleCSV = serializeGeneratedReport({
            title: 'Empty but exportable',
            summary: {},
            reportData: {},
            metrics: [],
            rows: [],
            columns: [],
        }, 'csv');

        expect(metricsCSV).toBe('"label","value"\n"Status","Ready"');
        expect(titleCSV).toBe('"title"\n"Empty but exportable"');
        expect(`${metricsCSV}${titleCSV}`).not.toContain('NaN');
    });

    it.each(['=', '+', '-', '@', '\t', '\r'])('neutralizes spreadsheet formulas beginning with %j', (prefix) => {
        const csv = serializeGeneratedReport({
            title: 'Formula test',
            summary: {},
            reportData: {},
            metrics: [],
            rows: [{ value: `${prefix}cmd|calc` }],
            columns: ['value'],
        }, 'csv');

        expect(csv).toBe(`"value"\n"'${prefix}cmd|calc"`);
    });

    it.each([
        ['x;=HYPERLINK("https://attacker.test","click")', `"x;'=HYPERLINK(""https://attacker.test"",""click"")"`],
        ['a;+1;-2\t@x', `"a;'+1;'-2\t'@x"`],
        ['-5', `"'-5"`],
        ['+90 212 555 00 00', `"'+90 212 555 00 00"`],
        ['2026-11-29', '"2026-11-29"'],
        ['x;"=1+1;', `"x;""'=1+1;"`],
        ['abc\n=1+1;', `"abc\n'=1+1;"`],
        ['x;\n=1+1', `"x;\n'=1+1"`],
        ['a-b; c', '"a-b; c"'],
    ])('neutralizes formula triggers after ; or tab inside a cell: %j', (value, expected) => {
        const csv = serializeGeneratedReport({
            title: 'Formula test', summary: {}, reportData: {}, metrics: [], rows: [{ value }], columns: ['value'],
        }, 'csv');
        expect(csv).toBe(`"value"\n${expected}`);
    });

    it('rejects oversized local CSV and JSON downloads', () => {
        const result = {
            title: 'Oversized report',
            summary: {},
            reportData: {},
            metrics: [],
            rows: [{ value: 'x'.repeat(MAX_CLIENT_EXPORT_BYTES) }],
            columns: ['value'],
        };

        expect(() => serializeGeneratedReport(result, 'csv')).toThrow(ClientReportExportLimitError);
        expect(() => serializeGeneratedReport(result, 'json')).toThrow(ClientReportExportLimitError);
    });
});

describe('Reports facility and role enforcement', () => {
    beforeEach(() => {
        mockApi.get.mockReset();
        mockApi.post.mockReset();
        mockApi.delete.mockReset();
        mockToast.success.mockReset();
        mockToast.error.mockReset();
        mockAuthState.user = { id: 'user-1', role: 'MANAGER' };
        mockFacilityState.currentFacilityId = 'facility-a';
        mockApi.post.mockResolvedValue({
            data: {
                data: {
                    title: 'Work Order Summary',
                    summary: { totalWOs: 1 },
                    reportData: { byStatus: { OPEN: 1 } },
                },
            },
        });
        mockApi.delete.mockResolvedValue({ data: { success: true } });

        mockApi.get.mockImplementation(async (url: string) => {
            if (url === '/facilities') return { data: { data: facilities } };
            if (url === '/reports') {
                return {
                    data: {
                        data: [savedReportFor(mockFacilityState.currentFacilityId)],
                    },
                };
            }
            throw new Error(`Unexpected GET ${url}`);
        });
    });

    it('keeps manager generation facility-scoped and refreshes the saved cache after a switch', async () => {
        const view = renderReports();
        await waitFor(() => expect(getSelects().facility.value).toBe('facility-a'));

        const { reportType, facility } = getSelects();
        expect(reportType.querySelector('option[value="inventoryStatus"]')).toBeNull();
        expect(Array.from(facility.options).some((option) => option.text === 'All Facilities')).toBe(false);
        expect(getGenerateAction()).toBeEnabled();
        fireEvent.click(getGenerateAction());
        await waitFor(() => expect(mockApi.post).toHaveBeenCalledWith('/reports/generate', {
            reportType: 'WO_SUMMARY',
            filters: { facilityId: 'facility-a' },
        }));

        fireEvent.click(screen.getByRole('button', { name: 'Saved Reports' }));
        expect(await screen.findByText('Saved facility-a')).toBeVisible();
        expect(view.queryClient.getQueryState(['reports', 'facility-a'])).toBeDefined();
        expect(screen.queryByTitle('Delete')).not.toBeInTheDocument();

        mockFacilityState.currentFacilityId = 'facility-b';
        view.rerender(
            <QueryClientProvider client={view.queryClient}>
                <Reports />
            </QueryClientProvider>
        );

        expect(await screen.findByText('Saved facility-b')).toBeVisible();
        expect(view.queryClient.getQueryState(['reports', 'facility-b'])).toBeDefined();
        fireEvent.click(screen.getByRole('button', { name: 'Generate Report' }));
        await waitFor(() => expect(getSelects().facility.value).toBe('facility-b'));
    });

    it('disables manager generation when no facility is selected', async () => {
        mockFacilityState.currentFacilityId = null;
        renderReports();
        await waitFor(() => expect(mockApi.get).toHaveBeenCalledWith('/facilities'));

        const { reportType, facility } = getSelects();
        expect(facility.value).toBe('');
        expect(facility.options[0].text).toBe('Select Facility');
        expect(reportType.querySelector('option[value="inventoryStatus"]')).toBeNull();
        expect(getGenerateAction()).toBeDisabled();

        fireEvent.click(getGenerateAction());
        expect(mockApi.post).not.toHaveBeenCalled();
    });

    it('lets admins generate company-wide inventory without leaking facilityId and delete saved reports', async () => {
        mockAuthState.user = { id: 'admin-1', role: 'ADMIN' };
        mockApi.post.mockResolvedValueOnce({
            data: {
                data: {
                    title: 'Inventory Status Report',
                    summary: { totalItems: 3, invalidNumber: Number.NaN },
                    reportData: {
                        byCategory: [{ category: 'piece', count: 3, totalValue: Number.NaN }],
                    },
                },
            },
        });
        renderReports();
        await waitFor(() => expect(getSelects().facility.value).toBe('facility-a'));

        const { reportType, facility } = getSelects();
        expect(reportType.querySelector('option[value="inventoryStatus"]')).not.toBeNull();
        expect(Array.from(facility.options).some((option) => option.text === 'All Facilities')).toBe(true);

        fireEvent.change(reportType, { target: { value: 'inventoryStatus' } });
        await waitFor(() => expect(getSelects().facility.value).toBe(''));
        expect(getSelects().facility).toBeDisabled();
        fireEvent.click(getGenerateAction());

        await waitFor(() => expect(mockApi.post).toHaveBeenCalledWith('/reports/generate', {
            reportType: 'INVENTORY_STATUS',
            filters: {},
        }));
        expect(await screen.findByText('report.metric.totalItems')).toBeVisible();
        expect(screen.getAllByText('3').length).toBeGreaterThan(0);
        expect(screen.queryByText('NaN')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Saved Reports' }));
        expect(await screen.findByText('Saved facility-a')).toBeVisible();
        fireEvent.click(screen.getByTitle('Delete'));
        fireEvent.click(screen.getByTestId('confirm-dialog'));
        await waitFor(() => expect(mockApi.delete).toHaveBeenCalledWith('/reports/report-facility-a'));
        expect(mockToast.success).toHaveBeenCalled();
    });

    it('removes report generation when a manager session transitions to viewer-level access', async () => {
        const view = renderReports();
        expect(getGenerateAction()).toBeVisible();

        mockAuthState.user = { id: 'viewer-1', role: 'VIEWER' };
        view.rerender(
            <QueryClientProvider client={view.queryClient}>
                <Reports />
            </QueryClientProvider>
        );

        await waitFor(() => expect(
            screen.queryByRole('button', { name: 'Generate Report' })
        ).not.toBeInTheDocument());
        expect(await screen.findByText('Saved facility-a')).toBeVisible();
        expect(screen.queryByTitle('Delete')).not.toBeInTheDocument();
    });

    it('downloads generated exports and reports a bounded client export failure', async () => {
        const createObjectURL = vi.fn(() => 'blob:report');
        const revokeObjectURL = vi.fn();
        vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL });
        const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
        renderReports();
        await waitFor(() => expect(getGenerateAction()).toBeEnabled());
        fireEvent.click(getGenerateAction());

        const csv = await screen.findByRole('button', { name: 'Export CSV' });
        fireEvent.click(csv);
        expect(createObjectURL).toHaveBeenCalled();
        expect(anchorClick).toHaveBeenCalled();
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:report');

        createObjectURL.mockImplementationOnce(() => { throw new Error('browser refused blob'); });
        fireEvent.click(screen.getByRole('button', { name: 'Export JSON' }));
        expect(mockToast.error).toHaveBeenCalledWith('Failed to generate report');

        anchorClick.mockRestore();
        vi.unstubAllGlobals();
    });
});

describe('formatReportCell', () => {
    it('rounds float noise, formats SQL numeric strings and leaves names alone', () => {
        expect(formatReportCell('avgHours', 0.016851666666666668)).toBe('0.02');
        expect(formatReportCell('woCount', 3)).toBe('3');
        expect(formatReportCell('totalValue', '1250.5000')).toBe('1,250.5');
        expect(formatReportCell('consumed', '2.0000')).toBe('2');
        // Stock keeps the database's 3 decimals; money and hours stay at 2; no padding zeros.
        expect(formatReportCell('remaining', '0.004')).toBe('0.004');
        expect(formatReportCell('consumed', '12.3450')).toBe('12.345');
        expect(formatReportCell('remaining', 12.3456)).toBe('12.346');
        expect(formatReportCell('totalCost', 12.345)).toBe('12.35');
        expect(formatReportCell('name', '007')).toBe('007');
        expect(formatReportCell('name', null)).toBe('—');
    });
});

describe('reportColumnLabelKey', () => {
    it('labels the same key per report type: unit in inventory, status in the work order summary fallback', () => {
        expect(reportColumnLabelKey('INVENTORY_STATUS', 'category')).toBe('category');
        expect(reportColumnLabelKey('WO_SUMMARY', 'category')).toBe('status');
        expect(reportColumnLabelKey('WO_SUMMARY', 'value')).toBe('woCount');
        // every other column of every report keeps its own key
        expect(reportColumnLabelKey('WO_SUMMARY', 'avgHours')).toBe('avgHours');
        expect(reportColumnLabelKey('INVENTORY_STATUS', 'totalValue')).toBe('totalValue');
        expect(reportColumnLabelKey(null, 'category')).toBe('category');
    });
});

describe('getPresetRange', () => {
    it('uses local calendar dates east of UTC', () => {
        const previousTz = process.env.TZ;
        process.env.TZ = 'Europe/Istanbul';
        try {
            // 01:30 in Istanbul is still the previous day in UTC.
            const today = new Date(2026, 0, 15, 1, 30);
            expect(getPresetRange('ytd', today)).toEqual({ from: '2026-01-01', to: '2026-01-15' });
            expect(getPresetRange('lastYear', today).from).toBe('2025-01-01');
        } finally {
            process.env.TZ = previousTz;
        }
    });
});
