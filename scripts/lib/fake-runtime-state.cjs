#!/usr/bin/env node

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const LOCK_OWNER_FILE = 'owner.json';
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
const DEFAULT_LOCK_STALE_MS = 30_000;
const DEFAULT_LOCK_POLL_MS = 5;
const MAX_LOCK_TIMEOUT_MS = 10_000;
const MAX_LOCK_STALE_MS = 300_000;
const MAX_ATOMIC_WRITE_PAUSE_MS = 1_000;

function boundedInteger(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    return fallback;
  }
  return parsed;
}

function normalizeOptions(options = {}) {
  return {
    lockTimeoutMs: boundedInteger(
      options.lockTimeoutMs,
      DEFAULT_LOCK_TIMEOUT_MS,
      1,
      MAX_LOCK_TIMEOUT_MS,
    ),
    lockStaleMs: boundedInteger(
      options.lockStaleMs,
      DEFAULT_LOCK_STALE_MS,
      1,
      MAX_LOCK_STALE_MS,
    ),
    lockPollMs: boundedInteger(
      options.lockPollMs,
      DEFAULT_LOCK_POLL_MS,
      1,
      100,
    ),
    atomicWritePauseMs: boundedInteger(
      options.atomicWritePauseMs,
      0,
      0,
      MAX_ATOMIC_WRITE_PAUSE_MS,
    ),
    barrierDirectory: typeof options.barrierDirectory === 'string'
      && options.barrierDirectory.length > 0
      ? options.barrierDirectory
      : undefined,
    barrierExpected: boundedInteger(
      options.barrierExpected,
      0,
      0,
      1_000,
    ),
    barrierTimeoutMs: boundedInteger(
      options.barrierTimeoutMs,
      DEFAULT_LOCK_TIMEOUT_MS,
      1,
      MAX_LOCK_TIMEOUT_MS,
    ),
  };
}

function optionsFromEnvironment(environment = process.env) {
  return normalizeOptions({
    lockTimeoutMs: environment.HARNESS_RUNTIME_LOCK_TIMEOUT_MS,
    lockStaleMs: environment.HARNESS_RUNTIME_LOCK_STALE_MS,
    lockPollMs: environment.HARNESS_RUNTIME_LOCK_POLL_MS,
    atomicWritePauseMs: environment.HARNESS_ATOMIC_WRITE_PAUSE_MS,
    barrierDirectory: environment.HARNESS_RUNTIME_BARRIER_DIR,
    barrierExpected: environment.HARNESS_RUNTIME_BARRIER_EXPECTED,
    barrierTimeoutMs: environment.HARNESS_RUNTIME_BARRIER_TIMEOUT_MS,
  });
}

function wait(milliseconds) {
  Atomics.wait(
    new Int32Array(new SharedArrayBuffer(4)),
    0,
    0,
    milliseconds,
  );
}

function runtimeLockPath(runtimePath) {
  return `${runtimePath}.lock`;
}

function assertSecureDirectory(directoryPath) {
  const stats = fs.lstatSync(directoryPath);
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new Error('RUNTIME_LOCK_UNSAFE');
  }
  if ((stats.mode & 0o077) !== 0) {
    throw new Error('RUNTIME_LOCK_UNSAFE');
  }
  if (
    typeof process.getuid === 'function'
    && stats.uid !== process.getuid()
  ) {
    throw new Error('RUNTIME_LOCK_UNSAFE');
  }
  return stats;
}

function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error?.code === 'ESRCH') return false;
    if (error?.code === 'EPERM') return true;
    throw error;
  }
}

