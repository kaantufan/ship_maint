import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildLanding, outputPathForUrl } from './build.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('route output paths reject traversal, queries, and non-root-relative URLs', () => {
  assert.equal(outputPathForUrl('/tr/urun/'), 'tr/urun/index.html');
  for (const value of ['../../secret', '/../secret', '/tr/urun/?draft=1', '/tr\\urun']) {
    assert.throws(() => outputPathForUrl(value), /Invalid landing output URL/);
  }
});

test('build writes only declared public files and a generated marker', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  const result = await buildLanding({ outDir, publish: false });
  assert.ok(result.files.includes('.generated-by-neryth-landing'));
  for (const file of result.files) await access(path.join(outDir, file));
  assert.equal((await readdir(outDir)).some((name) => name.endsWith('.zip')), false);
  assert.equal((await stat(outDir)).mode & 0o777, 0o755);
  for (const file of result.files) assert.equal((await stat(path.join(outDir, file))).mode & 0o777, 0o644);
});

test('build keeps media governance metadata out of the public tree', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  const result = await buildLanding({ outDir, publish: false });
  assert.equal(result.files.some((file) => file.includes('media-provenance')), false);
  const publicFiles = await readdir(path.join(outDir, 'assets'));
  assert.equal(publicFiles.some((file) => file.includes('media-provenance')), false);
  const html = await readFile(path.join(outDir, 'tr', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /openai-imagegen|Codex design QA|media-provenance/i);
});

test('build keeps the JavaScript module boundary private', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  const result = await buildLanding({ outDir, publish: false });
  assert.equal(result.files.some((file) => file.endsWith('/package.json') || file === 'package.json'), false);
  assert.equal((await readdir(path.join(outDir, 'assets'))).some((file) => file.endsWith('.json')), false);
});

test('build emits a readable Turkish commercial home document', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  await buildLanding({ outDir, publish: false });
  const html = await readFile(path.join(outDir, 'tr', 'index.html'), 'utf8');
  assert.match(html, /<html lang="tr">/);
  assert.match(html, /<main id="main-content"[^>]*>/);
  assert.match(html, /Bakım operasyonu, tesisinizin sektörüne göre şekillenir/);
});

test('layout emits static chrome, SEO alternates, and no inline script', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  await buildLanding({ outDir, publish: false });
  const html = await readFile(path.join(outDir, 'tr', 'index.html'), 'utf8');
  assert.match(html, /<a class="skip-link" href="#main-content">/);
  assert.match(html, /<nav class="site-nav" aria-label="Ana navigasyon"/);
  assert.match(html, /<link rel="alternate" hreflang="en"/);
  assert.match(html, /<link rel="alternate" hreflang="x-default" href="https:\/\/neryth\.com\/">/);
  assert.match(html, /href="https:\/\/app\.neryth\.com\/login"/);
  assert.match(html, /href="\/tr\/#trust-boundary"/);
  assert.match(html, /id="trust-boundary"/);
  assert.doesNotMatch(html, /<script(?![^>]+src=)/);
});

test('build emits every bilingual route with reciprocal language metadata', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  const result = await buildLanding({ outDir, publish: false });
  const expectedRoutes = [
    'tr/index.html',
    'tr/urun/index.html',
    'tr/cozumler/index.html',
    'tr/fiyatlandirma/index.html',
    'tr/kaynaklar/index.html',
    'tr/hakkimizda/index.html',
    'tr/iletisim/index.html',
    'en/index.html',
    'en/product/index.html',
    'en/solutions/index.html',
    'en/pricing/index.html',
    'en/resources/index.html',
    'en/about/index.html',
    'en/contact/index.html',
  ];
  for (const route of expectedRoutes) {
    assert.ok(result.files.includes(route), `missing generated route ${route}`);
    await access(path.join(outDir, route));
  }
  const english = await readFile(path.join(outDir, 'en/index.html'), 'utf8');
  assert.match(english, /<html lang="en"/);
  assert.match(english, /hreflang="tr" href="https:\/\/neryth\.com\/tr\/"/);
  assert.match(english, /href="\/tr\/"/);
  assert.match(english, /href="\/en\/#trust-boundary"/);
  assert.match(english, /id="trust-boundary"/);
});

