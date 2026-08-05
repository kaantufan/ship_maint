#!/bin/bash
# backup.sh — Database + uploads backup script
# Usage: ./scripts/backup.sh [--verify-provider]
# Recommended: Add to crontab: 0 3 * * * /path/to/scripts/backup.sh

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
source "${SCRIPT_DIR}/lib/backup-retention.sh"
source "${SCRIPT_DIR}/lib/b2-lifecycle.sh"
source "${SCRIPT_DIR}/lib/backup-manifest.sh"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
BACKUP_DIR="${PROJECT_DIR}/backups"
DATE=$(date +%Y%m%d_%H%M%S)
MODE=backup

if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "${1:-}" != --verify-provider ]; }; then
    echo "Usage: $0 [--verify-provider]" >&2
    exit 2
fi
if [ "${1:-}" = --verify-provider ]; then
    MODE=verify-provider
fi

# Load env vars
if [ -f "${PROJECT_DIR}/.env" ]; then
    source "${PROJECT_DIR}/.env"
fi

POSTGRES_USER="${POSTGRES_USER:-postgres}"
POSTGRES_DB="${POSTGRES_DB:-neryth}"
BACKUP_KIND="${BACKUP_KIND:-scheduled}"
case "$BACKUP_KIND" in
    scheduled|predeploy) ;;
    *) echo "❌ BACKUP_KIND must be scheduled or predeploy."; exit 2 ;;
esac
RETAIN_DAYS="${BACKUP_RETAIN_DAYS:-30}"
BACKUP_SCHEDULED_MAX_SETS="${BACKUP_SCHEDULED_MAX_SETS:-7}"
BACKUP_PREDEPLOY_MAX_SETS="${BACKUP_PREDEPLOY_MAX_SETS:-3}"
BACKUP_LEGACY_MAX_SETS="${BACKUP_LEGACY_MAX_SETS:-3}"
BACKUP_LOCAL_ENCRYPTION_REQUIRED="${BACKUP_LOCAL_ENCRYPTION_REQUIRED:-true}"
BACKUP_SIGNED_MANIFEST_REQUIRED="${BACKUP_SIGNED_MANIFEST_REQUIRED:-true}"
B2_REMOTE_NAME="${B2_REMOTE_NAME:-b2-backup}"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
BACKUP_SET_ID="${BACKUP_KIND}_${DATE}"
DB_BACKUP="${BACKUP_DIR}/db_${BACKUP_SET_ID}.dump"
UPLOADS_BACKUP="${BACKUP_DIR}/uploads_${BACKUP_SET_ID}.tar.gz"
DB_GPG_BACKUP="${DB_BACKUP}.gpg"
UPLOADS_GPG_BACKUP="${UPLOADS_BACKUP}.gpg"
MANIFEST_BACKUP="${BACKUP_DIR}/backup_${BACKUP_SET_ID}.manifest.json"
MANIFEST_SIGNATURE_BACKUP="${MANIFEST_BACKUP}.asc"
DB_TEMP="${BACKUP_DIR}/.db_${BACKUP_SET_ID}_$$.dump.tmp"
UPLOADS_TEMP="${BACKUP_DIR}/.uploads_${BACKUP_SET_ID}_$$.tar.gz.tmp"
GPG_DB_TEMP="${BACKUP_DIR}/.db_${BACKUP_SET_ID}_$$.dump.gpg.tmp"
GPG_UPLOADS_TEMP="${BACKUP_DIR}/.uploads_${BACKUP_SET_ID}_$$.tar.gz.gpg.tmp"
MANIFEST_TEMP="${BACKUP_DIR}/.backup_${BACKUP_SET_ID}_$$.manifest.json.tmp"
MANIFEST_SIGNATURE_TEMP="${BACKUP_DIR}/.backup_${BACKUP_SET_ID}_$$.manifest.json.asc.tmp"
RCLONE_CONTRACT_CONFIG="${BACKUP_DIR}/.rclone-contract.$$.conf"
LOCAL_SET_COMPLETE=false
BACKUP_MARKER_TEMP=""

if [ "${NODE_ENV:-}" = production ]; then
    if [ -z "${B2_BUCKET:-}" ]; then
        echo "❌ B2_BUCKET is required for production backups." >&2
        exit 1
    fi
    if [ -z "${S3_ACCESS_KEY_ID:-}" ]; then
        echo "❌ S3_ACCESS_KEY_ID is required to prove production backup credential isolation." >&2
        exit 1
    fi
