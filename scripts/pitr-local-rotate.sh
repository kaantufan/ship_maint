#!/usr/bin/env bash
# Maintain a bounded local PostgreSQL recovery window independently of the
# immutable off-site uploader. A signed, standalone base must commit before any
# completed WAL segment can become eligible for exact-name deletion.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
BACKUP_DIR="${PITR_LOCAL_BACKUP_DIR:-${PROJECT_DIR}/backups/pitr-local}"
WAL_LOCAL_DIR="${PROJECT_DIR}/backups/wal"
WAL_CONTAINER_DIR="${WAL_CONTAINER_DIR:-/var/lib/postgresql/wal-archive}"
MARKER_FILE="${STATE_DIR}/last-pitr-local.json"
PITR_LOCAL_MAX_SETS="${PITR_LOCAL_MAX_SETS:-2}"
PITR_LOCAL_MAX_AGE_SECONDS="${PITR_LOCAL_MAX_AGE_SECONDS:-93600}"
PITR_LOCAL_WAL_LIMIT_BYTES="${PITR_LOCAL_WAL_LIMIT_BYTES:-10737418240}"
MODE=""

usage() {
    echo "Usage: $0 --rotate|--status|--dry-run"
}

case "${1:-}" in
    --rotate) MODE=rotate ;;
    --status) MODE=status ;;
    --dry-run) MODE=dry-run ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
esac
[ "$#" -eq 1 ] || { usage >&2; exit 2; }

if [ "$MODE" = dry-run ]; then
    echo "DRY RUN: create one signed standalone local base, retain two verified bases, and prune only exact WAL segments through the oldest retained boundary."
    exit 0
fi

if [ -f "${PROJECT_DIR}/.env" ]; then
    # shellcheck disable=SC1091
    source "${PROJECT_DIR}/.env"
fi

is_positive_integer() {
    [[ "${1:-}" =~ ^[1-9][0-9]*$ ]]
}

is_safe_system_identifier() {
    [[ "${1:-}" =~ ^[1-9][0-9]{0,19}$ ]]
}

is_safe_wal_name() {
    [[ "${1:-}" =~ ^[A-F0-9]{24}$ ]]
}

is_safe_set_id() {
    [[ "${1:-}" =~ ^base_[0-9]{8}_[0-9]{6}$ ]]
}

is_safe_path() {
    [[ "${1:-}" =~ ^/[A-Za-z0-9._/-]+$ ]] && [[ "$1" != *".."* ]]
}

file_mode_owner_links() {
    local path="$1"
    if stat -f '%Lp %u %l' "$path" >/dev/null 2>&1; then
        stat -f '%Lp %u %l' "$path"
    else
        stat -c '%a %u %h' "$path"
    fi
}

