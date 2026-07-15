# Neryth Landing Page V7 WOW Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a CSP-safe, leak-free, mobile-first Neryth marketing site whose signature scroll narrative follows one maintenance record from field signal to verified management outcome.

**Architecture:** Keep `landing_page/` as a generated public allowlist because `Dockerfile.frontend` copies that directory verbatim into `/srv/landing`; keep templates, content, tests, and source assets outside the public root under `scripts/landing/`. Generate static HTML with progressive enhancement, self-host all runtime assets, and use native CSS/View Transition features first with one lazy motion module for the signature FLIP/SVG sequence.

**Tech Stack:** Node.js 22.13 ESM build scripts, semantic static HTML, modern CSS, vanilla TypeScript-free browser modules, Playwright 1.60, Node test runner, self-hosted WOFF2, AVIF/WebP/JPEG responsive images.

## Global Constraints

- Work only on `codex/landing-page`; never implement directly on `main`.
- Do not modify `Dockerfile.frontend`, `Caddyfile`, either Docker Compose file, or `god-dashboard/`.
- `landing_page/` must contain public release artifacts only; templates, design sources, reports, raw masters, archive files, editor code, and source maps must never live there.
- Production scripts must comply with the existing CSP: no nonce-less inline JavaScript, no external fonts, no wildcard `postMessage`, and no unexpected network origin.
- The site must remain readable and navigable when JavaScript fails or is disabled.
- Turkish is the root/default marketing language; English lives under `/en/`; every generated page must have correct `lang`, canonical, and reciprocal `hreflang` values.
- No fake success state, fake telephone number, fake customer logo, fake testimonial, unverified metric, or unverified security/certification claim may ship.
- This release has no newsletter and no custom lead API. Demo CTA uses `mailto:sales@neryth.com` until a separately approved lead-capture/infra plan exists.
- Founder/team pages use typographic biographies unless real, licensed portraits are supplied; AI portraits are forbidden.
- Product captures use the synthetic `Neryth Demo Operations` dataset only; real tenant, facility, user, email, identifier, token, and internal URL data are forbidden.
- All critical controls must expose a minimum 44 × 44 CSS px hit area and pass WCAG 2.2 AA; automated accessibility target is Lighthouse 100.
- `prefers-reduced-motion: reduce` must skip pinning, scrubbing, parallax, zoom, cursor-follow, typewriter effects, and autoplay while preserving equivalent information.
- Mobile lab budgets: LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.05, initial JavaScript ≤ 50 KB compressed, fonts ≤ 120 KB, and first viewport transfer ≤ 750 KB.
- Hero media must be directly discoverable in HTML, include intrinsic dimensions, use `fetchpriority="high"`, and provide mobile/desktop art direction.
- Every task ends with its focused tests and a conventional commit; do not stage the user's unrelated duplicate ` 2` files.

---

## Scope boundaries and prerequisites

This plan deliberately separates three systems:

1. **This plan:** static marketing build, design, motion, responsive media, accessibility, SEO, and release gates.
2. **External approval gate:** final legal/security prose and claim evidence. The generator publishes a legal page only when its metadata records a reviewer and approval date.
3. **Separate future plan:** real lead capture. It requires an approved root-domain request route or CRM integration and must respect Neryth's tenant-isolation policy. Until then the public site uses a truthful email link.

Before Task 1 changes the current public directory, obtain explicit user approval to archive the tracked legacy landing tree. The operation is reversible (`git mv`), but it changes the public artifact surface substantially.

## Locked file structure

### Build source — never public

```text
scripts/landing/
├── build.mjs                         # staging render, validation, atomic publish
├── config.mjs                        # route, host, language, asset manifest
├── escape-html.mjs                   # context-safe text escaping
├── release-check.mjs                 # no-leak/link/CSP/public-allowlist checks
├── build.test.mjs                    # generator unit/contract tests
├── release-check.test.mjs            # scanner failure/success fixtures
├── content/
│   ├── tr.mjs                        # Turkish marketing content
│   ├── en.mjs                        # English marketing content
│   └── claims.mjs                    # approved claim ledger
├── templates/
│   ├── layout.mjs                    # head, skip link, nav, footer, hreflang
│   ├── home.mjs                      # nine-scene home narrative
│   ├── product.mjs                   # role-based product proof
│   ├── sectors.mjs                   # sector atlas + crawlable details
│   ├── pricing.mjs                   # honest private-beta scope
│   ├── resources.mjs                 # evaluator resources
│   ├── about.mjs                     # typographic team story
│   ├── contact.mjs                   # verified email CTA, no fake form
│   └── legal.mjs                     # approved-only legal/security renderer
└── public-src/
    ├── css/
    │   ├── tokens.css                # accessible color/type/motion tokens
    │   ├── base.css                  # reset, layout, focus, shared chrome
    │   ├── home.css                  # storyboard sections
    │   └── pages.css                 # non-home routes
    ├── js/
    │   ├── bootstrap.js              # language/theme-safe external bootstrap
    │   ├── navigation.js             # drawer/dialog behavior
    │   ├── motion.js                 # scheduler and preference controller
    │   ├── sector-atlas.js           # accessible sector state controller
    │   └── work-order-story.js       # signature FLIP/path sequence
    ├── fonts/                         # approved self-hosted WOFF2 only
    └── img/                           # final encoded public variants only
```

### Generated public output

```text
landing_page/
├── .generated-by-neryth-landing
├── landing.html
├── urun.html
├── cozumler.html
├── fiyatlandirma.html
├── kaynaklar.html
├── hakkimizda.html
├── iletisim.html
├── en/
│   ├── index.html
│   ├── product.html
│   ├── sectors.html
│   ├── pricing.html
│   ├── resources.html
│   ├── about.html
│   └── contact.html
├── assets/                            # content-hashed CSS/JS/font/image output
├── favicon.ico
├── site.webmanifest
├── robots.txt
└── sitemap.xml
```

Approved legal/security pages are added to the appropriate root and `/en/` route sets only after Task 10's claim gate passes.

### Test surface

```text
tests/landing/
├── playwright.config.ts
├── public-site.spec.ts
├── accessibility.spec.ts
├── motion.spec.ts
└── visual.spec.ts
```

## Task 1: Quarantine the legacy public tree and establish an atomic generator

**Files:**
- Move: `landing_page/` → `docs/archive/landing-page-pre-v7/`
- Create: `scripts/landing/config.mjs`
- Create: `scripts/landing/escape-html.mjs`
- Create: `scripts/landing/build.mjs`
- Create: `scripts/landing/build.test.mjs`
- Modify: `package.json`

**Interfaces:**
- Consumes: repository root and the existing Docker contract that copies `landing_page/` verbatim.
- Produces: `buildLanding({ outDir, publish }): Promise<BuildResult>` where `BuildResult` is `{ files: string[], assetMap: Record<string,string> }`; later tasks add templates/assets to this generator.

- [ ] **Step 1: Get explicit approval and archive the legacy public tree**

Run only after approval:

```bash
git mv landing_page docs/archive/landing-page-pre-v7
mkdir -p landing_page
```

