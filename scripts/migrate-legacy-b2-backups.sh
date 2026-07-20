#!/bin/bash
# Migrate legacy plaintext B2 backup pairs to signed, encrypted recovery sets.
#
# Inventory is the default and is strictly read-only:
#   ./scripts/migrate-legacy-b2-backups.sh
#   ./scripts/migrate-legacy-b2-backups.sh --set YYYYMMDD_HHMMSS
#   ./scripts/migrate-legacy-b2-backups.sh --verify-only YYYYMMDD_HHMMSS
#   ./scripts/migrate-legacy-b2-backups.sh --verify-decrypted-equivalence YYYYMMDD_HHMMSS
#   ./scripts/migrate-legacy-b2-backups.sh --all

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
MANIFEST_LIBRARY="${SCRIPT_DIR}/lib/backup-manifest.sh"
B2_LIFECYCLE_LIBRARY="${SCRIPT_DIR}/lib/b2-lifecycle.sh"

if [ -L "$MANIFEST_LIBRARY" ] || [ ! -f "$MANIFEST_LIBRARY" ]; then
    echo "Signed backup manifest library is unavailable." >&2
    exit 1
fi
# shellcheck source=lib/backup-manifest.sh
source "$MANIFEST_LIBRARY"
if [ -L "$B2_LIFECYCLE_LIBRARY" ] || [ ! -f "$B2_LIFECYCLE_LIBRARY" ]; then
    echo "Immutable B2 policy library is unavailable." >&2
    exit 1
fi
# shellcheck source=lib/b2-lifecycle.sh
source "$B2_LIFECYCLE_LIBRARY"

if [ -f "${PROJECT_DIR}/.env" ]; then
    set -a
    # shellcheck disable=SC1091
    source "${PROJECT_DIR}/.env"
    set +a
fi

MODE=inventory
SET_ID=''
case "$#:${1:-}" in
    0:) ;;
    1:--all) MODE=all ;;
    2:--set) MODE=migrate; SET_ID="$2" ;;
    2:--verify-only) MODE=verify; SET_ID="$2" ;;
    2:--verify-decrypted-equivalence) MODE=equivalence; SET_ID="$2" ;;
    1:--help|1:-h)
        sed -n '2,8p' "$0"
        exit 0
        ;;
    *)
        echo "Usage: $0 [--set SET_ID | --verify-only SET_ID | --verify-decrypted-equivalence SET_ID | --all]" >&2
        exit 2
        ;;
esac

if [ -n "$SET_ID" ] && ! backup_manifest_validate_set_id "$SET_ID"; then
    echo "SET_ID must be an exact scheduled, predeploy, or legacy timestamp identifier." >&2
    exit 2
fi

B2_REMOTE_NAME="${B2_REMOTE_NAME:-b2-backup}"
if [[ ! "$B2_REMOTE_NAME" =~ ^[A-Za-z0-9_-]+$ ]]; then
    echo "B2_REMOTE_NAME contains unsafe characters." >&2
    exit 2
fi
if [[ ! "${B2_BUCKET:-}" =~ ^[A-Za-z0-9-]{6,50}$ ]]; then
    echo "B2_BUCKET is required and must be an exact bucket name." >&2
    exit 2
fi
REMOTE_ROOT="${B2_REMOTE_NAME}:${B2_BUCKET}"

for required_command in rclone node; do
    if ! command -v "$required_command" >/dev/null 2>&1; then
        echo "${required_command} is required for legacy backup migration." >&2
        exit 1
    fi
done

RCLONE_CONTRACT_CONFIG=''
run_pinned_b2_rclone() {
    if [ -z "$RCLONE_CONTRACT_CONFIG" ] || [ -L "$RCLONE_CONTRACT_CONFIG" ] \
        || [ ! -f "$RCLONE_CONTRACT_CONFIG" ]; then
        echo "Pinned rclone contract is unavailable or unsafe." >&2
        return 1
    fi
    command rclone --config "$RCLONE_CONTRACT_CONFIG" "$@"
}

validate_native_b2_remote() {
    local remote_config remote_type hard_delete versions endpoint download_url test_mode version_at lifecycle encoding
    local sse_algorithm sse_key sse_key_base64 sse_key_md5 disable_checksum

    require_safe_b2_rclone_environment "$B2_REMOTE_NAME" || return 1

    remote_config=$(run_pinned_b2_rclone config show "$B2_REMOTE_NAME" 2>/dev/null) || {
        echo "Native B2 remote configuration is unreadable." >&2
        return 1
    }
    remote_type=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "type" { print $2; exit }')
    hard_delete=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "hard_delete" { print $2; exit }')
    versions=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "versions" { print $2; exit }')
    endpoint=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "endpoint" { print $2; exit }')
    download_url=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "download_url" { print $2; exit }')
    test_mode=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "test_mode" { print $2; exit }')
    version_at=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "version_at" { print $2; exit }')
    lifecycle=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "lifecycle" { print $2 }')
    sse_algorithm=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "sse_customer_algorithm" { print $2; exit }')
    sse_key=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "sse_customer_key" { print $2; exit }')
    sse_key_base64=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "sse_customer_key_base64" { print $2; exit }')
    sse_key_md5=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "sse_customer_key_md5" { print $2; exit }')
    disable_checksum=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "disable_checksum" { print $2; exit }')
    encoding=$(printf '%s\n' "$remote_config" | awk -F ' = ' '$1 == "encoding" { print $2 }')

    if [ "$remote_type" != b2 ] || [ "$hard_delete" != false ]; then
        echo "Migration requires a native type=b2 remote with hard_delete=false." >&2
        return 1
    fi
    if { [ -n "$versions" ] && [ "$versions" != false ]; } \
        || [ -n "$endpoint" ] || [ -n "$download_url" ] || [ -n "$test_mode" ] \
        || [ -n "$version_at" ] || [ -n "$sse_algorithm" ] || [ -n "$sse_key" ] \
        || [ -n "$sse_key_base64" ] || [ -n "$sse_key_md5" ] \
        || { [ -n "$disable_checksum" ] && [ "$disable_checksum" != false ]; } \
        || { [ -n "$lifecycle" ] && [ "$lifecycle" != 0 ]; } \
        || { [ -n "$encoding" ] && [ "$encoding" != 'Slash,BackSlash,Del,Ctl,InvalidUtf8,Dot' ]; } \
        || rclone_config_contains_policy_global_override < <(
            printf '%s\n' "$remote_config" | awk -F ' = ' 'NF >= 2 { print $1 }'
        ); then
        echo "The B2 remote must not configure endpoint, version, lifecycle, SSE-C, test, checksum, encoding, or global overrides." >&2
        return 1
    fi
    unset remote_config
}

