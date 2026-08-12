/**
 * Offline Data Service
 * Provides the same API interface as the online API but reads/writes to local SQLite.
 * Only available when running inside Electron.
 */

/**
 * The legacy Electron bridge is intentionally unavailable in this release.
 * Cached reads are served by the browser/query cache; no local database is
 * trusted for mutations until the bridge source and principal binding live in
 * this repository and pass an independent security review.
 */
export function assertElectronOfflineUnavailable(): never {
    throw new Error('OFFLINE_ADAPTER_DISABLED');
}

const electron = () => typeof window !== 'undefined' ? window.electronAPI : undefined;
const isElectron = () => false;

/**
 * Returns the electronAPI or throws a descriptive error if not available.
 * Use this instead of electron()! to get a clear error message.
 */
function requireElectron(): ElectronAPI {
    // Keep the bridge lookup above for backwards-compatible tree-shaking and
    // diagnostics, but never let a page-controlled bridge authorize access.
    void electron();
    return assertElectronOfflineUnavailable();
}

// Safe browser-only read/draft helpers. They are deliberately separate from
// the retired Electron adapter below: snapshots/drafts never become an API
// queue and are validated/scoped by their own stores.
export {
    clearExpiredReadSnapshots,
    clearReadSnapshots,
    loadReadSnapshot,
    readReadSnapshot,
    saveReadSnapshot,
    writeReadSnapshot,
} from '../db/readSnapshotStore';
export {
    clearExpiredLocalDrafts,
    clearLocalDraft,
    clearLocalDrafts,
    loadLocalDraft,
    saveLocalDraft,
} from '../db/localDraftStore';

/**
 * Safely parse auth data from localStorage.
 */
function getAuthData(): { state?: { user?: { id?: string; companyId?: string } } } {
    try {
        return JSON.parse(localStorage.getItem('auth-storage') || '{}');
    } catch {
        return {};
    }
}

// ============================================
// FACILITIES (formerly Vessels)
// ============================================
export const offlineFacilitiesAPI = {
    getAll: async () => {
        const e = requireElectron();
        const result = await e.db.getAll('facilities', {}, { orderBy: 'name ASC' });
        return { success: true, data: result.data || [] };
    },

    getById: async (id: string) => {
        const e = requireElectron();
        const facility = await e.db.getById('facilities', id);
        if (!facility.data) return { success: false, error: 'Facility not found' };

        // Get systems with parts (no machine layer)
        const systemsResult = await e.db.query(
            `SELECT s.* FROM systems s WHERE s.facilityId = ? ORDER BY s.name`,
            [id]
        );

        const systems = systemsResult.data || [];

        // Get parts for each system
        for (const system of systems) {
            const partsResult = await e.db.getAll('parts', { systemId: system.id });
            system.parts = partsResult.data || [];
        }

        return { success: true, data: { ...facility.data, systems } };
    },

    create: async (facility: any) => {
        const e = requireElectron();
        const id = await e.generateId();
        const data = { id, ...facility, isActive: 1 };
        await e.db.insert('facilities', data);
        await e.sync.addToQueue('facility', id, 'CREATE', data);
        return { success: true, data };
    },

    update: async (id: string, facility: any) => {
        const e = requireElectron();
        const result = await e.db.update('facilities', id, facility);
        await e.sync.addToQueue('facility', id, 'UPDATE', facility);
        return { success: true, data: result.data };
    },

    delete: async (id: string) => {
        const e = requireElectron();
        await e.db.delete('facilities', id);
        await e.sync.addToQueue('facility', id, 'DELETE', { id });
        return { success: true };
    }
};

