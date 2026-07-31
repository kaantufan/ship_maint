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
APP_URL="${APP_URL:-https://app.${APP_DOMAIN}}"
LANDING_URL="${LANDING_URL:-https://${APP_DOMAIN}}"
SERVICE_WORKER_PATH="${SERVICE_WORKER_PATH:-/sw-network-only-v4.js}"
CHECK_SERVICE_WORKER="${CHECK_SERVICE_WORKER:-true}"
CHECK_LANDING="${CHECK_LANDING:-true}"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
TIMESTAMP=$(date '+%Y-%m-%d %H:%M:%S')

log() {
    echo "[${TIMESTAMP}] $1" | tee -a "$LOG_FILE"
}

# Check container status
check_containers() {
    local unhealthy=0
    local state
    local health
    local status

    for service in db redis backend worker frontend; do
        status=$(docker compose -f "$COMPOSE_FILE" ps "$service" --format '{{.State}}|{{.Health}}' 2>/dev/null || true)
        status="${status:-not-running|}"
        state="${status%%|*}"
        health="${status#*|}"

        if [ "$state" != "running" ]; then
            log "❌ ${service}: state=${state}, health=${health:-n/a}"
            unhealthy=1
        elif [[ "$service" =~ ^(db|redis|backend|worker)$ ]] && [ "$health" != "healthy" ]; then
            log "❌ ${service}: state=${state}, health=${health:-missing}"
            unhealthy=1
        elif [ "$health" = "unhealthy" ] || [ "$health" = "starting" ]; then
            log "❌ ${service}: state=${state}, health=${health}"
            unhealthy=1
        else
            log "✅ ${service}: state=${state}, health=${health:-n/a}"
        fi
    done

    return $unhealthy
}

# Check that Caddy serves the SPA shell and its current entry asset. API health
# alone can pass while the frontend image or static asset routing is broken.
check_frontend() {
    local url="${APP_URL%/}/"
    local html
    local asset_path
    local asset_response
    local asset_status
    local asset_content_type

    html=$(curl --silent --show-error --location --fail --max-time 10 "$url" 2>/dev/null || true)
    if ! grep -Fq 'id="root"' <<<"$html"; then
        log "❌ Frontend shell: FAILED (missing SPA root)"
        return 1
    fi

    asset_path=$(grep -oE 'src="/assets/[^"]+\.js"' <<<"$html" | head -n 1 | cut -d'"' -f2 || true)
    if [ -z "$asset_path" ]; then
        log "❌ Frontend shell: FAILED (missing entry asset)"
        return 1
    fi

    asset_response=$(curl --silent --show-error --location --output /dev/null \
        --write-out "%{http_code}|%{content_type}" --max-time 10 "${APP_URL%/}${asset_path}" 2>/dev/null || true)
    asset_status="${asset_response%%|*}"
    asset_content_type="${asset_response#*|}"
    if [ "$asset_status" != "200" ] || [[ ! "$asset_content_type" =~ (javascript|ecmascript) ]]; then
        log "❌ Frontend asset: FAILED (HTTP ${asset_status:-000}, type=${asset_content_type:-missing})"
        return 1
    fi

    log "✅ Frontend shell and entry asset: OK"
    return 0
}

assert_landing_security_header() {
    local headers="$1"
    local header="$2"

    grep -iq "^${header}:" <<<"$headers"
}