Expected: `git status --short` shows tracked renames; no file is deleted from history; unrelated ` 2` files remain untracked and untouched.

- [ ] **Step 2: Write generator contract tests**

Create `scripts/landing/build.test.mjs` with these exact cases:

```js
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildLanding } from './build.mjs';

test('build writes only declared public files and a generated marker', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  const result = await buildLanding({ outDir, publish: false });
  assert.ok(result.files.includes('.generated-by-neryth-landing'));
  for (const file of result.files) await access(path.join(outDir, file));
  assert.equal((await readdir(outDir)).some((name) => name.endsWith('.zip')), false);
});

test('build emits a readable Turkish root document', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  await buildLanding({ outDir, publish: false });
  const html = await readFile(path.join(outDir, 'landing.html'), 'utf8');
  assert.match(html, /<html lang="tr">/);
  assert.match(html, /<main id="main-content">/);
  assert.match(html, /Bakımın dili değişir/);
});
```

- [ ] **Step 3: Run tests and verify the expected failure**

Run: `node --test scripts/landing/build.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `scripts/landing/build.mjs`.

- [ ] **Step 4: Implement safe escaping and the first generator**

Create `scripts/landing/escape-html.mjs`:

```js
const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ENTITIES[char]);
```

Create `scripts/landing/config.mjs` with exact public hosts and route names:

```js
export const SITE_ORIGIN = 'https://neryth.com';
export const APP_ORIGIN = 'https://app.neryth.com';
export const SALES_EMAIL = 'sales@neryth.com';
export const ROUTES = Object.freeze([
  { id: 'home', tr: '/landing.html', en: '/en/' },
  { id: 'product', tr: '/urun.html', en: '/en/product.html' },
  { id: 'sectors', tr: '/cozumler.html', en: '/en/sectors.html' },
  { id: 'pricing', tr: '/fiyatlandirma.html', en: '/en/pricing.html' },
  { id: 'resources', tr: '/kaynaklar.html', en: '/en/resources.html' },
  { id: 'about', tr: '/hakkimizda.html', en: '/en/about.html' },
  { id: 'contact', tr: '/iletisim.html', en: '/en/contact.html' },
]);
```

Create `scripts/landing/build.mjs` as a staging-first publisher. The first version renders only the marker and Turkish root; later tasks extend `renderFiles()`:

```js
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const defaultOut = path.join(repoRoot, 'landing_page');
const marker = '.generated-by-neryth-landing';

async function renderFiles(outDir) {
  const html = '<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Neryth</title></head><body><a href="#main-content">İçeriğe geç</a><main id="main-content"><h1>Bakımın dili değişir.</h1></main></body></html>';
  await writeFile(path.join(outDir, marker), 'generated\n');
  await writeFile(path.join(outDir, 'landing.html'), html);
  return [marker, 'landing.html'];
}

export async function buildLanding({ outDir = defaultOut, publish = true } = {}) {
  const staging = await mkdtemp(path.join(tmpdir(), 'neryth-landing-build-'));
  const files = await renderFiles(staging);
  if (!publish) {
    await mkdir(outDir, { recursive: true });
    for (const file of files) await writeFile(path.join(outDir, file), await readFile(path.join(staging, file)));
    await rm(staging, { recursive: true, force: true });
    return { files, assetMap: {} };
  }
  await rm(outDir, { recursive: true, force: true });
  await rename(staging, outDir);
  return { files, assetMap: {} };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await buildLanding();
```

- [ ] **Step 5: Add scripts and run the generator contract**

Add to root `package.json` scripts:

```json
"build:landing": "node scripts/landing/build.mjs",
"test:landing:unit": "node --test scripts/landing/*.test.mjs"
```

Run: `npm run test:landing:unit && npm run build:landing`
Expected: two passing tests; `landing_page/landing.html` and marker exist.

- [ ] **Step 6: Commit the public-root boundary**

```bash
git add package.json scripts/landing docs/archive/landing-page-pre-v7 landing_page
git commit -m "build(landing): establish generated public artifact"
```

## Task 2: Add content-hashed assets and a fail-closed release scanner

**Files:**
- Create: `scripts/landing/release-check.mjs`
- Create: `scripts/landing/release-check.test.mjs`
- Create: `scripts/landing/public-src/css/tokens.css`
- Create: `scripts/landing/public-src/js/bootstrap.js`
- Modify: `scripts/landing/build.mjs`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 1's staging directory and `BuildResult`.
- Produces: `checkRelease(rootDir, manifest): Promise<void>`, `verifyPublishedLanding(): Promise<void>`, and content-hashed asset names in `assetMap`.

- [ ] **Step 1: Write scanner failure and success tests**

Create fixtures in the test itself so no unsafe string becomes a public file:

```js
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkRelease } from './release-check.mjs';

test('release check rejects undeclared files and internal markers', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-release-'));
  await writeFile(path.join(root, 'landing.html'), '<!-- ' + '\x54\x4f\x44\x4f' + ' legal review -->');
  await writeFile(path.join(root, 'backup.zip'), 'x');
  await assert.rejects(() => checkRelease(root, ['landing.html']), /forbidden content|undeclared file/);
});

test('release check accepts a minimal declared self-hosted site', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-release-'));
  await mkdir(path.join(root, 'assets'));
  await writeFile(path.join(root, 'landing.html'), '<!doctype html><link rel="stylesheet" href="/assets/site.abc123.css"><main>Safe</main>');
  await writeFile(path.join(root, 'assets/site.abc123.css'), 'main{display:block}');
  await checkRelease(root, ['landing.html', 'assets/site.abc123.css']);
});
```

- [ ] **Step 2: Verify the scanner test fails**

Run: `node --test scripts/landing/release-check.test.mjs`
Expected: FAIL because `release-check.mjs` does not exist.

- [ ] **Step 3: Implement the scanner**

Create `scripts/landing/release-check.mjs`:

```js
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const forbiddenText = [
  /\x54\x4f\x44\x4f/i,
  /\x46\x49\x58\x4d\x45/i,
  /placeholder/i,
  /localhost|127\.0\.0\.1/i,
  /neryth\.app|app\.neryth\.io/i,
  /__activate_edit_mode|postMessage\s*\([^)]*,\s*['"]\*['"]/i,
  /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/i,
];
const forbiddenExt = /\.(?:map|zip|bak|log|pem|key)$/i;

async function walk(dir, prefix = '') {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...await walk(path.join(dir, entry.name), relative));
    else files.push(relative);
  }
  return files;
}

