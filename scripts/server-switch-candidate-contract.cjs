#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const PROFILE = 'server-switch-candidate-100vu';
const IMAGE_RE = /^sha256:[0-9a-f]{64}$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const NONCE_RE = /^[0-9a-f]{32}$/;
const HOST_KEY_RE = /^SHA256:[A-Za-z0-9+/]{43}$/;
const JWT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function validateManifest(manifest, expectedSha) {
  invariant(manifest && manifest.schemaVersion === 1, 'candidate manifest schemaVersion must be 1');
  invariant(manifest.profile === PROFILE, `candidate profile must be ${PROFILE}`);
  invariant(SHA_RE.test(expectedSha), 'expected SHA must be lowercase 40-hex');
  invariant(manifest.expectedSha === expectedSha, 'candidate manifest SHA mismatch');
  invariant(manifest.target && typeof manifest.target === 'object', 'candidate target is missing');
  const origin = new URL(manifest.target.origin);
  invariant(origin.protocol === 'https:' && origin.pathname === '/' && !origin.search && !origin.hash,
    'candidate target origin must be a credential-free HTTPS origin');
  invariant(origin.username === '' && origin.password === '', 'candidate target origin must not contain credentials');
  invariant(origin.hostname === manifest.target.hostname, 'candidate target hostname must match its origin');
  invariant(origin.href === 'https://app.neryth.com/' && manifest.target.hostname === 'app.neryth.com',
    'candidate target must use the canonical app origin');
  invariant(net.isIPv4(manifest.target.ip), 'candidate target must use a pinned IPv4 address');
  invariant(/^[A-Za-z0-9._-]+$/.test(manifest.target.sshAlias || ''), 'candidate SSH alias is invalid');
  invariant(manifest.target.deployUser === 'nerythdeploy', 'candidate deploy user is not canonical');
  invariant(manifest.target.repoPath === '/home/nerythdeploy/neryth', 'candidate repository path is not canonical');
  invariant(manifest.target.stateDir === '/home/nerythdeploy/.local/state/neryth', 'candidate state path is not canonical');
  invariant(path.isAbsolute(manifest.target.knownHostsFile || ''), 'candidate known-hosts file must be absolute');
  invariant(HOST_KEY_RE.test(manifest.target.hostKeyFingerprint || ''), 'candidate host-key fingerprint is invalid');

  invariant(manifest.images && Object.keys(manifest.images).sort().join(',') === 'backend,frontend,worker',
    'candidate image set must contain exactly backend, frontend, and worker');
  for (const service of ['backend', 'worker', 'frontend']) {
    invariant(IMAGE_RE.test(manifest.images[service]), `candidate ${service} image ID is invalid`);
  }

  invariant(JSON.stringify(manifest.workload) === JSON.stringify({
    virtualUsers: 100,
    soakDurationSeconds: 1800,
    staticPaths: ['/', '/login'],
    apiHealthVirtualUser: 0,
    apiHealthEveryIterations: 10,
  }), 'candidate public/readiness workload is not immutable');

  const hostile = manifest.hostile;
  invariant(hostile && typeof hostile === 'object', 'candidate hostile probes are missing');
  invariant(JWT_RE.test(hostile.tenant?.accessToken || '') && typeof hostile.tenant.foreignWorkOrderId === 'string'
    && hostile.tenant.foreignWorkOrderId.length > 0, 'candidate tenant probe is incomplete');
  invariant(JWT_RE.test(hostile.facility?.accessToken || '') && typeof hostile.facility.foreignWorkOrderId === 'string'
    && hostile.facility.foreignWorkOrderId.length > 0, 'candidate facility probe is incomplete');
  invariant(JWT_RE.test(hostile.rbac?.viewerAccessToken || ''), 'candidate RBAC probe is incomplete');
  const evidence = manifest.evidence;
  invariant(evidence && HEX64_RE.test(evidence.fixtureAttestationSha256 || '')
    && HEX64_RE.test(evidence.fixtureStateDigest || '') && NONCE_RE.test(evidence.fixtureRunNonce || ''),
  'candidate fixture evidence is incomplete');
  invariant(HEX64_RE.test(evidence.originApplyReceiptSha256 || '')
    && HEX64_RE.test(evidence.originOriginalConfigSha256 || '')
    && HEX64_RE.test(evidence.originOverrideConfigSha256 || '')
    && net.isIPv4(evidence.ownerIpv4) && !isUnsafeOwnerIpv4(evidence.ownerIpv4),
  'candidate origin evidence is incomplete');
  return manifest;
}

