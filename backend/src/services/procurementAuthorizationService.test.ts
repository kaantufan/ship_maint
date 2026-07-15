import { describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import { resolveMaterialRequestApprovers, resolvePurchaseOrderApprovers, assertCanApproveMaterialRequest, assertCanApprovePurchaseOrder, resolvePurchaseOrderAllowedActions } from './procurementAuthorizationService';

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

  it('fails closed for inactive actors, tenant mismatches, and non-approver roles', async () => {
    const inactive = dbWith([], null);
    inactive.user.findFirst.mockResolvedValueOnce(null);
    await expect(assertCanApproveMaterialRequest(inactive, {
      id: 'manager', companyId: COMPANY_ID, name: 'Manager', role: UserRole.MANAGER,
    }, { companyId: COMPANY_ID, facilityId: FACILITY_ID, requestedById: REQUESTER_ID })).rejects.toMatchObject({ code: 'PROCUREMENT_ACTOR_INACTIVE' });

    const db = dbWith([], { id: 'manager' });
    await expect(assertCanApproveMaterialRequest(db, {
      id: 'manager', companyId: 'other-company', name: 'Manager', role: UserRole.MANAGER,
    }, { companyId: COMPANY_ID, facilityId: FACILITY_ID, requestedById: REQUESTER_ID })).rejects.toMatchObject({ statusCode: 403 });

    const technicianDb = dbWith([], { id: 'tech' });
    await expect(assertCanApproveMaterialRequest(technicianDb, {
      id: 'tech', companyId: COMPANY_ID, name: 'Tech', role: UserRole.TECHNICIAN,
    }, { companyId: COMPANY_ID, facilityId: FACILITY_ID, requestedById: REQUESTER_ID })).rejects.toMatchObject({ code: 'PROCUREMENT_APPROVAL_FORBIDDEN' });
  });

  it('enforces eligible-manager selection and no-approver conflicts', async () => {
    const none = dbWith([], { id: 'manager' });
    await expect(assertCanApproveMaterialRequest(none, {
      id: 'manager', companyId: COMPANY_ID, name: 'Manager', role: UserRole.MANAGER,
    }, { companyId: COMPANY_ID, facilityId: FACILITY_ID, requestedById: REQUESTER_ID })).rejects.toMatchObject({ code: 'NO_ELIGIBLE_APPROVER' });

    const eligible = dbWith([{ id: 'manager', role: UserRole.MANAGER, facilityAssignments: [{ id: 'assignment' }] }], { id: 'manager' });
    await expect(assertCanApproveMaterialRequest(eligible, {
      id: 'manager', companyId: COMPANY_ID, name: 'Manager', role: UserRole.MANAGER,
    }, { companyId: COMPANY_ID, facilityId: FACILITY_ID, requestedById: REQUESTER_ID })).resolves.toBeUndefined();

    const foreignManager = dbWith([{ id: 'other', role: UserRole.MANAGER, facilityAssignments: [{ id: 'assignment' }] }], { id: 'manager' });
    await expect(assertCanApproveMaterialRequest(foreignManager, {
      id: 'manager', companyId: COMPANY_ID, name: 'Manager', role: UserRole.MANAGER,
    }, { companyId: COMPANY_ID, facilityId: FACILITY_ID, requestedById: REQUESTER_ID })).rejects.toMatchObject({ code: 'PROCUREMENT_APPROVER_NOT_ELIGIBLE' });
  });

  it('applies the same active/tenant/role/eligibility contract to purchase orders', async () => {
    const db = dbWith([{ id: 'manager', role: UserRole.MANAGER, facilityAssignments: [{ id: 'assignment' }] }], { id: 'manager' });
    await expect(assertCanApprovePurchaseOrder(db, {
      id: 'manager', companyId: COMPANY_ID, name: 'Manager', role: UserRole.MANAGER,
    }, { companyId: COMPANY_ID, facilityId: FACILITY_ID, createdById: 'creator' })).resolves.toBeUndefined();

    await expect(assertCanApprovePurchaseOrder(db, {
      id: 'manager', companyId: 'other-company', name: 'Manager', role: UserRole.MANAGER,
    }, { companyId: COMPANY_ID, facilityId: FACILITY_ID })).rejects.toMatchObject({ statusCode: 403 });

    const empty = dbWith([], { id: 'manager' });
    await expect(assertCanApprovePurchaseOrder(empty, {
      id: 'manager', companyId: COMPANY_ID, name: 'Manager', role: UserRole.MANAGER,
    }, { companyId: COMPANY_ID, facilityId: FACILITY_ID })).rejects.toMatchObject({ code: 'NO_ELIGIBLE_COMMERCIAL_APPROVER' });

    const technician = dbWith([{ id: 'manager', role: UserRole.MANAGER, facilityAssignments: [{ id: 'assignment' }] }], { id: 'tech' });
    await expect(assertCanApprovePurchaseOrder(technician, {
      id: 'tech', companyId: COMPANY_ID, name: 'Tech', role: UserRole.TECHNICIAN,
    }, { companyId: COMPANY_ID, facilityId: FACILITY_ID })).rejects.toMatchObject({ code: 'PROCUREMENT_APPROVAL_FORBIDDEN' });
  });

  it('does not advertise approval to a purchase-order creator', async () => {
    const db = dbWith([
      { id: 'creator', role: UserRole.MANAGER, facilityAssignments: [{ id: 'creator-assignment' }] },
      { id: 'manager', role: UserRole.MANAGER, facilityAssignments: [{ id: 'manager-assignment' }] },
    ], { id: 'creator' });
    await expect(resolvePurchaseOrderAllowedActions(db, {
      id: 'creator', companyId: COMPANY_ID, name: 'Creator', role: UserRole.MANAGER,
    }, {
      companyId: COMPANY_ID,
      facilityId: FACILITY_ID,
      status: 'PENDING_APPROVAL',
      createdById: 'creator',
      submittedById: 'creator',
    })).resolves.toEqual(['CANCEL']);
  });
});
