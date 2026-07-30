import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import api from '../services/client';
import { queryKeys } from '../services/queryKeys';
import {
    authorizationPrincipalQueryOptions,
    type AuthorizationPrincipalResult,
} from '../services/authorizationPrincipal';
import { useAuthStore } from '../store/authStore';
import {
    capabilitySnapshotKey,
    getCapabilitySnapshotBoundaryToken,
    pruneCapabilitySnapshots,
    recordCapabilitySnapshot,
    useCapabilitySnapshotStore,
    type CapabilitySnapshotIdentity,
} from '../store/capabilitySnapshotStore';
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

type CapabilityQueryResponse =
    | FacilityCapabilityResponse
    | AuthorizationPrincipalResult
    | null;

const EMPTY_CAPABILITIES: CapabilityMap = Object.fromEntries(
    Object.values(CAPABILITY_KEYS).map((key) => [key, false]),
) as CapabilityMap;

const READ_CAPABILITY_KEYS = Object.values(CAPABILITY_KEYS).filter(
    (key) => key.endsWith('.read'),
);

// Inactive authorization data must not remain in QueryClient indefinitely.
// Five minutes matches the online freshness window, while the separately
// bounded exact-identity snapshot store preserves fail-closed offline reads.
const CAPABILITY_QUERY_GC_TIME_MS = 5 * 60 * 1000;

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

function throwCapabilityRequestInvalidated(): never {
    const error = new Error('Capability request crossed an authorization boundary');
    error.name = 'AbortError';
    throw error;
}

function assertCurrentCapabilityRequest({
    signal,
    boundaryToken,
    identity,
    requiresSelectedFacility,
}: {
    signal: AbortSignal;
    boundaryToken: number;
    identity: CapabilitySnapshotIdentity;
    requiresSelectedFacility: boolean;
}): void {
    if (signal.aborted || getCapabilitySnapshotBoundaryToken() !== boundaryToken) {
        throwCapabilityRequestInvalidated();
    }
    const auth = useAuthStore.getState();
    const currentUser = auth.user;
    if (
        !currentUser
        || currentUser.companyId !== identity.companyId
        || currentUser.id !== identity.actorId
        || (currentUser.authzEpoch ?? 'unknown') !== identity.authzEpoch
        || auth.sessionEpoch !== identity.sessionEpoch
    ) {
        throwCapabilityRequestInvalidated();
    }
    assertCurrentOnlineGeneration(identity.onlineGeneration);
    if (
        requiresSelectedFacility
        && useFacilityStore.getState().currentFacilityId !== identity.facilityId
    ) {
        throwCapabilityRequestInvalidated();
    }
}

