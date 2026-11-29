import { prisma } from '../config/database';
import { NotificationType, Prisma } from '@prisma/client';
import logger from '../config/logger';

function getDailyKey(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

/** Parts read per query by the cron scanners, so memory stays bounded however many tenants exist. */
export const PART_SCAN_BATCH_SIZE = 500;

/**
 * Parts the cron scanners may act on: live part/system/facility, an ACTIVE (not archived)
 * facility, and a company that is active, not suspended and within its subscription.
 */
export function schedulablePartWhere(now: Date): Prisma.PartWhereInput {
    return {
        deletedAt: null,
        system: {
            deletedAt: null,
            facility: {
                deletedAt: null,
                isActive: true,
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
    };
}

/** Active admins of the given companies, merged into `cache` (a company with none caches []). */
export async function loadCompanyAdmins(companyIds: string[], cache: Map<string, string[]>): Promise<void> {
    const missing = [...new Set(companyIds)].filter(id => !cache.has(id));
    if (missing.length === 0) return;
    const admins = await prisma.user.findMany({
        where: { companyId: { in: missing }, role: 'ADMIN', isActive: true, deletedAt: null },
        select: { id: true, companyId: true }
    });
    for (const id of missing) cache.set(id, []);
    for (const admin of admins) cache.set(admin.companyId, [...(cache.get(admin.companyId) ?? []), admin.id]);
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
    // dailyKey is the local calendar day, so the day start bounds the scan (and lets createdAt be indexed).
    const [year, month, day] = dailyKey.split('-').map(Number);
    const existing = await prisma.notification.findMany({
        where: {
            companyId,
            type: { in: types },
            createdAt: { gte: new Date(year, month - 1, day) },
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

    // Scan runs outside any request, so it uses the unscoped client by design. Every row it
    // writes takes companyId from the facility of the part being processed, never from another row.
    const adminsByCompany = new Map<string, string[]>();
    const sentByCompany = new Map<string, Set<string>>();

    // Per-company "already notified today" keys, fetched the first time a company is seen.
    const alreadySentFor = async (types: NotificationType[], cache: Map<string, Set<string>>, companyIds: string[]) => {
        for (const cid of new Set(companyIds)) {
            if (!cache.has(cid)) cache.set(cid, await batchGetExistingDailyNotifications(types, dailyKey, cid));
        }
    };

    let upcomingCount = 0;
    let overdueCount = 0;

    // Date-based notifications, in keyset-paginated batches
    let cursor: string | undefined;
    for (;;) {
        const parts = await prisma.part.findMany({
            where: { nextMaintenanceDate: { not: null }, ...schedulablePartWhere(now) },
            select: {
                id: true,
                name: true,
                nextMaintenanceDate: true,
                warningDaysBefore: true,
                system: { select: { name: true, facility: { select: { name: true, companyId: true } } } },
                assignments: { select: { user: { select: { id: true } } } }
            },
            orderBy: { id: 'asc' },
            take: PART_SCAN_BATCH_SIZE,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {})
        });
        if (parts.length === 0) break;
        cursor = parts[parts.length - 1].id;

        const batchCompanyIds = parts.map(p => p.system.facility.companyId);
        await loadCompanyAdmins(batchCompanyIds, adminsByCompany);
        const dateTypes = [NotificationType.MAINTENANCE_OVERDUE, NotificationType.MAINTENANCE_DUE];
        await alreadySentFor(dateTypes, sentByCompany, batchCompanyIds);

        const bulkNotifications: Array<{
            userId: string; type: NotificationType; title: string;
            message: string; metadata: Prisma.InputJsonObject; companyId: string;
        }> = [];

        for (const part of parts) {
            if (!part.nextMaintenanceDate) continue;

            const daysUntilDue = Math.ceil(
                (part.nextMaintenanceDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
            );

            // Skip parts outside warning window (no notification needed)
            if (daysUntilDue > part.warningDaysBefore && daysUntilDue >= 0) continue;

            const facilityName = part.system.facility.name;
            const systemName = part.system.name;
            const companyId = part.system.facility.companyId;
            const dateAlreadySent = sentByCompany.get(companyId)!;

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
                        metadata: {
                            ...metadata,
                            i18nKey: 'notifications.events.maintenanceOverdue',
                            i18nParams: { part: part.name, facility: facilityName, system: systemName, days: Math.abs(daysUntilDue) },
                        },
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
                        metadata: {
                            ...metadata,
                            i18nKey: 'notifications.events.maintenanceDue',
                            i18nParams: { part: part.name, facility: facilityName, system: systemName, days: daysUntilDue },
                        },
                        companyId
                    });
                }
                upcomingCount += usersToNotify.length;
            }
        }

        // One batch insert per page of parts
        if (bulkNotifications.length > 0) {
            await prisma.notification.createMany({ data: bulkNotifications });
        }
        if (parts.length < PART_SCAN_BATCH_SIZE) break;
    }

    logger.info('Notifications generated', { upcomingCount, overdueCount });

    // Running Hours based notifications
    let hoursUpcoming = 0;
    let hoursOverdue = 0;
    const hoursSentByCompany = new Map<string, Set<string>>();

    let hoursCursor: string | undefined;
    for (;;) {
        const parts = await prisma.part.findMany({
            where: { runningHoursEnabled: true, nextMaintenanceHours: { not: null }, ...schedulablePartWhere(now) },
            select: {
                id: true,
                name: true,
                currentRunningHours: true,
                nextMaintenanceHours: true,
                warningHoursBefore: true,
                system: { select: { name: true, facility: { select: { name: true, companyId: true } } } },
                assignments: { select: { user: { select: { id: true } } } }
            },
            orderBy: { id: 'asc' },
            take: PART_SCAN_BATCH_SIZE,
            ...(hoursCursor ? { cursor: { id: hoursCursor }, skip: 1 } : {})
        });
        if (parts.length === 0) break;
        hoursCursor = parts[parts.length - 1].id;

        const batchCompanyIds = parts.map(p => p.system.facility.companyId);
        await loadCompanyAdmins(batchCompanyIds, adminsByCompany);
        await alreadySentFor(
            [NotificationType.RUNNING_HOURS_OVERDUE, NotificationType.RUNNING_HOURS_DUE],
            hoursSentByCompany,
            batchCompanyIds
        );

        const hoursBulk: Array<{
            userId: string; type: NotificationType; title: string;
            message: string; metadata: Prisma.InputJsonObject; companyId: string;
        }> = [];

        for (const part of parts) {
            if (part.nextMaintenanceHours === null) continue;

            const hoursRemaining = part.nextMaintenanceHours - part.currentRunningHours;

            // Skip parts outside warning window
            if (hoursRemaining > part.warningHoursBefore && hoursRemaining > 0) continue;

            const facilityName = part.system.facility.name;
            const systemName = part.system.name;
            const companyId = part.system.facility.companyId;
            const hoursAlreadySent = hoursSentByCompany.get(companyId)!;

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
                        metadata: {
                            ...metadata,
                            i18nKey: 'notifications.events.runningHoursOverdue',
                            i18nParams: { part: part.name, facility: facilityName, system: systemName, hours: Math.abs(Math.round(hoursRemaining)) },
                        },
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
                        metadata: {
                            ...metadata,
                            i18nKey: 'notifications.events.runningHoursDue',
                            i18nParams: { part: part.name, facility: facilityName, system: systemName, hours: Math.round(hoursRemaining) },
                        },
                        companyId
                    });
                }
                hoursUpcoming += usersToNotify.length;
            }
        }

        if (hoursBulk.length > 0) {
            await prisma.notification.createMany({ data: hoursBulk });
        }
        if (parts.length < PART_SCAN_BATCH_SIZE) break;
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
