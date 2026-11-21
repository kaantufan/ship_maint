#!/usr/bin/env node
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BUNDLE_CONFIG = 'debuggableVariants = [] // NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE';
const PATCH_BYTES = Buffer.from(`\n    ${BUNDLE_CONFIG}`, 'utf8');
const REACT_OPENING = Buffer.from('react {', 'utf8');
const TEMP_ATTEMPTS = 8;
const FD_OPERATION_ATTEMPTS = 3;
const TEMP_PREFIX = '.build.gradle.neryth-e2e-';
const REPOSITORY_LOCK_NAME = '.neryth-android-e2e.lock';
const NATIVE_LOCK_NAME = 'android-build-control.lock';
const BUILD_BINDING_NAME = 'android-build-target.json';
const RUN_NONCE = /^[0-9a-f]{32,64}$/;
const SOURCE_COMMIT = /^[0-9a-f]{40}$/;
const GIT_BINARY = '/usr/bin/git';
const READ_FLAGS = fs.constants.O_RDONLY
  | (fs.constants.O_NOFOLLOW ?? 0);
const DIRECTORY_FLAGS = READ_FLAGS
  | (fs.constants.O_DIRECTORY ?? 0);
const CREATE_FLAGS = fs.constants.O_RDWR
  | fs.constants.O_CREAT
  | fs.constants.O_EXCL
  | (fs.constants.O_NOFOLLOW ?? 0);

// Generated twice from the locked Expo 57.0.19 CNG inputs. Template drift is a hard
// stop: this control deliberately does not interpret or rewrite arbitrary Groovy.
const EXPO_57_TEMPLATE = Object.freeze({
  unmodifiedBytes: 8192,
  unmodifiedSha256: 'ff3038cdac6701a301e06ec59b83eca0dbc91b835b674c89334bc4de331fe768',
  patchedBytes: 8265,
  patchedSha256: '93a1b378cc151ca85ee5a79ae404256eab37bff58026dee86f482073a7ea13ee',
  reactOffset: 379,
  openingBraceOffset: 385,
  markerOffset: 391,
});

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function modeBits(stat) {
  return stat.mode & 0o777;
}

function identityRecord(stat, includeSize = true) {
  return {
    dev: String(stat.dev),
    ino: String(stat.ino),
    mode: stat.mode,
    uid: stat.uid,
    gid: stat.gid,
    ...(includeSize ? { size: stat.size } : {}),
  };
}

function matchesIdentityRecord(stat, record, includeSize = true) {
  return record.dev === String(stat.dev)
    && record.ino === String(stat.ino)
    && record.mode === stat.mode
    && record.uid === stat.uid
    && record.gid === stat.gid
    && (!includeSize || record.size === stat.size);
}

function sameIdentity(left, right, includeSize = true) {
  return left.dev === right.dev
    && left.ino === right.ino
    && left.mode === right.mode
    && left.uid === right.uid
    && left.gid === right.gid
    && (!includeSize || left.size === right.size);
}

function assertOwnedSafe(stat, kind) {
  const expectedType = kind === 'directory' ? stat.isDirectory() : stat.isFile();
  if (!expectedType || stat.isSymbolicLink() || (modeBits(stat) & 0o022) !== 0) {
    throw new Error(`Android build.gradle ${kind} is unsafe`);
  }
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
    throw new Error(`Android build.gradle ${kind} is not owned by the current user`);
  }
}

function readExact(fd, size, io = fs) {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const count = io.readSync(fd, bytes, offset, size - offset, offset);
    if (!Number.isInteger(count) || count <= 0 || count > size - offset) {
      throw new Error('Android build.gradle exact read failed');
    }
    offset += count;
  }
  return bytes;
}

function writeAll(fd, bytes) {
  let offset = 0;
  while (offset < bytes.length) {
    const count = fs.writeSync(fd, bytes, offset, bytes.length - offset, offset);
    if (!Number.isInteger(count) || count <= 0 || count > bytes.length - offset) {
      throw new Error('Android build.gradle exact write failed');
    }
    offset += count;
  }
}

export function fstatWithBoundedRetry(fd, label, io = fs) {
  const errors = [];
  for (let attempt = 0; attempt < FD_OPERATION_ATTEMPTS; attempt += 1) {
    try {
      return io.fstatSync(fd);
    } catch (error) {
      errors.push(error);
    }
  }
  throw new AggregateError(errors, `Android build control could not identify ${label}`);
}

function closeWithBoundedVerification(fd, label, io = fs) {
  const errors = [];
  for (let attempt = 0; attempt < FD_OPERATION_ATTEMPTS; attempt += 1) {
    try {
      io.closeSync(fd);
      return { closed: true, warning: errors.length > 0
        ? new AggregateError(errors, `Android build control recovered close errors for ${label}`)
        : undefined };
    } catch (error) {
      errors.push(error);
      try {
        io.fstatSync(fd);
      } catch (stateError) {
        if (stateError && typeof stateError === 'object' && stateError.code === 'EBADF') {
          return {
            closed: true,
            warning: new AggregateError(
              errors,
              `Android build control close reported errors but ${label} is confirmed closed`,
            ),
          };
        }
        errors.push(stateError);
      }
    }
  }
  let descriptorState = 'UNKNOWN';
  try {
    io.fstatSync(fd);
    descriptorState = 'OPEN';
  } catch (stateError) {
    if (stateError && typeof stateError === 'object' && stateError.code === 'EBADF') {
      return {
        closed: true,
        warning: new AggregateError(
          errors,
          `Android build control bounded close failed but ${label} is confirmed closed`,
        ),
      };
    }
    errors.push(stateError);
  }
  const failure = new AggregateError(
    errors,
    `Android build control descriptor ${label} remains ${descriptorState} after bounded close`,
  );
  failure.descriptorState = descriptorState;
  throw failure;
}

