#!/usr/bin/env bash
# Logical PostgreSQL 15 -> 16 transition for the write-blocked production host.
# The original PG15 data and WAL volumes are never deleted or modified.

set -Eeuo pipefail
umask 077

MODE=upgrade
APPLY=false
EXPECTED_SHA=""
ACTION_TIME_APPROVAL="${ACTION_TIME_APPROVAL:-}"

usage() {
    cat <<'USAGE'
Usage:
  upgrade-postgres-major.sh --expected-sha <40hex> [--apply]
  upgrade-postgres-major.sh --rollback --expected-sha <40hex> [--apply]

Dry-run prints the exact ACTION_TIME_APPROVAL token. Apply requires that token.
Neither mode deletes a Docker volume.
USAGE
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --expected-sha) EXPECTED_SHA="${2:-}"; shift 2 ;;
        --rollback) MODE=rollback; shift ;;
        --apply) APPLY=true; shift ;;
        --help|-h) usage; exit 0 ;;
        *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
    esac
done

EXPECTED_SHA="$(printf '%s' "$EXPECTED_SHA" | tr '[:upper:]' '[:lower:]')"
[[ "$EXPECTED_SHA" =~ ^[a-f0-9]{40}$ ]] || {
    echo "A full 40-character --expected-sha is required." >&2
    exit 2
}

for inherited in \
    COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES COMPOSE_PATH_SEPARATOR \
    DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY \
    POSTGRES_DATA_VOLUME POSTGRES_WAL_ARCHIVE_VOLUME; do
    if [ "${!inherited+x}" = x ]; then
        echo "Refusing inherited Docker/Compose routing variable: ${inherited}" >&2
        exit 1
    fi
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
# shellcheck source=scripts/lib/backup-manifest.sh
source "${SCRIPT_DIR}/lib/backup-manifest.sh"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
COMPOSE_PROJECT_NAME="$(basename "$PROJECT_DIR" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9_-]//g')"
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
DEPLOYED_SHA_FILE="${STATE_DIR}/deployed-sha"
TARGET_TOKEN="${EXPECTED_SHA:0:12}"
EXPECTED_DATA_VOLUME="${COMPOSE_PROJECT_NAME}_pgdata_pg16_${TARGET_TOKEN}"
EXPECTED_WAL_VOLUME="${COMPOSE_PROJECT_NAME}_postgres_wal_archive_pg16_${TARGET_TOKEN}"
SOURCE_DATA_VOLUME="${COMPOSE_PROJECT_NAME}_pgdata"
SOURCE_WAL_VOLUME="${COMPOSE_PROJECT_NAME}_postgres_wal_archive"
JOURNAL="${STATE_DIR}/postgres-major-upgrade-${TARGET_TOKEN}.journal.json"
RECEIPT="${STATE_DIR}/postgres-major-upgrade-${TARGET_TOKEN}.receipt.json"
LOCK_PATH="${STATE_DIR}/postgres-major-upgrade.lock"
PG16_IMAGE='pgvector/pgvector:0.8.1-pg16@sha256:33198da2828a14c30348d2ccb4750833d5ed9a44c88d840a0e523d7417120337'
SOURCE_SHA=""
SOURCE_DB_CONTAINER=""
SOURCE_BACKEND_CONTAINER=""
SOURCE_WORKER_CONTAINER=""
SOURCE_WORKER_WAS_RUNNING="false"
SOURCE_DB_IMAGE=""
BACKUP_MARKER_SHA=""
PREFLIGHT_DIGEST=""
ROLLBACK_COMPOSE=""
SOURCE_DUMP=""
SOURCE_ROLES=""
SOURCE_FINGERPRINT=""
TARGET_FINGERPRINT=""
MUTATION_STARTED=false
UPGRADE_COMPLETE=false

sha256_file() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum -- "$1" | awk '{print $1}'
    else
        shasum -a 256 -- "$1" | awk '{print $1}'
    fi
}

sha256_stdin() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum | awk '{print $1}'
    else
        shasum -a 256 | awk '{print $1}'
    fi
}

fsync_path() {
    python3 - "$1" <<'PY'
import os, sys
fd = os.open(sys.argv[1], os.O_RDONLY)
try:
    os.fsync(fd)
finally:
    os.close(fd)
PY
}

require_owner_file() {
    local path="$1" mode owner nlink
    [ -f "$path" ] && [ ! -L "$path" ] || return 1
    mode="$(stat -c '%a' "$path" 2>/dev/null || stat -f '%Lp' "$path")"
    owner="$(stat -c '%u' "$path" 2>/dev/null || stat -f '%u' "$path")"
    nlink="$(stat -c '%h' "$path" 2>/dev/null || stat -f '%l' "$path")"
    [ "$mode" = 600 ] && [ "$owner" -eq "$(id -u)" ] && [ "$nlink" -eq 1 ]
}

require_owner_directory() {
    local path="$1" mode owner
    [ -d "$path" ] && [ ! -L "$path" ] || return 1
    mode="$(stat -c '%a' "$path" 2>/dev/null || stat -f '%Lp' "$path")"
    owner="$(stat -c '%u' "$path" 2>/dev/null || stat -f '%u' "$path")"
    [ "$mode" = 700 ] && [ "$owner" -eq "$(id -u)" ]
}

