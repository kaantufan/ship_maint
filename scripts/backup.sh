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
POSTGRES_DB="${POSTGRES_DB:-facility_maintenance}"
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
