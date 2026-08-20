#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

process.umask(0o077);

const SHA40 = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_ENGINE_FILE_BYTES = 32 * 1024 * 1024;
const MAX_BINARY_BYTES = 256 * 1024 * 1024;
const MAX_SOURCE_BUNDLE_BYTES = 512 * 1024 * 1024;
const CLEAN_ENV = Object.freeze({
  LANG: 'C', LC_ALL: 'C', TZ: 'UTC', PATH: '/usr/bin:/bin', HOME: '/var/empty',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_OPTIONAL_LOCKS: '0', XDG_CONFIG_HOME: '/var/empty',
});
const INSTALL_SCOPE = 'neryth-production-like-staging-host-installation';
const PUBLICATION_SCOPE = `${INSTALL_SCOPE}-publication`;
const HANDOFF_SCOPE = `${INSTALL_SCOPE}-source-handoff`;
const DEFAULT_JOURNAL_PATH = '/private/var/db/neryth-staging-host-installer-publication.json';
const CODESIGN_SPEC = Object.freeze({
  path: '/usr/bin/codesign',
  sha256: '214d455584d19abc0d74d02b9cbc7d3da6bdcb0596c235e6156dd9ed2f4e1ba7',
});

const DEFAULT_DESTINATIONS = Object.freeze({
  engineRoot: '/opt/neryth/staging-gate',
  sourceRoot: '/opt/neryth/source',
  rollbackSourceRoot: '/opt/neryth/rollback-source',
  binRoot: '/opt/neryth/bin',
  trustRoot: '/private/etc/neryth/staging-gate',
});

const DEFAULT_BINARY_SPECS = Object.freeze({
  node: Object.freeze({
    sourceOption: 'nodeSource', destinationName: 'node-22.13.0',
    sha256: '5c79f8e198fd2456ea6660aaa6be218f9f44747f2306c7d0f5f97b087b2f2dfc',
  }),
  docker: Object.freeze({
    sourceOption: 'dockerSource', destinationName: 'docker-29.6.1',
    sha256: '6ee6f3f6ea914dbb3acdfc96359bc87ff9ce04f482e2524ba1122f509faba582',
  }),
  cloudflared: Object.freeze({
    sourceOption: 'cloudflaredSource', destinationName: 'cloudflared-2026.7.3',
    sha256: 'f35c50089cd25f77a4cb5a2152036bc26db15aa31fbe11f7995d2e42a4ed6257',
  }),
  colima: Object.freeze({
    fixedSource: '/opt/homebrew/Cellar/colima/0.10.3/bin/colima', destinationName: 'colima-0.10.3',
    sha256: '55278419bd4288e4ab11eb30be13f5e655f3886c0979b68e435df910dbc9bbdf',
    allowedGroupWritableAncestor: '/opt/homebrew/Cellar',
  }),
  git: Object.freeze({
    fixedSource: '/Library/Developer/CommandLineTools/usr/bin/git', destinationName: 'git',
    sha256: 'be4afb2b003904725826250de9fb76567bbacf82323457b5a1ec26706b66bcae',
  }),
  sshKeygen: Object.freeze({
    fixedSource: '/usr/bin/ssh-keygen', destinationName: 'ssh-keygen',
    sha256: 'bddae9c4ea46fd903574ec6ff61eda75e133f940fa538f2adca80af474767596',
    installedSha256: '7c99a64b0b7e41efad625f49d7f76f64502ccb93748ae842fc5b1a45a15c3e1b',
  }),
  ps: Object.freeze({
    fixedSource: '/bin/ps', destinationName: 'ps',
    sha256: '472992c470606d28f577590decfecd7f4a20f832fd92c671bebc6d44790b5d02',
  }),
});

const REQUIRED_ENGINE_SEEDS = Object.freeze([
  'ai-eval-host-installer-v1.cjs',
  'staging-credential-policy-authority.cjs',
  'staging-gate-host-installer.cjs',
  'staging-gate-input-package.cjs',
  'staging-gate-input-package.sh',
  'staging-gate-orchestrator.sh',
  'staging-image-provenance-producer.cjs',
  'staging-image-provenance-workflow.cjs',
  'staging-production-secret-inventory.cjs',
  'staging-production-state-reconcile.cjs',
  'verify-staging-gate-receipt.sh',
]);

// Root apply must never evaluate code from the user-owned source checkout.
// This sorted allowlist is reviewed with the installer and deliberately fails
// closed when the installed engine later references an undeclared dependency.
const ENGINE_ALLOWLIST = Object.freeze([
  'ai-eval-host-installer-v1.cjs',
  'lib/staging-adapter-runtime.cjs',
  'lib/staging-gate-contract.cjs',
  'lib/staging-transaction-journal.cjs',
  'lib/verify-staging-receipt.cjs',
  'staging-adapters/adapter-core.cjs',
  'staging-adapters/backup-restore.cjs',
  'staging-adapters/cloudflare-waf.cjs',
  'staging-adapters/cloudflared-supervisor.cjs',
  'staging-adapters/composition.cjs',
  'staging-adapters/direct-gates.cjs',
  'staging-adapters/failed-deploy.cjs',
  'staging-adapters/fault-proxy-image.cjs',
  'staging-adapters/fault-proxy/Dockerfile',
  'staging-adapters/fault-proxy/fault-proxy.cjs',
  'staging-adapters/forward-fix.cjs',
  'staging-adapters/gate-operations.cjs',
  'staging-adapters/lifecycle.cjs',
  'staging-adapters/provider-direct-gates.cjs',
  'staging-adapters/provider-outage.cjs',
  'staging-adapters/redis-outage.cjs',
  'staging-adapters/secret-rotation.cjs',
  'staging-adapters/semantic-executor.cjs',
  'staging-adapters/sentry.cjs',
  'staging-credential-policy-authority.cjs',
  'staging-gate-host-installer.cjs',
  'staging-gate-input-package.cjs',
  'staging-gate-input-package.sh',
  'staging-gate-orchestrator.sh',
  'staging-image-provenance-producer.cjs',
  'staging-image-provenance-workflow.cjs',
  'staging-production-secret-inventory.cjs',
  'staging-production-state-reconcile.cjs',
  'verify-staging-gate-receipt.sh',
]);

const KEY_SPECS = Object.freeze([
  Object.freeze({
    name: 'receipt-image-final-signing-key', identity: 'neryth-staging-gate',
    namespaces: Object.freeze(['neryth-staging-gate', 'neryth-staging-backup', 'neryth-staging-image-provenance']),
  }),
  Object.freeze({
    name: 'credential-policy-authority-signing-key', identity: 'neryth-staging-credential-policy-authority',
    namespaces: Object.freeze(['neryth-staging-credential-policy']),
  }),
  Object.freeze({
    name: 'production-image-authority-signing-key', identity: 'neryth-production-release',
    namespaces: Object.freeze(['neryth-production-release-images']),
  }),
  Object.freeze({
    name: 'candidate-build-authority-signing-key', identity: 'neryth-staging-candidate-build',
    namespaces: Object.freeze(['neryth-staging-candidate-images']),
  }),
  Object.freeze({
    name: 'rollback-build-authority-signing-key', identity: 'neryth-staging-rollback-baseline-build',
    namespaces: Object.freeze(['neryth-staging-rollback-baseline-images']),
  }),
]);

class InstallerError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InstallerError';
  }
}

function invariant(condition, message) {
  if (!condition) throw new InstallerError(message);
}

function canonicalBytes(value) {
  return Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function metadata(stat) {
  return Object.freeze({
    dev: stat.dev, ino: stat.ino, uid: stat.uid, gid: stat.gid, mode: stat.mode,
    nlink: stat.nlink, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs,
  });
}

function sameMetadata(left, right) {
  return left.dev === right.dev && left.ino === right.ino && left.uid === right.uid
    && left.gid === right.gid && left.mode === right.mode && left.nlink === right.nlink
    && left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}

function sameOwnedInode(left, right) {
  return left.dev === right.dev && left.ino === right.ino && left.uid === right.uid
    && (left.mode & fs.constants.S_IFMT) === (right.mode & fs.constants.S_IFMT)
    && (((right.mode & fs.constants.S_IFMT) === fs.constants.S_IFREG) ? right.nlink === 1 : true);
}

function canonicalAbsolute(value, label) {
  invariant(typeof value === 'string' && path.isAbsolute(value)
    && path.normalize(value) === value && path.resolve(value) === value,
  `${label} must be a canonical absolute path`);
  return value;
}

function pathExists(item) {
  try { fs.lstatSync(item); return true; }
  catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

function validateDestinations(destinations, dependencies = {}, repo = null) {
  const names = Object.keys(DEFAULT_DESTINATIONS);
  invariant(Object.keys(destinations).join('\0') === names.join('\0'),
    'installation destination role inventory differs');
  const values = names.map((name) => canonicalAbsolute(destinations[name], `${name} destination`));
  invariant(new Set(values).size === values.length, 'installation destinations must be distinct');
  for (let left = 0; left < values.length; left += 1) {
    for (let right = left + 1; right < values.length; right += 1) {
      invariant(!values[left].startsWith(`${values[right]}${path.sep}`)
        && !values[right].startsWith(`${values[left]}${path.sep}`),
      'installation destinations must not overlap');
    }
  }
  const journal = journalPath(dependencies);
  invariant(values.every((value) => journal !== value
    && !journal.startsWith(`${value}${path.sep}`) && !value.startsWith(`${journal}${path.sep}`)),
  'publication journal must not overlap an installation destination');
  if (repo !== null) {
    canonicalAbsolute(repo, 'repository');
    invariant(values.every((value) => repo !== value
      && !repo.startsWith(`${value}${path.sep}`) && !value.startsWith(`${repo}${path.sep}`)),
    'repository must not overlap an installation destination');
  }
  return destinations;
}

function modeBits(stat) {
  return stat.mode & 0o7777;
}

function assertSecureAncestorChain(target, trustedUid, label, options = {}) {
  let current = options.includeTarget ? target : path.dirname(target);
  while (true) {
    const stat = fs.lstatSync(current);
    invariant(stat.isDirectory() && !stat.isSymbolicLink(), `${label} ancestor must be a real directory`);
    const stickyRoot = stat.uid === 0 && (modeBits(stat) & 0o1000) !== 0;
    const reviewedGroupWritable = current === options.allowedGroupWritableAncestor
      && (modeBits(stat) & 0o002) === 0
      && stat.uid === options.allowedGroupWritableAncestorOwnerUid;
    invariant(stat.uid === trustedUid || stat.uid === 0, `${label} ancestor owner is untrusted`);
    invariant((modeBits(stat) & 0o022) === 0 || stickyRoot || reviewedGroupWritable,
      `${label} ancestor permits untrusted replacement`);
    invariant(fs.realpathSync.native(current) === current, `${label} ancestor is not canonical`);
    if (current === path.parse(current).root) return;
    current = path.dirname(current);
  }
}

function bindRegularFile(file, options = {}) {
  const {
    label = 'file', expectedSha256 = null, maxBytes = MAX_ENGINE_FILE_BYTES,
    trustedUid = null, exactMode = null, executable = false,
  } = options;
  canonicalAbsolute(file, `${label} path`);
  const before = fs.lstatSync(file);
  assertSecureAncestorChain(file, trustedUid ?? process.getuid(), label, {
    allowedGroupWritableAncestor: options.allowedGroupWritableAncestor,
    allowedGroupWritableAncestorOwnerUid: before.uid,
  });
  invariant(before.isFile() && !before.isSymbolicLink(), `${label} must be a regular file`);
  invariant(before.nlink === 1, `${label} must have exactly one hard link`);
  if (trustedUid !== null) invariant(before.uid === trustedUid, `${label} owner is untrusted`);
  if (exactMode !== null) invariant(modeBits(before) === exactMode, `${label} mode is invalid`);
  if (executable) invariant((modeBits(before) & 0o100) !== 0, `${label} is not owner-executable`);
  invariant(before.size > 0 && before.size <= maxBytes, `${label} size is outside the safe bound`);
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let bytes;
  let opened;
  try {
    opened = fs.fstatSync(descriptor);
    invariant(opened.isFile() && opened.nlink === 1 && opened.size === before.size,
      `${label} descriptor identity is unsafe`);
    bytes = Buffer.allocUnsafe(opened.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = fs.readSync(descriptor, bytes, offset, bytes.length - offset, offset);
      invariant(read > 0, `${label} ended before its declared size`);
      offset += read;
    }
  } finally {
    fs.closeSync(descriptor);
  }
  const after = fs.lstatSync(file);
  invariant(sameMetadata(metadata(before), metadata(opened))
    && sameMetadata(metadata(opened), metadata(after)), `${label} changed while it was read`);
  const digest = sha256(bytes);
  if (expectedSha256 !== null) invariant(digest === expectedSha256, `${label} digest is invalid`);
  return Object.freeze({ path: file, bytes, sha256: digest, stat: metadata(after) });
}

function writeExclusiveFile(file, bytes, mode, trustedUid, ledger = null) {
  canonicalAbsolute(file, 'destination file');
  invariant(Buffer.isBuffer(bytes), 'destination bytes must be a Buffer');
  const descriptor = fs.openSync(file,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), mode);
  try {
    let offset = 0;
    while (offset < bytes.length) offset += fs.writeSync(descriptor, bytes, offset, bytes.length - offset);
    fs.fchmodSync(descriptor, mode);
    fs.fsyncSync(descriptor);
    const opened = fs.fstatSync(descriptor);
    invariant(opened.isFile() && opened.nlink === 1 && opened.uid === trustedUid
      && modeBits(opened) === mode && opened.size === bytes.length,
    'destination descriptor metadata is invalid');
  } finally {
    fs.closeSync(descriptor);
  }
  const after = fs.lstatSync(file);
  invariant(after.isFile() && !after.isSymbolicLink() && after.nlink === 1
    && after.uid === trustedUid && modeBits(after) === mode && after.size === bytes.length,
  'destination file metadata changed after close');
  if (ledger) ledger.capture(file);
  return Object.freeze({ path: file, sha256: sha256(bytes), mode });
}

function fsyncDirectory(directory) {
  const descriptor = fs.openSync(directory, fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY || 0));
  try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
}

