import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    _resetCacheInvalidatorForTesting,
    _setCacheInvalidatorClientsForTesting,
    prepareUserAuthorizationBarrierStrict,
    publishUserCacheInvalidation,
    publishUserSocketRevocation,
    readTokenAndAuthorizationGateStrict,
    setUserAuthorizationVersionFromBarrierStrict,
    isRedisRevocationStoreAvailable,
    redisIsRevokedTokenStrict,
    redisFindRevokedTokens,
    redisSetRevokedTokenStrict,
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

    it('treats PUBLISH=0 as missed fanout instead of an acknowledgement', async () => {
        const publish = vi.fn().mockResolvedValue(0);
        _setCacheInvalidatorClientsForTesting({ publish } as any, null);

        await expect(publishUserCacheInvalidation('user-1')).resolves.toBe(false);
        await expect(publishUserSocketRevocation({
            companyId: 'company-1', userId: 'user-1', reason: 'role-changed',
        })).resolves.toBe(false);
    });

    it('reads token revocation and authorization gate in one strict MGET', async () => {
        const version = 'a'.repeat(64);
        const mget = vi.fn().mockResolvedValue(['1', `version:${version}`]);
        _setCacheInvalidatorClientsForTesting({ status: 'ready', mget } as any, null);

        await expect(readTokenAndAuthorizationGateStrict(
            'token-hash', 'company-1', 'user-1',
        )).resolves.toEqual({ revoked: true, gate: { state: 'version', version } });
        expect(mget).toHaveBeenCalledOnce();
        expect(mget.mock.calls[0][0]).toBe('revoked:at:token-hash');
        expect(mget.mock.calls[0][1]).toMatch(/^authz:user:[0-9a-f]{64}$/);
    });

    it('uses nonce-bound Lua transitions and fails closed on a lost barrier race', async () => {
        const nonce = 'b'.repeat(32);
        const version = 'c'.repeat(64);
        const evalCommand = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(1);
        _setCacheInvalidatorClientsForTesting({ status: 'ready', eval: evalCommand } as any, null);

        await expect(prepareUserAuthorizationBarrierStrict(
            'company-1', 'user-1', nonce,
        )).resolves.toBeUndefined();
        await expect(setUserAuthorizationVersionFromBarrierStrict(
            'company-1', 'user-1', nonce, version,
        )).resolves.toBeUndefined();
        expect(evalCommand.mock.calls[0]).toEqual(expect.arrayContaining([
            1, expect.stringMatching(/^authz:user:/), `blocked:${nonce}`,
        ]));
        expect(evalCommand.mock.calls[1]).toEqual(expect.arrayContaining([
            1, expect.stringMatching(/^authz:user:/), `blocked:${nonce}`, `version:${version}`,
        ]));

        evalCommand.mockResolvedValueOnce(0);
        await expect(prepareUserAuthorizationBarrierStrict(
            'company-1', 'user-1', nonce,
        )).rejects.toMatchObject({
            code: 'AUTHORIZATION_BARRIER_PREPARE_CONFLICT',
            outcome: 'conflict',
        });
    });

    it('distinguishes known non-application from an uncertain prepare acknowledgement', async () => {
        const nonce = 'd'.repeat(32);
        _setCacheInvalidatorClientsForTesting({ status: 'connecting', eval: vi.fn() } as any, null);

        await expect(prepareUserAuthorizationBarrierStrict(
            'company-1', 'user-1', nonce,
        )).rejects.toMatchObject({
            code: 'AUTHORIZATION_BARRIER_PREPARE_NOT_APPLIED',
            outcome: 'not-applied',
        });

        const evalCommand = vi.fn().mockRejectedValue(new Error('socket closed after write'));
        _setCacheInvalidatorClientsForTesting({ status: 'ready', eval: evalCommand } as any, null);
        await expect(prepareUserAuthorizationBarrierStrict(
            'company-1', 'user-1', nonce,
        )).rejects.toMatchObject({
            code: 'AUTHORIZATION_BARRIER_PREPARE_UNCERTAIN',
            outcome: 'uncertain',
        });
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

    it('fails strict revocation writes closed when Redis rejects the SET', async () => {
        const set = vi.fn().mockRejectedValue(new Error('redis unavailable'));
        _setCacheInvalidatorClientsForTesting({ status: 'ready', set } as any, null);

        await expect(redisSetRevokedTokenStrict('hash', 60_000)).rejects.toMatchObject({
            code: 'REVOCATION_STORE_UNAVAILABLE',
        });
        expect(set).toHaveBeenCalledWith('revoked:at:hash', '1', 'PX', 60_000);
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
