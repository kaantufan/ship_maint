import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../utils/errors';
import {
    RedisRateLimitStore,
    type RedisRateLimitClient,
} from './redisRateLimitStore';

class FaithfulRedisRateLimitClient implements RedisRateLimitClient {
    readonly values = new Map<string, { value: number; expiresAt: number }>();
    readonly observedKeys: string[] = [];
    now = 1_000_000;

    async eval(_script: string, numberOfKeys: number, ...args: Array<string | number>): Promise<unknown> {
        expect(numberOfKeys).toBe(1);
        const key = String(args[0]);
        this.observedKeys.push(key);
        const operation = String(args.at(-1));
        const current = this.values.get(key);
        if (current && current.expiresAt <= this.now) this.values.delete(key);

        if (operation === 'increment') {
            expect(_script).toContain("redis.call('INCR', KEYS[1])");
            expect(_script).toContain("redis.call('PEXPIRE', KEYS[1], ARGV[1])");
            const windowMs = Number(args[1]);
            const live = this.values.get(key);
            const next = live
                ? { value: live.value + 1, expiresAt: live.expiresAt }
                : { value: 1, expiresAt: this.now + windowMs };
            this.values.set(key, next);
            return [next.value, next.expiresAt - this.now];
        }

        if (operation === 'decrement') {
            const live = this.values.get(key);
            if (live) live.value = Math.max(0, live.value - 1);
            return 1;
        }

        throw new Error(`Unsupported script operation: ${operation}`);
    }

    async get(key: string): Promise<string | null> {
        const live = this.values.get(key);
        if (!live || live.expiresAt <= this.now) {
            this.values.delete(key);
            return null;
        }
        return String(live.value);
    }

    async pttl(key: string): Promise<number> {
        const live = this.values.get(key);
        return live ? Math.max(0, live.expiresAt - this.now) : -2;
    }

    async del(key: string): Promise<number> {
        return this.values.delete(key) ? 1 : 0;
    }
}

describe('RedisRateLimitStore', () => {
    let redis: FaithfulRedisRateLimitClient;

    beforeEach(() => {
        redis = new FaithfulRedisRateLimitClient();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    function createStore(overrides: Partial<ConstructorParameters<typeof RedisRateLimitStore>[0]> = {}) {
        return new RedisRateLimitStore({
            limiterName: 'auth',
            windowMs: 60_000,
            environment: 'test',
            clientProvider: () => redis,
            failureMode: 'closed',
            ...overrides,
        });
    }

    it('atomically increments a counter and preserves its original expiry', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(redis.now);
        const store = createStore();

        const first = await store.increment('tenant@example.com:203.0.113.5');
        redis.now += 5_000;
        vi.setSystemTime(redis.now);
        const second = await store.increment('tenant@example.com:203.0.113.5');

        expect(first.totalHits).toBe(1);
        expect(first.resetTime?.getTime()).toBe(1_060_000);
        expect(second.totalHits).toBe(2);
        expect(second.resetTime?.getTime()).toBe(1_060_000);
    });

    it('shares counters across store instances through the same Redis client', async () => {
        const firstInstance = createStore();
        const secondInstance = createStore();

        await firstInstance.increment('same-client');
        const result = await secondInstance.increment('same-client');

        expect(result.totalHits).toBe(2);
        expect(redis.values).toHaveLength(1);
    });

    it('resets only the hashed limiter key', async () => {
        const store = createStore();
        await store.increment('client-a');
        await store.increment('client-b');

        await store.resetKey('client-a');

        expect(await store.get('client-a')).toBeUndefined();
        expect((await store.get('client-b'))?.totalHits).toBe(1);
    });

    it('never places the raw client, token, tenant or email identifier in Redis keys', async () => {
        const rawIdentifier = 'tenant-secret:user@example.com:Bearer-gemi_supersecret';
        const store = createStore({ limiterName: 'api-key' });

        await store.increment(rawIdentifier);

        expect(redis.observedKeys).toHaveLength(1);
        expect(redis.observedKeys[0]).toMatch(/^neryth:rate-limit:test:api-key:[a-f0-9]{64}$/);
        expect(redis.observedKeys[0]).not.toContain('tenant-secret');
        expect(redis.observedKeys[0]).not.toContain('user@example.com');
        expect(redis.observedKeys[0]).not.toContain('gemi_supersecret');
    });

    it('fails closed with a normalized 503-compatible HttpError when Redis is unavailable', async () => {
        const store = createStore({ clientProvider: () => null });

        await expect(store.increment('client')).rejects.toMatchObject({
            statusCode: 503,
            code: 'SERVICE_UNAVAILABLE',
        } satisfies Partial<HttpError>);
    });

    it('fails closed when an existing Redis connection does not answer before the command deadline', async () => {
        vi.useFakeTimers();
        const neverResolvingClient = {
            ...redis,
            eval: vi.fn(() => new Promise<unknown>(() => undefined)),
        } as unknown as RedisRateLimitClient;
        const store = createStore({
            clientProvider: () => neverResolvingClient,
            commandTimeoutMs: 25,
        });

        const pending = store.increment('client');
        const assertion = expect(pending).rejects.toMatchObject({
            statusCode: 503,
            code: 'SERVICE_UNAVAILABLE',
        } satisfies Partial<HttpError>);
        await vi.advanceTimersByTimeAsync(25);
        await assertion;
    });

    it('uses a bounded local emergency counter and emits one degradation event', async () => {
        const warn = vi.fn();
        const store = createStore({
            clientProvider: () => null,
            failureMode: 'emergency-local',
            emergencyEntryLimit: 2,
            logger: { warn },
        });

        expect((await store.increment('client-a')).totalHits).toBe(1);
        expect((await store.increment('client-a')).totalHits).toBe(2);
        await store.increment('client-b');
        await store.increment('client-c');

        expect(store.isDegraded()).toBe(true);
        expect(store.emergencySize()).toBeLessThanOrEqual(2);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith('SECURITY_RATE_STORE_DEGRADED', expect.objectContaining({ limiter: 'auth' }));
    });

    it('uses one process-wide emergency counter that key rotation cannot reset', async () => {
        const store = createStore({
            clientProvider: () => null,
            failureMode: 'emergency-local',
            emergencyScope: 'global',
            logger: { warn: vi.fn() },
        });

        expect((await store.increment('client-a')).totalHits).toBe(1);
        expect((await store.increment('client-b')).totalHits).toBe(2);
        expect((await store.increment('client-c')).totalHits).toBe(3);
        expect(store.emergencySize()).toBe(1);
    });
});
