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
const targetAttester = path.join(root, 'scripts/attest-server-switch-target-blocked.sh');
const expectedSha = '0123456789abcdef0123456789abcdef01234567';
const sourceReleaseSha = '89abcdef0123456789abcdef0123456789abcdef';
const backendImage = `sha256:${'5'.repeat(64)}`;
const workerImage = `sha256:${'6'.repeat(64)}`;
const frontendImage = `sha256:${'7'.repeat(64)}`;
const targetIp = '203.0.113.44';
const releaseFingerprint = 'B'.repeat(40);
const sourceBackupSigner = 'F34E2739EDB8B735BEE388AED29E117601D4D873';
const recoveryRecipient = '2'.repeat(40);
const recoverySubkey = '3'.repeat(40);
const targetBackupSigner = '4'.repeat(40);
const setId = 'predeploy_20260808_070000';
const envForMode = (mode) => `CUTOVER_WRITE_MODE=${mode}
SECRET_VALUE=never-print-this
BACKUP_SIGNING_FINGERPRINT=${targetBackupSigner}
BACKUP_GPG_RECIPIENT=${recoveryRecipient}
BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT=${recoverySubkey}
`;

function runtimeHarness(t, failFirstRestart = false, failWorkerRestart = false) {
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
  fs.writeFileSync(path.join(project, '.env'), envForMode('blocked'), { mode: 0o600 });
  fs.writeFileSync(path.join(state, 'deployed-sha'), `${expectedSha}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(state, 'release-image-digests.json'), `${JSON.stringify({
    version: 1,
    sha: expectedSha,
    images: { backend: backendImage, worker: workerImage, frontend: frontendImage },
  })}\n`, { mode: 0o600 });
  const restoredAt = new Date(Date.now() - 180_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const createdAt = new Date(Date.now() - 120_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const recoveryRevokedAt = new Date(Date.now() - 150_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const revokedAt = new Date(Date.now() - 90_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const dnsCreatedAt = new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const targetRestoreEvidence = path.join(state, `server-switch-target-${setId}.json`);
  const targetRestoreSignature = `${targetRestoreEvidence}.asc`;
  const candidateReceipt = path.join(state, 'candidate-gate.json');
  const candidateSignature = `${candidateReceipt}.asc`;
  const candidateRevocationEvidence = path.join(state, 'candidate-origin-revocation.json');
  const candidateRevocationSignature = `${candidateRevocationEvidence}.asc`;
  const cloudflareDnsReceipt = path.join(state, 'cloudflare-dns-cutover.json');
  const cloudflareDnsSignature = `${cloudflareDnsReceipt}.asc`;
  fs.writeFileSync(targetRestoreEvidence, `${JSON.stringify({
    version: 4,
    kind: 'server-switch-target-restore',
    release_sha: expectedSha,
    source_release_sha: sourceReleaseSha,
    backup_set_id: setId,
    source_checkpoint_sha256: '1'.repeat(64),
    source_backup_manifest_sha256: '9'.repeat(64),
    evidence_signing_requirement: { scheme: 'openpgp-detached', fingerprint: releaseFingerprint },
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
  const machineIdFile = path.join(dir, 'machine-id');
  const machineId = 'a'.repeat(32);
  const targetHostname = 'test-target.example';
  fs.writeFileSync(machineIdFile, `${machineId}\n`, { mode: 0o600 });
  const hostIdentitySha256 = crypto.createHash('sha256')
    .update(`${machineId}\n${targetHostname}\n${expectedSha}\n`).digest('hex');
  const recoveryKeyRevocationReceipt = path.join(state, `server-switch-recovery-key-revocation-${setId}.json`);
  fs.writeFileSync(recoveryKeyRevocationReceipt, `${JSON.stringify({
    version: 1, kind: 'server-switch-recovery-key-revocation', status: 'passed',
    target_release_sha: expectedSha, backup_set_id: setId,
    target_restore_evidence_sha256: fileSha256(targetRestoreEvidence),
    target_restore_signature_sha256: fileSha256(targetRestoreSignature),
    host_identity_sha256: hostIdentitySha256, revoked_at: recoveryRevokedAt,
    write_mode: 'blocked', commissioning: false,
    source_backup_signer_fingerprint: sourceBackupSigner,
    recovery_recipient_fingerprint: recoveryRecipient,
    recovery_encryption_subkey_fingerprint: recoverySubkey,
    target_backup_signer_fingerprint: targetBackupSigner,
    release_evidence_signer_fingerprint: releaseFingerprint,
    readback: {
      source_backup_secret_components_before: 0,
      source_backup_secret_components_remaining: 0, recovery_secret_components_remaining: 0,
      target_backup_secret_components_present: 1, release_evidence_secret_components_remaining: 0,
      source_backup_public_key_present: true, recovery_public_key_present: true,
      recovery_encryption_public_subkey_present: true, target_backup_public_key_present: true,
      release_evidence_public_key_present: true,
    },
  })}\n`, { mode: 0o600 });
  const recoveryKeyRevocationDigest = `${recoveryKeyRevocationReceipt}.sha256`;
  fs.writeFileSync(recoveryKeyRevocationDigest,
    `${fileSha256(recoveryKeyRevocationReceipt)}  ${path.basename(recoveryKeyRevocationReceipt)}\n`, { mode: 0o600 });
  const recoveryKeyRevocation = {
    receiptSha256: fileSha256(recoveryKeyRevocationReceipt),
    digestSha256: fileSha256(recoveryKeyRevocationDigest), backupSetId: setId,
    revokedAt: recoveryRevokedAt, hostIdentitySha256,
    sourceBackupSignerFingerprint: sourceBackupSigner,
    recoveryRecipientFingerprint: recoveryRecipient,
    recoveryEncryptionSubkeyFingerprint: recoverySubkey,
    targetBackupSignerFingerprint: targetBackupSigner,
    releaseEvidenceSignerFingerprint: releaseFingerprint,
    readback: {
      sourceBackupSecretComponentsBefore: 0,
      sourceBackupSecretComponentsRemaining: 0, recoverySecretComponentsRemaining: 0,
      targetBackupSecretComponentsPresent: 1, releaseEvidenceSecretComponentsRemaining: 0,
      sourceBackupPublicKeyPresent: true, recoveryPublicKeyPresent: true,
      recoveryEncryptionPublicSubkeyPresent: true, targetBackupPublicKeyPresent: true,
      releaseEvidencePublicKeyPresent: true,
    },
  };
  const candidateCore = {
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
    recoveryKeyRevocation,
  };
  const sortValue = (value) => Array.isArray(value) ? value.map(sortValue)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortValue(value[key])]))
      : value;
  const candidateCoreSha256 = crypto.createHash('sha256')
    .update(`${JSON.stringify(sortValue(candidateCore))}\n`).digest('hex');
  const revocation = {
    schemaVersion: 1,
    kind: 'server-switch-candidate-origin-revocation',
    expectedSha,
    target: { ip: targetIp, hostname: 'app.neryth.com', sshAlias: 'neryth-candidate', repoPath: project },
    images: { backend: backendImage, worker: workerImage, frontend: frontendImage },
    revokedAt,
    runResult: 'PASS',
    candidateCoreSha256,
    runtime: { frontendRecreated: true, envKeysAbsent: true, sourceCidr: '127.0.0.1/32', attestation: 'disabled' },
    negativeProbes: { noHeader: 'CONNECTION_ABORTED', wrongHeader: 'CONNECTION_ABORTED' },
    cloudflareHealth: { status: 200, server: 'cloudflare', cfRayPresent: true },
    secretTransferRemoved: true,
    recoveryKeyRevocation,
  };
  fs.writeFileSync(candidateRevocationEvidence, `${JSON.stringify(revocation)}\n`, { mode: 0o600 });
  fs.writeFileSync(candidateRevocationSignature, 'candidate revocation signature\n', { mode: 0o600 });
  fs.writeFileSync(candidateReceipt, `${JSON.stringify({
    ...candidateCore,
    revocation: {
      candidateCoreSha256,
      evidenceSha256: fileSha256(candidateRevocationEvidence),
      revokedAt,
      signatureSha256: fileSha256(candidateRevocationSignature),
    },
  })}\n`, { mode: 0o600 });
  fs.writeFileSync(candidateSignature, 'candidate signature\n', { mode: 0o600 });

  const recordDefs = [
    ['216c5c628b29b8958d7de3db35a6b704', 'admin.neryth.com'],
    ['ed475d224790ff3232f91e9dddef8608', 'app.neryth.com'],
    ['ce7f1e4a8a5928ec6ecf57e87776648d', 'neryth.com'],
    ['b7c987cd3a56113ffceb8051e3f78ac2', 'www.neryth.com'],
  ];
  const records = (content) => recordDefs.map(([id, name]) => ({ id, name, type: 'A', content, proxied: true, ttl: 1 }));
  const dnsAnswers = Object.fromEntries(recordDefs.map(([, name]) => [name, ['104.21.1.1']]));
  fs.writeFileSync(cloudflareDnsReceipt, `${JSON.stringify({
    schemaVersion: 1, kind: 'cloudflare-server-switch-dns-receipt', result: 'PASS', expectedSha,
    direction: 'cutover', zone: { id: 'a'.repeat(32), name: 'neryth.com' },
    sourceIp: '86.105.4.3', targetIp, from: '86.105.4.3', to: targetIp, createdAt: dnsCreatedAt,
    inventorySha256: 'a'.repeat(64), recordsBefore: records('86.105.4.3'), recordsAfter: records(targetIp),
    candidateBindings: {
      receiptSha256: fileSha256(candidateReceipt), signatureSha256: fileSha256(candidateSignature),
      revocationEvidenceSha256: fileSha256(candidateRevocationEvidence),
      revocationSignatureSha256: fileSha256(candidateRevocationSignature),
      recoveryKeyReceiptSha256: recoveryKeyRevocation.receiptSha256,
      recoveryKeyDigestSha256: recoveryKeyRevocation.digestSha256,
    },
    targetBlockedBindings: {
      attestationSha256: '', signatureSha256: '', observedAt: '',
      rollbackReservation: { path: '', nonce: '', sha256: '', reservedAt: '', targetHostIdentitySha256: '' },
    },
    verification: {
      nameservers: ['ada.ns.cloudflare.com', 'bob.ns.cloudflare.com'], authoritativeServer: 'ada.ns.cloudflare.com',
      authoritative: dnsAnswers, publicResolver: '1.1.1.1', public: dnsAnswers,
    },
  })}\n`, { mode: 0o600 });
  fs.writeFileSync(cloudflareDnsSignature, 'cloudflare dns signature\n', { mode: 0o600 });

  const executable = (name, source) => {
    const file = path.join(fakeBin, name);
    fs.writeFileSync(file, source, { mode: 0o755 });
  };
  executable('flock', '#!/bin/sh\nexit 0\n');
  executable('sleep', '#!/bin/sh\nexit 0\n');
  executable('sha256sum', '#!/bin/sh\nif [ "$#" -eq 0 ]; then exec /usr/bin/shasum -a 256; fi\nexec /usr/bin/shasum -a 256 "$1"\n');
  executable('gpg', `#!/bin/sh
case " $* " in
  *" --list-secret-keys "*)
    for fp do :; done
    if [ "$fp" = '${sourceBackupSigner}' ] && [ "${'$'}{FAKE_SOURCE_SECRET_PRESENT:-0}" = 1 ]; then
      printf 'fpr:::::::::${sourceBackupSigner}:\n'
    fi
    if [ "$fp" = '${targetBackupSigner}' ] && [ "${'$'}{FAKE_TARGET_SECRET_MISSING:-0}" != 1 ]; then
      printf 'fpr:::::::::${targetBackupSigner}:\n'
    fi
    ;;
  *" --list-keys "*)
    for fp do :; done
    printf 'fpr:::::::::%s:\\n' "$fp"
    [ "$fp" != '${recoveryRecipient}' ] || printf 'fpr:::::::::${recoverySubkey}:\\n'
    ;;
  *) printf '[GNUPG:] VALIDSIG ${releaseFingerprint} 2026-08-08 0 4 0 1 10 00 ${releaseFingerprint}\n' ;;
esac
`);
  executable('hostname', `#!/bin/sh\nprintf '${targetHostname}\\n'\n`);
  executable('stat', `#!/bin/sh
for last do :; done
if [ "$2" = "%u" ]; then
  id -u
elif printf '%s' "$*" | grep -q 'server-switch-write-boundary-crossed.json'; then
  if /usr/bin/stat -c '%a' "$last" 2>/dev/null; then
    :
  elif /usr/bin/stat -f '%Lp' "$last" 2>/dev/null; then
    :
  else
    exit 1
  fi
else
  printf '600\\n'
fi
`);
  executable('git', `#!/bin/sh\nif [ "$1" = "rev-parse" ]; then printf '${expectedSha}\\n'; fi\nexit 0\n`);
  executable('docker', `#!/bin/sh
set -eu
log=${JSON.stringify(path.join(dir, 'docker.log'))}
count_file=${JSON.stringify(path.join(dir, 'restart-count'))}
printf '%s\\n' "$*" >> "$log"
if [ "$1" = context ]; then
  case "$2" in
    show) printf '%s\\n' "${'$'}{FAKE_DOCKER_CONTEXT_NAME:-default}" ;;
    inspect)
      printf '[{"Name":"default","Endpoints":{"docker":{"Host":"%s","SkipTLSVerify":%s}}}]\\n' \
        "${'$'}{FAKE_DOCKER_ENDPOINT:-unix:///var/run/docker.sock}" \
        "${'$'}{FAKE_DOCKER_SKIP_TLS_VERIFY:-false}"
      ;;
    *) exit 1 ;;
  esac
elif [ "$1" = compose ]; then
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
      if [ "${failWorkerRestart ? '1' : '0'}" = 1 ] && printf '%s' "$*" | grep -q -- '--force-recreate worker'; then exit 1; fi
      ;;
  esac
elif [ "$1" = inspect ]; then
  case "$*" in
    *".Image"*backend-id*) printf '${backendImage}\\n' ;;
    *".Image"*worker-id*) printf '${workerImage}\\n' ;;
    *".Image"*frontend-id*) printf '${frontendImage}\\n' ;;
    *".Config.Env"*frontend-id*)
      printf 'SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=127.0.0.1/32\\nSERVER_SWITCH_CANDIDATE_ORIGIN_ATTESTATION=neryth-candidate-origin-access-disabled\\n' ;;
    *) printf 'healthy\\n' ;;
  esac
fi
`);
  return {
    dir, project, state, fakeBin,
    targetRestoreEvidence, targetRestoreSignature, candidateReceipt, candidateSignature,
    candidateRevocationEvidence, candidateRevocationSignature, cloudflareDnsReceipt, cloudflareDnsSignature,
    recoveryKeyRevocationReceipt, recoveryKeyRevocationDigest, machineIdFile,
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
      NERYTH_SERVER_SWITCH_HOST_IDENTITY_FILE: harness.machineIdFile,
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
    '--candidate-revocation-evidence', harness.candidateRevocationEvidence,
    '--candidate-revocation-signature', harness.candidateRevocationSignature,
    '--cloudflare-dns-receipt', harness.cloudflareDnsReceipt,
    '--cloudflare-dns-signature', harness.cloudflareDnsSignature,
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
  assert.match(source, /server-switch-write-boundary-crossed\.json/);
  assert.match(source, /publish_write_boundary_marker/);
  assert.match(source, /ln "\$WRITE_BOUNDARY_STAGING" "\$WRITE_BOUNDARY_MARKER"/);
  assert.ok(source.indexOf('publish_write_boundary_marker') < source.lastIndexOf('pinned_compose_up worker'));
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

test('Docker context must remain the exact local default socket with TLS disabled', (t) => {
  for (const [label, env, expectedError] of [
    ['non-default context', { FAKE_DOCKER_CONTEXT_NAME: 'shadow-context' }, /canonical local default/],
    ['remote endpoint', { FAKE_DOCKER_ENDPOINT: 'tcp://203.0.113.10:2375' }, /canonical local Unix socket/],
    ['TLS override', { FAKE_DOCKER_SKIP_TLS_VERIFY: 'true' }, /canonical local Unix socket/],
  ]) {
    const harness = runtimeHarness(t);
    const result = runCutover(
      harness,
      ['--dry-run', '--mode', 'blocked', '--expected-sha', expectedSha],
      env,
    );
    assert.notEqual(result.status, 0, label);
    assert.match(result.stderr, expectedError, label);
    const dockerLog = fs.readFileSync(path.join(harness.dir, 'docker.log'), 'utf8');
    assert.doesNotMatch(dockerLog, /(^|\\n)compose /, label);
    assert.equal(fs.existsSync(path.join(harness.dir, 'restart-count')), false, label);
  }
});

test('a rollback reservation created after dry-run closes the target-enable race, including symlinks', (t) => {
  const harness = runtimeHarness(t);
  const token = prepareApproval(harness);
  const reservation = path.join(harness.state, 'server-switch-prewrite-rollback-reservation.json');
  fs.writeFileSync(reservation, '{}\n', { mode: 0o400 });
  const raced = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(harness), '--approval-token', token]);
  assert.notEqual(raced.status, 0);
  assert.match(raced.stderr, /durable pre-write rollback reservation exists/);
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), envForMode('blocked'));
  assert.equal(fs.existsSync(path.join(harness.dir, 'restart-count')), false);

  const symlinkHarness = runtimeHarness(t);
  const symlinkTarget = path.join(symlinkHarness.state, 'attacker-reservation.json');
  fs.writeFileSync(symlinkTarget, '{}\n', { mode: 0o400 });
  fs.symlinkSync(symlinkTarget, path.join(symlinkHarness.state, 'server-switch-prewrite-rollback-reservation.json'));
  const symlinkResult = runCutover(symlinkHarness, ['--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(symlinkHarness)]);
  assert.notEqual(symlinkResult.status, 0);
  assert.match(symlinkResult.stderr, /durable pre-write rollback reservation exists/);
  assert.equal(fs.existsSync(path.join(symlinkHarness.dir, 'restart-count')), false);
});

test('already-enabled markerless state fails closed instead of returning same-mode success', (t) => {
  const harness = runtimeHarness(t);
  fs.writeFileSync(path.join(harness.project, '.env'), envForMode('enabled'), { mode: 0o600 });
  const result = runCutover(harness, ['--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(harness)]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /already enabled without the durable write-boundary marker/);
  assert.equal(fs.existsSync(path.join(harness.state, 'server-switch-write-boundary-crossed.json')), false);
  assert.equal(fs.existsSync(path.join(harness.dir, 'restart-count')), false);
});

test('runtime switch changes only the mode, keeps a 0600 backup, and never prints secrets', (t) => {
  const harness = runtimeHarness(t);
  const token = prepareApproval(harness);
  const result = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(harness), '--approval-token', token]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), envForMode('enabled'));
  const markerPath = path.join(harness.state, 'server-switch-write-boundary-crossed.json');
  const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
  assert.equal(marker.targetReleaseSha, expectedSha);
  assert.equal(marker.status, 'crossed');
  assert.equal(marker.workerStartState, 'pending');
  assert.equal(fs.statSync(markerPath).mode & 0o777, 0o400);
  assert.doesNotMatch(result.stdout + result.stderr, /never-print-this/);
  const backups = fs.readdirSync(harness.state).filter((name) => name.startsWith('env-before-cutover-'));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(harness.state, backups[0]), 'utf8'), envForMode('blocked'));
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
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), envForMode('blocked'));
  assert.equal(fs.readFileSync(path.join(harness.dir, 'restart-count'), 'utf8').trim(), '2');
  assert.match(result.stderr, /rolled back successfully/);
  assert.doesNotMatch(result.stdout + result.stderr, /never-print-this/);
});

