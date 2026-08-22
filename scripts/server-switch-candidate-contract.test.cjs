const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { chmodSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const runtimeProducer = require('./produce-admin-control-plane-runtime-acceptance.cjs');

const { COMMISSION_ARTIFACTS, finalize, validateCommissionBundle, validateLoadResult,
  validateManifest, validateRequest, validateOwnerIpSamples, validateResourceSamples,
  validateRuntimeBundle } = require('./server-switch-candidate-contract.cjs');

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
      sourceIp: '192.0.2.10',
      sshAlias: 'neryth-candidate',
      deployUser: 'nerythdeploy',
      repoPath: `/srv/neryth-rehearsals/${sha}/source`,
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
      tenant: { accessToken: 'header.tenant.signature', technicianAccessToken: 'header.technician.signature',
        deleteAuthorizedAccessToken: 'header.admin.signature',
        authorizedFacilityId: '11111111-1111-4111-8111-111111111111', foreignWorkOrderId: 'foreign-tenant-work-order' },
      facility: { accessToken: 'header.facility.signature', foreignWorkOrderId: 'foreign-facility-work-order' },
      rbac: { viewerAccessToken: 'header.viewer.signature' },
    },
    evidence: {
      fixtureAttestationSha256: '1'.repeat(64),
      fixtureObservationSha256: '8'.repeat(64), fixtureObservedAt: '2026-08-21T10:00:00Z',
      fixtureStateDigest: '2'.repeat(64),
      fixtureRunNonce: '3'.repeat(32),
      requestSha256: '7'.repeat(64),
      originApplyReceiptSha256: '4'.repeat(64),
      originActiveObservationSha256: '9'.repeat(64), originActiveObservedAt: '2026-08-21T10:00:01Z',
      originOriginalConfigSha256: '5'.repeat(64),
      originOverrideConfigSha256: '6'.repeat(64),
      originAuthority: { sourceTree: 'a'.repeat(40), installReceiptSha256: 'b'.repeat(64),
        commissionId: 'c'.repeat(64), commissionReceiptSha256: 'd'.repeat(64) },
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
    hostile: { tenantAttempts: 1, tenantFailures: 0, tenantDeleteAttempts: 1, tenantDeleteFailures: 0,
      authorizedTenantDeleteAttempts: 1, authorizedTenantDeleteFailures: 0,
      facilityAttempts: 1, facilityFailures: 0, rbacAttempts: 1, rbacFailures: 0 },
    evidence: { requestSha256: manifest().evidence.requestSha256,
      fixtureRunNonce: manifest().evidence.fixtureRunNonce,
      fixtureStateDigest: manifest().evidence.fixtureStateDigest },
  };
}

function request() {
  const value = manifest();
  return { schemaVersion: value.schemaVersion, profile: value.profile, expectedSha: value.expectedSha,
    target: value.target, images: value.images, workload: value.workload,
    fixtureRunNonce: value.evidence.fixtureRunNonce, ownerIpv4: value.evidence.ownerIpv4 };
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
      backend: { imageId: images.backend, sourceRevision: sha,
        memoryUsedPercent: 35, running: true, healthy: true, restartCount: 0 },
      worker: { imageId: images.worker, sourceRevision: sha,
        memoryUsedPercent: 28, running: true, healthy: true, restartCount: 0 },
      frontend: { imageId: images.frontend, sourceRevision: sha,
        memoryUsedPercent: 8, running: true, healthy: true, restartCount: 0 },
    },
    dependencies: {
      db: { imageId: `sha256:${'e'.repeat(64)}`, running: true, healthy: true, restartCount: 0 },
      redis: { imageId: `sha256:${'f'.repeat(64)}`, running: true, healthy: true, restartCount: 0 },
      clamav: { imageId: `sha256:${'0'.repeat(64)}`, running: true, healthy: true, restartCount: 0 },
    },
  }));
}

