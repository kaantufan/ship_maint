/**
 * Sync Engine
 * Handles bi-directional sync between local SQLite and remote PostgreSQL server.
 * 
 * Flow:
 * 1. On app start (if online) → pull full data from server
 * 2. On reconnect → push pending local changes, then pull updates
 * 3. While online → operations go to server first, then cache locally
 * 4. While offline → operations go to SQLite + sync queue
 */

import axios from 'axios';

const API_BASE = 'http://localhost:3001/api';

const electron = () => window.electronAPI;

export type SyncState = 'idle' | 'syncing' | 'error' | 'offline';

type SyncListener = (state: SyncState, message?: string) => void;

class SyncEngine {
    private listeners: SyncListener[] = [];
    private state: SyncState = 'idle';
    private syncInterval: ReturnType<typeof setInterval> | null = null;
    private isSyncing = false;

    // ============================================
    // STATE MANAGEMENT
    // ============================================

    getState(): SyncState {
        return this.state;
    }

    subscribe(listener: SyncListener): () => void {
        this.listeners.push(listener);
        return () => {
            this.listeners = this.listeners.filter(l => l !== listener);
        };
    }

    private setState(state: SyncState, message?: string) {
        this.state = state;
        this.listeners.forEach(l => l(state, message));
    }

    // ============================================
    // INITIALIZATION
    // ============================================

    async initialize() {
        if (!electron()) return;

        // Listen for network status changes from Electron
        electron()!.onNetworkStatusChanged(async (isOnline) => {
            if (isOnline) {
                console.log('🌐 Network restored - starting sync...');
                await this.fullSync();
            } else {
                console.log('📴 Network lost - switching to offline mode');
                this.setState('offline');
            }
        });

        // Check initial online status
        const isOnline = await electron()!.isOnline();
        if (isOnline) {
            // Do initial sync
            await this.fullSync();
        } else {
            this.setState('offline');
        }

        // Set up periodic sync (every 5 minutes while online)
        this.syncInterval = setInterval(async () => {
            const online = await electron()!.isOnline();
            if (online && !this.isSyncing) {
                await this.incrementalSync();
            }
        }, 5 * 60 * 1000);
    }

    destroy() {
        if (this.syncInterval) {
            clearInterval(this.syncInterval);
            this.syncInterval = null;
        }
        electron()?.removeNetworkListener();
    }

    // ============================================
    // SYNC OPERATIONS
    // ============================================

    /**
     * Full sync: push pending changes, then pull all data from server
     */
    async fullSync(): Promise<boolean> {
        if (this.isSyncing) return false;
        this.isSyncing = true;
        this.setState('syncing', 'Full sync in progress...');

        try {
            const token = localStorage.getItem('token');
            if (!token) {
                this.setState('idle');
                this.isSyncing = false;
                return false;
            }

            // Step 1: Push pending local changes
            await this.pushPendingChanges(token);

            // Step 2: Pull all data from server
            await this.pullFromServer(token);

            this.setState('idle', 'Sync completed');
            this.isSyncing = false;
            return true;
        } catch (error: any) {
            console.error('Full sync failed:', error.message);
            this.setState('error', `Sync failed: ${error.message}`);
            this.isSyncing = false;
            return false;
        }
    }

    /**
     * Incremental sync: push pending changes, then pull only updates since last sync
     */
    async incrementalSync(): Promise<boolean> {
        if (this.isSyncing) return false;
        this.isSyncing = true;

        try {
            const token = localStorage.getItem('token');
            if (!token) {
                this.isSyncing = false;
                return false;
            }

            // Push pending
            await this.pushPendingChanges(token);

            // Pull incremental
            const lastSync = await electron()!.sync.getMeta('lastSyncTimestamp');
            if (lastSync.data) {
                await this.pullFromServer(token, lastSync.data);
            }

            this.isSyncing = false;
            return true;
        } catch (error: any) {
            console.error('Incremental sync failed:', error.message);
            this.isSyncing = false;
            return false;
        }
    }

