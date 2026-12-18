import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { COMMERCIAL_ADD_ONS, COMMERCIAL_OFFERS, PAID_CHECKOUT_ENABLED } from '../../shared/commercial/catalog.mjs';
import { assertPublicSourceAssetPath } from './artifact-policy.mjs';
import { approvedLegalRoutes, legalReleaseGate } from './claims-check.mjs';
import { LEGAL_DOCUMENTS, PUBLIC_CLAIMS } from './content/claims.mjs';
import { loadExperience } from './experience.mjs';
import { checkRelease } from './release-check.mjs';
import { renderAppLegalPage } from './templates/app-legal.mjs';
import { APP_LEGAL_ROUTES, APPROVED_V61_IMAGES, EXPERIENCE_ROUTES, EXPERIENCE_SCREEN_DOCUMENT, FOUNDING_TEAM, GATEWAY_ROUTES, LEGACY_REDIRECTS, PAGE_LASTMOD, ROUTES, SALES_EMAIL, SITE_ORIGIN, V61_PAGES } from './config.mjs';
import { validateLandingContract } from './contract.mjs';
import { applyMobileApp, assertMobilePage } from './mobile-app.mjs';
import { escapeHtml } from './escape-html.mjs';
import { renderCompatibilityRedirect, renderLocaleGateway } from './templates/gateway.mjs';
import { renderLegalPage } from './templates/legal.mjs';
import { renderV61Layout } from './templates/v61-layout.mjs';
import { checkLandingSources } from './source-check.mjs';
import { checkPaddleDomainReadiness } from './paddle-readiness.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const defaultOut = path.join(repoRoot, 'landing_page');
const defaultFsOps = { chmod, mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile };
const PUBLIC_DIR_MODE = 0o755;
const PUBLIC_FILE_MODE = 0o644;
const v61SourceDir = path.join(repoRoot, 'scripts/landing/v61-source');
const publicSourceDir = path.join(v61SourceDir, 'assets');
const privateSourceFiles = new Set();
const publicAssetNames = Object.freeze({
  'css/v6.css': 'site.css',
  'js/v6.js': 'interface.js',
});
const securityTxt = [
  `Contact: mailto:${SALES_EMAIL}`,
  `Canonical: ${SITE_ORIGIN}/.well-known/security.txt`,
  'Expires: 2027-07-01T00:00:00Z',
  'Preferred-Languages: tr, en',
  '',
].join('\n');

let crcTable;

function getCrcTable() {
  if (crcTable) return crcTable;
  crcTable = Array.from({ length: 256 }, (_, value) => {
    let crc = value;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc & 1) ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    return crc >>> 0;
  });
  return crcTable;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  const table = getCrcTable();
  for (const byte of bytes) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, payload) {
  const name = Buffer.from(type, 'ascii');
  const body = Buffer.concat([name, payload]);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(payload.length, 0);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([header, body, checksum]);
}

// The site icon is the opening's logo (brandMark in templates/v61-layout.mjs): a rounded "N" on a teal-to-navy tile.
// Path "M306 730V294C306 520 718 504 718 730V294" in a 1024 box, drawn here with a 132 round stroke.
const MARK_PATH = (() => {
  const points = [[306, 730], [306, 294]];
  for (let step = 1; step <= 32; step += 1) {
    const t = step / 32;
    const u = 1 - t;
    points.push([
      u * u * u * 306 + 3 * u * u * t * 306 + 3 * u * t * t * 718 + t * t * t * 718,
      u * u * u * 294 + 3 * u * u * t * 520 + 3 * u * t * t * 504 + t * t * t * 730,
    ]);
  }
  points.push([718, 294]);
  return points;
})();

function markSample(x, y) {
  const cornerX = Math.max(224 - x, x - 800, 0);
  const cornerY = Math.max(224 - y, y - 800, 0);
  if (cornerX * cornerX + cornerY * cornerY > 224 * 224) return null;
  const mix = (from, to, t) => from.map((value, index) => value + (to[index] - value) * t);
  if (x >= 240 && x <= 784 && y >= 228 && y <= 796) {
    for (let index = 1; index < MARK_PATH.length; index += 1) {
      const [ax, ay] = MARK_PATH[index - 1];
      const dx = MARK_PATH[index][0] - ax;
      const dy = MARK_PATH[index][1] - ay;
      const along = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
      if (Math.hypot(x - ax - along * dx, y - ay - along * dy) <= 66) {
        const t = Math.max(0, Math.min(1, ((x - 306) / 412 + (y - 294) / 436) / 2));
        return mix([0xff, 0xff, 0xff], [0xa5, 0xf3, 0xfc], t);
      }
    }
  }
  return mix([0x0e, 0x74, 0x90], [0x0b, 0x2a, 0x40], (x + y) / 2048);
}