verify_owner_only_file() {
    local path="$1" description="$2" mode owner links
    [ -f "$path" ] && [ ! -L "$path" ] || {
        echo "${description} must be a regular non-symlink file." >&2
        return 1
    }
    read -r mode owner links < <(file_mode_owner_links "$path")
    [ "$owner" = "$(id -u)" ] && (( (8#$mode & 8#077) == 0 )) && [ "$links" -eq 1 ] || {
        echo "${description} must be owner-only and non-hardlinked." >&2
        return 1
    }
}

verify_owner_directory() {
    local path="$1" description="$2" mode owner
    [ -d "$path" ] && [ ! -L "$path" ] || {
        echo "${description} must be a real directory." >&2
        return 1
    }
    if stat -f '%Lp %u' "$path" >/dev/null 2>&1; then
        read -r mode owner < <(stat -f '%Lp %u' "$path")
    else
        read -r mode owner < <(stat -c '%a %u' "$path")
    fi
    [ "$owner" = "$(id -u)" ] && [ "$mode" = 700 ] || {
        echo "${description} must be owner-owned and mode 0700." >&2
        return 1
    }
}

verify_signature() {
    local manifest="$1" signature="$2" status count actual expected
    status=$(gpg --batch --status-fd=1 --verify "$signature" "$manifest" 2>/dev/null) || {
        echo "Local PITR signature verification failed." >&2
        return 1
    }
    count=$(awk '$2 == "VALIDSIG" { count += 1 } END { print count + 0 }' <<< "$status")
    actual=$(awk '$2 == "VALIDSIG" { print toupper($3) }' <<< "$status")
    expected=$(printf '%s' "$BACKUP_SIGNING_FINGERPRINT" | tr '[:lower:]' '[:upper:]')
    [ "$count" -eq 1 ] && [ "$actual" = "$expected" ] || {
        echo "Local PITR signature does not match the pinned signer." >&2
        return 1
    }
}

sync_path() {
    sync -f "$1" >/dev/null 2>&1 || sync >/dev/null 2>&1
}

publish_no_replace() {
    local temporary="$1" destination="$2" description="$3"
    [ -f "$temporary" ] && [ ! -L "$temporary" ] || {
        echo "${description} staging file is unsafe." >&2
        return 1
    }
    [ ! -e "$destination" ] && [ ! -L "$destination" ] || {
        echo "Refusing to replace existing ${description}." >&2
        return 1
    }
    sync_path "$temporary"
    ln "$temporary" "$destination" || {
        echo "Could not publish ${description} without replacement." >&2
        return 1
    }
    sync_path "$(dirname "$destination")"
    rm -f -- "$temporary"
    verify_owner_only_file "$destination" "$description"
}

verify_local_base_set() {
    local manifest="$1" expected_cluster="$2" signature set_id cipher expected_hash expected_bytes
    local actual_hash actual_bytes manifest_bytes
    verify_owner_only_file "$manifest" "Local PITR manifest" || return 1
    signature="${manifest}.asc"
    verify_owner_only_file "$signature" "Local PITR signature" || return 1
    verify_signature "$manifest" "$signature" || return 1
    manifest_bytes=$(wc -c < "$manifest" | tr -d '[:space:]')
    [ "$manifest_bytes" -gt 0 ] && [ "$manifest_bytes" -le 65536 ] || {
        echo "Local PITR manifest size is invalid." >&2
        return 1
    }
    jq -e --arg cluster "$expected_cluster" '
      type == "object"
      and keys == ["artifact","cluster","created_at","kind","recovery","set_id","source","version"]
      and .version == 1 and .kind == "postgresql-local-base"
      and (.set_id | type == "string" and test("^base_[0-9]{8}_[0-9]{6}$"))
      and (.created_at | type == "string" and test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$"))
      and (.cluster | keys == ["system_identifier","timeline"])
      and .cluster.system_identifier == $cluster
      and (.cluster.timeline | type == "number" and . > 0 and floor == .)
      and (.recovery | keys == ["end_lsn","end_wal","start_lsn","start_wal"])
      and (.recovery.start_lsn | test("^[A-F0-9]+/[A-F0-9]+$"))
      and (.recovery.end_lsn | test("^[A-F0-9]+/[A-F0-9]+$"))
      and (.recovery.start_wal | test("^[A-F0-9]{24}$"))
      and (.recovery.end_wal | test("^[A-F0-9]{24}$"))
      and (.source | keys == ["backup_manifest_sha256","tar_bytes","tar_sha256"])
      and (.source.backup_manifest_sha256 | test("^[a-f0-9]{64}$"))
      and (.source.tar_sha256 | test("^[a-f0-9]{64}$"))
      and (.source.tar_bytes | type == "number" and . > 0 and floor == .)
      and (.artifact | keys == ["bytes","path","sha256"])
      and (.artifact.path == ("pitr-local/" + .set_id + ".tar.gpg"))
      and (.artifact.sha256 | test("^[a-f0-9]{64}$"))
      and (.artifact.bytes | type == "number" and . > 0 and floor == .)
    ' "$manifest" >/dev/null || {
        echo "Local PITR manifest contract is invalid." >&2
        return 1
    }
    set_id=$(jq -er '.set_id' "$manifest")
    is_safe_set_id "$set_id" || return 1
    cipher="${BACKUP_DIR}/${set_id}.tar.gpg"
    verify_owner_only_file "$cipher" "Local PITR ciphertext" || return 1
    expected_hash=$(jq -er '.artifact.sha256' "$manifest")
    expected_bytes=$(jq -er '.artifact.bytes' "$manifest")
    actual_hash=$(_backup_manifest_sha256 "$cipher")
    actual_bytes=$(wc -c < "$cipher" | tr -d '[:space:]')
    [ "$actual_hash" = "$expected_hash" ] && [ "$actual_bytes" = "$expected_bytes" ] || {
        echo "Local PITR ciphertext does not match its signed manifest." >&2
        return 1
    }
}

cleanup_incomplete_sets() {
    local candidate name set_id manifest cipher signature changed=false
    while IFS= read -r candidate; do
        [ -e "$candidate" ] || continue
        name=$(basename "$candidate")
        case "$name" in
            base_[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]_[0-9][0-9][0-9][0-9][0-9][0-9].tar.gpg)
                set_id=${name%.tar.gpg}
                ;;
            base_[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]_[0-9][0-9][0-9][0-9][0-9][0-9].manifest.json.asc)
                set_id=${name%.manifest.json.asc}
                ;;
            *)
                echo "Incomplete local PITR inventory contains an unexpected name." >&2
                return 1
                ;;
        esac
        is_safe_set_id "$set_id" || return 1
        manifest="${BACKUP_DIR}/${set_id}.manifest.json"
        [ ! -e "$manifest" ] && [ ! -L "$manifest" ] || continue
        cipher="${BACKUP_DIR}/${set_id}.tar.gpg"
        signature="${manifest}.asc"
        if [ -e "$cipher" ] || [ -L "$cipher" ]; then
            verify_owner_only_file "$cipher" "Incomplete local PITR ciphertext" || return 1
        fi
        if [ -e "$signature" ] || [ -L "$signature" ]; then
            verify_owner_only_file "$signature" "Incomplete local PITR signature" || return 1
        fi
        rm -f -- "$signature" "$cipher"
        changed=true
    done < <(find "$BACKUP_DIR" -maxdepth 1 -type f \
        \( -name 'base_????????_??????.tar.gpg' -o -name 'base_????????_??????.manifest.json.asc' \) \
        -print | LC_ALL=C sort)
    [ "$changed" = false ] || sync_path "$BACKUP_DIR"
}