function createDirectory(directory, mode, trustedUid, ledger = null) {
  fs.mkdirSync(directory, { mode });
  fs.chmodSync(directory, mode);
  const stat = fs.lstatSync(directory);
  invariant(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === trustedUid
    && modeBits(stat) === mode, 'created directory metadata is invalid');
  if (ledger) ledger.capture(directory);
  fsyncDirectory(path.dirname(directory));
  return directory;
}

function journalPath(dependencies = {}) {
  return canonicalAbsolute(dependencies.journalPath || DEFAULT_JOURNAL_PATH, 'publication journal');
}

function treeBinding(root, trustedUid) {
  canonicalAbsolute(root, 'publication tree');
  assertSecureAncestorChain(root, trustedUid, 'publication tree', { includeTarget: true });
  const entries = [];
  const visit = (item, relative) => {
    const before = fs.lstatSync(item);
    invariant(before.uid === trustedUid && !before.isSymbolicLink(),
      'publication tree contains an unsafe owner or symlink');
    if (before.isDirectory()) {
      const names = fs.readdirSync(item).sort();
      invariant(names.length <= 100000, 'publication tree entry count is outside the safe bound');
      entries.push({
        relative, type: 'directory', dev: before.dev, ino: before.ino,
        uid: before.uid, gid: before.gid, mode: modeBits(before), nlink: before.nlink,
      });
      for (const name of names) visit(path.join(item, name), relative === '.' ? name : `${relative}/${name}`);
      invariant(sameMetadata(metadata(before), metadata(fs.lstatSync(item))),
        'publication tree directory changed while it was bound');
      return;
    }
    invariant(before.isFile() && before.nlink === 1, 'publication tree contains a non-regular or hardlinked entry');
    const descriptor = fs.openSync(item, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const digest = crypto.createHash('sha256');
    try {
      const opened = fs.fstatSync(descriptor);
      invariant(sameMetadata(metadata(before), metadata(opened)), 'publication file descriptor identity differs');
      const buffer = Buffer.allocUnsafe(1024 * 1024);
      let offset = 0;
      while (offset < opened.size) {
        const length = fs.readSync(descriptor, buffer, 0, Math.min(buffer.length, opened.size - offset), offset);
        invariant(length > 0, 'publication file ended before its declared size');
        digest.update(buffer.subarray(0, length));
        offset += length;
      }
    } finally {
      fs.closeSync(descriptor);
    }
    invariant(sameMetadata(metadata(before), metadata(fs.lstatSync(item))),
      'publication file changed while it was bound');
    entries.push({
      relative, type: 'file', dev: before.dev, ino: before.ino,
      uid: before.uid, gid: before.gid, mode: modeBits(before), nlink: before.nlink,
      size: before.size, sha256: digest.digest('hex'),
    });
  };
  visit(root, '.');
  invariant(entries.length > 0 && entries.length <= 100000, 'publication tree inventory is invalid');
  const rootStat = fs.lstatSync(root);
  return Object.freeze({
    root: Object.freeze({ dev: rootStat.dev, ino: rootStat.ino, uid: rootStat.uid, gid: rootStat.gid }),
    entryCount: entries.length,
    inventorySha256: sha256(canonicalBytes(entries)),
    entries: Object.freeze(entries.map((entry) => Object.freeze(entry))),
  });
}

function assertTreeBinding(root, expected, trustedUid) {
  invariant(expected && expected.root && Number.isSafeInteger(expected.entryCount)
    && SHA256.test(expected.inventorySha256) && Array.isArray(expected.entries)
    && expected.entries.length === expected.entryCount
    && sha256(canonicalBytes(expected.entries)) === expected.inventorySha256,
  'publication tree binding is invalid');
  const actual = treeBinding(root, trustedUid);
  invariant(actual.root.dev === expected.root.dev && actual.root.ino === expected.root.ino
    && actual.root.uid === expected.root.uid && actual.root.gid === expected.root.gid
    && actual.entryCount === expected.entryCount
    && actual.inventorySha256 === expected.inventorySha256,
  'publication tree inode or content binding differs');
  return actual;
}

function assertRemainingTreeBinding(root, expected, trustedUid) {
  invariant(expected && Array.isArray(expected.entries)
    && sha256(canonicalBytes(expected.entries)) === expected.inventorySha256,
  'publication tree binding is invalid');
  const actual = treeBinding(root, trustedUid);
  invariant(actual.root.dev === expected.root.dev && actual.root.ino === expected.root.ino
    && actual.root.uid === expected.root.uid && actual.root.gid === expected.root.gid,
  'publication rollback root inode binding differs');
  const expectedByPath = new Map(expected.entries.map((entry) => [entry.relative, entry]));
  for (const entry of actual.entries) {
    const bound = expectedByPath.get(entry.relative);
    invariant(bound && entry.type === bound.type && entry.dev === bound.dev && entry.ino === bound.ino
      && entry.uid === bound.uid && entry.gid === bound.gid,
    'publication rollback remaining inode binding differs');
    if (entry.type === 'file') {
      invariant(canonicalBytes(entry).equals(canonicalBytes(bound)),
        'publication rollback remaining file binding differs');
    } else {
      invariant(entry.mode === bound.mode || entry.mode === 0o700,
        'publication rollback remaining directory mode differs');
    }
  }
  return actual;
}

function removeBoundTree(root, expected, trustedUid, allowPartial = false, dependencies = {}) {
  if (allowPartial) assertRemainingTreeBinding(root, expected, trustedUid);
  else assertTreeBinding(root, expected, trustedUid);
  const entries = [];
  const pending = [root];
  while (pending.length > 0) {
    const item = pending.pop();
    const stat = fs.lstatSync(item);
    invariant(stat.uid === trustedUid && !stat.isSymbolicLink(), 'publication rollback found an unsafe entry');
    invariant(stat.isDirectory() || (stat.isFile() && stat.nlink === 1),
      'publication rollback found a non-regular or hardlinked entry');
    entries.push({ item, stat: metadata(stat) });
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(item)) pending.push(path.join(item, name));
    }
  }
  for (const entry of entries.filter(({ stat }) => (stat.mode & fs.constants.S_IFMT) === fs.constants.S_IFDIR)) {
    invariant(sameOwnedInode(entry.stat, metadata(fs.lstatSync(entry.item))),
      'publication rollback refused a directory identity change');
    fs.chmodSync(entry.item, 0o700);
    entry.stat = metadata(fs.lstatSync(entry.item));
  }
  entries.sort((left, right) => right.item.split(path.sep).length - left.item.split(path.sep).length);
  for (const entry of entries) {
    const actual = metadata(fs.lstatSync(entry.item));
    if ((actual.mode & fs.constants.S_IFMT) === fs.constants.S_IFDIR) {
      invariant(sameOwnedInode(entry.stat, actual), 'publication rollback refused an inode identity change');
      fs.rmdirSync(entry.item);
    } else {
      if (dependencies.hooks?.beforeRemoveBoundEntry) dependencies.hooks.beforeRemoveBoundEntry(entry.item);
      const relative = path.relative(root, entry.item).split(path.sep).join('/') || '.';
      const bound = expected.entries.find((item) => item.relative === relative);
      invariant(bound?.type === 'file', 'publication rollback file is outside the bound inventory');
      const current = bindRegularFile(entry.item, {
        label: 'publication rollback file', trustedUid, exactMode: entry.stat.mode & 0o7777,
        expectedSha256: bound.sha256, maxBytes: Math.max(bound.size, 1),
      });
      invariant(sameMetadata(entry.stat, current.stat),
        'publication rollback refused a file metadata change');
      fs.unlinkSync(entry.item);
    }
  }
  fsyncDirectory(path.dirname(root));
}

