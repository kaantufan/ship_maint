import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import {
  acquireAndroidBuildRunLock,
  bindAndroidBuildTarget,
  enableEmbeddedDebugBundle as enableEmbeddedDebugBundleWithLock,
  releaseAndroidBuildRunLock,
} from './android-build-control.mjs';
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

const buildLockContexts = new Map();

function enableEmbeddedDebugBundle(file) {
  return enableEmbeddedDebugBundleWithLock(file, buildLockContexts.get(file));
}

function makeAndroidBuildHarness(label) {
  const repository = fs.mkdtempSync(path.join('/private/tmp', `neryth-android-${label}-repository-`));
  const nonce = crypto.randomBytes(16).toString('hex');
  const runRoot = `/private/tmp/neryth-mobile-e2e.${nonce}`;
  const root = path.join(repository, 'mobile/android/app');
  const file = path.join(root, 'build.gradle');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(path.join(runRoot, 'native'), { recursive: true, mode: 0o700 });
  fs.chmodSync(runRoot, 0o700);
  fs.chmodSync(path.join(runRoot, 'native'), 0o700);
  fs.writeFileSync(file, expo57BuildGradleFixture(), { mode: 0o644 });
  const context = {
    repositoryRoot: repository,
    runRoot,
    runNonce: nonce,
    ownerPid: process.pid,
    sourceCommit: 'b'.repeat(40),
  };
  const bind = () => {
    acquireAndroidBuildRunLock(context);
    bindAndroidBuildTarget(context, file);
    buildLockContexts.set(file, context);
  };
  const rebind = () => {
    releaseAndroidBuildRunLock(context);
    bind();
  };
  const cleanup = () => {
    buildLockContexts.delete(file);
    try {
      releaseAndroidBuildRunLock(context);
    } catch {
      // Hostile lock tests may intentionally leave an invalid lock; owned roots
      // are removed below without touching any external path.
    }
    fs.rmSync(repository, { recursive: true, force: true });
    fs.rmSync(runRoot, { recursive: true, force: true });
  };
  bind();
  return { repository, runRoot, root, file, context, rebind, cleanup };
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

test('Android build control requires both exclusive locks and rejects a concurrent second run', () => {
  const harness = makeAndroidBuildHarness('exclusive-lock');
  const secondNonce = crypto.randomBytes(16).toString('hex');
  const secondRunRoot = `/private/tmp/neryth-mobile-e2e.${secondNonce}`;
  fs.mkdirSync(path.join(secondRunRoot, 'native'), { recursive: true, mode: 0o700 });
  fs.chmodSync(secondRunRoot, 0o700);
  fs.chmodSync(path.join(secondRunRoot, 'native'), 0o700);
  const secondContext = {
    ...harness.context,
    runRoot: secondRunRoot,
    runNonce: secondNonce,
  };
  try {
    assert.throws(
      () => enableEmbeddedDebugBundleWithLock(harness.file, undefined),
      /lock context is invalid/,
    );
    assert.throws(() => acquireAndroidBuildRunLock(harness.context), /EEXIST/);
    assert.throws(() => acquireAndroidBuildRunLock(secondContext), /EEXIST/);
    assert.equal(
      fs.existsSync(path.join(secondRunRoot, 'native/android-build-control.lock')),
      false,
      'losing concurrent run retained a native lock',
    );
    for (const lock of [
      path.join(harness.repository, 'mobile/.neryth-android-e2e.lock'),
      path.join(harness.runRoot, 'native/android-build-control.lock'),
      path.join(harness.runRoot, 'native/android-build-target.json'),
    ]) {
      const stat = fs.lstatSync(lock);
      assert.equal(stat.isSymbolicLink(), false);
      assert.equal(stat.mode & 0o777, 0o600);
    }
  } finally {
    harness.cleanup();
    fs.rmSync(secondRunRoot, { recursive: true, force: true });
  }
});

test('Android build control rejects PID, start-token, source, nonce, worktree and mode drift', () => {
  const cases = [
    {
      label: 'pid',
      mutate: (harness) => ({ ...harness.context, ownerPid: process.ppid }),
    },
    {
      label: 'source',
      mutate: (harness) => ({ ...harness.context, sourceCommit: 'c'.repeat(40) }),
    },
    {
      label: 'nonce',
      mutate: (harness) => ({ ...harness.context, runNonce: 'd'.repeat(32) }),
    },
  ];
  for (const scenario of cases) {
    const harness = makeAndroidBuildHarness(`lock-${scenario.label}`);
    try {
      assert.throws(
        () => enableEmbeddedDebugBundleWithLock(harness.file, scenario.mutate(harness)),
        /lock paths are not exact|lock owner process|exclusive run lock is invalid or stale/,
        scenario.label,
      );
    } finally {
      harness.cleanup();
    }
  }

  for (const scenario of ['start-token', 'worktree', 'mode']) {
    const harness = makeAndroidBuildHarness(`lock-${scenario}`);
    const repositoryLock = path.join(harness.repository, 'mobile/.neryth-android-e2e.lock');
    try {
      if (scenario === 'mode') {
        fs.chmodSync(repositoryLock, 0o644);
      } else {
        const value = JSON.parse(fs.readFileSync(repositoryLock, 'utf8'));
        if (scenario === 'start-token') value.ownerStartToken = '0'.repeat(64);
        else value.repositoryIdentity.ino = String(BigInt(value.repositoryIdentity.ino) + 1n);
        fs.writeFileSync(repositoryLock, `${JSON.stringify(value)}\n`, { mode: 0o600 });
        fs.chmodSync(repositoryLock, 0o600);
      }
      assert.throws(
        () => enableEmbeddedDebugBundle(harness.file),
        /lock file is unsafe|exclusive run lock is invalid or stale/,
        scenario,
      );
    } finally {
      harness.cleanup();
    }
  }
});

test('Android build control refuses symlink and mismatched lock cleanup', () => {
  const symlinkHarness = makeAndroidBuildHarness('lock-symlink');
  const symlinkLock = path.join(symlinkHarness.repository, 'mobile/.neryth-android-e2e.lock');
  const parkedLock = `${symlinkLock}.parked`;
  try {
    fs.renameSync(symlinkLock, parkedLock);
    fs.symlinkSync(parkedLock, symlinkLock);
    assert.throws(() => enableEmbeddedDebugBundle(symlinkHarness.file), /lock file is unsafe/);
  } finally {
    symlinkHarness.cleanup();
  }

  const mismatchHarness = makeAndroidBuildHarness('lock-cleanup-mismatch');
  const repositoryLock = path.join(mismatchHarness.repository, 'mobile/.neryth-android-e2e.lock');
  const nativeLock = path.join(mismatchHarness.runRoot, 'native/android-build-control.lock');
  const binding = path.join(mismatchHarness.runRoot, 'native/android-build-target.json');
  try {
    const value = JSON.parse(fs.readFileSync(repositoryLock, 'utf8'));
    value.sourceCommit = 'e'.repeat(40);
    fs.writeFileSync(repositoryLock, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    fs.chmodSync(repositoryLock, 0o600);
    assert.throws(() => releaseAndroidBuildRunLock(mismatchHarness.context), /invalid or stale/);
    assert.equal(fs.existsSync(repositoryLock), true);
    assert.equal(fs.existsSync(nativeLock), true);
    assert.equal(fs.existsSync(binding), true);
  } finally {
    mismatchHarness.cleanup();
  }
});

test('Android build control cleanup failure preserves every still-bound lock', (t) => {
  const harness = makeAndroidBuildHarness('lock-cleanup-failure');
  const repositoryLock = path.join(harness.repository, 'mobile/.neryth-android-e2e.lock');
  const nativeLock = path.join(harness.runRoot, 'native/android-build-control.lock');
  const binding = path.join(harness.runRoot, 'native/android-build-target.json');
  const originalUnlink = fs.unlinkSync.bind(fs);
  t.mock.method(fs, 'unlinkSync', (candidate) => {
    if (candidate === binding) {
      const error = new Error('injected exact binding cleanup failure');
      error.code = 'EIO';
      throw error;
    }
    return originalUnlink(candidate);
  });
  try {
    assert.throws(
      () => releaseAndroidBuildRunLock(harness.context),
      /injected exact binding cleanup failure/,
    );
    for (const file of [repositoryLock, nativeLock, binding]) {
      assert.equal(fs.existsSync(file), true, `${path.basename(file)} was partially removed`);
    }
  } finally {
    harness.cleanup();
  }
});

test('Android build control removes only its exact partial lock acquisition files', (t) => {
  const harness = makeAndroidBuildHarness('lock-partial-acquire');
  releaseAndroidBuildRunLock(harness.context);
  const repositoryLock = path.join(harness.repository, 'mobile/.neryth-android-e2e.lock');
  const nativeLock = path.join(harness.runRoot, 'native/android-build-control.lock');
  const originalWrite = fs.writeSync.bind(fs);
  let writeCalls = 0;
  t.mock.method(fs, 'writeSync', (fd, buffer, offset, length, position) => {
    writeCalls += 1;
    if (writeCalls === 2) {
      const error = new Error('injected repository lock write failure');
      error.code = 'EIO';
      throw error;
    }
    return originalWrite(fd, buffer, offset, length, position);
  });
  try {
    assert.throws(
      () => acquireAndroidBuildRunLock(harness.context),
      /injected repository lock write failure/,
    );
    assert.equal(fs.existsSync(repositoryLock), false);
    assert.equal(fs.existsSync(nativeLock), false);
  } finally {
    harness.cleanup();
  }
});

test('Android build control removes an exact lock after a recovered close error', (t) => {
  const harness = makeAndroidBuildHarness('lock-close-acquire');
  releaseAndroidBuildRunLock(harness.context);
  const repositoryLock = path.join(harness.repository, 'mobile/.neryth-android-e2e.lock');
  const nativeLock = path.join(harness.runRoot, 'native/android-build-control.lock');
  const originalClose = fs.closeSync.bind(fs);
  let injected = false;
  t.mock.method(fs, 'closeSync', (fd) => {
    if (!injected) {
      injected = true;
      const error = new Error('injected native lock close failure');
      error.code = 'EIO';
      throw error;
    }
    return originalClose(fd);
  });
  try {
    assert.throws(
      () => acquireAndroidBuildRunLock(harness.context),
      /first close attempt failed for exclusive lock file/,
    );
    assert.equal(fs.existsSync(repositoryLock), false);
    assert.equal(fs.existsSync(nativeLock), false);
  } finally {
    harness.cleanup();
  }
});

test('Android Gradle template provenance binds Expo 57.0.11 and exact CNG source inventory', () => {
  const expectedSources = new Map([
    ['mobile/app.json', '802668da58640df4ebe7616727eb0be6008de166e01b62da92488e721e533a5c'],
    ['mobile/package.json', '02a25e2f9a70629149bcf171960b2541b58217dcd9905563168df5ef7616a137'],
    ['mobile/package-lock.json', '86ece856ba164e966d0abc0026229dfed3dbf2b7c51086ebf8c1d2ea7c0d04dc'],
    ['mobile/plugins/withNerythAndroidNetworkSecurity.cjs', '0b471dc5c7057b9cebe7ef5dd36de447087985766d21ad545dd0ec1b359dfcbf'],
    ['mobile/plugins/withNerythDefaultAndroidStrings.cjs', '0668e54ae552017723fa0119f3afb2374ae4ab30093391fe4b5d2c2735292fc4'],
    ['mobile/plugins/withNerythVaultBackupExclusion.cjs', 'b564fc8cbc8d32d5573bcc2c8f2805b604d6174c880067be80029c18614e37e3'],
  ]);
  assert.deepEqual(
    fs.readdirSync(path.join(repository, 'mobile/plugins')).sort(),
    [...expectedSources.keys()]
      .filter((entry) => entry.startsWith('mobile/plugins/'))
      .map((entry) => path.basename(entry))
      .sort(),
  );
  for (const [relative, expectedSha256] of expectedSources) {
    const bytes = fs.readFileSync(path.join(repository, relative));
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), expectedSha256, relative);
  }

  const lock = JSON.parse(read('mobile/package-lock.json'));
  const expo = lock.packages['node_modules/expo'];
  assert.deepEqual(
    { version: expo.version, resolved: expo.resolved, integrity: expo.integrity },
    {
      version: '57.0.11',
      resolved: 'https://registry.npmjs.org/expo/-/expo-57.0.11.tgz',
      integrity: 'sha512-R97257N39Dw0kQFuI4/RvYx95GQ+dmePdo8hxcMOjDxAT4VcCckjILJeAWCE19Jxjb92hZ5NDXAfDPkkV1RB9w==',
    },
  );
  const templateTarball = fs.readFileSync(path.join(repository, 'mobile/node_modules/expo/template.tgz'));
  assert.equal(
    crypto.createHash('sha256').update(templateTarball).digest('hex'),
    '44e48dafabc8a4c251197530b8f9043f5dbe1b97e4e49c6f5d110c1fc84a9289',
  );
  const buildControl = read('scripts/mobile-e2e/android-build-control.mjs');
  for (const value of [
    'unmodifiedBytes: 8192',
    "unmodifiedSha256: 'a110a28b5fde94f5a971c5cf7bb8d10dabe80f0b909b1e6888e955f8e29ddbe4'",
    'patchedBytes: 8265',
    "patchedSha256: '507b02cfe39324d99194ec4f1b2bff767419300d220857c6928c2b3e7688e136'",
    'reactOffset: 379',
    'openingBraceOffset: 385',
    'markerOffset: 391',
  ]) assert.match(buildControl, new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('embedded Debug bundle accepts only the pinned Expo 57 template and is byte-idempotent', () => {
  const harness = makeAndroidBuildHarness('pinned');
  const { root, file } = harness;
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

    harness.rebind();
    assert.equal(enableEmbeddedDebugBundle(file).status, 'ALREADY_PATCHED');
    assert.deepEqual(fs.readFileSync(file), patched);
  } finally {
    harness.cleanup();
  }
});

test('embedded Debug bundle rejects every template drift without mutation', () => {
  const harness = makeAndroidBuildHarness('drift');
  const { root, file } = harness;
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
      harness.rebind();
      const before = fs.readFileSync(file);
      assert.throws(
        () => enableEmbeddedDebugBundle(file),
        /unsafe or no longer matches its run binding|digest does not match the pinned Expo 57 template/,
      );
      assert.deepEqual(fs.readFileSync(file), before, 'template drift mutated the file');
    }

  } finally {
    harness.cleanup();
  }
});

