import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadExperience } from './experience.mjs';
import { checkRelease } from './release-check.mjs';

const sha = (body) => createHash('sha256').update(body).digest('hex');
const page = (inner = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test</title></head><body>${inner}</body></html>`;
const BUNDLE = 'const f = (u) => fetch(u); console.log(f);\n'; // trips the executable-pattern scan written for hand-authored scripts

async function release(files, pinnedPaths = []) {
  const root = await mkdtemp(path.join(tmpdir(), 'neryth-experience-'));
  const pinned = new Map();
  for (const [file, body] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), body);
    if (pinnedPaths.includes(file)) pinned.set(file, sha(body));
  }
  return { root, pinned, manifest: Object.keys(files) };
}

test('the pinned package loads and matches its manifest', async () => {
  const experience = await loadExperience();
  assert.ok(experience.files.length > 100);
  for (const required of ['tr/index.html', 'en/index.html', 'tr/ekran/index.html', 'tr/sektorler/su/index.html']) assert.ok(experience.pins.has(required), required);
});

test('a pinned script is exempt from the executable scan, an unpinned one is not', async () => {
  const pinnedRun = await release({ 'assets/app.js': BUNDLE }, ['assets/app.js']);
  await checkRelease(pinnedRun.root, pinnedRun.manifest, { pinned: pinnedRun.pinned });
  const unpinnedRun = await release({ 'assets/app.js': BUNDLE });
  await assert.rejects(() => checkRelease(unpinnedRun.root, unpinnedRun.manifest), /unsafe executable code/);
});

test('the exemption does not leak to a second script that the manifest does not pin', async () => {
  const run = await release({ 'assets/app.js': BUNDLE, 'assets/other.js': BUNDLE }, ['assets/app.js']);
  await assert.rejects(() => checkRelease(run.root, run.manifest, { pinned: run.pinned }), /unsafe executable code: assets\/other\.js/);
});

test('a pinned script keeps the origin audit and the pinned digest', async () => {
  const external = await release({ 'assets/app.js': 'const u = "https://evil.example/x";\n' }, ['assets/app.js']);
  await assert.rejects(() => checkRelease(external.root, external.manifest, { pinned: external.pinned }), /undeclared external origin/);
  const changed = await release({ 'assets/app.js': BUNDLE }, ['assets/app.js']);
  changed.pinned.set('assets/app.js', sha('something else'));
  await assert.rejects(() => checkRelease(changed.root, changed.manifest, { pinned: changed.pinned }), /differs from its declared digest/);
});

test('a file the release manifest does not declare, and a pinned file that is missing, are rejected', async () => {
  const run = await release({ 'assets/app.js': 'export default 1;\n' }, ['assets/app.js']);
  await assert.rejects(() => checkRelease(run.root, [], { pinned: run.pinned }), /undeclared file/);
  run.pinned.set('assets/gone.js', sha('x'));
  await assert.rejects(() => checkRelease(run.root, run.manifest, { pinned: run.pinned }), /pinned file is not declared/);
});

test('a static HTML file never carries an iframe, pinned or not (the experience builds its frames with script)', async () => {
  for (const attributes of ['src="/tr/ekran/" title="Screen"', 'src="https://neryth.com/tr/ekran/" title="Screen"', 'src="//evil.example/" title="Screen"', 'srcdoc="x"']) {
    const body = page(`<iframe ${attributes}></iframe>`);
    const pinned = await release({ 'tr/index.html': body }, ['tr/index.html']);
    await assert.rejects(() => checkRelease(pinned.root, pinned.manifest, { pinned: pinned.pinned }), /^Error: forbidden HTML element: tr\/index\.html$/, attributes);
    const unpinned = await release({ 'tr/index.html': body });
    await assert.rejects(() => checkRelease(unpinned.root, unpinned.manifest), /^Error: forbidden HTML element: tr\/index\.html$/, attributes);
  }
});

test('a pinned script is audited for protocol-relative origins: extra slashes, non-ASCII hosts and dotless hosts too', async () => {
  for (const code of ['const u = "//evil.example/x";\n', 'const u = "///evil.example/x";\n', 'const u = "//evïl.example/x";\n', 'const u = "//evil/x";\n', 'const u = \'//evil\';\n', 'const u = `////evil.example`;\n']) {
    const run = await release({ 'assets/app.js': code }, ['assets/app.js']);
    await assert.rejects(() => checkRelease(run.root, run.manifest, { pinned: run.pinned }), /^Error: undeclared external origin: assets\/app\.js$/, code);
  }
  const regexLiteral = await release({ 'assets/app.js': 'const r = /^a\\/\\/b/; const c = 1; // a comment\n' }, ['assets/app.js']);
  await checkRelease(regexLiteral.root, regexLiteral.manifest, { pinned: regexLiteral.pinned });
});