function descriptorRegistry(io = fs) {
  // Production invokes one build-control command per Node process. An FD that
  // remains OPEN_OR_UNKNOWN after every bounded close attempt always fails the
  // command; process exit is the final OS-owned close boundary. Direct module
  // consumers are test-only and must not continue after that classified error.
  const descriptors = new Map();
  const errors = [];
  return {
    track(fd, label) {
      descriptors.set(fd, label);
      return fd;
    },
    close(fd) {
      if (fd === undefined || !descriptors.has(fd)) return;
      const label = descriptors.get(fd);
      const result = closeWithBoundedVerification(fd, label, io);
      if (result.closed) descriptors.delete(fd);
      if (result.warning) errors.push(result.warning);
    },
    closeAll() {
      for (let pass = 0; pass < 2 && descriptors.size > 0; pass += 1) {
        for (const [fd, label] of descriptors) {
          try {
            const result = closeWithBoundedVerification(fd, label, io);
            if (result.closed) descriptors.delete(fd);
            if (result.warning) errors.push(result.warning);
          } catch (error) {
            errors.push(error);
          }
        }
      }
      return errors.splice(0);
    },
    size() {
      return descriptors.size;
    },
  };
}

function classifiedFailure(errors, finalState) {
  const values = [];
  const seen = new Set();
  const collect = (error) => {
    if (error && typeof error === 'object') {
      if (seen.has(error)) return;
      seen.add(error);
    }
    values.push(error);
    if (error instanceof AggregateError) {
      for (const nested of error.errors) collect(nested);
    } else if (error instanceof Error && error.cause !== undefined) {
      collect(error.cause);
    }
  };
  for (const error of errors) collect(error);
  const message = values.map((error) => (error instanceof Error ? error.message : 'unknown error')).join('; ');
  const failure = new AggregateError(
    values,
    `Android build control failed with final state ${finalState}: ${message}`,
  );
  failure.finalState = finalState;
  return failure;
}

function assertPinnedSemantics(bytes, patched) {
  const expectedBytes = patched ? EXPO_57_TEMPLATE.patchedBytes : EXPO_57_TEMPLATE.unmodifiedBytes;
  if (bytes.length !== expectedBytes) {
    throw new Error('Android build.gradle does not match the pinned Expo 57 template size');
  }
  if (!bytes.subarray(
    EXPO_57_TEMPLATE.reactOffset,
    EXPO_57_TEMPLATE.reactOffset + REACT_OPENING.length,
  ).equals(REACT_OPENING)) {
    throw new Error('Android build.gradle does not match the pinned Expo 57 React extension offset');
  }
  if (bytes.indexOf(REACT_OPENING) !== EXPO_57_TEMPLATE.reactOffset
    || bytes.indexOf(REACT_OPENING, EXPO_57_TEMPLATE.reactOffset + 1) !== -1) {
    throw new Error('Android build.gradle does not contain the single pinned Expo 57 React extension');
  }
  if (bytes[EXPO_57_TEMPLATE.openingBraceOffset] !== '{'.charCodeAt(0)) {
    throw new Error('Android build.gradle does not match the pinned Expo 57 insertion point');
  }

  const marker = Buffer.from(BUNDLE_CONFIG, 'utf8');
  const observedMarker = bytes.indexOf(marker);
  if (patched) {
    if (observedMarker !== EXPO_57_TEMPLATE.markerOffset
      || bytes.indexOf(marker, EXPO_57_TEMPLATE.markerOffset + 1) !== -1) {
      throw new Error('Android build.gradle does not contain the single pinned embedded Debug marker');
    }
  } else if (observedMarker !== -1) {
    throw new Error('Unmodified Android build.gradle unexpectedly contains the embedded Debug marker');
  }
}

function openBoundDirectory(parentPath, descriptors) {
  const pathStat = fs.lstatSync(parentPath);
  assertOwnedSafe(pathStat, 'directory');
  const fd = descriptors.track(fs.openSync(parentPath, DIRECTORY_FLAGS), 'bound parent directory');
  const fdStat = fs.fstatSync(fd);
  assertOwnedSafe(fdStat, 'directory');
  if (!sameIdentity(pathStat, fdStat, false)) {
    throw new Error('Android build.gradle parent directory identity changed');
  }
  return { fd, stat: fdStat };
}

