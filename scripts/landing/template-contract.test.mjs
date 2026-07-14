import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildLanding } from './build.mjs';
import { en } from './content/en.mjs';
import { createMailto } from './mailto.mjs';
import { renderContactPage } from './templates/contact.mjs';

test('generated commercial pages contain the approved Turkish and English plan copy', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-copy-'));
  await buildLanding({ outDir, publish: false });
  const expected = new Map([
    ['tr/index.html', 'Bakım operasyonu, tesisinizin sektörüne göre şekillenir.'],
    ['en/index.html', 'Maintenance operations shaped around each facility’s sector.'],
    ['tr/urun/index.html', 'Bakım operasyonunun temel akışları, tek platformda.'],
    ['en/product/index.html', 'Core maintenance workflows, in one platform.'],
    ['tr/cozumler/index.html', 'Her tesis için sektörüne uygun bir başlangıç.'],
    ['en/solutions/index.html', 'A sector-aware starting point for every facility.'],
    ['tr/fiyatlandirma/index.html', 'Fiyatlandırma özel beta kapsamında belirleniyor.'],
    ['en/pricing/index.html', 'Pricing is defined during the private beta.'],
    ['tr/kaynaklar/index.html', 'Neryth’i değerlendirmek için kısa ve net kaynaklar.'],
    ['en/resources/index.html', 'Clear resources for evaluating Neryth.'],
    ['tr/hakkimizda/index.html', 'Bakım operasyonları için daha tutarlı bir kayıt düzeni.'],
    ['en/about/index.html', 'A more consistent system of record for maintenance operations.'],
    ['tr/iletisim/index.html', 'Neryth’i kendi tesis senaryonuzla inceleyin.'],
    ['en/contact/index.html', 'Evaluate Neryth with a scenario from your facility.'],
  ]);
  for (const [file, copy] of expected) assert.match(await readFile(path.join(outDir, file), 'utf8'), new RegExp(copy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('templates escape localized copy and emit URL-safe mailto query values', async () => {
  const maliciousPage = {
    ...en.pages.contact,
    heading: '<img src=x onerror="alert(1)">',
  };
  const html = renderContactPage({ page: maliciousPage, language: en, locale: 'en' });
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);

  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-mailto-'));
  await buildLanding({ outDir, publish: false });
  const contact = await readFile(path.join(outDir, 'tr', 'iletisim', 'index.html'), 'utf8');
  const mailtos = [...contact.matchAll(/href="(mailto:[^"]+)"/g)].map((match) => match[1]);
  assert.ok(mailtos.length > 0);
  for (const mailto of mailtos) assert.doesNotMatch(mailto, /[\r\n <>"]/);
  const demo = mailtos.find((mailto) => mailto.includes('subject='));
  const parsed = new URL(demo.replaceAll('&amp;', '&'));
  assert.equal(parsed.pathname, 'sales@neryth.com');
  assert.equal(parsed.searchParams.get('subject'), 'Neryth Demo Talebi');
  assert.match(parsed.searchParams.get('body'), /En acil bakım senaryosu:/);
  assert.throws(() => createMailto({ to: 'sales@neryth.com?bcc=evil@example.com' }), /Invalid mailto recipient/);
  assert.throws(() => createMailto({ to: 'sales@neryth.com', subject: 'Demo\r\nBcc: evil@example.com' }), /Invalid mailto subject/);
  assert.equal(createMailto({ to: 'sales@neryth.com', body: 'Sector:\nFacility:' }), 'mailto:sales@neryth.com?body=Sector%3A%0AFacility%3A');
});
