/**
 * Offline Data Service
 * Provides the same API interface as the online API but reads/writes to local SQLite.
 * Only available when running inside Electron.
 */

const electron = () => window.electronAPI;
const isElectron = () => !!window.electronAPI?.isElectron;

// ============================================
// VESSELS
// ============================================
export const offlineVesselsAPI = {
    getAll: async () => {
        const result = await electron()!.db.getAll('vessels', {}, { orderBy: 'name ASC' });
        return { success: true, data: result.data || [] };
    },

    getById: async (id: string) => {
        const vessel = await electron()!.db.getById('vessels', id);
        if (!vessel.data) return { success: false, error: 'Vessel not found' };

        // Get systems with machines and parts
        const systemsResult = await electron()!.db.query(
            `SELECT s.*, 
                    json_group_array(
                        CASE WHEN m.id IS NOT NULL THEN json_object(
                            'id', m.id, 'name', m.name, 'manufacturer', m.manufacturer,
                            'model', m.model, 'serialNumber', m.serialNumber, 'description', m.description,
                            'systemId', m.systemId
                        ) ELSE NULL END
                    ) as machines
             FROM systems s
             LEFT JOIN machines m ON m.systemId = s.id
             WHERE s.vesselId = ?
             GROUP BY s.id
             ORDER BY s.name`,
            [id]
        );

        const systems = (systemsResult.data || []).map((s: any) => ({
            ...s,
            machines: JSON.parse(s.machines).filter((m: any) => m !== null)
        }));

        // Get parts for each machine
        for (const system of systems) {
            for (const machine of system.machines) {
                const partsResult = await electron()!.db.getAll('parts', { machineId: machine.id });
                machine.parts = partsResult.data || [];
            }
        }

        return { success: true, data: { ...vessel.data, systems } };
    },

    create: async (vessel: any) => {
        const id = await electron()!.generateId();
        const data = { id, ...vessel, isActive: 1 };
        await electron()!.db.insert('vessels', data);
        await electron()!.sync.addToQueue('vessel', id, 'CREATE', data);
        return { success: true, data };
    },

    update: async (id: string, vessel: any) => {
        const result = await electron()!.db.update('vessels', id, vessel);
        await electron()!.sync.addToQueue('vessel', id, 'UPDATE', vessel);
        return { success: true, data: result.data };
    },

    delete: async (id: string) => {
        await electron()!.db.delete('vessels', id);
        await electron()!.sync.addToQueue('vessel', id, 'DELETE', { id });
        return { success: true };
    }
};

// ============================================
// SYSTEMS
// ============================================
export const offlineSystemsAPI = {
    getAll: async (vesselId?: string) => {
        const where = vesselId ? { vesselId } : {};
        const result = await electron()!.db.getAll('systems', where, { orderBy: 'name ASC' });
        return { success: true, data: result.data || [] };
    },

    getById: async (id: string) => {
        const result = await electron()!.db.getById('systems', id);
        return { success: true, data: result.data };
    },

    create: async (system: any) => {
        const id = await electron()!.generateId();
        const data = { id, ...system };
        await electron()!.db.insert('systems', data);
        await electron()!.sync.addToQueue('system', id, 'CREATE', data);
        return { success: true, data };
    },

    update: async (id: string, system: any) => {
        const result = await electron()!.db.update('systems', id, system);
        await electron()!.sync.addToQueue('system', id, 'UPDATE', system);
        return { success: true, data: result.data };
    },

    delete: async (id: string) => {
        await electron()!.db.delete('systems', id);
        await electron()!.sync.addToQueue('system', id, 'DELETE', { id });
        return { success: true };
    }
};

// ============================================
// MACHINES
// ============================================
export const offlineMachinesAPI = {
    getAll: async (systemId?: string) => {
        const where = systemId ? { systemId } : {};
        const result = await electron()!.db.getAll('machines', where, { orderBy: 'name ASC' });
        return { success: true, data: result.data || [] };
    },

    getById: async (id: string) => {
        const result = await electron()!.db.getById('machines', id);
        return { success: true, data: result.data };
    },

    create: async (machine: any) => {
        const id = await electron()!.generateId();
        const data = { id, ...machine };
        await electron()!.db.insert('machines', data);
        await electron()!.sync.addToQueue('machine', id, 'CREATE', data);
        return { success: true, data };
    },

    update: async (id: string, machine: any) => {
        const result = await electron()!.db.update('machines', id, machine);
        await electron()!.sync.addToQueue('machine', id, 'UPDATE', machine);
        return { success: true, data: result.data };
    },

    delete: async (id: string) => {
        await electron()!.db.delete('machines', id);
        await electron()!.sync.addToQueue('machine', id, 'DELETE', { id });
        return { success: true };
    }
};

