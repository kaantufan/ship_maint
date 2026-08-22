#!/bin/bash
# deploy.sh — Production deployment script for Neryth
# Usage: ./scripts/deploy.sh --expected-sha <full-sha> [--branch <branch>] [--skip-backup]
#        ./scripts/deploy.sh --bootstrap-empty-host --expected-sha <full-sha> [--branch <branch>]
#        ./scripts/deploy.sh --prepare-server-switch-target --expected-sha <full-sha> --branch <branch> [--skip-backup]
#        ./scripts/deploy.sh --resume-forward --expected-sha <full-sha>
#   --expected-sha Deploy only this exact, previously tested commit (required)
#   --branch      Deploy this branch (defaults to the currently checked-out branch)
#   --skip-backup Skip the pre-deploy backup (intended only when one was just taken)

set -Eeuo pipefail

# Docker and Compose target selection is a trust boundary. Refuse inherited
# ambient routing before assigning any deploy variables or touching a daemon.
for ambient_docker_variable in \
    COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES COMPOSE_PATH_SEPARATOR \
    DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY; do
    if [ "${!ambient_docker_variable+x}" = x ]; then
        printf '❌ Refusing inherited Docker/Compose routing variable: %s\n' "$ambient_docker_variable" >&2
        exit 1
    fi
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
COMPOSE_PROJECT_NAME="$(basename "$PROJECT_DIR" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9_-]//g')"
[[ "$COMPOSE_PROJECT_NAME" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || {
    echo '❌ Canonical Compose project identity is unsafe or empty.' >&2
    exit 1
}
export COMPOSE_PROJECT_NAME
# shellcheck source=scripts/lib/deploy-rollback.sh
source "${SCRIPT_DIR}/lib/deploy-rollback.sh"
# shellcheck source=scripts/lib/caddy-env-guard.sh
source "${SCRIPT_DIR}/lib/caddy-env-guard.sh"
SKIP_BACKUP=false
RESUME_FORWARD=false
BOOTSTRAP_EMPTY_HOST=false
PREPARE_SERVER_SWITCH_TARGET=false
NORMAL_DEPLOY_OPTION_USED=false
BRANCH_OPTION_USED=false
BRANCH_OPTION_COUNT=0
EXPECTED_SHA_OPTION_COUNT=0
DEPLOY_BRANCH="${DEPLOY_BRANCH:-}"
EXPECTED_SHA="${DEPLOY_EXPECTED_SHA:-}"
SERVER_SWITCH_TARGET_ACTION_APPROVAL="${SERVER_SWITCH_ACTION_APPROVAL:-}"
SERVER_SWITCH_NO_REAL_DATA_ACTION_APPROVAL="${SERVER_SWITCH_NO_REAL_DATA_APPROVAL:-}"
unset SERVER_SWITCH_ACTION_APPROVAL SERVER_SWITCH_NO_REAL_DATA_APPROVAL
SERVER_SWITCH_TARGET_SCHEDULE_FENCE_HELD=false
SERVER_SWITCH_TARGET_SCHEDULE_FENCE_ACQUIRED_COUNT=0
SERVER_SWITCH_TARGET_SCHEDULE_FENCE_PATHS=(
    "${PROJECT_DIR}/logs/.monitor.lock"
    "${PROJECT_DIR}/backups/.backup.lock"
    "${PROJECT_DIR}/backups/wal/.wal-archive.lock"
)
SERVER_SWITCH_TARGET_SCHEDULE_FENCE_FDS=(20 21 22)
SERVER_SWITCH_TARGET_SCHEDULE_FENCE_IDENTITIES=("" "" "")
OLD_SHA="unknown"
NEW_SHA="unknown"
IMAGES_SNAPSHOTTED=false
APP_REPLACEMENT_ATTEMPTED=false
MAINTENANCE_MODE=false
MIGRATION_STARTED=false
OLD_WRITERS_STOPPED=false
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
OLD_BACKEND_CONTAINER_ID=""
OLD_BACKEND_CONFIG_HASH=""
OLD_WORKER_CONTAINER_ID=""
OLD_WORKER_CONFIG_HASH=""
OLD_FRONTEND_CONTAINER_ID=""
OLD_FRONTEND_CONFIG_HASH=""
OLD_REDIS_CONTAINER_ID=""
OLD_REDIS_CONFIG_HASH=""
REDIS_IMAGE_ID=""
REDIS_IMAGE_REF=""
REDIS_ROLLBACK_IMAGE_REF=""
NEW_REDIS_IMAGE_ID=""
NEW_BACKEND_IMAGE_ID=""
NEW_WORKER_IMAGE_ID=""
NEW_FRONTEND_IMAGE_ID=""
CADDY_RUNTIME_UID=10001
CADDY_RUNTIME_GID=10001
CADDY_VOLUME_OWNERSHIP_STARTED=false
CADDY_VOLUME_OWNERSHIP_VERIFIED=false
CADDY_FRONTEND_REPLACEMENT_STARTED=false
REDIS_RUNTIME_UID=999
REDIS_RUNTIME_GID=1000
REDIS_VOLUME_OWNERSHIP_STARTED=false
REDIS_VOLUME_OWNERSHIP_VERIFIED=false
REDIS_REPLACEMENT_STARTED=false
REDIS_ROLLBACK_COMPOSE_OVERRIDE=""
REDIS_ROLLBACK_COMPOSE_OVERRIDE_STAGING=""
EMAIL_MIGRATION_ONE="20260719120000_email_submission_quarantine"
EMAIL_MIGRATION_TWO="20260719123000_email_submission_quarantine_hardening"
EMAIL_MIGRATION_ONE_CHECKSUM=""
EMAIL_MIGRATION_TWO_CHECKSUM=""
EMAIL_MIGRATION_ONE_STATE=""
EMAIL_MIGRATION_TWO_STATE=""
ROLLBACK_TAG_SHA=""
ROLLBACK_COMPOSE_OVERRIDE=""
ROLLBACK_COMPOSE_OVERRIDE_STAGING=""
RUNNING_RELEASE_SHA="unknown"
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
DEPLOYED_SHA_FILE="${STATE_DIR}/deployed-sha"
RELEASE_IMAGE_DIGESTS_FILE="${STATE_DIR}/release-image-digests.json"
RELEASE_IMAGE_DIGESTS_STAGING=""
RELEASE_IMAGE_DIGESTS_ROLLBACK=""
RELEASE_IMAGE_DIGESTS_CHANGED=false
RELEASE_IMAGE_DIGESTS_HAD_PREVIOUS=false
RECOVERY_MANIFEST="${STATE_DIR}/email-quarantine-forward-recovery.json"
RECOVERY_MANIFEST_STAGING=""
RECOVERY_COMPOSE_OVERRIDE=""
RECOVERY_COMPOSE_OVERRIDE_STAGING=""
MANIFEST_RUNNING_RELEASE_SHA=""
CLOUDFLARE_AUTH_FILE=""
PG16_IMAGE='pgvector/pgvector:0.8.1-pg16@sha256:33198da2828a14c30348d2ccb4750833d5ed9a44c88d840a0e523d7417120337'
SOURCE_PG15_IMAGE='ankane/pgvector@sha256:d3a9d8ac27bb7e05e333ef25b634d2625adaa85336ab729954b9e94859bf6fa7'
PINNED_REDIS_IMAGE='redis:7-alpine@sha256:e7723ff73d963f5cc6d9c4643ea3d989527a402a319239054e9472a7fb9219a2'

cleanup_rollback_compose_override() {
    if [ -n "$ROLLBACK_COMPOSE_OVERRIDE_STAGING" ]; then
        rm -f -- "$ROLLBACK_COMPOSE_OVERRIDE_STAGING"
        ROLLBACK_COMPOSE_OVERRIDE_STAGING=""
    fi
    if [ -n "$ROLLBACK_COMPOSE_OVERRIDE" ]; then
        rm -f -- "$ROLLBACK_COMPOSE_OVERRIDE"
        ROLLBACK_COMPOSE_OVERRIDE=""
    fi
    if [ -n "$REDIS_ROLLBACK_COMPOSE_OVERRIDE_STAGING" ]; then
        rm -f -- "$REDIS_ROLLBACK_COMPOSE_OVERRIDE_STAGING"
        REDIS_ROLLBACK_COMPOSE_OVERRIDE_STAGING=""
    fi
    if [ -n "$REDIS_ROLLBACK_COMPOSE_OVERRIDE" ]; then
        rm -f -- "$REDIS_ROLLBACK_COMPOSE_OVERRIDE"
        REDIS_ROLLBACK_COMPOSE_OVERRIDE=""
    fi
}

release_server_switch_target_schedule_fence() {
    if [ "$SERVER_SWITCH_TARGET_SCHEDULE_FENCE_ACQUIRED_COUNT" -ge 3 ]; then exec 22>&-; fi
    if [ "$SERVER_SWITCH_TARGET_SCHEDULE_FENCE_ACQUIRED_COUNT" -ge 2 ]; then exec 21>&-; fi
    if [ "$SERVER_SWITCH_TARGET_SCHEDULE_FENCE_ACQUIRED_COUNT" -ge 1 ]; then exec 20>&-; fi
    SERVER_SWITCH_TARGET_SCHEDULE_FENCE_IDENTITIES=("" "" "")
    SERVER_SWITCH_TARGET_SCHEDULE_FENCE_ACQUIRED_COUNT=0
    SERVER_SWITCH_TARGET_SCHEDULE_FENCE_HELD=false
}

cleanup_deploy_temp_files() {
    release_server_switch_target_schedule_fence
    if [ -n "$CLOUDFLARE_AUTH_FILE" ]; then
        rm -f -- "$CLOUDFLARE_AUTH_FILE"
        CLOUDFLARE_AUTH_FILE=""
    fi
    cleanup_rollback_compose_override
    if [ -n "$RECOVERY_MANIFEST_STAGING" ]; then
        rm -f -- "$RECOVERY_MANIFEST_STAGING"
        RECOVERY_MANIFEST_STAGING=""
    fi
    if [ -n "$RECOVERY_COMPOSE_OVERRIDE_STAGING" ]; then
        rm -f -- "$RECOVERY_COMPOSE_OVERRIDE_STAGING"
        RECOVERY_COMPOSE_OVERRIDE_STAGING=""
    fi
    if [ -n "$RECOVERY_COMPOSE_OVERRIDE" ]; then
        rm -f -- "$RECOVERY_COMPOSE_OVERRIDE"
        RECOVERY_COMPOSE_OVERRIDE=""
    fi
    if [ -n "$RELEASE_IMAGE_DIGESTS_STAGING" ]; then
        rm -f -- "$RELEASE_IMAGE_DIGESTS_STAGING"
        RELEASE_IMAGE_DIGESTS_STAGING=""
    fi
    if [ -n "$RELEASE_IMAGE_DIGESTS_ROLLBACK" ]; then
        rm -f -- "$RELEASE_IMAGE_DIGESTS_ROLLBACK"
        RELEASE_IMAGE_DIGESTS_ROLLBACK=""
    fi
}

load_env_file_safely() {
    local env_file="$1"
    local line key value quote
    local seen_keys=$'\n'
    while IFS= read -r line || [ -n "$line" ]; do
        line="${line%$'\r'}"
        case "$line" in ''|'#'*) continue ;; esac
        [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || {
            echo "❌ .env contains an unsupported or unsafe line."
            return 1
        }
        key="${BASH_REMATCH[1]}"
        value="${BASH_REMATCH[2]}"
        case "$key" in
            SCRIPT_DIR|PROJECT_DIR|COMPOSE_FILE|STATE_DIR|DEPLOYED_SHA_FILE|CLOUDFLARE_AUTH_FILE|\
            PG16_IMAGE|SOURCE_PG15_IMAGE|PINNED_REDIS_IMAGE|\
            SKIP_BACKUP|RESUME_FORWARD|BOOTSTRAP_EMPTY_HOST|PREPARE_SERVER_SWITCH_TARGET|NORMAL_DEPLOY_OPTION_USED|BRANCH_OPTION_USED|BRANCH_OPTION_COUNT|EXPECTED_SHA_OPTION_COUNT|\
            DEPLOY_BRANCH|DEPLOY_EXPECTED_SHA|EXPECTED_SHA|PREVIOUS_RELEASE_SHA|\
            SERVER_SWITCH_ACTION_APPROVAL|SERVER_SWITCH_NO_REAL_DATA_APPROVAL|SERVER_SWITCH_TARGET_ACTION_APPROVAL|SERVER_SWITCH_NO_REAL_DATA_ACTION_APPROVAL|SERVER_SWITCH_TARGET_SCHEDULE_FENCE_*|\
            APP_REPLACEMENT_ATTEMPTED|MAINTENANCE_MODE|MIGRATION_STARTED|OLD_WRITERS_STOPPED|DEPLOY_COMMITTED|\
            RUNNING_RELEASE_SHA|PUBLIC_APP_URL|MIGRATION_DATABASE_URL|MIN_FREE_DISK_GB|AVAILABLE_KB|REQUIRED_KB|\
            OLD_*|NEW_*|BACKEND_IMAGE_*|BACKEND_ROLLBACK_*|WORKER_IMAGE_*|WORKER_ROLLBACK_*|\
            FRONTEND_IMAGE_*|FRONTEND_ROLLBACK_*|EMAIL_MIGRATION_*|ROLLBACK_*|RECOVERY_*|\
            CADDY_RUNTIME_UID|CADDY_RUNTIME_GID|CADDY_VOLUME_OWNERSHIP_STARTED|\
            CADDY_VOLUME_OWNERSHIP_VERIFIED|CADDY_FRONTEND_REPLACEMENT_STARTED|\
            REDIS_RUNTIME_UID|REDIS_RUNTIME_GID|REDIS_VOLUME_OWNERSHIP_STARTED|\
            REDIS_VOLUME_OWNERSHIP_VERIFIED|REDIS_REPLACEMENT_STARTED|REDIS_IMAGE_*|REDIS_ROLLBACK_*|\
            RELEASE_IMAGE_DIGESTS_*|MANIFEST_RUNNING_RELEASE_SHA|COMPOSE_*|DOCKER_*)
                echo "❌ .env may not override deploy control variable ${key}."
                return 1
                ;;
        esac
        case "$key" in
            PATH|HOME|BASH*|ENV|SHELLOPTS|IFS|CDPATH|GLOBIGNORE|LD_PRELOAD|LD_LIBRARY_PATH|\
            UID|EUID|PPID|PWD|OLDPWD|SHELL|SHLVL|RANDOM|SECONDS|LINENO|FUNCNAME|GROUPS|PIPESTATUS|\
            DIRSTACK|OPTARG|OPTIND|NERYTH_STATE_DIR)
                echo "❌ .env may not override shell runtime variable ${key}."
                return 1
                ;;
        esac
        case "$seen_keys" in
            *$'\n'"$key"$'\n'*)
                echo "❌ .env contains a duplicate key: ${key}"
                return 1
                ;;
        esac
        seen_keys="${seen_keys}${key}"$'\n'
        if [[ "$value" == \"* ]] || [[ "$value" == \'* ]]; then
            quote="${value:0:1}"
            [ "${#value}" -ge 2 ] && [ "${value: -1}" = "$quote" ] || {
                echo "❌ .env contains an unterminated quoted value for ${key}."
                return 1
            }
            value="${value:1:${#value}-2}"
        fi
        printf -v "$key" '%s' "$value"
        export "$key"
    done < "$env_file"
}

trap cleanup_deploy_temp_files EXIT

usage() {
    sed -n '2,10p' "$0" | sed 's/^# //'
    echo "Use --bootstrap-empty-host only for a proved-empty first production deploy."
    echo "Target mode requires SERVER_SWITCH_ACTION_APPROVAL=PREPARE_SERVER_SWITCH_TARGET:<expected-sha>."
    echo "Target --skip-backup also requires SERVER_SWITCH_NO_REAL_DATA_APPROVAL=CONFIRM_NO_REAL_USER_DATA_SKIP_BACKUP:<expected-sha>."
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
            EXPECTED_SHA_OPTION_COUNT=$((EXPECTED_SHA_OPTION_COUNT + 1))
            shift 2
            ;;
        --branch)
            if [ "$#" -lt 2 ]; then
                echo "❌ --branch requires a branch name."
                usage
                exit 2
            fi
            DEPLOY_BRANCH="$2"
            NORMAL_DEPLOY_OPTION_USED=true
            BRANCH_OPTION_USED=true
            BRANCH_OPTION_COUNT=$((BRANCH_OPTION_COUNT + 1))
            shift 2
            ;;
        --skip-backup)
            SKIP_BACKUP=true
            NORMAL_DEPLOY_OPTION_USED=true
            shift
            ;;
        --resume-forward)
            RESUME_FORWARD=true
            shift
            ;;
        --bootstrap-empty-host)
            BOOTSTRAP_EMPTY_HOST=true
            shift
            ;;
        --prepare-server-switch-target)
            if [ "$PREPARE_SERVER_SWITCH_TARGET" = true ]; then
                echo "❌ --prepare-server-switch-target may be specified only once."
                exit 2
            fi
            PREPARE_SERVER_SWITCH_TARGET=true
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

