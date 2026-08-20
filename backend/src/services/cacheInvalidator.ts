/**
 * Redis pub/sub user-cache invalidation service (R3)
 *
 * Problem: the auth middleware keeps an in-memory L1 user cache with a 60-second
 * TTL. In a multi-instance deployment, a role or status change applied on
 * instance A is invisible to instance B until either the TTL expires or the user
 * re-authenticates — a window that can exceed 60 seconds.
 *
 * Solution (two-layer):
 *  1. Reduce the L1 TTL to 10 seconds (configured in auth.ts).
 *  2. On every cache invalidation, publish the userId to the
 *     "user-cache:invalidate" Redis channel so ALL instances clear their local
 *     entry within ~10 ms.
 *  3. Personnel security mutations use a separate "user-socket:revoke"
 *     channel carrying companyId + userId. Socket revocation is intentionally
 *     distinct so harmless profile/cache refreshes do not disconnect users.
 *
 * This module owns both the publisher and subscriber ioredis connections. Both
 * must be SEPARATE clients — a client in subscribe mode cannot issue commands.
 *
 * Fallback policy: cache-invalidation publishes remain best-effort because the
 * local Map is always cleared. Access-token revocation lookups are different:
 * an unavailable or ambiguous Redis decision must fail closed so a revoked
 * bearer cannot become valid again after a process restart.
 */

import Redis from 'ioredis';
import logger from '../config/logger';

export const CACHE_INVALIDATE_CHANNEL = 'user-cache:invalidate';
export const SOCKET_REVOKE_CHANNEL = 'user-socket:revoke';

export interface SocketRevocationEvent {
    companyId: string;
    userId: string;
    reason: string;
}

// Redis config mirrors queues/index.ts so all instances connect to the same server.
const redisConfig = {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD || undefined,
    db: parseInt(process.env.REDIS_DB || '0', 10),
    // Don't use maxRetriesPerRequest:null — that's required only for BullMQ.
    // For pub/sub we want a fast fail on publish and a normal reconnect on sub.
    enableReadyCheck: false,
    lazyConnect: true,
    retryStrategy: (attempt: number) => Math.min(Math.max(attempt, 1) * 250, 5_000),
};

let pubClient: Redis | null = null;
let subClient: Redis | null = null;
let shuttingDown = false;
let subscriberSubscription: Promise<void> | null = null;

export class RevocationStoreUnavailableError extends Error {
    readonly code = 'REVOCATION_STORE_UNAVAILABLE';

    constructor(message = 'Redis revocation store unavailable') {
        super(message);
        this.name = 'RevocationStoreUnavailableError';
    }
}

export function isRedisRevocationStoreAvailable(): boolean {
    return pubClient?.status === 'ready';
}

// Local consumers registered by auth.ts and Socket.IO. A Set is intentional:
// replacing a single callback would let the later registration silently disable
// either HTTP cache invalidation or open-socket revocation.
const invalidationListeners = new Set<(userId: string) => void>();
const socketRevocationListeners = new Set<(event: SocketRevocationEvent) => void>();

/**
 * Register a callback that is invoked whenever a remote invalidation message
 * arrives. Multiple independent consumers may register during bootstrap.
 */
export function onRemoteInvalidation(callback: (userId: string) => void): void {
    invalidationListeners.add(callback);
}

/** Register a cross-instance open-socket revocation consumer. */
export function onRemoteSocketRevocation(
    callback: (event: SocketRevocationEvent) => void,
): void {
    socketRevocationListeners.add(callback);
}

/**
 * Publish a cache-invalidation event for a single user.
 *
 * Fires-and-forgets: any Redis error is caught, logged at WARN, and ignored so
 * that a Redis outage never blocks the caller.
 *
 * Returns true if the publish succeeded, false if Redis was unavailable.
 */
export async function publishUserCacheInvalidation(userId: string): Promise<boolean> {
    if (!pubClient) return false;
    try {
        await pubClient.publish(CACHE_INVALIDATE_CHANNEL, userId);
        return true;
    } catch (err: any) {
        logger.warn('user-cache publish failed — degraded to local-only invalidation', {
            userId,
            error: err?.message,
        });
        return false;
    }
}

/** Publish a tenant/user-scoped socket revocation to every backend instance. */
export async function publishUserSocketRevocation(
    event: SocketRevocationEvent,
): Promise<boolean> {
    if (!pubClient) return false;
    try {
        await pubClient.publish(SOCKET_REVOKE_CHANNEL, JSON.stringify(event));
        return true;
    } catch (err: any) {
        logger.warn('user-socket revocation publish failed — degraded to local-only disconnect', {
            companyId: event.companyId,
            userId: event.userId,
            error: err?.message,
        });
        return false;
    }
}

