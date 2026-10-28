#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const directory = path.dirname(fileURLToPath(import.meta.url));
const MAX_JSON = 1024 * 1024;
const DEVICE_TYPES = Object.freeze({
  phone: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro',
  tablet: 'com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M5-12GB',
});
const fail = () => { throw new Error('IOS_AUTOFILL_SETUP_REJECTED'); };
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());

function parse(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_JSON) fail();
  try { return JSON.parse(bytes.toString('utf8')); } catch { return fail(); }
}

function validateIdentity(identity, nonce, allowRedactedUdid = false) {
  if (typeof nonce !== 'string' || !/^[0-9a-f]{32,64}$/.test(nonce)
      || !exact(identity, ['schemaVersion', 'runNonce', 'deviceProfile', 'udid', 'name', 'runtime', 'deviceType'])
      || identity.schemaVersion !== 2 || identity.runNonce !== nonce
      || typeof identity.udid !== 'string'
      || (!/^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/.test(identity.udid)
        && !(allowRedactedUdid && /^\[REDACTED_ID:[0-9a-f]{12}\]$/.test(identity.udid)))
      || typeof identity.deviceProfile !== 'string'
      || !Object.hasOwn(DEVICE_TYPES, identity.deviceProfile)
      || identity.name !== `Neryth-Mobile-E2E-${identity.deviceProfile}-${nonce.slice(0, 12)}`
      || identity.deviceType !== DEVICE_TYPES[identity.deviceProfile]
      || identity.runtime !== 'com.apple.CoreSimulator.SimRuntime.iOS-26-5') fail();
}

export function verifyAutoFillIdentity(runRoot, nonce, identity, inventory) {
  if (runRoot !== `/private/tmp/neryth-mobile-e2e.${nonce}`) fail();
  validateIdentity(identity, nonce);
  // Turkish LTR Settings and the relative switch target were inspected on
  // these exact phone/tablet profiles at iOS 26.5. Other layouts require proof.
  if (inventory !== undefined) {
    if (!inventory?.devices || typeof inventory.devices !== 'object' || Array.isArray(inventory.devices)) fail();
    const matches = [];
    for (const [runtime, devices] of Object.entries(inventory.devices)) {
      if (!Array.isArray(devices)) fail();
      for (const device of devices) {
        if (device?.udid === identity.udid || device?.name === identity.name) matches.push({ runtime, device });
      }
    }
    const value = matches[0];
    if (matches.length !== 1 || value.runtime !== identity.runtime
        || value.device.udid !== identity.udid || value.device.name !== identity.name
        || value.device.deviceTypeIdentifier !== identity.deviceType
        || value.device.state !== 'Booted' || value.device.isAvailable !== true) fail();
  }
  return identity;
}

export function readAutoFillState(bytes) {
  const root = parse(bytes);
  const pending = [{ node: root, depth: 0 }];
  const matches = [];
  let count = 0;
  while (pending.length) {
    const { node, depth } = pending.pop();
    if (++count > 10000 || depth > 64 || !node || typeof node !== 'object'
        || Array.isArray(node) || !Array.isArray(node.children)) fail();
    if (node.attributes?.['resource-id'] === 'AutoFillToggle') matches.push(node);
    for (const child of node.children) pending.push({ node: child, depth: depth + 1 });
  }
  if (matches.length !== 1) fail();
  const node = matches[0]; const attr = node.attributes;
  const bounds = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(attr.bounds ?? '');
  if (!['0', '1'].includes(attr.value) || attr.checked !== String(attr.value === '1')
      || node.checked !== (attr.value === '1') || attr.enabled !== 'true' || node.enabled !== true
      || attr.accessibilityText !== 'Parolaları ve Geçiş Anahtarlarını Otomatik Doldur'
      || !bounds || Number(bounds[3]) <= Number(bounds[1]) || Number(bounds[4]) <= Number(bounds[2])
      || bounds.slice(1).some((value) => Number(value) > 10000)) fail();
  return { value: attr.value, checked: node.checked };
}