function createPng(size) {
  const pixels = Buffer.alloc(size * (size * 4 + 1));
  const samples = 4;
  const unit = 1024 / size;

  for (let y = 0; y < size; y += 1) {
    const row = y * (size * 4 + 1);
    pixels[row] = 0;
    for (let x = 0; x < size; x += 1) {
      const sum = [0, 0, 0];
      let covered = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const color = markSample((x + (sx + 0.5) / samples) * unit, (y + (sy + 0.5) / samples) * unit);
          if (!color) continue;
          covered += 1;
          for (let channel = 0; channel < 3; channel += 1) sum[channel] += color[channel];
        }
      }
      const offset = row + 1 + x * 4;
      for (let channel = 0; channel < 3; channel += 1) pixels[offset + channel] = covered ? Math.round(sum[channel] / covered) : 0;
      pixels[offset + 3] = Math.round((covered / (samples * samples)) * 255);
    }
  }

  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  const imageData = deflateSync(pixels, { level: 9 });
  return Buffer.concat([signature, pngChunk('IHDR', header), pngChunk('IDAT', imageData), pngChunk('IEND', Buffer.alloc(0))]);
}

function createIco() {
  const png = createPng(32);
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  const entry = Buffer.alloc(16);
  entry[0] = 32;
  entry[1] = 32;
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(png.length, 8);
  entry.writeUInt32LE(22, 12);
  return Buffer.concat([header, entry, png]);
}

function xmlEscape(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[character]));
}

// Commercial pages take their date from PAGE_LASTMOD; legal pages from the effectiveDate of their approved document.
function lastmodFor(route, locale, documents) {
  const date = PAGE_LASTMOD[route.id] ?? documents.find((document) => document.id === route.id && document.locale === locale)?.effectiveDate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) throw new Error(`Sitemap lastmod is missing for ${route.id}:${locale}`);
  return date;
}

