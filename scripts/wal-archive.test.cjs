const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const script = path.join(__dirname, 'wal-archive.sh');
const source = fs.readFileSync(script, 'utf8');

test('WAL archive contract is cluster-bound, immutable, and fail-closed for flat v1 cache', () => {
    const emitIndex = source.indexOf('pg_catalog.pg_logical_emit_message(');
    const switchIndex = source.indexOf('pg_catalog.pg_walfile_name(pg_catalog.pg_switch_wal())');
    const commitLoopIndex = source.indexOf('for archive_name in "${archive_names_to_commit[@]}"');
    const quarantineIndex = source.lastIndexOf('\ncreate_quarantine_journal\n');
    const lockIndex = source.indexOf('flock -n 7');
    const resumeIndex = source.indexOf('\nresume_quarantine_journal\n');
    const providerIndex = source.indexOf('\npin_b2_rclone_contract ');
    const classificationIndex = source.indexOf('\nlegacy_archive_names=()');
    assert.notEqual(emitIndex, -1);
    assert.notEqual(switchIndex, -1);
    assert.ok(emitIndex < switchIndex, 'idle databases must emit WAL before switching the segment');
    assert.ok(commitLoopIndex < quarantineIndex, 'legacy evidence moves only after the v2 batch');
    assert.ok(lockIndex < resumeIndex && resumeIndex < providerIndex && resumeIndex < classificationIndex,
        'an incomplete quarantine journal must resume after the lock and before provider access or classification');
    assert.match(source, /WITH emitted AS MATERIALIZED/);
    assert.match(source, /false, 'neryth-wal-archive', 'archive-boundary'/);
    assert.match(source, /\^\[A-F0-9\]\{24\}\$/);
    assert.match(source, /\\\.history/);
    assert.match(source, /\\\.backup/);
    assert.match(source, /gpg[\s\S]*--encrypt/);
    assert.match(source, /--decrypt/);
    assert.match(source, /sign_backup_manifest/);
    assert.match(source, /copyto[\s\S]*db\/wal/);
    assert.match(source, /copyto[\s\S]*manifests\/wal/);
    assert.match(source, /--immutable/);
    assert.match(source, /verify_local_wal_set/);
    assert.match(source, /verify_legacy_local_wal_metadata/);
    assert.match(source, /verify_identical_files/);
    assert.match(source, /WAL_LEGACY_SOURCE_SIGNING_FINGERPRINT/);
    assert.match(source, /legacy-v1-target-committed-quarantine/);
    assert.match(source, /legacy-v1-source-quarantine/);
    assert.match(source, /legacy-wal-quarantine-journal/);
    assert.match(source, /resume_quarantine_journal/);
    assert.match(source, /Legacy WAL quarantine journal must be owner-owned and mode 0600/);
    assert.match(source, /file_device "\$WAL_LOCAL_DIR"/);
    assert.match(source, /SELECT system_identifier::text FROM pg_control_system/);
    assert.match(source, /db\/wal\/\$\{cluster_system_identifier\}\//);
    assert.match(source, /manifests\/wal\/\$\{cluster_system_identifier\}\//);
    assert.match(source, /\.version == 2/);
    assert.match(source, /\.cluster\.system_identifier/);
    assert.match(source, /--checksum --immutable/);
    assert.match(source, /\.source\.sha256/);
    assert.match(source, /mapfile -t wal_names/);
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
const sourceSigner = 'C'.repeat(40);
const unknownSigner = 'D'.repeat(40);
const archiveName = '000000010000000000000098';
const decryptArchive = '000000010000000000000090';
const committedArchive = '000000010000000000000091';
const sourceArchive = '000000010000000000000092';
const nextArchive = '000000010000000000000099';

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
    pinSourceSigner = false,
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
    const envLines = [
        'B2_BUCKET=neryth-private-backup',
        'B2_REMOTE_NAME=b2-backup',
        `BACKUP_GPG_RECIPIENT=${recipient}`,
        `BACKUP_SIGNING_FINGERPRINT=${pinnedSigner}`,
        'POSTGRES_USER=postgres',
        'POSTGRES_DB=neryth',
    ];
    if (pinSourceSigner) envLines.push(`WAL_LEGACY_SOURCE_SIGNING_FINGERPRINT=${sourceSigner}`);
    fs.writeFileSync(path.join(project, '.env'), `${envLines.join('\n')}\n`, { mode: 0o600 });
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
    case "$(head -c 13 "$input")" in
      UNDECRYPTABLE) rm -f -- "$output"; exit 2 ;;
    esac
    cp "$input" "$output"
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
  *) printf 'unexpected gpg call\\n' >&2; exit 91 ;;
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
  *) printf 'unexpected docker call\\n' >&2; exit 92 ;;
esac
`);
    writeExecutable(path.join(bin, 'rclone'), `#!/usr/bin/env bash
set -euo pipefail
if [ "\${1:-}" = --config ]; then shift 2; fi
[ "\${1:-}" = copyto ] || { printf 'unexpected rclone call\\n' >&2; exit 93; }
source_path="$2"
destination_path="$3"
if [[ "$source_path" == *':neryth-private-backup/'* ]]; then
  relative="\${source_path#*:neryth-private-backup/}"
  provider_source="$PROVIDER_ROOT/$relative"
  [ -f "$provider_source" ] || exit 95
  mkdir -p "$(dirname "$destination_path")"
  cp "$provider_source" "$destination_path"
  printf 'READ %s\\n' "$relative" >> "$RCLONE_LOG"
else
  relative="\${destination_path#*:neryth-private-backup/}"
  target="$PROVIDER_ROOT/$relative"
  if [ -n "\${FAIL_WRITE_MATCH:-}" ] && [[ "$relative" == *"$FAIL_WRITE_MATCH"* ]]; then
    exit 96
  fi
  mkdir -p "$(dirname "$target")"
  if [ -e "$target" ]; then
    cmp -s "$source_path" "$target" || { printf 'immutable collision\\n' >&2; exit 94; }
  else
    cp "$source_path" "$target"
  fi
  printf 'WRITE %s\\n' "$relative" >> "$RCLONE_LOG"
fi
`);
    writeExecutable(path.join(bin, 'mv'), `#!/usr/bin/env bash
set -euo pipefail
quarantine_move=false
if [ "\${1:-}" = -- ] && [ "$#" -eq 3 ] && [ "$(dirname "$2")" = "$WAL_LOCAL_ROOT" ]; then
  case "$(basename "$2")" in
    [A-F0-9]*.gpg|[A-F0-9]*.manifest.json|[A-F0-9]*.manifest.json.asc) quarantine_move=true ;;
  esac
