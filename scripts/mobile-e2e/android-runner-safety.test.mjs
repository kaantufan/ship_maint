import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  acquireAndroidBuildRunLock,
  bindAndroidBuildTarget,
  enableEmbeddedDebugBundle as enableEmbeddedDebugBundleWithLock,
  recoverAndroidBuildAcquireFailure,
  releaseAndroidBuildRunLock,
} from './android-build-control.mjs';
import { deriveAndroidBuildTemplate } from './android-build-template-provenance.mjs';
import {
  cleanupAndroidEmulator,
  inspectAndroidProcessIdentity,
  isExactAndroidEmulatorProcess,
  validateAndroidCleanupReceipt,
} from './android-emulator-control.mjs';

const directory = path.dirname(new URL(import.meta.url).pathname);
const repository = path.resolve(directory, '../..');
const read = (relative) => fs.readFileSync(path.join(repository, relative), 'utf8');
const derivedExpo57BuildTemplate = deriveAndroidBuildTemplate(repository);
function expo57BuildGradleFixture() {
  return Buffer.from(derivedExpo57BuildTemplate.unmodified);
}

function atomicTempNames(root) {
  return fs.readdirSync(root).filter((name) => name.startsWith('.build.gradle.neryth-e2e-'));
}

function runnerReleaseFunctionSource() {
  const runner = read('scripts/mobile-e2e/run-android-emulator.sh');
  const match = runner.match(/\n(release_android_build_lock\(\) \{[\s\S]*?\n\})\n\ncleanup\(\)/);
  assert.ok(match, 'runner authenticated release function was not extractable');
  return match[1];
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'"'"'`)}'`;
}

function writeReleaseFaultPreload(harness, label) {
  const nativeRoot = path.join(harness.runRoot, 'native');
  const preload = path.join(nativeRoot, `release-fault-${label}.mjs`);
  fs.writeFileSync(preload, `
import fs from 'node:fs';

if (process.argv[2] === 'release-run-lock') {
  const failure = process.env.NERYTH_TEST_RELEASE_FAILURE;
  const persistent = process.env.NERYTH_TEST_RELEASE_PERSISTENT === '1';
  const stateFile = process.env.NERYTH_TEST_RELEASE_STATE;
  const targets = {
    binding: process.env.NERYTH_TEST_RELEASE_BINDING,
    native: process.env.NERYTH_TEST_RELEASE_NATIVE_LOCK,
    repository: process.env.NERYTH_TEST_RELEASE_REPOSITORY_LOCK,
  };
  const nativeRoot = process.env.NERYTH_TEST_RELEASE_NATIVE_ROOT;
  const shouldInject = persistent || !fs.existsSync(stateFile);
  let recorded = false;
  const recordAndThrow = () => {
    if (!recorded) {
      fs.appendFileSync(stateFile, failure + '\\n', { encoding: 'utf8' });
      recorded = true;
    }
    const error = new Error('injected runner release ' + failure + ' failure');
    error.code = 'EIO';
    throw error;
  };

  if (shouldInject && Object.hasOwn(targets, failure)) {
    const originalUnlink = fs.unlinkSync.bind(fs);
    fs.unlinkSync = (candidate, ...args) => {
      if (candidate === targets[failure]) recordAndThrow();
      return originalUnlink(candidate, ...args);
    };
  } else if (shouldInject && (failure === 'native-fsync' || failure === 'native-close')) {
    const originalFstat = fs.fstatSync.bind(fs);
    const nativeIdentity = fs.lstatSync(nativeRoot);
    const isNativeDirectory = (fd) => {
      try {
        const observed = originalFstat(fd);
        return observed.isDirectory()
          && observed.dev === nativeIdentity.dev
          && observed.ino === nativeIdentity.ino;
      } catch {
        return false;
      }
    };
    if (failure === 'native-fsync') {
      const originalFsync = fs.fsyncSync.bind(fs);
      fs.fsyncSync = (fd, ...args) => {
        if (isNativeDirectory(fd)) recordAndThrow();
        return originalFsync(fd, ...args);
      };
    } else {
      const originalClose = fs.closeSync.bind(fs);
      fs.closeSync = (fd, ...args) => {
        if (isNativeDirectory(fd)) recordAndThrow();
        return originalClose(fd, ...args);
      };
    }
  }
}
`, { mode: 0o600, flag: 'wx' });
  return preload;
}

function runRunnerReleaseSubprocess(harness, failure, persistent = false) {
  releaseAndroidBuildRunLock(harness.context);
  const nativeRoot = path.join(harness.runRoot, 'native');
  const stateFile = path.join(nativeRoot, `release-fault-${failure}.state`);
  const preload = writeReleaseFaultPreload(harness, failure);
  const control = path.join(directory, 'android-build-control.mjs');
  const script = `
set -euo pipefail
node() { ${shellQuote(process.execPath)} "$@"; }
script_dir=${shellQuote(directory)}
repository_root=${shellQuote(harness.repository)}
native_dir=${shellQuote(nativeRoot)}
NERYTH_MOBILE_E2E_RUN_ROOT=${shellQuote(harness.runRoot)}
NERYTH_MOBILE_E2E_RUN_NONCE=${shellQuote(harness.context.runNonce)}
NERYTH_MOBILE_E2E_SOURCE_COMMIT=${shellQuote(harness.context.sourceCommit)}
${runnerReleaseFunctionSource()}
node ${shellQuote(control)} acquire-run-lock \
  "$repository_root" "$NERYTH_MOBILE_E2E_RUN_ROOT" "$NERYTH_MOBILE_E2E_RUN_NONCE" \
  "$$" "$NERYTH_MOBILE_E2E_SOURCE_COMMIT" >/dev/null
node ${shellQuote(control)} bind-build-target \
  ${shellQuote(harness.file)} "$repository_root" "$NERYTH_MOBILE_E2E_RUN_ROOT" \
  "$NERYTH_MOBILE_E2E_RUN_NONCE" "$$" "$NERYTH_MOBILE_E2E_SOURCE_COMMIT" >/dev/null
release_android_build_lock
`;
  const result = spawnSync('/bin/bash', ['-c', script], {
    encoding: 'utf8',
    timeout: 10_000,
    env: {
      ...process.env,
      NODE_OPTIONS: `--import=${preload}`,
      NERYTH_TEST_RELEASE_FAILURE: failure,
      NERYTH_TEST_RELEASE_PERSISTENT: persistent ? '1' : '0',
      NERYTH_TEST_RELEASE_STATE: stateFile,
      NERYTH_TEST_RELEASE_BINDING: path.join(nativeRoot, 'android-build-target.json'),
      NERYTH_TEST_RELEASE_NATIVE_LOCK: path.join(nativeRoot, 'android-build-control.lock'),
      NERYTH_TEST_RELEASE_REPOSITORY_LOCK: path.join(
        harness.repository,
        'mobile/.neryth-android-e2e.lock',
      ),
      NERYTH_TEST_RELEASE_NATIVE_ROOT: nativeRoot,
    },
  });
  return { result, stateFile, nativeRoot };
}

