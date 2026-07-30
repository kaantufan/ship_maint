import { create } from 'zustand';
import type { CapabilityMap } from '../config/capabilityRegistry';

export interface CapabilitySnapshotIdentity {
    actorId: string;
    authzEpoch: string;
    sessionEpoch: number;
    facilityId: string | null;
    onlineGeneration: number;
}

interface StoredCapabilitySnapshot {
    identity: CapabilitySnapshotIdentity;
    capabilities: CapabilityMap;
}

interface CapabilitySnapshotState {
    snapshots: Readonly<Record<string, StoredCapabilitySnapshot>>;
}

export function capabilitySnapshotKey(identity: CapabilitySnapshotIdentity): string {
    return JSON.stringify([
        identity.actorId,
        identity.authzEpoch,
        identity.sessionEpoch,
        identity.facilityId,
        identity.onlineGeneration,
    ]);
}

export const useCapabilitySnapshotStore = create<CapabilitySnapshotState>(() => ({
    snapshots: {},
}));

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
): void {
    const key = capabilitySnapshotKey(identity);
    const immutableSnapshot = Object.freeze({ ...capabilities }) as CapabilityMap;
    useCapabilitySnapshotStore.setState((state) => ({
        snapshots: {
            ...state.snapshots,
            [key]: {
                identity: { ...identity },
                capabilities: immutableSnapshot,
            },
        },
    }));
}

export function pruneCapabilitySnapshots(
    currentIdentity: Omit<CapabilitySnapshotIdentity, 'facilityId'>,
): void {
    useCapabilitySnapshotStore.setState((state) => {
        const retained = Object.fromEntries(
            Object.entries(state.snapshots).filter(([, snapshot]) => {
                const identity = snapshot.identity;
                return identity.actorId === currentIdentity.actorId
                    && identity.authzEpoch === currentIdentity.authzEpoch
                    && identity.sessionEpoch === currentIdentity.sessionEpoch
                    && identity.onlineGeneration === currentIdentity.onlineGeneration;
            }),
        );
        if (Object.keys(retained).length === Object.keys(state.snapshots).length) {
            return state;
        }
        return { snapshots: retained };
    });
}

export function clearCapabilitySnapshots(): void {
    useCapabilitySnapshotStore.setState({ snapshots: {} });
}
