import crypto from 'crypto';
import { getTenantPrisma } from '../../config/tenantPrisma';
import { getRedisConnection, isRedisAvailable } from '../../queues';
import { ForbiddenError } from '../../utils/errors';

const RESERVATION_PREFIX = 'neryth:ai-quota:v1:reservation:';
const LOCK_PREFIX = 'neryth:ai-quota:v1:lock:';
const FENCE_PREFIX = 'neryth:ai-quota:v1:fence:';
const LOCK_TTL_MS = 5_000;

const ACQUIRE_LOCK_SCRIPT = `
-- ACQUIRE_AI_QUOTA_FENCE_V1
if redis.call('EXISTS', KEYS[1]) ~= 0 then
  return false
end
local fence = redis.call('INCR', KEYS[2])
redis.call('PSETEX', KEYS[1], ARGV[2], ARGV[1] .. ':' .. tostring(fence))
return tostring(fence)
`;

const APPLY_RESERVATION_SCRIPT = `
-- APPLY_AI_QUOTA_RESERVATION_V1
if redis.call('GET', KEYS[1]) ~= ARGV[1] then
  return -1
end
local reservedTokens = tonumber(redis.call('HGET', KEYS[2], 'tokens') or '0')
local reservedCost = tonumber(redis.call('HGET', KEYS[2], 'costUsd') or '0')
if not reservedTokens or not reservedCost or reservedTokens < 0 or reservedCost < 0 then
  return -2
end
local requestedTokens = tonumber(ARGV[2])
local requestedCost = tonumber(ARGV[3])
local durableTokens = tonumber(ARGV[4])
local durableCost = tonumber(ARGV[5])
local tokenLimit = tonumber(ARGV[6])
local costLimit = tonumber(ARGV[7])
if not requestedTokens or not requestedCost or not durableTokens or not durableCost
  or not tokenLimit or not costLimit then
  return -2
end
local projectedTokens = durableTokens + reservedTokens + requestedTokens
local projectedCost = durableCost + reservedCost + requestedCost
if (tokenLimit >= 0 and projectedTokens > tokenLimit)
  or (costLimit >= 0 and projectedCost >= costLimit) then
  return -3
end
redis.call('HINCRBY', KEYS[2], 'tokens', requestedTokens)
redis.call('HINCRBYFLOAT', KEYS[2], 'costUsd', requestedCost)
redis.call('EXPIREAT', KEYS[2], ARGV[8])
return 1
`;

const RESIZE_RESERVATION_SCRIPT = `
-- RESIZE_AI_QUOTA_RESERVATION_V1
if redis.call('GET', KEYS[1]) ~= ARGV[1] then
  return -1
end
local reservedTokens = tonumber(redis.call('HGET', KEYS[2], 'tokens') or '0')
local reservedCost = tonumber(redis.call('HGET', KEYS[2], 'costUsd') or '0')
local currentTokens = tonumber(ARGV[2])
local currentCost = tonumber(ARGV[3])
local nextTokens = tonumber(ARGV[4])
local nextCost = tonumber(ARGV[5])
local durableTokens = tonumber(ARGV[6])
local durableCost = tonumber(ARGV[7])
local tokenLimit = tonumber(ARGV[8])
local costLimit = tonumber(ARGV[9])
if not reservedTokens or not reservedCost or not currentTokens or not currentCost
  or not nextTokens or not nextCost or not durableTokens or not durableCost
  or not tokenLimit or not costLimit or reservedTokens < currentTokens
  or reservedCost + 0.000000000001 < currentCost then
  return -2
end
local projectedTokens = durableTokens + reservedTokens - currentTokens + nextTokens
local projectedCost = durableCost + reservedCost - currentCost + nextCost
if (tokenLimit >= 0 and projectedTokens > tokenLimit)
  or (costLimit >= 0 and projectedCost >= costLimit) then
  return -3
end
redis.call('HINCRBY', KEYS[2], 'tokens', nextTokens - currentTokens)
redis.call('HINCRBYFLOAT', KEYS[2], 'costUsd', nextCost - currentCost)
redis.call('EXPIREAT', KEYS[2], ARGV[10])
return 1
`;

