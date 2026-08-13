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
