import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

const database = {
  user: { findMany: vi.fn() },
};

vi.mock('../middleware', () => ({
  authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: vi.fn(() => database) }));
vi.mock('../config/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock('../services/timeEntryService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/timeEntryService')>();
  return {
    ...actual,
    startTimer: vi.fn(),
    stopTimer: vi.fn(),
    getActiveTimer: vi.fn(),
    getTimeEntriesByWorkOrder: vi.fn(),
    calculateWorkOrderCosts: vi.fn(),
    getTimeEntryById: vi.fn(),
    updateTimeEntry: vi.fn(),
    deleteTimeEntry: vi.fn(),
    getTimeEntriesByDateRange: vi.fn(),
  };
});

import router from './timeEntries';
import * as service from '../services/timeEntryService';

type RouteLayer = {
  route?: {
    path: string;
    methods: Record<string, boolean>;
    stack: Array<{ handle: (...args: unknown[]) => unknown }>;
  };
};

function handler(method: string, path: string) {
  const layer = (router as unknown as { stack: RouteLayer[] }).stack.find((entry) =>
    entry.route?.path === path && entry.route.methods[method]
  );
  if (!layer) throw new Error(`Missing route ${method} ${path}`);
  return layer.route!.stack.at(-1)!.handle;
}

function request(overrides: Record<string, unknown> = {}) {
  return createMockReq({
    user: createMockUser({ role: UserRole.MANAGER }),
    ...overrides,
  });
}

