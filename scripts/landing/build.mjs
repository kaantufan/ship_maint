import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { assertPublicSourceAssetPath, GENERATED_MARKER } from './artifact-policy.mjs';
import { checkRelease } from './release-check.mjs';
import { GATEWAY_ROUTES, LEGACY_REDIRECTS, MEDIA_CONTRACT, ROUTES, SITE_ORIGIN } from './config.mjs';
import { validateLandingContract } from './contract.mjs';
import { en } from './content/en.mjs';
import { tr } from './content/tr.mjs';
import { LEGAL_DOCUMENTS, PUBLIC_CLAIMS } from './content/claims.mjs';
import { approvedClaims, approvedDocuments, approvedLegalRoutes, legalReleaseGate } from './claims-check.mjs';
import { escapeHtml } from './escape-html.mjs';
import { renderLayout } from './templates/layout.mjs';
import { renderHome } from './templates/home.mjs';
import { renderProductPage } from './templates/product.mjs';
import { renderPricingPage } from './templates/pricing.mjs';
import { renderResourcesPage } from './templates/resources.mjs';
import { renderAboutPage } from './templates/about.mjs';
import { renderContactPage } from './templates/contact.mjs';
import { renderSimplePage } from './templates/page.mjs';
import { renderSectorAtlas } from './templates/sectors.mjs';
import { renderLegalPage } from './templates/legal.mjs';
import { renderCompatibilityRedirect, renderLocaleGateway } from './templates/gateway.mjs';
import { checkMedia } from './media-check.mjs';
import { checkLandingSources } from './source-check.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const defaultOut = path.join(repoRoot, 'landing_page');
const marker = GENERATED_MARKER;
const defaultFsOps = { chmod, mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile };
const PUBLIC_DIR_MODE = 0o755;
const PUBLIC_FILE_MODE = 0o644;
const publicSourceDir = path.join(repoRoot, 'scripts/landing/public-src');
// Governance manifests are required for source-side review, but must never be
// copied into the public tree where internal tooling and review metadata could
// become discoverable by crawlers.
const privateSourceFiles = new Set([
  'js/package.json',
]);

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

