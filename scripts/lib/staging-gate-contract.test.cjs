'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const contract = require('./staging-gate-contract.cjs');

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function writeCanonical(file, value, mode = 0o600) {
  const bytes = Buffer.from(`${JSON.stringify(value)}\n`);
  fs.writeFileSync(file, bytes, { mode });
  fs.chmodSync(file, mode);
  return { bytes, sha256: sha256(bytes) };
}

function credentialSecret({ gate, input, targetSha256, token = 'fixture-secret-token-0123456789abcdef' }) {
  return {
    schemaVersion: 1,
    scope: 'neryth-production-like-staging-credential-secret',
    gate,
    input,
    targetSha256,
    credentialClass: 'staging-only-opaque-token',
    secretMaterialBase64: Buffer.from(token, 'ascii').toString('base64'),
  };
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-staging-contract-'));
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceSha = 'a'.repeat(40);
  const runId = '20260814T010203Z-contract';
  const imagePath = path.join(root, 'images.json');
  const image = writeCanonical(imagePath, {
    version: 1,
    sha: sourceSha,
    images: {
      backend: `sha256:${'b'.repeat(64)}`,
      frontend: `sha256:${'c'.repeat(64)}`,
      worker: `sha256:${'d'.repeat(64)}`,
    },
  });
  const stateDirectory = path.join(root, 'neryth-staging-state');
  fs.mkdirSync(stateDirectory, { mode: 0o700 });
  const target = {
    environment: 'staging',
    hostname: 'api.staging.example.invalid',
    targetIp: '127.0.0.1',
    stateDirectory,
    composeProject: 'neryth-staging-contract',
    cloudflareParentZone: 'example.invalid',
    sentryOrganization: 'neryth',
    sentryProject: 'neryth-staging',
  };
  const targetSha256 = sha256(Buffer.from(`${JSON.stringify(target)}\n`));
  const adapters = {};
  for (const gate of contract.GATE_DEFINITIONS) {
    const executablePath = path.join(root, `${gate.slug}.sh`);
    const executableBytes = Buffer.from('#!/bin/sh\nexit 0\n');
    fs.writeFileSync(executablePath, executableBytes, { mode: 0o700 });
    fs.chmodSync(executablePath, 0o700);
    const configPath = path.join(root, `${gate.slug}.config.json`);
    const inputs = {};
    for (const inputKey of gate.inputKeys) {
      const inputPath = path.join(root, `${gate.slug}-${inputKey}-staging.input`);
      const input = writeCanonical(inputPath, credentialSecret({
        gate: gate.slug,
        input: inputKey,
        targetSha256,
        token: `fixture-secret-token-${sha256(Buffer.from(`${gate.slug}:${inputKey}`)).slice(0, 32)}`,
      }));
      inputs[inputKey] = { path: inputPath, sha256: input.sha256 };
    }
    const config = writeCanonical(configPath, {
      schemaVersion: 2,
      scope: contract.ADAPTER_CONFIG_SCOPE,
      gate: gate.slug,
      target,
      inputs,
    });
    adapters[gate.key] = {
      executablePath,
      executableSha256: sha256(executableBytes),
      configPath,
      configSha256: config.sha256,
    };
  }
  const signingKeyPath = path.join(root, 'signing-key');
  const signingBytes = Buffer.from('-----BEGIN OPENSSH PRIVATE KEY-----\nfixture\n-----END OPENSSH PRIVATE KEY-----\n');
  fs.writeFileSync(signingKeyPath, signingBytes, { mode: 0o600 });
  fs.chmodSync(signingKeyPath, 0o600);
  const rehearsalPath = path.join(root, 'rehearsal.json');
  const rehearsal = writeCanonical(rehearsalPath, {
    schemaVersion: 2,
    scope: 'neryth-production-like-staging-rehearsal',
    run: { id: runId },
    source: { sha: sourceSha },
    image: { manifestPath: imagePath, manifestSha256: image.sha256 },
    target,
    adapters,
    signing: { privateKeyPath: signingKeyPath, privateKeySha256: sha256(signingBytes) },
  });
  const approvalPath = path.join(root, 'approval.json');
  writeCanonical(approvalPath, {
    schemaVersion: 2,
    decision: 'STAGING_REHEARSAL_APPROVED',
    scope: 'neryth-production-like-staging',
    target: 'staging',
    sourceSha,
    runId,
    rehearsalManifestSha256: rehearsal.sha256,
    gates: contract.GATE_DEFINITIONS.map((gate) => gate.slug),
  });
  return {
    adapters,
    approvalPath,
    imagePath,
    rehearsalPath,
    root,
    runId,
    sourceSha,
    stateDirectory,
    target,
  };
}

