import { beforeEach, describe, expect, it, vi } from 'vitest';

const { logger } = vi.hoisted(() => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('../config/logger', () => ({ default: logger }));

import {
  ActiveTimerExistsError,
  OverlappingTimeEntryError,
  TimerNotFoundError,
  calculateBatchCosts,
  calculateWorkOrderCosts,
  deleteTimeEntry,
  getActiveTimer,
  getDailyTimeSummary,
  getTimeEntriesByDateRange,
  getTimeEntriesByWorkOrder,
  getTimeEntryById,
  startTimer,
  stopTimer,
  updateTimeEntry,
} from './timeEntryService';

function createDb() {
  return {
    timeEntry: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    workOrder: {
      findFirst: vi.fn(),
    },
  } as any;
}

const companyId = 'company-1';
const baseEntry = {
  id: 'entry-1',
  companyId,
  workOrderId: 'wo-1',
  userId: 'user-1',
  startTime: new Date('2026-07-30T08:00:00.000Z'),
  endTime: new Date('2026-07-30T09:00:00.000Z'),
  duration: 60,
  hourlyRate: 120,
  totalCost: 120,
};

describe('timeEntryService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-30T10:00:00.000Z'));
  });

  it('exposes typed timer errors with safe identifiers', () => {
    const active = new ActiveTimerExistsError('entry-2');
    const missing = new TimerNotFoundError();
    const overlap = new OverlappingTimeEntryError('entry-3');

    expect(active).toMatchObject({ name: 'ActiveTimerExistsError', existingEntryId: 'entry-2' });
    expect(missing.name).toBe('TimerNotFoundError');
    expect(overlap).toMatchObject({ name: 'OverlappingTimeEntryError', overlappingEntryId: 'entry-3' });
  });

  it('rejects starting a second active timer before reading a work order', async () => {
    const db = createDb();
    db.timeEntry.findFirst.mockResolvedValue({ id: 'active-1' });

    await expect(startTimer(db, {
      workOrderId: 'wo-1',
      userId: 'user-1',
      companyId,
    })).rejects.toMatchObject({ existingEntryId: 'active-1' });
    expect(db.workOrder.findFirst).not.toHaveBeenCalled();
  });

  it('rejects missing, completed, and cancelled work orders in tenant scope', async () => {
    for (const [workOrder, message] of [
      [null, 'Work order not found'],
      [{ status: 'COMPLETED' }, 'Cannot start timer'],
      [{ status: 'CANCELLED' }, 'Cannot start timer'],
    ] as const) {
      const db = createDb();
      db.timeEntry.findFirst.mockResolvedValue(null);
      db.workOrder.findFirst.mockResolvedValue(workOrder);

      await expect(startTimer(db, {
        workOrderId: 'wo-1',
        userId: 'user-1',
        companyId,
      })).rejects.toThrow(message);
      expect(db.workOrder.findFirst).toHaveBeenCalledWith({
        where: { id: 'wo-1', companyId, deletedAt: null },
      });
    }
  });

  it.each([
    [undefined, null],
    [0, 0],
    [125, 125],
  ])('starts a scoped timer with hourly rate %s', async (hourlyRate, storedRate) => {
    const db = createDb();
    db.timeEntry.findFirst.mockResolvedValue(null);
    db.workOrder.findFirst.mockResolvedValue({ status: 'IN_PROGRESS' });
    db.timeEntry.create.mockImplementation(async ({ data }: any) => ({ id: 'created-1', ...data }));

    const created = await startTimer(db, {
      workOrderId: 'wo-1',
      userId: 'user-1',
      companyId,
      hourlyRate,
    });

    expect(created.id).toBe('created-1');
    expect(db.timeEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        companyId,
        hourlyRate: storedRate,
        startTime: new Date('2026-07-30T10:00:00.000Z'),
      }),
    });
  });

  it.each([null, { ...baseEntry, endTime: new Date() }])(
    'rejects stopping a missing or ended timer',
    async (entry) => {
      const db = createDb();
      db.timeEntry.findFirst.mockResolvedValue(entry);
      await expect(stopTimer(db, { timeEntryId: 'entry-1', companyId }))
        .rejects.toBeInstanceOf(TimerNotFoundError);
    },
  );

  it('stops a timer and calculates rounded cost', async () => {
    const db = createDb();
    db.timeEntry.findFirst.mockResolvedValue({
      ...baseEntry,
      startTime: new Date('2026-07-30T08:30:00.000Z'),
      endTime: null,
      hourlyRate: 101,
    });
    db.timeEntry.update.mockImplementation(async ({ data }: any) => ({ ...baseEntry, ...data }));

    const stopped = await stopTimer(db, { timeEntryId: 'entry-1', companyId });

    expect(stopped).toMatchObject({ duration: 90, totalCost: 151.5 });
    expect(db.timeEntry.findFirst).toHaveBeenCalledWith({
      where: { id: 'entry-1', companyId },
    });
  });

  it.each([
    [0, '2026-07-30T09:00:00.000Z'],
    [100, '2026-07-30T10:00:00.000Z'],
  ])('stops without cost for rate/start combination %#', async (hourlyRate, startTime) => {
    const db = createDb();
    db.timeEntry.findFirst.mockResolvedValue({
      ...baseEntry,
      startTime: new Date(startTime),
      endTime: null,
      hourlyRate,
    });
    db.timeEntry.update.mockImplementation(async ({ data }: any) => ({ ...baseEntry, ...data }));

    await expect(stopTimer(db, { timeEntryId: 'entry-1', companyId }))
      .resolves.toMatchObject({ totalCost: null });
  });

  it('returns scoped active/list/single/date-range reads and preserves ordering', async () => {
    const db = createDb();
    db.timeEntry.findFirst.mockResolvedValueOnce(baseEntry).mockResolvedValueOnce(baseEntry);
    db.timeEntry.findMany.mockResolvedValue([baseEntry]);

    await expect(getActiveTimer(db, 'user-1', companyId)).resolves.toEqual(baseEntry);
    await expect(getTimeEntryById(db, 'entry-1', companyId)).resolves.toEqual(baseEntry);
    await expect(getTimeEntriesByWorkOrder(db, 'wo-1', companyId)).resolves.toEqual([baseEntry]);
    const startDate = new Date('2026-07-01');
    const endDate = new Date('2026-07-31');
    await getTimeEntriesByDateRange(db, 'user-1', companyId, startDate, endDate);

    expect(db.timeEntry.findMany).toHaveBeenLastCalledWith({
      where: {
        userId: 'user-1',
        companyId,
        startTime: { gte: startDate, lte: endDate },
      },
      orderBy: { startTime: 'desc' },
    });
  });

  it('rejects updates outside tenant scope', async () => {
    const db = createDb();
    db.timeEntry.findFirst.mockResolvedValue(null);
    await expect(updateTimeEntry(db, 'entry-1', companyId, { hourlyRate: 10 }))
      .rejects.toThrow('Time entry not found');
  });

  it('rejects overlapping edits for the original owner', async () => {
    const db = createDb();
    db.timeEntry.findFirst
      .mockResolvedValueOnce(baseEntry)
      .mockResolvedValueOnce({ id: 'overlap-1' });

    await expect(updateTimeEntry(db, 'entry-1', companyId, {
      startTime: new Date('2026-07-30T08:15:00.000Z'),
      endTime: new Date('2026-07-30T09:15:00.000Z'),
    })).rejects.toMatchObject({ overlappingEntryId: 'overlap-1' });
    expect(db.timeEntry.findFirst).toHaveBeenLastCalledWith({
      where: expect.objectContaining({
        userId: 'user-1',
        companyId,
        id: { not: 'entry-1' },
      }),
      select: { id: true },
    });
  });

  it('recalculates duration and cost when edited times change', async () => {
    const db = createDb();
    db.timeEntry.findFirst.mockResolvedValueOnce(baseEntry).mockResolvedValueOnce(null);
    db.timeEntry.update.mockImplementation(async ({ data }: any) => ({ ...baseEntry, ...data }));

    const result = await updateTimeEntry(db, 'entry-1', companyId, {
      startTime: new Date('2026-07-30T08:00:00.000Z'),
      endTime: new Date('2026-07-30T10:00:00.000Z'),
      hourlyRate: 90,
    });

    expect(result).toMatchObject({ duration: 120, totalCost: 180, hourlyRate: 90 });
  });

  it.each([
    [{ ...baseEntry, userId: null }, { startTime: new Date('2026-07-30T08:30:00.000Z') }, 30, 60],
    [baseEntry, { endTime: undefined }, 60, 120],
    [baseEntry, { hourlyRate: 60 }, 60, 60],
    [baseEntry, { hourlyRate: 0 }, 60, null],
    [{ ...baseEntry, duration: 0 }, { hourlyRate: 60 }, 0, 120],
    [baseEntry, {}, 60, 120],
  ])('handles sparse update path %#', async (existing, input, duration, totalCost) => {
    const db = createDb();
    db.timeEntry.findFirst.mockResolvedValue(existing);
    db.timeEntry.update.mockImplementation(async ({ data }: any) => ({ ...existing, ...data }));

    const result = await updateTimeEntry(db, 'entry-1', companyId, input as any);
    expect(result).toMatchObject({ duration, totalCost });
  });

  it.each([
    [null, 'Time entry not found'],
    [{ ...baseEntry, endTime: null }, 'Cannot delete an active timer'],
  ])('rejects unsafe delete %#', async (entry, message) => {
    const db = createDb();
    db.timeEntry.findFirst.mockResolvedValue(entry);
    await expect(deleteTimeEntry(db, 'entry-1', companyId)).rejects.toThrow(message);
  });

  it('deletes only an ended tenant-scoped entry', async () => {
    const db = createDb();
    db.timeEntry.findFirst.mockResolvedValue(baseEntry);
    await deleteTimeEntry(db, 'entry-1', companyId);
    expect(db.timeEntry.delete).toHaveBeenCalledWith({ where: { id: 'entry-1' } });
  });

  it('calculates rounded work-order totals while ignoring null/zero values', async () => {
    const db = createDb();
    db.timeEntry.findMany.mockResolvedValue([
      { duration: 60, totalCost: 100.111 },
      { duration: 30, totalCost: 20.222 },
      { duration: 0, totalCost: null },
    ]);

    await expect(calculateWorkOrderCosts(db, 'wo-1', companyId, 'TRY')).resolves.toEqual({
      totalDurationMinutes: 90,
      totalDurationHours: 1.5,
      totalCost: 120.33,
      entryCount: 3,
      currency: 'TRY',
    });
    expect(db.timeEntry.findMany).toHaveBeenCalledWith({
      where: { workOrderId: 'wo-1', companyId, endTime: { not: null } },
    });
  });

  it('isolates batch cost failures to the affected work order', async () => {
    const db = createDb();
    db.timeEntry.findMany
      .mockResolvedValueOnce([{ duration: 30, totalCost: 15 }])
      .mockRejectedValueOnce(new Error('database unavailable'));

    const result = await calculateBatchCosts(db, ['wo-ok', 'wo-fail'], companyId);
    expect(result.get('wo-ok')).toMatchObject({ totalDurationMinutes: 30, totalCost: 15 });
    expect(result.get('wo-fail')).toEqual({
      totalDurationMinutes: 0,
      totalDurationHours: 0,
      totalCost: 0,
      entryCount: 0,
      currency: 'USD',
    });
    expect(logger.error).toHaveBeenCalled();
  });

  it('builds a de-duplicated daily summary in tenant scope', async () => {
    const db = createDb();
    db.timeEntry.findMany.mockResolvedValue([
      { duration: 30, workOrderId: 'wo-1' },
      { duration: 0, workOrderId: 'wo-1' },
      { duration: 45, workOrderId: 'wo-2' },
    ]);

    await expect(getDailyTimeSummary(
      db,
      'user-1',
      companyId,
      new Date('2026-07-30T12:00:00.000Z'),
    )).resolves.toEqual({
      date: '2026-07-29',
      totalMinutes: 75,
      totalHours: 1.25,
      entryCount: 3,
      workOrders: ['wo-1', 'wo-2'],
    });
  });
});