test('only the named library chunks skip the copy rules; every other pinned script passes them', async () => {
  const claim = 'const a = "Works offline";\n';
  const demo = 'const a = "Book a demo";\n';
  const fast = 'const a = "Real-time updates";\n';
  for (const code of [claim, demo, fast, 'const a = "Works offline for up to 7 days";\n']) {
    for (const file of ['assets/index-abc123.js', 'assets/vendor-evil-abc123.js', 'assets/vendor-three.js', 'assets/x/vendor-three-abc123.js']) {
      const run = await release({ [file]: code }, [file]);
      await assert.rejects(() => checkRelease(run.root, run.manifest, { pinned: run.pinned }), /forbidden content|offline claim without/, `${file} ${code}`);
    }
    const library = await release({ 'assets/vendor-three-abc123.js': code, 'assets/vendor-react-Z_9-x.js': code }, ['assets/vendor-three-abc123.js', 'assets/vendor-react-Z_9-x.js']);
    await checkRelease(library.root, library.manifest, { pinned: library.pinned });
  }
  const unpinnedLibrary = await release({ 'assets/vendor-three-abc123.js': claim + BUNDLE });
  await assert.rejects(() => checkRelease(unpinnedLibrary.root, unpinnedLibrary.manifest), /unsafe executable code/);
});

test('an offline claim in a pinned script needs its own 7-day limit and role restriction', async () => {
  const approved = 'const a = "The phone or tablet app keeps recording work without a connection for up to 7 days and sends the records when the connection returns. It applies to roles allowed to do field work.";\n';
  const approvedTr = 'const a = "Telefon veya tablet uygulaması bağlantı olmadan 7 güne kadar iş kaydetmeye devam eder. Saha işi yapma yetkisi olan roller içindir.";\n';
  for (const code of [approved, approvedTr]) {
    const run = await release({ 'assets/app.js': code }, ['assets/app.js']);
    await checkRelease(run.root, run.manifest, { pinned: run.pinned });
  }
  for (const code of ['const a = "even without a connection";\n', 'const a = "bağlantı olmadan 7 güne kadar";\n', 'const a = "up to 7 days offline";\n', 'const a = "Bağlantı yokken de" + "7 güne kadar, Saha işi yapma yetkisi olan roller";\n']) {
    const run = await release({ 'assets/app.js': code }, ['assets/app.js']);
    await assert.rejects(() => checkRelease(run.root, run.manifest, { pinned: run.pinned }), /offline claim without its 7-day limit/, code);
  }
});

test('a pinned Radiance HDR with a bad header is rejected', async () => {
  const bad = Buffer.concat([Buffer.from('#?NOTHDR\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 1\n'), Buffer.alloc(80)]);
  const run = await release({ 'kod-gercek/hdr/sky.hdr': bad }, ['kod-gercek/hdr/sky.hdr']);
  await assert.rejects(() => checkRelease(run.root, run.manifest, { pinned: run.pinned }), /HDR|binary|invalid/i);
});

test('loadExperience rejects a bad manifest, a missing file, a changed file, an extra file and an unsafe path', async () => {
  const make = async (manifestFiles, files) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'neryth-experience-dir-'));
    await mkdir(path.join(dir, 'files'), { recursive: true });
    for (const [name, body] of Object.entries(files)) { await mkdir(path.dirname(path.join(dir, 'files', name)), { recursive: true }); await writeFile(path.join(dir, 'files', name), body); }
    await writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ schema: 1, files: manifestFiles }));
    return dir;
  };
  const entry = (name, body) => ({ path: name, bytes: Buffer.byteLength(body), sha256: sha(body) });
  assert.equal((await loadExperience(await make([entry('a.js', 'x')], { 'a.js': 'x' }))).files.length, 1);
  await assert.rejects(async () => loadExperience(await make([entry('a.js', 'x')], {})), /missing experience file/);
  await assert.rejects(async () => loadExperience(await make([entry('a.js', 'x')], { 'a.js': 'y' })), /differs from its declared digest/);
  await assert.rejects(async () => loadExperience(await make([entry('a.js', 'x')], { 'a.js': 'x', 'b.js': 'z' })), /undeclared experience file: b\.js/);
  await assert.rejects(async () => loadExperience(await make([entry('../a.js', 'x')], { 'a.js': 'x' })), /invalid experience manifest entry/);
  await assert.rejects(async () => loadExperience(await make([entry('.hidden.js', 'x')], { '.hidden.js': 'x' })), /invalid experience manifest entry/);
  await assert.rejects(async () => loadExperience(await make([entry('a.js', 'x'), entry('a.js', 'x')], { 'a.js': 'x' })), /duplicate experience file/);
  await assert.rejects(async () => loadExperience(await make([], {})), /invalid experience manifest/);
});

test('a Radiance HDR is public only when pinned', async () => {
  const hdr = Buffer.concat([Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 1\n'), Buffer.alloc(80)]);
  const pinned = await release({ 'kod-gercek/hdr/sky.hdr': hdr }, ['kod-gercek/hdr/sky.hdr']);
  await checkRelease(pinned.root, pinned.manifest, { pinned: pinned.pinned });
  const unpinned = await release({ 'kod-gercek/hdr/sky.hdr': hdr });
  await assert.rejects(() => checkRelease(unpinned.root, unpinned.manifest), /forbidden extension/);
});
