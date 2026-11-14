import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import rateLimit from 'express-rate-limit';
import type { AddressInfo } from 'node:net';

const mocks = vi.hoisted(() => ({ getRedisConnection: vi.fn(), warn: vi.fn() }));
vi.mock('../queues', () => ({ getRedisConnection: mocks.getRedisConnection }));
vi.mock('../config/logger', () => ({ default: { warn: mocks.warn } }));

import { _resetRateLimitStoreStateForTesting, createRateLimitStore } from './redisRateLimitStore';

/** Just enough of Redis for the two Lua scripts: counters with a PX expiry on a fake clock. */
function fakeRedis() {
    const data = new Map<string, { count: number; expiresAt: number }>();
    const live = (key: string) => {
        const entry = data.get(key);
        if (entry && entry.expiresAt <= Date.now()) data.delete(key);
        return data.get(key);
    };
    return {
        status: 'ready',
        data,
        eval: vi.fn(async (script: string, _n: number, key: string, windowMs?: number) => {
            if (script.includes('INCR')) {
                const entry = live(key) ?? { count: 0, expiresAt: Date.now() + Number(windowMs) };
                entry.count += 1;
                data.set(key, entry);
                return [entry.count, entry.expiresAt - Date.now()];
            }
            const entry = live(key);
            if (entry) entry.count -= 1;
            return 1;
        }),
        del: vi.fn(async (key: string) => (data.delete(key) ? 1 : 0)),
    };
}

describe('createRateLimitStore', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-11-14T10:00:00Z'));
        _resetRateLimitStoreStateForTesting();
        mocks.getRedisConnection.mockReset();
        mocks.warn.mockReset();
    });
    afterEach(() => { vi.useRealTimers(); });

    it('increments atomically under an rl:<name>: prefix and expires with the window', async () => {
        const redis = fakeRedis();
        mocks.getRedisConnection.mockReturnValue(redis);
        const store = createRateLimitStore('login');
        store.init!({ windowMs: 60_000 } as never);

        const first = await store.increment('t:1.2.3.4');
        expect(first.totalHits).toBe(1);
        expect(first.resetTime!.getTime()).toBe(Date.now() + 60_000);
        vi.advanceTimersByTime(20_000);
        const second = await store.increment('t:1.2.3.4');
        expect(second.totalHits).toBe(2);
        // The window is anchored at the first hit, later hits do not extend it.
        expect(second.resetTime!.getTime()).toBe(first.resetTime!.getTime());
        expect([...redis.data.keys()]).toEqual(['rl:login:t:1.2.3.4']);

        vi.advanceTimersByTime(41_000);
        expect((await store.increment('t:1.2.3.4')).totalHits).toBe(1);
    });

    it('decrements an existing counter and resetKey deletes it', async () => {
        const redis = fakeRedis();
        mocks.getRedisConnection.mockReturnValue(redis);
        const store = createRateLimitStore('login');
        store.init!({ windowMs: 60_000 } as never);

        await store.increment('k');
        await store.increment('k');
        await store.decrement('k');
        expect(redis.data.get('rl:login:k')!.count).toBe(1);
        await store.resetKey('k');
        expect(redis.data.has('rl:login:k')).toBe(false);
        expect((await store.increment('k')).totalHits).toBe(1);
    });

    it('falls back to in-process counting when Redis is not configured', async () => {
        mocks.getRedisConnection.mockReturnValue(null);
        const store = createRateLimitStore('anon');
        store.init!({ windowMs: 60_000 } as never);

        expect((await store.increment('k')).totalHits).toBe(1);
        expect((await store.increment('k')).totalHits).toBe(2);
        await store.decrement('k');
        expect((await store.increment('k')).totalHits).toBe(2);
        await store.resetKey('k');
        expect((await store.increment('k')).totalHits).toBe(1);
        expect(mocks.warn).not.toHaveBeenCalled();
    });

    it('does not talk to a connection that is not ready', async () => {
        const redis = { ...fakeRedis(), status: 'reconnecting' };
        mocks.getRedisConnection.mockReturnValue(redis);
        const store = createRateLimitStore('anon');

        expect((await store.increment('k')).totalHits).toBe(1);
        expect(redis.eval).not.toHaveBeenCalled();
    });

    it('never throws when Redis errors: serves the call from memory, warns once a minute, backs off', async () => {
        const redis = fakeRedis();
        redis.eval.mockRejectedValue(new Error('ECONNRESET'));
        redis.del.mockRejectedValue(new Error('ECONNRESET'));
        mocks.getRedisConnection.mockReturnValue(redis);
        const store = createRateLimitStore('flaky');
        store.init!({ windowMs: 60_000 } as never);

        expect((await store.increment('k')).totalHits).toBe(1);
        expect(mocks.warn).toHaveBeenCalledTimes(1);
        // Back-off: further calls skip Redis entirely and keep counting in memory.
        expect((await store.increment('k')).totalHits).toBe(2);
        await expect(store.decrement('k')).resolves.toBeUndefined();
        await expect(store.resetKey('k')).resolves.toBeUndefined();
        expect(redis.eval).toHaveBeenCalledTimes(1);

        // After the back-off a failure is retried, but the warning stays throttled.
        vi.advanceTimersByTime(6_000);
        await store.increment('k');
        expect(redis.eval).toHaveBeenCalledTimes(2);
        expect(mocks.warn).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(61_000);
        await store.resetKey('k');
        expect(mocks.warn).toHaveBeenCalledTimes(2);
    });

    it('treats a malformed reply, a hung call and a throwing connection getter as unavailable', async () => {
        const redis = fakeRedis();
        mocks.getRedisConnection.mockReturnValue(redis);
        const store = createRateLimitStore('weird');
        store.init!({ windowMs: 60_000 } as never);

        redis.eval.mockResolvedValueOnce('nonsense' as never);
        expect((await store.increment('a')).totalHits).toBe(1);

        _resetRateLimitStoreStateForTesting();
        redis.eval.mockImplementationOnce(() => new Promise<never>(() => undefined));
        const pending = store.increment('b');
        await vi.advanceTimersByTimeAsync(300);
        expect((await pending).totalHits).toBe(1);

        _resetRateLimitStoreStateForTesting();
        mocks.getRedisConnection.mockImplementation(() => { throw new Error('boom'); });
        expect((await store.increment('c')).totalHits).toBe(1);
    });

    it('drives a real express-rate-limit instance, including skipSuccessfulRequests', async () => {
        vi.useRealTimers();
        const redis = fakeRedis();
        mocks.getRedisConnection.mockReturnValue(redis);
        const app = express();
        app.use(rateLimit({
            windowMs: 60_000,
            max: 2,
            skipSuccessfulRequests: true,
            store: createRateLimitStore('http'),
            validate: false,
            keyGenerator: () => 'k',
        }));
        app.get('/ok', (_req, res) => res.sendStatus(200));
        app.get('/fail', (_req, res) => res.sendStatus(401));
        const server = app.listen(0, '127.0.0.1');
        await new Promise<void>((resolve) => server.once('listening', resolve));
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        try {
            for (let i = 0; i < 4; i++) expect((await fetch(`${base}/ok`)).status).toBe(200);
            expect((await fetch(`${base}/fail`)).status).toBe(401);
            expect((await fetch(`${base}/fail`)).status).toBe(401);
            expect((await fetch(`${base}/fail`)).status).toBe(429);
        } finally {
            server.close();
        }
    });
});
