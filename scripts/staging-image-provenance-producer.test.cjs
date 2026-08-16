'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const producer = require('./staging-image-provenance-producer.cjs');

const CANDIDATE_SHA = 'c56f12001ba65c0189da423c6f8d3db9925529f7';
const PRODUCTION_SHA = '926fff0b46e306a6ffb474c4de908d664b663669';
const NOW = Date.parse('2026-08-16T12:05:00Z');
const DOCKER = fs.realpathSync.native('/usr/bin/true');

function hash(label) { return crypto.createHash('sha256').update(label).digest('hex'); }
function digest(label) { return `sha256:${hash(label)}`; }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function writePrivate(file, bytes) {
  fs.writeFileSync(file, bytes, { flag: fs.existsSync(file) ? 'w' : 'wx', mode: 0o600 });
  fs.chmodSync(file, 0o600);
}
function bindings(roles) {
  return roles.map((role) => ({ role, artifactId: role === 'backend' || role === 'worker' ? 'app' : role }));
}
function registryAuthority(name, port) {
  const endpoint = `127.0.0.1:${port}`;
  return {
    schemaVersion: 2, scope: producer.REGISTRY_SCOPE,
    instanceIdSha256: hash(`${name}-registry-instance`),
    configSha256: hash(`${name}-registry-config`), endpoint, endpointSha256: hash(endpoint),
    networkSha256: hash(`${name}-registry-network`),
    cleanupJournalEntrySha256: hash(`${name}-registry-cleanup-journal`),
    externalReachability: false, persistentDaemonMutation: false,
  };
}
function registryLineage(authority, setName, artifactId) {
  const manifestDigest = digest(`${setName}-${artifactId}-registry-manifest`);
  return {
    authorityInstanceIdSha256: authority.instanceIdSha256,
    immutableReference: `${authority.endpoint}/neryth/${setName}/${artifactId.toLowerCase()}@${manifestDigest}`,
    manifestDigest,
  };
}
function stagingArtifact(setName, artifactId, sourceSha, authority) {
  const common = { artifactId, kind: producer.BUILT_ARTIFACT_IDS.has(artifactId) ? 'built' : 'upstream' };
  const registry = registryLineage(authority, setName, artifactId);
  const baseNames = { app: 'node:22.13.0-alpine', frontend: 'caddy:2.11.4-alpine', faultProxy: 'node:22.13.0-alpine' };
  if (producer.BUILT_ARTIFACT_IDS.has(artifactId)) return {
    ...common,
    context: { algorithm: 'neryth-canonical-context-v2', sha256: hash(`${sourceSha}-${artifactId}-context`), byteCount: 4096, fileCount: 17 },
    dockerfile: { sha256: hash(`${sourceSha}-${artifactId}-dockerfile`), byteCount: 1024 },
    baseImage: { immutableReference: `${baseNames[artifactId]}@${digest(`${artifactId}-base`)}` },
    platform: producer.STAGING_PLATFORM, registry,
    localDigest: digest(`${setName}-${artifactId}-local-config`),
  };
  return { ...common, platform: producer.STAGING_PLATFORM, registry, localDigest: digest(`${setName}-${artifactId}-local-config`) };
}
function stagingBuild(purpose, sourceSha, port) {
  const setName = purpose === 'candidate' ? 'candidate' : 'rollback-baseline';
  const authority = registryAuthority(setName, port);
  return {
    schemaVersion: 2, scope: producer.BUILD_SCOPE, purpose, sourceSha,
    platform: producer.STAGING_PLATFORM,
    createdAt: purpose === 'candidate' ? '2026-08-16T12:00:00Z' : '2026-08-16T12:00:01Z',
    registryAuthority: authority, roleBindings: bindings(producer.STAGING_ROLES),
    artifacts: producer.STAGING_ARTIFACT_IDS.map((artifactId) => stagingArtifact(setName, artifactId, sourceSha, authority)),
  };
}
function productionArtifact(artifactId) {
  const built = artifactId === 'app' || artifactId === 'frontend';
  const upstreamNames = { postgres: 'pgvector/pgvector', redis: 'redis', clamav: 'clamav/clamav' };
  const common = {
    artifactId, kind: built ? 'deployed-built' : 'deployed-upstream', platform: 'linux/amd64',
    localDigest: digest(`production-${artifactId}-local-config`),
    repoDigests: built ? [] : [`${upstreamNames[artifactId]}@${digest(`production-${artifactId}-manifest`)}`],
    inspectSha256: hash(`production-${artifactId}-inspect`),
  };
  return built ? { ...common, sourceRevision: PRODUCTION_SHA } : common;
}
function productionDeployment() {
  return {
    schemaVersion: 2, scope: producer.PRODUCTION_SCOPE, releaseId: 'production-20260815',
    sourceSha: PRODUCTION_SHA, deployedAt: '2026-08-15T12:00:00Z',
    host: { identitySha256: hash('production-host'), platform: 'linux/amd64' },
    deploymentEvidence: {
      deployedMarkerSha256: hash('production-marker'), serverHeadSha256: hash('production-head'),
      releaseImageManifestSha256: hash('production-release-image-manifest'),
      composeConfigSha256: hash('production-compose-config'),
      containerReadbackSha256: hash('production-container-readback'),
    },
    roleBindings: bindings(producer.PRODUCTION_ROLES),
    artifacts: producer.PRODUCTION_ARTIFACT_IDS.map(productionArtifact),
  };
}
function liveInspect(artifact, sourceSha) {
  const labels = producer.BUILT_ARTIFACT_IDS.has(artifact.artifactId) ? {
    'com.neryth.source-sha': sourceSha, 'com.neryth.image-artifact': artifact.artifactId,
    'com.neryth.context-sha256': artifact.context.sha256,
    'com.neryth.dockerfile-sha256': artifact.dockerfile.sha256,
    'com.neryth.base-image-digest': artifact.baseImage.immutableReference,
    'com.neryth.platform': producer.STAGING_PLATFORM,
  } : null;
  return { Id: artifact.localDigest, RepoDigests: [artifact.registry.immutableReference], Os: 'linux', Architecture: 'arm64', Config: { Labels: labels } };
}
function createSigner(directory) {
  const privateKey = path.join(directory, 'signer');
  const generated = spawnSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', privateKey]);
  assert.equal(generated.status, 0, generated.stderr?.toString());
  fs.chmodSync(privateKey, 0o600);
  const publicKey = fs.readFileSync(`${privateKey}.pub`, 'utf8').trim();
  const identities = [producer.SIGNER_IDENTITY, producer.PRODUCTION_SIGNER_IDENTITY, producer.CANDIDATE_SIGNER_IDENTITY, producer.ROLLBACK_BASELINE_SIGNER_IDENTITY];
  const allowedSigners = path.join(directory, 'allowed_signers');
  writePrivate(allowedSigners, Buffer.from(`${identities.map((identity) => `${identity} ${publicKey}`).join('\n')}\n`));
  return { privateKey, allowedSigners };
}
function sign(privateKey, namespace, bytes) {
  const result = spawnSync('/usr/bin/ssh-keygen', ['-Y', 'sign', '-f', privateKey, '-n', namespace], { input: bytes });
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
}
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-image-v2-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const signer = createSigner(directory);
  const production = productionDeployment();
  const candidate = stagingBuild('candidate', CANDIDATE_SHA, 45101);
  const baseline = stagingBuild('rollback-baseline', PRODUCTION_SHA, 45102);
  const files = {
    productionPath: path.join(directory, 'production.json'), productionSignaturePath: path.join(directory, 'production.json.sig'),
    candidatePath: path.join(directory, 'candidate.json'), candidateSignaturePath: path.join(directory, 'candidate.json.sig'),
    baselinePath: path.join(directory, 'baseline.json'), baselineSignaturePath: path.join(directory, 'baseline.json.sig'),
  };
  function publish(file, signatureFile, namespace, value) {
    const bytes = producer.canonicalBytes(value);
    writePrivate(file, bytes); writePrivate(signatureFile, sign(signer.privateKey, namespace, bytes));
  }
  const publishProduction = (value = production) => publish(files.productionPath, files.productionSignaturePath, producer.PRODUCTION_NAMESPACE, value);
  const publishCandidate = (value = candidate) => publish(files.candidatePath, files.candidateSignaturePath, producer.CANDIDATE_NAMESPACE, value);
  const publishBaseline = (value = baseline) => publish(files.baselinePath, files.baselineSignaturePath, producer.ROLLBACK_BASELINE_NAMESPACE, value);
  publishProduction(); publishCandidate(); publishBaseline();
  const inspections = new Map();
  for (const build of [candidate, baseline]) for (const artifact of build.artifacts) inspections.set(artifact.registry.immutableReference, liveInspect(artifact, build.sourceSha));
  const calls = [];
  function runner(command, args, options) {
    calls.push({ command, args: [...args], options });
    if (command === DOCKER) {
      const value = inspections.get(args[4]);
      return value ? { status: 0, stdout: `${JSON.stringify(value)}\n`, stderr: '' } : { status: 1, stdout: '', stderr: 'sensitive daemon output' };
    }
    return spawnSync(command, args, options);
  }
  const dependencies = {
    runner,
    sshKeygenPath: '/usr/bin/ssh-keygen',
    authorityOwnerUid: process.getuid(), authorityAncestorOwnerUid: null, authorityMode: 0o600,
    allowedSignersOwnerUid: process.getuid(), allowedSignersAncestorOwnerUid: null,
    allowedSignersMode: 0o600, toolOwnerUid: 0, toolAncestorOwnerUid: 0,
  };
  const options = {
    productionDeploymentPath: files.productionPath, productionDeploymentSignaturePath: files.productionSignaturePath,
    candidateBuildPath: files.candidatePath, candidateBuildSignaturePath: files.candidateSignaturePath,
    rollbackBaselineBuildPath: files.baselinePath, rollbackBaselineBuildSignaturePath: files.baselineSignaturePath,
    allowedSignersPath: signer.allowedSigners, dockerPath: DOCKER, expectedSourceSha: CANDIDATE_SHA, nowMs: NOW,
  };
  return { directory, signer, production, candidate, baseline, inspections, calls, dependencies, options, publishProduction, publishCandidate, publishBaseline };
}
function produce(item, overrides = {}) { return producer.produceImageProvenanceReceipt({ ...item.options, ...overrides }, item.dependencies); }

