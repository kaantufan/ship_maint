#!/opt/neryth/bin/node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const INSTALL_PRINCIPAL = 'neryth-owner-runtime-attestation-installer-v1';
const INSTALL_NAMESPACE = 'neryth-owner-runtime-attestation-install';
const VISUDO = '/usr/sbin/visudo';
const SUDO = '/usr/bin/sudo';
const BOOTSTRAP_ARTIFACT_MAX_BYTES = Object.freeze({
  publicLauncher: 32 * 1024 * 1024,
  internalLauncher: 32 * 1024 * 1024,
  producer: 32 * 1024 * 1024,
  adminSigner: 32 * 1024 * 1024,
  // The pinned owner-Mac bootstrap Node binary is 85,891,376 bytes; retain bounded headroom.
  node: 96 * 1024 * 1024,
  git: 32 * 1024 * 1024,
  sshKeygen: 32 * 1024 * 1024,
  gpg: 32 * 1024 * 1024,
  createdb: 32 * 1024 * 1024,
  pgRestore: 32 * 1024 * 1024,
  psql: 32 * 1024 * 1024,
  dropdb: 32 * 1024 * 1024,
  installTrust: 128 * 1024,
  sudoers: 32 * 1024 * 1024,
  installSignature: 128 * 1024,
  installReceipt: 1024 * 1024,
  installJournal: 1024 * 1024,
});
const LAYOUT = Object.freeze({
  publicLauncher: '/opt/neryth/bin/neryth-owner-runtime-attestations',
  internalLauncher: '/opt/neryth/libexec/launch-owner-runtime-attestations.cjs',
  producer: '/opt/neryth/libexec/produce-owner-runtime-attestations.cjs',
  adminSigner: '/opt/neryth/libexec/owner-mac-sign-admin-control-plane-request.cjs',
  node: '/opt/neryth/bin/node',
  git: '/opt/neryth/bin/git',
  gpg: '/opt/neryth/bin/gpg',
  createdb: '/opt/neryth/bin/createdb',
  pgRestore: '/opt/neryth/bin/pg_restore',
  psql: '/opt/neryth/bin/psql',
  dropdb: '/opt/neryth/bin/dropdb',
  sshKeygen: '/usr/bin/ssh-keygen',
  installReceipt: '/opt/neryth/etc/owner-runtime-attestation-install.json',
  installSignature: '/opt/neryth/etc/owner-runtime-attestation-install.json.sig',
  installTrust: '/opt/neryth/etc/owner-runtime-attestation-install.allowed_signers',
  installJournal: '/opt/neryth/etc/owner-runtime-attestation-install.journal',
  cleanMacArtifact: '/opt/neryth/etc/clean-mac-owner-authority.json',
  cleanMacSignature: '/opt/neryth/etc/clean-mac-owner-authority.json.sig',
  cleanMacJournal: '/opt/neryth/etc/clean-mac-owner-authority.journal',
  cleanMacWorkRoot: '/opt/neryth/var/clean-mac-integration',
  cleanMacRuntimeObservation: '/opt/neryth/var/clean-mac-integration/runtime-acceptance.json',
  cleanMacCandidateReceipt: '/opt/neryth/var/clean-mac-integration/candidate-receipt.json',
  cleanMacDirtySource: '/opt/neryth/var/clean-mac-integration/dirty-checkout',
  cleanMacRuntimeSigningKey: '/Users/kaantufan/.ssh/neryth-runtime-acceptance',
  cleanMacCandidateSigningKey: '/Users/kaantufan/.ssh/neryth-release-evidence',
  // macOS exposes /etc as a symlink to /private/etc. Use the canonical path so
  // ancestor validation never has to trust a symlink before root installation.
  sudoers: '/private/etc/sudoers.d/neryth-owner-runtime-attestations',
});
const REQUIRED_ARTIFACTS = Object.freeze([
  Object.freeze({ kind: 'publicLauncher', path: LAYOUT.publicLauncher,
    sourcePath: 'scripts/launch-owner-runtime-attestations.sh', mode: 0o500, install: true }),
  Object.freeze({ kind: 'internalLauncher', path: LAYOUT.internalLauncher,
    sourcePath: 'scripts/launch-owner-runtime-attestations.cjs', mode: 0o400, install: true }),
  Object.freeze({ kind: 'producer', path: LAYOUT.producer,
    sourcePath: 'scripts/produce-owner-runtime-attestations.cjs', mode: 0o400, install: true }),
  Object.freeze({ kind: 'adminSigner', path: LAYOUT.adminSigner,
    sourcePath: 'scripts/owner-mac-sign-admin-control-plane-request.cjs', mode: 0o400, install: true }),
  // Node is executable by the exact dropped owner uid/gid; root owns and attests the bytes.
  Object.freeze({ kind: 'node', path: LAYOUT.node, sourcePath: null, mode: 0o555, install: true }),
  Object.freeze({ kind: 'git', path: LAYOUT.git, sourcePath: null, mode: 0o555, install: true }),
  Object.freeze({ kind: 'gpg', path: LAYOUT.gpg, sourcePath: null, mode: 0o555, install: true }),
  Object.freeze({ kind: 'createdb', path: LAYOUT.createdb, sourcePath: null, mode: 0o555, install: true }),
  Object.freeze({ kind: 'pgRestore', path: LAYOUT.pgRestore, sourcePath: null, mode: 0o555, install: true }),
  Object.freeze({ kind: 'psql', path: LAYOUT.psql, sourcePath: null, mode: 0o555, install: true }),
  Object.freeze({ kind: 'dropdb', path: LAYOUT.dropdb, sourcePath: null, mode: 0o555, install: true }),
  // Apple's SIP-protected system binary is receipt-bound but is never installed or chmodded.
  Object.freeze({ kind: 'sshKeygen', path: LAYOUT.sshKeygen,
    sourcePath: null, mode: 0o755, install: false }),
  Object.freeze({ kind: 'installTrust', path: LAYOUT.installTrust,
    sourcePath: null, mode: 0o400, install: true }),
  Object.freeze({ kind: 'sudoers', path: LAYOUT.sudoers,
    sourcePath: null, mode: 0o440, install: true }),
]);
const CHILD_BOOTSTRAP = `'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const filename = process.argv[1];
const authorityBytes = Buffer.from(process.argv[2] || '', 'base64');
const expectedDigest = process.argv[3];
const bytes = fs.readFileSync(3);
const adminSignerBytes = fs.readFileSync(4);
const digest = crypto.createHash('sha256').update(bytes).digest('hex');
const adminSignerDigest = crypto.createHash('sha256').update(adminSignerBytes).digest('hex');
if (!/^[a-f0-9]{64}$/.test(expectedDigest || '') || digest !== expectedDigest) {
  throw new Error('owner producer FD bytes changed across privilege boundary');
}
const authority = Object.freeze(JSON.parse(authorityBytes));
if (authority.producerSha256 !== digest || authority.adminSignerSha256 !== adminSignerDigest
  || filename !== '/opt/neryth/libexec/produce-owner-runtime-attestations.cjs') {
  throw new Error('owner producer child authority changed across privilege boundary');
}
const groups = process.getgroups();
if (process.getuid() !== authority.ownerUid || process.getgid() !== authority.ownerGid
  || groups.some((group) => group !== authority.ownerGid)) {
  throw new Error('owner producer child retained root or foreign group authority');
}
const adminSignerFilename = '/opt/neryth/libexec/owner-mac-sign-admin-control-plane-request.cjs';
const adminSigner = new Module(adminSignerFilename);
adminSigner.filename = adminSignerFilename;
adminSigner.paths = Module._nodeModulePaths(path.dirname(adminSignerFilename));
require.cache[adminSignerFilename] = adminSigner;
adminSigner._compile(adminSignerBytes.toString('utf8'), adminSignerFilename);
const loaded = new Module(filename);
loaded.filename = filename;
loaded.paths = Module._nodeModulePaths(path.dirname(filename));
loaded._compile(bytes.toString('utf8'), filename);
if (typeof loaded.exports.main !== 'function') throw new Error('owner producer main export is missing');
Promise.resolve(loaded.exports.main(process.argv.slice(4), authority)).catch((error) => {
  process.stderr.write('ERROR: ' + String(error.message).replace(/[\\r\\n]/g, ' ') + '\\n');
  process.exitCode = 1;
});`;
const CHILD_BOOTSTRAP_SIGNER = `'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const filename = process.argv[1];
const expectedDigest = process.argv[2];
const ownerUid = Number(process.argv[3]);
const ownerGid = Number(process.argv[4]);
const bytes = fs.readFileSync(3);
const digest = crypto.createHash('sha256').update(bytes).digest('hex');
if (filename !== '/opt/neryth/libexec/launch-owner-runtime-attestations.cjs'
  || !/^[a-f0-9]{64}$/.test(expectedDigest || '') || digest !== expectedDigest) {
  throw new Error('bootstrap signer installed authority FD changed across privilege boundary');
}
const groups = process.getgroups();
if (process.getuid() !== ownerUid || process.getgid() !== ownerGid
  || groups.some((group) => group !== ownerGid)) {
  throw new Error('bootstrap signer retained root or foreign group authority');
}
const loaded = new Module(filename);
loaded.filename = filename;
loaded.paths = Module._nodeModulePaths(path.dirname(filename));
loaded._compile(bytes.toString('utf8'), filename);
const argv = process.argv.slice(5);
let operation;
if (argv[0] === '--sign-install-receipt') {
  if (typeof loaded.exports.publishBootstrapInstallSignature !== 'function') {
    throw new Error('bootstrap signer export is missing');
  }
  operation = Promise.resolve(loaded.exports.publishBootstrapInstallSignature({
    ...loaded.exports.parseBootstrapReceiptSignArgv(argv), expectedUid: ownerUid,
  })).then((result) => {
    process.stdout.write('OWNER_BOOTSTRAP_INSTALL_SIGNATURE status=PASS sha256=' + result.signatureSha256 + '\\n');
  });
} else if (argv.length === 3 && argv[0] === '--sign-clean-mac-artifact'
  && argv[1] === '--signing-key' && path.isAbsolute(argv[2])) {
  operation = Promise.resolve(loaded.exports.signCleanMacAuthorityArtifactBytes({
    artifactBytes: fs.readFileSync(4), signingKey: argv[2], expectedUid: ownerUid,
  })).then((signature) => {
    process.stdout.write('OWNER_CLEAN_MAC_SIGNATURE_BASE64=' + signature.toString('base64') + '\\n');
  });
} else {
  throw new Error('bootstrap signer operation is invalid');
}
operation.catch((error) => {
  process.stderr.write('ERROR: ' + String(error.message).replace(/[\\r\\n]/g, ' ') + '\\n');
  process.exitCode = 1;
});`;

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function artifactMaxBytes(kind) {
  const maxBytes = BOOTSTRAP_ARTIFACT_MAX_BYTES[kind];
  invariant(Number.isSafeInteger(maxBytes) && maxBytes > 0,
    `owner artifact limit is absent: ${kind}`);
  return maxBytes;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function exactKeys(value, keys) {
  return isPlainObject(value) && Object.keys(value).join('\0') === keys.join('\0');
}

function canonicalBytes(value) {
  invariant(isPlainObject(value), 'owner install canonical root must be an object');
  return Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function ownerSudoersBytes(ownerUid, layout = LAYOUT) {
  invariant(Number.isSafeInteger(ownerUid) && ownerUid > 0,
    'owner sudoers UID is invalid');
  return Buffer.from(`# Installed by the signed Neryth owner runtime authority\n#${ownerUid} ALL=(root) NOPASSWD: NOSETENV: ${layout.publicLauncher} *\n`, 'utf8');
}

function assertAncestors(file, expectedUid) {
  let directory = path.dirname(file);
  for (;;) {
    const stat = fs.lstatSync(directory);
    invariant(stat.isDirectory() && !stat.isSymbolicLink()
      && fs.realpathSync(directory) === directory && [0, expectedUid].includes(stat.uid)
      && (stat.mode & 0o022) === 0,
    `owner launcher ancestor is unsafe: ${directory}`);
    if (directory === '/') break;
    directory = path.dirname(directory);
  }
}

function readAuthorityFile(file, mode, expectedUid, maxBytes = 8 * 1024 * 1024) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file,
    'owner launcher artifact path is noncanonical');
  assertAncestors(file, expectedUid);
  const before = fs.lstatSync(file);
  invariant(before.isFile() && !before.isSymbolicLink() && fs.realpathSync(file) === file
    && before.uid === expectedUid && before.nlink === 1 && (before.mode & 0o777) === mode
    && before.size > 0 && before.size <= maxBytes,
  `owner launcher artifact is unsafe: ${file}`);
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(descriptor);
    invariant(opened.dev === before.dev && opened.ino === before.ino && opened.uid === expectedUid
      && opened.nlink === 1 && opened.size === before.size && (opened.mode & 0o777) === mode,
    `owner launcher artifact raced while opening: ${file}`);
    const bytes = fs.readFileSync(descriptor);
    const after = fs.lstatSync(file);
    invariant(after.dev === opened.dev && after.ino === opened.ino && after.uid === expectedUid
      && after.nlink === 1 && after.size === opened.size && (after.mode & 0o777) === mode,
    `owner launcher artifact changed while reading: ${file}`);
    return bytes;
  } finally { fs.closeSync(descriptor); }
}

function fixedEnvironment(ownerUid, ownerGid) {
  return { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC',
    NERYTH_OWNER_UID: String(ownerUid), NERYTH_OWNER_GID: String(ownerGid) };
}

