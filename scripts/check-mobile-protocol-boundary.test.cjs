'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  EXPECTED_IMPLEMENTATION_SOURCE_SHA,
  EXPECTED_MIGRATIONS,
  EXPECTED_PROTOCOL_SOURCES,
  RECEIPT_PATH,
  REQUIRED_FOCUSED_TESTS,
  REQUIRED_IMPLEMENTATION_COMMITS,
  REQUIRED_POSTGRES_COMMAND,
  loadTrackedReceipt,
  validateEvidenceReceipt,
} = require('./check-mobile-protocol-boundary.cjs');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts/check-mobile-protocol-boundary.cjs');

function run(args = [], env = process.env) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...env },
  });
}

function validReceipt() {
  return {
    schemaVersion: 2,
    kind: 'mobile-protocol-boundary-evidence',
    status: 'PASS',
    recordedAt: '2026-08-12T20:00:00Z',
    implementationSourceSha: EXPECTED_IMPLEMENTATION_SOURCE_SHA,
    testedProductSha: EXPECTED_IMPLEMENTATION_SOURCE_SHA,
    implementationCommits: REQUIRED_IMPLEMENTATION_COMMITS.map(({ sha }) => sha),
    productTree: {
      protocolDigestSha256: 'b0a69ab59fb6fc24f69518109a21ee49431237497ec0941866dc3e97dc20f8fc',
      migrationDigestSha256: '728a116036eb9ebd8bef3040a4e09bc480810e76c9143df3d769729ef91d5d85',
      protocolPaths: EXPECTED_PROTOCOL_SOURCES.map(({ path: filePath, sha256 }) => ({ path: filePath, sha256 })),
      migrations: EXPECTED_MIGRATIONS.map(({ path: filePath, sha256 }, index) => ({
        ordinal: index + 1,
        path: filePath,
        sha256,
      })),
    },
    focusedTests: REQUIRED_FOCUSED_TESTS.map(({ id, command }) => ({
      id,
      command,
      sourceSha: EXPECTED_IMPLEMENTATION_SOURCE_SHA,
      result: 'PASS',
      counts: { passed: 10, failed: 0, skipped: 0 },
    })),
    scopeGates: {
      rawSql: { command: 'npm run check:raw-sql', result: 'PASS' },
      upsert: { command: 'npm run check:upsert', result: 'PASS' },
    },
    postgres: {
      result: 'PASS',
      command: REQUIRED_POSTGRES_COMMAND,
      sourceSha: EXPECTED_IMPLEMENTATION_SOURCE_SHA,
      image: 'pgvector/pgvector:0.8.2-pg16-bookworm',
      engineMajor: 16,
      disposable: true,
      productionDatabaseUsed: false,
      roleFlags: {
        rolsuper: false,
        rolbypassrls: false,
        rolcreatedb: false,
        rolcreaterole: false,
      },
      migrations: {
        applied: 63,
        pending: 0,
        mobileAppliedInOrder: EXPECTED_MIGRATIONS.map(({ name }) => name),
        mobileDigestSha256: '728a116036eb9ebd8bef3040a4e09bc480810e76c9143df3d769729ef91d5d85',
      },
      migrationReplay: { passed: 2, failed: 0, skipped: 0 },
      attachmentRaceTests: { passed: 1, failed: 0, skipped: 0 },
      tenantFacilityHostileTests: { passed: 8, failed: 0, skipped: 0 },
      ownerReadback: { foreignRowsChanged: 0, remainingFixtureRows: 0 },
      cleanup: { databaseDropped: true, containerRemoved: true, ownedResourcesRemaining: 0 },
    },
  };
}

function writeTrackedReceiptFixture(receipt) {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-mobile-receipt-'));
  const receiptFile = path.join(fixtureRoot, RECEIPT_PATH);
  const sidecarFile = `${receiptFile}.sha256`;
  fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
  const serialized = `${JSON.stringify(receipt, null, 2)}\n`;
  fs.writeFileSync(receiptFile, serialized, { mode: 0o600 });
  const digest = require('node:crypto').createHash('sha256').update(serialized).digest('hex');
  fs.writeFileSync(sidecarFile, `${digest}  ${RECEIPT_PATH}\n`, { mode: 0o600 });
  spawnSync('git', ['init', '-q'], { cwd: fixtureRoot, encoding: 'utf8' });
  spawnSync('git', ['add', RECEIPT_PATH, `${RECEIPT_PATH}.sha256`], { cwd: fixtureRoot, encoding: 'utf8' });
  const committed = spawnSync('git', [
    '-c', 'user.name=Neryth Test',
    '-c', 'user.email=neryth-test@example.invalid',
    'commit', '-qm', 'test: add receipt fixture',
  ], { cwd: fixtureRoot, encoding: 'utf8' });
  assert.equal(committed.status, 0, committed.stderr);
  return { fixtureRoot, receiptFile };
}

