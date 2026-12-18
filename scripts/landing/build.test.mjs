import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { loadExperience } from './experience.mjs';
import { buildLanding, outputPathForUrl } from './build.mjs';
import { LEGAL_ROUTE_DEFINITIONS } from './content/claims.mjs';
import { APP_LEGAL_ROUTES, ROUTES } from './config.mjs';
import { androidHref } from './mobile-app.mjs';
import { COMMERCIAL_ADD_ONS, COMMERCIAL_OFFERS } from '../../shared/commercial/catalog.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('route output paths reject traversal, queries, and non-root-relative URLs', () => {
  assert.equal(outputPathForUrl('/tr/urun/'), 'tr/urun/index.html');
  for (const value of ['../../secret', '/../secret', '/tr/urun/?draft=1', '/tr\\urun']) {
    assert.throws(() => outputPathForUrl(value), /Invalid landing output URL/);
  }
});

test('build emits exactly eight bilingual commercial pairs with static localized chrome', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-build-'));
  const result = await buildLanding({ outDir, publish: false });
  for (const route of ROUTES) {
    for (const locale of ['tr', 'en']) {
      const canonical = locale === 'tr' ? route.tr : route.en;
      const file = `${canonical.slice(1)}index.html`;
      assert.ok(result.files.includes(file), file);
      const html = await readFile(path.join(outDir, file), 'utf8');
      assert.match(html, new RegExp(`<html lang="${locale}" data-lang="${locale}">`));
      assert.match(html, /<main id="main-content"/);
      assert.match(html, /<nav class="nav"/);
      assert.match(html, /<footer class="foot"/);
      assert.equal((html.match(/<h1\b/g) ?? []).length, 1);
      assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)(?![^>]*\btype="application\/ld\+json"[^>]*>)/);
    }
  }
  assert.equal(result.releaseGate.status, 'GO');
});

test('build emits noindex gateways, redirects, and six bilingual legal routes', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-gateway-'));
  const result = await buildLanding({ outDir, publish: false });
  for (const gateway of ['index.html', 'landing.html']) {
    const html = await readFile(path.join(outDir, gateway), 'utf8');
    assert.match(html, /noindex,follow/);
    assert.match(html, /href="\/tr\/"/);
    assert.match(html, /href="\/en\/"/);
  }
  assert.ok(result.files.includes('urun.html'));
  assert.ok(result.files.includes('en/product.html'));
  assert.ok(result.files.includes('.well-known/security.txt'));
  for (const route of LEGAL_ROUTE_DEFINITIONS) {
    for (const locale of ['tr', 'en']) {
      const canonical = route[locale];
      const file = `${canonical.slice(1)}index.html`;
      assert.ok(result.files.includes(file), file);
      const html = await readFile(path.join(outDir, file), 'utf8');
      assert.match(html, new RegExp(`<link rel="canonical" href="https://neryth\\.com${canonical}">`));
      assert.match(html, /<main id="main-content"/);
      assert.match(html, /support\.neryth@gmail\.com/);
      assert.match(html, /Kaan Tufan/);
      assert.match(html, /Berk Akçakaya/);
      assert.match(html, /(?:Bireysel işletmeci|Individual operator)/);
      assert.match(html, /(?:Kurucu ekip|Founding team)/);
    }
  }
  const trTerms = await readFile(path.join(outDir, 'tr/kullanim-kosullari/index.html'), 'utf8');
  const enTerms = await readFile(path.join(outDir, 'en/terms/index.html'), 'utf8');
  assert.match(trTerms, /gemi, tesis, fabrika, enerji sahası, şantiye/);
  assert.match(enTerms, /vessel, facility, factory, energy site, construction site/);
  assert.doesNotMatch(`${trTerms}\n${enTerms}`, /aktif gemi|active vessel|Core, Complete (?:ve|and) Fleet/i);
  const sitemap = await readFile(path.join(outDir, 'sitemap.xml'), 'utf8');
  assert.equal((sitemap.match(/<url>/g) ?? []).length, 36); // 30 regular pages + the experience's 3 sector pages in 2 languages
  assert.doesNotMatch(sitemap, /landing\.html|\.html<\/loc>/);
  assert.equal(
    await readFile(path.join(outDir, '.well-known/security.txt'), 'utf8'),
    'Contact: mailto:support.neryth@gmail.com\nCanonical: https://neryth.com/.well-known/security.txt\nExpires: 2027-07-01T00:00:00Z\nPreferred-Languages: tr, en\n',
  );
});

