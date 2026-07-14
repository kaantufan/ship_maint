import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRelease } from './release-check.mjs';
import { ROUTES } from './config.mjs';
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
import { checkMedia } from './media-check.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const defaultOut = path.join(repoRoot, 'landing_page');
const marker = '.generated-by-neryth-landing';
const defaultFsOps = { chmod, mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile };
const PUBLIC_DIR_MODE = 0o755;
const PUBLIC_FILE_MODE = 0o644;
const publicSourceDir = path.join(repoRoot, 'scripts/landing/public-src');
const forbiddenSourceBasename = /(?:^\.DS_Store$|~$|\.(?:map|zip|backup|bak|old|orig|tmp|swp|log|pem|key)(?:$|\.)|\.tar)/i;

function assertSafeTarget(target) {
  const isRepoAncestor = repoRoot.startsWith(`${target}${path.sep}`);
  if (target === repoRoot || target === path.parse(target).root || isRepoAncestor) {
    throw new Error(`Refusing to publish landing output to unsafe target: ${target}`);
  }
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
    if (forbiddenSourceBasename.test(entry.name)) throw new Error(`Forbidden landing source file: ${relative}`);
    if (entry.isDirectory()) files.push(...await collectSourceFiles(absolute, relative));
    else if (entry.isFile()) files.push({ absolute, relative });
    else throw new Error(`Unsupported landing source entry: ${relative}`);
  }
  return files;
}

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

function outputPathForRoute(route, locale) {
  const relative = locale === 'tr' ? route.tr.replace(/^\//, '') : route.en.replace(/^\//, '');
  return relative.endsWith('/') ? `${relative}index.html` : relative;
}

function renderRoute({ locale, routeId, assetMap, legalDocuments, publicClaims }) {
  const language = locale === 'tr' ? tr : en;
  const page = language.pages[routeId];
  let body;
  if (routeId === 'home') body = renderHome({ copy: language.home, locale, assetMap });
  else if (routeId === 'sectors') {
    body = `<div class="page-shell page-shell--sectors">
      <section class="page-intro container" aria-labelledby="page-title">
        <p class="eyebrow">${escapeHtml(page.eyebrow)}</p>
        <h1 id="page-title">${escapeHtml(page.heading)}</h1>
        <p class="page-intro__lead">${escapeHtml(page.intro)}</p>
      </section>
      ${renderSectorAtlas({ locale })}
    </div>`;
  } else if (routeId === 'product') body = renderProductPage({ page, language, locale });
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

async function renderFiles(outDir, fsOps, sourceDir = publicSourceDir) {
  const releaseGate = legalReleaseGate({ claims: PUBLIC_CLAIMS, documents: LEGAL_DOCUMENTS });
  const publicClaims = approvedClaims(PUBLIC_CLAIMS);
  const legalDocuments = approvedDocuments(LEGAL_DOCUMENTS);
  const legalRoutes = approvedLegalRoutes(legalDocuments);
  const routes = [...ROUTES, ...legalRoutes];
  if (path.resolve(sourceDir) === path.resolve(publicSourceDir)) await checkMedia();
  const assetMap = {};
  const sourceFiles = await collectSourceFiles(sourceDir);
  const assets = [];
  const emittedAssets = new Set();
  const sourceBasenames = new Map();
  for (const source of sourceFiles) {
    const emitted = await emitHashedAsset(source.absolute, outDir);
    if (emittedAssets.has(emitted)) throw new Error(`Landing asset filename collision: ${emitted}`);
    emittedAssets.add(emitted);
    const baseName = path.basename(source.relative);
    const previousSource = sourceBasenames.get(baseName);
    if (previousSource) {
      throw new Error(`Landing asset basename collision: ${baseName} (${previousSource}, ${source.relative})`);
    }
    sourceBasenames.set(baseName, source.relative);
    assetMap[source.relative] = emitted;
    if (!Object.hasOwn(assetMap, baseName)) assetMap[baseName] = emitted;
    assets.push(emitted);
  }
  await fsOps.writeFile(path.join(outDir, marker), 'generated\n');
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
  return { files: [marker, ...htmlFiles, ...assets], assetMap, releaseGate };
}

export async function buildLanding({ outDir = defaultOut, publish = true, fsOps: providedFsOps, sourceDir = publicSourceDir } = {}) {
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
    const { files, assetMap, releaseGate } = await renderFiles(staging, fsOps, sourceDir);
    await checkRelease(staging, files);
    await setPublicModes(staging, files, fsOps);
    if (!publish) {
      await fsOps.mkdir(target, { recursive: true });
      for (const file of files) {
        await fsOps.mkdir(path.dirname(path.join(target, file)), { recursive: true });
        await fsOps.writeFile(path.join(target, file), await fsOps.readFile(path.join(staging, file)));
      }
      await setPublicModes(target, files, fsOps);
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
      console.warn(`LANDING RELEASE: HOLD (${result.releaseGate.missingDocuments.join(', ')})`);
    } else {
      console.log('LANDING RELEASE: GO');
    }
  } else {
    const result = await buildLanding();
    if (result.releaseGate.status === 'HOLD') {
      console.warn(`LANDING PREVIEW: legal claim gate HOLD (${result.releaseGate.missingDocuments.join(', ')})`);
    }
  }
}
