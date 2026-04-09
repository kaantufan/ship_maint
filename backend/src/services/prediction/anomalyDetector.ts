import * as ss from 'simple-statistics';

export interface SensorReading {
    timestamp: Date;
    value: number;
    sensorId: string;
    sensorType?: string;
}

export interface AnomalyResult {
    isAnomaly: boolean;
    zScore: number;
    threshold: number;
    severity: 'critical' | 'warning' | 'info';
    windowStats: {
        mean: number;
        stdDev: number;
        sampleSize: number;
    };
    context: 'spike' | 'drop' | 'gradual_drift' | 'pattern_break';
}

export interface MultiVariateAnomalyResult {
    isAnomaly: boolean;
    mahalanobisDistance: number;
    threshold: number;
    sensorResults: Map<string, AnomalyResult>;
    combinedSeverity: 'critical' | 'warning' | 'info';
}

export interface AnomalyConfig {
    zScoreThreshold: number;
    windowSize: number;      // Number of points in sliding window
    minWindowSize: number;   // Minimum points before detection starts
    sensitivity: 'high' | 'medium' | 'low';
}

export class AnomalyError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'AnomalyError';
    }
}

const DEFAULT_CONFIG: AnomalyConfig = {
    zScoreThreshold: 2.5,
    windowSize: 20,
    minWindowSize: 5,
    sensitivity: 'medium',
};

const SENSITIVITY_MULTIPLIER = {
    high: 1.5,
    medium: 2.5,
    low: 3.5,
};

/**
 * Detect anomaly in a single sensor reading using Z-score method
 * with sliding window for context
 */
export function detectAnomaly(
    reading: SensorReading,
    historicalReadings: SensorReading[],
    config: Partial<AnomalyConfig> = {}
): AnomalyResult {
    const fullConfig = { ...DEFAULT_CONFIG, ...config };
    const threshold = SENSITIVITY_MULTIPLIER[fullConfig.sensitivity] || fullConfig.zScoreThreshold;

    if (!historicalReadings || historicalReadings.length < fullConfig.minWindowSize) {
        return {
            isAnomaly: false,
            zScore: 0,
            threshold,
            severity: 'info',
            windowStats: { mean: 0, stdDev: 0, sampleSize: historicalReadings?.length || 0 },
            context: 'pattern_break',
        };
    }

    // Filter and sort historical readings
    const validReadings = historicalReadings
        .filter(r => r.value !== null && r.value !== undefined && !isNaN(r.value))
        .filter(r => r.sensorId === reading.sensorId)
        .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
        .slice(0, fullConfig.windowSize);

    if (validReadings.length < fullConfig.minWindowSize) {
        return {
            isAnomaly: false,
            zScore: 0,
            threshold,
            severity: 'info',
            windowStats: { mean: 0, stdDev: 0, sampleSize: validReadings.length },
            context: 'pattern_break',
        };
    }

    const values = validReadings.map(r => r.value);
    const mean = ss.mean(values);
    const stdDev = ss.standardDeviation(values);

    // Handle zero standard deviation case
    if (stdDev === 0) {
        const isAnomaly = Math.abs(reading.value - mean) > 0.001; // Small epsilon
        return {
            isAnomaly,
            zScore: isAnomaly ? 999 : 0,
            threshold,
            severity: isAnomaly ? 'warning' : 'info',
            windowStats: { mean, stdDev, sampleSize: values.length },
            context: isAnomaly ? 'spike' : 'pattern_break',
        };
    }

    // Calculate Z-score
    const zScore = (reading.value - mean) / stdDev;
    const isAnomaly = Math.abs(zScore) > threshold;

    // Determine severity based on Z-score magnitude
    let severity: 'critical' | 'warning' | 'info';
    const absZ = Math.abs(zScore);
    if (absZ > threshold * 1.5) {
        severity = 'critical';
    } else if (absZ > threshold) {
        severity = 'warning';
    } else {
        severity = 'info';
    }

    // Determine context
    let context: 'spike' | 'drop' | 'gradual_drift' | 'pattern_break';
    if (absZ > threshold * 2) {
        context = zScore > 0 ? 'spike' : 'drop';
    } else if (absZ > threshold) {
        // Check if it's part of a trend
        const recentTrend = calculateTrend(values.slice(0, Math.min(5, values.length)));
        context = Math.abs(recentTrend) > 0.1 ? 'gradual_drift' : 'spike';
    } else {
        context = 'pattern_break';
    }

    return {
        isAnomaly,
        zScore: Math.round(zScore * 1000) / 1000,
        threshold,
        severity,
        windowStats: {
            mean: Math.round(mean * 1000) / 1000,
            stdDev: Math.round(stdDev * 1000) / 1000,
            sampleSize: values.length,
        },
        context,
    };
}

