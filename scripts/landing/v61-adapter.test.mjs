import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { loadExperience } from './experience.mjs';
import { buildLanding } from './build.mjs';
import { APPROVED_V61_IMAGES, ROUTES, V61_PAGES } from './config.mjs';
import { LEGAL_ROUTE_DEFINITIONS } from './content/claims.mjs';
import { en } from './content/en.mjs';
import { tr } from './content/tr.mjs';
import { renderPricingPage } from './templates/pricing.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const landingSourceRoot = path.join(repoRoot, 'scripts', 'landing');
const approvedImageRoot = path.join(landingSourceRoot, 'v61-source', 'assets', 'img');
const forbiddenDuration = new RegExp([
  ['20', ' dakika'].join(''),
  ['yirmi', ' dakika'].join(''),
  ['20', ' minutes'].join(''),
  ['twenty', ' minutes'].join(''),
  ['20', '-min'].join(''),
  ['walkthrough', 'Minutes', 'Target'].join(''),
].join('|'), 'i');

async function walk(root, prefix = '') {
  const files = [];
  for (const entry of (await readdir(root, { withFileTypes: true })).sort((left, right) => left.name.localeCompare(right.name))) {
    const relative = path.posix.join(prefix, entry.name);
    const absolute = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...await walk(absolute, relative));
    else if (entry.isFile()) files.push(relative);
  }
  return files;
}

async function digest(file) {
  return createHash('sha256').update(await readFile(file)).digest('hex');
}

async function snapshot(root) {
  const files = await walk(root);
  return Promise.all(files.map(async (file) => [file, await digest(path.join(root, file))]));
}

function outputPath(route, locale) {
  const url = locale === 'tr' ? route.tr : route.en;
  return path.join(url.slice(1), 'index.html');
}

test('tracked V6.1 photographs preserve the approved artifact bytes', async () => {
  assert.equal(Object.keys(APPROVED_V61_IMAGES).length, 6);
  for (const [relative, expected] of Object.entries(APPROVED_V61_IMAGES)) {
    assert.equal(await digest(path.join(approvedImageRoot, relative)), expected, relative);
  }
});

test('public V6.1 photographs are byte-identical hashed copies of the approved originals', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-images-'));
  const result = await buildLanding({ outDir, publish: false });
  for (const [relative, expected] of Object.entries(APPROVED_V61_IMAGES)) {
    const emitted = result.assetMap[`img/${relative}`];
    assert.match(emitted, /^assets\/.+\.[a-f0-9]{10}\.jpg$/);
    assert.equal(await digest(path.join(outDir, emitted)), expected, relative);
  }
});

test('V6.1 page manifest publishes exactly eight bilingual commercial pairs', () => {
  assert.deepEqual(Object.keys(V61_PAGES), ROUTES.map((route) => route.id));
  assert.equal(ROUTES.length, 8);
  assert.equal(new Set(ROUTES.flatMap((route) => [route.tr, route.en])).size, 16);
});

test('V6.1 build is deterministic and contains only hashed runtime assets', async () => {
  const first = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-first-'));
  const second = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-second-'));
  await buildLanding({ outDir: first, publish: false });
  await buildLanding({ outDir: second, publish: false });
  assert.deepEqual(await snapshot(first), await snapshot(second));

  for (const file of await walk(first)) {
    if (!file.startsWith('assets/') || (await loadExperience()).pins.has(file)) continue;
    assert.match(file, /^assets\/.+\.[a-f0-9]{10}\.[a-z0-9]+$/i, file);
  }
});

