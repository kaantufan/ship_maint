export const PLAN_DEFINITIONS: Record<string, {
    maxUsers: number;
    maxFacilities: number;
    maxStorageMB: number;
    features: {
        customDomain: boolean;
        apiAccess: boolean;
        advancedReports: boolean;
        twoFactor: boolean;
    };
}> = {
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
