import { describe, expect, it } from 'vitest';
import { COMMERCIAL_OFFERS } from '../../../shared/commercial/catalog.ts';
import {
    ADMIN_PLAN_CODES,
    adminPlanLabel,
    availableUpgradeOffers,
    freePlanLimits,
    hasNoSiteLimit,
    hasNoUserLimit,
    defaultTenantLimits,
    parseOptionalLimit,
    planHasUnlimitedSites,
    planNameKey,
    planNameKeyForOffer,
} from './subscriptionOffers';

describe('subscription offer presentation contract', () => {
    it('maps internal plan codes without exposing unknown database values', () => {
        expect(planNameKey('basic')).toBe('subscription.plan.starter');
        expect(planNameKey('free')).toBe('subscription.plan.free');
        expect(planNameKey('team')).toBe('subscription.plan.team');
        expect(planNameKey('not-a-plan')).toBe('subscription.plan.unknown');
        expect(planNameKeyForOffer('enterprise')).toBe('subscription.plan.enterprise');
    });

    it('returns only higher offers that are sold today, in canonical order', () => {
        expect(availableUpgradeOffers('evaluation').map((offer) => offer.id))
            .toEqual(['starter', 'pro', 'enterprise']);
        expect(availableUpgradeOffers('basic').map((offer) => offer.id))
            .toEqual(['pro', 'enterprise']);
        expect(availableUpgradeOffers('team').map((offer) => offer.id))
            .toEqual(['pro', 'enterprise']);
        expect(availableUpgradeOffers('enterprise')).toEqual([]);
    });

    it('offers every paid tier to a Free tenant and never offers free or evaluation as an upgrade', () => {
        expect(availableUpgradeOffers('free').map((offer) => offer.id))
            .toEqual(['starter', 'pro', 'enterprise']);
        for (const code of ['free', 'evaluation', 'basic', 'team', 'pro', 'enterprise', 'not-a-plan', '']) {
            const ids = availableUpgradeOffers(code).map((offer) => offer.id);
            expect(ids).not.toContain('free');
            expect(ids).not.toContain('evaluation');
            expect(ids).not.toContain('team');
        }
    });

    it('treats an unknown plan code as below every paid tier without listing free', () => {
        expect(availableUpgradeOffers('legacy-code').map((offer) => offer.id))
            .toEqual(['starter', 'pro', 'enterprise']);
    });

    it('lists every backend plan code for the admin UI and labels each one correctly', () => {
        expect(ADMIN_PLAN_CODES).toEqual(['free', 'evaluation', 'basic', 'team', 'pro', 'enterprise']);
        const t = (key: string) => key;
        expect(ADMIN_PLAN_CODES.map((code) => adminPlanLabel(code, t)))
            .toEqual(['admin.plans.free', 'admin.plans.evaluation', 'admin.plans.basic', 'admin.plans.team', 'admin.plans.pro', 'admin.plans.enterprise']);
        expect(adminPlanLabel('professional', t)).toBe('admin.plans.pro');
        expect(adminPlanLabel('custom-x', t)).toBe('custom-x');
    });

    it('starts a new tenant at its package limits, with 999 for unlimited sites and contract users', () => {
        expect(defaultTenantLimits('free')).toEqual({ maxUsers: 3, maxFacilities: 1 });
        expect(defaultTenantLimits('basic')).toEqual({ maxUsers: 8, maxFacilities: 999 });
        expect(defaultTenantLimits('pro')).toEqual({ maxUsers: 25, maxFacilities: 999 });
        expect(defaultTenantLimits('evaluation')).toEqual({ maxUsers: 25, maxFacilities: 999 });
        expect(defaultTenantLimits('enterprise')).toEqual({ maxUsers: 999, maxFacilities: 999 });
    });

    it('treats 999 or more users or sites as no limit', () => {
        expect([hasNoUserLimit(15), hasNoUserLimit(998), hasNoUserLimit(999), hasNoUserLimit(1200)]).toEqual([false, false, true, true]);
        expect([hasNoSiteLimit(1), hasNoSiteLimit(998), hasNoSiteLimit(999)]).toEqual([false, false, true]);
    });

    it('knows which plans include unlimited sites', () => {
        expect(['free', 'evaluation', 'basic', 'team', 'pro', 'professional', 'enterprise', 'custom-x'].map(planHasUnlimitedSites))
            .toEqual([false, true, true, true, true, true, true, false]);
    });

    it('parses an optional admin limit: empty is the plan default, anything else a whole number in range', () => {
        expect(['', '  ', '1', '2000', '0', '-1', '1.5', 'abc', '1001'].map((raw) => parseOptionalLimit(raw, 1000)))
            .toEqual([null, null, 1, undefined, undefined, undefined, undefined, undefined, undefined]);
    });

    it('reads the Free plan limits from the catalog', () => {
        expect(freePlanLimits()).toEqual({ users: 3, sites: 1, equipment: 100, storageMiB: 250, aiAssists: 20 });
    });

    it('carries the published package prices, free of checkout, on every upgrade offer', () => {
        expect(availableUpgradeOffers('free').map((offer) => [offer.id, offer.pricingAvailability, offer.price])).toEqual([
            ['starter', 'list_price', { currency: 'USD', monthly: 119, monthlyAnnual: 99 }],
            ['pro', 'list_price', { currency: 'USD', monthly: 299, monthlyAnnual: 249 }],
            ['enterprise', 'contract_only', null],
        ]);
        expect(COMMERCIAL_OFFERS.every((offer) => offer.checkoutUrl === null && offer.paidCheckoutEnabled === false)).toBe(true);
    });
});
