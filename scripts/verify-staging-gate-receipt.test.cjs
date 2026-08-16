'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { test } = require('node:test');
const structuredClone = globalThis.structuredClone;

const script = path.join(__dirname, 'verify-staging-gate-receipt.sh');
const validatorPath = path.join(__dirname, 'lib/verify-staging-receipt.cjs');
const expectedSha = 'a'.repeat(40);
const runId = '20260814T010203Z-verifier';
const gateNames = [
  'backupRestore', 'failedDeploy', 'forwardFix', 'redisOutage',
  'providerOutage', 'secretRotation', 'sentry', 'cloudflareWaf',
];
const gateSlugs = [
  'backup-restore', 'failed-deploy', 'forward-fix', 'redis-outage',
  'provider-outage', 'secret-rotation', 'sentry', 'cloudflare-waf',
];

function externalProviders() {
  const cloudflareAccountId = '1'.repeat(32);
  const webhookMaterial = `Webhook${'7'.repeat(64)}`;
  return {
    mail: {
      provider: 'sendgrid',
      parentUsername: 'neryth-parent',
      subuser: 'neryth-staging-gate',
      subuserId: 123456789,
      senderAddress: 'gate@staging.example.invalid',
      testRecipientAddress: 'receipt@staging.example.invalid',
      eventWebhookPublicKeySha256: sha256(Buffer.from(webhookMaterial)),
    },
    ai: {
      provider: 'openai',
      projectId: `proj_${'a'.repeat(24)}`,
      projectName: 'neryth-staging',
      chatModel: 'gpt-4o-mini',
      embeddingModel: 'text-embedding-3-small',
    },
    storage: {
      provider: 'cloudflare-r2',
      accountId: cloudflareAccountId,
      accessKeyId: '2'.repeat(32),
      bucket: 'neryth-staging-gate',
      region: 'auto',
    },
    scanner: {
      provider: 'clamav',
      imageDigest: 'sha256:c730bead5fe766dc0edbac5e389b71fc1403a5d3a35c6af9397ad79a52fdc27a',
      definitionsDigest: 'sha256:2be7c3812c81f4f0f9577f718d3bb644e0fd6e021d74b3289fe203bcbdc2ece1',
      writerContract: 'document-malware-scan-v1',
    },
  };
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function canonicalBytes(value) {
  return Buffer.from(`${JSON.stringify(value)}\n`);
}

function wholeSecondUtc(milliseconds) {
  return new Date(Math.floor(milliseconds / 1000) * 1000).toISOString().replace('.000Z', 'Z');
}

function deterministicFixtureId(role) {
  const bytes = crypto.createHash('sha256').update(`neryth-staging-fixture-v1\0${runId}\0${role}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function canonicalChain(now = Date.now(), definitionsArtifactPath = '/var/lib/neryth-staging/definitions.cvd') {
  const definitionsArtifactBytes = Buffer.from('fresh-clamav-definitions-verifier-fixture');
  const imageProvenanceReceiptPath = path.join(path.dirname(definitionsArtifactPath), 'image-provenance.json');
  const imageProvenanceSignaturePath = `${imageProvenanceReceiptPath}.sig`;
  const imageProvenanceReceiptBytes = canonicalBytes({
    schemaVersion: 2,
    scope: 'neryth-staging-image-provenance',
    sourceSha: expectedSha,
  });
  const imageProvenanceSignatureBytes = Buffer.from('fixture-image-provenance-signature\n');
  const providers = externalProviders();
  providers.scanner.definitionsDigest = `sha256:${sha256(definitionsArtifactBytes)}`;
  const images = {
    backend: `sha256:${'1'.repeat(64)}`,
    frontend: `sha256:${'2'.repeat(64)}`,
    worker: `sha256:${'3'.repeat(64)}`,
    postgres: `sha256:${'4'.repeat(64)}`,
    redis: `sha256:${'5'.repeat(64)}`,
    clamav: providers.scanner.imageDigest,
    faultProxy: `sha256:${'6'.repeat(64)}`,
  };
  const definitionsManifest = {
    schemaVersion: 1,
    clamavImageDigest: images.clamav,
    definitionsArtifactPath,
    definitionsArtifactSha256: providers.scanner.definitionsDigest.slice('sha256:'.length),
    definitionsDigest: providers.scanner.definitionsDigest,
    capturedAt: wholeSecondUtc(now - 60_000),
  };
  const definitionsManifestBytes = canonicalBytes(definitionsManifest);
  const imageManifest = {
    schemaVersion: 3,
    sourceSha: expectedSha,
    images,
    definitions: {
      manifestPath: '/var/lib/neryth-staging/definitions.json',
      manifestSha256: sha256(definitionsManifestBytes),
    },
    sourceMaps: {
      manifestPath: '/var/lib/neryth-staging/source-maps.json',
      manifestSha256: '8'.repeat(64),
      servedJsSha256: '9'.repeat(64),
    },
    baseline: {
      sourceSha: 'b'.repeat(40),
      capturedAt: '2026-08-14T00:00:00Z',
      images: Object.fromEntries(Object.keys(images).map((key, index) => [key, `sha256:${['a', 'b', 'c', 'd', 'e', 'f', '0'][index].repeat(64)}`])),
    },
    provenance: {
      receiptPath: imageProvenanceReceiptPath,
      receiptSha256: sha256(imageProvenanceReceiptBytes),
      signaturePath: imageProvenanceSignaturePath,
      signatureSha256: sha256(imageProvenanceSignatureBytes),
    },
  };
  const imageManifestBytes = canonicalBytes(imageManifest);
  const adapters = {};
  for (const [index, name] of gateNames.entries()) {
    adapters[name] = {
      executablePath: `/opt/neryth/staging-adapters/${gateSlugs[index]}`,
      executableSha256: (index + 1).toString(16).repeat(64),
      configPath: `/etc/neryth/staging/${gateSlugs[index]}.json`,
      configSha256: (index + 9).toString(16).slice(-1).repeat(64),
      dependencies: [{
        path: '/opt/neryth/staging/staging-adapter-helper.cjs',
        sha256: 'd'.repeat(64),
      }],
    };
  }
  const hostname = 'neryth-staging-verifier.neryth.com';
  const rehearsalManifest = {
    schemaVersion: 6,
    scope: 'neryth-production-like-staging-rehearsal',
    run: { id: runId },
    source: { sha: expectedSha },
    image: {
      manifestPath: '/var/lib/neryth-staging/images.json',
      manifestSha256: sha256(imageManifestBytes),
    },
    runtime: {
      sharedCore: { path: '/opt/neryth/staging/runtime.cjs', sha256: '1'.repeat(64) },
      coreDependencies: {
        contract: { path: '/opt/neryth/staging/contract.cjs', sha256: 'a'.repeat(64) },
        receiptVerifier: { path: '/opt/neryth/staging/receipt-verifier.cjs', sha256: 'b'.repeat(64) },
        journal: { path: '/opt/neryth/staging/journal.cjs', sha256: 'c'.repeat(64) },
      },
      composition: { path: '/opt/neryth/staging/composition.cjs', sha256: '2'.repeat(64) },
      infrastructure: { path: '/etc/neryth/staging/infrastructure.json', sha256: '3'.repeat(64) },
      applicationConfig: { path: '/etc/neryth/staging/application-config.json', sha256: '0'.repeat(64) },
      executionConfig: { path: '/etc/neryth/staging/execution-config.json', sha256: '7'.repeat(64) },
      isolation: {
        provider: 'colima',
        profile: 'neryth-staging',
        dockerContext: 'colima-neryth-staging',
        targetIp: '127.0.0.1',
        vmIdentitySha256: '4'.repeat(64),
      },
      node: { path: '/opt/neryth/bin/node-22.13.0', sha256: '5'.repeat(64), version: '22.13.0' },
      tools: Object.fromEntries(['git', 'sshKeygen', 'docker', 'cloudflared', 'ps'].map((role, index) => [role, {
        path: `/opt/neryth/staging/tools/${role}`,
        sha256: String(index + 6).repeat(64).slice(0, 64),
      }])),
    },
    lifecycle: {
      executablePath: '/opt/neryth/staging/lifecycle.cjs',
      executableSha256: 'a'.repeat(64),
      configPath: '/etc/neryth/staging/lifecycle.json',
      configSha256: 'b'.repeat(64),
      dependencies: [],
      journalPath: '/var/lib/neryth-staging/state/transaction-journal.json',
      cleanupEvidencePath: '/var/lib/neryth-staging/state/cleanup-evidence.json',
    },
    target: {
      environment: 'staging',
      hostname,
      targetIp: '127.0.0.1',
      stateDirectory: '/var/lib/neryth-staging/state',
      composeProject: 'neryth-staging-verifier',
      cloudflareParentZone: 'neryth.com',
      cloudflareAccountId: '1'.repeat(32),
      sentryOrganization: 'neryth',
      sentryRegion: 'us',
      sentryProject: 'neryth-staging',
      sentryProjectId: '4501234567890123',
      externalProviders: providers,
    },
    adapters,
    credentialPolicy: {
      path: '/etc/neryth/staging/forbidden-secret-digests.json',
      sha256: 'f'.repeat(64),
    },
    signing: {
      privateKeyPath: '/etc/neryth/staging/signing-key',
      privateKeySha256: 'e'.repeat(64),
      allowedSignersPath: '/private/etc/neryth/staging-gate/allowed_signers',
      allowedSignersSha256: 'd'.repeat(64),
      signerIdentity: 'neryth-staging-gate',
    },
  };
  const applicationConfig = {
    schemaVersion: 1,
    scope: 'neryth-production-like-staging-application-config',
    runId,
    sourceSha: expectedSha,
    targetSha256: sha256(canonicalBytes(rehearsalManifest.target)),
    database: { host: '127.0.0.1', port: 25102, databaseName: 'neryth_staging_verifier', appUsername: 'neryth_staging_app', ownerUsername: 'neryth_staging_owner' },
    redis: { host: '127.0.0.1', port: 25103, database: 7, username: 'neryth-staging-app' },
    http: { host: '127.0.0.1', apiPort: 25100, frontendPort: 25101 },
    fixtures: {
      companyId: deterministicFixtureId('company'),
      facilityId: deterministicFixtureId('facility'),
      adminUserId: deterministicFixtureId('admin'),
      testDocumentId: deterministicFixtureId('test-document'),
    },
    scanner: { writerUsername: 'scanner-staging-writer' },
    mail: { ...providers.mail },
  };
  const applicationConfigBytes = canonicalBytes(applicationConfig);
  rehearsalManifest.runtime.applicationConfig.sha256 = sha256(applicationConfigBytes);
  const rehearsalManifestBytes = canonicalBytes(rehearsalManifest);
  const approval = {
    schemaVersion: 2,
    decision: 'STAGING_REHEARSAL_APPROVED',
    scope: 'neryth-production-like-staging',
    target: 'staging',
    sourceSha: expectedSha,
    runId,
    rehearsalManifestSha256: sha256(rehearsalManifestBytes),
    gates: gateSlugs,
  };
  const approvalBytes = canonicalBytes(approval);
  const targetSha256 = sha256(canonicalBytes(rehearsalManifest.target));
  const cleanup = {
    journalPendingCount: 0,
    localObjectCount: 0,
    remoteObjectCount: 0,
    productFixtureCount: 0,
    liveProcessGroupCount: 0,
  };
  const inventorySha256 = sha256(Buffer.from('restored-baseline'));
  const journalSha256 = sha256(Buffer.from('final-empty-journal'));
  const cleanupEvidence = {
    schemaVersion: 1,
    scope: 'neryth-production-like-staging-cleanup-evidence',
    runId,
    sourceSha: expectedSha,
    rehearsalManifestSha256: sha256(rehearsalManifestBytes),
    targetSha256,
    journalSha256,
    beforeInventorySha256: inventorySha256,
    afterInventorySha256: inventorySha256,
    counts: cleanup,
  };
  const cleanupEvidenceBytes = canonicalBytes(cleanupEvidence);
  const gates = {};
  for (const [index, name] of gateNames.entries()) {
    gates[name] = { status: 'PASS', evidenceSha256: (index + 1).toString(16).repeat(64) };
  }
  const receipt = {
    schemaVersion: 2,
    scope: 'neryth-production-like-staging',
    runId,
    target: {
      environment: 'staging',
      hostnameSha256: sha256(Buffer.from(hostname)),
      composeProject: 'neryth-staging-verifier',
    },
    sourceSha: expectedSha,
    imageManifestSha256: sha256(imageManifestBytes),
    definitionsManifestSha256: sha256(definitionsManifestBytes),
    credentialPolicySha256: rehearsalManifest.credentialPolicy.sha256,
    rehearsalManifestSha256: sha256(rehearsalManifestBytes),
    approvalSha256: sha256(approvalBytes),
    startedAt: wholeSecondUtc(now - 30 * 60_000),
    completedAt: wholeSecondUtc(now - 60_000),
    gates,
    cleanupEvidenceSha256: sha256(cleanupEvidenceBytes),
    journalSha256,
    beforeInventorySha256: inventorySha256,
    afterInventorySha256: inventorySha256,
    cleanup,
    releaseAllowed: false,
    externalGates: {
      ownerReleaseApproval: { status: 'REQUIRED' },
      mobileRelease: { status: 'FROZEN_EXTERNAL' },
    },
    overall: 'PASS',
  };
  return {
    approval,
    approvalBytes,
    applicationConfig,
    applicationConfigBytes,
    cleanupEvidence,
    cleanupEvidenceBytes,
    definitionsArtifactBytes,
    definitionsManifest,
    definitionsManifestBytes,
    imageManifest,
    imageManifestBytes,
    imageProvenanceReceiptBytes,
    imageProvenanceSignatureBytes,
    now,
    receipt,
    receiptBytes: canonicalBytes(receipt),
    rehearsalManifest,
    rehearsalManifestBytes,
  };
}

function executionContractFor(chain, overrides = {}) {
  const approvalBytes = overrides.approvalBytes || chain.approvalBytes;
  const rehearsalManifestBytes = overrides.rehearsalManifestBytes || chain.rehearsalManifestBytes;
  const applicationConfigBytes = overrides.applicationConfigBytes || chain.applicationConfigBytes;
  const imageManifestBytes = overrides.imageManifestBytes || chain.imageManifestBytes;
  const definitionsManifestBytes = overrides.definitionsManifestBytes || chain.definitionsManifestBytes;
  const definitionsArtifactBytes = overrides.definitionsArtifactBytes || chain.definitionsArtifactBytes;
  const definitionsArtifactPath = overrides.definitionsArtifactPath || chain.definitionsManifest.definitionsArtifactPath;
  const approval = JSON.parse(approvalBytes);
  const manifest = JSON.parse(rehearsalManifestBytes);
  const applicationConfig = JSON.parse(applicationConfigBytes);
  const image = JSON.parse(imageManifestBytes);
  const binding = (bytes, value, file = '/fixture') => ({ path: file, bytes, sha256: sha256(bytes), value });
  return {
    approval: binding(approvalBytes, approval, '/fixture/approval.json'),
    manifest: binding(rehearsalManifestBytes, manifest, '/fixture/rehearsal.json'),
    image: {
      ...binding(imageManifestBytes, image, manifest.image.manifestPath),
      definitions: binding(definitionsManifestBytes, undefined, image.definitions.manifestPath),
      definitionsArtifact: binding(definitionsArtifactBytes, undefined, definitionsArtifactPath),
    },
    runtime: {
      applicationConfig: binding(applicationConfigBytes, applicationConfig, manifest.runtime.applicationConfig.path),
      executionConfig: {
        ...binding(Buffer.from('{}\n'), { schemaVersion: 2 }, manifest.runtime.executionConfig.path),
        sha256: manifest.runtime.executionConfig.sha256,
      },
    },
    credentialPolicy: { sha256: manifest.credentialPolicy.sha256 },
    adapters: gateNames.map((key) => ({ key })),
    signing: { allowedSigners: { path: manifest.signing.allowedSignersPath } },
    target: manifest.target,
    targetSha256: sha256(canonicalBytes(manifest.target)),
  };
}

function validatePure(chain, overrides = {}) {
  const { validateStagingReceipt } = require(validatorPath);
  const receipt = structuredClone(overrides.receipt || chain.receipt);
  let cleanupEvidence = structuredClone(overrides.cleanupEvidence || chain.cleanupEvidence);
  let cleanupEvidenceBytes = overrides.cleanupEvidenceBytes || canonicalBytes(cleanupEvidence);
  if (overrides.receipt && overrides.rehearsalManifestBytes && !overrides.cleanupEvidenceBytes) {
    cleanupEvidence.rehearsalManifestSha256 = receipt.rehearsalManifestSha256;
    try {
      const manifest = JSON.parse(overrides.rehearsalManifestBytes);
      cleanupEvidence.targetSha256 = sha256(canonicalBytes(manifest.target));
    } catch { /* preserve the canonical cleanup chain so malformed manifest bytes fail first */ }
    cleanupEvidenceBytes = canonicalBytes(cleanupEvidence);
    receipt.cleanupEvidenceSha256 = sha256(cleanupEvidenceBytes);
  }
  return validateStagingReceipt({
    receiptBytes: overrides.receiptBytes || canonicalBytes(receipt),
    approvalBytes: overrides.approvalBytes || chain.approvalBytes,
    rehearsalManifestBytes: overrides.rehearsalManifestBytes || chain.rehearsalManifestBytes,
    applicationConfigBytes: overrides.applicationConfigBytes || chain.applicationConfigBytes,
    imageManifestBytes: overrides.imageManifestBytes || chain.imageManifestBytes,
    definitionsManifestBytes: overrides.definitionsManifestBytes || chain.definitionsManifestBytes,
    definitionsArtifactPath: overrides.definitionsArtifactPath || chain.definitionsManifest.definitionsArtifactPath,
    definitionsArtifactBytes: overrides.definitionsArtifactBytes || chain.definitionsArtifactBytes,
    cleanupEvidenceBytes,
    executionContract: overrides.executionContract || executionContractFor(chain),
    expectedSha: overrides.expectedSha || expectedSha,
    nowMs: overrides.nowMs ?? chain.now,
  });
}

function createSigner(directory, identity = 'neryth-staging-gate') {
  const privateKey = path.join(directory, 'signer');
  execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', privateKey]);
  const allowedSigners = path.join(directory, 'allowed-signers');
  fs.writeFileSync(allowedSigners, `${identity} ${fs.readFileSync(`${privateKey}.pub`, 'utf8').trim()}\n`, { mode: 0o600 });
  fs.chmodSync(allowedSigners, 0o600);
  return { allowedSigners, privateKey };
}

function fixture(t, chain = null) {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-staging-receipt-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  chain ||= canonicalChain(Date.now(), path.join(directory, 'definitions.cvd'));
  const toolDirectory = path.join(directory, 'tool');
  const toolLibrary = path.join(toolDirectory, 'lib');
  fs.mkdirSync(toolLibrary, { recursive: true, mode: 0o700 });
  const nodeCandidate = path.join(toolDirectory, 'node-22.13.0');
  const nodeDigestFile = `${nodeCandidate}.sha256`;
  fs.writeFileSync(
    nodeCandidate,
    `#!/bin/sh\n[ "$(${JSON.stringify(process.execPath)} -p 'process.versions.node')" = '22.13.0' ] || exit 78\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
    { mode: 0o700 },
  );
  fs.chmodSync(nodeCandidate, 0o700);
  fs.writeFileSync(nodeDigestFile, `${sha256(fs.readFileSync(nodeCandidate))}\n`, { mode: 0o600 });
  fs.chmodSync(nodeDigestFile, 0o600);
  const scriptPath = path.join(toolDirectory, 'verify-staging-gate-receipt.sh');
  const shellSource = fs.readFileSync(script, 'utf8')
    .replace("NODE_BIN='/opt/neryth/bin/node-22.13.0'", `NODE_BIN='${nodeCandidate}'`)
    .replace("NODE_DIGEST_FILE='/opt/neryth/bin/node-22.13.0.sha256'", `NODE_DIGEST_FILE='${nodeDigestFile}'`)
    .replace("TRUSTED_STAGING_ENGINE_ROOT='/opt/neryth/staging-gate'", `TRUSTED_STAGING_ENGINE_ROOT='${toolDirectory}'`)
    .replace("TRUSTED_ALLOWED_SIGNERS='/private/etc/neryth/staging-gate/allowed_signers'", `TRUSTED_ALLOWED_SIGNERS='${path.join(directory, 'allowed-signers')}'`)
    .replace('NODE_OWNER_UID=0', `NODE_OWNER_UID=${process.getuid()}`);
  fs.writeFileSync(scriptPath, shellSource, { mode: 0o700 });
  fs.copyFileSync(path.join(__dirname, 'lib/staging-receipt.sh'), path.join(toolLibrary, 'staging-receipt.sh'));
  fs.copyFileSync(validatorPath, path.join(toolLibrary, 'verify-staging-receipt.cjs'));
  fs.copyFileSync(path.join(__dirname, 'lib/staging-gate-contract.cjs'), path.join(toolLibrary, 'staging-gate-contract.cjs'));
  fs.chmodSync(path.join(toolLibrary, 'staging-receipt.sh'), 0o600);
  fs.chmodSync(path.join(toolLibrary, 'verify-staging-receipt.cjs'), 0o600);
  fs.chmodSync(path.join(toolLibrary, 'staging-gate-contract.cjs'), 0o600);
  const files = {
    receiptPath: path.join(directory, 'staging-gate.json'),
    signaturePath: path.join(directory, 'staging-gate.json.sig'),
    approvalPath: path.join(directory, 'approval.json'),
    rehearsalManifestPath: path.join(directory, 'rehearsal.json'),
    applicationConfigPath: path.join(directory, 'application-config.json'),
    imageManifestPath: path.join(directory, 'images.json'),
    definitionsManifestPath: path.join(directory, 'definitions.json'),
    definitionsArtifactPath: chain.definitionsManifest.definitionsArtifactPath,
    cleanupEvidencePath: path.join(directory, 'cleanup-evidence.json'),
  };
  for (const [file, bytes] of [
    [files.receiptPath, chain.receiptBytes],
    [files.approvalPath, chain.approvalBytes],
    [files.rehearsalManifestPath, chain.rehearsalManifestBytes],
    [files.applicationConfigPath, chain.applicationConfigBytes],
    [files.imageManifestPath, chain.imageManifestBytes],
    [chain.imageManifest.provenance.receiptPath, chain.imageProvenanceReceiptBytes],
    [chain.imageManifest.provenance.signaturePath, chain.imageProvenanceSignatureBytes],
    [files.definitionsManifestPath, chain.definitionsManifestBytes],
    [files.definitionsArtifactPath, chain.definitionsArtifactBytes],
    [files.cleanupEvidencePath, chain.cleanupEvidenceBytes],
  ]) {
    fs.writeFileSync(file, bytes, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
  }
  const signer = createSigner(directory);
  const signed = spawnSync('/usr/bin/ssh-keygen', [
    '-Y', 'sign', '-f', signer.privateKey, '-n', 'neryth-staging-gate',
  ], { input: chain.receiptBytes });
  assert.equal(signed.status, 0, signed.stderr?.toString());
  fs.writeFileSync(files.signaturePath, signed.stdout, { mode: 0o600 });
  fs.chmodSync(files.signaturePath, 0o600);
  return { ...files, chain, directory, nodeCandidate, nodeDigestFile, scriptPath, signer };
}

function run(item, overrides = {}) {
  const args = [
    '--expected-sha', overrides.expectedSha || expectedSha,
    '--receipt', overrides.receiptPath || item.receiptPath,
    '--signature', overrides.signaturePath || item.signaturePath,
    '--approval', overrides.approvalPath || item.approvalPath,
    '--rehearsal-manifest', overrides.rehearsalManifestPath || item.rehearsalManifestPath,
    '--application-config', overrides.applicationConfigPath || item.applicationConfigPath,
    '--image-manifest', overrides.imageManifestPath || item.imageManifestPath,
    '--definitions-manifest', overrides.definitionsManifestPath || item.definitionsManifestPath,
    '--definitions-artifact', overrides.definitionsArtifactPath || item.definitionsArtifactPath,
    '--cleanup-evidence', overrides.cleanupEvidencePath || item.cleanupEvidencePath,
    '--allowed-signers', overrides.allowedSigners || item.signer.allowedSigners,
  ];
  return spawnSync('/bin/bash', ['-p', overrides.scriptPath || item.scriptPath, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...overrides.env },
  });
}

test('pure verifier accepts receipt v2 bound to a validated rehearsal v6 execution contract', () => {
  const chain = canonicalChain();
  assert.deepEqual(validatePure(chain), { sourceSha: expectedSha, runId, ageSeconds: 60 });
});

test('pure verifier rejects a baseline that changes only infrastructure images', () => {
  const chain = canonicalChain();
  const imageManifest = structuredClone(chain.imageManifest);
  imageManifest.baseline.images = { ...imageManifest.images };
  imageManifest.baseline.images.postgres = `sha256:${'f'.repeat(64)}`;
  const imageManifestBytes = canonicalBytes(imageManifest);
  const rehearsalManifest = structuredClone(chain.rehearsalManifest);
  rehearsalManifest.image.manifestSha256 = sha256(imageManifestBytes);
  const rehearsalManifestBytes = canonicalBytes(rehearsalManifest);
  const approval = { ...chain.approval, rehearsalManifestSha256: sha256(rehearsalManifestBytes) };
  const approvalBytes = canonicalBytes(approval);
  const receipt = {
    ...chain.receipt,
    imageManifestSha256: sha256(imageManifestBytes),
    rehearsalManifestSha256: sha256(rehearsalManifestBytes),
    approvalSha256: sha256(approvalBytes),
  };
  assert.throws(() => validatePure(chain, {
    imageManifestBytes,
    rehearsalManifestBytes,
    approvalBytes,
    receipt,
  }), /application image set/i);
});

test('receipt v2 keeps owner approval required, mobile external-frozen and release disallowed', () => {
  const mutations = [
    (receipt) => { delete receipt.releaseAllowed; },
    (receipt) => { receipt.releaseAllowed = true; },
    (receipt) => { delete receipt.externalGates; },
    (receipt) => { receipt.externalGates.unreviewed = { status: 'REQUIRED' }; },
    (receipt) => { receipt.externalGates = { mobileRelease: receipt.externalGates.mobileRelease, ownerReleaseApproval: receipt.externalGates.ownerReleaseApproval }; },
    (receipt) => { receipt.externalGates.ownerReleaseApproval.status = 'APPROVED'; },
    (receipt) => { receipt.externalGates.mobileRelease.status = 'ACTIVE'; },
    (receipt) => { receipt.externalGates.ownerReleaseApproval.extra = true; },
  ];
  for (const mutate of mutations) {
    const chain = canonicalChain();
    const receipt = structuredClone(chain.receipt);
    mutate(receipt);
    assert.throws(() => validatePure(chain, { receipt }), /receipt|external|release|schema|field order/i);
  }
});

test('legacy rehearsal manifest v2 and v1 are deliberately rejected while receipt v2 remains valid', () => {
  for (const schemaVersion of [2, 1]) {
    const chain = canonicalChain();
    const manifest = { ...chain.rehearsalManifest, schemaVersion };
    const rehearsalManifestBytes = canonicalBytes(manifest);
    const approval = { ...chain.approval, rehearsalManifestSha256: sha256(rehearsalManifestBytes) };
    const approvalBytes = canonicalBytes(approval);
    const receipt = {
      ...chain.receipt,
      rehearsalManifestSha256: sha256(rehearsalManifestBytes),
      approvalSha256: sha256(approvalBytes),
    };
    assert.equal(receipt.schemaVersion, 2);
    assert.throws(() => validatePure(chain, {
      approvalBytes,
      rehearsalManifestBytes,
      receipt,
    }), /rehearsal manifest.*v4|schemaVersion|schema/i);
  }
});

test('verifier enforces exact ordered provider scope, strict parent zone and staging Sentry project', () => {
  const mutations = [
    (target) => {
      const reordered = { hostname: target.hostname };
      for (const [key, value] of Object.entries(target)) if (key !== 'hostname') reordered[key] = value;
      return reordered;
    },
    (target) => ({ ...target, cloudflareParentZone: 'evil-example.invalid' }),
    (target) => ({ ...target, hostname: 'staging.prod.neryth.com', cloudflareParentZone: 'prod.neryth.com' }),
    (target) => ({ ...target, hostname: target.cloudflareParentZone }),
    (target) => ({ ...target, sentryOrganization: 'Neryth' }),
    (target) => ({ ...target, sentryRegion: 'eu' }),
    (target) => ({ ...target, sentryProject: 'neryth-production' }),
    (target) => ({ ...target, sentryProjectId: 'not-numeric' }),
    (target) => ({ ...target, cloudflareAccountId: '9'.repeat(32) }),
    (target) => ({ ...target, externalProviders: { ...target.externalProviders, mail: { ...target.externalProviders.mail, accountId: '9'.repeat(32) } } }),
    (target) => ({ ...target, externalProviders: { ...target.externalProviders, mail: { ...target.externalProviders.mail, testRecipientAddress: 'billing@customer.com' } } }),
    (target) => ({ ...target, externalProviders: { ...target.externalProviders, ai: { ...target.externalProviders.ai, projectName: 'neryth-production' } } }),
    (target) => ({ ...target, externalProviders: { ...target.externalProviders, storage: { ...target.externalProviders.storage, bucket: 'neryth-production' } } }),
    (target) => ({ ...target, externalProviders: { ...target.externalProviders, scanner: { ...target.externalProviders.scanner, endpoint: 'http://scanner.invalid' } } }),
  ];
  for (const mutate of mutations) {
    const chain = canonicalChain();
    const manifest = structuredClone(chain.rehearsalManifest);
    manifest.target = mutate(manifest.target);
    const rehearsalManifestBytes = canonicalBytes(manifest);
    const approval = { ...chain.approval, rehearsalManifestSha256: sha256(rehearsalManifestBytes) };
    const approvalBytes = canonicalBytes(approval);
    const receipt = {
      ...chain.receipt,
      rehearsalManifestSha256: sha256(rehearsalManifestBytes),
      approvalSha256: sha256(approvalBytes),
    };
    assert.throws(() => validatePure(chain, {
      approvalBytes,
      rehearsalManifestBytes,
      receipt,
    }), /target|hostname|Cloudflare|parent zone|Sentry|staging|schema|validated v6 execution contract/i);
  }
});

test('contract-bound verifier accepts a staging plus-alias mail sink', () => {
  const chain = canonicalChain();
  const manifest = structuredClone(chain.rehearsalManifest);
  manifest.target.externalProviders.mail.testRecipientAddress = 'support.neryth+staging-gate@gmail.com';
  const applicationConfig = structuredClone(chain.applicationConfig);
  applicationConfig.targetSha256 = sha256(canonicalBytes(manifest.target));
  applicationConfig.mail = { ...manifest.target.externalProviders.mail };
  const applicationConfigBytes = canonicalBytes(applicationConfig);
  manifest.runtime.applicationConfig.sha256 = sha256(applicationConfigBytes);
  const rehearsalManifestBytes = canonicalBytes(manifest);
  const approval = { ...chain.approval, rehearsalManifestSha256: sha256(rehearsalManifestBytes) };
  const approvalBytes = canonicalBytes(approval);
  const receipt = {
    ...chain.receipt,
    rehearsalManifestSha256: sha256(rehearsalManifestBytes),
    approvalSha256: sha256(approvalBytes),
  };
  assert.doesNotThrow(() => validatePure(chain, {
    approvalBytes,
    applicationConfigBytes,
    rehearsalManifestBytes,
    receipt,
    executionContract: executionContractFor(chain, {
      approvalBytes,
      applicationConfigBytes,
      rehearsalManifestBytes,
    }),
  }));
});

test('contract-bound verifier binds exact ordered external providers and credential policy without raw endpoints', () => {
  const mutations = [
    (manifest) => { delete manifest.credentialPolicy; },
    (manifest) => { manifest.credentialPolicy.sha256 = 'short'; },
    (manifest) => { manifest.credentialPolicy.extra = true; },
    (manifest) => {
      manifest.credentialPolicy = {
        sha256: manifest.credentialPolicy.sha256,
        path: manifest.credentialPolicy.path,
      };
    },
    (manifest) => { manifest.target.externalProviders.ai.endpoint = 'https://api.openai.com'; },
    (manifest) => {
      manifest.target.externalProviders = {
        ai: manifest.target.externalProviders.ai,
        mail: manifest.target.externalProviders.mail,
        storage: manifest.target.externalProviders.storage,
        scanner: manifest.target.externalProviders.scanner,
      };
    },
  ];
  for (const mutate of mutations) {
    const chain = canonicalChain();
    const manifest = structuredClone(chain.rehearsalManifest);
    mutate(manifest);
    const rehearsalManifestBytes = canonicalBytes(manifest);
    const approval = { ...chain.approval, rehearsalManifestSha256: sha256(rehearsalManifestBytes) };
    const approvalBytes = canonicalBytes(approval);
    const receipt = {
      ...chain.receipt,
      rehearsalManifestSha256: sha256(rehearsalManifestBytes),
      approvalSha256: sha256(approvalBytes),
    };
    assert.throws(() => validatePure(chain, {
      approvalBytes,
      rehearsalManifestBytes,
      receipt,
    }), /credential policy|provider|endpoint|schema|digest|validated v6 execution contract/i);
  }
});

test('contract-bound verifier accepts only the exact IPv4 loopback origin string', () => {
  for (const targetIp of [
    '186.240.150.172',
    '86.105.4.244',
    '203.0.113.77',
    '127.0.0.2',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '127.000.000.001',
  ]) {
    const chain = canonicalChain();
    const manifest = structuredClone(chain.rehearsalManifest);
    manifest.target.targetIp = targetIp;
    const rehearsalManifestBytes = canonicalBytes(manifest);
    const approval = { ...chain.approval, rehearsalManifestSha256: sha256(rehearsalManifestBytes) };
    const approvalBytes = canonicalBytes(approval);
    const receipt = {
      ...chain.receipt,
      rehearsalManifestSha256: sha256(rehearsalManifestBytes),
      approvalSha256: sha256(approvalBytes),
    };
    assert.throws(() => validatePure(chain, {
      approvalBytes,
      rehearsalManifestBytes,
      receipt,
    }), /exact loopback origin 127\.0\.0\.1|runtime isolation|validated v6 execution contract/i, targetIp);
  }
});

test('pure verifier mirrors staging-only isolation and strict lifecycle direct-child path guards', () => {
  const mutations = [
    (manifest) => { manifest.runtime.isolation.profile = 'neryth-production-verifier'; },
    (manifest) => { manifest.runtime.isolation.dockerContext = 'colima-neryth-staging-other'; },
    (manifest) => { manifest.lifecycle.journalPath = `${manifest.target.stateDirectory}/nested/transaction-journal.json`; },
    (manifest) => { manifest.lifecycle.cleanupEvidencePath = `${manifest.target.stateDirectory}/nested/cleanup-evidence.json`; },
  ];
  for (const mutate of mutations) {
    const chain = canonicalChain();
    const manifest = structuredClone(chain.rehearsalManifest);
    mutate(manifest);
    const rehearsalManifestBytes = canonicalBytes(manifest);
    const approval = { ...chain.approval, rehearsalManifestSha256: sha256(rehearsalManifestBytes) };
    const approvalBytes = canonicalBytes(approval);
    const receipt = {
      ...chain.receipt,
      rehearsalManifestSha256: sha256(rehearsalManifestBytes),
      approvalSha256: sha256(approvalBytes),
    };
    assert.throws(() => validatePure(chain, { rehearsalManifestBytes, approvalBytes, receipt }), /isolation|lifecycle|staging|validated v6 execution contract/i);
  }
});

test('pure verifier binds canonical fresh scanner definitions bytes to receipt, image and staging target', () => {
  const mutations = [
    (definitions) => { definitions.extra = true; },
    (definitions) => { definitions.clamavImageDigest = `sha256:${'f'.repeat(64)}`; },
    (definitions) => { definitions.definitionsDigest = `sha256:${'e'.repeat(64)}`; },
    (definitions) => { definitions.capturedAt = '2026-08-12T00:00:00Z'; },
  ];
  for (const mutate of mutations) {
    const chain = canonicalChain();
    const definitionsManifest = structuredClone(chain.definitionsManifest);
    mutate(definitionsManifest);
    const definitionsManifestBytes = canonicalBytes(definitionsManifest);
    const imageManifest = structuredClone(chain.imageManifest);
    imageManifest.definitions.manifestSha256 = sha256(definitionsManifestBytes);
    const imageManifestBytes = canonicalBytes(imageManifest);
    const rehearsalManifest = structuredClone(chain.rehearsalManifest);
    rehearsalManifest.image.manifestSha256 = sha256(imageManifestBytes);
    const rehearsalManifestBytes = canonicalBytes(rehearsalManifest);
    const approval = { ...chain.approval, rehearsalManifestSha256: sha256(rehearsalManifestBytes) };
    const approvalBytes = canonicalBytes(approval);
    const receipt = {
      ...chain.receipt,
      definitionsManifestSha256: sha256(definitionsManifestBytes),
      imageManifestSha256: sha256(imageManifestBytes),
      rehearsalManifestSha256: sha256(rehearsalManifestBytes),
      approvalSha256: sha256(approvalBytes),
    };
    assert.throws(() => validatePure(chain, {
      definitionsManifestBytes,
      imageManifestBytes,
      rehearsalManifestBytes,
      approvalBytes,
      receipt,
    }), /definitions manifest|scanner image|digest|freshness|validated v6 execution contract/i);
  }

  const chain = canonicalChain();
  const receipt = { ...chain.receipt, definitionsManifestSha256: '0'.repeat(64) };
  assert.throws(() => validatePure(chain, { receipt }), /definitions manifest hash|definitions binding/i);
});

test('pure verifier independently binds definitions artifact path and bytes to its signed manifest', () => {
  const chain = canonicalChain();
  assert.throws(() => validatePure(chain, {
    definitionsArtifactBytes: Buffer.from('tampered-definitions-artifact'),
  }), /definitions artifact.*hash|artifact.*binding|definitions artifact does not match/i);
  assert.throws(() => validatePure(chain, {
    definitionsArtifactPath: '/var/lib/neryth-staging/unbound-definitions.cvd',
  }), /definitions artifact.*path|artifact.*binding/i);
});

test('legacy approval v1 and receipts missing rehearsalManifestSha256 are deliberately rejected', () => {
  const chain = canonicalChain();
  const legacyApproval = { ...chain.approval, schemaVersion: 1 };
  const legacyApprovalBytes = canonicalBytes(legacyApproval);
  assert.throws(() => validatePure(chain, {
    approvalBytes: legacyApprovalBytes,
    receipt: { ...chain.receipt, approvalSha256: sha256(legacyApprovalBytes) },
  }), /approval.*v2|schema/i);
  const legacyReceipt = structuredClone(chain.receipt);
  delete legacyReceipt.rehearsalManifestSha256;
  assert.throws(() => validatePure(chain, { receipt: legacyReceipt }), /exact.*schema|rehearsalManifest/i);
});

test('approval-rehearsal-image hash drift fails each independent link', () => {
  const chain = canonicalChain();
  const cases = [
    { key: 'approvalBytes', bytes: Buffer.from(`${chain.approvalBytes.toString('utf8').trim()} \n`), expected: /approval.*canonical|approval hash/i },
    { key: 'rehearsalManifestBytes', bytes: Buffer.from(`${chain.rehearsalManifestBytes.toString('utf8').trim()} \n`), expected: /rehearsal manifest.*canonical|rehearsal manifest hash/i },
    { key: 'imageManifestBytes', bytes: Buffer.from(`${chain.imageManifestBytes.toString('utf8').trim()} \n`), expected: /image manifest.*canonical|image manifest hash/i },
  ];
  for (const item of cases) assert.throws(() => validatePure(chain, { [item.key]: item.bytes }), item.expected, item.key);
});

test('rehearsal source, run, image, target and adapter digest shape are independently validated', () => {
  for (const mutate of [
    (manifest) => { manifest.run.id = '20260814T010203Z-other'; },
    (manifest) => { manifest.source.sha = 'f'.repeat(40); },
    (manifest) => { manifest.image.manifestSha256 = '0'.repeat(64); },
    (manifest) => { manifest.target.hostname = 'app.neryth.com'; },
    (manifest) => { manifest.target.hostname = 'api.staging..example.invalid'; },
    (manifest) => { manifest.target.targetIp = '::ffff:86.105.4.3'; },
    (manifest) => { manifest.target.stateDirectory = '/home/nerythdeploy/.local/state/neryth/staging'; },
    (manifest) => { manifest.target.composeProject = 'neryth-production'; },
    (manifest) => { manifest.adapters.redisOutage.configSha256 = 'short'; },
    (manifest) => { delete manifest.adapters.forwardFix.executableSha256; },
  ]) {
    const chain = canonicalChain();
    const manifest = structuredClone(chain.rehearsalManifest);
    mutate(manifest);
    const rehearsalManifestBytes = canonicalBytes(manifest);
    const approval = { ...chain.approval, rehearsalManifestSha256: sha256(rehearsalManifestBytes) };
    const approvalBytes = canonicalBytes(approval);
    const receipt = {
      ...chain.receipt,
      rehearsalManifestSha256: sha256(rehearsalManifestBytes),
      approvalSha256: sha256(approvalBytes),
    };
    assert.throws(() => validatePure(chain, {
      approvalBytes,
      rehearsalManifestBytes,
      receipt,
    }), /rehearsal|adapter|target|run|source|image|hostname|Compose|lifecycle|config binding|validated v6 execution contract/i);
  }
});

test('wrong SHA, production target, SKIPPED gate and incomplete cleanup fail closed', () => {
  for (const mutate of [
    (receipt) => { receipt.sourceSha = 'f'.repeat(40); },
    (receipt) => { receipt.target.environment = 'production'; },
    (receipt) => { receipt.gates.providerOutage.status = 'SKIPPED'; },
    (receipt) => { receipt.cleanup.providerFixturesRevoked = false; },
  ]) {
    const chain = canonicalChain();
    const receipt = structuredClone(chain.receipt);
    mutate(receipt);
    assert.throws(() => validatePure(chain, { receipt }), /source|staging|PASS|cleanup/i);
  }
});

test('future, stale, inverted and overlong receipt windows fail closed', () => {
  const now = Date.now();
  const cases = [
    [wholeSecondUtc(now + 10 * 60_000), wholeSecondUtc(now + 20 * 60_000), /future/i],
    [wholeSecondUtc(now - 26 * 60 * 60_000), wholeSecondUtc(now - 25 * 60 * 60_000), /stale/i],
    [wholeSecondUtc(now - 10 * 60_000), wholeSecondUtc(now - 20 * 60_000), /before/i],
    [wholeSecondUtc(now - 14 * 60 * 60_000), wholeSecondUtc(now - 60_000), /duration/i],
  ];
  for (const [startedAt, completedAt, expected] of cases) {
    const chain = canonicalChain(now);
    const receipt = { ...chain.receipt, startedAt, completedAt };
    assert.throws(() => validatePure(chain, { receipt, nowMs: now }), expected);
  }
});

test('receipt recursively rejects raw URL, hostname, IP, ID, body, token, DSN and secret fields', () => {
  for (const field of ['url', 'hostname', 'ip', 'zoneId', 'body', 'accessToken', 'dsn', 'credential', 'secret']) {
    const chain = canonicalChain();
    const receipt = structuredClone(chain.receipt);
    receipt.gates.providerOutage[field] = 'forbidden';
    assert.throws(() => validatePure(chain, { receipt }), /forbidden raw field/i, field);
  }
});

test('CLI requires a canonical single-link 0600 rehearsal manifest before trust-root use', (t) => {
  const missing = fixture(t);
  const missingResult = spawnSync('/bin/bash', ['-p',
    missing.scriptPath,
    '--expected-sha', expectedSha,
    '--receipt', missing.receiptPath,
    '--signature', missing.signaturePath,
    '--approval', missing.approvalPath,
    '--image-manifest', missing.imageManifestPath,
    '--allowed-signers', missing.signer.allowedSigners,
  ], { encoding: 'utf8', env: process.env });
  assert.equal(missingResult.status, 2);
  assert.match(missingResult.stderr, /--rehearsal-manifest.*required/i);

  const missingDefinitions = fixture(t);
  const missingDefinitionsResult = spawnSync('/bin/bash', ['-p',
    missingDefinitions.scriptPath,
    '--expected-sha', expectedSha,
    '--receipt', missingDefinitions.receiptPath,
    '--signature', missingDefinitions.signaturePath,
    '--approval', missingDefinitions.approvalPath,
    '--rehearsal-manifest', missingDefinitions.rehearsalManifestPath,
    '--application-config', missingDefinitions.applicationConfigPath,
    '--image-manifest', missingDefinitions.imageManifestPath,
    '--cleanup-evidence', missingDefinitions.cleanupEvidencePath,
    '--allowed-signers', missingDefinitions.signer.allowedSigners,
  ], { encoding: 'utf8', env: process.env });
  assert.equal(missingDefinitionsResult.status, 2);
  assert.match(missingDefinitionsResult.stderr, /--definitions-manifest.*required/i);

  const missingArtifact = fixture(t);
  const missingArtifactResult = spawnSync('/bin/bash', ['-p',
    missingArtifact.scriptPath,
    '--expected-sha', expectedSha,
    '--receipt', missingArtifact.receiptPath,
    '--signature', missingArtifact.signaturePath,
    '--approval', missingArtifact.approvalPath,
    '--rehearsal-manifest', missingArtifact.rehearsalManifestPath,
    '--application-config', missingArtifact.applicationConfigPath,
    '--image-manifest', missingArtifact.imageManifestPath,
    '--definitions-manifest', missingArtifact.definitionsManifestPath,
    '--cleanup-evidence', missingArtifact.cleanupEvidencePath,
    '--allowed-signers', missingArtifact.signer.allowedSigners,
  ], { encoding: 'utf8', env: process.env });
  assert.equal(missingArtifactResult.status, 2);
  assert.match(missingArtifactResult.stderr, /--definitions-artifact.*required/i);

  const symlinked = fixture(t);
  const link = path.join(symlinked.directory, 'rehearsal-link.json');
  fs.symlinkSync(symlinked.rehearsalManifestPath, link);
  let result = run(symlinked, { rehearsalManifestPath: link });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /rehearsal manifest.*regular|rehearsal manifest.*symlink|rehearsal manifest.*canonical/i);

  const permissive = fixture(t);
  fs.chmodSync(permissive.rehearsalManifestPath, 0o640);
  result = run(permissive);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /rehearsal manifest.*0600/i);

  const hardLinked = fixture(t);
  fs.linkSync(hardLinked.rehearsalManifestPath, `${hardLinked.rehearsalManifestPath}.alias`);
  result = run(hardLinked);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /rehearsal manifest.*exactly one link/i);

  const aliasedParent = fixture(t);
  const parentAlias = path.join(aliasedParent.directory, 'alias');
  fs.symlinkSync('.', parentAlias);
  result = run(aliasedParent, {
    rehearsalManifestPath: path.join(parentAlias, path.basename(aliasedParent.rehearsalManifestPath)),
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /rehearsal manifest.*canonical/i);
});

