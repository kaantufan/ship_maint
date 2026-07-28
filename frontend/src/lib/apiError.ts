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

export function apiErrorMessage(error: unknown, fallback: string): string {
    if (!error || typeof error !== 'object') return fallback;
    const body = (error as { response?: { data?: ApiErrorBody } }).response?.data;
    if (!body) return fallback;
    if (typeof body.error === 'string') return body.error;
    if (
        body.error
        && typeof body.error === 'object'
        && typeof body.error.message === 'string'
    ) return body.error.message;
    return fallback;
}
