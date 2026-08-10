#!/usr/bin/env bash
# Archive completed PostgreSQL WAL segments to the immutable backup bucket.
# The database container must mount its archive directory at WAL_CONTAINER_DIR
# and use archive_command to copy completed segments there. The spool is read
# only through `docker compose exec db`; it never has to be host-mounted.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
MARKER_FILE="${STATE_DIR}/last-wal-archive.json"
WAL_LOCAL_DIR="${PROJECT_DIR}/backups/wal"
WAL_CONTAINER_DIR="${WAL_CONTAINER_DIR:-/var/lib/postgresql/wal-archive}"
MODE="archive"
DRY_RUN=false

usage() {
    echo "Usage: $0 [--archive|--status] [--dry-run]"
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --archive) MODE="archive" ;;
        --status) MODE="status" ;;
        --dry-run) DRY_RUN=true ;;
        -h|--help) usage; exit 0 ;;
        *) usage >&2; exit 2 ;;
    esac
    shift
done

if [ -f "${PROJECT_DIR}/.env" ]; then
    # Production .env is owner-only and already consumed this way by backup.sh.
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

is_safe_archive_name() {
    is_safe_wal_name "${1:-}" \
        || [[ "${1:-}" =~ ^[A-F0-9]{8}\.history$ ]] \
        || [[ "${1:-}" =~ ^[A-F0-9]{24}\.[A-F0-9]{8}\.backup$ ]]
}

