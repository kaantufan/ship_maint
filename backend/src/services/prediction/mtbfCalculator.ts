import * as ss from 'simple-statistics';

export interface FailureRecord {
    partId: string;
    failedAt: Date;
    operatingHours: number;
    failureReason?: string;
}

export interface MTBFResult {
    mtbf: number;
    nextFailureEstimate: Date | null;
    failureProbability30Days: number;
    failureProbability7Days: number;
    confidence: number;
    sampleSize: number;
    stdDev: number;
    trend: 'improving' | 'stable' | 'degrading';
}

export class PredictionError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'PredictionError';
    }
}

const MIN_FAILURE_RECORDS = 5;
const HOURS_PER_DAY = 24;

/**
 * Calculate MTBF (Mean Time Between Failures) from failure records.
 * 
 * @param failures - Array of failure records (must be sorted by operatingHours ascending)
 * @param currentOperatingHours - Current operating hours of the equipment
 * @returns MTBF analysis result with predictions
 * @throws PredictionError if insufficient data
 */
export function calculateMTBF(
    failures: FailureRecord[],
    currentOperatingHours: number
): MTBFResult {
    if (!failures || failures.length < MIN_FAILURE_RECORDS) {
        throw new PredictionError(`Minimum ${MIN_FAILURE_RECORDS} failure records required. Got ${failures?.length || 0}.`);
    }

    // Validate and sort failures by operatingHours
    const validFailures = failures
        .filter(f => f.operatingHours !== null && f.operatingHours !== undefined && !isNaN(f.operatingHours))
        .sort((a, b) => a.operatingHours - b.operatingHours);

    if (validFailures.length < MIN_FAILURE_RECORDS) {
        throw new PredictionError(`Only ${validFailures.length} valid failure records after filtering NaN values. Minimum ${MIN_FAILURE_RECORDS} required.`);
    }

    // Calculate intervals between consecutive failures
    const intervals: number[] = [];
    for (let i = 1; i < validFailures.length; i++) {
        const interval = validFailures[i].operatingHours - validFailures[i - 1].operatingHours;
        if (interval > 0) {
            intervals.push(interval);
        }
    }

    if (intervals.length === 0) {
        throw new PredictionError('No valid intervals between failures found');
    }

    // Calculate statistics
    const mtbf = ss.mean(intervals);
    const stdDev = ss.standardDeviation(intervals);
    const variance = ss.variance(intervals);

    // Detect trend using simple linear regression on intervals
    const xValues = Array.from({ length: intervals.length }, (_, i) => i);
    const regression = ss.linearRegressionLine(ss.linearRegression(xValues.map((x, i) => [x, intervals[i]])));
    const slope = ss.linearRegression(xValues.map((x, i) => [x, intervals[i]])).m;

    let trend: 'improving' | 'stable' | 'degrading';
    const slopeThreshold = mtbf * 0.05; // 5% of MTBF as threshold
    if (slope > slopeThreshold) {
        trend = 'improving'; // Intervals increasing = longer between failures
    } else if (slope < -slopeThreshold) {
        trend = 'degrading'; // Intervals decreasing = shorter between failures
    } else {
        trend = 'stable';
    }

    // Get last failure
    const lastFailure = validFailures[validFailures.length - 1];
    const hoursSinceLastFailure = currentOperatingHours - lastFailure.operatingHours;

    if (hoursSinceLastFailure < 0) {
        throw new PredictionError('Current operating hours cannot be less than last failure operating hours');
    }

    // Calculate failure probabilities using normal distribution approximation
    // P(failure) = 1 - CDF(time_since_last)
    // where CDF is the cumulative distribution function of normal distribution
    let failureProbability30Days: number;
    let failureProbability7Days: number;

    if (stdDev > 0) {
        // Z-score for 30 days (720 hours) from now
        const hours30Days = hoursSinceLastFailure + (30 * HOURS_PER_DAY);
        const zScore30 = (hours30Days - mtbf) / stdDev;
        failureProbability30Days = 1 - ss.cumulativeStdNormalProbability(zScore30);

        // Z-score for 7 days (168 hours) from now  
        const hours7Days = hoursSinceLastFailure + (7 * HOURS_PER_DAY);
        const zScore7 = (hours7Days - mtbf) / stdDev;
        failureProbability7Days = 1 - ss.cumulativeStdNormalProbability(zScore7);
    } else {
        // If no variance, use simple threshold-based probability
        failureProbability30Days = hoursSinceLastFailure + (30 * HOURS_PER_DAY) >= mtbf ? 0.5 : 0.1;
        failureProbability7Days = hoursSinceLastFailure + (7 * HOURS_PER_DAY) >= mtbf ? 0.5 : 0.1;
    }

    // Clamp probabilities between 0 and 1
    failureProbability30Days = Math.max(0, Math.min(1, failureProbability30Days));
    failureProbability7Days = Math.max(0, Math.min(1, failureProbability7Days));

    // Calculate next failure estimate
    let nextFailureEstimate: Date | null = null;
    if (mtbf > hoursSinceLastFailure) {
        const remainingHours = mtbf - hoursSinceLastFailure;
        const remainingDays = remainingHours / HOURS_PER_DAY;
        nextFailureEstimate = new Date(Date.now() + remainingDays * 24 * 60 * 60 * 1000);
    }

    // Confidence based on sample size (more data = higher confidence, max 0.95)
    const baseConfidence = 0.5;
    const confidenceIncrement = Math.min(0.45, (validFailures.length - MIN_FAILURE_RECORDS) * 0.02);
    const confidence = baseConfidence + confidenceIncrement;

    return {
        mtbf: Math.round(mtbf * 100) / 100,
        nextFailureEstimate,
        failureProbability30Days: Math.round(failureProbability30Days * 100) / 100,
        failureProbability7Days: Math.round(failureProbability7Days * 100) / 100,
        confidence: Math.round(confidence * 100) / 100,
        sampleSize: validFailures.length,
        stdDev: Math.round(stdDev * 100) / 100,
        trend,
    };
}

/**
 * Calculate MTBF for multiple parts in batch
 */
export function calculateMTBFBatch(
    partFailures: Map<string, FailureRecord[]>,
    currentHoursMap: Map<string, number>
): Map<string, MTBFResult | PredictionError> {
    const results = new Map<string, MTBFResult | PredictionError>();

    for (const [partId, failures] of partFailures.entries()) {
        const currentHours = currentHoursMap.get(partId) || 0;
        try {
            const result = calculateMTBF(failures, currentHours);
            results.set(partId, result);
        } catch (error) {
            results.set(partId, error instanceof PredictionError ? error : new PredictionError(String(error)));
        }
    }

    return results;
}

/**
 * Calculate remaining useful life estimate based on MTBF
 */
export function estimateRUL(
    mtbf: number,
    hoursSinceLastFailure: number,
    confidence: number
): { remainingHours: number; remainingDays: number; confidence: number } {
    const remainingHours = Math.max(0, mtbf - hoursSinceLastFailure);
    const remainingDays = remainingHours / HOURS_PER_DAY;

    return {
        remainingHours: Math.round(remainingHours * 100) / 100,
        remainingDays: Math.round(remainingDays * 10) / 10,
        confidence,
    };
}