load_env_file_safely() {
    local env_file="$1" line key value quote seen_keys=$'\n'
    while IFS= read -r line || [ -n "$line" ]; do
        line="${line%$'\r'}"
        case "$line" in ''|'#'*) continue ;; esac
        [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || {
            echo ".env contains an unsupported line." >&2; return 1;
        }
        key="${BASH_REMATCH[1]}"; value="${BASH_REMATCH[2]}"
        case "$key" in
            SCRIPT_DIR|PROJECT_DIR|COMPOSE_FILE|COMPOSE_PROJECT_NAME|STATE_DIR|EXPECTED_SHA|SOURCE_SHA|\
            ACTION_TIME_APPROVAL|APPLY|MODE|JOURNAL|RECEIPT|LOCK_PATH|SOURCE_*|TARGET_*|EXPECTED_*|\
            DOCKER_*|COMPOSE_*) echo ".env may not override control variable ${key}." >&2; return 1 ;;
        esac
        case "$seen_keys" in *$'\n'"$key"$'\n'*) echo ".env contains duplicate key ${key}." >&2; return 1 ;; esac
        seen_keys="${seen_keys}${key}"$'\n'
        if [[ "$value" == \"* ]] || [[ "$value" == \'* ]]; then
            quote="${value:0:1}"
            [ "${#value}" -ge 2 ] && [ "${value: -1}" = "$quote" ] || return 1
            value="${value:1:${#value}-2}"
        fi
        printf -v "$key" '%s' "$value"
        export "${key?}"
    done < "$env_file"
}

write_json_atomic() {
    local destination="$1" payload="$2" temporary
    temporary="$(mktemp "${STATE_DIR}/.postgres-major.XXXXXX")"
    printf '%s\n' "$payload" > "$temporary"
    chmod 600 "$temporary"
    fsync_path "$temporary"
    mv -f -- "$temporary" "$destination"
    fsync_path "$STATE_DIR"
}

container_env_value() {
    local container="$1" key="$2"
    docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$container" |
        awk -F= -v key="$key" '$1 == key { print substr($0, index($0, "=") + 1); found += 1 } END { if (found != 1) exit 1 }'
}

container_mount_name() {
    local container="$1" destination="$2"
    docker inspect --format '{{range .Mounts}}{{println .Type "|" .Name "|" .Destination "|" .RW}}{{end}}' "$container" |
        awk -F'|' -v destination="$destination" '
            {
                for (field = 1; field <= NF; field += 1) {
                    gsub(/^[[:space:]]+|[[:space:]]+$/, "", $field)
                }
            }
            $1 == "volume" && $3 == destination && $4 == "true" {
                print $2
                found += 1
            }
            END { if (found != 1) exit 1 }
        '
}

psql_source() {
    docker exec -i "$SOURCE_DB_CONTAINER" sh -ec \
        'psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"' sh "$@"
}

capture_database_fingerprint() {
    local container="$1" destination="$2" temporary tables table query count digest sequence_rows
    temporary="$(mktemp "${STATE_DIR}/.database-fingerprint.XXXXXX")"
    if ! (
        printf 'fingerprint-v1\n'
        docker exec "$container" sh -ec \
            'psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select current_database(), current_setting('\''server_version_num'\'')::int / 10000"' \
            || exit 1
        tables="$(docker exec "$container" sh -ec \
            'psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"' sh \
            "select chr(34)||replace(schemaname,chr(34),chr(34)||chr(34))||chr(34)||'.'||chr(34)||replace(tablename,chr(34),chr(34)||chr(34))||chr(34) from pg_tables where schemaname not in ('pg_catalog','information_schema') order by 1")" \
            || exit 1
        [ -n "$tables" ] || { echo "PostgreSQL returned an empty table inventory." >&2; exit 1; }
        while IFS= read -r table; do
            [[ "$table" =~ ^\"([^\"]|\"\")+\"\.\"([^\"]|\"\")+\"$ ]] || {
                echo "Unsafe table identity returned by PostgreSQL." >&2
                exit 1
            }
            query="COPY (SELECT to_jsonb(row_value)::text FROM ${table} AS row_value ORDER BY to_jsonb(row_value)::text) TO STDOUT"
            count="$(docker exec "$container" sh -ec \
                'psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"' sh "SELECT count(*) FROM ${table}")" \
                || exit 1
            [[ "$count" =~ ^[0-9]+$ ]] || exit 1
            digest="$(docker exec "$container" sh -ec \
                'psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"' sh "$query" | sha256_stdin)" \
                || exit 1
            printf 'table|%s|%s|%s\n' "$table" "$count" "$digest"
        done <<<"$tables"
        sequence_rows="$(docker exec "$container" sh -ec \
            'psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select schemaname||'\''|'\''||sequencename||'\''|'\''||coalesce(last_value::text,'\''NULL'\'') from pg_sequences where schemaname not in ('\''pg_catalog'\'','\''information_schema'\'') order by schemaname,sequencename"')" \
            || exit 1
        if [ -n "$sequence_rows" ]; then printf '%s\n' "$sequence_rows" | sed 's/^/sequence|/'; fi
        docker exec "$container" sh -ec \
            'psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select '\''extension|'\''||extname||'\''|'\''||extversion from pg_extension order by extname"' \
            || exit 1
    ) > "$temporary"; then
        rm -f -- "$temporary"
        return 1
    fi
    chmod 600 "$temporary"; fsync_path "$temporary"; mv -f -- "$temporary" "$destination"; fsync_path "$STATE_DIR"
}

validate_recent_backup() {
    local marker="${STATE_DIR}/last-backup.json" now completed age manifest
    require_owner_file "$marker" || { echo "A safe owner-Mac backup marker is required." >&2; return 1; }
    jq -e --arg sha "$SOURCE_SHA" '
      .version == 2 and .kind == "predeploy" and .source_sha == $sha
      and .offsite_committed == true and .offsite_provider == "owner-mac-encrypted-pull"
      and .owner_mac_recovery_ack.version == 1
      and .owner_mac_recovery_ack.identity == "neryth-owner-mac-backup"
      and .owner_mac_recovery_ack.namespace == "neryth-owner-mac-recovery-ack-v1"
      and (.set_id | test("^predeploy_[0-9]{8}_[0-9]{6}$"))
      and (.manifest_sha256 | test("^[a-f0-9]{64}$"))
      and (.completed_epoch | type == "number" and floor == .)' "$marker" >/dev/null || return 1
    verify_owner_mac_recovery_evidence latest >/dev/null || {
        echo "Owner-Mac predeploy marker lacks a valid signed acknowledgement." >&2
        return 1
    }
    completed="$(jq -er '.completed_epoch' "$marker")"; now="$(date -u +%s)"; age=$((now - completed))
    [ "$age" -ge 0 ] && [ "$age" -le 1800 ] || { echo "Owner-Mac predeploy backup is older than 30 minutes." >&2; return 1; }
    manifest="${PROJECT_DIR}/backups/backup_$(jq -er '.set_id' "$marker").manifest.json"
    require_owner_file "$manifest" || return 1
    [ "$(sha256_file "$manifest")" = "$(jq -er '.manifest_sha256' "$marker")" ] || return 1
    BACKUP_MARKER_SHA="$(sha256_file "$marker")"
}

require_no_app_sessions() {
    local sessions
    sessions="$(psql_source -c "select count(*) from pg_stat_activity where pid <> pg_backend_pid() and datname=current_database() and usename <> current_user")"
    [ "$sessions" = 0 ] || { echo "Application database sessions remain: ${sessions}" >&2; return 1; }
}

validate_upgrade_preflight() {
    local head status version data_mount wal_mount free_kb data_bytes required_kb write_mode commissioning
    cd "$PROJECT_DIR"
    [ -d .git ] && [ -f .env ] && [ ! -L .env ] || return 1
    [ "$(stat -c '%a' .env 2>/dev/null || stat -f '%Lp' .env)" = 600 ] || return 1
    [ "$(stat -c '%u' .env 2>/dev/null || stat -f '%u' .env)" -eq "$(id -u)" ] || return 1
    load_env_file_safely .env
    POSTGRES_DATA_VOLUME="${POSTGRES_DATA_VOLUME:-${COMPOSE_PROJECT_NAME}_pgdata}"
    POSTGRES_WAL_ARCHIVE_VOLUME="${POSTGRES_WAL_ARCHIVE_VOLUME:-${COMPOSE_PROJECT_NAME}_postgres_wal_archive}"
    export COMPOSE_PROJECT_NAME POSTGRES_DATA_VOLUME POSTGRES_WAL_ARCHIVE_VOLUME
    [ "$POSTGRES_DATA_VOLUME" = "$EXPECTED_DATA_VOLUME" ] && [ "$POSTGRES_WAL_ARCHIVE_VOLUME" = "$EXPECTED_WAL_VOLUME" ] || {
        echo "Production .env must select the exact SHA-bound PG16 data and WAL volumes." >&2; return 1;
    }
    [ "${CUTOVER_WRITE_MODE:-}" = blocked ] && [ "${CUTOVER_CONTROL_PLANE_COMMISSIONING:-}" = false ] || {
        echo "Writes and commissioning must remain blocked." >&2; return 1;
    }
    head="$(git rev-parse 'HEAD^{commit}')"; [ "$head" = "$EXPECTED_SHA" ] || { echo "Checkout does not match target SHA." >&2; return 1; }
    status="$(git status --porcelain --untracked-files=all)"; [ -z "$status" ] || { echo "Checkout is dirty." >&2; return 1; }
    require_owner_file "$DEPLOYED_SHA_FILE" || return 1
    SOURCE_SHA="$(tr -d '\n' < "$DEPLOYED_SHA_FILE")"
    [[ "$SOURCE_SHA" =~ ^[a-f0-9]{40}$ ]] && [ "$SOURCE_SHA" != "$EXPECTED_SHA" ] || return 1
    git merge-base --is-ancestor "$SOURCE_SHA" "$EXPECTED_SHA" || return 1
    SOURCE_DB_CONTAINER="$(docker compose -f "$COMPOSE_FILE" ps -q db)"
    SOURCE_BACKEND_CONTAINER="$(docker compose -f "$COMPOSE_FILE" ps -q backend)"
    SOURCE_WORKER_CONTAINER="$(docker compose -f "$COMPOSE_FILE" ps -a -q worker)"
    for id in "$SOURCE_DB_CONTAINER" "$SOURCE_BACKEND_CONTAINER"; do
        [[ "$id" =~ ^[a-f0-9]{12,64}$ ]] || return 1
        [ "$(docker inspect --format '{{.State.Running}}' "$id")" = true ] || return 1
    done
    [[ "$SOURCE_WORKER_CONTAINER" =~ ^[a-f0-9]{12,64}$ ]] || return 1
    SOURCE_WORKER_WAS_RUNNING="$(docker inspect --format '{{.State.Running}}' "$SOURCE_WORKER_CONTAINER")"
    [[ "$SOURCE_WORKER_WAS_RUNNING" =~ ^(true|false)$ ]] || return 1
    SOURCE_DB_IMAGE="$(docker inspect --format '{{.Image}}' "$SOURCE_DB_CONTAINER")"
    [[ "$SOURCE_DB_IMAGE" =~ ^sha256:[a-f0-9]{64}$ ]] || return 1
    data_mount="$(container_mount_name "$SOURCE_DB_CONTAINER" /var/lib/postgresql/data)"
    wal_mount="$(container_mount_name "$SOURCE_DB_CONTAINER" /var/lib/postgresql/wal-archive)"
    [ "$data_mount" = "$SOURCE_DATA_VOLUME" ] && [ "$wal_mount" = "$SOURCE_WAL_VOLUME" ] || {
        echo "Source PostgreSQL is not mounted on the canonical PG15 rollback volumes." >&2; return 1;
    }
    version="$(psql_source -c "select current_setting('server_version_num')::integer")"
    [ "$version" -ge 150000 ] && [ "$version" -lt 160000 ] || { echo "Source database is not PostgreSQL 15." >&2; return 1; }
    write_mode="$(container_env_value "$SOURCE_BACKEND_CONTAINER" CUTOVER_WRITE_MODE)"
    commissioning="$(container_env_value "$SOURCE_BACKEND_CONTAINER" CUTOVER_CONTROL_PLANE_COMMISSIONING)"
    [ "$write_mode" = blocked ] && [ "$commissioning" = false ] || return 1
    ! docker volume inspect "$EXPECTED_DATA_VOLUME" >/dev/null 2>&1 || { echo "Target PG16 data volume already exists." >&2; return 1; }
    ! docker volume inspect "$EXPECTED_WAL_VOLUME" >/dev/null 2>&1 || { echo "Target PG16 WAL volume already exists." >&2; return 1; }
    validate_recent_backup
    data_bytes="$(docker exec -i "$SOURCE_DB_CONTAINER" sh -ec 'du -sb "$PGDATA" | cut -f1')"
    [[ "$data_bytes" =~ ^[0-9]+$ ]] || return 1
    free_kb="$(df -Pk "$PROJECT_DIR" | awk 'NR == 2 {print $4}')"; required_kb=$((5 * 1024 * 1024))
    [ "$free_kb" -ge "$required_kb" ] || { echo "At least 5 GiB free disk is required." >&2; return 1; }
    ROLLBACK_COMPOSE="${STATE_DIR}/postgres-major-source-${SOURCE_SHA}-to-${TARGET_TOKEN}.compose.yml"
    SOURCE_DUMP="${STATE_DIR}/postgres-major-source-${SOURCE_SHA}-to-${TARGET_TOKEN}.dump"
    SOURCE_ROLES="${STATE_DIR}/postgres-major-source-${SOURCE_SHA}-to-${TARGET_TOKEN}.roles.sql"
    SOURCE_FINGERPRINT="${STATE_DIR}/postgres-major-source-${SOURCE_SHA}-to-${TARGET_TOKEN}.fingerprint"
    TARGET_FINGERPRINT="${STATE_DIR}/postgres-major-target-${EXPECTED_SHA}.fingerprint"
    for artifact in "$JOURNAL" "$RECEIPT" "$ROLLBACK_COMPOSE" "$SOURCE_DUMP" "$SOURCE_ROLES" "$SOURCE_FINGERPRINT" "$TARGET_FINGERPRINT"; do
        [ ! -e "$artifact" ] && [ ! -L "$artifact" ] || { echo "Upgrade state already exists: ${artifact}" >&2; return 1; }
    done
    PREFLIGHT_DIGEST="$({
        printf 'postgres-major-upgrade-v1\nsource=%s\ntarget=%s\n' "$SOURCE_SHA" "$EXPECTED_SHA"
        printf 'db=%s\nimage=%s\nsource_data=%s\nsource_wal=%s\n' "$SOURCE_DB_CONTAINER" "$SOURCE_DB_IMAGE" "$SOURCE_DATA_VOLUME" "$SOURCE_WAL_VOLUME"
        printf 'target_data=%s\ntarget_wal=%s\nbackup=%s\n' "$EXPECTED_DATA_VOLUME" "$EXPECTED_WAL_VOLUME" "$BACKUP_MARKER_SHA"
        printf 'compose=%s\nenv=%s\npgdata_bytes=%s\n' "$(sha256_file "$COMPOSE_FILE")" "$(sha256_file .env)" "$data_bytes"
    } | sha256_stdin)"
}

