#!/bin/bash
# monitor.sh — Health check & monitoring script
# Usage: ./scripts/monitor.sh
# Recommended: crontab: */5 * * * * /path/to/scripts/monitor.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
LOG_FILE="${PROJECT_DIR}/logs/monitor.log"

# shellcheck source=scripts/lib/monitor-status.sh
source "${SCRIPT_DIR}/lib/monitor-status.sh"
# shellcheck source=scripts/lib/monitor-report.sh
source "${SCRIPT_DIR}/lib/monitor-report.sh"
# shellcheck source=scripts/lib/tls-certificate-probe.sh
source "${SCRIPT_DIR}/lib/tls-certificate-probe.sh"
# shellcheck source=scripts/lib/load-env-file-without-eval.sh
source "${SCRIPT_DIR}/lib/load-env-file-without-eval.sh"
# shellcheck source=scripts/lib/backup-manifest.sh
source "${SCRIPT_DIR}/lib/backup-manifest.sh"

mkdir -p "$(dirname "$LOG_FILE")"

# Snapshot the caller's deploy/rollback signals before .env loads: only deploy.sh
# may make the scheduler result log-only (.env may still set CHECK_RELEASE_IDENTITY
# for its other uses). The snapshot name itself is protected from .env below.
if [ -n "${MONITOR_EXPECTED_RELEASE_SHA:-}" ] || [ "${CHECK_RELEASE_IDENTITY:-true}" != true ]; then
    MONITOR_SCHEDULER_LOG_ONLY=true
else
    MONITOR_SCHEDULER_LOG_ONLY=false
fi

if [ -f "${PROJECT_DIR}/.env" ]; then
    load_env_file_without_eval "${PROJECT_DIR}/.env" \
        'LOG_FILE MONITOR_EXPECTED_RELEASE_SHA MONITOR_EXPECTED_BACKEND_IMAGE_ID MONITOR_EXPECTED_WORKER_IMAGE_ID MONITOR_EXPECTED_FRONTEND_IMAGE_ID MONITOR_SCHEDULER_LOG_ONLY'
fi

APP_DOMAIN="${APP_DOMAIN:-localhost}"
APP_URL="${APP_URL:-https://app.${APP_DOMAIN}}"
LANDING_URL="${LANDING_URL:-https://${APP_DOMAIN}}"
SERVICE_WORKER_PATH="${SERVICE_WORKER_PATH:-/sw-network-only-v4.js}"
CHECK_SERVICE_WORKER="${CHECK_SERVICE_WORKER:-true}"
CHECK_LANDING="${CHECK_LANDING:-true}"
CHECK_RELEASE_IDENTITY="${CHECK_RELEASE_IDENTITY:-true}"
MONITOR_EXPECTED_RELEASE_SHA="${MONITOR_EXPECTED_RELEASE_SHA:-}"
MONITOR_EXPECTED_BACKEND_IMAGE_ID="${MONITOR_EXPECTED_BACKEND_IMAGE_ID:-}"
MONITOR_EXPECTED_WORKER_IMAGE_ID="${MONITOR_EXPECTED_WORKER_IMAGE_ID:-}"
MONITOR_EXPECTED_FRONTEND_IMAGE_ID="${MONITOR_EXPECTED_FRONTEND_IMAGE_ID:-}"
NODE_ENV="${NODE_ENV:-development}"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
BACKUP_MAX_AGE_SECONDS="${BACKUP_MAX_AGE_SECONDS:-93600}"
WAL_ARCHIVE_MAX_AGE_SECONDS="${WAL_ARCHIVE_MAX_AGE_SECONDS:-3900}"
PITR_LOCAL_MAX_AGE_SECONDS="${PITR_LOCAL_MAX_AGE_SECONDS:-93600}"
WAL_SPOOL_MAX_BYTES="${WAL_SPOOL_MAX_BYTES:-10737418240}"
QUEUE_WAITING_MAX="${QUEUE_WAITING_MAX:-200}"
QUEUE_FAILED_MAX="${QUEUE_FAILED_MAX:-10}"
QUEUE_OLDEST_MAX_AGE_SECONDS="${QUEUE_OLDEST_MAX_AGE_SECONDS:-900}"
CLAMAV_MAX_SIGNATURE_AGE_HOURS="${CLAMAV_MAX_SIGNATURE_AGE_HOURS:-72}"
SENDGRID_MONITOR_MAX_AGE_SECONDS="${SENDGRID_MONITOR_MAX_AGE_SECONDS:-900}"
TLS_MIN_VALID_SECONDS="${TLS_MIN_VALID_SECONDS:-604800}"
TLS_CONNECT_TIMEOUT_SECONDS="${TLS_CONNECT_TIMEOUT_SECONDS:-12}"
MONITOR_LOCAL_PROBE_TIMEOUT_SECONDS="${MONITOR_LOCAL_PROBE_TIMEOUT_SECONDS:-15}"
ALERT_EMAIL_TO="${ALERT_EMAIL_TO:-}"
ALERT_REPEAT_INTERVAL_SECONDS="${ALERT_REPEAT_INTERVAL_SECONDS:-7200}"
if [ "$NODE_ENV" = production ]; then
    ALERT_EMAIL_REQUIRED="${ALERT_EMAIL_REQUIRED:-true}"
    SENTRY_PROBE_REQUIRED="${SENTRY_PROBE_REQUIRED:-true}"
    INDEPENDENT_UPTIME_REQUIRED="${INDEPENDENT_UPTIME_REQUIRED:-true}"