test('build emits chrome-less in-app copies of privacy, terms and account deletion', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-app-legal-'));
  const result = await buildLanding({ outDir, publish: false });
  assert.deepEqual(
    APP_LEGAL_ROUTES.map((route) => route.en),
    ['/en/legal/app/privacy/', '/en/legal/app/terms/', '/en/legal/app/account-deletion/'],
  );
  assert.deepEqual(
    APP_LEGAL_ROUTES.map((route) => route.tr),
    ['/tr/legal/app/gizlilik/', '/tr/legal/app/kullanim-kosullari/', '/tr/legal/app/hesap-silme/'],
  );
  for (const route of APP_LEGAL_ROUTES) {
    const normal = LEGAL_ROUTE_DEFINITIONS.find((definition) => definition.id === route.id);
    for (const locale of ['tr', 'en']) {
      const file = `${route[locale].slice(1)}index.html`;
      assert.ok(result.files.includes(file), file);
      const html = await readFile(path.join(outDir, file), 'utf8');
      const normalHtml = await readFile(path.join(outDir, `${normal[locale].slice(1)}index.html`), 'utf8');
      assert.match(html, /<meta name="robots" content="noindex,follow">/);
      assert.match(html, new RegExp(`<link rel="canonical" href="https://neryth\\.com${normal[locale]}">`));
      assert.doesNotMatch(html, /<nav class="nav"|<footer class="foot"|<script\b|class="btn |hreflang="x-default"/);
      assert.doesNotMatch(html, /\/(?:en\/pricing|tr\/fiyatlandirma|en\/product|tr\/urun|en\/mobile|tr\/mobil|en\/contact|tr\/iletisim)\/|app\.neryth\.com/);
      assert.match(html, /mailto:support\.neryth@gmail\.com/);
      // The legal text itself is the normal page's text.
      const article = (source) => source.match(/<article class="legal-article">[\s\S]*?<\/article>/)?.[0].replace(/href="[^"]*"/g, '');
      assert.equal(article(html), article(normalHtml));
    }
  }
  const sitemap = await readFile(path.join(outDir, 'sitemap.xml'), 'utf8');
  assert.doesNotMatch(sitemap, /\/legal\/app\//);
});

test('every canonical page identifies both founders while preserving one legal operator', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-founders-'));
  const result = await buildLanding({ outDir, publish: false });
  const canonicalHtml = result.files.filter((file) => /^(?:tr|en)\/.+index\.html$|^(?:tr|en)\/index\.html$/.test(file) && !file.includes('/legal/app/') && file !== 'tr/ekran/index.html'); // the noindex screen document is not a page
  assert.equal(canonicalHtml.length, 36);
  for (const file of canonicalHtml) {
    const html = await readFile(path.join(outDir, file), 'utf8');
    assert.match(html, /data-founding-team/);
    assert.match(html, /Kaan Tufan/);
    assert.match(html, /Berk Akçakaya/);
  }
  const terms = await readFile(path.join(outDir, 'en/terms/index.html'), 'utf8');
  assert.match(terms, /Kaan Tufan.{0,180}(?:current|present).{0,80}(?:operator|contracting party)/is);
  assert.match(terms, /Berk Akçakaya.{0,180}Marketing &amp; Growth/is);
  assert.match(terms, /Berk Akçakaya.{0,180}does not make him a seller, contracting party, or data controller/is);
  assert.doesNotMatch(terms, /Berk Akçakaya is (?:the )?(?:seller|data controller|contracting party)/is);
});

