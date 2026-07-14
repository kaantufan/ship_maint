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