test('embedded Debug bundle completes bounded partial writes before atomic commit', (t) => {
  const harness = makeAndroidBuildHarness('partial-ok');
  const { root, file } = harness;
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
    harness.cleanup();
  }
});

test('embedded Debug bundle keeps the original intact after a partial-write failure', (t) => {
  const harness = makeAndroidBuildHarness('partial-fail');
  const { root, file } = harness;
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
    harness.cleanup();
  }
});

test('embedded Debug bundle rejects a commit-time symlink swap without touching its victim', (t) => {
  const harness = makeAndroidBuildHarness('symlink-swap');
  const { root, file } = harness;
  const victimRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-victim-'));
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
    harness.cleanup();
    fs.rmSync(victimRoot, { recursive: true, force: true });
  }
});

test('embedded Debug bundle rejects a commit-time inode replacement', (t) => {
  const harness = makeAndroidBuildHarness('inode-swap');
  const { root, file } = harness;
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
    assert.throws(
      () => enableEmbeddedDebugBundle(file),
      /file identity changed|unsafe or no longer matches its run binding/,
    );
    assert.deepEqual(fs.readFileSync(file), original);
    assert.deepEqual(fs.readFileSync(parked), original);
    assert.deepEqual(atomicTempNames(root), []);
  } finally {
    harness.cleanup();
  }
});

