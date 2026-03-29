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

    // Pre-fetch all company admins in one batch to avoid N+1
    const companyIds = [...new Set(partsNeedingWork.map(p => p.system.facility.companyId))];
    const allAdmins = companyIds.length > 0 ? await prisma.user.findMany({
        where: { companyId: { in: companyIds }, role: 'SYSTEM_ADMIN', isActive: true },
        select: { id: true, companyId: true }
    }) : [];
    const adminsByCompany = new Map<string, string[]>();
    for (const admin of allAdmins) {
        const list = adminsByCompany.get(admin.companyId) || [];
        list.push(admin.id);
        adminsByCompany.set(admin.companyId, list);
    }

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

        // Use pre-fetched admin from cache
        const companyAdminIds = adminsByCompany.get(company.id) || [];
        if (companyAdminIds.length === 0) continue;

        try {
            const workOrderNumber = await generateWorkOrderNumber(prisma, company.id);

            // Find the first assigned user or leave unassigned
            const assignedUserId = part.assignments.length > 0
                ? part.assignments[0].user.id
                : null;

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
                    createdById: companyAdminIds[0],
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

            // Notify all admins (from cache, no extra query)
            const adminIds = companyAdminIds.filter(id => id !== assignedUserId);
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

    // Batch check: which overdue WOs already have today's notification
    const assignedOverdue = overdueWorkOrders.filter(wo => wo.assignedTo);
    if (assignedOverdue.length > 0) {
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const existingNotifs = await prisma.notification.findMany({
            where: {
                type: 'WORK_ORDER_OVERDUE',
                createdAt: { gte: today },
                userId: { in: assignedOverdue.map(wo => wo.assignedTo!.id) }
            },
            select: { userId: true, metadata: true }
        });

        const alreadyNotified = new Set(
            existingNotifs
                .filter(n => n.metadata && typeof n.metadata === 'object' && 'workOrderId' in (n.metadata as any))
                .map(n => `${n.userId}:${(n.metadata as any).workOrderId}`)
        );

        const notificationsToCreate = assignedOverdue
            .filter(wo => !alreadyNotified.has(`${wo.assignedTo!.id}:${wo.id}`))
            .map(wo => ({
                userId: wo.assignedTo!.id,
                type: 'WORK_ORDER_OVERDUE' as const,
                title: 'Work Order Overdue',
                message: `${wo.workOrderNumber} - ${wo.title}`,
                metadata: { workOrderId: wo.id, workOrderNumber: wo.workOrderNumber },
                companyId: wo.companyId
            }));

        if (notificationsToCreate.length > 0) {
            await prisma.notification.createMany({ data: notificationsToCreate });
        }
    }

    logger.info('Work order generation complete', { createdCount, overdueCount: overdueWorkOrders.length });
}