retire_local_base_set() {
    local manifest="$1" expected_cluster="$2" set_id cipher signature
    verify_local_base_set "$manifest" "$expected_cluster" || return 1
    set_id=$(jq -er '.set_id' "$manifest")
    is_safe_set_id "$set_id" || return 1
    cipher="${BACKUP_DIR}/${set_id}.tar.gpg"
    signature="${manifest}.asc"
    # The manifest is the commit marker. Remove and durably record it first so
    # an interruption leaves only an incomplete set that the next run can
    # safely retire instead of a broken complete-set claim.
    rm -f -- "$manifest"
    sync_path "$BACKUP_DIR"
    rm -f -- "$signature" "$cipher"
    sync_path "$BACKUP_DIR"
}

query_cluster_json() {
    docker compose -f "$COMPOSE_FILE" exec -T db \
        psql -X -A -t -v ON_ERROR_STOP=1 \
        -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" -c \
        "SELECT json_build_object('system_identifier', system_identifier::text, 'timeline', timeline_id) FROM pg_control_system(), pg_control_checkpoint();"
}

list_spool() {
    docker compose -f "$COMPOSE_FILE" exec -T db \
        find "$WAL_CONTAINER_DIR" -maxdepth 1 -type f -printf '%f|%s\n'
}

spool_bytes() {
    local name bytes total=0
    while IFS='|' read -r name bytes; do
        [ -n "$name" ] || continue
        [[ "$bytes" =~ ^[0-9]+$ ]] || {
            echo "WAL spool byte inventory is invalid." >&2
            return 1
        }
        total=$((total + bytes))
    done < <(list_spool)
    printf '%s\n' "$total"
}

for value in "$PITR_LOCAL_MAX_SETS" "$PITR_LOCAL_MAX_AGE_SECONDS" "$PITR_LOCAL_WAL_LIMIT_BYTES"; do
    is_positive_integer "$value" || { echo "Local PITR bounds must be positive integers." >&2; exit 2; }
done
[ "$PITR_LOCAL_MAX_SETS" -eq 2 ] || { echo "PITR_LOCAL_MAX_SETS must remain exactly 2." >&2; exit 2; }
if ! is_safe_path "$STATE_DIR" || ! is_safe_path "$BACKUP_DIR" || ! is_safe_path "$WAL_CONTAINER_DIR"; then
    echo "Local PITR path is unsafe." >&2
    exit 2
fi

for required in docker flock gpg jq tar; do
    command -v "$required" >/dev/null 2>&1 || { echo "${required} is required for local PITR rotation." >&2; exit 1; }
done

# shellcheck disable=SC1091
source "${SCRIPT_DIR}/lib/backup-manifest.sh"

