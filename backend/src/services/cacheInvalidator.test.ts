import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    _resetCacheInvalidatorForTesting,
    _setCacheInvalidatorClientsForTesting,
    publishUserSocketRevocation,
    isRedisRevocationStoreAvailable,
    redisIsRevokedTokenStrict,
    redisFindRevokedTokens,
    SOCKET_REVOKE_CHANNEL,
} from './cacheInvalidator';

describe('socket revocation pub/sub', () => {
    afterEach(() => {
        _resetCacheInvalidatorForTesting();
    });

    it('publishes a tenant/user-scoped revocation payload', async () => {
        const publish = vi.fn().mockResolvedValue(1);
        _setCacheInvalidatorClientsForTesting({ publish } as any, null);

        const event = {
            companyId: 'company-1',
            userId: 'user-1',
            reason: 'authorization-changed',
        };

        await expect(publishUserSocketRevocation(event)).resolves.toBe(true);
        expect(publish).toHaveBeenCalledWith(
            SOCKET_REVOKE_CHANNEL,
            JSON.stringify(event),
        );
    });

    it('reports readiness and fails strict realtime checks closed', async () => {
        expect(isRedisRevocationStoreAvailable()).toBe(false);
        await expect(redisIsRevokedTokenStrict('hash')).rejects.toMatchObject({
            code: 'REVOCATION_STORE_UNAVAILABLE',
        });

        const exists = vi.fn().mockResolvedValue(0);
        _setCacheInvalidatorClientsForTesting({ status: 'ready', exists } as any, null);

        expect(isRedisRevocationStoreAvailable()).toBe(true);
        await expect(redisIsRevokedTokenStrict('hash')).resolves.toBe(false);
    });

    it('chunks bulk revoked-token lookups at 500 keys', async () => {
        const mget = vi.fn()
            .mockImplementationOnce(async (...keys: string[]) => keys.map((_key, index) => (
                index === 0 ? '1' : null
            )))
            .mockImplementationOnce(async (...keys: string[]) => keys.map(() => null));
        _setCacheInvalidatorClientsForTesting({ status: 'ready', mget } as any, null);
        const hashes = Array.from({ length: 501 }, (_, index) => `hash-${index}`);

        const revoked = await redisFindRevokedTokens(hashes);

        expect(mget).toHaveBeenCalledTimes(2);
        expect(mget.mock.calls[0]).toHaveLength(500);
        expect(mget.mock.calls[1]).toHaveLength(1);
        expect(revoked).toEqual(new Set(['hash-0']));
    });
});