// ============================================
// PARTS
// ============================================
export const offlinePartsAPI = {
    getAll: async (params?: { machineId?: string; vesselId?: string }) => {
        if (params?.machineId) {
            const result = await electron()!.db.getAll('parts', { machineId: params.machineId }, { orderBy: 'name ASC' });
            return { success: true, data: result.data || [] };
        }

        if (params?.vesselId) {
            const result = await electron()!.db.query(
                `SELECT p.* FROM parts p
                 JOIN machines m ON m.id = p.machineId
                 JOIN systems s ON s.id = m.systemId
                 WHERE s.vesselId = ?
                 ORDER BY p.name ASC`,
                [params.vesselId]
            );
            return { success: true, data: result.data || [] };
        }

        const result = await electron()!.db.getAll('parts', {}, { orderBy: 'name ASC' });
        return { success: true, data: result.data || [] };
    },

    getById: async (id: string) => {
        const result = await electron()!.db.getById('parts', id);
        return { success: true, data: result.data };
    },

    create: async (part: any) => {
        const id = await electron()!.generateId();
        const nextMaintenance = part.maintenanceIntervalDays
            ? new Date(Date.now() + part.maintenanceIntervalDays * 86400000).toISOString()
            : null;
        const data = { id, ...part, nextMaintenanceDate: nextMaintenance };
        await electron()!.db.insert('parts', data);
        await electron()!.sync.addToQueue('part', id, 'CREATE', data);
        return { success: true, data };
    },

    update: async (id: string, part: any) => {
        const result = await electron()!.db.update('parts', id, part);
        await electron()!.sync.addToQueue('part', id, 'UPDATE', part);
        return { success: true, data: result.data };
    },

    delete: async (id: string) => {
        await electron()!.db.delete('parts', id);
        await electron()!.sync.addToQueue('part', id, 'DELETE', { id });
        return { success: true };
    }
};

// ============================================
// MAINTENANCE
// ============================================
export const offlineMaintenanceAPI = {
    getAll: async (params?: { partId?: string; vesselId?: string; status?: string; page?: number; limit?: number }) => {
        const page = params?.page || 1;
        const limit = params?.limit || 20;
        const offset = (page - 1) * limit;

        let sql = `SELECT mr.*, 
                        p.name as partName, p.partNumber,
                        m.name as machineName,
                        s.name as systemName,
                        v.name as vesselName, v.id as vesselId,
                        u.name as performedByName, u.rank as performedByRank,
                        a.name as approvedByName
                   FROM maintenance_records mr
                   JOIN parts p ON p.id = mr.partId
                   JOIN machines m ON m.id = p.machineId
                   JOIN systems s ON s.id = m.systemId
                   JOIN vessels v ON v.id = s.vesselId
                   JOIN users u ON u.id = mr.performedById
                   LEFT JOIN users a ON a.id = mr.approvedById
                   WHERE 1=1`;
        const sqlParams: any[] = [];

        if (params?.partId) {
            sql += ` AND mr.partId = ?`;
            sqlParams.push(params.partId);
        }

        if (params?.vesselId) {
            sql += ` AND v.id = ?`;
            sqlParams.push(params.vesselId);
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
        const countResult = await electron()!.db.query(countSql, sqlParams);
        const total = countResult.data?.[0]?.count || 0;

        sql += ` ORDER BY mr.performedDate DESC LIMIT ? OFFSET ?`;
        sqlParams.push(limit, offset);

        const result = await electron()!.db.query(sql, sqlParams);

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
                machine: {
                    id: null,
                    name: r.machineName,
                    system: {
                        id: null,
                        name: r.systemName,
                        vessel: { id: r.vesselId, name: r.vesselName }
                    }
                }
            },
            performedBy: { id: r.performedById, name: r.performedByName, rank: r.performedByRank },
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
        const result = await electron()!.db.getById('maintenance_records', id);
        return { success: true, data: result.data };
    },

    create: async (record: any) => {
        const id = await electron()!.generateId();
        const data = {
            id,
            ...record,
            performedDate: record.performedDate,
            status: 'PENDING',
            syncStatus: 'PENDING'
        };
        await electron()!.db.insert('maintenance_records', data);

        // Update part's maintenance dates
        const part = await electron()!.db.getById('parts', record.partId);
        if (part.data) {
            const nextDate = new Date(
                new Date(record.performedDate).getTime() +
                (part.data.maintenanceIntervalDays || 90) * 86400000
            ).toISOString();
            await electron()!.db.update('parts', record.partId, {
                lastMaintenanceDate: record.performedDate,
                nextMaintenanceDate: nextDate
            });
        }

        await electron()!.sync.addToQueue('maintenance', id, 'CREATE', data);
        return { success: true, data };
    },

    review: async (id: string, status: 'APPROVED' | 'REJECTED', reviewComment?: string) => {
        const authData = JSON.parse(localStorage.getItem('auth-storage') || '{}');
        const userId = authData?.state?.user?.id;

        await electron()!.db.update('maintenance_records', id, {
            status,
            reviewComment,
            approvedById: userId,
            approvedAt: new Date().toISOString()
        });
        await electron()!.sync.addToQueue('maintenance', id, 'UPDATE', { status, reviewComment, approvedById: userId });
        return { success: true };
    },

    delete: async (id: string) => {
        await electron()!.db.delete('maintenance_records', id);
        await electron()!.sync.addToQueue('maintenance', id, 'DELETE', { id });
        return { success: true };
    }
};

