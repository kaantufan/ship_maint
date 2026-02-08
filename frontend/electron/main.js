const { app, BrowserWindow, ipcMain, net } = require('electron');
const path = require('path');
const {
    initDatabase,
    closeDatabase,
    getAll,
    getById,
    insert,
    update,
    remove,
    count,
    rawQuery,
    rawExecute,
    getSyncMeta,
    setSyncMeta,
    addToSyncQueue,
    getPendingSyncItems,
    markSyncItemDone,
    markSyncItemFailed,
    clearCompletedSyncItems,
    bulkImport,
    clearTable,
    generateId
} = require('./database');

let mainWindow;

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1400,
        height: 900,
        minWidth: 1024,
        minHeight: 768,
        title: 'Ship Maintenance System',
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            preload: path.join(__dirname, 'preload.js')
        },
        icon: path.join(__dirname, '../public/icon.png'),
        show: false,
        backgroundColor: '#f9fafb'
    });

    // Load the app
    if (isDev) {
        mainWindow.loadURL('http://localhost:5173');
        mainWindow.webContents.openDevTools();
    } else {
        mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
    }

    // Show window when ready
    mainWindow.once('ready-to-show', () => {
        mainWindow.show();
    });

    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}

// ============================================
// APP LIFECYCLE
// ============================================

app.whenReady().then(() => {
    // Initialize SQLite database
    initDatabase();

    createWindow();
    setupNetworkListeners();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow();
        }
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

app.on('before-quit', () => {
    closeDatabase();
});

// ============================================
// IPC HANDLERS - Database CRUD
// ============================================

// Generic query
ipcMain.handle('db:query', async (event, sql, params) => {
    try {
        return { success: true, data: rawQuery(sql, params || []) };
    } catch (error) {
        console.error('db:query error:', error.message);
        return { success: false, error: error.message };
    }
});

// Generic execute
ipcMain.handle('db:execute', async (event, sql, params) => {
    try {
        const result = rawExecute(sql, params || []);
        return { success: true, data: result };
    } catch (error) {
        console.error('db:execute error:', error.message);
        return { success: false, error: error.message };
    }
});

// Get all records from a table
ipcMain.handle('db:getAll', async (event, table, where, options) => {
    try {
        const data = getAll(table, where || {}, options || {});
        return { success: true, data };
    } catch (error) {
        console.error('db:getAll error:', error.message);
        return { success: false, error: error.message };
    }
});

// Get single record by ID
ipcMain.handle('db:getById', async (event, table, id) => {
    try {
        const data = getById(table, id);
        return { success: true, data };
    } catch (error) {
        console.error('db:getById error:', error.message);
        return { success: false, error: error.message };
    }
});

// Insert record
ipcMain.handle('db:insert', async (event, table, data) => {
    try {
        const result = insert(table, data);
        return { success: true, data: result };
    } catch (error) {
        console.error('db:insert error:', error.message);
        return { success: false, error: error.message };
    }
});

// Update record
ipcMain.handle('db:update', async (event, table, id, data) => {
    try {
        const result = update(table, id, data);
        return { success: true, data: result };
    } catch (error) {
        console.error('db:update error:', error.message);
        return { success: false, error: error.message };
    }
});

// Delete record
ipcMain.handle('db:delete', async (event, table, id) => {
    try {
        remove(table, id);
        return { success: true };
    } catch (error) {
        console.error('db:delete error:', error.message);
        return { success: false, error: error.message };
    }
});

// Count records
ipcMain.handle('db:count', async (event, table, where) => {
    try {
        const result = count(table, where || {});
        return { success: true, data: result };
    } catch (error) {
        console.error('db:count error:', error.message);
        return { success: false, error: error.message };
    }
});

// ============================================
// IPC HANDLERS - Sync
// ============================================

ipcMain.handle('sync:getMeta', async (event, key) => {
    try {
        return { success: true, data: getSyncMeta(key) };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('sync:setMeta', async (event, key, value) => {
    try {
        setSyncMeta(key, value);
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('sync:addToQueue', async (event, entityType, entityId, action, payload) => {
    try {
        addToSyncQueue(entityType, entityId, action, payload);
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('sync:getPending', async () => {
    try {
        const items = getPendingSyncItems();
        return { success: true, data: items };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('sync:markDone', async (event, id) => {
    try {
        markSyncItemDone(id);
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('sync:markFailed', async (event, id) => {
    try {
        markSyncItemFailed(id);
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('sync:clearCompleted', async () => {
    try {
        clearCompletedSyncItems();
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

// Bulk import data from server
ipcMain.handle('sync:bulkImport', async (event, table, rows) => {
    try {
        bulkImport(table, rows);
        return { success: true };
    } catch (error) {
        console.error('sync:bulkImport error:', error.message);
        return { success: false, error: error.message };
    }
});

ipcMain.handle('sync:clearTable', async (event, table) => {
    try {
        clearTable(table);
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

// ============================================
// IPC HANDLERS - Network & App
// ============================================

ipcMain.handle('app:info', () => {
    return {
        version: app.getVersion(),
        platform: process.platform,
        isPackaged: app.isPackaged,
        userDataPath: app.getPath('userData')
    };
});

ipcMain.handle('app:isOnline', () => {
    return net.isOnline();
});

ipcMain.handle('app:generateId', () => {
    return generateId();
});

// Notify renderer of connectivity changes
function setupNetworkListeners() {
    let lastOnlineStatus = net.isOnline();

    setInterval(() => {
        const currentStatus = net.isOnline();
        if (currentStatus !== lastOnlineStatus) {
            lastOnlineStatus = currentStatus;
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('network:statusChanged', currentStatus);
            }
        }
    }, 5000);
}