test('CLI definitions artifact must be canonical, single-link 0600 and byte-bound', (t) => {
  const missing = fixture(t);
  fs.rmSync(missing.definitionsArtifactPath);
  let result = run(missing);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /definitions artifact.*regular|definitions artifact.*read|definitions artifact.*canonical/i);

  const symlinked = fixture(t);
  const symlink = path.join(symlinked.directory, 'definitions-link.cvd');
  fs.symlinkSync(symlinked.definitionsArtifactPath, symlink);
  result = run(symlinked, { definitionsArtifactPath: symlink });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /definitions artifact.*symlink|definitions artifact.*canonical|definitions artifact.*regular/i);

  const hardLinked = fixture(t);
  fs.linkSync(hardLinked.definitionsArtifactPath, `${hardLinked.definitionsArtifactPath}.alias`);
  result = run(hardLinked);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /definitions artifact.*exactly one link/i);

  const permissive = fixture(t);
  fs.chmodSync(permissive.definitionsArtifactPath, 0o640);
  result = run(permissive);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /definitions artifact.*0600/i);

});

test('CLI rejects sparse oversized 0600 single-link artifacts at their exact byte caps', (t) => {
  const cases = [
    ['receiptPath', 256 * 1024, /receipt.*byte bound|receipt.*size/i],
    ['signaturePath', 64 * 1024, /signature.*byte bound|signature.*size/i],
    ['approvalPath', 64 * 1024, /approval.*byte bound|approval.*size/i],
    ['rehearsalManifestPath', 1024 * 1024, /rehearsal manifest.*byte bound|rehearsal manifest.*size/i],
    ['imageManifestPath', 256 * 1024, /image manifest.*byte bound|image manifest.*size/i],
    ['definitionsManifestPath', 256 * 1024, /definitions manifest.*byte bound|definitions manifest.*size/i],
    ['definitionsArtifactPath', 256 * 1024 * 1024, /definitions artifact.*byte bound|definitions artifact.*size/i],
    ['cleanupEvidencePath', 256 * 1024, /cleanup evidence.*byte bound|cleanup evidence.*size/i],
  ];
  for (const [key, cap, expected] of cases) {
    const item = fixture(t);
    const descriptor = fs.openSync(item[key], 'r+');
    fs.ftruncateSync(descriptor, cap + 1);
    fs.closeSync(descriptor);
    fs.chmodSync(item[key], 0o600);
    const stat = fs.statSync(item[key]);
    assert.equal(stat.nlink, 1, key);
    assert.equal(stat.mode & 0o777, 0o600, key);
    const result = run(item);
    assert.equal(result.status, 1, `${key}: ${result.stderr}`);
    assert.match(result.stderr, expected, key);
    assert.doesNotMatch(result.stdout, /STAGING_GATE_RECEIPT_VALID/, key);
  }
});