if [ "$MODE" = "status" ]; then
    WAL_ARCHIVE_MAX_AGE_SECONDS="${WAL_ARCHIVE_MAX_AGE_SECONDS:-3900}"
    is_positive_integer "$WAL_ARCHIVE_MAX_AGE_SECONDS" || {
        echo "WAL_ARCHIVE_MAX_AGE_SECONDS must be a positive integer." >&2
        exit 2
    }
    [ -f "$MARKER_FILE" ] && [ ! -L "$MARKER_FILE" ] || {
        echo "WAL archive freshness marker is missing." >&2
        exit 1
    }
    command -v jq >/dev/null 2>&1 || { echo "jq is required." >&2; exit 1; }
    command -v docker >/dev/null 2>&1 || { echo "docker is required." >&2; exit 1; }
    jq -e '
      .version == 2
      and (.cluster.system_identifier | type == "string" and test("^[1-9][0-9]{0,19}$"))
      and (.completed_at | type == "string")
      and (.completed_epoch | type == "number" and . > 0 and floor == .)
      and (.segment | type == "string" and test("^[A-F0-9]{24}$"))
      and (.cipher_sha256 | type == "string" and test("^[a-f0-9]{64}$"))
    ' "$MARKER_FILE" >/dev/null || {
        echo "WAL archive freshness marker is not valid cluster-bound v2 evidence." >&2
        exit 1
    }
    completed_epoch=$(jq -er '.completed_epoch' "$MARKER_FILE")
    now_epoch=$(date -u +%s)
    age=$((now_epoch - completed_epoch))
    if [ "$age" -lt 0 ] || [ "$age" -gt "$WAL_ARCHIVE_MAX_AGE_SECONDS" ]; then
        echo "WAL archive is stale (${age}s)." >&2
        exit 1
    fi
    marker_system_identifier=$(jq -er \
        '.cluster.system_identifier' \
        "$MARKER_FILE") || {
            echo "WAL archive freshness marker is not cluster-bound v2 evidence." >&2
            exit 1
        }
    live_system_identifier=$(docker compose -f "$COMPOSE_FILE" exec -T db \
        psql -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" -Atqc \
        'SELECT system_identifier::text FROM pg_control_system();')
    is_safe_system_identifier "$live_system_identifier" \
        && [ "$marker_system_identifier" = "$live_system_identifier" ] || {
            echo "WAL archive freshness marker belongs to a different PostgreSQL cluster." >&2
            exit 1
        }
    echo "WAL archive is fresh (${age}s)."
    exit 0
fi

if [[ ! "${B2_BUCKET:-}" =~ ^[A-Za-z0-9][A-Za-z0-9.-]{4,48}[A-Za-z0-9]$ ]]; then
    echo "B2_BUCKET must be the validated private backup bucket." >&2
    exit 2
fi
B2_REMOTE_NAME="${B2_REMOTE_NAME:-b2-backup}"
[[ "$B2_REMOTE_NAME" =~ ^[A-Za-z0-9_-]+$ ]] || {
    echo "B2_REMOTE_NAME is unsafe." >&2
    exit 2
}
if [[ ! "$WAL_CONTAINER_DIR" =~ ^/[A-Za-z0-9_./-]+$ ]] || [[ "$WAL_CONTAINER_DIR" == *".."* ]]; then
    echo "WAL_CONTAINER_DIR is unsafe." >&2
    exit 2
fi

if [ "$DRY_RUN" = true ]; then
    echo "DRY RUN: validate immutable B2 policy, bind WAL to the PostgreSQL system identifier namespace, encrypt/sign completed segments, upload, then remove committed spool segments."
    exit 0
fi

for required in docker flock gpg jq rclone; do
    command -v "$required" >/dev/null 2>&1 || {
        echo "${required} is required for WAL archival." >&2
        exit 1
    }
done

# shellcheck disable=SC1091
source "${SCRIPT_DIR}/lib/b2-lifecycle.sh"
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/lib/backup-manifest.sh"

mkdir -p "$STATE_DIR" "$WAL_LOCAL_DIR"
chmod 700 "$STATE_DIR" "$WAL_LOCAL_DIR"
if [ -L "$STATE_DIR" ] || [ -L "$WAL_LOCAL_DIR" ]; then
    echo "WAL archive state paths must not be symlinks." >&2
    exit 1
fi
exec 7>"${WAL_LOCAL_DIR}/.wal-archive.lock"
flock -n 7 || { echo "Another WAL archive run is active." >&2; exit 1; }

RCLONE_CONTRACT="${WAL_LOCAL_DIR}/.rclone-contract.$$.conf"
PLAIN_TEMP=""
cleanup() {
    [ -z "$PLAIN_TEMP" ] || rm -f -- "$PLAIN_TEMP"
    rm -f -- "$RCLONE_CONTRACT"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

verify_local_wal_set() {
    local archive_name="$1"
    local cluster_system_identifier="$2"
    local plaintext_path="$3"
    local cipher_path="$4"
    local manifest_path="$5"
    local signature_path="$6"
    local status valid_count valid_fingerprint expected_fingerprint expected_source_hash expected_cipher_hash
    local expected_source_bytes expected_cipher_bytes actual_source_hash actual_cipher_hash
    local actual_source_bytes actual_cipher_bytes expected_remote_path

    status=$(gpg --batch --status-fd=1 --verify "$signature_path" "$manifest_path" 2>/dev/null) || {
        echo "Existing local WAL signature is invalid." >&2
        return 1
    }
    valid_count=$(awk '$2 == "VALIDSIG" { count += 1 } END { print count + 0 }' <<< "$status")
    valid_fingerprint=$(awk '$2 == "VALIDSIG" { print toupper($3) }' <<< "$status")
    expected_fingerprint=$(printf '%s' "$BACKUP_SIGNING_FINGERPRINT" | tr '[:lower:]' '[:upper:]')
    if [ "$valid_count" -ne 1 ] || [ "$valid_fingerprint" != "$expected_fingerprint" ]; then
        echo "Existing local WAL signature does not match the pinned signer." >&2
        return 1
    fi

    expected_remote_path="db/wal/${cluster_system_identifier}/${archive_name}.gpg"
    jq -e \
        --arg segment "$archive_name" \
        --arg system_identifier "$cluster_system_identifier" \
        --arg path "$expected_remote_path" \
        '.version == 2 and .kind == "postgresql-wal" and .segment == $segment
         and .cluster.system_identifier == $system_identifier
         and .artifact.path == $path
         and (.artifact.sha256 | type == "string" and test("^[a-f0-9]{64}$"))
         and (.artifact.bytes | type == "number" and . > 0 and floor == .)
         and (.source.sha256 | type == "string" and test("^[a-f0-9]{64}$"))
         and (.source.bytes | type == "number" and . > 0 and floor == .)' \
        "$manifest_path" >/dev/null || {
            echo "Existing local WAL manifest is invalid." >&2
            return 1
        }
    expected_source_hash=$(jq -er '.source.sha256' "$manifest_path")
    expected_source_bytes=$(jq -er '.source.bytes' "$manifest_path")
    expected_cipher_hash=$(jq -er '.artifact.sha256' "$manifest_path")
    expected_cipher_bytes=$(jq -er '.artifact.bytes' "$manifest_path")
    actual_source_hash=$(_backup_manifest_sha256 "$plaintext_path")
    actual_source_bytes=$(wc -c < "$plaintext_path" | tr -d '[:space:]')
    actual_cipher_hash=$(_backup_manifest_sha256 "$cipher_path")
    actual_cipher_bytes=$(wc -c < "$cipher_path" | tr -d '[:space:]')
    if [ "$actual_source_hash" != "$expected_source_hash" ] \
        || [ "$actual_source_bytes" != "$expected_source_bytes" ] \
        || [ "$actual_cipher_hash" != "$expected_cipher_hash" ] \
        || [ "$actual_cipher_bytes" != "$expected_cipher_bytes" ]; then
        echo "Existing local WAL artifact does not match its signed manifest or current spool source." >&2
        return 1
    fi
}

verify_legacy_local_wal_set() {
    local archive_name="$1"
    local plaintext_path="$2"
    local cipher_path="$3"
    local manifest_path="$4"
    local signature_path="$5"
    local status valid_count valid_fingerprint expected_fingerprint expected_source_hash expected_cipher_hash
    local expected_source_bytes expected_cipher_bytes actual_source_hash actual_cipher_hash
    local actual_source_bytes actual_cipher_bytes expected_remote_path

    status=$(gpg --batch --status-fd=1 --verify "$signature_path" "$manifest_path" 2>/dev/null) || {
        echo "Legacy local WAL signature is invalid." >&2
        return 1
    }
    valid_count=$(awk '$2 == "VALIDSIG" { count += 1 } END { print count + 0 }' <<< "$status")
    valid_fingerprint=$(awk '$2 == "VALIDSIG" { print toupper($3) }' <<< "$status")
    expected_fingerprint=$(printf '%s' "$BACKUP_SIGNING_FINGERPRINT" | tr '[:lower:]' '[:upper:]')
    if [ "$valid_count" -ne 1 ] || [ "$valid_fingerprint" != "$expected_fingerprint" ]; then
        echo "Legacy local WAL signature does not match the pinned signer." >&2
        return 1
    fi

    expected_remote_path="db/wal/${archive_name}.gpg"
    jq -e \
        --arg segment "$archive_name" \
        --arg path "$expected_remote_path" \
        '.version == 1 and .kind == "postgresql-wal" and .segment == $segment
         and (has("cluster") | not)
         and .artifact.path == $path
         and (.artifact.sha256 | type == "string" and test("^[a-f0-9]{64}$"))
         and (.artifact.bytes | type == "number" and . > 0 and floor == .)
         and (.source.sha256 | type == "string" and test("^[a-f0-9]{64}$"))
         and (.source.bytes | type == "number" and . > 0 and floor == .)' \
        "$manifest_path" >/dev/null || {
            echo "Legacy local WAL manifest is invalid." >&2
            return 1
        }
    expected_source_hash=$(jq -er '.source.sha256' "$manifest_path")
    expected_source_bytes=$(jq -er '.source.bytes' "$manifest_path")
    expected_cipher_hash=$(jq -er '.artifact.sha256' "$manifest_path")
    expected_cipher_bytes=$(jq -er '.artifact.bytes' "$manifest_path")
    actual_source_hash=$(_backup_manifest_sha256 "$plaintext_path")
    actual_source_bytes=$(wc -c < "$plaintext_path" | tr -d '[:space:]')
    actual_cipher_hash=$(_backup_manifest_sha256 "$cipher_path")
    actual_cipher_bytes=$(wc -c < "$cipher_path" | tr -d '[:space:]')
    if [ "$actual_source_hash" != "$expected_source_hash" ] \
        || [ "$actual_source_bytes" != "$expected_source_bytes" ] \
        || [ "$actual_cipher_hash" != "$expected_cipher_hash" ] \
        || [ "$actual_cipher_bytes" != "$expected_cipher_bytes" ]; then
        echo "Legacy local WAL set does not match the current cluster spool source." >&2
        return 1
    fi
}

