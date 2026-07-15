import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    clearInventoryCommand,
    clearInventoryCommandRegistry,
    getInventoryCommand,
    getUnresolvedInventoryCommands,
    INVENTORY_COMMAND_STORAGE_KEY,
} from './inventoryCommandRegistry';
import { parseQuantityDecimalString, parseStockDecimalString } from '../lib/decimalString';

describe('inventoryCommandRegistry', () => {
    beforeEach(() => {
        sessionStorage.clear();
        clearInventoryCommandRegistry();
        vi.spyOn(crypto, 'randomUUID')
            .mockReturnValueOnce('00000000-0000-4000-8000-000000000001')
            .mockReturnValueOnce('00000000-0000-4000-8000-000000000002')
            .mockReturnValueOnce('00000000-0000-4000-8000-000000000003');
    });

    afterEach(() => vi.restoreAllMocks());

    it('keeps a key for the same principal, item, and fingerprint but rotates on payload change', () => {
        const payload = { type: 'REMOVE' as const, quantity: parseQuantityDecimalString('1'), reason: 'Issued', expectedVersion: 7 };
        const first = getInventoryCommand('principal-a', 'adjustment', 'item-1', payload);
        expect(getInventoryCommand('principal-a', 'adjustment', 'item-1', payload).idempotencyKey).toBe(first.idempotencyKey);
        expect(getInventoryCommand('principal-a', 'adjustment', 'item-1', { ...payload, quantity: parseQuantityDecimalString('2') }).idempotencyKey)
            .not.toBe(first.idempotencyKey);
    });

    it('isolates principals and rotates after a definitive clear', () => {
        const payload = { facilityId: 'facility-1', reason: 'Register', expectedVersion: 4 };
        const first = getInventoryCommand('principal-a', 'facility-mapping', 'item-1', payload);
        expect(getInventoryCommand('principal-b', 'facility-mapping', 'item-1', payload).idempotencyKey)
            .not.toBe(first.idempotencyKey);
        clearInventoryCommand('principal-a', 'facility-mapping', 'item-1');
        expect(getInventoryCommand('principal-a', 'facility-mapping', 'item-1', payload).idempotencyKey)
            .not.toBe(first.idempotencyKey);
    });

    it('persists the exact unresolved REMOVE payload and rehydrates it after a module reset', async () => {
        const payload = {
            type: 'REMOVE' as const,
            quantity: parseQuantityDecimalString('3'),
            reason: 'Issued to WO-7',
            expectedVersion: 9,
        };
        const command = getInventoryCommand('principal-a', 'adjustment', 'item-1', payload);
        expect(command).toStrictEqual({
            kind: 'adjustment',
            itemId: 'item-1',
            fingerprint: JSON.stringify(payload),
            idempotencyKey: '00000000-0000-4000-8000-000000000001',
            payload,
        });

        vi.resetModules();
        const reloaded = await import('./inventoryCommandRegistry');
        expect(reloaded.getUnresolvedInventoryCommands('principal-a')).toStrictEqual([command]);
    });

    it('rehydrates a command whose valid maximum-length reason makes its fingerprint longer than the reason limit', async () => {
        const command = getInventoryCommand('principal-a', 'adjustment', 'item-1', {
            type: 'REMOVE', quantity: parseQuantityDecimalString('1'), reason: 'x'.repeat(1000), expectedVersion: 7,
        });
        expect(command.fingerprint.length).toBeGreaterThan(1000);

        vi.resetModules();
        const reloaded = await import('./inventoryCommandRegistry');
        expect(reloaded.getUnresolvedInventoryCommands('principal-a')).toStrictEqual([command]);
    });

    it('persists count-correction and mapping drafts, rotates on conscious payload change, and clears definitively', () => {
        const correction = getInventoryCommand('principal-a', 'adjustment', 'item-1', {
            type: 'COUNT_CORRECTION', newQuantity: parseStockDecimalString('8'), reason: 'Counted', expectedVersion: 7,
        });
        const mapping = getInventoryCommand('principal-a', 'facility-mapping', 'legacy-1', {
            facilityId: 'facility-2', reason: 'Register', expectedVersion: 4,
        });
        expect(getUnresolvedInventoryCommands('principal-a')).toStrictEqual([correction, mapping]);

        const changed = getInventoryCommand('principal-a', 'facility-mapping', 'legacy-1', {
            facilityId: 'facility-1', reason: 'Register', expectedVersion: 4,
        });
        expect(changed.idempotencyKey).not.toBe(mapping.idempotencyKey);
        expect(getUnresolvedInventoryCommands('principal-a')).toStrictEqual([correction, changed]);

        clearInventoryCommand('principal-a', 'adjustment', 'item-1');
        expect(getUnresolvedInventoryCommands('principal-a')).toStrictEqual([changed]);
    });

    it('discards corrupted, unsupported-version, and foreign-principal storage without crossing principals', async () => {
        sessionStorage.setItem(INVENTORY_COMMAND_STORAGE_KEY, '{broken');
        vi.resetModules();
        const invalidReload = await import('./inventoryCommandRegistry');
        expect(invalidReload.getUnresolvedInventoryCommands('principal-a')).toStrictEqual([]);
        expect(sessionStorage.getItem(INVENTORY_COMMAND_STORAGE_KEY)).toBeNull();

        sessionStorage.setItem(INVENTORY_COMMAND_STORAGE_KEY, JSON.stringify({ version: 99, principal: 'principal-a', commands: [] }));
        expect(getUnresolvedInventoryCommands('principal-a')).toStrictEqual([]);

        sessionStorage.setItem(INVENTORY_COMMAND_STORAGE_KEY, JSON.stringify({
            version: 1,
            principal: 'principal-a',
            commands: [{
                kind: 'adjustment',
                itemId: 'item-1',
                fingerprint: JSON.stringify({ type: 'REMOVE', quantity: 1, reason: 'Issued', expectedVersion: 7, injected: true }),
                idempotencyKey: 'not-a-uuid',
                payload: { type: 'REMOVE', quantity: 1, reason: 'Issued', expectedVersion: 7, injected: true },
            }],
        }));
        vi.resetModules();
        const invalidSchemaReload = await import('./inventoryCommandRegistry');
        expect(invalidSchemaReload.getUnresolvedInventoryCommands('principal-a')).toStrictEqual([]);
        expect(sessionStorage.getItem(INVENTORY_COMMAND_STORAGE_KEY)).toBeNull();

        getInventoryCommand('principal-a', 'adjustment', 'item-1', {
            type: 'REMOVE', quantity: parseQuantityDecimalString('1'), reason: 'Issued', expectedVersion: 7,
        });
        expect(getUnresolvedInventoryCommands('principal-b')).toStrictEqual([]);
        expect(sessionStorage.getItem(INVENTORY_COMMAND_STORAGE_KEY)).toBeNull();
    });

    it('clears the persisted registry at a session boundary', () => {
        getInventoryCommand('principal-a', 'adjustment', 'item-1', {
            type: 'REMOVE', quantity: parseQuantityDecimalString('1'), reason: 'Issued', expectedVersion: 7,
        });
        clearInventoryCommandRegistry();
        expect(sessionStorage.getItem(INVENTORY_COMMAND_STORAGE_KEY)).toBeNull();
        expect(getUnresolvedInventoryCommands('principal-a')).toStrictEqual([]);
    });

    it.each([
        { type: 'REMOVE', quantity: 1.5, reason: 'Issued', expectedVersion: 7 },
        { type: 'REMOVE', quantity: Number.POSITIVE_INFINITY, reason: 'Issued', expectedVersion: 7 },
        { type: 'REMOVE', quantity: 2_147_483_648, reason: 'Issued', expectedVersion: 7 },
        { type: 'COUNT_CORRECTION', newQuantity: -1, reason: 'Counted', expectedVersion: 7 },
        { type: 'COUNT_CORRECTION', newQuantity: 2_147_483_648, reason: 'Counted', expectedVersion: 7 },
        { type: 'REMOVE', quantity: 1, reason: 'x'.repeat(1001), expectedVersion: 7 },
        { type: 'REMOVE', quantity: 1, reason: 'Issued', expectedVersion: -1 },
        { type: 'REMOVE', quantity: 1, reason: 'Issued', expectedVersion: 2_147_483_648 },
    ])('rejects payloads outside the backend integer/reason bounds: %#', (payload) => {
        expect(() => getInventoryCommand('principal-a', 'adjustment', 'item-1', payload as never)).toThrow();
        expect(getUnresolvedInventoryCommands('principal-a')).toStrictEqual([]);
    });

    it('discards persisted payloads whose fingerprint uses a non-canonical reordered shape', async () => {
        const reorderedPayload = { expectedVersion: 7, reason: 'Issued', quantity: 1, type: 'REMOVE' };
        sessionStorage.setItem(INVENTORY_COMMAND_STORAGE_KEY, JSON.stringify({
            version: 1,
            principal: 'principal-a',
            commands: [{
                kind: 'adjustment',
                itemId: 'item-1',
                fingerprint: JSON.stringify(reorderedPayload),
                idempotencyKey: '00000000-0000-4000-8000-000000000001',
                payload: reorderedPayload,
            }],
        }));
        vi.resetModules();
        const reloaded = await import('./inventoryCommandRegistry');
        expect(reloaded.getUnresolvedInventoryCommands('principal-a')).toStrictEqual([]);
        expect(sessionStorage.getItem(INVENTORY_COMMAND_STORAGE_KEY)).toBeNull();
    });
});
