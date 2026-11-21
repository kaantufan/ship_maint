#!/usr/bin/env node

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(__dirname, 'upgrade-postgres-major.sh'), 'utf8');
const compose = fs.readFileSync(path.join(root, 'docker-compose.prod.yml'), 'utf8');

test('major upgrade uses target-SHA volumes and never deletes any volume', () => {
  assert.match(source, /EXPECTED_DATA_VOLUME=.*pgdata_pg16_/);
  assert.match(source, /EXPECTED_WAL_VOLUME=.*postgres_wal_archive_pg16_/);
  assert.match(source, /sourceVolumesPreserved:true/);
  assert.doesNotMatch(source, /docker volume (?:rm|prune)/);
  assert.match(compose, /POSTGRES_DATA_VOLUME:-neryth_pgdata/);
  assert.match(compose, /POSTGRES_WAL_ARCHIVE_VOLUME:-neryth_postgres_wal_archive/);
});

test('upgrade is exact-SHA, clean-tree, write-blocked and owner-Mac-backup gated', () => {
  for (const expected of [
    'A full 40-character --expected-sha is required',
    'git status --porcelain --untracked-files=all',
    'git merge-base --is-ancestor',
    'CUTOVER_WRITE_MODE',
    'CUTOVER_CONTROL_PLANE_COMMISSIONING',
    'owner-mac-encrypted-pull',
    'older than 30 minutes',
    'ACTION_TIME_APPROVAL',
    'Upgrade inputs changed after approval',
  ]) assert.match(source, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('restore is fail-closed and fingerprints every table, sequence and extension', () => {
  assert.match(source, /pg_dump --format=custom --compress=9 --no-owner --no-privileges/);
  assert.match(source, /pg_restore[\s\S]*--clean --if-exists --exit-on-error --no-owner --no-privileges/);
  assert.match(source, /SELECT to_jsonb\(row_value\)::text/);
  assert.match(source, /ORDER BY to_jsonb\(row_value\)::text/);
  assert.match(source, /pg_sequences/);
  assert.match(source, /pg_extension/);
  assert.match(source, /ALTER EXTENSION vector UPDATE/);
  assert.match(source, /extension\|vector\|0\.8\.1/);
  assert.match(source, /Restored table\/sequence\/extension fingerprint differs/);
  const fingerprintBody = source.slice(
    source.indexOf('capture_database_fingerprint()'),
    source.indexOf('\nvalidate_recent_backup()', source.indexOf('capture_database_fingerprint()')),
  );
  assert.doesNotMatch(
    fingerprintBody,
    /^\s*docker exec -i/m,
    'fingerprint reads must not consume the process-substitution table list through stdin',
  );
  assert.match(fingerprintBody, /tables="\$\(docker exec[\s\S]*PostgreSQL returned an empty table inventory/);
  assert.doesNotMatch(fingerprintBody, /done < <\(/, 'table inventory failures must propagate before iteration');
});

test('old application role password hash is transferred without plaintext logging', () => {
  assert.match(source, /FROM pg_authid/);
  assert.match(source, /rolpassword IS NOT NULL/);
  assert.match(source, /Old write-blocked backend did not become healthy against restored PG16/);
  assert.match(source, /chmod 600/);
  assert.doesNotMatch(source, /echo .*APP_DB_PASSWORD|printf .*APP_DB_PASSWORD/);
  assert.doesNotMatch(source, /-e APP_DB_PASSWORD/);
});

test('failure and explicit rollback restore the old database without deleting evidence', () => {
  assert.match(source, /git show "\$\{SOURCE_SHA\}:docker-compose\.prod\.yml"/);
  assert.match(source, /rollback_upgrade/);
  assert.match(source, /--project-name "\$COMPOSE_PROJECT_NAME"/);
  assert.match(source, /up -d db/);
  assert.match(source, /docker start "\$SOURCE_BACKEND_CONTAINER"/);
  assert.match(source, /SOURCE_WORKER_WAS_RUNNING/);
  assert.match(source, /postgres-major-rollback:/);
  assert.match(source, /Rollback inputs changed after approval/);
  assert.match(source, /The canonical PG15 rollback volumes are missing/);
  assert.match(source, /The current database container is outside the exact PG15\/PG16 transition/);
  assert.match(source, /PostgreSQL rollback did not restore the exact healthy PG15 runtime/);
  assert.match(source, /materialize_rollback_compose/);
  assert.match(source, /trap cleanup_on_error EXIT/);
});

test('artifacts are owner-only, fsynced and journaled across each mutation phase', () => {
  assert.match(source, /umask 077/);
  assert.match(source, /fsync_path/);
  for (const phase of ['preparing-source-artifacts', 'source-artifacts-committed', 'source-frozen', 'target-volumes-created', 'target-initialized', 'ready-for-application-deploy']) {
    assert.match(source, new RegExp(`write_journal ${phase}`));
  }
  assert.match(source, /LOCK_PATH="\$\{STATE_DIR\}\/postgres-major-upgrade\.lock"/);
  assert.match(source, /require_owner_directory "\$STATE_DIR"/);
  assert.match(source, /require_owner_file "\$LOCK_PATH"/);
  assert.doesNotMatch(source, /LOCK_PATH="\/tmp\//);
});

test('hostile ambient Docker and volume routing is refused', () => {
  for (const name of ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'COMPOSE_PROJECT_NAME', 'POSTGRES_DATA_VOLUME', 'POSTGRES_WAL_ARCHIVE_VOLUME']) {
    assert.match(source, new RegExp(name));
  }
  assert.match(source, /Refusing inherited Docker\/Compose routing variable/);
});

test('major upgrade rejects unsigned and forged owner-Mac evidence', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-upgrade-owner-ack-'));
  const state = path.join(fixture, 'state');
  const backups = path.join(fixture, 'backups');
  const calls = path.join(fixture, 'calls');
  const sourceSha = '5'.repeat(40);
  const setId = 'predeploy_20260820_230000';
  const manifest = path.join(backups, `backup_${setId}.manifest.json`);
  const marker = path.join(state, 'last-backup.json');
  const functionSource = source.match(/validate_recent_backup\(\) \{[\s\S]*?^\}/m)?.[0] ?? '';
  try {
    fs.mkdirSync(state, { mode: 0o700 });
    fs.mkdirSync(backups, { mode: 0o700 });
    fs.writeFileSync(manifest, '{"fixture":true}\n', { mode: 0o600 });
    const manifestSha = require('node:crypto').createHash('sha256')
      .update(fs.readFileSync(manifest)).digest('hex');
    const harness = path.join(fixture, 'run.sh');
    fs.writeFileSync(harness, `#!/bin/bash
set -euo pipefail
STATE_DIR="$HARNESS_STATE"
PROJECT_DIR="$HARNESS_PROJECT"
SOURCE_SHA="$HARNESS_SHA"
require_owner_file() { [ -f "$1" ] && [ ! -L "$1" ]; }
sha256_file() { /usr/bin/shasum -a 256 "$1" | /usr/bin/awk '{print $1}'; }
verify_owner_mac_recovery_evidence() { printf 'VERIFY:%s\n' "$1" >> "$HARNESS_CALLS"; [ "$HARNESS_VERIFY" = pass ]; }
${functionSource}
validate_recent_backup
`, { mode: 0o700 });
    const base = {
      version: 2, set_id: setId, kind: 'predeploy', source_sha: sourceSha,
      completed_epoch: Math.floor(Date.now() / 1000), manifest_sha256: manifestSha,
      offsite_committed: true, offsite_provider: 'owner-mac-encrypted-pull',
    };
    const invoke = (value, verifier = 'pass') => {
      fs.writeFileSync(marker, JSON.stringify(value), { mode: 0o600 });
      fs.rmSync(calls, { force: true });
      const result = spawnSync('bash', [harness], { encoding: 'utf8', env: {
        ...process.env, HARNESS_CALLS: calls, HARNESS_PROJECT: fixture,
        HARNESS_SHA: sourceSha, HARNESS_STATE: state, HARNESS_VERIFY: verifier,
      } });
      return { result, calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '' };
    };
    assert.notEqual(invoke(base).result.status, 0);
    const candidate = { ...base, owner_mac_recovery_ack: { version: 1,
      identity: 'neryth-owner-mac-backup', namespace: 'neryth-owner-mac-recovery-ack-v1' } };
    const forged = invoke(candidate, 'fail');
    assert.notEqual(forged.result.status, 0);
    assert.equal(forged.calls, 'VERIFY:latest\n');
    assert.equal(invoke(candidate).result.status, 0);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});