test('build emits noindex locale gateways and legacy compatibility redirects outside the sitemap', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  const result = await buildLanding({ outDir, publish: false });
  for (const gateway of ['index.html', 'landing.html']) {
    const html = await readFile(path.join(outDir, gateway), 'utf8');
    assert.match(html, /<meta name="robots" content="noindex,follow">/);
    assert.match(html, /href="\/tr\/"/);
    assert.match(html, /href="\/en\/"/);
    assert.match(html, new RegExp(`<script type="module" src="/${result.assetMap['js/gateway.js'].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"></script>`));
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/);
  }
  const gatewayScript = await readFile(path.join(outDir, result.assetMap['js/gateway.js']), 'utf8');
  assert.match(gatewayScript, /Object\.freeze\(\{ tr: '\/tr\/', en: '\/en\/' \}\)/);
  assert.doesNotMatch(gatewayScript, /referrer|location\.(?:search|hash)|URLSearchParams/i);
  for (const [legacy, target] of [
    ['urun.html', '/tr/urun/'],
    ['cozumler.html', '/tr/cozumler/'],
    ['en/product.html', '/en/product/'],
    ['en/sectors.html', '/en/solutions/'],
  ]) {
    assert.ok(result.files.includes(legacy));
    const html = await readFile(path.join(outDir, legacy), 'utf8');
    assert.match(html, /<meta name="robots" content="noindex,follow">/);
    assert.match(html, new RegExp(`content="0;url=${target.replaceAll('/', '\\/')}"`));
    assert.match(html, new RegExp(`rel="canonical" href="https:\\/\\/neryth\\.com${target.replaceAll('/', '\\/')}"`));
  }
  const sitemap = await readFile(path.join(outDir, 'sitemap.xml'), 'utf8');
  assert.doesNotMatch(sitemap, /landing\.html|\.html<\/loc>/);
});

test('build keeps unapproved legal routes and footer links out of the preview tree', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  const result = await buildLanding({ outDir, publish: false });
  const files = result.files.join('\n');
  const turkish = await readFile(path.join(outDir, 'tr', 'index.html'), 'utf8');
  const english = await readFile(path.join(outDir, 'en/index.html'), 'utf8');
  assert.doesNotMatch(files, /(?:^|\/)(?:guvenlik|gizlilik|kullanim-kosullari|cerez-politikasi|security|privacy|terms|cookies|dpa)(?:\/|\.html)/m);
  assert.doesNotMatch(turkish, /\/(?:guvenlik|gizlilik|kullanim-kosullari|cerez-politikasi|security|privacy|terms|cookies|dpa)\//);
  assert.doesNotMatch(english, /\/(?:security|privacy|terms|cookies|dpa)\//);
  assert.equal(result.releaseGate.status, 'HOLD');
});

test('home contains the whole maintenance proof chain before JavaScript runs', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  const result = await buildLanding({ outDir, publish: false });
  const html = await readFile(path.join(outDir, 'tr', 'index.html'), 'utf8');
  for (const id of ['hero', 'field-truth', 'sector-atlas', 'work-order-story', 'ai-receipts', 'trust-boundary', 'proof', 'closing-loop']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /WO-DEMO-2041/);
  assert.match(html, /MAN-DEMO-001/);
  assert.match(html, /Sentetik kaynak/);
  assert.doesNotMatch(html, /Trusted by|SOC 2|müşterimiz/i);
  assert.equal((html.match(/<h1\b/g) ?? []).length, 1);
  assert.equal((html.match(/<h2\b/g) ?? []).length, 7);
  assert.match(html, /<ol class="home-story__states">[\s\S]*data-story-step="opened"[\s\S]*data-story-step="reported"/);
  assert.doesNotMatch(html, /class="[^"]*hidden/);
  assert.ok(result.assetMap['css/home.css']);
});

test('home hero exposes hashed responsive art direction with a static fallback', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  const result = await buildLanding({ outDir, publish: false });
  const html = await readFile(path.join(outDir, 'tr', 'index.html'), 'utf8');
  assert.match(html, /<figure class="representative-media home-hero__picture"[^>]+data-media-aspect="16-9"[^>]*>/);
  assert.match(html, /<source type="image\/avif" srcset="\/assets\/home-hero-480\.[0-9a-f]{10}\.avif 480w,[\s\S]*home-hero-1500\.[0-9a-f]{10}\.avif 1500w"/);
  assert.match(html, /<source type="image\/webp" srcset="\/assets\/home-hero-480\.[0-9a-f]{10}\.webp 480w,[\s\S]*home-hero-1500\.[0-9a-f]{10}\.webp 1500w"/);
  assert.match(html, /<img data-hero-image[^>]+width="1500" height="844"[^>]+fetchpriority="high"/);
  assert.match(html, /data-hero-fallback/);
  assert.doesNotMatch(html, /srcset="\/img\/hero-field|src="\/img\/hero-field/);
  const homeCss = await readFile(path.join(outDir, result.assetMap['css/home.css']), 'utf8');
  assert.match(homeCss, /@media \(max-width: 47\.99rem\)[\s\S]*?aspect-ratio: 4 \/ 5/);
});