function injectPersistentInitialFstat(t, matchesPath) {
  const originalOpen = fs.openSync.bind(fs);
  const originalClose = fs.closeSync.bind(fs);
  const originalFstat = fs.fstatSync.bind(fs);
  let initialFd;
  let initialOpen = false;
  let failures = 0;
  t.mock.method(fs, 'openSync', (candidate, ...args) => {
    const fd = originalOpen(candidate, ...args);
    if (initialFd === undefined && matchesPath(candidate)) {
      initialFd = fd;
      initialOpen = true;
    }
    return fd;
  });
  t.mock.method(fs, 'closeSync', (fd) => {
    const result = originalClose(fd);
    if (initialOpen && fd === initialFd) initialOpen = false;
    return result;
  });
  t.mock.method(fs, 'fstatSync', (fd, ...args) => {
    if (initialOpen && fd === initialFd) {
      failures += 1;
      const error = new Error(`injected persistent initial fstat failure ${failures}`);
      error.code = 'EIO';
      throw error;
    }
    return originalFstat(fd, ...args);
  });
  return {
    get failures() { return failures; },
    get initialFd() { return initialFd; },
    originalFstat,
  };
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
  fs.writeFileSync(path.join(repository, '.gitignore'), 'mobile/android/\n', { mode: 0o644 });
  execFileSync('/usr/bin/git', ['init', '-q'], { cwd: repository });
  execFileSync('/usr/bin/git', ['config', 'user.name', 'Neryth Android Safety'], { cwd: repository });
  execFileSync('/usr/bin/git', ['config', 'user.email', 'android-safety@neryth.invalid'], { cwd: repository });
  execFileSync('/usr/bin/git', ['add', '.gitignore'], { cwd: repository });
  execFileSync('/usr/bin/git', ['commit', '-qm', 'fixture source'], { cwd: repository });
  const sourceCommit = execFileSync('/usr/bin/git', ['rev-parse', 'HEAD'], {
    cwd: repository,
    encoding: 'utf8',
  }).trim();
  const context = {
    repositoryRoot: repository,
    runRoot,
    runNonce: nonce,
    ownerPid: process.pid,
    sourceCommit,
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
  const deviceProfile = 'phone';
  const runRoot = `/private/tmp/neryth-mobile-e2e.${nonce}`;
  const avdHome = path.join(runRoot, 'android-avd');
  const avdName = `neryth_e2e_${nonce}_${deviceProfile}`;
  const avdPath = path.join(avdHome, `${avdName}.avd`);
  fs.mkdirSync(avdPath, { recursive: true, mode: 0o700 });
  fs.chmodSync(runRoot, 0o700);
  fs.chmodSync(avdHome, 0o700);
  const marker = { schemaVersion: 2, runNonce: nonce, deviceProfile, avdName, avdPath };
  fs.writeFileSync(path.join(avdHome, '.neryth-owned.json'), `${JSON.stringify(marker)}\n`, { mode: 0o600 });
  const identity = {
    schemaVersion: 2,
    runNonce: nonce,
    deviceProfile,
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

test('Android cleanup accepts only the stabilized run-owned QEMU process after launcher exec', (t) => {
  const fixture = makeIdentity();
  t.after(() => fs.rmSync(fixture.runRoot, { recursive: true, force: true }));
  const digest = 'a'.repeat(64);
  const qemu = '/opt/homebrew/share/android-commandlinetools/emulator/qemu/darwin-aarch64/qemu-system-aarch64';
  const exact = {
    command: `${qemu} @${fixture.identity.avdName} -port ${fixture.identity.port} -no-snapshot`,
    digest,
  };
  fixture.identity.emulatorProcessIdentity = digest;
  assert.equal(isExactAndroidEmulatorProcess(fixture.identity, exact), true);
  assert.equal(isExactAndroidEmulatorProcess(fixture.identity, {
    ...exact,
    command: `${fixture.identity.emulatorBinary} @${fixture.identity.avdName} -port ${fixture.identity.port}`,
  }), false);
  assert.equal(isExactAndroidEmulatorProcess(fixture.identity, {
    ...exact,
    command: `${qemu} @foreign_phone -port ${fixture.identity.port}`,
  }), false);
});

test('Android cleanup computes the exact same padded ps identity as the launcher shell', (t) => {
  const child = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
  assert.ok(Number.isInteger(child.pid) && child.pid > 0);
  t.after(() => {
    child.kill('SIGTERM');
  });
  const shellIdentity = execFileSync('/bin/bash', [
    '-c',
    'source "$1"; mobile_e2e_pid_identity "$2" "$3"',
    '_',
    path.join(repository, 'scripts/mobile-e2e/lib.sh'),
    String(child.pid),
    '/bin/sleep',
  ], { encoding: 'utf8' }).trim();
  const observed = inspectAndroidProcessIdentity(child.pid);
  assert.ok(observed);
  assert.equal(observed.digest, shellIdentity.split(':')[1]);
});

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
  assert.deepEqual(calls, ['reverse', 'pid', 'emu-kill', 'avd', 'adb-kill']);
  assert.equal(result.status, 'DELETED');
  assert.equal(result.adbServer, 'STOPPED');
});

test('Android cleanup binds and stops the pinned QEMU process before a console-kill PID reuse race', (t) => {
  const fixture = makeIdentity();
  t.after(() => fs.rmSync(fixture.runRoot, { recursive: true, force: true }));
  let qemuAlive = true;
  const calls = [];
  const result = cleanupAndroidEmulator(fixture.identityFile, {
    inspectDevice: () => ({
      connected: qemuAlive,
      avdName: qemuAlive ? fixture.identity.avdName : undefined,
    }),
    removeReverse: () => calls.push('reverse'),
    requestEmulatorKill: () => {
      calls.push('emu-kill');
      qemuAlive = false;
    },
    stopProcess: () => {
      assert.equal(qemuAlive, true, 'console kill raced before the pinned PID was authenticated');
      calls.push('pid');
      qemuAlive = false;
    },
    removeAvdHome: ({ avdHome }) => {
      calls.push('avd');
      fs.rmSync(avdHome, { recursive: true });
    },
    listDevices: () => [],
    killAdbServer: () => calls.push('adb-kill'),
  });
  assert.deepEqual(calls, ['reverse', 'pid', 'avd', 'adb-kill']);
  assert.equal(result.status, 'DELETED');
});

test('Android cleanup preserves a mismatched serial while deleting only exact owned resources', (t) => {
  const fixture = makeIdentity();
  t.after(() => fs.rmSync(fixture.runRoot, { recursive: true, force: true }));
  const effects = [];
  const dependencies = {
    inspectDevice: () => ({ connected: true, avdName: 'gymer_api35' }),
    removeReverse: () => effects.push('reverse'),
    requestEmulatorKill: () => effects.push('emu-kill'),
    stopProcess: () => effects.push('pid'),
    removeAvdHome: ({ avdHome }) => {
      effects.push('avd');
      fs.rmSync(avdHome, { recursive: true });
    },
    listDevices: () => ['foreign-device\tdevice'],
    killAdbServer: () => effects.push('adb-kill'),
  };
  const result = cleanupAndroidEmulator(fixture.identityFile, dependencies);
  assert.deepEqual(effects, ['pid', 'avd']);
  assert.equal(result.status, 'DELETED');
  assert.equal(result.adbServer, 'PRESERVED');
  assert.equal(fs.existsSync(fixture.identity.avdHome), false);
});

test('Android cleanup refuses a mismatched ownership marker before side effects', (t) => {
  const fixture = makeIdentity();
  t.after(() => fs.rmSync(fixture.runRoot, { recursive: true, force: true }));
  let effects = 0;
  const markerPath = path.join(fixture.identity.avdHome, '.neryth-owned.json');
  fs.writeFileSync(markerPath, JSON.stringify({
    schemaVersion: 1,
    runNonce: fixture.identity.runNonce,
    avdName: 'gymer_api35',
    avdPath: fixture.identity.avdPath,
  }));
  assert.throws(() => cleanupAndroidEmulator(fixture.identityFile, {
    inspectDevice: () => ({ connected: false }),
    removeReverse: () => { effects += 1; },
    requestEmulatorKill: () => { effects += 1; },
    stopProcess: () => { effects += 1; },
    removeAvdHome: () => { effects += 1; },
    listDevices: () => [],
    killAdbServer: () => { effects += 1; },
  }), /ownership marker is invalid/);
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

test('parent cleanup validates and reuses only an exact completed child cleanup receipt', (t) => {
  const fixture = makeIdentity();
  t.after(() => fs.rmSync(fixture.runRoot, { recursive: true, force: true }));
  fs.rmSync(fixture.identity.avdHome, { recursive: true });
  const cleanupFile = path.join(fixture.runRoot, 'android-emulator-cleanup.json');
  const cleanup = {
    status: 'DELETED',
    runNonce: fixture.identity.runNonce,
    deviceProfile: fixture.identity.deviceProfile,
    avdName: fixture.identity.avdName,
    serial: fixture.identity.serial,
    adbServer: 'STOPPED',
  };
  fs.writeFileSync(cleanupFile, `${JSON.stringify(cleanup)}\n`, { mode: 0o600 });
  assert.deepEqual(validateAndroidCleanupReceipt(cleanupFile, fixture.identityFile, {
    inspectDevice: () => ({ connected: false }),
    inspectProcess: () => null,
  }), cleanup);
  assert.throws(() => validateAndroidCleanupReceipt(cleanupFile, fixture.identityFile, {
    inspectDevice: () => ({ connected: true, avdName: fixture.identity.avdName }),
    inspectProcess: () => null,
  }), /connected exact emulator/);
  fs.writeFileSync(cleanupFile, `${JSON.stringify({ ...cleanup, serial: 'emulator-9999' })}\n`);
  assert.throws(() => validateAndroidCleanupReceipt(cleanupFile, fixture.identityFile, {
    inspectDevice: () => ({ connected: false }),
    inspectProcess: () => null,
  }), /receipt is invalid/);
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
  const absentNonce = crypto.randomBytes(16).toString('hex');
  const absentRunRoot = `/private/tmp/neryth-mobile-e2e.${absentNonce}`;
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

    fs.rmSync(path.join(root, 'mobile/android'), { recursive: true });
    fs.mkdirSync(path.join(absentRunRoot, 'native'), { recursive: true, mode: 0o700 });
    fs.chmodSync(absentRunRoot, 0o700);
    fs.chmodSync(path.join(absentRunRoot, 'native'), 0o700);
    const absentMarker = path.join(absentRunRoot, 'native', 'generated-android.json');
    const absent = JSON.parse(execFileSync(process.execPath, [
      control, 'cleanup', root, absentMarker,
    ], { encoding: 'utf8' }));
    assert.deepEqual(absent, {
      status: 'ABSENT', runNonce: absentNonce, relativePath: 'mobile/android',
    });

    fs.mkdirSync(path.join(root, 'mobile/android'), { recursive: true });
    const unowned = spawnSync(process.execPath, [
      control, 'cleanup', root, absentMarker,
    ], { encoding: 'utf8' });
    assert.notEqual(unowned.status, 0);
    assert.equal(fs.existsSync(path.join(root, 'mobile/android')), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(absentRunRoot, { recursive: true, force: true });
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
        /lock paths are not exact|lock owner process|source commit no longer matches Git HEAD|invalid or foreign/,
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
        /lock file is unsafe|invalid or foreign/,
        scenario,
      );
    } finally {
      harness.cleanup();
    }
  }
});

test('Android build control rejects committed HEAD drift after acquiring the lock', () => {
  const harness = makeAndroidBuildHarness('git-head-drift');
  const drift = path.join(harness.repository, 'head-drift.txt');
  fs.writeFileSync(drift, 'new committed source\n');
  execFileSync('/usr/bin/git', ['add', 'head-drift.txt'], { cwd: harness.repository });
  execFileSync('/usr/bin/git', ['commit', '-qm', 'drift source'], { cwd: harness.repository });
  try {
    assert.throws(
      () => enableEmbeddedDebugBundle(harness.file),
      /source commit no longer matches Git HEAD/,
    );
    assert.deepEqual(fs.readFileSync(harness.file), expo57BuildGradleFixture());
  } finally {
    harness.cleanup();
  }
});

for (const sourceState of ['tracked', 'index', 'untracked']) {
  test(`Android build control rejects ${sourceState} source drift while locked`, () => {
    const harness = makeAndroidBuildHarness(`git-${sourceState}-drift`);
    try {
      if (sourceState === 'tracked') {
        fs.appendFileSync(path.join(harness.repository, '.gitignore'), '# drift\n');
      } else if (sourceState === 'index') {
        const staged = path.join(harness.repository, 'staged-drift.txt');
        fs.writeFileSync(staged, 'staged source\n');
        execFileSync('/usr/bin/git', ['add', 'staged-drift.txt'], { cwd: harness.repository });
      } else {
        fs.writeFileSync(path.join(harness.repository, 'untracked-drift.txt'), 'untracked source\n');
      }
      assert.throws(
        () => enableEmbeddedDebugBundle(harness.file),
        /source worktree verification failed|unexpected untracked files/,
      );
      assert.deepEqual(fs.readFileSync(harness.file), expo57BuildGradleFixture());
    } finally {
      harness.cleanup();
    }
  });
}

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
    assert.throws(() => releaseAndroidBuildRunLock(mismatchHarness.context), /invalid or foreign/);
    assert.equal(fs.existsSync(repositoryLock), true);
    assert.equal(fs.existsSync(nativeLock), true);
    assert.equal(fs.existsSync(binding), true);
  } finally {
    mismatchHarness.cleanup();
  }
});

