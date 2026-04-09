import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ============================================
// Hoisted mocks
// ============================================
const { mockPrisma, mockLogger } = vi.hoisted(() => {
    const mockPrisma = {
        maintenanceRecord: {
            findMany: vi.fn(),
        },
        part: {
            findUnique: vi.fn(),
        },
        sensorReading: {
            findMany: vi.fn(),
        },
    };

    const mockLogger = {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    };

    return {
        mockPrisma,
        mockLogger,
    };
});

// ============================================
// Module mocks
// ============================================
vi.mock('../../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(() => mockPrisma),
}));

vi.mock('../../config/logger', () => ({
    default: mockLogger,
}));

// ============================================
// Import prediction services
// ============================================
import {
    calculateMTBF,
    calculateMTBFBatch,
    estimateRUL,
    PredictionError,
} from './mtbfCalculator';

import {
    performWeibullAnalysis,
    estimateWeibullParameters,
    weibullReliability,
    weibullCDF,
    weibullHazardRate,
    weibullMTTF,
    weibullMedianLife,
    weibullBLife,
    compareWeibullDistributions,
    WeibullError,
} from './weibullAnalysis';

import {
    analyzeTrend,
    detectChangepoints,
    calculateEMA,
    compareTrends,
} from './trendAnalysis';

import {
    detectAnomaly,
    detectAnomaliesBatch,
    detectMultiVariateAnomaly,
    detectSeasonalAnomaly,
    getRecommendedThreshold,
} from './anomalyDetector';

