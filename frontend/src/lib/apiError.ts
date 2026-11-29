import i18next from 'i18next';

type ApiErrorBody = {
    error?: string | { code?: unknown; message?: unknown };
    errorCode?: unknown;
};

export function apiErrorCode(error: unknown): string | undefined {
    if (!error || typeof error !== 'object') return undefined;
    const body = (error as { response?: { data?: ApiErrorBody } }).response?.data;
    if (!body) return undefined;
    if (typeof body.errorCode === 'string') return body.errorCode;
    if (
        body.error
        && typeof body.error === 'object'
        && typeof body.error.code === 'string'
    ) return body.error.code;
    return undefined;
}

/** `details.reason` of a failed response (e.g. EMAIL_UNDELIVERABLE), when the API sent one. */
export function apiErrorReason(error: unknown): string | undefined {
    if (!error || typeof error !== 'object') return undefined;
    const details = (error as { response?: { data?: { details?: { reason?: unknown } } } }).response?.data?.details;
    return typeof details?.reason === 'string' ? details.reason : undefined;
}

export function apiErrorMessage(error: unknown, fallback: string): string {
    if (!error || typeof error !== 'object') return fallback;
    const response = (error as { response?: { status?: unknown; data?: ApiErrorBody } }).response;
    // A server failure says nothing the user can act on; the caller's text names the action that failed.
    if (typeof response?.status === 'number' && response.status >= 500) return fallback;
    const body = response?.data;
    if (!body) return fallback;
    if (typeof body.error === 'string') return body.error;
    if (
        body.error
        && typeof body.error === 'object'
        && typeof body.error.message === 'string'
    ) {
        // A 2xx { success: false } body keeps its object; translate it like the interceptor does.
        const status = (error as { response?: { status?: unknown } }).response?.status;
        return localizeApiErrorMessage(body.error.code, body.error.message, typeof status === 'number' ? status : undefined);
    }
    return fallback;
}

/** Generic text by HTTP status, for a specific code the locale does not translate yet. */
const STATUS_FALLBACK_CODES: Record<number, string> = { 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT' };

/**
 * Backend messages are English. Show the translated `errors.<CODE>` when the
 * locale has one; otherwise non-English users get the generic translated error
 * for the HTTP status (or the generic one).
 */
export function localizeApiErrorMessage(code: unknown, message: string, status?: number): string {
    const key = typeof code === 'string' ? `errors.${code}` : '';
    if (key && i18next.exists(key)) return i18next.t(key);
    const language = i18next.resolvedLanguage || i18next.language;
    if (language && !language.startsWith('en')) {
        const statusCode = status === undefined
            ? undefined
            : STATUS_FALLBACK_CODES[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : undefined);
        if (statusCode && i18next.exists(`errors.${statusCode}`)) return i18next.t(`errors.${statusCode}`);
        if (i18next.exists('errors.generic')) return i18next.t('errors.generic');
    }
    return message;
}

/** AI quota / rate-limit codes with a dedicated `errors.<CODE>` message. */
const AI_FAILURE_CODES = new Set(['SUBSCRIPTION_AI_LIMIT_REACHED', 'AI_BURST_LIMIT', 'AI_DAILY_LIMIT']);

/** i18n key for a failed AI call: the quota/limit text when the API sent one of those codes, else `fallbackKey`. */
export function aiFailureKey(code: unknown, fallbackKey: string): string {
    return typeof code === 'string' && AI_FAILURE_CODES.has(code) ? `errors.${code}` : fallbackKey;
}
