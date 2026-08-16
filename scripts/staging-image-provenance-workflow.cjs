#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const producer = require('./staging-image-provenance-producer.cjs');

const WORKFLOW_CAPTURE_SCOPE = 'neryth-production-image-readback-capture';
const WORKFLOW_JOURNAL_SCOPE = 'neryth-staging-image-build-journal';
const SOURCE_SHA = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const LOCAL_DIGEST = /^sha256:[0-9a-f]{64}$/;
const IMMUTABLE_REFERENCE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?::[1-9][0-9]{0,4})?(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*(?::[A-Za-z0-9_][A-Za-z0-9._-]{0,127})?@sha256:[0-9a-f]{64}$/;
const RUN_ID = /^[a-z0-9][a-z0-9-]{7,62}$/;
const CANONICAL_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const MAX_CAPTURE_BYTES = 1024 * 1024;
const MAX_COMMAND_BYTES = 2 * 1024 * 1024;

const SSH_PATH = '/usr/bin/ssh';
const SSH_ALIAS = 'neryth';
const SSH_ENDPOINT = 'kaan@86.105.4.3#strict-known-host';
const REMOTE_REPOSITORY = '/home/kaan/neryth';
const REMOTE_COMPOSE = '/home/kaan/neryth/docker-compose.prod.yml';
const REMOTE_STATE_DIRECTORIES = Object.freeze([
  '/home/kaan/.local/state/neryth',
  '/home/nerythdeploy/.local/state/neryth',
]);
const REMOTE_PYTHON = '/usr/bin/python3';
const REMOTE_GIT = '/usr/bin/git';
const REMOTE_DOCKER = '/usr/bin/docker';

const DEFAULT_PATHS = Object.freeze({
  stateRoot: '/private/var/lib/neryth-staging/image-provenance',
  candidateSourceRoot: '/opt/neryth/source',
  rollbackSourceRoot: '/opt/neryth/rollback-source',
  receiptImageFinalSigningKeyPath: '/private/etc/neryth/staging-gate/receipt-image-final-signing-key',
  productionImageAuthoritySigningKeyPath: '/private/etc/neryth/staging-gate/production-image-authority-signing-key',
  candidateBuildAuthoritySigningKeyPath: '/private/etc/neryth/staging-gate/candidate-build-authority-signing-key',
  rollbackBuildAuthoritySigningKeyPath: '/private/etc/neryth/staging-gate/rollback-build-authority-signing-key',
  allowedSignersPath: '/private/etc/neryth/staging-gate/allowed_signers',
  gitPath: '/opt/neryth/bin/git',
  dockerPath: '/opt/neryth/bin/docker-29.6.1',
  colimaPath: '/opt/neryth/bin/colima-0.10.3',
  sshPath: SSH_PATH,
  sshKeygenPath: '/opt/neryth/bin/ssh-keygen',
});

// This registry artifact is part of the reviewed workflow, never caller input.
// Installers may replace the whole root-owned workflow binary, but the CLI cannot
// substitute a mutable registry tag or an external endpoint.
const REGISTRY_IMAGE = 'registry:2.8.3@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373';
const UPSTREAM_IMAGES = Object.freeze({
  postgres: 'pgvector/pgvector:0.8.1-pg16@sha256:33198da2828a14c30348d2ccb4750833d5ed9a44c88d840a0e523d7417120337',
  redis: 'redis:7-alpine@sha256:e7723ff73d963f5cc6d9c4643ea3d989527a402a319239054e9472a7fb9219a2',
  clamav: 'clamav/clamav:1.4.5-debian13-slim@sha256:c730bead5fe766dc0edbac5e389b71fc1403a5d3a35c6af9397ad79a52fdc27a',
});
const BUILD_SPECS = Object.freeze([
  Object.freeze({ artifactId: 'app', context: '.', dockerfile: 'Dockerfile.backend' }),
  Object.freeze({ artifactId: 'frontend', context: '.', dockerfile: 'Dockerfile.frontend' }),
  Object.freeze({
    artifactId: 'faultProxy', context: 'scripts/staging-adapters/fault-proxy',
    dockerfile: 'scripts/staging-adapters/fault-proxy/Dockerfile',
  }),
]);

class ImageWorkflowError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImageWorkflowError';
    this.exitCode = 1;
  }
}

function invariant(condition, message) {
  if (!condition) throw new ImageWorkflowError(message);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value, keys) {
  return isPlainObject(value) && Object.keys(value).join('\0') === keys.join('\0');
}

function canonicalBytes(value) {
  return Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function safePaths(overrides = {}) {
  const value = Object.freeze({ ...DEFAULT_PATHS, ...overrides });
  for (const [label, file] of Object.entries(value)) {
    invariant(typeof file === 'string' && path.isAbsolute(file) && path.normalize(file) === file,
      `${label} path is not normalized and absolute`);
  }
  return value;
}

function fixedEnvironment(extra = {}) {
  invariant(isPlainObject(extra), 'fixed command environment extension is invalid');
  for (const [key, value] of Object.entries(extra)) invariant(
    /^[A-Z][A-Z0-9_]{0,63}$/.test(key) && typeof value === 'string'
      && !['NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES'].includes(key),
    'fixed command environment extension is unsafe',
  );
  return Object.freeze({
    LANG: 'C', LC_ALL: 'C', PATH: '/opt/neryth/bin:/usr/bin:/bin', TZ: 'UTC',
    HOME: '/var/root', ...extra,
  });
}

function runFixed(command, args, options = {}, dependencies = {}) {
  invariant(typeof command === 'string' && path.isAbsolute(command) && path.normalize(command) === command,
    'fixed command path is invalid');
  invariant(Array.isArray(args) && args.every((arg) => typeof arg === 'string'
    && !arg.includes('\0') && Buffer.byteLength(arg) <= 16 * 1024), 'fixed command argv is invalid');
  const runner = dependencies.runner || spawnSync;
  let result;
  try {
    result = runner(command, args, Object.freeze({
      encoding: Object.hasOwn(options, 'encoding') ? options.encoding : 'utf8',
      input: options.input,
      env: options.env || fixedEnvironment(),
      stdio: ['pipe', 'pipe', 'pipe'], shell: false, windowsHide: true,
      timeout: options.timeout ?? 120_000,
      maxBuffer: options.maxBuffer ?? MAX_COMMAND_BYTES,
    }));
  } catch {
    throw new ImageWorkflowError(`${options.label || 'fixed command'} failed closed`);
  }
  invariant(result && !result.error && result.status === 0 && result.signal === null,
    `${options.label || 'fixed command'} failed closed`);
  const stdout = result.stdout ?? (options.encoding === null ? Buffer.alloc(0) : '');
  const stderr = result.stderr ?? (options.encoding === null ? Buffer.alloc(0) : '');
  const stdoutBytes = Buffer.isBuffer(stdout) ? stdout.length : Buffer.byteLength(stdout);
  const stderrBytes = Buffer.isBuffer(stderr) ? stderr.length : Buffer.byteLength(stderr);
  invariant(stdoutBytes <= (options.maxStdoutBytes ?? MAX_COMMAND_BYTES)
    && stderrBytes <= (options.maxStderrBytes ?? 64 * 1024),
  `${options.label || 'fixed command'} output exceeded its bound`);
  if (options.requireEmptyStderr) invariant(stderrBytes === 0,
    `${options.label || 'fixed command'} emitted unexpected diagnostics`);
  return result;
}

function parseCanonicalJson(bytes, label, maximum = MAX_CAPTURE_BYTES) {
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= maximum,
    `${label} bytes are outside the safe bound`);
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); }
  catch { throw new ImageWorkflowError(`${label} is not valid JSON`); }
  invariant(bytes.equals(canonicalBytes(value)), `${label} is not canonical JSON`);
  return value;
}

function timestampMilliseconds(value, label) {
  invariant(typeof value === 'string' && CANONICAL_ISO.test(value), `${label} is invalid`);
  const parsed = Date.parse(value);
  invariant(Number.isFinite(parsed) && new Date(parsed).toISOString().replace('.000Z', 'Z') === value,
    `${label} is invalid`);
  return parsed;
}

function assertRootDirectory(directory, label, dependencies = {}) {
  const expectedUid = dependencies.rootUid ?? 0;
  invariant(path.isAbsolute(directory) && path.normalize(directory) === directory,
    `${label} path is invalid`);
  let real;
  let stat;
  try {
    real = fs.realpathSync.native(directory);
    stat = fs.lstatSync(directory, { bigint: true });
  } catch { throw new ImageWorkflowError(`${label} is unavailable`); }
  invariant(real === directory && stat.isDirectory() && !stat.isSymbolicLink()
    && stat.uid === BigInt(expectedUid) && (stat.mode & 0o022n) === 0n,
  `${label} is not a trusted root-owned directory`);
  return Object.freeze({ path: directory, dev: stat.dev, ino: stat.ino, uid: stat.uid, mode: stat.mode });
}

function ensurePrivateDirectory(directory, dependencies = {}) {
  const expectedUid = dependencies.rootUid ?? 0;
  if (!fs.existsSync(directory)) {
    const parent = path.dirname(directory);
    assertRootDirectory(parent, 'image workflow state parent', dependencies);
    try { fs.mkdirSync(directory, { mode: 0o700 }); }
    catch { throw new ImageWorkflowError('image workflow state directory could not be created'); }
    fs.chmodSync(directory, 0o700);
    fsyncDirectory(parent);
  }
  const binding = assertRootDirectory(directory, 'image workflow state directory', dependencies);
  const mode = fs.lstatSync(directory, { bigint: true }).mode & 0o777n;
  invariant(binding.uid === BigInt(expectedUid) && mode === 0o700n,
    'image workflow state directory mode is not exact');
  return binding;
}

