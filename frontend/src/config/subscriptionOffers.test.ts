import { describe, expect, it } from 'vitest';
import { COMMERCIAL_OFFERS } from '../../../shared/commercial/catalog.ts';
import {
    ADMIN_PLAN_CODES,
    adminPlanLabel,
    availableUpgradeOffers,
    freePlanLimits,
    hasNoUserLimit,
    defaultTenantLimits,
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

    it('starts a new tenant at the smallest fleet of its plan', () => {
        expect(defaultTenantLimits('basic')).toEqual({ maxUsers: 5, maxFacilities: 1 });
        expect(defaultTenantLimits('pro')).toEqual({ maxUsers: 999, maxFacilities: 4 });
        expect(defaultTenantLimits('free')).toEqual({ maxUsers: 3, maxFacilities: 1 });
    });

    it('treats 999 or more users as the catalog no-user-limit tier', () => {
        expect([hasNoUserLimit(15), hasNoUserLimit(998), hasNoUserLimit(999), hasNoUserLimit(1200)]).toEqual([false, false, true, true]);
    });

    it('reads the Free plan limits from the catalog', () => {
        expect(freePlanLimits()).toEqual({ users: 3, facilities: 1, storageMiB: 250, aiAssists: 10 });
    });

    it('carries the published per-vessel prices, free of checkout, on every upgrade offer', () => {
        expect(availableUpgradeOffers('free').map((offer) => [offer.id, offer.pricingAvailability, offer.price])).toEqual([
            ['starter', 'list_price', { currency: 'USD', perVesselMonthly: 99, perVesselMonthlyAnnual: 79 }],
            ['pro', 'list_price', { currency: 'USD', perVesselMonthly: 129, perVesselMonthlyAnnual: 105 }],
            ['enterprise', 'contract_only', null],
        ]);
        expect(COMMERCIAL_OFFERS.every((offer) => offer.checkoutUrl === null && offer.paidCheckoutEnabled === false)).toBe(true);
    });
});
