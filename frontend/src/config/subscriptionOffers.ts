import {
    COMMERCIAL_OFFERS,
    NO_USER_LIMIT_MIN_USERS,
    type CommercialOffer,
    type CommercialOfferId,
    type InternalPlanCode,
} from '../../../shared/commercial/catalog.ts';

const OFFER_INDEX = new Map(
    COMMERCIAL_OFFERS.map((offer, index) => [offer.internalPlanCode, index]),
);

export function planNameKey(planCode: string): string {
    const offer = COMMERCIAL_OFFERS.find((candidate) => candidate.internalPlanCode === planCode);
    return `subscription.plan.${offer?.id ?? 'unknown'}`;
}

export function availableUpgradeOffers(planCode: string): readonly CommercialOffer[] {
    const currentIndex = OFFER_INDEX.get(planCode as InternalPlanCode) ?? -1;
    return COMMERCIAL_OFFERS.filter((offer, index) => (
        // Only tiers sold today: free/evaluation are entry plans and the legacy Team tier is not offered
        // (an unknown code has currentIndex -1).
        (offer.pricingAvailability === 'list_price' || offer.pricingAvailability === 'contract_only')
        && index > currentIndex
    ));
}

/** True when a tenant's user limit is the catalog's "no user limit" (999 or more). */
export function hasNoUserLimit(maxUsers: number): boolean {
    return maxUsers >= NO_USER_LIMIT_MIN_USERS;
}

/** True when a tenant's site limit means "unlimited sites" (999 or more, as on every paid package). */
export function hasNoSiteLimit(maxFacilities: number): boolean {
    return maxFacilities >= NO_USER_LIMIT_MIN_USERS;
}

function offerForPlan(planCode: string): CommercialOffer | undefined {
    const code = planCode === 'professional' ? 'pro' : planCode;
    return COMMERCIAL_OFFERS.find((candidate) => candidate.internalPlanCode === code);
}

/** True when the plan's package includes unlimited sites (every paid package and the pilot). */
export function planHasUnlimitedSites(planCode: string): boolean {
    return offerForPlan(planCode)?.entitlements.sites === 'no_limit';
}

/**
 * Starting user and site limits for a tenant on a plan, as the backend's plan defaults:
 * 999 stands for "by agreement" users and "no limit" sites.
 */
export function defaultTenantLimits(planCode: InternalPlanCode): { maxUsers: number; maxFacilities: number } {
    const { operationalUsers, sites } = offerForPlan(planCode)!.entitlements;
    return {
        maxUsers: typeof operationalUsers === 'number' ? operationalUsers : NO_USER_LIMIT_MIN_USERS,
        maxFacilities: typeof sites === 'number' ? sites : NO_USER_LIMIT_MIN_USERS,
    };
}

export function planNameKeyForOffer(offerId: CommercialOfferId): string {
    return `subscription.plan.${offerId}`;
}

/** Every plan code the admin API accepts, in catalog order. */
export const ADMIN_PLAN_CODES: readonly InternalPlanCode[] = COMMERCIAL_OFFERS.map((offer) => offer.internalPlanCode);

/** Admin label for a stored plan code; the legacy `professional` alias and unknown codes stay readable. */
export function adminPlanLabel(plan: string, t: (key: string) => string): string {
    const code = plan === 'professional' ? 'pro' : plan;
    return (ADMIN_PLAN_CODES as readonly string[]).includes(code) ? t(`admin.plans.${code}`) : plan;
}

/** Limits of the permanent Free plan, read from the commercial catalog. */
export function freePlanLimits() {
    const { operationalUsers, sites, equipment, protectedStorageMiB, aiAssistsPerMonth } = offerForPlan('free')!.entitlements;
    return { users: operationalUsers, sites, equipment, storageMiB: protectedStorageMiB, aiAssists: aiAssistsPerMonth };
}

/** Upper bounds the admin API accepts for the equipment and storage overrides. */
export const MAX_EQUIPMENT_OVERRIDE = 1_000_000;
export const MAX_STORAGE_MB_OVERRIDE = 10_485_760;

/** Admin form value for an optional limit: '' is the plan default (null); otherwise an integer in [1, max]. `undefined` = invalid. */
export function parseOptionalLimit(raw: string, max: number): number | null | undefined {
    if (raw.trim() === '') return null;
    const value = Number(raw);
    return Number.isInteger(value) && value >= 1 && value <= max ? value : undefined;
}
