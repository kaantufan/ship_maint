import { Router, Request, Response } from 'express';
import { requireRole } from '../middleware/requireRole';
import { validationResult } from 'express-validator';
import { getTenantPrisma, type TenantPrismaClient } from '../config/tenantPrisma';
import { authenticate, validateRunningHoursLog } from '../middleware';
import { LogAction, NotificationType, UserRole } from '@prisma/client';
import logger from '../config/logger';
import { parsePositiveInteger } from '../utils/queryParams';
import { createBulkNotifications } from '../utils/notifications';
import { generatePlannedWorkOrderForPart } from '../utils/workOrderScheduler';
import {
    FacilityScopeError,
    assertEntityFacilityAccess,
    getAccessibleFacilityIds,
    parseOptionalFacilitySelector,
} from '../services/facilityScopeService';
import { isAdminRole } from '../config/rbac';

const router = Router();

class RunningHoursConflictError extends Error {
    readonly code = 'RUNNING_HOURS_CONFLICT';

    constructor() {
        super('The running-hours counter advanced before this reading was committed');
    }
}

/** A reading refused by a rule; carries the HTTP status and code the single endpoint answers. */
class RunningHoursRuleError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) {
        super(message);
    }
}

function sendRunningHoursError(
    res: Response,
    status: number,
    code: string,
    message: string,
    details?: unknown,
): void {
    res.status(status).json({
        success: false,
        error: { code, message },
        ...(details ? { details } : {}),
    });
}

type ReadingActor = NonNullable<Request['user']>;
type ReadingInput = { reading: number; notes?: string; correction?: unknown; expectedCurrent?: number };

/**
 * Record one reading with every rule of POST /parts/:partId/running-hours: active facility scope,
 * tracking on, forward-only unless an admin corrects it with a reason against the counter shown,
 * compare-and-set, logged. Then the due notifications and, when the part is due, its planned
 * work order. `facilityId` additionally pins the part to one facility (bulk entry).
 */
