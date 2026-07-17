#!/bin/bash
# deploy.sh — Production deployment script for Neryth
# Usage: ./scripts/deploy.sh --expected-sha <full-sha> [--branch <branch>] [--skip-backup]
#   --expected-sha Deploy only this exact, previously tested commit (required)
#   --branch      Deploy this branch (defaults to the currently checked-out branch)
#   --skip-backup Skip the pre-deploy backup (intended only when one was just taken)

set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
# shellcheck source=scripts/lib/deploy-rollback.sh
source "${SCRIPT_DIR}/lib/deploy-rollback.sh"
SKIP_BACKUP=false
DEPLOY_BRANCH="${DEPLOY_BRANCH:-}"
EXPECTED_SHA="${DEPLOY_EXPECTED_SHA:-}"
OLD_SHA="unknown"
NEW_SHA="unknown"
IMAGES_SNAPSHOTTED=false
APP_REPLACEMENT_ATTEMPTED=false
DEPLOY_COMMITTED=false
BACKEND_IMAGE_ID=""
BACKEND_IMAGE_REF=""
BACKEND_ROLLBACK_IMAGE_REF=""
WORKER_IMAGE_ID=""
WORKER_IMAGE_REF=""
WORKER_ROLLBACK_IMAGE_REF=""
FRONTEND_IMAGE_ID=""
FRONTEND_IMAGE_REF=""
FRONTEND_ROLLBACK_IMAGE_REF=""
ROLLBACK_TAG_SHA=""
ROLLBACK_COMPOSE_OVERRIDE=""
ROLLBACK_COMPOSE_OVERRIDE_STAGING=""
RUNNING_RELEASE_SHA="unknown"
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
DEPLOYED_SHA_FILE="${STATE_DIR}/deployed-sha"
CLOUDFLARE_AUTH_FILE=""

cleanup_rollback_compose_override() {
    if [ -n "$ROLLBACK_COMPOSE_OVERRIDE_STAGING" ]; then
        rm -f -- "$ROLLBACK_COMPOSE_OVERRIDE_STAGING"
        ROLLBACK_COMPOSE_OVERRIDE_STAGING=""
    fi
    if [ -n "$ROLLBACK_COMPOSE_OVERRIDE" ]; then
        rm -f -- "$ROLLBACK_COMPOSE_OVERRIDE"
        ROLLBACK_COMPOSE_OVERRIDE=""
    fi
}

cleanup_deploy_temp_files() {
    if [ -n "$CLOUDFLARE_AUTH_FILE" ]; then
        rm -f -- "$CLOUDFLARE_AUTH_FILE"
        CLOUDFLARE_AUTH_FILE=""
    fi
    cleanup_rollback_compose_override
}

trap cleanup_deploy_temp_files EXIT

usage() {
    sed -n '2,7p' "$0" | sed 's/^# //'
    echo "Environment: PREVIOUS_RELEASE_SHA=<full-sha> is required for the first script-bootstrap deploy."
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --expected-sha)
            if [ "$#" -lt 2 ]; then
                echo "❌ --expected-sha requires a full commit SHA."
                usage
                exit 2
            fi
            EXPECTED_SHA="$2"
            shift 2
            ;;
        --branch)
            if [ "$#" -lt 2 ]; then
                echo "❌ --branch requires a branch name."
                usage
                exit 2
            fi
            DEPLOY_BRANCH="$2"
            shift 2
            ;;
        --skip-backup)
            SKIP_BACKUP=true
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "❌ Unknown argument: $1"
            usage
            exit 2
            ;;
    esac
done

current_service_image() {
    local service="$1"
    local container_id

    container_id=$(docker compose -f "$COMPOSE_FILE" ps -q "$service" 2>/dev/null || true)
    [ -n "$container_id" ] || return 1
    docker inspect --format '{{.Image}}' "$container_id"
}

verify_image_ref_id() {
    local image_ref="$1"
    local expected_id="$2"
    local actual_id

    actual_id="$(docker image inspect --format '{{.Id}}' "$image_ref" 2>/dev/null)" || return 1
    [ "$actual_id" = "$expected_id" ]
}

