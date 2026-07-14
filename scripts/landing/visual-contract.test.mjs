import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildLanding } from './build.mjs';

async function buildVisualFixture() {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-visual-'));
  const result = await buildLanding({ outDir, publish: false });
  const asset = async (key) => readFile(path.join(outDir, result.assetMap[key]), 'utf8');
  return { outDir, result, asset };
}

test('V6.1 palette, self-hosted font subsets, and official mark are emitted as hashed local assets', async () => {
  const { outDir, result, asset } = await buildVisualFixture();
  const tokens = await asset('css/tokens.css');
  const base = await asset('css/base.css');
  const home = await readFile(path.join(outDir, 'tr', 'index.html'), 'utf8');
  for (const color of ['#fbf8f1', '#f4efe3', '#ede6d6', '#1c1914', '#b26b12', '#d98a2b', '#0e6e89']) {
    assert.match(tokens.toLowerCase(), new RegExp(color));
  }
  assert.equal((base.match(/@font-face/g) ?? []).length, 3);
  assert.doesNotMatch(base, /fonts\.googleapis|fonts\.gstatic|https?:\/\//i);
  for (const key of [
    'fonts/neryth-display-latin-ext.woff2',
    'fonts/neryth-sans-latin-ext.woff2',
    'fonts/neryth-mono-latin-ext.woff2',
    'img/neryth-mark.svg',
  ]) {
    assert.match(result.assetMap[key], /^assets\/[a-z0-9-]+\.[0-9a-f]{10}\.(?:woff2|svg)$/);
    await stat(path.join(outDir, result.assetMap[key]));
  }
  const rawFonts = await Promise.all([
    'fonts/neryth-display-latin-ext.woff2',
    'fonts/neryth-sans-latin-ext.woff2',
    'fonts/neryth-mono-latin-ext.woff2',
  ].map((key) => stat(path.join(outDir, result.assetMap[key]))));
  assert.ok(rawFonts.reduce((total, entry) => total + entry.size, 0) <= 120_000);
  assert.match(home, new RegExp(`<img class="brand__mark" src="/${result.assetMap['img/neryth-mark.svg'].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
  assert.match(base, /url\("\/assets\/neryth-display-latin-ext\.[0-9a-f]{10}\.woff2"\)/);
});

test('progressive chrome keeps no-JS footer groups open and ships the complete drawer contract', async () => {
  const { outDir, result } = await buildVisualFixture();
  const home = await readFile(path.join(outDir, 'en', 'index.html'), 'utf8');
  const navigation = await readFile(path.join(outDir, result.assetMap['js/navigation.js']), 'utf8');
  assert.equal((home.match(/<details class="footer-disclosure" data-footer-disclosure open>/g) ?? []).length, 2);
  assert.match(navigation, /event\.key === 'Escape'/);
  assert.match(navigation, /event\.key !== 'Tab'/);
  assert.match(navigation, /returnFocus/);
  assert.match(navigation, /document\.body\.classList\.toggle\('nav-open', open\)/);
  assert.match(navigation, /\.inert = open/);
  assert.match(navigation, /syncFooterGroups/);
  assert.doesNotMatch(navigation, /scrollIntoView/);
});

test('product proof and sector atlas remain static-first while enhanced motion stays user controlled', async () => {
  const { outDir, result, asset } = await buildVisualFixture();
  const product = await readFile(path.join(outDir, 'tr', 'urun', 'index.html'), 'utf8');
  const solutions = await readFile(path.join(outDir, 'en', 'solutions', 'index.html'), 'utf8');
  const tabs = await asset('js/product-tabs.js');
  const sectors = await asset('js/sector-atlas.js');
  const pages = await asset('css/pages.css');
  assert.equal((product.match(/data-product-proof-tab/g) ?? []).length, 4);
  assert.equal((product.match(/data-product-proof-panel/g) ?? []).length, 4);
  assert.equal((product.match(/role="tabpanel"[^>]+aria-hidden="false"/g) ?? []).length, 4);
  assert.equal((product.match(/data-capability-group/g) ?? []).length, 8);
  assert.match(product, /data-media-slot="product-field"/);
  assert.doesNotMatch(tabs, /setInterval|setTimeout|autoplay|\.click\(\)/i);
  assert.match(pages, /transition: opacity var\(--motion-base\)[\s\S]*clip-path/);
  assert.equal((solutions.match(/data-sector-panel=/g) ?? []).length, 11);
  assert.equal((solutions.match(/data-media-slot="sector-/g) ?? []).length, 11);
  assert.ok((solutions.match(/data-availability="all-sectors"/g) ?? []).length >= 11);
  assert.ok((solutions.match(/data-availability="sector-dependent"/g) ?? []).length >= 11);
  assert.match(solutions, /data-availability="private-beta"|Private beta/);
  assert.doesNotMatch(sectors, /scrollIntoView/);
  assert.match(sectors, /globalThis\.scrollTo/);
  assert.match(result.assetMap['js/experience.js'], /^assets\/experience\.[0-9a-f]{10}\.js$/);
});

test('reveal, ambient, parallax, and reduced-motion contracts match the restrained motion system', async () => {
  const { asset } = await buildVisualFixture();
  const tokens = await asset('css/tokens.css');
  const base = await asset('css/base.css');
  const home = await asset('css/home.css');
  const experience = await asset('js/experience.js');
  assert.match(base, /translateY\(16px\)/);
  assert.match(tokens, /--motion-reveal:\s*420ms/);
  assert.match(experience, /Math\.min\(order \* 60, 180\)/);
  assert.match(experience, /-normalized \* 2\.5/);
  assert.match(home, /animation: ambient-a 22s/);
  assert.match(home, /animation: ambient-b 19s/);
  assert.match(home, /animation: ambient-a 24s/);
  assert.match(base, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\[data-reveal\][\s\S]*opacity: 1 !important; transform: none !important/);
  assert.match(home, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.home-hero__ambient span[\s\S]*animation: none/);
});
