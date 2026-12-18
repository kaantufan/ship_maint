import { Prisma, UserRole } from '@prisma/client';
import { prisma } from '../config/database';
import {
    createNotification,
    createBulkNotifications,
    loadCompanyAdmins,
    schedulablePartWhere,
    PART_SCAN_BATCH_SIZE
} from './notifications';
import { retryOnWorkOrderNumberCollision } from '../services/workOrderService';
import { notifyMobileRecordChanged } from '../services/mobileDeliveryNotifier';
import logger from '../config/logger';
import { isTenantAdmin } from '../services/facilityScopeService';
import { maintenanceDueState } from './maintenanceDue';

/** How long a cancelled planned order keeps an hours-due part from getting a new one. */
const HOURS_CANCEL_COOL_OFF_DAYS = 14;
/** Work-order title limit of the API validators. */
const TITLE_MAX_LENGTH = 255;

// ON_HOLD is paused but still open work, so it blocks a duplicate planned work order
// (the same view getWorkOrderStats takes). It is never reported overdue, hence the
// shorter list in the overdue scan below. Every status that is not COMPLETED or CANCELLED.
export const OPEN_WORK_ORDER_STATUSES = ['DRAFT', 'OPEN', 'IN_PROGRESS', 'ON_HOLD'] as const;

/** Serialise planned-order generation per part; every path that opens one takes this first. */
export async function lockPlannedWorkOrderPart(
    tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
    companyId: string,
    partId: string,
): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`planned-work-order:${companyId}:${partId}`}, 0))`;
}

/**
 * Updating a work order fires the mobile change-feed trigger, whose event inserts take key-share
 * locks on the company, the assignee and creator rows and the facility. A web or mobile start holds
 * those rows for update and then waits for the order row, so take them before the order row, in the
 * order those writers use (company, users, facility).
 */
async function keyShareChangeFeedParents(
    tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
    companyId: string,
    order: { facilityId: string | null; assignedToId: string | null; createdById: string | null },
): Promise<void> {
    if (!order.facilityId) return; // the trigger writes nothing for an order without a facility
    const userIds = [...new Set([order.assignedToId, order.createdById].filter((id): id is string => id !== null))].sort();
    await tx.$queryRaw`SELECT "id" FROM "companies" WHERE "id" = ${companyId} FOR KEY SHARE`;
    if (userIds.length > 0) {
        await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" IN (${Prisma.join(userIds)}) AND "companyId" = ${companyId} ORDER BY "id" FOR KEY SHARE`;
    }
    await tx.$queryRaw`SELECT "id" FROM "facilities" WHERE "id" = ${order.facilityId} AND "companyId" = ${companyId} FOR KEY SHARE`;
}

/** A planned order that already covers the part's cycle: open, or completed and awaiting approval. */
export function coveringPlannedWorkOrderWhere(companyId: string, partId: string): Prisma.WorkOrderWhereInput {
    return {
        companyId,
        partId,
        deletedAt: null,
        type: 'PLANNED',
        OR: [
            { status: { in: [...OPEN_WORK_ORDER_STATUSES] } },
            // Completed, record not yet approved/rejected. A completed order with
            // no record does not block: completion creates the record in the same
            // transaction, so a missing one is legacy data or a deleted record and
            // the part is still due.
            { status: 'COMPLETED', maintenanceRecord: { companyId, status: 'PENDING' } },
        ],
    };
}

const SCHEDULER_PART_SELECT = {
    id: true,
    name: true,
    companyId: true,
    nextMaintenanceDate: true,
    lastMaintenanceDate: true,
    maintenanceIntervalDays: true,
    warningDaysBefore: true,
    runningHoursEnabled: true,
    currentRunningHours: true,
    nextMaintenanceHours: true,
    warningHoursBefore: true,
    lastMaintenanceHours: true,
    maintenanceIntervalHours: true,
    system: {
        select: {
            id: true,
            name: true,
            facility: { select: { id: true, name: true, companyId: true } }
        }
    },
    // First active assignee only; deactivated/deleted users never receive generated work.
    assignments: {
        where: { user: { isActive: true, deletedAt: null } },
        orderBy: { createdAt: 'asc' },
        take: 1,
        select: { companyId: true, user: { select: { id: true } } }
    }
} satisfies Prisma.PartSelect;