test('pricing publishes package list prices, add-ons and worked examples from the catalog, without checkout', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-pricing-'));
  const result = await buildLanding({ outDir, publish: false });
  for (const file of ['tr/fiyatlandirma/index.html', 'en/pricing/index.html']) {
    const turkish = file.startsWith('tr/');
    const html = await readFile(path.join(outDir, file), 'utf8');
    const usd = (amount) => {
      const value = new Intl.NumberFormat(turkish ? 'tr-TR' : 'en-US').format(amount);
      return turkish ? `${value} USD` : `USD ${value}`;
    };
    assert.match(html, /<strong>Free<\/strong>/);
    assert.match(html, /class="pricing-table__plan pricing-table__plan--free"/);
    assert.match(html, /(?:süre sınırı yok|no time limit)/i);
    assert.match(html, /(?:Ücretsiz başlayın|Start free)/);
    assert.doesNotMatch(html, /(?:Evaluation|değerlendirme)[^<]{0,40}(?:yönetici onayı|administrator approval)|30[- ]?(?:day|günlük)[^<]{0,12}(?:Evaluation|evaluation|değerlendirme)/i);
    assert.doesNotMatch(html, /Daha sonra duyurulacaktır|To be announced|announced later|ödeme kapalı|payment unavailable/i);
    for (const offer of COMMERCIAL_OFFERS.filter(({ pricingAvailability }) => pricingAvailability === 'list_price')) {
      assert.ok(html.includes(`<strong>${offer.publicName}</strong>`), `${file} ${offer.id} column`);
      assert.ok(html.includes(`<span class="pricing-table__price">${usd(offer.price.monthly)}</span>`), `${file} ${offer.id} monthly`);
      assert.ok(html.includes(turkish
        ? `aylık · yıllık ödemede ayda ${usd(offer.price.monthlyAnnual)}`
        : `per month · ${usd(offer.price.monthlyAnnual)} per month when paid annually`), `${file} ${offer.id} annual`);
    }
    // The published prices are the catalog's: 119 / 99 and 299 / 249, nothing per vessel.
    for (const amount of [119, 99, 299, 249]) assert.ok(html.includes(usd(amount)), `${file} ${amount}`);
    assert.doesNotMatch(html, /gemi başına|per vessel|Fleet Pro|Fleet Pilot/i);
    // Add-ons: extra user and each extra 2,000 equipment records, both billing periods.
    for (const addOn of COMMERCIAL_ADD_ONS) {
      assert.ok(html.includes(usd(addOn.price.monthly)) && html.includes(usd(addOn.price.monthlyAnnual)), `${file} add-on ${addOn.id}`);
    }
    // Worked examples (extra users 15 / 12, extra 2,000 equipment 25 / 20): 6 users on Starter; 10 users on Starter +2 users;
    // 3,500 equipment on Starter +1 block; 20 users on Professional. Each as [team, plan, monthly, annual per month].
    const examples = turkish
      ? [['6 kullanıcı, 1.500 ekipman', 'Starter', 119, 99], ['10 kullanıcı, 1.800 ekipman', 'Starter + 2 ek kullanıcı', 149, 123],
        ['8 kullanıcı, 3.500 ekipman', 'Starter + 1 ek 2.000 ekipman', 144, 119], ['20 kullanıcı, 9.000 ekipman', 'Professional', 299, 249]]
      : [['6 users, 1,500 equipment', 'Starter', 119, 99], ['10 users, 1,800 equipment', 'Starter + 2 extra users', 149, 123],
        ['8 users, 3,500 equipment', 'Starter + 1 extra 2,000 equipment', 144, 119], ['20 users, 9,000 equipment', 'Professional', 299, 249]];
    for (const [team, plan, monthly, annualPerMonth] of examples) {
      assert.ok(html.includes(`<th scope="row">${team}</th><td>${plan}</td>`), `${file} example ${team}`);
      assert.ok(html.includes(turkish ? `Ayda ${usd(monthly)}</td>` : `${usd(monthly)} per month</td>`), `${file} example ${team} monthly`);
      assert.ok(html.includes(turkish ? `Ayda ${usd(annualPerMonth)}; yılda ${usd(annualPerMonth * 12)}` : `${usd(annualPerMonth)} per month; ${usd(annualPerMonth * 12)} per year`), `${file} example ${team} annual`);
    }
    assert.match(html, turkish ? /Fiyatlara vergiler dahil değildir\./ : /Prices exclude taxes\./);
    assert.match(html, turkish ? /çevrimiçi kartla ödeme henüz açık değil/ : /online card payment is not open yet/);
    assert.match(html, turkish ? /30 günlük pilot/ : /30-day pilot/);
    assert.match(html, turkish ? /Operasyon kullanıcısı/ : /Operation users/);
    assert.match(html, turkish ? /Ekipman kaydı/ : /Equipment records/);
    assert.match(html, turkish ? />Anlaşmayla</ : />By agreement</);
    assert.equal((html.match(turkish ? />Bu paketi isteyin</g : />Request this plan</g) ?? []).length, 2);
    assert.doesNotMatch(html, /EUR\s*(?:149|179|249|299)\b|\b(?:149|179|249|299)\s*EUR\b|€|USD\s*(?:45|100|180)\b|\b(?:45|100|180)\s*USD\b/i);
    assert.doesNotMatch(html, /\b(?:Team|AI)\b/);
    // The first-reference-customer discount is offered privately and never published.
    assert.doesNotMatch(html, /yapay zek|indirim|discount|%\s?40|40\s?%/i);
    assert.match(html, /<table class="pricing-table"/);
    assert.match(html, /class="pricing-table__plan pricing-table__plan--pro"/);
    assert.ok((html.match(/class="pricing-table__plan(?: |")/g) ?? []).length === 4);
    assert.ok((html.match(/<th scope="row"/g) ?? []).length >= 8);
    assert.match(html, /pricing-table-shell pricing-morph/);
    assert.doesNotMatch(html, /Pazar bağlamı|Market context|23 (?:Ağustos|August) 2026/i);
    assert.doesNotMatch(html, /test hipotezi|test hypotheses|willingness-to-pay/i);
    const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
    assert.doesNotMatch(main, /tesis|fabrika|saha\b|facility|factory|field site|operational site/i);
    // Vessels are not limited on paid plans, said without the banned "unlimited" wording.
    assert.match(main, turkish ? /Sınır yok/ : /No limit/);
    assert.match(html, /https:\/\/app\.neryth\.com\/register/);
    assert.match(html, /(?:yönetici onayı gerekmez|no administrator approval is needed)/);
    assert.doesNotMatch(html, /(?:checkout|buy)\.paddle\.com|data-price-id|paddle\.js/i);
    assert.doesNotMatch(html, /free[ -]?forever|lifetime|sınırsız|unlimited/i);
  }
  const pagesCssFile = result.files.find((file) => /^assets\/pages\.[a-f0-9]{10}\.css$/.test(file));
  assert.ok(pagesCssFile, 'hashed pricing stylesheet');
  const pagesCss = await readFile(path.join(outDir, pagesCssFile), 'utf8');
  // the dark pricing table is calm: no looping background animation, no light-cream surface
  assert.doesNotMatch(pagesCss, /@keyframes pricing-morph|rgba\(251,248,241/);
  assert.match(pagesCss, /\.pricing-table-shell/);
  assert.match(pagesCss, /prefers-reduced-motion:reduce/);
  assert.equal(result.releaseGate.status, 'GO');
});