test('CLI concurrent artifact growth fails closed and the verifier source binds every exact cap', async (t) => {
  const item = fixture(t);
  const mutator = require('node:child_process').spawn(process.execPath, ['-e', `
    const fs=require('node:fs');
    const file=process.argv[1];
    const deadline=Date.now()+10000;
    while(Date.now()<deadline){fs.appendFileSync(file,Buffer.alloc(4096,0x61));}
  `, item.receiptPath], { stdio: 'ignore' });
  const mutatorClosed = new Promise((resolve, reject) => {
    mutator.once('close', resolve);
    mutator.once('error', reject);
  });
  const stopMutator = async () => {
    if (mutator.exitCode === null && mutator.signalCode === null) mutator.kill('SIGKILL');
    await mutatorClosed;
  };
  let mutatorStopped = false;
  t.after(async () => {
    if (!mutatorStopped) await stopMutator();
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  let result;
  try {
    result = run(item);
  } finally {
    await stopMutator();
    mutatorStopped = true;
  }
  assert.equal(result.status, 1, result.stderr);
  assert.doesNotMatch(result.stdout, /STAGING_GATE_RECEIPT_VALID/);
  assert.notEqual(mutator.signalCode, null);

  const shell = fs.readFileSync(script, 'utf8');
  for (const required of [
    "readBoundFile(receiptPath, 'receipt', requirePrivateEvidence, 256 * 1024)",
    "readBoundFile(signaturePath, 'detached SSH signature', requirePrivateEvidence, 64 * 1024)",
    "readBoundFile(approvalPath, 'approval', requirePrivateEvidence, 64 * 1024)",
    "'rehearsal manifest',\n  requirePrivateEvidence,\n  1024 * 1024,",
    "readBoundFile(imageManifestPath, 'image manifest', requirePrivateEvidence, 256 * 1024)",
    "readBoundFile(definitionsManifestPath, 'definitions manifest', requirePrivateEvidence, 256 * 1024)",
    "readBoundFile(definitionsArtifactPath, 'definitions artifact', requirePrivateEvidence, 256 * 1024 * 1024)",
    "readBoundFile(cleanupEvidencePath, 'cleanup evidence', requirePrivateEvidence, 256 * 1024)",
    "'trusted allowed-signers file',\n  requireTrustedAllowedSigners,\n  64 * 1024,",
  ]) assert.ok(shell.includes(required), required);
  assert.doesNotMatch(shell, /fs\.readFileSync\(descriptor\)/);
});

test('CLI concurrent definitions artifact growth fails closed before signature acceptance', { timeout: 45000 }, async (t) => {
  const item = fixture(t);
  const descriptor = fs.openSync(item.definitionsArtifactPath, 'r+');
  fs.ftruncateSync(descriptor, 16 * 1024 * 1024);
  fs.closeSync(descriptor);
  const mutator = require('node:child_process').spawn(process.execPath, ['-e', `
    const fs=require('node:fs');
    const file=process.argv[1];
    const descriptor=fs.openSync(file,'r+');
    const size=fs.fstatSync(descriptor).size;
    const byte=Buffer.from([0x61]);
    fs.writeSync(1,Buffer.from('READY\\n'));
    while(true){
      fs.writeSync(descriptor,byte,0,1,size-1);
      fs.ftruncateSync(descriptor,size+1);
      fs.ftruncateSync(descriptor,size);
    }
  `, item.definitionsArtifactPath], { stdio: ['ignore', 'pipe', 'ignore'] });
  const mutatorReady = new Promise((resolve, reject) => {
    mutator.stdout.once('data', resolve);
    mutator.once('error', reject);
  });
  const mutatorClosed = new Promise((resolve, reject) => {
    mutator.once('close', resolve);
    mutator.once('error', reject);
  });
  const stopMutator = async () => {
    if (mutator.exitCode === null && mutator.signalCode === null) mutator.kill('SIGKILL');
    await mutatorClosed;
  };
  let mutatorStopped = false;
  t.after(async () => {
    if (!mutatorStopped) await stopMutator();
  });
  await mutatorReady;
  let result;
  try {
    result = run(item);
  } finally {
    await stopMutator();
    mutatorStopped = true;
  }
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /definitions artifact.*(?:byte bound|size|grew|changed|safely read)/i);
  assert.doesNotMatch(result.stdout, /STAGING_GATE_RECEIPT_VALID/);
  assert.notEqual(mutator.signalCode, null);
});

test('CLI rejects every duplicate option before verifier execution', (t) => {
  const item = fixture(t);
  const result = spawnSync('/bin/bash', ['-p', item.scriptPath,
    '--expected-sha', expectedSha,
    '--expected-sha', expectedSha,
    '--receipt', item.receiptPath,
    '--signature', item.signaturePath,
    '--approval', item.approvalPath,
    '--rehearsal-manifest', item.rehearsalManifestPath,
    '--application-config', item.applicationConfigPath,
    '--image-manifest', item.imageManifestPath,
    '--definitions-manifest', item.definitionsManifestPath,
    '--cleanup-evidence', item.cleanupEvidencePath,
    '--allowed-signers', item.signer.allowedSigners,
  ], { encoding: 'utf8', env: process.env });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--expected-sha may be supplied only once/i);
  assert.doesNotMatch(result.stdout, /STAGING_GATE_RECEIPT_VALID/);

  const duplicateArtifact = spawnSync('/bin/bash', ['-p', item.scriptPath,
    '--expected-sha', expectedSha,
    '--receipt', item.receiptPath,
    '--signature', item.signaturePath,
    '--approval', item.approvalPath,
    '--rehearsal-manifest', item.rehearsalManifestPath,
    '--application-config', item.applicationConfigPath,
    '--image-manifest', item.imageManifestPath,
    '--definitions-manifest', item.definitionsManifestPath,
    '--definitions-artifact', item.definitionsArtifactPath,
    '--definitions-artifact', item.definitionsArtifactPath,
    '--cleanup-evidence', item.cleanupEvidencePath,
    '--allowed-signers', item.signer.allowedSigners,
  ], { encoding: 'utf8', env: process.env });
  assert.equal(duplicateArtifact.status, 2);
  assert.match(duplicateArtifact.stderr, /--definitions-artifact may be supplied only once/i);
  assert.doesNotMatch(duplicateArtifact.stdout, /STAGING_GATE_RECEIPT_VALID/);
});

