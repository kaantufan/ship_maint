export const INVALID_LOCALIZED_VALUE = '—';

const FILE_SIZE_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'] as const;
const STRICT_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|([+-])(\d{2}):(\d{2}))$/;

function isStrictInstant(value: string): boolean {
  const match = STRICT_INSTANT.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offsetHour = match[8] === undefined ? 0 : Number(match[8]);
  const offsetMinute = match[9] === undefined ? 0 : Number(match[9]);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  return calendar.getUTCFullYear() === year
    && calendar.getUTCMonth() === month - 1
    && calendar.getUTCDate() === day
    && hour <= 23
    && minute <= 59
    && second <= 59
    && offsetHour <= 23
    && offsetMinute <= 59;
}

export function formatLocalizedNumber(
  value: number,
  locale: string,
  options?: Intl.NumberFormatOptions,
): string {
  if (!Number.isFinite(value) || value < 0 || Object.is(value, -0)) {
    return INVALID_LOCALIZED_VALUE;
  }
  try {
    return new Intl.NumberFormat(locale, options).format(value);
  } catch {
    return INVALID_LOCALIZED_VALUE;
  }
}

export function formatLocalizedDateTime(
  value: string | Date,
  locale: string,
  options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' },
): string {
  if (typeof value === 'string' && !isStrictInstant(value)) return INVALID_LOCALIZED_VALUE;
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(date.getTime())) return INVALID_LOCALIZED_VALUE;
  try {
    return new Intl.DateTimeFormat(locale, options).format(date);
  } catch {
    return INVALID_LOCALIZED_VALUE;
  }
}

export function formatLocalizedFileSize(bytes: number, locale: string): string {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || Object.is(bytes, -0)) {
    return INVALID_LOCALIZED_VALUE;
  }
  let unitIndex = 0;
  let value = bytes;
  while (value >= 1024 && unitIndex < FILE_SIZE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const formatted = formatLocalizedNumber(value, locale, {
    maximumFractionDigits: unitIndex === 0 ? 0 : 1,
  });
  if (formatted === INVALID_LOCALIZED_VALUE) return INVALID_LOCALIZED_VALUE;
  return `${formatted} ${FILE_SIZE_UNITS[unitIndex]}`;
}
