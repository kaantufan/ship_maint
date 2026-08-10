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
QUARANTINE_JOURNAL="${WAL_LOCAL_DIR}/.legacy-v1-quarantine-journal.json"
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

array_contains() {
    local needle="$1"
    shift
    local candidate
    for candidate in "$@"; do
        [ "$candidate" != "$needle" ] || return 0
    done
    return 1
}

file_mode_and_owner() {
    local path="$1"
    if stat -f '%Lp %u' "$path" >/dev/null 2>&1; then
        stat -f '%Lp %u' "$path"
    else
        stat -c '%a %u' "$path"
    fi
}

file_device() {
    local path="$1"
    if stat -f '%d' "$path" >/dev/null 2>&1; then
        stat -f '%d' "$path"
    else
        stat -c '%d' "$path"
    fi
}

file_link_count() {
    local path="$1"
    if stat -f '%l' "$path" >/dev/null 2>&1; then
        stat -f '%l' "$path"
    else
        stat -c '%h' "$path"
    fi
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
LEGACY_MIGRATION_DIR=""
JOURNAL_TEMP=""
JOURNAL_ENTRIES_TEMP=""
cleanup() {
    [ -z "$PLAIN_TEMP" ] || rm -f -- "$PLAIN_TEMP"
    [ -z "$LEGACY_MIGRATION_DIR" ] || rm -rf -- "$LEGACY_MIGRATION_DIR"
    [ -z "$JOURNAL_TEMP" ] || rm -f -- "$JOURNAL_TEMP"
    [ -z "$JOURNAL_ENTRIES_TEMP" ] || rm -f -- "$JOURNAL_ENTRIES_TEMP"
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

read_exact_manifest_signer() {
    local manifest_path="$1" signature_path="$2" status valid_count valid_fingerprint
    status=$(gpg --batch --status-fd=1 --verify "$signature_path" "$manifest_path" 2>/dev/null) || {
        echo "Legacy local WAL signature is invalid." >&2
        return 1
    }
    valid_count=$(awk '$2 == "VALIDSIG" { count += 1 } END { print count + 0 }' <<< "$status")
    valid_fingerprint=$(awk '$2 == "VALIDSIG" { print toupper($3) }' <<< "$status")
    [ "$valid_count" -eq 1 ] \
        && [[ "$valid_fingerprint" =~ ^([A-F0-9]{40}|[A-F0-9]{64})$ ]] || {
            echo "Legacy local WAL signature is ambiguous or malformed." >&2
            return 1
        }
    printf '%s\n' "$valid_fingerprint"
}

verify_legacy_local_wal_metadata() {
    local archive_name="$1"
    local cipher_path="$2"
    local manifest_path="$3"
    local signature_path="$4"
    local expected_signer="$5"
    local actual_signer expected_fingerprint expected_cipher_hash expected_cipher_bytes
    local actual_cipher_hash actual_cipher_bytes expected_remote_path

    actual_signer=$(read_exact_manifest_signer "$manifest_path" "$signature_path") || return 1
    expected_fingerprint=$(printf '%s' "$expected_signer" | tr '[:lower:]' '[:upper:]')
    [ "$actual_signer" = "$expected_fingerprint" ] || {
        echo "Legacy local WAL signature does not match its classified pinned signer." >&2
        return 1
    }
    expected_remote_path="db/wal/${archive_name}.gpg"
    jq -e \
        --arg segment "$archive_name" \
        --arg path "$expected_remote_path" \
        '(keys | sort) == ["artifact","created_at","kind","segment","source","version"]
         and .version == 1 and .kind == "postgresql-wal" and .segment == $segment
         and (has("cluster") | not)
         and (.created_at | type == "string" and test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$"))
         and (.source | keys | sort) == ["bytes","sha256"]
         and (.artifact | keys | sort) == ["bytes","path","sha256"]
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
    actual_cipher_hash=$(_backup_manifest_sha256 "$cipher_path")
    actual_cipher_bytes=$(wc -c < "$cipher_path" | tr -d '[:space:]')
    if [ "$actual_cipher_hash" != "$expected_cipher_hash" ] \
        || [ "$actual_cipher_bytes" != "$expected_cipher_bytes" ]; then
        echo "Legacy local WAL ciphertext does not match its signed manifest." >&2
        return 1
    fi
}

verify_legacy_local_wal_set() {
    local archive_name="$1"
    local plaintext_path="$2"
    local cipher_path="$3"
    local manifest_path="$4"
    local signature_path="$5"
    local expected_source_hash expected_source_bytes actual_source_hash actual_source_bytes

    verify_legacy_local_wal_metadata \
        "$archive_name" "$cipher_path" "$manifest_path" "$signature_path" \
        "$BACKUP_SIGNING_FINGERPRINT" || return 1
    expected_source_hash=$(jq -er '.source.sha256' "$manifest_path")
    expected_source_bytes=$(jq -er '.source.bytes' "$manifest_path")
    actual_source_hash=$(_backup_manifest_sha256 "$plaintext_path")
    actual_source_bytes=$(wc -c < "$plaintext_path" | tr -d '[:space:]')
    if [ "$actual_source_hash" != "$expected_source_hash" ] \
        || [ "$actual_source_bytes" != "$expected_source_bytes" ]; then
        echo "Legacy local WAL set does not match the verified plaintext source." >&2
        return 1
    fi
}

verify_identical_files() {
    local local_path="$1" remote_path="$2" local_hash remote_hash local_bytes remote_bytes
    local_hash=$(_backup_manifest_sha256 "$local_path")
    remote_hash=$(_backup_manifest_sha256 "$remote_path")
    local_bytes=$(wc -c < "$local_path" | tr -d '[:space:]')
    remote_bytes=$(wc -c < "$remote_path" | tr -d '[:space:]')
    if [ "$local_hash" != "$remote_hash" ] || [ "$local_bytes" != "$remote_bytes" ]; then
        echo "Remote legacy WAL readback does not exactly match the local committed set." >&2
        return 1
    fi
}

ensure_owner_directory() {
    local directory="$1" description="$2" directory_mode directory_owner
    if [ -e "$directory" ] || [ -L "$directory" ]; then
        [ -d "$directory" ] && [ ! -L "$directory" ] || {
            echo "${description} must be a real directory." >&2
            return 1
        }
    else
        mkdir "$directory"
    fi
    chmod 700 "$directory"
    read -r directory_mode directory_owner < <(file_mode_and_owner "$directory")
    [ "$directory_owner" = "$(id -u)" ] && [ "$directory_mode" = 700 ] || {
        echo "${description} must be owner-owned and mode 0700." >&2
        return 1
    }
}

verify_quarantine_targets_available() {
    local quarantine_dir="$1"
    shift
    local archive_name suffix target
    for archive_name in "$@"; do
        for suffix in .gpg .manifest.json .manifest.json.asc; do
            target="${quarantine_dir}/${archive_name}${suffix}"
            [ ! -e "$target" ] && [ ! -L "$target" ] || {
                echo "Legacy WAL quarantine target already exists." >&2
                return 1
            }
        done
    done
}

verify_owner_only_regular_file() {
    local path="$1" description="$2" file_mode file_owner
    [ -f "$path" ] && [ ! -L "$path" ] || {
        echo "${description} must be a regular non-symlink file." >&2
        return 1
    }
    read -r file_mode file_owner < <(file_mode_and_owner "$path")
    [ "$file_owner" = "$(id -u)" ] && (( (8#$file_mode & 8#077) == 0 )) \
        && [ "$(file_link_count "$path")" -eq 1 ] || {
            echo "${description} must be owner-owned, owner-only, and non-hardlinked." >&2
            return 1
        }
}

verify_journal_artifact() {
    local path="$1" expected_hash="$2" expected_bytes="$3" actual_hash actual_bytes
    verify_owner_only_regular_file "$path" "Quarantine journal artifact" || return 1
    actual_hash=$(_backup_manifest_sha256 "$path")
    actual_bytes=$(wc -c < "$path" | tr -d '[:space:]')
    [ "$actual_hash" = "$expected_hash" ] && [ "$actual_bytes" = "$expected_bytes" ] || {
        echo "Quarantine journal artifact hash or byte count drifted." >&2
        return 1
    }
}

validate_quarantine_journal() {
    local journal_path="$1" journal_mode journal_owner journal_bytes
    verify_owner_only_regular_file "$journal_path" "Legacy WAL quarantine journal" || return 1
    read -r journal_mode journal_owner < <(file_mode_and_owner "$journal_path")
    [ "$journal_owner" = "$(id -u)" ] && [ "$journal_mode" = 600 ] || {
        echo "Legacy WAL quarantine journal must be owner-owned and mode 0600." >&2
        return 1
    }
    journal_bytes=$(wc -c < "$journal_path" | tr -d '[:space:]')
    [ "$journal_bytes" -gt 0 ] && [ "$journal_bytes" -le 4194304 ] || {
        echo "Legacy WAL quarantine journal size is invalid." >&2
        return 1
    }
    jq -e '
      type == "object"
      and keys == ["created_at","kind","sets","version"]
      and .version == 1
      and .kind == "legacy-wal-quarantine-journal"
      and (.created_at | type == "string" and test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$"))
      and (.sets | type == "array" and length > 0 and length <= 10000)
      and ((.sets | map(.archive) | unique | length) == (.sets | length))
      and all(.sets[];
        type == "object"
        and keys == ["archive","artifacts","category","destination"]
        and (.archive | type == "string" and test("^([A-F0-9]{24}|[A-F0-9]{8}\\.history|[A-F0-9]{24}\\.[A-F0-9]{8}\\.backup)$"))
        and (.category == "migrated-target-v2" or .category == "target-flat-committed" or .category == "source-signed")
        and (.destination | type == "string" and test("^(legacy-v1-quarantine/[1-9][0-9]{0,19}|legacy-v1-target-committed-quarantine/([A-F0-9]{40}|[A-F0-9]{64})|legacy-v1-source-quarantine/([A-F0-9]{40}|[A-F0-9]{64}))$"))
        and (.artifacts | type == "array" and length == 3)
        and [.artifacts[].suffix] == [".gpg",".manifest.json",".manifest.json.asc"]
        and all(.artifacts[];
          type == "object" and keys == ["bytes","sha256","suffix"]
          and (.sha256 | type == "string" and test("^[a-f0-9]{64}$"))
          and (.bytes | type == "number" and . > 0 and floor == .)))
    ' "$journal_path" >/dev/null || {
        echo "Legacy WAL quarantine journal contract is invalid." >&2
        return 1
    }
}

resume_quarantine_journal() {
    local journal_sha set_json archive_name category destination destination_dir identifier expected_destination
    local artifact_json suffix expected_hash expected_bytes source_path destination_path
    local source_present destination_present
    if [ ! -e "$QUARANTINE_JOURNAL" ] && [ ! -L "$QUARANTINE_JOURNAL" ]; then
        return 0
    fi
    validate_quarantine_journal "$QUARANTINE_JOURNAL" || return 1
    journal_sha=$(_backup_manifest_sha256 "$QUARANTINE_JOURNAL")

    while IFS= read -r set_json; do
        archive_name=$(jq -er '.archive' <<< "$set_json")
        category=$(jq -er '.category' <<< "$set_json")
        destination=$(jq -er '.destination' <<< "$set_json")
        is_safe_archive_name "$archive_name" || {
            echo "Legacy WAL quarantine journal archive name is unsafe." >&2
            return 1
        }
        identifier="${destination##*/}"
        case "$category" in
            migrated-target-v2)
                is_safe_system_identifier "$identifier" || return 1
                expected_destination="legacy-v1-quarantine/${identifier}"
                ;;
            target-flat-committed)
                [[ "$identifier" =~ ^([A-F0-9]{40}|[A-F0-9]{64})$ ]] || return 1
                expected_destination="legacy-v1-target-committed-quarantine/${identifier}"
                ;;
            source-signed)
                [[ "$identifier" =~ ^([A-F0-9]{40}|[A-F0-9]{64})$ ]] || return 1
                expected_destination="legacy-v1-source-quarantine/${identifier}"
                ;;
            *) return 1 ;;
        esac
        [ "$destination" = "$expected_destination" ] || {
            echo "Legacy WAL quarantine journal category and destination disagree." >&2
            return 1
        }
        destination_dir="${WAL_LOCAL_DIR}/${expected_destination}"
        [ -d "$destination_dir" ] && [ ! -L "$destination_dir" ] || {
            echo "Legacy WAL quarantine journal destination is missing or unsafe." >&2
            return 1
        }
        local destination_mode destination_owner
        read -r destination_mode destination_owner < <(file_mode_and_owner "$destination_dir")
        [ "$destination_owner" = "$(id -u)" ] && [ "$destination_mode" = 700 ] \
            && [ "$(file_device "$WAL_LOCAL_DIR")" = "$(file_device "$destination_dir")" ] || {
                echo "Legacy WAL quarantine journal destination ownership, mode, or filesystem is invalid." >&2
                return 1
            }

        while IFS= read -r artifact_json; do
            suffix=$(jq -er '.suffix' <<< "$artifact_json")
            expected_hash=$(jq -er '.sha256' <<< "$artifact_json")
            expected_bytes=$(jq -er '.bytes' <<< "$artifact_json")
            source_path="${WAL_LOCAL_DIR}/${archive_name}${suffix}"
            destination_path="${destination_dir}/${archive_name}${suffix}"
            source_present=false
            destination_present=false
            if [ -e "$source_path" ] || [ -L "$source_path" ]; then source_present=true; fi
            if [ -e "$destination_path" ] || [ -L "$destination_path" ]; then destination_present=true; fi
            if [ "$source_present" = false ] && [ "$destination_present" = false ]; then
                echo "Quarantine journal artifact is missing from both expected locations." >&2
                return 1
            fi
            if [ "$source_present" = true ]; then
                verify_journal_artifact "$source_path" "$expected_hash" "$expected_bytes" || return 1
            fi
            if [ "$destination_present" = true ]; then
                verify_journal_artifact "$destination_path" "$expected_hash" "$expected_bytes" || return 1
            fi
            if [ "$source_present" = true ] && [ "$destination_present" = true ]; then
                cmp -s -- "$source_path" "$destination_path" || {
                    echo "Duplicate quarantine journal artifacts are not byte-identical." >&2
                    return 1
                }
                rm -f -- "$source_path"
            elif [ "$source_present" = true ]; then
                mv -- "$source_path" "$destination_path"
            fi
            if [ -e "$source_path" ] || [ -L "$source_path" ] \
                || ! verify_journal_artifact "$destination_path" "$expected_hash" "$expected_bytes"; then
                echo "Quarantine journal artifact did not reach its exact destination." >&2
                return 1
            fi
        done < <(jq -c '.artifacts[]' <<< "$set_json")
    done < <(jq -c '.sets[]' "$QUARANTINE_JOURNAL")

    [ "$(_backup_manifest_sha256 "$QUARANTINE_JOURNAL")" = "$journal_sha" ] || {
        echo "Legacy WAL quarantine journal changed during recovery." >&2
        return 1
    }
    rm -f -- "$QUARANTINE_JOURNAL"
}

append_quarantine_journal_entry() {
    local archive_name="$1" category="$2" destination="$3"
    local cipher_path manifest_path signature_path cipher_hash manifest_hash signature_hash
    local cipher_bytes manifest_bytes signature_bytes
    cipher_path="${WAL_LOCAL_DIR}/${archive_name}.gpg"
    manifest_path="${WAL_LOCAL_DIR}/${archive_name}.manifest.json"
    signature_path="${manifest_path}.asc"
    for artifact_path in "$cipher_path" "$manifest_path" "$signature_path"; do
        verify_owner_only_regular_file "$artifact_path" "Legacy WAL quarantine source" || return 1
    done
    cipher_hash=$(_backup_manifest_sha256 "$cipher_path")
    manifest_hash=$(_backup_manifest_sha256 "$manifest_path")
    signature_hash=$(_backup_manifest_sha256 "$signature_path")
    cipher_bytes=$(wc -c < "$cipher_path" | tr -d '[:space:]')
    manifest_bytes=$(wc -c < "$manifest_path" | tr -d '[:space:]')
    signature_bytes=$(wc -c < "$signature_path" | tr -d '[:space:]')
    jq -cn \
        --arg archive "$archive_name" --arg category "$category" --arg destination "$destination" \
        --arg cipherHash "$cipher_hash" --argjson cipherBytes "$cipher_bytes" \
        --arg manifestHash "$manifest_hash" --argjson manifestBytes "$manifest_bytes" \
        --arg signatureHash "$signature_hash" --argjson signatureBytes "$signature_bytes" \
        '{archive:$archive,category:$category,destination:$destination,
          artifacts:[
            {suffix:".gpg",sha256:$cipherHash,bytes:$cipherBytes},
            {suffix:".manifest.json",sha256:$manifestHash,bytes:$manifestBytes},
            {suffix:".manifest.json.asc",sha256:$signatureHash,bytes:$signatureBytes}]}' \
        >> "$JOURNAL_ENTRIES_TEMP"
}

create_quarantine_journal() {
    local created_at archive_name
    local total_sets=$((${#target_legacy_migrate_names[@]} + ${#target_legacy_committed_names[@]} + ${#source_legacy_names[@]}))
    [ "$total_sets" -gt 0 ] || return 0
    [ ! -e "$QUARANTINE_JOURNAL" ] && [ ! -L "$QUARANTINE_JOURNAL" ] || {
        echo "A legacy WAL quarantine journal already exists." >&2
        return 1
    }
    JOURNAL_ENTRIES_TEMP=$(mktemp "${WAL_LOCAL_DIR}/.legacy-v1-quarantine-entries.XXXXXX")
    chmod 600 "$JOURNAL_ENTRIES_TEMP"
    if [ "${#target_legacy_migrate_names[@]}" -gt 0 ]; then
        for archive_name in "${target_legacy_migrate_names[@]}"; do
            append_quarantine_journal_entry "$archive_name" "migrated-target-v2" \
                "legacy-v1-quarantine/${cluster_system_identifier}" || return 1
        done
    fi
    if [ "${#target_legacy_committed_names[@]}" -gt 0 ]; then
        for archive_name in "${target_legacy_committed_names[@]}"; do
            append_quarantine_journal_entry "$archive_name" "target-flat-committed" \
                "legacy-v1-target-committed-quarantine/${target_signer_normalized}" || return 1
        done
    fi
    if [ "${#source_legacy_names[@]}" -gt 0 ]; then
        for archive_name in "${source_legacy_names[@]}"; do
            append_quarantine_journal_entry "$archive_name" "source-signed" \
                "legacy-v1-source-quarantine/${source_signer_normalized}" || return 1
        done
    fi
    created_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    JOURNAL_TEMP=$(mktemp "${WAL_LOCAL_DIR}/.legacy-v1-quarantine-journal.XXXXXX")
    jq -s --arg createdAt "$created_at" \
        '{version:1,kind:"legacy-wal-quarantine-journal",created_at:$createdAt,sets:.}' \
        "$JOURNAL_ENTRIES_TEMP" > "$JOURNAL_TEMP"
    chmod 600 "$JOURNAL_TEMP"
    validate_quarantine_journal "$JOURNAL_TEMP" || return 1
    [ ! -e "$QUARANTINE_JOURNAL" ] && [ ! -L "$QUARANTINE_JOURNAL" ] || {
        echo "Legacy WAL quarantine journal appeared before atomic commit." >&2
        return 1
    }
    mv -- "$JOURNAL_TEMP" "$QUARANTINE_JOURNAL" || {
        echo "Legacy WAL quarantine journal could not be committed atomically." >&2
        return 1
    }
    JOURNAL_TEMP=""
    rm -f -- "$JOURNAL_ENTRIES_TEMP"
    JOURNAL_ENTRIES_TEMP=""
}

# A prior run may have committed every remote v2 object and then stopped between
# same-filesystem quarantine renames. Finish that exact signed/hash-bound move
# before touching the provider or classifying any new local cache.
resume_quarantine_journal

if [[ ! "${BACKUP_GPG_RECIPIENT:-}" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]]; then
    echo "BACKUP_GPG_RECIPIENT must be a pinned full fingerprint." >&2
    exit 2
fi
if [[ ! "${BACKUP_SIGNING_FINGERPRINT:-}" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]]; then
    echo "BACKUP_SIGNING_FINGERPRINT must be a pinned full fingerprint." >&2
    exit 2
fi
target_signer_normalized=$(printf '%s' "$BACKUP_SIGNING_FINGERPRINT" | tr '[:lower:]' '[:upper:]')
WAL_LEGACY_SOURCE_SIGNING_FINGERPRINT="${WAL_LEGACY_SOURCE_SIGNING_FINGERPRINT:-}"
source_signer_normalized=""
if [ -n "$WAL_LEGACY_SOURCE_SIGNING_FINGERPRINT" ]; then
    [[ "$WAL_LEGACY_SOURCE_SIGNING_FINGERPRINT" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]] || {
        echo "WAL_LEGACY_SOURCE_SIGNING_FINGERPRINT must be a pinned full fingerprint." >&2
        exit 2
    }
    source_signer_normalized=$(printf '%s' "$WAL_LEGACY_SOURCE_SIGNING_FINGERPRINT" | tr '[:lower:]' '[:upper:]')
    [ "$target_signer_normalized" != "$source_signer_normalized" ] || {
        echo "Legacy source and target WAL signing fingerprints must be distinct." >&2
        exit 2
    }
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

# Reject unsafe spool names before any provider read or write.
for archive_name in "${wal_names[@]}"; do
    [ -n "$archive_name" ] || continue
    is_safe_archive_name "$archive_name" || {
        echo "Unsafe entry found in the WAL spool." >&2
        exit 1
    }
done

# Flat v1 cache entries have no signed cluster identity. Classify every complete
# triplet before the first provider write:
#   * target-signed + verified plaintext: re-encrypt and sign as cluster v2;
#   * target-signed + unavailable decrypt key: require exact immutable remote
#     flat readback and quarantine it without publishing it as target v2;
#   * source-signed: verify with the separately pinned public key and quarantine
#     it without ever publishing it into the target namespace.
# Partial, unsafe, unknown-signer, or drifting sets abort the whole batch.
legacy_archive_names=()
for legacy_artifact in \
    "$WAL_LOCAL_DIR"/*.gpg \
    "$WAL_LOCAL_DIR"/*.manifest.json \
    "$WAL_LOCAL_DIR"/*.manifest.json.asc; do
    if [ ! -e "$legacy_artifact" ] && [ ! -L "$legacy_artifact" ]; then
        continue
    fi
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
    if [ "${#legacy_archive_names[@]}" -eq 0 ] \
        || ! array_contains "$legacy_archive_name" "${legacy_archive_names[@]}"; then
        legacy_archive_names+=("$legacy_archive_name")
    fi
done

# A target-signed flat set without a decryptable recipient requires three
# immutable provider readbacks. Keep this fixed bound before *any* provider
# access: the cache is local recovery evidence, not an operator-tunable batch.
readonly LEGACY_V1_ARCHIVE_HARD_CAP=256
if [ "${#legacy_archive_names[@]}" -gt "$LEGACY_V1_ARCHIVE_HARD_CAP" ]; then
    echo "Legacy unscoped WAL cache exceeds the fixed 256-set safety cap." >&2
    exit 1
fi

target_legacy_migrate_names=()
target_legacy_committed_names=()
source_legacy_names=()
archive_names_to_commit=("${wal_names[@]}")

if [ "${#legacy_archive_names[@]}" -gt 0 ]; then
    LEGACY_MIGRATION_DIR=$(mktemp -d "${WAL_LOCAL_DIR}/.legacy-migration.XXXXXX")
    chmod 700 "$LEGACY_MIGRATION_DIR"
fi

if [ "${#legacy_archive_names[@]}" -gt 0 ]; then
for legacy_archive_name in "${legacy_archive_names[@]}"; do
    legacy_cipher_path="${WAL_LOCAL_DIR}/${legacy_archive_name}.gpg"
    legacy_manifest_path="${WAL_LOCAL_DIR}/${legacy_archive_name}.manifest.json"
    legacy_signature_path="${legacy_manifest_path}.asc"
    for required_legacy_artifact in \
        "$legacy_cipher_path" "$legacy_manifest_path" "$legacy_signature_path"; do
        verify_owner_only_regular_file "$required_legacy_artifact" \
            "Legacy unscoped local WAL retry artifact" || {
                echo "Incomplete or unsafe legacy unscoped local WAL retry set requires operator review." >&2
                exit 1
            }
    done
    legacy_signer=$(read_exact_manifest_signer \
        "$legacy_manifest_path" "$legacy_signature_path") || exit 1

    if [ "$legacy_signer" = "$target_signer_normalized" ]; then
        verify_legacy_local_wal_metadata \
            "$legacy_archive_name" "$legacy_cipher_path" \
            "$legacy_manifest_path" "$legacy_signature_path" \
            "$BACKUP_SIGNING_FINGERPRINT" || exit 1

        staged_plain="${LEGACY_MIGRATION_DIR}/${legacy_archive_name}.plain"
        if array_contains "$legacy_archive_name" "${wal_names[@]}"; then
            docker compose -f "$COMPOSE_FILE" exec -T db \
                cat "${WAL_CONTAINER_DIR}/${legacy_archive_name}" > "$staged_plain"
            chmod 600 "$staged_plain"
            [ -s "$staged_plain" ] || {
                echo "Archived PostgreSQL recovery file is empty." >&2
                exit 1
            }
            verify_legacy_local_wal_set \
                "$legacy_archive_name" "$staged_plain" \
                "$legacy_cipher_path" "$legacy_manifest_path" "$legacy_signature_path" \
                || exit 1
            target_legacy_migrate_names+=("$legacy_archive_name")
        elif gpg --batch --yes --output "$staged_plain" \
            --decrypt "$legacy_cipher_path" >/dev/null 2>&1; then
            chmod 600 "$staged_plain"
            [ -s "$staged_plain" ] || {
                echo "Decrypted legacy WAL source is empty." >&2
                exit 1
            }
            verify_legacy_local_wal_set \
                "$legacy_archive_name" "$staged_plain" \
                "$legacy_cipher_path" "$legacy_manifest_path" "$legacy_signature_path" \
                || exit 1
            target_legacy_migrate_names+=("$legacy_archive_name")
            archive_names_to_commit+=("$legacy_archive_name")
        else
            rm -f -- "$staged_plain"
            readback_dir="${LEGACY_MIGRATION_DIR}/readback-${legacy_archive_name}"
            mkdir "$readback_dir"
            chmod 700 "$readback_dir"
            remote_cipher_path="${readback_dir}/${legacy_archive_name}.gpg"
            remote_manifest_path="${readback_dir}/${legacy_archive_name}.manifest.json"
            remote_signature_path="${remote_manifest_path}.asc"
            rclone --config "$RCLONE_CONTRACT" copyto \
                "${B2_REMOTE_NAME}:${B2_BUCKET}/db/wal/${legacy_archive_name}.gpg" \
                "$remote_cipher_path" --checksum >/dev/null || {
                    echo "Remote legacy WAL ciphertext readback is unavailable." >&2
                    exit 1
                }
            rclone --config "$RCLONE_CONTRACT" copyto \
                "${B2_REMOTE_NAME}:${B2_BUCKET}/manifests/wal/${legacy_archive_name}.manifest.json" \
                "$remote_manifest_path" --checksum >/dev/null || {
                    echo "Remote legacy WAL manifest readback is unavailable." >&2
                    exit 1
                }
            rclone --config "$RCLONE_CONTRACT" copyto \
                "${B2_REMOTE_NAME}:${B2_BUCKET}/manifests/wal/${legacy_archive_name}.manifest.json.asc" \
                "$remote_signature_path" --checksum >/dev/null || {
                    echo "Remote legacy WAL signature readback is unavailable." >&2
                    exit 1
                }
            chmod 600 "$remote_cipher_path" "$remote_manifest_path" "$remote_signature_path"
            for remote_artifact in \
                "$remote_cipher_path" "$remote_manifest_path" "$remote_signature_path"; do
                [ -f "$remote_artifact" ] && [ ! -L "$remote_artifact" ] || {
                    echo "Remote legacy WAL readback created an unsafe local artifact." >&2
                    exit 1
                }
            done
            verify_legacy_local_wal_metadata \
                "$legacy_archive_name" "$remote_cipher_path" \
                "$remote_manifest_path" "$remote_signature_path" \
                "$BACKUP_SIGNING_FINGERPRINT" || exit 1
            verify_identical_files "$legacy_cipher_path" "$remote_cipher_path" || exit 1
            verify_identical_files "$legacy_manifest_path" "$remote_manifest_path" || exit 1
            verify_identical_files "$legacy_signature_path" "$remote_signature_path" || exit 1
            target_legacy_committed_names+=("$legacy_archive_name")
        fi
    elif [ -n "$source_signer_normalized" ] \
        && [ "$legacy_signer" = "$source_signer_normalized" ]; then
        verify_legacy_local_wal_metadata \
            "$legacy_archive_name" "$legacy_cipher_path" \
            "$legacy_manifest_path" "$legacy_signature_path" \
            "$WAL_LEGACY_SOURCE_SIGNING_FINGERPRINT" || exit 1
        source_legacy_names+=("$legacy_archive_name")
    else
        echo "Legacy WAL cache signer is not an explicitly pinned target or source signer." >&2
        exit 1
    fi
done
fi

legacy_migrated_quarantine_dir=""
legacy_target_committed_quarantine_dir=""
legacy_source_quarantine_dir=""
if [ "${#target_legacy_migrate_names[@]}" -gt 0 ]; then
    legacy_migrated_quarantine_root="${WAL_LOCAL_DIR}/legacy-v1-quarantine"
    legacy_migrated_quarantine_dir="${legacy_migrated_quarantine_root}/${cluster_system_identifier}"
    ensure_owner_directory "$legacy_migrated_quarantine_root" \
        "Legacy WAL migration quarantine root" || exit 1
    ensure_owner_directory "$legacy_migrated_quarantine_dir" \
        "Legacy WAL migration quarantine" || exit 1
    verify_quarantine_targets_available "$legacy_migrated_quarantine_dir" \
        "${target_legacy_migrate_names[@]}" || exit 1
fi
if [ "${#target_legacy_committed_names[@]}" -gt 0 ]; then
    legacy_target_committed_quarantine_root="${WAL_LOCAL_DIR}/legacy-v1-target-committed-quarantine"
    legacy_target_committed_quarantine_dir="${legacy_target_committed_quarantine_root}/${target_signer_normalized}"
    ensure_owner_directory "$legacy_target_committed_quarantine_root" \
        "Committed target WAL quarantine root" || exit 1
    ensure_owner_directory "$legacy_target_committed_quarantine_dir" \
        "Committed target WAL quarantine" || exit 1
    verify_quarantine_targets_available "$legacy_target_committed_quarantine_dir" \
        "${target_legacy_committed_names[@]}" || exit 1
fi
if [ "${#source_legacy_names[@]}" -gt 0 ]; then
    legacy_source_quarantine_root="${WAL_LOCAL_DIR}/legacy-v1-source-quarantine"
    legacy_source_quarantine_dir="${legacy_source_quarantine_root}/${source_signer_normalized}"
    ensure_owner_directory "$legacy_source_quarantine_root" \
        "Source WAL quarantine root" || exit 1
    ensure_owner_directory "$legacy_source_quarantine_dir" \
        "Source WAL quarantine" || exit 1
    verify_quarantine_targets_available "$legacy_source_quarantine_dir" \
        "${source_legacy_names[@]}" || exit 1
fi

last_wal=""
last_hash=""
for archive_name in "${archive_names_to_commit[@]}"; do
    [ -n "$archive_name" ] || continue
    archive_has_spool=false
    if array_contains "$archive_name" "${wal_names[@]}"; then
        archive_has_spool=true
    fi
    archive_is_legacy_migration=false
    if [ "${#target_legacy_migrate_names[@]}" -gt 0 ] \
        && array_contains "$archive_name" "${target_legacy_migrate_names[@]}"; then
        archive_is_legacy_migration=true
        PLAIN_TEMP="${LEGACY_MIGRATION_DIR}/${archive_name}.plain"
    else
        PLAIN_TEMP=$(mktemp "${WAL_LOCAL_DIR}/.${archive_name}.plain.XXXXXX")
        docker compose -f "$COMPOSE_FILE" exec -T db \
            cat "${WAL_CONTAINER_DIR}/${archive_name}" > "$PLAIN_TEMP"
        chmod 600 "$PLAIN_TEMP"
    fi
    cipher_path="${wal_local_cluster_dir}/${archive_name}.gpg"
    manifest_path="${wal_local_cluster_dir}/${archive_name}.manifest.json"
    signature_path="${manifest_path}.asc"
    legacy_cipher_path="${WAL_LOCAL_DIR}/${archive_name}.gpg"
    legacy_manifest_path="${WAL_LOCAL_DIR}/${archive_name}.manifest.json"
    legacy_signature_path="${legacy_manifest_path}.asc"
    [ -s "$PLAIN_TEMP" ] || { echo "Archived PostgreSQL recovery file is empty." >&2; exit 1; }
    if [ "$archive_is_legacy_migration" = true ]; then
        verify_legacy_local_wal_set \
            "$archive_name" "$PLAIN_TEMP" \
            "$legacy_cipher_path" "$legacy_manifest_path" "$legacy_signature_path" \
            || exit 1
    fi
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
    rm -f -- "$PLAIN_TEMP"
    PLAIN_TEMP=""
    cipher_hash=$(_backup_manifest_sha256 "$cipher_path")

    rclone --config "$RCLONE_CONTRACT" copyto "$cipher_path" \
        "${B2_REMOTE_NAME}:${B2_BUCKET}/db/wal/${cluster_system_identifier}/${archive_name}.gpg" --checksum --immutable
    rclone --config "$RCLONE_CONTRACT" copyto "$manifest_path" \
        "${B2_REMOTE_NAME}:${B2_BUCKET}/manifests/wal/${cluster_system_identifier}/${archive_name}.manifest.json" --checksum --immutable
    rclone --config "$RCLONE_CONTRACT" copyto "$signature_path" \
        "${B2_REMOTE_NAME}:${B2_BUCKET}/manifests/wal/${cluster_system_identifier}/${archive_name}.manifest.json.asc" --checksum --immutable
    if [ "$archive_has_spool" = true ]; then
        docker compose -f "$COMPOSE_FILE" exec -T db \
            rm -f -- "${WAL_CONTAINER_DIR}/${archive_name}"
    fi
    if [ "$archive_has_spool" = true ] && is_safe_wal_name "$archive_name"; then
        last_wal="$archive_name"
        last_hash="$cipher_hash"
    fi
done

# Do not remove or relocate any legacy evidence until every cluster-v2 object in
# this run has committed successfully. Source-signed and remote-proven target
# sets are never uploaded into the current cluster namespace.
create_quarantine_journal
resume_quarantine_journal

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
