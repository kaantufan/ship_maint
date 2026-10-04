const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(__dirname, 'server-switch-db-transfer.sh');
const source = fs.readFileSync(script, 'utf8');
const harnessSha = '1'.repeat(40);
const signerFingerprint = 'A'.repeat(40);
const recipientFingerprint = 'B'.repeat(40);
const setId = 'predeploy_20260805_170000';
const signedAckBinding = {
  version: 1,
  identity: 'neryth-owner-mac-backup',
  namespace: 'neryth-owner-mac-recovery-ack-v1',
};

function writeExecutable(file, value) {
  fs.writeFileSync(file, value, { mode: 0o700 });
}

async function waitForPath(file, timeoutMilliseconds = 5000) {
  const deadline = Date.now() + timeoutMilliseconds;
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${file}`);
}

function collectChild(child) {
  let stdout = '';
  let stderr = '';
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk) => { stdout += chunk; });
  child.stderr?.on('data', (chunk) => { stderr += chunk; });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (status, signal) => resolve({ status, signal, stdout, stderr }));
  });
}

function buildCheckpoint() {
  return {
    version: 3,
    kind: 'server-switch-source-checkpoint',
    release_sha: harnessSha,
    backup_set_id: setId,
    backup_manifest_sha256: 'd'.repeat(64),
    captured_at: '2026-08-05T17:00:00Z',
    write_mode: 'blocked',
    source_lsn: '0/1',
    source_write_counters: { inserted: 0, updated: 0, deleted: 0 },
    counts: {
      companies: 0, users: 0, facilities: 0, work_orders: 0,
      documents: 0, photos: 0, admin_users: 0, migration_rows: 1,
    },
    database_schema_fingerprint: {
      version: 2,
      sha256: 'e'.repeat(64),
      server_version_num: 160012,
      object_counts: {
        extensions: 3,
        enums: 2,
        tables: 0,
        columns: 0,
        sequences: 0,
        indexes: 0,
        constraints: 0,
        routines: 0,
        triggers: 0,
        policies: 0,
        views: 0,
        relation_authorities: 0,
        schemas: 0,
        default_acls: 0,
        roles: 0,
        role_memberships: 0,
      },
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

function createPreflightHarness({
  offsiteMode = 'b2', ownerEvidence = 'valid', statefulCapture = false,
} = {}) {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-server-switch-preflight-'));
  const scripts = path.join(project, 'scripts');
  const bin = path.join(project, 'bin');
  const state = path.join(project, 'state');
  const log = path.join(project, 'calls.log');
  const runtimeState = path.join(project, 'runtime.state');
  const migrationState = path.join(project, 'migration.state');
  const protectedMediaSummary = statefulCapture
    ? '{"mode":"dry-run","companiesScanned":1,"candidates":2,"migrated":0,"alreadyMigrated":0,"sourceDeleted":0,"failures":[]}'
    : '{"mode":"dry-run","companiesScanned":0,"candidates":0,"migrated":0,"alreadyMigrated":0,"sourceDeleted":0,"failures":[]}';
  const stopBehavior = statefulCapture
    ? 'printf \'stopped\\n\' > "$HARNESS_RUNTIME_STATE"'
    : 'exit 92';
  fs.mkdirSync(path.join(scripts, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(project, 'backups'));
  fs.mkdirSync(bin);
  fs.mkdirSync(state, { mode: 0o700 });
  fs.writeFileSync(runtimeState, 'running\n', { mode: 0o600 });
  fs.writeFileSync(migrationState, 'pending\n', { mode: 0o600 });
  fs.writeFileSync(
    path.join(scripts, 'server-switch-db-transfer.sh'),
    statefulCapture ? source.replaceAll('/usr/bin/node', process.execPath) : source,
    { mode: 0o700 },
  );
  fs.copyFileSync(path.join(root, 'scripts', 'lib', 'load-env-file-without-eval.sh'),
    path.join(scripts, 'lib', 'load-env-file-without-eval.sh'));
  if (statefulCapture) {
    fs.writeFileSync(path.join(scripts, 'lib', 'owner-mac-recovery-contract.cjs'), `
const { spawnSync } = require('node:child_process');
if (process.argv[2] === 'verify-inherited-backup-lock') process.exit(0);
if (process.argv[2] !== 'run-with-backup-lock' || process.argv[3] !== 'server-switch-finalize') process.exit(64);
const environment = { ...process.env, NERYTH_SERVER_SWITCH_FINALIZE: 'v1' };
delete environment.DOCKER_HOST;
delete environment.DOCKER_CONTEXT;
delete environment.DOCKER_CONFIG;
const result = spawnSync('/bin/bash', [${JSON.stringify(path.join(scripts, 'server-switch-db-transfer.sh'))}, ...process.argv.slice(4)], {
  env: environment, stdio: 'inherit',
});
process.exit(result.status ?? 1);
`, { mode: 0o600 });
  }
  fs.copyFileSync(path.join(root, 'scripts', 'describe-backup-for-pull.sh'),
    path.join(scripts, 'describe-backup-for-pull.impl.sh'));
  fs.chmodSync(path.join(scripts, 'describe-backup-for-pull.impl.sh'), 0o700);
  writeExecutable(path.join(scripts, 'describe-backup-for-pull.sh'), `#!/bin/sh
printf 'READ:owner-local-verifier\n' >> "$HARNESS_LOG"
exec "$(dirname "$0")/describe-backup-for-pull.impl.sh"
`);
  fs.writeFileSync(path.join(project, 'docker-compose.prod.yml'), 'services: {}\n', { mode: 0o600 });
  fs.writeFileSync(path.join(project, '.env'), [
    'CUTOVER_WRITE_MODE=blocked',
    'CUTOVER_CONTROL_PLANE_COMMISSIONING=false',
    'APP_DB_USER=neryth_app',
    'POSTGRES_USER=postgres',
    'POSTGRES_DB=neryth',
    `BACKUP_SIGNING_FINGERPRINT=${signerFingerprint}`,
    `BACKUP_GPG_RECIPIENT=${recipientFingerprint}`,
    `BACKUP_OFFSITE_MODE=${offsiteMode}`,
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
  if (offsiteMode === 'owner-mac-pull' && ownerEvidence !== 'missing') {
    const dbCipher = path.join(project, 'backups', `db_${setId}.dump.gpg`);
    const uploadsCipher = path.join(project, 'backups', `uploads_${setId}.tar.gz.gpg`);
    const manifest = path.join(project, 'backups', `backup_${setId}.manifest.json`);
    const signature = `${manifest}.asc`;
    fs.writeFileSync(dbCipher, 'database ciphertext\n', { mode: 0o600 });
    fs.writeFileSync(uploadsCipher, 'uploads ciphertext\n', { mode: 0o600 });
    fs.writeFileSync(manifest, '{"version":1}\n', { mode: 0o600 });
    fs.writeFileSync(signature, 'signature\n', { mode: 0o600 });
    const manifestSha = require('node:crypto').createHash('sha256')
      .update(fs.readFileSync(manifest)).digest('hex');
    fs.writeFileSync(path.join(state, 'last-backup.json'), JSON.stringify({
      version: 2,
      set_id: setId,
      kind: 'predeploy',
      source_sha: harnessSha,
      manifest_sha256: manifestSha,
      signing_fingerprint: signerFingerprint,
      offsite_committed: false,
      offsite_provider: ownerEvidence === 'invalid-marker'
        ? 'caller-supplied-provider'
        : 'owner-mac-pull-pending',
    }), { mode: 0o600 });
    if (ownerEvidence === 'unsafe') {
      fs.rmSync(dbCipher);
      fs.symlinkSync('/dev/null', dbCipher);
    }
  }
  fs.writeFileSync(path.join(scripts, 'lib', 'backup-manifest.sh'), `
_backup_manifest_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -- "$1" | awk '{print $1}'
  else
    shasum -a 256 -- "$1" | awk '{print $1}'
  fi
}
_backup_manifest_has_exact_secret_key() { return 0; }
backup_manifest_validate_set_id() { [[ "$1" =~ ^(scheduled|predeploy)_[0-9]{8}_[0-9]{6}$ ]]; }
resolve_backup_encryption_recipient() { printf '%s\\t%s\\n' '${recipientFingerprint}' '${recipientFingerprint}'; }
verify_backup_manifest() { return 0; }
sign_backup_manifest() { printf 'signature\n' > "$2"; chmod 600 "$2"; }
verify_owner_mac_recovery_evidence() { printf 'READ:owner-signed-evidence\n' >> "$HARNESS_LOG"; return 0; }
`, { mode: 0o600 });
  if (statefulCapture) {
    const manifest = path.join(project, 'backups', `backup_${setId}.manifest.json`);
    fs.writeFileSync(manifest, '{"version":1}\n', { mode: 0o600 });
    const manifestSha = require('node:crypto').createHash('sha256')
      .update(fs.readFileSync(manifest)).digest('hex');
    writeExecutable(path.join(scripts, 'backup.sh'), `#!/bin/sh