else
    ALERT_EMAIL_REQUIRED="${ALERT_EMAIL_REQUIRED:-false}"
    SENTRY_PROBE_REQUIRED="${SENTRY_PROBE_REQUIRED:-false}"
    INDEPENDENT_UPTIME_REQUIRED="${INDEPENDENT_UPTIME_REQUIRED:-false}"
fi
TIMESTAMP=$(date '+%Y-%m-%d %H:%M:%S')

command -v flock >/dev/null 2>&1 || { echo 'flock is required for monitor serialization.' >&2; exit 1; }
exec 9>"${PROJECT_DIR}/logs/.monitor.lock"
flock -n 9 || { echo 'Another production monitor run is active.' >&2; exit 75; }

# Failed-check lines of this run (also written from check subshells); they form
# the alert signature, so a repeat of the same outage is not mailed every run.
# If mktemp fails the file stays empty: no signature, so every failure is mailed as before.
FAILED_CHECKS_FILE=$(mktemp "${TMPDIR:-/tmp}/neryth-monitor-failed.XXXXXX" 2>/dev/null) || FAILED_CHECKS_FILE=""
trap '[ -z "$FAILED_CHECKS_FILE" ] || rm -f -- "$FAILED_CHECKS_FILE"' EXIT

log() {
    case "$1" in "❌"*) [ -z "$FAILED_CHECKS_FILE" ] || printf '%s\n' "$1" >> "$FAILED_CHECKS_FILE" ;; esac
    echo "[${TIMESTAMP}] $1" | tee -a "$LOG_FILE"
}

run_monitor_local_probe() {
    bash "${SCRIPT_DIR}/lib/run-bounded-command.sh" \
        "$MONITOR_LOCAL_PROBE_TIMEOUT_SECONDS" "$@"
}

