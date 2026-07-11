import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  workOrderFindFirst: vi.fn(),
  workOrderFindMany: vi.fn(),
  partFindFirst: vi.fn(),
  userFindMany: vi.fn(),
  logger: { error: vi.fn() },
}));

vi.mock('../../config/tenantPrisma', () => ({
  getTenantPrisma: vi.fn(() => ({
    workOrder: {
      findFirst: mocks.workOrderFindFirst,
      findMany: mocks.workOrderFindMany,
    },
    part: { findFirst: mocks.partFindFirst },
    user: { findMany: mocks.userFindMany },
  })),
}));
vi.mock('../../config/logger', () => ({ default: mocks.logger }));

import { predictFailure } from './failurePrediction';
import { optimizePMInterval } from './optimalPM';
import { matchTechnicians } from './technicianMatching';

describe('prediction service facility predicates', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.workOrderFindMany.mockResolvedValue([]);
    mocks.workOrderFindFirst.mockResolvedValue(null);
    mocks.partFindFirst.mockResolvedValue(null);
    mocks.userFindMany.mockResolvedValue([]);
  });

  it('scopes failure history by company, facility, and part', async () => {
    await predictFailure('company-a', 'facility-a', 'part-a');

    expect(mocks.workOrderFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          companyId: 'company-a',
          facilityId: 'facility-a',
          partId: 'part-a',
        }),
      })
    );
  });

  it('scopes PM optimization history by company, facility, and part', async () => {
    await optimizePMInterval('company-a', 'facility-a', 'part-a');

    expect(mocks.workOrderFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          companyId: 'company-a',
          facilityId: 'facility-a',
          partId: 'part-a',
        }),
      })
    );
  });

  it('scopes the target work order, technician eligibility, and technician history to one facility', async () => {
    mocks.workOrderFindFirst.mockResolvedValue({
      id: 'wo-a',
      type: 'PLANNED',
      facilityId: 'facility-a',
      part: { id: 'part-a', system: { name: 'Pump' } },
    });
    mocks.userFindMany.mockResolvedValue([
      { id: 'tech-a', name: 'Tech A', role: 'TECHNICIAN' },
    ]);
    mocks.workOrderFindMany.mockResolvedValue([]);

    await matchTechnicians('company-a', 'facility-a', 'wo-a');

    expect(mocks.workOrderFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'wo-a', companyId: 'company-a', facilityId: 'facility-a' },
      })
    );
    expect(mocks.userFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          companyId: 'company-a',
          facilityAssignments: { some: { facilityId: 'facility-a' } },
        }),
      })
    );
    expect(mocks.workOrderFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          companyId: 'company-a',
          facilityId: 'facility-a',
          assignedToId: 'tech-a',
        }),
      })
    );
  });

  it('propagates unexpected failure-prediction database errors', async () => {
    const databaseError = new Error('failure history query failed');
    mocks.workOrderFindMany.mockRejectedValue(databaseError);

    await expect(predictFailure('company-a', 'facility-a', 'part-a')).rejects.toBe(databaseError);
  });

  it('propagates unexpected PM-optimization database errors', async () => {
    const databaseError = new Error('PM history query failed');
    mocks.workOrderFindMany.mockRejectedValue(databaseError);

    await expect(optimizePMInterval('company-a', 'facility-a', 'part-a')).rejects.toBe(databaseError);
  });

  it('propagates unexpected technician-matching database errors', async () => {
    const databaseError = new Error('work-order lookup failed');
    mocks.workOrderFindFirst.mockRejectedValue(databaseError);

    await expect(matchTechnicians('company-a', 'facility-a', 'wo-a')).rejects.toBe(databaseError);
  });
});