if [ "\${1:-}" = --verify-provider ]; then
  printf 'READ:provider\n' >> "$HARNESS_LOG"
  exit 0
fi
printf 'MUTATION:backup\n' >> "$HARNESS_LOG"
printf 'database ciphertext\n' > ${JSON.stringify(path.join(project, 'backups', `db_${setId}.dump.gpg`))}
printf 'uploads ciphertext\n' > ${JSON.stringify(path.join(project, 'backups', `uploads_${setId}.tar.gz.gpg`))}
printf 'signature\n' > ${JSON.stringify(`${manifest}.asc`)}
chmod 600 ${JSON.stringify(path.join(project, 'backups', `db_${setId}.dump.gpg`))} \
  ${JSON.stringify(path.join(project, 'backups', `uploads_${setId}.tar.gz.gpg`))} \
  ${JSON.stringify(manifest)} ${JSON.stringify(`${manifest}.asc`)}
printf '%s\n' ${JSON.stringify(JSON.stringify({
    version: 2,
    set_id: setId,
    kind: 'predeploy',
    source_sha: harnessSha,
    manifest_sha256: manifestSha,
    signing_fingerprint: signerFingerprint,
    offsite_committed: true,
    offsite_provider: 'b2',
  }))} > "$NERYTH_STATE_DIR/last-backup.json"
chmod 600 "$NERYTH_STATE_DIR/last-backup.json"
`);
  } else writeExecutable(path.join(scripts, 'backup.sh'), `#!/bin/sh
printf 'READ:provider\\n' >> "$HARNESS_LOG"
[ "\${1:-}" = --verify-provider ] || { printf 'MUTATION:backup\\n' >> "$HARNESS_LOG"; exit 90; }
printf 'provider verified\\n'
`);
  writeExecutable(path.join(scripts, 'wal-archive.sh'), `#!/bin/sh
printf 'READ:wal:%s\\n' "$*" >> "$HARNESS_LOG"
if [ "$*" = "--archive --dry-run" ]; then
  echo 'WAL provider archival is disabled unless BACKUP_OFFSITE_MODE=b2.' >&2
  exit 78
fi
[ "\${1:-}" = --status ] || { printf 'MUTATION:wal\\n' >> "$HARNESS_LOG"; exit ${statefulCapture ? '0' : '91'}; }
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
  *'--verify'*) printf '[GNUPG:] VALIDSIG ${signerFingerprint} 2026-08-05 0 0 0 0 0 0 0\\n' ;;
