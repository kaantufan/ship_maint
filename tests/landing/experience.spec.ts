import { expect, test } from '@playwright/test';

// The pinned 3D opening pages: both home pages and the three sector pages in both languages. These checks read what the server sends
// and open no page. The page with live WebGL is experience-live.spec.ts; the WebGL-less state (flat dark ground) is experience-poster.spec.ts,
// deterministic and without a GPU.
const PAGES = [
  ['/tr/', 'tr'], ['/en/', 'en'],
  ['/tr/sektorler/uretim/', 'tr'], ['/tr/sektorler/su/', 'tr'], ['/tr/sektorler/enerji/', 'tr'],
  ['/en/sectors/manufacturing/', 'en'], ['/en/sectors/water/', 'en'], ['/en/sectors/energy/', 'en'],
] as const;
const SECTOR_LINKS = {
  tr: ['/tr/sektorler/uretim/', '/tr/sektorler/su/', '/tr/sektorler/enerji/'],
  en: ['/en/sectors/manufacturing/', '/en/sectors/water/', '/en/sectors/energy/'],
} as const;

test('the served skeleton carries a skip link, nav, one h1, main, footer links with the sector pages, the founders line and a canonical', async ({ request }) => {
  for (const [route, locale] of PAGES) {
    const html = await (await request.get(route)).text();
    expect(html, route).toContain(`<html lang="${locale}" data-lang="${locale}">`);
    expect(html.match(/<h1\b/g) ?? [], route).toHaveLength(1);
    expect(html, route).toContain(`<a class="kg-atla" href="#main-content">${locale === 'tr' ? 'İçeriğe geç' : 'Skip to content'}</a><nav class="nav"`);
    expect(html, route).toContain('<main id="main-content">');
    const footer = html.slice(html.indexOf('<footer class="foot"'));
    expect(footer, route).toContain('data-founding-team');
    for (const sector of SECTOR_LINKS[locale]) expect(footer, route).toContain(`<a href="${sector}">`);
    expect(html, route).toContain(`<link rel="canonical" href="https://neryth.com${route}">`);
    expect(html, route).toContain(locale === 'tr' ? 'href="/tr/fiyatlandirma/"' : 'href="/en/pricing/"');
    expect(html, route).toContain(locale === 'tr' ? 'href="/tr/gizlilik/"' : 'href="/en/privacy/"');
    expect(html, route).not.toContain('<iframe');
    expect(html, route).not.toContain('kg-poster');
    expect(html, route).not.toMatch(/\b(?:src|href|srcset)="[^"]*hero\./);   // the old photograph is only the share image (meta content), never a loaded file
  }
});

test('the sector pages carry the owner\'s titles and descriptions', async ({ request }) => {
  const expected: Record<string, [string, string]> = {
    '/tr/sektorler/uretim/': ['Fabrikalar için bakım yazılımı | Neryth', 'Makine bakımını takvime ve çalışma saatine göre planlayın. İş emirleri, kontrol listeleri ve yedek parça, fabrika bazında tek sistemde.'],
    '/en/sectors/water/': ['Maintenance software for water utilities | Neryth', 'Plan pump station and treatment plant maintenance by calendar and running hours. Work orders, checklists and spare parts in one system.'],
    '/tr/sektorler/enerji/': ['Enerji santralleri için bakım yazılımı | Neryth', 'Türbin ve jeneratör bakımını takvime ve çalışma saatine göre planlayın. İş emirleri, kontrol listeleri ve yedek parça, santral bazında tek sistemde.'],
  };
  for (const [route, [title, description]] of Object.entries(expected)) {
    const html = await (await request.get(route)).text();
    expect(html, route).toContain(`<title>${title}</title>`);
    expect(html, route).toContain(`<meta name="description" content="${description}">`);
  }
});

test('the screen document is noindex and served same-origin, and every package file type has its content type and nosniff', async ({ request }) => {
  const response = await request.get('/tr/ekran/');
  expect(response.status()).toBe(200);
  expect(await response.text()).toContain('<meta name="robots" content="noindex"');
  expect(response.headers()['x-frame-options']).toBe('SAMEORIGIN');
  const home = await (await request.get('/tr/')).text();
  const script = /src="(\/assets\/[^"]+\.js)"/.exec(home)![1];
  const style = /href="(\/assets\/[^"]+\.css)"/.exec(home)![1];
  for (const [url, type] of [[script, /^text\/javascript/], [style, /^text\/css/], ['/assets/hero.31c818210f.jpg', /^image\/jpeg/], ['/kod-gercek/tex/metal_plate_diff.jpg', /^image\/jpeg/], ['/kod-gercek/hdr/aarfontein_dawn_1k.hdr', /^application\/octet-stream/], ['/kod-gercek/dil.js', /^text\/javascript/]] as const) {
    const asset = await request.get(url);
    expect(asset.status(), url).toBe(200);
    expect(asset.headers()['content-type'], url).toMatch(type);
    expect(asset.headers()['x-content-type-options'], url).toBe('nosniff');
  }
  expect(await (await request.get(style)).text(), 'the opening stylesheet names no photograph').not.toMatch(/hero\./);
  const hdr = await (await request.get('/kod-gercek/hdr/aarfontein_dawn_1k.hdr')).body();
  expect(hdr.subarray(0, 10).toString('latin1')).toBe('#?RADIANCE');
});

test('no page of the opening carries personal data: the only address is the live support one, behind no form', async ({ request }) => {
  for (const [route] of PAGES) {
    const html = await (await request.get(route)).text();
    expect(html, route).not.toMatch(/<form\b|<input\b|type="password"/i);
    for (const address of html.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? []) expect(address, route).toBe('support.neryth@gmail.com');
  }
});
