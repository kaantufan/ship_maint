import { afterEach, describe, expect, it, vi } from 'vitest';

const { mockLogger, mockRedisConstructor } = vi.hoisted(() => ({
    mockLogger: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
    mockRedisConstructor: vi.fn(),
}));

vi.mock('../config/logger', () => ({ default: mockLogger }));
vi.mock('ioredis', () => ({ default: mockRedisConstructor }));

import {
    _resetCacheInvalidatorForTesting,
    _setCacheInvalidatorClientsForTesting,
    closeCacheInvalidator,
    initCacheInvalidator,
    publishUserSocketRevocation,
    isRedisRevocationStoreAvailable,
    redisIsRevokedToken,
    redisIsRevokedTokenStrict,
    redisFindRevokedTokens,
    redisSetRevokedToken,
    SOCKET_REVOKE_CHANNEL,
} from './cacheInvalidator';

type RedisClient = NonNullable<Parameters<typeof _setCacheInvalidatorClientsForTesting>[0]>;

function redisClientDouble(testDouble: unknown): RedisClient {
    return testDouble as RedisClient;
}

interface EventedRedisClientDouble {
    status: string;
    connect: ReturnType<typeof vi.fn>;
    subscribe: ReturnType<typeof vi.fn>;
    publish: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
    exists: ReturnType<typeof vi.fn>;
    mget: ReturnType<typeof vi.fn>;
    quit: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    emit: (event: string, ...args: unknown[]) => void;
}

function eventedRedisClient(connectError?: Error) {
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    const client: EventedRedisClientDouble = {
        status: 'wait',
        connect: vi.fn(async () => {
            client.status = 'connecting';
            if (connectError) throw connectError;
            client.status = 'ready';
            client.emit('ready');
        }),
        subscribe: vi.fn().mockResolvedValue(2),
        publish: vi.fn().mockResolvedValue(1),
        set: vi.fn().mockResolvedValue('OK'),
        exists: vi.fn().mockResolvedValue(0),
        mget: vi.fn().mockResolvedValue([]),
        quit: vi.fn(async () => {
            client.status = 'end';
            client.emit('end');
            return 'OK';
        }),
        disconnect: vi.fn(() => {
            client.status = 'end';
            client.emit('end');
        }),
        on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
            const current = listeners.get(event) ?? [];
            current.push(listener);
            listeners.set(event, current);
            return client;
        }),
        emit: (event: string, ...args: unknown[]) => {
            if (event === 'ready') client.status = 'ready';
            for (const listener of listeners.get(event) ?? []) listener(...args);
        },
    };
    return client;
}

