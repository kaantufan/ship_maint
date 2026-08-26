#!/usr/bin/env node
'use strict';

/*
 * Host-side AI release evaluator controller. Keep this file Node-stdlib-only:
 * it verifies the exact clean Git candidate before loading any project module.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const SHA40 = /^[0-9a-f]{40}$/;
const SHA64 = /^[0-9a-f]{64}$/;
const IMAGE_ID = /^sha256:[0-9a-f]{64}$/;
const SAFE_DB_ID = /^[a-z_][a-z0-9_]{0,62}$/;
const TRUSTED_GIT_PATH = process.platform === 'darwin'
  ? '/Library/Developer/CommandLineTools/usr/bin/git'
  : '/usr/bin/git';
const RELEASE_ATTESTATION = 'ai-quality-release-attestation.json';
const RUNNER_RECEIPT = 'runner-runtime-receipt.json';
const RUNNER_INVENTORY = 'runner-dependency-inventory.json';
const RUNNER_SBOM = 'runner-sbom.cdx.json';
const RUNNER_APK_INVENTORY = 'runner-apk-installed.txt';
const RUNNER_PRISMA_ENGINE_INVENTORY = 'runner-prisma-engine-inventory.json';
const RUNNER_BUILD_RECEIPT = 'runner-image-build-receipt.json';
const PRODUCTION_WRAPPER = '/opt/neryth/bin/neryth-ai-eval-release-v1';
const PRODUCTION_NODE = '/opt/neryth/bin/node-22.13.0';
const PRODUCTION_CONTROLLER = '/opt/neryth/libexec/neryth-ai-eval-release-v1.cjs';
const PRODUCTION_CONTROLLER_BUILD_RECEIPT =
  '/private/etc/neryth/ai-quality/controller-build-receipt.json';
const PRODUCTION_COMPILER = '/usr/bin/clang';
const PRODUCTION_DOCKER_AUTHORITY = '/private/etc/neryth/ai-quality/docker-authority.json';
const PRODUCTION_DOCKER_CONFIG = '/private/etc/neryth/ai-quality/docker-config';
const PRODUCTION_ALLOWED_SIGNERS = '/private/etc/neryth/ai-quality/allowed_signers';
const PRODUCTION_SOURCE_ROOT = '/opt/neryth/source';
const DEDICATED_DOCKER_TRANSPORT = 'dedicated-colima-service-v1';
const DEDICATED_DOCKER_SERVICE_USER = '_neryth_ai_eval';
const DEDICATED_DOCKER_SERVICE_GROUP = '_neryth_ai_eval';
const DEDICATED_DOCKER_ENDPOINT =
  'unix:///private/var/lib/neryth-ai-eval/.colima/neryth-staging/docker.sock';
const DEDICATED_SERVICE_HOME = '/private/var/lib/neryth-ai-eval';
const DEDICATED_SERVICE_TMP = '/private/var/lib/neryth-ai-eval/tmp';
const RUNTIME_STATE_ROOT_PREFIX = 'neryth-ai-eval-state-v1';
const CONTROLLER_REPOSITORY_PATH = 'backend/scripts/run-ai-eval-release.cjs';
const RUNNER_SOURCE_FILES = Object.freeze([
  'scripts/ai-eval-host-installer-v1.cjs',
  'scripts/staging-gate-host-installer.cjs',
  'backend/scripts/ai-eval-runner-contract.cjs',
  'backend/scripts/ai-eval-runner-entrypoint.cjs',
  'backend/scripts/ai-eval-egress-proxy.cjs',
  'backend/scripts/ai-eval-proxy-bootstrap.cjs',
  'backend/scripts/ai-eval-release-wrapper.c',
  'backend/scripts/ai-eval-manual-seed-manifest.json',
  'backend/scripts/ai-eval-apk-lock.json',
  'backend/scripts/ai-eval-prisma-engine-lock.json',
  'backend/scripts/ai-eval-runner.Dockerfile',
  CONTROLLER_REPOSITORY_PATH,
  'backend/scripts/run-manual-rag-eval.ts',
  'backend/src/config/aiConfig.ts',
  'backend/src/services/ai/aiProviderService.ts',
  'backend/src/services/ai/chatService.ts',
  'backend/src/services/ai/costTracker.ts',
  'backend/src/services/ai/promptBudget.ts',
  'backend/src/services/ai/quotaService.ts',
  'backend/src/services/ai/ragPipeline.ts',
  'backend/src/services/ai/ragService.ts',
  'backend/src/services/ai/embeddingService.ts',
  'backend/src/services/ai/evaluation/ragEvaluator.ts',
  'backend/src/services/ai/evaluation/qualityGate.ts',
  'backend/src/services/ai/evaluation/releaseTrust.ts',
  'backend/src/services/ai/evaluation/manualCorpusManifest.ts',
  'backend/package.json', 'backend/package-lock.json', 'backend/prisma/schema.prisma',
  'shared/package.json', 'shared/package-lock.json',
]);
const ARTIFACT_FILES = Object.freeze([
  'evaluation-report.json',
  'question-evidence.json',
  'product-chat-evidence.json',
  'ai-quality-gate-evidence.json',
  'worker-cleanup-receipt.json',
  'cleanup-receipt.json',
  RUNNER_RECEIPT,
  RUNNER_INVENTORY,
  RUNNER_SBOM,
  RUNNER_APK_INVENTORY,
  RUNNER_PRISMA_ENGINE_INVENTORY,
  RUNNER_BUILD_RECEIPT,
]);
const MANUAL_SEED_FILES = Object.freeze([
  'alfa-laval-mab-206s.pdf',
  'danfoss-vlt-hvac.pdf',
  'kongsberg-pi50.pdf',
  'kongsberg-ea600.pdf',
  'cummins-onan-mdkbh.pdf',
]);

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function assertDarwinArm64MachO(bytes) {
  invariant(Buffer.isBuffer(bytes) && bytes.length >= 32
    && bytes.readUInt32LE(0) === 0xfeedfacf,
  'evaluator wrapper must be a thin Darwin arm64 Mach-O');
  invariant(bytes.readInt32LE(4) === 0x0100000c,
    'evaluator wrapper is not Darwin arm64');
  invariant(bytes.readUInt32LE(12) === 2,
    'evaluator wrapper is not a Mach-O executable');
}

function canonicalBytes(value) {
  const normalize = (input) => {
    if (Array.isArray(input)) return input.map(normalize);
    if (!input || typeof input !== 'object') return input;
    return Object.fromEntries(Object.keys(input).sort().map((key) => [key, normalize(input[key])]));
  };
  return Buffer.from(`${JSON.stringify(normalize(value))}\n`);
}

function hashNamed(prefix, values) {
  const hash = crypto.createHash('sha256').update(prefix).update('\0');
  for (const key of Object.keys(values).sort()) {
    hash.update(key).update('\0').update(values[key]).update('\0');
  }
  return hash.digest('hex');
}

function runnerArgvProfile(args) {
  return args.map((value, index) => {
    if (args[index - 1] === '--name') return '<ephemeral-container-name>';
    if (value.startsWith('type=bind,src=')) {
      return value.replace(/^type=bind,src=[^,]+/u, 'type=bind,src=<external-bound-path>');
    }
    return value;
  });
}

function exactObject(value, keys, label) {
  invariant(value && typeof value === 'object' && !Array.isArray(value), `${label} must be an object`);
  invariant(Object.keys(value).join('\0') === keys.join('\0'), `${label} keys are not exact`);
}

function exactKeySet(value, keys, label) {
  invariant(value && typeof value === 'object' && !Array.isArray(value), `${label} must be an object`);
  invariant(Object.keys(value).sort().join('\0') === [...keys].sort().join('\0'),
    `${label} keys are not exact`);
}

function boundRead(file, label, maxBytes, options = {}) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file, `${label} path is invalid`);
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const before = fs.fstatSync(descriptor);
    const uid = typeof process.getuid === 'function' ? process.getuid() : before.uid;
    invariant(before.isFile() && before.nlink === 1 && before.size > 0 && before.size <= maxBytes,
      `${label} type, link or size is invalid`);
    invariant(options.rootOwned ? before.uid === 0 : (before.uid === 0 || before.uid === uid),
      `${label} owner is invalid`);
    invariant((before.mode & (options.private ? 0o077 : 0o022)) === 0, `${label} mode is invalid`);
    const bytes = fs.readFileSync(descriptor);
    const after = fs.fstatSync(descriptor);
    invariant(before.dev === after.dev && before.ino === after.ino && before.mode === after.mode
      && before.uid === after.uid && before.gid === after.gid && before.size === after.size
      && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs
      && bytes.length === before.size, `${label} changed during readback`);
    return bytes;
  } finally {
    fs.closeSync(descriptor);
  }
}

function boundFileIdentity(file, label, maxBytes, options = {}) {
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const before = fs.fstatSync(descriptor);
    const uid = typeof process.getuid === 'function' ? process.getuid() : before.uid;
    invariant(before.isFile() && before.nlink === 1 && before.size > 0 && before.size <= maxBytes
      && (options.rootOwned ? before.uid === 0 : (before.uid === 0 || before.uid === uid)),
    `${label} identity is invalid`);
    const bytes = fs.readFileSync(descriptor);
    const after = fs.fstatSync(descriptor);
    const current = fs.lstatSync(file);
    invariant(before.dev === after.dev && before.ino === after.ino && before.mode === after.mode
      && before.uid === after.uid && before.gid === after.gid && before.size === after.size
      && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs
      && current.dev === before.dev && current.ino === before.ino && !current.isSymbolicLink()
      && bytes.length === before.size, `${label} changed while inode-bound`);
    return Object.freeze({
      dev: before.dev, ino: before.ino, uid: before.uid, gid: before.gid,
      mode: before.mode & 0o7777, size: before.size, mtimeMs: before.mtimeMs,
      ctimeMs: before.ctimeMs, sha256: sha256(bytes), bytes,
    });
  } finally { fs.closeSync(descriptor); }
}

function bindDockerConfig(contract, expectedEndpoint, trustedUid = 0) {
  const root = contract.TRUSTED_DOCKER_CONFIG_PATH;
  invariant(path.isAbsolute(root) && path.normalize(root) === root, 'Docker config root is not canonical');
  if (trustedUid === 0) assertRootOwnedAncestors(root, 'Docker config root');
  const contextId = sha256(Buffer.from(contract.DOCKER_CONTEXT, 'utf8'));
  const directories = [root, path.join(root, 'contexts'), path.join(root, 'contexts', 'meta'),
    path.join(root, 'contexts', 'meta', contextId)];
  for (const directory of directories) {
    const stat = fs.lstatSync(directory);
    invariant(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === trustedUid
      && (stat.mode & 0o7777) === 0o755 && fs.realpathSync.native(directory) === directory,
    'Docker config directory authority is invalid');
  }
  invariant(JSON.stringify(fs.readdirSync(root).sort()) === JSON.stringify(['config.json', 'contexts'])
    && JSON.stringify(fs.readdirSync(path.join(root, 'contexts'))) === JSON.stringify(['meta'])
    && JSON.stringify(fs.readdirSync(path.join(root, 'contexts', 'meta'))) === JSON.stringify([contextId])
    && JSON.stringify(fs.readdirSync(path.join(root, 'contexts', 'meta', contextId))) === JSON.stringify(['meta.json']),
  'Docker config inventory is not exact');
  const client = boundFileIdentity(path.join(root, 'config.json'), 'Docker client config', 64 * 1024,
    { rootOwned: trustedUid === 0 });
  const metadata = boundFileIdentity(path.join(root, 'contexts', 'meta', contextId, 'meta.json'),
    'Docker context metadata', 64 * 1024, { rootOwned: trustedUid === 0 });
  invariant(client.mode === 0o444 && metadata.mode === 0o444, 'Docker config files are not immutable');
  const clientValue = JSON.parse(client.bytes.toString('utf8'));
  exactObject(clientValue, ['auths', 'currentContext'], 'Docker client config');
  invariant(clientValue.currentContext === contract.DOCKER_CONTEXT
    && Object.keys(clientValue.auths).length === 0, 'Docker client config values are invalid');
  const contextValue = JSON.parse(metadata.bytes.toString('utf8'));
  exactObject(contextValue, ['Name', 'Metadata', 'Endpoints'], 'Docker context metadata');
  exactObject(contextValue.Endpoints, ['docker'], 'Docker context endpoints');
  exactObject(contextValue.Endpoints.docker, ['Host', 'SkipTLSVerify'], 'Docker context endpoint');
  invariant(contextValue.Name === contract.DOCKER_CONTEXT && Object.keys(contextValue.Metadata).length === 0
    && contextValue.Endpoints.docker.Host === expectedEndpoint
    && contextValue.Endpoints.docker.SkipTLSVerify === false, 'Docker context metadata values are invalid');
  const directoryIdentity = directories.map(directory => {
    const stat = fs.lstatSync(directory);
    return { path: directory, dev: stat.dev, ino: stat.ino, uid: stat.uid, gid: stat.gid, mode: stat.mode & 0o7777 };
  });
  return Object.freeze({
    root,
    identitySha256: sha256(canonicalBytes({ directories: directoryIdentity,
      files: [{ ...client, bytes: undefined }, { ...metadata, bytes: undefined }] })),
  });
}

function writeExclusive(file, bytes, mode = 0o600) {
  fs.writeFileSync(file, bytes, { flag: 'wx', mode });
}

function fsyncDirectory(directory) {
  const descriptor = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
}

function ensureOwnerOnlyDirectory(directory) {
  try { fs.mkdirSync(directory, { mode: 0o700 }); } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const stat = fs.lstatSync(directory);
  const uid = typeof process.getuid === 'function' ? process.getuid() : stat.uid;
  invariant(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === uid
    && (stat.mode & 0o777) === 0o700, 'runtime state directory is not owner-only');
  return fs.realpathSync.native(directory);
}

function appendJournalRecord(descriptor, record) {
  const bytes = canonicalBytes(record);
  let offset = 0;
  while (offset < bytes.length) offset += fs.writeSync(descriptor, bytes, offset, bytes.length - offset);
  fs.fsyncSync(descriptor);
}

function createRuntimeJournal(stateRoot, runNonce, runtimeRoot, daemonIdentitySha256) {
  invariant(/^[a-f0-9]{32}$/.test(runNonce) && SHA64.test(daemonIdentitySha256),
    'runtime journal identity is invalid');
  const canonicalState = ensureOwnerOnlyDirectory(stateRoot);
  const journalRoot = ensureOwnerOnlyDirectory(path.join(canonicalState, 'journals'));
  const canonicalRuntime = path.resolve(runtimeRoot);
  invariant(path.dirname(canonicalRuntime) === path.join(canonicalState, 'runtime')
    && path.basename(canonicalRuntime) === `run-${runNonce}`,
  'runtime journal directory is outside the bounded state root');
  const journalPath = path.join(journalRoot, `run-${runNonce}.jsonl`);
  const descriptor = fs.openSync(
    journalPath,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
    0o600,
  );
  const header = Object.freeze({
    schemaVersion: 1,
    scope: 'neryth-ai-eval-runtime-journal-v1',
    type: 'header',
    runNonce,
    uid: typeof process.getuid === 'function' ? process.getuid() : -1,
    runtimeRoot: canonicalRuntime,
    daemonIdentitySha256,
  });
  appendJournalRecord(descriptor, header);
  fsyncDirectory(journalRoot);
  let closed = false;
  return Object.freeze({
    path: journalPath,
    header,
    append(record) {
      invariant(!closed, 'runtime journal is closed');
      appendJournalRecord(descriptor, { ...record, runNonce });
    },
    close() {
      if (!closed) {
        fs.fsyncSync(descriptor);
        fs.closeSync(descriptor);
        closed = true;
      }
    },
  });
}

function journalPrivateFile(journal, file, bytes, dependencies = {}) {
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0, 'runtime private file bytes are invalid');
  const relative = path.relative(journal.header.runtimeRoot, file);
  invariant(relative && !path.isAbsolute(relative) && !relative.split(path.sep).includes('..'),
    'runtime private file escaped its journal root');
  const expected = Object.freeze({
    type: 'intent', kind: 'runtime-file', relative, mode: 0o600,
    size: bytes.length, sha256: sha256(bytes),
  });
  journal.append(expected);
  const descriptor = fs.openSync(
    file,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
    0o600,
  );
  let stat;
  try {
    let offset = 0;
    while (offset < bytes.length) offset += fs.writeSync(descriptor, bytes, offset, bytes.length - offset);
    fs.fsyncSync(descriptor);
    stat = fs.fstatSync(descriptor);
    invariant(stat.isFile() && stat.nlink === 1 && (stat.mode & 0o777) === 0o600
      && stat.size === bytes.length, 'runtime private file publication failed');
  } finally {
    fs.closeSync(descriptor);
  }
  fsyncDirectory(path.dirname(file));
  dependencies.afterCreate?.(file, expected);
  journal.append({
    type: 'created', kind: 'runtime-file', relative,
    dev: stat.dev, ino: stat.ino, uid: stat.uid, gid: stat.gid, mode: stat.mode,
    size: stat.size, sha256: sha256(bytes),
  });
  return Object.freeze({
    relative, dev: stat.dev, ino: stat.ino, uid: stat.uid, gid: stat.gid,
    mode: stat.mode, size: stat.size, sha256: sha256(bytes),
  });
}

function journalPrivateDirectory(journal, relative) {
  invariant(relative === '.' || (relative && !path.isAbsolute(relative)
    && !relative.split(path.sep).includes('..')), 'runtime directory relative path is invalid');
  const directory = relative === '.'
    ? journal.header.runtimeRoot
    : path.join(journal.header.runtimeRoot, relative);
  journal.append({ type: 'intent', kind: 'runtime-directory', relative });
  fs.mkdirSync(directory, { mode: 0o700 });
  fs.chmodSync(directory, 0o700);
  const stat = fs.lstatSync(directory);
  const uid = typeof process.getuid === 'function' ? process.getuid() : stat.uid;
  invariant(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === uid
    && (stat.mode & 0o777) === 0o700, 'runtime private directory publication failed');
  fsyncDirectory(path.dirname(directory));
  journal.append({
    type: 'created', kind: 'runtime-directory', relative,
    dev: stat.dev, ino: stat.ino, uid: stat.uid, gid: stat.gid, mode: stat.mode,
  });
  return directory;
}

function stageAllowedSigners(journal, directory) {
  assertRootOwnedAncestors(PRODUCTION_ALLOWED_SIGNERS, 'AI quality allowed signers');
  const bytes = boundRead(
    PRODUCTION_ALLOWED_SIGNERS,
    'AI quality allowed signers',
    64 * 1024,
    { rootOwned: true },
  );
  invariant(/^neryth-ai-quality-release ssh-ed25519 [A-Za-z0-9+/]+={0,2}(?: [^\r\n]+)?\n$/u
    .test(bytes.toString('utf8')), 'AI quality allowed signers bytes are invalid');
  const file = path.join(directory, 'allowed_signers');
  const binding = journalPrivateFile(journal, file, bytes);
  return Object.freeze({
    file, sha256: binding.sha256, uid: binding.uid, gid: binding.gid,
    mode: binding.mode & 0o777,
  });
}

function wipeAndUnlinkBoundFile(file, expected = null) {
  const descriptor = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_NOFOLLOW);
  let before;
  try {
    before = fs.fstatSync(descriptor);
    const uid = typeof process.getuid === 'function' ? process.getuid() : before.uid;
    invariant(before.isFile() && before.nlink === 1 && before.uid === uid
      && (before.mode & 0o777) === 0o600,
    'runtime private file ownership drifted before removal');
    if (expected) {
      const hasInodeBinding = Number.isSafeInteger(expected.dev) && Number.isSafeInteger(expected.ino);
      invariant((!hasInodeBinding || (before.dev === expected.dev && before.ino === expected.ino
        && before.uid === expected.uid && before.gid === expected.gid))
        && (hasInodeBinding ? before.mode === expected.mode : (before.mode & 0o777) === expected.mode)
        && before.size === expected.size,
      hasInodeBinding
        ? 'runtime private file inode drifted before removal'
        : 'runtime private file intent metadata drifted before removal');
      const digest = crypto.createHash('sha256');
      const chunk = Buffer.alloc(Math.min(Math.max(before.size, 1), 1024 * 1024));
      let readOffset = 0;
      while (readOffset < before.size) {
        const length = Math.min(chunk.length, before.size - readOffset);
        const read = fs.readSync(descriptor, chunk, 0, length, readOffset);
        invariant(read === length, 'runtime private file hash read was incomplete');
        digest.update(chunk.subarray(0, read));
        readOffset += read;
      }
      invariant(SHA64.test(expected.sha256) && digest.digest('hex') === expected.sha256,
        'runtime private file hash drifted before removal');
    }
    const zeros = Buffer.alloc(Math.min(before.size || 1, 1024 * 1024));
    let offset = 0;
    while (offset < before.size) {
      const length = Math.min(zeros.length, before.size - offset);
      const written = fs.writeSync(descriptor, zeros, 0, length, offset);
      invariant(written === length, 'runtime private file overwrite was incomplete');
      offset += written;
    }
    fs.fsyncSync(descriptor);
    const after = fs.fstatSync(descriptor);
    invariant(after.dev === before.dev && after.ino === before.ino && after.nlink === 1,
      'runtime private file inode changed during removal');
  } finally {
    fs.closeSync(descriptor);
  }
  const pathStat = fs.lstatSync(file);
  invariant(pathStat.dev === before.dev && pathStat.ino === before.ino,
    'runtime private file path changed before unlink');
  fs.unlinkSync(file);
  fsyncDirectory(path.dirname(file));
}

function parseRuntimeJournal(file) {
  const bytes = boundRead(file, 'runtime recovery journal', 4 * 1024 * 1024, { private: true });
  const records = bytes.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  const header = records[0];
  exactObject(header, [
    'daemonIdentitySha256', 'runNonce', 'runtimeRoot', 'schemaVersion', 'scope',
    'type', 'uid',
  ], 'runtime recovery journal header');
  const stateRoot = path.dirname(path.dirname(file));
  const expectedRuntimeRoot = path.join(stateRoot, 'runtime', `run-${header.runNonce}`);
  const processUid = typeof process.getuid === 'function' ? process.getuid() : -1;
  invariant(header?.schemaVersion === 1 && header.scope === 'neryth-ai-eval-runtime-journal-v1'
    && header.type === 'header' && /^[a-f0-9]{32}$/.test(header.runNonce)
    && header.uid === processUid && header.runtimeRoot === expectedRuntimeRoot
    && SHA64.test(header.daemonIdentitySha256), 'runtime recovery journal header is invalid');
  return { header, records: records.slice(1) };
}

function exactRuntimeObjects(parsed) {
  const files = new Map();
  const directories = new Map();
  const containers = new Map();
  const networks = new Map();
  for (const record of parsed.records) {
    invariant(record?.runNonce === parsed.header.runNonce, 'runtime journal nonce drifted');
    if (record.kind === 'runtime-file') {
      invariant(typeof record.relative === 'string' && record.relative.length > 0
        && !path.isAbsolute(record.relative) && !record.relative.split(path.sep).includes('..'),
      'runtime journal file escaped its root');
      if (record.type === 'created') {
        exactObject(record, [
          'dev', 'gid', 'ino', 'kind', 'mode', 'relative', 'runNonce', 'sha256',
          'size', 'type', 'uid',
        ], 'runtime journal created file');
        invariant(Number.isSafeInteger(record.dev) && record.dev >= 0
          && Number.isSafeInteger(record.ino) && record.ino > 0
          && Number.isSafeInteger(record.uid) && record.uid === parsed.header.uid
          && Number.isSafeInteger(record.gid) && record.gid >= 0
          && Number.isSafeInteger(record.mode) && (record.mode & 0o777) === 0o600
          && Number.isSafeInteger(record.size) && record.size > 0
          && SHA64.test(record.sha256), 'runtime journal file binding is invalid');
        const intent = files.get(record.relative);
        invariant(intent && intent.type === 'intent'
          && intent.mode === (record.mode & 0o777) && intent.size === record.size
          && intent.sha256 === record.sha256,
        'runtime journal created file differs from its durable intent');
        files.set(record.relative, record);
      }
      else if (!files.has(record.relative)) {
        const workerOwned = new Set([
          'worker-state/worker-ownership.json', 'worker-state/runtime.json',
        ]);
        if (workerOwned.has(record.relative)) {
          exactObject(record, ['kind', 'relative', 'runNonce', 'type'], 'runtime worker file intent');
          files.set(record.relative, null);
        } else {
          exactObject(record, [
            'kind', 'mode', 'relative', 'runNonce', 'sha256', 'size', 'type',
          ], 'runtime private file intent');
          invariant(record.type === 'intent' && record.mode === 0o600
            && Number.isSafeInteger(record.size) && record.size > 0
            && SHA64.test(record.sha256), 'runtime private file intent binding is invalid');
          files.set(record.relative, record);
        }
      }
    } else if (record.kind === 'runtime-directory') {
      invariant(typeof record.relative === 'string' && !path.isAbsolute(record.relative)
        && !record.relative.split(path.sep).includes('..'), 'runtime journal directory escaped its root');
      if (record.type === 'created') {
        exactObject(record, [
          'dev', 'gid', 'ino', 'kind', 'mode', 'relative', 'runNonce', 'type', 'uid',
        ], 'runtime journal created directory');
        invariant(Number.isSafeInteger(record.dev) && record.dev >= 0
          && Number.isSafeInteger(record.ino) && record.ino > 0
          && Number.isSafeInteger(record.uid) && record.uid === parsed.header.uid
          && Number.isSafeInteger(record.gid) && record.gid >= 0
          && Number.isSafeInteger(record.mode) && (record.mode & 0o777) === 0o700,
        'runtime journal directory binding is invalid');
        directories.set(record.relative, record);
      } else if (!directories.has(record.relative)) directories.set(record.relative, null);
    } else if (['container', 'network'].includes(record.kind)) {
      invariant(/^neryth-ai-eval-[a-z0-9-]{12,80}$/.test(record.name),
        'runtime journal Docker object name is invalid');
      const target = record.kind === 'container' ? containers : networks;
      if (!target.has(record.name)) target.set(record.name, { id: null });
      if (record.type === 'created') {
        invariant(typeof record.id === 'string' && record.id.length >= 12,
          'runtime journal Docker object ID is invalid');
        target.set(record.name, { id: record.id });
      }
    } else {
      invariant(record.type === 'complete', 'runtime journal record kind is invalid');
    }
  }
  return { files, directories, containers, networks };
}

function trustedExecutable(file, label) {
  const stat = fs.lstatSync(file);
  invariant(stat.isFile() && stat.uid === 0 && (stat.mode & 0o022) === 0
    && (stat.mode & 0o111) !== 0, `${label} is not root-owned and immutable`);
  return stat;
}

function assertRootOwnedAncestors(file, label) {
  let current = path.dirname(file);
  while (current !== path.dirname(current)) {
    const stat = fs.lstatSync(current);
    invariant(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === 0
      && (stat.mode & 0o022) === 0, `${label} ancestors are not root-owned and immutable`);
    current = path.dirname(current);
  }
}

function assertProductionBootstrap() {
  invariant(process.platform === 'darwin' && process.arch === 'arm64',
    'production AI evaluation requires the owner Mac Darwin arm64 host');
  invariant(__filename === PRODUCTION_CONTROLLER && process.execPath === PRODUCTION_NODE,
    `production AI evaluation must enter through ${PRODUCTION_WRAPPER}`);
  trustedExecutable(PRODUCTION_NODE, 'Pinned Node runtime');
  trustedExecutable(PRODUCTION_WRAPPER, 'Pinned static evaluator wrapper');
  const controller = fs.lstatSync(PRODUCTION_CONTROLLER);
  invariant(controller.isFile() && controller.uid === 0 && controller.nlink === 1
    && (controller.mode & 0o022) === 0, 'installed AI evaluator controller is not immutable');
  invariant(
    Object.keys(process.env).sort().join('\0')
      === ['DOCKER_CONFIG', 'HOME', 'LANG', 'LC_ALL', 'PATH', 'TMPDIR', 'TZ'].sort().join('\0'),
    'AI evaluator environment keys are not exact',
  );
  invariant(process.env.DOCKER_CONFIG === PRODUCTION_DOCKER_CONFIG
    && process.env.HOME === '/nonexistent' && process.env.LANG === 'C'
    && process.env.LC_ALL === 'C' && process.env.PATH === '/usr/bin:/bin'
    && process.env.TMPDIR === DEDICATED_SERVICE_TMP
    && process.env.TZ === 'UTC', 'AI evaluator wrapper environment drifted');
  invariant(process.version === 'v22.13.0', 'Pinned Node runtime version drifted');
  invariant(process.argv[0] === PRODUCTION_NODE && process.argv[1] === PRODUCTION_CONTROLLER,
    'AI evaluator argv bootstrap is not pinned');
  const wrapperBytes = boundRead(
    PRODUCTION_WRAPPER,
    'Pinned static evaluator wrapper',
    16 * 1024 * 1024,
    { rootOwned: true },
  );
  const buildReceiptBytes = boundRead(
    PRODUCTION_CONTROLLER_BUILD_RECEIPT,
    'Pinned evaluator controller build receipt',
    64 * 1024,
    { rootOwned: true },
  );
  assertRootOwnedAncestors(
    PRODUCTION_CONTROLLER_BUILD_RECEIPT,
    'Pinned evaluator controller build receipt',
  );
  const buildReceipt = JSON.parse(buildReceiptBytes.toString('utf8'));
  assertDarwinArm64MachO(wrapperBytes);
  exactObject(buildReceipt, [
    'schemaVersion', 'scope', 'wrapperPath', 'wrapperSha256', 'wrapperSourceSha256',
    'compilerPath', 'compilerSha256', 'compilerTarget', 'hostPlatform',
    'hostArchitecture', 'binaryFormat', 'serviceUser', 'serviceUid',
    'serviceGroup', 'serviceGid', 'serviceUidUnique', 'serviceGidUnique',
    'supplementaryGroupCount', 'builtAt',
  ], 'controller build receipt');
  trustedExecutable(PRODUCTION_COMPILER, 'Pinned static wrapper compiler');
  const compilerBytes = boundRead(
    PRODUCTION_COMPILER,
    'Pinned static wrapper compiler',
    256 * 1024 * 1024,
    { rootOwned: true },
  );
  invariant(buildReceipt.schemaVersion === 1
    && buildReceipt.scope === 'neryth-ai-eval-controller-build-v1'
    && buildReceipt.wrapperPath === PRODUCTION_WRAPPER
    && buildReceipt.wrapperSha256 === sha256(wrapperBytes)
    && SHA64.test(buildReceipt.wrapperSourceSha256)
    && buildReceipt.compilerPath === PRODUCTION_COMPILER
    && buildReceipt.compilerSha256 === sha256(compilerBytes)
    && buildReceipt.compilerTarget === 'arm64-apple-darwin'
    && buildReceipt.hostPlatform === 'darwin'
    && buildReceipt.hostArchitecture === 'arm64'
    && buildReceipt.binaryFormat === 'mach-o-arm64'
    && buildReceipt.serviceUser === DEDICATED_DOCKER_SERVICE_USER
    && Number.isSafeInteger(buildReceipt.serviceUid) && buildReceipt.serviceUid > 0
    && buildReceipt.serviceUid < 500
    && buildReceipt.serviceGroup === DEDICATED_DOCKER_SERVICE_GROUP
    && Number.isSafeInteger(buildReceipt.serviceGid) && buildReceipt.serviceGid > 0
    && buildReceipt.serviceGid < 500
    && buildReceipt.serviceUidUnique === true
    && buildReceipt.serviceGidUnique === true
    && buildReceipt.supplementaryGroupCount === 0
    && typeof process.getuid === 'function' && process.getuid() === buildReceipt.serviceUid
    && typeof process.geteuid === 'function' && process.geteuid() === buildReceipt.serviceUid
    && typeof process.getgid === 'function' && process.getgid() === buildReceipt.serviceGid
    && typeof process.getegid === 'function' && process.getegid() === buildReceipt.serviceGid
    && typeof process.getgroups === 'function' && process.getgroups().length === 0
    && typeof buildReceipt.builtAt === 'string'
    && !Number.isNaN(Date.parse(buildReceipt.builtAt)),
  'controller build receipt is invalid');
  return Object.freeze({
    wrapperPath: PRODUCTION_WRAPPER,
    wrapperSha256: sha256(wrapperBytes),
    nodePath: PRODUCTION_NODE,
    nodeSha256: sha256(boundRead(PRODUCTION_NODE, 'Pinned Node runtime', 128 * 1024 * 1024, { rootOwned: true })),
    nodeVersion: process.version,
    launcherPath: PRODUCTION_CONTROLLER,
    launcherSha256: sha256(boundRead(PRODUCTION_CONTROLLER, 'Pinned evaluator controller', 4 * 1024 * 1024, { rootOwned: true })),
    buildReceiptPath: PRODUCTION_CONTROLLER_BUILD_RECEIPT,
    buildReceiptSha256: sha256(buildReceiptBytes),
    compilerPath: PRODUCTION_COMPILER,
    compilerSha256: sha256(compilerBytes),
    hostPlatform: 'darwin',
    hostArchitecture: 'arm64',
    binaryFormat: 'mach-o-arm64',
    wrapperSourceSha256: buildReceipt.wrapperSourceSha256,
    serviceUser: buildReceipt.serviceUser,
    serviceUid: buildReceipt.serviceUid,
    serviceGroup: buildReceipt.serviceGroup,
    serviceGid: buildReceipt.serviceGid,
    serviceUidUnique: buildReceipt.serviceUidUnique,
    serviceGidUnique: buildReceipt.serviceGidUnique,
    supplementaryGroupCount: buildReceipt.supplementaryGroupCount,
  });
}

function fixedEnvironment(extra = {}) {
  return {
    LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0',
    ...extra,
  };
}

function execute(file, args, options = {}) {
  const result = spawnSync(file, args, {
    encoding: options.encoding ?? 'utf8',
    env: options.env ?? fixedEnvironment(),
    cwd: options.cwd,
    input: options.input,
    maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
    timeout: options.timeout ?? 120_000,
    stdio: options.stdio,
  });
  invariant(!result.error && result.status === 0,
    `${options.label ?? path.basename(file)} failed without trusted output`);
  return result.stdout ?? '';
}

async function runInterruptible(file, args, options = {}) {
  invariant(typeof file === 'string' && Array.isArray(args), 'interruptible argv is invalid');
  const maxBuffer = options.maxBuffer ?? 64 * 1024 * 1024;
  const graceMs = options.graceMs ?? 5_000;
  const child = spawn(file, args, {
    cwd: options.cwd,
    env: options.env ?? fixedEnvironment(),
    detached: true,
    shell: false,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const stdout = [];
  const stderr = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let killTimer;
  let timedOut;
  let aborted = false;
  const terminate = () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    aborted = true;
    try { process.kill(-child.pid, 'SIGTERM'); } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
    killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
          if (error.code !== 'ESRCH') process.stderr.write('AI evaluator child KILL failed closed\n');
        }
      }
    }, graceMs);
    killTimer.unref();
  };
  const onAbort = () => terminate();
  if (options.signal) {
    if (options.signal.aborted) terminate();
    else options.signal.addEventListener('abort', onAbort, { once: true });
  }
  if (options.timeout) {
    timedOut = setTimeout(terminate, options.timeout);
    timedOut.unref();
  }
  const collect = (target, chunk, current) => {
    const next = current + chunk.length;
    if (next > maxBuffer) {
      terminate();
      return next;
    }
    target.push(chunk);
    return next;
  };
  child.stdout.on('data', chunk => { stdoutBytes = collect(stdout, chunk, stdoutBytes); });
  child.stderr.on('data', chunk => { stderrBytes = collect(stderr, chunk, stderrBytes); });
  if (options.input !== undefined) child.stdin.end(options.input);
  else child.stdin.end();
  const result = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  if (killTimer) clearTimeout(killTimer);
  if (timedOut) clearTimeout(timedOut);
  options.signal?.removeEventListener('abort', onAbort);
  invariant(stdoutBytes <= maxBuffer && stderrBytes <= maxBuffer,
    'interruptible child output exceeded its safe bound');
  invariant(!aborted && result.code === 0,
    `${options.label ?? path.basename(file)} failed or was interrupted without trusted output`);
  return options.encoding === null ? Buffer.concat(stdout) : Buffer.concat(stdout).toString('utf8');
}

function attestExactSource(expectedSha, requestedRoot) {
  invariant(SHA40.test(expectedSha), '--expected-sha must be lowercase 40-hex');
  const repositoryRoot = fs.realpathSync(requestedRoot);
  const initial = trustedExecutable(TRUSTED_GIT_PATH, 'Pinned Git');
  const git = (args) => execute(TRUSTED_GIT_PATH, ['-C', repositoryRoot, ...args], {
    env: fixedEnvironment(), timeout: 10_000, label: 'Pinned Git',
  }).trim();
  invariant(fs.realpathSync(git(['rev-parse', '--show-toplevel'])) === repositoryRoot,
    'launcher repository root is invalid');
  invariant(git(['rev-parse', '--verify', 'HEAD^{commit}']) === expectedSha,
    'launcher checkout is not the exact candidate SHA');
  invariant(git(['status', '--porcelain=v1', '--untracked-files=all']) === '',
    'launcher worktree must be clean including all untracked files');
  const committedSelf = execute(TRUSTED_GIT_PATH, [
    '-C', repositoryRoot, 'show', `${expectedSha}:${CONTROLLER_REPOSITORY_PATH}`,
  ], { encoding: null, env: fixedEnvironment(), timeout: 10_000, label: 'Pinned launcher readback' });
  const diskSelf = fs.readFileSync(__filename);
  invariant(Buffer.from(committedSelf).equals(diskSelf), 'launcher bytes do not match the exact commit');
  const final = trustedExecutable(TRUSTED_GIT_PATH, 'Pinned Git');
  invariant(initial.dev === final.dev && initial.ino === final.ino && initial.mode === final.mode
    && initial.uid === final.uid && initial.size === final.size && initial.mtimeMs === final.mtimeMs,
  'Pinned Git identity changed during source attestation');
  return repositoryRoot;
}

function assertOutsideSource(repositoryRoot, target, label, requireExists = true) {
  invariant(path.isAbsolute(target) && path.normalize(target) === target, `${label} must be absolute`);
  const root = fs.realpathSync(repositoryRoot);
  const canonical = requireExists ? fs.realpathSync(target) : path.resolve(target);
  const relative = path.relative(root, canonical);
  invariant(relative !== '' && (path.isAbsolute(relative) || relative === '..'
    || relative.startsWith(`..${path.sep}`)), `${label} must be outside the source checkout`);
  if (requireExists) invariant(canonical === target, `${label} must be canonical`);
  return canonical;
}

function assertInsideDedicatedServiceRoot(target, label) {
  const canonical = fs.realpathSync.native(target);
  const relative = path.relative(DEDICATED_SERVICE_HOME, canonical);
  invariant(relative && !path.isAbsolute(relative) && relative !== '..'
    && !relative.startsWith(`..${path.sep}`),
  `${label} must be inside the dedicated service root`);
  return canonical;
}

function assertDedicatedServiceMountPath(target, label) {
  invariant(typeof target === 'string' && path.isAbsolute(target)
    && path.normalize(target) === target
    && target.startsWith(`${DEDICATED_SERVICE_HOME}${path.sep}`),
  `${label} must be inside the dedicated service mount`);
}

function assertOwnerOnlyDirectory(directory, label) {
  const stat = fs.lstatSync(directory);
  const uid = typeof process.getuid === 'function' ? process.getuid() : stat.uid;
  invariant(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === uid
    && (stat.mode & 0o777) === 0o700, `${label} must be owner-only mode 0700`);
}

function externalArtifactRoot(repositoryRoot) {
  const temporaryRoot = fs.realpathSync(os.tmpdir());
  if (__filename === PRODUCTION_CONTROLLER) {
    invariant(temporaryRoot === DEDICATED_SERVICE_TMP,
      'production artifact temp root is not the dedicated service mount');
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'process';
  const root = path.join(temporaryRoot, `neryth-ai-quality-artifacts-v1-${uid}`);
  assertOutsideSource(repositoryRoot, root, 'artifact root', false);
  try { fs.mkdirSync(root, { mode: 0o700 }); } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  assertOwnerOnlyDirectory(root, 'artifact root');
  return fs.realpathSync(root);
}

function createPrivateDirectory(parent, name) {
  const directory = path.join(parent, name);
  fs.mkdirSync(directory, { mode: 0o700 });
  assertOwnerOnlyDirectory(directory, 'private runtime directory');
  return directory;
}

function parseManualSeedManifest(bytes) {
  const manifest = JSON.parse(Buffer.from(bytes).toString('utf8'));
  exactObject(manifest, ['schemaVersion', 'scope', 'retrievedAt', 'files'], 'manual seed manifest');
  invariant(manifest.schemaVersion === 1 && manifest.scope === 'neryth-ai-eval-manual-seed-v1'
    && manifest.retrievedAt === '2026-07-29' && Array.isArray(manifest.files)
    && manifest.files.length === MANUAL_SEED_FILES.length,
  'manual seed manifest header is invalid');
  for (const entry of manifest.files) {
    exactObject(entry, [
      'id', 'fileName', 'bytes', 'sha256', 'sourceUrl', 'sourceHost',
    ], 'manual seed manifest entry');
    let source;
    try { source = new URL(entry.sourceUrl); } catch { source = null; }
    invariant(typeof entry.id === 'string' && entry.id.length > 0
      && MANUAL_SEED_FILES.includes(entry.fileName)
      && Number.isSafeInteger(entry.bytes) && entry.bytes > 0 && entry.bytes <= 128 * 1024 * 1024
      && SHA64.test(entry.sha256) && source?.protocol === 'https:'
      && source.hostname === entry.sourceHost,
    'manual seed manifest entry is invalid');
  }
  invariant(manifest.files.map(entry => entry.fileName).sort().join('\0')
    === [...MANUAL_SEED_FILES].sort().join('\0'),
  'manual seed manifest filenames are invalid');
  return Object.freeze(structuredClone(manifest));
}

function bindManualSeedDirectory(directory, manifest) {
  const entries = fs.readdirSync(directory).sort();
  invariant(entries.join('\0') === [...MANUAL_SEED_FILES].sort().join('\0'),
    'preverified manual seed directory has missing or extra files');
  const expected = new Map(manifest.files.map(entry => [entry.fileName, entry]));
  const files = MANUAL_SEED_FILES.map((name) => {
    const file = path.join(directory, name);
    const before = fs.lstatSync(file);
    const bytes = boundRead(file, `preverified manual ${name}`, 128 * 1024 * 1024, { private: true });
    const after = fs.lstatSync(file);
    const entry = expected.get(name);
    invariant(before.dev === after.dev && before.ino === after.ino
      && before.uid === after.uid && before.gid === after.gid && before.mode === after.mode
      && before.nlink === 1 && after.nlink === 1 && before.size === entry.bytes
      && after.size === entry.bytes && bytes.length === entry.bytes
      && sha256(bytes) === entry.sha256,
    `preverified manual ${name} does not match committed provenance`);
    return Object.freeze({
      name, bytes, dev: after.dev, ino: after.ino, uid: after.uid, gid: after.gid,
      mode: after.mode, size: after.size, mtimeMs: after.mtimeMs, ctimeMs: after.ctimeMs,
      sha256: entry.sha256,
    });
  });
  const evidence = Object.fromEntries(files.map(file => [file.name, {
    dev: file.dev, ino: file.ino, uid: file.uid, gid: file.gid, mode: file.mode,
    size: file.size, mtimeMs: file.mtimeMs, ctimeMs: file.ctimeMs, sha256: file.sha256,
  }]));
  return Object.freeze({
    manifestSha256: sha256(canonicalBytes(manifest)),
    evidenceSha256: hashNamed('neryth-ai-eval-manual-seed-binding-v1', Object.fromEntries(
      Object.entries(evidence).map(([name, value]) => [name, sha256(canonicalBytes(value))]),
    )),
    evidence: Object.freeze(evidence),
    files: Object.freeze(files),
  });
}

function reattestManualSeedDirectory(directory, manifest, expected) {
  const current = bindManualSeedDirectory(directory, manifest);
  invariant(current.manifestSha256 === expected.manifestSha256
    && current.evidenceSha256 === expected.evidenceSha256,
  'preverified manual seed bytes changed during evaluation');
}

function validateManualSeedDirectory(directory, manifest) {
  if (!manifest) {
    const entries = fs.readdirSync(directory).sort();
    invariant(entries.join('\0') === [...MANUAL_SEED_FILES].sort().join('\0'),
      'preverified manual seed directory has missing or extra files');
    const hashes = Object.fromEntries(MANUAL_SEED_FILES.map(name => [name, sha256(boundRead(
      path.join(directory, name), `preverified manual ${name}`, 128 * 1024 * 1024, { private: true },
    ))]));
    return hashNamed('neryth-ai-eval-manual-seed-v1', hashes);
  }
  return bindManualSeedDirectory(directory, manifest).manifestSha256;
}

function readCli(argv) {
  const command = argv[2];
  invariant(['evaluate', 'quality-gate'].includes(command),
    'usage: run-ai-eval-release.cjs evaluate|quality-gate --expected-sha <sha> [--artifact <dir> --signature <file>]');
  const option = (name) => {
    const matches = argv.flatMap((value, index) => value === name ? [index] : []);
    invariant(matches.length <= 1, `${name} may be supplied only once`);
    if (matches.length === 0) return undefined;
    const value = argv[matches[0] + 1];
    invariant(value && !value.startsWith('--'), `${name} requires a value`);
    return value;
  };
  return {
    command,
    expectedSha: option('--expected-sha'),
    artifact: option('--artifact'),
    signature: option('--signature'),
    openAiKeyFile: option('--openai-key-file'),
    seedPdfDirectory: option('--seed-pdf-directory'),
    acknowledgement: option('--ack'),
  };
}

function hostContract() {
  const contract = {
    RUNNER_RECEIPT_SCOPE: 'neryth-ai-evaluation-runner-v1',
    RUNNER_PLATFORM: 'linux/arm64',
    RUNNER_BASE_IMAGE: 'node:22.13.0-alpine@sha256:9090fa64b73b14ab658d907e7916afcb1633e4bdd5134f9b1be4a21a6c56f0b8',
    NODE_VERSION: 'v22.13.0', NPM_VERSION: '10.9.2', DOCKER_VERSION: '29.6.1',
    TRUSTED_DOCKER_PATH: '/opt/neryth/bin/docker-29.6.1',
    DOCKER_CONTEXT: 'colima-neryth-staging', COLIMA_PROFILE: 'neryth-staging',
    TRUSTED_DOCKER_AUTHORITY_PATH: PRODUCTION_DOCKER_AUTHORITY,
    TRUSTED_DOCKER_CONFIG_PATH: PRODUCTION_DOCKER_CONFIG,
    DEDICATED_DOCKER_TRANSPORT,
    DEDICATED_DOCKER_SERVICE_USER,
    DEDICATED_DOCKER_SERVICE_GROUP,
    DEDICATED_DOCKER_ENDPOINT,
    TRUSTED_EGRESS_POLICY_PATH: '/private/etc/neryth/ai-quality/egress-policy.json',
    EGRESS_NETWORK: 'neryth-ai-eval-egress-v1', OPENAI_AUTHORITY: 'api.openai.com:443',
    POSTGRES_IMAGE: 'pgvector/pgvector:0.8.1-pg16@sha256:33198da2828a14c30348d2ccb4750833d5ed9a44c88d840a0e523d7417120337',
    REDIS_IMAGE: 'redis:7-alpine@sha256:e7723ff73d963f5cc6d9c4643ea3d989527a402a319239054e9472a7fb9219a2',
    PRISMA_VERSION: '5.22.0',
    PRISMA_ENGINE_COMMIT: '605197351a3c8bdd595af2d2a9bc3025bca48ea2',
    PRISMA_ENGINE_PLATFORM: 'linux-musl-arm64-openssl-3.0.x',
    RUNNER_DOCKERFILE: 'backend/scripts/ai-eval-runner.Dockerfile',
    RUNNER_SOURCE_FILES,
  };
  contract.canonicalBytes = canonicalBytes;
  contract.buildImageBuildArgs = ({ candidateSha, packageLockSha256, sourceManifestSha256, imageTag }) => {
    invariant(SHA40.test(candidateSha) && SHA64.test(packageLockSha256)
      && SHA64.test(sourceManifestSha256) && /^neryth-ai-eval:[0-9a-f]{40}$/.test(imageTag),
    'runner build contract is invalid');
    return Object.freeze([
      'image', 'build', '--pull', '--no-cache', '--platform', contract.RUNNER_PLATFORM,
      '--file', contract.RUNNER_DOCKERFILE,
      '--build-arg', `NERYTH_AI_EVAL_SOURCE_SHA=${candidateSha}`,
      '--build-arg', `NERYTH_AI_EVAL_PACKAGE_LOCK_SHA256=${packageLockSha256}`,
      '--build-arg', `NERYTH_AI_EVAL_SOURCE_MANIFEST_SHA256=${sourceManifestSha256}`,
      '--label', `com.neryth.ai-eval.source-sha=${candidateSha}`,
      '--tag', imageTag, '-',
    ]);
  };
  contract.buildRunnerArgs = (input) => {
    invariant(['worker', 'quality-gate', 'database-probe'].includes(input.mode) && IMAGE_ID.test(input.imageId)
      && /^neryth-ai-eval-[a-z0-9-]{12,80}$/.test(input.name)
      && /^(?!0:)[1-9][0-9]{0,9}:[0-9]{1,10}$/.test(input.user)
      && /^[a-f0-9]{32}$/.test(input.runNonce), 'runner identity is invalid');
    const network = input.mode === 'quality-gate' ? 'none' : input.network;
    invariant(input.mode === 'quality-gate' ? network === 'none'
      && /^\/private\/var\/lib\/neryth-ai-eval\/neryth-ai-eval-state-v1-[1-9][0-9]*\/runtime\/run-[a-f0-9]{32}\/trust-root\/allowed_signers$/u
        .test(input.trustRootSource)
      : /^neryth-ai-eval-internal-[a-f0-9]{12}$/.test(network), 'runner network is invalid');
    assertDedicatedServiceMountPath(input.configSource, 'runner config source');
    if (input.mode !== 'database-probe') assertDedicatedServiceMountPath(
      input.artifactSource, 'runner artifact source',
    );
    if (input.mode === 'worker') {
      assertDedicatedServiceMountPath(input.providerSecretSource, 'runner provider secret source');
      assertDedicatedServiceMountPath(input.workerStateSource, 'runner worker state source');
      assertDedicatedServiceMountPath(input.seedSource, 'runner manual seed source');
    }
    const mounts = [
      ...(input.mode === 'database-probe' ? [] : [
        '--mount', `type=bind,src=${input.artifactSource},dst=/artifacts${input.mode === 'quality-gate' ? ',readonly' : ''}`,
      ]),
      '--mount', `type=bind,src=${input.configSource},dst=/run/neryth-ai-eval-config,readonly`,
      ...(input.mode === 'worker' ? [
        '--mount', `type=bind,src=${input.providerSecretSource},dst=/run/neryth-ai-eval-secrets,readonly`,
        '--mount', `type=bind,src=${input.workerStateSource},dst=/run/neryth-ai-eval-state`,
        '--mount', `type=bind,src=${input.seedSource},dst=/workspace/tmp/pdfs,readonly`,
      ] : []),
      ...(input.mode === 'quality-gate' ? [
        '--mount', `type=bind,src=${input.trustRootSource},dst=/private/etc/neryth/ai-quality/allowed_signers,readonly`,
      ] : []),
    ];
    return Object.freeze([
      'container', 'run', '--rm', '--name', input.name,
      '--label', `com.neryth.ai-eval.mode=${input.mode}`,
      '--label', `com.neryth.ai-eval.run=${input.runNonce}`,
      '--platform', contract.RUNNER_PLATFORM,
      '--network', network, '--user', input.user, '--read-only', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges', '--pids-limit', '128', '--memory', '2g',
      '--cpus', '2', '--ulimit', 'nofile=1024:1024',
      '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=512m,mode=1777', ...mounts, input.imageId,
    ]);
  };
  contract.validateRunnerReceipt = (receipt) => {
    exactObject(receipt, [
      'schemaVersion', 'scope', 'candidateSha', 'platform', 'baseImage', 'imageId',
      'controller', 'docker', 'runtime', 'inputs', 'dependencies', 'build', 'egress', 'execution',
    ], 'runner receipt');
    exactObject(receipt.controller, [
      'wrapperPath', 'wrapperSha256', 'nodePath', 'nodeSha256', 'nodeVersion',
      'launcherPath', 'launcherSha256', 'buildReceiptPath', 'buildReceiptSha256',
      'compilerPath', 'compilerSha256', 'hostPlatform', 'hostArchitecture',
      'binaryFormat', 'wrapperSourceSha256', 'serviceUser', 'serviceUid',
      'serviceGroup', 'serviceGid', 'serviceUidUnique', 'serviceGidUnique',
      'supplementaryGroupCount',
    ], 'runner controller binding');
    exactObject(receipt.docker, [
      'path', 'sha256', 'version', 'context', 'profile', 'authorityPolicyPath',
      'authorityPolicySha256', 'transport', 'serviceUser', 'serviceUid',
      'serviceGroup', 'serviceGid', 'endpoint', 'socketIdentitySha256',
      'daemonIdentitySha256', 'transportSessionIdentitySha256',
      'dockerConfigPath', 'dockerConfigIdentitySha256',
    ], 'runner Docker binding');
    exactObject(receipt.runtime, ['node', 'npm', 'user', 'runNonce'], 'runner runtime');
    exactObject(receipt.inputs, [
      'packageLockSha256', 'sourceManifestSha256', 'dockerfileSha256',
      'manualSeedManifestSha256', 'apkLockSha256', 'prismaEngineLockSha256',
      'allowedSignersSha256',
      'allowedSignersUid', 'allowedSignersGid', 'allowedSignersMode',
    ], 'runner inputs');
    exactObject(receipt.dependencies, [
      'inventorySha256', 'sbomSha256', 'apkInstalledSha256',
      'prismaEngineInventorySha256', 'componentCount',
    ], 'runner dependencies');
    exactObject(receipt.build, ['receiptSha256', 'argvSha256'], 'runner build');
    exactObject(receipt.egress, [
      'policyPath', 'policySha256', 'allowedAuthority', 'workerNetwork',
      'workerNetworkId', 'egressNetwork', 'egressNetworkId', 'proxyImageId',
      'proxySourceSha256', 'workerNetworkInternal', 'proxyJoinsWorkerNetwork',
      'proxyJoinsEgressNetwork', 'workerJoinsEgressNetwork',
    ], 'runner egress');
    exactObject(receipt.execution, [
      'workerArgvSha256', 'gateArgvSha256', 'databaseProbeArgvSha256', 'proxyArgvSha256',
      'dockerSocketMounted', 'readOnlyRootfs', 'capDropAll', 'noNewPrivileges',
    ], 'runner execution');
    invariant(receipt.schemaVersion === 1 && receipt.scope === contract.RUNNER_RECEIPT_SCOPE
      && SHA40.test(receipt.candidateSha) && receipt.platform === contract.RUNNER_PLATFORM
      && receipt.baseImage === contract.RUNNER_BASE_IMAGE && IMAGE_ID.test(receipt.imageId)
      && receipt.controller?.wrapperPath === PRODUCTION_WRAPPER
      && receipt.controller?.nodePath === PRODUCTION_NODE
      && receipt.controller?.launcherPath === PRODUCTION_CONTROLLER
      && receipt.controller?.buildReceiptPath === PRODUCTION_CONTROLLER_BUILD_RECEIPT
      && receipt.controller?.compilerPath === PRODUCTION_COMPILER
      && receipt.controller?.hostPlatform === 'darwin'
      && receipt.controller?.hostArchitecture === 'arm64'
      && receipt.controller?.binaryFormat === 'mach-o-arm64'
      && receipt.controller?.nodeVersion === contract.NODE_VERSION
      && receipt.controller?.serviceUser === DEDICATED_DOCKER_SERVICE_USER
      && Number.isSafeInteger(receipt.controller?.serviceUid)
      && receipt.controller.serviceUid > 0 && receipt.controller.serviceUid < 500
      && receipt.controller?.serviceGroup === DEDICATED_DOCKER_SERVICE_GROUP
      && Number.isSafeInteger(receipt.controller?.serviceGid)
      && receipt.controller.serviceGid > 0 && receipt.controller.serviceGid < 500
      && receipt.controller.serviceUidUnique === true
      && receipt.controller.serviceGidUnique === true
      && receipt.controller.supplementaryGroupCount === 0
      && receipt.inputs?.allowedSignersUid === receipt.controller.serviceUid
      && receipt.inputs?.allowedSignersGid === receipt.controller.serviceGid
      && receipt.inputs?.allowedSignersMode === 0o600
      && SHA64.test(receipt.controller?.wrapperSha256)
      && SHA64.test(receipt.controller?.nodeSha256)
      && SHA64.test(receipt.controller?.launcherSha256)
      && SHA64.test(receipt.controller?.buildReceiptSha256)
      && SHA64.test(receipt.controller?.compilerSha256)
      && SHA64.test(receipt.controller?.wrapperSourceSha256)
      && receipt.docker?.path === contract.TRUSTED_DOCKER_PATH
      && receipt.docker?.version === contract.DOCKER_VERSION && SHA64.test(receipt.docker?.sha256)
      && receipt.docker?.context === contract.DOCKER_CONTEXT
      && receipt.docker?.profile === contract.COLIMA_PROFILE
      && receipt.docker?.authorityPolicyPath === contract.TRUSTED_DOCKER_AUTHORITY_PATH
      && SHA64.test(receipt.docker?.authorityPolicySha256)
      && receipt.docker?.transport === DEDICATED_DOCKER_TRANSPORT
      && receipt.docker?.serviceUser === receipt.controller?.serviceUser
      && receipt.docker?.serviceUid === receipt.controller?.serviceUid
      && receipt.docker?.serviceGroup === receipt.controller?.serviceGroup
      && receipt.docker?.serviceGid === receipt.controller?.serviceGid
      && receipt.docker?.endpoint === DEDICATED_DOCKER_ENDPOINT
      && SHA64.test(receipt.docker?.socketIdentitySha256)
      && SHA64.test(receipt.docker?.daemonIdentitySha256)
      && SHA64.test(receipt.docker?.transportSessionIdentitySha256)
      && receipt.docker?.dockerConfigPath === contract.TRUSTED_DOCKER_CONFIG_PATH
      && SHA64.test(receipt.docker?.dockerConfigIdentitySha256)
      && receipt.runtime?.node === contract.NODE_VERSION && receipt.runtime?.npm === contract.NPM_VERSION
      && /^[a-f0-9]{32}$/.test(receipt.runtime?.runNonce)
      && [
        receipt.inputs?.packageLockSha256, receipt.inputs?.sourceManifestSha256,
        receipt.inputs?.dockerfileSha256, receipt.inputs?.manualSeedManifestSha256,
        receipt.inputs?.apkLockSha256, receipt.inputs?.prismaEngineLockSha256,
        receipt.inputs?.allowedSignersSha256,
      ].every((value) => SHA64.test(value))
      && SHA64.test(receipt.dependencies?.inventorySha256)
      && SHA64.test(receipt.dependencies?.sbomSha256)
      && SHA64.test(receipt.dependencies?.apkInstalledSha256)
      && SHA64.test(receipt.dependencies?.prismaEngineInventorySha256)
      && Number.isSafeInteger(receipt.dependencies?.componentCount)
      && receipt.dependencies.componentCount > 0
      && SHA64.test(receipt.build?.receiptSha256)
      && SHA64.test(receipt.build?.argvSha256)
      && receipt.egress?.policyPath === contract.TRUSTED_EGRESS_POLICY_PATH
      && receipt.egress?.allowedAuthority === contract.OPENAI_AUTHORITY
      && receipt.egress?.egressNetwork === contract.EGRESS_NETWORK
      && /^neryth-ai-eval-internal-[a-f0-9]{12}$/.test(receipt.egress?.workerNetwork)
      && SHA64.test(receipt.egress?.workerNetworkId)
      && SHA64.test(receipt.egress?.egressNetworkId)
      && IMAGE_ID.test(receipt.egress?.proxyImageId)
      && SHA64.test(receipt.egress?.proxySourceSha256)
      && SHA64.test(receipt.egress?.policySha256)
      && receipt.egress?.workerNetworkInternal === true
      && receipt.egress?.proxyJoinsWorkerNetwork === true
      && receipt.egress?.proxyJoinsEgressNetwork === true
      && receipt.egress?.workerJoinsEgressNetwork === false
      && SHA64.test(receipt.execution?.workerArgvSha256)
      && SHA64.test(receipt.execution?.gateArgvSha256)
      && SHA64.test(receipt.execution?.databaseProbeArgvSha256)
      && SHA64.test(receipt.execution?.proxyArgvSha256)
      && receipt.execution?.dockerSocketMounted === false
      && receipt.execution?.readOnlyRootfs === true
      && receipt.execution?.capDropAll === true
      && receipt.execution?.noNewPrivileges === true,
    'runner receipt is invalid');
    return Object.freeze(structuredClone(receipt));
  };
  return Object.freeze(contract);
}

function committedBytes(repositoryRoot, expectedSha, relative) {
  return Buffer.from(execute(TRUSTED_GIT_PATH, [
    '-C', repositoryRoot, 'show', `${expectedSha}:${relative}`,
  ], { encoding: null, env: fixedEnvironment(), timeout: 30_000, label: `committed ${relative}` }));
}

function hashRunnerSources(repositoryRoot, expectedSha, contract) {
  const values = Object.fromEntries(contract.RUNNER_SOURCE_FILES.map((relative) => {
    return [relative, sha256(committedBytes(repositoryRoot, expectedSha, relative))];
  }));
  return { values, manifestSha256: hashNamed('neryth-ai-eval-source-v1', values) };
}

function committedArchive(repositoryRoot, expectedSha) {
  return Buffer.from(execute(TRUSTED_GIT_PATH, [
    '-C', repositoryRoot, 'archive', '--format=tar', expectedSha,
  ], { encoding: null, env: fixedEnvironment(), timeout: 120_000, maxBuffer: 1024 * 1024 * 1024,
    label: 'immutable candidate archive' }));
}

function validateEgressPolicy(contract) {
  assertRootOwnedAncestors(contract.TRUSTED_EGRESS_POLICY_PATH, 'AI eval egress policy');
  const bytes = boundRead(contract.TRUSTED_EGRESS_POLICY_PATH, 'AI eval egress policy', 64 * 1024, {
    rootOwned: true,
  });
  const policy = JSON.parse(bytes.toString('utf8'));
  exactObject(policy, [
    'schemaVersion', 'scope', 'allowedAuthority', 'egressNetwork',
    'egressNetworkId', 'proxySourceSha256',
  ], 'AI eval egress policy');
  invariant(policy.schemaVersion === 1 && policy.scope === 'neryth-ai-eval-egress-v1'
    && policy.allowedAuthority === contract.OPENAI_AUTHORITY
    && policy.egressNetwork === contract.EGRESS_NETWORK
    && SHA64.test(policy.egressNetworkId)
    && SHA64.test(policy.proxySourceSha256), 'AI eval egress policy is invalid');
  return { policy, bytes, sha256: sha256(bytes) };
}

function dockerContextArgs(args) {
  invariant(Array.isArray(args) && args.length > 0
    && !args.some(value => ['--context', '--host', '-H'].includes(value)
      || String(value).startsWith('--context=') || String(value).startsWith('--host=')),
  'caller-selected Docker authority is forbidden');
  return ['--context', 'colima-neryth-staging', ...args];
}

function assertSameDockerAuthority(expected, actual) {
  invariant(canonicalBytes(expected).equals(canonicalBytes(actual)), 'Docker authority drifted');
}

function validateDockerAuthorityPolicy(value, contract = null) {
  exactKeySet(value, [
    'schemaVersion', 'scope', 'dockerPath', 'dockerSha256', 'clientVersion',
    'context', 'profile', 'runnerPlatform', 'authority',
  ], 'Docker authority policy');
  exactKeySet(value.authority, [
    'transport', 'serviceUser', 'serviceUid', 'serviceGroup', 'serviceGid',
    'context', 'profile', 'endpoint', 'daemon',
  ], 'Docker authority policy authority');
  exactKeySet(value.authority.daemon, [
    'id', 'name', 'serverVersion', 'osType', 'architecture', 'operatingSystem',
    'dockerRootDir', 'driver', 'securityOptionsSha256',
  ], 'Docker authority policy daemon');
  const expectedDockerPath = contract?.TRUSTED_DOCKER_PATH ?? '/opt/neryth/bin/docker-29.6.1';
  const expectedVersion = contract?.DOCKER_VERSION ?? '29.6.1';
  const expectedContext = contract?.DOCKER_CONTEXT ?? 'colima-neryth-staging';
  const expectedProfile = contract?.COLIMA_PROFILE ?? 'neryth-staging';
  const expectedPlatform = contract?.RUNNER_PLATFORM ?? 'linux/arm64';
  const authority = value.authority;
  const daemon = authority.daemon;
  const nonEmpty = entry => typeof entry === 'string' && entry.length > 0
    && entry.length <= 1024
    && [...entry].every(character => character.codePointAt(0) >= 0x20
      && character.codePointAt(0) !== 0x7f);
  invariant(value.schemaVersion === 1 && value.scope === 'neryth-ai-eval-docker-authority-v1'
    && value.dockerPath === expectedDockerPath && SHA64.test(value.dockerSha256)
    && value.clientVersion === expectedVersion && value.context === expectedContext
    && value.profile === expectedProfile && value.runnerPlatform === expectedPlatform
    && authority.transport === DEDICATED_DOCKER_TRANSPORT
    && authority.serviceUser === DEDICATED_DOCKER_SERVICE_USER
    && Number.isSafeInteger(authority.serviceUid) && authority.serviceUid > 0
    && authority.serviceUid < 500
    && authority.serviceGroup === DEDICATED_DOCKER_SERVICE_GROUP
    && Number.isSafeInteger(authority.serviceGid) && authority.serviceGid > 0
    && authority.serviceGid < 500
    && authority.context === expectedContext && authority.profile === expectedProfile
    && authority.endpoint === DEDICATED_DOCKER_ENDPOINT
    && nonEmpty(daemon.id) && nonEmpty(daemon.name) && nonEmpty(daemon.serverVersion)
    && daemon.osType === 'linux'
    && daemon.architecture === 'arm64'
    && nonEmpty(daemon.operatingSystem)
    && typeof daemon.dockerRootDir === 'string' && path.isAbsolute(daemon.dockerRootDir)
    && path.normalize(daemon.dockerRootDir) === daemon.dockerRootDir
    && nonEmpty(daemon.driver)
    && SHA64.test(daemon.securityOptionsSha256),
  'Docker authority policy is invalid');
  return structuredClone(value);
}

function attestDedicatedDockerSocket(authority, dependencies = {}) {
  const processUid = dependencies.processUid
    ?? (typeof process.getuid === 'function' ? process.getuid() : -1);
  invariant(processUid === authority.serviceUid && processUid > 0,
    'interactive owner is not the dedicated Docker service identity');
  invariant(authority.transport === DEDICATED_DOCKER_TRANSPORT
    && authority.endpoint === DEDICATED_DOCKER_ENDPOINT,
  'Docker endpoint is not the dedicated service transport');
  const socketPath = authority.endpoint.slice('unix://'.length);
  const realpath = dependencies.realpath ?? fs.realpathSync.native;
  const lstat = dependencies.lstat ?? fs.lstatSync;
  invariant(realpath(socketPath) === socketPath, 'dedicated Docker socket path is not canonical');
  const serviceRoot = '/private/var/lib/neryth-ai-eval';
  for (let current = path.dirname(socketPath); ; current = path.dirname(current)) {
    const stat = lstat(current);
    invariant(stat.isDirectory() && !stat.isSymbolicLink()
      && (stat.uid === 0 || stat.uid === authority.serviceUid)
      && (stat.mode & 0o022) === 0,
    'dedicated Docker socket ancestor authority is invalid');
    if (current === serviceRoot) {
      invariant(stat.uid === authority.serviceUid
        && stat.gid === authority.serviceGid
        && (stat.mode & 0o777) === 0o700,
      'dedicated Docker service root authority is invalid');
      break;
    }
    invariant(current.startsWith(`${serviceRoot}${path.sep}`),
      'dedicated Docker socket escaped its service root');
  }
  for (let current = path.dirname(serviceRoot); current !== path.dirname(current);
    current = path.dirname(current)) {
    const stat = lstat(current);
    invariant(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === 0
      && (stat.mode & 0o022) === 0,
    'dedicated Docker service root ancestors are not root-owned');
  }
  const socketStat = lstat(socketPath);
  invariant(socketStat.isSocket() && socketStat.uid === authority.serviceUid
    && socketStat.gid === authority.serviceGid && socketStat.nlink === 1
    && (socketStat.mode & 0o777) === 0o600
    && Number.isFinite(socketStat.birthtimeMs) && socketStat.birthtimeMs > 0
    && Number.isFinite(socketStat.ctimeMs) && socketStat.ctimeMs > 0,
  'dedicated Docker socket authority is invalid');
  dependencies.beforeDockerSpawn?.();
  return Object.freeze({
    dev: socketStat.dev, ino: socketStat.ino, uid: socketStat.uid, gid: socketStat.gid,
    mode: socketStat.mode & 0o777, birthtimeMs: socketStat.birthtimeMs,
    ctimeMs: socketStat.ctimeMs,
  });
}

function parseDockerAuthoritySnapshot(contract, policyAuthority, contextBytes, infoBytes, versionBytes) {
  const contextOutput = contextBytes.trim();
  const context = JSON.parse(contextOutput);
  invariant(context?.Name === contract.DOCKER_CONTEXT
    && typeof context?.Endpoints?.docker?.Host === 'string',
  'Docker context authority is invalid');
  const endpoint = context.Endpoints.docker.Host;
  invariant(endpoint === policyAuthority.endpoint,
    'Docker context is not bound to the dedicated service socket');
  const socket = attestDedicatedDockerSocket(policyAuthority);
  const info = JSON.parse(infoBytes.trim());
  const version = JSON.parse(versionBytes.trim());
  const architecture = info.Architecture === 'aarch64' ? 'arm64' : info.Architecture;
  const securityOptions = Array.isArray(info.SecurityOptions) ? [...info.SecurityOptions].sort() : [];
  invariant(version?.Client?.Version === contract.DOCKER_VERSION
    && typeof version?.Server?.Version === 'string' && version.Server.Version === info.ServerVersion
    && typeof info.ID === 'string' && info.ID.length > 0
    && typeof info.Name === 'string' && info.Name.length > 0
    && info.OSType === 'linux' && architecture === 'arm64'
    && typeof info.OperatingSystem === 'string' && info.OperatingSystem.length > 0
    && typeof info.DockerRootDir === 'string' && path.isAbsolute(info.DockerRootDir)
    && typeof info.Driver === 'string' && info.Driver.length > 0
    && securityOptions.length > 0,
  'Docker daemon is not the exact Linux arm64 staging authority');
  const observedSecurityOptionsSha256 = sha256(canonicalBytes(securityOptions));
  invariant(info.ID === policyAuthority.daemon.id && info.Name === policyAuthority.daemon.name
    && info.ServerVersion === policyAuthority.daemon.serverVersion
    && info.OSType === policyAuthority.daemon.osType
    && architecture === policyAuthority.daemon.architecture
    && info.OperatingSystem === policyAuthority.daemon.operatingSystem
    && info.DockerRootDir === policyAuthority.daemon.dockerRootDir
    && info.Driver === policyAuthority.daemon.driver
    && observedSecurityOptionsSha256 === policyAuthority.daemon.securityOptionsSha256,
  'Docker daemon does not match the dedicated authority policy');
  const daemonBase = {
    id: info.ID,
    name: info.Name,
    serverVersion: info.ServerVersion,
    osType: info.OSType,
    architecture,
    operatingSystem: info.OperatingSystem,
    dockerRootDir: info.DockerRootDir,
    driver: info.Driver,
    securityOptionsSha256: observedSecurityOptionsSha256,
  };
  const daemon = Object.freeze({
    ...daemonBase,
    identitySha256: sha256(canonicalBytes(daemonBase)),
  });
  return Object.freeze({
    transport: policyAuthority.transport,
    serviceUser: policyAuthority.serviceUser,
    serviceUid: policyAuthority.serviceUid,
    serviceGroup: policyAuthority.serviceGroup,
    serviceGid: policyAuthority.serviceGid,
    context: contract.DOCKER_CONTEXT,
    profile: contract.COLIMA_PROFILE,
    endpoint,
    socket,
    daemon,
    transportSessionIdentitySha256: sha256(canonicalBytes({ socket, daemon: daemon.identitySha256 })),
  });
}

function dockerAuthoritySnapshot(contract, policyAuthority, raw) {
  return parseDockerAuthoritySnapshot(
    contract,
    policyAuthority,
    raw(['context', 'inspect', '--format', '{{json .}}', contract.DOCKER_CONTEXT], {
      timeout: 10_000, label: 'Docker context authority',
    }),
    raw(['info', '--format', '{{json .}}'], { timeout: 10_000, label: 'Docker daemon authority' }),
    raw(['version', '--format', '{{json .}}'], { timeout: 10_000, label: 'Docker version authority' }),
  );
}

async function dockerAuthoritySnapshotAsync(contract, policyAuthority, rawAsync, signal) {
  const context = await rawAsync(['context', 'inspect', '--format', '{{json .}}', contract.DOCKER_CONTEXT], {
    timeout: 10_000, signal, label: 'Docker context authority',
  });
  const info = await rawAsync(['info', '--format', '{{json .}}'], {
    timeout: 10_000, signal, label: 'Docker daemon authority',
  });
  const version = await rawAsync(['version', '--format', '{{json .}}'], {
    timeout: 10_000, signal, label: 'Docker version authority',
  });
  return parseDockerAuthoritySnapshot(contract, policyAuthority, context, info, version);
}

function dockerController(contract) {
  invariant(process.platform === 'darwin' && process.arch === 'arm64',
    'Docker controller requires the owner Mac Darwin arm64 execution locus');
  const initialExecutable = trustedExecutable(contract.TRUSTED_DOCKER_PATH, 'Pinned Docker controller');
  const bytes = boundRead(contract.TRUSTED_DOCKER_PATH, 'Pinned Docker controller', 128 * 1024 * 1024, {
    rootOwned: true,
  });
  assertRootOwnedAncestors(contract.TRUSTED_DOCKER_AUTHORITY_PATH, 'Docker authority policy');
  const policyBytes = boundRead(
    contract.TRUSTED_DOCKER_AUTHORITY_PATH,
    'Docker authority policy',
    128 * 1024,
    { rootOwned: true },
  );
  const policy = validateDockerAuthorityPolicy(JSON.parse(policyBytes.toString('utf8')), contract);
  invariant(policy.dockerSha256 === sha256(bytes), 'Docker authority policy binary digest is invalid');
  const initialDockerConfig = bindDockerConfig(contract, policy.authority?.endpoint);
  const attestDockerConfig = () => {
    const current = bindDockerConfig(contract, policy.authority?.endpoint);
    invariant(current.identitySha256 === initialDockerConfig.identitySha256,
      'Docker config authority drifted');
    return current;
  };
  const env = { DOCKER_CONFIG: contract.TRUSTED_DOCKER_CONFIG_PATH,
    LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC', HOME: '/var/empty' };
  const initialSocket = attestDedicatedDockerSocket(policy.authority);
  const attestDockerSocket = () => {
    const current = attestDedicatedDockerSocket(policy.authority);
    invariant(canonicalBytes(current).equals(canonicalBytes(initialSocket)),
      'dedicated Docker socket instance drifted');
    return current;
  };
  const raw = (args, options = {}) => {
    attestDockerConfig();
    attestDockerSocket();
    try {
      return execute(contract.TRUSTED_DOCKER_PATH, dockerContextArgs(args), {
      env, timeout: options.timeout ?? 120_000, maxBuffer: options.maxBuffer,
      encoding: options.encoding, input: options.input, label: options.label ?? 'Pinned Docker',
      });
    } finally {
      attestDockerSocket();
      attestDockerConfig();
    }
  };
  const rawAsync = async (args, options = {}) => {
    attestDockerConfig();
    attestDockerSocket();
    try {
      return await runInterruptible(contract.TRUSTED_DOCKER_PATH, dockerContextArgs(args), {
      env, timeout: options.timeout ?? 120_000, maxBuffer: options.maxBuffer,
      encoding: options.encoding, input: options.input, signal: options.signal,
      label: options.label ?? 'Pinned Docker',
      });
    } finally {
      attestDockerSocket();
      attestDockerConfig();
    }
  };
  const initialAuthority = dockerAuthoritySnapshot(contract, policy.authority, raw);
  const assertExecutable = () => {
    const current = trustedExecutable(contract.TRUSTED_DOCKER_PATH, 'Pinned Docker controller');
    invariant(initialExecutable.dev === current.dev && initialExecutable.ino === current.ino
      && initialExecutable.uid === current.uid && initialExecutable.mode === current.mode
      && initialExecutable.size === current.size && initialExecutable.mtimeMs === current.mtimeMs,
    'Pinned Docker identity changed during controller verification');
  };
  const attest = () => {
    assertExecutable();
    const current = dockerAuthoritySnapshot(contract, policy.authority, raw);
    assertSameDockerAuthority(initialAuthority, current);
    return current;
  };
  const attestAsync = async signal => {
    assertExecutable();
    const current = await dockerAuthoritySnapshotAsync(contract, policy.authority, rawAsync, signal);
    assertSameDockerAuthority(initialAuthority, current);
    return current;
  };
  const run = (args, options = {}) => {
    attest();
    const output = raw(args, options);
    attest();
    return output;
  };
  const runAsync = async (args, options = {}) => {
    await attestAsync(options.signal);
    try {
      return await rawAsync(args, options);
    } finally {
      await attestAsync();
    }
  };
  return {
    run,
    runAsync,
    raw,
    rawAsync,
    finalize: attest,
    finalizeAsync: attestAsync,
    sha256: sha256(bytes),
    version: contract.DOCKER_VERSION,
    path: contract.TRUSTED_DOCKER_PATH,
    env,
    context: contract.DOCKER_CONTEXT,
    profile: contract.COLIMA_PROFILE,
    authority: initialAuthority,
    authorityPolicyPath: contract.TRUSTED_DOCKER_AUTHORITY_PATH,
    authorityPolicySha256: sha256(policyBytes),
    dockerConfigPath: initialDockerConfig.root,
    dockerConfigIdentitySha256: initialDockerConfig.identitySha256,
  };
}

function inspectSingle(docker, type, identity) {
  const output = docker.run([type, 'inspect', identity], { timeout: 15_000 });
  const parsed = JSON.parse(output);
  invariant(Array.isArray(parsed) && parsed.length === 1, `${type} inspect result is invalid`);
  return parsed[0];
}

async function inspectSingleAsync(docker, type, identity, signal) {
  const output = await docker.runAsync([type, 'inspect', identity], { timeout: 15_000, signal });
  const parsed = JSON.parse(output);
  invariant(Array.isArray(parsed) && parsed.length === 1, `${type} inspect result is invalid`);
  return parsed[0];
}

async function verifyRunnerImageAsync(docker, contract, imageIdentity, expected, signal) {
  const image = await inspectSingleAsync(docker, 'image', imageIdentity, signal);
  invariant(IMAGE_ID.test(image.Id) && image.Id === (expected.imageId ?? image.Id), 'runner image ID drifted');
  invariant(image.Os === 'linux' && image.Architecture === 'arm64', 'runner image platform drifted');
  invariant(image.Config?.Labels?.['com.neryth.ai-eval.runner'] === 'v1'
    && image.Config?.Labels?.['com.neryth.ai-eval.source-sha'] === expected.candidateSha
    && image.Config?.Labels?.['com.neryth.ai-eval.base-image'] === contract.RUNNER_BASE_IMAGE
    && image.Config?.Labels?.['com.neryth.ai-eval.package-lock-sha256'] === expected.packageLockSha256
    && image.Config?.Labels?.['com.neryth.ai-eval.source-manifest-sha256'] === expected.sourceManifestSha256,
  'runner image labels drifted');
  const configText = JSON.stringify({ env: image.Config?.Env, cmd: image.Config?.Cmd, entrypoint: image.Config?.Entrypoint });
  invariant(!/OPENAI_API_KEY|DOCKER_HOST|docker\.sock/u.test(configText),
    'runner image configuration exposes forbidden authority or credentials');
  return image;
}

async function pullAndVerifyRuntimeImage(docker, contract, imageReference, label, signal) {
  await docker.runAsync(['image', 'pull', '--platform', contract.RUNNER_PLATFORM, imageReference], {
    timeout: 10 * 60_000,
    signal,
    label: `${label} image pull`,
  });
  const image = await inspectSingleAsync(docker, 'image', imageReference, signal);
  invariant(IMAGE_ID.test(image.Id) && image.Os === 'linux' && image.Architecture === 'arm64'
    && Array.isArray(image.RepoDigests) && image.RepoDigests.some(value => value.endsWith(
      `@${imageReference.split('@')[1]}`,
    )), `${label} image digest or platform drifted`);
  return image;
}

function validateApkEvidence(apkLockBytes, apkInventoryBytes) {
  const lock = JSON.parse(Buffer.from(apkLockBytes).toString('utf8'));
  exactObject(lock, [
    'schemaVersion', 'scope', 'alpineBranch', 'architecture', 'packages',
  ], 'APK lock');
  invariant(lock.schemaVersion === 1 && lock.scope === 'neryth-ai-eval-apk-lock-v1'
    && lock.alpineBranch === 'v3.21' && lock.architecture === 'aarch64'
    && Array.isArray(lock.packages) && lock.packages.length === 6,
  'APK lock header is invalid');
  const lines = Buffer.from(apkInventoryBytes).toString('utf8').trimEnd().split('\n');
  invariant(lines.length > 0 && lines.length <= 512
    && lines.join('\n') === [...lines].sort().join('\n')
    && lines.every(line => /^[a-zA-Z0-9+_.-]+-[0-9][a-zA-Z0-9+_.-]*$/u.test(line)),
  'APK installed inventory is invalid');
  for (const item of lock.packages) {
    exactObject(item, ['name', 'version', 'url', 'sha256'], 'APK lock package');
    invariant(/^[a-z0-9+_.-]+$/u.test(item.name)
      && /^[0-9][A-Za-z0-9+_.-]+-r[0-9]+$/u.test(item.version)
      && item.url === `https://dl-cdn.alpinelinux.org/alpine/v3.21/main/aarch64/${item.name}-${item.version}.apk`
      && SHA64.test(item.sha256)
      && lines.includes(`${item.name}-${item.version}`),
    'APK lock package is not present with its exact installed version');
  }
  return Object.freeze({
    apkLockSha256: sha256(apkLockBytes),
    apkInstalledSha256: sha256(apkInventoryBytes),
  });
}

function validatePrismaEngineEvidence(contract, lockBytes, inventoryBytes) {
  const lock = JSON.parse(Buffer.from(lockBytes).toString('utf8'));
  exactObject(lock, [
    'schemaVersion', 'scope', 'prismaVersion', 'engineCommit', 'platform', 'artifacts',
  ], 'Prisma engine lock');
  invariant(lock.schemaVersion === 1 && lock.scope === 'neryth-ai-eval-prisma-engines-v1'
    && lock.prismaVersion === contract.PRISMA_VERSION
    && lock.engineCommit === contract.PRISMA_ENGINE_COMMIT
    && lock.platform === contract.PRISMA_ENGINE_PLATFORM
    && Array.isArray(lock.artifacts) && lock.artifacts.length === 2,
  'Prisma engine lock identity is invalid');
  const expectedNames = ['libquery-engine', 'schema-engine'];
  const expectedFiles = ['libquery_engine.so.node', 'schema-engine'];
  for (const [index, artifact] of lock.artifacts.entries()) {
    exactObject(artifact, [
      'name', 'fileName', 'url', 'compressedSha256', 'expandedSha256',
      'compressedSize', 'expandedSize',
    ], `Prisma engine lock artifact ${index}`);
    invariant(artifact.name === expectedNames[index]
      && artifact.fileName === expectedFiles[index]
      && artifact.url === `https://binaries.prisma.sh/all_commits/${contract.PRISMA_ENGINE_COMMIT}/${contract.PRISMA_ENGINE_PLATFORM}/${expectedFiles[index]}.gz`
      && SHA64.test(artifact.compressedSha256) && SHA64.test(artifact.expandedSha256)
      && Number.isSafeInteger(artifact.compressedSize) && artifact.compressedSize > 0
      && Number.isSafeInteger(artifact.expandedSize) && artifact.expandedSize > 0,
    `Prisma engine lock artifact ${index} is invalid`);
  }
  const inventory = JSON.parse(Buffer.from(inventoryBytes).toString('utf8'));
  exactObject(inventory, [
    'engineCommit', 'engines', 'lockSha256', 'platform', 'prismaVersion',
    'schemaVersion', 'scope',
  ], 'Prisma engine inventory');
  invariant(canonicalBytes(inventory).equals(Buffer.from(inventoryBytes)),
    'Prisma engine inventory is not canonical');
  invariant(inventory.schemaVersion === 1
    && inventory.scope === 'neryth-ai-eval-prisma-engine-inventory-v1'
    && inventory.prismaVersion === lock.prismaVersion
    && inventory.engineCommit === lock.engineCommit
    && inventory.platform === lock.platform
    && inventory.lockSha256 === sha256(lockBytes)
    && Array.isArray(inventory.engines) && inventory.engines.length === lock.artifacts.length,
  'Prisma engine inventory identity is invalid');
  for (const [index, engine] of inventory.engines.entries()) {
    exactObject(engine, ['fileName', 'name', 'path', 'sha256', 'size'],
      `Prisma engine inventory entry ${index}`);
    const artifact = lock.artifacts[index];
    invariant(engine.name === artifact.name && engine.fileName === artifact.fileName
      && engine.path === `/opt/neryth-prisma-engines/${artifact.fileName}`
      && engine.sha256 === artifact.expandedSha256
      && engine.size === artifact.expandedSize,
    `Prisma engine inventory entry ${index} does not match the independent lock`);
  }
  return Object.freeze({
    prismaEngineLockSha256: sha256(lockBytes),
    prismaEngineInventorySha256: sha256(inventoryBytes),
  });
}

async function copyImageEvidenceFile(docker, containerId, source, destination, maxBytes, journal = null, signal) {
  invariant(!fs.existsSync(destination), 'image evidence destination already exists');
  if (journal) {
    const relative = path.relative(journal.header.runtimeRoot, destination);
    invariant(relative && !path.isAbsolute(relative) && !relative.split(path.sep).includes('..'),
      'image evidence runtime destination escaped its journal');
    journal.append({ type: 'intent', kind: 'runtime-file', relative });
  }
  await docker.runAsync(['container', 'cp', `${containerId}:${source}`, destination], {
    timeout: 30_000,
    signal,
    label: 'image evidence copy',
  });
  const stat = fs.lstatSync(destination);
  const uid = typeof process.getuid === 'function' ? process.getuid() : stat.uid;
  invariant(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1
    && stat.uid === uid && stat.size > 0 && stat.size <= maxBytes,
  'image evidence copy metadata is invalid');
  fs.chmodSync(destination, 0o600);
  fsyncDirectory(path.dirname(destination));
  const copied = boundRead(destination, 'copied image evidence', maxBytes, { private: true });
  if (journal) {
    const final = fs.lstatSync(destination);
    const relative = path.relative(journal.header.runtimeRoot, destination);
    journal.append({
      type: 'created', kind: 'runtime-file', relative,
      dev: final.dev, ino: final.ino, uid: final.uid, gid: final.gid,
      mode: final.mode, size: final.size, sha256: sha256(copied),
    });
  }
  return copied;
}

async function extractImageEvidence(
  docker,
  contract,
  imageId,
  destinationRoot,
  journal,
  runNonce,
  suffix,
  apkLockBytes,
  prismaEngineLockBytes,
  journalCopiedFiles = false,
  signal,
) {
  const name = `neryth-ai-eval-evidence-${suffix}`;
  registerDockerIntent(journal, 'container', name);
  const containerId = (await docker.runAsync([
    'container', 'create', '--name', name, '--platform', contract.RUNNER_PLATFORM,
    '--network', 'none', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--pids-limit', '16', '--memory', '64m',
    '--cpus', '0.25', '--label', `com.neryth.ai-eval.run=${runNonce}`,
    '--entrypoint', '/bin/true', imageId,
  ], { timeout: 30_000, signal })).trim();
  invariant(/^[0-9a-f]{64}$/u.test(containerId), 'image evidence container ID is invalid');
  const inspect = await inspectSingleAsync(docker, 'container', containerId, signal);
  invariant(inspect.Id === containerId && String(inspect.Name).replace(/^\//u, '') === name
    && inspect.Config?.Labels?.['com.neryth.ai-eval.run'] === runNonce
    && inspect.HostConfig?.ReadonlyRootfs === true
    && inspect.HostConfig?.NetworkMode === 'none',
  'image evidence container isolation drifted');
  registerDockerCreated(journal, 'container', name, containerId);
  const mapping = [
    ['/opt/neryth/ai-eval-evidence/image-build-receipt.json', RUNNER_BUILD_RECEIPT, 4 * 1024 * 1024],
    ['/opt/neryth/ai-eval-evidence/dependency-inventory.json', RUNNER_INVENTORY, 32 * 1024 * 1024],
    ['/opt/neryth/ai-eval-evidence/sbom.cdx.json', RUNNER_SBOM, 64 * 1024 * 1024],
    ['/opt/neryth/ai-eval-evidence/apk-installed.txt', RUNNER_APK_INVENTORY, 4 * 1024 * 1024],
    ['/opt/neryth/ai-eval-evidence/prisma-engine-inventory.json', RUNNER_PRISMA_ENGINE_INVENTORY, 64 * 1024],
  ];
  const bytes = {};
  for (const [source, fileName, maxBytes] of mapping) {
    bytes[fileName] = await copyImageEvidenceFile(
      docker, containerId, source, path.join(destinationRoot, fileName), maxBytes,
      journalCopiedFiles ? journal : null, signal,
    );
  }
  await docker.runAsync(['container', 'rm', '--force', containerId], { timeout: 30_000, signal });
  invariant(await inspectOptionalOwnedObjectAsync(docker, 'container', name, signal) === null,
    'image evidence container cleanup is incomplete');
  const inventory = JSON.parse(bytes[RUNNER_INVENTORY].toString('utf8'));
  const sbom = JSON.parse(bytes[RUNNER_SBOM].toString('utf8'));
  invariant(inventory && typeof inventory === 'object' && sbom?.bomFormat === 'CycloneDX'
    && Array.isArray(sbom.components) && sbom.components.length > 0,
  'dependency inventory or CycloneDX SBOM structure is invalid');
  const apk = validateApkEvidence(
    apkLockBytes,
    bytes[RUNNER_APK_INVENTORY],
  );
  const prismaEngine = validatePrismaEngineEvidence(
    contract,
    prismaEngineLockBytes,
    bytes[RUNNER_PRISMA_ENGINE_INVENTORY],
  );
  const value = JSON.parse(bytes[RUNNER_BUILD_RECEIPT].toString('utf8'));
  invariant(value.prismaEngineLockSha256 === prismaEngine.prismaEngineLockSha256
    && value.prismaEngineInventorySha256 === prismaEngine.prismaEngineInventorySha256,
  'Prisma engine build receipt drifted from independently verified engine evidence');
  return Object.freeze({
    value,
    receiptBytes: bytes[RUNNER_BUILD_RECEIPT],
    inventoryBytes: bytes[RUNNER_INVENTORY],
    sbomBytes: bytes[RUNNER_SBOM],
    apkInventoryBytes: bytes[RUNNER_APK_INVENTORY],
    prismaEngineInventoryBytes: bytes[RUNNER_PRISMA_ENGINE_INVENTORY],
    apk,
    prismaEngine,
  });
}

function verifyBuildReceipt(contract, receipt, expected) {
  exactObject(receipt, [
    'schemaVersion', 'scope', 'candidateSha', 'platform', 'baseImage', 'node', 'npm',
    'packageLockSha256', 'sourceFiles', 'sourceManifestSha256', 'dockerfileSha256',
    'apkLockSha256', 'prismaEngineLockSha256', 'prismaEngineInventorySha256',
    'apkInstalledSha256', 'dependencyInventorySha256',
    'sbomSha256', 'sbomComponentCount',
  ], 'image build receipt');
  invariant(receipt.schemaVersion === 1 && receipt.scope === 'neryth-ai-evaluation-image-build-v1'
    && receipt.candidateSha === expected.candidateSha && receipt.platform === contract.RUNNER_PLATFORM
    && receipt.baseImage === contract.RUNNER_BASE_IMAGE && receipt.node === contract.NODE_VERSION
    && receipt.npm === contract.NPM_VERSION && receipt.packageLockSha256 === expected.packageLockSha256
    && receipt.packageLockSha256 === receipt.sourceFiles?.['backend/package-lock.json']
    && receipt.sourceManifestSha256 === expected.sourceManifestSha256
    && receipt.dockerfileSha256 === expected.dockerfileSha256
    && receipt.dockerfileSha256 === receipt.sourceFiles?.[contract.RUNNER_DOCKERFILE]
    && receipt.apkLockSha256 === expected.apkLockSha256
    && receipt.apkLockSha256 === receipt.sourceFiles?.['backend/scripts/ai-eval-apk-lock.json']
    && receipt.prismaEngineLockSha256 === expected.prismaEngineLockSha256
    && receipt.prismaEngineLockSha256
      === receipt.sourceFiles?.['backend/scripts/ai-eval-prisma-engine-lock.json']
    && SHA64.test(receipt.prismaEngineInventorySha256)
    && SHA64.test(receipt.apkInstalledSha256)
    && receipt.dependencyInventorySha256 && SHA64.test(receipt.dependencyInventorySha256)
    && receipt.sbomSha256 && SHA64.test(receipt.sbomSha256)
    && Number.isSafeInteger(receipt.sbomComponentCount) && receipt.sbomComponentCount > 0,
  'image build receipt does not match the exact candidate');
  invariant(canonicalBytes(receipt.sourceFiles).equals(canonicalBytes(expected.sourceFiles)),
    'image source inventory does not match the exact candidate');
}

function cleanupReceipt(worker) {
  const validated = validateCleanupReceipt(worker, false);
  return {
    ...validated,
    containers: 0,
    volumes: 0,
    networks: 0,
    boundPorts: 0,
    evaluatorProcesses: 0,
    temporarySecrets: 0,
    completedAt: new Date().toISOString(),
  };
}

const DATABASE_CLEANUP_KEYS = Object.freeze([
  'documentEmbeddings', 'documents', 'conversations', 'conversationMessages',
  'aiCostLogs', 'aiUsageQuotas', 'usageMeteringBuckets', 'facilityAssignments',
  'users', 'facilities', 'facilityTypes', 'companies',
]);
const WORKER_CLEANUP_KEYS = Object.freeze([
  'databaseOwnedRows', 'databaseOwnedRowsByTenant', 'redisOwnedKeys',
  'tempDownloads', 'uploadedFiles', 'conversationsAndMessages',
  'aiUsageAndCostRows', 'bullMqOwnedKeys', 'fixtureCompanies',
  'fixtureFacilities', 'fixtureUsers',
]);
const FINAL_CLEANUP_KEYS = Object.freeze([
  ...WORKER_CLEANUP_KEYS, 'containers', 'volumes', 'networks', 'boundPorts',
  'evaluatorProcesses', 'temporarySecrets', 'completedAt',
]);

function validateZeroCleanupMap(value, label) {
  exactCleanupObject(value, DATABASE_CLEANUP_KEYS, label);
  invariant(Object.values(value).every(entry => Number.isSafeInteger(entry) && entry === 0),
    `${label} is not exact zero numeric evidence`);
}

function exactCleanupObject(value, keys, label) {
  invariant(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join('\0') === [...keys].sort().join('\0'),
  `${label} keys are not exact`);
}

function validateCleanupReceipt(value, final) {
  exactCleanupObject(value, final ? FINAL_CLEANUP_KEYS : WORKER_CLEANUP_KEYS,
    final ? 'final cleanup receipt' : 'worker cleanup receipt');
  validateZeroCleanupMap(value.databaseOwnedRows, 'cleanup receipt database rows');
  exactCleanupObject(value.databaseOwnedRowsByTenant, ['primary', 'foreign'],
    'cleanup receipt tenant rows');
  validateZeroCleanupMap(value.databaseOwnedRowsByTenant.primary,
    'cleanup receipt primary tenant rows');
  validateZeroCleanupMap(value.databaseOwnedRowsByTenant.foreign,
    'cleanup receipt foreign tenant rows');
  const scalarKeys = final
    ? FINAL_CLEANUP_KEYS.filter(key => ![
      'databaseOwnedRows', 'databaseOwnedRowsByTenant', 'completedAt',
    ].includes(key))
    : WORKER_CLEANUP_KEYS.filter(key => ![
      'databaseOwnedRows', 'databaseOwnedRowsByTenant',
    ].includes(key));
  invariant(scalarKeys.every(key => Number.isSafeInteger(value[key]) && value[key] === 0),
    'cleanup receipt scalar evidence is not exact zero numeric evidence');
  if (final) invariant(typeof value.completedAt === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value.completedAt)
    && !Number.isNaN(Date.parse(value.completedAt)), 'final cleanup receipt timestamp is invalid');
  return structuredClone(value);
}

function validateCleanupReceiptBytes(bytes, final) {
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0, 'cleanup receipt bytes are invalid');
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); }
  catch { throw new Error('cleanup receipt JSON is invalid'); }
  invariant(canonicalBytes(value).equals(bytes), 'cleanup receipt is not canonical');
  return validateCleanupReceipt(value, final);
}

function numericEvidenceIsZero(value) {
  let count = 0;
  let nonZero = false;
  const visit = (entry) => {
    if (typeof entry === 'number') {
      count += 1;
      if (!Number.isSafeInteger(entry) || entry !== 0) nonZero = true;
      return;
    }
    if (entry && typeof entry === 'object') {
      for (const child of Object.values(entry)) visit(child);
    }
  };
  visit(value);
  return count >= 10 && !nonZero;
}

function createReleaseAttestation(repositoryRoot, artifactDirectory, expectedSha, sourceFiles) {
  const artifacts = Object.fromEntries(ARTIFACT_FILES.map((name) => [
    name, sha256(boundRead(path.join(artifactDirectory, name), `AI quality ${name}`, 128 * 1024 * 1024, { private: true })),
  ]));
  const quality = JSON.parse(boundRead(
    path.join(artifactDirectory, 'ai-quality-gate-evidence.json'),
    'AI quality evidence', 16 * 1024 * 1024, { private: true },
  ).toString('utf8'));
  invariant(quality?.run?.nonce && /^[a-f0-9]{32}$/.test(quality.run.nonce),
    'AI quality evidence nonce is invalid');
  const sourceManifestSha256 = hashNamed('neryth-ai-quality-source-manifest-v1', sourceFiles);
  const attestation = {
    schemaVersion: 3,
    artifactType: 'neryth-ai-quality-release-attestation',
    candidateSha: expectedSha,
    runNonce: quality.run.nonce,
    evaluatorVersion: quality.evaluatorVersion,
    rulesetSha256: quality.rulesetSha256,
    generatedAt: new Date().toISOString(),
    sourceManifestSha256,
    runnerReceiptSha256: artifacts[RUNNER_RECEIPT],
    artifacts,
    cleanupZeroOwned: true,
    bundleSha256: hashNamed(
      `neryth-ai-quality-release-v3\0${expectedSha}\0${quality.run.nonce}\0${sourceManifestSha256}\0${artifacts[RUNNER_RECEIPT]}`,
      artifacts,
    ),
  };
  writeExclusive(path.join(artifactDirectory, RELEASE_ATTESTATION), canonicalBytes(attestation));
  return attestation;
}

function writeRuntimeReceipt(artifactDirectory, contract, input) {
  const receipt = {
    schemaVersion: 1,
    scope: contract.RUNNER_RECEIPT_SCOPE,
    candidateSha: input.candidateSha,
    platform: contract.RUNNER_PLATFORM,
    baseImage: contract.RUNNER_BASE_IMAGE,
    imageId: input.imageId,
    controller: input.controller,
    docker: currentDockerReceiptBinding(input.docker, contract),
    runtime: {
      node: contract.NODE_VERSION, npm: contract.NPM_VERSION,
      user: input.user, runNonce: input.runNonce,
    },
    inputs: {
      packageLockSha256: input.buildReceipt.packageLockSha256,
      sourceManifestSha256: input.buildReceipt.sourceManifestSha256,
      dockerfileSha256: input.buildReceipt.dockerfileSha256,
      manualSeedManifestSha256: input.manualSeedManifestSha256,
      apkLockSha256: input.buildReceipt.apkLockSha256,
      prismaEngineLockSha256: input.buildReceipt.prismaEngineLockSha256,
      allowedSignersSha256: input.allowedSignersSha256,
      allowedSignersUid: input.allowedSignersUid,
      allowedSignersGid: input.allowedSignersGid,
      allowedSignersMode: input.allowedSignersMode,
    },
    dependencies: {
      inventorySha256: input.buildReceipt.dependencyInventorySha256,
      sbomSha256: input.buildReceipt.sbomSha256,
      apkInstalledSha256: input.buildReceipt.apkInstalledSha256,
      prismaEngineInventorySha256: input.buildReceipt.prismaEngineInventorySha256,
      componentCount: input.buildReceipt.sbomComponentCount,
    },
    build: { receiptSha256: input.buildReceiptSha256, argvSha256: input.buildArgvSha256 },
    egress: input.egress,
    execution: input.execution,
  };
  contract.validateRunnerReceipt(receipt);
  writeExclusive(path.join(artifactDirectory, RUNNER_RECEIPT), contract.canonicalBytes(receipt));
  return receipt;
}

function currentDockerReceiptBinding(docker, contract) {
  return Object.freeze({
    path: contract.TRUSTED_DOCKER_PATH,
    sha256: docker.sha256,
    version: contract.DOCKER_VERSION,
    context: contract.DOCKER_CONTEXT,
    profile: contract.COLIMA_PROFILE,
    authorityPolicyPath: docker.authorityPolicyPath,
    authorityPolicySha256: docker.authorityPolicySha256,
    transport: docker.authority.transport,
    serviceUser: docker.authority.serviceUser,
    serviceUid: docker.authority.serviceUid,
    serviceGroup: docker.authority.serviceGroup,
    serviceGid: docker.authority.serviceGid,
    endpoint: docker.authority.endpoint,
    socketIdentitySha256: sha256(canonicalBytes(docker.authority.socket)),
    daemonIdentitySha256: docker.authority.daemon.identitySha256,
    transportSessionIdentitySha256: docker.authority.transportSessionIdentitySha256,
    dockerConfigPath: docker.dockerConfigPath,
    dockerConfigIdentitySha256: docker.dockerConfigIdentitySha256,
  });
}

function verifyDependencyArtifactBytes(receipt, extracted, artifactEvidence) {
  invariant(artifactEvidence[RUNNER_BUILD_RECEIPT].equals(extracted.receiptBytes)
    && artifactEvidence[RUNNER_INVENTORY].equals(extracted.inventoryBytes)
    && artifactEvidence[RUNNER_SBOM].equals(extracted.sbomBytes)
    && artifactEvidence[RUNNER_APK_INVENTORY].equals(extracted.apkInventoryBytes)
    && artifactEvidence[RUNNER_PRISMA_ENGINE_INVENTORY].equals(extracted.prismaEngineInventoryBytes)
    && sha256(extracted.receiptBytes) === receipt.build.receiptSha256
    && extracted.value.dependencyInventorySha256 === receipt.dependencies.inventorySha256
    && extracted.value.sbomSha256 === receipt.dependencies.sbomSha256
    && extracted.value.apkInstalledSha256 === receipt.dependencies.apkInstalledSha256
    && extracted.value.prismaEngineInventorySha256
      === receipt.dependencies.prismaEngineInventorySha256
    && sha256(artifactEvidence[RUNNER_INVENTORY]) === receipt.dependencies.inventorySha256
    && sha256(artifactEvidence[RUNNER_SBOM]) === receipt.dependencies.sbomSha256
    && sha256(artifactEvidence[RUNNER_APK_INVENTORY]) === receipt.dependencies.apkInstalledSha256
    && sha256(artifactEvidence[RUNNER_PRISMA_ENGINE_INVENTORY])
      === receipt.dependencies.prismaEngineInventorySha256,
  'standalone gate dependency evidence drifted');
}

function validateExternalBundle(repositoryRoot, artifact, signature) {
  invariant(artifact && signature, 'quality-gate requires --artifact and --signature');
  const canonicalArtifact = assertOutsideSource(repositoryRoot, artifact, 'quality-gate artifact');
  const canonicalSignature = assertOutsideSource(repositoryRoot, signature, 'quality-gate signature');
  if (__filename === PRODUCTION_CONTROLLER) {
    assertInsideDedicatedServiceRoot(canonicalArtifact, 'quality-gate artifact');
    assertInsideDedicatedServiceRoot(canonicalSignature, 'quality-gate signature');
  }
  assertOwnerOnlyDirectory(canonicalArtifact, 'quality-gate artifact');
  boundRead(canonicalSignature, 'AI quality signature', 64 * 1024, { private: true });
  return { artifact: canonicalArtifact, signature: canonicalSignature };
}

async function inspectOptionalOwnedObjectAsync(docker, kind, name, signal) {
  const listArgs = kind === 'container'
    ? ['container', 'ls', '--all', '--no-trunc', '--filter', `name=^/${name}$`, '--format', '{{.ID}}|{{.Names}}']
    : ['network', 'ls', '--no-trunc', '--filter', `name=^${name}$`, '--format', '{{.ID}}|{{.Name}}'];
  const rows = (await docker.runAsync(listArgs, { timeout: 15_000, signal })).trim().split('\n').filter(Boolean);
  invariant(rows.length <= 1, 'runtime recovery Docker ownership lookup was ambiguous');
  if (rows.length === 0) return null;
  const [id, listedName, ...extra] = rows[0].split('|');
  invariant(extra.length === 0 && id && listedName === name, 'runtime recovery Docker ownership lookup drifted');
  const parsed = JSON.parse(await docker.runAsync([kind, 'inspect', id], { timeout: 15_000, signal }));
  invariant(Array.isArray(parsed) && parsed.length === 1, 'runtime recovery Docker inspect was ambiguous');
  return parsed[0];
}

function cleanupJournalPrivateRuntime(parsed) {
  const objects = exactRuntimeObjects(parsed);
  const sensitivePriority = relative => {
    if (relative.startsWith(`provider-secret${path.sep}`)) return 0;
    if (relative.startsWith(`postgres-owner${path.sep}`)) return 1;
    if (relative.startsWith(`worker-config${path.sep}`)) return 2;
    return 3;
  };
  const files = [...objects.files.entries()].sort(([left], [right]) =>
    sensitivePriority(left) - sensitivePriority(right) || left.localeCompare(right));
  for (const [relative, binding] of files) {
    const file = path.join(parsed.header.runtimeRoot, relative);
    if (fs.existsSync(file)) {
      invariant(binding, 'runtime recovery found an undeclared worker-created file');
      wipeAndUnlinkBoundFile(file, binding);
    }
  }
  const directories = [...objects.directories.entries()].sort(([left], [right]) => {
    if (left === '.') return 1;
    if (right === '.') return -1;
    return right.split(path.sep).length - left.split(path.sep).length;
  });
  for (const [relative, binding] of directories) {
    const directory = relative === '.' ? parsed.header.runtimeRoot : path.join(parsed.header.runtimeRoot, relative);
    if (!fs.existsSync(directory)) continue;
    invariant(binding, 'runtime recovery found a directory without a durable inode binding');
    const stat = fs.lstatSync(directory);
    invariant(stat.isDirectory() && !stat.isSymbolicLink()
      && stat.dev === binding.dev && stat.ino === binding.ino
      && stat.uid === binding.uid && stat.gid === binding.gid
      && stat.mode === binding.mode,
    'runtime recovery directory binding drifted');
    invariant(fs.readdirSync(directory).length === 0,
      'runtime recovery found an undeclared runtime path');
    fs.rmdirSync(directory);
    fsyncDirectory(path.dirname(directory));
  }
  return objects;
}

async function cleanupJournalRuntimeAsync(docker, parsed, journalPath) {
  const objects = exactRuntimeObjects(parsed);
  for (const [name, binding] of [...objects.containers.entries()].reverse()) {
    const inspected = await inspectOptionalOwnedObjectAsync(docker, 'container', name);
    if (!inspected) continue;
    const actualName = String(inspected.Name ?? '').replace(/^\//u, '');
    const labels = inspected.Config?.Labels ?? {};
    invariant(actualName === name && labels['com.neryth.ai-eval.run'] === parsed.header.runNonce
      && (!binding.id || inspected.Id === binding.id), 'runtime recovery refused a container without exact ownership');
    await docker.runAsync(['container', 'rm', '--force', inspected.Id], { timeout: 30_000 });
    invariant(await inspectOptionalOwnedObjectAsync(docker, 'container', name) === null,
      'runtime recovery container removal was incomplete');
  }
  for (const [name, binding] of [...objects.networks.entries()].reverse()) {
    const inspected = await inspectOptionalOwnedObjectAsync(docker, 'network', name);
    if (!inspected) continue;
    invariant(inspected.Name === name && inspected.Labels?.['com.neryth.ai-eval.run'] === parsed.header.runNonce
      && (!binding.id || inspected.Id === binding.id), 'runtime recovery refused a network without exact ownership');
    await docker.runAsync(['network', 'rm', inspected.Id], { timeout: 30_000 });
    invariant(await inspectOptionalOwnedObjectAsync(docker, 'network', name) === null,
      'runtime recovery network removal was incomplete');
  }
  cleanupJournalPrivateRuntime(parsed);
  const journalStat = fs.lstatSync(journalPath);
  invariant(journalStat.isFile() && journalStat.nlink === 1 && (journalStat.mode & 0o777) === 0o600,
    'runtime recovery journal path drifted');
  fs.unlinkSync(journalPath); fsyncDirectory(path.dirname(journalPath));
}

async function recoverInterruptedRuns(docker, stateRoot) {
  const canonicalState = ensureOwnerOnlyDirectory(stateRoot);
  const journalRoot = ensureOwnerOnlyDirectory(path.join(canonicalState, 'journals'));
  const runtimeRoot = ensureOwnerOnlyDirectory(path.join(canonicalState, 'runtime'));
  const entries = fs.readdirSync(journalRoot).sort();
  invariant(entries.length <= 64 && entries.every(name => /^run-[a-f0-9]{32}\.jsonl$/u.test(name)),
    'runtime recovery journal inventory is invalid');
  for (const name of entries) {
    const journalPath = path.join(journalRoot, name);
    const parsed = parseRuntimeJournal(journalPath);
    cleanupJournalPrivateRuntime(parsed);
    invariant(parsed.header.daemonIdentitySha256 === docker.authority.daemon.identitySha256,
      'runtime recovery refused a different Docker daemon identity; Docker cleanup remains pending');
    await cleanupJournalRuntimeAsync(docker, parsed, journalPath);
  }
  invariant(fs.readdirSync(journalRoot).length === 0,
    'runtime recovery did not drain every journal');
  const orphaned = fs.readdirSync(runtimeRoot).sort();
  invariant(orphaned.length <= 64
    && orphaned.every(name => /^run-[a-f0-9]{32}$/u.test(name)),
  'runtime recovery directory inventory is invalid');
  for (const name of orphaned) {
    const directory = path.join(runtimeRoot, name);
    invariant(fs.lstatSync(directory).isDirectory() && fs.readdirSync(directory).length === 0,
      'runtime recovery found an unjournaled non-empty directory');
    fs.rmdirSync(directory);
    fsyncDirectory(runtimeRoot);
  }
}

function registerDockerIntent(journal, kind, name) {
  journal.append({ type: 'intent', kind, name });
}

function registerDockerCreated(journal, kind, name, id) {
  journal.append({ type: 'created', kind, name, id });
}

async function waitForService(docker, container, command, signal) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      await docker.runAsync(['container', 'exec', container, ...command], { timeout: 5_000, signal });
      return;
    } catch {
      // Bound retry on the exact owned container while authority remains attested.
    }
    await new Promise((resolve, reject) => {
      const done = () => { signal?.removeEventListener('abort', abort); resolve(); };
      const timer = setTimeout(done, 500);
      const abort = () => { clearTimeout(timer); reject(new Error('service wait interrupted')); };
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
    });
  }
  throw new Error('disposable evaluator dependency did not become healthy');
}

async function initializeApplicationRole(docker, postgres, databaseName, applicationUser, applicationPassword, signal) {
  invariant(SAFE_DB_ID.test(databaseName) && SAFE_DB_ID.test(applicationUser)
    && typeof applicationPassword === 'string' && applicationPassword.length >= 32
    && !applicationPassword.includes("'"), 'database role bootstrap identity is invalid');
  const sql = Buffer.from([
    `CREATE ROLE ${applicationUser} LOGIN PASSWORD '${applicationPassword}';`,
    `GRANT CONNECT ON DATABASE ${databaseName} TO ${applicationUser};`,
    `GRANT USAGE ON SCHEMA public TO ${applicationUser};`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${applicationUser};`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${applicationUser};`,
    `SELECT CASE WHEN rolcanlogin THEN 'ROLE_OK' ELSE 'ROLE_BAD' END FROM pg_roles WHERE rolname = '${applicationUser}';`,
    '',
  ].join('\n'));
  const output = await docker.runAsync([
    'container', 'exec', '--interactive', postgres,
    'psql', '--no-psqlrc', '--set', 'ON_ERROR_STOP=1', '--tuples-only', '--no-align',
    '--username', 'neryth_eval_owner', '--dbname', databaseName,
  ], { timeout: 30_000, input: sql, signal, label: 'database application-role bootstrap' });
  invariant(output.trim().split('\n').at(-1)?.trim() === 'ROLE_OK',
    'database application-role bootstrap readback failed');
}

async function runEvaluation(
  repositoryRoot,
  expectedSha,
  contract,
  source,
  openAiKeyFile,
  acknowledgement,
  controller,
  seedPdfDirectory,
) {
  invariant(acknowledgement === 'NERYTH_DISPOSABLE_RAG_EVAL',
    'evaluate requires --ack NERYTH_DISPOSABLE_RAG_EVAL');
  invariant(openAiKeyFile, 'evaluate requires --openai-key-file');
  invariant(seedPdfDirectory, 'evaluate requires --seed-pdf-directory');
  const canonicalKeyFile = assertOutsideSource(repositoryRoot, openAiKeyFile, 'OpenAI evaluator key file');
  const canonicalSeedDirectory = assertOutsideSource(
    repositoryRoot,
    seedPdfDirectory,
    'preverified manual seed directory',
  );
  if (__filename === PRODUCTION_CONTROLLER) {
    assertInsideDedicatedServiceRoot(canonicalKeyFile, 'OpenAI evaluator key file');
    assertInsideDedicatedServiceRoot(canonicalSeedDirectory, 'preverified manual seed directory');
  }
  assertOwnerOnlyDirectory(canonicalSeedDirectory, 'preverified manual seed directory');
  const manualManifestBytes = committedBytes(
    repositoryRoot,
    expectedSha,
    'backend/scripts/ai-eval-manual-seed-manifest.json',
  );
  const manualManifest = parseManualSeedManifest(manualManifestBytes);
  const packageLockBytes = committedBytes(repositoryRoot, expectedSha, 'backend/package-lock.json');
  const apkLockBytes = committedBytes(repositoryRoot, expectedSha, 'backend/scripts/ai-eval-apk-lock.json');
  const prismaEngineLockBytes = committedBytes(
    repositoryRoot,
    expectedSha,
    'backend/scripts/ai-eval-prisma-engine-lock.json',
  );
  const archiveBytes = committedArchive(repositoryRoot, expectedSha);
  const docker = dockerController(contract);
  const processUid = typeof process.getuid === 'function' ? process.getuid() : -1;
  const processGid = typeof process.getgid === 'function' ? process.getgid() : -1;
  invariant(processUid > 0 && processGid >= 0, 'AI evaluator refuses an unsafe host identity');
  const stateRoot = ensureOwnerOnlyDirectory(
    path.join(DEDICATED_SERVICE_HOME, `${RUNTIME_STATE_ROOT_PREFIX}-${processUid}`),
  );
  ensureOwnerOnlyDirectory(path.join(stateRoot, 'runtime'));
  await recoverInterruptedRuns(docker, stateRoot);
  const egressPolicy = validateEgressPolicy(contract);
  const egressNetwork = inspectSingle(docker, 'network', contract.EGRESS_NETWORK);
  invariant(egressNetwork.Id === egressPolicy.policy.egressNetworkId
    && egressNetwork.Internal === false, 'trusted evaluator egress network drifted');
  const proxySourceSha256 = source.values['backend/scripts/ai-eval-egress-proxy.cjs'];
  invariant(proxySourceSha256 === egressPolicy.policy.proxySourceSha256,
    'trusted evaluator proxy source does not match the egress authority');

  const runNonce = crypto.randomBytes(16).toString('hex');
  const suffix = runNonce.slice(0, 12);
  const artifactDirectory = createPrivateDirectory(externalArtifactRoot(repositoryRoot), `run-${runNonce}`);
  const runtimeRoot = path.join(stateRoot, 'runtime', `run-${runNonce}`);
  const journal = createRuntimeJournal(
    stateRoot,
    runNonce,
    runtimeRoot,
    docker.authority.daemon.identitySha256,
  );
  const signalController = new AbortController();
  let interruptedSignal;
  const onSignal = signal => {
    interruptedSignal ??= signal;
    signalController.abort(new Error(`interrupted by ${signal}`));
  };
  const onSigint = () => onSignal('SIGINT');
  const onSigterm = () => onSignal('SIGTERM');
  process.once('SIGINT', onSigint);
  process.once('SIGTERM', onSigterm);
  let workerSucceeded = false;
  let cleanupFailure;
  let seedBinding;
  try {
    journalPrivateDirectory(journal, '.');
    const workerConfigDirectory = journalPrivateDirectory(journal, 'worker-config');
    const providerSecretDirectory = journalPrivateDirectory(journal, 'provider-secret');
    const workerStateDirectory = journalPrivateDirectory(journal, 'worker-state');
    const postgresSecretDirectory = journalPrivateDirectory(journal, 'postgres-owner');
    const databaseProbeDirectory = journalPrivateDirectory(journal, 'database-probe');
    const seedSnapshotDirectory = journalPrivateDirectory(journal, 'manual-seed');
    const trustRootDirectory = journalPrivateDirectory(journal, 'trust-root');
    const allowedSigners = stageAllowedSigners(journal, trustRootDirectory);

    const openAiKey = boundRead(
      canonicalKeyFile,
      'OpenAI evaluator key file',
      16 * 1024,
      { private: true },
    ).toString('utf8').trim();
    invariant(/^sk-[A-Za-z0-9_-]{16,}$/.test(openAiKey), 'OpenAI evaluator key file is invalid');
    journalPrivateFile(
      journal,
      path.join(providerSecretDirectory, 'openai-api-key'),
      Buffer.from(`${openAiKey}\n`),
    );
    seedBinding = bindManualSeedDirectory(canonicalSeedDirectory, manualManifest);
    for (const manual of seedBinding.files) {
      journalPrivateFile(journal, path.join(seedSnapshotDirectory, manual.name), manual.bytes);
    }

  const imageTag = `neryth-ai-eval:${expectedSha}`;
  const buildArgs = contract.buildImageBuildArgs({
    candidateSha: expectedSha,
    packageLockSha256: sha256(packageLockBytes),
    sourceManifestSha256: source.manifestSha256,
    imageTag,
  });
    await docker.runAsync(buildArgs, {
    timeout: 30 * 60_000,
    input: archiveBytes,
    maxBuffer: 1024 * 1024 * 1024,
      signal: signalController.signal,
  });
  const image = await verifyRunnerImageAsync(docker, contract, imageTag, {
    candidateSha: expectedSha,
    packageLockSha256: sha256(packageLockBytes),
    sourceManifestSha256: source.manifestSha256,
  }, signalController.signal);
    const postgresImage = await pullAndVerifyRuntimeImage(
      docker, contract, contract.POSTGRES_IMAGE, 'PostgreSQL', signalController.signal,
    );
    const redisImage = await pullAndVerifyRuntimeImage(
      docker, contract, contract.REDIS_IMAGE, 'Redis', signalController.signal,
    );
    invariant(['', '0', '0:0'].includes(postgresImage.Config?.User ?? ''),
      'PostgreSQL image cannot bootstrap its isolated owner secret as root');
    const build = await extractImageEvidence(
      docker,
      contract,
      image.Id,
      artifactDirectory,
      journal,
      runNonce,
      suffix,
      apkLockBytes,
      prismaEngineLockBytes,
      false,
      signalController.signal,
    );
    verifyBuildReceipt(contract, build.value, {
    candidateSha: expectedSha,
    packageLockSha256: build.value.packageLockSha256,
    sourceManifestSha256: source.manifestSha256,
    dockerfileSha256: source.values[contract.RUNNER_DOCKERFILE],
      apkLockSha256: source.values['backend/scripts/ai-eval-apk-lock.json'],
      prismaEngineLockSha256: source.values['backend/scripts/ai-eval-prisma-engine-lock.json'],
    sourceFiles: source.values,
  });
  const internalNetwork = `neryth-ai-eval-internal-${suffix}`;
  const postgres = `neryth-ai-eval-postgres-${suffix}`;
  const redis = `neryth-ai-eval-redis-${suffix}`;
  const proxy = `neryth-ai-eval-proxy-${suffix}`;
  const worker = `neryth-ai-eval-worker-${suffix}`;
  const user = `${processUid}:${processGid}`;
    registerDockerIntent(journal, 'network', internalNetwork);
    const networkId = (await docker.runAsync([
      'network', 'create', '--driver', 'bridge', '--internal',
      '--label', `com.neryth.ai-eval.run=${runNonce}`, internalNetwork,
    ], { signal: signalController.signal })).trim();
    const internalInspect = await inspectSingleAsync(docker, 'network', internalNetwork, signalController.signal);
    invariant(internalInspect.Id === networkId && internalInspect.Internal === true
      && SHA64.test(internalInspect.Id)
      && internalInspect.Labels?.['com.neryth.ai-eval.run'] === runNonce,
      'worker network is not an internal isolated network');
    registerDockerCreated(journal, 'network', internalNetwork, internalInspect.Id);

    const ownerPassword = crypto.randomBytes(32).toString('hex');
    const appPassword = crypto.randomBytes(32).toString('hex');
    journalPrivateFile(
      journal,
      path.join(postgresSecretDirectory, 'postgres-owner-password'),
      Buffer.from(`${ownerPassword}\n`),
    );
    registerDockerIntent(journal, 'container', postgres);
    await docker.runAsync([
      'container', 'run', '-d', '--name', postgres, '--network', internalNetwork,
      '--platform', contract.RUNNER_PLATFORM, '--user', '0:0',
      '--label', `com.neryth.ai-eval.run=${runNonce}`,
      '--network-alias', postgres, '--read-only', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges', '--pids-limit', '128', '--memory', '1g', '--cpus', '1',
      '--tmpfs', '/var/lib/postgresql/data:rw,nosuid,nodev,size=768m',
      '--tmpfs', '/run/postgresql:rw,nosuid,nodev,size=16m',
      '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777',
      '--mount', `type=bind,src=${postgresSecretDirectory},dst=/run/neryth-db-owner,readonly`,
      '--env', 'POSTGRES_USER=neryth_eval_owner', '--env', `POSTGRES_DB=neryth_audit_${suffix}`,
      '--env', 'POSTGRES_PASSWORD_FILE=/run/neryth-db-owner/postgres-owner-password',
      postgresImage.Id,
    ], { signal: signalController.signal });
    const postgresInspect = await inspectSingleAsync(docker, 'container', postgres, signalController.signal);
    invariant(postgresInspect.Image === postgresImage.Id
      && postgresInspect.Config?.Labels?.['com.neryth.ai-eval.run'] === runNonce
      && postgresInspect.HostConfig?.ReadonlyRootfs === true
      && postgresInspect.Mounts?.length === 1
      && postgresInspect.Mounts[0]?.Source === postgresSecretDirectory
      && postgresInspect.Mounts[0]?.Destination === '/run/neryth-db-owner'
      && postgresInspect.Mounts[0]?.RW === false
      && !JSON.stringify(postgresInspect).includes(providerSecretDirectory)
      && !JSON.stringify(postgresInspect).includes(openAiKey),
    'PostgreSQL container secret isolation drifted');
    registerDockerCreated(journal, 'container', postgres, postgresInspect.Id);
    registerDockerIntent(journal, 'container', redis);
    await docker.runAsync([
      'container', 'run', '-d', '--name', redis, '--network', internalNetwork,
      '--platform', contract.RUNNER_PLATFORM, '--label', `com.neryth.ai-eval.run=${runNonce}`,
      '--network-alias', redis, '--read-only', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges', '--pids-limit', '64', '--memory', '256m', '--cpus', '0.5',
      '--tmpfs', '/data:rw,nosuid,nodev,size=128m', redisImage.Id,
      'redis-server', '--save', '', '--appendonly', 'no',
    ], { signal: signalController.signal });
    const redisInspect = await inspectSingleAsync(docker, 'container', redis, signalController.signal);
    invariant(redisInspect.Image === redisImage.Id
      && redisInspect.Config?.Labels?.['com.neryth.ai-eval.run'] === runNonce
      && (redisInspect.Mounts?.length ?? 0) === 0
      && !JSON.stringify(redisInspect).includes(providerSecretDirectory)
      && !JSON.stringify(redisInspect).includes(openAiKey), 'Redis secret isolation drifted');
    registerDockerCreated(journal, 'container', redis, redisInspect.Id);
    await waitForService(docker, postgres, ['pg_isready', '-U', 'neryth_eval_owner', '-d', `neryth_audit_${suffix}`], signalController.signal);
    await waitForService(docker, redis, ['redis-cli', 'ping'], signalController.signal);
    await initializeApplicationRole(
      docker,
      postgres,
      `neryth_audit_${suffix}`,
      'neryth_eval_app',
      appPassword,
      signalController.signal,
    );

    journalPrivateFile(journal, path.join(databaseProbeDirectory, 'config.json'), canonicalBytes({
      mode: 'database-probe', expectedSha, postgresContainer: postgres,
      database: {
        host: postgres, name: `neryth_audit_${suffix}`,
        application: { user: 'neryth_eval_app', password: appPassword },
      },
    }));
    const databaseProbeName = `neryth-ai-eval-db-probe-${suffix}`;
    const databaseProbeArgs = contract.buildRunnerArgs({
      mode: 'database-probe', imageId: image.Id, name: databaseProbeName,
      user, configSource: databaseProbeDirectory, network: internalNetwork, runNonce,
    });
    registerDockerIntent(journal, 'container', databaseProbeName);
    await docker.runAsync(databaseProbeArgs, {
      timeout: 60_000,
      signal: signalController.signal,
      label: 'database application-role connection probe',
    });

    const proxyArgs = [
      'container', 'run', '-d', '--name', proxy, '--network', internalNetwork,
      '--platform', contract.RUNNER_PLATFORM,
      '--label', `com.neryth.ai-eval.run=${runNonce}`,
      '--network-alias', 'neryth-ai-eval-proxy', '--read-only', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges', '--pids-limit', '64', '--memory', '128m', '--cpus', '0.5',
      '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=16m', '--entrypoint', '/usr/local/bin/node',
      image.Id, '/workspace/backend/scripts/ai-eval-egress-proxy.cjs',
    ];
    registerDockerIntent(journal, 'container', proxy);
    await docker.runAsync(proxyArgs, { signal: signalController.signal });
    const proxyCreated = await inspectSingleAsync(docker, 'container', proxy, signalController.signal);
    invariant(proxyCreated.Config?.Labels?.['com.neryth.ai-eval.run'] === runNonce
      && (proxyCreated.Mounts?.length ?? 0) === 0
      && !JSON.stringify(proxyCreated).includes(providerSecretDirectory)
      && !JSON.stringify(proxyCreated).includes(openAiKey), 'proxy secret isolation drifted');
    registerDockerCreated(journal, 'container', proxy, proxyCreated.Id);
    await docker.runAsync(['network', 'connect', contract.EGRESS_NETWORK, proxy], { signal: signalController.signal });
    const proxyInspect = await inspectSingleAsync(docker, 'container', proxy, signalController.signal);
    const proxyNetworks = proxyInspect.NetworkSettings?.Networks ?? {};
    invariant(Object.keys(proxyNetworks).sort().join('\0') === [contract.EGRESS_NETWORK, internalNetwork].sort().join('\0'),
      'bounded proxy network membership drifted');

    const runtimeConfig = {
      mode: 'worker', expectedSha, runNonce, ownershipToken: crypto.randomBytes(32).toString('hex'),
      postgresContainer: postgres, redisContainer: redis, proxyHost: 'neryth-ai-eval-proxy',
      database: {
        host: postgres, name: `neryth_audit_${suffix}`,
        owner: { user: 'neryth_eval_owner', password: ownerPassword },
        application: { user: 'neryth_eval_app', password: appPassword },
      },
      redis: { host: redis },
      seedPdfDirectory: '/workspace/tmp/pdfs',
    };
    journalPrivateFile(journal, path.join(workerConfigDirectory, 'config.json'), canonicalBytes(runtimeConfig));
    journal.append({ type: 'intent', kind: 'runtime-file', relative: 'worker-state/worker-ownership.json' });
    journal.append({ type: 'intent', kind: 'runtime-file', relative: 'worker-state/runtime.json' });
    const workerArgs = contract.buildRunnerArgs({
      mode: 'worker', imageId: image.Id, name: worker, user,
      artifactSource: artifactDirectory, configSource: workerConfigDirectory,
      providerSecretSource: providerSecretDirectory, workerStateSource: workerStateDirectory,
      network: internalNetwork, seedSource: seedSnapshotDirectory, runNonce,
    });
    const gateArgs = contract.buildRunnerArgs({
      mode: 'quality-gate', imageId: image.Id, name: `neryth-ai-eval-gate-${suffix}`, user,
      artifactSource: artifactDirectory, configSource: workerConfigDirectory, network: 'none',
      trustRootSource: allowedSigners.file, runNonce,
    });
    writeRuntimeReceipt(artifactDirectory, contract, {
      candidateSha: expectedSha, imageId: image.Id, dockerSha256: docker.sha256, user,
      runNonce, controller, docker,
      manualSeedManifestSha256: seedBinding.manifestSha256,
      allowedSignersSha256: allowedSigners.sha256,
      allowedSignersUid: allowedSigners.uid,
      allowedSignersGid: allowedSigners.gid,
      allowedSignersMode: allowedSigners.mode,
      buildReceipt: build.value, buildReceiptSha256: sha256(build.receiptBytes),
      buildArgvSha256: sha256(canonicalBytes(buildArgs)),
      egress: {
        policyPath: contract.TRUSTED_EGRESS_POLICY_PATH, policySha256: egressPolicy.sha256,
        allowedAuthority: contract.OPENAI_AUTHORITY, workerNetwork: internalNetwork,
        workerNetworkId: internalInspect.Id, egressNetwork: contract.EGRESS_NETWORK,
        egressNetworkId: egressNetwork.Id, proxyImageId: image.Id,
        proxySourceSha256, workerNetworkInternal: true, proxyJoinsWorkerNetwork: true,
        proxyJoinsEgressNetwork: true, workerJoinsEgressNetwork: false,
      },
      execution: {
        workerArgvSha256: sha256(canonicalBytes(runnerArgvProfile(workerArgs))),
        gateArgvSha256: sha256(canonicalBytes(runnerArgvProfile(gateArgs))),
        databaseProbeArgvSha256: sha256(canonicalBytes(runnerArgvProfile(databaseProbeArgs))),
        proxyArgvSha256: sha256(canonicalBytes(proxyArgs)),
        dockerSocketMounted: false, readOnlyRootfs: true, capDropAll: true, noNewPrivileges: true,
      },
    });
    registerDockerIntent(journal, 'container', worker);
    await docker.runAsync(workerArgs, {
      timeout: 30 * 60_000,
      signal: signalController.signal,
      label: 'isolated AI evaluator worker',
    });
    reattestManualSeedDirectory(canonicalSeedDirectory, manualManifest, seedBinding);
    workerSucceeded = !interruptedSignal;
  } finally {
    journal.close();
    try {
      await cleanupJournalRuntimeAsync(docker, parseRuntimeJournal(journal.path), journal.path);
      await docker.finalizeAsync();
    } catch (error) {
      cleanupFailure = error;
    }
    try {
      const workerCleanupPath = path.join(artifactDirectory, 'worker-cleanup-receipt.json');
      if (workerSucceeded && fs.existsSync(workerCleanupPath) && !cleanupFailure) {
        const workerCleanupBytes = boundRead(
          workerCleanupPath,
          'worker cleanup',
          4 * 1024 * 1024,
          { private: true },
        );
        const workerCleanup = validateCleanupReceiptBytes(workerCleanupBytes, false);
        writeExclusive(
          path.join(artifactDirectory, 'cleanup-receipt.json'),
          canonicalBytes(cleanupReceipt(workerCleanup)),
        );
      }
    } catch (error) {
      cleanupFailure ??= error;
    }
    process.removeListener('SIGINT', onSigint);
    process.removeListener('SIGTERM', onSigterm);
  }
  if (cleanupFailure) throw new Error('AI evaluator cleanup failed closed', { cause: cleanupFailure });
  invariant(!interruptedSignal, `isolated AI evaluator interrupted by ${interruptedSignal}`);
  invariant(workerSucceeded, 'isolated AI evaluator worker failed');
  const attestation = createReleaseAttestation(repositoryRoot, artifactDirectory, expectedSha, source.values);
  return { artifactDirectory, attestation };
}

async function verifyRunnerForGate(
  repositoryRoot,
  expectedSha,
  artifactDirectory,
  contract,
  source,
  controller,
  docker,
  extracted,
  signal,
) {
  const policy = validateEgressPolicy(contract);
  const receiptBytes = boundRead(path.join(artifactDirectory, RUNNER_RECEIPT), 'runner receipt', 1024 * 1024, { private: true });
  const receipt = contract.validateRunnerReceipt(JSON.parse(receiptBytes.toString('utf8')));
  invariant(receipt.candidateSha === expectedSha && receipt.inputs.sourceManifestSha256 === source.manifestSha256
    && receipt.inputs.packageLockSha256 === source.values['backend/package-lock.json']
    && receipt.inputs.dockerfileSha256 === source.values[contract.RUNNER_DOCKERFILE]
    && receipt.inputs.manualSeedManifestSha256
      === source.values['backend/scripts/ai-eval-manual-seed-manifest.json']
    && receipt.inputs.apkLockSha256 === source.values['backend/scripts/ai-eval-apk-lock.json']
    && receipt.inputs.prismaEngineLockSha256
      === source.values['backend/scripts/ai-eval-prisma-engine-lock.json']
    && receipt.egress.policySha256 === policy.sha256
    && canonicalBytes(receipt.controller).equals(canonicalBytes(controller))
    && canonicalBytes(receipt.docker).equals(canonicalBytes(
      currentDockerReceiptBinding(docker, contract),
    )),
  'signed runner receipt does not match this candidate or controller authority');
  const egress = await inspectSingleAsync(docker, 'network', contract.EGRESS_NETWORK, signal);
  invariant(egress.Id === receipt.egress.egressNetworkId && egress.Internal === false,
    'standalone gate egress authority drifted');
  await verifyRunnerImageAsync(docker, contract, receipt.imageId, {
    candidateSha: expectedSha, imageId: receipt.imageId,
    packageLockSha256: receipt.inputs.packageLockSha256,
    sourceManifestSha256: source.manifestSha256,
  }, signal);
  verifyBuildReceipt(contract, extracted.value, {
    candidateSha: expectedSha, packageLockSha256: source.values['backend/package-lock.json'],
    sourceManifestSha256: source.manifestSha256, dockerfileSha256: receipt.inputs.dockerfileSha256,
    apkLockSha256: source.values['backend/scripts/ai-eval-apk-lock.json'],
    prismaEngineLockSha256: source.values['backend/scripts/ai-eval-prisma-engine-lock.json'],
    sourceFiles: source.values,
  });
  const artifactEvidence = {
    [RUNNER_BUILD_RECEIPT]: boundRead(path.join(artifactDirectory, RUNNER_BUILD_RECEIPT),
      'signed runner build receipt', 4 * 1024 * 1024, { private: true }),
    [RUNNER_INVENTORY]: boundRead(path.join(artifactDirectory, RUNNER_INVENTORY),
      'signed dependency inventory', 32 * 1024 * 1024, { private: true }),
    [RUNNER_SBOM]: boundRead(path.join(artifactDirectory, RUNNER_SBOM),
      'signed CycloneDX SBOM', 64 * 1024 * 1024, { private: true }),
    [RUNNER_APK_INVENTORY]: boundRead(path.join(artifactDirectory, RUNNER_APK_INVENTORY),
      'signed APK inventory', 4 * 1024 * 1024, { private: true }),
    [RUNNER_PRISMA_ENGINE_INVENTORY]: boundRead(
      path.join(artifactDirectory, RUNNER_PRISMA_ENGINE_INVENTORY),
      'signed Prisma engine inventory', 64 * 1024, { private: true },
    ),
  };
  verifyDependencyArtifactBytes(receipt, extracted, artifactEvidence);
  return { docker, receipt };
}

async function runQualityGate(
  repositoryRoot,
  expectedSha,
  bundle,
  signature,
  contract,
  source,
  controller,
) {
  const external = validateExternalBundle(repositoryRoot, bundle, signature);
  const preliminaryReceipt = contract.validateRunnerReceipt(JSON.parse(boundRead(
    path.join(external.artifact, RUNNER_RECEIPT),
    'preliminary runner receipt',
    1024 * 1024,
    { private: true },
  ).toString('utf8')));
  const docker = dockerController(contract);
  const processUid = typeof process.getuid === 'function' ? process.getuid() : -1;
  invariant(processUid > 0, 'quality gate refuses an unsafe host identity');
  const stateRoot = ensureOwnerOnlyDirectory(
    path.join(DEDICATED_SERVICE_HOME, `${RUNTIME_STATE_ROOT_PREFIX}-${processUid}`),
  );
  ensureOwnerOnlyDirectory(path.join(stateRoot, 'runtime'));
  await recoverInterruptedRuns(docker, stateRoot);
  const apkLockBytes = committedBytes(repositoryRoot, expectedSha, 'backend/scripts/ai-eval-apk-lock.json');
  const prismaEngineLockBytes = committedBytes(
    repositoryRoot,
    expectedSha,
    'backend/scripts/ai-eval-prisma-engine-lock.json',
  );
  const runNonce = preliminaryReceipt.runtime.runNonce;
  const suffix = runNonce.slice(0, 12);
  const runtimeRoot = path.join(stateRoot, 'runtime', `run-${runNonce}`);
  const journal = createRuntimeJournal(
    stateRoot,
    runNonce,
    runtimeRoot,
    docker.authority.daemon.identitySha256,
  );
  const signalController = new AbortController();
  let interruptedSignal;
  const onSignal = signal => {
    interruptedSignal ??= signal;
    signalController.abort(new Error(`interrupted by ${signal}`));
  };
  const onSigint = () => onSignal('SIGINT');
  const onSigterm = () => onSignal('SIGTERM');
  process.once('SIGINT', onSigint);
  process.once('SIGTERM', onSigterm);
  let gateOutput;
  let cleanupFailure;
  try {
    journalPrivateDirectory(journal, '.');
    const configDirectory = journalPrivateDirectory(journal, 'gate-config');
    const evidenceDirectory = journalPrivateDirectory(journal, 'image-evidence');
    const trustRootDirectory = journalPrivateDirectory(journal, 'trust-root');
    const allowedSigners = stageAllowedSigners(journal, trustRootDirectory);
    invariant(allowedSigners.sha256 === preliminaryReceipt.inputs.allowedSignersSha256
      && allowedSigners.uid === preliminaryReceipt.inputs.allowedSignersUid
      && allowedSigners.gid === preliminaryReceipt.inputs.allowedSignersGid
      && allowedSigners.mode === preliminaryReceipt.inputs.allowedSignersMode,
      'standalone gate allowed-signers authority drifted');
    const extracted = await extractImageEvidence(
      docker,
      contract,
      preliminaryReceipt.imageId,
      evidenceDirectory,
      journal,
      runNonce,
      suffix,
      apkLockBytes,
      prismaEngineLockBytes,
      true,
      signalController.signal,
    );
    const verified = await verifyRunnerForGate(
      repositoryRoot,
      expectedSha,
      external.artifact,
      contract,
      source,
      controller,
      docker,
      extracted,
      signalController.signal,
    );
    journalPrivateFile(journal, path.join(configDirectory, 'config.json'), canonicalBytes({
      mode: 'quality-gate', expectedSha, signatureFile: 'attestation.sig',
    }));
    journalPrivateFile(journal, path.join(configDirectory, 'attestation.sig'), boundRead(
      external.signature, 'AI quality signature', 64 * 1024, { private: true },
    ));
    const gateName = `neryth-ai-eval-gate-${suffix}`;
    const args = contract.buildRunnerArgs({
      mode: 'quality-gate', imageId: verified.receipt.imageId,
      name: gateName, user: verified.receipt.runtime.user,
      artifactSource: external.artifact, configSource: configDirectory, network: 'none',
      trustRootSource: allowedSigners.file,
      runNonce,
    });
    invariant(
      sha256(canonicalBytes(runnerArgvProfile(args)))
        === verified.receipt.execution.gateArgvSha256,
      'standalone gate argv does not match the signed runner receipt');
    registerDockerIntent(journal, 'container', gateName);
    gateOutput = await docker.runAsync(args, {
      timeout: 120_000,
      signal: signalController.signal,
      label: 'standalone signed AI quality gate',
    });
  } finally {
    journal.close();
    try {
      await cleanupJournalRuntimeAsync(docker, parseRuntimeJournal(journal.path), journal.path);
      await docker.finalizeAsync();
    } catch (error) {
      cleanupFailure = error;
    }
    process.removeListener('SIGINT', onSigint);
    process.removeListener('SIGTERM', onSigterm);
  }
  if (cleanupFailure) throw new Error('standalone quality-gate cleanup failed closed', {
    cause: cleanupFailure,
  });
  invariant(!interruptedSignal, `standalone AI quality gate interrupted by ${interruptedSignal}`);
  return gateOutput;
}

async function main(argv = process.argv) {
  const controller = assertProductionBootstrap();
  const cli = readCli(argv);
  const repositoryRoot = path.resolve(process.cwd(), '..');
  invariant(__filename !== PRODUCTION_CONTROLLER
    || fs.realpathSync.native(repositoryRoot) === PRODUCTION_SOURCE_ROOT,
  'production AI evaluation source root is not the installed root-owned candidate');
  const exactRoot = attestExactSource(cli.expectedSha, repositoryRoot);
  const contract = hostContract();
  const source = hashRunnerSources(exactRoot, cli.expectedSha, contract);
  invariant(
    controller.wrapperSourceSha256
      === source.values['backend/scripts/ai-eval-release-wrapper.c'],
    'installed Darwin wrapper was not built from the exact candidate source',
  );
  if (cli.command === 'evaluate') {
    const result = await runEvaluation(
      exactRoot,
      cli.expectedSha,
      contract,
      source,
      cli.openAiKeyFile,
      cli.acknowledgement,
      controller,
      cli.seedPdfDirectory,
    );
    attestExactSource(cli.expectedSha, exactRoot);
    process.stdout.write(`${JSON.stringify({
      status: 'awaiting-external-signature', artifact: result.artifactDirectory,
      attestation: path.join(result.artifactDirectory, RELEASE_ATTESTATION),
      candidateSha: cli.expectedSha,
    })}\n`);
    return;
  }
  const gateOutput = await runQualityGate(
    exactRoot,
    cli.expectedSha,
    cli.artifact,
    cli.signature,
    contract,
    source,
    controller,
  );
  attestExactSource(cli.expectedSha, exactRoot);
  process.stdout.write(gateOutput);
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`AI release evaluator failed: ${String(error?.message ?? 'unknown').slice(0, 512)}\n`);
    process.exitCode = 1;
  });
}

module.exports = Object.freeze({
  ARTIFACT_FILES, assertProductionBootstrap, attestExactSource, canonicalBytes,
  assertDarwinArm64MachO, assertSameDockerAuthority, bindDockerConfig, dockerContextArgs,
  attestDedicatedDockerSocket, validateDockerAuthorityPolicy,
  createReleaseAttestation, hashNamed, hostContract, readCli, sha256,
  validateExternalBundle, verifyBuildReceipt,
  numericEvidenceIsZero, validateCleanupReceipt, validateCleanupReceiptBytes,
  validateManualSeedDirectory, parseManualSeedManifest, bindManualSeedDirectory,
  createRuntimeJournal, journalPrivateDirectory, journalPrivateFile,
  parseRuntimeJournal, recoverInterruptedRuns,
  cleanupJournalRuntimeAsync, runInterruptible, pullAndVerifyRuntimeImage,
  validateApkEvidence, initializeApplicationRole,
  validatePrismaEngineEvidence,
  verifyDependencyArtifactBytes,
});