prepare_rollback_compose_override() {
    ROLLBACK_COMPOSE_OVERRIDE="${STATE_DIR}/rollback-compose-${ROLLBACK_TAG_SHA}-$$.json"
    ROLLBACK_COMPOSE_OVERRIDE_STAGING="${ROLLBACK_COMPOSE_OVERRIDE}.tmp"

    if ! (
        umask 077
        set -o noclobber
        : > "$ROLLBACK_COMPOSE_OVERRIDE"
    ) || ! chmod 600 "$ROLLBACK_COMPOSE_OVERRIDE"; then
        echo "Could not create the owner-only rollback Compose override path." >&2
        cleanup_rollback_compose_override
        return 1
    fi

    if ! write_rollback_compose_override \
        "$ROLLBACK_COMPOSE_OVERRIDE" \
        "$ROLLBACK_COMPOSE_OVERRIDE_STAGING" \
        "$BACKEND_ROLLBACK_IMAGE_REF" \
        "$WORKER_ROLLBACK_IMAGE_REF" \
        "$FRONTEND_ROLLBACK_IMAGE_REF"; then
        cleanup_rollback_compose_override
        return 1
    fi
}

wait_for_health() {
    local label="$1"
    local attempts="${2:-12}"
    local check_service_worker="${3:-true}"
    local check_landing="${4:-true}"
    local attempt

    for attempt in $(seq 1 "$attempts"); do
        if CHECK_SERVICE_WORKER="$check_service_worker" CHECK_LANDING="$check_landing" "${SCRIPT_DIR}/monitor.sh"; then
            return 0
        fi
        echo "   ${label} not healthy yet (${attempt}/${attempts})..."
        sleep 5
    done
    return 1
}