esac
`);
  writeExecutable(path.join(bin, 'curl'), `#!/bin/sh
printf 'READ:curl:%s\\n' "$*" >> "$HARNESS_LOG"
exit 0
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
runtime_state=$(tr -d '[:space:]' < "$HARNESS_RUNTIME_STATE")
if [ "\${1:-}" = info ]; then
  printf '%s\\n' '{"ID":"daemon-id","Name":"neryth-host","ServerVersion":"29.0.0","OSType":"linux","Architecture":"x86_64","DockerRootDir":"/var/lib/docker","SecurityOptions":["name=seccomp,profile=builtin"]}'
  exit 0
fi
if [ "\${1:-}" = inspect ]; then
  case "$*" in
    *Config.Env*) printf 'CUTOVER_WRITE_MODE=blocked\\nCUTOVER_CONTROL_PLANE_COMMISSIONING=false\\n' ;;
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
  *' exec -T backend node -e '*)
    [ "$runtime_state" = running ] || { printf 'FORBIDDEN:backend-exec-while-stopped\\n' >> "$HARNESS_LOG"; exit 94; }
    printf '503:CUTOVER_WRITES_BLOCKED' ;;
  *' run --rm --no-deps --entrypoint node backend -e '*) printf 'READ:storage-config\\n' >> "$HARNESS_LOG" ;;
  *' run --rm --no-deps backend npm run migrate:protected-media -- --dry-run'*)
    printf 'READ:protected-media\\n' >> "$HARNESS_LOG"
    printf '%s\\n' '${protectedMediaSummary}' ;;
  *' run --rm --no-deps backend npm run migrate:protected-media -- --apply'*)
    printf 'MUTATION:protected-media-apply\\n' >> "$HARNESS_LOG"
    printf 'applied\\n' > "$HARNESS_MIGRATION_STATE" ;;
  *' exec -T db psql '*to_regclass*) printf 'READ:identity-schema\\n' >> "$HARNESS_LOG"; printf 'identity-schema-v2\\n' ;;
  *' exec -T db psql '*neryth-schema-fingerprint-v2*)
    printf 'READ:schema-fingerprint\\n' >> "$HARNESS_LOG"
    printf '%s\\n' '{"contract":"neryth-schema-fingerprint-v2","serverVersionNum":160012,"extensions":[{"name":"pgcrypto","schema":"public","version":"1.3"},{"name":"plpgsql","schema":"pg_catalog","version":"1.0"},{"name":"vector","schema":"public","version":"0.8.1"}],"enums":[{"schema":"public","type":"Example","label":"ONE","sortOrder":1},{"schema":"public","type":"Example","label":"TWO","sortOrder":2}],"tables":[],"columns":[],"sequences":[],"indexes":[],"constraints":[],"routines":[],"triggers":[],"policies":[],"views":[],"relationAuthorities":[],"schemas":[],"defaultAcls":[],"roles":[],"roleMemberships":[]}' ;;
  *' exec -T db psql '*pg_stat_activity*) printf '0\\n' ;;
  *' exec -T db psql '*pg_current_wal_lsn*)
    printf '%s\\n' '{"companies":0,"users":0,"facilities":0,"work_orders":0,"documents":0,"photos":0,"admin_users":0,"migration_rows":1,"tup_inserted":0,"tup_updated":0,"tup_deleted":0,"source_lsn":"0/1"}' ;;
  *' exec -T db psql '*total_users*)
    printf '%s\\n' '{"total_users":0,"total_admin_users":0,"user_access_epochs_below_cutover":0,"admin_access_epochs_below_initial":0,"active_refresh_tokens":0,"revoked_refresh_tokens":0,"active_device_sessions":0,"inactive_device_sessions":0,"active_admin_sessions":0,"revoked_admin_sessions":0}' ;;
  *' exec -T db psql '*' -Atq -F |'*) : ;;
  *' exec -T db psql '*' -Atq')
    printf '%s\\n' '{"users_security_version_bumped":0,"refresh_tokens_revoked":0,"device_sessions_deactivated":0,"admin_users_security_version_bumped":0,"admin_sessions_revoked":0}' ;;
  *' exec -T db psql '*) printf 'READ:target-db-empty\\n' >> "$HARNESS_LOG" ;;
  *' exec -T backend /bin/sh -ec '*) printf 'READ:target-uploads-empty\\n' >> "$HARNESS_LOG" ;;
  *' exec -T redis /bin/sh -ec '*) printf 'READ:target-redis-empty\\n' >> "$HARNESS_LOG"; printf '0\\n' ;;
  *' stop backend worker'*)
    printf 'MUTATION:stop\\n' >> "$HARNESS_LOG"
    ${stopBehavior} ;;
  *' up -d backend worker'*)
    printf 'MUTATION:start-blocked-readers\\n' >> "$HARNESS_LOG"
    printf 'running\\n' > "$HARNESS_RUNTIME_STATE" ;;
  *' up -d '*|*'pg_restore'*|*'migrate deploy'*) printf 'MUTATION:unexpected\\n' >> "$HARNESS_LOG"; exit 93 ;;
