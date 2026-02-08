const { contextBridge, ipcRenderer } = require('electron');

// Expose protected methods for renderer process
contextBridge.exposeInMainWorld('electronAPI', {
    // ============================================
    // Database CRUD operations (SQLite)
    // ============================================
    db: {
        query: (sql, params) => ipcRenderer.invoke('db:query', sql, params),
        execute: (sql, params) => ipcRenderer.invoke('db:execute', sql, params),
        getAll: (table, where, options) => ipcRenderer.invoke('db:getAll', table, where, options),
        getById: (table, id) => ipcRenderer.invoke('db:getById', table, id),
        insert: (table, data) => ipcRenderer.invoke('db:insert', table, data),
        update: (table, id, data) => ipcRenderer.invoke('db:update', table, id, data),
        delete: (table, id) => ipcRenderer.invoke('db:delete', table, id),
        count: (table, where) => ipcRenderer.invoke('db:count', table, where)
    },

    // ============================================
    // Sync operations
    // ============================================
    sync: {
        getMeta: (key) => ipcRenderer.invoke('sync:getMeta', key),
        setMeta: (key, value) => ipcRenderer.invoke('sync:setMeta', key, value),
        addToQueue: (entityType, entityId, action, payload) =>
            ipcRenderer.invoke('sync:addToQueue', entityType, entityId, action, payload),
        getPending: () => ipcRenderer.invoke('sync:getPending'),
        markDone: (id) => ipcRenderer.invoke('sync:markDone', id),
        markFailed: (id) => ipcRenderer.invoke('sync:markFailed', id),
        clearCompleted: () => ipcRenderer.invoke('sync:clearCompleted'),
        bulkImport: (table, rows) => ipcRenderer.invoke('sync:bulkImport', table, rows),
        clearTable: (table) => ipcRenderer.invoke('sync:clearTable', table)
    },

    // ============================================
    // App info & utilities
    // ============================================
    getAppInfo: () => ipcRenderer.invoke('app:info'),
    isOnline: () => ipcRenderer.invoke('app:isOnline'),
    generateId: () => ipcRenderer.invoke('app:generateId'),

    // ============================================
    // Network status event listener
    // ============================================
    onNetworkStatusChanged: (callback) => {
        ipcRenderer.on('network:statusChanged', (event, isOnline) => callback(isOnline));
    },
    removeNetworkListener: () => {
        ipcRenderer.removeAllListeners('network:statusChanged');
    },

    // Platform info
    platform: process.platform,

    // Check if running in Electron
    isElectron: true
});