if [ "$BOOTSTRAP_EMPTY_HOST" = true ] && [ "$RESUME_FORWARD" = true ]; then
    echo "❌ --bootstrap-empty-host and --resume-forward are mutually exclusive."
    exit 2
fi
if [ "$PREPARE_SERVER_SWITCH_TARGET" = true ] && [ "$BOOTSTRAP_EMPTY_HOST" = true ]; then
    echo "❌ --prepare-server-switch-target and --bootstrap-empty-host are mutually exclusive."
    exit 2
fi
if [ "$PREPARE_SERVER_SWITCH_TARGET" = true ] && [ "$RESUME_FORWARD" = true ]; then
    echo "❌ --prepare-server-switch-target and --resume-forward are mutually exclusive."
    exit 2
fi
if [ "$PREPARE_SERVER_SWITCH_TARGET" = true ] && [ -n "${PREVIOUS_RELEASE_SHA:-}" ]; then
    echo "❌ PREVIOUS_RELEASE_SHA is forbidden with --prepare-server-switch-target."
    exit 2
fi
if [ "$BOOTSTRAP_EMPTY_HOST" = true ] && [ "$SKIP_BACKUP" = true ]; then
    echo "❌ --skip-backup is invalid with --bootstrap-empty-host; there is no prior database to back up."
    exit 2
fi
if [ "$BOOTSTRAP_EMPTY_HOST" = true ] && [ -n "${PREVIOUS_RELEASE_SHA:-}" ]; then
    echo "❌ PREVIOUS_RELEASE_SHA is forbidden with --bootstrap-empty-host."
    exit 2
fi

current_service_image() {
    local service="$1"
    local container_id

    container_id=$(docker compose -f "$COMPOSE_FILE" ps -q "$service" 2>/dev/null || true)
    [ -n "$container_id" ] || return 1
    docker inspect --format '{{.Image}}' "$container_id"
}

sha256_file() {
    local file="$1"
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$file" | awk '{print $1}'
    else
        shasum -a 256 "$file" | awk '{print $1}'
    fi
}

snapshot_service_tuple() {
    local service="$1"
    local container_id

    container_id="$(docker compose -f "$COMPOSE_FILE" ps -q "$service" 2>/dev/null || true)"
    [ -n "$container_id" ] || return 1
    docker inspect --format '{{.Id}}|{{.Image}}|{{ index .Config.Labels "com.docker.compose.config-hash" }}|{{.State.Running}}|{{.Config.Image}}' "$container_id"
}

verify_container_tuple() {
    local container_id="$1"
    local expected_image="$2"
    local expected_config_hash="$3"
    local expected_running="$4"
    local tuple
    local actual_id
    local actual_image
    local actual_config_hash
    local actual_running

    tuple="$(docker inspect --format '{{.Id}}|{{.Image}}|{{ index .Config.Labels "com.docker.compose.config-hash" }}|{{.State.Running}}|{{.Config.Image}}' "$container_id" 2>/dev/null)" || return 1
    IFS='|' read -r actual_id actual_image actual_config_hash actual_running _ <<<"$tuple"
    [ "$actual_id" = "$container_id" ] &&
        [ "$actual_image" = "$expected_image" ] &&
        [ -n "$actual_config_hash" ] &&
        [ "$actual_config_hash" = "$expected_config_hash" ] &&
        [ "$actual_running" = "$expected_running" ]
}

verify_old_writer_tuple() {
    local expected_running="$1"
    verify_container_tuple "$OLD_BACKEND_CONTAINER_ID" "$BACKEND_IMAGE_ID" "$OLD_BACKEND_CONFIG_HASH" "$expected_running" &&
        verify_container_tuple "$OLD_WORKER_CONTAINER_ID" "$WORKER_IMAGE_ID" "$OLD_WORKER_CONFIG_HASH" "$expected_running"
}

verify_recorded_writer_absent_or_stopped() {
    local container_id="$1"
    local image_id="$2"
    local config_hash="$3"
    local remaining
    if verify_container_tuple "$container_id" "$image_id" "$config_hash" false; then
        return 0
    fi
    remaining="$(docker container ls -a -q --no-trunc --filter "id=${container_id}" 2>/dev/null)" || return 1
    [ -z "$remaining" ]
}

require_no_running_writers() {
    local backend_ids
    local worker_ids
    backend_ids="$(collect_service_container_ids backend)" || return 1
    worker_ids="$(collect_service_container_ids worker)" || return 1
    verify_collected_containers_stopped "$backend_ids" || return 1
    verify_collected_containers_stopped "$worker_ids"
}

restore_exact_old_writers() {
    [ "$OLD_WRITERS_STOPPED" = true ] || return 0
    echo "↩️  Restarting the exact pre-boundary backend and worker containers..."
    if ! docker start "$OLD_BACKEND_CONTAINER_ID" "$OLD_WORKER_CONTAINER_ID" >/dev/null; then
        echo "❌ CRITICAL: exact pre-boundary writer restart failed."
        return 1
    fi
    if ! verify_old_writer_tuple true; then
        echo "❌ CRITICAL: restarted writer identity tuple changed."
        return 1
    fi
    OLD_WRITERS_STOPPED=false
    echo "✅ Exact pre-boundary writers restored; frontend was untouched."
}

redis_container_uses_runtime_identity() {
    local container_id="$1"
    local configured_user
    configured_user="$(docker inspect --format '{{.Config.User}}' "$container_id" 2>/dev/null)" || return 1
    [ "$configured_user" = "${REDIS_RUNTIME_UID}" ] || \
        [ "$configured_user" = "${REDIS_RUNTIME_UID}:${REDIS_RUNTIME_GID}" ]
}

restore_exact_old_redis_before_activation() {
    [ "$BOOTSTRAP_EMPTY_HOST" = false ] || return 0
    [ -n "$OLD_REDIS_CONTAINER_ID" ] && [ -n "$REDIS_IMAGE_ID" ] && [ -n "$OLD_REDIS_CONFIG_HASH" ] || return 1
    if verify_container_tuple "$OLD_REDIS_CONTAINER_ID" "$REDIS_IMAGE_ID" "$OLD_REDIS_CONFIG_HASH" true; then
        return 0
    fi
    verify_container_tuple "$OLD_REDIS_CONTAINER_ID" "$REDIS_IMAGE_ID" "$OLD_REDIS_CONFIG_HASH" false || return 1
    echo "↩️  Restarting the exact pre-activation Redis container..."
    docker start "$OLD_REDIS_CONTAINER_ID" >/dev/null
    verify_container_tuple "$OLD_REDIS_CONTAINER_ID" "$REDIS_IMAGE_ID" "$OLD_REDIS_CONFIG_HASH" true
}

ensure_redis_volume_ownership() {
    local compose_override="${1:-}"
    local -a compose_command=(docker compose -f "$COMPOSE_FILE")
    REDIS_VOLUME_OWNERSHIP_STARTED=true

    if [ "$BOOTSTRAP_EMPTY_HOST" = false ] && \
       verify_container_tuple "$OLD_REDIS_CONTAINER_ID" "$REDIS_IMAGE_ID" "$OLD_REDIS_CONFIG_HASH" true; then
        if redis_container_uses_runtime_identity "$OLD_REDIS_CONTAINER_ID"; then
            REDIS_VOLUME_OWNERSHIP_VERIFIED=true
            return 0
        fi
        echo "⏸️  Stopping the exact root-era Redis before volume ownership migration..."
        docker stop "$OLD_REDIS_CONTAINER_ID" >/dev/null
        verify_container_tuple "$OLD_REDIS_CONTAINER_ID" "$REDIS_IMAGE_ID" "$OLD_REDIS_CONFIG_HASH" false || {
            echo "❌ Exact Redis identity changed while entering the ownership boundary."
            return 1
        }
    fi

    echo "🔐 Migrating and verifying Redis volume ownership for the non-root runtime..."
    if [ -n "$compose_override" ]; then
        compose_command+=(-f "$compose_override")
    fi
    if ! "${compose_command[@]}" run --rm --no-deps \
        --user 0:0 --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --entrypoint /bin/sh \
        -e "REDIS_RUNTIME_UID=${REDIS_RUNTIME_UID}" \
        -e "REDIS_RUNTIME_GID=${REDIS_RUNTIME_GID}" \
        redis -ec '
            # neryth:redis-volume-ownership
            set -eu
            [ -d /data ] && [ ! -L /data ] || exit 1
            grep -Fq " /data " /proc/self/mountinfo || exit 1
            if find /data -xdev -type l -print -quit | grep -q .; then
                exit 1
            fi
            find /data -xdev -exec chown "${REDIS_RUNTIME_UID}:${REDIS_RUNTIME_GID}" {} +
            if find /data -xdev \( ! -user "$REDIS_RUNTIME_UID" -o ! -group "$REDIS_RUNTIME_GID" \) -print -quit | grep -q .; then
                exit 1
            fi
        '; then
        echo "❌ Redis volume ownership migration or verification failed."
        return 1
    fi
    REDIS_VOLUME_OWNERSHIP_VERIFIED=true
}

prepare_redis_rollback_compose_override() {
    REDIS_ROLLBACK_COMPOSE_OVERRIDE="${STATE_DIR}/redis-rollback-compose-${ROLLBACK_TAG_SHA}-$$.json"
    REDIS_ROLLBACK_COMPOSE_OVERRIDE_STAGING="${REDIS_ROLLBACK_COMPOSE_OVERRIDE}.tmp"

    case "$REDIS_ROLLBACK_IMAGE_REF" in
        ''|*$'\n'*|*$'\r'*) return 1 ;;
    esac
    if ! (
        umask 077
        set -o noclobber
        : > "$REDIS_ROLLBACK_COMPOSE_OVERRIDE"
        : > "$REDIS_ROLLBACK_COMPOSE_OVERRIDE_STAGING"
    ) || ! chmod 600 "$REDIS_ROLLBACK_COMPOSE_OVERRIDE" "$REDIS_ROLLBACK_COMPOSE_OVERRIDE_STAGING" || \
       ! jq -n --arg redis "$REDIS_ROLLBACK_IMAGE_REF" \
           '{ services: { redis: { image: $redis } } }' > "$REDIS_ROLLBACK_COMPOSE_OVERRIDE_STAGING" || \
       ! mv -f -- "$REDIS_ROLLBACK_COMPOSE_OVERRIDE_STAGING" "$REDIS_ROLLBACK_COMPOSE_OVERRIDE"; then
        echo "❌ Could not create the owner-only exact Redis rollback override." >&2
        cleanup_rollback_compose_override
        return 1
    fi
    REDIS_ROLLBACK_COMPOSE_OVERRIDE_STAGING=""
}

wait_for_redis_ping() {
    local attempt
    for attempt in $(seq 1 15); do
        if docker compose -f "$COMPOSE_FILE" exec -T redis sh -ec '
            # neryth:redis-ping-proof
            [ "$(REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --no-auth-warning --raw PING)" = PONG ]
        ' >/dev/null 2>&1; then
            return 0
        fi
        sleep 2
    done
    return 1
}

wait_for_hardened_redis_runtime() {
    local expected_image_id="${1:-}"
    local attempt container_id actual_image_id runtime_metadata
    for attempt in $(seq 1 15); do
        container_id="$(docker compose -f "$COMPOSE_FILE" ps -q redis 2>/dev/null || true)"
        if [ -n "$container_id" ] && [[ "$container_id" != *$'\n'* ]]; then
            actual_image_id="$(docker inspect --format '{{.Image}}' "$container_id" 2>/dev/null || true)"
            runtime_metadata="$(docker inspect --format '{{.State.Running}}|{{.Config.User}}|{{.HostConfig.ReadonlyRootfs}}|{{json .HostConfig.CapDrop}}|{{json .HostConfig.CapAdd}}|{{json .HostConfig.SecurityOpt}}' "$container_id" 2>/dev/null || true)"
            if { [ -z "$expected_image_id" ] || [ "$actual_image_id" = "$expected_image_id" ]; } && \
               [ "$runtime_metadata" = 'true|999:1000|true|["ALL"]|null|["no-new-privileges:true"]' ] && \
               docker compose -f "$COMPOSE_FILE" exec -T \
                   -e "REDIS_RUNTIME_UID=${REDIS_RUNTIME_UID}" \
                   -e "REDIS_RUNTIME_GID=${REDIS_RUNTIME_GID}" \
                   -e "NERYTH_RUNTIME_PROBE_SHA=${EXPECTED_SHA}" \
                   redis sh -ec '
                    # neryth:redis-runtime-proof
                    set -eu
                    [ "$(id -u)" = "$REDIS_RUNTIME_UID" ]
                    [ "$(id -g)" = "$REDIS_RUNTIME_GID" ]
                    [ "$(awk '\''$1 == "CapEff:" { print $2 }'\'' /proc/1/status)" = 0000000000000000 ]
                    [ "$(awk '\''$1 == "NoNewPrivs:" { print $2 }'\'' /proc/1/status)" = 1 ]
                    redis_probe() {
                        REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --no-auth-warning --raw "$@"
                    }
                    [ "$(redis_probe PING)" = PONG ]
                    [ "$(redis_probe CONFIG GET appendonly | tail -n 1)" = yes ]
                    probe_key="neryth:deploy:redis-runtime:${NERYTH_RUNTIME_PROBE_SHA}"
                    [ "$(redis_probe SET "$probe_key" "$NERYTH_RUNTIME_PROBE_SHA" EX 60)" = OK ]
                    [ "$(redis_probe GET "$probe_key")" = "$NERYTH_RUNTIME_PROBE_SHA" ]
                    [ "$(redis_probe WAITAOF 1 0 5000 | sed -n 1p)" -ge 1 ]
                    [ "$(redis_probe DEL "$probe_key")" = 1 ]
                    [ "$(redis_probe WAITAOF 1 0 5000 | sed -n 1p)" -ge 1 ]
                ' >/dev/null 2>&1; then
                return 0
            fi
        fi
        sleep 2
    done
    return 1
}

restore_usable_old_redis() {
    [ "$BOOTSTRAP_EMPTY_HOST" = false ] || return 0
    if restore_exact_old_redis_before_activation && wait_for_redis_ping; then
        return 0
    fi

    echo "↩️  Recreating Redis from the immutable pre-deploy image..."
    prepare_redis_rollback_compose_override || return 1
    if ! docker compose -f "$COMPOSE_FILE" -f "$REDIS_ROLLBACK_COMPOSE_OVERRIDE" \
        up -d --no-build --no-deps --force-recreate redis; then
        return 1
    fi
    wait_for_hardened_redis_runtime "$REDIS_IMAGE_ID"
}

frontend_container_uses_caddy_identity() {
    local container_id="$1"
    local configured_user
    configured_user="$(docker inspect --format '{{.Config.User}}' "$container_id" 2>/dev/null)" || return 1
    [ "$configured_user" = "${CADDY_RUNTIME_UID}" ] || \
        [ "$configured_user" = "${CADDY_RUNTIME_UID}:${CADDY_RUNTIME_GID}" ]
}

