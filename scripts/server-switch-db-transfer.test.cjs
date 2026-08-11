const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(__dirname, 'server-switch-db-transfer.sh');
const source = fs.readFileSync(script, 'utf8');
const harnessSha = '1'.repeat(40);
const sourceHarnessSha = '2'.repeat(40);
const signerFingerprint = 'A'.repeat(40);
const recipientFingerprint = 'B'.repeat(40);
const releaseEvidenceFingerprint = 'C'.repeat(40);
const setId = 'predeploy_20260805_170000';
const noRealDataApproval = `CONFIRM_NO_REAL_USER_DATA_SKIP_TARGET_WAL:${harnessSha}`;

function writeExecutable(file, value) {
  fs.writeFileSync(file, value, { mode: 0o700 });
}

function runReadinessFunction({ backendReady }) {
  const match = source.match(/wait_for_local_readiness\(\) \{[\s\S]*?\n\}/);
  assert.ok(match, 'wait_for_local_readiness must remain directly testable');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-readiness-contract-'));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  writeExecutable(path.join(bin, 'curl'), `#!/bin/sh
# Reproduce the production false-positive: curl --fail accepts HTTP 308.
exit 0
`);
  writeExecutable(path.join(bin, 'docker'), `#!/bin/sh
if [ "${backendReady ? 'true' : 'false'}" = true ]; then
  printf 'ready'
  exit 0
fi
exit 2
`);
  writeExecutable(path.join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');

  try {
    return spawnSync('bash', ['-c', `${match[0]}\nwait_for_local_readiness`], {
      cwd: root,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      encoding: 'utf8',
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function buildCheckpoint() {
  return {
    version: 2,
    kind: 'server-switch-source-checkpoint',
    release_sha: sourceHarnessSha,
    backup_set_id: setId,
    backup_manifest_sha256: 'd'.repeat(64),
    captured_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    write_mode: 'blocked',
    source_lsn: '0/1',
    source_write_counters: { inserted: 0, updated: 0, deleted: 0 },
    counts: {
      companies: 0, users: 0, facilities: 0, work_orders: 0,
      documents: 0, photos: 0, admin_users: 0, migration_rows: 1,
    },
    identity_invalidation: {
      users_security_version_bumped: 0,
      refresh_tokens_revoked: 0,
      device_sessions_deactivated: 0,
      admin_users_security_version_bumped: 0,
      admin_sessions_revoked: 0,
      total_users: 0,
      total_admin_users: 0,
      user_access_epochs_below_cutover: 0,
      admin_access_epochs_below_initial: 0,
      active_refresh_tokens: 0,
      revoked_refresh_tokens: 0,
      active_device_sessions: 0,
      inactive_device_sessions: 0,
      active_admin_sessions: 0,
      revoked_admin_sessions: 0,
      identity_epoch_sha256: 'c'.repeat(64),
    },
  };
}

function createPreflightHarness() {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-server-switch-preflight-'));
  const scripts = path.join(project, 'scripts');
  const bin = path.join(project, 'bin');
  const state = path.join(project, 'state');
  const log = path.join(project, 'calls.log');
  fs.mkdirSync(path.join(scripts, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(project, 'backups'));
  fs.mkdirSync(bin);
  fs.mkdirSync(state, { mode: 0o700 });
  fs.copyFileSync(script, path.join(scripts, 'server-switch-db-transfer.sh'));
  fs.chmodSync(path.join(scripts, 'server-switch-db-transfer.sh'), 0o700);
  fs.writeFileSync(path.join(project, 'docker-compose.prod.yml'), 'services: {}\n', { mode: 0o600 });
  fs.writeFileSync(path.join(project, '.env'), [
    'CUTOVER_WRITE_MODE=blocked',
    'CUTOVER_CONTROL_PLANE_COMMISSIONING=false',
    'APP_DB_USER=neryth_app',
    'POSTGRES_USER=postgres',
    'POSTGRES_DB=neryth',
    'SECRET_ENCRYPTION_KEY=server-switch-test-secret-key-32-bytes-minimum',
    `BACKUP_SIGNING_FINGERPRINT=${signerFingerprint}`,
    `BACKUP_GPG_RECIPIENT=${recipientFingerprint}`,
    `RELEASE_EVIDENCE_SIGNING_FINGERPRINT=${releaseEvidenceFingerprint}`,
    'B2_REMOTE_NAME=b2-backup',
    'B2_BUCKET=neryth-backup-private',
    'S3_ACCESS_KEY_ID=application-key-id',
  ].join('\n') + '\n', { mode: 0o600 });
  fs.writeFileSync(path.join(state, 'deployed-sha'), `${harnessSha}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(state, 'release-image-digests.json'), JSON.stringify({
    version: 1,
    sha: harnessSha,
    images: {
      backend: `sha256:${'a'.repeat(64)}`,
      worker: `sha256:${'b'.repeat(64)}`,
      frontend: `sha256:${'c'.repeat(64)}`,
    },
  }), { mode: 0o600 });
  fs.writeFileSync(path.join(state, 'last-wal-archive.json'), JSON.stringify({
    completed_epoch: 1,
    segment: '0'.repeat(24),
  }), { mode: 0o600 });
  fs.writeFileSync(path.join(scripts, 'lib', 'backup-manifest.sh'), `
_backup_manifest_sha256() { sha256sum -- "$1" | awk '{print $1}'; }
_backup_manifest_has_exact_secret_key() { [ "\${FAKE_SOURCE_SIGNING_SECRET:-true}" = true ]; }
resolve_backup_encryption_recipient() { printf '%s\\t%s\\n' '${recipientFingerprint}' '${recipientFingerprint}'; }
verify_backup_manifest() { return 0; }
sign_backup_manifest() { return 0; }
`, { mode: 0o600 });
  writeExecutable(path.join(scripts, 'backup.sh'), `#!/bin/sh
printf 'READ:provider\\n' >> "$HARNESS_LOG"
[ "\${SERVER_SWITCH_NO_REAL_DATA_APPROVAL+x}" != x ] || { printf 'LEAK:no-real-data-approval\\n' >> "$HARNESS_LOG"; exit 96; }
[ "\${1:-}" = --verify-provider ] || { printf 'MUTATION:backup\\n' >> "$HARNESS_LOG"; exit 90; }
printf 'provider verified\\n'
`);
  writeExecutable(path.join(scripts, 'wal-archive.sh'), `#!/bin/sh
printf 'READ:wal:%s\\n' "\${1:-}" >> "$HARNESS_LOG"
[ "\${1:-}" = --status ] || { printf 'MUTATION:wal\\n' >> "$HARNESS_LOG"; exit 91; }
[ "\${FAKE_WAL_STATUS_FAIL:-false}" != true ] || exit 97
`);
  writeExecutable(path.join(bin, 'git'), `#!/bin/sh
case "$*" in
  *'rev-parse HEAD'*) printf '%s\\n' '${harnessSha}' ;;
  *'status --porcelain --untracked-files=no'*) : ;;
  *) exit 2 ;;
esac
`);
  writeExecutable(path.join(bin, 'gpg'), `#!/bin/sh
printf 'READ:gpg\\n' >> "$HARNESS_LOG"
case "$*" in
  *'--list-keys '*)
    fingerprint=''
    for argument in "$@"; do fingerprint="$argument"; done
    printf 'pub:u:2048:1:0000000000000000:0:0:::::::\\n'
    printf 'fpr:::::::::%s:\\n' "$fingerprint"
    ;;
  *'--verify'*) printf '[GNUPG:] VALIDSIG ${signerFingerprint} 2026-08-05 0 0 0 0 0 0 0\\n' ;;
esac
`);
  writeExecutable(path.join(bin, 'systemctl'), `#!/bin/sh
printf 'READ:systemctl:%s\\n' "$*" >> "$HARNESS_LOG"
case "\${1:-}" in
  status) exit 0 ;;
  show) printf 'loaded\\n' ;;
  stop) printf 'MUTATION:systemctl-stop\\n' >> "$HARNESS_LOG"; exit 94 ;;
  *) exit 95 ;;
esac
`);
  writeExecutable(path.join(bin, 'sudo'), `#!/bin/sh
[ "\${1:-}" != -n ] || shift
if [ "\${1:-}" = true ]; then printf 'READ:sudo\\n' >> "$HARNESS_LOG"; exit 0; fi
exec "$@"
`);
  writeExecutable(path.join(bin, 'rclone'), `#!/bin/sh
printf 'READ:rclone:%s\\n' "$*" >> "$HARNESS_LOG"
case "$*" in
  *'/db/'*) printf 'db_${setId}.dump.gpg\\n' ;;
  *'/uploads/'*) printf 'uploads_${setId}.tar.gz.gpg\\n' ;;
  *'/manifests/'*) printf 'backup_${setId}.manifest.json\\nbackup_${setId}.manifest.json.asc\\n' ;;
  *) exit 2 ;;
esac
`);
  writeExecutable(path.join(bin, 'docker'), `#!/bin/sh
printf 'READ:docker:%s\\n' "$*" >> "$HARNESS_LOG"
if [ "\${1:-}" = inspect ]; then
  case "$*" in
    *Config.Env*) printf 'CUTOVER_WRITE_MODE=blocked\\nCUTOVER_CONTROL_PLANE_COMMISSIONING=false\\n' ;;
    *State.Running*) printf 'false\\n' ;;
    *container-backend*) printf 'sha256:%s\\n' '${'a'.repeat(64)}' ;;
    *container-worker*) printf 'sha256:%s\\n' '${'b'.repeat(64)}' ;;
    *container-frontend*) printf 'sha256:%s\\n' '${'c'.repeat(64)}' ;;
  esac
  exit 0
fi
case "$*" in
  *' ps -aq backend') printf 'container-backend\\n' ;;
  *' ps -aq worker') printf 'container-worker\\n' ;;
  *' ps -aq frontend') printf 'container-frontend\\n' ;;
  *' exec -T backend node -e '*) printf '503:CUTOVER_WRITES_BLOCKED' ;;
  *' run --rm --no-deps --entrypoint node backend -e '*) printf 'READ:storage-config\\n' >> "$HARNESS_LOG" ;;
  *' run --rm --no-deps backend npm run migrate:protected-media -- --dry-run'*)
    printf 'READ:protected-media\\n' >> "$HARNESS_LOG"
    printf '%s\\n' '{"mode":"dry-run","companiesScanned":0,"candidates":0,"migrated":0,"alreadyMigrated":0,"sourceDeleted":0,"failures":[]}' ;;
  *' exec -T db psql '*to_regclass*) printf 'READ:identity-schema\\n' >> "$HARNESS_LOG"; printf 'identity-schema-v2\\n' ;;
  *' exec -T db psql '*) printf 'READ:target-db-empty\\n' >> "$HARNESS_LOG" ;;
  *' run --rm --no-deps --entrypoint /bin/sh backend -ec '*) printf 'READ:target-uploads-empty\\n' >> "$HARNESS_LOG" ;;
  *' exec -T redis /bin/sh -ec '*) printf 'READ:target-redis-empty\\n' >> "$HARNESS_LOG"; printf '0\\n' ;;
  *' stop backend worker'*) printf 'MUTATION:stop\\n' >> "$HARNESS_LOG"; exit 92 ;;
  *' up -d '*|*'pg_restore'*|*'migrate deploy'*) printf 'MUTATION:unexpected\\n' >> "$HARNESS_LOG"; exit 93 ;;
esac
`);
  const checkpoint = path.join(state, `server-switch-source-${setId}.json`);
  fs.writeFileSync(checkpoint, JSON.stringify(buildCheckpoint()), { mode: 0o600 });
  fs.writeFileSync(`${checkpoint}.asc`, 'signature\n', { mode: 0o600 });
  const resetSnapshotName = `server-switch-target-reset-${harnessSha}-20260805_160000.dump.gpg`;
  const resetSnapshot = path.join(state, resetSnapshotName);
  fs.writeFileSync(resetSnapshot, 'encrypted target reset snapshot\n', { mode: 0o600 });
  const resetSnapshotHash = createHash('sha256').update(fs.readFileSync(resetSnapshot)).digest('hex');
  const resetMarker = path.join(state, `server-switch-target-reset-${harnessSha}.json`);
  fs.writeFileSync(resetMarker, JSON.stringify({
    version: 1,
    kind: 'server-switch-target-reset',
    release_sha: harnessSha,
    completed_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    snapshot: { file: resetSnapshotName, cipher_sha256: resetSnapshotHash },
    post_reset_table_counts_sha256: createHash('sha256').update('').digest('hex'),
    writers: 'stopped',
  }), { mode: 0o600 });
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    NERYTH_STATE_DIR: state,
    HARNESS_LOG: log,
  };
  return {
    project,
    script: path.join(scripts, 'server-switch-db-transfer.sh'),
    checkpoint,
    resetMarker,
    resetSnapshot,
    log,
    env,
    targetEnv: { ...env, SERVER_SWITCH_NO_REAL_DATA_APPROVAL: noRealDataApproval },
    cleanup: () => fs.rmSync(project, { recursive: true, force: true }),
  };
}