for (const phase of ['binding', 'native', 'repository']) {
  test(`Android build control release retries safely after ${phase} unlink failure`, (t) => {
    const harness = makeAndroidBuildHarness(`release-${phase}-failure`);
    const repositoryLock = path.join(harness.repository, 'mobile/.neryth-android-e2e.lock');
    const nativeLock = path.join(harness.runRoot, 'native/android-build-control.lock');
    const binding = path.join(harness.runRoot, 'native/android-build-target.json');
    const targets = { binding, native: nativeLock, repository: repositoryLock };
    const originalUnlink = fs.unlinkSync.bind(fs);
    let injected = false;
    t.mock.method(fs, 'unlinkSync', (candidate) => {
      if (!injected && candidate === targets[phase]) {
        injected = true;
        const error = new Error(`injected exact ${phase} cleanup failure`);
        error.code = 'EIO';
        throw error;
      }
      return originalUnlink(candidate);
    });
    try {
      assert.throws(
        () => releaseAndroidBuildRunLock(harness.context),
        new RegExp(`injected exact ${phase} cleanup failure`),
      );
      assert.equal(fs.existsSync(repositoryLock), true, 'global exclusion was released early');
      assert.equal(fs.existsSync(binding), phase === 'binding');
      assert.equal(fs.existsSync(nativeLock), phase !== 'repository');

      assert.equal(releaseAndroidBuildRunLock(harness.context).status, 'RELEASED');
      for (const file of [repositoryLock, nativeLock, binding]) {
        assert.equal(fs.existsSync(file), false, `${path.basename(file)} survived release retry`);
      }
      assert.equal(releaseAndroidBuildRunLock(harness.context).status, 'ALREADY_RELEASED');
    } finally {
      harness.cleanup();
    }
  });
}

for (const failure of ['binding', 'native', 'native-fsync', 'native-close', 'repository']) {
  test(`Android runner retries an authenticated ${failure} release failure before its owner exits`, () => {
    const harness = makeAndroidBuildHarness(`runner-release-${failure}`);
    const repositoryLock = path.join(harness.repository, 'mobile/.neryth-android-e2e.lock');
    const nativeLock = path.join(harness.runRoot, 'native/android-build-control.lock');
    const binding = path.join(harness.runRoot, 'native/android-build-target.json');
    try {
      const { result, stateFile, nativeRoot } = runRunnerReleaseSubprocess(
        harness,
        failure,
      );
      assert.equal(result.signal, null, `${failure}: ${result.stderr}`);
      assert.equal(result.status, 0, `${failure}: ${result.stderr}`);
      assert.equal(fs.readFileSync(stateFile, 'utf8'), `${failure}\n`);
      const cleanupLog = fs.readFileSync(path.join(nativeRoot, 'android-cleanup.log'), 'utf8');
      assert.match(cleanupLog, /authenticated release attempt 1\/3/);
      assert.match(cleanupLog, /authenticated release attempt 2\/3/);
      assert.doesNotMatch(cleanupLog, /authenticated release attempt 3\/3/);
      assert.match(cleanupLog, /mobile E2E Android build control failed/);
      assert.match(cleanupLog, /\{"status":"RELEASED"\}/);
      assert.doesNotMatch(cleanupLog, /exhausted 3\/3 attempts/);
      for (const lock of [repositoryLock, nativeLock, binding]) {
        assert.equal(fs.existsSync(lock), false, `${failure}: ${path.basename(lock)} survived`);
      }
      assert.equal(
        acquireAndroidBuildRunLock(harness.context).status,
        'ACQUIRED',
        `${failure}: the next exact run could not acquire the repository exclusion`,
      );
    } finally {
      harness.cleanup();
    }
  });
}