fi
/bin/mv "$@"
if [ "$quarantine_move" = true ]; then
  count=0
  [ ! -f "$QUARANTINE_MOVE_STATE" ] || count=$(cat "$QUARANTINE_MOVE_STATE")
  count=$((count + 1))
  printf '%s\\n' "$count" > "$QUARANTINE_MOVE_STATE"
  if [ -n "\${SIGNAL_QUARANTINE_MOVE_AT:-}" ] && [ "$count" -eq "$SIGNAL_QUARANTINE_MOVE_AT" ]; then
    kill -TERM "$PPID"
    exit 143
  fi
  if [ -n "\${FAIL_QUARANTINE_MOVE_AT:-}" ] && [ "$count" -eq "$FAIL_QUARANTINE_MOVE_AT" ]; then
    exit 97
  fi
fi
`);

    function addSpool(name, contents) {
        fs.writeFileSync(path.join(spool, name), contents);
    }

    function removeSpool(name) {
        fs.rmSync(path.join(spool, name), { force: true });
    }

    function addLegacy({
        name = archiveName,
        cipher = plaintext,
        manifestSource = cipher,
        signer = pinnedSigner,
        partial = false,
        extraManifestField = false,
    } = {}) {
        const cipherPath = path.join(walLocal, `${name}.gpg`);
        const manifestPath = path.join(walLocal, `${name}.manifest.json`);
        const signaturePath = `${manifestPath}.asc`;
        fs.writeFileSync(cipherPath, cipher, { mode: 0o600 });
        if (!partial) {
            const manifest = {
                version: 1,
                kind: 'postgresql-wal',
                segment: name,
                created_at: '2020-01-01T00:00:00Z',
                source: { sha256: hash(manifestSource), bytes: manifestSource.length },
                artifact: {
                    path: `db/wal/${name}.gpg`,
                    sha256: hash(cipher),
                    bytes: cipher.length,
                },
            };
            if (extraManifestField) manifest.cluster = { system_identifier: 'source-only' };
            fs.writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`, { mode: 0o600 });
            fs.writeFileSync(signaturePath, `${signer}\n`, { mode: 0o600 });
        }
        return { cipherPath, manifestPath, signaturePath };
    }

    function seedRemoteLegacy(name, { drift = 'none' } = {}) {
        const localCipher = path.join(walLocal, `${name}.gpg`);
        const localManifest = path.join(walLocal, `${name}.manifest.json`);
        const localSignature = `${localManifest}.asc`;
        const remoteCipher = path.join(remote, 'db', 'wal', `${name}.gpg`);
        const remoteManifest = path.join(remote, 'manifests', 'wal', `${name}.manifest.json`);
        const remoteSignature = `${remoteManifest}.asc`;
        fs.mkdirSync(path.dirname(remoteCipher), { recursive: true });
        fs.mkdirSync(path.dirname(remoteManifest), { recursive: true });
        fs.copyFileSync(localCipher, remoteCipher);
        fs.copyFileSync(localManifest, remoteManifest);
        fs.copyFileSync(localSignature, remoteSignature);
        if (drift === 'cipher') fs.appendFileSync(remoteCipher, 'remote-drift\n');
        if (drift === 'manifest') fs.appendFileSync(remoteManifest, ' ');
        if (drift === 'signature') fs.appendFileSync(remoteSignature, `${unknownSigner}\n`);
    }

    if (legacy === 'valid') {
        addLegacy();
    } else if (legacy === 'partial') {
        addLegacy({ partial: true });
    } else if (legacy === 'wrong-source') {
        addLegacy({ manifestSource: Buffer.from('different-spool-source\n') });
    } else if (legacy === 'wrong-signer') {
        addLegacy({ signer: unknownSigner });
    }

    const env = {
        ...process.env,
        ARCHIVE_NAME: archiveName,
        CLUSTER_SYSTEM_IDENTIFIER: systemIdentifier,
        FAIL_WRITE_MATCH: '',
        FAIL_QUARANTINE_MOVE_AT: '',
        HOME: project,
        NERYTH_STATE_DIR: state,
        PATH: `${bin}:${process.env.PATH}`,
        PROVIDER_ROOT: remote,
        QUARANTINE_MOVE_STATE: path.join(project, 'quarantine-move-count'),
        RCLONE_LOG: rcloneLog,
        SIGNAL_QUARANTINE_MOVE_AT: '',
        SPOOL_ROOT: spool,
        WAL_LOCAL_ROOT: walLocal,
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
        walLocal,
        addLegacy,
        addSpool,
        removeSpool,
        seedRemoteLegacy,
        failWriteMatching(value) {
            env.FAIL_WRITE_MATCH = value;
        },
        failQuarantineMoveAt(value) {
            env.FAIL_QUARANTINE_MOVE_AT = String(value);
            env.SIGNAL_QUARANTINE_MOVE_AT = '';
        },
        signalQuarantineMoveAt(value) {
            env.SIGNAL_QUARANTINE_MOVE_AT = String(value);
            env.FAIL_QUARANTINE_MOVE_AT = '';
        },
        clearQuarantineMoveInterruption() {
            env.FAIL_QUARANTINE_MOVE_AT = '';
            env.SIGNAL_QUARANTINE_MOVE_AT = '';
        },
        setArchiveName(value) {
            env.ARCHIVE_NAME = value;
        },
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

function expectNoClusterV2Writes(harness, systemIdentifier) {
    assert.equal(fs.existsSync(path.join(harness.provider, 'db', 'wal', systemIdentifier)), false);
    assert.equal(fs.existsSync(path.join(harness.provider, 'manifests', 'wal', systemIdentifier)), false);
}

function expectTriplet(directory, name, exists = true) {
    for (const suffix of ['.gpg', '.manifest.json', '.manifest.json.asc']) {
        assert.equal(fs.existsSync(path.join(directory, `${name}${suffix}`)), exists);
    }
}

function rcloneLogLines(harness) {
    return fs.existsSync(harness.rcloneLog)
        ? fs.readFileSync(harness.rcloneLog, 'utf8').trim().split(/\r?\n/).filter(Boolean)
        : [];
}

function prepareInterruptedQuarantine(systemIdentifier, moveNumber = 1) {
    const harness = createWalHarness({ systemIdentifier, legacy: 'valid' });
    harness.failQuarantineMoveAt(moveNumber);
    const interrupted = harness.run();
    assert.notEqual(interrupted.status, 0, `${interrupted.stdout}\n${interrupted.stderr}`);
    harness.clearQuarantineMoveInterruption();
    const journal = path.join(harness.walLocal, '.legacy-v1-quarantine-journal.json');
    assert.equal(fs.existsSync(journal), true);
    assert.equal(fs.statSync(journal).mode & 0o777, 0o600);
    return { harness, journal };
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

test('target-signed v1 triplet with matching spool is migrated and quarantined after v2 commit', () => {
    const harness = createWalHarness({ systemIdentifier: '333', legacy: 'valid' });
    try {
        const result = harness.run();
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        expectTriplet(path.join(harness.walLocal, 'legacy-v1-quarantine', '333'), archiveName);
        expectTriplet(harness.walLocal, archiveName, false);
        assert.equal(fs.existsSync(path.join(harness.provider, `db/wal/${archiveName}.gpg`)), false);
        assert.equal(fs.existsSync(path.join(harness.provider, `db/wal/333/${archiveName}.gpg`)), true);
    } finally {
        harness.cleanup();
    }
});

test('target-signed no-spool v1 triplet decrypts, verifies source, and migrates to v2', () => {
    const harness = createWalHarness({ systemIdentifier: '334' });
    const plain = Buffer.from('recoverable-old-target-wal\n');
    harness.addLegacy({ name: decryptArchive, cipher: plain, manifestSource: plain });
    try {
        const result = harness.run();
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.equal(fs.existsSync(path.join(harness.provider,
            `db/wal/334/${decryptArchive}.gpg`)), true);
        assert.equal(fs.existsSync(path.join(harness.provider,
            `db/wal/${decryptArchive}.gpg`)), false);
        expectTriplet(path.join(harness.walLocal, 'legacy-v1-quarantine', '334'), decryptArchive);
    } finally {
        harness.cleanup();
    }
});

test('decryptable no-spool v1 cache with a wrong signed source hash fails before v2 writes', () => {
    const harness = createWalHarness({ systemIdentifier: '3341' });
    harness.addLegacy({
        name: decryptArchive,
        cipher: Buffer.from('decrypts-but-is-not-the-signed-source\n'),
        manifestSource: Buffer.from('different-signed-source\n'),
    });
    try {
        const result = harness.run();
        assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stderr, /plaintext source/);
        expectNoClusterV2Writes(harness, '3341');
        expectTriplet(harness.walLocal, decryptArchive);
    } finally {
        harness.cleanup();
    }
});

test('no decrypt key uses exact immutable flat readback and never publishes target v2', () => {
    const harness = createWalHarness({ systemIdentifier: '335' });
    const cipher = Buffer.from('UNDECRYPTABLE-target-ciphertext\n');
    const originalSource = Buffer.from('old-target-plaintext-not-on-host\n');
    harness.addLegacy({ name: committedArchive, cipher, manifestSource: originalSource });
    harness.seedRemoteLegacy(committedArchive);
    try {
        const result = harness.run();
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.equal(fs.existsSync(path.join(harness.provider,
            `db/wal/335/${committedArchive}.gpg`)), false);
        const quarantine = path.join(harness.walLocal,
            'legacy-v1-target-committed-quarantine', pinnedSigner);
        expectTriplet(quarantine, committedArchive);
        assert.match(fs.readFileSync(harness.rcloneLog, 'utf8'),
            new RegExp(`READ db/wal/${committedArchive}\\.gpg`));
    } finally {
        harness.cleanup();
    }
});

for (const remoteState of ['missing', 'cipher-drift', 'manifest-drift', 'signature-drift']) {
    test(`unavailable decrypt fails before v2 writes when remote flat set is ${remoteState}`, () => {
        const harness = createWalHarness({ systemIdentifier: '336' });
        const cipher = Buffer.from('UNDECRYPTABLE-target-ciphertext\n');
        harness.addLegacy({
            name: committedArchive,
            cipher,
            manifestSource: Buffer.from('unavailable-plaintext\n'),
        });
        if (remoteState !== 'missing') {
            harness.seedRemoteLegacy(committedArchive, { drift: remoteState.replace('-drift', '') });
        }
        try {
            const result = harness.run();
            assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
            assert.match(result.stderr, /remote legacy WAL|signature|manifest/i);
            expectNoClusterV2Writes(harness, '336');
            expectTriplet(harness.walLocal, committedArchive);
        } finally {
            harness.cleanup();
        }
    });
}

test('source-signed complete cache is verified with a distinct public-key pin and quarantined', () => {
    const harness = createWalHarness({ systemIdentifier: '337', pinSourceSigner: true });
    const cipher = Buffer.from('source-cluster-ciphertext\n');
    harness.addLegacy({ name: sourceArchive, cipher, manifestSource: cipher, signer: sourceSigner });
    try {
        const result = harness.run();
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.equal(fs.existsSync(path.join(harness.provider,
            `db/wal/337/${sourceArchive}.gpg`)), false);
        expectTriplet(path.join(harness.walLocal,
            'legacy-v1-source-quarantine', sourceSigner), sourceArchive);
    } finally {
        harness.cleanup();
    }
});

test('fixed legacy cache cap counts triplets once, accepts 256, and rejects 257 before every provider call', () => {
    const nameFor = (index) => index.toString(16).padStart(24, '0').toUpperCase();
    const accepted = createWalHarness({ systemIdentifier: '3371', pinSourceSigner: true });
    for (let index = 0; index < 256; index += 1) {
        accepted.addLegacy({ name: nameFor(index), cipher: Buffer.from(`source-${index}\n`), manifestSource: Buffer.from(`source-${index}\n`), signer: sourceSigner });
    }
    try {
        const result = accepted.run();
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.equal(rcloneLogLines(accepted).filter((line) => line.startsWith('READ ')).length, 0);
    } finally {
        accepted.cleanup();
    }

    const rejected = createWalHarness({ systemIdentifier: '3372', pinSourceSigner: true });
    for (let index = 0; index < 257; index += 1) {
        rejected.addLegacy({ name: nameFor(index), cipher: Buffer.from(`source-${index}\n`), manifestSource: Buffer.from(`source-${index}\n`), signer: sourceSigner });
    }
    try {
        const result = rejected.run();
        assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stderr, /fixed 256-set safety cap/);
        assert.deepEqual(rcloneLogLines(rejected), []);
        expectNoClusterV2Writes(rejected, '3372');
    } finally {
        rejected.cleanup();
    }
});