fi

require_positive_integer BACKUP_RETAIN_DAYS "$RETAIN_DAYS"
require_positive_integer BACKUP_SCHEDULED_MAX_SETS "$BACKUP_SCHEDULED_MAX_SETS"
require_positive_integer BACKUP_PREDEPLOY_MAX_SETS "$BACKUP_PREDEPLOY_MAX_SETS"
require_positive_integer BACKUP_LEGACY_MAX_SETS "$BACKUP_LEGACY_MAX_SETS"
if [ "$BACKUP_LOCAL_ENCRYPTION_REQUIRED" != true ]; then
    echo "❌ BACKUP_LOCAL_ENCRYPTION_REQUIRED must remain true; plaintext backups are forbidden."
    exit 2
fi
if [ "$BACKUP_SIGNED_MANIFEST_REQUIRED" != true ]; then
    echo "❌ BACKUP_SIGNED_MANIFEST_REQUIRED must remain true; unsigned backups are forbidden."
    exit 2
fi
if ! command -v jq >/dev/null 2>&1; then
    echo "❌ jq is required for canonical backup state markers."
    exit 1
fi

if [ -n "${B2_BUCKET:-}" ]; then
    B2_REMOTE_RETAIN_DAYS="${B2_REMOTE_RETAIN_DAYS:-90}"
    require_positive_integer B2_REMOTE_RETAIN_DAYS "$B2_REMOTE_RETAIN_DAYS"
    B2_HIDDEN_VERSION_GRACE_DAYS="${B2_HIDDEN_VERSION_GRACE_DAYS:-30}"
    require_positive_integer B2_HIDDEN_VERSION_GRACE_DAYS "$B2_HIDDEN_VERSION_GRACE_DAYS"
    if [ "$B2_HIDDEN_VERSION_GRACE_DAYS" -lt 7 ]; then
        echo "❌ B2_HIDDEN_VERSION_GRACE_DAYS must be at least 7."
        exit 2
    fi
fi

if [ "$MODE" = verify-provider ]; then
    if [ -z "${B2_BUCKET:-}" ] || [ -z "${S3_ACCESS_KEY_ID:-}" ]; then
        echo "❌ --verify-provider requires B2_BUCKET and S3_ACCESS_KEY_ID." >&2
        exit 1
    fi
    verify_b2_backup_provider_contract \
        "$B2_REMOTE_NAME" "$B2_BUCKET" \
        "$B2_REMOTE_RETAIN_DAYS" "$B2_HIDDEN_VERSION_GRACE_DAYS" \
        "$S3_ACCESS_KEY_ID"
    echo "✅ Read-only B2 backup provider contract verified."
    exit 0
fi

cleanup_partial_backups() {
    rm -f -- "$DB_TEMP" "$UPLOADS_TEMP" "$GPG_DB_TEMP" "$GPG_UPLOADS_TEMP" \
        "$MANIFEST_TEMP" "$MANIFEST_SIGNATURE_TEMP" "$RCLONE_CONTRACT_CONFIG"
    if [ -n "$BACKUP_MARKER_TEMP" ]; then rm -f -- "$BACKUP_MARKER_TEMP"; fi
    if [ "$LOCAL_SET_COMPLETE" != true ]; then
        rm -f -- "$DB_BACKUP" "$UPLOADS_BACKUP" "$DB_GPG_BACKUP" "$UPLOADS_GPG_BACKUP" \
            "$MANIFEST_BACKUP" "$MANIFEST_SIGNATURE_BACKUP"
    fi
}

echo "📦 Starting ${BACKUP_KIND} backup — ${DATE}"

# Create backup directory
mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"
# Older versions created archives with the host's permissive default umask.
# Repair those files before creating or uploading another backup.
find "${BACKUP_DIR}" -maxdepth 1 -type f -exec chmod 600 {} +

if ! command -v flock >/dev/null 2>&1; then
    echo "❌ flock is required for concurrency-safe backups."
    exit 1
fi
exec 8>"${BACKUP_DIR}/.backup.lock"
if ! flock -n 8; then
    echo "❌ Another Neryth backup is already running."
    exit 1
fi
trap cleanup_partial_backups EXIT

# Validate every cryptographic dependency before creating plaintext material.
if ! command -v gpg >/dev/null 2>&1; then
    echo "❌ Encrypted local backup requires gpg."
    exit 1
fi
if [[ ! "${BACKUP_GPG_RECIPIENT:-}" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]]; then
    echo "❌ BACKUP_GPG_RECIPIENT must be a pinned full GPG fingerprint."
    exit 1
