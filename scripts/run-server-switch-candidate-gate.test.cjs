const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const runner = path.join(__dirname, 'run-server-switch-candidate-gate.sh');
const source = fs.readFileSync(runner, 'utf8');
const sha = 'a'.repeat(40);

function remoteBody(label) {
  const match = source.match(new RegExp(`<<'${label}'(?: \\|\\| return 1)?\\n([\\s\\S]*?)\\n${label}`));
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

function commissioningDispatchRemoteFixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-commission-dispatch-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'neryth');
  const home = path.join(dir, 'home');
  const state = path.join(home, '.local/state/neryth');
  const bin = path.join(dir, 'bin');
  const input = path.join(state, `.commissioning-dispatch-input-${sha}-provision`);
  const dockerLog = path.join(dir, 'docker.log');
  const flockLog = path.join(dir, 'flock.log');
  const execMarker = path.join(dir, 'dispatch-exec');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(project, 'docker-compose.prod.yml'), 'services: {}\n');
  fs.writeFileSync(path.join(project, '.env'), 'CUTOVER_WRITE_MODE=blocked\nCUTOVER_CONTROL_PLANE_COMMISSIONING=true\n', { mode: 0o600 });
  fs.writeFileSync(path.join(state, 'deployed-sha'), `${sha}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(state, 'release-image-digests.json'), `${JSON.stringify({
    version: 1, sha,
    images: { backend: `sha256:${'b'.repeat(64)}`, frontend: `sha256:${'c'.repeat(64)}`, worker: `sha256:${'d'.repeat(64)}` },
  })}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(bin, 'flock'), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(flockLog)}\nexit 0\n`, { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'stat'), '#!/bin/sh\ncase "$2" in "%u") id -u ;; "%a") printf "600\\n" ;; "%s") printf "256\\n" ;; esac\n', { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
if [ "$1" = rev-parse ]; then printf '${sha}\\n'; fi
exit 0
`, { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> ${JSON.stringify(dockerLog)}
if [ "$1" = context ]; then
  [ "$2" != show ] || { printf 'default\\n'; exit 0; }
  printf '[{"Name":"default","Endpoints":{"docker":{"Host":"unix:///var/run/docker.sock","SkipTLSVerify":false}}}]\\n'
elif [ "$1" = compose ]; then
  case "$*" in
    *"ps -q backend"*) printf 'backend-id\\n' ;;
    *"ps -q worker"*) printf 'worker-id\\n' ;;
    *"ps -q frontend"*) printf 'frontend-id\\n' ;;
    *" exec "*) cat >/dev/null; : > ${JSON.stringify(execMarker)}; printf '{"status":"sent"}\\n' ;;
  esac
elif [ "$1" = inspect ]; then
  case "$*" in
    *".Config.Env"*backend-id*) printf 'NODE_ENV=production\\nCUTOVER_WRITE_MODE=blocked\\nCUTOVER_CONTROL_PLANE_COMMISSIONING=true\\n' ;;
    *".Image"*backend-id*) printf '%s\\n' "\${FAKE_BACKEND_IMAGE:-sha256:${'b'.repeat(64)}}" ;;
    *".Image"*worker-id*) printf 'sha256:${'d'.repeat(64)}\\n' ;;
    *".Image"*frontend-id*) printf 'sha256:${'c'.repeat(64)}\\n' ;;
  esac
fi
`, { mode: 0o700 });
  const body = remoteBody('REMOTE_COMMISSIONING_DISPATCH').split('/home/nerythdeploy/neryth').join(project);
  const run = (extraEnv = {}) => {
    fs.writeFileSync(input, '{"schemaVersion":1}\n', { mode: 0o600 });
    return spawnSync('bash', ['-s', '--', project, sha, 'provision', input], {
      input: body, encoding: 'utf8',
      env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, ...extraEnv },
    });
  };
  return { dockerLog, execMarker, flockLog, run };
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
  fs.writeFileSync(path.join(item.bin, 'ssh'), `#!/bin/sh
