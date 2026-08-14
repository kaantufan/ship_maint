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

function externalProviders() {
  const cloudflareAccountId = '1'.repeat(32);
  return {
    mail: {
      provider: 'cloudflare-email',
      accountId: cloudflareAccountId,
      senderAddress: 'gate@staging.example.invalid',
      testRecipientAddress: 'receipt@staging.example.invalid',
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
    cloudflareAccountId: '1'.repeat(32),
    sentryOrganization: 'neryth',
    sentryProject: 'neryth-staging',
    sentryProjectId: '4501234567890123',
    externalProviders: externalProviders(),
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
      schemaVersion: 3,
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
  const forbiddenSecretDigestsPath = path.join(root, 'staging-forbidden-secret-digests.json');
  const credentialRoles = contract.GATE_DEFINITIONS.flatMap((gate) => gate.inputKeys);
  const forbiddenSecretDigests = writeCanonical(
    forbiddenSecretDigestsPath,
    Object.fromEntries(credentialRoles.map((role, index) => [role, sha256(Buffer.from(`production-secret-${index}`))])),
  );
  const rehearsalPath = path.join(root, 'rehearsal.json');
  const rehearsal = writeCanonical(rehearsalPath, {
    schemaVersion: 3,
    scope: 'neryth-production-like-staging-rehearsal',
    run: { id: runId },
    source: { sha: sourceSha },
    image: { manifestPath: imagePath, manifestSha256: image.sha256 },
    target,
    adapters,
    credentialPolicy: {
      forbiddenSecretDigestsPath,
      forbiddenSecretDigestsSha256: forbiddenSecretDigests.sha256,
    },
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
    forbiddenSecretDigestsPath,
  };
}

function rewriteCredentialToken(item, adapterKey, inputKey, token) {
  const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
  const adapter = manifest.adapters[adapterKey];
  const config = JSON.parse(fs.readFileSync(adapter.configPath, 'utf8'));
  const credentialPath = config.inputs[inputKey].path;
  const credential = JSON.parse(fs.readFileSync(credentialPath, 'utf8'));
  credential.secretMaterialBase64 = Buffer.from(token, 'ascii').toString('base64');
  config.inputs[inputKey].sha256 = writeCanonical(credentialPath, credential).sha256;
  adapter.configSha256 = writeCanonical(adapter.configPath, config).sha256;
  const manifestBinding = writeCanonical(item.rehearsalPath, manifest);
  const approval = JSON.parse(fs.readFileSync(item.approvalPath, 'utf8'));
  approval.rehearsalManifestSha256 = manifestBinding.sha256;
  writeCanonical(item.approvalPath, approval);
}

test('approval v2 binds canonical rehearsal v3 which binds the exact image manifest and credential policy', (t) => {
  const item = fixture(t);
  const result = contract.loadExecutionContract({
    approvalPath: item.approvalPath,
    rehearsalManifestPath: item.rehearsalPath,
    expectedSha: item.sourceSha,
    runId: item.runId,
    environment: {},
  });
  assert.equal(result.approval.value.schemaVersion, 2);
  assert.equal(result.manifest.value.schemaVersion, 3);
  assert.equal(result.image.path, item.imagePath);
  assert.equal(result.adapters.length, 8);
  assert.equal(result.target.environment, 'staging');
  assert.deepEqual(result.adapters[0].config.value.target, result.target);
  assert.equal(result.credentialPolicy.path, item.forbiddenSecretDigestsPath);
  assert.equal(result.adapters.flatMap((adapter) => adapter.inputs).length, 12);
});

test('legacy rehearsal manifest/config v2 and v1 are rejected on the execution path', (t) => {
  for (const legacy of ['manifest-v2', 'manifest-v1', 'config-v2', 'config-v1']) {
    const item = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
    if (legacy.startsWith('manifest')) {
      manifest.schemaVersion = Number(legacy.at(-1));
    } else {
      const configPath = manifest.adapters.backupRestore.configPath;
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      config.schemaVersion = Number(legacy.at(-1));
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
    }), /schemaVersion|schema|v3/i, legacy);
  }
});

test('manifest and config v3 reject missing, extra and reordered top-level fields', (t) => {
  for (const [artifact, mutation] of [
    ['manifest', 'missing'], ['manifest', 'extra'], ['manifest', 'reordered'],
    ['config', 'missing'], ['config', 'extra'], ['config', 'reordered'],
  ]) {
    const item = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
    if (artifact === 'manifest') {
      if (mutation === 'missing') delete manifest.credentialPolicy;
      if (mutation === 'extra') manifest.unreviewed = true;
      if (mutation === 'reordered') {
        const signing = manifest.signing;
        delete manifest.signing;
        const credentialPolicy = manifest.credentialPolicy;
        delete manifest.credentialPolicy;
        manifest.signing = signing;
        manifest.credentialPolicy = credentialPolicy;
      }
    } else {
      const configPath = manifest.adapters.backupRestore.configPath;
      let config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (mutation === 'missing') delete config.target;
      if (mutation === 'extra') config.unreviewed = true;
      if (mutation === 'reordered') {
        config = {
          scope: config.scope,
          schemaVersion: config.schemaVersion,
          gate: config.gate,
          target: config.target,
          inputs: config.inputs,
        };
      }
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
    }), /exact v3 schema|exact adapter config schema/i, `${artifact}-${mutation}`);
  }
});

