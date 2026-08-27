#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const NONCE = /^[0-9a-f]{32,64}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const SDK_ROOT = '/opt/homebrew/share/android-commandlinetools';
const QEMU_BINARY = path.join(
  SDK_ROOT,
  'emulator/qemu/darwin-aarch64/qemu-system-aarch64',
);

function androidPort(runNonce) {
  return 5554 + ((Number.parseInt(runNonce.slice(0, 8), 16) % 16) * 2);
}

function run(file, args, options = {}) {
  return execFileSync(file, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  }).trim();
}

function readOwnedFile(file, maximumSize, label) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maximumSize) {
    throw new Error(`${label} is unsafe`);
  }
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
    throw new Error(`${label} is not owned by the current user`);
  }
  if ((stat.mode & 0o777) !== 0o600) throw new Error(`${label} must have mode 600`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function readAndroidIdentity(file) {
  if (!path.isAbsolute(file)) throw new Error('Android identity path must be absolute');
  const value = readOwnedFile(file, 8192, 'Android identity file');
  const expectedRoot = `/private/tmp/neryth-mobile-e2e.${value.runNonce}`;
  const expectedName = `neryth_e2e_${value.runNonce}_${value.deviceProfile}`;
  const expectedHome = path.join(expectedRoot, 'android-avd');
  const exactKeys = JSON.stringify(Object.keys(value).sort()) === JSON.stringify([
    'adbBinary', 'adbServerOwned', 'avdHome', 'avdName', 'avdPath', 'deviceProfile',
    'emulatorBinary', 'emulatorPid', 'emulatorProcessIdentity', 'port', 'runNonce',
    'runRoot', 'schemaVersion', 'sdkRoot', 'serial',
  ]);
  if (!exactKeys || value.schemaVersion !== 2 || !NONCE.test(value.runNonce ?? '')
      || !['phone', 'tablet'].includes(value.deviceProfile)
      || value.runRoot !== expectedRoot || value.avdName !== expectedName
      || value.avdHome !== expectedHome || value.avdPath !== path.join(expectedHome, `${expectedName}.avd`)
      || value.sdkRoot !== SDK_ROOT
      || value.adbBinary !== path.join(SDK_ROOT, 'platform-tools/adb')
      || value.emulatorBinary !== path.join(SDK_ROOT, 'emulator/emulator')
      || !Number.isInteger(value.port) || value.port < 5554 || value.port > 5584 || value.port % 2 !== 0
      || value.serial !== `emulator-${value.port}`
      || (value.emulatorPid !== null && (!Number.isInteger(value.emulatorPid) || value.emulatorPid < 1))
      || (value.emulatorProcessIdentity !== null && !SHA256.test(value.emulatorProcessIdentity))
      || typeof value.adbServerOwned !== 'boolean') {
    throw new Error('Android identity is invalid');
  }
  return value;
}

function absentAndroidIdentity(identityFile) {
  if (!path.isAbsolute(identityFile)) throw new Error('Android identity path must be absolute');
  const match = /^\/private\/tmp\/neryth-mobile-e2e\.([0-9a-f]{32,64})\/native\/android-emulator\.json$/.exec(identityFile);
  if (!match) throw new Error('Absent Android identity path is not run-owned');
  const runNonce = match[1];
  const deviceProfile = process.env.NERYTH_MOBILE_E2E_DEVICE_PROFILE;
  if (!['phone', 'tablet'].includes(deviceProfile)) throw new Error('Absent Android identity profile is invalid');
  const runRoot = `/private/tmp/neryth-mobile-e2e.${runNonce}`;
  const nativeDirectory = path.join(runRoot, 'native');
  for (const [directory, label] of [[runRoot, 'run root'], [nativeDirectory, 'native directory']]) {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o700
        || fs.realpathSync(directory) !== directory
        || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
      throw new Error(`Absent Android identity ${label} is unsafe`);
    }
  }
  for (const candidate of [identityFile, path.join(runRoot, 'android-avd')]) {
    try {
      fs.lstatSync(candidate);
      throw new Error('Android resources exist without an identity');
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error;
    }
  }
  const port = androidPort(runNonce);
  return {
    status: 'ABSENT', runNonce,
    deviceProfile, avdName: `neryth_e2e_${runNonce}_${deviceProfile}`, serial: `emulator-${port}`,
    adbServer: 'NOT_STARTED',
  };
}