async function recordRunningHoursReading(
    db: TenantPrismaClient,
    user: ReadingActor,
    accessibleFacilityIds: string[] | null,
    partId: string,
    { reading, notes, correction, expectedCurrent }: ReadingInput,
    facilityId?: string,
) {
    // Resolve the full authorization parent graph. PartAssignment is a
    // work-ownership hint, not a facility access grant; authorization is
    // always based on the actor's active facility assignments.
    const part = await db.part.findFirst({
        where: {
            id: partId,
            deletedAt: null,
            system: {
                deletedAt: null,
                ...(accessibleFacilityIds !== null
                    ? { facilityId: { in: accessibleFacilityIds } }
                    : {}),
                ...(facilityId ? { AND: [{ facilityId }] } : {}),
                facility: { deletedAt: null, isActive: true },
            },
        },
        include: {
            system: {
                include: {
                    facility: { select: { id: true, name: true } }
                }
            },
            assignments: { select: { userId: true } }
        }
    });

    if (!part) {
        throw new RunningHoursRuleError(404, 'PART_NOT_FOUND', 'Part not found');
    }

    if (!part.runningHoursEnabled) {
        throw new RunningHoursRuleError(400, 'RUNNING_HOURS_DISABLED', 'Running hours tracking is not enabled for this part');
    }

    // Reading must be >= current (counter can't go backwards) unless an admin corrects it on purpose.
    const isCorrection = reading < part.currentRunningHours;
    if (isCorrection && correction === true && !isAdminRole(user.role)) {
        throw new RunningHoursRuleError(403, 'RUNNING_HOURS_CORRECTION_FORBIDDEN', 'Only an admin can correct a counter downwards');
    }
    if (isCorrection && correction === true && !notes?.trim()) {
        throw new RunningHoursRuleError(400, 'RUNNING_HOURS_CORRECTION_REASON_REQUIRED', 'A reason is required to correct a counter downwards');
    }
    if (isCorrection && correction === true && expectedCurrent === undefined) {
        throw new RunningHoursRuleError(400, 'RUNNING_HOURS_EXPECTED_CURRENT_REQUIRED', 'A correction must send the counter value it was based on');
    }
    if (expectedCurrent !== undefined && expectedCurrent !== part.currentRunningHours) {
        throw new RunningHoursRuleError(409, 'RUNNING_HOURS_CONFLICT', 'The running-hours counter changed; refresh the part and retry');
    }
    if (isCorrection && correction !== true) {
        throw new RunningHoursRuleError(
            400,
            'RUNNING_HOURS_READING_INVALID',
            `Reading (${reading}) cannot be less than current running hours (${part.currentRunningHours})`,
        );
    }

    // A correction below the last-maintenance reading (a mistyped approved reading) brings that
    // reading and the hours due point down with it, in the counter's compare-and-set write.
    const lowersLastMaintenance = isCorrection && part.lastMaintenanceHours !== null
        && reading < part.lastMaintenanceHours;
    // The due point after this write: notices and the response must not use the pre-correction one.
    const nextMaintenanceHours = lowersLastMaintenance && part.maintenanceIntervalHours
        ? reading + part.maintenanceIntervalHours
        : part.nextMaintenanceHours;

    // Create log and update part in a transaction
    const log = await db.$transaction(async (tx) => {
        const recorder = await tx.user.findFirst({ where: { id: user.id }, select: { name: true } });

        // Create running hours log
        const created = await tx.runningHoursLog.create({
            data: {
                reading,
                notes: notes || null,
                partId,
                recordedById: user.id,
                recordedByNameSnapshot: recorder?.name ?? null,
                companyId: user.companyId
            },
            include: {
                recordedBy: { select: { id: true, name: true } }
            }
        });

        // Both log rows go in before the part row is locked: their foreign keys key-share the user,
        // the company and (activity log) the facility, which approvals and record writers hold for
        // update before they wait for the part. A refused compare-and-set below rolls them back.
        if (isCorrection) {
            await tx.activityLog.create({
                data: {
                    action: LogAction.UPDATE,
                    entityType: 'Part',
                    entityId: partId,
                    description: 'Running-hours counter corrected downwards',
                    metadata: {
                        previousReading: part.currentRunningHours,
                        newReading: reading,
                        reason: notes!.trim(),
                        runningHoursLogId: created.id,
                        facilityId: part.system.facility.id,
                        ...(lowersLastMaintenance ? {
                            lastMaintenanceHoursLowered: { from: part.lastMaintenanceHours, to: reading },
                        } : {}),
                    },
                    facilityId: part.system.facility.id,
                    userId: user.id,
                    userNameSnapshot: recorder?.name ?? null,
                    companyId: user.companyId,
                },
            });
        }

        // Advance the counter with a compare-and-set predicate. The
        // initial read above is only an authorization/UX snapshot;
        // concurrent readings must never be able to move the counter
        // backwards after a larger reading has committed.
        // A correction only applies while the counter still holds the value the admin's dialog showed.
        const counterUpdate = await tx.part.updateMany({
            where: {
                id: partId,
                currentRunningHours: isCorrection ? expectedCurrent : { lte: reading },
                // Every correction is decided against the last-maintenance reading it read: an approval
                // committed meanwhile answers 409, and the retry then lowers it if needed.
                ...(isCorrection ? { lastMaintenanceHours: part.lastMaintenanceHours } : {}),
            },
            data: {
                currentRunningHours: reading,
                ...(lowersLastMaintenance ? {
                    lastMaintenanceHours: reading,
                    ...(part.maintenanceIntervalHours ? { nextMaintenanceHours: reading + part.maintenanceIntervalHours } : {}),
                } : {}),
            },
        });
        if (counterUpdate.count !== 1) {
            throw new RunningHoursConflictError();
        }
        return created;
    });

    // The counter before this reading. A forward reading notifies only when it crosses a threshold,
    // so re-sending the same or a later reading past it notifies nobody again. A correction (admin,
    // guarded by the counter it saw, so it cannot be replayed) notifies on the state it leaves.
    // shortcut: read before the write, so two concurrent readings crossing together may both notify.
    const previousHours = part.currentRunningHours;
    const crosses = (threshold: number) => isCorrection || previousHours < threshold;

    // Check if maintenance is due based on hours (fire-and-forget)
    try {
        if (nextMaintenanceHours !== null && nextMaintenanceHours !== undefined) {
            const hoursRemaining = nextMaintenanceHours - reading;

            if (hoursRemaining <= 0 && crosses(nextMaintenanceHours)) {
                // OVERDUE by hours
                const assignedUserIds = part.assignments.map(a => a.userId);
                const companyAdmins = await db.user.findMany({
                    where: { role: 'ADMIN', isActive: true },
                    select: { id: true }
                });
                const allUserIds = [...new Set([...assignedUserIds, ...companyAdmins.map(a => a.id)])];

                if (allUserIds.length > 0) {
                    await createBulkNotifications(
                        allUserIds,
                        NotificationType.RUNNING_HOURS_OVERDUE,
                        `Hours Overdue: ${part.name}`,
                        `${part.name} running hours maintenance is ${Math.abs(Math.round(hoursRemaining))} hours overdue (${part.system.facility.name} → ${part.system.name})`,
                        {
                            partId: part.id,
                            partName: part.name,
                            currentHours: reading,
                            nextMaintenanceHours,
                            hoursOverdue: Math.abs(hoursRemaining),
                            i18nKey: 'notifications.events.runningHoursOverdue',
                            i18nParams: {
                                part: part.name,
                                facility: part.system.facility.name,
                                system: part.system.name,
                                hours: Math.abs(Math.round(hoursRemaining)),
                            },
                        },
                        user.companyId
                    );
                }
            } else if (hoursRemaining > 0 && hoursRemaining <= part.warningHoursBefore
                && crosses(nextMaintenanceHours - part.warningHoursBefore)) {
                // WARNING — approaching hours threshold
                const assignedUserIds = part.assignments.map(a => a.userId);
                const companyAdmins = await db.user.findMany({
                    where: { role: 'ADMIN', isActive: true },
                    select: { id: true }
                });
                const allUserIds = [...new Set([...assignedUserIds, ...companyAdmins.map(a => a.id)])];

                if (allUserIds.length > 0) {
                    await createBulkNotifications(
                        allUserIds,
                        NotificationType.RUNNING_HOURS_DUE,
                        `Upcoming (Hours): ${part.name}`,
                        `${part.name} running hours maintenance due in ${Math.round(hoursRemaining)} hours (${part.system.facility.name} → ${part.system.name})`,
                        {
                            partId: part.id,
                            partName: part.name,
                            currentHours: reading,
                            nextMaintenanceHours,
                            hoursRemaining: Math.round(hoursRemaining),
                            i18nKey: 'notifications.events.runningHoursDue',
                            i18nParams: {
                                part: part.name,
                                facility: part.system.facility.name,
                                system: part.system.name,
                                hours: Math.round(hoursRemaining),
                            },
                        },
                        user.companyId
                    );
                }
            }
        }
    } catch (notifErr) {
        logger.error('Failed to send running hours notification', { error: notifErr });
    }

    // Hours due opens the planned work order now rather than at the nightly run; the
    // scheduler's per-part lock and de-duplication make this safe to overlap with it.
    let workOrder: { id: string; workOrderNumber: string } | null = null;
    const hoursRemaining = nextMaintenanceHours != null ? nextMaintenanceHours - reading : null;
    const due = hoursRemaining !== null && hoursRemaining <= part.warningHoursBefore;
    // An unchanged counter cannot make the part newly due; the scheduler covers it as before.
    if (due && reading !== previousHours) {
        try {
            workOrder = await generatePlannedWorkOrderForPart(user.companyId, partId);
        } catch (scheduleErr) {
            logger.error('Failed to open planned work order after running hours reading', { error: scheduleErr, partId });
        }
    }

    return { log, hoursRemaining, due, workOrder };
}

