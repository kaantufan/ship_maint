import { expect, test } from 'vitest';

import {
  COMMERCIAL_ADD_ONS,
  COMMERCIAL_OFFERS,
  NO_USER_LIMIT_MIN_USERS,
  PAID_CHECKOUT_ENABLED,
} from './catalog.ts';

const PROFESSIONAL_LIMITS = {
  operationalUsers: 25,
  sites: 'no_limit',
  equipment: 10000,
  protectedStorageMiB: 51200,
  aiAssistsPerMonth: 1500,
};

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
  for (const offer of COMMERCIAL_OFFERS) {
    expect(Object.isFrozen(offer)).toBe(true);
    expect(Object.isFrozen(offer.entitlements)).toBe(true);
    expect(Object.isFrozen(offer.publicClaims)).toBe(true);
    expect(offer.price === null || Object.isFrozen(offer.price)).toBe(true);
  }
  expect(NO_USER_LIMIT_MIN_USERS).toBe(999);
});

test('every offer is a package: no per-vessel prices, fleet sizes or per-user AI fields', () => {
  for (const offer of COMMERCIAL_OFFERS) {
    expect(offer.billingMetric).toBe('package');
    expect(Object.keys(offer.entitlements).sort()).toStrictEqual(
      ['aiAssistsPerMonth', 'equipment', 'operationalUsers', 'protectedStorageMiB', 'sites'],
    );
    expect(offer).not.toHaveProperty('minActiveFacilities');
    expect(offer).not.toHaveProperty('extraUsers');
  }
  expect(JSON.stringify(COMMERCIAL_OFFERS)).not.toMatch(/perVessel|PerActiveFacility|activeFacilities|PerUser/);
});

test('free is the permanent no-card open-sign-up plan and never has a duration', () => {
  const free = COMMERCIAL_OFFERS[0];
  expect(free.id).toBe('free');
  expect(free.durationDays).toBe(null);
  expect(free.cardRequired).toBe(false);
  expect(free.autoRenews).toBe(false);
  expect(free.salesAssisted).toBe(false);
  expect([free.pricingAvailability, free.price]).toStrictEqual(['free', null]);
  expect(free.entitlements).toStrictEqual({
    operationalUsers: 3,
    sites: 1,
    equipment: 100,
    protectedStorageMiB: 250,
    aiAssistsPerMonth: 20,
  });
});

test('evaluation is the 30-day no-card pilot with Professional limits', () => {
  const evaluation = COMMERCIAL_OFFERS[1];
  expect(evaluation.publicName).toBe('Pilot');
  expect(evaluation.durationDays).toBe(30);
  expect(evaluation.cardRequired).toBe(false);
  expect(evaluation.autoRenews).toBe(false);
  expect(evaluation.salesAssisted).toBe(true);
  expect([evaluation.pricingAvailability, evaluation.price]).toStrictEqual(['free', null]);
  expect(evaluation.entitlements).toStrictEqual(PROFESSIONAL_LIMITS);
  expect(JSON.stringify(evaluation)).not.toMatch(/free.forever|lifetime|unlimited/i);
});

test('Starter and Professional publish package list prices in USD without checkout', () => {
  const [, , starter, team, pro, enterprise] = COMMERCIAL_OFFERS;
  expect([starter.publicName, pro.publicName, enterprise.publicName]).toStrictEqual(['Starter', 'Professional', 'Enterprise']);
  expect(starter.price).toStrictEqual({ currency: 'USD', monthly: 119, monthlyAnnual: 99 });
  expect(pro.price).toStrictEqual({ currency: 'USD', monthly: 299, monthlyAnnual: 249 });
  expect([starter, pro].map(({ pricingAvailability, salesAssisted, cardRequired }) => [pricingAvailability, salesAssisted, cardRequired]))
    .toStrictEqual([['list_price', true, false], ['list_price', true, false]]);
  expect(starter.entitlements).toStrictEqual({
    operationalUsers: 8,
    sites: 'no_limit',
    equipment: 2000,
    protectedStorageMiB: 10240,
    aiAssistsPerMonth: 400,
  });
  expect(pro.entitlements).toStrictEqual(PROFESSIONAL_LIMITS);
  // Team is the earlier tier, kept only for existing workspaces, with Starter limits.
  expect([team.pricingAvailability, team.price]).toStrictEqual(['not_offered', null]);
  expect(team.entitlements).toStrictEqual(starter.entitlements);
});

test('Enterprise is set by agreement with unlimited sites', () => {
  const enterprise = COMMERCIAL_OFFERS[5];
  expect(enterprise.salesAssisted).toBe(true);
  expect([enterprise.pricingAvailability, enterprise.price]).toStrictEqual(['contract_only', null]);
  expect(enterprise.entitlements).toStrictEqual({
    operationalUsers: 'contract',
    sites: 'no_limit',
    equipment: 'contract',
    protectedStorageMiB: 'contract',
    aiAssistsPerMonth: 'contract',
  });
});

test('add-ons: extra user and extra 2,000 equipment on Starter and Professional', () => {
  expect(Object.isFrozen(COMMERCIAL_ADD_ONS)).toBe(true);
  expect(COMMERCIAL_ADD_ONS.every((addOn) => Object.isFrozen(addOn) && Object.isFrozen(addOn.price) && Object.isFrozen(addOn.availableOn))).toBe(true);
  expect(COMMERCIAL_ADD_ONS.map(({ id, unitSize, price, availableOn }) => ({ id, unitSize, price, availableOn }))).toStrictEqual([
    { id: 'extra_user', unitSize: 1, price: { currency: 'USD', monthly: 15, monthlyAnnual: 12 }, availableOn: ['starter', 'pro'] },
    { id: 'extra_equipment', unitSize: 2000, price: { currency: 'USD', monthly: 25, monthlyAnnual: 20 }, availableOn: ['starter', 'pro'] },
  ]);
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
