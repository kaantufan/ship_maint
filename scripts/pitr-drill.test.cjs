const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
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

const pinnedSigner = 'A'.repeat(40);
const retiredSigner = 'B'.repeat(40);

function writeExecutable(file, contents) {
  fs.writeFileSync(file, contents, { mode: 0o700 });
}

function sha256(contents) {
  return crypto.createHash('sha256').update(contents).digest('hex');
}

function timelineHex(timeline) {
  return timeline.toString(16).toUpperCase().padStart(8, '0');
}

function walName(timeline, segment) {
  return `${timelineHex(timeline)}00000000${segment.toUpperCase().padStart(8, '0')}`;
}

function createDrillHarness({ timeline = 1, walLayout = 'cluster-v2', systemIdentifier = '123' } = {}) {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-pitr-drill-chain-'));
  const scripts = path.join(project, 'scripts');
  const libraries = path.join(scripts, 'lib');
  const bin = path.join(project, 'bin');
  const fixtures = path.join(project, 'fixtures');
  const state = path.join(project, 'state');
  const rcloneLog = path.join(project, 'rclone.log');
  const setId = 'base_20200101_000000';
  const startWal = walName(timeline, '98');
  const endWal = walName(timeline, '99');
  fs.mkdirSync(libraries, { recursive: true });
  fs.mkdirSync(bin);
  fs.mkdirSync(fixtures);
  fs.mkdirSync(state, { mode: 0o700 });
  fs.copyFileSync(script, path.join(scripts, 'pitr-drill.sh'));
  fs.chmodSync(path.join(scripts, 'pitr-drill.sh'), 0o700);
  fs.copyFileSync(tarListValidator, path.join(libraries, 'validate-tar-list.awk'));

  fs.writeFileSync(path.join(project, '.env'), [
    'B2_BUCKET=neryth-private-backup',
    'B2_REMOTE_NAME=b2-backup',
    `BACKUP_SIGNING_FINGERPRINT=${pinnedSigner}`,
    `PITR_POSTGRES_IMAGE=pgvector/pgvector:pg16@sha256:${'1'.repeat(64)}`,
    `PITR_APP_IMAGE=neryth/backend@sha256:${'2'.repeat(64)}`,
    'POSTGRES_USER=postgres',
    'POSTGRES_DB=neryth',
  ].join('\n') + '\n', { mode: 0o600 });
  fs.writeFileSync(path.join(libraries, 'b2-lifecycle.sh'), `
pin_b2_rclone_contract() { : > "$2"; }
verify_b2_immutable_backup_policy() { return 0; }
`);
  fs.writeFileSync(path.join(libraries, 'backup-manifest.sh'), `
_backup_manifest_sha256() { sha256sum -- "$1" | awk '{print $1}'; }
`);
  fs.writeFileSync(path.join(libraries, 'pitr-app-env.sh'), `
write_pitr_app_env() { printf '%s\\n' 'NODE_ENV=test' > "$1"; }
`);

  const baseRoot = path.join(project, 'base-root');
  const baseTar = path.join(project, 'base.tar');
  fs.mkdirSync(baseRoot);
  fs.writeFileSync(path.join(baseRoot, 'backup_label'), 'START WAL LOCATION: 0/98000000\n');
  fs.writeFileSync(path.join(baseRoot, 'pg_hba.conf'), 'local all all trust\n');
  execFileSync('tar', ['-cf', baseTar, '-C', baseRoot, 'backup_label', 'pg_hba.conf']);
  const baseBytes = fs.readFileSync(baseTar);

  function fixturePath(relative) {
    return path.join(fixtures, relative);
  }

  function writeFixture(relative, contents) {
    const file = fixturePath(relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
    return file;
  }

  const baseArtifact = `db/base/${setId}.tar.gpg`;
  writeFixture(baseArtifact, baseBytes);
  const baseManifest = {
    version: 1,
    kind: 'postgresql-base',
    set_id: setId,
    created_at: '2020-01-01T00:00:00Z',
    control: {
      system_identifier: systemIdentifier, timeline, start_lsn: '0/98000000',
      start_wal: startWal, end_lsn: '0/99000000', end_wal: endWal,
    },
    artifact: { path: baseArtifact, sha256: sha256(baseBytes), bytes: baseBytes.length },
  };
  writeFixture(`manifests/base/${setId}.manifest.json`, `${JSON.stringify(baseManifest)}\n`);
  writeFixture(`manifests/base/${setId}.manifest.json.asc`, `${pinnedSigner}\n`);

  function addArchive(archiveName, {
    signer = pinnedSigner,
    contents,
    manifestSha256,
    namespaceSystemIdentifier = systemIdentifier,
    manifestSystemIdentifier = namespaceSystemIdentifier,
    omitCluster = false,
    artifactPathOverride,
  } = {}) {
    const artifact = contents ?? Buffer.from(`archive:${archiveName}\n`);
    const manifestPrefix = walLayout === 'cluster-v2'
      ? `manifests/wal/${namespaceSystemIdentifier}` : 'manifests/wal';
    const artifactPrefix = walLayout === 'cluster-v2'
      ? `db/wal/${namespaceSystemIdentifier}` : 'db/wal';
    const remoteArtifactPath = `${artifactPrefix}/${archiveName}.gpg`;
    const artifactPath = artifactPathOverride ?? remoteArtifactPath;
    writeFixture(remoteArtifactPath, artifact);
    const manifest = {
      version: walLayout === 'cluster-v2' ? 2 : 1,
      kind: 'postgresql-wal',
      segment: archiveName,
      created_at: '2020-01-01T00:00:30Z',
      artifact: {
        path: artifactPath,
        sha256: manifestSha256 ?? sha256(artifact),
        bytes: artifact.length,
      },
    };
    if (walLayout === 'cluster-v2' && !omitCluster) {
      manifest.cluster = { system_identifier: manifestSystemIdentifier };
    }
    writeFixture(`${manifestPrefix}/${archiveName}.manifest.json`, `${JSON.stringify(manifest)}\n`);
    writeFixture(`${manifestPrefix}/${archiveName}.manifest.json.asc`, `${signer}\n`);
  }

  writeExecutable(path.join(bin, 'flock'), '#!/bin/sh\nexit 0\n');
  writeExecutable(path.join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
  writeExecutable(path.join(bin, 'rclone'), `#!/usr/bin/env bash
set -euo pipefail
if [ "\${1:-}" = --config ]; then shift 2; fi
command="\${1:-}"
shift
case "$command" in
  copyto)
    source_path="$1"
    destination="$2"
    relative="\${source_path#*:neryth-private-backup/}"
    printf '%s\\n' "$relative" >> "$RCLONE_LOG"
    cp "$FIXTURE_ROOT/$relative" "$destination"
    ;;
  lsf)
    source_path="$1"
    relative="\${source_path#*:neryth-private-backup/}"
    relative="\${relative%/}"
    for file in "$FIXTURE_ROOT/$relative"/*; do
      [ -f "$file" ] || continue
      basename "$file"
    done
    ;;
  *) printf 'unexpected rclone call: %s\\n' "$command" >&2; exit 90 ;;
esac
`);
  writeExecutable(path.join(bin, 'gpg'), `#!/usr/bin/env bash
set -euo pipefail
case " $* " in
  *' --verify '*)
    while [ "$1" != --verify ]; do shift; done
    signature="$2"
    signer=$(tr -d '[:space:]' < "$signature")
    printf '[GNUPG:] VALIDSIG %s 2020-01-01 0 4 0 1 10 00 %s\\n' "$signer" "$signer"
    ;;
  *' --decrypt '*)
    output=''
    input=''
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --output) output="$2"; shift 2 ;;
        --decrypt) input="$2"; shift 2 ;;
        *) shift ;;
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
  *' pg_isready '*) exit 0 ;;
  *' SELECT pg_is_in_recovery(); '*) printf 'f\\n' ;;
  *' SELECT json_build_object('* ) printf '%s\\n' '{"postgres_major":16,"migrations":1,"extensions":1,"companies":0,"users":0,"facilities":0,"work_orders":0,"vector_dimensions":1536,"vector_probe":true}' ;;
  *'/api/health/ready'*) exit 0 ;;
  *' run -d '* ) printf 'container-id\\n' ;;
  *' network create '* ) printf 'network-id\\n' ;;
  *' run --rm --user 0 '*|*' rm -f '*|*' network rm '* ) exit 0 ;;
  *) printf 'unexpected docker call: %s\\n' "$*" >&2; exit 92 ;;
esac
`);

  const env = {
    ...process.env,
    FIXTURE_ROOT: fixtures,
    HOME: project,
    NERYTH_STATE_DIR: state,
    PATH: `${bin}:${process.env.PATH}`,
    RCLONE_LOG: rcloneLog,
  };
  return {
    addArchive,
    endWal,
    project,
    rcloneLog,
    run({ layout = walLayout } = {}) {
      return spawnSync('bash', [path.join(scripts, 'pitr-drill.sh'),
        '--set-id', setId,
        '--target-utc', '2020-01-01T00:01:00Z',
        '--end-wal', endWal,
        '--wal-layout', layout,
      ], { cwd: project, encoding: 'utf8', env });
    },
    startWal,
    systemIdentifier,
    timeline,
    walLayout,
    cleanup() { fs.rmSync(project, { recursive: true, force: true }); },
  };
}

function addSelectedChain(harness, { backupSigner = pinnedSigner, backupSha256 } = {}) {
  harness.addArchive(harness.startWal);
  harness.addArchive(harness.endWal);
  harness.addArchive(`${harness.startWal}.00000001.backup`, {
    signer: backupSigner,
    manifestSha256: backupSha256,
  });
  if (harness.timeline > 1) harness.addArchive(`${timelineHex(harness.timeline)}.history`);
}

test('PITR drill ignores unrelated mixed-signer metadata and selects exact inclusive WAL boundaries', () => {
  const harness = createDrillHarness();
  try {
    addSelectedChain(harness);
    const below = walName(1, '97');
    const above = walName(1, '9A');
    const olderBackup = `${walName(1, '90')}.00000001.backup`;
    harness.addArchive(below, { signer: retiredSigner });
    harness.addArchive(above, { signer: retiredSigner });
    harness.addArchive(olderBackup, { signer: retiredSigner });
    harness.addArchive('00000002.history', { signer: retiredSigner });

    const result = harness.run();
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const evidence = JSON.parse(result.stdout.trim().split('\n').at(-1));
    assert.equal(evidence.wal_segments, 2);
    assert.equal(evidence.last_wal, harness.endWal);
    const copied = fs.readFileSync(harness.rcloneLog, 'utf8');
    for (const selected of [
      harness.startWal, harness.endWal, `${harness.startWal}.00000001.backup`,
    ]) assert.match(copied, new RegExp(selected));
    for (const unrelated of [below, above, olderBackup, '00000002.history']) {
      assert.doesNotMatch(copied, new RegExp(unrelated.replace('.', '\\.')));
    }
  } finally {
    harness.cleanup();
  }
});

for (const [name, options, expected] of [
  ['wrong signer', { backupSigner: retiredSigner }, /pinned key/],
  ['tampered artifact', { backupSha256: '0'.repeat(64) }, /hash or size mismatch/],
]) {
  test(`PITR drill rejects required selected backup-history with ${name}`, () => {
    const harness = createDrillHarness();
    try {
      addSelectedChain(harness, options);
      const result = harness.run();
      assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
      assert.match(result.stderr, expected);
    } finally {
      harness.cleanup();
    }
  });
}

test('PITR drill fails closed when selected backup-history metadata is missing or ambiguous', () => {
  for (const mode of ['missing', 'ambiguous']) {
    const harness = createDrillHarness();
    try {
      harness.addArchive(harness.startWal);
      harness.addArchive(harness.endWal);
      if (mode === 'ambiguous') {
        harness.addArchive(`${harness.startWal}.00000001.backup`);
        harness.addArchive(`${harness.startWal}.00000002.backup`);
      }
      const result = harness.run();
      assert.equal(result.status, 1, `${mode}: ${result.stdout}\n${result.stderr}`);
      assert.match(result.stderr, new RegExp(mode));
    } finally {
      harness.cleanup();
    }
  }
});

test('PITR drill uses only the selected base timeline history and requires it when timeline is not one', () => {
  const harness = createDrillHarness({ timeline: 2 });
  try {
    addSelectedChain(harness);
    harness.addArchive('00000003.history', { signer: retiredSigner });
    const result = harness.run();
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const copied = fs.readFileSync(harness.rcloneLog, 'utf8');
    assert.match(copied, /00000002\.history/);
    assert.doesNotMatch(copied, /00000003\.history/);
  } finally {
    harness.cleanup();
  }

  const missing = createDrillHarness({ timeline: 2 });
  try {
    missing.addArchive(missing.startWal);
    missing.addArchive(missing.endWal);
    missing.addArchive(`${missing.startWal}.00000001.backup`);
    const result = missing.run();
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stderr, /timeline history manifest is missing/);
  } finally {
    missing.cleanup();
  }
});

test('PITR drill rejects a missing exact start or end WAL boundary', () => {
  for (const missingBoundary of ['start', 'end']) {
    const harness = createDrillHarness();
    try {
      if (missingBoundary !== 'start') harness.addArchive(harness.startWal);
      if (missingBoundary !== 'end') harness.addArchive(harness.endWal);
      harness.addArchive(`${harness.startWal}.00000001.backup`);
      const result = harness.run();
      assert.equal(result.status, 1, `${missingBoundary}: ${result.stdout}\n${result.stderr}`);
      assert.match(result.stderr, /exact recovery boundary/);
    } finally {
      harness.cleanup();
    }
  }
});

test('PITR drill isolates two clusters that archive the same WAL segment name', () => {
  const harness = createDrillHarness({ systemIdentifier: '123' });
  try {
    addSelectedChain(harness);
    harness.addArchive(harness.startWal, {
      namespaceSystemIdentifier: '456',
      manifestSystemIdentifier: '456',
      signer: retiredSigner,
    });
    const result = harness.run();
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const copied = fs.readFileSync(harness.rcloneLog, 'utf8');
    assert.match(copied, /manifests\/wal\/123\//);
    assert.match(copied, /db\/wal\/123\//);
    assert.doesNotMatch(copied, /(?:manifests|db)\/wal\/456\//);
  } finally {
    harness.cleanup();
  }
});

for (const [name, hostileOptions] of [
  ['wrong cluster identity', { manifestSystemIdentifier: '456' }],
  ['missing cluster identity', { omitCluster: true }],
  ['mixed-cluster artifact path', { artifactPathOverride: 'db/wal/456/000000010000000000000098.gpg' }],
]) {
  test(`PITR drill rejects ${name} inside the selected namespace`, () => {
    const harness = createDrillHarness({ systemIdentifier: '123' });
    try {
      addSelectedChain(harness);
      harness.addArchive(harness.startWal, hostileOptions);
      const result = harness.run();
      assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
      assert.match(result.stderr, /cluster|artifact|identity|schema/i);
    } finally {
      harness.cleanup();
    }
  });
}

test('legacy v1 restore is explicit, signed-base-only compatibility with no automatic fallback', () => {
  const harness = createDrillHarness({ walLayout: 'legacy-v1', systemIdentifier: '123' });
  try {
    addSelectedChain(harness);
    const explicitLegacy = harness.run();
    assert.equal(explicitLegacy.status, 0, `${explicitLegacy.stdout}\n${explicitLegacy.stderr}`);
    const evidence = JSON.parse(explicitLegacy.stdout.trim().split('\n').at(-1));
    assert.equal(evidence.wal_layout, 'legacy-v1');
    assert.equal(evidence.cluster.system_identifier, '123');

    const noFallback = harness.run({ layout: 'cluster-v2' });
    assert.equal(noFallback.status, 1, `${noFallback.stdout}\n${noFallback.stderr}`);
    assert.match(noFallback.stderr, /exact recovery boundary/);
  } finally {
    harness.cleanup();
  }
});
