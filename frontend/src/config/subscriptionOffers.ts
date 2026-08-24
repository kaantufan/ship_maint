import {
    COMMERCIAL_OFFERS,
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
        offer.id !== 'evaluation'
        && index > currentIndex
    ));
}

export function totalOperationalUsers(offer: CommercialOffer): number | 'contract' {
    const users = offer.entitlements.operationalUsersPerActiveFacility;
    return typeof users === 'number' ? users : 'contract';
}

export function planNameKeyForOffer(offerId: CommercialOfferId): string {
    return `subscription.plan.${offerId}`;
}