    /**
     * Push all pending local changes to the server
     */
    private async pushPendingChanges(token: string) {
        const pending = await electron()!.sync.getPending();
        if (!pending.data || pending.data.length === 0) return;

        console.log(`📤 Pushing ${pending.data.length} pending changes...`);

        // Group by entity type
        const maintenanceRecords = pending.data
            .filter(item => item.entityType === 'maintenance' && item.action === 'CREATE')
            .map(item => ({
                ...JSON.parse(item.payload),
                _syncQueueId: item.id
            }));

        if (maintenanceRecords.length > 0) {
            try {
                const response = await axios.post(`${API_BASE}/sync/push`, {
                    maintenanceRecords: maintenanceRecords.map(({ _syncQueueId, ...rest }: any) => rest)
                }, {
                    headers: { Authorization: `Bearer ${token}` }
                });

                if (response.data.success) {
                    // Mark successfully synced items
                    for (const record of maintenanceRecords) {
                        await electron()!.sync.markDone(record._syncQueueId);

                        // Update local record sync status
                        await electron()!.db.update('maintenance_records', record.id, {
                            syncStatus: 'SYNCED',
                            syncedAt: new Date().toISOString()
                        });
                    }
                }
            } catch (error: any) {
                console.error('Push maintenance records failed:', error.message);
                // Mark items as failed for retry
                for (const record of maintenanceRecords) {
                    await electron()!.sync.markFailed(record._syncQueueId);
                }
            }
        }

        // Handle other entity types (UPDATE, DELETE) individually
        const otherItems = pending.data.filter(
            item => !(item.entityType === 'maintenance' && item.action === 'CREATE')
        );

        for (const item of otherItems) {
            try {
                const payload = JSON.parse(item.payload);

                switch (item.action) {
                    case 'CREATE':
                        await axios.post(`${API_BASE}/${this.getApiPath(item.entityType)}`, payload, {
                            headers: { Authorization: `Bearer ${token}` }
                        });
                        break;
                    case 'UPDATE':
                        await axios.put(`${API_BASE}/${this.getApiPath(item.entityType)}/${item.entityId}`, payload, {
                            headers: { Authorization: `Bearer ${token}` }
                        });
                        break;
                    case 'DELETE':
                        await axios.delete(`${API_BASE}/${this.getApiPath(item.entityType)}/${item.entityId}`, {
                            headers: { Authorization: `Bearer ${token}` }
                        });
                        break;
                }

                await electron()!.sync.markDone(item.id);
            } catch (error: any) {
                console.error(`Push ${item.entityType} ${item.action} failed:`, error.message);
                await electron()!.sync.markFailed(item.id);
            }
        }

        // Clean up completed items
        await electron()!.sync.clearCompleted();
    }