test('local readiness rejects an HTTP redirect when the backend is not accepting requests', () => {
  const result = runReadinessFunction({ backendReady: false });
  assert.notEqual(result.status, 0, `redirect false-positive was accepted: ${result.stdout}${result.stderr}`);
});

test('local readiness requires the backend-internal exact ready contract', () => {
  const result = runReadinessFunction({ backendReady: true });
  assert.equal(result.status, 0, result.stderr);
});

test('database transfer contract freezes source and binds independent source and target SHAs to signed evidence', () => {
  for (const expected of [
    'CUTOVER_WRITE_MODE must be blocked', 'CUTOVER_CONTROL_PLANE_COMMISSIONING must be false',
    'release-image-digests.json', 'BACKUP_KIND=predeploy',
    'wal-archive.sh', 'sign_backup_manifest', 'backup_manifest_sha256', 'restore-offsite.sh',
    'verify_backup_manifest', '--clean --if-exists --exit-on-error --no-owner',
    'migrate:protected-media', 'Restored database counts do not match', 'Writes remain blocked',
    'TARGET_DOMAIN_TABLE_NOT_EMPTY', 'Target uploads volume is not empty',
    'Target Redis contains state', 'tup_inserted', 'require_zero_app_sessions',
    '503:CUTOVER_WRITES_BLOCKED', 'docker compose -f "$COMPOSE_FILE" stop backend worker',
    'ACTION_TIME_APPROVAL', 'stale value persisted in',
    'users_security_version_bumped', 'user_access_epochs_below_cutover',
    'active_refresh_tokens == 0', 'active_device_sessions == 0',
    'active_admin_sessions == 0', 'identity_epoch_sha256',
    'validate_identity_schema_read_only',
    'migrate:encrypt-existing-secrets', 'SECRET_ENCRYPTION_KEY',
    'existing_secret_encryption', 'plaintextRemaining == 0',
    'source_release_sha', 'SOURCE_CHECKPOINT_MAX_AGE_SECONDS',
    'SERVER_SWITCH_NO_REAL_DATA_APPROVAL',
    'CONFIRM_NO_REAL_USER_DATA_SKIP_TARGET_WAL:${EXPECTED_SHA}',
    'contract=server-switch-preflight-v3', 'no_real_data_approval=%s',
  ]) assert.match(source, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(source, /set-cutover-write-mode\.sh[\s\S]*--mode enabled/);
  assert.doesNotMatch(source, /cloudflare|purge_cache|DNS_API_TOKEN/i);
  assert.doesNotMatch(source, /(^|[^A-Z_])ENCRYPTION_KEY=/m);
  assert.match(source, /trap cleanup EXIT/);
  assert.match(source, /trap 'exit 129' HUP/);
  assert.match(source, /trap 'exit 130' INT/);
  assert.match(source, /trap 'exit 143' TERM/);
  assert.doesNotMatch(source, /trap cleanup EXIT HUP INT TERM/);
  const cleanup = source.match(/cleanup\(\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.match(cleanup, /SOURCE_CAPTURE_STARTED[\s\S]*stop backend worker/);
  assert.match(cleanup, /RESTORE_STARTED[\s\S]*stop backend worker/);

  const identityTransaction = source.match(
    /invalidate_identity_sessions\(\) \{[\s\S]*?^\}/m,
  )?.[0] ?? '';
  assert.match(identityTransaction, /BEGIN;[\s\S]*LOCK TABLE[\s\S]*COMMIT;/);
  for (const table of ['users', 'refresh_tokens', 'device_sessions', 'admin_users', 'admin_sessions']) {
    assert.match(identityTransaction, new RegExp(`UPDATE "${table}"`));
  }

  const checkpointPayload = source.match(
    /\{version:2,kind:"server-switch-source-checkpoint"[\s\S]*?identity_invalidation:\$identityProof\}/,
  )?.[0] ?? '';
  assert.ok(checkpointPayload);
  assert.doesNotMatch(checkpointPayload, /token|secret|password|email|ipAddress|userAgent/i);
});

test('target secret migration is owner-bound and runs before any writer activation or evidence signing', () => {
  const restoreStart = source.indexOf('RESTORE_STARTED=true');
  const ownerUrl = source.indexOf('MIGRATION_DATABASE_URL=', restoreStart);
  const secretMigration = source.indexOf('npm run migrate:encrypt-existing-secrets', ownerUrl);
  const plaintextProof = source.indexOf('.plaintextRemaining == 0', secretMigration);
  const writerActivation = source.indexOf('up -d backend worker', plaintextProof);
  const evidenceWrite = source.indexOf('server-switch-target-', writerActivation);

  assert.ok(restoreStart >= 0);
  assert.ok(ownerUrl > restoreStart);
  assert.ok(secretMigration > ownerUrl);
  assert.ok(plaintextProof > secretMigration);
  assert.ok(writerActivation > plaintextProof);
  assert.ok(evidenceWrite > writerActivation);

  const migrationInvocationStart = source.lastIndexOf('secret_migration_output=$(', secretMigration);
  const migrationInvocation = source.slice(migrationInvocationStart, plaintextProof);
  assert.ok(migrationInvocationStart > ownerUrl);
  assert.match(migrationInvocation, /DATABASE_URL="\$MIGRATION_DATABASE_URL"/);
  assert.match(migrationInvocation, /-e DATABASE_URL -e DIRECT_URL -e SECRET_ENCRYPTION_KEY/);
  assert.doesNotMatch(migrationInvocation, /APP_DB_USER/);
});

test('target restore rebinds only the pg-boss namespace to the application role before runtime use', () => {
  const restoreStart = source.indexOf('RESTORE_STARTED=true');
  const restore = source.indexOf('pg_restore -U', restoreStart);
  const migration = source.indexOf('npx prisma migrate deploy', restore);
  const repair = source.indexOf("ALTER SCHEMA %I OWNER TO %I", migration);
  const secretMigration = source.indexOf('npm run migrate:encrypt-existing-secrets', repair);

  assert.ok(restoreStart >= 0);
  assert.ok(restore > restoreStart);
  assert.ok(migration > restore);
  assert.ok(repair > migration);
  assert.ok(secretMigration > repair);
  const repairBlock = source.slice(repair, secretMigration);
  assert.match(repairBlock, /n\.nspname = 'pgboss'/);
  assert.match(repairBlock, /c\.relkind IN \('r', 'p'\)/);
  assert.match(repairBlock, /c\.relkind = 'S'/);
  assert.match(repairBlock, /pg_get_function_identity_arguments/);
  assert.match(repairBlock, /t\.typtype IN \('e', 'd'\)/);
  assert.match(repairBlock, /pgboss ownership repair did not converge/);
  assert.doesNotMatch(repairBlock, /REASSIGN OWNED|ALTER SCHEMA public|GRANT ALL|SUPERUSER/);
});

test('target restore separates source public trust from external release-evidence signing', () => {
  assert.match(source, /RELEASE_EVIDENCE_SIGNING_FINGERPRINT/);
  assert.match(source, /Target release evidence and source backup trust must use distinct signers/);
  assert.match(source, /--ciphertext-only/);
  assert.match(source, /version:4,kind:"server-switch-target-restore"/);
  assert.match(source, /source_backup_manifest_sha256:\$manifestSha/);
  assert.match(source, /evidence_signing_requirement:\{scheme:"openpgp-detached",fingerprint:\$evidenceFingerprint\}/);
  assert.match(source, /external release-evidence signature required/);
  assert.doesNotMatch(
    source.slice(source.indexOf('RESTORE_STARTED=true')),
    /sign_backup_manifest "\$TARGET_EVIDENCE"/,
  );
  assert.match(source, /neryth-server-switch-restore\.XXXXXX/);
  assert.match(source, /Persistent plaintext restore artifacts are forbidden/);
});

test('target reset is destructive only behind exact approval and remains fail-closed', () => {
  for (const expected of [
    '--reset-target', 'reset-target:${EXPECTED_SHA}:${PREFLIGHT_INPUT_DIGEST}',
    'neryth-monitor.timer', 'neryth-wal-archive.timer',
    'Encrypted pre-reset database snapshot', 'DROP DATABASE %I',
    'npx prisma migrate deploy',
    'TRUNCATE TABLE "platform_provider_signals", "platform_provider_incidents", "platform_provider_states" CASCADE',
    'Target reset completed with an encrypted snapshot and zero domain state',
  ]) assert.match(source, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  const resetStart = source.indexOf('if [ "$MODE" = reset-target ]; then\n    RESET_STARTED=true');
  const resetFlow = source.slice(resetStart, source.indexOf('RESTORE_STARTED=true', resetStart));
  assert.ok(resetStart >= 0);
  assert.ok(resetFlow.indexOf('systemctl stop') < resetFlow.indexOf('DROP DATABASE %I'));
  assert.ok(resetFlow.indexOf('stop backend worker') < resetFlow.indexOf('DROP DATABASE %I'));
  assert.ok(resetFlow.indexOf('pg_dump') < resetFlow.indexOf('DROP DATABASE %I'));
  assert.ok(resetFlow.indexOf('require_empty_target_database') > resetFlow.indexOf('npx prisma migrate deploy'));
});

test('signal handlers terminate destructive execution before later commands run', () => {
  for (const [signal, expectedStatus] of [['HUP', 129], ['INT', 130], ['TERM', 143]]) {
    const result = spawnSync('bash', ['-c', [
      "trap 'exit 129' HUP",
      "trap 'exit 130' INT",
      "trap 'exit 143' TERM",
      `kill -${signal} $$`,
      "printf 'destructive_flow_continued\\n'",
    ].join('; ')], { encoding: 'utf8' });
    assert.equal(result.status, expectedStatus, `${signal}: ${result.stderr}`);
    assert.doesNotMatch(result.stdout, /destructive_flow_continued/);
  }
});

test('source dry-run executes the real read-only preflight and emits an attested token', () => {
  const harness = createPreflightHarness();
  try {
    const result = spawnSync('bash', [harness.script, '--capture-source', '--expected-sha', harnessSha], {
      cwd: harness.project, encoding: 'utf8', env: harness.env,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /READ-ONLY PREFLIGHT PASSED: [a-f0-9]{64}/, `${result.stderr}\n${fs.readFileSync(harness.log, 'utf8')}`);
    assert.match(result.stdout, new RegExp(`Approval token: capture-source:${harnessSha}:[a-f0-9]{64}`));
    const calls = fs.readFileSync(harness.log, 'utf8');
    for (const expected of [
      'READ:provider', 'READ:wal:--status', 'READ:storage-config',
      'READ:protected-media', 'READ:identity-schema',
    ]) {
      assert.match(calls, new RegExp(expected));
    }
    assert.doesNotMatch(calls, /MUTATION:/);
  } finally {
    harness.cleanup();
  }
});

test('source preflight neither requires nor references the target secret-encryption key', () => {
  const harness = createPreflightHarness();
  try {
    const environmentPath = path.join(harness.project, '.env');
    const environment = fs.readFileSync(environmentPath, 'utf8')
      .split('\n')
      .filter((line) => !line.startsWith('SECRET_ENCRYPTION_KEY='))
      .join('\n');
    fs.writeFileSync(environmentPath, environment, { mode: 0o600 });

    const result = spawnSync('bash', [
      harness.script, '--capture-source', '--expected-sha', harnessSha,
    ], { cwd: harness.project, encoding: 'utf8', env: harness.env });

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /READ-ONLY PREFLIGHT PASSED/);
    assert.doesNotMatch(result.stdout + result.stderr, /SECRET_ENCRYPTION_KEY/);
    assert.doesNotMatch(fs.readFileSync(harness.log, 'utf8'), /SECRET_ENCRYPTION_KEY|MUTATION:/);
  } finally {
    harness.cleanup();
  }
});

test('source capture still requires its exact backup signing secret', () => {
  const harness = createPreflightHarness();
  try {
    const result = spawnSync('bash', [
      harness.script, '--capture-source', '--expected-sha', harnessSha,
    ], {
      cwd: harness.project,
      encoding: 'utf8',
      env: { ...harness.env, FAKE_SOURCE_SIGNING_SECRET: 'false' },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /source backup signing secret key is unavailable/);
    assert.doesNotMatch(
      fs.existsSync(harness.log) ? fs.readFileSync(harness.log, 'utf8') : '',
      /MUTATION:/,
    );
  } finally {
    harness.cleanup();
  }
});

test('source capture cannot consume the no-real-data waiver and never skips WAL freshness', () => {
  const walFailure = createPreflightHarness();
  try {
    const result = spawnSync('bash', [
      walFailure.script, '--capture-source', '--expected-sha', harnessSha,
    ], {
      cwd: walFailure.project, encoding: 'utf8',
      env: { ...walFailure.env, FAKE_WAL_STATUS_FAIL: 'true' },
    });
    assert.equal(result.status, 97, result.stderr);
    const calls = fs.readFileSync(walFailure.log, 'utf8');
    assert.match(calls, /READ:wal:--status/);
    assert.doesNotMatch(calls, /READ:provider|MUTATION:/);
  } finally {
    walFailure.cleanup();
  }

  const forbiddenApproval = createPreflightHarness();
  try {
    const result = spawnSync('bash', [
      forbiddenApproval.script, '--capture-source', '--expected-sha', harnessSha,
    ], {
      cwd: forbiddenApproval.project, encoding: 'utf8',
      env: { ...forbiddenApproval.env, SERVER_SWITCH_NO_REAL_DATA_APPROVAL: noRealDataApproval },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /cannot be used for source capture/);
    assert.equal(fs.existsSync(forbiddenApproval.log), false);
  } finally {
    forbiddenApproval.cleanup();
  }
});

test('target WAL waiver rejects missing, wrong and persisted duplicate approval', () => {
  for (const mode of ['reset-target', 'restore-target']) {
    for (const [label, approval] of [['missing', undefined], ['wrong', `CONFIRM_NO_REAL_USER_DATA_SKIP_TARGET_WAL:${'f'.repeat(40)}`]]) {
      const harness = createPreflightHarness();
      try {
        const args = [harness.script, `--${mode}`, '--expected-sha', harnessSha];
        if (mode === 'restore-target') args.push('--checkpoint', harness.checkpoint);
        const env = { ...harness.env };
        if (approval !== undefined) env.SERVER_SWITCH_NO_REAL_DATA_APPROVAL = approval;
        const result = spawnSync('bash', args, { cwd: harness.project, encoding: 'utf8', env });
        assert.equal(result.status, 1, `${mode} ${label}: ${result.stderr}`);
        assert.match(result.stderr, /Exact process-only no-real-data approval is required/, `${mode} ${label}`);
        assert.equal(fs.existsSync(harness.log), false, `${mode} ${label}`);
      } finally {
        harness.cleanup();
      }
    }
  }

  const persisted = createPreflightHarness();
  try {
    fs.appendFileSync(path.join(persisted.project, '.env'),
      `SERVER_SWITCH_NO_REAL_DATA_APPROVAL=${noRealDataApproval}\nSERVER_SWITCH_NO_REAL_DATA_APPROVAL=${noRealDataApproval}\n`);
    const result = spawnSync('bash', [
      persisted.script, '--reset-target', '--expected-sha', harnessSha,
    ], { cwd: persisted.project, encoding: 'utf8', env: persisted.targetEnv });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /must be process-only and absent from production \.env/);
    assert.equal(fs.existsSync(persisted.log), false);
  } finally {
    persisted.cleanup();
  }
});

test('exact target waiver skips only WAL status while preserving read-only provider and storage checks', () => {
  const restore = createPreflightHarness();
  try {
    const result = spawnSync('bash', [
      restore.script, '--restore-target', '--expected-sha', harnessSha,
      '--checkpoint', restore.checkpoint,
    ], {
      cwd: restore.project, encoding: 'utf8',
      env: { ...restore.targetEnv, FAKE_WAL_STATUS_FAIL: 'true' },
    });
    assert.equal(result.status, 0, result.stderr);
    const calls = fs.readFileSync(restore.log, 'utf8');
    for (const required of ['READ:gpg', 'READ:provider', 'READ:storage-config', 'READ:protected-media',
      'READ:target-db-empty', 'READ:target-uploads-empty', 'READ:target-redis-empty']) {
      assert.match(calls, new RegExp(required));
    }
    assert.doesNotMatch(calls, /READ:wal|LEAK:no-real-data-approval|MUTATION:/);
  } finally {
    restore.cleanup();
  }

  const reset = createPreflightHarness();
  try {
    fs.rmSync(reset.resetMarker);
    fs.rmSync(reset.resetSnapshot);
    const result = spawnSync('bash', [
      reset.script, '--reset-target', '--expected-sha', harnessSha,
    ], {
      cwd: reset.project, encoding: 'utf8',
      env: { ...reset.targetEnv, FAKE_WAL_STATUS_FAIL: 'true' },
    });
    assert.equal(result.status, 0, result.stderr);
    const calls = fs.readFileSync(reset.log, 'utf8');
    for (const required of ['READ:gpg', 'READ:provider', 'READ:storage-config', 'READ:protected-media',
      'READ:sudo', 'READ:target-uploads-empty', 'READ:target-redis-empty']) {
      assert.match(calls, new RegExp(required));
    }
    assert.doesNotMatch(calls, /READ:wal|LEAK:no-real-data-approval|MUTATION:/);
  } finally {
    reset.cleanup();
  }
});

test('source capture refuses control-plane commissioning before runtime inspection', () => {
  const harness = createPreflightHarness();
  try {
    fs.appendFileSync(
      path.join(harness.project, '.env'),
      'CUTOVER_CONTROL_PLANE_COMMISSIONING=true\n',
    );
    const result = spawnSync('bash', [
      harness.script, '--capture-source', '--expected-sha', harnessSha,
    ], { cwd: harness.project, encoding: 'utf8', env: harness.env });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /CUTOVER_CONTROL_PLANE_COMMISSIONING must be false/);
    assert.equal(fs.existsSync(harness.log) ? fs.readFileSync(harness.log, 'utf8') : '', '');
  } finally {
    harness.cleanup();
  }
});

test('target preflight refuses a missing dedicated secret key before runtime inspection', () => {
  const harness = createPreflightHarness();
  try {
    const environmentPath = path.join(harness.project, '.env');
    const environment = fs.readFileSync(environmentPath, 'utf8')
      .split('\n')
      .filter((line) => !line.startsWith('SECRET_ENCRYPTION_KEY='))
      .join('\n');
    fs.writeFileSync(environmentPath, environment, { mode: 0o600 });

    const result = spawnSync('bash', [
      harness.script, '--restore-target', '--expected-sha', harnessSha,
      '--checkpoint', harness.checkpoint,
    ], { cwd: harness.project, encoding: 'utf8', env: harness.targetEnv });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /SECRET_ENCRYPTION_KEY must be a dedicated 32\+ byte secret/);
    assert.equal(fs.existsSync(harness.log) ? fs.readFileSync(harness.log, 'utf8') : '', '');
  } finally {
    harness.cleanup();
  }
});

test('target restore dry-run requires an absolute checkpoint path', () => {
  const invalid = spawnSync('bash', [script, '--restore-target', '--expected-sha', harnessSha, '--checkpoint', 'relative.json'], {
    cwd: root, encoding: 'utf8', env: process.env,
  });
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /absolute path/);

});

test('target dry-run verifies checkpoint, remote availability, and empty target without mutation', () => {
  const harness = createPreflightHarness();
  try {
    const result = spawnSync('bash', [
      harness.script, '--restore-target', '--expected-sha', harnessSha,
      '--checkpoint', harness.checkpoint,
    ], { cwd: harness.project, encoding: 'utf8', env: harness.targetEnv });
    assert.equal(result.status, 0, result.stderr);
    assert.notEqual(sourceHarnessSha, harnessSha);
    assert.match(result.stdout, new RegExp(`Approval token: restore-target:${harnessSha}:${setId}:[a-f0-9]{64}`), `${result.stderr}\n${fs.readFileSync(harness.log, 'utf8')}`);
    const calls = fs.readFileSync(harness.log, 'utf8');
    for (const expected of [
      'READ:gpg', 'READ:rclone:', 'READ:target-db-empty',
      'READ:target-uploads-empty', 'READ:target-redis-empty',
    ]) assert.match(calls, new RegExp(expected));
    assert.match(calls, /run --rm --no-deps --entrypoint \/bin\/sh backend -ec/);
    assert.doesNotMatch(calls, /exec -T backend \/bin\/sh -ec/);
    assert.doesNotMatch(calls, /MUTATION:/);
  } finally {
    harness.cleanup();
  }
});

test('target accepts the source v2 checkpoint using public backup trust without the source signing secret', () => {
  const harness = createPreflightHarness();
  try {
    const result = spawnSync('bash', [
      harness.script, '--restore-target', '--expected-sha', harnessSha,
      '--checkpoint', harness.checkpoint,
    ], {
      cwd: harness.project,
      encoding: 'utf8',
      env: { ...harness.targetEnv, FAKE_SOURCE_SIGNING_SECRET: 'false' },
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /READ-ONLY PREFLIGHT PASSED/);
    assert.equal(buildCheckpoint().version, 2);
    assert.doesNotMatch(fs.readFileSync(harness.log, 'utf8'), /--list-secret-keys|MUTATION:/);
  } finally {
    harness.cleanup();
  }
});

test('target rejects signer collapse before any mutation', () => {
  const harness = createPreflightHarness();
  try {
    const environmentPath = path.join(harness.project, '.env');
    fs.writeFileSync(
      environmentPath,
      fs.readFileSync(environmentPath, 'utf8').replace(
        `RELEASE_EVIDENCE_SIGNING_FINGERPRINT=${releaseEvidenceFingerprint}`,
        `RELEASE_EVIDENCE_SIGNING_FINGERPRINT=${signerFingerprint}`,
      ),
      { mode: 0o600 },
    );
    const result = spawnSync('bash', [
      harness.script, '--restore-target', '--expected-sha', harnessSha,
      '--checkpoint', harness.checkpoint,
    ], { cwd: harness.project, encoding: 'utf8', env: harness.targetEnv });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /must use distinct signers/);
    assert.doesNotMatch(fs.readFileSync(harness.log, 'utf8'), /MUTATION:/);
  } finally {
    harness.cleanup();
  }
});

test('target rejects a locally substituted manifest against the source v2 checkpoint', () => {
  const harness = createPreflightHarness();
  try {
    const backupRoot = path.join(harness.project, 'backups');
    for (const [fileName, contents] of [
      [`db_${setId}.dump.gpg`, 'database ciphertext\n'],
      [`uploads_${setId}.tar.gz.gpg`, 'uploads ciphertext\n'],
      [`backup_${setId}.manifest.json`, '{"tampered":true}\n'],
      [`backup_${setId}.manifest.json.asc`, 'signature\n'],
    ]) fs.writeFileSync(path.join(backupRoot, fileName), contents, { mode: 0o600 });
    const result = spawnSync('bash', [
      harness.script, '--restore-target', '--expected-sha', harnessSha,
      '--checkpoint', harness.checkpoint,
    ], { cwd: harness.project, encoding: 'utf8', env: harness.targetEnv });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Local restore manifest does not match the source checkpoint/);
    assert.doesNotMatch(fs.readFileSync(harness.log, 'utf8'), /MUTATION:/);
  } finally {
    harness.cleanup();
  }
});

test('target dry-run rejects stale signed source checkpoints before mutation', () => {
  const harness = createPreflightHarness();
  try {
    const stale = buildCheckpoint();
    stale.captured_at = '2020-01-01T00:00:00Z';
    fs.writeFileSync(harness.checkpoint, JSON.stringify(stale), { mode: 0o600 });

    const result = spawnSync('bash', [
      harness.script, '--restore-target', '--expected-sha', harnessSha,
      '--checkpoint', harness.checkpoint,
    ], { cwd: harness.project, encoding: 'utf8', env: harness.targetEnv });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /stale or future-dated/);
    assert.doesNotMatch(
      fs.existsSync(harness.log) ? fs.readFileSync(harness.log, 'utf8') : '',
      /MUTATION:/,
    );
  } finally {
    harness.cleanup();
  }
});

