const assert = require('node:assert/strict');
const { chmodSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { finalize, validateLoadResult, validateManifest, validateResourceSamples } = require('./server-switch-candidate-contract.cjs');

const sha = 'a'.repeat(40);
const images = {
  backend: `sha256:${'b'.repeat(64)}`,
  frontend: `sha256:${'c'.repeat(64)}`,
  worker: `sha256:${'d'.repeat(64)}`,
};

function manifest() {
  return {
    schemaVersion: 1,
    profile: 'server-switch-candidate-100vu',
    expectedSha: sha,
    target: {
      origin: 'https://app.neryth.com',
      hostname: 'app.neryth.com',
      ip: '203.0.113.44',
      sshAlias: 'neryth-candidate',
      deployUser: 'nerythdeploy',
      repoPath: '/home/nerythdeploy/neryth',
      stateDir: '/home/nerythdeploy/.local/state/neryth',
      knownHostsFile: '/private/evidence/neryth-candidate-known-hosts',
      hostKeyFingerprint: `SHA256:${'A'.repeat(43)}`,
    },
    images,
    workload: {
      virtualUsers: 100,
      soakDurationSeconds: 1800,
      staticPaths: ['/', '/login'],
      apiHealthVirtualUser: 0,
      apiHealthEveryIterations: 10,
    },
    hostile: {
      tenant: { accessToken: 'header.tenant.signature', foreignWorkOrderId: 'foreign-tenant-work-order' },
      facility: { accessToken: 'header.facility.signature', foreignWorkOrderId: 'foreign-facility-work-order' },
      rbac: { viewerAccessToken: 'header.viewer.signature' },
    },
    evidence: {
      fixtureAttestationSha256: '1'.repeat(64),
      fixtureStateDigest: '2'.repeat(64),
      fixtureRunNonce: '3'.repeat(32),
      originApplyReceiptSha256: '4'.repeat(64),
      originOriginalConfigSha256: '5'.repeat(64),
      originOverrideConfigSha256: '6'.repeat(64),
      ownerIpv4: '198.51.100.23',
    },
  };
}

function loadResult() {
  return {
    schemaVersion: 1,
    profile: 'server-switch-candidate-100vu',
    expectedSha: sha,
    target: manifest().target,
    images,
    schedule: { vus: 100, soakDurationSeconds: 1800, observedRunDurationMs: 1830000, hostOverride: true },
    metrics: { iterations: 120000, p95Ms: 210, failureRate: 0.001, httpFailureRate: 0.001, responses429: 0, droppedIterations: 0 },
    hostile: { tenantAttempts: 1, tenantFailures: 0, facilityAttempts: 1, facilityFailures: 0, rbacAttempts: 1, rbacFailures: 0 },
  };
}

function resourceSamples() {
  const start = Date.parse('2026-08-05T00:00:00Z');
  return Array.from({ length: 118 }, (_, index) => ({
    schemaVersion: 1,
    kind: 'server-switch-candidate-resource-sample',
    releaseSha: sha,
    observedAt: new Date(start + index * 16000).toISOString(),
    images: { worker: images.worker, backend: images.backend, frontend: images.frontend },
    host: { load1PerCore: 0.42, memoryUsedPercent: 61, diskUsedPercent: 47 },
    containers: {
      backend: { memoryUsedPercent: 35, running: true, healthy: true, restartCount: 0 },
      worker: { memoryUsedPercent: 28, running: true, healthy: true, restartCount: 0 },
      frontend: { memoryUsedPercent: 8, running: true, healthy: true, restartCount: 0 },
    },
    dependencies: { dbHealthy: true, redisHealthy: true, clamavHealthy: true },
  }));
}

test('manifest locks exact target, image, public/readiness workload, and hostile probes', () => {
  assert.equal(validateManifest(manifest(), sha).workload.virtualUsers, 100);
  assert.throws(() => validateManifest({ ...manifest(), workload: { ...manifest().workload, virtualUsers: 99 } }, sha), /workload is not immutable/);
  assert.throws(() => validateManifest({ ...manifest(), images: { ...images, worker: 'latest' } }, sha), /worker image ID/);
  assert.throws(() => validateManifest({ ...manifest(), target: { ...manifest().target, origin: 'http://app.neryth.com' } }, sha), /HTTPS origin/);
  assert.throws(() => validateManifest({ ...manifest(), target: { ...manifest().target, origin: 'https://evil.example', hostname: 'evil.example' } }, sha), /canonical app origin/);
  assert.throws(() => validateManifest({ ...manifest(), target: { ...manifest().target, ip: '2001:db8::44' } }, sha), /IPv4/);
  assert.throws(() => validateManifest({ ...manifest(), evidence: { ...manifest().evidence, fixtureStateDigest: 'bad' } }, sha), /fixture evidence/);
  assert.throws(() => validateManifest({ ...manifest(), target: { ...manifest().target, deployUser: 'kaan' } }, sha), /deploy user/);
});

test('load result independently enforces 30 minutes, p95, error, 429, drop, tenant, facility, and RBAC gates', () => {
  validateLoadResult(loadResult(), manifest());
  assert.throws(() => validateLoadResult({ ...loadResult(), metrics: { ...loadResult().metrics, p95Ms: 400 } }, manifest()), /below 400/);
  assert.throws(() => validateLoadResult({ ...loadResult(), metrics: { ...loadResult().metrics, responses429: 1 } }, manifest()), /zero 429/);
  assert.throws(() => validateLoadResult({ ...loadResult(), hostile: { ...loadResult().hostile, facilityFailures: 1 } }, manifest()), /facility-isolation/);
  assert.throws(() => validateLoadResult({ ...loadResult(), schedule: { ...loadResult().schedule, observedRunDurationMs: 1799999 } }, manifest()), /at least 30 minutes/);
  assert.throws(() => validateLoadResult({ ...loadResult(), metrics: { ...loadResult().metrics, iterations: 99 } }, manifest()), /at least one soak iteration per virtual user/);
  assert.throws(() => validateLoadResult({ ...loadResult(), metrics: { ...loadResult().metrics, p95Ms: undefined } }, manifest()), /p95/);
});

test('resource evidence spans the soak and retains CPU, memory, disk, and container headroom', () => {
  const summary = validateResourceSamples(resourceSamples(), manifest());
  assert.equal(summary.samples, 118);
  assert.ok(summary.observedSpanSeconds >= 1780);
  const hot = resourceSamples();
  hot[50].host.load1PerCore = 0.85;
  assert.throws(() => validateResourceSamples(hot, manifest()), /15% CPU headroom/);
  assert.throws(() => validateResourceSamples(resourceSamples().slice(1), manifest()), /at least 118/);
  const duplicate = resourceSamples();
  duplicate[10].observedAt = duplicate[9].observedAt;
  assert.throws(() => validateResourceSamples(duplicate, manifest()), /strictly monotonic/);
  const gap = resourceSamples();
  gap[60].observedAt = new Date(Date.parse(gap[59].observedAt) + 31000).toISOString();
  assert.throws(() => validateResourceSamples(gap, manifest()), /sample gap/);
  const restarted = resourceSamples();
  restarted[40].containers.backend.restartCount = 1;
  assert.throws(() => validateResourceSamples(restarted, manifest()), /restart/);
});

test('final receipt is immutable, SHA-bound, and excludes identities, tokens, and resource detail', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'neryth-candidate-contract-'));
  chmodSync(dir, 0o700);
  const manifestPath = path.join(dir, 'manifest.json');
  const loadPath = path.join(dir, 'load.json');
  const resourcesPath = path.join(dir, 'resources.jsonl');
  const receiptPath = path.join(dir, 'receipt.json');
  writeFileSync(manifestPath, JSON.stringify(manifest()), { mode: 0o600 });
  writeFileSync(loadPath, JSON.stringify(loadResult()), { mode: 0o600 });
  writeFileSync(resourcesPath, resourceSamples().map(JSON.stringify).join('\n') + '\n', { mode: 0o600 });
  const fixtureReceiptPath = path.join(dir, 'fixture-cleanup.json');
  const originReceiptPath = path.join(dir, 'origin-restore.json');
  writeFileSync(fixtureReceiptPath, JSON.stringify({
    schemaVersion: 1, kind: 'server-switch-candidate-fixture-cleanup', expectedSha: sha,
    result: 'CLEAN', runNonce: manifest().evidence.fixtureRunNonce,
    stateDigest: manifest().evidence.fixtureStateDigest,
    attestationSha256: manifest().evidence.fixtureAttestationSha256,
    zeros: { companies: 0, users: 0, facilities: 0, assignments: 0, workOrders: 0, refreshTokens: 0 },
    tokenDenied: true, cacheInvalidationPublished: true, tokenArtifactRemoved: true,
  }) + '\n', { mode: 0o600 });
  writeFileSync(originReceiptPath, JSON.stringify({
    schemaVersion: 1, kind: 'server-switch-origin-exception-restore', expectedSha: sha,
    result: 'RESTORED', targetIp: manifest().target.ip, ownerIpv4: manifest().evidence.ownerIpv4,
    restoreSourceIp: manifest().evidence.ownerIpv4,
    applyReceiptSha256: manifest().evidence.originApplyReceiptSha256,
    originalConfigSha256: manifest().evidence.originOriginalConfigSha256,
    overrideConfigSha256: manifest().evidence.originOverrideConfigSha256,
    directTlsVerified: true, directOriginAborted: true, publicDnsStillSource: true,
    cloudflareReadbackSha256: '7'.repeat(64),
  }) + '\n', { mode: 0o600 });
  finalize(manifestPath, loadPath, resourcesPath, fixtureReceiptPath, originReceiptPath, receiptPath, sha);
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  assert.equal(receipt.result, 'PASS');
  assert.equal(receipt.expectedSha, sha);
  assert.equal(receipt.evidence.fixtureRunNonce, manifest().evidence.fixtureRunNonce);
  assert.equal(receipt.evidence.fixtureCleanupReceiptSha256.length, 64);
  assert.equal(receipt.evidence.originRestoreReceiptSha256.length, 64);
  const serialized = JSON.stringify(receipt);
  assert.doesNotMatch(serialized, /header\.tenant|foreign-tenant-work-order/);
  assert.throws(() => finalize(manifestPath, loadPath, resourcesPath, fixtureReceiptPath, originReceiptPath, receiptPath, sha), /EEXIST/);
});