function assertLauncherEnvironment(env = process.env) {
  const keys = Object.keys(env).sort();
  // CoreFoundation injects this variable into otherwise empty macOS process
  // environments. It is not consumed by the launcher, but rejecting it makes
  // the fixed env-i contract impossible to execute on the owner Mac.
  const coreFoundationEncoding = env.__CF_USER_TEXT_ENCODING;
  const expected = ['HOME', 'LANG', 'LC_ALL', 'NERYTH_OWNER_GID', 'NERYTH_OWNER_UID', 'PATH', 'TZ',
    ...(coreFoundationEncoding === undefined ? [] : ['__CF_USER_TEXT_ENCODING'])];
  invariant(keys.join('\0') === expected.join('\0') && env.PATH === '/usr/bin:/bin'
    && env.HOME === '/var/empty' && env.LANG === 'C' && env.LC_ALL === 'C' && env.TZ === 'UTC'
    && /^[1-9][0-9]*$/.test(env.NERYTH_OWNER_UID || '')
    && /^[1-9][0-9]*$/.test(env.NERYTH_OWNER_GID || '')
    && (coreFoundationEncoding === undefined
      || /^0x[0-9A-F]+:(?:0x)?[0-9A-F]+:(?:0x)?[0-9A-F]+$/i.test(coreFoundationEncoding)),
  'owner launcher environment is not the fixed env-i contract');
  return { ownerUid: Number(env.NERYTH_OWNER_UID), ownerGid: Number(env.NERYTH_OWNER_GID) };
}

function assertBootstrapSshKeygen(layout = LAYOUT, expectedRootUid = 0) {
  const bytes = readAuthorityFile(layout.sshKeygen, 0o755, expectedRootUid,
    artifactMaxBytes('sshKeygen'));
  invariant(bytes.length > 0, 'owner install SSHSIG bootstrap tool is empty');
}

function verifyInstallSignature(bytes, { layout = LAYOUT, expectedRootUid = 0,
  spawn = spawnSync } = {}) {
  assertBootstrapSshKeygen(layout, expectedRootUid);
  readAuthorityFile(layout.installSignature, 0o400, expectedRootUid,
    artifactMaxBytes('installSignature'));
  readAuthorityFile(layout.installTrust, 0o400, expectedRootUid,
    artifactMaxBytes('installTrust'));
  const result = spawn(layout.sshKeygen, ['-Y', 'verify', '-f', layout.installTrust,
    '-I', INSTALL_PRINCIPAL, '-n', INSTALL_NAMESPACE, '-s', layout.installSignature], {
    input: bytes, encoding: 'utf8', shell: false, timeout: 10000,
    env: { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' },
  });
  invariant(result.status === 0, 'owner launcher install SSHSIG verification failed');
}

function gitRead(git, sourceRoot, argv, { ownerUid, ownerGid, spawn = spawnSync,
  maxBytes = 8 * 1024 * 1024 } = {}) {
  const result = spawn(git, ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false',
    '-c', 'core.hooksPath=/dev/null', '-c', 'pager.status=false', '-C', sourceRoot, ...argv], {
    encoding: null, shell: false, timeout: 10000, maxBuffer: maxBytes, uid: ownerUid, gid: ownerGid,
    env: { ...fixedEnvironment(ownerUid, ownerGid), GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0',
      GIT_PAGER: 'cat' },
  });
  invariant(result.status === 0 && Buffer.isBuffer(result.stdout) && result.stdout.length <= maxBytes,
    'owner launcher fixed Git readback failed');
  return result.stdout;
}

function readBootstrapFile(file, maxBytes = 32 * 1024 * 1024) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file,
    'owner installer bootstrap path is noncanonical');
  assertAncestors(file, 0);
  const before = fs.lstatSync(file);
  invariant(before.isFile() && !before.isSymbolicLink() && fs.realpathSync(file) === file
    && before.uid === 0 && before.nlink === 1 && (before.mode & 0o022) === 0
    && before.size > 0 && before.size <= maxBytes,
  `owner installer bootstrap artifact is unsafe: ${file}`);
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(descriptor);
    invariant(opened.dev === before.dev && opened.ino === before.ino && opened.uid === 0
      && opened.nlink === 1 && opened.size === before.size,
    `owner installer bootstrap artifact raced while opening: ${file}`);
    const bytes = fs.readFileSync(descriptor);
    const after = fs.lstatSync(file);
    invariant(after.dev === opened.dev && after.ino === opened.ino && after.size === bytes.length,
      `owner installer bootstrap artifact changed while reading: ${file}`);
    return bytes;
  } finally { fs.closeSync(descriptor); }
}

function collectOwnerRuntimeInstallArtifacts({ expectedSha, sourceRoot, ownerUid, ownerGid,
  layout = LAYOUT, spawn = spawnSync, bootstrapNode = layout.node,
  bootstrapGit = layout.git, bootstrapSshKeygen = layout.sshKeygen,
  bootstrapInstallTrust = layout.installTrust, bootstrapGpg = layout.gpg,
  bootstrapCreatedb = layout.createdb, bootstrapPgRestore = layout.pgRestore,
  bootstrapPsql = layout.psql, bootstrapDropdb = layout.dropdb,
  readBootstrap = readBootstrapFile } = {}) {
  invariant(HEX40.test(expectedSha || '') && path.isAbsolute(sourceRoot || '')
    && path.normalize(sourceRoot) === sourceRoot && fs.realpathSync(sourceRoot) === sourceRoot,
  'owner install source authority is invalid');
  invariant(Number.isSafeInteger(ownerUid) && ownerUid > 0
    && Number.isSafeInteger(ownerGid) && ownerGid > 0,
  'owner install UID/GID authority is invalid');
  const git = (argv, maxBytes) => gitRead(bootstrapGit, sourceRoot, argv,
    { ownerUid, ownerGid, spawn, maxBytes });
  invariant(git(['rev-parse', '--verify', 'HEAD^{commit}']).toString('utf8').trim() === expectedSha,
    'owner install source HEAD is not the requested release');
  const sourceTree = git(['rev-parse', '--verify', 'HEAD^{tree}']).toString('utf8').trim();
  invariant(HEX40.test(sourceTree), 'owner install source tree is invalid');
  invariant(git(['status', '--porcelain=v1', '--untracked-files=all']).length === 0,
    'owner install source checkout is dirty');
  const artifactBytes = new Map();
  for (const artifact of REQUIRED_ARTIFACTS) {
    let bytes;
    if (artifact.sourcePath !== null) {
      bytes = git(['show', `${expectedSha}:${artifact.sourcePath}`], 8 * 1024 * 1024);
    } else if (artifact.kind === 'sudoers') {
      bytes = ownerSudoersBytes(ownerUid, layout);
    } else if (artifact.kind === 'installTrust') {
      bytes = readBootstrap(bootstrapInstallTrust, artifactMaxBytes(artifact.kind));
    } else {
      const bootstrapByKind = { node: bootstrapNode, git: bootstrapGit,
        sshKeygen: bootstrapSshKeygen, gpg: bootstrapGpg, createdb: bootstrapCreatedb,
        pgRestore: bootstrapPgRestore, psql: bootstrapPsql, dropdb: bootstrapDropdb };
      const bootstrap = bootstrapByKind[artifact.kind];
      invariant(typeof bootstrap === 'string', `owner install bootstrap is absent: ${artifact.kind}`);
      bytes = readBootstrap(bootstrap, artifactMaxBytes(artifact.kind));
    }
    invariant(Buffer.isBuffer(bytes) && bytes.length > 0,
      `owner install artifact is empty: ${artifact.kind}`);
    artifactBytes.set(artifact.kind, bytes);
  }
  return { sourceTree, artifactBytes };
}

function buildOwnerRuntimeInstallReceipt({ expectedSha, sourceRoot, ownerUid, ownerGid,
  installedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), layout = LAYOUT,
  collectArtifacts = collectOwnerRuntimeInstallArtifacts, ...collectOptions } = {}) {
  const collected = collectArtifacts({ expectedSha, sourceRoot, ownerUid, ownerGid,
    layout, ...collectOptions });
  invariant(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(installedAt),
    'owner install timestamp is invalid');
  const artifacts = REQUIRED_ARTIFACTS.map((artifact) => {
    const bytes = collected.artifactBytes.get(artifact.kind);
    return { kind: artifact.kind, path: layout[artifact.kind], sourcePath: artifact.sourcePath,
      sha256: sha256(bytes), bytes: bytes.length, mode: artifact.mode };
  });
  const receipt = { schemaVersion: 1, kind: 'neryth-owner-runtime-attestation-install',
    releaseSha: expectedSha, sourceTree: collected.sourceTree,
    sourceRootSha256: sha256(Buffer.from(sourceRoot)), installedAt, ownerUid, ownerGid, artifacts };
  return { receipt, receiptBytes: canonicalBytes(receipt), artifactBytes: collected.artifactBytes };
}

function ensureInstallParent(file, expectedRootUid = 0) {
  const parent = path.dirname(file);
  fs.mkdirSync(parent, { recursive: true, mode: 0o755 });
  assertAncestors(file, expectedRootUid);
  const stat = fs.lstatSync(parent);
  invariant(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === expectedRootUid
    && (stat.mode & 0o022) === 0 && fs.realpathSync(parent) === parent,
  `owner install destination parent is unsafe: ${parent}`);
  return parent;
}

function fsyncDirectory(directory) {
  const descriptor = fs.openSync(directory, fs.constants.O_RDONLY);
  try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
}

function writeAuthorityFileNoReplace(file, bytes, mode, expectedUid) {
  const parent = ensureInstallParent(file, expectedUid);
  const descriptor = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_EXCL
    | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW, mode);
  try {
    fs.writeFileSync(descriptor, bytes);
    fs.fsyncSync(descriptor);
    fs.fchmodSync(descriptor, mode);
    const stat = fs.fstatSync(descriptor);
    invariant(stat.isFile() && stat.uid === expectedUid && stat.nlink === 1
      && stat.size === bytes.length && (stat.mode & 0o777) === mode,
    `owner no-replace publication is unsafe: ${file}`);
  } finally { fs.closeSync(descriptor); }
  fsyncDirectory(parent);
}

function receiptBuildJournalPath(outputPath) {
  return path.join(path.dirname(outputPath), 'owner-runtime-attestation-install.journal');
}

function recoverOwnerRuntimeInstall({ outputPath, expectedSha, expectedUid,
  journalPath = receiptBuildJournalPath(outputPath) } = {}) {
  invariant(path.isAbsolute(outputPath || '') && path.normalize(outputPath) === outputPath
    && HEX40.test(expectedSha || '') && Number.isSafeInteger(expectedUid) && expectedUid > 0,
  'owner install recovery request is invalid');
  const journalBytes = readAuthorityFile(journalPath, 0o600, expectedUid, 2 * 1024 * 1024);
  let journal;
  try { journal = JSON.parse(journalBytes); } catch { throw new Error('owner install journal is not JSON'); }
  invariant(canonicalBytes(journal).equals(journalBytes)
    && exactKeys(journal, ['schemaVersion', 'kind', 'releaseSha', 'outputPath', 'receiptSha256',
      'receipt', 'state'])
    && journal.schemaVersion === 1 && journal.kind === 'neryth-owner-install-receipt-publication'
    && journal.releaseSha === expectedSha && journal.outputPath === outputPath
    && HEX64.test(journal.receiptSha256 || '') && ['intent-durable', 'published'].includes(journal.state),
  'owner install journal authority is invalid');
  const receiptBytes = canonicalBytes(journal.receipt);
  invariant(sha256(receiptBytes) === journal.receiptSha256,
    'owner install journal receipt digest changed');
  if (!fs.existsSync(outputPath)) writeAuthorityFileNoReplace(outputPath, receiptBytes, 0o600, expectedUid);
  else invariant(readAuthorityFile(outputPath, 0o600, expectedUid, 1024 * 1024).equals(receiptBytes),
    'owner install receipt output is occupied by foreign bytes');
  if (journal.state !== 'published') atomicReplaceAuthorityFile(journalPath,
    canonicalBytes({ ...journal, state: 'published' }), 0o600, expectedUid);
  return { receipt: journal.receipt, receiptBytes, journalPath };
}

function publishOwnerRuntimeInstallReceipt({ outputPath, expectedUid,
  checkpoint = () => {}, ...buildOptions } = {}) {
  invariant(path.isAbsolute(outputPath || '') && path.normalize(outputPath) === outputPath
    && Number.isSafeInteger(expectedUid) && expectedUid > 0,
  'owner install receipt publication target is invalid');
  const built = buildOwnerRuntimeInstallReceipt({ ...buildOptions, ownerUid: expectedUid });
  const journalPath = receiptBuildJournalPath(outputPath);
  const intent = { schemaVersion: 1, kind: 'neryth-owner-install-receipt-publication',
    releaseSha: built.receipt.releaseSha, outputPath,
    receiptSha256: sha256(built.receiptBytes), receipt: built.receipt, state: 'intent-durable' };
  if (!fs.existsSync(journalPath)) writeAuthorityFileNoReplace(journalPath,
    canonicalBytes(intent), 0o600, expectedUid);
  else {
    const existing = recoverOwnerRuntimeInstall({ outputPath, expectedSha: built.receipt.releaseSha,
      expectedUid, journalPath });
    invariant(existing.receiptBytes.equals(built.receiptBytes),
      'owner install receipt retry changed the durable intent');
    return { ...built, journalPath, status: 'recovered' };
  }
  checkpoint('after-install-receipt-intent');
  writeAuthorityFileNoReplace(outputPath, built.receiptBytes, 0o600, expectedUid);
  checkpoint('after-install-receipt-publication');
  atomicReplaceAuthorityFile(journalPath, canonicalBytes({ ...intent, state: 'published' }),
    0o600, expectedUid);
  return { ...built, journalPath, status: 'published' };
}