# Check the core runtime containers. Scanner availability is a separate
# readiness boundary because malware scanning may fail closed while the public
# frontend and API remain reachable.
check_containers() {
    local unhealthy=0
    local state
    local health
    local status

    for service in db redis backend worker frontend; do
        status=$(run_monitor_local_probe docker compose -f "$COMPOSE_FILE" ps "$service" --format '{{.State}}|{{.Health}}' 2>/dev/null || true)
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

check_clamav_container() {
    local status state health
    status=$(run_monitor_local_probe docker compose -f "$COMPOSE_FILE" ps clamav --format '{{.State}}|{{.Health}}' 2>/dev/null || true)
    status="${status:-not-running|}"
    state="${status%%|*}"
    health="${status#*|}"

    if [ "$state" != running ] || [ "$health" != healthy ]; then
        log "❌ clamav: state=${state}, health=${health:-missing}"
        return 1
    fi
    log "✅ clamav: state=${state}, health=${health}"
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
# healthy, and proves that every published legal route is reachable.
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
    local legal_path
    local legal_response
    local legal_status
    local legal_content_type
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
        || [ -z "$ALERT_EMAIL_TO" ] \
        || ! grep -Fxq "Contact: mailto:${ALERT_EMAIL_TO}" <<<"$security_body" \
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

    for legal_path in \
        /tr/gizlilik/ /tr/kullanim-kosullari/ /tr/cerez-politikasi/ /tr/iade-politikasi/ /tr/guvenlik/ /tr/dpa/ \
        /en/privacy/ /en/terms/ /en/cookies/ /en/refunds/ /en/security/ /en/dpa/; do
        legal_response=$(curl --silent --show-error --output /dev/null \
            --write-out '%{http_code}|%{content_type}' --max-time 10 \
            "${base}${legal_path}" 2>/dev/null || true)
        legal_status="${legal_response%%|*}"
        legal_content_type="${legal_response#*|}"
        if [ "$legal_status" != "200" ] || [[ ! "$legal_content_type" =~ text/html ]]; then
            log "❌ Landing legal route ${legal_path}: expected HTML 200, got HTTP ${legal_status:-000}, type=${legal_content_type:-missing}"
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

    log "✅ Landing TR/EN, security contact, cache policy, legal routes, and 404/405 security headers: OK"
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
        QUEUE_FAILED_MAX QUEUE_OLDEST_MAX_AGE_SECONDS CLAMAV_MAX_SIGNATURE_AGE_HOURS SENDGRID_MONITOR_MAX_AGE_SECONDS ALERT_REPEAT_INTERVAL_SECONDS TLS_MIN_VALID_SECONDS TLS_CONNECT_TIMEOUT_SECONDS MONITOR_LOCAL_PROBE_TIMEOUT_SECONDS; do
        if ! is_positive_integer "${!name}"; then
            log "❌ Monitor configuration: ${name} must be a positive integer"
            return 1
        fi
    done
    for name in CHECK_SERVICE_WORKER CHECK_LANDING CHECK_RELEASE_IDENTITY; do
        if [[ ! "${!name}" =~ ^(true|false)$ ]]; then
            log "❌ Monitor configuration: ${name} must be true or false"
            return 1
        fi
    done
    if [[ ! "$SENTRY_PROBE_REQUIRED" =~ ^(true|false)$ ]]; then
        log "❌ Monitor configuration: SENTRY_PROBE_REQUIRED must be true or false"
        return 1
    fi
    if [ "$NODE_ENV" = production ]; then
        for name in ALERT_EMAIL_REQUIRED INDEPENDENT_UPTIME_REQUIRED; do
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
    if [ -n "$MONITOR_EXPECTED_RELEASE_SHA" ]; then
        [[ "$MONITOR_EXPECTED_RELEASE_SHA" =~ ^[a-f0-9]{40}$ ]] || {
            log "❌ Release identity: transition SHA is invalid"
            return 1
        }
        for image_id in \
            "$MONITOR_EXPECTED_BACKEND_IMAGE_ID" \
            "$MONITOR_EXPECTED_WORKER_IMAGE_ID" \
            "$MONITOR_EXPECTED_FRONTEND_IMAGE_ID"; do
            [[ "$image_id" =~ ^sha256:[a-f0-9]{64}$ ]] || {
                log "❌ Release identity: transition image identity is invalid"
                return 1
            }
        done
        current_sha=$(git -C "$PROJECT_DIR" rev-parse HEAD 2>/dev/null || true)
        [ "$current_sha" = "$MONITOR_EXPECTED_RELEASE_SHA" ] || {
            log "❌ Release identity: repository HEAD does not match transition SHA"
            return 1
        }
        for service in backend worker frontend; do
            container_id=$(run_monitor_local_probe docker compose -f "$COMPOSE_FILE" ps -q "$service" 2>/dev/null || true)
            [ -n "$container_id" ] || { log "❌ Release identity: ${service} container missing"; return 1; }
            image_id=$(run_monitor_local_probe docker inspect --format '{{.Image}}' "$container_id" 2>/dev/null || true)
            case "$service" in
                backend) marker_image="$MONITOR_EXPECTED_BACKEND_IMAGE_ID" ;;
                worker) marker_image="$MONITOR_EXPECTED_WORKER_IMAGE_ID" ;;
                frontend) marker_image="$MONITOR_EXPECTED_FRONTEND_IMAGE_ID" ;;
            esac
            [ "$image_id" = "$marker_image" ] || {
                log "❌ Release identity: ${service} transition image digest mismatch"
                return 1
            }
        done
        log "✅ Release identity: exact transition SHA and container image digests match"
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
        container_id=$(run_monitor_local_probe docker compose -f "$COMPOSE_FILE" ps -q "$service" 2>/dev/null || true)
        [ -n "$container_id" ] || { log "❌ Release identity: ${service} container missing"; return 1; }
        image_id=$(run_monitor_local_probe docker inspect --format '{{.Image}}' "$container_id" 2>/dev/null || true)
        marker_image=$(jq -er --arg service "$service" '.images[$service] | select(type == "string" and test("^sha256:[a-f0-9]{64}$"))' \
            "${STATE_DIR}/release-image-digests.json" 2>/dev/null || true)
        if [ "$image_id" != "$marker_image" ]; then
            log "❌ Release identity: ${service} image digest mismatch"
            return 1
        fi
    done
    log "✅ Release identity: exact SHA and container image digests match"
}

