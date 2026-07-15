import { describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import { resolveMaterialRequestApprovers, resolvePurchaseOrderApprovers, assertCanApproveMaterialRequest } from './procurementAuthorizationService';

const COMPANY_ID = 'company-1';
const FACILITY_ID = 'facility-1';
const REQUESTER_ID = 'requester';

function dbWith(rows: any[], actor?: any) {
  return {
    user: {
      findMany: vi.fn().mockResolvedValue(rows),
      findFirst: vi.fn().mockResolvedValue(actor ?? { id: 'manager' }),
    },
  } as any;
}

describe('procurement approver resolver', () => {
  it('prefers assigned active managers and excludes requester', async () => {
    const db = dbWith([
      { id: REQUESTER_ID, role: UserRole.MANAGER, facilityAssignments: [{ id: 'assignment-requester' }] },
      { id: 'manager-b', role: UserRole.MANAGER, facilityAssignments: [{ id: 'assignment-b' }] },
      { id: 'manager-a', role: UserRole.MANAGER, facilityAssignments: [{ id: 'assignment-a' }] },
      { id: 'admin', role: UserRole.ADMIN, facilityAssignments: [] },
    ]);
    const result = await resolveMaterialRequestApprovers(db, { companyId: COMPANY_ID, facilityId: FACILITY_ID, requesterId: REQUESTER_ID });
    expect(result.mode).toBe('MANAGER');
    expect(result.eligibleIds).toEqual(['manager-a', 'manager-b']);
    expect(result.eligibleIds).not.toContain(REQUESTER_ID);
  });

  it('uses active tenant admins only when no assigned manager exists', async () => {
    const db = dbWith([
      { id: 'admin-b', role: UserRole.ADMIN, facilityAssignments: [] },
      { id: 'admin-a', role: UserRole.SUPER_ADMIN, facilityAssignments: [] },
    ]);
    const result = await resolveMaterialRequestApprovers(db, { companyId: COMPANY_ID, facilityId: FACILITY_ID, requesterId: REQUESTER_ID });
    expect(result.mode).toBe('ADMIN_FALLBACK');
    expect(result.eligibleIds).toEqual(['admin-a', 'admin-b']);
  });

  it('excludes creator, submitter and linked requester from commercial approvers', async () => {
    const db = dbWith([
      { id: 'creator', role: UserRole.MANAGER, facilityAssignments: [{ id: 'creator-assignment' }] },
      { id: 'submitter', role: UserRole.MANAGER, facilityAssignments: [{ id: 'submitter-assignment' }] },
      { id: REQUESTER_ID, role: UserRole.MANAGER, facilityAssignments: [{ id: 'requester-assignment' }] },
      { id: 'manager', role: UserRole.MANAGER, facilityAssignments: [{ id: 'manager-assignment' }] },
    ]);
    const result = await resolvePurchaseOrderApprovers(db, { companyId: COMPANY_ID, facilityId: FACILITY_ID, creatorId: 'creator', submitterId: 'submitter', requesterId: REQUESTER_ID });
    expect(result.eligibleIds).toEqual(['manager']);
  });

  it('rejects self approval before any transition', async () => {
    const db = dbWith([], { id: REQUESTER_ID });
    await expect(assertCanApproveMaterialRequest(db, {
      id: REQUESTER_ID, companyId: COMPANY_ID, name: 'Requester', role: UserRole.MANAGER,
    }, { companyId: COMPANY_ID, facilityId: FACILITY_ID, requestedById: REQUESTER_ID })).rejects.toMatchObject({ code: 'PROCUREMENT_SELF_APPROVAL' });
  });
});
