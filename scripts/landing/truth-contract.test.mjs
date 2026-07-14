import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildLanding } from './build.mjs';
import { en } from './content/en.mjs';
import { tr } from './content/tr.mjs';

const BANNED_TR = /çevrimdışı|otomatik eşitle|kendiliğinden eşitle|denetime hazır|doğru teknisyen atandı|asla halüsinasyon|sayfa numarası|gerçek zamanlı|15 dakik|bir iş günü|gelecek kadem|tesis bazlı kademeler|kendi kendine|açık beta|deneme süresi|kurucu erişimi|yol haritası|bülten|abonelik|abone olun|\b(?:TLS|AES|KMS|SOC|ISO)\b|Frankfurt|yalnızca AB|7\/24|72 saat|Part-145|hangar slot|B1\/B2|soğuk zincir|numune zinciri|\bLOTO\b|hello@neryth\.com/i;
const BANNED_EN = /offline|auto-sync|audit-ready|automatic technician assignment|never hallucinates|page-number|page number|real-time|15-minute|one business day|future tiers|facility-based tiers|self-serve|public beta|trial period|founder access|roadmap|newsletter|subscription|subscribe|\b(?:TLS|AES|KMS|SOC|ISO)\b|Frankfurt|EU-only|24\/7|72-hour|Part-145|hangar slot|B1\/B2|cold chain|sample chain|\bLOTO\b|hello@neryth\.com/i;

async function generatedHtml() {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-truth-'));
  const result = await buildLanding({ outDir, publish: false });
  const files = result.files.filter((file) => file.endsWith('.html'));
  return { outDir, html: (await Promise.all(files.map((file) => readFile(path.join(outDir, file), 'utf8')))).join('\n') };
}

test('localized content and generated output reject unapproved product, availability, legal, and contact claims', async () => {
  assert.doesNotMatch(JSON.stringify(tr), BANNED_TR);
  assert.doesNotMatch(JSON.stringify(en), BANNED_EN);
  const { html } = await generatedHtml();
  assert.doesNotMatch(html, BANNED_TR);
  assert.doesNotMatch(html, BANNED_EN);
  assert.doesNotMatch(html, /Neryth\s+(?:A\.Ş\.|Ltd\.?|LLC|Inc\.?)/i);
  assert.doesNotMatch(html, /\bundefined\b/);
});

test('generated output exposes only the central sales email and restrained contact contract', async () => {
  const { outDir, html } = await generatedHtml();
  const addresses = new Set([...html.matchAll(/[A-Z0-9._%+-]+@neryth\.com/gi)].map((match) => match[0].toLowerCase()));
  assert.deepEqual([...addresses], ['sales@neryth.com']);
  const trContact = await readFile(path.join(outDir, 'tr', 'iletisim', 'index.html'), 'utf8');
  const enContact = await readFile(path.join(outDir, 'en', 'contact', 'index.html'), 'utf8');
  assert.match(trContact, />E-posta oluştur</);
  assert.match(enContact, />Compose email</);
  assert.doesNotMatch(`${trContact}\n${enContact}`, /<form\b|takvim|calendar|ofis|office hours|sunum yok|no slides|sales pitch|canlı panel|live panel/i);
});

