import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PRIVATE_LEGAL_DOCUMENTS } from './private-legal/documents.mjs';
import { renderLegalReview } from './private-legal/render-review.mjs';
import { checkRelease } from './release-check.mjs';

async function listFiles(root, prefix = '') {
  const files = [];
  for (const entry of await readdir(path.join(root, prefix), { withFileTypes: true })) {
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(root, relative));
    else files.push(relative);
  }
  return files;
}

test('private legal review renders the exact ten bilingual routes outside public output', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'neryth-private-legal-'));
  const result = await renderLegalReview({ outDir: root });
  assert.deepEqual({ documents: result.documents, routes: result.routes }, { documents: 10, routes: 10 });
  const expectedRoutes = [
    'tr/gizlilik/index.html', 'en/privacy/index.html',
    'tr/kullanim-kosullari/index.html', 'en/terms/index.html',
    'tr/cerez-politikasi/index.html', 'en/cookies/index.html',
    'tr/guvenlik/index.html', 'en/security/index.html',
    'tr/dpa/index.html', 'en/dpa/index.html',
  ];
  for (const route of expectedRoutes) {
    const html = await readFile(path.join(root, route), 'utf8');
    assert.equal((html.match(/<h1\b/g) ?? []).length, 1);
    assert.match(html, /noindex,nofollow,noarchive/);
    assert.match(html, /class="legal-table-wrap"/);
  }
});

test('private legal drafts phrase unknown commitments as evidence requests', () => {
  assert.equal(PRIVATE_LEGAL_DOCUMENTS.length, 10);
  for (const document of PRIVATE_LEGAL_DOCUMENTS) {
    assert.equal(document.status, 'review-only-draft');
    assert.ok(document.evidenceRequests.length >= 3);
    for (const request of document.evidenceRequests) assert.match(request.request, /^(?:Kanıt talebi|Evidence request):/);
  }
});

test('private legal renderer refuses public landing destinations and incomplete pairs', async () => {
  for (const unsafe of ['.', '..', '/', 'landing_page/legal-review', 'scripts/landing/public-src/legal-review', 'output/other-review']) {
    await assert.rejects(() => renderLegalReview({ outDir: path.resolve(unsafe) }), /dedicated ignored review root|safe temporary directory/);
  }
  const root = await mkdtemp(path.join(tmpdir(), 'neryth-private-legal-'));
  await assert.rejects(() => renderLegalReview({ outDir: root, documents: PRIVATE_LEGAL_DOCUMENTS.slice(0, 9) }), /exactly ten/);
  const traversal = PRIVATE_LEGAL_DOCUMENTS.map((document, index) => index === 0 ? { ...document, route: '/../../escape/' } : document);
  await assert.rejects(() => renderLegalReview({ outDir: root, documents: traversal }), /route contract/);
});

test('public release scanner rejects an entire rendered private legal review tree', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'neryth-private-legal-'));
  await renderLegalReview({ outDir: root });
  const files = await listFiles(root);
  await assert.rejects(() => checkRelease(root, files), /forbidden content|forbidden private path|forbidden landing dotfile/i);
});
