import { ReportResult } from './reportEngine';
import { generatePDF, buildReportHtml, PDFOptions } from './pdfGenerator';

export const MAX_EXPORT_BYTES = 5 * 1024 * 1024;
export const MAX_EXPORT_ROWS = 10_000;
export const MAX_EXPORT_CELLS = 100_000;

/**
 * Number/date formatting for PDF exports. The Company model has no locale or currency field yet,
 * so every tenant gets the defaults below (the historical output: tr-TR dates/numbers, TRY amounts).
 * Once the Company gains those fields, routes/reports.ts only needs to pass them here (FUN-I18N-04).
 */
export interface ReportFormatOptions {
  locale?: string;
  /** ISO 4217 code. */
  currency?: string;
}
type ReportFormat = Required<ReportFormatOptions>;

const DEFAULT_REPORT_LOCALE = 'tr-TR';
const DEFAULT_REPORT_CURRENCY = 'TRY';

/** Fall back to the defaults when a locale/currency is not valid (Intl would throw). */
function resolveFormat(options: ReportFormatOptions): ReportFormat {
  let locale = DEFAULT_REPORT_LOCALE;
  let currency = DEFAULT_REPORT_CURRENCY;
  try {
    if (options.locale) locale = Intl.getCanonicalLocales(options.locale)[0];
  } catch { /* keep default */ }
  try {
    if (options.currency) {
      new Intl.NumberFormat(locale, { style: 'currency', currency: options.currency });
      currency = options.currency;
    }
  } catch { /* keep default */ }
  return { locale, currency };
}

export class ReportExportLimitError extends Error {
  readonly code = 'REPORT_EXPORT_TOO_LARGE';

  constructor(message = 'Report export exceeds the supported size boundary') {
    super(message);
    this.name = 'ReportExportLimitError';
  }
}

function assertBoundedReport(report: ReportResult): void {
  let bytes = 0;
  let rows = 0;
  let cells = 0;
  const seen = new Set<unknown>();

  const visit = (value: unknown, depth: number): void => {
    if (depth > 12) throw new ReportExportLimitError('Report export nesting is too deep');
    if (value === null || value === undefined) {
      bytes += 4;
    } else if (typeof value === 'string') {
      bytes += Buffer.byteLength(value, 'utf8');
    } else if (typeof value === 'number' || typeof value === 'boolean' || value instanceof Date) {
      bytes += Buffer.byteLength(String(value), 'utf8');
    } else if (typeof value === 'object') {
      if (seen.has(value)) throw new ReportExportLimitError('Report export contains a cycle');
      seen.add(value);
      if (Array.isArray(value)) {
        rows += value.length;
        for (const item of value) visit(item, depth + 1);
      } else {
        const entries = Object.entries(value);
        cells += entries.length;
        for (const [key, item] of entries) {
          bytes += Buffer.byteLength(key, 'utf8');
          visit(item, depth + 1);
        }
      }
      seen.delete(value);
    }

    if (bytes > MAX_EXPORT_BYTES || rows > MAX_EXPORT_ROWS || cells > MAX_EXPORT_CELLS) {
      throw new ReportExportLimitError();
    }
  };

  visit(report, 0);
}

function assertBoundedOutput(value: string | Buffer): void {
  const bytes = typeof value === 'string' ? Buffer.byteLength(value, 'utf8') : value.length;
  if (bytes > MAX_EXPORT_BYTES) throw new ReportExportLimitError();
}

/**
 * Export a report result as a PDF Buffer.
 */
export async function exportToPDF(
  report: ReportResult,
  options: PDFOptions & ReportFormatOptions = {}
): Promise<Buffer> {
  assertBoundedReport(report);
  const { locale, currency, ...pdfOptions } = options;
  const fmt = resolveFormat({ locale, currency });
  const htmlContent = buildReportHtml({
    title: report.title,
    summary: report.summary,
    content: buildReportContent(report, fmt),
  });

  assertBoundedOutput(htmlContent);
  const result = await generatePDF(htmlContent, {
    ...pdfOptions,
    headerText: options.headerText || `${report.reportType} Report • ${new Date().toLocaleDateString(fmt.locale)}`,
  });
  assertBoundedOutput(result);
  return result;
}

