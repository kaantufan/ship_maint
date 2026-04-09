import { Worker, Job } from 'bullmq';
import { queueConnection, PredictionJobData, QUEUE_NAMES } from '../queues';
import { getTenantPrisma } from '../config/tenantPrisma';
import { prisma } from '../config/database';
import { predictFailure } from '../services/ai/failurePrediction';
import logger from '../config/logger';

// Worker configuration
const WORKER_CONFIG = {
    concurrency: parseInt(process.env.PREDICTION_WORKER_CONCURRENCY || '2', 10),
    limiter: {
        max: parseInt(process.env.PREDICTION_WORKER_RATE_MAX || '5', 10),
        duration: parseInt(process.env.PREDICTION_WORKER_RATE_DURATION || '60000', 10), // per minute
    },
};

// Thresholds for anomaly detection
const ANOMALY_THRESHOLDS = {
    MIN_WORK_ORDERS: 10,
    MAX_FAILURE_INTERVAL_DAYS: 90,
    COST_VARIANCE_THRESHOLD: 2.0, // Standard deviations
};

interface PredictionResult {
    success: boolean;
    partId: string;
    algorithm: string;
    predictions: Array<{
        type: string;
        value: number | string;
        confidence: number;
        unit?: string;
    }>;
    anomalies: Array<{
        type: string;
        description: string;
        severity: 'low' | 'medium' | 'high';
    }>;
    calculatedAt: Date;
    processingTimeMs: number;
    error?: string;
}

/**
 * Calculate MTBF (Mean Time Between Failures) for a part
 */
async function calculateMTBF(
    companyId: string,
    facilityId: string,
    partId: string,
    db: ReturnType<typeof getTenantPrisma>
): Promise<{ mtbf: number; confidence: number; dataPoints: number } | null> {
    try {
        // Get completed work orders for this part
        const workOrders = await db.workOrder.findMany({
            where: {
                companyId,
                facilityId,
                partId,
                status: 'COMPLETED',
                completedDate: { not: null },
            },
            orderBy: { completedDate: 'asc' },
            select: {
                completedDate: true,
                totalCost: true,
            },
        });

        if (workOrders.length < 2) {
            return null;
        }

        // Calculate intervals between consecutive completed work orders
        const intervals: number[] = [];
        for (let i = 1; i < workOrders.length; i++) {
            const prev = new Date(workOrders[i - 1].completedDate!).getTime();
            const curr = new Date(workOrders[i].completedDate!).getTime();
            const diffDays = (curr - prev) / (1000 * 60 * 60 * 24);
            if (diffDays > 0) {
                intervals.push(diffDays);
            }
        }

        if (intervals.length === 0) {
            return null;
        }

        // Calculate MTBF
        const mtbf = intervals.reduce((sum, v) => sum + v, 0) / intervals.length;

        // Calculate variance and standard deviation
        const variance = intervals.reduce((sum, v) => sum + Math.pow(v - mtbf, 2), 0) / intervals.length;
        const stdDev = Math.sqrt(variance);

        // Confidence based on coefficient of variation
        const cv = stdDev / mtbf;
        const confidence = Math.max(0.3, Math.min(0.95, 1 - cv));

        return {
            mtbf: Math.round(mtbf * 10) / 10,
            confidence: Math.round(confidence * 1000) / 1000,
            dataPoints: workOrders.length,
        };
    } catch (error) {
        logger.error('MTBF calculation failed', { companyId, partId, error });
        return null;
    }
}

/**
 * Detect anomalies in maintenance patterns
 */