function atomicReplaceAuthorityFile(file, bytes, mode, expectedRootUid = 0,
  maxBytes = artifactMaxBytes('publicLauncher')) {
  const parent = ensureInstallParent(file, expectedRootUid);
  if (fs.existsSync(file)) {
    const current = fs.lstatSync(file);
    invariant(current.isFile() && !current.isSymbolicLink() && current.uid === expectedRootUid
      && current.nlink === 1 && fs.realpathSync(file) === file,
    `owner install refuses to replace foreign authority: ${file}`);
  }
  const temp = path.join(parent, `.${path.basename(file)}.install-${crypto.randomBytes(16).toString('hex')}`);
  const descriptor = fs.openSync(temp, fs.constants.O_CREAT | fs.constants.O_EXCL
    | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW, 0o600);
  try {
    fs.writeFileSync(descriptor, bytes);
    fs.fsyncSync(descriptor);
    fs.fchmodSync(descriptor, mode);
    const opened = fs.fstatSync(descriptor);
    invariant(opened.uid === expectedRootUid && opened.nlink === 1 && opened.size === bytes.length
      && (opened.mode & 0o777) === mode,
    `owner install temporary artifact is unsafe: ${file}`);
  } finally { fs.closeSync(descriptor); }
  fs.renameSync(temp, file);
  const installed = readAuthorityFile(file, mode, expectedRootUid, maxBytes);
  invariant(installed.equals(bytes), `owner installed artifact changed: ${file}`);
  fsyncDirectory(parent);
}