validate_rollback_preflight() {
    local phase db_id db_running db_health db_image_id db_image_ref db_data db_wal db_version
    local backend_id worker_id backend_running worker_running target_data_state target_wal_state label rollback_compose_hash
    phase="$(jq -er '.phase' "$JOURNAL")"
    case "$phase" in
        preparing-source-artifacts|source-artifacts-committed|source-frozen|target-volumes-created|target-initialized|ready-for-application-deploy) ;;
        *) echo "Upgrade journal is not in a recoverable pre-deploy phase." >&2; return 1 ;;
    esac
    [ "$SOURCE_DATA_VOLUME" = "${COMPOSE_PROJECT_NAME}_pgdata" ] || {
        echo "Upgrade journal data volume is invalid." >&2
        return 1
    }
    [ "$SOURCE_WAL_VOLUME" = "${COMPOSE_PROJECT_NAME}_postgres_wal_archive" ] || {
        echo "Upgrade journal WAL volume is invalid." >&2
        return 1
    }
    [ "$ROLLBACK_COMPOSE" = "${STATE_DIR}/postgres-major-source-${SOURCE_SHA}-to-${TARGET_TOKEN}.compose.yml" ] || {
        echo "Upgrade journal rollback path is invalid." >&2
        return 1
    }
    rollback_compose_hash=absent
    if [ -e "$ROLLBACK_COMPOSE" ] || [ -L "$ROLLBACK_COMPOSE" ]; then
        require_owner_file "$ROLLBACK_COMPOSE" || { echo "Rollback Compose evidence is unsafe." >&2; return 1; }
        rollback_compose_hash="$(sha256_file "$ROLLBACK_COMPOSE")"
        [ "$rollback_compose_hash" = "$(git show "${SOURCE_SHA}:docker-compose.prod.yml" | sha256_stdin)" ] || {
            echo "Rollback Compose evidence differs from the exact source release." >&2
            return 1
        }
    elif [ "$phase" != preparing-source-artifacts ]; then
        echo "Rollback Compose evidence is missing." >&2
        return 1
    fi
    load_env_file_safely "${PROJECT_DIR}/.env"
    [ "${POSTGRES_DATA_VOLUME:-}" = "$EXPECTED_DATA_VOLUME" ] || {
        echo "The current data volume is not the exact SHA-bound PG16 target." >&2
        return 1
    }
    [ "${POSTGRES_WAL_ARCHIVE_VOLUME:-}" = "$EXPECTED_WAL_VOLUME" ] || {
        echo "The current WAL volume is not the exact SHA-bound PG16 target." >&2
        return 1
    }
    export COMPOSE_PROJECT_NAME POSTGRES_DATA_VOLUME POSTGRES_WAL_ARCHIVE_VOLUME
    if ! docker volume inspect "$SOURCE_DATA_VOLUME" >/dev/null 2>&1 || ! docker volume inspect "$SOURCE_WAL_VOLUME" >/dev/null 2>&1; then
        echo "The canonical PG15 rollback volumes are missing." >&2
        return 1
    fi
    target_data_state=absent
    if docker volume inspect "$EXPECTED_DATA_VOLUME" >/dev/null 2>&1; then
        label="$(docker volume inspect --format '{{ index .Labels "neryth.postgres-major-upgrade.target" }}' "$EXPECTED_DATA_VOLUME")"
        [ "$label" = "$EXPECTED_SHA" ] || { echo "The PG16 target data volume label is invalid." >&2; return 1; }
        target_data_state=present
    fi
    target_wal_state=absent
    if docker volume inspect "$EXPECTED_WAL_VOLUME" >/dev/null 2>&1; then
        label="$(docker volume inspect --format '{{ index .Labels "neryth.postgres-major-upgrade.target" }}' "$EXPECTED_WAL_VOLUME")"
        [ "$label" = "$EXPECTED_SHA" ] || { echo "The PG16 target WAL volume label is invalid." >&2; return 1; }
        target_wal_state=present
    fi
    db_id="$(docker compose -f "$COMPOSE_FILE" ps -a -q db)"
    backend_id="$(docker compose -f "$COMPOSE_FILE" ps -a -q backend)"
    worker_id="$(docker compose -f "$COMPOSE_FILE" ps -a -q worker)"
    [ "$backend_id" = "$SOURCE_BACKEND_CONTAINER" ] && [ "$worker_id" = "$SOURCE_WORKER_CONTAINER" ] || {
        echo "The pre-deploy application container identity changed." >&2
        return 1
    }
    backend_running="$(docker inspect --format '{{.State.Running}}' "$SOURCE_BACKEND_CONTAINER")"
    worker_running="$(docker inspect --format '{{.State.Running}}' "$SOURCE_WORKER_CONTAINER")"
    [[ "$backend_running" =~ ^(true|false)$ ]] && [[ "$worker_running" =~ ^(true|false)$ ]] || {
        echo "The pre-deploy application writer state is invalid." >&2
        return 1
    }
    db_running=absent; db_health=absent; db_image_id=absent; db_image_ref=absent
    db_data=absent; db_wal=absent; db_version=absent
    if [ -n "$db_id" ]; then
        [[ "$db_id" =~ ^[a-f0-9]{12,64}$ ]] || return 1
        db_running="$(docker inspect --format '{{.State.Running}}' "$db_id")"
        db_health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$db_id")"
        db_image_id="$(docker inspect --format '{{.Image}}' "$db_id")"
        db_image_ref="$(docker inspect --format '{{.Config.Image}}' "$db_id")"
        db_data="$(container_mount_name "$db_id" /var/lib/postgresql/data)"
        db_wal="$(container_mount_name "$db_id" /var/lib/postgresql/wal-archive)"
        if [ "$db_image_id" = "$SOURCE_DB_IMAGE" ]; then
            [ "$db_data" = "$SOURCE_DATA_VOLUME" ] && [ "$db_wal" = "$SOURCE_WAL_VOLUME" ] || return 1
            db_version=stopped-pg15
            if [ "$db_running" = true ]; then
                db_version="$(docker exec -i "$db_id" sh -ec \
                    'psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select current_setting('\''server_version_num'\'')::integer"')"
                [[ "$db_version" =~ ^[0-9]+$ ]] && [ "$db_version" -ge 150000 ] && [ "$db_version" -lt 160000 ] || return 1
            fi
        elif [ "$db_image_ref" = "$PG16_IMAGE" ]; then
            [ "$db_data" = "$EXPECTED_DATA_VOLUME" ] && [ "$db_wal" = "$EXPECTED_WAL_VOLUME" ] || return 1
            db_version=stopped-pg16
            if [ "$db_running" = true ]; then
                db_version="$(docker exec -i "$db_id" sh -ec \
                    'psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select current_setting('\''server_version_num'\'')::integer"')"
                [[ "$db_version" =~ ^[0-9]+$ ]] && [ "$db_version" -ge 160000 ] && [ "$db_version" -lt 170000 ] || return 1
            fi
        else
            echo "The current database container is outside the exact PG15/PG16 transition." >&2
            return 1
        fi
    fi
    PREFLIGHT_DIGEST="$({
        printf 'postgres-major-rollback-v1\ntarget=%s\nphase=%s\n' "$EXPECTED_SHA" "$phase"
        printf 'journal=%s\nenv=%s\ncompose=%s\n' "$(sha256_file "$JOURNAL")" "$(sha256_file "${PROJECT_DIR}/.env")" "$rollback_compose_hash"
        printf 'db=%s\nrunning=%s\nhealth=%s\nimage_id=%s\nimage_ref=%s\ndata=%s\nwal=%s\nversion=%s\n' \
            "${db_id:-absent}" "$db_running" "$db_health" "$db_image_id" "$db_image_ref" "$db_data" "$db_wal" "$db_version"
        printf 'target_data_state=%s\ntarget_wal_state=%s\nbackend=%s\nbackend_running=%s\nworker=%s\nworker_running=%s\n' \
            "$target_data_state" "$target_wal_state" "$backend_id" "$backend_running" "$worker_id" "$worker_running"
    } | sha256_stdin)"
}