describe('time-entry route scope propagation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(service.startTimer).mockResolvedValue({ id: 'entry-1', workOrderId: 'wo-1' } as never);
    vi.mocked(service.getActiveTimer).mockResolvedValue({ id: 'entry-1', workOrderId: 'wo-1', startTime: new Date() } as never);
    vi.mocked(service.stopTimer).mockResolvedValue({ id: 'entry-1', endTime: new Date() } as never);
    vi.mocked(service.getTimeEntriesByWorkOrder).mockResolvedValue([]);
    vi.mocked(service.calculateWorkOrderCosts).mockResolvedValue({ totalCost: 0 } as never);
    vi.mocked(service.getTimeEntryById).mockResolvedValue({ id: 'entry-1', userId: 'user-1', workOrderId: 'wo-1' } as never);
    vi.mocked(service.updateTimeEntry).mockResolvedValue({ id: 'entry-1' } as never);
    vi.mocked(service.deleteTimeEntry).mockResolvedValue({ id: 'entry-1' } as never);
    vi.mocked(service.getTimeEntriesByDateRange).mockResolvedValue([]);
    database.user.findMany.mockResolvedValue([]);
  });

  it('passes the authenticated actor and tenant scope through timer start and stop', async () => {
    const startReq = request({ params: { id: 'wo-1' }, body: { hourlyRate: 35 } });
    const startRes = createMockRes();
    await handler('post', '/work-orders/:id/timer/start')(startReq, startRes);
    expect(startRes.body.success).toBe(true);
    expect(service.startTimer).toHaveBeenCalledWith(database, {
      workOrderId: 'wo-1', userId: 'user-1', hourlyRate: 35, companyId: 'company-1',
    });

    const stopReq = request({ params: { id: 'wo-1' } });
    const stopRes = createMockRes();
    await handler('post', '/work-orders/:id/timer/stop')(stopReq, stopRes);
    expect(stopRes.body.success).toBe(true);
    expect(service.getActiveTimer).toHaveBeenCalledWith(database, 'user-1', 'company-1', stopReq.user);
    expect(service.stopTimer).toHaveBeenCalledWith(database, {
      timeEntryId: 'entry-1', companyId: 'company-1',
    }, stopReq.user);
  });

  it('passes actor scope through work-order entry and active-timer reads', async () => {
    const workReq = request({ params: { id: 'wo-1' } });
    const workRes = createMockRes();
    await handler('get', '/work-orders/:id/time-entries')(workReq, workRes);
    expect(workRes.body.success).toBe(true);
    expect(service.getTimeEntriesByWorkOrder).toHaveBeenCalledWith(database, 'wo-1', 'company-1', workReq.user);
    expect(service.calculateWorkOrderCosts).toHaveBeenCalledWith(database, 'wo-1', 'company-1', undefined, workReq.user);

    const activeReq = request();
    const activeRes = createMockRes();
    await handler('get', '/time-entries/active')(activeReq, activeRes);
    expect(activeRes.body.data.hasActiveTimer).toBe(true);
    expect(service.getActiveTimer).toHaveBeenCalledWith(database, 'user-1', 'company-1', activeReq.user);
  });

  it('passes actor scope through entry update and deletion', async () => {
    const updateReq = request({
      params: { id: 'entry-1' },
      body: { startTime: '2026-08-01T08:00:00.000Z', endTime: '2026-08-01T09:00:00.000Z', hourlyRate: 25 },
    });
    const updateRes = createMockRes();
    await handler('put', '/time-entries/:id')(updateReq, updateRes);
    expect(updateRes.body.success).toBe(true);
    expect(service.getTimeEntryById).toHaveBeenCalledWith(database, 'entry-1', 'company-1', updateReq.user);
    expect(service.updateTimeEntry).toHaveBeenCalledWith(database, 'entry-1', 'company-1', expect.objectContaining({ hourlyRate: 25 }), updateReq.user);

    const deleteReq = request({ params: { id: 'entry-1' } });
    const deleteRes = createMockRes();
    await handler('delete', '/time-entries/:id')(deleteReq, deleteRes);
    expect(deleteRes.body.success).toBe(true);
    expect(service.deleteTimeEntry).toHaveBeenCalledWith(database, 'entry-1', 'company-1', deleteReq.user);
  });

  it('keeps cost, stop-by-id, and summary queries inside actor scope', async () => {
    const costsReq = request({ params: { id: 'wo-1' }, query: { currency: 'EUR' } });
    const costsRes = createMockRes();
    await handler('get', '/work-orders/:id/time-entries/costs')(costsReq, costsRes);
    expect(costsRes.body.success).toBe(true);
    expect(service.calculateWorkOrderCosts).toHaveBeenCalledWith(database, 'wo-1', 'company-1', 'EUR', costsReq.user);
    expect(service.getTimeEntriesByWorkOrder).toHaveBeenCalledWith(database, 'wo-1', 'company-1', costsReq.user);

    const stopReq = request({ params: { id: 'entry-1' } });
    const stopRes = createMockRes();
    await handler('post', '/time-entries/:id/stop')(stopReq, stopRes);
    expect(stopRes.body.success).toBe(true);
    expect(service.stopTimer).toHaveBeenCalledWith(database, { timeEntryId: 'entry-1', companyId: 'company-1' }, stopReq.user);

    const summaryReq = request({ query: { startDate: '2026-08-01', endDate: '2026-08-02' } });
    const summaryRes = createMockRes();
    await handler('get', '/time-entries/user/summary')(summaryReq, summaryRes);
    expect(summaryRes.body.success).toBe(true);
    expect(service.getTimeEntriesByDateRange).toHaveBeenCalledWith(
      database, 'user-1', 'company-1', new Date('2026-08-01'), new Date('2026-08-02'), summaryReq.user,
    );
  });

  it('maps facility scope failures to the canonical forbidden response', async () => {
    vi.mocked(service.startTimer).mockRejectedValue(new service.TimeEntryAccessError());
    const req = request({ params: { id: 'wo-1' } });
    const res = createMockRes();

    await handler('post', '/work-orders/:id/timer/start')(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it.each([
    ['get', '/work-orders/:id/time-entries', 'getTimeEntriesByWorkOrder'],
    ['get', '/time-entries/active', 'getActiveTimer'],
    ['put', '/time-entries/:id', 'getTimeEntryById'],
    ['delete', '/time-entries/:id', 'deleteTimeEntry'],
    ['get', '/work-orders/:id/time-entries/costs', 'calculateWorkOrderCosts'],
    ['post', '/time-entries/:id/stop', 'stopTimer'],
  ])('maps %s %s live access revocation to forbidden', async (method, path, operation) => {
    vi.mocked(service[operation as keyof typeof service]).mockRejectedValue(new service.TimeEntryAccessError() as never);
    const req = request({ params: { id: path.includes('work-orders') ? 'wo-1' : 'entry-1' }, query: {} });
    const res = createMockRes();

    await handler(method, path)(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it.each([UserRole.TECHNICIAN, UserRole.VIEWER])('hides hourlyRate and totalCost from %s in every time-entry response', async (role) => {
    const entry = { id: 'entry-1', userId: 'user-1', workOrderId: 'wo-1', duration: 60, hourlyRate: 35, totalCost: 35, startTime: new Date() };
    vi.mocked(service.startTimer).mockResolvedValue(entry as never);
    vi.mocked(service.stopTimer).mockResolvedValue(entry as never);
    vi.mocked(service.getActiveTimer).mockResolvedValue(entry as never);
    vi.mocked(service.getTimeEntriesByWorkOrder).mockResolvedValue([entry] as never);
    vi.mocked(service.getTimeEntryById).mockResolvedValue(entry as never);
    vi.mocked(service.updateTimeEntry).mockResolvedValue(entry as never);
    vi.mocked(service.getTimeEntriesByDateRange).mockResolvedValue([entry] as never);
    vi.mocked(service.calculateWorkOrderCosts).mockResolvedValue({ totalCost: 35, entryCount: 1 } as never);
    const user = createMockUser({ role });
    const calls: Array<[string, string, Record<string, unknown>]> = [
      ['post', '/work-orders/:id/timer/start', { params: { id: 'wo-1' } }],
      ['post', '/work-orders/:id/timer/stop', { params: { id: 'wo-1' } }],
      ['get', '/work-orders/:id/time-entries', { params: { id: 'wo-1' } }],
      ['get', '/time-entries/active', {}],
      ['put', '/time-entries/:id', { params: { id: 'entry-1' }, body: { hourlyRate: 20 } }],
      ['get', '/time-entries/user/summary', {}],
    ];
    for (const [method, path, extra] of calls) {
      const res = createMockRes();
      await handler(method, path)(createMockReq({ user, ...extra }), res);
      expect(res.body.success, path).toBe(true);
      expect(JSON.stringify(res.body), path).not.toMatch(/hourlyRate|totalCost/);
    }
  });

  it('keeps hourlyRate and totalCost for MANAGER', async () => {
    vi.mocked(service.getTimeEntriesByWorkOrder).mockResolvedValue([{ id: 'entry-1', hourlyRate: 35, totalCost: 35 }] as never);
    const res = createMockRes();
    await handler('get', '/work-orders/:id/time-entries')(request({ params: { id: 'wo-1' } }), res);
    expect(res.body.data.timeEntries[0]).toMatchObject({ hourlyRate: 35, totalCost: 35 });
  });
});
