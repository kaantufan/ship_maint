import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AVAILABILITY_CONTRACT,
  GATEWAY_ROUTES,
  LEGACY_REDIRECTS,
  LOCALES,
  MEDIA_CONTRACT,
  ROUTES,
} from './config.mjs';
import { LANDING_CONTRACT, validateLandingContract } from './contract.mjs';
import { routeHref } from './templates/route-links.mjs';

test('commercial routes use explicit locale directories', () => {
  assert.deepEqual(ROUTES.map(({ id, tr, en }) => ({ id, tr, en })), [
    { id: 'home', tr: '/tr/', en: '/en/' },
    { id: 'product', tr: '/tr/urun/', en: '/en/product/' },
    { id: 'solutions', tr: '/tr/cozumler/', en: '/en/solutions/' },
    { id: 'pricing', tr: '/tr/fiyatlandirma/', en: '/en/pricing/' },
    { id: 'resources', tr: '/tr/kaynaklar/', en: '/en/resources/' },
    { id: 'about', tr: '/tr/hakkimizda/', en: '/en/about/' },
    { id: 'contact', tr: '/tr/iletisim/', en: '/en/contact/' },
  ]);
  assert.deepEqual(GATEWAY_ROUTES.map(({ path }) => path), ['/', '/landing.html']);
  assert.equal(LEGACY_REDIRECTS.length, 12);
  assert.ok(LEGACY_REDIRECTS.every(({ from, to }) => from.endsWith('.html') && to.endsWith('/')));
});

test('route links reject unsupported locales and encode fragments', () => {
  assert.equal(routeHref('tr', 'solutions', 'su & atık'), '/tr/cozumler/#su%20%26%20at%C4%B1k');
  assert.throws(() => routeHref('de', 'home'), /Unsupported landing locale/);
  assert.throws(() => routeHref('en', 'missing'), /Unknown landing route/);
});

test('landing contract validates locale, page, claim, availability, legal, media, and route contracts', () => {
  const result = validateLandingContract(LANDING_CONTRACT);
  assert.deepEqual(result.locales, LOCALES.map(({ id }) => id));
  assert.equal(result.pages, ROUTES.length * LOCALES.length);
  assert.equal(result.claims, 0);
  assert.equal(result.availability, AVAILABILITY_CONTRACT.stage);
  assert.equal(result.legal.status, 'HOLD');
  assert.equal(result.media, MEDIA_CONTRACT.length);
  assert.equal(result.routes, ROUTES.length * LOCALES.length);
  assert.equal(result.gateways, GATEWAY_ROUTES.length);
  assert.equal(result.redirects, LEGACY_REDIRECTS.length);
});

test('availability contract permits only case-by-case private beta with an approximate walkthrough target', () => {
  assert.equal(AVAILABILITY_CONTRACT.stage, 'private-beta');
  assert.equal(AVAILABILITY_CONTRACT.pricing, 'case-by-case');
  assert.equal(AVAILABILITY_CONTRACT.walkthroughTiming, 'approximate');
  assert.equal(AVAILABILITY_CONTRACT.walkthroughMinutesTarget, 20);
  assert.equal(Object.hasOwn(AVAILABILITY_CONTRACT, 'responseBusinessDays'), false);

  assert.throws(
    () => validateLandingContract({ ...LANDING_CONTRACT, availability: { ...AVAILABILITY_CONTRACT, walkthroughTiming: 'guaranteed' } }),
    /availability contract/i,
  );
});

test('landing contract rejects missing localized page copy and unsafe redirect targets', () => {
  const missingPage = {
    ...LANDING_CONTRACT,
    content: { ...LANDING_CONTRACT.content, en: { ...LANDING_CONTRACT.content.en, pages: { ...LANDING_CONTRACT.content.en.pages, contact: undefined } } },
  };
  assert.throws(() => validateLandingContract(missingPage), /page contract.*contact.*en/i);

  const unsafeRedirect = {
    ...LANDING_CONTRACT,
    redirects: [...LANDING_CONTRACT.redirects, { from: '/old.html', to: 'https://example.com/' }],
  };
  assert.throws(() => validateLandingContract(unsafeRedirect), /redirect contract/i);
});

test('landing contract requires the exact legacy redirect matrix', () => {
  const alteredSource = {
    ...LANDING_CONTRACT,
    redirects: LANDING_CONTRACT.redirects.map((redirect, index) => index === 0 ? { ...redirect, from: '/old-product.html' } : redirect),
  };
  assert.throws(() => validateLandingContract(alteredSource), /redirect contract/i);

  const crossLocale = {
    ...LANDING_CONTRACT,
    redirects: LANDING_CONTRACT.redirects.map((redirect, index) => index === 0 ? { ...redirect, locale: 'en' } : redirect),
  };
  assert.throws(() => validateLandingContract(crossLocale), /redirect contract/i);

  const alteredTarget = {
    ...LANDING_CONTRACT,
    redirects: LANDING_CONTRACT.redirects.map((redirect, index) => index === 0 ? { ...redirect, to: '/tr/cozumler/' } : redirect),
  };
  assert.throws(() => validateLandingContract(alteredTarget), /redirect contract/i);

  const alteredNoindex = {
    ...LANDING_CONTRACT,
    redirects: LANDING_CONTRACT.redirects.map((redirect, index) => index === 0 ? { ...redirect, noindex: false } : redirect),
  };
  assert.throws(() => validateLandingContract(alteredNoindex), /redirect contract/i);

  const missingRecord = { ...LANDING_CONTRACT, redirects: LANDING_CONTRACT.redirects.slice(1) };
  assert.throws(() => validateLandingContract(missingRecord), /redirect contract/i);
});

test('landing contract rejects missing nested template content', () => {
  const modules = LANDING_CONTRACT.content.tr.product.modules.map((module, index) => index === 0 ? { ...module, body: '' } : module);
  const missingModuleBody = {
    ...LANDING_CONTRACT,
    content: {
      ...LANDING_CONTRACT.content,
      tr: { ...LANDING_CONTRACT.content.tr, product: { ...LANDING_CONTRACT.content.tr.product, modules } },
    },
  };
  assert.throws(() => validateLandingContract(missingModuleBody), /content contract.*product.*modules.*body/i);

  const missingHomeCta = {
    ...LANDING_CONTRACT,
    content: {
      ...LANDING_CONTRACT.content,
      en: {
        ...LANDING_CONTRACT.content.en,
        home: { ...LANDING_CONTRACT.content.en.home, hero: { ...LANDING_CONTRACT.content.en.home.hero, primary: undefined } },
      },
    },
  };
  assert.throws(() => validateLandingContract(missingHomeCta), /content contract.*home.*hero.*primary/i);
});
