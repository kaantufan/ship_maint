import { describe, expect, it } from 'vitest';
import { PLAN_DEFINITIONS } from './planDefinitions';

const { COMMERCIAL_OFFERS, PAID_CHECKOUT_ENABLED } = await import('../../../shared/commercial/catalog.mjs');

type Offer = (typeof COMMERCIAL_OFFERS)[number];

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

    it('keeps Fleet contract-only and out of the paid checkout flow', () => {
        const fleet = offerById('fleet');

        expect(fleet.salesAssisted).toBe(true);
        expect(fleet.entitlements).toEqual({
            operationalUsersPerActiveFacility: 'contract',
            activeFacilities: 'contract',
            protectedStorageMiB: 'contract',
            aiAssistsPerRollingMonth: 'contract',
        });
        expect(fleet.checkoutUrl).toBeNull();
        expect(fleet.paidCheckoutEnabled).toBe(false);
        expect(PAID_CHECKOUT_ENABLED).toBe(false);
    });
});
