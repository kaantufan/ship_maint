import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildLanding } from './build.mjs';
import { BUDGET, EXPERIENCE_BUDGET, checkPerformance } from './performance-budget.mjs';

test('generated pricing and legal output stays inside transfer budgets with no release hold', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'neryth-landing-budget-'));
  await buildLanding({ outDir: root, publish: false });
  const result = await checkPerformance(root);
  assert.ok(result.htmlBrotli <= BUDGET.htmlBrotli);
  assert.ok(result.cssBrotli <= BUDGET.cssBrotli);
  assert.ok(result.jsBrotli <= BUDGET.jsBrotli);
  assert.ok(result.firstViewportRaw <= BUDGET.firstViewportRaw);
  assert.ok(result.heroImageRaw > 0 && result.heroImageRaw <= BUDGET.heroImageRaw, 'the hero gate must measure the shipped eager image, not nothing');
  assert.ok(result.heroImages.length > 0);
  assert.equal(result.status, 'GO');
  assert.deepEqual(result.holds, []);
});

test('the experience is budgeted apart: each of its four limits fails when the measured size is over it', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'neryth-landing-budget-'));
  await buildLanding({ outDir: root, publish: false });
  assert.equal((await checkPerformance(root)).status, 'GO');
  for (const [key, label] of [['firstLoadRaw', /experience first load raw/], ['jsBrotli', /experience JS Brotli/], ['cssBrotli', /experience CSS Brotli/], ['totalRaw', /experience total raw/]]) {
    await assert.rejects(() => checkPerformance(root, { budget: { ...EXPERIENCE_BUDGET, [key]: EXPERIENCE_BUDGET[key] - 1_000_000 } }), label, key);
  }
});
