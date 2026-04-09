import NetInfo from '@react-native-community/netinfo';
import { database } from '@database/schema';
import { WorkOrder } from '@database/models/WorkOrder';
import { Comment } from '@database/models/Comment';
import { Photo } from '@database/models/Photo';
import { api } from './api';
import { socketService } from './socket';

const SYNC_INTERVAL = parseInt(process.env.EXPO_PUBLIC_SYNC_INTERVAL || '30000', 10);
const MAX_RETRY_ATTEMPTS = parseInt(process.env.EXPO_PUBLIC_MAX_RETRY_ATTEMPTS || '5', 10);

interface SyncStatus {
  isSyncing: boolean;
  lastSyncAt: Date | null;
  pendingCount: number;
  errorCount: number;
}

interface SyncResult {
  success: boolean;
  syncedItems: number;
  errors: string[];
}

class SyncService {
  private syncInterval: NodeJS.Timeout | null = null;
  private isOnline = true;
  private unsubscribeNetInfo: (() => void) | null = null;
  private syncListeners: Array<(status: SyncStatus) => void> = [];

  async initialize(): Promise<void> {
    // Listen for network changes
    this.unsubscribeNetInfo = NetInfo.addEventListener((state) => {
      const wasOnline = this.isOnline;
      this.isOnline = state.isConnected ?? false;

      if (!wasOnline && this.isOnline) {
        // Came back online - trigger sync
        this.triggerSync();
      }
    });

    // Start periodic sync
    this.startPeriodicSync();

    // Initial sync
    await this.sync();
  }

  destroy(): void {
    if (this.syncInterval) {
      clearInterval(this.syncInterval);
      this.syncInterval = null;
    }
    if (this.unsubscribeNetInfo) {
      this.unsubscribeNetInfo();
      this.unsubscribeNetInfo = null;
    }
  }

  private startPeriodicSync(): void {
    this.syncInterval = setInterval(() => {
      if (this.isOnline) {
        this.sync();
      }
    }, SYNC_INTERVAL);
  }

  async triggerSync(): Promise<SyncResult> {
    return this.sync();
  }

  private async sync(): Promise<SyncResult> {
    const result: SyncResult = {
      success: true,
      syncedItems: 0,
      errors: [],
    };

    this.notifyListeners({ isSyncing: true, lastSyncAt: null, pendingCount: 0, errorCount: 0 });

    try {
      // Sync work orders
      const workOrderResult = await this.syncWorkOrders();
      result.syncedItems += workOrderResult.synced;
      result.errors.push(...workOrderResult.errors);

      // Sync comments
      const commentResult = await this.syncComments();
      result.syncedItems += commentResult.synced;
      result.errors.push(...commentResult.errors);

      // Sync photos
      const photoResult = await this.syncPhotos();
      result.syncedItems += photoResult.synced;
      result.errors.push(...photoResult.errors);

      // Pull updates from server
      await this.pullUpdates();

      result.success = result.errors.length === 0;
    } catch (error) {
      result.success = false;
      result.errors.push(error instanceof Error ? error.message : 'Sync failed');
    }

    const pendingCount = await this.getPendingCount();
    this.notifyListeners({
      isSyncing: false,
      lastSyncAt: new Date(),
      pendingCount,
      errorCount: result.errors.length,
    });

    return result;
  }

  private async syncWorkOrders(): Promise<{ synced: number; errors: string[] }> {
    const result = { synced: 0, errors: [] as string[] };

    try {
      const pendingWorkOrders = await database
        .get<WorkOrder>('work_orders')
        .query(Q.where('sync_status', 'pending'))
        .fetch();

      for (const workOrder of pendingWorkOrders) {
        try {
          const payload = {
            title: workOrder.title,
            description: workOrder.description,
            status: workOrder.status,
            priority: workOrder.priority,
            facilityId: workOrder.facilityId,
            assignedToId: workOrder.assignedToId,
          };

          if (workOrder.remoteId) {
            // Update existing
            await api.patch(`/work-orders/${workOrder.remoteId}`, payload);
          } else {
            // Create new
            const response = await api.post('/work-orders', payload);
            await workOrder.update((wo) => {
              wo.remoteId = response.id;
              wo.syncStatus = 'synced';
              wo.syncedAt = new Date();
            });
          }

          await workOrder.update((wo) => {
            wo.syncStatus = 'synced';
            wo.syncedAt = new Date();
          });

          result.synced++;
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : 'Unknown error';
          result.errors.push(`WorkOrder ${workOrder.id}: ${errorMessage}`);

          await workOrder.update((wo) => {
            wo.syncStatus = 'error';
            wo.syncError = errorMessage;
            wo.retryCount = (wo.retryCount || 0) + 1;
          });
        }
      }
    } catch (error) {
      result.errors.push('Failed to fetch pending work orders');
    }

    return result;
  }

  private async syncComments(): Promise<{ synced: number; errors: string[] }> {
    const result = { synced: 0, errors: [] as string[] };

    try {
      const pendingComments = await database
        .get<Comment>('comments')
        .query(Q.where('sync_status', 'pending'))
        .fetch();

      for (const comment of pendingComments) {
        try {
          const payload = {
            workOrderId: comment.workOrderId,
            content: comment.content,
            attachments: comment.attachments,
          };

          await api.post(`/work-orders/${comment.workOrderId}/comments`, payload);

          await comment.update((c) => {
            c.syncStatus = 'synced';
            c.syncedAt = new Date();
          });

          result.synced++;
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : 'Unknown error';
          result.errors.push(`Comment ${comment.id}: ${errorMessage}`);

          await comment.update((c) => {
            c.syncStatus = 'error';
            c.syncError = errorMessage;
          });
        }
      }
    } catch (error) {
      result.errors.push('Failed to fetch pending comments');
    }

    return result;
  }

