import { describe, expect, it, vi } from 'vitest';
import type { ReportResult } from './reportEngine';

const { generatePDF } = vi.hoisted(() => ({ generatePDF: vi.fn() }));

vi.mock('./pdfGenerator', () => ({
  buildReportHtml: vi.fn(({ content }: { content: string }) => `<html>${content}</html>`),
  generatePDF,
}));

import {
  MAX_EXPORT_BYTES,
  ReportExportLimitError,
  exportToCSV,
  exportToJSON,
  exportToPDF,
} from './reportExporter';

function report(values: unknown[]) {
  const result: ReportResult = {
    reportType: 'WO_SUMMARY' as const,
    title: '=HYPERLINK("https://attacker.test")',
    generatedAt: new Date('2026-08-12T10:00:00.000Z'),
    filters: { companyId: 'company-1', facilityId: '+SUM(A1:A2)' },
    summary: { owner: '@external', safe: 'plain' },
    data: { rows: values.map((value) => ({ value })) },
  };
  return result;
}

describe('report export security boundaries', () => {
  it.each(['=', '+', '-', '@', '\t', '\r'])('neutralizes CSV formulas beginning with %j', (prefix) => {
    const csv = exportToCSV(report([`${prefix}cmd|calc`, ' safe']));

    expect(csv).toContain(`'${prefix}cmd|calc`);
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain("'+SUM(A1:A2)");
    expect(csv).toContain("'@external");
    if (prefix !== '\t' && prefix !== '\r') {
      expect(csv).not.toMatch(new RegExp(`(?:^|[,\\r\\n])${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    }
  });

  it('rejects oversized CSV and JSON before returning an unbounded response', () => {
    const oversized = report(['x'.repeat(MAX_EXPORT_BYTES)]);

    expect(() => exportToCSV(oversized)).toThrow(ReportExportLimitError);
    expect(() => exportToJSON(oversized)).toThrow(ReportExportLimitError);
  });

  it('rejects oversized PDF source before launching Chromium', async () => {
    generatePDF.mockResolvedValue(Buffer.from('pdf'));

    await expect(exportToPDF(report(['x'.repeat(MAX_EXPORT_BYTES)]))).rejects.toThrow(
      ReportExportLimitError,
    );
    expect(generatePDF).not.toHaveBeenCalled();
  });

  it('escapes report-controlled values before Chromium receives HTML', async () => {
    generatePDF.mockResolvedValue(Buffer.from('pdf'));
    const hostile = report(['safe']);
    hostile.summary = { owner: '<img src=x onerror=alert(1)>' };

    await exportToPDF(hostile);

    const html = generatePDF.mock.calls[0][0] as string;
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});

describe('report PDF formatting is not hard-coded to tr-TR / TRY (FUN-I18N-04)', () => {
  const costReport = (): ReportResult => ({
    reportType: 'MAINTENANCE_COST' as const,
    title: 'Cost',
    generatedAt: new Date('2026-08-12T10:00:00.000Z'),
    filters: { companyId: 'company-1' },
    summary: { workOrders: 1234 },
    data: {
      byEquipment: [{ name: 'Pump', woCount: 2, totalCost: 1234.5 }],
      byMonth: [{ month: '2026-08', cost: 99 }],
      topFailures: [{ name: 'Pump', woCount: 2, lastFailure: '2026-08-12T10:00:00.000Z' }],
    },
  });
  const renderedHtml = async (options?: Parameters<typeof exportToPDF>[1]) => {
    generatePDF.mockReset();
    generatePDF.mockResolvedValue(Buffer.from('pdf'));
    await exportToPDF(costReport(), options);
    return generatePDF.mock.calls[0] as [string, { headerText?: string; locale?: string; currency?: string }];
  };

  it('defaults to a neutral locale and shows no currency symbol the tenant never configured', async () => {
    const [html, options] = await renderedHtml();
    expect(html).toContain('1,234.50');
    expect(html).toContain('99.00');
    expect(html).toContain('1,234'); // integer metric, en-US grouping
    expect(html).not.toMatch(/₺|TRY/);
    expect(options.headerText).toContain(new Date().toLocaleDateString('en-US'));
  });

  it('uses the locale and currency it is given', async () => {
    const [html, options] = await renderedHtml({ locale: 'de-DE', currency: 'EUR' });
    expect(html).toMatch(/1\.234,50\s€/);
    expect(html).toContain('1.234'); // metric grouped the German way
    expect(options.headerText).toContain(new Date().toLocaleDateString('de-DE'));
    // formatting options are not forwarded to the PDF renderer
    expect(options).not.toHaveProperty('locale');
    expect(options).not.toHaveProperty('currency');
  });

  it('falls back to the neutral default for an invalid locale or currency instead of throwing', async () => {
    const [html] = await renderedHtml({ locale: 'not a locale', currency: 'EURO??' });
    expect(html).toContain('1,234.50');
  });
});

