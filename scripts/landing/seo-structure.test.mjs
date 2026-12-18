import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildLanding } from './build.mjs';
import { EXPERIENCE_ROUTES, PAGE_LASTMOD, ROUTES, SOCIAL_IMAGE_SIZE } from './config.mjs';
import { loadExperience } from './experience.mjs';
import { LEGAL_ROUTE_DEFINITIONS } from './content/claims.mjs';
import { readImageDimensions } from './media-check.mjs';
import { LIBRARY_CHUNKS, auditReleaseText } from './release-check.mjs';
import { checkSeo } from './seo-check.mjs';
import { keepLocale } from './templates/v61-layout.mjs';

const ALL_ROUTES = [...ROUTES, ...EXPERIENCE_ROUTES, ...LEGAL_ROUTE_DEFINITIONS];
const ld = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((match) => JSON.parse(match[1]));
const page = (root, route, locale) => readFile(path.join(root, `${route[locale].slice(1)}index.html`), 'utf8');

let sharedRoot;
async function built() {
  if (!sharedRoot) {
    sharedRoot = await mkdtemp(path.join(tmpdir(), 'neryth-landing-structure-'));
    await buildLanding({ outDir: sharedRoot, publish: false });
  }
  return sharedRoot;
}

test('keepLocale removes the other language including nested spans and keeps everything else', () => {
  const html = '<h1><span class="L-tr">Tek <span>iç</span> <em>vurgu</em></span><span class="L-en">One</span></h1><span class="no L-en">x</span><b>kalır</b>';
  assert.equal(keepLocale(html, 'tr'), '<h1><span class="L-tr">Tek <span>iç</span> <em>vurgu</em></span></h1><b>kalır</b>');
  assert.equal(keepLocale(html, 'en'), '<h1><span class="L-en">One</span></h1><span class="no L-en">x</span><b>kalır</b>');
  assert.throws(() => keepLocale('<span class="L-en">open', 'tr'), /Unbalanced/);
});

test('every page ships only its own language and no unresolved bilingual attribute', async () => {
  const root = await built();
  for (const route of ALL_ROUTES) {
    for (const [locale, other] of [['tr', 'en'], ['en', 'tr']]) {
      const html = await page(root, route, locale);
      assert.doesNotMatch(html, new RegExp(`class="[^"]*\\bL-${other}\\b`), `${route[locale]} carries ${other} spans`);
      assert.doesNotMatch(html, /(?:alt|aria-label)="[^"]*\|\|/, route[locale]);
      if (locale === 'en') {
        for (const [, value] of html.matchAll(/\b(?:alt|aria-label)="([^"]*)"/g)) assert.doesNotMatch(value, /[çğıöşüÇĞİÖŞÜ]/, `${route[locale]}: ${value}`);
      }
    }
  }
});

test('x-default follows the English page of each cluster and the gateway no longer canonicalises to Turkish', async () => {
  const root = await built();
  for (const route of ALL_ROUTES) {
    for (const locale of ['tr', 'en']) {
      const html = await page(root, route, locale);
      assert.ok(html.includes(`<link rel="alternate" hreflang="x-default" href="https://neryth.com${route.en}">`), route[locale]);
      assert.ok(html.includes(`<link rel="canonical" href="https://neryth.com${route[locale]}">`), route[locale]);
    }
  }
  for (const gateway of ['index.html', 'landing.html']) {
    const html = await readFile(path.join(root, gateway), 'utf8');
    assert.match(html, /<link rel="canonical" href="https:\/\/neryth\.com\/en\/">/);
    assert.match(html, /noindex,follow/);
  }
});

test('structured data is limited to true facts and to what each page shows', async () => {
  const root = await built();
  for (const locale of ['tr', 'en']) {
    const home = ld(await page(root, ROUTES[0], locale));
    assert.equal(home.length, 1);
    assert.deepEqual(home[0]['@graph'].map((node) => node['@type']), ['Organization', 'WebSite']);
    const productRoute = ROUTES.find(({ id }) => id === 'product');
    const product = ld(await page(root, productRoute, locale))[0]['@graph'];
    assert.deepEqual(product.map((node) => node['@type']), ['BreadcrumbList', 'SoftwareApplication']);
    const software = product[1];
    for (const forbidden of ['offers', 'aggregateRating', 'review']) assert.equal(software[forbidden], undefined);
    assert.equal(software.featureList.length, 8);
    const resourcesRoute = ROUTES.find(({ id }) => id === 'resources');
    const resources = ld(await page(root, resourcesRoute, locale))[0]['@graph'];
    const faq = resources.find((node) => node['@type'] === 'FAQPage');
    assert.equal(faq.mainEntity.length, 8);
    const privacy = ld(await page(root, LEGAL_ROUTE_DEFINITIONS[0], locale))[0]['@graph'];
    assert.deepEqual(privacy.map((node) => node['@type']), ['BreadcrumbList']);
  }
  const everything = JSON.stringify(ld(await page(root, ROUTES[0], 'en')));
  assert.doesNotMatch(everything, /sameAs|aggregateRating|ISO|SOC|class[- ]approved/i);
});