// ============================================
// SYSTEMS
// ============================================
export const offlineSystemsAPI = {
    getAll: async (facilityId?: string) => {
        const e = requireElectron();
        const where = facilityId ? { facilityId } : {};
        const result = await e.db.getAll('systems', where, { orderBy: 'name ASC' });
        return { success: true, data: result.data || [] };
    },

    getById: async (id: string) => {
        const e = requireElectron();
        const result = await e.db.getById('systems', id);
        return { success: true, data: result.data };
    },

    create: async (system: any) => {
        const e = requireElectron();
        const id = await e.generateId();
        const data = { id, ...system };
        await e.db.insert('systems', data);
        await e.sync.addToQueue('system', id, 'CREATE', data);
        return { success: true, data };
    },

    update: async (id: string, system: any) => {
        const e = requireElectron();
        const result = await e.db.update('systems', id, system);
        await e.sync.addToQueue('system', id, 'UPDATE', system);
        return { success: true, data: result.data };
    },

    delete: async (id: string) => {
        const e = requireElectron();
        await e.db.delete('systems', id);
        await e.sync.addToQueue('system', id, 'DELETE', { id });
        return { success: true };
    }
};

// ============================================
// PARTS (directly linked to system)
// ============================================
export const offlinePartsAPI = {
    getAll: async (params?: { systemId?: string; facilityId?: string }) => {
        const e = requireElectron();
        if (params?.systemId) {
            const result = await e.db.getAll('parts', { systemId: params.systemId }, { orderBy: 'name ASC' });
            return { success: true, data: result.data || [] };
        }

        if (params?.facilityId) {
            const result = await e.db.query(
                `SELECT p.* FROM parts p
                 JOIN systems s ON s.id = p.systemId
                 WHERE s.facilityId = ?
                 ORDER BY p.name ASC`,
                [params.facilityId]
            );
            return { success: true, data: result.data || [] };
        }

        const result = await e.db.getAll('parts', {}, { orderBy: 'name ASC' });
        return { success: true, data: result.data || [] };
    },

    getById: async (id: string) => {
        const e = requireElectron();
        const result = await e.db.getById('parts', id);
        return { success: true, data: result.data };
    },

    create: async (part: any) => {
        const e = requireElectron();
        const id = await e.generateId();
        const nextMaintenance = part.maintenanceIntervalDays
            ? new Date(Date.now() + part.maintenanceIntervalDays * 86400000).toISOString()
            : null;
        const data = { id, ...part, nextMaintenanceDate: nextMaintenance };
        await e.db.insert('parts', data);
        await e.sync.addToQueue('part', id, 'CREATE', data);
        return { success: true, data };
    },

    update: async (id: string, part: any) => {
        const e = requireElectron();
        const result = await e.db.update('parts', id, part);
        await e.sync.addToQueue('part', id, 'UPDATE', part);
        return { success: true, data: result.data };
    },

    delete: async (id: string) => {
        const e = requireElectron();
        await e.db.delete('parts', id);
        await e.sync.addToQueue('part', id, 'DELETE', { id });
        return { success: true };
    }
};