test('mixed target-decrypt, target-committed, and source-signed cache is classified without collision', () => {
    const harness = createWalHarness({ systemIdentifier: '338', pinSourceSigner: true });
    const decryptPlain = Buffer.from('decryptable-target-cache\n');
    harness.addLegacy({ name: decryptArchive, cipher: decryptPlain, manifestSource: decryptPlain });
    harness.addLegacy({
        name: committedArchive,
        cipher: Buffer.from('UNDECRYPTABLE-committed-cache\n'),
        manifestSource: Buffer.from('unavailable-target-source\n'),
    });
    harness.seedRemoteLegacy(committedArchive);
    harness.addLegacy({
        name: sourceArchive,
        cipher: Buffer.from('source-cache\n'),
        manifestSource: Buffer.from('source-cache\n'),
        signer: sourceSigner,
    });
    try {
        const result = harness.run();
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.equal(fs.existsSync(path.join(harness.provider,
            `db/wal/338/${decryptArchive}.gpg`)), true);
        assert.equal(fs.existsSync(path.join(harness.provider,
            `db/wal/338/${committedArchive}.gpg`)), false);
        assert.equal(fs.existsSync(path.join(harness.provider,
            `db/wal/338/${sourceArchive}.gpg`)), false);
        expectTriplet(path.join(harness.walLocal, 'legacy-v1-quarantine', '338'), decryptArchive);
        expectTriplet(path.join(harness.walLocal,
            'legacy-v1-target-committed-quarantine', pinnedSigner), committedArchive);
        expectTriplet(path.join(harness.walLocal,
            'legacy-v1-source-quarantine', sourceSigner), sourceArchive);
    } finally {
        harness.cleanup();
    }
});