test('every generated root-relative anchor resolves to a declared output', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-links-'));
  const result = await buildLanding({ outDir, publish: false });
  const files = new Set(result.files);
  for (const file of result.files.filter((entry) => entry.endsWith('.html'))) {
    const html = await readFile(path.join(outDir, file), 'utf8');
    for (const match of html.matchAll(/<a\b[^>]*\bhref="([^"]+)"/gi)) {
      const href = match[1];
      if (!href.startsWith('/') || href.startsWith('//')) continue;
      const pathname = new URL(href, 'https://neryth.com').pathname;
      // The APK is served by Caddy from outside the generated tree: one explicit exemption, nothing broader.
      if (pathname === androidHref()) continue;
      assert.ok(files.has(outputPathForUrl(pathname)), `${file} -> ${href}`);
    }
  }
});

test('build does not publish an ownership marker inside the public document root', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-marker-'));
  const result = await buildLanding({ outDir, publish: false });
  assert.ok(!result.files.includes('.generated-by-neryth-landing'));
  await assert.rejects(() => access(path.join(outDir, '.generated-by-neryth-landing')));
});

test('all runtime assets and generated icons are content hashed', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-assets-'));
  const result = await buildLanding({ outDir, publish: false });
  const experiencePins = (await loadExperience()).pins; // the package keeps its bundler's file names; the digest-name rule is for the regular assets
  for (const file of result.files.filter((entry) => entry.startsWith('assets/') && !experiencePins.has(entry))) {
    assert.match(file, /^assets\/.+\.[a-f0-9]{10}\.[a-z0-9]+$/i, file);
    await access(path.join(outDir, file));
  }
  for (const key of ['css/v6.css', 'js/bootstrap.js', 'fonts/neryth-display-latin-ext.woff2', 'generated/favicon.ico']) {
    assert.match(result.assetMap[key], /^assets\/.+\.[a-f0-9]{10}\.[a-z0-9]+$/i, key);
  }
});