test('target reset dry-run binds the exact occupied target and schedule preflight without mutation', () => {
  const harness = createPreflightHarness();
  try {
    fs.rmSync(harness.resetMarker);
    fs.rmSync(harness.resetSnapshot);
    const result = spawnSync('bash', [
      harness.script, '--reset-target', '--expected-sha', harnessSha,
    ], { cwd: harness.project, encoding: 'utf8', env: harness.targetEnv });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, new RegExp(`Approval token: reset-target:${harnessSha}:[a-f0-9]{64}`));
    const calls = fs.readFileSync(harness.log, 'utf8');
    assert.match(calls, /READ:sudo/);
    assert.match(calls, /READ:systemctl:status neryth-monitor\.timer/);
    assert.match(calls, /READ:target-uploads-empty/);
    assert.match(calls, /READ:target-redis-empty/);
    assert.doesNotMatch(calls, /MUTATION:/);
  } finally {
    harness.cleanup();
  }
});

test('target reset partial failure leaves writers and schedules stopped before database reset', () => {
  const harness = createPreflightHarness();
  try {
    fs.rmSync(harness.resetMarker);
    fs.rmSync(harness.resetSnapshot);
    const dryRun = spawnSync('bash', [
      harness.script, '--reset-target', '--expected-sha', harnessSha,
    ], { cwd: harness.project, encoding: 'utf8', env: harness.targetEnv });
    assert.equal(dryRun.status, 0, dryRun.stderr);
    const approval = dryRun.stdout.match(/Approval token: (reset-target:[^\s]+)/)?.[1];
    assert.ok(approval);
    fs.writeFileSync(harness.log, '');

    const applied = spawnSync('bash', [
      harness.script, '--reset-target', '--expected-sha', harnessSha, '--apply',
    ], {
      cwd: harness.project,
      encoding: 'utf8',
      env: { ...harness.targetEnv, SERVER_SWITCH_DB_TRANSFER_APPROVAL: approval },
    });
    assert.equal(applied.status, 94, `${applied.stdout}\n${applied.stderr}`);
    assert.match(applied.stderr, /Target reset did not complete/);
    const calls = fs.readFileSync(harness.log, 'utf8');
    assert.match(calls, /MUTATION:systemctl-stop/);
    assert.match(calls, /MUTATION:stop/);
    assert.doesNotMatch(calls, /DROP DATABASE|pg_dump/);
  } finally {
    harness.cleanup();
  }
});