restore_exact_old_frontend_before_activation() {
    [ "$BOOTSTRAP_EMPTY_HOST" = false ] || return 0
    [ -n "$OLD_FRONTEND_CONTAINER_ID" ] && [ -n "$FRONTEND_IMAGE_ID" ] && [ -n "$OLD_FRONTEND_CONFIG_HASH" ] || return 1
    if verify_container_tuple "$OLD_FRONTEND_CONTAINER_ID" "$FRONTEND_IMAGE_ID" "$OLD_FRONTEND_CONFIG_HASH" true; then
        return 0
    fi
    verify_container_tuple "$OLD_FRONTEND_CONTAINER_ID" "$FRONTEND_IMAGE_ID" "$OLD_FRONTEND_CONFIG_HASH" false || return 1
    echo "↩️  Restarting the exact pre-activation frontend container..."
    docker start "$OLD_FRONTEND_CONTAINER_ID" >/dev/null
    verify_container_tuple "$OLD_FRONTEND_CONTAINER_ID" "$FRONTEND_IMAGE_ID" "$OLD_FRONTEND_CONFIG_HASH" true
}

ensure_caddy_volume_ownership() {
    local compose_override="${1:-}"
    local -a compose_command=(docker compose -f "$COMPOSE_FILE")
    CADDY_VOLUME_OWNERSHIP_STARTED=true

    if [ "$BOOTSTRAP_EMPTY_HOST" = false ] && \
       verify_container_tuple "$OLD_FRONTEND_CONTAINER_ID" "$FRONTEND_IMAGE_ID" "$OLD_FRONTEND_CONFIG_HASH" true; then
        if ! frontend_container_uses_caddy_identity "$OLD_FRONTEND_CONTAINER_ID"; then
            echo "⏸️  Stopping the exact root-era frontend before Caddy volume ownership migration..."
            docker stop "$OLD_FRONTEND_CONTAINER_ID" >/dev/null
            verify_container_tuple "$OLD_FRONTEND_CONTAINER_ID" "$FRONTEND_IMAGE_ID" "$OLD_FRONTEND_CONFIG_HASH" false || {
                echo "❌ Exact frontend identity changed while entering the Caddy ownership boundary."
                return 1
            }
        fi
    fi

    echo "🔐 Migrating and verifying Caddy volume ownership for the non-root runtime..."
    if [ -n "$compose_override" ]; then
        compose_command+=(-f "$compose_override")
    fi
    if ! "${compose_command[@]}" run --rm --no-deps \
        --user 0:0 --cap-drop ALL --cap-drop NET_BIND_SERVICE \
        --cap-add CHOWN --cap-add DAC_OVERRIDE --entrypoint /bin/sh \
        -e "CADDY_RUNTIME_UID=${CADDY_RUNTIME_UID}" \
        -e "CADDY_RUNTIME_GID=${CADDY_RUNTIME_GID}" \
        frontend -ec '
            # neryth:caddy-volume-ownership
            set -eu
            for path in /data /config; do
                [ -d "$path" ] && [ ! -L "$path" ] || exit 1
                grep -Fq " ${path} " /proc/self/mountinfo || exit 1
            done
            if find /data /config -xdev -type l -print -quit | grep -q .; then
                exit 1
            fi
            find /data /config -xdev -exec chown "${CADDY_RUNTIME_UID}:${CADDY_RUNTIME_GID}" {} +
            if find /data /config -xdev \( ! -user "$CADDY_RUNTIME_UID" -o ! -group "$CADDY_RUNTIME_GID" \) -print -quit | grep -q .; then
                exit 1
            fi
        '; then
        echo "❌ Caddy volume ownership migration or verification failed."
        return 1
    fi
    CADDY_VOLUME_OWNERSHIP_VERIFIED=true
}

collect_service_container_ids() {
    local service="$1"
    local output
    output="$(docker compose -f "$COMPOSE_FILE" ps -a -q "$service" 2>/dev/null)" || return 1
    if [ -n "$output" ] && ! while IFS= read -r container_id; do
        [[ "$container_id" =~ ^[A-Za-z0-9_.:-]+$ ]] || exit 1
    done <<<"$output"; then
        return 1
    fi
    printf '%s' "$output"
}

verify_collected_containers_stopped() {
    local ids="$1"
    local container_id
    local running
    local remaining
    [ -n "$ids" ] || return 0
    while IFS= read -r container_id; do
        if running="$(docker inspect --format '{{.State.Running}}' "$container_id" 2>/dev/null)"; then
            [ "$running" = false ] || return 1
        else
            remaining="$(docker container ls -a -q --no-trunc --filter "id=${container_id}" 2>/dev/null)" || return 1
            [ -z "$remaining" ] || return 1
        fi
    done <<<"$ids"
}

stop_current_writers_fail_closed() {
    local backend_ids
    local worker_ids
    local combined_ids
    backend_ids="$(collect_service_container_ids backend)" || return 1
    worker_ids="$(collect_service_container_ids worker)" || return 1
    combined_ids="$(printf '%s\n%s\n' "$backend_ids" "$worker_ids" | sed '/^$/d')"
    if [ -n "$combined_ids" ]; then
        # IDs are syntax-validated and intentionally expanded.
        # shellcheck disable=SC2086
        docker stop $combined_ids >/dev/null 2>&1 || return 1
    fi
    verify_collected_containers_stopped "$backend_ids" || return 1
    verify_collected_containers_stopped "$worker_ids" || return 1
    require_no_running_writers
}

owner_psql() {
    docker compose -f "$COMPOSE_FILE" exec -T db \
        psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt \
        -v app_user="${APP_DB_USER:-neryth_app}" \
        "$@" \
        -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}"
}

validate_postgres_wal_archive_compose_contract() {
    local rendered expected_image compat_mode
    command -v jq >/dev/null 2>&1 || {
        echo "❌ jq is required to validate the PostgreSQL WAL archive contract."
        return 1
    }
    compat_mode="${NERYTH_SOURCE_PG15_COMPAT_MODE:-disabled}"
    case "$compat_mode" in
        disabled) expected_image="$PG16_IMAGE" ;;
        final-capture) expected_image="$SOURCE_PG15_IMAGE" ;;
        *)
            echo "❌ NERYTH_SOURCE_PG15_COMPAT_MODE must be disabled or final-capture."
            return 1
            ;;
    esac
    if [ "$compat_mode" = final-capture ] && [ "${NERYTH_POSTGRES_IMAGE:-}" != "$SOURCE_PG15_IMAGE" ]; then
        echo "❌ Source PG15 compatibility requires the exact audited legacy image digest."
        return 1
    fi
    if [ "$compat_mode" = disabled ] && [ -n "${NERYTH_POSTGRES_IMAGE:-}" ] && \
       [ "$NERYTH_POSTGRES_IMAGE" != "$PG16_IMAGE" ]; then
        echo "❌ Production PostgreSQL image override is not the exact PG16 release digest."
        return 1
    fi
    rendered="$(docker compose -f "$COMPOSE_FILE" config --format json)" || {
        echo "❌ Production Compose configuration could not be rendered safely."
        return 1
    }
    jq -e --arg expectedImage "$expected_image" '
      def wal_mount($service):
        [.services[$service].volumes[]? |
          select(.type == "volume" and .target == "/var/lib/postgresql/wal-archive")];
      .services.db.image == $expectedImage and
      .services["wal-archive-init"].image == .services.db.image and
      .services["wal-archive-init"].user == "0:0" and
      .services["wal-archive-init"].restart == "no" and
      (.services["wal-archive-init"].command == [
        "install -d -m 0700 -o postgres -g postgres /var/lib/postgresql/wal-archive"
      ]) and
      .services.db.depends_on["wal-archive-init"].condition == "service_completed_successfully" and
      (.services.db.command | index("archive_mode=on")) != null and
      (.services.db.command | index(
        "archive_command=test ! -f /var/lib/postgresql/wal-archive/%f && cp %p /var/lib/postgresql/wal-archive/%f"
      )) != null and
      (.services.db.command | index("archive_timeout=3600s")) != null and
      (wal_mount("db") | length) == 1 and
      (wal_mount("wal-archive-init") | length) == 1 and
      (wal_mount("db")[0].source == wal_mount("wal-archive-init")[0].source) and
      (.volumes | has("postgres_wal_archive"))
    ' <<<"$rendered" >/dev/null || {
        echo "❌ Production Compose is missing the exact release PostgreSQL owner-only WAL archive contract."
        return 1
    }
}

validate_postgres_wal_archive_runtime() {
    local settings expected_version_pattern
    case "${NERYTH_SOURCE_PG15_COMPAT_MODE:-disabled}" in
        disabled) expected_version_pattern='^16[0-9]{4}\|' ;;
        final-capture) expected_version_pattern='^15[0-9]{4}\|' ;;
        *)
            echo "❌ PostgreSQL runtime compatibility mode is invalid."
            return 1
            ;;
    esac
    settings="$(owner_psql <<'SQL'
/* neryth:wal-archive-runtime */
SELECT
  current_setting('server_version_num'),
  current_setting('archive_mode'),
  current_setting('archive_command'),
  (SELECT setting FROM pg_settings WHERE name = 'archive_timeout');
SQL
)" || return 1
    [[ "$settings" =~ $expected_version_pattern ]] && \
      [ "${settings#*|}" = 'on|test ! -f /var/lib/postgresql/wal-archive/%f && cp %p /var/lib/postgresql/wal-archive/%f|3600' ] || {
        echo "❌ Live PostgreSQL version or WAL archive settings do not match the exact release contract."
        return 1
    }
    docker compose -f "$COMPOSE_FILE" exec -T --user postgres db sh -eu -c '
      path=/var/lib/postgresql/wal-archive
      [ -d "$path" ] && [ ! -L "$path" ]
      [ "$(stat -c "%u" "$path")" = "$(id -u)" ]
      [ "$(stat -c "%a" "$path")" = 700 ]
      [ -w "$path" ]
    ' || {
        echo "❌ PostgreSQL WAL archive spool is not owner-only and writable by postgres."
        return 1
    }
}

require_empty_host_state() {
    local compose_project
    local container_ids
    local volume_ids
    local all_volume_names
    local expected_volume_name
    local volume_suffix

    if [ -e "$DEPLOYED_SHA_FILE" ] || [ -L "$DEPLOYED_SHA_FILE" ]; then
        echo "❌ Empty-host bootstrap refuses an existing deployed marker."
        return 1
    fi
    if [ -e "$RECOVERY_MANIFEST" ] || [ -L "$RECOVERY_MANIFEST" ]; then
        echo "❌ Empty-host bootstrap refuses existing forward-recovery state."
        return 1
    fi
    if [ -e "$RELEASE_IMAGE_DIGESTS_FILE" ] || [ -L "$RELEASE_IMAGE_DIGESTS_FILE" ]; then
        echo "❌ Empty-host bootstrap refuses an existing release-image manifest."
        return 1
    fi
    compose_project="$COMPOSE_PROJECT_NAME"
    [[ "$compose_project" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || {
        echo "❌ Compose project identity is unsafe or empty."
        return 1
    }
    container_ids="$(docker container ls -a -q --filter "label=com.docker.compose.project=${compose_project}")" || return 1
    [ -z "$container_ids" ] || {
        echo "❌ Empty-host bootstrap refuses existing Neryth containers."
        return 1
    }
    # Refuse all Compose-owned state volumes, not merely pgdata. A leftover
    # upload or Redis volume is also evidence that this is not an empty host.
    volume_ids="$(docker volume ls -q --filter "label=com.docker.compose.project=${compose_project}")" || return 1
    [ -z "$volume_ids" ] || {
        echo "❌ Empty-host bootstrap refuses existing Neryth volumes or a production DB."
        return 1
    }
    all_volume_names=$'\n'"$(docker volume ls -q)"$'\n' || return 1
    for volume_suffix in pgdata postgres_wal_archive redis_data uploads caddy_data caddy_config; do
        expected_volume_name="${compose_project}_${volume_suffix}"
        case "$all_volume_names" in
            *$'\n'"$expected_volume_name"$'\n'*)
                echo "❌ Empty-host bootstrap refuses existing Neryth volume name: ${expected_volume_name}."
                return 1
                ;;
        esac
    done
    [ -z "$(docker compose -f "$COMPOSE_FILE" ps -a -q)" ] || {
        echo "❌ Empty-host bootstrap refuses Compose-visible containers."
        return 1
    }
}

provision_app_database_roles() {
    local app_user="${APP_DB_USER:-neryth_app}"
    local app_password="${APP_DB_PASSWORD:-}"
    [[ "$app_user" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || {
        echo "❌ APP_DB_USER is invalid."
        return 1
    }
    [ "${#app_password}" -ge 32 ] && [[ "$app_password" != *$'\n'* ]] && [[ "$app_password" != *$'\r'* ]] || {
        echo "❌ APP_DB_PASSWORD must be at least 32 characters without line breaks."
        return 1
    }

    # Values cross the Docker boundary only through environment inheritance.
    # psql \getenv keeps the password out of host and container process argv.
    APP_DB_USER="$app_user" APP_DB_PASSWORD="$app_password" \
        docker compose -f "$COMPOSE_FILE" exec -T \
        -e APP_DB_USER -e APP_DB_PASSWORD db \
        psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt \
        -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" <<'SQL'
\getenv app_user APP_DB_USER
\getenv app_password APP_DB_PASSWORD
SELECT format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS', 'app_tenant_role')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_tenant_role') \gexec
SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS', :'app_user')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user') \gexec
SELECT format('ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L', :'app_user', :'app_password') \gexec
SELECT format('GRANT %I TO %I', 'app_tenant_role', :'app_user') \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'app_user') \gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'app_user') \gexec
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', :'app_user') \gexec
SELECT format('GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO %I', :'app_user') \gexec
SELECT format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO %I', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO %I', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO %I', :'app_user') \gexec
SQL
}

verify_new_runtime_images() {
    [ "$(current_service_image backend)" = "$NEW_BACKEND_IMAGE_ID" ] &&
        [ "$(current_service_image worker)" = "$NEW_WORKER_IMAGE_ID" ] &&
        [ "$(current_service_image frontend)" = "$NEW_FRONTEND_IMAGE_ID" ]
}