/**
 * Build report-specific HTML content based on report type.
 */
function buildReportContent(report: ReportResult, fmt: ReportFormat): string {
  switch (report.reportType) {
    case 'WO_SUMMARY':
      return buildWOSummaryContent(report, fmt);
    case 'MAINTENANCE_COST':
      return buildMaintenanceCostContent(report, fmt);
    case 'INVENTORY_STATUS':
      return buildInventoryStatusContent(report, fmt);
    case 'SLA_PERFORMANCE':
      return buildSLAPerformanceContent(report, fmt);
    case 'EQUIPMENT_HEALTH':
      return buildEquipmentHealthContent(report, fmt);
    default:
      return buildGenericContent(report);
  }
}

// ─── WO Summary Content ───────────────────────────────────────────────────

function buildWOSummaryContent(report: ReportResult, fmt: ReportFormat): string {
  const { byStatus, byPriority, byTechnician } = report.data || {};

  return `
    ${buildMetricsGrid(report.summary, fmt)}

    <h3>Work Orders by Status</h3>
    ${buildKeyValueTable(byStatus, 'Status', 'Count', (v) => String(v))}

    <h3>Work Orders by Priority</h3>
    ${buildKeyValueTable(byPriority, 'Priority', 'Count', (v) => String(v))}

    <h3>Performance by Technician</h3>
    ${buildTable(
      byTechnician || [],
      ['name', 'assigned', 'completed', 'avgHours'],
      ['Technician', 'Assigned', 'Completed', 'Avg. Hours'],
      {
        avgHours: (v) => typeof v === 'number' ? `${v.toFixed(1)}h` : '-',
      }
    )}
  `;
}

// ─── Maintenance Cost Content ───────────────────────────────────────────────

function buildMaintenanceCostContent(report: ReportResult, fmt: ReportFormat): string {
  const { byEquipment, byMonth } = report.data || {};

  return `
    ${buildMetricsGrid(report.summary, fmt)}

    <h3>Cost by Equipment</h3>
    ${buildTable(
      byEquipment || [],
      ['name', 'woCount', 'totalCost'],
      ['Equipment', 'WO Count', 'Total Cost'],
      {
        totalCost: (v) => formatCurrency(v, fmt),
      }
    )}

    <h3>Cost by Month</h3>
    ${buildTable(
      byMonth || [],
      ['month', 'cost'],
      ['Month', 'Cost'],
      {
        cost: (v) => formatCurrency(v, fmt),
      }
    )}
  `;
}

// ─── Inventory Status Content ─────────────────────────────────────────────

function buildInventoryStatusContent(report: ReportResult, fmt: ReportFormat): string {
  const { topConsumed, byCategory } = report.data || {};

  return `
    ${buildMetricsGrid(report.summary, fmt)}

    <h3>Top Consumed Items</h3>
    ${buildTable(
      topConsumed || [],
      ['name', 'consumed', 'remaining'],
      ['Item Name', 'Consumed', 'Remaining'],
      {
        remaining: (v) => renderBadge(v, v > 10 ? 'success' : v > 0 ? 'warning' : 'danger'),
      }
    )}

    <h3>Items by Category</h3>
    ${buildTable(
      byCategory || [],
      ['category', 'count', 'totalValue'],
      ['Category', 'Count', 'Total Stock'],
    )}
  `;
}

// ─── SLA Performance Content ──────────────────────────────────────────────

function buildSLAPerformanceContent(report: ReportResult, fmt: ReportFormat): string {
  const { byFacility } = report.data || {};

  return `
    ${buildMetricsGrid(report.summary, fmt)}

    <h3>SLA Compliance by Facility</h3>
    ${buildTable(
      byFacility || [],
      ['name', 'total', 'met', 'compliance'],
      ['Facility', 'Total Tracked', 'Met SLA', 'Compliance %'],
      {
        compliance: (v) => renderBadge(`${v}%`, v >= 95 ? 'success' : v >= 80 ? 'warning' : 'danger'),
      }
    )}
  `;
}

// ─── Equipment Health Content ────────────────────────────────────────────