async function detectAnomalies(
    companyId: string,
    facilityId: string,
    partId: string,
    db: ReturnType<typeof getTenantPrisma>
): Promise<Array<{ type: string; description: string; severity: 'low' | 'medium' | 'high' }>> {
    const anomalies: Array<{ type: string; description: string; severity: 'low' | 'medium' | 'high' }> = [];

    try {
        // Get recent work orders
        const recentWorkOrders = await db.workOrder.findMany({
            where: {
                companyId,
                facilityId,
                partId,
                status: 'COMPLETED',
                completedDate: {
                    gte: new Date(Date.now() - 365 * 24 * 60 * 60 * 1000), // Last year
                },
            },
            orderBy: { completedDate: 'desc' },
            select: {
                completedDate: true,
                totalCost: true,
                priority: true,
            },
        });

        if (recentWorkOrders.length < ANOMALY_THRESHOLDS.MIN_WORK_ORDERS) {
            return anomalies; // Not enough data
        }

        // Check for increasing frequency of failures
        const intervals: number[] = [];
        for (let i = 1; i < recentWorkOrders.length; i++) {
            const prev = new Date(recentWorkOrders[i - 1].completedDate!).getTime();
            const curr = new Date(recentWorkOrders[i].completedDate!).getTime();
            const diffDays = (curr - prev) / (1000 * 60 * 60 * 24);
            if (diffDays > 0) {
                intervals.push(diffDays);
            }
        }

        if (intervals.length >= 3) {
            const firstHalf = intervals.slice(0, Math.floor(intervals.length / 2));
            const secondHalf = intervals.slice(Math.floor(intervals.length / 2));

            const firstAvg = firstHalf.reduce((a, b) => a + b, 0) / firstHalf.length;
            const secondAvg = secondHalf.reduce((a, b) => a + b, 0) / secondHalf.length;

            // If average interval is decreasing (failures more frequent)
            if (secondAvg < firstAvg * 0.7) {
                anomalies.push({
                    type: 'INCREASING_FAILURE_RATE',
                    description: `Failure frequency increased by ${Math.round((1 - secondAvg / firstAvg) * 100)}%`,
                    severity: secondAvg < firstAvg * 0.5 ? 'high' : 'medium',
                });
            }
        }

        // Check for cost anomalies
        const costs: number[] = [];
        for (const wo of recentWorkOrders) {
            if (wo.totalCost !== null && wo.totalCost > 0) {
                costs.push(wo.totalCost);
            }
        }

        if (costs.length >= 5) {
            const avgCost = costs.reduce((a, b) => a + b, 0) / costs.length;
            const variance = costs.reduce((sum, v) => sum + Math.pow(v - avgCost, 2), 0) / costs.length;
            const stdDev = Math.sqrt(variance);

            const recentCosts = costs.slice(0, 3);
            for (const cost of recentCosts) {
                if (cost > avgCost + ANOMALY_THRESHOLDS.COST_VARIANCE_THRESHOLD * stdDev) {
                    anomalies.push({
                        type: 'COST_SPIKE',
                        description: `Recent maintenance cost ($${cost}) is ${Math.round((cost - avgCost) / avgCost * 100)}% above average`,
                        severity: 'medium',
                    });
                    break; // Only report once
                }
            }
        }

        // Check for critical priority spikes
        const criticalCount = recentWorkOrders.filter(wo => wo.priority === 'CRITICAL').length;
        const criticalRatio = criticalCount / recentWorkOrders.length;

        if (criticalRatio > 0.3) {
            anomalies.push({
                type: 'HIGH_CRITICAL_RATIO',
                description: `${Math.round(criticalRatio * 100)}% of recent work orders are critical priority`,
                severity: criticalRatio > 0.5 ? 'high' : 'medium',
            });
        }

    } catch (error) {
        logger.error('Anomaly detection failed', { companyId, partId, error });
    }

    return anomalies;
}

/**
 * Weibull analysis for reliability prediction
 */