test('approval v2 binds canonical rehearsal v2 which binds the exact image manifest', (t) => {
  const item = fixture(t);
  const result = contract.loadExecutionContract({
    approvalPath: item.approvalPath,
    rehearsalManifestPath: item.rehearsalPath,
    expectedSha: item.sourceSha,
    runId: item.runId,
    environment: {},
  });
  assert.equal(result.approval.value.schemaVersion, 2);
  assert.equal(result.manifest.value.schemaVersion, 2);
  assert.equal(result.image.path, item.imagePath);
  assert.equal(result.adapters.length, 8);
  assert.equal(result.target.environment, 'staging');
  assert.deepEqual(result.adapters[0].config.value.target, result.target);
});

test('legacy rehearsal manifest v1 and adapter config v1 are rejected on the execution path', (t) => {
  for (const legacy of ['manifest', 'config']) {
    const item = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
    if (legacy === 'manifest') {
      manifest.schemaVersion = 1;
    } else {
      const configPath = manifest.adapters.backupRestore.configPath;
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      config.schemaVersion = 1;
      manifest.adapters.backupRestore.configSha256 = writeCanonical(configPath, config).sha256;
    }
    const manifestBinding = writeCanonical(item.rehearsalPath, manifest);
    const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
    approval.rehearsalManifestSha256 = manifestBinding.sha256;
    writeCanonical(item.approvalPath, approval);

    assert.throws(() => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    }), /schemaVersion|schema|v2/i, legacy);
  }
});

test('target uses the exact ordered v2 provider scope schema', (t) => {
  const item = fixture(t);
  assert.deepEqual(Object.keys(item.target), [
    'environment', 'hostname', 'targetIp', 'stateDirectory', 'composeProject',
    'cloudflareParentZone', 'sentryOrganization', 'sentryProject',
  ]);
  assert.doesNotThrow(() => contract.validateTarget(item.target));

  const reordered = {
    hostname: item.target.hostname,
    environment: item.target.environment,
    targetIp: item.target.targetIp,
    stateDirectory: item.target.stateDirectory,
    composeProject: item.target.composeProject,
    cloudflareParentZone: item.target.cloudflareParentZone,
    sentryOrganization: item.target.sentryOrganization,
    sentryProject: item.target.sentryProject,
  };
  assert.throws(() => contract.validateTarget(reordered), /exact schema/i);
});

test('target IP accepts only the exact IPv4 loopback origin string', (t) => {
  const item = fixture(t);
  assert.doesNotThrow(() => contract.validateTarget(item.target));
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
    assert.throws(
      () => contract.validateTarget({ ...item.target, targetIp }),
      /exact loopback origin 127\.0\.0\.1/i,
      targetIp,
    );
  }
});

test('execution contract rejects every non-exact-loopback manifest target before adapter config use', (t) => {
  for (const targetIp of [
    '186.240.150.172', '86.105.4.244', '203.0.113.77', '127.0.0.2', '::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '127.000.000.001',
  ]) {
    const item = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
    manifest.target.targetIp = targetIp;
    const manifestBinding = writeCanonical(item.rehearsalPath, manifest);
    const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
    approval.rehearsalManifestSha256 = manifestBinding.sha256;
    writeCanonical(item.approvalPath, approval);

    assert.throws(() => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    }), /exact loopback origin 127\.0\.0\.1/i, targetIp);
  }
});