function buildEquipmentHealthContent(report: ReportResult, fmt: ReportFormat): string {
  const { topFailures } = report.data || {};

  return `
    ${buildMetricsGrid(report.summary, fmt)}

    <h3>Top Equipment Failures</h3>
    ${buildTable(
      topFailures || [],
      ['name', 'woCount', 'lastFailure'],
      ['Equipment', 'Failure Count', 'Last Failure'],
      {
        lastFailure: (v) => v ? new Date(v).toLocaleDateString(fmt.locale) : '-',
      }
    )}
  `;
}

// ─── Generic Content ──────────────────────────────────────────────────────

function buildGenericContent(report: ReportResult): string {
  const data = report.data || {};
  let html = '';

  for (const [sectionName, sectionData] of Object.entries(data)) {
    if (Array.isArray(sectionData) && sectionData.length > 0) {
      html += `<h3>${toTitleCase(sectionName)}</h3>`;
      const keys = Object.keys(sectionData[0]);
      html += buildTable(sectionData, keys, keys.map(toTitleCase));
    } else if (typeof sectionData === 'object' && sectionData !== null) {
      html += `<h3>${toTitleCase(sectionName)}</h3>`;
      html += buildKeyValueTable(sectionData, 'Key', 'Value', (v) => String(v ?? '-'));
    }
  }

  return html || '<p>No detailed data available.</p>';
}

// ─── Helper Components ────────────────────────────────────────────────────

function buildMetricsGrid(summary: Record<string, unknown>, fmt: ReportFormat): string {
  const metrics = Object.entries(summary).slice(0, 6);

  return `
    <div class="metrics-grid">
      ${metrics.map(([key, value]) => `
        <div class="metric-card">
          <div class="metric-value">${escapeHtml(formatMetric(value, fmt))}</div>
          <div class="metric-label">${escapeHtml(toTitleCase(key))}</div>
        </div>
      `).join('')}
    </div>
  `;
}

function buildTable(
  rows: any[],
  keys: string[],
  headers: string[],
  formatters: Record<string, (v: any) => string> = {}
): string {
  if (!rows || rows.length === 0) {
    return '<p><em>No data available</em></p>';
  }

  return `
    <table>
      <thead>
        <tr>${headers.map(h => `<th>${escapeHtml(h)}</th>`).join('')}</tr>
      </thead>
      <tbody>
        ${rows.map(row => `
          <tr>${keys.map(k => `<td>${formatters[k] ? formatters[k](row[k]) : escapeHtml(String(row[k] ?? '-'))}</td>`).join('')}</tr>
        `).join('')}
      </tbody>
    </table>
  `;
}

