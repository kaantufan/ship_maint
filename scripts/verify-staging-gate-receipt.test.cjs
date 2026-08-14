'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { test } = require('node:test');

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

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function canonicalBytes(value) {
  return Buffer.from(`${JSON.stringify(value)}\n`);
}

function wholeSecondUtc(milliseconds) {
  return new Date(Math.floor(milliseconds / 1000) * 1000).toISOString().replace('.000Z', 'Z');
}

function canonicalChain(now = Date.now()) {
  const imageManifest = {
    version: 1,
    sha: expectedSha,
    images: {
      backend: `sha256:${'1'.repeat(64)}`,
      frontend: `sha256:${'2'.repeat(64)}`,
      worker: `sha256:${'3'.repeat(64)}`,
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
    };
  }
  const hostname = 'api.staging.example.invalid';
  const rehearsalManifest = {
    schemaVersion: 3,
    scope: 'neryth-production-like-staging-rehearsal',
    run: { id: runId },
    source: { sha: expectedSha },
    image: {
      manifestPath: '/var/lib/neryth-staging/images.json',
      manifestSha256: sha256(imageManifestBytes),
    },
    target: {
      environment: 'staging',
      hostname,
      targetIp: '127.0.0.1',
      stateDirectory: '/var/lib/neryth-staging/state',
      composeProject: 'neryth-staging-verifier',
      cloudflareParentZone: 'example.invalid',
      cloudflareAccountId: '1'.repeat(32),
      sentryOrganization: 'neryth',
      sentryProject: 'neryth-staging',
      sentryProjectId: '4501234567890123',
      externalProviders: externalProviders(),
    },
    adapters,
    credentialPolicy: {
      forbiddenSecretDigestsPath: '/etc/neryth/staging/forbidden-secret-digests.json',
      forbiddenSecretDigestsSha256: 'f'.repeat(64),
    },
    signing: {
      privateKeyPath: '/etc/neryth/staging/signing-key',
      privateKeySha256: 'e'.repeat(64),
    },
  };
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
  const gates = {};
  for (const [index, name] of gateNames.entries()) {
    gates[name] = { status: 'PASS', evidenceSha256: (index + 1).toString(16).repeat(64) };
  }
  const receipt = {
    schemaVersion: 1,
    scope: 'neryth-production-like-staging',
    runId,
    target: {
      environment: 'staging',
      hostnameSha256: sha256(Buffer.from(hostname)),
      composeProject: 'neryth-staging-verifier',
    },
    sourceSha: expectedSha,
    imageManifestSha256: sha256(imageManifestBytes),
    rehearsalManifestSha256: sha256(rehearsalManifestBytes),
    approvalSha256: sha256(approvalBytes),
    startedAt: wholeSecondUtc(now - 30 * 60_000),
    completedAt: wholeSecondUtc(now - 60_000),
    gates,
    cleanup: {
      ephemeralResourcesZero: true,
      stagingTestDataRemoved: true,
      providerFixturesRevoked: true,
    },
    overall: 'PASS',
  };
  return {
    approval,
    approvalBytes,
    imageManifest,
    imageManifestBytes,
    now,
    receipt,
    receiptBytes: canonicalBytes(receipt),
    rehearsalManifest,
    rehearsalManifestBytes,
  };
}

