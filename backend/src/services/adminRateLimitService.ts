import crypto from 'crypto';
import { config } from '../config';
import { getRedisConnection } from '../queues';

/**
 * Platform-admin authentication attempt accounting.
 *
 * Counters live in Redis so every backend instance enforces the same budget.
 * Production fails closed: when Redis is not ready, callers receive
 * AdminAuthAttemptStoreUnavailableError and must refuse the authentication
 * step instead of silently running without brute-force limits. Development
 * and test processes without Redis fall back to a process-local store.
 *
 * Buckets:
 * - password login, per email+IP pair (bot and credential failures)
 * - password login, per email across all IPs (credential failures only, so an
 *   unauthenticated caller who cannot pass bot verification cannot lock the
 *   administrator out)
 * - MFA, per challenge token (jti) and per administrator across challenges
 * - MFA challenge completion marker, making each challenge single-use
 */

export const ADMIN_LOGIN_WINDOW_MS = 15 * 60_000;
export const ADMIN_LOGIN_MAX_FAILURES_PER_EMAIL_IP = 5;
export const ADMIN_LOGIN_MAX_FAILURES_PER_EMAIL = 10;
export const ADMIN_MFA_WINDOW_MS = 15 * 60_000;
export const ADMIN_MFA_MAX_FAILURES_PER_CHALLENGE = 5;
export const ADMIN_MFA_MAX_FAILURES_PER_ADMIN = 10;

const KEY_PREFIX = 'admin:auth:';
const REDIS_COMMAND_TIMEOUT_MS = 1_000;
const MIN_CHALLENGE_KEY_TTL_MS = 1_000;
const CHALLENGE_KEY_TTL_MARGIN_MS = 5_000;
const SAFE_IDENTIFIER = /^[A-Za-z0-9_-]{1,128}$/;

// INCR + set the expiry only when the key has none, so the fixed window is
// anchored at the first failure and cannot be extended by later failures.
export const INCREMENT_WITH_TTL_SCRIPT = [
    "local count = redis.call('INCR', KEYS[1])",
    "if redis.call('PTTL', KEYS[1]) < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end",
    'return count',
].join('\n');

// Returns a flat [count1, ttl1, count2, ttl2, ...] array. Missing keys read as
// count 0; their PTTL (-2) is normalized to 0 by the caller.
export const READ_COUNTERS_SCRIPT = [
    'local out = {}',
    'for i, key in ipairs(KEYS) do',
    "  out[#out + 1] = tonumber(redis.call('GET', key) or '0') or 0",
    "  out[#out + 1] = redis.call('PTTL', key)",
    'end',
    'return out',
].join('\n');

