const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const runner = path.join(__dirname, 'run-server-switch-candidate-gate.sh');
const source = fs.readFileSync(runner, 'utf8');
const sha = 'a'.repeat(40);

function remoteBody(label) {
  const match = source.match(new RegExp(`<<'${label}'\\n([\\s\\S]*?)\\n${label}`));
  assert.ok(match, label);
  return match[1];
}

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-candidate-runner-'));
  fs.chmodSync(dir, 0o700);
  const bin = path.join(dir, 'bin');
  const results = path.join(dir, 'results');
  fs.mkdirSync(bin, { mode: 0o700 });
  fs.mkdirSync(results, { mode: 0o700 });
  for (const command of ['k6', 'gpg']) fs.writeFileSync(path.join(bin, command), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh
case " $* " in
  *" -G "*) printf 'hostname 203.0.113.44\\n' ;;
  *) printf '%s\\n' '{"receiptSha256":"${'e'.repeat(64)}"}' ;;
esac
`, { mode: 0o700 });
  const manifestPath = path.join(dir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify({
    schemaVersion: 1,
    profile: 'server-switch-candidate-100vu',
    expectedSha: sha,
    target: {
      origin: 'https://app.neryth.com', hostname: 'app.neryth.com', ip: '203.0.113.44',
      sshAlias: 'neryth-candidate', deployUser: 'nerythdeploy',
      repoPath: '/home/nerythdeploy/neryth', stateDir: '/home/nerythdeploy/.local/state/neryth',
    },
    images: { backend: `sha256:${'b'.repeat(64)}`, frontend: `sha256:${'c'.repeat(64)}`, worker: `sha256:${'d'.repeat(64)}` },
    workload: { virtualUsers: 100, soakDurationSeconds: 1800, staticPaths: ['/', '/login'], apiHealthVirtualUser: 0, apiHealthEveryIterations: 10 },
    hostile: {
      tenant: { accessToken: 'a.b.c', foreignWorkOrderId: 'tenant-foreign' },
      facility: { accessToken: 'a.b.c', foreignWorkOrderId: 'facility-foreign' },
      rbac: { viewerAccessToken: 'a.b.c' },
    },
  }), { mode: 0o600 });
  const recoveryReceipt = '/home/nerythdeploy/.local/state/neryth/server-switch-recovery-key-revocation-predeploy_20260809_100000.json';
  return { dir, bin, results, manifestPath, recoveryReceipt };
}

test('dry-run validates immutable local inputs and pinned SSH target without launching load', () => {
  const item = fixture();
  const result = spawnSync('bash', [runner, '--dry-run', '--expected-sha', sha,
    '--manifest', item.manifestPath, '--result-dir', item.results,
    '--recovery-key-revocation-receipt', item.recoveryReceipt], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${item.bin}:${process.env.PATH}` },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /result=LOCAL_CONTRACT_VALID/);
  assert.deepEqual(fs.readdirSync(item.results), []);
});

test('runner requires action-time approval, pinned signing key, strict SSH, immutable outputs, and immediate signature read-back', () => {
  assert.match(source, /RUN_SERVER_SWITCH_CANDIDATE_LOAD:\$\{EXPECTED_SHA\}/);
  assert.match(source, /RELEASE_EVIDENCE_SIGNING_FINGERPRINT/);
  assert.match(source, /NERYTH_CANDIDATE_ORIGIN_ATTESTATION/);
  assert.match(source, /\^\[A-Za-z0-9_-\]\{43,128\}\$/);
  assert.match(source, /--include-system-env-vars --quiet --no-color/);
  assert.match(source, /StrictHostKeyChecking=yes/);
  assert.match(source, /BatchMode=yes/);
  assert.match(source, /Candidate output already exists; refusing to overwrite/);
  assert.match(source, /--status-fd 1 --verify/);
  assert.match(source, /VALIDSIG/);
  assert.match(source, /server-switch-recovery-key-revocation-/);
  assert.match(source, /source_backup_secret_components_remaining:0/);
  assert.match(source, /source_backup_secret_components_before/);
  assert.match(source, /recovery_secret_components_remaining:0/);
  assert.match(source, /target_backup_secret_components_present/);
  assert.match(source, /release_evidence_secret_components_remaining:0/);
  assert.match(source, /recoveryKeyRevocation:\$recoveryKeyRevocation/);
  assert.match(source, /inherited Docker\/Compose routing variable/);
  assert.equal((source.match(/DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY/g) || []).length, 3);
  assert.equal((source.match(/docker context show/g) || []).length, 3);
  assert.equal((source.match(/docker context inspect default/g) || []).length, 3);
  assert.equal((source.match(/unix:\/\/\/var\/run\/docker\.sock/g) || []).length, 3);
  assert.equal((source.match(/SkipTLSVerify == false/g) || []).length, 3);
  assert.match(source, /sample-server-switch-candidate-resources\.sh/);
  assert.match(source, /kill -TERM "\$K6_PID"/);
  assert.match(source, /kill -TERM "\$SAMPLER_PID"/);
  assert.match(source, /printf '%s\\n%s\\n' "\$candidate_source_cidr" "\$origin_attestation" \|[\s\S]*ssh/);
  assert.doesNotMatch(source, /ssh[^\n]*(candidate_source_cidr|origin_attestation)/);
});

test('runner owns the bounded exception lifecycle and signs fail-closed revocation proof', () => {
  for (const required of [
    'NERYTH_CANDIDATE_SOURCE_CIDR',
    'CANDIDATE_EXCEPTION_INSTALLED=true',
    'revoke_and_attest_candidate_exception "$RUN_RESULT" "$CANDIDATE_CORE_SHA256"',
    'docker compose -f "$compose_file" up -d --no-deps --force-recreate frontend',
    "SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=127.0.0.1/32",
    'SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=neryth-candidate-origin-access-disabled',
    "direct_origin_must_abort 'invalid-candidate-attestation'",
    "server:[[:space:]]*cloudflare",
    'candidate-origin-revocation-${EXPECTED_SHA}.json',
    'candidateCoreSha256',
    'evidenceSha256:$evidenceSha',
    'signatureSha256:$signatureSha',
  ]) assert.ok(source.includes(required), required);
  assert.ok(source.indexOf('install_candidate_exception') < source.indexOf('k6 run'));
  assert.ok(source.indexOf('revoke_and_attest_candidate_exception "$RUN_RESULT" "$CANDIDATE_CORE_SHA256"')
    < source.indexOf('--detach-sign --output "$signature" "$receipt"'));
  assert.doesNotMatch(source, /printf[^\n]*(candidate_source_cidr|origin_attestation)[^\n]*>&[12]/);
});

test('every runner Docker-capable remote heredoc rejects ambient daemon and Compose routing', () => {
  const cases = [
    ['REMOTE_RECOVERY_KEY_READBACK', ['/home/nerythdeploy/neryth', sha, '/tmp/recovery.json']],
    ['REMOTE_CANDIDATE_ACCESS', ['/home/nerythdeploy/neryth', sha, 'install']],
    ['REMOTE_CANDIDATE_SAMPLE', ['/home/nerythdeploy/neryth', sha]],
  ];
  for (const [label, args] of cases) {
    const result = spawnSync('bash', ['-s', '--', ...args], {
      input: remoteBody(label), encoding: 'utf8',
      env: { ...process.env, DOCKER_HOST: 'tcp://shadow.invalid:2375' },
    });
    assert.notEqual(result.status, 0, label);
    assert.match(result.stderr, /inherited Docker\/Compose routing variable: DOCKER_HOST/, label);
  }
});
