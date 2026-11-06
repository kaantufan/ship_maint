import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';

const mocks = vi.hoisted(() => ({
  workOrderFindFirst: vi.fn(),
  facilityAssignmentFindFirst: vi.fn(),
  facilityAssignmentFindMany: vi.fn(),
  facilityFindFirst: vi.fn(),
  partFindFirst: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({
  getTenantPrisma: vi.fn(() => ({
    workOrder: { findFirst: mocks.workOrderFindFirst },
    facilityAssignment: { findFirst: mocks.facilityAssignmentFindFirst, findMany: mocks.facilityAssignmentFindMany },
    facility: { findFirst: mocks.facilityFindFirst },
    part: { findFirst: mocks.partFindFirst },
  })),
}));

import { assertFacilityAccess, assertFacilityReadAccess, assertWorkOrderAccess, getAccessiblePartFacilityId, getAssignedFacilityIds } from './facilityAccess';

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

describe('deleted or deactivated facilities revoke access', () => {
  const ACTIVE = { deletedAt: null, isActive: true };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.facilityAssignmentFindFirst.mockResolvedValue(null);
    mocks.facilityAssignmentFindMany.mockResolvedValue([{ facilityId: 'facility-a' }]);
    mocks.facilityFindFirst.mockResolvedValue({ id: 'facility-a' });
  });

  it('requires an active, non-deleted facility behind a non-admin assignment', async () => {
    const user = { id: 'tech-1', role: UserRole.TECHNICIAN, companyId: 'company-1' };

    expect(await assertFacilityAccess(user, 'facility-b')).toBe(false);
    expect(mocks.facilityAssignmentFindFirst).toHaveBeenCalledWith({
      where: { userId: 'tech-1', facilityId: 'facility-b', facility: ACTIVE },
      select: { id: true },
    });

    mocks.facilityAssignmentFindFirst.mockResolvedValue({ id: 'assignment-1' });
    expect(await assertFacilityAccess(user, 'facility-a')).toBe(true);
  });

  it('refuses an admin for an inactive facility lookup', async () => {
    const admin = { id: 'admin-1', role: UserRole.ADMIN, companyId: 'company-1' };
    mocks.facilityFindFirst.mockResolvedValue(null);

    expect(await assertFacilityAccess(admin, 'facility-b')).toBe(false);
    expect(mocks.facilityFindFirst).toHaveBeenCalledWith({
      where: { id: 'facility-b', isActive: true },
      select: { id: true },
    });
    expect(await assertFacilityAccess(admin, null)).toBe(true);
  });

  it('lets admins read an inactive facility but never a facility of another company, and keeps non-admins out', async () => {
    const admin = { id: 'admin-1', role: UserRole.SUPER_ADMIN, companyId: 'company-1' };
    expect(await assertFacilityReadAccess(admin, 'facility-inactive')).toBe(true);
    // No isActive filter: history of a deactivated facility stays readable (tenant client scopes the company).
    expect(mocks.facilityFindFirst).toHaveBeenCalledWith({ where: { id: 'facility-inactive' }, select: { id: true } });

    mocks.facilityFindFirst.mockResolvedValue(null);
    expect(await assertFacilityReadAccess(admin, 'facility-foreign')).toBe(false);

    const tech = { id: 'tech-1', role: UserRole.TECHNICIAN, companyId: 'company-1' };
    expect(await assertFacilityReadAccess(tech, 'facility-inactive')).toBe(false);
    expect(mocks.facilityAssignmentFindFirst).toHaveBeenCalledWith({
      where: { userId: 'tech-1', facilityId: 'facility-inactive', facility: ACTIVE },
      select: { id: true },
    });
  });

  it('lists only active, non-deleted assigned facilities', async () => {
    const ids = await getAssignedFacilityIds({ id: 'tech-1', role: UserRole.TECHNICIAN, companyId: 'company-1' });

    expect(ids).toEqual(['facility-a']);
    expect(mocks.facilityAssignmentFindMany).toHaveBeenCalledWith({
      where: { userId: 'tech-1', facility: ACTIVE },
      select: { facilityId: true },
    });
  });
});

describe('getAccessiblePartFacilityId input type', () => {
  it('refuses a non-string part id without querying', async () => {
    mocks.partFindFirst.mockClear().mockResolvedValue({ system: { facilityId: 'facility-a' } });
    const user = { id: 'tech-1', role: UserRole.TECHNICIAN, companyId: 'company-1' };

    for (const partId of [{ not: 'part-x' }, ['part-x'], undefined]) {
      expect(await getAccessiblePartFacilityId(user, partId as never)).toBeNull();
    }
    expect(mocks.partFindFirst).not.toHaveBeenCalled();
  });

  it('resolves the facility only for an accessible part', async () => {
    mocks.partFindFirst.mockResolvedValue({ system: { facilityId: 'facility-a' } });
    mocks.facilityAssignmentFindFirst.mockResolvedValue({ id: 'assignment-1' });
    const user = { id: 'tech-1', role: UserRole.TECHNICIAN, companyId: 'company-1' };

    expect(await getAccessiblePartFacilityId(user, 'part-a')).toBe('facility-a');

    mocks.facilityAssignmentFindFirst.mockResolvedValue(null);
    expect(await getAccessiblePartFacilityId(user, 'part-a')).toBeNull();
  });
});