TEMP_DIR=''
CURRENT_SET=''
STAGING_REMOTE_PATHS=()
ENCRYPTION_PRIMARY_FINGERPRINT=''
ENCRYPTION_RECIPIENT_FINGERPRINT=''

emit_evidence() {
    local status="$1"
    local set_id="${2:-}"
    local detail="${3:-}"
    local staging_paths=''
    if [ "${#STAGING_REMOTE_PATHS[@]}" -gt 0 ]; then
        staging_paths=$(printf '%s\n' "${STAGING_REMOTE_PATHS[@]}")
    fi
    EVIDENCE_STATUS="$status" EVIDENCE_SET_ID="$set_id" EVIDENCE_DETAIL="$detail" \
        EVIDENCE_STAGING_PATHS="$staging_paths" \
        EVIDENCE_ANALYSIS_FILE="${ANALYSIS_FILE:-}" \
        EVIDENCE_MODE="$MODE" node - <<'NODE'
const fs = require('node:fs');
const stagingPaths = (process.env.EVIDENCE_STAGING_PATHS || '').split('\n').filter(Boolean);
let inventory = {};
const analysisFile = process.env.EVIDENCE_ANALYSIS_FILE;
if (analysisFile && fs.existsSync(analysisFile)) {
  inventory = JSON.parse(fs.readFileSync(analysisFile, 'utf8'));
}
const evidence = {
  version: 1,
  mode: process.env.EVIDENCE_MODE,
  status: process.env.EVIDENCE_STATUS,
  set_id: process.env.EVIDENCE_SET_ID || null,
  detail: process.env.EVIDENCE_DETAIL || null,
  plaintext_deleted: false,
  retained_encrypted_staging_count: stagingPaths.length,
  retained_encrypted_staging_paths: stagingPaths,
  unexpected_total_count: inventory.unexpected_total_count ?? null,
  current_unexpected_plaintext_count: inventory.current_unexpected_plaintext_count ?? null,
  historical_unexpected_plaintext_count: inventory.historical_unexpected_plaintext_count ?? null,
  current_unexpected_other_count: inventory.current_unexpected_other_count ?? null,
  historical_unexpected_other_count: inventory.historical_unexpected_other_count ?? null,
};
process.stdout.write(`NERYTH_BACKUP_MIGRATION_EVIDENCE=${JSON.stringify(evidence)}\n`);
NODE
}

cleanup() {
    local exit_status=$?
    trap - EXIT HUP INT TERM
    if [ "$exit_status" -ne 0 ]; then
        emit_evidence failed "$CURRENT_SET" 'fail_closed' || exit_status=1
    fi
    if [ -n "$TEMP_DIR" ]; then
        case "${TEMP_DIR##*/}" in
            neryth-b2-migrate.*) rm -rf -- "$TEMP_DIR" ;;
            *)
                echo "Refusing unsafe temporary cleanup path." >&2
                exit_status=1
                ;;
        esac
    fi
    exit "$exit_status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

TEMP_PARENT="${MIGRATION_TMPDIR:-${TMPDIR:-/tmp}}"
if [ -L "$TEMP_PARENT" ] || [ ! -d "$TEMP_PARENT" ]; then
    echo "Migration temporary parent must be a real directory." >&2
    exit 1
fi
TEMP_DIR=$(mktemp -d "${TEMP_PARENT%/}/neryth-b2-migrate.XXXXXX")
chmod 700 "$TEMP_DIR"
RCLONE_CONTRACT_CONFIG="${TEMP_DIR}/rclone-contract.conf"
pin_b2_rclone_contract "$B2_REMOTE_NAME" "$RCLONE_CONTRACT_CONFIG"
validate_native_b2_remote
CURRENT_INVENTORY="${TEMP_DIR}/current.json"
VERSION_INVENTORY="${TEMP_DIR}/versions.json"
ANALYSIS_FILE="${TEMP_DIR}/analysis.json"