test('worker start failure remains conservatively crossed and cannot roll the target back', (t) => {
  const harness = runtimeHarness(t, false, true);
  const token = prepareApproval(harness);
  const result = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(harness), '--approval-token', token]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /crossed the worker-write boundary/);
  assert.match(result.stderr, /forward-fix/);
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), envForMode('enabled'));
  const markerPath = path.join(harness.state, 'server-switch-write-boundary-crossed.json');
  const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
  assert.equal(marker.status, 'crossed');
  assert.equal(marker.workerStartState, 'pending');
  assert.equal(fs.statSync(markerPath).mode & 0o777, 0o400);
  assert.doesNotMatch(fs.readFileSync(path.join(harness.dir, 'docker.log'), 'utf8'), /start caddy/);
});

test('enable then block preserves the one-way marker and makes target attestation ineligible', (t) => {
  const harness = runtimeHarness(t);
  const enableToken = prepareApproval(harness);
  const enabled = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(harness), '--approval-token', enableToken]);
  assert.equal(enabled.status, 0, enabled.stderr || enabled.stdout);
  const markerPath = path.join(harness.state, 'server-switch-write-boundary-crossed.json');
  const markerSha = fileSha256(markerPath);

  const blockToken = prepareApproval(harness, 'blocked');
  const blocked = runCutover(harness, ['--apply', '--mode', 'blocked', '--expected-sha', expectedSha,
    '--approval-token', blockToken]);
  assert.equal(blocked.status, 0, blocked.stderr || blocked.stdout);
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), envForMode('blocked'));
  assert.equal(fileSha256(markerPath), markerSha);
  assert.equal(fs.statSync(markerPath).mode & 0o777, 0o400);

  const attesterSource = fs.readFileSync(targetAttester, 'utf8');
  const absenceChecks = attesterSource.match(/\[ ! -e "\$write_boundary_marker" \] && \[ ! -L "\$write_boundary_marker" \]/g) || [];
  assert.equal(absenceChecks.length, 2);
  assert.match(attesterSource, /writeBoundaryMarkerAbsent:true/);
});

