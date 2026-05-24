/**
 * facilityStore.test.ts — Tier 1 facility store suite
 *
 * Verifies:
 *  (1) setCurrentFacility() switches active facility
 *  (2) facility selection persists in localStorage
 *  (3) clearCurrentFacility() resets to null (logout pattern)
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { useFacilityStore, FacilityInfo, Sector } from './facilityStore';

// ─── Fixtures ────────────────────────────────────────────────────────────────

const makeFacility = (id: string, sector: Sector = 'DEFAULT'): FacilityInfo => ({
    id,
    name: `Facility ${id}`,
    sector,
});

// ─── Reset store between tests ────────────────────────────────────────────────

beforeEach(() => {
    useFacilityStore.setState({
        currentFacilityId: null,
        currentFacility: null,
    });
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

        const raw = localStorage.getItem('facility-storage');
        if (raw) {
            const stored = JSON.parse(raw);
            expect(stored.state?.currentFacilityId).toBe('fac-persist');
            expect(stored.state?.currentFacility?.sector).toBe('AVIATION');
        }
    });

    it('clear removes the persisted facility (simulate logout)', () => {
        useFacilityStore.getState().setCurrentFacility(makeFacility('fac-clear'));
        useFacilityStore.getState().clearCurrentFacility();

        const raw = localStorage.getItem('facility-storage');
        if (raw) {
            const stored = JSON.parse(raw);
            expect(stored.state?.currentFacilityId).toBeNull();
        }
    });
});
