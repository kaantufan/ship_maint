/**
 * RequireFeature — route guard for sector-gated modules.
 * Renders children only if the current facility's sector enables the feature;
 * otherwise redirects to the dashboard. Backend mount-level gates
 * (checkFacilityFeature) are the authoritative second line of defense.
 */
import { Navigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useFacilityFeatures, type SectorFeature } from '../hooks/useFacilityFeatures';

export default function RequireFeature({
    feature,
    children,
}: {
    feature: SectorFeature;
    children: ReactNode;
}) {
    const { features, isLoading, facilityId } = useFacilityFeatures();

    // No facility context yet (first load) or still fetching — render nothing
    // to avoid a flash of forbidden content or a premature redirect.
    if (!facilityId || isLoading) return null;

    if (!features[feature]) return <Navigate to="/" replace />;

    return <>{children}</>;
}
