import { Router, Request, Response } from 'express';
import { prisma } from '../config/database';
import { authenticate } from '../middleware';

const router = Router();

/**
 * GET /api/sync/pull
 * Pull all data for the user's company since a given timestamp.
 * Used for initial sync and incremental sync.
 * 
 * Query params:
 *  - since: ISO timestamp (optional, for incremental sync)
 */
router.get('/pull', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const since = req.query.since ? new Date(req.query.since as string) : null;

        const companyFilter = { companyId: user.companyId };
        const updatedFilter = since ? { updatedAt: { gte: since } } : {};

        // Pull company info
        const company = await prisma.company.findUnique({
            where: { id: user.companyId }
        });

        // Pull users of the same company
        const users = await prisma.user.findMany({
            where: { ...companyFilter, ...updatedFilter },
            select: {
                id: true,
                email: true,
                name: true,
                role: true,
                rank: true,
                isActive: true,
                companyId: true,
                createdAt: true,
                updatedAt: true
            }
        });

        // Pull vessels
        const vessels = await prisma.vessel.findMany({
            where: { ...companyFilter, ...updatedFilter }
        });

        const vesselIds = vessels.length > 0
            ? vessels.map(v => v.id)
            : (await prisma.vessel.findMany({ where: companyFilter, select: { id: true } })).map(v => v.id);

        // Pull systems
        const systems = await prisma.system.findMany({
            where: {
                vesselId: { in: vesselIds },
                ...updatedFilter
            }
        });

        const systemIds = systems.length > 0
            ? systems.map(s => s.id)
            : (await prisma.system.findMany({
                where: { vesselId: { in: vesselIds } },
                select: { id: true }
            })).map(s => s.id);

        // Pull machines
        const machines = await prisma.machine.findMany({
            where: {
                systemId: { in: systemIds },
                ...updatedFilter
            }
        });

        const machineIds = machines.length > 0
            ? machines.map(m => m.id)
            : (await prisma.machine.findMany({
                where: { systemId: { in: systemIds } },
                select: { id: true }
            })).map(m => m.id);

        // Pull parts
        const parts = await prisma.part.findMany({
            where: {
                machineId: { in: machineIds },
                ...updatedFilter
            }
        });

        const partIds = parts.length > 0
            ? parts.map(p => p.id)
            : (await prisma.part.findMany({
                where: { machineId: { in: machineIds } },
                select: { id: true }
            })).map(p => p.id);

        // Pull vessel assignments
        const vesselAssignments = await prisma.vesselAssignment.findMany({
            where: {
                vesselId: { in: vesselIds },
                ...(since ? { createdAt: { gte: since } } : {})
            }
        });

        // Pull part assignments
        const partAssignments = await prisma.partAssignment.findMany({
            where: {
                partId: { in: partIds },
                ...(since ? { createdAt: { gte: since } } : {})
            }
        });

        // Pull maintenance records
        const maintenanceRecords = await prisma.maintenanceRecord.findMany({
            where: {
                partId: { in: partIds },
                ...updatedFilter
            },
            include: {
                documents: true,
                photos: true
            }
        });

        const syncTimestamp = new Date().toISOString();

        res.json({
            success: true,
            data: {
                company,
                users,
                vessels,
                systems,
                machines,
                parts,
                vesselAssignments,
                partAssignments,
                maintenanceRecords,
                syncTimestamp
            }
        });
    } catch (error) {
        console.error('Sync pull error:', error);
        res.status(500).json({ success: false, error: 'Failed to pull sync data' });
    }
});

/**
 * POST /api/sync/push
 * Push locally created/updated records to the server.
 * Handles conflict resolution with server-wins strategy for existing records.
 * 
 * Body: { maintenanceRecords: [...] }
 */
