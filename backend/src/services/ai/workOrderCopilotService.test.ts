import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockGetTenantPrisma,
  mockFindFirst,
  mockAssertFacilityAccess,
} = vi.hoisted(() => ({
  mockGetTenantPrisma: vi.fn(),
  mockFindFirst: vi.fn(),
  mockAssertFacilityAccess: vi.fn(),
}));

vi.mock('../../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
vi.mock('../../middleware/facilityAccess', () => ({ assertFacilityAccess: mockAssertFacilityAccess }));

import {
  WorkOrderCopilotError,
  resolveWorkOrderCopilotFacility,
} from './workOrderCopilotService';

const user = {
  id: 'user-1',
  companyId: 'company-1',
  role: UserRole.VIEWER,
};

describe('resolveWorkOrderCopilotFacility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetTenantPrisma.mockReturnValue({
      workOrder: { findFirst: mockFindFirst },
    });
    mockFindFirst.mockResolvedValue({ id: 'work-order-1', facilityId: 'facility-1' });
    mockAssertFacilityAccess.mockResolvedValue(true);
  });

  it('resolves only a non-deleted work order through the tenant client and verifies its facility', async () => {
    await expect(resolveWorkOrderCopilotFacility(user, 'work-order-1')).resolves.toBe('facility-1');

    expect(mockGetTenantPrisma).toHaveBeenCalledWith('company-1');
    expect(mockFindFirst).toHaveBeenCalledWith({
      where: { id: 'work-order-1', deletedAt: null },
      select: { id: true, facilityId: true },
    });
    expect(mockAssertFacilityAccess).toHaveBeenCalledWith(user, 'facility-1');
  });

  it.each(['', '  ', 'work order', '../work-order-1', 'x'.repeat(129)])(
    'rejects malformed work-order IDs before any database access: %j',
    async (workOrderId) => {
      await expect(resolveWorkOrderCopilotFacility(user, workOrderId)).rejects.toMatchObject({
        statusCode: 400,
        code: 'INVALID_WORK_ORDER_ID',
      } satisfies Partial<WorkOrderCopilotError>);

      expect(mockGetTenantPrisma).not.toHaveBeenCalled();
      expect(mockFindFirst).not.toHaveBeenCalled();
      expect(mockAssertFacilityAccess).not.toHaveBeenCalled();
    },
  );

  it('does not disclose the facility of a missing, facility-less, or inaccessible work order', async () => {
    mockFindFirst.mockResolvedValueOnce(null);
    await expect(resolveWorkOrderCopilotFacility(user, 'missing')).rejects.toMatchObject({
      statusCode: 404,
      code: 'WORK_ORDER_NOT_FOUND',
    } satisfies Partial<WorkOrderCopilotError>);

    mockFindFirst.mockResolvedValueOnce({ id: 'facility-less', facilityId: null });
    await expect(resolveWorkOrderCopilotFacility(user, 'facility-less')).rejects.toMatchObject({
      statusCode: 409,
      code: 'WORK_ORDER_FACILITY_REQUIRED',
    } satisfies Partial<WorkOrderCopilotError>);

    mockAssertFacilityAccess.mockResolvedValueOnce(false);
    await expect(resolveWorkOrderCopilotFacility(user, 'work-order-1')).rejects.toMatchObject({
      statusCode: 403,
      code: 'FACILITY_FORBIDDEN',
    } satisfies Partial<WorkOrderCopilotError>);
  });
});
