'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts/check-mobile-protocol-boundary.cjs');
const mobileRepo = process.env.NERYTH_MOBILE_REPO || '/Users/kaantufan/Desktop/neryth-mobile-v1';

function run(args = [], env = process.env) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...env },
  });
}

test('protocol boundary is machine-readable and never promotes missing product code', () => {
  const result = run();
  assert.equal(result.stderr, '', `checker should emit JSON only: ${result.stderr}`);
  assert.notEqual(result.status, 0);
  const evidence = JSON.parse(result.stdout);
  assert.equal(evidence.schema_version, 1);
  assert.equal(evidence.kind, 'mobile-protocol-boundary');
  assert.equal(evidence.promotion_allowed, false);
  assert.equal(evidence.product.protocol_paths.length, 13);
  assert.equal(evidence.product.migration_paths.length, 11);
  assert.equal(evidence.product.protocol_paths.filter((entry) => !entry.present).length, 13);
  assert.equal(evidence.product.migration_paths.filter((entry) => !entry.present).length, 11);
  assert.equal(evidence.external_gates.postgres.status, 'SKIPPED');
  assert.equal(evidence.external_gates.device_or_emulator.status, 'SKIPPED');
  assert.deepEqual(
    evidence.risks.map((risk) => risk.code),
    ['TENANT_SCOPE_UNPROVEN', 'FACILITY_SCOPE_UNPROVEN', 'REPLAY_IDEMPOTENCY_UNPROVEN', 'ATTACHMENT_RACE_UNPROVEN'],
  );
  if (fs.existsSync(path.join(mobileRepo, '.git'))) {
    assert.equal(evidence.status, 'BLOCKED_MOBILE_PROTOCOL_NOT_IN_PRODUCT');
    assert.equal(evidence.mobile_source.candidates.length, 36);
    assert.ok(evidence.mobile_source.candidates.every((candidate) => (
      /^[0-9a-f]{40}$/.test(candidate.sha)
      && candidate.present
      && candidate.reachable_from_branch
    )));
  } else {
    assert.equal(evidence.status, 'FAILED_GUARD');
  }
});

test('missing product or mobile roots fail closed without stderr claims', () => {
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

test('script parses before a boundary run', () => {
  const result = spawnSync(process.execPath, ['--check', script], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
