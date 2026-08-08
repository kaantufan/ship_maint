import { TenantPrismaClient } from '../config/tenantPrisma';
import { Prisma } from '@prisma/client';
import logger from '../config/logger';
import {
    FacilityScopeError,
    type FacilityScopeUser,
    isTenantAdmin,
    resolveWorkOrderParent,
} from './facilityScopeService';

// ============================================
// Types & Interfaces
// ============================================

export interface TimeEntry {
    id: string;
    companyId: string;
    workOrderId: string;
    userId: string | null;
    startTime: Date;
    endTime: Date | null;
    duration: number | null; // minutes
    hourlyRate: number | null;
    totalCost: number | null;
}

export interface StartTimerInput {
    workOrderId: string;
    hourlyRate?: number;
}

export interface StopTimerInput {
    timeEntryId: string;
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

function getAccessibleWorkOrderPredicate(
    actor: FacilityScopeUser
) {
    return {
        companyId: actor.companyId,
        deletedAt: null,
        facility: {
            companyId: actor.companyId,
            deletedAt: null,
            isActive: true,
            ...(isTenantAdmin(actor.role) ? {} : {
                assignments: {
                    some: { userId: actor.id, companyId: actor.companyId },
                },
            }),
        },
    };
}

async function getAuthorizedTimeEntry(
    prisma: TenantPrismaClient,
    actor: FacilityScopeUser,
    timeEntryId: string
) {
    const workOrder = getAccessibleWorkOrderPredicate(actor);
    return prisma.timeEntry.findFirst({
        where: {
            id: timeEntryId,
            companyId: actor.companyId,
            workOrder,
        },
    });
}

const isSerializableConflict = (error: unknown): boolean => (
    typeof error === 'object'
    && error !== null
    && 'code' in error
    && (error as { code?: string }).code === 'P2034'
);

async function runTimeEntryTransaction<T>(
    prisma: TenantPrismaClient,
    operation: (tx: TenantPrismaClient) => Promise<T>
): Promise<T> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
            return await prisma.$transaction(
                (tx) => operation(tx as unknown as TenantPrismaClient),
                { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
            );
        } catch (error) {
            if (!isSerializableConflict(error)) throw error;
            if (attempt === 2) {
                throw new FacilityScopeError(
                    409,
                    'TIME_ENTRY_TRANSACTION_CONFLICT',
                    'Time entry data changed concurrently; retry the request'
                );
            }
        }
    }
    throw new FacilityScopeError(409, 'TIME_ENTRY_TRANSACTION_CONFLICT', 'Time entry data changed concurrently; retry the request');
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
    actor: FacilityScopeUser,
    input: StartTimerInput
): Promise<TimeEntry> {
    const timeEntry = await runTimeEntryTransaction(
        prisma,
        (tx) => startTimerInTransaction(tx, actor, input)
    );

    logger.info('Timer started', {
        timeEntryId: timeEntry.id,
        workOrderId: input.workOrderId,
        userId: actor.id,
        companyId: actor.companyId,
    });
    return timeEntry;
}

async function startTimerInTransaction(
    prisma: TenantPrismaClient,
    actor: FacilityScopeUser,
    input: StartTimerInput
): Promise<TimeEntry> {
    const { workOrderId, hourlyRate } = input;

    // Check for existing active timer
    const activeTimer = await prisma.timeEntry.findFirst({
        where: {
            userId: actor.id,
            endTime: null,
            companyId: actor.companyId,
        },
    });

    if (activeTimer) {
        throw new ActiveTimerExistsError(activeTimer.id);
    }

    // Verify work order exists and is not completed/cancelled
    const workOrder = await resolveWorkOrderParent(prisma, actor, workOrderId);

    if (workOrder.status === 'COMPLETED' || workOrder.status === 'CANCELLED') {
        throw new Error('Cannot start timer on completed or cancelled work order');
    }

    // Create the time entry
    const timeEntry = await prisma.timeEntry.create({
        data: {
            workOrderId,
            userId: actor.id,
            startTime: new Date(),
            hourlyRate: hourlyRate ?? null,
            companyId: actor.companyId,
        },
    });

    return timeEntry as TimeEntry;
}

/**
 * Stop an active timer
 * Calculates duration and total cost
 */
export async function stopTimer(
    prisma: TenantPrismaClient,
    actor: FacilityScopeUser,
    input: StopTimerInput
): Promise<TimeEntry> {
    const timeEntry = await runTimeEntryTransaction(
        prisma,
        (tx) => stopTimerInTransaction(tx, actor, input)
    );

    logger.info('Timer stopped', {
        timeEntryId: timeEntry.id,
        durationMinutes: timeEntry.duration,
        totalCost: timeEntry.totalCost,
        companyId: actor.companyId,
    });
    return timeEntry;
}

async function stopTimerInTransaction(
    prisma: TenantPrismaClient,
    actor: FacilityScopeUser,
    input: StopTimerInput
): Promise<TimeEntry> {
    const { timeEntryId } = input;

    const timeEntry = await getAuthorizedTimeEntry(prisma, actor, timeEntryId);

    if (!timeEntry || timeEntry.endTime) {
        throw new TimerNotFoundError();
    }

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
        where: { id: timeEntryId, companyId: actor.companyId },
        data: {
            endTime,
            duration: durationMinutes,
            totalCost,
        },
    });

    return updatedEntry as TimeEntry;
}

/**
 * Get the currently active timer for a user
 */