for (const legacy of ['partial', 'wrong-source', 'wrong-signer']) {
    test(`legacy local WAL cache fails before provider writes when ${legacy}`, () => {
        const harness = createWalHarness({ systemIdentifier: '444', legacy });
        try {
            const result = harness.run();
            assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
            assert.match(result.stderr, /legacy|incomplete|source/i);
            expectNoClusterV2Writes(harness, '444');
        } finally {
            harness.cleanup();
        }
    });
}

test('legacy cipher tamper fails before provider writes', () => {
    const harness = createWalHarness({ systemIdentifier: '445', legacy: 'valid' });
    fs.appendFileSync(path.join(harness.walLocal, `${archiveName}.gpg`), 'tamper\n');
    try {
        const result = harness.run();
        assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stderr, /ciphertext/);
        expectNoClusterV2Writes(harness, '445');
    } finally {
        harness.cleanup();
    }
});

test('source-signed cache without the distinct source pin fails before provider writes', () => {
    const harness = createWalHarness({ systemIdentifier: '446' });
    const cipher = Buffer.from('source-cache\n');
    harness.addLegacy({ name: sourceArchive, cipher, manifestSource: cipher, signer: sourceSigner });
    try {
        const result = harness.run();
        assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stderr, /explicitly pinned/);
        expectNoClusterV2Writes(harness, '446');
    } finally {
        harness.cleanup();
    }
});

