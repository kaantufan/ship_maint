import { prisma } from '../config/database';
import { NotificationType } from '@prisma/client';

/**
 * Create a notification for a user.
 */
export async function createNotification(
    userId: string,
    type: NotificationType,
    title: string,
    message: string,
    metadata?: Record<string, any>,
    companyId?: string
) {
    return prisma.notification.create({
        data: {
            userId,
            type,
            title,
            message,
            metadata: metadata || undefined,
            companyId: companyId || undefined
        }
    });
}

/**
 * Create notifications for multiple users at once.
 */
export async function createBulkNotifications(
    userIds: string[],
    type: NotificationType,
    title: string,
    message: string,
    metadata?: Record<string, any>,
    companyId?: string
) {
    return prisma.notification.createMany({
        data: userIds.map(userId => ({
            userId,
            type,
            title,
            message,
            metadata: metadata || undefined,
            companyId: companyId || undefined
        }))
    });
}

/**
 * Check for upcoming and overdue maintenance and generate notifications.
 * This should be called periodically (e.g. on server start, or via cron).
 */
export async function checkMaintenanceNotifications() {
    const now = new Date();
    console.log('🔔 Checking maintenance notifications...');

    // Find parts with upcoming maintenance (within warningDaysBefore)
    const partsNeedingWarning = await prisma.part.findMany({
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
                    user: {
                        select: { id: true, name: true }
                    }
                }
            }
        }
    });

    let upcomingCount = 0;
    let overdueCount = 0;

    for (const part of partsNeedingWarning) {
        if (!part.nextMaintenanceDate) continue;

        const daysUntilDue = Math.ceil(
            (part.nextMaintenanceDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
        );

        const facilityName = part.system.facility.name;
        const systemName = part.system.name;

        // Get users to notify: assigned personnel + company admins
        const assignedUserIds = part.assignments.map(a => a.user.id);
        const companyAdmins = await prisma.user.findMany({
            where: {
                companyId: part.system.facility.companyId,
                role: 'SYSTEM_ADMIN',
                isActive: true
            },
            select: { id: true }
        });
        const adminIds = companyAdmins.map(a => a.id);
        const allUserIds = [...new Set([...assignedUserIds, ...adminIds])];

        if (allUserIds.length === 0) continue;

        const metadata = {
            partId: part.id,
            partName: part.name,
            facilityName,
            systemName,
            nextMaintenanceDate: part.nextMaintenanceDate.toISOString(),
            daysUntilDue
        };

        if (daysUntilDue < 0) {
            // OVERDUE
            const existingToday = await prisma.notification.findFirst({
                where: {
                    type: NotificationType.MAINTENANCE_OVERDUE,
                    userId: { in: allUserIds },
                    createdAt: { gte: new Date(now.getFullYear(), now.getMonth(), now.getDate()) }
                }
            });

            if (!existingToday) {
                await createBulkNotifications(
                    allUserIds,
                    NotificationType.MAINTENANCE_OVERDUE,
                    `Gecikmiş: ${part.name}`,
                    `${part.name} bakımı ${Math.abs(daysUntilDue)} gün gecikmiş (${facilityName} → ${systemName})`,
                    metadata,
                    part.system.facility.companyId
                );
                overdueCount++;
            }
        } else if (daysUntilDue <= part.warningDaysBefore) {
            // UPCOMING WARNING
            const existingToday = await prisma.notification.findFirst({
                where: {
                    type: NotificationType.MAINTENANCE_DUE,
                    userId: { in: allUserIds },
                    createdAt: { gte: new Date(now.getFullYear(), now.getMonth(), now.getDate()) }
                }
            });

            if (!existingToday) {
                await createBulkNotifications(
                    allUserIds,
                    NotificationType.MAINTENANCE_DUE,
                    `Yaklaşan: ${part.name}`,
                    `${part.name} bakımı ${daysUntilDue} gün içinde (${facilityName} → ${systemName})`,
                    metadata,
                    part.system.facility.companyId
                );
                upcomingCount++;
            }
        }
    }

    console.log(`🔔 Notifications generated: ${upcomingCount} upcoming, ${overdueCount} overdue`);
}

/**
 * Send approval/rejection notification to the performer of a maintenance record.
 */
export async function notifyMaintenanceReview(
    maintenanceRecordId: string,
    status: 'APPROVED' | 'REJECTED',
    reviewerName: string
) {
    const record = await prisma.maintenanceRecord.findUnique({
        where: { id: maintenanceRecordId },
        include: {
            part: {
                include: {
                    system: {
                        include: { facility: true }
                    }
                }
            }
        }
    });

    if (!record) return;

    const type = status === 'APPROVED'
        ? NotificationType.MAINTENANCE_APPROVED
        : NotificationType.MAINTENANCE_REJECTED;

    const title = status === 'APPROVED'
        ? `Onaylandı: ${record.part.name}`
        : `Reddedildi: ${record.part.name}`;

    const message = status === 'APPROVED'
        ? `${record.part.name} bakım kaydınız ${reviewerName} tarafından onaylandı`
        : `${record.part.name} bakım kaydınız ${reviewerName} tarafından reddedildi`;

    await createNotification(
        record.performedById,
        type,
        title,
        message,
        {
            maintenanceRecordId: record.id,
            partName: record.part.name,
            facilityName: record.part.system.facility.name,
            status
        },
        record.part.system.facility.companyId
    );
}
