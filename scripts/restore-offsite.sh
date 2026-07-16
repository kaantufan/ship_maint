#!/bin/bash
# restore-offsite.sh — Backblaze B2'dan yedek indir ve restore et
# Usage: ./scripts/restore-offsite.sh SET_ID
# Example: ./scripts/restore-offsite.sh scheduled_20260716_030000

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

mkdir -p "${BACKUP_DIR}"

echo "📥 Downloading from Backblaze B2..."

# Encrypted (.gpg) vs plain dump algılama
if rclone lsf "b2-backup:${B2_BUCKET}/db/" | grep -Fxq "db_${SET_ID}.dump.gpg"; then
    rclone copy "b2-backup:${B2_BUCKET}/db/db_${SET_ID}.dump.gpg" "${BACKUP_DIR}/" --progress
    rclone copy "b2-backup:${B2_BUCKET}/uploads/uploads_${SET_ID}.tar.gz.gpg" "${BACKUP_DIR}/" --progress

    echo "🔓 Decrypting backups (requires GPG private key)..."
    gpg --yes --output "${BACKUP_DIR}/db_${SET_ID}.dump" \
        --decrypt "${BACKUP_DIR}/db_${SET_ID}.dump.gpg"
    gpg --yes --output "${BACKUP_DIR}/uploads_${SET_ID}.tar.gz" \
        --decrypt "${BACKUP_DIR}/uploads_${SET_ID}.tar.gz.gpg"
else
    rclone copy "b2-backup:${B2_BUCKET}/db/db_${SET_ID}.dump" "${BACKUP_DIR}/" --progress
    rclone copy "b2-backup:${B2_BUCKET}/uploads/uploads_${SET_ID}.tar.gz" "${BACKUP_DIR}/" --progress
fi

echo "✅ Downloaded:"
echo "   ${BACKUP_DIR}/db_${SET_ID}.dump"
echo "   ${BACKUP_DIR}/uploads_${SET_ID}.tar.gz"
echo ""
echo "➡️  To restore: ./scripts/restore.sh db_${SET_ID}.dump"
echo "   (destination: ${POSTGRES_DB:-neryth} DB, WARNING: overwrites current data)"