log_action() {
  [ -z "\${FAKE_SSH_ACTION_LOG:-}" ] || printf '%s\\n' "$1" >> "$FAKE_SSH_ACTION_LOG"
}
case " $* " in
  *" -G "*) printf 'hostname 203.0.113.44\\n' ;;
  *" provider-reset "*)
    log_action provider-reset
    [ "\${FAKE_PROVIDER_RESET_TIMEOUT:-false}" != true ] || exit 124
    [ "\${FAKE_PROVIDER_RESET_FAIL:-false}" != true ] || exit 93
    [ -z "\${FAKE_PROVIDER_STATE_MARKER:-}" ] || printf 'false\\n' > "$FAKE_PROVIDER_STATE_MARKER"
    exit 0
    ;;
  *" bash -s -- "*".commissioning-dispatch-input-"*)
    action=''
    for value in "$@"; do [ "$value" != cleanup ] || action=cleanup; done
    if [ "$action" = cleanup ]; then
      log_action input-cleanup
      [ "\${FAKE_INPUT_CLEANUP_FAIL:-false}" != true ] || exit 92
      [ -z "\${FAKE_REMOTE_MARKER:-}" ] || rm -f -- "$FAKE_REMOTE_MARKER"
      exit 0
    fi
    log_action dispatch
    [ "\${FAKE_DISPATCH_FAIL:-false}" != true ] || exit 91
    [ -z "\${FAKE_PROVIDER_STATE_MARKER:-}" ] || printf 'true\\n' > "$FAKE_PROVIDER_STATE_MARKER"
    [ "\${FAKE_DISPATCH_SLEEP:-false}" != true ] || sleep 5
    phase=''
    completed_at="\${FAKE_DISPATCH_COMPLETED_AT:-$(date -u '+%Y-%m-%dT%H:%M:%SZ')}"
    for value in "$@"; do case "$value" in provision|activate|reset) phase="$value" ;; esac; done
    if [ "$phase" = reset ]; then
      printf '{"schemaVersion":1,"kind":"server-switch-commissioning-outbox-dispatch","expectedSha":"${'a'.repeat(40)}","phase":"reset","status":"not-required","eventType":null,"recipientIdentitySha256":null,"outboxIdentitySha256":null,"intentIdentitySha256":null,"completedAt":"%s"}\\n' "$completed_at"
    else
      event='SECURITY_PASSWORD_RESET'; [ "$phase" != provision ] || event='TENANT_ACCESS_INVITATION'
      printf '{"schemaVersion":1,"kind":"server-switch-commissioning-outbox-dispatch","expectedSha":"${'a'.repeat(40)}","phase":"%s","status":"sent","eventType":"%s","recipientIdentitySha256":"${'1'.repeat(64)}","outboxIdentitySha256":"${'2'.repeat(64)}","intentIdentitySha256":"${'3'.repeat(64)}","completedAt":"%s"}\\n' "$phase" "$event" "$completed_at"
    fi
    ;;
  *".commissioning-dispatch-input-"*)
    if [ -n "\${FAKE_REMOTE_MARKER:-}" ]; then cat > "$FAKE_REMOTE_MARKER"; else cat >/dev/null; fi
    ;;
  *) printf '%s\\n' '{"receiptSha256":"${'e'.repeat(64)}","releaseEvidenceSignerFingerprint":"${'A'.repeat(40)}"}' ;;
