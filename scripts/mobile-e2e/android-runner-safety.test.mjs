import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { enableEmbeddedDebugBundle } from './android-build-control.mjs';
import { cleanupAndroidEmulator } from './android-emulator-control.mjs';

const directory = path.dirname(new URL(import.meta.url).pathname);
const repository = path.resolve(directory, '../..');
const read = (relative) => fs.readFileSync(path.join(repository, relative), 'utf8');

function makeIdentity() {
  const nonce = crypto.randomBytes(16).toString('hex');
  const runRoot = `/private/tmp/neryth-mobile-e2e.${nonce}`;
  const avdHome = path.join(runRoot, 'android-avd');
  const avdName = `neryth_e2e_${nonce}_phone`;
  const avdPath = path.join(avdHome, `${avdName}.avd`);
  fs.mkdirSync(avdPath, { recursive: true, mode: 0o700 });
  fs.chmodSync(runRoot, 0o700);
  fs.chmodSync(avdHome, 0o700);
  const marker = { schemaVersion: 1, runNonce: nonce, avdName, avdPath };
  fs.writeFileSync(path.join(avdHome, '.neryth-owned.json'), `${JSON.stringify(marker)}\n`, { mode: 0o600 });
  const identity = {
    schemaVersion: 1,
    runNonce: nonce,
    runRoot,
    sdkRoot: '/opt/homebrew/share/android-commandlinetools',
    adbBinary: '/opt/homebrew/share/android-commandlinetools/platform-tools/adb',
    emulatorBinary: '/opt/homebrew/share/android-commandlinetools/emulator/emulator',
    avdName,
    avdHome,
    avdPath,
    port: 5560,
    serial: 'emulator-5560',
    emulatorPid: null,
    emulatorProcessIdentity: null,
    adbServerOwned: true,
  };
  const identityFile = path.join(runRoot, 'identity.json');
  fs.writeFileSync(identityFile, `${JSON.stringify(identity)}\n`, { mode: 0o600 });
  return { identity, identityFile, runRoot };
}

test('Android cleanup removes only an exact marked AVD and conditionally stops its owned ADB server', (t) => {
  const fixture = makeIdentity();
  t.after(() => fs.rmSync(fixture.runRoot, { recursive: true, force: true }));
  const calls = [];
  const result = cleanupAndroidEmulator(fixture.identityFile, {
    inspectDevice: () => ({ connected: true, avdName: fixture.identity.avdName }),
    removeReverse: () => calls.push('reverse'),
    requestEmulatorKill: () => calls.push('emu-kill'),
    stopProcess: () => calls.push('pid'),
    removeAvdHome: ({ avdHome }) => { calls.push('avd'); fs.rmSync(avdHome, { recursive: true }); },
    listDevices: () => [],
    killAdbServer: () => calls.push('adb-kill'),
  });
  assert.deepEqual(calls, ['reverse', 'emu-kill', 'pid', 'avd', 'adb-kill']);
  assert.equal(result.status, 'DELETED');
  assert.equal(result.adbServer, 'STOPPED');
});

test('Android cleanup refuses mismatched device and marker identities before side effects', (t) => {
  const fixture = makeIdentity();
  t.after(() => fs.rmSync(fixture.runRoot, { recursive: true, force: true }));
  let effects = 0;
  const dependencies = {
    inspectDevice: () => ({ connected: true, avdName: 'gymer_api35' }),
    removeReverse: () => { effects += 1; },
    requestEmulatorKill: () => { effects += 1; },
    stopProcess: () => { effects += 1; },
    removeAvdHome: () => { effects += 1; },
    listDevices: () => [],
    killAdbServer: () => { effects += 1; },
  };
  assert.throws(() => cleanupAndroidEmulator(fixture.identityFile, dependencies), /device identity mismatch/);
  assert.equal(effects, 0);
  assert.equal(fs.existsSync(fixture.identity.avdHome), true);

  const markerPath = path.join(fixture.identity.avdHome, '.neryth-owned.json');
  fs.writeFileSync(markerPath, JSON.stringify({
    schemaVersion: 1,
    runNonce: fixture.identity.runNonce,
    avdName: 'gymer_api35',
    avdPath: fixture.identity.avdPath,
  }));
  assert.throws(() => cleanupAndroidEmulator(fixture.identityFile, dependencies), /ownership marker is invalid/);
  assert.equal(effects, 0);
});

