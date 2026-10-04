#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const IDENTITY = 'neryth-owner-mac-backup';
const NAMESPACE = 'neryth-owner-mac-recovery-ack-v1';
const ALLOWED_SIGNERS_PATH = '/etc/neryth/owner-mac-recovery-allowed-signers';
const BACKUP_LOCK_PATH = '/etc/neryth/owner-mac-recovery-backup.lock';
const BACKUP_LOCK_FD = 3;
const BACKUP_LOCK_DESCRIPTOR_PATH = `/proc/self/fd/${BACKUP_LOCK_FD}`;
const BACKUP_DIRECTORY_BINDING_REPORT_FD = 4;
const BACKUP_DIRECTORY_BINDING_REPORT_ENV = 'NERYTH_BACKUP_DIRECTORY_BINDING_REPORT_FD';
const MAX_BACKUP_DIRECTORY_BINDING_REPORT_BYTES = 128;
const MAX_ENVELOPE_BYTES = 1024 * 1024;
const MAX_JSON_BYTES = 512 * 1024;
const MAX_SIGNATURE_BYTES = 64 * 1024;
const MAX_ACK_AGE_MILLISECONDS = 15 * 60 * 1000;
const MAX_FUTURE_SKEW_MILLISECONDS = 60 * 1000;
const MAX_CIPHERTEXT_BYTES = 1024 * 1024 * 1024 * 1024;
const MAX_VALIDATION_PLAINTEXT_BYTES = 1024 * 1024 * 1024 * 1024;
const RECOVERY_GNUPG_HOME = path.join(os.homedir(), 'Library/Application Support/NerythBackupRecovery/gnupg');
const GPG_AGENT_START_TIMEOUT_MILLISECONDS = 10 * 1000;
const GPG_AGENT_PROBE_TIMEOUT_MILLISECONDS = 5 * 1000;
const RECOVERY_TOOLCHAIN_ROOT = '/opt/neryth/owner-mac-recovery/toolchains/v1';
const RECOVERY_TOOL_AUTHORITY_PATH = `${RECOVERY_TOOLCHAIN_ROOT}/recovery-tools.json`;
const APPROVED_POSTGRES_CLIENT_VERSION = '16.15';
const APPROVED_POSTGRES_RESTORE_VERSION = 'pg_restore (PostgreSQL) 16.15';
const APPROVED_POSTGRES_SOURCE_SHA256 = 'c1575341fa7bd40f5274ea465b34390f4dc64cdd0770af327005caaeb9f6b7ed';
const RECOVERY_TOOL_PATHS = Object.freeze({
  gpg: `${RECOVERY_TOOLCHAIN_ROOT}/bin/gpg`,
  gpg_agent: `${RECOVERY_TOOLCHAIN_ROOT}/bin/gpg-agent`,
  gpg_connect_agent: `${RECOVERY_TOOLCHAIN_ROOT}/bin/gpg-connect-agent`,
  gpgconf: `${RECOVERY_TOOLCHAIN_ROOT}/bin/gpgconf`,
  node: `${RECOVERY_TOOLCHAIN_ROOT}/bin/node`,
  pg_restore: `${RECOVERY_TOOLCHAIN_ROOT}/bin/pg_restore`,
  pinentry: `${RECOVERY_TOOLCHAIN_ROOT}/bin/pinentry-tty`,
});

class RecoveryContractError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RecoveryContractError';
  }
}

function invariant(condition, message) {
  if (!condition) throw new RecoveryContractError(message);
}

