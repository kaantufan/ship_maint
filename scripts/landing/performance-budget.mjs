import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync } from 'node:zlib';
import { LEGAL_DOCUMENTS } from './content/claims.mjs';
import { legalReleaseGate } from './claims-check.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const defaultRoot = path.join(projectRoot, 'landing_page');
const mediaManifestPath = path.join(projectRoot, 'scripts/landing/private-media/media-provenance.json');

export const BUDGET = Object.freeze({
  htmlBrotli: 30_000,
  cssBrotli: 35_000,
  jsBrotli: 50_000,
  fontsRaw: 120_000,
  heroImageRaw: 120_000,
  firstViewportRaw: 750_000,
});

async function walk(dir, prefix = '') {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...await walk(path.join(dir, entry.name), relative));
    else if (entry.isFile()) files.push(relative);
  }
  return files;
}

function compressedSize(bytes) {
  return brotliCompressSync(bytes).byteLength;
}

function sum(values) {
  return values.reduce((total, value) => total + value, 0);
}

function assertBudget(condition, label, value, limit) {
  if (!condition) throw new Error(`landing performance budget exceeded: ${label} ${value} > ${limit}`);
}

async function bytesFor(rootDir, relative) {
  return readFile(path.join(rootDir, relative));
}

async function getReleaseHolds() {
  const holds = [];
  const media = JSON.parse(await readFile(mediaManifestPath, 'utf8'));
  const mediaStatus = Array.isArray(media.assets) && media.assets.length > 0 && media.assets.every((asset) => asset.reviewStatus === 'approved')
    ? 'approved'
    : 'missing';
  if (mediaStatus !== 'approved' && mediaStatus !== 'accepted' && mediaStatus !== 'go') {
    holds.push(`media review ${mediaStatus || 'missing'}`);
  }
  const legal = legalReleaseGate({ documents: LEGAL_DOCUMENTS });
  if (legal.status !== 'GO') holds.push(`legal evidence missing (${legal.missingDocuments.join(', ')})`);
  return holds;
}

async function firstViewportBytes(rootDir, files) {
  const home = await readFile(path.join(rootDir, 'tr', 'index.html'), 'utf8');
  const referenced = new Set([...home.matchAll(/(?:href|src)="(\/assets\/[^"?#]+)"/g)].map((match) => match[1].replace(/^\//, '')));
  const critical = [...referenced].filter((file) => !/home-hero-/.test(file));
  const mobileAvif = [...home.matchAll(/\/assets\/home-hero-480\.[a-f0-9]+\.avif/g)][0]?.[0]?.replace(/^\//, '');
  if (mobileAvif) critical.push(mobileAvif);
  const unique = [...new Set(critical)].filter((file) => files.includes(file));
  const details = await Promise.all(unique.map(async (file) => ({ file, bytes: (await stat(path.join(rootDir, file))).size })));
  return { bytes: sum(details.map((detail) => detail.bytes)) + Buffer.byteLength(home), files: details.map((detail) => detail.file) };
}

export async function checkPerformance(rootDir = defaultRoot) {
  const files = await walk(rootDir);
  const html = files.filter((file) => /\.html$/i.test(file));
  const css = files.filter((file) => /\.css$/i.test(file));
  const js = files.filter((file) => /\.js$/i.test(file));
  const fonts = files.filter((file) => /\.(?:woff2?|otf|ttf)$/i.test(file));
  const heroes = files.filter((file) => /(?:^|\/)home-hero-[^/]+\.(?:avif|webp|jpe?g)$/i.test(file));
  const htmlSizes = await Promise.all(html.map(async (file) => compressedSize(await bytesFor(rootDir, file))));
  const cssSizes = await Promise.all(css.map(async (file) => compressedSize(await bytesFor(rootDir, file))));
  const jsSizes = await Promise.all(js.map(async (file) => compressedSize(await bytesFor(rootDir, file))));
  const fontRaw = sum(await Promise.all(fonts.map(async (file) => (await stat(path.join(rootDir, file))).size)));
  const heroRawSizes = await Promise.all(heroes.map(async (file) => ({ file, bytes: (await stat(path.join(rootDir, file))).size })));
  const firstViewport = await firstViewportBytes(rootDir, files);

  const htmlBrotli = Math.max(0, ...htmlSizes);
  const cssBrotli = sum(cssSizes);
  const jsBrotli = sum(jsSizes);
  const heroImageRaw = Math.max(0, ...heroRawSizes.map((detail) => detail.bytes));
  assertBudget(htmlBrotli <= BUDGET.htmlBrotli, 'HTML Brotli max', htmlBrotli, BUDGET.htmlBrotli);
  assertBudget(cssBrotli <= BUDGET.cssBrotli, 'CSS Brotli total', cssBrotli, BUDGET.cssBrotli);
  assertBudget(jsBrotli <= BUDGET.jsBrotli, 'JS Brotli total', jsBrotli, BUDGET.jsBrotli);
  assertBudget(fontRaw <= BUDGET.fontsRaw, 'font raw total', fontRaw, BUDGET.fontsRaw);
  assertBudget(heroImageRaw <= BUDGET.heroImageRaw, 'hero raw max', heroImageRaw, BUDGET.heroImageRaw);
  assertBudget(firstViewport.bytes <= BUDGET.firstViewportRaw, 'first viewport raw', firstViewport.bytes, BUDGET.firstViewportRaw);

  const holds = await getReleaseHolds();
  const result = Object.freeze({
    status: holds.length > 0 ? 'HOLD' : 'GO',
    holds: Object.freeze(holds),
    htmlBrotli,
    cssBrotli,
    jsBrotli,
    fontsRaw: fontRaw,
    heroImageRaw,
    firstViewportRaw: firstViewport.bytes,
    firstViewportFiles: Object.freeze(firstViewport.files),
    htmlFiles: html.length,
    assetFiles: files.length,
  });
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await checkPerformance(process.argv[2] ? path.resolve(process.argv[2]) : defaultRoot);
  console.log(`Landing performance: PASS (HTML ${result.htmlBrotli}B, CSS ${result.cssBrotli}B, JS ${result.jsBrotli}B Brotli; first viewport ${result.firstViewportRaw}B)`);
  if (result.status === 'HOLD') console.log(`LANDING QUALITY: legal/media routes remain closed (${result.holds.join('; ')})`);
  else console.log('LANDING QUALITY: GO');
}
