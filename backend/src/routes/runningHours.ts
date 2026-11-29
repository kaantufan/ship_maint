import { Router, Request, Response } from 'express';
import { requireRole } from '../middleware/requireRole';
import { validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, validateRunningHoursLog } from '../middleware';
import { LogAction, NotificationType } from '@prisma/client';
import logger from '../config/logger';
import { parsePositiveInteger } from '../utils/queryParams';
import { createBulkNotifications } from '../utils/notifications';
import { generatePlannedWorkOrderForPart } from '../utils/workOrderScheduler';
import { getAccessibleFacilityIds } from '../services/facilityScopeService';
import { isAdminRole } from '../config/rbac';

const router = Router();

class RunningHoursConflictError extends Error {
    readonly code = 'RUNNING_HOURS_CONFLICT';

    constructor() {
        super('The running-hours counter advanced before this reading was committed');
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

/**
 * POST /parts/:partId/running-hours
 * Record a new running hours reading for a part.
 * - Reading must be >= current running hours (counter cannot go backwards),
 *   unless an admin sends correction: true with a reason in notes and the
 *   counter value the dialog showed (expectedCurrent); the correction is
 *   logged with the previous value. A correction fixes a typo: it does not
 *   move nextMaintenanceHours.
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
            const { partId } = req.params;
            const { reading, notes, correction, expectedCurrent } = req.body;
            const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);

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
                sendRunningHoursError(res, 404, 'PART_NOT_FOUND', 'Part not found');
                return;
            }

            if (!part.runningHoursEnabled) {
                sendRunningHoursError(
                    res,
                    400,
                    'RUNNING_HOURS_DISABLED',
                    'Running hours tracking is not enabled for this part',
                );
                return;
            }

            // Reading must be >= current (counter can't go backwards) unless an admin corrects it on purpose.
            const isCorrection = reading < part.currentRunningHours;
            if (isCorrection && correction === true && !isAdminRole(user.role)) {
                sendRunningHoursError(res, 403, 'RUNNING_HOURS_CORRECTION_FORBIDDEN', 'Only an admin can correct a counter downwards');
                return;
            }
            if (isCorrection && correction === true && !notes?.trim()) {
                sendRunningHoursError(res, 400, 'RUNNING_HOURS_CORRECTION_REASON_REQUIRED', 'A reason is required to correct a counter downwards');
                return;
            }
            if (isCorrection && correction === true && expectedCurrent === undefined) {
                sendRunningHoursError(res, 400, 'RUNNING_HOURS_EXPECTED_CURRENT_REQUIRED', 'A correction must send the counter value it was based on');
                return;
            }
            if (expectedCurrent !== undefined && expectedCurrent !== part.currentRunningHours) {
                sendRunningHoursError(res, 409, 'RUNNING_HOURS_CONFLICT', 'The running-hours counter changed; refresh the part and retry');
                return;
            }
            if (isCorrection && correction !== true) {
                sendRunningHoursError(
                    res,
                    400,
                    'RUNNING_HOURS_READING_INVALID',
                    `Reading (${reading}) cannot be less than current running hours (${part.currentRunningHours})`,
                );
                return;
            }

            // Create log and update part in a transaction
            const result = await db.$transaction(async (tx: any) => {
                const recorder = await tx.user.findFirst({ where: { id: user.id }, select: { name: true } });

                // Create running hours log
                const log = await tx.runningHoursLog.create({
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

                // Advance the counter with a compare-and-set predicate. The
                // initial read above is only an authorization/UX snapshot;
                // concurrent readings must never be able to move the counter
                // backwards after a larger reading has committed.
                // A correction only applies while the counter still holds the value the admin's dialog showed.
                const counterUpdate = await tx.part.updateMany({
                    where: {
                        id: partId,
                        currentRunningHours: isCorrection ? expectedCurrent : { lte: reading },
                    },
                    data: { currentRunningHours: reading },
                });
                if (counterUpdate.count !== 1) {
                    throw new RunningHoursConflictError();
                }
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
                                reason: notes.trim(),
                                runningHoursLogId: log.id,
                                facilityId: part.system.facility.id,
                            },
                            facilityId: part.system.facility.id,
                            userId: user.id,
                            userNameSnapshot: recorder?.name ?? null,
                            companyId: user.companyId,
                        },
                    });
                }

                return log;
            });

            // Check if maintenance is due based on hours (fire-and-forget)
            try {
                if (part.nextMaintenanceHours !== null && part.nextMaintenanceHours !== undefined) {
                    const hoursRemaining = part.nextMaintenanceHours - reading;

                    if (hoursRemaining <= 0) {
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
                                    nextMaintenanceHours: part.nextMaintenanceHours,
                                    hoursOverdue: Math.abs(hoursRemaining)
                                },
                                user.companyId
                            );
                        }
                    } else if (hoursRemaining <= part.warningHoursBefore) {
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
                                    nextMaintenanceHours: part.nextMaintenanceHours,
                                    hoursRemaining: Math.round(hoursRemaining)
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
            if (part.nextMaintenanceHours != null && part.nextMaintenanceHours - reading <= part.warningHoursBefore) {
                try {
                    await generatePlannedWorkOrderForPart(user.companyId, partId);
                } catch (scheduleErr) {
                    logger.error('Failed to open planned work order after running hours reading', { error: scheduleErr, partId });
                }
            }

            res.status(201).json({ success: true, data: result });
        } catch (error) {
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

        const [logs, total] = await Promise.all([
            db.runningHoursLog.findMany({
                where: { partId },
                include: {
                    recordedBy: { select: { id: true, name: true } }
                },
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