classify_email_migrations() {
    local output
    local line
    local name checksum started_at finished rolled_back extra separators
    local one_rows=0 one_successes=0 one_success_at=0 one_max_rollback_at=0 one_invalid=false
    local two_rows=0 two_successes=0 two_success_at=0 two_min_started_at="" two_max_rollback_at=0 two_invalid=false

    output="$(owner_psql \
        -v migration_one="$EMAIL_MIGRATION_ONE" \
        -v migration_two="$EMAIL_MIGRATION_TWO" \
        -v checksum_one="$EMAIL_MIGRATION_ONE_CHECKSUM" \
        -v checksum_two="$EMAIL_MIGRATION_TWO_CHECKSUM" <<'SQL'
/* neryth:migration-history */
WITH expected(migration_name, expected_checksum, ordinal) AS (
  VALUES
    (:'migration_one'::text, :'checksum_one'::text, 1),
    (:'migration_two'::text, :'checksum_two'::text, 2)
)
SELECT history.migration_name || '|' || history.checksum || '|' ||
       ((extract(epoch FROM history.started_at) * 1000000)::bigint)::text || '|' ||
       CASE WHEN history.finished_at IS NULL THEN '0' ELSE '1' END || '|' ||
       CASE WHEN history.rolled_back_at IS NULL THEN '0' ELSE '1' END
  FROM "_prisma_migrations" AS history
  JOIN expected ON expected.migration_name = history.migration_name
 ORDER BY expected.ordinal, history.started_at, history.id;
SQL
    )" || return 1

    EMAIL_MIGRATION_ONE_STATE=""
    EMAIL_MIGRATION_TWO_STATE=""
    while IFS= read -r line; do
        [ -n "$line" ] || continue
        separators="${line//[^|]/}"
        [ "${#separators}" -eq 4 ] || return 1
        IFS='|' read -r name checksum started_at finished rolled_back extra <<<"$line"
        [ -z "$extra" ] && [[ "$checksum" =~ ^[0-9a-f]{64}$ ]] &&
            [[ "$started_at" =~ ^[0-9]+$ ]] && [[ "$finished" =~ ^[01]$ ]] &&
            [[ "$rolled_back" =~ ^[01]$ ]] || return 1
        case "$name" in
            "$EMAIL_MIGRATION_ONE")
                one_rows=$((one_rows + 1))
                [ "$checksum" = "$EMAIL_MIGRATION_ONE_CHECKSUM" ] || one_invalid=true
                if [ "$rolled_back" = 1 ]; then
                    [ "$started_at" -le "$one_max_rollback_at" ] || one_max_rollback_at="$started_at"
                elif [ "$finished" = 1 ]; then
                    one_successes=$((one_successes + 1))
                    one_success_at="$started_at"
                else
                    one_invalid=true
                fi
                ;;
            "$EMAIL_MIGRATION_TWO")
                two_rows=$((two_rows + 1))
                if [ -z "$two_min_started_at" ] || [ "$started_at" -lt "$two_min_started_at" ]; then
                    two_min_started_at="$started_at"
                fi
                [ "$checksum" = "$EMAIL_MIGRATION_TWO_CHECKSUM" ] || two_invalid=true
                if [ "$rolled_back" = 1 ]; then
                    [ "$started_at" -le "$two_max_rollback_at" ] || two_max_rollback_at="$started_at"
                elif [ "$finished" = 1 ]; then
                    two_successes=$((two_successes + 1))
                    two_success_at="$started_at"
                else
                    two_invalid=true
                fi
                ;;
            *) return 1 ;;
        esac
    done <<<"$output"

    if [ "$one_rows" -eq 0 ]; then
        EMAIL_MIGRATION_ONE_STATE=pending
    elif [ "$one_invalid" = true ] || [ "$one_successes" -ne 1 ] || [ "$one_max_rollback_at" -ge "$one_success_at" ]; then
        EMAIL_MIGRATION_ONE_STATE=invalid
    else
        EMAIL_MIGRATION_ONE_STATE=applied
    fi
    if [ "$two_rows" -eq 0 ]; then
        EMAIL_MIGRATION_TWO_STATE=pending
    elif [ "$two_invalid" = true ] || [ "$two_successes" -ne 1 ] || [ "$two_max_rollback_at" -ge "$two_success_at" ] || \
        [ "$EMAIL_MIGRATION_ONE_STATE" != applied ] || [ "$one_success_at" -ge "$two_min_started_at" ]; then
        EMAIL_MIGRATION_TWO_STATE=invalid
    else
        EMAIL_MIGRATION_TWO_STATE=applied
    fi
}

require_nonnegative_count() {
    local value="$1"
    [[ "$value" =~ ^[0-9]+$ ]]
}

app_session_count() {
    owner_psql <<'SQL'
/* neryth:app-sessions */
SELECT count(*)
  FROM pg_stat_activity
 WHERE usename = :'app_user'
   AND pid <> pg_backend_pid();
SQL
}

require_zero_app_sessions() {
    local count
    count="$(app_session_count)" || return 1
    require_nonnegative_count "$count" || return 1
    if [ "$count" -ne 0 ]; then
        echo "❌ Application-role PostgreSQL sessions remain active."
        return 1
    fi
}

retired_email_queue_runnable_count() {
    docker compose -f "$COMPOSE_FILE" exec -T redis sh -eu -c '
      export REDISCLI_AUTH="$REDIS_PASSWORD"
      exec redis-cli --no-auth-warning --raw EVAL \
        '\''return redis.call("LLEN", KEYS[1]) + redis.call("LLEN", KEYS[2]) + redis.call("ZCARD", KEYS[3]) + redis.call("ZCARD", KEYS[4]) + redis.call("ZCARD", KEYS[5]) + redis.call("LLEN", KEYS[6])'\'' \
        6 \
        bull:email-notification:wait \
        bull:email-notification:active \
        bull:email-notification:delayed \
        bull:email-notification:prioritized \
        bull:email-notification:waiting-children \
        bull:email-notification:paused
    '
}

active_email_lease_count() {
    owner_psql <<'SQL'
/* neryth:active-email-leases */
SELECT count(*)
  FROM notification_outbox
 WHERE channel = 'EMAIL'
   AND status = 'PROCESSING'
   AND "lockExpiresAt" > CURRENT_TIMESTAMP;
SQL
}

expired_email_lease_count() {
    owner_psql <<'SQL'
/* neryth:expired-email-leases */
SELECT count(*)
  FROM notification_outbox
 WHERE channel = 'EMAIL'
   AND status = 'PROCESSING'
   AND ("lockExpiresAt" IS NULL OR "lockExpiresAt" <= CURRENT_TIMESTAMP);
SQL
}

