import { describe, expect, it } from 'vitest';
import { isImplausibleRise } from './runningHoursPlausibility';

const now = new Date('2026-11-29T12:00:00.000Z');

describe('isImplausibleRise', () => {
    it('flags a rise beyond 24 hours per day since the last reading (10120 typed for 1012)', () => {
        expect(isImplausibleRise(1000, 10120, '2026-11-28T12:00:00.000Z', now)).toBe(true);
    });

    it('accepts up to 24 hours per elapsed day, at least one day', () => {
        expect(isImplausibleRise(1000, 1024, '2026-11-29T11:00:00.000Z', now)).toBe(false);
        expect(isImplausibleRise(1000, 1025, '2026-11-29T11:00:00.000Z', now)).toBe(true);
        expect(isImplausibleRise(1000, 1072, '2026-11-26T12:00:00.000Z', now)).toBe(false);
    });

    it('has nothing to compare without a valid previous reading date', () => {
        expect(isImplausibleRise(0, 99999, null, now)).toBe(false);
        expect(isImplausibleRise(0, 99999, 'not a date', now)).toBe(false);
    });
});