test('apply rechecks the attested inputs after approval before the first mutation', () => {
  const harness = createPreflightHarness();
  try {
    const dryRun = spawnSync('bash', [harness.script, '--capture-source', '--expected-sha', harnessSha], {
      cwd: harness.project, encoding: 'utf8', env: harness.env,
    });
    assert.equal(dryRun.status, 0, dryRun.stderr);
    const approval = dryRun.stdout.match(/Approval token: (capture-source:[^\s]+)/)?.[1];
    assert.ok(approval);
    fs.writeFileSync(harness.log, '');

    const applied = spawnSync('bash', [harness.script, '--capture-source', '--expected-sha', harnessSha, '--apply'], {
      cwd: harness.project,
      encoding: 'utf8',
      env: { ...harness.env, SERVER_SWITCH_DB_TRANSFER_APPROVAL: approval },
    });
    assert.notEqual(applied.status, 0);
    const calls = fs.readFileSync(harness.log, 'utf8').trim().split('\n');
    const firstMutation = calls.findIndex((line) => line.startsWith('MUTATION:'));
    assert.ok(firstMutation > 0);
    assert.equal(calls.slice(0, firstMutation).filter((line) => line === 'READ:provider').length, 2);
    assert.equal(calls.slice(0, firstMutation).filter((line) => line === 'READ:protected-media').length, 2);
  } finally {
    harness.cleanup();
  }
});