if [[ ! "${BACKUP_GPG_RECIPIENT:-}" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]]; then
    echo "BACKUP_GPG_RECIPIENT must be a pinned full fingerprint." >&2
    exit 2
fi
if [[ ! "${BACKUP_SIGNING_FINGERPRINT:-}" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]]; then
    echo "BACKUP_SIGNING_FINGERPRINT must be a pinned full fingerprint." >&2
    exit 2
fi
recipient_info=$(resolve_backup_encryption_recipient \
    "$BACKUP_GPG_RECIPIENT" "${BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT:-}") || exit 1
IFS=$'\t' read -r _primary_fingerprint encryption_fingerprint <<< "$recipient_info"
unset recipient_info
gpg --batch --list-secret-keys "$BACKUP_SIGNING_FINGERPRINT" >/dev/null 2>&1 || {
    echo "The pinned backup signing key is unavailable." >&2
    exit 1
}

pin_b2_rclone_contract "$B2_REMOTE_NAME" "$RCLONE_CONTRACT"
verify_b2_immutable_backup_policy \
    "$B2_REMOTE_NAME" "$B2_BUCKET" \
    "${B2_REMOTE_RETAIN_DAYS:-90}" "${B2_HIDDEN_VERSION_GRACE_DAYS:-30}" \
    "$RCLONE_CONTRACT" || {
        echo "WAL upload refused because immutable backup policy did not verify." >&2
    exit 1
    }

