const Database = require('better-sqlite3');
const path = require('path');
const { app } = require('electron');
const { v4: uuidv4 } = require('uuid');

let db = null;

/**
 * Initialize SQLite database
 * Creates tables mirroring the PostgreSQL schema for offline usage
 */
function initDatabase() {
    const dbPath = path.join(app.getPath('userData'), 'ship-maintenance.db');
    console.log('📦 SQLite database path:', dbPath);

    db = new Database(dbPath);

    // Enable WAL mode for better performance
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');

    // Create tables
    createTables();

    console.log('✅ SQLite database initialized');
    return db;
}

function createTables() {
    db.exec(`
        -- ============================================
        -- META / SYNC TRACKING
        -- ============================================
        CREATE TABLE IF NOT EXISTS sync_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        -- ============================================
        -- COMPANY
        -- ============================================
        CREATE TABLE IF NOT EXISTS companies (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            isActive INTEGER DEFAULT 1,
            createdAt TEXT NOT NULL DEFAULT (datetime('now')),
            updatedAt TEXT NOT NULL DEFAULT (datetime('now'))
        );

        -- ============================================
        -- USERS
        -- ============================================
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            email TEXT UNIQUE NOT NULL,
            passwordHash TEXT NOT NULL DEFAULT '',
            name TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'PERSONNEL',
            rank TEXT,
            isActive INTEGER DEFAULT 1,
            companyId TEXT NOT NULL,
            createdAt TEXT NOT NULL DEFAULT (datetime('now')),
            updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (companyId) REFERENCES companies(id)
        );

        -- ============================================
        -- VESSELS
        -- ============================================
        CREATE TABLE IF NOT EXISTS vessels (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            imoNumber TEXT UNIQUE NOT NULL,
            flag TEXT,
            vesselType TEXT,
            isActive INTEGER DEFAULT 1,
            companyId TEXT NOT NULL,
            createdAt TEXT NOT NULL DEFAULT (datetime('now')),
            updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (companyId) REFERENCES companies(id)
        );

        -- ============================================
        -- VESSEL ASSIGNMENTS
        -- ============================================
        CREATE TABLE IF NOT EXISTS vessel_assignments (
            id TEXT PRIMARY KEY,
            userId TEXT NOT NULL,
            vesselId TEXT NOT NULL,
            createdAt TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (vesselId) REFERENCES vessels(id) ON DELETE CASCADE,
            UNIQUE(userId, vesselId)
        );

        -- ============================================
        -- SYSTEMS
        -- ============================================
        CREATE TABLE IF NOT EXISTS systems (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT,
            vesselId TEXT NOT NULL,
            createdAt TEXT NOT NULL DEFAULT (datetime('now')),
            updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (vesselId) REFERENCES vessels(id) ON DELETE CASCADE
        );

        -- ============================================
        -- MACHINES
        -- ============================================
        CREATE TABLE IF NOT EXISTS machines (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            manufacturer TEXT,
            model TEXT,
            serialNumber TEXT,
            description TEXT,
            systemId TEXT NOT NULL,
            createdAt TEXT NOT NULL DEFAULT (datetime('now')),
            updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (systemId) REFERENCES systems(id) ON DELETE CASCADE
        );

        -- ============================================
        -- PARTS
        -- ============================================
        CREATE TABLE IF NOT EXISTS parts (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            partNumber TEXT,
            description TEXT,
            criticality TEXT DEFAULT 'MEDIUM',
            maintenanceIntervalDays INTEGER DEFAULT 90,
            warningDaysBefore INTEGER DEFAULT 7,
            lastMaintenanceDate TEXT,
            nextMaintenanceDate TEXT,
            machineId TEXT NOT NULL,
            createdAt TEXT NOT NULL DEFAULT (datetime('now')),
            updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (machineId) REFERENCES machines(id) ON DELETE CASCADE
        );

        -- ============================================
        -- PART ASSIGNMENTS
        -- ============================================
        CREATE TABLE IF NOT EXISTS part_assignments (
            id TEXT PRIMARY KEY,
            userId TEXT NOT NULL,
            partId TEXT NOT NULL,
            createdAt TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (partId) REFERENCES parts(id) ON DELETE CASCADE,
            UNIQUE(userId, partId)
        );

        -- ============================================
        -- MAINTENANCE RECORDS
        -- ============================================
        CREATE TABLE IF NOT EXISTS maintenance_records (
            id TEXT PRIMARY KEY,
            performedDate TEXT NOT NULL,
            performedTime TEXT,
            workDescription TEXT NOT NULL,
            notes TEXT,
            status TEXT DEFAULT 'PENDING',
            reviewComment TEXT,
            partId TEXT NOT NULL,
            performedById TEXT NOT NULL,
            approvedById TEXT,
            approvedAt TEXT,
            createdAt TEXT NOT NULL DEFAULT (datetime('now')),
            updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
            -- Sync tracking fields
            syncStatus TEXT DEFAULT 'PENDING',
            syncedAt TEXT,
            localVersion INTEGER DEFAULT 1,
            FOREIGN KEY (partId) REFERENCES parts(id) ON DELETE CASCADE,
            FOREIGN KEY (performedById) REFERENCES users(id),
            FOREIGN KEY (approvedById) REFERENCES users(id)
        );

        -- ============================================
        -- DOCUMENTS
        -- ============================================
        CREATE TABLE IF NOT EXISTS documents (
            id TEXT PRIMARY KEY,
            fileName TEXT NOT NULL,
            filePath TEXT NOT NULL,
            fileType TEXT NOT NULL,
            fileSize INTEGER NOT NULL,
            maintenanceRecordId TEXT NOT NULL,
            createdAt TEXT NOT NULL DEFAULT (datetime('now')),
            syncStatus TEXT DEFAULT 'PENDING',
            FOREIGN KEY (maintenanceRecordId) REFERENCES maintenance_records(id) ON DELETE CASCADE
        );

        -- ============================================
        -- PHOTOS
        -- ============================================
        CREATE TABLE IF NOT EXISTS photos (
            id TEXT PRIMARY KEY,
            fileName TEXT NOT NULL,
            filePath TEXT NOT NULL,
            caption TEXT,
            maintenanceRecordId TEXT NOT NULL,
            createdAt TEXT NOT NULL DEFAULT (datetime('now')),
            syncStatus TEXT DEFAULT 'PENDING',
            FOREIGN KEY (maintenanceRecordId) REFERENCES maintenance_records(id) ON DELETE CASCADE
        );

        -- ============================================
        -- ACTIVITY LOGS (local cache)
        -- ============================================
        CREATE TABLE IF NOT EXISTS activity_logs (
            id TEXT PRIMARY KEY,
            action TEXT NOT NULL,
            entityType TEXT NOT NULL,
            entityId TEXT,
            description TEXT NOT NULL,
            metadata TEXT,
            userId TEXT NOT NULL,
            createdAt TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (userId) REFERENCES users(id)
        );

        -- ============================================
        -- PENDING SYNC QUEUE
        -- ============================================
        CREATE TABLE IF NOT EXISTS sync_queue (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entityType TEXT NOT NULL,
            entityId TEXT NOT NULL,
            action TEXT NOT NULL,
            payload TEXT NOT NULL,
            retryCount INTEGER DEFAULT 0,
            createdAt TEXT NOT NULL DEFAULT (datetime('now')),
            status TEXT DEFAULT 'PENDING'
        );

        -- ============================================
        -- INDEXES
        -- ============================================
        CREATE INDEX IF NOT EXISTS idx_vessels_companyId ON vessels(companyId);
        CREATE INDEX IF NOT EXISTS idx_systems_vesselId ON systems(vesselId);
        CREATE INDEX IF NOT EXISTS idx_machines_systemId ON machines(systemId);
        CREATE INDEX IF NOT EXISTS idx_parts_machineId ON parts(machineId);
        CREATE INDEX IF NOT EXISTS idx_parts_nextMaintenance ON parts(nextMaintenanceDate);
        CREATE INDEX IF NOT EXISTS idx_maintenance_partId ON maintenance_records(partId);
        CREATE INDEX IF NOT EXISTS idx_maintenance_status ON maintenance_records(status);
        CREATE INDEX IF NOT EXISTS idx_maintenance_syncStatus ON maintenance_records(syncStatus);
        CREATE INDEX IF NOT EXISTS idx_sync_queue_status ON sync_queue(status);
    `);
}