async function weibullAnalysis(
    companyId: string,
    facilityId: string,
    partId: string,
    db: ReturnType<typeof getTenantPrisma>
): Promise<{ shape: number; scale: number; failureProbability: number; remainingLife: number } | null> {
    try {
        // Get all completed work orders
        const workOrders = await db.workOrder.findMany({
            where: {
                companyId,
                facilityId,
                partId,
                status: 'COMPLETED',
                completedDate: { not: null },
            },
            orderBy: { completedDate: 'asc' },
            select: { completedDate: true },
        });

        if (workOrders.length < 10) {
            return null;
        }

        // Calculate intervals
        const intervals: number[] = [];
        for (let i = 1; i < workOrders.length; i++) {
            const prev = new Date(workOrders[i - 1].completedDate!).getTime();
            const curr = new Date(workOrders[i].completedDate!).getTime();
            const diffDays = (curr - prev) / (1000 * 60 * 60 * 24);
            if (diffDays > 0) {
                intervals.push(diffDays);
            }
        }

        if (intervals.length < 5) {
            return null;
        }

        // MTBF = mean of intervals
        const mean = intervals.reduce((sum, v) => sum + v, 0) / intervals.length;

        // Standard deviation
        const variance = intervals.reduce((sum, v) => sum + Math.pow(v - mean, 2), 0) / intervals.length;
        const stdDev = Math.sqrt(variance);

        // Days since last work order
        const lastDate = new Date(workOrders[workOrders.length - 1].completedDate!).getTime();
        const daysSinceLast = (Date.now() - lastDate) / (1000 * 60 * 60 * 24);

        // Weibull parameters
        const coeffOfVar = stdDev > 0 ? mean / stdDev : 10;
        const shape = Math.pow(Math.max(coeffOfVar, 0.1), 1.086);
        const scale = mean;

        // Failure probability at current time: P(t) = 1 - exp(-(t / lambda)^k)
        const failureProbability = 1 - Math.exp(-Math.pow(daysSinceLast / scale, shape));

        // Remaining useful life (median)
        const medianLife = scale * Math.pow(-Math.log(0.5), 1 / shape);
        const remainingLife = Math.max(0, medianLife - daysSinceLast);

        return {
            shape: Math.round(shape * 100) / 100,
            scale: Math.round(scale * 10) / 10,
            failureProbability: Math.round(failureProbability * 1000) / 1000,
            remainingLife: Math.round(remainingLife * 10) / 10,
        };

    } catch (error) {
        logger.error('Weibull analysis failed', { companyId, partId, error });
        return null;
    }
}

/**
 * Save prediction results to database
 */
async function savePredictionResults(
    companyId: string,
    facilityId: string,
    partId: string,
    algorithm: string,
    predictions: Array<{ type: string; value: number | string; confidence: number }>
): Promise<void> {
    try {
        // Use base prisma for prediction results (not tenant-scoped in extension)
        for (const prediction of predictions) {
            await prisma.$executeRaw`
                INSERT INTO prediction_results (
                    id, company_id, facility_id, part_id, prediction_type, value, algorithm, confidence, calculated_at
                ) VALUES (
                    gen_random_uuid(),
                    ${companyId},
                    ${facilityId},
                    ${partId},
                    ${prediction.type},
                    ${JSON.stringify({ value: prediction.value, calculatedAt: new Date().toISOString() })}::jsonb,
                    ${algorithm},
                    ${prediction.confidence},
                    NOW()
                )
            `;
        }

        // Clean up old predictions (keep last 30 days)
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        await prisma.$executeRaw`
            DELETE FROM prediction_results
            WHERE company_id = ${companyId}
              AND facility_id = ${facilityId}
              AND part_id = ${partId}
              AND calculated_at < ${thirtyDaysAgo}
        `;

    } catch (error) {
        logger.error('Failed to save prediction results', { companyId, partId, error });
        throw error;
    }
}

/**
 * Main prediction processing handler
 */