test('mixed cluster metadata in a v1 manifest fails strict schema validation', () => {
    const harness = createWalHarness({ systemIdentifier: '447' });
    harness.addLegacy({ extraManifestField: true });
    try {
        const result = harness.run();
        assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stderr, /manifest/);
        expectNoClusterV2Writes(harness, '447');
    } finally {
        harness.cleanup();
    }
});

test('dangling symlinked legacy artifact fails before provider writes', () => {
    const harness = createWalHarness({ systemIdentifier: '448', legacy: 'valid' });
    const signature = path.join(harness.walLocal, `${archiveName}.manifest.json.asc`);
    fs.rmSync(signature);
    fs.symlinkSync(path.join(harness.walLocal, 'missing-signature-target'), signature);
    try {
        const result = harness.run();
        assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stderr, /unsafe|incomplete/);
        expectNoClusterV2Writes(harness, '448');
    } finally {
        harness.cleanup();
    }
});

test('legacy cache is not quarantined when the current v2 provider batch fails', () => {
    const harness = createWalHarness({ systemIdentifier: '449', pinSourceSigner: true });
    const cipher = Buffer.from('source-cache\n');
    harness.addLegacy({ name: sourceArchive, cipher, manifestSource: cipher, signer: sourceSigner });
    harness.failWriteMatching(`${archiveName}.manifest.json.asc`);
    try {
        const result = harness.run();
        assert.equal(result.status, 96, `${result.stdout}\n${result.stderr}`);
        expectTriplet(harness.walLocal, sourceArchive);
        expectTriplet(path.join(harness.walLocal,
            'legacy-v1-source-quarantine', sourceSigner), sourceArchive, false);
    } finally {
        harness.cleanup();
    }
});

