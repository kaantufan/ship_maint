import { prisma } from '../config/database';
import { NotificationType } from '@prisma/client';
import logger from '../config/logger';

function getDailyKey(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

async function getUsersMissingDailyNotification(
    userIds: string[],
    type: NotificationType,
    partId: string,
    dailyKey: string,
    companyId: string
): Promise<string[]> {
    if (userIds.length === 0) return [];

    const existing = await prisma.notification.findMany({
        where: {
            companyId,
            userId: { in: userIds },
            type,
            AND: [
                { metadata: { path: ['partId'], equals: partId } },
                { metadata: { path: ['dailyKey'], equals: dailyKey } }
            ]
        },
        select: { userId: true }
    });

    const existingUserIds = new Set(existing.map(item => item.userId));
    return userIds.filter(id => !existingUserIds.has(id));
}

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
    if (!companyId) {
        logger.warn('createNotification called without companyId, skipping');
        return null;
    }
    return prisma.notification.create({
        data: {
            userId,
            type,
            title,
            message,
            metadata: metadata || undefined,
            companyId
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
    if (!companyId) {
        logger.warn('createBulkNotifications called without companyId, skipping');
        return { count: 0 };
    }
    if (userIds.length === 0) {
        return { count: 0 };
    }
    return prisma.notification.createMany({
        data: userIds.map(userId => ({
            userId,
            type,
            title,
            message,
            metadata: metadata || undefined,
            companyId
        }))
    });
}

/**
 * Check for upcoming and overdue maintenance and generate notifications.
 * This should be called periodically (e.g. on server start, or via cron).
 */
export async function checkMaintenanceNotifications() {
    const now = new Date();
    const dailyKey = getDailyKey(now);
    logger.info('Checking maintenance notifications');

    // Find parts with upcoming maintenance (within warningDaysBefore)
    // Only include parts belonging to active, non-suspended tenants
    const partsNeedingWarning = await prisma.part.findMany({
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
        const companyId = part.system.facility.companyId;

        // Get users to notify: assigned personnel + company admins
        const assignedUserIds = part.assignments.map(a => a.user.id);
        const companyAdmins = await prisma.user.findMany({
            where: {
                companyId,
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
            dailyKey,
            partName: part.name,
            facilityName,
            systemName,
            nextMaintenanceDate: part.nextMaintenanceDate.toISOString(),
            daysUntilDue
        };

        if (daysUntilDue < 0) {
            // OVERDUE
            const usersToNotify = await getUsersMissingDailyNotification(
                allUserIds,
                NotificationType.MAINTENANCE_OVERDUE,
                part.id,
                dailyKey,
                companyId
            );

            if (usersToNotify.length > 0) {
                await createBulkNotifications(
                    usersToNotify,
                    NotificationType.MAINTENANCE_OVERDUE,
                    `Overdue: ${part.name}`,
                    `${part.name} maintenance is ${Math.abs(daysUntilDue)} days overdue (${facilityName} -> ${systemName})`,
                    metadata,
                    companyId
                );
                overdueCount += usersToNotify.length;
            }
        } else if (daysUntilDue <= part.warningDaysBefore) {
            // UPCOMING WARNING
            const usersToNotify = await getUsersMissingDailyNotification(
                allUserIds,
                NotificationType.MAINTENANCE_DUE,
                part.id,
                dailyKey,
                companyId
            );

            if (usersToNotify.length > 0) {
                await createBulkNotifications(
                    usersToNotify,
                    NotificationType.MAINTENANCE_DUE,
                    `Upcoming: ${part.name}`,
                    `${part.name} maintenance due in ${daysUntilDue} days (${facilityName} -> ${systemName})`,
                    metadata,
                    companyId
                );
                upcomingCount += usersToNotify.length;
            }
        }
    }

    logger.info('Notifications generated', { upcomingCount, overdueCount });

    // Running Hours based notifications
    let hoursUpcoming = 0;
    let hoursOverdue = 0;

    const partsWithRunningHours = await prisma.part.findMany({
        where: {
            runningHoursEnabled: true,
            nextMaintenanceHours: { not: null },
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
                        include: { company: true }
                    }
                }
            },
            assignments: {
                include: {
                    user: { select: { id: true, name: true } }
                }
            }
        }
    });

    for (const part of partsWithRunningHours) {
        if (part.nextMaintenanceHours === null) continue;

        const hoursRemaining = part.nextMaintenanceHours - part.currentRunningHours;
        const facilityName = part.system.facility.name;
        const systemName = part.system.name;
        const companyId = part.system.facility.companyId;

        const assignedUserIds = part.assignments.map(a => a.user.id);
        const companyAdmins = await prisma.user.findMany({
            where: {
                companyId,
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
            dailyKey,
            partName: part.name,
            facilityName,
            systemName,
            currentRunningHours: part.currentRunningHours,
            nextMaintenanceHours: part.nextMaintenanceHours,
            hoursRemaining: Math.round(hoursRemaining)
        };

        if (hoursRemaining <= 0) {
            // Hours OVERDUE
            const usersToNotify = await getUsersMissingDailyNotification(
                allUserIds,
                NotificationType.RUNNING_HOURS_OVERDUE,
                part.id,
                dailyKey,
                companyId
            );

            if (usersToNotify.length > 0) {
                await createBulkNotifications(
                    usersToNotify,
                    NotificationType.RUNNING_HOURS_OVERDUE,
                    `Hours Overdue: ${part.name}`,
                    `${part.name} running hours maintenance is ${Math.abs(Math.round(hoursRemaining))} hours overdue (${facilityName} -> ${systemName})`,
                    metadata,
                    companyId
                );
                hoursOverdue += usersToNotify.length;
            }
        } else if (hoursRemaining <= part.warningHoursBefore) {
            // Hours WARNING
            const usersToNotify = await getUsersMissingDailyNotification(
                allUserIds,
                NotificationType.RUNNING_HOURS_DUE,
                part.id,
                dailyKey,
                companyId
            );

            if (usersToNotify.length > 0) {
                await createBulkNotifications(
                    usersToNotify,
                    NotificationType.RUNNING_HOURS_DUE,
                    `Upcoming (Hours): ${part.name}`,
                    `${part.name} running hours maintenance due in ${Math.round(hoursRemaining)} hours (${facilityName} -> ${systemName})`,
                    metadata,
                    companyId
                );
                hoursUpcoming += usersToNotify.length;
            }
        }
    }

    logger.info('Running hours notifications generated', { hoursUpcoming, hoursOverdue });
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
        ? `Approved: ${record.part.name}`
        : `Rejected: ${record.part.name}`;

    const message = status === 'APPROVED'
        ? `${record.part.name} maintenance record approved by ${reviewerName}`
        : `${record.part.name} maintenance record rejected by ${reviewerName}`;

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
