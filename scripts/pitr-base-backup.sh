#!/usr/bin/env bash
# Create an encrypted, signed physical PostgreSQL base backup for PITR.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
BACKUP_DIR="${PROJECT_DIR}/backups/pitr-base"
DRY_RUN=false
PITR_WAL_BOUNDARY_MAX_ATTEMPTS="${PITR_WAL_BOUNDARY_MAX_ATTEMPTS:-120}"
PITR_WAL_BOUNDARY_MAX_SECONDS="${PITR_WAL_BOUNDARY_MAX_SECONDS:-900}"
PITR_WAL_BOUNDARY_RETRY_SECONDS="${PITR_WAL_BOUNDARY_RETRY_SECONDS:-1}"

case "${1:-}" in
    "") ;;
    --dry-run) DRY_RUN=true ;;
    -h|--help) echo "Usage: $0 [--dry-run]"; exit 0 ;;
    *) echo "Usage: $0 [--dry-run]" >&2; exit 2 ;;
esac

if [ -f "${PROJECT_DIR}/.env" ]; then
    # shellcheck disable=SC1091
    source "${PROJECT_DIR}/.env"
fi

is_bounded_positive_integer() {
    local value="${1:-}" maximum="$2"
    [[ "$value" =~ ^[1-9][0-9]*$ ]] && [ "$value" -le "$maximum" ]
}

is_bounded_positive_integer "$PITR_WAL_BOUNDARY_MAX_ATTEMPTS" 600 \
    && is_bounded_positive_integer "$PITR_WAL_BOUNDARY_MAX_SECONDS" 3600 \
    && is_bounded_positive_integer "$PITR_WAL_BOUNDARY_RETRY_SECONDS" 30 || {
        echo "PITR WAL boundary limits must be positive bounded integers." >&2
        exit 2
    }

if [[ ! "${B2_BUCKET:-}" =~ ^[A-Za-z0-9][A-Za-z0-9.-]{4,48}[A-Za-z0-9]$ ]]; then
    echo "B2_BUCKET must be the validated private backup bucket." >&2
    exit 2
fi
B2_REMOTE_NAME="${B2_REMOTE_NAME:-b2-backup}"
[[ "$B2_REMOTE_NAME" =~ ^[A-Za-z0-9_-]+$ ]] || {
    echo "B2_REMOTE_NAME is unsafe." >&2
    exit 2
}

if [ "$DRY_RUN" = true ]; then
    echo "DRY RUN: create physical PostgreSQL base backup, encrypt/sign it, force WAL archival, and immutably upload the recovery point."
    exit 0
fi

for required in docker flock gpg jq rclone timeout; do
    command -v "$required" >/dev/null 2>&1 || {
        echo "${required} is required for PITR base backups." >&2
        exit 1
    }
done

# shellcheck disable=SC1091
source "${SCRIPT_DIR}/lib/b2-lifecycle.sh"
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/lib/backup-manifest.sh"

mkdir -p "$STATE_DIR" "$BACKUP_DIR"
chmod 700 "$STATE_DIR" "$BACKUP_DIR"
if [ -L "$STATE_DIR" ] || [ -L "$BACKUP_DIR" ]; then
    echo "PITR backup paths must not be symlinks." >&2
    exit 1
fi
exec 6>"${PROJECT_DIR}/backups/.backup.lock"
flock -n 6 || { echo "Another Neryth backup writer is active." >&2; exit 1; }

timestamp=$(date -u +%Y%m%d_%H%M%S)
set_id="base_${timestamp}"
plain_temp=$(mktemp "${BACKUP_DIR}/.${set_id}.tar.XXXXXX")
cipher_path="${BACKUP_DIR}/${set_id}.tar.gpg"
manifest_path="${BACKUP_DIR}/${set_id}.manifest.json"
signature_path="${manifest_path}.asc"
rclone_contract="${BACKUP_DIR}/.rclone-contract.$$.conf"
cleanup() {
    rm -f -- "$plain_temp" "$rclone_contract"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ ! "${BACKUP_GPG_RECIPIENT:-}" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]] \
    || [[ ! "${BACKUP_SIGNING_FINGERPRINT:-}" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]]; then
    echo "Pinned backup encryption and signing fingerprints are required." >&2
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

pin_b2_rclone_contract "$B2_REMOTE_NAME" "$rclone_contract"
verify_b2_immutable_backup_policy \
    "$B2_REMOTE_NAME" "$B2_BUCKET" \
    "${B2_REMOTE_RETAIN_DAYS:-90}" "${B2_HIDDEN_VERSION_GRACE_DAYS:-30}" \
    "$rclone_contract" || {
        echo "PITR base upload refused because immutable backup policy did not verify." >&2
        exit 1
    }