esac
`);
  const checkpoint = path.join(state, `server-switch-source-${setId}.json`);
  if (!statefulCapture) {
    fs.writeFileSync(checkpoint, JSON.stringify(buildCheckpoint()), { mode: 0o600 });
    fs.writeFileSync(`${checkpoint}.asc`, 'signature\n', { mode: 0o600 });
  }
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    NERYTH_STATE_DIR: state,
    HARNESS_LOG: log,
    HARNESS_RUNTIME_STATE: runtimeState,
    HARNESS_MIGRATION_STATE: migrationState,
  };
  return {
    project,
    script: path.join(scripts, 'server-switch-db-transfer.sh'),
    checkpoint,
    log,
    env,
    cleanup: () => fs.rmSync(project, { recursive: true, force: true }),
  };
}

function runAcknowledgementWait(markerValue, { commitOnSleep = 0 } = {}) {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-owner-ack-wait-'));
  const state = path.join(project, 'state');
  const backups = path.join(project, 'backups');
  const log = path.join(project, 'wait.log');
  const sleepCommand = path.join(project, 'test-sleep');
  fs.mkdirSync(state, { mode: 0o700 });
  fs.mkdirSync(backups, { mode: 0o700 });
  fs.writeFileSync(path.join(state, 'last-backup.json'), JSON.stringify(markerValue), { mode: 0o600 });
  writeExecutable(sleepCommand, `#!/bin/sh
printf 'SLEEP:%s\n' "$1" >> "$ACK_WAIT_LOG"
sleep_count=$(grep -c '^SLEEP:' "$ACK_WAIT_LOG")
if [ "$ACK_COMMIT_ON_SLEEP" -gt 0 ] && [ "$sleep_count" -eq "$ACK_COMMIT_ON_SLEEP" ]; then
  marker_temp="$ACK_MARKER_PATH.tmp"
  jq '.offsite_committed = true
    | .offsite_provider = "owner-mac-encrypted-pull"
    | .owner_mac_recovery_ack = {version:1,identity:"neryth-owner-mac-backup",namespace:"neryth-owner-mac-recovery-ack-v1"}' \
    "$ACK_MARKER_PATH" > "$marker_temp"
  chmod 600 "$marker_temp"
  mv "$marker_temp" "$ACK_MARKER_PATH"
fi
`);
  const waitFunction = source.match(
    /await_owner_mac_predeploy_acknowledgement\(\) \{[\s\S]*?^\}/m,
  )?.[0]?.replace(
    /\/usr\/bin\/node "\$\{SCRIPT_DIR\}\/lib\/owner-mac-recovery-contract\.cjs" \\\\\n+\s*verify-inherited-backup-lock >\/dev\/null/g,
    'verify_inherited_backup_lock_for_test',
  )?.replace(
    /^[ \t]*\/usr\/bin\/node[^\n]*\n[ \t]*verify-inherited-backup-lock >\/dev\/null$/gm,
    '            verify_inherited_backup_lock_for_test',
  ) ?? '';
  const harnessScript = path.join(project, 'run-wait.sh');
  writeExecutable(harnessScript, `#!/bin/bash