test('Android cleanup preserves an owned ADB server when another device remains', (t) => {
  const fixture = makeIdentity();
  t.after(() => fs.rmSync(fixture.runRoot, { recursive: true, force: true }));
  let adbKilled = false;
  const result = cleanupAndroidEmulator(fixture.identityFile, {
    inspectDevice: () => ({ connected: false }),
    removeReverse: () => {},
    requestEmulatorKill: () => {},
    stopProcess: () => {},
    removeAvdHome: ({ avdHome }) => fs.rmSync(avdHome, { recursive: true }),
    listDevices: () => ['physical-device\tdevice'],
    killAdbServer: () => { adbKilled = true; },
  });
  assert.equal(result.adbServer, 'PRESERVED');
  assert.equal(adbKilled, false);
});

test('Android cleanup is idempotent only after exact device and PID absence are rechecked', (t) => {
  const fixture = makeIdentity();
  t.after(() => fs.rmSync(fixture.runRoot, { recursive: true, force: true }));
  fs.rmSync(fixture.identity.avdHome, { recursive: true });
  const calls = [];
  const result = cleanupAndroidEmulator(fixture.identityFile, {
    inspectDevice: () => ({ connected: false }),
    removeReverse: () => calls.push('reverse'),
    requestEmulatorKill: () => calls.push('emu-kill'),
    stopProcess: () => calls.push('pid-check'),
    removeAvdHome: () => calls.push('avd'),
    listDevices: () => ['gymer-emulator\tdevice'],
    killAdbServer: () => calls.push('adb-kill'),
  });
  assert.deepEqual(calls, ['pid-check']);
  assert.equal(result.status, 'DELETED');
  assert.equal(result.adbServer, 'PRESERVED');
});

test('Android cleanup still removes exact owned resources when emulator console cleanup fails', (t) => {
  const fixture = makeIdentity();
  t.after(() => fs.rmSync(fixture.runRoot, { recursive: true, force: true }));
  let processStopped = false;
  assert.throws(() => cleanupAndroidEmulator(fixture.identityFile, {
    inspectDevice: () => ({ connected: true, avdName: fixture.identity.avdName }),
    removeReverse: () => { throw new Error('reverse failed'); },
    requestEmulatorKill: () => { throw new Error('console failed'); },
    stopProcess: () => { processStopped = true; },
    removeAvdHome: ({ avdHome }) => fs.rmSync(avdHome, { recursive: true }),
    listDevices: () => [],
    killAdbServer: () => {},
  }), /completed with 2 owned-resource error/);
  assert.equal(processStopped, true);
  assert.equal(fs.existsSync(fixture.identity.avdHome), false);
});

