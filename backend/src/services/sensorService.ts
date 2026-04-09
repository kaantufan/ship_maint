import { getTenantPrisma } from '../config/tenantPrisma';
import logger from '../config/logger';
import { cache, cacheKey } from '../config/cache';
import * as anomalyDetector from './prediction/anomalyDetector';
import * as mtbfCalculator from './prediction/mtbfCalculator';
import * as weibullAnalysis from './prediction/weibullAnalysis';
import * as trendAnalysis from './prediction/trendAnalysis';
import { getIO } from '../socket/socketServer';

// Re-export types
export type { 
    SensorReading, 
    AnomalyResult, 
    AnomalyConfig,
    MultiVariateAnomalyResult 
} from './prediction/anomalyDetector';

export type {
    FailureRecord,
    MTBFResult
} from './prediction/mtbfCalculator';

export type {
    WeibullParameters,
    WeibullResult
} from './prediction/weibullAnalysis';

export type {
    DataPoint,
    TrendResult
} from './prediction/trendAnalysis';

// ============================================
// Sensor Reading CRUD
// ============================================

export interface CreateSensorReadingInput {
    partId: string;
    sensorType: 'TEMPERATURE' | 'VIBRATION' | 'PRESSURE' | 'HUMIDITY' | 'CURRENT' | 'RPM' | 'CUSTOM';
    value: number;
    unit: string;
    recordedAt?: Date;
    source?: 'MANUAL' | 'API' | 'MQTT';
    metadata?: Record<string, unknown>;
}

export interface SensorThreshold {
    id?: string;
    partId: string;
    sensorType: string;
    minValue?: number;
    maxValue?: number;
    warningThreshold?: number;
    criticalThreshold?: number;
    enabled: boolean;
}

/**
 * Create a new sensor reading with validation
 */
export async function createSensorReading(
    companyId: string,
    facilityId: string | null,
    userId: string,
    input: CreateSensorReadingInput
): Promise<{ reading: any; alerts: any[]; anomalyResult?: anomalyDetector.AnomalyResult }> {
    const db = getTenantPrisma(companyId);
    const alerts: any[] = [];

    // Validate value
    if (input.value === null || input.value === undefined || isNaN(input.value)) {
        throw new Error('Invalid sensor reading: value must be a valid number');
    }

    // Create the reading
    const reading = await db.sensorReading.create({
        data: {
            partId: input.partId,
            sensorType: input.sensorType,
            value: input.value,
            unit: input.unit,
            recordedAt: input.recordedAt || new Date(),
            recordedById: userId,
            source: input.source || 'MANUAL',
            metadata: input.metadata || {},
            facilityId,
            companyId,
        },
    });

    // Check thresholds
    const thresholdAlerts = await checkThresholds(companyId, input.partId, input);
    alerts.push(...thresholdAlerts);

    // Run anomaly detection
    let anomalyResult: anomalyDetector.AnomalyResult | undefined;
    try {
        const history = await getSensorHistory(companyId, input.partId, input.sensorType, 50);
        const sensorReading: anomalyDetector.SensorReading = {
            timestamp: reading.recordedAt,
            value: reading.value,
            sensorId: `${input.partId}_${input.sensorType}`,
            sensorType: input.sensorType,
        };
        
        anomalyResult = anomalyDetector.detectAnomaly(
            sensorReading,
            history,
            { 
                sensitivity: 'medium',
                zScoreThreshold: anomalyDetector.getRecommendedThreshold(input.sensorType),
            }
        );

        // Store anomaly result if detected
        if (anomalyResult.isAnomaly) {
            await db.anomalyLog.create({
                data: {
                    sensorReadingId: reading.id,
                    partId: input.partId,
                    zScore: anomalyResult.zScore,
                    threshold: anomalyResult.threshold,
                    severity: anomalyResult.severity,
                    context: anomalyResult.context,
                    windowMean: anomalyResult.windowStats.mean,
                    windowStdDev: anomalyResult.windowStats.stdDev,
                    companyId,
                    facilityId,
                } as any,
            });

            // Create alert for critical anomalies
            if (anomalyResult.severity === 'critical') {
                const part = await db.part.findUnique({ 
                    where: { id: input.partId },
                    include: { system: true },
                });

                await db.notification.create({
                    data: {
                        type: 'SYSTEM_ALERT',
                        title: `Anomaly Detected: ${part?.name || 'Unknown Part'}`,
                        message: `Abnormal ${input.sensorType.toLowerCase()} reading detected. Value: ${input.value}${input.unit}, Z-score: ${anomalyResult.zScore.toFixed(2)}`,
                        userId,
                        companyId,
                        metadata: {
                            partId: input.partId,
                            sensorType: input.sensorType,
                            value: input.value,
                            zScore: anomalyResult.zScore,
                            facilityId,
                        },
                    },
                });

                // Emit real-time alert
                try {
                    const io = getIO();
                    io.to(`company:${companyId}`).emit('anomaly-detected', {
                        partId: input.partId,
                        sensorType: input.sensorType,
                        value: input.value,
                        severity: anomalyResult.severity,
                        timestamp: reading.recordedAt,
                    });
                } catch {
                    // Socket.io not initialized, skip real-time notification
                }
            }
        }
    } catch (error) {
        logger.warn('Anomaly detection failed', { error, companyId, readingId: reading.id });
    }

    // Invalidate related caches
    cache.invalidate(cacheKey(companyId, 'sensor-readings', input.partId));

    return { reading, alerts, anomalyResult };
}

