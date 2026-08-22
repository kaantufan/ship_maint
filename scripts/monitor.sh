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
NODE_ENV="${NODE_ENV:-development}"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
MONITOR_MODE="${MONITOR_MODE:-scheduled}"
BACKUP_MAX_AGE_SECONDS="${BACKUP_MAX_AGE_SECONDS:-93600}"
WAL_ARCHIVE_MAX_AGE_SECONDS="${WAL_ARCHIVE_MAX_AGE_SECONDS:-3900}"
PITR_LOCAL_MAX_AGE_SECONDS="${PITR_LOCAL_MAX_AGE_SECONDS:-93600}"
WAL_SPOOL_MAX_BYTES="${WAL_SPOOL_MAX_BYTES:-10737418240}"
QUEUE_WAITING_MAX="${QUEUE_WAITING_MAX:-200}"
QUEUE_FAILED_MAX="${QUEUE_FAILED_MAX:-10}"
QUEUE_OLDEST_MAX_AGE_SECONDS="${QUEUE_OLDEST_MAX_AGE_SECONDS:-900}"
SENDGRID_MONITOR_MAX_AGE_SECONDS="${SENDGRID_MONITOR_MAX_AGE_SECONDS:-900}"
TLS_MIN_VALID_SECONDS="${TLS_MIN_VALID_SECONDS:-604800}"
ALERT_EMAIL_TO="${ALERT_EMAIL_TO:-}"
if [ "$NODE_ENV" = production ]; then
    ALERT_EMAIL_REQUIRED="${ALERT_EMAIL_REQUIRED:-true}"
    SENTRY_CRON_MONITOR_REQUIRED="${SENTRY_CRON_MONITOR_REQUIRED:-true}"
    INDEPENDENT_UPTIME_REQUIRED="${INDEPENDENT_UPTIME_REQUIRED:-true}"
else
    ALERT_EMAIL_REQUIRED="${ALERT_EMAIL_REQUIRED:-false}"
    SENTRY_CRON_MONITOR_REQUIRED="${SENTRY_CRON_MONITOR_REQUIRED:-false}"
    INDEPENDENT_UPTIME_REQUIRED="${INDEPENDENT_UPTIME_REQUIRED:-false}"
fi
TIMESTAMP=$(date '+%Y-%m-%d %H:%M:%S')

case "$MONITOR_MODE" in
    scheduled|deploy-precommit) ;;
    *) echo 'MONITOR_MODE must be scheduled or deploy-precommit.' >&2; exit 2 ;;
esac
if [ "$MONITOR_MODE" = deploy-precommit ]; then
    for expected in \
        MONITOR_EXPECTED_REPO_SHA MONITOR_EXPECTED_RELEASE_SHA \
        MONITOR_EXPECTED_BACKEND_IMAGE MONITOR_EXPECTED_WORKER_IMAGE MONITOR_EXPECTED_FRONTEND_IMAGE; do
        value="${!expected:-}"
        case "$expected" in
            *_SHA) [[ "$value" =~ ^[a-f0-9]{40}$ ]] ;;
            *_IMAGE) [[ "$value" =~ ^sha256:[a-f0-9]{64}$ ]] ;;
        esac || { echo "${expected} is invalid for deploy-precommit monitoring." >&2; exit 2; }
    done
fi

command -v flock >/dev/null 2>&1 || { echo 'flock is required for monitor serialization.' >&2; exit 1; }
exec 9>"${PROJECT_DIR}/logs/.monitor.lock"
flock -n 9 || { echo 'Another production monitor run is active.' >&2; exit 75; }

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

is_positive_integer() {
    [[ "${1:-}" =~ ^[1-9][0-9]*$ ]]
}

check_numeric_configuration() {
    local name
    for name in BACKUP_MAX_AGE_SECONDS WAL_ARCHIVE_MAX_AGE_SECONDS \
        PITR_LOCAL_MAX_AGE_SECONDS WAL_SPOOL_MAX_BYTES QUEUE_WAITING_MAX \
        QUEUE_FAILED_MAX QUEUE_OLDEST_MAX_AGE_SECONDS SENDGRID_MONITOR_MAX_AGE_SECONDS TLS_MIN_VALID_SECONDS; do
        if ! is_positive_integer "${!name}"; then
            log "❌ Monitor configuration: ${name} must be a positive integer"
            return 1
        fi
    done
    if [ "$NODE_ENV" = production ]; then
        for name in ALERT_EMAIL_REQUIRED SENTRY_CRON_MONITOR_REQUIRED INDEPENDENT_UPTIME_REQUIRED; do
            if [ "${!name}" != true ]; then
                log "❌ Monitor configuration: ${name} must be true in production"
                return 1
            fi
        done
    fi
}

