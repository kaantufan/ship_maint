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

import { assertFacilityAccess, assertWorkOrderAccess } from './facilityAccess';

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

describe('assertFacilityAccess input type', () => {
  it.each([UserRole.TECHNICIAN, UserRole.ADMIN])('refuses an object facility filter for %s without querying', async (role) => {
    mocks.facilityAssignmentFindFirst.mockClear().mockResolvedValue({ id: 'assignment-1' });
    const user = { id: 'user-1', role, companyId: 'company-1' };
    for (const operator of [{ not: 'facility-x' }, { in: ['facility-x'] }, ['facility-x'], 5]) {
      expect(await assertFacilityAccess(user, operator as never)).toBe(false);
    }
    expect(mocks.facilityAssignmentFindFirst).not.toHaveBeenCalled();
  });
});
