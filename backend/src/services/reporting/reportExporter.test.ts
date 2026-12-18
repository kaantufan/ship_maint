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

  it.each([
    ['x;=HYPERLINK("https://attacker.test","click")', `"x;'=HYPERLINK(""https://attacker.test"",""click"")"`],
    ['a;+1;-2\t@x', "a;'+1;'-2\t'@x"],
    ['a;\t=x', "a;'\t'=x"],
    ['x;"=1+1;', `"x;""'=1+1;"`],
    ['abc\n=1+1;', `"abc\n'=1+1;"`],
    ['x;\n=1+1', `"x;\n'=1+1"`],
  ])('neutralizes a formula trigger after a ; or tab inside the cell: %j', (value, expected) => {
    // A quoted cell may span lines, so look for it in the whole file.
    expect(exportToCSV(report([value]))).toContain(expected);
  });

  it('keeps plain negative numbers and inner minus signs as they were', () => {
    const lines = exportToCSV(report(['-5', '2026-11-29', 'a-b; c', '+90 212 555 00 00'])).split(/\r?\n/);
    expect(lines).toEqual(expect.arrayContaining(["'-5", '2026-11-29', 'a-b; c', "'+90 212 555 00 00"]));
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

describe('report PDF formatting: tr-TR / TRY default, overridable (FUN-I18N-04)', () => {
  const costReport = (): ReportResult => ({
    reportType: 'MAINTENANCE_COST' as const,
    title: 'Cost',
    generatedAt: new Date('2026-08-12T10:00:00.000Z'),
    filters: { companyId: 'company-1' },
    summary: { workOrders: 12345 },
    data: {
      byEquipment: [{ name: 'Pump', woCount: 2, totalCost: 1234.5 }],
      byMonth: [{ month: '2026-08', cost: 99 }],
      topFailures: [{ name: 'Pump', woCount: 2, lastFailure: '2026-08-12T10:00:00.000Z' }],
    },
  });
  const failureReport = (): ReportResult => ({ ...costReport(), reportType: 'EQUIPMENT_HEALTH' as const });
  const rendered = async (report: ReportResult, options?: Parameters<typeof exportToPDF>[1]) => {
    generatePDF.mockReset();
    generatePDF.mockResolvedValue(Buffer.from('pdf'));
    await exportToPDF(report, options);
    return generatePDF.mock.calls[0] as [string, { headerText?: string; locale?: string; currency?: string }];
  };

  it('default output is identical to the pre-ab4e1779 output (tr-TR, TRY)', async () => {
    const [html, options] = await rendered(costReport());
    expect(html).toContain('₺1.234,50'); // cost by equipment
    expect(html).toContain('₺99,00'); // cost by month
    expect(html).toContain('12.345'); // integer metric, tr-TR grouping
    expect(options.headerText).toBe(`MAINTENANCE_COST Report • ${new Date().toLocaleDateString('tr-TR')}`);

    const [health] = await rendered(failureReport());
    expect(health).toContain('12.08.2026'); // last failure, dd.mm.yyyy
  });

  it('explicit en-US / USD gives English formatting and is not forwarded to the PDF renderer', async () => {
    const [html, options] = await rendered(costReport(), { locale: 'en-US', currency: 'USD' });
    expect(html).toContain('$1,234.50');
    expect(html).toContain('$99.00');
    expect(html).toContain('12,345');
    expect(html).not.toMatch(/₺|TRY/);
    expect(options.headerText).toContain(new Date().toLocaleDateString('en-US'));
    expect(options).not.toHaveProperty('locale');
    expect(options).not.toHaveProperty('currency');

    const [health] = await rendered(failureReport(), { locale: 'en-US', currency: 'USD' });
    expect(health).toContain('8/12/2026');
  });

  it('falls back to the tr-TR / TRY default for an invalid locale or currency instead of throwing', async () => {
    const [html] = await rendered(costReport(), { locale: 'not a locale', currency: 'EURO??' });
    expect(html).toContain('₺1.234,50');
  });
});