mkdir -p "$STATE_DIR" "$BACKUP_DIR" "$WAL_LOCAL_DIR"
chmod 700 "$STATE_DIR" "$BACKUP_DIR" "$WAL_LOCAL_DIR"
verify_owner_directory "$STATE_DIR" "Local PITR state directory"
verify_owner_directory "$BACKUP_DIR" "Local PITR backup directory"
verify_owner_directory "$WAL_LOCAL_DIR" "WAL local directory"

if [[ ! "${BACKUP_GPG_RECIPIENT:-}" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]] \
    || [[ ! "${BACKUP_SIGNING_FINGERPRINT:-}" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]]; then
    echo "Pinned backup encryption and signing fingerprints are required." >&2
    exit 2
fi

cluster_json=$(query_cluster_json)
jq -e '
  (.system_identifier | type == "string" and test("^[1-9][0-9]{0,19}$"))
  and (.timeline | type == "number" and . > 0 and floor == .)
' <<< "$cluster_json" >/dev/null || { echo "PostgreSQL control metadata is invalid." >&2; exit 1; }
cluster_system_identifier=$(jq -er '.system_identifier' <<< "$cluster_json")
cluster_timeline=$(jq -er '.timeline' <<< "$cluster_json")
is_safe_system_identifier "$cluster_system_identifier" || exit 1

if [ "$MODE" = status ]; then
    [ -f "$MARKER_FILE" ] && [ ! -L "$MARKER_FILE" ] || {
        echo "Local PITR marker is missing or unsafe." >&2
        exit 1
    }
    jq -e --arg cluster "$cluster_system_identifier" '
      type == "object"
      and keys == ["cluster","completed_at","completed_epoch","cutoff_wal","kind","manifest_sha256","retained_sets","set_id","version","wal_spool_bytes"]
      and .version == 1 and .kind == "postgresql-local-rotation"
      and .cluster.system_identifier == $cluster
      and (.cluster.timeline | type == "number" and . > 0 and floor == .)
      and (.completed_epoch | type == "number" and . > 0 and floor == .)
      and (.set_id | test("^base_[0-9]{8}_[0-9]{6}$"))
      and (.cutoff_wal | test("^[A-F0-9]{24}$"))
      and (.manifest_sha256 | test("^[a-f0-9]{64}$"))
      and (.retained_sets | type == "number" and . >= 1 and . <= 2 and floor == .)
      and (.wal_spool_bytes | type == "number" and . >= 0 and floor == .)
    ' "$MARKER_FILE" >/dev/null || { echo "Local PITR marker is invalid." >&2; exit 1; }
    completed_epoch=$(jq -er '.completed_epoch' "$MARKER_FILE")
    now_epoch=$(date -u +%s)
    age=$((now_epoch - completed_epoch))
    [ "$age" -ge 0 ] && [ "$age" -le "$PITR_LOCAL_MAX_AGE_SECONDS" ] || {
        echo "Local PITR marker is stale (${age}s)." >&2
        exit 1
    }
    marker_set=$(jq -er '.set_id' "$MARKER_FILE")
    marker_manifest="${BACKUP_DIR}/${marker_set}.manifest.json"
    verify_local_base_set "$marker_manifest" "$cluster_system_identifier"
    actual_manifest_hash=$(_backup_manifest_sha256 "$marker_manifest")
    [ "$actual_manifest_hash" = "$(jq -er '.manifest_sha256' "$MARKER_FILE")" ] || {
        echo "Local PITR marker manifest digest drifted." >&2
        exit 1
    }
    current_spool_bytes=$(spool_bytes)
    [ "$current_spool_bytes" -le "$PITR_LOCAL_WAL_LIMIT_BYTES" ] || {
        echo "Local WAL spool exceeds the configured limit (${current_spool_bytes} bytes)." >&2
        exit 1
    }
    echo "Local PITR rotation is fresh (${age}s); spool=${current_spool_bytes} bytes."
    exit 0
fi

exec 8>"${PROJECT_DIR}/backups/.backup.lock"
flock -n 8 || { echo "Another Neryth backup writer is active." >&2; exit 1; }
exec 7>"${WAL_LOCAL_DIR}/.wal-archive.lock"
flock -n 7 || { echo "Another WAL archive run is active." >&2; exit 1; }
cleanup_incomplete_sets

