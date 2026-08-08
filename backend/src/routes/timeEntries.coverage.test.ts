import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

const { db, getTenantPrisma, logger } = vi.hoisted(() => ({
  db: {
    user: { findMany: vi.fn() },
  },
  getTenantPrisma: vi.fn(),
  logger: { error: vi.fn(), info: vi.fn() },
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma }));
vi.mock('../config/logger', () => ({ default: logger }));
vi.mock('../middleware', () => ({
  authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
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
import { FacilityScopeError } from '../services/facilityScopeService';

function handler(method: string, path: string) {
  const layer = (router as any).stack.find(
    (candidate: any) => candidate.route?.path === path && candidate.route.methods[method],
  );
  if (!layer) throw new Error(`Missing route ${method} ${path}`);
  return layer.route.stack.at(-1).handle;
}

function req(overrides: Record<string, unknown> = {}) {
  return createMockReq({
    user: createMockUser({ role: 'TECHNICIAN' as any }),
    params: {},
    query: {},
    body: {},
    ...overrides,
  } as any);
}

const start = handler('post', '/work-orders/:id/timer/start');
const stop = handler('post', '/work-orders/:id/timer/stop');
const list = handler('get', '/work-orders/:id/time-entries');
const active = handler('get', '/time-entries/active');
const update = handler('put', '/time-entries/:id');
const remove = handler('delete', '/time-entries/:id');
const costs = handler('get', '/work-orders/:id/time-entries/costs');
const stopById = handler('post', '/time-entries/:id/stop');
const summary = handler('get', '/time-entries/user/summary');

describe('time entry routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-30T10:00:00.000Z'));
    getTenantPrisma.mockReturnValue(db);
  });

  it('starts a timer with tenant/user ownership', async () => {
    vi.mocked(service.startTimer).mockResolvedValue({ id: 'entry-1' } as any);
    const request = req({
      params: { id: 'wo-1' },
      body: { hourlyRate: 100 },
    });
    const res = createMockRes();

    await start(request, res);
    expect(res.body).toMatchObject({
      success: true,
      data: { timeEntry: { id: 'entry-1' }, message: 'Timer started successfully' },
    });
    expect(service.startTimer).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ id: 'user-1', companyId: 'company-1' }),
      { workOrderId: 'wo-1', hourlyRate: 100 },
    );
  });

  it.each([
    [new FacilityScopeError(409, 'TIME_ENTRY_TRANSACTION_CONFLICT', 'retry'), 409, 'TIME_ENTRY_TRANSACTION_CONFLICT'],
    [new service.ActiveTimerExistsError('existing'), 409, 'CONFLICT'],
    [new Error('Work order not found'), 404, 'NOT_FOUND'],
    [new Error('Cannot start timer on completed or cancelled work order'), 400, 'BUSINESS_RULE'],
    [new Error('database unavailable'), 500, 'INTERNAL_ERROR'],
  ])('maps timer start failure %#', async (error, status, code) => {
    vi.mocked(service.startTimer).mockRejectedValue(error);
    const res = createMockRes();
    await start(req({ params: { id: 'wo-1' } }), res);
    expect(res.statusCode).toBe(status);
    expect(res.body.error.code).toBe(code);
  });

  it.each([null, { id: 'entry-1', workOrderId: 'wo-other' }])(
    'does not stop an absent/mismatched active timer',
    async (timer) => {
      vi.mocked(service.getActiveTimer).mockResolvedValue(timer as any);
      const res = createMockRes();
      await stop(req({ params: { id: 'wo-1' } }), res);
      expect(res.statusCode).toBe(404);
      expect(service.stopTimer).not.toHaveBeenCalled();
    },
  );

  it('stops the matching active timer', async () => {
    vi.mocked(service.getActiveTimer).mockResolvedValue({ id: 'entry-1', workOrderId: 'wo-1' } as any);
    vi.mocked(service.stopTimer).mockResolvedValue({ id: 'entry-1' } as any);
    const res = createMockRes();
    await stop(req({ params: { id: 'wo-1' } }), res);
    expect(res.body.data.timeEntry).toEqual({ id: 'entry-1' });
  });

  it.each([
    [new service.TimerNotFoundError(), 404],
    [new Error('database unavailable'), 500],
  ])('maps timer stop failure %#', async (error, status) => {
    vi.mocked(service.getActiveTimer).mockResolvedValue({ id: 'entry-1', workOrderId: 'wo-1' } as any);
    vi.mocked(service.stopTimer).mockRejectedValue(error);
    const res = createMockRes();
    await stop(req({ params: { id: 'wo-1' } }), res);
    expect(res.statusCode).toBe(status);
  });

  it('lists scoped entries and their summary', async () => {
    vi.mocked(service.getTimeEntriesByWorkOrder).mockResolvedValue([{ id: 'entry-1' }] as any);
    vi.mocked(service.calculateWorkOrderCosts).mockResolvedValue({ totalCost: 10 } as any);
    const res = createMockRes();
    await list(req({ params: { id: 'wo-1' } }), res);
    expect(res.body.data).toEqual({
      timeEntries: [{ id: 'entry-1' }],
      summary: { totalCost: 10 },
    });
  });

  it('returns internal error when entry listing fails', async () => {
    vi.mocked(service.getTimeEntriesByWorkOrder).mockRejectedValue(new Error('failed'));
    const res = createMockRes();
    await list(req({ params: { id: 'wo-1' } }), res);
    expect(res.statusCode).toBe(500);
  });

  it('reports no active timer', async () => {
    vi.mocked(service.getActiveTimer).mockResolvedValue(null);
    const res = createMockRes();
    await active(req(), res);
    expect(res.body.data).toEqual({ hasActiveTimer: false, timeEntry: null });
  });

  it('reports active timer elapsed duration', async () => {
    vi.mocked(service.getActiveTimer).mockResolvedValue({
      id: 'entry-1',
      startTime: new Date('2026-07-30T07:25:00.000Z'),
    } as any);
    const res = createMockRes();
    await active(req(), res);
    expect(res.body.data).toMatchObject({
      hasActiveTimer: true,
      elapsedMinutes: 155,
      elapsedFormatted: '2h 35m',
    });
  });

  it('maps active timer lookup failure', async () => {
    vi.mocked(service.getActiveTimer).mockRejectedValue(new Error('failed'));
    const res = createMockRes();
    await active(req(), res);
    expect(res.statusCode).toBe(500);
  });

  it('rejects missing and non-owned technician edits', async () => {
    vi.mocked(service.getTimeEntryById)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'entry-1', userId: 'other-user' } as any);

    const missingRes = createMockRes();
    await update(req({ params: { id: 'entry-1' } }), missingRes);
    expect(missingRes.statusCode).toBe(404);

    const forbiddenRes = createMockRes();
    await update(req({ params: { id: 'entry-1' } }), forbiddenRes);
    expect(forbiddenRes.statusCode).toBe(403);
  });

  it.each(['MANAGER', 'ADMIN', 'SUPER_ADMIN'])('allows %s to edit another user entry', async (role) => {
    vi.mocked(service.getTimeEntryById).mockResolvedValue({ id: 'entry-1', userId: 'other-user' } as any);
    vi.mocked(service.updateTimeEntry).mockResolvedValue({ id: 'entry-1', hourlyRate: 75 } as any);
    const res = createMockRes();
    await update(req({
      user: createMockUser({ role: role as any }),
      params: { id: 'entry-1' },
      body: {
        startTime: '2026-07-30T08:00:00.000Z',
        endTime: '2026-07-30T09:00:00.000Z',
        hourlyRate: 75,
      },
    }), res);
    expect(res.statusCode).toBe(200);
    expect(service.updateTimeEntry).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ role, companyId: 'company-1' }),
      'entry-1',
      {
        startTime: new Date('2026-07-30T08:00:00.000Z'),
        endTime: new Date('2026-07-30T09:00:00.000Z'),
        hourlyRate: 75,
      },
    );
  });

  it('allows owners to clear end time and omit other fields', async () => {
    vi.mocked(service.getTimeEntryById).mockResolvedValue({ id: 'entry-1', userId: 'user-1' } as any);
    vi.mocked(service.updateTimeEntry).mockResolvedValue({ id: 'entry-1' } as any);
    const res = createMockRes();
    await update(req({ params: { id: 'entry-1' }, body: { endTime: null } }), res);
    expect(service.updateTimeEntry).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ id: 'user-1', companyId: 'company-1' }),
      'entry-1',
      { endTime: null },
    );
  });

  it.each([
    [new service.OverlappingTimeEntryError('overlap'), 409],
    [new Error('Time entry not found'), 404],
    [new Error('database unavailable'), 500],
  ])('maps time entry update failure %#', async (error, status) => {
    vi.mocked(service.getTimeEntryById).mockResolvedValue({ id: 'entry-1', userId: 'user-1' } as any);
    vi.mocked(service.updateTimeEntry).mockRejectedValue(error);
    const res = createMockRes();
    await update(req({ params: { id: 'entry-1' } }), res);
    expect(res.statusCode).toBe(status);
  });

  it('rejects missing and non-owned technician deletes', async () => {
    vi.mocked(service.getTimeEntryById)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'entry-1', userId: 'other-user' } as any);
    const missingRes = createMockRes();
    await remove(req({ params: { id: 'entry-1' } }), missingRes);
    expect(missingRes.statusCode).toBe(404);
    const forbiddenRes = createMockRes();
    await remove(req({ params: { id: 'entry-1' } }), forbiddenRes);
    expect(forbiddenRes.statusCode).toBe(403);
  });

  it('allows manager deletion of another user entry', async () => {
    vi.mocked(service.getTimeEntryById).mockResolvedValue({ id: 'entry-1', userId: 'other-user' } as any);
    vi.mocked(service.deleteTimeEntry).mockResolvedValue();
    const res = createMockRes();
    await remove(req({
      user: createMockUser({ role: 'MANAGER' as any }),
      params: { id: 'entry-1' },
    }), res);
    expect(res.body.data.message).toContain('deleted');
  });

  it.each([
    [new Error('Cannot delete an active timer'), 400],
    [new Error('database unavailable'), 500],
  ])('maps time entry delete failure %#', async (error, status) => {
    vi.mocked(service.getTimeEntryById).mockResolvedValue({ id: 'entry-1', userId: 'user-1' } as any);
    vi.mocked(service.deleteTimeEntry).mockRejectedValue(error);
    const res = createMockRes();
    await remove(req({ params: { id: 'entry-1' } }), res);
    expect(res.statusCode).toBe(status);
  });

  it('builds a cost breakdown by known user and ignores deleted owners', async () => {
    vi.mocked(service.calculateWorkOrderCosts).mockResolvedValue({ totalCost: 35 } as any);
    vi.mocked(service.getTimeEntriesByWorkOrder).mockResolvedValue([
      { userId: 'user-1', totalCost: 25, duration: 30 },
      { userId: 'user-1', totalCost: null, duration: null },
      { userId: 'deleted-user', totalCost: 10, duration: 20 },
    ] as any);
    db.user.findMany.mockResolvedValue([{ id: 'user-1', name: 'Crew', email: 'crew@example.test' }]);
    const res = createMockRes();
    await costs(req({ params: { id: 'wo-1' }, query: { currency: 'TRY' } }), res);
    expect(res.body.data.costByUser).toEqual([{
      userId: 'user-1',
      name: 'Crew',
      totalCost: 25,
      totalMinutes: 30,
    }]);
  });

  it('uses USD by default and maps cost failures', async () => {
    vi.mocked(service.calculateWorkOrderCosts)
      .mockResolvedValueOnce({ totalCost: 0 } as any)
      .mockRejectedValueOnce(new Error('failed'));
    vi.mocked(service.getTimeEntriesByWorkOrder).mockResolvedValue([]);
    db.user.findMany.mockResolvedValue([]);
    const successRes = createMockRes();
    await costs(req({ params: { id: 'wo-1' } }), successRes);
    expect(service.calculateWorkOrderCosts).toHaveBeenNthCalledWith(
      1,
      db,
      expect.objectContaining({ id: 'user-1', companyId: 'company-1' }),
      'wo-1',
      'USD',
    );
    const errorRes = createMockRes();
    await costs(req({ params: { id: 'wo-1' } }), errorRes);
    expect(errorRes.statusCode).toBe(500);
  });

  it('stops a timer by ID and maps typed/generic errors', async () => {
    vi.mocked(service.stopTimer)
      .mockResolvedValueOnce({ id: 'entry-1' } as any)
      .mockRejectedValueOnce(new service.TimerNotFoundError())
      .mockRejectedValueOnce(new Error('failed'));
    for (const status of [200, 404, 500]) {
      const res = createMockRes();
      await stopById(req({ params: { id: 'entry-1' } }), res);
      expect(res.statusCode).toBe(status);
    }
  });

  it('summarizes explicit date range entries', async () => {
    vi.mocked(service.getTimeEntriesByDateRange).mockResolvedValue([
      { duration: 30, totalCost: 10.111, workOrderId: 'wo-1' },
      { duration: 0, totalCost: 0, workOrderId: 'wo-1' },
      { duration: 45, totalCost: 20.222, workOrderId: 'wo-2' },
    ] as any);
    const res = createMockRes();
    await summary(req({
      query: {
        startDate: '2026-07-01T00:00:00.000Z',
        endDate: '2026-07-30T00:00:00.000Z',
      },
    }), res);
    expect(res.body.data.summary).toEqual({
      totalMinutes: 75,
      totalHours: 1.25,
      totalCost: 30.33,
      entryCount: 3,
      workOrderCount: 2,
    });
  });

  it('uses default summary dates and maps failures', async () => {
    vi.mocked(service.getTimeEntriesByDateRange)
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('failed'));
    const ok = createMockRes();
    await summary(req(), ok);
    expect(ok.body.data.period).toEqual({
      startDate: '2026-06-30T10:00:00.000Z',
      endDate: '2026-07-30T10:00:00.000Z',
    });
    const failed = createMockRes();
    await summary(req(), failed);
    expect(failed.statusCode).toBe(500);
  });
});
