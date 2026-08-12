import {
  OfflineActionType,
  quarantineLegacyActions,
} from './offlineDatabase';
import {
  workOrdersAPI,
  purchaseOrdersAPI,
  workOrderCommentsAPI
} from '../services/api';
import { assertOnlineForMutation } from './offlinePolicy';

// Browser snapshots/drafts are local read state only. This module remains an
// online mutation dispatcher and never consumes them as a replay queue.
export const BROWSER_OFFLINE_REPLAY = false as const;

function currentOnlineState(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine;
}

// Execute a mutation immediately while online. It is deliberately not an
// offline queue worker: errors are returned to the caller and never persisted.
async function executeAction(action: { type: OfflineActionType; payload: any }): Promise<void> {
  switch (action.type) {
    case OfflineActionType.CREATE_WORK_ORDER:
      await workOrdersAPI.create(action.payload);
      return;

    case OfflineActionType.UPDATE_WORK_ORDER_STATUS:
      await workOrdersAPI.changeStatus(
        action.payload.workOrderId,
        action.payload.status,
        action.payload.version,
      );
      return;

    case OfflineActionType.ADD_COMMENT:
      await workOrderCommentsAPI.addComment(
        action.payload.workOrderId,
        action.payload.content,
        action.payload.attachments,
      );
      return;

    case OfflineActionType.CREATE_PO:
      await purchaseOrdersAPI.create(action.payload);
      return;

    case OfflineActionType.UPDATE_PO_STATUS: {
      const { poId, statusAction } = action.payload;
      switch (statusAction) {
        case 'submit':
          await purchaseOrdersAPI.submit(poId);
          return;
        case 'approve':
          await purchaseOrdersAPI.approve(poId);
          return;
        case 'receive':
          await purchaseOrdersAPI.receiveDurable(poId, action.payload.items);
          return;
        default:
          throw new Error(`Unknown PO status action: ${statusAction}`);
      }
    }

    default:
      throw new Error(`Unknown action type: ${action.type}`);
  }
}

// Main sync function
export async function syncOfflineActions(companyId: string): Promise<{
  code: 'SYNC_COMPLETE' | 'SYNC_FAILED';
}> {
  // `companyId` used to come from a service-worker message and was therefore
  // caller-controlled. It is intentionally ignored. The only work this
  // engine can do is delete/quarantine records from the local device; it can
  // never submit a stale mutation to an API.
  void companyId;
  try {
    await quarantineLegacyActions();
  } catch {
    return { code: 'SYNC_FAILED' };
  }

  // This endpoint deliberately returns no queue/quarantine counts. The only
  // count-bearing surface is the pre-authenticated DeviceReset controller.
  return { code: 'SYNC_COMPLETE' };
}

// Hook for React components
export function useOfflineSync() {
  const queueAction = async (
    type: OfflineActionType,
    payload: any,
    companyId: string,
    facilityId?: string
  ) => {
    void companyId;
    void facilityId;
    // Read at invocation time. A hook can outlive a network transition and
    // must not authorize a mutation based on a stale render-time boolean.
    assertOnlineForMutation(currentOnlineState());

    // Mutations are online-only. A transient error is surfaced to the caller;
    // it is never converted into a durable local queue.
    await executeAction({ type, payload });
    return { success: true, offline: false, queued: false };
  };
  
  const syncNow = async (companyId: string) => {
    if (!currentOnlineState()) {
      return { code: 'OFFLINE_READ_ONLY' as const };
    }
    
    return await syncOfflineActions(companyId);
  };
  
  return {
    isOnline: currentOnlineState(),
    queueAction,
    syncNow
  };
}

// Manual sync trigger (for buttons)
export async function triggerManualSync(companyId: string): Promise<{
  code: 'OFFLINE_READ_ONLY' | 'SYNC_COMPLETE' | 'SYNC_FAILED';
}> {
  if (!currentOnlineState()) {
    return { code: 'OFFLINE_READ_ONLY' };
  }
  
  try {
    return await syncOfflineActions(companyId);
  } catch {
    return { code: 'SYNC_FAILED' };
  }
}

// Statistics export
export { getOfflineStats } from './offlineDatabase';

// Service Worker message handler
export function setupServiceWorkerSync() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', async (event) => {
      if (event.data?.type === 'SYNC_OFFLINE_ACTIONS') {
        // The old message included a caller-controlled companyId. Ignore it;
        // no service-worker message may authorize a tenant mutation.
        void event.data;
      }
    });
  }
}