  private async syncPhotos(): Promise<{ synced: number; errors: string[] }> {
    const result = { synced: 0, errors: [] as string[] };

    try {
      const pendingPhotos = await database
        .get<Photo>('photos')
        .query(Q.where('sync_status', 'pending'))
        .fetch();

      for (const photo of pendingPhotos) {
        try {
          // Upload photo
          const formData = new FormData();
          formData.append('file', {
            uri: photo.localUri,
            type: photo.mimeType,
            name: photo.fileName,
          } as unknown as Blob);
          formData.append('workOrderId', photo.workOrderId);
          formData.append('commentId', photo.commentId || '');

          await api.post('/uploads/photos', formData, {
            headers: { 'Content-Type': 'multipart/form-data' },
          });

          await photo.update((p) => {
            p.syncStatus = 'synced';
            p.syncedAt = new Date();
          });

          result.synced++;
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : 'Unknown error';
          result.errors.push(`Photo ${photo.id}: ${errorMessage}`);

          await photo.update((p) => {
            p.syncStatus = 'error';
            p.syncError = errorMessage;
          });
        }
      }
    } catch (error) {
      result.errors.push('Failed to fetch pending photos');
    }

    return result;
  }

  private async pullUpdates(): Promise<void> {
    try {
      // Get last sync timestamp
      const lastSync = await database.localStorage.get('last_pull_sync');
      const lastSyncDate = lastSync ? new Date(lastSync as string) : new Date(0);

      // Fetch updates from server
      const response = await api.get('/sync/updates', {
        params: { since: lastSyncDate.toISOString() },
      });

      const { workOrders, comments, deletedIds } = response;

      // Apply updates to local database
      await database.write(async () => {
        // Update work orders
        for (const serverWorkOrder of workOrders || []) {
          const localWorkOrder = await database
            .get<WorkOrder>('work_orders')
            .find(serverWorkOrder.id)
            .catch(() => null);

          if (localWorkOrder) {
            // Last-write-wins conflict resolution
            const serverDate = new Date(serverWorkOrder.updatedAt);
            const localDate = new Date(localWorkOrder.updatedAt);

            if (serverDate > localDate) {
              await localWorkOrder.update((wo) => {
                wo.title = serverWorkOrder.title;
                wo.description = serverWorkOrder.description;
                wo.status = serverWorkOrder.status;
                wo.priority = serverWorkOrder.priority;
                wo.assignedToId = serverWorkOrder.assignedToId;
                wo.syncStatus = 'synced';
              });
            }
          } else {
            // Create new local record
            await database.get<WorkOrder>('work_orders').create((wo) => {
              wo.remoteId = serverWorkOrder.id;
              wo.workOrderNumber = serverWorkOrder.workOrderNumber;
              wo.title = serverWorkOrder.title;
              wo.description = serverWorkOrder.description;
              wo.status = serverWorkOrder.status;
              wo.priority = serverWorkOrder.priority;
              wo.facilityId = serverWorkOrder.facilityId;
              wo.assignedToId = serverWorkOrder.assignedToId;
              wo.syncStatus = 'synced';
              wo.createdAt = new Date(serverWorkOrder.createdAt);
              wo.updatedAt = new Date(serverWorkOrder.updatedAt);
            });
          }
        }

        // Handle deletions
        for (const deletedId of deletedIds || []) {
          const localRecord = await database
            .get<WorkOrder>('work_orders')
            .find(deletedId)
            .catch(() => null);

          if (localRecord) {
            await localRecord.destroyPermanently();
          }
        }
      });

      // Update last sync timestamp
      await database.localStorage.set('last_pull_sync', new Date().toISOString());
    } catch (error) {
      console.error('Pull updates failed:', error);
    }
  }

  private async getPendingCount(): Promise<number> {
    try {
      const pendingWorkOrders = await database
        .get<WorkOrder>('work_orders')
        .query(Q.where('sync_status', 'pending'))
        .fetchCount();

      const pendingComments = await database
        .get<Comment>('comments')
        .query(Q.where('sync_status', 'pending'))
        .fetchCount();

      const pendingPhotos = await database
        .get<Photo>('photos')
        .query(Q.where('sync_status', 'pending'))
        .fetchCount();

      return pendingWorkOrders + pendingComments + pendingPhotos;
    } catch {
      return 0;
    }
  }

  onSyncStatus(callback: (status: SyncStatus) => void): () => void {
    this.syncListeners.push(callback);
    return () => {
      this.syncListeners = this.syncListeners.filter((cb) => cb !== callback);
    };
  }

  private notifyListeners(status: SyncStatus): void {
    this.syncListeners.forEach((callback) => callback(status));
  }

  isNetworkAvailable(): boolean {
    return this.isOnline;
  }
}

// Import Q for WatermelonDB queries
import { Q } from '@nozbe/watermelondb';

export const syncService = new SyncService();
export type { SyncStatus, SyncResult };
