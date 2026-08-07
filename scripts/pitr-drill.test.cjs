const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts', 'pitr-drill.sh');
const tarListValidator = path.join(root, 'scripts', 'lib', 'validate-tar-list.awk');

test('PITR drill contract is disposable, signed, bounded, and includes required probes', () => {
  const source = fs.readFileSync(script, 'utf8');
  for (const required of [
    'verify_exact_signature', 'BACKUP_SIGNING_FINGERPRINT', 'verify_manifest_artifact',
    'recovery_target_time', 'RECOVERY_TARGET_TIME', 'pg_is_in_recovery()', 'PITR_RTO_MAX_SECONDS',
    '_prisma_migrations', "extname = 'vector'", 'vector_probe',
    'postgres_major', 'vector_dimensions', 'ARRAY[1536]', 'write_pitr_app_env',
    'companies', 'facilities', 'work_orders', '/api/health/ready',
    'docker rm -f', 'docker network rm', 'unsafe path', 'unsafe entry type',
    '.history', '.backup',
  ]) assert.match(source, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(source, /docker compose[^\n]+(?:down|rm)/);
  assert.doesNotMatch(source, /curlimages\/curl|docker run[^\n]+:[A-Za-z0-9._-]+(?!@sha256)/);
  assert.match(source, /trap cleanup EXIT/);
  assert.match(source, /trap 'exit 143' TERM/);
  assert.doesNotMatch(source, /trap cleanup EXIT HUP INT TERM/);
  assert.match(source, /validate-tar-list\.awk/);
  assert.match(source, /docker rm -f "\$APP_CONTAINER"/);
  assert.match(source, /docker rm -f "\$DB_CONTAINER"/);
  assert.match(source, /sh -c 'rm -rf -- \/work\/data \/work\/wal'/);
  assert.match(source, /for _cleanup_attempt in 1 2 3/);
  assert.match(source, /END_WAL predates the selected base backup/);
  assert.match(source, /array_fill\(1::real, ARRAY\[1536\]\)::vector <=>/);
  assert.match(source, /\.extensions == 1/);
  assert.match(source, /PITR verification aggregates/);
  assert.match(source, /HBA_TEMP=\$\(mktemp/);
  assert.match(source, /printf '%s\\n' 'host all all all trust' > "\$HBA_TEMP"/);
  assert.match(source, /cat "\$\{DATA_DIR\}\/pg_hba\.conf" >> "\$HBA_TEMP"/);
  assert.match(source, /RECOVERY_TARGET_TIME="\$\{TARGET_UTC\/T\/ \}"/);
  assert.match(source, /RECOVERY_TARGET_TIME="\$\{RECOVERY_TARGET_TIME%Z\}\+00"/);
});

test('PITR tar policy accepts one pg_basebackup dot prefix and rejects traversal', () => {
  const run = (input) => spawnSync('awk', ['-f', tarListValidator], { input, encoding: 'utf8' });
  assert.equal(run('backup_label\n./pg_wal/archive_status/\nbase/16384/1\n').status, 0);
  for (const hostile of [
    '', '/etc/passwd\n', '../escape\n', 'base/../escape\n',
    '././escape\n', 'base//escape\n', './\n',
  ]) assert.notEqual(run(hostile).status, 0, JSON.stringify(hostile));
});

test('PITR drill dry-run is provider-safe', () => {
  const output = execFileSync('bash', [script,
    '--set-id', 'base_20260805_010203',
    '--target-utc', '2026-08-05T01:30:00Z',
    '--end-wal', '00000001000000000000000A', '--dry-run',
  ], { encoding: 'utf8' });
  assert.match(output, /DRY RUN/);
  assert.doesNotMatch(output, /rclone|docker run/);
});

test('PITR drill rejects future and pre-base-shaped targets before provider access', () => {
  const future = spawnSync('bash', [script,
    '--set-id', 'base_20260805_010203',
    '--target-utc', '2999-01-01T00:00:00Z',
    '--end-wal', '00000001000000000000000A', '--dry-run',
  ], { encoding: 'utf8' });
  assert.equal(future.status, 2);
  assert.match(future.stderr, /future/);

  const invalid = spawnSync('bash', [script,
    '--set-id', 'base_20260805_010203',
    '--target-utc', '2026-02-30T00:00:00Z',
    '--end-wal', '00000001000000000000000A', '--dry-run',
  ], { encoding: 'utf8' });
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /real calendar/);
});
