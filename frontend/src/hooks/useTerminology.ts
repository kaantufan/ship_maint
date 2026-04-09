import { useMemo } from 'react';
import { useAuthStore, DEFAULT_TERMINOLOGY, type Terminology } from '../store/authStore';
import { useFacilityStore, type Sector } from '../store/facilityStore';

// Sector-specific terminology overrides
const SECTOR_TERMINOLOGY: Partial<Record<Sector, Partial<Terminology>>> = {
  MARITIME: {
    facility: 'Vessel',
    facilities: 'Fleet',
    part: 'Equipment',
    parts: 'Equipment',
    fleet: 'Fleet',
  },
  AVIATION: {
    facility: 'Aircraft',
    facilities: 'Fleet',
    part: 'Component',
    parts: 'Components',
    fleet: 'Fleet',
  },
  HEALTHCARE: {
    facility: 'Facility',
    facilities: 'Facilities',
    system: 'Department',
    systems: 'Departments',
    part: 'Equipment',
    parts: 'Equipment',
  },
  MANUFACTURING: {
    facility: 'Plant',
    facilities: 'Plants',
    system: 'Production Line',
    systems: 'Production Lines',
    part: 'Machine',
    parts: 'Machines',
  },
  FACILITY_MANAGEMENT: {
    facility: 'Property',
    facilities: 'Properties',
    system: 'Zone',
    systems: 'Zones',
    part: 'Asset',
    parts: 'Assets',
  },
  TRANSPORTATION: {
    facility: 'Vehicle',
    facilities: 'Fleet',
    fleet: 'Fleet',
  },
  ENERGY: {
    facility: 'Station',
    facilities: 'Stations',
    system: 'Unit',
    systems: 'Units',
  },
  TELECOMMUNICATIONS: {
    facility: 'Site',
    facilities: 'Sites',
    system: 'Network',
    systems: 'Networks',
  },
  AGRICULTURE: {
    facility: 'Farm',
    facilities: 'Farms',
    system: 'Section',
    systems: 'Sections',
  },
  HOSPITALITY: {
    facility: 'Property',
    facilities: 'Properties',
    system: 'Department',
    systems: 'Departments',
    part: 'Asset',
    parts: 'Assets',
  },
  EDUCATION: {
    facility: 'Campus',
    facilities: 'Campuses',
    system: 'Building',
    systems: 'Buildings',
    part: 'Asset',
    parts: 'Assets',
  },
  RETAIL: {
    facility: 'Store',
    facilities: 'Stores',
    system: 'Area',
    systems: 'Areas',
    part: 'Fixture',
    parts: 'Fixtures',
  },
  CONSTRUCTION: {
    facility: 'Project Site',
    facilities: 'Project Sites',
    system: 'Zone',
    systems: 'Zones',
  },
  WATER_WASTEWATER: {
    facility: 'Plant',
    facilities: 'Plants',
    system: 'Process',
    systems: 'Processes',
  },
};

/**
 * Returns resolved terminology based on:
 * 1. Default base terminology
 * 2. Sector-specific overrides from current facility
 * 3. Company-level custom terminology (highest priority)
 *
 * Usage: const t = useTerminology();
 *        <h1>{t.facilities}</h1>
 */
export function useTerminology(): Terminology {
  const user = useAuthStore((s) => s.user);
  const currentFacility = useFacilityStore((s) => s.currentFacility);

  return useMemo<Terminology>(() => {
    const sectorOverrides = currentFacility?.sector
      ? SECTOR_TERMINOLOGY[currentFacility.sector] || {}
      : {};

    return {
      ...DEFAULT_TERMINOLOGY,
      ...sectorOverrides,
      ...(user?.terminology || {}),
    };
  }, [user?.terminology, currentFacility?.sector]);
}