function fsyncDirectory(directory) {
  let descriptor;
  try {
    descriptor = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
    fs.fsyncSync(descriptor);
  } catch { throw new ImageWorkflowError('image workflow directory durability check failed'); }
  finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
}

function writeExclusive(file, bytes, mode, label, dependencies = {}) {
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= MAX_CAPTURE_BYTES,
    `${label} bytes are unsafe`);
  invariant(path.isAbsolute(file) && path.normalize(file) === file, `${label} path is invalid`);
  const parent = path.dirname(file);
  assertRootDirectory(parent, `${label} parent`, dependencies);
  let descriptor;
  try {
    invariant(Boolean(fs.constants.O_NOFOLLOW), `${label} requires O_NOFOLLOW`);
    descriptor = fs.openSync(file,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, mode);
    fs.writeFileSync(descriptor, bytes);
    fs.fchmodSync(descriptor, mode);
    fs.fsyncSync(descriptor);
    const stat = fs.fstatSync(descriptor, { bigint: true });
    invariant(stat.isFile() && stat.nlink === 1n && stat.uid === BigInt(dependencies.rootUid ?? 0)
      && (stat.mode & 0o777n) === BigInt(mode) && stat.size === BigInt(bytes.length),
    `${label} file binding is unsafe`);
  } catch (error) {
    if (error instanceof ImageWorkflowError) throw error;
    throw new ImageWorkflowError(`${label} could not be created exclusively`);
  } finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
  fsyncDirectory(parent);
  return Object.freeze({ path: file, sha256: sha256(bytes) });
}

