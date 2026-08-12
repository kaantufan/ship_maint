import { beforeEach, describe, expect, it, vi } from 'vitest';

const redis = vi.hoisted(() => ({
    set: vi.fn(),
    eval: vi.fn(),
}));

vi.mock('../queues', () => ({ getRedisConnection: () => redis }));

import { createRedisMobileChallengeStore, MobileChallengeStoreUnavailableError } from './mobileChallengeStore';

type RedisChallengeTestClient = {
    set: (...args: unknown[]) => Promise<unknown>;
    eval: (...args: unknown[]) => Promise<unknown>;
};

describe('mobile challenge store', () => {
    beforeEach(() => vi.clearAllMocks());

    it('uses a bounded NX record and atomically consumes it once', async () => {
        const record = { deviceId: 'device-1', challengeDigest: 'a'.repeat(64) };
        redis.set.mockResolvedValue('OK');
        redis.eval.mockResolvedValue(JSON.stringify(record));
        const store = createRedisMobileChallengeStore(() => redis as RedisChallengeTestClient);

        await store.store(record.deviceId, record);
        await expect(store.consume(record.deviceId)).resolves.toEqual(record);
        expect(redis.set).toHaveBeenCalledWith(
            'mobile:auth:challenge:device-1',
            expect.any(String),
            'EX',
            120,
            'NX',
        );
        expect(redis.eval).toHaveBeenCalledWith(
            expect.stringContaining("redis.call('DEL', KEYS[1])"),
            1,
            'mobile:auth:challenge:device-1',
        );
    });

    it('fails closed instead of making a replayable in-process fallback when Redis is unavailable or the key collides', async () => {
        const unavailable = createRedisMobileChallengeStore(() => null);
        await expect(unavailable.consume('device-1')).rejects.toBeInstanceOf(MobileChallengeStoreUnavailableError);

        redis.set.mockResolvedValue(null);
        const colliding = createRedisMobileChallengeStore(() => redis as RedisChallengeTestClient);
        await expect(colliding.store('device-1', { deviceId: 'device-1', challengeDigest: 'a'.repeat(64) }))
            .rejects.toBeInstanceOf(MobileChallengeStoreUnavailableError);
    });
});