/**
 * Detect anomalies in a batch of readings
 */
export function detectAnomaliesBatch(
    readings: SensorReading[],
    config: Partial<AnomalyConfig> = {}
): Map<string, AnomalyResult[]> {
    const results = new Map<string, AnomalyResult[]>();
    
    // Group readings by sensor
    const bySensor = new Map<string, SensorReading[]>();
    for (const reading of readings) {
        const existing = bySensor.get(reading.sensorId) || [];
        existing.push(reading);
        bySensor.set(reading.sensorId, existing);
    }

    // Process each sensor
    for (const [sensorId, sensorReadings] of bySensor.entries()) {
        const sorted = sensorReadings.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
        const anomalies: AnomalyResult[] = [];

        for (let i = 0; i < sorted.length; i++) {
            const history = sorted.slice(0, i);
            const result = detectAnomaly(sorted[i], history, config);
            anomalies.push(result);
        }

        results.set(sensorId, anomalies);
    }

    return results;
}

/**
 * Multi-variate anomaly detection using Mahalanobis distance
 * for correlated sensor readings
 */
export function detectMultiVariateAnomaly(
    currentReadings: Map<string, number>,
    historicalData: Map<string, number[]>,
    config: Partial<AnomalyConfig> = {}
): MultiVariateAnomalyResult {
    const fullConfig = { ...DEFAULT_CONFIG, ...config };
    const threshold = SENSITIVITY_MULTIPLIER[fullConfig.sensitivity] || fullConfig.zScoreThreshold;

    // Get sensors with sufficient data
    const sensorIds: string[] = [];
    const dataMatrix: number[][] = [];

    for (const [sensorId, values] of historicalData.entries()) {
        if (values.length >= fullConfig.minWindowSize) {
            sensorIds.push(sensorId);
            dataMatrix.push(values.slice(-fullConfig.windowSize));
        }
    }

    if (sensorIds.length === 0) {
        return {
            isAnomaly: false,
            mahalanobisDistance: 0,
            threshold,
            sensorResults: new Map(),
            combinedSeverity: 'info',
        };
    }

    // For single sensor, fall back to univariate
    if (sensorIds.length === 1) {
        const sensorId = sensorIds[0];
        const reading: SensorReading = {
            timestamp: new Date(),
            value: currentReadings.get(sensorId) || 0,
            sensorId,
        };
        const historical: SensorReading[] = historicalData.get(sensorId)?.map((v, i) => ({
            timestamp: new Date(Date.now() - i * 60000),
            value: v,
            sensorId,
        })) || [];

        const univariate = detectAnomaly(reading, historical, config);
        const results = new Map<string, AnomalyResult>();
        results.set(sensorId, univariate);

        return {
            isAnomaly: univariate.isAnomaly,
            mahalanobisDistance: Math.abs(univariate.zScore),
            threshold,
            sensorResults: results,
            combinedSeverity: univariate.severity,
        };
    }

    // Calculate means for each sensor
    const means: number[] = [];
    for (const values of dataMatrix) {
        means.push(ss.mean(values));
    }

    // Build current vector
    const currentVector: number[] = [];
    for (const sensorId of sensorIds) {
        currentVector.push(currentReadings.get(sensorId) || means[sensorIds.indexOf(sensorId)]);
    }

    // Calculate Mahalanobis distance (simplified for diagonal covariance)
    // For full covariance, we would need more data points than sensors
    const distances: number[] = [];
    const sensorResults = new Map<string, AnomalyResult>();

    for (let i = 0; i < sensorIds.length; i++) {
        const values = dataMatrix[i];
        const stdDev = ss.standardDeviation(values);
        const mean = means[i];
        const current = currentVector[i];

        if (stdDev === 0) {
            distances.push(current === mean ? 0 : 999);
        } else {
            distances.push(Math.abs((current - mean) / stdDev));
        }

        // Create individual anomaly result
        const zScore = stdDev === 0 ? (current === mean ? 0 : 999) : (current - mean) / stdDev;
        const isAnomaly = Math.abs(zScore) > threshold;

        sensorResults.set(sensorIds[i], {
            isAnomaly,
            zScore: Math.round(zScore * 1000) / 1000,
            threshold,
            severity: Math.abs(zScore) > threshold * 1.5 ? 'critical' : 
                      Math.abs(zScore) > threshold ? 'warning' : 'info',
            windowStats: { mean, stdDev, sampleSize: values.length },
            context: zScore > 0 ? 'spike' : 'drop',
        });
    }

    // Combined Mahalanobis distance (root sum of squares)
    const mahalanobisDistance = Math.sqrt(distances.reduce((sum, d) => sum + d * d, 0));
    const isAnomaly = mahalanobisDistance > threshold * Math.sqrt(sensorIds.length);

    // Determine combined severity
    const maxIndividual = Math.max(...distances);
    let combinedSeverity: 'critical' | 'warning' | 'info';
    if (mahalanobisDistance > threshold * 2 || maxIndividual > threshold * 1.5) {
        combinedSeverity = 'critical';
    } else if (isAnomaly) {
        combinedSeverity = 'warning';
    } else {
        combinedSeverity = 'info';
    }

    return {
        isAnomaly,
        mahalanobisDistance: Math.round(mahalanobisDistance * 1000) / 1000,
        threshold: threshold * Math.sqrt(sensorIds.length),
        sensorResults,
        combinedSeverity,
    };
}