function replaceJournal(file, value, dependencies = {}) {
  const bytes = canonicalBytes(value);
  const temporary = `${file}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  writeExclusive(temporary, bytes, 0o600, 'image workflow journal temporary', dependencies);
  try { fs.renameSync(temporary, file); }
  catch { throw new ImageWorkflowError('image workflow journal could not be committed'); }
  fs.chmodSync(file, 0o600);
  fsyncDirectory(path.dirname(file));
  return Object.freeze({ path: file, sha256: sha256(bytes) });
}

function authorityPaths(paths, purpose, identity) {
  const directory = purpose === 'production'
    ? path.join(paths.stateRoot, 'production')
    : path.join(paths.stateRoot, 'runs', identity);
  const stem = purpose === 'production' ? identity : `${purpose}-build-authority`;
  return Object.freeze({
    directory,
    documentPath: path.join(directory, `${stem}.json`),
    signaturePath: path.join(directory, `${stem}.json.sig`),
  });
}

function sshArguments() {
  return Object.freeze([
    '-T',
    '-o', 'BatchMode=yes',
    '-o', 'CheckHostIP=yes',
    '-o', 'ClearAllForwardings=yes',
    '-o', 'ConnectionAttempts=1',
    '-o', 'ConnectTimeout=15',
    '-o', 'ControlMaster=no',
    '-o', 'ControlPath=none',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'HostName=86.105.4.3',
    '-o', 'IdentitiesOnly=yes',
    '-o', 'KbdInteractiveAuthentication=no',
    '-o', 'LogLevel=ERROR',
    '-o', 'NumberOfPasswordPrompts=0',
    '-o', 'PasswordAuthentication=no',
    '-o', 'PermitLocalCommand=no',
    '-o', 'RequestTTY=no',
    '-o', 'StrictHostKeyChecking=yes',
    '-o', 'UpdateHostKeys=no',
    '-o', 'User=kaan',
    SSH_ALIAS,
    `/usr/bin/env -i LANG=C LC_ALL=C PATH=/usr/bin:/bin TZ=UTC ${REMOTE_PYTHON} -`,
  ]);
}

function buildProductionRemoteProgram() {
  const configuration = {
    repository: REMOTE_REPOSITORY, compose: REMOTE_COMPOSE,
    stateDirectories: REMOTE_STATE_DIRECTORIES, git: REMOTE_GIT, docker: REMOTE_DOCKER,
  };
  const encoded = Buffer.from(JSON.stringify(configuration), 'utf8').toString('base64');
  return Buffer.from(String.raw`import base64
import datetime
import hashlib
import json
import os
import platform
import re
import stat
import subprocess
import sys

C = json.loads(base64.b64decode('${encoded}').decode('utf-8'))
SHA40 = re.compile(r'^[0-9a-f]{40}$')
DIGEST = re.compile(r'^sha256:[0-9a-f]{64}$')

def fail():
    raise ValueError('invalid production image readback')

def canonical(value):
    return (json.dumps(value, separators=(',', ':'), ensure_ascii=True) + '\n').encode('ascii')

def bound(pathname, maximum, exact_mode, exact_owner=None):
    if os.path.realpath(pathname) != pathname or not hasattr(os, 'O_NOFOLLOW'):
        fail()
    before = os.lstat(pathname)
    if (not stat.S_ISREG(before.st_mode) or stat.S_ISLNK(before.st_mode)
            or before.st_uid != (os.getuid() if exact_owner is None else exact_owner) or before.st_nlink != 1
            or stat.S_IMODE(before.st_mode) != exact_mode
            or before.st_size <= 0 or before.st_size > maximum):
        fail()
    descriptor = os.open(pathname, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        opened = os.fstat(descriptor)
        raw = b''
        while len(raw) <= maximum:
            chunk = os.read(descriptor, min(65536, maximum + 1 - len(raw)))
            if not chunk:
                break
            raw += chunk
        after_read = os.fstat(descriptor)
    finally:
        os.close(descriptor)
    after = os.lstat(pathname)
    fields = ('st_dev','st_ino','st_mode','st_uid','st_gid','st_nlink','st_size','st_mtime_ns','st_ctime_ns')
    if (len(raw) != before.st_size or any(getattr(before, x) != getattr(opened, x) for x in fields)
            or any(getattr(opened, x) != getattr(after_read, x) for x in fields)
            or any(getattr(after_read, x) != getattr(after, x) for x in fields)
            or os.path.realpath(pathname) != pathname):
        fail()
    return raw, before

def command(argv, maximum=1048576):
    result = subprocess.run(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE, env={'LANG':'C','LC_ALL':'C','PATH':'/usr/bin:/bin','TZ':'UTC'},
        timeout=20, check=False)
    if result.returncode != 0 or result.stderr != b'' or len(result.stdout) == 0 or len(result.stdout) > maximum:
        fail()
    return result.stdout

def image_selection(image_id):
    raw = command([C['docker'], 'image', 'inspect', image_id])
    value = json.loads(raw)
    if not isinstance(value, list) or len(value) != 1:
        fail()
    item = value[0]
    selection = {
      'Id': item.get('Id'), 'RepoDigests': sorted(item.get('RepoDigests') or []),
      'Os': item.get('Os'), 'Architecture': item.get('Architecture'),
      'Labels': (item.get('Config') or {}).get('Labels') or {},
    }
    if (not DIGEST.fullmatch(selection['Id'] or '') or selection['Os'] != 'linux'
            or selection['Architecture'] not in ('amd64', 'arm64')):
        fail()
    return selection

def main():
    marker_candidates = []
    for directory in C['stateDirectories']:
        marker = directory + '/deployed-sha'
        if os.path.exists(marker) or os.path.islink(marker):
            marker_candidates.append(marker)
    if len(marker_candidates) != 1:
        fail()
    marker_path = marker_candidates[0]
    marker_raw, marker_stat = bound(marker_path, 128, 0o600)
    manifest_path = os.path.dirname(marker_path) + '/release-image-digests.json'
    manifest_raw, manifest_stat = bound(manifest_path, 65536, 0o600)
    marker = marker_raw.decode('ascii').strip()
    manifest = json.loads(manifest_raw)
    if (not SHA40.fullmatch(marker) or list(manifest.keys()) != ['version','sha','images']
            or manifest['version'] != 1 or manifest['sha'] != marker
            or list(manifest['images'].keys()) != ['backend','worker','frontend']
            or any(not DIGEST.fullmatch(value) for value in manifest['images'].values())
            or manifest['images']['backend'] != manifest['images']['worker']):
        fail()
    head = command([C['git'], '-C', C['repository'], 'rev-parse', 'HEAD'], 128).decode('ascii').strip()
    if head != marker:
        fail()
    compose_bytes = command([C['docker'], 'compose', '-f', C['compose'], 'config', '--format', 'json'])
    services = [('backend','app'),('worker','app'),('frontend','frontend'),('db','postgres'),('redis','redis'),('clamav','clamav')]
    role_bindings = []
    artifacts = {}
    container_readback = []
    for service, artifact in services:
        ids = [line for line in command([C['docker'], 'compose', '-f', C['compose'], 'ps', '-a', '-q', service], 4096).decode('ascii').splitlines() if line]
        if len(ids) != 1:
            fail()
        container_raw = command([C['docker'], 'container', 'inspect', ids[0]])
        containers = json.loads(container_raw)
        if not isinstance(containers, list) or len(containers) != 1:
            fail()
        container = containers[0]
        image_id = container.get('Image')
        if not DIGEST.fullmatch(image_id or ''):
            fail()
        if service in manifest['images'] and manifest['images'][service] != image_id:
            fail()
        selected = image_selection(image_id)
        container_readback.append({'service':service,'containerId':container.get('Id'),'imageId':image_id,
          'configuredImage':(container.get('Config') or {}).get('Image'),'running':bool((container.get('State') or {}).get('Running'))})
        role_bindings.append({'role':'backend' if service == 'backend' else service,'artifactId':artifact})
        if artifact not in artifacts:
            labels = selected['Labels']
            built = artifact in ('app','frontend')
            if built and labels.get('org.opencontainers.image.revision') != marker:
                fail()
            if not built and len(selected['RepoDigests']) == 0:
                fail()
            item = {'artifactId':artifact,'kind':'deployed-built' if built else 'deployed-upstream',
              'platform':'linux/' + selected['Architecture'],'localDigest':selected['Id'],
              'repoDigests':selected['RepoDigests'],'inspectSha256':hashlib.sha256(canonical(selected)).hexdigest()}
            if built:
                item['sourceRevision'] = marker
            artifacts[artifact] = item
        elif artifacts[artifact]['localDigest'] != image_id:
            fail()
    platform_value = artifacts['app']['platform']
    if any(item['platform'] != platform_value for item in artifacts.values()):
        fail()
    machine_raw, _ = bound('/etc/machine-id', 256, 0o444, 0)
    deployed_at = datetime.datetime.fromtimestamp(manifest_stat.st_mtime, datetime.timezone.utc).replace(microsecond=0).isoformat().replace('+00:00','Z')
    output = {
      'schemaVersion':1,'scope':'${WORKFLOW_CAPTURE_SCOPE}','markerCandidateCount':len(marker_candidates),
      'source':{'sshAlias':'${SSH_ALIAS}','hostIdentity':'${SSH_ENDPOINT}','repositoryPath':C['repository'],
        'composePath':C['compose'],'deployedMarkerPath':marker_path,'releaseImageManifestPath':manifest_path},
      'releaseId':'release-' + marker,'sourceSha':marker,'deployedAt':deployed_at,
      'host':{'identitySha256':hashlib.sha256(machine_raw).hexdigest(),'platform':platform_value},
      'deploymentEvidence':{'deployedMarkerSha256':hashlib.sha256(marker_raw).hexdigest(),
        'serverHeadSha256':hashlib.sha256((head + '\n').encode('ascii')).hexdigest(),
        'releaseImageManifestSha256':hashlib.sha256(manifest_raw).hexdigest(),
        'composeConfigSha256':hashlib.sha256(compose_bytes).hexdigest(),
        'containerReadbackSha256':hashlib.sha256(canonical(container_readback)).hexdigest()},
      'roleBindings':[{'role':'backend','artifactId':'app'},{'role':'frontend','artifactId':'frontend'},
        {'role':'worker','artifactId':'app'},{'role':'postgres','artifactId':'postgres'},
        {'role':'redis','artifactId':'redis'},{'role':'clamav','artifactId':'clamav'}],
      'artifacts':[artifacts[name] for name in ('app','frontend','postgres','redis','clamav')]
    }
    sys.stdout.buffer.write(canonical(output))

try:
    main()
except BaseException:
    sys.stderr.write('PRODUCTION_IMAGE_READBACK_INVALID\n')
    sys.exit(1)
`, 'utf8');
}

function validateProductionCapture(bytes, expectedSourceSha) {
  invariant(SOURCE_SHA.test(expectedSourceSha), 'expected production SHA is invalid');
  const value = parseCanonicalJson(bytes, 'production image readback');
  invariant(hasExactKeys(value, [
    'schemaVersion', 'scope', 'markerCandidateCount', 'source', 'releaseId', 'sourceSha',
    'deployedAt', 'host', 'deploymentEvidence', 'roleBindings', 'artifacts',
  ]) && value.schemaVersion === 1 && value.scope === WORKFLOW_CAPTURE_SCOPE
    && value.markerCandidateCount === 1 && value.sourceSha === expectedSourceSha
    && /^release-[0-9a-f]{40}$/.test(value.releaseId),
  'production image readback schema is invalid');
  invariant(hasExactKeys(value.source, [
    'sshAlias', 'hostIdentity', 'repositoryPath', 'composePath',
    'deployedMarkerPath', 'releaseImageManifestPath',
  ]) && value.source.sshAlias === SSH_ALIAS && value.source.hostIdentity === SSH_ENDPOINT
    && value.source.repositoryPath === REMOTE_REPOSITORY && value.source.composePath === REMOTE_COMPOSE
    && REMOTE_STATE_DIRECTORIES.some((directory) => (
      value.source.deployedMarkerPath === `${directory}/deployed-sha`
      && value.source.releaseImageManifestPath === `${directory}/release-image-digests.json`
    )), 'production image readback source identity is invalid');
  timestampMilliseconds(value.deployedAt, 'production deployment timestamp');
  invariant(hasExactKeys(value.host, ['identitySha256', 'platform'])
    && SHA256.test(value.host.identitySha256) && /^linux\/(?:amd64|arm64)$/.test(value.host.platform),
  'production host identity is invalid');
  invariant(hasExactKeys(value.deploymentEvidence, [
    'deployedMarkerSha256', 'serverHeadSha256', 'releaseImageManifestSha256',
    'composeConfigSha256', 'containerReadbackSha256',
  ]) && Object.values(value.deploymentEvidence).every((digest) => SHA256.test(digest)),
  'production deployment evidence is invalid');
  const expectedBindings = producer.PRODUCTION_ROLES.map((role) => ({
    role, artifactId: role === 'backend' || role === 'worker' ? 'app' : role,
  }));
  invariant(canonicalBytes(value.roleBindings).equals(canonicalBytes(expectedBindings)),
    'production role bindings are invalid');
  invariant(Array.isArray(value.artifacts)
    && value.artifacts.map(({ artifactId }) => artifactId).join('\0')
      === producer.PRODUCTION_ARTIFACT_IDS.join('\0'),
  'production artifact order is invalid');
  for (const artifact of value.artifacts) {
    invariant(isPlainObject(artifact) && artifact.platform === value.host.platform
      && LOCAL_DIGEST.test(artifact.localDigest) && SHA256.test(artifact.inspectSha256)
      && Array.isArray(artifact.repoDigests)
      && artifact.repoDigests.every((reference) => IMMUTABLE_REFERENCE.test(reference))
      && artifact.repoDigests.join('\0') === [...artifact.repoDigests].sort().join('\0')
      && new Set(artifact.repoDigests).size === artifact.repoDigests.length,
    'production artifact readback is invalid');
    if (artifact.artifactId === 'app' || artifact.artifactId === 'frontend') invariant(
      hasExactKeys(artifact, [
        'artifactId', 'kind', 'platform', 'localDigest', 'repoDigests',
        'inspectSha256', 'sourceRevision',
      ]) && artifact.kind === 'deployed-built' && artifact.sourceRevision === expectedSourceSha,
      'production built artifact readback is invalid',
    );
    else invariant(hasExactKeys(artifact, [
      'artifactId', 'kind', 'platform', 'localDigest', 'repoDigests', 'inspectSha256',
    ]) && artifact.kind === 'deployed-upstream' && artifact.repoDigests.length > 0,
    'production upstream artifact readback is invalid');
  }
  invariant(new Set(value.artifacts.map(({ localDigest }) => localDigest)).size === value.artifacts.length,
    'production artifact digests are ambiguous');
  return Object.freeze(value);
}

function productionAuthority(capture) {
  return Object.freeze({
    schemaVersion: 2, scope: producer.PRODUCTION_SCOPE, releaseId: capture.releaseId,
    sourceSha: capture.sourceSha, deployedAt: capture.deployedAt, host: capture.host,
    deploymentEvidence: capture.deploymentEvidence, roleBindings: capture.roleBindings,
    artifacts: capture.artifacts,
  });
}

function authoritySigningKeyPath(namespace, paths) {
  const reviewed = Object.freeze({
    [producer.PRODUCTION_NAMESPACE]: paths.productionImageAuthoritySigningKeyPath,
    [producer.CANDIDATE_NAMESPACE]: paths.candidateBuildAuthoritySigningKeyPath,
    [producer.ROLLBACK_BASELINE_NAMESPACE]: paths.rollbackBuildAuthoritySigningKeyPath,
  });
  invariant(Object.hasOwn(reviewed, namespace) && typeof reviewed[namespace] === 'string',
    'image authority signing namespace has no dedicated key');
  const selected = reviewed[namespace];
  invariant(selected !== paths.receiptImageFinalSigningKeyPath
    && new Set(Object.values(reviewed)).size === 3,
  'image authority signing keys are not namespace-separated');
  return selected;
}

function attestSigningKeySeparation(paths, dependencies = {}) {
  const rootAncestorOwnerUid = Object.hasOwn(dependencies, 'rootAncestorOwnerUid')
    ? dependencies.rootAncestorOwnerUid : (dependencies.rootUid ?? 0);
  const toolAncestorOwnerUid = Object.hasOwn(dependencies, 'toolAncestorOwnerUid')
    ? dependencies.toolAncestorOwnerUid : 0;
  producer.readTrustedFile(paths.sshKeygenPath, {
    label: 'image authority ssh-keygen', maxBytes: 16 * 1024 * 1024, executable: true,
    ownerUid: dependencies.toolOwnerUid ?? 0, ancestorOwnerUid: toolAncestorOwnerUid,
  });
  const keyPaths = [
    paths.receiptImageFinalSigningKeyPath,
    paths.productionImageAuthoritySigningKeyPath,
    paths.candidateBuildAuthoritySigningKeyPath,
    paths.rollbackBuildAuthoritySigningKeyPath,
  ];
  invariant(keyPaths.every((file) => typeof file === 'string') && new Set(keyPaths).size === 4,
    'image signing key paths are not four distinct reviewed paths');
  const publicKeyDigests = keyPaths.map((file, index) => {
    const binding = producer.readTrustedFile(file, {
      label: `image signing key ${index + 1}`, maxBytes: 64 * 1024, mode: 0o600,
      ownerUid: dependencies.rootUid ?? 0, ancestorOwnerUid: rootAncestorOwnerUid,
    });
    const readback = runFixed(paths.sshKeygenPath, ['-y', '-f', binding.path], {
      env: fixedEnvironment(), timeout: 30_000, maxStdoutBytes: 64 * 1024,
      maxStderrBytes: 8 * 1024, requireEmptyStderr: true,
      label: 'image signing public-key derivation',
    }, dependencies).stdout;
    invariant(typeof readback === 'string' && /^ssh-ed25519 [A-Za-z0-9+/]+={0,2}\n?$/.test(readback),
      'image signing key is not a reviewed Ed25519 key');
    return sha256(Buffer.from(`${readback.trim()}\n`, 'ascii'));
  });
  invariant(new Set(publicKeyDigests).size === 4,
    'image signing namespaces do not have four distinct public keys');
  return Object.freeze(publicKeyDigests);
}

function signAuthority(bytes, namespace, paths, dependencies = {}) {
  const rootAncestorOwnerUid = Object.hasOwn(dependencies, 'rootAncestorOwnerUid')
    ? dependencies.rootAncestorOwnerUid : (dependencies.rootUid ?? 0);
  const toolAncestorOwnerUid = Object.hasOwn(dependencies, 'toolAncestorOwnerUid')
    ? dependencies.toolAncestorOwnerUid : 0;
  attestSigningKeySeparation(paths, dependencies);
  const signingKey = producer.readTrustedFile(authoritySigningKeyPath(namespace, paths), {
    label: 'image authority signing key', maxBytes: 64 * 1024, ownerUid: dependencies.rootUid ?? 0,
    ancestorOwnerUid: rootAncestorOwnerUid, mode: 0o600,
  });
  producer.readTrustedFile(paths.sshKeygenPath, {
    label: 'image authority ssh-keygen', maxBytes: 16 * 1024 * 1024, executable: true,
    ownerUid: dependencies.toolOwnerUid ?? 0, ancestorOwnerUid: toolAncestorOwnerUid,
  });
  const result = runFixed(paths.sshKeygenPath, [
    '-Y', 'sign', '-f', signingKey.path, '-n', namespace,
  ], {
    input: bytes, encoding: null, env: fixedEnvironment(), timeout: 30_000,
    maxStdoutBytes: 64 * 1024, maxStderrBytes: 64 * 1024,
    label: 'image authority signing',
  }, dependencies);
  invariant(Buffer.isBuffer(result.stdout) && result.stdout.length > 0
    && result.stdout.length <= 64 * 1024
    && result.stdout.includes(Buffer.from('BEGIN SSH SIGNATURE', 'ascii')),
  'image authority signature output is invalid');
  return Buffer.from(result.stdout);
}

function verifyAuthoritySignature(bytes, signatureBytes, namespace, paths, dependencies = {}) {
  const rootAncestorOwnerUid = Object.hasOwn(dependencies, 'rootAncestorOwnerUid')
    ? dependencies.rootAncestorOwnerUid : (dependencies.rootUid ?? 0);
  const toolAncestorOwnerUid = Object.hasOwn(dependencies, 'toolAncestorOwnerUid')
    ? dependencies.toolAncestorOwnerUid : 0;
  const temporaryRoot = dependencies.signatureScratchRoot || path.dirname(paths.allowedSignersPath);
  assertRootDirectory(temporaryRoot, 'signature scratch root', dependencies);
  const signaturePath = path.join(temporaryRoot,
    `.neryth-image-signature-${process.pid}-${crypto.randomBytes(8).toString('hex')}`);
  writeExclusive(signaturePath, signatureBytes, 0o600, 'temporary image authority signature', dependencies);
  try {
    const signature = producer.readTrustedFile(signaturePath, {
      label: 'temporary image authority signature', maxBytes: 64 * 1024,
      ownerUid: dependencies.rootUid ?? 0, ancestorOwnerUid: rootAncestorOwnerUid, mode: 0o600,
    });
    const allowed = producer.readTrustedFile(paths.allowedSignersPath, {
      label: 'image authority allowed signers', maxBytes: 1024 * 1024,
      ownerUid: dependencies.rootUid ?? 0, ancestorOwnerUid: rootAncestorOwnerUid, mode: 0o644,
    });
    producer.verifySignature(bytes, signature, allowed, {
      namespace, sshKeygenPath: paths.sshKeygenPath,
      runner: dependencies.runner || spawnSync,
      trust: { toolOwnerUid: dependencies.toolOwnerUid ?? 0,
        toolAncestorOwnerUid },
    });
  } finally {
    try { fs.unlinkSync(signaturePath); fsyncDirectory(temporaryRoot); } catch { /* best-effort exact scratch cleanup */ }
  }
}

function publishSignedAuthority(value, namespace, output, paths, dependencies = {}) {
  const bytes = canonicalBytes(value);
  const signatureBytes = signAuthority(bytes, namespace, paths, dependencies);
  verifyAuthoritySignature(bytes, signatureBytes, namespace, paths, dependencies);
  const document = writeExclusive(output.documentPath, bytes, 0o644, 'signed image authority', dependencies);
  try {
    const signature = writeExclusive(output.signaturePath, signatureBytes, 0o644,
      'signed image authority signature', dependencies);
    return Object.freeze({ document, signature });
  } catch (error) {
    try { fs.unlinkSync(output.documentPath); fsyncDirectory(output.directory); } catch { /* exact rollback only */ }
    throw error;
  }
}

function collectProduction(expectedSourceSha, options = {}, dependencies = {}) {
  invariant(SOURCE_SHA.test(expectedSourceSha), 'expected production SHA is invalid');
  const paths = safePaths(options.paths);
  invariant(paths.sshPath === SSH_PATH, 'production image SSH executable is not reviewed');
  const state = ensurePrivateDirectory(paths.stateRoot, dependencies);
  ensurePrivateDirectory(path.join(state.path, 'production'), dependencies);
  const sshBinding = producer.readTrustedFile(paths.sshPath, {
    label: 'production image SSH client', maxBytes: 16 * 1024 * 1024, executable: true,
    ownerUid: dependencies.toolOwnerUid ?? 0, ancestorOwnerUid: dependencies.toolAncestorOwnerUid ?? 0,
  });
  const result = runFixed(sshBinding.path, sshArguments(), {
    input: buildProductionRemoteProgram(), encoding: null, env: fixedEnvironment(), timeout: 45_000,
    maxStdoutBytes: MAX_CAPTURE_BYTES, maxStderrBytes: 8 * 1024,
    requireEmptyStderr: true, label: 'production image SSH readback',
  }, dependencies);
  invariant(Buffer.isBuffer(result.stdout), 'production image SSH readback bytes are invalid');
  const capture = validateProductionCapture(result.stdout, expectedSourceSha);
  const output = authorityPaths(paths, 'production', expectedSourceSha);
  const published = publishSignedAuthority(productionAuthority(capture), producer.PRODUCTION_NAMESPACE,
    output, paths, dependencies);
  return Object.freeze({ expectedSourceSha, output, ...published });
}

function readSourceFile(file, root, dependencies = {}) {
  invariant(file.startsWith(`${root}${path.sep}`) && path.normalize(file) === file,
    'staging source file path escaped its checkout');
  let before;
  let opened;
  let afterRead;
  let after;
  let descriptor;
  let bytes;
  try {
    before = fs.lstatSync(file, { bigint: true });
    invariant(before.isFile() && !before.isSymbolicLink()
      && before.uid === BigInt(dependencies.rootUid ?? 0) && before.nlink === 1n
      && (before.mode & 0o022n) === 0n && before.size <= 64n * 1024n * 1024n,
    'staging source file binding is unsafe');
    invariant(fs.realpathSync.native(file) === file, 'staging source file is not canonical');
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    opened = fs.fstatSync(descriptor, { bigint: true });
    invariant(opened.dev === before.dev && opened.ino === before.ino
      && opened.size === before.size && opened.mtimeNs === before.mtimeNs
      && opened.ctimeNs === before.ctimeNs, 'staging source file changed while opening');
    bytes = Buffer.alloc(Number(opened.size));
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(descriptor, bytes, offset, Math.min(64 * 1024, bytes.length - offset), offset);
      invariant(count > 0, 'staging source file was truncated while reading');
      offset += count;
    }
    afterRead = fs.fstatSync(descriptor, { bigint: true });
    after = fs.lstatSync(file, { bigint: true });
    invariant(afterRead.dev === opened.dev && afterRead.ino === opened.ino
      && afterRead.size === opened.size && afterRead.mtimeNs === opened.mtimeNs
      && afterRead.ctimeNs === opened.ctimeNs && after.dev === opened.dev
      && after.ino === opened.ino && after.size === opened.size
      && after.mtimeNs === opened.mtimeNs && after.ctimeNs === opened.ctimeNs,
    'staging source file changed while reading');
  } catch (error) {
    if (error instanceof ImageWorkflowError) throw error;
    throw new ImageWorkflowError('staging source file could not be read safely');
  } finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
  return bytes;
}

function contextForSource(source, contextRelative, dependencies = {}) {
  invariant(contextRelative === '.' || (!path.isAbsolute(contextRelative)
    && !contextRelative.split('/').includes('..')), 'staging build context path is unsafe');
  const prefix = contextRelative === '.' ? '' : `${contextRelative}/`;
  const files = source.files.filter((relative) => relative.startsWith(prefix));
  invariant(files.length > 0, 'staging build context is empty');
  const hash = crypto.createHash('sha256');
  let byteCount = 0;
  for (const relative of files) {
    const contextName = contextRelative === '.' ? relative : relative.slice(prefix.length);
    const bytes = readSourceFile(path.join(source.root, relative), source.root, dependencies);
    hash.update(Buffer.from(`${contextName}\0${bytes.length}\0`, 'utf8'));
    hash.update(bytes);
    byteCount += bytes.length;
    invariant(byteCount <= 512 * 1024 * 1024, 'staging build context exceeds its byte bound');
  }
  return Object.freeze({ algorithm: 'neryth-canonical-context-v2',
    sha256: hash.digest('hex'), byteCount, fileCount: files.length });
}

function attestSourceCheckout(root, expectedSourceSha, paths, dependencies = {}) {
  assertRootDirectory(root, 'staging source checkout', dependencies);
  invariant(SOURCE_SHA.test(expectedSourceSha), 'staging source SHA is invalid');
  const command = (args, label, maximum = 1024 * 1024) => runFixed(paths.gitPath,
    ['-C', root, ...args], {
      env: fixedEnvironment(), timeout: 30_000, maxStdoutBytes: maximum,
      maxStderrBytes: 8 * 1024, requireEmptyStderr: true, label,
    }, dependencies).stdout;
  const head = command(['rev-parse', 'HEAD'], 'staging source HEAD readback', 128).trim();
  invariant(head === expectedSourceSha, 'staging source checkout HEAD does not match the exact SHA');
  const status = command(['status', '--porcelain=v1', '--untracked-files=all'],
    'staging source cleanliness readback');
  invariant(status === '', 'staging source checkout is dirty');
  const filesOutput = command(['ls-files', '-z'], 'staging source inventory readback', 16 * 1024 * 1024);
  const files = filesOutput.split('\0').filter(Boolean);
  invariant(files.length > 0 && files.length <= 250_000 && files.join('\0') === [...files].sort().join('\0'),
    'staging source inventory is invalid');
  for (const relative of files) {
    invariant(relative !== '.git' && !path.isAbsolute(relative) && !relative.split('/').includes('..'),
      'staging source inventory contains an unsafe path');
  }
  const source = { root, sourceSha: expectedSourceSha, files: Object.freeze(files) };
  source.context = contextForSource(source, '.', dependencies);
  return Object.freeze(source);
}

function parseDockerJson(stdout, label) {
  invariant(typeof stdout === 'string' && Buffer.byteLength(stdout) > 0
    && Buffer.byteLength(stdout) <= MAX_COMMAND_BYTES, `${label} output is invalid`);
  try { return JSON.parse(stdout.trim()); }
  catch { throw new ImageWorkflowError(`${label} output is not JSON`); }
}

function dockerCommand(paths, args, dependencies = {}, options = {}) {
  return runFixed(paths.dockerPath, args, {
    env: fixedEnvironment({ DOCKER_CONTEXT: 'colima-neryth-staging' }),
    timeout: options.timeout ?? 10 * 60 * 1000,
    maxStdoutBytes: options.maxStdoutBytes ?? MAX_COMMAND_BYTES,
    maxStderrBytes: options.maxStderrBytes ?? MAX_COMMAND_BYTES,
    label: options.label || 'isolated staging Docker command',
  }, dependencies);
}

function attestStagingRuntime(paths, dependencies = {}) {
  const result = runFixed(paths.colimaPath, ['status', '--profile', 'neryth-staging', '--json'], {
    env: fixedEnvironment(), timeout: 30_000, maxStdoutBytes: 256 * 1024,
    maxStderrBytes: 16 * 1024, label: 'Colima staging profile readback',
  }, dependencies);
  const value = parseDockerJson(result.stdout, 'Colima staging profile readback');
  const status = value.status || value.Status;
  const arch = value.arch || value.Architecture;
  invariant(status === 'Running' && (arch === 'aarch64' || arch === 'arm64'),
    'Colima staging profile is not a running arm64 runtime');
  const context = dockerCommand(paths, ['context', 'inspect', 'colima-neryth-staging'], dependencies, {
    timeout: 30_000, maxStdoutBytes: 256 * 1024, label: 'staging Docker context readback',
  });
  const contexts = parseDockerJson(context.stdout, 'staging Docker context readback');
  invariant(Array.isArray(contexts) && contexts.length === 1 && contexts[0].Name === 'colima-neryth-staging',
    'staging Docker context identity is invalid');
  return Object.freeze({ status: 'Running', platform: producer.STAGING_PLATFORM,
    contextSha256: sha256(canonicalBytes(contexts[0])) });
}

function registryNames(runId, purpose) {
  const suffix = sha256(Buffer.from(`${runId}\0${purpose}`, 'utf8')).slice(0, 20);
  return Object.freeze({ container: `neryth-staging-registry-${suffix}`,
    network: `neryth-staging-registry-net-${suffix}` });
}

function cleanupRegistry(journal, paths, dependencies = {}) {
  invariant(hasExactKeys(journal, [
    'schemaVersion', 'scope', 'runId', 'purpose', 'phase', 'containerName', 'containerId',
    'networkName', 'networkId', 'endpoint', 'cleanupStatus',
  ]) && journal.schemaVersion === 1 && journal.scope === WORKFLOW_JOURNAL_SCOPE
    && RUN_ID.test(journal.runId) && ['candidate', 'rollback-baseline'].includes(journal.purpose)
    && registryNames(journal.runId, journal.purpose).container === journal.containerName
    && registryNames(journal.runId, journal.purpose).network === journal.networkName,
  'staging registry cleanup journal is invalid');
  const filters = ['--filter', `label=com.neryth.staging.run=${journal.runId}`,
    '--filter', `label=com.neryth.staging.purpose=${journal.purpose}`];
  const containerReadback = () => dockerCommand(paths, [
    'container', 'ls', '-a', '--no-trunc', '--format', '{{.ID}}|{{.Names}}', ...filters,
  ], dependencies, { timeout: 60_000, maxStdoutBytes: 4096,
    label: 'staging registry container ownership readback' }).stdout.trim();
  const networkReadback = () => dockerCommand(paths, [
    'network', 'ls', '--no-trunc', '--format', '{{.ID}}|{{.Name}}', ...filters,
  ], dependencies, { timeout: 60_000, maxStdoutBytes: 4096,
    label: 'staging registry network ownership readback' }).stdout.trim();
  const container = containerReadback();
  if (container !== '') {
    const lines = container.split('\n');
    invariant(lines.length === 1, 'staging registry cleanup matched multiple containers');
    const [id, name] = lines[0].split('|');
    invariant(/^[a-f0-9]{12,64}$/.test(id) && name === journal.containerName
      && (!journal.containerId || journal.containerId === id),
    'staging registry cleanup container ownership changed');
    dockerCommand(paths, ['container', 'rm', '--force', id], dependencies,
      { timeout: 60_000, label: 'exact staging registry container cleanup' });
  }
  invariant(containerReadback() === '', 'staging registry container survived exact cleanup');
  const network = networkReadback();
  if (network !== '') {
    const lines = network.split('\n');
    invariant(lines.length === 1, 'staging registry cleanup matched multiple networks');
    const [id, name] = lines[0].split('|');
    invariant(/^[a-f0-9]{12,64}$/.test(id) && name === journal.networkName
      && (!journal.networkId || journal.networkId === id),
    'staging registry cleanup network ownership changed');
    dockerCommand(paths, ['network', 'rm', id], dependencies,
      { timeout: 60_000, label: 'exact staging registry network cleanup' });
  }
  invariant(networkReadback() === '', 'staging registry network survived exact cleanup');
}

function recoverPriorRegistryJournal(journalPath, runId, purpose, paths, dependencies = {}) {
  if (!fs.existsSync(journalPath)) return false;
  const binding = producer.readTrustedFile(journalPath, {
    label: 'prior image workflow journal', maxBytes: 128 * 1024, mode: 0o600,
    ownerUid: dependencies.rootUid ?? 0,
    ancestorOwnerUid: Object.hasOwn(dependencies, 'rootAncestorOwnerUid')
      ? dependencies.rootAncestorOwnerUid : (dependencies.rootUid ?? 0),
  });
  const journal = parseCanonicalJson(binding.bytes, 'prior image workflow journal', 128 * 1024);
  invariant(journal.runId === runId && journal.purpose === purpose,
    'prior image workflow journal identity is invalid');
  cleanupRegistry(journal, paths, dependencies);
  replaceJournal(journalPath, { ...journal, phase: 'cleaned', cleanupStatus: 'verified' }, dependencies);
  return true;
}

function withRunLocalRegistry(runId, purpose, journalPath, paths, callback, dependencies = {}) {
  invariant(RUN_ID.test(runId) && ['candidate', 'rollback-baseline'].includes(purpose),
    'run-local registry identity is invalid');
  const names = registryNames(runId, purpose);
  if (recoverPriorRegistryJournal(journalPath, runId, purpose, paths, dependencies)) {
    throw new ImageWorkflowError('a prior registry journal was recovered; use a new run ID');
  }
  let journal = {
    schemaVersion: 1, scope: WORKFLOW_JOURNAL_SCOPE, runId, purpose, phase: 'planned',
    containerName: names.container, containerId: null, networkName: names.network,
    networkId: null, endpoint: null, cleanupStatus: 'pending',
  };
  writeExclusive(journalPath, canonicalBytes(journal), 0o600, 'image workflow journal', dependencies);
  let callbackResult;
  let primaryError;
  try {
    const network = dockerCommand(paths, [
      'network', 'create', '--driver', 'bridge', '--label', `com.neryth.staging.run=${runId}`,
      '--label', `com.neryth.staging.purpose=${purpose}`, names.network,
    ], dependencies, { timeout: 60_000, maxStdoutBytes: 1024, label: 'staging registry network create' });
    const networkId = network.stdout.trim();
    invariant(/^[a-f0-9]{12,64}$/.test(networkId), 'staging registry network identity is invalid');
    journal = { ...journal, phase: 'network-created', networkId };
    replaceJournal(journalPath, journal, dependencies);
    const container = dockerCommand(paths, [
      'container', 'create', '--name', names.container, '--network', names.network,
      '--publish', '127.0.0.1::5000', '--label', `com.neryth.staging.run=${runId}`,
      '--label', `com.neryth.staging.purpose=${purpose}`, REGISTRY_IMAGE,
    ], dependencies, { timeout: 60_000, maxStdoutBytes: 1024, label: 'staging registry container create' });
    const containerId = container.stdout.trim();
    invariant(/^[a-f0-9]{12,64}$/.test(containerId), 'staging registry container identity is invalid');
    journal = { ...journal, phase: 'container-created', containerId };
    replaceJournal(journalPath, journal, dependencies);
    dockerCommand(paths, ['container', 'start', containerId], dependencies,
      { timeout: 60_000, maxStdoutBytes: 1024, label: 'staging registry container start' });
    const port = dockerCommand(paths, ['container', 'port', containerId, '5000/tcp'], dependencies,
      { timeout: 60_000, maxStdoutBytes: 1024, label: 'staging registry loopback port readback' }).stdout.trim();
    const match = /^127\.0\.0\.1:([1-9][0-9]{3,4})$/.exec(port);
    invariant(match && Number(match[1]) >= 1024 && Number(match[1]) <= 65535,
      'staging registry escaped the loopback boundary');
    const inspect = parseDockerJson(dockerCommand(paths,
      ['container', 'inspect', containerId], dependencies,
      { timeout: 60_000, maxStdoutBytes: 512 * 1024, label: 'staging registry isolation readback' }).stdout,
    'staging registry isolation readback');
    invariant(Array.isArray(inspect) && inspect.length === 1
      && inspect[0].Id === containerId && inspect[0].Name === `/${names.container}`
      && inspect[0].HostConfig?.NetworkMode === names.network
      && Array.isArray(inspect[0].HostConfig?.PortBindings?.['5000/tcp'])
      && inspect[0].HostConfig.PortBindings['5000/tcp'].length === 1
      && inspect[0].HostConfig.PortBindings['5000/tcp'][0].HostIp === '127.0.0.1'
      && inspect[0].Config?.Image === REGISTRY_IMAGE
      && inspect[0].Config?.Labels?.['com.neryth.staging.run'] === runId
      && inspect[0].Config?.Labels?.['com.neryth.staging.purpose'] === purpose,
    'staging registry isolation readback is invalid');
    const endpoint = port;
    journal = { ...journal, phase: 'ready', endpoint };
    const journalBinding = replaceJournal(journalPath, journal, dependencies);
    const authority = Object.freeze({
      schemaVersion: 2, scope: producer.REGISTRY_SCOPE,
      instanceIdSha256: sha256(Buffer.from(containerId, 'utf8')),
      configSha256: sha256(canonicalBytes(inspect[0].HostConfig)), endpoint,
      endpointSha256: sha256(Buffer.from(endpoint, 'utf8')),
      networkSha256: sha256(Buffer.from(networkId, 'utf8')),
      cleanupJournalEntrySha256: journalBinding.sha256,
      externalReachability: false, persistentDaemonMutation: false,
    });
    invariant(new Set([
      authority.instanceIdSha256, authority.configSha256, authority.endpointSha256,
      authority.networkSha256, authority.cleanupJournalEntrySha256,
    ]).size === 5, 'staging registry evidence is not pairwise distinct');
    callbackResult = callback(authority);
  } catch (error) { primaryError = error; }
  let cleanupError;
  try {
    cleanupRegistry(journal, paths, dependencies);
    journal = { ...journal, phase: 'cleaned', cleanupStatus: 'verified' };
    replaceJournal(journalPath, journal, dependencies);
  } catch (error) { cleanupError = error; }
  if (primaryError) throw primaryError;
  if (cleanupError) throw cleanupError;
  return callbackResult;
}

function dockerfileBinding(sourceRoot, relative, dependencies = {}) {
  const binding = producer.readTrustedFile(path.join(sourceRoot, relative), {
    label: 'staging Dockerfile', maxBytes: 1024 * 1024,
    ownerUid: dependencies.rootUid ?? 0, ancestorOwnerUid: dependencies.rootUid ?? 0,
  });
  const lines = binding.bytes.toString('utf8').split(/\r?\n/)
    .map((line) => /^\s*FROM\s+([^\s]+)(?:\s+AS\s+[^\s]+)?\s*$/i.exec(line))
    .filter(Boolean);
  invariant(lines.length > 0, 'staging Dockerfile has no reviewed base image');
  const base = lines.at(-1)[1];
  invariant(IMMUTABLE_REFERENCE.test(base), 'staging Dockerfile final base image is not immutable');
  return Object.freeze({ sha256: binding.sha256, byteCount: binding.bytes.length,
    baseImage: base });
}

function inspectLocalImage(reference, paths, dependencies = {}) {
  const result = dockerCommand(paths, ['image', 'inspect', '--format', '{{json .}}', reference],
    dependencies, { maxStdoutBytes: 512 * 1024, label: 'staging image readback' });
  const value = parseDockerJson(result.stdout, 'staging image readback');
  invariant(isPlainObject(value) && LOCAL_DIGEST.test(value.Id)
    && value.Os === 'linux' && value.Architecture === 'arm64'
    && Array.isArray(value.RepoDigests) && isPlainObject(value.Config),
  'staging image readback identity is invalid');
  return value;
}

function pushImmutable(reference, artifactId, registryAuthority, paths, dependencies = {}) {
  dockerCommand(paths, ['image', 'push', reference], dependencies,
    { label: `${artifactId} staging image push` });
  const tagged = inspectLocalImage(reference, paths, dependencies);
  const prefix = `${reference}@`;
  const immutable = tagged.RepoDigests.filter((value) => value.startsWith(prefix));
  invariant(immutable.length === 1 && IMMUTABLE_REFERENCE.test(immutable[0]),
    `${artifactId} staging image push did not produce one immutable digest`);
  dockerCommand(paths, ['image', 'pull', '--platform', producer.STAGING_PLATFORM, immutable[0]], dependencies,
    { label: `${artifactId} immutable staging image pullback` });
  const readback = inspectLocalImage(immutable[0], paths, dependencies);
  invariant(readback.Id === tagged.Id && readback.RepoDigests.includes(immutable[0]),
    `${artifactId} immutable staging image pullback changed identity`);
  return Object.freeze({
    authorityInstanceIdSha256: registryAuthority.instanceIdSha256,
    immutableReference: immutable[0], manifestDigest: immutable[0].slice(immutable[0].lastIndexOf('@') + 1),
  });
}

function buildArtifact(spec, source, purpose, registryAuthority, paths, dependencies = {}) {
  const dockerfile = dockerfileBinding(source.root, spec.dockerfile, dependencies);
  const context = contextForSource(source, spec.context, dependencies);
  const short = source.sourceSha.slice(0, 16);
  const repositoryArtifact = spec.artifactId.toLowerCase();
  const reference = `${registryAuthority.endpoint}/neryth/${purpose}/${repositoryArtifact}:${short}`;
  const labels = [
    ['com.neryth.source-sha', source.sourceSha],
    ['com.neryth.image-artifact', spec.artifactId],
    ['com.neryth.context-sha256', context.sha256],
    ['com.neryth.dockerfile-sha256', dockerfile.sha256],
    ['com.neryth.base-image-digest', dockerfile.baseImage],
    ['com.neryth.platform', producer.STAGING_PLATFORM],
  ];
  const args = ['image', 'build', '--platform', producer.STAGING_PLATFORM,
    '--file', path.join(source.root, spec.dockerfile),
    '--build-arg', `NERYTH_RELEASE_SHA=${source.sourceSha}`];
  if (spec.artifactId === 'faultProxy') {
    const sourceFile = producer.readTrustedFile(path.join(source.root,
      'scripts/staging-adapters/fault-proxy/fault-proxy.cjs'), {
      label: 'fault-proxy source', maxBytes: 1024 * 1024,
      ownerUid: dependencies.rootUid ?? 0, ancestorOwnerUid: dependencies.rootUid ?? 0,
    });
    args.push('--build-arg', `NERYTH_FAULT_PROXY_SOURCE_SHA256=${sourceFile.sha256}`);
  }
  for (const [key, value] of labels) args.push('--label', `${key}=${value}`);
  args.push('--tag', reference, path.join(source.root, spec.context));
  dockerCommand(paths, args, dependencies, { label: `${spec.artifactId} staging image build` });
  const registry = pushImmutable(reference, spec.artifactId, registryAuthority, paths, dependencies);
  const image = inspectLocalImage(registry.immutableReference, paths, dependencies);
  invariant(labels.every(([key, value]) => image.Config.Labels?.[key] === value),
    `${spec.artifactId} staging image labels changed after push`);
  return Object.freeze({
    artifactId: spec.artifactId, kind: 'built', context,
    dockerfile: { sha256: dockerfile.sha256, byteCount: dockerfile.byteCount },
    baseImage: { immutableReference: dockerfile.baseImage }, platform: producer.STAGING_PLATFORM,
    registry, localDigest: image.Id,
  });
}

function stableUpstreamArtifact(artifactId, reference, purpose, registryAuthority, paths, dependencies = {}) {
  invariant(typeof reference === 'string' && IMMUTABLE_REFERENCE.test(reference),
    `${artifactId} upstream reference is not reviewed`);
  dockerCommand(paths, ['image', 'pull', '--platform', producer.STAGING_PLATFORM, reference], dependencies,
    { label: `${artifactId} upstream pull before build` });
  const before = inspectLocalImage(reference, paths, dependencies);
  const sourceDigest = before.RepoDigests;
  invariant(sourceDigest.length > 0 && sourceDigest.every((value) => IMMUTABLE_REFERENCE.test(value)),
    `${artifactId} upstream pull has no immutable registry digest`);
  const selected = [...sourceDigest].sort()[0];
  const localReference = `${registryAuthority.endpoint}/neryth/${purpose}/${artifactId}:${sha256(Buffer.from(selected)).slice(0, 16)}`;
  dockerCommand(paths, ['image', 'tag', before.Id, localReference], dependencies,
    { timeout: 60_000, label: `${artifactId} staging registry tag` });
  const registry = pushImmutable(localReference, artifactId, registryAuthority, paths, dependencies);
  dockerCommand(paths, ['image', 'pull', '--platform', producer.STAGING_PLATFORM, reference], dependencies,
    { label: `${artifactId} upstream stability pull` });
  const after = inspectLocalImage(reference, paths, dependencies);
  invariant(after.Id === before.Id
    && canonicalBytes([...after.RepoDigests].sort()).equals(canonicalBytes([...sourceDigest].sort())),
  `${artifactId} upstream tag changed during the build window`);
  const final = inspectLocalImage(registry.immutableReference, paths, dependencies);
  invariant(final.Id === before.Id, `${artifactId} staged upstream image identity changed`);
  return Object.freeze({ artifactId, kind: 'upstream', platform: producer.STAGING_PLATFORM,
    registry, localDigest: final.Id });
}

function validateStagingAuthority(value, purpose, expectedSourceSha) {
  invariant(hasExactKeys(value, [
    'schemaVersion', 'scope', 'purpose', 'sourceSha', 'platform', 'createdAt',
    'registryAuthority', 'roleBindings', 'artifacts',
  ]) && value.schemaVersion === 2 && value.scope === producer.BUILD_SCOPE
    && value.purpose === purpose && value.sourceSha === expectedSourceSha
    && value.platform === producer.STAGING_PLATFORM,
  `${purpose} staging authority schema is invalid`);
  timestampMilliseconds(value.createdAt, `${purpose} staging authority timestamp`);
  invariant(hasExactKeys(value.registryAuthority, [
    'schemaVersion', 'scope', 'instanceIdSha256', 'configSha256', 'endpoint',
    'endpointSha256', 'networkSha256', 'cleanupJournalEntrySha256',
    'externalReachability', 'persistentDaemonMutation',
  ]) && value.registryAuthority.schemaVersion === 2
    && value.registryAuthority.scope === producer.REGISTRY_SCOPE
    && /^127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(value.registryAuthority.endpoint)
    && value.registryAuthority.endpointSha256
      === sha256(Buffer.from(value.registryAuthority.endpoint, 'utf8'))
    && ['instanceIdSha256', 'configSha256', 'endpointSha256', 'networkSha256',
      'cleanupJournalEntrySha256'].every((key) => SHA256.test(value.registryAuthority[key]))
    && new Set(['instanceIdSha256', 'configSha256', 'endpointSha256', 'networkSha256',
      'cleanupJournalEntrySha256'].map((key) => value.registryAuthority[key])).size === 5
    && value.registryAuthority.externalReachability === false
    && value.registryAuthority.persistentDaemonMutation === false,
  `${purpose} staging registry authority is invalid`);
  const bindings = producer.STAGING_ROLES.map((role) => ({
    role, artifactId: role === 'backend' || role === 'worker' ? 'app' : role,
  }));
  invariant(canonicalBytes(value.roleBindings).equals(canonicalBytes(bindings)),
    `${purpose} staging role bindings are invalid`);
  invariant(Array.isArray(value.artifacts)
    && value.artifacts.map(({ artifactId }) => artifactId).join('\0')
      === producer.STAGING_ARTIFACT_IDS.join('\0'),
  `${purpose} staging artifact order is invalid`);
  for (const artifact of value.artifacts) {
    invariant(artifact.platform === producer.STAGING_PLATFORM && LOCAL_DIGEST.test(artifact.localDigest)
      && hasExactKeys(artifact.registry, [
        'authorityInstanceIdSha256', 'immutableReference', 'manifestDigest',
      ]) && artifact.registry.authorityInstanceIdSha256
        === value.registryAuthority.instanceIdSha256
      && artifact.registry.immutableReference.startsWith(`${value.registryAuthority.endpoint}/`)
      && IMMUTABLE_REFERENCE.test(artifact.registry.immutableReference)
      && LOCAL_DIGEST.test(artifact.registry.manifestDigest)
      && artifact.registry.immutableReference.endsWith(`@${artifact.registry.manifestDigest}`),
    `${purpose} ${artifact.artifactId || 'unknown'} staging artifact registry lineage is invalid`);
    if (producer.BUILT_ARTIFACT_IDS.has(artifact.artifactId)) invariant(
      hasExactKeys(artifact, [
        'artifactId', 'kind', 'context', 'dockerfile', 'baseImage',
        'platform', 'registry', 'localDigest',
      ]) && artifact.kind === 'built'
        && hasExactKeys(artifact.context, ['algorithm', 'sha256', 'byteCount', 'fileCount'])
        && artifact.context.algorithm === 'neryth-canonical-context-v2'
        && SHA256.test(artifact.context.sha256)
        && Number.isSafeInteger(artifact.context.byteCount) && artifact.context.byteCount > 0
        && Number.isSafeInteger(artifact.context.fileCount) && artifact.context.fileCount > 0
        && hasExactKeys(artifact.dockerfile, ['sha256', 'byteCount'])
        && SHA256.test(artifact.dockerfile.sha256) && artifact.dockerfile.byteCount > 0
        && hasExactKeys(artifact.baseImage, ['immutableReference'])
        && IMMUTABLE_REFERENCE.test(artifact.baseImage.immutableReference),
      `${purpose} built staging artifact is invalid`,
    );
    else invariant(hasExactKeys(artifact, [
      'artifactId', 'kind', 'platform', 'registry', 'localDigest',
    ]) && artifact.kind === 'upstream', `${purpose} upstream staging artifact is invalid`);
  }
  invariant(new Set(value.artifacts.map(({ localDigest }) => localDigest)).size === value.artifacts.length,
    `${purpose} staging artifact digests are ambiguous`);
  return Object.freeze(value);
}

function defaultBuildAuthority(source, purpose, runId, journalPath, paths, dependencies = {}) {
  return withRunLocalRegistry(runId, purpose, journalPath, paths, (registryAuthority) => {
    const artifacts = BUILD_SPECS.map((spec) => buildArtifact(
      spec, source, purpose, registryAuthority, paths, dependencies,
    ));
    for (const artifactId of ['postgres', 'redis', 'clamav']) artifacts.push(stableUpstreamArtifact(
      artifactId, UPSTREAM_IMAGES[artifactId], purpose, registryAuthority, paths, dependencies,
    ));
    const now = dependencies.now ? dependencies.now() : Date.now();
    invariant(Number.isSafeInteger(now) && now > 0, 'staging build clock is invalid');
    const value = {
      schemaVersion: 2, scope: producer.BUILD_SCOPE, purpose, sourceSha: source.sourceSha,
      platform: producer.STAGING_PLATFORM,
      createdAt: new Date(now).toISOString().replace('.000Z', 'Z'), registryAuthority,
      roleBindings: producer.STAGING_ROLES.map((role) => ({
        role, artifactId: role === 'backend' || role === 'worker' ? 'app' : role,
      })), artifacts,
    };
    return validateStagingAuthority(value, purpose, source.sourceSha);
  }, dependencies);
}

function buildStaging(runId, candidateSha, rollbackSha, options = {}, dependencies = {}) {
  invariant(RUN_ID.test(runId), 'staging image run ID is invalid');
  invariant(SOURCE_SHA.test(candidateSha) && SOURCE_SHA.test(rollbackSha)
    && candidateSha !== rollbackSha, 'candidate and rollback source SHAs are invalid or identical');
  const paths = safePaths(options.paths);
  const state = ensurePrivateDirectory(paths.stateRoot, dependencies);
  ensurePrivateDirectory(path.join(state.path, 'runs'), dependencies);
  const runDirectory = path.join(state.path, 'runs', runId);
  ensurePrivateDirectory(runDirectory, dependencies);
  const production = authorityPaths(paths, 'production', rollbackSha);
  producer.readTrustedFile(production.documentPath, {
    label: 'rollback production authority', maxBytes: MAX_CAPTURE_BYTES, mode: 0o644,
    ownerUid: dependencies.rootUid ?? 0, ancestorOwnerUid: dependencies.rootUid ?? 0,
  });
  producer.readTrustedFile(production.signaturePath, {
    label: 'rollback production authority signature', maxBytes: 64 * 1024, mode: 0o644,
    ownerUid: dependencies.rootUid ?? 0, ancestorOwnerUid: dependencies.rootUid ?? 0,
  });
  attestStagingRuntime(paths, dependencies);
  const candidateSource = attestSourceCheckout(paths.candidateSourceRoot, candidateSha, paths, dependencies);
  const rollbackSource = attestSourceCheckout(paths.rollbackSourceRoot, rollbackSha, paths, dependencies);
  invariant(candidateSource.context.sha256 !== rollbackSource.context.sha256,
    'candidate and rollback source contexts are indistinguishable');
  const build = dependencies.buildAuthority || defaultBuildAuthority;
  const candidate = validateStagingAuthority(build(candidateSource, 'candidate', runId,
    path.join(runDirectory, 'candidate-registry-journal.json'), paths, dependencies),
  'candidate', candidateSha);
  const rollback = validateStagingAuthority(build(rollbackSource, 'rollback-baseline', runId,
    path.join(runDirectory, 'rollback-registry-journal.json'), paths, dependencies),
  'rollback-baseline', rollbackSha);
  const candidateReadback = attestSourceCheckout(paths.candidateSourceRoot, candidateSha, paths, dependencies);
  const rollbackReadback = attestSourceCheckout(paths.rollbackSourceRoot, rollbackSha, paths, dependencies);
  invariant(candidateReadback.context.sha256 === candidateSource.context.sha256
    && rollbackReadback.context.sha256 === rollbackSource.context.sha256,
  'staging source checkout changed during image construction');
  invariant(sha256(canonicalBytes(candidate)) !== sha256(canonicalBytes(rollback)),
    'candidate and rollback staging authorities are not distinct');
  const candidateOutput = authorityPaths(paths, 'candidate', runId);
  const rollbackOutput = authorityPaths(paths, 'rollback-baseline', runId);
  const candidatePublished = publishSignedAuthority(candidate, producer.CANDIDATE_NAMESPACE,
    candidateOutput, paths, dependencies);
  const rollbackPublished = publishSignedAuthority(rollback, producer.ROLLBACK_BASELINE_NAMESPACE,
    rollbackOutput, paths, dependencies);
  return Object.freeze({ runId, candidateSha, rollbackSha,
    candidate: { output: candidateOutput, ...candidatePublished },
    rollback: { output: rollbackOutput, ...rollbackPublished } });
}

function finalize(runId, candidateSha, options = {}, dependencies = {}) {
  invariant(RUN_ID.test(runId) && SOURCE_SHA.test(candidateSha),
    'image provenance finalize identity is invalid');
  const paths = safePaths(options.paths);
  const runDirectory = path.join(paths.stateRoot, 'runs', runId);
  assertRootDirectory(runDirectory, 'image provenance run directory', dependencies);
  const candidateOutput = authorityPaths(paths, 'candidate', runId);
  const rollbackOutput = authorityPaths(paths, 'rollback-baseline', runId);
  const rollbackBytes = producer.readTrustedFile(rollbackOutput.documentPath, {
    label: 'rollback staging authority', maxBytes: MAX_CAPTURE_BYTES, mode: 0o644,
    ownerUid: dependencies.rootUid ?? 0, ancestorOwnerUid: dependencies.rootUid ?? 0,
  });
  const rollback = parseCanonicalJson(rollbackBytes.bytes, 'rollback staging authority');
  invariant(rollback.purpose === 'rollback-baseline' && SOURCE_SHA.test(rollback.sourceSha),
    'rollback staging authority source is invalid');
  const productionOutput = authorityPaths(paths, 'production', rollback.sourceSha);
  const result = producer.produceImageProvenanceReceipt({
    productionDeploymentPath: productionOutput.documentPath,
    productionDeploymentSignaturePath: productionOutput.signaturePath,
    candidateBuildPath: candidateOutput.documentPath,
    candidateBuildSignaturePath: candidateOutput.signaturePath,
    rollbackBaselineBuildPath: rollbackOutput.documentPath,
    rollbackBaselineBuildSignaturePath: rollbackOutput.signaturePath,
    allowedSignersPath: paths.allowedSignersPath, dockerPath: paths.dockerPath,
    expectedSourceSha: candidateSha,
    nowMs: dependencies.now ? dependencies.now() : Date.now(),
  }, dependencies.producerDependencies || dependencies);
  attestSigningKeySeparation(paths, dependencies);
  const signatureBytes = producer.signImageProvenanceReceipt(result.bytes, {
    signingKeyPath: paths.receiptImageFinalSigningKeyPath, sshKeygenPath: paths.sshKeygenPath,
  }, dependencies.producerDependencies || dependencies);
  const receiptPath = path.join(runDirectory, 'image-provenance.json');
  const signaturePath = path.join(runDirectory, 'image-provenance.json.sig');
  const receipt = writeExclusive(receiptPath, result.bytes, 0o600,
    'final image provenance receipt', dependencies);
  const signature = writeExclusive(signaturePath, signatureBytes, 0o600,
    'final image provenance receipt signature', dependencies);
  producer.verifySignedImageProvenanceReceipt({
    receiptPath, signaturePath, allowedSignersPath: paths.allowedSignersPath,
    dockerPath: paths.dockerPath, expectedSourceSha: candidateSha,
    nowMs: dependencies.now ? dependencies.now() : Date.now(),
  }, dependencies.producerDependencies || dependencies);
  return Object.freeze({ runId, candidateSha, receipt, signature,
    candidateImages: result.candidateImages,
    rollbackBaselineImages: result.rollbackBaselineImages,
    rollbackBaselineSourceSha: result.rollbackBaselineSourceSha });
}

function parseArgv(argv) {
  invariant(Array.isArray(argv) && argv.every((value) => typeof value === 'string'),
    'image provenance workflow argv is invalid');
  if (argv.length === 2 && argv[0] === 'collect-production' && SOURCE_SHA.test(argv[1])) {
    return Object.freeze({ phase: argv[0], expectedProductionSha: argv[1] });
  }
  if (argv.length === 4 && argv[0] === 'build-staging' && RUN_ID.test(argv[1])
    && SOURCE_SHA.test(argv[2]) && SOURCE_SHA.test(argv[3]) && argv[2] !== argv[3]) {
    return Object.freeze({ phase: argv[0], runId: argv[1], candidateSha: argv[2], rollbackSha: argv[3] });
  }
  if (argv.length === 3 && argv[0] === 'finalize' && RUN_ID.test(argv[1])
    && SOURCE_SHA.test(argv[2])) {
    return Object.freeze({ phase: argv[0], runId: argv[1], candidateSha: argv[2] });
  }
  throw new ImageWorkflowError('usage: collect-production <expected-prod-sha> | build-staging <run-id> <candidate-sha> <rollback-sha> | finalize <run-id> <candidate-sha>');
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgv(argv);
  let result;
  if (args.phase === 'collect-production') result = collectProduction(args.expectedProductionSha);
  else if (args.phase === 'build-staging') result = buildStaging(
    args.runId, args.candidateSha, args.rollbackSha,
  );
  else result = finalize(args.runId, args.candidateSha);
  process.stdout.write(`${JSON.stringify({ phase: args.phase, status: 'PASS',
    sourceSha: args.candidateSha || args.expectedProductionSha,
    receiptSha256: result.receipt?.sha256 || null })}\n`);
}

module.exports = Object.freeze({
  BUILD_SPECS,
  DEFAULT_PATHS,
  ImageWorkflowError,
  REGISTRY_IMAGE,
  UPSTREAM_IMAGES,
  WORKFLOW_CAPTURE_SCOPE,
  WORKFLOW_JOURNAL_SCOPE,
  attestSourceCheckout,
  attestSigningKeySeparation,
  authoritySigningKeyPath,
  buildProductionRemoteProgram,
  buildStaging,
  canonicalBytes,
  collectProduction,
  defaultBuildAuthority,
  finalize,
  fixedEnvironment,
  parseArgv,
  publishSignedAuthority,
  productionAuthority,
  runFixed,
  sha256,
  sshArguments,
  stableUpstreamArtifact,
  validateProductionCapture,
  validateStagingAuthority,
  withRunLocalRegistry,
});

if (require.main === module) {
  try { main(); }
  catch (error) {
    process.stderr.write(`STAGING_IMAGE_PROVENANCE_WORKFLOW_INVALID: ${error instanceof ImageWorkflowError ? error.message : 'unexpected failure'}\n`);
    process.exitCode = error?.exitCode || 1;
  }
}
