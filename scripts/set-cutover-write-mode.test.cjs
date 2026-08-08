#!/usr/bin/env node

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts/set-cutover-write-mode.sh');
const expectedSha = '0123456789abcdef0123456789abcdef01234567';
const sourceReleaseSha = '89abcdef0123456789abcdef0123456789abcdef';
const backendImage = `sha256:${'5'.repeat(64)}`;
const workerImage = `sha256:${'6'.repeat(64)}`;
const frontendImage = `sha256:${'7'.repeat(64)}`;
const targetIp = '203.0.113.44';
const backupFingerprint = 'A'.repeat(40);
const releaseFingerprint = 'B'.repeat(40);
const setId = 'predeploy_20260808_070000';

function runtimeHarness(t, failFirstRestart = false) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-cutover-mode-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'project');
  const scripts = path.join(project, 'scripts');
  const state = path.join(dir, 'state');
  const fakeBin = path.join(dir, 'bin');
  fs.mkdirSync(scripts, { recursive: true });
  fs.mkdirSync(state);
  fs.mkdirSync(fakeBin);
  fs.copyFileSync(script, path.join(scripts, 'set-cutover-write-mode.sh'));
  fs.writeFileSync(path.join(project, 'docker-compose.prod.yml'), 'services: {}\n');
  fs.writeFileSync(path.join(project, '.env'), 'CUTOVER_WRITE_MODE=blocked\nSECRET_VALUE=never-print-this\n', { mode: 0o600 });
  fs.writeFileSync(path.join(state, 'deployed-sha'), `${expectedSha}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(state, 'release-image-digests.json'), `${JSON.stringify({
    version: 1,
    sha: expectedSha,
    images: { backend: backendImage, worker: workerImage, frontend: frontendImage },
  })}\n`, { mode: 0o600 });
  const restoredAt = new Date(Date.now() - 120_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const createdAt = new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const targetRestoreEvidence = path.join(state, `server-switch-target-${setId}.json`);
  const targetRestoreSignature = `${targetRestoreEvidence}.asc`;
  const candidateReceipt = path.join(state, 'candidate-gate.json');
  const candidateSignature = `${candidateReceipt}.asc`;
  fs.writeFileSync(targetRestoreEvidence, `${JSON.stringify({
    version: 3,
    kind: 'server-switch-target-restore',
    release_sha: expectedSha,
    source_release_sha: sourceReleaseSha,
    backup_set_id: setId,
    source_checkpoint_sha256: '1'.repeat(64),
    restored_at: restoredAt,
    write_mode: 'blocked',
    counts: {
      companies: 1, users: 2, facilities: 1, work_orders: 3,
      documents: 4, photos: 5, admin_users: 1, migration_rows: 6,
    },
    identity_invalidation: {
      access_tokens: 'security_version_epoch_verified',
      refresh_tokens: 'zero_active',
      device_sessions: 'zero_active',
      admin_sessions: 'zero_active',
      counts_and_epoch_hash: {
        total_users: 2,
        total_admin_users: 1,
        user_access_epochs_below_cutover: 0,
        admin_access_epochs_below_initial: 0,
        active_refresh_tokens: 0,
        revoked_refresh_tokens: 2,
        active_device_sessions: 0,
        inactive_device_sessions: 1,
        active_admin_sessions: 0,
        revoked_admin_sessions: 1,
        identity_epoch_sha256: '2'.repeat(64),
      },
    },
    existing_secret_encryption: {
      version: 1,
      kind: 'existing-secret-encryption',
      externalIntegrationsEncrypted: 1,
      webhookSubscriptionsEncrypted: 1,
      plaintextRemaining: 0,
    },
    protected_media_migration: 'passed',
    application_readiness: 'passed',
  })}\n`, { mode: 0o600 });
  fs.writeFileSync(targetRestoreSignature, 'target restore signature\n', { mode: 0o600 });
  fs.writeFileSync(candidateReceipt, `${JSON.stringify({
    schemaVersion: 1,
    kind: 'server-switch-candidate-gate',
    profile: 'server-switch-candidate-100vu',
    result: 'PASS',
    expectedSha,
    createdAt,
    target: {
      origin: 'https://app.neryth.com',
      hostname: 'app.neryth.com',
      ip: targetIp,
      sshAlias: 'neryth-candidate',
      deployUser: 'nerythdeploy',
      repoPath: project,
      stateDir: state,
    },
    images: { backend: backendImage, worker: workerImage, frontend: frontendImage },
    workload: {
      virtualUsers: 100,
      soakDurationSeconds: 1800,
      staticPaths: ['/', '/login'],
      apiHealthVirtualUser: 0,
      apiHealthEveryIterations: 10,
    },
    schedule: { vus: 100, soakDurationSeconds: 1800, observedRunDurationMs: 1800000, hostOverride: true },
    metrics: { p95Ms: 200, failureRate: 0, httpFailureRate: 0, responses429: 0, droppedIterations: 0 },
    hostile: {
      tenantAttempts: 1, tenantFailures: 0,
      facilityAttempts: 1, facilityFailures: 0,
      rbacAttempts: 1, rbacFailures: 0,
    },
    resources: {
      samples: 120,
      observedSpanSeconds: 1800,
      maxLoad1PerCore: 0.4,
      maxMemoryUsedPercent: 60,
      maxDiskUsedPercent: 50,
      maxContainerMemoryUsedPercent: 40,
    },
    inputs: {
      manifestSha256: '3'.repeat(64),
      loadResultSha256: '4'.repeat(64),
      resourceEvidenceSha256: '8'.repeat(64),
    },
  })}\n`, { mode: 0o600 });
  fs.writeFileSync(candidateSignature, 'candidate signature\n', { mode: 0o600 });

  const executable = (name, source) => {
    const file = path.join(fakeBin, name);
    fs.writeFileSync(file, source, { mode: 0o755 });
  };
  executable('flock', '#!/bin/sh\nexit 0\n');
  executable('sleep', '#!/bin/sh\nexit 0\n');
  executable('sha256sum', '#!/bin/sh\nexec /usr/bin/shasum -a 256 "$1"\n');
  executable('gpg', `#!/bin/sh
case "$*" in
  *server-switch-target-*) fingerprint=${backupFingerprint} ;;
  *) fingerprint=${releaseFingerprint} ;;
