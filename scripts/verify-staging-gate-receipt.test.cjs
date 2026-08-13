const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { test } = require('node:test');

const script = path.join(__dirname, 'verify-staging-gate-receipt.sh');
const TEST_SENTINEL = 'NERYTH_STAGING_GATE_VERIFIER_TEST_ONLY';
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

function canonicalReceipt(now = Date.now()) {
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
    imageManifestSha256: 'c'.repeat(64),
    approvalSha256: 'd'.repeat(64),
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

function fixture(t, receipt = canonicalReceipt()) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-staging-receipt-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const receiptPath = path.join(directory, 'staging-gate.json');
  const signaturePath = `${receiptPath}.sig`;
  const signer = createSigner(directory);
  writeCanonicalReceipt(receiptPath, receipt);
  signReceipt(receiptPath, signaturePath, signer);
  return { directory, receiptPath, signaturePath, signer };
}

function run(item, overrides = {}) {
  const args = [
    '--expected-sha', overrides.expectedSha || expectedSha,
    '--receipt', overrides.receiptPath || item.receiptPath,
    '--signature', overrides.signaturePath || item.signaturePath,
    '--test-allowed-signers', overrides.allowedSigners || item.signer.allowedSigners,
  ];
  if (overrides.imageManifest) args.push('--image-manifest', overrides.imageManifest);
  return spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NERYTH_STAGING_GATE_TEST_SENTINEL: TEST_SENTINEL,
    },
  });
}

function rewriteAndSign(item, receipt, signer = item.signer) {
  writeCanonicalReceipt(item.receiptPath, receipt);
  signReceipt(item.receiptPath, item.signaturePath, signer);
}

test('accepts only exact canonical bytes signed by the trusted Ed25519 staging identity', (t) => {
  const item = fixture(t);
  const before = fs.readdirSync(item.directory).sort();
  const result = run(item);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`^STAGING_GATE_RECEIPT_VALID sourceSha=${expectedSha} runId=20260813T120000Z-example ageSeconds=\\d+\\n$`));
  assert.equal(result.stderr, '');
  assert.deepEqual(fs.readdirSync(item.directory).sort(), before, 'verifier must not mutate external evidence');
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

test('rejects wrong source SHA and a production target', (t) => {
  const wrongShaReceipt = canonicalReceipt();
  wrongShaReceipt.sourceSha = 'e'.repeat(40);
  const wrongSha = fixture(t, wrongShaReceipt);
  const wrongShaResult = run(wrongSha);
  assert.equal(wrongShaResult.status, 1);
  assert.match(wrongShaResult.stderr, /sourceSha.*expected SHA|source SHA/i);

  const productionReceipt = canonicalReceipt();
  productionReceipt.target.environment = 'production';
  productionReceipt.target.composeProject = 'neryth-production';
  const production = fixture(t, productionReceipt);
  const productionResult = run(production);
  assert.equal(productionResult.status, 1);
  assert.match(productionResult.stderr, /staging target|environment|compose project/i);
});

test('rejects future, stale, inverted, and overlong receipt time windows', (t) => {
  const now = Date.now();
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
    const receipt = canonicalReceipt(now);
    itemCase.mutate(receipt);
    const item = fixture(t, receipt);
    const result = run(item);
    assert.equal(result.status, 1, `${itemCase.label}: ${result.stdout}`);
    assert.match(result.stderr, itemCase.expected, itemCase.label);
  }
});

test('requires every canonical gate to PASS and rejects SKIPPED', (t) => {
  const missingGateReceipt = canonicalReceipt();
  delete missingGateReceipt.gates.redisOutage;
  const missingGate = fixture(t, missingGateReceipt);
  const missingResult = run(missingGate);
  assert.equal(missingResult.status, 1);
  assert.match(missingResult.stderr, /gate set|redisOutage|every.*gate/i);

  const skippedReceipt = canonicalReceipt();
  skippedReceipt.gates.providerOutage.status = 'SKIPPED';
  const skipped = fixture(t, skippedReceipt);
  const skippedResult = run(skipped);
  assert.equal(skippedResult.status, 1);
  assert.match(skippedResult.stderr, /providerOutage.*PASS|gate.*PASS|SKIPPED/i);
});

