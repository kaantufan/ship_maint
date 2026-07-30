import {
  UsageAlertSeverity,
  UsageAlertStatus,
  UsageMetric,
  UsageThresholdScope,
  UsageWindow,
} from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prisma } = vi.hoisted(() => ({
  prisma: {
    usageMeteringBucket: { findMany: vi.fn(), groupBy: vi.fn() },
    company: { findMany: vi.fn(), findUnique: vi.fn() },
    user: { findMany: vi.fn(), findFirst: vi.fn() },
    facility: { findFirst: vi.fn() },
    usageThreshold: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
    usageAlert: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
  },
}));

vi.mock('../config/database', () => ({ prisma }));

import {
  acknowledgeUsageAlert,
  createUsageThreshold,
  deleteUsageThreshold,
  evaluateUsageThresholds,
  getCompanyUsage,
  getUsageOverview,
  listUsageAlerts,
  listUsageThresholds,
  updateUsageThreshold,
} from './usageAnalyticsService';

const companyId = 'company-1';
const now = new Date('2026-07-30T10:15:30.000Z');

const baseThreshold = {
  id: 'threshold-1',
  companyId,
  name: 'Request threshold',
  scope: UsageThresholdScope.COMPANY,
  metric: UsageMetric.REQUEST_COUNT,
  window: UsageWindow.HOUR,
  limit: 10,
  userId: null,
  facilityId: null,
  routeTemplate: null,
  severity: UsageAlertSeverity.WARNING,
  cooldownSeconds: 3600,
  enabled: true,
  lastTriggeredAt: null,
};

const emptySums = {
  requestCount: 0,
  errorCount: 0,
  blockedCount: 0,
  requestBytes: 0n,
  responseBytes: 0n,
  latencyCount: 0,
  latencySumMs: 0n,
};

function aggregateRow(overrides: Record<string, unknown> = {}) {
  return {
    requestCount: 10,
    errorCount: 2,
    blockedCount: 1,
    requestBytes: 100n,
    responseBytes: 200n,
    latencyCount: 2,
    latencySumMs: 60n,
    latencyReservoir: [10, 50],
    ...overrides,
  };
}

