export type CriticalScreenIssueKind =
  | 'OFFLINE'
  | 'FORBIDDEN'
  | 'SERVER_ERROR'
  | 'RATE_LIMITED'
  | 'UNAVAILABLE';

export type CriticalScreenIssue = Readonly<{
  kind: CriticalScreenIssueKind;
  retryable: boolean;
  retryAfterSeconds: number | null;
  announcement: 'polite' | 'assertive';
  tone: 'warning' | 'critical';
}>;

export const MAX_RETRY_AFTER_SECONDS = 60 * 60;

const HTTP_DATE = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;

export function normalizeRetryAfter(value: unknown, nowMs: number = Date.now()): number | null {
  if (typeof value !== 'string' || value.length > 128 || !Number.isFinite(nowMs)) return null;
  const candidate = value.trim();
  if (/^\d+$/.test(candidate)) {
    const seconds = Number(candidate);
    if (!Number.isSafeInteger(seconds)) return null;
    return Math.min(seconds, MAX_RETRY_AFTER_SECONDS);
  }
  if (!HTTP_DATE.test(candidate)) return null;
  const timestamp = Date.parse(candidate);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toUTCString() !== candidate) return null;
  const seconds = Math.max(0, Math.ceil((timestamp - nowMs) / 1000));
  return Math.min(seconds, MAX_RETRY_AFTER_SECONDS);
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : null;
}

function issue(
  kind: CriticalScreenIssueKind,
  retryable: boolean,
  announcement: 'polite' | 'assertive',
  tone: 'warning' | 'critical',
  retryAfterSeconds: number | null = null,
): CriticalScreenIssue {
  return Object.freeze({ kind, retryable, retryAfterSeconds, announcement, tone });
}

export function resolveCriticalScreenIssue(input: Readonly<{
  online: boolean;
  error: unknown;
  nowMs?: number;
}>): CriticalScreenIssue {
  if (!input.online) return issue('OFFLINE', false, 'polite', 'warning');
  const error = objectValue(input.error);
  const status = typeof error?.status === 'number' && Number.isInteger(error.status)
    ? error.status
    : null;
  if (status === 401 || status === 403) {
    return issue('FORBIDDEN', false, 'assertive', 'critical');
  }
  if (status === 429) {
    return issue(
      'RATE_LIMITED',
      true,
      'polite',
      'warning',
      normalizeRetryAfter(error?.retryAfter, input.nowMs),
    );
  }
  if (status !== null && status >= 500 && status <= 599) {
    return issue('SERVER_ERROR', true, 'assertive', 'critical');
  }
  return issue('UNAVAILABLE', true, 'assertive', 'critical');
}
