#!/bin/bash
# backup.sh — Database + uploads backup script
# Usage: ./scripts/backup.sh
# Recommended: Add to crontab: 0 3 * * * /path/to/scripts/backup.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
BACKUP_DIR="${PROJECT_DIR}/backups"
DATE=$(date +%Y%m%d_%H%M%S)
RETAIN_DAYS=30

# Load env vars
if [ -f "${PROJECT_DIR}/.env" ]; then
    source "${PROJECT_DIR}/.env"
fi

POSTGRES_USER="${POSTGRES_USER:-postgres}"
POSTGRES_DB="${POSTGRES_DB:-neryth}"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"

echo "📦 Starting backup — ${DATE}"

# Create backup directory
mkdir -p "${BACKUP_DIR}"

# Database backup
echo "🗄️  Backing up database..."
docker compose -f "${COMPOSE_FILE}" exec -T db \
    pg_dump -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" --format=custom \
    > "${BACKUP_DIR}/db_${DATE}.dump"

echo "✅ Database backup: db_${DATE}.dump ($(du -h "${BACKUP_DIR}/db_${DATE}.dump" | cut -f1))"

# Uploads backup
echo "📁 Backing up uploads..."
docker compose -f "${COMPOSE_FILE}" exec -T backend \
    tar czf - /app/uploads 2>/dev/null \
    > "${BACKUP_DIR}/uploads_${DATE}.tar.gz"

echo "✅ Uploads backup: uploads_${DATE}.tar.gz ($(du -h "${BACKUP_DIR}/uploads_${DATE}.tar.gz" | cut -f1))"

# Clean up old backups
echo "🧹 Cleaning backups older than ${RETAIN_DAYS} days..."
find "${BACKUP_DIR}" -name "*.dump" -mtime +${RETAIN_DAYS} -delete
find "${BACKUP_DIR}" -name "*.tar.gz" -mtime +${RETAIN_DAYS} -delete

echo "✅ Backup complete!"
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

    UPLOAD_DB="${BACKUP_DIR}/db_${DATE}.dump"
    UPLOAD_UPLOADS="${BACKUP_DIR}/uploads_${DATE}.tar.gz"

    # Optional: GPG encryption before upload
    if [ -n "${BACKUP_GPG_RECIPIENT:-}" ] && command -v gpg &> /dev/null; then
        echo "🔐 Encrypting backups (GPG recipient: ${BACKUP_GPG_RECIPIENT})..."
        gpg --yes --trust-model always --encrypt -r "${BACKUP_GPG_RECIPIENT}" \
            -o "${UPLOAD_DB}.gpg" "${UPLOAD_DB}"
        gpg --yes --trust-model always --encrypt -r "${BACKUP_GPG_RECIPIENT}" \
            -o "${UPLOAD_UPLOADS}.gpg" "${UPLOAD_UPLOADS}"
        UPLOAD_DB="${UPLOAD_DB}.gpg"
        UPLOAD_UPLOADS="${UPLOAD_UPLOADS}.gpg"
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
        rclone delete "b2-backup:${B2_BUCKET}/" --min-age "${B2_REMOTE_RETAIN_DAYS}d"
    fi
else
    if [ -n "${B2_BUCKET:-}" ]; then
        echo "⚠️  B2_BUCKET set but rclone not installed — skipping off-site upload."
        echo "    Install: curl https://rclone.org/install.sh | sudo bash"
    else
        echo "ℹ️  B2_BUCKET not set — off-site upload skipped (local-only backup)."
    fi
fi
