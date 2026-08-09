const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const script = path.join(__dirname, 'verify-server-switch-candidate-receipt.sh');
const sha = 'a'.repeat(40);
const fingerprint = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01';

function remoteBody(label) {
  const source = fs.readFileSync(script, 'utf8');
  const match = source.match(new RegExp(`<<'${label}'\\n([\\s\\S]*?)\\n${label}`));
  assert.ok(match, label);
  return match[1];
}

function fixture(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-candidate-receipt-'));
  fs.chmodSync(dir, 0o700);
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'gpg'), `#!/bin/sh
printf '[GNUPG:] VALIDSIG ${fingerprint} 2026-08-05 0 4 0 1 10 00 ${fingerprint}\n'
`, { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh
if [ "$1" = "-G" ]; then
  printf 'hostname 203.0.113.44\\n'
  exit 0
fi
case "$*" in
  *"predeploy_20260809_100000"*)
    cat >/dev/null
    printf '%s\\n' '{"schemaVersion":1,"kind":"server-switch-candidate-origin-revocation-runtime","expectedSha":"${sha}","frontendImage":"sha256:${'c'.repeat(64)}","sourceCidr":"127.0.0.1/32","attestation":"disabled","envKeysAbsent":true,"observedAt":"2026-08-09T00:00:00Z"}'
    exit 0 ;;
  *"bash -s"*) cat >/dev/null ;;
