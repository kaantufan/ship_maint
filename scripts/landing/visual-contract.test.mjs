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

function cssToken(css, name) {
  const match = css.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i'));
  assert.ok(match, `missing --${name}`);
  return match[1];
}

function relativeLuminance(hex) {
  const channels = hex.slice(1).match(/../g).map((value) => Number.parseInt(value, 16) / 255);
  const [red, green, blue] = channels.map((value) => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return (0.2126 * red) + (0.7152 * green) + (0.0722 * blue);
}

function contrastRatio(foreground, background) {
  const values = [relativeLuminance(foreground), relativeLuminance(background)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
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

test('actual paper and footer token pairs meet the required contrast ratios', async () => {
  const { asset } = await buildVisualFixture();
  const tokens = await asset('css/tokens.css');
  const base = await asset('css/base.css');
  const pages = await asset('css/pages.css');
  const paper = cssToken(tokens, 'paper');
  const ink = cssToken(tokens, 'ink');
  const amber = cssToken(tokens, 'amber');
  const amberText = cssToken(tokens, 'amber-text');
  const tealLink = cssToken(tokens, 'teal-link');
  const focus = cssToken(tokens, 'focus');
  const footer = cssToken(tokens, 'footer');
  const focusOnDark = cssToken(tokens, 'focus-on-dark');

  assert.ok(contrastRatio(amberText, paper) >= 4.5, 'small amber text on paper');
  assert.ok(contrastRatio(tealLink, paper) >= 4.5, 'teal links on paper');
  assert.ok(contrastRatio(focus, paper) >= 3, 'focus ring on paper');
  assert.ok(contrastRatio(focusOnDark, footer) >= 3, 'focus ring on footer');
  assert.ok(contrastRatio(ink, amber) >= 4.5, 'CTA text on amber');
  assert.match(base, /\.site-footer :focus-visible\s*\{\s*outline-color:\s*var\(--focus-on-dark\)/);
  assert.match(pages, /data-availability="sector-dependent"[^}]+color:\s*var\(--amber-text\)/);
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
  assert.equal((solutions.match(/data-availability="all-sectors"/g) ?? []).length, 11);
  assert.equal((solutions.match(/data-availability="sector-dependent"/g) ?? []).length, 5);
  assert.equal((solutions.match(/data-sector-dependent-group/g) ?? []).length, 5);
  assert.equal((solutions.match(/data-sector-dependent-modules/g) ?? []).length, 5);
  assert.equal((solutions.match(/data-universal-capabilities/g) ?? []).length, 11);
  assert.match(solutions, /data-availability="private-beta"|Private beta/);
  assert.equal((solutions.match(/role="tab"/g) ?? []).length, 0);
  assert.equal((solutions.match(/role="tablist"/g) ?? []).length, 0);
  assert.equal((solutions.match(/role="tabpanel"/g) ?? []).length, 0);
  assert.equal((solutions.match(/<a class="sector-tab" href="#sector-panel-[a-z-]+" data-sector-tab=/g) ?? []).length, 11);
  assert.equal((solutions.match(/<article class="sector-panel"[^>]+aria-labelledby="sector-heading-[a-z-]+"/g) ?? []).length, 11);
  assert.match(pages, /html:not\(\[data-js="true"\]\) \.sector-atlas__tabs-wrap \{ display: block; \}/);
  assert.match(sectors, /tablist\.setAttribute\('role', 'tablist'\)/);
  assert.match(sectors, /tab\.setAttribute\('role', 'tab'\)/);
  assert.match(sectors, /panel\.setAttribute\('role', 'tabpanel'\)/);
  assert.match(sectors, /tab\.setAttribute\('aria-controls', panel\.id\)/);
  assert.match(sectors, /panel\.hidden = !selected/);
  assert.match(sectors, /if \(selected\) panel\.dataset\.revealed = 'true'/);
  assert.doesNotMatch(sectors, /scrollIntoView/);
  assert.match(sectors, /globalThis\.scrollTo/);
  assert.match(result.assetMap['js/experience.js'], /^assets\/experience\.[0-9a-f]{10}\.js$/);
});

test('footer and explanatory captions retain a 16px minimum', async () => {
  const { asset } = await buildVisualFixture();
  const base = await asset('css/base.css');
  const home = await asset('css/home.css');
  const pages = await asset('css/pages.css');
  assert.match(base, /\.site-footer__note[^}]+font-size:\s*1rem/);
  assert.match(home, /\.home-story__caption[^}]+font-size:\s*1rem/);
  assert.match(pages, /\.about-quote__caption[^}]+font-size:\s*1rem/);
});

test('hero keeps its desktop composition and protects the right-side subject in mobile portrait crops', async () => {
  const { asset } = await buildVisualFixture();
  const home = await asset('css/home.css');
  assert.match(home, /\.home-hero__picture img[^}]+object-position:\s*center/);
  assert.match(home, /@media \(max-width: 47\.99rem\)[\s\S]*\.home-hero__picture img\s*\{\s*object-position:\s*75% center;/);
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
