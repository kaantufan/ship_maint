import { UserRole, WorkOrderStatus } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { auditWorkOrderFacilityAssignments } from './workOrderFacilityAssignmentAudit';

const baseWorkOrder = {
    id: 'wo-1',
    workOrderNumber: 'WO-2026-001',
    status: WorkOrderStatus.OPEN,
    facilityId: 'facility-a',
    facility: { id: 'facility-a', name: 'Facility A', companyId: 'company-1' },
    assignedToId: 'user-1',
    assignedTo: {
        id: 'user-1',
        name: 'Technician One',
        companyId: 'company-1',
        role: UserRole.TECHNICIAN,
        isActive: true,
        deletedAt: null,
        facilityAssignments: [{ facilityId: 'facility-a' }],
    },
};

describe('auditWorkOrderFacilityAssignments', () => {
    it('reports facility mismatches and inactive assignees without mutating data', async () => {
        const findMany = vi.fn().mockResolvedValue([
            baseWorkOrder,
            {
                ...baseWorkOrder,
                id: 'wo-2',
                workOrderNumber: 'WO-2026-002',
                assignedTo: {
                    ...baseWorkOrder.assignedTo,
                    isActive: false,
                    facilityAssignments: [{ facilityId: 'facility-b' }],
                },
            },
        ]);
        const db = { workOrder: { findMany } };

        const result = await auditWorkOrderFacilityAssignments(db, {
            companyId: 'company-1',
            now: () => new Date('2026-07-11T12:00:00.000Z'),
        });

        expect(result).toEqual({
            companyId: 'company-1',
            auditedAt: '2026-07-11T12:00:00.000Z',
            inspectedCount: 2,
            findingCount: 1,
            findings: [{
                workOrderId: 'wo-2',
                workOrderNumber: 'WO-2026-002',
                status: WorkOrderStatus.OPEN,
                facilityId: 'facility-a',
                facilityName: 'Facility A',
                assigneeId: 'user-1',
                assigneeName: 'Technician One',
                issues: ['FACILITY_ASSIGNMENT_MISSING', 'ASSIGNEE_INACTIVE'],
            }],
        });
        expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                companyId: 'company-1',
                status: { in: [
                    WorkOrderStatus.DRAFT,
                    WorkOrderStatus.OPEN,
                    WorkOrderStatus.IN_PROGRESS,
                    WorkOrderStatus.ON_HOLD,
                ] },
                assignedToId: { not: null },
            },
            select: expect.objectContaining({
                assignedTo: {
                    select: expect.objectContaining({
                        facilityAssignments: {
                            where: { companyId: 'company-1' },
                            select: { facilityId: true },
                        },
                    }),
                },
            }),
        }));
        expect(Object.keys(db.workOrder)).toEqual(['findMany']);
    });

    it('paginates by work-order id and reports a missing assignee record', async () => {
        const firstPage = [
            baseWorkOrder,
            { ...baseWorkOrder, id: 'wo-2', workOrderNumber: 'WO-2026-002' },
        ];
        const findMany = vi.fn()
            .mockResolvedValueOnce(firstPage)
            .mockResolvedValueOnce([{
                ...baseWorkOrder,
                id: 'wo-3',
                workOrderNumber: 'WO-2026-003',
                assignedTo: null,
            }]);

        const result = await auditWorkOrderFacilityAssignments(
            { workOrder: { findMany } },
            { companyId: 'company-1', pageSize: 2 }
        );

        expect(result.inspectedCount).toBe(3);
        expect(result.findings[0].issues).toEqual(['ASSIGNEE_RECORD_MISSING']);
        expect(findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
            cursor: { id: 'wo-2' },
            skip: 1,
        }));
    });

    it('reports an assigned ghost work order without a facility and a non-technician assignee', async () => {
        const findMany = vi.fn().mockResolvedValue([{
            ...baseWorkOrder,
            facilityId: null,
            facility: null,
            assignedTo: {
                ...baseWorkOrder.assignedTo,
                role: UserRole.MANAGER,
                facilityAssignments: [],
            },
        }]);

        const result = await auditWorkOrderFacilityAssignments(
            { workOrder: { findMany } },
            { companyId: 'company-1' }
        );

        expect(result.findings).toEqual([expect.objectContaining({
            workOrderId: 'wo-1',
            facilityId: null,
            facilityName: null,
            issues: ['WORK_ORDER_FACILITY_MISSING', 'ASSIGNEE_ROLE_INVALID'],
        })]);
    });

    it('redacts names and reports nested relations that belong to another tenant', async () => {
        const findMany = vi.fn().mockResolvedValue([{
            ...baseWorkOrder,
            facility: { ...baseWorkOrder.facility, companyId: 'company-2' },
            assignedTo: { ...baseWorkOrder.assignedTo, companyId: 'company-2' },
        }]);

        const result = await auditWorkOrderFacilityAssignments(
            { workOrder: { findMany } },
            { companyId: 'company-1' }
        );

        expect(result.findings).toEqual([expect.objectContaining({
            facilityName: null,
            assigneeName: null,
            issues: ['FACILITY_TENANT_MISMATCH', 'ASSIGNEE_TENANT_MISMATCH'],
        })]);
    });

    it('refuses an audit without an explicit tenant id', async () => {
        const findMany = vi.fn();

        await expect(auditWorkOrderFacilityAssignments(
            { workOrder: { findMany } },
            { companyId: '   ' }
        )).rejects.toThrow('companyId is required');
        expect(findMany).not.toHaveBeenCalled();
    });
});
