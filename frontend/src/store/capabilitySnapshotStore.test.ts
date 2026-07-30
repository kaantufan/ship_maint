import { beforeEach, describe, expect, it } from 'vitest';
import { CAPABILITY_KEYS } from '../config/capabilityRegistry';
import {
    getCapabilitySnapshotBoundaryToken,
    invalidateCapabilitySnapshotBoundary,
    MAX_CAPABILITY_SNAPSHOTS_PER_IDENTITY_GENERATION,
    capabilitySnapshotKey,
    recordCapabilitySnapshot,
    useCapabilitySnapshotStore,
} from './capabilitySnapshotStore';

describe('capabilitySnapshotStore', () => {
    beforeEach(() => {
        invalidateCapabilitySnapshotBoundary();
    });

    it('hard-bounds snapshots while retaining the selected facility', () => {
        const maximumSnapshots = MAX_CAPABILITY_SNAPSHOTS_PER_IDENTITY_GENERATION;
        const boundaryToken = getCapabilitySnapshotBoundaryToken();
        const selectedFacilityId = 'facility-current';
        recordCapabilitySnapshot(
            {
                companyId: 'company-a',
                actorId: 'user-a',
                authzEpoch: 'epoch-a',
                sessionEpoch: 1,
                facilityId: selectedFacilityId,
                onlineGeneration: 2,
            },
            { [CAPABILITY_KEYS.WORK_ORDERS_READ]: true },
            boundaryToken,
            selectedFacilityId,
        );
        for (let index = 0; index <= maximumSnapshots; index += 1) {
            recordCapabilitySnapshot(
                {
                    companyId: 'company-a',
                    actorId: 'user-a',
                    authzEpoch: 'epoch-a',
                    sessionEpoch: 1,
                    facilityId: `facility-${index}`,
                    onlineGeneration: 2,
                },
                { [CAPABILITY_KEYS.WORK_ORDERS_READ]: true },
                boundaryToken,
                selectedFacilityId,
            );
        }

        const snapshots = useCapabilitySnapshotStore.getState().snapshots;
        expect(Object.keys(snapshots)).toHaveLength(maximumSnapshots);
        expect(snapshots[capabilitySnapshotKey({
            companyId: 'company-a',
            actorId: 'user-a',
            authzEpoch: 'epoch-a',
            sessionEpoch: 1,
            facilityId: 'facility-0',
            onlineGeneration: 2,
        })]).toBeUndefined();
        expect(snapshots[capabilitySnapshotKey({
            companyId: 'company-a',
            actorId: 'user-a',
            authzEpoch: 'epoch-a',
            sessionEpoch: 1,
            facilityId: selectedFacilityId,
            onlineGeneration: 2,
        })]?.capabilities[CAPABILITY_KEYS.WORK_ORDERS_READ]).toBe(true);
        expect(snapshots[capabilitySnapshotKey({
            companyId: 'company-a',
            actorId: 'user-a',
            authzEpoch: 'epoch-a',
            sessionEpoch: 1,
            facilityId: `facility-${maximumSnapshots}`,
            onlineGeneration: 2,
        })]?.capabilities[CAPABILITY_KEYS.WORK_ORDERS_READ]).toBe(true);
    });

    it('rejects a write carrying a token from an invalidated boundary', () => {
        const staleBoundaryToken = getCapabilitySnapshotBoundaryToken();
        invalidateCapabilitySnapshotBoundary();

        const recorded = recordCapabilitySnapshot(
            {
                companyId: 'company-a',
                actorId: 'user-a',
                authzEpoch: 'epoch-a',
                sessionEpoch: 1,
                facilityId: 'facility-a',
                onlineGeneration: 2,
            },
            { [CAPABILITY_KEYS.WORK_ORDERS_READ]: true },
            staleBoundaryToken,
        );

        expect(recorded).toBe(false);
        expect(useCapabilitySnapshotStore.getState().snapshots).toEqual({});
    });
});
