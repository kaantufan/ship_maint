import { describe, expect, it } from 'vitest';
import {
    isValidOrganizationCode,
    normalizeOrganizationCode,
} from './authHost';

describe('organization code contract', () => {
    it.each([
        'ab',
        'a'.repeat(33),
        'a'.repeat(50),
        'fleet-01',
    ])('accepts provisionable organization code %s', (organization) => {
        expect(isValidOrganizationCode(organization)).toBe(true);
    });

    it('normalizes case and surrounding whitespace', () => {
        expect(normalizeOrganizationCode('  Fleet-01  ')).toBe('fleet-01');
        expect(isValidOrganizationCode('  Fleet-01  ')).toBe(true);
    });

    it.each([
        'a',
        'a'.repeat(51),
        '-fleet',
        'fleet-',
        'fleet_name',
    ])('rejects unsafe organization code %s', (organization) => {
        expect(isValidOrganizationCode(organization)).toBe(false);
    });
});
