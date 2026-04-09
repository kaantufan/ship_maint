import * as ss from 'simple-statistics';

export interface DataPoint {
    timestamp: Date;
    value: number;
    label?: string;
}

export interface TrendResult {
    slope: number;
    intercept: number;
    rSquared: number;
    correlation: number;
    trendDirection: 'increasing' | 'decreasing' | 'stable';
    trendStrength: 'strong' | 'moderate' | 'weak' | 'none';
    predictions: PredictionPoint[];
    confidence: number;
    sampleSize: number;
    stdError: number;
}

export interface PredictionPoint {
    timestamp: Date;
    predictedValue: number;
    confidenceLower: number;
    confidenceUpper: number;
}

export class TrendError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'TrendError';
    }
}

const MIN_POINTS = 5;
const HOURS_PER_DAY = 24;

/**
 * Perform linear regression trend analysis on time-series data
 */
export function analyzeTrend(
    dataPoints: DataPoint[],
    predictionHorizonDays: number = 30
): TrendResult {
    if (!dataPoints || dataPoints.length < MIN_POINTS) {
        throw new TrendError(`Minimum ${MIN_POINTS} data points required. Got ${dataPoints?.length || 0}.`);
    }

    // Sort by timestamp and filter valid values
    const validPoints = dataPoints
        .filter(p => p.value !== null && p.value !== undefined && !isNaN(p.value))
        .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

    if (validPoints.length < MIN_POINTS) {
        throw new TrendError(`Only ${validPoints.length} valid data points after filtering. Minimum ${MIN_POINTS} required.`);
    }

    // Check for duplicate timestamps
    const timestamps = validPoints.map(p => p.timestamp.getTime());
    const uniqueTimestamps = new Set(timestamps);
    if (uniqueTimestamps.size !== timestamps.length) {
        // Aggregate duplicate timestamps by averaging
        const aggregated = new Map<number, { sum: number; count: number }>();
        for (const point of validPoints) {
            const ts = point.timestamp.getTime();
            const existing = aggregated.get(ts);
            if (existing) {
                existing.sum += point.value;
                existing.count++;
            } else {
                aggregated.set(ts, { sum: point.value, count: 1 });
            }
        }
        
        const deduped: DataPoint[] = [];
        for (const [ts, data] of aggregated.entries()) {
            deduped.push({
                timestamp: new Date(ts),
                value: data.sum / data.count,
            });
        }
        validPoints.length = 0;
        validPoints.push(...deduped.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime()));
    }

    // Convert to x (hours since start) and y (values)
    const startTime = validPoints[0].timestamp.getTime();
    const xyPairs: [number, number][] = validPoints.map(p => [
        (p.timestamp.getTime() - startTime) / (1000 * 60 * 60), // hours
        p.value
    ]);

    const xValues = xyPairs.map(p => p[0]);
    const yValues = xyPairs.map(p => p[1]);

    // Calculate linear regression
    const regression = ss.linearRegression(xyPairs);
    const slope = regression.m;
    const intercept = regression.b;

    // Calculate R-squared
    const yMean = ss.mean(yValues);
    const ssTotal = ss.sum(yValues.map(y => Math.pow(y - yMean, 2)));
    const predictedValues = xValues.map(x => slope * x + intercept);
    const ssResidual = ss.sum(yValues.map((y, i) => Math.pow(y - predictedValues[i], 2)));
    const rSquared = ssTotal > 0 ? 1 - (ssResidual / ssTotal) : 0;

    // Calculate correlation coefficient
    const correlation = ss.sampleCorrelation(xValues, yValues) || 0;

    // Calculate standard error
    const n = validPoints.length;
    const stdError = Math.sqrt(ssResidual / (n - 2));

    // Determine trend direction and strength
    let trendDirection: 'increasing' | 'decreasing' | 'stable';
    const slopeThreshold = Math.abs(yMean) * 0.01; // 1% of mean per hour
    
    if (slope > slopeThreshold) {
        trendDirection = 'increasing';
    } else if (slope < -slopeThreshold) {
        trendDirection = 'decreasing';
    } else {
        trendDirection = 'stable';
    }

    let trendStrength: 'strong' | 'moderate' | 'weak' | 'none';
    const absCorrelation = Math.abs(correlation);
    if (absCorrelation >= 0.7) {
        trendStrength = 'strong';
    } else if (absCorrelation >= 0.4) {
        trendStrength = 'moderate';
    } else if (absCorrelation >= 0.2) {
        trendStrength = 'weak';
    } else {
        trendStrength = 'none';
    }

    // Generate predictions
    const lastTime = validPoints[validPoints.length - 1].timestamp.getTime();
    const predictions: PredictionPoint[] = [];
    
    // Prediction intervals (1, 7, 14, 30 days)
    const predictionDays = [1, 7, 14, 30].filter(d => d <= predictionHorizonDays);
    
    for (const days of predictionDays) {
        const futureHours = days * HOURS_PER_DAY;
        const x = (lastTime - startTime) / (1000 * 60 * 60) + futureHours;
        const predictedValue = slope * x + intercept;
        
        // Calculate prediction interval (95% confidence)
        const tValue = 1.96; // Approximate for 95% CI with n > 30
        const predictionStdError = stdError * Math.sqrt(1 + (1 / n) + 
            Math.pow(x - ss.mean(xValues), 2) / ss.sum(xValues.map(xi => Math.pow(xi - ss.mean(xValues), 2))));
        
        const marginOfError = tValue * predictionStdError;
        
        predictions.push({
            timestamp: new Date(lastTime + (days * HOURS_PER_DAY * 60 * 60 * 1000)),
            predictedValue: Math.round(predictedValue * 1000) / 1000,
            confidenceLower: Math.round((predictedValue - marginOfError) * 1000) / 1000,
            confidenceUpper: Math.round((predictedValue + marginOfError) * 1000) / 1000,
        });
    }

    // Confidence based on R-squared and sample size
    const rSquaredConfidence = Math.max(0, rSquared);
    const sampleConfidence = Math.min(0.3, (validPoints.length - MIN_POINTS) * 0.01);
    const confidence = Math.min(0.95, 0.5 + (rSquaredConfidence * 0.35) + sampleConfidence);

    return {
        slope: Math.round(slope * 1000000) / 1000000,
        intercept: Math.round(intercept * 100) / 100,
        rSquared: Math.round(rSquared * 1000) / 1000,
        correlation: Math.round(correlation * 1000) / 1000,
        trendDirection,
        trendStrength,
        predictions,
        confidence: Math.round(confidence * 100) / 100,
        sampleSize: validPoints.length,
        stdError: Math.round(stdError * 1000) / 1000,
    };
}