control_json=$(docker compose -f "$COMPOSE_FILE" exec -T db \
    psql -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" -Atqc \
    "SELECT json_build_object('system_identifier', system_identifier::text, 'timeline', timeline_id) FROM pg_control_system(), pg_control_checkpoint();")
echo "$control_json" | jq -e '
  (.system_identifier | type == "string" and test("^[0-9]+$"))
  and (.timeline | type == "number" and . > 0)
' >/dev/null || { echo "PostgreSQL control metadata is invalid." >&2; exit 1; }

docker compose -f "$COMPOSE_FILE" exec -T db \
    pg_basebackup -U "${POSTGRES_USER:-postgres}" -D - \
    --format=tar --wal-method=none --checkpoint=fast > "$plain_temp"
[ -s "$plain_temp" ] || { echo "Physical base backup is empty." >&2; exit 1; }
tar -tf "$plain_temp" >/dev/null || { echo "Physical base backup tar is invalid." >&2; exit 1; }

# The recovery boundary must come from the base backup itself. Sampling
# pg_current_wal_lsn() before pg_basebackup races checkpoints and WAL switches,
# which can record a segment newer than the backup's real START WAL LOCATION.
backup_label=$(tar -xOf "$plain_temp" backup_label 2>/dev/null) || {
    echo "Physical base backup is missing backup_label." >&2
    exit 1
}
start_lsn=$(printf '%s\n' "$backup_label" | sed -n \
    's/^START WAL LOCATION: \([0-9A-F][0-9A-F]*\/[0-9A-F][0-9A-F]*\) (file [A-F0-9][A-F0-9]*).*$/\1/p')
start_wal=$(printf '%s\n' "$backup_label" | sed -n \
    's/^START WAL LOCATION: [0-9A-F][0-9A-F]*\/[0-9A-F][0-9A-F]* (file \([A-F0-9][A-F0-9]*\)).*$/\1/p')
[[ "$start_lsn" =~ ^[0-9A-F]+/[0-9A-F]+$ ]] \
    && [[ "$start_wal" =~ ^[A-F0-9]{24}$ ]] || {
        echo "Physical base backup has an invalid START WAL LOCATION." >&2
        exit 1
    }
control_json=$(jq -c --arg start_lsn "$start_lsn" --arg start_wal "$start_wal" \
    '. + {start_lsn:$start_lsn,start_wal:$start_wal}' <<< "$control_json")

# Freeze the post-backup boundary before any archive retries. The archive
# worker may advance PostgreSQL repeatedly; sampling end_lsn afterwards would
# sign an LSN newer than the WAL boundary actually committed off-site.
end_control_json=$(docker compose -f "$COMPOSE_FILE" exec -T db \
    psql -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" -Atqc \
    "WITH boundary AS (SELECT pg_current_wal_lsn() AS lsn) SELECT json_build_object('end_lsn', lsn::text, 'end_wal', pg_walfile_name(lsn)) FROM boundary;")
echo "$end_control_json" | jq -e '
  (.end_lsn | type == "string" and test("^[0-9A-F]+/[0-9A-F]+$"))
  and (.end_wal | type == "string" and test("^[A-F0-9]{24}$"))
' >/dev/null || { echo "PostgreSQL end-boundary metadata is invalid." >&2; exit 1; }
required_end_wal=$(jq -r '.end_wal' <<< "$end_control_json")
control_json=$(jq -c --argjson end_control "$end_control_json" '. + $end_control' <<< "$control_json")

gpg --batch --yes --trust-model always --encrypt -r "${encryption_fingerprint}!" \
    -o "$cipher_path" "$plain_temp"
rm -f -- "$plain_temp"
plain_temp=""

wal_marker="${STATE_DIR}/last-wal-archive.json"
# A successful archive run can still observe a PostgreSQL archive-command
# backlog. Keep advancing until the immutable, signed boundary reaches the WAL
# segment required by backup_label; otherwise the committed base is unusable.
end_wal=""
archive_attempt=0
archive_started_seconds=$SECONDS
sleep_within_archive_deadline() {
    local elapsed remaining sleep_seconds
    elapsed=$((SECONDS - archive_started_seconds))
    remaining=$((PITR_WAL_BOUNDARY_MAX_SECONDS - elapsed))
    [ "$remaining" -gt 0 ] || return 1
    sleep_seconds="$PITR_WAL_BOUNDARY_RETRY_SECONDS"
    [ "$sleep_seconds" -le "$remaining" ] || sleep_seconds="$remaining"
    sleep "$sleep_seconds"
}
while [ "$archive_attempt" -lt "$PITR_WAL_BOUNDARY_MAX_ATTEMPTS" ] \
    && [ "$((SECONDS - archive_started_seconds))" -lt "$PITR_WAL_BOUNDARY_MAX_SECONDS" ]; do
    archive_attempt=$((archive_attempt + 1))
    archive_output=""
    archive_elapsed_seconds=$((SECONDS - archive_started_seconds))
    archive_remaining_seconds=$((PITR_WAL_BOUNDARY_MAX_SECONDS - archive_elapsed_seconds))
    [ "$archive_remaining_seconds" -gt 0 ] || break
    if archive_output=$(timeout --signal=KILL \
        "${archive_remaining_seconds}s" "${SCRIPT_DIR}/wal-archive.sh" --archive 2>&1); then
        if [ "$((SECONDS - archive_started_seconds))" -ge "$PITR_WAL_BOUNDARY_MAX_SECONDS" ]; then
            echo "WAL archival exceeded the total convergence wall-clock deadline." >&2
            exit 1
        fi
        printf '%s\n' "$archive_output"
    else
        archive_status=$?
        printf '%s\n' "$archive_output"
        if [ "$archive_status" -eq 124 ] || [ "$archive_status" -eq 137 ]; then
            echo "WAL archival exceeded the total convergence wall-clock deadline." >&2
            exit 1
        fi
        if ! grep -Fxq 'No completed WAL segment was committed.' <<< "$archive_output"; then
            exit "$archive_status"
        fi
        sleep_within_archive_deadline || break
        continue
    fi
    end_wal=$(jq -er '.segment | select(type == "string" and test("^[A-F0-9]{24}$"))' "$wal_marker") || {
        echo "WAL archival did not produce a valid committed boundary." >&2
        exit 1
    }
    [[ "$end_wal" < "$required_end_wal" ]] || break
    sleep_within_archive_deadline || break
done
if [ -z "$end_wal" ] || [[ "$end_wal" < "$required_end_wal" ]]; then
    echo "WAL archival did not reach the frozen base backup end segment within the bounded convergence window." >&2
    exit 1
fi

cipher_hash=$(_backup_manifest_sha256 "$cipher_path")
cipher_bytes=$(wc -c < "$cipher_path" | tr -d '[:space:]')
created_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
jq -cn \
    --arg set_id "$set_id" \
    --arg created_at "$created_at" \
    --arg path "db/base/${set_id}.tar.gpg" \
    --arg sha256 "$cipher_hash" \
    --argjson bytes "$cipher_bytes" \
    --argjson control "$control_json" \
    '{version:1,kind:"postgresql-base",set_id:$set_id,created_at:$created_at,control:$control,artifact:{path:$path,sha256:$sha256,bytes:$bytes}}' \
    > "$manifest_path"
chmod 600 "$cipher_path" "$manifest_path"
sign_backup_manifest "$manifest_path" "$signature_path" "$BACKUP_SIGNING_FINGERPRINT"

rclone --config "$rclone_contract" copyto "$cipher_path" \
    "${B2_REMOTE_NAME}:${B2_BUCKET}/db/base/${set_id}.tar.gpg" --immutable
rclone --config "$rclone_contract" copyto "$manifest_path" \
    "${B2_REMOTE_NAME}:${B2_BUCKET}/manifests/base/${set_id}.manifest.json" --immutable
rclone --config "$rclone_contract" copyto "$signature_path" \
    "${B2_REMOTE_NAME}:${B2_BUCKET}/manifests/base/${set_id}.manifest.json.asc" --immutable

marker_temp=$(mktemp "${STATE_DIR}/.last-pitr-base.XXXXXX")
jq -cn \
    --arg set_id "$set_id" \
    --arg completed_at "$created_at" \
    --arg sha256 "$cipher_hash" \
    --argjson completed_epoch "$(date -u +%s)" \
    '{version:1,set_id:$set_id,completed_at:$completed_at,completed_epoch:$completed_epoch,cipher_sha256:$sha256}' \
    > "$marker_temp"
chmod 600 "$marker_temp"
mv -f -- "$marker_temp" "${STATE_DIR}/last-pitr-base.json"

echo "PITR base backup committed as ${set_id}."