test('navigation asset contains the progressive-enhancement focus contract', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  const result = await buildLanding({ outDir, publish: false });
  const navigation = await readFile(path.join(outDir, result.assetMap['js/navigation.js']), 'utf8');
  assert.match(navigation, /data-nav-trigger/);
  assert.match(navigation, /aria-expanded/);
  assert.match(navigation, /event\.key === 'Escape'/);
  assert.match(navigation, /event\.key !== 'Tab'/);
  assert.match(navigation, /\.inert = open/);
});

test('home loads one hashed motion controller after static chrome', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  const result = await buildLanding({ outDir, publish: false });
  const html = await readFile(path.join(outDir, 'tr', 'index.html'), 'utf8');
  assert.match(result.assetMap['js/motion.js'], /^assets\/motion\.[0-9a-f]{10}\.js$/);
  assert.match(html, new RegExp(`<script type="module" src="/${result.assetMap['js/motion.js'].replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}" defer></script>`));
  assert.equal((html.match(/assets\/motion\.[0-9a-f]{10}\.js/g) ?? []).length, 1);
  const product = await readFile(path.join(outDir, 'tr', 'urun', 'index.html'), 'utf8');
  assert.doesNotMatch(product, /assets\/motion\.[0-9a-f]{10}\.js/);
});

test('work-order story ships the static five-state contract and signature module', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  const result = await buildLanding({ outDir, publish: false });
  const html = await readFile(path.join(outDir, 'tr', 'index.html'), 'utf8');
  const storyScript = await readFile(path.join(outDir, result.assetMap['js/work-order-story.js']), 'utf8');
  const homeCss = await readFile(path.join(outDir, result.assetMap['css/home.css']), 'utf8');
  assert.match(result.assetMap['js/work-order-story.js'], /^assets\/work-order-story\.[0-9a-f]{10}\.js$/);
  assert.match(html, new RegExp(`<script type="module" src="/${result.assetMap['js/work-order-story.js'].replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}" defer></script>`));
  assert.match(html, /data-story-signal aria-hidden="true"/);
  assert.match(html, /data-signal-path[^>]+d="M 8 48/);
  assert.equal((html.match(/data-story-step="(?:opened|assigned|field|synced|reported)"/g) ?? []).length, 5);
  assert.match(storyScript, /export function createWorkOrderScene/);
  assert.match(storyScript, /getBoundingClientRect/);
  assert.match(storyScript, /NerythMotion\.register/);
  assert.match(homeCss, /html\[data-motion-pin="true"\] \.home-story__record/);
  assert.match(homeCss, /min-width: 64rem/);
});

test('bootstrap preserves the server-rendered locale', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  const result = await buildLanding({ outDir, publish: false });
  const bootstrap = await readFile(path.join(outDir, result.assetMap['js/bootstrap.js']), 'utf8');
  const english = await readFile(path.join(outDir, 'en/index.html'), 'utf8');
  assert.match(english, /<html lang="en">/);
  assert.doesNotMatch(bootstrap, /documentElement\.lang\s*=|navigator\.language|localStorage/);
  assert.match(bootstrap, /dataset\.js = 'true'/);
});

test('bootstrap recovers when an eager hero image fails before deferred setup', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  const result = await buildLanding({ outDir, publish: false });
  const bootstrap = await readFile(path.join(outDir, result.assetMap['js/bootstrap.js']), 'utf8');
  assert.match(bootstrap, /const handleError = \(\) =>/);
  assert.match(bootstrap, /image\.complete && image\.naturalWidth === 0/);
  assert.match(bootstrap, /media\.dataset\.mediaFailed = 'true'/);
});

test('base chrome gives navigation links a minimum 44px inline hit area', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  const result = await buildLanding({ outDir, publish: false });
  const baseCss = await readFile(path.join(outDir, result.assetMap['css/base.css']), 'utf8');
  assert.match(baseCss, /\.nav-list a:not\(\.button\)[\s\S]*?min-inline-size:\s*44px/);
  assert.match(baseCss, /\.site-footer__nav a[\s\S]*?min-inline-size:\s*44px/);
});

test('build maps public source files to ten-character content hashes', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  const result = await buildLanding({ outDir, publish: false });
  assert.match(result.assetMap['css/tokens.css'], /^assets\/tokens\.[0-9a-f]{10}\.css$/);
  assert.match(result.assetMap['js/bootstrap.js'], /^assets\/bootstrap\.[0-9a-f]{10}\.js$/);
  assert.ok(result.files.includes(result.assetMap['css/tokens.css']));
  assert.ok(result.files.includes(result.assetMap['js/bootstrap.js']));
});