built_service_image_id() {
    local service="$1"
    local image_ref compose_config project_name
    # Resolve the tag that `docker compose build` just updated. `compose images`
    # is container-oriented and can still return the prior release while the
    # old containers are running, which would bind pre-commit verification to
    # the rollback image instead of the newly built image.
    compose_config="$(docker compose -f "$COMPOSE_FILE" config --format json 2>/dev/null)" || return 1
    image_ref="$(jq -r --arg service "$service" '.services[$service].image // empty' <<< "$compose_config")" || return 1
    if [ -z "$image_ref" ]; then
        project_name="$(jq -er '.name | select(type == "string" and length > 0)' <<< "$compose_config")" || return 1
        [[ "$project_name" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || return 1
        [[ "$service" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*$ ]] || return 1
        image_ref="${project_name}-${service}"
    fi

    [ -n "$image_ref" ] && [[ "$image_ref" != *$'\n'* ]] || return 1
    docker image inspect --format '{{.Id}}' "$image_ref"
}

write_recovery_manifest() {
    RECOVERY_MANIFEST_STAGING="${RECOVERY_MANIFEST}.tmp.$$"
    if [ -e "$RECOVERY_MANIFEST" ] || [ -L "$RECOVERY_MANIFEST" ] || [ -e "$RECOVERY_MANIFEST_STAGING" ]; then
        echo "❌ Forward-recovery state already exists; refusing to overwrite it."
        return 1
    fi
    if ! (
        umask 077
        set -o noclobber
        : > "$RECOVERY_MANIFEST_STAGING"
    ) || ! chmod 600 "$RECOVERY_MANIFEST_STAGING"; then
        return 1
    fi
    if ! jq -n \
        --arg expectedSha "$EXPECTED_SHA" \
        --arg runningReleaseSha "$RUNNING_RELEASE_SHA" \
        --arg migrationOne "$EMAIL_MIGRATION_ONE" \
        --arg migrationOneChecksum "$EMAIL_MIGRATION_ONE_CHECKSUM" \
        --arg migrationTwo "$EMAIL_MIGRATION_TWO" \
        --arg migrationTwoChecksum "$EMAIL_MIGRATION_TWO_CHECKSUM" \
        --arg oldBackendId "$OLD_BACKEND_CONTAINER_ID" \
        --arg oldBackendImage "$BACKEND_IMAGE_ID" \
        --arg oldBackendConfig "$OLD_BACKEND_CONFIG_HASH" \
        --arg oldWorkerId "$OLD_WORKER_CONTAINER_ID" \
        --arg oldWorkerImage "$WORKER_IMAGE_ID" \
        --arg oldWorkerConfig "$OLD_WORKER_CONFIG_HASH" \
        --arg oldFrontendId "$OLD_FRONTEND_CONTAINER_ID" \
        --arg oldFrontendImage "$FRONTEND_IMAGE_ID" \
        --arg oldFrontendConfig "$OLD_FRONTEND_CONFIG_HASH" \
        --arg newBackendImage "$NEW_BACKEND_IMAGE_ID" \
        --arg newWorkerImage "$NEW_WORKER_IMAGE_ID" \
        --arg newFrontendImage "$NEW_FRONTEND_IMAGE_ID" \
        '{
          version: 1,
          expectedSha: $expectedSha,
          runningReleaseSha: $runningReleaseSha,
          migrations: [
            {name: $migrationOne, checksum: $migrationOneChecksum},
            {name: $migrationTwo, checksum: $migrationTwoChecksum}
          ],
          old: {
            backend: {containerId: $oldBackendId, imageId: $oldBackendImage, configHash: $oldBackendConfig},
            worker: {containerId: $oldWorkerId, imageId: $oldWorkerImage, configHash: $oldWorkerConfig},
            frontend: {containerId: $oldFrontendId, imageId: $oldFrontendImage, configHash: $oldFrontendConfig}
          },
          new: {
            backend: {imageId: $newBackendImage},
            worker: {imageId: $newWorkerImage},
            frontend: {imageId: $newFrontendImage}
          }
        }' > "$RECOVERY_MANIFEST_STAGING"; then
        return 1
    fi
    mv -f -- "$RECOVERY_MANIFEST_STAGING" "$RECOVERY_MANIFEST"
    RECOVERY_MANIFEST_STAGING=""
    chmod 600 "$RECOVERY_MANIFEST"
}

write_deployed_marker() {
    (
        umask 077
        printf '%s\n' "$1" > "${DEPLOYED_SHA_FILE}.tmp"
    )
    mv -f -- "${DEPLOYED_SHA_FILE}.tmp" "$DEPLOYED_SHA_FILE"
    chmod 600 "$DEPLOYED_SHA_FILE"
    [ "$(tr -d '[:space:]' < "$DEPLOYED_SHA_FILE")" = "$1" ]
}

validate_release_image_manifest_file() {
    local file="$1"
    local expected_sha="${2:-}"
    local expected_backend="${3:-}"
    local expected_worker="${4:-}"
    local expected_frontend="${5:-}"
    local mode owner

    [ -f "$file" ] && [ ! -L "$file" ] || return 1
    owner="$(stat -c '%u' "$file" 2>/dev/null || stat -f '%u' "$file")" || return 1
    mode="$(stat -c '%a' "$file" 2>/dev/null || stat -f '%Lp' "$file")" || return 1
    [ "$owner" = "$(id -u)" ] && [ "$mode" = 600 ] || return 1
    jq -e \
        --arg sha "$expected_sha" \
        --arg backend "$expected_backend" \
        --arg worker "$expected_worker" \
        --arg frontend "$expected_frontend" '
          type == "object" and keys == ["images", "sha", "version"] and
          .version == 1 and
          (.sha | type == "string" and test("^[0-9a-f]{40}$")) and
          (.images | type == "object" and keys == ["backend", "frontend", "worker"]) and
          (.images.backend | type == "string" and test("^sha256:[0-9a-f]{64}$")) and
          (.images.worker | type == "string" and test("^sha256:[0-9a-f]{64}$")) and
          (.images.frontend | type == "string" and test("^sha256:[0-9a-f]{64}$")) and
          ($sha == "" or .sha == $sha) and
          ($backend == "" or .images.backend == $backend) and
          ($worker == "" or .images.worker == $worker) and
          ($frontend == "" or .images.frontend == $frontend)
        ' "$file" >/dev/null
}

write_release_image_manifest() {
    local sha="$1"
    local backend="$2"
    local worker="$3"
    local frontend="$4"

    [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || return 1
    [[ "$backend" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
    [[ "$worker" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
    [[ "$frontend" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1

    if [ -e "$RELEASE_IMAGE_DIGESTS_FILE" ] || [ -L "$RELEASE_IMAGE_DIGESTS_FILE" ]; then
        validate_release_image_manifest_file "$RELEASE_IMAGE_DIGESTS_FILE" || {
            echo "❌ Existing release-image manifest is unsafe or malformed."
            return 1
        }
        if validate_release_image_manifest_file \
            "$RELEASE_IMAGE_DIGESTS_FILE" "$sha" "$backend" "$worker" "$frontend"; then
            return 0
        fi
        RELEASE_IMAGE_DIGESTS_ROLLBACK="${RELEASE_IMAGE_DIGESTS_FILE}.rollback.$$"
        [ ! -e "$RELEASE_IMAGE_DIGESTS_ROLLBACK" ] && [ ! -L "$RELEASE_IMAGE_DIGESTS_ROLLBACK" ] || return 1
        install -m 600 "$RELEASE_IMAGE_DIGESTS_FILE" "$RELEASE_IMAGE_DIGESTS_ROLLBACK" || return 1
        RELEASE_IMAGE_DIGESTS_HAD_PREVIOUS=true
    else
        RELEASE_IMAGE_DIGESTS_HAD_PREVIOUS=false
    fi

    RELEASE_IMAGE_DIGESTS_STAGING="$(mktemp "${RELEASE_IMAGE_DIGESTS_FILE}.tmp.XXXXXX")" || return 1
    chmod 600 "$RELEASE_IMAGE_DIGESTS_STAGING" || return 1
    jq -n \
        --arg sha "$sha" \
        --arg backend "$backend" \
        --arg worker "$worker" \
        --arg frontend "$frontend" \
        '{version: 1, sha: $sha, images: {backend: $backend, worker: $worker, frontend: $frontend}}' \
        > "$RELEASE_IMAGE_DIGESTS_STAGING" || return 1
    validate_release_image_manifest_file \
        "$RELEASE_IMAGE_DIGESTS_STAGING" "$sha" "$backend" "$worker" "$frontend" || return 1

    RELEASE_IMAGE_DIGESTS_CHANGED=true
    mv -f -- "$RELEASE_IMAGE_DIGESTS_STAGING" "$RELEASE_IMAGE_DIGESTS_FILE" || return 1
    RELEASE_IMAGE_DIGESTS_STAGING=""
    validate_release_image_manifest_file \
        "$RELEASE_IMAGE_DIGESTS_FILE" "$sha" "$backend" "$worker" "$frontend"
}

restore_release_image_manifest() {
    [ "$RELEASE_IMAGE_DIGESTS_CHANGED" = true ] || return 0
    if [ "$RELEASE_IMAGE_DIGESTS_HAD_PREVIOUS" = true ]; then
        [ -f "$RELEASE_IMAGE_DIGESTS_ROLLBACK" ] && [ ! -L "$RELEASE_IMAGE_DIGESTS_ROLLBACK" ] || return 1
        mv -f -- "$RELEASE_IMAGE_DIGESTS_ROLLBACK" "$RELEASE_IMAGE_DIGESTS_FILE" || return 1
        RELEASE_IMAGE_DIGESTS_ROLLBACK=""
        validate_release_image_manifest_file "$RELEASE_IMAGE_DIGESTS_FILE" || return 1
    else
        rm -f -- "$RELEASE_IMAGE_DIGESTS_FILE" || return 1
        [ ! -e "$RELEASE_IMAGE_DIGESTS_FILE" ] && [ ! -L "$RELEASE_IMAGE_DIGESTS_FILE" ] || return 1
    fi
    RELEASE_IMAGE_DIGESTS_CHANGED=false
}

finalize_release_image_manifest() {
    if [ -n "$RELEASE_IMAGE_DIGESTS_ROLLBACK" ]; then
        rm -f -- "$RELEASE_IMAGE_DIGESTS_ROLLBACK" || return 1
        RELEASE_IMAGE_DIGESTS_ROLLBACK=""
    fi
    RELEASE_IMAGE_DIGESTS_CHANGED=false
}

remove_recovery_manifest() {
    rm -f -- "$RECOVERY_MANIFEST" || return 1
    [ ! -e "$RECOVERY_MANIFEST" ] && [ ! -L "$RECOVERY_MANIFEST" ]
}

read_deployed_marker() {
    local require_owner_only="$1"
    local mode
    local owner
    local value
    [ -f "$DEPLOYED_SHA_FILE" ] && [ ! -L "$DEPLOYED_SHA_FILE" ] || return 1
    owner="$(stat -c '%u' "$DEPLOYED_SHA_FILE" 2>/dev/null || stat -f '%u' "$DEPLOYED_SHA_FILE")" || return 1
    [ "$owner" = "$(id -u)" ] || return 1
    mode="$(stat -c '%a' "$DEPLOYED_SHA_FILE" 2>/dev/null || stat -f '%Lp' "$DEPLOYED_SHA_FILE")" || return 1
    if [ "$require_owner_only" = true ]; then
        [ "$mode" = 600 ] || return 1
    else
        chmod 600 "$DEPLOYED_SHA_FILE" || return 1
    fi
    value="$(tr -d '\n' < "$DEPLOYED_SHA_FILE")"
    [[ "$value" =~ ^[0-9a-fA-F]{40}$ ]] || return 1
    printf '%s' "$value" | tr '[:upper:]' '[:lower:]'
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
    local expected_repo_sha="${5:-}"
    local expected_release_sha="${6:-}"
    local expected_backend_image="${7:-}"
    local expected_worker_image="${8:-}"
    local expected_frontend_image="${9:-}"
    local attempt

    for attempt in $(seq 1 "$attempts"); do
        if MONITOR_MODE=deploy-precommit \
            MONITOR_EXPECTED_REPO_SHA="$expected_repo_sha" \
            MONITOR_EXPECTED_RELEASE_SHA="$expected_release_sha" \
            MONITOR_EXPECTED_BACKEND_IMAGE="$expected_backend_image" \
            MONITOR_EXPECTED_WORKER_IMAGE="$expected_worker_image" \
            MONITOR_EXPECTED_FRONTEND_IMAGE="$expected_frontend_image" \
            CHECK_SERVICE_WORKER="$check_service_worker" CHECK_LANDING="$check_landing" \
            "${SCRIPT_DIR}/monitor.sh"; then
            return 0
        fi
        echo "   ${label} not healthy yet (${attempt}/${attempts})..."
        sleep 5
    done
    return 1
}

wait_for_local_application_health() {
    local attempt service container_id status
    for attempt in $(seq 1 12); do
        local all_healthy=true
        for service in backend worker frontend; do
            container_id="$(docker compose -f "$COMPOSE_FILE" ps -q "$service" 2>/dev/null || true)"
            if [ -z "$container_id" ]; then
                all_healthy=false
                continue
            fi
            status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$container_id" 2>/dev/null || true)"
            case "$status" in healthy|running) ;; *) all_healthy=false ;; esac
        done
        if [ "$all_healthy" = true ] && docker compose -f "$COMPOSE_FILE" exec -T backend \
            wget --quiet --tries=1 --spider http://localhost:3001/api/health/live; then
            return 0
        fi
        echo "   Local application health not ready (${attempt}/12)..."
        sleep 5
    done
    return 1
}

wait_for_rollback_health() {
    if [ "$PREPARE_SERVER_SWITCH_TARGET" = true ]; then
        wait_for_local_application_health
    else
        wait_for_health "Rollback" 12 false false \
            "$EXPECTED_SHA" "$RUNNING_RELEASE_SHA" \
            "$BACKEND_IMAGE_ID" "$WORKER_IMAGE_ID" "$FRONTEND_IMAGE_ID"
    fi
}

verify_server_switch_target_runtime_barriers() {
    local service container_id runtime_env write_mode_count commissioning_count

    for service in backend worker; do
        container_id="$(docker compose -f "$COMPOSE_FILE" ps -q "$service" 2>/dev/null || true)"
        [ -n "$container_id" ] || {
            echo "❌ Server-switch target ${service} container is missing."
            return 1
        }
        runtime_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$container_id" 2>/dev/null)" || {
            echo "❌ Server-switch target ${service} runtime environment could not be inspected."
            return 1
        }
        write_mode_count="$(grep -Fxc 'CUTOVER_WRITE_MODE=blocked' <<<"$runtime_env" || true)"
        commissioning_count="$(grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false' <<<"$runtime_env" || true)"
        [ "$write_mode_count" -eq 1 ] && [ "$commissioning_count" -eq 1 ] || {
            echo "❌ Server-switch target ${service} is not exactly write-blocked with commissioning disabled."
            return 1
        }
        [ "$(grep -Ec '^CUTOVER_WRITE_MODE=' <<<"$runtime_env" || true)" -eq 1 ] && \
            [ "$(grep -Ec '^CUTOVER_CONTROL_PLANE_COMMISSIONING=' <<<"$runtime_env" || true)" -eq 1 ] || {
                echo "❌ Server-switch target ${service} has ambiguous cutover runtime settings."
                return 1
            }
    done
}

verify_server_switch_target_schedule_quiescence() {
    local crontab_inventory current_crontab unit state timer
    local schedule_units=(
        neryth-monitor.service neryth-monitor.timer
        neryth-wal-archive.service neryth-wal-archive.timer
        neryth-backup.service neryth-backup.timer
        neryth-pitr-local.service neryth-pitr-local.timer
        neryth-pitr-base.service neryth-pitr-base.timer
    )
    local schedule_timers=(
        neryth-monitor.timer
        neryth-wal-archive.timer
        neryth-backup.timer
        neryth-pitr-local.timer
        neryth-pitr-base.timer
    )

    command -v systemctl >/dev/null 2>&1 || {
        echo "❌ systemctl is required to prove server-switch target schedule quiescence."
        return 1
    }
    command -v crontab >/dev/null 2>&1 || {
        echo "❌ crontab is required to prove the server-switch target has no legacy schedule."
        return 1
    }
    if crontab_inventory="$(LC_ALL=C crontab -l 2>&1)"; then
        current_crontab="$crontab_inventory"
    else
        case "$crontab_inventory" in
            *"no crontab for "*) current_crontab="" ;;
            *)
                echo "❌ Existing crontab could not be inventoried safely; target schedule ownership is unknown."
                return 1
                ;;
        esac
    fi
    if grep -Eq '/(neryth[^[:space:]]*|ship_maint)/scripts/(backup|monitor|wal-archive|pitr-local-rotate|pitr-base-backup)\.sh([[:space:]]|$)' <<<"$current_crontab"; then
        echo "❌ Server-switch target still has a legacy Neryth cron entry."
        return 1
    fi

    for unit in "${schedule_units[@]}"; do
        state="$(systemctl show "$unit" --property=LoadState --value 2>/dev/null)" || return 1
        [ "$state" = loaded ] || {
            echo "❌ Server-switch target schedule unit is not loaded: ${unit}"
            return 1
        }
        state="$(systemctl show "$unit" --property=ActiveState --value 2>/dev/null)" || return 1
        [ "$state" = inactive ] || {
            echo "❌ Server-switch target schedule unit is not inactive: ${unit}"
            return 1
        }
    done
    for timer in "${schedule_timers[@]}"; do
        state="$(systemctl show "$timer" --property=UnitFileState --value 2>/dev/null)" || return 1
        [ "$state" = enabled ] || {
            echo "❌ Server-switch target timer is not enabled for later cutover: ${timer}"
            return 1
        }
    done
}

server_switch_target_schedule_fence_identity() {
    local path="$1" identity
    if stat -Lc '%d:%i:%u:%a:%h' "$path" >/dev/null 2>&1; then
        identity="$(stat -Lc '%d:%i:%u:%a:%h' "$path")" || return 1
        printf 'linux:%s\n' "$identity"
    else
        # macOS exposes an opened file through a separate fdesc mount, so its
        # device number differs from the original path even though the inode is
        # identical. Production Linux retains the stronger device+inode tuple.
        identity="$(stat -f '%i:%u:%Lp:%l' "$path")" || return 1
        printf 'bsd:%s\n' "$identity"
    fi
}

validate_server_switch_target_schedule_fence_path() {
    local path="$1" identity platform device inode owner mode links
    [ -f "$path" ] && [ ! -L "$path" ] || return 1
    identity="$(server_switch_target_schedule_fence_identity "$path")" || return 1
    IFS=':' read -r platform device inode owner mode links <<<"$identity"
    if [ "$platform" = bsd ]; then
        links="$mode"
        mode="$owner"
        owner="$inode"
        inode="$device"
        device=0
    fi
    { [ "$platform" = linux ] || [ "$platform" = bsd ]; } && \
        [[ "$device" =~ ^[0-9]+$ ]] && [[ "$inode" =~ ^[0-9]+$ ]] && \
        [[ "$owner" =~ ^[0-9]+$ ]] && [[ "$mode" =~ ^[0-7]{3,4}$ ]] && \
        [[ "$links" =~ ^[0-9]+$ ]] && [ "$owner" = "$(id -u)" ] && \
        [ "$mode" = 600 ] && [ "$links" = 1 ]
}

verify_server_switch_target_schedule_fence() {
    local index path fence_fd expected_identity path_identity fd_identity
    [ "$SERVER_SWITCH_TARGET_SCHEDULE_FENCE_HELD" = true ] || return 1
    [ "$SERVER_SWITCH_TARGET_SCHEDULE_FENCE_ACQUIRED_COUNT" -eq 3 ] || return 1
    [ "${#SERVER_SWITCH_TARGET_SCHEDULE_FENCE_PATHS[@]}" -eq 3 ] && \
        [ "${#SERVER_SWITCH_TARGET_SCHEDULE_FENCE_FDS[@]}" -eq 3 ] && \
        [ "${#SERVER_SWITCH_TARGET_SCHEDULE_FENCE_IDENTITIES[@]}" -eq 3 ] || return 1

    for index in "${!SERVER_SWITCH_TARGET_SCHEDULE_FENCE_PATHS[@]}"; do
        path="${SERVER_SWITCH_TARGET_SCHEDULE_FENCE_PATHS[$index]}"
        fence_fd="${SERVER_SWITCH_TARGET_SCHEDULE_FENCE_FDS[$index]}"
        expected_identity="${SERVER_SWITCH_TARGET_SCHEDULE_FENCE_IDENTITIES[$index]}"
        validate_server_switch_target_schedule_fence_path "$path" || return 1
        path_identity="$(server_switch_target_schedule_fence_identity "$path")" || return 1
        fd_identity="$(server_switch_target_schedule_fence_identity "/dev/fd/${fence_fd}")" || return 1
        [ "$path_identity" = "$expected_identity" ] && [ "$fd_identity" = "$expected_identity" ] || return 1
        flock -n "$fence_fd" || return 1
    done
}

acquire_server_switch_target_schedule_fence() {
    local index path parent mode fence_fd identity

    [ "$PREPARE_SERVER_SWITCH_TARGET" = true ] || return 0
    [ "$SERVER_SWITCH_TARGET_SCHEDULE_FENCE_HELD" = false ] || return 1
    command -v flock >/dev/null 2>&1 || return 1
    for index in 0 1 2; do
        path="${SERVER_SWITCH_TARGET_SCHEDULE_FENCE_PATHS[$index]}"
        fence_fd="${SERVER_SWITCH_TARGET_SCHEDULE_FENCE_FDS[$index]}"
        parent="$(dirname "$path")"
        [ -d "$parent" ] && [ ! -L "$parent" ] && \
            [ "$(stat -c '%u' "$parent" 2>/dev/null || stat -f '%u' "$parent")" = "$(id -u)" ] || {
                echo "❌ Server-switch target schedule lock directory is unsafe."
                release_server_switch_target_schedule_fence
                return 1
            }
        mode="$(stat -c '%a' "$parent" 2>/dev/null || stat -f '%Lp' "$parent")" || {
            release_server_switch_target_schedule_fence
            return 1
        }
        [[ "$mode" =~ ^[0-7]{3,4}$ ]] || {
            echo "❌ Server-switch target schedule lock directory mode is malformed."
            release_server_switch_target_schedule_fence
            return 1
        }
        (( (8#$mode & 8#022) == 0 )) || {
            echo "❌ Server-switch target schedule lock directory is group/world writable."
            release_server_switch_target_schedule_fence
            return 1
        }
        validate_server_switch_target_schedule_fence_path "$path" || {
            echo "❌ Server-switch target schedule lock is missing or unsafe."
            release_server_switch_target_schedule_fence
            return 1
        }
        identity="$(server_switch_target_schedule_fence_identity "$path")" || {
            release_server_switch_target_schedule_fence
            return 1
        }
        case "$fence_fd" in
            20) exec 20<>"$path" ;;
            21) exec 21<>"$path" ;;
            22) exec 22<>"$path" ;;
            *)
                release_server_switch_target_schedule_fence
                return 1
                ;;
        esac
        SERVER_SWITCH_TARGET_SCHEDULE_FENCE_ACQUIRED_COUNT=$((SERVER_SWITCH_TARGET_SCHEDULE_FENCE_ACQUIRED_COUNT + 1))
        SERVER_SWITCH_TARGET_SCHEDULE_FENCE_IDENTITIES[index]="$identity"
        flock -n "$fence_fd" || {
            echo "❌ A scheduled Neryth operation is already running."
            release_server_switch_target_schedule_fence
            return 1
        }
    done
    SERVER_SWITCH_TARGET_SCHEDULE_FENCE_HELD=true
    verify_server_switch_target_schedule_fence || {
        echo "❌ Server-switch target schedule fence identity changed during acquisition."
        release_server_switch_target_schedule_fence
        return 1
    }
    verify_server_switch_target_schedule_quiescence || {
        echo "❌ A target schedule activated while its deploy fence was acquired."
        release_server_switch_target_schedule_fence
        return 1
    }
}

verify_server_switch_target_existing_runtime() {
    local backend_image worker_image frontend_image

    backend_image="$(current_service_image backend)" || return 1
    worker_image="$(current_service_image worker)" || return 1
    frontend_image="$(current_service_image frontend)" || return 1
    validate_release_image_manifest_file \
        "$RELEASE_IMAGE_DIGESTS_FILE" "$RUNNING_RELEASE_SHA" \
        "$backend_image" "$worker_image" "$frontend_image" || {
            echo "❌ Existing target runtime does not match its exact release-image manifest."
            return 1
        }
    verify_server_switch_target_runtime_barriers || return 1
    wait_for_local_application_health || {
        echo "❌ Existing server-switch target runtime is not locally healthy."
        return 1
    }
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
        echo "ℹ️  Cloudflare cache purge skipped for the configured provider."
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
    local crontab_inventory
    local updated_crontab
    local cron_changed=false
    local schedule_owner="${NERYTH_SCHEDULE_OWNER:-legacy-cron}"
    local timer
    local desired_backup_cron="0 3 * * * ${SCRIPT_DIR}/backup.sh >> ${PROJECT_DIR}/logs/backup.log 2>&1"
    local desired_monitor_cron="*/5 * * * * ${SCRIPT_DIR}/monitor.sh >/dev/null 2>&1"
    local systemd_timers=(
        neryth-monitor.timer
        neryth-wal-archive.timer
        neryth-backup.timer
        neryth-pitr-local.timer
        neryth-pitr-base.timer
    )

    mkdir -p "${PROJECT_DIR}/logs"
    command -v crontab >/dev/null 2>&1 || {
        echo "❌ crontab is required to prove and migrate recurring schedule ownership."
        return 1
    }
    if crontab_inventory="$(LC_ALL=C crontab -l 2>&1)"; then
        current_crontab="$crontab_inventory"
    else
        case "$crontab_inventory" in
            *"no crontab for "*) current_crontab="" ;;
            *)
                echo "❌ Existing crontab could not be inventoried safely; schedule ownership is unknown."
                return 1
                ;;
        esac
    fi
    updated_crontab="$current_crontab"

    case "$schedule_owner" in
        systemd)
            # The server-switch release delegates recurring operations to
            # install-production-schedules.sh. On an existing host, prove all
            # timers first so a failed migration leaves the legacy schedule
            # intact instead of creating a monitoring/backup gap.
            if [ "$BOOTSTRAP_EMPTY_HOST" = false ]; then
                command -v systemctl >/dev/null 2>&1 || {
                    echo "❌ systemctl is required when NERYTH_SCHEDULE_OWNER=systemd."
                    return 1
                }
                for timer in "${systemd_timers[@]}"; do
                    systemctl is-enabled --quiet "$timer" && systemctl is-active --quiet "$timer" || {
                        echo "❌ Systemd schedule owner is incomplete or inactive: ${timer}"
                        return 1
                    }
                done
            fi
            updated_crontab="$(awk '
                /\/(neryth[^[:space:]]*|ship_maint)\/scripts\/(backup|monitor)\.sh([[:space:]]|$)/ { next }
                { print }
            ' <<<"$updated_crontab")"
            if [ "$updated_crontab" != "$current_crontab" ]; then
                printf '%s\n' "$updated_crontab" | sed '/^[[:space:]]*$/d' | crontab -
                echo "📅 Retired legacy Neryth cron entries; systemd is the sole schedule owner."
            fi
            return 0
            ;;
        legacy-cron)
            if command -v systemctl >/dev/null 2>&1; then
                for timer in neryth-monitor.timer neryth-backup.timer; do
                    if systemctl is-enabled --quiet "$timer" 2>/dev/null || systemctl is-active --quiet "$timer" 2>/dev/null; then
                        echo "❌ Refusing mixed schedule ownership: ${timer} conflicts with legacy cron."
                        return 1
                    fi
                done
            fi
            ;;
        *)
            echo "❌ NERYTH_SCHEDULE_OWNER must be exactly systemd or legacy-cron."
            return 1
            ;;
    esac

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
            "neryth-rollback-frontend:${ROLLBACK_TAG_SHA}"|\
            "neryth-rollback-redis:${ROLLBACK_TAG_SHA}")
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