function writeJournal(value, trustedUid, dependencies = {}, exclusive = false) {
  const file = journalPath(dependencies);
  makeParent(path.dirname(file), trustedUid);
  const bytes = canonicalBytes(value);
  invariant(bytes.length <= 16 * 1024 * 1024, 'publication journal exceeds the safe bound');
  if (exclusive) {
    invariant(!fs.existsSync(file), 'publication journal already exists');
    writeExclusiveFile(file, bytes, 0o600, trustedUid);
    fsyncDirectory(path.dirname(file));
    return;
  }
  bindRegularFile(file, {
    label: 'publication journal', trustedUid, exactMode: 0o600, maxBytes: 16 * 1024 * 1024,
  });
  const temporary = `${file}.next-${value.transactionId}-${crypto.randomBytes(8).toString('hex')}`;
  writeExclusiveFile(temporary, bytes, 0o600, trustedUid);
  try {
    fs.renameSync(temporary, file);
    fsyncDirectory(path.dirname(file));
  } catch (error) {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    throw error;
  }
}

function loadJournal(dependencies = {}) {
  const file = journalPath(dependencies);
  if (!pathExists(file)) return null;
  const trustedUid = dependencies.outputUid ?? (dependencies.requiredUid ?? 0);
  const binding = bindRegularFile(file, {
    label: 'publication journal', trustedUid, exactMode: 0o600, maxBytes: 16 * 1024 * 1024,
  });
  let value;
  try { value = JSON.parse(binding.bytes.toString('utf8')); }
  catch { throw new InstallerError('publication journal JSON is invalid'); }
  invariant(binding.bytes.equals(canonicalBytes(value)), 'publication journal is not canonical');
  invariant(value && value.schemaVersion === 1 && value.scope === PUBLICATION_SCOPE
    && /^[0-9a-f]{32}$/.test(value.transactionId) && SHA40.test(value.expectedSha)
    && SHA40.test(value.rollbackSha), 'publication journal schema is invalid');
  return Object.freeze({ file, binding, value });
}

function deleteJournal(dependencies = {}) {
  const loaded = loadJournal(dependencies);
  invariant(loaded, 'publication journal is missing');
  const after = fs.lstatSync(loaded.file);
  invariant(sameMetadata(loaded.binding.stat, metadata(after)), 'publication journal changed before deletion');
  fs.unlinkSync(loaded.file);
  fsyncDirectory(path.dirname(loaded.file));
}

class OwnershipLedger {
  constructor(root, trustedUid) {
    this.root = root;
    this.trustedUid = trustedUid;
    this.entries = new Map();
  }

  capture(item) {
    const stat = fs.lstatSync(item);
    invariant(item === this.root || item.startsWith(`${this.root}${path.sep}`),
      'ledger path escaped its unpublished root');
    invariant(stat.uid === this.trustedUid && !stat.isSymbolicLink(),
      'ledger item identity is unsafe');
    this.entries.set(item, metadata(stat));
  }

  scan() {
    const pending = [this.root];
    while (pending.length > 0) {
      const current = pending.pop();
      const stat = fs.lstatSync(current);
      invariant(stat.uid === this.trustedUid && !stat.isSymbolicLink(),
        'unpublished tree contains an unsafe entry');
      invariant(stat.isDirectory() || (stat.isFile() && stat.nlink === 1),
        'unpublished tree contains a non-regular entry');
      this.entries.set(current, metadata(stat));
      if (stat.isDirectory()) {
        const children = fs.readdirSync(current);
        invariant(children.length <= 100000, 'unpublished tree entry count is outside the safe bound');
        for (const child of children) pending.push(path.join(current, child));
      }
    }
  }

  cleanupUnpublished() {
    if (!fs.existsSync(this.root)) return;
    this.scan();
    for (const [item, expected] of this.entries) {
      const actual = metadata(fs.lstatSync(item));
      invariant(sameMetadata(expected, actual), 'unpublished cleanup refused an identity change');
    }
    for (const item of [...this.entries.keys()].sort((a, b) => a.split(path.sep).length - b.split(path.sep).length)) {
      const stat = fs.lstatSync(item);
      if (stat.isDirectory()) {
        fs.chmodSync(item, 0o700);
        this.entries.set(item, metadata(fs.lstatSync(item)));
      }
    }
    const ordered = [...this.entries.keys()].sort((a, b) => b.split(path.sep).length - a.split(path.sep).length);
    for (const item of ordered) {
      if (!fs.existsSync(item)) continue;
      const expected = this.entries.get(item);
      const actual = metadata(fs.lstatSync(item));
      invariant(sameOwnedInode(expected, actual), 'unpublished cleanup refused an identity change');
      if ((actual.mode & fs.constants.S_IFMT) === fs.constants.S_IFDIR) fs.rmdirSync(item);
      else fs.unlinkSync(item);
    }
  }
}

function runExact(binary, args, options = {}, dependencies = {}) {
  invariant(Array.isArray(args) && args.every((item) => typeof item === 'string' && !item.includes('\0')),
    'command arguments are invalid');
  const runner = dependencies.spawnSync || spawnSync;
  const result = runner(binary, args, {
    cwd: options.cwd, env: CLEAN_ENV,
    encoding: Object.hasOwn(options, 'encoding') ? options.encoding : 'utf8',
    input: options.input, stdio: options.stdio, shell: false, windowsHide: true,
    maxBuffer: options.maxBuffer,
    uid: options.uid,
    gid: options.gid,
  });
  invariant(!result.error && result.status === 0 && result.signal === null,
    `${options.label || path.basename(binary)} failed closed`);
  return result;
}

function gitSecurityArguments(repo) {
  canonicalAbsolute(repo, 'Git repository');
  return Object.freeze([
    '-c', `safe.directory=${repo}`,
    '-c', 'core.hooksPath=/dev/null',
    '-c', 'core.fsmonitor=false',
    '-c', 'uploadpack.packObjectsHook=/usr/bin/false',
  ]);
}

function gitOutput(git, repo, args, dependencies, label) {
  const result = runExact(git, [...gitSecurityArguments(repo), '-C', repo, ...args], { label }, dependencies);
  invariant(typeof result.stdout === 'string', `${label} returned invalid output`);
  return result.stdout;
}

function validateRepository(repo, expectedSha, git, dependencies = {}) {
  canonicalAbsolute(repo, 'repository');
  invariant(SHA40.test(expectedSha), 'expected SHA must be lowercase full 40-hex');
  const repoStat = fs.lstatSync(repo);
  invariant(repoStat.isDirectory() && !repoStat.isSymbolicLink(), 'repository must be a real directory');
  assertSecureAncestorChain(repo, dependencies.sourceOwnerUid ?? process.getuid(), 'repository', { includeTarget: true });
  const top = gitOutput(git, repo, ['rev-parse', '--show-toplevel'], dependencies, 'repository top-level').trim();
  invariant(top === repo, 'repository is not the exact Git top-level');
  const head = gitOutput(git, repo, ['rev-parse', 'HEAD'], dependencies, 'repository HEAD').trim();
  invariant(head === expectedSha, 'repository HEAD differs from the exact requested SHA');
  const status = gitOutput(git, repo, ['status', '--porcelain=v1', '--untracked-files=all'], dependencies, 'repository status');
  invariant(status === '', 'repository must have no tracked or untracked changes');
  const tracked = gitOutput(git, repo, ['ls-files', '-z'], dependencies, 'repository inventory')
    .split('\0').filter(Boolean);
  invariant(tracked.length > 0 && tracked.length <= 100000, 'repository tracked inventory is invalid');
  invariant(new Set(tracked).size === tracked.length && tracked.every((item) => item === path.posix.normalize(item)
    && !item.startsWith('../') && !path.posix.isAbsolute(item)), 'repository tracked paths are unsafe');
  for (const relative of tracked) {
    const absolute = path.join(repo, relative);
    const stat = fs.lstatSync(absolute);
    invariant(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1
      && stat.uid === (dependencies.sourceOwnerUid ?? process.getuid()),
      `repository tracked file is unsafe: ${relative}`);
  }
  const inventorySha256 = sha256(Buffer.from(`${tracked.sort().join('\n')}\n`, 'utf8'));
  return Object.freeze({ head, tracked: Object.freeze(tracked), inventorySha256, stat: metadata(repoStat) });
}

function repositorySourceOwnerUid(repo, dependencies = {}) {
  canonicalAbsolute(repo, 'repository');
  const stat = fs.lstatSync(repo);
  invariant(stat.isDirectory() && !stat.isSymbolicLink(), 'repository must be a real directory');
  const trustedUid = Object.hasOwn(dependencies, 'sourceOwnerUid')
    ? dependencies.sourceOwnerUid : stat.uid;
  invariant(Number.isSafeInteger(trustedUid) && trustedUid >= 0 && stat.uid === trustedUid,
    'repository source owner is invalid');
  return trustedUid;
}

function normalizeEngineRelative(relative, label) {
  invariant(typeof relative === 'string' && relative.length > 0 && relative.length <= 255
    && relative === path.posix.normalize(relative) && !relative.startsWith('../')
    && !path.posix.isAbsolute(relative) && !relative.includes('\\'), `${label} is unsafe`);
  invariant(relative.endsWith('.cjs') || relative.endsWith('.sh') || relative.endsWith('/Dockerfile'),
    `${label} is outside the reviewed engine file classes`);
  invariant(!relative.endsWith('.test.cjs') && !relative.includes('/__tests__/'), `${label} is test-only`);
  return relative;
}

function deriveEngineAllowlist(repo, dependencies = {}) {
  const scriptsRoot = path.join(repo, 'scripts');
  invariant(REQUIRED_ENGINE_SEEDS.length === 11
    && canonicalBytes(REQUIRED_ENGINE_SEEDS).equals(canonicalBytes([...REQUIRED_ENGINE_SEEDS].sort()))
    && REQUIRED_ENGINE_SEEDS.every((relative) => ENGINE_ALLOWLIST.includes(relative)),
  'required engine seed inventory is invalid');
  invariant(ENGINE_ALLOWLIST.length === 34
    && canonicalBytes(ENGINE_ALLOWLIST).equals(canonicalBytes([...ENGINE_ALLOWLIST].sort())),
  'engine allowlist is invalid');
  return Object.freeze(ENGINE_ALLOWLIST.map((relative) => {
    normalizeEngineRelative(relative, 'engine allowlist entry');
    const absolute = path.join(scriptsRoot, relative);
    invariant(absolute.startsWith(`${scriptsRoot}${path.sep}`), 'engine dependency escaped scripts root');
    const binding = bindRegularFile(absolute, {
      label: `engine dependency ${relative}`, maxBytes: MAX_ENGINE_FILE_BYTES,
      trustedUid: dependencies.sourceOwnerUid ?? process.getuid(),
    });
    return Object.freeze({ relative, binding });
  }));
}

function binarySpecs(options, dependencies = {}) {
  const specs = dependencies.binarySpecs || DEFAULT_BINARY_SPECS;
  return Object.freeze(Object.entries(specs).map(([role, spec]) => {
    invariant(SHA256.test(spec.sha256) && /^[a-z0-9][a-z0-9.-]{0,63}$/.test(spec.destinationName),
      `binary specification is invalid for ${role}`);
    const source = spec.fixedSource || options[spec.sourceOption];
    canonicalAbsolute(source, `${role} source`);
    return Object.freeze({
      role, source, destinationName: spec.destinationName, sha256: spec.sha256,
      installedSha256: spec.installedSha256,
      allowedGroupWritableAncestor: spec.allowedGroupWritableAncestor,
    });
  }));
}

