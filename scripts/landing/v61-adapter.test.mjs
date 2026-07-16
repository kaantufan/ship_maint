import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildLanding } from './build.mjs';
import { APPROVED_V61_IMAGES, ROUTES, V61_PAGES } from './config.mjs';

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
  assert.equal(Object.keys(APPROVED_V61_IMAGES).length, 16);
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

test('V6.1 page manifest publishes exactly seven bilingual commercial pairs', () => {
  assert.deepEqual(Object.keys(V61_PAGES), ROUTES.map((route) => route.id));
  assert.equal(ROUTES.length, 7);
  assert.equal(new Set(ROUTES.flatMap((route) => [route.tr, route.en])).size, 14);
});

test('V6.1 build is deterministic and contains only hashed runtime assets', async () => {
  const first = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-first-'));
  const second = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-second-'));
  await buildLanding({ outDir: first, publish: false });
  await buildLanding({ outDir: second, publish: false });
  assert.deepEqual(await snapshot(first), await snapshot(second));

  for (const file of await walk(first)) {
    if (!file.startsWith('assets/')) continue;
    assert.match(file, /^assets\/.+\.[a-f0-9]{10}\.[a-z0-9]+$/i, file);
  }
});

test('all canonical pages render approved V6.1 chrome, locale, metadata, and counterpart links', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-pages-'));
  const result = await buildLanding({ outDir, publish: false });
  for (const route of ROUTES) {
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
  assert.match(result.assetMap['css/v6.css'], /^assets\/v6\.[a-f0-9]{10}\.css$/);
  assert.match(result.assetMap['fonts/neryth-display-latin-ext.woff2'], /^assets\/neryth-display-latin-ext\.[a-f0-9]{10}\.woff2$/);
});

test('home hero voyage uses an approved vessel photograph and bilingual static fallback', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-voyage-'));
  await buildLanding({ outDir, publish: false });
  const homeRoute = ROUTES.find(({ id }) => id === 'home');
  for (const locale of ['tr', 'en']) {
    const html = await readFile(path.join(outDir, outputPath(homeRoute, locale)), 'utf8');
    assert.match(html, /data-vessel-hero/);
    assert.match(html, /data-vessel-frame/);
    assert.match(html, /assets\/denizcilik\.[a-f0-9]{10}\.jpg/);
    assert.match(html, /Gemi ilerler|The vessel advances/);
  }
});

test('home showcase and product tour publish every authored animated widget', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-widgets-'));
  await buildLanding({ outDir, publish: false });

  const homeRoute = ROUTES.find(({ id }) => id === 'home');
  const productRoute = ROUTES.find(({ id }) => id === 'product');
  const home = await readFile(path.join(outDir, outputPath(homeRoute, 'tr')), 'utf8');
  const product = await readFile(path.join(outDir, outputPath(productRoute, 'tr')), 'utf8');

  assert.equal((home.match(/data-showcase-panel/g) ?? []).length, 4);
  assert.equal((home.match(/data-widget-scenario=/g) ?? []).length, 4);
  for (const widget of ['w-wo', 'w-chat', 'w-check', 'w-rep']) assert.match(home, new RegExp(`class="${widget}(?: |")`));
  for (const overlay of ['sc-spot', 'sc-grid-ov', 'sc-cursor']) assert.match(home, new RegExp(`class="${overlay}"`));

  assert.equal((product.match(/data-tour-panel/g) ?? []).length, 7);
  assert.equal((product.match(/data-widget-scenario=/g) ?? []).length, 7);
  for (const widget of ['w-wo', 'w-chat', 'w-check', 'w-parts', 'w-mobile', 'w-cert', 'w-rep']) {
    assert.match(product, new RegExp(`class="${widget}(?: |")`), widget);
  }
  assert.match(product, /class="wmock mobile-device-stage">[\s\S]*class="w-mobile go"/, 'mobile scenario uses a dedicated device stage');
  assert.equal((product.match(/class="ts-pane"/g) ?? []).length, 7);

  assert.match(product, /data-dashboard-scenes/);
  assert.equal((product.match(/data-dashboard-tab/g) ?? []).length, 4);
  assert.equal((product.match(/data-dashboard-panel/g) ?? []).length, 4);
  assert.equal((product.match(/class="dp(?: on)?"/g) ?? []).length, 4);
  assert.equal((product.match(/class="dn-scene(?: on)?"/g) ?? []).length, 4);
});

test('about founder cards are deliberately photo-free', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-about-'));
  await buildLanding({ outDir, publish: false });
  const route = ROUTES.find(({ id }) => id === 'about');
  for (const locale of ['tr', 'en']) {
    const html = await readFile(path.join(outDir, outputPath(route, locale)), 'utf8');
    assert.equal((html.match(/class="f-card f-card-text"/g) ?? []).length, 2);
    assert.doesNotMatch(html, /assets\/product-(?:engineering|strategy)\.[a-f0-9]{10}\.jpg/);
  }
});

test('contact is static mailto-only and controllers mutate only authored DOM', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-safe-dom-'));
  const result = await buildLanding({ outDir, publish: false });
  for (const locale of ['tr', 'en']) {
    const route = ROUTES.find(({ id }) => id === 'contact');
    const html = await readFile(path.join(outDir, outputPath(route, locale)), 'utf8');
    assert.match(html, /href="mailto:sales@neryth\.com\?subject=[^"&]+(?:&amp;body=[^"]+)?"/);
    assert.doesNotMatch(html, /<(?:form|input|select|textarea)\b/i);
  }
  for (const key of ['js/widget-scenarios.js', 'js/widgets.js', 'js/tour.js']) {
    const script = await readFile(path.join(outDir, result.assetMap[key]), 'utf8');
    assert.match(script, /classList/);
    assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|createElement|document\.write|fetch\s*\(|XMLHttpRequest|localStorage|sessionStorage/i);
  }
});

test('tracked landing source and generated output contain no fixed-duration, preview, external-font, local-path, or legal-draft leak', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-leaks-'));
  await buildLanding({ outDir, publish: false });
  for (const [root, label] of [[landingSourceRoot, 'source'], [outDir, 'output']]) {
    for (const file of await walk(root)) {
      if (!/\.(?:html|css|js|mjs|json|xml|txt)$/i.test(file)) continue;
      if (label === 'source' && /(?:^|\/)\S+\.test\.mjs$/i.test(file)) continue;
      const body = await readFile(path.join(root, file), 'utf8');
      assert.doesNotMatch(body, forbiddenDuration, `${label}:${file}`);
      assert.doesNotMatch(body, /fonts\.googleapis\.com|fonts\.gstatic\.com|preview-tweaks|data-preview-only|\/Users\//i, `${label}:${file}`);
    }
  }
  const publicFiles = (await walk(outDir)).join('\n');
  assert.doesNotMatch(publicFiles, /(?:privacy|terms|cookies|security|dpa|kvkk|kullanim-kosullari|cerez-politikasi|guvenlik)/i);
});
