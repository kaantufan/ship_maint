import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { getDefaultCompanyLimits, PLAN_DEFINITIONS } from './planDefinitions';

interface Offer {
    id: 'evaluation' | 'core' | 'complete' | 'fleet';
    internalPlanCode: 'evaluation' | 'basic' | 'pro' | 'enterprise';
    salesAssisted: boolean;
    paidCheckoutEnabled: false;
    checkoutUrl: null;
    entitlements: {
        operationalUsersPerActiveFacility: number | 'contract';
        activeFacilities: number | 'contract';
        protectedStorageMiB: number | 'contract';
        aiAssistsPerRollingMonth: number | 'fair_use' | 'contract';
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
        ['evaluation', 'evaluation'],
        ['core', 'basic'],
        ['complete', 'pro'],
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

        expect(plan.maxUsers).toBe(
            entitlements.operationalUsersPerActiveFacility * entitlements.activeFacilities
        );
        expect(plan.maxFacilities).toBe(entitlements.activeFacilities);
        expect(plan.maxStorageMB).toBe(entitlements.protectedStorageMiB);
        expect(plan.maxAiAssists ?? null).toBe(
            typeof entitlements.aiAssistsPerRollingMonth === 'number'
                ? entitlements.aiAssistsPerRollingMonth
                : null
        );
    });

    it('keeps every paid offer out of checkout and Fleet contract-only', () => {
        const fleet = offerById('fleet');
        const paidOffers = COMMERCIAL_OFFERS.filter(({ id }) => id !== 'evaluation');

        expect(fleet.salesAssisted).toBe(true);
        expect(fleet.entitlements).toEqual({
            operationalUsersPerActiveFacility: 'contract',
            activeFacilities: 'contract',
            protectedStorageMiB: 'contract',
            aiAssistsPerRollingMonth: 'contract',
        });
        expect(PAID_CHECKOUT_ENABLED).toBe(false);
        expect(paidOffers).toHaveLength(3);
        for (const offer of paidOffers) {
            expect(offer.checkoutUrl).toBeNull();
            expect(offer.paidCheckoutEnabled).toBe(false);
        }
    });

    it.each([undefined, 'unknown-plan'])(
        'falls back to Core company defaults for an unrecognized plan code (%s)',
        (planCode) => {
            expect(getDefaultCompanyLimits(planCode)).toEqual({
                maxUsers: 10,
                maxFacilities: 2,
            });
        },
    );
});
