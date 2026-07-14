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
  assert.deepEqual(LEGACY_REDIRECTS, [
    { from: '/urun.html', to: '/tr/urun/', locale: 'tr', noindex: true },
    { from: '/cozumler.html', to: '/tr/cozumler/', locale: 'tr', noindex: true },
    { from: '/fiyatlandirma.html', to: '/tr/fiyatlandirma/', locale: 'tr', noindex: true },
    { from: '/kaynaklar.html', to: '/tr/kaynaklar/', locale: 'tr', noindex: true },
    { from: '/hakkimizda.html', to: '/tr/hakkimizda/', locale: 'tr', noindex: true },
    { from: '/iletisim.html', to: '/tr/iletisim/', locale: 'tr', noindex: true },
    { from: '/en/product.html', to: '/en/product/', locale: 'en', noindex: true },
    { from: '/en/sectors.html', to: '/en/solutions/', locale: 'en', noindex: true },
    { from: '/en/pricing.html', to: '/en/pricing/', locale: 'en', noindex: true },
    { from: '/en/resources.html', to: '/en/resources/', locale: 'en', noindex: true },
    { from: '/en/about.html', to: '/en/about/', locale: 'en', noindex: true },
    { from: '/en/contact.html', to: '/en/contact/', locale: 'en', noindex: true },
  ]);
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
  assert.throws(
    () => validateLandingContract({ ...LANDING_CONTRACT, availability: { ...AVAILABILITY_CONTRACT, selfServeSignup: true } }),
    /availability contract/i,
  );
  assert.throws(
    () => validateLandingContract({ ...LANDING_CONTRACT, availability: { ...AVAILABILITY_CONTRACT, walkthroughMinutesTarget: 21 } }),
    /availability contract/i,
  );
  assert.throws(
    () => validateLandingContract({ ...LANDING_CONTRACT, availability: { ...AVAILABILITY_CONTRACT, responseBusinessDays: 1 } }),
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

test('landing contract requires the exact five bilingual legal HOLD routes', () => {
  const expected = [
    { id: 'privacy', tr: '/tr/gizlilik/', en: '/en/privacy/', required: true },
    { id: 'terms', tr: '/tr/kullanim-kosullari/', en: '/en/terms/', required: true },
    { id: 'cookies', tr: '/tr/cerez-politikasi/', en: '/en/cookies/', required: true },
    { id: 'security', tr: '/tr/guvenlik/', en: '/en/security/', required: true },
    { id: 'dpa', tr: '/tr/dpa/', en: '/en/dpa/', required: true },
  ];
  assert.deepEqual(LANDING_CONTRACT.legal.definitions, expected);
  for (const mutation of [
    expected.slice(0, 4),
    expected.map((entry) => entry.id === 'dpa' ? { ...entry, required: false } : entry),
    expected.map((entry) => entry.id === 'terms' ? { ...entry, tr: '/tr/kosullar/' } : entry),
    expected.map((entry) => entry.id === 'cookies' ? { ...entry, tr: '/tr/cerezler/' } : entry),
  ]) {
    assert.throws(
      () => validateLandingContract({ ...LANDING_CONTRACT, legal: { ...LANDING_CONTRACT.legal, definitions: mutation } }),
      /legal contract/i,
    );
  }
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

test('landing contract rejects wrong nested collection item types before rendering', () => {
  const cases = [
    {
      label: 'home value card object',
      content: {
        ...LANDING_CONTRACT.content.tr,
        home: {
          ...LANDING_CONTRACT.content.tr.home,
          field: { ...LANDING_CONTRACT.content.tr.home.field, items: [{ label: 'wrong' }, ...LANDING_CONTRACT.content.tr.home.field.items.slice(1)] },
        },
      },
    },
    {
      label: 'product module string',
      content: {
        ...LANDING_CONTRACT.content.tr,
        product: { ...LANDING_CONTRACT.content.tr.product, modules: ['wrong', ...LANDING_CONTRACT.content.tr.product.modules.slice(1)] },
      },
    },
    {
      label: 'product module missing title',
      content: {
        ...LANDING_CONTRACT.content.tr,
        product: {
          ...LANDING_CONTRACT.content.tr.product,
          modules: [
            { name: LANDING_CONTRACT.content.tr.product.modules[0].name, body: LANDING_CONTRACT.content.tr.product.modules[0].body },
            ...LANDING_CONTRACT.content.tr.product.modules.slice(1),
          ],
        },
      },
    },
    {
      label: 'pricing factor string',
      content: {
        ...LANDING_CONTRACT.content.tr,
        pricing: { ...LANDING_CONTRACT.content.tr.pricing, factors: ['wrong', ...LANDING_CONTRACT.content.tr.pricing.factors.slice(1)] },
      },
    },
    {
      label: 'resource FAQ wrong body type',
      content: {
        ...LANDING_CONTRACT.content.tr,
        resources: {
          ...LANDING_CONTRACT.content.tr.resources,
          faqs: [{ ...LANDING_CONTRACT.content.tr.resources.faqs[0], body: ['wrong'] }, ...LANDING_CONTRACT.content.tr.resources.faqs.slice(1)],
        },
      },
    },
    {
      label: 'about principle string',
      content: {
        ...LANDING_CONTRACT.content.tr,
        about: { ...LANDING_CONTRACT.content.tr.about, principles: ['wrong', ...LANDING_CONTRACT.content.tr.about.principles.slice(1)] },
      },
    },
    {
      label: 'contact prompt object',
      content: {
        ...LANDING_CONTRACT.content.tr,
        contact: { ...LANDING_CONTRACT.content.tr.contact, prompts: [{ label: 'wrong' }, ...LANDING_CONTRACT.content.tr.contact.prompts.slice(1)] },
      },
    },
    {
      label: 'sector terms string',
      content: {
        ...LANDING_CONTRACT.content.tr,
        sectorAtlas: {
          ...LANDING_CONTRACT.content.tr.sectorAtlas,
          maritime: { ...LANDING_CONTRACT.content.tr.sectorAtlas.maritime, terms: 'wrong' },
        },
      },
    },
    {
      label: 'sector entry non-object',
      content: {
        ...LANDING_CONTRACT.content.tr,
        sectorAtlas: { ...LANDING_CONTRACT.content.tr.sectorAtlas, maritime: 'wrong' },
      },
    },
  ];

  for (const { label, content } of cases) {
    assert.throws(
      () => validateLandingContract({ ...LANDING_CONTRACT, content: { ...LANDING_CONTRACT.content, tr: content } }),
      /content contract/i,
      label,
    );
  }
});

test('landing contract rejects duplicate and unsafe product proof tab ids', () => {
  for (const id of ['work-orders', '../reports']) {
    const tabs = LANDING_CONTRACT.content.en.product.proofTabs.map((tab, index) => index === 1 ? { ...tab, id } : tab);
    const enContent = { ...LANDING_CONTRACT.content.en, product: { ...LANDING_CONTRACT.content.en.product, proofTabs: tabs } };
    assert.throws(
      () => validateLandingContract({ ...LANDING_CONTRACT, content: { ...LANDING_CONTRACT.content, en: enContent } }),
      /content contract.*proofTabs/i,
    );
  }
});

test('localized sector content mirrors the exact backend gated matrix and universal capability set', () => {
  const expectedUniversal = ['WORK_ORDERS', 'CHECKLIST', 'INVENTORY', 'MANUALS'];
  const expectedGated = {
    default: [],
    maritime: ['FLEET', 'CERTIFICATES', 'SURVEYS', 'COMPLIANCE'],
    aviation: ['FLEET', 'CERTIFICATES', 'COMPLIANCE'],
    manufacturing: [],
    facility: [],
    transportation: ['FLEET'],
    energy: ['CERTIFICATES', 'COMPLIANCE'],
    telecommunications: [],
    agriculture: [],
    construction: [],
    water: ['CERTIFICATES', 'COMPLIANCE'],
  };

  for (const locale of ['tr', 'en']) {
    for (const [sectorId, sector] of Object.entries(LANDING_CONTRACT.content[locale].sectorAtlas)) {
      assert.deepEqual(sector.universalCapabilities.map(({ id }) => id), expectedUniversal, `${locale}:${sectorId} universal`);
      assert.deepEqual(sector.sectorDependentModules.map(({ id }) => id), expectedGated[sectorId], `${locale}:${sectorId} gated`);
      assert.deepEqual(sector.availability, { universal: 'all-sectors', sectorDependent: 'sector-dependent' });
      for (const capability of [...sector.universalCapabilities, ...sector.sectorDependentModules]) {
        assert.equal(typeof capability.label, 'string');
        assert.ok(capability.label.length > 0);
      }
    }
  }

  const maritime = LANDING_CONTRACT.content.en.sectorAtlas.maritime;
  const invalidMaritime = { ...maritime, sectorDependentModules: maritime.sectorDependentModules.slice(0, -1) };
  const invalidEnglish = {
    ...LANDING_CONTRACT.content.en,
    sectorAtlas: { ...LANDING_CONTRACT.content.en.sectorAtlas, maritime: invalidMaritime },
  };
  assert.throws(
    () => validateLandingContract({ ...LANDING_CONTRACT, content: { ...LANDING_CONTRACT.content, en: invalidEnglish } }),
    /gated feature matrix/i,
  );
});

test('landing contract rejects deleted keys from every template singleton structure', () => {
  const heroWithoutPrimary = omitKey(LANDING_CONTRACT.content.tr.home.hero, 'primary');
  const cases = [
    ['nav', { ...LANDING_CONTRACT.content.tr, nav: omitKey(LANDING_CONTRACT.content.tr.nav, 'demo') }],
    ['footer', { ...LANDING_CONTRACT.content.tr, footer: omitKey(LANDING_CONTRACT.content.tr.footer, 'statement') }],
    ['actions', { ...LANDING_CONTRACT.content.tr, actions: omitKey(LANDING_CONTRACT.content.tr.actions, 'learnMore') }],
    ['home.hero', { ...LANDING_CONTRACT.content.tr, home: { ...LANDING_CONTRACT.content.tr.home, hero: heroWithoutPrimary } }],
    ['home.field', { ...LANDING_CONTRACT.content.tr, home: { ...LANDING_CONTRACT.content.tr.home, field: omitKey(LANDING_CONTRACT.content.tr.home.field, 'title') } }],
    ['home.sectors', { ...LANDING_CONTRACT.content.tr, home: { ...LANDING_CONTRACT.content.tr.home, sectors: omitKey(LANDING_CONTRACT.content.tr.home.sectors, 'atlasTitle') } }],
    ['home.workOrder', { ...LANDING_CONTRACT.content.tr, home: { ...LANDING_CONTRACT.content.tr.home, workOrder: omitKey(LANDING_CONTRACT.content.tr.home.workOrder, 'title') } }],
    ['home.ai', { ...LANDING_CONTRACT.content.tr, home: { ...LANDING_CONTRACT.content.tr.home, ai: omitKey(LANDING_CONTRACT.content.tr.home.ai, 'citation') } }],
    ['home.trust', { ...LANDING_CONTRACT.content.tr, home: { ...LANDING_CONTRACT.content.tr.home, trust: omitKey(LANDING_CONTRACT.content.tr.home.trust, 'title') } }],
    ['home.proof', { ...LANDING_CONTRACT.content.tr, home: { ...LANDING_CONTRACT.content.tr.home, proof: omitKey(LANDING_CONTRACT.content.tr.home.proof, 'items') } }],
    ['home.closing', { ...LANDING_CONTRACT.content.tr, home: { ...LANDING_CONTRACT.content.tr.home, closing: omitKey(LANDING_CONTRACT.content.tr.home.closing, 'primary') } }],
    ['product', { ...LANDING_CONTRACT.content.tr, product: omitKey(LANDING_CONTRACT.content.tr.product, 'proofTitle') }],
    ['pricing', { ...LANDING_CONTRACT.content.tr, pricing: omitKey(LANDING_CONTRACT.content.tr.pricing, 'scopeNote') }],
    ['resources', { ...LANDING_CONTRACT.content.tr, resources: omitKey(LANDING_CONTRACT.content.tr.resources, 'faqTitle') }],
    ['about', { ...LANDING_CONTRACT.content.tr, about: omitKey(LANDING_CONTRACT.content.tr.about, 'quote') }],
    ['contact', { ...LANDING_CONTRACT.content.tr, contact: omitKey(LANDING_CONTRACT.content.tr.contact, 'note') }],
    ['pages.home', {
      ...LANDING_CONTRACT.content.tr,
      pages: { ...LANDING_CONTRACT.content.tr.pages, home: omitKey(LANDING_CONTRACT.content.tr.pages.home, 'heading') },
    }],
  ];

  for (const [label, trContent] of cases) {
    assert.throws(
      () => validateLandingContract({ ...LANDING_CONTRACT, content: { ...LANDING_CONTRACT.content, tr: trContent } }),
      /(?:content|page) contract/i,
      label,
    );
  }
});

test('landing contract rejects extra keys in template singleton structures', () => {
  for (const [label, trContent] of [
    ['nav', { ...LANDING_CONTRACT.content.tr, nav: { ...LANDING_CONTRACT.content.tr.nav, unsupported: 'wrong' } }],
    ['product', { ...LANDING_CONTRACT.content.tr, product: { ...LANDING_CONTRACT.content.tr.product, unsupported: 'wrong' } }],
    ['home.hero', {
      ...LANDING_CONTRACT.content.tr,
      home: { ...LANDING_CONTRACT.content.tr.home, hero: { ...LANDING_CONTRACT.content.tr.home.hero, unsupported: 'wrong' } },
    }],
  ]) {
    assert.throws(
      () => validateLandingContract({ ...LANDING_CONTRACT, content: { ...LANDING_CONTRACT.content, tr: trContent } }),
      /content contract/i,
      label,
    );
  }
});

function omitKey(record, key) {
  return Object.fromEntries(Object.entries(record).filter(([entryKey]) => entryKey !== key));
}