function sendReadingError(res: Response, error: unknown): void {
    if (error instanceof RunningHoursRuleError) {
        sendRunningHoursError(res, error.status, error.code, error.message);
        return;
    }
    if (error instanceof RunningHoursConflictError) {
        sendRunningHoursError(
            res,
            409,
            error.code,
            'The running-hours counter changed; refresh the part and retry',
        );
        return;
    }
    logger.error('Error recording running hours', { error });
    sendRunningHoursError(
        res,
        500,
        'RUNNING_HOURS_WRITE_FAILED',
        'Failed to record running hours',
    );
}

/**
 * POST /parts/:partId/running-hours
 * Record a new running hours reading for a part.
 * - Reading must be >= current running hours (counter cannot go backwards),
 *   unless an admin sends correction: true with a reason in notes and the
 *   counter value the dialog showed (expectedCurrent); the correction is
 *   logged with the previous value. A correction fixes a typo; when it puts the
 *   counter below lastMaintenanceHours it lowers that reading to the counter and
 *   recomputes nextMaintenanceHours from it, otherwise neither moves.
 * - expectedCurrent that no longer matches the stored counter answers 409.
 * - Triggers RUNNING_HOURS_DUE notification if threshold reached
 */
router.post('/:partId/running-hours',
    authenticate,
    // Readings drive PM due-state, so recording them is a technician action as for maintenance records.
    requireRole('TECHNICIAN'),
    validateRunningHoursLog,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                sendRunningHoursError(res, 400, 'VALIDATION_ERROR', 'Validation failed', errors.array());
                return;
            }

            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);
            const { log } = await recordRunningHoursReading(db, user, accessibleFacilityIds, req.params.partId, req.body);

            res.status(201).json({ success: true, data: log });
        } catch (error) {
            sendReadingError(res, error);
        }
    }
);

