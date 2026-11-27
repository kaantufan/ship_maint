import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { getDefaultCompanyLimits, PLAN_DEFINITIONS } from './planDefinitions';

interface Offer {
    id: 'free' | 'evaluation' | 'starter' | 'team' | 'pro' | 'enterprise';
    internalPlanCode: 'free' | 'evaluation' | 'basic' | 'team' | 'pro' | 'enterprise';
    salesAssisted: boolean;
    price: { currency: 'USD'; monthly: number; annual: number } | null;
    pricingAvailability: 'free' | 'list_price' | 'contract_only';
    paidCheckoutEnabled: false;
    checkoutUrl: null;
    extraUsers: { maximum: number | 'contract'; publicPrice: { currency: 'USD'; monthly: number; annual: number } | null };
    entitlements: {
        operationalUsersPerActiveFacility: number | 'contract';
        activeFacilities: number | 'contract';
        protectedStorageMiB: number | 'contract';
        aiAssistsPerUserPerMonth: number;
    };
}

let COMMERCIAL_OFFERS: readonly Offer[] = [];
let PAID_CHECKOUT_ENABLED: false | undefined;

beforeAll(async () => {
    const moduleUrl = pathToFileURL(path.resolve(
        __dirname,
        '../../../shared/commercial/catalog.mjs',
    )).href;
    const catalog = await import(moduleUrl) as {
        COMMERCIAL_OFFERS: readonly Offer[];
        PAID_CHECKOUT_ENABLED: false;
    };
    COMMERCIAL_OFFERS = catalog.COMMERCIAL_OFFERS;
    PAID_CHECKOUT_ENABLED = catalog.PAID_CHECKOUT_ENABLED;
});

function offerById(id: Offer['id']): Offer {
    const offer = COMMERCIAL_OFFERS.find((candidate: Offer) => candidate.id === id);
    if (!offer) throw new Error(`Missing commercial offer: ${id}`);
    return offer;
}

describe('commercial package contract', () => {
    it.each([
        ['free', 'free'],
        ['evaluation', 'evaluation'],
        ['starter', 'basic'],
        ['team', 'team'],
        ['pro', 'pro'],
    ] as const)('keeps %s catalog entitlements aligned with the %s backend plan', (offerId, planCode) => {
        const offer = offerById(offerId);
        const plan = PLAN_DEFINITIONS[planCode];
        const { entitlements } = offer;

        expect(offer.internalPlanCode).toBe(planCode);
        if (
            typeof entitlements.operationalUsersPerActiveFacility !== 'number'
            || typeof entitlements.activeFacilities !== 'number'
            || typeof entitlements.protectedStorageMiB !== 'number'
        ) {
            throw new Error(`Fixed commercial offer contains contract limits: ${offerId}`);
        }

        expect(plan.maxUsers).toBe(entitlements.operationalUsersPerActiveFacility);
        expect(plan.maxFacilities).toBe(entitlements.activeFacilities);
        expect(plan.maxStorageMB).toBe(entitlements.protectedStorageMiB);
        expect(plan.maxAiAssistsPerUser).toBe(entitlements.aiAssistsPerUserPerMonth);
    });

    it('keeps all fixed paid tiers on the same product-module feature set', () => {
        const expectedFeatures = {
            customDomain: true,
            apiAccess: true,
            advancedReports: true,
            twoFactor: true,
        };
        for (const offerId of ['starter', 'team', 'pro'] as const) {
            expect(PLAN_DEFINITIONS[offerById(offerId).internalPlanCode].features).toEqual(expectedFeatures);
        }
    });

    it('publishes list prices for Starter, Team and Pro, keeps every offer out of checkout, and keeps Enterprise contract-only', () => {
        const enterprise = offerById('enterprise');
        const paidOffers = COMMERCIAL_OFFERS.filter(({ id }) => id !== 'evaluation' && id !== 'free');

        expect(enterprise.salesAssisted).toBe(true);
        expect(enterprise.entitlements).toEqual({
            operationalUsersPerActiveFacility: 'contract',
            activeFacilities: 'contract',
            protectedStorageMiB: 'contract',
            aiAssistsPerUserPerMonth: 200,
        });
        expect(PLAN_DEFINITIONS.enterprise.maxAiAssistsPerUser).toBe(enterprise.entitlements.aiAssistsPerUserPerMonth);
        expect(PAID_CHECKOUT_ENABLED).toBe(false);
        expect(paidOffers).toHaveLength(4);
        for (const offer of COMMERCIAL_OFFERS) {
            expect(offer.checkoutUrl).toBeNull();
            expect(offer.paidCheckoutEnabled).toBe(false);
        }
        expect(['free', 'evaluation'].map((id) => offerById(id as Offer['id']).pricingAvailability)).toEqual(['free', 'free']);
        expect(enterprise.pricingAvailability).toBe('contract_only');
        expect(enterprise.price).toBeNull();
        expect(enterprise.extraUsers.publicPrice).toBeNull();
        expect(['starter', 'team', 'pro'].map((id) => offerById(id as Offer['id']).price)).toEqual([
            { currency: 'USD', monthly: 45, annual: 450 },
            { currency: 'USD', monthly: 100, annual: 1000 },
            { currency: 'USD', monthly: 180, annual: 1800 },
        ]);
        for (const id of ['starter', 'team', 'pro'] as const) {
            expect(offerById(id).pricingAvailability).toBe('list_price');
            expect(offerById(id).extraUsers.publicPrice).toEqual({ currency: 'USD', monthly: 15, annual: 150 });
        }
    });

    it('gives the permanent free plan 3 users and 1 facility without paid features', () => {
        expect(getDefaultCompanyLimits('free')).toEqual({ maxUsers: 3, maxFacilities: 1 });
        expect(PLAN_DEFINITIONS.free.features).toEqual(PLAN_DEFINITIONS.evaluation.features);
        expect(PLAN_DEFINITIONS.free.features.apiAccess).toBe(false);
    });

    it.each([undefined, 'unknown-plan'])(
        'falls back to Starter company defaults for an unrecognized plan code (%s)',
        (planCode) => {
            expect(getDefaultCompanyLimits(planCode)).toEqual({
                maxUsers: 2,
                maxFacilities: 1,
            });
        },
    );
});
