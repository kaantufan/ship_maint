import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReportResult } from './reportEngine';

const { buildReportHtml, generatePDF } = vi.hoisted(() => ({
  buildReportHtml: vi.fn(({ title, summary, content }) => `${title}|${JSON.stringify(summary)}|${content}`),
  generatePDF: vi.fn(async (_html: string, _options?: unknown) => Buffer.from('pdf')),
}));

vi.mock('./pdfGenerator', () => ({
  buildReportHtml,
  generatePDF,
}));

import { exportToCSV, exportToJSON, exportToPDF } from './reportExporter';

function report(
  reportType: ReportResult['reportType'],
  data: unknown,
  summary: Record<string, unknown> = {
    totalCount: 1234,
    averageCost: 12.345,
    empty: null,
    label: 'ready',
  },
): ReportResult {
  return {
    reportType,
    title: `Unsafe <${reportType}>`,
    generatedAt: new Date('2026-07-30T10:00:00.000Z'),
    filters: {
      companyId: 'company-1',
      facilityId: 'facility,1',
      dateFrom: new Date('2026-07-01T00:00:00.000Z'),
      dateTo: new Date('2026-07-31T23:59:59.000Z'),
    },
    data,
    summary,
  };
}

describe('reportExporter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    [
      'WO_SUMMARY' as const,
      {
        byStatus: { open: 3, 'needs,<review>': 1 },
        byPriority: {},
        byTechnician: [
          { name: '<Crew>', assigned: 3, completed: 2, avgHours: 1.25 },
          { name: null, assigned: 1, completed: 0, avgHours: 'unknown' },
        ],
      },
      ['Work Orders by Status', '1.3h', 'No data available'],
    ],
    [
      'MAINTENANCE_COST' as const,
      {
        byEquipment: [
          { name: 'Pump', woCount: 2, totalCost: 100.5 },
          { name: 'Valve', woCount: 1, totalCost: 'invalid' },
          { name: 'Motor', woCount: 0, totalCost: null },
        ],
        byMonth: [{ month: 'July', cost: '250.25' }],
      },
      ['Cost by Equipment', 'July', '-'],
    ],
    [
      'INVENTORY_STATUS' as const,
      {
        topConsumed: [
          { name: 'A', consumed: 2, remaining: 11 },
          { name: 'B', consumed: 3, remaining: 1 },
          { name: 'C', consumed: 4, remaining: 0 },
        ],
        byCategory: [{ category: '<Filters>', count: 1, totalValue: 50 }],
      },
      ['badge-success', 'badge-warning', 'badge-danger'],
    ],
    [
      'SLA_PERFORMANCE' as const,
      {
        byFacility: [
          { name: 'A', total: 10, met: 10, compliance: 95 },
          { name: 'B', total: 10, met: 8, compliance: 80 },
          { name: 'C', total: 10, met: 1, compliance: 10 },
        ],
      },
      ['SLA Compliance by Facility', 'badge-success', 'badge-danger'],
    ],
    [
      'EQUIPMENT_HEALTH' as const,
      {
        topFailures: [
          { name: 'Pump', woCount: 4, lastFailure: '2026-07-01T00:00:00.000Z' },
          { name: 'Motor', woCount: 1, lastFailure: null },
        ],
      },
      ['Top Equipment Failures', 'Pump', '-'],
    ],
  ])('exports %s to PDF with report-specific behavior', async (reportType, data, expectedFragments) => {
    const result = await exportToPDF(report(reportType, data), { headerText: 'Explicit header' });

    expect(result).toEqual(Buffer.from('pdf'));
    const html = generatePDF.mock.calls[0][0] as string;
    for (const fragment of expectedFragments) {
      expect(html).toContain(fragment);
    }
    expect(html).not.toContain('<Crew>');
    expect(generatePDF).toHaveBeenCalledWith(html, expect.objectContaining({
      headerText: 'Explicit header',
    }));
  });

  it('uses a generated default PDF header and generic empty content for unknown report types', async () => {
    await exportToPDF(report('UNKNOWN' as ReportResult['reportType'], null, {}));

    expect(generatePDF).toHaveBeenCalledWith(
      expect.stringContaining('No detailed data available.'),
      expect.objectContaining({ headerText: expect.stringContaining('UNKNOWN Report') }),
    );
  });

  it('renders generic array/object sections and skips scalar or empty-array sections', async () => {
    await exportToPDF(report('UNKNOWN' as ReportResult['reportType'], {
      recent_items: [{ unsafeName: '<script>', value: null }],
      nestedStats: { good: 1, missing: null },
      emptyRows: [],
      scalar: 5,
    }));

    const html = generatePDF.mock.calls[0][0] as string;
    expect(html).toContain('Recent Items');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('Nested Stats');
    expect(html).toContain('<h3>Empty Rows</h3><p><em>No data available</em></p>');
    expect(html).not.toContain('<h3>Scalar</h3>');
  });

  it('exports CSV with BOM, quoting, nested values, arrays, and date filters', () => {
    const csv = exportToCSV(report('WO_SUMMARY', {
      rows: [
        {
          name: 'Pump, "Primary"\nDeck',
          nested: { value: 1 },
          none: null,
          tags: ['one', 'two'],
        },
      ],
      totals: { nested: { count: 2 }, date: new Date('2026-07-30T00:00:00.000Z') },
      scalar: 42,
      emptyRows: [],
    }));

    expect(csv.startsWith('\ufeff')).toBe(true);
    expect(csv).toContain('Facility ID,\"facility,1\"');
    expect(csv).toContain('Date From,2026-07-01T00:00:00.000Z');
    expect(csv).toContain('"Pump, ""Primary""\nDeck"');
    expect(csv).toContain('Nested Value');
    expect(csv).toContain('Nested Count,2');
    expect(csv).toContain('Tags');
    expect(csv).toContain('"one,two"');
  });

  it('exports reports without optional filters/data and serializes JSON faithfully', () => {
    const input = report('WO_SUMMARY', undefined);
    input.filters = { companyId: 'company-1' };
    input.summary = { zero: 0, falseFlag: false, missing: undefined };

    const csv = exportToCSV(input);
    expect(csv).not.toContain('Facility ID');
    expect(csv).toContain('Zero,0');
    expect(csv).toContain('Missing,');
    expect(exportToJSON(input)).toBe(JSON.stringify(input, null, 2));
  });
});