recipient_info=$(resolve_backup_encryption_recipient \
    "$BACKUP_GPG_RECIPIENT" "${BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT:-}") || exit 1
IFS=$'\t' read -r _primary_fingerprint encryption_fingerprint <<< "$recipient_info"
unset recipient_info
gpg --batch --list-secret-keys "$BACKUP_SIGNING_FINGERPRINT" >/dev/null 2>&1 || {
    echo "The pinned backup signing key is unavailable." >&2
    exit 1
}

timestamp=$(date -u +%Y%m%d_%H%M%S)
set_id="base_${timestamp}"
is_safe_set_id "$set_id" || exit 1
plain_temp=$(mktemp "${BACKUP_DIR}/.${set_id}.tar.XXXXXX")
cipher_temp=$(mktemp "${BACKUP_DIR}/.${set_id}.tar.gpg.XXXXXX")
manifest_temp=$(mktemp "${BACKUP_DIR}/.${set_id}.manifest.json.XXXXXX")
signature_temp="${manifest_temp}.asc"
backup_manifest_temp=$(mktemp "${BACKUP_DIR}/.${set_id}.backup-manifest.XXXXXX")
verify_dir=$(mktemp -d "${BACKUP_DIR}/.${set_id}.verify.XXXXXX")
cleanup() {
    local status=$?
    set +e
    [ -z "$plain_temp" ] || rm -f -- "$plain_temp"
    [ -z "$cipher_temp" ] || rm -f -- "$cipher_temp"
    [ -z "$manifest_temp" ] || rm -f -- "$manifest_temp"
    [ -z "$signature_temp" ] || rm -f -- "$signature_temp"
    [ -z "$backup_manifest_temp" ] || rm -f -- "$backup_manifest_temp"
    [ -z "$verify_dir" ] || rm -rf -- "$verify_dir"
    return "$status"
}
trap 'status=$?; cleanup; exit "$status"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

docker compose -f "$COMPOSE_FILE" exec -T db \
    pg_basebackup -U "${POSTGRES_USER:-postgres}" -D - --format=tar \
    --wal-method=fetch --checkpoint=fast --manifest-checksums=SHA256 > "$plain_temp"
[ -s "$plain_temp" ] || { echo "Local physical base backup is empty." >&2; exit 1; }
tar -tf "$plain_temp" >/dev/null || { echo "Local physical base tar is invalid." >&2; exit 1; }
if tar -tf "$plain_temp" | grep -Eq '(^/|(^|/)\.\.(/|$))'; then
    echo "Local physical base tar contains an unsafe path." >&2
    exit 1
fi
tar -xOf "$plain_temp" backup_manifest > "$backup_manifest_temp" || {
    echo "Local physical base is missing backup_manifest." >&2
    exit 1
}
jq -e '
  ."PostgreSQL-Backup-Manifest-Version" == 1
  and (."WAL-Ranges" | type == "array" and length == 1)
  and (."WAL-Ranges"[0].Timeline | type == "number" and . > 0 and floor == .)
  and (."WAL-Ranges"[0]."Start-LSN" | type == "string" and test("^[A-F0-9]+/[A-F0-9]+$"))
  and (."WAL-Ranges"[0]."End-LSN" | type == "string" and test("^[A-F0-9]+/[A-F0-9]+$"))
  and (."Manifest-Checksum" | type == "string" and test("^[a-fA-F0-9]{64}$"))