describe('usageAnalyticsService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });

  it('returns a zeroed default 24-hour overview without unnecessary enrichment queries', async () => {
    prisma.usageMeteringBucket.findMany.mockResolvedValue([]);
    prisma.usageMeteringBucket.groupBy.mockResolvedValue([]);

    const result = await getUsageOverview();

    expect(result.range).toEqual({
      gte: new Date('2026-07-29T10:15:30.000Z'),
      lte: now,
    });
    expect(result.totals).toEqual({
      requests: 0,
      errors: 0,
      blocked: 0,
      errorRate: 0,
      requestBytes: 0,
      responseBytes: 0,
      avgLatencyMs: 0,
      p95LatencyMs: 0,
    });
    expect(prisma.company.findMany).not.toHaveBeenCalled();
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });

  it('aggregates rows, filters invalid latency samples, and tenant-safely enriches groups', async () => {
    prisma.usageMeteringBucket.findMany.mockResolvedValue([
      aggregateRow(),
      aggregateRow({
        requestCount: 0,
        errorCount: 0,
        blockedCount: 0,
        requestBytes: null,
        responseBytes: undefined,
        latencyCount: 0,
        latencySumMs: null,
        latencyReservoir: [Number.NaN, Number.POSITIVE_INFINITY, 100],
      }),
      aggregateRow({ latencyReservoir: { not: 'an array' } }),
    ]);
    prisma.usageMeteringBucket.groupBy
      .mockResolvedValueOnce([
        { companyId, _sum: aggregateRow() },
        { companyId: 'unknown-company', _sum: emptySums },
      ])
      .mockResolvedValueOnce([
        { companyId, userId: 'user-1', _sum: aggregateRow() },
        { companyId: 'company-2', userId: 'user-1', _sum: emptySums },
        { companyId, userId: null, _sum: emptySums },
      ])
      .mockResolvedValueOnce([
        { companyId, routeTemplate: '/api/test', method: 'GET', _sum: aggregateRow() },
      ]);
    prisma.company.findMany.mockResolvedValue([{ id: companyId, name: 'Neryth' }]);
    prisma.user.findMany.mockResolvedValue([{
      id: 'user-1',
      companyId,
      name: 'Crew',
      email: 'crew@example.test',
    }]);
    const startDate = new Date('2026-07-01');
    const endDate = new Date('2026-07-31');

    const result = await getUsageOverview({
      companyId,
      userId: 'user-1',
      facilityId: 'facility-1',
      routeTemplate: '/api/test',
      startDate,
      endDate,
    });

    expect(result.range).toEqual({ gte: startDate, lte: endDate });
    expect(result.totals).toMatchObject({
      requests: 20,
      errors: 4,
      blocked: 2,
      errorRate: 0.2,
      requestBytes: 200,
      responseBytes: 400,
      avgLatencyMs: 30,
      p95LatencyMs: 100,
    });
    expect(result.companies[1].company).toEqual({ id: 'unknown-company', name: 'Unknown company' });
    expect(result.users[0].user).toMatchObject({ name: 'Crew' });
    expect(result.users[1].user).toEqual({
      id: 'user-1',
      name: 'Unknown user',
      email: '',
      companyId: 'company-2',
    });
    expect(result.users[2].user).toBeNull();
    expect(result.routes[0]).toMatchObject({ avgLatencyMs: 30 });
  });

  it('redacts user identity in support-safe company usage', async () => {
    prisma.usageMeteringBucket.findMany.mockResolvedValue([]);
    prisma.usageMeteringBucket.groupBy
      .mockResolvedValueOnce([{ companyId, _sum: emptySums }])
      .mockResolvedValueOnce([{ companyId, userId: 'user-1', _sum: emptySums }])
      .mockResolvedValueOnce([]);
    prisma.company.findMany.mockResolvedValue([]);
    prisma.user.findMany.mockResolvedValue([{ id: 'user-1', companyId }]);

    const result = await getCompanyUsage(companyId, { supportSafe: true });
    expect(result.users[0].user).toEqual({
      id: 'user-1',
      name: 'User',
      email: '',
      companyId,
    });
    expect(prisma.user.findMany.mock.calls[0][0].select).toEqual({ id: true, companyId: true });
  });

  it.each([
    [{ name: ' ', limit: 1 }, 'INVALID_THRESHOLD'],
    [{ name: 'ok', limit: Number.NaN }, 'INVALID_THRESHOLD'],
    [{ name: 'ok', limit: 0 }, 'INVALID_THRESHOLD'],
    [{ name: 'ok', limit: 1, scope: UsageThresholdScope.USER }, 'THRESHOLD_USER_REQUIRED'],
    [{ name: 'ok', limit: 1, scope: UsageThresholdScope.FACILITY }, 'THRESHOLD_FACILITY_REQUIRED'],
    [{ name: 'ok', limit: 1, scope: UsageThresholdScope.ROUTE }, 'THRESHOLD_ROUTE_REQUIRED'],
    [{ name: 'ok', limit: 1, cooldownSeconds: 60.5 }, 'INVALID_COOLDOWN'],
    [{ name: 'ok', limit: 1, cooldownSeconds: 59 }, 'INVALID_COOLDOWN'],
    [{ name: 'ok', limit: 1, cooldownSeconds: 2_592_001 }, 'INVALID_COOLDOWN'],
  ])('validates hostile threshold input %#', async (overrides, message) => {
    const input = {
      companyId,
      name: 'ok',
      scope: UsageThresholdScope.COMPANY,
      metric: UsageMetric.REQUEST_COUNT,
      window: UsageWindow.HOUR,
      limit: 1,
    };
    Object.assign(input, overrides);
    await expect(createUsageThreshold(input)).rejects.toThrow(message);
    expect(prisma.company.findUnique).not.toHaveBeenCalled();
  });

  it('rejects missing company and cross-tenant user/facility references', async () => {
    const input = {
      companyId,
      name: 'Threshold',
      scope: UsageThresholdScope.COMPANY,
      metric: UsageMetric.REQUEST_COUNT,
      window: UsageWindow.HOUR,
      limit: 10,
      userId: 'user-1',
      facilityId: 'facility-1',
    };
    prisma.company.findUnique.mockResolvedValueOnce(null);
    await expect(createUsageThreshold(input)).rejects.toThrow('COMPANY_NOT_FOUND');

    prisma.company.findUnique.mockResolvedValue({ id: companyId });
    prisma.user.findFirst.mockResolvedValueOnce(null);
    await expect(createUsageThreshold(input)).rejects.toThrow('THRESHOLD_USER_SCOPE_MISMATCH');

    prisma.user.findFirst.mockResolvedValue({ id: 'user-1' });
    prisma.facility.findFirst.mockResolvedValueOnce(null);
    await expect(createUsageThreshold(input)).rejects.toThrow('THRESHOLD_FACILITY_SCOPE_MISMATCH');
  });

  it.each([
    [{}, { severity: UsageAlertSeverity.WARNING, cooldownSeconds: 3600, enabled: true }],
    [
      { severity: UsageAlertSeverity.CRITICAL, cooldownSeconds: 120, enabled: false },
      { severity: UsageAlertSeverity.CRITICAL, cooldownSeconds: 120, enabled: false },
    ],
  ])('creates a trimmed, scoped threshold with defaults/custom flags %#', async (overrides, expected) => {
    prisma.company.findUnique.mockResolvedValue({ id: companyId });
    prisma.usageThreshold.create.mockImplementation(async ({ data }: any) => ({ id: 'threshold-1', ...data }));
    const result = await createUsageThreshold({
      companyId,
      name: ' Threshold ',
      scope: UsageThresholdScope.COMPANY,
      metric: UsageMetric.REQUEST_COUNT,
      window: UsageWindow.HOUR,
      limit: 10,
      ...overrides,
    });
    expect(result).toMatchObject({ name: 'Threshold', ...expected });
  });

  it('lists thresholds globally or by company', async () => {
    prisma.usageThreshold.findMany.mockResolvedValue([]);
    await listUsageThresholds();
    await listUsageThresholds(companyId);
    expect(prisma.usageThreshold.findMany).toHaveBeenNthCalledWith(1, {
      where: undefined,
      orderBy: { createdAt: 'desc' },
    });
    expect(prisma.usageThreshold.findMany).toHaveBeenNthCalledWith(2, {
      where: { companyId },
      orderBy: { createdAt: 'desc' },
    });
  });

  it('rejects missing and scope-mismatched threshold updates', async () => {
    prisma.usageThreshold.findFirst.mockResolvedValueOnce(null);
    await expect(updateUsageThreshold('missing', companyId, { limit: 20 }))
      .rejects.toThrow('THRESHOLD_NOT_FOUND');

    prisma.usageThreshold.findFirst.mockResolvedValue(baseThreshold);
    prisma.user.findFirst.mockResolvedValueOnce(null);
    await expect(updateUsageThreshold('threshold-1', companyId, { userId: 'other-user' }))
      .rejects.toThrow('THRESHOLD_USER_SCOPE_MISMATCH');

    prisma.usageThreshold.findFirst.mockResolvedValue(baseThreshold);
    prisma.facility.findFirst.mockResolvedValueOnce(null);
    await expect(updateUsageThreshold('threshold-1', companyId, { facilityId: 'other-facility' }))
      .rejects.toThrow('THRESHOLD_FACILITY_SCOPE_MISMATCH');
  });

  it('updates a valid user/facility-scoped threshold', async () => {
    prisma.usageThreshold.findFirst.mockResolvedValue(baseThreshold);
    prisma.user.findFirst.mockResolvedValue({ id: 'user-1' });
    prisma.facility.findFirst.mockResolvedValue({ id: 'facility-1' });
    prisma.usageThreshold.update.mockResolvedValue({ id: 'threshold-1', limit: 20 });
    await expect(updateUsageThreshold('threshold-1', companyId, {
      limit: 20,
      userId: 'user-1',
      facilityId: 'facility-1',
    })).resolves.toMatchObject({ limit: 20 });
  });

  it('deletes exactly one scoped threshold and rejects misses', async () => {
    prisma.usageThreshold.deleteMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    await expect(deleteUsageThreshold('threshold-1', companyId)).resolves.toBeUndefined();
    await expect(deleteUsageThreshold('missing', companyId)).rejects.toThrow('THRESHOLD_NOT_FOUND');
  });

  it.each([
    [{}, 100],
    [{ companyId, status: UsageAlertStatus.OPEN, take: 250 }, 200],
    [{ take: 0 }, 100],
  ])('lists alerts with bounded take %#', async (filters, expectedTake) => {
    prisma.usageAlert.findMany.mockResolvedValue([]);
    await listUsageAlerts(filters as any);
    expect(prisma.usageAlert.findMany.mock.calls.at(-1)?.[0].take).toBe(expectedTake);
  });

  it('acknowledges an alert with actor and timestamp', async () => {
    prisma.usageAlert.update.mockResolvedValue({});
    await acknowledgeUsageAlert('alert-1', companyId, 'admin-1');
    expect(prisma.usageAlert.update).toHaveBeenCalledWith({
      where: { id: 'alert-1', companyId },
      data: {
        status: UsageAlertStatus.ACKNOWLEDGED,
        acknowledgedAt: now,
        acknowledgedBy: 'admin-1',
      },
    });
  });

  it('evaluates every metric/window, respects cooldowns, and tolerates dedupe collisions', async () => {
    const thresholds = [
      { ...baseThreshold, id: 'minute-request', window: UsageWindow.MINUTE, metric: UsageMetric.REQUEST_COUNT, limit: 5 },
      { ...baseThreshold, id: 'hour-error', metric: UsageMetric.ERROR_RATE, limit: 0.1 },
      { ...baseThreshold, id: 'day-p95', window: UsageWindow.DAY, metric: UsageMetric.P95_LATENCY_MS, limit: 40 },
      { ...baseThreshold, id: 'request-bytes', metric: UsageMetric.REQUEST_BYTES, limit: 50 },
      { ...baseThreshold, id: 'response-bytes', metric: UsageMetric.RESPONSE_BYTES, limit: 50 },
      { ...baseThreshold, id: 'blocked', metric: UsageMetric.BLOCKED_REQUEST_COUNT, limit: 1 },
      { ...baseThreshold, id: 'below', limit: 9999 },
      {
        ...baseThreshold,
        id: 'cooldown',
        limit: 1,
        lastTriggeredAt: new Date('2026-07-30T10:15:00.000Z'),
      },
    ];
    prisma.usageThreshold.findMany.mockResolvedValue(thresholds);
    prisma.usageMeteringBucket.findMany.mockResolvedValue([aggregateRow()]);
    prisma.usageAlert.create
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce({ code: 'P2002' })
      .mockResolvedValue({});
    prisma.usageThreshold.update.mockResolvedValue({});

    const created = await evaluateUsageThresholds(now);

    expect(created).toBe(5);
    expect(prisma.usageAlert.create).toHaveBeenCalledTimes(6);
    expect(prisma.usageThreshold.update).toHaveBeenCalledTimes(5);
    const starts = prisma.usageMeteringBucket.findMany.mock.calls.map(
      (call) => call[0].where.bucketStart.gte.toISOString(),
    );
    expect(starts).toContain('2026-07-30T10:15:00.000Z');
    expect(starts).toContain('2026-07-30T10:00:00.000Z');
    expect(starts).toContain('2026-07-30T00:00:00.000Z');
  });

  it('rethrows non-dedupe alert creation failures', async () => {
    prisma.usageThreshold.findMany.mockResolvedValue([baseThreshold]);
    prisma.usageMeteringBucket.findMany.mockResolvedValue([aggregateRow()]);
    const error = Object.assign(new Error('database unavailable'), { code: 'P1001' });
    prisma.usageAlert.create.mockRejectedValue(error);
    await expect(evaluateUsageThresholds(now)).rejects.toBe(error);
  });
});