for (const interruption of ['failure', 'signal']) {
    for (const moveNumber of [1, 2, 3]) {
        test(`quarantine journal resumes after ${interruption} following move ${moveNumber} without duplicate upload`, () => {
            const harness = createWalHarness({ systemIdentifier: `61${moveNumber}`, legacy: 'valid' });
            if (interruption === 'signal') harness.signalQuarantineMoveAt(moveNumber);
            else harness.failQuarantineMoveAt(moveNumber);
            try {
                const first = harness.run();
                assert.notEqual(first.status, 0, `${first.stdout}\n${first.stderr}`);
                const journal = path.join(harness.walLocal, '.legacy-v1-quarantine-journal.json');
                assert.equal(fs.existsSync(journal), true);
                assert.equal(fs.existsSync(path.join(harness.state, 'last-wal-archive.json')), false);
                const oldWritesBefore = rcloneLogLines(harness)
                    .filter((line) => line.startsWith('WRITE ') && line.includes(archiveName));
                assert.equal(oldWritesBefore.length, 3);

                harness.clearQuarantineMoveInterruption();
                harness.addSpool(nextArchive, Buffer.from(`cluster:61${moveNumber}:wal:${nextArchive}\n`));
                harness.setArchiveName(nextArchive);
                const resumed = harness.run();
                assert.equal(resumed.status, 0, `${resumed.stdout}\n${resumed.stderr}`);
                assert.equal(fs.existsSync(journal), false);
                expectTriplet(path.join(harness.walLocal, 'legacy-v1-quarantine', `61${moveNumber}`), archiveName);
                expectTriplet(harness.walLocal, archiveName, false);
                const oldWritesAfter = rcloneLogLines(harness)
                    .filter((line) => line.startsWith('WRITE ') && line.includes(archiveName));
                assert.equal(oldWritesAfter.length, 3, 'the previously committed segment must not upload twice');
                const marker = JSON.parse(fs.readFileSync(path.join(harness.state, 'last-wal-archive.json'), 'utf8'));
                assert.equal(marker.cluster.system_identifier, `61${moveNumber}`);
                assert.equal(marker.segment, nextArchive);
            } finally {
                harness.cleanup();
            }
        });
    }
}