const BULK_MAX_ROWS = 200;

type BulkRowResult =
    | { partId: string; ok: true; reading: number; hoursRemaining: number | null; due: boolean; workOrder: { id: string; workOrderNumber: string } | null }
    | { partId: string; ok: false; code: string; message: string };

/**
 * GET /parts/running-hours/overview?facilityId=
 * Every part of one facility with running-hours tracking: counter, last reading date and hours
 * left to the next maintenance, for the bulk entry screen.
 */
router.get('/running-hours/overview', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const facilityId = parseOptionalFacilitySelector(req.query.facilityId);
        await assertEntityFacilityAccess(db, user, facilityId, await getAccessibleFacilityIds(db, user));

        const parts = await db.part.findMany({
            where: {
                runningHoursEnabled: true,
                deletedAt: null,
                system: { facilityId, deletedAt: null, facility: { deletedAt: null, isActive: true } },
            },
            select: {
                id: true,
                name: true,
                partNumber: true,
                currentRunningHours: true,
                nextMaintenanceHours: true,
                warningHoursBefore: true,
                system: { select: { id: true, name: true } },
                runningHoursLogs: { orderBy: { recordedAt: 'desc' }, take: 1, select: { recordedAt: true } },
            },
            orderBy: [{ system: { name: 'asc' } }, { name: 'asc' }],
        });

        res.json({
            success: true,
            data: parts.map((part) => ({
                id: part.id,
                name: part.name,
                partNumber: part.partNumber,
                systemId: part.system.id,
                systemName: part.system.name,
                currentRunningHours: part.currentRunningHours,
                nextMaintenanceHours: part.nextMaintenanceHours,
                warningHoursBefore: part.warningHoursBefore,
                hoursRemaining: part.nextMaintenanceHours != null
                    ? part.nextMaintenanceHours - part.currentRunningHours
                    : null,
                lastReadingAt: part.runningHoursLogs[0]?.recordedAt ?? null,
            })),
        });
    } catch (error) {
        if (error instanceof FacilityScopeError) {
            sendRunningHoursError(res, error.status, error.code, error.message);
            return;
        }
        logger.error('Error fetching running hours overview', { error });
        sendRunningHoursError(res, 500, 'RUNNING_HOURS_OVERVIEW_FAILED', 'Failed to fetch running hours');
    }
});

/**
 * POST /parts/running-hours/bulk  { facilityId, readings: [{ partId, reading, notes? }] }
 * Several readings of one facility in one request. Each row goes through the same rules as a
 * single reading, in its own transaction, one after another; a failed row does not stop the
 * others and every row reports its own result. No downward corrections here: that stays a
 * deliberate admin action in the single-reading dialog.
 */
