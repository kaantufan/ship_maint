import { create } from 'zustand';
import {
  getActivePrincipal,
  readPrincipalValue,
  removePrincipalValue,
  setActivePrincipal,
  writePrincipalValue,
  type StoragePrincipal,
  PRINCIPAL_STORAGE_NAMESPACE,
} from '../lib/principalStorage';

export type Sector =
  | 'DEFAULT'
  | 'MARITIME'
  | 'AVIATION'
  | 'MANUFACTURING'
  | 'FACILITY_MANAGEMENT'
  | 'TRANSPORTATION'
  | 'ENERGY'
  | 'TELECOMMUNICATIONS'
  | 'AGRICULTURE'
  | 'CONSTRUCTION'
  | 'WATER_WASTEWATER';

export interface FacilityInfo {
  id: string;
  name: string;
  sector: Sector;
  /** Progressive-disclosure modules are deny-by-default for stale persisted state. */
  slaEnabled?: boolean;
  /** Server list metadata used to reject revoked/deleted selections. */
  isActive?: boolean;
  isDeleted?: boolean;
  /** Some API surfaces expose the soft-delete timestamp instead of isDeleted. */
  deletedAt?: string | null;
}

interface FacilityState {
  currentFacilityId: string | null;
  currentFacility: FacilityInfo | null;
  setCurrentFacility: (facility: FacilityInfo) => void;
  clearCurrentFacility: () => void;
  /**
   * Hydrate only after the authoritative facility list is available.  Calling
   * this without a list deliberately clears the active context to prevent a
   * stale X-Facility-ID header flash during session bootstrap.
   */
  hydrateForPrincipal: (principal: StoragePrincipal | null, facilities?: FacilityInfo[]) => void;
}

interface StoredFacilitySelection {
  currentFacilityId: string;
  currentFacility: FacilityInfo;
}

function readStoredSelection(principal: StoragePrincipal | null): StoredFacilitySelection | null {
  const value = readPrincipalValue<Partial<StoredFacilitySelection>>(
    PRINCIPAL_STORAGE_NAMESPACE.facilitySelection,
    principal,
  );
  if (!value || typeof value.currentFacilityId !== 'string' || !value.currentFacility) {
    return null;
  }
  if (value.currentFacility.id !== value.currentFacilityId || typeof value.currentFacility.name !== 'string') {
    return null;
  }
  return value as StoredFacilitySelection;
}

export function isSelectableFacility(facility: FacilityInfo): boolean {
  return facility.isActive === true && facility.isDeleted !== true && facility.deletedAt == null;
}

function persistSelection(principal: StoragePrincipal | null, facility: FacilityInfo | null): void {
  if (!principal || !facility) return;
  writePrincipalValue(
    PRINCIPAL_STORAGE_NAMESPACE.facilitySelection,
    principal,
    { currentFacilityId: facility.id, currentFacility: facility },
  );
}

export const useFacilityStore = create<FacilityState>()((set) => ({
  currentFacilityId: null,
  currentFacility: null,

  setCurrentFacility: (facility) => {
    // Selection is a security boundary, not just display state.  Live list
    // callers preserve these flags; reject any explicitly revoked/deleted
    // facility before it can become the X-Facility-ID context or be persisted.
    if (!isSelectableFacility(facility)) {
      set({
        currentFacilityId: null,
        currentFacility: null,
      });
      const principal = getActivePrincipal();
      if (principal) {
        removePrincipalValue(PRINCIPAL_STORAGE_NAMESPACE.facilitySelection, principal);
      }
      return;
    }
    set({
      currentFacilityId: facility.id,
      currentFacility: facility,
    });
    const principal = getActivePrincipal();
    if (principal) {
      writePrincipalValue(
        PRINCIPAL_STORAGE_NAMESPACE.facilitySelection,
        principal,
        { currentFacilityId: facility.id, currentFacility: facility },
      );
    }
  },

  clearCurrentFacility: () => {
    set({
      currentFacilityId: null,
      currentFacility: null,
    });
  },

  hydrateForPrincipal: (principal, facilities) => {
    setActivePrincipal(principal);
    // No authoritative list means no active facility.  This is intentional:
    // a serialized facility may have been revoked, deleted, or deactivated
    // while the user was away, so restoring it would flash an unsafe header.
    if (!facilities) {
      set({ currentFacilityId: null, currentFacility: null });
      return;
    }

    const selectable = facilities.filter(isSelectableFacility);
    const stored = readStoredSelection(principal);
    const restored = stored
      ? selectable.find((facility) => facility.id === stored.currentFacilityId) ?? null
      : null;
    const next = restored ?? selectable[0] ?? null;
    set(next
      ? { currentFacilityId: next.id, currentFacility: next }
      : { currentFacilityId: null, currentFacility: null });
    // Refresh stale display metadata only after the ID passed the live
    // assignment/active/deleted check; never persist an unvalidated value.
    if (next) {
      persistSelection(principal, next);
    } else {
      removePrincipalValue(PRINCIPAL_STORAGE_NAMESPACE.facilitySelection, principal);
    }
  },
  }));

/** Restore the last facility only after the authenticated principal is known. */
export function hydrateFacilityForPrincipal(principal: StoragePrincipal | null, facilities?: FacilityInfo[]): void {
  useFacilityStore.getState().hydrateForPrincipal(principal, facilities);
}
