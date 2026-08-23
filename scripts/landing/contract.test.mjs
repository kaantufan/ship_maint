import assert from 'node:assert/strict';
import test from 'node:test';
import { APPROVED_V61_IMAGES, AVAILABILITY_CONTRACT, LEGACY_REDIRECTS, ROUTES, V61_PAGES } from './config.mjs';
import { LANDING_CONTRACT, validateLandingContract } from './contract.mjs';

test('V6.1 landing contract validates the fixed production manifest', () => {
  assert.deepEqual(validateLandingContract(), {
    locales: 2, routes: 14, pages: 7, images: 16, availability: 'public-evaluation',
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
