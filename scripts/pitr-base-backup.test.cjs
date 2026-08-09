const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const script = path.join(__dirname, 'pitr-base-backup.sh');
const source = fs.readFileSync(script, 'utf8');

test('PITR base backup creates an encrypted signed physical recovery point', () => {
    assert.match(source, /pg_basebackup/);
    assert.match(source, /--wal-method=none/);
    assert.match(source, /wal-archive\.sh" --archive/);
    assert.match(source, /gpg[\s\S]*--encrypt/);
    assert.match(source, /sign_backup_manifest/);
    assert.match(source, /db\/base/);
    assert.match(source, /manifests\/base/);
    assert.match(source, /--immutable/);
    assert.match(source, /last-pitr-base\.json/);
    assert.match(source, /start_wal/);
    assert.match(source, /end_wal/);
    assert.match(source, /tar -xOf "\$plain_temp" backup_label/);
    assert.match(source, /START WAL LOCATION/);
    assert.doesNotMatch(source, /'start_wal'[^\n]*pg_current_wal_lsn/);
    assert.match(source, /WITH boundary AS \(SELECT pg_current_wal_lsn\(\) AS lsn\)/);
    assert.match(source, /required_end_wal/);
    assert.match(source, /WAL archival did not reach the frozen base backup end segment/);
    assert.match(source, /No completed WAL segment was committed/);
    assert.match(source, /if ! grep -Fxq/);
    assert.match(source, /PITR_WAL_BOUNDARY_MAX_ATTEMPTS:-120/);
    assert.match(source, /PITR_WAL_BOUNDARY_MAX_SECONDS:-900/);
    assert.match(source, /archive_attempt.*PITR_WAL_BOUNDARY_MAX_ATTEMPTS/);
    assert.match(source, /timeout --signal=KILL/);
    assert.match(source, /archive_remaining_seconds/);
    assert.match(source, /sleep_within_archive_deadline/);
    assert.match(source, /sleep_seconds.*remaining/);
    assert.match(source, /exceeded the total convergence wall-clock deadline/);
    assert.doesNotMatch(source, /for _archive_attempt in 1 2 3 4 5 6 7 8 9 10/);
    assert.match(source, /trap cleanup EXIT/);
    assert.match(source, /trap 'exit 143' TERM/);
    assert.doesNotMatch(source, /trap cleanup EXIT HUP INT TERM/);
});

function writeExecutable(file, contents) {
    fs.writeFileSync(file, contents, { mode: 0o700 });
}

function createBoundaryHarness() {
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-pitr-boundary-'));
    const scripts = path.join(project, 'scripts');
    const libraries = path.join(scripts, 'lib');
    const bin = path.join(project, 'bin');
    const state = path.join(project, 'state');
    const fixtureRoot = path.join(project, 'fixture');
    const fixtureTar = path.join(project, 'base.tar');
    const counter = path.join(project, 'archive-count');
    fs.mkdirSync(libraries, { recursive: true });
    fs.mkdirSync(bin);
    fs.mkdirSync(state, { mode: 0o700 });
    fs.mkdirSync(path.join(project, 'backups'), { recursive: true });
    fs.mkdirSync(fixtureRoot);
    fs.copyFileSync(script, path.join(scripts, 'pitr-base-backup.sh'));
    fs.chmodSync(path.join(scripts, 'pitr-base-backup.sh'), 0o700);
    fs.writeFileSync(path.join(project, 'docker-compose.prod.yml'), 'services: {}\n');
    fs.writeFileSync(path.join(project, '.env'), [
        'B2_BUCKET=neryth-private-backup',
        'B2_REMOTE_NAME=b2-backup',
        `BACKUP_GPG_RECIPIENT=${'B'.repeat(40)}`,
        `BACKUP_SIGNING_FINGERPRINT=${'A'.repeat(40)}`,
    ].join('\n') + '\n', { mode: 0o600 });
    fs.writeFileSync(path.join(fixtureRoot, 'backup_label'), [
        'START WAL LOCATION: 0/1 (file 000000000000000000000001)',
        'CHECKPOINT LOCATION: 0/1',
    ].join('\n') + '\n');
    execFileSync('tar', ['-cf', fixtureTar, '-C', fixtureRoot, 'backup_label']);

    fs.writeFileSync(path.join(libraries, 'b2-lifecycle.sh'), `
pin_b2_rclone_contract() { : > "$2"; }
verify_b2_immutable_backup_policy() { return 0; }
`);
    fs.writeFileSync(path.join(libraries, 'backup-manifest.sh'), `
resolve_backup_encryption_recipient() { printf '%s\\t%s\\n' '${'B'.repeat(40)}' '${'B'.repeat(40)}'; }
_backup_manifest_sha256() { sha256sum -- "$1" | awk '{print $1}'; }
sign_backup_manifest() { printf 'signature\\n' > "$2"; chmod 600 "$2"; }
`);
    writeExecutable(path.join(bin, 'flock'), '#!/bin/sh\nexit 0\n');
    writeExecutable(path.join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
    writeExecutable(path.join(bin, 'rclone'), '#!/bin/sh\nexit 0\n');
    writeExecutable(path.join(bin, 'timeout'), `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
while (args[0]?.startsWith('--signal=')) args.shift();
const duration = args.shift();
if (!duration || !/^\\d+s$/.test(duration) || args.length === 0) process.exit(125);
const result = spawnSync(args[0], args.slice(1), {
  encoding: 'utf8',
  timeout: Number(duration.slice(0, -1)) * 1000,
  killSignal: 'SIGKILL',
});
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.error?.code === 'ETIMEDOUT') process.exit(124);
if (result.error) process.exit(125);
process.exit(result.status ?? 137);
`);
    writeExecutable(path.join(bin, 'gpg'), `#!/usr/bin/env bash
set -euo pipefail
case " $* " in
  *' --list-secret-keys '*) exit 0 ;;
  *' --encrypt '*)
    output=''
    while [ "$#" -gt 1 ]; do
      if [ "$1" = -o ]; then output="$2"; shift 2; else shift; fi
    done
    cp "$1" "$output"
    ;;
  *) exit 91 ;;
esac
`);
    writeExecutable(path.join(bin, 'docker'), `#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  *pg_control_system*) printf '%s\\n' '{"system_identifier":"123","timeline":1}' ;;
  *pg_basebackup*) cat "$FIXTURE_TAR" ;;
  *'WITH boundary AS'*) printf '%s\\n' '{"end_lsn":"0/B","end_wal":"00000000000000000000000B"}' ;;
  *) printf 'unexpected docker call: %s\\n' "$*" >&2; exit 92 ;;
esac
`);
    writeExecutable(path.join(scripts, 'wal-archive.sh'), `#!/usr/bin/env bash
set -euo pipefail
[ -z "\${ARCHIVE_DELAY_SECONDS:-}" ] || /bin/sleep "$ARCHIVE_DELAY_SECONDS"
count=0
[ ! -f "$ARCHIVE_COUNTER" ] || count=$(cat "$ARCHIVE_COUNTER")
count=$((count + 1))
printf '%s\\n' "$count" > "$ARCHIVE_COUNTER"
printf -v segment '%024X' "$count"
printf '{"segment":"%s"}\\n' "$segment" > "$NERYTH_STATE_DIR/last-wal-archive.json"
printf 'committed %s\\n' "$segment"
`);
    const env = {
        ...process.env,
        ARCHIVE_COUNTER: counter,
        FIXTURE_TAR: fixtureTar,
        NERYTH_STATE_DIR: state,
        PATH: `${bin}:${process.env.PATH}`,
    };
    return {
        counter,
        env,
        project,
        script: path.join(scripts, 'pitr-base-backup.sh'),
        cleanup: () => fs.rmSync(project, { recursive: true, force: true }),
    };
}

test('WAL boundary convergence can pass on the eleventh archive without weakening the bound', () => {
    const harness = createBoundaryHarness();
    try {
        const result = spawnSync('bash', [harness.script], {
            cwd: harness.project,
            encoding: 'utf8',
            env: {
                ...harness.env,
                PITR_WAL_BOUNDARY_MAX_ATTEMPTS: '12',
                PITR_WAL_BOUNDARY_MAX_SECONDS: '900',
                PITR_WAL_BOUNDARY_RETRY_SECONDS: '1',
            },
        });
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.equal(fs.readFileSync(harness.counter, 'utf8').trim(), '11');
    } finally {
        harness.cleanup();
    }
});

test('WAL boundary convergence still fails closed at the configured attempt bound', () => {
    const harness = createBoundaryHarness();
    try {
        const result = spawnSync('bash', [harness.script], {
            cwd: harness.project,
            encoding: 'utf8',
            env: {
                ...harness.env,
                PITR_WAL_BOUNDARY_MAX_ATTEMPTS: '10',
                PITR_WAL_BOUNDARY_MAX_SECONDS: '900',
                PITR_WAL_BOUNDARY_RETRY_SECONDS: '1',
            },
        });
        assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stderr, /bounded convergence window/);
        assert.equal(fs.readFileSync(harness.counter, 'utf8').trim(), '10');
    } finally {
        harness.cleanup();
    }
});

test('WAL boundary convergence terminates one delegated archive call at the remaining total deadline', () => {
    const harness = createBoundaryHarness();
    try {
        const startedAt = Date.now();
        const result = spawnSync('bash', [harness.script], {
            cwd: harness.project,
            encoding: 'utf8',
            env: {
                ...harness.env,
                ARCHIVE_DELAY_SECONDS: '7',
                PITR_WAL_BOUNDARY_MAX_ATTEMPTS: '120',
                PITR_WAL_BOUNDARY_MAX_SECONDS: '1',
                PITR_WAL_BOUNDARY_RETRY_SECONDS: '1',
            },
        });
        const elapsedMs = Date.now() - startedAt;
        assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stderr, /total convergence wall-clock deadline/);
        assert.ok(elapsedMs < 6500, `delegated archive was not bounded: ${elapsedMs}ms`);
        assert.equal(fs.existsSync(harness.counter), false);
    } finally {
        harness.cleanup();
    }
});

test('PITR base dry-run is provider-safe', () => {
    const result = spawnSync('bash', [script, '--dry-run'], {
        encoding: 'utf8',
        env: { ...process.env, B2_BUCKET: 'neryth-backup-prod' },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /DRY RUN/);
});
