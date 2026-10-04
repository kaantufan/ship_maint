import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import api from '../services/client';
import { authAPI } from '../services/api';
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

interface GlobalCapabilityResponse {
    id?: string;
    capabilities?: CapabilityMap;
    authzEpoch?: string;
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

function isCompleteGlobalCapabilitySnapshot(
    response: GlobalCapabilityResponse | null | undefined,
    actorId: string,
    authzEpoch: string,
): response is GlobalCapabilityResponse & { id: string; capabilities: CapabilityMap; authzEpoch: string } {
    if (!response || response.id !== actorId || response.authzEpoch !== authzEpoch) {
        return false;
    }
    const capabilities = response.capabilities;
    if (!capabilities) return false;
    return Object.values(CAPABILITY_KEYS).every((key) => (
        Object.prototype.hasOwnProperty.call(capabilities, key)
        && typeof capabilities[key] === 'boolean'
    ));
}

function assertCurrentOnlineGeneration(expectedGeneration: number): void {
    const network = useNetworkStore.getState();
    if (!network.isOnline || network.onlineGeneration !== expectedGeneration) {
        throw new Error('Capability response crossed a connectivity boundary');
    }
}

function capabilityQueryGeneration(queryKey: readonly unknown[]): number | null {
    if (
        queryKey[0] === 'facility-features'
        && queryKey.length === 5
        && typeof queryKey[4] === 'number'
    ) {
        return queryKey[4];
    }
    if (
        queryKey[0] === 'auth-capabilities'
        && queryKey.length === 4
        && typeof queryKey[3] === 'number'
    ) {
        return queryKey[3];
    }
    return null;
}

function pruneInactiveCapabilityGenerations(
    queryClient: QueryClient,
    currentGeneration: number,
): void {
    queryClient.removeQueries({
        predicate: (query) => {
            const generation = capabilityQueryGeneration(query.queryKey);
            return generation !== null
                && generation < currentGeneration
                && query.getObserversCount() === 0;
        },
    });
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
    const isOnline = useNetworkStore((state) => state.isOnline);
    const onlineGeneration = useNetworkStore((state) => state.onlineGeneration);
    const queryClient = useQueryClient();

    const featuresKeyFactory = queryKeys.facilities?.features;
    const facilityQueryKey = [
        ...(featuresKeyFactory
            ? featuresKeyFactory(facilityId ?? '', actorId ?? '', authzEpoch)
            : ['facility-features', facilityId ?? '', actorId ?? '', authzEpoch]),
        onlineGeneration,
    ];
    const capabilityQueryKey = facilityId
        ? facilityQueryKey
        : ['auth-capabilities', actorId ?? '', authzEpoch, onlineGeneration];
    const query = useQuery<FacilityCapabilityResponse | GlobalCapabilityResponse | null>({
        // A minimal isolated shell test may mock only auth query keys. Keep
        // the hook deterministic there while the real app always uses the
        // actor/epoch-aware factory above.
        queryKey: capabilityQueryKey,
        queryFn: async () => {
            const requestedGeneration = onlineGeneration;
            if (!actorId) return null;
            if (facilityId) {
                const response = await api.get(`/facilities/${facilityId}/features`);
                assertCurrentOnlineGeneration(requestedGeneration);
                return response.data?.data as FacilityCapabilityResponse;
            }
            const response = await authAPI.me();
            assertCurrentOnlineGeneration(requestedGeneration);
            return response?.data as GlobalCapabilityResponse;
        },
        enabled: Boolean(actorId && isOnline),
        staleTime: 5 * 60 * 1000,
        gcTime: Infinity,
        refetchOnReconnect: 'always',
    });

    // Active observers become stale when the TTL expires, but Query does not
    // fetch on that transition itself. Keep access denied until one shared
    // revalidation completes; failed requests wait for an explicit retry.
    const { data: capabilityData, isStale, isFetching, isError, refetch } = query;
    useEffect(() => {
        if (!actorId || !isOnline || !capabilityData || !isStale
            || isFetching || isError) return;
        void refetch({ cancelRefetch: false });
    }, [actorId, isOnline, capabilityData, isStale, isFetching, isError, refetch]);

    // Infinity is intentional for current-generation offline remounts. Once
    // connectivity advances, every inactive prior-generation capability
    // decision is unreachable and must be removed. Active observers are
    // skipped; their own generation update runs this same effect after they
    // release the old query.
    useEffect(() => {
        if (!isOnline) return;
        pruneInactiveCapabilityGenerations(queryClient, onlineGeneration);
    }, [isOnline, onlineGeneration, queryClient]);

    const hasCompleteFacilitySnapshot = Boolean(
        facilityId
        && isCompleteCapabilitySnapshot(
            query.data as FacilityCapabilityResponse | null | undefined,
            facilityId,
            authzEpoch,
        ),
    );
    const hasCompleteGlobalSnapshot = Boolean(
        !facilityId
        && actorId
        && isCompleteGlobalCapabilitySnapshot(
            query.data as GlobalCapabilityResponse | null | undefined,
            actorId,
            authzEpoch,
        ),
    );

    const hasCompleteSnapshot = facilityId
        ? hasCompleteFacilitySnapshot
        : hasCompleteGlobalSnapshot;
    const hasFreshSnapshot = Boolean(
        actorId
        && isOnline
        && hasCompleteSnapshot
        && !query.isError
        && !query.isFetching
        && !query.isStale
    );

    // The connectivity generation is part of both query identities. Going
    // offline keeps the exact last online generation available for read-only
    // route survival, while reconnecting advances the generation and forces a
    // new empty query state until the server revalidates it.
    const hasOfflineReadSnapshot = Boolean(
        !isOnline
        && actorId
        && hasCompleteSnapshot
    );

    const capabilities = useMemo<CapabilityMap>(() => {
        // A concrete facility context is fail-closed until the response is a
        // complete snapshot for this actor's current facility and authz epoch.
        // In particular, never spread global permissions while a facility
        // switch is loading or the request has failed.
        if (hasFreshSnapshot) {
            return { ...EMPTY_CAPABILITIES, ...query.data!.capabilities };
        }
        if (hasOfflineReadSnapshot) {
            return projectReadOnlyCapabilities(query.data!.capabilities!);
        }
        return EMPTY_CAPABILITIES;
    }, [
        query.data,
        hasFreshSnapshot,
        hasOfflineReadSnapshot,
    ]);

    const can = (capability: CapabilityKey): boolean => hasCapability(capabilities, capability);
    const hasAuthoritativeSnapshot = hasFreshSnapshot || hasOfflineReadSnapshot;
    const snapshotAuthzEpoch = hasCompleteSnapshot ? query.data?.authzEpoch : undefined;

    return {
        capabilities,
        hasAuthoritativeSnapshot,
        can,
        facilityId,
        authzEpoch: snapshotAuthzEpoch ?? authzEpoch,
        isLoading: hasOfflineReadSnapshot
            ? false
            : Boolean(actorId) && query.isLoading,
        isFetching: hasOfflineReadSnapshot ? false : query.isFetching,
        isError: query.isError,
        error: query.error,
        refetch: query.refetch,
    };
}
