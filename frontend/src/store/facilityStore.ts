import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type Sector =
  | 'DEFAULT'
  | 'MARITIME'
  | 'AVIATION'
  | 'HEALTHCARE'
  | 'MANUFACTURING'
  | 'FACILITY_MANAGEMENT'
  | 'TRANSPORTATION'
  | 'ENERGY'
  | 'TELECOMMUNICATIONS'
  | 'AGRICULTURE'
  | 'HOSPITALITY'
  | 'EDUCATION'
  | 'RETAIL'
  | 'CONSTRUCTION'
  | 'WATER_WASTEWATER';

export interface FacilityInfo {
  id: string;
  name: string;
  sector: Sector;
}

interface FacilityState {
  currentFacilityId: string | null;
  currentFacility: FacilityInfo | null;
  setCurrentFacility: (facility: FacilityInfo) => void;
  clearCurrentFacility: () => void;
}

export const useFacilityStore = create<FacilityState>()(
  persist(
    (set) => ({
      currentFacilityId: null,
      currentFacility: null,

      setCurrentFacility: (facility) => {
        set({
          currentFacilityId: facility.id,
          currentFacility: facility,
        });
      },

      clearCurrentFacility: () => {
        set({
          currentFacilityId: null,
          currentFacility: null,
        });
      },
    }),
    {
      name: 'facility-storage',
      partialize: (state) => ({
        currentFacilityId: state.currentFacilityId,
        currentFacility: state.currentFacility,
      }),
    }
  )
);
