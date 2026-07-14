import { resetSessionQueryCache } from './queryClient';
import { useBrandingStore } from '../store/brandingStore';
import { useChatStore } from '../store/chatStore';
import { useFacilityStore } from '../store/facilityStore';
import { useSelectionStore } from '../store/selectionStore';
import { clearInventoryCommandRegistry } from './inventoryCommandRegistry';

/**
 * Drop every piece of client state that can carry tenant or authorization-
 * scoped data into a different session. This module deliberately does not
 * import authStore so auth transitions can call it without creating a cycle.
 */
export function resetSessionScopedClientState(): void {
    clearInventoryCommandRegistry();
    resetSessionQueryCache();
    useFacilityStore.getState().clearCurrentFacility();
    useSelectionStore.getState().setSelectionMode(false);
    useChatStore.getState().setChatOpen(false);
    useBrandingStore.getState().resetBranding();
}
