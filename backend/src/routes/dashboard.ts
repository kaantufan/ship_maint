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
        let facilityWhere: any = { ...companyScope };
        let partWhere: any = {
            system: { facility: companyScope }
        };
        let recordWhere: any = {
            part: { system: { facility: companyScope } }
        };

        if (user.role === UserRole.PERSONNEL) {
            facilityWhere.assignments = { some: { userId: user.id } };
            partWhere.assignments = { some: { userId: user.id } };
            recordWhere.part = { ...recordWhere.part, assignments: { some: { userId: user.id } } };
        }

        const [facilityCount, partCount, pendingCount, overdueCount, upcomingCount, lowStockCount, openWorkOrderCount] = await Promise.all([
            prisma.facility.count({ where: facilityWhere }),
            prisma.part.count({ where: partWhere }),
            prisma.maintenanceRecord.count({ where: { ...recordWhere, status: 'PENDING' } }),
            prisma.part.count({ where: { ...partWhere, nextMaintenanceDate: { lt: now } } }),
            prisma.part.count({
                where: {
                    ...partWhere,
                    nextMaintenanceDate: { gte: now, lte: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000) }
                }
            }),
            // Low stock items count
            prisma.inventoryItem.count({ where: { companyId: user.companyId } }).then(async () => {
                const items = await prisma.inventoryItem.findMany({
                    where: { companyId: user.companyId },
                    select: { currentStock: true, minimumStock: true }
                });
                return items.filter(i => i.currentStock <= i.minimumStock).length;
            }),
            // Open work orders count
            prisma.workOrder.count({
                where: {
                    companyId: user.companyId,
                    status: { in: ['OPEN', 'IN_PROGRESS'] }
                }
            })
        ]);

        res.json({
            success: true,
            data: {
                facilities: facilityCount,
                parts: partCount,
                pendingApprovals: pendingCount,
                overdueMaintenance: overdueCount,
                upcomingMaintenance: upcomingCount,
                lowStockItems: lowStockCount,
                openWorkOrders: openWorkOrderCount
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
            system: { facility: { companyId: user.companyId } }
        };

        if (user.role === UserRole.PERSONNEL) {
            partWhere.assignments = { some: { userId: user.id } };
        }

        const parts = await prisma.part.findMany({
            where: partWhere,
            include: {
                system: {
                    include: {
                        facility: { select: { id: true, name: true } }
                    }
                }
            },
            orderBy: { nextMaintenanceDate: 'asc' }
        });

        const calendarEvents = parts.map(part => ({
            id: part.id,
            title: `${part.name} Bakım`,
            date: part.nextMaintenanceDate,
            facility: part.system.facility.name,
            system: part.system.name,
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
            system: { facility: { companyId: user.companyId } }
        };

        if (user.role === UserRole.PERSONNEL) {
            partWhere.assignments = { some: { userId: user.id } };
        }

        const parts = await prisma.part.findMany({
            where: partWhere,
            include: {
                system: {
                    include: {
                        facility: { select: { id: true, name: true } }
                    }
                }
            },
            orderBy: { nextMaintenanceDate: 'asc' }
        });

        const overdueItems = parts.map(part => ({
            id: part.id,
            name: part.name,
            facility: part.system.facility.name,
            system: part.system.name,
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
            part: { system: { facility: { companyId: user.companyId } } }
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
                        system: {
                            include: {
                                facility: { select: { name: true } }
                            }
                        }
                    }
                },
                performedBy: { select: { name: true } }
            },
            orderBy: { createdAt: 'desc' },
            take: Number(limit)
        });

        const activities = recentRecords.map(record => ({
            id: record.id,
            type: 'maintenance',
            description: `${record.performedBy.name} - ${record.part.name} bakım`,
            facility: record.part.system.facility.name,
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
