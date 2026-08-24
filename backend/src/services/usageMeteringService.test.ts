import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockRedis, mockPrisma } = vi.hoisted(() => ({
    mockRedis: {
        pipeline: vi.fn(), smembers: vi.fn(), set: vi.fn(), hgetall: vi.fn(), lrange: vi.fn(), del: vi.fn(), srem: vi.fn(),
    },
    mockPrisma: { usageMeteringBucket: { upsert: vi.fn() }, company: { findUnique: vi.fn() } },
}));

vi.mock('../queues', () => ({ getRedisConnection: () => mockRedis, isRedisAvailable: () => true }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: () => mockPrisma }));
vi.mock('../config/logger', () => ({ default: { warn: vi.fn(), error: vi.fn() } }));
vi.mock('./usageAnalyticsService', () => ({ evaluateUsageThresholds: vi.fn().mockResolvedValue(0) }));

import { flushUsageBuckets, recordUsageObservation } from './usageMeteringService';

describe('usageMeteringService', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        const pipeline = { hsetnx: vi.fn().mockReturnThis(), hincrby: vi.fn().mockReturnThis(), rpush: vi.fn().mockReturnThis(), ltrim: vi.fn().mockReturnThis(), expire: vi.fn().mockReturnThis(), sadd: vi.fn().mockReturnThis(), exec: vi.fn().mockResolvedValue([]) };
        mockRedis.pipeline.mockReturnValue(pipeline);
        mockRedis.smembers.mockResolvedValue([]);
        mockRedis.set.mockResolvedValue('OK');
        mockRedis.del.mockResolvedValue(1);
        mockRedis.srem.mockResolvedValue(1);
        mockPrisma.company.findUnique.mockResolvedValue({ id: 'company-1' });
    });

    it('records tenant-attributed requests without throwing when Redis writes succeed', async () => {
        await expect(recordUsageObservation({ companyId: 'company-1', userId: 'user-1', bucketStart: new Date('2026-07-15T12:00:00.000Z'), routeTemplate: '/api/work-orders/:id', method: 'GET', statusCode: 200, requestBytes: 12, responseBytes: 100, durationMs: 42 })).resolves.toBeUndefined();
        expect(mockRedis.pipeline).toHaveBeenCalledOnce();
    });

    it('flushes only closed buckets into a tenant-scoped upsert', async () => {
        const key = 'neryth:usage:v1:company-1:2026-07-15T11:00:00.000Z:abc';
        mockRedis.smembers.mockResolvedValue([key]);
        mockRedis.hgetall.mockResolvedValue({ companyId: 'company-1', bucketStart: '2026-07-15T11:00:00.000Z', routeTemplate: '/api/work-orders/:id', method: 'GET', attributionKey: 'facility-1|user-1|GET|/api/work-orders/:id', facilityId: 'facility-1', userId: 'user-1', requestCount: '2', errorCount: '0', blockedCount: '0', requestBytes: '12', responseBytes: '100', latencyCount: '2', latencySumMs: '80' });
        mockRedis.lrange.mockResolvedValue(['40', '40']);
        mockPrisma.usageMeteringBucket.upsert.mockResolvedValue({});

        await expect(flushUsageBuckets(new Date('2026-07-15T12:00:00.000Z'))).resolves.toBe(1);
        expect(mockPrisma.usageMeteringBucket.upsert).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ companyId_bucketStart_routeTemplate_method_attributionKey: expect.objectContaining({ companyId: 'company-1' }) }),
        }));
        expect(mockRedis.srem).toHaveBeenCalledWith('neryth:usage:v1:index', key);
    });

    it('retires a closed bucket when its tenant was deleted before the flush', async () => {
        const key = 'neryth:usage:v1:deleted-company:2026-07-15T11:00:00.000Z:abc';
        mockRedis.smembers.mockResolvedValue([key]);
        mockRedis.hgetall.mockResolvedValue({
            companyId: 'deleted-company',
            bucketStart: '2026-07-15T11:00:00.000Z',
            routeTemplate: '/api/auth/me',
            method: 'GET',
            attributionKey: '-|deleted-user|GET|/api/auth/me',
            userId: 'deleted-user',
            requestCount: '1',
            errorCount: '0',
            blockedCount: '1',
            requestBytes: '0',
            responseBytes: '0',
            latencyCount: '1',
            latencySumMs: '5',
        });
        mockRedis.lrange.mockResolvedValue(['5']);
        mockPrisma.usageMeteringBucket.upsert.mockRejectedValue({ code: 'P2003' });
        mockPrisma.company.findUnique.mockResolvedValue(null);

        await expect(flushUsageBuckets(new Date('2026-07-15T12:00:00.000Z'))).resolves.toBe(0);

        expect(mockRedis.del).toHaveBeenCalledWith(key, `${key}:latency`);
        expect(mockRedis.srem).toHaveBeenCalledWith('neryth:usage:v1:index', key);
    });
});