check_tls_certificate() (
    local host certificate
    host="${APP_URL#*://}"
    host="${host%%/*}"
    host="${host%%:*}"
    [[ "$host" =~ ^[A-Za-z0-9.-]+$ ]] || { log "❌ TLS: unsafe application host"; return 1; }
    certificate=$(mktemp "${TMPDIR:-/tmp}/neryth-cert.XXXXXX")
    trap 'rm -f -- "$certificate"' EXIT HUP INT TERM
    if ! retrieve_tls_certificate_bounded "$host" "$certificate" "$TLS_CONNECT_TIMEOUT_SECONDS" 2; then
        log "❌ TLS: certificate could not be retrieved"
        return 1
    fi
    if ! run_monitor_local_probe openssl x509 -checkend "$TLS_MIN_VALID_SECONDS" -noout -in "$certificate" >/dev/null 2>&1; then
        log "❌ TLS: certificate expires inside configured safety window"
        return 1
    fi
    log "✅ TLS: certificate validity window is healthy"
)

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

check_owner_mac_marker_contract() {
    local path=$1
    local owner mode link_count marker_kind

    owner=$(stat -c '%u' "$path" 2>/dev/null || true)
    mode=$(stat -c '%a' "$path" 2>/dev/null || true)
    link_count=$(stat -c '%h' "$path" 2>/dev/null || true)
    if [ "$owner" != "$(id -u)" ] || [ "$mode" != 600 ] || [ "$link_count" != 1 ]; then
        log "❌ Owner-Mac off-site backup: marker ownership or mode is unsafe"
        return 1
    fi
    if ! jq -e \
        '.version == 2
          and .offsite_committed == true
          and .offsite_provider == "owner-mac-encrypted-pull"
          and .owner_mac_recovery_ack.version == 1
          and .owner_mac_recovery_ack.identity == "neryth-owner-mac-backup"
          and .owner_mac_recovery_ack.namespace == "neryth-owner-mac-recovery-ack-v1"' \
        "$path" >/dev/null 2>&1; then
        log "❌ Owner-Mac off-site backup: marker contract is invalid"
        return 1
    fi
    marker_kind=latest
    [ "$path" != "${STATE_DIR}/last-offsite-backup.json" ] || marker_kind=durable
    if ! verify_owner_mac_recovery_evidence "$marker_kind" >/dev/null; then
        log "❌ Owner-Mac off-site backup: signed acknowledgement verification failed"
        return 1
    fi
}

check_owner_mac_backup_freshness() {
    local latest_marker="${STATE_DIR}/last-backup.json"
    local offsite_marker="${STATE_DIR}/last-offsite-backup.json"

    if [ -L "$offsite_marker" ]; then
        log "❌ Owner-Mac off-site backup: freshness marker is symlinked"
        return 1
    fi
    if [ -f "$offsite_marker" ]; then
        check_owner_mac_marker_contract "$offsite_marker" || return 1
        check_freshness_marker "Owner-Mac off-site backup" \
            "$offsite_marker" "$BACKUP_MAX_AGE_SECONDS" true || return 1
    elif jq -e \
        '.offsite_committed == true and .offsite_provider == "owner-mac-encrypted-pull"
          and .owner_mac_recovery_ack.version == 1
          and .owner_mac_recovery_ack.identity == "neryth-owner-mac-backup"
          and .owner_mac_recovery_ack.namespace == "neryth-owner-mac-recovery-ack-v1"' \
        "$latest_marker" >/dev/null 2>&1; then
        # Compatibility for the first monitor run after upgrading from the
        # single-marker contract. The next idempotent pull repairs the durable
        # off-site marker without downloading the set again.
        check_owner_mac_marker_contract "$latest_marker" || return 1
        check_freshness_marker "Owner-Mac off-site backup" \
            "$latest_marker" "$BACKUP_MAX_AGE_SECONDS" true || return 1
        log "ℹ️  Owner-Mac off-site backup: legacy marker fallback active"
    else
        log "❌ Owner-Mac off-site backup: committed recovery marker missing"
        return 1
    fi

    if jq -e \
        '.offsite_committed == false and .offsite_provider == "owner-mac-pull-pending"' \
        "$latest_marker" >/dev/null 2>&1; then
        log "ℹ️  Scheduled backup: latest set is awaiting the bounded owner-Mac pull"
    fi
}

