import { describe, it, expect } from 'vitest';
import { Sector } from '@prisma/client';
import { getSectorFeatures, isSectorFeatureEnabled, type SectorFeature } from './sectorPresets';

/**
 * Sidebar ↔ sector preset drift guard (backend mirror).
 * The SAME matrix is asserted on the frontend against sidebarRegistry
 * (frontend/src/__tests__/sector-snapshot.test.tsx) — together they form a
 * two-ended drift alarm: if either side changes alone, one test goes red.
 */
const GATED_MATRIX: Record<SectorFeature, Sector[]> = {
    CERTIFICATES: [Sector.MARITIME, Sector.AVIATION, Sector.ENERGY, Sector.WATER_WASTEWATER],
    SURVEYS: [Sector.MARITIME],
    COMPLIANCE: [Sector.MARITIME, Sector.AVIATION, Sector.ENERGY, Sector.WATER_WASTEWATER],
    FLEET: [Sector.MARITIME, Sector.AVIATION, Sector.TRANSPORTATION],
};

const GHOST_FLAGS = ['API_ACCESS', 'WEBHOOKS', 'WORK_ORDER_APPROVAL', 'COST_TRACKING', 'PM_TRIGGERS'];

describe('sectorPresets — gated feature matrix', () => {
    const allSectors = Object.values(Sector);

    it.each(Object.keys(GATED_MATRIX) as SectorFeature[])(
        '%s is enabled exactly in its matrix sectors',
        (feature) => {
            for (const sector of allSectors) {
                expect(
                    getSectorFeatures(sector).includes(feature),
                    `${feature} @ ${sector}`
                ).toBe(GATED_MATRIX[feature].includes(sector));
            }
        }
    );

    it('ENERGY has CERTIFICATES (drift regression lock)', () => {
        expect(getSectorFeatures(Sector.ENERGY)).toContain('CERTIFICATES');
    });

    it('WATER_WASTEWATER has CERTIFICATES (drift regression lock)', () => {
        expect(getSectorFeatures(Sector.WATER_WASTEWATER)).toContain('CERTIFICATES');
    });

    it('ghost flags exist in NO preset', () => {
        for (const sector of allSectors) {
            const features = getSectorFeatures(sector) as string[];
            for (const ghost of GHOST_FLAGS) {
                expect(features, `${ghost} @ ${sector}`).not.toContain(ghost);
            }
        }
    });

    it('DEFAULT sector has no gated features', () => {
        expect(isSectorFeatureEnabled(Sector.DEFAULT, 'CERTIFICATES')).toBe(false);
        expect(isSectorFeatureEnabled(Sector.DEFAULT, 'SURVEYS')).toBe(false);
        expect(isSectorFeatureEnabled(Sector.DEFAULT, 'COMPLIANCE')).toBe(false);
        expect(isSectorFeatureEnabled(Sector.DEFAULT, 'FLEET')).toBe(false);
    });
});
