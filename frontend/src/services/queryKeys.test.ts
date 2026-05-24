/**
 * queryKeys.test.ts — Tier 4 query key shape stability (snapshot test)
 *
 * Verifies that the queryKeys factory returns stable, predictable shapes.
 * If someone accidentally breaks a key factory, these tests will catch it.
 *
 *  (1) Each key is a readonly array
 *  (2) Key first element matches the domain prefix
 *  (3) Parameterized keys include the parameter value
 *  (4) All top-level domains are present
 */
import { describe, it, expect } from 'vitest';
import { queryKeys } from './queryKeys';

// ─────────────────────────────────────────────────────────────────────────────
// Auth
// ─────────────────────────────────────────────────────────────────────────────

describe('queryKeys.auth', () => {
    it('auth.me() returns ["auth-me"]', () => {
        expect(queryKeys.auth.me()).toEqual(['auth-me']);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Dashboard
// ─────────────────────────────────────────────────────────────────────────────

describe('queryKeys.dashboard', () => {
    it('all() returns ["dashboard"]', () => {
        expect(queryKeys.dashboard.all()).toEqual(['dashboard']);
    });

    it('stats() includes facilityId', () => {
        const key = queryKeys.dashboard.stats('fac-1');
        expect(key[0]).toBe('dashboard');
        expect(key).toContain('fac-1');
    });

    it('stats() without facilityId still returns array', () => {
        const key = queryKeys.dashboard.stats();
        expect(Array.isArray(key)).toBe(true);
        expect(key[0]).toBe('dashboard');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Facilities
// ─────────────────────────────────────────────────────────────────────────────

describe('queryKeys.facilities', () => {
    it('all() returns ["facilities"]', () => {
        expect(queryKeys.facilities.all()).toEqual(['facilities']);
    });

    it('detail(id) includes the id', () => {
        const key = queryKeys.facilities.detail('fac-42');
        expect(key).toContain('fac-42');
    });

    it('features(id) includes the id', () => {
        const key = queryKeys.facilities.features('fac-99');
        expect(key).toContain('fac-99');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Work Orders
// ─────────────────────────────────────────────────────────────────────────────

describe('queryKeys.workOrders', () => {
    it('all() returns array starting with "workOrders"', () => {
        const key = queryKeys.workOrders.all();
        expect(key[0]).toBe('workOrders');
    });

    it('detail(id) includes the id', () => {
        const key = queryKeys.workOrders.detail('wo-123');
        expect(key).toContain('wo-123');
    });

    it('all(params) includes params object', () => {
        const params = { status: 'OPEN', facilityId: 'f1' };
        const key = queryKeys.workOrders.all(params);
        expect(key).toContain(params);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Branding
// ─────────────────────────────────────────────────────────────────────────────

describe('queryKeys.branding', () => {
    it('current() returns ["branding"]', () => {
        expect(queryKeys.branding.current()).toEqual(['branding']);
    });

    it('public(subdomain) includes the subdomain', () => {
        const key = queryKeys.branding.public('acme');
        expect(key).toContain('acme');
    });

    it('public(undefined) works without subdomain', () => {
        const key = queryKeys.branding.public(undefined);
        expect(Array.isArray(key)).toBe(true);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Sensors
// ─────────────────────────────────────────────────────────────────────────────

describe('queryKeys.sensors', () => {
    it('predictions(partId) includes partId', () => {
        const key = queryKeys.sensors.predictions('part-55');
        expect(key).toContain('part-55');
    });

    it('readings(sensorId) includes sensorId', () => {
        const key = queryKeys.sensors.readings('sensor-1');
        expect(key).toContain('sensor-1');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Certificates
// ─────────────────────────────────────────────────────────────────────────────

describe('queryKeys.certificates', () => {
    it('all() starts with "certificates"', () => {
        expect(queryKeys.certificates.all()[0]).toBe('certificates');
    });

    it('detail(id) includes id', () => {
        expect(queryKeys.certificates.detail('cert-1')).toContain('cert-1');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Shape stability — all domains present
// ─────────────────────────────────────────────────────────────────────────────

describe('queryKeys — domain coverage', () => {
    it('has all expected top-level domains', () => {
        const expected = [
            'auth', 'dashboard', 'fleet', 'facilities', 'systems', 'parts',
            'maintenance', 'workOrders', 'inventory', 'bom', 'suppliers',
            'personnel', 'ranks', 'notifications', 'manuals', 'branding',
            'myAccount', 'qr', 'integrations', 'certificates', 'surveys',
            'compliance', 'purchaseOrders', 'sensors', 'timeEntries',
        ];

        for (const domain of expected) {
            expect(
                queryKeys[domain as keyof typeof queryKeys],
                `queryKeys.${domain} should exist`
            ).toBeDefined();
        }
    });

    it('every key factory returns a readonly array', () => {
        // Spot-check several factories
        const keys = [
            queryKeys.auth.me(),
            queryKeys.facilities.all(),
            queryKeys.workOrders.all(),
            queryKeys.branding.current(),
            queryKeys.notifications.unreadCount(),
        ];
        for (const key of keys) {
            expect(Array.isArray(key)).toBe(true);
        }
    });
});