export async function getActiveTimer(
    prisma: TenantPrismaClient,
    actor: FacilityScopeUser
): Promise<TimeEntry | null> {
    const workOrder = getAccessibleWorkOrderPredicate(actor);
    const activeTimer = await prisma.timeEntry.findFirst({
        where: {
            userId: actor.id,
            endTime: null,
            companyId: actor.companyId,
            workOrder,
        },
    });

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
    actor: FacilityScopeUser,
    workOrderId: string
): Promise<TimeEntry[]> {
    await resolveWorkOrderParent(prisma, actor, workOrderId);
    const workOrder = getAccessibleWorkOrderPredicate(actor);
    const entries = await prisma.timeEntry.findMany({
        where: {
            workOrderId,
            companyId: actor.companyId,
            workOrder,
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
    actor: FacilityScopeUser,
    timeEntryId: string
): Promise<TimeEntry | null> {
    const entry = await getAuthorizedTimeEntry(prisma, actor, timeEntryId);

    return entry as TimeEntry | null;
}

/**
 * Update a time entry
 * Recalculates duration and cost if times change
 */
export async function updateTimeEntry(
    prisma: TenantPrismaClient,
    actor: FacilityScopeUser,
    timeEntryId: string,
    input: UpdateTimeEntryInput
): Promise<TimeEntry> {
    const updatedEntry = await runTimeEntryTransaction(
        prisma,
        (tx) => updateTimeEntryInTransaction(
            tx,
            actor,
            timeEntryId,
            input
        )
    );

    logger.info('Time entry updated', {
        timeEntryId,
        companyId: actor.companyId,
        changes: Object.keys(input),
    });
    return updatedEntry;
}

async function updateTimeEntryInTransaction(
    prisma: TenantPrismaClient,
    actor: FacilityScopeUser,
    timeEntryId: string,
    input: UpdateTimeEntryInput
): Promise<TimeEntry> {
    const existingEntry = await getAuthorizedTimeEntry(prisma, actor, timeEntryId);

    if (!existingEntry) {
        throw new Error('Time entry not found');
    }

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
                actor.companyId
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
        where: { id: timeEntryId, companyId: actor.companyId },
        data: {
            ...(input.startTime && { startTime: input.startTime }),
            ...(input.endTime !== undefined && { endTime: input.endTime }),
            ...(input.hourlyRate !== undefined && { hourlyRate: input.hourlyRate }),
            ...(duration !== undefined && { duration }),
            ...(totalCost !== undefined && { totalCost }),
        },
    });

    return updatedEntry as TimeEntry;
}

/**
 * Delete a time entry
 */
export async function deleteTimeEntry(
    prisma: TenantPrismaClient,
    actor: FacilityScopeUser,
    timeEntryId: string
): Promise<void> {
    await runTimeEntryTransaction(
        prisma,
        (tx) => deleteTimeEntryInTransaction(
            tx,
            actor,
            timeEntryId
        )
    );

    logger.info('Time entry deleted', {
        timeEntryId,
        companyId: actor.companyId,
    });
}

async function deleteTimeEntryInTransaction(
    prisma: TenantPrismaClient,
    actor: FacilityScopeUser,
    timeEntryId: string
): Promise<void> {
    const existingEntry = await getAuthorizedTimeEntry(prisma, actor, timeEntryId);

    if (!existingEntry) {
        throw new Error('Time entry not found');
    }

    // Prevent deleting active timers through delete endpoint
    if (!existingEntry.endTime) {
        throw new Error('Cannot delete an active timer. Stop the timer first.');
    }

    await prisma.timeEntry.delete({
        where: { id: timeEntryId, companyId: actor.companyId },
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
    actor: FacilityScopeUser,
    workOrderId: string,
    currency: string = 'USD'
): Promise<CostSummary> {
    await resolveWorkOrderParent(prisma, actor, workOrderId);
    const workOrder = getAccessibleWorkOrderPredicate(actor);
    const entries = await prisma.timeEntry.findMany({
        where: {
            workOrderId,
            companyId: actor.companyId,
            endTime: { not: null },
            workOrder,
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
    actor: FacilityScopeUser,
    workOrderIds: string[],
    currency: string = 'USD'
): Promise<Map<string, CostSummary>> {
    const results = new Map<string, CostSummary>();

    await Promise.all(
        workOrderIds.map(async (workOrderId) => {
            try {
                const summary = await calculateWorkOrderCosts(
                    prisma,
                    actor,
                    workOrderId,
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
    actor: FacilityScopeUser,
    userId: string,
    startDate: Date,
    endDate: Date
): Promise<TimeEntry[]> {
    const workOrder = getAccessibleWorkOrderPredicate(actor);
    const entries = await prisma.timeEntry.findMany({
        where: {
            userId,
            companyId: actor.companyId,
            startTime: {
                gte: startDate,
                lte: endDate,
            },
            workOrder,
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
    actor: FacilityScopeUser,
    userId: string,
    date: Date
): Promise<{
    date: string;
    totalMinutes: number;
    totalHours: number;
    entryCount: number;
    workOrders: string[];
}> {
    const startOfDay = new Date(date);
    startOfDay.setUTCHours(0, 0, 0, 0);

    const endOfDay = new Date(date);
    endOfDay.setUTCHours(23, 59, 59, 999);

    const workOrder = getAccessibleWorkOrderPredicate(actor);
    const entries = await prisma.timeEntry.findMany({
        where: {
            userId,
            companyId: actor.companyId,
            startTime: {
                gte: startOfDay,
                lte: endOfDay,
            },
            endTime: { not: null },
            workOrder,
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
