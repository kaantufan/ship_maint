export interface PlanDefinition {
    maxUsers: number;
    maxFacilities: number;
    maxStorageMB: number;
    /** Monthly AI assists per active user; the company pool is this x active users. */
    maxAiAssistsPerUser: number;
    features: {
        customDomain: boolean;
        apiAccess: boolean;
        advancedReports: boolean;
        twoFactor: boolean;
    };
}

export const PLAN_DEFINITIONS: Record<string, PlanDefinition> = {
    // Permanent open-sign-up plan: never expires, no card, same feature flags as evaluation.
    free: {
        maxUsers: 3,
        maxFacilities: 1,
        maxStorageMB: 250,
        maxAiAssistsPerUser: 10,
        features: { customDomain: false, apiAccess: false, advancedReports: false, twoFactor: false },
    },
    evaluation: {
        maxUsers: 2,
        maxFacilities: 1,
        maxStorageMB: 250,
        maxAiAssistsPerUser: 10,
        features: { customDomain: false, apiAccess: false, advancedReports: false, twoFactor: false },
    },
    basic: {
        maxUsers: 2,
        maxFacilities: 1,
        maxStorageMB: 250,
        maxAiAssistsPerUser: 50,
        features: { customDomain: true, apiAccess: true, advancedReports: true, twoFactor: true },
    },
    team: {
        maxUsers: 6,
        maxFacilities: 2,
        maxStorageMB: 1024,
        maxAiAssistsPerUser: 80,
        features: { customDomain: true, apiAccess: true, advancedReports: true, twoFactor: true },
    },
    pro: {
        maxUsers: 11,
        maxFacilities: 3,
        maxStorageMB: 5120,
        maxAiAssistsPerUser: 130,
        features: { customDomain: true, apiAccess: true, advancedReports: true, twoFactor: true },
    },
    enterprise: {
        maxUsers: 999,
        maxFacilities: 999,
        maxStorageMB: 102400,
        maxAiAssistsPerUser: 200,
        features: { customDomain: true, apiAccess: true, advancedReports: true, twoFactor: true },
    },
};

export function getDefaultCompanyLimits(planCode: string | undefined): Pick<PlanDefinition, 'maxUsers' | 'maxFacilities'> {
    const plan = planCode && PLAN_DEFINITIONS[planCode]
        ? PLAN_DEFINITIONS[planCode]
        : PLAN_DEFINITIONS.basic;
    return {
        maxUsers: plan.maxUsers,
        maxFacilities: plan.maxFacilities,
    };
}