function assertPathIdentity(targetPath, expected, kind) {
  const current = fs.lstatSync(targetPath);
  assertOwnedSafe(current, kind);
  if (!sameIdentity(current, expected, kind !== 'directory')) {
    throw new Error(`Android build.gradle ${kind} identity changed`);
  }
  return current;
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function processStartToken(pid) {
  let startedAt;
  try {
    startedAt = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    throw new Error('Android build control lock owner process is not alive');
  }
  if (!startedAt) throw new Error('Android build control lock owner process has no start token');
  return sha256(Buffer.from(startedAt, 'utf8'));
}

function gitOutput(repositoryRoot, args, encoding = 'utf8') {
  try {
    return execFileSync(GIT_BINARY, ['-C', repositoryRoot, ...args], {
      encoding,
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 1024 * 1024,
    });
  } catch {
    throw new Error('Android build control source worktree verification failed');
  }
}

function verifyGitSource(context, repositoryLockMayExist) {
  const gitStat = fs.lstatSync(GIT_BINARY);
  if (!gitStat.isFile() || gitStat.isSymbolicLink() || (modeBits(gitStat) & 0o022) !== 0) {
    throw new Error('Android build control Git binary is unsafe');
  }
  const topLevel = gitOutput(context.repositoryRoot, ['rev-parse', '--show-toplevel']).trim();
  const head = gitOutput(
    context.repositoryRoot,
    ['rev-parse', '--verify', 'HEAD^{commit}'],
  ).trim();
  if (topLevel !== context.repositoryRoot || head !== context.sourceCommit) {
    throw new Error('Android build control source commit no longer matches Git HEAD');
  }
  gitOutput(context.repositoryRoot, [
    'diff', '--quiet', '--no-ext-diff', '--ignore-submodules', '--',
  ]);
  gitOutput(context.repositoryRoot, [
    'diff', '--cached', '--quiet', '--no-ext-diff', '--ignore-submodules', '--',
  ]);
  const untracked = gitOutput(
    context.repositoryRoot,
    ['ls-files', '--others', '--exclude-standard', '-z', '--'],
    'buffer',
  ).toString('utf8').split('\0').filter(Boolean);
  const allowed = repositoryLockMayExist
    ? [path.relative(context.repositoryRoot, context.repositoryLock)]
    : [];
  if (canonical(untracked) !== canonical(allowed)) {
    throw new Error('Android build control source worktree contains unexpected untracked files');
  }
}

function normalizeLockContext(context) {
  if (!context || typeof context !== 'object'
    || !path.isAbsolute(context.repositoryRoot)
    || !path.isAbsolute(context.runRoot)
    || !RUN_NONCE.test(context.runNonce)
    || !SOURCE_COMMIT.test(context.sourceCommit)
    || !Number.isInteger(context.ownerPid) || context.ownerPid <= 1) {
    throw new Error('Android build control lock context is invalid');
  }
  const repositoryRoot = fs.realpathSync(context.repositoryRoot);
  if (repositoryRoot !== context.repositoryRoot
    || context.runRoot !== `/private/tmp/neryth-mobile-e2e.${context.runNonce}`) {
    throw new Error('Android build control lock paths are not exact');
  }
  const mobileRoot = path.join(repositoryRoot, 'mobile');
  const nativeRoot = path.join(context.runRoot, 'native');
  for (const [directoryPath, label, exactMode] of [
    [repositoryRoot, 'repository', null],
    [mobileRoot, 'mobile root', null],
    [context.runRoot, 'run root', 0o700],
    [nativeRoot, 'native root', 0o700],
  ]) {
    const stat = fs.lstatSync(directoryPath);
    assertOwnedSafe(stat, 'directory');
    if (exactMode !== null && modeBits(stat) !== exactMode) {
      throw new Error(`Android build control ${label} permissions are unsafe`);
    }
  }
  return {
    ...context,
    repositoryRoot,
    mobileRoot,
    nativeRoot,
    repositoryLock: path.join(mobileRoot, REPOSITORY_LOCK_NAME),
    nativeLock: path.join(nativeRoot, NATIVE_LOCK_NAME),
    buildBinding: path.join(nativeRoot, BUILD_BINDING_NAME),
  };
}

function expectedLockRecord(context) {
  const repositoryStat = fs.lstatSync(context.repositoryRoot);
  const mobileStat = fs.lstatSync(context.mobileRoot);
  const runRootStat = fs.lstatSync(context.runRoot);
  const nativeStat = fs.lstatSync(context.nativeRoot);
  return {
    schemaVersion: 1,
    runNonce: context.runNonce,
    ownerPid: context.ownerPid,
    ownerStartToken: processStartToken(context.ownerPid),
    sourceCommit: context.sourceCommit,
    repositoryRoot: context.repositoryRoot,
    repositoryIdentity: identityRecord(repositoryStat, false),
    mobileIdentity: identityRecord(mobileStat, false),
    runRoot: context.runRoot,
    runRootIdentity: identityRecord(runRootStat, false),
    nativeRoot: context.nativeRoot,
    nativeIdentity: identityRecord(nativeStat, false),
    repositoryLock: context.repositoryLock,
    nativeLock: context.nativeLock,
    buildBinding: context.buildBinding,
  };
}

export function unlinkAuthenticatedCreatedPath(file, expectedBytes, metadata, label, io = fs) {
  const descriptors = descriptorRegistry(io);
  const errors = [];
  let authenticatedStat;
  try {
    const pathStat = io.lstatSync(file);
    if (!pathStat.isFile() || pathStat.isSymbolicLink()
      || modeBits(pathStat) !== metadata.mode
      || pathStat.size !== expectedBytes.length
      || (metadata.uid !== undefined && pathStat.uid !== metadata.uid)
      || (metadata.gid !== undefined && pathStat.gid !== metadata.gid)) {
      throw new Error(`Android build control ${label} recovery path is unsafe`);
    }
    const fd = descriptors.track(io.openSync(file, READ_FLAGS), `${label} recovery file`);
    const fdStat = fstatWithBoundedRetry(fd, `${label} recovery file`, io);
    if (!sameIdentity(pathStat, fdStat)
      || sha256(readExact(fd, fdStat.size, io)) !== sha256(expectedBytes)) {
      throw new Error(`Android build control ${label} recovery record is not exact`);
    }
    authenticatedStat = fdStat;
    descriptors.close(fd);
  } catch (error) {
    errors.push(error);
  }
  errors.push(...descriptors.closeAll());

  if (authenticatedStat) {
    try {
      const current = io.lstatSync(file);
      if (!sameIdentity(current, authenticatedStat)) {
        throw new Error(`Android build control ${label} recovery identity changed`);
      }
      io.unlinkSync(file);
      if (io.existsSync(file)) {
        throw new Error(`Android build control ${label} recovery path remains`);
      }
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) {
    const failure = new AggregateError(errors, `Android build control ${label} recovery failed`);
    failure.descriptorState = descriptors.size() === 0 ? 'CLOSED' : 'OPEN_OR_UNKNOWN';
    throw failure;
  }
}

function createExclusiveJson(file, value) {
  const bytes = Buffer.from(`${canonical(value)}\n`, 'utf8');
  const descriptors = descriptorRegistry();
  let created;
  let failure;
  try {
    const fd = descriptors.track(fs.openSync(file, CREATE_FLAGS, 0o600), 'exclusive lock file');
    created = { fd, file, stat: undefined, expectedBytes: bytes };
    const openedStat = fstatWithBoundedRetry(fd, 'new exclusive lock file');
    created.stat = openedStat;
    fs.fchmodSync(fd, 0o600);
    writeAll(fd, bytes);
    fs.fsyncSync(fd);
    const persistedStat = fstatWithBoundedRetry(fd, 'persisted exclusive lock file');
    const pathStat = fs.lstatSync(file);
    if (!persistedStat.isFile() || persistedStat.isSymbolicLink()
      || !sameIdentity(pathStat, persistedStat)
      || persistedStat.dev !== openedStat.dev || persistedStat.ino !== openedStat.ino
      || modeBits(persistedStat) !== 0o600 || persistedStat.size !== bytes.length
      || (typeof process.getuid === 'function' && persistedStat.uid !== process.getuid())
      || sha256(readExact(fd, persistedStat.size)) !== sha256(bytes)) {
      throw new Error('Android build control lock creation failed verification');
    }
    created.stat = persistedStat;
  } catch (error) {
    failure = error;
  }

  if (created && !created.stat) {
    try {
      // O_EXCL established this exact pathname in the cooperative run. Persist
      // the complete authenticated record before closing so a fresh O_NOFOLLOW
      // descriptor can prove and remove a created-but-unverified file.
      fs.fchmodSync(created.fd, 0o600);
      writeAll(created.fd, created.expectedBytes);
      fs.fsyncSync(created.fd);
      created.recoverableRecordPersisted = true;
    } catch (persistError) {
      failure = failure
        ? new AggregateError([failure, persistError], 'Android build control lock creation failed')
        : persistError;
    }
  }
  if (created) {
    try {
      descriptors.close(created.fd);
    } catch (closeError) {
      failure = failure
        ? new AggregateError([failure, closeError], 'Android build control lock creation failed')
        : closeError;
    }
  }
  const descriptorErrors = descriptors.closeAll();
  if (descriptorErrors.length > 0) {
    const descriptorMessage = descriptorErrors
      .map((error) => (error instanceof Error ? error.message : 'unknown descriptor error'))
      .join('; ');
    failure = failure
      ? new AggregateError(
        [failure, ...descriptorErrors],
        `Android build control lock creation failed: ${descriptorMessage}`,
      )
      : new AggregateError(
        descriptorErrors,
        `Android build control lock creation failed: ${descriptorMessage}`,
      );
  }

  if (failure) {
    const cleanupErrors = [];
    if (created?.stat) {
      try {
        const current = fs.lstatSync(file, { throwIfNoEntry: false });
        if (current !== undefined) {
          if (!sameIdentity(current, created.stat, false)) {
            throw new Error('Android build control refuses to remove a replaced failed lock');
          }
          fs.unlinkSync(file);
        }
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
    } else if (created?.recoverableRecordPersisted) {
      try {
        unlinkAuthenticatedCreatedPath(
          file,
          created.expectedBytes,
          { mode: 0o600, uid: typeof process.getuid === 'function' ? process.getuid() : undefined },
          'created-but-unverified lock',
        );
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [failure, ...cleanupErrors],
        'Android build control lock creation and cleanup both failed',
      );
    }
    throw failure;
  }
  return { stat: created.stat, bytes };
}

function readExactJson(file, maximumBytes = 8192) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || modeBits(stat) !== 0o600
    || stat.size <= 1 || stat.size > maximumBytes
    || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
    throw new Error('Android build control lock file is unsafe');
  }
  const bytes = fs.readFileSync(file);
  if (bytes.length !== stat.size) throw new Error('Android build control lock file changed during read');
  return { stat, bytes, value: JSON.parse(bytes.toString('utf8')) };
}

function readOptionalExactJson(file, maximumBytes = 8192) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  return stat === undefined ? undefined : readExactJson(file, maximumBytes);
}

