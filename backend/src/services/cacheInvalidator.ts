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
 * Fallback policy: if Redis is unavailable at boot, or if a publish call fails
 * at runtime, the error is logged at WARN level and swallowed. The local Map
 * invalidation in auth.ts still fires unconditionally, so the calling instance
 * is always up-to-date. Other instances remain stale until their 10-second L1
 * TTL expires — the same behaviour as V7.1.
 */

import Redis from 'ioredis';
import crypto from 'node:crypto';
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
};

let pubClient: Redis | null = null;
let subClient: Redis | null = null;

export class RevocationStoreUnavailableError extends Error {
    readonly code = 'REVOCATION_STORE_UNAVAILABLE';

    constructor(message = 'Redis revocation store unavailable') {
        super(message);
        this.name = 'RevocationStoreUnavailableError';
    }
}

export type AuthorizationBarrierPrepareOutcome = 'conflict' | 'not-applied' | 'uncertain';

/**
 * A typed prepare failure lets callers distinguish a foreign blocked gate or
 * pre-command outage from a Redis command whose acknowledgement was lost.
 */
export class AuthorizationBarrierPrepareError extends Error {
    readonly code: string;

    constructor(
        readonly outcome: AuthorizationBarrierPrepareOutcome,
        message: string,
    ) {
        super(message);
        this.name = 'AuthorizationBarrierPrepareError';
        this.code = outcome === 'conflict'
            ? 'AUTHORIZATION_BARRIER_PREPARE_CONFLICT'
            : outcome === 'not-applied'
                ? 'AUTHORIZATION_BARRIER_PREPARE_NOT_APPLIED'
                : 'AUTHORIZATION_BARRIER_PREPARE_UNCERTAIN';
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
        return (await pubClient.publish(CACHE_INVALIDATE_CHANNEL, userId)) > 0;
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
        return (await pubClient.publish(SOCKET_REVOKE_CHANNEL, JSON.stringify(event))) > 0;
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
 * self-expire. If Redis is unavailable both calls degrade gracefully (set is a
 * no-op; check returns false) and authService's in-memory list still covers the
 * single-instance case.
 */
const REVOKED_TOKEN_PREFIX = 'revoked:at:';
const USER_AUTHORIZATION_PREFIX = 'authz:user:';
const AUTHORIZATION_GATE_SKEW_MS = 5 * 60_000;
const AUTHORIZATION_GATE_FALLBACK_MS = 31 * 24 * 60 * 60_000;

export type UserAuthorizationGate =
    | { state: 'missing' }
    | { state: 'blocked' }
    | { state: 'version'; version: string };

function authorizationGateKey(companyId: string, userId: string): string {
    const correlation = crypto.createHash('sha256')
        .update(`${companyId}\0${userId}`, 'utf8')
        .digest('hex');
    return `${USER_AUTHORIZATION_PREFIX}${correlation}`;
}

export function userAuthorizationGateTtlMs(value = process.env.JWT_ACCESS_EXPIRES_IN || '15m'): number {
    const match = /^(\d+)(s|m|h|d)$/i.exec(value.trim());
    if (!match) return AUTHORIZATION_GATE_FALLBACK_MS;
    const amount = Number(match[1]);
    const unitMs = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2].toLowerCase()]!;
    const parsed = amount * unitMs;
    if (!Number.isSafeInteger(parsed) || parsed <= 0) return AUTHORIZATION_GATE_FALLBACK_MS;
    return Math.max(parsed + AUTHORIZATION_GATE_SKEW_MS, 20 * 60_000);
}

function parseAuthorizationGate(value: string | null): UserAuthorizationGate {
    if (value === null) return { state: 'missing' };
    if (/^blocked:[0-9a-f]{32}$/.test(value)) return { state: 'blocked' };
    const match = /^version:([0-9a-f]{64})$/.exec(value);
    if (match) return { state: 'version', version: match[1] };
    return { state: 'blocked' };
}

function requireReadyPublisher(): Redis {
    if (!isRedisRevocationStoreAvailable()) throw new RevocationStoreUnavailableError();
    return pubClient!;
}

/** One strict round-trip for the token denylist and durable per-user gate. */
export async function readTokenAndAuthorizationGateStrict(
    tokenHash: string,
    companyId: string,
    userId: string,
): Promise<{ revoked: boolean; gate: UserAuthorizationGate }> {
    try {
        const values = await requireReadyPublisher().mget(
            `${REVOKED_TOKEN_PREFIX}${tokenHash}`,
            authorizationGateKey(companyId, userId),
        );
        return { revoked: values[0] !== null, gate: parseAuthorizationGate(values[1] ?? null) };
    } catch (error: any) {
        if (error instanceof RevocationStoreUnavailableError) throw error;
        throw new RevocationStoreUnavailableError(error?.message);
    }
}

export async function readUserAuthorizationGateStrict(
    companyId: string,
    userId: string,
): Promise<UserAuthorizationGate> {
    try {
        return parseAuthorizationGate(await requireReadyPublisher().get(authorizationGateKey(companyId, userId)));
    } catch (error: any) {
        if (error instanceof RevocationStoreUnavailableError) throw error;
        throw new RevocationStoreUnavailableError(error?.message);
    }
}