router.post('/push', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const { maintenanceRecords = [] } = req.body;

        const results: {
            maintenanceRecords: { id: string; localId: string; status: 'created' | 'updated' | 'conflict'; serverId?: string }[]
        } = {
            maintenanceRecords: []
        };

        // Process maintenance records
        for (const record of maintenanceRecords) {
            try {
                // Verify the part belongs to the user's company
                const part = await prisma.part.findFirst({
                    where: {
                        id: record.partId,
                        machine: {
                            system: {
                                vessel: {
                                    companyId: user.companyId
                                }
                            }
                        }
                    }
                });

                if (!part) {
                    results.maintenanceRecords.push({
                        id: record.id,
                        localId: record.id,
                        status: 'conflict'
                    });
                    continue;
                }

                // Check if record already exists on server
                const existing = await prisma.maintenanceRecord.findUnique({
                    where: { id: record.id }
                });

                if (existing) {
                    // Record exists - check for conflict
                    const serverUpdated = new Date(existing.updatedAt).getTime();
                    const clientUpdated = new Date(record.updatedAt).getTime();

                    if (serverUpdated > clientUpdated) {
                        // Server version is newer - conflict (server wins)
                        results.maintenanceRecords.push({
                            id: existing.id,
                            localId: record.id,
                            status: 'conflict',
                            serverId: existing.id
                        });
                    } else {
                        // Client version is newer - update server
                        await prisma.maintenanceRecord.update({
                            where: { id: record.id },
                            data: {
                                workDescription: record.workDescription,
                                notes: record.notes,
                                performedDate: new Date(record.performedDate),
                                performedTime: record.performedTime,
                                updatedAt: new Date()
                            }
                        });
                        results.maintenanceRecords.push({
                            id: record.id,
                            localId: record.id,
                            status: 'updated'
                        });
                    }
                } else {
                    // New record - create on server
                    const created = await prisma.maintenanceRecord.create({
                        data: {
                            id: record.id,
                            partId: record.partId,
                            performedById: record.performedById || user.id,
                            performedDate: new Date(record.performedDate),
                            performedTime: record.performedTime,
                            workDescription: record.workDescription,
                            notes: record.notes,
                            status: record.status || 'PENDING'
                        }
                    });

                    // Update part's lastMaintenanceDate and nextMaintenanceDate
                    await prisma.part.update({
                        where: { id: record.partId },
                        data: {
                            lastMaintenanceDate: new Date(record.performedDate),
                            nextMaintenanceDate: new Date(
                                new Date(record.performedDate).getTime() +
                                part.maintenanceIntervalDays * 24 * 60 * 60 * 1000
                            )
                        }
                    });

                    results.maintenanceRecords.push({
                        id: created.id,
                        localId: record.id,
                        status: 'created',
                        serverId: created.id
                    });
                }
            } catch (recordError: any) {
                console.error('Error processing maintenance record:', recordError.message);
                results.maintenanceRecords.push({
                    id: record.id,
                    localId: record.id,
                    status: 'conflict'
                });
            }
        }

        res.json({
            success: true,
            data: results,
            syncTimestamp: new Date().toISOString()
        });
    } catch (error) {
        console.error('Sync push error:', error);
        res.status(500).json({ success: false, error: 'Failed to push sync data' });
    }
});

/**
 * GET /api/sync/status
 * Get sync status - server timestamp for client to track
 */
router.get('/status', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;

        const [vesselCount, partCount, maintenanceCount] = await Promise.all([
            prisma.vessel.count({ where: { companyId: user.companyId } }),
            prisma.part.count({
                where: {
                    machine: { system: { vessel: { companyId: user.companyId } } }
                }
            }),
            prisma.maintenanceRecord.count({
                where: {
                    part: { machine: { system: { vessel: { companyId: user.companyId } } } }
                }
            })
        ]);

        res.json({
            success: true,
            data: {
                serverTime: new Date().toISOString(),
                counts: {
                    vessels: vesselCount,
                    parts: partCount,
                    maintenanceRecords: maintenanceCount
                }
            }
        });
    } catch (error) {
        console.error('Sync status error:', error);
        res.status(500).json({ success: false, error: 'Failed to get sync status' });
    }
});

export default router;