redis_command() {
    run_monitor_local_probe docker compose -f "$COMPOSE_FILE" exec -T redis \
        sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --raw "$@"' sh "$@" 2>/dev/null
}

check_queue_lag() {
    local queue waiting failed first_id last_id first_ts last_ts oldest_ts now_ms age_seconds
    now_ms=$(($(date -u +%s) * 1000))
    for queue in document-processing document-malware-scan pdf-generation; do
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

check_clamav_signatures() {
    local version signature_date signature_epoch now_epoch max_age_seconds age_seconds
    if [[ ! "$CLAMAV_MAX_SIGNATURE_AGE_HOURS" =~ ^[0-9]+$ ]] \
        || [ "$CLAMAV_MAX_SIGNATURE_AGE_HOURS" -le 0 ]; then
        log "❌ ClamAV: invalid signature age configuration"
        return 1
    fi
    version=$(run_monitor_local_probe docker compose -f "$COMPOSE_FILE" exec -T clamav clamdscan --version 2>/dev/null || true)
    if [[ ! "$version" =~ ^ClamAV[[:space:]]+[^/]+/[0-9]+/(.+)$ ]]; then
        log "❌ ClamAV: engine/signature version unavailable"
        return 1
    fi
    signature_date="${BASH_REMATCH[1]}"
    signature_epoch=$(date -u -d "$signature_date" +%s 2>/dev/null || true)
    [[ "$signature_epoch" =~ ^[0-9]+$ ]] || { log "❌ ClamAV: invalid signature timestamp"; return 1; }
    now_epoch=$(date -u +%s)
    max_age_seconds=$((CLAMAV_MAX_SIGNATURE_AGE_HOURS * 3600))
    age_seconds=$((now_epoch - signature_epoch))
    if [ "$age_seconds" -lt -300 ] || [ "$age_seconds" -gt "$max_age_seconds" ]; then
        log "❌ ClamAV: signatures are stale (${age_seconds}s)"
        return 1
    fi
    log "✅ ClamAV: engine and signatures are current (${age_seconds}s)"
}

check_sendgrid_monitor_freshness() {
    local result ready age
    if [ "${SENDGRID_EVENT_WEBHOOK_ENABLED:-false}" != true ] \
        && [ "${SENDGRID_INVITATION_SMTP_ENABLED:-false}" != true ]; then
        log "ℹ️  SendGrid monitor: provider disabled"
        return 0
    fi
    result=$(run_monitor_local_probe docker compose -f "$COMPOSE_FILE" exec -T db \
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

# A refused or ambiguous submission ends DEAD_LETTER or QUARANTINED and nobody is told (a password
# reset answers "queued" either way), so any such e-mail row of the last 24 hours is a failure:
# - QUARANTINED: the submission result is unknown (includes the recipient-lock timeout);
# - DEAD_LETTER on a submission failure (EMAIL_*, *SUBMISSION_FAILED, *INTERNAL_FAILURE), a missing
#   secret (JWT_SECRET_REQUIRED*) or a row the sender refused as malformed (INVALID_*, *_INVALID: e.g.
#   an operator notice whose admin origin drifted, so that notice is lost);
# - a mail that never left because its transport is off (SENDGRID_INVITATION_SENDER_DISABLED and the
#   other transport-unavailable codes): those stay PENDING and are retried, never dead-lettered.
# Not counted: the recipient-lock codes (the row stays PENDING and is sent on a later drain), an
# expired, superseded or already-confirmed action, a recipient who left or lost access, a missing
# address, the deliberate EMAIL_COMPLAINT_SUPPRESSED and SECURITY_ACTION_SUPERSEDED_OR_INVALID (a newer
# action replaced this one).
check_email_delivery_failures() {
    local count
    count=$(run_monitor_local_probe docker compose -f "$COMPOSE_FILE" exec -T db \
        psql -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" -At -c \
        "SELECT count(*) FROM \"notification_outbox\" WHERE \"channel\" = 'EMAIL' AND \"createdAt\" >= CURRENT_TIMESTAMP - INTERVAL '24 hours' AND (\"status\" = 'QUARANTINED' OR (\"status\" = 'DEAD_LETTER' AND \"lastError\" ~ '^(EMAIL_|INVALID_|JWT_SECRET_REQUIRED)|(SUBMISSION_FAILED|INTERNAL_FAILURE|_INVALID)\$' AND \"lastError\" NOT IN ('EMAIL_COMPLAINT_SUPPRESSED', 'SECURITY_ACTION_SUPERSEDED_OR_INVALID')) OR (\"status\" IN ('PENDING', 'DEAD_LETTER') AND \"lastError\" IN ('SENDGRID_INVITATION_SENDER_DISABLED', 'SENDGRID_INVITATION_SMTP_UNAVAILABLE', 'INVITATION_SMTP_UNAVAILABLE', 'SENDGRID_INVITATION_CORRELATION_INVALID')));" \
        2>/dev/null) || { log "❌ E-mail delivery: outbox counts unavailable"; return 1; }
    [[ "$count" =~ ^[0-9]+$ ]] || { log "❌ E-mail delivery: outbox counts unavailable"; return 1; }
    if [ "$count" -gt 0 ]; then
        log "❌ E-mail delivery: ${count} e-mail(s) of the last 24 hours not delivered (dead-lettered, quarantined or held by a disabled transport)"
        return 1
    fi
    log "✅ E-mail delivery: every e-mail of the last 24 hours was delivered or is still being retried"
}

# pg-boss runs inside the API process and a failed start is only logged, so judge
# the scheduler by its own history: every scheduled job needs a completed run
# within its cron period plus slack. pg-boss rewrites pgboss.schedule.updated_on
# on every successful start, so a job registered inside its window counts as
# fresh (first enablement, writes re-enabled, a newly added job). Keep the list
# in step with JOBS in backend/src/services/jobQueue.ts (monitor-status.test.cjs
# enforces it).
check_job_scheduler() {
    local result name max_age row age last stale=0
    if [ "${CUTOVER_WRITE_MODE:-blocked}" != enabled ]; then
        log "ℹ️  Job scheduler: quiesced while CUTOVER_WRITE_MODE=${CUTOVER_WRITE_MODE:-blocked}"
        return 0
    fi
    result=$(run_monitor_local_probe docker compose -f "$COMPOSE_FILE" exec -T db \
        psql -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" -AtF '|' -c \
        "SELECT s.name, EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - GREATEST(s.updated_on, c.last_ok)))::bigint, COALESCE(f.state::text, 'none') FROM pgboss.schedule s LEFT JOIN LATERAL (SELECT max(completed_on) AS last_ok FROM pgboss.job WHERE name = s.name AND state = 'completed') c ON true LEFT JOIN LATERAL (SELECT state FROM pgboss.job WHERE name = s.name AND state IN ('completed', 'failed') ORDER BY completed_on DESC LIMIT 1) f ON true;" \
        2>/dev/null) || { log "❌ Job scheduler: pg-boss job history unavailable"; return 1; }
    while read -r name max_age; do
        row=$(awk -F'|' -v job="$name" '$1 == job { print $2 "|" $3 }' <<< "$result")
        age="${row%%|*}"
        last="${row#*|}"
        # A terminal failure (pg-boss sets completed_on, keeps it 7 days) is never
        # excused by the registration grace: restarts must not hide a nightly failure.
        if [ "$last" = failed ]; then
            log "❌ Job scheduler: ${name} failed on its latest finished run"
            stale=1
        elif [[ ! "$age" =~ ^[0-9]+$ ]] || [ "$age" -gt "$max_age" ]; then
            log "❌ Job scheduler: ${name} has no successful run or fresh registration in the last ${max_age}s"
            stale=1
        fi
    done <<'JOBS'
maintenance-notifications 25200
work-order-generation 93600
procurement-outbox-drain 900
sendgrid-deliverability-monitor 900
sendgrid-daily-escalation 93600
storage-deletion-reconcile 900
subscription-lifecycle-reconcile 7200
self-service-verification-commands 900
error-tracking-retention 93600
certificate-survey-expiry 93600
JOBS
    [ "$stale" -eq 0 ] || return 1
    log "✅ Job scheduler: every scheduled job ran within its window"
}

# Probe URLs can carry provider secrets. Put them in a short-lived owner-only
# curl config so they never appear in the process argument list or monitor log.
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

check_sentry_probe() {
    if [ -z "${SENTRY_PROBE_URL:-}" ]; then
        if [ "$SENTRY_PROBE_REQUIRED" = true ]; then
            log "❌ Sentry probe: required URL is missing"
            return 1
        fi
        log "ℹ️  Sentry probe: optional probe not configured"
        return 0
    fi
    if ! curl_secret_url "$SENTRY_PROBE_URL"; then
        log "❌ Sentry probe: failed"
        return 1
    fi
    log "✅ Sentry probe: OK"
}

# Alert throttling: the same failure signature is mailed at most once per
# ALERT_REPEAT_INTERVAL_SECONDS; a changed signature is mailed at once and the
# state is cleared when every check is green. Any doubt about the state file
# (missing, unsafe, unreadable, unwritable) means the alert is sent.
alert_state_file() {
    printf '%s\n' "${STATE_DIR}/last-failure-alert"
}

# Digits are masked so ages, counters and ports do not change the signature.
alert_signature() {
    sed -E 's/[0-9]+/N/g' "$FAILED_CHECKS_FILE" | LC_ALL=C sort -u | sha256sum | cut -d' ' -f1
}

alert_is_suppressed() {
    local signature="$1" file last_epoch last_signature age
    file=$(alert_state_file)
    [ -d "$STATE_DIR" ] && [ ! -L "$STATE_DIR" ] || return 1
    [ -f "$file" ] && [ ! -L "$file" ] || return 1
    [ "$(stat -c '%u' "$file" 2>/dev/null || true)" = "$(id -u)" ] || return 1
    [ "$(stat -c '%a' "$file" 2>/dev/null || true)" = 600 ] || return 1
    [ "$(stat -c '%h' "$file" 2>/dev/null || true)" = 1 ] || return 1
    { read -r last_epoch && read -r last_signature; } < "$file" || return 1
    [[ "$last_epoch" =~ ^[0-9]+$ ]] || return 1
    [ "$last_signature" = "$signature" ] || return 1
    age=$(($(date -u +%s) - last_epoch))
    [ "$age" -ge 0 ] && [ "$age" -lt "$ALERT_REPEAT_INTERVAL_SECONDS" ]
}

alert_record_sent() {
    local signature="$1" temp
    [ -d "$STATE_DIR" ] && [ ! -L "$STATE_DIR" ] || return 1
    temp=$(mktemp "${STATE_DIR}/.last-failure-alert.XXXXXX") || return 1
    printf '%s\n%s\n' "$(date -u +%s)" "$signature" > "$temp" || { rm -f -- "$temp"; return 1; }
    chmod 600 "$temp" || { rm -f -- "$temp"; return 1; }
    mv -f -- "$temp" "$(alert_state_file)" || { rm -f -- "$temp"; return 1; }
}

alert_state_clear() {
    rm -f -- "$(alert_state_file)"
}

send_failure_alert() {
    local issue_count="$1" new_failures="${2:-}" subject="Neryth production monitor failure" signature extra=""
    # Registry keys only (checked by monitor-report.sh); the details live behind the admin sign-in.
    [ -z "$new_failures" ] || extra=" New failure: ${new_failures//,/, }. Details: https://admin.${APP_DOMAIN}/admin/system"
    if [ -z "$ALERT_EMAIL_TO" ]; then
        [ "$ALERT_EMAIL_REQUIRED" != true ] || log "❌ Alert delivery: ALERT_EMAIL_TO is required"
        return 1
    fi
    if [[ ! "$ALERT_EMAIL_TO" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]; then
        log "❌ Alert delivery: configured address is invalid"
        return 1
    fi
    signature=""
    if [ -n "$FAILED_CHECKS_FILE" ]; then
        signature=$(alert_signature)
        if alert_is_suppressed "$signature"; then
            log "ℹ️  Alert delivery: same failure signature already mailed within ${ALERT_REPEAT_INTERVAL_SECONDS}s; not repeated"
            return 0
        fi
    fi
    if command -v mail >/dev/null 2>&1; then
        printf 'Neryth monitor detected %s issue(s) at %s. Review the owner-only monitor log.%s\n' \
            "$issue_count" "$TIMESTAMP" "$extra" | mail -s "$subject" "$ALERT_EMAIL_TO"
    elif command -v sendmail >/dev/null 2>&1; then
        printf 'To: %s\nSubject: %s\n\nNeryth monitor detected %s issue(s) at %s. Review the owner-only monitor log.%s\n' \
            "$ALERT_EMAIL_TO" "$subject" "$issue_count" "$TIMESTAMP" "$extra" | sendmail -t
    else
        log "❌ Alert delivery: no local mail transport is installed"
        return 1
    fi
    log "✅ Alert delivery: failure notification accepted by local mail transport"
    [ -z "$signature" ] || alert_record_sent "$signature" || log "⚠️  Alert delivery: throttle state could not be written; next run will alert again"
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

# Main. Public availability failures increment both counters. Operational,
# security, queue, telemetry and data-protection failures increment readiness
# only, so the monitor still exits non-zero without falsely claiming the site
# itself is down.
log "=== Health Check ==="
rm -f -- "${STATE_DIR}/last-monitor-success.json"

monitor_status_reset
check_numeric_configuration || monitor_record_readiness_failure
check_containers || monitor_record_readiness_failure
check_clamav_container || monitor_record_readiness_failure
if [ "$CHECK_RELEASE_IDENTITY" = true ]; then
    check_release_identity || monitor_record_readiness_failure
else
    log "ℹ️  Release identity: skipped for exact rollback compatibility"
fi
check_api || monitor_record_availability_failure
check_frontend || monitor_record_availability_failure
if [ "$CHECK_LANDING" = "true" ]; then
    check_landing || monitor_record_availability_failure
else
    log "ℹ️  Landing checks: skipped for rollback compatibility"
fi
if [ "$CHECK_SERVICE_WORKER" = "true" ]; then
    check_service_worker || monitor_record_availability_failure
else
    log "ℹ️  Service worker cache policy: skipped for rollback compatibility"
fi
check_disk || monitor_record_readiness_failure
check_memory || monitor_record_readiness_failure
check_tls_certificate || monitor_record_availability_failure
check_queue_lag || monitor_record_readiness_failure
check_clamav_signatures || monitor_record_readiness_failure
check_sendgrid_monitor_freshness || monitor_record_readiness_failure
check_email_delivery_failures || monitor_record_readiness_failure
# Deploy gates (expected SHA) and the rollback gate (no release identity) must
# not roll back or block on a scheduler the previous release already left stale.
# Decided by the pre-.env snapshot, never by values .env can set.
if [ "$MONITOR_SCHEDULER_LOG_ONLY" = false ]; then
    check_job_scheduler || monitor_record_readiness_failure
else
    check_job_scheduler || log "ℹ️  Job scheduler: reported only during deploy transition or rollback"
fi
if [ "${BACKUP_OFFSITE_MODE:-b2}" = owner-mac-pull ]; then
    check_owner_mac_backup_freshness || monitor_record_readiness_failure
    log "ℹ️  WAL provider archive: disabled by zero-cost owner-Mac recovery policy"
else
    check_freshness_marker "Scheduled backup" "${STATE_DIR}/last-backup.json" "$BACKUP_MAX_AGE_SECONDS" true || monitor_record_readiness_failure
    check_freshness_marker "WAL archive" "${STATE_DIR}/last-wal-archive.json" "$WAL_ARCHIVE_MAX_AGE_SECONDS" false || monitor_record_readiness_failure
fi
if [ -z "$MONITOR_EXPECTED_RELEASE_SHA" ]; then
    check_local_pitr_rotation || monitor_record_readiness_failure
else
    log "ℹ️  Local PITR rotation: skipped during deploy transition"
fi
check_sentry_probe || monitor_record_readiness_failure

if [ "$availability_errors" -eq 0 ]; then
    if send_uptime_heartbeat; then
        log "APPLICATION_UP: public application checks passed"
    else
        log "⚠️  Independent uptime handoff failed"
        monitor_record_readiness_failure
    fi
else
    log "APPLICATION_DOWN: ${availability_errors} public availability check(s) failed"
fi

monitor_report_to_panel

if [ "$readiness_errors" -gt 0 ]; then
    if [ "$availability_errors" -eq 0 ]; then
        log "DATA_PROTECTION_DEGRADED: application is up; ${readiness_errors} readiness check(s) failed"
    fi
    log "⚠️  ${readiness_errors} issue(s) detected!"
    # The panel holds this run's result: mail only a failure that is new. Without it, mail as before.
    if [ "$PANEL_INGEST" != ok ]; then
        send_failure_alert "$readiness_errors" || true
    elif [ -n "$PANEL_NEW_FAILURES" ]; then
        send_failure_alert "$readiness_errors" "$PANEL_NEW_FAILURES" || true
    else
        log "ℹ️  System status: no new failure; the panel shows it, no mail"
    fi
    exit 1
else
    if [ -n "$MONITOR_EXPECTED_RELEASE_SHA" ]; then
        log "ℹ️  Transition health passed; durable release marker is committed by deploy.sh"
    else
        if ! write_monitor_success_marker; then
            log "⚠️  Monitor success evidence could not be committed"
            [ -z "$FAILED_CHECKS_FILE" ] || printf '%s\n' "❌ Monitor success evidence could not be committed" >> "$FAILED_CHECKS_FILE"
            send_failure_alert 1 || true
            exit 1
        fi
    fi
    alert_state_clear
    log "✅ All checks passed"
    exit 0
fi