set -euo pipefail
STATE_DIR="$ACK_STATE_DIR"
PROJECT_DIR="$ACK_PROJECT_DIR"
EXPECTED_SHA="$ACK_EXPECTED_SHA"
FINAL_BACKUP_SET_ID="$ACK_SET_ID"
FINAL_BACKUP_MANIFEST_SHA256="$ACK_MANIFEST_SHA"
OWNER_MAC_ACK_SLEEP_COMMAND="$ACK_SLEEP_COMMAND"
require_owner_file() { [ -f "$1" ] && [ ! -L "$1" ]; }
verify_inherited_backup_lock_for_test() { printf 'LOCK\n' >> "$ACK_WAIT_LOG"; }
verify_owner_mac_final_backup_evidence() { printf 'VERIFY\n' >> "$ACK_WAIT_LOG"; }
${waitFunction}
await_owner_mac_predeploy_acknowledgement
`);
  const result = spawnSync('bash', [harnessScript], {
    cwd: project,
    encoding: 'utf8',
    env: {
      ...process.env,
      ACK_STATE_DIR: state,
      ACK_PROJECT_DIR: project,
      ACK_EXPECTED_SHA: harnessSha,
      ACK_SET_ID: setId,
      ACK_MANIFEST_SHA: 'd'.repeat(64),
      ACK_SLEEP_COMMAND: sleepCommand,
      ACK_WAIT_LOG: log,
      ACK_COMMIT_ON_SLEEP: String(commitOnSleep),
      ACK_MARKER_PATH: path.join(state, 'last-backup.json'),
    },
  });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];
  fs.rmSync(project, { recursive: true, force: true });
  return { result, calls };
}

test('database transfer contract freezes source and binds restore to signed exact-SHA evidence', () => {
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
    'for required in curl docker flock git gpg jq tar',
    'neryth-schema-fingerprint-v2',
    'database_schema_fingerprint',
    'Restored database schema fingerprint does not match',
  ]) assert.match(source, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(source, /set-cutover-write-mode\.sh[\s\S]*--mode enabled/);
  assert.doesNotMatch(source, /redis-cli -a/);
  assert.match(source, /REDISCLI_AUTH="\$REDIS_PASSWORD" redis-cli/);
  assert.match(source, /NERYTH_DOCKER_HOST='unix:\/\/\/var\/run\/docker\.sock'/);
  assert.match(source, /query_docker_authority/);
  for (const catalog of [
    'routine_rows', 'trigger_rows', 'policy_rows', 'view_rows',
    'relation_authority_rows', 'schema_rows', 'default_acl_rows', 'role_rows',
    'role_membership_rows',
  ]) assert.match(source, new RegExp(catalog));
  assert.doesNotMatch(source, /cloudflare|purge_cache|DNS_API_TOKEN/i);
  assert.match(source, /command -v sha256sum[\s\S]*command -v shasum/);
  assert.doesNotMatch(source, /for required in[^\n]*sha256sum/);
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
    /\{version:3,kind:"server-switch-source-checkpoint"[\s\S]*?identity_invalidation:\$identityProof\}/,
  )?.[0] ?? '';
  assert.ok(checkpointPayload);
  assert.doesNotMatch(checkpointPayload, /token|secret|password|email|ipAddress|userAgent/i);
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

test('hostile inherited Bash tracing cannot expose production environment values', () => {
  const harness = createPreflightHarness();
  const secret = 'neryth-do-not-trace-this-production-secret';
  try {
    fs.appendFileSync(path.join(harness.project, '.env'), `NERYTH_TEST_SECRET=${secret}\n`);
    const result = spawnSync('/bin/bash', [
      harness.script, '--capture-source', '--expected-sha', harnessSha,
    ], {
      cwd: harness.project,
      encoding: 'utf8',
      env: {
        ...harness.env,
        PS4: 'NERYTH_HOSTILE_XTRACE:',
        SHELLOPTS: 'braceexpand:hashall:interactive-comments:xtrace',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, new RegExp(secret));
    assert.ok(source.indexOf('set +x +v') < source.indexOf('load_owner_environment()'));
  } finally {
    harness.cleanup();
  }
});

test('owner-Mac source capture binds a fixed 15-minute acknowledgement wait to the exact new set', () => {
  assert.match(source, /^OWNER_MAC_ACK_SLEEP_COMMAND=\/bin\/sleep$/m);
  const waitFunction = source.match(
    /await_owner_mac_predeploy_acknowledgement\(\) \{[\s\S]*?^\}/m,
  )?.[0] ?? '';
  assert.match(waitFunction, /attempt <= 180/);
  assert.match(waitFunction, /"\$OWNER_MAC_ACK_SLEEP_COMMAND" 5/);
  assert.match(waitFunction, /FINAL_BACKUP_SET_ID/);
  assert.match(waitFunction, /FINAL_BACKUP_MANIFEST_SHA256/);
  assert.doesNotMatch(waitFunction, /verify-inherited-backup-lock/);
  assert.match(waitFunction, /verify_owner_mac_final_backup_evidence/);
  assert.doesNotMatch(waitFunction, /\bsleep 5\b/);
  const verifierFunction = source.match(
    /verify_owner_mac_final_backup_evidence\(\) \{[\s\S]*?^\}/m,
  )?.[0] ?? '';
  assert.match(verifierFunction, /describe-backup-for-pull\.sh/);

  const captureFlow = source.slice(source.indexOf(
    'if [ "$MODE" = capture-source ]; then\n    # The old origin must remain',
  ));
  assert.ok(
    captureFlow.indexOf('await_owner_mac_predeploy_acknowledgement')
      < captureFlow.indexOf('run-with-backup-lock server-switch-finalize'),
  );
  assert.doesNotMatch(
    captureFlow.slice(0, captureFlow.indexOf('await_owner_mac_predeploy_acknowledgement')),
    /run-with-backup-lock server-switch-finalize/,
  );
  const finalizer = source.match(
    /finalize_source_capture_under_shared_lock\(\) \{[\s\S]*?^\}/m,
  )?.[0] ?? '';
  assert.ok(
    finalizer.indexOf('verify_owner_mac_final_backup_evidence')
      < finalizer.indexOf('verify-inherited-backup-lock'),
  );
  assert.ok(
    finalizer.indexOf('verify-inherited-backup-lock')
      < finalizer.indexOf('server-switch-source-${set_id}.json'),
  );
});

test('owner-Mac acknowledgement wait uses the injected test sleep and fails closed on timeout or replacement', () => {
  const pendingMarker = {
    version: 2,
    set_id: setId,
    kind: 'predeploy',
    source_sha: harnessSha,
    manifest_sha256: 'd'.repeat(64),
    offsite_committed: false,
    offsite_provider: 'owner-mac-pull-pending',
  };
  const timeout = runAcknowledgementWait(pendingMarker);
  assert.notEqual(timeout.result.status, 0);
  assert.match(timeout.result.stderr, /Timed out/);
  assert.equal(timeout.calls.length, 180);
  assert.ok(timeout.calls.every((call) => call === 'SLEEP:5'));

  const replaced = runAcknowledgementWait({ ...pendingMarker, set_id: 'predeploy_20260805_170001' });
  assert.notEqual(replaced.result.status, 0);
  assert.match(replaced.result.stderr, /malformed or replaced/);
  assert.deepEqual(replaced.calls, []);

  const unsignedCommitted = runAcknowledgementWait({
    ...pendingMarker,
    offsite_committed: true,
    offsite_provider: 'owner-mac-encrypted-pull',
  });
  assert.notEqual(unsignedCommitted.result.status, 0);
  assert.match(unsignedCommitted.result.stderr, /malformed or replaced/);
  assert.deepEqual(unsignedCommitted.calls, []);

  const committed = runAcknowledgementWait({
    ...pendingMarker,
    offsite_committed: true,
    offsite_provider: 'owner-mac-encrypted-pull',
    owner_mac_recovery_ack: signedAckBinding,
  });
  assert.equal(committed.result.status, 0, committed.result.stderr);
  assert.deepEqual(committed.calls, ['VERIFY']);

  const finalSleepCommit = runAcknowledgementWait(pendingMarker, { commitOnSleep: 180 });
  assert.equal(finalSleepCommit.result.status, 0, finalSleepCommit.result.stderr);
  assert.equal(finalSleepCommit.calls.filter((call) => call === 'SLEEP:5').length, 180);
  assert.deepEqual(finalSleepCommit.calls.slice(-1), ['VERIFY']);
});

test('source acknowledgement wait releases the shared kernel lock for a separate ack process and reacquires it to finalize', async (t) => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-switch-lock-handoff-'));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const state = path.join(project, 'state');
  const marker = path.join(state, 'last-backup.json');
  const log = path.join(project, 'events.log');
  const ready = path.join(project, 'waiting.ready');
  const lock = path.join(project, 'backup.lock');
  const sleepCommand = path.join(project, 'test-sleep');
  const captureScript = path.join(project, 'capture.sh');
  const locker = path.join(project, 'locker.py');
  fs.mkdirSync(state, { mode: 0o700 });
  fs.writeFileSync(lock, '', { mode: 0o600 });
  fs.writeFileSync(marker, JSON.stringify({
    version: 2,
    set_id: setId,
    kind: 'predeploy',
    source_sha: harnessSha,
    manifest_sha256: 'd'.repeat(64),
    offsite_committed: false,
    offsite_provider: 'owner-mac-pull-pending',
  }), { mode: 0o600 });
  fs.writeFileSync(locker, `import fcntl
