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
const gateNames = [
  'backupRestore',
  'failedDeploy',
  'forwardFix',
  'redisOutage',
  'providerOutage',
  'secretRotation',
  'sentry',
  'cloudflareWaf',
];

function wholeSecondUtc(milliseconds) {
  return new Date(Math.floor(milliseconds / 1000) * 1000).toISOString().replace('.000Z', 'Z');
}

function canonicalReceipt(now = Date.now(), evidence = {}) {
  const gates = {};
  for (const [index, name] of gateNames.entries()) {
    gates[name] = {
      status: 'PASS',
      evidenceSha256: (index + 1).toString(16).repeat(64),
    };
  }
  return {
    schemaVersion: 1,
    scope: 'neryth-production-like-staging',
    runId: '20260813T120000Z-example',
    target: {
      environment: 'staging',
      hostnameSha256: 'b'.repeat(64),
      composeProject: 'neryth-staging-example',
    },
    sourceSha: expectedSha,
    imageManifestSha256: evidence.imageManifestSha256 || 'c'.repeat(64),
    approvalSha256: evidence.approvalSha256 || 'd'.repeat(64),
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
}

function createSigner(directory, identity = 'neryth-staging-gate') {
  const privateKey = path.join(directory, `signer-${crypto.randomUUID()}`);
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', privateKey]);
  const allowedSigners = path.join(directory, `allowed-signers-${crypto.randomUUID()}`);
  fs.writeFileSync(
    allowedSigners,
    `${identity} ${fs.readFileSync(`${privateKey}.pub`, 'utf8').trim()}\n`,
    { mode: 0o600 },
  );
  fs.chmodSync(allowedSigners, 0o600);
  return { privateKey, allowedSigners };
}

function writeCanonicalReceipt(receiptPath, receipt) {
  fs.writeFileSync(receiptPath, `${JSON.stringify(receipt)}\n`, { mode: 0o600 });
  fs.chmodSync(receiptPath, 0o600);
}

function signReceipt(receiptPath, signaturePath, signer) {
  const signatureResult = spawnSync(
    'ssh-keygen',
    ['-Y', 'sign', '-f', signer.privateKey, '-n', 'neryth-staging-gate'],
    { input: fs.readFileSync(receiptPath) },
  );
  assert.equal(signatureResult.status, 0, signatureResult.stderr?.toString());
  fs.writeFileSync(signaturePath, signatureResult.stdout, { mode: 0o600 });
  fs.chmodSync(signaturePath, 0o600);
}

function evidenceBytes() {
  return {
    approvalBytes: Buffer.from('{"decision":"STAGING_REHEARSAL_APPROVED"}\n'),
    imageManifestBytes: Buffer.from('{"version":1,"images":{"backend":"sha256:fixture"}}\n'),
  };
}

function receiptForEvidence(now = Date.now(), evidence = evidenceBytes()) {
  return canonicalReceipt(now, {
    approvalSha256: crypto.createHash('sha256').update(evidence.approvalBytes).digest('hex'),
    imageManifestSha256: crypto.createHash('sha256').update(evidence.imageManifestBytes).digest('hex'),
  });
}

function fixture(t, receipt, evidence = evidenceBytes()) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-staging-receipt-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const receiptPath = path.join(directory, 'staging-gate.json');
  const signaturePath = `${receiptPath}.sig`;
  const approvalPath = path.join(directory, 'APPROVAL.json');
  const imageManifestPath = path.join(directory, 'images.json');
  const signer = createSigner(directory);
  const effectiveReceipt = receipt || receiptForEvidence(Date.now(), evidence);
  writeCanonicalReceipt(receiptPath, effectiveReceipt);
  signReceipt(receiptPath, signaturePath, signer);
  fs.writeFileSync(approvalPath, evidence.approvalBytes, { mode: 0o600 });
  fs.writeFileSync(imageManifestPath, evidence.imageManifestBytes, { mode: 0o600 });
  fs.chmodSync(approvalPath, 0o600);
  fs.chmodSync(imageManifestPath, 0o600);
  return { directory, receiptPath, signaturePath, approvalPath, imageManifestPath, signer, evidence };
}

function run(item, overrides = {}) {
  const args = [
    '--expected-sha', overrides.expectedSha || expectedSha,
    '--receipt', overrides.receiptPath || item.receiptPath,
    '--signature', overrides.signaturePath || item.signaturePath,
    '--approval', overrides.approvalPath || item.approvalPath,
    '--image-manifest', overrides.imageManifestPath || item.imageManifestPath,
    '--allowed-signers', overrides.allowedSigners || item.signer.allowedSigners,
  ];
  return spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: process.env,
  });
}