export async function checkRelease(rootDir, manifest) {
  const files = await walk(rootDir);
  const declared = new Set(manifest);
  for (const file of files) {
    if (!declared.has(file)) throw new Error(`undeclared file: ${file}`);
    if (forbiddenExt.test(file)) throw new Error(`forbidden extension: ${file}`);
    if (/\.(?:html|css|js|json|xml|txt|webmanifest)$/i.test(file)) {
      const body = await readFile(path.join(rootDir, file), 'utf8');
      if (forbiddenText.some((pattern) => pattern.test(body))) throw new Error(`forbidden content: ${file}`);
      if (/https?:\/\/(?!neryth\.com|app\.neryth\.com|schema\.org)/i.test(body)) throw new Error(`undeclared external origin: ${file}`);
    }
  }
}
```

- [ ] **Step 4: Hash and copy assets during staging**

Extend `build.mjs` with `crypto.createHash('sha256')`, copy each `public-src` file to `assets/<stem>.<first-10-hex><ext>`, and pass the full generated file list to `checkRelease()` before publishing. The exported helper must be:

```js
export async function emitHashedAsset(sourcePath, outputDir) {
  const body = await readFile(sourcePath);
  const ext = path.extname(sourcePath);
  const stem = path.basename(sourcePath, ext);
  const hash = createHash('sha256').update(body).digest('hex').slice(0, 10);
  const fileName = `assets/${stem}.${hash}${ext}`;
  await mkdir(path.join(outputDir, 'assets'), { recursive: true });
  await writeFile(path.join(outputDir, fileName), body);
  return fileName;
}
```

Also export `verifyPublishedLanding()`. It renders a fresh validated build into an OS temp directory, recursively compares its relative file list and SHA-256 hashes with `landing_page/`, and throws on the first missing, extra, or changed file. Extend the CLI branch exactly as follows:

```js
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--verify')) await verifyPublishedLanding();
  else await buildLanding();
}
```

- [ ] **Step 5: Add the release command and verify fail-closed behavior**

Add:

```json
"check:landing-release": "node scripts/landing/build.mjs --verify"
```

Run: `npm run test:landing:unit && npm run build:landing && npm run check:landing-release`
Expected: all unit tests pass and the generated directory passes its exact manifest.

- [ ] **Step 6: Commit the release gate**

```bash
git add package.json scripts/landing landing_page
git commit -m "build(landing): enforce leak-free release manifest"
```

## Task 3: Build the bilingual semantic layout and accessible global chrome

**Files:**
- Create: `scripts/landing/content/tr.mjs`
- Create: `scripts/landing/content/en.mjs`
- Create: `scripts/landing/templates/layout.mjs`
- Create: `scripts/landing/public-src/css/tokens.css`
- Create: `scripts/landing/public-src/css/base.css`
- Create: `scripts/landing/public-src/js/navigation.js`
- Modify: `scripts/landing/build.mjs`
- Modify: `scripts/landing/build.test.mjs`

**Interfaces:**
- Consumes: `ROUTES`, hashed asset map, page content.
- Produces: `renderLayout({ locale, routeId, title, description, body, assetMap }): string`; static nav/footer exists without JavaScript.

- [ ] **Step 1: Add failing layout contract tests**

Append exact assertions:

```js
test('layout emits static chrome, SEO alternates, and no inline script', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  await buildLanding({ outDir, publish: false });
  const html = await readFile(path.join(outDir, 'landing.html'), 'utf8');
  assert.match(html, /<a class="skip-link" href="#main-content">/);
  assert.match(html, /<nav aria-label="Ana navigasyon">/);
  assert.match(html, /rel="alternate" hreflang="en"/);
  assert.match(html, /href="https:\/\/app\.neryth\.com\/login"/);
  assert.doesNotMatch(html, /<script(?![^>]+src=)/);
});
```

Run: `node --test scripts/landing/build.test.mjs`
Expected: FAIL on missing navigation/alternate/login assertions.

- [ ] **Step 2: Create the accessible tokens**

`tokens.css` must define these exact foundation values:

```css
:root {
  --paper: #f7f3ea;
  --ink: #142123;
  --ink-muted: #5a6665;
  --petroleum: #0b3d42;
  --teal-link: #0f5e62;
  --amber: #d99614;
  --danger: #a7352c;
  --success: #1f6b49;
  --line: #c9c1b4;
  --focus: #0f5e62;
  --motion-instant: 100ms;
  --motion-fast: 180ms;
  --motion-base: 280ms;
  --motion-slow: 520ms;
  --ease-enter: cubic-bezier(.2,.8,.2,1);
  --ease-morph: cubic-bezier(.22,1,.36,1);
  --content: 80rem;
  color-scheme: light;
}
```

`base.css` must include visible focus and reduced-motion defaults:

```css
:focus-visible { outline: 3px solid var(--focus); outline-offset: 4px; }
.skip-link { position: fixed; inset: .75rem auto auto .75rem; z-index: 1000; transform: translateY(-180%); }
.skip-link:focus { transform: translateY(0); }
button, .button, [role="button"] { min-block-size: 44px; }
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { scroll-behavior: auto !important; animation-duration: .01ms !important; animation-iteration-count: 1 !important; transition-duration: .01ms !important; }
}
```

- [ ] **Step 3: Implement static layout and language content**

Content modules must expose the same shape:

```js
export const tr = Object.freeze({
  locale: 'tr',
  nav: { product: 'Ürün', sectors: 'Sektörler', security: 'Güven', pricing: 'Fiyatlandırma', resources: 'Kaynaklar', login: 'Giriş', demo: 'Demo planla' },
  footer: { statement: 'Bakımın dili değişir. Kayıt tek yerde kalır.', email: 'sales@neryth.com' },
});
```

English uses the same keys with English values. `layout.mjs` must render complete `nav` and `footer` HTML, reciprocal locale links, canonical URL, OG/Twitter basics, and external self-hosted scripts only.

- [ ] **Step 4: Implement drawer behavior without replacing static markup**

`navigation.js` must:

```js
const trigger = document.querySelector('[data-nav-trigger]');
const drawer = document.querySelector('[data-nav-drawer]');
const background = [...document.querySelectorAll('[data-nav-background]')];
let returnFocus = null;

function setOpen(open) {
  drawer.hidden = !open;
  trigger.setAttribute('aria-expanded', String(open));
  document.body.classList.toggle('nav-open', open);
  for (const element of background) element.inert = open;
  if (open) drawer.setAttribute('aria-modal', 'true');
  else drawer.removeAttribute('aria-modal');
  if (open) {
    returnFocus = document.activeElement;
    drawer.querySelector('a,button')?.focus();
  } else {
    returnFocus?.focus();
  }
}

