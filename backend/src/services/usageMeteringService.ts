import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { Prisma } from '@prisma/client';
import { getTenantPrisma } from '../config/tenantPrisma';
import { getRedisConnection, isRedisAvailable } from '../queues';
import logger from '../config/logger';
import { evaluateUsageThresholds } from './usageAnalyticsService';

const USAGE_INDEX_KEY = 'neryth:usage:v1:index';
// Keep a two-day replay window so a temporarily stalled flush worker does not
// silently erase usage before it can be persisted.
const USAGE_KEY_TTL_SECONDS = 48 * 60 * 60;
const RESERVOIR_LIMIT = 128;

export interface UsageObservation {
    companyId: string;
    facilityId?: string;
    userId?: string;
    bucketStart: Date;
    routeTemplate: string;
    method: string;
    statusCode: number;
    requestBytes: number;
    responseBytes: number;
    durationMs: number;
}

interface UsageBucketHash {
    companyId: string;
    bucketStart: string;
    routeTemplate: string;
    method: string;
    facilityId?: string;
    userId?: string;
    attributionKey: string;
    requestCount: number;
    errorCount: number;
    blockedCount: number;
    requestBytes: bigint;
    responseBytes: bigint;
    latencyCount: number;
    latencySumMs: bigint;
    latencyReservoir: number[];
}

function minuteStart(date = new Date()): Date {
    return new Date(Math.floor(date.getTime() / 60_000) * 60_000);
}

function normalizeRoute(req: Request): string {
    const route = (req as any).route?.path;
    const mounted = `${(req as any).baseUrl || ''}${typeof route === 'string' ? route : ''}`;
    if (mounted && mounted !== '/') return mounted.slice(0, 180);

    // An unmatched path may contain emails, slugs, or other user-controlled
    // identifiers. Do not put that raw value into usage telemetry.
    return '/api/UNMATCHED';
}

function attributionKey(observation: Pick<UsageObservation, 'facilityId' | 'userId' | 'routeTemplate' | 'method'>): string {
    return [observation.facilityId || '-', observation.userId || '-', observation.method, observation.routeTemplate].join('|');
}

function redisKey(observation: UsageObservation): string {
    const raw = attributionKey(observation);
    const digest = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
    return `neryth:usage:v1:${observation.companyId}:${observation.bucketStart.toISOString()}:${digest}`;
}

function safeInteger(value: string | undefined): number {
    const parsed = Number(value || 0);
    return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : 0;
}

function safeBigInt(value: string | undefined): bigint {
    try {
        return BigInt(value || '0');
    } catch {
        return 0n;
    }
}

function parseBucket(hash: Record<string, string>, reservoir: string[]): UsageBucketHash | null {
    if (!hash.companyId || !hash.bucketStart || !hash.routeTemplate || !hash.method || !hash.attributionKey) return null;
    return {
        companyId: hash.companyId,
        bucketStart: hash.bucketStart,
        routeTemplate: hash.routeTemplate,
        method: hash.method,
        facilityId: hash.facilityId || undefined,
        userId: hash.userId || undefined,
        attributionKey: hash.attributionKey,
        requestCount: safeInteger(hash.requestCount),
        errorCount: safeInteger(hash.errorCount),
        blockedCount: safeInteger(hash.blockedCount),
        requestBytes: safeBigInt(hash.requestBytes),
        responseBytes: safeBigInt(hash.responseBytes),
        latencyCount: safeInteger(hash.latencyCount),
        latencySumMs: safeBigInt(hash.latencySumMs),
        latencyReservoir: reservoir.map(Number).filter((value) => Number.isFinite(value)).slice(-RESERVOIR_LIMIT),
    };
}

function prismaErrorCode(error: unknown): string | undefined {
    return error && typeof error === 'object' && 'code' in error
        && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : undefined;
}

async function retireRedisBucket(redis: NonNullable<ReturnType<typeof getRedisConnection>>, key: string): Promise<void> {
    await redis.del(key, `${key}:latency`);
    await redis.srem(USAGE_INDEX_KEY, key);
}

