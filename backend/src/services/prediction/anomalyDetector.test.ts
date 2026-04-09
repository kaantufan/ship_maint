import { describe, it, expect } from 'vitest';
import {
    detectAnomaly,
    detectAnomaliesBatch,
    detectMultiVariateAnomaly,
    detectSeasonalAnomaly,
    getRecommendedThreshold,
    AnomalyError,
    SensorReading,
} from './anomalyDetector';

describe('Anomaly Detector', () => {
    const createMockReading = (value: number, sensorId: string = 'sensor-1', sensorType: string = 'TEMPERATURE'): SensorReading => ({
        timestamp: new Date(),
        value,
        sensorId,
        sensorType,
    });

    describe('detectAnomaly', () => {
        it('should detect spike anomaly', () => {
            const history: SensorReading[] = [
                createMockReading(20),
                createMockReading(21),
                createMockReading(20),
                createMockReading(22),
                createMockReading(21),
            ];

            const reading = createMockReading(50); // Spike
            const result = detectAnomaly(reading, history, { sensitivity: 'medium' });

            expect(result.isAnomaly).toBe(true);
            expect(result.severity).toBe('critical');
            expect(result.context).toBe('spike');
            expect(result.zScore).toBeGreaterThan(2.5);
        });

        it('should not detect anomaly for normal reading', () => {
            const history: SensorReading[] = [
                createMockReading(20),
                createMockReading(21),
                createMockReading(20),
                createMockReading(22),
                createMockReading(21),
            ];

            const reading = createMockReading(21); // Normal value
            const result = detectAnomaly(reading, history, { sensitivity: 'medium' });

            expect(result.isAnomaly).toBe(false);
            expect(result.severity).toBe('info');
        });

        it('should detect drop anomaly', () => {
            const history: SensorReading[] = [
                createMockReading(50),
                createMockReading(51),
                createMockReading(50),
                createMockReading(52),
                createMockReading(51),
            ];

            const reading = createMockReading(20); // Drop
            const result = detectAnomaly(reading, history, { sensitivity: 'medium' });

            expect(result.isAnomaly).toBe(true);
            expect(result.context).toBe('drop');
        });

        it('should return no anomaly for insufficient history', () => {
            const history: SensorReading[] = [createMockReading(20)];
            const reading = createMockReading(50);

            const result = detectAnomaly(reading, history, { sensitivity: 'medium' });

            expect(result.isAnomaly).toBe(false);
            expect(result.severity).toBe('info');
        });

        it('should handle zero standard deviation', () => {
            const history: SensorReading[] = [
                createMockReading(20),
                createMockReading(20),
                createMockReading(20),
                createMockReading(20),
                createMockReading(20),
            ];

            const reading = createMockReading(25); // Different from constant history
            const result = detectAnomaly(reading, history, { sensitivity: 'medium', minWindowSize: 3 });

            expect(result.isAnomaly).toBe(true);
        });

        it('should respect sensitivity settings', () => {
            const history: SensorReading[] = Array.from({ length: 20 }, () => createMockReading(20));
            const reading = createMockReading(28); // 40% increase

            const highSens = detectAnomaly(reading, history, { sensitivity: 'high' });
            const mediumSens = detectAnomaly(reading, history, { sensitivity: 'medium' });
            const lowSens = detectAnomaly(reading, history, { sensitivity: 'low' });

            // High sensitivity should catch it, low might not
            expect(highSens.threshold).toBeLessThan(lowSens.threshold);
        });
    });

    describe('detectAnomaliesBatch', () => {
        it('should process multiple sensors', () => {
            const readings: SensorReading[] = [
                ...Array.from({ length: 5 }, (_, i) => ({ 
                    timestamp: new Date(Date.now() - (5-i) * 60000), 
                    value: 20, 
                    sensorId: 'temp-1', 
                    sensorType: 'TEMPERATURE' as const 
                })),
                { timestamp: new Date(), value: 30, sensorId: 'temp-1', sensorType: 'TEMPERATURE' }, // Anomaly
                ...Array.from({ length: 5 }, (_, i) => ({ 
                    timestamp: new Date(Date.now() - (5-i) * 60000), 
                    value: 100, 
                    sensorId: 'vib-1', 
                    sensorType: 'VIBRATION' as const 
                })),
                { timestamp: new Date(), value: 200, sensorId: 'vib-1', sensorType: 'VIBRATION' }, // Anomaly
            ];

            const results = detectAnomaliesBatch(readings, { sensitivity: 'medium' });

            expect(results.has('temp-1')).toBe(true);
            expect(results.has('vib-1')).toBe(true);
            
            const tempResults = results.get('temp-1')!;
            expect(tempResults[tempResults.length - 1].isAnomaly).toBe(true);
        });
    });

    describe('detectMultiVariateAnomaly', () => {
        it('should detect multivariate anomaly', () => {
            const currentReadings = new Map<string, number>([
                ['temp-1', 50],
                ['vib-1', 150],
                ['pressure-1', 200],
            ]);

            const historicalData = new Map<string, number[]>([
                ['temp-1', [20, 21, 20, 22, 21]],
                ['vib-1', [100, 102, 101, 103, 102]],
                ['pressure-1', [100, 101, 100, 102, 101]],
            ]);

            const result = detectMultiVariateAnomaly(currentReadings, historicalData);

            expect(result.isAnomaly).toBe(true);
            expect(result.mahalanobisDistance).toBeGreaterThan(0);
            expect(result.sensorResults.size).toBeGreaterThan(0);
        });

        it('should handle single sensor as univariate', () => {
            const currentReadings = new Map<string, number>([
                ['temp-1', 50],
            ]);

            const historicalData = new Map<string, number[]>([
                ['temp-1', [20, 21, 20, 22, 21]],
            ]);

            const result = detectMultiVariateAnomaly(currentReadings, historicalData);

            expect(result.sensorResults.has('temp-1')).toBe(true);
        });

        it('should return no anomaly for insufficient data', () => {
            const currentReadings = new Map<string, number>([['temp-1', 50]]);
            const historicalData = new Map<string, number[]>();

            const result = detectMultiVariateAnomaly(currentReadings, historicalData);

            expect(result.isAnomaly).toBe(false);
        });
    });

    describe('detectSeasonalAnomaly', () => {
        it('should detect seasonal anomaly', () => {
            const reading: SensorReading = createMockReading(50);
            const historicalSameTime: SensorReading[] = [
                createMockReading(20),
                createMockReading(21),
                createMockReading(20),
                createMockReading(22),
            ];

            const result = detectSeasonalAnomaly(reading, historicalSameTime);

            expect(result.isAnomaly).toBe(true);
            expect(result.severity).toBe('critical');
        });

        it('should not detect anomaly within expected variation', () => {
            const reading: SensorReading = createMockReading(22);
            const historicalSameTime: SensorReading[] = [
                createMockReading(20),
                createMockReading(21),
                createMockReading(20),
                createMockReading(22),
            ];

            const result = detectSeasonalAnomaly(reading, historicalSameTime, { period: 'daily', expectedVariation: 0.5 });

            expect(result.isAnomaly).toBe(false);
        });

        it('should handle insufficient historical data', () => {
            const reading: SensorReading = createMockReading(50);
            const historicalSameTime: SensorReading[] = [createMockReading(20)];

            const result = detectSeasonalAnomaly(reading, historicalSameTime);

            expect(result.isAnomaly).toBe(false);
            expect(result.severity).toBe('info');
        });
    });

    describe('getRecommendedThreshold', () => {
        it('should return higher threshold for temperature', () => {
            const threshold = getRecommendedThreshold('TEMPERATURE');
            expect(threshold).toBe(3.0);
        });

        it('should return lower threshold for vibration', () => {
            const threshold = getRecommendedThreshold('VIBRATION');
            expect(threshold).toBe(2.0);
        });

        it('should return default threshold for unknown type', () => {
            const threshold = getRecommendedThreshold('UNKNOWN');
            expect(threshold).toBe(2.5);
        });

        it('should handle known sensor types', () => {
            expect(getRecommendedThreshold('TEMPERATURE')).toBe(3.0);
            expect(getRecommendedThreshold('VIBRATION')).toBe(2.0);
            expect(getRecommendedThreshold('PRESSURE')).toBe(2.5);
            expect(getRecommendedThreshold('UNKNOWN')).toBe(2.5);
        });
    });
});