test('binds signed amd64 production deployment to separate candidate and rollback arm64 builds', (t) => {
  const item = fixture(t); const result = produce(item);
  assert.equal(result.receipt.schemaVersion, 2); assert.equal(result.receipt.productionDeployment.platform, 'linux/amd64');
  assert.equal(result.receipt.candidateBuild.sourceSha, CANDIDATE_SHA); assert.equal(result.receipt.rollbackBaselineBuild.sourceSha, PRODUCTION_SHA);
  assert.equal(result.receipt.candidateBuild.inspections.length, 6); assert.equal(result.receipt.rollbackBaselineBuild.inspections.length, 6);
  assert.equal(item.candidate.roleBindings.find(({ role }) => role === 'backend').artifactId, 'app');
  assert.equal(item.candidate.roleBindings.find(({ role }) => role === 'worker').artifactId, 'app');
  assert.equal(item.calls.filter(({ command }) => command === DOCKER).length, 12); assert.ok(item.calls.every(({ options }) => options.shell === false));
});

test('signs final v2 receipt and revalidates all three authorities plus both live sets', (t) => {
  const item = fixture(t); const produced = produce(item);
  const receiptPath = path.join(item.directory, 'provenance.json'); const signaturePath = path.join(item.directory, 'provenance.json.sig');
  producer.writeExclusivePrivate(receiptPath, produced.bytes);
  producer.writeExclusivePrivate(signaturePath, producer.signImageProvenanceReceipt(produced.bytes, {
    signingKeyPath: item.signer.privateKey,
    sshKeygenPath: '/usr/bin/ssh-keygen',
  }, item.dependencies));
  assert.deepEqual(producer.verifySignedImageProvenanceReceipt({ receiptPath, signaturePath, allowedSignersPath: item.signer.allowedSigners, dockerPath: DOCKER, expectedSourceSha: CANDIDATE_SHA, nowMs: NOW }, item.dependencies), {
    sourceSha: CANDIDATE_SHA,
    candidateImages: {
      backend: item.candidate.artifacts[0].localDigest,
      frontend: item.candidate.artifacts[1].localDigest,
      worker: item.candidate.artifacts[0].localDigest,
      faultProxy: item.candidate.artifacts[2].localDigest,
      postgres: item.candidate.artifacts[3].localDigest,
      redis: item.candidate.artifacts[4].localDigest,
      clamav: item.candidate.artifacts[5].localDigest,
    },
    rollbackBaselineImages: {
      backend: item.baseline.artifacts[0].localDigest,
      frontend: item.baseline.artifacts[1].localDigest,
      worker: item.baseline.artifacts[0].localDigest,
      faultProxy: item.baseline.artifacts[2].localDigest,
      postgres: item.baseline.artifacts[3].localDigest,
      redis: item.baseline.artifacts[4].localDigest,
      clamav: item.baseline.artifacts[5].localDigest,
    },
    rollbackBaselineSourceSha: PRODUCTION_SHA,
    candidateArtifactSetSha256: produced.receipt.candidateBuild.artifactSetSha256,
    rollbackBaselineArtifactSetSha256: produced.receipt.rollbackBaselineBuild.artifactSetSha256,
  });
});