export async function recordUsageObservation(observation: UsageObservation): Promise<void> {
    if (!observation.companyId || !isRedisAvailable()) return;
    const redis = getRedisConnection();
    if (!redis) return;

    const key = redisKey(observation);
    const blocked = [401, 403, 429].includes(observation.statusCode);
    const failed = observation.statusCode >= 500;
    const fields: Record<string, string> = {
        companyId: observation.companyId,
        bucketStart: observation.bucketStart.toISOString(),
        routeTemplate: observation.routeTemplate,
        method: observation.method,
        attributionKey: attributionKey(observation),
        ...(observation.facilityId ? { facilityId: observation.facilityId } : {}),
        ...(observation.userId ? { userId: observation.userId } : {}),
    };

    try {
        const pipeline = redis.pipeline();
        pipeline.hsetnx(key, 'companyId', fields.companyId);
        pipeline.hsetnx(key, 'bucketStart', fields.bucketStart);
        pipeline.hsetnx(key, 'routeTemplate', fields.routeTemplate);
        pipeline.hsetnx(key, 'method', fields.method);
        pipeline.hsetnx(key, 'attributionKey', fields.attributionKey);
        if (fields.facilityId) pipeline.hsetnx(key, 'facilityId', fields.facilityId);
        if (fields.userId) pipeline.hsetnx(key, 'userId', fields.userId);
        pipeline.hincrby(key, 'requestCount', 1);
        if (failed) pipeline.hincrby(key, 'errorCount', 1);
        if (blocked) pipeline.hincrby(key, 'blockedCount', 1);
        pipeline.hincrby(key, 'requestBytes', Math.max(0, Math.trunc(observation.requestBytes)));
        pipeline.hincrby(key, 'responseBytes', Math.max(0, Math.trunc(observation.responseBytes)));
        pipeline.hincrby(key, 'latencyCount', 1);
        pipeline.hincrby(key, 'latencySumMs', Math.max(0, Math.trunc(observation.durationMs)));
        pipeline.rpush(`${key}:latency`, Math.max(0, Math.trunc(observation.durationMs)));
        pipeline.ltrim(`${key}:latency`, -RESERVOIR_LIMIT, -1);
        pipeline.expire(key, USAGE_KEY_TTL_SECONDS);
        pipeline.expire(`${key}:latency`, USAGE_KEY_TTL_SECONDS);
        pipeline.sadd(USAGE_INDEX_KEY, key);
        pipeline.expire(USAGE_INDEX_KEY, USAGE_KEY_TTL_SECONDS);
        await pipeline.exec();
    } catch (error) {
        // Metering is observability. It must never turn a successful API call
        // into a 5xx when Redis is degraded.
        logger.warn('Usage metering write failed', { error: error instanceof Error ? error.message : 'unknown' });
    }
}

