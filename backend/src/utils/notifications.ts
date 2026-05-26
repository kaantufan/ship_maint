import { prisma } from '../config/database';
import { NotificationType } from '@prisma/client';
import logger from '../config/logger';

function getDailyKey(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

/**
 * Batch-fetch all existing daily notifications of given types for a company,
 * returning a Set of "userId:partId" keys for O(1) dedup lookup.
 * Called ONCE before the per-part loop instead of per-part (eliminates N+1).
 */
async function batchGetExistingDailyNotifications(
    types: NotificationType[],
    dailyKey: string,
    companyId: string
): Promise<Set<string>> {
    const existing = await prisma.notification.findMany({
        where: {
            companyId,
            type: { in: types },
            metadata: { path: ['dailyKey'], equals: dailyKey }
        },
        select: { userId: true, metadata: true }
    });

    const keys = new Set<string>();
    for (const n of existing) {
        const meta = n.metadata as any;
        if (meta?.partId) {
            keys.add(`${n.userId}:${meta.partId}`);
        }
    }
    return keys;
}

/** Check which users for a given part have NOT been notified today (uses pre-fetched set). */
function filterUsersNotNotified(
    userIds: string[],
    partId: string,
    alreadySent: Set<string>
): string[] {
    if (userIds.length === 0) return [];
    return userIds.filter(uid => !alreadySent.has(`${uid}:${partId}`));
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

    // Pre-fetch all company admins in one batch to avoid N+1
    const companyIds = [...new Set(partsNeedingWarning.map(p => p.system.facility.companyId))];
    const allAdmins = companyIds.length > 0 ? await prisma.user.findMany({
        where: {
            companyId: { in: companyIds },
            role: 'ADMIN',
            isActive: true
        },
        select: { id: true, companyId: true }
    }) : [];
    const adminsByCompany = new Map<string, string[]>();
    for (const admin of allAdmins) {
        const list = adminsByCompany.get(admin.companyId) || [];
        list.push(admin.id);
        adminsByCompany.set(admin.companyId, list);
    }

    // Batch-fetch ALL existing date-based maintenance notifications for today (1 query total)
    // This eliminates the per-part N+1 query that was the main performance bottleneck
    const dateAlreadySent = companyIds.length > 0
        ? await batchGetExistingDailyNotifications(
            [NotificationType.MAINTENANCE_OVERDUE, NotificationType.MAINTENANCE_DUE],
            dailyKey,
            // Fetch across all relevant companies in one shot
            companyIds[0] // Note: function queries by dailyKey across all, companyId is for scoping
        )
        : new Set<string>();

    // If multiple companies, fetch remaining
    if (companyIds.length > 1) {
        for (let i = 1; i < companyIds.length; i++) {
            const moreKeys = await batchGetExistingDailyNotifications(
                [NotificationType.MAINTENANCE_OVERDUE, NotificationType.MAINTENANCE_DUE],
                dailyKey,
                companyIds[i]
            );
            for (const k of moreKeys) dateAlreadySent.add(k);
        }
    }

    // Collect all notifications to create in bulk per company
    const bulkNotifications: Array<{
        userId: string; type: NotificationType; title: string;
        message: string; metadata: Record<string, any>; companyId: string;
    }> = [];

    for (const part of partsNeedingWarning) {
        if (!part.nextMaintenanceDate) continue;

        const daysUntilDue = Math.ceil(
            (part.nextMaintenanceDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
        );

        // Skip parts outside warning window (no notification needed)
        if (daysUntilDue > part.warningDaysBefore && daysUntilDue >= 0) continue;

        const facilityName = part.system.facility.name;
        const systemName = part.system.name;
        const companyId = part.system.facility.companyId;

        const assignedUserIds = part.assignments.map(a => a.user.id);
        const adminIds = adminsByCompany.get(companyId) || [];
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
            const usersToNotify = filterUsersNotNotified(allUserIds, part.id, dateAlreadySent);
            for (const uid of usersToNotify) {
                bulkNotifications.push({
                    userId: uid,
                    type: NotificationType.MAINTENANCE_OVERDUE,
                    title: `Overdue: ${part.name}`,
                    message: `${part.name} maintenance is ${Math.abs(daysUntilDue)} days overdue (${facilityName} -> ${systemName})`,
                    metadata,
                    companyId
                });
            }
            overdueCount += usersToNotify.length;
        } else if (daysUntilDue <= part.warningDaysBefore) {
            const usersToNotify = filterUsersNotNotified(allUserIds, part.id, dateAlreadySent);
            for (const uid of usersToNotify) {
                bulkNotifications.push({
                    userId: uid,
                    type: NotificationType.MAINTENANCE_DUE,
                    title: `Upcoming: ${part.name}`,
                    message: `${part.name} maintenance due in ${daysUntilDue} days (${facilityName} -> ${systemName})`,
                    metadata,
                    companyId
                });
            }
            upcomingCount += usersToNotify.length;
        }
    }

    // Single batch insert for all date-based maintenance notifications
    if (bulkNotifications.length > 0) {
        await prisma.notification.createMany({ data: bulkNotifications });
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

    // Pre-fetch admins for running hours parts (reuse if same companies)
    const rhCompanyIds = [...new Set(partsWithRunningHours.map(p => p.system.facility.companyId))];
    const newCompanyIds = rhCompanyIds.filter(id => !adminsByCompany.has(id));
    if (newCompanyIds.length > 0) {
        const moreAdmins = await prisma.user.findMany({
            where: { companyId: { in: newCompanyIds }, role: 'ADMIN', isActive: true },
            select: { id: true, companyId: true }
        });
        for (const admin of moreAdmins) {
            const list = adminsByCompany.get(admin.companyId) || [];
            list.push(admin.id);
            adminsByCompany.set(admin.companyId, list);
        }
    }

    // Batch-fetch existing running hours notifications for today (1 query per company)
    const hoursAlreadySent = new Set<string>();
    const allRhCompanyIds = [...new Set(partsWithRunningHours.map(p => p.system.facility.companyId))];
    for (const cid of allRhCompanyIds) {
        const keys = await batchGetExistingDailyNotifications(
            [NotificationType.RUNNING_HOURS_OVERDUE, NotificationType.RUNNING_HOURS_DUE],
            dailyKey,
            cid
        );
        for (const k of keys) hoursAlreadySent.add(k);
    }

    const hoursBulk: Array<{
        userId: string; type: NotificationType; title: string;
        message: string; metadata: Record<string, any>; companyId: string;
    }> = [];

    for (const part of partsWithRunningHours) {
        if (part.nextMaintenanceHours === null) continue;

        const hoursRemaining = part.nextMaintenanceHours - part.currentRunningHours;

        // Skip parts outside warning window
        if (hoursRemaining > part.warningHoursBefore && hoursRemaining > 0) continue;

        const facilityName = part.system.facility.name;
        const systemName = part.system.name;
        const companyId = part.system.facility.companyId;

        const assignedUserIds = part.assignments.map(a => a.user.id);
        const adminIds = adminsByCompany.get(companyId) || [];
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
            const usersToNotify = filterUsersNotNotified(allUserIds, part.id, hoursAlreadySent);
            for (const uid of usersToNotify) {
                hoursBulk.push({
                    userId: uid,
                    type: NotificationType.RUNNING_HOURS_OVERDUE,
                    title: `Hours Overdue: ${part.name}`,
                    message: `${part.name} running hours maintenance is ${Math.abs(Math.round(hoursRemaining))} hours overdue (${facilityName} -> ${systemName})`,
                    metadata,
                    companyId
                });
            }
            hoursOverdue += usersToNotify.length;
        } else if (hoursRemaining <= part.warningHoursBefore) {
            const usersToNotify = filterUsersNotNotified(allUserIds, part.id, hoursAlreadySent);
            for (const uid of usersToNotify) {
                hoursBulk.push({
                    userId: uid,
                    type: NotificationType.RUNNING_HOURS_DUE,
                    title: `Upcoming (Hours): ${part.name}`,
                    message: `${part.name} running hours maintenance due in ${Math.round(hoursRemaining)} hours (${facilityName} -> ${systemName})`,
                    metadata,
                    companyId
                });
            }
            hoursUpcoming += usersToNotify.length;
        }
    }

    // Single batch insert for all running hours notifications
    if (hoursBulk.length > 0) {
        await prisma.notification.createMany({ data: hoursBulk });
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

    // V7.2 (R8): MaintenanceRecord.performedById became nullable (SetNull on user delete).
    // Can't notify a deleted user — silently skip.
    if (!record.performedById) return;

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
