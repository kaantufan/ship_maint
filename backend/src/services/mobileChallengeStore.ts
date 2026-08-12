import { getRedisConnection } from '../queues';

const MOBILE_CHALLENGE_PREFIX = 'mobile:auth:challenge:';
const MOBILE_CHALLENGE_TTL_SECONDS = 120;
const MAX_SERIALIZED_CHALLENGE_BYTES = 1_024;
const REDIS_COMMAND_TIMEOUT_MS = 1_000;

export type MobileChallengeRecord = {
    deviceId: string;
    challengeDigest: string;
};

export type MobileChallengeStore = {
    store(deviceId: string, record: MobileChallengeRecord): Promise<void>;
    consume(deviceId: string): Promise<MobileChallengeRecord | null>;
};

type RedisChallengeClient = {
    status?: string;
    set(...args: unknown[]): Promise<unknown>;
    eval(...args: unknown[]): Promise<unknown>;
};

export class MobileChallengeStoreUnavailableError extends Error {
    constructor() {
        super('Mobile challenge store is unavailable');
        this.name = 'MobileChallengeStoreUnavailableError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

function challengeKey(deviceId: string): string {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(deviceId)) throw new MobileChallengeStoreUnavailableError();
    return `${MOBILE_CHALLENGE_PREFIX}${deviceId}`;
}

function withTimeout<T>(work: Promise<T>): Promise<T> {
    return Promise.race([
        work,
        new Promise<T>((_resolve, reject) => setTimeout(() => reject(new MobileChallengeStoreUnavailableError()), REDIS_COMMAND_TIMEOUT_MS)),
    ]);
}

function requireReadyRedis(connection: () => RedisChallengeClient | null): RedisChallengeClient {
    const client = connection();
    if (!client || (client.status && client.status !== 'ready' && client.status !== 'connect')) {
        throw new MobileChallengeStoreUnavailableError();
    }
    return client;
}

function parseRecord(raw: unknown): MobileChallengeRecord | null {
    if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > MAX_SERIALIZED_CHALLENGE_BYTES) return null;
    try {
        const value = JSON.parse(raw) as Record<string, unknown>;
        if (
            !value || typeof value !== 'object' || Array.isArray(value)
            || typeof value.deviceId !== 'string' || value.deviceId.length < 1 || value.deviceId.length > 128
            || typeof value.challengeDigest !== 'string' || !/^[a-f0-9]{64}$/.test(value.challengeDigest)
            || Object.keys(value).some((key) => key !== 'deviceId' && key !== 'challengeDigest')
        ) return null;
        return { deviceId: value.deviceId, challengeDigest: value.challengeDigest };
    } catch {
        return null;
    }
}

export function createRedisMobileChallengeStore(
    connection: () => RedisChallengeClient | null = () => getRedisConnection() as unknown as RedisChallengeClient | null,
): MobileChallengeStore {
    return {
        async store(deviceId, record): Promise<void> {
            if (record.deviceId !== deviceId || !/^[a-f0-9]{64}$/.test(record.challengeDigest)) {
                throw new MobileChallengeStoreUnavailableError();
            }
            const serialized = JSON.stringify(record);
            if (Buffer.byteLength(serialized, 'utf8') > MAX_SERIALIZED_CHALLENGE_BYTES) throw new MobileChallengeStoreUnavailableError();
            try {
                const result = await withTimeout(requireReadyRedis(connection).set(
                    challengeKey(deviceId), serialized, 'EX', MOBILE_CHALLENGE_TTL_SECONDS, 'NX',
                ));
                if (result !== 'OK') throw new MobileChallengeStoreUnavailableError();
            } catch (error) {
                if (error instanceof MobileChallengeStoreUnavailableError) throw error;
                throw new MobileChallengeStoreUnavailableError();
            }
        },
        async consume(deviceId): Promise<MobileChallengeRecord | null> {
            try {
                const raw = await withTimeout(requireReadyRedis(connection).eval(
                    "local value = redis.call('GET', KEYS[1]); if value then redis.call('DEL', KEYS[1]); end; return value",
                    1,
                    challengeKey(deviceId),
                ));
                return parseRecord(raw);
            } catch (error) {
                if (error instanceof MobileChallengeStoreUnavailableError) throw error;
                throw new MobileChallengeStoreUnavailableError();
            }
        },
    };
}

export const mobileChallengeStore = createRedisMobileChallengeStore();