check_local_pitr_rotation() {
    local output
    if output=$(PITR_LOCAL_MAX_AGE_SECONDS="$PITR_LOCAL_MAX_AGE_SECONDS" \
        PITR_LOCAL_WAL_LIMIT_BYTES="$WAL_SPOOL_MAX_BYTES" \
        "${SCRIPT_DIR}/pitr-local-rotate.sh" --status 2>&1); then
        log "✅ Local PITR rotation: ${output}"
        return 0
    fi
    log "❌ Local PITR rotation: ${output}"
    return 1
}

write_monitor_success_marker() {
    local deployed_sha completed_epoch completed_at marker_temp
    deployed_sha=$(tr -d '[:space:]' < "${STATE_DIR}/deployed-sha")
    [[ "$deployed_sha" =~ ^[a-f0-9]{40}$ ]] || return 1
    completed_epoch=$(date -u +%s)
    completed_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    marker_temp=$(mktemp "${STATE_DIR}/.last-monitor-success.XXXXXX") || return 1
    jq -cn --arg sha "$deployed_sha" --arg completed_at "$completed_at" \
        --argjson completed_epoch "$completed_epoch" \
        '{version:1,status:"passed",sha:$sha,completed_at:$completed_at,completed_epoch:$completed_epoch}' \
        > "$marker_temp" || { rm -f -- "$marker_temp"; return 1; }
    chmod 600 "$marker_temp"
    mv -f -- "$marker_temp" "${STATE_DIR}/last-monitor-success.json"
}

check_release_identity() {
    local expected_sha current_sha service container_id image_id marker_sha marker_image
    if [ "$MONITOR_MODE" = deploy-precommit ]; then
        current_sha=$(git -C "$PROJECT_DIR" rev-parse HEAD 2>/dev/null || true)
        [ "$current_sha" = "$MONITOR_EXPECTED_REPO_SHA" ] || {
            log "❌ Pre-commit identity: repository HEAD mismatch"
            return 1
        }
        for service in backend worker frontend; do
            container_id=$(docker compose -f "$COMPOSE_FILE" ps -q "$service" 2>/dev/null || true)
            [ -n "$container_id" ] || { log "❌ Pre-commit identity: ${service} container missing"; return 1; }
            image_id=$(docker inspect --format '{{.Image}}' "$container_id" 2>/dev/null || true)
            case "$service" in
                backend) marker_image="$MONITOR_EXPECTED_BACKEND_IMAGE" ;;
                worker) marker_image="$MONITOR_EXPECTED_WORKER_IMAGE" ;;
                frontend) marker_image="$MONITOR_EXPECTED_FRONTEND_IMAGE" ;;
            esac
            [ "$image_id" = "$marker_image" ] || {
                log "❌ Pre-commit identity: ${service} image digest mismatch (expected=${marker_image}, actual=${image_id})"
                return 1
            }
        done
        log "✅ Pre-commit identity: release ${MONITOR_EXPECTED_RELEASE_SHA} and exact container images match"
        return 0
    fi
    if [ -L "$STATE_DIR" ] || [ ! -d "$STATE_DIR" ]; then
        log "❌ Release identity: state directory is missing or unsafe"
        return 1
    fi
    if [ ! -f "${STATE_DIR}/deployed-sha" ] || [ -L "${STATE_DIR}/deployed-sha" ]; then
        log "❌ Release identity: deployed SHA marker is missing"
        return 1
    fi
    expected_sha=$(tr -d '[:space:]' < "${STATE_DIR}/deployed-sha")
    [[ "$expected_sha" =~ ^[a-f0-9]{40}$ ]] || {
        log "❌ Release identity: deployed SHA marker is invalid"
        return 1
    }
    current_sha=$(git -C "$PROJECT_DIR" rev-parse HEAD 2>/dev/null || true)
    if [ "$current_sha" != "$expected_sha" ]; then
        log "❌ Release identity: repository HEAD does not match deployed SHA"
        return 1
    fi
    if [ ! -f "${STATE_DIR}/release-image-digests.json" ] || [ -L "${STATE_DIR}/release-image-digests.json" ]; then
        log "❌ Release identity: image digest marker is missing"
        return 1
    fi
    marker_sha=$(jq -er '.sha | select(type == "string" and test("^[a-f0-9]{40}$"))' \
        "${STATE_DIR}/release-image-digests.json" 2>/dev/null || true)
    [ "$marker_sha" = "$expected_sha" ] || {
        log "❌ Release identity: image marker SHA mismatch"
        return 1
    }
    for service in backend worker frontend; do
        container_id=$(docker compose -f "$COMPOSE_FILE" ps -q "$service" 2>/dev/null || true)
        [ -n "$container_id" ] || { log "❌ Release identity: ${service} container missing"; return 1; }
        image_id=$(docker inspect --format '{{.Image}}' "$container_id" 2>/dev/null || true)
        marker_image=$(jq -er --arg service "$service" '.images[$service] | select(type == "string" and test("^sha256:[a-f0-9]{64}$"))' \
            "${STATE_DIR}/release-image-digests.json" 2>/dev/null || true)
        if [ "$image_id" != "$marker_image" ]; then
            log "❌ Release identity: ${service} image digest mismatch"
            return 1
        fi
    done
    log "✅ Release identity: exact SHA and container image digests match"
}

