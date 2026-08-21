const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const script = path.join(__dirname, 'verify-server-switch-candidate-receipt.sh');
const sha = 'a'.repeat(40);
const fingerprint = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01';

function fixture(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-candidate-receipt-'));
  fs.chmodSync(dir, 0o700);
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'gpg'), `#!/bin/sh
while [ "$#" -gt 2 ]; do shift; done
expected="$(tr -d '[:space:]' < "$1")"
observed="$(/usr/bin/shasum -a 256 "$2" | awk '{print $1}')"
[ "$expected" = "$observed" ] || exit 1
printf '[GNUPG:] VALIDSIG ${fingerprint} 2026-08-05 0 4 0 1 10 00 ${fingerprint}\n'
`, { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh
if [ "$1" = "-G" ]; then
  printf 'hostname 203.0.113.44\\n'
  exit 0
fi
printf '%s\\n' '{"schemaVersion":1,"kind":"server-switch-candidate-resource-sample","releaseSha":"${sha}","images":{"backend":"sha256:${'b'.repeat(64)}","frontend":"sha256:${'c'.repeat(64)}","worker":"sha256:${'d'.repeat(64)}"}}'
`, { mode: 0o700 });
  const receipt = path.join(dir, 'receipt.json');
  const signature = path.join(dir, 'receipt.json.asc');
  const createdAt = overrides.createdAt || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  fs.writeFileSync(receipt, JSON.stringify({
    schemaVersion: 1,
    kind: 'server-switch-candidate-gate',
    profile: 'server-switch-candidate-100vu',
    result: 'PASS',
    expectedSha: sha,
    createdAt,
    target: {
      ip: '203.0.113.44', sshAlias: 'neryth-candidate',
      deployUser: 'nerythdeploy', repoPath: '/home/nerythdeploy/neryth',
      stateDir: '/home/nerythdeploy/.local/state/neryth',
    },
    images: {
      backend: `sha256:${'b'.repeat(64)}`,
      frontend: `sha256:${'c'.repeat(64)}`,
      worker: `sha256:${'d'.repeat(64)}`,
    },
    schedule: { vus: 100, soakDurationSeconds: 1800, observedRunDurationMs: 1830000, hostOverride: true },
    metrics: { iterations: 120000, p95Ms: 220, failureRate: 0.001, httpFailureRate: 0.001, responses429: 0, droppedIterations: 0 },
    hostile: { tenantAttempts: 1, tenantFailures: 0, facilityAttempts: 1, facilityFailures: 0, rbacAttempts: 1, rbacFailures: 0 },
    resources: {
      samples: 120, observedSpanSeconds: 1805, maxLoad1PerCore: 0.4,
      maxMemoryUsedPercent: 60, maxDiskUsedPercent: 50, maxContainerMemoryUsedPercent: 40,
    },
    evidence: {
      fixtureAttestationSha256: '1'.repeat(64), fixtureStateDigest: '2'.repeat(64),
      fixtureRunNonce: '3'.repeat(32), fixtureCleanupReceiptSha256: '4'.repeat(64),
      originApplyReceiptSha256: '5'.repeat(64), originOriginalConfigSha256: '6'.repeat(64),
      originOverrideConfigSha256: '7'.repeat(64), originRestoreReceiptSha256: '8'.repeat(64),
      ownerIpv4: '198.51.100.23',
    },
  }), { mode: 0o600 });
  fs.writeFileSync(signature, crypto.createHash('sha256').update(fs.readFileSync(receipt)).digest('hex'), { mode: 0o600 });
  return { dir, bin, receipt, signature };
}

function replaceReceipt(item, mutate, resign = true) {
  const value = JSON.parse(fs.readFileSync(item.receipt, 'utf8'));
  mutate(value);
  fs.writeFileSync(item.receipt, JSON.stringify(value), { mode: 0o600 });
  if (resign) fs.writeFileSync(item.signature,
    crypto.createHash('sha256').update(fs.readFileSync(item.receipt)).digest('hex'), { mode: 0o600 });
}

function run(item, targetIp = '203.0.113.44') {
  return spawnSync('bash', [script, '--expected-sha', sha, '--target-ip', targetIp,
    '--receipt', item.receipt, '--signature', item.signature], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${item.bin}:${process.env.PATH}`,
      RELEASE_EVIDENCE_SIGNING_FINGERPRINT: fingerprint,
    },
  });
}

test('fresh exact signed receipt satisfies the read-only DNS gate', () => {
  const result = run(fixture());
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /result=PASS/);
});

test('receipt gate rejects target drift and stale evidence', () => {
  const targetResult = run(fixture(), '203.0.113.45');
  assert.notEqual(targetResult.status, 0);
  assert.match(targetResult.stderr, /does not satisfy the DNS gate/);

  const stale = fixture({ createdAt: '2026-01-01T00:00:00Z' });
  const staleResult = run(stale);
  assert.notEqual(staleResult.status, 0);
  assert.match(staleResult.stderr, /stale or future-dated/);
});

test('receipt gate source pins every release threshold and signature fingerprint', () => {
  const source = fs.readFileSync(script, 'utf8');
  for (const required of [
    'VALIDSIG', 'soakDurationSeconds == 1800', 'p95Ms < 400', 'failureRate < 0.005',
    'responses429 == 0', 'droppedIterations == 0', 'tenantFailures == 0',
    'facilityFailures == 0', 'rbacFailures == 0', 'maxLoad1PerCore < 0.85',
    'StrictHostKeyChecking=yes', 'Live candidate SHA/image IDs differ',
    'fixtureCleanupReceiptSha256', 'originRestoreReceiptSha256', 'fixtureRunNonce',
  ]) assert.ok(source.includes(required), required);
});

test('receipt gate rejects unsigned, missing, and malformed fixture/origin evidence', () => {
  const unsigned = fixture();
  fs.unlinkSync(unsigned.signature);
  assert.notEqual(run(unsigned).status, 0);

  const missing = fixture();
  replaceReceipt(missing, (value) => { delete value.evidence.originRestoreReceiptSha256; });
  const missingResult = run(missing);
  assert.notEqual(missingResult.status, 0);
  assert.match(missingResult.stderr, /does not satisfy the DNS gate/);

  const wrongHash = fixture();
  replaceReceipt(wrongHash, (value) => { value.evidence.fixtureCleanupReceiptSha256 = 'wrong-hash'; });
  const wrongHashResult = run(wrongHash);
  assert.notEqual(wrongHashResult.status, 0);
  assert.match(wrongHashResult.stderr, /does not satisfy the DNS gate/);

  const wrongNonce = fixture();
  replaceReceipt(wrongNonce, (value) => { value.evidence.fixtureRunNonce = '3'.repeat(31); });
  const wrongNonceResult = run(wrongNonce);
  assert.notEqual(wrongNonceResult.status, 0);
  assert.match(wrongNonceResult.stderr, /does not satisfy the DNS gate/);
});

test('signature binds valid-looking evidence hashes and run nonce against post-sign mutation', () => {
  const item = fixture();
  replaceReceipt(item, (value) => {
    value.evidence.fixtureCleanupReceiptSha256 = '9'.repeat(64);
    value.evidence.fixtureRunNonce = 'a'.repeat(32);
  }, false);
  const result = run(item);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /signature verification failed/);
});