trigger?.addEventListener('click', () => setOpen(trigger.getAttribute('aria-expanded') !== 'true'));
drawer?.addEventListener('click', (event) => { if (event.target.closest('a')) setOpen(false); });
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && trigger?.getAttribute('aria-expanded') === 'true') setOpen(false);
});
drawer?.addEventListener('keydown', (event) => {
  if (event.key !== 'Tab') return;
  const controls = [...drawer.querySelectorAll('a[href],button:not([disabled])')];
  const first = controls[0];
  const last = controls.at(-1);
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
  if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
});
```

The layout adds `data-nav-background` to `main` and `footer`, so both become inert while the drawer is open.

- [ ] **Step 5: Verify no-JS and layout contracts**

Run: `npm run test:landing:unit && npm run build:landing`
Expected: tests pass; `rg -n '<script(?![^>]+src=)' landing_page -g '*.html'` returns no match when run with PCRE2.

- [ ] **Step 6: Commit the global chrome**

```bash
git add scripts/landing landing_page
git commit -m "feat(landing): add bilingual accessible site chrome"
```

## Task 4: Render the complete nine-scene home page without motion dependence

**Files:**
- Create: `scripts/landing/templates/home.mjs`
- Create: `scripts/landing/public-src/css/home.css`
- Modify: `scripts/landing/content/tr.mjs`
- Modify: `scripts/landing/content/en.mjs`
- Modify: `scripts/landing/build.mjs`
- Modify: `scripts/landing/build.test.mjs`

**Interfaces:**
- Consumes: layout renderer and locale content.
- Produces: static sections `hero`, `field-truth`, `sector-atlas`, `work-order-story`, `ai-receipts`, `trust-boundary`, `proof`, and `closing-loop`.

- [ ] **Step 1: Write the static narrative test**

```js
test('home contains the whole maintenance proof chain before JavaScript runs', async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-'));
  await buildLanding({ outDir, publish: false });
  const html = await readFile(path.join(outDir, 'landing.html'), 'utf8');
  for (const id of ['hero','field-truth','sector-atlas','work-order-story','ai-receipts','trust-boundary','proof','closing-loop']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /WO-DEMO-2041/);
  assert.match(html, /MAN-DEMO-001/);
  assert.doesNotMatch(html, /Trusted by|SOC 2|müşterimiz/);
});
```

Run: `node --test scripts/landing/build.test.mjs`
Expected: FAIL because the section IDs are absent.

- [ ] **Step 2: Define exact Turkish section messages**

Add this content contract:

```js
home: {
  hero: { eyebrow: '11 sektör · Tek kayıt zinciri', title: 'Bakımın dili değişir. Kayıt zinciri değişmez.', body: 'Neryth; iş emrini, saha kanıtını ve bakım kararını tesisinizin sektör diliyle aynı akışta tutar.', primary: 'Kendi senaryonla gör', secondary: '90 sn ürün turu' },
  field: { title: 'Kanıt sahada doğar.', items: ['Fotoğraf', 'Sayaç', 'İmza'] },
  sectors: { title: '11 sektör, tesisinizin dili.', featured: ['Denizcilik', 'Havacılık', 'Üretim', 'Enerji', 'Su ve Atık Su'] },
  workOrder: { title: 'Tek iş emri. Baştan sona aynı kayıt.', states: ['Arıza açıldı', 'Doğru teknisyen atandı', 'Checklist sahada tamamlandı', 'Bağlantı gelince senkronlandı', 'Kapanış kanıtı rapora dönüştü'] },
  ai: { title: 'Cevap değil; kaynaklı cevap.', citation: 'MAN-DEMO-001 · §6.3 · s.142' },
  trust: { title: 'Sınırlar görünür.', items: ['Tenant', 'Facility', 'Role'] },
  proof: { title: 'Özel beta, ölçülebilir senaryolar.', body: 'Demo boyunca tek bakım senaryosunu birlikte kurar; kapsamı, veri ihtiyacını ve başarı ölçüsünü görüşme sonunda yazılı netleştiririz.' },
  closing: { title: 'Bakımın dili değişir. Kayıt tek yerde kalır.', primary: 'Kendi senaryonla gör', secondary: 'Ürünü incele' },
}
```

English must have the identical key shape and truthful equivalent copy.

- [ ] **Step 3: Implement semantic static sections**

`home.mjs` must render one H1, sequential H2 headings, ordered work-order states, visible synthetic IDs, and anchor-safe headings. Motion hooks use `data-motion-*`; no initial hidden class is allowed.

```js
export function renderHome({ copy }) {
  return `<main id="main-content">
    <section id="hero" aria-labelledby="hero-title" data-motion-scene="hero">
      <p>${copy.hero.eyebrow}</p><h1 id="hero-title">${copy.hero.title}</h1><p>${copy.hero.body}</p>
      <a class="button button-primary" href="mailto:sales@neryth.com?subject=Neryth%20Demo%20Talebi">${copy.hero.primary}</a>
      <a class="text-link" href="#work-order-story">${copy.hero.secondary}</a>
      <div data-hero-media></div>
    </section>
    <section id="field-truth" aria-labelledby="field-title"><h2 id="field-title">${copy.field.title}</h2><ul>${copy.field.items.map((item) => `<li>${item}</li>`).join('')}</ul></section>
    <section id="sector-atlas" aria-labelledby="sector-title"><h2 id="sector-title">${copy.sectors.title}</h2><ul>${copy.sectors.featured.map((item) => `<li>${item}</li>`).join('')}</ul></section>
    <section id="work-order-story" aria-labelledby="work-order-title"><h2 id="work-order-title">${copy.workOrder.title}</h2><p>WO-DEMO-2041</p><ol>${copy.workOrder.states.map((state) => `<li>${state}</li>`).join('')}</ol></section>
    <section id="ai-receipts" aria-labelledby="ai-title"><h2 id="ai-title">${copy.ai.title}</h2><cite>${copy.ai.citation}</cite></section>
    <section id="trust-boundary" aria-labelledby="trust-title"><h2 id="trust-title">${copy.trust.title}</h2><ol>${copy.trust.items.map((item) => `<li>${item}</li>`).join('')}</ol></section>
    <section id="proof" aria-labelledby="proof-title"><h2 id="proof-title">${copy.proof.title}</h2><p>${copy.proof.body}</p></section>
    <section id="closing-loop" aria-labelledby="closing-title"><h2 id="closing-title">${copy.closing.title}</h2></section>
  </main>`;
}
```

Replace the empty sector section with Task 8's renderer when that task lands.

- [ ] **Step 4: Implement mobile-first static layout**

`home.css` must keep normal document flow as the baseline, use `clamp()` typography, declare intrinsic media aspect ratios, and apply pinned layouts only inside `@media (min-width: 64rem) and (prefers-reduced-motion: no-preference)`.

- [ ] **Step 5: Run unit and leak gates**

Run: `npm run test:landing:unit && npm run build:landing && npm run check:landing-release`
Expected: all pass; core story is readable with JavaScript disabled.

- [ ] **Step 6: Commit the static story**

```bash
git add scripts/landing landing_page
git commit -m "feat(landing): render maintenance proof narrative"
```

## Task 5: Produce and validate the responsive visual system

**Files:**
- Create: `scripts/landing/public-src/img/hero-field-960.avif`
- Create: `scripts/landing/public-src/img/hero-field-1500.avif`
- Create: `scripts/landing/public-src/img/hero-field-mobile-768.avif`
- Create: matching WebP fallbacks
- Create: `scripts/landing/public-src/img/sector-{maritime,aviation,manufacturing,energy,water,logistics,agriculture,facility,telecommunications,construction,general}-*.{avif,webp}`
- Create: `scripts/landing/public-src/img/media-provenance.json`
- Create: `scripts/landing/media-check.mjs`
- Create: `scripts/landing/media-check.test.mjs`
- Modify: `scripts/landing/templates/home.mjs`
- Modify: `scripts/landing/build.mjs`

**Interfaces:**
- Consumes: approved image-generation look-dev outputs and existing licensed photographs that pass provenance review.
- Produces: responsive `<picture>` elements plus `media-provenance.json`; no raw master enters `landing_page/`.

- [ ] **Step 1: Generate two look-development masters using the imagegen skill**

Use this exact art-direction prompt for the hero master:

```text
Documentary industrial maintenance photography inside a physically plausible pump and utility room, one trained technician recording a meter reading and inspection photo on a rugged tablet, correct helmet eye protection gloves and safe posture, deep petroleum-blue ambient light with one restrained tungsten work light, realistic steel wear condensation cable routing and fasteners, 35 mm editorial composition with clear left-side copy space, no logo, no text, no watermark, no brand labels, no unsafe behavior, no fantasy machinery.
```

Generate one 16:10 desktop master and one independently composed 4:5 mobile master. Do not crop the desktop image into the mobile output.

- [ ] **Step 2: Perform the visual QA gate before adding files**

At 200% zoom verify hands, PPE, cables, fasteners, meter geometry, tablet edges, text-like artifacts, logos, and unsafe posture. Reject the entire frame if any embedded text/watermark or implausible equipment remains.

- [ ] **Step 3: Encode final public variants**

For each accepted master produce AVIF and WebP at the exact widths in the file list. Hard limits:

- hero 1500 AVIF ≤ 120 KB,
- hero mobile 768 AVIF ≤ 90 KB,
- each sector 1024 AVIF ≤ 90 KB,
- every file stripped of EXIF/GPS/author fields.

- [ ] **Step 4: Write provenance validation tests**

`media-provenance.json` entries are validated against this schema fragment:

```json
{
  "type": "object",
  "required": ["kind", "source", "reviewedBy", "reviewedAt", "containsCustomerData", "containsEmbeddedText"],
  "properties": {
    "kind": { "const": "ai-atmospheric" },
    "source": { "const": "openai-imagegen" },
    "reviewedBy": { "type": "string", "minLength": 3 },
    "reviewedAt": { "type": "string", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" },
    "containsCustomerData": { "const": false },
    "containsEmbeddedText": { "const": false }
  }
}
```

The committed manifest records the actual reviewer and actual acceptance date after human approval.

The test rejects missing provenance, `containsCustomerData !== false`, `containsEmbeddedText !== false`, over-budget files, or EXIF markers.

- [ ] **Step 5: Replace hero media hook with a real picture element**

```html
<picture data-hero-media>
  <source media="(max-width: 47.99rem)" type="image/avif" srcset="/assets/hero-field-mobile-768.HASH.avif 768w">
  <source type="image/avif" srcset="/assets/hero-field-960.HASH.avif 960w, /assets/hero-field-1500.HASH.avif 1500w" sizes="(max-width: 80rem) 92vw, 72rem">
  <source type="image/webp" srcset="/assets/hero-field-960.HASH.webp 960w, /assets/hero-field-1500.HASH.webp 1500w" sizes="(max-width: 80rem) 92vw, 72rem">
  <img src="/assets/hero-field-1500.HASH.webp" width="1500" height="938" fetchpriority="high" decoding="async" alt="Bir teknisyen pompa odasında sayaç değerini tabletle kaydediyor">
</picture>
```

`HASH` is replaced by Task 2's `assetMap`; it never appears in generated HTML.

- [ ] **Step 6: Verify and commit media**

Run: `node --test scripts/landing/media-check.test.mjs && npm run build:landing && npm run check:landing-release`
Expected: all media/provenance/budget checks pass.

```bash
git add scripts/landing landing_page
git commit -m "feat(landing): add verified responsive art direction"
```

## Task 6: Add the motion preference controller and single scheduler

**Files:**
- Create: `scripts/landing/public-src/js/motion.js`
- Create: `tests/landing/motion.spec.ts`
- Modify: `scripts/landing/templates/layout.mjs`
- Modify: `scripts/landing/public-src/css/home.css`

**Interfaces:**
- Produces: `window.NerythMotion` with `reduced: boolean`, `subscribe(listener)`, `register(scene)`, and `destroy()`; signature modules consume this instead of creating independent scroll loops.

- [ ] **Step 1: Write reduced-motion browser tests**

```ts
import { expect, test } from '@playwright/test';

test('reduced motion keeps every story state visible and starts no animation', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/landing.html');
  await expect(page.locator('#work-order-story li')).toHaveCount(5);
  const running = await page.evaluate(() => document.getAnimations().filter((item) => item.playState === 'running').length);
  expect(running).toBe(0);
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduce');
  const sticky = await page.locator('#work-order-story').evaluate((node) => ['sticky', 'fixed'].includes(getComputedStyle(node).position));
  expect(sticky).toBe(false);
});
```

- [ ] **Step 2: Verify the test fails before the motion controller exists**

Run with Task 11's local config command: `npx playwright test -c tests/landing/playwright.config.ts tests/landing/motion.spec.ts`
Expected: FAIL because the config/server is added in Task 11; retain the test as the executable contract.

- [ ] **Step 3: Implement the controller**

Core behavior:

```js
const media = matchMedia('(prefers-reduced-motion: reduce)');
const listeners = new Set();
const scenes = new Set();
let reduced = media.matches;