test('hostname must be a strict staging child of the exact Cloudflare parent zone', (t) => {
  const item = fixture(t);
  for (const target of [
    { ...item.target, hostname: item.target.cloudflareParentZone },
    { ...item.target, hostname: 'api.staging.evil-example.invalid' },
    { ...item.target, cloudflareParentZone: '*.example.invalid' },
  ]) {
    assert.throws(
      () => contract.validateTarget(target),
      /hostname|parent zone|strict staging child/i,
      JSON.stringify(target),
    );
  }
});

test('Sentry organization is canonical and the project is staging-only', (t) => {
  const item = fixture(t);
  for (const [field, value] of [
    ['sentryOrganization', 'Neryth'],
    ['sentryOrganization', 'https://sentry.io/neryth'],
    ['sentryProject', 'neryth'],
    ['sentryProject', 'neryth-production'],
  ]) {
    assert.throws(
      () => contract.validateTarget({ ...item.target, [field]: value }),
      /Sentry|staging|project|organization/i,
      `${field}=${value}`,
    );
  }
});

test('every adapter config independently repeats the exact authoritative target descriptor', (t) => {
  const item = fixture(t);
  const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
  const configPath = manifest.adapters.failedDeploy.configPath;
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  config.target.hostname = 'api.staging-attacker.example.invalid';
  const updatedConfig = writeCanonical(configPath, config);
  manifest.adapters.failedDeploy.configSha256 = updatedConfig.sha256;
  const updatedManifest = writeCanonical(item.rehearsalPath, manifest);
  const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
  approval.rehearsalManifestSha256 = updatedManifest.sha256;
  writeCanonical(item.approvalPath, approval);

  assert.throws(() => contract.loadExecutionContract({
    approvalPath: item.approvalPath,
    rehearsalManifestPath: item.rehearsalPath,
    expectedSha: item.sourceSha,
    runId: item.runId,
    environment: {},
  }), /failed-deploy.*target descriptor.*rehearsal manifest/i);
});

test('every v2 provider selector participates in exact manifest-config target parity', (t) => {
  const alternateValues = {
    cloudflareParentZone: 'attacker.invalid',
    sentryOrganization: 'attacker-org',
    sentryProject: 'attacker-staging',
  };
  for (const [field, value] of Object.entries(alternateValues)) {
    const item = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
    const configPath = manifest.adapters.cloudflareWaf.configPath;
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    config.target[field] = value;
    if (field === 'cloudflareParentZone') config.target.hostname = 'api.staging.attacker.invalid';
    const updatedConfig = writeCanonical(configPath, config);
    manifest.adapters.cloudflareWaf.configSha256 = updatedConfig.sha256;
    const updatedManifest = writeCanonical(item.rehearsalPath, manifest);
    const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
    approval.rehearsalManifestSha256 = updatedManifest.sha256;
    writeCanonical(item.approvalPath, approval);

    assert.throws(() => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    }), /cloudflare-waf.*target descriptor.*rehearsal manifest/i, field);
  }
});

test('adapter inputs use a gate-specific credential-only allowlist with bound files', (t) => {
  const item = fixture(t);
  const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
  const configPath = manifest.adapters.secretRotation.configPath;
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  config.inputs.dockerContext = 'production';
  const updatedConfig = writeCanonical(configPath, config);
  manifest.adapters.secretRotation.configSha256 = updatedConfig.sha256;
  const updatedManifest = writeCanonical(item.rehearsalPath, manifest);
  const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
  approval.rehearsalManifestSha256 = updatedManifest.sha256;
  writeCanonical(item.approvalPath, approval);

  assert.throws(() => contract.loadExecutionContract({
    approvalPath: item.approvalPath,
    rehearsalManifestPath: item.rehearsalPath,
    expectedSha: item.sourceSha,
    runId: item.runId,
    environment: {},
  }), /exact credential-only allowlist/i);
});