describe('socket revocation pub/sub', () => {
    afterEach(() => {
        _resetCacheInvalidatorForTesting();
        vi.clearAllMocks();
        mockRedisConstructor.mockReset();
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

    it('distinguishes a healthy cache miss from unavailable or unknown revocation state', async () => {
        await expect(redisIsRevokedToken('hash-no-client')).rejects.toMatchObject({
            code: 'REVOCATION_STORE_UNAVAILABLE',
        });

        const connectingExists = vi.fn();
        _setCacheInvalidatorClientsForTesting(redisClientDouble({
            status: 'connecting',
            exists: connectingExists,
        }), null);
        await expect(redisIsRevokedToken('hash-connecting')).rejects.toMatchObject({
            code: 'REVOCATION_STORE_UNAVAILABLE',
        });
        expect(connectingExists).not.toHaveBeenCalled();

        const healthyMiss = vi.fn().mockResolvedValue(0);
        _setCacheInvalidatorClientsForTesting(redisClientDouble({
            status: 'ready',
            exists: healthyMiss,
        }), null);
        await expect(redisIsRevokedToken('hash-miss')).resolves.toBe(false);

        const healthyHit = vi.fn().mockResolvedValue(1);
        _setCacheInvalidatorClientsForTesting(redisClientDouble({
            status: 'ready',
            exists: healthyHit,
        }), null);
        await expect(redisIsRevokedToken('hash-hit')).resolves.toBe(true);

        const unknown = vi.fn().mockResolvedValue(2);
        _setCacheInvalidatorClientsForTesting(redisClientDouble({
            status: 'ready',
            exists: unknown,
        }), null);
        await expect(redisIsRevokedToken('hash-unknown')).rejects.toMatchObject({
            code: 'REVOCATION_STORE_UNAVAILABLE',
        });
    });

    it('fails lookup errors closed and logs no token digest', async () => {
        const exists = vi.fn().mockRejectedValue(new Error('redis timeout'));
        _setCacheInvalidatorClientsForTesting(redisClientDouble({ status: 'ready', exists }), null);

        await expect(redisIsRevokedToken('sensitive-token-digest')).rejects.toMatchObject({
            code: 'REVOCATION_STORE_UNAVAILABLE',
        });
        expect(mockLogger.warn).toHaveBeenCalledWith(
            'Access-token revocation lookup unavailable; authentication will fail closed',
            expect.objectContaining({
                code: 'REVOCATION_STORE_UNAVAILABLE',
                redisStatus: 'ready',
            }),
        );
        expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain('sensitive-token-digest');
    });

    it('requires an acknowledged Redis write before revocation succeeds', async () => {
        await expect(redisSetRevokedToken('sensitive-token-digest', 60_000)).rejects.toMatchObject({
            code: 'REVOCATION_STORE_UNAVAILABLE',
        });

        const set = vi.fn().mockRejectedValue(new Error('redis timeout'));
        _setCacheInvalidatorClientsForTesting(redisClientDouble({ status: 'ready', set }), null);
        await expect(redisSetRevokedToken('sensitive-token-digest', 60_000)).rejects.toMatchObject({
            code: 'REVOCATION_STORE_UNAVAILABLE',
        });
        expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain('sensitive-token-digest');

        set.mockResolvedValueOnce(null);
        await expect(redisSetRevokedToken('ambiguous-token-digest', 60_000)).rejects.toMatchObject({
            code: 'REVOCATION_STORE_UNAVAILABLE',
        });

        set.mockResolvedValueOnce('OK');
        await expect(redisSetRevokedToken('another-token-digest', 60_000)).resolves.toBeUndefined();
        expect(set).toHaveBeenLastCalledWith(
            'revoked:at:another-token-digest',
            '1',
            'PX',
            60_000,
        );
    });

    it('retains reconnecting clients after initial failure and shuts them down cleanly', async () => {
        const publisher = eventedRedisClient(new Error('initial publisher outage'));
        const subscriber = eventedRedisClient(new Error('initial subscriber outage'));
        mockRedisConstructor
            .mockImplementationOnce(function () { return publisher; })
            .mockImplementationOnce(function () { return subscriber; });

        await initCacheInvalidator();

        expect(mockRedisConstructor).toHaveBeenCalledTimes(2);
        const options = mockRedisConstructor.mock.calls[0][0] as {
            retryStrategy?: (attempt: number) => number;
        };
        expect(options.retryStrategy?.(1)).toBeGreaterThan(0);
        expect(options.retryStrategy?.(1_000)).toBeLessThanOrEqual(5_000);
        expect(isRedisRevocationStoreAvailable()).toBe(false);

        publisher.emit('ready');
        subscriber.emit('ready');
        await vi.waitFor(() => {
            expect(isRedisRevocationStoreAvailable()).toBe(true);
            expect(subscriber.subscribe).toHaveBeenCalledWith(
                'user-cache:invalidate',
                'user-socket:revoke',
            );
        });

        await closeCacheInvalidator();
        expect(publisher.quit).toHaveBeenCalledOnce();
        expect(subscriber.quit).toHaveBeenCalledOnce();
        expect(isRedisRevocationStoreAvailable()).toBe(false);

        publisher.emit('ready');
        subscriber.emit('ready');
        await Promise.resolve();
        expect(isRedisRevocationStoreAvailable()).toBe(false);
        expect(subscriber.subscribe).toHaveBeenCalledTimes(1);
    });

    it('starts publisher and subscriber initial connections concurrently', async () => {
        const publisher = eventedRedisClient();
        const subscriber = eventedRedisClient();
        let releasePublisher: (() => void) | undefined;
        publisher.connect.mockImplementationOnce(() => new Promise<void>((resolve) => {
            releasePublisher = () => {
                publisher.status = 'ready';
                publisher.emit('ready');
                resolve();
            };
        }));
        mockRedisConstructor
            .mockImplementationOnce(function () { return publisher; })
            .mockImplementationOnce(function () { return subscriber; });

        const initialization = initCacheInvalidator();
        await Promise.resolve();

        expect(publisher.connect).toHaveBeenCalledOnce();
        expect(subscriber.connect).toHaveBeenCalledOnce();
        releasePublisher?.();
        await initialization;
        await closeCacheInvalidator();
    });

    it('cancels reconnecting clients without waiting for an unavailable Redis server', async () => {
        const publisher = eventedRedisClient(new Error('publisher unavailable'));
        const subscriber = eventedRedisClient(new Error('subscriber unavailable'));
        mockRedisConstructor
            .mockImplementationOnce(function () { return publisher; })
            .mockImplementationOnce(function () { return subscriber; });
        await initCacheInvalidator();

        await closeCacheInvalidator();

        expect(publisher.quit).not.toHaveBeenCalled();
        expect(subscriber.quit).not.toHaveBeenCalled();
        expect(publisher.disconnect).toHaveBeenCalledOnce();
        expect(subscriber.disconnect).toHaveBeenCalledOnce();
        expect(isRedisRevocationStoreAvailable()).toBe(false);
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