test('Android runner keeps persistent authenticated release failure loud without claiming cleanup', () => {
  const harness = makeAndroidBuildHarness('runner-release-persistent');
  const repositoryLock = path.join(harness.repository, 'mobile/.neryth-android-e2e.lock');
  const nativeLock = path.join(harness.runRoot, 'native/android-build-control.lock');
  const binding = path.join(harness.runRoot, 'native/android-build-target.json');
  try {
    const { result, stateFile, nativeRoot } = runRunnerReleaseSubprocess(
      harness,
      'native',
      true,
    );
    assert.equal(result.signal, null, result.stderr);
    assert.notEqual(result.status, 0, 'persistent release failure falsely exited successfully');
    assert.equal(fs.readFileSync(stateFile, 'utf8'), 'native\nnative\nnative\n');
    const cleanupLog = fs.readFileSync(path.join(nativeRoot, 'android-cleanup.log'), 'utf8');
    assert.match(cleanupLog, /authenticated release attempt 1\/3/);
    assert.match(cleanupLog, /authenticated release attempt 2\/3/);
    assert.match(cleanupLog, /authenticated release attempt 3\/3/);
    assert.match(cleanupLog, /authenticated release exhausted 3\/3 attempts/);
    assert.doesNotMatch(cleanupLog, /\{"status":"RELEASED"\}/);
    assert.equal(fs.existsSync(repositoryLock), true, 'global exclusion disappeared on failure');
    assert.equal(fs.existsSync(nativeLock), true, 'failed native lock was silently removed');
    assert.equal(fs.existsSync(binding), false, 'retryable release did not preserve its exact phase');
    assert.throws(
      () => acquireAndroidBuildRunLock(harness.context),
      /EEXIST|owner process is no longer alive|invalid or foreign/,
    );
  } finally {
    harness.cleanup();
  }
});

test('Android build control release recovers when repository unlink succeeds but reports failure', (t) => {
  const harness = makeAndroidBuildHarness('release-repository-post-unlink-failure');
  const repositoryLock = path.join(harness.repository, 'mobile/.neryth-android-e2e.lock');
  const nativeLock = path.join(harness.runRoot, 'native/android-build-control.lock');
  const binding = path.join(harness.runRoot, 'native/android-build-target.json');
  const originalUnlink = fs.unlinkSync.bind(fs);
  let injected = false;
  t.mock.method(fs, 'unlinkSync', (candidate) => {
    const result = originalUnlink(candidate);
    if (!injected && candidate === repositoryLock) {
      injected = true;
      const error = new Error('injected post-unlink repository failure');
      error.code = 'EIO';
      throw error;
    }
    return result;
  });
  try {
    assert.throws(
      () => releaseAndroidBuildRunLock(harness.context),
      /injected post-unlink repository failure/,
    );
    for (const file of [repositoryLock, nativeLock, binding]) assert.equal(fs.existsSync(file), false);
    assert.equal(releaseAndroidBuildRunLock(harness.context).status, 'ALREADY_RELEASED');
  } finally {
    harness.cleanup();
  }
});

for (const phase of ['binding', 'native', 'repository']) {
  test(`Android build control release never deletes a replaced ${phase} record`, () => {
    const harness = makeAndroidBuildHarness(`release-foreign-${phase}`);
    const repositoryLock = path.join(harness.repository, 'mobile/.neryth-android-e2e.lock');
    const nativeLock = path.join(harness.runRoot, 'native/android-build-control.lock');
    const binding = path.join(harness.runRoot, 'native/android-build-target.json');
    const targets = { binding, native: nativeLock, repository: repositoryLock };
    const target = targets[phase];
    const parked = `${target}.exact-owned`;
    const foreign = Buffer.from('{"foreign":true}\n');
    fs.renameSync(target, parked);
    fs.writeFileSync(target, foreign, { mode: 0o600, flag: 'wx' });
    try {
      assert.throws(
        () => releaseAndroidBuildRunLock(harness.context),
        /invalid or foreign|local release state/,
      );
      assert.deepEqual(fs.readFileSync(target), foreign);
      assert.equal(fs.existsSync(parked), true);
      if (phase !== 'repository') assert.equal(fs.existsSync(repositoryLock), true);
    } finally {
      harness.cleanup();
    }
  });
}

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
      /recovered close errors for exclusive lock file/,
    );
    assert.equal(fs.existsSync(repositoryLock), false);
    assert.equal(fs.existsSync(nativeLock), false);
  } finally {
    harness.cleanup();
  }
});

for (const artifact of ['native-lock', 'repository-lock', 'binding']) {
  test(`Android build control recovers the first ${artifact} fstat failure without an orphan`, (t) => {
    const harness = makeAndroidBuildHarness(`first-fstat-${artifact}`);
    releaseAndroidBuildRunLock(harness.context);
    const repositoryLock = path.join(harness.repository, 'mobile/.neryth-android-e2e.lock');
    const nativeLock = path.join(harness.runRoot, 'native/android-build-control.lock');
    const binding = path.join(harness.runRoot, 'native/android-build-target.json');
    if (artifact === 'binding') acquireAndroidBuildRunLock(harness.context);
    const target = { 'native-lock': nativeLock, 'repository-lock': repositoryLock, binding }[artifact];
    const originalOpen = fs.openSync.bind(fs);
    const originalFstat = fs.fstatSync.bind(fs);
    let targetFd;
    let injected = false;
    t.mock.method(fs, 'openSync', (candidate, ...args) => {
      const fd = originalOpen(candidate, ...args);
      if (candidate === target) targetFd = fd;
      return fd;
    });
    t.mock.method(fs, 'fstatSync', (fd, ...args) => {
      if (!injected && fd === targetFd) {
        injected = true;
        const error = new Error(`injected first ${artifact} fstat failure`);
        error.code = 'EIO';
        throw error;
      }
      return originalFstat(fd, ...args);
    });
    try {
      if (artifact === 'binding') {
        assert.equal(bindAndroidBuildTarget(harness.context, harness.file).status, 'BOUND');
      } else {
        assert.equal(acquireAndroidBuildRunLock(harness.context).status, 'ACQUIRED');
      }
      assert.equal(injected, true);
      assert.equal(fs.existsSync(repositoryLock), true);
      assert.equal(fs.existsSync(nativeLock), true);
      assert.equal(fs.existsSync(binding), artifact === 'binding');
      assert.equal(releaseAndroidBuildRunLock(harness.context).status, 'RELEASED');
    } finally {
      harness.cleanup();
    }
  });
}