function verifyStagedInstallSignature(bytes, signaturePath, { layout = LAYOUT,
  trustRootPath = layout.installTrust, expectedRootUid = 0, expectedOwnerUid,
  spawn = spawnSync } = {}) {
  assertBootstrapSshKeygen(layout, expectedRootUid);
  readAuthorityFile(signaturePath, 0o600, expectedOwnerUid,
    artifactMaxBytes('installSignature'));
  readAuthorityFile(trustRootPath, 0o400, expectedRootUid,
    artifactMaxBytes('installTrust'));
  const result = spawn(layout.sshKeygen, ['-Y', 'verify', '-f', trustRootPath,
    '-I', INSTALL_PRINCIPAL, '-n', INSTALL_NAMESPACE, '-s', signaturePath], {
    input: bytes, encoding: 'utf8', shell: false, timeout: 10000,
    env: { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' },
  });
  invariant(result.status === 0, 'staged owner install SSHSIG verification failed');
}

function verifyOwnerSudoersBytes(bytes, { layout = LAYOUT, expectedRootUid = 0,
  spawn = spawnSync, visudo = VISUDO } = {}) {
  readBootstrapFile(visudo, 8 * 1024 * 1024);
  const parent = ensureInstallParent(layout.sudoers, expectedRootUid);
  const temporary = path.join(parent,
    `.neryth-owner-runtime-attestations.visudo-${crypto.randomBytes(16).toString('hex')}`);
  atomicReplaceAuthorityFile(temporary, bytes, 0o440, expectedRootUid);
  try {
    const result = spawn(visudo, ['-cf', temporary], { encoding: 'utf8', shell: false, timeout: 10000,
      env: { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' } });
    invariant(result.status === 0, 'owner runtime sudoers syntax validation failed');
  } finally {
    const stat = fs.lstatSync(temporary);
    invariant(stat.isFile() && !stat.isSymbolicLink() && stat.uid === expectedRootUid
      && stat.nlink === 1 && (stat.mode & 0o777) === 0o440,
    'owner runtime sudoers validation file changed');
    fs.unlinkSync(temporary);
    fsyncDirectory(parent);
  }
}

function installOwnerRuntimeAuthority({ expectedSha, sourceRoot, ownerUid, ownerGid,
  stagedReceiptPath, stagedSignaturePath, layout = LAYOUT, expectedRootUid = 0,
  bootstrapNode = layout.node, bootstrapGit = layout.git,
  bootstrapSshKeygen = layout.sshKeygen, bootstrapInstallTrust = layout.installTrust,
  bootstrapGpg = layout.gpg, bootstrapCreatedb = layout.createdb,
  bootstrapPgRestore = layout.pgRestore, bootstrapPsql = layout.psql,
  bootstrapDropdb = layout.dropdb,
  nowMs = Date.now(), spawn = spawnSync, buildReceipt = buildOwnerRuntimeInstallReceipt,
  verifySignature = verifyStagedInstallSignature,
  verifySudoers = verifyOwnerSudoersBytes,
  replaceFile = atomicReplaceAuthorityFile, checkpoint = () => {} } = {}) {
  const stagedReceiptBytes = readAuthorityFile(stagedReceiptPath, 0o600, ownerUid,
    artifactMaxBytes('installReceipt'));
  const stagedSignatureBytes = readAuthorityFile(stagedSignaturePath, 0o600, ownerUid,
    artifactMaxBytes('installSignature'));
  let stagedReceipt;
  try { stagedReceipt = JSON.parse(stagedReceiptBytes); }
  catch { throw new Error('staged owner install receipt is not JSON'); }
  invariant(canonicalBytes(stagedReceipt).equals(stagedReceiptBytes),
    'staged owner install receipt is not canonical');
  validateReceipt(stagedReceipt, { expectedSha, sourceRoot, ownerUid, ownerGid, layout, nowMs });
  const built = buildReceipt({ expectedSha, sourceRoot, ownerUid, ownerGid,
    installedAt: stagedReceipt.installedAt, layout, spawn, bootstrapNode, bootstrapGit,
    bootstrapSshKeygen, bootstrapInstallTrust, bootstrapGpg, bootstrapCreatedb,
    bootstrapPgRestore, bootstrapPsql, bootstrapDropdb });
  invariant(built.receiptBytes.equals(stagedReceiptBytes),
    'staged owner install receipt does not match fixed source and tools');
  verifySignature(stagedReceiptBytes, stagedSignaturePath,
    { layout, trustRootPath: bootstrapInstallTrust, expectedRootUid,
      expectedOwnerUid: ownerUid, spawn });
  verifySudoers(built.artifactBytes.get('sudoers'), { layout, expectedRootUid, spawn });
  const installTargets = [...REQUIRED_ARTIFACTS.filter((artifact) => artifact.install !== false)
    .map((artifact) => ({ ...artifact, path: layout[artifact.kind] })),
    { kind: 'installSignature', path: layout.installSignature, mode: 0o400 },
    { kind: 'installReceipt', path: layout.installReceipt, mode: 0o400 }];
  const installBytes = (target) => target.kind === 'installSignature' ? stagedSignatureBytes
    : target.kind === 'installReceipt' ? stagedReceiptBytes : built.artifactBytes.get(target.kind);
  const bindPrior = (target) => {
    if (!fs.existsSync(target.path)) return { state: 'absent', sha256: null, bytes: null,
      mode: null, dev: null, ino: null, nlink: null };
    const bytes = readAuthorityFile(target.path, target.mode, expectedRootUid,
      artifactMaxBytes(target.kind));
    const stat = fs.lstatSync(target.path);
    return { state: 'present', sha256: sha256(bytes), bytes: bytes.length,
      mode: stat.mode & 0o777, dev: stat.dev, ino: stat.ino, nlink: stat.nlink };
  };
  const freshJournal = { schemaVersion: 1, kind: 'neryth-owner-runtime-authority-install-journal',
    releaseSha: expectedSha, receiptSha256: sha256(stagedReceiptBytes),
    targets: installTargets.map((target) => ({ kind: target.kind, path: target.path,
      sha256: sha256(installBytes(target)), bytes: installBytes(target).length,
      mode: target.mode, prior: bindPrior(target), state: 'planned' })) };
  let installJournal = freshJournal;
  if (!fs.existsSync(layout.installJournal)) {
    writeAuthorityFileNoReplace(layout.installJournal, canonicalBytes(installJournal),
      0o400, expectedRootUid);
    checkpoint('after-install-intent');
  } else {
    const journalBytes = readAuthorityFile(layout.installJournal, 0o400, expectedRootUid,
      artifactMaxBytes('installJournal'));
    try { installJournal = JSON.parse(journalBytes); }
    catch { throw new Error('owner runtime authority install journal is not JSON'); }
    invariant(canonicalBytes(installJournal).equals(journalBytes)
      && installJournal.kind === freshJournal.kind && installJournal.releaseSha === expectedSha
      && installJournal.receiptSha256 === freshJournal.receiptSha256
      && Array.isArray(installJournal.targets) && installJournal.targets.length === freshJournal.targets.length
      && installJournal.targets.every((target, index) => target.kind === freshJournal.targets[index].kind
        && target.path === freshJournal.targets[index].path
        && target.sha256 === freshJournal.targets[index].sha256
        && target.bytes === freshJournal.targets[index].bytes && target.mode === freshJournal.targets[index].mode
        && exactKeys(target.prior, ['state', 'sha256', 'bytes', 'mode', 'dev', 'ino', 'nlink'])
        && ['absent', 'present'].includes(target.prior.state)
        && (target.prior.state === 'absent'
          ? [target.prior.sha256, target.prior.bytes, target.prior.mode, target.prior.dev,
            target.prior.ino, target.prior.nlink].every((value) => value === null)
          : HEX64.test(target.prior.sha256 || '') && Number.isSafeInteger(target.prior.bytes)
            && target.prior.bytes > 0 && target.prior.mode === target.mode
            && Number.isSafeInteger(target.prior.dev) && Number.isSafeInteger(target.prior.ino)
            && target.prior.nlink === 1)
        && ['planned', 'installed'].includes(target.state)),
    'owner runtime interrupted install journal does not match the exact requested release');
  }
  for (let index = 0; index < installTargets.length; index += 1) {
    const target = installTargets[index];
    const bytes = installBytes(target);
    if (installJournal.targets[index].state === 'installed') {
      invariant(readAuthorityFile(target.path, target.mode, expectedRootUid,
        artifactMaxBytes(target.kind)).equals(bytes),
      `owner interrupted install target drifted: ${target.kind}`);
      continue;
    }
    if (fs.existsSync(target.path)) {
      const current = readAuthorityFile(target.path, target.mode, expectedRootUid,
        artifactMaxBytes(target.kind));
      if (!current.equals(bytes)) {
        const stat = fs.lstatSync(target.path);
        const prior = installJournal.targets[index].prior;
        invariant(prior.state === 'present' && sha256(current) === prior.sha256
          && current.length === prior.bytes && (stat.mode & 0o777) === prior.mode
          && stat.dev === prior.dev && stat.ino === prior.ino && stat.nlink === prior.nlink,
        `owner interrupted install prior target changed: ${target.kind}`);
        replaceFile(target.path, bytes, target.mode, expectedRootUid,
          artifactMaxBytes(target.kind));
      }
    } else {
      invariant(installJournal.targets[index].prior.state === 'absent',
        `owner interrupted install prior target disappeared: ${target.kind}`);
      replaceFile(target.path, bytes, target.mode, expectedRootUid,
        artifactMaxBytes(target.kind));
    }
    installJournal = { ...installJournal, targets: installJournal.targets.map((entry, targetIndex) =>
      targetIndex === index ? { ...entry, state: 'installed' } : entry) };
    atomicReplaceAuthorityFile(layout.installJournal, canonicalBytes(installJournal),
      0o400, expectedRootUid, artifactMaxBytes('installJournal'));
    checkpoint(`after-install-target:${target.kind}`);
  }
  const journalBeforeRemoval = readAuthorityFile(layout.installJournal, 0o400,
    expectedRootUid, artifactMaxBytes('installJournal'));
  invariant(journalBeforeRemoval.equals(canonicalBytes(installJournal))
    && installJournal.targets.every((target) => target.state === 'installed'),
  'owner runtime install journal is not terminal');
  fs.unlinkSync(layout.installJournal);
  fsyncDirectory(path.dirname(layout.installJournal));
  return { receipt: stagedReceipt, artifactCount: REQUIRED_ARTIFACTS.length };
}

function validateReceipt(receipt, { expectedSha, sourceRoot, ownerUid, ownerGid,
  layout = LAYOUT, nowMs = Date.now() }) {
  invariant(exactKeys(receipt, ['schemaVersion', 'kind', 'releaseSha', 'sourceTree',
    'sourceRootSha256', 'installedAt', 'ownerUid', 'ownerGid', 'artifacts'])
    && receipt.schemaVersion === 1 && receipt.kind === 'neryth-owner-runtime-attestation-install'
    && receipt.releaseSha === expectedSha && HEX40.test(receipt.sourceTree || '')
    && receipt.sourceRootSha256 === sha256(Buffer.from(sourceRoot))
    && receipt.ownerUid === ownerUid && receipt.ownerGid === ownerGid
    && Number.isSafeInteger(ownerUid) && ownerUid > 0
    && Number.isSafeInteger(ownerGid) && ownerGid > 0
    && Array.isArray(receipt.artifacts) && receipt.artifacts.length === REQUIRED_ARTIFACTS.length,
  'owner launcher install receipt identity is invalid');
  const installedMs = Date.parse(receipt.installedAt);
  invariant(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(receipt.installedAt || '')
    && Number.isFinite(installedMs) && installedMs <= nowMs + 300000
    && nowMs - installedMs <= 7 * 24 * 60 * 60 * 1000,
  'owner launcher install receipt is stale or future-dated');
  for (let index = 0; index < REQUIRED_ARTIFACTS.length; index += 1) {
    const actual = receipt.artifacts[index];
    const expected = REQUIRED_ARTIFACTS[index];
    invariant(exactKeys(actual, ['kind', 'path', 'sourcePath', 'sha256', 'bytes', 'mode'])
      && actual.kind === expected.kind && actual.path === layout[expected.kind]
      && actual.sourcePath === expected.sourcePath && actual.mode === expected.mode
      && HEX64.test(actual.sha256 || '') && Number.isInteger(actual.bytes)
      && actual.bytes > 0 && actual.bytes <= artifactMaxBytes(expected.kind),
    `owner launcher install artifact binding is invalid: ${expected.kind}`);
  }
  return receipt;
}

function verifyOwnerRuntimeInstall({ expectedSha, sourceRoot, ownerUid, ownerGid,
  layout = LAYOUT, expectedRootUid = 0, nowMs = Date.now(), spawn = spawnSync,
  verifySignature = verifyInstallSignature, execPath = process.execPath } = {}) {
  invariant(HEX40.test(expectedSha || '') && path.isAbsolute(sourceRoot || '')
    && path.normalize(sourceRoot) === sourceRoot && fs.realpathSync(sourceRoot) === sourceRoot,
  'owner launcher expected source authority is invalid');
  const receiptBytes = readAuthorityFile(layout.installReceipt, 0o400, expectedRootUid,
    artifactMaxBytes('installReceipt'));
  let receipt;
  try { receipt = JSON.parse(receiptBytes); } catch { throw new Error('owner install receipt is not JSON'); }
  invariant(canonicalBytes(receipt).equals(receiptBytes), 'owner install receipt is not canonical');
  validateReceipt(receipt, { expectedSha, sourceRoot, ownerUid, ownerGid, layout, nowMs });
  verifySignature(receiptBytes, { layout, expectedRootUid, spawn });
  const artifactBytes = new Map();
  for (let index = 0; index < REQUIRED_ARTIFACTS.length; index += 1) {
    const expected = REQUIRED_ARTIFACTS[index];
    const artifact = receipt.artifacts[index];
    const bytes = readAuthorityFile(artifact.path, artifact.mode, expectedRootUid,
      artifactMaxBytes(expected.kind));
    invariant(bytes.length === artifact.bytes && sha256(bytes) === artifact.sha256,
      `owner installed artifact digest drifted: ${expected.kind}`);
    artifactBytes.set(expected.kind, bytes);
  }
  invariant(execPath === layout.node,
    'owner launcher is not running under the fixed installed Node');
  const git = (argv, maxBytes) => gitRead(layout.git, sourceRoot, argv,
    { ownerUid, ownerGid, spawn, maxBytes });
  invariant(git(['rev-parse', '--verify', 'HEAD^{commit}']).toString('utf8').trim() === expectedSha,
    'owner launcher source HEAD is not the signed release');
  invariant(git(['rev-parse', '--verify', 'HEAD^{tree}']).toString('utf8').trim() === receipt.sourceTree,
    'owner launcher source tree is not the signed tree');
  invariant(git(['status', '--porcelain=v1', '--untracked-files=all']).length === 0,
    'owner launcher source checkout is dirty');
  for (const expected of REQUIRED_ARTIFACTS.filter((value) => value.sourcePath !== null)) {
    const blob = git(['show', `${expectedSha}:${expected.sourcePath}`], 8 * 1024 * 1024);
    invariant(blob.equals(artifactBytes.get(expected.kind)),
      `owner installed/source blob bytes differ: ${expected.kind}`);
  }
  for (let index = 0; index < REQUIRED_ARTIFACTS.length; index += 1) {
    const expected = REQUIRED_ARTIFACTS[index];
    const artifact = receipt.artifacts[index];
    const reread = readAuthorityFile(artifact.path, artifact.mode, expectedRootUid,
      artifactMaxBytes(expected.kind));
    invariant(reread.equals(artifactBytes.get(expected.kind)),
      `owner installed artifact changed during verification: ${expected.kind}`);
  }
  return Object.freeze({ receipt, receiptSha256: sha256(receiptBytes),
    producerBytes: artifactBytes.get('producer'), adminSignerBytes: artifactBytes.get('adminSigner'),
    toolSha256: Object.freeze(Object.fromEntries(['gpg', 'createdb', 'pgRestore', 'psql', 'dropdb']
      .map((kind) => [kind, sha256(artifactBytes.get(kind))]))),
    ownerUid, ownerGid });
}

function spawnVerifiedProducer({ argv, authority, producerSha256, adminSignerSha256,
  uid, gid, layout = LAYOUT,
  spawn = spawnSync, expectedRootUid = 0 }) {
  invariant(Array.isArray(argv) && HEX64.test(producerSha256 || '') && HEX64.test(adminSignerSha256 || '')
    && Number.isSafeInteger(uid) && uid > 0 && Number.isSafeInteger(gid) && gid > 0,
  'verified owner producer child request is invalid');
  const before = fs.lstatSync(layout.producer);
  invariant(before.isFile() && !before.isSymbolicLink() && before.uid === expectedRootUid
    && before.nlink === 1 && (before.mode & 0o777) === 0o400,
  'verified owner producer FD source is unsafe');
  const adminSignerBefore = fs.lstatSync(layout.adminSigner);
  invariant(adminSignerBefore.isFile() && !adminSignerBefore.isSymbolicLink()
    && adminSignerBefore.uid === expectedRootUid && adminSignerBefore.nlink === 1
    && (adminSignerBefore.mode & 0o777) === 0o400,
  'verified owner admin signer FD source is unsafe');
  const descriptor = fs.openSync(layout.producer, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  const adminSignerDescriptor = fs.openSync(layout.adminSigner,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let result;
  try {
    const opened = fs.fstatSync(descriptor);
    const adminSignerOpened = fs.fstatSync(adminSignerDescriptor);
    invariant(opened.dev === before.dev && opened.ino === before.ino && opened.size === before.size
      && opened.uid === expectedRootUid && opened.nlink === 1,
    'verified owner producer changed while opening execution FD');
    invariant(adminSignerOpened.dev === adminSignerBefore.dev
      && adminSignerOpened.ino === adminSignerBefore.ino
      && adminSignerOpened.size === adminSignerBefore.size
      && adminSignerOpened.uid === expectedRootUid && adminSignerOpened.nlink === 1,
    'verified owner admin signer changed while opening execution FD');
    result = spawn(layout.node, ['-e', CHILD_BOOTSTRAP, layout.producer,
      Buffer.from(JSON.stringify(authority)).toString('base64'), producerSha256, ...argv], {
      encoding: 'utf8', shell: false, timeout: 10 * 60 * 1000, uid, gid,
      env: fixedEnvironment(uid, gid), stdio: ['ignore', 'pipe', 'pipe', descriptor, adminSignerDescriptor],
    });
  } finally {
    fs.closeSync(descriptor);
    fs.closeSync(adminSignerDescriptor);
  }
  invariant(result.status === 0, 'verified non-root owner producer child failed');
  if (result.stdout) process.stdout.write(result.stdout);
  return result.stdout;
}

function spawnVerifiedBootstrapSigner({ argv, uid, gid, layout = LAYOUT,
  spawn = spawnSync, expectedRootUid = 0 } = {}) {
  invariant(Array.isArray(argv) && Number.isSafeInteger(uid) && uid > 0
    && Number.isSafeInteger(gid) && gid > 0,
  'verified bootstrap signer child request is invalid');
  const request = parseBootstrapReceiptSignArgv(argv);
  const receiptBytes = readAuthorityFile(request.receiptPath, 0o600, uid, 1024 * 1024);
  let receipt;
  try { receipt = JSON.parse(receiptBytes); } catch { throw new Error('bootstrap install receipt is not JSON'); }
  invariant(canonicalBytes(receipt).equals(receiptBytes), 'bootstrap install receipt is not canonical');
  validateBootstrapReceiptForSigning(receipt, request.expectedSha, uid);
  invariant(receipt.ownerGid === gid, 'bootstrap install receipt owner GID changed');
  const internal = receipt.artifacts.find((entry) => entry.kind === 'internalLauncher');
  invariant(internal && internal.path === layout.internalLauncher && HEX64.test(internal.sha256 || ''),
    'bootstrap install receipt lacks the internal signer authority');
  const bytes = readAuthorityFile(layout.internalLauncher, 0o400, expectedRootUid,
    8 * 1024 * 1024);
  invariant(sha256(bytes) === internal.sha256,
    'installed bootstrap signer differs from the receipt-bound bytes');
  const before = fs.lstatSync(layout.internalLauncher);
  const descriptor = fs.openSync(layout.internalLauncher,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let result;
  try {
    const opened = fs.fstatSync(descriptor);
    invariant(opened.dev === before.dev && opened.ino === before.ino && opened.size === before.size
      && opened.uid === expectedRootUid && opened.nlink === 1 && (opened.mode & 0o777) === 0o400,
    'installed bootstrap signer changed while opening execution FD');
    result = spawn(layout.node, ['-e', CHILD_BOOTSTRAP_SIGNER, layout.internalLauncher,
      internal.sha256, String(uid), String(gid), ...argv], {
      encoding: 'utf8', shell: false, timeout: 60000, uid, gid,
      env: fixedEnvironment(uid, gid), stdio: ['ignore', 'pipe', 'pipe', descriptor],
    });
  } finally { fs.closeSync(descriptor); }
  invariant(result && result.status === 0,
    `verified non-root bootstrap signer child failed: ${String(result?.stderr || '').trim()}`);
  if (result.stdout) process.stdout.write(result.stdout);
  return result.stdout;
}

function spawnVerifiedBootstrapSignerBytes({ argv, authorityBytes, nodePath, uid, gid,
  spawn = spawnSync } = {}) {
  invariant(Array.isArray(argv) && Buffer.isBuffer(authorityBytes) && authorityBytes.length > 0
    && path.isAbsolute(nodePath || '') && Number.isSafeInteger(uid) && uid > 0
    && Number.isSafeInteger(gid) && gid > 0,
  'bootstrap signer byte authority request is invalid');
  const temporaryRoot = fs.mkdtempSync('/tmp/neryth-bootstrap-signer-fd-');
  const temporaryPath = path.join(temporaryRoot, 'authority.cjs');
  fs.writeFileSync(temporaryPath, authorityBytes, { flag: 'wx', mode: 0o600 });
  const descriptor = fs.openSync(temporaryPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  fs.unlinkSync(temporaryPath);
  fs.rmdirSync(temporaryRoot);
  let result;
  try {
    result = spawn(nodePath, ['-e', CHILD_BOOTSTRAP_SIGNER, LAYOUT.internalLauncher,
      sha256(authorityBytes), String(uid), String(gid), ...argv], {
      encoding: 'utf8', shell: false, timeout: 60000, uid, gid,
      env: fixedEnvironment(uid, gid), stdio: ['ignore', 'pipe', 'pipe', descriptor],
    });
  } finally { fs.closeSync(descriptor); }
  invariant(result && result.status === 0,
    `verified bootstrap signer byte child failed: ${String(result?.stderr || '').trim()}`);
  if (result.stdout) process.stdout.write(result.stdout);
  return result.stdout;
}

function expectedShaFromArgv(argv) {
  const indexes = argv.reduce((values, value, index) => value === '--expected-sha'
    ? [...values, index] : values, []);
  invariant(indexes.length === 1 && HEX40.test(argv[indexes[0] + 1] || ''),
    'owner launcher expected SHA argv is invalid');
  return argv[indexes[0] + 1];
}

function parseInstallArgv(argv) {
  invariant(Array.isArray(argv) && argv.length === 9 && argv[0] === '--install-authority',
    'owner authority install argv is invalid');
  const option = (name) => {
    const indexes = argv.reduce((values, value, index) => value === name ? [...values, index] : values, []);
    invariant(indexes.length === 1 && indexes[0] > 0 && indexes[0] % 2 === 1
      && typeof argv[indexes[0] + 1] === 'string',
    `owner authority install option is invalid: ${name}`);
    return argv[indexes[0] + 1];
  };
  const expectedSha = option('--expected-sha');
  const sourceRoot = option('--source-root');
  const stagedReceiptPath = option('--receipt');
  const stagedSignaturePath = option('--signature');
  invariant(HEX40.test(expectedSha) && [sourceRoot, stagedReceiptPath, stagedSignaturePath]
    .every((value) => path.isAbsolute(value) && path.normalize(value) === value),
  'owner authority install values are invalid');
  return { expectedSha, sourceRoot, stagedReceiptPath, stagedSignaturePath };
}

function parseBootstrapInstallArgv(argv) {
  invariant(Array.isArray(argv) && argv.length === 29 && argv[0] === '--bootstrap-install-authority',
    'owner authority bootstrap install argv is invalid');
  const option = (name) => {
    const indexes = argv.reduce((values, value, index) => value === name ? [...values, index] : values, []);
    invariant(indexes.length === 1 && indexes[0] > 0 && indexes[0] % 2 === 1
      && typeof argv[indexes[0] + 1] === 'string',
    `owner authority bootstrap option is invalid: ${name}`);
    return argv[indexes[0] + 1];
  };
  const request = {
    expectedSha: option('--expected-sha'), sourceRoot: option('--source-root'),
    stagedReceiptPath: option('--receipt'), stagedSignaturePath: option('--signature'),
    bootstrapInstallTrust: option('--trust-root'), bootstrapNode: option('--bootstrap-node'),
    bootstrapGit: option('--bootstrap-git'), bootstrapSshKeygen: option('--bootstrap-ssh-keygen'),
    bootstrapGpg: option('--bootstrap-gpg'), bootstrapCreatedb: option('--bootstrap-createdb'),
    bootstrapPgRestore: option('--bootstrap-pg-restore'), bootstrapPsql: option('--bootstrap-psql'),
    bootstrapDropdb: option('--bootstrap-dropdb'), signingKey: option('--signing-key'),
  };
  invariant(HEX40.test(request.expectedSha) && Object.entries(request)
    .filter(([name]) => name !== 'expectedSha')
    .every(([, value]) => path.isAbsolute(value) && path.normalize(value) === value),
  'owner authority bootstrap install values are invalid');
  invariant(request.bootstrapSshKeygen === '/usr/bin/ssh-keygen',
    'owner bootstrap must use the SIP-protected system ssh-keygen');
  return request;
}

function bootstrapSignInstallReceipt(request, ownerUid, ownerGid, {
  spawn = spawnSync, collectArtifacts = collectOwnerRuntimeInstallArtifacts,
  clearSupplementaryGroups = () => process.setgroups([]) } = {}) {
  invariant(request && Number.isSafeInteger(ownerUid) && ownerUid > 0
    && Number.isSafeInteger(ownerGid) && ownerGid > 0,
  'bootstrap signing authority request is invalid');
  const receiptBytes = readAuthorityFile(request.stagedReceiptPath, 0o600, ownerUid, 1024 * 1024);
  let receipt;
  try { receipt = JSON.parse(receiptBytes); } catch { throw new Error('bootstrap install receipt is not JSON'); }
  invariant(canonicalBytes(receipt).equals(receiptBytes), 'bootstrap install receipt is not canonical');
  validateBootstrapReceiptForSigning(receipt, request.expectedSha, ownerUid);
  invariant(receipt.ownerGid === ownerGid, 'bootstrap install receipt owner GID changed');
  const collected = collectArtifacts({ expectedSha: request.expectedSha, sourceRoot: request.sourceRoot,
    ownerUid, ownerGid, spawn, bootstrapNode: request.bootstrapNode,
    bootstrapGit: request.bootstrapGit, bootstrapSshKeygen: request.bootstrapSshKeygen,
    bootstrapInstallTrust: request.bootstrapInstallTrust, bootstrapGpg: request.bootstrapGpg,
    bootstrapCreatedb: request.bootstrapCreatedb, bootstrapPgRestore: request.bootstrapPgRestore,
    bootstrapPsql: request.bootstrapPsql, bootstrapDropdb: request.bootstrapDropdb });
  invariant(collected.sourceTree === receipt.sourceTree,
    'bootstrap signer source tree differs from the receipt');
  for (let index = 0; index < REQUIRED_ARTIFACTS.length; index += 1) {
    const required = REQUIRED_ARTIFACTS[index];
    const bytes = collected.artifactBytes.get(required.kind);
    invariant(Buffer.isBuffer(bytes) && receipt.artifacts[index].sha256 === sha256(bytes)
      && receipt.artifacts[index].bytes === bytes.length,
    `bootstrap signer exact artifact differs: ${required.kind}`);
  }
  clearSupplementaryGroups();
  return spawnVerifiedBootstrapSignerBytes({
    argv: ['--sign-install-receipt', '--expected-sha', request.expectedSha,
      '--receipt', request.stagedReceiptPath, '--signature', request.stagedSignaturePath,
      '--signing-key', request.signingKey],
    authorityBytes: collected.artifactBytes.get('internalLauncher'), nodePath: request.bootstrapNode,
    uid: ownerUid, gid: ownerGid, spawn,
  });
}

function parseReceiptBuildArgv(argv) {
  invariant(Array.isArray(argv) && argv.length === 25 && argv[0] === '--build-install-receipt',
    'owner install receipt build argv is invalid');
  const option = (name) => {
    const indexes = argv.reduce((values, value, index) => value === name ? [...values, index] : values, []);
    invariant(indexes.length === 1 && indexes[0] > 0 && indexes[0] % 2 === 1
      && typeof argv[indexes[0] + 1] === 'string',
    `owner install receipt build option is invalid: ${name}`);
    return argv[indexes[0] + 1];
  };
  const request = { expectedSha: option('--expected-sha'), sourceRoot: option('--source-root'),
    outputPath: option('--output'), bootstrapInstallTrust: option('--trust-root'),
    bootstrapNode: option('--bootstrap-node'), bootstrapGit: option('--bootstrap-git'),
    bootstrapSshKeygen: option('--bootstrap-ssh-keygen'), bootstrapGpg: option('--bootstrap-gpg'),
    bootstrapCreatedb: option('--bootstrap-createdb'), bootstrapPgRestore: option('--bootstrap-pg-restore'),
    bootstrapPsql: option('--bootstrap-psql'), bootstrapDropdb: option('--bootstrap-dropdb') };
  invariant(HEX40.test(request.expectedSha) && Object.entries(request)
    .filter(([name]) => name !== 'expectedSha')
    .every(([, value]) => path.isAbsolute(value) && path.normalize(value) === value),
  'owner install receipt build values are invalid');
  invariant(request.bootstrapSshKeygen === '/usr/bin/ssh-keygen',
    'owner receipt builder must use the SIP-protected system ssh-keygen');
  return request;
}

function parseBootstrapReceiptSignArgv(argv) {
  invariant(Array.isArray(argv) && argv.length === 9 && argv[0] === '--sign-install-receipt',
    'owner bootstrap install receipt signing argv is invalid');
  const option = (name) => {
    const index = argv.indexOf(name);
    invariant(index > 0 && index % 2 === 1 && argv.indexOf(name, index + 1) === -1,
      `owner bootstrap receipt signing option is invalid: ${name}`);
    return argv[index + 1];
  };
  const request = { expectedSha: option('--expected-sha'), receiptPath: option('--receipt'),
    signaturePath: option('--signature'), signingKey: option('--signing-key') };
  invariant(HEX40.test(request.expectedSha) && [request.receiptPath, request.signaturePath,
    request.signingKey].every((value) => path.isAbsolute(value || '') && path.normalize(value) === value)
    && request.signaturePath === `${request.receiptPath}.sig`,
  'owner bootstrap receipt signing values are invalid');
  return request;
}

function validateBootstrapReceiptForSigning(receipt, expectedSha, expectedUid) {
  invariant(exactKeys(receipt, ['schemaVersion', 'kind', 'releaseSha', 'sourceTree',
    'sourceRootSha256', 'installedAt', 'ownerUid', 'ownerGid', 'artifacts'])
    && receipt.schemaVersion === 1 && receipt.kind === 'neryth-owner-runtime-attestation-install'
    && receipt.releaseSha === expectedSha && HEX40.test(receipt.sourceTree || '')
    && HEX64.test(receipt.sourceRootSha256 || '') && receipt.ownerUid === expectedUid
    && Number.isSafeInteger(receipt.ownerGid) && receipt.ownerGid > 0
    && Array.isArray(receipt.artifacts) && receipt.artifacts.length === REQUIRED_ARTIFACTS.length,
  'bootstrap install receipt identity is incomplete');
  for (let index = 0; index < REQUIRED_ARTIFACTS.length; index += 1) {
    const artifact = receipt.artifacts[index];
    const required = REQUIRED_ARTIFACTS[index];
    invariant(exactKeys(artifact, ['kind', 'path', 'sourcePath', 'sha256', 'bytes', 'mode'])
      && artifact.kind === required.kind && artifact.path === LAYOUT[required.kind]
      && artifact.sourcePath === required.sourcePath && artifact.mode === required.mode
      && HEX64.test(artifact.sha256 || '') && Number.isSafeInteger(artifact.bytes)
      && artifact.bytes > 0,
    `bootstrap install receipt artifact is invalid: ${required.kind}`);
  }
  return receipt;
}

function readBootstrapSigningJournal(journalPath, expectedSha, receiptPath, signaturePath,
  expectedUid) {
  const bytes = readAuthorityFile(journalPath, 0o600, expectedUid, 1024 * 1024);
  let value;
  try { value = JSON.parse(bytes); } catch { throw new Error('bootstrap signing journal is not JSON'); }
  invariant(canonicalBytes(value).equals(bytes)
    && exactKeys(value, value.state === 'intent-durable'
      ? ['schemaVersion', 'kind', 'releaseSha', 'receiptPath', 'receiptSha256',
        'signaturePath', 'state']
      : ['schemaVersion', 'kind', 'releaseSha', 'receiptPath', 'receiptSha256',
        'signaturePath', 'state', 'signatureSha256', 'signatureBytes'])
    && value.schemaVersion === 1 && value.kind === 'neryth-owner-bootstrap-install-signature'
    && value.releaseSha === expectedSha && value.receiptPath === receiptPath
    && value.signaturePath === signaturePath && HEX64.test(value.receiptSha256 || '')
    && ['intent-durable', 'published'].includes(value.state)
    && (value.state !== 'published' || HEX64.test(value.signatureSha256 || '')
      && Number.isSafeInteger(value.signatureBytes) && value.signatureBytes > 0),
  'bootstrap signing journal authority is invalid');
  return value;
}

function recoverBootstrapInstallSignature({ expectedSha, receiptPath, signaturePath, signingKey,
  expectedUid = process.getuid(), spawn = spawnSync, checkpoint = () => {} } = {}) {
  invariant(expectedUid > 0 && process.getuid() === expectedUid,
    'bootstrap receipt signer must run as the non-root owner');
  assertBootstrapSshKeygen(LAYOUT, 0);
  const receiptBytes = readAuthorityFile(receiptPath, 0o600, expectedUid, 1024 * 1024);
  let receipt;
  try { receipt = JSON.parse(receiptBytes); } catch { throw new Error('bootstrap install receipt is not JSON'); }
  invariant(canonicalBytes(receipt).equals(receiptBytes), 'bootstrap install receipt is not canonical');
  validateBootstrapReceiptForSigning(receipt, expectedSha, expectedUid);
  const journalPath = `${signaturePath}.bootstrap-signing-journal.json`;
  let journal = readBootstrapSigningJournal(journalPath, expectedSha, receiptPath,
    signaturePath, expectedUid);
  invariant(journal.receiptSha256 === sha256(receiptBytes),
    'bootstrap signing receipt changed after durable intent');
  if (!fs.existsSync(signaturePath)) {
    invariant(journal.state === 'intent-durable',
      'published bootstrap signature disappeared');
    const result = spawn(LAYOUT.sshKeygen, ['-Y', 'sign', '-f', signingKey,
      '-n', INSTALL_NAMESPACE, receiptPath], { shell: false, encoding: 'utf8', timeout: 30000,
      cwd: '/', env: { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' } });
    invariant(result && result.status === 0 && fs.existsSync(signaturePath),
      'bootstrap install receipt SSHSIG failed');
    fs.chmodSync(signaturePath, 0o600);
    checkpoint('after-bootstrap-signature-created');
  }
  const signatureBytes = readAuthorityFile(signaturePath, 0o600, expectedUid,
    artifactMaxBytes('installSignature'));
  if (journal.state === 'published') {
    invariant(journal.signatureSha256 === sha256(signatureBytes)
      && journal.signatureBytes === signatureBytes.length,
    'published bootstrap signature changed');
    return { receiptPath, signaturePath, journalPath, receiptSha256: journal.receiptSha256,
      signatureSha256: journal.signatureSha256, status: 'recovered' };
  }
  journal = { ...journal, state: 'published', signatureSha256: sha256(signatureBytes),
    signatureBytes: signatureBytes.length };
  atomicReplaceAuthorityFile(journalPath, canonicalBytes(journal), 0o600, expectedUid);
  checkpoint('after-bootstrap-signature-terminal');
  return { receiptPath, signaturePath, journalPath, receiptSha256: journal.receiptSha256,
    signatureSha256: journal.signatureSha256, status: 'published' };
}

function publishBootstrapInstallSignature({ expectedSha, receiptPath, signaturePath, signingKey,
  expectedUid = process.getuid(), spawn = spawnSync, checkpoint = () => {} } = {}) {
  invariant(expectedUid > 0 && process.getuid() === expectedUid,
    'bootstrap receipt signer must run as the non-root owner');
  assertBootstrapSshKeygen(LAYOUT, 0);
  const receiptBytes = readAuthorityFile(receiptPath, 0o600, expectedUid, 1024 * 1024);
  let receipt;
  try { receipt = JSON.parse(receiptBytes); } catch { throw new Error('bootstrap install receipt is not JSON'); }
  invariant(canonicalBytes(receipt).equals(receiptBytes), 'bootstrap install receipt is not canonical');
  validateBootstrapReceiptForSigning(receipt, expectedSha, expectedUid);
  const journalPath = `${signaturePath}.bootstrap-signing-journal.json`;
  const intent = { schemaVersion: 1, kind: 'neryth-owner-bootstrap-install-signature',
    releaseSha: expectedSha, receiptPath, receiptSha256: sha256(receiptBytes), signaturePath,
    state: 'intent-durable' };
  if (!fs.existsSync(journalPath)) {
    writeAuthorityFileNoReplace(journalPath, canonicalBytes(intent), 0o600, expectedUid);
  } else {
    return recoverBootstrapInstallSignature({ expectedSha, receiptPath, signaturePath, signingKey,
      expectedUid, spawn, checkpoint });
  }
  checkpoint('after-bootstrap-signature-intent');
  return recoverBootstrapInstallSignature({ expectedSha, receiptPath, signaturePath, signingKey,
    expectedUid, spawn, checkpoint });
}

function signCleanMacAuthorityArtifactBytes({ artifactBytes, signingKey,
  expectedUid = process.getuid(), spawn = spawnSync } = {}) {
  invariant(expectedUid > 0 && process.getuid() === expectedUid
    && Buffer.isBuffer(artifactBytes) && artifactBytes.length > 0
    && path.isAbsolute(signingKey || '') && path.normalize(signingKey) === signingKey,
  'clean-Mac artifact signer request is invalid');
  assertBootstrapSshKeygen(LAYOUT, 0);
  // The private key path is first handed to ssh-keygen after the fixed launcher
  // has dropped to the receipt-bound owner. Root never opens or stats it.
  const temporaryRoot = fs.mkdtempSync('/tmp/neryth-clean-mac-sign-');
  fs.chmodSync(temporaryRoot, 0o700);
  const artifactPath = path.join(temporaryRoot, 'authority.json');
  const signaturePath = `${artifactPath}.sig`;
  try {
    fs.writeFileSync(artifactPath, artifactBytes, { flag: 'wx', mode: 0o600 });
    const result = spawn(LAYOUT.sshKeygen, ['-Y', 'sign', '-f', signingKey,
      '-n', INSTALL_NAMESPACE, artifactPath], { shell: false, encoding: 'utf8', timeout: 30000,
      cwd: '/', env: { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' } });
    invariant(result && result.status === 0 && fs.existsSync(signaturePath),
      'clean-Mac authority artifact SSHSIG failed');
    const signature = fs.readFileSync(signaturePath);
    invariant(signature.length > 0, 'clean-Mac authority signature is empty');
    return signature;
  } finally {
    if (fs.existsSync(signaturePath)) fs.unlinkSync(signaturePath);
    if (fs.existsSync(artifactPath)) fs.unlinkSync(artifactPath);
    fs.rmdirSync(temporaryRoot);
  }
}

function spawnVerifiedCleanMacArtifactSigner({ artifactBytes, signingKey, internalSha256,
  uid, gid, layout = LAYOUT, spawn = spawnSync, expectedRootUid = 0 } = {}) {
  invariant(Buffer.isBuffer(artifactBytes) && artifactBytes.length > 0
    && path.isAbsolute(signingKey || '') && HEX64.test(internalSha256 || '')
    && Number.isSafeInteger(uid) && uid > 0 && Number.isSafeInteger(gid) && gid > 0,
  'verified clean-Mac signer child request is invalid');
  const bytes = readAuthorityFile(layout.internalLauncher, 0o400, expectedRootUid,
    8 * 1024 * 1024);
  invariant(sha256(bytes) === internalSha256,
    'installed clean-Mac signer differs from the receipt-bound bytes');
  const before = fs.lstatSync(layout.internalLauncher);
  const descriptor = fs.openSync(layout.internalLauncher,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let artifactPipe;
  let result;
  try {
    const opened = fs.fstatSync(descriptor);
    invariant(opened.dev === before.dev && opened.ino === before.ino && opened.size === before.size
      && opened.uid === expectedRootUid && opened.nlink === 1 && (opened.mode & 0o777) === 0o400,
    'installed clean-Mac signer changed while opening execution FD');
    // A dedicated anonymous pipe is unavailable through spawnSync, so a root-
    // created, unlinked descriptor carries immutable artifact bytes to the child.
    const temporary = fs.mkdtempSync('/tmp/neryth-clean-mac-artifact-fd-');
    const temporaryPath = path.join(temporary, 'artifact');
    fs.writeFileSync(temporaryPath, artifactBytes, { flag: 'wx', mode: 0o600 });
    artifactPipe = fs.openSync(temporaryPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    fs.unlinkSync(temporaryPath);
    fs.rmdirSync(temporary);
    result = spawn(layout.node, ['-e', CHILD_BOOTSTRAP_SIGNER, layout.internalLauncher,
      internalSha256, String(uid), String(gid), '--sign-clean-mac-artifact', '--signing-key', signingKey], {
      encoding: 'utf8', shell: false, timeout: 60000, uid, gid,
      env: fixedEnvironment(uid, gid), stdio: ['ignore', 'pipe', 'pipe', descriptor, artifactPipe],
    });
  } finally {
    fs.closeSync(descriptor);
    if (artifactPipe !== undefined) fs.closeSync(artifactPipe);
  }
  invariant(result && result.status === 0,
    `verified non-root clean-Mac signer child failed: ${String(result?.stderr || '').trim()}`);
  const match = /^OWNER_CLEAN_MAC_SIGNATURE_BASE64=([A-Za-z0-9+/]+={0,2})$/m.exec(result.stdout || '');
  invariant(match, 'verified clean-Mac signer child returned no detached signature');
  const signature = Buffer.from(match[1], 'base64');
  invariant(signature.length > 0, 'verified clean-Mac signer child returned an empty signature');
  return signature;
}

function validateCleanMacArtifactInventory(value, { layout = LAYOUT, expectedRootUid = 0,
  reattestArtifact = null } = {}) {
  invariant(Array.isArray(value?.artifacts) && value.artifacts.length === REQUIRED_ARTIFACTS.length,
    'clean-Mac artifact inventory cardinality is invalid');
  for (let index = 0; index < REQUIRED_ARTIFACTS.length; index += 1) {
    const artifact = value.artifacts[index];
    const required = REQUIRED_ARTIFACTS[index];
    invariant(exactKeys(artifact, ['kind', 'path', 'sourcePath', 'sha256', 'bytes', 'mode',
      'uid', 'gid', 'dev', 'ino', 'nlink'])
      && artifact.kind === required.kind && artifact.path === layout[required.kind]
      && artifact.sourcePath === required.sourcePath && artifact.mode === required.mode
      && artifact.uid === expectedRootUid && Number.isSafeInteger(artifact.gid)
      && artifact.gid >= 0 && HEX64.test(artifact.sha256 || '')
      && Number.isSafeInteger(artifact.bytes) && artifact.bytes > 0
      && /^(0|[1-9][0-9]*)$/.test(artifact.dev || '')
      && /^(0|[1-9][0-9]*)$/.test(artifact.ino || '')
      && artifact.nlink === 1,
    `clean-Mac artifact inventory is invalid: ${required.kind}`);
    const observed = reattestArtifact ? reattestArtifact(artifact, required) : (() => {
      const bytes = readAuthorityFile(artifact.path, artifact.mode, expectedRootUid,
        artifactMaxBytes(required.kind));
      const stat = fs.lstatSync(artifact.path, { bigint: true });
      return { sha256: sha256(bytes), bytes: bytes.length, mode: Number(stat.mode & 0o777n),
        uid: Number(stat.uid), gid: Number(stat.gid), dev: stat.dev.toString(),
        ino: stat.ino.toString(), nlink: Number(stat.nlink) };
    })();
    invariant(['sha256', 'bytes', 'mode', 'uid', 'gid', 'dev', 'ino', 'nlink']
      .every((key) => observed[key] === artifact[key]),
    `clean-Mac installed artifact reattestation failed: ${required.kind}`);
  }
  return value.artifacts;
}

const CLEAN_MAC_CHECK_COMMANDS = Object.freeze({
  'install-receipt': LAYOUT.node,
  'bootstrap-signature': '/usr/bin/ssh-keygen',
  'root-install': SUDO,
  visudo: '/usr/sbin/visudo',
  'sudo-probe': SUDO,
  'runtime-sign': SUDO,
  'candidate-sign': SUDO,
  'dirty-checkout-rejected': LAYOUT.node,
  'install-interruption-recovered': LAYOUT.node,
  'repeat-sudo': SUDO,
});

const CLEAN_MAC_CHECK_NAMES = Object.freeze(['install-receipt', 'bootstrap-signature',
  'root-install', 'visudo', 'sudo-probe', 'runtime-sign', 'candidate-sign',
  'dirty-checkout-rejected', 'install-interruption-recovered', 'repeat-sudo']);

function buildCanonicalCleanMacCommandPlan({ expectedSha, cleanMacSourceTree,
  cleanMacSourceRoot = '/', layout = LAYOUT } = {}) {
  invariant(HEX40.test(expectedSha || '') && HEX40.test(cleanMacSourceTree || '')
    && path.isAbsolute(cleanMacSourceRoot) && path.normalize(cleanMacSourceRoot) === cleanMacSourceRoot,
    'canonical clean-Mac command plan release identity is invalid');
  const environment = { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' };
  const probe = [layout.publicLauncher, '--probe-authority', '--expected-sha', expectedSha];
  const internalProbe = [layout.internalLauncher, '--probe-authority', '--expected-sha', expectedSha];
  const outputRoot = layout.cleanMacWorkRoot;
  const commandSpecs = [
    { name: 'install-receipt', command: layout.node, argv: internalProbe,
      identity: 'root', cwd: cleanMacSourceRoot, environment,
      expectedStatus: 0, semanticPredicate: 'authority-probe-pass' },
    { name: 'bootstrap-signature', command: '/usr/bin/ssh-keygen',
      argv: ['-Y', 'verify', '-f', layout.installTrust, '-I', INSTALL_PRINCIPAL,
        '-n', INSTALL_NAMESPACE, '-s', layout.installSignature],
      identity: 'root', cwd: cleanMacSourceRoot, environment,
      expectedStatus: 0, semanticPredicate: 'install-sshsig-valid' },
    { name: 'root-install', command: SUDO, argv: ['-n', ...probe],
      identity: 'owner', cwd: cleanMacSourceRoot, environment,
      expectedStatus: 0, semanticPredicate: 'sudo-installed-authority-pass' },
    { name: 'visudo', command: VISUDO, argv: ['-cf', layout.sudoers],
      identity: 'root', cwd: cleanMacSourceRoot, environment,
      expectedStatus: 0, semanticPredicate: 'sudoers-syntax-valid' },
    { name: 'sudo-probe', command: SUDO, argv: ['-n', ...probe],
      identity: 'owner', cwd: cleanMacSourceRoot, environment,
      expectedStatus: 0, semanticPredicate: 'sudo-noninteractive-pass' },
    { name: 'runtime-sign', command: SUDO,
      argv: ['-n', layout.publicLauncher, '--runtime-acceptance', '--expected-sha', expectedSha,
        '--observation', layout.cleanMacRuntimeObservation, '--output-root', outputRoot,
        '--signing-key', layout.cleanMacRuntimeSigningKey],
      identity: 'owner', cwd: cleanMacSourceRoot, environment,
      expectedStatus: 0, semanticPredicate: 'runtime-receipt-signature-published' },
    { name: 'candidate-sign', command: SUDO,
      argv: ['-n', layout.publicLauncher, '--candidate-receipt', '--expected-sha', expectedSha,
        '--observation', layout.cleanMacCandidateReceipt, '--output-root', outputRoot,
        '--signing-key', layout.cleanMacCandidateSigningKey],
      identity: 'owner', cwd: cleanMacSourceRoot, environment,
      expectedStatus: 0, semanticPredicate: 'candidate-receipt-signature-published' },
    { name: 'dirty-checkout-rejected', command: layout.node,
      argv: [layout.internalLauncher, '--probe-clean-mac-negative', 'dirty-checkout-rejected',
        '--expected-sha', expectedSha],
      identity: 'root', cwd: cleanMacSourceRoot, environment,
      expectedStatus: 0, semanticPredicate: 'fixed-negative-probe-pass' },
    { name: 'install-interruption-recovered', command: layout.node,
      argv: [layout.internalLauncher, '--probe-clean-mac-negative', 'install-interruption-recovered',
        '--expected-sha', expectedSha],
      identity: 'root', cwd: cleanMacSourceRoot, environment,
      expectedStatus: 0, semanticPredicate: 'fixed-negative-probe-pass' },
    { name: 'repeat-sudo', command: SUDO, argv: ['-n', ...probe],
      identity: 'owner', cwd: cleanMacSourceRoot, environment,
      expectedStatus: 0, semanticPredicate: 'sudo-repeat-pass' },
  ];
  return { schemaVersion: 2, kind: 'neryth-canonical-clean-mac-authority-command-plan',
    releaseSha: expectedSha, sourceTree: cleanMacSourceTree, commandSpecs };
}

function validateCanonicalCleanMacCommandPlan(value, { expectedSha, cleanMacSourceTree,
  cleanMacSourceRoot = '/', layout = LAYOUT } = {}) {
  const canonical = buildCanonicalCleanMacCommandPlan({ expectedSha, cleanMacSourceTree,
    cleanMacSourceRoot, layout });
  invariant(value && canonicalBytes(value).equals(canonicalBytes(canonical)),
    'clean-Mac command plan is not the canonical trusted semantic plan');
  return value;
}

function validateCleanMacCheckCommand(name, command) {
  invariant(CLEAN_MAC_CHECK_COMMANDS[name] === command,
    `clean-Mac integration command authority is invalid: ${name}`);
  return command;
}

function buildCleanMacAuthorityArtifact({ expectedSha, cleanMacSourceTree, ownerUid, ownerGid,
  commandSpecs = null, run = spawnSync, layout = LAYOUT, expectedRootUid = 0,
  cleanMacSourceRoot = fs.realpathSync(process.cwd()), nowMs = Date.now(),
  reattestArtifact = null } = {}) {
  const canonicalPlan = buildCanonicalCleanMacCommandPlan({ expectedSha, cleanMacSourceTree,
    cleanMacSourceRoot, layout });
  if (commandSpecs !== null) validateCanonicalCleanMacCommandPlan({ ...canonicalPlan, commandSpecs },
    { expectedSha, cleanMacSourceTree, cleanMacSourceRoot, layout });
  const specs = canonicalPlan.commandSpecs;
  invariant(HEX40.test(expectedSha || '') && HEX40.test(cleanMacSourceTree || '')
    && Number.isSafeInteger(ownerUid) && ownerUid > 0
    && Number.isSafeInteger(ownerGid) && ownerGid > 0
    && specs.length === CLEAN_MAC_CHECK_NAMES.length,
  'clean-Mac integration execution request is invalid');
  const checks = specs.map((spec, index) => {
    invariant(exactKeys(spec, ['name', 'command', 'argv', 'identity', 'cwd', 'environment', 'expectedStatus',
      'semanticPredicate'])
      && spec.name === CLEAN_MAC_CHECK_NAMES[index] && path.isAbsolute(spec.command || '')
      && Array.isArray(spec.argv) && spec.argv.every((value) => typeof value === 'string')
      && ['root', 'owner'].includes(spec.identity) && spec.cwd === cleanMacSourceRoot
      && JSON.stringify(spec.environment) === JSON.stringify(canonicalPlan.commandSpecs[index].environment)
      && spec.expectedStatus === 0
      && typeof spec.semanticPredicate === 'string',
    `clean-Mac integration command is invalid: ${CLEAN_MAC_CHECK_NAMES[index]}`);
    validateCleanMacCheckCommand(spec.name, spec.command);
    const privilege = spec.identity === 'owner' ? { uid: ownerUid, gid: ownerGid } : {};
    const input = spec.name === 'bootstrap-signature'
      ? readAuthorityFile(layout.installReceipt, 0o400, expectedRootUid, 4 * 1024 * 1024)
      : undefined;
    const result = run(spec.command, spec.argv, { shell: false, encoding: null, timeout: 30000,
      cwd: spec.cwd, input, ...privilege,
      env: { ...spec.environment, NERYTH_OWNER_UID: String(ownerUid),
        NERYTH_OWNER_GID: String(ownerGid) } });
    invariant(result && result.status === 0
      && Buffer.isBuffer(result.stdout) && Buffer.isBuffer(result.stderr),
    `clean-Mac integration command failed: ${spec.name}`);
    if (['install-receipt', 'root-install', 'sudo-probe', 'repeat-sudo'].includes(spec.name)) {
      invariant(result.stdout.equals(Buffer.from(
        `OWNER_RUNTIME_AUTHORITY_PROBE status=PASS release=${expectedSha}\n`)),
      `clean-Mac integration semantic result failed: ${spec.name}`);
    }
    if (spec.name === 'runtime-sign') invariant(result.stdout.toString('utf8')
      .startsWith('OWNER_RUNTIME_ATTESTATION status=PASS kind=runtime-acceptance sha='),
    'clean-Mac runtime signing semantic result failed');
    if (spec.name === 'candidate-sign') invariant(result.stdout.toString('utf8')
      .startsWith('OWNER_RUNTIME_ATTESTATION status=PASS kind=candidate-receipt sha='),
    'clean-Mac candidate signing semantic result failed');
    if (['dirty-checkout-rejected', 'install-interruption-recovered'].includes(spec.name)) {
      invariant(result.stdout.equals(Buffer.from(
        `OWNER_CLEAN_MAC_NEGATIVE_PROBE status=PASS probe=${spec.name} release=${expectedSha}\n`)),
      `clean-Mac negative probe semantic result failed: ${spec.name}`);
    }
    return { name: spec.name, status: 'PASS', command: spec.command,
      argv: spec.argv, identity: spec.identity, cwd: spec.cwd, environment: spec.environment,
      expectedStatus: 0,
      semanticPredicate: spec.semanticPredicate,
      argvSha256: sha256(canonicalBytes({ argv: spec.argv })), exitStatus: result.status,
      stdoutSha256: sha256(result.stdout), stderrSha256: sha256(result.stderr) };
  });
  const artifacts = REQUIRED_ARTIFACTS.map((required) => {
    const observed = reattestArtifact ? reattestArtifact(null, required) : (() => {
      const bytes = readAuthorityFile(layout[required.kind], required.mode, expectedRootUid,
        artifactMaxBytes(required.kind));
      const stat = fs.lstatSync(layout[required.kind], { bigint: true });
      return { sha256: sha256(bytes), bytes: bytes.length, mode: Number(stat.mode & 0o777n),
        uid: Number(stat.uid), gid: Number(stat.gid), dev: stat.dev.toString(),
        ino: stat.ino.toString(), nlink: Number(stat.nlink) };
    })();
    return { kind: required.kind, path: layout[required.kind], sourcePath: required.sourcePath,
      ...observed };
  });
  const value = { schemaVersion: 3, kind: 'neryth-clean-mac-owner-authority-integration',
    releaseSha: expectedSha, sourceTree: cleanMacSourceTree, sourceRoot: cleanMacSourceRoot,
    platform: 'darwin',
    executedAt: new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, 'Z'), rootUid: expectedRootUid,
    ownerUid, ownerGid, checks, artifacts };
  validateCleanMacArtifactInventory(value, { layout, expectedRootUid,
    reattestArtifact: (artifact) => artifact });
  return value;
}

function parseCleanMacArtifactBuildArgv(argv) {
  invariant(Array.isArray(argv) && argv.length === 11
    && argv[0] === '--build-clean-mac-authority-artifact',
  'clean-Mac authority artifact build argv is invalid');
  const option = (name) => {
    const index = argv.indexOf(name);
    invariant(index > 0 && index % 2 === 1 && argv.indexOf(name, index + 1) === -1,
      `clean-Mac authority artifact build option is invalid: ${name}`);
    return argv[index + 1];
  };
  const result = { expectedSha: option('--expected-sha'), cleanMacSourceTree: option('--source-tree'),
    artifactPath: option('--artifact'),
    signaturePath: option('--signature'), signingKey: option('--signing-key') };
  invariant(HEX40.test(result.expectedSha || '') && HEX40.test(result.cleanMacSourceTree || '')
    && [result.artifactPath, result.signaturePath, result.signingKey]
      .every((value) => path.isAbsolute(value || '') && path.normalize(value) === value)
    && result.artifactPath === LAYOUT.cleanMacArtifact
    && result.signaturePath === LAYOUT.cleanMacSignature,
  'clean-Mac authority artifact build paths or release are invalid');
  return result;
}

function publishCleanMacAuthorityArtifact({ request, ownerUid, ownerGid, verified,
  layout = LAYOUT, expectedRootUid = 0, spawn = spawnSync } = {}) {
  invariant(request && Number.isSafeInteger(ownerUid) && ownerUid > 0
    && Number.isSafeInteger(ownerGid) && ownerGid > 0
    && verified?.receipt?.sourceTree === request.cleanMacSourceTree,
  'clean-Mac authority publication request is invalid');
  const cleanMacSourceRoot = fs.realpathSync(process.cwd());
  const plan = buildCanonicalCleanMacCommandPlan({ expectedSha: request.expectedSha,
    cleanMacSourceTree: request.cleanMacSourceTree, cleanMacSourceRoot, layout });
  validateCanonicalCleanMacCommandPlan(plan, { expectedSha: request.expectedSha,
    cleanMacSourceTree: request.cleanMacSourceTree, cleanMacSourceRoot, layout });
  const planBytes = canonicalBytes(plan);
  const commandPlanSha256 = sha256(planBytes);
  let artifact;
  let journal;
  if (fs.existsSync(layout.cleanMacJournal)) {
    const journalBytes = readAuthorityFile(layout.cleanMacJournal, 0o600, expectedRootUid,
      4 * 1024 * 1024);
    try { journal = JSON.parse(journalBytes); } catch { throw new Error('clean-Mac publication journal is not JSON'); }
    invariant(canonicalBytes(journal).equals(journalBytes)
      && exactKeys(journal, journal.state === 'intent-durable'
        ? ['schemaVersion', 'kind', 'releaseSha', 'sourceTree', 'commandPlanSha256',
          'artifactPath', 'signaturePath', 'artifactSha256', 'artifact', 'state']
        : ['schemaVersion', 'kind', 'releaseSha', 'sourceTree', 'commandPlanSha256',
          'artifactPath', 'signaturePath', 'artifactSha256', 'artifact', 'state', 'signatureSha256'])
      && journal.schemaVersion === 1 && journal.kind === 'neryth-clean-mac-authority-publication'
      && journal.releaseSha === request.expectedSha && journal.sourceTree === request.cleanMacSourceTree
      && journal.commandPlanSha256 === commandPlanSha256
      && journal.artifactPath === request.artifactPath && journal.signaturePath === request.signaturePath
      && HEX64.test(journal.artifactSha256 || '')
      && ['intent-durable', 'published'].includes(journal.state),
    'clean-Mac publication journal is foreign');
    artifact = journal.artifact;
  } else {
    artifact = buildCleanMacAuthorityArtifact({ expectedSha: request.expectedSha,
      cleanMacSourceTree: request.cleanMacSourceTree, ownerUid, ownerGid,
      cleanMacSourceRoot, layout, expectedRootUid, run: spawn });
    const artifactBytes = canonicalBytes(artifact);
    journal = { schemaVersion: 1, kind: 'neryth-clean-mac-authority-publication',
      releaseSha: request.expectedSha, sourceTree: request.cleanMacSourceTree,
      commandPlanSha256, artifactPath: request.artifactPath, signaturePath: request.signaturePath,
      artifactSha256: sha256(artifactBytes), artifact, state: 'intent-durable' };
    writeAuthorityFileNoReplace(layout.cleanMacJournal, canonicalBytes(journal), 0o600, expectedRootUid);
  }
  const artifactBytes = canonicalBytes(artifact);
  invariant(journal.artifactSha256 === sha256(artifactBytes),
    'clean-Mac publication journal artifact changed');
  const internal = verified.receipt.artifacts.find((entry) => entry.kind === 'internalLauncher');
  invariant(internal && HEX64.test(internal.sha256 || ''),
    'clean-Mac installed signer receipt binding is absent');
  let signatureBytes;
  if (fs.existsSync(request.signaturePath)) {
    signatureBytes = readAuthorityFile(request.signaturePath, 0o600, expectedRootUid,
      artifactMaxBytes('installSignature'));
    if (journal.state === 'published') invariant(journal.signatureSha256 === sha256(signatureBytes),
      'published clean-Mac signature changed');
  } else signatureBytes = spawnVerifiedCleanMacArtifactSigner({ artifactBytes,
    signingKey: request.signingKey, internalSha256: internal.sha256,
    uid: ownerUid, gid: ownerGid, layout, spawn, expectedRootUid });
  if (fs.existsSync(request.artifactPath)) {
    invariant(readAuthorityFile(request.artifactPath, 0o600, expectedRootUid,
      2 * 1024 * 1024).equals(artifactBytes),
    'published clean-Mac artifact differs from durable intent');
  } else writeAuthorityFileNoReplace(request.artifactPath, artifactBytes, 0o600, expectedRootUid);
  if (!fs.existsSync(request.signaturePath)) {
    writeAuthorityFileNoReplace(request.signaturePath, signatureBytes, 0o600, expectedRootUid);
  }
  verifyCleanMacAuthorityArtifact({ artifactPath: request.artifactPath,
    signaturePath: request.signaturePath, trustRootPath: layout.installTrust,
    expectedSha: request.expectedSha, expectedUid: expectedRootUid, expectedRootUid,
    expectedOwnerUid: ownerUid, expectedOwnerGid: ownerGid, spawn });
  if (journal.state !== 'published') {
    journal = { ...journal, state: 'published', signatureSha256: sha256(signatureBytes) };
    atomicReplaceAuthorityFile(layout.cleanMacJournal, canonicalBytes(journal), 0o600, expectedRootUid);
  }
  return { artifact, artifactSha256: sha256(artifactBytes), signatureSha256: sha256(signatureBytes) };
}

function verifyCleanMacAuthorityArtifact({ artifactPath, signaturePath, trustRootPath,
  expectedSha, expectedUid = process.getuid(), spawn = spawnSync,
  expectedRootUid = 0, verifySignature = null, nowMs = Date.now(),
  reattestArtifact = null, expectedOwnerUid = null, expectedOwnerGid = null,
  layout = LAYOUT } = {}) {
  invariant(HEX40.test(expectedSha || '') && [artifactPath, signaturePath, trustRootPath]
    .every((value) => path.isAbsolute(value || '') && path.normalize(value) === value),
  'clean-Mac authority artifact request is invalid');
  const bytes = readAuthorityFile(artifactPath, 0o600, expectedUid, 2 * 1024 * 1024);
  const signature = readAuthorityFile(signaturePath, 0o600, expectedUid,
    artifactMaxBytes('installSignature'));
  const trust = readAuthorityFile(trustRootPath, 0o400, expectedRootUid,
    artifactMaxBytes('installTrust'));
  let value;
  try { value = JSON.parse(bytes); } catch { throw new Error('clean-Mac authority artifact is not JSON'); }
  const canonicalPlan = buildCanonicalCleanMacCommandPlan({ expectedSha,
    cleanMacSourceTree: value?.sourceTree, cleanMacSourceRoot: value?.sourceRoot, layout });
  invariant(canonicalBytes(value).equals(bytes)
    && exactKeys(value, ['schemaVersion', 'kind', 'releaseSha', 'sourceTree', 'sourceRoot', 'platform', 'executedAt',
      'rootUid', 'ownerUid', 'ownerGid', 'checks', 'artifacts'])
    && value.schemaVersion === 3 && value.kind === 'neryth-clean-mac-owner-authority-integration'
    && value.releaseSha === expectedSha && value.platform === 'darwin'
    && path.isAbsolute(value.sourceRoot || '') && path.normalize(value.sourceRoot) === value.sourceRoot
    && HEX40.test(value.sourceTree || '') && value.rootUid === expectedRootUid
    && Number.isSafeInteger(value.ownerUid) && value.ownerUid > 0
    && Number.isSafeInteger(value.ownerGid) && value.ownerGid > 0
    && (expectedOwnerUid === null || value.ownerUid === expectedOwnerUid)
    && (expectedOwnerGid === null || value.ownerGid === expectedOwnerGid)
    && Number.isFinite(Date.parse(value.executedAt))
    && Math.abs(nowMs - Date.parse(value.executedAt)) <= 15 * 60 * 1000
    && Array.isArray(value.checks) && value.checks.length === CLEAN_MAC_CHECK_NAMES.length
    && value.checks.every((check, index) => exactKeys(check,
      ['name', 'status', 'command', 'argv', 'identity', 'cwd', 'environment', 'expectedStatus', 'semanticPredicate',
        'argvSha256', 'exitStatus', 'stdoutSha256', 'stderrSha256'])
      && check.name === CLEAN_MAC_CHECK_NAMES[index] && check.status === 'PASS'
      && check.command === canonicalPlan.commandSpecs[index].command
      && JSON.stringify(check.argv) === JSON.stringify(canonicalPlan.commandSpecs[index].argv)
      && check.identity === canonicalPlan.commandSpecs[index].identity
      && check.cwd === canonicalPlan.commandSpecs[index].cwd
      && JSON.stringify(check.environment) === JSON.stringify(canonicalPlan.commandSpecs[index].environment)
      && check.expectedStatus === 0 && check.exitStatus === 0
      && check.semanticPredicate === canonicalPlan.commandSpecs[index].semanticPredicate
      && check.argvSha256 === sha256(canonicalBytes({ argv: check.argv }))
      && HEX64.test(check.stdoutSha256 || '')
      && HEX64.test(check.stderrSha256 || '')),
  'clean-Mac authority integration artifact is incomplete');
  validateCleanMacArtifactInventory(value, { layout, expectedRootUid, reattestArtifact });
  if (verifySignature) invariant(verifySignature(bytes, signature, trust, value) === true,
    'clean-Mac authority integration artifact signature failed');
  else {
    const signatureDescriptor = fs.openSync(signaturePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const trustDescriptor = fs.openSync(trustRootPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let result;
    try {
      result = spawn('/usr/bin/ssh-keygen', ['-Y', 'verify', '-f', '/dev/fd/4',
        '-I', INSTALL_PRINCIPAL, '-n', INSTALL_NAMESPACE, '-s', '/dev/fd/3'], {
        input: bytes, shell: false, encoding: 'utf8', timeout: 10000,
        env: { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' },
        stdio: ['pipe', 'pipe', 'pipe', signatureDescriptor, trustDescriptor] });
    } finally {
      fs.closeSync(signatureDescriptor); fs.closeSync(trustDescriptor);
    }
    invariant(result.status === 0, 'clean-Mac authority integration artifact signature failed');
  }
  return value;
}

function parseCleanMacArtifactArgv(argv) {
  invariant(Array.isArray(argv) && argv.length === 9
    && argv[0] === '--verify-clean-mac-authority-artifact',
  'clean-Mac authority artifact argv is invalid');
  const option = (name) => {
    const index = argv.indexOf(name);
    invariant(index > 0 && index % 2 === 1 && argv.indexOf(name, index + 1) === -1,
      `clean-Mac authority artifact option is invalid: ${name}`);
    return argv[index + 1];
  };
  const result = { artifactPath: option('--artifact'), signaturePath: option('--signature'),
    trustRootPath: option('--trust-root'), expectedSha: option('--expected-sha') };
  invariant(result.artifactPath === LAYOUT.cleanMacArtifact
    && result.signaturePath === LAYOUT.cleanMacSignature
    && result.trustRootPath === LAYOUT.installTrust && HEX40.test(result.expectedSha || ''),
  'clean-Mac authority artifact paths or release are not fixed');
  return result;
}

function probeOwnerRuntimeAuthority(argv, options = {}) {
  invariant(Array.isArray(argv) && argv.length === 3 && argv[0] === '--probe-authority'
    && argv[1] === '--expected-sha' && HEX40.test(argv[2] || ''),
  'owner authority probe argv is invalid');
  const env = options.env || process.env;
  const runtimeProcess = options.runtimeProcess || process;
  const environment = assertLauncherEnvironment(env);
  invariant(runtimeProcess.getuid() === (options.expectedRootUid ?? 0),
    'owner authority probe is not root');
  const verified = (options.verifyInstall || verifyOwnerRuntimeInstall)({
    expectedSha: argv[2], sourceRoot: options.sourceRoot || fs.realpathSync(process.cwd()),
    ownerUid: environment.ownerUid, ownerGid: environment.ownerGid,
    layout: options.layout || LAYOUT, expectedRootUid: options.expectedRootUid ?? 0,
    nowMs: options.nowMs || Date.now(), spawn: options.spawn || spawnSync,
  });
  return Object.freeze({ releaseSha: argv[2], receiptSha256: verified.receiptSha256,
    ownerUid: environment.ownerUid, ownerGid: environment.ownerGid });
}

function probeCleanMacNegative(argv, options = {}) {
  invariant(Array.isArray(argv) && argv.length === 4 && argv[0] === '--probe-clean-mac-negative'
    && ['dirty-checkout-rejected', 'install-interruption-recovered'].includes(argv[1])
    && argv[2] === '--expected-sha' && HEX40.test(argv[3] || ''),
  'clean-Mac negative probe argv is invalid');
  const runtimeProcess = options.runtimeProcess || process;
  const expectedRootUid = options.expectedRootUid ?? 0;
  const layout = options.layout || LAYOUT;
  invariant(runtimeProcess.getuid() === expectedRootUid,
    'clean-Mac negative probe is not root authority');
  const environment = assertLauncherEnvironment(options.env || process.env);
  if (argv[1] === 'dirty-checkout-rejected') {
    const stat = fs.lstatSync(layout.cleanMacDirtySource);
    invariant(stat.isDirectory() && !stat.isSymbolicLink(),
      'fixed dirty checkout probe directory is absent or unsafe');
    let rejected = false;
    try {
      (options.verifyInstall || verifyOwnerRuntimeInstall)({ expectedSha: argv[3],
        sourceRoot: fs.realpathSync(layout.cleanMacDirtySource), ownerUid: environment.ownerUid,
        ownerGid: environment.ownerGid, layout, expectedRootUid,
        spawn: options.spawn || spawnSync });
    } catch { rejected = true; }
    invariant(rejected, 'fixed dirty checkout was not rejected');
  } else {
    invariant(!fs.existsSync(layout.installJournal),
      'interrupted install journal remains unresolved');
    (options.verifyInstall || verifyOwnerRuntimeInstall)({ expectedSha: argv[3],
      sourceRoot: options.sourceRoot || fs.realpathSync(process.cwd()),
      ownerUid: environment.ownerUid, ownerGid: environment.ownerGid,
      layout, expectedRootUid, spawn: options.spawn || spawnSync });
  }
  return { releaseSha: argv[3], probe: argv[1] };
}

function executeVerifiedOwnerProducer(argv, { sourceRoot = fs.realpathSync(process.cwd()),
  layout = LAYOUT, expectedRootUid = 0, nowMs = Date.now(), env = process.env,
  runtimeProcess = process, spawn = spawnSync, verifyInstall = verifyOwnerRuntimeInstall,
  spawnProducer = spawnVerifiedProducer,
  clearSupplementaryGroups = () => runtimeProcess.setgroups([]) } = {}) {
  const environment = assertLauncherEnvironment(env);
  invariant(runtimeProcess.getuid() === expectedRootUid,
    'owner launcher internal verifier is not root authority');
  const expectedSha = expectedShaFromArgv(argv);
  const verified = verifyInstall({ expectedSha, sourceRoot, ownerUid: environment.ownerUid,
    ownerGid: environment.ownerGid, layout, expectedRootUid, nowMs, spawn });
  const authority = Object.freeze({ schemaVersion: 1, kind: 'neryth-owner-runtime-launch-authority',
    releaseSha: expectedSha, sourceTree: verified.receipt.sourceTree,
    installReceiptSha256: verified.receiptSha256, ownerUid: verified.ownerUid,
    ownerGid: verified.ownerGid, producerSha256: sha256(verified.producerBytes),
    adminSignerSha256: sha256(verified.adminSignerBytes), toolSha256: verified.toolSha256 });
  clearSupplementaryGroups();
  return spawnProducer({ argv, authority, producerSha256: sha256(verified.producerBytes),
    adminSignerSha256: sha256(verified.adminSignerBytes), uid: verified.ownerUid,
    gid: verified.ownerGid, layout, spawn, expectedRootUid });
}

function main(argv = process.argv.slice(2)) {
  invariant(process.platform === 'darwin', 'owner launcher is restricted to the owner Mac');
  const bootstrap = argv[0] === '--bootstrap-install-authority';
  const receiptBuild = argv[0] === '--build-install-receipt';
  const receiptSign = argv[0] === '--sign-install-receipt';
  const cleanMacArtifactBuild = argv[0] === '--build-clean-mac-authority-artifact';
  const cleanMacArtifact = argv[0] === '--verify-clean-mac-authority-artifact';
  invariant(__filename === LAYOUT.internalLauncher || bootstrap || receiptBuild || cleanMacArtifact,
    'owner launcher must execute from the fixed installed internal path');
  if (receiptBuild) {
    invariant(process.getuid() > 0, 'owner install receipt builder refuses root authority');
    const request = parseReceiptBuildArgv(argv);
    const result = publishOwnerRuntimeInstallReceipt({ ...request, expectedUid: process.getuid(),
      ownerGid: process.getgid() });
    process.stdout.write(`OWNER_RUNTIME_INSTALL_RECEIPT status=PASS sha256=${sha256(result.receiptBytes)}\n`);
    return result;
  }
  if (receiptSign) {
    invariant(__filename === LAYOUT.internalLauncher,
      'bootstrap receipt signing is reachable only through the installed root-trusted authority');
    const environment = assertLauncherEnvironment();
    invariant(process.getuid() === 0, 'owner bootstrap receipt signer root verifier is not root');
    process.setgroups([]);
    return spawnVerifiedBootstrapSigner({ argv, uid: environment.ownerUid,
      gid: environment.ownerGid });
  }
  if (cleanMacArtifactBuild) {
    invariant(__filename === LAYOUT.internalLauncher,
      'clean-Mac artifact construction is reachable only through installed authority');
    const environment = assertLauncherEnvironment();
    invariant(process.getuid() === 0, 'clean-Mac artifact builder is not root');
    const request = parseCleanMacArtifactBuildArgv(argv);
    const verified = verifyOwnerRuntimeInstall({ expectedSha: request.expectedSha,
      sourceRoot: fs.realpathSync(process.cwd()), ownerUid: environment.ownerUid,
      ownerGid: environment.ownerGid });
    process.setgroups([]);
    const result = publishCleanMacAuthorityArtifact({ request,
      ownerUid: environment.ownerUid, ownerGid: environment.ownerGid, verified });
    process.stdout.write(`OWNER_CLEAN_MAC_AUTHORITY status=PASS sha256=${result.artifactSha256}\n`);
    return result;
  }
  if (cleanMacArtifact) {
    const expectedRootUid = 0;
    const environment = assertLauncherEnvironment();
    invariant(process.getuid() === expectedRootUid,
      'clean-Mac authority artifact verifier is not root');
    return verifyCleanMacAuthorityArtifact({ ...parseCleanMacArtifactArgv(argv),
      expectedUid: expectedRootUid, expectedRootUid,
      expectedOwnerUid: environment.ownerUid, expectedOwnerGid: environment.ownerGid });
  }
  if (bootstrap) {
    const environment = assertLauncherEnvironment();
    invariant(process.getuid() === 0, 'owner authority bootstrap installer is not root');
    const request = parseBootstrapInstallArgv(argv);
    if (!fs.existsSync(request.stagedSignaturePath)) {
      bootstrapSignInstallReceipt(request, environment.ownerUid, environment.ownerGid);
    }
    const result = installOwnerRuntimeAuthority({ ...request, ownerUid: environment.ownerUid,
      ownerGid: environment.ownerGid });
    process.stdout.write(`OWNER_RUNTIME_AUTHORITY_INSTALL status=PASS artifacts=${result.artifactCount}\n`);
    return result;
  }
  if (argv[0] === '--install-authority') {
    const environment = assertLauncherEnvironment();
    invariant(process.getuid() === 0, 'owner authority installer is not root');
    const request = parseInstallArgv(argv);
    const result = installOwnerRuntimeAuthority({ ...request, ownerUid: environment.ownerUid,
      ownerGid: environment.ownerGid });
    process.stdout.write(`OWNER_RUNTIME_AUTHORITY_INSTALL status=PASS artifacts=${result.artifactCount}\n`);
    return result;
  }
  if (argv[0] === '--probe-authority') {
    const result = probeOwnerRuntimeAuthority(argv);
    process.stdout.write(`OWNER_RUNTIME_AUTHORITY_PROBE status=PASS release=${result.releaseSha}\n`);
    return result;
  }
  if (argv[0] === '--probe-clean-mac-negative') {
    const result = probeCleanMacNegative(argv);
    process.stdout.write(`OWNER_CLEAN_MAC_NEGATIVE_PROBE status=PASS probe=${result.probe} release=${result.releaseSha}\n`);
    return result;
  }
  return executeVerifiedOwnerProducer(argv);
}

if (require.main === module) {
  try { main(); } catch (error) {
    process.stderr.write(`ERROR: ${String(error.message).replace(/[\r\n]/g, ' ')}\n`);
    process.exitCode = 1;
  }
}

module.exports = { BOOTSTRAP_ARTIFACT_MAX_BYTES, CLEAN_MAC_CHECK_COMMANDS, INSTALL_NAMESPACE, INSTALL_PRINCIPAL, LAYOUT, REQUIRED_ARTIFACTS,
  CHILD_BOOTSTRAP, CHILD_BOOTSTRAP_SIGNER, assertLauncherEnvironment, atomicReplaceAuthorityFile,
  bootstrapSignInstallReceipt, buildCanonicalCleanMacCommandPlan, buildCleanMacAuthorityArtifact,
  buildOwnerRuntimeInstallReceipt,
  collectOwnerRuntimeInstallArtifacts,
  executeVerifiedOwnerProducer, installOwnerRuntimeAuthority, ownerSudoersBytes,
  parseBootstrapInstallArgv, parseBootstrapReceiptSignArgv, parseCleanMacArtifactArgv,
  parseCleanMacArtifactBuildArgv,
  parseInstallArgv, parseReceiptBuildArgv,
  probeCleanMacNegative, probeOwnerRuntimeAuthority, publishOwnerRuntimeInstallReceipt,
  recoverOwnerRuntimeInstall,
  publishBootstrapInstallSignature, publishCleanMacAuthorityArtifact, recoverBootstrapInstallSignature,
  signCleanMacAuthorityArtifactBytes, spawnVerifiedBootstrapSigner,
  spawnVerifiedBootstrapSignerBytes, spawnVerifiedCleanMacArtifactSigner,
  validateCanonicalCleanMacCommandPlan, validateCleanMacArtifactInventory,
  validateCleanMacCheckCommand, verifyCleanMacAuthorityArtifact,
  sha256, spawnVerifiedProducer, validateReceipt,
  verifyInstallSignature, verifyOwnerRuntimeInstall, verifyOwnerSudoersBytes,
  verifyStagedInstallSignature };
