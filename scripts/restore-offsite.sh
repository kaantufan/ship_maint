#!/bin/bash
# restore-offsite.sh — Backblaze B2'dan yedek indir ve restore et
# Usage: ./scripts/restore-offsite.sh SET_ID
# Example: ./scripts/restore-offsite.sh scheduled_20260716_030000

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
BACKUP_DIR="${PROJECT_DIR}/backups"

# Load .env
if [ -f "${PROJECT_DIR}/.env" ]; then
    set -a
    source "${PROJECT_DIR}/.env"
    set +a
fi

SET_ID="${1:-}"
if [ -z "$SET_ID" ]; then
    echo "Usage: $0 SET_ID"
    echo ""
    echo "Examples:"
    echo "  $0 scheduled_20260716_030000"
    echo "  $0 predeploy_20260716_120000"
    echo "Legacy timestamp-only IDs remain accepted: $0 20260423_030000"
    exit 1
fi

if [[ ! "$SET_ID" =~ ^(scheduled_|predeploy_)?[0-9]{8}_[0-9]{6}$ ]]; then
    echo "❌ SET_ID must be scheduled_YYYYMMDD_HHMMSS, predeploy_YYYYMMDD_HHMMSS, or legacy YYYYMMDD_HHMMSS."
    exit 2
fi

if [ -z "${B2_BUCKET:-}" ]; then
    echo "❌ B2_BUCKET not set in .env — cannot restore from off-site"
    exit 1
fi

if ! command -v rclone &> /dev/null; then
    echo "❌ rclone not installed. Install: curl https://rclone.org/install.sh | sudo bash"
    exit 1
fi
if ! command -v flock >/dev/null 2>&1; then
    echo "❌ flock is required for concurrency-safe off-site restores."
    exit 1
fi

if [ -L "${BACKUP_DIR}" ] || { [ -e "${BACKUP_DIR}" ] && [ ! -d "${BACKUP_DIR}" ]; }; then
    echo "❌ Backup path must be a real directory, not a symlink or non-directory."
    exit 1
fi
mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"
exec 8>"${BACKUP_DIR}/.restore.lock"
if ! flock -n 8; then
    echo "❌ Another off-site restore is already running."
    exit 1
fi

DB_OUTPUT="${BACKUP_DIR}/db_${SET_ID}.dump"
UPLOADS_OUTPUT="${BACKUP_DIR}/uploads_${SET_ID}.tar.gz"
DB_GPG_OUTPUT="${DB_OUTPUT}.gpg"
UPLOADS_GPG_OUTPUT="${UPLOADS_OUTPUT}.gpg"
DB_TEMP="${BACKUP_DIR}/.db_${SET_ID}_$$.dump.tmp"
UPLOADS_TEMP="${BACKUP_DIR}/.uploads_${SET_ID}_$$.tar.gz.tmp"
DB_GPG_TEMP="${DB_TEMP}.gpg"
UPLOADS_GPG_TEMP="${UPLOADS_TEMP}.gpg"
RESTORE_COMPLETE=false
DB_OUTPUT_CREATED=false
UPLOADS_OUTPUT_CREATED=false
DB_GPG_OUTPUT_CREATED=false
UPLOADS_GPG_OUTPUT_CREATED=false

cleanup_restore_partials() {
    rm -f -- "$DB_TEMP" "$UPLOADS_TEMP" "$DB_GPG_TEMP" "$UPLOADS_GPG_TEMP"
    if [ "$RESTORE_COMPLETE" != true ]; then
        if [ "$DB_OUTPUT_CREATED" = true ]; then rm -f -- "$DB_OUTPUT"; fi
        if [ "$UPLOADS_OUTPUT_CREATED" = true ]; then rm -f -- "$UPLOADS_OUTPUT"; fi
        if [ "$DB_GPG_OUTPUT_CREATED" = true ]; then rm -f -- "$DB_GPG_OUTPUT"; fi
        if [ "$UPLOADS_GPG_OUTPUT_CREATED" = true ]; then rm -f -- "$UPLOADS_GPG_OUTPUT"; fi
    fi
}
trap cleanup_restore_partials EXIT

for output_path in "$DB_OUTPUT" "$UPLOADS_OUTPUT" "$DB_GPG_OUTPUT" "$UPLOADS_GPG_OUTPUT"; do
    if [ -e "$output_path" ] || [ -L "$output_path" ]; then
        echo "❌ Refusing to overwrite existing restore artifact: ${output_path##*/}"
        exit 1
    fi
done

echo "📥 Downloading from Backblaze B2..."