function readOwner(lockPath) {
  const entries = fs.readdirSync(lockPath);
  if (entries.length === 0) return null;
  if (entries.length !== 1 || entries[0] !== LOCK_OWNER_FILE) {
    throw new Error('RUNTIME_LOCK_UNSAFE');
  }
  const ownerPath = path.join(lockPath, LOCK_OWNER_FILE);
  const ownerStats = fs.lstatSync(ownerPath);
  if (!ownerStats.isFile() || ownerStats.isSymbolicLink()) {
    throw new Error('RUNTIME_LOCK_UNSAFE');
  }
  if ((ownerStats.mode & 0o077) !== 0) {
    throw new Error('RUNTIME_LOCK_UNSAFE');
  }
  if (
    typeof process.getuid === 'function'
    && ownerStats.uid !== process.getuid()
  ) {
    throw new Error('RUNTIME_LOCK_UNSAFE');
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
  } catch (error) {
    throw new Error('RUNTIME_LOCK_UNSAFE', { cause: error });
  }
  if (
    !parsed
    || typeof parsed !== 'object'
    || typeof parsed.token !== 'string'
    || !Number.isSafeInteger(parsed.pid)
    || !Number.isSafeInteger(parsed.createdAt)
  ) {
    throw new Error('RUNTIME_LOCK_UNSAFE');
  }
  return parsed;
}

function tryRecoverStaleLock(lockPath, staleMs) {
  let lockStats;
  try {
    lockStats = assertSecureDirectory(lockPath);
  } catch (error) {
    if (error?.code === 'ENOENT') return true;
    throw error;
  }
  if (Date.now() - lockStats.mtimeMs < staleMs) return false;

  const owner = readOwner(lockPath);
  if (owner && isProcessAlive(owner.pid)) return false;

  const quarantinePath = `${lockPath}.stale.${process.pid}.${randomUUID()}`;
  try {
    fs.renameSync(lockPath, quarantinePath);
  } catch (error) {
    if (error?.code === 'ENOENT') return true;
    throw error;
  }
  try {
    assertSecureDirectory(quarantinePath);
    const quarantinedOwner = readOwner(quarantinePath);
    if (
      (owner === null) !== (quarantinedOwner === null)
      || (
        owner
        && quarantinedOwner
        && (
          owner.token !== quarantinedOwner.token
          || owner.pid !== quarantinedOwner.pid
          || owner.createdAt !== quarantinedOwner.createdAt
        )
      )
    ) {
      throw new Error('RUNTIME_LOCK_OWNERSHIP_CHANGED');
    }
    fs.rmSync(quarantinePath, { recursive: true, force: false });
  } catch (error) {
    try {
      if (!fs.existsSync(lockPath)) fs.renameSync(quarantinePath, lockPath);
    } catch {
      // Preserve the original security failure; the exact quarantine path
      // remains inside the owned fixture for teardown rather than broad cleanup.
    }
    throw error;
  }
  return true;
}

function tryCreateRuntimeLock(lockPath, token) {
  try {
    fs.mkdirSync(lockPath, { mode: 0o700 });
  } catch (error) {
    if (error?.code === 'EEXIST') return { acquired: false, cause: error };
    throw error;
  }

  const ownerPath = path.join(lockPath, LOCK_OWNER_FILE);
  let ownerDescriptor;
  try {
    ownerDescriptor = fs.openSync(ownerPath, 'wx', 0o600);
    fs.writeFileSync(ownerDescriptor, JSON.stringify({
      token,
      pid: process.pid,
      createdAt: Date.now(),
    }));
    fs.fsyncSync(ownerDescriptor);
    fs.closeSync(ownerDescriptor);
    ownerDescriptor = undefined;
    return { acquired: true };
  } catch (error) {
    if (ownerDescriptor !== undefined) {
      try { fs.closeSync(ownerDescriptor); } catch {
        // Preserve the owner-file setup error.
      }
    }
    try { fs.unlinkSync(ownerPath); } catch (cleanupError) {
      if (cleanupError?.code !== 'ENOENT') {
        // Preserve the owner-file setup error; fixture teardown owns residue.
      }
    }
    try { fs.rmdirSync(lockPath); } catch {
      // Preserve the owner-file setup error; fixture teardown owns residue.
    }
    throw error;
  }
}

