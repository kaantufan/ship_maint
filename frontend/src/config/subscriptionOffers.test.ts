import { describe, expect, it } from 'vitest';
import { COMMERCIAL_OFFERS } from '../../../shared/commercial/catalog.ts';
import {
    ADMIN_PLAN_CODES,
    adminPlanLabel,
    availableUpgradeOffers,
    freePlanLimits,
    planNameKey,
    planNameKeyForOffer,
    totalOperationalUsers,
} from './subscriptionOffers';

describe('subscription offer presentation contract', () => {
    it('maps internal plan codes without exposing unknown database values', () => {
        expect(planNameKey('basic')).toBe('subscription.plan.starter');
        expect(planNameKey('free')).toBe('subscription.plan.free');
        expect(planNameKey('team')).toBe('subscription.plan.team');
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

    it('offers every paid tier to a Free tenant and never offers free or evaluation as an upgrade', () => {
        expect(availableUpgradeOffers('free').map((offer) => offer.id))
            .toEqual(['starter', 'team', 'pro', 'enterprise']);
        for (const code of ['free', 'evaluation', 'basic', 'team', 'pro', 'enterprise', 'not-a-plan', '']) {
            const ids = availableUpgradeOffers(code).map((offer) => offer.id);
            expect(ids).not.toContain('free');
            expect(ids).not.toContain('evaluation');
        }
    });

    it('treats an unknown plan code as below every paid tier without listing free', () => {
        expect(availableUpgradeOffers('legacy-code').map((offer) => offer.id))
            .toEqual(['starter', 'team', 'pro', 'enterprise']);
    });

    it('lists every backend plan code for the admin UI and labels each one correctly', () => {
        expect(ADMIN_PLAN_CODES).toEqual(['free', 'evaluation', 'basic', 'team', 'pro', 'enterprise']);
        const t = (key: string) => key;
        expect(ADMIN_PLAN_CODES.map((code) => adminPlanLabel(code, t)))
            .toEqual(['admin.plans.free', 'admin.plans.evaluation', 'admin.plans.basic', 'admin.plans.team', 'admin.plans.pro', 'admin.plans.enterprise']);
        expect(adminPlanLabel('professional', t)).toBe('admin.plans.pro');
        expect(adminPlanLabel('custom-x', t)).toBe('custom-x');
    });

    it('reads the Free plan limits from the catalog', () => {
        expect(freePlanLimits()).toEqual({ users: 3, facilities: 1, storageMiB: 250, aiAssists: 10 });
    });

    it('carries the published list prices, free of checkout, on every upgrade offer', () => {
        const offers = availableUpgradeOffers('free');
        expect(offers.map((offer) => [offer.id, offer.pricingAvailability, offer.price])).toEqual([
            ['starter', 'list_price', { currency: 'USD', monthly: 45, annual: 450 }],
            ['team', 'list_price', { currency: 'USD', monthly: 100, annual: 1000 }],
            ['pro', 'list_price', { currency: 'USD', monthly: 180, annual: 1800 }],
            ['enterprise', 'contract_only', null],
        ]);
        expect(offers.map((offer) => offer.extraUsers.publicPrice)).toEqual([
            { currency: 'USD', monthly: 15, annual: 150 },
            { currency: 'USD', monthly: 15, annual: 150 },
            { currency: 'USD', monthly: 15, annual: 150 },
            null,
        ]);
        expect(offers.every((offer) => offer.checkoutUrl === null && offer.paidCheckoutEnabled === false)).toBe(true);
    });

    it('keeps numeric and contract user limits distinguishable', () => {
        const starter = COMMERCIAL_OFFERS.find((offer) => offer.id === 'starter')!;
        const enterprise = COMMERCIAL_OFFERS.find((offer) => offer.id === 'enterprise')!;
        expect(totalOperationalUsers(starter)).toBe(2);
        expect(totalOperationalUsers(enterprise)).toBe('contract');
    });
});