function ownerIpSamples() {
  const start = Date.parse('2026-08-05T00:00:00Z');
  return Array.from({ length: 118 }, (_, index) => ({
    schemaVersion: 1, kind: 'server-switch-candidate-owner-ip-observation', releaseSha: sha,
    runNonce: manifest().evidence.fixtureRunNonce, requestSha256: manifest().evidence.requestSha256,
    observedAt: new Date(start + index * 16000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    observedIpv4: manifest().evidence.ownerIpv4,
  }));
}

function commissionBundle(dir) {
  const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
  const installedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const install = { schemaVersion: 1, kind: 'neryth-runtime-acceptance-install', releaseSha: sha,
    sourceRoot: `/srv/neryth-rehearsals/${sha}/source`, sourceTree: 'b'.repeat(40), installedAt,
    files: {
      producer: { path: '/usr/local/libexec/neryth-gate/produce-admin-control-plane-runtime-acceptance.cjs',
        sha256: '1'.repeat(64), bytes: 100 },
      observer: { path: '/usr/local/libexec/neryth-gate/neryth-admin-runtime-observer.cjs',
        sha256: '1'.repeat(64), bytes: 100 },
      sampler: { path: '/usr/local/libexec/neryth-gate/sample-server-switch-candidate-resources.sh',
        sha256: '2'.repeat(64), bytes: 200 },
    } };
  const installBytes = Buffer.from(`${JSON.stringify(install)}\n`);
  const commissionTrustBytes = Buffer.from('neryth-runtime-authority-commission-v1 ssh-ed25519 Q0NDQw==\n');
  const required = COMMISSION_ARTIFACTS.map(([kind, artifactPath, mode], index) => ({
    kind, path: artifactPath, sha256: (index + 1).toString(16).padStart(64, '0'), bytes: 100 + index, mode,
  }));
  Object.assign(required.find((item) => item.kind === 'commission-trust'),
    { sha256: hash(commissionTrustBytes), bytes: commissionTrustBytes.length });
  const fixtureContract = required.find((item) => item.kind === 'fixtureContract');
  const fixtureContractBytes = readFileSync(path.join(__dirname, 'server-switch-candidate-fixture-contract.cjs'));
  Object.assign(fixtureContract, { sha256: hash(fixtureContractBytes), bytes: fixtureContractBytes.length });
  const filler = Array.from({ length: 32 - required.length }, (_, index) => ({
    kind: `extra-${index}`, path: `/etc/neryth/extra-${index}`,
    sha256: (index + 20).toString(16).padStart(64, '0'), bytes: 300 + index, mode: 0o600,
  }));
  const artifacts = [...required, ...filler];
  const installReceiptSha256 = hash(installBytes);
  const moveAuthority = { platform: 'linux', path: '/usr/bin/mv', realPath: '/usr/bin/mv',
    sha256: 'e'.repeat(64), bytes: 1024, mode: 0o755, uid: 0, gid: 0,
    dev: '1', ino: '2', nlink: 1, noReplaceMechanism: 'gnu-mv-n-renameat2-noreplace',
    noReplaceProbe: 'PASS_DESTINATION_INSERTION_RACE' };
  const plan = { schemaVersion: 1, kind: 'neryth-runtime-authority-commission-plan', releaseSha: sha,
    sourceTree: install.sourceTree, installReceiptSha256, moveAuthority, artifacts };
  const commissionId = hash(Buffer.from(`${JSON.stringify(plan)}\n`));
  const commission = { schemaVersion: 1, kind: 'neryth-runtime-authority-commission', releaseSha: sha,
    sourceTree: install.sourceTree, installReceiptSha256, commissionId, installedAt,
    moveAuthority, artifacts };
  const commissionBytes = Buffer.from(`${JSON.stringify(commission)}\n`);
  const preflight = { schemaVersion: 1, kind: 'neryth-runtime-authority-preflight',
    tool: 'evidence-exporter', releaseSha: sha, sourceTree: install.sourceTree, installReceiptSha256,
    commissionId, commissionReceiptSha256: hash(commissionBytes), artifactCount: 32, artifacts, ready: true };
  const paths = { preflight: path.join(dir, 'runtime-authority-preflight.json'),
    commission: path.join(dir, 'runtime-authority-commission.json'),
    commissionSignature: path.join(dir, 'runtime-authority-commission.json.sig'),
    commissionTrust: path.join(dir, 'runtime-authority-commission.allowed_signers'),
    install: path.join(dir, 'runtime-acceptance-install.json'),
    signature: path.join(dir, 'runtime-acceptance-install.json.sig'),
    installTrust: path.join(dir, 'runtime-acceptance-install.allowed_signers') };
  writeFileSync(paths.preflight, `${JSON.stringify(preflight)}\n`, { mode: 0o600 });
  writeFileSync(paths.commission, commissionBytes, { mode: 0o600 });
  writeFileSync(paths.install, installBytes, { mode: 0o600 });
  writeFileSync(paths.commissionSignature, 'commission-signature\n', { mode: 0o600 });
  writeFileSync(paths.commissionTrust,
    commissionTrustBytes, { mode: 0o600 });
  writeFileSync(paths.signature, 'install-signature\n', { mode: 0o600 });
  writeFileSync(paths.installTrust,
    'neryth-runtime-acceptance-installer-v1 ssh-ed25519 QkJCQg==\n', { mode: 0o600 });
  return { paths, preflight, commission, install };
}

function runtimeObservation(observedAt) {
  const environment = { aiEnabled: 'true', aiProvider: 'openai', chatModel: 'gpt-4o-mini',
    embeddingModel: 'text-embedding-3-small', embeddingDimensions: '1536', openaiBaseUrl: '',
    smtpHost: 'smtp.gmail.com', smtpPort: '587', smtpSecure: 'false', sendgridEnabled: 'false',
    sendgridWebhookEnabled: 'false', storageProvider: 'local', localStorageProductionEnabled: 'true' };
  return { schemaVersion: 1, kind: 'neryth-admin-runtime-observation', releaseSha: sha,
    targetDatabase: 'neryth_cutover_rehearsal', targetContextSha256: 'e'.repeat(64), observedAt,
    provenance: { repoHead: sha, repoClean: true, installReceiptSha256: '1'.repeat(64),
      backendImageId: `sha256:${'2'.repeat(64)}`, backendImageDigest: `neryth-app@sha256:${'3'.repeat(64)}`,
      frontendImageId: images.frontend, frontendSourceRevision: sha,
      daemonId: 'daemon-1234', daemonServerVersion: '27.1.1', daemonRootDigest: '4'.repeat(64),
      backendImageIdAfter: `sha256:${'2'.repeat(64)}`,
      backendImageDigestAfter: `neryth-app@sha256:${'3'.repeat(64)}`,
      frontendImageIdAfter: images.frontend, frontendSourceRevisionAfter: sha, daemonIdAfter: 'daemon-1234' },
    runtimeEnvironment: environment, runtimeEnvironmentAfter: { ...environment },
    billing: { provider: 'openai', accountScope: 'authenticated-owner-account', autoRechargeEnabled: false,
      observedAt, captureSha256: '0'.repeat(64), attestationSha256: '5'.repeat(64) },
    aiProbe: { chat: { provider: 'openai', requestedModel: 'gpt-4o-mini', observedModel: 'gpt-4o-mini',
      responseIdSha256: '6'.repeat(64), completedAt: observedAt },
    embedding: { provider: 'openai', requestedModel: 'text-embedding-3-small',
      observedModel: 'text-embedding-3-small', vectorDimensions: 1536,
      responseIdSha256: '7'.repeat(64), completedAt: observedAt } },
    malware: { containerHealth: 'healthy', engineVersion: '1.4.3', signatureVersion: '27123',
      signatureAgeSeconds: 60, safeScanResult: 'OK', eicarScanResult: 'FOUND' },
    monitor: { exactShaAndImages: true, database: true, redis: true, backend: true, worker: true,
      frontend: true, queues: true, resources: true, originPolicy: true, backupFresh: true },
    backupRestore: { backupKind: 'runtime-acceptance', backupManifestSha256: 'a'.repeat(64),
      manifestSignatureVerified: true, databaseCiphertextSha256: 'b'.repeat(64),
      databaseCiphertextVerified: true, uploadsCiphertextSha256: 'c'.repeat(64),
      uploadsCiphertextVerified: true, disposableDatabaseCreated: true,
      disposableDatabaseIdentitySha256: 'd'.repeat(64),
      sourceAdminDigest: '8'.repeat(64), restoredAdminDigest: '8'.repeat(64),
      disposableDatabaseDropped: true, restoreLogSha256: 'e'.repeat(64),
      attestationSha256: '9'.repeat(64) },
    zeros: { bullRunnable: 0, pgbossRunnable: 0, redisKeys: 0, uploadFiles: 0,
      providerActiveIncidents: 0, providerIncidents: 0, providerSignals: 0 } };
}

test('commission bundle binds signed install receipt, commissionId, and every privileged wrapper byte', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'neryth-candidate-commission-'));
  chmodSync(dir, 0o700);
  const bundle = commissionBundle(dir);
  const result = validateCommissionBundle(bundle.paths.preflight, bundle.paths.commission,
    bundle.paths.commissionSignature, bundle.paths.commissionTrust, bundle.paths.install,
    bundle.paths.signature, bundle.paths.installTrust, sha);
  assert.equal(result.commissionId, bundle.commission.commissionId);
  assert.equal(result.commissionedAuthorities.length, COMMISSION_ARTIFACTS.length);
  const drifted = { ...bundle.commission, artifacts: bundle.commission.artifacts.map((item) => ({ ...item })) };
  drifted.artifacts.find((item) => item.kind === 'originGuardInternal').sha256 = 'f'.repeat(64);
  writeFileSync(bundle.paths.commission, `${JSON.stringify(drifted)}\n`, { mode: 0o600 });
  assert.throws(() => validateCommissionBundle(bundle.paths.preflight, bundle.paths.commission,
    bundle.paths.commissionSignature, bundle.paths.commissionTrust, bundle.paths.install,
    bundle.paths.signature, bundle.paths.installTrust, sha), /hash changed|bindings differ|commission/i);
});

