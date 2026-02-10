#!/bin/bash
# deploy.sh — Production deployment script for Hetzner CPX32
# Usage: ./scripts/deploy.sh [--fresh]
#   --fresh : Run migrations from scratch + seed

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"

cd "$PROJECT_DIR"

# Check .env exists
if [ ! -f ".env" ]; then
    echo "❌ .env file not found!"
    echo "   Copy .env.production.example to .env and configure it."
    exit 1
fi

source .env

echo "🚀 Deploying Facility Maintenance System"
echo "   Domain: ${APP_DOMAIN}"
echo ""

# Pull latest code (if git repo)
if [ -d ".git" ]; then
    echo "📥 Pulling latest code..."
    git pull origin main
fi

# Build images
echo "🔨 Building Docker images..."
docker compose -f "$COMPOSE_FILE" build --no-cache

# Stop existing containers
echo "🛑 Stopping existing containers..."
docker compose -f "$COMPOSE_FILE" down

# Start services
echo "🚀 Starting services..."
docker compose -f "$COMPOSE_FILE" up -d

# Wait for DB to be ready
echo "⏳ Waiting for database..."
sleep 5

# Run database migrations
echo "🗄️  Running database migrations..."
docker compose -f "$COMPOSE_FILE" exec -T backend npx prisma migrate deploy

# Seed if fresh deploy
if [ "${1:-}" = "--fresh" ]; then
    echo "🌱 Seeding database..."
    docker compose -f "$COMPOSE_FILE" exec -T backend npx ts-node prisma/seed.ts
fi

# Health check
echo "🔍 Running health check..."
sleep 3
"${SCRIPT_DIR}/monitor.sh" || true

echo ""
echo "✅ Deployment complete!"
echo "   🌐 https://${APP_DOMAIN}"
echo "   📊 Logs: docker compose -f docker-compose.prod.yml logs -f"
echo ""

# Setup cron jobs if not already set
if ! crontab -l 2>/dev/null | grep -q "backup.sh"; then
    echo "📅 Setting up cron jobs..."
    (crontab -l 2>/dev/null; echo "0 3 * * * ${SCRIPT_DIR}/backup.sh >> ${PROJECT_DIR}/logs/backup.log 2>&1") | crontab -
    (crontab -l; echo "*/5 * * * * ${SCRIPT_DIR}/monitor.sh >> ${PROJECT_DIR}/logs/monitor.log 2>&1") | crontab -
    echo "   ✅ Backup: daily at 03:00"
    echo "   ✅ Monitor: every 5 minutes"
fi