check_tls_certificate() {
    local host certificate
    host="${APP_URL#*://}"
    host="${host%%/*}"
    host="${host%%:*}"
    [[ "$host" =~ ^[A-Za-z0-9.-]+$ ]] || { log "❌ TLS: unsafe application host"; return 1; }
    certificate=$(mktemp "${TMPDIR:-/tmp}/neryth-cert.XXXXXX")
    if ! openssl s_client -servername "$host" -connect "${host}:443" </dev/null 2>/dev/null \
        | openssl x509 -outform PEM > "$certificate" 2>/dev/null; then
        rm -f -- "$certificate"
        log "❌ TLS: certificate could not be retrieved"
        return 1
    fi
    if ! openssl x509 -checkend "$TLS_MIN_VALID_SECONDS" -noout -in "$certificate" >/dev/null 2>&1; then
        rm -f -- "$certificate"
        log "❌ TLS: certificate expires inside configured safety window"
        return 1
    fi
    rm -f -- "$certificate"
    log "✅ TLS: certificate validity window is healthy"
}

check_freshness_marker() {
    local label="$1" path="$2" max_age="$3" require_offsite="${4:-false}"
    local completed_epoch age offsite
    if [ ! -f "$path" ] || [ -L "$path" ]; then
        log "❌ ${label}: freshness marker missing"
        return 1
    fi
    completed_epoch=$(jq -er '.completed_epoch | select(type == "number" and . > 0 and floor == .)' "$path" 2>/dev/null || true)
    [[ "$completed_epoch" =~ ^[1-9][0-9]*$ ]] || { log "❌ ${label}: invalid freshness marker"; return 1; }
    age=$(($(date -u +%s) - completed_epoch))
    if [ "$age" -lt 0 ] || [ "$age" -gt "$max_age" ]; then
        log "❌ ${label}: stale (${age}s)"
        return 1
    fi
    if [ "$require_offsite" = true ]; then
        offsite=$(jq -er '.offsite_committed | select(type == "boolean")' "$path" 2>/dev/null || true)
        [ "$offsite" = true ] || { log "❌ ${label}: latest set is not committed off-site"; return 1; }
    fi
    log "✅ ${label}: fresh (${age}s)"
}

redis_command() {
    docker compose -f "$COMPOSE_FILE" exec -T redis \
        sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --raw "$@"' sh "$@" 2>/dev/null
}