test('tampered, symlinked or wrong-release boundary markers fail closed', (t) => {
  const cases = [
    ['tampered evidence', (marker) => { marker.evidence.candidateReceiptSha256 = 'f'.repeat(64); }],
    ['wrong release', (marker) => { marker.targetReleaseSha = 'f'.repeat(40); }],
  ];
  for (const [label, mutate] of cases) {
    const harness = runtimeHarness(t);
    const markerPath = path.join(harness.state, 'server-switch-write-boundary-crossed.json');
    const token = prepareApproval(harness);
    const seed = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha,
      ...evidenceArgs(harness), '--approval-token', token]);
    assert.equal(seed.status, 0, `${label}: ${seed.stderr || seed.stdout}`);
    const blockToken = prepareApproval(harness, 'blocked');
    const blocked = runCutover(harness, ['--apply', '--mode', 'blocked', '--expected-sha', expectedSha,
      '--approval-token', blockToken]);
    assert.equal(blocked.status, 0, `${label}: ${blocked.stderr || blocked.stdout}`);
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    mutate(marker);
    fs.chmodSync(markerPath, 0o600);
    fs.writeFileSync(markerPath, `${JSON.stringify(marker)}\n`, { mode: 0o400 });
    fs.chmodSync(markerPath, 0o400);
    const retryToken = prepareApproval(harness);
    const retried = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha,
      ...evidenceArgs(harness), '--approval-token', retryToken]);
    assert.notEqual(retried.status, 0, label);
    assert.match(retried.stderr, /marker is tampered or belongs to another release/, label);
    assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), envForMode('blocked'), label);
  }

  const symlinkHarness = runtimeHarness(t);
  const symlinkMarker = path.join(symlinkHarness.state, 'server-switch-write-boundary-crossed.json');
  const symlinkTarget = path.join(symlinkHarness.state, 'attacker-controlled-marker.json');
  fs.writeFileSync(symlinkTarget, '{}\n', { mode: 0o400 });
  fs.symlinkSync(symlinkTarget, symlinkMarker);
  const symlinkToken = prepareApproval(symlinkHarness);
  const symlinkResult = runCutover(symlinkHarness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(symlinkHarness), '--approval-token', symlinkToken]);
  assert.notEqual(symlinkResult.status, 0);
  assert.match(symlinkResult.stderr, /marker is unsafe/);
  assert.equal(fs.readFileSync(path.join(symlinkHarness.project, '.env'), 'utf8'), envForMode('blocked'));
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
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), envForMode('blocked'));
  assert.equal(fs.existsSync(path.join(harness.dir, 'restart-count')), false);
});