# Check the public, static landing independently from the private SPA. This
# catches a stale/incorrect edge response even when the app container is
# healthy, and proves that legal HOLD paths do not fall back to the gateway.
check_landing() {
    local base="${LANDING_URL%/}"
    local locale
    local url
    local response
    local body
    local metadata
    local status
    local content_type
    local expected_lang
    local html_header_response
    local html_cache_control
    local html_cache_lc
    local asset_path=""
    local asset_response
    local asset_headers
    local asset_metadata
    local asset_status
    local asset_content_type
    local asset_cache_control
    local asset_cdn_cache_control
    local asset_cache_lc
    local asset_cdn_cache_lc
    local hold_path
    local hold_status
    local unknown_response
    local unknown_headers
    local unknown_status
    local method_response
    local method_headers
    local method_status
    local required_header
    local security_response
    local security_body
    local security_metadata
    local security_status
    local security_content_type

    for locale in tr en; do
        url="${base}/${locale}/"
        response=$(curl --silent --show-error --max-time 10 \
            --write-out $'\n%{http_code}|%{content_type}' "$url" 2>/dev/null || true)
        metadata="${response##*$'\n'}"
        body="${response%$'\n'*}"
        status="${metadata%%|*}"
        content_type="${metadata#*|}"
        expected_lang="<html lang=\"${locale}\" data-lang=\"${locale}\">"

        if [ "$status" != "200" ] || [[ ! "$content_type" =~ text/html ]]; then
            log "❌ Landing ${locale}: FAILED (HTTP ${status:-000}, type=${content_type:-missing})"
            return 1
        fi
        if ! grep -Fq "$expected_lang" <<<"$body" || ! grep -Fq 'class="nav"' <<<"$body"; then
            log "❌ Landing ${locale}: FAILED (locale or navigation marker missing)"
            return 1
        fi
        if grep -Eq '/cdn-cgi/(scripts|challenge-platform)/|__CF[$]cv[$]params' <<<"$body"; then
            log "❌ Landing ${locale}: Cloudflare injected unauthored runtime into HTML"
            return 1
        fi
        html_header_response=$(curl --silent --show-error --dump-header - --output /dev/null \
            --max-time 10 "$url" 2>/dev/null || true)
        html_cache_control=$(grep -i '^cache-control:' <<<"$html_header_response" | tail -n 1 | cut -d: -f2- | tr -d '\r' | xargs || true)
        html_cache_lc=$(tr '[:upper:]' '[:lower:]' <<<"$html_cache_control")
        if [[ "$html_cache_lc" != *no-store* || "$html_cache_lc" != *no-transform* ]]; then
            log "❌ Landing ${locale}: transformation-safe cache policy missing (Cache-Control=${html_cache_control:-missing})"
            return 1
        fi
        if [ "$locale" = "tr" ]; then
            asset_path=$(grep -oE '/assets/[A-Za-z0-9._-]+\.(css|js|woff2|jpg|jpeg|png|webp|avif)' <<<"$body" | head -n 1 || true)
        fi
    done

    if [ -z "$asset_path" ]; then
        log "❌ Landing asset: FAILED (hashed asset reference missing)"
        return 1
    fi

    security_response=$(curl --silent --show-error --max-time 10 \
        --write-out $'\n%{http_code}|%{content_type}' "${base}/.well-known/security.txt" 2>/dev/null || true)
    security_metadata="${security_response##*$'\n'}"
    security_body="${security_response%$'\n'*}"
    security_status="${security_metadata%%|*}"
    security_content_type="${security_metadata#*|}"
    if [ "$security_status" != "200" ] \
        || [[ ! "$security_content_type" =~ text/plain ]] \
        || ! grep -Fxq 'Contact: mailto:support.neryth@gmail.com' <<<"$security_body" \
        || ! grep -Fxq 'Canonical: https://neryth.com/.well-known/security.txt' <<<"$security_body"; then
        log "❌ Landing security contact: FAILED (HTTP ${security_status:-000}, type=${security_content_type:-missing})"
        return 1
    fi

    asset_response=$(curl --silent --show-error --dump-header - --output /dev/null \
        --write-out $'\n%{http_code}|%{content_type}' --max-time 10 "${base}${asset_path}" 2>/dev/null || true)
    asset_metadata="${asset_response##*$'\n'}"
    asset_headers="${asset_response%$'\n'*}"
    asset_status="${asset_metadata%%|*}"
    asset_content_type="${asset_metadata#*|}"
    asset_cache_control=$(grep -i '^cache-control:' <<<"$asset_headers" | tail -n 1 | cut -d: -f2- | tr -d '\r' | xargs || true)
    asset_cdn_cache_control=$(grep -i '^cdn-cache-control:' <<<"$asset_headers" | tail -n 1 | cut -d: -f2- | tr -d '\r' | xargs || true)
    asset_cache_lc=$(tr '[:upper:]' '[:lower:]' <<<"$asset_cache_control")
    asset_cdn_cache_lc=$(tr '[:upper:]' '[:lower:]' <<<"$asset_cdn_cache_control")
    # The first hashed landing reference can be a stylesheet, script, image or
    # self-hosted font depending on the page template. Validate the MIME family
    # instead of assuming CSS/JS, while keeping the immutable cache contract
    # below as the release invariant for every asset type.
    if [ "$asset_status" != "200" ] || [[ ! "$asset_content_type" =~ (text/css|javascript|ecmascript|image/|font/|application/font-) ]]; then
        log "❌ Landing asset: FAILED (HTTP ${asset_status:-000}, type=${asset_content_type:-missing})"
        return 1
    fi
    if [[ "$asset_cache_lc" != *public* || "$asset_cache_lc" != *max-age=31536000* || "$asset_cache_lc" != *immutable* ]] \
        || [[ "$asset_cdn_cache_lc" != *public* || "$asset_cdn_cache_lc" != *max-age=31536000* || "$asset_cdn_cache_lc" != *immutable* ]]; then
        log "❌ Landing asset: cache policy FAILED (Cache-Control=${asset_cache_control:-missing}, CDN-Cache-Control=${asset_cdn_cache_control:-missing})"
        return 1
    fi

    for hold_path in \
        /tr/gizlilik/ /tr/kullanim-kosullari/ /tr/cerez-politikasi/ /tr/guvenlik/ /tr/dpa/ \
        /en/privacy/ /en/terms/ /en/cookies/ /en/security/ /en/dpa/; do
        hold_status=$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
            --max-time 10 "${base}${hold_path}" 2>/dev/null || true)
        if [ "$hold_status" != "404" ]; then
            log "❌ Landing HOLD/unknown path ${hold_path}: expected HTTP 404, got ${hold_status:-000}"
            return 1
        fi
    done

    unknown_response=$(curl --silent --show-error --dump-header - --output /dev/null \
        --write-out $'\n%{http_code}' --max-time 10 "${base}/__neryth_monitor_unknown__/" 2>/dev/null || true)
    unknown_status="${unknown_response##*$'\n'}"
    unknown_headers="${unknown_response%$'\n'*}"
    if [ "$unknown_status" != "404" ]; then
        log "❌ Landing unknown path: expected HTTP 404, got ${unknown_status:-000}"
        return 1
    fi

    method_response=$(curl --silent --show-error --request OPTIONS --dump-header - --output /dev/null \
        --write-out $'\n%{http_code}' --max-time 10 "${base}/tr/" 2>/dev/null || true)
    method_status="${method_response##*$'\n'}"
    method_headers="${method_response%$'\n'*}"
    if [ "$method_status" != "405" ]; then
        log "❌ Landing method boundary: expected HTTP 405, got ${method_status:-000}"
        return 1
    fi

    for required_header in \
        content-security-policy strict-transport-security x-content-type-options \
        x-frame-options referrer-policy permissions-policy; do
        if ! assert_landing_security_header "$unknown_headers" "$required_header"; then
            log "❌ Landing unknown path: ${required_header} missing"
            return 1
        fi
        if ! assert_landing_security_header "$method_headers" "$required_header"; then
            log "❌ Landing method boundary: ${required_header} missing"
            return 1
        fi
    done

    log "✅ Landing TR/EN, security contact, cache policy, HOLD routes, and 404/405 security headers: OK"
    return 0
}