function validateAvdOwnership(identity) {
  const homeStat = fs.lstatSync(identity.avdHome);
  if (!homeStat.isDirectory() || homeStat.isSymbolicLink()
      || fs.realpathSync(identity.avdHome) !== identity.avdHome) {
    throw new Error('Android AVD home is unsafe');
  }
  if ((homeStat.mode & 0o777) !== 0o700) throw new Error('Android AVD home must have mode 700');
  if (typeof process.getuid === 'function' && homeStat.uid !== process.getuid()) {
    throw new Error('Android AVD home is not owned by the current user');
  }
  const marker = readOwnedFile(path.join(identity.avdHome, '.neryth-owned.json'), 4096, 'Android AVD marker');
  if (marker.schemaVersion !== 2 || marker.runNonce !== identity.runNonce
      || marker.deviceProfile !== identity.deviceProfile
      || marker.avdName !== identity.avdName || marker.avdPath !== identity.avdPath) {
    throw new Error('Android AVD ownership marker is invalid');
  }
}

function processIdentity(pid) {
  try {
    const processField = (field) => execFileSync('/bin/ps', [
      '-p', String(pid), '-o', `${field}=`,
    ], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).replace(/\r?\n$/, '');
    const command = processField('command');
    const started = processField('lstart');
    const pgid = processField('pgid').trim();
    return {
      command,
      digest: crypto.createHash('sha256')
        .update(`${pid}\0${pgid}\0${started}\0${command}`)
        .digest('hex'),
    };
  } catch {
    return null;
  }
}

export function inspectAndroidProcessIdentity(pid) {
  return processIdentity(pid);
}

export function isExactAndroidEmulatorProcess(identity, observed) {
  if (!observed || observed.digest !== identity.emulatorProcessIdentity) return false;
  const prefix = `${QEMU_BINARY} @${identity.avdName} `;
  const port = new RegExp(`(?:^|\\s)-port\\s+${identity.port}(?:\\s|$)`);
  return observed.command.startsWith(prefix) && port.test(observed.command);
}

function defaultInspectDevice(identity) {
  try {
    if (run(identity.adbBinary, ['-s', identity.serial, 'get-state']) !== 'device') return { connected: false };
    const avdName = run(identity.adbBinary, ['-s', identity.serial, 'emu', 'avd', 'name'])
      .split(/\r?\n/)[0];
    return { connected: true, avdName };
  } catch {
    return { connected: false };
  }
}

function defaultStopProcess(identity) {
  if (identity.emulatorPid === null) return;
  let observed = processIdentity(identity.emulatorPid);
  if (!observed) return;
  if (!isExactAndroidEmulatorProcess(identity, observed)) {
    throw new Error('Refusing to stop a reused or mismatched Android emulator PID');
  }
  process.kill(identity.emulatorPid, 'SIGTERM');
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (!processIdentity(identity.emulatorPid)) return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  observed = processIdentity(identity.emulatorPid);
  if (!isExactAndroidEmulatorProcess(identity, observed)) {
    throw new Error('Android emulator PID identity changed before forced stop');
  }
  process.kill(identity.emulatorPid, 'SIGKILL');
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (!processIdentity(identity.emulatorPid)) return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  throw new Error('Android emulator PID remained alive after forced stop');
}

const defaultDependencies = {
  inspectDevice: defaultInspectDevice,
  removeReverse: (identity) => run(identity.adbBinary, ['-s', identity.serial, 'reverse', '--remove-all']),
  requestEmulatorKill: (identity) => run(identity.adbBinary, ['-s', identity.serial, 'emu', 'kill']),
  stopProcess: defaultStopProcess,
  removeAvdHome: (identity) => fs.rmSync(identity.avdHome, { recursive: true, force: false }),
  listDevices: (identity) => run(identity.adbBinary, ['devices']).split(/\r?\n/)
    .slice(1).filter((line) => line.trim() !== ''),
  killAdbServer: (identity) => run(identity.adbBinary, ['kill-server']),
};

