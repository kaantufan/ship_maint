import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    getTenantBrandingSubdomain,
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

describe('tenant branding host contract', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('uses the tenant label only on the production wildcard domain', () => {
        const originalWindow = window;
        const testWindow = Object.create(originalWindow) as Window;
        Object.defineProperty(testWindow, 'location', {
            configurable: true,
            value: { ...originalWindow.location, hostname: 'acme-maritime.neryth.com' },
        });
        vi.stubGlobal('window', testWindow);

        expect(getTenantBrandingSubdomain()).toBe('acme-maritime');
    });

    it('does not let a custom domain manufacture a tenant lookup label', () => {
        const originalWindow = window;
        const testWindow = Object.create(originalWindow) as Window;
        Object.defineProperty(testWindow, 'location', {
            configurable: true,
            value: { ...originalWindow.location, hostname: 'ops.customer.example' },
        });
        vi.stubGlobal('window', testWindow);

        expect(getTenantBrandingSubdomain()).toBeUndefined();
    });
});