' "$backup_manifest_temp" >/dev/null || { echo "PostgreSQL backup manifest is invalid." >&2; exit 1; }
manifest_timeline=$(jq -er '."WAL-Ranges"[0].Timeline' "$backup_manifest_temp")
[ "$manifest_timeline" = "$cluster_timeline" ] || {
    echo "Local base timeline does not match the current cluster." >&2
    exit 1
}
start_lsn=$(jq -er '."WAL-Ranges"[0]."Start-LSN"' "$backup_manifest_temp")
end_lsn=$(jq -er '."WAL-Ranges"[0]."End-LSN"' "$backup_manifest_temp")
wal_names=$(docker compose -f "$COMPOSE_FILE" exec -T db \
    psql -X -A -t -F '|' -v ON_ERROR_STOP=1 \
    -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" -c \
    "SELECT pg_walfile_name('${start_lsn}'::pg_lsn), pg_walfile_name(('${end_lsn}'::pg_lsn - 1));")
IFS='|' read -r start_wal end_wal <<< "$wal_names"
if ! is_safe_wal_name "$start_wal" || ! is_safe_wal_name "$end_wal"; then
    echo "Local base WAL boundary is invalid." >&2
    exit 1
fi
[[ "$start_wal" < "$end_wal" || "$start_wal" = "$end_wal" ]] || {
    echo "Local base WAL boundary is reversed." >&2
    exit 1
}

tar -xf "$plain_temp" -C "$verify_dir"
db_image=$(docker compose -f "$COMPOSE_FILE" config --format json | jq -er '.services.db.image')
[[ "$db_image" =~ @sha256:[a-f0-9]{64}$ ]] || {
    echo "Local PITR verification requires a digest-pinned PostgreSQL image." >&2
    exit 1
}
docker run --rm --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges:true --user "$(id -u):$(id -g)" \
    -v "${verify_dir}:/verify:ro" "$db_image" pg_verifybackup /verify >/dev/null

source_tar_hash=$(_backup_manifest_sha256 "$plain_temp")
source_tar_bytes=$(wc -c < "$plain_temp" | tr -d '[:space:]')
backup_manifest_hash=$(_backup_manifest_sha256 "$backup_manifest_temp")
gpg --batch --yes --trust-model always --encrypt -r "${encryption_fingerprint}!" \
    -o "$cipher_temp" "$plain_temp"
[ -s "$cipher_temp" ] || { echo "Local PITR encryption produced an empty artifact." >&2; exit 1; }
cipher_hash=$(_backup_manifest_sha256 "$cipher_temp")
cipher_bytes=$(wc -c < "$cipher_temp" | tr -d '[:space:]')
created_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
jq -cn \
    --arg set_id "$set_id" \
    --arg created_at "$created_at" \
    --arg system_identifier "$cluster_system_identifier" \
    --argjson timeline "$cluster_timeline" \
    --arg start_lsn "$start_lsn" --arg end_lsn "$end_lsn" \
    --arg start_wal "$start_wal" --arg end_wal "$end_wal" \
    --arg tar_sha256 "$source_tar_hash" --argjson tar_bytes "$source_tar_bytes" \
    --arg backup_manifest_sha256 "$backup_manifest_hash" \
    --arg path "pitr-local/${set_id}.tar.gpg" \
    --arg sha256 "$cipher_hash" --argjson bytes "$cipher_bytes" \
    '{version:1,kind:"postgresql-local-base",set_id:$set_id,created_at:$created_at,
      cluster:{system_identifier:$system_identifier,timeline:$timeline},
      recovery:{start_lsn:$start_lsn,end_lsn:$end_lsn,start_wal:$start_wal,end_wal:$end_wal},
      source:{backup_manifest_sha256:$backup_manifest_sha256,tar_sha256:$tar_sha256,tar_bytes:$tar_bytes},
      artifact:{path:$path,sha256:$sha256,bytes:$bytes}}' > "$manifest_temp"
chmod 600 "$cipher_temp" "$manifest_temp"
sign_backup_manifest "$manifest_temp" "$signature_temp" "$BACKUP_SIGNING_FINGERPRINT"
chmod 600 "$signature_temp"
verify_signature "$manifest_temp" "$signature_temp"

cipher_final="${BACKUP_DIR}/${set_id}.tar.gpg"
manifest_final="${BACKUP_DIR}/${set_id}.manifest.json"
signature_final="${manifest_final}.asc"
publish_no_replace "$cipher_temp" "$cipher_final" "Local PITR ciphertext"
cipher_temp=""
# The signed manifest is the set's commit marker, so publish it last. A crash
# before that point can leave only ignored ciphertext/signature orphans; it can
# never make an incomplete set eligible for retention or WAL pruning.
publish_no_replace "$signature_temp" "$signature_final" "Local PITR signature"
signature_temp=""
publish_no_replace "$manifest_temp" "$manifest_final" "Local PITR manifest"
manifest_temp=""
verify_local_base_set "$manifest_final" "$cluster_system_identifier"

complete_manifests=()
while IFS= read -r complete_manifest; do
    [ -n "$complete_manifest" ] || continue
    complete_manifests+=("$complete_manifest")
done < <(find "$BACKUP_DIR" -maxdepth 1 -type f \
    -name 'base_????????_??????.manifest.json' -print | LC_ALL=C sort -r)