/**
 * Detect changepoints in the trend using simple segmentation
 */
export function detectChangepoints(
    dataPoints: DataPoint[],
    minSegmentLength: number = 5
): { timestamp: Date; changeType: 'sudden_increase' | 'sudden_decrease' | 'trend_change' }[] {
    if (dataPoints.length < minSegmentLength * 2) {
        return [];
    }

    const sorted = [...dataPoints].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
    const changepoints: { timestamp: Date; changeType: 'sudden_increase' | 'sudden_decrease' | 'trend_change' }[] = [];

    // Calculate moving averages
    const windowSize = Math.min(minSegmentLength, Math.floor(sorted.length / 4));
    
    for (let i = windowSize; i < sorted.length - windowSize; i++) {
        const beforeWindow = sorted.slice(i - windowSize, i);
        const afterWindow = sorted.slice(i, i + windowSize);
        
        const beforeMean = ss.mean(beforeWindow.map(p => p.value));
        const afterMean = ss.mean(afterWindow.map(p => p.value));
        
        const beforeStd = ss.standardDeviation(beforeWindow.map(p => p.value));
        const change = afterMean - beforeMean;
        
        // Detect significant change (more than 2 standard deviations)
        if (Math.abs(change) > 2 * beforeStd) {
            const changeType: 'sudden_increase' | 'sudden_decrease' = 
                change > 0 ? 'sudden_increase' : 'sudden_decrease';
            
            // Check if this changepoint is far enough from previous
            const lastChangepoint = changepoints[changepoints.length - 1];
            if (!lastChangepoint || 
                sorted[i].timestamp.getTime() - lastChangepoint.timestamp.getTime() > 
                minSegmentLength * 24 * 60 * 60 * 1000) {
                changepoints.push({
                    timestamp: sorted[i].timestamp,
                    changeType,
                });
            }
        }
    }

    return changepoints;
}

/**
 * Calculate exponential moving average (EMA) for smoothing
 */
export function calculateEMA(
    dataPoints: DataPoint[],
    alpha: number = 0.3
): { timestamp: Date; value: number; ema: number }[] {
    if (dataPoints.length === 0) return [];

    const sorted = [...dataPoints].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
    const result: { timestamp: Date; value: number; ema: number }[] = [];
    
    let ema = sorted[0].value;
    
    for (const point of sorted) {
        ema = alpha * point.value + (1 - alpha) * ema;
        result.push({
            timestamp: point.timestamp,
            value: point.value,
            ema: Math.round(ema * 1000) / 1000,
        });
    }
    
    return result;
}

/**
 * Compare trends between two time periods
 */
export function compareTrends(
    period1: DataPoint[],
    period2: DataPoint[]
): {
    period1Trend: TrendResult;
    period2Trend: TrendResult;
    slopeChange: number;
    significantChange: boolean;
} {
    const t1 = analyzeTrend(period1);
    const t2 = analyzeTrend(period2);
    
    const slopeChange = t2.slope - t1.slope;
    const slopeChangePercent = t1.slope !== 0 ? Math.abs(slopeChange / t1.slope) : 0;
    
    // Significant if slope changed by more than 50% and both trends have moderate+ strength
    const significantChange = slopeChangePercent > 0.5 && 
        (t1.trendStrength === 'strong' || t1.trendStrength === 'moderate') &&
        (t2.trendStrength === 'strong' || t2.trendStrength === 'moderate');
    
    return {
        period1Trend: t1,
        period2Trend: t2,
        slopeChange: Math.round(slopeChange * 1000000) / 1000000,
        significantChange,
    };
}
