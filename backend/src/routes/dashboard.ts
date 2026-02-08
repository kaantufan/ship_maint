import { Router, Request, Response } from 'express';
import { prisma } from '../config/database';
import { authenticate } from '../middleware';
import { UserRole } from '@prisma/client';

const router = Router();

// Dashboard summary stats (company-scoped)
router.get('/stats', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const now = new Date();

        const companyScope = { companyId: user.companyId };
        let vesselWhere: any = { ...companyScope };
        let partWhere: any = {
            machine: { system: { vessel: companyScope } }
        };
        let recordWhere: any = {
            part: { machine: { system: { vessel: companyScope } } }
        };

        if (user.role === UserRole.PERSONNEL) {
            vesselWhere.assignments = { some: { userId: user.id } };
            partWhere.assignments = { some: { userId: user.id } };
            recordWhere.part = { ...recordWhere.part, assignments: { some: { userId: user.id } } };
        }

        // Vessel count
        const vesselCount = await prisma.vessel.count({ where: vesselWhere });

        // Total parts count
        const partCount = await prisma.part.count({ where: partWhere });

        // Pending approvals
        const pendingCount = await prisma.maintenanceRecord.count({
            where: { ...recordWhere, status: 'PENDING' }
        });

        // Overdue parts (nextMaintenanceDate past)
        const overdueCount = await prisma.part.count({
            where: {
                ...partWhere,
                nextMaintenanceDate: { lt: now }
            }
        });

        // Upcoming maintenance (within 7 days)
        const upcomingDate = new Date();
        upcomingDate.setDate(upcomingDate.getDate() + 7);

        const upcomingCount = await prisma.part.count({
            where: {
                ...partWhere,
                nextMaintenanceDate: { gte: now, lte: upcomingDate }
            }
        });

        res.json({
            success: true,
            data: {
                vessels: vesselCount,
                parts: partCount,
                pendingApprovals: pendingCount,
                overdueMaintenance: overdueCount,
                upcomingMaintenance: upcomingCount
            }
        });
    } catch (error) {
        console.error('Error fetching dashboard stats:', error);
        res.status(500).json({ success: false, error: 'Failed to fetch dashboard stats' });
    }
});

// Upcoming maintenance (for calendar, company-scoped)
router.get('/upcoming', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const { days = 30 } = req.query;
        const now = new Date();
        const futureDate = new Date();
        futureDate.setDate(futureDate.getDate() + Number(days));

        let partWhere: any = {
            nextMaintenanceDate: { gte: now, lte: futureDate },
            machine: { system: { vessel: { companyId: user.companyId } } }
        };

        if (user.role === UserRole.PERSONNEL) {
            partWhere.assignments = { some: { userId: user.id } };
        }

        const parts = await prisma.part.findMany({
            where: partWhere,
            include: {
                machine: {
                    include: {
                        system: {
                            include: {
                                vessel: { select: { id: true, name: true } }
                            }
                        }
                    }
                }
            },
            orderBy: { nextMaintenanceDate: 'asc' }
        });

        const calendarEvents = parts.map(part => ({
            id: part.id,
            title: `${part.name} Maintenance`,
            date: part.nextMaintenanceDate,
            vessel: part.machine.system.vessel.name,
            machine: part.machine.name,
            criticality: part.criticality,
            daysRemaining: part.nextMaintenanceDate
                ? Math.ceil((part.nextMaintenanceDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
                : null
        }));

        res.json({ success: true, data: calendarEvents });
    } catch (error) {
        console.error('Error fetching upcoming maintenance:', error);
        res.status(500).json({ success: false, error: 'Failed to fetch upcoming maintenance' });
    }
});

// Overdue maintenance (company-scoped)
router.get('/overdue', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const now = new Date();

        let partWhere: any = {
            nextMaintenanceDate: { lt: now },
            machine: { system: { vessel: { companyId: user.companyId } } }
        };

        if (user.role === UserRole.PERSONNEL) {
            partWhere.assignments = { some: { userId: user.id } };
        }

        const parts = await prisma.part.findMany({
            where: partWhere,
            include: {
                machine: {
                    include: {
                        system: {
                            include: {
                                vessel: { select: { id: true, name: true } }
                            }
                        }
                    }
                }
            },
            orderBy: { nextMaintenanceDate: 'asc' }
        });

        const overdueItems = parts.map(part => ({
            id: part.id,
            name: part.name,
            vessel: part.machine.system.vessel.name,
            machine: part.machine.name,
            dueDate: part.nextMaintenanceDate,
            daysOverdue: part.nextMaintenanceDate
                ? Math.abs(Math.ceil((now.getTime() - part.nextMaintenanceDate.getTime()) / (1000 * 60 * 60 * 24)))
                : null,
            criticality: part.criticality
        }));

        res.json({ success: true, data: overdueItems });
    } catch (error) {
        console.error('Error fetching overdue maintenance:', error);
        res.status(500).json({ success: false, error: 'Failed to fetch overdue maintenance' });
    }
});

// Recent activities (company-scoped)
router.get('/activity', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const { limit = 10 } = req.query;

        let recordWhere: any = {
            part: {
                machine: { system: { vessel: { companyId: user.companyId } } }
            }
        };

        if (user.role === UserRole.PERSONNEL) {
            recordWhere.part = {
                ...recordWhere.part,
                assignments: { some: { userId: user.id } }
            };
        }

        const recentRecords = await prisma.maintenanceRecord.findMany({
            where: recordWhere,
            include: {
                part: {
                    include: {
                        machine: {
                            include: {
                                system: {
                                    include: {
                                        vessel: { select: { name: true } }
                                    }
                                }
                            }
                        }
                    }
                },
                performedBy: {
                    select: { name: true }
                }
            },
            orderBy: { createdAt: 'desc' },
            take: Number(limit)
        });

        const activities = recentRecords.map(record => ({
            id: record.id,
            type: 'maintenance',
            description: `${record.performedBy.name} - ${record.part.name} maintenance`,
            vessel: record.part.machine.system.vessel.name,
            status: record.status,
            date: record.createdAt
        }));

        res.json({ success: true, data: activities });
    } catch (error) {
        console.error('Error fetching activity:', error);
        res.status(500).json({ success: false, error: 'Failed to fetch activity' });
    }
});

export default router;