esac
printf '[GNUPG:] VALIDSIG %s 2026-08-08 0 4 0 1 10 00 %s\n' "$fingerprint" "$fingerprint"
`);
  executable('stat', `#!/bin/sh\nif [ "$2" = "%u" ]; then id -u; else printf '600\\n'; fi\n`);
  executable('git', `#!/bin/sh\nif [ "$1" = "rev-parse" ]; then printf '${expectedSha}\\n'; fi\nexit 0\n`);
  executable('docker', `#!/bin/sh
set -eu
log=${JSON.stringify(path.join(dir, 'docker.log'))}
count_file=${JSON.stringify(path.join(dir, 'restart-count'))}
printf '%s\\n' "$*" >> "$log"
if [ "$1" = compose ]; then
  case "$*" in
    *"ps -q backend"*) printf 'backend-id\\n' ;;
    *"ps -q worker"*) printf 'worker-id\\n' ;;
    *"ps -q frontend"*) printf 'frontend-id\\n' ;;
    *"exec -T backend"*) exit 0 ;;
    *"exec -T worker"*) exit 0 ;;
    *"up -d"*)
      count=0; [ ! -f "$count_file" ] || count=$(cat "$count_file")
      count=$((count + 1)); printf '%s\\n' "$count" > "$count_file"
      if [ "${failFirstRestart ? '1' : '0'}" = 1 ] && [ "$count" -eq 1 ]; then exit 1; fi
      ;;
  esac
elif [ "$1" = inspect ]; then
  case "$*" in
    *".Image"*backend-id*) printf '${backendImage}\\n' ;;
    *".Image"*worker-id*) printf '${workerImage}\\n' ;;
    *".Image"*frontend-id*) printf '${frontendImage}\\n' ;;
    *) printf 'healthy\\n' ;;
  esac
fi
`);
  return {
    dir, project, state, fakeBin,
    targetRestoreEvidence, targetRestoreSignature, candidateReceipt, candidateSignature,
  };
}

