#!/bin/bash
# restore.sh — Restore database + uploads from backup
# Usage: ./scripts/restore.sh db_20250101_030000.dump [uploads_20250101_030000.tar.gz]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
BACKUP_DIR="${PROJECT_DIR}/backups"

if [ -f "${PROJECT_DIR}/.env" ]; then
    source "${PROJECT_DIR}/.env"
fi

POSTGRES_USER="${POSTGRES_USER:-postgres}"
POSTGRES_DB="${POSTGRES_DB:-facility_maintenance}"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"

DB_BACKUP="${1:-}"
UPLOADS_BACKUP="${2:-}"

if [ -z "$DB_BACKUP" ]; then
    echo "Usage: $0 <db_backup.dump> [uploads_backup.tar.gz]"
    echo ""
    echo "Available backups:"
    ls -la "${BACKUP_DIR}"/*.dump 2>/dev/null || echo "  (none)"
    exit 1
fi

DB_FILE="${BACKUP_DIR}/${DB_BACKUP}"
if [ ! -f "$DB_FILE" ]; then
    echo "❌ Backup file not found: ${DB_FILE}"
    exit 1
fi

echo "⚠️  WARNING: This will overwrite the current database!"
echo "   Backup: ${DB_BACKUP}"
read -p "   Continue? (y/N): " confirm
if [ "$confirm" != "y" ] && [ "$confirm" != "Y" ]; then
    echo "Cancelled."
    exit 0
fi

echo "🗄️  Restoring database..."
docker compose -f "${COMPOSE_FILE}" exec -T db \
    pg_restore -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" --clean --if-exists \
    < "${DB_FILE}"

echo "✅ Database restored from ${DB_BACKUP}"

if [ -n "$UPLOADS_BACKUP" ]; then
    UPLOADS_FILE="${BACKUP_DIR}/${UPLOADS_BACKUP}"
    if [ -f "$UPLOADS_FILE" ]; then
        echo "📁 Restoring uploads..."
        docker compose -f "${COMPOSE_FILE}" exec -T backend \
            tar xzf - -C / < "${UPLOADS_FILE}"
        echo "✅ Uploads restored from ${UPLOADS_BACKUP}"
    else
        echo "⚠️  Uploads backup not found: ${UPLOADS_FILE}"
    fi
fi

echo "🔄 Restarting backend..."
docker compose -f "${COMPOSE_FILE}" restart backend

echo "✅ Restore complete!"
