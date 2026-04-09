import { ReportResult } from './reportEngine';

/**
 * Export a report result as a CSV string (UTF-8 BOM included).
 */
export function exportToCSV(report: ReportResult): string {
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

  return BOM + lines.join('\r\n');
}

/**
 * Export a report result as a formatted JSON string.
 */
export function exportToJSON(report: ReportResult): string {
  return JSON.stringify(report, null, 2);
}

// ─── Helpers ────────────────────────────────────────────────────────────

function escapeCSV(value: string): string {
  if (value.includes(',') || value.includes('"') || value.includes('\n') || value.includes('\r')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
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
