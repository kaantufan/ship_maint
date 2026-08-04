import { beforeEach, describe, expect, it, vi } from 'vitest';

const redis = vi.hoisted(() => ({
    set: vi.fn(),
    eval: vi.fn(),
}));

vi.mock('../queues', () => ({ getRedisConnection: () => redis }));

import { createRedisMobileChallengeStore, MobileChallengeStoreUnavailableError } from './mobileChallengeStore';

describe('Redis mobile challenge store', () => {
    beforeEach(() => vi.clearAllMocks());

    it('stores bounded records with NX+TTL and consumes them with one atomic Redis script', async () => {
        const record = {
            deviceId: '00000000-0000-4000-8000-000000000003',
            challengeDigest: 'b'.repeat(64),
        } as const;
        redis.set.mockResolvedValue('OK');
        redis.eval.mockResolvedValue(JSON.stringify(record));
        const store = createRedisMobileChallengeStore(() => redis as any);

        await store.store(record.deviceId, record);
        const consumed = await store.consume(record.deviceId);

        expect(redis.set).toHaveBeenCalledWith(
            `mobile:auth:challenge:${record.deviceId}`,
            expect.any(String),
            'EX',
            120,
            'NX',
        );
        expect(redis.eval).toHaveBeenCalledWith(
            expect.stringContaining("redis.call('DEL', KEYS[1])"),
            1,
            `mobile:auth:challenge:${record.deviceId}`,
        );
        expect(consumed).toEqual(record);
    });

    it('fails closed when Redis is unavailable or refuses a colliding key', async () => {
        const unavailable = createRedisMobileChallengeStore(() => null);
        await expect(unavailable.consume('device-1')).rejects.toBeInstanceOf(MobileChallengeStoreUnavailableError);

        const disconnected = createRedisMobileChallengeStore(() => ({ ...redis, status: 'reconnecting' }) as any);
        await expect(disconnected.consume('device-1')).rejects.toBeInstanceOf(MobileChallengeStoreUnavailableError);
        expect(redis.eval).not.toHaveBeenCalled();

        redis.set.mockResolvedValue(null);
        const colliding = createRedisMobileChallengeStore(() => redis as any);
        await expect(colliding.store('00000000-0000-4000-8000-000000000003', {
            deviceId: '00000000-0000-4000-8000-000000000003',
            challengeDigest: 'b'.repeat(64),
        }))
            .rejects.toBeInstanceOf(MobileChallengeStoreUnavailableError);
    });
});
