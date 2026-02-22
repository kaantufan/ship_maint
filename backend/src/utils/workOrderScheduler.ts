import { prisma } from '../config/database';
import { createNotification, createBulkNotifications } from './notifications';
import { generateWorkOrderNumber } from '../services/workOrderService';
import logger from '../config/logger';

/**
 * Check parts approaching maintenance date and create planned work orders automatically.
 * Called by cron scheduler.
 */
export async function generatePlannedWorkOrders() {
    const now = new Date();
    logger.info('Checking for planned work order generation');

    // Find all parts that need maintenance within their warning window
    // and don't already have an open/in-progress work order
    // Only include parts belonging to active, non-suspended tenants with valid subscriptions
    const partsNeedingWork = await prisma.part.findMany({
        where: {
            nextMaintenanceDate: { not: null },
            deletedAt: null,
            system: {
                deletedAt: null,
                facility: {
                    deletedAt: null,
                    company: {
                        isActive: true,
                        status: { not: 'suspended' },
                        OR: [
                            { subscriptionEndDate: null },
                            { subscriptionEndDate: { gte: now } }
                        ]
                    }
                }
            }
        },
        include: {
            system: {
                include: {
                    facility: {
                        include: {
                            company: true
                        }
                    }
                }
            },
            assignments: {
                include: {
                    user: { select: { id: true, name: true } }
                }
            },
            workOrders: {
                where: {
                    status: { in: ['DRAFT', 'OPEN', 'IN_PROGRESS'] }
                },
                select: { id: true }
            }
        }
    });

    let createdCount = 0;

    for (const part of partsNeedingWork) {
        if (!part.nextMaintenanceDate) continue;

        // Skip if there's already an active work order for this part
        if (part.workOrders.length > 0) continue;

        const daysUntilDue = Math.ceil(
            (part.nextMaintenanceDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
        );

        // Only create if within warning window
        if (daysUntilDue > part.warningDaysBefore) continue;

        const facility = part.system.facility;
        const company = facility.company;

        try {
            const workOrderNumber = await generateWorkOrderNumber(prisma, company.id);

            // Find the first assigned user or leave unassigned
            const assignedUserId = part.assignments.length > 0
                ? part.assignments[0].user.id
                : null;

            // Find a system admin to be the creator
            const admin = await prisma.user.findFirst({
                where: {
                    companyId: company.id,
                    role: 'SYSTEM_ADMIN',
                    isActive: true
                },
                select: { id: true }
            });

            if (!admin) continue;

            const priority = daysUntilDue < 0 ? 'CRITICAL'
                : daysUntilDue <= 2 ? 'HIGH'
                    : daysUntilDue <= 7 ? 'MEDIUM'
                        : 'LOW';

            const workOrder = await prisma.workOrder.create({
                data: {
                    workOrderNumber,
                    type: 'PLANNED',
                    priority,
                    status: assignedUserId ? 'OPEN' : 'DRAFT',
                    title: `${part.name} - Planned Maintenance`,
                    description: `Planned maintenance for ${facility.name} > ${part.system.name} > ${part.name}.\nLast maintenance: ${part.lastMaintenanceDate?.toLocaleDateString('en-US') || 'Unknown'}\nMaintenance interval: ${part.maintenanceIntervalDays} days`,
                    scheduledDate: part.nextMaintenanceDate,
                    dueDate: part.nextMaintenanceDate,
                    facilityId: facility.id,
                    systemId: part.system.id,
                    partId: part.id,
                    assignedToId: assignedUserId,
                    createdById: admin.id,
                    companyId: company.id
                }
            });

            createdCount++;

            // Notify assigned user
            if (assignedUserId) {
                await createNotification(
                    assignedUserId,
                    'WORK_ORDER_ASSIGNED',
                    'Automatic Work Order Created',
                    `${workOrderNumber} - ${part.name} planned maintenance`,
                    {
                        workOrderId: workOrder.id,
                        workOrderNumber,
                        facilityName: facility.name,
                        partName: part.name,
                        daysUntilDue
                    },
                    company.id
                );
            }

            // Notify all admins
            const companyAdmins = await prisma.user.findMany({
                where: {
                    companyId: company.id,
                    role: 'SYSTEM_ADMIN',
                    isActive: true
                },
                select: { id: true }
            });

            const adminIds = companyAdmins.map(a => a.id).filter(id => id !== assignedUserId);
            if (adminIds.length > 0) {
                await createBulkNotifications(
                    adminIds,
                    'WORK_ORDER_ASSIGNED',
                    'Automatic Work Order Created',
                    `${workOrderNumber} - ${part.name} planned maintenance (${daysUntilDue < 0 ? 'OVERDUE' : daysUntilDue + ' days remaining'})`,
                    { workOrderId: workOrder.id, workOrderNumber },
                    company.id
                );
            }
        } catch (error) {
            logger.error(`Failed to create work order for part ${part.name}`, { error });
        }
    }

    // Check for overdue work orders (only for active tenants)
    const overdueWorkOrders = await prisma.workOrder.findMany({
        where: {
            status: { in: ['OPEN', 'IN_PROGRESS'] },
            dueDate: { lt: now },
            company: {
                isActive: true,
                status: { not: 'suspended' }
            }
        },
        include: {
            assignedTo: { select: { id: true } },
            company: { select: { id: true } }
        }
    });

    for (const wo of overdueWorkOrders) {
        if (wo.assignedTo) {
            // Check if we already sent an overdue notification today
            const today = new Date();
            today.setHours(0, 0, 0, 0);

            const existingNotif = await prisma.notification.findFirst({
                where: {
                    userId: wo.assignedTo.id,
                    type: 'WORK_ORDER_OVERDUE',
                    createdAt: { gte: today },
                    metadata: { path: ['workOrderId'], equals: wo.id }
                }
            });

            if (!existingNotif) {
                await createNotification(
                    wo.assignedTo.id,
                    'WORK_ORDER_OVERDUE',
                    'Work Order Overdue',
                    `${wo.workOrderNumber} - ${wo.title}`,
                    { workOrderId: wo.id, workOrderNumber: wo.workOrderNumber },
                    wo.companyId
                );
            }
        }
    }

    logger.info('Work order generation complete', { createdCount, overdueCount: overdueWorkOrders.length });
}