test('journal recovery safely removes an exact duplicate source when destination already exists', () => {
    const { harness, journal } = prepareInterruptedQuarantine('620');
    const destination = path.join(harness.walLocal, 'legacy-v1-quarantine', '620', `${archiveName}.gpg`);
    const duplicateSource = path.join(harness.walLocal, `${archiveName}.gpg`);
    fs.copyFileSync(destination, duplicateSource, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(duplicateSource, 0o600);
    try {
        harness.addSpool(nextArchive, Buffer.from(`cluster:620:wal:${nextArchive}\n`));
        harness.setArchiveName(nextArchive);
        const resumed = harness.run();
        assert.equal(resumed.status, 0, `${resumed.stdout}\n${resumed.stderr}`);
        assert.equal(fs.existsSync(journal), false);
        assert.equal(fs.existsSync(duplicateSource), false);
        expectTriplet(path.dirname(destination), archiveName);
    } finally {
        harness.cleanup();
    }
});

for (const hostileState of ['mode', 'symlink', 'malformed', 'traversal', 'missing', 'both-drift']) {
    test(`quarantine journal fails before further provider writes for hostile ${hostileState} state`, () => {
        const { harness, journal } = prepareInterruptedQuarantine(`63${hostileState.length}`);
        const writesBefore = rcloneLogLines(harness).filter((line) => line.startsWith('WRITE ')).length;
        const destinationDirectory = path.join(harness.walLocal, 'legacy-v1-quarantine', `63${hostileState.length}`);
        if (hostileState === 'mode') {
            fs.chmodSync(journal, 0o644);
        } else if (hostileState === 'symlink') {
            const backup = `${journal}.backing`;
            fs.renameSync(journal, backup);
            fs.symlinkSync(backup, journal);
        } else if (hostileState === 'malformed') {
            fs.writeFileSync(journal, '{}\n');
        } else if (hostileState === 'traversal') {
            const payload = JSON.parse(fs.readFileSync(journal, 'utf8'));
            payload.sets[0].destination = '../escape';
            fs.writeFileSync(journal, `${JSON.stringify(payload)}\n`);
        } else if (hostileState === 'missing') {
            fs.rmSync(path.join(destinationDirectory, `${archiveName}.gpg`));
        } else {
            const destination = path.join(destinationDirectory, `${archiveName}.gpg`);
            const sourcePath = path.join(harness.walLocal, `${archiveName}.gpg`);
            fs.copyFileSync(destination, sourcePath);
            fs.chmodSync(sourcePath, 0o600);
            fs.appendFileSync(sourcePath, 'drift\n');
        }
        try {
            const result = harness.run();
            assert.notEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
            assert.match(result.stderr, /journal|quarantine/i);
            const writesAfter = rcloneLogLines(harness).filter((line) => line.startsWith('WRITE ')).length;
            assert.equal(writesAfter, writesBefore);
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