test('final candidate authority rejects an origin guard bound to a different commission', () => {
  const value = manifest();
  value.evidence.originAuthority = { ...value.evidence.originAuthority, callerApproved: true };
  assert.throws(() => validateManifest(value, sha), /origin commission authority/);
});

test('manifest locks exact target, image, public/readiness workload, and hostile probes', () => {
  assert.equal(validateManifest(manifest(), sha).workload.virtualUsers, 100);
  assert.throws(() => validateManifest({ ...manifest(), workload: { ...manifest().workload, virtualUsers: 99 } }, sha), /workload is not immutable/);
  assert.throws(() => validateManifest({ ...manifest(), images: { ...images, worker: 'latest' } }, sha), /worker image ID/);
  assert.throws(() => validateManifest({ ...manifest(), target: { ...manifest().target, origin: 'http://app.neryth.com' } }, sha), /HTTPS origin/);
  assert.throws(() => validateManifest({ ...manifest(), target: { ...manifest().target, origin: 'https://evil.example', hostname: 'evil.example' } }, sha), /canonical app origin/);
  assert.throws(() => validateManifest({ ...manifest(), target: { ...manifest().target, ip: '2001:db8::44' } }, sha), /IPv4/);
  assert.throws(() => validateManifest({ ...manifest(), target: { ...manifest().target, sourceIp: '203.0.113.44' } }, sha), /source IPv4/);
  assert.throws(() => validateManifest({ ...manifest(), evidence: { ...manifest().evidence, fixtureStateDigest: 'bad' } }, sha), /fixture evidence/);
  assert.throws(() => validateManifest({ ...manifest(), target: { ...manifest().target, deployUser: 'kaan' } }, sha), /deploy user/);
  assert.throws(() => validateManifest({ ...manifest(), target: { ...manifest().target,
    accessToken: 'header.payload.signature' } }, sha), /target|sensitive|keys/i);
  assert.equal(validateRequest(request(), sha).fixtureRunNonce, manifest().evidence.fixtureRunNonce);
  assert.throws(() => validateRequest({ ...request(), password: 'not-allowed' }, sha), /request|sensitive|keys/i);
});