fi
if ! BACKUP_ENCRYPTION_KEY_INFO=$(resolve_backup_encryption_recipient \
    "$BACKUP_GPG_RECIPIENT" "${BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT:-}"); then
    echo "❌ BACKUP_GPG_RECIPIENT does not resolve to one pinned usable encryption subkey."
    exit 1
fi
IFS=$'\t' read -r BACKUP_ENCRYPTION_PRIMARY_FINGERPRINT BACKUP_ENCRYPTION_RECIPIENT_FINGERPRINT \
    <<< "$BACKUP_ENCRYPTION_KEY_INFO"
unset BACKUP_ENCRYPTION_KEY_INFO
if [[ ! "${BACKUP_SIGNING_FINGERPRINT:-}" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]]; then
    echo "❌ BACKUP_SIGNING_FINGERPRINT must be a pinned full GPG fingerprint."
    exit 1
fi
if ! gpg --batch --list-secret-keys "$BACKUP_SIGNING_FINGERPRINT" >/dev/null 2>&1; then
    echo "❌ BACKUP_SIGNING_FINGERPRINT does not resolve to an installed signing key."
    exit 1
fi

# Database backup
echo "🗄️  Backing up database..."
docker compose -f "${COMPOSE_FILE}" exec -T db \
    pg_dump -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" --format=custom \
    > "$DB_TEMP"

if [ ! -s "$DB_TEMP" ]; then
    echo "❌ Database backup is empty."
    exit 1
fi

# Verify that PostgreSQL can parse the custom-format archive before accepting it.
docker compose -f "${COMPOSE_FILE}" exec -T db pg_restore --list \
    < "$DB_TEMP" >/dev/null

# Uploads backup
echo "📁 Backing up uploads..."
docker compose -f "${COMPOSE_FILE}" run --rm --no-deps --entrypoint /bin/sh backend \
    -ec 'tar czf - /app/uploads 2>/dev/null' \
    > "$UPLOADS_TEMP"

if [ ! -s "$UPLOADS_TEMP" ] || ! tar -tzf "$UPLOADS_TEMP" >/dev/null; then
    echo "❌ Uploads backup is empty or invalid."
    exit 1
fi

echo "🔐 Encrypting the verified local recovery set..."
gpg --batch --yes --trust-model always --encrypt -r "${BACKUP_ENCRYPTION_RECIPIENT_FINGERPRINT}!" \
    -o "$GPG_DB_TEMP" "$DB_TEMP"
gpg --batch --yes --trust-model always --encrypt -r "${BACKUP_ENCRYPTION_RECIPIENT_FINGERPRINT}!" \
    -o "$GPG_UPLOADS_TEMP" "$UPLOADS_TEMP"
if [ ! -s "$GPG_DB_TEMP" ] || [ ! -s "$GPG_UPLOADS_TEMP" ]; then
    echo "❌ GPG produced an empty encrypted backup artifact."
    exit 1
fi
create_backup_manifest \
    "$BACKUP_SET_ID" "$GPG_DB_TEMP" "$GPG_UPLOADS_TEMP" "$MANIFEST_TEMP"
sign_backup_manifest \
    "$MANIFEST_TEMP" "$MANIFEST_SIGNATURE_TEMP" "$BACKUP_SIGNING_FINGERPRINT"

mv "$GPG_DB_TEMP" "$DB_GPG_BACKUP"
mv "$GPG_UPLOADS_TEMP" "$UPLOADS_GPG_BACKUP"
mv "$MANIFEST_TEMP" "$MANIFEST_BACKUP"
mv "$MANIFEST_SIGNATURE_TEMP" "$MANIFEST_SIGNATURE_BACKUP"
rm -f -- "$DB_TEMP" "$UPLOADS_TEMP"
LOCAL_DB_ARTIFACT="$DB_GPG_BACKUP"
LOCAL_UPLOADS_ARTIFACT="$UPLOADS_GPG_BACKUP"
LOCAL_SET_COMPLETE=true

echo "✅ Database backup: ${LOCAL_DB_ARTIFACT##*/} ($(du -h "$LOCAL_DB_ARTIFACT" | cut -f1))"
echo "✅ Uploads backup: ${LOCAL_UPLOADS_ARTIFACT##*/} ($(du -h "$LOCAL_UPLOADS_ARTIFACT" | cut -f1))"
echo "✅ Local backup verified and committed owner-only."