check_queue_lag() {
    local queue waiting failed first_id last_id first_ts last_ts oldest_ts now_ms age_seconds
    now_ms=$(($(date -u +%s) * 1000))
    for queue in document-processing prediction-calculation pdf-generation; do
        waiting=$(redis_command LLEN "bull:${queue}:wait" || true)
        failed=$(redis_command ZCARD "bull:${queue}:failed" || true)
        [[ "$waiting" =~ ^[0-9]+$ && "$failed" =~ ^[0-9]+$ ]] || {
            log "❌ Queue ${queue}: Redis counters unavailable"
            return 1
        }
        if [ "$waiting" -gt "$QUEUE_WAITING_MAX" ] || [ "$failed" -gt "$QUEUE_FAILED_MAX" ]; then
            log "❌ Queue ${queue}: waiting=${waiting}, failed=${failed}"
            return 1
        fi
        if [ "$waiting" -gt 0 ]; then
            first_id=$(redis_command LINDEX "bull:${queue}:wait" 0 || true)
            last_id=$(redis_command LINDEX "bull:${queue}:wait" -1 || true)
            first_ts=$(redis_command HGET "bull:${queue}:${first_id}" timestamp || true)
            last_ts=$(redis_command HGET "bull:${queue}:${last_id}" timestamp || true)
            oldest_ts=""
            if [[ "$first_ts" =~ ^[0-9]+$ ]]; then
                oldest_ts="$first_ts"
            fi
            if [[ "$last_ts" =~ ^[0-9]+$ ]] \
                && { [ -z "$oldest_ts" ] || [ "$last_ts" -lt "$oldest_ts" ]; }; then
                oldest_ts="$last_ts"
            fi
            [[ "$oldest_ts" =~ ^[0-9]+$ ]] || { log "❌ Queue ${queue}: oldest job timestamp unavailable"; return 1; }
            age_seconds=$(((now_ms - oldest_ts) / 1000))
            if [ "$age_seconds" -lt 0 ] || [ "$age_seconds" -gt "$QUEUE_OLDEST_MAX_AGE_SECONDS" ]; then
                log "❌ Queue ${queue}: oldest waiting job is ${age_seconds}s old"
                return 1
            fi
        fi
        log "✅ Queue ${queue}: waiting=${waiting}, failed=${failed}"
    done
}

check_sendgrid_monitor_freshness() {
    local result ready age
    if [ "${SENDGRID_EVENT_WEBHOOK_ENABLED:-false}" != true ] \
        && [ "${SENDGRID_INVITATION_SMTP_ENABLED:-false}" != true ]; then
        log "ℹ️  SendGrid monitor: provider disabled"
        return 0
    fi
    result=$(docker compose -f "$COMPOSE_FILE" exec -T db \
        psql -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" -AtF '|' -c \
        "SELECT \"monitorReady\", EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - \"lastMonitorAt\"))::bigint FROM \"platform_provider_states\" WHERE \"id\"='sendgrid:tenant-access-invitation';" \
        2>/dev/null || true)
    IFS='|' read -r ready age <<< "$result"
    if [ "$ready" != t ] || [[ ! "$age" =~ ^[0-9]+$ ]] || [ "$age" -gt "$SENDGRID_MONITOR_MAX_AGE_SECONDS" ]; then
        log "❌ SendGrid monitor: missing, stale, or not ready"
        return 1
    fi
    log "✅ SendGrid monitor: fresh (${age}s)"
}