function notify() {
  document.documentElement.dataset.motion = reduced ? 'reduce' : 'full';
  for (const scene of scenes) reduced ? scene.destroy() : scene.init();
  for (const listener of listeners) listener(reduced);
}

media.addEventListener('change', (event) => { reduced = event.matches; notify(); });
document.addEventListener('visibilitychange', () => {
  for (const scene of scenes) document.hidden ? scene.pause?.() : scene.resume?.();
});

window.NerythMotion = {
  get reduced() { return reduced; },
  subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  register(scene) { scenes.add(scene); if (!reduced) scene.init(); return () => { scene.destroy(); scenes.delete(scene); }; },
  destroy() { for (const scene of scenes) scene.destroy(); scenes.clear(); },
};
notify();
```

Use one passive scroll listener and one `requestAnimationFrame` scheduler inside this module; scenes receive normalized viewport progress and may not add their own scroll listeners.

- [ ] **Step 4: Add CSS progressive enhancement**

Use `@supports (animation-timeline: view())` for line/mask progress. Base HTML remains final-state visible; enhancement classes are added only after the module initializes successfully.

- [ ] **Step 5: Run syntax and unit gates**

Run: `node --check scripts/landing/public-src/js/motion.js && npm run build:landing && npm run check:landing-release`
Expected: syntax clean; scanner clean; generated HTML references only hashed self-hosted motion JS.

- [ ] **Step 6: Commit motion infrastructure**

```bash
git add scripts/landing tests/landing landing_page
git commit -m "feat(landing): add preference-aware motion scheduler"
```

## Task 7: Implement the hero, field, and work-order signature morph

**Files:**
- Create: `scripts/landing/public-src/js/work-order-story.js`
- Modify: `scripts/landing/templates/home.mjs`
- Modify: `scripts/landing/public-src/css/home.css`
- Modify: `tests/landing/motion.spec.ts`

**Interfaces:**
- Consumes: `NerythMotion.register(scene)` and static story markup.
- Produces: `createWorkOrderScene(root): Scene` with `init`, `update(progress)`, `pause`, `resume`, and `destroy`.

- [ ] **Step 1: Add a state-continuity test**

```ts
test('scroll story preserves one work-order identity across five states', async ({ page }) => {
  await page.goto('/landing.html');
  const story = page.locator('#work-order-story');
  await story.scrollIntoViewIfNeeded();
  await expect(story.getByText('WO-DEMO-2041')).toBeVisible();
  for (const state of ['opened','assigned','field','synced','reported']) {
    await page.locator(`[data-story-step="${state}"]`).scrollIntoViewIfNeeded();
    await expect(story).toHaveAttribute('data-active-state', state);
    await expect(story.getByText('WO-DEMO-2041')).toHaveCount(1);
  }
});
```

- [ ] **Step 2: Add exact state markup**

Each `<li>` gets `data-story-step` from this closed list:

```js
const STORY_STATES = ['opened', 'assigned', 'field', 'synced', 'reported'];
```

The amber signal is a decorative SVG with normalized paths and `aria-hidden="true"`; all status text remains normal HTML.

- [ ] **Step 3: Implement FLIP transforms and SVG interpolation**

Use first/last `getBoundingClientRect()` snapshots and invert with CSS transforms. Only transform and opacity animate. The scene must restore inline styles in `destroy()` and leave all five states visible when reduced motion is active.

```js
export function createWorkOrderScene(root) {
  const steps = [...root.querySelectorAll('[data-story-step]')];
  let active = -1;
  return {
    init() { root.dataset.motionReady = 'true'; },
    update(progress) {
      const next = Math.min(steps.length - 1, Math.floor(progress * steps.length));
      if (next === active) return;
      active = next;
      root.dataset.activeState = steps[active].dataset.storyStep;
    },
    pause() { root.dataset.paused = 'true'; },
    resume() { delete root.dataset.paused; },
    destroy() { active = -1; root.removeAttribute('data-motion-ready'); root.removeAttribute('data-active-state'); for (const step of steps) step.removeAttribute('style'); },
  };
}
```

Extend `update()` with FLIP measurements after the state-selection test passes; do not change its public interface.

- [ ] **Step 4: Add desktop-only pin and mobile flow**

Pinning is permitted only at `min-width: 64rem`, `prefers-reduced-motion: no-preference`, and when `Save-Data` is not enabled. Mobile uses ordinary ordered cards with 280 ms state feedback.

- [ ] **Step 5: Verify syntax, browser contract, and frame budget**

Run:

```bash
node --check scripts/landing/public-src/js/work-order-story.js
npx playwright test -c tests/landing/playwright.config.ts tests/landing/motion.spec.ts
```

Expected: motion tests pass; Chrome performance trace contains no story long task over 50 ms.

- [ ] **Step 6: Commit the signature narrative**

```bash
git add scripts/landing tests/landing landing_page
git commit -m "feat(landing): animate field signal into verified work order"
```

## Task 8: Build the accessible sector atlas and product proof routes

**Files:**
- Create: `scripts/landing/templates/sectors.mjs`
- Create: `scripts/landing/templates/product.mjs`
- Create: `scripts/landing/public-src/js/sector-atlas.js`
- Modify: `scripts/landing/content/tr.mjs`
- Modify: `scripts/landing/content/en.mjs`
- Modify: `scripts/landing/templates/home.mjs`
- Modify: `scripts/landing/public-src/css/pages.css`
- Create: `tests/landing/public-site.spec.ts`

**Interfaces:**
- Produces: `renderSectorAtlas({ locale, compact }): string`; `activateSector(id): void`; all 11 sector details remain present/crawlable.

- [ ] **Step 1: Write sector and keyboard tests**

```ts
test('sector atlas exposes all sectors and supports arrow navigation', async ({ page }) => {
  await page.goto('/cozumler.html');
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveCount(11);
  await tabs.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(1)).toBeFocused();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  const controlled = await tabs.nth(1).getAttribute('aria-controls');
  await expect(page.locator(`#${controlled}`)).toBeVisible();
});

