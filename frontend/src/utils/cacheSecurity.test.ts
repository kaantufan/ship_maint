import { describe, expect, it, vi } from 'vitest';
import { purgeLegacyApiCache } from './cacheSecurity';

describe('purgeLegacyApiCache', () => {
    it('does nothing when Cache Storage is unavailable', async () => {
        await expect(purgeLegacyApiCache(undefined, undefined)).resolves.toBe(false);
    });

    it('deletes the legacy shared API cache', async () => {
        const cacheStore = { delete: vi.fn().mockResolvedValue(true) };

        await expect(purgeLegacyApiCache(cacheStore, undefined)).resolves.toBe(false);

        expect(cacheStore.delete).toHaveBeenCalledWith('api-cache');
        expect(cacheStore.delete).toHaveBeenCalledWith('image-cache');
    });

    it('removes the controlling worker and requests one clean reload when the legacy cache existed', async () => {
        const unregister = vi.fn().mockResolvedValue(true);
        const workerContainer = {
            getRegistrations: vi.fn().mockResolvedValue([{
                unregister,
                active: { scriptURL: 'https://app.neryth.com/sw.js' },
            }]),
        };

        await expect(
            purgeLegacyApiCache({ delete: vi.fn().mockResolvedValue(true) }, workerContainer)
        ).resolves.toBe(true);

        expect(unregister).toHaveBeenCalledOnce();
    });

    it('removes an unmarked legacy worker even when its cache is already absent', async () => {
        const unregister = vi.fn().mockResolvedValue(true);
        const workerContainer = {
            getRegistrations: vi.fn().mockResolvedValue([{
                unregister,
                active: { scriptURL: '/sw.js' },
            }]),
        };

        await expect(
            purgeLegacyApiCache({ delete: vi.fn().mockResolvedValue(false) }, workerContainer)
        ).resolves.toBe(true);

        expect(unregister).toHaveBeenCalledOnce();
    });

    it('keeps only positively identified current NetworkOnly workers', async () => {
        const unregister = vi.fn().mockResolvedValue(true);
        const workerContainer = {
            getRegistrations: vi.fn().mockResolvedValue([{
                unregister,
                active: { scriptURL: 'https://app.neryth.com/sw-network-only-v4.js?revision=1' },
            }]),
        };

        await expect(
            purgeLegacyApiCache({ delete: vi.fn().mockResolvedValue(false) }, workerContainer)
        ).resolves.toBe(false);

        expect(workerContainer.getRegistrations).toHaveBeenCalledOnce();
        expect(unregister).not.toHaveBeenCalled();
    });

    it('removes mixed old/current workers after a rollback and redeploy', async () => {
        const unregister = vi.fn().mockResolvedValue(true);
        const workerContainer = {
            getRegistrations: vi.fn().mockResolvedValue([{
                unregister,
                active: { scriptURL: 'https://app.neryth.com/sw.js' },
                waiting: { scriptURL: 'https://app.neryth.com/sw-network-only-v4.js' },
            }]),
        };

        await expect(
            purgeLegacyApiCache({ delete: vi.fn().mockResolvedValue(false) }, workerContainer)
        ).resolves.toBe(true);

        expect(unregister).toHaveBeenCalledOnce();
    });

    it('unregisters service workers when cache deletion fails', async () => {
        const cacheError = new Error('cache unavailable');
        const unregister = vi.fn().mockResolvedValue(true);
        const workerContainer = {
            getRegistrations: vi.fn().mockResolvedValue([{ unregister }]),
        };

        await expect(
            purgeLegacyApiCache(
                { delete: vi.fn().mockRejectedValue(cacheError) },
                workerContainer
            )
        ).resolves.toBe(true);

        expect(workerContainer.getRegistrations).toHaveBeenCalledOnce();
        expect(unregister).toHaveBeenCalledOnce();
    });

    it('fails closed when neither cache deletion nor worker removal succeeds', async () => {
        const cacheError = new Error('cache unavailable');
        const workerContainer = {
            getRegistrations: vi.fn().mockResolvedValue([
                { unregister: vi.fn().mockResolvedValue(false) },
            ]),
        };

        await expect(
            purgeLegacyApiCache(
                { delete: vi.fn().mockRejectedValue(cacheError) },
                workerContainer
            )
        ).rejects.toBe(cacheError);
    });

    it('propagates a cache failure when service workers cannot be inspected', async () => {
        const cacheError = new Error('cache unavailable');

        await expect(
            purgeLegacyApiCache(
                { delete: vi.fn().mockRejectedValue(cacheError) },
                undefined
            )
        ).rejects.toBe(cacheError);
    });

    it('unregisters even a current worker when cache deletion itself fails', async () => {
        const cacheError = new Error('cache unavailable');
        const unregister = vi.fn().mockResolvedValue(true);
        const workerContainer = {
            getRegistrations: vi.fn().mockResolvedValue([{
                unregister,
                active: { scriptURL: '/sw-network-only-v4.js' },
            }]),
        };

        await expect(
            purgeLegacyApiCache(
                { delete: vi.fn().mockRejectedValue(cacheError) },
                workerContainer
            )
        ).resolves.toBe(true);

        expect(unregister).toHaveBeenCalledOnce();
    });
});
