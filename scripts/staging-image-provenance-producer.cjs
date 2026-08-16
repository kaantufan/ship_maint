#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SOURCE_SHA = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const LOCAL_DIGEST = /^sha256:[0-9a-f]{64}$/;
const IMMUTABLE_REGISTRY_DIGEST = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?::[1-9][0-9]{0,4})?(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*(?::[A-Za-z0-9_][A-Za-z0-9._-]{0,127})?@sha256:[0-9a-f]{64}$/;
const CANONICAL_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

const STAGING_ROLES = Object.freeze([
  'backend', 'frontend', 'worker', 'faultProxy', 'postgres', 'redis', 'clamav',
]);
const PRODUCTION_ROLES = Object.freeze([
  'backend', 'frontend', 'worker', 'postgres', 'redis', 'clamav',
]);
const STAGING_ARTIFACT_IDS = Object.freeze([
  'app', 'frontend', 'faultProxy', 'postgres', 'redis', 'clamav',
]);
const PRODUCTION_ARTIFACT_IDS = Object.freeze([
  'app', 'frontend', 'postgres', 'redis', 'clamav',
]);
const BUILT_ARTIFACT_IDS = new Set(['app', 'frontend', 'faultProxy']);
const STAGING_PLATFORM = 'linux/arm64';
const HOST_PLATFORM = /^linux\/(?:amd64|arm64)$/;
const PRODUCTION_SCOPE = 'neryth-production-deployment-image-receipt';
const BUILD_SCOPE = 'neryth-staging-image-build-authority';
const REGISTRY_SCOPE = 'neryth-run-local-registry-authority';
const RECEIPT_SCOPE = 'neryth-staging-image-provenance';
const PRODUCTION_NAMESPACE = 'neryth-production-release-images';
const CANDIDATE_NAMESPACE = 'neryth-staging-candidate-images';
const ROLLBACK_BASELINE_NAMESPACE = 'neryth-staging-rollback-baseline-images';
const RECEIPT_NAMESPACE = 'neryth-staging-image-provenance';
const SIGNER_IDENTITY = 'neryth-staging-gate';
const PRODUCTION_SIGNER_IDENTITY = 'neryth-production-release';
const CANDIDATE_SIGNER_IDENTITY = 'neryth-staging-candidate-build';
const ROLLBACK_BASELINE_SIGNER_IDENTITY = 'neryth-staging-rollback-baseline-build';
const DEFAULT_MAX_AUTHORITY_AGE_SECONDS = 15 * 60;
const DEFAULT_MAX_BYTES = 1024 * 1024;
const DOCKER_FORMAT = '{{json .}}';

class ImageProvenanceError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImageProvenanceError';
    this.exitCode = 1;
  }
}

