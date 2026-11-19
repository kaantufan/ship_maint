import { format } from 'date-fns';
import i18n from 'i18next';
import { getDateLocale } from './dateLocale';

/**
 * format (V7.6) — locale-aware number/currency/file-size formatting.
 * Single source so UI never hardcodes 'en-US', '$' prefixes or 'B/KB/MB'
 * strings. Uses the active i18n language for Intl formatting.
 */
function activeLocale(): string {
    return i18n.language || 'en';
}

/** Case-fold for search/compare in the UI language (Turkish "I"/"İ" differ from the default fold). */
export function lowerCase(value: string): string {
    return value.toLocaleLowerCase(activeLocale());
}

/**
 * Case-fold for search matching: same locale on both sides, then collapse Turkish dotted/dotless I
 * so typing "iso" finds "ISO 9001" and "ist" finds "İstanbul". Use lowerCase for display text only.
 */
export function foldForSearch(value: string): string {
    return lowerCase(value).replace(/\u0131/g, 'i').replace(/\u0307/g, '');
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
    return new Intl.NumberFormat(activeLocale(), options).format(value);
}

/** Currency defaults to USD (platform pricing currency); pass e.g. 'TRY' to override. */
export function formatCurrency(value: number, currency: string = 'USD'): string {
    return new Intl.NumberFormat(activeLocale(), {
        style: 'currency',
        currency,
        maximumFractionDigits: 2,
    }).format(value);
}

export function formatPercent(value: number, fractionDigits: number = 0): string {
    return new Intl.NumberFormat(activeLocale(), {
        style: 'percent',
        maximumFractionDigits: fractionDigits,
    }).format(value / 100);
}

function toValidDate(value: string | Date | null | undefined): Date | null {
    if (value === null || value === undefined || value === '') return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
}

/** The one UI date format: "19 Nov 2026" (month name localized; never an ambiguous MM/DD). */
export function formatDate(value: string | Date | null | undefined): string {
    const date = toValidDate(value);
    return date ? format(date, 'dd MMM yyyy', { locale: getDateLocale() }) : '—';
}

/** Date plus 24-hour time: "19 Nov 2026, 19:44". */
export function formatDateTime(value: string | Date | null | undefined): string {
    const date = toValidDate(value);
    return date ? format(date, 'dd MMM yyyy, HH:mm', { locale: getDateLocale() }) : '—';
}

const FILE_SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

export function formatFileSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) return '—';
    let i = 0;
    let v = bytes;
    while (v >= 1024 && i < FILE_SIZE_UNITS.length - 1) {
        v /= 1024;
        i++;
    }
    return `${formatNumber(v, { maximumFractionDigits: i === 0 ? 0 : 1 })} ${FILE_SIZE_UNITS[i]}`;
}