/**
 * Access-token revocation backed by Redis (reuses the pub/sub publisher client,
 * which is a normal command-capable connection — only the subscriber client is in
 * subscribe mode). Keys carry a PX TTL = the token's remaining lifetime so they
 * self-expire. Logout writes require a Redis acknowledgement before success so
 * another or restarted instance cannot lose the decision. Reads distinguish a
 * healthy cache miss from unavailable or unknown infrastructure state and fail
 * closed for the latter.
 */
const REVOKED_TOKEN_PREFIX = 'revoked:at:';

export async function redisSetRevokedToken(tokenHash: string, ttlMs: number): Promise<void> {
    if (ttlMs <= 0) return;
    if (!isRedisRevocationStoreAvailable()) {
        logger.warn('Access-token revocation write unavailable; logout will fail closed', {
            code: 'REVOCATION_STORE_UNAVAILABLE',
            redisStatus: pubClient?.status ?? 'not-initialized',
            reason: 'client-not-ready',
        });
        throw new RevocationStoreUnavailableError();
    }
    let result: string | null;
    try {
        result = await pubClient!.set(`${REVOKED_TOKEN_PREFIX}${tokenHash}`, '1', 'PX', ttlMs);
    } catch (error: unknown) {
        logger.warn('Access-token revocation write unavailable; logout will fail closed', {
            code: 'REVOCATION_STORE_UNAVAILABLE',
            redisStatus: pubClient?.status ?? 'not-initialized',
            reason: 'write-failed',
            errorName: error instanceof Error ? error.name : 'UnknownError',
        });
        throw new RevocationStoreUnavailableError();
    }
    if (result !== 'OK') {
        logger.warn('Access-token revocation write unavailable; logout will fail closed', {
            code: 'REVOCATION_STORE_UNAVAILABLE',
            redisStatus: pubClient?.status ?? 'not-initialized',
            reason: 'unexpected-response',
        });
        throw new RevocationStoreUnavailableError();
    }
}

export async function redisIsRevokedToken(tokenHash: string): Promise<boolean> {
    if (!isRedisRevocationStoreAvailable()) {
        logger.warn('Access-token revocation lookup unavailable; authentication will fail closed', {
            code: 'REVOCATION_STORE_UNAVAILABLE',
            redisStatus: pubClient?.status ?? 'not-initialized',
            reason: 'client-not-ready',
        });
        throw new RevocationStoreUnavailableError();
    }

    let result: number;
    try {
        result = await pubClient!.exists(`${REVOKED_TOKEN_PREFIX}${tokenHash}`);
    } catch (error: unknown) {
        logger.warn('Access-token revocation lookup unavailable; authentication will fail closed', {
            code: 'REVOCATION_STORE_UNAVAILABLE',
            redisStatus: pubClient?.status ?? 'not-initialized',
            reason: 'lookup-failed',
            errorName: error instanceof Error ? error.name : 'UnknownError',
        });
        throw new RevocationStoreUnavailableError();
    }

    if (result === 0) return false;
    if (result === 1) return true;

    logger.warn('Access-token revocation lookup unavailable; authentication will fail closed', {
        code: 'REVOCATION_STORE_UNAVAILABLE',
        redisStatus: pubClient?.status ?? 'not-initialized',
        reason: 'unexpected-response',
    });
    throw new RevocationStoreUnavailableError();
}

/** Fail-closed variant used by realtime authorization. */
export async function redisIsRevokedTokenStrict(tokenHash: string): Promise<boolean> {
    return redisIsRevokedToken(tokenHash);
}

/** Check many access-token digests in one Redis round-trip. */
export async function redisFindRevokedTokens(tokenHashes: string[]): Promise<Set<string>> {
    const unique = [...new Set(tokenHashes)];
    if (unique.length === 0) return new Set();
    if (!pubClient) throw new Error('Redis revocation store unavailable');
    try {
        const revoked = new Set<string>();
        for (let offset = 0; offset < unique.length; offset += 500) {
            const chunk = unique.slice(offset, offset + 500);
            const values = await pubClient.mget(
                ...chunk.map((hash) => `${REVOKED_TOKEN_PREFIX}${hash}`),
            );
            chunk.forEach((hash, index) => {
                if (values[index] !== null) revoked.add(hash);
            });
        }
        return revoked;
    } catch (err: any) {
        logger.warn('redisFindRevokedTokens failed — socket sweep will fail closed', {
            error: err?.message,
        });
        throw err;
    }
}

/**
 * Initialize both the publisher and subscriber Redis clients and subscribe to
 * the invalidation channel. Call this once during startup regardless of the
 * one-time Redis probe so the clients can recover after a cold-start outage.
 *
 * Initial connection failure is non-fatal, but the clients remain alive and use
 * bounded ioredis reconnect backoff. Authentication/readiness stay fail-closed
 * until the publisher emits `ready` and can acknowledge revocation decisions.
 */
