import { getTenantPrisma } from '../config/tenantPrisma';
import logger from '../config/logger';
import { cache, cacheKey } from '../config/cache';
import * as mtbfCalculator from './prediction/mtbfCalculator';
import * as weibullAnalysis from './prediction/weibullAnalysis';
import * as trendAnalysis from './prediction/trendAnalysis';
import * as anomalyDetector from './prediction/anomalyDetector';

// ============================================
// Types & Interfaces
// ============================================

export interface PredictionResult {
    partId: string;
    predictions: {
        type: 'MTBF' | 'WEIBULL' | 'TREND' | 'ANOMALY' | 'HEALTH_SCORE';
        result: any;
        confidence: number;
        shadowMode: boolean;
        generatedAt: Date;
    }[];
    overallHealthScore: number;
    recommendations: string[];
}

export interface HealthScoreComponents {
    mtbfScore: number;
    weibullReliability: number;
    trendDirection: number;
    anomalyPenalty: number;
    maintenanceCompliance: number;
}

// ============================================
// Shadow Mode Configuration
// ============================================

const SHADOW_MODE_PERIOD_DAYS = 90;

/**
 * Check if predictions should be in shadow mode for a part
 * Shadow mode is active for first 90 days of data collection
 */
async function isShadowMode(companyId: string, partId: string): Promise<boolean> {
    const db = getTenantPrisma(companyId);
    
    // Get first sensor reading or maintenance record
    const firstReading = await db.sensorReading.findFirst({
        where: { partId, companyId },
        orderBy: { recordedAt: 'asc' },
    });

    const firstMaintenance = await db.maintenanceRecord.findFirst({
        where: { partId, companyId },
        orderBy: { performedDate: 'asc' },
    });

    const firstWorkOrder = await db.workOrder.findFirst({
        where: { partId, companyId, status: 'COMPLETED' },
        orderBy: { completedDate: 'asc' },
    });

    // Find earliest date
    const dates: Date[] = [];
    if (firstReading) dates.push(firstReading.recordedAt);
    if (firstMaintenance) dates.push(firstMaintenance.performedDate);
    if (firstWorkOrder && firstWorkOrder.completedDate) dates.push(firstWorkOrder.completedDate);

    if (dates.length === 0) return true; // No data yet, shadow mode

    const earliestDate = new Date(Math.min(...dates.map(d => d.getTime())));
    const daysSinceStart = (Date.now() - earliestDate.getTime()) / (1000 * 60 * 60 * 24);

    return daysSinceStart < SHADOW_MODE_PERIOD_DAYS;
}

// ============================================
// Main Prediction Orchestrator
// ============================================

/**
 * Generate comprehensive predictions for a part
 */
