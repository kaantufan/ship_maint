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
 *
 * This module owns both the publisher and subscriber ioredis connections. Both
 * must be SEPARATE clients — a client in subscribe mode cannot issue commands.
 *
 * Fallback policy: if Redis is unavailable at boot, or if a publish call fails
 * at runtime, the error is logged at WARN level and swallowed. The local Map
 * invalidation in auth.ts still fires unconditionally, so the calling instance
 * is always up-to-date. Other instances remain stale until their 10-second L1
 * TTL expires — the same behaviour as V7.1.
 */

import Redis from 'ioredis';
import logger from '../config/logger';

export const CACHE_INVALIDATE_CHANNEL = 'user-cache:invalidate';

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
};

let pubClient: Redis | null = null;
let subClient: Redis | null = null;

// Callback registered by auth.ts — called when an invalidation message arrives
// on this instance from another instance.
let _onInvalidate: ((userId: string) => void) | null = null;

/**
 * Register a callback that is invoked whenever a remote invalidation message
 * arrives. Called once during application bootstrap (from auth.ts or index.ts).
 */
export function onRemoteInvalidation(callback: (userId: string) => void): void {
    _onInvalidate = callback;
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

/**
 * Access-token revocation backed by Redis (reuses the pub/sub publisher client,
 * which is a normal command-capable connection — only the subscriber client is in
 * subscribe mode). Keys carry a PX TTL = the token's remaining lifetime so they
 * self-expire. If Redis is unavailable both calls degrade gracefully (set is a
 * no-op; check returns false) and authService's in-memory list still covers the
 * single-instance case.
 */
const REVOKED_TOKEN_PREFIX = 'revoked:at:';

export async function redisSetRevokedToken(tokenHash: string, ttlMs: number): Promise<void> {
    if (!pubClient || ttlMs <= 0) return;
    try {
        await pubClient.set(`${REVOKED_TOKEN_PREFIX}${tokenHash}`, '1', 'PX', ttlMs);
    } catch (err: any) {
        logger.warn('redisSetRevokedToken failed — revocation is local-only on this instance', { error: err?.message });
    }
}

export async function redisIsRevokedToken(tokenHash: string): Promise<boolean> {
    if (!pubClient) return false;
    try {
        return (await pubClient.exists(`${REVOKED_TOKEN_PREFIX}${tokenHash}`)) === 1;
    } catch (err: any) {
        logger.warn('redisIsRevokedToken check failed — treating as not-revoked', { error: err?.message });
        return false;
    }
}

/**
 * Initialize both the publisher and subscriber Redis clients and subscribe to
 * the invalidation channel. Call this once after Redis availability is confirmed
 * (inside the `if (redisOk)` block in index.ts).
 *
 * If either connection fails, logs at WARN and returns without throwing — the
 * rest of the application continues operating with local-only cache invalidation.
 */
export async function initCacheInvalidator(): Promise<void> {
    try {
        pubClient = new Redis({ ...redisConfig });
        pubClient.on('error', (err) => {
            logger.warn('cacheInvalidator publisher error', { error: err.message });
        });
        await pubClient.connect();
        logger.info('cacheInvalidator: publisher connected');
    } catch (err: any) {
        logger.warn('cacheInvalidator: publisher connect failed — falling back to local-only invalidation', {
            error: err?.message,
        });
        pubClient = null;
        return;
    }

    try {
        subClient = new Redis({ ...redisConfig });
        subClient.on('error', (err) => {
            logger.warn('cacheInvalidator subscriber error', { error: err.message });
        });
        await subClient.connect();

        await subClient.subscribe(CACHE_INVALIDATE_CHANNEL);

        subClient.on('message', (channel: string, userId: string) => {
            if (channel === CACHE_INVALIDATE_CHANNEL && userId && _onInvalidate) {
                _onInvalidate(userId);
            }
        });

        logger.info('cacheInvalidator: subscriber connected and listening on', {
            channel: CACHE_INVALIDATE_CHANNEL,
        });
    } catch (err: any) {
        logger.warn('cacheInvalidator: subscriber connect failed — cross-instance invalidation disabled', {
            error: err?.message,
        });
        subClient = null;
        // Publisher is still up; publish calls will fire but nothing subscribes on this instance.
        // Other instances' subscribers still work, which is acceptable.
    }
}

/**
 * Gracefully close both connections (called on process shutdown).
 */
export async function closeCacheInvalidator(): Promise<void> {
    const promises: Promise<string>[] = [];
    if (pubClient) promises.push(pubClient.quit());
    if (subClient) promises.push(subClient.quit());
    await Promise.allSettled(promises);
    pubClient = null;
    subClient = null;
}

/**
 * Exposed for unit tests only — resets module state between tests.
 * @internal
 */
export function _resetCacheInvalidatorForTesting(): void {
    pubClient = null;
    subClient = null;
    _onInvalidate = null;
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
