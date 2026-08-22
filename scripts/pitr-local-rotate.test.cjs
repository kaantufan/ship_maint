const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const script = path.join(__dirname, 'pitr-local-rotate.sh');

function hash(contents) {
  return crypto.createHash('sha256').update(contents).digest('hex');
}

function writeExecutable(file, contents) {
  fs.writeFileSync(file, contents, { mode: 0o700 });
}

function createHarness({ failSignature = false } = {}) {
  assert.ok(fs.existsSync(script), 'scripts/pitr-local-rotate.sh must exist');
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-pitr-local-'));
  const scripts = path.join(project, 'scripts');
  const libraries = path.join(scripts, 'lib');
  const bin = path.join(project, 'bin');
  const state = path.join(project, 'state');
  const spool = path.join(project, 'spool');
  const fixture = path.join(project, 'fixture');
  const fixtureTar = path.join(project, 'fixture.tar');
  fs.mkdirSync(libraries, { recursive: true });
  fs.mkdirSync(bin);
  fs.mkdirSync(state, { mode: 0o700 });
  fs.mkdirSync(spool);
  fs.mkdirSync(fixture);
  fs.copyFileSync(script, path.join(scripts, 'pitr-local-rotate.sh'));
  fs.chmodSync(path.join(scripts, 'pitr-local-rotate.sh'), 0o700);
  fs.writeFileSync(path.join(project, 'docker-compose.prod.yml'), 'services: {}\n');
  fs.writeFileSync(path.join(project, '.env'), [
    'POSTGRES_USER=postgres',
    'POSTGRES_DB=neryth',
    `BACKUP_GPG_RECIPIENT=${'B'.repeat(40)}`,
    `BACKUP_SIGNING_FINGERPRINT=${'A'.repeat(40)}`,
  ].join('\n') + '\n', { mode: 0o600 });

  fs.writeFileSync(path.join(fixture, 'backup_label'), [
    'START WAL LOCATION: E/4D000028 (file 000000010000000E0000004D)',
    'CHECKPOINT LOCATION: E/4D000060',
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(fixture, 'backup_manifest'), JSON.stringify({
    'PostgreSQL-Backup-Manifest-Version': 1,
    Files: [],
    'WAL-Ranges': [{ Timeline: 1, 'Start-LSN': 'E/4D000028', 'End-LSN': 'E/4E000000' }],
    'Manifest-Checksum': '0'.repeat(64),
  }));
  execFileSync('tar', ['-cf', fixtureTar, '-C', fixture, 'backup_label', 'backup_manifest']);

  for (const name of [
    '000000010000000E0000004B',
    '000000010000000E0000004C',
    '000000010000000E0000004D',
    '000000010000000E0000004E',
  ]) {
    fs.writeFileSync(path.join(spool, name), Buffer.alloc(16 * 1024, name.slice(-2)));
  }
  fs.writeFileSync(path.join(spool, '00000002.history'), 'history\n');

  fs.writeFileSync(path.join(libraries, 'backup-manifest.sh'), `
resolve_backup_encryption_recipient() { printf '%s\\t%s\\n' '${'B'.repeat(40)}' '${'B'.repeat(40)}'; }
_backup_manifest_sha256() { shasum -a 256 -- "$1" | awk '{print $1}'; }
sign_backup_manifest() {
  if [ "\${FAIL_SIGNATURE:-false}" = true ]; then
    printf 'bad-signer\\n' > "$2"
  else
    printf '%s\\n' '${'A'.repeat(40)}' > "$2"
  fi
  chmod 600 "$2"
}
`);

  writeExecutable(path.join(bin, 'flock'), '#!/bin/sh\nexit 0\n');
  writeExecutable(path.join(bin, 'sync'), '#!/bin/sh\nexit 0\n');
  writeExecutable(path.join(bin, 'gpg'), `#!/usr/bin/env bash
set -euo pipefail
case " $* " in
  *' --list-secret-keys '*) exit 0 ;;
  *' --verify '*)
    while [ "$1" != --verify ]; do shift; done
    signer=$(tr -d '[:space:]' < "$2")
    [ "$signer" = '${'A'.repeat(40)}' ] || exit 2
    printf '[GNUPG:] VALIDSIG %s 2020-01-01 0 4 0 1 10 00 %s\\n' "$signer" "$signer"
    ;;
  *' --encrypt '*)
    output=''
    input=''
    while [ "$#" -gt 0 ]; do
      case "$1" in
        -o) output="$2"; shift 2 ;;
        *) input="$1"; shift ;;
      esac
    done
    cp "$input" "$output"
    ;;
  *) printf 'unexpected gpg call: %s\\n' "$*" >&2; exit 91 ;;
esac
`);
  writeExecutable(path.join(bin, 'docker'), `#!/usr/bin/env bash
set -euo pipefail
joined=" $* "
case "$joined" in
  *'pg_control_system'*) printf '%s\\n' '{"system_identifier":"7671321783072616492","timeline":1}' ;;
  *'pg_walfile_name'*) printf '%s\\n' '000000010000000E0000004D|000000010000000E0000004D' ;;
  *'pg_basebackup'*) cat "$FIXTURE_TAR" ;;
  *' run '*pg_verifybackup*) exit 0 ;;
  *' find '*'-printf'*)
    for file in "$SPOOL_ROOT"/*; do
      [ -f "$file" ] || continue
      printf '%s|%s\\n' "$(basename "$file")" "$(wc -c < "$file" | tr -d '[:space:]')"
    done
    ;;
  *' rm -- '*)
    seen=false
    for arg in "$@"; do
      if [ "$seen" = true ]; then rm -- "$SPOOL_ROOT/$(basename "$arg")"; fi
      [ "$arg" != -- ] || seen=true
    done
    ;;
  *' config --format json'*) printf '%s\\n' '{"services":{"db":{"image":"pgvector/pgvector:0.8.1-pg16@sha256:${'1'.repeat(64)}"}}}' ;;
  *) printf 'unexpected docker call: %s\\n' "$*" >&2; exit 92 ;;
esac
`);

  const env = {
    ...process.env,
    FAIL_SIGNATURE: failSignature ? 'true' : 'false',
    FIXTURE_TAR: fixtureTar,
    NERYTH_STATE_DIR: state,
    PITR_LOCAL_BACKUP_DIR: path.join(project, 'backups', 'pitr-local'),
    PITR_LOCAL_WAL_SPOOL_FIXTURE: spool,
    SPOOL_ROOT: spool,
    WAL_CONTAINER_DIR: '/var/lib/postgresql/wal-archive',
    PATH: `${bin}:${process.env.PATH}`,
  };
  return {
    backupDir: env.PITR_LOCAL_BACKUP_DIR,
    env,
    project,
    script: path.join(scripts, 'pitr-local-rotate.sh'),
    spool,
    state,
    cleanup: () => fs.rmSync(project, { recursive: true, force: true }),
  };
}

function seedVerifiedSet(harness, setId) {
  fs.mkdirSync(harness.backupDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(harness.backupDir, 0o700);
  const cipher = Buffer.from(`cipher-${setId}\n`);
  const cipherPath = path.join(harness.backupDir, `${setId}.tar.gpg`);
  const manifestPath = path.join(harness.backupDir, `${setId}.manifest.json`);
  fs.writeFileSync(cipherPath, cipher, { mode: 0o600 });
  fs.writeFileSync(manifestPath, `${JSON.stringify({
    version: 1,
    kind: 'postgresql-local-base',
    set_id: setId,
    created_at: `${setId.slice(5, 9)}-${setId.slice(9, 11)}-${setId.slice(11, 13)}T${setId.slice(14, 16)}:${setId.slice(16, 18)}:${setId.slice(18, 20)}Z`,
    cluster: { system_identifier: '7671321783072616492', timeline: 1 },
    recovery: {
      start_lsn: 'E/4D000028', end_lsn: 'E/4E000000',
      start_wal: '000000010000000E0000004D', end_wal: '000000010000000E0000004D',
    },
    source: {
      backup_manifest_sha256: '1'.repeat(64), tar_bytes: 1, tar_sha256: '2'.repeat(64),
    },
    artifact: {
      path: `pitr-local/${setId}.tar.gpg`, sha256: hash(cipher), bytes: cipher.length,
    },
  })}\n`, { mode: 0o600 });
  fs.writeFileSync(`${manifestPath}.asc`, `${'A'.repeat(40)}\n`, { mode: 0o600 });
}

test('local PITR rotation source is fail-closed and bounded', () => {
  assert.ok(fs.existsSync(script), 'scripts/pitr-local-rotate.sh must exist');
  const source = fs.readFileSync(script, 'utf8');
  for (const required of [
    '--wal-method=fetch', '--manifest-checksums=SHA256', 'pg_verifybackup',
    'postgresql-local-base', 'last-pitr-local.json', 'PITR_LOCAL_MAX_SETS:-2',
    'PITR_LOCAL_WAL_LIMIT_BYTES:-10737418240', 'WAL-Ranges',
    'verify_local_base_set', 'flock -n 8', 'flock -n 7', '--user "$(id -u):$(id -g)"',
  ]) assert.match(source, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(source, /--user 0:0[\s\\]+\n[\s]*-v "\$\{verify_dir\}:\/verify:ro"/);
  assert.match(source, /pg_walfile_name\(\('\$\{end_lsn\}'::pg_lsn - 1\)\)/,
    'the exclusive backup End-LSN must be mapped through its preceding byte');
  assert.match(source, /\^\[A-F0-9\]\{24\}\$/);
  assert.doesNotMatch(source, /rm\s+-rf\s+--\s+"\$BACKUP_DIR"/);
  assert.doesNotMatch(source, /docker\s+(system|volume)\s+prune/);
});

test('signed current-cluster base commits before exact WAL pruning', () => {
  const harness = createHarness();
  try {
    const result = spawnSync('bash', [harness.script, '--rotate'], {
      cwd: harness.project,
      encoding: 'utf8',
      env: harness.env,
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.deepEqual(fs.readdirSync(harness.spool).sort(), [
      '000000010000000E0000004E',
      '00000002.history',
    ]);
    const markerPath = path.join(harness.state, 'last-pitr-local.json');
    assert.ok(fs.existsSync(markerPath), `marker missing; state=${fs.readdirSync(harness.state).join(',')}; stdout=${result.stdout}; stderr=${result.stderr}`);
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    assert.equal(marker.version, 1);
    assert.equal(marker.cluster.system_identifier, '7671321783072616492');
    assert.equal(marker.cutoff_wal, '000000010000000E0000004D');
    assert.equal(marker.retained_sets, 1);
    assert.equal(marker.wal_spool_bytes,
      fs.statSync(path.join(harness.spool, '000000010000000E0000004E')).size
        + fs.statSync(path.join(harness.spool, '00000002.history')).size);
    const status = spawnSync('bash', [harness.script, '--status'], {
      cwd: harness.project,
      encoding: 'utf8',
      env: harness.env,
    });
    assert.equal(status.status, 0, `${status.stdout}\n${status.stderr}`);
    assert.match(status.stdout, /Local PITR rotation is fresh/);
  } finally {
    harness.cleanup();
  }
});

test('third verified base retires only the oldest complete set', () => {
  const harness = createHarness();
  try {
    seedVerifiedSet(harness, 'base_20260820_000000');
    seedVerifiedSet(harness, 'base_20260821_000000');
    const result = spawnSync('bash', [harness.script, '--rotate'], {
      cwd: harness.project,
      encoding: 'utf8',
      env: harness.env,
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const manifests = fs.readdirSync(harness.backupDir)
      .filter((name) => name.endsWith('.manifest.json'))
      .sort();
    assert.equal(manifests.length, 2, manifests.join(','));
    assert.equal(manifests.includes('base_20260820_000000.manifest.json'), false);
    assert.equal(fs.existsSync(path.join(harness.backupDir, 'base_20260820_000000.tar.gpg')), false);
    assert.equal(fs.existsSync(path.join(harness.backupDir, 'base_20260820_000000.manifest.json.asc')), false);
    assert.ok(manifests.includes('base_20260821_000000.manifest.json'));
    const marker = JSON.parse(fs.readFileSync(path.join(harness.state, 'last-pitr-local.json'), 'utf8'));
    assert.equal(marker.retained_sets, 2);
  } finally {
    harness.cleanup();
  }
});

test('retry retires an incomplete published set before creating a new base', () => {
  const harness = createHarness();
  const interruptedSet = 'base_20260819_000000';
  try {
    seedVerifiedSet(harness, interruptedSet);
    fs.rmSync(path.join(harness.backupDir, `${interruptedSet}.manifest.json`));
    const result = spawnSync('bash', [harness.script, '--rotate'], {
      cwd: harness.project,
      encoding: 'utf8',
      env: harness.env,
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.equal(fs.existsSync(path.join(harness.backupDir, `${interruptedSet}.tar.gpg`)), false);
    assert.equal(fs.existsSync(path.join(harness.backupDir, `${interruptedSet}.manifest.json.asc`)), false);
    assert.equal(fs.readdirSync(harness.backupDir).filter((name) => name.endsWith('.manifest.json')).length, 1);
  } finally {
    harness.cleanup();
  }
});

test('invalid base signature preserves every WAL byte', () => {
  const harness = createHarness({ failSignature: true });
  const before = fs.readdirSync(harness.spool).sort();
  try {
    const result = spawnSync('bash', [harness.script, '--rotate'], {
      cwd: harness.project,
      encoding: 'utf8',
      env: harness.env,
    });
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.deepEqual(fs.readdirSync(harness.spool).sort(), before);
    assert.equal(fs.existsSync(path.join(harness.state, 'last-pitr-local.json')), false);
  } finally {
    harness.cleanup();
  }
});

test('dry-run never needs provider credentials or mutates state', () => {
  assert.ok(fs.existsSync(script), 'scripts/pitr-local-rotate.sh must exist');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-pitr-local-dry-'));
  try {
    const result = spawnSync('bash', [script, '--dry-run'], {
      encoding: 'utf8',
      env: { ...process.env, NERYTH_STATE_DIR: root },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /DRY RUN/);
    assert.deepEqual(fs.readdirSync(root), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('fixture setup is deterministic', () => {
  assert.equal(hash('neryth'), 'f0028c12a56089ea0f4f0194403b6de0a2bfe8d94e88a86734fd94acfb4348d6');
});