export function cleanupAndroidEmulator(identityFile, dependencies = defaultDependencies) {
  if (!fs.existsSync(identityFile)) return absentAndroidIdentity(identityFile);
  const identity = readAndroidIdentity(identityFile);
  const avdHomePresent = fs.existsSync(identity.avdHome);
  if (avdHomePresent) validateAvdOwnership(identity);
  const device = dependencies.inspectDevice(identity);
  const exactDeviceConnected = device.connected && device.avdName === identity.avdName;
  const cleanupErrors = [];
  // A serial can be reused after the run-owned emulator exits. Never send
  // console or reverse commands to a device whose AVD identity does not match;
  // the separately pinned QEMU PID and marked AVD home remain safe to clean.
  if (exactDeviceConnected) {
    try { dependencies.removeReverse(identity); } catch (error) { cleanupErrors.push(error); }
  }
  // A PID identity failure is a hard boundary: do not remove files that may
  // still be in use by a process we cannot prove belongs to this run. Stop the
  // authenticated PID before asking the emulator console to exit; otherwise a
  // fast console shutdown can let the OS reuse the PID before it is verified.
  dependencies.stopProcess(identity);
  if (exactDeviceConnected) {
    const remainingDevice = dependencies.inspectDevice(identity);
    if (remainingDevice.connected && remainingDevice.avdName === identity.avdName) {
      try { dependencies.requestEmulatorKill(identity); } catch (error) { cleanupErrors.push(error); }
    }
  }
  if (avdHomePresent) {
    try { dependencies.removeAvdHome(identity); } catch (error) { cleanupErrors.push(error); }
  }
  if (fs.existsSync(identity.avdHome)) cleanupErrors.push(new Error('Run-owned Android AVD home remains after cleanup'));
  let adbServer = 'PRESERVED';
  if (identity.adbServerOwned) {
    try {
      const otherDevices = dependencies.listDevices(identity);
      if (otherDevices.length === 0) {
        dependencies.killAdbServer(identity);
        adbServer = 'STOPPED';
      }
    } catch (error) { cleanupErrors.push(error); }
  }
  if (cleanupErrors.length > 0) {
    throw new Error(`Android cleanup completed with ${cleanupErrors.length} owned-resource error(s)`);
  }
  return {
    status: 'DELETED',
    runNonce: identity.runNonce,
    deviceProfile: identity.deviceProfile,
    avdName: identity.avdName,
    serial: identity.serial,
    adbServer,
  };
}

export function validateAndroidCleanupReceipt(
  cleanupFile,
  identityFile,
  dependencies = {
    inspectDevice: defaultInspectDevice,
    inspectProcess: processIdentity,
  },
) {
  const cleanup = readOwnedFile(cleanupFile, 4096, 'Android cleanup receipt');
  const exactKeys = JSON.stringify(Object.keys(cleanup).sort())
    === JSON.stringify(['adbServer', 'avdName', 'deviceProfile', 'runNonce', 'serial', 'status']);
  if (!fs.existsSync(identityFile)) {
    const expected = absentAndroidIdentity(identityFile);
    if (!exactKeys || cleanup.status !== expected.status
        || cleanup.runNonce !== expected.runNonce || cleanup.deviceProfile !== expected.deviceProfile
        || cleanup.avdName !== expected.avdName || cleanup.serial !== expected.serial
        || cleanup.adbServer !== expected.adbServer) {
      throw new Error('Android cleanup receipt is invalid');
    }
    return cleanup;
  }
  const identity = readAndroidIdentity(identityFile);
  if (!exactKeys || cleanup.status !== 'DELETED'
      || cleanup.runNonce !== identity.runNonce || cleanup.avdName !== identity.avdName
      || cleanup.deviceProfile !== identity.deviceProfile
      || cleanup.serial !== identity.serial || !['PRESERVED', 'STOPPED'].includes(cleanup.adbServer)) {
    throw new Error('Android cleanup receipt is invalid');
  }
  if (fs.existsSync(identity.avdHome)) {
    throw new Error('Android cleanup receipt cannot attest a remaining AVD home');
  }
  const observed = identity.emulatorPid === null ? null : dependencies.inspectProcess(identity.emulatorPid);
  if (observed && isExactAndroidEmulatorProcess(identity, observed)) {
    throw new Error('Android cleanup receipt cannot attest a running exact emulator');
  }
  const device = dependencies.inspectDevice(identity);
  if (device.connected && device.avdName === identity.avdName) {
    throw new Error('Android cleanup receipt cannot attest a connected exact emulator');
  }
  return cleanup;
}

try {
  if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [command, identityFile, cleanupFile] = process.argv.slice(2);
    let result;
    if (command === 'cleanup' && cleanupFile === undefined) {
      result = cleanupAndroidEmulator(identityFile);
    } else if (command === 'verify-cleanup' && cleanupFile !== undefined) {
      result = validateAndroidCleanupReceipt(cleanupFile, identityFile);
    } else {
      throw new Error('Usage: android-emulator-control.mjs cleanup <absolute-identity-file> | verify-cleanup <absolute-identity-file> <absolute-cleanup-file>');
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
  }
} catch (error) {
  process.stderr.write(`mobile E2E Android emulator control failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exitCode = 1;
}