function isUnsafeOwnerIpv4(ip) {
  const octets = ip.split('.').map(Number);
  return octets[0] === 0 || octets[0] === 10 || octets[0] === 127
    || (octets[0] === 169 && octets[1] === 254)
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 192 && octets[1] === 168)
    || octets[0] >= 224;
}

function validateLoadResult(result, manifest) {
  invariant(result?.schemaVersion === 1 && result.profile === PROFILE, 'candidate load result contract is invalid');
  invariant(result.expectedSha === manifest.expectedSha, 'candidate load result SHA mismatch');
  invariant(result.target?.origin === manifest.target.origin && result.target.hostname === manifest.target.hostname
    && result.target.ip === manifest.target.ip, 'candidate load target mismatch');
  invariant(['backend', 'worker', 'frontend'].every((service) => result.images?.[service] === manifest.images[service]),
    'candidate image result mismatch');
  invariant(result.schedule?.vus === 100 && result.schedule?.soakDurationSeconds === 1800,
    'candidate load schedule must be exactly 100 VU for 1800 seconds');
  invariant(result.schedule.observedRunDurationMs >= 1800000,
    'candidate load did not run for at least 30 minutes');
  invariant(Number.isFinite(result.metrics?.iterations) && result.metrics.iterations >= 100,
    'candidate load needs at least one soak iteration per virtual user');
  invariant(Number.isFinite(result.metrics?.p95Ms) && result.metrics.p95Ms >= 0 && result.metrics.p95Ms < 400,
    'candidate p95 must be present and below 400 ms');
  invariant(result.metrics?.failureRate < 0.005, 'candidate failure rate must be below 0.5%');
  invariant(result.metrics?.httpFailureRate < 0.005, 'candidate HTTP failure rate must be below 0.5%');
  invariant(result.metrics?.responses429 === 0, 'candidate load must have zero 429 responses');
  invariant(result.metrics?.droppedIterations === 0, 'candidate load must have zero dropped iterations');
  invariant(result.hostile?.tenantAttempts === 1 && result.hostile?.tenantFailures === 0,
    'candidate tenant-isolation probe failed');
  invariant(result.hostile?.facilityAttempts === 1 && result.hostile?.facilityFailures === 0,
    'candidate facility-isolation probe failed');
  invariant(result.hostile?.rbacAttempts === 1 && result.hostile?.rbacFailures === 0,
    'candidate RBAC probe failed');
}

