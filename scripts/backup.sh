#!/bin/bash
# backup.sh — Database + uploads backup script
# Usage: ./scripts/backup.sh
# Recommended: Add to crontab: 0 3 * * * /path/to/scripts/backup.sh

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
source "${SCRIPT_DIR}/lib/backup-retention.sh"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
BACKUP_DIR="${PROJECT_DIR}/backups"
DATE=$(date +%Y%m%d_%H%M%S)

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
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
BACKUP_SET_ID="${BACKUP_KIND}_${DATE}"
DB_BACKUP="${BACKUP_DIR}/db_${BACKUP_SET_ID}.dump"
UPLOADS_BACKUP="${BACKUP_DIR}/uploads_${BACKUP_SET_ID}.tar.gz"
DB_TEMP="${BACKUP_DIR}/.db_${BACKUP_SET_ID}_$$.dump.tmp"
UPLOADS_TEMP="${BACKUP_DIR}/.uploads_${BACKUP_SET_ID}_$$.tar.gz.tmp"
GPG_DB_TEMP="${BACKUP_DIR}/.db_${BACKUP_SET_ID}_$$.dump.gpg.tmp"
GPG_UPLOADS_TEMP="${BACKUP_DIR}/.uploads_${BACKUP_SET_ID}_$$.tar.gz.gpg.tmp"
LOCAL_SET_COMPLETE=false

require_positive_integer BACKUP_RETAIN_DAYS "$RETAIN_DAYS"
require_positive_integer BACKUP_SCHEDULED_MAX_SETS "$BACKUP_SCHEDULED_MAX_SETS"
require_positive_integer BACKUP_PREDEPLOY_MAX_SETS "$BACKUP_PREDEPLOY_MAX_SETS"
require_positive_integer BACKUP_LEGACY_MAX_SETS "$BACKUP_LEGACY_MAX_SETS"
if [ -n "${B2_REMOTE_RETAIN_DAYS:-}" ]; then
    require_positive_integer B2_REMOTE_RETAIN_DAYS "$B2_REMOTE_RETAIN_DAYS"
fi

