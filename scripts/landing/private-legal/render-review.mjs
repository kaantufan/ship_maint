import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { escapeHtml } from '../escape-html.mjs';
import { PRIVATE_LEGAL_DOCUMENTS } from './documents.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const DEFAULT_REVIEW_ROOT = path.join(repoRoot, 'output/landing-legal-review');
const repoReviewRoot = path.join(repoRoot, 'output', 'landing-legal-review');
const tempRoot = path.resolve(tmpdir());
const EXPECTED_ROUTES = Object.freeze([
  Object.freeze({ id: 'privacy', locale: 'tr', route: '/tr/gizlilik/', counterpart: '/en/privacy/' }),
  Object.freeze({ id: 'privacy', locale: 'en', route: '/en/privacy/', counterpart: '/tr/gizlilik/' }),
  Object.freeze({ id: 'terms', locale: 'tr', route: '/tr/kullanim-kosullari/', counterpart: '/en/terms/' }),
  Object.freeze({ id: 'terms', locale: 'en', route: '/en/terms/', counterpart: '/tr/kullanim-kosullari/' }),
  Object.freeze({ id: 'cookies', locale: 'tr', route: '/tr/cerez-politikasi/', counterpart: '/en/cookies/' }),
  Object.freeze({ id: 'cookies', locale: 'en', route: '/en/cookies/', counterpart: '/tr/cerez-politikasi/' }),
  Object.freeze({ id: 'security', locale: 'tr', route: '/tr/guvenlik/', counterpart: '/en/security/' }),
  Object.freeze({ id: 'security', locale: 'en', route: '/en/security/', counterpart: '/tr/guvenlik/' }),
  Object.freeze({ id: 'dpa', locale: 'tr', route: '/tr/dpa/', counterpart: '/en/dpa/' }),
  Object.freeze({ id: 'dpa', locale: 'en', route: '/en/dpa/', counterpart: '/tr/dpa/' }),
]);

const REVIEW_CSS = `:root{font-family:system-ui,sans-serif;color:#1c1914;background:#fbf8f1}*{box-sizing:border-box}body{margin:0}main{width:min(72rem,calc(100% - 2rem));margin:3rem auto 6rem}a{color:#0e6e89}h1{font-size:clamp(2rem,7vw,4.5rem);line-height:1.05}section{margin-block:2.5rem;max-width:54rem}.review-warning{border:2px solid #b26b12;padding:1rem;background:#f4efe3}.legal-table-wrap{overflow-x:auto;margin-block:2rem}table{width:100%;border-collapse:collapse;min-width:44rem}th,td{text-align:left;vertical-align:top;padding:.8rem;border:1px solid #8d8578}@media(max-width:640px){table,thead,tbody,tr,th,td{display:block;min-width:0}thead{position:absolute;inline-size:1px;block-size:1px;overflow:hidden;clip-path:inset(50%)}tr{border:1px solid #8d8578;margin-block:.75rem}td{border:0;border-bottom:1px solid #d8d0c2}td::before{content:attr(data-label);display:block;font-weight:700;margin-bottom:.25rem}}`;

function outputPath(root, route) {
  const relative = route.replace(/^\/+/, '');
  return path.join(root, relative, 'index.html');
}

function assertPrivateOutput(root) {
  const resolved = path.resolve(root);
  const isRepoReview = resolved === repoReviewRoot;
  const isTemporaryReview = resolved.startsWith(`${tempRoot}${path.sep}`)
    && /^(?:neryth-private-legal-|landing-legal-review-)/.test(path.basename(resolved));
  if (!isRepoReview && !isTemporaryReview) {
    throw new Error(`Legal review output must use the dedicated ignored review root or a safe temporary directory: ${resolved}`);
  }
  return resolved;
}

