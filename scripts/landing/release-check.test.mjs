import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkRelease } from './release-check.mjs';

test('release check rejects undeclared files and internal markers', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-release-'));
  await writeFile(path.join(root, 'landing.html'), '<!-- ' + '\x54\x4f\x44\x4f' + ' legal review -->');
  await writeFile(path.join(root, 'backup.zip'), 'x');
  await assert.rejects(() => checkRelease(root, ['landing.html']), /forbidden content|undeclared file/);
});

test('release check accepts a minimal declared self-hosted site', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-release-'));
  await mkdir(path.join(root, 'assets'));
  await writeFile(path.join(root, 'landing.html'), '<!doctype html><link rel="stylesheet" href="/assets/site.abc123.css"><main>Safe</main>');
  await writeFile(path.join(root, 'assets/site.abc123.css'), 'main{display:block}');
  await checkRelease(root, ['landing.html', 'assets/site.abc123.css']);
});

test('release check rejects unknown origins, source maps, and wildcard messaging', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-release-'));
  await mkdir(path.join(root, 'assets'));
  await writeFile(path.join(root, 'landing.html'), '<script>parent.postMessage({ ready: true }, "*")</script><a href="//cdn.example.test/app.js">Open</a>');
  await writeFile(path.join(root, 'assets/site.abc123.css.map'), '{}');
  await assert.rejects(
    () => checkRelease(root, ['landing.html', 'assets/site.abc123.css.map']),
    /forbidden content|forbidden extension|undeclared external origin/,
  );
});

test('release check rejects URL userinfo and nested wildcard postMessage calls', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-release-'));
  await writeFile(
    path.join(root, 'landing.html'),
    '<script>window.parent.postMessage({ ready: nested(call()) }, "*")</script><a href="https://neryth.com@evil.example/x">Open</a>',
  );
  await assert.rejects(
    () => checkRelease(root, ['landing.html']),
    /forbidden content|undeclared external origin/,
  );
});

test('release check rejects archive, backup, and editor suffixes', async () => {
  const suffixes = [
    '.map',
    '.zip',
    '.bak',
    '.backup',
    '.log',
    '.pem',
    '.key',
    '.tar',
    '.tar.gz',
    '.tgz',
    '.7z',
    '.rar',
    '.old',
    '.orig',
    '.tmp',
    '.swp',
    '.DS_Store',
  ];
  for (const suffix of suffixes) {
    const root = await mkdtemp(path.join(tmpdir(), 'landing-release-'));
    const file = `release${suffix}`;
    await writeFile(path.join(root, file), 'safe');
    await assert.rejects(() => checkRelease(root, [file]), /forbidden extension/);
  }
});

test('release check rejects bare and triple-slash unknown origins', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-release-'));
  await writeFile(path.join(root, 'landing.html'), '<a href="//evil/x">Bare</a><a href="///evil.example/x">Triple</a><style>body{background:url(//cdn.example.test/x)}</style>');
  await assert.rejects(() => checkRelease(root, ['landing.html']), /undeclared external origin/);
});

test('release check rejects any postMessage call, including template literals', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-release-'));
  await writeFile(path.join(root, 'landing.html'), '<script>window.parent.postMessage(`ready`)</script>');
  await assert.rejects(() => checkRelease(root, ['landing.html']), /forbidden content/);
});

test('release check accepts the approved site, app, and schema origins', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-release-'));
  await writeFile(
    path.join(root, 'landing.html'),
    '<a href="https://neryth.com/home">Site</a><a href="https://app.neryth.com/login">App</a><script type="application/ld+json">{"@id":"https://schema.org/WebPage"}</script><a href="//app.neryth.com/help">Help</a>',
  );
  await checkRelease(root, ['landing.html']);
});

test('release check ignores comment slashes that are not URL tokens', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-release-'));
  await writeFile(path.join(root, 'landing.html'), '<script>\n// keep this local comment\nconst ready = true;\n</script>');
  await checkRelease(root, ['landing.html']);
});

test('release check rejects legal/security draft markers before publication', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-release-'));
  await writeFile(path.join(root, 'security.html'), '<main>LEGAL DRAFT: pending reviewer approval</main>');
  await assert.rejects(() => checkRelease(root, ['security.html']), /forbidden content/);
});