function assertExactJsonValue(observed, expected, label) {
  if (!observed || canonical(observed.value) !== canonical(expected)) {
    throw new Error(`Android build control ${label} is invalid or foreign`);
  }
}

function assertContextIdentities(context, expected) {
  if (!matchesIdentityRecord(fs.lstatSync(context.repositoryRoot), expected.repositoryIdentity, false)
    || !matchesIdentityRecord(fs.lstatSync(context.mobileRoot), expected.mobileIdentity, false)
    || !matchesIdentityRecord(fs.lstatSync(context.runRoot), expected.runRootIdentity, false)
    || !matchesIdentityRecord(fs.lstatSync(context.nativeRoot), expected.nativeIdentity, false)) {
    throw new Error('Android build control exclusive run context identity changed');
  }
}

function unlinkExactJson(file, expectedValue) {
  const observed = readExactJson(file);
  if (canonical(observed.value) !== canonical(expectedValue)) {
    throw new Error('Android build control refuses to remove a mismatched lock');
  }
  const current = fs.lstatSync(file);
  if (!sameIdentity(current, observed.stat)) {
    throw new Error('Android build control lock identity changed before cleanup');
  }
  fs.unlinkSync(file);
  if (fs.existsSync(file)) throw new Error('Android build control lock remains after cleanup');
}

function validateRunLocks(rawContext) {
  const context = normalizeLockContext(rawContext);
  const expected = expectedLockRecord(context);
  const repository = readExactJson(context.repositoryLock);
  const native = readExactJson(context.nativeLock);
  assertExactJsonValue(repository, expected, 'repository exclusion lock');
  assertExactJsonValue(native, expected, 'native run lock');
  assertContextIdentities(context, expected);
  verifyGitSource(context, true);
  return { context, record: expected };
}

export function acquireAndroidBuildRunLock(rawContext) {
  const context = normalizeLockContext(rawContext);
  const record = expectedLockRecord(context);
  const repositoryLockExists = fs.lstatSync(context.repositoryLock, { throwIfNoEntry: false }) !== undefined;
  verifyGitSource(context, repositoryLockExists);
  let nativeCreated;
  try {
    nativeCreated = createExclusiveJson(context.nativeLock, record);
    createExclusiveJson(context.repositoryLock, record);
  } catch (error) {
    if (nativeCreated) {
      try {
        unlinkExactJson(context.nativeLock, record);
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          'Android build control lock acquisition and cleanup both failed',
          { cause: cleanupError },
        );
      }
    }
    throw error;
  }
  return { status: 'ACQUIRED', repositoryLock: context.repositoryLock, nativeLock: context.nativeLock };
}