function renderSitemap(routes, documents) {
  const urls = routes.flatMap((route) => ['tr', 'en'].map((locale) => {
    const alternates = [['tr', route.tr], ['en', route.en], ['x-default', route.en]]
      .map(([hreflang, href]) => `      <xhtml:link rel="alternate" hreflang="${hreflang}" href="${xmlEscape(`${SITE_ORIGIN}${href}`)}"/>`);
    return [
      '    <url>',
      `      <loc>${xmlEscape(`${SITE_ORIGIN}${route[locale]}`)}</loc>`,
      `      <lastmod>${lastmodFor(route, locale, documents)}</lastmod>`,
      ...alternates,
      '    </url>',
    ].join('\n');
  })).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls}\n</urlset>\n`;
}

async function writeGeneratedMetaFiles(outDir, fsOps, routes, documents, assetMap) {
  const generatedIcons = [
    ['generated/favicon.ico', createIco()],
    ['generated/favicon-192.png', createPng(192)],
    ['generated/favicon-512.png', createPng(512)],
  ];
  const iconFiles = [];
  for (const [key, body] of generatedIcons) {
    const emitted = await emitHashedBody({ body, sourcePath: key, outputDir: outDir });
    assetMap[key] = emitted;
    iconFiles.push(emitted);
  }
  const manifest = {
    name: 'Neryth',
    short_name: 'Neryth',
    start_url: '/en/',
    scope: '/',
    display: 'browser',
    theme_color: '#1E2532',
    background_color: '#1E2532',
    icons: [
      { src: `/${assetMap['generated/favicon-192.png']}`, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: `/${assetMap['generated/favicon-512.png']}`, sizes: '512x512', type: 'image/png', purpose: 'any' },
    ],
  };
  const files = [
    ['site.webmanifest', `${JSON.stringify(manifest, null, 2)}\n`],
    ['robots.txt', `User-agent: *\nAllow: /\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n`],
    ['sitemap.xml', renderSitemap(routes, documents)],
    ['favicon.ico', createIco()],
    ['.well-known/security.txt', securityTxt],
  ];
  for (const [file, body] of files) {
    const target = path.join(outDir, file);
    await fsOps.mkdir(path.dirname(target), { recursive: true });
    await fsOps.writeFile(target, body);
  }
  return [...iconFiles, ...files.map(([file]) => file)];
}

function assertSafeTarget(target) {
  if (target === defaultOut) return;
  const temporaryRoot = path.resolve(tmpdir());
  const relativeToTemp = path.relative(temporaryRoot, target);
  const firstSegment = relativeToTemp.split(path.sep)[0];
  const isDedicatedTemporaryTarget = relativeToTemp
    && !relativeToTemp.startsWith(`..${path.sep}`)
    && relativeToTemp !== '..'
    && firstSegment.startsWith('neryth-landing-');
  if (isDedicatedTemporaryTarget) return;
  throw new Error(`Refusing to publish landing output to unsafe target: ${target}`);
}

async function setPublicModes(outDir, files, fsOps) {
  await fsOps.chmod(outDir, PUBLIC_DIR_MODE);
  for (const file of files) await fsOps.chmod(path.join(outDir, file), PUBLIC_FILE_MODE);
}

async function collectSourceFiles(dir, prefix = '') {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const relative = path.posix.join(prefix, entry.name);
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await collectSourceFiles(absolute, relative));
    else if (entry.isFile()) {
      const policy = assertPublicSourceAssetPath(relative);
      if (policy.private !== privateSourceFiles.has(relative)) {
        throw new Error(`Landing private source policy mismatch: ${relative}`);
      }
      if (!policy.private) files.push({ absolute, relative });
    }
    else throw new Error(`Unsupported landing source entry: ${relative}`);
  }
  return files;
}

export async function emitHashedAsset(sourcePath, outputDir) {
  const body = await readFile(sourcePath);
  return emitHashedBody({ body, sourcePath, outputDir });
}

async function emitHashedBody({ body, sourcePath, outputDir }) {
  const ext = path.extname(sourcePath);
  const stem = path.basename(sourcePath, ext);
  const hash = createHash('sha256').update(body).digest('hex').slice(0, 10);
  const fileName = `assets/${stem}.${hash}${ext}`;
  await mkdir(path.join(outputDir, 'assets'), { recursive: true });
  await writeFile(path.join(outputDir, fileName), body);
  return fileName;
}

function rewriteCssAssetReferences(body, source, assetMap) {
  const css = body.toString('utf8');
  return Buffer.from(css.replace(/url\((['"]?)(\.\.\/[^'")]+)\1\)/g, (match, quote, reference) => {
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(source.relative), reference));
    const emitted = assetMap[resolved];
    if (!emitted) throw new Error(`Landing CSS references an unknown asset: ${source.relative} -> ${reference}`);
    return `url("/${emitted}")`;
  }));
}

async function rollbackAfterBackupCleanupFailure({ backup, parent, target, targetName, fsOps, cleanupError }) {
  const failedTarget = path.join(parent, `.${targetName}.failed-${randomUUID()}`);
  let movedPublishedTarget = false;
  try {
    await fsOps.rename(target, failedTarget);
    movedPublishedTarget = true;
    await fsOps.rename(backup, target);
  } catch (rollbackError) {
    if (movedPublishedTarget) {
      try {
        await fsOps.rename(failedTarget, target);
      } catch (restoreError) {
        throw new AggregateError(
          [cleanupError, rollbackError, restoreError],
          'Landing publish failed during backup cleanup and rollback',
          { cause: restoreError },
        );
      }
    }
    throw new AggregateError(
      [cleanupError, rollbackError],
      'Landing publish failed during backup cleanup and rollback',
      { cause: rollbackError },
    );
  }

  try {
    await fsOps.rm(failedTarget, { recursive: true, force: true });
  } catch (removeError) {
    throw new AggregateError(
      [cleanupError, removeError],
      'Landing publish rollback restored the previous target but cleanup failed',
      { cause: removeError },
    );
  }
  throw new AggregateError(
    [cleanupError],
    'Landing publish failed during backup cleanup; previous target restored',
    { cause: cleanupError },
  );
}

export function outputPathForUrl(urlPath) {
  if (typeof urlPath !== 'string'
    || !urlPath.startsWith('/')
    || urlPath.includes('\\')
    || /[?#]/.test(urlPath)
    || urlPath.split('/').includes('..')) {
    throw new Error(`Invalid landing output URL: ${urlPath}`);
  }
  if (urlPath === '/') return 'index.html';
  const relative = urlPath.replace(/^\//, '');
  return relative.endsWith('/') ? `${relative}index.html` : relative;
}

function outputPathForRoute(route, locale) {
  return outputPathForUrl(locale === 'tr' ? route.tr : route.en);
}

const legacyPageRoutes = Object.freeze({
  'index.html': 'home',
  'urun.html': 'product',
  'cozumler.html': 'solutions',
  'fiyatlandirma.html': 'pricing',
  'kaynaklar.html': 'resources',
  'hakkimizda.html': 'about',
  'iletisim.html': 'contact',
  'mobil.html': 'mobile',
});

function routePath(routeId, locale) {
  const route = ROUTES.find((candidate) => candidate.id === routeId);
  if (!route) throw new Error(`Unknown landing route reference: ${routeId}`);
  return locale === 'tr' ? route.tr : route.en;
}

function commercialOffer(id) {
  const offer = COMMERCIAL_OFFERS.find((candidate) => candidate.id === id);
  if (!offer) throw new Error(`Missing commercial offer: ${id}`);
  return offer;
}

function commercialAddOn(id) {
  const addOn = COMMERCIAL_ADD_ONS.find((candidate) => candidate.id === id);
  if (!addOn) throw new Error(`Missing commercial add-on: ${id}`);
  return addOn;
}

// Team sizes (operation users, equipment records) in the worked example on the pricing page.
// Extra users and extra equipment blocks are derived from the catalog, never typed here.
export const PRICING_EXAMPLES = Object.freeze([
  Object.freeze({ offerId: 'starter', users: 6, equipment: 1500 }),
  Object.freeze({ offerId: 'starter', users: 10, equipment: 1800 }),
  Object.freeze({ offerId: 'starter', users: 8, equipment: 3500 }),
  Object.freeze({ offerId: 'pro', users: 20, equipment: 9000 }),
]);

function formatNumber(amount, locale) {
  return new Intl.NumberFormat(locale === 'tr' ? 'tr-TR' : 'en-US').format(amount);
}

function formatUsd(amount, locale) {
  const value = formatNumber(amount, locale);
  return locale === 'tr' ? `${value} USD` : `USD ${value}`;
}

// What a team pays on a package: the package price plus the add-ons its users and equipment need.
export function priceExample({ offerId, users, equipment }) {
  const offer = commercialOffer(offerId);
  const userAddOn = commercialAddOn('extra_user');
  const equipmentAddOn = commercialAddOn('extra_equipment');
  for (const addOn of [userAddOn, equipmentAddOn]) {
    if (!addOn.availableOn.includes(offer.id)) throw new Error(`Add-on ${addOn.id} is not offered on ${offer.id}`);
  }
  const extraUsers = Math.max(0, users - offer.entitlements.operationalUsers) / userAddOn.unitSize;
  const extraEquipmentBlocks = Math.ceil(Math.max(0, equipment - offer.entitlements.equipment) / equipmentAddOn.unitSize);
  if (!Number.isInteger(extraUsers)) throw new Error(`Pricing example needs a whole number of extra users: ${offerId}`);
  const total = (field) => offer.price[field] + extraUsers * userAddOn.price[field] + extraEquipmentBlocks * equipmentAddOn.price[field];
  return { offer, extraUsers, extraEquipmentBlocks, monthly: total('monthly'), annualPerMonth: total('monthlyAnnual') };
}

function renderExampleRows(locale) {
  const tr = locale === 'tr';
  const equipmentUnit = formatNumber(commercialAddOn('extra_equipment').unitSize, locale);
  return PRICING_EXAMPLES.map((example) => {
    const { offer, extraUsers, extraEquipmentBlocks, monthly, annualPerMonth } = priceExample(example);
    const extras = [
      ...(extraUsers ? [tr ? `${extraUsers} ek kullanıcı` : `${extraUsers} extra ${extraUsers === 1 ? 'user' : 'users'}`] : []),
      ...(extraEquipmentBlocks ? [tr ? `${extraEquipmentBlocks} ek ${equipmentUnit} ekipman` : `${extraEquipmentBlocks} extra ${equipmentUnit} equipment`] : []),
    ];
    const cells = [
      tr ? `${example.users} kullanıcı, ${formatNumber(example.equipment, locale)} ekipman` : `${example.users} users, ${formatNumber(example.equipment, locale)} equipment`,
      escapeHtml([offer.publicName, ...extras].join(' + ')),
      tr ? `Ayda ${formatUsd(monthly, locale)}` : `${formatUsd(monthly, locale)} per month`,
      tr ? `Ayda ${formatUsd(annualPerMonth, locale)}; yılda ${formatUsd(annualPerMonth * 12, locale)}` : `${formatUsd(annualPerMonth, locale)} per month; ${formatUsd(annualPerMonth * 12, locale)} per year`,
    ];
    return `<tr><th scope="row">${cells[0]}</th><td>${cells[1]}</td><td>${cells[2]}</td><td>${cells[3]}</td></tr>`;
  }).join('\n            ');
}

function applyCommercialCatalog(body, locale) {
  if (PAID_CHECKOUT_ENABLED) throw new Error('Landing paid checkout must remain disabled in this release');
  const free = commercialOffer('free');
  if (free.durationDays !== null || free.cardRequired !== false) throw new Error('Landing Free plan must be cardless and without a time limit');
  const pilot = commercialOffer('evaluation');
  const starter = commercialOffer('starter');
  const pro = commercialOffer('pro');
  const enterprise = commercialOffer('enterprise');
  for (const offer of [starter, pro]) {
    if (offer.pricingAvailability !== 'list_price' || !offer.price) throw new Error(`Landing offer needs a published package price: ${offer.id}`);
  }
  if (enterprise.pricingAvailability !== 'contract_only' || enterprise.price !== null) throw new Error('Landing Enterprise must stay priced by agreement');
  // The page states these in words, so the catalog must still say the same.
  if (free.entitlements.sites !== 1) throw new Error('Landing Free plan must cover exactly one site');
  for (const offer of [starter, pro, enterprise]) {
    if (offer.entitlements.sites !== 'no_limit') throw new Error(`Landing paid package must have unlimited sites: ${offer.id}`);
  }
  for (const offer of [free, starter, pro]) {
    for (const field of ['operationalUsers', 'equipment']) {
      if (typeof offer.entitlements[field] !== 'number') throw new Error(`Landing ${offer.id} needs a numeric ${field} limit`);
    }
  }
  if (pilot.durationDays !== 30 || pilot.cardRequired !== false || pilot.entitlements.operationalUsers !== pro.entitlements.operationalUsers || pilot.entitlements.equipment !== pro.entitlements.equipment) {
    throw new Error('Landing pilot must be a cardless 30 days with the Professional limits');
  }
  const userAddOn = commercialAddOn('extra_user');
  const equipmentAddOn = commercialAddOn('extra_equipment');
  const replacements = Object.freeze({
    '{{FREE_USERS}}': free.entitlements.operationalUsers,
    '{{FREE_EQUIPMENT}}': formatNumber(free.entitlements.equipment, locale),
    '{{STARTER_NAME}}': starter.publicName,
    '{{STARTER_USERS}}': starter.entitlements.operationalUsers,
    '{{STARTER_EQUIPMENT}}': formatNumber(starter.entitlements.equipment, locale),
    '{{STARTER_MONTHLY}}': formatUsd(starter.price.monthly, locale),
    '{{STARTER_ANNUAL}}': formatUsd(starter.price.monthlyAnnual, locale),
    '{{PRO_NAME}}': pro.publicName,
    '{{PRO_USERS}}': pro.entitlements.operationalUsers,
    '{{PRO_EQUIPMENT}}': formatNumber(pro.entitlements.equipment, locale),
    '{{PRO_MONTHLY}}': formatUsd(pro.price.monthly, locale),
    '{{PRO_ANNUAL}}': formatUsd(pro.price.monthlyAnnual, locale),
    '{{ADDON_USER_MONTHLY}}': formatUsd(userAddOn.price.monthly, locale),
    '{{ADDON_USER_ANNUAL}}': formatUsd(userAddOn.price.monthlyAnnual, locale),
    '{{ADDON_EQUIPMENT_UNIT}}': formatNumber(equipmentAddOn.unitSize, locale),
    '{{ADDON_EQUIPMENT_MONTHLY}}': formatUsd(equipmentAddOn.price.monthly, locale),
    '{{ADDON_EQUIPMENT_ANNUAL}}': formatUsd(equipmentAddOn.price.monthlyAnnual, locale),
    '{{EXAMPLE_ROWS}}': renderExampleRows(locale),
  });
  let rendered = body;
  for (const [token, value] of Object.entries(replacements)) rendered = rendered.replaceAll(token, String(value));
  if (/\{\{[A-Z0-9_]+\}\}/.test(rendered)) throw new Error('Landing pricing contains an unresolved commercial token');
  return rendered;
}

function applyFoundingTeam(body) {
  if ((body.match(/\{\{FOUNDING_TEAM\}\}/g) ?? []).length !== 1) {
    throw new Error('About page must contain one founding-team token');
  }
  const cards = FOUNDING_TEAM.map(({ name, role }) => {
    const roleLabel = role === 'product-engineering' ? 'Product & Engineering' : 'Marketing & Growth';
    const bioTr = role === 'product-engineering'
      ? 'Ürün, yazılım mimarisi ve güvenli ürün tesliminden sorumlu.'
      : 'Pazar, konumlandırma, iletişim ve büyüme çalışmalarından sorumlu.';
    const bioEn = role === 'product-engineering'
      ? 'Responsible for product, software architecture, and secure delivery.'
      : 'Responsible for market, positioning, communications, and growth.';
    return `<article class="f-card f-card-text"><div class="body"><span class="role">Co-founder · ${escapeHtml(roleLabel)}</span><h3>${escapeHtml(name)}</h3><p class="bio"><span class="L-tr">${escapeHtml(bioTr)}</span><span class="L-en">${escapeHtml(bioEn)}</span></p></div></article>`;
  }).join('\n      ');
  return body.replace('{{FOUNDING_TEAM}}', cards);
}

function adaptV61Body(source, { assetMap, locale, routeId }) {
  let body = source.replace('<main>', '<main id="main-content" tabindex="-1">');
  body = body.replace(/\.\/assets\/([^"')\s]+)/g, (match, sourceAsset) => {
    const emitted = assetMap[sourceAsset];
    if (!emitted) throw new Error(`V6.1 page references an unknown asset: ${sourceAsset}`);
    return `/${emitted}`;
  });
  body = body.replace(/\.\/([a-z-]+\.html)(#[^"'\s]*)?/g, (match, legacyFile, fragment = '') => {
    const routeId = legacyPageRoutes[legacyFile];
    if (!routeId) throw new Error(`V6.1 page references an unknown route: ${legacyFile}`);
    return `${routePath(routeId, locale)}${fragment}`;
  });
  // Attribute text that must differ per language is authored as "Turkish||English".
  body = body.replace(/\b(alt|aria-label)="([^"|]*)\|\|([^"|]*)"/g, (match, attribute, turkish, english) => `${attribute}="${locale === 'tr' ? turkish : english}"`);
  if (/(?:alt|aria-label)="[^"]*\|\|/.test(body)) throw new Error('Malformed bilingual attribute in V6.1 page source');
  if (!body.includes('id="main-content"')) throw new Error('V6.1 page source must contain one main element');
  if (/\.\/assets\//.test(body) || /\.\/[a-z-]+\.html/.test(body)) throw new Error('Unresolved V6.1 page reference');
  if (routeId === 'pricing') body = applyCommercialCatalog(body, locale);
  if (routeId === 'about') body = applyFoundingTeam(body);
  if (routeId === 'mobile') body = applyMobileApp(body, locale);
  return body;
}

async function renderRoute({ locale, routeId, assetMap }) {
  const page = V61_PAGES[routeId];
  if (!page) throw new Error(`Missing V6.1 page definition: ${routeId}`);
  const source = await readFile(path.join(v61SourceDir, page.source), 'utf8');
  const html = renderV61Layout({
    locale,
    routeId,
    metadata: page.metadata[locale],
    body: adaptV61Body(source, { assetMap, locale, routeId }),
    assetMap,
    styles: page.styles,
    scripts: page.scripts,
  });
  if (routeId === 'mobile') assertMobilePage(html, locale);
  return html;
}

async function renderLegalRoute({ locale, route, document, claims, assetMap }) {
  return renderV61Layout({
    locale,
    routeId: route.id,
    metadata: {
      title: `${document.title} | Neryth`,
      description: document.description,
    },
    body: `<main id="main-content" tabindex="-1">${renderLegalPage({ document, claims, locale })}</main>`,
    assetMap,
    styles: ['css/v6.css', 'css/pages.css', 'css/motion.css'],
    scripts: [],
  });
}

async function renderFiles(outDir, fsOps) {
  const contract = validateLandingContract();
  const releaseGate = legalReleaseGate({ claims: PUBLIC_CLAIMS, documents: LEGAL_DOCUMENTS });
  if (releaseGate.status !== 'GO') {
    throw new Error(`Landing legal release gate is HOLD: ${releaseGate.missingDocuments.join(', ')}`);
  }
  const legalRoutes = approvedLegalRoutes(releaseGate.approvedDocuments);
  const routes = Object.freeze([...ROUTES, ...EXPERIENCE_ROUTES, ...legalRoutes]);
  const experience = await loadExperience();
  await checkLandingSources();
  for (const [relative, expected] of Object.entries(APPROVED_V61_IMAGES)) {
    const absolute = path.join(publicSourceDir, 'img', relative);
    const actual = createHash('sha256').update(await readFile(absolute)).digest('hex');
    if (actual !== expected) throw new Error(`Approved V6.1 image changed: ${relative}`);
  }
  const assetMap = {};
  const sourceFiles = await collectSourceFiles(publicSourceDir);
  const assets = [];
  const emittedAssets = new Set();
  const sourceBasenames = new Map();

  for (const source of sourceFiles) {
    const baseName = path.basename(source.relative);
    const previousSource = sourceBasenames.get(baseName);
    if (previousSource) {
      throw new Error(`Landing asset basename collision: ${baseName} (${previousSource}, ${source.relative})`);
    }
    sourceBasenames.set(baseName, source.relative);
  }

  // Emit binary and script assets before stylesheets so CSS can point at the
  // final hashed font/media filenames without runtime URL rewriting.
  const orderedSources = [
    ...sourceFiles.filter((source) => path.extname(source.relative) !== '.css'),
    ...sourceFiles.filter((source) => path.extname(source.relative) === '.css'),
  ];
  for (const source of orderedSources) {
    const original = await readFile(source.absolute);
    const body = path.extname(source.relative) === '.css'
      ? rewriteCssAssetReferences(original, source, assetMap)
      : original;
    const publicAssetName = publicAssetNames[source.relative];
    const publicSourcePath = publicAssetName
      ? path.join(path.dirname(source.absolute), publicAssetName)
      : source.absolute;
    const emitted = await emitHashedBody({ body, sourcePath: publicSourcePath, outputDir: outDir });
    if (emittedAssets.has(emitted)) throw new Error(`Landing asset filename collision: ${emitted}`);
    emittedAssets.add(emitted);
    const baseName = path.basename(source.relative);
    assetMap[source.relative] = emitted;
    if (!Object.hasOwn(assetMap, baseName)) assetMap[baseName] = emitted;
    assets.push(emitted);
  }
  const generatedMetaFiles = await writeGeneratedMetaFiles(outDir, fsOps, routes, releaseGate.approvedDocuments, assetMap);
  const htmlFiles = [];
  for (const locale of ['tr', 'en']) {
    for (const route of ROUTES) {
      if (route.id === 'home') continue; // the pinned opening experience provides the home pages
      const outputPath = outputPathForRoute(route, locale);
      const absoluteOutputPath = path.join(outDir, outputPath);
      await fsOps.mkdir(path.dirname(absoluteOutputPath), { recursive: true });
      await fsOps.writeFile(absoluteOutputPath, await renderRoute({ locale, routeId: route.id, assetMap }));
      htmlFiles.push(outputPath);
    }
    for (const route of legalRoutes) {
      const document = releaseGate.approvedDocuments.find((candidate) => candidate.id === route.id && candidate.locale === locale);
      if (!document) throw new Error(`Missing approved legal document: ${route.id}:${locale}`);
      const outputPath = outputPathForRoute(route, locale);
      const absoluteOutputPath = path.join(outDir, outputPath);
      await fsOps.mkdir(path.dirname(absoluteOutputPath), { recursive: true });
      await fsOps.writeFile(absoluteOutputPath, await renderLegalRoute({
        locale,
        route,
        document,
        claims: releaseGate.approvedClaims,
        assetMap,
      }));
      htmlFiles.push(outputPath);
    }
    for (const route of APP_LEGAL_ROUTES) {
      const document = releaseGate.approvedDocuments.find((candidate) => candidate.id === route.id && candidate.locale === locale);
      if (!document) throw new Error(`Missing approved legal document for the app copy: ${route.id}:${locale}`);
      const outputPath = outputPathForRoute(route, locale);
      const absoluteOutputPath = path.join(outDir, outputPath);
      await fsOps.mkdir(path.dirname(absoluteOutputPath), { recursive: true });
      await fsOps.writeFile(absoluteOutputPath, renderAppLegalPage({
        locale,
        route,
        document,
        claims: releaseGate.approvedClaims,
        assetMap,
      }));
      htmlFiles.push(outputPath);
    }
  }
  const gatewayHtml = renderLocaleGateway(assetMap);
  for (const gateway of GATEWAY_ROUTES) {
    const outputPath = outputPathForUrl(gateway.path);
    await fsOps.writeFile(path.join(outDir, outputPath), gatewayHtml);
    htmlFiles.push(outputPath);
  }
  for (const redirect of LEGACY_REDIRECTS) {
    const outputPath = outputPathForUrl(redirect.from);
    const absoluteOutputPath = path.join(outDir, outputPath);
    await fsOps.mkdir(path.dirname(absoluteOutputPath), { recursive: true });
    await fsOps.writeFile(absoluteOutputPath, renderCompatibilityRedirect(redirect));
    htmlFiles.push(outputPath);
  }
  const emitted = new Set([...generatedMetaFiles, ...htmlFiles, ...assets]);
  for (const required of experience.required) {
    if (!emitted.has(required.path)) throw new Error(`Experience needs a file the regular build does not emit: ${required.path}`);
    const digest = createHash('sha256').update(await readFile(path.join(outDir, required.path))).digest('hex');
    if (digest !== required.sha256) throw new Error(`Experience needs a different file than the regular build emits: ${required.path}`);
  }
  const provided = [ROUTES.find((route) => route.id === 'home'), ...EXPERIENCE_ROUTES]
    .flatMap((route) => [route.tr, route.en]).concat(EXPERIENCE_SCREEN_DOCUMENT).map(outputPathForUrl);
  for (const file of provided) {
    if (!experience.pins.has(file)) throw new Error(`Experience does not provide a declared page: ${file}`);
  }
  const experienceFiles = [];
  for (const file of experience.files) {
    if (emitted.has(file.path)) throw new Error(`Experience file collides with the regular build: ${file.path}`);
    const absoluteOutputPath = path.join(outDir, file.path);
    await fsOps.mkdir(path.dirname(absoluteOutputPath), { recursive: true });
    await fsOps.writeFile(absoluteOutputPath, file.bytes);
    experienceFiles.push(file.path);
  }
  return { files: [...generatedMetaFiles, ...htmlFiles, ...assets, ...experienceFiles], assetMap, releaseGate, contract };
}

export async function buildLanding(options = {}) {
  if (Object.hasOwn(options, 'sourceDir') || Object.hasOwn(options, 'unsafeTestSourceDir')) {
    throw new Error('Custom landing source directories are forbidden');
  }
  const {
    outDir = defaultOut,
    publish = true,
    fsOps: providedFsOps,
  } = options;
  const fsOps = { ...defaultFsOps, ...providedFsOps };
  const target = path.resolve(outDir);
  assertSafeTarget(target);
  const parent = path.dirname(target);
  const targetName = path.basename(target);
  await fsOps.mkdir(parent, { recursive: true });
  const staging = await fsOps.mkdtemp(path.join(parent, `.${targetName}.staging-`));
  let stagingOwned = true;
  let result;
  let operationError;

  try {
    const { files, assetMap, releaseGate } = await renderFiles(staging, fsOps);
    await checkPaddleDomainReadiness(staging);
    await checkRelease(staging, files, { pinned: (await loadExperience()).pins });
    await setPublicModes(staging, files, fsOps);
    if (!publish) {
      await fsOps.rm(target, { recursive: true, force: true });
      await fsOps.mkdir(target, { recursive: true });
      for (const file of files) {
        await fsOps.mkdir(path.dirname(path.join(target, file)), { recursive: true });
        await fsOps.writeFile(path.join(target, file), await fsOps.readFile(path.join(staging, file)));
      }
      await setPublicModes(target, files, fsOps);
      await checkRelease(target, files, { pinned: (await loadExperience()).pins });
      result = { files, assetMap, releaseGate };
    } else {
      const backup = path.join(parent, `.${targetName}.backup-${randomUUID()}`);
      let hadTarget = false;
      try {
        await fsOps.rename(target, backup);
        hadTarget = true;
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }

      try {
        await fsOps.rename(staging, target);
        stagingOwned = false;
      } catch (error) {
        if (hadTarget) {
          try {
            await fsOps.rename(backup, target);
          } catch (rollbackError) {
            throw new AggregateError(
              [error, rollbackError],
              'Landing publish failed and rollback failed',
              { cause: rollbackError },
            );
          }
        }
        throw error;
      }

      if (hadTarget) {
        try {
          await fsOps.rm(backup, { recursive: true, force: true });
        } catch (cleanupError) {
          await rollbackAfterBackupCleanupFailure({ backup, parent, target, targetName, fsOps, cleanupError });
        }
      }
      result = { files, assetMap, releaseGate };
    }
  } catch (error) {
    operationError = error;
  }

  let stagingCleanupError;
  if (stagingOwned) {
    try {
      await fsOps.rm(staging, { recursive: true, force: true });
    } catch (cleanupError) {
      stagingCleanupError = cleanupError;
    }
  }
  if (operationError && stagingCleanupError) {
    throw new AggregateError(
      [operationError, stagingCleanupError],
      'Landing staging cleanup failed after build failure',
      { cause: stagingCleanupError },
    );
  }
  if (operationError) throw operationError;
  if (stagingCleanupError) throw stagingCleanupError;
  return result;
}

async function hashFile(filePath) {
  return createHash('sha256').update(await readFile(filePath)).digest('hex');
}

async function collectOutputFiles(dir, prefix = '') {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...await collectOutputFiles(path.join(dir, entry.name), relative));
    else if (entry.isFile()) files.push(relative);
    else throw new Error(`Unsupported published entry: ${relative}`);
  }
  return files;
}

export async function verifyPublishedLanding() {
  const verifyDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-verify-'));
  try {
    const fresh = await buildLanding({ outDir: verifyDir, publish: false });
    const expected = [...fresh.files].sort();
    const actual = await collectOutputFiles(defaultOut);
    const actualSet = new Set(actual);
    const expectedSet = new Set(expected);
    for (const file of expected) {
      if (!actualSet.has(file)) throw new Error(`published landing missing file: ${file}`);
    }
    for (const file of actual) {
      if (!expectedSet.has(file)) throw new Error(`published landing has extra file: ${file}`);
    }
    for (const file of expected) {
      const freshHash = await hashFile(path.join(verifyDir, file));
      const publishedHash = await hashFile(path.join(defaultOut, file));
      if (freshHash !== publishedHash) throw new Error(`published landing changed file: ${file}`);
    }
    await checkRelease(defaultOut, actual, { pinned: (await loadExperience()).pins });
    return { files: expected, releaseGate: fresh.releaseGate };
  } finally {
    await rm(verifyDir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--verify')) {
    await verifyPublishedLanding();
    console.log('LANDING RELEASE: GO');
  } else {
    await buildLanding();
    console.log('LANDING BUILD: GO');
  }
}
