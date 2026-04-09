import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware';
import { requireRole } from '../middleware/requireRole';
import { body, param, query, validationResult } from 'express-validator';
import { successResponse, errorResponse, ErrorCode } from '../utils/errors';
import * as sensorService from '../services/sensorService';
import logger from '../config/logger';

const router = Router();

// ============================================
// GET /api/sensor-readings - List sensor readings with filters
// ============================================
router.get(
    '/sensor-readings',
    authenticate,
    requireRole('VIEWER'),
    [
        query('partId').optional().isUUID(),
        query('sensorType').optional().isIn(['TEMPERATURE', 'VIBRATION', 'PRESSURE', 'HUMIDITY', 'CURRENT', 'RPM', 'CUSTOM']),
        query('facilityId').optional().isUUID(),
        query('source').optional().isIn(['MANUAL', 'API', 'MQTT']),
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
                source,
                startDate,
                endDate,
                limit = '100',
                offset = '0',
            } = req.query;

            const { getTenantPrisma } = await import('../config/tenantPrisma');
            const prisma = getTenantPrisma(companyId);

            const where: any = { companyId };

            if (partId) where.partId = partId as string;
            if (sensorType) where.sensorType = sensorType as string;
            if (facilityId) where.facilityId = facilityId as string;
            if (source) where.source = source as string;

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
                    skip: parseInt(offset as string),
                }),
                prisma.sensorReading.count({ where }),
            ]);

            return successResponse(res, {
                readings,
                pagination: {
                    total,
                    limit: parseInt(limit as string),
                    offset: parseInt(offset as string),
                    hasMore: parseInt(offset as string) + readings.length < total,
                },
                filters: {
                    partId,
                    sensorType,
                    facilityId,
                    source,
                    startDate,
                    endDate,
                },
            });
        } catch (error) {
            logger.error('Failed to get sensor readings', { error });
            return errorResponse(res, 500, 'Failed to get sensor readings', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// POST /api/sensor-readings - Create sensor reading
// ============================================
router.post(
    '/sensor-readings',
    authenticate,
    requireRole('TECHNICIAN'),
    [
        body('partId').isUUID().withMessage('Valid part ID required'),
        body('sensorType').isIn(['TEMPERATURE', 'VIBRATION', 'PRESSURE', 'HUMIDITY', 'CURRENT', 'RPM', 'CUSTOM']),
        body('value').isNumeric().withMessage('Value must be numeric'),
        body('unit').isString().notEmpty().withMessage('Unit is required'),
        body('recordedAt').optional().isISO8601(),
        body('source').optional().isIn(['MANUAL', 'API', 'MQTT']),
        body('metadata').optional().isObject(),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const companyId = req.user!.companyId;
            const facilityId = req.facility?.id || null;
            const userId = req.user!.id;

            const { reading, alerts, anomalyResult } = await sensorService.createSensorReading(
                companyId,
                facilityId,
                userId,
                req.body
            );

            return successResponse(res, {
                reading,
                alertsGenerated: alerts.length,
                anomalyDetected: anomalyResult?.isAnomaly || false,
                anomalyResult,
            });
        } catch (error) {
            logger.error('Failed to create sensor reading', { error, body: req.body });
            return errorResponse(res, 500, 'Failed to create sensor reading', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// GET /api/sensor-readings/:partId/history - Get sensor history
// ============================================
router.get(
    '/sensor-readings/:partId/history',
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

            const history = await sensorService.getSensorHistory(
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
                readings: history,
            });
        } catch (error) {
            logger.error('Failed to get sensor history', { error, partId: req.params.partId });
            return errorResponse(res, 500, 'Failed to get sensor history', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// GET /api/sensor-readings/:partId/stats - Get sensor statistics
// ============================================
router.get(
    '/sensor-readings/:partId/stats',
    authenticate,
    requireRole('VIEWER'),
    [
        param('partId').isUUID(),
        query('sensorType').isString().notEmpty(),
        query('period').optional().isIn(['1h', '24h', '7d', '30d']),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const companyId = req.user!.companyId;
            const { partId } = req.params;
            const sensorType = req.query.sensorType as string;
            const period = (req.query.period as '1h' | '24h' | '7d' | '30d') || '24h';

            const stats = await sensorService.getSensorStats(companyId, partId, sensorType, period);

            return successResponse(res, {
                partId,
                sensorType,
                period,
                stats,
            });
        } catch (error) {
            logger.error('Failed to get sensor stats', { error, partId: req.params.partId });
            return errorResponse(res, 500, 'Failed to get sensor stats', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// POST /api/sensor-thresholds - Create/update threshold
// ============================================
router.post(
    '/sensor-thresholds',
    authenticate,
    requireRole('MANAGER'),
    [
        body('partId').isUUID(),
        body('sensorType').isIn(['TEMPERATURE', 'VIBRATION', 'PRESSURE', 'HUMIDITY', 'CURRENT', 'RPM', 'CUSTOM']),
        body('minValue').optional().isNumeric(),
        body('maxValue').optional().isNumeric(),
        body('warningThreshold').optional().isNumeric(),
        body('criticalThreshold').optional().isNumeric(),
        body('enabled').optional().isBoolean(),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const companyId = req.user!.companyId;
            const facilityId = req.facility?.id || null;

            const threshold = await sensorService.setThreshold(companyId, facilityId, req.body);

            return successResponse(res, threshold);
        } catch (error) {
            logger.error('Failed to set threshold', { error, body: req.body });
            return errorResponse(res, 500, 'Failed to set threshold', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// PUT /api/sensor-thresholds/:id - Update threshold
// ============================================
router.put(
    '/sensor-thresholds/:id',
    authenticate,
    requireRole('MANAGER'),
    [
        param('id').isUUID(),
        body('minValue').optional().isNumeric(),
        body('maxValue').optional().isNumeric(),
        body('warningThreshold').optional().isNumeric(),
        body('criticalThreshold').optional().isNumeric(),
        body('enabled').optional().isBoolean(),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const companyId = req.user!.companyId;
            const facilityId = req.facility?.id || null;
            const { id } = req.params;

            const { getTenantPrisma } = await import('../config/tenantPrisma');
            const prisma = getTenantPrisma(companyId);

            // Verify threshold exists and belongs to company
            const existing = await prisma.sensorThreshold.findFirst({
                where: { id, companyId },
            });

            if (!existing) {
                return errorResponse(res, 404, 'Threshold not found', ErrorCode.NOT_FOUND);
            }

            const { minValue, maxValue, warningThreshold, criticalThreshold, enabled } = req.body;

            const threshold = await prisma.sensorThreshold.update({
                where: { id },
                data: {
                    ...(minValue !== undefined && { minValue }),
                    ...(maxValue !== undefined && { maxValue }),
                    ...(warningThreshold !== undefined && { warningThreshold }),
                    ...(criticalThreshold !== undefined && { criticalThreshold }),
                    ...(enabled !== undefined && { enabled }),
                    facilityId,
                },
            });

            logger.info('Threshold updated', { thresholdId: id, companyId });

            return successResponse(res, threshold);
        } catch (error) {
            logger.error('Failed to update threshold', { error, thresholdId: req.params.id });
            return errorResponse(res, 500, 'Failed to update threshold', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// GET /api/sensor-thresholds/:partId - Get thresholds
// ============================================
router.get(
    '/sensor-thresholds/:partId',
    authenticate,
    requireRole('VIEWER'),
    [
        param('partId').isUUID(),
        query('sensorType').optional().isString(),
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

            const thresholds = await sensorService.getThresholds(companyId, partId, sensorType);

            return successResponse(res, { partId, thresholds });
        } catch (error) {
            logger.error('Failed to get thresholds', { error, partId: req.params.partId });
            return errorResponse(res, 500, 'Failed to get thresholds', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// POST /api/sensor-readings/bulk - Bulk import
// ============================================
router.post(
    '/sensor-readings/bulk',
    authenticate,
    requireRole('MANAGER'),
    [
        body('readings').isArray({ min: 1, max: 1000 }).withMessage('1-1000 readings required'),
        body('readings.*.partId').isUUID(),
        body('readings.*.sensorType').isIn(['TEMPERATURE', 'VIBRATION', 'PRESSURE', 'HUMIDITY', 'CURRENT', 'RPM', 'CUSTOM']),
        body('readings.*.value').isNumeric(),
        body('readings.*.unit').isString(),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const companyId = req.user!.companyId;
            const facilityId = req.facility?.id || null;
            const userId = req.user!.id;

            const result = await sensorService.importSensorReadings(
                companyId,
                facilityId,
                userId,
                req.body.readings
            );

            return successResponse(res, result);
        } catch (error) {
            logger.error('Failed to bulk import sensor readings', { error });
            return errorResponse(res, 500, 'Failed to import readings', ErrorCode.INTERNAL_ERROR);
        }
    }
);

export default router;
