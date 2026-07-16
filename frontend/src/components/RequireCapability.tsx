import type { ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useCapabilities } from '../hooks/useCapabilities';
import { useFacilityStore } from '../store/facilityStore';
import {
    canUseNavigationItem,
    getNavigationItem,
    getNavigationItemForCapability,
    getNavigationItemForPath,
    hasCapability,
    isNavigationItemVisibleForSector,
    type CapabilityKey,
    type NavigationItemId,
    type NavigationItemDef,
} from '../config/capabilityRegistry';
import AccessDenied from './AccessDenied';

/**
 * Direct-route guard backed by the same capability registry as navigation.
 * It never redirects on denial, preventing loops when a stale deep link is
 * opened after a role/facility change.
 */
export default function RequireCapability({
    capability,
    facilityContext = 'optional',
    navigationId,
    children,
}: {
    /** Explicit canonical id for routes. Prefer this over a raw key. */
    navigationId?: NavigationItemId;
    /** Kept for action/legacy guards that do not have a nav entry. */
    capability?: CapabilityKey;
    facilityContext?: 'none' | 'optional' | 'required';
    children: ReactNode;
}) {
    const { t } = useTranslation();
    const location = useLocation();
    const currentSector = useFacilityStore((state) => state.currentFacility?.sector);
    const candidate = navigationId
        ? getNavigationItem(navigationId)
        : getNavigationItemForPath(location.pathname)
            ?? (capability ? getNavigationItemForCapability(capability, facilityContext) : undefined);
    // A legacy guard may provide an explicit context that is stricter than
    // the path's collection entry (for example a create/detail action). Do
    // not silently inherit the collection's optional context in that case;
    // fall back to the explicit synthetic contract below while still checking
    // the supplied capability.
    const canonicalItem = navigationId || !capability || !candidate
        || (candidate.capability === capability && candidate.facilityContext === facilityContext)
        ? candidate
        : undefined;
    const item = canonicalItem ?? (capability ? {
        id: `route:${capability}`,
        href: location.pathname,
        capability,
        facilityContext,
    } satisfies NavigationItemDef : undefined);
    const context = item?.facilityContext ?? facilityContext;
    const { capabilities, facilityId, isLoading, isFetching, hasAuthoritativeSnapshot } = useCapabilities(
        context === 'none' ? null : undefined,
    );

    // A real useCapabilities() result always exposes this boolean. Treat an
    // omitted value as untrusted too: isolated tests/mocks must opt in to an
    // authoritative snapshot explicitly instead of accidentally fail-open.
    if (isLoading || isFetching) {
        return (
            <div role="status" aria-busy="true" className="min-h-16">
                <h1 className="sr-only">{t('common.loading')}</h1>
                <span className="sr-only">{t('common.loading')}</span>
            </div>
        );
    }
    if (!item || hasAuthoritativeSnapshot !== true) {
        return <AccessDenied />;
    }
    const explicitCapabilityAllowed = capability ? hasCapability(capabilities, capability) : true;
    if (!explicitCapabilityAllowed
        || !canUseNavigationItem(item, capabilities, facilityId)
        || !isNavigationItemVisibleForSector(item, currentSector)) {
        return <AccessDenied />;
    }
    return <>{children}</>;
}

/** Explicit alias used by App route definitions to make canonical intent
 * visible at the call site and easy to audit structurally. */
export function RequireNavigation({
    navigationId,
    children,
}: {
    navigationId: NavigationItemId;
    children: ReactNode;
}) {
    return <RequireCapability navigationId={navigationId}>{children}</RequireCapability>;
}

/** Path-derived guard for route trees that have collection/detail variants. */
export function RequireNavigationPath({ children }: { children: ReactNode }) {
    return <RequireCapability>{children}</RequireCapability>;
}