# A cached service-worker script can keep serving an obsolete SPA even while
# every container is healthy. Treat cacheability as a production health issue.
check_service_worker() {
    local url="${APP_URL%/}${SERVICE_WORKER_PATH}"
    local response
    local metadata
    local headers
    local status
    local content_type
    local cache_control
    local cdn_cache_control
    local cf_cache_status

    response=$(curl --silent --show-error --dump-header - --output /dev/null \
        --write-out $'\n%{http_code}|%{content_type}' --max-time 10 "$url" 2>/dev/null || true)
    metadata="${response##*$'\n'}"
    headers="${response%$'\n'*}"
    status="${metadata%%|*}"
    content_type="${metadata#*|}"
    cache_control=$(grep -i '^cache-control:' <<<"$headers" | tail -n 1 | cut -d: -f2- | tr -d '\r' | xargs || true)
    cdn_cache_control=$(grep -i '^cdn-cache-control:' <<<"$headers" | tail -n 1 | cut -d: -f2- | tr -d '\r' | xargs || true)
    cf_cache_status=$(grep -i '^cf-cache-status:' <<<"$headers" | tail -n 1 | cut -d: -f2- | tr -d '\r' | xargs | tr '[:lower:]' '[:upper:]' || true)

    if [ "$status" != "200" ] || [[ ! "$content_type" =~ (javascript|ecmascript) ]]; then
        log "❌ Service worker: FAILED (HTTP ${status:-000}, type=${content_type:-missing})"
        return 1
    fi
    if [[ ! ",${cache_control// /}," =~ ,[^,]*no-store[^,]*, ]]; then
        log "❌ Service worker: cacheable (Cache-Control=${cache_control:-missing})"
        return 1
    fi
    if [[ ! ",${cdn_cache_control// /}," =~ ,[^,]*no-store[^,]*, ]]; then
        log "❌ Service worker: CDN-cacheable (CDN-Cache-Control=${cdn_cache_control:-missing})"
        return 1
    fi

    case "$cf_cache_status" in
        HIT|STALE|UPDATING)
            log "❌ Service worker: Cloudflare cache status ${cf_cache_status} proves a cached response"
            return 1
            ;;
        *)
            log "✅ Service worker cache policy: OK (CF=${cf_cache_status:-not-present})"
            return 0
            ;;
    esac
}