test('unsigned receipt and untrusted non-root allowed-signers input fail closed', (t) => {
  const unsigned = fixture(t);
  fs.rmSync(unsigned.signaturePath);
  let result = run(unsigned);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /signature.*regular|signature.*read|signature.*canonical/i);

  const untrusted = fixture(t);
  result = run(untrusted);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /allowed-signers.*root-owned|trusted.*root/i);
});

test('CLI rejects a caller-selected allowed-signers trust root before verification', (t) => {
  const item = fixture(t);
  const alternateDirectory = path.join(item.directory, 'alternate-trust');
  fs.mkdirSync(alternateDirectory, { mode: 0o700 });
  const alternate = createSigner(alternateDirectory);
  const result = run(item, { allowedSigners: alternate.allowedSigners });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /allowed-signers.*exact trusted path/i);
  assert.doesNotMatch(result.stdout, /STAGING_GATE_RECEIPT_VALID/);
});

test('verifier rejects symlink invocation and ignores caller Node/PATH preload hooks', (t) => {
  const symlinked = fixture(t);
  const scriptLink = path.join(symlinked.directory, 'verifier-link.sh');
  fs.symlinkSync(symlinked.scriptPath, scriptLink);
  let result = run(symlinked, { scriptPath: scriptLink });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /must not be invoked through a symlink/i);

  const hostile = fixture(t);
  const attackerDirectory = path.join(hostile.directory, 'attacker-bin');
  const marker = path.join(hostile.directory, 'caller-node-ran');
  fs.mkdirSync(attackerDirectory, { mode: 0o700 });
  fs.writeFileSync(
    path.join(attackerDirectory, 'node'),
    `#!/bin/sh\nprintf owned > ${JSON.stringify(marker)}\nprintf 'STAGING_GATE_RECEIPT_VALID fake\\n'\nexit 0\n`,
    { mode: 0o700 },
  );
  const preload = path.join(hostile.directory, 'preload.cjs');
  fs.writeFileSync(preload, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'preloaded');\n`);
  const bashPreload = path.join(hostile.directory, 'bash-preload.sh');
  fs.writeFileSync(
    bashPreload,
    `printf bash-preloaded > ${JSON.stringify(marker)}\nprintf 'STAGING_GATE_RECEIPT_VALID fake\\n'\nexit 0\n`,
    { mode: 0o600 },
  );
  result = run(hostile, {
    env: {
      BASH_ENV: bashPreload,
      NODE_OPTIONS: `--require=${preload}`,
      PATH: `${attackerDirectory}:${process.env.PATH}`,
    },
  });
  assert.equal(fs.existsSync(marker), false);
  assert.doesNotMatch(result.stdout, /STAGING_GATE_RECEIPT_VALID fake/);

  const tamperedNode = fixture(t);
  fs.appendFileSync(tamperedNode.nodeCandidate, '\n# changed\n');
  result = run(tamperedNode);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /pinned root-owned Node\.js 22\.13\.0.*trust digest/i);
  assert.doesNotMatch(result.stdout, /STAGING_GATE_RECEIPT_VALID/);
});

test('production CLI has no trust-root test seam and verifier source performs bound read-only chain validation', () => {
  const shell = fs.readFileSync(script, 'utf8');
  const validator = fs.readFileSync(validatorPath, 'utf8');
  for (const required of [
    'rehearsalManifestPath,',
    "'rehearsal manifest'",
    'O_NOFOLLOW',
    "fstatSync(descriptor, { bigint: true })",
    'realpathSync.native(file) !== file',
    'stat.nlink !== 1n',
    "['-Y', 'verify'",
    "'-n', 'neryth-staging-gate'",
    'rehearsalManifestBytes',
  ]) assert.ok(shell.includes(required), required);
  for (const forbidden of ['--test-allowed-signers', 'TEST_SENTINEL', 'TEST_MODE', 'NERYTH_STAGING_GATE_TEST']) {
    assert.equal(shell.includes(forbidden), false, forbidden);
  }
  assert.match(validator, /approval\.schemaVersion === 2/);
  assert.match(validator, /rehearsalManifest\.schemaVersion === 6/);
  assert.match(validator, /executionContract\.target\.targetIp === '127\.0\.0\.1'/);
  assert.match(validator, /rehearsalManifestSha256/);
  assert.doesNotMatch(validator, /require\.main|process\.argv|node:fs|STAGING_GATE_RECEIPT_VALID/);
});

test('verifier rejects receipt v1 boolean cleanup because receipt v2 binds cleanup bytes and exact counts', () => {
  const chain = canonicalChain();
  const legacy = structuredClone(chain.receipt);
  legacy.schemaVersion = 1;
  legacy.cleanup = {
    ephemeralResourcesZero: true,
    stagingTestDataRemoved: true,
    providerFixturesRevoked: true,
  };
  delete legacy.cleanupEvidenceSha256;
  delete legacy.journalSha256;
  delete legacy.beforeInventorySha256;
  delete legacy.afterInventorySha256;
  assert.throws(() => validatePure(chain, { receipt: legacy }), /receipt.*v2|cleanup.*hash|cleanup.*schema|top-level schema/i,
    'the independent verifier must reject a v1 receipt whose cleanup is three hardcoded booleans');
});
