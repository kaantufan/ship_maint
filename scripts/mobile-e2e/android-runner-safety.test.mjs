import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import { enableEmbeddedDebugBundle } from './android-build-control.mjs';
import { cleanupAndroidEmulator } from './android-emulator-control.mjs';

const directory = path.dirname(new URL(import.meta.url).pathname);
const repository = path.resolve(directory, '../..');
const read = (relative) => fs.readFileSync(path.join(repository, relative), 'utf8');
const EXPO_57_BUILD_GRADLE_GZIP_BASE64 = [
  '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',
  '7yzX5aP3QXNuYeq2oPVZuO4D/wXokrUOACAAAA==',
].join('');

function expo57BuildGradleFixture() {
  return zlib.gunzipSync(Buffer.from(EXPO_57_BUILD_GRADLE_GZIP_BASE64, 'base64'));
}

function atomicTempNames(root) {
  return fs.readdirSync(root).filter((name) => name.startsWith('.build.gradle.neryth-e2e-'));
}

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

test('embedded Debug bundle accepts only the pinned Expo 57 template and is byte-idempotent', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-pinned-'));
  const file = path.join(root, 'build.gradle');
  try {
    const original = expo57BuildGradleFixture();
    assert.equal(original.length, 8192);
    assert.equal(
      crypto.createHash('sha256').update(original).digest('hex'),
      'a110a28b5fde94f5a971c5cf7bb8d10dabe80f0b909b1e6888e955f8e29ddbe4',
    );
    assert.equal(original.indexOf(Buffer.from('react {')), 379);
    assert.equal(original.indexOf(Buffer.from('react {'), 380), -1);

    fs.writeFileSync(file, original);
    assert.equal(enableEmbeddedDebugBundle(file).status, 'PATCHED');
    const patched = fs.readFileSync(file);
    assert.equal(patched.length, 8265);
    assert.equal(
      crypto.createHash('sha256').update(patched).digest('hex'),
      '507b02cfe39324d99194ec4f1b2bff767419300d220857c6928c2b3e7688e136',
    );
    assert.equal(
      patched.indexOf(Buffer.from('debuggableVariants = [] // NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE')),
      391,
    );

    assert.equal(enableEmbeddedDebugBundle(file).status, 'ALREADY_PATCHED');
    assert.deepEqual(fs.readFileSync(file), patched);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('embedded Debug bundle rejects every template drift without mutation', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-drift-'));
  const file = path.join(root, 'build.gradle');
  try {
    const original = expo57BuildGradleFixture();
    const patched = Buffer.concat([
      original.subarray(0, 386),
      Buffer.from('\n    debuggableVariants = [] // NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE'),
      original.subarray(386),
    ]);
    assert.equal(
      crypto.createHash('sha256').update(patched).digest('hex'),
      '507b02cfe39324d99194ec4f1b2bff767419300d220857c6928c2b3e7688e136',
    );

    const wrongHash = Buffer.from(original);
    wrongHash[100] ^= 1;
    const nearMatch = Buffer.from(patched);
    nearMatch[391 + 'debuggableVariants'.length - 1] ^= 1;
    const duplicateReact = Buffer.from(original);
    Buffer.from('react {').copy(duplicateReact, 1000);
    const foreignOwner = Buffer.from(original);
    Buffer.from('debuggableVariants = [').copy(foreignOwner, 1200);
    const crlf = Buffer.from(original.toString('utf8').replaceAll('\n', '\r\n'));

    for (const hostile of [wrongHash, nearMatch, duplicateReact, foreignOwner, crlf]) {
      fs.writeFileSync(file, hostile);
      const before = fs.readFileSync(file);
      assert.throws(
        () => enableEmbeddedDebugBundle(file),
        /unsafe or has an unexpected size|digest does not match the pinned Expo 57 template/,
      );
      assert.deepEqual(fs.readFileSync(file), before, 'template drift mutated the file');
    }

    const symlinkRoot = path.join(root, 'symlink-root');
    fs.mkdirSync(symlinkRoot);
    const symlink = path.join(symlinkRoot, 'build.gradle');
    fs.symlinkSync(file, symlink);
    assert.throws(() => enableEmbeddedDebugBundle(symlink), /unsafe/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('embedded Debug bundle completes bounded partial writes before atomic commit', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-partial-ok-'));
  const file = path.join(root, 'build.gradle');
  fs.writeFileSync(file, expo57BuildGradleFixture());
  const originalWrite = fs.writeSync.bind(fs);
  t.mock.method(fs, 'writeSync', (fd, buffer, offset, length, position) => (
    originalWrite(fd, buffer, offset, Math.min(length, 37), position)
  ));
  try {
    assert.equal(enableEmbeddedDebugBundle(file).status, 'PATCHED');
    assert.equal(
      crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
      '507b02cfe39324d99194ec4f1b2bff767419300d220857c6928c2b3e7688e136',
    );
    assert.deepEqual(atomicTempNames(root), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('embedded Debug bundle keeps the original intact after a partial-write failure', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-partial-fail-'));
  const file = path.join(root, 'build.gradle');
  const original = expo57BuildGradleFixture();
  fs.writeFileSync(file, original);
  const originalWrite = fs.writeSync.bind(fs);
  let writes = 0;
  t.mock.method(fs, 'writeSync', (fd, buffer, offset, length, position) => {
    writes += 1;
    if (writes === 1) return originalWrite(fd, buffer, offset, Math.min(length, 41), position);
    const error = new Error('injected partial write failure');
    error.code = 'EIO';
    throw error;
  });
  try {
    assert.throws(() => enableEmbeddedDebugBundle(file), /injected partial write failure/);
    assert.deepEqual(fs.readFileSync(file), original);
    assert.deepEqual(atomicTempNames(root), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('embedded Debug bundle rejects a commit-time symlink swap without touching its victim', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-symlink-swap-'));
  const victimRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-victim-'));
  const file = path.join(root, 'build.gradle');
  const parked = path.join(root, 'original.gradle');
  const victim = path.join(victimRoot, 'victim.txt');
  const original = expo57BuildGradleFixture();
  const victimBytes = Buffer.from('victim-must-not-change');
  fs.writeFileSync(file, original);
  fs.writeFileSync(victim, victimBytes);
  const originalLstat = fs.lstatSync.bind(fs);
  let targetChecks = 0;
  t.mock.method(fs, 'lstatSync', (candidate, ...args) => {
    if (candidate === file) {
      targetChecks += 1;
      if (targetChecks === 2) {
        fs.renameSync(file, parked);
        fs.symlinkSync(victim, file);
      }
    }
    return originalLstat(candidate, ...args);
  });
  try {
    assert.throws(() => enableEmbeddedDebugBundle(file), /file is unsafe/);
    assert.deepEqual(fs.readFileSync(victim), victimBytes);
    assert.deepEqual(fs.readFileSync(parked), original);
    assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
    assert.deepEqual(atomicTempNames(root), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(victimRoot, { recursive: true, force: true });
  }
});

test('embedded Debug bundle rejects a commit-time inode replacement', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-inode-swap-'));
  const file = path.join(root, 'build.gradle');
  const parked = path.join(root, 'original.gradle');
  const original = expo57BuildGradleFixture();
  fs.writeFileSync(file, original);
  const originalLstat = fs.lstatSync.bind(fs);
  let targetChecks = 0;
  t.mock.method(fs, 'lstatSync', (candidate, ...args) => {
    if (candidate === file) {
      targetChecks += 1;
      if (targetChecks === 2) {
        fs.renameSync(file, parked);
        fs.writeFileSync(file, original, { mode: 0o644 });
      }
    }
    return originalLstat(candidate, ...args);
  });
  try {
    assert.throws(() => enableEmbeddedDebugBundle(file), /file identity changed/);
    assert.deepEqual(fs.readFileSync(file), original);
    assert.deepEqual(fs.readFileSync(parked), original);
    assert.deepEqual(atomicTempNames(root), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('embedded Debug bundle rejects parent identity drift and cleans its bound temp', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-parent-swap-'));
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-other-parent-'));
  const file = path.join(root, 'build.gradle');
  const original = expo57BuildGradleFixture();
  fs.writeFileSync(file, original);
  const originalLstat = fs.lstatSync.bind(fs);
  let parentChecks = 0;
  t.mock.method(fs, 'lstatSync', (candidate, ...args) => {
    if (candidate === root) {
      parentChecks += 1;
      if (parentChecks === 2) return originalLstat(other, ...args);
    }
    return originalLstat(candidate, ...args);
  });
  try {
    assert.throws(() => enableEmbeddedDebugBundle(file), /directory identity changed/);
    assert.deepEqual(fs.readFileSync(file), original);
    assert.deepEqual(atomicTempNames(root), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
});

test('embedded Debug bundle cleans its temp when atomic rename fails', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-rename-fail-'));
  const file = path.join(root, 'build.gradle');
  const original = expo57BuildGradleFixture();
  fs.writeFileSync(file, original);
  const originalRename = fs.renameSync.bind(fs);
  t.mock.method(fs, 'renameSync', (source, destination) => {
    if (path.basename(source).startsWith('.build.gradle.neryth-e2e-')) {
      const error = new Error('injected atomic rename failure');
      error.code = 'EIO';
      throw error;
    }
    return originalRename(source, destination);
  });
  try {
    assert.throws(() => enableEmbeddedDebugBundle(file), /injected atomic rename failure/);
    assert.deepEqual(fs.readFileSync(file), original);
    assert.deepEqual(atomicTempNames(root), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('embedded Debug bundle bounds temp collisions without deleting the collision', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-temp-collision-'));
  const file = path.join(root, 'build.gradle');
  const original = expo57BuildGradleFixture();
  const nonce = Buffer.alloc(16, 0xa5);
  const collision = path.join(root, `.build.gradle.neryth-e2e-${nonce.toString('hex')}.tmp`);
  const collisionBytes = Buffer.from('preexisting-collision');
  fs.writeFileSync(file, original);
  fs.writeFileSync(collision, collisionBytes, { mode: 0o600 });
  t.mock.method(crypto, 'randomBytes', () => Buffer.from(nonce));
  try {
    assert.throws(
      () => enableEmbeddedDebugBundle(file),
      /could not allocate a unique bounded temporary file/,
    );
    assert.deepEqual(fs.readFileSync(file), original);
    assert.deepEqual(fs.readFileSync(collision), collisionBytes);
    assert.deepEqual(atomicTempNames(root), [path.basename(collision)]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('embedded Debug bundle restores original bytes when parent fsync fails after rename', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-dir-fsync-'));
  const file = path.join(root, 'build.gradle');
  const original = expo57BuildGradleFixture();
  fs.writeFileSync(file, original);
  const originalFsync = fs.fsyncSync.bind(fs);
  let syncCalls = 0;
  t.mock.method(fs, 'fsyncSync', (fd) => {
    syncCalls += 1;
    if (syncCalls === 2) {
      const error = new Error('injected parent fsync failure');
      error.code = 'EIO';
      throw error;
    }
    return originalFsync(fd);
  });
  try {
    assert.throws(
      () => enableEmbeddedDebugBundle(file),
      /atomic commit failed; original bytes were restored/,
    );
    assert.equal(syncCalls, 4);
    assert.deepEqual(fs.readFileSync(file), original);
    assert.deepEqual(atomicTempNames(root), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('embedded Debug bundle ALREADY path performs no write, temp, rename, or fsync', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-already-readonly-'));
  const file = path.join(root, 'build.gradle');
  fs.writeFileSync(file, expo57BuildGradleFixture());
  assert.equal(enableEmbeddedDebugBundle(file).status, 'PATCHED');
  const patched = fs.readFileSync(file);
  const unexpectedMutation = () => {
    throw new Error('ALREADY attempted a mutation');
  };
  t.mock.method(fs, 'writeSync', unexpectedMutation);
  t.mock.method(fs, 'renameSync', unexpectedMutation);
  t.mock.method(fs, 'fsyncSync', unexpectedMutation);
  t.mock.method(crypto, 'randomBytes', unexpectedMutation);
  try {
    assert.equal(enableEmbeddedDebugBundle(file).status, 'ALREADY_PATCHED');
    assert.deepEqual(fs.readFileSync(file), patched);
    assert.deepEqual(atomicTempNames(root), []);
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