function invariant(condition, message) {
  if (!condition) throw new ImageProvenanceError(message);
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

function sameMetadata(left, right) {
  return Boolean(left && right)
    && left.dev === right.dev
    && left.ino === right.ino
    && left.uid === right.uid
    && left.gid === right.gid
    && left.mode === right.mode
    && left.nlink === right.nlink
    && left.size === right.size
    && left.mtimeNs === right.mtimeNs
    && left.ctimeNs === right.ctimeNs;
}

function assertSecureAncestors(file, label, ownerUid) {
  let current = path.dirname(file);
  while (true) {
    let stat;
    try { stat = fs.lstatSync(current, { bigint: true }); }
    catch { throw new ImageProvenanceError(`${label} ancestor metadata is unavailable`); }
    invariant(stat.isDirectory() && !stat.isSymbolicLink(), `${label} ancestor must be a real directory`);
    if (ownerUid !== null) {
      invariant(stat.uid === BigInt(ownerUid), `${label} ancestor has an untrusted owner`);
    } else {
      const currentUid = BigInt(process.getuid());
      invariant(stat.uid === 0n || stat.uid === currentUid, `${label} ancestor has an untrusted owner`);
    }
    const mode = stat.mode & 0o7777n;
    const stickyRoot = stat.uid === 0n && (mode & 0o1000n) !== 0n;
    invariant((mode & 0o022n) === 0n || stickyRoot, `${label} ancestor permits untrusted replacement`);
    invariant(fs.realpathSync.native(current) === current, `${label} ancestor is not canonical`);
    if (current === path.parse(current).root) return;
    current = path.dirname(current);
  }
}

function readTrustedFile(file, options = {}) {
  const {
    label = 'trusted file', maxBytes = DEFAULT_MAX_BYTES, ownerUid = 0,
    ancestorOwnerUid = 0, mode = null, executable = false,
  } = options;
  invariant(typeof file === 'string' && path.isAbsolute(file) && path.normalize(file) === file,
    `${label} path must be normalized and absolute`);
  invariant(Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= 16 * 1024 * 1024,
    `${label} byte bound is unsafe`);
  let real;
  try { real = fs.realpathSync.native(file); }
  catch { throw new ImageProvenanceError(`${label} is unavailable`); }
  invariant(real === file, `${label} path must be canonical and symlink-free`);
  assertSecureAncestors(file, label, ancestorOwnerUid);

  let before;
  try { before = fs.lstatSync(file, { bigint: true }); }
  catch { throw new ImageProvenanceError(`${label} metadata is unavailable`); }
  invariant(before.isFile() && !before.isSymbolicLink(), `${label} must be a regular file`);
  invariant(before.uid === BigInt(ownerUid), `${label} has an untrusted owner`);
  invariant(before.nlink === 1n, `${label} must have exactly one link`);
  invariant(before.size > 0n && before.size <= BigInt(maxBytes), `${label} is outside its byte bound`);
  const permissionBits = before.mode & 0o777n;
  invariant((permissionBits & 0o022n) === 0n, `${label} must not be group/world writable`);
  if (mode !== null) invariant(permissionBits === BigInt(mode), `${label} mode is not exact`);
  if (executable) invariant((permissionBits & 0o100n) !== 0n, `${label} is not owner-executable`);

  let descriptor;
  let opened;
  let afterRead;
  let bytes;
  try {
    invariant(Boolean(fs.constants.O_NOFOLLOW), `${label} cannot be read without O_NOFOLLOW`);
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    opened = fs.fstatSync(descriptor, { bigint: true });
    invariant(sameMetadata(before, opened), `${label} changed while opening`);
    const size = Number(opened.size);
    bytes = Buffer.allocUnsafe(size);
    let offset = 0;
    while (offset < size) {
      const count = fs.readSync(descriptor, bytes, offset, Math.min(64 * 1024, size - offset), offset);
      invariant(count > 0, `${label} was truncated during read`);
      offset += count;
    }
    const overflow = Buffer.allocUnsafe(1);
    invariant(fs.readSync(descriptor, overflow, 0, 1, size) === 0, `${label} grew during read`);
    afterRead = fs.fstatSync(descriptor, { bigint: true });
  } catch (error) {
    if (error instanceof ImageProvenanceError) throw error;
    throw new ImageProvenanceError(`${label} could not be read safely`);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
  let after;
  try { after = fs.lstatSync(file, { bigint: true }); }
  catch { throw new ImageProvenanceError(`${label} disappeared during readback`); }
  invariant(sameMetadata(opened, afterRead) && sameMetadata(afterRead, after), `${label} changed during read`);
  invariant(fs.realpathSync.native(file) === file, `${label} path changed during read`);
  return Object.freeze({ path: file, bytes: Buffer.from(bytes), sha256: sha256(bytes), metadata: before });
}

function parseCanonicalJson(binding, label) {
  let value;
  try { value = JSON.parse(binding.bytes.toString('utf8')); }
  catch { throw new ImageProvenanceError(`${label} is not valid JSON`); }
  invariant(binding.bytes.equals(canonicalBytes(value)), `${label} is not canonical JSON`);
  return value;
}

function runFixed(runner, command, args, options, label) {
  invariant(typeof runner === 'function', `${label} runner is unavailable`);
  invariant(Array.isArray(args) && args.every((arg) => typeof arg === 'string'), `${label} argv is invalid`);
  const result = runner(command, args, Object.freeze({ ...options, shell: false }));
  invariant(result && !result.error && result.status === 0, `${label} failed`);
  return result;
}

function verifySignature(message, signature, allowedSigners, options = {}) {
  const identities = Object.freeze({
    [PRODUCTION_NAMESPACE]: PRODUCTION_SIGNER_IDENTITY,
    [CANDIDATE_NAMESPACE]: CANDIDATE_SIGNER_IDENTITY,
    [ROLLBACK_BASELINE_NAMESPACE]: ROLLBACK_BASELINE_SIGNER_IDENTITY,
    [RECEIPT_NAMESPACE]: SIGNER_IDENTITY,
  });
  const {
    namespace, signerIdentity = identities[namespace],
    sshKeygenPath = '/opt/neryth/bin/ssh-keygen',
    runner = spawnSync, trust = {},
  } = options;
  invariant(Object.hasOwn(identities, namespace), 'signature namespace is not reviewed');
  invariant(signerIdentity === identities[namespace], 'signature identity is not reviewed');
  readTrustedFile(sshKeygenPath, {
    label: 'ssh-keygen', maxBytes: 16 * 1024 * 1024, executable: true,
    ownerUid: trust.toolOwnerUid ?? 0,
    ancestorOwnerUid: Object.hasOwn(trust, 'toolAncestorOwnerUid') ? trust.toolAncestorOwnerUid : 0,
  });
  runFixed(runner, sshKeygenPath, [
    '-Y', 'verify', '-f', allowedSigners.path, '-I', signerIdentity,
    '-n', namespace, '-s', signature.path,
  ], {
    input: message, encoding: null, maxBuffer: 1024 * 1024,
    env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin' },
    stdio: ['pipe', 'pipe', 'pipe'],
  }, 'SSH signature verification');
}

function validateOrderedBindings(bindings, roles, expectedArtifacts, label) {
  invariant(Array.isArray(bindings) && bindings.length === roles.length, `${label} role binding count is invalid`);
  const expected = roles.map((role) => ({
    role,
    artifactId: role === 'backend' || role === 'worker' ? 'app' : role,
  }));
  invariant(canonicalBytes(bindings).equals(canonicalBytes(expected)), `${label} role bindings are invalid`);
  invariant(new Set(bindings.map(({ artifactId }) => artifactId)).size === expectedArtifacts.length,
    `${label} artifact bindings are incomplete`);
}

function validateRegistryAuthority(value) {
  invariant(hasExactKeys(value, [
    'schemaVersion', 'scope', 'instanceIdSha256', 'configSha256', 'endpoint',
    'endpointSha256', 'networkSha256', 'cleanupJournalEntrySha256',
    'externalReachability', 'persistentDaemonMutation',
  ]) && value.schemaVersion === 2 && value.scope === REGISTRY_SCOPE
    && SHA256.test(value.instanceIdSha256) && SHA256.test(value.configSha256)
    && /^127\.0\.0\.1:(?:[1-9][0-9]{3,4})$/.test(value.endpoint)
    && SHA256.test(value.endpointSha256)
    && value.endpointSha256 === sha256(Buffer.from(value.endpoint, 'utf8'))
    && SHA256.test(value.networkSha256) && SHA256.test(value.cleanupJournalEntrySha256)
    && value.externalReachability === false && value.persistentDaemonMutation === false,
  'run-local registry authority is invalid');
  const port = Number(value.endpoint.split(':')[1]);
  invariant(port >= 1024 && port <= 65535, 'run-local registry port is outside its bound');
  invariant(new Set([
    value.instanceIdSha256, value.configSha256, value.endpointSha256,
    value.networkSha256, value.cleanupJournalEntrySha256,
  ]).size === 5, 'run-local registry authority evidence must be pairwise distinct');
  return value;
}

function validateRegistryLineage(registry, registryAuthority, artifactId) {
  invariant(hasExactKeys(registry, [
    'authorityInstanceIdSha256', 'immutableReference', 'manifestDigest',
  ]) && registry.authorityInstanceIdSha256 === registryAuthority.instanceIdSha256
    && IMMUTABLE_REGISTRY_DIGEST.test(registry.immutableReference)
    && LOCAL_DIGEST.test(registry.manifestDigest)
    && registry.immutableReference.endsWith(`@${registry.manifestDigest}`)
    && registry.immutableReference.startsWith(`${registryAuthority.endpoint}/`),
  `${artifactId} run-local registry lineage is invalid`);
}

function validateStagingArtifact(artifact, artifactId, sourceSha, registryAuthority) {
  invariant(isPlainObject(artifact) && artifact.artifactId === artifactId
    && artifact.platform === STAGING_PLATFORM && LOCAL_DIGEST.test(artifact.localDigest),
  `${artifactId} staging artifact identity is invalid`);
  if (BUILT_ARTIFACT_IDS.has(artifactId)) {
    invariant(hasExactKeys(artifact, [
      'artifactId', 'kind', 'context', 'dockerfile', 'baseImage',
      'platform', 'registry', 'localDigest',
    ]) && artifact.kind === 'built'
      && hasExactKeys(artifact.context, ['algorithm', 'sha256', 'byteCount', 'fileCount'])
      && artifact.context.algorithm === 'neryth-canonical-context-v2'
      && SHA256.test(artifact.context.sha256)
      && Number.isSafeInteger(artifact.context.byteCount) && artifact.context.byteCount > 0
      && artifact.context.byteCount <= 512 * 1024 * 1024
      && Number.isSafeInteger(artifact.context.fileCount) && artifact.context.fileCount > 0
      && artifact.context.fileCount <= 250_000
      && hasExactKeys(artifact.dockerfile, ['sha256', 'byteCount'])
      && SHA256.test(artifact.dockerfile.sha256)
      && Number.isSafeInteger(artifact.dockerfile.byteCount) && artifact.dockerfile.byteCount > 0
      && artifact.dockerfile.byteCount <= 1024 * 1024
      && hasExactKeys(artifact.baseImage, ['immutableReference'])
      && IMMUTABLE_REGISTRY_DIGEST.test(artifact.baseImage.immutableReference),
    `${artifactId} staging build lineage is invalid`);
  } else {
    invariant(hasExactKeys(artifact, [
      'artifactId', 'kind', 'platform', 'registry', 'localDigest',
    ]) && artifact.kind === 'upstream', `${artifactId} staging upstream artifact schema is invalid`);
  }
  validateRegistryLineage(artifact.registry, registryAuthority, artifactId);
  invariant(typeof sourceSha === 'string', `${artifactId} source binding is invalid`);
}

function validateStagingBuild(value, purpose, expectedSourceSha, nowMs, maxAgeSeconds) {
  invariant(hasExactKeys(value, [
    'schemaVersion', 'scope', 'purpose', 'sourceSha', 'platform', 'createdAt',
    'registryAuthority', 'roleBindings', 'artifacts',
  ]) && value.schemaVersion === 2 && value.scope === BUILD_SCOPE
    && value.purpose === purpose && value.sourceSha === expectedSourceSha
    && SOURCE_SHA.test(value.sourceSha) && value.platform === STAGING_PLATFORM
    && CANONICAL_ISO.test(value.createdAt), `${purpose} staging build authority schema is invalid`);
  const createdMs = Date.parse(value.createdAt);
  invariant(Number.isFinite(createdMs) && createdMs <= nowMs + 30_000,
    `${purpose} staging build authority timestamp is in the future`);
  invariant(nowMs - createdMs <= maxAgeSeconds * 1000,
    `${purpose} staging build authority is stale`);
  validateRegistryAuthority(value.registryAuthority);
  validateOrderedBindings(value.roleBindings, STAGING_ROLES, STAGING_ARTIFACT_IDS, purpose);
  invariant(Array.isArray(value.artifacts)
    && value.artifacts.map(({ artifactId }) => artifactId).join('\0') === STAGING_ARTIFACT_IDS.join('\0'),
  `${purpose} staging artifact order is invalid`);
  value.artifacts.forEach((artifact, index) => validateStagingArtifact(
    artifact, STAGING_ARTIFACT_IDS[index], value.sourceSha, value.registryAuthority,
  ));
  invariant(new Set(value.artifacts.map(({ localDigest }) => localDigest)).size === value.artifacts.length,
    `${purpose} staging local digests must be unique per artifact`);
  return value;
}

function stagingRoleImages(build) {
  return Object.freeze(Object.fromEntries(STAGING_ROLES.map((role) => {
    const artifactId = role === 'backend' || role === 'worker' ? 'app' : role;
    const artifact = build.artifacts.find((candidate) => candidate.artifactId === artifactId);
    invariant(artifact, `${role} signed provenance role binding is missing`);
    return [role, artifact.localDigest];
  })));
}

function validateProductionArtifact(artifact, artifactId, sourceSha, platform) {
  invariant(isPlainObject(artifact) && artifact.artifactId === artifactId
    && artifact.platform === platform && LOCAL_DIGEST.test(artifact.localDigest)
    && Array.isArray(artifact.repoDigests)
    && artifact.repoDigests.every((digest) => IMMUTABLE_REGISTRY_DIGEST.test(digest))
    && [...artifact.repoDigests].sort().join('\0') === artifact.repoDigests.join('\0')
    && new Set(artifact.repoDigests).size === artifact.repoDigests.length
    && SHA256.test(artifact.inspectSha256), `${artifactId} production artifact identity is invalid`);
  if (artifactId === 'app' || artifactId === 'frontend') {
    invariant(hasExactKeys(artifact, [
      'artifactId', 'kind', 'platform', 'localDigest', 'repoDigests',
      'inspectSha256', 'sourceRevision',
    ]) && artifact.kind === 'deployed-built' && artifact.sourceRevision === sourceSha,
    `${artifactId} production built artifact schema is invalid`);
  } else {
    invariant(hasExactKeys(artifact, [
      'artifactId', 'kind', 'platform', 'localDigest', 'repoDigests', 'inspectSha256',
    ]) && artifact.kind === 'deployed-upstream' && artifact.repoDigests.length > 0,
    `${artifactId} production upstream artifact schema is invalid`);
  }
}

function validateProductionDeployment(value) {
  invariant(hasExactKeys(value, [
    'schemaVersion', 'scope', 'releaseId', 'sourceSha', 'deployedAt', 'host',
    'deploymentEvidence', 'roleBindings', 'artifacts',
  ]) && value.schemaVersion === 2 && value.scope === PRODUCTION_SCOPE
    && /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(value.releaseId)
    && SOURCE_SHA.test(value.sourceSha) && CANONICAL_ISO.test(value.deployedAt)
    && hasExactKeys(value.host, ['identitySha256', 'platform'])
    && SHA256.test(value.host.identitySha256) && HOST_PLATFORM.test(value.host.platform)
    && hasExactKeys(value.deploymentEvidence, [
      'deployedMarkerSha256', 'serverHeadSha256', 'releaseImageManifestSha256',
      'composeConfigSha256', 'containerReadbackSha256',
    ]) && Object.values(value.deploymentEvidence).every((digest) => SHA256.test(digest)),
  'production deployment receipt schema is invalid');
  validateOrderedBindings(value.roleBindings, PRODUCTION_ROLES, PRODUCTION_ARTIFACT_IDS, 'production');
  invariant(Array.isArray(value.artifacts)
    && value.artifacts.map(({ artifactId }) => artifactId).join('\0') === PRODUCTION_ARTIFACT_IDS.join('\0'),
  'production artifact order is invalid');
  value.artifacts.forEach((artifact, index) => validateProductionArtifact(
    artifact, PRODUCTION_ARTIFACT_IDS[index], value.sourceSha, value.host.platform,
  ));
  invariant(new Set(value.artifacts.map(({ localDigest }) => localDigest)).size === value.artifacts.length,
    'production local digests must be unique per artifact');
  return value;
}

function readSignedCanonicalJson(paths, options) {
  const { label, namespace, allowedSigners, trust, runner, sshKeygenPath } = options;
  const document = readTrustedFile(paths.documentPath, {
    label, maxBytes: DEFAULT_MAX_BYTES, mode: trust.authorityMode ?? 0o644,
    ownerUid: trust.authorityOwnerUid ?? 0,
    ancestorOwnerUid: Object.hasOwn(trust, 'authorityAncestorOwnerUid') ? trust.authorityAncestorOwnerUid : 0,
  });
  const signature = readTrustedFile(paths.signaturePath, {
    label: `${label} signature`, maxBytes: 64 * 1024, mode: trust.authorityMode ?? 0o644,
    ownerUid: trust.authorityOwnerUid ?? 0,
    ancestorOwnerUid: Object.hasOwn(trust, 'authorityAncestorOwnerUid') ? trust.authorityAncestorOwnerUid : 0,
  });
  const allowed = allowedSigners || readTrustedFile(paths.allowedSignersPath, {
    label: 'image provenance allowed signers', maxBytes: 1024 * 1024,
    mode: trust.allowedSignersMode ?? 0o644,
    ownerUid: trust.allowedSignersOwnerUid ?? 0,
    ancestorOwnerUid: Object.hasOwn(trust, 'allowedSignersAncestorOwnerUid')
      ? trust.allowedSignersAncestorOwnerUid : 0,
  });
  verifySignature(document.bytes, signature, allowed, {
    namespace, runner, sshKeygenPath, trust,
  });
  return Object.freeze({ document, signature, value: parseCanonicalJson(document, label), allowedSigners: allowed });
}

function inspectLiveArtifact(artifact, sourceSha, registryAuthority, setName, options) {
  const { dockerPath, dockerBinding, runner } = options;
  const result = runFixed(runner, dockerPath, [
    'image', 'inspect', '--format', DOCKER_FORMAT, artifact.registry.immutableReference,
  ], {
    encoding: 'utf8', maxBuffer: 512 * 1024,
    env: { DOCKER_CONTEXT: 'colima-neryth-staging', LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }, `${setName} ${artifact.artifactId} live Docker inspection`);
  invariant(typeof result.stdout === 'string' && Buffer.byteLength(result.stdout) <= 512 * 1024,
    `${setName} ${artifact.artifactId} Docker inspection output is unsafe`);
  let value;
  try { value = JSON.parse(result.stdout.trim()); }
  catch { throw new ImageProvenanceError(`${setName} ${artifact.artifactId} Docker inspection is not valid JSON`); }
  invariant(isPlainObject(value) && value.Id === artifact.localDigest
    && value.Os === 'linux' && value.Architecture === 'arm64'
    && Array.isArray(value.RepoDigests) && value.RepoDigests.includes(artifact.registry.immutableReference)
    && isPlainObject(value.Config), `${setName} ${artifact.artifactId} live image identity does not match provenance`);
  if (BUILT_ARTIFACT_IDS.has(artifact.artifactId)) {
    const labels = value.Config.Labels;
    invariant(isPlainObject(labels)
      && labels['com.neryth.source-sha'] === sourceSha
      && labels['com.neryth.image-artifact'] === artifact.artifactId
      && labels['com.neryth.context-sha256'] === artifact.context.sha256
      && labels['com.neryth.dockerfile-sha256'] === artifact.dockerfile.sha256
      && labels['com.neryth.base-image-digest'] === artifact.baseImage.immutableReference
      && labels['com.neryth.platform'] === STAGING_PLATFORM,
    `${setName} ${artifact.artifactId} live build labels do not match provenance`);
  }
  return Object.freeze({
    artifactId: artifact.artifactId,
    localDigest: artifact.localDigest,
    immutableReference: artifact.registry.immutableReference,
    inspectSha256: sha256(canonicalBytes(value)),
    dockerBinarySha256: dockerBinding.sha256,
    registryAuthoritySha256: sha256(canonicalBytes(registryAuthority)),
  });
}

function produceImageProvenanceReceipt(options, dependencies = {}) {
  const {
    productionDeploymentPath, productionDeploymentSignaturePath,
    candidateBuildPath, candidateBuildSignaturePath,
    rollbackBaselineBuildPath, rollbackBaselineBuildSignaturePath,
    allowedSignersPath, dockerPath,
    expectedSourceSha, nowMs = Date.now(),
    maxAuthorityAgeSeconds = DEFAULT_MAX_AUTHORITY_AGE_SECONDS,
  } = options;
  const runner = dependencies.runner || spawnSync;
  const trust = Object.freeze({
    authorityOwnerUid: dependencies.authorityOwnerUid ?? 0,
    authorityAncestorOwnerUid: Object.hasOwn(dependencies, 'authorityAncestorOwnerUid')
      ? dependencies.authorityAncestorOwnerUid : 0,
    authorityMode: dependencies.authorityMode ?? 0o644,
    allowedSignersOwnerUid: dependencies.allowedSignersOwnerUid ?? 0,
    allowedSignersAncestorOwnerUid: Object.hasOwn(dependencies, 'allowedSignersAncestorOwnerUid')
      ? dependencies.allowedSignersAncestorOwnerUid : 0,
    allowedSignersMode: dependencies.allowedSignersMode ?? 0o644,
    toolOwnerUid: dependencies.toolOwnerUid ?? 0,
    toolAncestorOwnerUid: Object.hasOwn(dependencies, 'toolAncestorOwnerUid')
      ? dependencies.toolAncestorOwnerUid : 0,
  });
  invariant(SOURCE_SHA.test(expectedSourceSha), 'expected source SHA is invalid');
  invariant(Number.isSafeInteger(nowMs) && nowMs > 0, 'validation clock is invalid');
  invariant(Number.isSafeInteger(maxAuthorityAgeSeconds) && maxAuthorityAgeSeconds > 0
    && maxAuthorityAgeSeconds <= 3600, 'authority freshness bound is unsafe');

  const productionChain = readSignedCanonicalJson({
    documentPath: productionDeploymentPath,
    signaturePath: productionDeploymentSignaturePath,
    allowedSignersPath,
  }, {
    label: 'production deployment image receipt', namespace: PRODUCTION_NAMESPACE,
    trust, runner, sshKeygenPath: dependencies.sshKeygenPath,
  });
  const production = validateProductionDeployment(productionChain.value);
  const candidateChain = readSignedCanonicalJson({
    documentPath: candidateBuildPath, signaturePath: candidateBuildSignaturePath,
  }, {
    label: 'candidate staging build authority', namespace: CANDIDATE_NAMESPACE,
    allowedSigners: productionChain.allowedSigners, trust, runner,
    sshKeygenPath: dependencies.sshKeygenPath,
  });
  const candidate = validateStagingBuild(
    candidateChain.value, 'candidate', expectedSourceSha, nowMs, maxAuthorityAgeSeconds,
  );
  const baselineChain = readSignedCanonicalJson({
    documentPath: rollbackBaselineBuildPath, signaturePath: rollbackBaselineBuildSignaturePath,
  }, {
    label: 'rollback-baseline staging build authority', namespace: ROLLBACK_BASELINE_NAMESPACE,
    allowedSigners: productionChain.allowedSigners, trust, runner,
    sshKeygenPath: dependencies.sshKeygenPath,
  });
  const baseline = validateStagingBuild(
    baselineChain.value, 'rollback-baseline', production.sourceSha, nowMs, maxAuthorityAgeSeconds,
  );
  invariant(production.sourceSha !== expectedSourceSha,
    'candidate source must differ from production and rollback baseline source');
  invariant(Date.parse(production.deployedAt) <= Date.parse(candidate.createdAt)
    && Date.parse(production.deployedAt) <= Date.parse(baseline.createdAt),
  'production deployment cannot postdate staging image authorities');

  const docker = readTrustedFile(dockerPath, {
    label: 'Docker client', maxBytes: 16 * 1024 * 1024, executable: true,
    ownerUid: trust.toolOwnerUid, ancestorOwnerUid: trust.toolAncestorOwnerUid,
  });
  const candidateInspections = candidate.artifacts.map((artifact) => inspectLiveArtifact(
    artifact, candidate.sourceSha, candidate.registryAuthority, 'candidate',
    { dockerPath, dockerBinding: docker, runner },
  ));
  const baselineInspections = baseline.artifacts.map((artifact) => inspectLiveArtifact(
    artifact, baseline.sourceSha, baseline.registryAuthority, 'rollback-baseline',
    { dockerPath, dockerBinding: docker, runner },
  ));
  const receipt = {
    schemaVersion: 2,
    scope: RECEIPT_SCOPE,
    sourceSha: expectedSourceSha,
    platform: STAGING_PLATFORM,
    producedAt: candidate.createdAt,
    productionDeployment: {
      path: productionChain.document.path,
      sha256: productionChain.document.sha256,
      signaturePath: productionChain.signature.path,
      signatureSha256: productionChain.signature.sha256,
      sourceSha: production.sourceSha,
      platform: production.host.platform,
      artifactSetSha256: sha256(canonicalBytes(production.artifacts)),
    },
    candidateBuild: {
      path: candidateChain.document.path,
      sha256: candidateChain.document.sha256,
      signaturePath: candidateChain.signature.path,
      signatureSha256: candidateChain.signature.sha256,
      sourceSha: candidate.sourceSha,
      artifactSetSha256: sha256(canonicalBytes(candidate.artifacts)),
      registryAuthoritySha256: sha256(canonicalBytes(candidate.registryAuthority)),
      inspections: candidateInspections,
    },
    rollbackBaselineBuild: {
      path: baselineChain.document.path,
      sha256: baselineChain.document.sha256,
      signaturePath: baselineChain.signature.path,
      signatureSha256: baselineChain.signature.sha256,
      sourceSha: baseline.sourceSha,
      artifactSetSha256: sha256(canonicalBytes(baseline.artifacts)),
      registryAuthoritySha256: sha256(canonicalBytes(baseline.registryAuthority)),
      inspections: baselineInspections,
    },
  };
  return Object.freeze({
    receipt: Object.freeze(receipt),
    bytes: canonicalBytes(receipt),
    candidateImages: stagingRoleImages(candidate),
    rollbackBaselineImages: stagingRoleImages(baseline),
    rollbackBaselineSourceSha: baseline.sourceSha,
  });
}

function signImageProvenanceReceipt(receiptBytes, options, dependencies = {}) {
  invariant(Buffer.isBuffer(receiptBytes) && receiptBytes.length > 0 && receiptBytes.length <= DEFAULT_MAX_BYTES,
    'image provenance receipt bytes are unsafe');
  let parsed;
  try { parsed = JSON.parse(receiptBytes.toString('utf8')); }
  catch { throw new ImageProvenanceError('image provenance receipt is not valid JSON'); }
  invariant(receiptBytes.equals(canonicalBytes(parsed)) && parsed.scope === RECEIPT_SCOPE,
    'image provenance receipt is not canonical');
  const trust = {
    authorityOwnerUid: dependencies.authorityOwnerUid ?? 0,
    authorityAncestorOwnerUid: Object.hasOwn(dependencies, 'authorityAncestorOwnerUid')
      ? dependencies.authorityAncestorOwnerUid : 0,
    toolOwnerUid: dependencies.toolOwnerUid ?? 0,
    toolAncestorOwnerUid: Object.hasOwn(dependencies, 'toolAncestorOwnerUid')
      ? dependencies.toolAncestorOwnerUid : 0,
  };
  const signingKey = readTrustedFile(options.signingKeyPath, {
    label: 'image provenance signing key', maxBytes: 64 * 1024, mode: 0o600,
    ownerUid: trust.authorityOwnerUid, ancestorOwnerUid: trust.authorityAncestorOwnerUid,
  });
  readTrustedFile(options.sshKeygenPath || '/opt/neryth/bin/ssh-keygen', {
    label: 'ssh-keygen', maxBytes: 16 * 1024 * 1024, executable: true,
    ownerUid: trust.toolOwnerUid, ancestorOwnerUid: trust.toolAncestorOwnerUid,
  });
  const result = runFixed(dependencies.runner || spawnSync,
    options.sshKeygenPath || '/opt/neryth/bin/ssh-keygen', [
    '-Y', 'sign', '-f', signingKey.path, '-n', RECEIPT_NAMESPACE,
  ], {
    input: receiptBytes, encoding: null, maxBuffer: 1024 * 1024,
    env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin' },
    stdio: ['pipe', 'pipe', 'pipe'],
  }, 'image provenance receipt signing');
  invariant(Buffer.isBuffer(result.stdout) && result.stdout.length > 0 && result.stdout.length <= 64 * 1024
    && result.stdout.includes(Buffer.from('BEGIN SSH SIGNATURE', 'ascii')),
  'image provenance receipt signature output is invalid');
  return Buffer.from(result.stdout);
}

function verifySignedImageProvenanceReceipt(options, dependencies = {}) {
  const artifactOwnerUid = dependencies.artifactOwnerUid ?? process.getuid();
  const artifactAncestorOwnerUid = Object.hasOwn(dependencies, 'artifactAncestorOwnerUid')
    ? dependencies.artifactAncestorOwnerUid : null;
  const receipt = readTrustedFile(options.receiptPath, {
    label: 'signed image provenance receipt', maxBytes: DEFAULT_MAX_BYTES, mode: 0o600,
    ownerUid: artifactOwnerUid, ancestorOwnerUid: artifactAncestorOwnerUid,
  });
  const signature = readTrustedFile(options.signaturePath, {
    label: 'signed image provenance receipt signature', maxBytes: 64 * 1024, mode: 0o600,
    ownerUid: artifactOwnerUid, ancestorOwnerUid: artifactAncestorOwnerUid,
  });
  const allowedSigners = readTrustedFile(options.allowedSignersPath, {
    label: 'image provenance allowed signers', maxBytes: 1024 * 1024,
    mode: dependencies.allowedSignersMode ?? 0o644,
    ownerUid: dependencies.allowedSignersOwnerUid ?? 0,
    ancestorOwnerUid: Object.hasOwn(dependencies, 'allowedSignersAncestorOwnerUid')
      ? dependencies.allowedSignersAncestorOwnerUid : 0,
  });
  verifySignature(receipt.bytes, signature, allowedSigners, {
    namespace: RECEIPT_NAMESPACE,
    runner: dependencies.runner || spawnSync,
    sshKeygenPath: dependencies.sshKeygenPath,
    trust: {
      toolOwnerUid: dependencies.toolOwnerUid ?? 0,
      toolAncestorOwnerUid: Object.hasOwn(dependencies, 'toolAncestorOwnerUid')
        ? dependencies.toolAncestorOwnerUid : 0,
    },
  });
  const value = parseCanonicalJson(receipt, 'signed image provenance receipt');
  invariant(hasExactKeys(value, [
    'schemaVersion', 'scope', 'sourceSha', 'platform', 'producedAt',
    'productionDeployment', 'candidateBuild', 'rollbackBaselineBuild',
  ]) && value.schemaVersion === 2 && value.scope === RECEIPT_SCOPE
    && value.sourceSha === options.expectedSourceSha
    && value.platform === STAGING_PLATFORM && CANONICAL_ISO.test(value.producedAt)
    && hasExactKeys(value.productionDeployment, [
      'path', 'sha256', 'signaturePath', 'signatureSha256',
      'sourceSha', 'platform', 'artifactSetSha256',
    ]) && SOURCE_SHA.test(value.productionDeployment.sourceSha)
    && HOST_PLATFORM.test(value.productionDeployment.platform)
    && hasExactKeys(value.candidateBuild, [
      'path', 'sha256', 'signaturePath', 'signatureSha256', 'sourceSha',
      'artifactSetSha256', 'registryAuthoritySha256', 'inspections',
    ]) && value.candidateBuild.sourceSha === options.expectedSourceSha
    && hasExactKeys(value.rollbackBaselineBuild, [
      'path', 'sha256', 'signaturePath', 'signatureSha256', 'sourceSha',
      'artifactSetSha256', 'registryAuthoritySha256', 'inspections',
    ]) && value.rollbackBaselineBuild.sourceSha === value.productionDeployment.sourceSha,
  'signed image provenance receipt schema is invalid');
  for (const binding of [value.productionDeployment, value.candidateBuild, value.rollbackBaselineBuild]) {
    invariant(path.isAbsolute(binding.path) && path.normalize(binding.path) === binding.path
      && path.isAbsolute(binding.signaturePath) && path.normalize(binding.signaturePath) === binding.signaturePath
      && SHA256.test(binding.sha256) && SHA256.test(binding.signatureSha256)
      && SHA256.test(binding.artifactSetSha256), 'signed provenance authority binding is invalid');
  }
  for (const build of [value.candidateBuild, value.rollbackBaselineBuild]) {
    invariant(SHA256.test(build.registryAuthoritySha256)
      && Array.isArray(build.inspections)
      && build.inspections.map(({ artifactId }) => artifactId).join('\0') === STAGING_ARTIFACT_IDS.join('\0'),
    'signed staging inspection order is invalid');
    for (const inspection of build.inspections) invariant(hasExactKeys(inspection, [
      'artifactId', 'localDigest', 'immutableReference', 'inspectSha256',
      'dockerBinarySha256', 'registryAuthoritySha256',
    ]) && LOCAL_DIGEST.test(inspection.localDigest)
      && IMMUTABLE_REGISTRY_DIGEST.test(inspection.immutableReference)
      && SHA256.test(inspection.inspectSha256) && SHA256.test(inspection.dockerBinarySha256)
      && inspection.registryAuthoritySha256 === build.registryAuthoritySha256,
    `${inspection.artifactId || 'unknown'} signed inspection schema is invalid`);
  }
  const recomputed = produceImageProvenanceReceipt({
    productionDeploymentPath: value.productionDeployment.path,
    productionDeploymentSignaturePath: value.productionDeployment.signaturePath,
    candidateBuildPath: value.candidateBuild.path,
    candidateBuildSignaturePath: value.candidateBuild.signaturePath,
    rollbackBaselineBuildPath: value.rollbackBaselineBuild.path,
    rollbackBaselineBuildSignaturePath: value.rollbackBaselineBuild.signaturePath,
    allowedSignersPath: options.allowedSignersPath,
    dockerPath: options.dockerPath,
    expectedSourceSha: options.expectedSourceSha,
    nowMs: options.nowMs,
    maxAuthorityAgeSeconds: options.maxAuthorityAgeSeconds,
  }, dependencies);
  invariant(receipt.bytes.equals(recomputed.bytes),
    'signed image provenance receipt does not match revalidated authority and live images');
  return Object.freeze({
    sourceSha: value.sourceSha,
    candidateImages: recomputed.candidateImages,
    rollbackBaselineImages: recomputed.rollbackBaselineImages,
    rollbackBaselineSourceSha: recomputed.rollbackBaselineSourceSha,
    candidateArtifactSetSha256: value.candidateBuild.artifactSetSha256,
    rollbackBaselineArtifactSetSha256: value.rollbackBaselineBuild.artifactSetSha256,
  });
}

function writeExclusivePrivate(file, bytes, label = 'image provenance artifact') {
  invariant(path.isAbsolute(file) && path.normalize(file) === file, `${label} output path must be normalized and absolute`);
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= DEFAULT_MAX_BYTES,
    `${label} output bytes are unsafe`);
  const parent = path.dirname(file);
  invariant(fs.realpathSync.native(parent) === parent, `${label} parent must be canonical`);
  assertSecureAncestors(file, label, null);
  let descriptor;
  let opened;
  try {
    descriptor = fs.openSync(file,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    fs.writeFileSync(descriptor, bytes);
    fs.fchmodSync(descriptor, 0o600);
    fs.fsyncSync(descriptor);
    opened = fs.fstatSync(descriptor, { bigint: true });
    invariant(opened.isFile() && opened.nlink === 1n && opened.uid === BigInt(process.getuid())
      && (opened.mode & 0o777n) === 0o600n && opened.size === BigInt(bytes.length),
    `${label} output binding is unsafe`);
  } catch (error) {
    if (error instanceof ImageProvenanceError) throw error;
    throw new ImageProvenanceError(`${label} could not be created exclusively`);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
  let after;
  try { after = fs.lstatSync(file, { bigint: true }); }
  catch { throw new ImageProvenanceError(`${label} disappeared after creation`); }
  invariant(sameMetadata(opened, after) && fs.realpathSync.native(file) === file,
    `${label} changed after creation`);
  return Object.freeze({ path: file, sha256: sha256(bytes) });
}

module.exports = Object.freeze({
  BUILD_SCOPE,
  BUILT_ARTIFACT_IDS,
  CANDIDATE_NAMESPACE,
  CANDIDATE_SIGNER_IDENTITY,
  DEFAULT_MAX_AUTHORITY_AGE_SECONDS,
  ImageProvenanceError,
  PRODUCTION_ARTIFACT_IDS,
  PRODUCTION_NAMESPACE,
  PRODUCTION_ROLES,
  PRODUCTION_SCOPE,
  PRODUCTION_SIGNER_IDENTITY,
  REGISTRY_SCOPE,
  RECEIPT_NAMESPACE,
  RECEIPT_SCOPE,
  ROLLBACK_BASELINE_NAMESPACE,
  ROLLBACK_BASELINE_SIGNER_IDENTITY,
  SIGNER_IDENTITY,
  STAGING_ARTIFACT_IDS,
  STAGING_PLATFORM,
  STAGING_ROLES,
  canonicalBytes,
  produceImageProvenanceReceipt,
  readTrustedFile,
  sha256,
  signImageProvenanceReceipt,
  verifySignature,
  verifySignedImageProvenanceReceipt,
  writeExclusivePrivate,
});
