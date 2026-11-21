#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const NONCE = /^[0-9a-f]{32,64}$/;
const UDID = /^[0-9A-F]{8}-[0-9A-F-]{27}$/;
const NAME = /^Neryth-Mobile-E2E-(phone|tablet)-([0-9a-f]{12})$/;
const DEVICE_TYPES = Object.freeze({
  phone: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro',
  tablet: 'com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M5-12GB',
});

function run(args, options = {}) {
  return execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options }).trim();
}

function readIdentity(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096
      || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o600) {
    throw new Error('Simulator identity file is unsafe');
  }
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  const exactKeys = JSON.stringify(Object.keys(value).sort()) === JSON.stringify([
    'deviceProfile', 'deviceType', 'name', 'runNonce', 'runtime', 'schemaVersion', 'udid',
  ]);
  if (!exactKeys || value.schemaVersion !== 2 || !NONCE.test(value.runNonce) || !UDID.test(value.udid)
      || !['phone', 'tablet'].includes(value.deviceProfile)
      || !NAME.test(value.name)
      || value.name !== `Neryth-Mobile-E2E-${value.deviceProfile}-${value.runNonce.slice(0, 12)}`
      || value.deviceType !== DEVICE_TYPES[value.deviceProfile]
      || typeof value.runtime !== 'string' || !value.runtime.startsWith('com.apple.CoreSimulator.SimRuntime.iOS-')) {
    throw new Error('Simulator identity is invalid');
  }
  const expectedPath = `/private/tmp/neryth-mobile-e2e.${value.runNonce}/native/simulator.json`;
  const absolutePath = path.resolve(file);
  if (absolutePath !== expectedPath || fs.realpathSync.native(file) !== expectedPath) {
    throw new Error('Simulator identity path is not owned by the exact disposable run');
  }
  const runRoot = path.dirname(path.dirname(expectedPath));
  const nativeRoot = path.dirname(expectedPath);
  const runRootStat = fs.lstatSync(runRoot);
  const nativeRootStat = fs.lstatSync(nativeRoot);
  if (!runRootStat.isDirectory() || runRootStat.isSymbolicLink()
      || !nativeRootStat.isDirectory() || nativeRootStat.isSymbolicLink()
      || runRootStat.uid !== process.getuid() || nativeRootStat.uid !== process.getuid()
      || (runRootStat.mode & 0o777) !== 0o700 || (nativeRootStat.mode & 0o777) !== 0o700) {
    throw new Error('Simulator identity path is not owned by the exact disposable run');
  }
  return value;
}

function allDevices() {
  const value = JSON.parse(run(['list', 'devices', '-j']));
  return Object.values(value.devices).flat();
}

function cleanup(file) {
  if (!fs.existsSync(file)) return { status: 'ABSENT' };
  const identity = readIdentity(file);
  const device = allDevices().find((candidate) => candidate.udid === identity.udid);
  if (device && device.name !== identity.name) throw new Error('Refusing simulator cleanup after identity mismatch');
  if (device) {
    try { run(['shutdown', identity.udid]); } catch (error) {
      if (!String(error).includes('current state: Shutdown')) throw error;
    }
    run(['delete', identity.udid]);
  }
  if (allDevices().some((candidate) => candidate.udid === identity.udid || candidate.name === identity.name)) {
    throw new Error('Run-owned simulator remains after cleanup');
  }
  return { status: device ? 'DELETED' : 'ABSENT', ...identity };
}

try {
  const [command, identityPath] = process.argv.slice(2);
  if (command !== 'cleanup' || !identityPath || !path.isAbsolute(identityPath)) {
    throw new Error('Usage: simulator-control.mjs cleanup <absolute-identity-file>');
  }
  process.stdout.write(`${JSON.stringify(cleanup(identityPath))}\n`);
} catch (error) {
  process.stderr.write(`mobile E2E simulator control failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exitCode = 1;
}