export async function flushUsageBuckets(before = minuteStart()): Promise<number> {
    if (!isRedisAvailable()) return 0;
    const redis = getRedisConnection();
    if (!redis) return 0;

    let flushed = 0;
    let keys: string[];
    try {
        keys = await redis.smembers(USAGE_INDEX_KEY);
    } catch (error) {
        logger.warn('Usage metering index read failed', { error: error instanceof Error ? error.message : 'unknown' });
        return 0;
    }
    for (const key of keys) {
        const lockKey = `${key}:flush-lock`;
        let bucketCompanyId: string | null = null;
        let locked: string | null;
        try {
            locked = await redis.set(lockKey, '1', 'EX', 30, 'NX');
        } catch (error) {
            logger.warn('Usage metering lock failed', { error: error instanceof Error ? error.message : 'unknown' });
            continue;
        }
        if (locked !== 'OK') continue;
        try {
            const hash = await redis.hgetall(key);
            const bucketDate = hash.bucketStart ? new Date(hash.bucketStart) : null;
            if (!bucketDate || bucketDate >= before) continue;
            const reservoir = await redis.lrange(`${key}:latency`, 0, RESERVOIR_LIMIT - 1);
            const bucket = parseBucket(hash, reservoir);
            if (!bucket) continue;
            bucketCompanyId = bucket.companyId;

            const db = getTenantPrisma(bucket.companyId);
            await db.usageMeteringBucket.upsert({
                where: {
                    companyId_bucketStart_routeTemplate_method_attributionKey: {
                        companyId: bucket.companyId,
                        bucketStart: bucketDate,
                        routeTemplate: bucket.routeTemplate,
                        method: bucket.method,
                        attributionKey: bucket.attributionKey,
                    },
                },
                create: {
                    companyId: bucket.companyId,
                    bucketStart: bucketDate,
                    routeTemplate: bucket.routeTemplate,
                    method: bucket.method,
                    facilityId: bucket.facilityId,
                    userId: bucket.userId,
                    attributionKey: bucket.attributionKey,
                    requestCount: bucket.requestCount,
                    errorCount: bucket.errorCount,
                    blockedCount: bucket.blockedCount,
                    requestBytes: bucket.requestBytes,
                    responseBytes: bucket.responseBytes,
                    latencyCount: bucket.latencyCount,
                    latencySumMs: bucket.latencySumMs,
                    latencyReservoir: bucket.latencyReservoir as unknown as Prisma.InputJsonValue,
                },
                update: {
                    requestCount: { increment: bucket.requestCount },
                    errorCount: { increment: bucket.errorCount },
                    blockedCount: { increment: bucket.blockedCount },
                    requestBytes: { increment: bucket.requestBytes },
                    responseBytes: { increment: bucket.responseBytes },
                    latencyCount: { increment: bucket.latencyCount },
                    latencySumMs: { increment: bucket.latencySumMs },
                    latencyReservoir: bucket.latencyReservoir as unknown as Prisma.InputJsonValue,
                },
            });
            await retireRedisBucket(redis, key);
            flushed++;
        } catch (error) {
            if (prismaErrorCode(error) === 'P2003' && bucketCompanyId) {
                try {
                    const company = await getTenantPrisma(bucketCompanyId).company.findUnique({
                        where: { id: bucketCompanyId },
                        select: { id: true },
                    });
                    if (!company) {
                        await retireRedisBucket(redis, key);
                        logger.warn('Discarded usage metering bucket for a deleted tenant', { key });
                        continue;
                    }
                } catch (tenantLookupError) {
                    logger.error('Usage metering tenant lookup failed', {
                        error: tenantLookupError instanceof Error ? tenantLookupError.message : 'unknown',
                        key,
                    });
                }
            }
            logger.error('Usage metering flush failed', { error: error instanceof Error ? error.message : 'unknown', key });
        } finally {
            try {
                await redis.del(lockKey);
            } catch {
                // Redis is already degraded; the lock will expire on its own.
            }
        }
    }
    if (flushed > 0) {
        try {
            await evaluateUsageThresholds(new Date(before.getTime() - 1));
        } catch (error) {
            logger.error('Usage threshold evaluation failed', { error: error instanceof Error ? error.message : 'unknown' });
        }
    }
    return flushed;
}

export function startUsageMeteringFlush(): NodeJS.Timeout {
    const timer = setInterval(() => {
        void flushUsageBuckets();
    }, 60_000);
    timer.unref();
    return timer;
}

export function usageMeteringMiddleware(req: Request, res: Response, next: NextFunction): void {
    const startedAt = Date.now();
    const requestBytes = Number(req.headers['content-length'] || 0);
    let responseBytes = 0;
    const response = res as any;
    const originalWrite = response.write.bind(res);
    const originalEnd = response.end.bind(res);
    response.write = (chunk: unknown, ...args: unknown[]) => {
        if (chunk) responseBytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk));
        return originalWrite(chunk, ...args);
    };
    response.end = (chunk?: unknown, ...args: unknown[]) => {
        if (chunk) responseBytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk));
        return originalEnd(chunk, ...args);
    };
    let recorded = false;
    const record = () => {
        if (recorded) return;
        recorded = true;
        const user = (req as any).user;
        const companyId = user?.companyId || req.tenantId;
        if (!companyId || req.isAdminDomain) return;
        void recordUsageObservation({
            companyId,
            facilityId: (req as any).facility?.id || (req as any).facilityId,
            userId: user?.id,
            bucketStart: minuteStart(),
            routeTemplate: normalizeRoute(req),
            method: req.method,
            statusCode: res.statusCode || 500,
            requestBytes,
            responseBytes,
            durationMs: Date.now() - startedAt,
        });
    };
    res.once('finish', record);
    res.once('close', record);
    next();
}