test('target uses the exact ordered v3 external provider identity schema', (t) => {
  const item = fixture(t);
  assert.deepEqual(Object.keys(item.target), [
    'environment', 'hostname', 'targetIp', 'stateDirectory', 'composeProject',
    'cloudflareParentZone', 'cloudflareAccountId', 'sentryOrganization', 'sentryProject',
    'sentryProjectId', 'externalProviders',
  ]);
  assert.doesNotThrow(() => contract.validateTarget(item.target));

  const reordered = {
    hostname: item.target.hostname,
    environment: item.target.environment,
    targetIp: item.target.targetIp,
    stateDirectory: item.target.stateDirectory,
    composeProject: item.target.composeProject,
    cloudflareParentZone: item.target.cloudflareParentZone,
    cloudflareAccountId: item.target.cloudflareAccountId,
    sentryOrganization: item.target.sentryOrganization,
    sentryProject: item.target.sentryProject,
    sentryProjectId: item.target.sentryProjectId,
    externalProviders: item.target.externalProviders,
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

test('every v3 provider selector participates in exact manifest-config target parity', (t) => {
  const alternateValues = {
    cloudflareParentZone: 'attacker.invalid',
    cloudflareAccountId: '9'.repeat(32),
    sentryOrganization: 'attacker-org',
    sentryProject: 'attacker-staging',
    sentryProjectId: '4509876543210987',
    externalProviders: { ...externalProviders(), ai: { ...externalProviders().ai, projectName: 'attacker-staging' } },
  };
  for (const [field, value] of Object.entries(alternateValues)) {
    const item = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
    const configPath = manifest.adapters.cloudflareWaf.configPath;
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    config.target[field] = value;
    if (field === 'cloudflareParentZone') config.target.hostname = 'api.staging.attacker.invalid';
    if (field === 'cloudflareAccountId') {
      config.target.externalProviders.mail.accountId = value;
      config.target.externalProviders.storage.accountId = value;
    }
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

test('external provider objects are exact ordered identities with account equivalence and no endpoint selector', (t) => {
  const item = fixture(t);
  assert.deepEqual(Object.keys(item.target.externalProviders), ['mail', 'ai', 'storage', 'scanner']);
  assert.deepEqual(Object.keys(item.target.externalProviders.mail), [
    'provider', 'accountId', 'senderAddress', 'testRecipientAddress',
  ]);
  assert.deepEqual(Object.keys(item.target.externalProviders.ai), [
    'provider', 'projectId', 'projectName', 'chatModel', 'embeddingModel',
  ]);
  assert.deepEqual(Object.keys(item.target.externalProviders.storage), [
    'provider', 'accountId', 'accessKeyId', 'bucket', 'region',
  ]);
  assert.deepEqual(Object.keys(item.target.externalProviders.scanner), [
    'provider', 'imageDigest', 'definitionsDigest', 'writerContract',
  ]);
  const plusAliasTarget = structuredClone(item.target);
  plusAliasTarget.externalProviders.mail.testRecipientAddress = 'support.neryth+staging-gate@gmail.com';
  assert.doesNotThrow(() => contract.validateTarget(plusAliasTarget));

  for (const mutate of [
    (target) => { delete target.externalProviders.mail.senderAddress; },
    (target) => { target.externalProviders.ai.endpoint = 'https://api.openai.com'; },
    (target) => { target.externalProviders.storage.accountId = '9'.repeat(32); },
    (target) => { target.externalProviders.mail.accountId = '8'.repeat(32); },
    (target) => { target.externalProviders.mail.provider = 'smtp'; },
    (target) => { target.externalProviders.mail.senderAddress = 'gate@example.invalid'; },
    (target) => { target.externalProviders.mail.testRecipientAddress = 'not-an-email'; },
    (target) => { target.externalProviders.mail.testRecipientAddress = 'billing@customer.com'; },
    (target) => { target.externalProviders.ai.provider = 'other'; },
    (target) => { target.externalProviders.ai.projectId = 'project-unbound'; },
    (target) => { target.externalProviders.ai.projectName = 'neryth-production'; },
    (target) => { target.externalProviders.ai.chatModel = 'gpt-unreviewed'; },
    (target) => { target.externalProviders.ai.embeddingModel = 'embedding-unreviewed'; },
    (target) => { target.externalProviders.storage.provider = 's3'; },
    (target) => { target.externalProviders.storage.accessKeyId = 'unsafe key'; },
    (target) => { target.externalProviders.storage.bucket = 'neryth-production'; },
    (target) => { target.externalProviders.storage.region = 'us-east-1'; },
    (target) => { target.externalProviders.scanner.provider = 'remote-scanner'; },
    (target) => { target.externalProviders.scanner.imageDigest = 'latest'; },
    (target) => { target.externalProviders.scanner.definitionsDigest = target.externalProviders.scanner.imageDigest; },
    (target) => { target.externalProviders.scanner.writerContract = 'arbitrary-writer'; },
    (target) => {
      target.externalProviders = {
        ai: target.externalProviders.ai,
        mail: target.externalProviders.mail,
        storage: target.externalProviders.storage,
        scanner: target.externalProviders.scanner,
      };
    },
  ]) {
    const target = structuredClone(item.target);
    mutate(target);
    assert.throws(() => contract.validateTarget(target), /provider|account|sender|project|bucket|scanner|schema|endpoint/i);
  }
});

test('credential roles accept compatible 32-512 byte opaque provider tokens only', (t) => {
  for (const [adapterKey, inputKey, token, expectedBytes] of [
    ['providerOutage', 'mailApiCredential', 'm'.repeat(32), 32],
    ['providerOutage', 'aiApiCredential', `sk-proj-${'A'.repeat(156)}`, 164],
    ['providerOutage', 'storageSecretCredential', `${'A'.repeat(40)}+/==`, 44],
    ['cloudflareWaf', 'cloudflareApiCredential', 'C'.repeat(512), 512],
  ]) {
    assert.equal(Buffer.byteLength(token, 'ascii'), expectedBytes);
    const item = fixture(t);
    rewriteCredentialToken(item, adapterKey, inputKey, token);
    assert.doesNotThrow(() => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    }), inputKey);
  }

  for (const [inputKey, token] of [
    ['aiApiCredential', 'x'.repeat(513)],
    ['aiApiCredential', `opaque token ${'x'.repeat(30)}`],
    ['aiApiCredential', `opaque:${'x'.repeat(32)}`],
    ['aiApiCredential', `opaque@${'x'.repeat(32)}`],
    ['aiApiCredential', 'https://api.example.invalid/secret-token-padding'],
    ['aiApiCredential', 'postgresql://user:pass@db.example.invalid/neryth'],
    ['aiApiCredential', 'production-account-secret-token-padding-1234567890'],
    ['aiApiCredential', '203.0.113.77-opaque-secret-token-padding-1234567890'],
    ['aiApiCredential', `${'A'.repeat(40)}+/==`],
    ['storageSecretCredential', 'x'.repeat(513)],
    ['storageSecretCredential', `opaque token ${'x'.repeat(30)}`],
    ['storageSecretCredential', `opaque:${'x'.repeat(32)}`],
    ['storageSecretCredential', `opaque@${'x'.repeat(32)}`],
    ['storageSecretCredential', 'https://api.example.invalid/secret-token-padding'],
    ['storageSecretCredential', 'postgresql://user:pass@db.example.invalid/neryth'],
    ['storageSecretCredential', 'production-account-secret-token-padding-1234567890'],
    ['storageSecretCredential', '203.0.113.77-opaque-secret-token-padding-1234567890'],
    ['storageSecretCredential', `${'A'.repeat(20)}=${'B'.repeat(20)}`],
  ]) {
    const item = fixture(t);
    rewriteCredentialToken(item, 'providerOutage', inputKey, token);
    assert.throws(() => contract.loadExecutionContract({
      approvalPath: item.approvalPath,
      rehearsalManifestPath: item.rehearsalPath,
      expectedSha: item.sourceSha,
      runId: item.runId,
      environment: {},
    }), /credential|secret|selector|opaque|32-512|character/i, `${inputKey}:${token.slice(0, 24)}`);
  }
});

test('credential policy is exact, canonical, 0600 and covers all twelve roles in order', (t) => {
  const roles = contract.GATE_DEFINITIONS.flatMap((gate) => gate.inputKeys);
  assert.equal(roles.length, 12);
  const item = fixture(t);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(item.forbiddenSecretDigestsPath, 'utf8'))), roles);

  for (const mutation of ['missing', 'extra', 'reordered', 'mode']) {
    const candidate = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(candidate.rehearsalPath, 'utf8'));
    const policy = JSON.parse(fs.readFileSync(candidate.forbiddenSecretDigestsPath, 'utf8'));
    if (mutation === 'missing') delete policy[roles[0]];
    if (mutation === 'extra') policy.unreviewedCredential = 'f'.repeat(64);
    if (mutation === 'reordered') {
      const reordered = Object.fromEntries([...Object.entries(policy).reverse()]);
      Object.keys(policy).forEach((key) => delete policy[key]);
      Object.assign(policy, reordered);
    }
    if (mutation === 'mode') fs.chmodSync(candidate.forbiddenSecretDigestsPath, 0o640);
    else {
      const binding = writeCanonical(candidate.forbiddenSecretDigestsPath, policy);
      manifest.credentialPolicy.forbiddenSecretDigestsSha256 = binding.sha256;
      const manifestBinding = writeCanonical(candidate.rehearsalPath, manifest);
      const approval = JSON.parse(fs.readFileSync(candidate.approvalPath, 'utf8'));
      approval.rehearsalManifestSha256 = manifestBinding.sha256;
      writeCanonical(candidate.approvalPath, approval);
    }
    assert.throws(() => contract.loadExecutionContract({
      approvalPath: candidate.approvalPath,
      rehearsalManifestPath: candidate.rehearsalPath,
      expectedSha: candidate.sourceSha,
      runId: candidate.runId,
      environment: {},
    }), /credential policy|forbidden secret|0600|exact.*role/i, mutation);
  }
});

