import crypto from 'crypto';
import type { ClientRateLimitInfo, Store } from 'express-rate-limit';
import { getRateLimitRedisClient } from '../services/rateLimitRedisClient';
import logger from '../config/logger';
import { ErrorCode, HttpError } from '../utils/errors';

const INCREMENT_WITH_EXPIRY_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if count == 1 or ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`;

const DECREMENT_SCRIPT = `
local current = tonumber(redis.call('GET', KEYS[1]) or '0')
if current > 0 then
  redis.call('DECR', KEYS[1])
end
return 1
`;

export interface RedisRateLimitClient {
    eval(script: string, numberOfKeys: number, ...args: Array<string | number>): Promise<unknown>;
    get(key: string): Promise<string | null>;
    pttl(key: string): Promise<number>;
    del(key: string): Promise<number>;
}

type FailureMode = 'closed' | 'emergency-local';
type EmergencyScope = 'per-key' | 'global';

interface RateLimitLogger {
    warn(message: string, metadata?: Record<string, unknown>): unknown;
}

export interface RedisRateLimitStoreOptions {
    limiterName: string;
    windowMs: number;
    environment?: string;
    namespace?: string;
    clientProvider?: () => RedisRateLimitClient | null;
    failureMode: FailureMode;
    emergencyEntryLimit?: number;
    emergencyScope?: EmergencyScope;
    commandTimeoutMs?: number;
    logger?: RateLimitLogger;
}

interface EmergencyEntry {
    totalHits: number;
    resetAt: number;
}

export class RateLimitStoreUnavailableError extends HttpError {
    constructor() {
        super(503, ErrorCode.SERVICE_UNAVAILABLE, 'Rate limit service is temporarily unavailable');
        this.name = 'RateLimitStoreUnavailableError';
    }
}

function normalizeSegment(value: string): string {
    const normalized = value.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
    if (!normalized) throw new Error('Redis rate-limit key segment cannot be empty');
    return normalized;
}

function defaultClientProvider(): RedisRateLimitClient | null {
    return getRateLimitRedisClient() as RedisRateLimitClient | null;
}

/**
 * Shared, fixed-window rate-limit store. Redis receives only SHA-256 digests of
 * client keys so emails, tenant IDs, IPs and API-key material never become
 * observable Redis key names.
 */
export class RedisRateLimitStore implements Store {
    readonly localKeys = false;
    readonly prefix: string;

    private readonly limiterName: string;
    private readonly namespace: string;
    private readonly environment: string;
    private readonly clientProvider: () => RedisRateLimitClient | null;
    private readonly failureMode: FailureMode;
    private readonly emergencyEntryLimit: number;
    private readonly emergencyScope: EmergencyScope;
    private readonly commandTimeoutMs: number;
    private readonly log: RateLimitLogger;
    private readonly emergency = new Map<string, EmergencyEntry>();
    private windowMs: number;
    private degraded = false;
    private degradationReported = false;

    constructor(options: RedisRateLimitStoreOptions) {
        if (!Number.isSafeInteger(options.windowMs) || options.windowMs <= 0) {
            throw new Error('Redis rate-limit windowMs must be a positive integer');
        }
        if (!Number.isSafeInteger(options.emergencyEntryLimit ?? 10_000) || (options.emergencyEntryLimit ?? 10_000) <= 0) {
            throw new Error('Redis rate-limit emergencyEntryLimit must be a positive integer');
        }
        if (!Number.isSafeInteger(options.commandTimeoutMs ?? 500) || (options.commandTimeoutMs ?? 500) <= 0) {
            throw new Error('Redis rate-limit commandTimeoutMs must be a positive integer');
        }

        this.limiterName = normalizeSegment(options.limiterName);
        this.environment = normalizeSegment(options.environment || process.env.NODE_ENV || 'development');
        this.namespace = (options.namespace || 'neryth:rate-limit')
            .split(':')
            .map(normalizeSegment)
            .join(':');
        this.prefix = `${this.namespace}:${this.environment}:${this.limiterName}:`;
        this.windowMs = options.windowMs;
        this.clientProvider = options.clientProvider || defaultClientProvider;
        this.failureMode = options.failureMode;
        this.emergencyEntryLimit = options.emergencyEntryLimit ?? 10_000;
        this.emergencyScope = options.emergencyScope ?? 'per-key';
        this.commandTimeoutMs = options.commandTimeoutMs ?? 500;
        this.log = options.logger || logger;
    }

    init(options: { windowMs: number }): void {
        this.windowMs = options.windowMs;
    }

    async increment(key: string): Promise<ClientRateLimitInfo> {
        const redisKey = this.redisKey(key);
        try {
            const client = this.requireClient();
            const result = await this.withTimeout(client.eval(
                INCREMENT_WITH_EXPIRY_SCRIPT,
                1,
                redisKey,
                this.windowMs,
                'increment'
            ));
            const [rawHits, rawTtl] = Array.isArray(result) ? result : [];
            const totalHits = Number(rawHits);
            const ttl = Number(rawTtl);
            if (!Number.isSafeInteger(totalHits) || totalHits <= 0 || !Number.isFinite(ttl) || ttl <= 0) {
                throw new Error('Redis returned an invalid rate-limit counter');
            }
            this.markHealthy();
            return { totalHits, resetTime: new Date(Date.now() + ttl) };
        } catch (error) {
            return this.handleFailure(redisKey, error);
        }
    }

    async get(key: string): Promise<ClientRateLimitInfo | undefined> {
        const redisKey = this.redisKey(key);
        try {
            const client = this.requireClient();
            const [rawHits, ttl] = await this.withTimeout(Promise.all([client.get(redisKey), client.pttl(redisKey)]));
            if (rawHits === null || ttl <= 0) return undefined;
            const totalHits = Number(rawHits);
            if (!Number.isSafeInteger(totalHits) || totalHits < 0) {
                throw new Error('Redis returned an invalid rate-limit counter');
            }
            this.markHealthy();
            return { totalHits, resetTime: new Date(Date.now() + ttl) };
        } catch (error) {
            if (this.failureMode === 'closed') throw this.unavailable(error);
            this.markDegraded(error);
            return this.getEmergency(this.emergencyKey(redisKey));
        }
    }

    async decrement(key: string): Promise<void> {
        const redisKey = this.redisKey(key);
        try {
            const client = this.requireClient();
            await this.withTimeout(client.eval(DECREMENT_SCRIPT, 1, redisKey, 'decrement'));
            this.markHealthy();
        } catch (error) {
            if (this.failureMode === 'closed') throw this.unavailable(error);
            this.markDegraded(error);
            const entry = this.getLiveEmergencyEntry(this.emergencyKey(redisKey));
            if (entry) entry.totalHits = Math.max(0, entry.totalHits - 1);
        }
    }

    async resetKey(key: string): Promise<void> {
        const redisKey = this.redisKey(key);
        try {
            const client = this.requireClient();
            await this.withTimeout(client.del(redisKey));
            if (this.emergencyScope === 'per-key') this.emergency.delete(redisKey);
            this.markHealthy();
        } catch (error) {
            if (this.failureMode === 'closed') throw this.unavailable(error);
            this.markDegraded(error);
            if (this.emergencyScope === 'per-key') this.emergency.delete(redisKey);
        }
    }

    isDegraded(): boolean {
        return this.degraded;
    }

    emergencySize(): number {
        return this.emergency.size;
    }

    private redisKey(key: string): string {
        const digest = crypto.createHash('sha256').update(key, 'utf8').digest('hex');
        return `${this.prefix}${digest}`;
    }

    private requireClient(): RedisRateLimitClient {
        const client = this.clientProvider();
        if (!client) throw new Error('Redis rate-limit client is unavailable');
        return client;
    }

    private async withTimeout<T>(operation: Promise<T>): Promise<T> {
        let timeout: NodeJS.Timeout | undefined;
        const deadline = new Promise<never>((_resolve, reject) => {
            timeout = setTimeout(
                () => reject(new Error('Redis rate-limit command timed out')),
                this.commandTimeoutMs
            );
            timeout.unref();
        });
        try {
            return await Promise.race([operation, deadline]);
        } finally {
            if (timeout) clearTimeout(timeout);
        }
    }

    private handleFailure(redisKey: string, error: unknown): ClientRateLimitInfo {
        if (this.failureMode === 'closed') throw this.unavailable(error);
        this.markDegraded(error);
        return this.incrementEmergency(redisKey);
    }

    private unavailable(_error: unknown): RateLimitStoreUnavailableError {
        this.markDegraded(_error);
        return new RateLimitStoreUnavailableError();
    }

    private markDegraded(_error: unknown): void {
        this.degraded = true;
        if (this.degradationReported) return;
        this.degradationReported = true;
        this.log.warn('SECURITY_RATE_STORE_DEGRADED', {
            limiter: this.limiterName,
            failureMode: this.failureMode,
        });
    }

    private markHealthy(): void {
        this.degraded = false;
        this.degradationReported = false;
    }

    private incrementEmergency(redisKey: string): ClientRateLimitInfo {
        const now = Date.now();
        const key = this.emergencyKey(redisKey);
        let entry = this.getLiveEmergencyEntry(key, now);
        if (!entry) {
            this.ensureEmergencyCapacity();
            entry = { totalHits: 0, resetAt: now + this.windowMs };
            this.emergency.set(key, entry);
        }
        entry.totalHits += 1;
        return { totalHits: entry.totalHits, resetTime: new Date(entry.resetAt) };
    }

    private getEmergency(redisKey: string): ClientRateLimitInfo | undefined {
        const entry = this.getLiveEmergencyEntry(redisKey);
        return entry ? { totalHits: entry.totalHits, resetTime: new Date(entry.resetAt) } : undefined;
    }

    private emergencyKey(redisKey: string): string {
        return this.emergencyScope === 'global'
            ? `${this.prefix}__process_global__`
            : redisKey;
    }

    private getLiveEmergencyEntry(redisKey: string, now = Date.now()): EmergencyEntry | undefined {
        const entry = this.emergency.get(redisKey);
        if (!entry) return undefined;
        if (entry.resetAt <= now) {
            this.emergency.delete(redisKey);
            return undefined;
        }
        return entry;
    }

    private ensureEmergencyCapacity(): void {
        if (this.emergency.size < this.emergencyEntryLimit) return;
        let oldestKey: string | undefined;
        let oldestReset = Number.POSITIVE_INFINITY;
        for (const [key, entry] of this.emergency) {
            if (entry.resetAt < oldestReset) {
                oldestKey = key;
                oldestReset = entry.resetAt;
            }
        }
        if (oldestKey) this.emergency.delete(oldestKey);
    }
}

export function criticalRateLimitFailureMode(nodeEnv = process.env.NODE_ENV): FailureMode {
    return nodeEnv === 'production' ? 'closed' : 'emergency-local';
}