for (const artifact of ['native-lock', 'repository-lock', 'binding']) {
  test(`Android build control removes a created ${artifact} after persistent initial fstat failure`, (t) => {
    const harness = makeAndroidBuildHarness(`persistent-fstat-${artifact}`);
    releaseAndroidBuildRunLock(harness.context);
    const repositoryLock = path.join(harness.repository, 'mobile/.neryth-android-e2e.lock');
    const nativeLock = path.join(harness.runRoot, 'native/android-build-control.lock');
    const binding = path.join(harness.runRoot, 'native/android-build-target.json');
    if (artifact === 'binding') acquireAndroidBuildRunLock(harness.context);
    const target = { 'native-lock': nativeLock, 'repository-lock': repositoryLock, binding }[artifact];
    const fault = injectPersistentInitialFstat(t, (candidate) => candidate === target);
    try {
      assert.throws(
        () => (artifact === 'binding'
          ? bindAndroidBuildTarget(harness.context, harness.file)
          : acquireAndroidBuildRunLock(harness.context)),
        /could not identify new exclusive lock file/,
      );
      assert.equal(fault.failures, 3, 'the entire bounded first-fstat window did not fail');
      assert.throws(() => fault.originalFstat(fault.initialFd), /EBADF/);
      assert.equal(fs.existsSync(target), false, 'created-but-unverified path survived cleanup');
      if (artifact !== 'binding') {
        assert.equal(fs.existsSync(repositoryLock), false);
        assert.equal(fs.existsSync(nativeLock), false);
        assert.equal(acquireAndroidBuildRunLock(harness.context).status, 'ACQUIRED');
      } else {
        assert.equal(fs.existsSync(repositoryLock), true);
        assert.equal(fs.existsSync(nativeLock), true);
        assert.equal(bindAndroidBuildTarget(harness.context, harness.file).status, 'BOUND');
      }
    } finally {
      harness.cleanup();
    }
  });
}

for (const artifact of ['native-lock', 'repository-lock', 'binding']) {
  test(`Android build control closes and removes a created ${artifact} after triple close EIO`, (t) => {
    const harness = makeAndroidBuildHarness(`triple-close-${artifact}`);
    releaseAndroidBuildRunLock(harness.context);
    const repositoryLock = path.join(harness.repository, 'mobile/.neryth-android-e2e.lock');
    const nativeLock = path.join(harness.runRoot, 'native/android-build-control.lock');
    const binding = path.join(harness.runRoot, 'native/android-build-target.json');
    if (artifact === 'binding') acquireAndroidBuildRunLock(harness.context);
    const target = { 'native-lock': nativeLock, 'repository-lock': repositoryLock, binding }[artifact];
    const originalOpen = fs.openSync.bind(fs);
    const originalClose = fs.closeSync.bind(fs);
    const originalFstat = fs.fstatSync.bind(fs);
    let targetFd;
    let closeErrors = 0;
    t.mock.method(fs, 'openSync', (candidate, ...args) => {
      const fd = originalOpen(candidate, ...args);
      if (candidate === target && targetFd === undefined) targetFd = fd;
      return fd;
    });
    t.mock.method(fs, 'closeSync', (fd) => {
      if (fd === targetFd && closeErrors < 3) {
        closeErrors += 1;
        const error = new Error(`injected ${artifact} triple close EIO ${closeErrors}`);
        error.code = 'EIO';
        throw error;
      }
      return originalClose(fd);
    });
    try {
      assert.throws(
        () => (artifact === 'binding'
          ? bindAndroidBuildTarget(harness.context, harness.file)
          : acquireAndroidBuildRunLock(harness.context)),
        /descriptor exclusive lock file remains OPEN/,
      );
      assert.equal(closeErrors, 3);
      assert.throws(() => originalFstat(targetFd), /EBADF/);
      assert.equal(fs.existsSync(target), false);
      if (artifact === 'binding') {
        assert.equal(bindAndroidBuildTarget(harness.context, harness.file).status, 'BOUND');
      } else {
        assert.equal(fs.existsSync(repositoryLock), false);
        assert.equal(fs.existsSync(nativeLock), false);
        assert.equal(acquireAndroidBuildRunLock(harness.context).status, 'ACQUIRED');
      }
    } finally {
      harness.cleanup();
    }
  });
}

test('Android build-control CLI exits nonzero and leaves no lock after triple close EIO', () => {
  const harness = makeAndroidBuildHarness('cli-triple-close-boundary');
  releaseAndroidBuildRunLock(harness.context);
  const nativeLock = path.join(harness.runRoot, 'native/android-build-control.lock');
  const repositoryLock = path.join(harness.repository, 'mobile/.neryth-android-e2e.lock');
  const preload = path.join(harness.runRoot, 'native/close-fault-preload.mjs');
  fs.writeFileSync(preload, `
import fs from 'node:fs';
const target = process.env.NERYTH_TEST_EXACT_LOCK;
const commandIndex = process.argv.indexOf('acquire-run-lock');
if (!target || commandIndex < 0) throw new Error('invalid isolated close-fault preload');
process.argv[commandIndex + 4] = String(process.pid);
const originalOpen = fs.openSync.bind(fs);
const originalClose = fs.closeSync.bind(fs);
let targetFd;
let failures = 0;
fs.openSync = (candidate, ...args) => {
  const fd = originalOpen(candidate, ...args);
  if (candidate === target && targetFd === undefined) targetFd = fd;
  return fd;
};
fs.closeSync = (fd) => {
  if (fd === targetFd && failures < 3) {
    failures += 1;
    const error = new Error('injected CLI triple close EIO');
    error.code = 'EIO';
    throw error;
  }
  return originalClose(fd);
};
`, { mode: 0o600, flag: 'wx' });
  try {
    const result = spawnSync(process.execPath, [
      '--import', preload,
      path.join(repository, 'scripts/mobile-e2e/android-build-control.mjs'),
      'acquire-run-lock',
      harness.repository,
      harness.runRoot,
      harness.context.runNonce,
      '0',
      harness.context.sourceCommit,
    ], {
      encoding: 'utf8',
      env: { ...process.env, NERYTH_TEST_EXACT_LOCK: nativeLock },
      timeout: 10_000,
    });
    assert.equal(result.signal, null);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /mobile E2E Android build control failed/);
    assert.equal(fs.existsSync(nativeLock), false);
    assert.equal(fs.existsSync(repositoryLock), false);
  } finally {
    harness.cleanup();
  }
});

test('runner recovery completes an authenticated repo-lock orphan after cross-open fstat failure', (t) => {
  const harness = makeAndroidBuildHarness('repo-cross-open-persistent-fstat');
  releaseAndroidBuildRunLock(harness.context);
  const repositoryLock = path.join(harness.repository, 'mobile/.neryth-android-e2e.lock');
  const nativeLock = path.join(harness.runRoot, 'native/android-build-control.lock');
  const originalOpen = fs.openSync.bind(fs);
  const originalClose = fs.closeSync.bind(fs);
  const originalFstat = fs.fstatSync.bind(fs);
  const repositoryDescriptors = new Set();
  let remainingFailures = 6;
  t.mock.method(fs, 'openSync', (candidate, ...args) => {
    const fd = originalOpen(candidate, ...args);
    if (candidate === repositoryLock) repositoryDescriptors.add(fd);
    return fd;
  });
  t.mock.method(fs, 'closeSync', (fd) => {
    const result = originalClose(fd);
    repositoryDescriptors.delete(fd);
    return result;
  });
  t.mock.method(fs, 'fstatSync', (fd, ...args) => {
    if (repositoryDescriptors.has(fd) && remainingFailures > 0) {
      remainingFailures -= 1;
      const error = new Error('injected cross-open repository fstat EIO');
      error.code = 'EIO';
      throw error;
    }
    return originalFstat(fd, ...args);
  });
  try {
    assert.throws(
      () => acquireAndroidBuildRunLock(harness.context),
      /lock creation and cleanup both failed/,
    );
    assert.equal(remainingFailures, 0);
    assert.equal(fs.existsSync(repositoryLock), true);
    assert.equal(fs.existsSync(nativeLock), false);
    assert.equal(recoverAndroidBuildAcquireFailure(harness.context).status, 'RECOVERED');
    assert.equal(fs.existsSync(repositoryLock), false);
    assert.equal(acquireAndroidBuildRunLock(harness.context).status, 'ACQUIRED');
  } finally {
    harness.cleanup();
  }
});

