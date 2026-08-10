const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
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
    assert.match(source, /verify_legacy_local_wal_set/);
    assert.match(source, /SELECT system_identifier::text FROM pg_control_system/);
    assert.match(source, /db\/wal\/\$\{cluster_system_identifier\}/);
    assert.match(source, /manifests\/wal\/\$\{cluster_system_identifier\}/);
    assert.match(source, /\.version == 2/);
    assert.match(source, /\.cluster\.system_identifier/);
    assert.match(source, /legacy-v1-quarantine/);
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
        version: 2,
        cluster: { system_identifier: '123' },
        completed_at: '1970-01-01T00:00:01Z',
        completed_epoch: 1,
        segment: '000000010000000000000098',
        cipher_sha256: '0'.repeat(64),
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

const pinnedSigner = 'A'.repeat(40);
const recipient = 'B'.repeat(40);
const retiredSigner = 'C'.repeat(40);
const archiveName = '000000010000000000000098';

function hash(contents) {
    return crypto.createHash('sha256').update(contents).digest('hex');
}

function writeExecutable(file, contents) {
    fs.writeFileSync(file, contents, { mode: 0o700 });
}

function createWalHarness({
    systemIdentifier,
    providerRoot,
    legacy = 'none',
} = {}) {
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-wal-v2-'));
    const scripts = path.join(project, 'scripts');
    const libraries = path.join(scripts, 'lib');
    const bin = path.join(project, 'bin');
    const state = path.join(project, 'state');
    const walLocal = path.join(project, 'backups', 'wal');
    const spool = path.join(project, 'spool');
    const remote = providerRoot ?? fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-wal-provider-'));
    const ownsProvider = providerRoot == null;
    const rcloneLog = path.join(project, 'rclone.log');
    const plaintext = Buffer.from(`cluster:${systemIdentifier}:wal:${archiveName}\n`);
    fs.mkdirSync(libraries, { recursive: true });
    fs.mkdirSync(bin);
    fs.mkdirSync(state, { mode: 0o700 });
    fs.mkdirSync(walLocal, { recursive: true, mode: 0o700 });
    fs.mkdirSync(spool);
    fs.writeFileSync(path.join(spool, archiveName), plaintext);
    fs.copyFileSync(script, path.join(scripts, 'wal-archive.sh'));
    fs.chmodSync(path.join(scripts, 'wal-archive.sh'), 0o700);
    fs.writeFileSync(path.join(project, 'docker-compose.prod.yml'), 'services: {}\n');
    fs.writeFileSync(path.join(project, '.env'), [
        'B2_BUCKET=neryth-private-backup',
        'B2_REMOTE_NAME=b2-backup',
        `BACKUP_GPG_RECIPIENT=${recipient}`,
        `BACKUP_SIGNING_FINGERPRINT=${pinnedSigner}`,
        'POSTGRES_USER=postgres',
        'POSTGRES_DB=neryth',
    ].join('\n') + '\n', { mode: 0o600 });
    fs.writeFileSync(path.join(libraries, 'b2-lifecycle.sh'), `
pin_b2_rclone_contract() { : > "$2"; }
verify_b2_immutable_backup_policy() { return 0; }
`);
    fs.writeFileSync(path.join(libraries, 'backup-manifest.sh'), `
resolve_backup_encryption_recipient() { printf '%s\\t%s\\n' '${recipient}' '${recipient}'; }
_backup_manifest_sha256() { sha256sum -- "$1" | awk '{print $1}'; }
sign_backup_manifest() { printf '%s\\n' '${pinnedSigner}' > "$2"; chmod 600 "$2"; }
`);

    writeExecutable(path.join(bin, 'flock'), '#!/bin/sh\nexit 0\n');
    writeExecutable(path.join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
    writeExecutable(path.join(bin, 'gpg'), `#!/usr/bin/env bash
set -euo pipefail
case " $* " in
  *' --list-secret-keys '*) exit 0 ;;
  *' --verify '*)
    while [ "$1" != --verify ]; do shift; done
    signer=$(tr -d '[:space:]' < "$2")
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
  *'SELECT system_identifier::text FROM pg_control_system();'*) printf '%s\\n' "$CLUSTER_SYSTEM_IDENTIFIER" ;;
  *'pg_logical_emit_message'*) printf '%s\\n' "$ARCHIVE_NAME" ;;
  *' test -f '*) target="\${!#}"; [ -f "$SPOOL_ROOT/$(basename "$target")" ] ;;
  *' find '*) for file in "$SPOOL_ROOT"/*; do [ -f "$file" ] && basename "$file"; done ;;
  *' cat '*) target="\${!#}"; cat "$SPOOL_ROOT/$(basename "$target")" ;;
  *' rm -f -- '*) target="\${!#}"; rm -f -- "$SPOOL_ROOT/$(basename "$target")" ;;
  *) printf 'unexpected docker call: %s\\n' "$*" >&2; exit 92 ;;
esac
`);
    writeExecutable(path.join(bin, 'rclone'), `#!/usr/bin/env bash
set -euo pipefail
if [ "\${1:-}" = --config ]; then shift 2; fi
[ "\${1:-}" = copyto ] || { printf 'unexpected rclone call: %s\\n' "$*" >&2; exit 93; }
source_path="$2"
remote_path="$3"
relative="\${remote_path#*:neryth-private-backup/}"
target="$PROVIDER_ROOT/$relative"
mkdir -p "$(dirname "$target")"
if [ -e "$target" ]; then
  cmp -s "$source_path" "$target" || { printf 'immutable collision: %s\\n' "$relative" >&2; exit 94; }
else
  cp "$source_path" "$target"
fi
printf '%s\\n' "$relative" >> "$RCLONE_LOG"
`);

    if (legacy !== 'none') {
        const legacyCipher = legacy === 'wrong-source'
            ? Buffer.from('cipher-from-a-different-cluster\n') : plaintext;
        fs.writeFileSync(path.join(walLocal, `${archiveName}.gpg`), legacyCipher);
        if (legacy !== 'partial') {
            const sourceForManifest = legacy === 'wrong-source'
                ? Buffer.from('different-spool-source\n') : plaintext;
            const manifest = {
                version: 1,
                kind: 'postgresql-wal',
                segment: archiveName,
                created_at: '2020-01-01T00:00:00Z',
                source: { sha256: hash(sourceForManifest), bytes: sourceForManifest.length },
                artifact: {
                    path: `db/wal/${archiveName}.gpg`,
                    sha256: hash(legacyCipher),
                    bytes: legacyCipher.length,
                },
            };
            fs.writeFileSync(path.join(walLocal, `${archiveName}.manifest.json`), `${JSON.stringify(manifest)}\n`);
            const legacySigner = legacy === 'wrong-signer' ? retiredSigner : pinnedSigner;
            fs.writeFileSync(path.join(walLocal, `${archiveName}.manifest.json.asc`), `${legacySigner}\n`);
        }
    }

    const env = {
        ...process.env,
        ARCHIVE_NAME: archiveName,
        CLUSTER_SYSTEM_IDENTIFIER: systemIdentifier,
        HOME: project,
        NERYTH_STATE_DIR: state,
        PATH: `${bin}:${process.env.PATH}`,
        PROVIDER_ROOT: remote,
        RCLONE_LOG: rcloneLog,
        SPOOL_ROOT: spool,
    };
    const bashMapfileShim = `
mapfile() {
  [ "$1" = -t ] || return 2
  target="$2"
  eval "$target=()"
  while IFS= read -r line; do eval "$target+=(\\"\\$line\\")"; done
}
export -f mapfile
exec bash "$@"
`;
    return {
        project,
        provider: remote,
        rcloneLog,
        state,
        run(mode = '--archive') {
            return spawnSync('bash', ['-c', bashMapfileShim, 'wal-harness',
                path.join(scripts, 'wal-archive.sh'), mode,
            ], { cwd: project, encoding: 'utf8', env });
        },
        cleanup() {
            fs.rmSync(project, { recursive: true, force: true });
            if (ownsProvider) fs.rmSync(remote, { recursive: true, force: true });
        },
    };
}

test('two PostgreSQL clusters can archive the same WAL name without immutable collision', () => {
    const provider = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-wal-shared-provider-'));
    const first = createWalHarness({ systemIdentifier: '111', providerRoot: provider });
    const second = createWalHarness({ systemIdentifier: '222', providerRoot: provider });
    try {
        for (const harness of [first, second]) {
            const result = harness.run();
            assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        }
        for (const systemIdentifier of ['111', '222']) {
            const manifestPath = path.join(provider,
                `manifests/wal/${systemIdentifier}/${archiveName}.manifest.json`);
            const artifactPath = path.join(provider, `db/wal/${systemIdentifier}/${archiveName}.gpg`);
            assert.equal(fs.existsSync(manifestPath), true);
            assert.equal(fs.existsSync(artifactPath), true);
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            assert.equal(manifest.version, 2);
            assert.equal(manifest.cluster.system_identifier, systemIdentifier);
            assert.equal(manifest.artifact.path, `db/wal/${systemIdentifier}/${archiveName}.gpg`);
        }
        assert.equal(fs.existsSync(path.join(provider, `db/wal/${archiveName}.gpg`)), false);
    } finally {
        first.cleanup();
        second.cleanup();
        fs.rmSync(provider, { recursive: true, force: true });
    }
});

test('verified local v1 retry triplet is re-encrypted as v2 and quarantined only after commit', () => {
    const harness = createWalHarness({ systemIdentifier: '333', legacy: 'valid' });
    try {
        const result = harness.run();
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        const quarantine = path.join(harness.project, 'backups', 'wal',
            'legacy-v1-quarantine', '333');
        for (const suffix of ['.gpg', '.manifest.json', '.manifest.json.asc']) {
            assert.equal(fs.existsSync(path.join(quarantine, `${archiveName}${suffix}`)), true);
            assert.equal(fs.existsSync(path.join(harness.project, 'backups', 'wal', `${archiveName}${suffix}`)), false);
        }
        assert.equal(fs.existsSync(path.join(harness.provider, `db/wal/${archiveName}.gpg`)), false);
        assert.equal(fs.existsSync(path.join(harness.provider, `db/wal/333/${archiveName}.gpg`)), true);
    } finally {
        harness.cleanup();
    }
});

for (const legacy of ['partial', 'wrong-source', 'wrong-signer']) {
    test(`legacy local WAL cache fails closed before provider writes when ${legacy}`, () => {
        const harness = createWalHarness({ systemIdentifier: '444', legacy });
        try {
            const result = harness.run();
            assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
            assert.match(result.stderr, /legacy|incomplete|spool source/i);
            const providerEntries = fs.readdirSync(harness.provider);
            assert.deepEqual(providerEntries, []);
        } finally {
            harness.cleanup();
        }
    });
}

test('status rejects a fresh marker copied from another PostgreSQL cluster', () => {
    const harness = createWalHarness({ systemIdentifier: '555' });
    try {
        const archive = harness.run();
        assert.equal(archive.status, 0, `${archive.stdout}\n${archive.stderr}`);
        const healthy = harness.run('--status');
        assert.equal(healthy.status, 0, `${healthy.stdout}\n${healthy.stderr}`);

        const markerPath = path.join(harness.state, 'last-wal-archive.json');
        const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
        marker.cluster.system_identifier = '556';
        fs.writeFileSync(markerPath, `${JSON.stringify(marker)}\n`, { mode: 0o600 });
        const copied = harness.run('--status');
        assert.equal(copied.status, 1, `${copied.stdout}\n${copied.stderr}`);
        assert.match(copied.stderr, /different PostgreSQL cluster/);
    } finally {
        harness.cleanup();
    }
});
