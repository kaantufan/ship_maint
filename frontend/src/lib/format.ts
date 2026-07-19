import i18n from '../i18n';

/**
 * format (V7.6) — locale-aware number/currency/file-size formatting.
 * Single source so UI never hardcodes 'en-US', '$' prefixes or 'B/KB/MB'
 * strings. Uses the active i18n language for Intl formatting.
 */
function activeLocale(): string {
    return i18n.language || 'en';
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

export function formatDateTime(value: string | Date): string {
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) return '—';
    return new Intl.DateTimeFormat(activeLocale(), {
        dateStyle: 'medium',
        timeStyle: 'short',
    }).format(date);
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