export async function generatePredictions(
    companyId: string,
    partId: string,
    options: {
        includeMTBF?: boolean;
        includeWeibull?: boolean;
        includeTrend?: boolean;
        includeAnomaly?: boolean;
        sensorTypes?: string[];
    } = {}
): Promise<PredictionResult> {
    const opts = {
        includeMTBF: true,
        includeWeibull: true,
        includeTrend: true,
        includeAnomaly: true,
        ...options,
    };

    const cacheK = cacheKey(companyId, 'predictions', partId, JSON.stringify(opts));
    const cached = cache.get<PredictionResult>(cacheK);
    if (cached) return cached;

    const db = getTenantPrisma(companyId);
    const shadowMode = await isShadowMode(companyId, partId);

    const predictions: PredictionResult['predictions'] = [];
    const recommendations: string[] = [];

    try {
        // Get part with current state
        const part = await db.part.findUnique({
            where: { id: partId, companyId },
            include: {
                system: { include: { facility: true } },
                maintenanceRecords: {
                    where: { status: 'APPROVED' },
                    orderBy: { performedDate: 'desc' },
                },
            },
        });

        if (!part) {
            throw new Error('Part not found');
        }

        // ========================================
        // MTBF Prediction
        // ========================================
        if (opts.includeMTBF) {
            try {
                const failureRecords = await getFailureRecords(companyId, partId);
                
                if (failureRecords.length >= 5) {
                    const mtbfResult = mtbfCalculator.calculateMTBF(
                        failureRecords,
                        part.currentRunningHours
                    );

                    predictions.push({
                        type: 'MTBF',
                        result: mtbfResult,
                        confidence: mtbfResult.confidence,
                        shadowMode,
                        generatedAt: new Date(),
                    });

                    // Generate recommendations
                    if (mtbfResult.failureProbability30Days > 0.7) {
                        recommendations.push(`High failure probability (${(mtbfResult.failureProbability30Days * 100).toFixed(0)}%) in next 30 days. Schedule maintenance.`);
                    }
                    if (mtbfResult.trend === 'degrading') {
                        recommendations.push('MTBF trend is degrading. Investigate root causes.');
                    }

                    // Store prediction log
                    await db.predictionLog.create({
                        data: {
                            partId,
                            facilityId: part.system.facilityId,
                            predictionType: 'MTBF',
                            value: mtbfResult.mtbf,
                            confidence: mtbfResult.confidence,
                            shadowMode,
                            metadata: mtbfResult,
                            companyId,
                        },
                    });
                }
            } catch (error) {
                logger.warn('MTBF prediction failed', { companyId, partId, error: String(error) });
            }
        }

        // ========================================
        // Weibull Analysis
        // ========================================
        if (opts.includeWeibull) {
            try {
                const failureTimes = await getFailureTimes(companyId, partId);
                
                if (failureTimes.length >= 3) {
                    const weibullResult = weibullAnalysis.performWeibullAnalysis(
                        failureTimes,
                        part.currentRunningHours
                    );

                    predictions.push({
                        type: 'WEIBULL',
                        result: weibullResult,
                        confidence: weibullResult.confidence,
                        shadowMode,
                        generatedAt: new Date(),
                    });

                    // Generate recommendations
                    if (weibullResult.failureProbability > 0.5) {
                        recommendations.push(`Weibull analysis shows ${(weibullResult.failureProbability * 100).toFixed(0)}% failure probability. Plan maintenance soon.`);
                    }
                    if (weibullResult.parameters.shape < 1) {
                        recommendations.push('Decreasing failure rate detected (infant mortality). Monitor for burn-in completion.');
                    }

                    // Store prediction log
                    await db.predictionLog.create({
                        data: {
                            partId,
                            facilityId: part.system.facilityId,
                            predictionType: 'RUL',
                            value: weibullResult.meanLife - part.currentRunningHours,
                            confidence: weibullResult.confidence,
                            shadowMode,
                            metadata: weibullResult,
                            companyId,
                        },
                    });
                }
            } catch (error) {
                logger.warn('Weibull prediction failed', { companyId, partId, error: String(error) });
            }
        }

        // ========================================
        // Trend Analysis
        // ========================================
        if (opts.includeTrend && opts.sensorTypes) {
            for (const sensorType of opts.sensorTypes) {
                try {
                    const readings = await db.sensorReading.findMany({
                        where: {
                            partId,
                            sensorType: sensorType as any,
                            companyId,
                        },
                        orderBy: { recordedAt: 'asc' },
                        take: 100,
                    });

                    if (readings.length >= 5) {
                        const dataPoints: trendAnalysis.DataPoint[] = readings.map(r => ({
                            timestamp: r.recordedAt,
                            value: r.value,
                        }));

                        const trendResult = trendAnalysis.analyzeTrend(dataPoints, 30);

                        predictions.push({
                            type: 'TREND',
                            result: { sensorType, ...trendResult },
                            confidence: trendResult.confidence,
                            shadowMode,
                            generatedAt: new Date(),
                        });

                        // Generate recommendations
                        if (trendResult.trendDirection === 'increasing' && trendResult.trendStrength === 'strong') {
                            recommendations.push(`${sensorType} shows strong increasing trend. Investigate before threshold breach.`);
                        }

                        // Store prediction log
                        await db.predictionLog.create({
                            data: {
                                partId,
                                facilityId: part.system.facilityId,
                                predictionType: 'FAILURE_PROBABILITY',
                                value: trendResult.slope,
                                confidence: trendResult.confidence,
                                shadowMode,
                                metadata: { sensorType, trend: trendResult },
                                companyId,
                            },
                        });
                    }
                } catch (error) {
                    logger.warn('Trend prediction failed', { companyId, partId, sensorType, error: String(error) });
                }
            }
        }

        // ========================================
        // Anomaly Detection
        // ========================================
        if (opts.includeAnomaly && opts.sensorTypes) {
            for (const sensorType of opts.sensorTypes) {
                try {
                    const recentReadings = await db.sensorReading.findMany({
                        where: {
                            partId,
                            sensorType: sensorType as any,
                            companyId,
                        },
                        orderBy: { recordedAt: 'desc' },
                        take: 20,
                    });

                    if (recentReadings.length >= 5) {
                        const latest = recentReadings[0];
                        const historical = recentReadings.slice(1);

                        const anomalyResult = anomalyDetector.detectAnomaly(
                            {
                                timestamp: latest.recordedAt,
                                value: latest.value,
                                sensorId: `${partId}_${sensorType}`,
                                sensorType,
                            },
                            historical.map(r => ({
                                timestamp: r.recordedAt,
                                value: r.value,
                                sensorId: `${partId}_${sensorType}`,
                                sensorType,
                            })),
                            { sensitivity: 'medium' }
                        );

                        predictions.push({
                            type: 'ANOMALY',
                            result: { sensorType, ...anomalyResult },
                            confidence: anomalyResult.isAnomaly ? 0.8 : 0.95,
                            shadowMode,
                            generatedAt: new Date(),
                        });

                        if (anomalyResult.isAnomaly && anomalyResult.severity === 'critical') {
                            recommendations.push(`Critical anomaly detected in ${sensorType}. Immediate inspection recommended.`);
                        }
                    }
                } catch (error) {
                    logger.warn('Anomaly detection failed', { companyId, partId, sensorType, error: String(error) });
                }
            }
        }

        // ========================================
        // Overall Health Score
        // ========================================
        const healthScore = calculateHealthScore(predictions, part);

        predictions.push({
            type: 'HEALTH_SCORE',
            result: healthScore,
            confidence: 0.85,
            shadowMode,
            generatedAt: new Date(),
        });

        const result: PredictionResult = {
            partId,
            predictions,
            overallHealthScore: healthScore.overall,
            recommendations,
        };

        // Cache for 1 hour
        cache.set(cacheK, result, 3600);

        return result;

    } catch (error) {
        logger.error('Prediction generation failed', { companyId, partId, error });
        throw error;
    }
}

