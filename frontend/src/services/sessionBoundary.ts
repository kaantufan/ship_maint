import { resetSessionQueryCache } from './queryClient';
import { useBrandingStore } from '../store/brandingStore';
import { useChatStore } from '../store/chatStore';
import { useFacilityStore } from '../store/facilityStore';
import { useSelectionStore } from '../store/selectionStore';
import { clearInventoryCommandRegistry } from './inventoryCommandRegistry';
import { clearReadSnapshots } from '../db/readSnapshotStore';
import { clearLocalDrafts } from '../db/localDraftStore';
import {
    clearActivePrincipal,
    cleanupLegacyUnscopedStorage,
    setActivePrincipal,
    type StoragePrincipal,
} from '../lib/principalStorage';

/**
 * Drop client state whose visibility depends on the current authorization
 * snapshot. Unresolved inventory commands are intentionally retained here:
 * they belong to the same principal and can still be safely retried after a
 * role, rank, or facility/part-scope refresh.
 */
export function resetAuthorizationScopedClientState(): void {
    resetSessionQueryCache();
    clearReadSnapshots();
    clearLocalDrafts();
    useFacilityStore.getState().clearCurrentFacility();
    useSelectionStore.getState().setSelectionMode(false);
    useChatStore.getState().setChatOpen(false);
    useBrandingStore.getState().resetBranding();
}

/**
 * Drop every piece of client state that can carry tenant or principal data
 * into a different session. This module deliberately does not import
 * authStore so auth transitions can call it without creating a cycle.
 */
export function resetSessionScopedClientState(): void {
    clearInventoryCommandRegistry();
    resetAuthorizationScopedClientState();
}

/**
 * Establish the principal context before any principal-scoped store is read.
 * Facility selection is intentionally hydrated only after this boundary has
 * been established; otherwise a freshly logged-in user could inherit the
 * previous tab's selection.
 */
export function hydratePrincipalScopedClientState(principal: StoragePrincipal | null): void {
    cleanupLegacyUnscopedStorage();
    setActivePrincipal(principal);
    useFacilityStore.getState().hydrateForPrincipal(principal);
}

/** Clear the in-memory principal context at the end of a session. */
export function clearPrincipalContext(): void {
    clearActivePrincipal();
}

// Facility changes are an authorization boundary for browser offline data.
// Keep this subscription here rather than in the facility store so the store
// remains a pure selection primitive and the offline cleanup is centralized.
// Some isolated consumers (and legacy test doubles) expose the Zustand
// selector without the imperative API. The runtime store always provides both;
// feature-detecting here keeps importing the boundary side-effect safe without
// weakening cleanup when the real store is present.
const facilityStoreApi = useFacilityStore as typeof useFacilityStore & {
    getState?: () => { currentFacilityId?: string | null };
    subscribe?: (listener: (state: { currentFacilityId?: string | null }) => void) => () => void;
};
let observedFacilityId = facilityStoreApi.getState?.().currentFacilityId;
facilityStoreApi.subscribe?.((state) => {
    if (state.currentFacilityId === observedFacilityId) return;
    observedFacilityId = state.currentFacilityId;
    clearReadSnapshots();
    clearLocalDrafts();
});
