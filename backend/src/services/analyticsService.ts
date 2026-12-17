/**
 * Analytics Service - Ultra Premium Admin Dashboard
 * Business logic for platform-level analytics
 */

import { FeedbackStatus } from '@prisma/client';
import { prisma } from '../config/database';
import { ACTOR_ACTIVITY_WHERE } from '../config/activityEventRegistry';
import {
    OverviewStats,
    UserAnalyticsData,
    WorksAnalyticsData,
    UserFullDetails,
    FeedbackAnalyticsData,
    ActivityLogsData,
    CompanyUsersData,
    PeriodType
} from '../types/analytics';

// ============================================
// HELPER FUNCTIONS
// ============================================

function getDateRange(period: PeriodType): { startDate: Date; endDate: Date } {
    const endDate = new Date();
    const days = period === '7d' ? 7 : period === '30d' ? 30 : 90;
    const startDate = new Date(endDate.getTime() - days * 24 * 60 * 60 * 1000);
    return { startDate, endDate };
}

function formatDate(date: Date): string {
    return date.toISOString().split('T')[0];
}

function formatMonth(date: Date): string {
    return date.toISOString().slice(0, 7); // YYYY-MM
}

function fillDailyGaps(
    data: Array<{ date: string; count: number }>,
    startDate: Date,
    endDate: Date
): Array<{ date: string; count: number }> {
    const result: Array<{ date: string; count: number }> = [];
    const dataMap = new Map(data.map(d => [d.date, d.count]));

    const current = new Date(startDate);
    while (current <= endDate) {
        const dateStr = formatDate(current);
        result.push({
            date: dateStr,
            count: dataMap.get(dateStr) || 0
        });
        current.setDate(current.getDate() + 1);
    }

    return result;
}

function fillMonthlyGaps(
    data: Array<{ month: string; count: number }>,
    months: number
): Array<{ month: string; count: number }> {
    const result: Array<{ month: string; count: number }> = [];
    const dataMap = new Map(data.map(d => [d.month, d.count]));

    const endDate = new Date();
    for (let i = months - 1; i >= 0; i--) {
        const date = new Date(endDate.getFullYear(), endDate.getMonth() - i, 1);
        const monthStr = formatMonth(date);
        result.push({
            month: monthStr,
            count: dataMap.get(monthStr) || 0
        });
    }

    return result;
}

// ============================================
// OVERVIEW ANALYTICS
// ============================================

export async function getOverviewStats(): Promise<OverviewStats> {
    const now = new Date();
    const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const [
        totalUsers,
        activeUsers24h,
        totalTenants,
        totalWorks,
        worksThisMonth
    ] = await Promise.all([
        prisma.user.count({
            where: { deletedAt: null }
        }),
        prisma.activityLog.groupBy({
            by: ['userId'],
            where: {
                createdAt: { gte: last24h },
                userId: { not: null },
                AND: [ACTOR_ACTIVITY_WHERE],
            },
            _count: true
        }).then(groups => groups.length),
        prisma.company.count(),
        prisma.workOrder.count(),
        prisma.workOrder.count({
            where: {
                createdAt: { gte: startOfMonth }
            }
        })
    ]);

    return {
        totalUsers,
        activeUsers24h,
        totalTenants,
        totalWorks,
        worksThisMonth
    };
}

// ============================================
// USER ANALYTICS
// ============================================

