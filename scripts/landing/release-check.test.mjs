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
  await assert.rejects(() => checkRelease(root, ['landing.html']), /undeclared external origin|external runtime origin|inline style/);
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
  await mkdir(path.join(root, 'assets'));
  await writeFile(path.join(root, 'landing.html'), '<script src="/assets/app.js"></script>');
  await writeFile(path.join(root, 'assets', 'app.js'), '// keep this local comment\nconst ready = true;\n');
  await checkRelease(root, ['landing.html', 'assets/app.js']);
});

test('release check rejects legal/security draft markers before publication', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-release-'));
  await writeFile(path.join(root, 'security.html'), '<main>LEGAL DRAFT: pending reviewer approval</main>');
  await assert.rejects(() => checkRelease(root, ['security.html']), /forbidden content/);
});

test('release check rejects executable injection and unsafe URL contexts', async () => {
  const payloads = [
    '<script>alert(1)</script>',
    '<script type="module">new Function("return 1")()</script>',
    '<main id="x"></main><script src="/app.js"></script><p>node.innerHTML = payload</p>',
    '<main><a href="javascript:alert(1)">Open</a></main>',
    '<main><img src="data:image/svg+xml,unsafe"></main>',
    '<a href="https://app.neryth.com/login" target="_blank">Open</a>',
    '<main style="color:red">Styled</main>',
    '<form><input name="email"></form>',
    '<iframe src="/tr/"></iframe>',
  ];
  for (const payload of payloads) {
    const root = await mkdtemp(path.join(tmpdir(), 'landing-release-'));
    await writeFile(path.join(root, 'landing.html'), payload);
    await assert.rejects(() => checkRelease(root, ['landing.html']), /inline executable|unsafe executable|unsafe URL|unsafe target|inline style, form, or frame/);
  }
});

test('release check accepts target blank only with both isolation rel values', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-release-'));
  await writeFile(path.join(root, 'landing.html'), '<a href="https://app.neryth.com/login" target="_blank" rel="noopener noreferrer">Open</a>');
  await checkRelease(root, ['landing.html']);
});

test('release check rejects external or downgraded runtime subresources', async () => {
  for (const source of [
    'https://app.neryth.com/app.js',
    'https://neryth.com:4444/app.js',
    'http://neryth.com/app.js',
    '//neryth.com/app.js',
  ]) {
    const root = await mkdtemp(path.join(tmpdir(), 'landing-release-'));
    await writeFile(path.join(root, 'landing.html'), `<script src="${source}"></script>`);
    await assert.rejects(() => checkRelease(root, ['landing.html']), /external runtime|undeclared external origin/);
  }
});

test('release check rejects bilingual banned claims and private provenance leaks', async () => {
  const payloads = [
    'Full offline sync and audit-ready reporting.',
    'Never hallucinates and supports automatic technician assignment.',
    'Tam çevrimdışı eşitleme ve denetime hazır raporlama.',
    'Asla uydurmaz ve otomatik teknisyen atama yapar.',
    'TLS 1.3 AES-256 KMS EU-only Frankfurt 24/7 72-hour SOC ISO',
    'Neryth Yazılım A.Ş.',
    '/Users/operator/private GPT prompt provenance manifest',
    'OPENAI_API_KEY=unsafe-value',
  ];
  for (const payload of payloads) {
    const root = await mkdtemp(path.join(tmpdir(), 'landing-release-'));
    await writeFile(path.join(root, 'landing.html'), `<main>${payload}</main>`);
    await assert.rejects(() => checkRelease(root, ['landing.html']), /forbidden content/);
  }
});

test('release check rejects private review trees, masters, and unapproved PNG files', async () => {
  for (const file of ['private-legal/review.html', 'masters/home-hero.jpg', 'media/home-hero.png']) {
    const root = await mkdtemp(path.join(tmpdir(), 'landing-release-'));
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), 'safe');
    await assert.rejects(() => checkRelease(root, [file]), /forbidden private path|forbidden public PNG/);
  }
});