test('embedded Debug bundle rejects parent identity drift and cleans its bound temp', (t) => {
  const harness = makeAndroidBuildHarness('parent-swap');
  const { root, file } = harness;
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-gradle-other-parent-'));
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
    harness.cleanup();
    fs.rmSync(other, { recursive: true, force: true });
  }
});

test('embedded Debug bundle cleans its temp when atomic rename fails', (t) => {
  const harness = makeAndroidBuildHarness('rename-fail');
  const { root, file } = harness;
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
    harness.cleanup();
  }
});

test('embedded Debug bundle bounds temp collisions without deleting the collision', (t) => {
  const harness = makeAndroidBuildHarness('temp-collision');
  const { root, file } = harness;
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
    harness.cleanup();
  }
});

test('embedded Debug bundle restores original bytes when parent fsync fails after rename', (t) => {
  const harness = makeAndroidBuildHarness('dir-fsync');
  const { root, file } = harness;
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
    harness.cleanup();
  }
});

test('embedded Debug bundle detects post-parent-fsync mutation and rolls back exactly', (t) => {
  const harness = makeAndroidBuildHarness('post-fsync-mutation');
  const { root, file } = harness;
  const original = expo57BuildGradleFixture();
  const originalFsync = fs.fsyncSync.bind(fs);
  let syncCalls = 0;
  t.mock.method(fs, 'fsyncSync', (fd) => {
    syncCalls += 1;
    const result = originalFsync(fd);
    if (syncCalls === 2) fs.writeFileSync(file, original);
    return result;
  });
  try {
    assert.throws(
      () => enableEmbeddedDebugBundle(file),
      /final post-fsync verification failed|target identity changed/,
    );
    assert.equal(syncCalls, 4);
    assert.deepEqual(fs.readFileSync(file), original);
    assert.deepEqual(atomicTempNames(root), []);
  } finally {
    harness.cleanup();
  }
});