test('requires the exact cleanup contract with every value true', (t) => {
  const missingCleanupReceipt = canonicalReceipt();
  delete missingCleanupReceipt.cleanup.providerFixturesRevoked;
  const missingCleanup = fixture(t, missingCleanupReceipt);
  const missingResult = run(missingCleanup);
  assert.equal(missingResult.status, 1);
  assert.match(missingResult.stderr, /cleanup/i);

  const incompleteCleanupReceipt = canonicalReceipt();
  incompleteCleanupReceipt.cleanup.stagingTestDataRemoved = false;
  const incompleteCleanup = fixture(t, incompleteCleanupReceipt);
  const incompleteResult = run(incompleteCleanup);
  assert.equal(incompleteResult.status, 1);
  assert.match(incompleteResult.stderr, /cleanup.*true|stagingTestDataRemoved/i);
});

test('rejects malformed and externally mismatched image manifest hashes', (t) => {
  const malformedReceipt = canonicalReceipt();
  malformedReceipt.imageManifestSha256 = 'c'.repeat(63);
  const malformed = fixture(t, malformedReceipt);
  const malformedResult = run(malformed);
  assert.equal(malformedResult.status, 1);
  assert.match(malformedResult.stderr, /imageManifestSha256|manifest hash/i);

  const boundReceipt = canonicalReceipt();
  const item = fixture(t, boundReceipt);
  const imageManifest = path.join(item.directory, 'images.json');
  fs.writeFileSync(imageManifest, '{"version":1,"images":{}}\n', { mode: 0o600 });
  fs.chmodSync(imageManifest, 0o600);
  const mismatchResult = run(item, { imageManifest });
  assert.equal(mismatchResult.status, 1);
  assert.match(mismatchResult.stderr, /image manifest hash.*match|imageManifestSha256/i);
});

test('rejects a valid signature from an untrusted signer', (t) => {
  const item = fixture(t);
  const untrusted = createSigner(item.directory);
  signReceipt(item.receiptPath, item.signaturePath, untrusted);
  const result = run(item);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /trusted allowed-signers|signature.*verify/i);
});

test('production allowed-signers input must be root-owned and non-writable', (t) => {
  const item = fixture(t);
  const result = spawnSync('bash', [
    script,
    '--expected-sha', expectedSha,
    '--receipt', item.receiptPath,
    '--signature', item.signaturePath,
    '--allowed-signers', item.signer.allowedSigners,
  ], { encoding: 'utf8', env: process.env });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /allowed-signers.*root-owned|trusted.*root/i);
});

test('rejects forbidden raw URL, token, DSN, tenant, database, zone, and provider response fields', (t) => {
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
    const receipt = canonicalReceipt();
    receipt.gates.providerOutage[field] = value;
    const item = fixture(t, receipt);
    const result = run(item);
    assert.equal(result.status, 1, field);
    assert.match(result.stderr, /forbidden raw field|forbidden.*field/i, field);
  }
});

test('rejects signed but non-canonical JSON bytes and unexpected schema fields', (t) => {
  const item = fixture(t);
  fs.writeFileSync(item.receiptPath, `${JSON.stringify(canonicalReceipt(), null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(item.receiptPath, 0o600);
  signReceipt(item.receiptPath, item.signaturePath, item.signer);
  const formattedResult = run(item);
  assert.equal(formattedResult.status, 1);
  assert.match(formattedResult.stderr, /canonical JSON/i);

  const extra = canonicalReceipt();
  extra.notes = 'not part of the receipt contract';
  rewriteAndSign(item, extra);
  const extraResult = run(item);
  assert.equal(extraResult.status, 1);
  assert.match(extraResult.stderr, /exact.*schema|unexpected field/i);
});

test('source pins byte verification, namespace, no-follow reads, and inode/mode readback', () => {
  const source = fs.readFileSync(script, 'utf8');
  const helper = fs.readFileSync(path.join(__dirname, 'lib/staging-receipt.sh'), 'utf8');
  for (const required of [
    "['-Y', 'verify'",
    "'-n', 'neryth-staging-gate'",
    'input: receiptBytes',
    'O_NOFOLLOW',
    'fstatSync',
    'sameBoundFile',
    'mode 0600',
  ]) assert.ok(source.includes(required), required);
  assert.doesNotMatch(source, /createHash\([^\n]+\)[\s\S]{0,160}ssh-keygen/);
  assert.doesNotMatch(helper, /\b(curl|ssh|docker|kubectl|psql|redis-cli)\b/);
});