test('dry-run creates a fresh exact-state approval without changing env or restarting services', (t) => {
  const harness = runtimeHarness(t);
  const result = runCutover(harness, ['--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(harness)]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /DRY_RUN_OK/);
  assert.match(result.stdout, /^APPROVAL_TOKEN=[0-9a-f]{64}$/m);
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), envForMode('blocked'));
  assert.equal(fs.existsSync(path.join(harness.dir, 'restart-count')), false);
  const approval = JSON.parse(fs.readFileSync(path.join(harness.state, 'cutover-write-mode-approval.json'), 'utf8'));
  assert.equal(approval.sha, expectedSha);
  assert.equal(approval.version, 4);
  assert.equal(approval.requestedMode, 'enabled');
  assert.equal(approval.currentMode, 'blocked');
  assert.equal(approval.targetIp, targetIp);
  assert.equal(approval.targetRestoreEvidenceSha256, fileSha256(harness.targetRestoreEvidence));
  assert.equal(approval.targetRestoreSignatureSha256, fileSha256(harness.targetRestoreSignature));
  assert.equal(approval.candidateReceiptSha256, fileSha256(harness.candidateReceipt));
  assert.equal(approval.candidateSignatureSha256, fileSha256(harness.candidateSignature));
  assert.equal(approval.candidateRevocationEvidenceSha256, fileSha256(harness.candidateRevocationEvidence));
  assert.equal(approval.candidateRevocationSignatureSha256, fileSha256(harness.candidateRevocationSignature));
  assert.equal(approval.cloudflareDnsReceiptSha256, fileSha256(harness.cloudflareDnsReceipt));
  assert.equal(approval.cloudflareDnsSignatureSha256, fileSha256(harness.cloudflareDnsSignature));
  assert.equal(approval.recoveryKeyRevocationReceiptSha256, fileSha256(harness.recoveryKeyRevocationReceipt));
  assert.equal(approval.recoveryKeyRevocationDigestSha256, fileSha256(harness.recoveryKeyRevocationDigest));
  assert.equal(approval.expiresAtEpoch - approval.issuedAtEpoch, 900);
  assert.equal(fs.statSync(path.join(harness.state, 'cutover-write-mode-approval.json')).mode & 0o777, 0o600);
});

