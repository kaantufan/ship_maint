import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildLanding } from './build.mjs';
import { BUDGET, checkPerformance } from './performance-budget.mjs';

test('generated landing output stays inside transfer budgets and exposes release holds', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'neryth-landing-budget-'));
  await buildLanding({ outDir: root, publish: false });
  const result = await checkPerformance(root);
  assert.ok(result.htmlBrotli <= BUDGET.htmlBrotli);
  assert.ok(result.cssBrotli <= BUDGET.cssBrotli);
  assert.ok(result.jsBrotli <= BUDGET.jsBrotli);
  assert.ok(result.firstViewportRaw <= BUDGET.firstViewportRaw);
  assert.equal(result.status, 'HOLD');
  assert.match(result.holds.join(' '), /media review|legal evidence/);
});