test('recover-acquire-failure CLI removes an exact local-only record', () => {
  const harness = makeAndroidBuildHarness('recover-acquire-cli');
  const repositoryLock = path.join(harness.repository, 'mobile/.neryth-android-e2e.lock');
  const nativeLock = path.join(harness.runRoot, 'native/android-build-control.lock');
  fs.unlinkSync(repositoryLock);
  try {
    const result = spawnSync(process.execPath, [
      path.join(repository, 'scripts/mobile-e2e/android-build-control.mjs'),
      'recover-acquire-failure',
      harness.repository,
      harness.runRoot,
      harness.context.runNonce,
      String(process.pid),
      harness.context.sourceCommit,
    ], { encoding: 'utf8', timeout: 10_000 });
    assert.equal(result.signal, null);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { status: 'RECOVERED' });
    assert.equal(fs.existsSync(nativeLock), false);
    assert.equal(fs.existsSync(repositoryLock), false);
  } finally {
    harness.cleanup();
  }
});

test('failed-acquire recovery removes only exact authenticated partial records', () => {
  const harness = makeAndroidBuildHarness('authenticated-acquire-recovery');
  releaseAndroidBuildRunLock(harness.context);
  const repositoryLock = path.join(harness.repository, 'mobile/.neryth-android-e2e.lock');
  const nativeLock = path.join(harness.runRoot, 'native/android-build-control.lock');
  acquireAndroidBuildRunLock(harness.context);
  fs.unlinkSync(repositoryLock);
  try {
    assert.equal(recoverAndroidBuildAcquireFailure(harness.context).status, 'RECOVERED');
    assert.equal(fs.existsSync(nativeLock), false);
    assert.equal(recoverAndroidBuildAcquireFailure(harness.context).status, 'ALREADY_RECOVERED');

    fs.writeFileSync(nativeLock, '{"foreign":true}\n', { mode: 0o600, flag: 'wx' });
    assert.throws(
      () => recoverAndroidBuildAcquireFailure(harness.context),
      /invalid or foreign/,
    );
    assert.deepEqual(fs.readFileSync(nativeLock), Buffer.from('{"foreign":true}\n'));
  } finally {
    harness.cleanup();
  }
});

test('Android release closes a directory fd after triple close EIO and remains retryable', (t) => {
  const harness = makeAndroidBuildHarness('release-directory-triple-close');
  const nativeRoot = path.join(harness.runRoot, 'native');
  const repositoryLock = path.join(harness.repository, 'mobile/.neryth-android-e2e.lock');
  const originalOpen = fs.openSync.bind(fs);
  const originalClose = fs.closeSync.bind(fs);
  const originalFstat = fs.fstatSync.bind(fs);
  let directoryFd;
  let closeErrors = 0;
  t.mock.method(fs, 'openSync', (candidate, ...args) => {
    const fd = originalOpen(candidate, ...args);
    if (candidate === nativeRoot && directoryFd === undefined) directoryFd = fd;
    return fd;
  });
  t.mock.method(fs, 'closeSync', (fd) => {
    if (fd === directoryFd && closeErrors < 3) {
      closeErrors += 1;
      const error = new Error(`injected native release directory close EIO ${closeErrors}`);
      error.code = 'EIO';
      throw error;
    }
    return originalClose(fd);
  });
  try {
    assert.throws(
      () => releaseAndroidBuildRunLock(harness.context),
      /descriptor native release directory remains OPEN/,
    );
    assert.equal(closeErrors, 3);
    assert.throws(() => originalFstat(directoryFd), /EBADF/);
    assert.equal(fs.existsSync(repositoryLock), true);
    assert.equal(releaseAndroidBuildRunLock(harness.context).status, 'RELEASED');
  } finally {
    harness.cleanup();
  }
});