cluster_system_identifier=$(docker compose -f "$COMPOSE_FILE" exec -T db \
    psql -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" -Atqc \
    'SELECT system_identifier::text FROM pg_control_system();')
is_safe_system_identifier "$cluster_system_identifier" || {
    echo "PostgreSQL returned an invalid system identifier." >&2
    exit 1
}
wal_local_cluster_dir="${WAL_LOCAL_DIR}/${cluster_system_identifier}"
if [ -e "$wal_local_cluster_dir" ] || [ -L "$wal_local_cluster_dir" ]; then
    [ -d "$wal_local_cluster_dir" ] && [ ! -L "$wal_local_cluster_dir" ] || {
        echo "Cluster-scoped WAL retry path must be a real directory." >&2
        exit 1
    }
else
    mkdir "$wal_local_cluster_dir"
fi
chmod 700 "$wal_local_cluster_dir"

# An idle PostgreSQL instance can legally keep pg_switch_wal() at the boundary
# of a segment that was already archived and removed from the spool. Emit one
# fixed, non-transactional logical message first so every scheduled run owns a
# new completed segment instead of timing out on an already-.done filename.
switched_wal=$(docker compose -f "$COMPOSE_FILE" exec -T db \
    psql -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" \
    -Atqc "WITH emitted AS MATERIALIZED (\
        SELECT pg_catalog.pg_logical_emit_message(\
            false, 'neryth-wal-archive', 'archive-boundary'\
        )\
    )\
    SELECT pg_catalog.pg_walfile_name(pg_catalog.pg_switch_wal())\
    FROM emitted;")
is_safe_wal_name "$switched_wal" || {
    echo "PostgreSQL returned an invalid WAL segment name." >&2
    exit 1
}

for _attempt in $(seq 1 30); do
    if docker compose -f "$COMPOSE_FILE" exec -T db \
        test -f "${WAL_CONTAINER_DIR}/${switched_wal}"; then
        break
    fi
    sleep 1
done
docker compose -f "$COMPOSE_FILE" exec -T db \
    test -f "${WAL_CONTAINER_DIR}/${switched_wal}" || {
        echo "The switched WAL segment was not archived in time." >&2
        exit 1
    }

mapfile -t wal_names < <(docker compose -f "$COMPOSE_FILE" exec -T db \
    find "$WAL_CONTAINER_DIR" -maxdepth 1 -type f -printf '%f\n' | LC_ALL=C sort)
[ "${#wal_names[@]}" -gt 0 ] || { echo "No completed WAL segment is available." >&2; exit 1; }

# A v1 cache has no cluster identity. It may be converted only while the exact
# plaintext still exists in this cluster's spool, and only after its signature,
# source hash, and complete triplet are revalidated below. Reject partial or
# orphaned v1 artifacts before any provider write.
for legacy_artifact in \
    "$WAL_LOCAL_DIR"/*.gpg \
    "$WAL_LOCAL_DIR"/*.manifest.json \
    "$WAL_LOCAL_DIR"/*.manifest.json.asc; do
    [ -e "$legacy_artifact" ] || continue
    [ -f "$legacy_artifact" ] && [ ! -L "$legacy_artifact" ] || {
        echo "Legacy unscoped local WAL cache contains an unsafe entry." >&2
        exit 1
    }
    legacy_name=$(basename -- "$legacy_artifact")
    case "$legacy_name" in
        *.manifest.json.asc) legacy_archive_name="${legacy_name%.manifest.json.asc}" ;;
        *.manifest.json) legacy_archive_name="${legacy_name%.manifest.json}" ;;
        *.gpg) legacy_archive_name="${legacy_name%.gpg}" ;;
        *) echo "Legacy unscoped local WAL cache name is unsafe." >&2; exit 1 ;;
    esac
    is_safe_archive_name "$legacy_archive_name" || {
        echo "Legacy unscoped local WAL cache name is unsafe." >&2
        exit 1
    }
    legacy_cipher_path="${WAL_LOCAL_DIR}/${legacy_archive_name}.gpg"
    legacy_manifest_path="${WAL_LOCAL_DIR}/${legacy_archive_name}.manifest.json"
    legacy_signature_path="${legacy_manifest_path}.asc"
    for required_legacy_artifact in \
        "$legacy_cipher_path" "$legacy_manifest_path" "$legacy_signature_path"; do
        [ -f "$required_legacy_artifact" ] && [ ! -L "$required_legacy_artifact" ] || {
            echo "Incomplete legacy unscoped local WAL retry set requires operator review." >&2
            exit 1
        }
    done
    legacy_has_spool=false
    for spool_archive_name in "${wal_names[@]}"; do
        if [ "$spool_archive_name" = "$legacy_archive_name" ]; then
            legacy_has_spool=true
            break
        fi
    done
    [ "$legacy_has_spool" = true ] || {
        echo "Legacy unscoped local WAL retry set has no matching cluster spool source." >&2
        exit 1
    }
done

last_wal=""
last_hash=""
for archive_name in "${wal_names[@]}"; do
    [ -n "$archive_name" ] || continue
    is_safe_archive_name "$archive_name" || {
        echo "Unsafe entry found in the WAL spool." >&2
        exit 1
    }
    PLAIN_TEMP=$(mktemp "${WAL_LOCAL_DIR}/.${archive_name}.plain.XXXXXX")
    cipher_path="${wal_local_cluster_dir}/${archive_name}.gpg"
    manifest_path="${wal_local_cluster_dir}/${archive_name}.manifest.json"
    signature_path="${manifest_path}.asc"
    legacy_cipher_path="${WAL_LOCAL_DIR}/${archive_name}.gpg"
    legacy_manifest_path="${WAL_LOCAL_DIR}/${archive_name}.manifest.json"
    legacy_signature_path="${legacy_manifest_path}.asc"
    docker compose -f "$COMPOSE_FILE" exec -T db \
        cat "${WAL_CONTAINER_DIR}/${archive_name}" > "$PLAIN_TEMP"
    [ -s "$PLAIN_TEMP" ] || { echo "Archived PostgreSQL recovery file is empty." >&2; exit 1; }
    local_artifact_count=0
    for local_artifact in "$cipher_path" "$manifest_path" "$signature_path"; do
        if [ -e "$local_artifact" ] || [ -L "$local_artifact" ]; then
            [ -f "$local_artifact" ] && [ ! -L "$local_artifact" ] || {
                echo "Cluster-scoped local WAL retry set contains an unsafe entry." >&2
                exit 1
            }
            local_artifact_count=$((local_artifact_count + 1))
        fi
    done
    if [ "$local_artifact_count" -ne 0 ] && [ "$local_artifact_count" -ne 3 ]; then
        echo "Incomplete local WAL retry set requires operator review." >&2
        exit 1
    fi
    if [ "$local_artifact_count" -eq 3 ]; then
        verify_local_wal_set \
            "$archive_name" "$cluster_system_identifier" \
            "$PLAIN_TEMP" "$cipher_path" "$manifest_path" "$signature_path"
    else
        source_hash=$(_backup_manifest_sha256 "$PLAIN_TEMP")
        source_bytes=$(wc -c < "$PLAIN_TEMP" | tr -d '[:space:]')
        gpg --batch --yes --trust-model always --encrypt -r "${encryption_fingerprint}!" \
            -o "$cipher_path" "$PLAIN_TEMP"
        cipher_hash=$(_backup_manifest_sha256 "$cipher_path")
        cipher_bytes=$(wc -c < "$cipher_path" | tr -d '[:space:]')
        created_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
        jq -cn \
            --arg system_identifier "$cluster_system_identifier" \
            --arg segment "$archive_name" \
            --arg created_at "$created_at" \
            --arg path "db/wal/${cluster_system_identifier}/${archive_name}.gpg" \
            --arg source_sha256 "$source_hash" \
            --argjson source_bytes "$source_bytes" \
            --arg cipher_sha256 "$cipher_hash" \
            --argjson cipher_bytes "$cipher_bytes" \
            '{version:2,kind:"postgresql-wal",cluster:{system_identifier:$system_identifier},segment:$segment,
              created_at:$created_at,source:{sha256:$source_sha256,bytes:$source_bytes},
              artifact:{path:$path,sha256:$cipher_sha256,bytes:$cipher_bytes}}' \
            > "$manifest_path"
        chmod 600 "$cipher_path" "$manifest_path"
        sign_backup_manifest "$manifest_path" "$signature_path" "$BACKUP_SIGNING_FINGERPRINT"
    fi
    legacy_artifact_count=0
    for legacy_artifact in "$legacy_cipher_path" "$legacy_manifest_path" "$legacy_signature_path"; do
        [ ! -e "$legacy_artifact" ] || legacy_artifact_count=$((legacy_artifact_count + 1))
    done
    if [ "$legacy_artifact_count" -ne 0 ] && [ "$legacy_artifact_count" -ne 3 ]; then
        echo "Incomplete legacy unscoped local WAL retry set requires operator review." >&2
        exit 1
    fi
    if [ "$legacy_artifact_count" -eq 3 ]; then
        verify_legacy_local_wal_set \
            "$archive_name" "$PLAIN_TEMP" \
            "$legacy_cipher_path" "$legacy_manifest_path" "$legacy_signature_path"
        legacy_quarantine_root="${WAL_LOCAL_DIR}/legacy-v1-quarantine"
        legacy_quarantine_dir="${legacy_quarantine_root}/${cluster_system_identifier}"
        if [ -e "$legacy_quarantine_root" ] || [ -L "$legacy_quarantine_root" ]; then
            [ -d "$legacy_quarantine_root" ] && [ ! -L "$legacy_quarantine_root" ] || {
                echo "Legacy WAL quarantine root must be a real directory." >&2
                exit 1
            }
        else
            mkdir "$legacy_quarantine_root"
        fi
        if [ -e "$legacy_quarantine_dir" ] || [ -L "$legacy_quarantine_dir" ]; then
            [ -d "$legacy_quarantine_dir" ] && [ ! -L "$legacy_quarantine_dir" ] || {
                echo "Legacy WAL cluster quarantine must be a real directory." >&2
                exit 1
            }
        else
            mkdir "$legacy_quarantine_dir"
        fi
        chmod 700 "$legacy_quarantine_root" "$legacy_quarantine_dir"
        for legacy_artifact in "$legacy_cipher_path" "$legacy_manifest_path" "$legacy_signature_path"; do
            quarantine_target="${legacy_quarantine_dir}/$(basename -- "$legacy_artifact")"
            [ ! -e "$quarantine_target" ] && [ ! -L "$quarantine_target" ] || {
                echo "Legacy WAL quarantine target already exists." >&2
                exit 1
            }
        done
    fi
    rm -f -- "$PLAIN_TEMP"
    PLAIN_TEMP=""
    cipher_hash=$(_backup_manifest_sha256 "$cipher_path")

    rclone --config "$RCLONE_CONTRACT" copyto "$cipher_path" \
        "${B2_REMOTE_NAME}:${B2_BUCKET}/db/wal/${cluster_system_identifier}/${archive_name}.gpg" --checksum --immutable
    rclone --config "$RCLONE_CONTRACT" copyto "$manifest_path" \
        "${B2_REMOTE_NAME}:${B2_BUCKET}/manifests/wal/${cluster_system_identifier}/${archive_name}.manifest.json" --checksum --immutable
    rclone --config "$RCLONE_CONTRACT" copyto "$signature_path" \
        "${B2_REMOTE_NAME}:${B2_BUCKET}/manifests/wal/${cluster_system_identifier}/${archive_name}.manifest.json.asc" --checksum --immutable
    if [ "$legacy_artifact_count" -eq 3 ]; then
        mv -- "$legacy_cipher_path" "$legacy_manifest_path" "$legacy_signature_path" \
            "$legacy_quarantine_dir/"
    fi
    docker compose -f "$COMPOSE_FILE" exec -T db \
        rm -f -- "${WAL_CONTAINER_DIR}/${archive_name}"
    if is_safe_wal_name "$archive_name"; then
        last_wal="$archive_name"
        last_hash="$cipher_hash"
    fi
done

[ -n "$last_wal" ] || { echo "No completed WAL segment was committed." >&2; exit 1; }

completed_epoch=$(date -u +%s)
completed_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
marker_temp=$(mktemp "${STATE_DIR}/.last-wal-archive.XXXXXX")
jq -cn \
    --arg system_identifier "$cluster_system_identifier" \
    --arg completed_at "$completed_at" \
    --argjson completed_epoch "$completed_epoch" \
    --arg segment "$last_wal" \
    --arg cipher_sha256 "$last_hash" \
    '{version:2,cluster:{system_identifier:$system_identifier},completed_at:$completed_at,
      completed_epoch:$completed_epoch,segment:$segment,cipher_sha256:$cipher_sha256}' \
    > "$marker_temp"
chmod 600 "$marker_temp"
mv -f -- "$marker_temp" "$MARKER_FILE"

# Local ciphertext is a short outage buffer; immutable provider retention is
# authoritative. Plaintext was removed before any retention work.
find "$wal_local_cluster_dir" -maxdepth 1 -type f \
    \( -name '*.gpg' -o -name '*.manifest.json' -o -name '*.manifest.json.asc' \) \
    -mmin +2880 -delete

echo "WAL archive committed through segment ${last_wal}."
