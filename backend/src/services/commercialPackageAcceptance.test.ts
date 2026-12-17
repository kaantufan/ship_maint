import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { getDefaultCompanyLimits, NO_LIMIT, PLAN_DEFINITIONS } from './planDefinitions';

type Price = { currency: 'USD'; monthly: number; monthlyAnnual: number };

interface Offer {
    id: 'free' | 'evaluation' | 'starter' | 'team' | 'pro' | 'enterprise';
    internalPlanCode: 'free' | 'evaluation' | 'basic' | 'team' | 'pro' | 'enterprise';
    publicName: string;
    billingMetric: 'package';
    durationDays: number | null;
    cardRequired: boolean;
    autoRenews: boolean;
    salesAssisted: boolean;
    price: Price | null;
    pricingAvailability: 'free' | 'list_price' | 'contract_only' | 'not_offered';
    paidCheckoutEnabled: false;
    checkoutUrl: null;
    entitlements: {
        operationalUsers: number | 'contract';
        sites: number | 'no_limit';
        equipment: number | 'contract';
        protectedStorageMiB: number | 'contract';
        aiAssistsPerMonth: number | 'contract';
    };
}

interface AddOn {
    id: 'extra_user' | 'extra_equipment';
    unitSize: number;
    price: Price;
    availableOn: readonly Offer['id'][];
}

let COMMERCIAL_OFFERS: readonly Offer[] = [];
let COMMERCIAL_ADD_ONS: readonly AddOn[] = [];
let PAID_CHECKOUT_ENABLED: false | undefined;
let NO_USER_LIMIT_MIN_USERS = 0;

beforeAll(async () => {
    const moduleUrl = pathToFileURL(path.resolve(
        __dirname,
        '../../../shared/commercial/catalog.mjs',
    )).href;
    const catalog = await import(moduleUrl) as {
        COMMERCIAL_OFFERS: readonly Offer[];
        COMMERCIAL_ADD_ONS: readonly AddOn[];
        PAID_CHECKOUT_ENABLED: false;
        NO_USER_LIMIT_MIN_USERS: number;
    };
    COMMERCIAL_OFFERS = catalog.COMMERCIAL_OFFERS;
    COMMERCIAL_ADD_ONS = catalog.COMMERCIAL_ADD_ONS;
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
        expect(offer.billingMetric).toBe('package');
        expect(plan.maxUsers).toBe(entitlements.operationalUsers);
        expect(plan.maxFacilities).toBe(entitlements.sites === 'no_limit' ? NO_LIMIT : entitlements.sites);
        expect(plan.maxEquipment).toBe(entitlements.equipment);
        expect(plan.maxStorageMB).toBe(entitlements.protectedStorageMiB);
        expect(plan.aiAssistsPerMonth).toBe(entitlements.aiAssistsPerMonth);
    });

    it('uses one "no limit" threshold in the catalog and the backend', () => {
        expect(NO_USER_LIMIT_MIN_USERS).toBe(NO_LIMIT);
        expect(PLAN_DEFINITIONS.enterprise.maxUsers).toBe(NO_LIMIT);
        expect(PLAN_DEFINITIONS.enterprise.maxFacilities).toBe(NO_LIMIT);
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

    it('publishes package list prices for Starter and Professional, keeps checkout off, and Enterprise by agreement', () => {
        const enterprise = offerById('enterprise');
        const paidOffers = COMMERCIAL_OFFERS.filter(({ id }) => id !== 'evaluation' && id !== 'free');

        expect(enterprise.salesAssisted).toBe(true);
        expect(enterprise.entitlements).toEqual({
            operationalUsers: 'contract',
            sites: 'no_limit',
            equipment: 'contract',
            protectedStorageMiB: 'contract',
            aiAssistsPerMonth: 'contract',
        });
        expect(PAID_CHECKOUT_ENABLED).toBe(false);
        expect(paidOffers).toHaveLength(4);
        for (const offer of COMMERCIAL_OFFERS) {
            expect(offer.checkoutUrl).toBeNull();
            expect(offer.paidCheckoutEnabled).toBe(false);
        }
        expect(enterprise.pricingAvailability).toBe('contract_only');
        expect(enterprise.price).toBeNull();
        expect(offerById('team').pricingAvailability).toBe('not_offered');
        expect(offerById('team').price).toBeNull();
        expect(['starter', 'pro'].map((id) => offerById(id as Offer['id']).price)).toEqual([
            { currency: 'USD', monthly: 119, monthlyAnnual: 99 },
            { currency: 'USD', monthly: 299, monthlyAnnual: 249 },
        ]);
    });

    it('sells extra users and equipment blocks on Starter and Professional only', () => {
        expect(COMMERCIAL_ADD_ONS.map(({ id, unitSize, price, availableOn }) => ({ id, unitSize, price, availableOn }))).toEqual([
            { id: 'extra_user', unitSize: 1, price: { currency: 'USD', monthly: 15, monthlyAnnual: 12 }, availableOn: ['starter', 'pro'] },
            { id: 'extra_equipment', unitSize: 2000, price: { currency: 'USD', monthly: 25, monthlyAnnual: 20 }, availableOn: ['starter', 'pro'] },
        ]);
    });

    it('gives the permanent free plan 3 users and 1 site without paid features', () => {
        expect(getDefaultCompanyLimits('free')).toEqual({ maxUsers: 3, maxFacilities: 1 });
        expect(PLAN_DEFINITIONS.free.features).toEqual({
            customDomain: false,
            apiAccess: false,
            advancedReports: false,
            twoFactor: false,
        });
    });

    it('gives the 30-day Pilot the Professional limits and paid features except custom domains', () => {
        const pilot = offerById('evaluation');
        expect(PLAN_DEFINITIONS.evaluation.features).toEqual({
            customDomain: false,
            apiAccess: true,
            advancedReports: true,
            twoFactor: true,
        });
        expect([pilot.publicName, pilot.durationDays, pilot.cardRequired, pilot.autoRenews, pilot.salesAssisted, pilot.price])
            .toEqual(['Pilot', 30, false, false, true, null]);
        expect(pilot.entitlements).toEqual(offerById('pro').entitlements);
        const { features: _pilotFeatures, ...pilotLimits } = PLAN_DEFINITIONS.evaluation;
        const { features: _proFeatures, ...proLimits } = PLAN_DEFINITIONS.pro;
        expect(pilotLimits).toEqual(proLimits);
        expect(getDefaultCompanyLimits('evaluation')).toEqual({ maxUsers: 25, maxFacilities: NO_LIMIT });
    });

    it.each([undefined, 'unknown-plan'])(
        'falls back to Starter company defaults for an unrecognized plan code (%s)',
        (planCode) => {
            expect(getDefaultCompanyLimits(planCode)).toEqual({
                maxUsers: 8,
                maxFacilities: NO_LIMIT,
            });
        },
    );
});