function preflightSource(options, dependencies = {}) {
  invariant(SHA40.test(options.rollbackSha), 'rollback SHA must be lowercase full 40-hex');
  invariant(options.rollbackSha !== options.expectedSha, 'candidate and rollback SHAs must differ');
  const sourceOwnerUid = repositorySourceOwnerUid(options.repo, dependencies);
  const sourceDependencies = Object.freeze({ ...dependencies, sourceOwnerUid });
  const specs = binarySpecs(options, dependencies);
  const bindings = Object.freeze(specs.map((spec) => Object.freeze({
    ...spec,
    binding: bindRegularFile(spec.source, {
      label: `${spec.role} source binary`, expectedSha256: spec.sha256,
      maxBytes: MAX_BINARY_BYTES, executable: true,
      trustedUid: dependencies.binarySourceOwnerUid ?? null,
      allowedGroupWritableAncestor: spec.allowedGroupWritableAncestor,
    }),
  })));
  const git = bindings.find((item) => item.role === 'git');
  invariant(git, 'pinned Git specification is missing');
  const repository = validateRepository(options.repo, options.expectedSha, git.source, sourceDependencies);
  const rollbackCommit = gitOutput(git.source, options.repo,
    ['rev-parse', `${options.rollbackSha}^{commit}`], sourceDependencies, 'rollback commit').trim();
  invariant(rollbackCommit === options.rollbackSha, 'rollback SHA is not the exact requested commit');
  if (dependencies.hooks?.afterRepositoryPreflight) dependencies.hooks.afterRepositoryPreflight();
  const engine = deriveEngineAllowlist(options.repo, sourceDependencies);
  const repositoryAfter = validateRepository(options.repo, options.expectedSha, git.source, sourceDependencies);
  invariant(sameMetadata(repository.stat, repositoryAfter.stat)
    && repository.inventorySha256 === repositoryAfter.inventorySha256,
  'repository identity changed during installer preflight');
  return Object.freeze({
    repo: options.repo, specs: bindings, repository: repositoryAfter, engine, sourceOwnerUid,
    rollbackSha: options.rollbackSha,
  });
}

function gitTreeOid(git, repo, commit, dependencies, label) {
  const value = gitOutput(git, repo, ['rev-parse', `${commit}^{tree}`], dependencies, label).trim();
  invariant(SHA40.test(value), `${label} returned an invalid tree OID`);
  return value;
}

function exportSourceHandoff(options, dependencies = {}) {
  canonicalAbsolute(options.repo, 'repository');
  canonicalAbsolute(options.handoffDir, 'source handoff directory');
  invariant(SHA40.test(options.expectedSha) && SHA40.test(options.rollbackSha)
    && options.expectedSha !== options.rollbackSha,
  'source handoff requires distinct lowercase full candidate and rollback SHAs');
  const sourceOwnerUid = repositorySourceOwnerUid(options.repo, dependencies);
  const getuid = dependencies.getuid || (() => process.geteuid());
  invariant(getuid() === sourceOwnerUid && sourceOwnerUid !== 0,
    'source handoff export must run as the non-root repository owner');
  invariant(!pathExists(options.handoffDir), 'source handoff destination already exists');
  const gitSpec = (dependencies.binarySpecs || DEFAULT_BINARY_SPECS).git;
  invariant(gitSpec && gitSpec.fixedSource && SHA256.test(gitSpec.sha256),
    'source handoff pinned Git specification is invalid');
  const gitBinding = bindRegularFile(gitSpec.fixedSource, {
    label: 'source handoff pinned Git', expectedSha256: gitSpec.sha256,
    maxBytes: MAX_BINARY_BYTES, executable: true,
    trustedUid: dependencies.binarySourceOwnerUid ?? null,
  });
  const sourceDependencies = Object.freeze({ ...dependencies, sourceOwnerUid });
  const before = validateRepository(options.repo, options.expectedSha, gitBinding.path, sourceDependencies);
  const rollbackCommit = gitOutput(gitBinding.path, options.repo,
    ['rev-parse', `${options.rollbackSha}^{commit}`], sourceDependencies, 'rollback commit').trim();
  invariant(rollbackCommit === options.rollbackSha, 'rollback SHA is not the exact requested commit');
  const candidateTree = gitTreeOid(gitBinding.path, options.repo, options.expectedSha,
    sourceDependencies, 'candidate tree');
  const rollbackTree = gitTreeOid(gitBinding.path, options.repo, options.rollbackSha,
    sourceDependencies, 'rollback tree');
  createDirectory(options.handoffDir, 0o700, sourceOwnerUid);
  const ledger = new OwnershipLedger(options.handoffDir, sourceOwnerUid);
  ledger.capture(options.handoffDir);
  const bare = path.join(options.handoffDir, '.export.git');
  try {
    runExact(gitBinding.path, [...gitSecurityArguments(options.repo), 'clone', '--no-local', '--bare',
      '--no-tags', '--', options.repo, bare], { label: 'non-root source export clone' }, sourceDependencies);
    const refs = gitOutput(gitBinding.path, bare, ['for-each-ref', '--format=%(refname)'],
      { ...sourceDependencies, sourceOwnerUid }, 'source export refs').trim().split('\n').filter(Boolean);
    for (const ref of refs) {
      invariant(ref.startsWith('refs/'), 'source export ref is invalid');
      runExact(gitBinding.path, [...gitSecurityArguments(bare), '-C', bare, 'update-ref', '-d', ref],
        { label: 'source export ref cleanup' }, sourceDependencies);
    }
    const roles = Object.freeze([
      Object.freeze({ role: 'candidate', sha: options.expectedSha, tree: candidateTree,
        ref: 'refs/neryth-staging/candidate', fileName: 'candidate.bundle' }),
      Object.freeze({ role: 'rollback', sha: options.rollbackSha, tree: rollbackTree,
        ref: 'refs/neryth-staging/rollback', fileName: 'rollback.bundle' }),
    ]);
    const artifacts = [];
    for (const role of roles) {
      runExact(gitBinding.path, [...gitSecurityArguments(bare), '-C', bare,
        'update-ref', role.ref, role.sha], { label: `${role.role} export ref` }, sourceDependencies);
      runExact(gitBinding.path, [...gitSecurityArguments(bare), '-C', bare,
        'fsck', '--strict', '--full'], { label: `${role.role} export fsck` }, sourceDependencies);
      const bundle = runExact(gitBinding.path, [...gitSecurityArguments(bare), '-C', bare,
        'bundle', 'create', '-', role.ref], {
        label: `${role.role} source bundle`, encoding: null, maxBuffer: MAX_SOURCE_BUNDLE_BYTES,
      }, sourceDependencies);
      invariant(Buffer.isBuffer(bundle.stdout) && bundle.stdout.length > 0
        && bundle.stdout.length <= MAX_SOURCE_BUNDLE_BYTES,
      `${role.role} source bundle size is outside the safe bound`);
      const artifact = writeExclusiveFile(path.join(options.handoffDir, role.fileName),
        bundle.stdout, 0o600, sourceOwnerUid, ledger);
      const artifactStat = metadata(fs.lstatSync(artifact.path));
      artifacts.push(Object.freeze({
        role: role.role, ref: role.ref, sha: role.sha, tree: role.tree,
        fileName: role.fileName, size: bundle.stdout.length, sha256: artifact.sha256,
        dev: artifactStat.dev, ino: artifactStat.ino, uid: artifactStat.uid, gid: artifactStat.gid,
        mode: modeBits(artifactStat), nlink: artifactStat.nlink,
        mtimeMs: artifactStat.mtimeMs, ctimeMs: artifactStat.ctimeMs,
      }));
      runExact(gitBinding.path, [...gitSecurityArguments(bare), '-C', bare,
        'update-ref', '-d', role.ref], { label: `${role.role} export ref retirement` }, sourceDependencies);
    }
    const bareBinding = treeBinding(bare, sourceOwnerUid);
    removeBoundTree(bare, bareBinding, sourceOwnerUid);
    const after = validateRepository(options.repo, options.expectedSha, gitBinding.path, sourceDependencies);
    invariant(sameMetadata(before.stat, after.stat) && before.inventorySha256 === after.inventorySha256
      && gitTreeOid(gitBinding.path, options.repo, options.expectedSha, sourceDependencies,
        'candidate tree reattestation') === candidateTree
      && gitTreeOid(gitBinding.path, options.repo, options.rollbackSha, sourceDependencies,
        'rollback tree reattestation') === rollbackTree,
    'repository identity changed during source handoff export');
    const manifest = {
      schemaVersion: 1,
      scope: HANDOFF_SCOPE,
      source: {
        dev: before.stat.dev, ino: before.stat.ino, uid: before.stat.uid, gid: before.stat.gid,
        candidateSha: options.expectedSha, rollbackSha: options.rollbackSha,
        trackedInventorySha256: before.inventorySha256,
      },
      artifacts,
    };
    const manifestFile = path.join(options.handoffDir, 'source-handoff.json');
    writeExclusiveFile(manifestFile, canonicalBytes(manifest), 0o600, sourceOwnerUid, ledger);
    fsyncDirectory(options.handoffDir);
    return Object.freeze({ manifestFile, manifest: Object.freeze(manifest) });
  } catch (error) {
    try { ledger.cleanupUnpublished(); } catch { /* preserve ambiguous user-owned evidence */ }
    throw error;
  }
}

function loadSourceHandoff(file, expectedSha, rollbackSha) {
  canonicalAbsolute(file, 'source handoff manifest');
  const manifestStat = fs.lstatSync(file);
  invariant(manifestStat.isFile() && !manifestStat.isSymbolicLink() && manifestStat.uid !== 0,
    'source handoff manifest must be owned by the non-root exporter');
  const trustedUid = manifestStat.uid;
  const manifestBinding = bindRegularFile(file, {
    label: 'source handoff manifest', trustedUid, exactMode: 0o600, maxBytes: 1024 * 1024,
  });
  let value;
  try { value = JSON.parse(manifestBinding.bytes.toString('utf8')); }
  catch { throw new InstallerError('source handoff manifest JSON is invalid'); }
  invariant(manifestBinding.bytes.equals(canonicalBytes(value)), 'source handoff manifest is not canonical');
  invariant(Object.keys(value).join('\0') === ['schemaVersion', 'scope', 'source', 'artifacts'].join('\0')
    && value.schemaVersion === 1 && value.scope === HANDOFF_SCOPE,
  'source handoff manifest schema is invalid');
  invariant(Object.keys(value.source || {}).join('\0') === [
    'dev', 'ino', 'uid', 'gid', 'candidateSha', 'rollbackSha', 'trackedInventorySha256',
  ].join('\0') && value.source.uid === trustedUid
    && value.source.candidateSha === expectedSha && value.source.rollbackSha === rollbackSha
    && SHA256.test(value.source.trackedInventorySha256),
  'source handoff source identity differs');
  const roles = ['candidate', 'rollback'];
  invariant(Array.isArray(value.artifacts) && value.artifacts.length === roles.length
    && value.artifacts.map((item) => item.role).join('\0') === roles.join('\0'),
  'source handoff artifact inventory differs');
  const directory = path.dirname(file);
  const artifacts = value.artifacts.map((item, index) => {
    const role = roles[index];
    const expectedFile = `${role}.bundle`;
    const expectedRef = `refs/neryth-staging/${role}`;
    const expectedCommit = role === 'candidate' ? expectedSha : rollbackSha;
    invariant(Object.keys(item).join('\0') === [
      'role', 'ref', 'sha', 'tree', 'fileName', 'size', 'sha256',
      'dev', 'ino', 'uid', 'gid', 'mode', 'nlink', 'mtimeMs', 'ctimeMs',
    ].join('\0') && item.role === role && item.ref === expectedRef && item.sha === expectedCommit
      && SHA40.test(item.tree) && item.fileName === expectedFile
      && Number.isSafeInteger(item.size) && item.size > 0 && item.size <= MAX_SOURCE_BUNDLE_BYTES
      && SHA256.test(item.sha256) && item.uid === trustedUid && item.mode === 0o600 && item.nlink === 1,
    `source handoff ${role} artifact schema is invalid`);
    const artifactPath = path.join(directory, item.fileName);
    invariant(path.dirname(artifactPath) === directory, `source handoff ${role} artifact escaped its directory`);
    const binding = bindRegularFile(artifactPath, {
      label: `source handoff ${role} bundle`, trustedUid, exactMode: 0o600,
      expectedSha256: item.sha256, maxBytes: MAX_SOURCE_BUNDLE_BYTES,
    });
    invariant(binding.bytes.length === item.size, `source handoff ${role} bundle size differs`);
    invariant(binding.stat.dev === item.dev && binding.stat.ino === item.ino
      && binding.stat.uid === item.uid && binding.stat.gid === item.gid
      && modeBits(binding.stat) === item.mode && binding.stat.nlink === item.nlink
      && binding.stat.mtimeMs === item.mtimeMs && binding.stat.ctimeMs === item.ctimeMs,
    `source handoff ${role} bundle metadata differs`);
    return Object.freeze({ ...item, binding });
  });
  return Object.freeze({ manifest: value, manifestBinding, trustedUid, artifacts: Object.freeze(artifacts) });
}

