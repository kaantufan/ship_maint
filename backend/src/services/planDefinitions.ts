export interface PlanDefinition {
    maxUsers: number;
    maxFacilities: number;
    maxStorageMB: number;
    maxAiAssists?: number;
    features: {
        customDomain: boolean;
        apiAccess: boolean;
        advancedReports: boolean;
        twoFactor: boolean;
    };
}

export const PLAN_DEFINITIONS: Record<string, PlanDefinition> = {
    evaluation: {
        maxUsers: 2,
        maxFacilities: 1,
        maxStorageMB: 250,
        maxAiAssists: 25,
        features: { customDomain: false, apiAccess: false, advancedReports: false, twoFactor: false },
    },
    basic: {
        maxUsers: 10,
        maxFacilities: 2,
        maxStorageMB: 1024,
        features: { customDomain: false, apiAccess: false, advancedReports: false, twoFactor: false },
    },
    pro: {
        maxUsers: 30,
        maxFacilities: 2,
        maxStorageMB: 10240,
        features: { customDomain: true, apiAccess: true, advancedReports: true, twoFactor: true },
    },
    enterprise: {
        maxUsers: 999,
        maxFacilities: 999,
        maxStorageMB: 102400,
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
