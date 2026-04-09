import { useState, useEffect, useCallback } from 'react';
import { syncService, SyncStatus, SyncResult } from '@services/sync';

interface UseSyncReturn {
  isSyncing: boolean;
  lastSyncAt: Date | null;
  pendingCount: number;
  errorCount: number;
  triggerSync: () => Promise<SyncResult>;
  isOnline: boolean;
}

export const useSync = (): UseSyncReturn => {
  const [syncStatus, setSyncStatus] = useState<SyncStatus>({
    isSyncing: false,
    lastSyncAt: null,
    pendingCount: 0,
    errorCount: 0,
  });

  useEffect(() => {
    // Subscribe to sync status updates
    const unsubscribe = syncService.onSyncStatus((status) => {
      setSyncStatus(status);
    });

    return () => {
      unsubscribe();
    };
  }, []);

  const triggerSync = useCallback(async (): Promise<SyncResult> => {
    return syncService.triggerSync();
  }, []);

  return {
    isSyncing: syncStatus.isSyncing,
    lastSyncAt: syncStatus.lastSyncAt,
    pendingCount: syncStatus.pendingCount,
    errorCount: syncStatus.errorCount,
    triggerSync,
    isOnline: syncService.isNetworkAvailable(),
  };
};

export default useSync;
