import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync } from 'node:zlib';
import { LEGAL_DOCUMENTS } from './content/claims.mjs';
import { legalReleaseGate } from './claims-check.mjs';
import { loadExperience } from './experience.mjs';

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

// The pinned 3D opening pages (home, sectors, screen document) are budgeted apart, at what the shipped package measured plus 10%.
// Their scripts, styles and fonts do not count towards the totals above, which keep guarding every other page unchanged.
export const EXPERIENCE_BUDGET = Object.freeze({
  firstLoadRaw: 1_298_303, // measured 1_180_275 + 10%, bytes: the largest experience page's HTML plus everything it loads statically (scripts and their static imports, styles, poster)
  jsBrotli: 605_347, // measured 550_315 + 10%: all experience scripts
  cssBrotli: 40_282, // measured 36_620 + 10%: all experience styles
  totalRaw: 8_328_809, // measured 7_571_644 + 10%: every experience file (models and textures load lazily and are counted here)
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

// Measures what a home page really requests: every local asset it references, and
// the subset that is not a lazy-loaded image (the first-viewport cost).
async function homePageWeight(rootDir, files, locale, experience) {
  const home = await readFile(path.join(rootDir, locale, 'index.html'), 'utf8');
  const lazy = new Set();
  const eagerImages = new Set();
  for (const [tag] of home.matchAll(/<img\b[^>]*>/gi)) {
    const source = tag.match(/\bsrc="\/(assets\/[^"?#]+)"/)?.[1];
    if (!source) continue;
    if (/\bloading="lazy"/.test(tag)) lazy.add(source);
    else eagerImages.add(source);
  }
  const referenced = [...new Set([...home.matchAll(/(?:href|src)="\/(assets\/[^"?#]+)"/g)].map((match) => match[1]))].filter((file) => files.includes(file));
  const sizeOf = async (file) => (await stat(path.join(rootDir, file))).size;
  const firstViewport = referenced.filter((file) => !lazy.has(file) || eagerImages.has(file));
  return {
    locale,
    htmlBytes: Buffer.byteLength(home),
    firstViewportBytes: sum(await Promise.all(firstViewport.map(sizeOf))) + Buffer.byteLength(home),
    fullPageBytes: sum(await Promise.all(referenced.map(sizeOf))) + Buffer.byteLength(home),
    eagerImages: await Promise.all([...eagerImages].filter((file) => files.includes(file)).map(async (file) => ({ file, bytes: await sizeOf(file) }))),
    files: firstViewport,
    experience,
  };
}

// The static load of one experience page: its HTML, every file it references, and the static imports of the referenced scripts.
async function staticLoad(rootDir, files, relative) {
  const html = await readFile(path.join(rootDir, relative), 'utf8');
  const seen = new Set();
  const queue = [...html.matchAll(/(?:href|src)="\/([^"?#]+\.(?:js|css|jpg|woff2))"/g)].map((match) => match[1]).filter((file) => files.includes(file));
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!file.endsWith('.js')) continue;
    const code = await readFile(path.join(rootDir, file), 'utf8');
    for (const match of code.matchAll(/(?:\bfrom|\bimport)\s*["']\.\/([^"']+\.js)["']/g)) {
      const next = path.posix.join(path.posix.dirname(file), match[1]);
      if (files.includes(next)) queue.push(next);
    }
  }
  const sizes = await Promise.all([...seen].map(async (file) => (await stat(path.join(rootDir, file))).size));
  return { file: relative, bytes: Buffer.byteLength(html) + sum(sizes) };
}

export async function measureExperience(rootDir, files, pinned) {
  const own = files.filter((file) => pinned.has(file));
  if (own.length === 0) return null;
  const withExt = (ext) => own.filter((file) => file.endsWith(ext));
  const brotliOf = async (list) => sum(await Promise.all(list.map(async (file) => compressedSize(await bytesFor(rootDir, file)))));
  const pages = await Promise.all(own.filter((file) => file.endsWith('/index.html')).map((file) => staticLoad(rootDir, files, file)));
  return {
    firstLoadRaw: Math.max(...pages.map((page) => page.bytes)),
    firstLoadPage: pages.sort((left, right) => right.bytes - left.bytes)[0].file,
    jsBrotli: await brotliOf(withExt('.js')),
    cssBrotli: await brotliOf(withExt('.css')),
    totalRaw: sum(await Promise.all(own.map(async (file) => (await stat(path.join(rootDir, file))).size))),
  };
}

// options.pinned and options.budget are for tests: the experience files and the budget they are measured against.
export async function checkPerformance(rootDir = defaultRoot, { pinned: pinnedOverride, budget: experienceBudget = EXPERIENCE_BUDGET } = {}) {
  const files = await walk(rootDir);
  const pinned = pinnedOverride ?? (await loadExperience()).pins;
  const own = (file) => pinned.has(file);
  const html = files.filter((file) => /\.html$/i.test(file));
  const css = files.filter((file) => /\.css$/i.test(file) && !own(file));
  const js = files.filter((file) => /\.js$/i.test(file) && !own(file));
  const fonts = files.filter((file) => /\.(?:woff2?|otf|ttf)$/i.test(file) && !own(file));
  const htmlSizes = await Promise.all(html.map(async (file) => compressedSize(await bytesFor(rootDir, file))));
  const cssSizes = await Promise.all(css.map(async (file) => compressedSize(await bytesFor(rootDir, file))));
  const jsSizes = await Promise.all(js.map(async (file) => compressedSize(await bytesFor(rootDir, file))));
  const fontRaw = sum(await Promise.all(fonts.map(async (file) => (await stat(path.join(rootDir, file))).size)));
  const homes = await Promise.all(['tr', 'en'].map((locale) => homePageWeight(rootDir, files, locale, own(`${locale}/index.html`))));
  const regularHomes = homes.filter((home) => !home.experience);
  // The opening experience carries no photograph: its home pages load no image at all, so a photograph coming back fails here.
  const experienceImages = homes.filter((home) => home.experience).flatMap((home) => home.eagerImages);
  if (experienceImages.length > 0) throw new Error(`landing performance budget: an experience home page loads an image (${experienceImages.map((image) => image.file).join(', ')})`);
  // The shipped hero is whatever the regular home pages load eagerly. Regular homes with none would pass this gate by measuring nothing, so fail instead.
  const eagerImages = regularHomes.flatMap((home) => home.eagerImages);
  if (regularHomes.length > 0 && eagerImages.length === 0) throw new Error('landing performance budget cannot find any eagerly loaded home image to measure');
  const firstViewport = { bytes: Math.max(0, ...regularHomes.map((home) => home.firstViewportBytes)), files: [...new Set(regularHomes.flatMap((home) => home.files))] };
  const experience = await measureExperience(rootDir, files, pinned);

  const htmlBrotli = Math.max(0, ...htmlSizes);
  const cssBrotli = sum(cssSizes);
  const jsBrotli = sum(jsSizes);
  const heroImageRaw = Math.max(0, ...eagerImages.map((detail) => detail.bytes));
  assertBudget(htmlBrotli <= BUDGET.htmlBrotli, 'HTML Brotli max', htmlBrotli, BUDGET.htmlBrotli);
  assertBudget(cssBrotli <= BUDGET.cssBrotli, 'CSS Brotli total', cssBrotli, BUDGET.cssBrotli);
  assertBudget(jsBrotli <= BUDGET.jsBrotli, 'JS Brotli total', jsBrotli, BUDGET.jsBrotli);
  assertBudget(fontRaw <= BUDGET.fontsRaw, 'font raw total', fontRaw, BUDGET.fontsRaw);
  assertBudget(heroImageRaw <= BUDGET.heroImageRaw, 'hero raw max', heroImageRaw, BUDGET.heroImageRaw);
  assertBudget(firstViewport.bytes <= BUDGET.firstViewportRaw, 'first viewport raw', firstViewport.bytes, BUDGET.firstViewportRaw);

  if (experience) {
    assertBudget(experience.firstLoadRaw <= experienceBudget.firstLoadRaw, `experience first load raw (${experience.firstLoadPage})`, experience.firstLoadRaw, experienceBudget.firstLoadRaw);
    assertBudget(experience.jsBrotli <= experienceBudget.jsBrotli, 'experience JS Brotli total', experience.jsBrotli, experienceBudget.jsBrotli);
    assertBudget(experience.cssBrotli <= experienceBudget.cssBrotli, 'experience CSS Brotli total', experience.cssBrotli, experienceBudget.cssBrotli);
    assertBudget(experience.totalRaw <= experienceBudget.totalRaw, 'experience total raw', experience.totalRaw, experienceBudget.totalRaw);
  }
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
    fullHomePageRaw: Math.max(...homes.map((home) => home.fullPageBytes)),
    homeHtmlRaw: Math.max(...homes.map((home) => home.htmlBytes)),
    heroImages: Object.freeze(eagerImages.map((detail) => `${detail.file} ${detail.bytes}`)),
    experience,
    htmlFiles: html.length,
    assetFiles: files.length,
  });
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await checkPerformance(process.argv[2] ? path.resolve(process.argv[2]) : defaultRoot);
  console.log(`Landing performance: PASS (HTML ${result.htmlBrotli}B, CSS ${result.cssBrotli}B, JS ${result.jsBrotli}B Brotli; first viewport ${result.firstViewportRaw}B raw; eager hero image max ${result.heroImageRaw}B; full home page incl. lazy images ${result.fullHomePageRaw}B raw; home HTML ${result.homeHtmlRaw}B raw)`);
  if (result.experience) console.log(`Landing experience budget: PASS (first load ${result.experience.firstLoadRaw}B raw on ${result.experience.firstLoadPage}, JS ${result.experience.jsBrotli}B and CSS ${result.experience.cssBrotli}B Brotli, ${result.experience.totalRaw}B raw in all)`);
  if (result.status === 'HOLD') console.log(`LANDING QUALITY: legal/media routes remain closed (${result.holds.join('; ')})`);
  else console.log('LANDING QUALITY: GO');
}