function capabilityQueryGeneration(queryKey: readonly unknown[]): number | null {
    if (
        queryKey[0] === 'facility-features'
        && queryKey.length === 6
        && typeof queryKey[5] === 'number'
    ) {
        return queryKey[5];
    }
    if (
        queryKey[0] === 'auth-capabilities'
        && queryKey.length === 5
        && typeof queryKey[4] === 'number'
    ) {
        return queryKey[4];
    }
    if (
        queryKey[0] === 'auth-principal'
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
 * Query identity includes principal, session generation, facility and
 * authorization epoch. A role change or facility switch can therefore never
 * reuse another actor's stale decision. Missing/error data deliberately
 * remains deny-by-default.
 */
export function useCapabilities(facilityIdOverride?: string | null) {
    const user = useAuthStore((state) => state.user);
    const selectedFacilityId = useFacilityStore((state) => state.currentFacilityId);
    const facilityId = facilityIdOverride === undefined ? selectedFacilityId : facilityIdOverride;
    const actorId = user?.id ?? null;
    const companyId = user?.companyId ?? null;
    const authzEpoch = user?.authzEpoch ?? 'unknown';
    const sessionEpoch = useAuthStore((state) => state.sessionEpoch);
    const isOnline = useNetworkStore((state) => state.isOnline);
    const onlineGeneration = useNetworkStore((state) => state.onlineGeneration);
    const queryClient = useQueryClient();
    const snapshotIdentity = useMemo<CapabilitySnapshotIdentity | null>(
        () => actorId && companyId
            ? {
                  companyId,
                  actorId,
                  authzEpoch,
                  sessionEpoch,
                  facilityId: facilityId ?? null,
                  onlineGeneration,
              }
            : null,
        [
            actorId,
            authzEpoch,
            companyId,
            facilityId,
            onlineGeneration,
            sessionEpoch,
        ],
    );
    const snapshotKey = snapshotIdentity ? capabilitySnapshotKey(snapshotIdentity) : null;
    const retainedSnapshot = snapshotKey
        ? useCapabilitySnapshotStore.getState().snapshots[snapshotKey]?.capabilities
        : undefined;

    const featuresKeyFactory = queryKeys.facilities?.features;
    const facilityQueryKey = [
        ...(featuresKeyFactory
            ? featuresKeyFactory(facilityId ?? '', actorId ?? '', authzEpoch)
            : ['facility-features', facilityId ?? '', actorId ?? '', authzEpoch]),
        sessionEpoch,
        onlineGeneration,
    ];
    const principalQueryOptions = authorizationPrincipalQueryOptions({
        actorId,
        companyId,
        onlineGeneration,
        enabled: Boolean(actorId && companyId && isOnline && !facilityId),
    });
    const capabilityQueryKey = facilityId ? facilityQueryKey : principalQueryOptions.queryKey;
    const query = useQuery<CapabilityQueryResponse>({
        // A minimal isolated shell test may mock only auth query keys. Keep
        // the hook deterministic there while the real app always uses the
        // actor/epoch-aware factory above.
        queryKey: capabilityQueryKey,
        queryFn: async ({ signal }) => {
            const requestedIdentity = snapshotIdentity;
            const requestedBoundaryToken = getCapabilitySnapshotBoundaryToken();
            if (!actorId || !requestedIdentity) return null;
            if (facilityId) {
                const response = await api.get(`/facilities/${facilityId}/features`, { signal });
                assertCurrentCapabilityRequest({
                    signal,
                    boundaryToken: requestedBoundaryToken,
                    identity: requestedIdentity,
                    requiresSelectedFacility: facilityIdOverride === undefined,
                });
                const capabilityResponse = response.data?.data as FacilityCapabilityResponse;
                if (
                    isCompleteCapabilitySnapshot(capabilityResponse, facilityId, authzEpoch)
                ) {
                    const currentSelectedFacilityId = useFacilityStore.getState().currentFacilityId;
                    if (!recordCapabilitySnapshot(
                        requestedIdentity,
                        capabilityResponse.capabilities,
                        requestedBoundaryToken,
                        currentSelectedFacilityId,
                    )) {
                        throwCapabilityRequestInvalidated();
                    }
                }
                return capabilityResponse;
            }
            return principalQueryOptions.queryFn({ signal });
        },
        enabled: Boolean(actorId && companyId && isOnline),
        staleTime: 5 * 60 * 1000,
        gcTime: CAPABILITY_QUERY_GC_TIME_MS,
        refetchOnReconnect: 'always',
    });
    const globalPrincipal = !facilityId
        && query.data
        && 'principal' in query.data
        ? query.data.principal
        : null;

    // Once connectivity advances, every inactive prior-generation capability
    // decision is unreachable and is removed immediately instead of waiting
    // for the finite QueryClient collection window. Active observers are
    // skipped; their own generation update runs this same effect after release.
    useEffect(() => {
        if (!isOnline || !actorId || !companyId) return;
        const boundaryToken = getCapabilitySnapshotBoundaryToken();
        pruneInactiveCapabilityGenerations(queryClient, onlineGeneration);
        pruneCapabilitySnapshots({
            companyId,
            actorId,
            authzEpoch,
            sessionEpoch,
            onlineGeneration,
        }, boundaryToken, selectedFacilityId);
    }, [
        actorId,
        authzEpoch,
        companyId,
        isOnline,
        onlineGeneration,
        queryClient,
        selectedFacilityId,
        sessionEpoch,
    ]);

    useEffect(() => {
        if (
            facilityId
            || !snapshotIdentity
            || !globalPrincipal
            || !isCompleteGlobalCapabilitySnapshot(globalPrincipal, actorId ?? '', authzEpoch)
        ) {
            return;
        }
        const boundaryToken = getCapabilitySnapshotBoundaryToken();
        recordCapabilitySnapshot(
            snapshotIdentity,
            globalPrincipal.capabilities,
            boundaryToken,
            useFacilityStore.getState().currentFacilityId,
        );
    }, [
        actorId,
        authzEpoch,
        facilityId,
        globalPrincipal,
        snapshotIdentity,
    ]);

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
                globalPrincipal,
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
        && (hasCompleteSnapshot || retainedSnapshot)
    );
    const offlineCapabilities = hasCompleteSnapshot
        ? (facilityId
            ? (query.data as FacilityCapabilityResponse | null)?.capabilities
            : globalPrincipal?.capabilities)
        : retainedSnapshot;

    const capabilities = useMemo<CapabilityMap>(() => {
        // A concrete facility context is fail-closed until the response is a
        // complete snapshot for this actor's current facility and authz epoch.
        // In particular, never spread global permissions while a facility
        // switch is loading or the request has failed.
        if (hasFreshSnapshot) {
            return {
                ...EMPTY_CAPABILITIES,
                ...(facilityId
                    ? (query.data as FacilityCapabilityResponse).capabilities
                    : globalPrincipal?.capabilities),
            };
        }
        if (hasOfflineReadSnapshot && offlineCapabilities) {
            return projectReadOnlyCapabilities(offlineCapabilities);
        }
        return EMPTY_CAPABILITIES;
    }, [
        query.data,
        facilityId,
        globalPrincipal,
        hasFreshSnapshot,
        hasOfflineReadSnapshot,
        offlineCapabilities,
    ]);

    const can = (capability: CapabilityKey): boolean => hasCapability(capabilities, capability);
    const hasAuthoritativeSnapshot = hasFreshSnapshot || hasOfflineReadSnapshot;
    const snapshotAuthzEpoch = hasCompleteSnapshot
        ? (facilityId
            ? (query.data as FacilityCapabilityResponse | null)?.authzEpoch
            : globalPrincipal?.authzEpoch)
        : undefined;

    return {
        capabilities,
        hasAuthoritativeSnapshot,
        can,
        facilityId,
        authzEpoch: snapshotAuthzEpoch ?? authzEpoch,
        isLoading: !isOnline
            ? false
            : Boolean(actorId) && query.isLoading,
        isFetching: isOnline ? query.isFetching : false,
        isError: query.isError,
        error: query.error,
        refetch: query.refetch,
    };
}
