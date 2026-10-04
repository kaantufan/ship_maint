const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const mobileRoot = path.resolve(__dirname, '../..');
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

test('patch-package 8 reconstructs standard-range iOS view-shot from pinned pre-remediation 5.1.0 source', (t) => {
  // The MIT fixture is pinned from the installed, pre-remediation 5.1.0 module.
  // Independent upstream tarball provenance is not claimed by this local contract.
  const pristine = fs.readFileSync(path.join(mobileRoot, 'tests/fixtures/react-native-view-shot-5.1.0/RNViewShot.mm'));
  assert.equal(sha256(pristine), '94109a3236d8d39ad1573af9a4885b28f2389e2148ca923a5d5d6d44870932ff');
  assert.equal(JSON.parse(fs.readFileSync(path.join(mobileRoot, 'package.json'))).dependencies['react-native-view-shot'], '5.1.0');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-view-shot-patch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.chmodSync(root, 0o700);
  const modulePath = path.join(root, 'node_modules/react-native-view-shot/ios/RNViewShot.mm');
  fs.mkdirSync(path.dirname(modulePath), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(root, 'patches'), { mode: 0o700 });
  fs.writeFileSync(modulePath, pristine, { mode: 0o600 });
  fs.writeFileSync(path.join(root, 'node_modules/react-native-view-shot/package.json'), JSON.stringify({ name: 'react-native-view-shot', version: '5.1.0' }), { mode: 0o600 });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'neryth-view-shot-patch-regression', private: true, dependencies: { 'react-native-view-shot': '5.1.0' } }), { mode: 0o600 });
  fs.copyFileSync(path.join(mobileRoot, 'patches/react-native-view-shot+5.1.0.patch'), path.join(root, 'patches/react-native-view-shot+5.1.0.patch'));
  const result = spawnSync(process.execPath, [path.join(mobileRoot, 'node_modules/patch-package/index.js'), '--error-on-fail'], {
    cwd: root, env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' }, encoding: 'utf8', timeout: 10_000, maxBuffer: 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, 'closed patch-package apply failure');
  const actual = fs.readFileSync(modulePath);
  assert.equal(actual.length, 7890);
  assert.equal(sha256(actual), '66689778ddc106deb50247ed90f3eeeb339d5fd62433df9839741559b75db541');
});