test('rejects every v1 authority before Docker use', (t) => {
  const item = fixture(t); const hostile = clone(item.production); hostile.schemaVersion = 1; item.publishProduction(hostile);
  assert.throws(() => produce(item), /production deployment receipt schema is invalid/); assert.equal(item.calls.filter(({ command }) => command === DOCKER).length, 0);
});

test('rejects a correctly signed final v1 provenance receipt', (t) => {
  const item = fixture(t);
  const bytes = producer.canonicalBytes({ schemaVersion: 1, scope: producer.RECEIPT_SCOPE, sourceSha: CANDIDATE_SHA });
  const receiptPath = path.join(item.directory, 'legacy-v1.json');
  const signaturePath = path.join(item.directory, 'legacy-v1.json.sig');
  writePrivate(receiptPath, bytes);
  writePrivate(signaturePath, sign(item.signer.privateKey, producer.RECEIPT_NAMESPACE, bytes));
  assert.throws(() => producer.verifySignedImageProvenanceReceipt({
    receiptPath, signaturePath, allowedSignersPath: item.signer.allowedSigners,
    dockerPath: DOCKER, expectedSourceSha: CANDIDATE_SHA, nowMs: NOW,
  }, item.dependencies), /signed image provenance receipt schema is invalid/);
});

test('accepts measured production amd64 but rejects cross-arch staging build authorities', (t) => {
  const one = fixture(t); const candidate = clone(one.candidate); candidate.platform = 'linux/amd64'; one.publishCandidate(candidate);
  assert.throws(() => produce(one), /candidate staging build authority schema is invalid/);
  const two = fixture(t); const baseline = clone(two.baseline); baseline.artifacts[0].platform = 'linux/amd64'; two.publishBaseline(baseline);
  assert.throws(() => produce(two), /app staging artifact identity is invalid/);
});

