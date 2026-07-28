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
import { QueryClient } from '@tanstack/react-query';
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

    it('list(params) includes params object below the root', () => {
        const params = { status: 'OPEN', facilityId: 'f1' };
        const key = queryKeys.workOrders.list(params);
        expect(key).toContain(params);
        expect(key.slice(0, 1)).toEqual(queryKeys.workOrders.all());
    });
});

describe('query-key root invalidation', () => {
    it('invalidates every parameterized workflow and inventory query from its canonical root', async () => {
        const queryClient = new QueryClient({
            defaultOptions: { queries: { retry: false, staleTime: Infinity } },
        });
        const parameterizedKeys = [
            queryKeys.purchaseOrders.list({ facilityId: 'facility-1', page: 2 }),
            queryKeys.purchaseOrders.detail('purchase-order-1'),
            queryKeys.materialRequests.list({ facilityId: 'facility-1' }),
            queryKeys.materialRequests.detail('material-request-1'),
            queryKeys.procurementInbox.list({ facilityId: 'facility-1', view: 'pending-approvals' }),
            queryKeys.procurementInbox.count('facility-1', 'manager-1', 'epoch-1'),
            queryKeys.inventory.list({ facilityId: 'facility-1', limit: 500 }),
            queryKeys.inventory.detail('inventory-item-1'),
            queryKeys.workOrders.list({ facilityId: 'facility-1', status: 'OPEN' }),
            queryKeys.workOrders.detail('work-order-1'),
            queryKeys.workOrders.materials('work-order-1'),
            queryKeys.systems.byFacility('facility-1'),
            queryKeys.parts.bySystem('system-1', 'facility-1'),
        ] as const;

        for (const key of parameterizedKeys) {
            queryClient.setQueryData(key, { cached: true });
        }

        await Promise.all([
            queryClient.invalidateQueries({ queryKey: queryKeys.purchaseOrders.all }),
            queryClient.invalidateQueries({ queryKey: queryKeys.materialRequests.all }),
            queryClient.invalidateQueries({ queryKey: queryKeys.procurementInbox.all }),
            queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() }),
            queryClient.invalidateQueries({ queryKey: queryKeys.workOrders.all() }),
            queryClient.invalidateQueries({ queryKey: queryKeys.systems.all }),
            queryClient.invalidateQueries({ queryKey: queryKeys.parts.all }),
        ]);

        for (const key of parameterizedKeys) {
            expect(queryClient.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true);
        }
    });

    it('uses stable roots and never appends undefined to a root key', () => {
        expect(queryKeys.purchaseOrders.all).toEqual(['purchase-orders']);
        expect(queryKeys.purchaseOrders.list({})).toEqual(['purchase-orders', 'list', {}]);
        expect(queryKeys.materialRequests.all).toEqual(['material-requests']);
        expect(queryKeys.materialRequests.list({})).toEqual(['material-requests', 'list', {}]);
        expect(queryKeys.procurementInbox.all).toEqual(['procurement-inbox']);
        expect(queryKeys.procurementInbox.list({})).toEqual(['procurement-inbox', 'list', {}]);
        expect(queryKeys.procurementInbox.count()).toEqual([
            'procurement-inbox',
            'count',
            null,
            null,
            null,
        ]);

        expect([
            queryKeys.purchaseOrders.all,
            queryKeys.materialRequests.all,
            queryKeys.procurementInbox.all,
        ].flat()).not.toContain(undefined);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Inventory
// ─────────────────────────────────────────────────────────────────────────────

describe('queryKeys.inventory', () => {
    it('scopes BOM inventory keys by the exact facility id', () => {
        expect(queryKeys.inventory.forBom('facility-1')).toEqual([
            'inventory',
            'bom',
            'facility-1',
        ]);
        expect(queryKeys.inventory.forBom('facility-2')).not.toEqual(
            queryKeys.inventory.forBom('facility-1'),
        );
    });

    it('keeps list and BOM keys below the inventory invalidation root', () => {
        expect(queryKeys.inventory.list({ facilityId: 'facility-1' })).toEqual([
            'inventory',
            'list',
            { facilityId: 'facility-1' },
        ]);
        expect(queryKeys.inventory.list({ facilityId: 'facility-1' }).slice(0, 1))
            .toEqual(queryKeys.inventory.all());
        expect(queryKeys.inventory.forBom('facility-1').slice(0, 1))
            .toEqual(queryKeys.inventory.all());
    });

    it('exposes exact mutable-data roots without including capabilities or legacy reconciliation', () => {
        expect(queryKeys.inventory.mutableRoots()).toStrictEqual([
            ['inventory', 'list'],
            ['inventory', 'detail'],
            ['inventory', 'bom'],
            ['inventory', 'movements'],
        ]);
        expect(queryKeys.inventory.mutableRoots()).not.toContainEqual(queryKeys.inventory.capabilities());
        expect(queryKeys.inventory.mutableRoots()).not.toContainEqual(queryKeys.inventory.legacy());
        expect(queryKeys.inventory.detail('item-1')).toStrictEqual(['inventory', 'detail', 'item-1']);
        expect(queryKeys.inventory.movements('item-1')).toStrictEqual(['inventory', 'movements', 'item-1']);
    });

    it('rejects a missing or blank BOM facility scope', () => {
        expect(() => queryKeys.inventory.forBom(undefined as never)).toThrow();
        expect(() => queryKeys.inventory.forBom('')).toThrow();

        if (false) {
            // @ts-expect-error A BOM inventory key cannot be global.
            queryKeys.inventory.forBom();
        }
    });
});

describe('queryKeys.bom', () => {
    it('isolates a component BOM by both facility and part', () => {
        expect(queryKeys.bom.byFacilityPart('facility-1', 'part-1')).toEqual([
            'bom',
            'facility',
            'facility-1',
            'part',
            'part-1',
        ]);
        expect(queryKeys.bom.byFacilityPart('facility-2', 'part-1')).not.toEqual(
            queryKeys.bom.byFacilityPart('facility-1', 'part-1'),
        );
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
            'auth', 'dashboard', 'facilities', 'systems', 'parts',
            'maintenance', 'workOrders', 'inventory', 'bom', 'suppliers',
            'personnel', 'ranks', 'notifications', 'manuals', 'branding',
            'myAccount', 'qr', 'integrations', 'certificates', 'surveys',
            'compliance', 'purchaseOrders', 'timeEntries',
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