export class AdminAuthAttemptStoreUnavailableError extends Error {
    constructor() {
        super('Administrator authentication attempt store is unavailable');
        this.name = 'AdminAuthAttemptStoreUnavailableError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

export type AttemptCounter = { count: number; ttlMs: number };

export interface AdminAttemptStore {
    increment(key: string, ttlMs: number): Promise<number>;
    read(keys: string[]): Promise<AttemptCounter[]>;
    /** Atomically create the key; false when it already exists. */
    claim(key: string, ttlMs: number): Promise<boolean>;
    clear(keys: string[]): Promise<void>;
}

export type RedisAttemptClient = {
    status?: string;
    eval(...args: unknown[]): Promise<unknown>;
    set(...args: unknown[]): Promise<unknown>;
    del(...keys: string[]): Promise<unknown>;
};

function withTimeout<T>(work: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    return Promise.race([
        work,
        new Promise<T>((_resolve, reject) => {
            timer = setTimeout(() => reject(new AdminAuthAttemptStoreUnavailableError()), REDIS_COMMAND_TIMEOUT_MS);
            timer.unref?.();
        }),
    ]).finally(() => clearTimeout(timer));
}

async function redisCall<T>(work: () => Promise<T>): Promise<T> {
    try {
        return await withTimeout(work());
    } catch {
        throw new AdminAuthAttemptStoreUnavailableError();
    }
}

function isReady(client: RedisAttemptClient | null): client is RedisAttemptClient {
    return Boolean(client) && (!client!.status || client!.status === 'ready' || client!.status === 'connect');
}

export function createRedisAdminAttemptStore(client: RedisAttemptClient): AdminAttemptStore {
    return {
        async increment(key, ttlMs) {
            const value = await redisCall(() => client.eval(INCREMENT_WITH_TTL_SCRIPT, 1, key, Math.ceil(ttlMs)));
            const count = Number(value);
            if (!Number.isSafeInteger(count) || count < 1) throw new AdminAuthAttemptStoreUnavailableError();
            return count;
        },
        async read(keys) {
            if (keys.length === 0) return [];
            const raw = await redisCall(() => client.eval(READ_COUNTERS_SCRIPT, keys.length, ...keys));
            if (!Array.isArray(raw) || raw.length !== keys.length * 2) throw new AdminAuthAttemptStoreUnavailableError();
            return keys.map((_key, index) => {
                const count = Number(raw[index * 2]);
                const ttl = Number(raw[index * 2 + 1]);
                if (!Number.isFinite(count) || !Number.isFinite(ttl)) throw new AdminAuthAttemptStoreUnavailableError();
                return { count: Math.max(0, count), ttlMs: Math.max(0, ttl) };
            });
        },
        async claim(key, ttlMs) {
            const result = await redisCall(() => client.set(key, '1', 'PX', Math.ceil(ttlMs), 'NX'));
            if (result === 'OK') return true;
            if (result === null) return false;
            throw new AdminAuthAttemptStoreUnavailableError();
        },
        async clear(keys) {
            if (keys.length === 0) return;
            await redisCall(() => client.del(...keys));
        },
    };
}

export function createMemoryAdminAttemptStore(clock: () => number = Date.now): AdminAttemptStore & { reset(): void } {
    const entries = new Map<string, { count: number; expiresAt: number }>();
    const live = (key: string) => {
        const entry = entries.get(key);
        if (!entry) return undefined;
        if (entry.expiresAt <= clock()) {
            entries.delete(key);
            return undefined;
        }
        return entry;
    };
    return {
        async increment(key, ttlMs) {
            const entry = live(key);
            if (!entry) {
                entries.set(key, { count: 1, expiresAt: clock() + ttlMs });
                return 1;
            }
            entry.count += 1;
            return entry.count;
        },
        async read(keys) {
            const now = clock();
            return keys.map((key) => {
                const entry = live(key);
                return entry ? { count: entry.count, ttlMs: entry.expiresAt - now } : { count: 0, ttlMs: 0 };
            });
        },
        async claim(key, ttlMs) {
            if (live(key)) return false;
            entries.set(key, { count: 1, expiresAt: clock() + ttlMs });
            return true;
        },
        async clear(keys) {
            keys.forEach((key) => entries.delete(key));
        },
        reset() {
            entries.clear();
        },
    };
}

export interface AdminAttemptStoreResolverOptions {
    connection?: () => RedisAttemptClient | null;
    production?: () => boolean;
    memory?: AdminAttemptStore;
}

/**
 * Resolve the backing store per call so a Redis connection that becomes ready
 * after boot is picked up, and a production Redis outage fails closed.
 */
export function createAdminAttemptStoreResolver(options: AdminAttemptStoreResolverOptions = {}): () => AdminAttemptStore {
    const connection = options.connection
        ?? (() => getRedisConnection() as unknown as RedisAttemptClient | null);
    const production = options.production ?? (() => config.nodeEnv === 'production');
    const memory = options.memory ?? createMemoryAdminAttemptStore();
    const currentClient = (): RedisAttemptClient | null => {
        try {
            return connection();
        } catch {
            return null;
        }
    };
    return () => {
        const client = currentClient();
        if (isReady(client)) return createRedisAdminAttemptStore(client);
        if (production()) throw new AdminAuthAttemptStoreUnavailableError();
        return memory;
    };
}

function digest(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
}

function normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
}

function safeIdentifier(value: string): string {
    if (!SAFE_IDENTIFIER.test(value)) throw new AdminAuthAttemptStoreUnavailableError();
    return value;
}

const loginPairKey = (email: string, ip: string) => `${KEY_PREFIX}login:pair:${digest(`${normalizeEmail(email)}|${ip}`)}`;
const loginEmailKey = (email: string) => `${KEY_PREFIX}login:email:${digest(normalizeEmail(email))}`;
const mfaAdminKey = (adminId: string) => `${KEY_PREFIX}mfa:admin:${safeIdentifier(adminId)}:failures`;
const mfaChallengeFailuresKey = (jti: string) => `${KEY_PREFIX}mfa:challenge:${safeIdentifier(jti)}:failures`;
const mfaChallengeUsedKey = (jti: string) => `${KEY_PREFIX}mfa:challenge:${safeIdentifier(jti)}:used`;

export type AdminLimitDecision = { allowed: boolean; retryAfterMs: number };

export type AdminLoginFailureKind = 'credential' | 'bot';

/** A verified MFA challenge. `jti` and `expiresAtMs` are absent for flows without a challenge token. */
export interface AdminMfaAttemptContext {
    adminId: string;
    jti?: string;
    expiresAtMs?: number;
}

export type AdminMfaDecision =
    | { allowed: true; retryAfterMs: 0 }
    | { allowed: false; reason: 'CHALLENGE_SPENT' | 'ADMIN_LOCKED'; retryAfterMs: number };

function challengeTtlMs(context: AdminMfaAttemptContext, now: number): number {
    const remaining = (context.expiresAtMs ?? now) - now;
    return Math.max(MIN_CHALLENGE_KEY_TTL_MS, remaining + CHALLENGE_KEY_TTL_MARGIN_MS);
}

export function createAdminRateLimitService(resolveStore: () => AdminAttemptStore) {
    return {
        async checkAdminLoginLimit(email: string, ipAddress: string): Promise<AdminLimitDecision> {
            const [pair, perEmail] = await resolveStore().read([loginPairKey(email, ipAddress), loginEmailKey(email)]);
            const blocked = [
                pair.count >= ADMIN_LOGIN_MAX_FAILURES_PER_EMAIL_IP ? pair.ttlMs : 0,
                perEmail.count >= ADMIN_LOGIN_MAX_FAILURES_PER_EMAIL ? perEmail.ttlMs : 0,
            ].filter((ttl) => ttl > 0);
            if (blocked.length === 0) return { allowed: true, retryAfterMs: 0 };
            return { allowed: false, retryAfterMs: Math.max(...blocked) };
        },

        async recordAdminLoginFailure(email: string, ipAddress: string, kind: AdminLoginFailureKind = 'credential'): Promise<void> {
            const store = resolveStore();
            await store.increment(loginPairKey(email, ipAddress), ADMIN_LOGIN_WINDOW_MS);
            if (kind === 'credential') {
                await store.increment(loginEmailKey(email), ADMIN_LOGIN_WINDOW_MS);
            }
        },

        /**
         * Clears only the email+IP pair. The cross-IP email bucket is left to
         * expire so a legitimate login cannot reset a distributed attacker's
         * budget against the same account.
         */
        async clearAdminLoginFailures(email: string, ipAddress: string): Promise<void> {
            await resolveStore().clear([loginPairKey(email, ipAddress)]);
        },

        async checkAdminMfaAttempt(context: AdminMfaAttemptContext): Promise<AdminMfaDecision> {
            const keys = [mfaAdminKey(context.adminId)];
            if (context.jti) keys.push(mfaChallengeUsedKey(context.jti), mfaChallengeFailuresKey(context.jti));
            const [admin, used, challengeFailures] = await resolveStore().read(keys);
            if (used && (used.count > 0 || (challengeFailures?.count ?? 0) >= ADMIN_MFA_MAX_FAILURES_PER_CHALLENGE)) {
                return { allowed: false, reason: 'CHALLENGE_SPENT', retryAfterMs: 0 };
            }
            if (admin.count >= ADMIN_MFA_MAX_FAILURES_PER_ADMIN) {
                return { allowed: false, reason: 'ADMIN_LOCKED', retryAfterMs: admin.ttlMs };
            }
            return { allowed: true, retryAfterMs: 0 };
        },

        async recordAdminMfaFailure(context: AdminMfaAttemptContext, now = Date.now()): Promise<void> {
            const store = resolveStore();
            await store.increment(mfaAdminKey(context.adminId), ADMIN_MFA_WINDOW_MS);
            if (context.jti) {
                await store.increment(mfaChallengeFailuresKey(context.jti), challengeTtlMs(context, now));
            }
        },

        /**
         * Marks the challenge as completed. Returns false when another request
         * already completed it, in which case the caller must not issue a session.
         */
        async consumeAdminMfaChallenge(context: AdminMfaAttemptContext & { jti: string }, now = Date.now()): Promise<boolean> {
            return resolveStore().claim(mfaChallengeUsedKey(context.jti), challengeTtlMs(context, now));
        },

        async clearAdminMfaFailures(adminId: string): Promise<void> {
            await resolveStore().clear([mfaAdminKey(adminId)]);
        },
    };
}

const memoryStore = createMemoryAdminAttemptStore();
const defaultService = createAdminRateLimitService(createAdminAttemptStoreResolver({ memory: memoryStore }));

export const {
    checkAdminLoginLimit,
    recordAdminLoginFailure,
    clearAdminLoginFailures,
    checkAdminMfaAttempt,
    recordAdminMfaFailure,
    consumeAdminMfaChallenge,
    clearAdminMfaFailures,
} = defaultService;

export function resetAdminRateLimitsForTesting(): void {
    memoryStore.reset();
}