test('credential content rejects production selectors, structured routing and non-secret shapes before adapters', (t) => {
  const mutations = [
    ['dsn', 'postgresql://prod.example.invalid/neryth'],
    ['hostname', 'prod.example.invalid.example.invalid'],
    ['ip', '86.105.4.3-opaque-token-padding-123456789'],
    ['zone', 'zone-primary-opaque-secret-token-1234567890'],
    ['account', 'prod-account-12345678901234567890'],
    ['endpoint', 'api-endpoint-production-1234567890'],
    ['extra-key', null],
    ['nested-selector', null],
    ['array-selector', null],
    ['top-level-string', null],
  ];
  for (const [mutation, token] of mutations) {
    const item = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
    const adapter = manifest.adapters.cloudflareWaf;
    const config = JSON.parse(fs.readFileSync(adapter.configPath, 'utf8'));
    const inputKey = 'cloudflareCredential';
    const inputPath = config.inputs[inputKey].path;
    const targetSha256 = sha256(Buffer.from(`${JSON.stringify(manifest.target)}\n`));
    let credential = credentialSecret({
      gate: 'cloudflare-waf', input: inputKey, targetSha256, token: token || undefined,
    });
    if (mutation === 'extra-key') credential.endpoint = 'prod.example.invalid';
    if (mutation === 'nested-selector') credential.secretMaterialBase64 = { endpoint: 'prod.example.invalid' };
    if (mutation === 'array-selector') credential.secretMaterialBase64 = ['prod.example.invalid'];
    if (mutation === 'top-level-string') credential = 'postgresql://prod.example.invalid/neryth';
    const credentialBinding = writeCanonical(inputPath, credential);
    config.inputs[inputKey].sha256 = credentialBinding.sha256;
    const configBinding = writeCanonical(adapter.configPath, config);
    manifest.adapters.cloudflareWaf.configSha256 = configBinding.sha256;
    const manifestBinding = writeCanonical(item.rehearsalPath, manifest);
    const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
    approval.rehearsalManifestSha256 = manifestBinding.sha256;
    writeCanonical(item.approvalPath, approval);

    assert.throws(() => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    }), /credential|secret|selector|schema|staging-only/i, mutation);
  }
});

test('approval v1, hash drift, extra fields and noncanonical bytes fail closed', (t) => {
  for (const mutation of ['v1', 'hash', 'extra', 'pretty']) {
    const item = fixture(t);
    const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
    if (mutation === 'v1') approval.schemaVersion = 1;
    if (mutation === 'hash') approval.rehearsalManifestSha256 = '0'.repeat(64);
    if (mutation === 'extra') approval.unreviewed = true;
    const bytes = mutation === 'pretty'
      ? `${JSON.stringify(approval, null, 2)}\n`
      : `${JSON.stringify(approval)}\n`;
    fs.writeFileSync(item.approvalPath, bytes, { mode: 0o600 });
    assert.throws(() => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    }), /approval|canonical|schema|hash/i, mutation);
  }
});

test('ambient staging, Docker, Compose, database, provider and credential variables are rejected', () => {
  for (const name of [
    'NERYTH_STAGING_HOSTNAME', 'STAGING_TARGET', 'DOCKER_HOST', 'COMPOSE_PROJECT_NAME',
    'DATABASE_URL', 'PAYMENT_PROVIDER_KEY', 'AWS_CREDENTIAL_FILE',
  ]) {
    assert.throws(
      () => contract.rejectAmbientEnvironment({ SAFE: 'ok', [name]: 'ambient' }),
      new RegExp(name, 'i'),
      name,
    );
  }
  assert.doesNotThrow(() => contract.rejectAmbientEnvironment({ HOME: '/tmp', LANG: 'C', PATH: '/usr/bin:/bin' }));
});