materialize_rollback_compose() {
    local temporary expected_hash
    expected_hash="$(git show "${SOURCE_SHA}:docker-compose.prod.yml" | sha256_stdin)"
    if [ ! -e "$ROLLBACK_COMPOSE" ] && [ ! -L "$ROLLBACK_COMPOSE" ]; then
        temporary="$(mktemp "${STATE_DIR}/.source-compose-recovery.XXXXXX")"
        if ! git show "${SOURCE_SHA}:docker-compose.prod.yml" > "$temporary"; then
            rm -f -- "$temporary"
            return 1
        fi
        chmod 600 "$temporary"; fsync_path "$temporary"
        if ! ln -- "$temporary" "$ROLLBACK_COMPOSE"; then
            rm -f -- "$temporary"
            return 1
        fi
        rm -f -- "$temporary"
        fsync_path "$ROLLBACK_COMPOSE"; fsync_path "$STATE_DIR"
    fi
    require_owner_file "$ROLLBACK_COMPOSE" && [ "$(sha256_file "$ROLLBACK_COMPOSE")" = "$expected_hash" ]
}

write_journal() {
    local phase="$1"
    write_json_atomic "$JOURNAL" "$(jq -cn \
        --arg phase "$phase" --arg source "$SOURCE_SHA" --arg target "$EXPECTED_SHA" \
        --arg digest "$PREFLIGHT_DIGEST" --arg sourceDb "$SOURCE_DB_CONTAINER" \
        --arg backend "$SOURCE_BACKEND_CONTAINER" --arg worker "$SOURCE_WORKER_CONTAINER" \
        --argjson workerWasRunning "$SOURCE_WORKER_WAS_RUNNING" \
        --arg sourceImage "$SOURCE_DB_IMAGE" --arg sourceData "$SOURCE_DATA_VOLUME" \
        --arg sourceWal "$SOURCE_WAL_VOLUME" --arg targetData "$EXPECTED_DATA_VOLUME" \
        --arg targetWal "$EXPECTED_WAL_VOLUME" --arg rollbackCompose "$ROLLBACK_COMPOSE" \
        --arg dump "$SOURCE_DUMP" --arg roles "$SOURCE_ROLES" \
        --arg sourceFingerprint "$SOURCE_FINGERPRINT" --arg targetFingerprint "$TARGET_FINGERPRINT" \
        --arg updatedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
        '{version:1,kind:"postgres-major-upgrade",phase:$phase,sourceSha:$source,targetSha:$target,
          preflightSha256:$digest,sourceDbContainer:$sourceDb,sourceBackendContainer:$backend,
          sourceWorkerContainer:$worker,sourceWorkerWasRunning:$workerWasRunning,
          sourceDbImage:$sourceImage,sourceDataVolume:$sourceData,
          sourceWalVolume:$sourceWal,targetDataVolume:$targetData,targetWalVolume:$targetWal,
          rollbackComposePath:$rollbackCompose,dumpPath:$dump,rolesPath:$roles,
          sourceFingerprintPath:$sourceFingerprint,targetFingerprintPath:$targetFingerprint,
          updatedAt:$updatedAt}')"
}

