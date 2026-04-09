import { describe, it, expect } from 'vitest';
import {
    calculateMTBF,
    calculateMTBFBatch,
    estimateRUL,
    FailureRecord,
    PredictionError,
} from './mtbfCalculator';

describe('MTBF Calculator', () => {
    const mockFailures: FailureRecord[] = [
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

            expect(result.mtbf).toBeCloseTo(1500, 0); // ~1500 hours between failures
            expect(result.confidence).toBeGreaterThanOrEqual(0.5);
            expect(result.sampleSize).toBe(5);
            expect(result.trend).toBeDefined();
        });

        it('should throw error for insufficient data', () => {
            const shortList = mockFailures.slice(0, 3);
            expect(() => calculateMTBF(shortList, 5000)).toThrow(PredictionError);
            expect(() => calculateMTBF(shortList, 5000)).toThrow('Minimum 5 failure records required');
        });

        it('should throw error for empty data', () => {
            expect(() => calculateMTBF([], 5000)).toThrow(PredictionError);
        });

        it('should calculate failure probability', () => {
            const currentHours = 8500;
            const result = calculateMTBF(mockFailures, currentHours);

            expect(result.failureProbability30Days).toBeGreaterThanOrEqual(0);
            expect(result.failureProbability30Days).toBeLessThanOrEqual(1);
            expect(result.failureProbability7Days).toBeGreaterThanOrEqual(0);
            expect(result.failureProbability7Days).toBeLessThanOrEqual(1);
        });

        it('should detect stable trend for consistent intervals', () => {
            // Create failures with exactly 1000 hours between each
            const consistentFailures: FailureRecord[] = [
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
            // Create failures with increasing intervals
            const improvingFailures: FailureRecord[] = [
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
            const currentHours = 7500; // Just after last failure at 7000
            const result = calculateMTBF(mockFailures, currentHours);

            expect(result.nextFailureEstimate).not.toBeNull();
            expect(result.nextFailureEstimate!.getTime()).toBeGreaterThan(Date.now());
        });

        it('should return null for next failure when past MTBF', () => {
            const currentHours = 9000; // Well past expected next failure
            const result = calculateMTBF(mockFailures, currentHours);

            expect(result.nextFailureEstimate).toBeNull();
        });
    });

    describe('calculateMTBFBatch', () => {
        it('should process multiple parts', () => {
            const partFailures = new Map<string, FailureRecord[]>([
                ['part-1', mockFailures],
                ['part-2', mockFailures],
            ]);

            const currentHoursMap = new Map<string, number>([
                ['part-1', 8500],
                ['part-2', 7500],
            ]);

            const results = calculateMTBFBatch(partFailures, currentHoursMap);

            expect(results.size).toBe(2);
            expect(results.has('part-1')).toBe(true);
            expect(results.has('part-2')).toBe(true);
        });

        it('should handle errors for individual parts', () => {
            const partFailures = new Map<string, FailureRecord[]>([
                ['part-1', mockFailures],
                ['part-2', []], // Will error
            ]);

            const currentHoursMap = new Map<string, number>([
                ['part-1', 8500],
                ['part-2', 7500],
            ]);

            const results = calculateMTBFBatch(partFailures, currentHoursMap);

            expect(results.get('part-2')).toBeInstanceOf(PredictionError);
        });
    });

    describe('estimateRUL', () => {
        it('should calculate remaining useful life', () => {
            const mtbf = 1500;
            const hoursSinceLastFailure = 500;
            const confidence = 0.85;

            const result = estimateRUL(mtbf, hoursSinceLastFailure, confidence);

            expect(result.remainingHours).toBe(1000); // 1500 - 500
            expect(result.remainingDays).toBeCloseTo(41.67, 1); // 1000 / 24
            expect(result.confidence).toBe(confidence);
        });

        it('should not return negative remaining hours', () => {
            const mtbf = 1000;
            const hoursSinceLastFailure = 1500; // Past MTBF
            const confidence = 0.85;

            const result = estimateRUL(mtbf, hoursSinceLastFailure, confidence);

            expect(result.remainingHours).toBe(0);
            expect(result.remainingDays).toBe(0);
        });
    });
});