function unlinkIfPresent(file) {
  try {
    fs.unlinkSync(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function removeDirectoryIfPresent(directory) {
  try {
    fs.rmdirSync(directory);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function normalized(value) {
  if (Array.isArray(value)) return value.map(normalized);
  if (value && typeof value === 'object' && !Buffer.isBuffer(value)) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, normalized(value[key])]));
  }
  return value;
}

function canonicalBytes(value) {
  return Buffer.from(`${JSON.stringify(normalized(value))}\n`, 'utf8');
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function hasExactKeys(value, required, optional = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = Object.keys(value).sort();
  const allowed = [...required, ...optional];
  if (!required.every((key) => Object.hasOwn(value, key))) return false;
  if (!actual.every((key) => allowed.includes(key))) return false;
  return new Set(actual).size === actual.length;
}

function parseCanonicalJson(bytes, label, maxBytes = MAX_JSON_BYTES) {
  invariant(Buffer.isBuffer(bytes), `${label} must be supplied as bytes`);
  invariant(bytes.length > 0 && bytes.length <= maxBytes, `${label} is outside the safe byte bound`);
  invariant(!bytes.includes(0), `${label} contains a NUL byte`);
  let value;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new RecoveryContractError(`${label} is not valid JSON`);
  }
  invariant(bytes.equals(canonicalBytes(value)), `${label} must be canonical JSON with one trailing newline`);
  return value;
}

function assertAbsoluteCanonical(file, label) {
  invariant(typeof file === 'string' && path.isAbsolute(file), `${label} path must be absolute`);
  const resolved = path.resolve(file);
  invariant(resolved === file, `${label} path must be normalized`);
}

function assertSecureAncestors(file, label, ownerUid = null) {
  assertAbsoluteCanonical(file, label);
  let current = path.dirname(file);
  const effectiveUid = process.getuid();
  for (;;) {
    let stat;
    try {
      stat = fs.lstatSync(current, { bigint: true });
    } catch {
      throw new RecoveryContractError(`${label} ancestor metadata is unavailable`);
    }
    invariant(stat.isDirectory() && !stat.isSymbolicLink(), `${label} ancestor must be a real directory`);
    const uid = Number(stat.uid);
    if (ownerUid === null) {
      invariant(uid === 0 || uid === effectiveUid, `${label} ancestor owner is untrusted`);
    } else {
      invariant(uid === ownerUid, `${label} ancestor owner is untrusted`);
    }
    const mode = Number(stat.mode & 0o777n);
    const stickyRoot = uid === 0 && Number(stat.mode & 0o1000n) !== 0;
    invariant((mode & 0o022) === 0 || stickyRoot,
      `${label} ancestor must not permit an untrusted rename or replacement`);
    invariant(fs.realpathSync.native(current) === current, `${label} ancestor path is not canonical`);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

function readBoundFile(file, {
  label = 'file', maxBytes = MAX_JSON_BYTES, mode = 0o600,
  ownerUid = process.getuid(), ancestorOwnerUid = null, allowEmpty = false,
} = {}) {
  assertSecureAncestors(file, label, ancestorOwnerUid);
  let before;
  try {
    before = fs.lstatSync(file, { bigint: true });
  } catch {
    throw new RecoveryContractError(`${label} is missing`);
  }
  invariant(before.isFile() && !before.isSymbolicLink(), `${label} must be a regular non-symlink file`);
  invariant(before.nlink === 1n, `${label} must have exactly one link`);
  invariant(Number(before.uid) === ownerUid, `${label} owner is invalid`);
  invariant(Number(before.mode & 0o777n) === mode, `${label} mode is invalid`);
  invariant(before.size <= BigInt(maxBytes) && (allowEmpty || before.size > 0n), `${label} size is unsafe`);
  invariant(Boolean(fs.constants.O_NOFOLLOW), `${label} cannot be read without O_NOFOLLOW support`);
  let descriptor;
  let opened;
  let bytes;
  try {
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    opened = fs.fstatSync(descriptor, { bigint: true });
    invariant(opened.isFile() && opened.dev === before.dev && opened.ino === before.ino,
      `${label} inode changed while opening`);
    invariant(opened.nlink === 1n && Number(opened.uid) === ownerUid,
      `${label} link count or owner changed while opening`);
    invariant(Number(opened.mode & 0o777n) === mode, `${label} mode changed while opening`);
    invariant(opened.size <= BigInt(maxBytes) && (allowEmpty || opened.size > 0n), `${label} size is unsafe`);
    bytes = fs.readFileSync(descriptor);
    const afterRead = fs.fstatSync(descriptor, { bigint: true });
    invariant(afterRead.dev === opened.dev && afterRead.ino === opened.ino
      && afterRead.size === opened.size && afterRead.mtimeNs === opened.mtimeNs
      && afterRead.ctimeNs === opened.ctimeNs && afterRead.nlink === 1n,
    `${label} changed while reading`);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
  const after = fs.lstatSync(file, { bigint: true });
  invariant(after.isFile() && !after.isSymbolicLink()
    && after.dev === before.dev && after.ino === before.ino
    && after.size === before.size && after.mtimeNs === before.mtimeNs
    && after.ctimeNs === before.ctimeNs && after.nlink === 1n,
  `${label} path changed after reading`);
  invariant(bytes.length <= maxBytes && (allowEmpty || bytes.length > 0), `${label} bytes are outside the safe bound`);
  return Object.freeze({ bytes, stat: opened, sha256: sha256(bytes) });
}

function inspectBoundFile(file, {
  label = 'file', maxBytes, mode = 0o600,
  ownerUid = process.getuid(), ancestorOwnerUid = null,
} = {}) {
  invariant(Number.isSafeInteger(maxBytes) && maxBytes > 0, `${label} maximum size is invalid`);
  assertSecureAncestors(file, label, ancestorOwnerUid);
  const before = fs.lstatSync(file, { bigint: true });
  invariant(before.isFile() && !before.isSymbolicLink(), `${label} must be a regular non-symlink file`);
  invariant(before.nlink === 1n, `${label} must have exactly one link`);
  invariant(Number(before.uid) === ownerUid, `${label} owner is invalid`);
  invariant(Number(before.mode & 0o777n) === mode, `${label} mode is invalid`);
  invariant(before.size > 0n && before.size <= BigInt(maxBytes), `${label} size is unsafe`);
  let descriptor;
  const digest = crypto.createHash('sha256');
  let total = 0;
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  try {
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const opened = fs.fstatSync(descriptor, { bigint: true });
    invariant(opened.isFile() && opened.dev === before.dev && opened.ino === before.ino
      && opened.nlink === 1n && Number(opened.uid) === ownerUid
      && Number(opened.mode & 0o777n) === mode && opened.size === before.size,
    `${label} changed while opening`);
    for (;;) {
      const count = fs.readSync(descriptor, chunk, 0, chunk.length, null);
      if (count === 0) break;
      total += count;
      invariant(total <= maxBytes && total <= Number(before.size), `${label} grew beyond its bound while hashing`);
      digest.update(chunk.subarray(0, count));
    }
    const afterRead = fs.fstatSync(descriptor, { bigint: true });
    invariant(BigInt(total) === before.size && afterRead.dev === before.dev && afterRead.ino === before.ino
      && afterRead.size === before.size && afterRead.mtimeNs === before.mtimeNs
      && afterRead.ctimeNs === before.ctimeNs && afterRead.nlink === 1n,
    `${label} changed while hashing`);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
  const after = fs.lstatSync(file, { bigint: true });
  invariant(after.isFile() && !after.isSymbolicLink() && after.dev === before.dev && after.ino === before.ino
    && after.size === before.size && after.mtimeNs === before.mtimeNs
    && after.ctimeNs === before.ctimeNs && after.nlink === 1n,
  `${label} path changed after hashing`);
  return Object.freeze({ bytes: total, sha256: digest.digest('hex'), stat: before });
}

function requireHex(value, length, label) {
  invariant(typeof value === 'string' && new RegExp(`^[0-9a-f]{${length}}$`).test(value), `${label} is invalid`);
}

function requireSetId(value) {
  invariant(typeof value === 'string'
    && /^(?:scheduled_|predeploy_)?[0-9]{8}_[0-9]{6}$/.test(value), 'recovery set id is invalid');
}

function requireUtc(value, label) {
  invariant(typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)
    && Number.isFinite(Date.parse(value)), `${label} is not an exact UTC timestamp`);
  return Date.parse(value);
}

function requireArtifact(value, expectedName, label) {
  invariant(hasExactKeys(value, ['bytes', 'name', 'sha256']), `${label} artifact fields are invalid`);
  invariant(value.name === expectedName, `${label} artifact name mismatch`);
  invariant(Number.isSafeInteger(value.bytes) && value.bytes > 0, `${label} artifact byte count is invalid`);
  requireHex(value.sha256, 64, `${label} artifact SHA`);
}

function inspectArtifact(setDirectory, name, label, trust) {
  invariant(path.basename(name) === name && !name.includes('/'), `${label} filename is unsafe`);
  const binding = inspectBoundFile(path.join(setDirectory, name), {
    label,
    maxBytes: label.includes('ciphertext') ? MAX_CIPHERTEXT_BYTES : MAX_JSON_BYTES,
    mode: 0o600,
    ownerUid: trust.ownerUid,
    ancestorOwnerUid: trust.ancestorOwnerUid,
  });
  return Object.freeze({ name, bytes: binding.bytes, sha256: binding.sha256 });
}

function validateRecoveryToolAuthority(value) {
  const toolNames = Object.keys(RECOVERY_TOOL_PATHS);
  invariant(hasExactKeys(value, [
    'dependency_policy', 'gpg_agent_policy', 'platform', 'postgres_policy',
    'runtime', 'toolchain', 'tools', 'version',
  ])
    && value.version === 1 && value.platform === 'darwin-arm64'
    && value.toolchain === 'neryth-owner-mac-recovery-v1'
    && value.dependency_policy === 'bundle-only-no-relative-loads-v1'
    && hasExactKeys(value.gpg_agent_policy,
      ['process_attestation', 'socket_name', 'version'])
    && value.gpg_agent_policy.version === 1
    && value.gpg_agent_policy.socket_name === 'S.gpg-agent'
    && value.gpg_agent_policy.process_attestation
      === 'gpg-connect-agent-getinfo-pid-plus-ps-comm-v1'
    && hasExactKeys(value.postgres_policy,
      ['pg_restore_version', 'source_tar_sha256', 'version'])
    && value.postgres_policy.version === APPROVED_POSTGRES_CLIENT_VERSION
    && value.postgres_policy.pg_restore_version === APPROVED_POSTGRES_RESTORE_VERSION
    && value.postgres_policy.source_tar_sha256 === APPROVED_POSTGRES_SOURCE_SHA256
    && hasExactKeys(value.tools, toolNames) && Array.isArray(value.runtime)
    && value.runtime.length >= toolNames.length && value.runtime.length <= 256,
  'owner-Mac recovery tool authority fields are invalid or do not pin PostgreSQL 16.15 and the isolated GPG agent');
  const runtimePaths = new Set();
  for (const item of value.runtime) {
    invariant(hasExactKeys(item, ['bytes', 'mode', 'path', 'sha256'])
      && typeof item.path === 'string' && item.path.startsWith(`${RECOVERY_TOOLCHAIN_ROOT}/`)
      && path.resolve(item.path) === item.path && !runtimePaths.has(item.path)
      && Number.isSafeInteger(item.bytes) && item.bytes > 0 && item.bytes <= 1024 * 1024 * 1024
      && (item.mode === 0o444 || item.mode === 0o555),
    'owner-Mac recovery runtime entry is invalid');
    requireHex(item.sha256, 64, 'owner-Mac recovery runtime SHA');
    runtimePaths.add(item.path);
  }
  for (const name of toolNames) {
    const entry = value.tools[name];
    invariant(hasExactKeys(entry, ['path', 'sha256', 'version'])
      && entry.path === RECOVERY_TOOL_PATHS[name]
      && typeof entry.version === 'string' && entry.version.length > 0 && entry.version.length <= 256
      && runtimePaths.has(entry.path),
    `trusted ${name} authority entry is invalid`);
    requireHex(entry.sha256, 64, `trusted ${name} executable SHA`);
  }
  const gpgVersion = value.tools.gpg.version.match(/^gpg \(GnuPG\) (\d+\.\d+\.\d+)$/)?.[1];
  invariant(gpgVersion
    && value.tools.gpg_agent.version === `gpg-agent (GnuPG) ${gpgVersion}`
    && value.tools.gpg_connect_agent.version === `gpg-connect-agent (GnuPG) ${gpgVersion}`
    && value.tools.gpgconf.version === `gpgconf (GnuPG) ${gpgVersion}`,
  'owner-Mac GPG client and agent authority versions must match exactly');
  invariant(value.tools.pg_restore.version === APPROVED_POSTGRES_RESTORE_VERSION,
    'owner-Mac PostgreSQL recovery client must be exact approved version 16.15');
  return value;
}

function verifyTrustedRecoveryToolchain() {
  invariant(process.platform === 'darwin' && process.arch === 'arm64',
    'owner-Mac recovery toolchain requires the exact darwin-arm64 platform');
  const authority = readBoundFile(RECOVERY_TOOL_AUTHORITY_PATH, {
    label: 'owner-Mac recovery tool authority', maxBytes: MAX_JSON_BYTES,
    mode: 0o444, ownerUid: 0, ancestorOwnerUid: 0,
  });
  const value = validateRecoveryToolAuthority(
    parseCanonicalJson(authority.bytes, 'owner-Mac recovery tool authority'),
  );
  const runtime = new Map();
  for (const item of value.runtime) {
    invariant(hasExactKeys(item, ['bytes', 'mode', 'path', 'sha256'])
      && typeof item.path === 'string' && item.path.startsWith(`${RECOVERY_TOOLCHAIN_ROOT}/`)
      && path.resolve(item.path) === item.path && !runtime.has(item.path)
      && Number.isSafeInteger(item.bytes) && item.bytes > 0 && item.bytes <= 1024 * 1024 * 1024
      && (item.mode === 0o444 || item.mode === 0o555),
    'owner-Mac recovery runtime entry is invalid');
    requireHex(item.sha256, 64, 'owner-Mac recovery runtime SHA');
    const inspected = inspectBoundFile(item.path, {
      label: 'owner-Mac recovery runtime file', maxBytes: item.bytes,
      mode: item.mode, ownerUid: 0, ancestorOwnerUid: 0,
    });
    invariant(inspected.bytes === item.bytes && inspected.sha256 === item.sha256,
      'owner-Mac recovery runtime file binding mismatch');
    runtime.set(item.path, Object.freeze({ authority: item, inspected }));
  }
  const otoolStat = fs.lstatSync('/usr/bin/otool', { bigint: true });
  invariant(otoolStat.isFile() && !otoolStat.isSymbolicLink() && Number(otoolStat.uid) === 0
    && Number(otoolStat.mode & 0o022n) === 0 && Number(otoolStat.mode & 0o111n) !== 0,
  'fixed Mach-O dependency verifier is unavailable or unsafe');
  for (const [runtimePath, runtimeItem] of runtime) {
    const linkage = runExact('/usr/bin/otool', ['-L', runtimePath], {},
      'owner-Mac recovery runtime linkage validation').stdout;
    invariant(!linkage.includes('@rpath') && !linkage.includes('@loader_path')
      && !linkage.includes('@executable_path') && !linkage.includes('/opt/homebrew/')
      && !linkage.includes('/usr/local/'),
    'owner-Mac recovery runtime contains a mutable or relative dependency');
    const dependencies = linkage.split('\n').slice(1).map((line) => line.trim())
      .filter(Boolean).map((line) => line.split(' (compatibility version ')[0]);
    for (const dependency of dependencies) {
      invariant(dependency.startsWith('/usr/lib/') || dependency.startsWith('/System/Library/')
        || runtime.has(dependency),
      'owner-Mac recovery runtime dependency is outside the attested closure');
    }
    const after = inspectBoundFile(runtimePath, {
      label: 'owner-Mac recovery runtime file after linkage validation',
      maxBytes: runtimeItem.authority.bytes, mode: runtimeItem.authority.mode,
      ownerUid: 0, ancestorOwnerUid: 0,
    });
    invariant(after.stat.dev === runtimeItem.inspected.stat.dev
      && after.stat.ino === runtimeItem.inspected.stat.ino
      && after.sha256 === runtimeItem.inspected.sha256,
    'owner-Mac recovery runtime changed during linkage validation');
  }
  const tools = {};
  for (const [name, entry] of Object.entries(value.tools)) {
    invariant(runtime.has(entry.path) && runtime.get(entry.path).authority.mode === 0o555
      && runtime.get(entry.path).authority.sha256 === entry.sha256,
    `trusted ${name} executable is absent from the attested runtime closure`);
    const executable = inspectBoundFile(entry.path, {
      label: `trusted ${name} executable`, maxBytes: 512 * 1024 * 1024,
      mode: 0o555, ownerUid: 0, ancestorOwnerUid: 0,
    });
    invariant(executable.sha256 === entry.sha256, `trusted ${name} executable SHA mismatch`);
    const version = runExact(entry.path, ['--version'], {}, `trusted ${name} version probe`)
      .stdout.split('\n')[0];
    invariant(version === entry.version, `trusted ${name} executable version mismatch`);
    const executableAfter = inspectBoundFile(entry.path, {
      label: `trusted ${name} executable after version probe`, maxBytes: 512 * 1024 * 1024,
      mode: 0o555, ownerUid: 0, ancestorOwnerUid: 0,
    });
    invariant(executableAfter.stat.dev === executable.stat.dev
      && executableAfter.stat.ino === executable.stat.ino
      && executableAfter.sha256 === executable.sha256,
    `trusted ${name} executable changed during version probe`);
    tools[name] = entry.path;
  }
  return Object.freeze({ authority: value, tools: Object.freeze(tools) });
}

function verifyTrustedRecoveryTool(name) {
  invariant(Object.hasOwn(RECOVERY_TOOL_PATHS, name), 'recovery tool identity is invalid');
  return verifyTrustedRecoveryToolchain().tools[name];
}

function validateMetadata(metadata) {
  const required = [
    'files', 'manifest_sha256', 'offsite_committed', 'offsite_provider',
    'set_id', 'signing_fingerprint', 'source_sha', 'version',
  ];
  invariant(hasExactKeys(metadata, required),
    'owner-Mac metadata fields are invalid');
  invariant(metadata.version === 2, 'owner-Mac metadata version must remain rollout-compatible version 2');
  requireSetId(metadata.set_id);
  requireHex(metadata.manifest_sha256, 64, 'metadata manifest SHA');
  requireHex(metadata.source_sha, 40, 'metadata source SHA');
  invariant(typeof metadata.signing_fingerprint === 'string'
    && /^(?:[A-F0-9]{40}|[A-F0-9]{64})$/.test(metadata.signing_fingerprint),
  'metadata signing fingerprint is invalid');
  invariant((metadata.offsite_committed === false && metadata.offsite_provider === 'owner-mac-pull-pending')
    || (metadata.offsite_committed === true && metadata.offsite_provider === 'owner-mac-encrypted-pull'),
  'metadata off-site state is invalid');
  invariant(hasExactKeys(metadata.files, ['database', 'manifest', 'signature', 'uploads']),
    'metadata file map is invalid');
}

function inspectLogicalRecoverySet({ metadata, setDirectory, verifiedAt, trust = {} }) {
  validateMetadata(metadata);
  requireUtc(verifiedAt, 'verified time');
  const selectedTrust = {
    ownerUid: Object.hasOwn(trust, 'ownerUid') ? trust.ownerUid : process.getuid(),
    ancestorOwnerUid: Object.hasOwn(trust, 'ancestorOwnerUid') ? trust.ancestorOwnerUid : null,
  };
  assertAbsoluteCanonical(setDirectory, 'owner-Mac recovery set');
  const setStat = fs.lstatSync(setDirectory, { bigint: true });
  invariant(setStat.isDirectory() && !setStat.isSymbolicLink(), 'owner-Mac recovery set must be a real directory');
  invariant(Number(setStat.uid) === selectedTrust.ownerUid, 'owner-Mac recovery set owner is invalid');
  invariant(Number(setStat.mode & 0o777n) === 0o700, 'owner-Mac recovery set mode is invalid');
  assertSecureAncestors(path.join(setDirectory, '.probe'), 'owner-Mac recovery set', selectedTrust.ancestorOwnerUid);

  const expectedNames = {
    database: `db_${metadata.set_id}.dump.gpg`,
    uploads: `uploads_${metadata.set_id}.tar.gz.gpg`,
    manifest: `backup_${metadata.set_id}.manifest.json`,
    signature: `backup_${metadata.set_id}.manifest.json.asc`,
  };
  for (const [key, expected] of Object.entries(expectedNames)) {
    invariant(metadata.files[key] === expected, `metadata ${key} filename mismatch`);
  }
  const artifacts = {
    database_ciphertext: inspectArtifact(setDirectory, expectedNames.database, 'database ciphertext', selectedTrust),
    uploads_ciphertext: inspectArtifact(setDirectory, expectedNames.uploads, 'uploads ciphertext', selectedTrust),
    logical_manifest: inspectArtifact(setDirectory, expectedNames.manifest, 'logical manifest', selectedTrust),
    logical_manifest_signature: inspectArtifact(setDirectory, expectedNames.signature, 'logical manifest signature', selectedTrust),
  };
  invariant(artifacts.logical_manifest.sha256 === metadata.manifest_sha256,
    'logical manifest SHA differs from remote metadata');
  const manifestBytes = readBoundFile(path.join(setDirectory, expectedNames.manifest), {
    label: 'logical manifest', maxBytes: MAX_JSON_BYTES, mode: 0o600,
    ownerUid: selectedTrust.ownerUid, ancestorOwnerUid: selectedTrust.ancestorOwnerUid,
  }).bytes;
  const manifest = parseCanonicalJson(manifestBytes, 'logical manifest');
  invariant(hasExactKeys(manifest, ['artifacts', 'kind', 'release_sha', 'set_id', 'timestamp', 'version']),
    'logical manifest v2 fields are invalid');
  invariant(manifest.version === 2 && manifest.set_id === metadata.set_id
    && manifest.release_sha === metadata.source_sha, 'logical manifest identity mismatch');
  invariant(hasExactKeys(manifest.artifacts, ['database', 'uploads']), 'logical manifest artifact map is invalid');
  for (const [key, actual] of [['database', artifacts.database_ciphertext], ['uploads', artifacts.uploads_ciphertext]]) {
    const expected = manifest.artifacts[key];
    invariant(hasExactKeys(expected, ['bytes', 'path', 'sha256']), `logical manifest ${key} artifact fields are invalid`);
    const expectedPath = key === 'database' ? `db/${expectedNames.database}` : `uploads/${expectedNames.uploads}`;
    invariant(expected.path === expectedPath && expected.bytes === actual.bytes && expected.sha256 === actual.sha256,
      `logical manifest ${key} artifact binding mismatch`);
  }
  return Object.freeze({ artifacts, manifest, postgres: null, selectedTrust });
}

function minimalChildEnvironment(extra = {}) {
  return Object.freeze({ HOME: os.homedir(), LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', ...extra });
}

function runExact(command, args, options, label) {
  const result = spawnSync(command, args, {
    encoding: 'utf8', maxBuffer: 1024 * 1024,
    env: minimalChildEnvironment(options?.env), input: options?.input,
    timeout: options?.timeout,
  });
  invariant(result.status === 0, `${label} failed`);
  return result;
}

function runExactBinary(command, args, options, label) {
  const result = spawnSync(command, args, {
    encoding: null, maxBuffer: 1024 * 1024,
    env: minimalChildEnvironment(options?.env), input: options?.input,
  });
  invariant(result.status === 0 && Buffer.isBuffer(result.stdout), `${label} failed`);
  return result;
}

function inspectTrustedGpgAgentContext(toolchain, gpgHome) {
  const { authority, tools } = toolchain;
  invariant(authority?.gpg_agent_policy?.socket_name === 'S.gpg-agent'
    && tools?.gpg_agent === RECOVERY_TOOL_PATHS.gpg_agent
    && tools?.gpg_connect_agent === RECOVERY_TOOL_PATHS.gpg_connect_agent
    && tools?.gpgconf === RECOVERY_TOOL_PATHS.gpgconf
    && tools?.pinentry === RECOVERY_TOOL_PATHS.pinentry,
  'isolated GPG agent authority is incomplete');
  assertAbsoluteCanonical(gpgHome, 'dedicated recovery GPG keyring');
  const keyring = fs.lstatSync(gpgHome, { bigint: true });
  invariant(keyring.isDirectory() && !keyring.isSymbolicLink()
    && Number(keyring.uid) === process.getuid() && Number(keyring.mode & 0o777n) === 0o700,
  'dedicated recovery GPG keyring is missing or unsafe');
  assertSecureAncestors(path.join(gpgHome, '.probe'),
    'dedicated recovery GPG keyring', null);

  const socketOutput = runExact(tools.gpgconf, [
    '--homedir', gpgHome, '--list-dirs', 'agent-socket',
  ], { timeout: GPG_AGENT_PROBE_TIMEOUT_MILLISECONDS },
  'dedicated recovery GPG agent socket discovery').stdout.trim();
  const expectedSocket = path.join(gpgHome, authority.gpg_agent_policy.socket_name);
  invariant(socketOutput === expectedSocket,
    'dedicated recovery GPG agent socket is outside the exact keyring');
  assertSecureAncestors(expectedSocket, 'dedicated recovery GPG agent socket', null);
  return Object.freeze({ authority, tools, gpgHome, keyring, expectedSocket });
}

function verifyTrustedGpgAgentRuntime({
  toolchain = verifyTrustedRecoveryToolchain(), gpgHome = RECOVERY_GNUPG_HOME,
} = {}) {
  const { authority, tools, expectedSocket } = inspectTrustedGpgAgentContext(toolchain, gpgHome);
  const socketBefore = fs.lstatSync(expectedSocket, { bigint: true });
  invariant(socketBefore.isSocket() && !socketBefore.isSymbolicLink()
    && Number(socketBefore.uid) === process.getuid() && socketBefore.nlink === 1n
    && Number(socketBefore.mode & 0o077n) === 0,
  'dedicated recovery GPG agent socket is missing or unsafe');

  const agentStatus = runExact(tools.gpg_connect_agent, [
    '--homedir', gpgHome, '--no-autostart', 'GETINFO pid', '/bye',
  ], { timeout: GPG_AGENT_PROBE_TIMEOUT_MILLISECONDS },
  'dedicated recovery GPG agent PID attestation').stdout;
  const pidLines = agentStatus.split('\n').filter((line) => /^D [1-9][0-9]{0,9}$/.test(line));
  invariant(pidLines.length === 1, 'dedicated recovery GPG agent returned an ambiguous PID');
  const pid = pidLines[0].slice(2);
  const processLine = runExact('/bin/ps', [
    '-p', pid, '-o', 'uid=', '-o', 'comm=',
  ], { timeout: GPG_AGENT_PROBE_TIMEOUT_MILLISECONDS },
  'dedicated recovery GPG agent process attestation').stdout.trim();
  const processMatch = processLine.match(/^([0-9]+)\s+(\/[^\n]+)$/);
  invariant(processMatch && Number(processMatch[1]) === process.getuid()
    && processMatch[2] === tools.gpg_agent,
  'dedicated recovery GPG agent process identity is not the pinned executable');
  const agentExecutable = inspectBoundFile(tools.gpg_agent, {
    label: 'running dedicated recovery GPG agent executable', maxBytes: 512 * 1024 * 1024,
    mode: 0o555, ownerUid: 0, ancestorOwnerUid: 0,
  });
  invariant(agentExecutable.sha256 === authority.tools.gpg_agent.sha256,
    'running dedicated recovery GPG agent executable SHA mismatch');
  const socketAfter = fs.lstatSync(expectedSocket, { bigint: true });
  invariant(socketAfter.isSocket() && socketAfter.dev === socketBefore.dev
    && socketAfter.ino === socketBefore.ino && socketAfter.nlink === 1n
    && Number(socketAfter.uid) === process.getuid(),
  'dedicated recovery GPG agent socket changed during attestation');
  return Object.freeze({ pid: Number(pid), socket: expectedSocket });
}

function lstatIfPresent(file) {
  try {
    return fs.lstatSync(file, { bigint: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

function verifyGpgKeyringBinding(context) {
  const after = fs.lstatSync(context.gpgHome, { bigint: true });
  invariant(after.isDirectory() && !after.isSymbolicLink()
    && after.dev === context.keyring.dev && after.ino === context.keyring.ino
    && Number(after.uid) === process.getuid() && Number(after.mode & 0o777n) === 0o700,
  'dedicated recovery GPG keyring changed during agent startup');
  assertSecureAncestors(path.join(context.gpgHome, '.probe'),
    'dedicated recovery GPG keyring', null);
}

function inspectGpgAgentStartLock(lock, expected = null) {
  const actual = fs.lstatSync(lock, { bigint: true });
  invariant(actual.isDirectory() && !actual.isSymbolicLink()
    && Number(actual.uid) === process.getuid() && Number(actual.mode & 0o777n) === 0o700
    && (!expected || (actual.dev === expected.dev && actual.ino === expected.ino))
    && fs.readdirSync(lock).length === 0,
  'dedicated recovery GPG agent startup lock is unsafe or changed');
  assertSecureAncestors(path.join(lock, '.probe'), 'dedicated recovery GPG agent startup lock', null);
  return actual;
}

function requireAbsentGpgAgentRuntime(context) {
  const entries = fs.readdirSync(context.gpgHome);
  invariant(entries.length <= 4096 && !entries.some((entry) => entry.startsWith('S.gpg-agent')),
    'dedicated recovery GPG agent has an existing primary or auxiliary socket entry');
  const lines = runExact('/bin/ps', ['-axo', 'uid=', '-o', 'pid=', '-o', 'comm='],
    { timeout: GPG_AGENT_PROBE_TIMEOUT_MILLISECONDS },
    'dedicated recovery GPG agent process inventory').stdout.split('\n').filter((line) => line.trim());
  for (const line of lines) {
    const fields = line.match(/^\s*([0-9]+)\s+([1-9][0-9]*)\s+(.+?)\s*$/);
    invariant(fields, 'dedicated recovery GPG agent process inventory is ambiguous');
    const executable = fields[3];
    invariant(executable !== context.tools.gpg_agent,
      'pinned recovery GPG agent is already running without its attested primary socket');
    if (path.basename(executable) !== 'gpg-agent') continue;
    const command = runExact('/bin/ps', ['-p', fields[2], '-o', 'args='],
      { timeout: GPG_AGENT_PROBE_TIMEOUT_MILLISECONDS },
      'dedicated recovery GPG agent keyring-use inventory').stdout;
    invariant(!command.includes(context.gpgHome),
      'another GPG agent process already references the dedicated recovery keyring');
  }
  // Recheck after the process inventory, which runs outside this process.
  verifyGpgKeyringBinding(context);
  invariant(!fs.readdirSync(context.gpgHome).some((entry) => entry.startsWith('S.gpg-agent')),
    'dedicated recovery GPG agent socket appeared during startup preflight');
}

function ensureTrustedGpgAgentRuntime() {
  // Starting the agent is a separate lifecycle action; decrypt/readiness verifiers
  // remain pure and never auto-start, kill, replace, or remove any GPG socket.
  const toolchain = verifyTrustedRecoveryToolchain();
  const context = inspectTrustedGpgAgentContext(toolchain, RECOVERY_GNUPG_HOME);
  const attest = () => {
    verifyGpgKeyringBinding(context);
    const result = verifyTrustedGpgAgentRuntime({ toolchain, gpgHome: context.gpgHome });
    verifyGpgKeyringBinding(context);
    return result;
  };
  if (lstatIfPresent(context.expectedSocket)) return attest();

  const lock = path.join(context.gpgHome, '.owner-mac-agent-start.lock');
  const deadline = Date.now() + GPG_AGENT_START_TIMEOUT_MILLISECONDS;
  const wait = () => {
    invariant(Date.now() < deadline, 'dedicated recovery GPG agent startup timed out');
    globalThis.Atomics.wait(new Int32Array(new globalThis.SharedArrayBuffer(4)), 0, 0, 100);
  };
  let ownedLock;
  for (;;) {
    invariant(Date.now() < deadline, 'dedicated recovery GPG agent startup timed out');
    verifyGpgKeyringBinding(context);
    try {
      fs.mkdirSync(lock, { mode: 0o700 });
      ownedLock = inspectGpgAgentStartLock(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        inspectGpgAgentStartLock(lock);
      } catch (inspectionError) {
        if (inspectionError.code !== 'ENOENT') throw inspectionError;
        // The other helper may have released its lock after mkdir returned
        // EEXIST. Retry acquisition without deleting or adopting its entry.
        wait();
        continue;
      }
      if (lstatIfPresent(context.expectedSocket)) return attest();
      wait();
    }
  }
  try {
    inspectGpgAgentStartLock(lock, ownedLock);
    if (lstatIfPresent(context.expectedSocket)) return attest();
    requireAbsentGpgAgentRuntime(context);
    inspectGpgAgentStartLock(lock, ownedLock);
    invariant(Date.now() < deadline, 'dedicated recovery GPG agent startup preflight timed out');
    const started = spawnSync(context.tools.gpg_agent, [
      '--options', '/dev/null', '--homedir', context.gpgHome,
      '--pinentry-program', context.tools.pinentry, '--daemon',
    ], {
      encoding: 'utf8', maxBuffer: 1024 * 1024,
      timeout: Math.min(GPG_AGENT_PROBE_TIMEOUT_MILLISECONDS, deadline - Date.now()),
      env: minimalChildEnvironment(),
    });
    invariant(started.status === 0 && !started.error && !started.signal,
      'pinned dedicated recovery GPG agent startup failed or timed out');
    for (;;) {
      verifyGpgKeyringBinding(context);
      inspectGpgAgentStartLock(lock, ownedLock);
      if (lstatIfPresent(context.expectedSocket)) return attest();
      wait();
    }
  } finally {
    // Only release this invocation's exact empty directory. Stale/foreign locks
    // and every agent process/socket remain available for explicit recovery.
    verifyGpgKeyringBinding(context);
    inspectGpgAgentStartLock(lock, ownedLock);
    fs.rmdirSync(lock);
  }
}

function requireSingleValidSignature(statusText, fingerprint) {
  const signatures = statusText.split('\n').filter((line) => line.startsWith('[GNUPG:] VALIDSIG '));
  invariant(signatures.length === 1
    && signatures[0].split(/\s+/)[2]?.toUpperCase() === fingerprint,
  'logical manifest must have exactly one VALIDSIG from the pinned fingerprint');
}

function verifyGpgManifestExact({
  setDirectory, metadata, trust, gpgHome = path.join(os.homedir(), '.gnupg'),
  gpg = '/usr/bin/gpg',
}) {
  const gpgStat = fs.lstatSync(gpg, { bigint: true });
  invariant(gpgStat.isFile() && !gpgStat.isSymbolicLink() && Number(gpgStat.mode & 0o111n) !== 0,
    'fixed GPG verifier is unavailable or unsafe');
  const manifest = path.join(setDirectory, metadata.files.manifest);
  const signature = path.join(setDirectory, metadata.files.signature);
  const result = runExact(gpg, [
    '--batch', '--homedir', gpgHome, '--status-fd', '1', '--verify', signature, manifest,
  ], {}, 'logical manifest detached-signature verification');
  requireSingleValidSignature(result.stdout, metadata.signing_fingerprint);
  // Reattest the two GPG inputs after the verifier subprocess.
  for (const key of ['manifest', 'signature']) {
    inspectArtifact(setDirectory, metadata.files[key], `logical ${key}`, trust);
  }
}

function validateTarListing(listing, verboseListing) {
  const names = listing.split('\n').filter(Boolean);
  invariant(names.length > 0, 'uploads tar listing is empty');
  for (const entry of names) {
    invariant(entry === 'app/uploads' || entry === 'app/uploads/' || entry.startsWith('app/uploads/'),
      'uploads tar contains an out-of-scope path');
    invariant(!entry.startsWith('/') && !entry.includes('//')
      && !entry.split('/').some((segment) => segment === '.' || segment === '..'),
    'uploads tar contains an unsafe path');
  }
  const verbose = verboseListing.split('\n').filter(Boolean);
  invariant(verbose.length === names.length && verbose.every((line) => ['-', 'd'].includes(line[0])),
    'uploads tar contains a link or unsafe entry type');
}

const BOUNDED_DECRYPT_HELPER = String.raw`
'use strict';
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const [gpg, gpgHome, ciphertext, output, maximumText] = process.argv.slice(1);
const maximum = Number(maximumText);
let descriptor;
let opened;
let child;
let total = 0;
let stderrBytes = 0;
let failure = '';
const cleanup = () => {
  if (descriptor !== undefined) { try { fs.closeSync(descriptor); } catch {} descriptor = undefined; }
  try { fs.unlinkSync(output); } catch {}
};
const refuse = (message) => {
  failure = failure || message;
  if (child && child.exitCode === null) child.kill('SIGKILL');
};
try {
  if (!Number.isSafeInteger(maximum) || maximum <= 0 || !fs.constants.O_NOFOLLOW) throw new Error('invalid bound');
  descriptor = fs.openSync(output,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  opened = fs.fstatSync(descriptor, { bigint: true });
  if (!opened.isFile() || opened.nlink !== 1n || Number(opened.uid) !== process.getuid()
    || Number(opened.mode & 0o777n) !== 0o600) throw new Error('unsafe output inode');
  child = spawn(gpg, ['--batch', '--no-autostart', '--pinentry-mode', 'loopback', '--passphrase', '',
    '--homedir', gpgHome, '--decrypt', ciphertext], {
    env: { HOME: process.env.HOME, LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const timer = setTimeout(() => refuse('decryption timeout'), 30 * 60 * 1000);
  child.on('error', () => refuse('decryptor launch failed'));
  child.stdout.on('data', (chunk) => {
    if (failure) return;
    if (total + chunk.length > maximum) { refuse('plaintext exceeds bound'); return; }
    let offset = 0;
    while (offset < chunk.length) offset += fs.writeSync(descriptor, chunk, offset, chunk.length - offset);
    total += chunk.length;
  });
  child.stderr.on('data', (chunk) => {
    stderrBytes += chunk.length;
    if (stderrBytes > 1024 * 1024) refuse('decryptor stderr exceeds bound');
  });
  child.on('close', (code) => {
    clearTimeout(timer);
    try {
      if (failure || code !== 0 || total <= 0) throw new Error(failure || 'decryption failed');
      fs.fsyncSync(descriptor);
      const after = fs.fstatSync(descriptor, { bigint: true });
      if (after.dev !== opened.dev || after.ino !== opened.ino || after.nlink !== 1n
        || after.size !== BigInt(total) || Number(after.mode & 0o777n) !== 0o600) {
        throw new Error('output inode changed');
      }
      fs.closeSync(descriptor); descriptor = undefined;
      const byPath = fs.lstatSync(output, { bigint: true });
      if (!byPath.isFile() || byPath.isSymbolicLink() || byPath.dev !== opened.dev
        || byPath.ino !== opened.ino || byPath.nlink !== 1n || byPath.size !== BigInt(total)) {
        throw new Error('output path changed');
      }
      process.exitCode = 0;
    } catch (error) {
      cleanup();
      process.stderr.write('bounded decrypt refused\n');
      process.exitCode = 1;
    }
  });
} catch (error) {
  cleanup();
  process.stderr.write('bounded decrypt refused\n');
  process.exitCode = 1;
}
`;

function decryptToExclusiveBoundedFile({
  gpg, gpgHome, ciphertext, output, setDirectory, maximumBytes = MAX_VALIDATION_PLAINTEXT_BYTES,
}) {
  invariant(Number.isSafeInteger(maximumBytes) && maximumBytes > 0
    && maximumBytes <= MAX_VALIDATION_PLAINTEXT_BYTES, 'plaintext validation bound is invalid');
  const filesystem = fs.statfsSync(setDirectory, { bigint: true });
  const available = filesystem.bavail * filesystem.bsize;
  const reserve = 1024n * 1024n * 1024n;
  invariant(available > reserve, 'recovery validation lacks the required free-space reserve');
  const maximum = Number(available - reserve < BigInt(maximumBytes)
    ? available - reserve : BigInt(maximumBytes));
  const result = spawnSync(process.execPath, ['-e', BOUNDED_DECRYPT_HELPER,
    gpg, gpgHome, ciphertext, output, String(maximum)], {
    encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 31 * 60 * 1000,
    env: minimalChildEnvironment(),
  });
  invariant(result.status === 0, 'ciphertext decryption failed or exceeded its inode-bound limit');
  fsyncDirectory(setDirectory, 'recovery validation plaintext parent');
}

function cleanRecoveryValidationWorkspace(directory, trust) {
  const entries = fs.readdirSync(directory);
  for (const name of entries) {
    invariant(/^\.(?:database|uploads)-validation\.[0-9a-f-]{36}$/.test(name),
      'recovery validation workspace contains an unknown entry');
    const file = path.join(directory, name);
    assertSecureAncestors(file, 'stale recovery validation plaintext', trust.ancestorOwnerUid);
    const before = fs.lstatSync(file, { bigint: true });
    invariant(before.isFile() && !before.isSymbolicLink() && Number(before.uid) === trust.ownerUid
      && Number(before.mode & 0o777n) === 0o600 && before.nlink === 1n,
    'stale recovery validation plaintext inode is unsafe');
    let descriptor;
    try {
      descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const opened = fs.fstatSync(descriptor, { bigint: true });
      const byPath = fs.lstatSync(file, { bigint: true });
      invariant(opened.isFile() && opened.dev === before.dev && opened.ino === before.ino
        && opened.nlink === 1n && Number(opened.uid) === trust.ownerUid
        && Number(opened.mode & 0o777n) === 0o600
        && byPath.dev === opened.dev && byPath.ino === opened.ino && byPath.nlink === 1n,
      'stale recovery validation plaintext changed before cleanup');
      fs.unlinkSync(file);
      const unlinked = fs.fstatSync(descriptor, { bigint: true });
      invariant(unlinked.dev === opened.dev && unlinked.ino === opened.ino && unlinked.nlink === 0n,
        'stale recovery validation plaintext retained an unexpected link');
      fsyncDirectory(directory, 'recovery validation stale cleanup parent');
    } finally {
      if (descriptor !== undefined) fs.closeSync(descriptor);
    }
  }
}

function verifyLogicalRecoverySetLocally({ metadata, setDirectory, trust, tools = null }) {
  const trustedToolchain = tools ? null : verifyTrustedRecoveryToolchain();
  const selectedTools = tools || {
    gpg: trustedToolchain.tools.gpg,
    pgRestore: trustedToolchain.tools.pg_restore,
    tar: '/usr/bin/bsdtar',
  };
  const keyring = tools?.gpgHome || RECOVERY_GNUPG_HOME;
  const keyringStat = fs.lstatSync(keyring, { bigint: true });
  invariant(keyringStat.isDirectory() && !keyringStat.isSymbolicLink()
    && Number(keyringStat.uid) === process.getuid() && Number(keyringStat.mode & 0o777n) === 0o700,
  'dedicated recovery GPG keyring is missing or unsafe');
  assertSecureAncestors(path.join(keyring, '.probe'), 'dedicated recovery GPG keyring', null);
  for (const [label, executable] of Object.entries({
    gpg: selectedTools.gpg, pg_restore: selectedTools.pgRestore, tar: selectedTools.tar,
  })) {
    assertAbsoluteCanonical(executable, `fixed ${label} executable`);
    const executableStat = fs.lstatSync(executable, { bigint: true });
    invariant(executableStat.isFile() && !executableStat.isSymbolicLink()
      && Number(executableStat.mode & 0o111n) !== 0,
    `fixed ${label} executable is unavailable or unsafe`);
  }
  const reattestAgent = tools
    ? (tools.verifyGpgAgentRuntime || (() => {}))
    : (() => verifyTrustedGpgAgentRuntime({ toolchain: trustedToolchain, gpgHome: keyring }));
  reattestAgent();
  verifyGpgManifestExact({
    setDirectory, metadata, trust, gpgHome: keyring, gpg: selectedTools.gpg,
  });
  reattestAgent();
  const validationDirectory = path.join(setDirectory, '.owner-mac-validation');
  makePrivateDirectory(validationDirectory, 'owner-Mac validation workspace',
    trust.ownerUid, trust.ancestorOwnerUid);
  cleanRecoveryValidationWorkspace(validationDirectory, trust);
  const databasePlain = path.join(validationDirectory, `.database-validation.${crypto.randomUUID()}`);
  const uploadsPlain = path.join(validationDirectory, `.uploads-validation.${crypto.randomUUID()}`);
  try {
    for (const [ciphertext, output, label] of [
      [metadata.files.database, databasePlain, 'database'], [metadata.files.uploads, uploadsPlain, 'uploads'],
    ]) {
      decryptToExclusiveBoundedFile({
        gpg: selectedTools.gpg, gpgHome: keyring,
        ciphertext: path.join(setDirectory, ciphertext), output, setDirectory: validationDirectory,
        maximumBytes: tools?.maximumPlaintextBytes,
      });
      reattestAgent();
      inspectBoundFile(output, { label: `${label} validation plaintext`, maxBytes: MAX_CIPHERTEXT_BYTES,
        mode: 0o600, ownerUid: trust.ownerUid, ancestorOwnerUid: trust.ancestorOwnerUid });
    }
    runExact(selectedTools.pgRestore, ['--list', databasePlain], {}, 'database pg_restore list validation');
    const names = runExact(selectedTools.tar, ['-tzf', uploadsPlain], {}, 'uploads tar path listing').stdout;
    const verbose = runExact(selectedTools.tar, ['-tvzf', uploadsPlain], {}, 'uploads tar type listing').stdout;
    validateTarListing(names, verbose);
    reattestAgent();
  } finally {
    for (const temporary of [databasePlain, uploadsPlain]) {
      unlinkIfPresent(temporary);
    }
    fsyncDirectory(validationDirectory, 'owner-Mac validation temporary cleanup');
  }
}

function verifyAndBuildLogicalAcknowledgementBody({
  metadata, setDirectory, verifiedAt, trust = {}, localVerifier = verifyLogicalRecoverySetLocally,
}) {
  const inspected = inspectLogicalRecoverySet({ metadata, setDirectory, verifiedAt, trust });
  localVerifier({ metadata, setDirectory, trust: inspected.selectedTrust });
  // Every verifier runs as a subprocess in production. Hash the exact artifacts
  // again after it returns so a passing result cannot be detached from bytes.
  const after = inspectLogicalRecoverySet({ metadata, setDirectory, verifiedAt, trust });
  invariant(canonicalBytes(after.artifacts).equals(canonicalBytes(inspected.artifacts)),
    'logical recovery artifacts changed during local validation');

  return Object.freeze({
    version: 1,
    identity: IDENTITY,
    namespace: NAMESPACE,
    release_sha: metadata.source_sha,
    recovery_set_id: metadata.set_id,
    aggregate_manifest_sha256: metadata.manifest_sha256,
    child_manifests: [{ kind: 'logical', sha256: metadata.manifest_sha256 }],
    ...(after.postgres ? { system_identifier: after.postgres.system_identifier, timeline: after.postgres.timeline } : {}),
    artifacts: after.artifacts,
    validations: {
      logical_manifest_signature: 'passed',
      database_decrypt: 'passed',
      database_list: 'passed',
      uploads_decrypt: 'passed',
      uploads_tar: 'passed',
      wal: 'not-applicable',
    },
    verified_at: verifiedAt,
  });
}

function validateBodyShape(body) {
  const required = [
    'aggregate_manifest_sha256', 'artifacts', 'child_manifests', 'identity', 'namespace',
    'recovery_set_id', 'release_sha', 'validations', 'verified_at', 'version',
  ];
  invariant(hasExactKeys(body, required),
    'acknowledgement body fields are invalid');
  invariant(body.version === 1, 'acknowledgement body version must be 1');
  invariant(body.identity === IDENTITY, 'acknowledgement identity is invalid');
  invariant(body.namespace === NAMESPACE, 'acknowledgement namespace is invalid');
  requireHex(body.release_sha, 40, 'acknowledgement release SHA');
  requireSetId(body.recovery_set_id);
  requireHex(body.aggregate_manifest_sha256, 64, 'aggregate manifest SHA');
  invariant(Array.isArray(body.child_manifests) && body.child_manifests.length === 1
    && hasExactKeys(body.child_manifests[0], ['kind', 'sha256'])
    && body.child_manifests[0].kind === 'logical'
    && body.child_manifests[0].sha256 === body.aggregate_manifest_sha256,
  'child manifest binding is invalid');
  invariant(hasExactKeys(body.artifacts, [
    'database_ciphertext', 'logical_manifest', 'logical_manifest_signature', 'uploads_ciphertext',
  ]), 'acknowledgement artifact map is invalid');
  requireArtifact(body.artifacts.database_ciphertext, `db_${body.recovery_set_id}.dump.gpg`, 'database ciphertext');
  requireArtifact(body.artifacts.uploads_ciphertext, `uploads_${body.recovery_set_id}.tar.gz.gpg`, 'uploads ciphertext');
  requireArtifact(body.artifacts.logical_manifest, `backup_${body.recovery_set_id}.manifest.json`, 'logical manifest');
  requireArtifact(body.artifacts.logical_manifest_signature,
    `backup_${body.recovery_set_id}.manifest.json.asc`, 'logical manifest signature');
  invariant(hasExactKeys(body.validations, [
    'database_decrypt', 'database_list', 'logical_manifest_signature',
    'uploads_decrypt', 'uploads_tar', 'wal',
  ]), 'acknowledgement validation fields are invalid');
  const expectedValidations = {
    database_decrypt: 'passed', database_list: 'passed', logical_manifest_signature: 'passed',
    uploads_decrypt: 'passed', uploads_tar: 'passed', wal: 'not-applicable',
  };
  invariant(canonicalBytes(body.validations).equals(canonicalBytes(expectedValidations)),
    'acknowledgement validation results are invalid');
  return requireUtc(body.verified_at, 'acknowledgement verified time');
}

function parseEnvelope(envelopeBytes) {
  const envelope = parseCanonicalJson(envelopeBytes, 'owner-Mac acknowledgement envelope', MAX_ENVELOPE_BYTES);
  invariant(hasExactKeys(envelope, ['body', 'signature', 'version']), 'acknowledgement envelope fields are invalid');
  invariant(envelope.version === 1, 'acknowledgement envelope version must be 1');
  validateBodyShape(envelope.body);
  invariant(typeof envelope.signature === 'string' && envelope.signature.length > 0
    && envelope.signature.length <= Math.ceil(MAX_SIGNATURE_BYTES * 4 / 3)
    && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(envelope.signature),
  'acknowledgement detached signature is not canonical base64');
  const signatureBytes = Buffer.from(envelope.signature, 'base64');
  const signatureText = signatureBytes.toString('utf8');
  invariant(signatureBytes.length > 0 && signatureBytes.length <= MAX_SIGNATURE_BYTES
    && /^-----BEGIN SSH SIGNATURE-----\n(?:[A-Za-z0-9+/=]+\n)+-----END SSH SIGNATURE-----\n$/.test(signatureText)
    && (signatureText.match(/-----BEGIN SSH SIGNATURE-----/g) || []).length === 1
    && (signatureText.match(/-----END SSH SIGNATURE-----/g) || []).length === 1,
  'acknowledgement detached signature format is invalid');
  invariant(signatureBytes.toString('base64') === envelope.signature,
    'acknowledgement detached signature base64 is non-canonical');
  return Object.freeze({ envelope, signatureBytes });
}

function validateAllowedSigners(binding) {
  invariant(binding.bytes.length <= MAX_SIGNATURE_BYTES && !binding.bytes.includes(0),
    'trusted allowed-signers bytes are unsafe');
  const text = binding.bytes.toString('utf8');
  invariant(text.endsWith('\n') && text.split('\n').length === 2,
    'trusted allowed-signers must contain exactly one entry');
  const pattern = new RegExp(`^${IDENTITY} namespaces="${NAMESPACE}" ssh-ed25519 [A-Za-z0-9+/]+={0,3}\\n$`);
  invariant(pattern.test(text), 'trusted allowed-signers identity, namespace, or Ed25519 key is invalid');
}

function makePrivateDirectory(directory, label, ownerUid, ancestorOwnerUid) {
  assertAbsoluteCanonical(directory, label);
  const parent = path.dirname(directory);
  assertSecureAncestors(path.join(parent, '.probe'), `${label} parent`, ancestorOwnerUid);
  try {
    fs.mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const stat = fs.lstatSync(directory, { bigint: true });
  invariant(stat.isDirectory() && !stat.isSymbolicLink(), `${label} must be a real directory`);
  invariant(Number(stat.uid) === ownerUid && Number(stat.mode & 0o777n) === 0o700,
    `${label} owner or mode is invalid`);
  assertSecureAncestors(path.join(directory, '.probe'), label, ancestorOwnerUid);
}

function fsyncDirectory(directory, label) {
  assertAbsoluteCanonical(directory, label);
  invariant(Boolean(fs.constants.O_NOFOLLOW), `${label} requires O_NOFOLLOW support`);
  const before = fs.lstatSync(directory, { bigint: true });
  invariant(before.isDirectory() && !before.isSymbolicLink(), `${label} must be a real directory`);
  let descriptor;
  try {
    descriptor = fs.openSync(directory,
      fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    const opened = fs.fstatSync(descriptor, { bigint: true });
    invariant(opened.isDirectory() && opened.dev === before.dev && opened.ino === before.ino,
      `${label} directory inode changed while opening`);
    fs.fsyncSync(descriptor);
    const synced = fs.fstatSync(descriptor, { bigint: true });
    invariant(synced.dev === opened.dev && synced.ino === opened.ino
      && synced.mtimeNs === opened.mtimeNs && synced.ctimeNs === opened.ctimeNs,
    `${label} directory changed while syncing`);
  } catch (error) {
    throw new RecoveryContractError(`${label} fsync failed: ${error.message}`);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
  const after = fs.lstatSync(directory, { bigint: true });
  invariant(after.isDirectory() && !after.isSymbolicLink()
    && after.dev === before.dev && after.ino === before.ino
    && after.mtimeNs === before.mtimeNs && after.ctimeNs === before.ctimeNs,
  `${label} directory path changed after syncing`);
}

function statBinding(stat) {
  return `${stat.dev.toString()}:${stat.ino.toString()}`;
}

function writeCommissionedBackupDirectoryBindingReport(binding) {
  const descriptor = process.env[BACKUP_DIRECTORY_BINDING_REPORT_ENV];
  if (descriptor === undefined) return;
  invariant(descriptor === String(BACKUP_DIRECTORY_BINDING_REPORT_FD),
    'commissioned backup directory binding report descriptor is invalid');
  invariant(/^\d+:\d+$/.test(binding), 'commissioned backup directory binding is invalid');
  const report = Buffer.from(`${binding}\n`, 'utf8');
  invariant(report.length <= MAX_BACKUP_DIRECTORY_BINDING_REPORT_BYTES,
    'commissioned backup directory binding report is oversized');
  try {
    const written = fs.writeSync(BACKUP_DIRECTORY_BINDING_REPORT_FD, report);
    invariant(written === report.length, 'commissioned backup directory binding report was truncated');
  } catch (error) {
    if (error instanceof RecoveryContractError) throw error;
    throw new RecoveryContractError(`commissioned backup directory binding report failed: ${error.message}`);
  }
}

function readCommissionedBackupDirectoryBindingReport(result) {
  const report = result?.output?.[BACKUP_DIRECTORY_BINDING_REPORT_FD];
  invariant(Buffer.isBuffer(report) && report.length > 0
    && report.length <= MAX_BACKUP_DIRECTORY_BINDING_REPORT_BYTES && !report.includes(0),
  'commissioned backup directory binding report is unavailable');
  const text = report.toString('utf8');
  invariant(/^\d+:\d+\n$/.test(text),
    'commissioned backup directory binding report is invalid');
  return text.slice(0, -1);
}

function inspectTrustedBackupLock(lockPath = BACKUP_LOCK_PATH, options = {}) {
  const ownerUid = options.ownerUid ?? 0;
  const mode = options.mode ?? 0o444;
  const ancestorOwnerUid = Object.hasOwn(options, 'ancestorOwnerUid')
    ? options.ancestorOwnerUid : 0;
  const descriptor = options.descriptor;
  assertSecureAncestors(lockPath, 'shared backup lock authority', ancestorOwnerUid);
  const pathStat = fs.lstatSync(lockPath, { bigint: true });
  invariant(pathStat.isFile() && !pathStat.isSymbolicLink()
    && pathStat.nlink === 1n && Number(pathStat.uid) === ownerUid
    && Number(pathStat.mode & 0o777n) === mode && pathStat.size === 0n,
  'shared backup lock authority metadata is unsafe');
  if (descriptor !== undefined) {
    const descriptorStat = fs.fstatSync(descriptor, { bigint: true });
    invariant(descriptorStat.isFile() && descriptorStat.dev === pathStat.dev
      && descriptorStat.ino === pathStat.ino && descriptorStat.nlink === 1n
      && Number(descriptorStat.uid) === ownerUid
      && Number(descriptorStat.mode & 0o777n) === mode && descriptorStat.size === 0n,
    'shared backup lock authority path and descriptor differ');
  }
  return Object.freeze({ binding: statBinding(pathStat), stat: pathStat });
}

function inspectBackupDirectoryBinding(directory, options = {}) {
  const ownerUid = options.ownerUid ?? process.getuid();
  const ancestorOwnerUid = Object.hasOwn(options, 'ancestorOwnerUid')
    ? options.ancestorOwnerUid : null;
  assertSecureAncestors(path.join(directory, '.probe'), 'Neryth backup directory', ancestorOwnerUid);
  const stat = fs.lstatSync(directory, { bigint: true });
  invariant(stat.isDirectory() && !stat.isSymbolicLink() && Number(stat.uid) === ownerUid
    && Number(stat.mode & 0o777n) === 0o700,
  'Neryth backup directory metadata is unsafe');
  invariant(fs.realpathSync.native(directory) === directory,
    'Neryth backup directory path is not canonical');
  return Object.freeze({ binding: statBinding(stat), stat });
}

function commissionTrustedBackupDirectory(directory, options = {}) {
  const ownerUid = options.ownerUid ?? process.getuid();
  const ancestorOwnerUid = Object.hasOwn(options, 'ancestorOwnerUid')
    ? options.ancestorOwnerUid : null;
  assertAbsoluteCanonical(directory, 'Neryth backup directory');
  const parent = path.dirname(directory);
  assertSecureAncestors(path.join(parent, '.probe'), 'Neryth backup directory parent', ancestorOwnerUid);
  const parentBefore = fs.lstatSync(parent, { bigint: true });
  let existed = true;
  try {
    fs.lstatSync(directory, { bigint: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    existed = false;
  }
  if (existed) return inspectBackupDirectoryBinding(directory, { ownerUid, ancestorOwnerUid });
  try {
    fs.mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new RecoveryContractError('Neryth backup directory appeared during commissioning');
    }
    throw error;
  }
  const parentAfter = fs.lstatSync(parent, { bigint: true });
  invariant(parentAfter.isDirectory() && !parentAfter.isSymbolicLink()
    && parentAfter.dev === parentBefore.dev && parentAfter.ino === parentBefore.ino,
  'Neryth backup directory parent changed during commissioning');
  const commissioned = inspectBackupDirectoryBinding(directory, { ownerUid, ancestorOwnerUid });
  fsyncDirectory(parent, 'Neryth backup directory commissioning parent');
  const durable = inspectBackupDirectoryBinding(directory, { ownerUid, ancestorOwnerUid });
  invariant(durable.binding === commissioned.binding,
    'Neryth backup directory binding changed during commissioning');
  return durable;
}

function openTrustedBackupLock(lockPath = BACKUP_LOCK_PATH, options = {}) {
  invariant(Boolean(fs.constants.O_NOFOLLOW), 'shared backup lock requires O_NOFOLLOW support');
  inspectTrustedBackupLock(lockPath, options);
  const descriptor = fs.openSync(lockPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    if (typeof options.afterOpen === 'function') options.afterOpen();
    const inspected = inspectTrustedBackupLock(lockPath, { ...options, descriptor });
    return Object.freeze({ descriptor, binding: inspected.binding });
  } catch (error) {
    fs.closeSync(descriptor);
    throw error;
  }
}

function verifyInheritedBackupLock(options = {}) {
  const lockPath = options.lockPath || BACKUP_LOCK_PATH;
  const descriptor = options.descriptor ?? BACKUP_LOCK_FD;
  invariant(process.env.NERYTH_BACKUP_LOCK_HELD === 'v1',
    'shared backup lock inheritance marker is absent');
  const inspected = inspectTrustedBackupLock(lockPath, { ...options, descriptor });
  invariant(process.env.NERYTH_BACKUP_LOCK_BINDING === inspected.binding,
    'shared backup lock inherited binding is invalid');
  if (options.verifyKernelLock !== false) {
    const conflictExitCode = 75;
    const probe = spawnSync('/usr/bin/flock', ['--exclusive', '--nonblock',
      '--conflict-exit-code', String(conflictExitCode), BACKUP_LOCK_DESCRIPTOR_PATH,
      '/usr/bin/true'], {
      stdio: ['ignore', 'ignore', 'ignore', descriptor],
      env: minimalChildEnvironment(),
    });
    invariant(probe.status === conflictExitCode && probe.signal === null,
      'shared backup kernel lock is not held by this process tree');
  }
  const backupDirectory = options.backupDirectory;
  if (backupDirectory) {
    if (!process.env.NERYTH_BACKUP_DIRECTORY_BINDING) {
      invariant(process.env.NERYTH_BACKUP_LOCK_MODE === 'backup',
        'Neryth backup directory binding is absent outside first-run backup commissioning');
      let wasAbsent = false;
      try {
        inspectBackupDirectoryBinding(backupDirectory, options);
      } catch (error) {
        if (!(error instanceof RecoveryContractError) || !/metadata is unavailable$/.test(error.message)) {
          throw error;
        }
        wasAbsent = true;
      }
      const directory = commissionTrustedBackupDirectory(backupDirectory, options);
      if (wasAbsent) writeCommissionedBackupDirectoryBindingReport(directory.binding);
    } else {
      const directory = inspectBackupDirectoryBinding(backupDirectory, options);
      invariant(process.env.NERYTH_BACKUP_DIRECTORY_BINDING === directory.binding,
        'Neryth backup directory binding changed while the shared lock was held');
    }
  }
  return inspected;
}

const FINALIZER_ENVIRONMENT_ALLOWLIST = Object.freeze([
  'NERYTH_DOCKER_HOST',
  'NERYTH_SERVER_SWITCH_APPROVED_PREFLIGHT_DIGEST',
  'NERYTH_SERVER_SWITCH_BEFORE_STATE',
  'NERYTH_SERVER_SWITCH_DOCKER_AUTHORITY',
  'NERYTH_SERVER_SWITCH_FROZEN_SCHEMA',
  'NERYTH_SERVER_SWITCH_IDENTITY_PROOF',
  'NERYTH_SERVER_SWITCH_MANIFEST_SHA256',
  'NERYTH_SERVER_SWITCH_PROTECTED_MEDIA_SHA256',
  'NERYTH_SERVER_SWITCH_SET_ID',
  'NERYTH_STATE_DIR',
  'SERVER_SWITCH_DB_TRANSFER_APPROVAL',
]);

function finalizerChildEnvironment(lockBinding, backupBinding) {
  const environment = {
    ...minimalChildEnvironment(),
    NERYTH_BACKUP_LOCK_HELD: 'v1',
    NERYTH_BACKUP_LOCK_BINDING: lockBinding,
    NERYTH_BACKUP_DIRECTORY_BINDING: backupBinding,
    NERYTH_SERVER_SWITCH_FINALIZE: 'v1',
  };
  for (const key of FINALIZER_ENVIRONMENT_ALLOWLIST) {
    const value = process.env[key];
    if (value === undefined) continue;
    invariant(typeof value === 'string' && !value.includes('\0'),
      `server-switch finalizer ${key} environment value is invalid`);
    environment[key] = value;
  }
  return Object.freeze(environment);
}

function commissionInheritedBackupDirectory(options = {}) {
  const lockPath = options.lockPath || BACKUP_LOCK_PATH;
  const descriptor = options.descriptor ?? BACKUP_LOCK_FD;
  const scriptDirectory = path.resolve(__dirname, '..');
  const projectDirectory = path.resolve(scriptDirectory, '..');
  const backupDirectory = options.backupDirectory || path.join(projectDirectory, 'backups');
  invariant(process.env.NERYTH_BACKUP_LOCK_MODE === 'backup',
    'backup directory commissioning requires the backup lock entrypoint');
  invariant(!process.env.NERYTH_BACKUP_DIRECTORY_BINDING,
    'backup directory commissioning must not replace an existing binding');
  verifyInheritedBackupLock({
    ...options,
    lockPath,
    descriptor,
    backupDirectory,
    verifyKernelLock: options.verifyKernelLock !== false,
  });
  return commissionTrustedBackupDirectory(backupDirectory, options);
}

function runWithBackupLock(mode, arguments_, options = {}) {
  invariant(['acknowledge', 'backup', 'server-switch-finalize'].includes(mode),
    'shared backup lock entrypoint is invalid');
  invariant(Array.isArray(arguments_) && arguments_.every((argument) => typeof argument === 'string'
    && !argument.includes('\0')), 'shared backup lock arguments are invalid');
  const scriptDirectory = path.resolve(__dirname, '..');
  const projectDirectory = path.resolve(scriptDirectory, '..');
  const backupDirectory = path.join(projectDirectory, 'backups');
  const entrypoints = options.entrypoints || {
    acknowledge: { command: '/bin/sh', script: path.join(scriptDirectory, 'acknowledge-owner-mac-recovery.sh') },
    backup: { command: '/bin/bash', script: path.join(scriptDirectory, 'backup.sh') },
    'server-switch-finalize': {
      command: '/bin/bash', script: path.join(scriptDirectory, 'server-switch-db-transfer.sh'),
    },
  };
  const entrypoint = entrypoints[mode];
  invariant(entrypoint && path.isAbsolute(entrypoint.command) && path.isAbsolute(entrypoint.script),
    'shared backup lock entrypoint authority is invalid');
  const opened = openTrustedBackupLock(options.lockPath || BACKUP_LOCK_PATH, options);
  try {
    const selectedBackupDirectory = options.backupDirectory || backupDirectory;
    let backupBinding = null;
    try {
      backupBinding = inspectBackupDirectoryBinding(selectedBackupDirectory, options).binding;
    } catch (error) {
      if (!(error instanceof RecoveryContractError) || !/metadata is unavailable$/.test(error.message)) {
        throw error;
      }
      invariant(mode === 'backup', 'shared backup lock entrypoint requires an existing backup directory');
    }
    const childEnvironment = mode === 'server-switch-finalize'
      ? finalizerChildEnvironment(opened.binding, backupBinding)
      : { ...process.env };
    if (mode !== 'server-switch-finalize') {
      for (const key of Object.keys(childEnvironment)) {
        if (key.startsWith('NERYTH_BACKUP_LOCK_') || key === 'NERYTH_BACKUP_DIRECTORY_BINDING'
          || key === BACKUP_DIRECTORY_BINDING_REPORT_ENV) {
          delete childEnvironment[key];
        }
      }
      childEnvironment.NERYTH_BACKUP_LOCK_HELD = 'v1';
      childEnvironment.NERYTH_BACKUP_LOCK_BINDING = opened.binding;
      childEnvironment.NERYTH_BACKUP_LOCK_MODE = mode;
      if (backupBinding) childEnvironment.NERYTH_BACKUP_DIRECTORY_BINDING = backupBinding;
      else delete childEnvironment.NERYTH_BACKUP_DIRECTORY_BINDING;
      if (backupBinding === null) {
        childEnvironment[BACKUP_DIRECTORY_BINDING_REPORT_ENV] = String(BACKUP_DIRECTORY_BINDING_REPORT_FD);
      }
    } else {
      invariant(backupBinding !== null,
        'server-switch finalization requires an existing trusted backup directory');
    }
    const flockArguments = ['--exclusive'];
    if (mode === 'backup') flockArguments.push('--nonblock', '--conflict-exit-code', '75');
    flockArguments.push(BACKUP_LOCK_DESCRIPTOR_PATH,
      entrypoint.command, entrypoint.script, ...arguments_);
    const runner = options.spawn || spawnSync;
    const stdio = ['inherit', 'inherit', 'inherit', opened.descriptor];
    if (backupBinding === null) stdio.push('pipe');
    const result = runner(options.flockPath || '/usr/bin/flock', flockArguments, {
      stdio, env: childEnvironment, maxBuffer: MAX_BACKUP_DIRECTORY_BINDING_REPORT_BYTES,
    });
    inspectTrustedBackupLock(options.lockPath || BACKUP_LOCK_PATH, {
      ...options, descriptor: opened.descriptor,
    });
    if (mode === 'backup' && result.status === 75) {
      const backupKind = options.backupKind || process.env.BACKUP_KIND || 'scheduled';
      invariant(backupKind === 'scheduled' || backupKind === 'predeploy',
        'shared backup lock kind is invalid');
      if (backupKind === 'scheduled') {
        process.stdout.write('ℹ️  Scheduled backup skipped because another backup authority is active.\n');
        return Object.freeze({ status: 0, signal: null });
      }
      process.stderr.write('❌ Another Neryth backup authority is already active.\n');
      return Object.freeze({ status: 1, signal: null });
    }
    if ((result.status ?? 1) === 0) {
      const confirmedBackupBinding = inspectBackupDirectoryBinding(selectedBackupDirectory, options).binding;
      const expectedBackupBinding = backupBinding || readCommissionedBackupDirectoryBindingReport(result);
      invariant(confirmedBackupBinding === expectedBackupBinding,
        'commissioned backup directory binding changed while the shared lock was held');
      backupBinding = confirmedBackupBinding;
    }
    return Object.freeze({ status: result.status ?? 1, signal: result.signal || null });
  } finally {
    fs.closeSync(opened.descriptor);
  }
}

function readCrashRecoveryStaging(file, label, {
  ownerUid, ancestorOwnerUid, expectedNlink,
}) {
  assertSecureAncestors(file, label, ancestorOwnerUid);
  invariant(Boolean(fs.constants.O_NOFOLLOW), `${label} requires O_NOFOLLOW support`);
  const before = fs.lstatSync(file, { bigint: true });
  invariant(before.isFile() && !before.isSymbolicLink()
    && before.nlink === BigInt(expectedNlink)
    && Number(before.uid) === ownerUid && Number(before.mode & 0o777n) === 0o600
    && before.size > 0n && before.size <= BigInt(MAX_ENVELOPE_BYTES),
  `${label} is unsafe`);
  let descriptor;
  let bytes;
  try {
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const opened = fs.fstatSync(descriptor, { bigint: true });
    invariant(opened.isFile() && opened.dev === before.dev && opened.ino === before.ino
      && opened.nlink === before.nlink && opened.uid === before.uid && opened.mode === before.mode
      && opened.size === before.size, `${label} changed while opening`);
    bytes = Buffer.alloc(Number(opened.size));
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(descriptor, bytes, offset, bytes.length - offset, null);
      invariant(count > 0, `${label} was truncated while reading`);
      offset += count;
    }
    const growthProbe = Buffer.allocUnsafe(1);
    invariant(fs.readSync(descriptor, growthProbe, 0, 1, null) === 0,
      `${label} grew while reading`);
    const afterRead = fs.fstatSync(descriptor, { bigint: true });
    invariant(afterRead.dev === opened.dev && afterRead.ino === opened.ino
      && afterRead.size === opened.size && afterRead.mtimeNs === opened.mtimeNs
      && afterRead.ctimeNs === opened.ctimeNs && afterRead.nlink === opened.nlink,
    `${label} changed while reading`);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
  const after = fs.lstatSync(file, { bigint: true });
  invariant(after.isFile() && !after.isSymbolicLink()
    && after.dev === before.dev && after.ino === before.ino
    && after.size === before.size && after.mtimeNs === before.mtimeNs
    && after.ctimeNs === before.ctimeNs && after.nlink === before.nlink,
  `${label} path changed after reading`);
  return bytes;
}

function writePrivateTemporary(file, bytes, label) {
  invariant(Boolean(fs.constants.O_NOFOLLOW), `${label} requires O_NOFOLLOW support`);
  let descriptor;
  try {
    descriptor = fs.openSync(file,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    const stat = fs.fstatSync(descriptor, { bigint: true });
    invariant(stat.isFile() && stat.nlink === 1n && Number(stat.uid) === process.getuid()
      && Number(stat.mode & 0o777n) === 0o600, `${label} temporary file is unsafe`);
    let offset = 0;
    while (offset < bytes.length) offset += fs.writeSync(descriptor, bytes, offset, bytes.length - offset);
    fs.fsyncSync(descriptor);
    const after = fs.fstatSync(descriptor, { bigint: true });
    invariant(after.dev === stat.dev && after.ino === stat.ino && after.size === BigInt(bytes.length)
      && after.nlink === 1n, `${label} temporary file changed while writing`);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function publishExclusivePrivate(file, bytes, label, options = {}) {
  const ownerUid = options.ownerUid ?? process.getuid();
  const ancestorOwnerUid = Object.hasOwn(options, 'ancestorOwnerUid') ? options.ancestorOwnerUid : null;
  const fault = options.fault || null;
  const directory = path.dirname(file);
  const staging = `${file}.pending`;
  const readOptions = { label, maxBytes: MAX_ENVELOPE_BYTES, mode: 0o600, ownerUid, ancestorOwnerUid };
  let stagingExists = false;
  try { fs.lstatSync(staging); stagingExists = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (stagingExists) {
      let destinationStat = null;
      try { destinationStat = fs.lstatSync(file, { bigint: true }); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const stagedStat = fs.lstatSync(staging, { bigint: true });
      invariant(stagedStat.isFile() && !stagedStat.isSymbolicLink()
        && Number(stagedStat.uid) === ownerUid && Number(stagedStat.mode & 0o777n) === 0o600,
      `${label} crash-recovery staging file is unsafe`);
      if (destinationStat) {
        invariant(destinationStat.isFile() && destinationStat.dev === stagedStat.dev
          && destinationStat.ino === stagedStat.ino && stagedStat.nlink === 2n,
        `${label} crash-recovery paths do not identify the same inode`);
      } else {
        invariant(stagedStat.nlink === 1n, `${label} crash-recovery staging link count is unsafe`);
      }
      const stagedBytes = readCrashRecoveryStaging(staging,
        `${label} crash-recovery staging`, {
          ownerUid, ancestorOwnerUid, expectedNlink: destinationStat ? 2 : 1,
        });
      invariant(stagedBytes.equals(bytes), `${label} crash-recovery staging bytes differ`);
      if (!destinationStat) fs.linkSync(staging, file);
      fs.unlinkSync(staging);
      fsyncDirectory(directory, `${label} parent`);
      return;
  }
  writePrivateTemporary(staging, bytes, `${label} staging`);
  fsyncDirectory(directory, `${label} staging parent`);
  if (fault === 'after-staging-fsync') throw new RecoveryContractError('injected crash after staging fsync');
  try {
    fs.linkSync(staging, file);
  } catch (error) {
    if (error.code === 'EEXIST') {
      fs.unlinkSync(staging);
      fsyncDirectory(directory, `${label} race parent`);
      throw new RecoveryContractError(`${label} destination already exists`);
    }
    throw error;
  }
  fsyncDirectory(directory, `${label} publish parent`);
  if (fault === 'after-link') throw new RecoveryContractError('injected crash after no-replace link');
  fs.unlinkSync(staging);
  fsyncDirectory(directory, `${label} cleanup parent`);
  const published = readBoundFile(file, readOptions);
  invariant(published.bytes.equals(bytes), `${label} publication bytes differ`);
}

function inspectExclusivePrivatePublication(file, label, options = {}) {
  const ownerUid = options.ownerUid ?? process.getuid();
  const ancestorOwnerUid = Object.hasOwn(options, 'ancestorOwnerUid')
    ? options.ancestorOwnerUid : null;
  const staging = `${file}.pending`;
  let destination = null;
  let staged = null;
  try { destination = fs.lstatSync(file, { bigint: true }); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  try { staged = fs.lstatSync(staging, { bigint: true }); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (!destination && !staged) return null;
  if (!staged) {
    const binding = readBoundFile(file, {
      label, maxBytes: MAX_ENVELOPE_BYTES, mode: 0o600, ownerUid, ancestorOwnerUid,
    });
    return Object.freeze({ bytes: binding.bytes, state: 'published' });
  }
  invariant(staged.isFile() && !staged.isSymbolicLink()
    && Number(staged.uid) === ownerUid && Number(staged.mode & 0o777n) === 0o600,
  `${label} crash-recovery staging file is unsafe`);
  if (destination) {
    invariant(destination.isFile() && !destination.isSymbolicLink()
      && destination.dev === staged.dev && destination.ino === staged.ino
      && destination.nlink === 2n && staged.nlink === 2n,
    `${label} crash-recovery paths do not identify the same two-link inode`);
  } else {
    invariant(staged.nlink === 1n, `${label} crash-recovery staging link count is unsafe`);
  }
  const bytes = readCrashRecoveryStaging(staging, `${label} crash-recovery staging`, {
    ownerUid, ancestorOwnerUid, expectedNlink: destination ? 2 : 1,
  });
  return Object.freeze({ bytes, state: destination ? 'linked' : 'staged' });
}

function writeAtomicReplacePrivate(file, bytes, label, ownerUid, ancestorOwnerUid) {
  const directory = path.dirname(file);
  const temporary = path.join(directory, `.${path.basename(file)}.${crypto.randomUUID()}.tmp`);
  writePrivateTemporary(temporary, bytes, `${label} temporary`);
  fsyncDirectory(directory, `${label} temporary parent`);
  try {
    fs.renameSync(temporary, file);
    fsyncDirectory(directory, `${label} parent`);
  } finally {
    unlinkIfPresent(temporary);
  }
  const binding = readBoundFile(file, {
    label, maxBytes: MAX_JSON_BYTES, mode: 0o600, ownerUid, ancestorOwnerUid,
  });
  invariant(binding.bytes.equals(bytes), `${label} bytes differ after publication`);
}

function readMarker(file, label, trust) {
  const binding = readBoundFile(file, {
    label, maxBytes: MAX_JSON_BYTES, mode: 0o600,
    ownerUid: trust.evidenceOwnerUid, ancestorOwnerUid: trust.ancestorOwnerUid,
  });
  return { binding, value: parseCanonicalJson(binding.bytes, label) };
}

function validatePendingMarker(marker) {
  const required = [
    'completed_at', 'completed_epoch', 'kind', 'manifest_sha256', 'offsite_committed',
    'offsite_provider', 'set_id', 'signing_fingerprint', 'source_sha', 'version',
  ];
  invariant(hasExactKeys(marker, required, ['offsite_acknowledged_at', 'offsite_acknowledged_epoch', 'owner_mac_recovery_ack']),
    'pending logical marker fields are invalid');
  invariant(marker.version === 2, 'logical marker must remain rollout-compatible version 2');
  requireSetId(marker.set_id);
  requireHex(marker.manifest_sha256, 64, 'pending manifest SHA');
  requireHex(marker.source_sha, 40, 'pending release SHA');
  requireUtc(marker.completed_at, 'pending completion time');
  invariant(Number.isSafeInteger(marker.completed_epoch) && marker.completed_epoch > 0,
    'pending completion epoch is invalid');
  invariant((marker.offsite_committed === false && marker.offsite_provider === 'owner-mac-pull-pending')
    || (marker.offsite_committed === true && marker.offsite_provider === 'owner-mac-encrypted-pull'),
  'pending marker off-site state is invalid');
}

function verifyDetachedSignature(bodyBytes, signatureBytes, allowedSignersPath, stateDir, trust) {
  const allowedReadOptions = {
    label: 'trusted allowed-signers', maxBytes: MAX_SIGNATURE_BYTES, mode: trust.allowedSignersMode,
    ownerUid: trust.allowedSignersOwnerUid, ancestorOwnerUid: trust.allowedSignersAncestorOwnerUid,
  };
  const allowed = readBoundFile(allowedSignersPath, allowedReadOptions);
  validateAllowedSigners(allowed);
  const signaturePath = path.join(stateDir, `.owner-mac-ack-signature.${crypto.randomUUID()}`);
  writePrivateTemporary(signaturePath, signatureBytes, 'detached signature');
  try {
    const result = spawnSync('/usr/bin/ssh-keygen', [
      '-Y', 'verify', '-f', allowedSignersPath, '-I', IDENTITY,
      '-n', NAMESPACE, '-s', signaturePath,
    ], {
      input: bodyBytes, encoding: 'utf8', maxBuffer: 256 * 1024,
      env: minimalChildEnvironment(),
    });
    const allowedAfter = readBoundFile(allowedSignersPath, allowedReadOptions);
    invariant(allowedAfter.stat.dev === allowed.stat.dev && allowedAfter.stat.ino === allowed.stat.ino
      && allowedAfter.sha256 === allowed.sha256,
    'trusted allowed-signers binding changed during signature verification');
    invariant(result.status === 0,
      'detached signature did not verify against the exact trusted Ed25519 identity and namespace');
  } finally {
    unlinkIfPresent(signaturePath);
    fsyncDirectory(stateDir, 'signature cleanup parent');
  }
}

function validateRecoveryAckBinding(binding) {
  invariant(hasExactKeys(binding, [
    'body_sha256', 'envelope_sha256', 'identity', 'namespace', 'result_sha256', 'version',
  ]), 'committed owner-Mac recovery acknowledgement fields are invalid');
  invariant(binding.version === 1 && binding.identity === IDENTITY && binding.namespace === NAMESPACE,
    'committed owner-Mac recovery acknowledgement authority is invalid');
  for (const field of ['body_sha256', 'envelope_sha256', 'result_sha256']) {
    requireHex(binding[field], 64, `committed owner-Mac recovery ${field}`);
  }
  invariant(binding.envelope_sha256 === binding.result_sha256,
    'committed owner-Mac recovery envelope and result bindings differ');
}

function verifyCommittedEvidence(options) {
  const markerName = options.markerName;
  invariant(markerName === 'last-backup.json' || markerName === 'last-offsite-backup.json',
    'committed recovery marker selection is invalid');
  const trust = {
    evidenceOwnerUid: options?.trust?.evidenceOwnerUid ?? process.getuid(),
    allowedSignersOwnerUid: options?.trust?.allowedSignersOwnerUid ?? 0,
    allowedSignersMode: options?.trust?.allowedSignersMode ?? 0o644,
    ancestorOwnerUid: Object.hasOwn(options?.trust || {}, 'ancestorOwnerUid')
      ? options.trust.ancestorOwnerUid : null,
    allowedSignersAncestorOwnerUid: Object.hasOwn(options?.trust || {}, 'allowedSignersAncestorOwnerUid')
      ? options.trust.allowedSignersAncestorOwnerUid : 0,
  };
  assertAbsoluteCanonical(options.stateDir, 'Neryth state directory');
  makePrivateDirectory(options.stateDir, 'Neryth state directory',
    trust.evidenceOwnerUid, trust.ancestorOwnerUid);
  const markerPath = path.join(options.stateDir, markerName);
  const markerInput = readMarker(markerPath, 'committed owner-Mac recovery marker', trust);
  const marker = markerInput.value;
  validatePendingMarker(marker);
  invariant(marker.offsite_committed === true && marker.offsite_provider === 'owner-mac-encrypted-pull',
    'owner-Mac recovery marker is not committed');
  invariant(Object.hasOwn(marker, 'offsite_acknowledged_at')
    && Object.hasOwn(marker, 'offsite_acknowledged_epoch'),
  'committed owner-Mac recovery marker lacks acknowledgement time');
  const acknowledgedEpoch = requireUtc(marker.offsite_acknowledged_at,
    'committed owner-Mac acknowledgement time');
  invariant(marker.offsite_acknowledged_epoch === Math.floor(acknowledgedEpoch / 1000),
    'committed owner-Mac acknowledgement epoch mismatch');
  validateRecoveryAckBinding(marker.owner_mac_recovery_ack);

  const resultPath = path.join(options.stateDir, 'owner-mac-recovery-acks', `${marker.set_id}.json`);
  const resultInput = readBoundFile(resultPath, {
    label: 'immutable owner-Mac acknowledgement', maxBytes: MAX_ENVELOPE_BYTES, mode: 0o600,
    ownerUid: trust.evidenceOwnerUid, ancestorOwnerUid: trust.ancestorOwnerUid,
  });
  invariant(resultInput.sha256 === marker.owner_mac_recovery_ack.result_sha256,
    'immutable owner-Mac acknowledgement result SHA mismatch');
  const { envelope, signatureBytes } = parseEnvelope(resultInput.bytes);
  const bodyBytes = canonicalBytes(envelope.body);
  invariant(sha256(bodyBytes) === marker.owner_mac_recovery_ack.body_sha256,
    'committed owner-Mac acknowledgement body SHA mismatch');
  invariant(sha256(resultInput.bytes) === marker.owner_mac_recovery_ack.envelope_sha256,
    'committed owner-Mac acknowledgement envelope SHA mismatch');
  invariant(envelope.body.release_sha === marker.source_sha
    && envelope.body.recovery_set_id === marker.set_id
    && envelope.body.aggregate_manifest_sha256 === marker.manifest_sha256
    && envelope.body.verified_at === marker.offsite_acknowledged_at,
  'committed owner-Mac acknowledgement does not bind the exact marker');
  verifyDetachedSignature(bodyBytes, signatureBytes, options.allowedSignersPath,
    options.stateDir, trust);

  const markerAfter = readMarker(markerPath,
    'committed owner-Mac recovery marker after signature verification', trust);
  invariant(markerAfter.binding.stat.dev === markerInput.binding.stat.dev
    && markerAfter.binding.stat.ino === markerInput.binding.stat.ino
    && markerAfter.binding.sha256 === markerInput.binding.sha256,
  'committed owner-Mac recovery marker changed during verification');
  const resultAfter = readBoundFile(resultPath, {
    label: 'immutable owner-Mac acknowledgement after signature verification',
    maxBytes: MAX_ENVELOPE_BYTES, mode: 0o600,
    ownerUid: trust.evidenceOwnerUid, ancestorOwnerUid: trust.ancestorOwnerUid,
  });
  invariant(resultAfter.stat.dev === resultInput.stat.dev && resultAfter.stat.ino === resultInput.stat.ino
    && resultAfter.sha256 === resultInput.sha256,
  'immutable owner-Mac acknowledgement changed during verification');
  return Object.freeze({ setId: marker.set_id, bodySha256: marker.owner_mac_recovery_ack.body_sha256 });
}

function acknowledgeEnvelope(envelopeBytes, options) {
  invariant(Buffer.isBuffer(envelopeBytes) && envelopeBytes.length <= MAX_ENVELOPE_BYTES,
    'owner-Mac acknowledgement envelope exceeds the safe bound');
  parseEnvelope(envelopeBytes);
  const incomingEnvelopeBytes = envelopeBytes;
  const trust = {
    evidenceOwnerUid: options?.trust?.evidenceOwnerUid ?? process.getuid(),
    allowedSignersOwnerUid: options?.trust?.allowedSignersOwnerUid ?? 0,
    allowedSignersMode: options?.trust?.allowedSignersMode ?? 0o644,
    ancestorOwnerUid: Object.hasOwn(options?.trust || {}, 'ancestorOwnerUid')
      ? options.trust.ancestorOwnerUid : null,
    allowedSignersAncestorOwnerUid: Object.hasOwn(options?.trust || {}, 'allowedSignersAncestorOwnerUid')
      ? options.trust.allowedSignersAncestorOwnerUid : 0,
  };
  const stateDir = options.stateDir;
  const backupDir = options.backupDir;
  const allowedSignersPath = options.allowedSignersPath;
  assertAbsoluteCanonical(stateDir, 'Neryth state directory');
  assertAbsoluteCanonical(backupDir, 'Neryth backup directory');
  makePrivateDirectory(stateDir, 'Neryth state directory', trust.evidenceOwnerUid, trust.ancestorOwnerUid);
  assertSecureAncestors(path.join(backupDir, '.probe'), 'Neryth backup directory', trust.ancestorOwnerUid);
  if (options.verifyBackupLock) options.verifyBackupLock();

  const markerPath = path.join(stateDir, 'last-backup.json');
  const markerInput = readMarker(markerPath, 'pending logical marker', trust);
  const { value: marker } = markerInput;
  validatePendingMarker(marker);
  const ackDirectory = path.join(stateDir, 'owner-mac-recovery-acks');
  makePrivateDirectory(ackDirectory, 'owner-Mac acknowledgement directory',
    trust.evidenceOwnerUid, trust.ancestorOwnerUid);
  const resultPath = path.join(ackDirectory, `${marker.set_id}.json`);
  const storedPublication = inspectExclusivePrivatePublication(
    resultPath, 'immutable owner-Mac acknowledgement', {
      ownerUid: trust.evidenceOwnerUid, ancestorOwnerUid: trust.ancestorOwnerUid,
    },
  );
  if (storedPublication && marker.offsite_committed && marker.owner_mac_recovery_ack) {
    invariant(storedPublication.bytes.equals(incomingEnvelopeBytes),
      'a differing owner-Mac acknowledgement already exists for this committed recovery set');
  }
  if (storedPublication) envelopeBytes = storedPublication.bytes;
  const { envelope, signatureBytes } = parseEnvelope(envelopeBytes);
  const verifiedEpoch = validateBodyShape(envelope.body);
  const now = options.now ?? Date.now();
  invariant(verifiedEpoch <= now + MAX_FUTURE_SKEW_MILLISECONDS,
    'acknowledgement verified time is in the future');
  invariant(Boolean(storedPublication) || now - verifiedEpoch <= MAX_ACK_AGE_MILLISECONDS,
    'acknowledgement verified time is stale without an exact durable resume result');
  invariant(envelope.body.recovery_set_id === marker.set_id, 'acknowledgement recovery set mismatch');
  invariant(envelope.body.release_sha === marker.source_sha, 'acknowledgement release SHA mismatch');
  invariant(envelope.body.aggregate_manifest_sha256 === marker.manifest_sha256,
    'acknowledgement manifest SHA mismatch');
  invariant(verifiedEpoch >= marker.completed_epoch * 1000,
    'acknowledgement predates the pending recovery set');

  const deployedPath = path.join(stateDir, 'deployed-sha');
  const deployedInput = readBoundFile(deployedPath, {
    label: 'deployed release marker', maxBytes: 41, mode: 0o600,
    ownerUid: trust.evidenceOwnerUid, ancestorOwnerUid: trust.ancestorOwnerUid,
  });
  const deployed = deployedInput.bytes.toString('utf8').trim();
  requireHex(deployed, 40, 'deployed release marker');
  invariant(deployed === marker.source_sha, 'pending recovery set no longer matches the deployed release');

  const metadata = {
    version: 2,
    set_id: marker.set_id,
    manifest_sha256: marker.manifest_sha256,
    source_sha: marker.source_sha,
    signing_fingerprint: marker.signing_fingerprint,
    offsite_committed: marker.offsite_committed,
    offsite_provider: marker.offsite_provider,
    files: {
      database: `db_${marker.set_id}.dump.gpg`,
      uploads: `uploads_${marker.set_id}.tar.gz.gpg`,
      manifest: `backup_${marker.set_id}.manifest.json`,
      signature: `backup_${marker.set_id}.manifest.json.asc`,
    },
  };
  const serverManifestVerifier = options.verifyLogicalManifest
    || ((parameters) => verifyGpgManifestExact(parameters));
  const expectedBody = verifyAndBuildLogicalAcknowledgementBody({
    metadata, setDirectory: backupDir, verifiedAt: envelope.body.verified_at,
    trust: { ownerUid: trust.evidenceOwnerUid, ancestorOwnerUid: trust.ancestorOwnerUid },
    localVerifier: serverManifestVerifier,
  });
  invariant(canonicalBytes(envelope.body).equals(canonicalBytes(expectedBody)),
    'signed acknowledgement does not match the exact server recovery set and validation contract');
  const verifier = options.verifySignature || verifyDetachedSignature;
  verifier(canonicalBytes(envelope.body), signatureBytes, allowedSignersPath, stateDir, trust);

  // The SSH verification subprocess is an attacker-controlled scheduling
  // boundary. Re-open every mutable server binding after it returns. This is
  // the compare-and-swap guard that prevents an acknowledgement for set A from
  // committing over a concurrently published set B.
  const markerAfter = readMarker(markerPath, 'pending logical marker after signature verification', trust);
  invariant(markerAfter.binding.stat.dev === markerInput.binding.stat.dev
    && markerAfter.binding.stat.ino === markerInput.binding.stat.ino
    && markerAfter.binding.sha256 === markerInput.binding.sha256,
  'pending logical marker binding changed during acknowledgement');
  const deployedAfter = readBoundFile(deployedPath, {
    label: 'deployed release marker after signature verification', maxBytes: 41, mode: 0o600,
    ownerUid: trust.evidenceOwnerUid, ancestorOwnerUid: trust.ancestorOwnerUid,
  });
  invariant(deployedAfter.stat.dev === deployedInput.stat.dev
    && deployedAfter.stat.ino === deployedInput.stat.ino
    && deployedAfter.sha256 === deployedInput.sha256,
  'deployed release marker binding changed during acknowledgement');
  const expectedBodyAfter = verifyAndBuildLogicalAcknowledgementBody({
    metadata, setDirectory: backupDir, verifiedAt: envelope.body.verified_at,
    trust: { ownerUid: trust.evidenceOwnerUid, ancestorOwnerUid: trust.ancestorOwnerUid },
    localVerifier: serverManifestVerifier,
  });
  invariant(canonicalBytes(expectedBodyAfter).equals(canonicalBytes(expectedBody)),
    'backup artifact binding changed during acknowledgement');
  if (options.verifyBackupLock) options.verifyBackupLock();

  const alreadyPublished = Boolean(storedPublication);
  if (!storedPublication || storedPublication.state !== 'published') {
    publishExclusivePrivate(resultPath, envelopeBytes, 'immutable owner-Mac acknowledgement', {
      ownerUid: trust.evidenceOwnerUid,
      ancestorOwnerUid: trust.ancestorOwnerUid,
      fault: options.fault === 'after-result-staging' ? 'after-staging-fsync'
        : options.fault === 'after-result-link' ? 'after-link' : null,
    });
  }
  const publishedResult = readBoundFile(resultPath, {
    label: 'immutable owner-Mac acknowledgement after publication',
    maxBytes: MAX_ENVELOPE_BYTES, mode: 0o600,
    ownerUid: trust.evidenceOwnerUid, ancestorOwnerUid: trust.ancestorOwnerUid,
  });
  invariant(publishedResult.bytes.equals(envelopeBytes),
    'immutable owner-Mac acknowledgement differs after crash recovery');
  if (options.fault === 'after-result-publication') {
    throw new RecoveryContractError('injected crash after immutable result publication');
  }

  const acknowledgedAt = envelope.body.verified_at;
  const acknowledgedEpoch = Math.floor(verifiedEpoch / 1000);
  const bodySha256 = sha256(canonicalBytes(envelope.body));
  const committed = {
    ...marker,
    version: 2,
    offsite_committed: true,
    offsite_provider: 'owner-mac-encrypted-pull',
    offsite_acknowledged_at: acknowledgedAt,
    offsite_acknowledged_epoch: acknowledgedEpoch,
    owner_mac_recovery_ack: {
      version: 1,
      identity: IDENTITY,
      namespace: NAMESPACE,
      body_sha256: bodySha256,
      envelope_sha256: sha256(envelopeBytes),
      result_sha256: sha256(envelopeBytes),
    },
  };
  if (marker.offsite_committed && marker.owner_mac_recovery_ack) {
    invariant(marker.owner_mac_recovery_ack?.body_sha256 === bodySha256,
      'committed marker differs from the exact signed acknowledgement');
  }
  const markerBytes = canonicalBytes(committed);
  const offsiteMarkerPath = path.join(stateDir, 'last-offsite-backup.json');
  try {
    const durable = readMarker(offsiteMarkerPath, 'existing durable off-site marker', trust).value;
    validatePendingMarker(durable);
    invariant(durable.offsite_committed === true, 'existing durable off-site marker is not committed');
    invariant(durable.completed_epoch <= committed.completed_epoch,
      'refusing to roll the durable off-site marker back to an older recovery set');
    if (durable.completed_epoch === committed.completed_epoch) {
      invariant(durable.set_id === committed.set_id,
        'durable off-site marker timeline collides with a different recovery set');
      if (durable.owner_mac_recovery_ack) {
        invariant(durable.owner_mac_recovery_ack.body_sha256 === bodySha256,
          'durable off-site marker differs from this signed acknowledgement');
      }
    }
  } catch (error) {
    if (!(error instanceof RecoveryContractError) || !/ is missing$/.test(error.message)) throw error;
  }
  const markerFinal = readMarker(markerPath, 'pending logical marker before commit', trust);
  invariant(markerFinal.binding.stat.dev === markerInput.binding.stat.dev
    && markerFinal.binding.stat.ino === markerInput.binding.stat.ino
    && markerFinal.binding.sha256 === markerInput.binding.sha256,
  'pending logical marker binding changed before acknowledgement commit');
  if (options.verifyBackupLock) options.verifyBackupLock();
  writeAtomicReplacePrivate(offsiteMarkerPath, markerBytes,
    'durable off-site marker', trust.evidenceOwnerUid, trust.ancestorOwnerUid);
  writeAtomicReplacePrivate(markerPath, markerBytes,
    'latest logical marker', trust.evidenceOwnerUid, trust.ancestorOwnerUid);
  return Object.freeze({
    status: alreadyPublished || marker.owner_mac_recovery_ack ? 'ALREADY_ACKNOWLEDGED' : 'ACKNOWLEDGED',
    setId: marker.set_id, bodySha256,
  });
}

function readStdinBounded(maxBytes) {
  const chunks = [];
  let total = 0;
  const buffer = Buffer.allocUnsafe(64 * 1024);
  for (;;) {
    const count = fs.readSync(0, buffer, 0, Math.min(buffer.length, maxBytes + 1 - total), null);
    if (count === 0) break;
    total += count;
    invariant(total <= maxBytes, 'stdin envelope exceeds the safe byte bound');
    chunks.push(Buffer.from(buffer.subarray(0, count)));
  }
  invariant(total > 0, 'stdin envelope is empty');
  return Buffer.concat(chunks);
}

function renderAllowedSigner(publicKeyBytes) {
  invariant(Buffer.isBuffer(publicKeyBytes) && publicKeyBytes.length > 0 && publicKeyBytes.length <= 16 * 1024
    && !publicKeyBytes.includes(0), 'owner-Mac recovery public key is outside the safe bound');
  const raw = publicKeyBytes.toString('utf8');
  invariant(raw.split('\n').filter((line) => line.trim()).length === 1,
    'owner-Mac recovery authority must contain one Ed25519 public key');
  const text = raw.trim();
  const fields = text.split(/\s+/);
  invariant(fields.length >= 2 && fields[0] === 'ssh-ed25519'
    && /^[A-Za-z0-9+/]+={0,3}$/.test(fields[1]),
  'owner-Mac recovery authority must be one Ed25519 public key');
  let decoded;
  try { decoded = Buffer.from(fields[1], 'base64'); } catch { decoded = Buffer.alloc(0); }
  invariant(decoded.length === 51
    && decoded.readUInt32BE(0) === 11
    && decoded.subarray(4, 15).equals(Buffer.from('ssh-ed25519'))
    && decoded.readUInt32BE(15) === 32
    && decoded.toString('base64').replace(/=+$/, '') === fields[1].replace(/=+$/, ''),
    'owner-Mac recovery Ed25519 public key encoding is invalid');
  return Buffer.from(`${IDENTITY} namespaces="${NAMESPACE}" ssh-ed25519 ${fields[1]}\n`, 'utf8');
}

function validatePublicKeyWithSshKeygen(publicKeyBytes) {
  const directory = fs.mkdtempSync(path.join(
    fs.realpathSync.native(os.tmpdir()), 'neryth-owner-mac-key-',
  ));
  fs.chmodSync(directory, 0o700);
  const publicKeyPath = path.join(directory, 'authority.pub');
  try {
    writePrivateTemporary(publicKeyPath, publicKeyBytes, 'owner-Mac recovery public key probe');
    const result = spawnSync('/usr/bin/ssh-keygen', ['-l', '-E', 'sha256', '-f', publicKeyPath], {
      encoding: 'utf8', maxBuffer: 256 * 1024, env: minimalChildEnvironment(),
    });
    invariant(result.status === 0 && /\(ED25519\)\s*$/.test(result.stdout.trim()),
      'owner-Mac recovery public key failed fixed ssh-keygen validation');
    readBoundFile(publicKeyPath, {
      label: 'owner-Mac recovery public key after ssh-keygen', maxBytes: 16 * 1024,
      mode: 0o600, ownerUid: process.getuid(), ancestorOwnerUid: null,
    });
  } finally {
    unlinkIfPresent(publicKeyPath);
    removeDirectoryIfPresent(directory);
  }
}

function verifyLocalCommissioningReadiness(signingFingerprint) {
  invariant(typeof signingFingerprint === 'string'
    && /^(?:[A-F0-9]{40}|[A-F0-9]{64})$/.test(signingFingerprint),
  'commissioning signing fingerprint is invalid');
  const trustedToolchain = verifyTrustedRecoveryToolchain();
  const gpg = trustedToolchain.tools.gpg;
  verifyTrustedGpgAgentRuntime({ toolchain: trustedToolchain, gpgHome: RECOVERY_GNUPG_HOME });
  const keyringStat = fs.lstatSync(RECOVERY_GNUPG_HOME, { bigint: true });
  invariant(keyringStat.isDirectory() && !keyringStat.isSymbolicLink()
    && Number(keyringStat.uid) === process.getuid() && Number(keyringStat.mode & 0o777n) === 0o700,
  'dedicated recovery GPG keyring is missing or unsafe');
  assertSecureAncestors(path.join(RECOVERY_GNUPG_HOME, '.probe'),
    'dedicated recovery GPG keyring', null);
  const secretKeys = runExact(gpg, [
    '--batch', '--no-autostart', '--homedir', RECOVERY_GNUPG_HOME,
    '--with-colons', '--list-secret-keys',
  ], {}, 'dedicated recovery GPG secret-key readiness').stdout;
  const primarySecretKeys = secretKeys.split('\n').filter((line) => line.startsWith('sec:'));
  const secretSubkeys = secretKeys.split('\n').filter((line) => line.startsWith('ssb:'));
  invariant(primarySecretKeys.length === 1 && !primarySecretKeys[0].startsWith('sec:r')
    && !primarySecretKeys[0].startsWith('sec:e') && !primarySecretKeys[0].startsWith('sec:d')
    && secretSubkeys.length >= 1,
  'dedicated recovery GPG keyring must contain one usable primary secret key and a secret subkey');
  let primarySecretFingerprint = '';
  let awaitingPrimaryFingerprint = false;
  for (const line of secretKeys.split('\n')) {
    const fields = line.split(':');
    if (fields[0] === 'sec') awaitingPrimaryFingerprint = true;
    else if (awaitingPrimaryFingerprint && fields[0] === 'fpr') {
      primarySecretFingerprint = fields[9]?.toUpperCase() || '';
      break;
    }
  }
  invariant(/^(?:[A-F0-9]{40}|[A-F0-9]{64})$/.test(primarySecretFingerprint),
    'dedicated recovery GPG secret-key fingerprint is invalid');
  const signerKeys = runExact(gpg, [
    '--batch', '--no-autostart', '--homedir', RECOVERY_GNUPG_HOME, '--with-colons', '--fingerprint',
    '--list-keys', signingFingerprint,
  ], {}, 'dedicated recovery GPG signer-key readiness').stdout;
  invariant(signerKeys.split('\n').filter((line) => line.split(':')[0] === 'fpr'
    && line.split(':')[9]?.toUpperCase() === signingFingerprint).length === 1,
  'dedicated recovery GPG keyring lacks the exact pinned manifest signer');

  const challengeDirectory = fs.mkdtempSync(path.join(
    fs.realpathSync.native(os.tmpdir()), 'neryth-recovery-challenge-',
  ));
  fs.chmodSync(challengeDirectory, 0o700);
  const challengeCiphertext = path.join(challengeDirectory, 'challenge.gpg');
  const challengePlaintext = path.join(challengeDirectory, 'challenge.out');
  const challenge = crypto.randomBytes(64);
  try {
    const encrypted = runExactBinary(gpg, [
      '--batch', '--no-autostart', '--trust-model', 'always', '--homedir', RECOVERY_GNUPG_HOME,
      '--recipient', primarySecretFingerprint, '--encrypt',
    ], { input: challenge }, 'dedicated recovery GPG encryption challenge').stdout;
    invariant(encrypted.length > 0, 'dedicated recovery GPG encryption challenge was empty');
    writePrivateTemporary(challengeCiphertext, encrypted,
      'dedicated recovery GPG challenge ciphertext');
    decryptToExclusiveBoundedFile({
      gpg, gpgHome: RECOVERY_GNUPG_HOME, ciphertext: challengeCiphertext,
      output: challengePlaintext, setDirectory: challengeDirectory, maximumBytes: 1024 * 1024,
    });
    const decrypted = readBoundFile(challengePlaintext, {
      label: 'dedicated recovery GPG challenge plaintext', maxBytes: 1024 * 1024,
      mode: 0o600, ownerUid: process.getuid(), ancestorOwnerUid: null,
    });
    invariant(decrypted.bytes.equals(challenge),
      'dedicated recovery GPG noninteractive challenge differed after decrypt');
    verifyTrustedGpgAgentRuntime({ toolchain: trustedToolchain, gpgHome: RECOVERY_GNUPG_HOME });
  } finally {
    for (const temporary of [challengeCiphertext, challengePlaintext]) {
      unlinkIfPresent(temporary);
    }
    fsyncDirectory(challengeDirectory, 'dedicated recovery GPG challenge cleanup');
    fs.rmdirSync(challengeDirectory);
  }
  return Object.freeze({ status: 'READY_FOR_REAL_RECOVERY_PROBE' });
}

function parseCli(arguments_) {
  const options = {};
  const allowed = new Set(['--metadata', '--set-directory', '--verified-at', '--body', '--signature']);
  for (let index = 0; index < arguments_.length; index += 2) {
    const flag = arguments_[index];
    invariant(allowed.has(flag) && index + 1 < arguments_.length && !Object.hasOwn(options, flag),
      'invalid or duplicate owner-Mac recovery contract argument');
    options[flag] = arguments_[index + 1];
  }
  return options;
}

function main(arguments_ = process.argv.slice(2)) {
  const command = arguments_.shift();
  if (command === 'run-with-backup-lock') {
    const mode = arguments_.shift();
    const result = runWithBackupLock(mode, arguments_);
    if (result.signal) {
      process.stderr.write(`shared backup lock child terminated by ${result.signal}\n`);
    }
    process.exitCode = result.status;
    return;
  }
  if (command === 'verify-inherited-backup-lock') {
    invariant(arguments_.length === 0, 'verify-inherited-backup-lock accepts no arguments');
    const projectDirectory = path.resolve(__dirname, '..', '..');
    verifyInheritedBackupLock({ backupDirectory: path.join(projectDirectory, 'backups') });
    process.stdout.write('BACKUP_LOCK_VERIFIED\n');
    return;
  }
  if (command === 'commission-inherited-backup-directory') {
    invariant(arguments_.length === 0,
      'commission-inherited-backup-directory accepts no arguments');
    const projectDirectory = path.resolve(__dirname, '..', '..');
    const result = commissionInheritedBackupDirectory({
      backupDirectory: path.join(projectDirectory, 'backups'),
    });
    process.stdout.write(`${result.binding}\n`);
    return;
  }
  if (command === 'acknowledge') {
    invariant(arguments_.length === 0, 'acknowledge accepts no arguments');
    const scriptDirectory = path.resolve(__dirname, '..');
    const projectDirectory = path.resolve(scriptDirectory, '..');
    const stateDir = process.env.NERYTH_STATE_DIR || path.join(os.homedir(), '.local/state/neryth');
    const result = acknowledgeEnvelope(readStdinBounded(MAX_ENVELOPE_BYTES), {
      stateDir,
      backupDir: path.join(projectDirectory, 'backups'),
      allowedSignersPath: ALLOWED_SIGNERS_PATH,
      trust: { evidenceOwnerUid: process.getuid(), allowedSignersOwnerUid: 0,
        allowedSignersMode: 0o644, ancestorOwnerUid: null, allowedSignersAncestorOwnerUid: 0 },
      verifyBackupLock: () => verifyInheritedBackupLock({
        backupDirectory: path.join(projectDirectory, 'backups'),
      }),
    });
    process.stdout.write(`${result.status}: ${result.setId}\n`);
    return;
  }
  if (command === 'verify-latest-committed' || command === 'verify-durable-committed') {
    invariant(arguments_.length === 0, `${command} accepts no arguments`);
    const stateDir = process.env.NERYTH_STATE_DIR || path.join(os.homedir(), '.local/state/neryth');
    const result = verifyCommittedEvidence({
      stateDir,
      markerName: command === 'verify-latest-committed'
        ? 'last-backup.json' : 'last-offsite-backup.json',
      allowedSignersPath: ALLOWED_SIGNERS_PATH,
      trust: { evidenceOwnerUid: process.getuid(), allowedSignersOwnerUid: 0,
        allowedSignersMode: 0o644, ancestorOwnerUid: null, allowedSignersAncestorOwnerUid: 0 },
    });
    process.stdout.write(`VERIFIED: ${result.setId}\n`);
    return;
  }
  if (command === 'verify-and-build-logical-body') {
    const options = parseCli(arguments_);
    invariant(hasExactKeys(options, ['--metadata', '--set-directory', '--verified-at']),
      'verify-and-build-logical-body requires exact metadata, set directory, and verified time paths');
    const metadataBinding = readBoundFile(path.resolve(options['--metadata']), {
      label: 'owner-Mac pull metadata', maxBytes: MAX_JSON_BYTES, mode: 0o600,
      ownerUid: process.getuid(), ancestorOwnerUid: null,
    });
    const body = verifyAndBuildLogicalAcknowledgementBody({
      metadata: parseCanonicalJson(metadataBinding.bytes, 'owner-Mac pull metadata'),
      setDirectory: path.resolve(options['--set-directory']), verifiedAt: options['--verified-at'],
    });
    process.stdout.write(canonicalBytes(body));
    return;
  }
  if (command === 'seal-envelope') {
    const options = parseCli(arguments_);
    invariant(hasExactKeys(options, ['--body', '--signature']),
      'seal-envelope requires exact body and detached signature paths');
    const bodyBinding = readBoundFile(path.resolve(options['--body']), {
      label: 'owner-Mac acknowledgement body', maxBytes: MAX_JSON_BYTES,
      mode: 0o600, ownerUid: process.getuid(), ancestorOwnerUid: null,
    });
    const body = parseCanonicalJson(bodyBinding.bytes, 'owner-Mac acknowledgement body');
    validateBodyShape(body);
    const signature = readBoundFile(path.resolve(options['--signature']), {
      label: 'owner-Mac detached acknowledgement signature', maxBytes: MAX_SIGNATURE_BYTES,
      mode: 0o600, ownerUid: process.getuid(), ancestorOwnerUid: null,
    });
    process.stdout.write(canonicalBytes({ version: 1, body, signature: signature.bytes.toString('base64') }));
    return;
  }
  if (command === 'render-allowed-signer') {
    invariant(arguments_.length === 0, 'render-allowed-signer accepts no arguments');
    const publicKeyBytes = readStdinBounded(16 * 1024);
    validatePublicKeyWithSshKeygen(publicKeyBytes);
    process.stdout.write(renderAllowedSigner(publicKeyBytes));
    return;
  }
  if (command === 'ensure-local-agent') {
    invariant(arguments_.length === 0, 'ensure-local-agent accepts no arguments');
    ensureTrustedGpgAgentRuntime();
    process.stdout.write('TRUSTED_LOCAL_AGENT_READY\n');
    return;
  }
  if (command === 'verify-local-readiness') {
    invariant(arguments_.length === 2 && arguments_[0] === '--signer-fingerprint',
      'verify-local-readiness requires the exact pinned signer fingerprint');
    const result = verifyLocalCommissioningReadiness(arguments_[1].toUpperCase());
    process.stdout.write(`${result.status}\n`);
    return;
  }
  throw new RecoveryContractError('unknown owner-Mac recovery contract command');
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`OWNER_MAC_RECOVERY_REFUSED: ${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = Object.freeze({
  ALLOWED_SIGNERS_PATH,
  BACKUP_LOCK_PATH,
  IDENTITY,
  MAX_ENVELOPE_BYTES,
  NAMESPACE,
  RecoveryContractError,
  acknowledgeEnvelope,
  assertSecureAncestors,
  canonicalBytes,
  commissionInheritedBackupDirectory,
  commissionTrustedBackupDirectory,
  ensureTrustedGpgAgentRuntime,
  finalizerChildEnvironment,
  main,
  openTrustedBackupLock,
  parseCanonicalJson,
  publishExclusivePrivate,
  readBoundFile,
  renderAllowedSigner,
  requireSingleValidSignature,
  runExactBinary,
  runWithBackupLock,
  sha256,
  validateRecoveryToolAuthority,
  verifyDetachedSignature,
  verifyAndBuildLogicalAcknowledgementBody,
  verifyCommittedEvidence,
  verifyLocalCommissioningReadiness,
  verifyInheritedBackupLock,
  verifyLogicalRecoverySetLocally,
  verifyTrustedGpgAgentRuntime,
  verifyTrustedRecoveryTool,
});