function validatePure(receipt, options = {}) {
  const { validateStagingReceipt } = require(validatorPath);
  const evidence = options.evidence || evidenceBytes();
  return validateStagingReceipt({
    receiptBytes: options.receiptBytes || Buffer.from(`${JSON.stringify(receipt)}\n`),
    approvalBytes: evidence.approvalBytes,
    imageManifestBytes: evidence.imageManifestBytes,
    expectedSha,
    nowMs: options.nowMs,
  });
}

test('pure validator accepts exact canonical receipt bytes bound to approval and image manifest bytes', () => {
  const { validateStagingReceipt } = require(validatorPath);
  const evidence = evidenceBytes();
  const now = Date.now();
  const receipt = receiptForEvidence(now, evidence);
  const receiptBytes = Buffer.from(`${JSON.stringify(receipt)}\n`);
  const result = validateStagingReceipt({
    receiptBytes,
    approvalBytes: evidence.approvalBytes,
    imageManifestBytes: evidence.imageManifestBytes,
    expectedSha,
    nowMs: now,
  });
  assert.deepEqual(result, {
    sourceSha: expectedSha,
    runId: receipt.runId,
    ageSeconds: 60,
  });
});

test('rejects an unsigned receipt', (t) => {
  const item = fixture(t);
  fs.rmSync(item.signaturePath);
  const result = run(item);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /signature.*regular|signature.*absent|signature.*read/i);
});

test('rejects symlinked and group-readable receipt evidence', (t) => {
  const symlinked = fixture(t);
  const link = path.join(symlinked.directory, 'receipt-link.json');
  fs.symlinkSync(symlinked.receiptPath, link);
  const linkResult = run(symlinked, { receiptPath: link });
  assert.equal(linkResult.status, 1);
  assert.match(linkResult.stderr, /receipt.*regular|receipt.*symlink/i);

  const permissive = fixture(t);
  fs.chmodSync(permissive.receiptPath, 0o640);
  const modeResult = run(permissive);
  assert.equal(modeResult.status, 1);
  assert.match(modeResult.stderr, /receipt.*0600/i);
});

test('rejects non-private or symlinked detached signatures', (t) => {
  const permissive = fixture(t);
  fs.chmodSync(permissive.signaturePath, 0o644);
  const modeResult = run(permissive);
  assert.equal(modeResult.status, 1);
  assert.match(modeResult.stderr, /signature.*0600/i);

  const symlinked = fixture(t);
  const signatureLink = path.join(symlinked.directory, 'signature-link.sig');
  fs.symlinkSync(symlinked.signaturePath, signatureLink);
  const linkResult = run(symlinked, { signaturePath: signatureLink });
  assert.equal(linkResult.status, 1);
  assert.match(linkResult.stderr, /signature.*regular|signature.*symlink/i);
});

test('pure validator rejects wrong source SHA and a production target', () => {
  const evidence = evidenceBytes();
  const wrongShaReceipt = receiptForEvidence(Date.now(), evidence);
  wrongShaReceipt.sourceSha = 'e'.repeat(40);
  assert.throws(() => validatePure(wrongShaReceipt, { evidence }), /sourceSha.*expected SHA|source SHA/i);

  const productionReceipt = receiptForEvidence(Date.now(), evidence);
  productionReceipt.target.environment = 'production';
  productionReceipt.target.composeProject = 'neryth-production';
  assert.throws(() => validatePure(productionReceipt, { evidence }), /staging target|environment|compose project/i);
});

test('pure validator rejects future, stale, inverted, and overlong receipt time windows', () => {
  const now = Date.now();
  const evidence = evidenceBytes();
  const cases = [
    {
      label: 'future',
      mutate(receipt) {
        receipt.startedAt = wholeSecondUtc(now + 10 * 60_000);
        receipt.completedAt = wholeSecondUtc(now + 20 * 60_000);
      },
      expected: /future/i,
    },
    {
      label: 'stale',
      mutate(receipt) {
        receipt.startedAt = wholeSecondUtc(now - 26 * 60 * 60_000);
        receipt.completedAt = wholeSecondUtc(now - 25 * 60 * 60_000);
      },
      expected: /stale|current/i,
    },
    {
      label: 'inverted',
      mutate(receipt) {
        receipt.startedAt = wholeSecondUtc(now - 10 * 60_000);
        receipt.completedAt = wholeSecondUtc(now - 20 * 60_000);
      },
      expected: /before.*started|time window|timestamp/i,
    },
    {
      label: 'overlong',
      mutate(receipt) {
        receipt.startedAt = wholeSecondUtc(now - 14 * 60 * 60_000);
        receipt.completedAt = wholeSecondUtc(now - 60_000);
      },
      expected: /duration|time window/i,
    },
  ];

  for (const itemCase of cases) {
    const receipt = receiptForEvidence(now, evidence);
    itemCase.mutate(receipt);
    assert.throws(() => validatePure(receipt, { evidence, nowMs: now }), itemCase.expected, itemCase.label);
  }
});

