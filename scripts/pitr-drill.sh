#!/usr/bin/env bash
# Restore one signed physical base backup plus signed WAL into disposable
# PostgreSQL 16/pgvector and prove the recovery point without touching prod.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
SET_ID=""
TARGET_UTC=""
END_WAL=""
EVIDENCE_PATH=""
WAL_LAYOUT="cluster-v2"
DRY_RUN=false
START_EPOCH=$(date -u +%s)

usage() {
    echo "Usage: $0 --set-id base_YYYYMMDD_HHMMSS --target-utc YYYY-MM-DDTHH:MM:SSZ --end-wal TTTTTTTTLLLLLLLLSSSSSSSS [--wal-layout cluster-v2|legacy-v1] [--evidence PATH] [--dry-run]"
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --set-id) [ "$#" -ge 2 ] || { usage >&2; exit 2; }; SET_ID="$2"; shift ;;
        --target-utc) [ "$#" -ge 2 ] || { usage >&2; exit 2; }; TARGET_UTC="$2"; shift ;;
        --end-wal) [ "$#" -ge 2 ] || { usage >&2; exit 2; }; END_WAL="$2"; shift ;;
        --wal-layout) [ "$#" -ge 2 ] || { usage >&2; exit 2; }; WAL_LAYOUT="$2"; shift ;;
        --evidence) [ "$#" -ge 2 ] || { usage >&2; exit 2; }; EVIDENCE_PATH="$2"; shift ;;
        --dry-run) DRY_RUN=true ;;
        -h|--help) usage; exit 0 ;;
        *) usage >&2; exit 2 ;;
    esac
    shift
done

[[ "$SET_ID" =~ ^base_[0-9]{8}_[0-9]{6}$ ]] || {
    echo "SET_ID must be base_YYYYMMDD_HHMMSS." >&2
    exit 2
}
[[ "$TARGET_UTC" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] || {
    echo "TARGET_UTC must be a second-precision UTC timestamp." >&2
    exit 2
}
[[ "$END_WAL" =~ ^[A-F0-9]{24}$ ]] || {
    echo "END_WAL must be an exact PostgreSQL WAL segment name." >&2
    exit 2
}
case "$WAL_LAYOUT" in
    cluster-v2|legacy-v1) ;;
    *) echo "WAL layout must be cluster-v2 or legacy-v1." >&2; exit 2 ;;
esac
target_epoch=$(date -u -j -f '%Y-%m-%dT%H:%M:%SZ' "$TARGET_UTC" +%s 2>/dev/null \
    || date -u -d "$TARGET_UTC" +%s 2>/dev/null) || {
    echo "TARGET_UTC is not a real calendar timestamp." >&2
    exit 2
}
normalized_target=$(date -u -r "$target_epoch" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null \
    || date -u -d "@${target_epoch}" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null) || {
    echo "TARGET_UTC could not be normalized." >&2
    exit 2
}
[ "$normalized_target" = "$TARGET_UTC" ] || {
    echo "TARGET_UTC is not a real calendar timestamp." >&2
    exit 2
}
# PostgreSQL 16 does not accept the API-facing RFC 3339 T/Z spelling for
# recovery_target_time. Preserve the validated instant while rendering the
# explicit SQL configuration timestamp syntax it accepts.
RECOVERY_TARGET_TIME="${TARGET_UTC/T/ }"
RECOVERY_TARGET_TIME="${RECOVERY_TARGET_TIME%Z}+00"
now_epoch=$(date -u +%s)
if [ "$target_epoch" -gt "$now_epoch" ]; then
    echo "TARGET_UTC cannot be in the future." >&2
    exit 2
