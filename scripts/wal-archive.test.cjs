const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const script = path.join(__dirname, 'wal-archive.sh');
const source = fs.readFileSync(script, 'utf8');

test('WAL archive contract is bounded, immutable, encrypted, and signature-committed', () => {
    const emitIndex = source.indexOf("pg_catalog.pg_logical_emit_message(");
    const switchIndex = source.indexOf("pg_catalog.pg_walfile_name(pg_catalog.pg_switch_wal())");
    assert.notEqual(emitIndex, -1);
    assert.notEqual(switchIndex, -1);
    assert.ok(emitIndex < switchIndex, 'idle databases must emit WAL before switching the segment');
    assert.match(source, /WITH emitted AS MATERIALIZED/);
    assert.match(source, /false, 'neryth-wal-archive', 'archive-boundary'/);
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
    assert.match(source, /mapfile -t wal_names/);
    assert.match(source, /for archive_name in "\$\{wal_names\[@\]\}"/);
    assert.doesNotMatch(source, /done <<< "\$wal_names"/);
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
            B2_BUCKET: 'neryth-backup-prod',
            B2_REMOTE_NAME: 'b2-backup',
        },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /DRY RUN/);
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