function cloneProductWithReceipt(receipt) {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-mobile-product-'));
  const productRoot = path.join(fixtureRoot, 'product');
  const cloned = spawnSync('git', ['clone', '-q', '--shared', root, productRoot], {
    cwd: fixtureRoot,
    encoding: 'utf8',
  });
  assert.equal(cloned.status, 0, cloned.stderr);
  const receiptFile = path.join(productRoot, RECEIPT_PATH);
  fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
  const serialized = `${JSON.stringify(receipt, null, 2)}\n`;
  fs.writeFileSync(receiptFile, serialized);
  const digest = require('node:crypto').createHash('sha256').update(serialized).digest('hex');
  fs.writeFileSync(`${receiptFile}.sha256`, `${digest}  ${RECEIPT_PATH}\n`);
  const committed = spawnSync('git', [
    '-c', 'user.name=Neryth Test',
    '-c', 'user.email=neryth-test@example.invalid',
    'add', RECEIPT_PATH, `${RECEIPT_PATH}.sha256`,
  ], { cwd: productRoot, encoding: 'utf8' });
  assert.equal(committed.status, 0, committed.stderr);
  const commitResult = spawnSync('git', [
    '-c', 'user.name=Neryth Test',
    '-c', 'user.email=neryth-test@example.invalid',
    'commit', '-qm', 'test: add receipt fixture',
  ], { cwd: productRoot, encoding: 'utf8' });
  assert.equal(commitResult.status, 0, commitResult.stderr);
  return { fixtureRoot, productRoot };
}

test('integrated protocol stays blocked until a tracked durable receipt exists', () => {
  const result = run();
  assert.equal(result.stderr, '', `checker should emit JSON only: ${result.stderr}`);
  assert.equal(result.status, 1);
  const evidence = JSON.parse(result.stdout);
  assert.equal(evidence.schema_version, 2);
  assert.equal(evidence.kind, 'mobile-protocol-boundary');
  assert.equal(evidence.status, 'BLOCKED_EVIDENCE_UNAVAILABLE');
  assert.equal(evidence.promotion_allowed, false);
  assert.equal(evidence.release_allowed, false);
  assert.equal(evidence.product.protocol_paths.length, 13);
  assert.equal(evidence.product.migration_paths.length, 11);
  assert.ok(evidence.product.protocol_paths.every((entry) => entry.present && entry.digest_matches));
  assert.ok(evidence.product.migration_paths.every((entry) => entry.present && entry.digest_matches));
  assert.ok(evidence.product.lineage.commits.every((entry) => entry.reachable_from_head));
  assert.equal(evidence.product.lineage.implementation_source_sha, EXPECTED_IMPLEMENTATION_SOURCE_SHA);
  assert.equal(evidence.evidence_receipt.status, 'MISSING');
  assert.equal(evidence.evidence_receipt.path, RECEIPT_PATH);
  assert.equal(evidence.external_gates.postgres.status, 'BLOCKED');
  assert.equal(evidence.external_gates.device_or_emulator.status, 'BLOCKED_EXTERNAL');
  assert.ok(evidence.findings.some(({ code }) => code === 'EVIDENCE_RECEIPT_MISSING'));
});

test('missing product root fails closed without stderr claims', () => {
  const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-mobile-protocol-'));
  const missingMobile = path.join(emptyRoot, 'missing-mobile');
  try {
    const result = run(['--root', emptyRoot, '--mobile-repo', missingMobile]);
    assert.equal(result.status, 2);
    assert.equal(result.stderr, '');
    const evidence = JSON.parse(result.stdout);
    assert.equal(evidence.status, 'FAILED_GUARD');
    assert.equal(evidence.promotion_allowed, false);
    assert.equal(evidence.safety.product_writes, false);
    assert.equal(evidence.safety.database_mutations, false);
  } finally {
    fs.rmSync(emptyRoot, { recursive: true, force: true });
  }
});

