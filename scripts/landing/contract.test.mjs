import assert from 'node:assert/strict';
import test from 'node:test';
import {
  APPROVED_V61_IMAGES,
  AVAILABILITY_CONTRACT,
  FOUNDING_TEAM,
  LEGAL_OPERATOR,
  LEGACY_REDIRECTS,
  ROUTES,
  V61_PAGES,
} from './config.mjs';
import { LANDING_CONTRACT, validateLandingContract } from './contract.mjs';

test('V6.1 landing contract validates the fixed production manifest', () => {
  assert.deepEqual(validateLandingContract(), {
    locales: 2, routes: 14, pages: 7, images: 16, founders: 2, availability: 'public-evaluation',
  });
  assert.equal(Object.keys(AVAILABILITY_CONTRACT).length, 3);
  assert.equal(Object.keys(APPROVED_V61_IMAGES).length, 16);
});

test('contract rejects route drift, external redirects, source traversal, and image hash drift', () => {
  assert.throws(() => validateLandingContract({
    ...LANDING_CONTRACT,
    routes: ROUTES.map((route, index) => index === 0 ? { ...route, en: '/en/home/' } : route),
  }), /route|canonical/i);
  assert.throws(() => validateLandingContract({
    ...LANDING_CONTRACT,
    redirects: LEGACY_REDIRECTS.map((redirect, index) => index === 0 ? { ...redirect, to: 'https://evil.example/' } : redirect),
  }), /root-relative|redirect/i);
  assert.throws(() => validateLandingContract({
    ...LANDING_CONTRACT,
    pages: { ...V61_PAGES, home: { ...V61_PAGES.home, source: '../output/index.html' } },
  }), /source path/i);
  assert.throws(() => validateLandingContract({
    ...LANDING_CONTRACT,
    approvedImages: { ...APPROVED_V61_IMAGES, 'hero.jpg': 'deadbeef' },
  }), /SHA-256/i);
});

test('contract rejects production evaluation availability drift and unsupported fields', () => {
  assert.throws(() => validateLandingContract({
    ...LANDING_CONTRACT,
    availability: { ...AVAILABILITY_CONTRACT, selfServeSignup: false },
  }), /availability/i);
  assert.throws(() => validateLandingContract({
    ...LANDING_CONTRACT,
    availability: { ...AVAILABILITY_CONTRACT, responsePromise: 'soon' },
  }), /keys/i);
});

test('contract fixes the founder roles and current individual operator', () => {
  assert.deepEqual(FOUNDING_TEAM, [
    { name: 'Kaan Tufan', role: 'product-engineering', legalOperator: true },
    { name: 'Berk Akçakaya', role: 'marketing-growth', legalOperator: false },
  ]);
  assert.deepEqual(LEGAL_OPERATOR, {
    name: 'Kaan Tufan',
    tradingName: 'Neryth',
    country: 'Türkiye',
    status: 'individual-operator',
  });
});

test('contract rejects founder duplication, unsupported roles, and ambiguous operators', () => {
  assert.throws(() => validateLandingContract({
    ...LANDING_CONTRACT,
    founders: FOUNDING_TEAM.map((founder) => ({ ...founder, name: 'Kaan Tufan' })),
  }), /founder|duplicate/i);
  assert.throws(() => validateLandingContract({
    ...LANDING_CONTRACT,
    founders: FOUNDING_TEAM.map((founder, index) => index === 1 ? { ...founder, role: 'sales' } : founder),
  }), /founder|role/i);
  assert.throws(() => validateLandingContract({
    ...LANDING_CONTRACT,
    founders: FOUNDING_TEAM.map((founder) => ({ ...founder, legalOperator: true })),
  }), /founder|operator/i);
  assert.throws(() => validateLandingContract({
    ...LANDING_CONTRACT,
    operator: { ...LEGAL_OPERATOR, name: 'Berk Akçakaya' },
  }), /operator/i);
});