test('embedded Debug bundle preserves exact uid, gid and mode across patch and rollback', (t) => {
  if (typeof process.getuid !== 'function' || typeof process.getgroups !== 'function') {
    t.skip('POSIX metadata is unavailable');
    return;
  }
  const alternateGid = process.getgroups().find((gid) => gid !== process.getgid());
  if (alternateGid === undefined) {
    t.skip('No permitted alternate group is available');
    return;
  }

  const patchedHarness = makeAndroidBuildHarness('metadata-patched');
  try {
    fs.chownSync(patchedHarness.file, process.getuid(), alternateGid);
    fs.chmodSync(patchedHarness.file, 0o640);
    patchedHarness.rebind();
    const before = fs.lstatSync(patchedHarness.file);
    assert.equal(enableEmbeddedDebugBundle(patchedHarness.file).status, 'PATCHED');
    const after = fs.lstatSync(patchedHarness.file);
    assert.deepEqual(
      { uid: after.uid, gid: after.gid, mode: after.mode & 0o777 },
      { uid: before.uid, gid: before.gid, mode: before.mode & 0o777 },
    );
  } finally {
    patchedHarness.cleanup();
  }

  const rollbackHarness = makeAndroidBuildHarness('metadata-rollback');
  fs.chownSync(rollbackHarness.file, process.getuid(), alternateGid);
  fs.chmodSync(rollbackHarness.file, 0o640);
  rollbackHarness.rebind();
  const beforeRollback = fs.lstatSync(rollbackHarness.file);
  const originalFsync = fs.fsyncSync.bind(fs);
  let syncCalls = 0;
  t.mock.method(fs, 'fsyncSync', (fd) => {
    syncCalls += 1;
    if (syncCalls === 2) {
      const error = new Error('injected metadata rollback');
      error.code = 'EIO';
      throw error;
    }
    return originalFsync(fd);
  });
  try {
    assert.throws(() => enableEmbeddedDebugBundle(rollbackHarness.file), /original bytes were restored/);
    const afterRollback = fs.lstatSync(rollbackHarness.file);
    assert.deepEqual(
      { uid: afterRollback.uid, gid: afterRollback.gid, mode: afterRollback.mode & 0o777 },
      { uid: beforeRollback.uid, gid: beforeRollback.gid, mode: beforeRollback.mode & 0o777 },
    );
    assert.deepEqual(fs.readFileSync(rollbackHarness.file), expo57BuildGradleFixture());
  } finally {
    rollbackHarness.cleanup();
  }
});