test('private inputs reject symlinks, hard links, permissive modes and symlink ancestors', (t) => {
  const item = fixture(t);
  const regular = path.join(item.root, 'regular.json');
  fs.writeFileSync(regular, '{}\n', { mode: 0o600 });
  fs.chmodSync(regular, 0o600);
  const symlink = path.join(item.root, 'symlink.json');
  fs.symlinkSync(regular, symlink);
  assert.throws(() => contract.readBoundFile(symlink, { label: 'fixture', mode: 0o600 }), /symlink|canonical/i);

  const hardlink = path.join(item.root, 'hardlink.json');
  fs.linkSync(regular, hardlink);
  assert.throws(() => contract.readBoundFile(regular, { label: 'fixture', mode: 0o600 }), /one link|link count/i);

  fs.rmSync(hardlink);
  fs.chmodSync(regular, 0o640);
  assert.throws(() => contract.readBoundFile(regular, { label: 'fixture', mode: 0o600 }), /0600|mode/i);

  const realParent = path.join(item.root, 'real-parent');
  const linkedParent = path.join(item.root, 'linked-parent');
  fs.mkdirSync(realParent, { mode: 0o700 });
  fs.symlinkSync(realParent, linkedParent);
  const nested = path.join(realParent, 'nested.json');
  fs.writeFileSync(nested, '{}\n', { mode: 0o600 });
  assert.throws(
    () => contract.readBoundFile(path.join(linkedParent, 'nested.json'), { label: 'fixture', mode: 0o600 }),
    /canonical|symlink/i,
  );
});

test('adapter executable rejects a group/world-writable non-sticky ancestor before spawn', (t) => {
  const item = fixture(t);
  const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
  const original = manifest.adapters.backupRestore.executablePath;
  const unsafeDirectory = path.join(item.root, 'unsafe-adapter-parent');
  fs.mkdirSync(unsafeDirectory, { mode: 0o777 });
  fs.chmodSync(unsafeDirectory, 0o777);
  const moved = path.join(unsafeDirectory, path.basename(original));
  fs.renameSync(original, moved);
  manifest.adapters.backupRestore.executablePath = moved;
  const manifestBinding = writeCanonical(item.rehearsalPath, manifest);
  const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
  approval.rehearsalManifestSha256 = manifestBinding.sha256;
  writeCanonical(item.approvalPath, approval);

  assert.throws(() => contract.loadExecutionContract({
    approvalPath: item.approvalPath,
    rehearsalManifestPath: item.rehearsalPath,
    expectedSha: item.sourceSha,
    runId: item.runId,
    environment: {},
  }), /backup-restore executable ancestor.*untrusted rename|replacement/i);
});

test('adapter executables must be current-owner executable, immutable-path and non-writable by group or other', (t) => {
  const item = fixture(t);
  const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
  const executable = manifest.adapters.backupRestore.executablePath;
  fs.chmodSync(executable, 0o720);
  assert.throws(() => contract.loadExecutionContract({
    approvalPath: item.approvalPath,
    rehearsalManifestPath: item.rehearsalPath,
    expectedSha: item.sourceSha,
    runId: item.runId,
    environment: {},
  }), /executable|group|world|writable|mode/i);
});

test('production-like target aliases and the production IP are rejected from the sole manifest target', (t) => {
  for (const [field, value] of [
    ['environment', 'production'],
    ['hostname', 'app.neryth.com'],
    ['targetIp', '86.105.4.3'],
    ['composeProject', 'neryth-production'],
    ['cloudflareParentZone', 'https://example.invalid'],
    ['sentryProject', 'neryth-production'],
  ]) {
    const item = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
    manifest.target[field] = value;
    const updated = writeCanonical(item.rehearsalPath, manifest);
    const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
    approval.rehearsalManifestSha256 = updated.sha256;
    writeCanonical(item.approvalPath, approval);
    assert.throws(() => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    }), /staging|production|target|hostname|IP|compose|zone/i, `${field}=${value}`);
  }
});