purge_cloudflare_service_worker_cache() {
    local provider="${DNS_PROVIDER:-cloudflare}"
    local token="${DNS_API_TOKEN:-}"
    # Landing HTML is deliberately no-store, but Cloudflare can still retain
    # an older response until its URL is explicitly evicted. Keep this purge
    # fail-closed by default; an operator may opt out only deliberately.
    local required="${CLOUDFLARE_PURGE_REQUIRED:-true}"
    local zone_response
    local zone_id
    local purge_payload
    local purge_response

    if [ "$provider" != "cloudflare" ]; then
        echo "ℹ️  Cloudflare cache purge skipped (DNS_PROVIDER=${provider})."
        [ "$required" != "true" ] || return 1
        return 0
    fi
    if [ -z "$token" ]; then
        echo "⚠️  Cloudflare cache purge skipped: DNS_API_TOKEN is unavailable."
        [ "$required" != "true" ] || return 1
        return 0
    fi
    if ! command -v jq >/dev/null 2>&1; then
        echo "⚠️  Cloudflare cache purge skipped: jq is unavailable on the deploy host."
        [ "$required" != "true" ] || return 1
        return 0
    fi

    CLOUDFLARE_AUTH_FILE="$(mktemp)"
    chmod 600 "$CLOUDFLARE_AUTH_FILE"
    printf 'Authorization: Bearer %s\nContent-Type: application/json\n' "$token" > "$CLOUDFLARE_AUTH_FILE"

    zone_response=$(curl --silent --show-error --max-time 15 \
        --header "@${CLOUDFLARE_AUTH_FILE}" \
        "https://api.cloudflare.com/client/v4/zones?name=${APP_DOMAIN}" 2>/dev/null || true)
    zone_id=$(printf '%s' "$zone_response" | jq -r --arg domain "$APP_DOMAIN" \
        'if .success == true and (.result | length) == 1 and .result[0].name == $domain then .result[0].id else empty end' \
        2>/dev/null || true)

    if [ -z "$zone_id" ]; then
        rm -f "$CLOUDFLARE_AUTH_FILE"
        CLOUDFLARE_AUTH_FILE=""
        echo "⚠️  Cloudflare cache purge failed: zone lookup was not authorized."
        [ "$required" != "true" ] || return 1
        return 0
    fi

    purge_payload=$(jq -cn \
        --arg app "${PUBLIC_APP_URL%/}" \
        --arg landing "https://${APP_DOMAIN}" \
        '{ files: [
            ($app + "/sw.js"),
            ($app + "/sw-network-only-v1.js"),
            ($app + "/sw-network-only-v2.js"),
            ($app + "/sw-network-only-v3.js"),
            ($app + "/sw-network-only-v4.js"),
            ($app + "/registerSW.js"),
            ($landing + "/"),
            ($landing + "/landing.html"),
            ($landing + "/tr/"),
            ($landing + "/en/"),
            ($landing + "/tr/urun/"),
            ($landing + "/en/product/"),
            ($landing + "/tr/cozumler/"),
            ($landing + "/en/solutions/"),
            ($landing + "/tr/fiyatlandirma/"),
            ($landing + "/en/pricing/"),
            ($landing + "/tr/kaynaklar/"),
            ($landing + "/en/resources/"),
            ($landing + "/tr/hakkimizda/"),
            ($landing + "/en/about/"),
            ($landing + "/tr/iletisim/"),
            ($landing + "/en/contact/"),
            ($landing + "/urun.html"),
            ($landing + "/cozumler.html"),
            ($landing + "/fiyatlandirma.html"),
            ($landing + "/kaynaklar.html"),
            ($landing + "/hakkimizda.html"),
            ($landing + "/iletisim.html"),
            ($landing + "/en/product.html"),
            ($landing + "/en/sectors.html"),
            ($landing + "/en/pricing.html"),
            ($landing + "/en/resources.html"),
            ($landing + "/en/about.html"),
            ($landing + "/en/contact.html"),
            ($landing + "/tr/gizlilik/"),
            ($landing + "/tr/kullanim-kosullari/"),
            ($landing + "/tr/cerez-politikasi/"),
            ($landing + "/tr/guvenlik/"),
            ($landing + "/tr/dpa/"),
            ($landing + "/en/privacy/"),
            ($landing + "/en/terms/"),
            ($landing + "/en/cookies/"),
            ($landing + "/en/security/"),
            ($landing + "/en/dpa/"),
            ($landing + "/favicon.ico"),
            ($landing + "/favicon-192.png"),
            ($landing + "/favicon-512.png"),
            ($landing + "/site.webmanifest"),
            ($landing + "/robots.txt"),
            ($landing + "/sitemap.xml"),
            ($landing + "/.well-known/security.txt")
        ] }')
    purge_response=$(printf '%s' "$purge_payload" | curl --silent --show-error --max-time 15 \
        --request POST --header "@${CLOUDFLARE_AUTH_FILE}" --data-binary @- \
        "https://api.cloudflare.com/client/v4/zones/${zone_id}/purge_cache" 2>/dev/null || true)
    rm -f "$CLOUDFLARE_AUTH_FILE"
    CLOUDFLARE_AUTH_FILE=""

    if jq -e '.success == true' >/dev/null 2>&1 <<<"$purge_response"; then
        echo "✅ Cloudflare service-worker and landing HTML cache purged."
        return 0
    fi

    echo "⚠️  Cloudflare cache purge was rejected; ensure the token has Cache Purge permission."
    [ "$required" != "true" ] || return 1
    return 0
}

reconcile_cron() {
    local current_crontab
    local updated_crontab
    local cron_changed=false
    local desired_backup_cron="0 3 * * * ${SCRIPT_DIR}/backup.sh >> ${PROJECT_DIR}/logs/backup.log 2>&1"
    local desired_monitor_cron="*/5 * * * * ${SCRIPT_DIR}/monitor.sh >/dev/null 2>&1"

    mkdir -p "${PROJECT_DIR}/logs"
    current_crontab="$(crontab -l 2>/dev/null || true)"
    updated_crontab="$current_crontab"

    if ! grep -Fxq "$desired_backup_cron" <<<"$current_crontab"; then
        echo "📅 Reconciling scheduled operations..."
        updated_crontab="$(grep -Fv "${SCRIPT_DIR}/backup.sh" <<<"$updated_crontab" || true)"
        updated_crontab="${updated_crontab}"$'\n'"${desired_backup_cron}"
        cron_changed=true
        echo "   ✅ Backup: daily at 03:00"
    fi

    if ! grep -Fxq "$desired_monitor_cron" <<<"$current_crontab"; then
        updated_crontab="$(grep -Fv "${SCRIPT_DIR}/monitor.sh" <<<"$updated_crontab" || true)"
        updated_crontab="${updated_crontab}"$'\n'"${desired_monitor_cron}"
        cron_changed=true
        echo "   ✅ Monitor: every 5 minutes"
    fi

    if [ "$cron_changed" = true ]; then
        printf '%s\n' "$updated_crontab" | sed '/^[[:space:]]*$/d' | crontab -
    fi
}