# Independent uptime heartbeat URLs can carry provider secrets. Put them in a
# short-lived owner-only curl config so they never appear in process arguments
# or the monitor log.
curl_secret_url() {
    local secret_url="$1" config_file
    if [[ ! "$secret_url" =~ ^https://[^[:space:]\"\\]+$ ]]; then
        return 1
    fi
    config_file=$(mktemp "${TMPDIR:-/tmp}/neryth-monitor-curl.XXXXXX") || return 1
    chmod 600 "$config_file"
    printf 'url = "%s"\nsilent\nshow-error\nfail\nmax-time = 10\noutput = "/dev/null"\n' \
        "$secret_url" > "$config_file"
    if curl --config "$config_file"; then
        rm -f -- "$config_file"
        return 0
    fi
    rm -f -- "$config_file"
    return 1
}

sentry_envelope_endpoint() {
    local dsn="$1" without_protocol credentials host_and_path host_path project_id endpoint
    local host_path_pattern='^[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~!$%&()*+,;=:@-]+)?$'
    [[ "$dsn" =~ ^https://[^[:space:]@/]+@[^[:space:]/?#]+/[0-9]+$ ]] || return 1
    without_protocol="${dsn#https://}"
    credentials="${without_protocol%%@*}"
    host_and_path="${without_protocol#*@}"
    [[ "$credentials" =~ ^[A-Za-z0-9_-]+(:[^[:space:]@/?#]+)?$ ]] || return 1
    project_id="${host_and_path##*/}"
    host_path="${host_and_path%/*}"
    [[ "$project_id" =~ ^[0-9]+$ ]] || return 1
    [[ "$host_path" =~ $host_path_pattern ]] || return 1
    endpoint="https://${host_path}/api/${project_id}/envelope/?sentry_version=7&sentry_key=${credentials%%:*}&sentry_client=neryth.monitor%2F1.0.0"
    printf '%s\n' "$endpoint"
}

check_sentry_cron_configuration() {
    if [ -z "${SENTRY_DSN:-}" ] || [ -z "${SENTRY_CRON_MONITOR_SLUG:-}" ]; then
        if [ "$SENTRY_CRON_MONITOR_REQUIRED" = true ]; then
            log "❌ Sentry Cron: SENTRY_DSN and SENTRY_CRON_MONITOR_SLUG are required"
            return 1
        fi
        log "ℹ️  Sentry Cron: optional monitor is not configured"
        return 0
    fi
    if ! sentry_envelope_endpoint "$SENTRY_DSN" >/dev/null; then
        log "❌ Sentry Cron: SENTRY_DSN is invalid"
        return 1
    fi
    if [[ ! "$SENTRY_CRON_MONITOR_SLUG" =~ ^[a-z0-9][a-z0-9-]{0,63}$ ]]; then
        log "❌ Sentry Cron: monitor slug is invalid"
        return 1
    fi
    return 0
}

new_sentry_checkin_id() {
    local checkin_id
    checkin_id=$(openssl rand -hex 16 2>/dev/null || true)
    [[ "$checkin_id" =~ ^[a-f0-9]{32}$ ]] || return 1
    printf '%s\n' "$checkin_id"
}

send_sentry_checkin() {
    local checkin_id="$1" status="$2" endpoint envelope_file config_file sent_at
    [[ "$checkin_id" =~ ^[a-f0-9]{32}$ ]] || return 1
    [[ "$status" =~ ^(in_progress|ok|error)$ ]] || return 1
    endpoint=$(sentry_envelope_endpoint "$SENTRY_DSN") || return 1
    sent_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    envelope_file=$(mktemp "${TMPDIR:-/tmp}/neryth-sentry-envelope.XXXXXX") || return 1
    config_file=$(mktemp "${TMPDIR:-/tmp}/neryth-sentry-curl.XXXXXX") || {
        rm -f -- "$envelope_file"
        return 1
    }
    chmod 600 "$envelope_file" "$config_file"
    if ! jq -cn --arg sent_at "$sent_at" --arg checkin_id "$checkin_id" \
        --arg monitor_slug "$SENTRY_CRON_MONITOR_SLUG" --arg status "$status" --arg environment "$NODE_ENV" \
        '{sent_at:$sent_at,sdk:{name:"neryth.monitor",version:"1.0.0"}}, {type:"check_in"}, {check_in_id:$checkin_id,monitor_slug:$monitor_slug,status:$status,environment:$environment}' \
        > "$envelope_file"; then
        rm -f -- "$envelope_file" "$config_file"
        return 1
    fi
    printf 'url = "%s"\nsilent\nshow-error\nfail\nmax-time = 10\noutput = "/dev/null"\n' "$endpoint" > "$config_file"
    if curl --config "$config_file" --header 'Content-Type: application/x-sentry-envelope' \
        --data-binary "@${envelope_file}"; then
        rm -f -- "$envelope_file" "$config_file"
        return 0
    fi
    rm -f -- "$envelope_file" "$config_file"
    return 1
}

send_failure_alert() {
    local issue_count="$1" subject="Neryth production monitor failure"
    if [ -z "$ALERT_EMAIL_TO" ]; then
        [ "$ALERT_EMAIL_REQUIRED" != true ] || log "❌ Alert delivery: ALERT_EMAIL_TO is required"
        return 1
    fi
    if [[ ! "$ALERT_EMAIL_TO" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]; then
        log "❌ Alert delivery: configured address is invalid"
        return 1
    fi
    if command -v mail >/dev/null 2>&1; then
        if ! printf 'Neryth monitor detected %s issue(s) at %s. Review the owner-only monitor log.\n' \
            "$issue_count" "$TIMESTAMP" | mail -s "$subject" "$ALERT_EMAIL_TO"; then
            log "❌ Alert delivery: local mail transport rejected the notification"
            return 1
        fi
    elif command -v sendmail >/dev/null 2>&1; then
        if ! printf 'To: %s\nSubject: %s\n\nNeryth monitor detected %s issue(s) at %s. Review the owner-only monitor log.\n' \
            "$ALERT_EMAIL_TO" "$subject" "$issue_count" "$TIMESTAMP" | sendmail -t; then
            log "❌ Alert delivery: local mail transport rejected the notification"
            return 1
        fi
    else
        log "❌ Alert delivery: no local mail transport is installed"
        return 1
    fi
    log "✅ Alert delivery: failure notification accepted by local mail transport"
}

send_uptime_heartbeat() {
    if [ -z "${INDEPENDENT_UPTIME_HEARTBEAT_URL:-}" ]; then
        if [ "$INDEPENDENT_UPTIME_REQUIRED" = true ]; then
            log "❌ Independent uptime: required heartbeat URL is missing"
            return 1
        fi
        log "ℹ️  Independent uptime: optional heartbeat not configured"
        return 0
    fi
    if ! curl_secret_url "$INDEPENDENT_UPTIME_HEARTBEAT_URL"; then
        log "❌ Independent uptime: heartbeat failed"
        return 1
    fi
    log "✅ Independent uptime: heartbeat accepted"
}

# Main
log "=== Health Check ==="
[ "$MONITOR_MODE" != scheduled ] || rm -f -- "${STATE_DIR}/last-monitor-success.json"

errors=0
check_numeric_configuration || errors=$((errors + 1))
if [ "$MONITOR_MODE" = deploy-precommit ]; then
    log "ℹ️  External monitor handoffs: skipped during deploy pre-commit"
    sentry_checkin_id=""
elif check_sentry_cron_configuration; then
    if [ -n "${SENTRY_DSN:-}" ] && [ -n "${SENTRY_CRON_MONITOR_SLUG:-}" ]; then
        sentry_checkin_id=$(new_sentry_checkin_id || true)
        if [ -z "$sentry_checkin_id" ] || ! send_sentry_checkin "$sentry_checkin_id" in_progress; then
            log "❌ Sentry Cron: in-progress check-in failed"
            errors=$((errors + 1))
            sentry_checkin_id=""
        fi
    else
        sentry_checkin_id=""
    fi
else
    errors=$((errors + 1))
    sentry_checkin_id=""
fi
check_containers || errors=$((errors + 1))
check_release_identity || errors=$((errors + 1))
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
check_tls_certificate || errors=$((errors + 1))
check_queue_lag || errors=$((errors + 1))
check_sendgrid_monitor_freshness || errors=$((errors + 1))
check_freshness_marker "Nightly backup" "${STATE_DIR}/last-backup.json" "$BACKUP_MAX_AGE_SECONDS" true || errors=$((errors + 1))
check_freshness_marker "WAL archive" "${STATE_DIR}/last-wal-archive.json" "$WAL_ARCHIVE_MAX_AGE_SECONDS" false || errors=$((errors + 1))
if [ "$MONITOR_MODE" = scheduled ]; then
    check_local_pitr_rotation || errors=$((errors + 1))
else
    log "ℹ️  Local PITR rotation: skipped during deploy pre-commit"
fi
if [ $errors -gt 0 ]; then
    log "⚠️  ${errors} issue(s) detected!"
    if [ "$MONITOR_MODE" = deploy-precommit ]; then
        exit 1
    fi
    if [ -n "$sentry_checkin_id" ]; then
        send_sentry_checkin "$sentry_checkin_id" error || log "❌ Sentry Cron: error check-in failed"
    fi
    send_failure_alert "$errors" || true
    exit 1
else
    if [ "$MONITOR_MODE" = deploy-precommit ]; then
        log "✅ All deploy pre-commit checks passed"
        exit 0
    fi
    if ! send_uptime_heartbeat; then
        log "⚠️  Independent uptime handoff failed"
        if [ -n "$sentry_checkin_id" ]; then
            send_sentry_checkin "$sentry_checkin_id" error || log "❌ Sentry Cron: error check-in failed"
        fi
        send_failure_alert 1 || true
        exit 1
    fi
    if ! write_monitor_success_marker; then
        log "⚠️  Monitor success evidence could not be committed"
        if [ -n "$sentry_checkin_id" ]; then
            send_sentry_checkin "$sentry_checkin_id" error || log "❌ Sentry Cron: error check-in failed"
        fi
        send_failure_alert 1 || true
        exit 1
    fi
    if [ -n "$sentry_checkin_id" ] && ! send_sentry_checkin "$sentry_checkin_id" ok; then
        log "⚠️  Sentry Cron: success check-in failed"
        send_failure_alert 1 || true
        exit 1
    fi
    log "✅ All checks passed"
    exit 0
fi