test('decoded staging credentials are globally distinct and exclude every denylisted production digest', (t) => {
  for (const mutation of ['shared', 'denylisted']) {
    const item = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
    const firstConfig = JSON.parse(fs.readFileSync(manifest.adapters.backupRestore.configPath, 'utf8'));
    const secondConfig = JSON.parse(fs.readFileSync(manifest.adapters.failedDeploy.configPath, 'utf8'));
    const firstPath = firstConfig.inputs.databaseCredential.path;
    const secondPath = secondConfig.inputs.deploymentCredential.path;
    const first = JSON.parse(fs.readFileSync(firstPath, 'utf8'));
    const second = JSON.parse(fs.readFileSync(secondPath, 'utf8'));
    second.secretMaterialBase64 = first.secretMaterialBase64;
    const secondBinding = writeCanonical(secondPath, second);
    secondConfig.inputs.deploymentCredential.sha256 = secondBinding.sha256;
    const secondConfigBinding = writeCanonical(manifest.adapters.failedDeploy.configPath, secondConfig);
    manifest.adapters.failedDeploy.configSha256 = secondConfigBinding.sha256;
    if (mutation === 'denylisted') {
      const policy = JSON.parse(fs.readFileSync(item.forbiddenSecretDigestsPath, 'utf8'));
      policy.databaseCredential = sha256(Buffer.from(first.secretMaterialBase64, 'base64'));
      const policyBinding = writeCanonical(item.forbiddenSecretDigestsPath, policy);
      manifest.credentialPolicy.forbiddenSecretDigestsSha256 = policyBinding.sha256;
      second.secretMaterialBase64 = Buffer.from('separate-staging-secret-token-0123456789abcdef', 'ascii').toString('base64');
      const uniqueBinding = writeCanonical(secondPath, second);
      secondConfig.inputs.deploymentCredential.sha256 = uniqueBinding.sha256;
      const uniqueConfigBinding = writeCanonical(manifest.adapters.failedDeploy.configPath, secondConfig);
      manifest.adapters.failedDeploy.configSha256 = uniqueConfigBinding.sha256;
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
    }), /credential.*distinct|shared|denylist|production.*digest/i, mutation);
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

test('legacy provider, Sentry and Cloudflare credential role names are rejected', (t) => {
  for (const [adapterKey, currentKey, legacyKey] of [
    ['providerOutage', 'mailApiCredential', 'providerCredential'],
    ['sentry', 'sentryApiCredential', 'sentryCredential'],
    ['cloudflareWaf', 'cloudflareApiCredential', 'cloudflareCredential'],
  ]) {
    const item = fixture(t);
    const manifest = JSON.parse(fs.readFileSync(item.rehearsalPath, 'utf8'));
    const adapter = manifest.adapters[adapterKey];
    const config = JSON.parse(fs.readFileSync(adapter.configPath, 'utf8'));
    const inputs = {};
    for (const [key, binding] of Object.entries(config.inputs)) {
      inputs[key === currentKey ? legacyKey : key] = binding;
    }
    config.inputs = inputs;
    const configBinding = writeCanonical(adapter.configPath, config);
    adapter.configSha256 = configBinding.sha256;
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
    }), /exact credential-only allowlist/i, legacyKey);
  }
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
    const inputKey = 'cloudflareApiCredential';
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