test('all sector content remains readable without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/cozumler.html');
  await expect(page.locator('[data-sector-panel]')).toHaveCount(11);
  await context.close();
});
```

- [ ] **Step 2: Define the sector data contract**

Use the exact IDs:

```js
export const SECTOR_IDS = ['default','maritime','aviation','manufacturing','facility','transportation','energy','telecommunications','agriculture','construction','water'];
```

Each locale entry must contain `name`, `proofLine`, `terms`, `imageKey`, and `href`. `proofLine` describes supported product behavior only; it may not invent a customer result.

- [ ] **Step 3: Render APG-compliant controls plus crawlable panels**

Desktop uses `role="tablist"`, unique tab IDs, `aria-controls`, `aria-selected`, roving `tabindex`, and matching `role="tabpanel"`. JavaScript-disabled CSS shows all panels. Mobile renders three featured panels followed by a native `<select>` that jumps to anchors; autoplay is absent.

- [ ] **Step 4: Implement keyboard behavior**

`sector-atlas.js` handles `ArrowLeft`, `ArrowRight`, `Home`, `End`, click, and deep-link hash. It updates `aria-selected`, `tabindex`, and panel `hidden` only after JS adds `data-enhanced="true"`.

- [ ] **Step 5: Render product page from real proof structure**

Product route uses two role journeys:

- Technician: receive → inspect → record evidence → sync.
- Manager: prioritize → assign → verify → report.

Use sanitised product captures only. The page must not say “live” on scripted UI and must display `app.neryth.com` consistently.

- [ ] **Step 6: Run browser and leak tests**

Run: `npx playwright test -c tests/landing/playwright.config.ts tests/landing/public-site.spec.ts && npm run check:landing-release`
Expected: 11-sector keyboard/no-JS tests pass; no forbidden domain appears.

- [ ] **Step 7: Commit sectors and product proof**

```bash
git add scripts/landing tests/landing landing_page
git commit -m "feat(landing): add accessible sector and product proof"
```

## Task 9: Add honest pricing, resources, about, and contact routes

**Files:**
- Create: `scripts/landing/templates/pricing.mjs`
- Create: `scripts/landing/templates/resources.mjs`
- Create: `scripts/landing/templates/about.mjs`
- Create: `scripts/landing/templates/contact.mjs`
- Modify: `scripts/landing/content/tr.mjs`
- Modify: `scripts/landing/content/en.mjs`
- Modify: `scripts/landing/build.mjs`
- Modify: `tests/landing/public-site.spec.ts`

**Interfaces:**
- Produces: seven Turkish and seven English marketing routes; every CTA target comes from config.

- [ ] **Step 1: Write conversion honesty tests**

```ts
test('contact route has no no-op form or fake phone and exposes verified channels', async ({ page }) => {
  await page.goto('/iletisim.html');
  await expect(page.locator('form')).toHaveCount(0);
  await expect(page.locator('a[href^="mailto:sales@neryth.com"]')).toBeVisible();
  await expect(page.locator('a[href*="5555555555"]')).toHaveCount(0);
});