function validatePure(chain, overrides = {}) {
  const { validateStagingReceipt } = require(validatorPath);
  return validateStagingReceipt({
    receiptBytes: overrides.receiptBytes || canonicalBytes(overrides.receipt || chain.receipt),
    approvalBytes: overrides.approvalBytes || chain.approvalBytes,
    rehearsalManifestBytes: overrides.rehearsalManifestBytes || chain.rehearsalManifestBytes,
    imageManifestBytes: overrides.imageManifestBytes || chain.imageManifestBytes,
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

function fixture(t, chain = canonicalChain()) {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-staging-receipt-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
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
    .replace('NODE_OWNER_UID=0', `NODE_OWNER_UID=${process.getuid()}`);
  fs.writeFileSync(scriptPath, shellSource, { mode: 0o700 });
  fs.copyFileSync(path.join(__dirname, 'lib/staging-receipt.sh'), path.join(toolLibrary, 'staging-receipt.sh'));
  fs.copyFileSync(validatorPath, path.join(toolLibrary, 'verify-staging-receipt.cjs'));
  fs.chmodSync(path.join(toolLibrary, 'staging-receipt.sh'), 0o600);
  fs.chmodSync(path.join(toolLibrary, 'verify-staging-receipt.cjs'), 0o600);
  const files = {
    receiptPath: path.join(directory, 'staging-gate.json'),
    signaturePath: path.join(directory, 'staging-gate.json.sig'),
    approvalPath: path.join(directory, 'approval.json'),
    rehearsalManifestPath: path.join(directory, 'rehearsal.json'),
    imageManifestPath: path.join(directory, 'images.json'),
  };
  for (const [file, bytes] of [
    [files.receiptPath, chain.receiptBytes],
    [files.approvalPath, chain.approvalBytes],
    [files.rehearsalManifestPath, chain.rehearsalManifestBytes],
    [files.imageManifestPath, chain.imageManifestBytes],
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
    '--image-manifest', overrides.imageManifestPath || item.imageManifestPath,
    '--allowed-signers', overrides.allowedSigners || item.signer.allowedSigners,
  ];
  return spawnSync('/bin/bash', ['-p', overrides.scriptPath || item.scriptPath, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...overrides.env },
  });
}

test('pure verifier accepts the exact receipt plus approval v2, rehearsal v3 and image byte chain', () => {
  const chain = canonicalChain();
  assert.deepEqual(validatePure(chain), { sourceSha: expectedSha, runId, ageSeconds: 60 });
});

test('legacy rehearsal manifest v2 and v1 are deliberately rejected while receipt v1 remains valid', () => {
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
    assert.equal(receipt.schemaVersion, 1);
    assert.throws(() => validatePure(chain, {
      approvalBytes,
      rehearsalManifestBytes,
      receipt,
    }), /rehearsal manifest.*v3|schemaVersion|schema/i);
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
    (target) => ({ ...target, hostname: target.cloudflareParentZone }),
    (target) => ({ ...target, sentryOrganization: 'Neryth' }),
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
    }), /target|hostname|Cloudflare|parent zone|Sentry|staging|schema/i);
  }
});

test('independent verifier accepts a staging plus-alias mail sink', () => {
  const chain = canonicalChain();
  const manifest = structuredClone(chain.rehearsalManifest);
  manifest.target.externalProviders.mail.testRecipientAddress = 'support.neryth+staging-gate@gmail.com';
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
    rehearsalManifestBytes,
    receipt,
  }));
});

test('independent verifier binds exact ordered external providers and credential policy without raw endpoints', () => {
  const mutations = [
    (manifest) => { delete manifest.credentialPolicy; },
    (manifest) => { manifest.credentialPolicy.forbiddenSecretDigestsSha256 = 'short'; },
    (manifest) => { manifest.credentialPolicy.extra = true; },
    (manifest) => {
      manifest.credentialPolicy = {
        forbiddenSecretDigestsSha256: manifest.credentialPolicy.forbiddenSecretDigestsSha256,
        forbiddenSecretDigestsPath: manifest.credentialPolicy.forbiddenSecretDigestsPath,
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
    }), /credential policy|provider|endpoint|schema|digest/i);
  }
});

test('independent verifier accepts only the exact IPv4 loopback origin string', () => {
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
    }), /exact loopback origin 127\.0\.0\.1/i, targetIp);
  }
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
    }), /rehearsal|adapter|target|run|source|image|hostname|Compose/i);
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
  assert.match(validator, /manifest\.schemaVersion === 3/);
  assert.match(validator, /target\.targetIp === '127\.0\.0\.1'/);
  assert.match(validator, /rehearsalManifestSha256/);
  assert.doesNotMatch(validator, /require\.main|process\.argv|node:fs|STAGING_GATE_RECEIPT_VALID/);
});
