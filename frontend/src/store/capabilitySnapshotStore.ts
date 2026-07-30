import { create } from 'zustand';
import type { CapabilityMap } from '../config/capabilityRegistry';

export interface CapabilitySnapshotIdentity {
    companyId: string;
    actorId: string;
    authzEpoch: string;
    sessionEpoch: number;
    facilityId: string | null;
    onlineGeneration: number;
}

interface StoredCapabilitySnapshot {
    identity: CapabilitySnapshotIdentity;
    capabilities: CapabilityMap;
    validationSequence: number;
}

interface CapabilitySnapshotState {
    snapshots: Readonly<Record<string, StoredCapabilitySnapshot>>;
    boundaryToken: number;
    nextValidationSequence: number;
}

export const MAX_CAPABILITY_SNAPSHOTS_PER_IDENTITY_GENERATION = 16;

export function capabilitySnapshotKey(identity: CapabilitySnapshotIdentity): string {
    return JSON.stringify([
        identity.companyId,
        identity.actorId,
        identity.authzEpoch,
        identity.sessionEpoch,
        identity.facilityId,
        identity.onlineGeneration,
    ]);
}

export const useCapabilitySnapshotStore = create<CapabilitySnapshotState>(() => ({
    snapshots: {},
    boundaryToken: 0,
    nextValidationSequence: 0,
}));

function belongsToIdentityGeneration(
    snapshot: StoredCapabilitySnapshot,
    identity: Omit<CapabilitySnapshotIdentity, 'facilityId'>,
): boolean {
    return snapshot.identity.companyId === identity.companyId
        && snapshot.identity.actorId === identity.actorId
        && snapshot.identity.authzEpoch === identity.authzEpoch
        && snapshot.identity.sessionEpoch === identity.sessionEpoch
        && snapshot.identity.onlineGeneration === identity.onlineGeneration;
}

function retainNewestSnapshots(
    snapshots: Readonly<Record<string, StoredCapabilitySnapshot>>,
    protectedKey?: string,
): Readonly<Record<string, StoredCapabilitySnapshot>> {
    const newest = Object.entries(snapshots)
        .sort(([leftKey, left], [rightKey, right]) => (
            right.validationSequence - left.validationSequence
            || (leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0)
        ));
    const protectedSnapshot = protectedKey ? snapshots[protectedKey] : undefined;
    if (!protectedKey || !protectedSnapshot) {
        return Object.fromEntries(
            newest.slice(0, MAX_CAPABILITY_SNAPSHOTS_PER_IDENTITY_GENERATION),
        );
    }
    return Object.fromEntries([
        [protectedKey, protectedSnapshot],
        ...newest
            .filter(([key]) => key !== protectedKey)
            .slice(0, MAX_CAPABILITY_SNAPSHOTS_PER_IDENTITY_GENERATION - 1),
    ]);
}

export function getCapabilitySnapshotBoundaryToken(): number {
    return useCapabilitySnapshotStore.getState().boundaryToken;
}

/**
 * Keep only server-validated capability snapshots in memory. Nothing is
 * persisted: a browser restart or session boundary must always revalidate.
 * This store is intentionally independent from QueryClient so an unrelated
 * query reset cannot replace an already-authorized read route with a loading
 * shell at the exact moment the browser goes offline.
 */
export function recordCapabilitySnapshot(
    identity: CapabilitySnapshotIdentity,
    capabilities: CapabilityMap,
    expectedBoundaryToken: number,
    protectedFacilityId: string | null = null,
): boolean {
    const key = capabilitySnapshotKey(identity);
    const protectedKey = protectedFacilityId
        ? capabilitySnapshotKey({ ...identity, facilityId: protectedFacilityId })
        : undefined;
    const immutableSnapshot = Object.freeze({ ...capabilities }) as CapabilityMap;
    let recorded = false;
    useCapabilitySnapshotStore.setState((state) => {
        if (state.boundaryToken !== expectedBoundaryToken) return state;
        const validationSequence = state.nextValidationSequence + 1;
        const sameIdentityGeneration = Object.fromEntries(
            Object.entries(state.snapshots).filter(([, snapshot]) => (
                belongsToIdentityGeneration(snapshot, identity)
            )),
        );
        const snapshots = retainNewestSnapshots({
            ...sameIdentityGeneration,
            [key]: {
                identity: { ...identity },
                capabilities: immutableSnapshot,
                validationSequence,
            },
        }, protectedKey);
        recorded = true;
        return {
            snapshots,
            boundaryToken: state.boundaryToken,
            nextValidationSequence: validationSequence,
        };
    });
    return recorded;
}

export function pruneCapabilitySnapshots(
    currentIdentity: Omit<CapabilitySnapshotIdentity, 'facilityId'>,
    expectedBoundaryToken: number,
    protectedFacilityId: string | null = null,
): boolean {
    let pruned = false;
    useCapabilitySnapshotStore.setState((state) => {
        if (state.boundaryToken !== expectedBoundaryToken) return state;
        const protectedKey = protectedFacilityId
            ? capabilitySnapshotKey({ ...currentIdentity, facilityId: protectedFacilityId })
            : undefined;
        const retained = retainNewestSnapshots(Object.fromEntries(
            Object.entries(state.snapshots).filter(([, snapshot]) => {
                return belongsToIdentityGeneration(snapshot, currentIdentity);
            }),
        ), protectedKey);
        if (Object.keys(retained).length === Object.keys(state.snapshots).length) {
            pruned = true;
            return state;
        }
        pruned = true;
        return {
            ...state,
            snapshots: retained,
        };
    });
    return pruned;
}

/**
 * Invalidate before cancelling queries. The token is monotonic so a transport
 * that ignores AbortSignal still cannot commit a response from an older
 * authorization/session boundary.
 */
export function invalidateCapabilitySnapshotBoundary(): void {
    useCapabilitySnapshotStore.setState((state) => ({
        snapshots: {},
        boundaryToken: state.boundaryToken + 1,
        nextValidationSequence: 0,
    }));
}