prune_unused_build_cache() {
    echo "🧹 Pruning all unused BuildKit cache..."
    docker builder prune --all --force
}

prune_old_rollback_images() {
    local image_ref

    while IFS= read -r image_ref; do
        [ -n "$image_ref" ] || continue
        case "$image_ref" in
            "neryth-rollback-backend:${ROLLBACK_TAG_SHA}"|\
            "neryth-rollback-worker:${ROLLBACK_TAG_SHA}"|\
            "neryth-rollback-frontend:${ROLLBACK_TAG_SHA}")
                ;;
            *)
                docker image rm "$image_ref" >/dev/null 2>&1 || \
                    echo "⚠️  Could not remove old rollback tag: ${image_ref}"
                ;;
        esac
    done < <(docker image ls --format '{{.Repository}}:{{.Tag}}' | grep '^neryth-rollback-' || true)

    docker image prune --force >/dev/null 2>&1 || \
        echo "⚠️  Untagged image cleanup failed; deployment remains healthy."
}

deployment_failed() {
    local exit_code="${1:-1}"
    local marker_sha=""
    local backend_rollback_id
    local worker_rollback_id
    local frontend_rollback_id
    trap - ERR INT TERM HUP
    set +e
    if [ -n "$CLOUDFLARE_AUTH_FILE" ]; then
        rm -f "$CLOUDFLARE_AUTH_FILE"
        CLOUDFLARE_AUTH_FILE=""
    fi

    if [ -f "$DEPLOYED_SHA_FILE" ]; then
        marker_sha="$(tr -d '[:space:]' < "$DEPLOYED_SHA_FILE")"
    fi
    if [ "$DEPLOY_COMMITTED" = true ] || { [ "$NEW_SHA" != "unknown" ] && [ "$marker_sha" = "$NEW_SHA" ]; }; then
        echo "⚠️  Deployment was already committed before interruption; runtime rollback is skipped."
        exit "$exit_code"
    fi

    echo ""
    echo "❌ Deployment failed (exit ${exit_code})."
    echo "   Previous release: ${RUNNING_RELEASE_SHA}"
    echo "   Attempted commit: ${NEW_SHA}"

    if [ "$IMAGES_SNAPSHOTTED" = true ]; then
        if [ "$APP_REPLACEMENT_ATTEMPTED" = true ]; then
            echo "↩️  Recreating application services from immutable pre-deploy image tags..."
            if ! prepare_rollback_compose_override; then
                echo "❌ CRITICAL: rollback Compose override could not be created."
            elif WORKER_READINESS_REQUIRED=false docker compose \
                -f "$COMPOSE_FILE" -f "$ROLLBACK_COMPOSE_OVERRIDE" \
                up -d --no-build --force-recreate backend worker frontend; then
                backend_rollback_id="$(current_service_image backend || true)"
                worker_rollback_id="$(current_service_image worker || true)"
                frontend_rollback_id="$(current_service_image frontend || true)"
                if [ "$backend_rollback_id" != "$BACKEND_IMAGE_ID" ] || \
                   [ "$worker_rollback_id" != "$WORKER_IMAGE_ID" ] || \
                   [ "$frontend_rollback_id" != "$FRONTEND_IMAGE_ID" ]; then
                    echo "❌ CRITICAL: rollback containers do not match the snapshotted image IDs."
                elif wait_for_health "Rollback" 12 false false; then
                    echo "✅ Application image rollback is healthy."
                else
                    echo "❌ Rollback containers started but did not pass health checks."
                fi
            else
                echo "❌ Automatic application image rollback failed."
            fi
            cleanup_rollback_compose_override
        fi
    fi

    echo "   Inspect containers: docker compose -f ${COMPOSE_FILE} ps"
    echo "   Inspect logs:      docker compose -f ${COMPOSE_FILE} logs --tail=200 backend worker frontend"
    echo "   Database changes are not rolled back automatically."
    exit "$exit_code"
}

trap 'deployment_failed $?' ERR
trap 'deployment_failed 130' INT
trap 'deployment_failed 143' TERM
trap 'deployment_failed 129' HUP