function createPng(size) {
  const paper = [0xf3, 0xed, 0xe3, 0xff];
  const amber = [0xf0, 0xa2, 0x3a, 0xff];
  const petroleum = [0x0b, 0x3b, 0x45, 0xff];
  const pixels = Buffer.alloc(size * (size * 4 + 1));
  const inRange = (value, start, end) => value >= size * start && value <= size * end;
  const setColor = (target, offset, color) => {
    target[offset] = color[0];
    target[offset + 1] = color[1];
    target[offset + 2] = color[2];
    target[offset + 3] = color[3];
  };

  for (let y = 0; y < size; y += 1) {
    const row = y * (size * 4 + 1);
    pixels[row] = 0;
    for (let x = 0; x < size; x += 1) {
      const offset = row + 1 + x * 4;
      const leftBar = inRange(x, 0.2, 0.34) && inRange(y, 0.18, 0.82);
      const rightBar = inRange(x, 0.66, 0.8) && inRange(y, 0.18, 0.82);
      const diagonalCenter = 0.34 + ((y / size - 0.18) / 0.64) * 0.38;
      const diagonal = inRange(y, 0.18, 0.82) && Math.abs(x / size - diagonalCenter) <= 0.07;
      if (leftBar || rightBar || diagonal) setColor(pixels, offset, petroleum);
      else if (inRange(x, 0.08, 0.92) && inRange(y, 0.08, 0.92)) setColor(pixels, offset, amber);
      else setColor(pixels, offset, paper);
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

function renderSitemap(routes) {
  const urls = routes.flatMap((route) => [route.tr, route.en]).map((href) => `    <url><loc>${xmlEscape(`${SITE_ORIGIN}${href}`)}</loc></url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

async function writeGeneratedMetaFiles(outDir, fsOps, routes) {
  const manifest = {
    name: 'Neryth',
    short_name: 'Neryth',
    description: 'Bakım operasyonları için kayıt zinciri.',
    start_url: '/tr/',
    scope: '/',
    display: 'standalone',
    theme_color: '#0b3b45',
    background_color: '#f3ede3',
    icons: [
      { src: '/favicon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/favicon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
    ],
  };
  const files = [
    ['favicon.ico', createIco()],
    ['favicon-192.png', createPng(192)],
    ['favicon-512.png', createPng(512)],
    ['site.webmanifest', `${JSON.stringify(manifest, null, 2)}\n`],
    ['robots.txt', `User-agent: *\nAllow: /\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n`],
    ['sitemap.xml', renderSitemap(routes)],
  ];
  for (const [file, body] of files) await fsOps.writeFile(path.join(outDir, file), body);
  return files.map(([file]) => file);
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

function mediaSourcePaths(media) {
  return Object.values(media.sources ?? {}).flat().map((source) => source.path);
}

function renderRoute({ locale, routeId, assetMap, legalDocuments, publicClaims }) {
  const language = locale === 'tr' ? tr : en;
  const page = language.pages[routeId];
  let body;
  if (routeId === 'home') body = renderHome({ copy: language.home, locale, assetMap });
  else if (routeId === 'solutions') {
    body = `<div class="page-shell page-shell--sectors">
      <section class="page-intro container" aria-labelledby="page-title" data-reveal>
        <p class="eyebrow">${escapeHtml(page.eyebrow)}</p>
        <h1 id="page-title">${escapeHtml(page.heading)}</h1>
        <p class="page-intro__lead">${escapeHtml(page.intro)}</p>
      </section>
      ${renderSectorAtlas({ locale, assetMap })}
    </div>`;
  } else if (routeId === 'product') body = renderProductPage({ page, language, locale, assetMap });
  else if (routeId === 'pricing') body = renderPricingPage({ page, language, locale });
  else if (routeId === 'resources') body = renderResourcesPage({ page, language, locale });
  else if (routeId === 'about') body = renderAboutPage({ page, language, locale });
  else if (routeId === 'contact') body = renderContactPage({ page, language, locale });
  else {
    const document = legalDocuments.find((candidate) => candidate.id === routeId && candidate.locale === locale);
    if (!document) body = renderSimplePage({ page, language, locale, routeId });
    else body = renderLegalPage({ document, claims: publicClaims, locale });
  }
  const pageTitle = page?.title ?? legalDocuments.find((candidate) => candidate.id === routeId && candidate.locale === locale)?.title;
  const pageDescription = page?.description ?? legalDocuments.find((candidate) => candidate.id === routeId && candidate.locale === locale)?.description;
  return renderLayout({
    locale,
    routeId,
    title: pageTitle,
    description: pageDescription,
    body,
    assetMap,
    legalDocuments,
  });
}

async function renderFiles(outDir, fsOps) {
  const contract = validateLandingContract();
  const releaseGate = legalReleaseGate({ claims: PUBLIC_CLAIMS, documents: LEGAL_DOCUMENTS });
  const publicClaims = approvedClaims(PUBLIC_CLAIMS);
  const legalDocuments = approvedDocuments(LEGAL_DOCUMENTS);
  const legalRoutes = approvedLegalRoutes(legalDocuments);
  const routes = [...ROUTES, ...legalRoutes];
  await checkLandingSources();
  await checkMedia();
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
    const emitted = await emitHashedBody({ body, sourcePath: source.absolute, outputDir: outDir });
    if (emittedAssets.has(emitted)) throw new Error(`Landing asset filename collision: ${emitted}`);
    emittedAssets.add(emitted);
    const baseName = path.basename(source.relative);
    assetMap[source.relative] = emitted;
    if (!Object.hasOwn(assetMap, baseName)) assetMap[baseName] = emitted;
    assets.push(emitted);
  }
  for (const media of MEDIA_CONTRACT) {
    for (const source of mediaSourcePaths(media)) {
      if (!assetMap[source]) throw new Error(`Landing media contract source was not emitted: ${media.id}:${source}`);
    }
  }
  await fsOps.writeFile(path.join(outDir, marker), 'generated\n');
  const generatedMetaFiles = await writeGeneratedMetaFiles(outDir, fsOps, routes);
  const htmlFiles = [];
  for (const locale of ['tr', 'en']) {
    for (const route of routes) {
      const outputPath = outputPathForRoute(route, locale);
      const absoluteOutputPath = path.join(outDir, outputPath);
      await fsOps.mkdir(path.dirname(absoluteOutputPath), { recursive: true });
      await fsOps.writeFile(absoluteOutputPath, renderRoute({ locale, routeId: route.id, assetMap, legalDocuments, publicClaims }));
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
  return { files: [marker, ...generatedMetaFiles, ...htmlFiles, ...assets], assetMap, releaseGate, contract };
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
    await checkRelease(staging, files);
    await setPublicModes(staging, files, fsOps);
    if (!publish) {
      await fsOps.rm(target, { recursive: true, force: true });
      await fsOps.mkdir(target, { recursive: true });
      for (const file of files) {
        await fsOps.mkdir(path.dirname(path.join(target, file)), { recursive: true });
        await fsOps.writeFile(path.join(target, file), await fsOps.readFile(path.join(staging, file)));
      }
      await setPublicModes(target, files, fsOps);
      await checkRelease(target, files);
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
    await checkRelease(defaultOut, actual);
    return { files: expected, releaseGate: fresh.releaseGate };
  } finally {
    await rm(verifyDir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--verify')) {
    const result = await verifyPublishedLanding();
    if (result.releaseGate.status === 'HOLD') {
      console.log(`LANDING RELEASE: structural verification passed; legal routes remain omitted (${result.releaseGate.missingDocuments.join(', ')})`);
    } else {
      console.log('LANDING RELEASE: GO');
    }
  } else {
    const result = await buildLanding();
    if (result.releaseGate.status === 'HOLD') {
      console.log(`LANDING PREVIEW: legal routes omitted until approved documents are supplied (${result.releaseGate.missingDocuments.join(', ')})`);
    }
  }
}