load_and_validate_recovery_manifest() {
    local mode
    local owner

    [ -f "$RECOVERY_MANIFEST" ] && [ ! -L "$RECOVERY_MANIFEST" ] || return 1
    mode="$(stat -c '%a' "$RECOVERY_MANIFEST" 2>/dev/null || stat -f '%Lp' "$RECOVERY_MANIFEST")" || return 1
    owner="$(stat -c '%u' "$RECOVERY_MANIFEST" 2>/dev/null || stat -f '%u' "$RECOVERY_MANIFEST")" || return 1
    [ "$mode" = 600 ] && [ "$owner" = "$(id -u)" ] || return 1

    jq -e '
      type == "object" and
      keys == ["expectedSha", "migrations", "new", "old", "runningReleaseSha", "version"] and
      .version == 1 and
      (.expectedSha | type == "string") and
      (.runningReleaseSha | type == "string") and
      (.migrations | type == "array" and length == 2) and
      (.migrations[0] | type == "object" and keys == ["checksum", "name"]) and
      (.migrations[1] | type == "object" and keys == ["checksum", "name"]) and
      (.old | type == "object" and keys == ["backend", "frontend", "worker"]) and
      (.new | type == "object" and keys == ["backend", "frontend", "worker"]) and
      ([.old.backend, .old.worker, .old.frontend] | all(
        type == "object" and keys == ["configHash", "containerId", "imageId"] and
        (.containerId | type == "string" and length > 0) and
        (.imageId | type == "string" and length > 0) and
        (.configHash | type == "string" and length > 0)
      )) and
      ([.new.backend, .new.worker, .new.frontend] | all(
        type == "object" and keys == ["imageId"] and
        (.imageId | type == "string" and length > 0)
      ))
    ' "$RECOVERY_MANIFEST" >/dev/null || return 1

    [ "$(jq -r '.expectedSha' "$RECOVERY_MANIFEST")" = "$EXPECTED_SHA" ] || return 1
    MANIFEST_RUNNING_RELEASE_SHA="$(jq -r '.runningReleaseSha' "$RECOVERY_MANIFEST")"
    [[ "$MANIFEST_RUNNING_RELEASE_SHA" =~ ^[0-9a-f]{40}$ ]] || return 1
    [ "$(jq -r '.migrations[0].name' "$RECOVERY_MANIFEST")" = "$EMAIL_MIGRATION_ONE" ] || return 1
    [ "$(jq -r '.migrations[0].checksum' "$RECOVERY_MANIFEST")" = "$EMAIL_MIGRATION_ONE_CHECKSUM" ] || return 1
    [ "$(jq -r '.migrations[1].name' "$RECOVERY_MANIFEST")" = "$EMAIL_MIGRATION_TWO" ] || return 1
    [ "$(jq -r '.migrations[1].checksum' "$RECOVERY_MANIFEST")" = "$EMAIL_MIGRATION_TWO_CHECKSUM" ] || return 1

    OLD_BACKEND_CONTAINER_ID="$(jq -r '.old.backend.containerId' "$RECOVERY_MANIFEST")"
    BACKEND_IMAGE_ID="$(jq -r '.old.backend.imageId' "$RECOVERY_MANIFEST")"
    OLD_BACKEND_CONFIG_HASH="$(jq -r '.old.backend.configHash' "$RECOVERY_MANIFEST")"
    OLD_WORKER_CONTAINER_ID="$(jq -r '.old.worker.containerId' "$RECOVERY_MANIFEST")"
    WORKER_IMAGE_ID="$(jq -r '.old.worker.imageId' "$RECOVERY_MANIFEST")"
    OLD_WORKER_CONFIG_HASH="$(jq -r '.old.worker.configHash' "$RECOVERY_MANIFEST")"
    OLD_FRONTEND_CONTAINER_ID="$(jq -r '.old.frontend.containerId' "$RECOVERY_MANIFEST")"
    FRONTEND_IMAGE_ID="$(jq -r '.old.frontend.imageId' "$RECOVERY_MANIFEST")"
    OLD_FRONTEND_CONFIG_HASH="$(jq -r '.old.frontend.configHash' "$RECOVERY_MANIFEST")"
    NEW_BACKEND_IMAGE_ID="$(jq -r '.new.backend.imageId' "$RECOVERY_MANIFEST")"
    NEW_WORKER_IMAGE_ID="$(jq -r '.new.worker.imageId' "$RECOVERY_MANIFEST")"
    NEW_FRONTEND_IMAGE_ID="$(jq -r '.new.frontend.imageId' "$RECOVERY_MANIFEST")"
}

prepare_recovery_compose_override() {
    RECOVERY_COMPOSE_OVERRIDE="${STATE_DIR}/forward-compose-$$.json"
    RECOVERY_COMPOSE_OVERRIDE_STAGING="${RECOVERY_COMPOSE_OVERRIDE}.tmp"
    if [ -e "$RECOVERY_COMPOSE_OVERRIDE" ] || [ -L "$RECOVERY_COMPOSE_OVERRIDE" ] || [ -e "$RECOVERY_COMPOSE_OVERRIDE_STAGING" ]; then
        return 1
    fi
    if ! (
        umask 077
        set -o noclobber
        : > "$RECOVERY_COMPOSE_OVERRIDE_STAGING"
    ) || ! chmod 600 "$RECOVERY_COMPOSE_OVERRIDE_STAGING"; then
        return 1
    fi
    jq -n \
        --arg backend "$NEW_BACKEND_IMAGE_ID" \
        --arg worker "$NEW_WORKER_IMAGE_ID" \
        --arg frontend "$NEW_FRONTEND_IMAGE_ID" \
        '{services: {backend: {image: $backend}, worker: {image: $worker}, frontend: {image: $frontend}}}' \
        > "$RECOVERY_COMPOSE_OVERRIDE_STAGING" || return 1
    mv -f -- "$RECOVERY_COMPOSE_OVERRIDE_STAGING" "$RECOVERY_COMPOSE_OVERRIDE"
    RECOVERY_COMPOSE_OVERRIDE_STAGING=""
    chmod 600 "$RECOVERY_COMPOSE_OVERRIDE"
}

resume_forward_deployment() {
    echo "⏩ Resuming the recorded fail-forward deployment..."
    load_and_validate_recovery_manifest || {
        echo "❌ Recovery manifest is missing, stale, malformed, or does not match this exact release."
        return 1
    }
    [ "$MANIFEST_RUNNING_RELEASE_SHA" = "$RUNNING_RELEASE_SHA" ] || {
        echo "❌ Recovery manifest does not match the exact deployed marker."
        return 1
    }
    verify_recorded_writer_absent_or_stopped "$OLD_BACKEND_CONTAINER_ID" "$BACKEND_IMAGE_ID" "$OLD_BACKEND_CONFIG_HASH" &&
        verify_recorded_writer_absent_or_stopped "$OLD_WORKER_CONTAINER_ID" "$WORKER_IMAGE_ID" "$OLD_WORKER_CONFIG_HASH" &&
        require_no_running_writers || {
        echo "❌ Application writers are running or a surviving old writer tuple changed."
        return 1
    }
    if ! verify_container_tuple "$OLD_FRONTEND_CONTAINER_ID" "$FRONTEND_IMAGE_ID" "$OLD_FRONTEND_CONFIG_HASH" true; then
        [ "$(current_service_image frontend 2>/dev/null || true)" = "$NEW_FRONTEND_IMAGE_ID" ] || {
            echo "❌ Frontend is neither the recorded old tuple nor the recorded new image."
            return 1
        }
    fi
    verify_image_ref_id "$NEW_BACKEND_IMAGE_ID" "$NEW_BACKEND_IMAGE_ID" &&
        verify_image_ref_id "$NEW_WORKER_IMAGE_ID" "$NEW_WORKER_IMAGE_ID" &&
        verify_image_ref_id "$NEW_FRONTEND_IMAGE_ID" "$NEW_FRONTEND_IMAGE_ID" || {
            echo "❌ One or more recorded forward image IDs are unavailable."
            return 1
        }
    classify_email_migrations || {
        echo "❌ Could not prove exact migration history for forward recovery."
        return 1
    }
    if [ "$EMAIL_MIGRATION_ONE_STATE" != applied ] || [ "$EMAIL_MIGRATION_TWO_STATE" != applied ]; then
        echo "❌ Forward recovery requires both quarantine migrations terminal-successful."
        return 1
    fi

    prepare_recovery_compose_override || {
        echo "❌ Could not prepare owner-only exact-image recovery override."
        return 1
    }
    ensure_caddy_volume_ownership "$RECOVERY_COMPOSE_OVERRIDE" || {
        echo "❌ Forward recovery cannot activate Caddy before its volumes are safely owned."
        return 1
    }
    MAINTENANCE_MODE=true
    MIGRATION_STARTED=true
    CADDY_FRONTEND_REPLACEMENT_STARTED=true
    APP_REPLACEMENT_ATTEMPTED=true
    NEW_SHA="$EXPECTED_SHA"
    docker compose -f "$COMPOSE_FILE" -f "$RECOVERY_COMPOSE_OVERRIDE" \
        up -d --no-build --no-deps backend worker frontend
    if ! wait_for_health "Forward recovery" 12 true true \
        "$EXPECTED_SHA" "$EXPECTED_SHA" \
        "$NEW_BACKEND_IMAGE_ID" "$NEW_WORKER_IMAGE_ID" "$NEW_FRONTEND_IMAGE_ID"; then
        echo "❌ Forward-recovered services did not become healthy."
        false
    fi
    verify_new_runtime_images || {
        echo "❌ Forward-recovered containers do not match the recorded immutable image IDs."
        false
    }
    write_release_image_manifest \
        "$EXPECTED_SHA" "$NEW_BACKEND_IMAGE_ID" "$NEW_WORKER_IMAGE_ID" "$NEW_FRONTEND_IMAGE_ID"
    write_deployed_marker "$EXPECTED_SHA"
    DEPLOY_COMMITTED=true
    finalize_release_image_manifest
    remove_recovery_manifest || {
        echo "❌ Committed marker is durable but recovery-manifest cleanup is incomplete; rerun the exact command."
        return 1
    }
    cleanup_deploy_temp_files
    trap - ERR INT TERM HUP
    echo "✅ Forward recovery completed at ${EXPECTED_SHA}."
}

deployment_failed() {
    local exit_code="${1:-1}"
    local failure_line="${2:-unknown}"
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
        if [ "$PREPARE_SERVER_SWITCH_TARGET" = true ]; then
            if [ "$SERVER_SWITCH_TARGET_SCHEDULE_FENCE_HELD" = true ]; then
                verify_server_switch_target_schedule_fence || \
                    echo "❌ CRITICAL: committed target schedule fence is unresolved."
            else
                echo "❌ CRITICAL: committed target schedule fence is not held."
            fi
            verify_server_switch_target_runtime_barriers || \
                echo "❌ CRITICAL: committed target runtime barriers are unresolved."
            verify_server_switch_target_schedule_quiescence || \
                echo "❌ CRITICAL: committed target schedule quiescence is unresolved."
        fi
        exit "$exit_code"
    fi

    echo ""
    echo "❌ Deployment failed (exit ${exit_code})."
    echo "   Failure line: ${failure_line}"
    echo "   Previous release: ${RUNNING_RELEASE_SHA}"
    echo "   Attempted commit: ${NEW_SHA}"

    if [ "$CADDY_VOLUME_OWNERSHIP_STARTED" = true ] && \
       [ "$CADDY_FRONTEND_REPLACEMENT_STARTED" = false ]; then
        if ! restore_exact_old_frontend_before_activation; then
            echo "❌ CRITICAL: exact pre-activation frontend recovery failed."
        fi
    fi

    if [ "$REDIS_VOLUME_OWNERSHIP_STARTED" = true ] && [ "$BOOTSTRAP_EMPTY_HOST" = false ]; then
        if ! restore_usable_old_redis; then
            echo "❌ CRITICAL: immutable pre-deploy Redis recovery failed."
        fi
    fi

    if ! restore_release_image_manifest; then
        echo "❌ CRITICAL: previous release-image manifest could not be restored."
    fi

    if [ "$BOOTSTRAP_EMPTY_HOST" = true ]; then
        echo "⛔ Empty-host bootstrap failed; stopping application writers and preserving every volume for diagnosis."
        if ! stop_current_writers_fail_closed; then
            echo "❌ CRITICAL: bootstrap writer stop state is unresolved."
        fi
        docker compose -f "$COMPOSE_FILE" stop frontend >/dev/null 2>&1 || true
    elif [ "$MAINTENANCE_MODE" = true ]; then
        if [ "$MIGRATION_STARTED" = true ]; then
            echo "⛔ Migration boundary was crossed; old application writers will not be restarted."
            if ! stop_current_writers_fail_closed; then
                echo "❌ CRITICAL: application writer stop state is unresolved; keep the deployment locked and investigate exact container state."
            fi
            echo "   Forward-recovery manifest retained: ${RECOVERY_MANIFEST}"
            echo "   Prove terminal migration success, then use --resume-forward with the exact expected SHA."
        elif [ "$OLD_WRITERS_STOPPED" = true ]; then
            if restore_exact_old_writers; then
                remove_recovery_manifest || \
                    echo "❌ CRITICAL: pre-boundary manifest cleanup failed; remove it only after confirming old writers are healthy."
            else
                echo "❌ CRITICAL: exact pre-boundary application restart needs operator attention."
            fi
        fi
    elif [ "$IMAGES_SNAPSHOTTED" = true ]; then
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
                elif wait_for_rollback_health; then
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

    cleanup_rollback_compose_override

    if [ "$PREPARE_SERVER_SWITCH_TARGET" = true ]; then
        if [ "$SERVER_SWITCH_TARGET_SCHEDULE_FENCE_HELD" = true ]; then
            verify_server_switch_target_schedule_fence || \
                echo "❌ CRITICAL: target schedule fence is unresolved."
        elif [ "$NEW_SHA" != unknown ] || [ "$IMAGES_SNAPSHOTTED" = true ] || [ "$APP_REPLACEMENT_ATTEMPTED" = true ]; then
            echo "❌ CRITICAL: target schedule fence disappeared after deployment mutation began."
        fi
        verify_server_switch_target_runtime_barriers || \
            echo "❌ CRITICAL: target runtime write or commissioning barriers are unresolved."
        verify_server_switch_target_schedule_quiescence || \
            echo "❌ CRITICAL: target schedule quiescence is unresolved."
    fi

    echo "   Inspect containers: docker compose -f ${COMPOSE_FILE} ps"
    echo "   Inspect logs:      docker compose -f ${COMPOSE_FILE} logs --tail=200 backend worker frontend"
    echo "   Database changes are not rolled back automatically."
    exit "$exit_code"
}

