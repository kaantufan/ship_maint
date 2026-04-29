#!/bin/bash
# restore-offsite.sh — Backblaze B2'dan yedek indir ve restore et
# Usage: ./scripts/restore-offsite.sh YYYYMMDD_HHMMSS
# Example: ./scripts/restore-offsite.sh 20260423_030000

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
BACKUP_DIR="${PROJECT_DIR}/backups"

# Load .env
if [ -f "${PROJECT_DIR}/.env" ]; then
    set -a
    source "${PROJECT_DIR}/.env"
    set +a
fi

if [ -z "${B2_BUCKET:-}" ]; then
    echo "❌ B2_BUCKET not set in .env — cannot restore from off-site"
    exit 1
fi

if ! command -v rclone &> /dev/null; then
    echo "❌ rclone not installed. Install: curl https://rclone.org/install.sh | sudo bash"
    exit 1
fi

DATE="${1:-}"
if [ -z "$DATE" ]; then
    echo "Usage: $0 YYYYMMDD_HHMMSS"
    echo ""
    echo "Available backups on B2:"
    rclone ls "b2-backup:${B2_BUCKET}/db/" | head -20
    exit 1
fi

mkdir -p "${BACKUP_DIR}"

echo "📥 Downloading from Backblaze B2..."

# Encrypted (.gpg) vs plain dump algılama
if rclone lsf "b2-backup:${B2_BUCKET}/db/" | grep -q "db_${DATE}.dump.gpg"; then
    EXT=".gpg"
    rclone copy "b2-backup:${B2_BUCKET}/db/db_${DATE}.dump.gpg" "${BACKUP_DIR}/" --progress
    rclone copy "b2-backup:${B2_BUCKET}/uploads/uploads_${DATE}.tar.gz.gpg" "${BACKUP_DIR}/" --progress

    echo "🔓 Decrypting backups (requires GPG private key)..."
    gpg --yes --output "${BACKUP_DIR}/db_${DATE}.dump" \
        --decrypt "${BACKUP_DIR}/db_${DATE}.dump.gpg"
    gpg --yes --output "${BACKUP_DIR}/uploads_${DATE}.tar.gz" \
        --decrypt "${BACKUP_DIR}/uploads_${DATE}.tar.gz.gpg"
else
    EXT=""
    rclone copy "b2-backup:${B2_BUCKET}/db/db_${DATE}.dump" "${BACKUP_DIR}/" --progress
    rclone copy "b2-backup:${B2_BUCKET}/uploads/uploads_${DATE}.tar.gz" "${BACKUP_DIR}/" --progress
fi

echo "✅ Downloaded:"
echo "   ${BACKUP_DIR}/db_${DATE}.dump"
echo "   ${BACKUP_DIR}/uploads_${DATE}.tar.gz"
echo ""
echo "➡️  To restore: ./scripts/restore.sh db_${DATE}.dump"
echo "   (destination: ${POSTGRES_DB:-neryth} DB, WARNING: overwrites current data)"