export async function getUsersAnalytics(period: PeriodType): Promise<UserAnalyticsData> {
    const { startDate, endDate } = getDateRange(period);
    // Daily Active Users (DAU) - last 30 days regardless of period
    // NOTE: Column names are camelCase in DB (no @map in Prisma schema), so must be double-quoted
    const dauStartDate = new Date(endDate.getTime() - 30 * 24 * 60 * 60 * 1000);
    const dailyActiveRaw = await prisma.$queryRaw<Array<{ date: string; count: bigint }>>`
        SELECT DATE("createdAt")::text as date, COUNT(DISTINCT "userId") as count
        FROM activity_logs
        WHERE "createdAt" >= ${dauStartDate}
          AND "outcome" IS DISTINCT FROM 'FAILURE'
        GROUP BY DATE("createdAt")
        ORDER BY date ASC
    `;

    // Monthly Active Users (MAU) - last 3 months (90 days)
    const mauStartDate = new Date(endDate.getTime() - 90 * 24 * 60 * 60 * 1000);
    const monthlyActiveRaw = await prisma.$queryRaw<Array<{ month: string; count: bigint }>>`
        SELECT TO_CHAR("createdAt", 'YYYY-MM') as month, COUNT(DISTINCT "userId") as count
        FROM activity_logs
        WHERE "createdAt" >= ${mauStartDate}
          AND "outcome" IS DISTINCT FROM 'FAILURE'
        GROUP BY TO_CHAR("createdAt", 'YYYY-MM')
        ORDER BY month ASC
    `;

    // New users trend - daily for the selected period
    const newUsersRaw = await prisma.$queryRaw<Array<{ date: string; count: bigint }>>`
        SELECT DATE("createdAt")::text as date, COUNT(*) as count
        FROM users
        WHERE "createdAt" >= ${startDate}
          AND "deletedAt" IS NULL
        GROUP BY DATE("createdAt")
        ORDER BY date ASC
    `;

    return {
        dailyActive: fillDailyGaps(
            dailyActiveRaw.map(d => ({ date: d.date, count: Number(d.count) })),
            dauStartDate,
            endDate
        ),
        monthlyActive: fillMonthlyGaps(
            monthlyActiveRaw.map(d => ({ month: d.month, count: Number(d.count) })),
            3
        ),
        newUsers: fillDailyGaps(
            newUsersRaw.map(d => ({ date: d.date, count: Number(d.count) })),
            startDate,
            endDate
        )
    };
}

// ============================================
// USER DETAILS
// ============================================

export async function getUserDetails(userId: string): Promise<UserFullDetails | null> {
    const user = await prisma.user.findUnique({
        where: { id: userId, deletedAt: null },
        select: {
            id: true,
            email: true,
            name: true,
            role: true,
            status: true,
            isActive: true,
            createdAt: true,
            companyId: true,
            company: {
                select: {
                    id: true,
                    name: true,
                    subdomain: true
                }
            }
        }
    });

    if (!user) {
        return null;
    }

    // Get user's last login from activity logs or refresh tokens
    const lastLoginLog = await prisma.activityLog.findFirst({
        where: {
            userId: user.id,
            action: 'LOGIN',
            AND: [ACTOR_ACTIVITY_WHERE],
        },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true }
    });

    // Companies (currently single company per user, but prepared for multi-tenant)
    const companies = [user.company];

    // Assigned work orders
    const assignedWorks = await prisma.workOrder.findMany({
        where: { assignedToId: userId, deletedAt: null },
        select: {
            id: true,
            workOrderNumber: true,
            title: true,
            status: true,
            priority: true,
            createdAt: true,
            completedDate: true
        },
        orderBy: { createdAt: 'desc' },
        take: 50
    });

    // Created work orders
    const createdWorks = await prisma.workOrder.findMany({
        where: { createdById: userId, deletedAt: null },
        select: {
            id: true,
            workOrderNumber: true,
            title: true,
            status: true,
            priority: true,
            createdAt: true,
            completedDate: true
        },
        orderBy: { createdAt: 'desc' },
        take: 50
    });

    // Completed work orders
    const completedWorks = await prisma.workOrder.findMany({
        where: {
            completedById: userId,
            deletedAt: null,
            status: 'COMPLETED'
        },
        select: {
            id: true,
            workOrderNumber: true,
            title: true,
            status: true,
            priority: true,
            createdAt: true,
            completedDate: true
        },
        orderBy: { completedDate: 'desc' },
        take: 50
    });

    // Recent activity logs (last 30 days)
    const last30Days = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const activityLogs = await prisma.activityLog.findMany({
        where: {
            userId: userId,
            createdAt: { gte: last30Days },
            AND: [ACTOR_ACTIVITY_WHERE],
        },
        select: {
            id: true,
            action: true,
            entityType: true,
            description: true,
            createdAt: true
        },
        orderBy: { createdAt: 'desc' },
        take: 100
    });

    // Activity graph - daily activity counts for last 30 days
    const activityGraphRaw = await prisma.$queryRaw<Array<{ date: string; count: bigint }>>`
        SELECT DATE("createdAt")::text as date, COUNT(*) as count
        FROM activity_logs
        WHERE "userId" = ${userId}
          AND "createdAt" >= ${last30Days}
          AND "outcome" IS DISTINCT FROM 'FAILURE'
        GROUP BY DATE("createdAt")
        ORDER BY date ASC
    `;

    const activityGraph = fillDailyGaps(
        activityGraphRaw.map(d => ({ date: d.date, count: Number(d.count) })),
        last30Days,
        new Date()
    );

    return {
        user: {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
            status: user.status,
            isActive: user.isActive,
            createdAt: user.createdAt,
            lastLoginAt: lastLoginLog?.createdAt || null
        },
        companies,
        assignedWorks,
        createdWorks,
        completedWorks,
        activityLogs,
        activityGraph
    };
}

