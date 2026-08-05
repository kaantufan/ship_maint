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
    metrics: { p95Ms: 210, failureRate: 0.001, httpFailureRate: 0.001, responses429: 0, droppedIterations: 0 },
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
      backend: { memoryUsedPercent: 35 },
      worker: { memoryUsedPercent: 28 },
      frontend: { memoryUsedPercent: 8 },
    },
  }));
}

test('manifest locks exact target, image, public/readiness workload, and hostile probes', () => {
  assert.equal(validateManifest(manifest(), sha).workload.virtualUsers, 100);
  assert.throws(() => validateManifest({ ...manifest(), workload: { ...manifest().workload, virtualUsers: 99 } }, sha), /workload is not immutable/);
  assert.throws(() => validateManifest({ ...manifest(), images: { ...images, worker: 'latest' } }, sha), /worker image ID/);
  assert.throws(() => validateManifest({ ...manifest(), target: { ...manifest().target, origin: 'http://app.neryth.com' } }, sha), /HTTPS origin/);
  assert.throws(() => validateManifest({ ...manifest(), target: { ...manifest().target, deployUser: 'kaan' } }, sha), /deploy user/);
});

test('load result independently enforces 30 minutes, p95, error, 429, drop, tenant, facility, and RBAC gates', () => {
  validateLoadResult(loadResult(), manifest());
  assert.throws(() => validateLoadResult({ ...loadResult(), metrics: { ...loadResult().metrics, p95Ms: 400 } }, manifest()), /below 400/);
  assert.throws(() => validateLoadResult({ ...loadResult(), metrics: { ...loadResult().metrics, responses429: 1 } }, manifest()), /zero 429/);
  assert.throws(() => validateLoadResult({ ...loadResult(), hostile: { ...loadResult().hostile, facilityFailures: 1 } }, manifest()), /facility-isolation/);
  assert.throws(() => validateLoadResult({ ...loadResult(), schedule: { ...loadResult().schedule, observedRunDurationMs: 1799999 } }, manifest()), /at least 30 minutes/);
});

test('resource evidence spans the soak and retains CPU, memory, disk, and container headroom', () => {
  const summary = validateResourceSamples(resourceSamples(), manifest());
  assert.equal(summary.samples, 118);
  assert.ok(summary.observedSpanSeconds >= 1780);
  const hot = resourceSamples();
  hot[50].host.load1PerCore = 0.85;
  assert.throws(() => validateResourceSamples(hot, manifest()), /15% CPU headroom/);
  assert.throws(() => validateResourceSamples(resourceSamples().slice(1), manifest()), /at least 118/);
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
  finalize(manifestPath, loadPath, resourcesPath, receiptPath, sha);
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  assert.equal(receipt.result, 'PASS');
  assert.equal(receipt.expectedSha, sha);
  const serialized = JSON.stringify(receipt);
  assert.doesNotMatch(serialized, /header\.tenant|foreign-tenant-work-order/);
  assert.throws(() => finalize(manifestPath, loadPath, resourcesPath, receiptPath, sha), /EEXIST/);
});