import json
import os
import sys

lock_path, marker_path, log_path, action = sys.argv[1:]
fd = os.open(lock_path, os.O_RDONLY | os.O_NOFOLLOW)
try:
    fcntl.flock(fd, fcntl.LOCK_EX)
    with open(log_path, "a", encoding="utf-8") as stream:
        stream.write(action + "\\n")
        stream.flush()
        os.fsync(stream.fileno())
    if action == "ACK-LOCK":
        with open(marker_path, "r", encoding="utf-8") as stream:
            value = json.load(stream)
        value["offsite_committed"] = True
        value["offsite_provider"] = "owner-mac-encrypted-pull"
        value["owner_mac_recovery_ack"] = {
            "version": 1,
            "identity": "neryth-owner-mac-backup",
            "namespace": "neryth-owner-mac-recovery-ack-v1",
        }
        pending = marker_path + ".ack-pending"
        out = os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        try:
            os.write(out, json.dumps(value, separators=(",", ":"), sort_keys=True).encode("utf-8"))
            os.fsync(out)
        finally:
            os.close(out)
        os.replace(pending, marker_path)
        directory = os.open(os.path.dirname(marker_path), os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
finally:
    os.close(fd)
`, { mode: 0o600 });
  writeExecutable(sleepCommand, `#!/bin/sh
if [ ! -e "$LOCK_HANDOFF_READY" ]; then
  printf 'WAITING\n' >> "$LOCK_HANDOFF_LOG"
  : > "$LOCK_HANDOFF_READY"
  attempt=0
  while [ "$attempt" -lt 500 ]; do
    /usr/bin/grep -q '"offsite_committed":true' "$LOCK_HANDOFF_MARKER" && exit 0
    attempt=$((attempt + 1))
    /bin/sleep 0.01
  done
  exit 99
fi
/bin/sleep 0.01
`);
  const waitFunction = source.match(
    /await_owner_mac_predeploy_acknowledgement\(\) \{[\s\S]*?^\}/m,
  )?.[0] ?? '';
  writeExecutable(captureScript, `#!/bin/bash
set -euo pipefail
"$LOCK_HANDOFF_PYTHON" -I -S "$LOCK_HANDOFF_LOCKER" "$LOCK_HANDOFF_LOCK" \
  "$LOCK_HANDOFF_MARKER" "$LOCK_HANDOFF_LOG" BACKUP-LOCK
STATE_DIR="$LOCK_HANDOFF_STATE"
PROJECT_DIR="$LOCK_HANDOFF_PROJECT"
EXPECTED_SHA="$LOCK_HANDOFF_SHA"
FINAL_BACKUP_SET_ID="$LOCK_HANDOFF_SET_ID"
FINAL_BACKUP_MANIFEST_SHA256="$LOCK_HANDOFF_MANIFEST_SHA"
OWNER_MAC_ACK_SLEEP_COMMAND="$LOCK_HANDOFF_SLEEP"
require_owner_file() { [ -f "$1" ] && [ ! -L "$1" ]; }
verify_owner_mac_final_backup_evidence() { printf 'VERIFY\n' >> "$LOCK_HANDOFF_LOG"; }
${waitFunction}
await_owner_mac_predeploy_acknowledgement
printf 'WAIT-DONE\n' >> "$LOCK_HANDOFF_LOG"
"$LOCK_HANDOFF_PYTHON" -I -S "$LOCK_HANDOFF_LOCKER" "$LOCK_HANDOFF_LOCK" \
  "$LOCK_HANDOFF_MARKER" "$LOCK_HANDOFF_LOG" FINALIZE-LOCK
`);
  const fixedEnvironment = {
    ...process.env,
    DEVELOPER_DIR: '/Library/Developer/CommandLineTools',
    LOCK_HANDOFF_PYTHON: '/usr/bin/python3',
    LOCK_HANDOFF_LOCKER: locker,
    LOCK_HANDOFF_LOCK: lock,
    LOCK_HANDOFF_MARKER: marker,
    LOCK_HANDOFF_LOG: log,
    LOCK_HANDOFF_READY: ready,
    LOCK_HANDOFF_STATE: state,
    LOCK_HANDOFF_PROJECT: project,
    LOCK_HANDOFF_SHA: harnessSha,
    LOCK_HANDOFF_SET_ID: setId,
    LOCK_HANDOFF_MANIFEST_SHA: 'd'.repeat(64),
    LOCK_HANDOFF_SLEEP: sleepCommand,
  };
  const capture = spawn('/bin/bash', [captureScript], {
    cwd: project, env: fixedEnvironment, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const captureResultPromise = collectChild(capture);
  await waitForPath(ready);
  const ack = spawnSync('/usr/bin/python3', [
    '-I', '-S', locker, lock, marker, log, 'ACK-LOCK',
  ], { cwd: project, encoding: 'utf8', env: fixedEnvironment, timeout: 5000 });
  assert.equal(ack.status, 0, ack.stderr);
  const captureResult = await captureResultPromise;
  assert.equal(captureResult.status, 0, captureResult.stderr);
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), [
    'BACKUP-LOCK', 'WAITING', 'ACK-LOCK', 'VERIFY', 'WAIT-DONE', 'FINALIZE-LOCK',
  ]);
  assert.equal(JSON.parse(fs.readFileSync(marker, 'utf8')).offsite_committed, true);
});

test('source dry-run in B2 mode preserves the provider preflight without owner-Mac verification', () => {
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
      'READ:protected-media', 'READ:identity-schema', 'READ:schema-fingerprint',
    ]) {
      assert.match(calls, new RegExp(expected));
    }
    assert.doesNotMatch(calls, /MUTATION:/);
    assert.doesNotMatch(calls, /owner-local-verifier/);
  } finally {
    harness.cleanup();
  }
});

test('source dry-run verifies the owner-Mac set then blocks before freeze without a truthful WAL commit path', () => {
  const harness = createPreflightHarness({ offsiteMode: 'owner-mac-pull' });
  try {
    const result = spawnSync('bash', [harness.script, '--capture-source', '--expected-sha', harnessSha], {
      cwd: harness.project, encoding: 'utf8', env: harness.env,
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /NEEDS_CONTEXT/);
    assert.match(result.stderr, /truthful owner-Mac WAL commit path is unavailable/);
    assert.doesNotMatch(result.stdout, /Approval token:/);
    const calls = fs.readFileSync(harness.log, 'utf8');
    assert.match(calls, /READ:owner-local-verifier/);
    assert.match(calls, /READ:wal:--archive --dry-run/);
    assert.doesNotMatch(calls, /READ:provider|READ:rclone:/);
    assert.doesNotMatch(calls, /MUTATION:/);
  } finally {
    harness.cleanup();
  }
});

for (const ownerEvidence of ['missing', 'unsafe', 'invalid-marker']) {
  test(`source dry-run in owner-Mac mode rejects ${ownerEvidence} local evidence`, () => {
    const harness = createPreflightHarness({ offsiteMode: 'owner-mac-pull', ownerEvidence });
    try {
      const result = spawnSync('bash', [harness.script, '--capture-source', '--expected-sha', harnessSha], {
        cwd: harness.project, encoding: 'utf8', env: harness.env,
      });
      assert.notEqual(result.status, 0);
      const calls = fs.existsSync(harness.log) ? fs.readFileSync(harness.log, 'utf8') : '';
      assert.match(calls, /READ:owner-local-verifier/);
      assert.doesNotMatch(calls, /READ:provider|READ:rclone:|MUTATION:/);
    } finally {
      harness.cleanup();
    }
  });
}

for (const offsiteMode of ['local-only', 'unexpected-provider']) {
  test(`source dry-run fails closed for ${offsiteMode} backup mode`, () => {
    const harness = createPreflightHarness({ offsiteMode });
    try {
      const result = spawnSync('bash', [harness.script, '--capture-source', '--expected-sha', harnessSha], {
        cwd: harness.project, encoding: 'utf8', env: harness.env,
      });
      assert.notEqual(result.status, 0);
      const calls = fs.existsSync(harness.log) ? fs.readFileSync(harness.log, 'utf8') : '';
      assert.doesNotMatch(calls, /READ:owner-local-verifier|MUTATION:/);
    } finally {
      harness.cleanup();
    }
  });
}

test('source capture refuses control-plane commissioning before runtime inspection', () => {
  const harness = createPreflightHarness();
  try {
    const envFile = path.join(harness.project, '.env');
    fs.writeFileSync(envFile, fs.readFileSync(envFile, 'utf8').replace(
      'CUTOVER_CONTROL_PLANE_COMMISSIONING=false',
      'CUTOVER_CONTROL_PLANE_COMMISSIONING=true',
    ), { mode: 0o600 });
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
    ], { cwd: harness.project, encoding: 'utf8', env: harness.env });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`Approval token: restore-target:${harnessSha}:${setId}:[a-f0-9]{64}`), `${result.stderr}\n${fs.readFileSync(harness.log, 'utf8')}`);
    const calls = fs.readFileSync(harness.log, 'utf8');
    for (const expected of [
      'READ:gpg', 'READ:rclone:', 'READ:target-db-empty',
      'READ:target-uploads-empty', 'READ:target-redis-empty',
    ]) assert.match(calls, new RegExp(expected));
    assert.doesNotMatch(calls, /MUTATION:/);
  } finally {
    harness.cleanup();
  }
});

test('target dry-run in owner-Mac mode requires the exact local restore set without B2 or rclone', () => {
  const harness = createPreflightHarness({ offsiteMode: 'owner-mac-pull' });
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(harness.project, 'state', 'last-backup.json')));
    const checkpoint = buildCheckpoint();
    checkpoint.backup_manifest_sha256 = marker.manifest_sha256;
    fs.writeFileSync(harness.checkpoint, JSON.stringify(checkpoint), { mode: 0o600 });
    const result = spawnSync('bash', [
      harness.script, '--restore-target', '--expected-sha', harnessSha,
      '--checkpoint', harness.checkpoint,
    ], { cwd: harness.project, encoding: 'utf8', env: harness.env });
    assert.equal(result.status, 0, result.stderr);
    const calls = fs.readFileSync(harness.log, 'utf8');
    assert.doesNotMatch(calls, /READ:provider|READ:rclone:/);
    assert.match(calls, /READ:target-db-empty/);
    assert.doesNotMatch(calls, /MUTATION:/);
  } finally {
    harness.cleanup();
  }
});

test('target dry-run in owner-Mac mode fails closed when the local restore set is absent', () => {
  const harness = createPreflightHarness({ offsiteMode: 'owner-mac-pull', ownerEvidence: 'missing' });
  try {
    const result = spawnSync('bash', [
      harness.script, '--restore-target', '--expected-sha', harnessSha,
      '--checkpoint', harness.checkpoint,
    ], { cwd: harness.project, encoding: 'utf8', env: harness.env });
    assert.notEqual(result.status, 0);
    const calls = fs.existsSync(harness.log) ? fs.readFileSync(harness.log, 'utf8') : '';
    assert.doesNotMatch(calls, /READ:provider|READ:rclone:|MUTATION:/);
  } finally {
    harness.cleanup();
  }
});

test('owner-Mac target apply revalidates the exact local set after approval and before stopping writers', () => {
  const harness = createPreflightHarness({ offsiteMode: 'owner-mac-pull' });
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(harness.project, 'state', 'last-backup.json')));
    const checkpoint = buildCheckpoint();
    checkpoint.backup_manifest_sha256 = marker.manifest_sha256;
    fs.writeFileSync(harness.checkpoint, JSON.stringify(checkpoint), { mode: 0o600 });
    const dryRun = spawnSync('bash', [
      harness.script, '--restore-target', '--expected-sha', harnessSha,
      '--checkpoint', harness.checkpoint,
    ], { cwd: harness.project, encoding: 'utf8', env: harness.env });
    assert.equal(dryRun.status, 0, dryRun.stderr);
    const approval = dryRun.stdout.match(/Approval token: (restore-target:[^\s]+)/)?.[1];
    assert.ok(approval);

    const scriptSource = fs.readFileSync(harness.script, 'utf8');
    const applyBoundary = 'if [ "$MODE" = capture-source ]; then\n    # The old origin must remain';
    assert.ok(scriptSource.includes(applyBoundary));
    const exactArtifacts = [
      `db_${setId}.dump.gpg`,
      `uploads_${setId}.tar.gz.gpg`,
      `backup_${setId}.manifest.json`,
      `backup_${setId}.manifest.json.asc`,
    ].map((name) => path.join(harness.project, 'backups', name));
    const removal = `if [ "$MODE" = restore-target ]; then\n${exactArtifacts
      .map((artifact) => `    rm -f -- ${JSON.stringify(artifact)}`)
      .join('\n')}\nfi\n\n`;
    fs.writeFileSync(harness.script, scriptSource.replace(
      applyBoundary,
      `${removal}${applyBoundary}`,
    ), { mode: 0o700 });
    fs.writeFileSync(harness.log, '');

    const applied = spawnSync('bash', [
      harness.script, '--restore-target', '--expected-sha', harnessSha,
      '--checkpoint', harness.checkpoint, '--apply',
    ], {
      cwd: harness.project,
      encoding: 'utf8',
      env: { ...harness.env, SERVER_SWITCH_DB_TRANSFER_APPROVAL: approval },
    });
    assert.notEqual(applied.status, 0);
    assert.match(applied.stderr, /exact local restore set/i);
    const calls = fs.readFileSync(harness.log, 'utf8');
    assert.doesNotMatch(calls, /MUTATION:|READ:provider|READ:rclone:/);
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
    assert.ok(firstMutation > 0, `${applied.stderr}\n${calls.join('\n')}`);
    assert.equal(calls.slice(0, firstMutation).filter((line) => line === 'READ:provider').length, 2);
    assert.equal(calls.slice(0, firstMutation).filter((line) => line === 'READ:protected-media').length, 2);
    assert.equal(calls.slice(0, firstMutation).filter((line) => line === 'READ:schema-fingerprint').length, 2);
  } finally {
    harness.cleanup();
  }
});

test('locked finalizer preserves the pre-migration approval after stopping writers and nonzero protected-media work', () => {
  const harness = createPreflightHarness({ statefulCapture: true });
  try {
    const dryRun = spawnSync('/bin/bash', [
      harness.script, '--capture-source', '--expected-sha', harnessSha,
    ], { cwd: harness.project, encoding: 'utf8', env: harness.env, timeout: 10000 });
    assert.equal(dryRun.status, 0, dryRun.stderr);
    const approval = dryRun.stdout.match(/Approval token: (capture-source:[^\s]+)/)?.[1];
    assert.ok(approval);
    fs.writeFileSync(harness.log, '');

    const applied = spawnSync('/bin/bash', [
      harness.script, '--capture-source', '--expected-sha', harnessSha, '--apply',
    ], {
      cwd: harness.project,
      encoding: 'utf8',
      timeout: 15000,
      env: { ...harness.env, SERVER_SWITCH_DB_TRANSFER_APPROVAL: approval },
    });
    assert.equal(applied.status, 0, applied.stderr);
    assert.match(applied.stdout, /Signed source checkpoint committed/);
    const calls = fs.readFileSync(harness.log, 'utf8').trim().split('\n');
    const stop = calls.indexOf('MUTATION:stop');
    const migration = calls.indexOf('MUTATION:protected-media-apply');
    const backup = calls.indexOf('MUTATION:backup');
    const start = calls.indexOf('MUTATION:start-blocked-readers');
    assert.ok(stop >= 0 && stop < migration && migration < backup && backup < start, calls.join('\n'));
    const protectedMediaReads = calls
      .map((call, index) => ({ call, index }))
      .filter(({ call }) => call === 'READ:protected-media');
    assert.equal(protectedMediaReads.length, 3, calls.join('\n'));
    assert.ok(protectedMediaReads.at(-1).index > stop && protectedMediaReads.at(-1).index < migration);
    assert.equal(calls.some((call) => call === 'FORBIDDEN:backend-exec-while-stopped'), false);
    assert.equal(fs.readFileSync(path.join(harness.project, 'migration.state'), 'utf8').trim(), 'applied');
    assert.equal(fs.readFileSync(path.join(harness.project, 'runtime.state'), 'utf8').trim(), 'running');
    const checkpoint = path.join(harness.project, 'state', `server-switch-source-${setId}.json`);
    assert.equal(fs.existsSync(checkpoint), true);
    assert.equal(fs.existsSync(`${checkpoint}.asc`), true);
  } finally {
    harness.cleanup();
  }
});
