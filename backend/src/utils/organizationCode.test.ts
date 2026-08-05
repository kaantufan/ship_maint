import { describe, expect, it } from 'vitest';
import {
    isValidOrganizationCode,
    normalizeOrganizationCode,
    parseOrganizationCode,
} from './organizationCode';

describe('organization code contract', () => {
    it.each([
        'ab',
        'a'.repeat(33),
        'a'.repeat(50),
        'fleet-01',
    ])('accepts provisionable organization code %s', (organization) => {
        expect(isValidOrganizationCode(organization)).toBe(true);
    });

    it('normalizes case and surrounding whitespace before validation', () => {
        expect(normalizeOrganizationCode('  Fleet-01  ')).toBe('fleet-01');
        expect(parseOrganizationCode('  Fleet-01  ')).toBe('fleet-01');
        expect(parseOrganizationCode('-fleet')).toBeNull();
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