test('pure validator requires every canonical gate to PASS and rejects SKIPPED', () => {
  const evidence = evidenceBytes();
  const missingGateReceipt = receiptForEvidence(Date.now(), evidence);
  delete missingGateReceipt.gates.redisOutage;
  assert.throws(() => validatePure(missingGateReceipt, { evidence }), /gate set|redisOutage|every.*gate/i);

  const skippedReceipt = receiptForEvidence(Date.now(), evidence);
  skippedReceipt.gates.providerOutage.status = 'SKIPPED';
  assert.throws(() => validatePure(skippedReceipt, { evidence }), /providerOutage.*PASS|gate.*PASS|SKIPPED/i);
});

test('pure validator requires the exact cleanup contract with every value true', () => {
  const evidence = evidenceBytes();
  const missingCleanupReceipt = receiptForEvidence(Date.now(), evidence);
  delete missingCleanupReceipt.cleanup.providerFixturesRevoked;
  assert.throws(() => validatePure(missingCleanupReceipt, { evidence }), /cleanup/i);

  const incompleteCleanupReceipt = receiptForEvidence(Date.now(), evidence);
  incompleteCleanupReceipt.cleanup.stagingTestDataRemoved = false;
  assert.throws(() => validatePure(incompleteCleanupReceipt, { evidence }), /cleanup.*true|stagingTestDataRemoved/i);
});

test('pure validator rejects malformed and mismatched approval or image manifest hashes', () => {
  const { validateStagingReceipt } = require(validatorPath);
  const evidence = evidenceBytes();
  const malformedReceipt = canonicalReceipt();
  malformedReceipt.imageManifestSha256 = 'c'.repeat(63);
  assert.throws(() => validateStagingReceipt({
    receiptBytes: Buffer.from(`${JSON.stringify(malformedReceipt)}\n`),
    approvalBytes: evidence.approvalBytes,
    imageManifestBytes: evidence.imageManifestBytes,
    expectedSha,
  }), /imageManifestSha256|manifest hash/i);

  const boundReceipt = receiptForEvidence(Date.now(), evidence);
  const receiptBytes = Buffer.from(`${JSON.stringify(boundReceipt)}\n`);
  assert.throws(() => validateStagingReceipt({
    receiptBytes,
    approvalBytes: Buffer.from('different approval bytes\n'),
    imageManifestBytes: evidence.imageManifestBytes,
    expectedSha,
  }), /approval hash.*match|approvalSha256/i);
  assert.throws(() => validateStagingReceipt({
    receiptBytes,
    approvalBytes: evidence.approvalBytes,
    imageManifestBytes: Buffer.from('different manifest bytes\n'),
    expectedSha,
  }), /image manifest hash.*match|imageManifestSha256/i);
});

test('production allowed-signers input must be root-owned and non-writable', (t) => {
  const item = fixture(t);
  const result = spawnSync('bash', [
    script,
    '--expected-sha', expectedSha,
    '--receipt', item.receiptPath,
    '--signature', item.signaturePath,
    '--approval', item.approvalPath,
    '--image-manifest', item.imageManifestPath,
    '--allowed-signers', item.signer.allowedSigners,
  ], { encoding: 'utf8', env: process.env });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /allowed-signers.*root-owned|trusted.*root/i);
});