// ============================================
// WORKS ANALYTICS
// ============================================

export async function getWorksAnalytics(period: PeriodType): Promise<WorksAnalyticsData> {
    const { startDate, endDate } = getDateRange(period);

    // Daily creation trend
    // NOTE: Column names are camelCase in DB (no @map in Prisma schema), so must be double-quoted
    const creationTrendRaw = await prisma.$queryRaw<Array<{ date: string; count: bigint }>>`
        SELECT DATE("createdAt")::text as date, COUNT(*) as count
        FROM work_orders
        WHERE "createdAt" >= ${startDate}
          AND "deletedAt" IS NULL
        GROUP BY DATE("createdAt")
        ORDER BY date ASC
    `;

    // Status distribution
    const statusDistribution = await prisma.workOrder.groupBy({
        by: ['status'],
        where: {
            createdAt: { gte: startDate },
            deletedAt: null
        },
        _count: true
    });

    // Priority distribution
    const priorityDistribution = await prisma.workOrder.groupBy({
        by: ['priority'],
        where: {
            createdAt: { gte: startDate },
            deletedAt: null
        },
        _count: true
    });

    // Average completion time (in hours) for completed works
    const completedWorks = await prisma.workOrder.findMany({
        where: {
            status: 'COMPLETED',
            completedDate: { not: null },
            createdAt: { gte: startDate },
            deletedAt: null
        },
        select: {
            createdAt: true,
            completedDate: true
        }
    });

    // A completion dated before creation is bad data: leave it out of the average instead of pulling it below zero.
    const validWorks = completedWorks.filter(work => work.completedDate && work.completedDate >= work.createdAt);
    let avgCompletionTime: number | null = null;
    if (validWorks.length > 0) {
        const totalHours = validWorks.reduce((sum, work) => {
            return sum + (work.completedDate!.getTime() - work.createdAt.getTime()) / (1000 * 60 * 60);
        }, 0);
        avgCompletionTime = Math.round(totalHours / validWorks.length * 10) / 10; // Round to 1 decimal
    }

    return {
        creationTrend: fillDailyGaps(
            creationTrendRaw.map(d => ({ date: d.date, count: Number(d.count) })),
            startDate,
            endDate
        ),
        statusDistribution: statusDistribution.map(s => ({
            status: s.status,
            count: s._count
        })),
        priorityDistribution: priorityDistribution.map(p => ({
            priority: p.priority,
            count: p._count
        })),
        avgCompletionTime
    };
}

// ============================================
// FEEDBACK ANALYTICS
// ============================================

export async function getFeedbackAnalytics(
    page: number,
    limit: number,
    filters: { companyId?: string; status?: FeedbackStatus } = {},
): Promise<FeedbackAnalyticsData> {
    const skip = (page - 1) * limit;
    const where = {
        ...(filters.companyId ? { companyId: filters.companyId } : {}),
        ...(filters.status ? { status: filters.status } : {}),
    };

    const [feedbacks, totalCount] = await Promise.all([
        prisma.feedback.findMany({
            where,
            skip,
            take: limit,
            orderBy: { createdAt: 'desc' },
            include: {
                user: {
                    select: {
                        id: true,
                        name: true,
                        email: true
                    }
                },
                company: {
                    select: {
                        id: true,
                        name: true,
                        subdomain: true
                    }
                }
            }
        }),
        prisma.feedback.count({ where })
    ]);

    return {
        feedbacks: feedbacks.map(f => ({
            id: f.id,
            type: f.type,
            title: f.title,
            description: f.description,
            status: f.status,
            adminNote: f.adminNote,
            createdAt: f.createdAt,
            updatedAt: f.updatedAt,
            user: f.user,
            company: f.company
        })),
        totalCount,
        page,
        totalPages: Math.ceil(totalCount / limit)
    };
}

// ============================================
// ACTIVITY LOGS
// ============================================