test('checker output is secret-free and records source-only safety', () => {
  const result = run();
  assert.doesNotMatch(result.stdout, /Bearer\s|refreshToken|setupToken|DATABASE_URL|OPENAI_API_KEY/i);
  assert.doesNotMatch(result.stdout, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  const evidence = JSON.parse(result.stdout);
  assert.equal(evidence.safety.source_only, true);
  assert.equal(evidence.safety.mobile_checkout, false);
  assert.equal(evidence.safety.device_mutations, false);
  assert.equal(evidence.safety.secrets_logged, false);
});

test('receipt contract accepts exact lineage, digests, test counts, role flags, and cleanup', () => {
  const validation = validateEvidenceReceipt(validReceipt());
  assert.equal(validation.valid, true, JSON.stringify(validation.findings));
  assert.deepEqual(validation.findings, []);
});

test('receipt contract rejects drift, skips, privileged PostgreSQL, and incomplete cleanup', () => {
  const cases = [
    (receipt) => { receipt.productTree.protocolPaths[0].sha256 = 'f'.repeat(64); },
    (receipt) => { receipt.recordedAt = '2026-02-30T20:00:00Z'; },
    (receipt) => { receipt.testedProductSha = 'f'.repeat(40); },
    (receipt) => { receipt.productTree.migrations.reverse(); },
    (receipt) => { receipt.focusedTests[0].counts.skipped = 1; },
    (receipt) => { receipt.postgres.roleFlags.rolsuper = true; },
    (receipt) => { receipt.postgres.roleFlags.rolbypassrls = true; },
    (receipt) => { receipt.postgres.attachmentRaceTests.passed = 0; },
    (receipt) => { receipt.postgres.cleanup.databaseDropped = false; },
    (receipt) => { receipt.postgres.ownerReadback.foreignRowsChanged = 1; },
  ];
  for (const mutate of cases) {
    const receipt = validReceipt();
    mutate(receipt);
    const validation = validateEvidenceReceipt(receipt);
    assert.equal(validation.valid, false, JSON.stringify(receipt));
    assert.ok(validation.findings.length > 0);
  }
});

test('receipt loader requires clean tracked JSON and an exact sha256 sidecar', () => {
  const { fixtureRoot, receiptFile } = writeTrackedReceiptFixture(validReceipt());
  try {
    const loaded = loadTrackedReceipt(fixtureRoot);
    assert.equal(loaded.status, 'VERIFIED');
    assert.deepEqual(loaded.receipt, validReceipt());

    fs.appendFileSync(receiptFile, ' ');
    const dirty = loadTrackedReceipt(fixtureRoot);
    assert.notEqual(dirty.status, 'VERIFIED');
    assert.ok(dirty.findings.some(({ code }) => code === 'EVIDENCE_RECEIPT_DIRTY'));
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test('receipt loader rejects a sidecar with the right digest but the wrong path', () => {
  const { fixtureRoot, receiptFile } = writeTrackedReceiptFixture(validReceipt());
  try {
    const serialized = fs.readFileSync(receiptFile);
    const digest = require('node:crypto').createHash('sha256').update(serialized).digest('hex');
    fs.writeFileSync(`${receiptFile}.sha256`, `${digest}  receipt.json\n`);
    const staged = spawnSync('git', ['add', `${RECEIPT_PATH}.sha256`], { cwd: fixtureRoot, encoding: 'utf8' });
    assert.equal(staged.status, 0, staged.stderr);
    const committed = spawnSync('git', [
      '-c', 'user.name=Neryth Test',
      '-c', 'user.email=neryth-test@example.invalid',
      'commit', '-qm', 'test: corrupt sidecar path',
    ], { cwd: fixtureRoot, encoding: 'utf8' });
    assert.equal(committed.status, 0, committed.stderr);
    const loaded = loadTrackedReceipt(fixtureRoot);
    assert.equal(loaded.status, 'INVALID');
    assert.ok(loaded.findings.some(({ code }) => code === 'EVIDENCE_RECEIPT_HASH_MISMATCH'));
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test('full gate passes only with the exact tracked receipt and still keeps release external', () => {
  const { fixtureRoot, productRoot } = cloneProductWithReceipt(validReceipt());
  try {
    const result = run(['--root', productRoot]);
    assert.equal(result.status, 0, result.stdout);
    assert.equal(result.stderr, '');
    const evidence = JSON.parse(result.stdout);
    assert.equal(evidence.status, 'PASS_SERVER_PROTOCOL_BOUNDARY');
    assert.equal(evidence.promotion_allowed, true);
    assert.equal(evidence.release_allowed, false);
    assert.equal(evidence.evidence_receipt.status, 'VERIFIED');
    assert.equal(evidence.evidence_receipt.contract_valid, true);
    assert.equal(evidence.external_gates.postgres.status, 'PASS');
    assert.equal(evidence.external_gates.device_or_emulator.status, 'BLOCKED_EXTERNAL');
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test('script parses before a boundary run', () => {
  const result = spawnSync(process.execPath, ['--check', script], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
