import Dexie, { Table } from 'dexie';

export enum OfflineActionType {
  CREATE_WORK_ORDER = 'CREATE_WORK_ORDER',
  UPDATE_WORK_ORDER_STATUS = 'UPDATE_WORK_ORDER_STATUS',
  ADD_COMMENT = 'ADD_COMMENT',
  ADD_READING = 'ADD_READING',
  CREATE_PO = 'CREATE_PO',
  UPDATE_PO_STATUS = 'UPDATE_PO_STATUS'
}

export interface OfflineAction {
  id?: string;
  type: OfflineActionType;
  payload: any;
  companyId: string;
  facilityId?: string;
  createdAt: Date;
  synced: boolean;
  retryCount: number;
  error?: string;
  priority: number; // Higher = process first
}

export interface OfflineCache {
  key: string;
  data: any;
  timestamp: Date;
  ttl: number; // Time to live in seconds
}

class NerythOfflineDB extends Dexie {
  actions!: Table<OfflineAction>;
  cache!: Table<OfflineCache>;

  constructor() {
    super('NerythOfflineDB');
    
    this.version(1).stores({
      actions: '++id, type, synced, createdAt, priority, companyId',
      cache: 'key, timestamp'
    });
  }
}

export const offlineDB = new NerythOfflineDB();

// Queue management
export async function queueOfflineAction(
  type: OfflineActionType,
  payload: any,
  companyId: string,
  facilityId?: string,
  priority: number = 0
): Promise<string> {
  const id = crypto.randomUUID();
  
  await offlineDB.actions.add({
    id,
    type,
    payload,
    companyId,
    facilityId,
    createdAt: new Date(),
    synced: false,
    retryCount: 0,
    priority
  });
  
  // Request background sync if available
  if ('serviceWorker' in navigator && 'sync' in (ServiceWorkerRegistration.prototype as any)) {
    const registration = await navigator.serviceWorker.ready;
    await (registration as any).sync.register('sync-offline-actions');
  }
  
  return id;
}

export async function getPendingActions(companyId?: string): Promise<OfflineAction[]> {
  // Use toArray() and filter since Dexie has issues with boolean indexes
  const allActions = await offlineDB.actions.toArray();
  
  let filtered = allActions.filter(a => a.synced === false);
  
  if (companyId) {
    filtered = filtered.filter(action => action.companyId === companyId);
  }
  
  // Sort by priority (higher first)
  return filtered.sort((a, b) => (b.priority || 0) - (a.priority || 0));
}

export async function markActionSynced(id: string): Promise<void> {
  await offlineDB.actions.update(id, { synced: true });
}

export async function markActionFailed(id: string, error: string): Promise<void> {
  const action = await offlineDB.actions.get(id);
  if (action) {
    await offlineDB.actions.update(id, {
      retryCount: action.retryCount + 1,
      error: error.substring(0, 500) // Limit error size
    });
  }
}

export async function deleteAction(id: string): Promise<void> {
  await offlineDB.actions.delete(id);
}

export async function clearSyncedActions(): Promise<number> {
  const allActions = await offlineDB.actions.toArray();
  const synced = allActions.filter(a => a.synced === true);
  
  for (const action of synced) {
    if (action.id) {
      await offlineDB.actions.delete(action.id);
    }
  }
  
  return synced.length;
}

export async function retryFailedActions(companyId: string): Promise<OfflineAction[]> {
  const allActions = await offlineDB.actions.toArray();
  
  const failedActions = allActions.filter(
    a => a.synced === false && 
         a.companyId === companyId &&
         a.retryCount > 0 && 
         a.retryCount < 3
  );
  
  // Reset retry count for another attempt
  for (const action of failedActions) {
    if (action.id) {
      await offlineDB.actions.update(action.id, {
        retryCount: 0,
        error: undefined
      });
    }
  }
  
  return failedActions;
}

// Cache management
export async function cacheData(key: string, data: any, ttlSeconds: number = 3600): Promise<void> {
  await offlineDB.cache.put({
    key,
    data,
    timestamp: new Date(),
    ttl: ttlSeconds
  });
}

export async function getCachedData<T>(key: string): Promise<T | null> {
  const cached = await offlineDB.cache.get(key);
  
  if (!cached) return null;
  
  const now = new Date().getTime();
  const cachedTime = cached.timestamp.getTime();
  const ttlMs = cached.ttl * 1000;
  
  if (now - cachedTime > ttlMs) {
    // Expired
    await offlineDB.cache.delete(key);
    return null;
  }
  
  return cached.data as T;
}

export async function invalidateCache(key: string): Promise<void> {
  await offlineDB.cache.delete(key);
}

export async function clearExpiredCache(): Promise<number> {
  const now = new Date().getTime();
  const allCache = await offlineDB.cache.toArray();
  
  const expired = allCache.filter(c => {
    const cachedTime = c.timestamp.getTime();
    const ttlMs = c.ttl * 1000;
    return now - cachedTime > ttlMs;
  });
  
  for (const c of expired) {
    await offlineDB.cache.delete(c.key);
  }
  
  return expired.length;
}

// Statistics
export async function getOfflineStats(companyId: string): Promise<{
  pending: number;
  failed: number;
  cached: number;
}> {
  const allActions = await offlineDB.actions.toArray();
  
  const pending = allActions.filter(a => a.synced === false && a.companyId === companyId).length;
  const failed = allActions.filter(a => a.synced === false && a.companyId === companyId && a.retryCount >= 3).length;
  const cached = await offlineDB.cache.count();
  
  return { pending, failed, cached };
}