test('load result independently enforces 30 minutes, p95, error, 429, drop, tenant, facility, and RBAC gates', () => {
  validateLoadResult(loadResult(), manifest());
  assert.throws(() => validateLoadResult({ ...loadResult(), metrics: { ...loadResult().metrics, p95Ms: 400 } }, manifest()), /below 400/);
  assert.throws(() => validateLoadResult({ ...loadResult(), metrics: { ...loadResult().metrics, responses429: 1 } }, manifest()), /zero 429/);
  assert.throws(() => validateLoadResult({ ...loadResult(), hostile: { ...loadResult().hostile, facilityFailures: 1 } }, manifest()), /facility-isolation/);
  assert.throws(() => validateLoadResult({ ...loadResult(), schedule: { ...loadResult().schedule, observedRunDurationMs: 1799999 } }, manifest()), /at least 30 minutes/);
  assert.throws(() => validateLoadResult({ ...loadResult(), metrics: { ...loadResult().metrics, iterations: 99 } }, manifest()), /at least one soak iteration per virtual user/);
  assert.throws(() => validateLoadResult({ ...loadResult(), metrics: { ...loadResult().metrics, p95Ms: undefined } }, manifest()), /p95/);
  assert.throws(() => validateLoadResult({ ...loadResult(), target: { ...loadResult().target,
    apiKey: 'not-allowed' } }, manifest()), /target|shape|sensitive/i);
  assert.throws(() => validateLoadResult({ ...loadResult(), evidence: { ...loadResult().evidence,
    requestSha256: '0'.repeat(64) } }, manifest()), /evidence|request/i);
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
  const staleFrontend = resourceSamples();
  staleFrontend[3].containers.frontend.sourceRevision = 'b'.repeat(40);
  assert.throws(() => validateResourceSamples(staleFrontend, manifest()), /frontend.*revision|source revision/i);
  const wrongFrontendImage = resourceSamples();
  wrongFrontendImage[3].containers.frontend.imageId = `sha256:${'9'.repeat(64)}`;
  assert.throws(() => validateResourceSamples(wrongFrontendImage, manifest()), /frontend.*image/i);
  const dependencyRestarted = resourceSamples();
  dependencyRestarted[40].dependencies.redis.restartCount = 1;
  assert.throws(() => validateResourceSamples(dependencyRestarted, manifest()), /redis.*restart/i);
  const dependencyImageDrift = resourceSamples();
  dependencyImageDrift[60].dependencies.db.imageId = `sha256:${'1'.repeat(64)}`;
  assert.throws(() => validateResourceSamples(dependencyImageDrift, manifest()), /dependency image changed/i);
});