/**
 * Get sensor reading history for a part
 */
export async function getSensorHistory(
    companyId: string,
    partId: string,
    sensorType?: string,
    limit: number = 100,
    startDate?: Date,
    endDate?: Date
): Promise<anomalyDetector.SensorReading[]> {
    const cacheK = cacheKey(companyId, 'sensor-readings', partId, sensorType || 'all', limit.toString());
    const cached = cache.get<anomalyDetector.SensorReading[]>(cacheK);
    if (cached) return cached;

    const db = getTenantPrisma(companyId);
    
    const where: any = {
        partId,
        companyId,
    };
    
    if (sensorType) {
        where.sensorType = sensorType;
    }
    
    if (startDate || endDate) {
        where.recordedAt = {};
        if (startDate) where.recordedAt.gte = startDate;
        if (endDate) where.recordedAt.lte = endDate;
    }

    const readings = await db.sensorReading.findMany({
        where,
        orderBy: { recordedAt: 'desc' },
        take: limit,
    });

    const result: anomalyDetector.SensorReading[] = readings.map((r: any) => ({
        timestamp: r.recordedAt,
        value: r.value,
        sensorId: `${r.partId}_${r.sensorType}`,
        sensorType: r.sensorType as string,
    }));

    cache.set(cacheK, result, 300); // 5 minute cache
    return result;
}

/**
 * Get aggregated sensor statistics
 */
export async function getSensorStats(
    companyId: string,
    partId: string,
    sensorType: string,
    period: '1h' | '24h' | '7d' | '30d' = '24h'
): Promise<{
    count: number;
    avg: number;
    min: number;
    max: number;
    stdDev: number;
    firstReading: Date | null;
    lastReading: Date | null;
}> {
    const db = getTenantPrisma(companyId);
    
    const periodMap = {
        '1h': 60 * 60 * 1000,
        '24h': 24 * 60 * 60 * 1000,
        '7d': 7 * 24 * 60 * 60 * 1000,
        '30d': 30 * 24 * 60 * 60 * 1000,
    };

    const cutoff = new Date(Date.now() - periodMap[period]);

    const readings = await db.sensorReading.findMany({
        where: {
            partId,
            sensorType: sensorType as any,
            companyId,
            recordedAt: { gte: cutoff },
        },
        orderBy: { recordedAt: 'asc' },
    });

    if (readings.length === 0) {
        return {
            count: 0,
            avg: 0,
            min: 0,
            max: 0,
            stdDev: 0,
            firstReading: null,
            lastReading: null,
        };
    }

    const values: number[] = readings.map((r: any) => r.value);
    const sum = values.reduce((a: number, b: number) => a + b, 0);
    const avg = sum / values.length;
    const min = Math.min(...values);
    const max = Math.max(...values);
    
    const variance = values.reduce((acc: number, v: number) => acc + Math.pow(v - avg, 2), 0) / values.length;
    const stdDev = Math.sqrt(variance);

    return {
        count: readings.length,
        avg: Math.round(avg * 100) / 100,
        min: Math.round(min * 100) / 100,
        max: Math.round(max * 100) / 100,
        stdDev: Math.round(stdDev * 100) / 100,
        firstReading: readings[0].recordedAt,
        lastReading: readings[readings.length - 1].recordedAt,
    };
}

// ============================================
// Threshold Management
// ============================================

/**
 * Create or update sensor threshold
 */
