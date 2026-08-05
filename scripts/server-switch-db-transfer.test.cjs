const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(__dirname, 'server-switch-db-transfer.sh');
const source = fs.readFileSync(script, 'utf8');
const sha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();

test('database transfer contract freezes source and binds restore to signed exact-SHA evidence', () => {
  for (const expected of [
    'CUTOVER_WRITE_MODE must be blocked', 'release-image-digests.json', 'BACKUP_KIND=predeploy',
    'wal-archive.sh', 'sign_backup_manifest', 'backup_manifest_sha256', 'restore-offsite.sh',
    'verify_backup_manifest', '--clean --if-exists --exit-on-error --no-owner',
    'migrate:protected-media', 'Restored database counts do not match', 'Writes remain blocked',
    'TARGET_DOMAIN_TABLE_NOT_EMPTY', 'Target uploads volume is not empty',
    'Target Redis contains state', 'tup_inserted', 'require_zero_app_sessions',
    '503:CUTOVER_WRITES_BLOCKED', 'docker compose -f "$COMPOSE_FILE" stop backend worker',
    'ACTION_TIME_APPROVAL', 'stale value persisted in',
  ]) assert.match(source, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(source, /set-cutover-write-mode\.sh[\s\S]*--mode enabled/);
  assert.doesNotMatch(source, /cloudflare|purge_cache|DNS_API_TOKEN/i);
  const cleanup = source.match(/cleanup\(\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.match(cleanup, /SOURCE_CAPTURE_STARTED[\s\S]*stop backend worker/);
  assert.match(cleanup, /RESTORE_STARTED[\s\S]*stop backend worker/);
});

test('source capture dry-run has no provider or database side effect', () => {
  const result = spawnSync('bash', [script, '--capture-source', '--expected-sha', sha], {
    cwd: root, encoding: 'utf8', env: process.env,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /DRY RUN/);
  assert.match(result.stdout, /capture-source:/);
});

test('target restore dry-run requires an absolute checkpoint path', () => {
  const invalid = spawnSync('bash', [script, '--restore-target', '--expected-sha', sha, '--checkpoint', 'relative.json'], {
    cwd: root, encoding: 'utf8', env: process.env,
  });
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /absolute path/);

  const valid = spawnSync('bash', [script, '--restore-target', '--expected-sha', sha, '--checkpoint', '/tmp/checkpoint.json'], {
    cwd: root, encoding: 'utf8', env: process.env,
  });
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /DRY RUN/);
  assert.match(valid.stdout, /restore-target:/);
});