const simulatorFields = ['udid', 'name', 'runtime', 'deviceType', 'deviceProfile'];
export function validateAutoFillEvidence(result, identity, hierarchies) {
  // Retained identifiers may use the existing redactor's exact marker; live
  // simulator ownership above always requires the concrete UUID instead.
  validateIdentity(identity, identity?.runNonce, true);
  if (!exact(result, ['schemaVersion', 'status', 'simulator', 'resourceId', 'action',
    'before', 'after', 'afterReopen', 'coverage', 'integration'])
      || result.schemaVersion !== 1 || result.status !== 'VERIFIED'
      || !exact(result.simulator, simulatorFields)
      || simulatorFields.some((key) => result.simulator[key] !== identity[key])
      || result.resourceId !== 'AutoFillToggle' || result.coverage !== 'AutoFillOFF'
      || result.integration !== 'PasswordManagerON_UNVERIFIED') fail();
  for (const key of ['before', 'after', 'afterReopen']) {
    const observed = readAutoFillState(hierarchies[key]);
    if (!exact(result[key], ['value', 'checked'])
        || result[key].value !== observed.value || result[key].checked !== observed.checked
        || (key !== 'before' && observed.checked)) fail();
  }
  if (result.action !== (result.before.checked ? 'DISABLED' : 'ALREADY_OFF')) fail();
  return result;
}

function privatePath(io, file, isDirectory, maximum = 4096) {
  const stat = io.lstatSync(file);
  if (stat.isSymbolicLink() || (isDirectory ? !stat.isDirectory() : !stat.isFile())
      || (typeof process.getuid === 'function' && stat.uid !== process.getuid())
      || (stat.mode & 0o777) !== (isDirectory ? 0o700 : 0o600)
      || io.realpathSync(file) !== file || (!isDirectory && (stat.size <= 0 || stat.size > maximum))) fail();
}

const COMMAND_STAGES = new Set(['device-inventory', 'maestro-version', 'flow-open',
  'hierarchy-before', 'flow-disable', 'hierarchy-after', 'flow-reopen', 'hierarchy-after-reopen', 'screenshot']);
const COMMAND_SIGNALS = new Set(['SIGHUP', 'SIGINT', 'SIGQUIT', 'SIGILL', 'SIGTRAP', 'SIGABRT',
  'SIGBUS', 'SIGFPE', 'SIGKILL', 'SIGSEGV', 'SIGPIPE', 'SIGALRM', 'SIGTERM', 'SIGSYS', 'SIGXCPU', 'SIGXFSZ']);
const COMMAND_ERRORS = new Set(['E2BIG', 'EACCES', 'EAGAIN', 'EBADF', 'EFAULT', 'EINVAL', 'EIO',
  'EMFILE', 'ENFILE', 'ENOENT', 'ENOEXEC', 'ENOMEM', 'ENOBUFS', 'ENOTDIR', 'EPERM', 'ETIMEDOUT',
  'ERR_CHILD_PROCESS_STDIO_MAXBUFFER']);

// The bounded shell runner kills its own process tree at the deadline, but a
// descendant that detached (for example an XCTest driver helper) can keep the
// inherited stdio pipes open after the runner exits. spawnSync then waits for
// EOF indefinitely. Node's own timeout closes our pipe ends even when the
// direct child has already exited, so it is the hard outer bound per command.
export const SPAWN_GRACE_SECONDS = 15;

