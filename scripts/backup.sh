#!/bin/bash
# backup.sh — Database + uploads backup script
# Usage: ./scripts/backup.sh
# Recommended: Add to crontab: 0 3 * * * /path/to/scripts/backup.sh

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
BACKUP_DIR="${PROJECT_DIR}/backups"
DATE=$(date +%Y%m%d_%H%M%S)

# Load env vars
if [ -f "${PROJECT_DIR}/.env" ]; then
    source "${PROJECT_DIR}/.env"
fi

POSTGRES_USER="${POSTGRES_USER:-postgres}"
POSTGRES_DB="${POSTGRES_DB:-neryth}"
RETAIN_DAYS="${BACKUP_RETAIN_DAYS:-30}"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
DB_BACKUP="${BACKUP_DIR}/db_${DATE}.dump"
UPLOADS_BACKUP="${BACKUP_DIR}/uploads_${DATE}.tar.gz"
DB_TEMP="${BACKUP_DIR}/.db_${DATE}_$$.dump.tmp"
UPLOADS_TEMP="${BACKUP_DIR}/.uploads_${DATE}_$$.tar.gz.tmp"
GPG_DB_TEMP="${BACKUP_DIR}/.db_${DATE}_$$.dump.gpg.tmp"
GPG_UPLOADS_TEMP="${BACKUP_DIR}/.uploads_${DATE}_$$.tar.gz.gpg.tmp"

if [[ ! "$RETAIN_DAYS" =~ ^[1-9][0-9]*$ ]]; then
    echo "❌ BACKUP_RETAIN_DAYS must be a positive integer."
    exit 2
fi

cleanup_partial_backups() {
    rm -f "$DB_TEMP" "$UPLOADS_TEMP" "$GPG_DB_TEMP" "$GPG_UPLOADS_TEMP"
}

echo "📦 Starting backup — ${DATE}"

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
mv "$DB_TEMP" "$DB_BACKUP"

echo "✅ Database backup: db_${DATE}.dump ($(du -h "$DB_BACKUP" | cut -f1))"

# Uploads backup
echo "📁 Backing up uploads..."
docker compose -f "${COMPOSE_FILE}" exec -T backend \
    tar czf - /app/uploads 2>/dev/null \
    > "$UPLOADS_TEMP"

if [ ! -s "$UPLOADS_TEMP" ] || ! tar -tzf "$UPLOADS_TEMP" >/dev/null; then
    echo "❌ Uploads backup is empty or invalid."
    exit 1
fi
mv "$UPLOADS_TEMP" "$UPLOADS_BACKUP"

echo "✅ Uploads backup: uploads_${DATE}.tar.gz ($(du -h "$UPLOADS_BACKUP" | cut -f1))"

# Clean up old backups
echo "🧹 Cleaning backups older than ${RETAIN_DAYS} days..."
find "${BACKUP_DIR}" \( -name "db_*.dump" -o -name "db_*.dump.gpg" \) -mtime "+${RETAIN_DAYS}" -delete
find "${BACKUP_DIR}" \( -name "uploads_*.tar.gz" -o -name "uploads_*.tar.gz.gpg" \) -mtime "+${RETAIN_DAYS}" -delete

echo "✅ Local backup verified!"
echo "   Location: ${BACKUP_DIR}"
echo "   Files: db_${DATE}.dump, uploads_${DATE}.tar.gz"

# ════════════════════════════════════════════════════════
# A-11: Off-site backup (Backblaze B2 via rclone)
# ════════════════════════════════════════════════════════
# Opt-in: B2_BUCKET + rclone config yapılandırılmışsa çalışır.
# rclone config name: "b2-backup" olmalı (~/.config/rclone/rclone.conf)
# Install: curl https://rclone.org/install.sh | sudo bash

if [ -n "${B2_BUCKET:-}" ] && command -v rclone &> /dev/null; then
    echo "☁️  Uploading to Backblaze B2..."

    if [ -n "${B2_REMOTE_RETAIN_DAYS:-}" ] && [[ ! "$B2_REMOTE_RETAIN_DAYS" =~ ^[1-9][0-9]*$ ]]; then
        echo "❌ B2_REMOTE_RETAIN_DAYS must be a positive integer."
        exit 2
    fi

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
else
    if [ -n "${B2_BUCKET:-}" ]; then
        echo "❌ B2_BUCKET is set but rclone is not installed."
        echo "    Install: curl https://rclone.org/install.sh | sudo bash"
        exit 1
    else
        echo "ℹ️  B2_BUCKET not set — off-site upload skipped (local-only backup)."
    fi
fi

echo "✅ Backup workflow complete!"
