import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClientReportExportLimitError } from '../pages/Reports';
import { buildPrintDocument, exportFileName, isoDate, isoDateTime, openPrintDocument, saveCsv, toCsv } from './maintenanceExport';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('maintenance export', () => {
    it('writes a UTF-8 BOM, quotes every cell and neutralises spreadsheet formulas', () => {
        const csv = toCsv({
            title: 'Plan',
            columns: ['Equipment', 'Note', 'Count'],
            rows: [['=HYPERLINK("http://x")', 'say "hi";+cmd', 3], ['Şaft yatağı', null, undefined]],
        });
        expect(csv.charCodeAt(0)).toBe(0xfeff);
        const lines = csv.slice(1).split('\n');
        expect(lines[0]).toBe('"Equipment","Note","Count"');
        expect(lines[1]).toBe(`"'=HYPERLINK(""http://x"")","say ""hi"";'+cmd","3"`);
        expect(lines[2]).toBe('"Şaft yatağı","—","—"');
    });

    it('refuses an export past the size bound', () => {
        const huge = 'x'.repeat(1024 * 1024);
        expect(() => toCsv({ title: 'Plan', columns: ['a'], rows: Array.from({ length: 6 }, () => [huge]) }))
            .toThrow(ClientReportExportLimitError);
    });

    it('formats dates as ISO and names the file by date', () => {
        expect(isoDate('2026-03-04T12:00:00')).toBe('2026-03-04');
        expect(isoDate(null)).toBe('');
        expect(isoDateTime(new Date(2026, 2, 4, 7, 5))).toBe('2026-03-04 07:05');
        expect(isoDateTime(undefined)).toBe('');
        expect(exportFileName('maintenance-plan', new Date(2026, 10, 29))).toBe('maintenance-plan-2026-11-29.csv');
    });

    it('builds a print page with every value escaped and one section per item', () => {
        const html = buildPrintDocument({
            title: 'History <b>',
            subtitle: 'MV "One"',
            sections: [
                { heading: '<script>x</script>', meta: 'Interval: 90 d', table: { title: 't', columns: ['Date', '<i>'], rows: [['2026-01-01', null], ['', '<img src=x onerror=1>']] } },
                { heading: '', table: { title: 't', columns: ['A'], rows: [] } },
            ],
        }, new Date(2026, 0, 2, 3, 4));
        expect(html).toContain('<title>History &lt;b&gt;</title>');
        expect(html).toContain('<h2>&lt;script&gt;x&lt;/script&gt;</h2>');
        expect(html).toContain('<th scope="col">&lt;i&gt;</th>');
        expect(html).toContain('<td>&lt;img src=x onerror=1&gt;</td>');
        expect(html).toContain('<td>—</td>');
        expect(html).toContain('MV &quot;One&quot; · 2026-01-02 03:04');
        expect(html).toContain('@media print');
        expect(html).not.toContain('<script>');
        expect(html.match(/<section>/g)).toHaveLength(2);
    });

    it('opens the print popup, or reports that it was blocked', () => {
        const write = vi.fn();
        const close = vi.fn();
        const open = vi.spyOn(window, 'open').mockReturnValueOnce({ document: { write, close } } as unknown as Window).mockReturnValueOnce(null);
        expect(openPrintDocument({ title: 'T', subtitle: '', sections: [] })).toBe(true);
        expect(write).toHaveBeenCalledWith(expect.stringContaining('<h1>T</h1>'));
        expect(close).toHaveBeenCalled();
        expect(openPrintDocument({ title: 'T', subtitle: '', sections: [] })).toBe(false);
        expect(open).toHaveBeenCalledTimes(2);
    });

    it('saves the CSV as a UTF-8 text/csv download', () => {
        const createObjectURL = vi.fn(() => 'blob:csv');
        const revokeObjectURL = vi.fn();
        Object.assign(URL, { createObjectURL, revokeObjectURL });
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
        saveCsv('plan.csv', 'a,b');
        const blob = (createObjectURL.mock.calls[0] as unknown as [Blob])[0];
        expect(blob.type).toBe('text/csv;charset=utf-8');
        expect(click).toHaveBeenCalled();
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:csv');
    });
});