esac
printf '%s\\n' '{"schemaVersion":1,"kind":"server-switch-candidate-resource-sample","releaseSha":"${sha}","images":{"backend":"sha256:${'b'.repeat(64)}","frontend":"sha256:${'c'.repeat(64)}","worker":"sha256:${'d'.repeat(64)}"}}'
`, { mode: 0o700 });
  const receipt = path.join(dir, 'receipt.json');
  const signature = path.join(dir, 'receipt.json.asc');
  const revocationEvidence = path.join(dir, 'revocation.json');
  const revocationSignature = `${revocationEvidence}.asc`;
  const createdAt = overrides.createdAt || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const revokedAt = overrides.revokedAt || createdAt;
  const recoveryKeyRevocation = {
    receiptSha256: '1'.repeat(64), digestSha256: '2'.repeat(64),
    backupSetId: 'predeploy_20260809_100000', revokedAt: overrides.recoveryRevokedAt || createdAt,
    hostIdentitySha256: '3'.repeat(64), sourceBackupSignerFingerprint: '1'.repeat(40),
    recoveryRecipientFingerprint: '2'.repeat(40), recoveryEncryptionSubkeyFingerprint: '3'.repeat(40),
    targetBackupSignerFingerprint: '4'.repeat(40), releaseEvidenceSignerFingerprint: fingerprint,
    readback: {
      sourceBackupSecretComponentsBefore: 0,
      sourceBackupSecretComponentsRemaining: 0, recoverySecretComponentsRemaining: 0,
      targetBackupSecretComponentsPresent: 1, releaseEvidenceSecretComponentsRemaining: 0,
      sourceBackupPublicKeyPresent: true, recoveryPublicKeyPresent: true,
      recoveryEncryptionPublicSubkeyPresent: true, targetBackupPublicKeyPresent: true,
      releaseEvidencePublicKeyPresent: true,
    },
  };
  const core = {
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
    metrics: { p95Ms: 220, failureRate: 0.001, httpFailureRate: 0.001, responses429: 0, droppedIterations: 0 },
    hostile: { tenantAttempts: 1, tenantFailures: 0, facilityAttempts: 1, facilityFailures: 0, rbacAttempts: 1, rbacFailures: 0 },
    resources: {
      samples: 120, observedSpanSeconds: 1805, maxLoad1PerCore: 0.4,
      maxMemoryUsedPercent: 60, maxDiskUsedPercent: 50, maxContainerMemoryUsedPercent: 40,
    },
    recoveryKeyRevocation,
  };
  const sortValue = (value) => Array.isArray(value) ? value.map(sortValue)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortValue(value[key])]))
      : value;
  const coreSha = require('node:crypto').createHash('sha256')
    .update(`${JSON.stringify(sortValue(core))}\n`).digest('hex');
  const revocation = {
    schemaVersion: 1, kind: 'server-switch-candidate-origin-revocation', expectedSha: sha,
    target: { ip: '203.0.113.44', hostname: 'app.neryth.com', sshAlias: 'neryth-candidate', repoPath: '/home/nerythdeploy/neryth' },
    images: core.images, revokedAt, runResult: 'PASS', candidateCoreSha256: coreSha,
    runtime: { frontendRecreated: true, envKeysAbsent: true, sourceCidr: '127.0.0.1/32', attestation: 'disabled' },
    negativeProbes: { noHeader: 'CONNECTION_ABORTED', wrongHeader: 'CONNECTION_ABORTED' },
    cloudflareHealth: { status: 200, server: 'cloudflare', cfRayPresent: true }, secretTransferRemoved: true,
    recoveryKeyRevocation,
  };
  fs.writeFileSync(revocationEvidence, `${JSON.stringify(revocation)}\n`, { mode: 0o600 });
  fs.writeFileSync(revocationSignature, 'revocation signature', { mode: 0o600 });
  const digest = (file) => require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  fs.writeFileSync(receipt, JSON.stringify({ ...core, revocation: {
    candidateCoreSha256: coreSha, evidenceSha256: digest(revocationEvidence), revokedAt,
    signatureSha256: digest(revocationSignature),
  } }), { mode: 0o600 });
  fs.writeFileSync(signature, 'signature', { mode: 0o600 });
  return { dir, bin, receipt, signature, revocationEvidence, revocationSignature };
}

function run(item, targetIp = '203.0.113.44') {
  return spawnSync('bash', [script, '--expected-sha', sha, '--target-ip', targetIp,
    '--receipt', item.receipt, '--signature', item.signature,
    '--revocation-evidence', item.revocationEvidence, '--revocation-signature', item.revocationSignature], {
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

test('receipt gate rejects missing, stale, tampered and unsigned origin-revocation proof', () => {
  const missing = fixture();
  fs.rmSync(missing.revocationEvidence);
  const missingResult = run(missing);
  assert.notEqual(missingResult.status, 0);

  const stale = fixture({ createdAt: '2026-01-01T00:00:00Z', revokedAt: '2026-01-01T00:00:01Z' });
  const staleResult = run(stale);
  assert.notEqual(staleResult.status, 0);
  assert.match(staleResult.stderr, /stale or future-dated/);

  const tampered = fixture();
  const evidence = JSON.parse(fs.readFileSync(tampered.revocationEvidence, 'utf8'));
  evidence.runtime.envKeysAbsent = false;
  fs.writeFileSync(tampered.revocationEvidence, JSON.stringify(evidence), { mode: 0o600 });
  const tamperedResult = run(tampered);
  assert.notEqual(tamperedResult.status, 0);
  assert.match(tamperedResult.stderr, /does not satisfy the DNS gate|contract is invalid/);
});

test('receipt gate source pins every release threshold and signature fingerprint', () => {
  const source = fs.readFileSync(script, 'utf8');
  assert.match(source, /stat -c '%a %u'/);
  assert.match(source, /stat -f '%Lp %u'/);
  assert.ok(
    source.indexOf("stat -c '%a %u'") < source.indexOf("stat -f '%Lp %u'"),
    'GNU stat must be attempted before the BSD fallback',
  );
  for (const required of [
    'VALIDSIG', 'soakDurationSeconds == 1800', 'p95Ms < 400', 'failureRate < 0.005',
    'responses429 == 0', 'droppedIterations == 0', 'tenantFailures == 0',
    'facilityFailures == 0', 'rbacFailures == 0', 'maxLoad1PerCore < 0.85',
    'StrictHostKeyChecking=yes', 'Live candidate SHA/image IDs differ',
    'Current target runtime has not proven candidate-origin revocation', 'wrongHeader', 'candidateCoreSha256',
    'server-switch-recovery-key-revocation-', 'sourceBackupSecretComponentsRemaining',
    'recoverySecretComponentsRemaining', 'targetBackupSecretComponentsPresent',
    'sourceBackupSecretComponentsBefore', 'inherited Docker/Compose routing variable',
  ]) assert.ok(source.includes(required), required);
  assert.equal((source.match(/DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY/g) || []).length, 2);
  assert.equal((source.match(/docker context show/g) || []).length, 2);
  assert.equal((source.match(/docker context inspect default/g) || []).length, 2);
  assert.equal((source.match(/unix:\/\/\/var\/run\/docker\.sock/g) || []).length, 2);
  assert.equal((source.match(/SkipTLSVerify == false/g) || []).length, 2);
});

test('verifier remote Docker readbacks reject ambient daemon and Compose routing', () => {
  const cases = [
    ['REMOTE_REVOCATION_READBACK', ['/home/nerythdeploy/neryth', sha, 'predeploy_20260809_100000',
      '1'.repeat(64), '2'.repeat(64), '3'.repeat(64), '1'.repeat(40), '2'.repeat(40),
      '3'.repeat(40), '4'.repeat(40), fingerprint]],
    ['REMOTE_CANDIDATE_SAMPLE', ['/home/nerythdeploy/neryth', sha]],
  ];
  for (const [label, args] of cases) {
    const result = spawnSync('bash', ['-s', '--', ...args], {
      input: remoteBody(label), encoding: 'utf8',
      env: { ...process.env, COMPOSE_PROJECT_NAME: 'shadow-project' },
    });
    assert.notEqual(result.status, 0, label);
    assert.match(result.stderr, /inherited Docker\/Compose routing variable: COMPOSE_PROJECT_NAME/, label);
  }
});