export async function initCacheInvalidator(): Promise<void> {
    if (pubClient || subClient) return;
    shuttingDown = false;

    const subscribeWhenReady = async (client: Redis): Promise<void> => {
        if (shuttingDown || client !== subClient || client.status !== 'ready') return;
        if (subscriberSubscription) return subscriberSubscription;

        const subscription = client
            .subscribe(CACHE_INVALIDATE_CHANNEL, SOCKET_REVOKE_CHANNEL)
            .then(() => {
                logger.info('cacheInvalidator: subscriber connected and listening on', {
                    channels: [CACHE_INVALIDATE_CHANNEL, SOCKET_REVOKE_CHANNEL],
                });
            })
            .catch((error: unknown) => {
                logger.warn('cacheInvalidator subscriber subscribe failed; reconnect will retry', {
                    errorName: error instanceof Error ? error.name : 'UnknownError',
                });
            })
            .finally(() => {
                if (subscriberSubscription === subscription) subscriberSubscription = null;
            });
        subscriberSubscription = subscription;
        return subscription;
    };

    pubClient = new Redis({ ...redisConfig });
    const publisher = pubClient;
    publisher.on('error', (error) => {
        logger.warn('cacheInvalidator publisher error', { errorName: error.name });
    });
    publisher.on('reconnecting', (delay: number) => {
        logger.warn('cacheInvalidator publisher reconnecting', { delayMs: delay });
    });
    publisher.on('ready', () => {
        if (!shuttingDown && publisher === pubClient) {
            logger.info('cacheInvalidator: publisher ready');
        }
    });

    subClient = new Redis({ ...redisConfig });
    const subscriber = subClient;
    subscriber.on('error', (error) => {
        logger.warn('cacheInvalidator subscriber error', { errorName: error.name });
    });
    subscriber.on('reconnecting', (delay: number) => {
        logger.warn('cacheInvalidator subscriber reconnecting', { delayMs: delay });
    });
    subscriber.on('ready', () => {
        if (!shuttingDown && subscriber === subClient) {
            void subscribeWhenReady(subscriber);
        }
    });
    subscriber.on('message', (channel: string, message: string) => {
        if (channel === CACHE_INVALIDATE_CHANNEL && message) {
            for (const listener of invalidationListeners) listener(message);
            return;
        }
        if (channel === SOCKET_REVOKE_CHANNEL && message) {
            try {
                const event = JSON.parse(message) as Partial<SocketRevocationEvent>;
                if (
                    typeof event.companyId !== 'string'
                    || typeof event.userId !== 'string'
                    || typeof event.reason !== 'string'
                ) {
                    throw new Error('invalid socket revocation payload');
                }
                for (const listener of socketRevocationListeners) {
                    listener(event as SocketRevocationEvent);
                }
            } catch (error) {
                logger.warn('Ignored malformed user-socket revocation event', { error });
            }
        }
    });

    const publisherConnection = publisher.connect()
        .then(() => {
            logger.info('cacheInvalidator: publisher connected');
        })
        .catch((error: unknown) => {
            logger.warn('cacheInvalidator: publisher initial connect failed; reconnect remains active', {
                errorName: error instanceof Error ? error.name : 'UnknownError',
            });
        });
    const subscriberConnection = subscriber.connect()
        .then(() => subscribeWhenReady(subscriber))
        .catch((error: unknown) => {
            logger.warn('cacheInvalidator: subscriber initial connect failed; reconnect remains active', {
                errorName: error instanceof Error ? error.name : 'UnknownError',
            });
        });
    await Promise.all([publisherConnection, subscriberConnection]);
}

/**
 * Gracefully close both connections (called on process shutdown).
 */
export async function closeCacheInvalidator(): Promise<void> {
    shuttingDown = true;
    const publisher = pubClient;
    const subscriber = subClient;
    pubClient = null;
    subClient = null;
    subscriberSubscription = null;
    const promises: Promise<string>[] = [];
    for (const client of [publisher, subscriber]) {
        if (!client) continue;
        if (client.status === 'ready') {
            promises.push(client.quit());
        } else {
            // A reconnecting client cannot acknowledge QUIT. Disconnect clears
            // ioredis's pending retry timer immediately and never waits on Redis.
            client.disconnect();
        }
    }
    await Promise.allSettled(promises);
}

/**
 * Exposed for unit tests only — resets module state between tests.
 * @internal
 */
export function _resetCacheInvalidatorForTesting(): void {
    shuttingDown = false;
    pubClient = null;
    subClient = null;
    subscriberSubscription = null;
    invalidationListeners.clear();
    socketRevocationListeners.clear();
}

/**
 * Exposed for unit tests — inject mock clients.
 * @internal
 */
export function _setCacheInvalidatorClientsForTesting(
    pub: Redis | null,
    sub: Redis | null
): void {
    pubClient = pub;
    subClient = sub;
}
