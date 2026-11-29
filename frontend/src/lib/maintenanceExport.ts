import { format } from 'date-fns';
import { serializeGeneratedReport } from '../pages/Reports';
import { escapeHtml } from './qrPrintDocument';

/**
 * CSV and print output for the maintenance plan and equipment history. CSV cells go through the
 * Reports page serializer (formula-injection neutralised, 5 MB bound); print is a popup document
 * like the QR sheets, every value HTML-escaped, with no inline script or handler (CSP).
 */
export type ExportCell = string | number | null | undefined;
export interface ExportTable {
    title: string;
    columns: string[];
    rows: ExportCell[][];
    /** Said in the file itself when rows were left out (first CSV row, print subtitle). */
    notice?: string;
}

/**
 * The day to show for a due, last-maintenance or performed date. A date picked without a time is
 * stored at exactly 00:00:00.000 UTC: show that calendar day in every zone (local formatting would
 * give the day before west of UTC). Anything else is a real instant (a completed work order's time,
 * copied on approval): show its local day, as the rest of the app does.
 */
export function calendarDay(value: string | Date): Date {
    const date = new Date(value);
    const pickedDay = date.getUTCHours() === 0 && date.getUTCMinutes() === 0 && date.getUTCSeconds() === 0 && date.getUTCMilliseconds() === 0;
    return pickedDay ? new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) : date;
}

/** Calendar date in ISO form (yyyy-MM-dd): unambiguous in every locale and spreadsheet. */
export const isoDate = (value: string | Date | null | undefined) => (value ? format(calendarDay(value), 'yyyy-MM-dd') : '');
export const isoDateTime = (value: string | Date | null | undefined) => (value ? format(new Date(value), 'yyyy-MM-dd HH:mm') : '');

export const exportFileName = (base: string, now = new Date()) => `${base}-${format(now, 'yyyy-MM-dd')}.csv`;

/** UTF-8 CSV with BOM (so Excel reads non-ASCII names). Throws ClientReportExportLimitError past 5 MB. */
export function toCsv(table: ExportTable): string {
    const rows = table.rows.map((cells) => Object.fromEntries(table.columns.map((column, index) => [column, cells[index] ?? null])));
    const serialize = (columns: string[], body: Record<string, unknown>[]) => serializeGeneratedReport({ title: table.title, summary: {}, reportData: null, metrics: [], rows: body, columns }, 'csv');
    // The header line of a one-column table is the escaped notice on its own.
    const notice = table.notice ? `${serialize([table.notice], []).split('\n')[0]}\n` : '';
    return '\uFEFF' + notice + serialize(table.columns, rows);
}

export function saveCsv(fileName: string, csv: string): void {
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
}

export interface PrintSection {
    heading: string;
    meta?: string;
    table: ExportTable;
}

export function buildPrintDocument(input: { title: string; subtitle: string; sections: PrintSection[] }, now = new Date()): string {
    const cell = (value: ExportCell) => escapeHtml(value === null || value === undefined || value === '' ? '—' : value);
    const sections = input.sections.map((section) => `
        <section>
            ${section.heading ? `<h2>${escapeHtml(section.heading)}</h2>` : ''}
            ${section.meta ? `<p class="meta">${escapeHtml(section.meta)}</p>` : ''}
            <table>
                <thead><tr>${section.table.columns.map((column) => `<th scope="col">${escapeHtml(column)}</th>`).join('')}</tr></thead>
                <tbody>${section.table.rows.map((row) => `<tr>${row.map((value) => `<td>${cell(value)}</td>`).join('')}</tr>`).join('')}</tbody>
            </table>
        </section>`).join('');
    return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>${escapeHtml(input.title)}</title>
<style>
    @page { size: A4 landscape; margin: 12mm; }
    body { font-family: Arial, sans-serif; font-size: 10px; color: #111; margin: 0; }
    h1 { font-size: 16px; margin: 0 0 2px; }
    h2 { font-size: 13px; margin: 14px 0 2px; }
    .meta { color: #555; margin: 0 0 6px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { border: 1px solid #bbb; padding: 3px 4px; text-align: left; vertical-align: top; }
    th { background: #eee; }
    tr, h2 { page-break-inside: avoid; }
    section + section { page-break-before: always; }
    @media print { thead { display: table-header-group; } }
</style>
</head>
<body>
<h1>${escapeHtml(input.title)}</h1>
<p class="meta">${escapeHtml(input.subtitle)} · ${escapeHtml(format(now, 'yyyy-MM-dd HH:mm'))}</p>
${sections}
</body>
</html>`;
}

/** Opens the print popup; false when the browser blocked it. */
export function openPrintDocument(input: { title: string; subtitle: string; sections: PrintSection[] }): boolean {
    const printWindow = window.open('', '_blank');
    if (!printWindow) return false;
    printWindow.document.write(buildPrintDocument(input));
    printWindow.document.close();
    // From the opener: the app's Content-Security-Policy blocks inline handlers in the popup.
    printWindow.focus();
    printWindow.print();
    return true;
}