    /**
     * Pull data from server and store in SQLite
     */
    private async pullFromServer(token: string, since?: string) {
        const params = since ? `?since=${encodeURIComponent(since)}` : '';
        console.log(`📥 Pulling data from server${since ? ' (incremental)' : ' (full)'}...`);

        const response = await axios.get(`${API_BASE}/sync/pull${params}`, {
            headers: { Authorization: `Bearer ${token}` }
        });

        if (!response.data.success) {
            throw new Error('Server returned error on pull');
        }

        const data = response.data.data;

        // If full sync, clear tables first (in reverse dependency order)
        if (!since) {
            const tablesToClear = [
                'activity_logs', 'photos', 'documents', 'maintenance_records',
                'part_assignments', 'vessel_assignments',
                'parts', 'machines', 'systems', 'vessels', 'users', 'companies'
            ];
            for (const table of tablesToClear) {
                try {
                    await electron()!.db.execute(`DELETE FROM ${table}`, []);
                } catch (e) {
                    // Table might not exist or have data, continue
                }
            }
        }

        // Import data in dependency order
        if (data.company) {
            await electron()!.sync.bulkImport('companies', [{
                id: data.company.id,
                name: data.company.name,
                isActive: data.company.isActive ? 1 : 0,
                createdAt: data.company.createdAt,
                updatedAt: data.company.updatedAt
            }]);
        }

        if (data.users?.length > 0) {
            await electron()!.sync.bulkImport('users', data.users.map((u: any) => ({
                id: u.id,
                email: u.email,
                passwordHash: '',
                name: u.name,
                role: u.role,
                rank: u.rank || null,
                isActive: u.isActive ? 1 : 0,
                companyId: u.companyId,
                createdAt: u.createdAt,
                updatedAt: u.updatedAt
            })));
        }

        if (data.vessels?.length > 0) {
            await electron()!.sync.bulkImport('vessels', data.vessels.map((v: any) => ({
                id: v.id,
                name: v.name,
                imoNumber: v.imoNumber,
                flag: v.flag || null,
                vesselType: v.vesselType || null,
                isActive: v.isActive ? 1 : 0,
                companyId: v.companyId,
                createdAt: v.createdAt,
                updatedAt: v.updatedAt
            })));
        }

        if (data.vesselAssignments?.length > 0) {
            await electron()!.sync.bulkImport('vessel_assignments', data.vesselAssignments.map((va: any) => ({
                id: va.id,
                userId: va.userId,
                vesselId: va.vesselId,
                createdAt: va.createdAt
            })));
        }

        if (data.systems?.length > 0) {
            await electron()!.sync.bulkImport('systems', data.systems.map((s: any) => ({
                id: s.id,
                name: s.name,
                description: s.description || null,
                vesselId: s.vesselId,
                createdAt: s.createdAt,
                updatedAt: s.updatedAt
            })));
        }

        if (data.machines?.length > 0) {
            await electron()!.sync.bulkImport('machines', data.machines.map((m: any) => ({
                id: m.id,
                name: m.name,
                manufacturer: m.manufacturer || null,
                model: m.model || null,
                serialNumber: m.serialNumber || null,
                description: m.description || null,
                systemId: m.systemId,
                createdAt: m.createdAt,
                updatedAt: m.updatedAt
            })));
        }

        if (data.parts?.length > 0) {
            await electron()!.sync.bulkImport('parts', data.parts.map((p: any) => ({
                id: p.id,
                name: p.name,
                partNumber: p.partNumber || null,
                description: p.description || null,
                criticality: p.criticality || 'MEDIUM',
                maintenanceIntervalDays: p.maintenanceIntervalDays || 90,
                warningDaysBefore: p.warningDaysBefore || 7,
                lastMaintenanceDate: p.lastMaintenanceDate || null,
                nextMaintenanceDate: p.nextMaintenanceDate || null,
                machineId: p.machineId,
                createdAt: p.createdAt,
                updatedAt: p.updatedAt
            })));
        }

        if (data.partAssignments?.length > 0) {
            await electron()!.sync.bulkImport('part_assignments', data.partAssignments.map((pa: any) => ({
                id: pa.id,
                userId: pa.userId,
                partId: pa.partId,
                createdAt: pa.createdAt
            })));
        }

        if (data.maintenanceRecords?.length > 0) {
            await electron()!.sync.bulkImport('maintenance_records', data.maintenanceRecords.map((mr: any) => ({
                id: mr.id,
                performedDate: mr.performedDate,
                performedTime: mr.performedTime || null,
                workDescription: mr.workDescription,
                notes: mr.notes || null,
                status: mr.status,
                reviewComment: mr.reviewComment || null,
                partId: mr.partId,
                performedById: mr.performedById,
                approvedById: mr.approvedById || null,
                approvedAt: mr.approvedAt || null,
                createdAt: mr.createdAt,
                updatedAt: mr.updatedAt,
                syncStatus: 'SYNCED',
                syncedAt: new Date().toISOString(),
                localVersion: 1
            })));

            // Import related documents and photos
            for (const mr of data.maintenanceRecords) {
                if (mr.documents?.length > 0) {
                    await electron()!.sync.bulkImport('documents', mr.documents.map((d: any) => ({
                        id: d.id,
                        fileName: d.fileName,
                        filePath: d.filePath,
                        fileType: d.fileType,
                        fileSize: d.fileSize,
                        maintenanceRecordId: d.maintenanceRecordId,
                        createdAt: d.createdAt,
                        syncStatus: 'SYNCED'
                    })));
                }
                if (mr.photos?.length > 0) {
                    await electron()!.sync.bulkImport('photos', mr.photos.map((p: any) => ({
                        id: p.id,
                        fileName: p.fileName,
                        filePath: p.filePath,
                        caption: p.caption || null,
                        maintenanceRecordId: p.maintenanceRecordId,
                        createdAt: p.createdAt,
                        syncStatus: 'SYNCED'
                    })));
                }
            }
        }

        // Save sync timestamp
        await electron()!.sync.setMeta('lastSyncTimestamp', data.syncTimestamp);
        await electron()!.sync.setMeta('lastFullSync', new Date().toISOString());

        console.log('✅ Pull sync completed');
    }

    /**
     * Get the API path for an entity type
     */
    private getApiPath(entityType: string): string {
        const map: Record<string, string> = {
            vessel: 'vessels',
            system: 'systems',
            machine: 'machines',
            part: 'parts',
            maintenance: 'maintenance'
        };
        return map[entityType] || entityType;
    }

    /**
     * Get pending sync count for UI display
     */
    async getPendingCount(): Promise<number> {
        if (!electron()) return 0;
        const result = await electron()!.sync.getPending();
        return result.data?.length || 0;
    }
}

// Singleton export
export const syncEngine = new SyncEngine();
