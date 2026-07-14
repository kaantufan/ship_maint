import { describe, expect, it } from 'vitest';
import { normalizeInventoryFailure } from './inventoryFailure';

describe('normalizeInventoryFailure', () => {
    it.each([
        ['INVENTORY_VERSION_CONFLICT', 409],
        ['INSUFFICIENT_STOCK', 409],
        ['IDEMPOTENCY_KEY_REUSED', 409],
        ['INVENTORY_FACILITY_IMMUTABLE', 409],
        ['LEGACY_INVENTORY_MAPPING_CONFLICT', 409],
        ['PART_NUMBER_CONFLICT', 400],
    ])('reads the real post-interceptor errorCode shape for %s', (errorCode, status) => {
        expect(normalizeInventoryFailure({
            response: { status, data: { error: 'localized-unsafe backend text', errorCode } },
        })).toStrictEqual({ status, code: errorCode, definitive: true });
    });

    it('retains pre-interceptor structured-error and 2xx success-false compatibility', () => {
        expect(normalizeInventoryFailure({
            code: 'INVENTORY_ITEM_IN_USE',
            response: {
                status: 200,
                data: { success: false, error: { code: 'INVENTORY_ITEM_IN_USE', message: 'raw' } },
            },
        })).toStrictEqual({ status: 200, code: 'INVENTORY_ITEM_IN_USE', definitive: true });
    });

    it.each([undefined, 408, 425, 429, 500, 502, 503, 504])('keeps retryable status %s uncertain', (status) => {
        const error = status === undefined
            ? { request: {}, message: 'Network Error' }
            : { response: { status, data: { error: 'raw', errorCode: 'UPSTREAM_FAILURE' } } };
        expect(normalizeInventoryFailure(error).definitive).toBe(false);
    });
});
