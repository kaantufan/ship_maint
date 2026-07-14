import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkLandingSources } from './source-check.mjs';

test('landing source audit accepts the approved public inputs', async () => {
  const result = await checkLandingSources();
  assert.ok(result.checked > 10);
});

test('landing source audit rejects executable injection, external runtime, and leak markers', async () => {
  const payloads = [
    '<script>eval("1")</script>',
    '<img src="https://app.neryth.com/tracker.gif">',
    '<a href="javascript:alert(1)">Open</a>',
    '<main>offline sync is audit-ready</main>',
    '<main>/Users/operator/private GPT prompt provenance manifest</main>',
  ];
  for (const [index, payload] of payloads.entries()) {
    const root = await mkdtemp(path.join(tmpdir(), 'neryth-landing-source-audit-'));
    await mkdir(path.join(root, 'public-src'));
    const file = path.join(root, 'public-src', `payload-${index}.html`);
    await writeFile(file, payload);
    await assert.rejects(() => checkLandingSources([file]), /forbidden|inline|unsafe|external runtime|undeclared/i);
  }
});

test('landing source audit fails closed on unknown, secret, and design-source extensions', async () => {
  for (const fileName of [
    '.env', 'secret.env', 'secret.bin', 'hero.tiff', 'hero.bmp', 'hero.psd',
    'secret.sqlite', 'credentials.yml',
  ]) {
    const root = await mkdtemp(path.join(tmpdir(), 'neryth-landing-source-audit-'));
    const file = path.join(root, fileName);
    await writeFile(file, 'TOKEN=unsafe-secret-value');
    await assert.rejects(() => checkLandingSources([file]), /forbidden landing (?:source extension|dotfile)/i);
  }
});

test('landing source audit rejects arbitrary binary files with allowed extensions', async () => {
  for (const fileName of ['secret.jpg', 'secret.webp', 'secret.woff2']) {
    const root = await mkdtemp(path.join(tmpdir(), 'neryth-landing-source-audit-'));
    const file = path.join(root, fileName);
    await writeFile(file, 'OPENAI_API_KEY=unsafe-value');
    await assert.rejects(() => checkLandingSources([file]), /forbidden landing source binary path/i);
  }
});