test('Android Gradle template provenance binds Expo 57.0.19 and exact CNG source inventory', () => {
  const { manifest, entry, unmodified, patched } = derivedExpo57BuildTemplate;
  const expectedSources = new Map(manifest.cng.inputs.map((input) => [
    input.relativePath,
    input.sha256,
  ]));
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
  assert.equal(manifest.expo.version, '57.0.19');
  assert.equal(entry.length, 8188);
  assert.equal(crypto.createHash('sha256').update(entry).digest('hex'), manifest.expo.templateTarball.entrySha256);
  assert.equal(unmodified.length, manifest.cng.output.bytes);
  assert.equal(crypto.createHash('sha256').update(unmodified).digest('hex'), manifest.cng.output.sha256);
  assert.equal(patched.length, manifest.patch.outputBytes);
  assert.equal(crypto.createHash('sha256').update(patched).digest('hex'), manifest.patch.outputSha256);
  assert.deepEqual(expo57BuildGradleFixture(), unmodified);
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

test('locked Expo CNG emits the byte-exact derived Android Gradle template', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-cng-'));
  const sourceMobile = path.join(repository, 'mobile');
  const project = path.join(root, 'mobile');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.cpSync(sourceMobile, project, {
    recursive: true,
    filter: (source) => {
      const relative = path.relative(sourceMobile, source);
      return relative !== 'node_modules' && !relative.startsWith(`node_modules${path.sep}`)
        && relative !== 'android' && !relative.startsWith(`android${path.sep}`)
        && relative !== 'ios' && !relative.startsWith(`ios${path.sep}`);
    },
  });
  fs.symlinkSync(path.join(sourceMobile, 'node_modules'), path.join(project, 'node_modules'), 'dir');
  const result = spawnSync('npx', [
    'expo', 'prebuild', '--clean', '--platform', 'android', '--no-install',
  ], {
    cwd: project,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, EXPO_NO_GIT_STATUS: '1' },
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.deepEqual(
    fs.readFileSync(path.join(project, 'android/app/build.gradle')),
    derivedExpo57BuildTemplate.unmodified,
  );
});

test('embedded Debug bundle accepts only the pinned Expo 57 template and is byte-idempotent', () => {
  const harness = makeAndroidBuildHarness('pinned');
  const { file } = harness;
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
  const { file } = harness;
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

test('embedded Debug bundle recovers the first patch-temp fstat failure without an orphan', (t) => {
  const harness = makeAndroidBuildHarness('patch-temp-first-fstat');
  const originalOpen = fs.openSync.bind(fs);
  const originalFstat = fs.fstatSync.bind(fs);
  let tempFd;
  let injected = false;
  t.mock.method(fs, 'openSync', (candidate, ...args) => {
    const fd = originalOpen(candidate, ...args);
    if (typeof candidate === 'string'
      && path.basename(candidate).startsWith('.build.gradle.neryth-e2e-')) tempFd = fd;
    return fd;
  });
  t.mock.method(fs, 'fstatSync', (fd, ...args) => {
    if (!injected && fd === tempFd) {
      injected = true;
      const error = new Error('injected first patch temp fstat failure');
      error.code = 'EIO';
      throw error;
    }
    return originalFstat(fd, ...args);
  });
  try {
    assert.equal(enableEmbeddedDebugBundle(harness.file).status, 'PATCHED');
    assert.equal(injected, true);
    assert.deepEqual(atomicTempNames(harness.root), []);
    assert.throws(() => originalFstat(tempFd), /EBADF/);
  } finally {
    harness.cleanup();
  }
});

test('embedded Debug rollback recovers the first rollback-temp fstat failure', (t) => {
  const harness = makeAndroidBuildHarness('rollback-temp-first-fstat');
  const original = expo57BuildGradleFixture();
  const originalOpen = fs.openSync.bind(fs);
  const originalFstat = fs.fstatSync.bind(fs);
  const originalFsync = fs.fsyncSync.bind(fs);
  let tempCount = 0;
  let rollbackFd;
  let injected = false;
  let syncCalls = 0;
  t.mock.method(fs, 'openSync', (candidate, ...args) => {
    const fd = originalOpen(candidate, ...args);
    if (typeof candidate === 'string'
      && path.basename(candidate).startsWith('.build.gradle.neryth-e2e-')) {
      tempCount += 1;
      if (tempCount === 2) rollbackFd = fd;
    }
    return fd;
  });
  t.mock.method(fs, 'fstatSync', (fd, ...args) => {
    if (!injected && fd === rollbackFd) {
      injected = true;
      const error = new Error('injected first rollback temp fstat failure');
      error.code = 'EIO';
      throw error;
    }
    return originalFstat(fd, ...args);
  });
  t.mock.method(fs, 'fsyncSync', (fd) => {
    syncCalls += 1;
    if (syncCalls === 2) {
      const error = new Error('injected commit parent fsync failure');
      error.code = 'EIO';
      throw error;
    }
    return originalFsync(fd);
  });
  try {
    assert.throws(() => enableEmbeddedDebugBundle(harness.file), /original bytes were restored/);
    assert.equal(injected, true);
    assert.deepEqual(fs.readFileSync(harness.file), original);
    assert.deepEqual(atomicTempNames(harness.root), []);
    assert.throws(() => originalFstat(rollbackFd), /EBADF/);
  } finally {
    harness.cleanup();
  }
});

test('embedded Debug bundle removes a patch temp after persistent initial fstat failure', (t) => {
  const harness = makeAndroidBuildHarness('patch-temp-persistent-fstat');
  const original = expo57BuildGradleFixture();
  const fault = injectPersistentInitialFstat(
    t,
    (candidate) => typeof candidate === 'string'
      && path.basename(candidate).startsWith('.build.gradle.neryth-e2e-'),
  );
  try {
    assert.throws(
      () => enableEmbeddedDebugBundle(harness.file),
      /created-but-unverified temporary file|could not identify patch temporary file/,
    );
    assert.equal(fault.failures, 3);
    assert.throws(() => fault.originalFstat(fault.initialFd), /EBADF/);
    assert.deepEqual(fs.readFileSync(harness.file), original);
    assert.deepEqual(atomicTempNames(harness.root), []);
    assert.equal(enableEmbeddedDebugBundle(harness.file).status, 'PATCHED');
  } finally {
    harness.cleanup();
  }
});

test('embedded Debug rollback removes its temp after persistent initial fstat failure', (t) => {
  const harness = makeAndroidBuildHarness('rollback-temp-persistent-fstat');
  const originalFsync = fs.fsyncSync.bind(fs);
  let tempCreates = 0;
  let syncCalls = 0;
  const fault = injectPersistentInitialFstat(t, (candidate) => {
    if (typeof candidate !== 'string'
      || !path.basename(candidate).startsWith('.build.gradle.neryth-e2e-')) return false;
    tempCreates += 1;
    return tempCreates === 2;
  });
  t.mock.method(fs, 'fsyncSync', (fd) => {
    syncCalls += 1;
    if (syncCalls === 2) {
      const error = new Error('injected commit parent fsync failure before persistent rollback fstat');
      error.code = 'EIO';
      throw error;
    }
    return originalFsync(fd);
  });
  try {
    let failure;
    try {
      enableEmbeddedDebugBundle(harness.file);
      assert.fail('expected rollback temp identity failure');
    } catch (error) {
      failure = error;
    }
    assert.equal(fault.failures, 3);
    assert.throws(() => fault.originalFstat(fault.initialFd), /EBADF/);
    assert.equal(failure.finalState, 'PATCHED_COMMIT_UNVERIFIED');
    assert.deepEqual(atomicTempNames(harness.root), []);
    assert.equal(
      crypto.createHash('sha256').update(fs.readFileSync(harness.file)).digest('hex'),
      derivedExpo57BuildTemplate.manifest.patch.outputSha256,
    );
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

test('embedded Debug bundle closes the final parent fd after two consecutive close errors', (t) => {
  const harness = makeAndroidBuildHarness('parent-double-close');
  const parentStat = fs.lstatSync(harness.root);
  const originalClose = fs.closeSync.bind(fs);
  const originalFstat = fs.fstatSync.bind(fs);
  let parentFd;
  let injected = 0;
  t.mock.method(fs, 'closeSync', (fd) => {
    const stat = originalFstat(fd);
    if (stat.dev === parentStat.dev && stat.ino === parentStat.ino && injected < 2) {
      parentFd = fd;
      injected += 1;
      const error = new Error(`injected final parent close failure ${injected}`);
      error.code = 'EIO';
      throw error;
    }
    return originalClose(fd);
  });
  try {
    let error;
    try {
      enableEmbeddedDebugBundle(harness.file);
      assert.fail('expected recovered close errors to remain visible');
    } catch (caught) {
      error = caught;
    }
    assert.equal(error.finalState, 'PATCHED');
    assert.equal(injected, 2);
    assert.match(String(error), /recovered close errors for bound parent directory/);
    assert.throws(() => originalFstat(parentFd), /EBADF/);
  } finally {
    harness.cleanup();
  }
});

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

test('ALREADY_PATCHED is explicitly a cooperative sampled observation, not a same-UID attestation', (t) => {
  const harness = makeAndroidBuildHarness('already-sampled-boundary');
  const original = expo57BuildGradleFixture();
  assert.equal(enableEmbeddedDebugBundle(harness.file).status, 'PATCHED');
  harness.rebind();
  const targetStat = fs.lstatSync(harness.file);
  const repositoryLock = path.join(harness.repository, 'mobile/.neryth-android-e2e.lock');
  const nativeLock = path.join(harness.runRoot, 'native/android-build-control.lock');
  const originalClose = fs.closeSync.bind(fs);
  const originalFstat = fs.fstatSync.bind(fs);
  let rewritten = false;
  t.mock.method(fs, 'closeSync', (fd) => {
    const stat = originalFstat(fd);
    const result = originalClose(fd);
    if (!rewritten && stat.dev === targetStat.dev && stat.ino === targetStat.ino) {
      assert.equal(fs.existsSync(repositoryLock), true);
      assert.equal(fs.existsSync(nativeLock), true);
      rewritten = true;
      fs.writeFileSync(harness.file, original);
    }
    return result;
  });
  try {
    assert.equal(enableEmbeddedDebugBundle(harness.file).status, 'ALREADY_PATCHED');
    assert.equal(rewritten, true);
    assert.deepEqual(fs.readFileSync(harness.file), original);
    const control = read('scripts/mobile-e2e/android-build-control.mjs');
    assert.match(control, /ALREADY_PATCHED, like PATCHED below, is only the last verified observation/);
    assert.match(control, /not an authorization token or a[\s\S]*durable integrity attestation/);
  } finally {
    harness.cleanup();
  }
});

test('pre-AVD cleanup binds ABSENT to the exact run-owned identity path', (t) => {
  const nonce = 'bf47f59806dc8f28b96f984bac8be975';
  const runRoot = `/private/tmp/neryth-mobile-e2e.${nonce}`;
  const nativeDirectory = path.join(runRoot, 'native');
  fs.mkdirSync(nativeDirectory, { recursive: true, mode: 0o700 });
  fs.chmodSync(runRoot, 0o700);
  fs.chmodSync(nativeDirectory, 0o700);
  const previousProfile = process.env.NERYTH_MOBILE_E2E_DEVICE_PROFILE;
  process.env.NERYTH_MOBILE_E2E_DEVICE_PROFILE = 'phone';
  t.after(() => {
    if (previousProfile === undefined) delete process.env.NERYTH_MOBILE_E2E_DEVICE_PROFILE;
    else process.env.NERYTH_MOBILE_E2E_DEVICE_PROFILE = previousProfile;
  });
  t.after(() => fs.rmSync(runRoot, { recursive: true, force: true }));
  const cleanup = cleanupAndroidEmulator(path.join(nativeDirectory, 'android-emulator.json'));
  const port = 5570;
  assert.deepEqual(cleanup, {
    status: 'ABSENT', runNonce: nonce,
    deviceProfile: 'phone',
    avdName: `neryth_e2e_${nonce}_phone`, serial: `emulator-${port}`,
    adbServer: 'NOT_STARTED',
  });
  const cleanupFile = path.join(nativeDirectory, 'android-emulator-cleanup.json');
  fs.writeFileSync(cleanupFile, `${JSON.stringify(cleanup)}\n`, { mode: 0o600 });
  assert.deepEqual(validateAndroidCleanupReceipt(cleanupFile, path.join(nativeDirectory, 'android-emulator.json')), cleanup);

  fs.mkdirSync(path.join(runRoot, 'android-avd'), { mode: 0o700 });
  assert.throws(
    () => cleanupAndroidEmulator(path.join(nativeDirectory, 'android-emulator.json')),
    /resources exist without an identity/,
  );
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
  assert.match(runner, /const slots=16;/);
  assert.match(runner, /"\$port" -le 5584/);
  assert.match(runner, /qemu\/darwin-aarch64\/qemu-system-aarch64/);
  assert.match(runner, /mobile_e2e_pid_identity "\$emulator_pid" "\$qemu_binary"/);
  assert.match(runner, /export ANDROID_AVD_HOME="\$avd_home"/);
  assert.doesNotMatch(runner, /\.android\/avd|~\/\.android/);
  assert.match(runner, /reverse "tcp:\$NERYTH_MOBILE_E2E_GATEWAY_PORT"/);
  assert.match(runner, /https:\/\/127\.0\.0\.1:\$NERYTH_MOBILE_E2E_GATEWAY_PORT\//);
  assert.match(runner, /run_maestro_command --device "\$serial"/);
  assert.match(runner, /EXPO_PUBLIC_NERYTH_ANDROID_E2E_EMBEDDED_DEBUG='NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG'/);
  assert.match(runner, /NERYTH_MOBILE_E2E_ANDROID_BUNDLE_SENTINEL='NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE_BUILD'/);
  assert.match(
    runner,
    /android-build-template-provenance\.mjs" "\$repository_root"[\s\\\n]*>"\$native_dir\/android-build-template-provenance\.json"/,
    'Android runner must materialize exact Expo CNG provenance before prebuild',
  );
  const acquireOffset = runner.indexOf('acquire-run-lock');
  const provenanceOffset = runner.indexOf('android-build-template-provenance.mjs');
  const prebuildOffset = runner.indexOf('npx expo prebuild --clean --platform android');
  const bindOffset = runner.indexOf('bind-build-target');
  const patchOffset = runner.indexOf('enable-embedded-debug');
  const releaseOffset = runner.indexOf('release-run-lock');
  const recoveryOffset = runner.indexOf('recover-acquire-failure');
  const exitTrapOffset = runner.indexOf("trap 'original_status=$?; trap - EXIT; cleanup");
  assert.ok(acquireOffset > 0 && acquireOffset < provenanceOffset && provenanceOffset < prebuildOffset);
  assert.ok(bindOffset > prebuildOffset && bindOffset < patchOffset);
  assert.ok(releaseOffset > 0 && releaseOffset < acquireOffset);
  assert.equal(runner.indexOf('release-run-lock', releaseOffset + 1), -1);
  assert.ok(recoveryOffset > releaseOffset && recoveryOffset < acquireOffset);
  assert.equal(runner.indexOf('recover-acquire-failure', recoveryOffset + 1), -1);
  assert.ok(exitTrapOffset > releaseOffset && exitTrapOffset < acquireOffset);
  assert.match(
    runner.slice(runner.indexOf('cleanup() {'), exitTrapOffset),
    /release_android_build_lock \|\| build_lock_status=1/,
  );
  assert.match(
    runner.slice(runner.indexOf('cleanup() {'), exitTrapOffset),
    /Android cleanup failed: emulator=%s nativeTree=%s buildLock=%s/,
    'cleanup failure evidence must identify the failing owned-resource lane without exposing paths',
  );
  assert.match(runner, /cleanup_android_emulator\(\) \{[\s\S]*for attempt in 1 2 3; do[\s\S]*android-emulator-control\.mjs" cleanup[\s\S]*return 0[\s\S]*return 1[\s\S]*\}/);
  assert.match(runner, /cleanup_generated_android_tree\(\) \{[\s\S]*for attempt in 1 2 3; do[\s\S]*generated-android-control\.mjs" cleanup[\s\S]*return 0[\s\S]*return 1[\s\S]*\}/);
  const releaseFunction = runnerReleaseFunctionSource();
  assert.match(releaseFunction, /for attempt in 1 2 3/);
  assert.equal((releaseFunction.match(/release-run-lock/g) ?? []).length, 1);
  assert.match(releaseFunction, /authenticated release attempt %s\/3/);
  assert.match(releaseFunction, /authenticated release exhausted 3\/3 attempts/);
  for (const requiredAbsentPath of [
    'mobile/.neryth-android-e2e.lock',
    'android-build-control.lock',
    'android-build-target.json',
  ]) assert.match(releaseFunction, new RegExp(requiredAbsentPath.replaceAll('.', '\\.')));
  assert.match(
    runner.slice(acquireOffset),
    /app:assembleDebug[\s\S]*app:assembleRelease app:bundleRelease[\s\S]*android-release-scan\.mjs[\s\S]*run_maestro_command --device/,
  );
  assert.match(runner, /-PreactNativeArchitectures=arm64-v8a/);
  assert.match(
    runner,
    /NODE_ENV=production \.\/gradlew --no-daemon --stacktrace -PreactNativeArchitectures=arm64-v8a app:assembleRelease app:bundleRelease/,
    'the release boundary must build only the exact arm64 emulator ABI to keep the disposable native lane bounded',
  );
  assert.match(runner, /build_lock_acquired=1/);
  assert.match(runner, /\[\[ "\$build_lock_acquired" == 1 \]\]/);
  assert.match(
    runner,
    /else\n\s+run_bounded_process "\$android_adb_timeout_seconds" node[\s\\n]+"\$script_dir\/android-build-control\.mjs" recover-acquire-failure/,
  );
  assert.doesNotMatch(
    runner,
    /rg -F 'android:debuggable="false"'/,
    'release validation must accept apkanalyzer omitting an explicitly false debuggable attribute',
  );
  assert.match(runner, /index\.android\.release\.bundle/);
  assert.match(runner, /android-release-scan\.mjs" create/);
  assert.match(runner, /android-debug-scan\.mjs" create/);
  assert.match(runner, /--manifest-output "\$native_dir\/android-debug-manifest\.xml"/);
  assert.match(runner, /--network-output "\$native_dir\/android-debug-network-security\.xml"/);
  assert.match(runner, /--ca-output "\$native_dir\/android-debug-ca\.crt"/);
  assert.match(runner, /--native-inventory-output "\$native_dir\/android-native-libs-sha256\.json"/);
  assert.match(runner, /--bundle-output "\$native_dir\/index\.android\.bundle"/);
  assert.doesNotMatch(runner, /execFileSync\('unzip'/);
  const debugScanOffset = runner.indexOf('android-debug-scan.mjs" create');
  const markerOffset = runner.indexOf('for marker in NERYTH_DISPOSABLE_MOBILE_E2E');
  assert.ok(debugScanOffset > 0 && markerOffset > debugScanOffset);
  assert.doesNotMatch(runner.slice(0, markerOffset), /unzip -p[^\n]*index\.android\.bundle/);
  assert.doesNotMatch(runner.slice(debugScanOffset, markerOffset), /unzip -Z1|unzip -p/);
  assert.match(runner, /neryth-debug\.apk/);
  assert.match(read('scripts/mobile-e2e/android-debug-scan.mjs'), /attributes\['android:debuggable'\] !== 'true'/);
  assert.match(read('scripts/mobile-e2e/android-debug-scan.mjs'), /native libraries are not exact arm64-v8a-only evidence/);
  assert.match(runner, /nativeAbis: \['arm64-v8a'\]/);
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