type SchedulerPart = Prisma.PartGetPayload<{ select: typeof SCHEDULER_PART_SELECT }>;

type DueFields = Pick<SchedulerPart,
    'nextMaintenanceDate' | 'warningDaysBefore' | 'runningHoursEnabled'
    | 'currentRunningHours' | 'nextMaintenanceHours' | 'warningHoursBefore'>;

/**
 * Whether a part is due for planned work, by date or by running hours. Both use their warning
 * window: the calendar path opens the order warningDaysBefore days early, so the hours path opens
 * it warningHoursBefore hours early. Whichever comes first opens the one order of the cycle.
 * The product-wide due-state function, so the scheduler, dashboard, parts list and plan agree.
 */
export function plannedMaintenanceDue(part: DueFields, now: Date) {
    return maintenanceDueState(part, now);
}

const PRIORITY_RANK = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 } as const;
type Priority = keyof typeof PRIORITY_RANK;

function plannedPriority(due: ReturnType<typeof plannedMaintenanceDue>): Priority {
    const days = due.daysUntilDue;
    const byDate: Priority = !due.dueByDate || days === null ? 'LOW'
        : days < 0 ? 'CRITICAL'
            : days <= 2 ? 'HIGH'
                : days <= 7 ? 'MEDIUM'
                    : 'LOW';
    const byHours: Priority = !due.dueByHours ? 'LOW'
        : (due.hoursRemaining ?? 0) <= 0 ? 'CRITICAL'
            : 'MEDIUM';
    return PRIORITY_RANK[byHours] > PRIORITY_RANK[byDate] ? byHours : byDate;
}

// The server stores no language for a tenant, facility or user (the UI language lives in the
// browser), so generated text is language-neutral: names the tenant entered, ISO dates and units.
// The order's PLANNED type is shown translated by every client.
function plannedTitle(partName: string, maintenanceType: { name: string; companyId: string } | null | undefined, companyId: string) {
    const title = maintenanceType && maintenanceType.companyId === companyId ? `${partName} - ${maintenanceType.name}` : partName;
    if (title.length <= TITLE_MAX_LENGTH) return title;
    // Cut on whole code points (never half a surrogate pair) and keep room for the ellipsis.
    let cut = '';
    for (const char of title) {
        if (cut.length + char.length > TITLE_MAX_LENGTH - 1) break;
        cut += char;
    }
    return `${cut}…`;
}

const isoDay = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : '—');

function plannedDescription(
    facilityName: string,
    part: SchedulerPart,
    current: Pick<SchedulerPart, 'nextMaintenanceDate' | 'nextMaintenanceHours' | 'currentRunningHours' | 'runningHoursEnabled'>,
) {
    const lines = [
        `${facilityName} › ${part.system.name} › ${part.name}`,
        `${isoDay(part.lastMaintenanceDate)} → ${isoDay(current.nextMaintenanceDate)} (${part.maintenanceIntervalDays} d)`,
    ];
    if (current.runningHoursEnabled && current.nextMaintenanceHours !== null) {
        const interval = part.maintenanceIntervalHours ? ` (${part.maintenanceIntervalHours} h)` : '';
        lines.push(`${Math.round(current.currentRunningHours)} h / ${Math.round(current.nextMaintenanceHours)} h${interval}`);
    }
    return lines.join('\n');
}

/**
 * Open the planned work order for one part if it is due and its cycle has none yet.
 * Returns the created order, or null (not due, already covered, no admin, or failed and logged).
 */