cleanup_partial_backups() {
    rm -f -- "$DB_TEMP" "$UPLOADS_TEMP" "$GPG_DB_TEMP" "$GPG_UPLOADS_TEMP"
    if [ "$LOCAL_SET_COMPLETE" != true ]; then
        rm -f -- "$DB_BACKUP" "$UPLOADS_BACKUP" "${DB_BACKUP}.gpg" "${UPLOADS_BACKUP}.gpg"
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
docker compose -f "${COMPOSE_FILE}" exec -T backend \
    tar czf - /app/uploads 2>/dev/null \
    > "$UPLOADS_TEMP"

if [ ! -s "$UPLOADS_TEMP" ] || ! tar -tzf "$UPLOADS_TEMP" >/dev/null; then
    echo "❌ Uploads backup is empty or invalid."
    exit 1
fi
mv "$DB_TEMP" "$DB_BACKUP"
mv "$UPLOADS_TEMP" "$UPLOADS_BACKUP"
LOCAL_SET_COMPLETE=true

echo "✅ Database backup: db_${BACKUP_SET_ID}.dump ($(du -h "$DB_BACKUP" | cut -f1))"
echo "✅ Uploads backup: uploads_${BACKUP_SET_ID}.tar.gz ($(du -h "$UPLOADS_BACKUP" | cut -f1))"

echo "✅ Local backup verified!"
echo "   Location: ${BACKUP_DIR}"
echo "   Files: db_${BACKUP_SET_ID}.dump, uploads_${BACKUP_SET_ID}.tar.gz"

# ════════════════════════════════════════════════════════
# A-11: Off-site backup (Backblaze B2 via rclone)
# ════════════════════════════════════════════════════════
# Opt-in: B2_BUCKET + rclone config yapılandırılmışsa çalışır.
# rclone config name: "b2-backup" olmalı (~/.config/rclone/rclone.conf)
# Install: curl https://rclone.org/install.sh | sudo bash

if [ -n "${B2_BUCKET:-}" ] && command -v rclone &> /dev/null; then
    echo "☁️  Uploading to Backblaze B2..."

    UPLOAD_DB="$DB_BACKUP"
    UPLOAD_UPLOADS="$UPLOADS_BACKUP"

    # Optional: GPG encryption before upload. If a recipient is configured,
    # encryption must fail closed rather than silently uploading plaintext.
    if [ -n "${BACKUP_GPG_RECIPIENT:-}" ]; then
        if ! command -v gpg >/dev/null 2>&1; then
            echo "❌ BACKUP_GPG_RECIPIENT is set but gpg is unavailable."
            exit 1
        fi

        echo "🔐 Encrypting backups for off-site upload..."
        gpg --batch --yes --trust-model always --encrypt -r "${BACKUP_GPG_RECIPIENT}" \
            -o "$GPG_DB_TEMP" "${UPLOAD_DB}"
        gpg --batch --yes --trust-model always --encrypt -r "${BACKUP_GPG_RECIPIENT}" \
            -o "$GPG_UPLOADS_TEMP" "${UPLOAD_UPLOADS}"
        mv "$GPG_DB_TEMP" "${UPLOAD_DB}.gpg"
        mv "$GPG_UPLOADS_TEMP" "${UPLOAD_UPLOADS}.gpg"
        UPLOAD_DB="${UPLOAD_DB}.gpg"
        UPLOAD_UPLOADS="${UPLOAD_UPLOADS}.gpg"
    else
        echo "⚠️  BACKUP_GPG_RECIPIENT is unset; off-site archives are not application-layer encrypted."
    fi

    # Upload to B2 (rclone remote name: b2-backup)
    rclone copy "${UPLOAD_DB}" "b2-backup:${B2_BUCKET}/db/" --progress --transfers 4
    rclone copy "${UPLOAD_UPLOADS}" "b2-backup:${B2_BUCKET}/uploads/" --progress --transfers 4

    echo "✅ Off-site backup complete: b2://${B2_BUCKET}/"
    echo "   DB:      ${UPLOAD_DB##*/}"
    echo "   Uploads: ${UPLOAD_UPLOADS##*/}"

    # Optional: remote retention (B2 lifecycle rule olarak da yapılabilir)
    if [ -n "${B2_REMOTE_RETAIN_DAYS:-}" ]; then
        echo "🧹 Pruning B2 files older than ${B2_REMOTE_RETAIN_DAYS} days..."
        rclone delete "b2-backup:${B2_BUCKET}/db/" \
            --min-age "${B2_REMOTE_RETAIN_DAYS}d" \
            --include 'db_*.dump' --include 'db_*.dump.gpg'
        rclone delete "b2-backup:${B2_BUCKET}/uploads/" \
            --min-age "${B2_REMOTE_RETAIN_DAYS}d" \
            --include 'uploads_*.tar.gz' --include 'uploads_*.tar.gz.gpg'
    fi

    # Keep encrypted copies when either upload or remote retention fails. With
    # set -e, this point is reached only after the complete off-site workflow.
    if [ "$UPLOAD_DB" != "$DB_BACKUP" ] && [ "$UPLOAD_UPLOADS" != "$UPLOADS_BACKUP" ]; then
        rm -f -- "$UPLOAD_DB" "$UPLOAD_UPLOADS"
    fi
else
    if [ -n "${B2_BUCKET:-}" ]; then
        echo "❌ B2_BUCKET is set but rclone is not installed."
        echo "    Install: curl https://rclone.org/install.sh | sudo bash"
        exit 1
    else
        echo "ℹ️  B2_BUCKET not set — off-site upload skipped (local-only backup)."
    fi
fi

echo "🧹 Applying local backup retention..."
prune_local_backup_sets \
    "$BACKUP_DIR" "$RETAIN_DAYS" \
    "$BACKUP_SCHEDULED_MAX_SETS" \
    "$BACKUP_PREDEPLOY_MAX_SETS" \
    "$BACKUP_LEGACY_MAX_SETS"

echo "✅ Backup workflow complete!"