async function processPredictionJob(job: Job<PredictionJobData>): Promise<PredictionResult> {
    const startTime = Date.now();
    const { partId, companyId, facilityId, algorithm, triggeredBy } = job.data;

    logger.info('Starting prediction calculation', {
        jobId: job.id,
        partId,
        companyId,
        facilityId,
        algorithm,
        triggeredBy,
    });

    await job.updateProgress(10);

    try {
        // Get tenant-scoped database
        const db = getTenantPrisma(companyId);

        // Verify part exists and belongs to tenant
        const part = await db.part.findFirst({
            where: {
                id: partId,
                system: { facilityId },
            },
            select: {
                id: true,
                name: true,
                systemId: true,
            },
        });

        if (!part) {
            throw new Error(`Part ${partId} not found or access denied`);
        }

        await job.updateProgress(30);

        const predictions: Array<{ type: string; value: number | string; confidence: number; unit?: string }> = [];
        let anomalies: Array<{ type: string; description: string; severity: 'low' | 'medium' | 'high' }> = [];

        // Run algorithm-specific calculations
        switch (algorithm) {
            case 'mtbf': {
                const mtbfResult = await calculateMTBF(companyId, facilityId, partId, db);
                if (mtbfResult) {
                    predictions.push({
                        type: 'MTBF',
                        value: mtbfResult.mtbf,
                        confidence: mtbfResult.confidence,
                        unit: 'days',
                    });
                    predictions.push({
                        type: 'DATA_POINTS',
                        value: mtbfResult.dataPoints,
                        confidence: 1.0,
                    });
                }
                break;
            }

            case 'weibull': {
                const weibullResult = await weibullAnalysis(companyId, facilityId, partId, db);
                if (weibullResult) {
                    predictions.push({
                        type: 'WEIBULL_SHAPE',
                        value: weibullResult.shape,
                        confidence: 0.85,
                    });
                    predictions.push({
                        type: 'WEIBULL_SCALE',
                        value: weibullResult.scale,
                        confidence: 0.85,
                        unit: 'days',
                    });
                    predictions.push({
                        type: 'FAILURE_PROBABILITY',
                        value: Math.round(weibullResult.failureProbability * 100),
                        confidence: 0.80,
                        unit: 'percent',
                    });
                    predictions.push({
                        type: 'REMAINING_USEFUL_LIFE',
                        value: weibullResult.remainingLife,
                        confidence: 0.75,
                        unit: 'days',
                    });
                }
                break;
            }

            case 'anomaly': {
                anomalies = await detectAnomalies(companyId, facilityId, partId, db);
                // Also include MTBF for context
                const mtbfResult = await calculateMTBF(companyId, facilityId, partId, db);
                if (mtbfResult) {
                    predictions.push({
                        type: 'MTBF',
                        value: mtbfResult.mtbf,
                        confidence: mtbfResult.confidence,
                        unit: 'days',
                    });
                }
                break;
            }

            default:
                throw new Error(`Unknown algorithm: ${algorithm}`);
        }

        await job.updateProgress(70);

        // Run anomaly detection for all algorithms
        if (algorithm !== 'anomaly') {
            anomalies = await detectAnomalies(companyId, facilityId, partId, db);
        }

        await job.updateProgress(80);

        // Save results to database
        if (predictions.length > 0) {
            await savePredictionResults(companyId, facilityId, partId, algorithm, predictions);
        }

        await job.updateProgress(100);

        const processingTimeMs = Date.now() - startTime;

        logger.info('Prediction calculation completed', {
            jobId: job.id,
            partId,
            algorithm,
            predictionsCount: predictions.length,
            anomaliesCount: anomalies.length,
            processingTimeMs,
        });

        return {
            success: true,
            partId,
            algorithm,
            predictions,
            anomalies,
            calculatedAt: new Date(),
            processingTimeMs,
        };

    } catch (error) {
        const processingTimeMs = Date.now() - startTime;
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';

        logger.error('Prediction calculation failed', {
            jobId: job.id,
            partId,
            algorithm,
            error: errorMessage,
            processingTimeMs,
        });

        throw error;
    }
}

/**
 * Create and configure the prediction processing worker
 */
export function createPredictionWorker(): Worker<PredictionJobData> {
    const worker = new Worker<PredictionJobData>(
        QUEUE_NAMES.PREDICTION_CALCULATION,
        processPredictionJob,
        {
            connection: queueConnection,
            concurrency: WORKER_CONFIG.concurrency,
            limiter: WORKER_CONFIG.limiter,
            autorun: false,
        }
    );

    // Event handlers
    worker.on('completed', (job, result) => {
        logger.info('Prediction worker job completed', {
            jobId: job.id,
            partId: job.data.partId,
            algorithm: job.data.algorithm,
            predictions: result.predictions.length,
            anomalies: result.anomalies.length,
        });
    });

    worker.on('failed', (job, err) => {
        logger.error('Prediction worker job failed', {
            jobId: job?.id,
            partId: job?.data.partId,
            algorithm: job?.data.algorithm,
            error: err.message,
            attempts: job?.attemptsMade,
        });
    });

    worker.on('error', (err) => {
        logger.error('Prediction worker error', { error: err.message });
    });

    worker.on('stalled', (jobId) => {
        logger.warn('Prediction job stalled', { jobId });
    });

    return worker;
}

// Export for testing
export {
    processPredictionJob,
    WORKER_CONFIG,
    calculateMTBF,
    detectAnomalies,
    weibullAnalysis,
    ANOMALY_THRESHOLDS,
};
