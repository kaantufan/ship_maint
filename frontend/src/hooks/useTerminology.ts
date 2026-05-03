import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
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
  const { t, i18n } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const currentFacility = useFacilityStore((s) => s.currentFacility);

  return useMemo<Terminology>(() => {
    // Build locale-aware base terminology from i18n
    const localeDefaults: Terminology = {
      facility: t('terminology.facility', DEFAULT_TERMINOLOGY.facility),
      facilities: t('terminology.facilities', DEFAULT_TERMINOLOGY.facilities),
      system: t('terminology.system', DEFAULT_TERMINOLOGY.system),
      systems: t('terminology.systems', DEFAULT_TERMINOLOGY.systems),
      part: t('terminology.part', DEFAULT_TERMINOLOGY.part),
      parts: t('terminology.parts', DEFAULT_TERMINOLOGY.parts),
      dashboard: t('terminology.dashboard', DEFAULT_TERMINOLOGY.dashboard),
      fleet: t('terminology.fleet', DEFAULT_TERMINOLOGY.fleet),
      workOrders: t('terminology.workOrders', DEFAULT_TERMINOLOGY.workOrders),
      maintenance: t('terminology.maintenance', DEFAULT_TERMINOLOGY.maintenance),
      inventory: t('terminology.inventory', DEFAULT_TERMINOLOGY.inventory),
      suppliers: t('terminology.suppliers', DEFAULT_TERMINOLOGY.suppliers),
      manuals: t('terminology.manuals', DEFAULT_TERMINOLOGY.manuals),
      certificates: t('terminology.certificates', DEFAULT_TERMINOLOGY.certificates),
      personnel: t('terminology.personnel', DEFAULT_TERMINOLOGY.personnel),
      settings: t('terminology.settings', DEFAULT_TERMINOLOGY.settings),
      management: t('terminology.management', DEFAULT_TERMINOLOGY.management),
      mainMenu: t('terminology.mainMenu', DEFAULT_TERMINOLOGY.mainMenu),
      systemAdmin: t('terminology.systemAdmin', DEFAULT_TERMINOLOGY.systemAdmin),
      myAccount: t('terminology.myAccount', DEFAULT_TERMINOLOGY.myAccount),
      logOut: t('terminology.logOut', DEFAULT_TERMINOLOGY.logOut),
      collapseMenu: t('terminology.collapseMenu', DEFAULT_TERMINOLOGY.collapseMenu),
      expandMenu: t('terminology.expandMenu', DEFAULT_TERMINOLOGY.expandMenu),
      maintenanceSystem: t('terminology.maintenanceSystem', DEFAULT_TERMINOLOGY.maintenanceSystem),
    };

    // Sector override: try locale-specific sector key, fallback to EN const
    const sector = currentFacility?.sector;
    const sectorOverrides: Partial<Terminology> = {};
    if (sector) {
      const enFallback = SECTOR_TERMINOLOGY[sector] || {};
      for (const key of Object.keys(enFallback) as (keyof Terminology)[]) {
        const localeKey = `terminology.sectors.${sector}.${key}`;
        const fallback = (enFallback as any)[key];
        const localized = t(localeKey, fallback);
        if (localized && localized !== localeKey) {
          (sectorOverrides as any)[key] = localized;
        }
      }
    }

    return {
      ...localeDefaults,
      ...sectorOverrides,
      ...(user?.terminology || {}),
    };
  }, [t, i18n.language, user?.terminology, currentFacility?.sector]);
}