export async function initializeUserAuthorizationVersionStrict(
    companyId: string,
    userId: string,
    version: string,
): Promise<UserAuthorizationGate> {
    if (!/^[0-9a-f]{64}$/.test(version)) throw new Error('Invalid authorization revision');
    const client = requireReadyPublisher();
    const key = authorizationGateKey(companyId, userId);
    try {
        await client.set(key, `version:${version}`, 'PX', userAuthorizationGateTtlMs(), 'NX');
        return parseAuthorizationGate(await client.get(key));
    } catch (error: any) {
        throw new RevocationStoreUnavailableError(error?.message);
    }
}

export async function ensureUserAuthorizationVersionStrict(
    companyId: string,
    userId: string,
    version: string,
): Promise<boolean> {
    let gate = await readUserAuthorizationGateStrict(companyId, userId);
    if (gate.state === 'missing') {
        gate = await initializeUserAuthorizationVersionStrict(companyId, userId, version);
    }
    return gate.state === 'version' && gate.version === version;
}

const PREPARE_AUTHORIZATION_BARRIER_SCRIPT = `
local current = redis.call('GET', KEYS[1])
if current and string.sub(current, 1, 8) == 'blocked:' then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
return 1
`;

const COMPARE_SET_AUTHORIZATION_SCRIPT = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3])
return 1
`;

export async function prepareUserAuthorizationBarrierStrict(
    companyId: string,
    userId: string,
    nonce: string,
): Promise<void> {
    if (!/^[0-9a-f]{32}$/.test(nonce)) throw new Error('Invalid authorization barrier nonce');
    let client: Redis;
    try {
        client = requireReadyPublisher();
    } catch (error: any) {
        throw new AuthorizationBarrierPrepareError(
            'not-applied',
            error?.message ?? 'Redis revocation store unavailable before barrier preparation',
        );
    }

    let applied: unknown;
    try {
        applied = await client.eval(
            PREPARE_AUTHORIZATION_BARRIER_SCRIPT,
            1,
            authorizationGateKey(companyId, userId),
            `blocked:${nonce}`,
            String(userAuthorizationGateTtlMs()),
        );
    } catch (error: any) {
        throw new AuthorizationBarrierPrepareError(
            'uncertain',
            error?.message ?? 'Authorization barrier acknowledgement was lost',
        );
    }
    if (applied !== 1) {
        throw new AuthorizationBarrierPrepareError(
            'conflict',
            'Authorization barrier already blocked',
        );
    }
}

export async function setUserAuthorizationVersionFromBarrierStrict(
    companyId: string,
    userId: string,
    nonce: string,
    version: string,
): Promise<void> {
    if (!/^[0-9a-f]{64}$/.test(version)) throw new Error('Invalid authorization revision');
    try {
        const applied = await requireReadyPublisher().eval(
            COMPARE_SET_AUTHORIZATION_SCRIPT,
            1,
            authorizationGateKey(companyId, userId),
            `blocked:${nonce}`,
            `version:${version}`,
            String(userAuthorizationGateTtlMs()),
        );
        if (applied !== 1) throw new RevocationStoreUnavailableError('Authorization barrier changed concurrently');
    } catch (error: any) {
        if (error instanceof RevocationStoreUnavailableError) throw error;
        throw new RevocationStoreUnavailableError(error?.message);
    }
}

export async function redisSetRevokedToken(tokenHash: string, ttlMs: number): Promise<void> {
    if (!pubClient || ttlMs <= 0) return;
    try {
        await pubClient.set(`${REVOKED_TOKEN_PREFIX}${tokenHash}`, '1', 'PX', ttlMs);
    } catch (err: any) {
        logger.warn('redisSetRevokedToken failed — revocation is local-only on this instance', { error: err?.message });
    }
}

/**
 * Fail-closed access-token revocation write used by security-sensitive logout.
 * Unlike the legacy best-effort writer, callers can await global propagation
 * and must handle an unavailable Redis store explicitly.
 */
export async function redisSetRevokedTokenStrict(tokenHash: string, ttlMs: number): Promise<void> {
    if (ttlMs <= 0) return;
    if (!isRedisRevocationStoreAvailable()) throw new RevocationStoreUnavailableError();
    try {
        await pubClient!.set(`${REVOKED_TOKEN_PREFIX}${tokenHash}`, '1', 'PX', ttlMs);
    } catch (error: any) {
        throw new RevocationStoreUnavailableError(error?.message);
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

/** Fail-closed variant used by realtime authorization. */
export async function redisIsRevokedTokenStrict(tokenHash: string): Promise<boolean> {
    if (!isRedisRevocationStoreAvailable()) throw new RevocationStoreUnavailableError();
    try {
        return (await pubClient!.exists(`${REVOKED_TOKEN_PREFIX}${tokenHash}`)) === 1;
    } catch (error: any) {
        throw new RevocationStoreUnavailableError(error?.message);
    }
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

        await subClient.subscribe(CACHE_INVALIDATE_CHANNEL, SOCKET_REVOKE_CHANNEL);

        subClient.on('message', (channel: string, message: string) => {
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

        logger.info('cacheInvalidator: subscriber connected and listening on', {
            channels: [CACHE_INVALIDATE_CHANNEL, SOCKET_REVOKE_CHANNEL],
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
