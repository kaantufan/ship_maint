import api from '../client';

export type SubscriptionLifecycleState =
    | 'PENDING_EMAIL_VERIFICATION'
    | 'TRIALING'
    | 'ACTIVE'
    | 'PAST_DUE'
    | 'SUSPENDED'
    | 'CANCELED'
    | 'EXPIRED';

export type SubscriptionSource = 'SELF_SERVICE' | 'ADMIN' | 'PADDLE' | 'MIGRATION';
export type SubscriptionProvider = 'NONE' | 'PADDLE' | 'MANUAL';

export interface SubscriptionSummary {
    id: string;
    companyId: string;
    planCode: string;
    status: SubscriptionLifecycleState;
    source: SubscriptionSource;
    provider: SubscriptionProvider;
    startedAt: string | null;
    trialStartedAt: string | null;
    trialEndsAt: string | null;
    readOnlyEndsAt: string | null;
    currentPeriodStart: string | null;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
    canceledAt: string | null;
    endedAt: string | null;
    version: number;
    createdAt: string;
    updatedAt: string;
}

export interface SubscriptionUsage {
    companyId: string;
    subscriptionId: string;
    day: string;
    planCode: string;
    status: SubscriptionLifecycleState;
    usage: {
        activeUsers: number;
        facilities: number;
        systems: number;
        protectedStorageBytes: string;
        aiAssistsRollingMonth: number;
        apiRequestsRollingMonth: number;
        distinctActiveUsersRollingMonth: number;
        lastActivityAt: string | null;
    };
    limits: {
        maxUsers: number;
        maxFacilities: number;
        maxStorageBytes: string;
        maxAiAssists: number | null;
        aiAssistsPerUser: number;
        aiAssistsActiveUsers: number;
        aiAssistsCompanyCap: number | null;
    };
    percentages: {
        users: number;
        facilities: number;
        storage: number;
        ai: number | null;
    };
    measuredAt: string;
}

type SuccessEnvelope<T> = { success: true; data: T };

export const subscriptionAPI = {
    getSummary: async (): Promise<SubscriptionSummary> => {
        const { data } = await api.get<SuccessEnvelope<SubscriptionSummary>>('/subscription');
        return data.data;
    },
    getUsage: async (): Promise<SubscriptionUsage> => {
        const { data } = await api.get<SuccessEnvelope<SubscriptionUsage>>('/subscription/usage');
        return data.data;
    },
};
