import assert from 'node:assert/strict';
import test from 'node:test';

import {
  COMMERCIAL_OFFERS,
  PAID_CHECKOUT_ENABLED,
} from './catalog.ts';

test('commercial catalog freezes the approved public offer order and package mapping', () => {
  assert.deepEqual(COMMERCIAL_OFFERS.map(({ id }) => id), [
    'evaluation',
    'starter',
    'team',
    'pro',
    'enterprise',
  ]);
  assert.deepEqual(COMMERCIAL_OFFERS.map(({ internalPlanCode }) => internalPlanCode), [
    'evaluation',
    'basic',
    'team',
    'pro',
    'enterprise',
  ]);
  assert.equal(new Set(COMMERCIAL_OFFERS.map(({ internalPlanCode }) => internalPlanCode)).size, 5);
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

test('paid offers disclose fixed limits without public prices or checkout', () => {
  const [, starter, team, pro, enterprise] = COMMERCIAL_OFFERS;
  assert.ok(COMMERCIAL_OFFERS.slice(1).every((offer) => (
    offer.price === null
    && offer.pricingAvailability === 'announced_later'
    && offer.paidCheckoutEnabled === false
    && offer.checkoutUrl === null
  )));
  assert.deepEqual(starter.entitlements, {
    operationalUsersPerActiveFacility: 2,
    activeFacilities: 1,
    protectedStorageMiB: 250,
    aiAssistsPerRollingMonth: 100,
  });
  assert.deepEqual(team.entitlements, {
    operationalUsersPerActiveFacility: 6,
    activeFacilities: 2,
    protectedStorageMiB: 1024,
    aiAssistsPerRollingMonth: 500,
  });
  assert.deepEqual(pro.entitlements, {
    operationalUsersPerActiveFacility: 11,
    activeFacilities: 3,
    protectedStorageMiB: 5120,
    aiAssistsPerRollingMonth: 1500,
  });
  assert.equal(starter.extraUsers.maximum, 2);
  assert.equal(team.extraUsers.maximum, 4);
  assert.equal(pro.extraUsers.maximum, 4);
  assert.equal(enterprise.salesAssisted, true);
  assert.equal(enterprise.publicName, 'Enterprise');
  assert.equal(enterprise.price, null);
});

test('paid checkout is globally fail-closed and no offer contains a checkout URL', () => {
  assert.equal(PAID_CHECKOUT_ENABLED, false);
  assert.ok(COMMERCIAL_OFFERS.every((offer) => offer.checkoutUrl === null));
  assert.ok(COMMERCIAL_OFFERS.every((offer) => offer.paidCheckoutEnabled === false));
});

test('public limits and claims stay bounded', () => {
  for (const offer of COMMERCIAL_OFFERS) {
    const serialized = JSON.stringify(offer);
    assert.doesNotMatch(serialized, /unlimited|class.approv|24\/7|guaranteed|free.forever|lifetime/i);
    assert.ok(offer.publicClaims.every((claim) => claim.length <= 180));
    assert.ok(offer.publicClaims.length > 0);
  }
  assert.doesNotMatch(
    JSON.stringify(COMMERCIAL_OFFERS.map(({ publicClaims }) => publicClaims)),
    /test hypotheses|willingness-to-pay|internal|experiment|USD|EUR/i,
  );
});
