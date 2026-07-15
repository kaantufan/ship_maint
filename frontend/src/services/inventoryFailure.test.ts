import { describe, expect, it } from 'vitest';
import * as inventoryFailure from './inventoryFailure';

const {
    assertInventorySuccess,
    normalizeInventoryFailure,
} = inventoryFailure;
const assertInventoryCommandSuccess = (inventoryFailure as unknown as {
    assertInventoryCommandSuccess: (
        response: unknown,
        expected: { kind: 'ADJUSTMENT' | 'ASSIGN_FACILITY'; itemId: string },
    ) => unknown;
}).assertInventoryCommandSuccess;

const validAdjustment = {
    kind: 'ADJUSTMENT',
    commandId: 'command-1',
    movementId: 'movement-1',
    itemId: 'item-1',
    facilityId: 'facility-1',
    previousStock: '10',
    newStock: '8',
    version: 8,
    replayed: false,
};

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

    it('preserves a top-level errorCode when success=false carries a string error', () => {
        let caught: unknown;
        try {
            assertInventorySuccess({ success: false, error: 'raw', errorCode: 'INVENTORY_VERSION_CONFLICT' });
        } catch (error) {
            caught = error;
        }
        expect(normalizeInventoryFailure(caught)).toStrictEqual({
            status: 200,
            code: 'INVENTORY_VERSION_CONFLICT',
            definitive: true,
        });
    });

    it('accepts only a complete matching command result envelope', () => {
        const response = { success: true, data: validAdjustment };
        expect(assertInventoryCommandSuccess(response, { kind: 'ADJUSTMENT', itemId: 'item-1' }))
            .toBe(response);
    });

    it.each([
        null,
        {},
        '<html>proxy fallback</html>',
        { success: true, data: null },
        { success: true, data: { ...validAdjustment, kind: 'ASSIGN_FACILITY' } },
        { success: true, data: { ...validAdjustment, itemId: 'other-item' } },
        { success: true, data: { ...validAdjustment, movementId: null } },
        { success: true, data: { ...validAdjustment, version: 1.5 } },
        { success: true, data: { ...validAdjustment, replayed: 'false' } },
        { success: true, data: { kind: 'ADJUSTMENT', itemId: 'item-1' } },
        { success: true, data: { ...validAdjustment, extra: true } },
    ])('rejects malformed or mismatched 2xx command result %# as uncertain', (response) => {
        let caught: unknown;
        try {
            assertInventoryCommandSuccess(response, { kind: 'ADJUSTMENT', itemId: 'item-1' });
        } catch (error) {
            caught = error;
        }
        expect(normalizeInventoryFailure(caught).definitive).toBe(false);
    });
});
