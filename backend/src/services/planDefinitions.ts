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
        maxFacilities: 5,
        maxStorageMB: 1024,
        features: { customDomain: false, apiAccess: false, advancedReports: false, twoFactor: false },
    },
    pro: {
        maxUsers: 50,
        maxFacilities: 20,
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
