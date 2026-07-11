import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';

const mocks = vi.hoisted(() => ({
  workOrderFindFirst: vi.fn(),
  facilityAssignmentFindFirst: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({
  getTenantPrisma: vi.fn(() => ({
    workOrder: { findFirst: mocks.workOrderFindFirst },
    facilityAssignment: { findFirst: mocks.facilityAssignmentFindFirst },
  })),
}));

import { assertWorkOrderAccess } from './facilityAccess';

describe('assertWorkOrderAccess selected-facility contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.workOrderFindFirst.mockResolvedValue(null);
    mocks.facilityAssignmentFindFirst.mockResolvedValue(null);
  });

  it('includes the selected facility in the ownership lookup', async () => {
    const allowed = await assertWorkOrderAccess(
      { id: 'user-a', companyId: 'company-a', role: UserRole.MANAGER },
      'work-order-a',
      'facility-b'
    );

    expect(allowed).toBe(false);
    expect(mocks.workOrderFindFirst).toHaveBeenCalledWith({
      where: { id: 'work-order-a', facilityId: 'facility-b' },
      select: { facilityId: true },
    });
    expect(mocks.facilityAssignmentFindFirst).not.toHaveBeenCalled();
  });
});
