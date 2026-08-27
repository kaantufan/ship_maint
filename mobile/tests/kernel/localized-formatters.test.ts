import { MobileApiError, MobileProtocolError, MobileTransportError } from '@/api/client';
import {
  INVALID_LOCALIZED_VALUE,
  formatLocalizedDateTime,
  formatLocalizedFileSize,
  formatLocalizedNumber,
} from '@/presentation/localizedFormatters';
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