# Check API health endpoint
check_api() {
    local url="${APP_URL%/}/api/health"
    local response
    local body
    local metadata
    local status
    local content_type

    response=$(curl --silent --show-error --location --fail \
        --write-out $'\n%{http_code}|%{content_type}' --max-time 10 "$url" 2>/dev/null || true)
    metadata="${response##*$'\n'}"
    body="${response%$'\n'*}"
    status="${metadata%%|*}"
    content_type="${metadata#*|}"

    if [ "$status" = "200" ] \
        && [[ "$content_type" =~ (application|problem)/json ]] \
        && grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"' <<<"$body"; then
        log "✅ API health: OK (HTTP ${status})"
        return 0
    else
        log "❌ API health: FAILED (HTTP ${status:-000}, type=${content_type:-missing}, invalid body)"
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
check_containers || errors=$((errors + 1))
check_api || errors=$((errors + 1))
check_frontend || errors=$((errors + 1))
if [ "$CHECK_LANDING" = "true" ]; then
    check_landing || errors=$((errors + 1))
else
    log "ℹ️  Landing checks: skipped for rollback compatibility"
fi
if [ "$CHECK_SERVICE_WORKER" = "true" ]; then
    check_service_worker || errors=$((errors + 1))
else
    log "ℹ️  Service worker cache policy: skipped for rollback compatibility"
fi
check_disk || errors=$((errors + 1))
check_memory || errors=$((errors + 1))

if [ $errors -gt 0 ]; then
    log "⚠️  ${errors} issue(s) detected!"
    # TODO: Send alert (email, Slack webhook, etc.)
    exit 1
else
    log "✅ All checks passed"
    exit 0
fi