export async function getActivityLogs(
    limit: number,
    userId?: string,
    action?: string,
    startDate?: Date,
    endDate?: Date,
    options: { supportSafe?: boolean } = {},
): Promise<ActivityLogsData> {
    // An operator reading the log sees failed sign-ins too, marked by their outcome (review Y-6).
    const where: any = {};

    if (userId) where.userId = userId;
    if (action) where.action = action;
    if (startDate || endDate) {
        where.createdAt = {};
        if (startDate) where.createdAt.gte = startDate;
        if (endDate) where.createdAt.lte = endDate;
    }

    const [logs, totalCount] = await Promise.all([
        prisma.activityLog.findMany({
            where,
            take: limit,
            orderBy: { createdAt: 'desc' },
            include: {
                user: {
                    select: {
                        id: true,
                        name: true,
                        email: true
                    }
                },
                company: {
                    select: {
                        id: true,
                        name: true
                    }
                }
            }
        }),
        prisma.activityLog.count({ where })
    ]);

    const supportSafe = options.supportSafe === true;

    return {
        logs: logs.map(log => ({
            id: log.id,
            action: log.action,
            entityType: log.entityType,
            entityId: log.entityId,
            description: supportSafe ? 'Activity recorded' : log.description,
            metadata: supportSafe ? null : log.metadata,
            ipAddress: supportSafe ? null : log.ipAddress,
            outcome: log.outcome,
            createdAt: log.createdAt,
            user: log.user
                ? supportSafe
                    ? { id: log.user.id, name: 'User', email: '' }
                    : log.user
                : null,
            company: log.company
        })),
        totalCount
    };
}

// ============================================
// COMPANY USERS ANALYTICS
// ============================================

export async function getCompanyUsersAnalytics(companyId: string): Promise<CompanyUsersData | null> {
    // Verify company exists
    const company = await prisma.company.findUnique({
        where: { id: companyId },
        select: {
            id: true,
            name: true
        }
    });

    if (!company) {
        return null;
    }

    // Get users with stats
    const users = await prisma.user.findMany({
        where: {
            companyId,
            deletedAt: null
        },
        select: {
            id: true,
            email: true,
            name: true,
            role: true,
            isActive: true,
            createdAt: true
        },
        orderBy: { createdAt: 'desc' }
    });

    // Get last activity for each user
    const userIds = users.map(u => u.id);

    // Last activity timestamp for each user
    const lastActivityMap = new Map<string, Date>();
    if (userIds.length > 0) {
        // Use Prisma's safe query to avoid SQL injection
        const lastActivities = await prisma.activityLog.groupBy({
            by: ['userId'],
            where: {
                userId: { in: userIds },
                AND: [ACTOR_ACTIVITY_WHERE],
            },
            _max: {
                createdAt: true
            }
        });
        lastActivities.forEach(la => {
            // V7.2 (R8): ActivityLog.userId became nullable (SetNull on user delete).
            // Skip orphaned activity logs from deleted users.
            if (la.userId && la._max.createdAt) {
                lastActivityMap.set(la.userId, la._max.createdAt);
            }
        });
    }

    // Work counts for each user
    const assignedWorkCounts = await prisma.workOrder.groupBy({
        by: ['assignedToId'],
        where: {
            assignedToId: { in: userIds },
            deletedAt: null
        },
        _count: true
    });
    const assignedWorkMap = new Map(
        assignedWorkCounts.map(a => [a.assignedToId!, a._count])
    );

    const createdWorkCounts = await prisma.workOrder.groupBy({
        by: ['createdById'],
        where: {
            createdById: { in: userIds },
            deletedAt: null
        },
        _count: true
    });
    const createdWorkMap = new Map(
        createdWorkCounts.filter(c => c.createdById).map(c => [c.createdById as string, c._count])
    );

    const completedWorkCounts = await prisma.workOrder.groupBy({
        by: ['completedById'],
        where: {
            completedById: { in: userIds },
            deletedAt: null,
            status: 'COMPLETED'
        },
        _count: true
    });
    const completedWorkMap = new Map(
        completedWorkCounts.map(c => [c.completedById!, c._count])
    );

    const usersWithStats = users.map(user => ({
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        isActive: user.isActive,
        createdAt: user.createdAt,
        lastActivityAt: lastActivityMap.get(user.id) || null,
        assignedWorkCount: assignedWorkMap.get(user.id) || 0,
        createdWorkCount: createdWorkMap.get(user.id) || 0,
        completedWorkCount: completedWorkMap.get(user.id) || 0
    }));

    return {
        companyId: company.id,
        companyName: company.name,
        users: usersWithStats,
        totalUsers: users.length,
        activeUsers: users.filter(u => u.isActive).length
    };
}
