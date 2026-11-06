import { TenantPrismaClient } from '../config/tenantPrisma';
import { UserRole } from '@prisma/client';
import logger from '../config/logger';
import { getAccessibleFacilityIds, resolveWorkOrderParent } from './facilityScopeService';
import { isRoleAtLeast } from '../config/rbac';

// ============================================
// Types & Interfaces
// ============================================

/**
 * Labour rates are MANAGER+ data. totalCost is duration x rate, so it is hidden with it
 * (otherwise the rate is one division away).
 */
export function redactTimeEntryRates<T extends object>(entry: T, role: UserRole): T {
    if (isRoleAtLeast(role, UserRole.MANAGER)) return entry;
    const { hourlyRate: _rate, totalCost: _cost, ...rest } = entry as T & { hourlyRate?: unknown; totalCost?: unknown };
    return rest as T;
}

export interface TimeEntry {
    id: string;
    companyId: string;
    workOrderId: string;
    userId: string;
    startTime: Date;
    endTime: Date | null;
    duration: number | null; // minutes
    hourlyRate: number | null;
    totalCost: number | null;
}

export interface StartTimerInput {
    workOrderId: string;
    userId: string;
    hourlyRate?: number;
    companyId: string;
}

export interface StopTimerInput {
    timeEntryId: string;
    companyId: string;
}

export interface UpdateTimeEntryInput {
    startTime?: Date;
    endTime?: Date;
    hourlyRate?: number;
}

export interface TimeEntryWithRelations extends TimeEntry {
    workOrder?: {
        id: string;
        title: string;
        workOrderNumber: string;
        status: string;
    };
    user?: {
        id: string;
        name: string;
        email: string;
    };
}

export interface CostSummary {
    totalDurationMinutes: number;
    totalDurationHours: number;
    totalCost: number;
    entryCount: number;
    currency: string;
}

// ============================================
// Custom Errors
// ============================================

export class ActiveTimerExistsError extends Error {
    constructor(public existingEntryId: string) {
        super('Another timer is already running for this user');
        this.name = 'ActiveTimerExistsError';
    }
}

export class TimerNotFoundError extends Error {
    constructor() {
        super('Timer not found or already stopped');
        this.name = 'TimerNotFoundError';
    }
}

export class OverlappingTimeEntryError extends Error {
    constructor(public overlappingEntryId: string) {
        super('Time entry overlaps with an existing entry');
        this.name = 'OverlappingTimeEntryError';
    }
}

export class TimeEntryAccessError extends Error {
    readonly code = 'FACILITY_ACCESS_DENIED';
    readonly statusCode = 403;

    constructor(message = 'You do not have access to this work order') {
        super(message);
        this.name = 'TimeEntryAccessError';
    }
}

const TIMER_ROLES = new Set(['TECHNICIAN', 'MANAGER', 'ADMIN', 'SUPER_ADMIN']);
const ADMIN_ROLES = new Set(['ADMIN', 'SUPER_ADMIN']);
type TimeEntryActor = { id: string; companyId: string; role: UserRole };

async function authorizeWorkOrder(
    prisma: TenantPrismaClient,
    workOrderId: string,
    actor: TimeEntryActor,
): Promise<void> {
    try {
        await resolveWorkOrderParent(prisma, actor, workOrderId);
    } catch {
        throw new TimeEntryAccessError();
    }
}

// ============================================
// Timer Operations
// ============================================

/**
 * Start a new timer for a work order
 * Prevents overlapping timers for the same user
 */
