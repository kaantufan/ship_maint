import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, validateRunningHoursLog } from '../middleware';
import { UserRole, NotificationType } from '@prisma/client';
import logger from '../config/logger';
import { createBulkNotifications } from '../utils/notifications';
import { BusinessRuleError } from '../services/workOrderService';

const router = Router();

/**
 * POST /parts/:partId/running-hours
 * Record a new running hours reading for a part.
 * - Reading must be >= current running hours (counter cannot go backwards)
 * - Triggers RUNNING_HOURS_DUE notification if threshold reached
 */
router.post('/:partId/running-hours',
    authenticate,
    validateRunningHoursLog,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const { partId } = req.params;
            const { reading, notes } = req.body;

            // Find part and verify access
            const part = await db.part.findFirst({
                where: { id: partId },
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
                res.status(404).json({ success: false, error: 'Part not found' });
                return;
            }

            if (!part.runningHoursEnabled) {
                res.status(400).json({ success: false, error: 'Running hours tracking is not enabled for this part' });
                return;
            }

            // Personnel must have part assignment
            if (user.role === UserRole.TECHNICIAN) {
                const hasAccess = part.assignments.some(a => a.userId === user.id);
                if (!hasAccess) {
                    res.status(403).json({ success: false, error: 'No access to this part' });
                    return;
                }
            }

            // Reading must be >= current (counter can't go backwards)
            if (reading < part.currentRunningHours) {
                res.status(400).json({
                    success: false,
                    error: `Reading (${reading}) cannot be less than current running hours (${part.currentRunningHours})`
                });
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

                // Update part's current running hours
                await tx.part.update({
                    where: { id: partId },
                    data: { currentRunningHours: reading }
                });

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

            res.status(201).json({ success: true, data: result });
        } catch (error) {
            logger.error('Error recording running hours', { error });
            res.status(500).json({ success: false, error: 'Failed to record running hours' });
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
        const { limit = 50, page = 1 } = req.query;

        // Verify part exists
        const part = await db.part.findFirst({
            where: { id: partId }
        });

        if (!part) {
            res.status(404).json({ success: false, error: 'Part not found' });
            return;
        }

        const skip = (Number(page) - 1) * Number(limit);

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
        res.status(500).json({ success: false, error: 'Failed to fetch running hours logs' });
    }
});

export default router;
