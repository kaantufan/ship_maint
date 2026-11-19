import { MobileApiError, MobileProtocolError, MobileTransportError } from '@/api/client';
import {
  INVALID_LOCALIZED_VALUE,
  formatLocalizedDateTime,
  formatLocalizedFileSize,
  formatLocalizedNumber,
  formatMeterHours,
  formatOverdueDays,
} from '@/presentation/localizedFormatters';
import { isGroupedMeterInput, isValidMeterInput } from '@/features/work-execution';
import {
  MAX_RETRY_AFTER_SECONDS,
  normalizeRetryAfter,
  resolveCriticalScreenIssue,
} from '@/presentation/criticalScreenStates';

describe('localized formatters', () => {
  test.each([
    ['en-US', '1,234.5'],
    ['tr-TR', '1.234,5'],
    ['ar', new Intl.NumberFormat('ar').format(1234.5)],
  ])('formats finite non-negative numbers for %s', (locale, expected) => {
    expect(formatLocalizedNumber(1234.5, locale)).toBe(expected);
  });

  test.each([-1, -0, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'fails closed for the invalid number %s',
    (value) => expect(formatLocalizedNumber(value, 'en-US')).toBe(INVALID_LOCALIZED_VALUE),
  );

  test('formats strict instants without leaking raw ISO values', () => {
    const instant = '2026-08-27T10:20:00.000Z';
    for (const locale of ['en-US', 'tr-TR', 'ar']) {
      const expected = new Intl.DateTimeFormat(locale, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(instant));
      const formatted = formatLocalizedDateTime(instant, locale);
      expect(formatted).toBe(expected);
      expect(formatted).not.toContain(instant);
    }
  });

  test.each(['invalid', '2026-08-27', '2026-08-27T10:20:00', '']) (
    'fails closed for ambiguous or invalid date input %j',
    (value) => expect(formatLocalizedDateTime(value, 'en-US')).toBe(INVALID_LOCALIZED_VALUE),
  );

  test.each([
    [0, '0 B'],
    [1023, '1,023 B'],
    [1024, '1 KiB'],
    [1536, '1.5 KiB'],
    [10 * 1024 * 1024, '10 MiB'],
    [Number.MAX_SAFE_INTEGER, '8 PiB'],
  ] as const)('formats %d bytes at binary thresholds', (bytes, expected) => {
    expect(formatLocalizedFileSize(bytes, 'en-US')).toBe(expected);
  });

  test('localizes the numeric portion of file sizes for Turkish and Arabic', () => {
    expect(formatLocalizedFileSize(1536, 'tr-TR')).toBe('1,5 KiB');
    expect(formatLocalizedFileSize(1536, 'ar')).toBe(`${new Intl.NumberFormat('ar', {
      maximumFractionDigits: 1,
    }).format(1.5)} KiB`);
  });

  test.each([-1, -0, Number.NaN, Number.POSITIVE_INFINITY])(
    'fails closed for invalid byte count %s',
    (value) => expect(formatLocalizedFileSize(value, 'en-US')).toBe(INVALID_LOCALIZED_VALUE),
  );

  test('fails closed when Intl rejects the locale', () => {
    expect(formatLocalizedNumber(1, 'not_a_locale')).toBe(INVALID_LOCALIZED_VALUE);
    expect(formatLocalizedDateTime('2026-08-27T10:20:00.000Z', 'not_a_locale'))
      .toBe(INVALID_LOCALIZED_VALUE);
  });
});

describe('critical screen issue normalization', () => {
  test.each([
    [{ online: false, error: new Error('sensitive offline detail') }, 'OFFLINE', false, 'polite'],
    [{ online: true, error: new MobileApiError(403, 'FORBIDDEN', 'sensitive denial detail', null) }, 'FORBIDDEN', false, 'assertive'],
    [{ online: true, error: new MobileApiError(503, 'SERVER_ERROR', 'sensitive server detail', null) }, 'SERVER_ERROR', true, 'assertive'],
    [{ online: true, error: new MobileApiError(429, 'RATE_LIMITED', 'sensitive rate detail', '7') }, 'RATE_LIMITED', true, 'polite'],
    [{ online: true, error: new MobileProtocolError() }, 'UNAVAILABLE', true, 'assertive'],
    [{ online: true, error: new MobileTransportError() }, 'UNAVAILABLE', true, 'assertive'],
  ] as const)('maps a failure to safe %s semantics', (input, kind, retryable, announcement) => {
    expect(resolveCriticalScreenIssue(input)).toEqual(expect.objectContaining({
      announcement,
      kind,
      retryable,
    }));
    expect(JSON.stringify(resolveCriticalScreenIssue(input))).not.toMatch(/sensitive/i);
  });

  test('normalizes delta seconds and HTTP dates within a fixed upper bound', () => {
    const nowMs = Date.parse('2026-08-27T10:00:00.000Z');
    expect(normalizeRetryAfter('7', nowMs)).toBe(7);
    expect(normalizeRetryAfter(String(MAX_RETRY_AFTER_SECONDS + 50), nowMs))
      .toBe(MAX_RETRY_AFTER_SECONDS);
    expect(normalizeRetryAfter('Thu, 27 Aug 2026 10:00:03 GMT', nowMs)).toBe(3);
    expect(normalizeRetryAfter('Thu, 27 Aug 2026 09:59:00 GMT', nowMs)).toBe(0);
    expect(resolveCriticalScreenIssue({
      online: true,
      error: new MobileApiError(429, 'RATE_LIMITED', 'must not be presented', '7'),
      nowMs,
    }).retryAfterSeconds).toBe(7);
  });

  test.each([null, '', '-1', '1.5', '2026-08-27T10:00:03.000Z', 'not-a-date']) (
    'rejects malformed Retry-After value %j',
    (value) => expect(normalizeRetryAfter(value, Date.parse('2026-08-27T10:00:00.000Z'))).toBeNull(),
  );
});

describe('meter hours', () => {
  const t = ((key: string, options: { value: string }) => `${key}:${options.value}`) as never;

  it('formats one way everywhere: never grouped, at most three decimals, with the unit', () => {
    expect(formatMeterHours(t, 1262, 'tr')).toBe('workExecution.meter.hours:1262');
    expect(formatMeterHours(t, 1262.5, 'tr')).toBe('workExecution.meter.hours:1262,5');
    expect(formatMeterHours(t, 1270, 'en')).toBe('workExecution.meter.hours:1270');
    expect(formatMeterHours(t, 12345.6789, 'de')).toBe('workExecution.meter.hours:12345,679');
    expect(formatMeterHours(t, -1, 'en')).toBe(INVALID_LOCALIZED_VALUE);
  });

  it.each([
    ['tr', '1.262'], ['tr', '12.345'], ['tr', '1.262,5'], ['de', '999.125'], ['es', '1.262.500'], ['pt', '1.262'],
    ['en', '1,262'], ['en', '999,125'], ['en', '1,262.5'], ['ja', '12,345'], ['ar', '1,262'], ['en-US', '1,262'],
  ])('%s treats %s as thousand-separated input', (locale, value) => {
    expect(isGroupedMeterInput(value, locale)).toBe(true);
    expect(isValidMeterInput(value, locale)).toBe(false);
  });

  it.each([
    ['en', '12.125'], ['en', '1262.5'], ['en', '0.125'], ['en', '4812.123'], ['en', '1262'],
    ['tr', '12,125'], ['tr', '1262,5'], ['tr', '0,125'], ['de', '12,125'], ['fr', '12,125'], ['ru', '12,125'],
    // fr/ru group with a space, so neither separator is a grouping mark there.
    ['fr', '1.262'], ['ru', '1,262'],
  ])('%s accepts %s as a decimal', (locale, value) => {
    expect(isGroupedMeterInput(value, locale)).toBe(false);
    expect(isValidMeterInput(value, locale)).toBe(true);
  });

  it.each(['', '48.', '1.2345', 'abc', '-3'])('rejects malformed input %j without calling it grouped', (value) => {
    expect(isValidMeterInput(value, 'en')).toBe(false);
    expect(isGroupedMeterInput(value, 'en')).toBe(false);
  });

  describe('formatOverdueDays', () => {
    const t = ((key: string, params: { count: number }) => `${key}|${params.count}`) as never;
    const now = new Date(2026, 10, 19, 12, 0, 0).getTime();
    const daysAgo = (days: number, hour = 9) => new Date(2026, 10, 19 - days, hour, 0, 0).toISOString();

    // The count goes through the i18next plural key; Intl unit formatting is not localized by Hermes.
    test('counts device-calendar days past the due day through the plural key', () => {
      expect(formatOverdueDays(t, daysAgo(4), now)).toBe('assignedWorkList.overdueDays|4');
      expect(formatOverdueDays(t, daysAgo(1, 23), now)).toBe('assignedWorkList.overdueDays|1');
    });

    test.each([
      ['due earlier today', new Date(2026, 10, 19, 8, 0, 0).toISOString()],
      ['not yet due', new Date(2026, 10, 20, 9, 0, 0).toISOString()],
      ['no date', null],
      ['an unreadable date', 'soon'],
    ])('returns null (the caller shows the date) when %s', (_label, due) => {
      expect(formatOverdueDays(t, due, now)).toBeNull();
    });
  });
});
