import {
  queueOfflineAction,
  getPendingActions,
  markActionSynced,
  markActionFailed,
  OfflineActionType,
  retryFailedActions
} from './offlineDatabase';
import {
  workOrdersAPI,
  purchaseOrdersAPI,
  workOrderCommentsAPI
} from '../services/api';

// Execute a single offline action
async function executeAction(action: any): Promise<boolean> {
  try {
    switch (action.type) {
      case OfflineActionType.CREATE_WORK_ORDER:
        await workOrdersAPI.create(action.payload);
        return true;
        
      case OfflineActionType.UPDATE_WORK_ORDER_STATUS:
        await workOrdersAPI.changeStatus(
          action.payload.workOrderId,
          action.payload.status,
          action.payload.version
        );
        return true;
        
      case OfflineActionType.ADD_COMMENT:
        await workOrderCommentsAPI.addComment(
          action.payload.workOrderId,
          action.payload.content,
          action.payload.attachments
        );
        return true;
        
      case OfflineActionType.CREATE_PO:
        await purchaseOrdersAPI.create(action.payload);
        return true;
        
      case OfflineActionType.UPDATE_PO_STATUS: {
        const { poId, statusAction } = action.payload;
        switch (statusAction) {
          case 'submit':
            await purchaseOrdersAPI.submit(poId);
            break;
          case 'approve':
            await purchaseOrdersAPI.approve(poId);
            break;
          case 'receive':
            await purchaseOrdersAPI.receive(poId, action.payload.items);
            break;
          default:
            throw new Error(`Unknown PO status action: ${statusAction}`);
        }
        return true;
      }
        
      default:
        throw new Error(`Unknown action type: ${action.type}`);
    }
  } catch (error: any) {
    // Don't retry on 4xx errors (client errors)
    if (error.response?.status >= 400 && error.response?.status < 500) {
      console.error(`Action ${action.id} failed with client error:`, error);
      await markActionFailed(action.id!, `Client error: ${error.message}`);
      return false; // Permanent failure
    }
    throw error; // Retry on network/server errors
  }
}

// Main sync function
export async function syncOfflineActions(companyId: string): Promise<{
  success: number;
  failed: number;
  skipped: number;
}> {
  const stats = { success: 0, failed: 0, skipped: 0 };
  
  // First, retry previously failed actions
  await retryFailedActions(companyId);
  
  // Get pending actions sorted by priority
  const pendingActions = await getPendingActions(companyId);
  
  if (pendingActions.length === 0) {
    return stats;
  }
  
  console.log(`[SyncEngine] Processing ${pendingActions.length} offline actions`);
  
  for (const action of pendingActions) {
    // Skip actions that have failed permanently
    if (action.retryCount >= 3) {
      stats.skipped++;
      continue;
    }
    
    try {
      const success = await executeAction(action);
      
      if (success) {
        await markActionSynced(action.id!);
        stats.success++;
        console.log(`[SyncEngine] Action ${action.id} (${action.type}) synced successfully`);
      } else {
        stats.failed++;
      }
    } catch (error: any) {
      console.error(`[SyncEngine] Action ${action.id} failed:`, error);
      await markActionFailed(action.id!, error.message || 'Unknown error');
      stats.failed++;
    }
  }
  
  console.log(`[SyncEngine] Complete: ${stats.success} success, ${stats.failed} failed, ${stats.skipped} skipped`);
  
  return stats;
}

// Hook for React components
export function useOfflineSync() {
  const isOnline = navigator.onLine;
  
  const queueAction = async (
    type: OfflineActionType,
    payload: any,
    companyId: string,
    facilityId?: string
  ) => {
    // If online, try to execute immediately
    if (isOnline) {
      try {
        // Attempt direct execution
        await executeAction({ type, payload });
        return { success: true, offline: false };
      } catch {
        // If fails, queue for later
        const id = await queueOfflineAction(type, payload, companyId, facilityId, 10);
        return { success: false, offline: true, queued: true, id };
      }
    } else {
      // Offline: queue the action
      const id = await queueOfflineAction(type, payload, companyId, facilityId, 10);
      return { success: false, offline: true, queued: true, id };
    }
  };
  
  const syncNow = async (companyId: string) => {
    if (!navigator.onLine) {
      return { success: false, error: 'No network connection' };
    }
    
    return await syncOfflineActions(companyId);
  };
  
  return {
    isOnline,
    queueAction,
    syncNow
  };
}

// Manual sync trigger (for buttons)
export async function triggerManualSync(companyId: string): Promise<{
  success: boolean;
  message: string;
  stats?: { success: number; failed: number; skipped: number };
}> {
  if (!navigator.onLine) {
    return {
      success: false,
      message: 'Çevrimdışı moddasınız. İnternet bağlantısı sağlandığında otomatik senkronize edilecek.'
    };
  }
  
  try {
    const stats = await syncOfflineActions(companyId);
    
    if (stats.failed === 0 && stats.success === 0) {
      return {
        success: true,
        message: 'Senkronize edilecek işlem yok.',
        stats
      };
    }
    
    if (stats.failed > 0) {
      return {
        success: false,
        message: `${stats.success} işlem senkronize edildi, ${stats.failed} işlem başarısız oldu.`,
        stats
      };
    }
    
    return {
      success: true,
      message: `${stats.success} işlem başarıyla senkronize edildi.`,
      stats
    };
  } catch (error: any) {
    return {
      success: false,
      message: `Senkronizasyon hatası: ${error.message}`
    };
  }
}

// Statistics export
export { getOfflineStats } from './offlineDatabase';

// Service Worker message handler
export function setupServiceWorkerSync() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', async (event) => {
      if (event.data?.type === 'SYNC_OFFLINE_ACTIONS') {
        const { companyId } = event.data;
        await syncOfflineActions(companyId);
      }
    });
  }
}