fi
if [ -n "$EVIDENCE_PATH" ]; then
    case "$EVIDENCE_PATH" in
        /*) ;;
        *) EVIDENCE_PATH="${PROJECT_DIR}/${EVIDENCE_PATH}" ;;
    esac
    evidence_parent=$(dirname -- "$EVIDENCE_PATH")
    [ -d "$evidence_parent" ] && [ ! -L "$evidence_parent" ] || {
        echo "Evidence parent must be an existing real directory." >&2
        exit 2
    }
    [ ! -e "$EVIDENCE_PATH" ] && [ ! -L "$EVIDENCE_PATH" ] || {
        echo "Refusing to overwrite PITR evidence." >&2
        exit 2
    }
fi

if [ -f "${PROJECT_DIR}/.env" ]; then
    # shellcheck disable=SC1091
    source "${PROJECT_DIR}/.env"
fi

if [ "$DRY_RUN" = true ]; then
    echo "DRY RUN: verify signed base/WAL provenance using the explicit ${WAL_LAYOUT} layout through the exact end WAL, restore into disposable PostgreSQL 16/pgvector, run data/vector/migration/application smoke checks, then destroy it."
    exit 0
fi

for required in docker flock gpg jq rclone tar; do
    command -v "$required" >/dev/null 2>&1 || {
        echo "${required} is required for the PITR drill." >&2
        exit 1
    }
done
[[ "${B2_BUCKET:-}" =~ ^[A-Za-z0-9][A-Za-z0-9.-]{4,48}[A-Za-z0-9]$ ]] || {
    echo "B2_BUCKET must identify the private backup bucket." >&2
    exit 2
}
B2_REMOTE_NAME="${B2_REMOTE_NAME:-b2-backup}"
[[ "$B2_REMOTE_NAME" =~ ^[A-Za-z0-9_-]+$ ]] || { echo "B2_REMOTE_NAME is unsafe." >&2; exit 2; }
[[ "${BACKUP_SIGNING_FINGERPRINT:-}" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]] || {
    echo "BACKUP_SIGNING_FINGERPRINT must be pinned." >&2
    exit 2
}
PITR_POSTGRES_IMAGE="${PITR_POSTGRES_IMAGE:-}"
PITR_APP_IMAGE="${PITR_APP_IMAGE:-}"
[[ "$PITR_POSTGRES_IMAGE" =~ ^pgvector/pgvector:pg16@sha256:[a-f0-9]{64}$ ]] || {
    echo "PITR_POSTGRES_IMAGE must pin pgvector/pgvector:pg16 by sha256 digest." >&2
    exit 2
}
[[ "$PITR_APP_IMAGE" =~ ^[^[:space:]]+@sha256:[a-f0-9]{64}$ ]] || {
    echo "PITR_APP_IMAGE must be the release backend image pinned by sha256 digest." >&2
    exit 2
}
PITR_RTO_MAX_SECONDS="${PITR_RTO_MAX_SECONDS:-14400}"
[[ "$PITR_RTO_MAX_SECONDS" =~ ^[1-9][0-9]*$ ]] || { echo "PITR_RTO_MAX_SECONDS is invalid." >&2; exit 2; }

# shellcheck disable=SC1091
source "${SCRIPT_DIR}/lib/b2-lifecycle.sh"
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/lib/backup-manifest.sh"
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/lib/pitr-app-env.sh"

mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"
[ ! -L "$STATE_DIR" ] || { echo "PITR state directory must not be a symlink." >&2; exit 1; }
exec 9>"${STATE_DIR}/.pitr-drill.lock"
flock -n 9 || { echo "Another PITR drill is active." >&2; exit 1; }

WORK_DIR=$(mktemp -d "${TMPDIR:-/tmp}/neryth-pitr.XXXXXX")
chmod 700 "$WORK_DIR"
DATA_DIR="${WORK_DIR}/data"
WAL_DIR="${WORK_DIR}/wal"
mkdir -p "$DATA_DIR" "$WAL_DIR"
BASE_MANIFEST="${WORK_DIR}/${SET_ID}.manifest.json"
BASE_SIGNATURE="${BASE_MANIFEST}.asc"
BASE_CIPHER="${WORK_DIR}/${SET_ID}.tar.gpg"
BASE_PLAIN="${WORK_DIR}/${SET_ID}.tar"
RCLONE_CONTRACT="${WORK_DIR}/rclone.conf"
DRILL_SUFFIX=$(printf '%s' "${SET_ID}-$$" | tr -cd 'a-zA-Z0-9_.-')
DB_CONTAINER="neryth-pitr-db-${DRILL_SUFFIX}"
APP_CONTAINER="neryth-pitr-app-${DRILL_SUFFIX}"
NETWORK_NAME="neryth-pitr-${DRILL_SUFFIX}"
APP_ENV_FILE="${WORK_DIR}/app.env"
DOCKER_STARTED=false

cleanup() {
    if [ "$DOCKER_STARTED" = true ]; then
        docker rm -f "$APP_CONTAINER" >/dev/null 2>&1 || true
        docker rm -f "$DB_CONTAINER" >/dev/null 2>&1 || true
        docker network rm "$NETWORK_NAME" >/dev/null 2>&1 || true
        # The disposable PostgreSQL container owns the recovered data as its
        # postgres UID. Remove those exact children through the same pinned
        # image so signal/failure cleanup never leaves undeletable plaintext.
        for _cleanup_attempt in 1 2 3; do
            if docker run --rm --user 0 -v "${WORK_DIR}:/work" \
                "$PITR_POSTGRES_IMAGE" sh -c 'rm -rf -- /work/data /work/wal' \
                >/dev/null 2>&1; then
                break
            fi
            sleep 1
        done
    fi
    rm -rf -- "$WORK_DIR"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

verify_exact_signature() {
    local manifest="$1" signature="$2" status expected exact_count
    status=$(mktemp "${WORK_DIR}/gpg-status.XXXXXX")
    expected=$(printf '%s' "$BACKUP_SIGNING_FINGERPRINT" | tr '[:lower:]' '[:upper:]')
    if ! gpg --batch --status-fd 1 --verify "$signature" "$manifest" > "$status" 2>/dev/null; then
        echo "Signed recovery provenance failed verification." >&2
        return 1
    fi
    exact_count=$(awk -v expected="$expected" '
      $1 == "[GNUPG:]" && $2 == "VALIDSIG" { total += 1; if (toupper($3) == expected) exact += 1 }
      END { print (total == 1 && exact == 1) ? 1 : 0 }
    ' "$status")
    rm -f -- "$status"
    [ "$exact_count" = 1 ] || { echo "Recovery provenance is not signed by the pinned key." >&2; return 1; }
}

verify_manifest_artifact() {
    local manifest="$1" artifact="$2" expected_path="$3" expected_hash expected_bytes actual_hash actual_bytes
    expected_hash=$(jq -er --arg path "$expected_path" \
        '.artifact | select(.path == $path) | .sha256 | select(type == "string" and test("^[a-f0-9]{64}$"))' "$manifest") || return 1
    expected_bytes=$(jq -er '.artifact.bytes | select(type == "number" and . > 0 and floor == .)' "$manifest") || return 1
    actual_hash=$(_backup_manifest_sha256 "$artifact")
    actual_bytes=$(wc -c < "$artifact" | tr -d '[:space:]')
    [ "$actual_hash" = "$expected_hash" ] && [ "$actual_bytes" = "$expected_bytes" ] || {
        echo "Recovery artifact hash or size mismatch." >&2
        return 1
    }
}

pin_b2_rclone_contract "$B2_REMOTE_NAME" "$RCLONE_CONTRACT"
verify_b2_immutable_backup_policy \
    "$B2_REMOTE_NAME" "$B2_BUCKET" \
    "${B2_REMOTE_RETAIN_DAYS:-90}" "${B2_HIDDEN_VERSION_GRACE_DAYS:-30}" \
    "$RCLONE_CONTRACT" >/dev/null

rclone --config "$RCLONE_CONTRACT" copyto \
    "${B2_REMOTE_NAME}:${B2_BUCKET}/manifests/base/${SET_ID}.manifest.json" "$BASE_MANIFEST"
rclone --config "$RCLONE_CONTRACT" copyto \
    "${B2_REMOTE_NAME}:${B2_BUCKET}/manifests/base/${SET_ID}.manifest.json.asc" "$BASE_SIGNATURE"
verify_exact_signature "$BASE_MANIFEST" "$BASE_SIGNATURE"

jq -e --arg set_id "$SET_ID" '
  .version == 1 and .kind == "postgresql-base" and .set_id == $set_id
  and (.created_at | type == "string")
  and (.control.system_identifier | type == "string" and test("^[0-9]+$"))
  and (.control.timeline | type == "number" and . > 0)
  and (.control.start_wal | type == "string" and test("^[A-F0-9]{24}$"))
  and (.control.end_wal | type == "string" and test("^[A-F0-9]{24}$"))
' "$BASE_MANIFEST" >/dev/null || { echo "Base-backup manifest schema is invalid." >&2; exit 1; }
base_manifest_version=$(jq -er '.version | select(type == "number" and floor == .)' "$BASE_MANIFEST") || {
    echo "Base-backup manifest version is invalid." >&2
    exit 1
}
base_system_identifier=$(jq -er \
    '.control.system_identifier
     | select(type == "string" and test("^[1-9][0-9]{0,19}$"))' \
    "$BASE_MANIFEST") || {
        echo "Base-backup system identifier is invalid." >&2
        exit 1
    }
case "$WAL_LAYOUT" in
    cluster-v2)
        wal_manifest_remote_prefix="manifests/wal/${base_system_identifier}"
        wal_artifact_remote_prefix="db/wal/${base_system_identifier}"
        ;;
    legacy-v1)
        [ "$base_manifest_version" -eq 1 ] || {
            echo "Legacy v1 WAL restore is supported only for signed version-1 base receipts." >&2
            exit 1
        }
        wal_manifest_remote_prefix="manifests/wal"
        wal_artifact_remote_prefix="db/wal"
        ;;
esac
base_created_at=$(jq -r '.created_at' "$BASE_MANIFEST")
base_epoch=$(date -u -j -f '%Y-%m-%dT%H:%M:%SZ' "$base_created_at" +%s 2>/dev/null \
    || date -u -d "$base_created_at" +%s 2>/dev/null) || {
    echo "Base-backup creation time is invalid." >&2
    exit 1
}
if [ "$target_epoch" -lt "$base_epoch" ]; then
    echo "TARGET_UTC predates the selected base backup." >&2
    exit 2
fi

base_remote_path=$(jq -r '.artifact.path' "$BASE_MANIFEST")
rclone --config "$RCLONE_CONTRACT" copyto \
    "${B2_REMOTE_NAME}:${B2_BUCKET}/${base_remote_path}" "$BASE_CIPHER"
verify_manifest_artifact "$BASE_MANIFEST" "$BASE_CIPHER" "db/base/${SET_ID}.tar.gpg"
gpg --batch --yes --output "$BASE_PLAIN" --decrypt "$BASE_CIPHER" >/dev/null 2>&1
tar -tf "$BASE_PLAIN" >/dev/null || { echo "Decrypted base backup is not a valid tar archive." >&2; exit 1; }
if ! tar -tf "$BASE_PLAIN" | awk -f "${SCRIPT_DIR}/lib/validate-tar-list.awk"; then
    echo "Physical base backup contains an unsafe path." >&2
    exit 1
fi
if ! tar -tvf "$BASE_PLAIN" | awk '
  BEGIN { count = 0 }
  { count += 1; type = substr($1, 1, 1); if (type != "-" && type != "d") exit 1 }
  END { if (count == 0) exit 1 }
'; then
    echo "Physical base backup contains a link or unsafe entry type." >&2
    exit 1
fi
tar -xf "$BASE_PLAIN" -C "$DATA_DIR" --no-same-owner
rm -f -- "$BASE_PLAIN"

start_wal=$(jq -r '.control.start_wal' "$BASE_MANIFEST")
[[ "$END_WAL" < "$start_wal" ]] && {
    echo "END_WAL predates the selected base backup." >&2
    exit 2
}
base_timeline=$(jq -er '
  .control.timeline
  | select(type == "number" and floor == . and . >= 1 and . <= 4294967295)
' "$BASE_MANIFEST") || {
    echo "Base-backup timeline is invalid." >&2
    exit 1
}
printf -v base_timeline_hex '%08X' "$base_timeline"
[ "${start_wal:0:8}" = "$base_timeline_hex" ] || {
    echo "Base-backup start WAL does not match its timeline." >&2
    exit 1
}
[ "${END_WAL:0:8}" = "$base_timeline_hex" ] || {
    echo "END_WAL must remain on the selected base-backup timeline." >&2
    exit 2
}

wal_listing=$(rclone --config "$RCLONE_CONTRACT" lsf \
    "${B2_REMOTE_NAME}:${B2_BUCKET}/${wal_manifest_remote_prefix}/" --files-only | LC_ALL=C sort)
selected_wal_manifests="${WORK_DIR}/selected-wal-manifests"
: > "$selected_wal_manifests"
start_boundary_present=false
end_boundary_present=false
required_backup_manifest=""
required_backup_count=0
required_history_name="${base_timeline_hex}.history"
required_history_manifest=""
required_history_count=0

# Select only the immutable archive metadata that can participate in this
# recovery. Older backup-history files and unrelated timeline histories may be
# validly signed by a retired server key; authenticating those unrelated files
# would incorrectly make this selected recovery chain depend on every signer
# that has ever written to the bucket.
while IFS= read -r manifest_name; do
    if [[ "$manifest_name" =~ ^([A-F0-9]{24})\.manifest\.json$ ]]; then
        archive_name="${BASH_REMATCH[1]}"
        [[ "$archive_name" < "$start_wal" ]] && continue
        [[ "$archive_name" > "$END_WAL" ]] && continue
        printf '%s\n' "$manifest_name" >> "$selected_wal_manifests"
        [ "$archive_name" != "$start_wal" ] || start_boundary_present=true
        [ "$archive_name" != "$END_WAL" ] || end_boundary_present=true
    elif [[ "$manifest_name" =~ ^([A-F0-9]{24})\.([A-F0-9]{8})\.backup\.manifest\.json$ ]]; then
        backup_start_wal="${BASH_REMATCH[1]}"
        if [ "$backup_start_wal" = "$start_wal" ]; then
            required_backup_count=$((required_backup_count + 1))
            required_backup_manifest="$manifest_name"
        fi
    elif [[ "$manifest_name" =~ ^([A-F0-9]{8})\.history\.manifest\.json$ ]]; then
        archive_name="${BASH_REMATCH[1]}.history"
        if [ "$base_timeline" -gt 1 ] && [ "$archive_name" = "$required_history_name" ]; then
            required_history_count=$((required_history_count + 1))
            required_history_manifest="$manifest_name"
        fi
    fi
done <<< "$wal_listing"

[ "$start_boundary_present" = true ] && [ "$end_boundary_present" = true ] || {
    echo "Signed WAL chain is missing an exact recovery boundary." >&2
    exit 1
}
case "$required_backup_count" in
    1) printf '%s\n' "$required_backup_manifest" >> "$selected_wal_manifests" ;;
    0) echo "Selected base-backup history manifest is missing." >&2; exit 1 ;;
    *) echo "Selected base-backup history manifest is ambiguous." >&2; exit 1 ;;
esac
if [ "$base_timeline" -gt 1 ]; then
    case "$required_history_count" in
        1) printf '%s\n' "$required_history_manifest" >> "$selected_wal_manifests" ;;
        0) echo "Selected base-backup timeline history manifest is missing." >&2; exit 1 ;;
        *) echo "Selected base-backup timeline history manifest is ambiguous." >&2; exit 1 ;;
    esac
fi

boundary_reached=false
wal_count=0
last_wal=""
while IFS= read -r manifest_name; do
    archive_name="${manifest_name%.manifest.json}"
    [[ "$archive_name" =~ ^(([A-F0-9]{24})|([A-F0-9]{8}\.history)|([A-F0-9]{24}\.[A-F0-9]{8}\.backup))$ ]] || {
        echo "Selected recovery manifest name is unsafe." >&2
        exit 1
    }
    is_segment=false
    if [[ "$archive_name" =~ ^[A-F0-9]{24}$ ]]; then
        is_segment=true
    fi
    wal_manifest="${WORK_DIR}/${archive_name}.manifest.json"
    wal_signature="${wal_manifest}.asc"
    wal_cipher="${WORK_DIR}/${archive_name}.gpg"
    rclone --config "$RCLONE_CONTRACT" copyto \
        "${B2_REMOTE_NAME}:${B2_BUCKET}/${wal_manifest_remote_prefix}/${manifest_name}" "$wal_manifest"
    rclone --config "$RCLONE_CONTRACT" copyto \
        "${B2_REMOTE_NAME}:${B2_BUCKET}/${wal_manifest_remote_prefix}/${manifest_name}.asc" "$wal_signature"
    verify_exact_signature "$wal_manifest" "$wal_signature"
    if [ "$WAL_LAYOUT" = "cluster-v2" ]; then
        jq -e \
            --arg segment "$archive_name" \
            --arg system_identifier "$base_system_identifier" '
          .version == 2 and .kind == "postgresql-wal" and .segment == $segment
          and .cluster.system_identifier == $system_identifier
          and (.created_at | type == "string")
        ' "$wal_manifest" >/dev/null || {
            echo "Cluster-scoped WAL manifest identity is invalid." >&2
            exit 1
        }
    else
        jq -e --arg segment "$archive_name" '
          .version == 1 and .kind == "postgresql-wal" and .segment == $segment
          and (has("cluster") | not)
          and (.created_at | type == "string")
        ' "$wal_manifest" >/dev/null || {
            echo "Legacy v1 WAL manifest schema is invalid." >&2
            exit 1
        }
    fi
    rclone --config "$RCLONE_CONTRACT" copyto \
        "${B2_REMOTE_NAME}:${B2_BUCKET}/${wal_artifact_remote_prefix}/${archive_name}.gpg" "$wal_cipher"
    verify_manifest_artifact \
        "$wal_manifest" "$wal_cipher" "${wal_artifact_remote_prefix}/${archive_name}.gpg" || {
            echo "WAL artifact path, hash, or size binding is invalid." >&2
            exit 1
        }
    gpg --batch --yes --output "${WAL_DIR}/${archive_name}" --decrypt "$wal_cipher" >/dev/null 2>&1
    [ -s "${WAL_DIR}/${archive_name}" ] || { echo "Decrypted PostgreSQL recovery file is empty." >&2; exit 1; }
    if [ "$is_segment" = true ]; then
        wal_count=$((wal_count + 1))
        last_wal="$archive_name"
    fi
    if [ "$is_segment" = true ] && [ "$archive_name" = "$END_WAL" ]; then
        boundary_reached=true
    fi
done < "$selected_wal_manifests"
[ "$boundary_reached" = true ] && [ "$wal_count" -gt 0 ] || {
    echo "Signed WAL chain does not reach TARGET_UTC." >&2
    exit 1
}

# Recovery uses only disposable paths and an isolated Docker network. Trust auth
# is deliberately added only to this disposable copy; production is untouched.
printf '%s\n' "restore_command = 'cp /wal/%f %p'" \
    "recovery_target_time = '${RECOVERY_TARGET_TIME}'" \
    "recovery_target_timeline = '${base_timeline}'" \
    "recovery_target_action = 'promote'" >> "${DATA_DIR}/postgresql.auto.conf"
touch "${DATA_DIR}/recovery.signal"
[ -f "${DATA_DIR}/pg_hba.conf" ] && [ ! -L "${DATA_DIR}/pg_hba.conf" ] || {
    echo "Recovered pg_hba.conf is unavailable or unsafe." >&2
    exit 1
}
HBA_TEMP=$(mktemp "${DATA_DIR}/.pg_hba.conf.XXXXXX")
printf '%s\n' 'host all all all trust' > "$HBA_TEMP"
cat "${DATA_DIR}/pg_hba.conf" >> "$HBA_TEMP"
chmod 600 "$HBA_TEMP"
mv -f -- "$HBA_TEMP" "${DATA_DIR}/pg_hba.conf"
docker run --rm --user 0 -v "${DATA_DIR}:/data" -v "${WAL_DIR}:/wal" \
    "$PITR_POSTGRES_IMAGE" sh -c 'chown -R postgres:postgres /data /wal && chmod 700 /data' >/dev/null
docker network create "$NETWORK_NAME" >/dev/null
DOCKER_STARTED=true
docker run -d --name "$DB_CONTAINER" --network "$NETWORK_NAME" --network-alias db \
    -v "${DATA_DIR}:/var/lib/postgresql/data" -v "${WAL_DIR}:/wal:ro" \
    "$PITR_POSTGRES_IMAGE" >/dev/null

ready=false
for _attempt in $(seq 1 120); do
    if docker exec "$DB_CONTAINER" pg_isready -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" >/dev/null 2>&1 \
        && [ "$(docker exec "$DB_CONTAINER" psql -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" -Atqc 'SELECT pg_is_in_recovery();' 2>/dev/null)" = f ]; then
        ready=true
        break
    fi
    sleep 2
done
[ "$ready" = true ] || { docker logs --tail 50 "$DB_CONTAINER" >&2; echo "PITR database did not promote." >&2; exit 1; }

verification_json=$(docker exec "$DB_CONTAINER" psql \
    -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" -Atqc \
    "SELECT json_build_object(
      'postgres_major', (current_setting('server_version_num')::int / 10000),
      'migrations', (SELECT count(*) FROM \"_prisma_migrations\" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL),
      'extensions', (SELECT count(*) FROM pg_extension WHERE extname = 'vector'),
      'companies', (SELECT count(*) FROM companies),
      'users', (SELECT count(*) FROM users),
      'facilities', (SELECT count(*) FROM facilities),
      'work_orders', (SELECT count(*) FROM work_orders),
      'vector_dimensions', vector_dims(array_fill(0::real, ARRAY[1536])::vector),
      'vector_probe', ((array_fill(1::real, ARRAY[1536])::vector <=> array_fill(1::real, ARRAY[1536])::vector) = 0)
    );")
echo "$verification_json" | jq -e '
  .postgres_major == 16
  and (.migrations | type == "number" and . > 0)
  and .extensions == 1
  and (.companies | type == "number" and . >= 0)
  and (.users | type == "number" and . >= 0)
  and (.facilities | type == "number" and . >= 0)
  and (.work_orders | type == "number" and . >= 0)
  and .vector_dimensions == 1536
  and .vector_probe == true
' >/dev/null || {
    printf 'PITR verification aggregates: %s\n' "$(jq -c . <<< "$verification_json")" >&2
    echo "PITR data/migration/vector verification failed." >&2
    exit 1
}

write_pitr_app_env \
    "$APP_ENV_FILE" "${POSTGRES_USER:-postgres}" "${POSTGRES_DB:-neryth}"
docker run -d --name "$APP_CONTAINER" --network "$NETWORK_NAME" --network-alias pitr-app \
    --env-file "$APP_ENV_FILE" "$PITR_APP_IMAGE" node dist/index.js >/dev/null
app_ready=false
for _attempt in $(seq 1 60); do
    if docker exec "$APP_CONTAINER" node -e \
        "const c=new AbortController();setTimeout(()=>c.abort(),5000);fetch('http://127.0.0.1:3001/api/health/ready',{signal:c.signal}).then(async r=>{const b=await r.json();process.exit(r.ok&&(b.status==='ready'||b.status==='ok')?0:1)}).catch(()=>process.exit(1))" \
        >/dev/null 2>&1; then
        app_ready=true
        break
    fi
    sleep 2
done
[ "$app_ready" = true ] || { docker logs --tail 50 "$APP_CONTAINER" >&2; echo "Recovered application smoke failed." >&2; exit 1; }

end_epoch=$(date -u +%s)
duration_seconds=$((end_epoch - START_EPOCH))
[ "$duration_seconds" -lt "$PITR_RTO_MAX_SECONDS" ] || {
    echo "PITR drill exceeded the configured RTO (${duration_seconds}s)." >&2
    exit 1
}

evidence_json=$(jq -cn \
    --arg set_id "$SET_ID" --arg target_utc "$TARGET_UTC" \
    --arg wal_layout "$WAL_LAYOUT" --arg system_identifier "$base_system_identifier" \
    --arg end_wal "$END_WAL" --arg last_wal "$last_wal" --arg completed_at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --argjson duration "$duration_seconds" --argjson wal_count "$wal_count" \
    --argjson rto_limit "$PITR_RTO_MAX_SECONDS" \
    --argjson checks "$verification_json" \
    '{version:2,kind:"pitr-drill",status:"passed",set_id:$set_id,target_utc:$target_utc,
      wal_layout:$wal_layout,cluster:{system_identifier:$system_identifier},end_wal:$end_wal,
      last_wal:$last_wal,wal_segments:$wal_count,duration_seconds:$duration,
      rto_limit_seconds:$rto_limit,checks:$checks,application_smoke:"passed",completed_at:$completed_at}')
if [ -n "$EVIDENCE_PATH" ]; then
    evidence_temp=$(mktemp "${evidence_parent}/.pitr-evidence.XXXXXX")
    printf '%s\n' "$evidence_json" > "$evidence_temp"
    chmod 600 "$evidence_temp"
    mv -n -- "$evidence_temp" "$EVIDENCE_PATH"
fi
printf '%s\n' "$evidence_json"