test('login always resolves to the production application host', async ({ page }) => {
  await page.goto('/landing.html');
  await expect(page.getByRole('link', { name: 'Giriş' })).toHaveAttribute('href', 'https://app.neryth.com/login');
});
```

- [ ] **Step 2: Render exact pricing/beta scope**

Pricing states:

- `Özel beta`
- `Kapsam ve fiyat, tesis sayısı ile rollout ihtiyacına göre demo sonrası yazılı paylaşılır.`
- `Kart bilgisi veya otomatik yenileme yok.` only if operational owner verifies this behavior before merge; otherwise omit the sentence entirely.

Do not publish fabricated tiers or crossed-out prices.

- [ ] **Step 3: Render resources without empty cards**

Publish only resources that have a real local target. If no approved resource exists, the page explains the evaluator path and links to Product, Security, and Demo; it does not render “coming soon” card grids.

- [ ] **Step 4: Render About without synthetic people**

Use typographic founder/company narrative. Do not include a portrait element until real licensed images and alt text are provided. Do not state a corporate suffix or office address unless Task 10's claim ledger approves it.

- [ ] **Step 5: Render Contact as a truthful channel**

Use:

```html
<a class="button button-primary" href="mailto:sales@neryth.com?subject=Neryth%20Demo%20Talebi&amp;body=Sekt%C3%B6r%3A%0ATesis%20say%C4%B1s%C4%B1%3A%0AEn%20acil%20bak%C4%B1m%20senaryosu%3A">E-posta ile demo planla</a>
```

Explain what the 20-minute session contains. Include no newsletter and no local success state.

- [ ] **Step 6: Verify routes and commit**

Run: `npm run test:landing:unit && npx playwright test -c tests/landing/playwright.config.ts tests/landing/public-site.spec.ts`
Expected: all seven route pairs respond, static nav/footer exist, and conversion honesty tests pass.

```bash
git add scripts/landing tests/landing landing_page
git commit -m "feat(landing): add honest evaluator and contact routes"
```

## Task 10: Gate legal and security pages on approved evidence

**Files:**
- Create: `scripts/landing/content/claims.mjs`
- Create: `scripts/landing/templates/legal.mjs`
- Create: `scripts/landing/claims-check.mjs`
- Create: `scripts/landing/claims-check.test.mjs`
- Modify: `scripts/landing/build.mjs`
- Modify: `scripts/landing/templates/layout.mjs`

**Interfaces:**
- Produces: `approvedClaims()` and `renderLegalPage()`; unapproved pages are omitted from output and footer links.

- [ ] **Step 1: Write the fail-closed claim test**

```js
import assert from 'node:assert/strict';
import test from 'node:test';
import { validateClaims } from './claims-check.mjs';

test('a public claim requires owner, evidence, reviewer, and approval date', () => {
  assert.throws(() => validateClaims([{ id: 'encryption-at-rest', text: 'Encrypted at rest', owner: '', evidence: [], reviewedBy: '', approvedAt: '' }]), /claim not approved/);
});
```

- [ ] **Step 2: Implement the claim schema**

```js
export function validateClaims(claims) {
  for (const claim of claims) {
    const valid = claim.id && claim.text && claim.owner && claim.reviewedBy && /^\d{4}-\d{2}-\d{2}$/.test(claim.approvedAt) && Array.isArray(claim.evidence) && claim.evidence.length > 0;
    if (!valid) throw new Error(`claim not approved: ${claim.id || 'unknown'}`);
  }
  return claims;
}
```

- [ ] **Step 3: Add approved-only rendering**

`claims.mjs` starts with an empty exported array, meaning no security/legal claim page ships by default:

```js
export const PUBLIC_CLAIMS = Object.freeze([]);
export const LEGAL_DOCUMENTS = Object.freeze([]);
```

When counsel/ops supply a signed document, add an entry with complete metadata and the exact approved copy. The build must never generate a draft route or a footer link for an empty collection.

An empty `LEGAL_DOCUMENTS` collection is valid for preview builds but forces the final release checklist to **HOLD**. Production GO requires approved privacy, terms, cookie/storage, and security documents in both published languages.

- [ ] **Step 4: Verify that draft pages cannot ship**

Run: `node --test scripts/landing/claims-check.test.mjs && npm run build:landing && npm run check:landing-release`
Expected: tests pass; no `security.html`, `privacy.html`, `terms.html`, `dpa.html`, or cookie page exists until approved content is added.

- [ ] **Step 5: Commit the evidence gate**

```bash
git add scripts/landing landing_page
git commit -m "build(landing): require evidence for public trust claims"
```

## Task 11: Add isolated Playwright coverage for routes, viewports, a11y, and no-JS

**Files:**
- Create: `tests/landing/playwright.config.ts`
- Create: `tests/landing/server.mjs`
- Create: `tests/landing/public-site.spec.ts`
- Create: `tests/landing/accessibility.spec.ts`
- Create: `tests/landing/visual.spec.ts`
- Modify: `package.json`

**Interfaces:**
- Produces: `npm run test:landing` independent of the app E2E config; does not modify root `playwright.config.ts`.

- [ ] **Step 1: Add the static test server**

`server.mjs` serves only `landing_page/`, rejects path traversal, maps `/` to `/landing.html`, and sets production-equivalent CSP headers. It binds `127.0.0.1:4176`.

```js
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'";
```

- [ ] **Step 2: Configure six responsive projects**

Projects:

- `mobile-360` — 360 × 800
- `mobile-390` — 390 × 844
- `mobile-430` — 430 × 932
- `tablet-768` — 768 × 1024
- `desktop-1440` — 1440 × 900
- `desktop-1920` — 1920 × 1080

The config uses `webServer.command = 'node tests/landing/server.mjs'`, base URL `http://127.0.0.1:4176`, and `testDir: '.'` because the config file already lives inside `tests/landing/`.

- [ ] **Step 3: Add the 14-route matrix and overflow assertions**

Test Turkish seven routes and English seven routes. For each page:

```ts
const widths = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
expect(widths.scroll).toBe(widths.client);
await expect(page.locator('main')).toBeVisible();
await expect(page.locator('h1')).toHaveCount(1);
```

Also scan positioned interactive elements; fail if a non-decorative control's bounding box crosses the viewport.

- [ ] **Step 4: Add keyboard and no-JS scenarios**

Cover skip link, drawer open/focus trap/Escape/focus return, sector arrow keys, deep links not hidden under sticky chrome, mailto CTA, static nav/footer with JS disabled, and reduced-motion behavior.

- [ ] **Step 5: Add accessibility checks**

Use semantic assertions without adding a new dependency:

- every interactive control has an accessible name,
- heading levels do not jump,
- form count is zero in this release,
- `[aria-controls]` target exists,
- hidden panels are not focusable,
- computed critical-control size is at least 44 × 44,
- computed token pairs meet recorded contrast ratios.

