import { describe, it, expect } from 'vitest';
import {
    estimateWeibullParameters,
    performWeibullAnalysis,
    weibullReliability,
    weibullCDF,
    weibullPDF,
    weibullHazardRate,
    weibullMTTF,
    weibullMedianLife,
    weibullBLife,
    compareWeibullDistributions,
    WeibullError,
} from './weibullAnalysis';

describe('Weibull Analysis', () => {
    describe('estimateWeibullParameters', () => {
        it('should estimate parameters from failure times', () => {
            // Simulated failure times with shape ~2, scale ~1000
            const failureTimes = [450, 680, 890, 1100, 1250, 1400, 1600, 1800, 2100, 2500];

            const params = estimateWeibullParameters(failureTimes);

            expect(params.shape).toBeGreaterThan(0);
            expect(params.scale).toBeGreaterThan(0);
            expect(params.location).toBe(0);
        });

        it('should throw error for insufficient data', () => {
            expect(() => estimateWeibullParameters([100, 200])).toThrow(WeibullError);
        });

        it('should throw error for empty data', () => {
            expect(() => estimateWeibullParameters([])).toThrow(WeibullError);
        });

        it('should handle location parameter', () => {
            const failureTimes = [1450, 1680, 1890, 2100, 2250]; // offset by ~1000
            const location = 1000;

            const params = estimateWeibullParameters(failureTimes, location);

            expect(params.location).toBe(location);
            expect(params.shape).toBeGreaterThan(0);
            expect(params.scale).toBeGreaterThan(0);
        });

        it('should filter invalid values', () => {
            const failureTimes = [1000, NaN, 1500, null as any, 2000, undefined as any, 2500];
            
            // Should filter to 4 values, which is still >= 3 minimum
            const params = estimateWeibullParameters(failureTimes);
            expect(params.shape).toBeGreaterThan(0);
        });
    });

    describe('weibullReliability', () => {
        it('should return 1 at t=0', () => {
            const params = { shape: 2, scale: 1000, location: 0 };
            expect(weibullReliability(0, params)).toBe(1);
        });

        it('should return 1 before location parameter', () => {
            const params = { shape: 2, scale: 1000, location: 500 };
            expect(weibullReliability(400, params)).toBe(1);
        });

        it('should decrease reliability as time increases', () => {
            const params = { shape: 2, scale: 1000, location: 0 };
            
            const r100 = weibullReliability(100, params);
            const r500 = weibullReliability(500, params);
            const r1000 = weibullReliability(1000, params);
            
            expect(r100).toBeGreaterThan(r500);
            expect(r500).toBeGreaterThan(r1000);
        });
    });

    describe('weibullCDF', () => {
        it('should return 0 at t=0', () => {
            const params = { shape: 2, scale: 1000, location: 0 };
            expect(weibullCDF(0, params)).toBe(0);
        });

        it('should return ~0.63 at t=scale (characteristic life)', () => {
            const params = { shape: 2, scale: 1000, location: 0 };
            const cdf = weibullCDF(1000, params);
            expect(cdf).toBeCloseTo(0.632, 2); // 1 - exp(-1) ≈ 0.632
        });

        it('should approach 1 as t increases', () => {
            const params = { shape: 2, scale: 1000, location: 0 };
            const cdf = weibullCDF(10000, params);
            expect(cdf).toBeGreaterThan(0.99);
        });
    });

    describe('weibullHazardRate', () => {
        it('should return 0 at t=0 for shape > 1', () => {
            const params = { shape: 2, scale: 1000, location: 0 };
            expect(weibullHazardRate(0, params)).toBe(0);
        });

        it('should increase for shape > 1 (wear-out)', () => {
            const params = { shape: 2, scale: 1000, location: 0 };
            
            const h100 = weibullHazardRate(100, params);
            const h500 = weibullHazardRate(500, params);
            const h1000 = weibullHazardRate(1000, params);
            
            expect(h100).toBeLessThan(h500);
            expect(h500).toBeLessThan(h1000);
        });

        it('should decrease for shape < 1 (infant mortality)', () => {
            const params = { shape: 0.5, scale: 1000, location: 0 };
            
            const h100 = weibullHazardRate(100, params);
            const h500 = weibullHazardRate(500, params);
            
            expect(h100).toBeGreaterThan(h500);
        });
    });

    describe('weibullMTTF', () => {
        it('should calculate mean time to failure', () => {
            const params = { shape: 2, scale: 1000, location: 0 };
            const mttf = weibullMTTF(params);
            
            expect(mttf).toBeGreaterThan(0);
            // For shape=2, MTTF = scale * Γ(1.5) ≈ 1000 * 0.886 ≈ 886
            expect(mttf).toBeCloseTo(886, 0);
        });
    });

    describe('weibullMedianLife', () => {
        it('should calculate median life (B50)', () => {
            const params = { shape: 2, scale: 1000, location: 0 };
            const median = weibullMedianLife(params);
            
            // For shape=2, median = scale * (ln 2)^(1/2) ≈ 1000 * 0.832 ≈ 832
            expect(median).toBeCloseTo(832, -1);
        });
    });

    describe('weibullBLife', () => {
        it('should calculate B10 life', () => {
            const params = { shape: 2, scale: 1000, location: 0 };
            const b10 = weibullBLife(10, params);
            
            // 10% failure = 90% survival
            // B10 = scale * (-ln 0.9)^(1/shape)
            expect(b10).toBeGreaterThan(0);
            expect(b10).toBeLessThan(1000); // Less than characteristic life
        });

        it('should calculate B1 life', () => {
            const params = { shape: 2, scale: 1000, location: 0 };
            const b1 = weibullBLife(1, params);
            
            expect(b1).toBeGreaterThan(0);
            expect(b1).toBeLessThan(weibullBLife(10, params)); // B1 < B10
        });
    });

    describe('performWeibullAnalysis', () => {
        it('should perform complete analysis', () => {
            const failureTimes = [450, 680, 890, 1100, 1250, 1400, 1600, 1800, 2100, 2500];
            const currentHours = 3000;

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
            expect(result.confidence).toBeGreaterThan(0);
            expect(result.sampleSize).toBe(10);
        });

        it('should determine fit quality based on sample size', () => {
            const smallSample = [500, 800, 1200];
            const result = performWeibullAnalysis(smallSample, 1500);
            
            expect(result.fitQuality).toBe('poor');
            expect(result.confidence).toBeLessThan(0.8);
        });

        it('should have excellent fit with large sample', () => {
            const largeSample = Array.from({ length: 25 }, (_, i) => 500 + i * 100);
            const result = performWeibullAnalysis(largeSample, 3500);
            
            expect(result.fitQuality).toBe('excellent');
            expect(result.confidence).toBeGreaterThanOrEqual(0.9);
        });
    });

    describe('compareWeibullDistributions', () => {
        it('should compare two distributions', () => {
            const params1 = { shape: 2, scale: 1000, location: 0 };
            const sample1 = [800, 1000, 1200];
            
            const params2 = { shape: 2.5, scale: 1200, location: 0 };
            const sample2 = [1000, 1200, 1400];

            const result = compareWeibullDistributions(params1, sample1, params2, sample2);

            expect(typeof result.areDifferent).toBe('boolean');
            expect(result.confidence).toBeGreaterThanOrEqual(0);
            expect(result.confidence).toBeLessThanOrEqual(1);
        });
    });
});