test('apply without a matching fresh approval token fails before mutation', (t) => {
  const harness = runtimeHarness(t);
  const result = runCutover(harness, ['--apply', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(harness)]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /fresh --dry-run/);
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), envForMode('blocked'));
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
  assert.equal(fs.readFileSync(path.join(harness.project, '.env'), 'utf8'), envForMode('blocked'));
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
  assert.match(missingEvidence.stderr, /requires signed target restore, candidate, origin-revocation and Cloudflare DNS cutover evidence/);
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
  assert.match(result.stderr, /Candidate receipt schema, target, runtime, or 100 VU proof is invalid/);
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
  const lateRestore = JSON.parse(fs.readFileSync(orderHarness.targetRestoreEvidence, 'utf8'));
  lateRestore.restored_at = new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  fs.writeFileSync(orderHarness.targetRestoreEvidence, `${JSON.stringify(lateRestore)}\n`, { mode: 0o600 });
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

test('enabled qualification pins the independent RELEASE_EVIDENCE signer for every cutover artifact', (t) => {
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

test('write enable rejects stale/missing revocation, current exception state, and Cloudflare record drift', (t) => {
  const staleHarness = runtimeHarness(t);
  const staleRevocation = JSON.parse(fs.readFileSync(staleHarness.candidateRevocationEvidence, 'utf8'));
  staleRevocation.revokedAt = '2026-01-01T00:00:00Z';
  fs.writeFileSync(staleHarness.candidateRevocationEvidence, `${JSON.stringify(staleRevocation)}\n`, { mode: 0o600 });
  const stale = runCutover(staleHarness, [
    '--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha, ...evidenceArgs(staleHarness),
  ]);
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /revocation evidence is stale or future-dated/);

  const missingHarness = runtimeHarness(t);
  fs.rmSync(missingHarness.candidateRevocationEvidence);
  const missing = runCutover(missingHarness, [
    '--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha, ...evidenceArgs(missingHarness),
  ]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /non-empty regular non-symlink files/);

  const configuredHarness = runtimeHarness(t);
  fs.appendFileSync(path.join(configuredHarness.project, '.env'), 'SERVER_SWITCH_CANDIDATE_SOURCE_CIDR=203.0.113.9/32\n');
  const configured = runCutover(configuredHarness, [
    '--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha, ...evidenceArgs(configuredHarness),
  ]);
  assert.notEqual(configured.status, 0);
  assert.match(configured.stderr, /Candidate source CIDR remains configured/);

  const dnsHarness = runtimeHarness(t);
  const dns = JSON.parse(fs.readFileSync(dnsHarness.cloudflareDnsReceipt, 'utf8'));
  dns.recordsAfter[0].content = '203.0.113.99';
  fs.writeFileSync(dnsHarness.cloudflareDnsReceipt, `${JSON.stringify(dns)}\n`, { mode: 0o600 });
  const driftedDns = runCutover(dnsHarness, [
    '--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha, ...evidenceArgs(dnsHarness),
  ]);
  assert.notEqual(driftedDns.status, 0);
  assert.match(driftedDns.stderr, /Cloudflare DNS cutover receipt is invalid/);
});

test('write enable rejects missing, stale or drifted recovery-key revocation and live secret regressions', (t) => {
  const missing = runtimeHarness(t);
  fs.rmSync(missing.recoveryKeyRevocationReceipt);
  const missingResult = runCutover(missing, ['--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(missing)]);
  assert.notEqual(missingResult.status, 0);
  assert.match(missingResult.stderr, /Cutover evidence artifacts must be non-empty/);

  const stale = runtimeHarness(t);
  const staleReceipt = JSON.parse(fs.readFileSync(stale.recoveryKeyRevocationReceipt, 'utf8'));
  staleReceipt.revoked_at = '2026-01-01T00:00:00Z';
  fs.writeFileSync(stale.recoveryKeyRevocationReceipt, `${JSON.stringify(staleReceipt)}\n`, { mode: 0o600 });
  fs.writeFileSync(stale.recoveryKeyRevocationDigest,
    `${fileSha256(stale.recoveryKeyRevocationReceipt)}  ${path.basename(stale.recoveryKeyRevocationReceipt)}\n`, { mode: 0o600 });
  const staleResult = runCutover(stale, ['--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(stale)]);
  assert.notEqual(staleResult.status, 0);
  assert.match(staleResult.stderr, /stale or future-dated/);

  const digestDrift = runtimeHarness(t);
  fs.appendFileSync(digestDrift.recoveryKeyRevocationDigest, 'tamper\n');
  const digestResult = runCutover(digestDrift, ['--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(digestDrift)]);
  assert.notEqual(digestResult.status, 0);
  assert.match(digestResult.stderr, /digest sibling is invalid|Candidate receipt schema/);

  const forbiddenSecret = runtimeHarness(t);
  const secretResult = runCutover(forbiddenSecret, ['--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(forbiddenSecret)], { FAKE_SOURCE_SECRET_PRESENT: '1' });
  assert.notEqual(secretResult.status, 0);
  assert.match(secretResult.stderr, /Forbidden secret key material exists/);

  const missingTargetSecret = runtimeHarness(t);
  const targetResult = runCutover(missingTargetSecret, ['--dry-run', '--mode', 'enabled', '--expected-sha', expectedSha,
    ...evidenceArgs(missingTargetSecret)], { FAKE_TARGET_SECRET_MISSING: '1' });
  assert.notEqual(targetResult.status, 0);
  assert.match(targetResult.stderr, /Target backup signer secret is absent/);
});