test('production CLI rejects the removed test trust-root interface and environment seam', (t) => {
  const item = fixture(t);
  const result = spawnSync('bash', [
    script,
    '--expected-sha', expectedSha,
    '--receipt', item.receiptPath,
    '--signature', item.signaturePath,
    '--approval', item.approvalPath,
    '--image-manifest', item.imageManifestPath,
    '--test-allowed-signers', item.signer.allowedSigners,
  ], {
    encoding: 'utf8',
    env: { ...process.env, NERYTH_STAGING_GATE_TEST_SENTINEL: 'NERYTH_STAGING_GATE_VERIFIER_TEST_ONLY' },
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown argument/i);
});

test('production CLI requires approval and image manifest arguments', (t) => {
  const item = fixture(t);
  for (const omitted of ['approval', 'imageManifest']) {
    const args = [
      '--expected-sha', expectedSha,
      '--receipt', item.receiptPath,
      '--signature', item.signaturePath,
      '--allowed-signers', item.signer.allowedSigners,
    ];
    if (omitted !== 'approval') args.push('--approval', item.approvalPath);
    if (omitted !== 'imageManifest') args.push('--image-manifest', item.imageManifestPath);
    const result = spawnSync('bash', [script, ...args], { encoding: 'utf8', env: process.env });
    assert.equal(result.status, 2, omitted);
    assert.match(result.stderr, new RegExp(omitted === 'approval' ? '--approval.*required' : '--image-manifest.*required', 'i'));
  }
});

test('production CLI rejects symlinked or non-0600 approval and image manifest before trust-root use', (t) => {
  const cases = [
    { key: 'approvalPath', label: 'approval' },
    { key: 'imageManifestPath', label: 'image manifest' },
  ];
  for (const fileCase of cases) {
    const permissive = fixture(t);
    fs.chmodSync(permissive[fileCase.key], 0o640);
    const modeResult = run(permissive);
    assert.equal(modeResult.status, 1, `${fileCase.label} mode`);
    assert.match(modeResult.stderr, new RegExp(`${fileCase.label}.*0600`, 'i'));

    const symlinked = fixture(t);
    const link = path.join(symlinked.directory, `${fileCase.label.replace(' ', '-')}-link`);
    fs.symlinkSync(symlinked[fileCase.key], link);
    const linkResult = run(symlinked, { [fileCase.key]: link });
    assert.equal(linkResult.status, 1, `${fileCase.label} symlink`);
    assert.match(linkResult.stderr, new RegExp(`${fileCase.label}.*regular|${fileCase.label}.*symlink`, 'i'));
  }
});

test('pure validator rejects forbidden raw URL, token, DSN, tenant, database, zone, and provider response fields', () => {
  const evidence = evidenceBytes();
  const forbiddenFields = [
    ['url', 'https://staging.example.invalid'],
    ['accessToken', 'secret-token'],
    ['dsn', 'postgresql://fixture.invalid/db'],
    ['tenantId', 'tenant-raw'],
    ['databaseUrl', 'postgresql://fixture.invalid/db'],
    ['zoneId', 'zone-raw'],
    ['rawProviderResponse', { ok: true }],
  ];
  for (const [field, value] of forbiddenFields) {
    const receipt = receiptForEvidence(Date.now(), evidence);
    receipt.gates.providerOutage[field] = value;
    assert.throws(() => validatePure(receipt, { evidence }), /forbidden raw field|forbidden.*field/i, field);
  }
});

test('pure validator rejects non-canonical JSON bytes and unexpected schema fields', () => {
  const evidence = evidenceBytes();
  const canonical = receiptForEvidence(Date.now(), evidence);
  assert.throws(() => validatePure(canonical, {
    evidence,
    receiptBytes: Buffer.from(`${JSON.stringify(canonical, null, 2)}\n`),
  }), /canonical JSON/i);

  const extra = receiptForEvidence(Date.now(), evidence);
  extra.notes = 'not part of the receipt contract';
  assert.throws(() => validatePure(extra, { evidence }), /exact.*schema|unexpected field/i);
});

test('source pins byte verification, namespace, no-follow reads, and inode/mode readback', () => {
  const source = fs.readFileSync(script, 'utf8');
  const helper = fs.readFileSync(path.join(__dirname, 'lib/staging-receipt.sh'), 'utf8');
  const validator = fs.readFileSync(validatorPath, 'utf8');
  for (const required of [
    "['-Y', 'verify'",
    "'-n', 'neryth-staging-gate'",
    'input: receiptBytes',
    'O_NOFOLLOW',
    'fstatSync',
    'sameBoundFile',
    'mode 0600',
  ]) assert.ok(source.includes(required), required);
  for (const removed of ['--test-allowed-signers', 'TEST_SENTINEL', 'TEST_MODE', 'NERYTH_STAGING_GATE_TEST_SENTINEL']) {
    assert.equal(source.includes(removed), false, removed);
  }
  assert.match(source, /readBoundFile\(approvalPath, 'approval'/);
  assert.match(source, /readBoundFile\(imageManifestPath, 'image manifest'/);
  assert.match(source, /stat\.uid !== 0/);
  assert.doesNotMatch(source, /createHash\([^\n]+\)[\s\S]{0,160}ssh-keygen/);
  assert.doesNotMatch(helper, /\b(curl|ssh|docker|kubectl|psql|redis-cli)\b/);
  assert.doesNotMatch(validator, /require\.main|process\.argv|node:fs|node:path|STAGING_GATE_RECEIPT_VALID/);
});