cd "$PROJECT_DIR"

if ! command -v flock >/dev/null 2>&1; then
    echo "❌ flock is required for concurrency-safe production deployments."
    exit 1
fi
exec 9>"/tmp/neryth-deploy.lock"
if ! flock -n 9; then
    echo "❌ Another Neryth deployment is already running."
    exit 1
fi

# Check .env exists
if [ ! -f ".env" ]; then
    echo "❌ .env file not found!"
    echo "   Copy .env.production.example to .env and configure it."
    exit 1
fi

source .env
PUBLIC_APP_URL="${APP_URL:-https://app.${APP_DOMAIN}}"
PUBLIC_APP_URL="${PUBLIC_APP_URL%/}"
case "$PUBLIC_APP_URL" in
    http://*|https://*) ;;
    *)
        echo "❌ APP_URL must be an absolute http(s) URL for safe edge-cache purging."
        exit 1
        ;;
esac
MIGRATION_DATABASE_URL="postgresql://${POSTGRES_USER:-postgres}:${POSTGRES_PASSWORD_URL:-${POSTGRES_PASSWORD}}@db:5432/${POSTGRES_DB:-neryth}?schema=public"

if [ ! -d ".git" ]; then
    echo "❌ ${PROJECT_DIR} is not a Git repository."
    exit 1
fi

CURRENT_BRANCH="$(git branch --show-current)"
if [ -z "$CURRENT_BRANCH" ]; then
    echo "❌ Refusing to deploy from a detached HEAD."
    exit 1
fi

if [ -z "$DEPLOY_BRANCH" ]; then
    DEPLOY_BRANCH="$CURRENT_BRANCH"
fi