export function bindAndroidBuildTarget(rawContext, buildGradlePath) {
  const { context, record } = validateRunLocks(rawContext);
  const expectedTarget = path.join(context.mobileRoot, 'android', 'app', 'build.gradle');
  if (buildGradlePath !== expectedTarget) {
    throw new Error('Android build control target is outside the exclusive generated tree');
  }
  const parentPath = path.dirname(buildGradlePath);
  const parentStat = fs.lstatSync(parentPath);
  const targetStat = fs.lstatSync(buildGradlePath);
  assertOwnedSafe(parentStat, 'directory');
  assertOwnedSafe(targetStat, 'file');
  if (parentStat.dev !== targetStat.dev) {
    throw new Error('Android build control target crosses filesystems');
  }
  const binding = {
    schemaVersion: 1,
    lockSha256: sha256(Buffer.from(canonical(record), 'utf8')),
    buildGradlePath,
    parentIdentity: identityRecord(parentStat, false),
    targetIdentity: identityRecord(targetStat),
  };
  createExclusiveJson(context.buildBinding, binding);
  return { status: 'BOUND', buildGradlePath };
}

function validateBuildBinding(rawContext, buildGradlePath, validateCurrentPaths = true) {
  const { context, record } = validateRunLocks(rawContext);
  const observed = readExactJson(context.buildBinding);
  const binding = observed.value;
  if (binding.schemaVersion !== 1
    || binding.lockSha256 !== sha256(Buffer.from(canonical(record), 'utf8'))
    || binding.buildGradlePath !== buildGradlePath
    || buildGradlePath !== path.join(context.mobileRoot, 'android', 'app', 'build.gradle')) {
    throw new Error('Android build control target binding is invalid');
  }
  if (validateCurrentPaths) {
    const parentStat = fs.lstatSync(path.dirname(buildGradlePath));
    const targetStat = fs.lstatSync(buildGradlePath);
    if (!matchesIdentityRecord(parentStat, binding.parentIdentity, false)
      || !matchesIdentityRecord(targetStat, binding.targetIdentity)) {
      throw new Error('Android build control target binding identity changed');
    }
  }
  return { context, record, binding };
}

function validateObservedBuildBinding(context, record, observed) {
  const binding = observed?.value;
  if (!binding || binding.schemaVersion !== 1
    || binding.lockSha256 !== sha256(Buffer.from(canonical(record), 'utf8'))
    || binding.buildGradlePath !== path.join(context.mobileRoot, 'android', 'app', 'build.gradle')) {
    throw new Error('Android build control target binding is invalid or foreign');
  }
  return binding;
}

function fsyncExactDirectory(directoryPath, expectedIdentity, label) {
  const descriptors = descriptorRegistry();
  let fd;
  let failure;
  try {
    fd = descriptors.track(fs.openSync(directoryPath, DIRECTORY_FLAGS), `${label} directory`);
    const openedStat = fstatWithBoundedRetry(fd, `${label} directory`);
    if (!matchesIdentityRecord(openedStat, expectedIdentity, false)) {
      throw new Error(`Android build control ${label} directory identity changed`);
    }
    fs.fsyncSync(fd);
    const finalPathStat = fs.lstatSync(directoryPath);
    const finalFdStat = fstatWithBoundedRetry(fd, `${label} directory`);
    if (!matchesIdentityRecord(finalPathStat, expectedIdentity, false)
      || !matchesIdentityRecord(finalFdStat, expectedIdentity, false)) {
      throw new Error(`Android build control ${label} directory changed after fsync`);
    }
  } catch (error) {
    failure = error;
  }
  if (fd !== undefined) {
    try {
      descriptors.close(fd);
    } catch (closeError) {
      failure = failure
        ? new AggregateError([failure, closeError], `Android build control ${label} fsync failed`)
        : closeError;
    }
  }
  const descriptorErrors = descriptors.closeAll();
  if (descriptorErrors.length > 0) {
    failure = failure
      ? new AggregateError([failure, ...descriptorErrors], `Android build control ${label} fsync failed`)
      : new AggregateError(descriptorErrors, `Android build control ${label} fsync failed`);
  }
  if (failure) throw failure;
}

export function releaseAndroidBuildRunLock(rawContext) {
  const context = normalizeLockContext(rawContext);
  const record = expectedLockRecord(context);
  const repository = readOptionalExactJson(context.repositoryLock);
  const native = readOptionalExactJson(context.nativeLock);
  const binding = readOptionalExactJson(context.buildBinding);

  if (!repository) {
    verifyGitSource(context, false);
    if (native || binding) {
      throw new Error('Android build control refuses local release state without global exclusion');
    }
    fsyncExactDirectory(context.mobileRoot, record.mobileIdentity, 'mobile root');
    return { status: 'ALREADY_RELEASED' };
  }

  // The exact repository record is the durable global exclusion and authenticates
  // retries after either local file has already been removed. It is always last.
  assertExactJsonValue(repository, record, 'repository exclusion lock');
  assertContextIdentities(context, record);
  verifyGitSource(context, true);
  if (native) assertExactJsonValue(native, record, 'native run lock');
  if (binding && !native) {
    throw new Error('Android build control release state has a binding without its native lock');
  }
  const bindingValue = binding
    ? validateObservedBuildBinding(context, record, binding)
    : undefined;

  if (bindingValue) unlinkExactJson(context.buildBinding, bindingValue);
  if (native) unlinkExactJson(context.nativeLock, record);
  fsyncExactDirectory(context.nativeRoot, record.nativeIdentity, 'native release');
  unlinkExactJson(context.repositoryLock, record);
  fsyncExactDirectory(context.mobileRoot, record.mobileIdentity, 'mobile root');
  return { status: 'RELEASED' };
}

export function recoverAndroidBuildAcquireFailure(rawContext) {
  const context = normalizeLockContext(rawContext);
  const record = expectedLockRecord(context);
  const repository = readOptionalExactJson(context.repositoryLock);
  const native = readOptionalExactJson(context.nativeLock);
  const binding = readOptionalExactJson(context.buildBinding);
  assertContextIdentities(context, record);
  verifyGitSource(context, repository !== undefined);

  if (repository) assertExactJsonValue(repository, record, 'failed-acquire repository lock');
  if (native) assertExactJsonValue(native, record, 'failed-acquire native lock');
  const bindingValue = binding
    ? validateObservedBuildBinding(context, record, binding)
    : undefined;

  if (bindingValue) unlinkExactJson(context.buildBinding, bindingValue);
  if (native) unlinkExactJson(context.nativeLock, record);
  fsyncExactDirectory(context.nativeRoot, record.nativeIdentity, 'failed-acquire native recovery');
  if (repository) unlinkExactJson(context.repositoryLock, record);
  fsyncExactDirectory(context.mobileRoot, record.mobileIdentity, 'failed-acquire mobile recovery');
  return {
    status: repository || native || binding ? 'RECOVERED' : 'ALREADY_RECOVERED',
  };
}