// ============================================
// MAINTENANCE
// ============================================
export const offlineMaintenanceAPI = {
    getAll: async (params?: { partId?: string; facilityId?: string; status?: string; page?: number; limit?: number }) => {
        const e = requireElectron();
        const page = params?.page || 1;
        const limit = params?.limit || 20;
        const offset = (page - 1) * limit;

        let sql = `SELECT mr.*, 
                        p.name as partName, p.partNumber,
                        s.name as systemName,
                        f.name as facilityName, f.id as facilityId,
                        u.name as performedByName,
                        a.name as approvedByName
                   FROM maintenance_records mr
                   JOIN parts p ON p.id = mr.partId
                   JOIN systems s ON s.id = p.systemId
                   JOIN facilities f ON f.id = s.facilityId
                   JOIN users u ON u.id = mr.performedById
                   LEFT JOIN users a ON a.id = mr.approvedById
                   WHERE 1=1`;
        const sqlParams: any[] = [];

        if (params?.partId) {
            sql += ` AND mr.partId = ?`;
            sqlParams.push(params.partId);
        }

        if (params?.facilityId) {
            sql += ` AND f.id = ?`;
            sqlParams.push(params.facilityId);
        }

        if (params?.status && params.status !== 'OVERDUE') {
            sql += ` AND mr.status = ?`;
            sqlParams.push(params.status);
        }

        if (params?.status === 'OVERDUE') {
            sql += ` AND p.nextMaintenanceDate < datetime('now')`;
        }

        // Count total
        const countSql = sql.replace(/SELECT.*?FROM/, 'SELECT COUNT(*) as count FROM');
        const countResult = await e.db.query(countSql, sqlParams);
        const total = countResult.data?.[0]?.count || 0;

        sql += ` ORDER BY mr.performedDate DESC LIMIT ? OFFSET ?`;
        sqlParams.push(limit, offset);

        const result = await e.db.query(sql, sqlParams);

        // Transform to match online API format
        const records = (result.data || []).map((r: any) => ({
            id: r.id,
            performedDate: r.performedDate,
            performedTime: r.performedTime,
            workDescription: r.workDescription,
            notes: r.notes,
            status: r.status,
            reviewComment: r.reviewComment,
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
            syncStatus: r.syncStatus,
            part: {
                id: r.partId,
                name: r.partName,
                partNumber: r.partNumber,
                system: {
                    id: null,
                    name: r.systemName,
                    facility: { id: r.facilityId, name: r.facilityName }
                }
            },
            performedBy: { id: r.performedById, name: r.performedByName },
            approvedBy: r.approvedById ? { id: r.approvedById, name: r.approvedByName } : null,
            documents: [],
            photos: []
        }));

        return {
            success: true,
            data: records,
            pagination: { page, limit, total, pages: Math.ceil(total / limit) }
        };
    },

    getById: async (id: string) => {
        const e = requireElectron();
        const result = await e.db.getById('maintenance_records', id);
        return { success: true, data: result.data };
    },

    create: async (record: any) => {
        const e = requireElectron();
        const id = await e.generateId();
        const data = {
            id,
            ...record,
            performedDate: record.performedDate,
            status: 'PENDING',
            syncStatus: 'PENDING'
        };
        await e.db.insert('maintenance_records', data);

        // Update part's maintenance dates
        const part = await e.db.getById('parts', record.partId);
        if (part.data) {
            const nextDate = new Date(
                new Date(record.performedDate).getTime() +
                (part.data.maintenanceIntervalDays || 90) * 86400000
            ).toISOString();
            await e.db.update('parts', record.partId, {
                lastMaintenanceDate: record.performedDate,
                nextMaintenanceDate: nextDate
            });
        }

        await e.sync.addToQueue('maintenance', id, 'CREATE', data);
        return { success: true, data };
    },

    review: async (id: string, status: 'APPROVED' | 'REJECTED', reviewComment?: string) => {
        const e = requireElectron();
        const authData = getAuthData();
        const userId = authData?.state?.user?.id;

        await e.db.update('maintenance_records', id, {
            status,
            reviewComment,
            approvedById: userId,
            approvedAt: new Date().toISOString()
        });
        await e.sync.addToQueue('maintenance', id, 'UPDATE', { status, reviewComment, approvedById: userId });
        return { success: true };
    },

    delete: async (id: string) => {
        const e = requireElectron();
        await e.db.delete('maintenance_records', id);
        await e.sync.addToQueue('maintenance', id, 'DELETE', { id });
        return { success: true };
    }
};