export async function setThreshold(
    companyId: string,
    facilityId: string | null,
    input: SensorThreshold
): Promise<any> {
    const db = getTenantPrisma(companyId);

    const data: any = {
        partId: input.partId,
        sensorType: input.sensorType,
        minValue: input.minValue,
        maxValue: input.maxValue,
        warningThreshold: input.warningThreshold,
        criticalThreshold: input.criticalThreshold,
        enabled: input.enabled,
        facilityId,
        companyId,
    };

    if (input.id) {
        return await db.sensorThreshold.update({
            where: { id: input.id, companyId },
            data,
        });
    }

    return await db.sensorThreshold.create({ data });
}

/**
 * Get thresholds for a part
 */
export async function getThresholds(
    companyId: string,
    partId: string,
    sensorType?: string
): Promise<any[]> {
    const db = getTenantPrisma(companyId);
    
    const where: any = { partId, companyId };
    if (sensorType) where.sensorType = sensorType;

    return await db.sensorThreshold.findMany({
        where,
        orderBy: { createdAt: 'desc' },
    });
}

/**
 * Check thresholds and generate alerts
 */
async function checkThresholds(
    companyId: string,
    partId: string,
    input: CreateSensorReadingInput
): Promise<any[]> {
    const db = getTenantPrisma(companyId);
    const alerts: any[] = [];

    const thresholds = await getThresholds(companyId, partId, input.sensorType);

    for (const threshold of thresholds) {
        if (!threshold.enabled) continue;

        let alertType: string | null = null;
        let severity: 'warning' | 'critical' | null = null;

        // Check min/max bounds
        if (threshold.minValue !== null && threshold.minValue !== undefined && input.value < threshold.minValue) {
            alertType = 'BELOW_MINIMUM';
            severity = 'critical';
        } else if (threshold.maxValue !== null && threshold.maxValue !== undefined && input.value > threshold.maxValue) {
            alertType = 'ABOVE_MAXIMUM';
            severity = 'critical';
        }

        // Check warning/critical thresholds
        if (!severity && threshold.criticalThreshold !== null && threshold.criticalThreshold !== undefined) {
            if (Math.abs(input.value - threshold.criticalThreshold) / threshold.criticalThreshold < 0.1) {
                alertType = 'NEAR_CRITICAL';
                severity = 'critical';
            }
        }

        if (!severity && threshold.warningThreshold !== null && threshold.warningThreshold !== undefined) {
            if (Math.abs(input.value - threshold.warningThreshold) / threshold.warningThreshold < 0.1) {
                alertType = 'WARNING';
                severity = 'warning';
            }
        }

        if (alertType && severity) {
            const part = await db.part.findUnique({ 
                where: { id: partId },
                include: { system: true },
            });

            const alert = await db.notification.create({
                data: {
                    type: 'SYSTEM_ALERT',
                    title: `${severity === 'critical' ? 'Critical' : 'Warning'}: ${part?.name || 'Equipment'}`,
                    message: `${input.sensorType} reading (${input.value}${input.unit}) ${alertType.replace(/_/g, ' ')}`,
                    userId: 'system',
                    companyId,
                    metadata: {
                        partId,
                        sensorType: input.sensorType,
                        value: input.value,
                        threshold: threshold,
                        alertType,
                    },
                },
            });

            alerts.push(alert);
        }
    }

    return alerts;
}

// ============================================
// Bulk Operations
// ============================================

/**
 * Import multiple sensor readings (batch insert)
 */
export async function importSensorReadings(
    companyId: string,
    facilityId: string | null,
    userId: string,
    readings: CreateSensorReadingInput[]
): Promise<{ created: number; errors: { index: number; error: string }[] }> {
    const db = getTenantPrisma(companyId);
    const errors: { index: number; error: string }[] = [];
    let created = 0;

    // Process in batches of 100
    const batchSize = 100;
    for (let i = 0; i < readings.length; i += batchSize) {
        const batch = readings.slice(i, i + batchSize);
        
        try {
            const data = batch.map(r => ({
                partId: r.partId,
                sensorType: r.sensorType,
                value: r.value,
                unit: r.unit,
                recordedAt: r.recordedAt || new Date(),
                recordedById: userId,
                source: r.source || 'API',
                metadata: r.metadata || {},
                facilityId,
                companyId,
            }));

            const result = await db.sensorReading.createMany({
                data,
                skipDuplicates: true,
            });

            created += result.count;
        } catch (error) {
            for (let j = 0; j < batch.length; j++) {
                errors.push({ index: i + j, error: String(error) });
            }
        }
    }

    return { created, errors };
}