test('product page renders approved proof strip, eight capability groups, and four synthetic proof tabs', async () => {
  const { outDir } = await generatedHtml();
  for (const [file, labels] of [
    ['tr/urun/index.html', ['11 sektör', '6 rol', '10 aktif arayüz dili', 'Özel beta']],
    ['en/product/index.html', ['11 sectors', '6 roles', '10 active UI languages', 'Private beta']],
  ]) {
    const html = await readFile(path.join(outDir, file), 'utf8');
    assert.equal((html.match(/data-product-proof-item/g) ?? []).length, 4);
    for (const label of labels) assert.match(html, new RegExp(label));
    assert.equal((html.match(/data-capability-group/g) ?? []).length, 8);
    assert.equal((html.match(/data-product-proof-tab/g) ?? []).length, 4);
    assert.equal((html.match(/data-product-proof-panel/g) ?? []).length, 4);
    assert.match(html, /sector-dependent|sektöre bağlı/i);
    assert.match(html, /synthetic demo data|sentetik demo verisi/i);
    assert.doesNotMatch(html, /live product screen|canlı ürün ekranı/i);
  }
  const assetNames = await readdir(path.join(outDir, 'assets'));
  const scriptName = assetNames.find((name) => /^product-tabs\.[0-9a-f]{10}\.js$/.test(name));
  assert.ok(scriptName, 'missing hashed product tab controller');
  const controller = await readFile(path.join(outDir, 'assets', scriptName), 'utf8');
  assert.match(controller, /addEventListener\('click'/);
  assert.match(controller, /ArrowLeft/);
  assert.match(controller, /panel\.dataset\.proofActive = String\(selected\)/);
  assert.match(controller, /panel\.setAttribute\('aria-hidden', String\(!selected\)\)/);
  assert.doesNotMatch(controller, /setInterval|setTimeout|\.click\(\)/);
});

test('home renders four proof facts and links its secondary CTA to the localized product route', async () => {
  const { outDir } = await generatedHtml();
  for (const [file, route, label, facts] of [
    ['tr/index.html', '/tr/urun/', 'Ürünü incele', ['11 sektör', '6 rol', '10 aktif arayüz dili', 'Özel beta']],
    ['en/index.html', '/en/product/', 'Explore the product', ['11 sectors', '6 roles', '10 active UI languages', 'Private beta']],
  ]) {
    const html = await readFile(path.join(outDir, file), 'utf8');
    assert.equal((html.match(/data-home-proof-item/g) ?? []).length, 4);
    for (const fact of facts) assert.match(html, new RegExp(`data-home-proof-item[^>]*>${fact}<`));
    assert.match(html, new RegExp(`<a class="text-link" href="${route}" data-home-secondary-cta>${label} <span aria-hidden="true">↗</span></a>`));
  }
});

test('solutions exposes a distinct localized H2 and emits gated capability groups only for matrix sectors', async () => {
  const { outDir } = await generatedHtml();
  for (const [file, h1, h2] of [
    ['tr/cozumler/index.html', 'Her tesis için sektörüne uygun bir başlangıç.', '11 sektörün tesis bağlamları.'],
    ['en/solutions/index.html', 'A sector-aware starting point for every facility.', 'Facility contexts across 11 sectors.'],
  ]) {
    const html = await readFile(path.join(outDir, file), 'utf8');
    assert.match(html, new RegExp(`<h1 id="page-title">${h1.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</h1>`));
    assert.match(html, new RegExp(`<h2 id="sector-atlas-title">${h2.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</h2>`));
    assert.notEqual(h1, h2);
    assert.doesNotMatch(html, /href="\/(?:tr\/cozumler|en\/solutions)\/#sector-(?!panel-)/);
    for (const sectorId of ['maritime', 'aviation', 'transportation', 'energy', 'water']) {
      const panel = html.match(new RegExp(`<article class="sector-panel"[^>]+data-sector-panel="${sectorId}"[\\s\\S]*?</article>`))?.[0];
      assert.ok(panel, `missing ${sectorId}`);
      assert.match(panel, /data-sector-dependent-group/);
    }
    for (const sectorId of ['default', 'manufacturing', 'facility', 'telecommunications', 'agriculture', 'construction']) {
      const panel = html.match(new RegExp(`<article class="sector-panel"[^>]+data-sector-panel="${sectorId}"[\\s\\S]*?</article>`))?.[0];
      assert.ok(panel, `missing ${sectorId}`);
      assert.doesNotMatch(panel, /data-sector-dependent-group|data-availability="sector-dependent"/);
    }
  }
});