trap 'deployment_failed $? "$LINENO"' ERR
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
if [ ! -f ".env" ] || [ -L ".env" ]; then
    echo "❌ .env file not found!"
    echo "   Copy .env.production.example to .env and configure it."
    exit 1
fi
if [ "$(stat -c '%u' .env 2>/dev/null || stat -f '%u' .env)" != "$(id -u)" ]; then
    echo "❌ .env must be owned by the deploy user."
    exit 1
fi
ENV_MODE="$(stat -c '%a' .env 2>/dev/null || stat -f '%Lp' .env)"
if [ "$ENV_MODE" != 600 ]; then
    echo "❌ .env must have mode 0600."
    exit 1
fi
load_env_file_safely .env || exit 1
validate_and_export_caddy_env
validate_postgres_wal_archive_compose_contract || exit 1
if [ "$BOOTSTRAP_EMPTY_HOST" = true ] && [ "${NERYTH_SOURCE_PG15_COMPAT_MODE:-disabled}" != disabled ]; then
    echo "❌ Empty-host bootstrap forbids the old-origin PG15 compatibility mode."
    exit 2
fi
if [ "$BOOTSTRAP_EMPTY_HOST" = true ] && [ "${CUTOVER_WRITE_MODE:-blocked}" != blocked ]; then
    echo "❌ Empty-host bootstrap requires CUTOVER_WRITE_MODE=blocked."
    exit 2
fi
if [ "$BOOTSTRAP_EMPTY_HOST" = true ] && [ "${NERYTH_SCHEDULE_OWNER:-}" != systemd ]; then
    echo "❌ Empty-host bootstrap requires NERYTH_SCHEDULE_OWNER=systemd; legacy cron is not a server-switch schedule owner."
    exit 2
fi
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
    if [ "$RESUME_FORWARD" = false ]; then
        DEPLOY_BRANCH="$CURRENT_BRANCH"
    fi
fi

