import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  partFindFirst: vi.fn(),
  workOrderFindMany: vi.fn(),
  executeRaw: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('bullmq', () => ({ Worker: vi.fn() }));
vi.mock('../queues', () => ({
  queueConnection: {},
  QUEUE_NAMES: { PREDICTION_CALCULATION: 'prediction-calculation' },
}));
vi.mock('../config/tenantPrisma', () => ({
  getTenantPrisma: vi.fn(() => ({
    part: { findFirst: mocks.partFindFirst },
    workOrder: { findMany: mocks.workOrderFindMany },
  })),
}));
vi.mock('../config/database', () => ({
  prisma: { $executeRaw: mocks.executeRaw },
}));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('./workerConfig', () => ({ getWorkerConcurrency: vi.fn(() => 2) }));

import { processPredictionJob } from './predictionWorker';

describe('prediction worker result persistence contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.executeRaw.mockRejectedValue(new Error('obsolete table must never be used'));
    mocks.partFindFirst.mockResolvedValue({ id: 'part-a', name: 'Pump', systemId: 'system-a' });
    mocks.workOrderFindMany
      .mockResolvedValueOnce([
        { completedDate: new Date('2026-01-01T00:00:00Z'), totalCost: 100 },
        { completedDate: new Date('2026-02-01T00:00:00Z'), totalCost: 120 },
      ])
      .mockResolvedValueOnce([]);
  });

  it('returns the BullMQ result without writing to the nonexistent prediction_results table', async () => {
    const job = {
      id: 'job-a',
      data: {
        partId: 'part-a',
        companyId: 'company-a',
        facilityId: 'facility-a',
        algorithm: 'mtbf',
        triggeredBy: 'user-a',
      },
      updateProgress: vi.fn().mockResolvedValue(undefined),
    } as any;

    const result = await processPredictionJob(job);

    expect(result.success).toBe(true);
    expect(result.predictions).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'MTBF' }),
      expect.objectContaining({ type: 'DATA_POINTS' }),
    ]));
    expect(mocks.executeRaw).not.toHaveBeenCalled();
    expect(job.updateProgress).toHaveBeenLastCalledWith(100);
    expect(mocks.partFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'part-a', system: { facilityId: 'facility-a' } },
      })
    );
    for (const call of mocks.workOrderFindMany.mock.calls) {
      expect(call[0].where).toMatchObject({
        companyId: 'company-a',
        facilityId: 'facility-a',
        partId: 'part-a',
      });
    }
  });
});