function preflightHandoff(options, dependencies = {}) {
  invariant(!Object.hasOwn(options, 'repo') && typeof options.handoffManifest === 'string',
    'root installation requires a source handoff manifest and forbids a repository source');
  invariant(SHA40.test(options.expectedSha) && SHA40.test(options.rollbackSha)
    && options.expectedSha !== options.rollbackSha,
  'root installation requires distinct lowercase full candidate and rollback SHAs');
  const specs = binarySpecs(options, dependencies);
  const bindings = Object.freeze(specs.map((spec) => Object.freeze({
    ...spec,
    binding: bindRegularFile(spec.source, {
      label: `${spec.role} source binary`, expectedSha256: spec.sha256,
      maxBytes: MAX_BINARY_BYTES, executable: true,
      trustedUid: dependencies.binarySourceOwnerUid ?? null,
      allowedGroupWritableAncestor: spec.allowedGroupWritableAncestor,
    }),
  })));
  const handoff = loadSourceHandoff(options.handoffManifest, options.expectedSha, options.rollbackSha);
  const codesignSpec = dependencies.codesignSpec || CODESIGN_SPEC;
  const codesign = bindRegularFile(codesignSpec.path, {
    label: 'macOS ad-hoc signing tool', expectedSha256: codesignSpec.sha256,
    maxBytes: MAX_BINARY_BYTES, executable: true, trustedUid: 0,
  });
  return Object.freeze({ specs: bindings, handoff, codesign });
}

function preflight(options, dependencies = {}) {
  return Object.hasOwn(options, 'repo')
    ? preflightSource(options, dependencies)
    : preflightHandoff(options, dependencies);
}

function installationPlan(options, dependencies = {}) {
  const result = preflight(options, dependencies);
  const destinations = Object.freeze({ ...DEFAULT_DESTINATIONS, ...(dependencies.destinations || {}) });
  validateDestinations(destinations, dependencies);
  const operations = [
    ...result.specs.map((item) => Object.freeze({
      operation: 'copy-binary', source: item.source,
      destination: path.join(destinations.binRoot, item.destinationName),
      sourceSha256: item.sha256, installedSha256: item.installedSha256 || item.sha256,
    })),
    Object.freeze({
      operation: 'adhoc-sign-copied-ssh-keygen',
      tool: result.codesign.path,
      toolSha256: result.codesign.sha256,
      argv: Object.freeze(['--force', '--sign', '-', '<unpublished-bin>/ssh-keygen']),
      expectedInstalledSha256: result.specs.find((item) => item.role === 'sshKeygen').installedSha256,
    }),
    ...ENGINE_ALLOWLIST.map((relative) => Object.freeze({
      operation: 'copy-engine-file-from-root-owned-candidate', relative,
      destination: path.join(destinations.engineRoot, relative),
    })),
    Object.freeze({
      operation: 'initialize-candidate-unpublished-repository',
      argv: Object.freeze(['-C', '<unpublished-source>', 'init', '--quiet']),
    }),
    Object.freeze({
      operation: 'import-candidate-bound-bundle',
      artifactSha256: result.handoff.artifacts[0].sha256,
      argv: Object.freeze([
        '-c', 'safe.directory=<unpublished-source>', '-c', 'core.hooksPath=/dev/null',
        '-c', 'core.fsmonitor=false', '-c', 'uploadpack.packObjectsHook=/usr/bin/false',
        '-C', '<unpublished-source>', 'bundle', 'unbundle', '<root-owned-candidate-bundle>',
      ]),
    }),
    Object.freeze({ operation: 'checkout-detached-source', argv: Object.freeze([
      '-c', 'safe.directory=<unpublished-source>', '-c', 'core.hooksPath=/dev/null',
      '-c', 'core.fsmonitor=false', '-c', 'uploadpack.packObjectsHook=/usr/bin/false',
      '-C', '<unpublished-source>', 'checkout', '--detach', options.expectedSha,
    ]) }),
    Object.freeze({
      operation: 'initialize-rollback-unpublished-repository',
      argv: Object.freeze(['-C', '<unpublished-rollback-source>', 'init', '--quiet']),
    }),
    Object.freeze({
      operation: 'import-rollback-bound-bundle',
      artifactSha256: result.handoff.artifacts[1].sha256,
      argv: Object.freeze([
        '-c', 'safe.directory=<unpublished-rollback-source>', '-c', 'core.hooksPath=/dev/null',
        '-c', 'core.fsmonitor=false', '-c', 'uploadpack.packObjectsHook=/usr/bin/false',
        '-C', '<unpublished-rollback-source>', 'bundle', 'unbundle', '<root-owned-rollback-bundle>',
      ]),
    }),
    Object.freeze({ operation: 'checkout-detached-rollback-source', argv: Object.freeze([
      '-c', 'safe.directory=<unpublished-rollback-source>', '-c', 'core.hooksPath=/dev/null',
      '-c', 'core.fsmonitor=false', '-c', 'uploadpack.packObjectsHook=/usr/bin/false',
      '-C', '<unpublished-rollback-source>', 'checkout', '--detach', options.rollbackSha,
    ]) }),
    ...KEY_SPECS.map((key) => Object.freeze({
      operation: 'generate-signing-key', identity: key.identity, namespaces: key.namespaces,
      argv: Object.freeze(['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', path.join(destinations.trustRoot, key.name)]),
    })),
  ];
  return Object.freeze({
    schemaVersion: 1, scope: `${INSTALL_SCOPE}-plan`, expectedSha: options.expectedSha,
    rollbackSha: options.rollbackSha,
    destinations, operations: Object.freeze(operations),
  });
}

function makeParent(parent, trustedUid) {
  canonicalAbsolute(parent, 'installation parent');
  const missing = [];
  let current = parent;
  while (!fs.existsSync(current)) {
    missing.push(current);
    current = path.dirname(current);
  }
  assertSecureAncestorChain(current, trustedUid, 'installation parent', { includeTarget: true });
  for (const directory of missing.reverse()) {
    fs.mkdirSync(directory, { mode: 0o755 });
    fs.chmodSync(directory, 0o755);
    const stat = fs.lstatSync(directory);
    invariant(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === trustedUid
      && modeBits(stat) === 0o755, 'installation parent creation is unsafe');
    fsyncDirectory(path.dirname(directory));
  }
  assertSecureAncestorChain(parent, trustedUid, 'installation parent', { includeTarget: true });
}

function unpublishedDirectory(destination, trustedUid, transactionId, role) {
  const parent = path.dirname(destination);
  makeParent(parent, trustedUid);
  invariant(!fs.existsSync(destination), `destination already exists: ${destination}`);
  invariant(/^[0-9a-f]{32}$/.test(transactionId) && /^[a-z][A-Za-z]+$/.test(role),
    'unpublished transaction identity is invalid');
  const candidate = path.join(parent, `.${path.basename(destination)}.unpublished-${transactionId}-${role}`);
  createDirectory(candidate, 0o700, trustedUid);
  const ledger = new OwnershipLedger(candidate, trustedUid);
  ledger.capture(candidate);
  return Object.freeze({ role, destination, temporary: candidate, ledger });
}

function ensureParentWithin(root, relative, trustedUid, ledger) {
  const parent = path.dirname(path.join(root, relative));
  const fragments = path.relative(root, parent).split(path.sep).filter(Boolean);
  let current = root;
  for (const fragment of fragments) {
    current = path.join(current, fragment);
    if (!fs.existsSync(current)) createDirectory(current, 0o700, trustedUid, ledger);
    else {
      const stat = fs.lstatSync(current);
      invariant(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === trustedUid,
        'engine destination parent is unsafe');
    }
  }
}

function copyBinding(binding, destination, mode, trustedUid, ledger) {
  const written = writeExclusiveFile(destination, binding.bytes, mode, trustedUid, ledger);
  invariant(written.sha256 === binding.sha256, 'copied file digest differs from its bound source');
  const sourceAfter = fs.lstatSync(binding.path);
  invariant(sameMetadata(binding.stat, metadata(sourceAfter)), 'copy source changed after publication preparation');
  return written;
}

function hardenTree(root, trustedUid, ledger) {
  ledger.scan();
  const entries = [...ledger.entries.keys()].sort((a, b) => b.split(path.sep).length - a.split(path.sep).length);
  for (const item of entries) {
    const stat = fs.lstatSync(item);
    invariant(stat.uid === trustedUid && !stat.isSymbolicLink(), 'tree hardening found an unsafe owner or symlink');
    if (stat.isDirectory()) fs.chmodSync(item, 0o555);
    else {
      invariant(stat.isFile() && stat.nlink === 1, 'tree hardening found a non-regular or hardlinked file');
      fs.chmodSync(item, (modeBits(stat) & 0o111) !== 0 ? 0o555 : 0o444);
    }
    ledger.capture(item);
  }
  fsyncDirectory(root);
}