function renderDocument(document) {
  const labels = document.locale === 'tr'
    ? { warning: 'Yalnız özel inceleme içindir. Yayınlamayın.', counterpart: 'İngilizce inceleme metni', topic: 'Konu', request: 'Eksik kanıt' }
    : { warning: 'Private review only. Do not publish.', counterpart: 'Turkish review copy', topic: 'Topic', request: 'Missing evidence' };
  const counterpartHref = `../../../${document.counterpart.replace(/^\/+/, '')}`;
  return `<!doctype html>
<html lang="${escapeHtml(document.locale)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="robots" content="noindex,nofollow,noarchive">
  <link rel="stylesheet" href="../../../review.css">
  <title>${escapeHtml(document.title)}</title>
</head>
<body data-review-only="true">
  <main>
    <p class="review-warning"><strong>${escapeHtml(labels.warning)}</strong></p>
    <a href="${escapeHtml(counterpartHref)}" hreflang="${document.locale === 'tr' ? 'en' : 'tr'}">${escapeHtml(labels.counterpart)}</a>
    <h1>${escapeHtml(document.title)}</h1>
    <p>${escapeHtml(document.summary)}</p>
    ${document.sections.map((section) => `<section><h2>${escapeHtml(section.heading)}</h2><p>${escapeHtml(section.body)}</p></section>`).join('')}
    <div class="legal-table-wrap" role="region" tabindex="0" aria-label="${escapeHtml(labels.request)}">
      <table><thead><tr><th>${escapeHtml(labels.topic)}</th><th>${escapeHtml(labels.request)}</th></tr></thead><tbody>${document.evidenceRequests.map((request) => `<tr><td data-label="${escapeHtml(labels.topic)}">${escapeHtml(request.topic)}</td><td data-label="${escapeHtml(labels.request)}">${escapeHtml(request.request)}</td></tr>`).join('')}</tbody></table>
    </div>
  </main>
</body>
</html>`;
}

function validateDocumentSet(documents) {
  if (!Array.isArray(documents) || documents.length !== 10) throw new Error('Legal review requires exactly ten localized documents');
  const keys = new Set();
  for (const expected of EXPECTED_ROUTES) {
    const document = documents.find((candidate) => candidate.id === expected.id && candidate.locale === expected.locale);
    if (!document) throw new Error(`Missing bilingual legal review pair: ${expected.id}:${expected.locale}`);
    if (document.status !== 'review-only-draft') throw new Error(`Legal review status is invalid: ${document.id}:${document.locale}`);
    const key = `${document.id}:${document.locale}`;
    if (keys.has(key)) throw new Error(`Duplicate legal review document: ${key}`);
    keys.add(key);
    if (document.route !== expected.route || document.counterpart !== expected.counterpart) {
      throw new Error(`Legal review route contract is invalid: ${key}`);
    }
  }
}

export async function validateReviewOutput(root, documents = PRIVATE_LEGAL_DOCUMENTS) {
  validateDocumentSet(documents);
  const outputRoot = assertPrivateOutput(root);
  const css = await readFile(path.join(outputRoot, 'review.css'), 'utf8');
  if (!/@media\(max-width:640px\)/.test(css) || !/td::before/.test(css)) throw new Error('Legal review CSS is missing the mobile stacked-row treatment');
  const routes = new Set();
  for (const document of documents) {
    const html = await readFile(outputPath(outputRoot, document.route), 'utf8');
    if ((html.match(/<h1\b/g) ?? []).length !== 1) throw new Error(`Legal review route must contain one h1: ${document.route}`);
    if (!html.includes('data-review-only="true"') || !html.includes('noindex,nofollow,noarchive')) throw new Error(`Legal review route is missing private markers: ${document.route}`);
    const counterpartHref = `../../../${document.counterpart.replace(/^\/+/, '')}`;
    if (!html.includes('class="legal-table-wrap"') || !html.includes(`href="${counterpartHref}"`)) throw new Error(`Legal review route is missing table or locale pairing: ${document.route}`);
    routes.add(document.route);
  }
  const files = await readdir(outputRoot);
  if (!files.includes('review.css') || !files.includes('.private-legal-review')) throw new Error('Legal review root is missing its private marker');
  return Object.freeze({ documents: documents.length, routes: routes.size, root: outputRoot });
}

export async function renderLegalReview({ outDir = DEFAULT_REVIEW_ROOT, documents = PRIVATE_LEGAL_DOCUMENTS } = {}) {
  validateDocumentSet(documents);
  const outputRoot = assertPrivateOutput(outDir);
  await rm(outputRoot, { recursive: true, force: true });
  await mkdir(outputRoot, { recursive: true });
  await writeFile(path.join(outputRoot, '.private-legal-review'), 'private review output - never publish\n');
  await writeFile(path.join(outputRoot, 'review.css'), REVIEW_CSS);
  for (const document of documents) {
    const file = outputPath(outputRoot, document.route);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, renderDocument(document));
  }
  return validateReviewOutput(outputRoot, documents);
}

function cliOutput() {
  const index = process.argv.indexOf('--out');
  if (index === -1) return DEFAULT_REVIEW_ROOT;
  if (!process.argv[index + 1]) throw new Error('--out requires a path');
  return path.resolve(process.argv[index + 1]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await renderLegalReview({ outDir: cliOutput() });
  console.log(`Landing legal review: PASS (${result.documents} private documents, ${result.routes} routes, ${result.root})`);
}