export function boundedRun(command, args, { env, timeoutSeconds, stage, onDiagnostic,
  spawn = spawnSync, now = () => performance.now(), graceSeconds = SPAWN_GRACE_SECONDS }) {
  if (!COMMAND_STAGES.has(stage) || typeof onDiagnostic !== 'function'
      || !Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1
      || !Number.isSafeInteger(graceSeconds) || graceSeconds < 1) fail();
  const started = now();
  let result;
  try {
    result = spawn('/bin/bash', [path.resolve(directory, '../lib/run-bounded-command.sh'),
      String(timeoutSeconds), command, ...args], {
      env, encoding: null, maxBuffer: MAX_JSON, stdio: ['ignore', 'pipe', 'pipe'],
      timeout: (timeoutSeconds + graceSeconds) * 1000, killSignal: 'SIGKILL',
    });
  } catch (error) {
    result = { status: null, signal: null, error };
  }
  const elapsed = Math.round(now() - started);
  const statusValid = result?.status === null
    || (Number.isInteger(result?.status) && result.status >= 0 && result.status <= 255);
  const signal = result?.signal == null ? null
    : COMMAND_SIGNALS.has(result.signal) ? result.signal : 'UNKNOWN';
  const hasError = result?.error != null;
  const errorCode = !hasError ? null
    : COMMAND_ERRORS.has(result.error?.code) ? result.error.code : 'UNKNOWN';
  const elapsedValid = Number.isSafeInteger(elapsed) && elapsed >= 0;
  const metadataValid = statusValid && signal !== 'UNKNOWN' && errorCode !== 'UNKNOWN' && elapsedValid
    && !(result.status === 0 && signal !== null)
    && !(result.status === null && signal === null && !hasError);
  // These fixed fields are the entire diagnostic contract. Never serialize the
  // spawn result, error object, messages, streams, arguments or environment.
  onDiagnostic({ schemaVersion: 1, stage, status: statusValid ? result.status : null,
    signal, errorCode, elapsedMilliseconds: elapsedValid ? elapsed : null, metadataValid });
  if (!metadataValid || hasError || result.status !== 0 || signal !== null) fail();
  return result.stdout;
}

// Read-only probes and idempotent Settings navigation may be retried once after
// a command failure (exit, deadline, signal). The disable flow is never
// retried: its outcome is re-observed through the hierarchy readback instead.
// Readback validation failures are never retried either.
export const MAX_COMMAND_ATTEMPTS = 2;
// The runner bounds the whole setup at 720 seconds. Keep every attempt inside a
// smaller budget so a failure is reported by this script, not by an outer kill.
export const SETUP_BUDGET_SECONDS = 660;
const MIN_ATTEMPT_SECONDS = 30;
const RETRIABLE_STAGES = new Set(['maestro-version', 'flow-open', 'hierarchy-before',
  'hierarchy-after', 'flow-reopen', 'hierarchy-after-reopen']);

