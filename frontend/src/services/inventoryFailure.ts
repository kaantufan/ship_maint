interface ApiFailureShape {
    code?: unknown;
    response?: {
        status?: number;
        data?: {
            error?: string | { code?: unknown; message?: unknown };
            errorCode?: unknown;
        };
    };
}

export interface InventoryFailure {
    status?: number;
    code?: string;
    definitive: boolean;
}

export function normalizeInventoryFailure(error: unknown): InventoryFailure {
    const candidate = error as ApiFailureShape;
    const response = candidate?.response;
    const payload = response?.data?.error;
    const status = response?.status;
    const code = typeof response?.data?.errorCode === 'string'
        ? response.data.errorCode
        : typeof payload === 'object' && payload !== null && typeof payload.code === 'string'
            ? payload.code
            : typeof candidate?.code === 'string'
                ? candidate.code
                : undefined;
    const uncertainTransport = !response
        || status === undefined
        || status === 408
        || status === 425
        || status === 429
        || status >= 500;

    return { status, code, definitive: !uncertainTransport && Boolean(code) };
}

export function assertInventorySuccess<T>(response: T): T {
    const candidate = response as { success?: unknown; error?: unknown };
    if (candidate?.success !== false) return response;

    const error = new Error('Inventory command returned success=false') as Error & {
        response: { status: number; data: { success: false; error: unknown } };
    };
    error.response = {
        status: 200,
        data: { success: false, error: candidate.error },
    };
    throw error;
}
