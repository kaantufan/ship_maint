import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import api from '../services/client';
import { useFacilityStore } from '../store/facilityStore';

// Mirrors backend SectorFeature type
export type SectorFeature =
  | 'CHECKLIST'
  | 'RANKS'
  | 'SLA'
  | 'FLEET'
  | 'RUNNING_HOURS'
  | 'BOM'
  | 'CERTIFICATES'
  | 'SURVEYS'
  | 'COMPLIANCE'
  | 'WORK_ORDERS'
  | 'INVENTORY'
  | 'DOCUMENTS'
  | 'MANUALS'
  | 'NOTIFICATIONS'
  | 'ANALYTICS'
  | 'API_ACCESS'
  | 'WEBHOOKS'
  | 'WORK_ORDER_APPROVAL'
  | 'COST_TRACKING'
  | 'PM_TRIGGERS';

export type FacilityFeatures = Record<SectorFeature, boolean>;

// All possible features — used to build the complete map
const ALL_FEATURES: SectorFeature[] = [
  'CHECKLIST', 'RANKS', 'SLA', 'FLEET', 'RUNNING_HOURS', 'BOM',
  'CERTIFICATES', 'SURVEYS', 'COMPLIANCE', 'WORK_ORDERS', 'INVENTORY',
  'DOCUMENTS', 'MANUALS', 'NOTIFICATIONS', 'ANALYTICS', 'API_ACCESS', 'WEBHOOKS',
  'WORK_ORDER_APPROVAL', 'COST_TRACKING', 'PM_TRIGGERS',
];

/**
 * Returns the feature flags for the current facility's sector.
 * Features are determined by the facility's sector assignment.
 *
 * Usage:
 *   const { features, isLoading } = useFacilityFeatures();
 *   if (!features.CERTIFICATES) return null;
 */
export function useFacilityFeatures() {
  const currentFacilityId = useFacilityStore((s) => s.currentFacilityId);

  const { data, isLoading } = useQuery({
    queryKey: ['facility-features', currentFacilityId],
    queryFn: async () => {
      if (!currentFacilityId) return null;
      const res = await api.get(`/facilities/${currentFacilityId}/features`);
      return res.data.data as { sector: string; features: SectorFeature[] };
    },
    enabled: !!currentFacilityId,
    staleTime: 5 * 60 * 1000, // 5 minutes — sector rarely changes
  });

  const features = useMemo<FacilityFeatures>(() => {
    const map = {} as FacilityFeatures;
    for (const f of ALL_FEATURES) {
      map[f] = data?.features?.includes(f) ?? false;
    }
    return map;
  }, [data?.features]);

  return {
    features,
    sector: data?.sector ?? 'DEFAULT',
    isLoading,
    facilityId: currentFacilityId,
  };
}