# Apply local bounds before any provider call. A Backblaze outage, quota cap,
# or policy drift must never turn daily local recovery points into unbounded
# disk growth.
echo "🧹 Applying local backup retention..."
prune_local_backup_sets \
    "$BACKUP_DIR" "$RETAIN_DAYS" \
    "$BACKUP_SCHEDULED_MAX_SETS" \
    "$BACKUP_PREDEPLOY_MAX_SETS" \
    "$BACKUP_LEGACY_MAX_SETS"

# Off-site storage is append-only from this host. Provider lifecycle performs
# age-based hiding/deletion, and Object Lock protects the current recovery
# window. This script contains no remote delete, purge, or cleanup operation.
if [ -n "${B2_BUCKET:-}" ]; then
    if ! command -v rclone >/dev/null 2>&1; then
        echo "❌ B2_BUCKET is set but rclone is not installed."
        exit 1
    fi
    pin_b2_rclone_contract "$B2_REMOTE_NAME" "$RCLONE_CONTRACT_CONFIG"
    if ! verify_b2_immutable_backup_policy \
        "$B2_REMOTE_NAME" "$B2_BUCKET" \
        "$B2_REMOTE_RETAIN_DAYS" "$B2_HIDDEN_VERSION_GRACE_DAYS" \
        "$RCLONE_CONTRACT_CONFIG" "${S3_ACCESS_KEY_ID:-}"; then
        echo "❌ Off-site upload refused: immutable provider policy is not verified."
        exit 1
    fi

    echo "☁️  Uploading signed encrypted set to immutable Backblaze storage..."
    command rclone --config "$RCLONE_CONTRACT_CONFIG" copyto "$DB_GPG_BACKUP" \
        "${B2_REMOTE_NAME}:${B2_BUCKET}/db/${DB_GPG_BACKUP##*/}" --progress
    command rclone --config "$RCLONE_CONTRACT_CONFIG" copyto "$UPLOADS_GPG_BACKUP" \
        "${B2_REMOTE_NAME}:${B2_BUCKET}/uploads/${UPLOADS_GPG_BACKUP##*/}" --progress
    command rclone --config "$RCLONE_CONTRACT_CONFIG" copyto "$MANIFEST_BACKUP" \
        "${B2_REMOTE_NAME}:${B2_BUCKET}/manifests/${MANIFEST_BACKUP##*/}" --progress
    # The detached signature is the final commit marker for a complete set.
    command rclone --config "$RCLONE_CONTRACT_CONFIG" copyto "$MANIFEST_SIGNATURE_BACKUP" \
        "${B2_REMOTE_NAME}:${B2_BUCKET}/manifests/${MANIFEST_SIGNATURE_BACKUP##*/}" --progress
    echo "✅ Signed encrypted off-site set committed."
else
    echo "ℹ️  B2_BUCKET not set — off-site upload skipped (local-only backup)."
fi

# Publish freshness only after the local set and any configured off-site commit
# marker have completed. The marker contains provenance, never credentials.
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
if [ -L "$STATE_DIR" ]; then
    echo "❌ Backup state directory must not be a symlink."
    exit 1
fi
mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"
BACKUP_MARKER_TEMP=$(mktemp "${STATE_DIR}/.last-backup.XXXXXX")
BACKUP_COMPLETED_EPOCH=$(date -u +%s)
BACKUP_COMPLETED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
BACKUP_MANIFEST_HASH=$(_backup_manifest_sha256 "$MANIFEST_BACKUP")
jq -cn \
    --arg setId "$BACKUP_SET_ID" \
    --arg kind "$BACKUP_KIND" \
    --arg completedAt "$BACKUP_COMPLETED_AT" \
    --arg manifestSha256 "$BACKUP_MANIFEST_HASH" \
    --argjson completedEpoch "$BACKUP_COMPLETED_EPOCH" \
    --argjson offsite "$([ -n "${B2_BUCKET:-}" ] && echo true || echo false)" \
    '{version:1,set_id:$setId,kind:$kind,completed_at:$completedAt,completed_epoch:$completedEpoch,offsite_committed:$offsite,manifest_sha256:$manifestSha256}' \
    > "$BACKUP_MARKER_TEMP"
chmod 600 "$BACKUP_MARKER_TEMP"
mv -f -- "$BACKUP_MARKER_TEMP" "${STATE_DIR}/last-backup.json"
BACKUP_MARKER_TEMP=""

echo "✅ Backup workflow complete!"