test('requires faultProxy only in staging and forbids it in production bindings', (t) => {
  const one = fixture(t); const candidate = clone(one.candidate); candidate.roleBindings.splice(3, 1); candidate.artifacts.splice(2, 1); one.publishCandidate(candidate);
  assert.throws(() => produce(one), /candidate role binding count is invalid/);
  const two = fixture(t); const production = clone(two.production); production.roleBindings.splice(3, 0, { role: 'faultProxy', artifactId: 'faultProxy' }); two.publishProduction(production);
  assert.throws(() => produce(two), /production role binding count is invalid/);
});

test('permits shared app role binding but rejects per-role artifact substitution', (t) => {
  const one = fixture(t); assert.doesNotThrow(() => produce(one));
  const two = fixture(t); const candidate = clone(two.candidate); candidate.roleBindings[2].artifactId = 'worker'; two.publishCandidate(candidate);
  assert.throws(() => produce(two), /candidate role bindings are invalid/);
});

test('accepts empty production RepoDigests only for signed built deployment artifacts', (t) => {
  const one = fixture(t); assert.equal(one.production.artifacts[0].repoDigests.length, 0); assert.doesNotThrow(() => produce(one));
  const two = fixture(t); const production = clone(two.production); production.artifacts.find(({ artifactId }) => artifactId === 'redis').repoDigests = []; two.publishProduction(production);
  assert.throws(() => produce(two), /redis production upstream artifact schema is invalid/);
});

