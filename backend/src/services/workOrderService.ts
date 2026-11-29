import crypto from 'crypto';
import { Prisma, WorkOrderStatus, WorkOrderType, WorkOrderPriority, UserRole } from '@prisma/client';
import { TenantPrismaClient } from '../config/tenantPrisma';
import { createNotification } from '../utils/notifications';
import { notifyMobileRecordChanged } from './mobileDeliveryNotifier';
import logger from '../config/logger';
import { resetDocumentMalwareScanData } from './documentMalwareScanService';
import { DOCUMENT_RAG_ERROR_CODES, DOCUMENT_RAG_STATUS } from './ai/documentRagIndexState';

// ─── Types ─────────────────────────────────────────────────────────────

export interface CreateWorkOrderInput {
    /** Optional caller-generated UUID for a durable idempotent command boundary. */
    id?: string;
    type?: WorkOrderType;
    priority?: WorkOrderPriority;
    title: string;
    description?: string;
    scheduledDate?: string;
    dueDate?: string;
    estimatedHours?: number;
    notes?: string;
    facilityId?: string;
    systemId?: string;
    partId?: string;
    assignedToId?: string;
    checklist?: { description: string }[];
    /** Web form choice; omitted keeps the historical DRAFT default for other API callers. */
    status?: 'DRAFT' | 'OPEN';
}

export interface UpdateWorkOrderInput {
    type?: WorkOrderType;
    priority?: WorkOrderPriority;
    title?: string;
    description?: string;
    scheduledDate?: string | null;
    dueDate?: string | null;
    estimatedHours?: number | null;
    notes?: string;
    facilityId?: string | null;
    systemId?: string | null;
    partId?: string | null;
    assignedToId?: string | null;
    version: number; // Required for optimistic locking
}

export interface CompleteWorkOrderInput {
    workDescription?: string;
    actualHours?: number;
    notes?: string;
    /** Counter at completion for a part with running-hours tracking; omitted keeps the current counter. */
    runningHoursReading?: number;
    version: number;
}

export class OptimisticLockError extends Error {
    constructor(message = 'Record was modified by another user. Please refresh and try again.') {
        super(message);
        this.name = 'OptimisticLockError';
    }
}

export class InvalidStatusTransitionError extends Error {
    constructor(from: string, to: string) {
        super(`Cannot transition from ${from} to ${to}`);
        this.name = 'InvalidStatusTransitionError';
    }
}

export class BusinessRuleError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'BusinessRuleError';
    }
}

export class WorkOrderCompletionRequiredError extends BusinessRuleError {
    readonly code = 'WORK_ORDER_COMPLETION_REQUIRED';

    constructor(message = 'Use the completion workflow to complete a work order') {
        super(message);
        this.name = 'WorkOrderCompletionRequiredError';
    }
}

export class WorkOrderAuthorizationError extends BusinessRuleError {
    readonly code: string;

    constructor(message = 'Work order completion access denied', code = 'WORK_ORDER_FORBIDDEN') {
        super(message);
        this.name = 'WorkOrderAuthorizationError';
        this.code = code;
    }
}

export class WorkOrderMaterialsNotReturnedError extends BusinessRuleError {
    readonly code = 'WORK_ORDER_MATERIALS_NOT_RETURNED';

    constructor(message = 'Materials are recorded as used on this work order, so it cannot be deleted. Keep it (cancel it if the job is not going ahead) and return any unused materials') {
        super(message);
        this.name = 'WorkOrderMaterialsNotReturnedError';
    }
}

/** "Take this job": the order is no longer an unassigned open one (someone took it, or it moved on). */
export class WorkOrderClaimError extends BusinessRuleError {
    constructor(
        readonly code: 'WORK_ORDER_ALREADY_TAKEN' | 'WORK_ORDER_NOT_CLAIMABLE',
        message = code === 'WORK_ORDER_ALREADY_TAKEN'
            ? 'Someone else has already taken this work order'
            : 'Only an open, unassigned work order can be taken',
    ) {
        super(message);
        this.name = 'WorkOrderClaimError';
    }
}

/**
 * The scheduler treats any PLANNED order on a part as covering that part. Clearing the part, or
 * changing the type away from PLANNED, would make the next run create a duplicate for it.
 */
export class WorkOrderPlannedEquipmentLockedError extends BusinessRuleError {
    readonly code = 'WORK_ORDER_PLANNED_EQUIPMENT_LOCKED';

    constructor(message = 'A planned maintenance work order with a part must keep a part and stay planned') {
        super(message);
        this.name = 'WorkOrderPlannedEquipmentLockedError';
    }
}

type WorkOrderActor = { id: string; companyId: string; role: UserRole };
type WorkOrderRankActor = { rank?: { permissions?: string[] | null } | null };
type WorkOrderExecutionActor = Pick<WorkOrderActor, 'id' | 'companyId'> &
    Partial<Pick<WorkOrderActor, 'role'>> & WorkOrderRankActor;
type WorkOrderTransactionClient = Omit<
    TenantPrismaClient,
    '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'
>;

const isAdminRole = (role: UserRole): boolean =>
    role === UserRole.SUPER_ADMIN || role === UserRole.ADMIN;

/** Admins and ranks with WORK_ORDER_MANAGE act on every order in their scope (the web UI's canManage). */
function canManageWorkOrders(user: Partial<Pick<WorkOrderActor, 'role'>> & WorkOrderRankActor): boolean {
    return (user.role !== undefined && isAdminRole(user.role))
        || Boolean(user.rank?.permissions?.includes('WORK_ORDER_MANAGE'));
}

/** Start, pause, resume, complete and checklist changes: the assignee or a work-order manager. */
function assertMayExecuteWorkOrder(
    user: Pick<WorkOrderActor, 'id'> & Partial<Pick<WorkOrderActor, 'role'>> & WorkOrderRankActor,
    workOrder: { assignedToId: string | null },
): void {
    if (!canManageWorkOrders(user) && workOrder.assignedToId !== user.id) {
        throw new WorkOrderAuthorizationError(
            'Only the assignee or a work-order manager may carry out this work order',
            'WORK_ORDER_EXECUTION_FORBIDDEN',
        );
    }
}

const WORK_EXECUTION_ROLES = new Set<UserRole>([
    UserRole.TECHNICIAN,
    UserRole.MANAGER,
    UserRole.ADMIN,
    UserRole.SUPER_ADMIN,
]);