test('build rejects public assets with an ambiguous basename and extension', async () => {
  const sourceDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-source-'));
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  try {
    await mkdir(path.join(sourceDir, 'css'), { recursive: true });
    await mkdir(path.join(sourceDir, 'js'), { recursive: true });
    await writeFile(path.join(sourceDir, 'css', 'tokens.css'), ':root{}');
    await writeFile(path.join(sourceDir, 'js', 'bootstrap.js'), 'globalThis.__landingReady = true;');
    await writeFile(path.join(sourceDir, 'css', 'shared.css'), 'main{display:block}');
    await writeFile(path.join(sourceDir, 'js', 'shared.css'), 'main{display:grid}');

    await assert.rejects(
      () => buildLanding({ outDir, publish: false, sourceDir }),
      /asset (?:filename|basename) collision/i,
    );
  } finally {
    await rm(sourceDir, { recursive: true, force: true });
    await rm(outDir, { recursive: true, force: true });
  }
});

test('build rejects forbidden source files before hashing them', async () => {
  for (const forbiddenName of ['.DS_Store', 'legacy.backup']) {
    const sourceDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-source-'));
    const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
    try {
      await mkdir(path.join(sourceDir, 'css'), { recursive: true });
      await mkdir(path.join(sourceDir, 'js'), { recursive: true });
      await writeFile(path.join(sourceDir, 'css', 'tokens.css'), ':root{}');
      await writeFile(path.join(sourceDir, 'js', 'bootstrap.js'), 'globalThis.__landingReady = true;');
      await writeFile(path.join(sourceDir, 'css', forbiddenName), 'unsafe');

      await assert.rejects(
        () => buildLanding({ outDir, publish: false, sourceDir }),
        /forbidden landing source/i,
      );
      assert.deepEqual(await readdir(outDir), []);
    } finally {
      await rm(sourceDir, { recursive: true, force: true });
      await rm(outDir, { recursive: true, force: true });
    }
  }
});

test('publish restores the previous public tree when staging promotion fails', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'neryth-landing-rollback-'));
  const outDir = path.join(parent, 'public');
  await mkdir(outDir);
  await writeFile(path.join(outDir, 'legacy.txt'), 'legacy\n');

  const stagingPrefixes = [];
  let failPromotion = true;
  const fsOps = {
    mkdtemp: async (prefix) => {
      stagingPrefixes.push(prefix);
      return mkdtemp(prefix);
    },
    rename: async (source, destination) => {
      if (failPromotion && destination === outDir && source.startsWith(path.join(parent, '.public.staging-'))) {
        failPromotion = false;
        const error = new Error('simulated staging promotion failure');
        error.code = 'EIO';
        throw error;
      }
      return rename(source, destination);
    },
  };

  await assert.rejects(
    () => buildLanding({ outDir, fsOps }),
    /simulated staging promotion failure/,
  );

  assert.equal(stagingPrefixes.length, 1);
  assert.equal(path.dirname(stagingPrefixes[0]), parent);
  assert.equal(await readFile(path.join(outDir, 'legacy.txt'), 'utf8'), 'legacy\n');
  assert.deepEqual(
    (await readdir(parent)).filter((name) => name.startsWith('.public.')),
    [],
  );
});

test('publish refuses the repository root and filesystem root as targets', async () => {
  for (const outDir of [repoRoot, path.dirname(repoRoot), path.parse(repoRoot).root]) {
    await assert.rejects(
      () => buildLanding({ outDir }),
      new RegExp(`unsafe target: ${outDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
    );
  }
});

test('publish surfaces a rollback failure instead of hiding it', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'neryth-landing-rollback-failure-'));
  const outDir = path.join(parent, 'public');
  await mkdir(outDir);
  await writeFile(path.join(outDir, 'legacy.txt'), 'legacy\n');

  const fsOps = {
    rename: async (source, destination) => {
      if (destination === outDir && source.startsWith(path.join(parent, '.public.staging-'))) {
        const error = new Error('simulated staging promotion failure');
        error.code = 'EIO';
        throw error;
      }
      if (destination === outDir && source.startsWith(path.join(parent, '.public.backup-'))) {
        const error = new Error('simulated rollback failure');
        error.code = 'EIO';
        throw error;
      }
      return rename(source, destination);
    },
  };

  await assert.rejects(
    () => buildLanding({ outDir, fsOps }),
    (error) => error instanceof AggregateError && /rollback failed/.test(error.message),
  );
  assert.equal((await readdir(parent)).some((name) => name.startsWith('.public.backup-')), true);
});
