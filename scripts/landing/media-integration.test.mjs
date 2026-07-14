import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { buildLanding } from './build.mjs';
import { MEDIA_CONTRACT, MEDIA_WIDTHS } from './config.mjs';
import { LANDING_CONTRACT, validateLandingContract } from './contract.mjs';

async function buildFixture() {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-media-'));
  const result = await buildLanding({ outDir, publish: false });
  return { outDir, result };
}

test('responsive picture renderer emits localized alt, all formats and exact width sets', async () => {
  const { outDir } = await buildFixture();
  const tr = await readFile(path.join(outDir, 'tr/index.html'), 'utf8');
  const en = await readFile(path.join(outDir, 'en/index.html'), 'utf8');
  const contract = MEDIA_CONTRACT.find((entry) => entry.id === 'home-hero');
  for (const [html, locale] of [[tr, 'tr'], [en, 'en']]) {
    assert.match(html, new RegExp(`data-media-asset="home-hero"[\\s\\S]+alt="${contract.alt[locale]}"`));
    assert.match(html, /<source type="image\/avif"[^>]+480w[^>]+768w[^>]+1200w[^>]+1500w/);
    assert.match(html, /<source type="image\/webp"[^>]+480w[^>]+768w[^>]+1200w[^>]+1500w/);
    assert.match(html, /<source type="image\/jpeg"[^>]+480w[^>]+768w[^>]+1200w[^>]+1500w/);
    assert.match(html, new RegExp(locale === 'tr' ? 'Temsili görsel' : 'Representative image'));
  }
  assert.deepEqual(MEDIA_WIDTHS, [480, 768, 1200, 1500]);
});

test('hero is eager and high priority while every other photographic slot is lazy', async () => {
  const { outDir } = await buildFixture();
  const home = await readFile(path.join(outDir, 'tr/index.html'), 'utf8');
  const product = await readFile(path.join(outDir, 'tr/urun/index.html'), 'utf8');
  const solutions = await readFile(path.join(outDir, 'tr/cozumler/index.html'), 'utf8');
  const heroFigure = home.match(/<figure[^>]+data-media-asset="home-hero"[\s\S]*?<\/figure>/)?.[0];
  assert.ok(heroFigure);
  assert.match(heroFigure, /loading="eager" fetchpriority="high"/);
  const nonHeroFigures = `${home}${product}${solutions}`.match(/<figure[^>]+data-media-asset="(?!home-hero)[^"]+"[\s\S]*?<\/figure>/g) ?? [];
  assert.ok(nonHeroFigures.length >= 13);
  for (const figure of nonHeroFigures) assert.match(figure, /loading="lazy" fetchpriority="low"/);
});

test('solutions map each crawlable sector panel to one distinct approved image', async () => {
  const { outDir } = await buildFixture();
  for (const localePath of ['tr/cozumler/index.html', 'en/solutions/index.html']) {
    const html = await readFile(path.join(outDir, localePath), 'utf8');
    const mappings = [...html.matchAll(/data-sector-panel="([a-z-]+)"[\s\S]*?data-media-asset="sector-([a-z-]+)"/g)].map((match) => [match[1], match[2]]);
    assert.equal(mappings.length, 11);
    assert.deepEqual(mappings.map(([panel]) => panel), mappings.map(([, media]) => media));
    assert.equal(new Set(mappings.map(([, media]) => media)).size, 11);
  }
});

test('public build hashes derivatives and excludes masters, prompt and provenance records', async () => {
  const { outDir, result } = await buildFixture();
  const files = await readdir(path.join(outDir, 'assets'));
  assert.equal(files.some((file) => /(?:provenance|prompt|master|\.png$)/i.test(file)), false);
  assert.equal(Object.keys(result.assetMap).some((key) => /(?:provenance|private-media|masters)/i.test(key)), false);
  assert.match(result.assetMap['meta/social-card.jpg'], /^assets\/social-card\.[0-9a-f]{10}\.jpg$/);
  assert.equal(files.filter((file) => /^(?:home-hero|product-field|sector-).+\.(?:avif|webp|jpg)$/.test(file)).length, 156);
  const home = await readFile(path.join(outDir, 'en/index.html'), 'utf8');
  assert.match(home, /<meta property="og:image" content="https:\/\/neryth\.com\/assets\/social-card\.[0-9a-f]{10}\.jpg">/);
  assert.doesNotMatch(home, /openai-imagegen|generationPrompt|reviewedBy|\/Users\//i);
});

test('landing media contract fails closed on source, approval, intrinsic and derivative drift', () => {
  const mutateFirst = (changes) => ({
    ...LANDING_CONTRACT,
    media: [{ ...MEDIA_CONTRACT[0], ...changes }, ...MEDIA_CONTRACT.slice(1)],
  });
  assert.throws(() => validateLandingContract(mutateFirst({ source: 'stock-library' })), /unapproved source classification/);
  assert.throws(() => validateLandingContract(mutateFirst({ approval: 'pending' })), /unapproved source classification/);
  assert.throws(() => validateLandingContract(mutateFirst({ intrinsic: { width: 1500, height: 900 } })), /intrinsic dimensions are invalid/);
  assert.throws(() => validateLandingContract(mutateFirst({
    sources: { ...MEDIA_CONTRACT[0].sources, avif: MEDIA_CONTRACT[0].sources.avif.slice(1) },
  })), /source set is incomplete/);
});