function createTemp(parentPath, originalMetadata, parentStat, descriptors, label = 'patch temporary file') {
  for (let attempt = 0; attempt < TEMP_ATTEMPTS; attempt += 1) {
    const nonce = crypto.randomBytes(16).toString('hex');
    const tempPath = path.join(parentPath, `${TEMP_PREFIX}${nonce}.tmp`);
    let fd;
    let created;
    try {
      fd = descriptors.track(fs.openSync(tempPath, CREATE_FLAGS, 0o600), label);
      created = { fd, path: tempPath, stat: undefined };
      const openedStat = fstatWithBoundedRetry(fd, label);
      created.stat = openedStat;
      fs.fchownSync(fd, originalMetadata.uid, originalMetadata.gid);
      fs.fchmodSync(fd, originalMetadata.mode);
      const fdStat = fstatWithBoundedRetry(fd, label);
      created.stat = fdStat;
      assertOwnedSafe(fdStat, 'file');
      if (fdStat.dev !== parentStat.dev || fdStat.size !== 0
        || modeBits(fdStat) !== originalMetadata.mode
        || fdStat.uid !== originalMetadata.uid || fdStat.gid !== originalMetadata.gid) {
        throw new Error('Android build.gradle temporary file identity is unsafe');
      }
      const pathStat = fs.lstatSync(tempPath);
      if (!sameIdentity(pathStat, fdStat)) {
        throw new Error('Android build.gradle temporary file identity changed');
      }
      return { fd, path: tempPath, stat: fdStat };
    } catch (error) {
      if (created) cleanupTemp(created, descriptors);
      else if (fd !== undefined) descriptors.close(fd);
      if (error && typeof error === 'object' && error.code === 'EEXIST') continue;
      throw error;
    }
  }
  throw new Error('Android build.gradle could not allocate a unique bounded temporary file');
}

