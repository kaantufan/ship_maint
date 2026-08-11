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

function candidateAccessRemoteFixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-candidate-access-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'neryth');
  const home = path.join(dir, 'home');
  const state = path.join(home, '.local/state/neryth');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(project, 'docker-compose.prod.yml'), 'services: {}\n');
  fs.writeFileSync(path.join(project, '.env'), 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false\n', { mode: 0o600 });
  fs.writeFileSync(path.join(state, 'deployed-sha'), `${sha}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(state, 'release-image-digests.json'), `${JSON.stringify({
    version: 1, sha,
    images: { backend: `sha256:${'b'.repeat(64)}`, frontend: `sha256:${'c'.repeat(64)}`, worker: `sha256:${'d'.repeat(64)}` },
  })}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(state, `.candidate-origin-access-${sha}`),
    `203.0.113.9/32\n${'x'.repeat(43)}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(bin, 'flock'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'stat'), '#!/bin/sh\ncase "$2" in "%u") id -u ;; "%a") printf "600\\n" ;; esac\n', { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
if [ "$1" = rev-parse ]; then printf '${sha}\\n'; fi
exit 0
`, { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/sh
set -eu
project=${JSON.stringify(project)}
if [ "$1" = context ]; then
  [ "$2" != show ] || { printf 'default\\n'; exit 0; }
  printf '[{"Name":"default","Endpoints":{"docker":{"Host":"unix:///var/run/docker.sock","SkipTLSVerify":false}}}]\\n'
elif [ "$1" = compose ]; then
  case "$*" in *"ps -q backend"*) printf 'backend-id\\n' ;; *"ps -q frontend"*) printf 'frontend-id\\n' ;; esac
elif [ "$1" = inspect ]; then
  case "$*" in
    *".Image"*backend-id*) printf 'sha256:${'b'.repeat(64)}\\n' ;;
    *".Image"*frontend-id*) printf 'sha256:${'c'.repeat(64)}\\n' ;;
    *".Config.Env"*backend-id*) grep '^CUTOVER_CONTROL_PLANE_COMMISSIONING=' "$project/.env" ;;
    *".Config.Env"*frontend-id*)
      if grep -q '^SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=' "$project/.env"; then
        grep '^SERVER_SWITCH_CANDIDATE_' "$project/.env"
      else
        printf 'SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=127.0.0.1/32\\nSERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=neryth-candidate-origin-access-disabled\\n'
      fi ;;
    *frontend-id*) printf '%s\\n' "\${FAKE_FRONTEND_STATUS:-healthy}" ;;
    *) printf 'healthy\\n' ;;
  esac
fi
`, { mode: 0o700 });
  const body = remoteBody('REMOTE_CANDIDATE_ACCESS').split('/home/nerythdeploy/neryth').join(project);
  const run = (action, extraEnv = {}) => spawnSync('bash', ['-s', '--', project, sha, action], {
    input: body, encoding: 'utf8', env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, ...extraEnv },
  });
  return { project, run };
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
  *) printf '%s\\n' '{"receiptSha256":"${'e'.repeat(64)}","releaseEvidenceSignerFingerprint":"${'A'.repeat(40)}"}' ;;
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

function commissioningFixture() {
  const item = fixture();
  fs.writeFileSync(path.join(item.bin, 'node'), `#!/bin/sh
case "$1" in
  *commission-identity-email.mjs)
    phase=''; output=''
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --phase) phase="$2"; shift 2 ;;
        --output) output="$2"; shift 2 ;;
        *) shift ;;
      esac
    done
    printf '{"schema_version":1,"kind":"identity-email-commissioning","mode":"live","phase":"%s","status":"%s","release_sha":"%s"}\\n' \\
      "\${FAKE_COMMISSION_PHASE:-$phase}" "\${FAKE_COMMISSION_STATUS:-passed}" "\${FAKE_COMMISSION_SHA:-${'a'.repeat(40)}}" > "$output"
    chmod 600 "$output"
    ;;
  *) exec "${process.execPath}" "$@" ;;
esac
`, { mode: 0o700 });
  fs.writeFileSync(path.join(item.bin, 'curl'), `#!/bin/sh
header=''; body=''; resolved=false
while [ "$#" -gt 0 ]; do
  case "$1" in
    --resolve) resolved=true; shift 2 ;;
    --dump-header) header="$2"; shift 2 ;;
    --output) body="$2"; shift 2 ;;
    *) shift ;;
  esac