/**
 * Calculate overall health score from all predictions
 */
function calculateHealthScore(
    predictions: PredictionResult['predictions'],
    part: any
): { overall: number; components: HealthScoreComponents; breakdown: string[] } {
    const components: Partial<HealthScoreComponents> = {};
    const breakdown: string[] = [];

    // MTBF Score (0-100)
    const mtbfPred = predictions.find(p => p.type === 'MTBF');
    if (mtbfPred && mtbfPred.result) {
        const prob = mtbfPred.result.failureProbability30Days || 0;
        components.mtbfScore = Math.max(0, 100 - (prob * 100));
        breakdown.push(`MTBF: ${components.mtbfScore.toFixed(0)}/100 (failure prob: ${(prob * 100).toFixed(0)}%)`);
    } else {
        components.mtbfScore = 50; // Neutral if no data
        breakdown.push('MTBF: 50/100 (insufficient data)');
    }

    // Weibull Reliability (0-100)
    const weibullPred = predictions.find(p => p.type === 'WEIBULL');
    if (weibullPred && weibullPred.result) {
        components.weibullReliability = (weibullPred.result.reliability || 0) * 100;
        breakdown.push(`Reliability: ${components.weibullReliability.toFixed(0)}/100`);
    } else {
        components.weibullReliability = 50;
        breakdown.push('Reliability: 50/100 (insufficient data)');
    }

    // Trend Direction Score (-50 to +50)
    const trendPreds = predictions.filter(p => p.type === 'TREND');
    let trendScore = 0;
    let trendCount = 0;
    for (const pred of trendPreds) {
        if (pred.result?.trendDirection === 'increasing') {
            trendScore -= 25;
        } else if (pred.result?.trendDirection === 'decreasing') {
            trendScore += 25;
        }
        trendCount++;
    }
    components.trendDirection = trendCount > 0 ? trendScore / trendCount : 0;
    breakdown.push(`Trend: ${components.trendDirection > 0 ? '+' : ''}${components.trendDirection.toFixed(0)} (from ${trendCount} sensors)`);

    // Anomaly Penalty (0 to -50)
    const anomalyPreds = predictions.filter(p => p.type === 'ANOMALY');
    let anomalyPenalty = 0;
    for (const pred of anomalyPreds) {
        if (pred.result?.isAnomaly) {
            if (pred.result.severity === 'critical') anomalyPenalty += 25;
            else if (pred.result.severity === 'warning') anomalyPenalty += 15;
        }
    }
    components.anomalyPenalty = Math.max(-50, anomalyPenalty);
    breakdown.push(`Anomalies: ${components.anomalyPenalty}/0 penalty`);

    // Maintenance Compliance (0-100)
    const lastMaintenance = part.lastMaintenanceDate;
    const interval = part.maintenanceIntervalDays || 90;
    if (lastMaintenance) {
        const daysSince = (Date.now() - new Date(lastMaintenance).getTime()) / (1000 * 60 * 60 * 24);
        const compliance = Math.max(0, 100 - ((daysSince / interval) * 100));
        components.maintenanceCompliance = compliance;
        breakdown.push(`Maintenance: ${compliance.toFixed(0)}/100 (${daysSince.toFixed(0)} days since last)`);
    } else {
        components.maintenanceCompliance = 50;
        breakdown.push('Maintenance: 50/100 (no record)');
    }

    // Calculate overall score
    const weights = {
        mtbfScore: 0.25,
        weibullReliability: 0.25,
        trendDirection: 0.20,
        anomalyPenalty: 0.15,
        maintenanceCompliance: 0.15,
    };

    const finalComponents = components as HealthScoreComponents;
    const overall = Math.max(0, Math.min(100,
        (finalComponents.mtbfScore * weights.mtbfScore) +
        (finalComponents.weibullReliability * weights.weibullReliability) +
        (50 + finalComponents.trendDirection) * weights.trendDirection + // Normalize to 0-100
        (50 + finalComponents.anomalyPenalty) * (weights.anomalyPenalty * 2) + // Anomaly penalty heavily weighted
        (finalComponents.maintenanceCompliance * weights.maintenanceCompliance)
    ));

    return {
        overall: Math.round(overall),
        components: finalComponents,
        breakdown,
    };
}

