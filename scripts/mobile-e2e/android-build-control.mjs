#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BUNDLE_CONFIG = 'debuggableVariants = [] // NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE';
const PATCH_BYTES = Buffer.from(`\n    ${BUNDLE_CONFIG}`, 'utf8');
const REACT_OPENING = Buffer.from('react {', 'utf8');
const TEMP_ATTEMPTS = 8;
const TEMP_PREFIX = '.build.gradle.neryth-e2e-';
const READ_FLAGS = fs.constants.O_RDONLY
  | (fs.constants.O_NOFOLLOW ?? 0);
const DIRECTORY_FLAGS = READ_FLAGS
  | (fs.constants.O_DIRECTORY ?? 0);
const CREATE_FLAGS = fs.constants.O_RDWR
  | fs.constants.O_CREAT
  | fs.constants.O_EXCL
  | (fs.constants.O_NOFOLLOW ?? 0);

// Generated twice from the locked Expo 57 CNG inputs. Template drift is a hard
// stop: this control deliberately does not interpret or rewrite arbitrary Groovy.
const EXPO_57_TEMPLATE = Object.freeze({
  unmodifiedBytes: 8192,
  unmodifiedSha256: 'a110a28b5fde94f5a971c5cf7bb8d10dabe80f0b909b1e6888e955f8e29ddbe4',
  patchedBytes: 8265,
  patchedSha256: '507b02cfe39324d99194ec4f1b2bff767419300d220857c6928c2b3e7688e136',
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

function readExact(fd, size) {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const count = fs.readSync(fd, bytes, offset, size - offset, offset);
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

function openBoundDirectory(parentPath) {
  const pathStat = fs.lstatSync(parentPath);
  assertOwnedSafe(pathStat, 'directory');
  const fd = fs.openSync(parentPath, DIRECTORY_FLAGS);
  try {
    const fdStat = fs.fstatSync(fd);
    assertOwnedSafe(fdStat, 'directory');
    if (!sameIdentity(pathStat, fdStat, false)) {
      throw new Error('Android build.gradle parent directory identity changed');
    }
    return { fd, stat: fdStat };
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

function assertPathIdentity(targetPath, expected, kind) {
  const current = fs.lstatSync(targetPath);
  assertOwnedSafe(current, kind);
  if (!sameIdentity(current, expected, kind !== 'directory')) {
    throw new Error(`Android build.gradle ${kind} identity changed`);
  }
  return current;
}

function createTemp(parentPath, originalMode, parentStat) {
  for (let attempt = 0; attempt < TEMP_ATTEMPTS; attempt += 1) {
    const nonce = crypto.randomBytes(16).toString('hex');
    const tempPath = path.join(parentPath, `${TEMP_PREFIX}${nonce}.tmp`);
    let fd;
    let created;
    try {
      fd = fs.openSync(tempPath, CREATE_FLAGS, 0o600);
      const openedStat = fs.fstatSync(fd);
      created = { fd, path: tempPath, stat: openedStat };
      fs.fchmodSync(fd, originalMode);
      const fdStat = fs.fstatSync(fd);
      assertOwnedSafe(fdStat, 'file');
      if (fdStat.dev !== parentStat.dev || fdStat.size !== 0 || modeBits(fdStat) !== originalMode) {
        throw new Error('Android build.gradle temporary file identity is unsafe');
      }
      const pathStat = fs.lstatSync(tempPath);
      if (!sameIdentity(pathStat, fdStat)) {
        throw new Error('Android build.gradle temporary file identity changed');
      }
      return { fd, path: tempPath, stat: fdStat };
    } catch (error) {
      if (created) cleanupTemp(created);
      else if (fd !== undefined) fs.closeSync(fd);
      if (error && typeof error === 'object' && error.code === 'EEXIST') continue;
      throw error;
    }
  }
  throw new Error('Android build.gradle could not allocate a unique bounded temporary file');
}

function cleanupTemp(temp) {
  if (!temp) return;
  try {
    if (temp.fd !== undefined) {
      fs.closeSync(temp.fd);
      temp.fd = undefined;
    }
  } catch {
    // Continue to identity-bound cleanup.
  }
  try {
    const current = fs.lstatSync(temp.path);
    if (current.isFile() && !current.isSymbolicLink()
      && current.dev === temp.stat.dev && current.ino === temp.stat.ino) {
      fs.unlinkSync(temp.path);
    }
  } catch (error) {
    if (!error || typeof error !== 'object' || error.code !== 'ENOENT') throw error;
  }
}

function prepareVerifiedTemp(parentPath, originalMode, parentStat, bytes, expectedDigest) {
  const temp = createTemp(parentPath, originalMode, parentStat);
  try {
    writeAll(temp.fd, bytes);
    fs.fsyncSync(temp.fd);
    const persistedStat = fs.fstatSync(temp.fd);
    if (persistedStat.dev !== temp.stat.dev || persistedStat.ino !== temp.stat.ino
      || persistedStat.size !== bytes.length || modeBits(persistedStat) !== originalMode) {
      throw new Error('Android build.gradle temporary file changed during write');
    }
    const persisted = readExact(temp.fd, persistedStat.size);
    if (sha256(persisted) !== expectedDigest) {
      throw new Error('Android build.gradle temporary file failed digest verification');
    }
    return { ...temp, persistedStat };
  } catch (error) {
    cleanupTemp(temp);
    throw error;
  }
}

function restoreOriginalAfterCommitFailure({
  buildGradlePath,
  parentPath,
  parent,
  patchedStat,
  originalBytes,
  originalMode,
  commitError,
}) {
  let rollback = prepareVerifiedTemp(
    parentPath,
    originalMode,
    parent.stat,
    originalBytes,
    EXPO_57_TEMPLATE.unmodifiedSha256,
  );
  try {
    assertPathIdentity(parentPath, parent.stat, 'directory');
    assertPathIdentity(buildGradlePath, patchedStat, 'file');
    const rollbackPathStat = assertPathIdentity(rollback.path, rollback.persistedStat, 'file');
    if (rollbackPathStat.dev !== parent.stat.dev) {
      throw new Error('Android build.gradle rollback file left the bound parent filesystem');
    }
    fs.closeSync(rollback.fd);
    rollback.fd = undefined;
    fs.renameSync(rollback.path, buildGradlePath);
    const restoredStat = rollback.persistedStat;
    rollback = undefined;
    assertPathIdentity(parentPath, parent.stat, 'directory');
    assertPathIdentity(buildGradlePath, restoredStat, 'file');
    const restoredFd = fs.openSync(buildGradlePath, READ_FLAGS);
    try {
      const currentRestoredStat = fs.fstatSync(restoredFd);
      if (!sameIdentity(currentRestoredStat, restoredStat)
        || sha256(readExact(restoredFd, currentRestoredStat.size)) !== EXPO_57_TEMPLATE.unmodifiedSha256) {
        throw new Error('Android build.gradle original-byte restoration failed verification');
      }
    } finally {
      fs.closeSync(restoredFd);
    }
    try {
      fs.fsyncSync(parent.fd);
    } catch (rollbackSyncError) {
      throw new AggregateError(
        [commitError, rollbackSyncError],
        'Android build.gradle atomic commit failed; original bytes were restored but durability is unverified',
      );
    }
  } finally {
    if (rollback) cleanupTemp(rollback);
  }
  throw new Error('Android build.gradle atomic commit failed; original bytes were restored', {
    cause: commitError,
  });
}

export function enableEmbeddedDebugBundle(buildGradlePath) {
  if (!path.isAbsolute(buildGradlePath) || path.basename(buildGradlePath) !== 'build.gradle') {
    throw new Error('Android build.gradle path must be an absolute build.gradle path');
  }
  const parentPath = path.dirname(buildGradlePath);
  const parent = openBoundDirectory(parentPath);
  let originalFd;
  let temp;
  try {
    const pathStat = fs.lstatSync(buildGradlePath);
    assertOwnedSafe(pathStat, 'file');
    if (![EXPO_57_TEMPLATE.unmodifiedBytes, EXPO_57_TEMPLATE.patchedBytes].includes(pathStat.size)
      || pathStat.dev !== parent.stat.dev) {
      throw new Error('Android build.gradle is unsafe or has an unexpected size');
    }

    originalFd = fs.openSync(buildGradlePath, READ_FLAGS);
    const originalStat = fs.fstatSync(originalFd);
    assertOwnedSafe(originalStat, 'file');
    if (!sameIdentity(pathStat, originalStat)) {
      throw new Error('Android build.gradle file identity changed during open');
    }
    const source = readExact(originalFd, originalStat.size);
    const sourceDigest = sha256(source);
    if (sourceDigest === EXPO_57_TEMPLATE.patchedSha256) {
      assertPinnedSemantics(source, true);
      assertPathIdentity(parentPath, parent.stat, 'directory');
      assertPathIdentity(buildGradlePath, originalStat, 'file');
      const currentPatchedStat = fs.fstatSync(originalFd);
      if (!sameIdentity(currentPatchedStat, originalStat)
        || sha256(readExact(originalFd, currentPatchedStat.size)) !== EXPO_57_TEMPLATE.patchedSha256) {
        throw new Error('Android build.gradle patched file changed during read-only verification');
      }
      return { status: 'ALREADY_PATCHED' };
    }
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
      modeBits(originalStat),
      parent.stat,
      patched,
      EXPO_57_TEMPLATE.patchedSha256,
    );

    assertPathIdentity(parentPath, parent.stat, 'directory');
    assertPathIdentity(buildGradlePath, originalStat, 'file');
    const currentOriginalStat = fs.fstatSync(originalFd);
    if (!sameIdentity(currentOriginalStat, originalStat)
      || sha256(readExact(originalFd, currentOriginalStat.size)) !== EXPO_57_TEMPLATE.unmodifiedSha256) {
      throw new Error('Android build.gradle original changed before atomic commit');
    }
    fs.closeSync(temp.fd);
    temp.fd = undefined;
    const tempPathStat = assertPathIdentity(temp.path, temp.persistedStat, 'file');
    if (tempPathStat.dev !== parent.stat.dev) {
      throw new Error('Android build.gradle temporary file left the bound parent filesystem');
    }
    fs.renameSync(temp.path, buildGradlePath);
    const patchedStat = temp.persistedStat;
    temp = undefined;
    try {
      assertPathIdentity(parentPath, parent.stat, 'directory');
      assertPathIdentity(buildGradlePath, patchedStat, 'file');
      const committedFd = fs.openSync(buildGradlePath, READ_FLAGS);
      try {
        const committedStat = fs.fstatSync(committedFd);
        if (!sameIdentity(committedStat, patchedStat)
          || sha256(readExact(committedFd, committedStat.size)) !== EXPO_57_TEMPLATE.patchedSha256) {
          throw new Error('Android build.gradle atomic commit failed verification');
        }
      } finally {
        fs.closeSync(committedFd);
      }
      fs.fsyncSync(parent.fd);
    } catch (commitError) {
      restoreOriginalAfterCommitFailure({
        buildGradlePath,
        parentPath,
        parent,
        patchedStat,
        originalBytes: source,
        originalMode: modeBits(originalStat),
        commitError,
      });
    }
    return { status: 'PATCHED' };
  } finally {
    if (temp) cleanupTemp(temp);
    if (originalFd !== undefined) fs.closeSync(originalFd);
    fs.closeSync(parent.fd);
  }
}

try {
  if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [command, buildGradlePath] = process.argv.slice(2);
    if (command !== 'enable-embedded-debug') {
      throw new Error('Usage: android-build-control.mjs enable-embedded-debug <absolute-build.gradle>');
    }
    process.stdout.write(`${JSON.stringify(enableEmbeddedDebugBundle(buildGradlePath))}\n`);
  }
} catch (error) {
  process.stderr.write(`mobile E2E Android build control failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exitCode = 1;
}