function validateResourceSamples(samples, manifest) {
  invariant(samples.length >= 118, 'candidate resource evidence needs at least 118 samples');
  const times = [];
  let maxLoad = 0;
  let maxMemory = 0;
  let maxDisk = 0;
  let maxContainerMemory = 0;
  for (const sample of samples) {
    invariant(sample?.schemaVersion === 1 && sample.kind === 'server-switch-candidate-resource-sample',
      'candidate resource sample contract is invalid');
    invariant(sample.releaseSha === manifest.expectedSha, 'candidate resource sample SHA mismatch');
    invariant(['backend', 'worker', 'frontend'].every((service) => sample.images?.[service] === manifest.images[service]),
      'candidate resource sample image mismatch');
    const epoch = Date.parse(sample.observedAt);
    invariant(Number.isFinite(epoch), 'candidate resource timestamp is invalid');
    if (times.length > 0) {
      const gap = epoch - times[times.length - 1];
      invariant(gap > 0, 'candidate resource timestamps must be strictly monotonic');
      invariant(gap <= 30000, 'candidate resource sample gap exceeds 30 seconds');
    }
    times.push(epoch);
    for (const [name, value] of Object.entries({
      load1PerCore: sample.host?.load1PerCore,
      memoryUsedPercent: sample.host?.memoryUsedPercent,
      diskUsedPercent: sample.host?.diskUsedPercent,
    })) invariant(Number.isFinite(value) && value >= 0, `candidate resource ${name} is invalid`);
    maxLoad = Math.max(maxLoad, sample.host.load1PerCore);
    maxMemory = Math.max(maxMemory, sample.host.memoryUsedPercent);
    maxDisk = Math.max(maxDisk, sample.host.diskUsedPercent);
    invariant(sample.containers && Object.keys(sample.containers).sort().join(',') === 'backend,frontend,worker',
      'candidate resource container set is incomplete');
    for (const service of ['backend', 'worker', 'frontend']) {
      const container = sample.containers[service];
      const memory = container?.memoryUsedPercent;
      invariant(Number.isFinite(memory) && memory >= 0, `candidate ${service} memory sample is invalid`);
      invariant(container.running === true && container.healthy === true,
        `candidate ${service} health sample is not green`);
      invariant(container.restartCount === 0, `candidate ${service} restart count is non-zero`);
      maxContainerMemory = Math.max(maxContainerMemory, memory);
    }
    invariant(sample.dependencies?.dbHealthy === true && sample.dependencies?.redisHealthy === true
      && sample.dependencies?.clamavHealthy === true, 'candidate dependency health sample is not green');
  }
  invariant(times[times.length - 1] - times[0] >= 1780000,
    'candidate resource evidence does not span the 30-minute soak');
  invariant(maxLoad < 0.85, 'candidate host load has less than 15% CPU headroom');
  invariant(maxMemory < 85, 'candidate host memory has less than 15% headroom');
  invariant(maxDisk < 80, 'candidate host disk has less than 20% headroom');
  invariant(maxContainerMemory < 80, 'candidate container memory has less than 20% headroom');
  return {
    samples: samples.length,
    observedSpanSeconds: Math.floor((times[times.length - 1] - times[0]) / 1000),
    maxLoad1PerCore: maxLoad,
    maxMemoryUsedPercent: maxMemory,
    maxDiskUsedPercent: maxDisk,
    maxContainerMemoryUsedPercent: maxContainerMemory,
  };
}

function readEvidence(file, label) {
  const stat = fs.lstatSync(file);
  invariant(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, `${label} must be a regular single-link file`);
  invariant((stat.mode & 0o077) === 0, `${label} must be owner-only`);
  return readJson(file);
}

function validateFixtureCleanup(value, manifest) {
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-candidate-fixture-cleanup'
    && value.expectedSha === manifest.expectedSha && value.result === 'CLEAN', 'fixture cleanup receipt is invalid');
  invariant(value.runNonce === manifest.evidence.fixtureRunNonce
    && value.stateDigest === manifest.evidence.fixtureStateDigest
    && value.attestationSha256 === manifest.evidence.fixtureAttestationSha256,
  'fixture cleanup receipt evidence mismatch');
  invariant(['companies', 'users', 'facilities', 'assignments', 'workOrders', 'refreshTokens']
    .every((key) => value.zeros?.[key] === 0), 'fixture cleanup receipt lacks tenant zero proof');
  invariant(value.tokenDenied === true && value.cacheInvalidationPublished === true
    && value.tokenArtifactRemoved === true,
    'fixture cleanup receipt lacks token denial proof');
}