function runCutover(harness, args, extraEnv = {}) {
  return spawnSync('bash', [path.join(harness.project, 'scripts/set-cutover-write-mode.sh'), ...args], {
    cwd: harness.project,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${harness.fakeBin}:/usr/bin:/bin`,
      NERYTH_STATE_DIR: harness.state,
      BACKUP_SIGNING_FINGERPRINT: backupFingerprint,
      RELEASE_EVIDENCE_SIGNING_FINGERPRINT: releaseFingerprint,
      ...extraEnv,
    },
  });
}

function evidenceArgs(harness) {
  return [
    '--target-ip', targetIp,
    '--target-restore-evidence', harness.targetRestoreEvidence,
    '--target-restore-signature', harness.targetRestoreSignature,
    '--candidate-receipt', harness.candidateReceipt,
    '--candidate-signature', harness.candidateSignature,
  ];
}

function fileSha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function prepareApproval(harness, mode = 'enabled') {
  const result = runCutover(harness, [
    '--dry-run', '--mode', mode, '--expected-sha', expectedSha,
    ...(mode === 'enabled' ? evidenceArgs(harness) : []),
  ]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const token = result.stdout.match(/^APPROVAL_TOKEN=([0-9a-f]{64})$/m)?.[1];
  assert.ok(token, result.stdout);
  return token;
}

test('cutover switch is flocked, exact-SHA-bound, atomic and signal-safe', () => {
  const source = fs.readFileSync(script, 'utf8');
  assert.match(source, /flock -n/);
  assert.match(source, /EXPECTED_SHA/);
  assert.match(source, /--dry-run/);
  assert.match(source, /--apply/);
  assert.match(source, /APPROVAL_TOKEN/);
  assert.match(source, /APPROVAL_TTL_SECONDS=900/);
  assert.match(source, /git rev-parse HEAD/);
  assert.match(source, /DEPLOYED_SHA_FILE/);
  assert.match(source, /RELEASE_IMAGE_DIGESTS_FILE/);
  assert.match(source, /release image manifest/);
  assert.match(source, /service_cutover_mode_matches backend/);
  assert.match(source, /service_cutover_mode_matches worker/);
  assert.match(source, /mktemp/);
  assert.match(source, /mv --/);
  assert.match(source, /trap .* EXIT/);
  assert.match(source, /trap .* INT/);
  assert.match(source, /trap .* TERM/);
  assert.match(source, /trap .* HUP/);
  assert.match(source, /rollback_env/);
  assert.match(source, /docker compose.*backend worker/s);
  assert.match(source, /\/tmp\/neryth-deploy\.lock/);
  assert.match(source, /CUTOVER_OVERRIDE_FILE/);
  assert.match(source, /image: \$BACKEND_IMAGE_BEFORE/);
  assert.match(source, /image: \$WORKER_IMAGE_BEFORE/);
  assert.match(source, /stop caddy/);
  assert.match(source, /IRREVERSIBLE_ACTIVATION_STARTED=true/);
  assert.match(source, /do not roll back automatically/);
  assert.doesNotMatch(source, /source ["']?\.env/);
});

test('only blocked or enabled are accepted and the env key cannot be duplicated', () => {
  const source = fs.readFileSync(script, 'utf8');
  assert.match(source, /blocked\|enabled/);
  assert.match(source, /CUTOVER_WRITE_MODE/);
  assert.match(source, /duplicate|exactly one/i);
  assert.match(source, /chmod 600/);
});

test('inherited environment cannot redirect cutover mutations to another Compose project or daemon', (t) => {
  const harness = runtimeHarness(t);
  const result = runCutover(
    harness,
    ['--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha],
    { COMPOSE_PROJECT_NAME: 'shadow-project', DOCKER_HOST: 'ssh://other-host' },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /refusing inherited Docker\/Compose routing variable/);
  assert.equal(fs.existsSync(path.join(harness.dir, 'docker.log')), false);
});

test('runtime switch changes only the mode, keeps a 0600 backup, and never prints secrets', (t) => {
  const harness = runtimeHarness(t);
  const token = prepareApproval(harness);
  const result = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(harness), '--approval-token', token]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), 'CUTOVER_WRITE_MODE=enabled\nSECRET_VALUE=never-print-this\n');
  assert.doesNotMatch(result.stdout + result.stderr, /never-print-this/);
  const backups = fs.readdirSync(harness.state).filter((name) => name.startsWith('env-before-cutover-'));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(harness.state, backups[0]), 'utf8'), 'CUTOVER_WRITE_MODE=blocked\nSECRET_VALUE=never-print-this\n');
  assert.equal(fs.statSync(path.join(harness.state, backups[0])).mode & 0o777, 0o600);
  const dockerLog = fs.readFileSync(path.join(harness.dir, 'docker.log'), 'utf8');
  const caddyStop = dockerLog.indexOf('stop caddy');
  const backendStart = dockerLog.indexOf('up -d --no-deps --force-recreate backend');
  const workerStart = dockerLog.indexOf('up -d --no-deps --force-recreate worker');
  const caddyStart = dockerLog.lastIndexOf('start caddy');
  assert.ok(caddyStop >= 0 && caddyStop < backendStart);
  assert.ok(backendStart < workerStart && workerStart < caddyStart);
  assert.match(dockerLog, /\.cutover-images\.[^ ]+\.yml up -d --no-deps --force-recreate backend/);
});

test('failed restart restores the exact environment and recreates the prior mode', (t) => {
  const harness = runtimeHarness(t, true);
  const token = prepareApproval(harness);
  const result = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(harness), '--approval-token', token]);
  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), 'CUTOVER_WRITE_MODE=blocked\nSECRET_VALUE=never-print-this\n');
  assert.equal(fs.readFileSync(path.join(harness.dir, 'restart-count'), 'utf8').trim(), '2');
  assert.match(result.stderr, /rolled back successfully/);
  assert.doesNotMatch(result.stdout + result.stderr, /never-print-this/);
});

test('runtime image drift from the exact release manifest fails before any restart', (t) => {
  const harness = runtimeHarness(t);
  fs.writeFileSync(path.join(harness.state, 'release-image-digests.json'), `${JSON.stringify({
    version: 1,
    sha: expectedSha,
    images: { backend: `sha256:${'8'.repeat(64)}`, worker: workerImage, frontend: frontendImage },
  })}\n`, { mode: 0o600 });
  const result = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(harness)]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /backend runtime image does not match/);
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), 'CUTOVER_WRITE_MODE=blocked\nSECRET_VALUE=never-print-this\n');
  assert.equal(fs.existsSync(path.join(harness.dir, 'restart-count')), false);
});

test('dry-run creates a fresh exact-state approval without changing env or restarting services', (t) => {
  const harness = runtimeHarness(t);
  const result = runCutover(harness, ['--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(harness)]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /DRY_RUN_OK/);
  assert.match(result.stdout, /^APPROVAL_TOKEN=[0-9a-f]{64}$/m);
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), 'CUTOVER_WRITE_MODE=blocked\nSECRET_VALUE=never-print-this\n');
  assert.equal(fs.existsSync(path.join(harness.dir, 'restart-count')), false);
  const approval = JSON.parse(fs.readFileSync(path.join(harness.state, 'cutover-write-mode-approval.json'), 'utf8'));
  assert.equal(approval.sha, expectedSha);
  assert.equal(approval.version, 2);
  assert.equal(approval.requestedMode, 'enabled');
  assert.equal(approval.currentMode, 'blocked');
  assert.equal(approval.targetIp, targetIp);
  assert.equal(approval.targetRestoreEvidenceSha256, fileSha256(harness.targetRestoreEvidence));
  assert.equal(approval.targetRestoreSignatureSha256, fileSha256(harness.targetRestoreSignature));
  assert.equal(approval.candidateReceiptSha256, fileSha256(harness.candidateReceipt));
  assert.equal(approval.candidateSignatureSha256, fileSha256(harness.candidateSignature));
  assert.equal(approval.expiresAtEpoch - approval.issuedAtEpoch, 900);
  assert.equal(fs.statSync(path.join(harness.state, 'cutover-write-mode-approval.json')).mode & 0o777, 0o600);
});

test('apply without a matching fresh approval token fails before mutation', (t) => {
  const harness = runtimeHarness(t);
  const result = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(harness)]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /fresh --dry-run/);
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), 'CUTOVER_WRITE_MODE=blocked\nSECRET_VALUE=never-print-this\n');
  assert.equal(fs.existsSync(path.join(harness.dir, 'restart-count')), false);
});

test('stale approval is rejected before mutation', (t) => {
  const harness = runtimeHarness(t);
  const token = prepareApproval(harness);
  const approvalPath = path.join(harness.state, 'cutover-write-mode-approval.json');
  const approval = JSON.parse(fs.readFileSync(approvalPath, 'utf8'));
  approval.issuedAtEpoch = 1;
  approval.expiresAtEpoch = 901;
  fs.writeFileSync(approvalPath, `${JSON.stringify(approval)}\n`, { mode: 0o600 });
  const result = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(harness), '--approval-token', token]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /stale or from the future/);
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), 'CUTOVER_WRITE_MODE=blocked\nSECRET_VALUE=never-print-this\n');
  assert.equal(fs.existsSync(path.join(harness.dir, 'restart-count')), false);
});

test('approval bound to a different env state is rejected before mutation', (t) => {
  const harness = runtimeHarness(t);
  const token = prepareApproval(harness);
  fs.appendFileSync(path.join(harness.project, '.env'), 'UNAPPROVED_CHANGE=1\n');
  const result = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(harness), '--approval-token', token]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /does not match the exact dry-run state/);
  assert.match(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), /CUTOVER_WRITE_MODE=blocked/);
  assert.equal(fs.existsSync(path.join(harness.dir, 'restart-count')), false);
});

test('enabled mode requires both signed evidence sets while blocked mode remains available', (t) => {
  const harness = runtimeHarness(t);
  const missingEvidence = runCutover(harness, [
    '--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha,
  ]);
  assert.notEqual(missingEvidence.status, 0);
  assert.match(missingEvidence.stderr, /requires exact target restore and signed 100 VU candidate evidence/);
  assert.equal(fs.existsSync(path.join(harness.dir, 'docker.log')), false);

  const blocked = runCutover(harness, [
    '--dry-run', '--mode', 'blocked', '--expected-sha', expectedSha,
  ]);
  assert.equal(blocked.status, 0, blocked.stderr || blocked.stdout);
  assert.match(blocked.stdout, /already blocked/);
  assert.equal(fs.existsSync(path.join(harness.dir, 'restart-count')), false);
});

test('apply rejects an evidence artifact changed after its approved dry-run', (t) => {
  const harness = runtimeHarness(t);
  const token = prepareApproval(harness);
  const receipt = JSON.parse(fs.readFileSync(harness.candidateReceipt, 'utf8'));
  receipt.metrics.p95Ms = 250;
  fs.writeFileSync(harness.candidateReceipt, `${JSON.stringify(receipt)}\n`, { mode: 0o600 });

  const result = runCutover(harness, [
    '--apply', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(harness), '--approval-token', token,
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /does not match the exact dry-run state/);
  assert.match(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), /CUTOVER_WRITE_MODE=blocked/);
  assert.equal(fs.existsSync(path.join(harness.dir, 'restart-count')), false);
});

test('enabled qualification rejects stale, misordered, target-drifted, and unsafe evidence', (t) => {
  const staleHarness = runtimeHarness(t);
  const staleRestore = JSON.parse(fs.readFileSync(staleHarness.targetRestoreEvidence, 'utf8'));
  staleRestore.restored_at = '2026-01-01T00:00:00Z';
  fs.writeFileSync(staleHarness.targetRestoreEvidence, `${JSON.stringify(staleRestore)}\n`, { mode: 0o600 });
  const stale = runCutover(staleHarness, [
    '--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha, ...evidenceArgs(staleHarness),
  ]);
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /Target restore evidence is stale or future-dated/);

  const orderHarness = runtimeHarness(t);
  const earlyCandidate = JSON.parse(fs.readFileSync(orderHarness.candidateReceipt, 'utf8'));
  earlyCandidate.createdAt = new Date(Date.now() - 180_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  fs.writeFileSync(orderHarness.candidateReceipt, `${JSON.stringify(earlyCandidate)}\n`, { mode: 0o600 });
  const misordered = runCutover(orderHarness, [
    '--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha, ...evidenceArgs(orderHarness),
  ]);
  assert.notEqual(misordered.status, 0);
  assert.match(misordered.stderr, /must postdate the verified target restore/);

  const targetHarness = runtimeHarness(t);
  const driftedCandidate = JSON.parse(fs.readFileSync(targetHarness.candidateReceipt, 'utf8'));
  driftedCandidate.target.ip = '203.0.113.45';
  fs.writeFileSync(targetHarness.candidateReceipt, `${JSON.stringify(driftedCandidate)}\n`, { mode: 0o600 });
  const drifted = runCutover(targetHarness, [
    '--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha, ...evidenceArgs(targetHarness),
  ]);
  assert.notEqual(drifted.status, 0);
  assert.match(drifted.stderr, /Candidate receipt schema, target, runtime, or 100 VU proof is invalid/);

  const sourceShaHarness = runtimeHarness(t);
  const invalidSourceSha = JSON.parse(fs.readFileSync(sourceShaHarness.targetRestoreEvidence, 'utf8'));
  invalidSourceSha.source_release_sha = 'short-sha';
  fs.writeFileSync(sourceShaHarness.targetRestoreEvidence, `${JSON.stringify(invalidSourceSha)}\n`, { mode: 0o600 });
  const invalidSource = runCutover(sourceShaHarness, [
    '--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha, ...evidenceArgs(sourceShaHarness),
  ]);
  assert.notEqual(invalidSource.status, 0);
  assert.match(invalidSource.stderr, /Target restore evidence schema or security proof is invalid/);

  const symlinkHarness = runtimeHarness(t);
  const symlinkReceipt = path.join(symlinkHarness.state, 'candidate-symlink.json');
  fs.symlinkSync(symlinkHarness.candidateReceipt, symlinkReceipt);
  fs.copyFileSync(symlinkHarness.candidateSignature, `${symlinkReceipt}.asc`);
  fs.chmodSync(`${symlinkReceipt}.asc`, 0o600);
  const symlinkArgs = evidenceArgs(symlinkHarness);
  symlinkArgs[7] = symlinkReceipt;
  symlinkArgs[9] = `${symlinkReceipt}.asc`;
  const unsafe = runCutover(symlinkHarness, [
    '--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha, ...symlinkArgs,
  ]);
  assert.notEqual(unsafe.status, 0);
  assert.match(unsafe.stderr, /non-empty regular non-symlink files/);
});

test('enabled qualification pins both distinct GPG signer fingerprints', (t) => {
  const backupHarness = runtimeHarness(t);
  const backupMismatch = runCutover(
    backupHarness,
    ['--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha, ...evidenceArgs(backupHarness)],
    { BACKUP_SIGNING_FINGERPRINT: 'C'.repeat(40) },
  );
  assert.notEqual(backupMismatch.status, 0);
  assert.match(backupMismatch.stderr, /signature fingerprint mismatch/);
  assert.equal(fs.existsSync(path.join(backupHarness.dir, 'restart-count')), false);

  const releaseHarness = runtimeHarness(t);
  const releaseMismatch = runCutover(
    releaseHarness,
    ['--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha, ...evidenceArgs(releaseHarness)],
    { RELEASE_EVIDENCE_SIGNING_FINGERPRINT: 'C'.repeat(40) },
  );
  assert.notEqual(releaseMismatch.status, 0);
  assert.match(releaseMismatch.stderr, /signature fingerprint mismatch/);
  assert.equal(fs.existsSync(path.join(releaseHarness.dir, 'restart-count')), false);
});
