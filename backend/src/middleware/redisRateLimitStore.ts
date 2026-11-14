import { MemoryStore, type Options, type Store } from 'express-rate-limit';
import type { Redis } from 'ioredis';
import logger from '../config/logger';
import { getRedisConnection } from '../queues';

// The shared BullMQ connection never rejects on its own while Redis is down (commands queue),
// so every call is bounded; a slow Redis must not slow the API down.
const REDIS_TIMEOUT_MS = 250;
// After a failure, skip Redis briefly instead of paying the timeout on every request.
const REDIS_RETRY_AFTER_MS = 5_000;
const WARN_INTERVAL_MS = 60_000;

// INCR, arm the expiry only when the key has none (fixed window anchored at the first hit).
const INCREMENT_SCRIPT = [
    "local count = redis.call('INCR', KEYS[1])",
    "local ttl = redis.call('PTTL', KEYS[1])",
    "if ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); ttl = tonumber(ARGV[1]) end",
    'return {count, ttl}',
].join('\n');

// A bare DECR would recreate an expired key without expiry, or push a fresh window below zero.
const DECREMENT_SCRIPT = "if tonumber(redis.call('GET', KEYS[1]) or '0') > 0 then redis.call('DECR', KEYS[1]) end return 1";

let redisDownUntil = 0;
let lastWarnAt = 0;

function warnThrottled(error: unknown): void {
    const now = Date.now();
    if (now - lastWarnAt < WARN_INTERVAL_MS) return;
    lastWarnAt = now;
    logger.warn('Rate-limit Redis store unavailable; using per-process counters', {
        error: error instanceof Error ? error.message : String(error),
    });
}

/** Runs `work` on the shared Redis connection; undefined means "use the in-process fallback". */
async function withRedis<T>(work: (redis: Redis) => Promise<T>): Promise<T | undefined> {
    if (Date.now() < redisDownUntil) return undefined;
    let timer: NodeJS.Timeout | undefined;
    try {
        const redis = getRedisConnection();
        if (!redis || (redis.status !== 'ready' && redis.status !== 'connect')) return undefined;
        return await Promise.race([
            work(redis),
            new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => reject(new Error('Redis rate-limit call timed out')), REDIS_TIMEOUT_MS);
            }),
        ]);
    } catch (error) {
        redisDownUntil = Date.now() + REDIS_RETRY_AFTER_MS;
        warnThrottled(error);
        return undefined;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * express-rate-limit store shared across API instances and restarts. Never throws: when Redis is
 * absent or failing, that call is served by a per-store in-process MemoryStore.
 */
export function createRateLimitStore(name: string): Store {
    const prefix = `rl:${name}:`;
    let windowMs = 60_000;
    let memory: MemoryStore | undefined;
    // Built lazily so a store that never needs the fallback never starts a MemoryStore timer.
    const fallback = (): MemoryStore => {
        if (!memory) {
            memory = new MemoryStore();
            memory.init({ windowMs } as Options);
        }
        return memory;
    };

    return {
        localKeys: false,
        init(options) {
            windowMs = options.windowMs;
        },
        async increment(key) {
            const hit = await withRedis(async (redis) => {
                const [count, ttl] = (await redis.eval(INCREMENT_SCRIPT, 1, prefix + key, windowMs)) as [number, number];
                if (!(count >= 1) || !Number.isFinite(ttl)) throw new Error('Malformed Redis rate-limit reply');
                return { totalHits: count, resetTime: new Date(Date.now() + ttl) };
            });
            return hit ?? fallback().increment(key);
        },
        async decrement(key) {
            const done = await withRedis((redis) => redis.eval(DECREMENT_SCRIPT, 1, prefix + key));
            if (done === undefined) await fallback().decrement(key);
        },
        async resetKey(key) {
            const done = await withRedis((redis) => redis.del(prefix + key));
            if (done === undefined) await fallback().resetKey(key);
        },
    };
}

/** @internal Test hook: forget the Redis back-off and the warning throttle. */
export function _resetRateLimitStoreStateForTesting(): void {
    redisDownUntil = 0;
    lastWarnAt = 0;
}