function cloneSourceFromBundle(bundle, temporary, expectedSha, expectedTree, expectedRef,
  stagedGit, trustedUid, dependencies, ledger) {
  invariant(bundle && bundle.path && SHA256.test(bundle.sha256), 'root-owned source bundle binding is invalid');
  const heads = runExact(stagedGit, ['bundle', 'list-heads', bundle.path],
    { label: 'source bundle heads' }, dependencies);
  invariant(heads.stdout === `${expectedSha} ${expectedRef}\n`,
    'source bundle advertised ref identity differs');
  runExact(stagedGit, ['-C', temporary, 'init', '--quiet'],
    { label: 'root-owned source repository initialization' }, dependencies);
  runExact(stagedGit, [...gitSecurityArguments(temporary), '-C', temporary,
    'bundle', 'unbundle', bundle.path], { label: 'root-owned source bundle import' }, dependencies);
  runExact(stagedGit, [...gitSecurityArguments(temporary), '-C', temporary, 'checkout', '--detach', expectedSha],
    { label: 'detached source checkout' }, dependencies);
  const actualTree = gitOutput(stagedGit, temporary, ['rev-parse', 'HEAD^{tree}'], dependencies,
    'installed source tree').trim();
  invariant(actualTree === expectedTree, 'installed source tree differs from the source handoff');
  runExact(stagedGit, [...gitSecurityArguments(temporary), '-C', temporary,
    'fsck', '--strict', '--full'], { label: 'installed source fsck' }, dependencies);
  invariant(!pathExists(path.join(temporary, '.git', 'objects', 'info', 'alternates')),
    'installed source repository contains an alternate object store');
  ledger.scan();
  const sourceDependencies = { ...dependencies, sourceOwnerUid: trustedUid };
  const checked = validateRepository(temporary, expectedSha, stagedGit, sourceDependencies);
  hardenTree(temporary, trustedUid, ledger);
  const after = validateRepository(temporary, expectedSha, stagedGit, sourceDependencies);
  invariant(checked.inventorySha256 === after.inventorySha256, 'detached source inventory changed during hardening');
  return after;
}

function parsePublicKey(bytes, label) {
  const fields = bytes.toString('utf8').trim().split(/\s+/);
  invariant(fields.length >= 2 && fields[0] === 'ssh-ed25519' && /^[A-Za-z0-9+/]+={0,2}$/.test(fields[1]),
    `${label} public key is invalid`);
  return `${fields[0]} ${fields[1]}`;
}

function allowedSignerLine(item) {
  invariant(item.namespaces.every((namespace) => /^[a-z0-9][a-z0-9-]{2,127}$/.test(namespace)),
    `${item.identity} namespace is invalid`);
  return `${item.identity} namespaces="${item.namespaces.join(',')}" ${item.publicKey}`;
}

function generateKeys(trust, trustedSshKeygen, trustedUid, dependencies) {
  const values = [];
  for (const spec of KEY_SPECS) {
    const privatePath = path.join(trust.temporary, spec.name);
    runExact(trustedSshKeygen, ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', privatePath],
      { label: `${spec.identity} key generation` }, dependencies);
    fs.chmodSync(privatePath, 0o600);
    fs.chmodSync(`${privatePath}.pub`, 0o644);
    trust.ledger.capture(privatePath);
    trust.ledger.capture(`${privatePath}.pub`);
    const privateBinding = bindRegularFile(privatePath, {
      label: `${spec.identity} private key`, trustedUid, exactMode: 0o600, maxBytes: 64 * 1024,
    });
    const publicBinding = bindRegularFile(`${privatePath}.pub`, {
      label: `${spec.identity} public key`, trustedUid, exactMode: 0o644, maxBytes: 64 * 1024,
    });
    values.push(Object.freeze({
      ...spec, privatePath, privateSha256: privateBinding.sha256,
      publicPath: `${privatePath}.pub`, publicSha256: publicBinding.sha256,
      publicKey: parsePublicKey(publicBinding.bytes, spec.identity),
    }));
  }
  const allowedBytes = Buffer.from(`${values.map(allowedSignerLine).join('\n')}\n`, 'utf8');
  const allowed = writeExclusiveFile(path.join(trust.temporary, 'allowed_signers'), allowedBytes, 0o644,
    trustedUid, trust.ledger);
  return Object.freeze({ values: Object.freeze(values), allowed });
}

function prepareInstallation(options, preflightValue, dependencies = {}) {
  const trustedUid = dependencies.outputUid ?? (dependencies.requiredUid ?? 0);
  const destinations = Object.freeze({ ...DEFAULT_DESTINATIONS, ...(dependencies.destinations || {}) });
  validateDestinations(destinations, dependencies);
  invariant(Object.values(destinations).every((destination) => options.handoffManifest !== destination
    && !options.handoffManifest.startsWith(`${destination}${path.sep}`)),
  'source handoff manifest overlaps an installation destination');
  for (const destination of Object.values(destinations)) {
    canonicalAbsolute(destination, 'installation destination');
    invariant(!fs.existsSync(destination), `destination already exists: ${destination}`);
  }
  invariant(!fs.existsSync(journalPath(dependencies)), 'publication journal already exists');
  const transactionId = crypto.randomBytes(16).toString('hex');
  const descriptors = Object.freeze([
    Object.freeze({ role: 'bin', destination: destinations.binRoot }),
    Object.freeze({ role: 'source', destination: destinations.sourceRoot }),
    Object.freeze({ role: 'rollbackSource', destination: destinations.rollbackSourceRoot }),
    Object.freeze({ role: 'engine', destination: destinations.engineRoot }),
    Object.freeze({ role: 'trust', destination: destinations.trustRoot }),
  ].map((item) => Object.freeze({
    ...item,
    temporary: path.join(path.dirname(item.destination),
      `.${path.basename(item.destination)}.unpublished-${transactionId}-${item.role}`),
  })));
  const journalValue = {
    schemaVersion: 1,
    scope: PUBLICATION_SCOPE,
    transactionId,
    expectedSha: options.expectedSha,
    rollbackSha: options.rollbackSha,
    destinations,
    phase: 'preparing',
    publishedRoles: [],
    rollbackRoles: [],
    removingRole: null,
    entries: descriptors.map((item) => ({ ...item, binding: null })),
  };
  let groups = {};
  let journalWritten = false;
  try {
    writeJournal(journalValue, trustedUid, dependencies, true);
    journalWritten = true;
    for (const descriptor of descriptors) {
      const group = unpublishedDirectory(descriptor.destination, trustedUid, transactionId, descriptor.role);
      groups[descriptor.role] = group;
      journalValue.entries.find((entry) => entry.role === descriptor.role).binding = treeBinding(
        group.temporary, trustedUid);
      writeJournal(journalValue, trustedUid, dependencies);
    }
    groups = Object.freeze(groups);
    if (dependencies.hooks?.afterPreparingJournal) dependencies.hooks.afterPreparingJournal(groups);
    const copier = dependencies.copyBinding || copyBinding;
    const binaryManifest = {};
    for (const item of preflightValue.specs) {
      const destination = path.join(groups.bin.temporary, item.destinationName);
      let copied = copier(item.binding, destination, item.role === 'sshKeygen' ? 0o755 : 0o555,
        trustedUid, groups.bin.ledger);
      if (item.role === 'sshKeygen') {
        const beforeCodesign = metadata(fs.lstatSync(preflightValue.codesign.path));
        invariant(sameMetadata(preflightValue.codesign.stat, beforeCodesign),
          'macOS ad-hoc signing tool changed before use');
        runExact(preflightValue.codesign.path, ['--force', '--sign', '-', destination],
          { label: 'installed ssh-keygen ad-hoc signing' }, dependencies);
        fs.chmodSync(destination, 0o555);
        copied = bindRegularFile(destination, {
          label: 'installed ssh-keygen', trustedUid, exactMode: 0o555,
          executable: true, expectedSha256: item.installedSha256, maxBytes: MAX_BINARY_BYTES,
        });
        groups.bin.ledger.capture(destination);
        invariant(sameMetadata(preflightValue.codesign.stat, metadata(fs.lstatSync(preflightValue.codesign.path))),
          'macOS ad-hoc signing tool changed during use');
      } else {
        invariant(!item.installedSha256 || item.installedSha256 === copied.sha256,
          `installed ${item.role} digest contract differs`);
      }
      writeExclusiveFile(`${destination}.sha256`, Buffer.from(`${copied.sha256}\n`, 'ascii'), 0o444,
        trustedUid, groups.bin.ledger);
      binaryManifest[item.role] = {
        path: path.join(destinations.binRoot, item.destinationName), sha256: copied.sha256, mode: '0555',
      };
    }
    const stagedGit = path.join(groups.bin.temporary,
      preflightValue.specs.find((item) => item.role === 'git').destinationName);
    const trustedSshKeygen = path.join(groups.bin.temporary,
      preflightValue.specs.find((item) => item.role === 'sshKeygen').destinationName);
    const rootBundles = preflightValue.handoff.artifacts.map((artifact) => {
      const destination = path.join(groups.engine.temporary, `.${artifact.role}.bundle`);
      const copied = copyBinding(artifact.binding, destination, 0o600, trustedUid);
      return Object.freeze({ ...copied, role: artifact.role, ref: artifact.ref,
        commit: artifact.sha, tree: artifact.tree });
    });
    const candidateBundle = rootBundles.find((item) => item.role === 'candidate');
    const rollbackBundle = rootBundles.find((item) => item.role === 'rollback');
    const source = cloneSourceFromBundle(candidateBundle, groups.source.temporary, options.expectedSha,
      candidateBundle.tree, candidateBundle.ref, stagedGit, trustedUid, dependencies, groups.source.ledger);
    const rollbackSource = cloneSourceFromBundle(rollbackBundle, groups.rollbackSource.temporary,
      options.rollbackSha, rollbackBundle.tree, rollbackBundle.ref,
      stagedGit, trustedUid, dependencies, groups.rollbackSource.ledger);
    for (const bundle of rootBundles) {
      const current = bindRegularFile(bundle.path, {
        label: `root-owned ${bundle.role} source bundle`, trustedUid, exactMode: 0o600,
        expectedSha256: bundle.sha256, maxBytes: MAX_SOURCE_BUNDLE_BYTES,
      });
      invariant(current.stat.size === preflightValue.handoff.artifacts
        .find((item) => item.role === bundle.role).size,
      `root-owned ${bundle.role} source bundle size differs`);
      fs.unlinkSync(bundle.path);
    }
    fsyncDirectory(groups.engine.temporary);
    const engineBindings = deriveEngineAllowlist(groups.source.temporary, { sourceOwnerUid: trustedUid });
    const engineManifest = {};
    for (const item of engineBindings) {
      ensureParentWithin(groups.engine.temporary, item.relative, trustedUid, groups.engine.ledger);
      const mode = item.relative.endsWith('.sh')
        || (item.relative.startsWith('staging-adapters/') && item.relative.endsWith('.cjs')) ? 0o555 : 0o444;
      const destination = path.join(groups.engine.temporary, item.relative);
      const copied = copier(item.binding, destination, mode, trustedUid, groups.engine.ledger);
      engineManifest[item.relative] = { sha256: copied.sha256, mode: mode === 0o555 ? '0555' : '0444' };
    }
    const keys = generateKeys(groups.trust, trustedSshKeygen, trustedUid, dependencies);
    if (dependencies.hooks?.afterSensitivePreparation) {
      dependencies.hooks.afterSensitivePreparation(groups);
    }
    const manifest = {
      schemaVersion: 1,
      scope: INSTALL_SCOPE,
      expectedSha: options.expectedSha,
      rollbackSha: options.rollbackSha,
      destinations,
      source: { head: source.head, trackedInventorySha256: source.inventorySha256 },
      rollbackSource: {
        head: rollbackSource.head, trackedInventorySha256: rollbackSource.inventorySha256,
      },
      binaries: binaryManifest,
      engineFiles: engineManifest,
      trust: {
        allowedSignersPath: path.join(destinations.trustRoot, 'allowed_signers'),
        allowedSignersSha256: keys.allowed.sha256,
        keys: keys.values.map((item) => ({
          name: item.name, identity: item.identity, namespaces: item.namespaces,
          privateSha256: item.privateSha256, publicSha256: item.publicSha256,
        })),
      },
    };
    const manifestBytes = canonicalBytes(manifest);
    writeExclusiveFile(path.join(groups.engine.temporary, 'host-installation.json'), manifestBytes, 0o444,
      trustedUid, groups.engine.ledger);
    writeExclusiveFile(path.join(groups.trust.temporary, 'host-installation.json'), manifestBytes, 0o444,
      trustedUid, groups.trust.ledger);
    for (const group of Object.values(groups)) {
      group.ledger.scan();
      fsyncDirectory(group.temporary);
    }
    if (dependencies.hooks?.beforePublish) dependencies.hooks.beforePublish(groups);
    for (const destination of Object.values(destinations)) invariant(!fs.existsSync(destination), `destination appeared before publish: ${destination}`);
    journalValue.phase = 'prepared';
    for (const group of Object.values(groups)) {
      journalValue.entries.find((entry) => entry.role === group.role).binding = treeBinding(
        group.temporary, trustedUid);
    }
    writeJournal(journalValue, trustedUid, dependencies);
    return Object.freeze({ groups, manifest, manifestBytes, journalValue });
  } catch (error) {
    if (journalWritten) {
      try { rollbackPublication(options.expectedSha, options.rollbackSha, dependencies); }
      catch { /* fail closed: preserve the journal and ambiguous evidence */ }
    } else {
      for (const group of Object.values(groups)) {
        try { group.ledger.cleanupUnpublished(); } catch { /* fail closed: preserve ambiguous unpublished evidence */ }
      }
    }
    throw error;
  }
}