done
if [ "$resolved" = true ]; then printf '000'; exit 7; fi
printf 'HTTP/1.1 200 OK\\nserver: cloudflare\\ncf-ray: fixture\\n\\n' > "$header"
printf '{}' > "$body"
printf '200'
`, { mode: 0o700 });
  fs.writeFileSync(path.join(item.bin, 'gpg'), `#!/bin/sh
output=''; status=false
while [ "$#" -gt 0 ]; do
  case "$1" in
    --output) output="$2"; shift 2 ;;
    --status-fd) status=true; shift 2 ;;
    *) shift ;;
  esac
done
if [ "$status" = true ]; then printf '[GNUPG:] VALIDSIG ${'A'.repeat(40)} 0 0 0 0 0 0 0 0\\n'; exit 0; fi
[ -z "$output" ] || : > "$output"
exit 0
`, { mode: 0o700 });
  return item;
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
  assert.match(source, /--commission-only/);
  assert.match(source, /--commission-identity-email-phase/);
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
  assert.match(source, /recovery_encryption_subkey_keygrip/);
  assert.match(source, /recoveryEncryptionSubkeyKeygrip/);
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
    'https://${hostname}/api/health',
    "server:[[:space:]]*cloudflare",
    'candidate-origin-revocation-${EXPECTED_SHA}.json',
    'candidateCoreSha256',
    'evidenceSha256:$evidenceSha',
    'signatureSha256:$signatureSha',
  ]) assert.ok(source.includes(required), required);
  assert.doesNotMatch(source, /\/api\/v1\/health/);
  assert.ok(source.indexOf('install_candidate_exception') < source.indexOf('k6 run'));
  assert.ok(source.indexOf('revoke_and_attest_candidate_exception "$RUN_RESULT" "$CANDIDATE_CORE_SHA256"')
    < source.indexOf('--detach-sign --output "$signature" "$receipt"'));
  assert.doesNotMatch(source, /printf[^\n]*(candidate_source_cidr|origin_attestation)[^\n]*>&[12]/);
});

test('single-phase commissioning is separately approved, bounded by the exception, and cannot leak its secret through argv or evidence', () => {
  assert.match(source, /COMMISSION_BASE_URL='https:\/\/app\.neryth\.com'/);
  assert.match(source, /COMMISSION_CANDIDATE_MANIFEST="\$MANIFEST_PATH"/);
  assert.match(source, /COMMISSION_CANDIDATE_EXPECTED_SHA="\$EXPECTED_SHA"/);
  assert.match(source, /COMMISSION_CANDIDATE_ORIGIN_ATTESTATION="\$origin_attestation"/);
  assert.match(source, /commission-identity-email\.mjs/);
  assert.match(source, /RUN_SERVER_SWITCH_COMMISSIONING:\$\{EXPECTED_SHA\}:\$\{COMMISSION_PHASE\}/);
  assert.match(source, /Commissioning-only mode requires both --commission-only and --commission-identity-email-phase/);
  assert.match(source, /\[ "\$COMMISSION_ONLY" = true \] \|\| command -v k6/);
  assert.match(source, /commission-origin-revocation-\$\{COMMISSION_PHASE\}-\$\{EXPECTED_SHA\}\.json/);
  assert.match(source, /server-switch-commissioning-origin-revocation/);
  assert.match(source, /commissionEvidenceSha256/);
  assert.match(source, /\.phase == \$phase/);
  assert.match(source, /\.status == "passed"/);
  assert.match(source, /\.release_sha == \$sha/);
  assert.match(source, /COMMISSION_EVIDENCE_SHA256="\$\(sha256sum "\$commission_output"/);
  assert.ok(source.indexOf('install_candidate_exception') < source.indexOf('if [ "$COMMISSION_ONLY" = true ]; then', source.indexOf('hostname=')));
  assert.ok(source.indexOf('revoke_and_attest_candidate_exception "$RUN_RESULT" \'\'') < source.indexOf('sample_resources'));
  assert.doesNotMatch(source, /commission-identity-email\.mjs[^\n]*origin_attestation/);
});

test('commission-only mode rejects incomplete phase contracts before any SSH or output mutation', () => {
  const item = fixture();
  try {
    const missingPhase = spawnSync('bash', [runner, '--apply', '--expected-sha', sha,
      '--manifest', item.manifestPath, '--result-dir', item.results,
      '--recovery-key-revocation-receipt', item.recoveryReceipt, '--commission-only'], {
      cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${item.bin}:${process.env.PATH}` },
    });
    assert.notEqual(missingPhase.status, 0);
    assert.match(missingPhase.stderr, /requires both --commission-only and --commission-identity-email-phase/);
    assert.deepEqual(fs.readdirSync(item.results), []);
  } finally {
    fs.rmSync(item.dir, { recursive: true, force: true });
  }
});