test('owner IPv4 evidence spans the load and rejects drift or monitoring gaps', () => {
  const summary = validateOwnerIpSamples(ownerIpSamples(), manifest());
  assert.equal(summary.samples, 118);
  assert.ok(summary.observedSpanSeconds >= 1780);
  const drift = ownerIpSamples();
  drift[50].observedIpv4 = '198.51.100.99';
  assert.throws(() => validateOwnerIpSamples(drift, manifest()), /owner IPv4 drift/i);
  const gap = ownerIpSamples();
  gap[60].observedAt = new Date(Date.parse(gap[59].observedAt) + 31000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  assert.throws(() => validateOwnerIpSamples(gap, manifest()), /gap/i);
});

test('final receipt is immutable, SHA-bound, and excludes identities, tokens, and resource detail', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'neryth-candidate-contract-'));
  chmodSync(dir, 0o700);
  const manifestPath = path.join(dir, 'manifest.json');
  const loadPath = path.join(dir, 'load.json');
  const resourcesPath = path.join(dir, 'resources.jsonl');
  const ownerIpPath = path.join(dir, 'owner-ip.jsonl');
  const receiptPath = path.join(dir, 'receipt.json');
  const commission = commissionBundle(dir);
  const manifestValue = manifest();
  manifestValue.evidence.originAuthority = {
    sourceTree: commission.commission.sourceTree,
    installReceiptSha256: commission.commission.installReceiptSha256,
    commissionId: commission.commission.commissionId,
    commissionReceiptSha256: commission.preflight.commissionReceiptSha256,
  };
  writeFileSync(manifestPath, JSON.stringify(manifestValue), { mode: 0o600 });
  writeFileSync(loadPath, JSON.stringify(loadResult()), { mode: 0o600 });
  const loadResultSha256 = crypto.createHash('sha256').update(readFileSync(loadPath)).digest('hex');
  writeFileSync(resourcesPath, resourceSamples().map(JSON.stringify).join('\n') + '\n', { mode: 0o600 });
  writeFileSync(ownerIpPath, ownerIpSamples().map(JSON.stringify).join('\n') + '\n', { mode: 0o600 });
  const fixtureReceiptPath = path.join(dir, 'fixture-cleanup.json');
  const originReceiptPath = path.join(dir, 'origin-restore.json');
  const runtimeReceiptPath = path.join(dir, 'runtime-acceptance.json');
  const runtimeSignaturePath = `${runtimeReceiptPath}.sig`;
  writeFileSync(fixtureReceiptPath, JSON.stringify({
    schemaVersion: 1, kind: 'server-switch-candidate-fixture-cleanup', expectedSha: sha,
    result: 'CLEAN', runNonce: manifest().evidence.fixtureRunNonce,
    stateDigest: manifest().evidence.fixtureStateDigest,
    attestationSha256: manifest().evidence.fixtureAttestationSha256,
    requestSha256: manifest().evidence.requestSha256, loadResultSha256,
    postAuthorizedDeleteObservation: { observedAt: '2026-08-21T10:30:00Z',
      foreignWorkOrderIdSha256: 'e'.repeat(64), postAuthorizedDeleteForeignTenantRowExists: true,
      adminDeleteAuthorized: true, authorizedTenantDeleteAttempts: 1, authorizedTenantDeleteFailures: 0 },
    zeros: { companies: 0, users: 0, facilities: 0, assignments: 0, workOrders: 0, refreshTokens: 0 },
    tokenDenied: true, cacheInvalidationPublished: true, tokenArtifactRemoved: true,
    foreignTenantDeletePreserved: true, authorizedForeignTenantDeletePreserved: true,
  }) + '\n', { mode: 0o600 });
  const fixtureJournalPath = path.join(dir, `candidate-fixture-journal-${sha}.json`);
  const fixtureJournal = { expectedSha: sha, runNonce: manifest().evidence.fixtureRunNonce,
    stateDigest: manifest().evidence.fixtureStateDigest,
    requestSha256: manifest().evidence.requestSha256, journalDigest: 'd'.repeat(64) };
  writeFileSync(fixtureJournalPath, `${JSON.stringify(fixtureJournal)}\n`, { mode: 0o600 });
  writeFileSync(`${fixtureJournalPath}.cleanup-intent.json`, `${JSON.stringify({ expectedSha: sha,
    runNonce: fixtureJournal.runNonce, stateDigest: fixtureJournal.stateDigest,
    requestSha256: fixtureJournal.requestSha256, journalDigest: fixtureJournal.journalDigest,
    cleanupReceiptSha256: crypto.createHash('sha256').update(readFileSync(fixtureReceiptPath)).digest('hex'),
    state: 'cleanup-proven' })}\n`, { mode: 0o600 });
  writeFileSync(originReceiptPath, JSON.stringify({
    schemaVersion: 1, kind: 'server-switch-origin-exception-restore', expectedSha: sha,
    result: 'RESTORED', runNonce: manifest().evidence.fixtureRunNonce,
    requestSha256: manifest().evidence.requestSha256,
    targetIp: manifest().target.ip, ownerIpv4: manifest().evidence.ownerIpv4,
    restoreSourceIp: manifest().evidence.ownerIpv4,
    applyReceiptSha256: manifest().evidence.originApplyReceiptSha256,
    originalConfigSha256: manifest().evidence.originOriginalConfigSha256,
    overrideConfigSha256: manifest().evidence.originOverrideConfigSha256,
    directTlsVerified: true, directOriginAborted: true, publicDnsStillSource: true,
    cloudflareReadbackSha256: '7'.repeat(64),
    restoredExpectedActiveConfigSha256: '9'.repeat(64), restoredActiveConfigSha256: '9'.repeat(64),
    authority: manifestValue.evidence.originAuthority,
  }) + '\n', { mode: 0o600 });
  const runtimeNames = { provenance: 'runtime-provenance.evidence.json', ai: 'runtime-ai.evidence.json',
    emailStorage: 'runtime-email-storage.evidence.json', malware: 'runtime-malware.evidence.json',
    monitor: 'runtime-monitor-zero-incidents.evidence.json', backupRestore: 'runtime-backup-restore.evidence.json' };
  const observedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const observation = runtimeObservation(observedAt);
  const runtimeArtifactValues = runtimeProducer.buildArtifacts(observation);
  Object.entries(runtimeNames).forEach(([kind, filename]) => {
    const local = path.join(dir, filename);
    const bytes = runtimeProducer.canonicalBytes(runtimeArtifactValues[kind]);
    writeFileSync(local, bytes, { mode: 0o600 });
  });
  const runtimeReceipt = runtimeProducer.buildReceipt(observation, runtimeArtifactValues, {
    artifactPaths: Object.fromEntries(Object.entries(runtimeNames).map(([kind, filename]) =>
      [kind, `/var/lib/neryth/admin-control-plane-cutover/${filename}`])), observerBinding: {
      path: '/usr/local/libexec/neryth-gate/neryth-admin-runtime-observer.cjs',
      sourceSha256: 'f'.repeat(64), installedSha256: 'f'.repeat(64), bytes: 42 },
    signaturePath: '/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json.sig' });
  writeFileSync(runtimeReceiptPath, `${JSON.stringify(runtimeReceipt)}\n`, { mode: 0o600 });
  writeFileSync(runtimeSignaturePath, 'test-signature\n', { mode: 0o600 });
  const requestMaterial = { schemaVersion: 1, kind: 'neryth-admin-runtime-acceptance-signing-request',
    releaseSha: sha, targetDatabase: runtimeReceipt.targetDatabase,
    targetContextSha256: runtimeReceipt.targetContextSha256,
    receiptPath: '/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json',
    signaturePath: '/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json.sig',
    receiptSha256: crypto.createHash('sha256').update(readFileSync(runtimeReceiptPath)).digest('hex'),
    principal: 'neryth-admin-runtime-acceptance-v1', namespace: 'neryth-admin-runtime-acceptance',
    createdAt: runtimeReceipt.completedAt };
  const signingRequest = { ...requestMaterial,
    challengeSha256: crypto.createHash('sha256').update(`${JSON.stringify(requestMaterial)}\n`).digest('hex') };
  writeFileSync(path.join(dir, 'runtime-acceptance.json.signing-request.json'),
    `${JSON.stringify(signingRequest)}\n`, { mode: 0o600 });
  const finalization = { schemaVersion: 1, kind: 'neryth-admin-runtime-acceptance-signature-finalization',
    releaseSha: sha, receiptSha256: signingRequest.receiptSha256,
    challengeSha256: signingRequest.challengeSha256, principal: signingRequest.principal,
    namespace: signingRequest.namespace,
    signatureSha256: crypto.createHash('sha256').update(readFileSync(runtimeSignaturePath)).digest('hex'),
    signatureVerified: true, noPrivateKeyOnHost: true };
  writeFileSync(path.join(dir, 'runtime-acceptance.signature-finalization.json'),
    `${JSON.stringify(finalization)}\n`, { mode: 0o600 });
  const finalizationJournal = { schemaVersion: 1, kind: 'neryth-runtime-signature-finalization-journal',
    releaseSha: sha, receiptSha256: signingRequest.receiptSha256,
    challengeSha256: signingRequest.challengeSha256, signatureSha256: finalization.signatureSha256 };
  writeFileSync(path.join(dir, 'runtime-acceptance.json.sig.finalization-journal.json'),
    `${JSON.stringify(finalizationJournal)}\n`, { mode: 0o600 });
  finalize(manifestPath, loadPath, resourcesPath, ownerIpPath, fixtureReceiptPath, originReceiptPath,
    runtimeReceiptPath, runtimeSignaturePath, dir, commission.paths.preflight, commission.paths.commission,
    commission.paths.commissionSignature, commission.paths.commissionTrust, commission.paths.install,
    commission.paths.signature, commission.paths.installTrust, receiptPath, sha);
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  assert.equal(receipt.result, 'PASS');
  assert.equal(receipt.expectedSha, sha);
  assert.equal(receipt.evidence.fixtureRunNonce, manifest().evidence.fixtureRunNonce);
  assert.equal(receipt.evidence.fixtureCleanupReceiptSha256.length, 64);
  assert.equal(receipt.evidence.fixtureCleanupIntentSha256.length, 64);
  assert.equal(receipt.evidence.fixtureJournalSha256.length, 64);
  assert.equal(receipt.evidence.fixtureTerminalRequired, true);
  assert.equal(receipt.evidence.originRestoreReceiptSha256.length, 64);
  assert.equal(receipt.evidence.runtimeAcceptanceReceiptSha256.length, 64);
  assert.equal(receipt.evidence.runtimeAcceptanceSigningRequestSha256.length, 64);
  assert.equal(receipt.evidence.runtimeAcceptanceSignatureFinalizationSha256.length, 64);
  assert.equal(receipt.evidence.runtimeAcceptanceFinalizationJournalSha256.length, 64);
  assert.equal(receipt.evidence.commissionId, commission.commission.commissionId);
  assert.equal(receipt.evidence.commissionReceiptSignatureSha256.length, 64);
  assert.equal(receipt.evidence.commissionTrustSha256.length, 64);
  assert.equal(receipt.evidence.installTrustSha256.length, 64);
  assert.deepEqual(receipt.evidence.originAuthority, manifestValue.evidence.originAuthority);
  assert.equal(receipt.evidence.commissionedAuthorities.length, COMMISSION_ARTIFACTS.length);
  assert.equal(receipt.evidence.runtimeAcceptanceArtifacts.length, 6);
  assert.equal(receipt.network.ownerIpv4, manifest().evidence.ownerIpv4);
  assert.equal(receipt.inputs.ownerIpv4EvidenceSha256.length, 64);
  const finalizationPath = path.join(dir, 'runtime-acceptance.signature-finalization.json');
  writeFileSync(finalizationPath, `${JSON.stringify({ ...finalization, signatureSha256: '0'.repeat(64) })}\n`, { mode: 0o600 });
  assert.throws(() => validateRuntimeBundle(runtimeReceiptPath, runtimeSignaturePath, dir, manifest()), /finalization/i);
  writeFileSync(finalizationPath, `${JSON.stringify(finalization)}\n`, { mode: 0o600 });
  const requestPath = path.join(dir, 'runtime-acceptance.json.signing-request.json');
  writeFileSync(requestPath, `${JSON.stringify({ ...signingRequest, challengeSha256: '0'.repeat(64) })}\n`, { mode: 0o600 });
  assert.throws(() => validateRuntimeBundle(runtimeReceiptPath, runtimeSignaturePath, dir, manifest()), /challenge/i);
  writeFileSync(requestPath, `${JSON.stringify(signingRequest)}\n`, { mode: 0o600 });
  const serialized = JSON.stringify(receipt);
  assert.doesNotMatch(serialized, /header\.tenant|foreign-tenant-work-order/);
  assert.throws(() => finalize(manifestPath, loadPath, resourcesPath, ownerIpPath, fixtureReceiptPath, originReceiptPath,
    runtimeReceiptPath, runtimeSignaturePath, dir, commission.paths.preflight, commission.paths.commission,
    commission.paths.commissionSignature, commission.paths.commissionTrust, commission.paths.install,
    commission.paths.signature, commission.paths.installTrust, receiptPath, sha), /EEXIST/);
});