test('embedded Debug bundle fails closed when exact ownership cannot be applied', (t) => {
  const harness = makeAndroidBuildHarness('metadata-fchown-fail');
  const original = fs.readFileSync(harness.file);
  t.mock.method(fs, 'fchownSync', () => {
    const error = new Error('injected fchown failure');
    error.code = 'EPERM';
    throw error;
  });
  try {
    assert.throws(() => enableEmbeddedDebugBundle(harness.file), /injected fchown failure/);
    assert.deepEqual(fs.readFileSync(harness.file), original);
    assert.deepEqual(atomicTempNames(harness.root), []);
  } finally {
    harness.cleanup();
  }
});

test('embedded Debug bundle ALREADY path performs no write, temp, rename, or fsync', (t) => {
  const harness = makeAndroidBuildHarness('already-readonly');
  const { root, file } = harness;
  fs.writeFileSync(file, expo57BuildGradleFixture());
  assert.equal(enableEmbeddedDebugBundle(file).status, 'PATCHED');
  harness.rebind();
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
    harness.cleanup();
  }
});

for (const closePoint of [1, 2, 3, 4, 5]) {
  test(`embedded Debug bundle classifies close failure ${closePoint} and closes every descriptor`, (t) => {
    const harness = makeAndroidBuildHarness(`close-${closePoint}`);
    const original = expo57BuildGradleFixture();
    const originalClose = fs.closeSync.bind(fs);
    const originalFstat = fs.fstatSync.bind(fs);
    let relevantCloseCalls = 0;
    let injectedFd;
    t.mock.method(fs, 'closeSync', (fd) => {
      const fdStat = originalFstat(fd);
      const parentStat = fs.lstatSync(harness.root);
      const targetStat = fs.lstatSync(harness.file);
      const tempStats = atomicTempNames(harness.root)
        .map((name) => fs.lstatSync(path.join(harness.root, name)));
      const relevant = (fdStat.dev === parentStat.dev && fdStat.ino === parentStat.ino)
        || (fdStat.dev === targetStat.dev && fdStat.ino === targetStat.ino)
        || tempStats.some((stat) => fdStat.dev === stat.dev && fdStat.ino === stat.ino);
      if (relevant) relevantCloseCalls += 1;
      if (relevant && relevantCloseCalls === closePoint) {
        injectedFd = fd;
        const error = new Error(`injected close failure ${closePoint}`);
        error.code = 'EIO';
        throw error;
      }
      return originalClose(fd);
    });
    try {
      let error;
      try {
        enableEmbeddedDebugBundle(harness.file);
        assert.fail('expected the injected descriptor close failure');
      } catch (caught) {
        error = caught;
      }
      assert.match(
        String(error),
        /injected close failure|first close attempt failed|original bytes were restored/,
      );
      assert.ok(injectedFd !== undefined);
      assert.throws(() => fs.fstatSync(injectedFd), /EBADF/);
      assert.equal(error.finalState, 'PATCHED');
      assert.equal(
        crypto.createHash('sha256').update(fs.readFileSync(harness.file)).digest('hex'),
        '507b02cfe39324d99194ec4f1b2bff767419300d220857c6928c2b3e7688e136',
      );
      assert.deepEqual(atomicTempNames(harness.root), []);
    } finally {
      harness.cleanup();
    }
  });
}