export async function startTimer(
    prisma: TenantPrismaClient,
    input: StartTimerInput
): Promise<TimeEntry> {
    const { workOrderId, userId, hourlyRate, companyId } = input;

    const timeEntry = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
            SELECT pg_advisory_xact_lock(
                hashtextextended(${companyId} || ':work-execution:' || ${workOrderId}, 0)
            )::text AS "lock"
        `;
        await tx.$queryRaw`
            SELECT "id"
            FROM "work_orders"
            WHERE "id" = ${workOrderId}
              AND "companyId" = ${companyId}
            FOR UPDATE
        `;

        const workOrder = await tx.workOrder.findFirst({
            where: {
                id: workOrderId,
                companyId,
                deletedAt: null,
            },
            select: { id: true, status: true, facilityId: true },
        });
        if (!workOrder || !workOrder.facilityId) {
            throw new Error('Work order not found');
        }
        await tx.$queryRaw`
            SELECT "id"
            FROM "facilities"
            WHERE "id" = ${workOrder.facilityId}
              AND "companyId" = ${companyId}
            FOR UPDATE
        `;
        const liveFacility = await tx.facility.findFirst({
            where: { id: workOrder.facilityId, isActive: true, deletedAt: null },
            select: { id: true },
        });
        if (!liveFacility) throw new TimeEntryAccessError();

        const users = await tx.$queryRaw`
            SELECT "id", "role"::text AS "role", "status"::text AS "status", "isActive", "deletedAt"
            FROM "users"
            WHERE "id" = ${userId}
              AND "companyId" = ${companyId}
            FOR UPDATE
        ` as Array<{
            id: string;
            role: string;
            status: string;
            isActive: boolean;
            deletedAt: Date | null;
        }>;
        const liveActor = users[0];
        if (
            !liveActor
            || !liveActor.isActive
            || liveActor.deletedAt
            || liveActor.status !== 'APPROVED'
            || !TIMER_ROLES.has(liveActor.role)
        ) {
            throw new TimeEntryAccessError();
        }
        if (!ADMIN_ROLES.has(liveActor.role)) {
            const assignments = await tx.$queryRaw`
                SELECT "id"
                FROM "facility_assignments"
                WHERE "companyId" = ${companyId}
                  AND "facilityId" = ${workOrder.facilityId}
                  AND "userId" = ${userId}
                FOR UPDATE
            ` as Array<{ id: string }>;
            if (assignments.length !== 1) throw new TimeEntryAccessError();
        }
        if (workOrder.status === 'COMPLETED' || workOrder.status === 'CANCELLED') {
            throw new Error('Cannot start timer on completed or cancelled work order');
        }

        await tx.$queryRaw`
            SELECT pg_advisory_xact_lock(
                hashtextextended(${companyId} || ':time-entry:' || ${userId}, 0)
            )::text AS "lock"
        `;

        const activeTimer = await tx.timeEntry.findFirst({
            where: { userId, endTime: null, companyId },
        });
        if (activeTimer) throw new ActiveTimerExistsError(activeTimer.id);

        return tx.timeEntry.create({
            data: {
                workOrderId,
                userId,
                startTime: new Date(),
                hourlyRate: hourlyRate ?? null,
                companyId,
                userNameSnapshot: null,
            },
        });
    });

    logger.info('Timer started', {
        timeEntryId: timeEntry.id,
        workOrderId,
        userId,
        companyId,
    });

    return timeEntry as TimeEntry;
}

/**
 * Stop an active timer
 * Calculates duration and total cost
 */
export async function stopTimer(
    prisma: TenantPrismaClient,
    input: StopTimerInput,
    actor: TimeEntryActor,
): Promise<TimeEntry> {
    const { timeEntryId, companyId } = input;

    const timeEntry = await prisma.timeEntry.findFirst({
        where: {
            id: timeEntryId,
            companyId,
        },
    });

    if (!timeEntry || timeEntry.endTime) {
        throw new TimerNotFoundError();
    }
    await authorizeWorkOrder(prisma, timeEntry.workOrderId, actor);

    const endTime = new Date();
    const durationMinutes = Math.floor(
        (endTime.getTime() - new Date(timeEntry.startTime).getTime()) / 60000
    );

    // Calculate total cost if hourly rate is set
    let totalCost: number | null = null;
    if (timeEntry.hourlyRate && durationMinutes > 0) {
        totalCost = parseFloat(((durationMinutes / 60) * timeEntry.hourlyRate).toFixed(2));
    }

    const updatedEntry = await prisma.timeEntry.update({
        where: { id: timeEntryId },
        data: {
            endTime,
            duration: durationMinutes,
            totalCost,
        },
    });

    logger.info('Timer stopped', {
        timeEntryId,
        durationMinutes,
        totalCost,
        companyId,
    });

    return updatedEntry as TimeEntry;
}

/**
 * Get the currently active timer for a user
 */
export async function getActiveTimer(
    prisma: TenantPrismaClient,
    userId: string,
    companyId: string,
    actor: TimeEntryActor,
): Promise<TimeEntry | null> {
    const activeTimer = await prisma.timeEntry.findFirst({
        where: {
            userId,
            endTime: null,
            companyId,
        },
    });

    if (activeTimer) await authorizeWorkOrder(prisma, activeTimer.workOrderId, actor);
    return activeTimer as TimeEntry | null;
}

// ============================================
// CRUD Operations
// ============================================

/**
 * Get all time entries for a work order
 */
export async function getTimeEntriesByWorkOrder(
    prisma: TenantPrismaClient,
    workOrderId: string,
    companyId: string,
    actor: TimeEntryActor,
): Promise<TimeEntry[]> {
    await authorizeWorkOrder(prisma, workOrderId, actor);
    const entries = await prisma.timeEntry.findMany({
        where: {
            workOrderId,
            companyId,
        },
        orderBy: { startTime: 'desc' },
    });

    return entries as TimeEntry[];
}

/**
 * Get a single time entry by ID
 */
export async function getTimeEntryById(
    prisma: TenantPrismaClient,
    timeEntryId: string,
    companyId: string,
    actor: TimeEntryActor,
): Promise<TimeEntry | null> {
    const entry = await prisma.timeEntry.findFirst({
        where: {
            id: timeEntryId,
            companyId,
        },
    });

    if (entry) await authorizeWorkOrder(prisma, entry.workOrderId, actor);
    return entry as TimeEntry | null;
}

/**
 * Update a time entry
 * Recalculates duration and cost if times change
 */
export async function updateTimeEntry(
    prisma: TenantPrismaClient,
    timeEntryId: string,
    companyId: string,
    input: UpdateTimeEntryInput,
    actor: TimeEntryActor,
): Promise<TimeEntry> {
    const existingEntry = await prisma.timeEntry.findFirst({
        where: {
            id: timeEntryId,
            companyId,
        },
    });

    if (!existingEntry) {
        throw new Error('Time entry not found');
    }
    await authorizeWorkOrder(prisma, existingEntry.workOrderId, actor);

    // Check for overlaps if changing times
    if (input.startTime || input.endTime) {
        const newStartTime = input.startTime || existingEntry.startTime;
        const newEndTime = input.endTime !== undefined
            ? input.endTime
            : existingEntry.endTime;

        // V7.2 (R8): TimeEntry.userId became nullable (SetNull on user delete).
        // Overlap check is per-user; skip if the original owner was deleted.
        if (newEndTime && existingEntry.userId) {
            const overlap = await checkTimeOverlap(
                prisma,
                existingEntry.userId,
                newStartTime,
                newEndTime,
                timeEntryId,
                companyId
            );

            if (overlap) {
                throw new OverlappingTimeEntryError(overlap.id);
            }
        }
    }

    // Calculate new duration and cost
    let duration: number | null = existingEntry.duration;
    let totalCost: number | null = existingEntry.totalCost;
    const hourlyRate = input.hourlyRate !== undefined
        ? input.hourlyRate
        : existingEntry.hourlyRate;

    if (input.startTime || input.endTime !== undefined) {
        const startTime = input.startTime || existingEntry.startTime;
        const endTime = input.endTime !== undefined
            ? input.endTime
            : existingEntry.endTime;

        if (endTime) {
            duration = Math.floor(
                (new Date(endTime).getTime() - new Date(startTime).getTime()) / 60000
            );
            totalCost = hourlyRate && duration > 0
                ? parseFloat(((duration / 60) * hourlyRate).toFixed(2))
                : null;
        } else {
            duration = null;
            totalCost = null;
        }
    } else if (input.hourlyRate !== undefined && existingEntry.duration) {
        // Only rate changed, recalculate cost
        totalCost = input.hourlyRate && existingEntry.duration > 0
            ? parseFloat(((existingEntry.duration / 60) * input.hourlyRate).toFixed(2))
            : null;
    }

    const updatedEntry = await prisma.timeEntry.update({
        where: { id: timeEntryId },
        data: {
            ...(input.startTime && { startTime: input.startTime }),
            ...(input.endTime !== undefined && { endTime: input.endTime }),
            ...(input.hourlyRate !== undefined && { hourlyRate: input.hourlyRate }),
            ...(duration !== undefined && { duration }),
            ...(totalCost !== undefined && { totalCost }),
        },
    });

    logger.info('Time entry updated', {
        timeEntryId,
        companyId,
        changes: Object.keys(input),
    });

    return updatedEntry as TimeEntry;
}

/**
 * Delete a time entry
 */
export async function deleteTimeEntry(
    prisma: TenantPrismaClient,
    timeEntryId: string,
    companyId: string,
    actor: TimeEntryActor,
): Promise<void> {
    const existingEntry = await prisma.timeEntry.findFirst({
        where: {
            id: timeEntryId,
            companyId,
        },
    });

    if (!existingEntry) {
        throw new Error('Time entry not found');
    }
    await authorizeWorkOrder(prisma, existingEntry.workOrderId, actor);

    // Prevent deleting active timers through delete endpoint
    if (!existingEntry.endTime) {
        throw new Error('Cannot delete an active timer. Stop the timer first.');
    }

    await prisma.timeEntry.delete({
        where: { id: timeEntryId },
    });

    logger.info('Time entry deleted', {
        timeEntryId,
        companyId,
    });
}

// ============================================
// Cost Calculations
// ============================================

/**
 * Calculate total cost for a work order's time entries
 */
export async function calculateWorkOrderCosts(
    prisma: TenantPrismaClient,
    workOrderId: string,
    companyId: string,
    currency: string = 'USD',
    actor?: TimeEntryActor,
): Promise<CostSummary> {
    if (actor) await authorizeWorkOrder(prisma, workOrderId, actor);
    const entries = await prisma.timeEntry.findMany({
        where: {
            workOrderId,
            companyId,
            endTime: { not: null },
        },
    });

    let totalDurationMinutes = 0;
    let totalCost = 0;

    for (const entry of entries) {
        if (entry.duration) {
            totalDurationMinutes += entry.duration;
        }
        if (entry.totalCost) {
            totalCost += entry.totalCost;
        }
    }

    return {
        totalDurationMinutes,
        totalDurationHours: parseFloat((totalDurationMinutes / 60).toFixed(2)),
        totalCost: parseFloat(totalCost.toFixed(2)),
        entryCount: entries.length,
        currency,
    };
}

/**
 * Get cost summary for multiple work orders
 */
export async function calculateBatchCosts(
    prisma: TenantPrismaClient,
    workOrderIds: string[],
    companyId: string,
    currency: string = 'USD'
): Promise<Map<string, CostSummary>> {
    const results = new Map<string, CostSummary>();

    await Promise.all(
        workOrderIds.map(async (workOrderId) => {
            try {
                const summary = await calculateWorkOrderCosts(
                    prisma,
                    workOrderId,
                    companyId,
                    currency
                );
                results.set(workOrderId, summary);
            } catch (error) {
                logger.error('Failed to calculate costs for work order', {
                    workOrderId,
                    error,
                });
                results.set(workOrderId, {
                    totalDurationMinutes: 0,
                    totalDurationHours: 0,
                    totalCost: 0,
                    entryCount: 0,
                    currency,
                });
            }
        })
    );

    return results;
}

// ============================================
// Validation Helpers
// ============================================

/**
 * Check if a time range overlaps with existing entries for a user
 */
async function checkTimeOverlap(
    prisma: TenantPrismaClient,
    userId: string,
    startTime: Date,
    endTime: Date,
    excludeEntryId?: string,
    companyId?: string
): Promise<{ id: string } | null> {
    const where: any = {
        userId,
        endTime: { not: null },
        companyId,
        // Overlap condition: existing entry starts before new end AND existing entry ends after new start
        AND: [
            { startTime: { lt: endTime } },
            { endTime: { gt: startTime } },
        ],
    };

    if (excludeEntryId) {
        where.id = { not: excludeEntryId };
    }

    const overlapping = await prisma.timeEntry.findFirst({
        where,
        select: { id: true },
    });

    return overlapping;
}

/**
 * Get user's time entries within a date range
 */
export async function getTimeEntriesByDateRange(
    prisma: TenantPrismaClient,
    userId: string,
    companyId: string,
    startDate: Date,
    endDate: Date,
    actor: TimeEntryActor,
): Promise<TimeEntry[]> {
    const accessibleFacilityIds = await getAccessibleFacilityIds(prisma, actor);
    const facilityWhere = accessibleFacilityIds === null
        ? { isActive: true, deletedAt: null }
        : { id: { in: accessibleFacilityIds }, isActive: true, deletedAt: null };
    const entries = await prisma.timeEntry.findMany({
        where: {
            userId,
            companyId,
            workOrder: { deletedAt: null, facility: facilityWhere },
            startTime: {
                gte: startDate,
                lte: endDate,
            },
        },
        orderBy: { startTime: 'desc' },
    });

    return entries as TimeEntry[];
}

/**
 * Get daily time summary for a user
 */
export async function getDailyTimeSummary(
    prisma: TenantPrismaClient,
    userId: string,
    companyId: string,
    date: Date
): Promise<{
    date: string;
    totalMinutes: number;
    totalHours: number;
    entryCount: number;
    workOrders: string[];
}> {
    const startOfDay = new Date(date);
    startOfDay.setHours(0, 0, 0, 0);

    const endOfDay = new Date(date);
    endOfDay.setHours(23, 59, 59, 999);

    const entries = await prisma.timeEntry.findMany({
        where: {
            userId,
            companyId,
            startTime: {
                gte: startOfDay,
                lte: endOfDay,
            },
            endTime: { not: null },
        },
        select: {
            duration: true,
            workOrderId: true,
        },
    });

    const workOrderIds = new Set<string>();
    let totalMinutes = 0;

    for (const entry of entries) {
        if (entry.duration) {
            totalMinutes += entry.duration;
        }
        workOrderIds.add(entry.workOrderId);
    }

    return {
        date: startOfDay.toISOString().split('T')[0],
        totalMinutes,
        totalHours: parseFloat((totalMinutes / 60).toFixed(2)),
        entryCount: entries.length,
        workOrders: Array.from(workOrderIds),
    };
}