Run manual VoiceOver smoke on home, drawer, sector atlas, and contact before release.

- [ ] **Step 6: Add the canonical command**

Add:

```json
"test:landing": "npm run build:landing && playwright test -c tests/landing/playwright.config.ts"
```

Run: `npm run test:landing`
Expected: 14 routes × 6 projects pass; screenshot output exists only on failure.

- [ ] **Step 7: Commit browser coverage**

```bash
git add package.json tests/landing scripts/landing landing_page
git commit -m "test(landing): cover responsive public experience"
```

## Task 12: Add performance, SEO, and final release quality gates

**Files:**
- Create: `scripts/landing/performance-budget.mjs`
- Create: `scripts/landing/seo-check.mjs`
- Create: `scripts/landing/seo-check.test.mjs`
- Modify: `scripts/landing/build.mjs`
- Modify: `package.json`
- Modify: `.github/workflows/ci.yml`
- Create: `docs/reports/V7_LANDING_RELEASE_CHECKLIST.md`

**Interfaces:**
- Produces: `npm run quality:landing`; CI blocks any leak, route, accessibility, SEO, or byte-budget regression.

- [ ] **Step 1: Write SEO output tests**

For every route assert:

- unique title and description,
- absolute canonical,
- reciprocal `tr`, `en`, and `x-default` hreflang,
- OG title/description/image,
- Twitter card,
- valid one-H1 structure,
- sitemap entry for canonical routes,
- favicon and manifest references.

The homepage JSON-LD may use `Organization`, `WebSite`, and `SoftwareApplication` only with facts present in config/approved claims; it must not invent rating, offer, price, address, or employee count.

- [ ] **Step 2: Implement byte budgets**

`performance-budget.mjs` reads generated files and fails on:

```js
export const BUDGET = Object.freeze({
  htmlBrotli: 30_000,
  cssBrotli: 35_000,
  jsBrotli: 50_000,
  fontsRaw: 120_000,
  heroImageRaw: 120_000,
  firstViewportRaw: 750_000,
});
```

Use `zlib.brotliCompressSync()` for HTML/CSS/JS. `firstViewportRaw` sums root HTML, its critical CSS/JS/font, and hero source selected for 390 px.

- [ ] **Step 3: Generate robots, sitemap, favicon, manifest, and social card**

Build outputs:

- `robots.txt` allows public routes and names `https://neryth.com/sitemap.xml`.
- `sitemap.xml` includes only generated approved canonical routes.
- `site.webmanifest` names Neryth and uses self-hosted icons.
- Social card contains Neryth brand text rendered by the design pipeline, not AI-generated illegible text.

- [ ] **Step 4: Add the combined local quality command**

```json
"quality:landing": "npm run test:landing:unit && npm run build:landing && npm run check:landing-release && node scripts/landing/seo-check.mjs landing_page && node scripts/landing/performance-budget.mjs landing_page && npm run test:landing"
```

Run: `npm run quality:landing`
Expected: all unit, release, SEO, budget, and six-project browser tests pass.

- [ ] **Step 5: Add the isolated CI step**

In `.github/workflows/ci.yml`, add a landing quality step after root install and Playwright browser availability. It runs only `npm run quality:landing`; do not change existing backend/frontend gates.

- [ ] **Step 6: Run full repository-adjacent gates**

Run:

```bash
npm run quality:landing
npm run check:i18n-leak
node scripts/check-i18n-parity.js --strict
npm run check:raw-sql
npm run check:upsert
git diff --check
```

Expected: every command exits 0. Landing-only work must not alter backend/frontend type or tenant behavior.

- [ ] **Step 7: Perform manual production-like review**

Verify Chrome, Firefox, Safari desktop, iOS Safari, and Chrome Android; keyboard-only; VoiceOver; reduced motion toggled while page is open; Save-Data/static poster mode; slow 4G; no-JS; mailto fallback; CSP console; source tab; public asset crawl. Record measured Lighthouse and trace values in `docs/reports/V7_LANDING_RELEASE_CHECKLIST.md` without rounding a failure into a pass.

- [ ] **Step 8: Commit the release gate**

```bash
git add package.json .github/workflows/ci.yml scripts/landing tests/landing landing_page docs/reports/V7_LANDING_RELEASE_CHECKLIST.md
git commit -m "ci(landing): enforce public release quality gates"
```

## Task 13: Final self-review and handoff

**Files:**
- Modify: `docs/reports/V7_LANDING_RELEASE_CHECKLIST.md`

**Interfaces:**
- Consumes: all completed tasks and quality outputs.
- Produces: an auditable go/no-go decision; no production deployment.

- [ ] **Step 1: Review the public diff as an attacker**

Inspect `git diff --stat`, every generated public filename, external origin, HTML comment, image metadata, product capture, claim, link, and error state. Confirm `landing_page/` contains no archive/raw/editor file and no source map.

- [ ] **Step 2: Review as a first-time buyer**

Run the five-second test, complete the 90-second product story, select sectors by keyboard/touch, inspect proof/security links, and invoke the demo email CTA. Record where meaning or trust is unclear.

- [ ] **Step 3: Review as mobile/reduced-motion users**

At 360 and 390 px, confirm no long pin trap, no hidden copy, no CTA/menu collision, separate mobile crops, 44 px targets, no autoplay, and equivalent reduced-motion information.

- [ ] **Step 4: Confirm release criteria**

The checklist must show measured values for LCP, INP lab proxy, CLS, transfer size, accessibility score, route count, browser/device count, and leak scan. Any failed hard gate produces **HOLD**, not a conditional GO.

- [ ] **Step 5: Commit review evidence**

```bash
git add docs/reports/V7_LANDING_RELEASE_CHECKLIST.md
git commit -m "docs(landing): record release verification evidence"
```

## Self-review performed on this plan

- **Spec coverage:** ZIP redesign, theme, strategy, mobile, optimization, scroll animation, morphing, imagery, no-leak, legal truth, CSP, no-JS, SEO, conversion, and test gates each map to a task.
- **Deliberate exclusions:** real lead API and final legal prose require external authority; the plan provides truthful no-form behavior and fail-closed publication instead of inventing infrastructure or counsel copy.
- **Placeholder scan:** implementation steps contain no unfinished placeholder instruction; generated public content is blocked from carrying draft markers.
- **Type/interface consistency:** `buildLanding`, `checkRelease`, `renderLayout`, `renderHome`, `NerythMotion`, `createWorkOrderScene`, and claim validation names remain consistent across consuming tasks.
- **Safety review:** current public assets are archived reversibly; Caddy/Docker/tenant middleware remain untouched; the public directory is replaced only by an already validated staging artifact.

## Execution handoff

Plan execution should use one of these modes:

1. **Subagent-Driven (recommended):** dispatch a fresh implementation subagent per task, then run spec and quality review before the next task.
2. **Inline Execution:** execute task batches in this session with explicit review checkpoints after Tasks 2, 5, 8, 10, and 13.

Do not start Task 1's public-tree archive until the user explicitly approves that reversible migration and selects an execution mode.