create_source_artifacts() {
    local temporary
    temporary="$(mktemp "${STATE_DIR}/.source-compose.XXXXXX")"
    git show "${SOURCE_SHA}:docker-compose.prod.yml" > "$temporary"
    chmod 600 "$temporary"; fsync_path "$temporary"; mv -- "$temporary" "$ROLLBACK_COMPOSE"; fsync_path "$STATE_DIR"
    temporary="$(mktemp "${STATE_DIR}/.source-roles.XXXXXX")"
    docker exec -i -e APP_DB_USER="${APP_DB_USER:-neryth_app}" "$SOURCE_DB_CONTAINER" sh -ec \
        'psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v app_user="$APP_DB_USER"' <<'SQL' > "$temporary"
SELECT format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;', 'app_tenant_role')
;
SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS;', :'app_user')
;
SELECT format('ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L;', rolname, rolpassword)
 FROM pg_authid WHERE rolname = :'app_user' AND rolpassword IS NOT NULL;
SELECT format('GRANT %I TO %I;', 'app_tenant_role', :'app_user');
SQL
    [ "$(grep -c '^ALTER ROLE ' "$temporary")" -eq 1 ] || { rm -f -- "$temporary"; return 1; }
    chmod 600 "$temporary"; fsync_path "$temporary"; mv -- "$temporary" "$SOURCE_ROLES"; fsync_path "$STATE_DIR"
}