function validateOriginRestore(value, manifest) {
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-origin-exception-restore'
    && value.expectedSha === manifest.expectedSha && value.result === 'RESTORED', 'origin restore receipt is invalid');
  invariant(value.targetIp === manifest.target.ip && value.ownerIpv4 === manifest.evidence.ownerIpv4
    && value.applyReceiptSha256 === manifest.evidence.originApplyReceiptSha256
    && value.originalConfigSha256 === manifest.evidence.originOriginalConfigSha256
    && value.overrideConfigSha256 === manifest.evidence.originOverrideConfigSha256,
  'origin restore receipt evidence mismatch');
  invariant(value.directTlsVerified === true && value.directOriginAborted === true
    && value.publicDnsStillSource === true && HEX64_RE.test(value.cloudflareReadbackSha256 || '')
    && net.isIP(value.restoreSourceIp) !== 0,
  'origin restore receipt lacks direct-origin abort proof');
}

function finalize(manifestPath, loadPath, resourcesPath, fixtureReceiptPath, originReceiptPath, receiptPath, expectedSha) {
  const manifest = validateManifest(readJson(manifestPath), expectedSha);
  const load = readJson(loadPath);
  validateLoadResult(load, manifest);
  const resourceLines = fs.readFileSync(resourcesPath, 'utf8').trim().split(/\r?\n/).filter(Boolean);
  const resources = validateResourceSamples(resourceLines.map((line) => JSON.parse(line)), manifest);
  const fixtureCleanup = readEvidence(fixtureReceiptPath, 'fixture cleanup receipt');
  const originRestore = readEvidence(originReceiptPath, 'origin restore receipt');
  validateFixtureCleanup(fixtureCleanup, manifest);
  validateOriginRestore(originRestore, manifest);
  const receipt = {
    schemaVersion: 1,
    kind: 'server-switch-candidate-gate',
    profile: PROFILE,
    result: 'PASS',
    expectedSha,
    createdAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    target: manifest.target,
    images: manifest.images,
    workload: manifest.workload,
    schedule: load.schedule,
    metrics: load.metrics,
    hostile: load.hostile,
    resources,
    evidence: {
      fixtureAttestationSha256: manifest.evidence.fixtureAttestationSha256,
      fixtureStateDigest: manifest.evidence.fixtureStateDigest,
      fixtureRunNonce: manifest.evidence.fixtureRunNonce,
      fixtureCleanupReceiptSha256: sha256File(fixtureReceiptPath),
      originApplyReceiptSha256: manifest.evidence.originApplyReceiptSha256,
      originOriginalConfigSha256: manifest.evidence.originOriginalConfigSha256,
      originOverrideConfigSha256: manifest.evidence.originOverrideConfigSha256,
      originRestoreReceiptSha256: sha256File(originReceiptPath),
      ownerIpv4: manifest.evidence.ownerIpv4,
    },
    inputs: {
      manifestSha256: sha256File(manifestPath),
      loadResultSha256: sha256File(loadPath),
      resourceEvidenceSha256: sha256File(resourcesPath),
    },
  };
  fs.writeFileSync(receiptPath, `${JSON.stringify(receipt)}\n`, { mode: 0o600, flag: 'wx' });
}

function main(argv) {
  const [command, ...args] = argv;
  if (command === 'validate-manifest' && args.length === 2) {
    validateManifest(readJson(path.resolve(args[0])), args[1]);
    process.stdout.write('CANDIDATE_MANIFEST result=PASS\n');
    return;
  }
  if (command === 'finalize' && args.length === 7) {
    finalize(...args.map((item, index) => index < 6 ? path.resolve(item) : item));
    process.stdout.write('CANDIDATE_RECEIPT result=PASS\n');
    return;
  }
  throw new Error('Usage: server-switch-candidate-contract.cjs validate-manifest <manifest> <sha> | finalize <manifest> <load> <resources> <fixture-cleanup> <origin-restore> <receipt> <sha>');
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`ERROR: ${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { PROFILE, finalize, validateLoadResult, validateManifest, validateResourceSamples };