router.post('/running-hours/bulk',
    authenticate,
    requireRole('TECHNICIAN'),
    async (req: Request, res: Response) => {
        try {
            const { facilityId, readings } = (req.body ?? {}) as { facilityId?: unknown; readings?: unknown };
            if (typeof facilityId !== 'string' || facilityId.trim() === ''
                || !Array.isArray(readings) || readings.length === 0 || readings.length > BULK_MAX_ROWS) {
                sendRunningHoursError(res, 400, 'VALIDATION_ERROR', `facilityId and 1 to ${BULK_MAX_ROWS} readings are required`);
                return;
            }

            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);
            await assertEntityFacilityAccess(db, user, facilityId, accessibleFacilityIds);

            const results: BulkRowResult[] = [];
            const seen = new Set<string>();
            for (const row of readings as Array<Record<string, unknown> | null>) {
                const partId = typeof row?.partId === 'string' ? row.partId : '';
                const reading = row?.reading;
                const notes = row?.notes;
                if (!partId || partId.length > 64
                    || typeof reading !== 'number' || !Number.isFinite(reading) || reading < 0
                    || (notes !== undefined && (typeof notes !== 'string' || notes.length > 1000))) {
                    results.push({ partId, ok: false, code: 'VALIDATION_ERROR', message: 'Invalid reading' });
                    continue;
                }
                if (seen.has(partId)) {
                    results.push({ partId, ok: false, code: 'RUNNING_HOURS_DUPLICATE_ROW', message: 'The same part is listed twice' });
                    continue;
                }
                seen.add(partId);
                try {
                    const outcome = await recordRunningHoursReading(
                        db, user, accessibleFacilityIds, partId, { reading, notes: notes as string | undefined }, facilityId,
                    );
                    results.push({
                        partId,
                        ok: true,
                        reading,
                        hoursRemaining: outcome.hoursRemaining,
                        due: outcome.due,
                        workOrder: outcome.workOrder,
                    });
                } catch (error) {
                    if (error instanceof RunningHoursRuleError) {
                        results.push({ partId, ok: false, code: error.code, message: error.message });
                    } else if (error instanceof RunningHoursConflictError) {
                        results.push({ partId, ok: false, code: error.code, message: 'The running-hours counter changed; refresh and retry' });
                    } else {
                        logger.error('Error recording running hours (bulk row)', { error, partId });
                        results.push({ partId, ok: false, code: 'RUNNING_HOURS_WRITE_FAILED', message: 'Failed to record running hours' });
                    }
                }
            }

            res.json({ success: true, data: { results } });
        } catch (error) {
            if (error instanceof FacilityScopeError) {
                sendRunningHoursError(res, error.status, error.code, error.message);
                return;
            }
            logger.error('Error recording running hours in bulk', { error });
            sendRunningHoursError(res, 500, 'RUNNING_HOURS_WRITE_FAILED', 'Failed to record running hours');
        }
    }
);

/**
 * GET /parts/:partId/running-hours
 * Get running hours history for a part.
 */
router.get('/:partId/running-hours', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const { partId } = req.params;
        const page = parsePositiveInteger(req.query.page, 1, 1_000_000);
        const limit = parsePositiveInteger(req.query.limit, 50, 100);
        const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);

        // A history read is subject to the same active-facility boundary as a
        // write. This prevents a stale/deactivated facility from becoming a
        // side-channel for part metadata or running-hours logs.
        const part = await db.part.findFirst({
            where: {
                id: partId,
                deletedAt: null,
                system: {
                    deletedAt: null,
                    ...(accessibleFacilityIds !== null
                        ? { facilityId: { in: accessibleFacilityIds } }
                        : {}),
                    facility: { deletedAt: null, isActive: true },
                },
            },
        });

        if (!part) {
            sendRunningHoursError(res, 404, 'PART_NOT_FOUND', 'Part not found');
            return;
        }

        const skip = (page - 1) * limit;
        // Who recorded a reading is personnel data; REQUESTER sees the readings only (as in the history).
        const hidePeople = user.role === UserRole.REQUESTER;

        const [logs, total] = await Promise.all([
            db.runningHoursLog.findMany({
                where: { partId },
                ...(hidePeople
                    ? { select: { id: true, reading: true, notes: true, recordedAt: true, createdAt: true, partId: true, companyId: true } }
                    : { include: { recordedBy: { select: { id: true, name: true } } } }),
                orderBy: { recordedAt: 'desc' },
                skip,
                take: Number(limit)
            }),
            db.runningHoursLog.count({ where: { partId } })
        ]);

        res.json({
            success: true,
            data: logs,
            pagination: {
                page: Number(page),
                limit: Number(limit),
                total,
                pages: Math.ceil(total / Number(limit))
            }
        });
    } catch (error) {
        if (error instanceof FacilityScopeError) {
            sendRunningHoursError(res, error.status, error.code, error.message);
            return;
        }
        logger.error('Error fetching running hours logs', { error });
        sendRunningHoursError(
            res,
            500,
            'RUNNING_HOURS_HISTORY_FAILED',
            'Failed to fetch running hours logs',
        );
    }
});

export default router;