test('commission-only phase approval and phase-specific output collision fail closed before installing the exception', () => {
  const item = fixture();
  const phaseOutput = path.join(item.results, `commission-identity-email-provision-${sha}.json`);
  fs.writeFileSync(phaseOutput, '{}', { mode: 0o600 });
  const args = ['--apply', '--expected-sha', sha, '--manifest', item.manifestPath,
    '--result-dir', item.results, '--recovery-key-revocation-receipt', item.recoveryReceipt,
    '--commission-only', '--commission-identity-email-phase', 'provision'];
  const env = {
    ...process.env, PATH: `${item.bin}:${process.env.PATH}`,
    RELEASE_EVIDENCE_SIGNING_FINGERPRINT: 'a'.repeat(40),
    NERYTH_CANDIDATE_SOURCE_CIDR: '203.0.113.9/32',
    NERYTH_CANDIDATE_ORIGIN_ATTESTATION: 'a'.repeat(43),
  };
  try {
    const wrongApproval = spawnSync('bash', [runner, ...args], {
      cwd: root, encoding: 'utf8', env: { ...env, SERVER_SWITCH_ACTION_APPROVAL: `RUN_SERVER_SWITCH_CANDIDATE_LOAD:${sha}` },
    });
    assert.notEqual(wrongApproval.status, 0);
    assert.match(wrongApproval.stderr, /exact phase action-time approval/);
    const collision = spawnSync('bash', [runner, ...args], {
      cwd: root, encoding: 'utf8', env: { ...env, SERVER_SWITCH_ACTION_APPROVAL: `RUN_SERVER_SWITCH_COMMISSIONING:${sha}:provision` },
    });
    assert.notEqual(collision.status, 0);
    assert.match(collision.stderr, /Commissioning output already exists; refusing to overwrite/);
    assert.equal(fs.readFileSync(phaseOutput, 'utf8'), '{}');
  } finally {
    fs.rmSync(item.dir, { recursive: true, force: true });
  }
});

test('commissioning failure and signals retain the existing EXIT/INT/TERM revoke invariant', () => {
  assert.match(source, /trap cleanup EXIT/);
  assert.match(source, /trap 'exit 130' INT/);
  assert.match(source, /trap 'exit 143' TERM/);
  assert.match(source, /RUN_RESULT="PASSED_COMMISSIONING_\$\{COMMISSION_PHASE\}"/);
  assert.match(source, /if \[ "\$CANDIDATE_EXCEPTION_INSTALLED" = true \] && \[ "\$REVOCATION_COMPLETED" = false \]; then/);
  assert.match(source, /revoke_and_attest_candidate_exception "\$RUN_RESULT" "\$CANDIDATE_CORE_SHA256"/);
});

