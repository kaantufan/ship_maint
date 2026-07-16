/**
 * RequireFeature — route guard for sector-gated modules.
 * Renders children only if the current facility's sector enables the feature;
 * otherwise redirects to the dashboard. Backend mount-level gates
 * (checkFacilityFeature) are the authoritative second line of defense.
 */
import type { ReactNode } from 'react';
import { useFacilityFeatures } from '../hooks/useFacilityFeatures';
import { useCapabilities } from '../hooks/useCapabilities';
import { useFacilityStore } from '../store/facilityStore';
import {
    canUseNavigationItem,
    FEATURE_NAVIGATION_IDS,
    getNavigationItem,
    isNavigationItemVisibleForSector,
} from '../config/capabilityRegistry';
import AccessDenied from './AccessDenied';

export default function RequireFeature({
    feature,
    children,
}: {
    feature: keyof typeof FEATURE_NAVIGATION_IDS;
    children: ReactNode;
}) {
    const { features, isLoading, isFetching, facilityId } = useFacilityFeatures();
    const currentSector = useFacilityStore((state) => state.currentFacility?.sector);
    const navigationItem = getNavigationItem(FEATURE_NAVIGATION_IDS[feature]);
    const {
        capabilities,
        isLoading: isCapabilityLoading,
        isFetching: isCapabilityFetching,
        hasAuthoritativeSnapshot,
    } = useCapabilities();

    // No facility context yet (first load) or still fetching — render nothing
    // to avoid a flash of forbidden content or a premature redirect.
    if (!facilityId || isLoading || isFetching || isCapabilityLoading || isCapabilityFetching) return null;

    if (
        !navigationItem
        || hasAuthoritativeSnapshot !== true
        || !isNavigationItemVisibleForSector(navigationItem, currentSector)
        || !features[feature]
        || !canUseNavigationItem(navigationItem, capabilities, facilityId)
    ) return <AccessDenied />;

    return <>{children}</>;
}