EXPECTED_SHA="$(printf '%s' "$EXPECTED_SHA" | tr '[:upper:]' '[:lower:]')"
if [[ ! "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]]; then
    echo "❌ A full 40-character --expected-sha is required."
    exit 2
fi

if [ "$PREPARE_SERVER_SWITCH_TARGET" = true ]; then
    [ "$BRANCH_OPTION_USED" = true ] && [ "$BRANCH_OPTION_COUNT" -eq 1 ] || {
        echo "❌ --prepare-server-switch-target requires exactly one explicit --branch."
        exit 2
    }
    [ "$EXPECTED_SHA_OPTION_COUNT" -eq 1 ] || {
        echo "❌ --prepare-server-switch-target requires exactly one explicit --expected-sha."
        exit 2
    }
    [ "$SERVER_SWITCH_TARGET_ACTION_APPROVAL" = "PREPARE_SERVER_SWITCH_TARGET:${EXPECTED_SHA}" ] || {
        echo "❌ Server-switch target preparation requires exact action-time operator approval."
        exit 2
    }
    if [ "$SKIP_BACKUP" = true ]; then
        [ "$SERVER_SWITCH_NO_REAL_DATA_ACTION_APPROVAL" = "CONFIRM_NO_REAL_USER_DATA_SKIP_BACKUP:${EXPECTED_SHA}" ] || {
            echo "❌ Skipping the target backup requires the exact no-real-user-data operator approval."
            exit 2
        }
    elif [ -n "$SERVER_SWITCH_NO_REAL_DATA_ACTION_APPROVAL" ]; then
        echo "❌ No-real-user-data backup approval is valid only with --skip-backup."
        exit 2
    fi
    [ "$(grep -Fxc 'CUTOVER_WRITE_MODE=blocked' .env || true)" -eq 1 ] || {
        echo "❌ Target preparation requires exactly CUTOVER_WRITE_MODE=blocked in .env."
        exit 2
    }
    [ "$(grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false' .env || true)" -eq 1 ] || {
        echo "❌ Target preparation requires exactly CUTOVER_CONTROL_PLANE_COMMISSIONING=false in .env."
        exit 2
    }
    [ "$(grep -Fxc 'NERYTH_SCHEDULE_OWNER=systemd' .env || true)" -eq 1 ] || {
        echo "❌ Target preparation requires exactly NERYTH_SCHEDULE_OWNER=systemd in .env."
        exit 2
    }
fi

if [ "$BOOTSTRAP_EMPTY_HOST" = true ]; then
    require_empty_host_state || exit 2
    RUNNING_RELEASE_SHA="none"
elif [ "$RESUME_FORWARD" = true ]; then
    if [ "$NORMAL_DEPLOY_OPTION_USED" = true ] || [ -n "$DEPLOY_BRANCH" ]; then
        echo "❌ --resume-forward accepts only --expected-sha; normal deploy options are forbidden."
        exit 2
    fi
else
    if ! git check-ref-format --branch "$DEPLOY_BRANCH" >/dev/null 2>&1; then
        echo "❌ Invalid deploy branch: ${DEPLOY_BRANCH}"
        exit 2
    fi

    if [ "$CURRENT_BRANCH" != "$DEPLOY_BRANCH" ]; then
        echo "❌ Checked-out branch '${CURRENT_BRANCH}' does not match requested branch '${DEPLOY_BRANCH}'."
        exit 1
    fi
fi

if [ -n "$(git status --porcelain)" ]; then
    echo "❌ Refusing to deploy from a dirty working tree."
    git status --short
    exit 1
fi

OLD_SHA="$(git rev-parse HEAD)"
if [ -L "$STATE_DIR" ]; then
    echo "❌ State directory must not be a symbolic link."
    exit 1
fi
mkdir -p "$STATE_DIR"
if [ "$(stat -c '%u' "$STATE_DIR" 2>/dev/null || stat -f '%u' "$STATE_DIR")" != "$(id -u)" ]; then
    echo "❌ State directory must be owned by the deploy user."
    exit 1
fi
chmod 700 "$STATE_DIR"
if [ -e "$RELEASE_IMAGE_DIGESTS_FILE" ] || [ -L "$RELEASE_IMAGE_DIGESTS_FILE" ]; then
    validate_release_image_manifest_file "$RELEASE_IMAGE_DIGESTS_FILE" || {
        echo "❌ Existing release-image manifest is unsafe or malformed."
        exit 2
    }
fi

if [ "$BOOTSTRAP_EMPTY_HOST" = true ]; then
    : # Empty state was proven above; no prior deployed marker may exist.
elif [ "$RESUME_FORWARD" = true ]; then
    RUNNING_RELEASE_SHA="$(read_deployed_marker true)" || {
        echo "❌ Forward recovery requires an existing owner-only valid deployed marker."
        exit 2
    }
elif [ -e "$DEPLOYED_SHA_FILE" ] || [ -L "$DEPLOYED_SHA_FILE" ]; then
    RUNNING_RELEASE_SHA="$(read_deployed_marker "$PREPARE_SERVER_SWITCH_TARGET")" || {
        echo "❌ Existing deployed marker is unsafe or malformed."
        exit 2
    }
elif [ -n "${PREVIOUS_RELEASE_SHA:-}" ]; then
    RUNNING_RELEASE_SHA="$(printf '%s' "$PREVIOUS_RELEASE_SHA" | tr '[:upper:]' '[:lower:]')"
    [[ "$RUNNING_RELEASE_SHA" =~ ^[0-9a-f]{40}$ ]] || {
        echo "❌ Previous deployed release SHA is invalid."
        exit 2
    }
    write_deployed_marker "$RUNNING_RELEASE_SHA"
else
    echo "❌ No deployed-release marker exists. Use --bootstrap-empty-host only after proving all Neryth state is absent."
    exit 2
fi
if [ -e "$RELEASE_IMAGE_DIGESTS_FILE" ] || [ -L "$RELEASE_IMAGE_DIGESTS_FILE" ]; then
    validate_release_image_manifest_file "$RELEASE_IMAGE_DIGESTS_FILE" "$RUNNING_RELEASE_SHA" || {
        echo "❌ Release-image manifest does not match the deployed SHA marker."
        exit 2
    }
elif [ "$PREPARE_SERVER_SWITCH_TARGET" = true ]; then
    echo "❌ Existing target preparation requires an owner-only release-image manifest."
    exit 2
fi
if [ "$BOOTSTRAP_EMPTY_HOST" = false ]; then
    validate_postgres_wal_archive_runtime || {
        echo "❌ Existing production database does not satisfy the PG16 WAL archive prerequisite; refusing every mutation."
        exit 1
    }
fi
if [ "$PREPARE_SERVER_SWITCH_TARGET" = true ]; then
    verify_server_switch_target_schedule_quiescence || {
        echo "❌ Server-switch target schedules are not safely quiesced."
        exit 1
    }
    verify_server_switch_target_existing_runtime || exit 1
    if [ "$RUNNING_RELEASE_SHA" = "$EXPECTED_SHA" ]; then
        acquire_server_switch_target_schedule_fence || {
            echo "❌ Could not fence scheduled writers while finalizing the existing target release."
            exit 1
        }
    fi
fi

# A durable expected marker is the commit point. If a signal or unlink failure
# left the matching recovery manifest behind, either command mode may finish
# that one idempotent cleanup without rebuilding, migrating, or restarting.
if [ "$BOOTSTRAP_EMPTY_HOST" = false ] && [ "$RUNNING_RELEASE_SHA" = "$EXPECTED_SHA" ]; then
    [ "$OLD_SHA" = "$EXPECTED_SHA" ] || {
        echo "❌ Deployed marker matches expected SHA but the checkout does not."
        exit 1
    }
    EMAIL_MIGRATION_ONE_CHECKSUM="$(sha256_file "backend/prisma/migrations/${EMAIL_MIGRATION_ONE}/migration.sql")"
    EMAIL_MIGRATION_TWO_CHECKSUM="$(sha256_file "backend/prisma/migrations/${EMAIL_MIGRATION_TWO}/migration.sql")"
    if [ -e "$RECOVERY_MANIFEST" ] || [ -L "$RECOVERY_MANIFEST" ]; then
        load_and_validate_recovery_manifest || {
            echo "❌ Committed marker has a stale or unsafe recovery manifest; refusing cleanup."
            exit 1
        }
        remove_recovery_manifest || {
            echo "❌ Recovery-manifest cleanup remains incomplete; rerun this exact command."
            exit 1
        }
    fi
    NEW_SHA="$EXPECTED_SHA"
    NEW_BACKEND_IMAGE_ID="$(current_service_image backend)" || {
        echo "❌ Could not verify the committed backend image identity."
        exit 1
    }
    NEW_WORKER_IMAGE_ID="$(current_service_image worker)" || {
        echo "❌ Could not verify the committed worker image identity."
        exit 1
    }
    NEW_FRONTEND_IMAGE_ID="$(current_service_image frontend)" || {
        echo "❌ Could not verify the committed frontend image identity."
        exit 1
    }
    write_release_image_manifest \
        "$EXPECTED_SHA" "$NEW_BACKEND_IMAGE_ID" "$NEW_WORKER_IMAGE_ID" "$NEW_FRONTEND_IMAGE_ID" || {
        restore_release_image_manifest || \
            echo "❌ CRITICAL: prior release-image manifest restoration failed."
        echo "❌ Could not reconcile the committed release-image manifest."
        exit 1
    }
    DEPLOY_COMMITTED=true
    finalize_release_image_manifest
    echo "✅ Deployment state is already committed and finalized at ${EXPECTED_SHA}."
    exit 0
fi

if [ "$RESUME_FORWARD" = true ]; then
    if [ "$OLD_SHA" != "$EXPECTED_SHA" ]; then
        echo "❌ Forward recovery requires the clean checkout at the exact expected SHA."
        exit 1
    fi
    EMAIL_MIGRATION_ONE_CHECKSUM="$(sha256_file "backend/prisma/migrations/${EMAIL_MIGRATION_ONE}/migration.sql")"
    EMAIL_MIGRATION_TWO_CHECKSUM="$(sha256_file "backend/prisma/migrations/${EMAIL_MIGRATION_TWO}/migration.sql")"
    if [[ ! "$EMAIL_MIGRATION_ONE_CHECKSUM" =~ ^[0-9a-f]{64}$ ]] || \
       [[ ! "$EMAIL_MIGRATION_TWO_CHECKSUM" =~ ^[0-9a-f]{64}$ ]]; then
        echo "❌ Could not establish immutable local migration checksums."
        exit 1
    fi
    resume_forward_deployment
    exit 0
fi

if [ -e "$RECOVERY_MANIFEST" ] || [ -L "$RECOVERY_MANIFEST" ]; then
    echo "❌ A forward-recovery manifest exists; normal deploy is forbidden."
    echo "   Use --resume-forward with its exact expected SHA after proving migration state."
    exit 1
fi

echo "🚀 Deploying Neryth"
echo "   Branch: ${DEPLOY_BRANCH}"
echo "   Checked-out commit: ${OLD_SHA}"
echo "   Running release: ${RUNNING_RELEASE_SHA}"
echo "   Expected commit: ${EXPECTED_SHA}"
echo ""

# Create a recoverable snapshot before changing code or containers.
if [ "$BOOTSTRAP_EMPTY_HOST" = true ]; then
    echo "ℹ️  Empty-host bootstrap proved no prior database or Neryth volume; pre-deploy backup is not applicable."
elif [ "$SKIP_BACKUP" = false ]; then
    echo "📦 Creating pre-deploy backup..."
    BACKUP_KIND=predeploy "${SCRIPT_DIR}/backup.sh"
elif [ "$PREPARE_SERVER_SWITCH_TARGET" = true ]; then
    echo "ℹ️  Pre-deploy backup skipped under exact no-real-user-data target approval."
else
    echo "ℹ️  Pre-deploy backup skipped by explicit request."
fi
if [ "$PREPARE_SERVER_SWITCH_TARGET" = true ]; then
    acquire_server_switch_target_schedule_fence || {
        echo "❌ Could not fence scheduled writers before target deployment mutation."
        false
    }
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
if [ "$BOOTSTRAP_EMPTY_HOST" = false ]; then
    if ! git cat-file -e "${RUNNING_RELEASE_SHA}^{commit}" 2>/dev/null; then
        echo "❌ Running release SHA is not present in repository history."
        false
    fi
    if ! git merge-base --is-ancestor "$RUNNING_RELEASE_SHA" "$EXPECTED_SHA"; then
        echo "❌ Refusing deploy: running release is not an ancestor of the expected commit."
        false
    fi
fi
git merge --ff-only "origin/${DEPLOY_BRANCH}"
NEW_SHA="$(git rev-parse HEAD)"
if [ "$NEW_SHA" != "$EXPECTED_SHA" ]; then
    echo "❌ Checked-out commit does not match --expected-sha."
    false
fi
echo "   Deploy commit: ${NEW_SHA}"

EMAIL_MIGRATION_ONE_CHECKSUM="$(sha256_file "backend/prisma/migrations/${EMAIL_MIGRATION_ONE}/migration.sql")"
EMAIL_MIGRATION_TWO_CHECKSUM="$(sha256_file "backend/prisma/migrations/${EMAIL_MIGRATION_TWO}/migration.sql")"
if [[ ! "$EMAIL_MIGRATION_ONE_CHECKSUM" =~ ^[0-9a-f]{64}$ ]] || \
   [[ ! "$EMAIL_MIGRATION_TWO_CHECKSUM" =~ ^[0-9a-f]{64}$ ]]; then
    echo "❌ Could not establish immutable local migration checksums."
    false
fi

# Reconcile operational schedules before touching application images. A cron
# failure must never happen after a successful app rollout and trigger rollback.
if [ "$BOOTSTRAP_EMPTY_HOST" = false ] && [ "$PREPARE_SERVER_SWITCH_TARGET" = false ]; then
    reconcile_cron
fi

# Preserve exact old container IDs, image IDs, Config.Image references, and
# Compose config hashes before BuildKit replaces any mutable tag.
if [ "$BOOTSTRAP_EMPTY_HOST" = false ]; then
    BACKEND_SNAPSHOT="$(snapshot_service_tuple backend || true)"
    WORKER_SNAPSHOT="$(snapshot_service_tuple worker || true)"
    FRONTEND_SNAPSHOT="$(snapshot_service_tuple frontend || true)"
    REDIS_SNAPSHOT="$(snapshot_service_tuple redis || true)"
    IFS='|' read -r OLD_BACKEND_CONTAINER_ID BACKEND_IMAGE_ID OLD_BACKEND_CONFIG_HASH BACKEND_RUNNING BACKEND_IMAGE_REF <<<"$BACKEND_SNAPSHOT"
    IFS='|' read -r OLD_WORKER_CONTAINER_ID WORKER_IMAGE_ID OLD_WORKER_CONFIG_HASH WORKER_RUNNING WORKER_IMAGE_REF <<<"$WORKER_SNAPSHOT"
    IFS='|' read -r OLD_FRONTEND_CONTAINER_ID FRONTEND_IMAGE_ID OLD_FRONTEND_CONFIG_HASH FRONTEND_RUNNING FRONTEND_IMAGE_REF <<<"$FRONTEND_SNAPSHOT"
    IFS='|' read -r OLD_REDIS_CONTAINER_ID REDIS_IMAGE_ID OLD_REDIS_CONFIG_HASH REDIS_RUNNING REDIS_IMAGE_REF <<<"$REDIS_SNAPSHOT"

    if [ -z "$OLD_BACKEND_CONTAINER_ID" ] || [ -z "$BACKEND_IMAGE_ID" ] || [ -z "$OLD_BACKEND_CONFIG_HASH" ] || [ "$BACKEND_RUNNING" != true ] || \
       [ -z "$OLD_WORKER_CONTAINER_ID" ] || [ -z "$WORKER_IMAGE_ID" ] || [ -z "$OLD_WORKER_CONFIG_HASH" ] || [ "$WORKER_RUNNING" != true ] || \
       [ -z "$OLD_FRONTEND_CONTAINER_ID" ] || [ -z "$FRONTEND_IMAGE_ID" ] || [ -z "$OLD_FRONTEND_CONFIG_HASH" ] || [ "$FRONTEND_RUNNING" != true ] || \
       [ -z "$OLD_REDIS_CONTAINER_ID" ] || [ -z "$REDIS_IMAGE_ID" ] || [ -z "$OLD_REDIS_CONFIG_HASH" ] || [ "$REDIS_RUNNING" != true ]; then
        echo "❌ Could not snapshot every exact running application and Redis identity tuple."
        false
    fi
    ROLLBACK_TAG_SHA="${RUNNING_RELEASE_SHA:0:12}"
    BACKEND_ROLLBACK_IMAGE_REF="neryth-rollback-backend:${ROLLBACK_TAG_SHA}"
    WORKER_ROLLBACK_IMAGE_REF="neryth-rollback-worker:${ROLLBACK_TAG_SHA}"
    FRONTEND_ROLLBACK_IMAGE_REF="neryth-rollback-frontend:${ROLLBACK_TAG_SHA}"
    REDIS_ROLLBACK_IMAGE_REF="neryth-rollback-redis:${ROLLBACK_TAG_SHA}"
    docker image tag "$BACKEND_IMAGE_ID" "$BACKEND_ROLLBACK_IMAGE_REF"
    docker image tag "$WORKER_IMAGE_ID" "$WORKER_ROLLBACK_IMAGE_REF"
    docker image tag "$FRONTEND_IMAGE_ID" "$FRONTEND_ROLLBACK_IMAGE_REF"
    docker image tag "$REDIS_IMAGE_ID" "$REDIS_ROLLBACK_IMAGE_REF"
    if ! verify_image_ref_id "$BACKEND_ROLLBACK_IMAGE_REF" "$BACKEND_IMAGE_ID" || \
       ! verify_image_ref_id "$WORKER_ROLLBACK_IMAGE_REF" "$WORKER_IMAGE_ID" || \
       ! verify_image_ref_id "$FRONTEND_ROLLBACK_IMAGE_REF" "$FRONTEND_IMAGE_ID" || \
       ! verify_image_ref_id "$REDIS_ROLLBACK_IMAGE_REF" "$REDIS_IMAGE_ID"; then
        echo "❌ Immutable rollback tags do not match the running service image IDs."
        false
    fi
    IMAGES_SNAPSHOTTED=true
fi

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
NEW_BACKEND_IMAGE_ID="$(built_service_image_id backend)"
NEW_WORKER_IMAGE_ID="$(built_service_image_id worker)"
NEW_FRONTEND_IMAGE_ID="$(built_service_image_id frontend)"
if [ -z "$NEW_BACKEND_IMAGE_ID" ] || [ -z "$NEW_WORKER_IMAGE_ID" ] || [ -z "$NEW_FRONTEND_IMAGE_ID" ]; then
    echo "❌ Could not snapshot exact newly built application image IDs."
    false
fi

# Transition Redis to its fixed non-root identity before Compose can recreate
# the service. A root-era instance is stopped only after its exact identity is
# snapshotted; migration failure restarts that exact container via the ERR trap.
ensure_redis_volume_ownership || {
    echo "❌ Refusing non-root Redis activation without verified volume ownership."
    false
}

# Keep stateful dependencies online and verify PostgreSQL readiness.
echo "⏳ Ensuring database and Redis are ready..."
docker compose -f "$COMPOSE_FILE" up -d db redis
NEW_REDIS_IMAGE_ID="$(docker image inspect --format '{{.Id}}' "$PINNED_REDIS_IMAGE")" || {
    echo "❌ Could not resolve the pinned Redis image after activation."
    false
}
if ! wait_for_hardened_redis_runtime "$NEW_REDIS_IMAGE_ID"; then
    echo "❌ Hardened Redis failed identity, capability, PING, or durable AOF verification."
    false
fi
REDIS_REPLACEMENT_STARTED=true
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
validate_postgres_wal_archive_runtime || false

# Precreate the lexical expression index without blocking existing embedding
# writers. Pass owner credentials only through named container environment
# variables; never place the value in argv or logs. The helper is constant-only
# and fails closed on same-name catalog drift. An empty database is intentionally
# skipped because the transaction-safe migration will create the index after the
# baseline creates the empty table.
echo "🔎 Ensuring the document-embedding FTS index is ready..."
DATABASE_URL="$MIGRATION_DATABASE_URL" DIRECT_URL="$MIGRATION_DATABASE_URL" \
    docker compose -f "$COMPOSE_FILE" run --rm --no-deps \
    -e DATABASE_URL \
    -e DIRECT_URL \
    backend node prisma/ensure-document-embedding-fts-index.cjs

if [ "$BOOTSTRAP_EMPTY_HOST" = true ]; then
    echo "🔐 Provisioning least-privilege application database roles..."
    provision_app_database_roles || false
    echo "🗄️  Applying all migrations to the proved-empty database..."
    MIGRATION_STARTED=true
    DIRECT_URL="$MIGRATION_DATABASE_URL" docker compose -f "$COMPOSE_FILE" run --rm --no-deps \
        -e DIRECT_URL \
        backend npx prisma migrate deploy
    # Reapply grants to tables/functions created by migrations and verify the
    # role password without ever placing it in process argv.
    provision_app_database_roles || false
else
  # Classify both exact migrations from owner-visible Prisma history. Human prose
  # from `prisma migrate status` is intentionally never parsed.
  if ! classify_email_migrations; then
    echo "❌ Email-quarantine migration history is malformed or could not be classified."
    false
  fi
  if [ "$EMAIL_MIGRATION_ONE_STATE" = invalid ] || [ "$EMAIL_MIGRATION_TWO_STATE" = invalid ]; then
    echo "❌ Email-quarantine migration history is unresolved, duplicated, or checksum-invalid."
    false
  fi
  if [ "$EMAIL_MIGRATION_ONE_STATE" = pending ] && [ "$EMAIL_MIGRATION_TWO_STATE" = applied ]; then
    echo "❌ Hardening cannot be applied while its prerequisite migration is pending."
    false
  fi

  if [ "$EMAIL_MIGRATION_ONE_STATE" = pending ] || [ "$EMAIL_MIGRATION_TWO_STATE" = pending ]; then
    MAINTENANCE_MODE=true
    APP_REPLACEMENT_ATTEMPTED=true
    OLD_WRITERS_STOPPED=true
    echo "⏸️  Stopping exact old backend and worker containers for migration quiescence..."
    docker stop "$OLD_BACKEND_CONTAINER_ID" "$OLD_WORKER_CONTAINER_ID" >/dev/null

    # Fixed production safety boundary: never make this duration caller-controlled.
    sleep 120

    if ! verify_old_writer_tuple false; then
        echo "❌ Stopped writer identity, image, config hash, or state changed."
        false
    fi
    if ! verify_container_tuple "$OLD_FRONTEND_CONTAINER_ID" "$FRONTEND_IMAGE_ID" "$OLD_FRONTEND_CONFIG_HASH" true; then
        echo "❌ Frontend identity changed during writer quiescence."
        false
    fi
    require_zero_app_sessions || false

    RETIRED_QUEUE_RUNNABLE_COUNT="$(retired_email_queue_runnable_count)" || {
        echo "❌ Could not aggregate the retired email queue runnable states."
        false
    }
    if ! require_nonnegative_count "$RETIRED_QUEUE_RUNNABLE_COUNT"; then
        echo "❌ Retired email queue aggregate was malformed."
        false
    fi
    if [ "$RETIRED_QUEUE_RUNNABLE_COUNT" -ne 0 ]; then
        echo "❌ Retired email queue still contains runnable work; audited operator action is required."
        false
    fi

    ACTIVE_EMAIL_LEASE_COUNT="$(active_email_lease_count)" || {
        echo "❌ Could not count active email processing leases."
        false
    }
    if ! require_nonnegative_count "$ACTIVE_EMAIL_LEASE_COUNT"; then
        echo "❌ Active email lease aggregate was malformed."
        false
    fi
    if [ "$ACTIVE_EMAIL_LEASE_COUNT" -ne 0 ]; then
        echo "❌ Unexpired EMAIL PROCESSING leases remain active."
        false
    fi

    EXPIRED_EMAIL_LEASE_COUNT="$(expired_email_lease_count)" || {
        echo "❌ Could not count expired email processing leases."
        false
    }
    if ! require_nonnegative_count "$EXPIRED_EMAIL_LEASE_COUNT"; then
        echo "❌ Expired email lease aggregate was malformed."
        false
    fi
    echo "ℹ️  ${EXPIRED_EMAIL_LEASE_COUNT} expired EMAIL PROCESSING rows will be quarantined as ambiguous."

    write_recovery_manifest || {
        echo "❌ Could not atomically persist owner-only forward-recovery state."
        false
    }

    echo "🗄️  Running database migrations across the fail-forward boundary..."
    # TOCTOU gate: nothing may run between this second app-role session proof
    # and the explicit migration-started boundary.
    require_zero_app_sessions || false
    MIGRATION_STARTED=true
    DIRECT_URL="$MIGRATION_DATABASE_URL" docker compose -f "$COMPOSE_FILE" run --rm --no-deps \
        -e DIRECT_URL \
        backend npx prisma migrate deploy
  else
    # Both exact migrations are terminal-successful: preserve the established
    # zero-downtime migration/app replacement path and normal image rollback.
    echo "🗄️  Running database migrations..."
    DIRECT_URL="$MIGRATION_DATABASE_URL" docker compose -f "$COMPOSE_FILE" run --rm --no-deps \
        -e DIRECT_URL \
        backend npx prisma migrate deploy
  fi
fi

# The image now declares uid/gid 10001. Stop only a root-era frontend before
# changing ownership, then verify every existing Caddy volume entry before the
# first non-root activation. Subsequent hardened releases remain online here.
ensure_caddy_volume_ownership || {
    echo "❌ Refusing non-root frontend activation without verified Caddy volume ownership."
    false
}

# Recreate only services whose image or configuration changed. This avoids a
# full-stack outage and preserves healthy database/Redis containers.
echo "🚀 Starting application services..."
CADDY_FRONTEND_REPLACEMENT_STARTED=true
APP_REPLACEMENT_ATTEMPTED=true
docker compose -f "$COMPOSE_FILE" up -d --remove-orphans

# Remove known fixed worker URLs from the edge before the first health probe.
# This also covers URLs accidentally requested before their release existed.
if [ "$BOOTSTRAP_EMPTY_HOST" = false ] && [ "$PREPARE_SERVER_SWITCH_TARGET" = false ]; then
    purge_cloudflare_service_worker_cache
fi

# Health check — never mask a failed deployment.
echo "🔍 Running health check..."
if [ "$BOOTSTRAP_EMPTY_HOST" = true ] || [ "$PREPARE_SERVER_SWITCH_TARGET" = true ]; then
    if ! wait_for_local_application_health; then
        echo "❌ Application did not become locally healthy within 60 seconds."
        false
    fi
else
    if ! wait_for_health "Application" 12 true true \
        "$NEW_SHA" "$NEW_SHA" \
        "$NEW_BACKEND_IMAGE_ID" "$NEW_WORKER_IMAGE_ID" "$NEW_FRONTEND_IMAGE_ID"; then
        echo "❌ Application did not become healthy within 60 seconds."
        false
    fi
fi
verify_new_runtime_images || {
    echo "❌ Running application containers do not match the immutable built image IDs."
    false
}
if [ "$PREPARE_SERVER_SWITCH_TARGET" = true ]; then
    verify_server_switch_target_schedule_fence || {
        echo "❌ Target schedule fence was lost during deployment."
        false
    }
    verify_server_switch_target_runtime_barriers || {
        echo "❌ New target runtime did not preserve the exact write and commissioning barriers."
        false
    }
    verify_server_switch_target_schedule_quiescence || {
        echo "❌ Target schedules changed during deployment."
        false
    }
fi

# The new release is now the durable runtime state. Keep exactly one complete
# rollback image set and discard older tags so disk usage cannot grow forever.
prune_unused_build_cache
if [ "$BOOTSTRAP_EMPTY_HOST" = false ]; then
    prune_old_rollback_images
else
    reconcile_cron
fi
write_release_image_manifest \
    "$NEW_SHA" "$NEW_BACKEND_IMAGE_ID" "$NEW_WORKER_IMAGE_ID" "$NEW_FRONTEND_IMAGE_ID"
if [ "$PREPARE_SERVER_SWITCH_TARGET" = true ]; then
    verify_server_switch_target_schedule_fence || {
        echo "❌ Target schedule fence was lost before release commit."
        false
    }
    verify_server_switch_target_runtime_barriers || {
        echo "❌ Target runtime barriers changed before release commit."
        false
    }
    verify_server_switch_target_schedule_quiescence || {
        echo "❌ Target schedule changed before release commit."
        false
    }
fi
write_deployed_marker "$NEW_SHA"
DEPLOY_COMMITTED=true
finalize_release_image_manifest
if [ "$PREPARE_SERVER_SWITCH_TARGET" = true ]; then
    verify_server_switch_target_schedule_fence || false
    verify_server_switch_target_runtime_barriers || false
    verify_server_switch_target_schedule_quiescence || false
fi
if [ "$MAINTENANCE_MODE" = true ]; then
    remove_recovery_manifest || {
        echo "❌ Committed marker is durable but recovery-manifest cleanup is incomplete; rerun the exact command."
        false
    }
fi
release_server_switch_target_schedule_fence
trap - ERR INT TERM HUP

echo ""
echo "✅ Deployment complete!"
if [ "$BOOTSTRAP_EMPTY_HOST" = true ] || [ "$PREPARE_SERVER_SWITCH_TARGET" = true ]; then
    echo "   🧭 Local commissioning health passed; public edge cutover is still pending."
else
    echo "   🌐 Public health checks passed."
fi
echo "   🌿 ${DEPLOY_BRANCH} @ ${NEW_SHA}"
echo "   ↩️  Previous release: ${RUNNING_RELEASE_SHA}"
echo "   📊 Logs: docker compose -f docker-compose.prod.yml logs -f"
echo ""
