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
    // Permanent open-sign-up plan: never expires, no card, no paid features.
    free: {
        maxUsers: 3,
        maxFacilities: 1,
        maxStorageMB: 250,
        maxAiAssistsPerUser: 10,
        features: { customDomain: false, apiAccess: false, advancedReports: false, twoFactor: false },
    },
    // Fleet Pilot: 30 days, up to 15 vessels with 5 users per vessel; startFleetPilot sets the tenant's
    // vessel and user counts. Paid features except custom domains.
    evaluation: {
        maxUsers: 5,
        maxFacilities: 1,
        maxStorageMB: 250,
        maxAiAssistsPerUser: 50,
        features: { customDomain: false, apiAccess: true, advancedReports: true, twoFactor: true },
    },
    // Paid tiers are sold per vessel (shared/commercial/catalog.mjs). maxUsers/maxFacilities here are the
    // defaults for the smallest fleet of the tier; the operator sets the contracted vessel and user counts
    // per tenant (Company.maxFacilities / maxUsers), see docs/runbooks/musteri-paket-ayari.md.
    // Starter: 1-3 vessels, 5 users per vessel.
    basic: {
        maxUsers: 5,
        maxFacilities: 1,
        maxStorageMB: 250,
        maxAiAssistsPerUser: 50,
        features: { customDomain: true, apiAccess: true, advancedReports: true, twoFactor: true },
    },
    // Legacy tier, no longer sold; kept for existing tenants.
    team: {
        maxUsers: 6,
        maxFacilities: 2,
        maxStorageMB: 1024,
        maxAiAssistsPerUser: 80,
        features: { customDomain: true, apiAccess: true, advancedReports: true, twoFactor: true },
    },
    // Fleet Pro: 4-15 vessels, no user limit (999 is the same practical ceiling as enterprise).
    pro: {
        maxUsers: 999,
        maxFacilities: 4,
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