for (const closePoint of [4, 5, 6, 7]) {
  test(`embedded Debug rollback classifies close failure ${closePoint} without leaking descriptors`, (t) => {
    const harness = makeAndroidBuildHarness(`rollback-close-${closePoint}`);
    const original = expo57BuildGradleFixture();
    const originalClose = fs.closeSync.bind(fs);
    const originalFstat = fs.fstatSync.bind(fs);
    const originalFsync = fs.fsyncSync.bind(fs);
    let relevantCloseCalls = 0;
    let syncCalls = 0;
    let injectedFd;
    t.mock.method(fs, 'fsyncSync', (fd) => {
      syncCalls += 1;
      if (syncCalls === 2) {
        const error = new Error('injected commit parent fsync failure');
        error.code = 'EIO';
        throw error;
      }
      return originalFsync(fd);
    });
    t.mock.method(fs, 'closeSync', (fd) => {
      const fdStat = originalFstat(fd);
      const parentStat = fs.lstatSync(harness.root);
      const targetStat = fs.lstatSync(harness.file);
      const tempStats = atomicTempNames(harness.root)
        .map((name) => fs.lstatSync(path.join(harness.root, name)));
      const relevant = (fdStat.dev === parentStat.dev && fdStat.ino === parentStat.ino)
        || (fdStat.dev === targetStat.dev && fdStat.ino === targetStat.ino)
        || tempStats.some((stat) => fdStat.dev === stat.dev && fdStat.ino === stat.ino);
      if (relevant) relevantCloseCalls += 1;
      if (relevant && relevantCloseCalls === closePoint) {
        injectedFd = fd;
        const error = new Error(`injected rollback close failure ${closePoint}`);
        error.code = 'EIO';
        throw error;
      }
      return originalClose(fd);
    });
    try {
      let error;
      try {
        enableEmbeddedDebugBundle(harness.file);
        assert.fail('expected rollback or descriptor close failure');
      } catch (caught) {
        error = caught;
      }
      assert.match(String(error), /injected rollback close failure|parent fsync failure/);
      assert.ok(injectedFd !== undefined);
      assert.throws(() => fs.fstatSync(injectedFd), /EBADF/);
      assert.match(error.finalState, /^RESTORED_UNMODIFIED/);
      assert.deepEqual(fs.readFileSync(harness.file), original);
      assert.deepEqual(atomicTempNames(harness.root), []);
    } finally {
      harness.cleanup();
    }
  });
}