# Encrypted (.gpg) vs explicitly authorized legacy plaintext restore.
REMOTE_DB_FILES=$(rclone lsf "b2-backup:${B2_BUCKET}/db/" --files-only)
REMOTE_UPLOADS_FILES=$(rclone lsf "b2-backup:${B2_BUCKET}/uploads/" --files-only)
DB_GPG_PRESENT=false
UPLOADS_GPG_PRESENT=false
grep -Fxq "db_${SET_ID}.dump.gpg" <<<"$REMOTE_DB_FILES" && DB_GPG_PRESENT=true
grep -Fxq "uploads_${SET_ID}.tar.gz.gpg" <<<"$REMOTE_UPLOADS_FILES" && UPLOADS_GPG_PRESENT=true

if [ "$DB_GPG_PRESENT" != "$UPLOADS_GPG_PRESENT" ]; then
    echo "❌ Off-site encrypted backup set is incomplete."
    exit 1
fi

if [ "$DB_GPG_PRESENT" = true ]; then
    if ! command -v gpg >/dev/null 2>&1; then
        echo "❌ gpg is required to restore encrypted off-site backups."
        exit 1
    fi
    rclone copyto "b2-backup:${B2_BUCKET}/db/db_${SET_ID}.dump.gpg" "$DB_GPG_TEMP" --progress
    rclone copyto "b2-backup:${B2_BUCKET}/uploads/uploads_${SET_ID}.tar.gz.gpg" "$UPLOADS_GPG_TEMP" --progress
    chmod 600 "$DB_GPG_TEMP" "$UPLOADS_GPG_TEMP"

    echo "🔓 Decrypting backups (requires GPG private key)..."
    gpg --batch --yes --output "$DB_TEMP" --decrypt "$DB_GPG_TEMP"
    gpg --batch --yes --output "$UPLOADS_TEMP" --decrypt "$UPLOADS_GPG_TEMP"
else
    if [ "${ALLOW_PLAINTEXT_OFFSITE_RESTORE:-false}" != true ]; then
        echo "❌ No encrypted set found; plaintext off-site restore requires ALLOW_PLAINTEXT_OFFSITE_RESTORE=true."
        exit 1
    fi
    DB_PLAIN_PRESENT=false
    UPLOADS_PLAIN_PRESENT=false
    grep -Fxq "db_${SET_ID}.dump" <<<"$REMOTE_DB_FILES" && DB_PLAIN_PRESENT=true
    grep -Fxq "uploads_${SET_ID}.tar.gz" <<<"$REMOTE_UPLOADS_FILES" && UPLOADS_PLAIN_PRESENT=true
    if [ "$DB_PLAIN_PRESENT" != true ] || [ "$UPLOADS_PLAIN_PRESENT" != true ]; then
        echo "❌ Off-site plaintext backup set is incomplete or missing."
        exit 1
    fi
    rclone copyto "b2-backup:${B2_BUCKET}/db/db_${SET_ID}.dump" "$DB_TEMP" --progress
    rclone copyto "b2-backup:${B2_BUCKET}/uploads/uploads_${SET_ID}.tar.gz" "$UPLOADS_TEMP" --progress
fi

chmod 600 "$DB_TEMP" "$UPLOADS_TEMP"
if command -v pg_restore >/dev/null 2>&1; then
    pg_restore --list "$DB_TEMP" >/dev/null
elif command -v docker >/dev/null 2>&1; then
    docker compose -f "${PROJECT_DIR}/docker-compose.prod.yml" exec -T db pg_restore --list < "$DB_TEMP" >/dev/null
else
    echo "❌ pg_restore or the production Docker stack is required to validate the database archive."
    exit 1
fi
tar -tzf "$UPLOADS_TEMP" >/dev/null

commit_restore_artifact() {
    local source_path="$1"
    local destination_path="$2"
    if ! mv -n -- "$source_path" "$destination_path" || [ -e "$source_path" ]; then
        echo "❌ Restore destination appeared concurrently: ${destination_path##*/}"
        return 1
    fi
}

if [ "$DB_GPG_PRESENT" = true ]; then
    commit_restore_artifact "$DB_GPG_TEMP" "$DB_GPG_OUTPUT"
    DB_GPG_OUTPUT_CREATED=true
    commit_restore_artifact "$UPLOADS_GPG_TEMP" "$UPLOADS_GPG_OUTPUT"
    UPLOADS_GPG_OUTPUT_CREATED=true
fi
commit_restore_artifact "$DB_TEMP" "$DB_OUTPUT"
DB_OUTPUT_CREATED=true
commit_restore_artifact "$UPLOADS_TEMP" "$UPLOADS_OUTPUT"
UPLOADS_OUTPUT_CREATED=true
RESTORE_COMPLETE=true

echo "✅ Downloaded:"
echo "   ${DB_OUTPUT}"
echo "   ${UPLOADS_OUTPUT}"
echo ""
echo "➡️  To restore: ./scripts/restore.sh db_${SET_ID}.dump"
echo "   (destination: ${POSTGRES_DB:-neryth} DB, WARNING: overwrites current data)"
