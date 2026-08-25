import { describe, expect, it } from 'vitest';
import { COMMERCIAL_OFFERS } from '../../../shared/commercial/catalog.ts';
import {
    availableUpgradeOffers,
    planNameKey,
    planNameKeyForOffer,
    totalOperationalUsers,
} from './subscriptionOffers';

describe('subscription offer presentation contract', () => {
    it('maps internal plan codes without exposing unknown database values', () => {
        expect(planNameKey('basic')).toBe('subscription.plan.starter');
        expect(planNameKey('not-a-plan')).toBe('subscription.plan.unknown');
        expect(planNameKeyForOffer('enterprise')).toBe('subscription.plan.enterprise');
    });

    it('returns only higher non-evaluation offers in canonical order', () => {
        expect(availableUpgradeOffers('evaluation').map((offer) => offer.id))
            .toEqual(['starter', 'team', 'pro', 'enterprise']);
        expect(availableUpgradeOffers('team').map((offer) => offer.id))
            .toEqual(['pro', 'enterprise']);
        expect(availableUpgradeOffers('enterprise')).toEqual([]);
    });

    it('keeps numeric and contract user limits distinguishable', () => {
        const starter = COMMERCIAL_OFFERS.find((offer) => offer.id === 'starter')!;
        const enterprise = COMMERCIAL_OFFERS.find((offer) => offer.id === 'enterprise')!;
        expect(totalOperationalUsers(starter)).toBe(2);
        expect(totalOperationalUsers(enterprise)).toBe('contract');
    });
});
