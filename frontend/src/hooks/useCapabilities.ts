import { useQuery } from '@tanstack/react-query';
import { useMemo, useRef } from 'react';
import api from '../services/client';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import { useNetworkStore } from '../store/networkStore';
import {
    CAPABILITY_KEYS,
    type CapabilityKey,
    type CapabilityMap,
    hasCapability,
} from '../config/capabilityRegistry';

interface FacilityCapabilityResponse {
    facilityId: string;
    capabilities?: CapabilityMap;
    authzEpoch?: string;
}

interface AuthoritativeCapabilitySnapshot {
    actorId: string;
    facilityId: string;
    authzEpoch: string;
    response: FacilityCapabilityResponse & { capabilities: CapabilityMap; authzEpoch: string };
}

const EMPTY_CAPABILITIES: CapabilityMap = Object.fromEntries(
    Object.values(CAPABILITY_KEYS).map((key) => [key, false]),
) as CapabilityMap;

const READ_CAPABILITY_KEYS = Object.values(CAPABILITY_KEYS).filter(
    (key) => key.endsWith('.read'),
);

function projectReadOnlyCapabilities(capabilities: CapabilityMap): CapabilityMap {
    const readOnlyCapabilities = { ...EMPTY_CAPABILITIES };
    for (const key of READ_CAPABILITY_KEYS) {
        readOnlyCapabilities[key] = capabilities[key] === true;
    }
    return readOnlyCapabilities;
}

function isCompleteCapabilitySnapshot(
    response: FacilityCapabilityResponse | null | undefined,
    facilityId: string,
    authzEpoch: string,
): response is FacilityCapabilityResponse & { capabilities: CapabilityMap; authzEpoch: string } {
    if (!response || response.facilityId !== facilityId || response.authzEpoch !== authzEpoch) {
        return false;
    }
    const capabilities = response.capabilities;
    if (!capabilities) return false;
    return Object.values(CAPABILITY_KEYS).every((key) => (
        Object.prototype.hasOwnProperty.call(capabilities, key)
        && typeof capabilities[key] === 'boolean'
    ));
}

/**
 * Reads the server-authoritative actor/facility capability snapshot.
 *
 * Query identity includes principal, facility and authorization epoch. A role
 * change or facility switch can therefore never reuse another actor's stale
 * decision. Missing/error data deliberately remains deny-by-default.
 */
export function useCapabilities(facilityIdOverride?: string | null) {
    const user = useAuthStore((state) => state.user);
    const selectedFacilityId = useFacilityStore((state) => state.currentFacilityId);
    const facilityId = facilityIdOverride === undefined ? selectedFacilityId : facilityIdOverride;
    const actorId = user?.id ?? null;
    const authzEpoch = user?.authzEpoch ?? 'unknown';
    const globalCapabilities = user?.capabilities as CapabilityMap | undefined;
    const isOnline = useNetworkStore((state) => state.isOnline);
    const previousSnapshotRef = useRef<AuthoritativeCapabilitySnapshot | null>(null);

    const featuresKeyFactory = queryKeys.facilities?.features;
    const query = useQuery<FacilityCapabilityResponse | null>({
        // A minimal isolated shell test may mock only auth query keys. Keep
        // the hook deterministic there while the real app always uses the
        // actor/epoch-aware factory above.
        queryKey: featuresKeyFactory
            ? featuresKeyFactory(facilityId ?? '', actorId ?? '', authzEpoch)
            : ['facility-features', facilityId ?? '', actorId ?? '', authzEpoch],
        queryFn: async () => {
            if (!facilityId) return null;
            const response = await api.get(`/facilities/${facilityId}/features`);
            return response.data?.data as FacilityCapabilityResponse;
        },
        enabled: Boolean(facilityId && actorId),
        staleTime: 5 * 60 * 1000,
    });

    const hasCompleteFacilitySnapshot = Boolean(
        facilityId && isCompleteCapabilitySnapshot(query.data, facilityId, authzEpoch),
    );

    // React Query intentionally retains `data` while an invalidation or
    // background refetch is running. That value is only safe when it belongs
    // to the exact actor/facility/authorization epoch currently in scope.
    // Keep a typed copy for identity comparison, but never expose it while
    // the current query is fetching, stale, or errored.
    if (
        actorId
        && facilityId
        && isOnline
        && hasCompleteFacilitySnapshot
        && !query.isError
        && !query.isFetching
        && !query.isStale
    ) {
        previousSnapshotRef.current = {
            actorId,
            facilityId,
            authzEpoch,
            response: query.data as FacilityCapabilityResponse & { capabilities: CapabilityMap; authzEpoch: string },
        };
    }

    const currentSnapshotIdentityMatches = Boolean(
        actorId
        && facilityId
        && previousSnapshotRef.current?.actorId === actorId
        && previousSnapshotRef.current.facilityId === facilityId
        && previousSnapshotRef.current.authzEpoch === authzEpoch,
    );

    const hasFreshFacilitySnapshot = Boolean(
        facilityId
        && actorId
        && isOnline
        && hasCompleteFacilitySnapshot
        && currentSnapshotIdentityMatches
        && !query.isError
        && !query.isFetching
        && !query.isStale
    );

    // Offline access is intentionally narrower than the last online
    // authorization decision. It is available only to the same principal,
    // facility and authorization epoch, and only for canonical `.read`
    // capabilities. Mutations remain denied even if the online snapshot
    // previously allowed them.
    const hasOfflineReadSnapshot = Boolean(
        !isOnline
        && currentSnapshotIdentityMatches
        && previousSnapshotRef.current,
    );

    const capabilities = useMemo<CapabilityMap>(() => {
        // A concrete facility context is fail-closed until the response is a
        // complete snapshot for this actor's current facility and authz epoch.
        // In particular, never spread global permissions while a facility
        // switch is loading or the request has failed.
        if (facilityId) {
            if (hasFreshFacilitySnapshot) {
                return { ...EMPTY_CAPABILITIES, ...query.data!.capabilities };
            }
            if (hasOfflineReadSnapshot && previousSnapshotRef.current) {
                return projectReadOnlyCapabilities(previousSnapshotRef.current.response.capabilities);
            }
            return EMPTY_CAPABILITIES;
        }

        // A null facility is the explicit tenant/global context (admin access
        // management, settings, facility list). Partial global snapshots are
        // safe because missing keys remain false.
        return { ...EMPTY_CAPABILITIES, ...(globalCapabilities ?? {}) };
    }, [
        facilityId,
        globalCapabilities,
        hasFreshFacilitySnapshot,
        hasOfflineReadSnapshot,
        query.data,
    ]);

    const can = (capability: CapabilityKey): boolean => hasCapability(capabilities, capability);
    const hasAuthoritativeSnapshot = facilityId
        ? hasFreshFacilitySnapshot || hasOfflineReadSnapshot
        : Boolean(globalCapabilities);

    return {
        capabilities,
        hasAuthoritativeSnapshot,
        can,
        facilityId,
        authzEpoch: hasCompleteFacilitySnapshot ? query.data!.authzEpoch : authzEpoch,
        isLoading: hasOfflineReadSnapshot
            ? false
            : Boolean(facilityId && actorId) && query.isLoading,
        isFetching: hasOfflineReadSnapshot ? false : query.isFetching,
        isError: query.isError,
        error: query.error,
        refetch: query.refetch,
    };
}