function publishInstallation(prepared, dependencies = {}) {
  const order = ['bin', 'source', 'rollbackSource', 'engine', 'trust'];
  const trustedUid = dependencies.outputUid ?? (dependencies.requiredUid ?? 0);
  for (const role of order) {
    const group = prepared.groups[role];
    invariant(!fs.existsSync(group.destination), `destination appeared before publish: ${group.destination}`);
  }
  for (const role of order) {
    const group = prepared.groups[role];
    const rename = dependencies.renameSync || fs.renameSync;
    rename(group.temporary, group.destination);
    fsyncDirectory(path.dirname(group.destination));
    prepared.journalValue.phase = 'publishing';
    prepared.journalValue.publishedRoles.push(role);
    writeJournal(prepared.journalValue, trustedUid, dependencies);
    if (dependencies.hooks?.afterPublishRename) dependencies.hooks.afterPublishRename(role);
  }
}

function validateJournalForRecovery(value, expectedSha, rollbackSha, dependencies = {}) {
  invariant(value.expectedSha === expectedSha && value.rollbackSha === rollbackSha,
    'publication journal SHA identity differs');
  const trustedUid = dependencies.outputUid ?? (dependencies.requiredUid ?? 0);
  const destinations = Object.freeze({ ...DEFAULT_DESTINATIONS, ...(dependencies.destinations || {}) });
  validateDestinations(destinations, dependencies);
  invariant(canonicalBytes(value.destinations).equals(canonicalBytes(destinations)),
    'publication journal destinations differ');
  const roles = ['bin', 'source', 'rollbackSource', 'engine', 'trust'];
  invariant(Array.isArray(value.entries) && value.entries.length === roles.length
    && value.entries.map((entry) => entry.role).join('\0') === roles.join('\0'),
  'publication journal role inventory differs');
  invariant(['preparing', 'prepared', 'publishing', 'rollback'].includes(value.phase)
    && Array.isArray(value.publishedRoles) && Array.isArray(value.rollbackRoles)
    && (value.removingRole === null || roles.includes(value.removingRole)),
  'publication journal recovery state is invalid');
  for (const collection of [value.publishedRoles, value.rollbackRoles]) {
    invariant(new Set(collection).size === collection.length && collection.every((role) => roles.includes(role)),
      'publication journal recovery role set is invalid');
  }
  const destinationByRole = {
    bin: destinations.binRoot,
    source: destinations.sourceRoot,
    rollbackSource: destinations.rollbackSourceRoot,
    engine: destinations.engineRoot,
    trust: destinations.trustRoot,
  };
  for (const entry of value.entries) {
    const destination = destinationByRole[entry.role];
    const temporary = path.join(path.dirname(destination),
      `.${path.basename(destination)}.unpublished-${value.transactionId}-${entry.role}`);
    invariant(entry.destination === destination && entry.temporary === temporary,
      'publication journal path binding differs');
    canonicalAbsolute(entry.destination, 'journal destination');
    canonicalAbsolute(entry.temporary, 'journal temporary');
    invariant((value.phase === 'preparing' && entry.binding === null)
      || entry.binding?.root?.uid === trustedUid,
    'publication journal owner binding differs');
  }
  return Object.freeze({ roles, destinations, trustedUid });
}

function rollbackPublication(expectedSha, rollbackSha, dependencies = {}) {
  invariant(SHA40.test(expectedSha) && SHA40.test(rollbackSha),
    'publication rollback requires exact candidate and rollback SHAs');
  const loaded = loadJournal(dependencies);
  if (!loaded) return false;
  const { value } = loaded;
  const context = validateJournalForRecovery(value, expectedSha, rollbackSha, dependencies);
  const removed = new Set(value.rollbackRoles);
  if (value.phase === 'preparing') {
    invariant(value.publishedRoles.length === 0 && value.removingRole === null,
      'preparing journal contains publication or removal state');
    for (const entry of value.entries) {
      invariant(!pathExists(entry.destination),
        `preparing recovery found a published destination for ${entry.role}`);
      if (!pathExists(entry.temporary)) {
        removed.add(entry.role);
        continue;
      }
      const rootStat = fs.lstatSync(entry.temporary);
      invariant(rootStat.isDirectory() && !rootStat.isSymbolicLink()
        && rootStat.uid === context.trustedUid && [0o700, 0o555].includes(modeBits(rootStat)),
      `preparing recovery found an unsafe unpublished root for ${entry.role}`);
      if (entry.binding !== null) {
        invariant(rootStat.dev === entry.binding.root.dev && rootStat.ino === entry.binding.root.ino
          && rootStat.uid === entry.binding.root.uid && rootStat.gid === entry.binding.root.gid,
        `preparing recovery root inode differs for ${entry.role}`);
      }
      entry.binding = treeBinding(entry.temporary, context.trustedUid);
    }
    value.phase = 'rollback';
    value.rollbackRoles = [...removed];
    writeJournal(value, context.trustedUid, dependencies);
  }
  const locations = new Map();
  for (const entry of value.entries) {
    const temporaryExists = pathExists(entry.temporary);
    const destinationExists = pathExists(entry.destination);
    invariant(!(temporaryExists && destinationExists),
      `publication recovery found two trees for ${entry.role}`);
    if (!temporaryExists && !destinationExists) {
      invariant(removed.has(entry.role) || value.removingRole === entry.role,
        `publication recovery lost the bound tree for ${entry.role}`);
      locations.set(entry.role, null);
      continue;
    }
    const current = destinationExists ? entry.destination : entry.temporary;
    const partial = value.removingRole === entry.role;
    if (partial) assertRemainingTreeBinding(current, entry.binding, context.trustedUid);
    else assertTreeBinding(current, entry.binding, context.trustedUid);
    locations.set(entry.role, { current, partial });
  }
  const interruptedRole = value.removingRole;
  value.phase = 'rollback';
  writeJournal(value, context.trustedUid, dependencies);
  const reverse = [...value.entries].reverse();
  const ordered = interruptedRole === null ? reverse : [
    value.entries.find((entry) => entry.role === interruptedRole),
    ...reverse.filter((entry) => entry.role !== interruptedRole),
  ];
  for (const entry of ordered) {
    if (removed.has(entry.role)) continue;
    value.removingRole = entry.role;
    writeJournal(value, context.trustedUid, dependencies);
    const location = locations.get(entry.role);
    if (location !== null) {
      removeBoundTree(location.current, entry.binding, context.trustedUid, location.partial, dependencies);
    }
    removed.add(entry.role);
    value.rollbackRoles = [...removed];
    value.removingRole = null;
    writeJournal(value, context.trustedUid, dependencies);
  }
  deleteJournal(dependencies);
  return true;
}

function recoverPublication(expectedSha, rollbackSha, dependencies = {}) {
  return rollbackPublication(expectedSha, rollbackSha, dependencies);
}

function loadManifest(file, trustedUid) {
  const binding = bindRegularFile(file, {
    label: 'host installation manifest', trustedUid, exactMode: 0o444, maxBytes: 4 * 1024 * 1024,
  });
  let value;
  try { value = JSON.parse(binding.bytes.toString('utf8')); }
  catch { throw new InstallerError('host installation manifest JSON is invalid'); }
  invariant(binding.bytes.equals(canonicalBytes(value)), 'host installation manifest is not canonical');
  invariant(value && value.schemaVersion === 1 && value.scope === INSTALL_SCOPE && SHA40.test(value.expectedSha)
    && SHA40.test(value.rollbackSha),
    'host installation manifest schema is invalid');
  return Object.freeze({ binding, value });
}

function fileInventory(root, trustedUid) {
  const files = [];
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.pop();
    const directoryStat = fs.lstatSync(directory);
    invariant(directoryStat.isDirectory() && !directoryStat.isSymbolicLink()
      && directoryStat.uid === trustedUid && (modeBits(directoryStat) & 0o022) === 0,
    'installed tree directory identity is unsafe');
    for (const name of fs.readdirSync(directory)) {
      const absolute = path.join(directory, name);
      const stat = fs.lstatSync(absolute);
      invariant(stat.uid === trustedUid && !stat.isSymbolicLink(), 'installed tree entry owner or type is unsafe');
      if (stat.isDirectory()) pending.push(absolute);
      else {
        invariant(stat.isFile() && stat.nlink === 1, 'installed tree contains a non-regular or hardlinked entry');
        files.push(path.relative(root, absolute).split(path.sep).join('/'));
      }
    }
  }
  return Object.freeze(files.sort());
}

