import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildLanding } from './build.mjs';
import { loadExperience } from './experience.mjs';
import { assertExperienceDocuments, checkSeo } from './seo-check.mjs';

test('SEO checker accepts a freshly generated bilingual public site', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'neryth-landing-seo-'));
  await buildLanding({ outDir: root, publish: false });
  const result = await checkSeo(root);
  assert.equal(result.pages, 36);
  assert.equal(result.sitemapUrls, 36);
  assert.equal(result.appLegalPages, 6);
});

test('SEO checker rejects an in-app legal copy that is indexable, links to the site, or is listed in the sitemap', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'neryth-landing-seo-app-'));
  await buildLanding({ outDir: root, publish: false });
  const pagePath = path.join(root, 'en', 'legal', 'app', 'privacy', 'index.html');
  const html = await readFile(pagePath, 'utf8');

  await writeFile(pagePath, html.replace('noindex,follow', 'index,follow'));
  await assert.rejects(() => checkSeo(root), /app copy must be noindex/);
  await writeFile(pagePath, html.replace('href="https://neryth.com/en/privacy/"', 'href="https://neryth.com/en/legal/app/privacy/"'));
  await assert.rejects(() => checkSeo(root), /canonical must point at the normal page/);
  await writeFile(pagePath, html.replace('</main>', '<a href="/en/pricing/">Pricing</a></main>'));
  await assert.rejects(() => checkSeo(root), /links outside the in-app legal set: \/en\/pricing\//);
  await writeFile(pagePath, html.replace('</main>', '</main><footer class="foot"></footer>'));
  await assert.rejects(() => checkSeo(root), /must not carry site chrome or scripts/);
  await writeFile(pagePath, html);

  const sitemapPath = path.join(root, 'sitemap.xml');
  const sitemap = await readFile(sitemapPath, 'utf8');
  await writeFile(sitemapPath, sitemap.replace('</urlset>', '<!-- /en/legal/app/privacy/ --></urlset>'));
  await assert.rejects(() => checkSeo(root), /sitemap must not list in-app legal copies/);
});

test('SEO checker rejects duplicate titles and missing sitemap routes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'neryth-landing-seo-'));
  await buildLanding({ outDir: root, publish: false });
  const english = path.join(root, 'en', 'product', 'index.html');
  const englishHtml = await readFile(english, 'utf8');
  const homepage = await readFile(path.join(root, 'tr', 'index.html'), 'utf8');
  const homepageTitle = homepage.match(/<title>([\s\S]*?)<\/title>/i)?.[1];
  await writeFile(english, englishHtml.replace(/<title>[\s\S]*?<\/title>/i, `<title>${homepageTitle}</title>`));
  await assert.rejects(() => checkSeo(root), /duplicates title/);
});

test('SEO checker rejects localized social-alt drift and broken local fragments', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'neryth-landing-seo-'));
  await buildLanding({ outDir: root, publish: false });
  const homepagePath = path.join(root, 'tr', 'index.html');
  const homepage = await readFile(homepagePath, 'utf8');
  await writeFile(homepagePath, homepage.replace(/<meta property="og:image:alt" content="[^"]+">/, '<meta property="og:image:alt" content="Wrong locale alt">'));
  await assert.rejects(() => checkSeo(root), /localized og:image:alt/);

  await writeFile(homepagePath, homepage.replace('</main>', '<a href="/tr/#missing-target">Broken</a></main>'));
  await assert.rejects(() => checkSeo(root), /fragment target is missing/);
});

test('SEO checker rejects an indexable or inline-script locale gateway', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'neryth-landing-seo-'));
  await buildLanding({ outDir: root, publish: false });
  const gatewayPath = path.join(root, 'index.html');
  const gateway = await readFile(gatewayPath, 'utf8');
  await writeFile(gatewayPath, gateway.replace('noindex,follow', 'index,follow'));
  await assert.rejects(() => checkSeo(root), /gateway must be noindex/);
  await writeFile(gatewayPath, gateway.replace('</body>', '<script>alert(1)</script></body>'));
  await assert.rejects(() => checkSeo(root), /inline executable script|one external hashed script/);
});

test('experience documents: an unexpected HTML file, a screen document that is indexable or carries a canonical, and a missing page are rejected', async () => {
  const real = await loadExperience();
  const routePaths = new Set([...real.pins.keys()].filter((file) => file.endsWith('index.html') && file !== 'tr/ekran/index.html').map((file) => `/${file.replace(/index\.html$/, '')}`));
  const root = await mkdtemp(path.join(tmpdir(), 'neryth-landing-seo-experience-'));
  const screen = path.join(root, 'tr', 'ekran', 'index.html');
  await mkdir(path.dirname(screen), { recursive: true });
  const document = (head) => `<!doctype html><html lang="tr"><head><meta charset="utf-8">${head}</head><body></body></html>`;

  await writeFile(screen, document('<meta name="robots" content="noindex">'));
  assert.equal(await assertExperienceDocuments(root, routePaths, real), real.pins.size - [...real.pins.keys()].filter((file) => !file.endsWith('.html')).length);
  await assert.rejects(() => assertExperienceDocuments(root, routePaths, { pins: new Map([...real.pins, ['tr/zzz/index.html', '0']]) }), /unexpected HTML document: tr\/zzz\/index\.html/);
  await writeFile(screen, document(''));
  await assert.rejects(() => assertExperienceDocuments(root, routePaths, real), /screen document must be noindex/);
  await writeFile(screen, document('<meta name="robots" content="index,follow">'));
  await assert.rejects(() => assertExperienceDocuments(root, routePaths, real), /screen document must be noindex/);
  await writeFile(screen, document('<meta name="robots" content="noindex"><link rel="canonical" href="https://neryth.com/tr/ekran/">'));
  await assert.rejects(() => assertExperienceDocuments(root, routePaths, real), /must not declare a canonical/);
  await writeFile(screen, document('<meta name="robots" content="noindex">'));
  const withoutSector = new Map([...real.pins].filter(([file]) => file !== 'tr/sektorler/su/index.html'));
  await assert.rejects(() => assertExperienceDocuments(root, routePaths, { pins: withoutSector }), /is not provided by the experience/);
});