esac
`, { mode: 0o700 });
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
  assert.match(source, /commissioning:\(\$commissioning \| map\(del\(\.revokedAt\)\)\)/);
  assert.match(source, /inherited Docker\/Compose routing variable/);
  assert.equal((source.match(/DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY/g) || []).length, 5);
  assert.equal((source.match(/docker context show/g) || []).length, 5);
  assert.equal((source.match(/docker context inspect default/g) || []).length, 5);
  assert.equal((source.match(/unix:\/\/\/var\/run\/docker\.sock/g) || []).length, 5);
  assert.equal((source.match(/SkipTLSVerify == false/g) || []).length, 5);
  assert.match(source, /sample-server-switch-candidate-resources\.sh/);
  assert.match(source, /sample_started_epoch="\$\(date -u '\+%s'\)"/);
  assert.match(source, /next_sample_epoch=\$\(\(sample_started_epoch \+ sample_index \* 15\)\)/);
  assert.match(source, /while \[ "\$now_epoch" -lt "\$next_sample_epoch" \]/);
  assert.doesNotMatch(source, /for _ in \$\(seq 1 15\)/);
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
  assert.match(source, /commissionDispatchReceiptSha256/);
  assert.match(source, /dispatchCommissioningOutbox\.js/);
  assert.match(source, /\.commissioning-dispatch-input-/);
  assert.match(source, /rm -f -- "\$input_file"/);
  assert.match(source, /<<'REMOTE_COMMISSIONING_INPUT_CLEANUP' \|\| return 1/);
  assert.match(source, /<<'REMOTE_COMMISSIONING_PROVIDER_RESET' \|\| return 1/);
  assert.match(source, /ConnectTimeout=10 -o ServerAliveInterval=10 -o ServerAliveCountMax=3/);
  assert.match(source, /\.phase == \$phase/);
  assert.match(source, /\.status == "passed"/);
  assert.match(source, /\.release_sha == \$sha/);
  assert.match(source, /COMMISSION_EVIDENCE_SHA256="\$\(sha256sum "\$commission_output"/);
  const dispatchRemote = remoteBody('REMOTE_COMMISSIONING_DISPATCH');
  assert.match(dispatchRemote, /exec 9>"\/tmp\/neryth-deploy\.lock"/);
  assert.match(dispatchRemote, /flock -w 15 9/);
  assert.match(dispatchRemote, /release-image-digests\.json/);
  assert.match(dispatchRemote, /for service in backend worker frontend/);
  assert.match(dispatchRemote, /git status --porcelain --untracked-files=no/);
  assert.equal((dispatchRemote.match(/^verify_dispatch_target$/gm) || []).length, 2);
  assert.ok(dispatchRemote.lastIndexOf('verify_dispatch_target')
    < dispatchRemote.indexOf('node dist/scripts/dispatchCommissioningOutbox.js'));
  const resetRemote = remoteBody('REMOTE_COMMISSIONING_PROVIDER_RESET');
  assert.match(resetRemote, /setSendGridMonitorReady\(false\)/);
  assert.match(resetRemote, /state\.monitorReady !== false \|\| state\.senderDisabled !== true/);
  assert.match(resetRemote, /flock -w 135 9/);
  assert.match(resetRemote, /setTimeout\(\(\) => process\.exit\(124\), 30_000\)/);
  assert.match(resetRemote, /await prisma\.\$disconnect\(\)/);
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
    COMMISSION_COMPANY_ID: 'company-1',
    COMMISSION_MEMBER_EMAIL: 'member@example.test',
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
    COMMISSION_COMPANY_ID: 'company-1',
    COMMISSION_MEMBER_EMAIL: 'member@example.test',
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
    const dispatchPath = path.join(item.results, `commission-outbox-dispatch-provision-${sha}.json`);
    const dispatchDigest = require('node:crypto').createHash('sha256').update(fs.readFileSync(dispatchPath)).digest('hex');
    assert.equal(revocation.commissionDispatchReceiptSha256, dispatchDigest);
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
      COMMISSION_COMPANY_ID: 'company-1',
      COMMISSION_MEMBER_EMAIL: 'member@example.test',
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

test('commissioning dispatch failure removes input, emits no success receipt, and still revokes the exception', () => {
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
    COMMISSION_COMPANY_ID: 'company-1',
    COMMISSION_MEMBER_EMAIL: 'member@example.test',
    FAKE_DISPATCH_FAIL: 'true',
  };
  try {
    const result = spawnSync('bash', [runner, ...args], { cwd: root, encoding: 'utf8', env });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /dispatch failed closed/);
    assert.equal(fs.existsSync(path.join(item.results, `commission-outbox-dispatch-provision-${sha}.json`)), false);
    assert.equal(fs.readdirSync(item.results).some((name) => name.startsWith('.commission-dispatch-')), false);
    const revocation = JSON.parse(fs.readFileSync(
      path.join(item.results, `commission-origin-revocation-provision-${sha}.json`), 'utf8',
    ));
    assert.equal(revocation.commissionDispatchReceiptSha256, null);
    assert.notEqual(revocation.runResult, 'PASSED_COMMISSIONING_provision');
  } finally {
    fs.rmSync(item.dir, { recursive: true, force: true });
  }
});

test('remote commissioning input cleanup SSH failure stays armed, retries, and blocks success', () => {
  const item = commissioningFixture();
  const remoteMarker = path.join(item.dir, 'remote-dispatch-input.json');
  const actionLog = path.join(item.dir, 'ssh-actions.log');
  const args = ['--apply', '--expected-sha', sha, '--manifest', item.manifestPath,
    '--result-dir', item.results, '--recovery-key-revocation-receipt', item.recoveryReceipt,
    '--commission-only', '--commission-identity-email-phase', 'provision'];
  const env = {
    ...process.env, PATH: `${item.bin}:${process.env.PATH}`,
    SERVER_SWITCH_ACTION_APPROVAL: `RUN_SERVER_SWITCH_COMMISSIONING:${sha}:provision`,
    RELEASE_EVIDENCE_SIGNING_FINGERPRINT: 'a'.repeat(40),
    NERYTH_CANDIDATE_SOURCE_CIDR: '203.0.113.9/32',
    NERYTH_CANDIDATE_ORIGIN_ATTESTATION: 'a'.repeat(43),
    COMMISSION_COMPANY_ID: 'company-1',
    COMMISSION_MEMBER_EMAIL: 'member@example.test',
    FAKE_REMOTE_MARKER: remoteMarker,
    FAKE_SSH_ACTION_LOG: actionLog,
    FAKE_INPUT_CLEANUP_FAIL: 'true',
  };
  try {
    const result = spawnSync('bash', [runner, ...args], { cwd: root, encoding: 'utf8', env });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Commissioning dispatch input cleanup failed closed/);
    assert.match(result.stderr, /CRITICAL: remote commissioning dispatch input cleanup could not be proven/);
    const actions = fs.readFileSync(actionLog, 'utf8').trim().split('\n');
    assert.equal(actions.filter((action) => action === 'input-cleanup').length, 2,
      'failed cleanup was falsely marked complete instead of retried by EXIT cleanup');
    assert.equal(fs.existsSync(remoteMarker), true, 'fixture must retain remote input when SSH cleanup fails');
    assert.match(fs.readFileSync(remoteMarker, 'utf8'), /member@example\.test/);
    assert.equal(fs.existsSync(path.join(item.results, `commission-outbox-dispatch-provision-${sha}.json`)), false);
    const revocation = JSON.parse(fs.readFileSync(
      path.join(item.results, `commission-origin-revocation-provision-${sha}.json`), 'utf8',
    ));
    assert.equal(revocation.commissionDispatchReceiptSha256, null);
    assert.notEqual(revocation.runResult, 'PASSED_COMMISSIONING_provision');
  } finally {
    fs.rmSync(item.dir, { recursive: true, force: true });
  }
});

test('provider-reset SSH failure stays armed, retries, and leaves readiness fail-closed', () => {
  const item = commissioningFixture();
  const providerStateMarker = path.join(item.dir, 'provider-state.txt');
  const actionLog = path.join(item.dir, 'ssh-actions.log');
  const args = ['--apply', '--expected-sha', sha, '--manifest', item.manifestPath,
    '--result-dir', item.results, '--recovery-key-revocation-receipt', item.recoveryReceipt,
    '--commission-only', '--commission-identity-email-phase', 'activate'];
  const env = {
    ...process.env, PATH: `${item.bin}:${process.env.PATH}`,
    SERVER_SWITCH_ACTION_APPROVAL: `RUN_SERVER_SWITCH_COMMISSIONING:${sha}:activate`,
    RELEASE_EVIDENCE_SIGNING_FINGERPRINT: 'a'.repeat(40),
    NERYTH_CANDIDATE_SOURCE_CIDR: '203.0.113.9/32',
    NERYTH_CANDIDATE_ORIGIN_ATTESTATION: 'a'.repeat(43),
    COMMISSION_COMPANY_ID: 'company-1',
    COMMISSION_MEMBER_EMAIL: 'member@example.test',
    FAKE_PROVIDER_STATE_MARKER: providerStateMarker,
    FAKE_SSH_ACTION_LOG: actionLog,
    FAKE_PROVIDER_RESET_FAIL: 'true',
  };
  try {
    const result = spawnSync('bash', [runner, ...args], { cwd: root, encoding: 'utf8', env });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Commissioning provider readiness reset failed closed/);
    assert.match(result.stderr, /CRITICAL: SendGrid monitor readiness reset could not be proven/);
    const actions = fs.readFileSync(actionLog, 'utf8').trim().split('\n');
    assert.equal(actions.filter((action) => action === 'provider-reset').length, 2,
      'failed provider reset was falsely marked complete instead of retried by EXIT cleanup');
    assert.equal(fs.readFileSync(providerStateMarker, 'utf8').trim(), 'true');
    assert.equal(fs.existsSync(path.join(item.results, `commission-outbox-dispatch-activate-${sha}.json`)), false);
    const revocation = JSON.parse(fs.readFileSync(
      path.join(item.results, `commission-origin-revocation-activate-${sha}.json`), 'utf8',
    ));
    assert.equal(revocation.commissionDispatchReceiptSha256, null);
    assert.notEqual(revocation.runResult, 'PASSED_COMMISSIONING_activate');
  } finally {
    fs.rmSync(item.dir, { recursive: true, force: true });
  }
});

test('provider-reset hard-watchdog timeout is nonzero, stays armed, and retries fail-closed', () => {
  const item = commissioningFixture();
  const providerStateMarker = path.join(item.dir, 'provider-state.txt');
  const actionLog = path.join(item.dir, 'ssh-actions.log');
  const args = ['--apply', '--expected-sha', sha, '--manifest', item.manifestPath,
    '--result-dir', item.results, '--recovery-key-revocation-receipt', item.recoveryReceipt,
    '--commission-only', '--commission-identity-email-phase', 'provision'];
  const env = {
    ...process.env, PATH: `${item.bin}:${process.env.PATH}`,
    SERVER_SWITCH_ACTION_APPROVAL: `RUN_SERVER_SWITCH_COMMISSIONING:${sha}:provision`,
    RELEASE_EVIDENCE_SIGNING_FINGERPRINT: 'a'.repeat(40),
    NERYTH_CANDIDATE_SOURCE_CIDR: '203.0.113.9/32',
    NERYTH_CANDIDATE_ORIGIN_ATTESTATION: 'a'.repeat(43),
    COMMISSION_COMPANY_ID: 'company-1',
    COMMISSION_MEMBER_EMAIL: 'member@example.test',
    FAKE_PROVIDER_STATE_MARKER: providerStateMarker,
    FAKE_SSH_ACTION_LOG: actionLog,
    FAKE_PROVIDER_RESET_TIMEOUT: 'true',
  };
  try {
    const result = spawnSync('bash', [runner, ...args], { cwd: root, encoding: 'utf8', env });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Commissioning provider readiness reset failed closed/);
    assert.match(result.stderr, /CRITICAL: SendGrid monitor readiness reset could not be proven/);
    const actions = fs.readFileSync(actionLog, 'utf8').trim().split('\n');
    assert.equal(actions.filter((action) => action === 'provider-reset').length, 2,
      'timed-out provider reset was falsely marked complete instead of retried by EXIT cleanup');
    assert.equal(fs.readFileSync(providerStateMarker, 'utf8').trim(), 'true');
    assert.equal(fs.existsSync(path.join(item.results, `commission-outbox-dispatch-provision-${sha}.json`)), false);
  } finally {
    fs.rmSync(item.dir, { recursive: true, force: true });
  }
});

test('TERM between remote input transfer and dispatch completion proves zero residual PII artifacts', async () => {
  const item = commissioningFixture();
  const remoteMarker = path.join(item.dir, 'remote-dispatch-input.json');
  const providerStateMarker = path.join(item.dir, 'provider-state.txt');
  const args = ['--apply', '--expected-sha', sha, '--manifest', item.manifestPath,
    '--result-dir', item.results, '--recovery-key-revocation-receipt', item.recoveryReceipt,
    '--commission-only', '--commission-identity-email-phase', 'provision'];
  const env = {
    ...process.env, PATH: `${item.bin}:${process.env.PATH}`,
    SERVER_SWITCH_ACTION_APPROVAL: `RUN_SERVER_SWITCH_COMMISSIONING:${sha}:provision`,
    RELEASE_EVIDENCE_SIGNING_FINGERPRINT: 'a'.repeat(40),
    NERYTH_CANDIDATE_SOURCE_CIDR: '203.0.113.9/32',
    NERYTH_CANDIDATE_ORIGIN_ATTESTATION: 'a'.repeat(43),
    COMMISSION_COMPANY_ID: 'company-1',
    COMMISSION_MEMBER_EMAIL: 'member@example.test',
    FAKE_REMOTE_MARKER: remoteMarker,
    FAKE_PROVIDER_STATE_MARKER: providerStateMarker,
    FAKE_DISPATCH_SLEEP: 'true',
  };
  try {
    const child = spawn('bash', [runner, ...args], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const deadline = Date.now() + 5000;
    while ((!fs.existsSync(remoteMarker)
      || !fs.readFileSync(remoteMarker, 'utf8').includes('member@example.test')
      || !fs.existsSync(providerStateMarker)
      || fs.readFileSync(providerStateMarker, 'utf8').trim() !== 'true') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(fs.existsSync(remoteMarker), true, 'remote owner-only input was never transferred');
    assert.match(fs.readFileSync(remoteMarker, 'utf8'), /member@example\.test/);
    child.kill('SIGTERM');
    const exit = await new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
    assert.notEqual(exit.code, 0);
    assert.equal(fs.existsSync(remoteMarker), false, 'remote PII input survived TERM cleanup');
    assert.equal(fs.readFileSync(providerStateMarker, 'utf8').trim(), 'false', 'provider readiness survived TERM cleanup');
    assert.equal(fs.readdirSync(item.results).some((name) => name.startsWith('.commission-dispatch-')), false);
    const revocationPath = path.join(item.results, `commission-origin-revocation-provision-${sha}.json`);
    assert.equal(fs.existsSync(revocationPath), true, 'origin revocation evidence was not produced');
    assert.equal(JSON.parse(fs.readFileSync(revocationPath, 'utf8')).commissionDispatchReceiptSha256, null);
  } finally {
    fs.rmSync(item.dir, { recursive: true, force: true });
  }
});

test('commissioning dispatch receipt rejects stale and future completion times before signed success', () => {
  for (const completedAt of ['2020-01-01T00:00:00Z', '2099-01-01T00:00:00Z']) {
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
      COMMISSION_COMPANY_ID: 'company-1',
      COMMISSION_MEMBER_EMAIL: 'member@example.test',
      FAKE_DISPATCH_COMPLETED_AT: completedAt,
    };
    try {
      const result = spawnSync('bash', [runner, ...args], { cwd: root, encoding: 'utf8', env });
      assert.notEqual(result.status, 0, completedAt);
      assert.match(result.stderr, /timestamp is stale or future-dated/, completedAt);
      assert.equal(fs.existsSync(path.join(item.results, `commission-outbox-dispatch-activate-${sha}.json`)), false);
      const revocation = JSON.parse(fs.readFileSync(
        path.join(item.results, `commission-origin-revocation-activate-${sha}.json`), 'utf8',
      ));
      assert.equal(revocation.commissionDispatchReceiptSha256, null);
    } finally {
      fs.rmSync(item.dir, { recursive: true, force: true });
    }
  }
});

test('every runner Docker-capable remote heredoc rejects ambient daemon and Compose routing', () => {
  const cases = [
    ['REMOTE_RECOVERY_KEY_READBACK', ['/home/nerythdeploy/neryth', sha, '/tmp/recovery.json']],
    ['REMOTE_CANDIDATE_ACCESS', ['/home/nerythdeploy/neryth', sha, 'install']],
    ['REMOTE_COMMISSIONING_DISPATCH', ['/home/nerythdeploy/neryth', sha, 'provision', '/tmp/input.json']],
    ['REMOTE_COMMISSIONING_PROVIDER_RESET', ['/home/nerythdeploy/neryth', sha, 'provider-reset']],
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

test('commissioning dispatch holds the deploy flock and rechecks exact release images before the SMTP sink', (t) => {
  const passing = commissioningDispatchRemoteFixture(t);
  const result = passing.run();
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(fs.readFileSync(passing.flockLog, 'utf8'), /-w 15 9/);
  const dockerCalls = fs.readFileSync(passing.dockerLog, 'utf8');
  assert.ok((dockerCalls.match(/ps -q backend/g) || []).length >= 4, dockerCalls);
  assert.equal(fs.existsSync(passing.execMarker), true, 'dispatch sink was not reached');

  const drifted = commissioningDispatchRemoteFixture(t);
  const rejected = drifted.run({ FAKE_BACKEND_IMAGE: `sha256:${'9'.repeat(64)}` });
  assert.notEqual(rejected.status, 0);
  assert.equal(fs.existsSync(drifted.execMarker), false, 'image drift reached the dispatch sink');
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
