#!/bin/bash
# monitor.sh — Health check & monitoring script
# Usage: ./scripts/monitor.sh
# Recommended: crontab: */5 * * * * /path/to/scripts/monitor.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
LOG_FILE="${PROJECT_DIR}/logs/monitor.log"

mkdir -p "$(dirname "$LOG_FILE")"

if [ -f "${PROJECT_DIR}/.env" ]; then
    source "${PROJECT_DIR}/.env"
fi

APP_DOMAIN="${APP_DOMAIN:-localhost}"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
TIMESTAMP=$(date '+%Y-%m-%d %H:%M:%S')

log() {
    echo "[${TIMESTAMP}] $1" | tee -a "$LOG_FILE"
}

# Check container status
check_containers() {
    local unhealthy=0

    for service in db backend frontend; do
        status=$(docker compose -f "$COMPOSE_FILE" ps "$service" --format '{{.Status}}' 2>/dev/null || echo "NOT RUNNING")

        if echo "$status" | grep -qi "up"; then
            log "✅ ${service}: ${status}"
        else
            log "❌ ${service}: ${status}"
            unhealthy=1
        fi
    done

    return $unhealthy
}

# Check API health endpoint
check_api() {
    local url="http://localhost:3001/api/health"
    local response

    response=$(curl -s -o /dev/null -w "%{http_code}" --max-time 10 "$url" 2>/dev/null || echo "000")

    if [ "$response" = "200" ]; then
        log "✅ API health: OK (HTTP ${response})"
        return 0
    else
        log "❌ API health: FAILED (HTTP ${response})"
        return 1
    fi
}

# Check disk space
check_disk() {
    local usage
    usage=$(df / | awk 'NR==2 {print $5}' | tr -d '%')

    if [ "$usage" -gt 90 ]; then
        log "❌ Disk usage: ${usage}% (CRITICAL)"
        return 1
    elif [ "$usage" -gt 80 ]; then
        log "⚠️  Disk usage: ${usage}% (WARNING)"
        return 0
    else
        log "✅ Disk usage: ${usage}%"
        return 0
    fi
}

# Check memory
check_memory() {
    local available
    available=$(free -m | awk 'NR==2 {printf "%.0f", $7/$2*100}')

    if [ "$available" -lt 10 ]; then
        log "❌ Available memory: ${available}% (CRITICAL)"
        return 1
    elif [ "$available" -lt 20 ]; then
        log "⚠️  Available memory: ${available}% (WARNING)"
        return 0
    else
        log "✅ Available memory: ${available}%"
        return 0
    fi
}

# Main
log "=== Health Check ==="

errors=0
check_containers || ((errors++))
check_api || ((errors++))
check_disk || ((errors++))
check_memory || ((errors++))

if [ $errors -gt 0 ]; then
    log "⚠️  ${errors} issue(s) detected!"
    # TODO: Send alert (email, Slack webhook, etc.)
    exit 1
else
    log "✅ All checks passed"
    exit 0
fi