export function setupIosAutoFill(runRoot, nonce, { io = fs, run = boundedRun, environment = process.env,
  onCommandDiagnostic = () => {}, now = () => performance.now() } = {}) {
  let stage = 'ownership';
  const setupStarted = now();
  if (!Number.isFinite(setupStarted)) throw new Error(`IOS_AUTOFILL_SETUP_REJECTED:${stage}`);
  try {
    if (!/^[0-9a-f]{32,64}$/.test(nonce ?? '') || runRoot !== `/private/tmp/neryth-mobile-e2e.${nonce}`) fail();
    const native = path.join(runRoot, 'native');
    const identityPath = path.join(native, 'simulator.json');
    privatePath(io, runRoot, true); privatePath(io, native, true); privatePath(io, identityPath, false);
    const identity = parse(io.readFileSync(identityPath));
    verifyAutoFillIdentity(runRoot, nonce, identity);
    const output = path.join(native, 'autofill-setup');
    io.mkdirSync(output, { mode: 0o700 }); // Exclusive; never reuse/clobber earlier setup.
    if (!environment.PATH || !environment.JAVA_HOME || !environment.HOME) fail();
    const env = { PATH: environment.PATH, JAVA_HOME: environment.JAVA_HOME,
      HOME: environment.HOME, TMPDIR: `${output}/`, LANG: 'tr_TR.UTF-8', LC_ALL: 'tr_TR.UTF-8',
      MAESTRO_CLI_NO_ANALYTICS: '1' };
    const attemptTimeout = (timeoutSeconds) => {
      const elapsed = now() - setupStarted;
      if (!Number.isFinite(elapsed) || elapsed < 0) fail();
      const remaining = Math.floor(SETUP_BUDGET_SECONDS - (elapsed / 1000));
      if (remaining < Math.min(timeoutSeconds, MIN_ATTEMPT_SECONDS)) fail();
      return Math.min(timeoutSeconds, remaining);
    };
    let commandFailed = false;
    const executeAttempt = (command, args, timeoutSeconds, attempt) => {
      let recorded = false;
      commandFailed = false;
      const bytes = run(command, args, {
        env, timeoutSeconds: attemptTimeout(timeoutSeconds), stage,
        onDiagnostic: (diagnostic) => {
          if (recorded || !COMMAND_STAGES.has(stage)
              || !exact(diagnostic, ['schemaVersion', 'stage', 'status', 'signal', 'errorCode', 'elapsedMilliseconds', 'metadataValid'])
              || diagnostic.schemaVersion !== 1 || diagnostic.stage !== stage
              || !(diagnostic.status === null || (Number.isInteger(diagnostic.status) && diagnostic.status >= 0 && diagnostic.status <= 255))
              || !(diagnostic.signal === null || diagnostic.signal === 'UNKNOWN' || COMMAND_SIGNALS.has(diagnostic.signal))
              || !(diagnostic.errorCode === null || diagnostic.errorCode === 'UNKNOWN' || COMMAND_ERRORS.has(diagnostic.errorCode))
              || !(diagnostic.elapsedMilliseconds === null || (Number.isSafeInteger(diagnostic.elapsedMilliseconds) && diagnostic.elapsedMilliseconds >= 0))
              || typeof diagnostic.metadataValid !== 'boolean') fail();
          const file = path.join(output, attempt === 1 ? `command-${stage}.json` : `command-${stage}-attempt-${attempt}.json`);
          const record = { schemaVersion: 1, stage, attempt, status: diagnostic.status, signal: diagnostic.signal,
            errorCode: diagnostic.errorCode, elapsedMilliseconds: diagnostic.elapsedMilliseconds, metadataValid: diagnostic.metadataValid };
          io.writeFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: 'wx' });
          privatePath(io, file, false);
          onCommandDiagnostic({ event: 'ios_setup_command', ...record });
          recorded = true;
          if (!diagnostic.metadataValid || diagnostic.elapsedMilliseconds === null) fail();
          if (diagnostic.status !== 0 || diagnostic.signal !== null || diagnostic.errorCode !== null) {
            // Only a well-formed, recorded command failure is eligible for retry.
            commandFailed = true;
            fail();
          }
        },
      });
      if (!recorded) fail();
      return bytes;
    };
    // `args` may depend on the attempt number (driver reinstall on retry).
    const execute = (command, args, timeoutSeconds = 90) => {
      const attempts = RETRIABLE_STAGES.has(stage) ? MAX_COMMAND_ATTEMPTS : 1;
      for (let attempt = 1; ; attempt += 1) {
        try {
          return executeAttempt(command, typeof args === 'function' ? args(attempt) : args, timeoutSeconds, attempt);
        } catch (error) {
          if (!commandFailed || attempt >= attempts) throw error;
        }
      }
    };
    stage = 'device-inventory';
    verifyAutoFillIdentity(runRoot, nonce, identity,
      parse(execute('xcrun', ['simctl', 'list', 'devices', '-j'], 15)));
    stage = 'maestro-version';
    if (execute('maestro', ['--version'], 60).toString('utf8').trim() !== '2.8.0') fail();
    const flow = (name) => {
      stage = `flow-${name}`;
      // Each CLI invocation starts XCTest even when driver reinstall is skipped.
      // Keep its startup allowance consistent within the setup budget. A retry
      // reinstalls the driver, since a wedged driver is the usual failure.
      execute('maestro', (attempt) => {
        const stageOutput = path.join(output, attempt === 1 ? name : `${name}-attempt-${attempt}`);
        io.mkdirSync(stageOutput, { mode: 0o700 });
        return ['--device', identity.udid, 'test',
          ...(name === 'open' || attempt > 1 ? [] : ['--no-reinstall-driver']),
          '--test-output-dir', stageOutput, path.join(directory, 'ios-autofill', `${name}.yaml`)];
      }, 180);
    };
    const snapshot = (name) => {
      stage = `hierarchy-${name}`;
      const bytes = execute('maestro', ['--device', identity.udid, 'hierarchy', '--no-reinstall-driver'], 90);
      if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_JSON) fail();
      io.writeFileSync(path.join(output, `${name}.json`), bytes, { mode: 0o600, flag: 'wx' });
      const state = readAutoFillState(bytes);
      return { bytes, state };
    };
    flow('open');
    const before = snapshot('before');
    if (before.state.checked) flow('disable');
    const after = snapshot('after');
    if (after.state.checked) fail();
    flow('reopen');
    const afterReopen = snapshot('after-reopen');
    if (afterReopen.state.checked) fail();
    stage = 'screenshot';
    const screenshot = path.join(output, 'after-reopen.png');
    execute('xcrun', ['simctl', 'io', identity.udid, 'screenshot', screenshot], 15);
    // CoreSimulator writes mode 0644 even under umask 077. The new parent is
    // private; normalize only this owned regular file through a no-follow fd.
    const descriptor = io.openSync(screenshot, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const stat = io.fstatSync(descriptor);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size <= 0 || stat.size > 8 * 1024 * 1024
          || (typeof process.getuid === 'function' && stat.uid !== process.getuid())
          || io.realpathSync(screenshot) !== screenshot) fail();
      io.fchmodSync(descriptor, 0o600);
    } finally { io.closeSync(descriptor); }
    privatePath(io, screenshot, false, 8 * 1024 * 1024);
    const png = io.readFileSync(screenshot);
    if (png.length < 24 || png.subarray(0, 16).toString('hex') !== '89504e470d0a1a0a0000000d49484452'
        || png.readUInt32BE(16) < 1 || png.readUInt32BE(16) > 10000
        || png.readUInt32BE(20) < 1 || png.readUInt32BE(20) > 10000) fail();
    stage = 'evidence';
    const result = { schemaVersion: 1, status: 'VERIFIED',
      simulator: Object.fromEntries(simulatorFields.map((key) => [key, identity[key]])),
      resourceId: 'AutoFillToggle', action: before.state.checked ? 'DISABLED' : 'ALREADY_OFF',
      before: before.state, after: after.state, afterReopen: afterReopen.state,
      coverage: 'AutoFillOFF', integration: 'PasswordManagerON_UNVERIFIED' };
    validateAutoFillEvidence(result, identity,
      { before: before.bytes, after: after.bytes, afterReopen: afterReopen.bytes });
    io.writeFileSync(path.join(output, 'result.json'), `${JSON.stringify(result)}\n`, { mode: 0o600, flag: 'wx' });
    return result;
  } catch {
    // Only fixed internal stage names reach the retained runner log. Never
    // surface arbitrary tool errors, stderr, credentials or environments.
    throw new Error(`IOS_AUTOFILL_SETUP_REJECTED:${stage}`);
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (process.argv.length !== 4) fail();
    setupIosAutoFill(...process.argv.slice(2), {
      onCommandDiagnostic: (record) => process.stdout.write(`${JSON.stringify(record)}\n`),
    });
    process.stdout.write('AutoFillOFF setup VERIFIED; PasswordManagerON_UNVERIFIED\n');
  } catch (error) {
    process.stderr.write(`${error.message}\n`); process.exitCode = 1;
  }
}