test('rejects missing staging RepoDigest even when local image ID matches', (t) => {
  const item = fixture(t); const artifact = item.candidate.artifacts[0]; const inspect = clone(item.inspections.get(artifact.registry.immutableReference)); inspect.RepoDigests = [];
  item.inspections.set(artifact.registry.immutableReference, inspect); assert.throws(() => produce(item), /candidate app live image identity does not match provenance/);
});

test('enforces production-baseline source equality and candidate source inequality', (t) => {
  const one = fixture(t); const baseline = clone(one.baseline); baseline.sourceSha = hash('wrong').slice(0, 40); one.publishBaseline(baseline);
  assert.throws(() => produce(one), /rollback-baseline staging build authority schema is invalid/);
  const two = fixture(t); two.publishCandidate(stagingBuild('candidate', PRODUCTION_SHA, 45101));
  assert.throws(() => produce(two, { expectedSourceSha: PRODUCTION_SHA }), /candidate source must differ from production and rollback baseline source/);
});

test('rejects mutable tags and run-local registry authority swaps', (t) => {
  const one = fixture(t); const candidate = clone(one.candidate); candidate.artifacts[0].registry.immutableReference = '127.0.0.1:45101/neryth/candidate/app:latest'; one.publishCandidate(candidate);
  assert.throws(() => produce(one), /app run-local registry lineage is invalid/);
  const two = fixture(t); const swapped = clone(two.candidate); swapped.registryAuthority.instanceIdSha256 = hash('attacker-registry'); two.publishCandidate(swapped);
  assert.throws(() => produce(two), /app run-local registry lineage is invalid/);
});

test('rejects externally reachable registry or persistent daemon trust mutation', (t) => {
  for (const field of ['externalReachability', 'persistentDaemonMutation']) {
    const item = fixture(t); const candidate = clone(item.candidate); candidate.registryAuthority[field] = true; item.publishCandidate(candidate);
    assert.throws(() => produce(item), /run-local registry authority is invalid/);
  }
});

test('rejects a registry cleanup binding aliased to another authority claim', (t) => {
  const item = fixture(t); const candidate = clone(item.candidate);
  candidate.registryAuthority.cleanupJournalEntrySha256 = candidate.registryAuthority.configSha256;
  item.publishCandidate(candidate);
  assert.throws(() => produce(item), /registry authority evidence must be pairwise distinct/);
});

test('rejects live registry reference, platform, artifact label and source label drift', (t) => {
  const mutations = [
    (inspect) => { inspect.RepoDigests = [`127.0.0.1:45101/attacker@${digest('attacker')}`]; },
    (inspect) => { inspect.Architecture = 'amd64'; },
    (inspect) => { inspect.Config.Labels['com.neryth.image-artifact'] = 'worker'; },
    (inspect) => { inspect.Config.Labels['com.neryth.source-sha'] = PRODUCTION_SHA; },
  ];
  for (const mutate of mutations) {
    const item = fixture(t); const artifact = item.candidate.artifacts[0]; const inspect = clone(item.inspections.get(artifact.registry.immutableReference)); mutate(inspect);
    item.inspections.set(artifact.registry.immutableReference, inspect);
    assert.throws(() => produce(item), /candidate app live (image identity|build labels) do(?:es)? not match provenance/);
  }
});

test('does not disclose subprocess stderr and never invokes a shell', (t) => {
  const item = fixture(t); item.inspections.clear();
  assert.throws(() => produce(item), (error) => { assert.equal(error.message, 'candidate app live Docker inspection failed'); assert.doesNotMatch(error.message, /sensitive daemon output/); return true; });
  assert.ok(item.calls.every(({ options }) => options.shell === false));
});