EXPECTED_SHA="$(printf '%s' "$EXPECTED_SHA" | tr '[:upper:]' '[:lower:]')"
if [[ ! "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]]; then
    echo "❌ A full 40-character --expected-sha is required."
    exit 2
fi

if ! git check-ref-format --branch "$DEPLOY_BRANCH" >/dev/null 2>&1; then
    echo "❌ Invalid deploy branch: ${DEPLOY_BRANCH}"
    exit 2
fi

if [ "$CURRENT_BRANCH" != "$DEPLOY_BRANCH" ]; then
    echo "❌ Checked-out branch '${CURRENT_BRANCH}' does not match requested branch '${DEPLOY_BRANCH}'."
    exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
    echo "❌ Refusing to deploy from a dirty working tree."
    git status --short
    exit 1
fi

OLD_SHA="$(git rev-parse HEAD)"
mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"

if [ -f "$DEPLOYED_SHA_FILE" ]; then
    RUNNING_RELEASE_SHA="$(tr -d '[:space:]' < "$DEPLOYED_SHA_FILE" | tr '[:upper:]' '[:lower:]')"
elif [ -n "${PREVIOUS_RELEASE_SHA:-}" ]; then
    RUNNING_RELEASE_SHA="$(printf '%s' "$PREVIOUS_RELEASE_SHA" | tr '[:upper:]' '[:lower:]')"
else
    echo "❌ No deployed-release marker exists. Set PREVIOUS_RELEASE_SHA to the currently running full SHA."
    exit 2
fi

if [[ ! "$RUNNING_RELEASE_SHA" =~ ^[0-9a-f]{40}$ ]]; then
    echo "❌ Previous deployed release SHA is invalid."
    exit 2
fi

# Establish the durable state marker before any mutation. This is especially
# important for the first bootstrap, where the script itself may already have
# been fast-forwarded while the running containers still use an older release.
printf '%s\n' "$RUNNING_RELEASE_SHA" > "${DEPLOYED_SHA_FILE}.tmp"
mv "${DEPLOYED_SHA_FILE}.tmp" "$DEPLOYED_SHA_FILE"

echo "🚀 Deploying Neryth"
echo "   Domain: ${APP_DOMAIN}"
echo "   Branch: ${DEPLOY_BRANCH}"
echo "   Checked-out commit: ${OLD_SHA}"
echo "   Running release: ${RUNNING_RELEASE_SHA}"
echo "   Expected commit: ${EXPECTED_SHA}"
echo ""

# Create a recoverable snapshot before changing code or containers.
if [ "$SKIP_BACKUP" = false ]; then
    echo "📦 Creating pre-deploy backup..."
    BACKUP_KIND=predeploy "${SCRIPT_DIR}/backup.sh"
else
    echo "ℹ️  Pre-deploy backup skipped by explicit request."
fi

# Fetch only the explicitly selected branch and require a fast-forward update.
echo "📥 Fetching origin/${DEPLOY_BRANCH}..."
git fetch --prune origin "$DEPLOY_BRANCH"
REMOTE_SHA="$(git rev-parse "origin/${DEPLOY_BRANCH}^{commit}")"
if [ "$REMOTE_SHA" != "$EXPECTED_SHA" ]; then
    echo "❌ origin/${DEPLOY_BRANCH} moved or does not match the tested commit."
    echo "   Expected: ${EXPECTED_SHA}"
    echo "   Remote:   ${REMOTE_SHA}"
    false
fi
if ! git cat-file -e "${RUNNING_RELEASE_SHA}^{commit}" 2>/dev/null; then
    echo "❌ Running release SHA is not present in repository history."
    false
fi
if ! git merge-base --is-ancestor "$RUNNING_RELEASE_SHA" "$EXPECTED_SHA"; then
    echo "❌ Refusing deploy: running release is not an ancestor of the expected commit."
    false
fi
git merge --ff-only "origin/${DEPLOY_BRANCH}"
NEW_SHA="$(git rev-parse HEAD)"
if [ "$NEW_SHA" != "$EXPECTED_SHA" ]; then
    echo "❌ Checked-out commit does not match --expected-sha."
    false
fi
echo "   Deploy commit: ${NEW_SHA}"

# Reconcile operational schedules before touching application images. A cron
# failure must never happen after a successful app rollout and trigger rollback.
reconcile_cron

# Preserve the currently running images under both their Compose references and
# durable rollback tags before BuildKit replaces any tags.
snapshot_service_image() {
    local service="$1"
    local container_id

    container_id=$(docker compose -f "$COMPOSE_FILE" ps -q "$service" 2>/dev/null || true)
    if [ -z "$container_id" ]; then
        return 1
    fi
    docker inspect --format '{{.Image}}|{{.Config.Image}}' "$container_id"
}

BACKEND_SNAPSHOT="$(snapshot_service_image backend || true)"
WORKER_SNAPSHOT="$(snapshot_service_image worker || true)"
FRONTEND_SNAPSHOT="$(snapshot_service_image frontend || true)"

if [[ "$BACKEND_SNAPSHOT" != *"|"* ]] || [[ "$WORKER_SNAPSHOT" != *"|"* ]] || [[ "$FRONTEND_SNAPSHOT" != *"|"* ]]; then
    echo "❌ Could not snapshot every running application image; refusing an unrollbackable deploy."
    false
fi

BACKEND_IMAGE_ID="${BACKEND_SNAPSHOT%%|*}"
BACKEND_IMAGE_REF="${BACKEND_SNAPSHOT#*|}"
WORKER_IMAGE_ID="${WORKER_SNAPSHOT%%|*}"
WORKER_IMAGE_REF="${WORKER_SNAPSHOT#*|}"
FRONTEND_IMAGE_ID="${FRONTEND_SNAPSHOT%%|*}"
FRONTEND_IMAGE_REF="${FRONTEND_SNAPSHOT#*|}"
ROLLBACK_TAG_SHA="$RUNNING_RELEASE_SHA"
ROLLBACK_TAG_SHA="${ROLLBACK_TAG_SHA:0:12}"
BACKEND_ROLLBACK_IMAGE_REF="neryth-rollback-backend:${ROLLBACK_TAG_SHA}"
WORKER_ROLLBACK_IMAGE_REF="neryth-rollback-worker:${ROLLBACK_TAG_SHA}"
FRONTEND_ROLLBACK_IMAGE_REF="neryth-rollback-frontend:${ROLLBACK_TAG_SHA}"
docker image tag "$BACKEND_IMAGE_ID" "$BACKEND_ROLLBACK_IMAGE_REF"
docker image tag "$WORKER_IMAGE_ID" "$WORKER_ROLLBACK_IMAGE_REF"
docker image tag "$FRONTEND_IMAGE_ID" "$FRONTEND_ROLLBACK_IMAGE_REF"
if ! verify_image_ref_id "$BACKEND_ROLLBACK_IMAGE_REF" "$BACKEND_IMAGE_ID" || \
   ! verify_image_ref_id "$WORKER_ROLLBACK_IMAGE_REF" "$WORKER_IMAGE_ID" || \
   ! verify_image_ref_id "$FRONTEND_ROLLBACK_IMAGE_REF" "$FRONTEND_IMAGE_ID"; then
    echo "❌ Immutable rollback tags do not match the running service image IDs."
    false
fi
IMAGES_SNAPSHOTTED=true

# Avoid a no-cache build exhausting the host. All unused BuildKit cache is
# pruned; running images, rollback tags, and named volumes are untouched.
MIN_FREE_DISK_GB="${DEPLOY_MIN_FREE_GB:-20}"
if [[ ! "$MIN_FREE_DISK_GB" =~ ^[0-9]+$ ]] || [ "$MIN_FREE_DISK_GB" -lt 1 ]; then
    echo "❌ DEPLOY_MIN_FREE_GB must be a positive integer."
    false
fi
prune_unused_build_cache
AVAILABLE_KB="$(df -Pk "$PROJECT_DIR" | awk 'NR==2 {print $4}')"
REQUIRED_KB=$((MIN_FREE_DISK_GB * 1024 * 1024))
if [ "$AVAILABLE_KB" -lt "$REQUIRED_KB" ]; then
    echo "❌ Insufficient free disk for a safe no-cache build (need ${MIN_FREE_DISK_GB} GB)."
    false
fi
echo "   Free disk: $((AVAILABLE_KB / 1024 / 1024)) GB"

# Build images
echo "🔨 Building Docker images..."
docker compose -f "$COMPOSE_FILE" build --no-cache

# Keep stateful dependencies online and verify PostgreSQL readiness.
echo "⏳ Ensuring database and Redis are ready..."
docker compose -f "$COMPOSE_FILE" up -d db redis
db_ready=false
for attempt in $(seq 1 12); do
    if docker compose -f "$COMPOSE_FILE" exec -T db \
        pg_isready -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" >/dev/null 2>&1; then
        db_ready=true
        break
    fi
    echo "   Database not ready yet (${attempt}/12)..."
    sleep 5
done

if [ "$db_ready" != true ]; then
    echo "❌ Database did not become ready within 60 seconds."
    false
fi

# Apply migrations using the newly built backend image before replacing the app.
echo "🗄️  Running database migrations..."
DIRECT_URL="$MIGRATION_DATABASE_URL" docker compose -f "$COMPOSE_FILE" run --rm --no-deps \
    -e DIRECT_URL \
    backend npx prisma migrate deploy

# Recreate only services whose image or configuration changed. This avoids a
# full-stack outage and preserves healthy database/Redis containers.
echo "🚀 Starting application services..."
APP_REPLACEMENT_ATTEMPTED=true
docker compose -f "$COMPOSE_FILE" up -d --remove-orphans

# Remove known fixed worker URLs from the edge before the first health probe.
# This also covers URLs accidentally requested before their release existed.
purge_cloudflare_service_worker_cache

# Health check — never mask a failed deployment.
echo "🔍 Running health check..."
if ! wait_for_health "Application" 12; then
    echo "❌ Application did not become healthy within 60 seconds."
    false
fi

# The new release is now the durable runtime state. Keep exactly one complete
# rollback image set and discard older tags so disk usage cannot grow forever.
prune_unused_build_cache
prune_old_rollback_images
printf '%s\n' "$NEW_SHA" > "${DEPLOYED_SHA_FILE}.tmp"
mv "${DEPLOYED_SHA_FILE}.tmp" "$DEPLOYED_SHA_FILE"
DEPLOY_COMMITTED=true
trap - ERR INT TERM HUP

echo ""
echo "✅ Deployment complete!"
echo "   🌐 ${PUBLIC_APP_URL}"
echo "   🌿 ${DEPLOY_BRANCH} @ ${NEW_SHA}"
echo "   ↩️  Previous release: ${RUNNING_RELEASE_SHA}"
echo "   📊 Logs: docker compose -f docker-compose.prod.yml logs -f"
echo ""
