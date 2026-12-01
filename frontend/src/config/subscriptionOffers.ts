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

/**
 * Starting limits for a new tenant on a plan: the smallest fleet of the tier. Same numbers as the backend's
 * getDefaultCompanyLimits, except enterprise (backend 999 vessels, here the tier minimum; always set by agreement).
 */
export function defaultTenantLimits(planCode: InternalPlanCode): { maxUsers: number; maxFacilities: number } {
    const offer = COMMERCIAL_OFFERS.find((candidate) => candidate.internalPlanCode === planCode)!;
    const users = offer.entitlements.operationalUsersPerActiveFacility;
    return {
        maxUsers: typeof users === 'number' ? users * offer.minActiveFacilities : NO_USER_LIMIT_MIN_USERS,
        maxFacilities: offer.minActiveFacilities,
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
    const entitlements = COMMERCIAL_OFFERS.find((offer) => offer.id === 'free')?.entitlements;
    return {
        users: entitlements?.operationalUsersPerActiveFacility ?? 3,
        facilities: entitlements?.activeFacilities ?? 1,
        storageMiB: entitlements?.protectedStorageMiB ?? 250,
        aiAssists: entitlements?.aiAssistsPerUserPerMonth ?? 10,
    };
}
