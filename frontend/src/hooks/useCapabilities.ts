import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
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

    const featuresKeyFactory = queryKeys.facilities?.features;
    const facilityQuery = useQuery<FacilityCapabilityResponse | null>({
        // A minimal isolated shell test may mock only auth query keys. Keep
        // the hook deterministic there while the real app always uses the
        // actor/epoch-aware factory above.
        queryKey: [
            ...(featuresKeyFactory
                ? featuresKeyFactory(facilityId ?? '', actorId ?? '', authzEpoch)
                : ['facility-features', facilityId ?? '', actorId ?? '', authzEpoch]),
            onlineGeneration,
        ],
        queryFn: async () => {
            if (!facilityId) return null;
            const requestedGeneration = onlineGeneration;
            const response = await api.get(`/facilities/${facilityId}/features`);
            assertCurrentOnlineGeneration(requestedGeneration);
            return response.data?.data as FacilityCapabilityResponse;
        },
        enabled: Boolean(facilityId && actorId && isOnline),
        staleTime: 5 * 60 * 1000,
        gcTime: Infinity,
        refetchOnReconnect: 'always',
    });

    const globalQuery = useQuery<GlobalCapabilityResponse | null>({
        queryKey: ['auth-capabilities', actorId ?? '', authzEpoch, onlineGeneration],
        queryFn: async () => {
            if (!actorId) return null;
            const requestedGeneration = onlineGeneration;
            const response = await authAPI.me();
            assertCurrentOnlineGeneration(requestedGeneration);
            return response?.data as GlobalCapabilityResponse;
        },
        enabled: Boolean(!facilityId && actorId && isOnline),
        staleTime: 5 * 60 * 1000,
        gcTime: Infinity,
        refetchOnReconnect: 'always',
    });

    const hasCompleteFacilitySnapshot = Boolean(
        facilityId && isCompleteCapabilitySnapshot(facilityQuery.data, facilityId, authzEpoch),
    );
    const hasCompleteGlobalSnapshot = Boolean(
        actorId
        && isCompleteGlobalCapabilitySnapshot(globalQuery.data, actorId, authzEpoch),
    );

    const hasFreshFacilitySnapshot = Boolean(
        facilityId
        && actorId
        && isOnline
        && hasCompleteFacilitySnapshot
        && !facilityQuery.isError
        && !facilityQuery.isFetching
        && !facilityQuery.isStale
    );
    const hasFreshGlobalSnapshot = Boolean(
        !facilityId
        && actorId
        && isOnline
        && hasCompleteGlobalSnapshot
        && !globalQuery.isError
        && !globalQuery.isFetching
        && !globalQuery.isStale
    );

    // The connectivity generation is part of both query identities. Going
    // offline keeps the exact last online generation available for read-only
    // route survival, while reconnecting advances the generation and forces a
    // new empty query state until the server revalidates it.
    const hasOfflineFacilityReadSnapshot = Boolean(
        !isOnline
        && facilityId
        && actorId
        && hasCompleteFacilitySnapshot
    );
    const hasOfflineGlobalReadSnapshot = Boolean(
        !isOnline
        && !facilityId
        && actorId
        && hasCompleteGlobalSnapshot
    );

    const capabilities = useMemo<CapabilityMap>(() => {
        // A concrete facility context is fail-closed until the response is a
        // complete snapshot for this actor's current facility and authz epoch.
        // In particular, never spread global permissions while a facility
        // switch is loading or the request has failed.
        if (facilityId) {
            if (hasFreshFacilitySnapshot) {
                return { ...EMPTY_CAPABILITIES, ...facilityQuery.data!.capabilities };
            }
            if (hasOfflineFacilityReadSnapshot) {
                return projectReadOnlyCapabilities(facilityQuery.data!.capabilities!);
            }
            return EMPTY_CAPABILITIES;
        }

        // Global writes are not restored from the persisted auth store. The
        // dedicated /auth/me decision must be complete for this actor/epoch
        // and the current online generation.
        if (hasFreshGlobalSnapshot) {
            return { ...EMPTY_CAPABILITIES, ...globalQuery.data!.capabilities };
        }
        if (hasOfflineGlobalReadSnapshot) {
            return projectReadOnlyCapabilities(globalQuery.data!.capabilities!);
        }
        return EMPTY_CAPABILITIES;
    }, [
        facilityId,
        facilityQuery.data,
        globalQuery.data,
        hasFreshFacilitySnapshot,
        hasFreshGlobalSnapshot,
        hasOfflineFacilityReadSnapshot,
        hasOfflineGlobalReadSnapshot,
    ]);

    const can = (capability: CapabilityKey): boolean => hasCapability(capabilities, capability);
    const hasAuthoritativeSnapshot = facilityId
        ? hasFreshFacilitySnapshot || hasOfflineFacilityReadSnapshot
        : hasFreshGlobalSnapshot || hasOfflineGlobalReadSnapshot;
    const activeQuery = facilityId ? facilityQuery : globalQuery;
    const hasOfflineReadSnapshot = facilityId
        ? hasOfflineFacilityReadSnapshot
        : hasOfflineGlobalReadSnapshot;
    const snapshotAuthzEpoch = facilityId
        ? hasCompleteFacilitySnapshot ? facilityQuery.data?.authzEpoch : undefined
        : hasCompleteGlobalSnapshot ? globalQuery.data?.authzEpoch : undefined;

    return {
        capabilities,
        hasAuthoritativeSnapshot,
        can,
        facilityId,
        authzEpoch: snapshotAuthzEpoch ?? authzEpoch,
        isLoading: hasOfflineReadSnapshot
            ? false
            : Boolean(actorId) && activeQuery.isLoading,
        isFetching: hasOfflineReadSnapshot ? false : activeQuery.isFetching,
        isError: activeQuery.isError,
        error: activeQuery.error,
        refetch: activeQuery.refetch,
    };
}
