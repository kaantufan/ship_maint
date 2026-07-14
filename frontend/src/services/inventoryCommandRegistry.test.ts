import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    clearInventoryCommand,
    clearInventoryCommandRegistry,
    getInventoryCommandKey,
} from './inventoryCommandRegistry';

describe('inventoryCommandRegistry', () => {
    beforeEach(() => {
        clearInventoryCommandRegistry();
        vi.spyOn(crypto, 'randomUUID')
            .mockReturnValueOnce('00000000-0000-4000-8000-000000000001')
            .mockReturnValueOnce('00000000-0000-4000-8000-000000000002')
            .mockReturnValueOnce('00000000-0000-4000-8000-000000000003');
    });

    afterEach(() => vi.restoreAllMocks());

    it('keeps a key for the same principal, item, and fingerprint but rotates on payload change', () => {
        const first = getInventoryCommandKey('principal-a', 'adjustment', 'item-1', 'payload-a');
        expect(getInventoryCommandKey('principal-a', 'adjustment', 'item-1', 'payload-a')).toBe(first);
        expect(getInventoryCommandKey('principal-a', 'adjustment', 'item-1', 'payload-b')).not.toBe(first);
    });

    it('isolates principals and rotates after a definitive clear', () => {
        const first = getInventoryCommandKey('principal-a', 'facility-mapping', 'item-1', 'payload-a');
        expect(getInventoryCommandKey('principal-b', 'facility-mapping', 'item-1', 'payload-a')).not.toBe(first);
        clearInventoryCommand('principal-a', 'facility-mapping', 'item-1');
        expect(getInventoryCommandKey('principal-a', 'facility-mapping', 'item-1', 'payload-a')).not.toBe(first);
    });
});