/**
 * Calculate trend slope from recent values
 */
function calculateTrend(values: number[]): number {
    if (values.length < 2) return 0;
    
    const n = values.length;
    const indices = Array.from({ length: n }, (_, i) => i);
    
    const meanX = ss.mean(indices);
    const meanY = ss.mean(values);
    
    let numerator = 0;
    let denominator = 0;
    
    for (let i = 0; i < n; i++) {
        numerator += (indices[i] - meanX) * (values[i] - meanY);
        denominator += Math.pow(indices[i] - meanX, 2);
    }
    
    return denominator === 0 ? 0 : numerator / denominator;
}

/**
 * Seasonal anomaly detection - compare against same time period historically
 */
export function detectSeasonalAnomaly(
    reading: SensorReading,
    historicalSameTimePeriod: SensorReading[],  // e.g., same hour from previous days
    seasonalConfig: { period: 'hourly' | 'daily' | 'weekly'; expectedVariation: number } = 
        { period: 'daily', expectedVariation: 0.1 }
): AnomalyResult {
    if (!historicalSameTimePeriod || historicalSameTimePeriod.length < 3) {
        return {
            isAnomaly: false,
            zScore: 0,
            threshold: 2.5,
            severity: 'info',
            windowStats: { mean: 0, stdDev: 0, sampleSize: historicalSameTimePeriod?.length || 0 },
            context: 'pattern_break',
        };
    }

    const values = historicalSameTimePeriod.map(r => r.value).filter(v => !isNaN(v));
    const mean = ss.mean(values);
    const stdDev = ss.standardDeviation(values);

    if (stdDev === 0) {
        const variation = Math.abs(reading.value - mean) / (mean || 1);
        const isAnomaly = variation > seasonalConfig.expectedVariation;
        
        return {
            isAnomaly,
            zScore: isAnomaly ? 999 : 0,
            threshold: seasonalConfig.expectedVariation,
            severity: isAnomaly ? 'warning' : 'info',
            windowStats: { mean, stdDev, sampleSize: values.length },
            context: isAnomaly ? 'spike' : 'pattern_break',
        };
    }

    const zScore = (reading.value - mean) / stdDev;
    const isAnomaly = Math.abs(zScore) > 2.5;

    let severity: 'critical' | 'warning' | 'info';
    if (Math.abs(zScore) > 4) {
        severity = 'critical';
    } else if (Math.abs(zScore) > 2.5) {
        severity = 'warning';
    } else {
        severity = 'info';
    }

    return {
        isAnomaly,
        zScore: Math.round(zScore * 1000) / 1000,
        threshold: 2.5,
        severity,
        windowStats: { mean: Math.round(mean * 1000) / 1000, stdDev: Math.round(stdDev * 1000) / 1000, sampleSize: values.length },
        context: zScore > 0 ? 'spike' : 'drop',
    };
}

/**
 * Get recommended threshold based on sensor type
 */
export function getRecommendedThreshold(sensorType: string): number {
    const thresholds: Record<string, number> = {
        TEMPERATURE: 3.0,    // Temperature can vary more
        VIBRATION: 2.0,      // Vibration anomalies are critical
        PRESSURE: 2.5,
        HUMIDITY: 3.0,
        CURRENT: 2.0,        // Current spikes are important
        RPM: 2.5,
        CUSTOM: 2.5,
    };

    return thresholds[sensorType.toUpperCase()] || 2.5;
}
