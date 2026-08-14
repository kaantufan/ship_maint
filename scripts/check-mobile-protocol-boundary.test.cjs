'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts/check-mobile-protocol-boundary.cjs');

function run(args = [], env = process.env) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...env },
  });
}

test('protocol checker binds the integrated product, client, server, shared and migration evidence', () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const evidence = JSON.parse(result.stdout);

  assert.equal(evidence.schema_version, 2);
  assert.equal(evidence.kind, 'mobile-protocol-boundary');
  assert.equal(evidence.status, 'LOCAL_STATIC_CONVERGENCE_PASS');
  assert.equal(evidence.promotion_allowed, false);
  assert.equal(evidence.releaseAllowed, false);
  assert.match(evidence.product.sha, /^[0-9a-f]{40}$/);
  for (const scope of ['client', 'server', 'shared']) {
    assert.match(evidence[scope].sha, /^[0-9a-f]{40}$/);
    assert.match(evidence[scope].digest_sha256, /^[0-9a-f]{64}$/);
    assert.ok(evidence[scope].entries.length > 0);
  }
  assert.equal(evidence.migrations.expected, 12);
  assert.equal(evidence.migrations.present, 12);
  assert.match(evidence.migrations.tree_sha, /^[0-9a-f]{40}$/);
  assert.match(evidence.migrations.digest_sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(evidence.client_server_contract.kill_switches, [
    'mobileAccessDisabled', 'offlineWritesDisabled', 'pushRegistrationDisabled',
    'pushDeliveryDisabled', 'fieldOperationsDisabled', 'realtimeDisabled',
  ]);
});

test('checker output is source-only, secret-free and never claims device or store readiness', () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /Bearer\s|refreshToken|setupToken|DATABASE_URL|OPENAI_API_KEY/i);
  const evidence = JSON.parse(result.stdout);
  assert.equal(evidence.external_gates.device.status, 'BLOCKED_EXTERNAL_INPUT');
  assert.equal(evidence.external_gates.artifact.status, 'BLOCKED_EXTERNAL_INPUT');
  assert.equal(evidence.external_gates.signing.status, 'BLOCKED_EXTERNAL_INPUT');
  assert.equal(evidence.external_gates.store.status, 'BLOCKED_EXTERNAL_INPUT');
  assert.equal(evidence.safety.product_writes, false);
  assert.equal(evidence.safety.device_mutations, false);
  assert.equal(evidence.safety.secrets_logged, false);
});

test('script parses before a boundary run', () => {
  const result = spawnSync(process.execPath, ['--check', script], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('checker guard failures never claim release readiness', () => {
  const result = run(['--unknown']);
  assert.equal(result.status, 2);
  const evidence = JSON.parse(result.stdout);
  assert.equal(evidence.status, 'FAILED_GUARD');
  assert.equal(evidence.releaseAllowed, false);
  assert.equal(evidence.external_gates.device.status, 'BLOCKED_EXTERNAL_INPUT');
});

test('checker rejects server and shared identities that differ from the reviewed integration', () => {
  const checker = require('./check-mobile-protocol-boundary.cjs');
  const evidence = checker.auditBoundary(root);
  for (const mutate of [
    (value) => { value.server.sha = '0'.repeat(40); },
    (value) => { value.shared.digest_sha256 = '0'.repeat(64); },
    (value) => { value.migrations.tree_sha = '0'.repeat(40); },
  ]) {
    const forged = globalThis.structuredClone(evidence);
    mutate(forged);
    assert.throws(() => checker.validateEvidence(forged), /differs from reviewed integration/);
  }
});
