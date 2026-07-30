import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const mocks = vi.hoisted(() => ({
  prisma: {
    errorTrackingLog: { count: vi.fn(), groupBy: vi.fn(), findMany: vi.fn() },
    refreshToken: { count: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    godAuditLog: { findMany: vi.fn(), create: vi.fn() },
    company: { findMany: vi.fn(), findUnique: vi.fn() },
    activityLog: { findMany: vi.fn(), count: vi.fn() },
    loginAttempt: { findMany: vi.fn() },
    user: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), count: vi.fn() },
    facility: { findMany: vi.fn(), count: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  },
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
  cpus: vi.fn(),
}));

vi.mock('../config/database', () => ({ prisma: mocks.prisma }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('os', () => ({
  default: { cpus: mocks.cpus },
}));

import router from './godDashboard';

function handler(method: string, path: string) {
  const layer = (router as any).stack.find(
    (candidate: any) => candidate.route?.path === path && candidate.route.methods[method],
  );
  if (!layer) throw new Error(`Missing route ${method} ${path}`);
  return layer.route.stack.at(-1).handle;
}

function request(overrides: Record<string, unknown> = {}) {
  return createMockReq({
    adminUser: {
      id: 'platform-admin-1',
      email: 'platform@example.test',
      role: 'PLATFORM_ADMIN',
    } as any,
    params: {},
    query: {},
    body: {},
    ip: '',
    ...overrides,
  } as any);
}

async function flushImmediate() {
  await vi.runAllTimersAsync();
}

const dashboard = handler('get', '/dashboard');
const errors = handler('get', '/errors');
const companyActivity = handler('get', '/company/:id/activity');
const companyUsers = handler('get', '/company/:id/users');
const sessions = handler('get', '/sessions');
const approve = handler('post', '/users/:id/approve');
const health = handler('get', '/system-health');
const personnel = handler('get', '/personnel');
const activityHours = handler('get', '/users/activity-hours');
const facilities = handler('get', '/facilities');
const updateUser = handler('put', '/users/:id');
const deactivate = handler('put', '/users/:id/deactivate');
const activityLogs = handler('get', '/activity-logs');

describe('god dashboard backend route behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-30T10:00:00.000Z'));
    mocks.prisma.godAuditLog.create.mockResolvedValue({});
    mocks.prisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
    mocks.cpus.mockReturnValue([{
      model: 'Test CPU',
      times: { user: 50, nice: 0, sys: 25, idle: 25, irq: 0 },
    }]);
  });

  it('builds enriched dashboard aggregates and logs audit failures safely', async () => {
    mocks.prisma.errorTrackingLog.count
      .mockResolvedValueOnce(10)
      .mockResolvedValueOnce(3);
    mocks.prisma.errorTrackingLog.groupBy
      .mockResolvedValueOnce([{ type: 'API', _count: 4 }])
      .mockResolvedValueOnce([
        { companyId: 'company-1', _count: 5 },
        { companyId: 'company-missing', _count: 2 },
      ]);
    mocks.prisma.refreshToken.count.mockResolvedValue(7);
    mocks.prisma.godAuditLog.findMany.mockResolvedValue([{ id: 'audit-1' }]);
    mocks.prisma.company.findMany.mockResolvedValue([{
      id: 'company-1',
      name: 'Neryth',
      subdomain: 'neryth',
    }]);
    mocks.prisma.godAuditLog.create.mockRejectedValue(new Error('audit unavailable'));
    const res = createMockRes();

    await dashboard(request(), res);
    await flushImmediate();

    expect(res.body.data).toMatchObject({
      totalErrors24h: 10,
      criticalErrors24h: 3,
      errorsByType: [{ type: 'API', count: 4 }],
      errorsByCompany: [
        {
          companyId: 'company-1',
          companyName: 'Neryth',
          subdomain: 'neryth',
          count: 5,
        },
        {
          companyId: 'company-missing',
          companyName: 'Unknown',
          subdomain: 'unknown',
          count: 2,
        },
      ],
      activeSessionCount: 7,
    });
    expect(mocks.logger.error).toHaveBeenCalledWith(
      'God audit log write failed',
      { error: 'audit unavailable' },
    );
  });

  it('skips company enrichment for an empty dashboard and maps failures', async () => {
    mocks.prisma.errorTrackingLog.count.mockResolvedValue(0);
    mocks.prisma.errorTrackingLog.groupBy.mockResolvedValue([]);
    mocks.prisma.refreshToken.count.mockResolvedValue(0);
    mocks.prisma.godAuditLog.findMany.mockResolvedValue([]);
    const ok = createMockRes();
    await dashboard(request({ ip: '203.0.113.1' }), ok);
    expect(mocks.prisma.company.findMany).not.toHaveBeenCalled();

    mocks.prisma.errorTrackingLog.count.mockRejectedValueOnce(new Error('failed'));
    const failed = createMockRes();
    await dashboard(request(), failed);
    expect(failed.statusCode).toBe(500);
  });

  it('lists errors with bounded pagination and every filter', async () => {
    mocks.prisma.errorTrackingLog.findMany.mockResolvedValue([{ id: 'error-1' }]);
    mocks.prisma.errorTrackingLog.count.mockResolvedValue(101);
    const res = createMockRes();
    await errors(request({
      query: {
        page: '99999',
        pageSize: '999',
        companyId: 'company-1',
        type: 'API',
        severity: 'critical',
        from: '2026-07-01',
        to: '2026-07-30',
      },
    }), res);
    expect(res.body).toMatchObject({
      page: 10000,
      pageSize: 100,
      totalPages: 2,
    });
    expect(mocks.prisma.errorTrackingLog.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        companyId: 'company-1',
        type: 'API',
        severity: 'critical',
        createdAt: {
          gte: new Date('2026-07-01'),
          lte: new Date('2026-07-30'),
        },
      },
      skip: 999900,
      take: 100,
    }));
  });

  it('uses safe error list defaults, logs audit rejection, and maps query failures', async () => {
    mocks.prisma.errorTrackingLog.findMany.mockResolvedValue([]);
    mocks.prisma.errorTrackingLog.count.mockResolvedValue(0);
    mocks.prisma.godAuditLog.create.mockRejectedValue(new Error('audit failed'));
    const ok = createMockRes();
    await errors(request(), ok);
    await flushImmediate();
    expect(ok.body).toMatchObject({ page: 1, pageSize: 50, totalPages: 0 });

    mocks.prisma.errorTrackingLog.findMany.mockRejectedValueOnce(new Error('failed'));
    const failed = createMockRes();
    await errors(request(), failed);
    expect(failed.statusCode).toBe(500);
  });

  it('returns 404 for missing company activity and a complete tenant activity view', async () => {
    mocks.prisma.company.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'company-1', name: 'Neryth' });
    const missing = createMockRes();
    await companyActivity(request({ params: { id: 'missing' } }), missing);
    expect(missing.statusCode).toBe(404);

    mocks.prisma.activityLog.findMany.mockResolvedValue([{ id: 'activity-1' }]);
    mocks.prisma.errorTrackingLog.findMany.mockResolvedValue([{ id: 'error-1' }]);
    mocks.prisma.loginAttempt.findMany.mockResolvedValue([{ id: 'login-1' }]);
    const ok = createMockRes();
    await companyActivity(request({
      params: { id: 'company-1' },
      ip: '203.0.113.2',
    }), ok);
    expect(ok.body.data).toMatchObject({
      company: { id: 'company-1' },
      recentActivity: [{ id: 'activity-1' }],
      recentErrors: [{ id: 'error-1' }],
      loginAttempts: [{ id: 'login-1' }],
    });
  });

  it('maps company activity failures', async () => {
    mocks.prisma.company.findUnique.mockRejectedValue(new Error('failed'));
    const res = createMockRes();
    await companyActivity(request({ params: { id: 'company-1' } }), res);
    expect(res.statusCode).toBe(500);
  });

  it('maps company user counts and audit failures', async () => {
    mocks.prisma.user.findMany.mockResolvedValue([{
      id: 'user-1',
      _count: { refreshTokens: 2, activityLogs: 9 },
    }]);
    mocks.prisma.godAuditLog.create.mockRejectedValue(new Error('audit failed'));
    const res = createMockRes();
    await companyUsers(request({ params: { id: 'company-1' } }), res);
    await flushImmediate();
    expect(res.body.data).toEqual([{
      id: 'user-1',
      activeSessions: 2,
      totalActivity: 9,
      _count: undefined,
    }]);
  });

  it('maps company user query failures', async () => {
    mocks.prisma.user.findMany.mockRejectedValue(new Error('failed'));
    const res = createMockRes();
    await companyUsers(request({ params: { id: 'company-1' } }), res);
    expect(res.statusCode).toBe(500);
  });

  it('lists sessions and maps query failures', async () => {
    mocks.prisma.refreshToken.findMany
      .mockResolvedValueOnce([{ id: 'session-1' }])
      .mockRejectedValueOnce(new Error('failed'));
    mocks.prisma.godAuditLog.create.mockRejectedValue(new Error('audit failed'));
    const ok = createMockRes();
    await sessions(request(), ok);
    await flushImmediate();
    expect(ok.body.data).toEqual([{ id: 'session-1' }]);
    const failed = createMockRes();
    await sessions(request(), failed);
    expect(failed.statusCode).toBe(500);
  });

  it('handles missing/already-approved/new user approval and failures', async () => {
    const approved = {
      id: 'user-1',
      name: 'Crew',
      email: 'crew@example.test',
      status: 'APPROVED',
      companyId: 'company-1',
    };
    mocks.prisma.user.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(approved)
      .mockResolvedValueOnce({ ...approved, status: 'PENDING' })
      .mockRejectedValueOnce(new Error('failed'));
    mocks.prisma.user.update.mockResolvedValue(approved);

    for (const expectedStatus of [404, 200, 200, 500]) {
      const res = createMockRes();
      await approve(request({ params: { id: 'user-1' } }), res);
      expect(res.statusCode).toBe(expectedStatus);
    }
    expect(mocks.prisma.user.update).toHaveBeenCalledTimes(1);
  });

  it('calculates system health with requests and zero-request fallback', async () => {
    mocks.prisma.errorTrackingLog.count
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(0);
    mocks.prisma.activityLog.count
      .mockResolvedValueOnce(8)
      .mockResolvedValueOnce(0);
    const withRequests = createMockRes();
    await health(request(), withRequests);
    expect(withRequests.body.data).toMatchObject({
      cpu: { model: 'Test CPU', count: 1, usage: 75 },
      apiStats: { totalRequests24h: 10, totalErrors24h: 2, errorRate: 20 },
    });

    mocks.cpus.mockReturnValueOnce([{
      model: undefined,
      times: { user: 0, nice: 0, sys: 0, idle: 1, irq: 0 },
    }]);
    const empty = createMockRes();
    await health(request(), empty);
    expect(empty.body.data).toMatchObject({
      cpu: { model: 'Unknown', usage: 0 },
      apiStats: { totalRequests24h: 0, errorRate: 0 },
    });
  });

  it('maps health check failures', async () => {
    mocks.prisma.$queryRaw.mockRejectedValue(new Error('database unavailable'));
    const res = createMockRes();
    await health(request(), res);
    expect(res.statusCode).toBe(500);
  });

  it('lists filtered personnel with nullable enrichment and safe pagination', async () => {
    mocks.prisma.user.findMany.mockResolvedValue([
      {
        id: 'user-1',
        name: 'Crew',
        email: 'crew@example.test',
        role: 'TECHNICIAN',
        status: 'APPROVED',
        isActive: true,
        companyId: 'company-1',
        company: { name: 'Neryth' },
        rank: { name: 'Engineer' },
        _count: { activityLogs: 3 },
        createdAt: new Date('2026-01-01'),
      },
      {
        id: 'user-2',
        name: 'Unknown',
        email: 'unknown@example.test',
        role: 'VIEWER',
        status: 'PENDING',
        isActive: false,
        companyId: 'company-2',
        company: null,
        rank: null,
        _count: { activityLogs: 0 },
        createdAt: new Date('2026-01-02'),
      },
    ]);
    mocks.prisma.user.count.mockResolvedValue(2);
    const res = createMockRes();
    await personnel(request({
      query: {
        page: '-2',
        limit: '1000',
        companyId: 'company-1',
        status: 'APPROVED',
        role: 'TECHNICIAN',
        search: 'crew',
      },
    }), res);
    expect(res.body.pagination).toEqual({ page: 1, limit: 100, total: 2, totalPages: 1 });
    expect(res.body.data[0]).toMatchObject({ companyName: 'Neryth', rankName: 'Engineer' });
    expect(res.body.data[1]).toMatchObject({ companyName: 'Unknown', rankName: null });
  });

  it('uses personnel defaults and maps failures', async () => {
    mocks.prisma.user.findMany
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('failed'));
    mocks.prisma.user.count.mockResolvedValue(0);
    const ok = createMockRes();
    await personnel(request(), ok);
    expect(ok.body.pagination).toMatchObject({ page: 1, limit: 15 });
    const failed = createMockRes();
    await personnel(request(), failed);
    expect(failed.statusCode).toBe(500);
  });

  it.each([
    ['7d', 7],
    ['90d', 90],
    [undefined, 30],
  ])('builds activity heatmap for period %s', async (period, days) => {
    mocks.prisma.activityLog.findMany.mockResolvedValue([
      { createdAt: new Date('2026-07-29T10:00:00.000Z') },
      { createdAt: new Date('2026-07-29T11:00:00.000Z') },
      { createdAt: new Date('2026-07-29T11:30:00.000Z') },
    ]);
    const res = createMockRes();
    await activityHours(request({
      query: { period, companyId: 'company-1' },
    }), res);
    expect(res.body.data).toMatchObject({
      totalActions: 3,
      averageDailyActive: 3,
      peakHours: { start: 12, end: 15 },
    });
    expect(mocks.prisma.activityLog.findMany.mock.calls.at(-1)?.[0].where).toEqual({
      createdAt: { gte: new Date(nowMinusDays(days)) },
      companyId: 'company-1',
    });
  });

  it('returns empty activity defaults and maps failures', async () => {
    mocks.prisma.activityLog.findMany
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('failed'));
    const ok = createMockRes();
    await activityHours(request(), ok);
    expect(ok.body.data).toMatchObject({
      heatmap: [],
      peakHours: { start: 9, end: 12 },
      averageDailyActive: 0,
    });
    const failed = createMockRes();
    await activityHours(request(), failed);
    expect(failed.statusCode).toBe(500);
  });

  it.each([
    ['active', { isActive: true, deletedAt: null }],
    ['inactive', { OR: [{ isActive: false }, { deletedAt: { not: null } }] }],
    [undefined, {}],
  ])('lists facilities with status %s', async (status, statusWhere) => {
    mocks.prisma.facility.findMany.mockResolvedValue([
      {
        id: 'facility-1',
        name: 'Vessel',
        identifier: 'IMO-1',
        flag: null,
        isActive: true,
        companyId: 'company-1',
        company: null,
        facilityType: null,
        _count: { assignments: 2, workOrders: 4 },
        createdAt: new Date(),
      },
    ]);
    mocks.prisma.facility.count.mockResolvedValue(1);
    const res = createMockRes();
    await facilities(request({
      query: {
        status,
        search: status ? 'vessel' : '',
        companyId: status ? 'company-1' : undefined,
        page: '2',
        limit: '5',
      },
    }), res);
    expect(res.body.data[0]).toMatchObject({
      companyName: 'Unknown',
      facilityType: null,
      personnelCount: 2,
      taskCount: 4,
    });
    expect(mocks.prisma.facility.findMany.mock.calls.at(-1)?.[0].where).toMatchObject(statusWhere);
  });

  it('maps facility list failures', async () => {
    mocks.prisma.facility.findMany.mockRejectedValue(new Error('failed'));
    mocks.prisma.facility.count.mockResolvedValue(0);
    const res = createMockRes();
    await facilities(request(), res);
    expect(res.statusCode).toBe(500);
  });

  it('rejects missing/no-op user updates and applies every accepted field', async () => {
    const existing = {
      id: 'user-1',
      name: 'Crew',
      email: 'crew@example.test',
      role: 'VIEWER',
      isActive: true,
      companyId: 'company-1',
    };
    mocks.prisma.user.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(existing)
      .mockResolvedValueOnce(existing);
    const missing = createMockRes();
    await updateUser(request({ params: { id: 'user-1' } }), missing);
    expect(missing.statusCode).toBe(404);
    const noop = createMockRes();
    await updateUser(request({ params: { id: 'user-1' } }), noop);
    expect(noop.statusCode).toBe(400);

    mocks.prisma.user.update.mockResolvedValue({
      ...existing,
      name: 'Updated',
      role: 'TECHNICIAN',
      isActive: false,
      status: 'APPROVED',
      company: null,
      rank: null,
    });
    const ok = createMockRes();
    await updateUser(request({
      params: { id: 'user-1' },
      body: { name: ' Updated ', role: 'TECHNICIAN', isActive: false },
    }), ok);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { name: 'Updated', role: 'TECHNICIAN', isActive: false },
    }));
    expect(ok.body.data).toMatchObject({ companyName: 'Unknown', rankName: null });
  });

  it('maps update user failures', async () => {
    mocks.prisma.user.findUnique.mockRejectedValue(new Error('failed'));
    const res = createMockRes();
    await updateUser(request({ params: { id: 'user-1' } }), res);
    expect(res.statusCode).toBe(500);
  });

  it('handles missing/already-inactive/active user deactivation and failures', async () => {
    const user = {
      id: 'user-1',
      name: 'Crew',
      email: 'crew@example.test',
      isActive: true,
      companyId: 'company-1',
    };
    mocks.prisma.user.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...user, isActive: false })
      .mockResolvedValueOnce(user)
      .mockRejectedValueOnce(new Error('failed'));
    const updated = { ...user, isActive: false };
    mocks.prisma.user.update.mockReturnValue({ operation: 'update' });
    mocks.prisma.refreshToken.updateMany.mockReturnValue({ operation: 'revoke' });
    mocks.prisma.$transaction.mockResolvedValue([updated, { count: 2 }]);

    for (const status of [404, 200, 200, 500]) {
      const res = createMockRes();
      await deactivate(request({ params: { id: 'user-1' } }), res);
      expect(res.statusCode).toBe(status);
    }
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('lists activity logs with every filter and null-safe identity enrichment', async () => {
    mocks.prisma.activityLog.findMany.mockResolvedValue([
      {
        id: 'activity-1',
        action: 'UPDATE',
        entityType: 'Facility',
        entityId: 'facility-1',
        description: 'Updated',
        metadata: {},
        createdAt: new Date(),
        user: null,
        company: null,
      },
      {
        id: 'activity-2',
        action: 'CREATE',
        entityType: 'WorkOrder',
        entityId: 'wo-1',
        description: 'Created',
        metadata: {},
        createdAt: new Date(),
        user: { name: 'Crew', email: 'crew@example.test' },
        company: { id: 'company-1', name: 'Neryth' },
      },
    ]);
    mocks.prisma.activityLog.count.mockResolvedValue(2);
    const res = createMockRes();
    await activityLogs(request({
      query: {
        page: '-5',
        limit: '500',
        companyId: 'company-1',
        facilityId: 'facility-1',
        action: 'UPDATE',
        entityType: 'Facility',
        startDate: '2026-07-01',
        endDate: '2026-07-30',
      },
    }), res);
    expect(res.body.pagination).toEqual({ page: 1, limit: 100, total: 2, totalPages: 1 });
    expect(res.body.data[0]).toMatchObject({
      userName: 'System',
      userEmail: null,
      companyId: null,
      companyName: 'Unknown',
    });
    expect(res.body.data[1]).toMatchObject({
      userName: 'Crew',
      companyName: 'Neryth',
    });
  });

  it('uses activity log defaults and maps failures', async () => {
    mocks.prisma.activityLog.findMany
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('failed'));
    mocks.prisma.activityLog.count.mockResolvedValue(0);
    const ok = createMockRes();
    await activityLogs(request(), ok);
    expect(ok.body.pagination).toMatchObject({ page: 1, limit: 25 });
    const failed = createMockRes();
    await activityLogs(request(), failed);
    expect(failed.statusCode).toBe(500);
  });
});

function nowMinusDays(days: number): number {
  return new Date('2026-07-30T10:00:00.000Z').getTime() - days * 24 * 60 * 60 * 1000;
}