function verifyInstallation(expectedSha, rollbackSha, dependencies = {}) {
  invariant(SHA40.test(expectedSha), 'expected SHA must be lowercase full 40-hex');
  invariant(SHA40.test(rollbackSha), 'rollback SHA must be lowercase full 40-hex');
  const trustedUid = dependencies.outputUid ?? (dependencies.requiredUid ?? 0);
  const destinations = Object.freeze({ ...DEFAULT_DESTINATIONS, ...(dependencies.destinations || {}) });
  validateDestinations(destinations, dependencies);
  const engineManifest = loadManifest(path.join(destinations.engineRoot, 'host-installation.json'), trustedUid);
  const trustManifest = loadManifest(path.join(destinations.trustRoot, 'host-installation.json'), trustedUid);
  invariant(engineManifest.binding.bytes.equals(trustManifest.binding.bytes), 'installation manifest copies differ');
  const manifest = engineManifest.value;
  invariant(manifest.expectedSha === expectedSha && manifest.rollbackSha === rollbackSha
    && canonicalBytes(manifest.destinations).equals(canonicalBytes(destinations)),
  'installation manifest destination or source identity differs');
  invariant(manifest.engineFiles && Object.keys(manifest.engineFiles).join('\0') === ENGINE_ALLOWLIST.join('\0'),
    'installed engine manifest inventory differs');
  const binarySpecsValue = dependencies.binarySpecs || DEFAULT_BINARY_SPECS;
  invariant(Object.keys(manifest.binaries).join('\0') === Object.keys(binarySpecsValue).join('\0'),
    'installed binary role inventory differs');
  for (const [role, item] of Object.entries(manifest.binaries)) {
    const spec = binarySpecsValue[role];
    invariant(item.path === path.join(destinations.binRoot, spec.destinationName)
      && item.sha256 === (spec.installedSha256 || spec.sha256) && item.mode === '0555',
    `installed ${role} manifest is invalid`);
    bindRegularFile(item.path, {
      label: `installed ${role}`, trustedUid, exactMode: 0o555, executable: true,
      expectedSha256: item.sha256, maxBytes: MAX_BINARY_BYTES,
    });
    const digest = bindRegularFile(`${item.path}.sha256`, {
      label: `installed ${role} digest`, trustedUid, exactMode: 0o444, maxBytes: 128,
    });
    invariant(digest.bytes.equals(Buffer.from(`${item.sha256}\n`, 'ascii')), `installed ${role} digest file differs`);
  }
  for (const [relative, item] of Object.entries(manifest.engineFiles)) {
    normalizeEngineRelative(relative, 'installed engine relative path');
    invariant(item && SHA256.test(item.sha256) && ['0444', '0555'].includes(item.mode),
      `installed engine manifest is invalid for ${relative}`);
    bindRegularFile(path.join(destinations.engineRoot, relative), {
      label: `installed engine ${relative}`, trustedUid, exactMode: Number.parseInt(item.mode, 8),
      executable: item.mode === '0555', expectedSha256: item.sha256, maxBytes: MAX_ENGINE_FILE_BYTES,
    });
  }
  const expectedEngineFiles = [...Object.keys(manifest.engineFiles), 'host-installation.json'].sort();
  invariant(canonicalBytes(fileInventory(destinations.engineRoot, trustedUid))
    .equals(canonicalBytes(expectedEngineFiles)), 'installed engine tree contains an undeclared file');
  const expectedBinFiles = Object.values(binarySpecsValue)
    .flatMap((spec) => [spec.destinationName, `${spec.destinationName}.sha256`]).sort();
  invariant(canonicalBytes(fileInventory(destinations.binRoot, trustedUid))
    .equals(canonicalBytes(expectedBinFiles)), 'installed binary tree contains an undeclared file');
  const gitPath = manifest.binaries.git.path;
  const source = validateRepository(destinations.sourceRoot, expectedSha, gitPath, {
    ...dependencies, sourceOwnerUid: trustedUid,
  });
  invariant(source.inventorySha256 === manifest.source.trackedInventorySha256, 'installed source inventory differs');
  const rollbackSource = validateRepository(destinations.rollbackSourceRoot, rollbackSha, gitPath, {
    ...dependencies, sourceOwnerUid: trustedUid,
  });
  invariant(rollbackSource.inventorySha256 === manifest.rollbackSource.trackedInventorySha256,
    'installed rollback source inventory differs');
  const allowed = bindRegularFile(manifest.trust.allowedSignersPath, {
    label: 'installed allowed signers', trustedUid, exactMode: 0o644,
    expectedSha256: manifest.trust.allowedSignersSha256, maxBytes: 64 * 1024,
  });
  invariant(manifest.trust.allowedSignersPath === path.join(destinations.trustRoot, 'allowed_signers'),
    'installed allowed-signers path differs');
  const lines = allowed.bytes.toString('utf8').trim().split('\n');
  invariant(lines.length === KEY_SPECS.length, 'installed allowed-signers identity count differs');
  invariant(Array.isArray(manifest.trust.keys) && manifest.trust.keys.length === KEY_SPECS.length,
    'installed signing-key inventory differs');
  for (let index = 0; index < KEY_SPECS.length; index += 1) {
    const spec = KEY_SPECS[index];
    const item = manifest.trust.keys[index];
    invariant(item.name === spec.name && item.identity === spec.identity
      && canonicalBytes(item.namespaces).equals(canonicalBytes(spec.namespaces)),
    `installed signing identity differs for ${spec.name}`);
    const privateBinding = bindRegularFile(path.join(destinations.trustRoot, spec.name), {
      label: `${spec.identity} private key`, trustedUid, exactMode: 0o600,
      expectedSha256: item.privateSha256, maxBytes: 64 * 1024,
    });
    const publicBinding = bindRegularFile(`${privateBinding.path}.pub`, {
      label: `${spec.identity} public key`, trustedUid, exactMode: 0o644,
      expectedSha256: item.publicSha256, maxBytes: 64 * 1024,
    });
    const publicKey = parsePublicKey(publicBinding.bytes, spec.identity);
    invariant(lines[index] === allowedSignerLine({ ...spec, publicKey }),
      `installed allowed-signers entry differs for ${spec.identity}`);
    const derived = runExact((dependencies.binarySpecs || DEFAULT_BINARY_SPECS).sshKeygen.fixedSource,
      ['-y', '-f', privateBinding.path], { label: `${spec.identity} public-key derivation` }, dependencies);
    invariant(parsePublicKey(Buffer.from(derived.stdout, 'utf8'), `${spec.identity} derived public key`) === publicKey,
      `installed private/public key pair differs for ${spec.identity}`);
  }
  return Object.freeze({ manifest, source, rollbackSource });
}

function applyInstallation(options, dependencies = {}) {
  const requiredUid = dependencies.requiredUid ?? 0;
  const getuid = dependencies.getuid || (() => process.geteuid());
  invariant(getuid() === requiredUid && requiredUid === 0,
    'apply requires effective uid 0');
  invariant(!Object.hasOwn(options, 'repo') && typeof options.handoffManifest === 'string',
    'root apply forbids a repository source and requires a source handoff manifest');
  invariant(!process.env.NODE_OPTIONS && !process.env.NODE_PATH && !process.env.NPM_CONFIG_NODE_OPTIONS,
    'caller Node preload environment is forbidden');
  recoverPublication(options.expectedSha, options.rollbackSha, dependencies);
  const preflightValue = preflight(options, dependencies);
  const prepared = prepareInstallation(options, preflightValue, dependencies);
  try {
    publishInstallation(prepared, dependencies);
    const result = verifyInstallation(options.expectedSha, options.rollbackSha, dependencies);
    deleteJournal(dependencies);
    return result;
  } catch (error) {
    try { rollbackPublication(options.expectedSha, options.rollbackSha, dependencies); }
    catch (rollbackError) {
      throw new InstallerError(`${safeMessage(error)}; publication rollback failed closed: ${safeMessage(rollbackError)}`);
    }
    throw error;
  }
}

function parseArguments(argv) {
  invariant(Array.isArray(argv) && argv.length > 0, 'installer mode is required');
  const mode = argv[0];
  if (mode === 'verify') {
    invariant(argv.length === 5 && argv[1] === '--expected-sha' && SHA40.test(argv[2])
      && argv[3] === '--rollback-sha' && SHA40.test(argv[4]),
    'verify requires exact argv: verify --expected-sha <40hex> --rollback-sha <40hex>');
    return Object.freeze({ mode, values: Object.freeze({ expectedSha: argv[2], rollbackSha: argv[4] }) });
  }
  invariant(['export', 'plan', 'apply'].includes(mode),
    'installer mode must be export, plan, apply or verify');
  const names = mode === 'export'
    ? ['--repo', '--expected-sha', '--rollback-sha', '--handoff-dir']
    : ['--handoff-manifest', '--expected-sha', '--rollback-sha',
      '--node-source', '--docker-source', '--cloudflared-source'];
  invariant(argv.length === 1 + (names.length * 2), `${mode} requires the exact fixed argument vector`);
  const values = {};
  for (let index = 0; index < names.length; index += 1) {
    invariant(argv[1 + (index * 2)] === names[index], `${mode} requires the exact fixed argument vector`);
    values[names[index].slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = argv[2 + (index * 2)];
  }
  if (mode === 'export') {
    canonicalAbsolute(values.repo, 'repository');
    canonicalAbsolute(values.handoffDir, 'source handoff directory');
  } else canonicalAbsolute(values.handoffManifest, 'source handoff manifest');
  invariant(SHA40.test(values.expectedSha), 'expected SHA must be lowercase full 40-hex');
  invariant(SHA40.test(values.rollbackSha), 'rollback SHA must be lowercase full 40-hex');
  if (mode !== 'export') {
    for (const role of ['nodeSource', 'dockerSource', 'cloudflaredSource']) canonicalAbsolute(values[role], role);
  }
  return Object.freeze({ mode, values: Object.freeze(values) });
}

function safeMessage(error) {
  return String(error?.message || 'operation failed').replace(/[\r\n]/g, ' ').slice(0, 512);
}

function main(argv = process.argv.slice(2), dependencies = {}) {
  try {
    const parsed = parseArguments(argv);
    let result;
    if (parsed.mode === 'export') result = exportSourceHandoff(parsed.values, dependencies);
    else if (parsed.mode === 'plan') result = installationPlan(parsed.values, dependencies);
    else if (parsed.mode === 'apply') result = applyInstallation(parsed.values, dependencies);
    else result = verifyInstallation(parsed.values.expectedSha, parsed.values.rollbackSha, dependencies);
    if (parsed.mode === 'plan') process.stdout.write(canonicalBytes(result));
    else process.stdout.write(`NERYTH_STAGING_HOST_INSTALLER_OK: ${parsed.mode}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`NERYTH_STAGING_HOST_INSTALLER_FAILED: ${safeMessage(error)}\n`);
    return 1;
  }
}

if (require.main === module) process.exitCode = main();

module.exports = {
  CODESIGN_SPEC,
  CLEAN_ENV,
  DEFAULT_BINARY_SPECS,
  DEFAULT_DESTINATIONS,
  DEFAULT_JOURNAL_PATH,
  ENGINE_ALLOWLIST,
  HANDOFF_SCOPE,
  INSTALL_SCOPE,
  InstallerError,
  KEY_SPECS,
  REQUIRED_ENGINE_SEEDS,
  applyInstallation,
  bindRegularFile,
  canonicalBytes,
  copyBinding,
  deriveEngineAllowlist,
  exportSourceHandoff,
  installationPlan,
  main,
  parseArguments,
  preflight,
  prepareInstallation,
  publishInstallation,
  recoverPublication,
  repositorySourceOwnerUid,
  rollbackPublication,
  runExact,
  sha256,
  validateRepository,
  verifyInstallation,
};
