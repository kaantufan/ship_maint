import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    redisAvailable: true,
    redis: null as Record<string, ReturnType<typeof vi.fn>> | null,
}));

const mocks = vi.hoisted(() => ({
    getTenantPrisma: vi.fn(),
    evaluateThresholds: vi.fn(),
    logger: {
        warn: vi.fn(),
        error: vi.fn(),
    },
}));

vi.mock('../queues', () => ({
    isRedisAvailable: () => state.redisAvailable,
    getRedisConnection: () => state.redis,
}));
vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mocks.getTenantPrisma,
}));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('./usageAnalyticsService', () => ({
    evaluateUsageThresholds: mocks.evaluateThresholds,
}));

import {
    flushUsageBuckets,
    recordUsageObservation,
    startUsageMeteringFlush,
    usageMeteringMiddleware,
} from './usageMeteringService';

function pipeline() {
    const value = {
        hsetnx: vi.fn(),
        hincrby: vi.fn(),
        rpush: vi.fn(),
        ltrim: vi.fn(),
        expire: vi.fn(),
        sadd: vi.fn(),
        exec: vi.fn().mockResolvedValue([]),
    };
    for (const method of [
        'hsetnx',
        'hincrby',
        'rpush',
        'ltrim',
        'expire',
        'sadd',
    ] as const) {
        value[method].mockReturnValue(value);
    }
    return value;
}

function redis() {
    return {
        pipeline: vi.fn().mockReturnValue(pipeline()),
        smembers: vi.fn().mockResolvedValue([]),
        set: vi.fn().mockResolvedValue('OK'),
        hgetall: vi.fn().mockResolvedValue({}),
        lrange: vi.fn().mockResolvedValue([]),
        del: vi.fn().mockResolvedValue(1),
        srem: vi.fn().mockResolvedValue(1),
    };
}

function observation(overrides: Record<string, unknown> = {}) {
    return {
        companyId: 'company-1',
        facilityId: 'facility-1',
        userId: 'user-1',
        bucketStart: new Date('2026-07-30T12:00:00.000Z'),
        routeTemplate: '/api/work-orders/:id',
        method: 'POST',
        statusCode: 200,
        requestBytes: 12,
        responseBytes: 34,
        durationMs: 56,
        ...overrides,
    };
}

function bucketHash(overrides: Record<string, string> = {}) {
    return {
        companyId: 'company-1',
        bucketStart: '2026-07-30T11:00:00.000Z',
        routeTemplate: '/api/work-orders/:id',
        method: 'POST',
        facilityId: 'facility-1',
        userId: 'user-1',
        attributionKey: 'facility-1|user-1|POST|/api/work-orders/:id',
        requestCount: '2',
        errorCount: '1',
        blockedCount: '1',
        requestBytes: '12',
        responseBytes: '34',
        latencyCount: '2',
        latencySumMs: '100',
        ...overrides,
    };
}

function testResponse() {
    const emitter = new EventEmitter();
    return Object.assign(emitter, {
        statusCode: 200,
        write: vi.fn((_chunk?: unknown) => true),
        end: vi.fn((_chunk?: unknown) => emitter),
    });
}

