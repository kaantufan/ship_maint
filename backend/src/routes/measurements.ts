import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware';
import { requireRole } from '../middleware/requireRole';
import { body, param, query, validationResult } from 'express-validator';
import { successResponse, errorResponse, ErrorCode } from '../utils/errors';
import * as measurementService from '../services/measurementService';
import logger from '../config/logger';
import { isAdminRole } from '../config/rbac';
import {
    assertFacilityAccess,
    getAccessiblePartFacilityId,
    getAssignedFacilityIds,
} from '../middleware/facilityAccess';

const router = Router();

// ============================================
// GET /api/v1/measurements - List measurements (manual) with filters
// ============================================
router.get(
    '/',
    authenticate,
    requireRole('VIEWER'),
    [
        query('partId').optional().isUUID(),
        query('sensorType').optional().isIn(['TEMPERATURE', 'VIBRATION', 'PRESSURE', 'HUMIDITY', 'CURRENT', 'RPM', 'CUSTOM']),
        query('facilityId').optional().isUUID(),
        query('startDate').optional().isISO8601(),
        query('endDate').optional().isISO8601(),
        query('limit').optional().isInt({ min: 1, max: 1000 }),
        query('offset').optional().isInt({ min: 0 }),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const companyId = req.user!.companyId;
            const {
                partId,
                sensorType,
                facilityId,
                startDate,
                endDate,
                limit = '100',
                offset = '0'} = req.query;

            const { getTenantPrisma } = await import('../config/tenantPrisma');
            const prisma = getTenantPrisma(companyId);

            const where: any = { companyId };

            if (partId) where.partId = partId as string;
            if (sensorType) where.sensorType = sensorType as string;
            if (facilityId) {
                if (!(await assertFacilityAccess(req.user!, facilityId as string))) {
                    return errorResponse(res, 403, 'Facility access denied', ErrorCode.FORBIDDEN);
                }
                where.facilityId = facilityId as string;
            } else if (!isAdminRole(req.user!.role)) {
                where.facilityId = { in: await getAssignedFacilityIds(req.user!) };
            }

            if (startDate || endDate) {
                where.recordedAt = {};
                if (startDate) where.recordedAt.gte = new Date(startDate as string);
                if (endDate) where.recordedAt.lte = new Date(endDate as string);
            }

            const [readings, total] = await Promise.all([
                prisma.sensorReading.findMany({
                    where,
                    orderBy: { recordedAt: 'desc' },
                    take: parseInt(limit as string),
                    skip: parseInt(offset as string)}),
                prisma.sensorReading.count({ where }),
            ]);

            return successResponse(res, {
                readings,
                pagination: {
                    total,
                    limit: parseInt(limit as string),
                    offset: parseInt(offset as string),
                    hasMore: parseInt(offset as string) + readings.length < total},
                filters: {
                    partId,
                    sensorType,
                    facilityId,
                    startDate,
                    endDate}});
        } catch (error) {
            logger.error('Failed to get measurements', { error });
            return errorResponse(res, 500, 'Failed to get measurements', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// POST /api/v1/measurements - Create measurement (manual entry)
// ============================================
router.post(
    '/',
    authenticate,
    requireRole('TECHNICIAN'),
    [
        body('partId').isUUID().withMessage('Valid part ID required'),
        body('sensorType').isIn(['TEMPERATURE', 'VIBRATION', 'PRESSURE', 'HUMIDITY', 'CURRENT', 'RPM', 'CUSTOM']),
        body('value').isNumeric().withMessage('Value must be numeric'),
        body('unit').isString().notEmpty().withMessage('Unit is required'),
        body('recordedAt').optional().isISO8601(),
        body('metadata').optional().isObject(),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const companyId = req.user!.companyId;
            const userId = req.user!.id;
            const facilityId = await getAccessiblePartFacilityId(req.user!, req.body.partId);
            if (!facilityId) {
                return errorResponse(res, 403, 'Part or facility access denied', ErrorCode.FORBIDDEN);
            }

            const { reading } = await measurementService.createSensorReading(
                companyId,
                facilityId,
                userId,
                req.body
            );

            return successResponse(res, { reading });
        } catch (error) {
            logger.error('Failed to create measurement', {
                requestId: req.requestId,
                companyId: req.user?.companyId,
                userId: req.user?.id,
                errorType: error instanceof Error ? error.name : typeof error,
            });
            return errorResponse(res, 500, 'Failed to create measurement', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// GET /api/v1/measurements/:partId/history - Get measurement history
// ============================================
router.get(
    '/:partId/history',
    authenticate,
    requireRole('VIEWER'),
    [
        param('partId').isUUID(),
        query('sensorType').optional().isString(),
        query('limit').optional().isInt({ min: 1, max: 1000 }),
        query('startDate').optional().isISO8601(),
        query('endDate').optional().isISO8601(),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const companyId = req.user!.companyId;
            const { partId } = req.params;
            const sensorType = req.query.sensorType as string | undefined;
            const limit = parseInt(req.query.limit as string) || 100;
            const startDate = req.query.startDate ? new Date(req.query.startDate as string) : undefined;
            const endDate = req.query.endDate ? new Date(req.query.endDate as string) : undefined;

            if (!(await getAccessiblePartFacilityId(req.user!, partId))) {
                return errorResponse(res, 403, 'Part or facility access denied', ErrorCode.FORBIDDEN);
            }

            const history = await measurementService.getSensorHistory(
                companyId,
                partId,
                sensorType,
                limit,
                startDate,
                endDate
            );

            return successResponse(res, {
                partId,
                sensorType: sensorType || 'all',
                count: history.length,
                readings: history});
        } catch (error) {
            logger.error('Failed to get measurement history', { error, partId: req.params.partId });
            return errorResponse(res, 500, 'Failed to get measurement history', ErrorCode.INTERNAL_ERROR);
        }
    }
);

export default router;