// ============================================
// GENERIC CRUD HELPERS
// ============================================

function getAll(table, where = {}, options = {}) {
    let sql = `SELECT * FROM ${table}`;
    const params = [];
    const conditions = [];

    for (const [key, value] of Object.entries(where)) {
        if (value !== undefined && value !== null && value !== '') {
            conditions.push(`${key} = ?`);
            params.push(value);
        }
    }

    if (conditions.length > 0) {
        sql += ' WHERE ' + conditions.join(' AND ');
    }

    if (options.orderBy) {
        sql += ` ORDER BY ${options.orderBy}`;
    }

    if (options.limit) {
        sql += ` LIMIT ${options.limit}`;
        if (options.offset) {
            sql += ` OFFSET ${options.offset}`;
        }
    }

    return db.prepare(sql).all(...params);
}

function getById(table, id) {
    return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
}

function insert(table, data) {
    if (!data.id) data.id = uuidv4();
    const now = new Date().toISOString();
    if (!data.createdAt) data.createdAt = now;
    if (!data.updatedAt) data.updatedAt = now;

    const keys = Object.keys(data);
    const placeholders = keys.map(() => '?').join(', ');
    const sql = `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${placeholders})`;

    db.prepare(sql).run(...Object.values(data));
    return data;
}

function update(table, id, data) {
    data.updatedAt = new Date().toISOString();
    const sets = Object.keys(data).map(k => `${k} = ?`).join(', ');
    const sql = `UPDATE ${table} SET ${sets} WHERE id = ?`;
    db.prepare(sql).run(...Object.values(data), id);
    return getById(table, id);
}