async function generateForPart(part: SchedulerPart, now: Date, companyAdminIds: string[]) {
    const batchDue = plannedMaintenanceDue(part, now);
    if (!batchDue.dueByDate && !batchDue.dueByHours) return null;

    const facility = part.system.facility;
    const companyId = facility.companyId;
    if (part.companyId !== companyId) {
        logger.error('Planned work order skipped: part and facility belong to different companies', {
            partId: part.id, partCompanyId: part.companyId, facilityCompanyId: companyId
        });
        return null;
    }
    if (companyAdminIds.length === 0) return null;

    // Leave unassigned unless the assignee belongs to this same company.
    const assignedUserId = part.assignments.find(a => a.companyId === companyId)?.user.id ?? null;

    try {
        const created = await retryOnWorkOrderNumberCollision((workOrderNumber) => prisma.$transaction(async (tx) => {
            // Serialise generation per part: a second runner waits here until the first
            // has committed, then sees its work order in the check below.
            await lockPlannedWorkOrderPart(tx, companyId, part.id);

            // Open or awaiting-decision orders first, the part second: an approval does not take
            // this lock, so reading in this order means an approval committing in between either
            // still shows its record PENDING here or has already moved the cycle read below.
            const openOrder = await tx.workOrder.findFirst({
                where: coveringPlannedWorkOrderWhere(companyId, part.id),
                // The oldest one is the order of this cycle when several are open.
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                select: {
                    id: true, status: true, version: true, dueDate: true, priority: true,
                    facilityId: true, assignedToId: true, createdById: true,
                    auditTrail: { where: { action: 'ESCALATION' }, select: { id: true }, take: 1 },
                }
            });

            // Re-read the due state under the lock: an approval may have advanced the cycle, a
            // reading moved the counter, or the part been removed since the batch was read.
            const livePart = await tx.part.findFirst({
                where: { id: part.id, companyId, deletedAt: null },
                select: {
                    nextMaintenanceDate: true, warningDaysBefore: true, runningHoursEnabled: true,
                    currentRunningHours: true, nextMaintenanceHours: true, warningHoursBefore: true,
                }
            });
            if (!livePart) return null;
            const current = { ...part, ...livePart };
            const due = plannedMaintenanceDue(current, now);
            if (!due.dueByDate && !due.dueByHours) return null;
            // Hours already reached: due now. Otherwise the calendar date is the deadline.
            const hoursReached = due.dueByHours && (due.hoursRemaining ?? 0) <= 0;

            if (openOrder) {
                // An order opened early in the warning window must not look harmless once the
                // counter reaches the threshold: give a not-yet-started one (a draft stays a draft)
                // what a new overdue order gets. Once per order, recorded in its history, so a due
                // date set by hand afterwards stands. A fresh clock, not the run's start, so a
                // nightly run that began earlier cannot redo what a reading just did.
                const escalatedAt = new Date();
                if (hoursReached && (openOrder.status === 'DRAFT' || openOrder.status === 'OPEN')
                    && openOrder.auditTrail.length === 0
                    && (openOrder.dueDate === null || openOrder.dueDate.getTime() > escalatedAt.getTime())) {
                    await keyShareChangeFeedParents(tx, companyId, openOrder);
                    const escalated = await tx.workOrder.updateMany({
                        where: {
                            id: openOrder.id, companyId, version: openOrder.version, status: openOrder.status,
                            OR: [{ dueDate: null }, { dueDate: { gt: escalatedAt } }],
                        },
                        // Version unchanged: a phone that downloaded the order offline must still be able
                        // to start it at that version. The audit row and the push carry the change.
                        data: { dueDate: escalatedAt, priority: 'CRITICAL' },
                    });
                    if (escalated.count === 1) {
                        await tx.workOrderAudit.create({
                            data: {
                                workOrderId: openOrder.id,
                                companyId,
                                action: 'ESCALATION',
                                oldValue: openOrder.priority,
                                newValue: 'CRITICAL',
                                reason: 'RUNNING_HOURS_REACHED',
                                changedById: null,
                                metadata: {
                                    previousDueDate: openOrder.dueDate?.toISOString() ?? null,
                                    newDueDate: escalatedAt.toISOString(),
                                    previousPriority: openOrder.priority,
                                    newPriority: 'CRITICAL',
                                    currentRunningHours: current.currentRunningHours,
                                    nextMaintenanceHours: current.nextMaintenanceHours,
                                },
                            },
                        });
                        return { kind: 'escalated' as const, order: openOrder };
                    }
                }
                return null;
            }

            const lastApproval = await tx.maintenanceRecord.findFirst({
                where: { companyId, partId: part.id, status: 'APPROVED', approvedAt: { not: null } },
                orderBy: { approvedAt: 'desc' },
                select: { maintenanceType: { select: { name: true, companyId: true } } }
            });

            const cancelledThisCycle = await tx.workOrder.findFirst({
                where: {
                    companyId,
                    partId: part.id,
                    deletedAt: null,
                    type: 'PLANNED',
                    status: 'CANCELLED',
                    // A date-due part whose hours are not reached is decided by the date rule alone.
                    // Once the hours are reached (or only the hours are due) there is no stored
                    // threshold to key a cancelled order on (no such field on the work order), so a
                    // cancellation covers it for HOURS_CANCEL_COOL_OFF_DAYS only: a calendar
                    // cancellation never silences a counter that has run past its threshold.
                    ...(due.dueByDate && !hoursReached
                        ? { scheduledDate: current.nextMaintenanceDate }
                        : {
                            auditTrail: {
                                some: {
                                    action: 'STATUS_CHANGE',
                                    // An order that had been opened; a withdrawn draft was never published.
                                    oldValue: { in: ['OPEN', 'IN_PROGRESS'] },
                                    newValue: 'CANCELLED',
                                    createdAt: { gte: new Date(now.getTime() - HOURS_CANCEL_COOL_OFF_DAYS * 24 * 60 * 60 * 1000) },
                                },
                            },
                        }),
                },
                select: { id: true }
            });
            // shortcut: the date case keys on the user-editable scheduledDate (the owner has not
            // decided otherwise); a cancelled cycle is not regenerated.
            if (cancelledThisCycle) return null;

            const workOrder = await tx.workOrder.create({
                data: {
                    workOrderNumber,
                    type: 'PLANNED',
                    priority: plannedPriority(due),
                    // Always open, assignee or not: a technician can take an unassigned one and the
                    // app lists it; a draft would wait for a manager to publish it (owner decision).
                    status: 'OPEN',
                    title: plannedTitle(part.name, lastApproval?.maintenanceType, companyId),
                    description: plannedDescription(facility.name, part, current),
                    scheduledDate: due.dueByDate ? current.nextMaintenanceDate : now,
                    dueDate: hoursReached ? now : current.nextMaintenanceDate,
                    facilityId: facility.id,
                    systemId: part.system.id,
                    partId: part.id,
                    assignedToId: assignedUserId,
                    createdById: companyAdminIds[0],
                    companyId
                },
                select: { id: true, workOrderNumber: true }
            });
            return { kind: 'created' as const, workOrder, due };
        }));

        if (!created) return null;
        if (created.kind === 'escalated') {
            const { order } = created;
            notifyMobileRecordChanged({
                companyId, facilityId: order.facilityId, workOrderId: order.id, userIds: [order.assignedToId, order.createdById],
            });
            logger.info('Planned work order escalated: running hours reached', { workOrderId: order.id, partId: part.id });
            return null;
        }
        const { workOrder, due } = created;
        const hoursLead = due.dueByHours && (!due.dueByDate || (due.hoursRemaining ?? 0) <= 0);
        const remaining = hoursLead
            ? ((due.hoursRemaining ?? 0) <= 0 ? 'OVERDUE' : `${Math.round(due.hoursRemaining ?? 0)} hours remaining`)
            : ((due.daysUntilDue ?? 0) < 0 ? 'OVERDUE' : `${due.daysUntilDue} days remaining`);
        // Same choice as `remaining`, as a translation key for the web bell.
        const plannedParams = { number: workOrder.workOrderNumber, part: part.name };
        const plannedRemainingText = remaining === 'OVERDUE'
            ? { i18nKey: 'notifications.events.plannedWorkOrderOverdue', i18nParams: plannedParams }
            : hoursLead
                ? { i18nKey: 'notifications.events.plannedWorkOrderHours', i18nParams: { ...plannedParams, hours: Math.round(due.hoursRemaining ?? 0) } }
                : { i18nKey: 'notifications.events.plannedWorkOrderDays', i18nParams: { ...plannedParams, days: due.daysUntilDue ?? 0 } };

        // Notify assigned user
        if (assignedUserId) {
            await createNotification(
                assignedUserId,
                'WORK_ORDER_ASSIGNED',
                'Automatic Work Order Created',
                `${workOrder.workOrderNumber} - ${part.name} planned maintenance`,
                {
                    workOrderId: workOrder.id,
                    workOrderNumber: workOrder.workOrderNumber,
                    facilityName: facility.name,
                    partName: part.name,
                    daysUntilDue: due.daysUntilDue,
                    hoursRemaining: due.hoursRemaining,
                    i18nKey: 'notifications.events.plannedWorkOrder',
                    i18nParams: { number: workOrder.workOrderNumber, part: part.name },
                },
                companyId
            );
        }

        // Notify all admins (from cache, no extra query)
        const adminIds = companyAdminIds.filter(id => id !== assignedUserId);
        if (adminIds.length > 0) {
            await createBulkNotifications(
                adminIds,
                'WORK_ORDER_ASSIGNED',
                'Automatic Work Order Created',
                `${workOrder.workOrderNumber} - ${part.name} planned maintenance (${remaining})`,
                { workOrderId: workOrder.id, workOrderNumber: workOrder.workOrderNumber, ...plannedRemainingText },
                companyId
            );
        }
        return workOrder;
    } catch (error) {
        logger.error(`Failed to create work order for part ${part.name}`, { error });
        return null;
    }
}

