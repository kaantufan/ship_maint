/** A user or site limit at or above this means "no limit" (shared/commercial/catalog NO_USER_LIMIT_MIN_USERS). */
export const NO_LIMIT = 999;

/** Roles that use a paid seat. Requesters and viewers are free and unlimited. */
export const OPERATION_ROLES = ['ADMIN', 'MANAGER', 'TECHNICIAN'] as const;

export function isOperationRole(role: string | null | undefined): boolean {
    return (OPERATION_ROLES as readonly string[]).includes(role ?? '');
}

export interface PlanDefinition {
    /** Operation users (ADMIN, MANAGER, TECHNICIAN); Company.maxUsers overrides it per tenant. */
    maxUsers: number;
    /** Sites (facilities). NO_LIMIT means unlimited and ignores Company.maxFacilities. */
    maxFacilities: number;
    /** Equipment (Part) records; Company.maxEquipment overrides it per tenant. */
    maxEquipment: number;
    /** Protected storage; Company.maxStorageMB overrides it per tenant. */
    maxStorageMB: number;
    /** Fixed monthly AI-assist pool for the whole workspace, whatever the user count. */
    aiAssistsPerMonth: number;
    features: {
        customDomain: boolean;
        apiAccess: boolean;
        advancedReports: boolean;
        twoFactor: boolean;
    };
}

const PAID_FEATURES = { customDomain: true, apiAccess: true, advancedReports: true, twoFactor: true };

// Package limits, owner decision 2026-12-07 (shared/commercial/catalog.mjs carries the prices).
const STARTER_LIMITS = { maxUsers: 8, maxFacilities: NO_LIMIT, maxEquipment: 2_000, maxStorageMB: 10_240, aiAssistsPerMonth: 400 };
const PROFESSIONAL_LIMITS = { maxUsers: 25, maxFacilities: NO_LIMIT, maxEquipment: 10_000, maxStorageMB: 51_200, aiAssistsPerMonth: 1_500 };

export const PLAN_DEFINITIONS: Record<string, PlanDefinition> = {
    // Permanent open-sign-up plan: never expires, no card, no paid features.
    free: {
        maxUsers: 3,
        maxFacilities: 1,
        maxEquipment: 100,
        maxStorageMB: 250,
        aiAssistsPerMonth: 20,
        features: { customDomain: false, apiAccess: false, advancedReports: false, twoFactor: false },
    },
    // Pilot: 30 days with Professional limits, once per company; started by startFleetPilot.
    evaluation: {
        ...PROFESSIONAL_LIMITS,
        features: { ...PAID_FEATURES, customDomain: false },
    },
    // Starter (public name). Plan code `basic` is kept so existing tenants need no plan rename.
    basic: { ...STARTER_LIMITS, features: PAID_FEATURES },
    // Legacy tier, no longer sold; existing tenants get Starter limits.
    team: { ...STARTER_LIMITS, features: PAID_FEATURES },
    // Professional (public name), plan code `pro`.
    pro: { ...PROFESSIONAL_LIMITS, features: PAID_FEATURES },
    // Set by contract; these are the defaults until the operator enters the contracted limits.
    enterprise: {
        maxUsers: NO_LIMIT,
        maxFacilities: NO_LIMIT,
        maxEquipment: 100_000,
        maxStorageMB: 102_400,
        aiAssistsPerMonth: 5_000,
        features: PAID_FEATURES,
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