// ============================================
// DASHBOARD
// ============================================
export const offlineDashboardAPI = {
    getStats: async () => {
        const e = requireElectron();
        const authData = getAuthData();
        const companyId = authData?.state?.user?.companyId;

        const facilities = await e.db.count('facilities', { companyId });
        const parts = await e.db.query(
            `SELECT COUNT(*) as count FROM parts p
             JOIN systems s ON s.id = p.systemId
             JOIN facilities f ON f.id = s.facilityId
             WHERE f.companyId = ?`,
            [companyId]
        );

        const pending = await e.db.count('maintenance_records', { status: 'PENDING' });

        const overdue = await e.db.query(
            `SELECT COUNT(*) as count FROM parts
             WHERE nextMaintenanceDate < datetime('now') AND nextMaintenanceDate IS NOT NULL`
        );

        return {
            success: true,
            data: {
                totalFacilities: facilities.data || 0,
                totalParts: parts.data?.[0]?.count || 0,
                pendingApprovals: pending.data || 0,
                overdueMaintenance: overdue.data?.[0]?.count || 0,
                lowStockItems: 0
            }
        };
    },

    getUpcoming: async (days?: number) => {
        const e = requireElectron();
        const d = days || 30;
        const result = await e.db.query(
            `SELECT p.id, p.name, p.nextMaintenanceDate as date,
                    f.name as facility, s.name as system,
                    CAST(julianday(p.nextMaintenanceDate) - julianday('now') AS INTEGER) as daysRemaining
             FROM parts p
             JOIN systems s ON s.id = p.systemId
             JOIN facilities f ON f.id = s.facilityId
             WHERE p.nextMaintenanceDate >= datetime('now')
               AND p.nextMaintenanceDate <= datetime('now', '+' || ? || ' days')
             ORDER BY p.nextMaintenanceDate ASC`,
            [d]
        );

        const data = (result.data || []).map((item: any) => ({
            ...item,
            title: item.name
        }));

        return { success: true, data };
    },

    getOverdue: async () => {
        const e = requireElectron();
        const result = await e.db.query(
            `SELECT p.id, p.name, p.nextMaintenanceDate,
                    f.name as facility, s.name as system,
                    CAST(julianday('now') - julianday(p.nextMaintenanceDate) AS INTEGER) as daysOverdue
             FROM parts p
             JOIN systems s ON s.id = p.systemId
             JOIN facilities f ON f.id = s.facilityId
             WHERE p.nextMaintenanceDate < datetime('now')
               AND p.nextMaintenanceDate IS NOT NULL
             ORDER BY p.nextMaintenanceDate ASC`
        );

        return { success: true, data: result.data || [] };
    },

    getActivity: async (limit?: number) => {
        const e = requireElectron();
        const l = limit || 5;
        const result = await e.db.query(
            `SELECT mr.id, mr.status, mr.performedDate as date,
                    mr.workDescription as description,
                    f.name as facility, u.name as performedByName
             FROM maintenance_records mr
             JOIN parts p ON p.id = mr.partId
             JOIN systems s ON s.id = p.systemId
             JOIN facilities f ON f.id = s.facilityId
             JOIN users u ON u.id = mr.performedById
             ORDER BY mr.createdAt DESC
             LIMIT ?`,
            [l]
        );

        return { success: true, data: result.data || [] };
    }
};

// ============================================
// TECHNICIAN (personnel)
// ============================================
export const offlinePersonnelAPI = {
    getAll: async () => {
        const e = requireElectron();
        const result = await e.db.query(
            `SELECT u.*, 
                    GROUP_CONCAT(DISTINCT fa.facilityId) as facilityIds,
                    GROUP_CONCAT(DISTINCT pa.partId) as partIds
             FROM users u
             LEFT JOIN facility_assignments fa ON fa.userId = u.id
             LEFT JOIN part_assignments pa ON pa.userId = u.id
             WHERE u.role = 'TECHNICIAN'
             GROUP BY u.id
             ORDER BY u.name ASC`
        );

        const data = (result.data || []).map((u: any) => ({
            ...u,
            isActive: !!u.isActive,
            facilityAssignments: u.facilityIds ? u.facilityIds.split(',').map((fid: string) => ({ facilityId: fid })) : [],
            partAssignments: u.partIds ? u.partIds.split(',').map((pid: string) => ({ partId: pid })) : []
        }));

        return { success: true, data };
    },

    getById: async (id: string) => {
        const e = requireElectron();
        const result = await e.db.getById('users', id);
        return { success: true, data: result.data };
    }
};

export { isElectron };
