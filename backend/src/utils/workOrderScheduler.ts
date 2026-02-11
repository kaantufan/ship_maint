import { prisma } from '../config/database';
import { createNotification, createBulkNotifications } from './notifications';

/**
 * Generate next work order number for a company
 */
async function generateWorkOrderNumber(companyId: string): Promise<string> {
    const year = new Date().getFullYear();
    const prefix = `WO-${year}-`;

    const lastWO = await prisma.workOrder.findFirst({
        where: {
            companyId,
            workOrderNumber: { startsWith: prefix }
        },
        orderBy: { workOrderNumber: 'desc' }
    });

    if (!lastWO) return `${prefix}0001`;

    const lastNum = parseInt(lastWO.workOrderNumber.replace(prefix, ''), 10);
    return `${prefix}${String(lastNum + 1).padStart(4, '0')}`;
}

/**
 * Check parts approaching maintenance date and create planned work orders automatically.
 * Called by cron scheduler.
 */
export async function generatePlannedWorkOrders() {
    const now = new Date();
    console.log('🔧 Checking for planned work order generation...');

    // Find all parts that need maintenance within their warning window
    // and don't already have an open/in-progress work order
    const partsNeedingWork = await prisma.part.findMany({
        where: {
            nextMaintenanceDate: { not: null }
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
            const workOrderNumber = await generateWorkOrderNumber(company.id);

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
                    title: `${part.name} - Planlı Bakım`,
                    description: `${facility.name} > ${part.system.name} > ${part.name} için planlı bakım.\nSon bakım: ${part.lastMaintenanceDate?.toLocaleDateString('tr-TR') || 'Bilinmiyor'}\nBakım periyodu: ${part.maintenanceIntervalDays} gün`,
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
                    'Otomatik İş Emri Oluşturuldu',
                    `${workOrderNumber} - ${part.name} planlı bakım`,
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
                    'Otomatik İş Emri Oluşturuldu',
                    `${workOrderNumber} - ${part.name} planlı bakım (${daysUntilDue < 0 ? 'GECİKMİŞ' : daysUntilDue + ' gün kaldı'})`,
                    { workOrderId: workOrder.id, workOrderNumber },
                    company.id
                );
            }
        } catch (error) {
            console.error(`Failed to create work order for part ${part.name}:`, error);
        }
    }

    // Check for overdue work orders
    const overdueWorkOrders = await prisma.workOrder.findMany({
        where: {
            status: { in: ['OPEN', 'IN_PROGRESS'] },
            dueDate: { lt: now }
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
                    'İş Emri Süresi Geçti',
                    `${wo.workOrderNumber} - ${wo.title}`,
                    { workOrderId: wo.id, workOrderNumber: wo.workOrderNumber },
                    wo.companyId
                );
            }
        }
    }

    console.log(`🔧 Work order generation complete. Created: ${createdCount}, Overdue: ${overdueWorkOrders.length}`);
}