capture_source_dump() {
    local temporary
    temporary="$(mktemp "${STATE_DIR}/.source-dump.XXXXXX")"
    docker exec -i "$SOURCE_DB_CONTAINER" sh -ec \
        'pg_dump --format=custom --compress=9 --no-owner --no-privileges -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > "$temporary"
    docker exec -i "$SOURCE_DB_CONTAINER" pg_restore --list < "$temporary" >/dev/null
    chmod 600 "$temporary"; fsync_path "$temporary"; mv -- "$temporary" "$SOURCE_DUMP"; fsync_path "$STATE_DIR"
}

restore_application_grants() {
    docker compose -f "$COMPOSE_FILE" exec -T db \
        psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" < "$SOURCE_ROLES"
    docker compose -f "$COMPOSE_FILE" exec -T db \
        psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" \
        -v app_user="${APP_DB_USER:-neryth_app}" <<'SQL'
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'app_user') \gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'app_user') \gexec
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', :'app_user') \gexec
SELECT format('GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO %I', :'app_user') \gexec
SELECT format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO %I', :'app_user') \gexec
SQL
}

rollback_upgrade() {
    local rollback_db="" rollback_image="" rollback_data="" rollback_wal="" rollback_version="" failed=0
    set +e
    docker stop "$SOURCE_BACKEND_CONTAINER" "$SOURCE_WORKER_CONTAINER" >/dev/null 2>&1 || failed=1
    docker compose -f "$COMPOSE_FILE" stop db >/dev/null 2>&1
    docker compose -f "$COMPOSE_FILE" rm -sf db >/dev/null 2>&1
    POSTGRES_DATA_VOLUME='' POSTGRES_WAL_ARCHIVE_VOLUME='' docker compose \
        --project-name "$COMPOSE_PROJECT_NAME" --project-directory "$PROJECT_DIR" \
        --env-file "${PROJECT_DIR}/.env" -f "$ROLLBACK_COMPOSE" up -d db >/dev/null || failed=1
    rollback_db="$(POSTGRES_DATA_VOLUME='' POSTGRES_WAL_ARCHIVE_VOLUME='' docker compose \
        --project-name "$COMPOSE_PROJECT_NAME" --project-directory "$PROJECT_DIR" \
        --env-file "${PROJECT_DIR}/.env" -f "$ROLLBACK_COMPOSE" ps -q db)"
    if [[ "$rollback_db" =~ ^[a-f0-9]{12,64}$ ]]; then
        for _ in $(seq 1 30); do
            [ "$(docker inspect --format '{{.State.Health.Status}}' "$rollback_db" 2>/dev/null)" = healthy ] && break
            sleep 2
        done
        if [ "$(docker inspect --format '{{.State.Health.Status}}' "$rollback_db" 2>/dev/null)" != healthy ]; then
            failed=1
        else
            rollback_image="$(docker inspect --format '{{.Image}}' "$rollback_db" 2>/dev/null)"
            rollback_data="$(container_mount_name "$rollback_db" /var/lib/postgresql/data 2>/dev/null)"
            rollback_wal="$(container_mount_name "$rollback_db" /var/lib/postgresql/wal-archive 2>/dev/null)"
            rollback_version="$(docker exec -i "$rollback_db" sh -ec \
                'psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select current_setting('\''server_version_num'\'')::integer"' 2>/dev/null)"
            [ "$rollback_image" = "$SOURCE_DB_IMAGE" ] || failed=1
            [ "$rollback_data" = "$SOURCE_DATA_VOLUME" ] || failed=1
            [ "$rollback_wal" = "$SOURCE_WAL_VOLUME" ] || failed=1
            [[ "$rollback_version" =~ ^[0-9]+$ ]] && [ "$rollback_version" -ge 150000 ] && [ "$rollback_version" -lt 160000 ] || failed=1
        fi
        if [ "$failed" -eq 0 ]; then
            docker start "$SOURCE_BACKEND_CONTAINER" >/dev/null 2>&1 || failed=1
            if [ "$SOURCE_WORKER_WAS_RUNNING" = true ]; then
                docker start "$SOURCE_WORKER_CONTAINER" >/dev/null 2>&1 || failed=1
            fi
        fi
        if [ "$failed" -eq 0 ]; then
            for _ in $(seq 1 45); do
                [ "$(docker inspect --format '{{.State.Health.Status}}' "$SOURCE_BACKEND_CONTAINER" 2>/dev/null)" = healthy ] && break
                sleep 2
            done
            [ "$(docker inspect --format '{{.State.Health.Status}}' "$SOURCE_BACKEND_CONTAINER" 2>/dev/null)" = healthy ] || failed=1
            [ "$(docker inspect --format '{{.State.Running}}' "$SOURCE_WORKER_CONTAINER" 2>/dev/null)" = "$SOURCE_WORKER_WAS_RUNNING" ] || failed=1
        fi
    else
        failed=1
    fi
    set -e
    return "$failed"
}

