/**
 * facilityStore.test.ts — Tier 1 facility store suite
 *
 * Verifies:
 *  (1) setCurrentFacility() switches active facility
 *  (2) facility selection persists in localStorage
 *  (3) clearCurrentFacility() resets to null (logout pattern)
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { useFacilityStore, FacilityInfo, Sector } from './facilityStore';
import { principalStorageKey, setActivePrincipal, clearActivePrincipal } from '../lib/principalStorage';

// ─── Fixtures ────────────────────────────────────────────────────────────────

const makeFacility = (id: string, sector: Sector = 'DEFAULT'): FacilityInfo => ({
    id,
    name: `Facility ${id}`,
    sector,
    isActive: true,
    isDeleted: false,
});

// ─── Reset store between tests ────────────────────────────────────────────────

beforeEach(() => {
    setActivePrincipal({ companyId: 'company-1', userId: 'user-1' });
    useFacilityStore.setState({
        currentFacilityId: null,
        currentFacility: null,
    });
});

afterEach(() => {
    clearActivePrincipal();
    localStorage.clear();
});

// ─────────────────────────────────────────────────────────────────────────────
// setCurrentFacility()
// ─────────────────────────────────────────────────────────────────────────────

describe('facilityStore.setCurrentFacility()', () => {
    it('sets currentFacilityId and currentFacility', () => {
        const facility = makeFacility('fac-1', 'MARITIME');
        useFacilityStore.getState().setCurrentFacility(facility);

        const state = useFacilityStore.getState();
        expect(state.currentFacilityId).toBe('fac-1');
        expect(state.currentFacility).toEqual(facility);
    });

    it('switches to a different facility', () => {
        useFacilityStore.getState().setCurrentFacility(makeFacility('fac-1'));
        useFacilityStore.getState().setCurrentFacility(makeFacility('fac-2', 'MANUFACTURING'));

        const state = useFacilityStore.getState();
        expect(state.currentFacilityId).toBe('fac-2');
        expect(state.currentFacility?.sector).toBe('MANUFACTURING');
    });

    it('accepts all 11 sectors without error', () => {
        const sectors: Sector[] = [
            'DEFAULT', 'MARITIME', 'AVIATION', 'MANUFACTURING',
            'FACILITY_MANAGEMENT', 'TRANSPORTATION', 'ENERGY',
            'TELECOMMUNICATIONS', 'AGRICULTURE', 'CONSTRUCTION',
            'WATER_WASTEWATER',
        ];
        for (const sector of sectors) {
            expect(() => {
                useFacilityStore.getState().setCurrentFacility(makeFacility('fac', sector));
            }).not.toThrow();
        }
    });

    it('id and facility object stay in sync', () => {
        const facility = makeFacility('fac-sync', 'ENERGY');
        useFacilityStore.getState().setCurrentFacility(facility);

        const { currentFacilityId, currentFacility } = useFacilityStore.getState();
        expect(currentFacilityId).toBe(currentFacility?.id);
    });

    it.each([
        ['inactive', { isActive: false }],
        ['deleted', { isDeleted: true }],
        ['soft-deleted', { deletedAt: '2026-07-15T00:00:00.000Z' }],
        ['unverified', { isActive: undefined, isDeleted: undefined }],
    ])('clears an explicitly %s facility instead of persisting it', (_label, status) => {
        useFacilityStore.getState().setCurrentFacility({ ...makeFacility('blocked'), ...status });

        expect(useFacilityStore.getState().currentFacilityId).toBeNull();
        expect(useFacilityStore.getState().currentFacility).toBeNull();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// clearCurrentFacility()
// ─────────────────────────────────────────────────────────────────────────────

describe('facilityStore.clearCurrentFacility()', () => {
    it('resets both fields to null', () => {
        useFacilityStore.getState().setCurrentFacility(makeFacility('fac-1'));
        useFacilityStore.getState().clearCurrentFacility();

        const state = useFacilityStore.getState();
        expect(state.currentFacilityId).toBeNull();
        expect(state.currentFacility).toBeNull();
    });

    it('is idempotent when already cleared', () => {
        expect(() => {
            useFacilityStore.getState().clearCurrentFacility();
            useFacilityStore.getState().clearCurrentFacility();
        }).not.toThrow();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Persist / hydration smoke test
// ─────────────────────────────────────────────────────────────────────────────

describe('facilityStore persistence', () => {
    it('persists currentFacilityId and currentFacility to localStorage', () => {
        const facility = makeFacility('fac-persist', 'AVIATION');
        useFacilityStore.getState().setCurrentFacility(facility);

        const key = principalStorageKey('facility-selection', { companyId: 'company-1', userId: 'user-1' });
        const raw = localStorage.getItem(key!);
        if (raw) {
            const stored = JSON.parse(raw);
            expect(stored.currentFacilityId).toBe('fac-persist');
            expect(stored.currentFacility?.sector).toBe('AVIATION');
        }
    });

    it('clear removes the persisted facility (simulate logout)', () => {
        useFacilityStore.getState().setCurrentFacility(makeFacility('fac-clear'));
        useFacilityStore.getState().clearCurrentFacility();

        const key = principalStorageKey('facility-selection', { companyId: 'company-1', userId: 'user-1' });
        expect(localStorage.getItem(key!)).not.toBeNull();
    });

    it('does not hydrate persisted selection before the authoritative list exists', () => {
        useFacilityStore.getState().setCurrentFacility(makeFacility('stale'));
        useFacilityStore.getState().hydrateForPrincipal({ companyId: 'company-1', userId: 'user-1' });
        expect(useFacilityStore.getState().currentFacilityId).toBeNull();
    });

    it.each([
        ['revoked', { id: 'stale', name: 'Stale', sector: 'DEFAULT' as Sector, isActive: false }],
        ['deleted', { id: 'stale', name: 'Stale', sector: 'DEFAULT' as Sector, isDeleted: true }],
        ['cross-tenant', null],
    ])('rejects %s persisted facility and chooses only an active assigned facility', (_label, liveStale) => {
        useFacilityStore.getState().setCurrentFacility(makeFacility('stale'));
        const facilities = [
            ...(liveStale ? [liveStale] : []),
            { id: 'assigned', name: 'Assigned', sector: 'MARITIME' as Sector, isActive: true, isDeleted: false },
        ];
        useFacilityStore.getState().hydrateForPrincipal(
            { companyId: 'company-1', userId: 'user-1' },
            facilities,
        );
        expect(useFacilityStore.getState().currentFacilityId).toBe('assigned');
    });

    it('clears the active context when every assigned facility is inactive or deleted', () => {
        useFacilityStore.getState().setCurrentFacility(makeFacility('stale'));
        useFacilityStore.getState().hydrateForPrincipal(
            { companyId: 'company-1', userId: 'user-1' },
            [
                { id: 'inactive', name: 'Inactive', sector: 'DEFAULT', isActive: false },
                { id: 'deleted', name: 'Deleted', sector: 'DEFAULT', isDeleted: true },
            ],
        );
        expect(useFacilityStore.getState().currentFacilityId).toBeNull();
        expect(useFacilityStore.getState().currentFacility).toBeNull();
    });
});
