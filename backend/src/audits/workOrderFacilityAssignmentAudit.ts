import { UserRole, WorkOrderStatus } from '@prisma/client';

const AUDITED_STATUSES: WorkOrderStatus[] = [
    WorkOrderStatus.DRAFT,
    WorkOrderStatus.OPEN,
    WorkOrderStatus.IN_PROGRESS,
    WorkOrderStatus.ON_HOLD,
];

export type WorkOrderAssignmentIssue =
    | 'WORK_ORDER_FACILITY_MISSING'
    | 'FACILITY_TENANT_MISMATCH'
    | 'FACILITY_ASSIGNMENT_MISSING'
    | 'ASSIGNEE_TENANT_MISMATCH'
    | 'ASSIGNEE_ROLE_INVALID'
    | 'ASSIGNEE_INACTIVE'
    | 'ASSIGNEE_DELETED'
    | 'ASSIGNEE_RECORD_MISSING';

interface AuditedWorkOrder {
    id: string;
    workOrderNumber: string;
    status: WorkOrderStatus;
    facilityId: string | null;
    facility: { id: string; name: string; companyId: string } | null;
    assignedToId: string | null;
    assignedTo: {
        id: string;
        name: string;
        companyId: string;
        role: UserRole;
        isActive: boolean;
        deletedAt: Date | null;
        facilityAssignments: Array<{ facilityId: string }>;
    } | null;
}

export interface WorkOrderAssignmentFinding {
    workOrderId: string;
    workOrderNumber: string;
    status: WorkOrderStatus;
    facilityId: string | null;
    facilityName: string | null;
    assigneeId: string;
    assigneeName: string | null;
    issues: WorkOrderAssignmentIssue[];
}

export interface WorkOrderAssignmentAuditResult {
    companyId: string;
    auditedAt: string;
    inspectedCount: number;
    findingCount: number;
    findings: WorkOrderAssignmentFinding[];
}

interface WorkOrderAuditDatabase {
    workOrder: {
        findMany(args: never): Promise<unknown>;
    };
}

export interface WorkOrderAssignmentAuditOptions {
    companyId: string;
    pageSize?: number;
    now?: () => Date;
}

/**
 * Read-only integrity audit for open work orders.
 *
 * The caller must provide a tenant-scoped Prisma client. The nested
 * FacilityAssignment relation is also explicitly company-scoped because Prisma
 * client extensions do not automatically inject tenant predicates into nested
 * relation reads.
 */
export async function auditWorkOrderFacilityAssignments(
    db: WorkOrderAuditDatabase,
    options: WorkOrderAssignmentAuditOptions
): Promise<WorkOrderAssignmentAuditResult> {
    const companyId = options.companyId.trim();
    if (!companyId) {
        throw new Error('companyId is required for a tenant-scoped audit.');
    }

    const pageSize = options.pageSize ?? 250;
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) {
        throw new Error('pageSize must be an integer between 1 and 1000.');
    }

    const findings: WorkOrderAssignmentFinding[] = [];
    let inspectedCount = 0;
    let cursor: string | undefined;

    while (true) {
        const workOrders = await db.workOrder.findMany({
            where: {
                companyId,
                status: { in: AUDITED_STATUSES },
                assignedToId: { not: null },
            },
            select: {
                id: true,
                workOrderNumber: true,
                status: true,
                facilityId: true,
                facility: { select: { id: true, name: true, companyId: true } },
                assignedToId: true,
                assignedTo: {
                    select: {
                        id: true,
                        name: true,
                        companyId: true,
                        role: true,
                        isActive: true,
                        deletedAt: true,
                        facilityAssignments: {
                            where: { companyId },
                            select: { facilityId: true },
                        },
                    },
                },
            },
            orderBy: { id: 'asc' },
            take: pageSize,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        } as never) as AuditedWorkOrder[];

        inspectedCount += workOrders.length;

        for (const workOrder of workOrders) {
            // assignedToId is non-null by the query predicate. Keep the guard so
            // an unexpectedly corrupt row cannot make the audit itself crash.
            if (!workOrder.assignedToId) continue;

            const issues: WorkOrderAssignmentIssue[] = [];
            if (!workOrder.facilityId) {
                issues.push('WORK_ORDER_FACILITY_MISSING');
            } else if (workOrder.facility && workOrder.facility.companyId !== companyId) {
                issues.push('FACILITY_TENANT_MISMATCH');
            }
            if (!workOrder.assignedTo) {
                issues.push('ASSIGNEE_RECORD_MISSING');
            } else if (workOrder.assignedTo.companyId !== companyId) {
                issues.push('ASSIGNEE_TENANT_MISMATCH');
            } else {
                if (workOrder.facilityId && workOrder.facility?.companyId === companyId) {
                    const hasFacilityAssignment = workOrder.assignedTo.facilityAssignments
                        .some((assignment) => assignment.facilityId === workOrder.facilityId);
                    if (!hasFacilityAssignment) issues.push('FACILITY_ASSIGNMENT_MISSING');
                }
                if (workOrder.assignedTo.role !== UserRole.TECHNICIAN) {
                    issues.push('ASSIGNEE_ROLE_INVALID');
                }
                if (!workOrder.assignedTo.isActive) issues.push('ASSIGNEE_INACTIVE');
                if (workOrder.assignedTo.deletedAt) issues.push('ASSIGNEE_DELETED');
            }

            if (issues.length > 0) {
                findings.push({
                    workOrderId: workOrder.id,
                    workOrderNumber: workOrder.workOrderNumber,
                    status: workOrder.status,
                    facilityId: workOrder.facilityId,
                    facilityName: workOrder.facility?.companyId === companyId
                        ? workOrder.facility.name
                        : null,
                    assigneeId: workOrder.assignedToId,
                    assigneeName: workOrder.assignedTo?.companyId === companyId
                        ? workOrder.assignedTo.name
                        : null,
                    issues,
                });
            }
        }

        if (workOrders.length < pageSize) break;
        cursor = workOrders[workOrders.length - 1].id;
    }

    return {
        companyId,
        auditedAt: (options.now ?? (() => new Date()))().toISOString(),
        inspectedCount,
        findingCount: findings.length,
        findings,
    };
}
