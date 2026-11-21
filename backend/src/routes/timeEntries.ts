import { Router, Request, Response } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import { authenticate, requireRole } from '../middleware';
import { getTenantPrisma } from '../config/tenantPrisma';
import { successResponse, errorResponse, ErrorCode } from '../utils/errors';
import logger from '../config/logger';
import * as timeEntryService from '../services/timeEntryService';
import { isRoleAtLeast } from '../config/rbac';
import { UserRole } from '@prisma/client';

const router = Router();

// ============================================
// POST /api/work-orders/:id/timer/start
// Start a timer for a work order
// ============================================
router.post(
    '/work-orders/:id/timer/start',
    authenticate,
    requireRole('TECHNICIAN'),
    [
        param('id').isUUID().withMessage('Valid work order ID required'),
        body('hourlyRate').optional().isFloat({ min: 0 }).withMessage('Hourly rate must be a positive number'),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const { id: workOrderId } = req.params;
            const { hourlyRate } = req.body;
            const userId = req.user!.id;
            const companyId = req.user!.companyId;

            const prisma = getTenantPrisma(companyId);

            const timeEntry = await timeEntryService.startTimer(prisma, {
                workOrderId,
                userId,
                hourlyRate,
                companyId});

            return successResponse(res, {
                timeEntry: timeEntryService.redactTimeEntryRates(timeEntry, req.user!.role),
                message: 'Timer started successfully'});
        } catch (error) {
            logger.error('Failed to start timer', { error, workOrderId: req.params.id });

            if (error instanceof timeEntryService.ActiveTimerExistsError) {
                return errorResponse(res, 409, error.message, ErrorCode.CONFLICT);
            }
            if (error instanceof timeEntryService.TimeEntryAccessError) {
                return errorResponse(res, 403, error.message, ErrorCode.FORBIDDEN);
            }
            if (error instanceof Error && error.message.includes('Work order not found')) {
                return errorResponse(res, 404, error.message, ErrorCode.NOT_FOUND);
            }
            if (error instanceof Error && error.message.includes('completed or cancelled')) {
                return errorResponse(res, 400, error.message, ErrorCode.BUSINESS_RULE);
            }

            return errorResponse(res, 500, 'Failed to start timer', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// POST /api/work-orders/:id/timer/stop
// Stop the active timer for a work order
// ============================================
router.post(
    '/work-orders/:id/timer/stop',
    authenticate,
    requireRole('TECHNICIAN'),
    [
        param('id').isUUID().withMessage('Valid work order ID required'),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const { id: workOrderId } = req.params;
            const userId = req.user!.id;
            const companyId = req.user!.companyId;

            const prisma = getTenantPrisma(companyId);

            // Find the active timer for this work order and user
            const activeTimer = await timeEntryService.getActiveTimer(prisma, userId, companyId, req.user!);

            if (!activeTimer || activeTimer.workOrderId !== workOrderId) {
                return errorResponse(
                    res,
                    404,
                    'No active timer found for this work order',
                    ErrorCode.NOT_FOUND
                );
            }

            const timeEntry = await timeEntryService.stopTimer(prisma, {
                timeEntryId: activeTimer.id,
                companyId}, req.user!);

            return successResponse(res, {
                timeEntry: timeEntryService.redactTimeEntryRates(timeEntry, req.user!.role),
                message: 'Timer stopped successfully'});
        } catch (error) {
            logger.error('Failed to stop timer', { error, workOrderId: req.params.id });

            if (error instanceof timeEntryService.TimerNotFoundError) {
                return errorResponse(res, 404, error.message, ErrorCode.NOT_FOUND);
            }
            if (error instanceof timeEntryService.TimeEntryAccessError) {
                return errorResponse(res, 403, error.message, ErrorCode.FORBIDDEN);
            }

            return errorResponse(res, 500, 'Failed to stop timer', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// GET /api/work-orders/:id/time-entries
// Get all time entries for a work order
// ============================================
router.get(
    '/work-orders/:id/time-entries',
    authenticate,
    requireRole('VIEWER'),
    [
        param('id').isUUID().withMessage('Valid work order ID required'),
        query('includeUser').optional().isBoolean(),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const { id: workOrderId } = req.params;
            const companyId = req.user!.companyId;
            const prisma = getTenantPrisma(companyId);

            const timeEntries = await timeEntryService.getTimeEntriesByWorkOrder(
                prisma,
                workOrderId,
                companyId,
                req.user!,
            );

            // Calculate cost summary
            const costSummary = await timeEntryService.calculateWorkOrderCosts(
                prisma,
                workOrderId,
                companyId,
                undefined,
                req.user!,
            );

            const canSeeRates = isRoleAtLeast(req.user!.role, UserRole.MANAGER);
            return successResponse(res, {
                timeEntries: timeEntries.map((entry) => timeEntryService.redactTimeEntryRates(entry, req.user!.role)),
                summary: canSeeRates ? costSummary : { ...costSummary, totalCost: undefined }});
        } catch (error) {
            logger.error('Failed to get time entries', { error, workOrderId: req.params.id });
            if (error instanceof timeEntryService.TimeEntryAccessError) {
                return errorResponse(res, 403, error.message, ErrorCode.FORBIDDEN);
            }
            return errorResponse(res, 500, 'Failed to get time entries', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// GET /api/time-entries/active
// Get the currently active timer for the user
// ============================================
router.get(
    '/time-entries/active',
    authenticate,
    async (req: Request, res: Response) => {
        try {
            const userId = req.user!.id;
            const companyId = req.user!.companyId;

            const prisma = getTenantPrisma(companyId);

            const activeTimer = await timeEntryService.getActiveTimer(prisma, userId, companyId, req.user!);

            if (!activeTimer) {
                return successResponse(res, {
                    hasActiveTimer: false,
                    timeEntry: null});
            }

            // Calculate elapsed time
            const elapsedMs = Date.now() - new Date(activeTimer.startTime).getTime();
            const elapsedMinutes = Math.floor(elapsedMs / 60000);

            return successResponse(res, {
                hasActiveTimer: true,
                timeEntry: timeEntryService.redactTimeEntryRates(activeTimer, req.user!.role),
                elapsedMinutes,
                elapsedFormatted: `${Math.floor(elapsedMinutes / 60)}h ${elapsedMinutes % 60}m`});
        } catch (error) {
            logger.error('Failed to get active timer', { error });
            if (error instanceof timeEntryService.TimeEntryAccessError) {
                return errorResponse(res, 403, error.message, ErrorCode.FORBIDDEN);
            }
            return errorResponse(res, 500, 'Failed to get active timer', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// PUT /api/time-entries/:id
// Update a time entry
// ============================================
router.put(
    '/time-entries/:id',
    authenticate,
    requireRole('TECHNICIAN'),
    [
        param('id').isUUID().withMessage('Valid time entry ID required'),
        body('startTime').optional().isISO8601().withMessage('Invalid start time format'),
        body('endTime').optional().isISO8601().withMessage('Invalid end time format'),
        body('hourlyRate').optional().isFloat({ min: 0 }).withMessage('Hourly rate must be positive'),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const { id: timeEntryId } = req.params;
            const { startTime, endTime, hourlyRate } = req.body;
            const companyId = req.user!.companyId;

            const prisma = getTenantPrisma(companyId);

            // Get existing entry to verify ownership
            const existingEntry = await timeEntryService.getTimeEntryById(
                prisma,
                timeEntryId,
                companyId,
                req.user!,
            );

            if (!existingEntry) {
                return errorResponse(res, 404, 'Time entry not found', ErrorCode.NOT_FOUND);
            }

            // Users can only edit their own entries unless they are managers/admins
            const isOwner = existingEntry.userId === req.user!.id;
            const isManagerOrAbove = ['MANAGER', 'ADMIN', 'SUPER_ADMIN'].includes(req.user!.role);

            if (!isOwner && !isManagerOrAbove) {
                return errorResponse(
                    res,
                    403,
                    'You can only edit your own time entries',
                    ErrorCode.FORBIDDEN
                );
            }

            const input: timeEntryService.UpdateTimeEntryInput = {
                ...(startTime && { startTime: new Date(startTime) }),
                ...(endTime !== undefined && { endTime: endTime ? new Date(endTime) : null }),
                ...(hourlyRate !== undefined && { hourlyRate })};

            const updatedEntry = await timeEntryService.updateTimeEntry(
                prisma,
                timeEntryId,
                companyId,
                input,
                req.user!,
            );

            return successResponse(res, {
                timeEntry: timeEntryService.redactTimeEntryRates(updatedEntry, req.user!.role),
                message: 'Time entry updated successfully'});
        } catch (error) {
            logger.error('Failed to update time entry', { error, timeEntryId: req.params.id });

            if (error instanceof timeEntryService.OverlappingTimeEntryError) {
                return errorResponse(res, 409, error.message, ErrorCode.CONFLICT);
            }
            if (error instanceof timeEntryService.TimeEntryAccessError) {
                return errorResponse(res, 403, error.message, ErrorCode.FORBIDDEN);
            }
            if (error instanceof Error && error.message.includes('Time entry not found')) {
                return errorResponse(res, 404, error.message, ErrorCode.NOT_FOUND);
            }

            return errorResponse(res, 500, 'Failed to update time entry', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// DELETE /api/time-entries/:id
// Delete a time entry
// ============================================
router.delete(
    '/time-entries/:id',
    authenticate,
    requireRole('TECHNICIAN'),
    [
        param('id').isUUID().withMessage('Valid time entry ID required'),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const { id: timeEntryId } = req.params;
            const companyId = req.user!.companyId;

            const prisma = getTenantPrisma(companyId);

            // Get existing entry to verify ownership
            const existingEntry = await timeEntryService.getTimeEntryById(
                prisma,
                timeEntryId,
                companyId,
                req.user!,
            );

            if (!existingEntry) {
                return errorResponse(res, 404, 'Time entry not found', ErrorCode.NOT_FOUND);
            }

            // Users can only delete their own entries unless they are managers/admins
            const isOwner = existingEntry.userId === req.user!.id;
            const isManagerOrAbove = ['MANAGER', 'ADMIN', 'SUPER_ADMIN'].includes(req.user!.role);

            if (!isOwner && !isManagerOrAbove) {
                return errorResponse(
                    res,
                    403,
                    'You can only delete your own time entries',
                    ErrorCode.FORBIDDEN
                );
            }

            await timeEntryService.deleteTimeEntry(prisma, timeEntryId, companyId, req.user!);

            return successResponse(res, {
                message: 'Time entry deleted successfully'});
        } catch (error) {
            logger.error('Failed to delete time entry', { error, timeEntryId: req.params.id });

            if (error instanceof timeEntryService.TimeEntryAccessError) {
                return errorResponse(res, 403, error.message, ErrorCode.FORBIDDEN);
            }

            if (error instanceof Error && error.message.includes('active timer')) {
                return errorResponse(res, 400, error.message, ErrorCode.BUSINESS_RULE);
            }

            return errorResponse(res, 500, 'Failed to delete time entry', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// GET /api/work-orders/:id/time-entries/costs
// Get detailed cost breakdown for a work order
// ============================================
router.get(
    '/work-orders/:id/time-entries/costs',
    authenticate,
    requireRole('MANAGER'),
    [
        param('id').isUUID().withMessage('Valid work order ID required'),
        query('currency').optional().isString().isLength({ min: 3, max: 3 }),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const { id: workOrderId } = req.params;
            const companyId = req.user!.companyId;
            const currency = (req.query.currency as string) || 'USD';

            const prisma = getTenantPrisma(companyId);

            const costSummary = await timeEntryService.calculateWorkOrderCosts(
                prisma,
                workOrderId,
                companyId,
                currency,
                req.user!,
            );

            // Get individual entries with costs
            const entries = await timeEntryService.getTimeEntriesByWorkOrder(
                prisma,
                workOrderId,
                companyId,
                req.user!,
            );

            // Calculate cost by user - fetch user info separately
            const userIds = [...new Set(entries.map(e => e.userId))];
            const users = await prisma.user.findMany({
                where: { id: { in: userIds }, companyId },
                select: { id: true, name: true, email: true }});
            const userMap = new Map(users.map(u => [u.id, u]));

            const costByUser = new Map<string, { name: string; totalCost: number; totalMinutes: number }>();
            for (const entry of entries) {
                const user = userMap.get(entry.userId);
                if (user) {
                    const existing = costByUser.get(entry.userId) || {
                        name: user.name,
                        totalCost: 0,
                        totalMinutes: 0};
                    existing.totalCost += entry.totalCost || 0;
                    existing.totalMinutes += entry.duration || 0;
                    costByUser.set(entry.userId, existing);
                }
            }

            return successResponse(res, {
                summary: costSummary,
                costByUser: Array.from(costByUser.entries()).map(([userId, data]) => ({
                    userId,
                    ...data})),
                timeEntries: entries});
        } catch (error) {
            logger.error('Failed to get cost breakdown', { error, workOrderId: req.params.id });
            if (error instanceof timeEntryService.TimeEntryAccessError) {
                return errorResponse(res, 403, error.message, ErrorCode.FORBIDDEN);
            }
            return errorResponse(res, 500, 'Failed to get cost breakdown', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// POST /api/work-orders/:id/timer/stop-by-id
// Stop a specific timer by ID (admin/manager only)
// ============================================
router.post(
    '/time-entries/:id/stop',
    authenticate,
    requireRole('MANAGER'),
    [
        param('id').isUUID().withMessage('Valid time entry ID required'),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const { id: timeEntryId } = req.params;
            const companyId = req.user!.companyId;

            const prisma = getTenantPrisma(companyId);

            const timeEntry = await timeEntryService.stopTimer(prisma, {
                timeEntryId,
                companyId}, req.user!);

            return successResponse(res, {
                timeEntry,
                message: 'Timer stopped successfully'});
        } catch (error) {
            logger.error('Failed to stop timer by ID', { error, timeEntryId: req.params.id });

            if (error instanceof timeEntryService.TimerNotFoundError) {
                return errorResponse(res, 404, error.message, ErrorCode.NOT_FOUND);
            }
            if (error instanceof timeEntryService.TimeEntryAccessError) {
                return errorResponse(res, 403, error.message, ErrorCode.FORBIDDEN);
            }

            return errorResponse(res, 500, 'Failed to stop timer', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// GET /api/time-entries/user/summary
// Get current user's time summary for a date range
// ============================================
router.get(
    '/time-entries/user/summary',
    authenticate,
    [
        query('startDate').optional().isISO8601(),
        query('endDate').optional().isISO8601(),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const userId = req.user!.id;
            const companyId = req.user!.companyId;

            const startDate = req.query.startDate
                ? new Date(req.query.startDate as string)
                : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000); // Default to last 30 days

            const endDate = req.query.endDate
                ? new Date(req.query.endDate as string)
                : new Date();

            const prisma = getTenantPrisma(companyId);

            const entries = await timeEntryService.getTimeEntriesByDateRange(
                prisma,
                userId,
                companyId,
                startDate,
                endDate,
                req.user!,
            );

            // Calculate totals
            let totalMinutes = 0;
            let totalCost = 0;
            const workOrderIds = new Set<string>();

            for (const entry of entries) {
                if (entry.duration) {
                    totalMinutes += entry.duration;
                }
                if (entry.totalCost) {
                    totalCost += entry.totalCost;
                }
                workOrderIds.add(entry.workOrderId);
            }

            return successResponse(res, {
                period: {
                    startDate: startDate.toISOString(),
                    endDate: endDate.toISOString()},
                summary: {
                    totalMinutes,
                    totalHours: parseFloat((totalMinutes / 60).toFixed(2)),
                    ...(isRoleAtLeast(req.user!.role, UserRole.MANAGER) && { totalCost: parseFloat(totalCost.toFixed(2)) }),
                    entryCount: entries.length,
                    workOrderCount: workOrderIds.size},
                entries: entries.map((entry) => timeEntryService.redactTimeEntryRates(entry, req.user!.role))});
        } catch (error) {
            logger.error('Failed to get user time summary', { error });
            return errorResponse(res, 500, 'Failed to get time summary', ErrorCode.INTERNAL_ERROR);
        }
    }
);

export default router;
