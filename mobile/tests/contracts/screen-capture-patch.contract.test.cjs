const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const mobileRoot = path.resolve(__dirname, '../..');
const modulePath = 'android/src/main/java/expo/modules/screencapture/ScreenCaptureModule.kt';
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

test('patch-package reconstructs the reviewed Kotlin module from the locked upstream source', async () => {
  // This fixture is the unchanged MIT-licensed source from the lockfile-bound
  // expo-screen-capture 57.0.2 npm tarball; no installed or patched bytes seed the test.
  const pristine = fs.readFileSync(path.join(mobileRoot, 'tests/fixtures/expo-screen-capture-57.0.2/ScreenCaptureModule.kt'));
  assert.equal(sha256(pristine), 'eeec42e01668a5cd931c20120ca24d62a7bcb7b9a0253c7d075c23f6bb0bc93e');
  const { ANDROID_PACKAGE_PROVENANCE } = await import(pathToFileURL(
    path.join(mobileRoot, '../scripts/mobile-e2e/evidence-receipt.mjs'),
  ).href);
  const expected = ANDROID_PACKAGE_PROVENANCE.package.installed.find(
    ({ relativePath }) => relativePath === `mobile/node_modules/expo-screen-capture/${modulePath}`,
  );
  assert.ok(expected, 'the reviewed native module must remain in the provenance inventory');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-screen-capture-patch-'));
  try {
    const packageRoot = path.join(root, 'node_modules/expo-screen-capture');
    const moduleFile = path.join(packageRoot, modulePath);
    fs.mkdirSync(path.dirname(moduleFile), { recursive: true });
    fs.mkdirSync(path.join(root, 'patches'));
    fs.writeFileSync(moduleFile, pristine);
    fs.writeFileSync(path.join(packageRoot, 'package.json'), JSON.stringify({
      name: 'expo-screen-capture', version: '57.0.2',
    }));
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
      name: 'neryth-native-patch-regression', private: true,
      dependencies: { 'expo-screen-capture': '57.0.2' },
    }));
    fs.copyFileSync(
      path.join(mobileRoot, 'patches/expo-screen-capture+57.0.2.patch'),
      path.join(root, 'patches/expo-screen-capture+57.0.2.patch'),
    );
    const result = spawnSync(process.execPath, [
      path.join(mobileRoot, 'node_modules/patch-package/index.js'), '--error-on-fail',
    ], { cwd: root, encoding: 'utf8', timeout: 10_000, maxBuffer: 1024 * 1024 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, `patch-package failed: ${result.stdout}\n${result.stderr}`);
    const actual = fs.readFileSync(moduleFile);
    assert.equal(actual.length, expected.bytes);
    assert.equal(sha256(actual), expected.sha256, 'a successful patch command must recreate the reviewed native bytes');
    const source = actual.toString('utf8');
    assert.match(source, /activity\.registerScreenCaptureCallback\(activity\.mainExecutor, callback\)\n      isRegistered = true\n    \} catch \(error: SecurityException\)/);
    assert.match(source, /Log\.w\("ExpoScreenCapture", "Could not register screenshot callback: \$\{error\.message\}"\)\n    \}\n  \}\n\n  private fun unregisterCallback\(\)/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
