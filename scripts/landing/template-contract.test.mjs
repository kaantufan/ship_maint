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
    ['tr/index.html', 'Bakımın dili sektörden sektöre değişir. Platform da öyle.'],
    ['en/index.html', 'The language of maintenance changes by sector. So does the platform.'],
    ['tr/urun/index.html', 'Sekiz modül, tek disiplin.'],
    ['en/product/index.html', 'Eight modules, one discipline.'],
    ['tr/cozumler/index.html', 'Sektörünüzün diliyle.'],
    ['en/solutions/index.html', 'In your sector&#39;s language.'],
    ['tr/fiyatlandirma/index.html', 'Şeffaf fiyatlandırma. Yakında.'],
    ['en/pricing/index.html', 'Transparent pricing. Coming soon.'],
    ['tr/kaynaklar/index.html', 'Bakım operasyonu kütüphanesi — aşama aşama.'],
    ['en/resources/index.html', 'A maintenance operations library — coming together in stages.'],
    ['tr/hakkimizda/index.html', 'İki kurucu. Tek ürün.'],
    ['en/about/index.html', 'Two founders. One product.'],
    ['tr/iletisim/index.html', 'Sunum yok. Canlı panelde yirmi dakika.'],
    ['en/contact/index.html', 'No slideshow. Twenty minutes on a live panel.'],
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
  assert.equal(parsed.pathname, 'hello@neryth.com');
  assert.equal(parsed.searchParams.get('subject'), 'Neryth Demo Talebi');
  assert.match(parsed.searchParams.get('body'), /En acil bakım senaryosu:/);
  assert.throws(() => createMailto({ to: 'hello@neryth.com?bcc=evil@example.com' }), /Invalid mailto recipient/);
  assert.equal(
    createMailto({ to: 'hello@neryth.com', subject: 'Demo\r\nBcc: evil@example.com' }),
    'mailto:hello@neryth.com?subject=Demo%0D%0ABcc%3A%20evil%40example.com',
  );
});