test('all canonical pages render approved V6.1 chrome, locale, metadata, and counterpart links', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-pages-'));
  const result = await buildLanding({ outDir, publish: false });
  for (const route of ROUTES.filter(({ id }) => id !== 'home')) { // the home pages are the opening experience's own HTML (next test)
    for (const locale of ['tr', 'en']) {
      const file = outputPath(route, locale);
      const html = await readFile(path.join(outDir, file), 'utf8');
      const own = locale === 'tr' ? route.tr : route.en;
      const counterpart = locale === 'tr' ? route.en : route.tr;
      assert.match(html, new RegExp(`<html lang="${locale}" data-lang="${locale}">`));
      assert.match(html, /class="nav"/);
      assert.match(html, /class="foot"/);
      assert.match(html, /href="https:\/\/app\.neryth\.com\/login"/);
      assert.match(html, /(?:Giriş|Panele giriş|Log in|Open dashboard)/);
      assert.match(html, new RegExp(`rel="canonical" href="https://neryth\\.com${own.replaceAll('/', '\\/')}"`));
      assert.match(html, new RegExp(`hreflang="${locale === 'tr' ? 'en' : 'tr'}" href="https://neryth\\.com${counterpart.replaceAll('/', '\\/')}"`));
      assert.match(html, new RegExp(`class="[^"]*lang-switch[^"]*"[^>]*>[\\s\\S]*href="${counterpart.replaceAll('/', '\\/')}"`));
      assert.equal((html.match(/<h1\b/g) ?? []).length, 1, file);
      assert.doesNotMatch(html, /chrome\.js|preview-tweaks|postMessage|localStorage|sessionStorage/i);
    }
  }
  assert.match(result.assetMap['css/v6.css'], /^assets\/site\.[a-f0-9]{10}\.css$/);
  assert.match(result.assetMap['fonts/neryth-display-latin-ext.woff2'], /^assets\/neryth-display-latin-ext\.[a-f0-9]{10}\.woff2$/);
});

test('home pages are the pinned opening experience, byte for byte, with the regular chrome markers', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-home-'));
  await buildLanding({ outDir, publish: false });
  const { pins } = await loadExperience();
  const homeRoute = ROUTES.find(({ id }) => id === 'home');
  for (const locale of ['tr', 'en']) {
    const file = outputPath(homeRoute, locale);
    const bytes = await readFile(path.join(outDir, file));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), pins.get(file.replaceAll('\\', '/')), file);
    const html = bytes.toString('utf8');
    assert.match(html, new RegExp(`<html lang="${locale}" data-lang="${locale}">`));
    assert.match(html, /<nav class="nav"/);
    assert.match(html, /<footer class="foot"/);
    assert.equal((html.match(/<h1\b/g) ?? []).length, 1, file);
  }
});

test('home and product publish only concise static product areas', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-product-areas-'));
  const result = await buildLanding({ outDir, publish: false });

  const productRoute = ROUTES.find(({ id }) => id === 'product');
  const product = await readFile(path.join(outDir, outputPath(productRoute, 'tr')), 'utf8');

  assert.equal((product.match(/data-product-area/g) ?? []).length, 4);
  assert.doesNotMatch(product, /data-(?:showcase|widget-scenario|product-tour|tour-panel|dashboard-scenes|dashboard-panel)/i);
  assert.doesNotMatch(product.replace(/<[^>]+>/g, ' '), /\b[A-Z]{2,5}-\d{3,}\b|\b\d+(?:\.\d+)?%\b/);
  for (const asset of ['css/widgets.css', 'css/tour.css', 'js/widget-scenarios.js', 'js/widgets.js', 'js/tour.js']) {
    assert.equal(result.assetMap[asset], undefined, asset);
  }
});

test('pricing and sector dormant contracts contain no residual process or filler copy', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-pricing-'));
  await buildLanding({ outDir, publish: false });
  const pricingRoute = ROUTES.find(({ id }) => id === 'pricing');
  const pricing = await readFile(path.join(outDir, outputPath(pricingRoute, 'tr')), 'utf8');
  assert.doesNotMatch(pricing, /class="road-(?:grid|card)/);

  for (const [locale, language] of [['tr', tr], ['en', en]]) {
    assert.equal(Object.hasOwn(language.pricing, 'factors'), false);
    for (const sector of Object.values(language.sectorAtlas)) assert.equal(Object.hasOwn(sector, 'proofLine'), false);
    const rendered = renderPricingPage({ page: language.pages.pricing, language, locale });
    assert.doesNotMatch(rendered, /honest-scope|road-(?:grid|card)/);
  }
});

