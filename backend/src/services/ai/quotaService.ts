import crypto from 'crypto';
import { getTenantPrisma } from '../../config/tenantPrisma';
import { getRedisConnection, isRedisAvailable } from '../../queues';
import { ForbiddenError } from '../../utils/errors';

const RESERVATION_PREFIX = 'neryth:ai-quota:v1:reservation:';
const LOCK_PREFIX = 'neryth:ai-quota:v1:lock:';
const LOCK_TTL_MS = 5_000;

const RELEASE_RESERVATION_SCRIPT = `
local tokenCount = tonumber(redis.call('HGET', KEYS[1], 'tokens') or '0') - tonumber(ARGV[1])
local costCount = tonumber(redis.call('HGET', KEYS[1], 'costUsd') or '0') - tonumber(ARGV[2])
if tokenCount <= 0 and costCount <= 0 then
  return redis.call('DEL', KEYS[1])
end
redis.call('HSET', KEYS[1], 'tokens', math.max(tokenCount, 0), 'costUsd', math.max(costCount, 0))
return 1
`;

export interface AiQuotaReservation {
    release(): Promise<void>;
    /** Keep the aggregate reservation until its month-bound Redis expiry. */
    retainUntilExpiry(): void;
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

async function releaseLock(redis: any, key: string, token: string): Promise<void> {
    await redis.eval(
        "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end",
        1,
        key,
        token,
    );
}

export async function assertAiQuotaAvailable(
    companyId: string,
    userId: string,
    estimatedTokens: number,
    estimatedCostUsd: number | null = 0,
): Promise<AiQuotaReservation | null> {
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
    const lockToken = crypto.randomUUID();
    let locked = false;

    try {
        for (let attempt = 0; attempt < 5 && !locked; attempt += 1) {
            locked = (await redis.set(lockKey, lockToken, 'PX', LOCK_TTL_MS, 'NX')) === 'OK';
            if (!locked) await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
        }
        if (!locked) throw new Error('AI_QUOTA_UNAVAILABLE');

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
        const reservedTokens = Math.max(0, Number(reservations.tokens || 0));
        const reservedCost = Math.max(0, Number(reservations.costUsd || 0));
        const requestedTokens = Math.max(0, Math.ceil(estimatedTokens));
        const requestedCost = Math.max(0, Number(estimatedCostUsd || 0));
        const projectedTokens = Number(usage._sum.totalTokens || 0) + reservedTokens + requestedTokens;
        const projectedCost = Number(usage._sum.costUsd || 0) + reservedCost + requestedCost;

        if ((quota.monthlyTokenLimit !== null && projectedTokens > quota.monthlyTokenLimit) ||
            (quota.monthlyCostLimitUsd !== null && projectedCost >= quota.monthlyCostLimitUsd)) {
            throw new ForbiddenError('AI usage quota exceeded for this account.', 'AI_QUOTA_EXCEEDED');
        }

        await redis.multi()
            .hincrby(reservationKey, 'tokens', requestedTokens)
            .hincrbyfloat(reservationKey, 'costUsd', requestedCost)
            .expireat(reservationKey, nextMonthEpochSeconds())
            .exec();

        let reservationState: 'active' | 'released' | 'retained' = 'active';
        return {
            retainUntilExpiry: () => {
                if (reservationState === 'active') reservationState = 'retained';
            },
            release: async () => {
                if (reservationState !== 'active') return;
                reservationState = 'released';
                try {
                    await redis.eval(RELEASE_RESERVATION_SCRIPT, 1, reservationKey, requestedTokens, requestedCost);
                } catch {
                    // Reservation expiry is the safe fallback if Redis is degraded.
                }
            },
        };
    } finally {
        if (locked) {
            try {
                await releaseLock(redis, lockKey, lockToken);
            } catch {
                // The lock has a short TTL and will expire if Redis is degraded.
            }
        }
    }
}
