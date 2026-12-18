const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const script = path.join(__dirname, 'wal-archive.sh');
const source = fs.readFileSync(script, 'utf8');

test('WAL archive contract is bounded, immutable, encrypted, and signature-committed', () => {
    assert.match(source, /pg_walfile_name\(pg_switch_wal\(\)\)/);
    assert.match(source, /\^\[A-F0-9\]\{24\}\$/);
    assert.match(source, /\\\.history/);
    assert.match(source, /\\\.backup/);
    assert.match(source, /gpg[\s\S]*--encrypt/);
    assert.match(source, /sign_backup_manifest/);
    assert.match(source, /copyto[\s\S]*db\/wal/);
    assert.match(source, /copyto[\s\S]*manifests\/wal/);
    assert.match(source, /--immutable/);
    assert.match(source, /manifest\.json\.asc[\s\S]*--immutable/);
    assert.match(source, /verify_local_wal_set/);
    assert.match(source, /current spool source/);
    assert.match(source, /--checksum --immutable/);
    assert.match(source, /\.source\.sha256/);
    assert.doesNotMatch(source, /rclone[^\n]*(delete|purge)/);
    assert.match(source, /WAL_ARCHIVE_MAX_AGE_SECONDS:-3900/);
    assert.match(source, /trap cleanup EXIT/);
    assert.match(source, /trap 'exit 143' TERM/);
    assert.doesNotMatch(source, /trap cleanup EXIT HUP INT TERM/);
});

test('dry-run validates bucket identity and performs no provider call', () => {
    const result = spawnSync('bash', [script, '--archive', '--dry-run'], {
        encoding: 'utf8',
        env: {
            ...process.env,
            BACKUP_OFFSITE_MODE: 'b2',
            B2_BUCKET: 'neryth-backup-prod',
            B2_REMOTE_NAME: 'b2-backup',
        },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /DRY RUN/);
});

test('owner Mac mode refuses WAL provider writes before bucket access', () => {
    const result = spawnSync('bash', [script, '--archive', '--dry-run'], {
        encoding: 'utf8',
        env: {
            ...process.env,
            BACKUP_OFFSITE_MODE: 'owner-mac-pull',
            B2_BUCKET: 'configured-private-bucket',
        },
    });
    assert.equal(result.status, 78);
    assert.match(result.stderr, /WAL provider archival is disabled unless BACKUP_OFFSITE_MODE=b2/);
});

test('status fails closed for stale evidence', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-wal-status-'));
    const state = path.join(root, 'state');
    fs.mkdirSync(state, { mode: 0o700 });
    fs.writeFileSync(path.join(state, 'last-wal-archive.json'), JSON.stringify({
        version: 1,
        completed_epoch: 1,
    }), { mode: 0o600 });
    const result = spawnSync('bash', [script, '--status'], {
        encoding: 'utf8',
        env: {
            ...process.env,
            NERYTH_STATE_DIR: state,
            WAL_ARCHIVE_MAX_AGE_SECONDS: '3900',
        },
    });
    fs.rmSync(root, { recursive: true, force: true });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /stale/);
});

test('every spooled file is archived in one run even when docker reads stdin', () => {
    // Runs the real archive loop with stubbed tools; a stub that drains stdin (like `docker compose exec`)
    // used to swallow the here-string and end the loop after the first file.
    const loop = source.match(/last_wal=""\nlast_hash=""\n(?:#[^\n]*\n)?while IFS= read -r archive_name[\s\S]*?\ndone [^\n]*\n/);
    assert.ok(loop, 'archive loop not found');
    const names = source.match(/is_safe_wal_name\(\) \{[\s\S]*?\n\}\n\nis_safe_archive_name\(\) \{[\s\S]*?\n\}\n/);
    assert.ok(names, 'name validators not found');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-wal-loop-'));
    const harness = path.join(root, 'harness.sh');
    fs.writeFileSync(harness, `set -euo pipefail
${names[0]}
WAL_LOCAL_DIR="${root.replace(/\\/g, '/')}/local"; mkdir -p "$WAL_LOCAL_DIR"
COMPOSE_FILE=x; WAL_CONTAINER_DIR=/spool; RCLONE_CONTRACT=x; B2_REMOTE_NAME=r; B2_BUCKET=b
encryption_fingerprint=F; BACKUP_SIGNING_FINGERPRINT=F; PLAIN_TEMP=""
UPLOADS="${root.replace(/\\/g, '/')}/uploads.log"; : > "$UPLOADS"
docker() { cat > /dev/null; case " $* " in *" cat "*) printf 'wal-bytes';; esac; }
gpg() { while [ "$#" -gt 0 ]; do [ "$1" != -o ] || printf 'cipher' > "$2"; shift; done; }
rclone() { cat > /dev/null; case "$5" in r:b/db/wal/*) echo "$5" >> "$UPLOADS";; esac; }
_backup_manifest_sha256() { echo aaaa; }
sign_backup_manifest() { : > "$2"; }
wal_names=$'000000010000000000000001\\n000000010000000000000002'
${loop[0]}
echo "last=$last_wal"
`);
    const result = spawnSync('bash', [harness], { encoding: 'utf8', input: '' });
    const uploads = fs.readFileSync(path.join(root, 'uploads.log'), 'utf8').trim().split('\n');
    fs.rmSync(root, { recursive: true, force: true });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(uploads, [
        'r:b/db/wal/000000010000000000000001.gpg',
        'r:b/db/wal/000000010000000000000002.gpg',
    ]);
    assert.match(result.stdout, /last=000000010000000000000002/);
});
