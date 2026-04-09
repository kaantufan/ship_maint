import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware';
import { requireRole } from '../middleware/requireRole';
import { body, param, query, validationResult } from 'express-validator';
import { successResponse, errorResponse, ErrorCode } from '../utils/errors';
import * as predictionService from '../services/predictionService';
import logger from '../config/logger';

const router = Router();

// ============================================
// GET /api/predictions/:partId - Get all predictions for a part
// ============================================
router.get(
    '/predictions/:partId',
    authenticate,
    requireRole('VIEWER'),
    [
        param('partId').isUUID(),
        query('includeMTBF').optional().isBoolean(),
        query('includeWeibull').optional().isBoolean(),
        query('includeTrend').optional().isBoolean(),
        query('includeAnomaly').optional().isBoolean(),
        query('sensorTypes').optional().isString(), // comma-separated
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const companyId = req.user!.companyId;
            const { partId } = req.params;

            const options = {
                includeMTBF: req.query.includeMTBF !== 'false',
                includeWeibull: req.query.includeWeibull !== 'false',
                includeTrend: req.query.includeTrend === 'true',
                includeAnomaly: req.query.includeAnomaly === 'true',
                sensorTypes: req.query.sensorTypes ? (req.query.sensorTypes as string).split(',') : undefined,
            };

            const predictions = await predictionService.generatePredictions(companyId, partId, options);

            return successResponse(res, predictions);
        } catch (error) {
            logger.error('Failed to generate predictions', { error, partId: req.params.partId });
            return errorResponse(res, 500, 'Failed to generate predictions', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// GET /api/predictions/:partId/health-score - Get quick health score
// ============================================
router.get(
    '/predictions/:partId/health-score',
    authenticate,
    requireRole('VIEWER'),
    [param('partId').isUUID()],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const companyId = req.user!.companyId;
            const { partId } = req.params;

            const healthScore = await predictionService.getHealthScore(companyId, partId);

            return successResponse(res, healthScore);
        } catch (error) {
            logger.error('Failed to get health score', { error, partId: req.params.partId });
            return errorResponse(res, 500, 'Failed to get health score', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// GET /api/predictions/:partId/history - Get prediction history
// ============================================
router.get(
    '/predictions/:partId/history',
    authenticate,
    requireRole('MANAGER'),
    [
        param('partId').isUUID(),
        query('predictionType').optional().isIn(['FAILURE_PROBABILITY', 'NEXT_FAILURE_DATE', 'MTBF', 'RUL', 'COST_FORECAST']),
        query('limit').optional().isInt({ min: 1, max: 100 }),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const companyId = req.user!.companyId;
            const { partId } = req.params;
            const predictionType = req.query.predictionType as string | undefined;
            const limit = parseInt(req.query.limit as string) || 50;

            const history = await predictionService.getPredictionHistory(companyId, partId, predictionType, limit);

            return successResponse(res, {
                partId,
                count: history.length,
                history,
            });
        } catch (error) {
            logger.error('Failed to get prediction history', { error, partId: req.params.partId });
            return errorResponse(res, 500, 'Failed to get prediction history', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// POST /api/predictions/batch - Batch predictions
// ============================================
router.post(
    '/predictions/batch',
    authenticate,
    requireRole('MANAGER'),
    async (req: Request, res: Response) => {
        try {
            const companyId = req.user!.companyId;
            const { partIds } = req.body;

            if (!Array.isArray(partIds) || partIds.length === 0 || partIds.length > 50) {
                return errorResponse(res, 400, '1-50 part IDs required', ErrorCode.VALIDATION_ERROR);
            }

            const results = await predictionService.generateBatchPredictions(companyId, partIds, {
                includeMTBF: true,
                includeWeibull: true,
                includeTrend: false,
                includeAnomaly: false,
            });

            // Convert Map to serializable object
            const serialized: Record<string, any> = {};
            for (const [partId, result] of results.entries()) {
                if (result instanceof Error) {
                    serialized[partId] = { error: result.message };
                } else {
                    serialized[partId] = result;
                }
            }

            return successResponse(res, {
                requested: partIds.length,
                completed: results.size,
                results: serialized,
            });
        } catch (error) {
            logger.error('Failed to generate batch predictions', { error });
            return errorResponse(res, 500, 'Failed to generate batch predictions', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// GET /api/predictions/dashboard/summary - Dashboard summary
// ============================================
router.get(
    '/predictions/dashboard/summary',
    authenticate,
    requireRole('VIEWER'),
    async (req: Request, res: Response) => {
        try {
            const companyId = req.user!.companyId;
            const db = (await import('../config/tenantPrisma')).getTenantPrisma(companyId);

            // Get high-risk parts (health score < 50)
            const parts = await db.part.findMany({
                where: { companyId, deletedAt: null },
                take: 100,
            });

            // Calculate health scores for all parts (this could be optimized with caching)
            const healthScores: { partId: string; score: number; status: string }[] = [];
            
            for (const part of parts.slice(0, 20)) { // Limit to 20 for performance
                try {
                    const score = await predictionService.getHealthScore(companyId, part.id);
                    healthScores.push({
                        partId: part.id,
                        score: score.score,
                        status: score.status,
                    });
                } catch {
                    // Skip parts that fail
                }
            }

            // Sort by score ascending (lowest first = highest risk)
            healthScores.sort((a, b) => a.score - b.score);

            const criticalCount = healthScores.filter(h => h.status === 'critical').length;
            const warningCount = healthScores.filter(h => h.status === 'warning').length;
            const healthyCount = healthScores.filter(h => h.status === 'healthy').length;

            return successResponse(res, {
                summary: {
                    totalMonitored: healthScores.length,
                    criticalCount,
                    warningCount,
                    healthyCount,
                },
                highRiskParts: healthScores.slice(0, 5),
            });
        } catch (error) {
            logger.error('Failed to get dashboard summary', { error });
            return errorResponse(res, 500, 'Failed to get dashboard summary', ErrorCode.INTERNAL_ERROR);
        }
    }
);

// ============================================
// POST /api/predictions/calculate - Trigger manual prediction calculation
// ============================================
router.post(
    '/predictions/calculate',
    authenticate,
    requireRole('MANAGER'),
    [
        body('partId').isUUID().withMessage('Valid part ID required'),
        body('force').optional().isBoolean().withMessage('Force must be a boolean'),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return errorResponse(res, 400, 'Validation failed', ErrorCode.VALIDATION_ERROR);
            }

            const companyId = req.user!.companyId;
            const { partId, force = false } = req.body;

            // Check if we have recent predictions (unless force=true)
            if (!force) {
                const recentHistory = await predictionService.getPredictionHistory(
                    companyId,
                    partId,
                    undefined,
                    1
                );

                if (recentHistory.length > 0) {
                    const lastPrediction = recentHistory[0];
                    const hoursSinceLastPrediction =
                        (Date.now() - new Date(lastPrediction.createdAt).getTime()) / (1000 * 60 * 60);

                    if (hoursSinceLastPrediction < 1) {
                        return errorResponse(
                            res,
                            429,
                            `Predictions were calculated ${Math.floor(hoursSinceLastPrediction * 60)} minutes ago. Use force=true to override.`,
                            ErrorCode.RATE_LIMITED
                        );
                    }
                }
            }

            // Generate fresh predictions
            const predictions = await predictionService.generatePredictions(companyId, partId, {
                includeMTBF: true,
                includeWeibull: true,
                includeTrend: true,
                includeAnomaly: true,
            });

            logger.info('Manual prediction calculation triggered', {
                companyId,
                partId,
                triggeredBy: req.user!.id,
            });

            return successResponse(res, {
                predictions,
                message: 'Predictions calculated successfully',
                calculatedAt: new Date().toISOString(),
            });
        } catch (error) {
            logger.error('Failed to calculate predictions', { error, partId: req.body?.partId });
            return errorResponse(res, 500, 'Failed to calculate predictions', ErrorCode.INTERNAL_ERROR);
        }
    }
);

export default router;