function remove(table, id) {
    db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
}

function count(table, where = {}) {
    let sql = `SELECT COUNT(*) as count FROM ${table}`;
    const params = [];
    const conditions = [];

    for (const [key, value] of Object.entries(where)) {
        if (value !== undefined && value !== null && value !== '') {
            conditions.push(`${key} = ?`);
            params.push(value);
        }
    }

    if (conditions.length > 0) {
        sql += ' WHERE ' + conditions.join(' AND ');
    }

    return db.prepare(sql).get(...params).count;
}

function rawQuery(sql, params = []) {
    return db.prepare(sql).all(...params);
}

function rawExecute(sql, params = []) {
    return db.prepare(sql).run(...params);
}

// ============================================
// SYNC HELPERS
// ============================================

function getSyncMeta(key) {
    const row = db.prepare('SELECT value FROM sync_meta WHERE key = ?').get(key);
    return row ? row.value : null;
}

function setSyncMeta(key, value) {
    db.prepare('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)').run(key, value);
}

function addToSyncQueue(entityType, entityId, action, payload) {
    db.prepare(
        'INSERT INTO sync_queue (entityType, entityId, action, payload) VALUES (?, ?, ?, ?)'
    ).run(entityType, entityId, action, JSON.stringify(payload));
}

function getPendingSyncItems() {
    return db.prepare(
        "SELECT * FROM sync_queue WHERE status = 'PENDING' ORDER BY createdAt ASC"
    ).all();
}

function markSyncItemDone(id) {
    db.prepare("UPDATE sync_queue SET status = 'DONE' WHERE id = ?").run(id);
}

function markSyncItemFailed(id) {
    db.prepare(
        "UPDATE sync_queue SET retryCount = retryCount + 1, status = CASE WHEN retryCount >= 5 THEN 'FAILED' ELSE 'PENDING' END WHERE id = ?"
    ).run(id);
}

function clearCompletedSyncItems() {
    db.prepare("DELETE FROM sync_queue WHERE status = 'DONE'").run();
}

// ============================================
// BULK DATA IMPORT (for initial sync)
// ============================================

function bulkImport(table, rows) {
    if (!rows || rows.length === 0) return;

    const keys = Object.keys(rows[0]);
    const placeholders = keys.map(() => '?').join(', ');
    const sql = `INSERT OR REPLACE INTO ${table} (${keys.join(', ')}) VALUES (${placeholders})`;

    const insertStmt = db.prepare(sql);
    const transaction = db.transaction((items) => {
        for (const item of items) {
            insertStmt.run(...keys.map(k => item[k] ?? null));
        }
    });

    transaction(rows);
}

function clearTable(table) {
    db.execute(`DELETE FROM ${table}`);
}

function getDatabase() {
    return db;
}

function closeDatabase() {
    if (db) {
        db.close();
        db = null;
        console.log('📦 SQLite database closed');
    }
}

module.exports = {
    initDatabase,
    getDatabase,
    closeDatabase,
    // CRUD
    getAll,
    getById,
    insert,
    update,
    remove,
    count,
    rawQuery,
    rawExecute,
    // Sync
    getSyncMeta,
    setSyncMeta,
    addToSyncQueue,
    getPendingSyncItems,
    markSyncItemDone,
    markSyncItemFailed,
    clearCompletedSyncItems,
    // Bulk
    bulkImport,
    clearTable,
    // UUID
    generateId: uuidv4
};