function acquireRuntimeLock(runtimePath, options) {
  const lockPath = runtimeLockPath(runtimePath);
  const deadline = Date.now() + options.lockTimeoutMs;
  const token = randomUUID();

  while (true) {
    const attempt = tryCreateRuntimeLock(lockPath, token);
    if (attempt.acquired) {
      return () => {
        const owner = readOwner(lockPath);
        if (!owner || owner.token !== token || owner.pid !== process.pid) {
          throw new Error('RUNTIME_LOCK_OWNERSHIP_LOST');
        }
        fs.unlinkSync(path.join(lockPath, LOCK_OWNER_FILE));
        fs.rmdirSync(lockPath);
      };
    }
    if (tryRecoverStaleLock(lockPath, options.lockStaleMs)) continue;
    if (Date.now() >= deadline) {
      throw new Error('RUNTIME_LOCK_TIMEOUT', { cause: attempt.cause });
    }
    wait(options.lockPollMs);
  }
}

function waitForBarrier(options) {
  if (!options.barrierDirectory || options.barrierExpected <= 0) return;
  assertSecureDirectory(options.barrierDirectory);
  const markerPath = path.join(
    options.barrierDirectory,
    `writer-${process.pid}-${randomUUID()}`,
  );
  const markerDescriptor = fs.openSync(markerPath, 'wx', 0o600);
  fs.closeSync(markerDescriptor);
  const deadline = Date.now() + options.barrierTimeoutMs;
  while (fs.readdirSync(options.barrierDirectory).length < options.barrierExpected) {
    if (Date.now() >= deadline) throw new Error('RUNTIME_BARRIER_TIMEOUT');
    wait(options.lockPollMs);
  }
}

function readRuntime(runtimePath) {
  const parsed = JSON.parse(fs.readFileSync(runtimePath, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('RUNTIME_SNAPSHOT_INVALID');
  }
  return parsed;
}

function syncDirectory(directoryPath) {
  let descriptor;
  let syncError;
  try {
    descriptor = fs.openSync(directoryPath, fs.constants.O_RDONLY);
    fs.fsyncSync(descriptor);
  } catch (error) {
    if (!['EINVAL', 'ENOTSUP', 'EISDIR'].includes(error?.code)) syncError = error;
  }
  let closeError;
  if (descriptor !== undefined) {
    try {
      fs.closeSync(descriptor);
    } catch (error) {
      closeError = error;
    }
  }
  if (syncError) throw syncError;
  if (closeError) throw closeError;
}

function atomicReplaceRuntime(runtimePath, runtime, options) {
  const directory = path.dirname(runtimePath);
  const temporaryPath = path.join(
    directory,
    `.${path.basename(runtimePath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  let descriptor;
  let operationError;
  try {
    descriptor = fs.openSync(temporaryPath, 'wx', 0o600);
    fs.writeFileSync(descriptor, JSON.stringify(runtime));
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    if (options.atomicWritePauseMs > 0) wait(options.atomicWritePauseMs);
    fs.renameSync(temporaryPath, runtimePath);
    syncDirectory(directory);
  } catch (error) {
    operationError = error;
  }
  let cleanupError;
  if (descriptor !== undefined) {
    try {
      fs.closeSync(descriptor);
    } catch (error) {
      cleanupError = error;
    }
  }
  try {
    fs.unlinkSync(temporaryPath);
  } catch (error) {
    if (error?.code !== 'ENOENT') cleanupError ||= error;
  }
  if (operationError) throw operationError;
  if (cleanupError) throw cleanupError;
}

function updateRuntime(runtimePath, mutator, providedOptions = {}) {
  if (typeof mutator !== 'function') throw new TypeError('mutator must be a function');
  const options = normalizeOptions(providedOptions);
  waitForBarrier(options);
  const release = acquireRuntimeLock(runtimePath, options);
  let operationError;
  try {
    const latestRuntime = readRuntime(runtimePath);
    const result = mutator(latestRuntime);
    if (result !== undefined) {
      throw new Error('RUNTIME_MUTATOR_MUST_NOT_REPLACE_SNAPSHOT');
    }
    atomicReplaceRuntime(runtimePath, latestRuntime, options);
  } catch (error) {
    operationError = error;
  }
  let releaseError;
  try {
    release();
  } catch (error) {
    releaseError = error;
  }
  if (operationError) throw operationError;
  if (releaseError) throw releaseError;
}

module.exports = {
  optionsFromEnvironment,
  readRuntime,
  runtimeLockPath,
  updateRuntime,
};
