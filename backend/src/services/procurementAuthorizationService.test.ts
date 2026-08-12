import { describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import {
  resolveMaterialRequestApprovers,
  resolvePurchaseOrderApprovers,
  assertCanApproveMaterialRequest,
  assertCanApprovePurchaseOrder,
  resolvePurchaseOrderAllowedActions,
  resolveMaterialRequestAllowedActions,
} from './procurementAuthorizationService';

const COMPANY_ID = 'company-1';
const FACILITY_ID = 'facility-1';
const REQUESTER_ID = 'requester';

function dbWith(rows: any[], actor?: any) {
  return {
    user: {
      findMany: vi.fn().mockResolvedValue(rows),
      findFirst: vi.fn().mockResolvedValue(actor ?? { id: 'manager' }),
    },
    purchaseReceipt: {
      count: vi.fn().mockResolvedValue(0),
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

  it('advertises purchase-order actions by status, role, creator, and live approver scope', async () => {
    const managerRows = [
      { id: 'manager', role: UserRole.MANAGER, facilityAssignments: [{ id: 'manager-assignment' }] },
      { id: 'approver', role: UserRole.MANAGER, facilityAssignments: [{ id: 'approver-assignment' }] },
    ];
    const manager = { id: 'manager', companyId: COMPANY_ID, name: 'Manager', role: UserRole.MANAGER };

    await expect(resolvePurchaseOrderAllowedActions(dbWith(managerRows, manager), manager, {
      companyId: COMPANY_ID, facilityId: FACILITY_ID, status: 'DRAFT', createdById: 'manager', submittedById: null,
    })).resolves.toEqual(['SUBMIT', 'CANCEL']);

    const technician = { id: 'technician', companyId: COMPANY_ID, name: 'Tech', role: UserRole.TECHNICIAN };
    await expect(resolvePurchaseOrderAllowedActions(dbWith(managerRows, technician), technician, {
      companyId: COMPANY_ID, facilityId: FACILITY_ID, status: 'DRAFT', createdById: 'other', submittedById: null,
    })).resolves.toEqual([]);

    await expect(resolvePurchaseOrderAllowedActions(dbWith(managerRows, manager), manager, {
      companyId: COMPANY_ID, facilityId: FACILITY_ID, status: 'PENDING_APPROVAL', createdById: 'creator', submittedById: 'submitter',
    })).resolves.toEqual(['APPROVE', 'REJECT', 'CANCEL']);

    const noApprover = dbWith([], manager);
    await expect(resolvePurchaseOrderAllowedActions(noApprover, manager, {
      companyId: COMPANY_ID, facilityId: FACILITY_ID, status: 'PENDING_APPROVAL', createdById: 'creator', submittedById: 'submitter',
    })).resolves.toEqual(['CANCEL']);

    await expect(resolvePurchaseOrderAllowedActions(dbWith(managerRows, manager), manager, {
      companyId: COMPANY_ID, facilityId: FACILITY_ID, status: 'APPROVED', createdById: 'creator', submittedById: 'submitter',
    })).resolves.toEqual(['ORDER', 'CANCEL']);
    await expect(resolvePurchaseOrderAllowedActions(dbWith(managerRows, technician), technician, {
      companyId: COMPANY_ID, facilityId: FACILITY_ID, status: 'APPROVED', createdById: 'creator', submittedById: 'submitter',
    })).resolves.toEqual([]);

    await expect(resolvePurchaseOrderAllowedActions(dbWith(managerRows, technician), technician, {
      companyId: COMPANY_ID, facilityId: FACILITY_ID, status: 'SENT', createdById: 'creator', submittedById: 'submitter',
    })).resolves.toEqual([]);
    await expect(resolvePurchaseOrderAllowedActions(dbWith(managerRows, technician), technician, {
      companyId: COMPANY_ID, facilityId: FACILITY_ID, status: 'PARTIALLY_RECEIVED', createdById: 'creator', submittedById: 'submitter',
    })).resolves.toEqual([]);
    await expect(resolvePurchaseOrderAllowedActions(dbWith(managerRows, manager), manager, {
      companyId: COMPANY_ID, facilityId: FACILITY_ID, status: 'SENT', createdById: 'creator', submittedById: 'submitter',
    })).resolves.toEqual(['RECEIVE']);
    await expect(resolvePurchaseOrderAllowedActions(dbWith(managerRows, manager), manager, {
      companyId: 'other-company', facilityId: FACILITY_ID, status: 'DRAFT', createdById: 'manager', submittedById: null,
    })).resolves.toEqual([]);
  });

  it('advertises material-request actions only when a current eligible approver exists', async () => {
    const manager = { id: 'manager', companyId: COMPANY_ID, name: 'Manager', role: UserRole.MANAGER };
    const requester = { id: REQUESTER_ID, companyId: COMPANY_ID, name: 'Requester', role: UserRole.TECHNICIAN };
    const rows = [{ id: 'manager', role: UserRole.MANAGER, facilityAssignments: [{ id: 'assignment' }] }];
    const request = { companyId: COMPANY_ID, facilityId: FACILITY_ID, status: 'DRAFT', requestedById: REQUESTER_ID };

    await expect(resolveMaterialRequestAllowedActions(dbWith(rows, requester), requester, request)).resolves.toEqual(['SUBMIT', 'CANCEL']);
    await expect(resolveMaterialRequestAllowedActions(dbWith(rows, manager), manager, request)).resolves.toEqual(['SUBMIT', 'CANCEL']);
    await expect(resolveMaterialRequestAllowedActions(dbWith([], requester), requester, request)).resolves.toEqual(['CANCEL']);
    await expect(resolveMaterialRequestAllowedActions(dbWith(rows, manager), manager, {
      ...request, status: 'PENDING_APPROVAL',
    })).resolves.toEqual(['APPROVE', 'REJECT', 'CANCEL']);
    await expect(resolveMaterialRequestAllowedActions(dbWith(rows, manager), manager, {
      ...request, status: 'APPROVED', purchaseOrder: null,
    })).resolves.toEqual(['CONVERT']);
    await expect(resolveMaterialRequestAllowedActions(dbWith(rows, manager), manager, {
      ...request, status: 'APPROVED', purchaseOrder: { id: 'po-1' },
    })).resolves.toEqual([]);
    await expect(resolveMaterialRequestAllowedActions(dbWith(rows, requester), requester, {
      ...request, status: 'PENDING_APPROVAL',
    })).resolves.toEqual(['CANCEL']);
    await expect(resolveMaterialRequestAllowedActions(dbWith(rows, requester), requester, {
      ...request, status: 'REJECTED',
    })).resolves.toEqual(['REOPEN']);
    await expect(resolveMaterialRequestAllowedActions(dbWith(rows, manager), manager, {
      ...request, status: 'REJECTED',
    })).resolves.toEqual(['REOPEN']);
    await expect(resolveMaterialRequestAllowedActions(dbWith(rows, manager), manager, {
      ...request, companyId: 'other-company',
    })).resolves.toEqual([]);
  });

  it.each([UserRole.VIEWER, UserRole.REQUESTER])(
    'never advertises material-request writes to a %s owner',
    async (role) => {
      const owner = { id: REQUESTER_ID, companyId: COMPANY_ID, name: role, role };
      const rows = [{ id: 'manager', role: UserRole.MANAGER, facilityAssignments: [{ id: 'assignment' }] }];
      const request = {
        companyId: COMPANY_ID,
        facilityId: FACILITY_ID,
        requestedById: REQUESTER_ID,
      };

      await expect(resolveMaterialRequestAllowedActions(
        dbWith(rows, owner),
        owner,
        { ...request, status: 'DRAFT' },
      )).resolves.toEqual([]);
      await expect(resolveMaterialRequestAllowedActions(
        dbWith(rows, owner),
        owner,
        { ...request, status: 'PENDING_APPROVAL' },
      )).resolves.toEqual([]);
      await expect(resolveMaterialRequestAllowedActions(
        dbWith(rows, owner),
        owner,
        { ...request, status: 'REJECTED' },
      )).resolves.toEqual([]);
    },
  );

  it('advertises SENT cancellation only when receipts and both received mirrors are zero', async () => {
    const manager = { id: 'manager', companyId: COMPANY_ID, name: 'Manager', role: UserRole.MANAGER };
    const base = {
      id: 'po-1',
      companyId: COMPANY_ID,
      facilityId: FACILITY_ID,
      status: 'SENT',
      createdById: 'creator',
      submittedById: 'submitter',
      items: [{ receivedQty: 0, receivedQuantityDecimal: '0' }],
    };
    await expect(resolvePurchaseOrderAllowedActions(dbWith([], manager), manager, base))
      .resolves.toEqual(['RECEIVE', 'CANCEL']);
    await expect(resolvePurchaseOrderAllowedActions(dbWith([], manager), manager, {
      ...base,
      items: [{ receivedQty: 1, receivedQuantityDecimal: '0' }],
    })).resolves.toEqual(['RECEIVE']);
    await expect(resolvePurchaseOrderAllowedActions(dbWith([], manager), manager, {
      ...base,
      items: [{ receivedQty: 0, receivedQuantityDecimal: '0.5' }],
    })).resolves.toEqual(['RECEIVE']);
    const withReceipt = dbWith([], manager);
    withReceipt.purchaseReceipt.count.mockResolvedValueOnce(1);
    await expect(resolvePurchaseOrderAllowedActions(withReceipt, manager, base)).resolves.toEqual(['RECEIVE']);
    await expect(resolvePurchaseOrderAllowedActions(dbWith([], manager), manager, {
      ...base,
      status: 'REJECTED',
    })).resolves.toEqual(['REOPEN', 'CANCEL']);
  });
});
