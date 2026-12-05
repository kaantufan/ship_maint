import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { getDefaultCompanyLimits, PLAN_DEFINITIONS } from './planDefinitions';

interface Offer {
    id: 'free' | 'evaluation' | 'starter' | 'team' | 'pro' | 'enterprise';
    internalPlanCode: 'free' | 'evaluation' | 'basic' | 'team' | 'pro' | 'enterprise';
    publicName: string;
    durationDays: number | null;
    cardRequired: boolean;
    autoRenews: boolean;
    salesAssisted: boolean;
    price: { currency: 'USD'; perVesselMonthly: number; perVesselMonthlyAnnual: number } | null;
    pricingAvailability: 'free' | 'list_price' | 'contract_only' | 'not_offered';
    paidCheckoutEnabled: false;
    checkoutUrl: null;
    minActiveFacilities: number;
    extraUsers: { maximum: number | 'contract'; publicPrice: null };
    entitlements: {
        operationalUsersPerActiveFacility: number | 'contract' | 'no_limit';
        activeFacilities: number | 'contract';
        protectedStorageMiB: number | 'contract';
        aiAssistsPerUserPerMonth: number;
    };
}

let COMMERCIAL_OFFERS: readonly Offer[] = [];
let PAID_CHECKOUT_ENABLED: false | undefined;
let NO_USER_LIMIT_MIN_USERS = 0;

beforeAll(async () => {
    const moduleUrl = pathToFileURL(path.resolve(
        __dirname,
        '../../../shared/commercial/catalog.mjs',
    )).href;
    const catalog = await import(moduleUrl) as {
        COMMERCIAL_OFFERS: readonly Offer[];
        PAID_CHECKOUT_ENABLED: false;
        NO_USER_LIMIT_MIN_USERS: number;
    };
    COMMERCIAL_OFFERS = catalog.COMMERCIAL_OFFERS;
    PAID_CHECKOUT_ENABLED = catalog.PAID_CHECKOUT_ENABLED;
    NO_USER_LIMIT_MIN_USERS = catalog.NO_USER_LIMIT_MIN_USERS;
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
        const usersPerVessel = entitlements.operationalUsersPerActiveFacility;
        if (
            usersPerVessel === 'contract'
            || typeof entitlements.activeFacilities !== 'number'
            || typeof entitlements.protectedStorageMiB !== 'number'
        ) {
            throw new Error(`Fixed commercial offer contains contract limits: ${offerId}`);
        }

        // A new tenant on the plan starts at the smallest fleet of the tier; the operator raises it per order.
        expect(plan.maxFacilities).toBe(offer.minActiveFacilities);
        expect(offer.minActiveFacilities).toBeLessThanOrEqual(entitlements.activeFacilities);
        expect(plan.maxUsers).toBe(usersPerVessel === 'no_limit' ? NO_USER_LIMIT_MIN_USERS : usersPerVessel * offer.minActiveFacilities);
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

    it('publishes per-vessel list prices for Starter and Fleet Pro, keeps checkout off, and Enterprise by agreement', () => {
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
        for (const offer of paidOffers) {
            expect(offer.checkoutUrl).toBeNull();
            expect(offer.paidCheckoutEnabled).toBe(false);
            expect(offer.extraUsers.publicPrice).toBeNull();
        }
        expect(enterprise.pricingAvailability).toBe('contract_only');
        expect(enterprise.price).toBeNull();
        expect(offerById('team').pricingAvailability).toBe('not_offered');
        expect(['starter', 'pro'].map((id) => offerById(id as Offer['id']).price)).toEqual([
            { currency: 'USD', perVesselMonthly: 99, perVesselMonthlyAnnual: 79 },
            { currency: 'USD', perVesselMonthly: 129, perVesselMonthlyAnnual: 105 },
        ]);
        expect(['starter', 'pro', 'enterprise'].map((id) => [offerById(id as Offer['id']).minActiveFacilities, offerById(id as Offer['id']).entitlements.activeFacilities]))
            .toEqual([[1, 3], [4, 15], [16, 'contract']]);
    });

    it('gives the permanent free plan 3 users and 1 facility without paid features', () => {
        expect(getDefaultCompanyLimits('free')).toEqual({ maxUsers: 3, maxFacilities: 1 });
        expect(PLAN_DEFINITIONS.free.features).toEqual({
            customDomain: false,
            apiAccess: false,
            advancedReports: false,
            twoFactor: false,
        });
    });

    it('gives the Fleet Pilot paid features except custom domains, for at most 15 vessels', () => {
        const pilot = offerById('evaluation');
        expect(PLAN_DEFINITIONS.evaluation.features).toEqual({
            customDomain: false,
            apiAccess: true,
            advancedReports: true,
            twoFactor: true,
        });
        expect([pilot.publicName, pilot.durationDays, pilot.cardRequired, pilot.autoRenews, pilot.salesAssisted])
            .toEqual(['Fleet Pilot', 30, false, false, true]);
        expect(pilot.entitlements.activeFacilities).toBe(15);
        expect(getDefaultCompanyLimits('evaluation')).toEqual({ maxUsers: 5, maxFacilities: 1 });
    });

    it.each([undefined, 'unknown-plan'])(
        'falls back to Starter company defaults for an unrecognized plan code (%s)',
        (planCode) => {
            expect(getDefaultCompanyLimits(planCode)).toEqual({
                maxUsers: 5,
                maxFacilities: 1,
            });
        },
    );
});
