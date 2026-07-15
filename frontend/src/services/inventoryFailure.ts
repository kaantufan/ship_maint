import type { InventoryApiResponse, InventoryCommandResult } from '@shared/types';
import { parseStockDecimalString } from '../lib/decimalString';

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
    const candidate = response as { success?: unknown; error?: unknown; errorCode?: unknown };
    if (candidate?.success !== false) return response;

    const error = new Error('Inventory command returned success=false') as Error & {
        response: { status: number; data: { success: false; error: unknown; errorCode?: unknown } };
    };
    error.response = {
        status: 200,
        data: {
            success: false,
            error: candidate.error,
            ...(candidate.errorCode === undefined ? {} : { errorCode: candidate.errorCode }),
        },
    };
    throw error;
}

const COMMAND_RESULT_KEYS = [
    'commandId',
    'facilityId',
    'itemId',
    'kind',
    'movementId',
    'newStock',
    'previousStock',
    'replayed',
    'version',
].sort();
const INT_MAX = 2_147_483_647;

function exactKeys(value: Record<string, unknown>, expected: string[]): boolean {
    const keys = Object.keys(value).sort();
    return keys.length === expected.length && keys.every((key, index) => key === expected[index]);
}

function nonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function boundedInteger(value: unknown): value is number {
    return typeof value === 'number'
        && Number.isSafeInteger(value)
        && value >= 0
        && value <= INT_MAX;
}

function canonicalStock(value: unknown): boolean {
    try {
        return parseStockDecimalString(value) === value;
    } catch {
        return false;
    }
}

function malformedCommandResponse(): never {
    throw new Error('Inventory command returned a malformed success response');
}

export function assertInventoryCommandSuccess(
    response: unknown,
    expected: { kind: InventoryCommandResult['kind']; itemId: string },
): InventoryApiResponse<InventoryCommandResult> {
    const asserted = assertInventorySuccess(response);
    if (!asserted || typeof asserted !== 'object' || Array.isArray(asserted)) malformedCommandResponse();
    const envelope = asserted as Record<string, unknown>;
    if (!exactKeys(envelope, ['data', 'success']) || envelope.success !== true
        || !envelope.data || typeof envelope.data !== 'object' || Array.isArray(envelope.data)) {
        malformedCommandResponse();
    }
    const result = envelope.data as Record<string, unknown>;
    const movementValid = expected.kind === 'ADJUSTMENT'
        ? nonEmptyString(result.movementId)
        : result.movementId === null;
    if (!exactKeys(result, COMMAND_RESULT_KEYS)
        || result.kind !== expected.kind
        || result.itemId !== expected.itemId
        || !nonEmptyString(result.commandId)
        || !nonEmptyString(result.facilityId)
        || !movementValid
        || !canonicalStock(result.previousStock)
        || !canonicalStock(result.newStock)
        || !boundedInteger(result.version)
        || typeof result.replayed !== 'boolean') {
        malformedCommandResponse();
    }
    return asserted as InventoryApiResponse<InventoryCommandResult>;
}