/**
 * Run the planned-work-order rule for one part right away (after a running-hours reading),
 * instead of waiting for the nightly run. Same lock, re-read and de-duplication as that run, so
 * the two can overlap safely. Returns the created order or null.
 */
export async function generatePlannedWorkOrderForPart(companyId: string, partId: string) {
    const now = new Date();
    const part = await prisma.part.findFirst({
        where: { id: partId, companyId, ...schedulablePartWhere(now) },
        select: SCHEDULER_PART_SELECT
    });
    if (!part) return null;
    const adminsByCompany = new Map<string, string[]>();
    await loadCompanyAdmins([part.system.facility.companyId], adminsByCompany);
    return generateForPart(part, now, adminsByCompany.get(part.system.facility.companyId) ?? []);
}

/**
 * Check parts approaching maintenance (by date or running hours) and create planned work orders
 * automatically. Called by cron scheduler.
 *
 * Runs outside any request, so it uses the unscoped client by design. Tenant safety rests on
 * one rule: every query and write below is keyed by the companyId of the facility row of the
 * part being processed, and the part, its assignee and its admins must all carry that same id.
 *
 * Idempotency: a part gets a new planned work order only when it has no non-deleted PLANNED
 * order that is (1) open, (2) COMPLETED with its maintenance record still PENDING or not created
 * yet (awaiting a decision), or (3) CANCELLED for the current due date or, when the part is due
 * by running hours only, cancelled in the last 14 days. A not-started order found by rule 1
 * when the counter has reached its threshold is brought to overdue (due today, CRITICAL). The check and the create
 * run in one transaction behind a per-part advisory lock, so repeated runs, a boot run overlapping
 * the cron run, a reading request, or several replicas cannot double-create. Rules 1 and 2 do not
 * look at any date (scheduledDate is user-editable). Approval advances part.nextMaintenanceDate
 * (and nextMaintenanceHours), so an order whose record is APPROVED stops blocking; a REJECTED
 * record leaves the part due, so it does not block either and a replacement is generated.
 * Soft-deleted orders do not count: deleting a generated order re-generates it.
 *
 * Follow-up (not applied: needs product approval, because it also forbids a user from creating a
 * second PLANNED work order for the same part and date, and a pre-check for existing duplicates):
 *   SELECT "companyId","partId","scheduledDate",count(*) FROM work_orders
 *    WHERE type='PLANNED' AND "deletedAt" IS NULL AND "partId" IS NOT NULL
 *    GROUP BY 1,2,3 HAVING count(*)>1;
 *   CREATE UNIQUE INDEX "work_orders_planned_part_cycle_key"
 *     ON "work_orders" ("companyId","partId","scheduledDate")
 *     WHERE "type"='PLANNED' AND "deletedAt" IS NULL AND "partId" IS NOT NULL;
 * The advisory lock above is already race-safe across processes without it.
 */