function buildKeyValueTable(
  obj: Record<string, any>,
  keyHeader: string,
  valueHeader: string,
  valueFormatter: (v: any) => string
): string {
  const entries = Object.entries(obj || {});
  if (entries.length === 0) {
    return '<p><em>No data available</em></p>';
  }

  return `
    <table>
      <thead>
        <tr>
          <th>${escapeHtml(keyHeader)}</th>
          <th>${escapeHtml(valueHeader)}</th>
        </tr>
      </thead>
      <tbody>
        ${entries.map(([k, v]) => `
          <tr>
            <td>${escapeHtml(toTitleCase(k))}</td>
            <td>${valueFormatter(v)}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  `;
}

function renderBadge(value: any, type: 'success' | 'warning' | 'danger' | 'info'): string {
  return `<span class="badge badge-${type}">${escapeHtml(String(value))}</span>`;
}

function formatCurrency(value: unknown, fmt: ReportFormat): string {
  if (value === null || value === undefined) return '-';
  const num = typeof value === 'string' ? parseFloat(value) : Number(value);
  if (isNaN(num)) return '-';
  return new Intl.NumberFormat(fmt.locale, { style: 'currency', currency: fmt.currency }).format(num);
}

function formatMetric(value: unknown, fmt: ReportFormat): string {
  if (value === null || value === undefined) return '-';
  if (typeof value === 'number') {
    if (Number.isInteger(value)) return value.toLocaleString(fmt.locale);
    return value.toFixed(2);
  }
  return String(value);
}

/**
 * Export a report result as a CSV string (UTF-8 BOM included).
 */
export function exportToCSV(report: ReportResult): string {
  assertBoundedReport(report);
  const BOM = '\ufeff';
  const lines: string[] = [];

  // Header section
  lines.push(`Report,${escapeCSV(report.title)}`);
  lines.push(`Type,${escapeCSV(report.reportType)}`);
  lines.push(`Generated At,${escapeCSV(report.generatedAt.toISOString())}`);
  if (report.filters.facilityId) lines.push(`Facility ID,${escapeCSV(report.filters.facilityId)}`);
  if (report.filters.dateFrom) lines.push(`Date From,${escapeCSV(report.filters.dateFrom.toISOString())}`);
  if (report.filters.dateTo) lines.push(`Date To,${escapeCSV(report.filters.dateTo.toISOString())}`);
  lines.push('');

  // Summary section
  lines.push('Summary');
  const summaryEntries = flattenObject(report.summary);
  for (const [key, value] of summaryEntries) {
    lines.push(`${escapeCSV(toTitleCase(key))},${escapeCSV(String(value ?? ''))}`);
  }
  lines.push('');

  // Data sections
  const dataObj = report.data;
  if (dataObj && typeof dataObj === 'object') {
    for (const [sectionName, sectionData] of Object.entries(dataObj)) {
      lines.push(toTitleCase(sectionName));

      if (Array.isArray(sectionData) && sectionData.length > 0) {
        // Array of objects — render as table
        const flatRows = sectionData.map(row => flattenObject(row));
        const headers = flatRows[0].map(([key]) => key);
        lines.push(headers.map(h => escapeCSV(toTitleCase(h))).join(','));
        for (const row of flatRows) {
          lines.push(row.map(([, v]) => escapeCSV(String(v ?? ''))).join(','));
        }
      } else if (sectionData && typeof sectionData === 'object' && !Array.isArray(sectionData)) {
        // Key-value object
        const entries = flattenObject(sectionData as Record<string, any>);
        for (const [key, value] of entries) {
          lines.push(`${escapeCSV(toTitleCase(key))},${escapeCSV(String(value ?? ''))}`);
        }
      }

      lines.push('');
    }
  }

  const result = BOM + lines.join('\r\n');
  assertBoundedOutput(result);
  return result;
}

/**
 * Export a report result as a formatted JSON string.
 */
export function exportToJSON(report: ReportResult): string {
  assertBoundedReport(report);
  const result = JSON.stringify(report, null, 2);
  assertBoundedOutput(result);
  return result;
}

// ─── Helpers ────────────────────────────────────────────────────────────

function escapeCSV(value: string): string {
  // A `;`-locale Excel splits this comma file at `;` (and paste at tabs), reads a quote there as the start of a
  // field and a line break as a new row: a trigger after any of them starts a cell, so it gets the apostrophe.
  const neutralized = value.replace(/(^|[;\t\r\n"])(?=[=+\-@\t\r])/g, "$1'");
  if (neutralized.includes(',') || neutralized.includes('"') || neutralized.includes('\n') || neutralized.includes('\r')) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

function toTitleCase(str: string): string {
  // Convert camelCase or snake_case to Title Case
  return str
    .replace(/([A-Z])/g, ' $1')
    .replace(/_/g, ' ')
    .replace(/\./g, ' ')
    .replace(/^\s+/, '')
    .replace(/\b\w/g, c => c.toUpperCase())
    .trim();
}

/**
 * Flatten an object into [key, value] pairs.
 * Nested objects get dot-separated keys.
 */
function flattenObject(obj: any, prefix = ''): [string, any][] {
  const entries: [string, any][] = [];

  if (obj === null || obj === undefined) return entries;

  if (Array.isArray(obj)) {
    // For arrays inside flattenObject, treat the item as a single row
    const item = obj;
    if (item.length > 0 && typeof item[0] === 'object') {
      // It's an array of objects, handled elsewhere
      return Object.entries(item[0]).map(([k, v]) => [prefix ? `${prefix}.${k}` : k, v]);
    }
    return [[prefix, obj.join('; ')]];
  }

  for (const [key, value] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
      entries.push(...flattenObject(value, fullKey));
    } else {
      entries.push([fullKey, value]);
    }
  }

  return entries;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