async function lockAuthorizedWorkOrderExecution(
    tx: WorkOrderTransactionClient,
    id: string,
    user: WorkOrderExecutionActor,
) {
    // This first read is an untrusted routing hint only. It lets every work-
    // execution command acquire authority locks in the same order as mobile
    // review before either path takes the shared execution advisory or the
    // work-order row lock. The locked row is revalidated below.
    const scopeHint = await tx.workOrder.findFirst({
        where: { id, companyId: user.companyId },
        select: { id: true, facilityId: true },
    });
    if (!scopeHint) throw new BusinessRuleError('Work order not found');

    const lockedUsers = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id"
        FROM "users"
        WHERE "id" = ${user.id}
          AND "companyId" = ${user.companyId}
        FOR UPDATE
    `;
    if (!Array.isArray(lockedUsers)
        || lockedUsers.length !== 1
        || lockedUsers[0]?.id !== user.id) {
        throw new WorkOrderAuthorizationError();
    }
    const liveActor = await tx.user.findFirst({
        where: {
            id: user.id,
            companyId: user.companyId,
            status: 'APPROVED',
            isActive: true,
            deletedAt: null,
        },
        select: { id: true, name: true, role: true },
    });
    if (!liveActor || !WORK_EXECUTION_ROLES.has(liveActor.role)) {
        throw new WorkOrderAuthorizationError();
    }

    if (scopeHint.facilityId) {
        const lockedFacilities = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id"
            FROM "facilities"
            WHERE "id" = ${scopeHint.facilityId}
              AND "companyId" = ${user.companyId}
            FOR UPDATE
        `;
        if (!Array.isArray(lockedFacilities)
            || lockedFacilities.length !== 1
            || lockedFacilities[0]?.id !== scopeHint.facilityId) {
            throw new WorkOrderAuthorizationError();
        }
        const liveFacility = await tx.facility.findFirst({
            where: {
                id: scopeHint.facilityId,
                companyId: user.companyId,
                isActive: true,
                deletedAt: null,
            },
            select: { id: true },
        });
        if (!liveFacility) throw new WorkOrderAuthorizationError();
    }

    if (!isAdminRole(liveActor.role)) {
        if (!scopeHint.facilityId) throw new WorkOrderAuthorizationError();
        const lockedAssignments = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id"
            FROM "facility_assignments"
            WHERE "companyId" = ${user.companyId}
              AND "facilityId" = ${scopeHint.facilityId}
              AND "userId" = ${user.id}
            FOR UPDATE
        `;
        if (!Array.isArray(lockedAssignments)
            || lockedAssignments.length !== 1
            || typeof lockedAssignments[0]?.id !== 'string') {
            throw new WorkOrderAuthorizationError();
        }
        const liveAssignment = await tx.facilityAssignment.findFirst({
            where: {
                companyId: user.companyId,
                facilityId: scopeHint.facilityId,
                userId: user.id,
            },
            select: { id: true },
        });
        if (!liveAssignment) throw new WorkOrderAuthorizationError();
    }

    await tx.$queryRaw`
        SELECT pg_advisory_xact_lock(
            hashtextextended(${user.companyId} || ':work-execution:' || ${id}, 0)
        )::text AS "lock"
    `;
    const lockedRows = await tx.$queryRaw<Array<{
        id: string;
        companyId: string;
        facilityId: string | null;
        deletedAt: Date | null;
        version: number;
        status: WorkOrderStatus;
        assignedToId: string | null;
    }>>`
        SELECT "id", "companyId", "facilityId", "deletedAt", "version", "status", "assignedToId"
        FROM "work_orders"
        WHERE "id" = ${id}
          AND "companyId" = ${user.companyId}
        FOR UPDATE
    `;
    const locked = Array.isArray(lockedRows) && lockedRows.length === 1 ? lockedRows[0] : null;
    if (!locked || locked.id !== id || locked.companyId !== user.companyId || locked.deletedAt !== null) {
        throw new BusinessRuleError('Work order not found');
    }
    if (locked.facilityId !== scopeHint.facilityId) throw new WorkOrderAuthorizationError();
    if (!Number.isInteger(locked.version)
        || !(Object.values(WorkOrderStatus) as unknown[]).includes(locked.status)
        || (locked.assignedToId !== null && typeof locked.assignedToId !== 'string')) {
        throw new OptimisticLockError();
    }

    const liveWorkOrder = await tx.workOrder.findFirst({
        where: {
            id,
            companyId: user.companyId,
            facilityId: scopeHint.facilityId,
            deletedAt: null,
        },
        include: { part: true, checklist: true },
    });
    if (!liveWorkOrder) throw new BusinessRuleError('Work order not found');
    if (liveWorkOrder.companyId !== locked.companyId
        || liveWorkOrder.facilityId !== locked.facilityId
        || liveWorkOrder.deletedAt !== null
        || liveWorkOrder.version !== locked.version
        || liveWorkOrder.status !== locked.status
        || liveWorkOrder.assignedToId !== locked.assignedToId) {
        throw new OptimisticLockError();
    }

    return { liveWorkOrder, liveActor };
}

/**
 * Delete never moves stock and must not hide consumption: an order with used material stays.
 * Unused parts go back through the explicit, versioned "return material" command (also allowed
 * on cancelled orders). Call after the work-order row is claimed (locked) so a concurrent
 * consume either committed first or waits and then sees the new state.
 */
export async function assertNoUnreturnedMaterials(tx: WorkOrderTransactionClient, workOrderId: string): Promise<void> {
    const lines = await tx.workOrderMaterialLine.findMany({
        where: { workOrderId },
        select: { issuedQuantity: true, returnedQuantity: true },
    });
    if (lines.some((line) => line.issuedQuantity.greaterThan(line.returnedQuantity))) {
        throw new WorkOrderMaterialsNotReturnedError();
    }
}

function assertChecklistMutable(status: WorkOrderStatus): void {
    if (status === WorkOrderStatus.COMPLETED || status === WorkOrderStatus.CANCELLED) {
        throw new BusinessRuleError('Cannot modify checklist on completed or cancelled work order');
    }
}

/**
 * Validate both authorization and referential consistency for client-supplied
 * work-order relations. Tenant scoping alone is insufficient: a non-admin who
 * learns another facility UUID must never be able to create/move work there.
 */
async function validateWorkOrderRelations(
    db: TenantPrismaClient,
    input: Pick<CreateWorkOrderInput, 'facilityId' | 'systemId' | 'partId' | 'assignedToId'>,
    user: WorkOrderActor
): Promise<void> {
    const facilityId = input.facilityId || null;

    if (!facilityId && !isAdminRole(user.role)) {
        throw new BusinessRuleError('Facility access denied');
    }
    if (input.assignedToId && !facilityId) {
        throw new BusinessRuleError('Select a facility before assigning a technician');
    }

    if (facilityId) {
        const facility = await db.facility.findFirst({
            where: { id: facilityId, deletedAt: null },
            select: { id: true }
        });
        if (!facility) throw new BusinessRuleError('Facility not found');

        if (!isAdminRole(user.role)) {
            const assignment = await db.facilityAssignment.findFirst({
                where: { userId: user.id, facilityId },
                select: { id: true }
            });
            if (!assignment) throw new BusinessRuleError('Facility access denied');
        }
    }

    if (input.systemId) {
        const system = await db.system.findFirst({
            where: { id: input.systemId, deletedAt: null },
            select: { facilityId: true }
        });
        if (!system) throw new BusinessRuleError('System not found');
        if (!facilityId || system.facilityId !== facilityId) {
            throw new BusinessRuleError('System must belong to the selected facility');
        }
    }

    if (input.partId) {
        const part = await db.part.findFirst({
            where: { id: input.partId, deletedAt: null },
            select: { systemId: true, system: { select: { facilityId: true } } }
        });
        if (!part) throw new BusinessRuleError('Part not found');
        if (!facilityId || part.system.facilityId !== facilityId) {
            throw new BusinessRuleError('Part must belong to the selected facility');
        }
        if (input.systemId && part.systemId !== input.systemId) {
            throw new BusinessRuleError('Part must belong to the selected system');
        }
    }

    if (input.assignedToId) {
        const assignee = await db.user.findFirst({
            where: {
                id: input.assignedToId,
                role: UserRole.TECHNICIAN,
                deletedAt: null,
                isActive: true,
                facilityAssignments: {
                    some: { facilityId: facilityId!, companyId: user.companyId }
                }
            },
            select: { id: true }
        });
        if (!assignee) {
            throw new BusinessRuleError('Assignee must be active and assigned to the selected facility');
        }
    }
}

// ─── Status Transition Matrix ──────────────────────────────────────────

const VALID_TRANSITIONS: Record<string, string[]> = {
    'DRAFT': ['OPEN', 'CANCELLED'],
    'OPEN': ['IN_PROGRESS', 'CANCELLED'],
    'IN_PROGRESS': ['COMPLETED', 'OPEN', 'CANCELLED'],
    'COMPLETED': [],
    'CANCELLED': ['DRAFT']
};

// ─── Standard include for work order responses ─────────────────────────

const WO_INCLUDE = {
    facility: { select: { id: true, name: true } },
    system: { select: { id: true, name: true } },
    part: { select: { id: true, name: true } },
    assignedTo: { select: { id: true, name: true } },
    createdBy: { select: { id: true, name: true } },
    completedBy: { select: { id: true, name: true } },
    maintenanceRecord: true,
    checklist: { orderBy: { sortOrder: 'asc' as const } }
};

// ─── Service ───────────────────────────────────────────────────────────

/**
 * Generate a non-sequential work order number for a company.
 *
 * SECURITY: a sequential `WO-2026-0042` pattern lets a competitor or an
 * unauthenticated visitor estimate a tenant's monthly volume just by polling
 * for the highest-numbered WO they can access. We keep the year segment
 * (so users still get rough chronology in the UI) but the trailing 6 chars
 * are random uppercase hex (16,777,216 possibilities per year), which is
 * unguessable in practice.
 *
 * Caller pattern: catch P2002 (unique constraint) and retry — collision odds
 * are ~1 in 16 M per call, so a single retry is more than enough.
 */
export async function generateWorkOrderNumber(
    _db: any,
    _companyId?: string
): Promise<string> {
    const year = new Date().getFullYear();
    // 3 random bytes → 6 hex chars, ~16.7M possibilities/year per tenant
    const random = crypto.randomBytes(3).toString('hex').toUpperCase();
    return `WO-${year}-${random}`;
}

/** True for a P2002 on the (workOrderNumber, companyId) unique, i.e. a random-number collision. */
export function isWorkOrderNumberCollision(error: unknown): boolean {
    const candidate = error as { code?: unknown; meta?: { target?: unknown } } | null;
    if (candidate?.code !== 'P2002') return false;
    const target = candidate.meta?.target;
    return (Array.isArray(target) ? target.map(String).join(',') : String(target ?? '')).includes('workOrderNumber');
}

/**
 * Run `attempt` with a fresh random work-order number, retrying on a number collision
 * (the "caller catches P2002 and retries" contract documented on generateWorkOrderNumber).
 * `attempt` must be safe to re-run, i.e. a failed attempt left no committed state.
 */
export async function retryOnWorkOrderNumberCollision<T>(
    attempt: (workOrderNumber: string) => Promise<T>,
    maxAttempts = 3,
): Promise<T> {
    for (let n = 1; ; n++) {
        try {
            return await attempt(await generateWorkOrderNumber(null));
        } catch (error) {
            if (n >= maxAttempts || !isWorkOrderNumberCollision(error)) throw error;
        }
    }
}

/**
 * Append a WorkOrderAudit row. Call it with the transaction client of the change it
 * records, after the change has been claimed, so history cannot diverge from state.
 */
async function recordWorkOrderAudit(
    tx: WorkOrderTransactionClient,
    entry: {
        workOrderId: string;
        companyId: string;
        action: 'STATUS_CHANGE' | 'ASSIGNMENT';
        oldValue: string | null;
        newValue: string | null;
        actorId: string;
        actorName?: string | null;
        metadata?: Prisma.InputJsonValue;
    },
): Promise<void> {
    const actorName = entry.actorName
        ?? (await tx.user.findFirst({ where: { id: entry.actorId }, select: { name: true } }))?.name
        ?? null;
    await tx.workOrderAudit.create({
        data: {
            workOrderId: entry.workOrderId,
            companyId: entry.companyId,
            action: entry.action,
            oldValue: entry.oldValue,
            newValue: entry.newValue,
            changedById: entry.actorId,
            changedByNameSnapshot: actorName,
            ...(entry.metadata ? { metadata: entry.metadata } : {}),
        },
    });
}

/**
 * Create a new work order.
 */
export async function createWorkOrder(
    db: TenantPrismaClient,
    input: CreateWorkOrderInput,
    user: WorkOrderActor
) {
    if (input.status !== undefined && input.status !== 'DRAFT' && input.status !== 'OPEN') {
        throw new BusinessRuleError('status must be DRAFT or OPEN');
    }
    await validateWorkOrderRelations(db, input, user);

    // Snapshot lookups (fire before create)
    const [creatorUser, assignedUser, facilityRecord, partRecord] = await Promise.all([
        db.user.findFirst({ where: { id: user.id }, select: { name: true } }),
        input.assignedToId ? db.user.findFirst({ where: { id: input.assignedToId }, select: { name: true } }) : null,
        input.facilityId ? db.facility.findFirst({ where: { id: input.facilityId }, select: { name: true } }) : null,
        input.partId ? db.part.findFirst({ where: { id: input.partId }, select: { name: true } }) : null,
    ]);

    // V7.2 snapshot columns — Prisma client regenerated after migration is applied.
    const v72Snapshots: any = {
        facilityNameSnapshot: facilityRecord?.name ?? null,
        partNameSnapshot: partRecord?.name ?? null,
        assignedToNameSnapshot: assignedUser?.name ?? null,
        createdByNameSnapshot: creatorUser?.name ?? null,
    };

    const workOrder = await retryOnWorkOrderNumberCollision((workOrderNumber) => db.workOrder.create({
        data: {
            ...(input.id ? { id: input.id } : {}),
            workOrderNumber,
            type: input.type || 'PLANNED',
            priority: input.priority || 'MEDIUM',
            status: input.status ?? 'DRAFT',
            title: input.title,
            description: input.description,
            scheduledDate: input.scheduledDate ? new Date(input.scheduledDate) : null,
            dueDate: input.dueDate ? new Date(input.dueDate) : null,
            estimatedHours: input.estimatedHours ? parseFloat(String(input.estimatedHours)) : null,
            notes: input.notes,
            facilityId: input.facilityId || null,
            systemId: input.systemId || null,
            partId: input.partId || null,
            assignedToId: input.assignedToId || null,
            createdById: user.id,
            companyId: user.companyId,
            checklist: input.checklist && input.checklist.length > 0 ? {
                create: input.checklist.map((item, idx) => ({
                    description: item.description,
                    sortOrder: idx + 1,
                    companyId: user.companyId
                }))
            } : undefined,
            ...v72Snapshots
        },
        include: WO_INCLUDE
    }));

    // Notify assignee (fire-and-forget)
    if (input.assignedToId && input.assignedToId !== user.id) {
        sendNotificationSafe(
            input.assignedToId,
            'WORK_ORDER_ASSIGNED',
            'Work Order Assigned to You',
            `${workOrder.workOrderNumber} - ${input.title}`,
            { ...workOrderNotificationAction(workOrder), workOrderNumber: workOrder.workOrderNumber, i18nKey: WORK_ORDER_ASSIGNED_KEY },
            user.companyId
        );
    }

    return workOrder;
}

/**
 * Update a work order with optimistic locking.
 * @throws OptimisticLockError if version doesn't match
 * @throws BusinessRuleError if work order is COMPLETED or CANCELLED
 */
export async function updateWorkOrder(
    db: TenantPrismaClient,
    id: string,
    input: UpdateWorkOrderInput,
    user: WorkOrderActor,
    /** Set for a WORK_ORDER_CREATE-only editor: they may edit orders they created or are assigned. */
    options: { ownOnly?: boolean } = {},
) {
    const existing = await db.workOrder.findFirst({
        where: { id, deletedAt: null }
    });

    if (!existing) {
        throw new BusinessRuleError('Work order not found');
    }

    if (options.ownOnly && existing.createdById !== user.id && existing.assignedToId !== user.id) {
        throw new WorkOrderAuthorizationError(
            'Only its creator, its assignee or a work-order manager may edit this work order',
            'WORK_ORDER_EDIT_FORBIDDEN',
        );
    }

    if (['COMPLETED', 'CANCELLED'].includes(existing.status)) {
        throw new BusinessRuleError('Cannot edit completed or cancelled work order');
    }

    // Optimistic lock check
    if (input.version !== (existing as any).version) {
        throw new OptimisticLockError();
    }

    const changes = (value: string | null | undefined, current: string | null) => value !== undefined && (value || null) !== current;
    const facilityMoved = changes(input.facilityId, existing.facilityId);
    const systemChanged = changes(input.systemId, existing.systemId);
    const partChanged = changes(input.partId, existing.partId);
    const assigneeChanged = changes(input.assignedToId, existing.assignedToId);

    // Moving to another part or adding one is fine: the old part is regenerated only when it is due.
    if (existing.type === 'PLANNED' && existing.partId
        && ((input.partId !== undefined && !input.partId) || (input.type !== undefined && input.type !== 'PLANNED'))) {
        throw new WorkOrderPlannedEquipmentLockedError();
    }

    // Re-check only what this request changes (a moved facility re-checks everything that must
    // belong to it), so a since-deactivated assignee does not block an unrelated edit.
    const target = <K extends 'facilityId' | 'systemId' | 'partId' | 'assignedToId'>(key: K) =>
        (input[key] === undefined ? existing[key] : input[key]) || undefined;
    const equipmentChanged = facilityMoved || systemChanged || partChanged;
    await validateWorkOrderRelations(db, {
        facilityId: target('facilityId'),
        systemId: equipmentChanged ? target('systemId') : undefined,
        partId: equipmentChanged ? target('partId') : undefined,
        assignedToId: facilityMoved || assigneeChanged ? target('assignedToId') : undefined,
    }, user);

    const updateData: any = { version: { increment: 1 } };
    if (input.type !== undefined) updateData.type = input.type;
    if (input.priority !== undefined) updateData.priority = input.priority;
    if (input.title !== undefined) updateData.title = input.title;
    if (input.description !== undefined) updateData.description = input.description;
    if (input.scheduledDate !== undefined) updateData.scheduledDate = input.scheduledDate ? new Date(input.scheduledDate) : null;
    if (input.dueDate !== undefined) updateData.dueDate = input.dueDate ? new Date(input.dueDate) : null;
    if (input.estimatedHours !== undefined) updateData.estimatedHours = input.estimatedHours ? parseFloat(String(input.estimatedHours)) : null;
    if (input.notes !== undefined) updateData.notes = input.notes;
    if (input.facilityId !== undefined) updateData.facilityId = input.facilityId || null;
    if (input.systemId !== undefined) updateData.systemId = input.systemId || null;
    if (input.partId !== undefined) updateData.partId = input.partId || null;

    let assignmentNotification: {
        recipientId: string;
        message: string;
    } | null = null;

    // Handle assignee change and prepare the notification for post-commit delivery.
    if (input.assignedToId !== undefined && input.assignedToId !== existing.assignedToId) {
        updateData.assignedToId = input.assignedToId || null;
        if (input.assignedToId) {
            const assignee = await db.user.findFirst({ where: { id: input.assignedToId }, select: { name: true } });
            updateData.assignedToNameSnapshot = assignee?.name ?? null;
            if (input.assignedToId !== user.id) {
                assignmentNotification = {
                    recipientId: input.assignedToId,
                    message: `${existing.workOrderNumber} - ${input.title || existing.title}`,
                };
            }
        } else {
            updateData.assignedToNameSnapshot = null;
        }
    }

    const targetFacilityId = input.facilityId === undefined
        ? existing.facilityId
        : input.facilityId || null;
    const facilityChanged = targetFacilityId !== existing.facilityId;

    const updated = await db.$transaction(async (tx) => {
        if (facilityChanged) {
            // Match the document worker's lock order: document rows first, then
            // the work-order update. Any in-flight embedding commit either
            // finishes before this move (and is re-scoped below) or reloads B.
            await tx.$queryRaw(Prisma.sql`
                SELECT "id" FROM "documents"
                WHERE "workOrderId" = ${id} AND "companyId" = ${user.companyId}
                ORDER BY "id"
                FOR UPDATE
            `);
        }
        const claimed = await tx.workOrder.updateMany({
            where: {
                id,
                companyId: user.companyId,
                deletedAt: null,
                status: existing.status,
                version: input.version,
            },
            data: updateData,
        });
        if (claimed.count !== 1) {
            throw new OptimisticLockError();
        }

        if (updateData.assignedToId !== undefined) {
            await recordWorkOrderAudit(tx, {
                workOrderId: id,
                companyId: user.companyId,
                action: 'ASSIGNMENT',
                oldValue: existing.assignedToId,
                newValue: updateData.assignedToId,
                actorId: user.id,
                metadata: { fromName: existing.assignedToNameSnapshot ?? null, toName: updateData.assignedToNameSnapshot ?? null },
            });
        }

        if (facilityChanged) {
            const linkedDocuments = await tx.document.findMany({
                where: { workOrderId: id },
                select: {
                    id: true,
                    facilityId: true,
                    systemId: true,
                    partId: true,
                    maintenanceRecordId: true,
                },
            });
            const unambiguousIds = linkedDocuments
                .filter((document) => !document.facilityId
                    && !document.systemId
                    && !document.partId
                    && !document.maintenanceRecordId)
                .map((document) => document.id);
            const ambiguousIds = linkedDocuments
                .filter((document) => !unambiguousIds.includes(document.id))
                .map((document) => document.id);

            if (unambiguousIds.length > 0) {
                await tx.document.updateMany({
                    where: { companyId: user.companyId, id: { in: unambiguousIds } },
                    data: {
                        ...resetDocumentMalwareScanData(targetFacilityId),
                        ragStatus: DOCUMENT_RAG_STATUS.NOT_INDEXED,
                        ragLastAttemptErrorCode: targetFacilityId
                            ? DOCUMENT_RAG_ERROR_CODES.MALWARE_SCAN_REQUIRED
                            : DOCUMENT_RAG_ERROR_CODES.FACILITY_REQUIRED,
                        ragAttemptToken: null,
                        ragChunkCount: 0,
                        ragPageCount: null,
                        ragQueuedAt: null,
                        ragStartedAt: null,
                        ragIndexedAt: null,
                    },
                });
            }
            if (ambiguousIds.length > 0) {
                await tx.document.updateMany({
                    where: { companyId: user.companyId, id: { in: ambiguousIds } },
                    data: {
                        ...resetDocumentMalwareScanData(null),
                        ragStatus: DOCUMENT_RAG_STATUS.NOT_INDEXED,
                        ragLastAttemptErrorCode: DOCUMENT_RAG_ERROR_CODES.FACILITY_REQUIRED,
                        ragAttemptToken: null,
                        ragChunkCount: 0,
                        ragPageCount: null,
                        ragQueuedAt: null,
                        ragStartedAt: null,
                        ragIndexedAt: null,
                    },
                });
            }

            const quarantineIds = linkedDocuments.map((document) => document.id);
            if (quarantineIds.length > 0) {
                await tx.documentEmbedding.deleteMany({
                    where: {
                        companyId: user.companyId,
                        documentId: { in: quarantineIds },
                    },
                });
            }
        }

        const workOrder = await tx.workOrder.findFirst({
            where: { id },
            include: WO_INCLUDE,
        });
        if (!workOrder) {
            throw new OptimisticLockError();
        }

        return workOrder;
    });

    notifyPreviousAssignee(existing, input.assignedToId, user);

    if (assignmentNotification) {
        sendNotificationSafe(
            assignmentNotification.recipientId,
            'WORK_ORDER_ASSIGNED',
            'Work Order Assigned to You',
            assignmentNotification.message,
            { ...workOrderNotificationAction(existing), workOrderNumber: existing.workOrderNumber, i18nKey: WORK_ORDER_ASSIGNED_KEY },
            user.companyId
        );
    }

    return updated;
}

/**
 * Change work order status with transition validation and optimistic locking.
 * @throws InvalidStatusTransitionError if transition is not allowed
 * @throws OptimisticLockError if version doesn't match
 */
export async function changeWorkOrderStatus(
    db: TenantPrismaClient,
    id: string,
    newStatus: WorkOrderStatus,
    expectedVersion: number,
    user: WorkOrderExecutionActor
) {
    if (newStatus === 'COMPLETED') {
        throw new WorkOrderCompletionRequiredError();
    }
    const existing = await db.workOrder.findFirst({
        where: { id, deletedAt: null },
        include: { part: true }
    });

    if (!existing) {
        throw new BusinessRuleError('Work order not found');
    }

    // Decided on the snapshot the claim below is bound to (same status and version).
    if (newStatus === 'CANCELLED' || existing.status === 'CANCELLED') {
        // A creator may still withdraw their own draft (same edit rule as opening it); any other cancel is a manager's.
        const ownDraft = newStatus === 'CANCELLED' && existing.status === 'DRAFT'
            && existing.createdById === user.id && user.rank?.permissions?.includes('WORK_ORDER_CREATE');
        if (!canManageWorkOrders(user) && !ownDraft) {
            throw new WorkOrderAuthorizationError(
                'Only a work-order manager may cancel or reopen a work order',
                'WORK_ORDER_CANCEL_FORBIDDEN',
            );
        }
    } else if (!(existing.status === 'DRAFT' && newStatus === 'OPEN'
        && existing.createdById === user.id && user.rank?.permissions?.includes('WORK_ORDER_CREATE'))) {
        // Opening one's own draft follows the edit rule; everything else is carrying out the work.
        assertMayExecuteWorkOrder(user, existing);
    }

    // Version check
    if (expectedVersion !== (existing as any).version) {
        throw new OptimisticLockError();
    }

    // Transition validation
    if (!VALID_TRANSITIONS[existing.status]?.includes(newStatus)) {
        throw new InvalidStatusTransitionError(existing.status, newStatus);
    }

    const updateData: any = {
        status: newStatus,
        version: { increment: 1 }
    };

    const updated = await db.$transaction(async (tx: any) => {
        const claimed = await tx.workOrder.updateMany({
            where: {
                id,
                companyId: user.companyId,
                deletedAt: null,
                status: existing.status,
                version: expectedVersion,
            },
            data: updateData,
        });
        if (claimed.count !== 1) {
            throw new OptimisticLockError();
        }

        await recordWorkOrderAudit(tx, {
            workOrderId: id,
            companyId: user.companyId,
            action: 'STATUS_CHANGE',
            oldValue: existing.status,
            newValue: newStatus,
            actorId: user.id,
        });

        const workOrder = await tx.workOrder.findFirst({
            where: { id },
            include: WO_INCLUDE,
        });
        if (!workOrder) {
            throw new OptimisticLockError();
        }
        return workOrder;
    });

    notifyMobileRecordChanged({
        companyId: user.companyId,
        facilityId: updated.facilityId,
        workOrderId: updated.id,
        userIds: [updated.assignedToId, updated.createdById],
        actorId: user.id,
    });

    return updated;
}

/**
 * The counter at completion for a part with running-hours tracking (null otherwise): the value
 * the technician entered or, when omitted, the current counter. It may not be below the counter;
 * a higher value is recorded as a reading with the same forward-only compare-and-set as
 * POST /parts/:partId/running-hours. Approval then sets last maintenance and the next due point.
 */
async function recordCompletionCounter(
    tx: WorkOrderTransactionClient,
    part: { id: string; runningHoursEnabled: boolean; currentRunningHours: number } | null | undefined,
    entered: number | undefined,
    user: WorkOrderExecutionActor,
    actorName: string | null,
): Promise<number | null> {
    if (!part?.runningHoursEnabled) return null;
    const reading = entered ?? part.currentRunningHours;
    if (!Number.isFinite(reading) || reading < part.currentRunningHours) {
        throw new BusinessRuleError(
            `Cannot record a running-hours reading (${reading}) below the current counter (${part.currentRunningHours})`
        );
    }
    if (reading === part.currentRunningHours) return reading;
    const advanced = await tx.part.updateMany({
        where: { id: part.id, companyId: user.companyId, currentRunningHours: { lte: reading } },
        data: { currentRunningHours: reading },
    });
    // A larger reading committed meanwhile: the counter the dialog showed is stale.
    if (advanced.count !== 1) throw new OptimisticLockError();
    await tx.runningHoursLog.create({
        data: {
            reading,
            notes: null,
            partId: part.id,
            recordedById: user.id,
            recordedByNameSnapshot: actorName,
            companyId: user.companyId,
        },
    });
    return reading;
}

/**
 * Complete a work order and optionally create a linked maintenance record.
 * This is an atomic operation — both the work order update and 
 * maintenance record creation happen in a single transaction.
 * 
 * @throws BusinessRuleError if not in IN_PROGRESS state
 * @throws OptimisticLockError if version doesn't match
 */
export async function completeWorkOrder(
    db: TenantPrismaClient,
    id: string,
    input: CompleteWorkOrderInput,
    user: WorkOrderExecutionActor
) {
    const existing = await db.workOrder.findFirst({
        where: { id, deletedAt: null },
        include: { part: true, checklist: true }
    });

    if (!existing) {
        throw new BusinessRuleError('Work order not found');
    }

    if (existing.status !== 'IN_PROGRESS') {
        throw new BusinessRuleError('Work order must be IN_PROGRESS to complete');
    }

    if (input.version !== (existing as any).version) {
        throw new OptimisticLockError();
    }

    // Atomic transaction: completion validation + maintenance record + work order update.
    const result = await db.$transaction(async (tx: any) => {
        const { liveWorkOrder, liveActor } = await lockAuthorizedWorkOrderExecution(tx, id, user);
        assertMayExecuteWorkOrder({ ...user, role: liveActor.role }, liveWorkOrder);

        if (liveWorkOrder.version !== input.version) throw new OptimisticLockError();
        if (liveWorkOrder.status !== 'IN_PROGRESS') {
            throw new BusinessRuleError('Work order must be IN_PROGRESS to complete');
        }
        if ((liveWorkOrder.checklist ?? []).some((item: { isCompleted: boolean }) => !item.isCompleted)) {
            throw new WorkOrderCompletionRequiredError(
                'Complete every checklist item before completing the work order'
            );
        }
        const activeTimer = await tx.timeEntry.findFirst({
            where: { workOrderId: id, companyId: user.companyId, endTime: null },
            select: { id: true },
        });
        if (activeTimer) {
            throw new WorkOrderCompletionRequiredError(
                'Stop every active timer before completing the work order'
            );
        }

        let maintenanceRecordId: string | null = null;

        // Create maintenance record if part is linked
        if (liveWorkOrder.partId) {
            const runningHoursReading = await recordCompletionCounter(
                tx, liveWorkOrder.part, input.runningHoursReading, user, liveActor.name,
            );
            const record = await tx.maintenanceRecord.create({
                data: {
                    partId: liveWorkOrder.partId,
                    performedDate: new Date(),
                    workDescription: input.workDescription || liveWorkOrder.title,
                    notes: input.notes || liveWorkOrder.description,
                    runningHoursReading,
                    performedById: user.id,
                    performedByNameSnapshot: liveActor.name,
                    status: 'PENDING',
                    companyId: user.companyId
                }
            });
            maintenanceRecordId = record.id;
        }

        // Snapshot of completor
        // Claim exactly the version and status that were validated above.
        // A loser throws so its just-created maintenance record is rolled back.
        const claimed = await tx.workOrder.updateMany({
            where: {
                id,
                companyId: user.companyId,
                deletedAt: null,
                status: 'IN_PROGRESS',
                version: input.version,
            },
            data: {
                status: 'COMPLETED',
                completedDate: new Date(),
                completedById: user.id,
                completedByNameSnapshot: liveActor.name,
                actualHours: input.actualHours ? parseFloat(String(input.actualHours)) : null,
                notes: input.notes || liveWorkOrder.notes,
                maintenanceRecordId,
                version: { increment: 1 }
            }
        });
        if (claimed.count !== 1) {
            throw new OptimisticLockError();
        }

        await recordWorkOrderAudit(tx, {
            workOrderId: id,
            companyId: user.companyId,
            action: 'STATUS_CHANGE',
            oldValue: 'IN_PROGRESS',
            newValue: 'COMPLETED',
            actorId: user.id,
            actorName: liveActor.name,
            metadata: { maintenanceRecordId },
        });

        const updated = await tx.workOrder.findFirst({
            where: { id },
            include: WO_INCLUDE
        });
        if (!updated) {
            throw new OptimisticLockError();
        }

        return updated;
    });

    // Notify creator (fire-and-forget, outside transaction)
    if (existing.createdById && existing.createdById !== user.id) {
        sendNotificationSafe(
            existing.createdById,
            'WORK_ORDER_COMPLETED',
            'Work Order Completed',
            `${existing.workOrderNumber} - ${existing.title}`,
            { ...workOrderNotificationAction(existing), i18nKey: 'notifications.events.workOrderCompleted' },
            user.companyId
        );
    }

    // The creator is covered above; the assignee also needs their inbox refreshed.
    notifyMobileRecordChanged({
        companyId: user.companyId,
        facilityId: existing.facilityId,
        workOrderId: existing.id,
        userIds: [existing.assignedToId],
        actorId: user.id,
    });

    return result;
}

export async function addWorkOrderChecklistItem(
    db: TenantPrismaClient,
    workOrderId: string,
    description: string,
    user: WorkOrderExecutionActor,
) {
    return db.$transaction(async (tx) => {
        const { liveWorkOrder, liveActor } = await lockAuthorizedWorkOrderExecution(tx, workOrderId, user);
        assertMayExecuteWorkOrder({ ...user, role: liveActor.role }, liveWorkOrder);
        assertChecklistMutable(liveWorkOrder.status);
        const maxSort = await tx.workOrderChecklist.findFirst({
            where: { workOrderId },
            orderBy: { sortOrder: 'desc' },
            select: { sortOrder: true },
        });
        return tx.workOrderChecklist.create({
            data: {
                description,
                sortOrder: (maxSort?.sortOrder || 0) + 1,
                workOrderId,
                companyId: user.companyId,
            },
        });
    });
}

export async function toggleWorkOrderChecklistItem(
    db: TenantPrismaClient,
    workOrderId: string,
    checklistId: string,
    user: WorkOrderExecutionActor,
) {
    return db.$transaction(async (tx) => {
        const { liveWorkOrder, liveActor } = await lockAuthorizedWorkOrderExecution(tx, workOrderId, user);
        assertMayExecuteWorkOrder({ ...user, role: liveActor.role }, liveWorkOrder);
        assertChecklistMutable(liveWorkOrder.status);
        const item = await tx.workOrderChecklist.findFirst({
            where: { id: checklistId, workOrderId },
        });
        if (!item) throw new BusinessRuleError('Checklist item not found');
        return tx.workOrderChecklist.update({
            where: { id: checklistId },
            data: {
                isCompleted: !item.isCompleted,
                completedById: !item.isCompleted ? user.id : null,
                completedByNameSnapshot: !item.isCompleted ? liveActor.name : null,
                completedAt: !item.isCompleted ? new Date() : null,
            },
            include: { completedBy: { select: { id: true, name: true } } },
        });
    });
}

export async function deleteWorkOrderChecklistItem(
    db: TenantPrismaClient,
    workOrderId: string,
    checklistId: string,
    user: WorkOrderExecutionActor,
) {
    return db.$transaction(async (tx) => {
        const { liveWorkOrder, liveActor } = await lockAuthorizedWorkOrderExecution(tx, workOrderId, user);
        assertMayExecuteWorkOrder({ ...user, role: liveActor.role }, liveWorkOrder);
        assertChecklistMutable(liveWorkOrder.status);
        const deleted = await tx.workOrderChecklist.deleteMany({
            where: { id: checklistId, workOrderId },
        });
        if (deleted.count === 0) throw new BusinessRuleError('Checklist item not found');
        return deleted;
    });
}

/**
 * Assign a work order to a user. Auto-promotes DRAFT → OPEN.
 * @throws OptimisticLockError if version doesn't match
 */
export async function assignWorkOrder(
    db: TenantPrismaClient,
    id: string,
    assignedToId: string | null,
    expectedVersion: number,
    user: { id: string; companyId: string },
    /** A technician without WORK_ORDER_MANAGE taking an unassigned OPEN order for themselves. */
    options: { selfClaim?: boolean } = {},
) {
    const existing = await db.workOrder.findFirst({
        where: { id, deletedAt: null }
    });

    if (!existing) {
        throw new BusinessRuleError('Work order not found');
    }

    if (options.selfClaim) {
        if (existing.assignedToId) throw new WorkOrderClaimError('WORK_ORDER_ALREADY_TAKEN');
        if (existing.status !== 'OPEN') throw new WorkOrderClaimError('WORK_ORDER_NOT_CLAIMABLE');
    }

    if (['COMPLETED', 'CANCELLED'].includes(existing.status)) {
        throw new BusinessRuleError('Cannot assign completed or cancelled work order');
    }

    if (expectedVersion !== (existing as any).version) {
        throw new OptimisticLockError();
    }

    let assignedToNameSnapshot: string | null = null;
    if (assignedToId) {
        if (!existing.facilityId) {
            throw new BusinessRuleError('Select a facility before assigning a technician');
        }
        const assignee = await db.user.findFirst({
            where: {
                id: assignedToId,
                role: UserRole.TECHNICIAN,
                deletedAt: null,
                isActive: true,
                facilityAssignments: {
                    some: { facilityId: existing.facilityId, companyId: user.companyId }
                }
            },
            select: { name: true }
        });
        if (!assignee) {
            throw new BusinessRuleError('Assignee must be active and assigned to the work order facility');
        }
        assignedToNameSnapshot = assignee.name;
    }

    const updated = await db.$transaction(async (tx: any) => {
        const claimed = await tx.workOrder.updateMany({
            where: {
                id,
                companyId: user.companyId,
                deletedAt: null,
                status: existing.status,
                version: expectedVersion,
                ...(options.selfClaim ? { assignedToId: null } : {}),
            },
            data: {
                assignedToId: assignedToId || null,
                assignedToNameSnapshot,
                status: assignedToId && existing.status === 'DRAFT' ? 'OPEN' : existing.status,
                version: { increment: 1 }
            } as any
        });
        if (claimed.count !== 1) {
            throw options.selfClaim ? new WorkOrderClaimError('WORK_ORDER_ALREADY_TAKEN') : new OptimisticLockError();
        }

        await recordWorkOrderAudit(tx, {
            workOrderId: id,
            companyId: user.companyId,
            action: 'ASSIGNMENT',
            oldValue: existing.assignedToId,
            newValue: assignedToId || null,
            actorId: user.id,
            metadata: { fromName: existing.assignedToNameSnapshot ?? null, toName: assignedToNameSnapshot },
        });
        if (assignedToId && existing.status === 'DRAFT') {
            await recordWorkOrderAudit(tx, {
                workOrderId: id,
                companyId: user.companyId,
                action: 'STATUS_CHANGE',
                oldValue: 'DRAFT',
                newValue: 'OPEN',
                actorId: user.id,
            });
        }

        const workOrder = await tx.workOrder.findFirst({
            where: { id },
            include: WO_INCLUDE
        });
        if (!workOrder) {
            throw new OptimisticLockError();
        }
        return workOrder;
    });

    notifyPreviousAssignee(existing, assignedToId, user);

    if (assignedToId && assignedToId !== user.id) {
        sendNotificationSafe(
            assignedToId,
            'WORK_ORDER_ASSIGNED',
            'Work Order Assigned to You',
            `${existing.workOrderNumber} - ${existing.title}`,
            { ...workOrderNotificationAction(existing), workOrderNumber: existing.workOrderNumber, i18nKey: WORK_ORDER_ASSIGNED_KEY },
            user.companyId
        );
    }

    return updated;
}

/**
 * Get work order stats for dashboard.
 */
export async function getWorkOrderStats(db: TenantPrismaClient, facilityId?: string | string[]) {
    // v7.3 B3: optional facility scope — keeps the stat cards consistent with
    // the facility-filtered work order list on the frontend.
    // V7.5 M3: accepts an array so non-admins can be scoped to ALL their assigned
    // facilities (an empty array intentionally matches nothing → all-zero stats).
    const facilityScope = facilityId
        ? { facilityId: Array.isArray(facilityId) ? { in: facilityId } : facilityId }
        : {};
    const [draft, open, inProgress, completed, overdue] = await Promise.all([
        db.workOrder.count({ where: { status: 'DRAFT', deletedAt: null, ...facilityScope } }),
        // ON_HOLD is still open work; it is paused, so it never counts as overdue below.
        db.workOrder.count({ where: { status: { in: ['OPEN', 'ON_HOLD'] }, deletedAt: null, ...facilityScope } }),
        db.workOrder.count({ where: { status: 'IN_PROGRESS', deletedAt: null, ...facilityScope } }),
        db.workOrder.count({
            where: {
                status: 'COMPLETED',
                deletedAt: null,
                ...facilityScope,
                completedDate: { gte: new Date(new Date().setDate(new Date().getDate() - 30)) }
            }
        }),
        db.workOrder.count({
            where: {
                status: { in: ['OPEN', 'IN_PROGRESS'] },
                deletedAt: null,
                ...facilityScope,
                dueDate: { lt: new Date() }
            }
        })
    ]);

    return { draft, open, inProgress, completed, overdue };
}

// ─── Feature: Waiting Reason ──────────────────────────────────────────

/**
 * Set or clear the waiting reason on a work order.
 * - When waitReasonCode is provided: sets code + note, auto-sets waitingSince if first time
 * - When waitReasonCode is null/empty: clears all 3 fields
 * @throws BusinessRuleError if work order not found or is COMPLETED/CANCELLED
 */
export async function updateWaitingReason(
    db: TenantPrismaClient,
    id: string,
    input: { waitReasonCode?: string | null; waitReasonNote?: string | null; expectedVersion?: number },
    _user: { id: string; companyId: string }
) {
    const existing = await db.workOrder.findFirst({
        where: { id, deletedAt: null }
    });

    if (!existing) {
        throw new BusinessRuleError('Work order not found');
    }

    if (['COMPLETED', 'CANCELLED'].includes(existing.status)) {
        throw new BusinessRuleError('Cannot set waiting reason on completed or cancelled work order');
    }
    if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
        throw new OptimisticLockError();
    }

    const code = input.waitReasonCode?.trim() || null;
    const note = input.waitReasonNote?.trim() || null;

    let waitingSince: Date | null;
    if (code) {
        // Keep existing waitingSince if already set, otherwise set now
        waitingSince = existing.waitingSince || new Date();
    } else {
        // Clearing the wait reason
        waitingSince = null;
    }

    const updateData: Prisma.WorkOrderUpdateInput = {
        waitReasonCode: code,
        waitReasonNote: code ? note : null,
        waitingSince,
        version: { increment: 1 }
    };

    if (input.expectedVersion === undefined) {
        return db.workOrder.update({
            where: { id },
            data: updateData,
            include: WO_INCLUDE,
        });
    }

    const updatedCount = await db.workOrder.updateMany({
        where: {
            id,
            companyId: _user.companyId,
            deletedAt: null,
            version: existing.version,
        },
        data: updateData,
    });
    if (updatedCount.count !== 1) throw new OptimisticLockError();

    const updated = await db.workOrder.findFirst({ where: { id }, include: WO_INCLUDE });
    if (!updated) throw new OptimisticLockError();

    return updated;
}

// ─── Feature: Repeat Issue Alert ─────────────────────────────────────

/**
 * Check if there's a repeat issue for the same part within a time window.
 * Looks for CORRECTIVE or EMERGENCY work orders on the same part.
 */
export async function findRepeatIssueAlert(
    db: TenantPrismaClient,
    _companyId: string,
    partId: string,
    _title: string,
    windowDays: number = 90
): Promise<{ hasRepeat: boolean; count: number; lastSeenAt: Date | null }> {
    const windowStart = new Date();
    windowStart.setDate(windowStart.getDate() - windowDays);

    const repeatOrders = await db.workOrder.findMany({
        where: {
            partId,
            deletedAt: null,
            type: { in: ['CORRECTIVE', 'EMERGENCY'] },
            createdAt: { gte: windowStart }
        },
        select: { id: true, createdAt: true, title: true },
        orderBy: { createdAt: 'desc' }
    });

    const count = repeatOrders.length;
    const lastSeenAt = count > 0 ? repeatOrders[0].createdAt : null;

    return { hasRepeat: count > 0, count, lastSeenAt };
}

// ─── Feature: Technician Suggestions ─────────────────────────────────

interface TechnicianSuggestion {
    id: string;
    name: string;
    score: number;
    reasons: string[];
}

/**
 * Suggest best-fit technicians based on their work order history.
 * Scoring: +5 same part, +3 same system, +2 same facility, +1 per recent completion (max 5)
 */
export async function getTechnicianSuggestions(
    db: TenantPrismaClient,
    _companyId: string,
    params: {
        facilityId?: string;
        systemId?: string;
        partId?: string;
        limit?: number;
    }
): Promise<TechnicianSuggestion[]> {
    const limit = params.limit || 3;
    const ninetyDaysAgo = new Date();
    ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);

    // Only technicians assigned to the selected facility are eligible. The
    // create form always supplies facilityId; keeping the condition optional
    // preserves this service's use in non-assignment scoring contexts.
    const personnel = await db.user.findMany({
        where: {
            role: 'TECHNICIAN',
            isActive: true,
            deletedAt: null,
            ...(params.facilityId ? {
                facilityAssignments: { some: { facilityId: params.facilityId } }
            } : {})
        },
        select: { id: true, name: true }
    });

    if (personnel.length === 0) return [];

    // Get completed work orders for scoring (last 90 days)
    const completedOrders = await db.workOrder.findMany({
        where: {
            status: 'COMPLETED',
            deletedAt: null,
            assignedToId: { not: null },
            completedDate: { gte: ninetyDaysAgo },
            ...(params.facilityId ? { facilityId: params.facilityId } : {})
        },
        select: {
            assignedToId: true,
            facilityId: true,
            systemId: true,
            partId: true
        }
    });

    // Score each technician
    const scored: TechnicianSuggestion[] = personnel.map(person => {
        let score = 0;
        const reasons: string[] = [];
        const personOrders = completedOrders.filter(wo => wo.assignedToId === person.id);

        if (params.partId) {
            const partCount = personOrders.filter(wo => wo.partId === params.partId).length;
            if (partCount > 0) {
                score += partCount * 5;
                reasons.push(`${partCount} completed on same part`);
            }
        }

        if (params.systemId) {
            const systemCount = personOrders.filter(wo => wo.systemId === params.systemId).length;
            if (systemCount > 0) {
                score += systemCount * 3;
                reasons.push(`${systemCount} completed on same system`);
            }
        }

        if (params.facilityId) {
            const facilityCount = personOrders.filter(wo => wo.facilityId === params.facilityId).length;
            if (facilityCount > 0) {
                score += facilityCount * 2;
                reasons.push(`${facilityCount} completed on same facility`);
            }
        }

        // General recent completions bonus (max +5)
        const recentCount = personOrders.length;
        if (recentCount > 0) {
            const bonus = Math.min(recentCount, 5);
            score += bonus;
            reasons.push(`${recentCount} total completions (90d)`);
        }

        return { id: person.id, name: person.name, score, reasons };
    });

    // Filter out zero-score, sort descending, take top N
    return scored
        .filter(s => s.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
}

// ─── Helpers ───────────────────────────────────────────────────────────

/** Deep link the notification bell opens; facilityId lets the authorizer detect scope changes. */
/** The web bell shows this title in the reader's language; the stored message holds only the number and title. */
const WORK_ORDER_ASSIGNED_KEY = 'notifications.events.workOrderAssigned';

function workOrderNotificationAction(workOrder: { id: string; facilityId: string | null }) {
    return {
        workOrderId: workOrder.id,
        actionUrl: `/work-orders/${workOrder.id}`,
        ...(workOrder.facilityId ? { facilityId: workOrder.facilityId } : {}),
    };
}

/**
 * The previous assignee can no longer see the work order, so a hint would be denied on tap.
 * Send a hint-less refresh instead so their inbox drops it. Post-commit, best effort.
 */
function notifyPreviousAssignee(
    existing: { facilityId: string | null; assignedToId: string | null },
    newAssigneeId: string | null | undefined,
    user: { id: string; companyId: string }
): void {
    if (newAssigneeId === undefined || !existing.assignedToId || existing.assignedToId === newAssigneeId) return;
    notifyMobileRecordChanged({
        companyId: user.companyId,
        facilityId: existing.facilityId,
        userIds: [existing.assignedToId],
        actorId: user.id,
    });
}

/** Fire-and-forget notification — never throws */
function sendNotificationSafe(
    userId: string,
    type: string,
    title: string,
    message: string,
    metadata: Record<string, any>,
    companyId: string
): void {
    createNotification(userId, type as any, title, message, metadata, companyId)
        .catch(e => logger.error('Failed to send notification', { error: e, type, userId }));
    // Every caller passes workOrderNotificationAction(), so the mobile event can be derived here.
    notifyMobileRecordChanged({
        companyId,
        facilityId: typeof metadata.facilityId === 'string' ? metadata.facilityId : null,
        workOrderId: typeof metadata.workOrderId === 'string' ? metadata.workOrderId : undefined,
        userIds: [userId],
    });
}