apply_upgrade() {
    local target_db source_sha256 target_sha256 version wal
    write_journal preparing-source-artifacts
    create_source_artifacts
    write_journal source-artifacts-committed
    MUTATION_STARTED=true
    docker stop "$SOURCE_BACKEND_CONTAINER" "$SOURCE_WORKER_CONTAINER" >/dev/null
    require_no_app_sessions
    capture_database_fingerprint "$SOURCE_DB_CONTAINER" "$SOURCE_FINGERPRINT"
    capture_source_dump
    write_journal source-frozen
    docker stop "$SOURCE_DB_CONTAINER" >/dev/null
    docker rm "$SOURCE_DB_CONTAINER" >/dev/null
    docker volume create --label neryth.postgres-major-upgrade.target="$EXPECTED_SHA" "$EXPECTED_DATA_VOLUME" >/dev/null
    docker volume create --label neryth.postgres-major-upgrade.target="$EXPECTED_SHA" "$EXPECTED_WAL_VOLUME" >/dev/null
    write_journal target-volumes-created
    docker compose -f "$COMPOSE_FILE" up -d wal-archive-init db
    target_db="$(docker compose -f "$COMPOSE_FILE" ps -q db)"
    [[ "$target_db" =~ ^[a-f0-9]{12,64}$ ]] || return 1
    for _ in $(seq 1 60); do
        [ "$(docker inspect --format '{{.State.Health.Status}}' "$target_db" 2>/dev/null)" = healthy ] && break
        sleep 2
    done
    [ "$(docker inspect --format '{{.State.Health.Status}}' "$target_db")" = healthy ] || return 1
    write_journal target-initialized
    docker compose -f "$COMPOSE_FILE" exec -T db pg_restore \
        --clean --if-exists --exit-on-error --no-owner --no-privileges \
        -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" < "$SOURCE_DUMP"
    docker compose -f "$COMPOSE_FILE" exec -T db \
        psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U "${POSTGRES_USER:-postgres}" \
        -d "${POSTGRES_DB:-neryth}" -c 'ALTER EXTENSION vector UPDATE'
    restore_application_grants
    capture_database_fingerprint "$target_db" "$TARGET_FINGERPRINT"
    source_sha256="$(tail -n +3 "$SOURCE_FINGERPRINT" | grep -v '^extension|vector|' | sha256_stdin)"
    target_sha256="$(tail -n +3 "$TARGET_FINGERPRINT" | grep -v '^extension|vector|' | sha256_stdin)"
    [ "$source_sha256" = "$target_sha256" ] || { echo "Restored table/sequence/extension fingerprint differs." >&2; return 1; }
    [ "$(grep '^extension|vector|' "$TARGET_FINGERPRINT")" = 'extension|vector|0.8.1' ] || {
        echo "Target pgvector extension did not reach the image-pinned version." >&2; return 1;
    }
    version="$(docker compose -f "$COMPOSE_FILE" exec -T db sh -ec 'psql -qAt -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select current_setting('\''server_version_num'\'')::integer"')"
    [ "$version" -ge 160000 ] && [ "$version" -lt 170000 ] || return 1
    wal="$(docker compose -f "$COMPOSE_FILE" exec -T db sh -ec 'psql -qAt -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select current_setting('\''archive_mode'\'')||'\''|'\''||current_setting('\''archive_timeout'\'')"')"
    [ "$wal" = 'on|300s' ] || [ "$wal" = 'on|5min' ] || return 1
    docker start "$SOURCE_BACKEND_CONTAINER" >/dev/null
    if [ "$SOURCE_WORKER_WAS_RUNNING" = true ]; then
        docker start "$SOURCE_WORKER_CONTAINER" >/dev/null
    fi
    for _ in $(seq 1 45); do
        [ "$(docker inspect --format '{{.State.Health.Status}}' "$SOURCE_BACKEND_CONTAINER" 2>/dev/null)" = healthy ] && break
        sleep 2
    done
    [ "$(docker inspect --format '{{.State.Health.Status}}' "$SOURCE_BACKEND_CONTAINER")" = healthy ] || {
        echo "Old write-blocked backend did not become healthy against restored PG16." >&2; return 1;
    }
    write_json_atomic "$RECEIPT" "$(jq -cn \
        --arg source "$SOURCE_SHA" --arg target "$EXPECTED_SHA" \
        --arg sourceImage "$SOURCE_DB_IMAGE" --arg targetImage "$PG16_IMAGE" \
        --arg sourceData "$SOURCE_DATA_VOLUME" --arg sourceWal "$SOURCE_WAL_VOLUME" \
        --arg targetData "$EXPECTED_DATA_VOLUME" --arg targetWal "$EXPECTED_WAL_VOLUME" \
        --arg dumpSha "$(sha256_file "$SOURCE_DUMP")" --arg rolesSha "$(sha256_file "$SOURCE_ROLES")" \
        --arg dataSha "$source_sha256" --arg completedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
        '{version:1,kind:"postgres-major-upgrade-receipt",sourceSha:$source,targetSha:$target,
          sourceDbImage:$sourceImage,targetDbImage:$targetImage,sourceDataVolume:$sourceData,
          sourceWalVolume:$sourceWal,targetDataVolume:$targetData,targetWalVolume:$targetWal,
          sourceVolumesPreserved:true,dumpSha256:$dumpSha,rolesSha256:$rolesSha,
          logicalDataSha256:$dataSha,completedAt:$completedAt}')"
    write_journal ready-for-application-deploy
    UPGRADE_COMPLETE=true
    echo "POSTGRES_MAJOR_UPGRADE_READY_FOR_DEPLOY: ${RECEIPT}"
}