test('non-publishing builds replace stale target artifacts', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-stale-'));
  await writeFile(path.join(outDir, 'secret.env'), 'stale');
  const result = await buildLanding({ outDir, publish: false });
  await assert.rejects(() => access(path.join(outDir, 'secret.env')));
  for (const file of result.files) await access(path.join(outDir, file));
});

test('production API rejects custom sources and destructive output targets', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-source-'));
  await assert.rejects(() => buildLanding({ outDir, sourceDir: repoRoot }), /source directories are forbidden/);
  for (const unsafe of [repoRoot, path.join(repoRoot, 'backend'), path.parse(repoRoot).root]) {
    await assert.rejects(() => buildLanding({ outDir: unsafe }), /unsafe target/);
  }
});

test('atomic publish restores the prior tree when promotion fails', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-rollback-'));
  const outDir = path.join(parent, 'public');
  await mkdir(outDir);
  await writeFile(path.join(outDir, 'legacy.txt'), 'legacy\n');
  let failed = false;
  const fsOps = {
    rename: async (source, destination) => {
      if (!failed && destination === outDir && source.startsWith(path.join(parent, '.public.staging-'))) {
        failed = true;
        const error = new Error('simulated promotion failure');
        error.code = 'EIO';
        throw error;
      }
      return rename(source, destination);
    },
  };
  await assert.rejects(() => buildLanding({ outDir, fsOps }), /simulated promotion failure/);
  assert.equal(await readFile(path.join(outDir, 'legacy.txt'), 'utf8'), 'legacy\n');
  assert.deepEqual((await readdir(parent)).filter((name) => name.startsWith('.public.')), []);
});

test('register CTAs say Start free, and the Free plan limits come from the commercial catalog', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-v61-cta-'));
  await buildLanding({ outDir, publish: false });
  const free = COMMERCIAL_OFFERS.find(({ id }) => id === 'free');
  assert.equal(free.durationDays, null);
  assert.equal(free.cardRequired, false);
  for (const id of ['home', 'product', 'solutions', 'pricing']) {
    const route = ROUTES.find((candidate) => candidate.id === id);
    for (const locale of ['tr', 'en']) {
      const html = await readFile(path.join(outDir, `${(locale === 'tr' ? route.tr : route.en).slice(1)}index.html`), 'utf8');
      const links = [...html.matchAll(/<a\b[^>]*href="https:\/\/app\.neryth\.com\/register"[^>]*>([\s\S]*?)<\/a>/g)].map((match) => match[1]);
      assert.ok(links.length >= 1, `${id}:${locale} register link`);
      for (const inner of links) assert.match(inner, locale === 'tr' ? /Ücretsiz başlayın/ : /Start free/, `${id}:${locale} CTA label`);
      assert.doesNotMatch(html, /30 günlük değerlendirmeyi başlatın|Start a 30-day evaluation|Değerlendirme başvurusu|Request an evaluation|Start a request/);
    }
  }
  const pricing = await readFile(path.join(outDir, 'en/pricing/index.html'), 'utf8');
  const { operationalUsers: users, equipment, sites } = free.entitlements;
  assert.equal(sites, 1);
  assert.match(pricing, new RegExp(`Vessels</span></th>\\s*<td><strong>${sites}</strong></td>`));
  assert.match(pricing, new RegExp(`Operation users</span></th>\\s*<td><strong>${users}</strong></td>`));
  assert.match(pricing, new RegExp(`Equipment records</span></th>\\s*<td><strong>${new Intl.NumberFormat('en-US').format(equipment)}</strong></td>`));
  // The storage budget is shared by every tenant on the host, so no per-plan storage figure is published.
  assert.doesNotMatch(pricing.slice(pricing.indexOf('<main'), pricing.indexOf('</main>')), /MiB|GiB|depolama|storage/i);
  // AI is not a selling point on the public site.
  assert.doesNotMatch(pricing, /AI-assisted|per user per month/);
});