const RELEASE_RESERVATION_SCRIPT = `
-- RELEASE_AI_QUOTA_RESERVATION_V1
local tokenCount = tonumber(redis.call('HGET', KEYS[1], 'tokens') or '0') - tonumber(ARGV[1])
local costCount = tonumber(redis.call('HGET', KEYS[1], 'costUsd') or '0') - tonumber(ARGV[2])
if tokenCount <= 0 and costCount <= 0 then
  return redis.call('DEL', KEYS[1])
end
redis.call('HSET', KEYS[1], 'tokens', math.max(tokenCount, 0), 'costUsd', math.max(costCount, 0))
return 1
`;

export interface AiQuotaReservation {
    /** Atomically replace the preliminary reservation with the final provider budget. */
    resize(estimatedTokens: number, estimatedCostUsd?: number | null): Promise<void>;
    release(): Promise<void>;
    /** Keep the aggregate reservation until its month-bound Redis expiry. */
    retainUntilExpiry(): void;
}

interface RedisEvalClient {
    eval(
        script: string,
        numberOfKeys: number,
        ...args: Array<string | number>
    ): Promise<unknown>;
}

function monthStart(now = new Date()): Date {
    return new Date(now.getFullYear(), now.getMonth(), 1);
}

function monthKey(now = new Date()): string {
    return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

function nextMonthEpochSeconds(now = new Date()): number {
    return Math.floor(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).getTime() / 1000);
}

function parseReservedAmount(value: unknown): number {
    const parsed = Number(value ?? 0);
    if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error('AI_QUOTA_UNAVAILABLE');
    }
    return parsed;
}

async function acquireLock(
    redis: RedisEvalClient,
    key: string,
    fenceKey: string,
    token: string,
): Promise<string | null> {
    const result = await redis.eval(
        ACQUIRE_LOCK_SCRIPT,
        2,
        key,
        fenceKey,
        token,
        LOCK_TTL_MS,
    );
    const fence = String(result ?? '');
    return /^[1-9][0-9]{0,18}$/.test(fence) ? `${token}:${fence}` : null;
}

async function releaseLock(
    redis: RedisEvalClient,
    key: string,
    holder: string,
): Promise<void> {
    await redis.eval(
        "-- RELEASE_AI_QUOTA_FENCE_V1\nif redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end",
        1,
        key,
        holder,
    );
}

function normalizeQuotaLimit(value: unknown, integer: boolean): number {
    if (value === null) return -1;
    const parsed = Number(value);
    if (
        !Number.isFinite(parsed)
        || parsed < 0
        || (integer && !Number.isSafeInteger(parsed))
    ) {
        throw new Error('AI_QUOTA_UNAVAILABLE');
    }
    return parsed;
}

function assertMutationResult(result: unknown): void {
    const code = Number(result);
    if (code === 1) return;
    if (code === -3) {
        throw new ForbiddenError(
            'AI usage quota exceeded for this account.',
            'AI_QUOTA_EXCEEDED',
        );
    }
    throw new Error('AI_QUOTA_UNAVAILABLE');
}

