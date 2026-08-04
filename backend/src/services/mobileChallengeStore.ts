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
    store(deviceId: string, value: MobileChallengeRecord): Promise<void>;
    consume(deviceId: string): Promise<MobileChallengeRecord | null>;
};

type RedisChallengeClient = {
    status?: string;
    set(key: string, value: string, expiryMode: 'EX', ttlSeconds: number, setMode: 'NX'): Promise<string | null>;
    eval(script: string, keyCount: number, key: string): Promise<unknown>;
};

export class MobileChallengeStoreUnavailableError extends Error {
    constructor() {
        super('Mobile challenge store is unavailable');
        this.name = 'MobileChallengeStoreUnavailableError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

function challengeKey(deviceId: string): string {
    if (!/^[0-9a-f-]{36}$/i.test(deviceId)) throw new MobileChallengeStoreUnavailableError();
    return `${MOBILE_CHALLENGE_PREFIX}${deviceId}`;
}

async function boundedRedisCommand<T>(operation: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new MobileChallengeStoreUnavailableError()), REDIS_COMMAND_TIMEOUT_MS);
        operation.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error) => {
                clearTimeout(timer);
                reject(error);
            },
        );
    });
}

function requireReadyRedis(connection: () => RedisChallengeClient | null): RedisChallengeClient {
    const redis = connection();
    if (!redis || (redis.status !== undefined && redis.status !== 'ready')) {
        throw new MobileChallengeStoreUnavailableError();
    }
    return redis;
}

function parseRecord(raw: unknown): MobileChallengeRecord | null {
    if (typeof raw !== 'string' || raw.length === 0 || Buffer.byteLength(raw, 'utf8') > MAX_SERIALIZED_CHALLENGE_BYTES) {
        return null;
    }
    try {
        const value = JSON.parse(raw) as Partial<MobileChallengeRecord>;
        if (
            !value
            || typeof value !== 'object'
            || typeof value.deviceId !== 'string'
            || typeof value.challengeDigest !== 'string'
            || !/^[0-9a-f-]{36}$/i.test(value.deviceId)
            || !/^[a-f0-9]{64}$/.test(value.challengeDigest)
        ) {
            return null;
        }
        return value as MobileChallengeRecord;
    } catch {
        return null;
    }
}

export function createRedisMobileChallengeStore(
    connection: () => RedisChallengeClient | null = () => getRedisConnection() as unknown as RedisChallengeClient | null,
): MobileChallengeStore {
    return {
        async store(deviceId, value): Promise<void> {
            const redis = requireReadyRedis(connection);
            const serialized = JSON.stringify(value);
            if (Buffer.byteLength(serialized, 'utf8') > MAX_SERIALIZED_CHALLENGE_BYTES) {
                throw new MobileChallengeStoreUnavailableError();
            }
            try {
                const stored = await boundedRedisCommand(redis.set(
                    challengeKey(deviceId),
                    serialized,
                    'EX',
                    MOBILE_CHALLENGE_TTL_SECONDS,
                    'NX',
                ));
                if (stored !== 'OK') throw new MobileChallengeStoreUnavailableError();
            } catch (error) {
                if (error instanceof MobileChallengeStoreUnavailableError) throw error;
                throw new MobileChallengeStoreUnavailableError();
            }
        },

        async consume(deviceId): Promise<MobileChallengeRecord | null> {
            const redis = requireReadyRedis(connection);
            try {
                // One Redis command is required here. GET followed by DEL would
                // let two backend processes authenticate the same challenge.
                const raw = await boundedRedisCommand(redis.eval(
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
