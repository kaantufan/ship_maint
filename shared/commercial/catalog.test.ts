import assert from 'node:assert/strict';
import test from 'node:test';

import {
  COMMERCIAL_OFFERS,
  PAID_CHECKOUT_ENABLED,
} from './catalog.ts';

test('commercial catalog freezes the approved public offer order and legacy mapping', () => {
  assert.deepEqual(COMMERCIAL_OFFERS.map(({ id }) => id), [
    'evaluation',
    'core',
    'complete',
    'fleet',
  ]);
  assert.deepEqual(COMMERCIAL_OFFERS.map(({ internalPlanCode }) => internalPlanCode), [
    'evaluation',
    'basic',
    'pro',
    'enterprise',
  ]);
  assert.equal(new Set(COMMERCIAL_OFFERS.map(({ internalPlanCode }) => internalPlanCode)).size, 4);
  assert.ok(Object.isFrozen(COMMERCIAL_OFFERS));
  assert.ok(COMMERCIAL_OFFERS.every(Object.isFrozen));
});

test('evaluation is a bounded 30-day no-card offer rather than a permanent free plan', () => {
  const evaluation = COMMERCIAL_OFFERS[0];
  assert.equal(evaluation.durationDays, 30);
  assert.equal(evaluation.cardRequired, false);
  assert.equal(evaluation.autoRenews, false);
  assert.deepEqual(evaluation.entitlements, {
    operationalUsersPerActiveFacility: 2,
    activeFacilities: 1,
    protectedStorageMiB: 250,
    aiAssistsPerRollingMonth: 25,
  });
  assert.doesNotMatch(JSON.stringify(evaluation), /free.forever|lifetime|unlimited/i);
});

test('paid price hypotheses use exact EUR monthly and annualized values', () => {
  const [, core, complete, fleet] = COMMERCIAL_OFFERS;
  assert.deepEqual(core.price, {
    currency: 'EUR',
    monthly: 179,
    annualMonthlyEquivalent: 149,
    annualCommitmentMonths: 12,
  });
  assert.deepEqual(complete.price, {
    currency: 'EUR',
    monthly: 299,
    annualMonthlyEquivalent: 249,
    annualCommitmentMonths: 12,
  });
  assert.equal(fleet.price, null);
  assert.equal(core.billingMetric, 'active_facility');
  assert.equal(complete.billingMetric, 'active_facility');
  assert.equal(fleet.salesAssisted, true);
  assert.equal(fleet.publicName, 'Enterprise');
  assert.equal(core.entitlements.operationalUsersPerActiveFacility, 5);
  assert.equal(complete.entitlements.operationalUsersPerActiveFacility, 15);
  assert.equal(core.entitlements.activeFacilities, 2);
  assert.equal(complete.entitlements.activeFacilities, 2);
});

test('paid checkout is globally fail-closed and no offer contains a checkout URL', () => {
  assert.equal(PAID_CHECKOUT_ENABLED, false);
  assert.ok(COMMERCIAL_OFFERS.every((offer) => offer.checkoutUrl === null));
  assert.ok(COMMERCIAL_OFFERS.filter(({ id }) => id !== 'evaluation').every((offer) => offer.paidCheckoutEnabled === false));
});

test('public limits and claims stay bounded', () => {
  for (const offer of COMMERCIAL_OFFERS) {
    const serialized = JSON.stringify(offer);
    assert.doesNotMatch(serialized, /unlimited|class.approv|24\/7|guaranteed|free.forever|lifetime/i);
    assert.ok(offer.publicClaims.every((claim) => claim.length <= 180));
    assert.ok(offer.publicClaims.length > 0);
  }
});
