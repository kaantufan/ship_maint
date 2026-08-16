const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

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
    assert.match(source, /trap cleanup EXIT/);
    assert.match(source, /trap 'exit 143' TERM/);
    assert.doesNotMatch(source, /trap cleanup EXIT HUP INT TERM/);
});

test('PITR base dry-run is provider-safe', () => {
    const result = spawnSync('bash', [script, '--dry-run'], {
        encoding: 'utf8',
        env: { ...process.env, BACKUP_OFFSITE_MODE: 'b2', B2_BUCKET: 'neryth-backup-prod' },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /DRY RUN/);
});

test('owner Mac mode refuses PITR provider writes before bucket access', () => {
    const result = spawnSync('bash', [script, '--dry-run'], {
        encoding: 'utf8',
        env: {
            ...process.env,
            BACKUP_OFFSITE_MODE: 'owner-mac-pull',
            B2_BUCKET: 'configured-private-bucket',
        },
    });
    assert.equal(result.status, 78);
    assert.match(result.stderr, /PITR provider backup is disabled unless BACKUP_OFFSITE_MODE=b2/);
});