retained_manifests=()
obsolete_manifests=()
for candidate_manifest in "${complete_manifests[@]}"; do
    verify_local_base_set "$candidate_manifest" "$cluster_system_identifier" || exit 1
    if [ "${#retained_manifests[@]}" -lt "$PITR_LOCAL_MAX_SETS" ]; then
        retained_manifests+=("$candidate_manifest")
    else
        obsolete_manifests+=("$candidate_manifest")
    fi
done
[ "${#retained_manifests[@]}" -ge 1 ] || { echo "No verified local PITR base was retained." >&2; exit 1; }

oldest_retained_manifest="${retained_manifests[${#retained_manifests[@]}-1]}"
cutoff_wal=$(jq -er '.recovery.end_wal' "$oldest_retained_manifest")
is_safe_wal_name "$cutoff_wal" || exit 1

prune_paths=()
while IFS='|' read -r wal_name wal_bytes; do
    [ -n "$wal_name" ] || continue
    [[ "$wal_bytes" =~ ^[0-9]+$ ]] || { echo "WAL spool inventory is invalid." >&2; exit 1; }
    if is_safe_wal_name "$wal_name" && [[ "$wal_name" < "$cutoff_wal" || "$wal_name" = "$cutoff_wal" ]]; then
        prune_paths+=("${WAL_CONTAINER_DIR}/${wal_name}")
    fi
done < <(list_spool | LC_ALL=C sort)

if [ "${#prune_paths[@]}" -gt 0 ]; then
    batch=()
    for wal_path in "${prune_paths[@]}"; do
        batch+=("$wal_path")
        if [ "${#batch[@]}" -eq 100 ]; then
            docker compose -f "$COMPOSE_FILE" exec -T db rm -- "${batch[@]}"
            batch=()
        fi
    done
    if [ "${#batch[@]}" -gt 0 ]; then
        docker compose -f "$COMPOSE_FILE" exec -T db rm -- "${batch[@]}"
    fi
fi

while IFS='|' read -r wal_name _wal_bytes; do
    [ -n "$wal_name" ] || continue
    if is_safe_wal_name "$wal_name" && [[ "$wal_name" < "$cutoff_wal" || "$wal_name" = "$cutoff_wal" ]]; then
        echo "WAL segment remained at or before the verified cutoff." >&2
        exit 1
    fi
done < <(list_spool | LC_ALL=C sort)

if [ "${#obsolete_manifests[@]}" -gt 0 ]; then
    for obsolete_manifest in "${obsolete_manifests[@]}"; do
        retire_local_base_set "$obsolete_manifest" "$cluster_system_identifier"
    done
fi

current_spool_bytes=$(spool_bytes)
[ "$current_spool_bytes" -le "$PITR_LOCAL_WAL_LIMIT_BYTES" ] || {
    echo "Local WAL spool remains above the configured hard alert limit (${current_spool_bytes} bytes)." >&2
    exit 1
}
manifest_hash=$(_backup_manifest_sha256 "$manifest_final")
completed_epoch=$(date -u +%s)
marker_temp=$(mktemp "${STATE_DIR}/.last-pitr-local.XXXXXX")
jq -cn \
    --arg completed_at "$created_at" --argjson completed_epoch "$completed_epoch" \
    --arg system_identifier "$cluster_system_identifier" --argjson timeline "$cluster_timeline" \
    --arg set_id "$set_id" --arg cutoff_wal "$cutoff_wal" \
    --arg manifest_sha256 "$manifest_hash" \
    --argjson retained_sets "${#retained_manifests[@]}" \
    --argjson wal_spool_bytes "$current_spool_bytes" \
    '{version:1,kind:"postgresql-local-rotation",cluster:{system_identifier:$system_identifier,timeline:$timeline},
      completed_at:$completed_at,completed_epoch:$completed_epoch,set_id:$set_id,cutoff_wal:$cutoff_wal,
      manifest_sha256:$manifest_sha256,retained_sets:$retained_sets,wal_spool_bytes:$wal_spool_bytes}' \
    > "$marker_temp"
chmod 600 "$marker_temp"
sync_path "$marker_temp"
mv -f -- "$marker_temp" "$MARKER_FILE"
sync_path "$STATE_DIR"

echo "Local PITR rotation committed ${set_id}; cutoff=${cutoff_wal}; spool=${current_spool_bytes} bytes."