test('about founder cards are deliberately photo-free', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-about-'));
  await buildLanding({ outDir, publish: false });
  const route = ROUTES.find(({ id }) => id === 'about');
  for (const locale of ['tr', 'en']) {
    const html = await readFile(path.join(outDir, outputPath(route, locale)), 'utf8');
    assert.equal((html.match(/class="f-card f-card-text"/g) ?? []).length, 2);
    assert.doesNotMatch(html, /assets\/product-(?:engineering|strategy)\.[a-f0-9]{10}\.jpg/);
    assert.match(html, /Kaan Tufan/);
    assert.match(html, /Berk Akçakaya/);
    assert.match(html, /Co-founder · Product &amp; Engineering/);
    assert.match(html, /Co-founder · Marketing &amp; Growth/);
  }
});

test('contact is static mailto-only and controllers mutate only authored DOM', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-safe-dom-'));
  const result = await buildLanding({ outDir, publish: false });
  for (const locale of ['tr', 'en']) {
    const route = ROUTES.find(({ id }) => id === 'contact');
    const html = await readFile(path.join(outDir, outputPath(route, locale)), 'utf8');
    assert.match(html, /href="mailto:support\.neryth@gmail\.com\?subject=[^"&]+(?:&amp;body=[^"]+)?"/);
    assert.doesNotMatch(html, /<(?:form|input|select|textarea)\b/i);
  }
  for (const key of ['js/bootstrap.js', 'js/v6.js']) {
    const script = await readFile(path.join(outDir, result.assetMap[key]), 'utf8');
    assert.match(script, /classList/);
    assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|createElement|document\.write|fetch\s*\(|XMLHttpRequest|localStorage|sessionStorage/i);
  }
});

test('tracked source and generated pricing and legal output contain no private or authoring leak', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-leaks-'));
  await buildLanding({ outDir, publish: false });
  const internalReleaseMarker = /(?:NERYTH\s*[,·-]?\s*v\d+(?:\.\d+)?|data-v\d+-)/i;
  for (const [root, label] of [[landingSourceRoot, 'source'], [outDir, 'output']]) {
    for (const file of await walk(root)) {
      if (!/\.(?:html|css|js|mjs|json|xml|txt)$/i.test(file)) continue;
      if (label === 'source' && /(?:^|\/)\S+\.test\.mjs$/i.test(file)) continue;
      const body = await readFile(path.join(root, file), 'utf8');
      assert.doesNotMatch(body, forbiddenDuration, `${label}:${file}`);
      assert.doesNotMatch(body, /fonts\.googleapis\.com|fonts\.gstatic\.com|preview-tweaks|data-preview-only|\/Users\//i, `${label}:${file}`);
      assert.doesNotMatch(body, internalReleaseMarker, `${label}:${file}`);
    }
  }
  const publicFiles = (await walk(outDir)).join('\n');
  for (const route of LEGAL_ROUTE_DEFINITIONS) {
    for (const locale of ['tr', 'en']) {
      assert.match(publicFiles, new RegExp(`^${route[locale].slice(1).replaceAll('/', '\\/')}index\\.html$`, 'm'));
    }
  }
  assert.doesNotMatch(publicFiles, /(?:^|\/)(?:private[._-]?(?:legal|media)|masters?|kvkk)(?:\/|$)/im);
  assert.match(publicFiles, /^\.well-known\/security\.txt$/m);
  assert.doesNotMatch(publicFiles, /(?:^|\/)v6\.[a-f0-9]{10}\.(?:css|js)$/im);
});