test('generated CNG cleanup deletes only a marked ignored mobile/android tree', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-tree-'));
  try {
    fs.mkdirSync(path.join(root, 'mobile/android'), { recursive: true });
    fs.writeFileSync(path.join(root, '.gitignore'), 'mobile/android/\n');
    fs.writeFileSync(path.join(root, 'mobile/android/partial-prebuild'), 'owned');
    execFileSync('git', ['init', '-q'], { cwd: root });
    const marker = path.join(root, 'marker.json');
    fs.writeFileSync(marker, JSON.stringify({
      schemaVersion: 1, runNonce: 'a'.repeat(32), relativePath: 'mobile/android',
    }), { mode: 0o600 });
    const control = path.join(directory, 'generated-android-control.mjs');
    const result = JSON.parse(execFileSync(process.execPath, [
      control, 'cleanup', root, marker,
    ], { encoding: 'utf8' }));
    assert.equal(result.status, 'DELETED');
    assert.equal(fs.existsSync(path.join(root, 'mobile/android')), false);

    fs.mkdirSync(path.join(root, 'mobile/android'), { recursive: true });
    fs.writeFileSync(marker, JSON.stringify({
      schemaVersion: 1, runNonce: 'wrong', relativePath: 'mobile/android',
    }));
    const hostile = spawnSync(process.execPath, [control, 'cleanup', root, marker], { encoding: 'utf8' });
    assert.notEqual(hostile.status, 0);
    assert.equal(fs.existsSync(path.join(root, 'mobile/android')), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('embedded Debug bundle patch is exact, idempotent, and refuses an owned variant policy', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-'));
  try {
    const file = path.join(root, 'build.gradle');
    fs.writeFileSync(file, `plugins { id "com.android.application" }
react {
    // By default, debug is debuggable.
    // debuggableVariants = ["liteDebug", "prodDebug"]
    // debuggableVariants = [] // NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE
}
`);
    assert.equal(enableEmbeddedDebugBundle(file).status, 'PATCHED');
    assert.equal(enableEmbeddedDebugBundle(file).status, 'ALREADY_PATCHED');
    const source = fs.readFileSync(file, 'utf8');
    assert.equal((source.match(/^\s*debuggableVariants\s*=\s*\[\]\s*\/\/ NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE$/gm) ?? []).length, 1);
    assert.equal((source.match(/^\s*debuggableVariants\s*=\s*\[\]/gm) ?? []).length, 1);
    fs.writeFileSync(file, 'react {\n  debuggableVariants = ["debug"]\n}\n');
    assert.throws(() => enableEmbeddedDebugBundle(file), /already owns debuggableVariants/);
    fs.writeFileSync(file, 'debuggableVariants = [] // NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE\nreact {\n}\n');
    assert.throws(() => enableEmbeddedDebugBundle(file), /already owns debuggableVariants/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('embedded Debug bundle scanner ignores lexical decoys but rejects every active owner', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-lexical-'));
  const file = path.join(root, 'build.gradle');
  const marker = 'debuggableVariants = [] // NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE';
  try {
    for (const decoy of [
      `/* ${marker} */`,
      'def doubleQuoted = "escaped \\\" unrelated token"',
      "def singleQuoted = 'escaped \\\' unrelated token'",
      'def tripleDouble = """escaped \\\" and unrelated token"""',
      "def tripleSingle = '''escaped \\\' and unrelated token'''",
      String.raw`def slashy = /brace } and escaped \/ slash/`,
      'def dollarSlashy = $/ brace } and escaped $/ slash /$',
      'def quotedDecoy = "delegate[key] = []"',
      '/* delegate[key] = [] */',
    ]) {
      fs.writeFileSync(file, `${decoy}\nreact {\n}\n`);
      assert.equal(enableEmbeddedDebugBundle(file).status, 'PATCHED', decoy);
    }

    for (const hostile of [
      `def decoy = "${marker}"\nreact {\n}\n`,
      `def decoy = '${marker}'\nreact {\n}\n`,
      `def decoy = """${marker}"""\nreact {\n}\n`,
      `def decoy = '''${marker}'''\nreact {\n}\n`,
      `react {\n  def decoy = /\n    ${marker}\n  /\n}\n`,
      `react {\n  def decoy = $/\n    ${marker}\n  /$\n}\n`,
      "react {\n  this.'debuggableVariants' = []\n}\n",
      `react {\n  ${marker}\n  def hostile = "\${debuggableVariants = ['debug']}"\n}\n`,
    ]) {
      fs.writeFileSync(file, hostile);
      assert.throws(
        () => enableEmbeddedDebugBundle(file),
        /contains the protected ownership token|active dynamic property assignment/,
        hostile,
      );
    }

    fs.writeFileSync(file, `react {\n  /* ${marker} */\n}\n`);
    assert.equal(enableEmbeddedDebugBundle(file).status, 'PATCHED');
    fs.writeFileSync(file, `react {\n  /* ${marker} */\n  ${marker}\n}\n`);
    assert.throws(() => enableEmbeddedDebugBundle(file), /already owns debuggableVariants/);
    for (const hostile of [
      `react {\n  delegate."debuggable\${'Variants'}" = []\n}\n`,
      `react {\n  delegate.'debuggable${'\\u0056'}ariants' = []\n}\n`,
      'react {\n  delegate."anything" = []\n}\n',
      "react {\n  delegate.'anything' = []\n}\n",
      'react {\n  delegate."""anything""" = []\n}\n',
      "react {\n  delegate.'''anything''' = []\n}\n",
      'react {\n  delegate["anything"] = []\n}\n',
      "react {\n  delegate['anything'] = []\n}\n",
      'react {\n  delegate["""anything"""] = []\n}\n',
      "react {\n  delegate['''anything'''] = []\n}\n",
      'react {\n  delegate /* before */ . /* after */ "anything" /* value */ = []\n}\n',
      'react {\n  delegate[ /* before */ "anything" /* after */ ] /* value */ = []\n}\n',
    ]) {
      fs.writeFileSync(file, hostile);
      assert.throws(
        () => enableEmbeddedDebugBundle(file),
        /active dynamic property assignment/,
        hostile,
      );
    }
    for (const hostile of [
      "react {\n  delegate['debuggable' /* x */ + /* y */ 'Variants'] /* z */ = []\n}\n",
      'react {\n  delegate[("debuggable" + "Variants")] = []\n}\n',
      "react {\n  def key = 'debuggable' + 'Variants'\n  delegate[key] = []\n}\n",
      "react {\n  delegate[(('debuggable' + 'Variants'))] += []\n}\n",
      "react['debuggable' + 'Variants'] = []\nreact {\n}\n",
      "react {\n}\nreact[key] += []\n",
      "otherObject[key] = []\nreact {\n}\n",
      "react {\n}\notherObject[('any' + 'key')] **= []\n",
    ]) {
      fs.writeFileSync(file, hostile);
      assert.throws(
        () => enableEmbeddedDebugBundle(file),
        /active bracket property assignment/,
        hostile,
      );
      assert.equal(fs.readFileSync(file, 'utf8'), hostile, 'hostile bracket assignment mutated the file');
    }
    fs.writeFileSync(file, 'react {\n  debuggableVariants += ["debug"]\n}\n');
    assert.throws(() => enableEmbeddedDebugBundle(file), /already owns debuggableVariants/);
    fs.writeFileSync(file, 'react {\n  delegate."anything" += []\n}\n');
    assert.throws(() => enableEmbeddedDebugBundle(file), /active dynamic property assignment/);
    fs.writeFileSync(file, `react {\n  ${marker}\n  debuggableVariants = ["debug"]\n}\n`);
    assert.throws(() => enableEmbeddedDebugBundle(file), /already owns debuggableVariants/);
    fs.writeFileSync(file, `react {\n    ${marker}\n  def first = left / right\n  debuggableVariants = ["debug"]\n  def second = left / right\n}\n`);
    assert.throws(() => enableEmbeddedDebugBundle(file), /unsupported active slash operator/);
    fs.writeFileSync(file, `react {\n  if (true) {\n    ${marker}\n  }\n}\n`);
    assert.throws(() => enableEmbeddedDebugBundle(file), /already owns debuggableVariants/);
    fs.writeFileSync(file, 'react {\n}\nreact {\n}\n');
    assert.throws(() => enableEmbeddedDebugBundle(file), /exactly one active React/);
    fs.writeFileSync(file, `react {\r\n    ${marker}\r\n}\r\n`);
    assert.throws(() => enableEmbeddedDebugBundle(file), /already owns debuggableVariants/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('embedded Debug bundle scanner fails closed on unterminated comments and strings', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-unterminated-'));
  const file = path.join(root, 'build.gradle');
  try {
    for (const fragment of [
      '/* open', '"open', "'open", '"""open', "'''open", 'def x = /open', 'def x = $/open',
    ]) {
      fs.writeFileSync(file, `react {\n}\n${fragment}`);
      assert.throws(
        () => enableEmbeddedDebugBundle(file),
        /unterminated (block comment|.*string)/,
        fragment,
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('embedded Debug bundle scanner allows only the pinned Expo packaging traversal', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-packaging-'));
  const file = path.join(root, 'build.gradle');
  const packagingBlock = [
    '["pickFirsts", "excludes", "merges", "doNotStrip"].each { prop ->',
    "    // Split option: 'foo,bar' -> ['foo', 'bar']",
    '    def options = (findProperty("android.packagingOptions.$prop") ?: "").split(",");',
    '    // Trim all elements in place.',
    '    for (i in 0..<options.size()) options[i] = options[i].trim();',
    '    // `[] - ""` is essentially `[""].filter(Boolean)` removing all empty strings.',
    '    options -= ""',
    '',
    '    if (options.length > 0) {',
    '        println "android.packagingOptions.$prop += $options ($options.length)"',
    "        // Ex: android.packagingOptions.pickFirsts += '**/SCCS/**'",
    '        options.each {',
    '            android.packagingOptions[prop] += it',
    '        }',
    '    }',
    '}',
  ].join('\n');
  try {
    fs.writeFileSync(file, `${packagingBlock}\nreact {\n}\n`);
    assert.equal(enableEmbeddedDebugBundle(file).status, 'PATCHED');
    assert.equal(enableEmbeddedDebugBundle(file).status, 'ALREADY_PATCHED');

    for (const hostile of [
      packagingBlock.replace('options[i].trim()', 'options[i].strip()'),
      packagingBlock.replace('android.packagingOptions[prop] += it', 'other[prop] += it'),
      packagingBlock.replace('        options.each {', '        other[i] = value\n        options.each {'),
      `${packagingBlock}\n${packagingBlock}`,
    ]) {
      const source = `${hostile}\nreact {\n}\n`;
      fs.writeFileSync(file, source);
      assert.throws(
        () => enableEmbeddedDebugBundle(file),
        /active bracket property assignment|multiple active Expo packagingOptions traversals/,
        hostile,
      );
      assert.equal(fs.readFileSync(file, 'utf8'), source, 'packaging traversal drift mutated the file');
    }

    fs.writeFileSync(file, `def decoy = '''\n${packagingBlock}\n'''\nreact {\n}\n`);
    assert.equal(enableEmbeddedDebugBundle(file).status, 'PATCHED');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('pre-AVD cleanup binds ABSENT to the exact run-owned identity path', (t) => {
  const nonce = crypto.randomBytes(16).toString('hex');
  const runRoot = `/private/tmp/neryth-mobile-e2e.${nonce}`;
  const nativeDirectory = path.join(runRoot, 'native');
  fs.mkdirSync(nativeDirectory, { recursive: true, mode: 0o700 });
  fs.chmodSync(runRoot, 0o700);
  fs.chmodSync(nativeDirectory, 0o700);
  t.after(() => fs.rmSync(runRoot, { recursive: true, force: true }));
  const cleanup = cleanupAndroidEmulator(path.join(nativeDirectory, 'android-emulator.json'));
  const port = 5554 + ((Number.parseInt(nonce.slice(0, 8), 16) % 65) * 2);
  assert.deepEqual(cleanup, {
    status: 'ABSENT', runNonce: nonce,
    avdName: `neryth_e2e_${nonce}_phone`, serial: `emulator-${port}`,
    adbServer: 'NOT_STARTED',
  });
  assert.throws(
    () => cleanupAndroidEmulator(path.join(nativeDirectory, 'other.json')),
    /not run-owned/,
  );
});

test('runner statically binds exact Android isolation, build, lifecycle, and no-secret contracts', () => {
  const runner = read('scripts/mobile-e2e/run-android-emulator.sh');
  assert.match(runner, /system-images;android-36;google_apis;arm64-v8a/);
  assert.match(runner, /platforms;android-36/);
  assert.match(runner, /build-tools;36\.0\.0/);
  assert.match(runner, /ndk;27\.1\.12297006/);
  assert.match(runner, /cmake;3\.30\.5/);
  assert.match(runner, /-no-snapshot/);
  assert.match(runner, /-no-audio/);
  assert.match(runner, /-camera-back emulated/);
  assert.match(runner, /-gpu host/);
  assert.match(runner, /export ANDROID_AVD_HOME="\$avd_home"/);
  assert.doesNotMatch(runner, /\.android\/avd|~\/\.android/);
  assert.match(runner, /reverse "tcp:\$NERYTH_MOBILE_E2E_GATEWAY_PORT"/);
  assert.match(runner, /https:\/\/127\.0\.0\.1:\$NERYTH_MOBILE_E2E_GATEWAY_PORT\//);
  assert.match(runner, /maestro --device "\$serial"/);
  assert.match(runner, /EXPO_PUBLIC_NERYTH_ANDROID_E2E_EMBEDDED_DEBUG='NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG'/);
  assert.match(runner, /NERYTH_MOBILE_E2E_ANDROID_BUNDLE_SENTINEL='NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE_BUILD'/);
  assert.match(runner, /android:debuggable=\"true\"/);
  assert.match(runner, /android:debuggable=\"false\"/);
  assert.match(runner, /index\.android\.release\.bundle/);
  assert.match(runner, /android-release-scan\.mjs" create/);
  assert.match(runner, /NerythAabXmlDecoder\.java/);
  assert.match(runner, /neryth-release-boundary\.apk/);
  assert.match(runner, /neryth-release-boundary\.aab/);
  assert.doesNotMatch(runner, /-e\s+[^\n]*PASSWORD|0\.0\.0\.0|<certificates src="user"|writable-system|gymer_api35/);
  assert.match(runner, /NERYTH_DISPOSABLE_ANDROID_CAMERA_HASH_DISCOVERY/);
  assert.match(runner, /camera expectedSanitizedSha256 is still the zero placeholder/);
  assert.match(runner, /camera hash discovery sentinel is forbidden after the fixture hash is pinned/);
  for (const failpoint of [
    'after-android-cng', 'after-android-avd', 'after-android-emulator',
    'after-android-reverse', 'after-android-install', 'after-android-offline',
    'after-android-relaunch', 'after-android-native-attachment',
  ]) assert.match(runner, new RegExp(failpoint));
});