// ============================================
// DASHBOARD
// ============================================
export const offlineDashboardAPI = {
    getStats: async () => {
        const authData = JSON.parse(localStorage.getItem('auth-storage') || '{}');
        const companyId = authData?.state?.user?.companyId;

        const vessels = await electron()!.db.count('vessels', { companyId });
        const parts = await electron()!.db.query(
            `SELECT COUNT(*) as count FROM parts p
             JOIN machines m ON m.id = p.machineId
             JOIN systems s ON s.id = m.systemId
             JOIN vessels v ON v.id = s.vesselId
             WHERE v.companyId = ?`,
            [companyId]
        );

        const pending = await electron()!.db.count('maintenance_records', { status: 'PENDING' });

        const overdue = await electron()!.db.query(
            `SELECT COUNT(*) as count FROM parts
             WHERE nextMaintenanceDate < datetime('now') AND nextMaintenanceDate IS NOT NULL`
        );

        return {
            success: true,
            data: {
                vessels: vessels.data || 0,
                parts: parts.data?.[0]?.count || 0,
                pendingApprovals: pending.data || 0,
                overdueMaintenance: overdue.data?.[0]?.count || 0
            }
        };
    },

    getUpcoming: async (days?: number) => {
        const d = days || 30;
        const result = await electron()!.db.query(
            `SELECT p.id, p.name, p.nextMaintenanceDate as date,
                    v.name as vessel, m.name as machine,
                    CAST(julianday(p.nextMaintenanceDate) - julianday('now') AS INTEGER) as daysRemaining
             FROM parts p
             JOIN machines m ON m.id = p.machineId
             JOIN systems s ON s.id = m.systemId
             JOIN vessels v ON v.id = s.vesselId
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
        const result = await electron()!.db.query(
            `SELECT p.id, p.name, p.nextMaintenanceDate,
                    v.name as vessel, m.name as machine,
                    CAST(julianday('now') - julianday(p.nextMaintenanceDate) AS INTEGER) as daysOverdue
             FROM parts p
             JOIN machines m ON m.id = p.machineId
             JOIN systems s ON s.id = m.systemId
             JOIN vessels v ON v.id = s.vesselId
             WHERE p.nextMaintenanceDate < datetime('now')
               AND p.nextMaintenanceDate IS NOT NULL
             ORDER BY p.nextMaintenanceDate ASC`
        );

        return { success: true, data: result.data || [] };
    },

    getActivity: async (limit?: number) => {
        const l = limit || 5;
        const result = await electron()!.db.query(
            `SELECT mr.id, mr.status, mr.performedDate as date,
                    mr.workDescription as description,
                    v.name as vessel, u.name as performedByName
             FROM maintenance_records mr
             JOIN parts p ON p.id = mr.partId
             JOIN machines m ON m.id = p.machineId
             JOIN systems s ON s.id = m.systemId
             JOIN vessels v ON v.id = s.vesselId
             JOIN users u ON u.id = mr.performedById
             ORDER BY mr.createdAt DESC
             LIMIT ?`,
            [l]
        );

        return { success: true, data: result.data || [] };
    }
};

// ============================================
// PERSONNEL
// ============================================
export const offlinePersonnelAPI = {
    getAll: async () => {
        const result = await electron()!.db.query(
            `SELECT u.*, 
                    GROUP_CONCAT(DISTINCT va.vesselId) as vesselIds,
                    GROUP_CONCAT(DISTINCT pa.partId) as partIds
             FROM users u
             LEFT JOIN vessel_assignments va ON va.userId = u.id
             LEFT JOIN part_assignments pa ON pa.userId = u.id
             WHERE u.role = 'PERSONNEL'
             GROUP BY u.id
             ORDER BY u.name ASC`
        );

        const data = (result.data || []).map((u: any) => ({
            ...u,
            isActive: !!u.isActive,
            vesselAssignments: u.vesselIds ? u.vesselIds.split(',').map((vid: string) => ({ vesselId: vid })) : [],
            partAssignments: u.partIds ? u.partIds.split(',').map((pid: string) => ({ partId: pid })) : []
        }));

        return { success: true, data };
    },

    getById: async (id: string) => {
        const result = await electron()!.db.getById('users', id);
        return { success: true, data: result.data };
    }
};

export { isElectron };