export async function generatePlannedWorkOrders() {
    const now = new Date();
    logger.info('Checking for planned work order generation');

    let createdCount = 0;
    const adminsByCompany = new Map<string, string[]>();

    // Keyset-paginated so memory is bounded by the batch size, not by the number of tenants.
    let cursor: string | undefined;
    for (;;) {
        const parts = await prisma.part.findMany({
            where: {
                OR: [
                    { nextMaintenanceDate: { not: null } },
                    { runningHoursEnabled: true, nextMaintenanceHours: { not: null } }
                ],
                ...schedulablePartWhere(now)
            },
            select: SCHEDULER_PART_SELECT,
            orderBy: { id: 'asc' },
            take: PART_SCAN_BATCH_SIZE,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {})
        });
        if (parts.length === 0) break;
        cursor = parts[parts.length - 1].id;

        await loadCompanyAdmins(parts.map(p => p.system.facility.companyId), adminsByCompany);

        for (const part of parts) {
            const workOrder = await generateForPart(part, now, adminsByCompany.get(part.system.facility.companyId) || []);
            if (workOrder) createdCount++;
        }

        if (parts.length < PART_SCAN_BATCH_SIZE) break;
    }

    // Check for overdue work orders (only for active tenants), in keyset-paginated batches
    let overdueCount = 0;
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);

    let overdueCursor: string | undefined;
    for (;;) {
        const overdueWorkOrders = await prisma.workOrder.findMany({
            where: {
                status: { in: ['OPEN', 'IN_PROGRESS'] },
                deletedAt: null,
                assignedToId: { not: null },
                // A deleted or deactivated user gets no notices.
                assignedTo: { isActive: true, deletedAt: null },
                dueDate: { lt: now },
                company: {
                    isActive: true,
                    status: { not: 'suspended' }
                },
                // Work orders on an archived/deleted facility cannot be opened by anyone.
                OR: [
                    { facilityId: null },
                    { facility: { isActive: true, deletedAt: null } }
                ]
            },
            select: {
                id: true, workOrderNumber: true, title: true, companyId: true, assignedToId: true, facilityId: true,
                assignedTo: { select: { role: true, facilityAssignments: { select: { facilityId: true } } } },
            },
            orderBy: { id: 'asc' },
            take: PART_SCAN_BATCH_SIZE,
            ...(overdueCursor ? { cursor: { id: overdueCursor }, skip: 1 } : {})
        });
        if (overdueWorkOrders.length === 0) break;
        overdueCursor = overdueWorkOrders[overdueWorkOrders.length - 1].id;
        overdueCount += overdueWorkOrders.length;

        // Which overdue WOs already have today's notification, or an earlier one the assignee has not read yet
        // (a daily reminder on top of an unread one only piles up the bell).
        const existingNotifs = await prisma.notification.findMany({
            where: {
                type: 'WORK_ORDER_OVERDUE',
                OR: [{ createdAt: { gte: today } }, { isRead: false }],
                userId: { in: overdueWorkOrders.map(wo => wo.assignedToId!) }
            },
            select: { userId: true, metadata: true }
        });

        const alreadyNotified = new Set(
            existingNotifs
                .filter(n => n.metadata && typeof n.metadata === 'object' && 'workOrderId' in (n.metadata as any))
                .map(n => `${n.userId}:${(n.metadata as any).workOrderId}`)
        );

        // An assignee who lost the facility must not keep receiving its work order titles.
        const notificationsToCreate = overdueWorkOrders.filter(assigneeCanOpen)
            .filter(wo => !alreadyNotified.has(`${wo.assignedToId}:${wo.id}`))
            .map(wo => ({
                userId: wo.assignedToId!,
                type: 'WORK_ORDER_OVERDUE' as const,
                title: 'Work Order Overdue',
                message: `${wo.workOrderNumber} - ${wo.title}`,
                metadata: { workOrderId: wo.id, workOrderNumber: wo.workOrderNumber, i18nKey: 'notifications.events.workOrderOverdue' },
                companyId: wo.companyId
            }));

        if (notificationsToCreate.length > 0) {
            await prisma.notification.createMany({ data: notificationsToCreate });
        }
        if (overdueWorkOrders.length < PART_SCAN_BATCH_SIZE) break;
    }

    logger.info('Work order generation complete', { createdCount, overdueCount });
}

/**
 * Mirrors the work order list scope, role by role (routes/workOrders.ts, GET /; keep in sync):
 * admins see every order; a MANAGER only orders in an assigned facility; TECHNICIAN, VIEWER and
 * REQUESTER also their own facility-less orders (the user here is always the assignee).
 * The facility being live is already part of the overdue query.
 */
function assigneeCanOpen(wo: {
    facilityId: string | null;
    assignedTo: { role: UserRole; facilityAssignments: Array<{ facilityId: string }> } | null;
}): boolean {
    if (!wo.assignedTo) return false;
    const { role, facilityAssignments } = wo.assignedTo;
    if (isTenantAdmin(role)) return true;
    if (wo.facilityId === null) return role !== UserRole.MANAGER;
    return facilityAssignments.some((a) => a.facilityId === wo.facilityId);
}
