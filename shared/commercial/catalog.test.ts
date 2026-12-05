import { expect, test } from 'vitest';

import {
  COMMERCIAL_OFFERS,
  PAID_CHECKOUT_ENABLED,
} from './catalog.ts';

test('commercial catalog freezes the approved public offer order and package mapping', () => {
  expect(COMMERCIAL_OFFERS.map(({ id }) => id)).toStrictEqual([
    'free',
    'evaluation',
    'starter',
    'team',
    'pro',
    'enterprise',
  ]);
  expect(COMMERCIAL_OFFERS.map(({ internalPlanCode }) => internalPlanCode)).toStrictEqual([
    'free',
    'evaluation',
    'basic',
    'team',
    'pro',
    'enterprise',
  ]);
  expect(new Set(COMMERCIAL_OFFERS.map(({ internalPlanCode }) => internalPlanCode)).size).toBe(6);
  expect(Object.isFrozen(COMMERCIAL_OFFERS)).toBe(true);
  expect(COMMERCIAL_OFFERS.every(Object.isFrozen)).toBe(true);
});

test('free is the permanent no-card open-sign-up plan and never has a duration', () => {
  const free = COMMERCIAL_OFFERS[0];
  expect(free.id).toBe('free');
  expect(free.internalPlanCode).toBe('free');
  expect(free.durationDays).toBe(null);
  expect(free.cardRequired).toBe(false);
  expect(free.autoRenews).toBe(false);
  expect(free.salesAssisted).toBe(false);
  expect(free.entitlements).toStrictEqual({
    operationalUsersPerActiveFacility: 3,
    activeFacilities: 1,
    protectedStorageMiB: 250,
    aiAssistsPerUserPerMonth: 10,
  });
});

test('evaluation is the 30-day no-card Fleet Pilot rather than a permanent free plan', () => {
  const evaluation = COMMERCIAL_OFFERS[1];
  expect(evaluation.publicName).toBe('Fleet Pilot');
  expect(evaluation.durationDays).toBe(30);
  expect(evaluation.cardRequired).toBe(false);
  expect(evaluation.autoRenews).toBe(false);
  expect(evaluation.salesAssisted).toBe(true);
  expect(evaluation.minActiveFacilities).toBe(1);
  expect(evaluation.entitlements).toStrictEqual({
    operationalUsersPerActiveFacility: 5,
    activeFacilities: 15,
    protectedStorageMiB: 250,
    aiAssistsPerUserPerMonth: 50,
  });
  expect(JSON.stringify(evaluation)).not.toMatch(/free.forever|lifetime|unlimited/i);
});

test('paid offers publish per-vessel list prices and fleet sizes without checkout', () => {
  const [free, evaluation, starter, team, pro, enterprise] = COMMERCIAL_OFFERS;
  expect(COMMERCIAL_OFFERS.every((offer) => (
    offer.paidCheckoutEnabled === false
    && offer.checkoutUrl === null
  ))).toBe(true);
  expect([free, evaluation].map((offer) => [offer.pricingAvailability, offer.price])).toStrictEqual([['free', null], ['free', null]]);
  expect(starter.price).toStrictEqual({ currency: 'USD', perVesselMonthly: 99, perVesselMonthlyAnnual: 79 });
  expect(pro.price).toStrictEqual({ currency: 'USD', perVesselMonthly: 129, perVesselMonthlyAnnual: 105 });
  expect([starter, pro].map(({ pricingAvailability, salesAssisted, cardRequired }) => [pricingAvailability, salesAssisted, cardRequired]))
    .toStrictEqual([['list_price', true, false], ['list_price', true, false]]);
  expect(pro.publicName).toBe('Fleet Pro');
  // Fleet sizes: Starter 1-3, Fleet Pro 4-15, Enterprise 16+.
  expect([starter, pro, enterprise].map((offer) => [offer.minActiveFacilities, offer.entitlements.activeFacilities]))
    .toStrictEqual([[1, 3], [4, 15], [16, 'contract']]);
  expect(starter.entitlements).toStrictEqual({
    operationalUsersPerActiveFacility: 5,
    activeFacilities: 3,
    protectedStorageMiB: 250,
    aiAssistsPerUserPerMonth: 50,
  });
  expect(pro.entitlements).toStrictEqual({
    operationalUsersPerActiveFacility: 'no_limit',
    activeFacilities: 15,
    protectedStorageMiB: 5120,
    aiAssistsPerUserPerMonth: 130,
  });
  // Team is the earlier tier, kept only for existing workspaces.
  expect([team.pricingAvailability, team.price]).toStrictEqual(['not_offered', null]);
  expect(enterprise.salesAssisted).toBe(true);
  expect(enterprise.publicName).toBe('Enterprise');
  expect([enterprise.pricingAvailability, enterprise.price]).toStrictEqual(['contract_only', null]);
});

test('paid checkout is globally fail-closed and no offer contains a checkout URL', () => {
  expect(PAID_CHECKOUT_ENABLED).toBe(false);
  expect(COMMERCIAL_OFFERS.every((offer) => offer.checkoutUrl === null)).toBe(true);
  expect(COMMERCIAL_OFFERS.every((offer) => offer.paidCheckoutEnabled === false)).toBe(true);
});

test('public limits and claims stay bounded', () => {
  for (const offer of COMMERCIAL_OFFERS) {
    const serialized = JSON.stringify(offer);
    expect(serialized).not.toMatch(/unlimited|class.approv|24\/7|guaranteed|free.forever|lifetime/i);
    expect(offer.publicClaims.every((claim) => claim.length <= 180)).toBe(true);
    expect(offer.publicClaims.length > 0).toBe(true);
  }
  expect(
    JSON.stringify(COMMERCIAL_OFFERS.map(({ publicClaims }) => publicClaims)),
  ).not.toMatch(/test hypotheses|willingness-to-pay|internal|experiment|USD|EUR|founder|discount/i);
});