function cleanupTemp(temp, descriptors) {
  if (!temp) return;
  const errors = [];
  try {
    if (temp.fd !== undefined) {
      descriptors.close(temp.fd);
      temp.fd = undefined;
    }
  } catch (error) {
    errors.push(error);
  }
  if (temp.stat) {
    try {
      const current = fs.lstatSync(temp.path);
      if (current.isFile() && !current.isSymbolicLink()
        && current.dev === temp.stat.dev && current.ino === temp.stat.ino) {
        fs.unlinkSync(temp.path);
      }
    } catch (error) {
      if (!error || typeof error !== 'object' || error.code !== 'ENOENT') errors.push(error);
    }
  } else {
    try {
      unlinkAuthenticatedCreatedPath(
        temp.path,
        Buffer.alloc(0),
        { mode: 0o600, uid: typeof process.getuid === 'function' ? process.getuid() : undefined },
        'created-but-unverified temporary file',
      );
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw classifiedFailure(errors, 'UNCHANGED_TEMP_CLEANUP_FAILED');
}

function prepareVerifiedTemp(parentPath, originalMetadata, parentStat, bytes, expectedDigest, descriptors, label) {
  const temp = createTemp(parentPath, originalMetadata, parentStat, descriptors, label);
  try {
    writeAll(temp.fd, bytes);
    fs.fsyncSync(temp.fd);
    const persistedStat = fs.fstatSync(temp.fd);
    if (persistedStat.dev !== temp.stat.dev || persistedStat.ino !== temp.stat.ino
      || persistedStat.size !== bytes.length || modeBits(persistedStat) !== originalMetadata.mode
      || persistedStat.uid !== originalMetadata.uid || persistedStat.gid !== originalMetadata.gid) {
      throw new Error('Android build.gradle temporary file changed during write');
    }
    const persisted = readExact(temp.fd, persistedStat.size);
    if (sha256(persisted) !== expectedDigest) {
      throw new Error('Android build.gradle temporary file failed digest verification');
    }
    return { ...temp, persistedStat };
  } catch (error) {
    cleanupTemp(temp, descriptors);
    throw error;
  }
}

function restoreOriginalAfterCommitFailure({
  buildGradlePath,
  parentPath,
  parent,
  patchedStat,
  originalBytes,
  originalMetadata,
  commitError,
  descriptors,
  state,
}) {
  let rollback = prepareVerifiedTemp(
    parentPath,
    originalMetadata,
    parent.stat,
    originalBytes,
    EXPO_57_TEMPLATE.unmodifiedSha256,
    descriptors,
    'rollback temporary file',
  );
  try {
    assertPathIdentity(parentPath, parent.stat, 'directory');
    const rollbackTargetStat = fs.lstatSync(buildGradlePath);
    assertOwnedSafe(rollbackTargetStat, 'file');
    if (!sameIdentity(rollbackTargetStat, patchedStat, false)) {
      throw new Error('Android build.gradle rollback target inode or metadata changed');
    }
    const rollbackPathStat = assertPathIdentity(rollback.path, rollback.persistedStat, 'file');
    if (rollbackPathStat.dev !== parent.stat.dev) {
      throw new Error('Android build.gradle rollback file left the bound parent filesystem');
    }
    descriptors.close(rollback.fd);
    rollback.fd = undefined;
    fs.renameSync(rollback.path, buildGradlePath);
    const restoredStat = rollback.persistedStat;
    rollback = undefined;
    assertPathIdentity(parentPath, parent.stat, 'directory');
    assertPathIdentity(buildGradlePath, restoredStat, 'file');
    const restoredFd = descriptors.track(
      fs.openSync(buildGradlePath, READ_FLAGS),
      'restored target verification',
    );
    try {
      const currentRestoredStat = fs.fstatSync(restoredFd);
      if (!sameIdentity(currentRestoredStat, restoredStat)
        || sha256(readExact(restoredFd, currentRestoredStat.size)) !== EXPO_57_TEMPLATE.unmodifiedSha256) {
        throw new Error('Android build.gradle original-byte restoration failed verification');
      }
      state.finalState = 'RESTORED_UNMODIFIED_DURABILITY_UNVERIFIED';
    } finally {
      descriptors.close(restoredFd);
    }
    try {
      fs.fsyncSync(parent.fd);
      assertPathIdentity(parentPath, parent.stat, 'directory');
      assertPathIdentity(buildGradlePath, restoredStat, 'file');
      const finalRestoredFd = descriptors.track(
        fs.openSync(buildGradlePath, READ_FLAGS),
        'final restored target verification',
      );
      try {
        const finalRestoredStat = fs.fstatSync(finalRestoredFd);
        if (!sameIdentity(finalRestoredStat, restoredStat)
          || finalRestoredStat.uid !== originalMetadata.uid
          || finalRestoredStat.gid !== originalMetadata.gid
          || modeBits(finalRestoredStat) !== originalMetadata.mode
          || sha256(readExact(finalRestoredFd, finalRestoredStat.size))
            !== EXPO_57_TEMPLATE.unmodifiedSha256) {
          throw new Error('Android build.gradle final restoration verification failed');
        }
        state.finalState = 'RESTORED_UNMODIFIED';
      } finally {
        descriptors.close(finalRestoredFd);
      }
    } catch (rollbackSyncError) {
      if (state.finalState !== 'RESTORED_UNMODIFIED') {
        state.finalState = 'RESTORED_UNMODIFIED_DURABILITY_UNVERIFIED';
      }
      throw new AggregateError(
        [commitError, rollbackSyncError],
        'Android build.gradle atomic commit failed; original bytes were restored but durability is unverified',
        { cause: rollbackSyncError },
      );
    }
  } finally {
    if (rollback) cleanupTemp(rollback, descriptors);
  }
  throw new Error('Android build.gradle atomic commit failed; original bytes were restored', {
    cause: commitError,
  });
}

export function enableEmbeddedDebugBundle(buildGradlePath, rawLockContext) {
  const state = { finalState: 'UNCHANGED_LOCK_UNVERIFIED' };
  const descriptors = descriptorRegistry();
  let parent;
  let originalFd;
  let temp;
  let outcome;
  let failure;
  try {
    if (!path.isAbsolute(buildGradlePath) || path.basename(buildGradlePath) !== 'build.gradle') {
      throw new Error('Android build.gradle path must be an absolute build.gradle path');
    }
    const locked = validateBuildBinding(rawLockContext, buildGradlePath, true);
    state.finalState = 'UNCHANGED_EXCLUSIVE_LOCKED';
    const parentPath = path.dirname(buildGradlePath);
    parent = openBoundDirectory(parentPath, descriptors);
    if (!matchesIdentityRecord(parent.stat, locked.binding.parentIdentity, false)) {
      throw new Error('Android build.gradle bound parent identity changed during open');
    }

    const pathStat = fs.lstatSync(buildGradlePath);
    assertOwnedSafe(pathStat, 'file');
    if (![EXPO_57_TEMPLATE.unmodifiedBytes, EXPO_57_TEMPLATE.patchedBytes].includes(pathStat.size)
      || pathStat.dev !== parent.stat.dev
      || !matchesIdentityRecord(pathStat, locked.binding.targetIdentity)) {
      throw new Error('Android build.gradle is unsafe or no longer matches its run binding');
    }

    originalFd = descriptors.track(fs.openSync(buildGradlePath, READ_FLAGS), 'original build.gradle');
    const originalStat = fs.fstatSync(originalFd);
    assertOwnedSafe(originalStat, 'file');
    if (!sameIdentity(pathStat, originalStat)) {
      throw new Error('Android build.gradle file identity changed during open');
    }
    const originalMetadata = {
      uid: originalStat.uid,
      gid: originalStat.gid,
      mode: modeBits(originalStat),
    };
    const source = readExact(originalFd, originalStat.size);
    const sourceDigest = sha256(source);
    if (sourceDigest === EXPO_57_TEMPLATE.patchedSha256) {
      // ALREADY_PATCHED, like PATCHED below, is only the last verified observation
      // inside this cooperative run lock. It is not an authorization token or a
      // durable integrity attestation against another writer running as this UID.
      assertPinnedSemantics(source, true);
      validateRunLocks(rawLockContext);
      assertPathIdentity(parentPath, parent.stat, 'directory');
      assertPathIdentity(buildGradlePath, originalStat, 'file');
      const currentPatchedStat = fs.fstatSync(originalFd);
      if (!sameIdentity(currentPatchedStat, originalStat)
        || sha256(readExact(originalFd, currentPatchedStat.size)) !== EXPO_57_TEMPLATE.patchedSha256) {
        throw new Error('Android build.gradle patched file changed during read-only verification');
      }
      state.finalState = 'ALREADY_PATCHED';
      outcome = { status: 'ALREADY_PATCHED' };
    } else {
      if (sourceDigest !== EXPO_57_TEMPLATE.unmodifiedSha256) {
        throw new Error('Android build.gradle digest does not match the pinned Expo 57 template');
      }
      assertPinnedSemantics(source, false);

      const insertionOffset = EXPO_57_TEMPLATE.openingBraceOffset + 1;
      const patched = Buffer.concat([
        source.subarray(0, insertionOffset),
        PATCH_BYTES,
        source.subarray(insertionOffset),
      ]);
      if (patched.length !== EXPO_57_TEMPLATE.patchedBytes
        || sha256(patched) !== EXPO_57_TEMPLATE.patchedSha256) {
        throw new Error('Pinned Android build.gradle patch did not produce the expected digest');
      }
      assertPinnedSemantics(patched, true);

      temp = prepareVerifiedTemp(
        parentPath,
        originalMetadata,
        parent.stat,
        patched,
        EXPO_57_TEMPLATE.patchedSha256,
        descriptors,
        'patch temporary file',
      );

      validateBuildBinding(rawLockContext, buildGradlePath, true);
      assertPathIdentity(parentPath, parent.stat, 'directory');
      assertPathIdentity(buildGradlePath, originalStat, 'file');
      const currentOriginalStat = fs.fstatSync(originalFd);
      if (!sameIdentity(currentOriginalStat, originalStat)
        || sha256(readExact(originalFd, currentOriginalStat.size)) !== EXPO_57_TEMPLATE.unmodifiedSha256) {
        throw new Error('Android build.gradle original changed before atomic commit');
      }
      descriptors.close(originalFd);
      originalFd = undefined;
      descriptors.close(temp.fd);
      temp.fd = undefined;
      const tempPathStat = assertPathIdentity(temp.path, temp.persistedStat, 'file');
      if (tempPathStat.dev !== parent.stat.dev
        || tempPathStat.uid !== originalMetadata.uid
        || tempPathStat.gid !== originalMetadata.gid
        || modeBits(tempPathStat) !== originalMetadata.mode) {
        throw new Error('Android build.gradle temporary file left the exact metadata contract');
      }
      fs.renameSync(temp.path, buildGradlePath);
      const patchedStat = temp.persistedStat;
      temp = undefined;
      state.finalState = 'PATCHED_COMMIT_UNVERIFIED';
      try {
        assertPathIdentity(parentPath, parent.stat, 'directory');
        assertPathIdentity(buildGradlePath, patchedStat, 'file');
        const committedFd = descriptors.track(
          fs.openSync(buildGradlePath, READ_FLAGS),
          'committed target verification',
        );
        try {
          const committedStat = fs.fstatSync(committedFd);
          if (!sameIdentity(committedStat, patchedStat)
            || committedStat.uid !== originalMetadata.uid
            || committedStat.gid !== originalMetadata.gid
            || modeBits(committedStat) !== originalMetadata.mode
            || sha256(readExact(committedFd, committedStat.size)) !== EXPO_57_TEMPLATE.patchedSha256) {
            throw new Error('Android build.gradle atomic commit failed verification');
          }
        } finally {
          descriptors.close(committedFd);
        }
        fs.fsyncSync(parent.fd);

        // Node exposes no renameat/openat/unlinkat. Under the declared exclusive,
        // run-owned local harness boundary, take a final post-fsync observation.
        // This is not an attestation against a malicious same-UID filesystem racer.
        try {
          validateRunLocks(rawLockContext);
          assertPathIdentity(parentPath, parent.stat, 'directory');
          assertPathIdentity(buildGradlePath, patchedStat, 'file');
          const finalCommittedFd = descriptors.track(
            fs.openSync(buildGradlePath, READ_FLAGS),
            'final committed target verification',
          );
          try {
            const finalCommittedStat = fs.fstatSync(finalCommittedFd);
            if (!sameIdentity(finalCommittedStat, patchedStat)
              || finalCommittedStat.uid !== originalMetadata.uid
              || finalCommittedStat.gid !== originalMetadata.gid
              || modeBits(finalCommittedStat) !== originalMetadata.mode
              || sha256(readExact(finalCommittedFd, finalCommittedStat.size))
                !== EXPO_57_TEMPLATE.patchedSha256) {
              throw new Error('Android build.gradle final target bytes or metadata changed');
            }
          } finally {
            descriptors.close(finalCommittedFd);
          }
        } catch (finalVerificationError) {
          throw new Error('Android build.gradle final post-fsync verification failed', {
            cause: finalVerificationError,
          });
        }
        state.finalState = 'PATCHED';
        outcome = { status: 'PATCHED' };
      } catch (commitError) {
        restoreOriginalAfterCommitFailure({
          buildGradlePath,
          parentPath,
          parent,
          patchedStat,
          originalBytes: source,
          originalMetadata,
          commitError,
          descriptors,
          state,
        });
      }
    }
  } catch (error) {
    failure = error;
  }

  const finalizationErrors = [];
  if (temp) {
    try {
      cleanupTemp(temp, descriptors);
    } catch (error) {
      finalizationErrors.push(error);
    }
  }
  finalizationErrors.push(...descriptors.closeAll());
  if (failure || finalizationErrors.length > 0) {
    throw classifiedFailure(
      [...(failure ? [failure] : []), ...finalizationErrors],
      state.finalState,
    );
  }
  return outcome;
}

try {
  if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [command, ...args] = process.argv.slice(2);
    const contextFrom = (values) => {
      const [repositoryRoot, runRoot, runNonce, ownerPid, sourceCommit] = values;
      return {
        repositoryRoot,
        runRoot,
        runNonce,
        ownerPid: Number(ownerPid),
        sourceCommit,
      };
    };
    let result;
    if (command === 'acquire-run-lock' && args.length === 5) {
      result = acquireAndroidBuildRunLock(contextFrom(args));
    } else if (command === 'bind-build-target' && args.length === 6) {
      result = bindAndroidBuildTarget(contextFrom(args.slice(1)), args[0]);
    } else if (command === 'enable-embedded-debug' && args.length === 6) {
      result = enableEmbeddedDebugBundle(args[0], contextFrom(args.slice(1)));
    } else if (command === 'release-run-lock' && args.length === 5) {
      result = releaseAndroidBuildRunLock(contextFrom(args));
    } else if (command === 'recover-acquire-failure' && args.length === 5) {
      result = recoverAndroidBuildAcquireFailure(contextFrom(args));
    } else {
      throw new Error(
        'Usage: android-build-control.mjs <acquire-run-lock|bind-build-target|enable-embedded-debug|release-run-lock|recover-acquire-failure> <exact arguments>',
      );
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
  }
} catch (error) {
  const finalState = error && typeof error === 'object' && typeof error.finalState === 'string'
    ? ` [finalState=${error.finalState}]`
    : '';
  process.stderr.write(`mobile E2E Android build control failed${finalState}: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exitCode = 1;
}
