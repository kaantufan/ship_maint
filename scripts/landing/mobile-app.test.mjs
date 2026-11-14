import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildLanding } from './build.mjs';
import { MOBILE_APP, ROUTES, SALES_EMAIL } from './config.mjs';
import { androidHref, applyMobileApp, assertMobilePage, validateMobileApp } from './mobile-app.mjs';
import { checkSeo } from './seo-check.mjs';

const android = MOBILE_APP.android;
const withAndroid = (changes) => ({ android: { ...android, ...changes } });

test('mobile app data is one validated object and the link derives from its file name', () => {
  assert.deepEqual(validateMobileApp(), { href: '/downloads/android/neryth-cmms-1.0.0-2.apk' });
  assert.equal(androidHref(), validateMobileApp().href);
  assert.throws(() => validateMobileApp(withAndroid({ fileName: '../neryth-cmms-1.0.0-1.apk' })), /fileName/);
  assert.throws(() => validateMobileApp(withAndroid({ fileName: 'neryth-cmms-1.0.1-1.apk' })), /same version and build/);
  assert.throws(() => validateMobileApp(withAndroid({ sha256: 'ABC' })), /sha256/);
  assert.throws(() => validateMobileApp(withAndroid({ sizeBytes: 12 })), /sizeBytes/);
});

test('mobile tokens resolve per locale and unresolved tokens fail', () => {
  const tr = applyMobileApp('{{ANDROID_VERSION}}|{{ANDROID_SIZE}}|{{ANDROID_MIN}}', 'tr');
  assert.equal(tr, '1.0.0 (yapı 2)|122,3 MB|10');
  assert.equal(applyMobileApp('{{ANDROID_VERSION}}|{{ANDROID_SIZE}}', 'en'), '1.0.0 (build 2)|122.3 MB');
  assert.throws(() => applyMobileApp('{{ANDROID_UNKNOWN}}', 'en'), /unresolved/);
});

test('page check fails when the link, checksum or size disagrees with the data object', () => {
  const page = applyMobileApp(`<a href="{{ANDROID_HREF}}">x</a><p>{{ANDROID_FILE}} {{ANDROID_SIZE}}</p><code>{{ANDROID_SHA256}}</code>`, 'en');
  assert.doesNotThrow(() => assertMobilePage(page, 'en'));
  assert.throws(() => assertMobilePage(page.replace('1.0.0-2.apk">', '1.0.0-3.apk">'), 'en'), /download links/);
  assert.throws(() => assertMobilePage(page.replace(android.sha256, 'a'.repeat(64)), 'en'), /SHA-256/);
  assert.throws(() => assertMobilePage(page.replace('122.3 MB', '99.9 MB'), 'en'), /size/);
  assert.throws(() => assertMobilePage('<p>no link</p>', 'en'), /download links/);
});

test('built mobile pages carry the data object, the TestFlight route and no APK', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-mobile-'));
  const result = await buildLanding({ outDir, publish: false });
  assert.deepEqual(ROUTES.at(-1), { id: 'mobile', tr: '/tr/mobil/', en: '/en/mobile/' });
  assert.ok(result.files.every((file) => !/\.apk$/i.test(file)), 'the APK must stay out of the generated tree');
  for (const [locale, route] of [['tr', ROUTES.at(-1).tr], ['en', ROUTES.at(-1).en]]) {
    const html = await readFile(path.join(outDir, `${route.slice(1)}index.html`), 'utf8');
    assert.equal((html.match(/href="\/downloads\/android\/neryth-cmms-1\.0\.0-2\.apk"/g) ?? []).length, 2);
    assert.match(html, new RegExp(`<code class="app-hash">${android.sha256}</code>`));
    assert.match(html, locale === 'tr' ? /122,3 MB/ : /122\.3 MB/);
    assert.match(html, locale === 'tr' ? /Android 10 veya üstü|10 veya üstü/ : /10 or later/);
    assert.match(html, /TestFlight/);
    assert.match(html, new RegExp(`href="mailto:${SALES_EMAIL.replace('.', '\\.')}\\?subject=`));
    assert.match(html, locale === 'tr' ? /Google Play’de yayımlanmamıştır/ : /not on Google Play/);
    assert.equal((html.match(/<ol class="app-steps"/g) ?? []).length, 1);
    assert.equal((html.match(/<ol class="app-steps"[\s\S]*?<\/ol>/)[0].match(/<li>/g) ?? []).length, 4);
    assert.match(html, locale === 'tr' ? /Apple \(APNs\) ile Google \(Firebase Cloud Messaging\)/ : /Apple \(APNs\) and Google \(Firebase Cloud Messaging\)/);
  }
  // Both locales of the product page and every footer link to the mobile page.
  for (const file of ['tr/urun/index.html', 'en/product/index.html', 'tr/index.html', 'en/index.html']) {
    const html = await readFile(path.join(outDir, file), 'utf8');
    assert.match(html, /href="\/(?:tr\/mobil|en\/mobile)\/"/, file);
  }
  const sitemap = await readFile(path.join(outDir, 'sitemap.xml'), 'utf8');
  assert.match(sitemap, /<loc>https:\/\/neryth\.com\/en\/mobile\/<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/neryth\.com\/tr\/mobil\/<\/loc>/);
});

test('SEO check allows only the declared download path outside the build', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'neryth-landing-mobile-seo-'));
  await buildLanding({ outDir: root, publish: false });
  await checkSeo(root);
  const page = path.join(root, 'en', 'mobile', 'index.html');
  const html = await readFile(page, 'utf8');
  await writeFile(page, html.replace('</main>', '<a href="/downloads/android/other.apk">x</a></main>'));
  await assert.rejects(() => checkSeo(root), /download links|non-canonical public route/);
  await writeFile(page, html.replace('</main>', '<a href="/downloads/">x</a></main>'));
  await assert.rejects(() => checkSeo(root), /download links|non-canonical public route/);
});
