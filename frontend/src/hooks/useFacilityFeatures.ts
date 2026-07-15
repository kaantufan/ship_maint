import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import api from '../services/client';
import { useFacilityStore } from '../store/facilityStore';
import { useAuthStore } from '../store/authStore';
import { queryKeys } from '../services/queryKeys';
import { CAPABILITY_KEYS, type CapabilityMap } from '../config/capabilityRegistry';

// Mirrors backend FacilityFeature type (11 universal + 4 sector-gated)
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
  | 'ANALYTICS';

export type FacilityFeatures = Record<SectorFeature, boolean>;

// All possible features — used to build the complete map
const ALL_FEATURES: SectorFeature[] = [
  'CHECKLIST', 'RANKS', 'SLA', 'FLEET', 'RUNNING_HOURS', 'BOM',
  'CERTIFICATES', 'SURVEYS', 'COMPLIANCE', 'WORK_ORDERS', 'INVENTORY',
  'DOCUMENTS', 'MANUALS', 'NOTIFICATIONS', 'ANALYTICS',
];

interface FacilityFeatureSnapshot {
  facilityId?: string;
  isActive?: boolean;
  sector: string;
  features: SectorFeature[];
  slaEnabled?: boolean;
  capabilities?: CapabilityMap;
  authzEpoch?: string;
}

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
  const user = useAuthStore((s) => s.user);

  const query = useQuery<FacilityFeatureSnapshot | null>({
    queryKey: queryKeys.facilities.features(
      currentFacilityId ?? '',
      user?.id ?? '',
      user?.authzEpoch ?? 'unknown',
    ),
    queryFn: async () => {
      if (!currentFacilityId) return null;
      const res = await api.get(`/facilities/${currentFacilityId}/features`);
      return res.data.data as FacilityFeatureSnapshot;
    },
    enabled: !!currentFacilityId,
    staleTime: 5 * 60 * 1000, // 5 minutes — sector rarely changes
  });

  // React Query can retain a successful response while a facility switch,
  // authorization change, background refetch, or stale-cache transition is
  // in flight. Consumers that expose writes (notably SetupChecklist's SLA
  // setup link) must never treat that retained payload as authoritative.
  const expectedAuthzEpoch = user?.authzEpoch ?? 'unknown';
  const hasAuthoritativeSnapshot = Boolean(
    currentFacilityId
      && !query.isLoading
      && !query.isFetching
      && !query.isError
      && !query.isStale
      && query.data?.facilityId === currentFacilityId
      && query.data.isActive === true
      && Array.isArray(query.data.features)
      && query.data.capabilities
      && typeof query.data.capabilities[CAPABILITY_KEYS.SLA_CONFIGURE] === 'boolean'
      && (!user || query.data.authzEpoch === expectedAuthzEpoch),
  );

  const snapshot = hasAuthoritativeSnapshot ? query.data : null;

  const features = useMemo<FacilityFeatures>(() => {
    const map = {} as FacilityFeatures;
    for (const f of ALL_FEATURES) {
      // React Query may retain the last successful value while a refetch is
      // failing. Never let that stale snapshot keep module navigation alive
      // after an inactive/deleted facility returns 404.
      map[f] = f === 'SLA'
        ? snapshot?.slaEnabled === true && snapshot.features.includes(f)
        : snapshot?.features.includes(f) ?? false;
    }
    return map;
  }, [snapshot]);

  return {
    features,
    sector: snapshot?.sector ?? 'DEFAULT',
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    isStale: query.isStale,
    isError: query.isError,
    hasAuthoritativeSnapshot,
    facilityId: currentFacilityId,
    slaEnabled: snapshot?.slaEnabled === true,
    capabilities: snapshot?.capabilities ?? {},
    authzEpoch: snapshot?.authzEpoch ?? user?.authzEpoch,
  };
}