command -v flock >/dev/null 2>&1 || { echo "flock is required." >&2; exit 1; }
require_owner_directory "$STATE_DIR" || { echo "The PostgreSQL upgrade state directory must be owner-only." >&2; exit 1; }
if [ ! -e "$LOCK_PATH" ] && [ ! -L "$LOCK_PATH" ]; then
    ( set -C; : > "$LOCK_PATH" ) 2>/dev/null || true
fi
require_owner_file "$LOCK_PATH" || { echo "The PostgreSQL upgrade lock is unsafe." >&2; exit 1; }
exec 9<>"$LOCK_PATH"
flock -n 9 || { echo "Another PostgreSQL upgrade operation is running." >&2; exit 1; }

if [ "$MODE" = rollback ]; then
    require_owner_file "$JOURNAL" || { echo "No safe upgrade journal exists." >&2; exit 1; }
    jq -e --arg target "$EXPECTED_SHA" '
      .version == 1 and .kind == "postgres-major-upgrade" and .targetSha == $target
      and (.sourceSha | test("^[a-f0-9]{40}$"))
      and (.sourceDbImage | test("^sha256:[a-f0-9]{64}$"))
      and (.sourceBackendContainer | test("^[a-f0-9]{12,64}$"))
      and (.sourceWorkerContainer | test("^[a-f0-9]{12,64}$"))
      and (.sourceWorkerWasRunning | type == "boolean")
    ' "$JOURNAL" >/dev/null || { echo "Upgrade journal identity is invalid." >&2; exit 1; }
    SOURCE_SHA="$(jq -er '.sourceSha' "$JOURNAL")"
    SOURCE_DB_IMAGE="$(jq -er '.sourceDbImage' "$JOURNAL")"
    SOURCE_DATA_VOLUME="$(jq -er '.sourceDataVolume' "$JOURNAL")"
    SOURCE_WAL_VOLUME="$(jq -er '.sourceWalVolume' "$JOURNAL")"
    SOURCE_BACKEND_CONTAINER="$(jq -er '.sourceBackendContainer' "$JOURNAL")"
    SOURCE_WORKER_CONTAINER="$(jq -er '.sourceWorkerContainer' "$JOURNAL")"
    SOURCE_WORKER_WAS_RUNNING="$(jq -r '.sourceWorkerWasRunning' "$JOURNAL")"
    [[ "$SOURCE_WORKER_WAS_RUNNING" =~ ^(true|false)$ ]] || {
        echo "Upgrade journal has an invalid worker state." >&2
        exit 1
    }
    ROLLBACK_COMPOSE="$(jq -er '.rollbackComposePath' "$JOURNAL")"
    validate_rollback_preflight
    required="postgres-major-rollback:${EXPECTED_SHA}:${PREFLIGHT_DIGEST}"
    if [ "$APPLY" != true ]; then printf 'READ-ONLY ROLLBACK PREFLIGHT PASSED\nApproval token: %s\n' "$required"; exit 0; fi
    [ "$ACTION_TIME_APPROVAL" = "$required" ] || { echo "Action-time approval token is required: ${required}" >&2; exit 1; }
    approved="$PREFLIGHT_DIGEST"
    validate_rollback_preflight
    [ "$PREFLIGHT_DIGEST" = "$approved" ] || { echo "Rollback inputs changed after approval." >&2; exit 1; }
    materialize_rollback_compose || { echo "The exact rollback Compose file could not be recovered safely." >&2; exit 1; }
    rollback_upgrade || { echo "CRITICAL: PostgreSQL rollback did not restore the exact healthy PG15 runtime." >&2; exit 1; }
    write_json_atomic "$JOURNAL" "$(jq '.phase="rolled-back" | .updatedAt=(now|todate)' "$JOURNAL")"
    echo "POSTGRES_MAJOR_UPGRADE_ROLLED_BACK"
    exit 0
fi

validate_upgrade_preflight
required="postgres-major-upgrade:${SOURCE_SHA}:${EXPECTED_SHA}:${PREFLIGHT_DIGEST}"
if [ "$APPLY" != true ]; then
    echo "READ-ONLY POSTGRES MAJOR-UPGRADE PREFLIGHT PASSED: ${PREFLIGHT_DIGEST}"
    echo "Approval token: ${required}"
    exit 0
fi
[ "$ACTION_TIME_APPROVAL" = "$required" ] || { echo "Action-time approval token is required: ${required}" >&2; exit 1; }
approved="$PREFLIGHT_DIGEST"
validate_upgrade_preflight
[ "$PREFLIGHT_DIGEST" = "$approved" ] || { echo "Upgrade inputs changed after approval." >&2; exit 1; }

cleanup_on_error() {
    local status=$?
    if [ "$status" -ne 0 ] && [ "$MUTATION_STARTED" = true ] && [ "$UPGRADE_COMPLETE" = false ]; then
        echo "Upgrade failed; restoring the untouched PG15 volume and old writers." >&2
        rollback_upgrade || echo "CRITICAL: automatic PostgreSQL rollback needs operator attention." >&2
    fi
    exit "$status"
}
trap cleanup_on_error EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

apply_upgrade