test('sitemap carries committed lastmod dates and reciprocal hreflang alternates for exactly the canonical URLs', async () => {
  const root = await built();
  const sitemap = await readFile(path.join(root, 'sitemap.xml'), 'utf8');
  const entries = [...sitemap.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((match) => match[1]);
  assert.equal(entries.length, 36);
  assert.match(sitemap, /xmlns:xhtml="http:\/\/www\.w3\.org\/1999\/xhtml"/);
  for (const entry of entries) {
    assert.match(entry, /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/);
    assert.equal((entry.match(/<xhtml:link rel="alternate" hreflang="(?:tr|en|x-default)"/g) ?? []).length, 3);
  }
  assert.ok(sitemap.includes(`<loc>https://neryth.com/en/</loc>\n      <lastmod>${PAGE_LASTMOD.home}</lastmod>`));
  assert.doesNotMatch(sitemap, /landing\.html|\.html</);
  const second = await mkdtemp(path.join(tmpdir(), 'neryth-landing-structure-'));
  await buildLanding({ outDir: second, publish: false });
  assert.equal(await readFile(path.join(second, 'sitemap.xml'), 'utf8'), sitemap, 'sitemap must not depend on the clock');
});

test('manifest is neutral and the root favicon is served from the build', async () => {
  const root = await built();
  const manifest = JSON.parse(await readFile(path.join(root, 'site.webmanifest'), 'utf8'));
  assert.equal(manifest.display, 'browser');
  assert.equal(manifest.description, undefined);
  assert.equal(manifest.theme_color, manifest.background_color);
  assert.ok(manifest.icons.every((icon) => icon.purpose === 'any'));
  const ico = await readFile(path.join(root, 'favicon.ico'));
  assert.deepEqual([...ico.subarray(0, 6)], [0, 0, 1, 0, 1, 0]);
});

test('the declared share-image size is the real size of the approved hero photograph', async () => {
  const bytes = await readFile(new URL('./v61-source/assets/img/hero.jpg', import.meta.url));
  assert.deepEqual(readImageDimensions(bytes, '.jpg'), SOCIAL_IMAGE_SIZE);
});

test('public copy leads with ships and never promises what the product does not do', async () => {
  const root = await built();
  const home = { tr: await page(root, ROUTES[0], 'tr'), en: await page(root, ROUTES[0], 'en') };
  assert.match(home.en, /<title>[^<]*[Mm]aintenance[^<]*<\/title>/);
  assert.match(home.tr, /<title>[^<]*[Bb]akım[^<]*<\/title>/);
  // The home pages are the opening experience's: general maintenance title, the four kinds of site named in the description.
  assert.match(home.en, /<meta name="description" content="[^"]*vessels[^"]*factories[^"]*power plants[^"]*pump stations/);
  assert.match(home.tr, /<meta name="description" content="[^"]*[Gg]emi[^"]*fabrika[^"]*santral[^"]*pompa istasyon/);
  assert.equal((home.en.match(/<h1\b/g) ?? []).length, 1);
  assert.equal((home.tr.match(/<h1\b/g) ?? []).length, 1);
  for (const route of ALL_ROUTES) {
    for (const locale of ['tr', 'en']) {
      const text = (await page(root, route, locale)).replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ');
      // Certificate and survey reminders are real (backend expiryReminderService: 60, 30 and 7 days before), so they may be named.
      assert.doesNotMatch(text, /Zapier|\bIoT\b|offline sync|15 sekt|testimonial|aggregateRating/i, `${route[locale]} over-claims`);
      assert.doesNotMatch(text, /(?:is|are|olarak)\s+(?:a\s+)?class[- ]approved|klas onaylı(?:dır| bir sistemdir)/i, `${route[locale]} claims class approval`);
    }
  }
});

// Working without a connection is bounded by the mobile offline lease (mobileAuthorizationService: 7 days by default).
// Longer leases are a company feature with no console field, so the site promises 7 days and never 30.
// Legal pages keep their own storage wording and are not checked here.
const OFFLINE_CLAIM = /without (?:a |an )?(?:connection|internet)|no (?:connection|internet)|offline|bağlantı olmadan|bağlantı yok|internet yok|internetsiz|çevrim\s*dışı/i;

test('every commercial page that claims work without a connection states the 7-day limit and the role restriction', async () => {
  const root = await built();
  let claims = 0;
  for (const route of ROUTES) {
    for (const locale of ['tr', 'en']) {
      const text = (await page(root, route, locale)).replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      if (!OFFLINE_CLAIM.test(text)) continue;
      claims += 1;
      assert.match(text, locale === 'tr' ? /7 güne kadar/ : /up to 7 days/, `${route[locale]} states no offline limit`);
      assert.match(text, locale === 'tr' ? /Saha işi yapma yetkisi olan roller/ : /roles allowed to do field work/, `${route[locale]} omits the role restriction`);
      assert.doesNotMatch(text, /30 (?:days|güne)[^.]{0,30}(?:connection|bağlantı|extend|uzat)|(?:extend|uzat)[^.]{0,60}30/i, `${route[locale]} promises a 30-day offline period`);
      assert.doesNotMatch(text, /(?:offline|connection|internet|bağlantı|çevrim\s*dışı)[^.]{0,60}30[ -]?(?:days?|gün)|30[ -]?(?:days?|gün)[^.]{0,60}(?:offline|connection|internet|bağlantı|çevrim\s*dışı)/i, `${route[locale]} puts a 30-day figure next to the offline claim`);
    }
  }
  assert.ok(claims >= 4, 'product and solutions carry the claim in both languages');
});

// The 3D pages draw their words with script: the experience's own scripts (not the library chunks) carry them. Each language's offline sentence is the approved one,
// and no string of theirs claims more.
test('the experience\'s own scripts carry the offline claim only as the approved sentence, in both languages, and no over-claim', async () => {
  const root = await built();
  const experience = await loadExperience();
  const literal = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
  const claims = { tr: 0, en: 0 };
  let scripts = 0;
  for (const file of experience.pins.keys()) {
    if (!/^assets\/.*\.js$/.test(file) || LIBRARY_CHUNKS.some((pattern) => pattern.test(file))) continue;
    scripts += 1;
    for (const [text] of (await readFile(path.join(root, file), 'utf8')).matchAll(literal)) {
      assert.doesNotMatch(text, /Zapier|\bIoT\b|offline sync|15 sekt|testimonial|aggregateRating/i, `${file} over-claims`);
      assert.doesNotMatch(text, /(?:is|are|olarak)\s+(?:a\s+)?class[- ]approved|klas onaylı(?:dır| bir sistemdir)/i, `${file} claims class approval`);
      if (!OFFLINE_CLAIM.test(text)) continue;
      const locale = /7 güne kadar/.test(text) ? 'tr' : /up to 7 days/.test(text) ? 'en' : null;
      assert.ok(locale, `${file} has an offline claim without its 7-day limit: ${text.slice(0, 80)}`);
      assert.match(text, locale === 'tr' ? /Saha işi yapma yetkisi olan roller/ : /roles allowed to do field work/, `${file} omits the role restriction`);
      assert.doesNotMatch(text, /30[ -]?(?:days?|gün)/i, `${file} puts 30 days next to the offline claim`);
      claims[locale] += 1;
    }
  }
  assert.ok(scripts >= 3, 'the experience scripts are scanned');
  assert.ok(claims.tr >= 1 && claims.en >= 1, 'both languages carry the approved sentence');
});

test('release scanner allows xhtml alternates to our own origin only', () => {
  const sitemap = (href) => `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml"><url><loc>https://neryth.com/en/</loc><xhtml:link rel="alternate" hreflang="tr" href="${href}"/></url></urlset>`;
  auditReleaseText(sitemap('https://neryth.com/tr/'), 'sitemap.xml');
  assert.throws(() => auditReleaseText(sitemap('https://evil.example/tr/'), 'sitemap.xml'), /undeclared|external/);
});

test('SEO checker rejects a drifted x-default, a stale sitemap date, and an FAQ that differs from the page', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'neryth-landing-seo-neg-'));
  await buildLanding({ outDir: root, publish: false });
  const productPath = path.join(root, 'en', 'product', 'index.html');
  const product = await readFile(productPath, 'utf8');
  await writeFile(productPath, product.replace('hreflang="x-default" href="https://neryth.com/en/product/"', 'hreflang="x-default" href="https://neryth.com/"'));
  await assert.rejects(() => checkSeo(root), /x-default/);
  await writeFile(productPath, product);

  const sitemapPath = path.join(root, 'sitemap.xml');
  const sitemap = await readFile(sitemapPath, 'utf8');
  await writeFile(sitemapPath, sitemap.replace(`<lastmod>${PAGE_LASTMOD.home}</lastmod>`, '<lastmod>2020-01-01</lastmod>'));
  await assert.rejects(() => checkSeo(root), /lastmod/);
  await writeFile(sitemapPath, sitemap);

  const resourcesPath = path.join(root, 'en', 'resources', 'index.html');
  const resources = await readFile(resourcesPath, 'utf8');
  await writeFile(resourcesPath, resources.replace('No. Running hours and readings are entered by your crew.', 'Yes, we install sensors.'));
  await assert.rejects(() => checkSeo(root), /FAQPage/);
  await writeFile(resourcesPath, resources);

  const aboutPath = path.join(root, 'en', 'about', 'index.html');
  const about = await readFile(aboutPath, 'utf8');
  await writeFile(aboutPath, about.replace('</main>', '<img src="/assets/x.jpg" alt="Gemi"></main>'));
  await assert.rejects(() => checkSeo(root), /width and height/);
  await writeFile(aboutPath, about);
  assert.equal((await checkSeo(root)).pages, 36);
});