/**
 * Get failure records for MTBF calculation
 */
async function getFailureRecords(companyId: string, partId: string): Promise<mtbfCalculator.FailureRecord[]> {
    const db = getTenantPrisma(companyId);

    // Get work orders that indicate failures
    const failureWorkOrders = await db.workOrder.findMany({
        where: {
            partId,
            companyId,
            status: 'COMPLETED',
            type: { in: ['CORRECTIVE', 'EMERGENCY'] },
            completedDate: { not: null },
        },
        orderBy: { completedDate: 'asc' },
    });

    // Get part running hours at each failure
    const records: mtbfCalculator.FailureRecord[] = [];
    for (const wo of failureWorkOrders) {
        // Get running hours at time of failure
        const runningHoursLog = await db.runningHoursLog.findFirst({
            where: {
                partId,
                createdAt: { lte: wo.completedDate! },
            },
            orderBy: { createdAt: 'desc' },
        });

        records.push({
            partId,
            failedAt: wo.completedDate!,
            operatingHours: runningHoursLog?.reading || 0,
            failureReason: wo.description || undefined,
        });
    }

    return records;
}

/**
 * Get failure times for Weibull analysis
 */
async function getFailureTimes(companyId: string, partId: string): Promise<number[]> {
    const db = getTenantPrisma(companyId);

    const failureWorkOrders = await db.workOrder.findMany({
        where: {
            partId,
            companyId,
            status: 'COMPLETED',
            type: { in: ['CORRECTIVE', 'EMERGENCY'] },
            completedDate: { not: null },
        },
        orderBy: { completedDate: 'asc' },
    });

    const times: number[] = [];
    for (const wo of failureWorkOrders) {
        const runningHoursLog = await db.runningHoursLog.findFirst({
            where: {
                partId,
                createdAt: { lte: wo.completedDate! },
            },
            orderBy: { createdAt: 'desc' },
        });

        if (runningHoursLog && runningHoursLog.reading > 0) {
            times.push(runningHoursLog.reading);
        }
    }

    return times;
}

// ============================================
// Health Score API
// ============================================

/**
 * Get quick health score for a part (cached)
 */
export async function getHealthScore(
    companyId: string,
    partId: string
): Promise<{ score: number; status: 'healthy' | 'warning' | 'critical'; lastUpdated: Date }> {
    const cacheK = cacheKey(companyId, 'health-score', partId);
    const cached = cache.get<{ score: number; status: string; lastUpdated: Date }>(cacheK);
    if (cached) {
        return { ...cached, status: cached.status as any };
    }

    const predictions = await generatePredictions(companyId, partId, {
        includeTrend: false,
        includeAnomaly: false,
    });

    const score = predictions.overallHealthScore;
    let status: 'healthy' | 'warning' | 'critical';
    if (score >= 80) status = 'healthy';
    else if (score >= 50) status = 'warning';
    else status = 'critical';

    const result = { score, status, lastUpdated: new Date() };
    cache.set(cacheK, result, 1800); // 30 minutes

    return result;
}

// ============================================
// Batch Predictions
// ============================================

/**
 * Generate predictions for multiple parts
 */
export async function generateBatchPredictions(
    companyId: string,
    partIds: string[],
    options?: Parameters<typeof generatePredictions>[2]
): Promise<Map<string, PredictionResult | Error>> {
    const results = new Map<string, PredictionResult | Error>();

    // Process in batches of 5 to avoid overwhelming the database
    const batchSize = 5;
    for (let i = 0; i < partIds.length; i += batchSize) {
        const batch = partIds.slice(i, i + batchSize);
        
        await Promise.all(batch.map(async (partId) => {
            try {
                const result = await generatePredictions(companyId, partId, options);
                results.set(partId, result);
            } catch (error) {
                results.set(partId, error instanceof Error ? error : new Error(String(error)));
            }
        }));
    }

    return results;
}

// ============================================
// Prediction Logs & History
// ============================================

/**
 * Get prediction history for a part
 */
export async function getPredictionHistory(
    companyId: string,
    partId: string,
    predictionType?: string,
    limit: number = 50
): Promise<any[]> {
    const db = getTenantPrisma(companyId);

    const where: any = { partId, companyId };
    if (predictionType) where.predictionType = predictionType;

    return await db.predictionLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
    });
}