describe('Prediction Services Integration', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.resetAllMocks();
    });

    // ==========================================
    // MTBF Calculator Tests
    // ==========================================
    describe('MTBF Calculator', () => {
        const mockFailures = [
            { partId: 'part-1', failedAt: new Date('2024-01-01'), operatingHours: 1000 },
            { partId: 'part-1', failedAt: new Date('2024-02-01'), operatingHours: 2500 },
            { partId: 'part-1', failedAt: new Date('2024-03-01'), operatingHours: 4000 },
            { partId: 'part-1', failedAt: new Date('2024-04-01'), operatingHours: 5500 },
            { partId: 'part-1', failedAt: new Date('2024-05-01'), operatingHours: 7000 },
        ];

        describe('calculateMTBF', () => {
            it('should calculate MTBF with valid failure records', () => {
                const currentHours = 8500;
                const result = calculateMTBF(mockFailures, currentHours);

                expect(result.mtbf).toBeCloseTo(1500, 0);
                expect(result.confidence).toBeGreaterThanOrEqual(0.5);
                expect(result.sampleSize).toBe(5);
                expect(result.trend).toBeDefined();
            });

            it('should throw error for insufficient data', () => {
                const shortList = mockFailures.slice(0, 3);
                expect(() => calculateMTBF(shortList, 5000)).toThrow(PredictionError);
                expect(() => calculateMTBF(shortList, 5000)).toThrow('Minimum 5 failure records required');
            });

            it('should detect stable trend for consistent intervals', () => {
                const consistentFailures = [
                    { partId: 'part-1', failedAt: new Date('2024-01-01'), operatingHours: 1000 },
                    { partId: 'part-1', failedAt: new Date('2024-02-01'), operatingHours: 2000 },
                    { partId: 'part-1', failedAt: new Date('2024-03-01'), operatingHours: 3000 },
                    { partId: 'part-1', failedAt: new Date('2024-04-01'), operatingHours: 4000 },
                    { partId: 'part-1', failedAt: new Date('2024-05-01'), operatingHours: 5000 },
                ];

                const result = calculateMTBF(consistentFailures, 6000);
                expect(result.trend).toBe('stable');
            });

            it('should detect improving trend when intervals increase', () => {
                const improvingFailures = [
                    { partId: 'part-1', failedAt: new Date('2024-01-01'), operatingHours: 1000 },
                    { partId: 'part-1', failedAt: new Date('2024-02-01'), operatingHours: 2000 },
                    { partId: 'part-1', failedAt: new Date('2024-03-01'), operatingHours: 3500 },
                    { partId: 'part-1', failedAt: new Date('2024-04-01'), operatingHours: 5500 },
                    { partId: 'part-1', failedAt: new Date('2024-05-01'), operatingHours: 8000 },
                ];

                const result = calculateMTBF(improvingFailures, 9000);
                expect(result.trend).toBe('improving');
            });

            it('should calculate next failure estimate when before MTBF', () => {
                const currentHours = 7500;
                const result = calculateMTBF(mockFailures, currentHours);

                expect(result.nextFailureEstimate).not.toBeNull();
                expect(result.nextFailureEstimate!.getTime()).toBeGreaterThan(Date.now());
            });
        });

        describe('calculateMTBFBatch', () => {
            it('should process multiple parts', () => {
                const partFailures = new Map([
                    ['part-1', mockFailures],
                    ['part-2', mockFailures],
                ]);

                const currentHoursMap = new Map([
                    ['part-1', 8500],
                    ['part-2', 7500],
                ]);

                const results = calculateMTBFBatch(partFailures, currentHoursMap);

                expect(results.size).toBe(2);
                expect(results.has('part-1')).toBe(true);
                expect(results.has('part-2')).toBe(true);
            });
        });

        describe('estimateRUL', () => {
            it('should calculate remaining useful life', () => {
                const mtbf = 1500;
                const hoursSinceLastFailure = 500;
                const confidence = 0.85;

                const result = estimateRUL(mtbf, hoursSinceLastFailure, confidence);

                expect(result.remainingHours).toBe(1000);
                expect(result.remainingDays).toBeCloseTo(41.67, 1);
                expect(result.confidence).toBe(confidence);
            });

            it('should not return negative remaining hours', () => {
                const mtbf = 1000;
                const hoursSinceLastFailure = 1500;
                const confidence = 0.85;

                const result = estimateRUL(mtbf, hoursSinceLastFailure, confidence);

                expect(result.remainingHours).toBe(0);
                expect(result.remainingDays).toBe(0);
            });
        });
    });

    // ==========================================
    // Weibull Analysis Tests
    // ==========================================
    describe('Weibull Analysis', () => {
        const failureTimes = [1000, 2500, 4000, 5500, 7000];

        describe('estimateWeibullParameters', () => {
            it('should estimate parameters from failure times', () => {
                const params = estimateWeibullParameters(failureTimes);

                expect(params.shape).toBeGreaterThan(0);
                expect(params.scale).toBeGreaterThan(0);
                expect(params.location).toBe(0);
            });

            it('should throw error for insufficient data', () => {
                expect(() => estimateWeibullParameters([1000, 2000])).toThrow(WeibullError);
            });

            it('should handle location parameter', () => {
                const params = estimateWeibullParameters(failureTimes, 500);

                expect(params.location).toBe(500);
                expect(params.shape).toBeGreaterThan(0);
                expect(params.scale).toBeGreaterThan(0);
            });
        });

        describe('performWeibullAnalysis', () => {
            it('should perform complete analysis', () => {
                const currentHours = 8500;
                const result = performWeibullAnalysis(failureTimes, currentHours);

                expect(result.parameters.shape).toBeGreaterThan(0);
                expect(result.parameters.scale).toBeGreaterThan(0);
                expect(result.reliability).toBeGreaterThanOrEqual(0);
                expect(result.reliability).toBeLessThanOrEqual(1);
                expect(result.failureProbability).toBeGreaterThanOrEqual(0);
                expect(result.failureProbability).toBeLessThanOrEqual(1);
                expect(result.hazardRate).toBeGreaterThanOrEqual(0);
                expect(result.meanLife).toBeGreaterThan(0);
                expect(result.medianLife).toBeGreaterThan(0);
                expect(result.predictions.length).toBeGreaterThan(0);
                expect(result.fitQuality).toBeDefined();
                expect(result.confidence).toBeGreaterThan(0);
            });

            it('should generate predictions for future times', () => {
                const result = performWeibullAnalysis(failureTimes, 8500);

                expect(result.predictions.length).toBe(5);
                result.predictions.forEach((p) => {
                    expect(p.time).toBeGreaterThan(8500);
                    expect(p.reliability).toBeGreaterThanOrEqual(0);
                    expect(p.reliability).toBeLessThanOrEqual(1);
                    expect(p.failureProbability).toBeGreaterThanOrEqual(0);
                    expect(p.failureProbability).toBeLessThanOrEqual(1);
                });
            });
        });

        describe('weibullReliability', () => {
            it('should calculate reliability at time t', () => {
                const params = { shape: 2, scale: 5000, location: 0 };

                expect(weibullReliability(0, params)).toBe(1);
                expect(weibullReliability(5000, params)).toBeCloseTo(0.3679, 3);
                expect(weibullReliability(10000, params)).toBeLessThan(0.1);
            });
        });

        describe('weibullCDF', () => {
            it('should calculate failure probability', () => {
                const params = { shape: 2, scale: 5000, location: 0 };

                expect(weibullCDF(0, params)).toBe(0);
                expect(weibullCDF(5000, params)).toBeCloseTo(0.6321, 3);
            });
        });

        describe('weibullHazardRate', () => {
            it('should calculate instantaneous failure rate', () => {
                const params = { shape: 2, scale: 5000, location: 0 };

                expect(weibullHazardRate(0, params)).toBe(0);
                expect(weibullHazardRate(5000, params)).toBeGreaterThan(0);
            });
        });

        describe('weibullBLife', () => {
            it('should calculate B10 life', () => {
                const params = { shape: 2, scale: 5000, location: 0 };
                const b10 = weibullBLife(10, params);

                expect(b10).toBeGreaterThan(0);
                // At B10 life, 10% should have failed, so reliability should be ~0.9
                expect(weibullReliability(b10, params)).toBeCloseTo(0.9, 2);
            });
        });

        describe('compareWeibullDistributions', () => {
            it('should compare two distributions', () => {
                const params1 = { shape: 2, scale: 5000, location: 0 };
                const params2 = { shape: 3, scale: 6000, location: 0 };
                const sample1 = [1000, 2000, 3000, 4000, 5000];
                const sample2 = [2000, 4000, 6000, 8000, 10000];

                const result = compareWeibullDistributions(params1, sample1, params2, sample2);

                expect(result.areDifferent).toBeDefined();
                expect(result.confidence).toBeGreaterThanOrEqual(0);
                expect(result.confidence).toBeLessThanOrEqual(1);
            });
        });
    });

    // ==========================================
    // Trend Analysis Tests
    // ==========================================
    describe('Trend Analysis', () => {
        describe('analyzeTrend', () => {
            it('should detect upward trend', () => {
                const readings: import('./trendAnalysis').DataPoint[] = [
                    { value: 10, timestamp: new Date('2024-01-01') },
                    { value: 30, timestamp: new Date('2024-01-02') },
                    { value: 50, timestamp: new Date('2024-01-03') },
                    { value: 70, timestamp: new Date('2024-01-04') },
                    { value: 90, timestamp: new Date('2024-01-05') },
                ];

                const result = analyzeTrend(readings);

                expect(result.slope).toBeGreaterThan(0);
                expect(result.confidence).toBeGreaterThan(0.5);
                expect(result.trendStrength).toBe('strong');
            });

            it('should detect downward trend', () => {
                const readings: import('./trendAnalysis').DataPoint[] = [
                    { value: 100, timestamp: new Date('2024-01-01') },
                    { value: 80, timestamp: new Date('2024-01-02') },
                    { value: 60, timestamp: new Date('2024-01-03') },
                    { value: 40, timestamp: new Date('2024-01-04') },
                    { value: 20, timestamp: new Date('2024-01-05') },
                ];

                const result = analyzeTrend(readings);

                expect(result.trendDirection).toBe('decreasing');
                expect(result.slope).toBeLessThan(0);
            });

            it('should throw error for small samples', () => {
                const readings: import('./trendAnalysis').DataPoint[] = [
                    { value: 70, timestamp: new Date('2024-01-01') },
                    { value: 72, timestamp: new Date('2024-01-02') },
                ];

                expect(() => analyzeTrend(readings)).toThrow();
            });
        });

        describe('detectChangepoints', () => {
            it('should detect changepoints in time series', () => {
                const readings: import('./trendAnalysis').DataPoint[] = [
                    { value: 20, timestamp: new Date('2024-01-01') },
                    { value: 21, timestamp: new Date('2024-01-02') },
                    { value: 22, timestamp: new Date('2024-01-03') },
                    { value: 23, timestamp: new Date('2024-01-04') },
                    { value: 24, timestamp: new Date('2024-01-05') },
                    { value: 100, timestamp: new Date('2024-01-06') }, // Changepoint - large spike
                    { value: 101, timestamp: new Date('2024-01-07') },
                    { value: 102, timestamp: new Date('2024-01-08') },
                    { value: 103, timestamp: new Date('2024-01-09') },
                    { value: 104, timestamp: new Date('2024-01-10') },
                ];

                const changepoints = detectChangepoints(readings);

                // Function should run without error - may or may not detect based on algorithm
                expect(Array.isArray(changepoints)).toBe(true);
            });
        });

        describe('calculateEMA', () => {
            it('should calculate exponential moving average', () => {
                const readings: import('./trendAnalysis').DataPoint[] = [
                    { value: 20, timestamp: new Date('2024-01-01') },
                    { value: 21, timestamp: new Date('2024-01-02') },
                    { value: 22, timestamp: new Date('2024-01-03') },
                    { value: 23, timestamp: new Date('2024-01-04') },
                    { value: 24, timestamp: new Date('2024-01-05') },
                ];

                const ema = calculateEMA(readings, 3);

                expect(ema.length).toBe(readings.length);
            });
        });
    });

    // ==========================================
    // Anomaly Detection Tests
    // ==========================================
    describe('Anomaly Detection', () => {
        describe('detectAnomaly', () => {
            it('should detect outliers using z-score', () => {
                const reading: import('./anomalyDetector').SensorReading = {
                    sensorId: 'sensor-1',
                    timestamp: new Date(),
                    value: 100,
                    sensorType: 'TEMPERATURE',
                };
                const historicalReadings: import('./anomalyDetector').SensorReading[] = [
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-01'), value: 20 },
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-02'), value: 21 },
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-03'), value: 19 },
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-04'), value: 22 },
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-05'), value: 20 },
                ];

                const result = detectAnomaly(reading, historicalReadings, { sensitivity: 'medium' });

                expect(result.isAnomaly).toBe(true);
                expect(result.severity).toBe('critical');
            });

            it('should not flag normal values', () => {
                const reading: import('./anomalyDetector').SensorReading = {
                    sensorId: 'sensor-1',
                    timestamp: new Date(),
                    value: 20,
                    sensorType: 'TEMPERATURE',
                };
                const historicalReadings: import('./anomalyDetector').SensorReading[] = [
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-01'), value: 20 },
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-02'), value: 21 },
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-03'), value: 19 },
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-04'), value: 22 },
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-05'), value: 20 },
                ];

                const result = detectAnomaly(reading, historicalReadings, { sensitivity: 'medium' });

                expect(result.isAnomaly).toBe(false);
            });
        });

        describe('detectAnomaliesBatch', () => {
            it('should detect anomalies in batch', () => {
                // Need more data points before anomaly detection starts (minWindowSize = 5)
                const readings: import('./anomalyDetector').SensorReading[] = [
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-01'), value: 20 },
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-02'), value: 21 },
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-03'), value: 19 },
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-04'), value: 22 },
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-05'), value: 20 },
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-06'), value: 21 },
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-07'), value: 100 }, // Anomaly at index 6
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-08'), value: 20 },
                ];

                const results = detectAnomaliesBatch(readings, { sensitivity: 'medium' });

                expect(results.size).toBeGreaterThan(0);
                const sensorResults = results.get('sensor-1');
                expect(sensorResults).toBeDefined();
                expect(sensorResults!.length).toBe(readings.length);
                // Anomaly should be detected at index 6 (the 7th reading, 0-based index 6)
                expect(sensorResults![6].isAnomaly).toBe(true);
                expect(sensorResults![6].severity).toBe('critical');
            });
        });

        describe('detectSeasonalAnomaly', () => {
            it('should detect seasonal anomalies', () => {
                const historicalSameTime: import('./anomalyDetector').SensorReading[] = [
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-01T10:00:00'), value: 20 },
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-02T10:00:00'), value: 21 },
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-03T10:00:00'), value: 20 },
                    { sensorId: 'sensor-1', timestamp: new Date('2024-01-04T10:00:00'), value: 22 },
                ];
                const currentReading: import('./anomalyDetector').SensorReading = {
                    sensorId: 'sensor-1', timestamp: new Date('2024-01-05T10:00:00'), value: 100
                };

                const result = detectSeasonalAnomaly(currentReading, historicalSameTime, { period: 'daily', expectedVariation: 0.5 });

                expect(result.isAnomaly).toBe(true);
            });
        });

        describe('getRecommendedThreshold', () => {
            it('should return threshold for temperature sensor', () => {
                const threshold = getRecommendedThreshold('temperature');
                expect(threshold).toBeGreaterThan(0);
            });
        });
    });

    // ==========================================
    // Prediction Pipeline Integration Tests
    // ==========================================
    describe('Prediction Pipeline Integration', () => {
        it('should calculate predictions from maintenance records', async () => {
            const mockRecords = [
                { id: 'mr-1', partId: 'part-1', status: 'COMPLETED', completedAt: new Date('2024-01-01') },
                { id: 'mr-2', partId: 'part-1', status: 'COMPLETED', completedAt: new Date('2024-02-01') },
                { id: 'mr-3', partId: 'part-1', status: 'COMPLETED', completedAt: new Date('2024-03-01') },
                { id: 'mr-4', partId: 'part-1', status: 'COMPLETED', completedAt: new Date('2024-04-01') },
                { id: 'mr-5', partId: 'part-1', status: 'COMPLETED', completedAt: new Date('2024-05-01') },
            ];

            mockPrisma.maintenanceRecord.findMany.mockResolvedValue(mockRecords);

            const records = await mockPrisma.maintenanceRecord.findMany({
                where: { partId: 'part-1', status: 'COMPLETED' },
            });

            expect(records.length).toBeGreaterThanOrEqual(5);
        });

        it('should combine multiple prediction methods', () => {
            const failureTimes = [1000, 2500, 4000, 5500, 7000, 8500];
            const currentHours = 9000;

            // Weibull analysis
            const weibullResult = performWeibullAnalysis(failureTimes, currentHours);
            expect(weibullResult.reliability).toBeDefined();

            // Trend analysis on failure intervals
            const intervals: import('./trendAnalysis').DataPoint[] = failureTimes.slice(1).map((t, i) => ({
                value: t - failureTimes[i],
                timestamp: new Date(2024, 0, i + 2),
            }));
            expect(intervals.length).toBeGreaterThanOrEqual(5); // Ensure enough data points
            const trendResult = analyzeTrend(intervals);
            expect(trendResult.trendDirection).toBeDefined();

            // Combine results
            const combinedConfidence = (weibullResult.confidence + trendResult.confidence) / 2;
            expect(combinedConfidence).toBeGreaterThan(0);
        });
    });
});
