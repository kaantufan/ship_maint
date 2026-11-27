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

test('evaluation is a bounded 30-day no-card offer rather than a permanent free plan', () => {
  const evaluation = COMMERCIAL_OFFERS[1];
  expect(evaluation.durationDays).toBe(30);
  expect(evaluation.cardRequired).toBe(false);
  expect(evaluation.autoRenews).toBe(false);
  expect(evaluation.entitlements).toStrictEqual({
    operationalUsersPerActiveFacility: 2,
    activeFacilities: 1,
    protectedStorageMiB: 250,
    aiAssistsPerUserPerMonth: 10,
  });
  expect(JSON.stringify(evaluation)).not.toMatch(/free.forever|lifetime|unlimited/i);
});

test('paid offers disclose fixed limits and published list prices without checkout', () => {
  const [free, evaluation, starter, team, pro, enterprise] = COMMERCIAL_OFFERS;
  expect(COMMERCIAL_OFFERS.every((offer) => (
    offer.paidCheckoutEnabled === false
    && offer.checkoutUrl === null
  ))).toBe(true);
  expect([free, evaluation].map((offer) => [offer.pricingAvailability, offer.price, offer.extraUsers.publicPrice]))
    .toStrictEqual([['free', null, null], ['free', null, null]]);
  expect([starter, team, pro].map((offer) => [offer.pricingAvailability, offer.price]))
    .toStrictEqual([
      ['list_price', { currency: 'USD', monthly: 45, annual: 450 }],
      ['list_price', { currency: 'USD', monthly: 100, annual: 1000 }],
      ['list_price', { currency: 'USD', monthly: 180, annual: 1800 }],
    ]);
  for (const offer of [starter, team, pro]) {
    expect(offer.extraUsers.publicPrice).toStrictEqual({ currency: 'USD', monthly: 15, annual: 150 });
    // Annual is a 12-month commitment billed as ten months.
    expect(offer.price!.annual).toBe(offer.price!.monthly * 10);
  }
  expect(enterprise.pricingAvailability).toBe('contract_only');
  expect(enterprise.extraUsers.publicPrice).toBe(null);
  expect(starter.entitlements).toStrictEqual({
    operationalUsersPerActiveFacility: 2,
    activeFacilities: 1,
    protectedStorageMiB: 250,
    aiAssistsPerUserPerMonth: 50,
  });
  expect(team.entitlements).toStrictEqual({
    operationalUsersPerActiveFacility: 6,
    activeFacilities: 2,
    protectedStorageMiB: 1024,
    aiAssistsPerUserPerMonth: 80,
  });
  expect(pro.entitlements).toStrictEqual({
    operationalUsersPerActiveFacility: 11,
    activeFacilities: 3,
    protectedStorageMiB: 5120,
    aiAssistsPerUserPerMonth: 130,
  });
  expect(starter.extraUsers.maximum).toBe(2);
  expect(team.extraUsers.maximum).toBe(4);
  expect(pro.extraUsers.maximum).toBe(4);
  expect(enterprise.salesAssisted).toBe(true);
  expect(enterprise.publicName).toBe('Enterprise');
  expect(enterprise.price).toBe(null);
});

test('the per-vessel EUR proposal never enters the catalog', () => {
  expect(JSON.stringify(COMMERCIAL_OFFERS)).not.toMatch(/EUR|€|\b(?:149|179|249|299)\b/);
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
  ).not.toMatch(/test hypotheses|willingness-to-pay|internal|experiment|USD|EUR/i);
});
