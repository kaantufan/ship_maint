/**
 * Analytics Types - Ultra Premium Admin Dashboard
 * Platform-level analytics type definitions
 */

// ============================================
// REQUEST TYPES
// ============================================

export type PeriodType = '7d' | '30d' | '90d';

export type OverviewQueryParams = Record<string, never>;

export interface UsersAnalyticsQueryParams {
    period?: PeriodType;
}

export interface WorksAnalyticsQueryParams {
    period?: PeriodType;
}

export interface FeedbackQueryParams {
    limit?: string;
    page?: string;
}

export interface ActivityLogsQueryParams {
    limit?: string;
    userId?: string;
    action?: string;
    startDate?: string;
    endDate?: string;
}

// ============================================
// RESPONSE TYPES
// ============================================

export interface AnalyticsOverviewResponse {
    success: boolean;
    data: {
        totalUsers: number;
        activeUsers24h: number;
        totalTenants: number;
        totalWorks: number;
        worksThisMonth: number;
    };
}

export interface DailyActiveData {
    date: string;
    count: number;
}

export interface MonthlyActiveData {
    month: string;
    count: number;
}

export interface NewUsersData {
    date: string;
    count: number;
}

export interface UsersAnalyticsResponse {
    success: boolean;
    data: {
        dailyActive: DailyActiveData[];
        monthlyActive: MonthlyActiveData[];
        newUsers: NewUsersData[];
    };
}

export interface CompanyBasicInfo {
    id: string;
    name: string;
    subdomain: string;
}

export interface WorkOrderBasicInfo {
    id: string;
    workOrderNumber: string;
    title: string;
    status: string;
    priority: string;
    createdAt: Date;
    completedDate?: Date | null;
}

export interface ActivityLogBasicInfo {
    id: string;
    action: string;
    entityType: string;
    description: string;
    createdAt: Date;
}

export interface UserDailyActivity {
    date: string;
    count: number;
}

export interface UserDetailsResponse {
    success: boolean;
    data: {
        user: {
            id: string;
            email: string;
            name: string;
            role: string;
            status: string;
            isActive: boolean;
            createdAt: Date;
            lastLoginAt?: Date | null;
        };
        companies: CompanyBasicInfo[];
        assignedWorks: WorkOrderBasicInfo[];
        createdWorks: WorkOrderBasicInfo[];
        completedWorks: WorkOrderBasicInfo[];
        activityLogs: ActivityLogBasicInfo[];
        activityGraph: UserDailyActivity[];
    };
}

export interface CreationTrendData {
    date: string;
    count: number;
}

export interface StatusDistributionData {
    status: string;
    count: number;
}

export interface PriorityDistributionData {
    priority: string;
    count: number;
}

export interface WorksAnalyticsResponse {
    success: boolean;
    data: {
        creationTrend: CreationTrendData[];
        statusDistribution: StatusDistributionData[];
        priorityDistribution: PriorityDistributionData[];
        avgCompletionTime: number | null; // in hours
    };
}

export interface FeedbackBasicInfo {
    id: string;
    type: string;
    title: string;
    description: string;
    status: string;
    adminNote: string | null;
    createdAt: Date;
    updatedAt: Date;
    /** Nullable since V7.2 (R8): Feedback.userId became SetNull on user soft-delete.
     *  Consumers should display `user?.name ?? 'Deleted user'` */
    user: {
        id: string;
        name: string;
        email: string;
    } | null;
    company: {
        id: string;
        name: string;
        subdomain: string;
    };
}

export interface FeedbackAnalyticsResponse {
    success: boolean;
    data: {
        feedbacks: FeedbackBasicInfo[];
        totalCount: number;
        page: number;
        totalPages: number;
    };
}

export interface ActivityLogItem {
    id: string;
    action: string;
    entityType: string;
    entityId: string | null;
    description: string;
    metadata: unknown;
    ipAddress: string | null;
    /** SUCCESS, FAILURE or DENIED; null on rows written before outcomes were recorded. Failed sign-ins appear here as LOGIN + FAILURE. */
    outcome: string | null;
    createdAt: Date;
    user: {
        id: string;
        name: string;
        email: string;
    } | null;
    company: {
        id: string;
        name: string;
    } | null;
}

export interface ActivityLogsResponse {
    success: boolean;
    data: {
        logs: ActivityLogItem[];
        totalCount: number;
    };
}

export interface CompanyUserStats {
    id: string;
    email: string;
    name: string;
    role: string;
    isActive: boolean;
    createdAt: Date;
    lastActivityAt: Date | null;
    assignedWorkCount: number;
    createdWorkCount: number;
    completedWorkCount: number;
}

export interface CompanyUsersAnalyticsResponse {
    success: boolean;
    data: {
        companyId: string;
        companyName: string;
        users: CompanyUserStats[];
        totalUsers: number;
        activeUsers: number;
    };
}

// ============================================
// SERVICE RETURN TYPES
// ============================================

export interface OverviewStats {
    totalUsers: number;
    activeUsers24h: number;
    totalTenants: number;
    totalWorks: number;
    worksThisMonth: number;
}

export interface UserAnalyticsData {
    dailyActive: DailyActiveData[];
    monthlyActive: MonthlyActiveData[];
    newUsers: NewUsersData[];
}

export interface WorksAnalyticsData {
    creationTrend: CreationTrendData[];
    statusDistribution: StatusDistributionData[];
    priorityDistribution: PriorityDistributionData[];
    avgCompletionTime: number | null;
}

export interface UserFullDetails {
    user: {
        id: string;
        email: string;
        name: string;
        role: string;
        status: string;
        isActive: boolean;
        createdAt: Date;
        lastLoginAt: Date | null;
    };
    companies: CompanyBasicInfo[];
    assignedWorks: WorkOrderBasicInfo[];
    createdWorks: WorkOrderBasicInfo[];
    completedWorks: WorkOrderBasicInfo[];
    activityLogs: ActivityLogBasicInfo[];
    activityGraph: UserDailyActivity[];
}

export interface FeedbackAnalyticsData {
    feedbacks: FeedbackBasicInfo[];
    totalCount: number;
    page: number;
    totalPages: number;
}

export interface ActivityLogsData {
    logs: ActivityLogItem[];
    totalCount: number;
}

export interface CompanyUsersData {
    companyId: string;
    companyName: string;
    users: CompanyUserStats[];
    totalUsers: number;
    activeUsers: number;
}