build_inventory() {
    if ! run_pinned_b2_rclone lsjson "$REMOTE_ROOT" --recursive --files-only --hash \
        --hash-type SHA-1 --no-modtime --no-mimetype > "$CURRENT_INVENTORY"; then
        echo "Remote B2 inventory failed; no migration action was taken." >&2
        return 1
    fi
    if ! run_pinned_b2_rclone lsjson "$REMOTE_ROOT" --recursive --files-only --hash \
        --hash-type SHA-1 --no-modtime --no-mimetype --b2-versions > "$VERSION_INVENTORY"; then
        echo "Remote B2 version inventory failed; current/hidden ambiguity cannot be ruled out." >&2
        return 1
    fi
    chmod 600 "$CURRENT_INVENTORY" "$VERSION_INVENTORY"

    CURRENT_INVENTORY="$CURRENT_INVENTORY" VERSION_INVENTORY="$VERSION_INVENTORY" \
        node - > "$ANALYSIS_FILE" <<'NODE'
const fs = require('node:fs');

const current = JSON.parse(fs.readFileSync(process.env.CURRENT_INVENTORY, 'utf8'));
const versions = JSON.parse(fs.readFileSync(process.env.VERSION_INVENTORY, 'utf8'));
if (!Array.isArray(current) || !Array.isArray(versions)) throw new Error('inventory is not an array');

const safeId = '(?:scheduled_|predeploy_)?[0-9]{8}_[0-9]{6}';
const patterns = [
  ['plaintext_database', new RegExp(`^db/db_(${safeId})\\.dump$`)],
  ['plaintext_uploads', new RegExp(`^uploads/uploads_(${safeId})\\.tar\\.gz$`)],
  ['ciphertext_database', new RegExp(`^db/db_(${safeId})\\.dump\\.gpg$`)],
  ['ciphertext_uploads', new RegExp(`^uploads/uploads_(${safeId})\\.tar\\.gz\\.gpg$`)],
  ['manifest', new RegExp(`^manifests/backup_(${safeId})\\.manifest\\.json$`)],
  ['signature', new RegExp(`^manifests/backup_(${safeId})\\.manifest\\.json\\.asc$`)],
];
const versionSuffix = /-v[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{6}-[0-9]{3}(?=\.[^/]+$)/;
const sets = new Map();
const staging = [];
const unexpected = {
  current_plaintext: [],
  current_other: [],
  historical_plaintext: [],
  historical_other: [],
};
let canonicalCurrentCount = 0;
let canonicalHistoricalCount = 0;
const namespacePattern = /^(?:db|uploads|manifests)\//;
const currentPaths = new Set();
const stagingPatterns = [
  new RegExp(`^db/\\.migration-${safeId}-[0-9]{8}T[0-9]{6}Z\\.[0-9]+\\.[A-Za-z0-9]{6}\\.dump\\.gpg$`),
  new RegExp(`^uploads/\\.migration-${safeId}-[0-9]{8}T[0-9]{6}Z\\.[0-9]+\\.[A-Za-z0-9]{6}\\.tar\\.gz\\.gpg$`),
  new RegExp(`^manifests/\\.migration-${safeId}-[0-9]{8}T[0-9]{6}Z\\.[0-9]+\\.[A-Za-z0-9]{6}\\.manifest\\.json(?:\\.asc)?$`),
];
const ensureSet = (setId) => {
  if (!sets.has(setId)) {
    const artifacts = {};
    for (const [kind] of patterns) artifacts[kind] = { current: [], historical: 0, version_total: 0 };
    sets.set(setId, { set_id: setId, artifacts });
  }
  return sets.get(setId);
};
const classify = (objectPath) => {
  for (const [kind, pattern] of patterns) {
    const match = pattern.exec(objectPath);
    if (match) return { kind, setId: match[1] };
  }
  return null;
};
const requireObject = (item) => {
  if (!item || typeof item !== 'object' || typeof item.Path !== 'string') {
    throw new Error('malformed inventory object');
  }
};
const objectMetadata = (item, pathValue = item.Path) => {
  const sha1 = item.Hashes && item.Hashes['SHA-1'];
  return {
    path: pathValue,
    size: item.Size,
    sha1: typeof sha1 === 'string' ? sha1.toLowerCase() : '',
  };
};
const isExpectedStaging = (objectPath) => stagingPatterns.some((pattern) => pattern.test(objectPath));
const looksPlaintext = (objectPath) =>
  (objectPath.startsWith('db/') || objectPath.startsWith('uploads/')) && !objectPath.endsWith('.gpg');
const recordUnexpected = (scope, item) => {
  const category = looksPlaintext(item.Path) ? 'plaintext' : 'other';
  unexpected[`${scope}_${category}`].push(objectMetadata(item));
};

for (const item of current) {
  requireObject(item);
  if (!namespacePattern.test(item.Path)) continue;
  currentPaths.add(item.Path);
  const classification = classify(item.Path);
  if (classification) {
    ensureSet(classification.setId).artifacts[classification.kind].current.push(objectMetadata(item));
    canonicalCurrentCount += 1;
  } else if (isExpectedStaging(item.Path)) {
    staging.push({ ...objectMetadata(item), scope: 'current', expected_encrypted_or_provenance_artifact: true });
  } else {
    recordUnexpected('current', item);
  }
}

for (const item of versions) {
  requireObject(item);
  const canonicalPath = item.Path.replace(versionSuffix, '');
  if (canonicalPath === item.Path) {
    if (namespacePattern.test(item.Path) && !currentPaths.has(item.Path)) {
      recordUnexpected('historical', item);
    }
    continue;
  }
  if (!namespacePattern.test(canonicalPath)) continue;
  const classification = classify(canonicalPath);
  if (classification) {
    const artifact = ensureSet(classification.setId).artifacts[classification.kind];
    artifact.version_total += 1;
    artifact.historical += 1;
    canonicalHistoricalCount += 1;
  } else if (isExpectedStaging(canonicalPath)) {
    staging.push({ ...objectMetadata(item), canonical_path: canonicalPath, scope: 'historical', expected_encrypted_or_provenance_artifact: true });
  } else {
    recordUnexpected('historical', item);
  }
}

const output = [...sets.values()].sort((left, right) => left.set_id.localeCompare(right.set_id));
for (const set of output) {
  const a = set.artifacts;
  const plainCounts = [a.plaintext_database.current.length, a.plaintext_uploads.current.length];
  const encryptedCounts = [
    a.ciphertext_database.current.length,
    a.ciphertext_uploads.current.length,
    a.manifest.current.length,
    a.signature.current.length,
  ];
  set.plaintext = {
    complete: plainCounts.every((count) => count === 1),
    current_counts: plainCounts,
    historical_versions: a.plaintext_database.historical + a.plaintext_uploads.historical,
  };
  set.encrypted = {
    complete: encryptedCounts.every((count) => count === 1),
    absent: encryptedCounts.every((count) => count === 0),
    ciphertext_pair: encryptedCounts[0] === 1 && encryptedCounts[1] === 1,
    provenance_absent: encryptedCounts[2] === 0 && encryptedCounts[3] === 0,
    current_counts: encryptedCounts,
    historical_versions: a.ciphertext_database.historical + a.ciphertext_uploads.historical
      + a.manifest.historical + a.signature.historical,
  };
}
staging.sort((left, right) => left.path.localeCompare(right.path));
for (const values of Object.values(unexpected)) values.sort((left, right) => left.path.localeCompare(right.path));
const unexpectedTotalCount = Object.values(unexpected).reduce((sum, values) => sum + values.length, 0);
process.stdout.write(`${JSON.stringify({
  version: 1,
  sets: output,
  canonical_current_count: canonicalCurrentCount,
  canonical_historical_count: canonicalHistoricalCount,
  retained_encrypted_staging_count: staging.length,
  expected_encrypted_staging_current_count: staging.filter((item) => item.scope === 'current').length,
  expected_encrypted_staging_historical_count: staging.filter((item) => item.scope === 'historical').length,
  unexpected_staging_count: [...unexpected.current_other, ...unexpected.historical_other]
    .filter((item) => /(^|\/)\.migration-/.test(item.path)).length,
  retained_encrypted_staging: staging,
  current_unexpected_plaintext_count: unexpected.current_plaintext.length,
  current_unexpected_plaintext_paths: unexpected.current_plaintext.map((item) => item.path),
  current_unexpected_other_count: unexpected.current_other.length,
  current_unexpected_other_paths: unexpected.current_other.map((item) => item.path),
  historical_unexpected_plaintext_count: unexpected.historical_plaintext.length,
  historical_unexpected_plaintext_paths: unexpected.historical_plaintext.map((item) => item.path),
  historical_unexpected_other_count: unexpected.historical_other.length,
  historical_unexpected_other_paths: unexpected.historical_other.map((item) => item.path),
  unexpected_total_count: unexpectedTotalCount,
}, null, 2)}\n`);
NODE
    chmod 600 "$ANALYSIS_FILE"
}

require_clean_remote_inventory() {
    node - "$ANALYSIS_FILE" <<'NODE'
const fs = require('node:fs');
const inventory = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const requiredCounts = [
  'current_unexpected_plaintext_count',
  'historical_unexpected_plaintext_count',
  'current_unexpected_other_count',
  'historical_unexpected_other_count',
  'unexpected_total_count',
];
if (requiredCounts.some((field) => !Number.isSafeInteger(inventory[field]) || inventory[field] < 0)) {
  process.stderr.write('Remote backup inventory classification is incomplete.\n');
  process.exit(1);
}
if (inventory.unexpected_total_count !== 0) {
  process.stderr.write('Unexpected remote backup objects or versions block mutation and destructive-gate evidence.\n');
  process.exit(1);
}
NODE
}

acquire_backup_writer_lock() {
    local backup_directory="${PROJECT_DIR}/backups"
    if ! command -v flock >/dev/null 2>&1; then
        echo "flock is required for concurrency-safe backup migration." >&2
        return 1
    fi
    if [ -L "$backup_directory" ] || { [ -e "$backup_directory" ] && [ ! -d "$backup_directory" ]; }; then
        echo "Backup lock directory must be a real directory." >&2
        return 1
    fi
    mkdir -p -- "$backup_directory"
    chmod 700 "$backup_directory"
    # Keep the exact path and descriptor semantics used by backup.sh. Holding
    # this descriptor excludes daily/predeploy uploads and other migrations.
    exec 8>"${backup_directory}/.backup.lock"
    if ! flock -n 8; then
        echo "Another Neryth backup writer is already running." >&2
        return 1
    fi
}

target_action() {
    local requested_mode="$1"
    TARGET_SET_ID="$SET_ID" TARGET_MODE="$requested_mode" node - "$ANALYSIS_FILE" <<'NODE'
const fs = require('node:fs');
const inventory = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const set = inventory.sets.find((candidate) => candidate.set_id === process.env.TARGET_SET_ID);
if (!set) {
  process.stderr.write('Requested backup set does not exist in the provider inventory.\n');
  process.exit(1);
}
const countsAreExact = (counts) => counts.every((count) => count === 1);
if (process.env.TARGET_MODE === 'equivalence') {
  if (!set.plaintext.complete || !countsAreExact(set.plaintext.current_counts)
      || set.plaintext.historical_versions !== 0) {
    process.stderr.write('Decrypted equivalence requires one unambiguous plaintext pair.\n');
    process.exit(1);
  }
  if (!set.encrypted.complete || !countsAreExact(set.encrypted.current_counts)
      || set.encrypted.historical_versions !== 0) {
    process.stderr.write('Decrypted equivalence requires one exact signed encrypted set.\n');
    process.exit(1);
  }
  process.stdout.write('verify\n');
  process.exit(0);
}
if (process.env.TARGET_MODE === 'migrate') {
  const plaintextAbsent = set.plaintext.current_counts.every((count) => count === 0);
  const plaintextExact = set.plaintext.complete && countsAreExact(set.plaintext.current_counts);
  if ((!plaintextAbsent && !plaintextExact) || set.plaintext.historical_versions !== 0) {
    process.stderr.write('Plaintext backup set is incomplete, orphaned, or duplicated.\n');
    process.exit(1);
  }
  if (set.encrypted.absent && set.encrypted.historical_versions === 0 && plaintextExact) {
    process.stdout.write('migrate\n');
    process.exit(0);
  }
  if (set.encrypted.ciphertext_pair && set.encrypted.provenance_absent
      && set.encrypted.current_counts[0] === 1 && set.encrypted.current_counts[1] === 1
      && set.encrypted.historical_versions === 0) {
    process.stdout.write(plaintextExact ? 'backfill_with_plaintext\n' : 'backfill\n');
    process.exit(0);
  }
}
if (set.encrypted.complete && countsAreExact(set.encrypted.current_counts)
    && set.encrypted.historical_versions === 0) {
  process.stdout.write('verify\n');
  process.exit(0);
}
process.stderr.write('Encrypted destination is partial, duplicated, unsigned, or version-ambiguous.\n');
process.exit(1);
NODE
}

list_all_candidate_set_ids() {
    node - "$ANALYSIS_FILE" <<'NODE'
const fs = require('node:fs');
const inventory = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
for (const set of inventory.sets) {
  if (set.plaintext.current_counts.some((count) => count !== 0)
      || set.plaintext.historical_versions !== 0
      || set.encrypted.current_counts.some((count) => count !== 0)
      || set.encrypted.historical_versions !== 0) {
    process.stdout.write(`${set.set_id}\n`);
  }
}
NODE
}

sha1_file() {
    local path="$1"
    if command -v sha1sum >/dev/null 2>&1; then
        sha1sum -- "$path" | awk '{print tolower($1)}'
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 1 -- "$path" | awk '{print tolower($1)}'
    else
        echo "sha1sum or shasum is required for native B2 verification." >&2
        return 1
    fi
}

remote_stat() {
    local remote_path="$1"
    local output_path="$2"
    local stat_json="${TEMP_DIR}/stat.$$.json"
    if ! run_pinned_b2_rclone lsjson "${REMOTE_ROOT}/${remote_path}" --stat --hash \
        --hash-type SHA-1 --no-modtime --no-mimetype > "$stat_json"; then
        echo "Remote object metadata lookup failed." >&2
        rm -f -- "$stat_json"
        return 1
    fi
    chmod 600 "$stat_json"
    node - "$stat_json" > "$output_path" <<'NODE'
const fs = require('node:fs');
const item = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const sha1 = item && item.Hashes && item.Hashes['SHA-1'];
if (!item || item.IsDir || !Number.isSafeInteger(item.Size) || item.Size <= 0
    || typeof sha1 !== 'string' || !/^[a-fA-F0-9]{40}$/.test(sha1)) {
  process.stderr.write('Remote object lacks exact native B2 size/SHA-1 metadata.\n');
  process.exit(1);
}
process.stdout.write(`${item.Size}\t${sha1.toLowerCase()}\n`);
NODE
    rm -f -- "$stat_json"
}

verify_local_matches_remote() {
    local local_path="$1"
    local remote_path="$2"
    local remote_metadata="${TEMP_DIR}/remote-metadata.$$.txt"
    local remote_size remote_hash local_size local_hash

    remote_stat "$remote_path" "$remote_metadata"
    IFS=$'\t' read -r remote_size remote_hash < "$remote_metadata"
    rm -f -- "$remote_metadata"
    if [ -L "$local_path" ] || [ ! -f "$local_path" ] || [ ! -s "$local_path" ]; then
        echo "Downloaded artifact is missing, empty, or symlinked." >&2
        return 1
    fi
    chmod 600 "$local_path"
    local_size=$(wc -c < "$local_path" | tr -d '[:space:]')
    local_hash=$(sha1_file "$local_path")
    if [ "$local_size" != "$remote_size" ] || [ "$local_hash" != "$remote_hash" ]; then
        echo "Remote size or native B2 SHA-1 verification failed." >&2
        return 1
    fi
}

download_verified() {
    local remote_path="$1"
    local local_path="$2"
    if [ -e "$local_path" ] || [ -L "$local_path" ]; then
        echo "Refusing to overwrite a local migration artifact." >&2
        return 1
    fi
    if ! run_pinned_b2_rclone copyto "${REMOTE_ROOT}/${remote_path}" "$local_path" --quiet; then
        echo "Remote download failed; verify provider read capability and download quota." >&2
        return 1
    fi
    verify_local_matches_remote "$local_path" "$remote_path"
}

validate_uploads_archive_policy() {
    local archive_path="$1"
    if ! tar -tzf "$archive_path" | awk '
        BEGIN { count = 0 }
        {
            entry = $0
            count += 1
            if (entry != "app/uploads" && entry != "app/uploads/" && index(entry, "app/uploads/") != 1) exit 1
            if (entry ~ /^\// || entry ~ /\/\//) exit 1
            segment_count = split(entry, segments, "/")
            for (index_value = 1; index_value <= segment_count; index_value += 1) {
                if (segments[index_value] == ".." || segments[index_value] == ".") exit 1
            }
        }
        END { if (count == 0) exit 1 }
    '; then
        echo "Uploads archive contains an unsafe or out-of-scope path." >&2
        return 1
    fi
    if ! tar -tvzf "$archive_path" | awk '
        BEGIN { count = 0 }
        {
            count += 1
            entry_type = substr($1, 1, 1)
            if (entry_type != "-" && entry_type != "d") exit 1
        }
        END { if (count == 0) exit 1 }
    '; then
        echo "Uploads archive contains a link or another unsafe entry type." >&2
        return 1
    fi
}

_migration_has_exact_public_key() {
    local expected_fingerprint="$1"
    local key_listing

    key_listing=$(gpg --batch --with-colons --fingerprint --list-keys "$expected_fingerprint" 2>/dev/null) || return 1
    awk -F: -v expected="$expected_fingerprint" \
        '$1 == "fpr" && toupper($10) == expected { found = 1 } END { exit(found ? 0 : 1) }' \
        <<< "$key_listing"
}

require_signing_public_key() {
    local normalized_fingerprint
    if ! command -v gpg >/dev/null 2>&1; then
        echo "gpg is required to verify signed backup provenance." >&2
        return 1
    fi
    _backup_manifest_require_fingerprint "${BACKUP_SIGNING_FINGERPRINT:-}" || return
    normalized_fingerprint=$(printf '%s' "$BACKUP_SIGNING_FINGERPRINT" | tr '[:lower:]' '[:upper:]')
    if ! _migration_has_exact_public_key "$normalized_fingerprint"; then
        echo "BACKUP_SIGNING_FINGERPRINT does not resolve to the exact pinned public key." >&2
        return 1
    fi
}

require_signing_secret_key() {
    local normalized_fingerprint
    require_signing_public_key || return
    normalized_fingerprint=$(printf '%s' "$BACKUP_SIGNING_FINGERPRINT" | tr '[:lower:]' '[:upper:]')
    if ! _backup_manifest_has_exact_secret_key "$normalized_fingerprint"; then
        echo "BACKUP_SIGNING_FINGERPRINT does not resolve to the exact pinned secret key." >&2
        return 1
    fi
}

require_decryption_secret_key() {
    local resolution
    if ! command -v gpg >/dev/null 2>&1; then
        echo "gpg is required for controlled-host decryption." >&2
        return 1
    fi
    resolution=$(resolve_backup_encryption_recipient \
        "${BACKUP_GPG_RECIPIENT:-}" "${BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT:-}") || return
    IFS=$'\t' read -r ENCRYPTION_PRIMARY_FINGERPRINT ENCRYPTION_RECIPIENT_FINGERPRINT <<< "$resolution"
    if ! _migration_has_exact_public_key "$ENCRYPTION_PRIMARY_FINGERPRINT" \
        || ! _backup_manifest_has_exact_secret_key "$ENCRYPTION_RECIPIENT_FINGERPRINT"; then
        echo "BACKUP_GPG_RECIPIENT does not resolve to the exact pinned decryption secret key." >&2
        return 1
    fi
}

validate_decryption_key_status() {
    local status_path="$1"
    local status_total status_exact
    if [ -L "$status_path" ] || [ ! -f "$status_path" ]; then
        echo "GPG decryption status is missing or unsafe." >&2
        return 1
    fi
    read -r status_total status_exact <<< "$(awk -v expected_key="$ENCRYPTION_RECIPIENT_FINGERPRINT" \
        -v expected_primary="$ENCRYPTION_PRIMARY_FINGERPRINT" '
        $1 == "[GNUPG:]" && $2 == "DECRYPTION_KEY" {
            total += 1
            if (toupper($3) == expected_key && toupper($4) == expected_primary) exact += 1
        }
        END { print total + 0, exact + 0 }
    ' "$status_path")"
    if [ "$status_total" -ne 1 ]; then
        echo "GPG decryption must emit exactly one DECRYPTION_KEY status record." >&2
        return 1
    fi
    if [ "$status_exact" -ne 1 ]; then
        echo "Ciphertext was not decrypted by the exact pinned encryption key and primary." >&2
        return 1
    fi
}

decrypt_with_pinned_key() {
    local ciphertext_path="$1"
    local plaintext_path="$2"
    local status_path="$3"
    local artifact_label="$4"

    : > "$status_path"
    chmod 600 "$status_path"
    if ! gpg --batch --yes --status-fd 3 --output "$plaintext_path" \
        --decrypt "$ciphertext_path" 3> "$status_path"; then
        echo "Controlled-host ${artifact_label} decryption failed." >&2
        return 1
    fi
    validate_decryption_key_status "$status_path"
}

require_immutable_backup_policy() {
    if ! verify_b2_immutable_backup_policy \
        "$B2_REMOTE_NAME" "$B2_BUCKET" 90 30 "$RCLONE_CONTRACT_CONFIG"; then
        echo "Migration refused: immutable private B2 policy is not verified at 90+30 days." >&2
        return 1
    fi
}

record_staging_object() {
    STAGING_REMOTE_PATHS+=("$1")
}

require_plaintext_validation_dependencies() {
    local required_command
    for required_command in pg_restore tar; do
        if ! command -v "$required_command" >/dev/null 2>&1; then
            echo "${required_command} is required to validate legacy plaintext." >&2
            return 1
        fi
    done
}

require_encryption_dependencies() {
    local resolution
    require_signing_secret_key || return
    require_plaintext_validation_dependencies || return
    resolution=$(resolve_backup_encryption_recipient \
        "${BACKUP_GPG_RECIPIENT:-}" "${BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT:-}") || return
    IFS=$'\t' read -r ENCRYPTION_PRIMARY_FINGERPRINT ENCRYPTION_RECIPIENT_FINGERPRINT <<< "$resolution"
}

upload_and_verify() {
    local local_path="$1"
    local remote_path="$2"
    if ! run_pinned_b2_rclone copyto "$local_path" "${REMOTE_ROOT}/${remote_path}" \
        --checksum --immutable --quiet; then
        echo "Encrypted staging upload failed; no plaintext remote object was changed." >&2
        return 1
    fi
    verify_local_matches_remote "$local_path" "$remote_path"
}

copy_remote_and_verify() {
    local source_remote_path="$1"
    local destination_remote_path="$2"
    local source_metadata="${TEMP_DIR}/source-metadata.$$.txt"
    local destination_metadata="${TEMP_DIR}/destination-metadata.$$.txt"

    remote_stat "$source_remote_path" "$source_metadata"
    if ! run_pinned_b2_rclone copyto \
        "${REMOTE_ROOT}/${source_remote_path}" "${REMOTE_ROOT}/${destination_remote_path}" \
        --checksum --immutable --quiet; then
        echo "Remote promotion failed; the destination may now be partial and must be reviewed." >&2
        rm -f -- "$source_metadata" "$destination_metadata"
        return 1
    fi
    remote_stat "$destination_remote_path" "$destination_metadata"
    if ! cmp -s -- "$source_metadata" "$destination_metadata"; then
        echo "Promoted remote object does not match its verified staging object." >&2
        rm -f -- "$source_metadata" "$destination_metadata"
        return 1
    fi
    rm -f -- "$source_metadata" "$destination_metadata"
}

verify_encrypted_set() {
    local verify_directory="${TEMP_DIR}/verify-${SET_ID}"
    local database_path="db/db_${SET_ID}.dump.gpg"
    local uploads_path="uploads/uploads_${SET_ID}.tar.gz.gpg"
    local manifest_path signature_path
    manifest_path=$(backup_manifest_remote_path "$SET_ID")
    signature_path=$(backup_manifest_signature_remote_path "$SET_ID")
    mkdir "$verify_directory"
    chmod 700 "$verify_directory"

    download_verified "$database_path" "${verify_directory}/database.gpg"
    download_verified "$uploads_path" "${verify_directory}/uploads.tar.gz.gpg"
    download_verified "$manifest_path" "${verify_directory}/manifest.json"
    download_verified "$signature_path" "${verify_directory}/manifest.json.asc"
    verify_backup_manifest \
        "${verify_directory}/manifest.json" "${verify_directory}/manifest.json.asc" \
        "$BACKUP_SIGNING_FINGERPRINT" "$SET_ID" \
        "${verify_directory}/database.gpg" "${verify_directory}/uploads.tar.gz.gpg" >/dev/null
}

backfill_provenance() {
    local action="$1"
    local set_directory database_cipher uploads_cipher database_plain uploads_plain
    local manifest signature nonce stage_manifest stage_signature manifest_destination signature_destination

    set_directory="${TEMP_DIR}/backfill-${SET_ID}"
    mkdir "$set_directory"
    chmod 700 "$set_directory"
    database_cipher="${set_directory}/database.dump.gpg"
    uploads_cipher="${set_directory}/uploads.tar.gz.gpg"
    manifest="${set_directory}/manifest.json"
    signature="${set_directory}/manifest.json.asc"

    download_verified "db/db_${SET_ID}.dump.gpg" "$database_cipher"
    download_verified "uploads/uploads_${SET_ID}.tar.gz.gpg" "$uploads_cipher"

    if [ "$action" = backfill_with_plaintext ]; then
        require_plaintext_validation_dependencies
        database_plain="${set_directory}/database.dump"
        uploads_plain="${set_directory}/uploads.tar.gz"
        download_verified "db/db_${SET_ID}.dump" "$database_plain"
        download_verified "uploads/uploads_${SET_ID}.tar.gz" "$uploads_plain"
        if ! pg_restore --list "$database_plain" >/dev/null; then
            echo "Legacy plaintext database archive validation failed." >&2
            return 1
        fi
        validate_uploads_archive_policy "$uploads_plain"
        rm -f -- "$database_plain" "$uploads_plain"
    fi

    create_backup_manifest "$SET_ID" "$database_cipher" "$uploads_cipher" "$manifest"
    sign_backup_manifest "$manifest" "$signature" "$BACKUP_SIGNING_FINGERPRINT"
    verify_backup_manifest "$manifest" "$signature" "$BACKUP_SIGNING_FINGERPRINT" \
        "$SET_ID" "$database_cipher" "$uploads_cipher" >/dev/null

    nonce="$(date -u +%Y%m%dT%H%M%SZ).$$.${TEMP_DIR##*.}"
    stage_manifest="manifests/.migration-${SET_ID}-${nonce}.manifest.json"
    stage_signature="manifests/.migration-${SET_ID}-${nonce}.manifest.json.asc"
    upload_and_verify "$manifest" "$stage_manifest"
    record_staging_object "$stage_manifest"
    upload_and_verify "$signature" "$stage_signature"
    record_staging_object "$stage_signature"

    build_inventory
    if [ "$(target_action migrate)" != "$action" ]; then
        echo "Provenance destination appeared concurrently." >&2
        return 1
    fi
    manifest_destination=$(backup_manifest_remote_path "$SET_ID")
    signature_destination=$(backup_manifest_signature_remote_path "$SET_ID")
    copy_remote_and_verify "$stage_manifest" "$manifest_destination"
    copy_remote_and_verify "$stage_signature" "$signature_destination"

    build_inventory
    if [ "$(target_action verify)" != verify ]; then
        echo "Backfilled provenance is incomplete or version-ambiguous." >&2
        return 1
    fi
    verify_encrypted_set
    if [ "$action" = backfill_with_plaintext ]; then
        emit_evidence provenance_backfilled_verified "$SET_ID" 'existing_ciphertext_preserved_plaintext_validated_no_equivalence_claim'
    else
        emit_evidence provenance_backfilled_verified "$SET_ID" 'existing_ciphertext_preserved_plaintext_unavailable'
    fi
}

migrate_set() {
    local action set_directory database_plain uploads_plain database_cipher uploads_cipher
    local manifest signature nonce stage_database stage_uploads stage_manifest stage_signature
    local database_destination uploads_destination manifest_destination signature_destination

    CURRENT_SET="$SET_ID"
    build_inventory
    require_clean_remote_inventory
    action=$(target_action migrate)
    require_immutable_backup_policy
    if [ "$action" = verify ]; then
        require_signing_public_key
        verify_encrypted_set
        emit_evidence skipped_verified "$SET_ID" 'exact_signed_encrypted_destination_exists'
        return 0
    fi
    if [ "$action" = backfill ] || [ "$action" = backfill_with_plaintext ]; then
        require_signing_secret_key
        backfill_provenance "$action"
        return 0
    fi
    require_encryption_dependencies

    set_directory="${TEMP_DIR}/migrate-${SET_ID}"
    mkdir "$set_directory"
    chmod 700 "$set_directory"
    database_plain="${set_directory}/database.dump"
    uploads_plain="${set_directory}/uploads.tar.gz"
    database_cipher="${set_directory}/database.dump.gpg"
    uploads_cipher="${set_directory}/uploads.tar.gz.gpg"
    manifest="${set_directory}/manifest.json"
    signature="${set_directory}/manifest.json.asc"

    download_verified "db/db_${SET_ID}.dump" "$database_plain"
    download_verified "uploads/uploads_${SET_ID}.tar.gz" "$uploads_plain"
    if ! pg_restore --list "$database_plain" >/dev/null; then
        echo "Legacy plaintext database archive validation failed." >&2
        return 1
    fi
    validate_uploads_archive_policy "$uploads_plain"

    if ! gpg --batch --yes --trust-model always --encrypt \
        --recipient "${ENCRYPTION_RECIPIENT_FINGERPRINT}!" \
        --output "$database_cipher" "$database_plain"; then
        echo "Database backup encryption failed." >&2
        return 1
    fi
    if ! gpg --batch --yes --trust-model always --encrypt \
        --recipient "${ENCRYPTION_RECIPIENT_FINGERPRINT}!" \
        --output "$uploads_cipher" "$uploads_plain"; then
        echo "Uploads backup encryption failed." >&2
        return 1
    fi
    chmod 600 "$database_cipher" "$uploads_cipher"
    if [ ! -s "$database_cipher" ] || [ ! -s "$uploads_cipher" ]; then
        echo "GPG produced an empty encrypted backup artifact." >&2
        return 1
    fi
    create_backup_manifest "$SET_ID" "$database_cipher" "$uploads_cipher" "$manifest"
    sign_backup_manifest "$manifest" "$signature" "$BACKUP_SIGNING_FINGERPRINT"
    verify_backup_manifest "$manifest" "$signature" "$BACKUP_SIGNING_FINGERPRINT" \
        "$SET_ID" "$database_cipher" "$uploads_cipher" >/dev/null

    # Plaintext is no longer needed. Removing it early narrows the exposure window;
    # the EXIT/signal trap still removes the owner-only directory on every path.
    rm -f -- "$database_plain" "$uploads_plain"

    nonce="$(date -u +%Y%m%dT%H%M%SZ).$$.${TEMP_DIR##*.}"
    stage_database="db/.migration-${SET_ID}-${nonce}.dump.gpg"
    stage_uploads="uploads/.migration-${SET_ID}-${nonce}.tar.gz.gpg"
    stage_manifest="manifests/.migration-${SET_ID}-${nonce}.manifest.json"
    stage_signature="manifests/.migration-${SET_ID}-${nonce}.manifest.json.asc"
    upload_and_verify "$database_cipher" "$stage_database"
    record_staging_object "$stage_database"
    upload_and_verify "$uploads_cipher" "$stage_uploads"
    record_staging_object "$stage_uploads"
    upload_and_verify "$manifest" "$stage_manifest"
    record_staging_object "$stage_manifest"
    upload_and_verify "$signature" "$stage_signature"
    record_staging_object "$stage_signature"

    # A fresh inventory is the final precondition. Any destination that appeared
    # since the first check aborts without overwriting it.
    build_inventory
    if [ "$(target_action migrate)" != migrate ]; then
        echo "Encrypted destination appeared concurrently." >&2
        return 1
    fi

    database_destination="db/db_${SET_ID}.dump.gpg"
    uploads_destination="uploads/uploads_${SET_ID}.tar.gz.gpg"
    manifest_destination=$(backup_manifest_remote_path "$SET_ID")
    signature_destination=$(backup_manifest_signature_remote_path "$SET_ID")
    copy_remote_and_verify "$stage_database" "$database_destination"
    copy_remote_and_verify "$stage_uploads" "$uploads_destination"
    copy_remote_and_verify "$stage_manifest" "$manifest_destination"
    # The signature is the final commit marker.
    copy_remote_and_verify "$stage_signature" "$signature_destination"

    build_inventory
    if [ "$(target_action verify)" != verify ]; then
        echo "Promoted encrypted set is incomplete or version-ambiguous." >&2
        return 1
    fi
    verify_encrypted_set
    emit_evidence migrated_verified "$SET_ID" 'plaintext_retained_remote_staging_retained_encrypted'
}

verify_only_set() {
    CURRENT_SET="$SET_ID"
    build_inventory
    if [ "$(target_action verify)" != verify ]; then
        return 1
    fi
    require_signing_public_key
    require_immutable_backup_policy
    verify_encrypted_set
    emit_evidence verified "$SET_ID" 'exact_signed_encrypted_destination'
}

verify_decrypted_equivalence() {
    local equivalence_directory database_plain uploads_plain database_cipher uploads_cipher
    local database_decrypted uploads_decrypted manifest signature database_status uploads_status
    local database_plain_hash database_decrypted_hash uploads_plain_hash uploads_decrypted_hash

    CURRENT_SET="$SET_ID"
    build_inventory
    require_clean_remote_inventory
    if [ "$(target_action equivalence)" != verify ]; then
        return 1
    fi
    require_signing_public_key
    require_decryption_secret_key
    require_plaintext_validation_dependencies
    require_immutable_backup_policy

    equivalence_directory="${TEMP_DIR}/equivalence-${SET_ID}"
    mkdir "$equivalence_directory"
    chmod 700 "$equivalence_directory"
    database_plain="${equivalence_directory}/database.plain.dump"
    uploads_plain="${equivalence_directory}/uploads.plain.tar.gz"
    database_cipher="${equivalence_directory}/database.dump.gpg"
    uploads_cipher="${equivalence_directory}/uploads.tar.gz.gpg"
    database_decrypted="${equivalence_directory}/database.decrypted.dump"
    uploads_decrypted="${equivalence_directory}/uploads.decrypted.tar.gz"
    manifest="${equivalence_directory}/manifest.json"
    signature="${equivalence_directory}/manifest.json.asc"
    database_status="${equivalence_directory}/database.decrypt.status"
    uploads_status="${equivalence_directory}/uploads.decrypt.status"

    download_verified "db/db_${SET_ID}.dump" "$database_plain"
    download_verified "uploads/uploads_${SET_ID}.tar.gz" "$uploads_plain"
    download_verified "db/db_${SET_ID}.dump.gpg" "$database_cipher"
    download_verified "uploads/uploads_${SET_ID}.tar.gz.gpg" "$uploads_cipher"
    download_verified "manifests/backup_${SET_ID}.manifest.json" "$manifest"
    download_verified "manifests/backup_${SET_ID}.manifest.json.asc" "$signature"
    verify_backup_manifest "$manifest" "$signature" "$BACKUP_SIGNING_FINGERPRINT" \
        "$SET_ID" "$database_cipher" "$uploads_cipher" >/dev/null

    decrypt_with_pinned_key "$database_cipher" "$database_decrypted" "$database_status" database
    decrypt_with_pinned_key "$uploads_cipher" "$uploads_decrypted" "$uploads_status" uploads
    for decrypted_path in "$database_decrypted" "$uploads_decrypted"; do
        if [ -L "$decrypted_path" ] || [ ! -s "$decrypted_path" ]; then
            echo "Decryption produced a missing, empty, or symlinked artifact." >&2
            return 1
        fi
        chmod 600 "$decrypted_path"
    done

    if ! pg_restore --list "$database_plain" >/dev/null \
        || ! pg_restore --list "$database_decrypted" >/dev/null; then
        echo "Plaintext or decrypted database archive validation failed." >&2
        return 1
    fi
    validate_uploads_archive_policy "$uploads_plain"
    validate_uploads_archive_policy "$uploads_decrypted"
    database_plain_hash=$(_backup_manifest_sha256 "$database_plain")
    database_decrypted_hash=$(_backup_manifest_sha256 "$database_decrypted")
    uploads_plain_hash=$(_backup_manifest_sha256 "$uploads_plain")
    uploads_decrypted_hash=$(_backup_manifest_sha256 "$uploads_decrypted")
    if [ "$database_plain_hash" != "$database_decrypted_hash" ] \
        || [ "$uploads_plain_hash" != "$uploads_decrypted_hash" ] \
        || ! cmp -s -- "$database_plain" "$database_decrypted" \
        || ! cmp -s -- "$uploads_plain" "$uploads_decrypted"; then
        echo "Decrypted artifacts are not byte/hash equivalent to the same-set plaintext pair." >&2
        return 1
    fi
    emit_evidence decrypted_equivalence_verified "$SET_ID" 'same_set_plaintext_ciphertext_byte_and_sha256_equal'
}

case "$MODE" in
    migrate|all|equivalence) acquire_backup_writer_lock ;;
esac
build_inventory
case "$MODE" in
    inventory)
        cat "$ANALYSIS_FILE"
        emit_evidence inventory_complete '' 'object_contents_not_downloaded'
        ;;
    migrate) migrate_set ;;
    verify) verify_only_set ;;
    equivalence) verify_decrypted_equivalence ;;
    all)
        require_clean_remote_inventory
        ALL_SET_IDS=()
        ALL_SET_LIST="${TEMP_DIR}/all-set-ids.txt"
        if ! list_all_candidate_set_ids > "$ALL_SET_LIST"; then
            echo "Candidate set enumeration failed; no migration action was taken." >&2
            exit 1
        fi
        chmod 600 "$ALL_SET_LIST"
        while IFS= read -r selected_set_id; do
            ALL_SET_IDS+=("$selected_set_id")
        done < "$ALL_SET_LIST"
        if [ "${#ALL_SET_IDS[@]}" -eq 0 ]; then
            emit_evidence all_complete '' 'no_candidate_sets_found'
            exit 0
        fi
        for selected_set_id in "${ALL_SET_IDS[@]}"; do
            SET_ID="$selected_set_id"
            migrate_set
        done
        emit_evidence all_complete '' "processed_${#ALL_SET_IDS[@]}_sets"
        ;;
esac
