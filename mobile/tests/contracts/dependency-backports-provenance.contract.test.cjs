const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const mobileRoot = path.resolve(__dirname, '../..');
const sha256 = value => createHash('sha256').update(value).digest('hex');
const provenanceRaw = fs.readFileSync(path.join(mobileRoot, 'patches/dependency-security-provenance.json'));
const provenance = JSON.parse(provenanceRaw.toString('utf8'));
const pins = {
  braces: {
    version: '3.0.3', commit: '28d440b5dd449dbf1fe6f3506cf94ecca4d02660',
    patchSha256: 'f7a794accd8eebe9bf5b144449a8438ed3042a273b294c60ca2b4d15903e915e',
    advisory: 'GHSA-vfj7-8cjw-p6xm',
    files: ['lib/compile.js', 'lib/constants.js', 'lib/expand.js', 'lib/parse.js', 'lib/stringify.js'],
  },
};
function stagePristine(t, record, corrupt = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-dependency-patch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.chmodSync(root, 0o700);
  const moduleRoot = path.join(root, 'node_modules', record.name);
  fs.mkdirSync(moduleRoot, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(root, 'patches'), { mode: 0o700 });
  fs.writeFileSync(path.join(moduleRoot, 'package.json'), JSON.stringify({ name: record.name, version: record.version }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'neryth-dependency-patch-contract', private: true, dependencies: { [record.name]: record.version } }));
  for (const file of record.files) {
    const target = path.join(moduleRoot, file.path);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    const pristine = fs.readFileSync(path.join(mobileRoot, file.fixture));
    assert.equal(sha256(pristine), file.pristineSha256);
    fs.writeFileSync(target, corrupt && file.path === 'lib/constants.js'
      ? pristine.toString('utf8').replace('  MAX_LENGTH: 10000,', '  MAX_LENGTH: 99999,') : pristine);
  }
  fs.copyFileSync(path.join(mobileRoot, record.patch.path), path.join(root, record.patch.path));
  return { root, moduleRoot };
}
function applyPatch(root) {
  return spawnSync(process.execPath, [path.join(mobileRoot, 'node_modules/patch-package/index.js'), '--error-on-fail'], {
    cwd: root, env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' },
    encoding: 'utf8', timeout: 10_000, maxBuffer: 1024 * 1024,
  });
}

test('upstream library backports retain original package identities and unfiltered audit policy', () => {
  assert.equal(sha256(provenanceRaw), '01e83cdba8c61de7488347e0bb47f12cc5380bbc1ce24ec688eaa14ad06d6f21');
  assert.equal(provenance.schemaVersion, 1);
  assert.equal(provenance.owner, 'Neryth mobile platform maintainer (Kaan Tufan)');
  assert.deepEqual(provenance.packages.map(record => record.name), ['braces']);
  assert.deepEqual(fs.readdirSync(path.join(mobileRoot, 'patches')).filter(name => name.startsWith('node-forge+')), []);
  assert.equal(JSON.parse(fs.readFileSync(path.join(mobileRoot, 'package.json'))).scripts.postinstall, 'patch-package --error-on-fail');
  const lock = JSON.parse(fs.readFileSync(path.join(mobileRoot, 'package-lock.json')));
  assert.equal(sha256(fs.readFileSync(path.join(mobileRoot, 'package-lock.json'))), '07ed4e1c4a3bf8760e5f42110297327557a44bddb971c0dbef2b9ce951809974');
  const policy = JSON.parse(fs.readFileSync(path.join(mobileRoot, '../docs/mobile-v1/security/dependency-exceptions.json')));
  assert.deepEqual(policy.exceptions.map(exception => exception.id), ['NERYTH-MOB-DEP-002-DEEPMERGE-NO-FIX', 'NERYTH-MOB-DEP-003-GLOB-ABORT-NO-IN-MAJOR-FIX', 'NERYTH-MOB-DEP-004-MINIMATCH-GLOBPARTS-NO-IN-MAJOR-FIX']);
  for (const record of provenance.packages) {
    const pin = pins[record.name];
    assert.equal(record.version, pin.version);
    assert.equal(record.advisory, pin.advisory);
    assert.equal(record.upstream.commit, pin.commit);
    assert.equal(record.patch.path, `patches/${record.name}+${pin.version}.patch`);
    assert.equal(record.patch.sha256, pin.patchSha256);
    assert.deepEqual(record.files.map(file => file.path), pin.files);
    assert.equal(sha256(fs.readFileSync(path.join(mobileRoot, record.patch.path))), pin.patchSha256);
    assert.equal(sha256(fs.readFileSync(path.join(mobileRoot, record.license.fixture))), record.license.sha256);
    const locked = lock.packages[`node_modules/${record.name}`];
    assert.equal(locked.version, pin.version);
    assert.equal(locked.resolved, record.registry.tarball);
    assert.equal(locked.integrity, record.registry.integrity);
    assert.equal(locked.link, undefined);
    const installed = JSON.parse(fs.readFileSync(path.join(mobileRoot, 'node_modules', record.name, 'package.json')));
    assert.equal(installed.name, record.name);
    assert.equal(installed.version, pin.version);
    for (const file of record.files) {
      assert.equal(sha256(fs.readFileSync(path.join(mobileRoot, 'node_modules', record.name, file.path))), file.patchedSha256);
    }
  }
});

for (const record of provenance.packages) {
  test(`patch-package reconstructs exact ${record.name} upstream library hunks`, t => {
    const staged = stagePristine(t, record);
    const result = applyPatch(staged.root);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    for (const file of record.files) {
      assert.equal(sha256(fs.readFileSync(path.join(staged.moduleRoot, file.path))), file.patchedSha256);
    }
  });
}

test('patch-package rejects a changed brace-expansion prerequisite', t => {
  const staged = stagePristine(t, provenance.packages.find(record => record.name === 'braces'), true);
  const result = applyPatch(staged.root);
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr || result.stdout);
  assert.match(result.stdout + result.stderr, /Failed to apply patch|ERROR/u);
});