describe('usage metering branch coverage', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        state.redisAvailable = true;
        state.redis = redis();
        mocks.getTenantPrisma.mockReturnValue({
            usageMeteringBucket: {
                upsert: vi.fn().mockResolvedValue({ id: 'bucket-1' }),
            },
        });
        mocks.evaluateThresholds.mockResolvedValue(0);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('skips observations without tenant or Redis ownership', async () => {
        await recordUsageObservation(observation({ companyId: '' }) as never);
        expect(state.redis?.pipeline).not.toHaveBeenCalled();

        state.redisAvailable = false;
        await recordUsageObservation(observation() as never);
        expect(state.redis?.pipeline).not.toHaveBeenCalled();

        state.redisAvailable = true;
        state.redis = null;
        await expect(recordUsageObservation(observation() as never)).resolves.toBeUndefined();
    });

    it.each([
        [401, true, false],
        [403, true, false],
        [429, true, false],
        [500, false, true],
        [200, false, false],
    ])('records HTTP %s blocked=%s failed=%s', async (
        statusCode,
        blocked,
        failed,
    ) => {
        const client = state.redis!;
        const pipe = pipeline();
        client.pipeline.mockReturnValueOnce(pipe);

        await recordUsageObservation(observation({
            statusCode,
            requestBytes: -12.8,
            responseBytes: 34.9,
            durationMs: -5.2,
        }) as never);

        expect(pipe.hsetnx).toHaveBeenCalledWith(
            expect.stringMatching(/^neryth:usage:v1:company-1:/),
            'facilityId',
            'facility-1',
        );
        expect(pipe.hsetnx).toHaveBeenCalledWith(
            expect.any(String),
            'userId',
            'user-1',
        );
        expect(pipe.hincrby).toHaveBeenCalledWith(
            expect.any(String),
            'requestBytes',
            0,
        );
        expect(pipe.hincrby).toHaveBeenCalledWith(
            expect.any(String),
            'responseBytes',
            34,
        );
        expect(pipe.rpush).toHaveBeenCalledWith(expect.stringContaining(':latency'), 0);
        const fields = pipe.hincrby.mock.calls.map((call) => call[1]);
        expect(fields.includes('blockedCount')).toBe(blocked);
        expect(fields.includes('errorCount')).toBe(failed);
        expect(pipe.exec).toHaveBeenCalled();
    });

    it('omits optional attribution and contains Redis pipeline failures', async () => {
        const client = state.redis!;
        let pipe = pipeline();
        client.pipeline.mockReturnValueOnce(pipe);
        await recordUsageObservation(observation({
            facilityId: undefined,
            userId: undefined,
        }) as never);
        expect(pipe.hsetnx).not.toHaveBeenCalledWith(
            expect.any(String),
            'facilityId',
            expect.anything(),
        );
        expect(pipe.hsetnx).not.toHaveBeenCalledWith(
            expect.any(String),
            'userId',
            expect.anything(),
        );

        pipe = pipeline();
        pipe.exec.mockRejectedValueOnce(new Error('Redis write down'));
        client.pipeline.mockReturnValueOnce(pipe);
        await recordUsageObservation(observation() as never);
        expect(mocks.logger.warn).toHaveBeenCalledWith(
            'Usage metering write failed',
            { error: 'Redis write down' },
        );

        client.pipeline.mockImplementationOnce(() => {
            throw 'opaque Redis failure';
        });
        await recordUsageObservation(observation() as never);
        expect(mocks.logger.warn).toHaveBeenLastCalledWith(
            'Usage metering write failed',
            { error: 'unknown' },
        );
    });

    it('skips flushing without Redis and contains index read failures', async () => {
        state.redisAvailable = false;
        await expect(flushUsageBuckets()).resolves.toBe(0);

        state.redisAvailable = true;
        state.redis = null;
        await expect(flushUsageBuckets()).resolves.toBe(0);

        state.redis = redis();
        state.redis.smembers.mockRejectedValueOnce(new Error('index down'));
        await expect(flushUsageBuckets()).resolves.toBe(0);
        expect(mocks.logger.warn).toHaveBeenCalledWith(
            'Usage metering index read failed',
            { error: 'index down' },
        );

        state.redis.smembers.mockRejectedValueOnce('opaque');
        await expect(flushUsageBuckets()).resolves.toBe(0);
        expect(mocks.logger.warn).toHaveBeenLastCalledWith(
            'Usage metering index read failed',
            { error: 'unknown' },
        );
    });

    it('continues past lock errors and already-owned buckets', async () => {
        const client = state.redis!;
        client.smembers.mockResolvedValue(['key-1', 'key-2', 'key-3']);
        client.set
            .mockRejectedValueOnce(new Error('lock down'))
            .mockRejectedValueOnce('opaque')
            .mockResolvedValueOnce(null);

        await expect(flushUsageBuckets(
            new Date('2026-07-30T12:00:00.000Z'),
        )).resolves.toBe(0);
        expect(mocks.logger.warn).toHaveBeenCalledWith(
            'Usage metering lock failed',
            { error: 'lock down' },
        );
        expect(mocks.logger.warn).toHaveBeenCalledWith(
            'Usage metering lock failed',
            { error: 'unknown' },
        );
        expect(client.hgetall).not.toHaveBeenCalled();
    });

    it.each([
        ['missing date', bucketHash({ bucketStart: '' })],
        ['invalid date', bucketHash({ bucketStart: 'not-a-date' })],
        ['open bucket', bucketHash({ bucketStart: '2026-07-30T12:00:00.000Z' })],
        ['missing company', bucketHash({ companyId: '' })],
        ['missing route', bucketHash({ routeTemplate: '' })],
        ['missing method', bucketHash({ method: '' })],
        ['missing attribution', bucketHash({ attributionKey: '' })],
    ])('skips %s without persisting an invalid bucket', async (_label, hash) => {
        const client = state.redis!;
        client.smembers.mockResolvedValue(['bucket-key']);
        client.hgetall.mockResolvedValue(hash);

        await expect(flushUsageBuckets(
            new Date('2026-07-30T12:00:00.000Z'),
        )).resolves.toBe(0);
        expect(mocks.getTenantPrisma).not.toHaveBeenCalled();
        expect(client.del).toHaveBeenCalledWith('bucket-key:flush-lock');
    });

    it('sanitizes bucket numerics, reservoir values, and optional identities', async () => {
        const client = state.redis!;
        const db = {
            usageMeteringBucket: { upsert: vi.fn().mockResolvedValue({}) },
        };
        mocks.getTenantPrisma.mockReturnValue(db);
        client.smembers.mockResolvedValue(['bucket-key']);
        client.hgetall.mockResolvedValue(bucketHash({
            facilityId: '',
            userId: '',
            requestCount: '-4.8',
            errorCount: 'Infinity',
            blockedCount: '3.9',
            requestBytes: 'invalid-bigint',
            responseBytes: '',
            latencyCount: 'NaN',
            latencySumMs: 'invalid-bigint',
        }));
        client.lrange.mockResolvedValue([
            '1',
            'NaN',
            '2',
            ...Array.from({ length: 130 }, (_, index) => String(index + 3)),
        ]);

        const flushed = await flushUsageBuckets(
            new Date('2026-07-30T12:00:00.000Z'),
        );

        expect(flushed).toBe(1);
        expect(mocks.getTenantPrisma).toHaveBeenCalledWith('company-1');
        expect(db.usageMeteringBucket.upsert).toHaveBeenCalledWith({
            where: {
                companyId_bucketStart_routeTemplate_method_attributionKey: {
                    companyId: 'company-1',
                    bucketStart: new Date('2026-07-30T11:00:00.000Z'),
                    routeTemplate: '/api/work-orders/:id',
                    method: 'POST',
                    attributionKey: 'facility-1|user-1|POST|/api/work-orders/:id',
                },
            },
            create: expect.objectContaining({
                facilityId: undefined,
                userId: undefined,
                requestCount: 0,
                errorCount: 0,
                blockedCount: 3,
                requestBytes: 0n,
                responseBytes: 0n,
                latencyCount: 0,
                latencySumMs: 0n,
                latencyReservoir: expect.any(Array),
            }),
            update: expect.objectContaining({
                requestCount: { increment: 0 },
                blockedCount: { increment: 3 },
                requestBytes: { increment: 0n },
            }),
        });
        const create = db.usageMeteringBucket.upsert.mock.calls[0][0].create;
        expect(create.latencyReservoir).toHaveLength(128);
        expect(create.latencyReservoir).not.toContainEqual(Number.NaN);
        expect(client.del).toHaveBeenCalledWith(
            'bucket-key',
            'bucket-key:latency',
        );
        expect(client.srem).toHaveBeenCalledWith(
            'neryth:usage:v1:index',
            'bucket-key',
        );
        expect(mocks.evaluateThresholds).toHaveBeenCalledWith(
            new Date('2026-07-30T11:59:59.999Z'),
        );
    });

    it('contains per-bucket persistence and lock cleanup failures', async () => {
        const client = state.redis!;
        client.smembers.mockResolvedValue(['bucket-key']);
        client.hgetall.mockResolvedValue(bucketHash());
        client.lrange.mockResolvedValue(['50']);
        const db = {
            usageMeteringBucket: {
                upsert: vi.fn().mockRejectedValueOnce(new Error('database down')),
            },
        };
        mocks.getTenantPrisma.mockReturnValue(db);
        client.del.mockRejectedValueOnce(new Error('lock cleanup down'));

        await expect(flushUsageBuckets(
            new Date('2026-07-30T12:00:00.000Z'),
        )).resolves.toBe(0);
        expect(mocks.logger.error).toHaveBeenCalledWith(
            'Usage metering flush failed',
            { error: 'database down', key: 'bucket-key' },
        );

        db.usageMeteringBucket.upsert.mockRejectedValueOnce('opaque');
        client.del.mockResolvedValue(1);
        await flushUsageBuckets(new Date('2026-07-30T12:00:00.000Z'));
        expect(mocks.logger.error).toHaveBeenCalledWith(
            'Usage metering flush failed',
            { error: 'unknown', key: 'bucket-key' },
        );
    });

    it('contains threshold evaluation failures after a successful flush', async () => {
        const client = state.redis!;
        client.smembers.mockResolvedValue(['bucket-key']);
        client.hgetall.mockResolvedValue(bucketHash());
        client.lrange.mockResolvedValue(['50']);
        mocks.evaluateThresholds.mockRejectedValueOnce(
            new Error('threshold query down'),
        );

        await expect(flushUsageBuckets(
            new Date('2026-07-30T12:00:00.000Z'),
        )).resolves.toBe(1);
        expect(mocks.logger.error).toHaveBeenCalledWith(
            'Usage threshold evaluation failed',
            { error: 'threshold query down' },
        );

        client.smembers.mockResolvedValueOnce(['bucket-key-2']);
        client.hgetall.mockResolvedValueOnce(bucketHash());
        mocks.evaluateThresholds.mockRejectedValueOnce('opaque');
        await flushUsageBuckets(new Date('2026-07-30T12:00:00.000Z'));
        expect(mocks.logger.error).toHaveBeenLastCalledWith(
            'Usage threshold evaluation failed',
            { error: 'unknown' },
        );
    });

    it('starts an unrefed minute flush timer', () => {
        vi.useFakeTimers();
        state.redisAvailable = false;

        const timer = startUsageMeteringFlush();
        expect(timer).toBeDefined();
        vi.advanceTimersByTime(60_000);
    });

    it('records response bytes once with route, user, and facility attribution', async () => {
        const res = testResponse();
        const req = {
            headers: { 'content-length': '12' },
            route: { path: '/:id' },
            baseUrl: '/api/work-orders',
            method: 'PATCH',
            user: { id: 'user-1', companyId: 'company-1' },
            facility: { id: 'facility-1' },
            tenantId: 'company-fallback',
            isAdminDomain: false,
        };
        const next = vi.fn();

        usageMeteringMiddleware(req as never, res as never, next);
        expect(next).toHaveBeenCalled();
        expect(res.write(Buffer.from('abc'))).toBe(true);
        res.write('de');
        res.write(undefined);
        res.end(Buffer.from('fgh'));
        res.end('ij');
        res.end();
        res.emit('finish');
        res.emit('close');

        await vi.waitFor(() => expect(state.redis?.pipeline).toHaveBeenCalledTimes(1));
        const pipe = state.redis!.pipeline.mock.results[0].value as ReturnType<typeof pipeline>;
        expect(pipe.hincrby).toHaveBeenCalledWith(
            expect.any(String),
            'requestBytes',
            12,
        );
        expect(pipe.hincrby).toHaveBeenCalledWith(
            expect.any(String),
            'responseBytes',
            10,
        );
        expect(pipe.hsetnx).toHaveBeenCalledWith(
            expect.any(String),
            'routeTemplate',
            '/api/work-orders/:id',
        );
    });

    it.each([
        ['tenant fallback', {
            tenantId: 'company-tenant',
            facilityId: 'facility-fallback',
            route: undefined,
            baseUrl: '',
            isAdminDomain: false,
        }, true, '/api/UNMATCHED'],
        ['root route', {
            tenantId: 'company-tenant',
            route: { path: '/' },
            baseUrl: '',
            isAdminDomain: false,
        }, true, '/api/UNMATCHED'],
        ['admin domain', {
            tenantId: 'company-tenant',
            route: { path: '/health' },
            baseUrl: '/api',
            isAdminDomain: true,
        }, false, undefined],
        ['anonymous tenant', {
            route: { path: '/health' },
            baseUrl: '/api',
            isAdminDomain: false,
        }, false, undefined],
    ] as const)('%s middleware recording=%s', async (
        _label,
        overrides,
        shouldRecord,
        expectedRoute,
    ) => {
        const res = testResponse();
        res.statusCode = 0;
        const req = {
            headers: {},
            method: 'GET',
            ...overrides,
        };
        usageMeteringMiddleware(req as never, res as never, vi.fn());
        res.emit('close');

        if (shouldRecord) {
            await vi.waitFor(() => expect(state.redis?.pipeline).toHaveBeenCalled());
            const pipe = state.redis!.pipeline.mock.results[0].value as ReturnType<typeof pipeline>;
            expect(pipe.hsetnx).toHaveBeenCalledWith(
                expect.any(String),
                'routeTemplate',
                expectedRoute,
            );
            expect(pipe.hincrby).toHaveBeenCalledWith(
                expect.any(String),
                'errorCount',
                1,
            );
        } else {
            expect(state.redis?.pipeline).not.toHaveBeenCalled();
        }
    });
});