export async function assertAiQuotaAvailable(
    companyId: string,
    userId: string,
    estimatedTokens: number,
    estimatedCostUsd: number | null = 0,
): Promise<AiQuotaReservation | null> {
    const normalizedEstimatedCost = Number(estimatedCostUsd ?? 0);
    if (
        !Number.isFinite(estimatedTokens)
        || estimatedTokens < 0
        || estimatedTokens > Number.MAX_SAFE_INTEGER
        || !Number.isFinite(normalizedEstimatedCost)
        || normalizedEstimatedCost < 0
        || normalizedEstimatedCost > Number.MAX_SAFE_INTEGER
    ) {
        throw new Error('AI_QUOTA_UNAVAILABLE');
    }
    const db = getTenantPrisma(companyId);
    const quotaDelegate = (db as any).aiUsageQuota;
    if (!quotaDelegate?.findFirst) {
        throw new Error('AI_QUOTA_UNAVAILABLE');
    }

    // Prefer a user quota, then fall back to the company quota. Do not rely on
    // nullable-column ordering, which can select a company quota accidentally.
    const userQuota = await quotaDelegate.findFirst({ where: { companyId, userId, enabled: true } });
    const quota = userQuota ?? await quotaDelegate.findFirst({ where: { companyId, userId: null, enabled: true } });
    if (!quota || !quota.hardStop) return null;
    // An allowance-only row (per-seat AI-assist overrides) carries no token/USD ceiling to reserve against.
    if (quota.monthlyTokenLimit === null && quota.monthlyCostLimitUsd === null) return null;
    if (quota.monthlyCostLimitUsd !== null && !Number.isFinite(estimatedCostUsd)) {
        throw new Error('AI_QUOTA_UNAVAILABLE');
    }

    const redis = getRedisConnection();
    if (!isRedisAvailable() || !redis) {
        throw new Error('AI_QUOTA_UNAVAILABLE');
    }

    const reservationScope = quota.userId ? `user:${userId}` : 'company';
    const reservationKey = `${RESERVATION_PREFIX}${companyId}:${reservationScope}:${monthKey()}`;
    const lockKey = `${LOCK_PREFIX}${companyId}:${reservationScope}`;
    const fenceKey = `${FENCE_PREFIX}${companyId}:${reservationScope}`;
    const lockToken = crypto.randomUUID();
    let lockHolder: string | null = null;

    try {
        for (let attempt = 0; attempt < 5 && !lockHolder; attempt += 1) {
            lockHolder = await acquireLock(redis, lockKey, fenceKey, lockToken);
            if (!lockHolder) await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
        }
        if (!lockHolder) throw new Error('AI_QUOTA_UNAVAILABLE');

        const usage = await db.aiCostLog.aggregate({
            where: {
                companyId,
                userId: quota.userId ? userId : undefined,
                createdAt: { gte: monthStart() },
                success: true,
            },
            _sum: { totalTokens: true, costUsd: true },
        });
        const reservations = await redis.hgetall(reservationKey);
        const reservedTokens = parseReservedAmount(reservations.tokens);
        const reservedCost = parseReservedAmount(reservations.costUsd);
        const requestedTokens = Math.max(0, Math.ceil(estimatedTokens));
        const requestedCost = normalizedEstimatedCost;
        const tokenLimit = normalizeQuotaLimit(quota.monthlyTokenLimit, true);
        const costLimit = normalizeQuotaLimit(quota.monthlyCostLimitUsd, false);
        const projectedTokens = Number(usage._sum.totalTokens || 0) + reservedTokens + requestedTokens;
        const projectedCost = Number(usage._sum.costUsd || 0) + reservedCost + requestedCost;

        if ((tokenLimit >= 0 && projectedTokens > tokenLimit) ||
            (costLimit >= 0 && projectedCost >= costLimit)) {
            throw new ForbiddenError('AI usage quota exceeded for this account.', 'AI_QUOTA_EXCEEDED');
        }

        assertMutationResult(await redis.eval(
            APPLY_RESERVATION_SCRIPT,
            2,
            lockKey,
            reservationKey,
            lockHolder,
            requestedTokens,
            requestedCost,
            Number(usage._sum.totalTokens || 0),
            Number(usage._sum.costUsd || 0),
            tokenLimit,
            costLimit,
            nextMonthEpochSeconds(),
        ));

        let reservationState: 'active' | 'released' | 'retained' = 'active';
        let currentTokens = requestedTokens;
        let currentCost = requestedCost;
        return {
            resize: async (replacementTokens, replacementCostUsd = 0) => {
                if (reservationState !== 'active') {
                    throw new Error('AI_QUOTA_RESERVATION_INACTIVE');
                }
                const normalizedReplacementCost = Number(replacementCostUsd ?? 0);
                if (
                    !Number.isFinite(replacementTokens)
                    || replacementTokens < 0
                    || replacementTokens > Number.MAX_SAFE_INTEGER
                    || !Number.isFinite(normalizedReplacementCost)
                    || normalizedReplacementCost < 0
                    || normalizedReplacementCost > Number.MAX_SAFE_INTEGER
                ) {
                    throw new Error('AI_QUOTA_UNAVAILABLE');
                }
                const nextTokens = Math.ceil(replacementTokens);
                const nextCost = normalizedReplacementCost;
                const resizeLockToken = crypto.randomUUID();
                let resizeLockHolder: string | null = null;
                try {
                    for (let attempt = 0; attempt < 5 && !resizeLockHolder; attempt += 1) {
                        resizeLockHolder = await acquireLock(
                            redis,
                            lockKey,
                            fenceKey,
                            resizeLockToken,
                        );
                        if (!resizeLockHolder) {
                            await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
                        }
                    }
                    if (!resizeLockHolder) throw new Error('AI_QUOTA_UNAVAILABLE');

                    const [usage, reservations] = await Promise.all([
                        db.aiCostLog.aggregate({
                            where: {
                                companyId,
                                userId: quota.userId ? userId : undefined,
                                createdAt: { gte: monthStart() },
                                success: true,
                            },
                            _sum: { totalTokens: true, costUsd: true },
                        }),
                        redis.hgetall(reservationKey),
                    ]);
                    const reservedTokens = parseReservedAmount(reservations.tokens);
                    const reservedCost = parseReservedAmount(reservations.costUsd);
                    if (
                        reservedTokens < currentTokens
                        || reservedCost + Number.EPSILON < currentCost
                    ) {
                        throw new Error('AI_QUOTA_UNAVAILABLE');
                    }
                    const projectedTokens = Number(usage._sum.totalTokens || 0)
                        + Math.max(0, reservedTokens - currentTokens)
                        + nextTokens;
                    const projectedCost = Number(usage._sum.costUsd || 0)
                        + Math.max(0, reservedCost - currentCost)
                        + nextCost;
                    if (
                        (tokenLimit >= 0 && projectedTokens > tokenLimit)
                        || (costLimit >= 0 && projectedCost >= costLimit)
                    ) {
                        throw new ForbiddenError(
                            'AI usage quota exceeded for this account.',
                            'AI_QUOTA_EXCEEDED',
                        );
                    }

                    assertMutationResult(await redis.eval(
                        RESIZE_RESERVATION_SCRIPT,
                        2,
                        lockKey,
                        reservationKey,
                        resizeLockHolder,
                        currentTokens,
                        currentCost,
                        nextTokens,
                        nextCost,
                        Number(usage._sum.totalTokens || 0),
                        Number(usage._sum.costUsd || 0),
                        tokenLimit,
                        costLimit,
                        nextMonthEpochSeconds(),
                    ));
                    currentTokens = nextTokens;
                    currentCost = nextCost;
                } finally {
                    if (resizeLockHolder) {
                        try {
                            await releaseLock(redis, lockKey, resizeLockHolder);
                        } catch {
                            // The lock has a short TTL and will expire if Redis is degraded.
                        }
                    }
                }
            },
            retainUntilExpiry: () => {
                if (reservationState === 'active') reservationState = 'retained';
            },
            release: async () => {
                if (reservationState !== 'active') return;
                reservationState = 'released';
                try {
                    await redis.eval(RELEASE_RESERVATION_SCRIPT, 1, reservationKey, currentTokens, currentCost);
                } catch {
                    // Reservation expiry is the safe fallback if Redis is degraded.
                }
            },
        };
    } finally {
        if (lockHolder) {
            try {
                await releaseLock(redis, lockKey, lockHolder);
            } catch {
                // The lock has a short TTL and will expire if Redis is degraded.
            }
        }
    }
}