test('embedded Debug ALREADY close failure is classified as verified patched state', (t) => {
  const harness = makeAndroidBuildHarness('already-close');
  assert.equal(enableEmbeddedDebugBundle(harness.file).status, 'PATCHED');
  harness.rebind();
  const targetStat = fs.lstatSync(harness.file);
  const originalClose = fs.closeSync.bind(fs);
  const originalFstat = fs.fstatSync.bind(fs);
  let injectedFd;
  t.mock.method(fs, 'closeSync', (fd) => {
    const stat = originalFstat(fd);
    if (injectedFd === undefined && stat.dev === targetStat.dev && stat.ino === targetStat.ino) {
      injectedFd = fd;
      const error = new Error('injected ALREADY close failure');
      error.code = 'EIO';
      throw error;
    }
    return originalClose(fd);
  });
  try {
    let error;
    try {
      enableEmbeddedDebugBundle(harness.file);
      assert.fail('expected ALREADY descriptor close failure');
    } catch (caught) {
      error = caught;
    }
    assert.match(String(error), /injected ALREADY close failure/);
    assert.equal(error.finalState, 'ALREADY_PATCHED');
    assert.throws(() => fs.fstatSync(injectedFd), /EBADF/);
  } finally {
    harness.cleanup();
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
  const acquireOffset = runner.indexOf('acquire-run-lock');
  const prebuildOffset = runner.indexOf('npx expo prebuild --clean --platform android');
  const bindOffset = runner.indexOf('bind-build-target');
  const patchOffset = runner.indexOf('enable-embedded-debug');
  const releaseOffset = runner.indexOf('release-run-lock');
  assert.ok(acquireOffset > 0 && acquireOffset < prebuildOffset);
  assert.ok(bindOffset > prebuildOffset && bindOffset < patchOffset);
  assert.ok(releaseOffset > 0 && releaseOffset < acquireOffset);
  assert.match(runner, /build_lock_acquired=1/);
  assert.match(runner, /\[\[ "\$build_lock_acquired" == 1 \]\]/);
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