test('commissioning revoke evidence signs the validated phase evidence digest and exposes later tampering', () => {
  const item = commissioningFixture();
  const args = ['--apply', '--expected-sha', sha, '--manifest', item.manifestPath,
    '--result-dir', item.results, '--recovery-key-revocation-receipt', item.recoveryReceipt,
    '--commission-only', '--commission-identity-email-phase', 'provision'];
  const env = {
    ...process.env, PATH: `${item.bin}:${process.env.PATH}`,
    SERVER_SWITCH_ACTION_APPROVAL: `RUN_SERVER_SWITCH_COMMISSIONING:${sha}:provision`,
    RELEASE_EVIDENCE_SIGNING_FINGERPRINT: 'a'.repeat(40),
    NERYTH_CANDIDATE_SOURCE_CIDR: '203.0.113.9/32',
    NERYTH_CANDIDATE_ORIGIN_ATTESTATION: 'a'.repeat(43),
  };
  try {
    const result = spawnSync('bash', [runner, ...args], { cwd: root, encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
    const commissionPath = path.join(item.results, `commission-identity-email-provision-${sha}.json`);
    const revocationPath = path.join(item.results, `commission-origin-revocation-provision-${sha}.json`);
    const revocation = JSON.parse(fs.readFileSync(revocationPath, 'utf8'));
    const digest = require('node:crypto').createHash('sha256').update(fs.readFileSync(commissionPath)).digest('hex');
    assert.equal(revocation.phase, 'provision');
    assert.equal(revocation.runResult, 'PASSED_COMMISSIONING_provision');
    assert.equal(revocation.commissionEvidenceSha256, digest);
    fs.appendFileSync(commissionPath, '\n{"tampered":true}\n');
    const tampered = require('node:crypto').createHash('sha256').update(fs.readFileSync(commissionPath)).digest('hex');
    assert.notEqual(revocation.commissionEvidenceSha256, tampered);
  } finally {
    fs.rmSync(item.dir, { recursive: true, force: true });
  }
});

test('phase, status, or release-mismatched commissioning evidence cannot be hashed into a successful phase revocation', () => {
  const mismatches = [
    { FAKE_COMMISSION_PHASE: 'reset' },
    { FAKE_COMMISSION_STATUS: 'failed' },
    { FAKE_COMMISSION_SHA: 'b'.repeat(40) },
  ];
  for (const mismatch of mismatches) {
    const item = commissioningFixture();
    const args = ['--apply', '--expected-sha', sha, '--manifest', item.manifestPath,
      '--result-dir', item.results, '--recovery-key-revocation-receipt', item.recoveryReceipt,
      '--commission-only', '--commission-identity-email-phase', 'activate'];
    const env = {
      ...process.env, PATH: `${item.bin}:${process.env.PATH}`,
      SERVER_SWITCH_ACTION_APPROVAL: `RUN_SERVER_SWITCH_COMMISSIONING:${sha}:activate`,
      RELEASE_EVIDENCE_SIGNING_FINGERPRINT: 'a'.repeat(40),
      NERYTH_CANDIDATE_SOURCE_CIDR: '203.0.113.9/32',
      NERYTH_CANDIDATE_ORIGIN_ATTESTATION: 'a'.repeat(43),
      ...mismatch,
    };
    try {
      const result = spawnSync('bash', [runner, ...args], { cwd: root, encoding: 'utf8', env });
      assert.notEqual(result.status, 0, JSON.stringify(mismatch));
      assert.match(result.stderr, /phase, status, or release binding is invalid/, JSON.stringify(mismatch));
      const revocationPath = path.join(item.results, `commission-origin-revocation-activate-${sha}.json`);
      const revocation = JSON.parse(fs.readFileSync(revocationPath, 'utf8'));
      assert.equal(revocation.commissionEvidenceSha256, null, JSON.stringify(mismatch));
      assert.notEqual(revocation.runResult, 'PASSED_COMMISSIONING_activate', JSON.stringify(mismatch));
    } finally {
      fs.rmSync(item.dir, { recursive: true, force: true });
    }
  }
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

test('real candidate-access heredoc keeps frontend candidate keys for commission-install and revokes them afterward', (t) => {
  const item = candidateAccessRemoteFixture(t);
  const installed = item.run('commission-install');
  assert.equal(installed.status, 0, installed.stderr || installed.stdout);
  const installedEnv = fs.readFileSync(path.join(item.project, '.env'), 'utf8');
  assert.match(installedEnv, /^SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=203\.0\.113\.9\/32$/m);
  assert.match(installedEnv, /^SERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=x{43}$/m);
  assert.equal((installedEnv.match(/^CUTOVER_CONTROL_PLANE_COMMISSIONING=true$/gm) || []).length, 1);

  const revoked = item.run('commission-revoke');
  assert.equal(revoked.status, 0, revoked.stderr || revoked.stdout);
  const revokedEnv = fs.readFileSync(path.join(item.project, '.env'), 'utf8');
  assert.doesNotMatch(revokedEnv, /^SERVER_SWITCH_CANDIDATE_/m);
  assert.equal((revokedEnv.match(/^CUTOVER_CONTROL_PLANE_COMMISSIONING=false$/gm) || []).length, 1);
});

test('candidate access accepts running Caddy without a healthcheck but rejects unhealthy frontend state', (t) => {
  const running = candidateAccessRemoteFixture(t);
  const installed = running.run('commission-install', { FAKE_FRONTEND_STATUS: 'running' });
  assert.equal(installed.status, 0, installed.stderr || installed.stdout);
  const revoked = running.run('commission-revoke', { FAKE_FRONTEND_STATUS: 'running' });
  assert.equal(revoked.status, 0, revoked.stderr || revoked.stdout);

  const unhealthy = candidateAccessRemoteFixture(t);
  const rejected = unhealthy.run('commission-install', { FAKE_FRONTEND_STATUS: 'unhealthy' });
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /frontend did not become ready/);
});
