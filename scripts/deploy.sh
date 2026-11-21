#!/bin/bash
# deploy.sh — Production deployment script for Neryth
# Usage: ./scripts/deploy.sh --expected-sha <full-sha> [--branch <branch>] [--skip-backup]
#        ./scripts/deploy.sh --bootstrap-empty-host --expected-sha <full-sha> [--branch <branch>]
#        ./scripts/deploy.sh --resume-forward --expected-sha <full-sha>
#        ./scripts/deploy.sh --reapply-env --expected-sha <deployed-sha> [--skip-backup]
#   --expected-sha Deploy only this exact, previously tested commit (required)
#   --branch      Deploy this branch (defaults to the currently checked-out branch)
#   --skip-backup Skip the pre-deploy backup (intended only when one was just taken)
#   --reapply-env Recreate backend/worker/frontend of the already-deployed SHA with
#                 the current .env (runtime env only; no build, no migration)
#   --approval    External production approval JSON for codex/Neryth_prod_12Aug
#   --evidence    Tracked evidence packet bound to the approval checkpoint
#   --image-manifest Actual regular image manifest bound to the approval

set -Eeuo pipefail

# Docker and Compose target selection is a trust boundary. Refuse inherited
# ambient routing before assigning any deploy variables or touching a daemon.
for ambient_docker_variable in \
    COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES COMPOSE_PATH_SEPARATOR \
    DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY \
    POSTGRES_DATA_VOLUME POSTGRES_WAL_ARCHIVE_VOLUME; do
    if [ "${!ambient_docker_variable+x}" = x ]; then
        printf '❌ Refusing inherited Docker/Compose routing variable: %s\n' "$ambient_docker_variable" >&2
        exit 1
    fi
done

# The approval verifier exposes a disposable test-only signer seam for its
# isolated unit tests. A production deploy must never inherit or reinterpret
# that seam as an approval trust root.
for approval_test_variable in \
    NERYTH_APPROVAL_TEST_SENTINEL NERYTH_APPROVAL_TEST_ALLOWED_SIGNERS NERYTH_APPROVAL_ALLOWED_SIGNERS; do
    if [ "${!approval_test_variable+x}" = x ]; then
        printf '❌ Refusing approval verifier test/override variable: %s\n' "$approval_test_variable" >&2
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
SKIP_BACKUP=false
RESUME_FORWARD=false
BOOTSTRAP_EMPTY_HOST=false
REAPPLY_ENV=false
NORMAL_DEPLOY_OPTION_USED=false
DEPLOY_BRANCH="${DEPLOY_BRANCH:-}"
EXPECTED_SHA="${DEPLOY_EXPECTED_SHA:-}"
DEPLOY_APPROVAL_PATH="${DEPLOY_APPROVAL_PATH:-${NERYTH_APPROVAL_PATH:-}}"
DEPLOY_EVIDENCE_PATH="${DEPLOY_EVIDENCE_PATH:-${NERYTH_EVIDENCE_INDEX:-}}"
DEPLOY_IMAGE_MANIFEST_PATH="${DEPLOY_IMAGE_MANIFEST_PATH:-${NERYTH_IMAGE_MANIFEST_PATH:-}}"
RELEASE_APPROVAL_BRANCH="codex/Neryth_prod_12Aug"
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
NEW_BACKEND_IMAGE_ID=""
NEW_WORKER_IMAGE_ID=""
NEW_FRONTEND_IMAGE_ID=""
EMAIL_MIGRATION_ONE="20260719120000_email_submission_quarantine"
EMAIL_MIGRATION_TWO="20260719123000_email_submission_quarantine_hardening"
MANUAL_APPROVAL_MIGRATION="20260824160000_manual_evaluation_approval"
EMAIL_MIGRATION_ONE_CHECKSUM=""
EMAIL_MIGRATION_TWO_CHECKSUM=""
MANUAL_APPROVAL_MIGRATION_CHECKSUM=""
EMAIL_MIGRATION_ONE_STATE=""
EMAIL_MIGRATION_TWO_STATE=""
EMAIL_MIGRATION_TWO_SUCCESS_AT=""
MANUAL_APPROVAL_MIGRATION_STATE=""
MANUAL_APPROVAL_MIGRATION_SUCCESS_AT=""
# shellcheck source=scripts/lib/deploy-migrations.sh
source "${SCRIPT_DIR}/lib/deploy-migrations.sh"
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
APPROVAL_RECEIPT_PATH="${STATE_DIR}/approval-receipt.json"
APPROVAL_RECEIPT_STAGING=""
APPROVAL_RECEIPT_SHA256=""
APPROVED_IMAGE_MANIFEST_SHA256=""
USE_PREPARED_IMAGES=false
PREPARED_BACKEND_IMAGE_ID=""
PREPARED_WORKER_IMAGE_ID=""
PREPARED_FRONTEND_IMAGE_ID=""
RECOVERY_COMPOSE_OVERRIDE=""
RECOVERY_COMPOSE_OVERRIDE_STAGING=""
MANIFEST_RUNNING_RELEASE_SHA=""
CLOUDFLARE_AUTH_FILE=""
LOCAL_STORAGE_AUTHORITY_STAGING=""
LOCAL_STORAGE_IDENTITY_STAGING=""
DEPLOY_MONITOR_TIMEOUT_SECONDS=120
DEPLOY_HEALTH_TOTAL_TIMEOUT_SECONDS=180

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
    if [ -n "$LOCAL_STORAGE_AUTHORITY_STAGING" ]; then
        rm -f -- "$LOCAL_STORAGE_AUTHORITY_STAGING"
        LOCAL_STORAGE_AUTHORITY_STAGING=""
    fi
    if [ -n "$LOCAL_STORAGE_IDENTITY_STAGING" ]; then
        rm -f -- "$LOCAL_STORAGE_IDENTITY_STAGING"
        LOCAL_STORAGE_IDENTITY_STAGING=""
    fi
    cleanup_rollback_compose_override
    if [ -n "$RECOVERY_MANIFEST_STAGING" ]; then
        rm -f -- "$RECOVERY_MANIFEST_STAGING"
        RECOVERY_MANIFEST_STAGING=""
    fi
    if [ -n "$APPROVAL_RECEIPT_STAGING" ]; then
        rm -f -- "$APPROVAL_RECEIPT_STAGING"
        APPROVAL_RECEIPT_STAGING=""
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

verify_release_approval_before_mutation() {
    [ -n "$DEPLOY_APPROVAL_PATH" ] || {
        echo "READY_FOR_APPROVAL_NOT_DEPLOYED: external production approval path is required for ${RELEASE_APPROVAL_BRANCH}." >&2
        return 1
    }
    [ -n "$DEPLOY_EVIDENCE_PATH" ] || {
        echo "READY_FOR_APPROVAL_NOT_DEPLOYED: tracked evidence path is required for ${RELEASE_APPROVAL_BRANCH}." >&2
        return 1
    }
    [ -n "$DEPLOY_IMAGE_MANIFEST_PATH" ] || {
        echo "READY_FOR_APPROVAL_NOT_DEPLOYED: actual image manifest path is required for ${RELEASE_APPROVAL_BRANCH}." >&2
        return 1
    }
    env -u NERYTH_REPO_ROOT -u NERYTH_APPROVAL_TEST_SENTINEL \
        "${SCRIPT_DIR}/verify-neryth-prod-12aug-approval.sh" \
        --dry-run \
        --expected-sha "$EXPECTED_SHA" \
        --approval "$DEPLOY_APPROVAL_PATH" \
        --evidence "$DEPLOY_EVIDENCE_PATH" \
        --image-manifest "$DEPLOY_IMAGE_MANIFEST_PATH" || return 1
    APPROVED_IMAGE_MANIFEST_SHA256="$(sha256_file "$DEPLOY_IMAGE_MANIFEST_PATH")"
    [[ "$APPROVED_IMAGE_MANIFEST_SHA256" =~ ^[0-9a-f]{64}$ ]]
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
            SCRIPT_DIR|PROJECT_DIR|COMPOSE_FILE|STATE_DIR|DEPLOYED_SHA_FILE|APPROVAL_RECEIPT_PATH|CLOUDFLARE_AUTH_FILE|\
            SKIP_BACKUP|RESUME_FORWARD|BOOTSTRAP_EMPTY_HOST|REAPPLY_ENV|NORMAL_DEPLOY_OPTION_USED|\
            DEPLOY_BRANCH|DEPLOY_EXPECTED_SHA|EXPECTED_SHA|NERYTH_RELEASE_SHA|PREVIOUS_RELEASE_SHA|RELEASE_APPROVAL_BRANCH|\
            DEPLOY_APPROVAL_PATH|DEPLOY_EVIDENCE_PATH|DEPLOY_IMAGE_MANIFEST_PATH|NERYTH_APPROVAL_PATH|NERYTH_EVIDENCE_INDEX|NERYTH_IMAGE_MANIFEST_PATH|\
            APP_REPLACEMENT_ATTEMPTED|MAINTENANCE_MODE|MIGRATION_STARTED|OLD_WRITERS_STOPPED|DEPLOY_COMMITTED|\
            RUNNING_RELEASE_SHA|PUBLIC_APP_URL|MIGRATION_DATABASE_URL|ENV_PREFLIGHT_SHA256|MIN_FREE_DISK_GB|AVAILABLE_KB|REQUIRED_KB|\
            DEPLOY_MONITOR_TIMEOUT_SECONDS|DEPLOY_HEALTH_TOTAL_TIMEOUT_SECONDS|\
            OLD_*|NEW_*|BACKEND_IMAGE_*|BACKEND_ROLLBACK_*|WORKER_IMAGE_*|WORKER_ROLLBACK_*|\
            FRONTEND_IMAGE_*|FRONTEND_ROLLBACK_*|EMAIL_MIGRATION_*|MANUAL_APPROVAL_*|MOBILE_MIGRATION_*|QUIESCENCE_MIGRATION_*|ROLLBACK_*|RECOVERY_*|\
            RELEASE_IMAGE_DIGESTS_*|MANIFEST_RUNNING_RELEASE_SHA|APPROVAL_RECEIPT_*|APPROVED_IMAGE_MANIFEST_SHA256|USE_PREPARED_IMAGES|PREPARED_*|COMPOSE_*|DOCKER_*)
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
        export "${key?}"
    done < "$env_file"
}

trap cleanup_deploy_temp_files EXIT

usage() {
    sed -n '2,14p' "$0" | sed 's/^# //'
    echo "Use --bootstrap-empty-host only for a proved-empty first production deploy."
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
            NORMAL_DEPLOY_OPTION_USED=true
            shift 2
            ;;
        --skip-backup)
            SKIP_BACKUP=true
            NORMAL_DEPLOY_OPTION_USED=true
            shift
            ;;
        --approval|--approval-path)
            [ "$#" -ge 2 ] || { echo "❌ $1 requires a path."; usage; exit 2; }
            DEPLOY_APPROVAL_PATH="$2"
            NORMAL_DEPLOY_OPTION_USED=true
            shift 2
            ;;
        --evidence|--evidence-path)
            [ "$#" -ge 2 ] || { echo "❌ $1 requires a path."; usage; exit 2; }
            DEPLOY_EVIDENCE_PATH="$2"
            NORMAL_DEPLOY_OPTION_USED=true
            shift 2
            ;;
        --image-manifest|--image-manifest-path)
            [ "$#" -ge 2 ] || { echo "❌ $1 requires a path."; usage; exit 2; }
            DEPLOY_IMAGE_MANIFEST_PATH="$2"
            NORMAL_DEPLOY_OPTION_USED=true
            shift 2
            ;;
        --resume-forward)
            RESUME_FORWARD=true
            shift
            ;;
        --bootstrap-empty-host)
            BOOTSTRAP_EMPTY_HOST=true
            shift
            ;;
        --reapply-env)
            REAPPLY_ENV=true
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
if [ "$REAPPLY_ENV" = true ] && { [ "$BOOTSTRAP_EMPTY_HOST" = true ] || [ "$RESUME_FORWARD" = true ]; }; then
    echo "❌ --reapply-env is mutually exclusive with --bootstrap-empty-host and --resume-forward."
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

    # A Compose replacement interrupted by a dependency failure can leave the
    # exact new container in `created` state. Include stopped/created containers
    # so fail-forward recovery can attest that image instead of misclassifying it
    # as absent.
    container_id=$(docker compose -f "$COMPOSE_FILE" ps -aq "$service" 2>/dev/null || true)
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

verify_owner_mac_recovery_evidence() {
    local marker_kind="${1:-}" command node_bin=/usr/bin/node
    [ "$#" -eq 1 ] || return 2
    case "$marker_kind" in
        latest) command=verify-latest-committed ;;
        durable) command=verify-durable-committed ;;
        *) echo "Owner-Mac recovery evidence selection is invalid." >&2; return 2 ;;
    esac
    [ -f "$node_bin" ] && [ ! -L "$node_bin" ] && [ -x "$node_bin" ] || {
        echo "A trusted absolute Node.js runtime is required for owner-Mac recovery verification." >&2
        return 1
    }
    /usr/bin/env -i HOME="$HOME" NERYTH_STATE_DIR="$STATE_DIR" PATH=/usr/bin:/bin \
        "$node_bin" "${SCRIPT_DIR}/lib/owner-mac-recovery-contract.cjs" "$command"
}

verify_recent_skipped_predeploy_backup() {
    local marker_path="${STATE_DIR}/last-backup.json"
    local set_id manifest_sha source_sha completed_epoch now_epoch age manifest_path offsite_provider
    local expected_source_sha="$RUNNING_RELEASE_SHA"

    if [ -L "$marker_path" ] || [ ! -s "$marker_path" ]; then
        echo "❌ --skip-backup requires a fresh off-site predeploy backup marker." >&2
        return 1
    fi
    if ! jq -e \
        --arg sourceSha "$expected_source_sha" \
        '.version == 2
          and .kind == "predeploy"
          and .source_sha == $sourceSha
          and .offsite_committed == true
          and (.offsite_provider == "b2" or (
            .offsite_provider == "owner-mac-encrypted-pull"
            and .owner_mac_recovery_ack.version == 1
            and .owner_mac_recovery_ack.identity == "neryth-owner-mac-backup"
            and .owner_mac_recovery_ack.namespace == "neryth-owner-mac-recovery-ack-v1"))' \
        "$marker_path" >/dev/null; then
        echo "❌ --skip-backup evidence is not an exact off-site predeploy set for the running SHA." >&2
        return 1
    fi
    set_id=$(jq -er '.set_id | select(type == "string")' "$marker_path")
    manifest_sha=$(jq -er '.manifest_sha256 | select(type == "string")' "$marker_path")
    source_sha=$(jq -er '.source_sha | select(type == "string")' "$marker_path")
    offsite_provider=$(jq -er '.offsite_provider | select(type == "string")' "$marker_path")
    completed_epoch=$(jq -er '.completed_epoch | select(type == "number" and floor == .)' "$marker_path")
    [[ "$set_id" =~ ^predeploy_[0-9]{8}_[0-9]{6}$ ]] || return 1
    [[ "$manifest_sha" =~ ^[0-9a-f]{64}$ ]] || return 1
    [ "$source_sha" = "$expected_source_sha" ] || return 1
    now_epoch=$(date -u +%s)
    age=$((now_epoch - completed_epoch))
    if [ "$age" -lt 0 ] || [ "$age" -gt 1800 ]; then
        echo "❌ --skip-backup evidence must be no more than 30 minutes old." >&2
        return 1
    fi
    manifest_path="${PROJECT_DIR}/backups/backup_${set_id}.manifest.json"
    if [ -L "$manifest_path" ] || [ ! -s "$manifest_path" ] \
        || [ "$(sha256_file "$manifest_path")" != "$manifest_sha" ]; then
        echo "❌ --skip-backup manifest bytes do not match the freshness evidence." >&2
        return 1
    fi
    if [ "$offsite_provider" = owner-mac-encrypted-pull ]; then
        verify_owner_mac_recovery_evidence latest >/dev/null || {
            echo "❌ Owner-Mac predeploy evidence is not backed by the exact signed acknowledgement." >&2
            return 1
        }
    fi
    echo "✅ Fresh exact-SHA off-site predeploy backup evidence verified."
}

await_owner_mac_predeploy_acknowledgement() {
    local marker_path="${STATE_DIR}/last-backup.json"
    local attempt

    echo "⏳ Waiting up to 15 minutes for the encrypted pre-deploy set to be verified on the owner Mac..."
    echo "   Run locally: ${PROJECT_DIR}/scripts/pull-encrypted-backup.sh"
    for ((attempt = 1; attempt <= 180; attempt += 1)); do
        if [ -s "$marker_path" ] && [ ! -L "$marker_path" ] \
            && jq -e \
                --arg sourceSha "$RUNNING_RELEASE_SHA" \
                '.version == 2
                  and .kind == "predeploy"
                  and .source_sha == $sourceSha
                  and .offsite_committed == true
                  and .offsite_provider == "owner-mac-encrypted-pull"
                  and .owner_mac_recovery_ack.version == 1
                  and .owner_mac_recovery_ack.identity == "neryth-owner-mac-backup"
                  and .owner_mac_recovery_ack.namespace == "neryth-owner-mac-recovery-ack-v1"' \
                "$marker_path" >/dev/null 2>&1; then
            verify_recent_skipped_predeploy_backup || return 1
            return 0
        fi
        sleep 5
    done
    echo "❌ Timed out before the owner Mac committed the exact encrypted pre-deploy backup." >&2
    return 1
}

verify_local_storage_migration_receipt() {
    local marker_path="${STATE_DIR}/app-storage-local-migration.json"
    local authority_path="${STATE_DIR}/app-storage-local-volume-authority.json"
    local marker_mode marker_owner marker_nlink source_release_sha source_bucket_sha256
    local uploads_volume inspect_before inspect_after
    local volume_identity_before volume_identity_after receipt_sha

    [ "${STORAGE_PROVIDER:-}" = local ] || return 0
    if [ "${LOCAL_STORAGE_PRODUCTION_ENABLED:-false}" != true ]; then
        echo "❌ Local production storage requires LOCAL_STORAGE_PRODUCTION_ENABLED=true." >&2
        return 1
    fi
    if [ -L "$marker_path" ] || [ ! -s "$marker_path" ]; then
        echo "❌ Local production storage requires the exact S3 migration receipt." >&2
        return 1
    fi
    marker_mode=$(stat -c '%a' "$marker_path" 2>/dev/null || true)
    marker_owner=$(stat -c '%u' "$marker_path" 2>/dev/null || true)
    marker_nlink=$(stat -c '%h' "$marker_path" 2>/dev/null || true)
    if [ "$marker_mode" != 600 ] || [ "$marker_owner" != "$(id -u)" ] || [ "$marker_nlink" != 1 ]; then
        echo "❌ Local storage migration receipt must be owner-only, owner-owned, and single-link." >&2
        return 1
    fi
    source_release_sha="${STORAGE_MIGRATION_SOURCE_RELEASE_SHA:-}"
    source_bucket_sha256="${STORAGE_MIGRATION_SOURCE_BUCKET_SHA256:-}"
    if [[ ! "$source_release_sha" =~ ^[0-9a-f]{40}$ ]] \
        || [[ ! "$source_bucket_sha256" =~ ^[0-9a-f]{64}$ ]]; then
        echo "❌ Local storage migration source release and bucket identities must be pinned." >&2
        return 1
    fi
    if ! jq -e \
        --arg sourceSha "$source_release_sha" \
        --arg sourceBucketSha256 "$source_bucket_sha256" \
        --argjson budget "${STORAGE_BUDGET_HARD_LIMIT_BYTES:-536870912}" \
        '.schemaVersion == 1
          and .sourceSha == $sourceSha
          and .sourceBucketSha256 == $sourceBucketSha256
          and (.objectCount | type == "number" and floor == . and . >= 0 and . <= 10000)
          and (.totalBytes | type == "number" and floor == . and . >= 0 and . <= $budget)
          and (.inventorySha256 | type == "string" and test("^[0-9a-f]{64}$"))
          and (.completedAt | type == "string" and test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T"))' \
        "$marker_path" >/dev/null; then
        echo "❌ Local storage migration receipt is malformed or bound to another release." >&2
        return 1
    fi

    uploads_volume="${UPLOADS_VOLUME:-neryth_uploads}"
    if [[ ! "$uploads_volume" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]]; then
        echo "❌ Local storage volume name is invalid." >&2
        return 1
    fi
    inspect_before=$(docker volume inspect "$uploads_volume") || {
        echo "❌ Exact local storage volume is unavailable." >&2
        return 1
    }
    if ! printf '%s' "$inspect_before" | jq -e --arg name "$uploads_volume" '
        length == 1
        and .[0].Name == $name
        and .[0].Driver == "local"
        and .[0].Scope == "local"
        and (.[0].Mountpoint | type == "string" and startswith("/"))
        and (.[0].CreatedAt | type == "string" and length > 0)
        and ((.[0].Labels == null) or (.[0].Labels | type == "object"))
        and ((.[0].Options == null) or (.[0].Options | type == "object"))
    ' >/dev/null; then
        echo "❌ Local storage volume identity is unsafe or ambiguous." >&2
        return 1
    fi
    LOCAL_STORAGE_IDENTITY_STAGING=$(mktemp "${STATE_DIR}/.local-storage-volume-identity.XXXXXX") || return 1
    if ! printf '%s' "$inspect_before" | jq -cS '
        .[0] | {CreatedAt, Driver, Labels, Mountpoint, Name, Options, Scope}
    ' >"$LOCAL_STORAGE_IDENTITY_STAGING"; then
        return 1
    fi
    volume_identity_before=$(sha256_file "$LOCAL_STORAGE_IDENTITY_STAGING")
    rm -f -- "$LOCAL_STORAGE_IDENTITY_STAGING"
    LOCAL_STORAGE_IDENTITY_STAGING=""
    [[ "$volume_identity_before" =~ ^[0-9a-f]{64}$ ]] || return 1

    if [ -L "$authority_path" ]; then
        echo "❌ Existing local storage volume authority is unsafe or stale." >&2
        return 1
    fi
    if [ ! -e "$authority_path" ]; then
        if ! docker compose -f "$COMPOSE_FILE" run --rm --no-deps \
            -v "${STATE_DIR}:/state:ro" \
            -e "STORAGE_MIGRATION_SOURCE_RELEASE_SHA=${source_release_sha}" \
            -e "STORAGE_MIGRATION_SOURCE_BUCKET_SHA256=${source_bucket_sha256}" \
            -e "STORAGE_MIGRATION_RECEIPT_PATH=/state/app-storage-local-migration.json" \
            -e "STORAGE_BUDGET_HARD_LIMIT_BYTES=${STORAGE_BUDGET_HARD_LIMIT_BYTES:-536870912}" \
            backend node dist/scripts/migrateS3StorageToLocal.js --verify-local >/dev/null; then
            echo "❌ Local storage volume no longer matches the exact migration receipt." >&2
            return 1
        fi
        inspect_after=$(docker volume inspect "$uploads_volume") || return 1
        LOCAL_STORAGE_IDENTITY_STAGING=$(mktemp "${STATE_DIR}/.local-storage-volume-identity.XXXXXX") || return 1
        if ! printf '%s' "$inspect_after" | jq -cS '
            .[0] | {CreatedAt, Driver, Labels, Mountpoint, Name, Options, Scope}
        ' >"$LOCAL_STORAGE_IDENTITY_STAGING"; then
            return 1
        fi
        volume_identity_after=$(sha256_file "$LOCAL_STORAGE_IDENTITY_STAGING")
        rm -f -- "$LOCAL_STORAGE_IDENTITY_STAGING"
        LOCAL_STORAGE_IDENTITY_STAGING=""
        if [ "$volume_identity_after" != "$volume_identity_before" ]; then
            echo "❌ Local storage volume identity changed while the migration authority was initialized." >&2
            return 1
        fi
        receipt_sha=$(sha256_file "$marker_path")
        [[ "$receipt_sha" =~ ^[0-9a-f]{64}$ ]] || return 1
        LOCAL_STORAGE_AUTHORITY_STAGING=$(mktemp "${STATE_DIR}/.app-storage-local-volume-authority.XXXXXX") || return 1
        if ! jq -cn \
            --arg receiptSha "$receipt_sha" \
            --arg volumeName "$uploads_volume" \
            --arg volumeIdentitySha "$volume_identity_before" \
            --arg createdAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
            '{schemaVersion: 1, migrationReceiptSha256: $receiptSha, volumeName: $volumeName, volumeIdentitySha256: $volumeIdentitySha, createdAt: $createdAt}' \
            >"$LOCAL_STORAGE_AUTHORITY_STAGING"; then
            return 1
        fi
        chmod 600 "$LOCAL_STORAGE_AUTHORITY_STAGING"
        sync -f "$LOCAL_STORAGE_AUTHORITY_STAGING"
        if ! ln -- "$LOCAL_STORAGE_AUTHORITY_STAGING" "$authority_path"; then
            echo "❌ Local storage volume authority publication raced with another writer." >&2
            return 1
        fi
        rm -f -- "$LOCAL_STORAGE_AUTHORITY_STAGING"
        LOCAL_STORAGE_AUTHORITY_STAGING=""
        sync -f "$STATE_DIR"
    fi

    marker_mode=$(stat -c '%a' "$authority_path" 2>/dev/null || true)
    marker_owner=$(stat -c '%u' "$authority_path" 2>/dev/null || true)
    marker_nlink=$(stat -c '%h' "$authority_path" 2>/dev/null || true)
    if [ "$marker_mode" != 600 ] || [ "$marker_owner" != "$(id -u)" ] || [ "$marker_nlink" != 1 ] \
        || ! jq -e \
            --arg receiptSha "$(sha256_file "$marker_path")" \
            --arg volumeName "$uploads_volume" \
            --arg volumeIdentitySha "$volume_identity_before" '
              keys == ["createdAt", "migrationReceiptSha256", "schemaVersion", "volumeIdentitySha256", "volumeName"]
              and .schemaVersion == 1
              and .migrationReceiptSha256 == $receiptSha
              and .volumeName == $volumeName
              and .volumeIdentitySha256 == $volumeIdentitySha
              and (.createdAt | type == "string" and test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$"))
            ' "$authority_path" >/dev/null; then
        echo "❌ Existing local storage volume authority is unsafe or stale." >&2
        return 1
    fi
}

verify_deploy_environment_and_storage() {
    [ "$(sha256_file "${PROJECT_DIR}/.env")" = "$ENV_PREFLIGHT_SHA256" ] || {
        echo "❌ .env changed after release preflight; refusing the migration/start boundary."
        return 1
    }
    verify_local_storage_migration_receipt
}

validate_approval_receipt() {
    local receipt="$1"
    local mode owner
    local receipt_expected receipt_approval receipt_evidence receipt_manifest receipt_hash

    [ -f "$receipt" ] && [ ! -L "$receipt" ] || return 1
    mode="$(stat -c '%a' "$receipt" 2>/dev/null || stat -f '%Lp' "$receipt")" || return 1
    owner="$(stat -c '%u' "$receipt" 2>/dev/null || stat -f '%u' "$receipt")" || return 1
    [ "$mode" = 600 ] && [ "$owner" = "$(id -u)" ] || return 1
    jq -e '
      type == "object" and
      keys == ["approvalPath", "approvalSha256", "evidencePath", "evidenceSha256", "expiresAt", "expectedSha", "imageManifestPath", "imageManifestSha256", "receiptPath", "scope", "sourceSha", "version"] and
      .version == 1 and .scope == "Neryth_prod_12Aug" and
      (.expectedSha | type == "string" and test("^[0-9a-f]{40}$")) and
      (.sourceSha | type == "string" and test("^[0-9a-f]{40}$")) and
      (.approvalPath | type == "string" and startswith("/")) and
      (.evidencePath | type == "string" and startswith("/")) and
      (.imageManifestPath | type == "string" and startswith("/")) and
      (.receiptPath | type == "string" and startswith("/")) and
      (.approvalSha256 | type == "string" and test("^[0-9a-f]{64}$")) and
      (.evidenceSha256 | type == "string" and test("^[0-9a-f]{64}$")) and
      (.imageManifestSha256 | type == "string" and test("^[0-9a-f]{64}$")) and
      (.expiresAt | type == "string" and test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$"))
    ' "$receipt" >/dev/null || return 1

    receipt_expected="$(jq -r '.expectedSha' "$receipt")"
    [ "$receipt_expected" = "$EXPECTED_SHA" ] || return 1
    [ "$(jq -r '.sourceSha' "$receipt")" = "$EXPECTED_SHA" ] || return 1
    [ "$(jq -r '.receiptPath' "$receipt")" = "$(cd "$(dirname "$receipt")" && pwd)/$(basename "$receipt")" ] || return 1
    receipt_approval="$(jq -r '.approvalPath' "$receipt")"
    receipt_evidence="$(jq -r '.evidencePath' "$receipt")"
    receipt_manifest="$(jq -r '.imageManifestPath' "$receipt")"
    [ -f "$receipt_approval" ] && [ ! -L "$receipt_approval" ] || return 1
    [ -f "$receipt_evidence" ] && [ ! -L "$receipt_evidence" ] || return 1
    [ -f "$receipt_manifest" ] && [ ! -L "$receipt_manifest" ] || return 1
    [ "$(sha256_file "$receipt_approval")" = "$(jq -r '.approvalSha256' "$receipt")" ] || return 1
    [ "$(sha256_file "$receipt_evidence")" = "$(jq -r '.evidenceSha256' "$receipt")" ] || return 1
    receipt_hash="$(sha256_file "$receipt_manifest")"
    [ "$receipt_hash" = "$(jq -r '.imageManifestSha256' "$receipt")" ] || return 1

    "$SCRIPT_DIR/verify-neryth-prod-12aug-approval.sh" \
        --dry-run \
        --expected-sha "$EXPECTED_SHA" \
        --approval "$receipt_approval" \
        --evidence "$receipt_evidence" \
        --image-manifest "$receipt_manifest" || return 1
    APPROVED_IMAGE_MANIFEST_SHA256="$receipt_hash"
    return 0
}

write_approval_receipt() {
    local receipt="$APPROVAL_RECEIPT_PATH"
    local staging="${receipt}.tmp.$$"
    if [ -e "$receipt" ] || [ -L "$receipt" ]; then
        validate_approval_receipt "$receipt" || {
            echo "❌ Existing approval receipt is unsafe, stale, or bound to different artifacts." >&2
            return 1
        }
        return 0
    fi
    [ ! -e "$staging" ] && [ ! -L "$staging" ] || return 1
    APPROVAL_RECEIPT_STAGING="$staging"
    if ! node - "$DEPLOY_APPROVAL_PATH" "$DEPLOY_EVIDENCE_PATH" "$DEPLOY_IMAGE_MANIFEST_PATH" "$EXPECTED_SHA" "$staging" <<'NODE'
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');

const [approvalPath, evidencePath, imageManifestPath, expectedSha, staging] = process.argv.slice(2);
const fail = (message) => { console.error(`READY_FOR_APPROVAL_NOT_DEPLOYED: ${message}`); process.exit(1); };
const regular = (file) => {
  try { const stat = fs.lstatSync(file); return stat.isFile() && !stat.isSymbolicLink(); }
  catch { return false; }
};
if (!regular(approvalPath) || !regular(evidencePath) || !regular(imageManifestPath)) fail('approval receipt source must contain regular non-symlink files');
let approval;
try { approval = JSON.parse(fs.readFileSync(approvalPath, 'utf8')); }
catch { fail('approval receipt source approval JSON is invalid'); }
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const approvalHash = hash(approvalPath);
const evidenceHash = hash(evidencePath);
const manifestHash = hash(imageManifestPath);
if (approval.evidenceIndexSha256 !== evidenceHash) fail('approval receipt evidence hash drift');
if (approval.imageManifestSha256 !== manifestHash) fail('approval receipt image manifest hash drift');
if (approval.releaseSha.toLowerCase() !== expectedSha.toLowerCase()) fail('approval receipt release SHA drift');
const receiptPath = path.resolve(staging.replace(/\.tmp\.[^/]+$/, ''));
const receipt = {
  version: 1,
  expectedSha: expectedSha.toLowerCase(),
  sourceSha: expectedSha.toLowerCase(),
  scope: 'Neryth_prod_12Aug',
  receiptPath,
  approvalPath: path.resolve(approvalPath),
  approvalSha256: approvalHash,
  evidencePath: path.resolve(evidencePath),
  evidenceSha256: evidenceHash,
  imageManifestPath: path.resolve(imageManifestPath),
  imageManifestSha256: manifestHash,
  expiresAt: approval.expiresAt,
};
try { fs.writeFileSync(staging, `${JSON.stringify(receipt)}\n`, { mode: 0o600, flag: 'wx' }); }
catch { fail('approval receipt staging path already exists'); }
try { fs.chmodSync(staging, 0o600); } catch { fail('approval receipt mode could not be hardened'); }
NODE
    then
        return 1
    fi
    mv -f -- "$staging" "$receipt" || return 1
    APPROVAL_RECEIPT_STAGING=""
    chmod 600 "$receipt" || return 1
    validate_approval_receipt "$receipt"
}

validate_recovery_approval_context() {
    local receipt_hash receipt_path
    [ -f "$RECOVERY_MANIFEST" ] && [ ! -L "$RECOVERY_MANIFEST" ] || return 1
    [ -f "$APPROVAL_RECEIPT_PATH" ] && [ ! -L "$APPROVAL_RECEIPT_PATH" ] || return 1
    receipt_hash="$(sha256_file "$APPROVAL_RECEIPT_PATH")" || return 1
    receipt_path="$(jq -r '.receiptPath' "$APPROVAL_RECEIPT_PATH")" || return 1
    jq -e \
        --arg expected "$EXPECTED_SHA" \
        --arg receiptPath "$receipt_path" \
        --arg receiptSha256 "$receipt_hash" \
        '.expectedSha == $expected and
         .approval.receiptPath == $receiptPath and
         .approval.receiptSha256 == $receiptSha256 and
         .approval.sourceSha == $expected' \
        "$RECOVERY_MANIFEST" >/dev/null || return 1
    validate_approval_receipt "$APPROVAL_RECEIPT_PATH" || return 1
    jq -e \
        --slurpfile receipt "$APPROVAL_RECEIPT_PATH" \
        '($receipt[0] | {
          approvalPath: .approvalPath,
          approvalSha256: .approvalSha256,
          evidencePath: .evidencePath,
          evidenceSha256: .evidenceSha256,
          sourceSha: .sourceSha,
          imageManifestPath: .imageManifestPath,
          imageManifestSha256: .imageManifestSha256
        }) == (.approval | del(.receiptPath, .receiptSha256))' \
        "$RECOVERY_MANIFEST" >/dev/null
}

verify_resume_approval_before_mutation() {
    if [ -L "$STATE_DIR" ]; then
        echo "READY_FOR_APPROVAL_NOT_DEPLOYED: resume state directory must not be a symbolic link." >&2
        return 1
    fi
    if [ ! -f "$RECOVERY_MANIFEST" ] || [ -L "$RECOVERY_MANIFEST" ]; then
        echo "READY_FOR_APPROVAL_NOT_DEPLOYED: --resume-forward requires a recorded recovery manifest bound to an approval receipt." >&2
        return 1
    fi
    if [ ! -f "$APPROVAL_RECEIPT_PATH" ] || [ -L "$APPROVAL_RECEIPT_PATH" ]; then
        echo "READY_FOR_APPROVAL_NOT_DEPLOYED: --resume-forward requires an owner-only approval receipt." >&2
        return 1
    fi
    validate_recovery_approval_context || {
        echo "READY_FOR_APPROVAL_NOT_DEPLOYED: recovery manifest approval receipt/hash/source context is stale or invalid." >&2
        return 1
    }
    echo "🔐 Verified recovery approval receipt and immutable source/image context."
}

snapshot_service_tuple() {
    local service="$1"
    local container_id

    container_id="$(docker compose -f "$COMPOSE_FILE" ps -a -q "$service" 2>/dev/null || true)"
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
    local backend_running="$1"
    local worker_running="$2"
    verify_container_tuple "$OLD_BACKEND_CONTAINER_ID" "$BACKEND_IMAGE_ID" "$OLD_BACKEND_CONFIG_HASH" "$backend_running" &&
        verify_container_tuple "$OLD_WORKER_CONTAINER_ID" "$WORKER_IMAGE_ID" "$OLD_WORKER_CONFIG_HASH" "$worker_running"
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
    if [ "$WORKER_RUNNING" = true ]; then
        if ! docker start "$OLD_BACKEND_CONTAINER_ID" "$OLD_WORKER_CONTAINER_ID" >/dev/null; then
            echo "❌ CRITICAL: exact pre-boundary writer restart failed."
            return 1
        fi
    elif ! docker start "$OLD_BACKEND_CONTAINER_ID" >/dev/null; then
        echo "❌ CRITICAL: exact pre-boundary backend restart failed."
        return 1
    fi
    if ! verify_old_writer_tuple true "$WORKER_RUNNING"; then
        echo "❌ CRITICAL: restarted writer identity tuple changed."
        return 1
    fi
    OLD_WRITERS_STOPPED=false
    echo "✅ Exact pre-boundary writers restored; frontend was untouched."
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
        # shellcheck disable=SC2086 # IDs are syntax-validated and intentionally expanded.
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
    local rendered expected_data_volume expected_wal_volume
    command -v jq >/dev/null 2>&1 || {
        echo "❌ jq is required to validate the PostgreSQL WAL archive contract."
        return 1
    }
    rendered="$(docker compose -f "$COMPOSE_FILE" config --format json)" || {
        echo "❌ Production Compose configuration could not be rendered safely."
        return 1
    }
    expected_data_volume="${POSTGRES_DATA_VOLUME:-${COMPOSE_PROJECT_NAME}_pgdata}"
    expected_wal_volume="${POSTGRES_WAL_ARCHIVE_VOLUME:-${COMPOSE_PROJECT_NAME}_postgres_wal_archive}"
    [[ "$expected_data_volume" =~ ^${COMPOSE_PROJECT_NAME}_pgdata(_pg16_[a-f0-9]{12})?$ ]] || {
        echo "❌ POSTGRES_DATA_VOLUME is outside the exact production volume namespace."
        return 1
    }
    [[ "$expected_wal_volume" =~ ^${COMPOSE_PROJECT_NAME}_postgres_wal_archive(_pg16_[a-f0-9]{12})?$ ]] || {
        echo "❌ POSTGRES_WAL_ARCHIVE_VOLUME is outside the exact production volume namespace."
        return 1
    }
    if [[ "$expected_data_volume" == *_pg16_* ]]; then
        # A PG16 volume is an immutable database-transition epoch, not an app
        # release artifact. Subsequent exact-SHA application releases must
        # reuse the live epoch instead of cloning the database on every deploy.
        # Runtime validation below proves that the currently healthy database
        # is mounted on these exact env-selected volumes before any mutation.
        [ "${expected_data_volume##*_}" = "${expected_wal_volume##*_}" ] || {
            echo "❌ PostgreSQL data and WAL volumes must share one transition token."
            return 1
        }
    elif [ "$expected_wal_volume" != "${COMPOSE_PROJECT_NAME}_postgres_wal_archive" ]; then
        echo "❌ PostgreSQL data and WAL volumes must transition together."
        return 1
    fi
    jq -e '
      def wal_mount($service):
        [.services[$service].volumes[]? |
          select(.type == "volume" and .target == "/var/lib/postgresql/wal-archive")];
      .services.db.image == "pgvector/pgvector:0.8.1-pg16@sha256:33198da2828a14c30348d2ccb4750833d5ed9a44c88d840a0e523d7417120337" and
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
      (.volumes | has("postgres_wal_archive")) and
      .services.db.volumes[0].source == "pgdata"
    ' <<<"$rendered" >/dev/null || {
        echo "❌ Production Compose is missing the exact PG16 owner-only WAL archive contract."
        return 1
    }
    [ "$(jq -r '.volumes.pgdata.name' <<<"$rendered")" = "$expected_data_volume" ] || {
        echo "❌ Rendered PostgreSQL data volume differs from the attested selection."
        return 1
    }
    [ "$(jq -r '.volumes.postgres_wal_archive.name' <<<"$rendered")" = "$expected_wal_volume" ] || {
        echo "❌ Rendered PostgreSQL WAL volume differs from the attested selection."
        return 1
    }
}

validate_postgres_wal_archive_runtime() {
    local settings db_container expected_data_volume expected_wal_volume actual_data_volume actual_wal_volume
    settings="$(owner_psql <<'SQL'
/* neryth:wal-archive-runtime */
SELECT
  current_setting('server_version_num')::integer >= 160000
    AND current_setting('server_version_num')::integer < 170000,
  current_setting('archive_mode'),
  current_setting('archive_command'),
  (SELECT setting FROM pg_settings WHERE name = 'archive_timeout');
SQL
)" || return 1
    [ "$settings" = 't|on|test ! -f /var/lib/postgresql/wal-archive/%f && cp %p /var/lib/postgresql/wal-archive/%f|3600' ] || {
        echo "❌ Live PostgreSQL WAL archive settings do not match the PG16 release contract."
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
    expected_data_volume="${POSTGRES_DATA_VOLUME:-${COMPOSE_PROJECT_NAME}_pgdata}"
    expected_wal_volume="${POSTGRES_WAL_ARCHIVE_VOLUME:-${COMPOSE_PROJECT_NAME}_postgres_wal_archive}"
    db_container="$(docker compose -f "$COMPOSE_FILE" ps -q db)"
    [[ "$db_container" =~ ^[a-f0-9]{12,64}$ ]] || return 1
    actual_data_volume="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' "$db_container")"
    actual_wal_volume="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/wal-archive"}}{{.Name}}{{end}}{{end}}' "$db_container")"
    [ "$actual_data_volume" = "$expected_data_volume" ] && [ "$actual_wal_volume" = "$expected_wal_volume" ] || {
        echo "❌ Live PostgreSQL volumes differ from the exact environment selection."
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
CREATE SCHEMA IF NOT EXISTS pgboss;
SELECT format('GRANT USAGE, CREATE ON SCHEMA pgboss TO %I', :'app_user') \gexec
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA pgboss TO %I', :'app_user') \gexec
SELECT format('GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA pgboss TO %I', :'app_user') \gexec
SELECT format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pgboss TO %I', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES IN SCHEMA pgboss GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES IN SCHEMA pgboss GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO %I', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES IN SCHEMA pgboss GRANT EXECUTE ON FUNCTIONS TO %I', :'app_user') \gexec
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
    EMAIL_MIGRATION_TWO_SUCCESS_AT=""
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
        EMAIL_MIGRATION_TWO_SUCCESS_AT="$two_success_at"
    fi
}

classify_manual_approval_migration() {
    local output line name checksum started_at finished rolled_back extra separators
    local rows=0 successes=0 success_at=0 max_rollback_at=0 invalid=false

    output="$(owner_psql \
        -v migration_name="$MANUAL_APPROVAL_MIGRATION" \
        -v expected_checksum="$MANUAL_APPROVAL_MIGRATION_CHECKSUM" <<'SQL'
/* neryth:manual-approval-migration-history */
SELECT history.migration_name || '|' || history.checksum || '|' ||
       ((extract(epoch FROM history.started_at) * 1000000)::bigint)::text || '|' ||
       CASE WHEN history.finished_at IS NULL THEN '0' ELSE '1' END || '|' ||
       CASE WHEN history.rolled_back_at IS NULL THEN '0' ELSE '1' END
  FROM "_prisma_migrations" AS history
 WHERE history.migration_name = :'migration_name'
 ORDER BY history.started_at, history.id;
SQL
    )" || return 1

    MANUAL_APPROVAL_MIGRATION_STATE=""
    MANUAL_APPROVAL_MIGRATION_SUCCESS_AT=""
    while IFS= read -r line; do
        [ -n "$line" ] || continue
        separators="${line//[^|]/}"
        [ "${#separators}" -eq 4 ] || return 1
        IFS='|' read -r name checksum started_at finished rolled_back extra <<<"$line"
        [ -z "$extra" ] && [ "$name" = "$MANUAL_APPROVAL_MIGRATION" ] &&
            [[ "$checksum" =~ ^[0-9a-f]{64}$ ]] && [[ "$started_at" =~ ^[0-9]+$ ]] &&
            [[ "$finished" =~ ^[01]$ ]] && [[ "$rolled_back" =~ ^[01]$ ]] || return 1
        rows=$((rows + 1))
        [ "$checksum" = "$MANUAL_APPROVAL_MIGRATION_CHECKSUM" ] || invalid=true
        if [ "$rolled_back" = 1 ]; then
            [ "$started_at" -le "$max_rollback_at" ] || max_rollback_at="$started_at"
        elif [ "$finished" = 1 ]; then
            successes=$((successes + 1))
            success_at="$started_at"
        else
            invalid=true
        fi
    done <<<"$output"

    if [ "$rows" -eq 0 ]; then
        MANUAL_APPROVAL_MIGRATION_STATE=pending
    elif [ "$invalid" = true ] || [ "$successes" -ne 1 ] || [ "$max_rollback_at" -ge "$success_at" ] ||
         [ "$EMAIL_MIGRATION_ONE_STATE" != applied ] || [ "$EMAIL_MIGRATION_TWO_STATE" != applied ] ||
         [[ ! "$EMAIL_MIGRATION_TWO_SUCCESS_AT" =~ ^[0-9]+$ ]] ||
         [ "$EMAIL_MIGRATION_TWO_SUCCESS_AT" -ge "$success_at" ]; then
        MANUAL_APPROVAL_MIGRATION_STATE=invalid
    else
        MANUAL_APPROVAL_MIGRATION_STATE=applied
        MANUAL_APPROVAL_MIGRATION_SUCCESS_AT="$success_at"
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

configured_service_image_ref() {
    local service="$1"
    local image_ref
    case "$service" in
        backend|worker|frontend) ;;
        *) return 1 ;;
    esac
    image_ref="$(docker compose -f "$COMPOSE_FILE" config --format json 2>/dev/null \
        | jq -er --arg service "$service" '
            . as $config
            | .services[$service] as $definition
            | if ($definition.image | type) == "string" and ($definition.image | length) > 0 then
                $definition.image
              elif ($definition.build | type) == "object"
                and ($config.name | type) == "string"
                and ($config.name | test("^[a-z0-9][a-z0-9_.-]*$")) then
                "\($config.name)-\($service)"
              else
                empty
              end')" || return 1
    [ -n "$image_ref" ] && [[ "$image_ref" != *$'\n'* ]] || return 1
    printf '%s\n' "$image_ref"
}

built_service_image_id() {
    local service="$1"
    local image_ref
    image_ref="$(configured_service_image_ref "$service")" || return 1
    docker image inspect --format '{{.Id}}' "$image_ref"
}

verify_frontend_image_release_identity() {
    local image_id="$1"
    local release_sha
    release_sha="$(docker image inspect \
        --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' \
        "$image_id" 2>/dev/null)" || return 1
    [ "$release_sha" = "$EXPECTED_SHA" ] || {
        echo "READY_FOR_APPROVAL_NOT_DEPLOYED: frontend image release identity does not match the approved exact SHA." >&2
        return 1
    }
}

verify_built_images_match_approved_manifest() {
    [ "$DEPLOY_BRANCH" = "$RELEASE_APPROVAL_BRANCH" ] || return 0
    [ "$RESUME_FORWARD" = false ] || return 0
    [ -n "$DEPLOY_IMAGE_MANIFEST_PATH" ] && [ -f "$DEPLOY_IMAGE_MANIFEST_PATH" ] && [ ! -L "$DEPLOY_IMAGE_MANIFEST_PATH" ] || {
        echo "❌ Approved image manifest is unavailable after the build." >&2
        return 1
    }
    local current_manifest_hash
    current_manifest_hash="$(sha256_file "$DEPLOY_IMAGE_MANIFEST_PATH")" || return 1
    [ -n "$APPROVED_IMAGE_MANIFEST_SHA256" ] && [ "$current_manifest_hash" = "$APPROVED_IMAGE_MANIFEST_SHA256" ] || {
        echo "❌ Approved image manifest changed between preflight and post-build verification." >&2
        return 1
    }
    verify_frontend_image_release_identity "$NEW_FRONTEND_IMAGE_ID" || return 1
    jq -e \
        --arg sha "$EXPECTED_SHA" \
        --arg backend "$NEW_BACKEND_IMAGE_ID" \
        --arg worker "$NEW_WORKER_IMAGE_ID" \
        --arg frontend "$NEW_FRONTEND_IMAGE_ID" '
      type == "object" and .version == 1 and .sha == $sha and
      (.images | type == "object" and
        .backend == $backend and .worker == $worker and .frontend == $frontend)
    ' "$DEPLOY_IMAGE_MANIFEST_PATH" >/dev/null || {
        echo "❌ Built application image IDs do not match the approved immutable image manifest." >&2
        return 1
    }
}

prepared_service_image_id() {
    local service="$1"
    local image_ref image_id
    image_ref="$(configured_service_image_ref "$service")" || return 1
    image_id="$(docker image inspect --format '{{.Id}}' "$image_ref" 2>/dev/null)" || return 1
    [[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
    printf '%s\n' "$image_id"
}

verify_prepared_images_before_mutation() {
    [ "$DEPLOY_BRANCH" = "$RELEASE_APPROVAL_BRANCH" ] || return 0
    [ "$RESUME_FORWARD" = false ] || return 0
    [ -n "$DEPLOY_IMAGE_MANIFEST_PATH" ] && [ -f "$DEPLOY_IMAGE_MANIFEST_PATH" ] && [ ! -L "$DEPLOY_IMAGE_MANIFEST_PATH" ] || {
        echo "READY_FOR_APPROVAL_NOT_DEPLOYED: prepared image manifest is missing or unsafe." >&2
        return 1
    }
    local current_manifest_hash
    current_manifest_hash="$(sha256_file "$DEPLOY_IMAGE_MANIFEST_PATH")" || return 1
    [ -n "$APPROVED_IMAGE_MANIFEST_SHA256" ] && [ "$current_manifest_hash" = "$APPROVED_IMAGE_MANIFEST_SHA256" ] || {
        echo "READY_FOR_APPROVAL_NOT_DEPLOYED: approved image manifest changed between preflight and prepared-image verification." >&2
        return 1
    }
    local approved_backend approved_worker approved_frontend
    approved_backend="$(jq -er '.images.backend' "$DEPLOY_IMAGE_MANIFEST_PATH")" || return 1
    approved_worker="$(jq -er '.images.worker' "$DEPLOY_IMAGE_MANIFEST_PATH")" || return 1
    approved_frontend="$(jq -er '.images.frontend' "$DEPLOY_IMAGE_MANIFEST_PATH")" || return 1
    PREPARED_BACKEND_IMAGE_ID="$(prepared_service_image_id backend)" || {
        echo "READY_FOR_APPROVAL_NOT_DEPLOYED: prepared backend image is missing or unreadable." >&2
        return 1
    }
    PREPARED_WORKER_IMAGE_ID="$(prepared_service_image_id worker)" || {
        echo "READY_FOR_APPROVAL_NOT_DEPLOYED: prepared worker image is missing or unreadable." >&2
        return 1
    }
    PREPARED_FRONTEND_IMAGE_ID="$(prepared_service_image_id frontend)" || {
        echo "READY_FOR_APPROVAL_NOT_DEPLOYED: prepared frontend image is missing or unreadable." >&2
        return 1
    }
    [ "$PREPARED_BACKEND_IMAGE_ID" = "$approved_backend" ] &&
        [ "$PREPARED_WORKER_IMAGE_ID" = "$approved_worker" ] &&
        [ "$PREPARED_FRONTEND_IMAGE_ID" = "$approved_frontend" ] || {
        echo "READY_FOR_APPROVAL_NOT_DEPLOYED: prepared image digest does not match the approved immutable manifest." >&2
        return 1
    }
    verify_frontend_image_release_identity "$PREPARED_FRONTEND_IMAGE_ID" || return 1
    USE_PREPARED_IMAGES=true
}

write_recovery_manifest() {
    local approval_context='null' migration_manifest
    migration_manifest="$(quiescence_migration_source_manifest)" || return 1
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
    if [ -f "$APPROVAL_RECEIPT_PATH" ] && [ ! -L "$APPROVAL_RECEIPT_PATH" ]; then
        APPROVAL_RECEIPT_SHA256="$(sha256_file "$APPROVAL_RECEIPT_PATH")"
        approval_context="$(jq -cS \
            --arg receiptSha256 "$APPROVAL_RECEIPT_SHA256" \
            '{
              receiptPath: .receiptPath,
              receiptSha256: $receiptSha256,
              approvalPath: .approvalPath,
              approvalSha256: .approvalSha256,
              evidencePath: .evidencePath,
              evidenceSha256: .evidenceSha256,
              sourceSha: .sourceSha,
              imageManifestPath: .imageManifestPath,
              imageManifestSha256: .imageManifestSha256
            }' "$APPROVAL_RECEIPT_PATH")" || return 1
    fi
    if ! jq -n \
        --arg expectedSha "$EXPECTED_SHA" \
        --arg runningReleaseSha "$RUNNING_RELEASE_SHA" \
        --argjson migrations "$migration_manifest" \
        --arg environmentSha256 "$ENV_PREFLIGHT_SHA256" \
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
        --argjson approval "$approval_context" \
        '{
          version: 1,
          expectedSha: $expectedSha,
          runningReleaseSha: $runningReleaseSha,
          migrations: $migrations,
          environmentSha256: $environmentSha256,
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
        } | if $approval == null then . else . + {approval: $approval} end' > "$RECOVERY_MANIFEST_STAGING"; then
        return 1
    fi
    # Persist the receipt bytes and directory entry before crossing the schema boundary.
    sync -f "$RECOVERY_MANIFEST_STAGING" || return 1
    mv -f -- "$RECOVERY_MANIFEST_STAGING" "$RECOVERY_MANIFEST"
    RECOVERY_MANIFEST_STAGING=""
    chmod 600 "$RECOVERY_MANIFEST" || return 1
    sync -f "$STATE_DIR"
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

run_monitor_bounded() {
    local timeout_seconds="${1:-$DEPLOY_MONITOR_TIMEOUT_SECONDS}"
    bash "${SCRIPT_DIR}/lib/run-bounded-command.sh" \
        "$timeout_seconds" "${SCRIPT_DIR}/monitor.sh"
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
    local check_release_identity="${5:-true}"
    local expected_release_sha="${6:-}"
    local expected_backend_image_id="${7:-}"
    local expected_worker_image_id="${8:-}"
    local expected_frontend_image_id="${9:-}"
    local attempt now_epoch remaining_seconds monitor_timeout_seconds
    local health_deadline_epoch

    health_deadline_epoch=$(($(date -u +%s) + DEPLOY_HEALTH_TOTAL_TIMEOUT_SECONDS))

    for attempt in $(seq 1 "$attempts"); do
        now_epoch=$(date -u +%s)
        remaining_seconds=$((health_deadline_epoch - now_epoch))
        if [ "$remaining_seconds" -le 0 ]; then
            echo "   ${label} health deadline exhausted."
            return 1
        fi
        monitor_timeout_seconds="$DEPLOY_MONITOR_TIMEOUT_SECONDS"
        if [ "$remaining_seconds" -lt "$monitor_timeout_seconds" ]; then
            monitor_timeout_seconds="$remaining_seconds"
        fi
        if CHECK_SERVICE_WORKER="$check_service_worker" \
            CHECK_LANDING="$check_landing" \
            CHECK_RELEASE_IDENTITY="$check_release_identity" \
            MONITOR_EXPECTED_RELEASE_SHA="$expected_release_sha" \
            MONITOR_EXPECTED_BACKEND_IMAGE_ID="$expected_backend_image_id" \
            MONITOR_EXPECTED_WORKER_IMAGE_ID="$expected_worker_image_id" \
            MONITOR_EXPECTED_FRONTEND_IMAGE_ID="$expected_frontend_image_id" \
            run_monitor_bounded "$monitor_timeout_seconds"; then
            return 0
        fi
        echo "   ${label} not healthy yet (${attempt}/${attempts})..."
        now_epoch=$(date -u +%s)
        remaining_seconds=$((health_deadline_epoch - now_epoch))
        [ "$remaining_seconds" -gt 0 ] || return 1
        if [ "$remaining_seconds" -lt 5 ]; then
            sleep "$remaining_seconds"
        else
            sleep 5
        fi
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
    local desired_backup_cron="15 */6 * * * ${SCRIPT_DIR}/backup.sh >> ${PROJECT_DIR}/logs/backup.log 2>&1"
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
                    if ! systemctl is-enabled --quiet "$timer" \
                        || ! systemctl is-active --quiet "$timer"; then
                        echo "❌ Systemd schedule owner is incomplete or inactive: ${timer}"
                        return 1
                    fi
                done
            fi
            updated_crontab="$(awk '
                /\/(neryth[^[:space:]]*|ship_maint)\/scripts\/(backup|monitor|wal-archive|pitr-local-rotate|pitr-base-backup)\.sh([[:space:]]|$)/ { next }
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
                for timer in "${systemd_timers[@]}"; do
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
        echo "   ✅ Backup: every 6 hours at minute 15"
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

load_and_validate_recovery_manifest() {
    local mode
    local owner migration_manifest

    [ -f "$RECOVERY_MANIFEST" ] && [ ! -L "$RECOVERY_MANIFEST" ] || return 1
    mode="$(stat -c '%a' "$RECOVERY_MANIFEST" 2>/dev/null || stat -f '%Lp' "$RECOVERY_MANIFEST")" || return 1
    owner="$(stat -c '%u' "$RECOVERY_MANIFEST" 2>/dev/null || stat -f '%u' "$RECOVERY_MANIFEST")" || return 1
    [ "$mode" = 600 ] && [ "$owner" = "$(id -u)" ] || return 1
    [ "$(stat -c '%h' "$RECOVERY_MANIFEST" 2>/dev/null || stat -f '%l' "$RECOVERY_MANIFEST")" = 1 ] || return 1
    migration_manifest="$(quiescence_migration_source_manifest)" || return 1

    jq -e --argjson sourceMigrations "$migration_manifest" --arg environmentSha256 "$ENV_PREFLIGHT_SHA256" '
      type == "object" and
      (keys - ["approval", "environmentSha256"] == ["expectedSha", "migrations", "new", "old", "runningReleaseSha", "version"]) and
      .version == 1 and
      (.expectedSha | type == "string") and
      (.runningReleaseSha | type == "string") and
      (.migrations | type == "array") and
      (if (.migrations | length) == 2 then .migrations == $sourceMigrations[0:2]
       else (.migrations == $sourceMigrations and .environmentSha256 == $environmentSha256) end) and
      (if has("environmentSha256") then
        (.environmentSha256 | type == "string" and test("^[0-9a-f]{64}$")) and .environmentSha256 == $environmentSha256
       else true end) and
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
      )) and
      (if has("approval") then
        (.approval | type == "object" and
          keys == ["approvalPath", "approvalSha256", "evidencePath", "evidenceSha256", "imageManifestPath", "imageManifestSha256", "receiptPath", "receiptSha256", "sourceSha"] and
          (.approvalPath | type == "string" and startswith("/")) and
          (.evidencePath | type == "string" and startswith("/")) and
          (.imageManifestPath | type == "string" and startswith("/")) and
          (.receiptPath | type == "string" and startswith("/")) and
          (.approvalSha256 | type == "string" and test("^[0-9a-f]{64}$")) and
          (.evidenceSha256 | type == "string" and test("^[0-9a-f]{64}$")) and
          (.imageManifestSha256 | type == "string" and test("^[0-9a-f]{64}$")) and
          (.receiptSha256 | type == "string" and test("^[0-9a-f]{64}$")) and
          (.sourceSha | type == "string" and test("^[0-9a-f]{40}$")))
      else true end)
    ' "$RECOVERY_MANIFEST" >/dev/null || return 1

    [ "$(jq -r '.expectedSha' "$RECOVERY_MANIFEST")" = "$EXPECTED_SHA" ] || return 1
    MANIFEST_RUNNING_RELEASE_SHA="$(jq -r '.runningReleaseSha' "$RECOVERY_MANIFEST")"
    [[ "$MANIFEST_RUNNING_RELEASE_SHA" =~ ^[0-9a-f]{40}$ ]] || return 1
    [ "$(jq -r '.migrations[0].name' "$RECOVERY_MANIFEST")" = "$EMAIL_MIGRATION_ONE" ] || return 1
    [ "$(jq -r '.migrations[0].checksum' "$RECOVERY_MANIFEST")" = "$EMAIL_MIGRATION_ONE_CHECKSUM" ] || return 1
    [ "$(jq -r '.migrations[1].name' "$RECOVERY_MANIFEST")" = "$EMAIL_MIGRATION_TWO" ] || return 1
    [ "$(jq -r '.migrations[1].checksum' "$RECOVERY_MANIFEST")" = "$EMAIL_MIGRATION_TWO_CHECKSUM" ] || return 1

    if jq -e 'has("approval")' "$RECOVERY_MANIFEST" >/dev/null; then
        validate_recovery_approval_context || return 1
    fi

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
    if ! verify_recorded_writer_absent_or_stopped "$OLD_BACKEND_CONTAINER_ID" "$BACKEND_IMAGE_ID" "$OLD_BACKEND_CONFIG_HASH" \
        || ! verify_recorded_writer_absent_or_stopped "$OLD_WORKER_CONTAINER_ID" "$WORKER_IMAGE_ID" "$OLD_WORKER_CONFIG_HASH" \
        || ! require_no_running_writers; then
        echo "❌ Application writers are running or a surviving old writer tuple changed."
        return 1
    fi
    if ! verify_container_tuple "$OLD_FRONTEND_CONTAINER_ID" "$FRONTEND_IMAGE_ID" "$OLD_FRONTEND_CONFIG_HASH" true; then
        [ "$(current_service_image frontend 2>/dev/null || true)" = "$NEW_FRONTEND_IMAGE_ID" ] || {
            echo "❌ Frontend is neither the recorded old tuple nor the recorded new image."
            return 1
        }
    fi
    if ! verify_image_ref_id "$NEW_BACKEND_IMAGE_ID" "$NEW_BACKEND_IMAGE_ID" \
        || ! verify_image_ref_id "$NEW_WORKER_IMAGE_ID" "$NEW_WORKER_IMAGE_ID" \
        || ! verify_image_ref_id "$NEW_FRONTEND_IMAGE_ID" "$NEW_FRONTEND_IMAGE_ID"; then
            echo "❌ One or more recorded forward image IDs are unavailable."
            return 1
    fi
    classify_email_migrations && classify_manual_approval_migration && classify_mobile_migrations || {
        echo "❌ Could not prove exact migration history for forward recovery."
        return 1
    }
    if [ "$EMAIL_MIGRATION_ONE_STATE" != applied ] || [ "$EMAIL_MIGRATION_TWO_STATE" != applied ] ||
       [ "$MANUAL_APPROVAL_MIGRATION_STATE" != applied ] || [ "$MOBILE_MIGRATION_STATE" != applied ]; then
        echo "❌ Forward recovery requires every quiescence migration terminal-successful."
        return 1
    fi

    prepare_recovery_compose_override || {
        echo "❌ Could not prepare owner-only exact-image recovery override."
        return 1
    }
    MAINTENANCE_MODE=true
    MIGRATION_STARTED=true
    APP_REPLACEMENT_ATTEMPTED=true
    NEW_SHA="$EXPECTED_SHA"
    # Re-attest current environment and volume authority after all history/image checks.
    verify_deploy_environment_and_storage || return 1
    # Final no-writer proof immediately before starting the exact forward images.
    require_zero_app_sessions || return 1
    docker compose -f "$COMPOSE_FILE" -f "$RECOVERY_COMPOSE_OVERRIDE" \
        up -d --no-build --no-deps backend worker frontend
    if ! wait_for_health "Forward recovery" 12 true true true \
        "$EXPECTED_SHA" "$NEW_BACKEND_IMAGE_ID" "$NEW_WORKER_IMAGE_ID" "$NEW_FRONTEND_IMAGE_ID"; then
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
    if ! run_monitor_bounded; then
        echo "❌ Forward-recovery marker is committed, but the post-commit production monitor failed."
        false
    fi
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
            if ! restore_release_compose_file "$PROJECT_DIR" "$RUNNING_RELEASE_SHA" "$COMPOSE_FILE"; then
                echo "❌ CRITICAL: the running release's Compose file could not be restored for rollback."
            elif ! prepare_rollback_compose_override; then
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
                elif wait_for_health "Rollback" 12 false false false; then
                    echo "✅ Application image rollback is healthy."
                else
                    echo "❌ Rollback containers started but did not pass health checks."
                fi
            else
                echo "❌ Automatic application image rollback failed."
            fi
            cleanup_rollback_compose_override
            if ! git -C "$PROJECT_DIR" diff --quiet -- "$COMPOSE_FILE"; then
                echo "⚠️  The checkout's Compose file now matches running release ${RUNNING_RELEASE_SHA}, so monitoring keeps parsing it."
                echo "   The next deploy refuses this dirty tree until: git -C ${PROJECT_DIR} checkout -- docker-compose.prod.yml"
            fi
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

# Parse the environment contract in a subshell before invoking Git, Docker, or
# any deploy helper. Hostile data must fail before those control-plane calls.
# The digest closes validation/load drift while keeping application values out
# of the approval process.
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
( load_env_file_safely .env ) || exit 1
ENV_PREFLIGHT_SHA256="$(sha256_file .env)"
[[ "$ENV_PREFLIGHT_SHA256" =~ ^[0-9a-f]{64}$ ]] || {
    echo "❌ .env preflight digest is unavailable."
    exit 1
}

# Approval is an action-time trust boundary. Resolve the effective branch for
# every mode (including an empty-host bootstrap with no --branch) before any
# lock, state, application-env import, backup, fetch, image, or migration operation.
if [ ! -d ".git" ]; then
    echo "❌ ${PROJECT_DIR} is not a Git repository."
    exit 1
fi
CURRENT_BRANCH="$(git branch --show-current)"
if [ -z "$CURRENT_BRANCH" ]; then
    echo "❌ Refusing to deploy from a detached HEAD."
    exit 1
fi
EXPECTED_SHA="$(printf '%s' "$EXPECTED_SHA" | tr '[:upper:]' '[:lower:]')"
if [[ ! "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]]; then
    echo "❌ A full 40-character --expected-sha is required."
    exit 2
fi
# Bind backend runtime telemetry and the frontend build to the same immutable
# commit identity accepted by the deploy gate. The application rejects this
# value if Sentry is enabled and it is absent or malformed.
export NERYTH_RELEASE_SHA="$EXPECTED_SHA"
if [ "$RESUME_FORWARD" = true ]; then
    if [ "$NORMAL_DEPLOY_OPTION_USED" = true ] || [ -n "$DEPLOY_BRANCH" ]; then
        echo "❌ --resume-forward accepts only --expected-sha; normal deploy options are forbidden."
        exit 2
    fi
    if [ "$CURRENT_BRANCH" = "$RELEASE_APPROVAL_BRANCH" ]; then
        verify_resume_approval_before_mutation || exit 1
    fi
else
    if [ -z "$DEPLOY_BRANCH" ]; then
        DEPLOY_BRANCH="$CURRENT_BRANCH"
    fi
    if ! git check-ref-format --branch "$DEPLOY_BRANCH" >/dev/null 2>&1; then
        echo "❌ Invalid deploy branch: ${DEPLOY_BRANCH}"
        exit 2
    fi
    if [ "$CURRENT_BRANCH" != "$DEPLOY_BRANCH" ]; then
        echo "❌ Checked-out branch '${CURRENT_BRANCH}' does not match requested branch '${DEPLOY_BRANCH}'."
        exit 1
    fi
    if [ "$DEPLOY_BRANCH" = "$RELEASE_APPROVAL_BRANCH" ]; then
        echo "🔐 Verifying external release approval, tracked evidence, and image manifest before deployment state mutation..."
        verify_release_approval_before_mutation || exit 1
    fi
fi

if [ "$(sha256_file .env)" != "$ENV_PREFLIGHT_SHA256" ]; then
    echo "❌ .env changed after preflight; refusing a time-of-check/time-of-use drift."
    exit 1
fi
load_env_file_safely .env || exit 1
POSTGRES_DATA_VOLUME="${POSTGRES_DATA_VOLUME:-${COMPOSE_PROJECT_NAME}_pgdata}"
POSTGRES_WAL_ARCHIVE_VOLUME="${POSTGRES_WAL_ARCHIVE_VOLUME:-${COMPOSE_PROJECT_NAME}_postgres_wal_archive}"
export POSTGRES_DATA_VOLUME POSTGRES_WAL_ARCHIVE_VOLUME
verify_local_storage_migration_receipt || exit 1
validate_postgres_wal_archive_compose_contract || exit 1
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

if [ "$DEPLOY_BRANCH" = "$RELEASE_APPROVAL_BRANCH" ] && [ "$RESUME_FORWARD" = false ]; then
    verify_prepared_images_before_mutation || exit 1
fi

if ! command -v flock >/dev/null 2>&1; then
    echo "❌ flock is required for concurrency-safe production deployments."
    exit 1
fi
exec 9>"/tmp/neryth-deploy.lock"
if ! flock -n 9; then
    echo "❌ Another Neryth deployment is already running."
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
    RUNNING_RELEASE_SHA="$(read_deployed_marker false)" || {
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
fi
if [ "$BOOTSTRAP_EMPTY_HOST" = false ]; then
    validate_postgres_wal_archive_runtime || {
        echo "❌ Existing production database does not satisfy the PG16 WAL archive prerequisite; refusing every mutation."
        exit 1
    }
fi

# A durable expected marker is the commit point. If a signal or unlink failure
# left the matching recovery manifest behind, either command mode may finish
# that one idempotent cleanup without rebuilding, migrating, or restarting.
if [ "$BOOTSTRAP_EMPTY_HOST" = false ] && [ "$RUNNING_RELEASE_SHA" = "$EXPECTED_SHA" ]; then
    [ "$OLD_SHA" = "$EXPECTED_SHA" ] || {
        echo "❌ Deployed marker matches expected SHA but the checkout does not."
        exit 1
    }
    load_quiescence_migration_checksums || {
        echo "❌ Could not establish immutable local migration checksums."
        exit 1
    }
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
    [ "$REAPPLY_ENV" = true ] || exit 0

    # Env-only re-apply (2026-11-07): same release, same images, new runtime
    # .env. Compose recreates only services whose config hash changed. There is
    # no automatic rollback because the previous .env no longer exists.
    echo "🔁 Re-applying the current .env to the committed release ${EXPECTED_SHA}..."
    if [ "$SKIP_BACKUP" = false ]; then
        echo "📦 Creating pre-apply backup..."
        BACKUP_KIND=predeploy BACKUP_SOURCE_RELEASE_SHA="$RUNNING_RELEASE_SHA" "${SCRIPT_DIR}/backup.sh"
        if [ "${BACKUP_OFFSITE_MODE:-}" = owner-mac-pull ]; then
            await_owner_mac_predeploy_acknowledgement
        fi
    else
        verify_recent_skipped_predeploy_backup || exit 1
    fi
    verify_deploy_environment_and_storage || exit 1
    docker compose -f "$COMPOSE_FILE" up -d --no-build --no-deps backend worker frontend
    if ! wait_for_health "Env re-apply" 12 true true true \
        "$EXPECTED_SHA" "$NEW_BACKEND_IMAGE_ID" "$NEW_WORKER_IMAGE_ID" "$NEW_FRONTEND_IMAGE_ID" || \
       ! verify_new_runtime_images; then
        echo "❌ Env re-apply is unhealthy; fix .env and rerun --reapply-env (images and DB were not changed)."
        exit 1
    fi
    trap - ERR INT TERM HUP
    echo "✅ Current .env re-applied at ${EXPECTED_SHA}; public health checks passed."
    exit 0
fi
if [ "$REAPPLY_ENV" = true ]; then
    echo "❌ --reapply-env requires the deployed marker to equal --expected-sha (${RUNNING_RELEASE_SHA} is deployed)."
    exit 2
fi

if [ "$RESUME_FORWARD" = true ]; then
    if [ "$OLD_SHA" != "$EXPECTED_SHA" ]; then
        echo "❌ Forward recovery requires the clean checkout at the exact expected SHA."
        exit 1
    fi
    load_quiescence_migration_checksums || {
        echo "❌ Could not establish immutable local migration checksums."
        exit 1
    }
    resume_forward_deployment
    exit 0
fi

if [ -e "$RECOVERY_MANIFEST" ] || [ -L "$RECOVERY_MANIFEST" ]; then
    echo "❌ A forward-recovery manifest exists; normal deploy is forbidden."
    echo "   Use --resume-forward with its exact expected SHA after proving migration state."
    exit 1
fi

if [ "$DEPLOY_BRANCH" = "$RELEASE_APPROVAL_BRANCH" ] && [ "$RESUME_FORWARD" = false ]; then
    write_approval_receipt || exit 1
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
    BACKUP_KIND=predeploy BACKUP_SOURCE_RELEASE_SHA="$RUNNING_RELEASE_SHA" "${SCRIPT_DIR}/backup.sh"
    if [ "${BACKUP_OFFSITE_MODE:-}" = owner-mac-pull ]; then
        await_owner_mac_predeploy_acknowledgement
    fi
else
    verify_recent_skipped_predeploy_backup || exit 1
    echo "ℹ️  Pre-deploy backup skipped only after explicit, fresh off-site evidence."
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

load_quiescence_migration_checksums || {
    echo "❌ Could not establish immutable local migration checksums."
    false
}

# Reconcile operational schedules before touching application images. A cron
# failure must never happen after a successful app rollout and trigger rollback.
if [ "$BOOTSTRAP_EMPTY_HOST" = false ]; then
    reconcile_cron
fi

# Preserve exact old container IDs, image IDs, Config.Image references, and
# Compose config hashes before BuildKit replaces any mutable tag.
if [ "$BOOTSTRAP_EMPTY_HOST" = false ]; then
    BACKEND_SNAPSHOT="$(snapshot_service_tuple backend || true)"
    WORKER_SNAPSHOT="$(snapshot_service_tuple worker || true)"
    FRONTEND_SNAPSHOT="$(snapshot_service_tuple frontend || true)"
    IFS='|' read -r OLD_BACKEND_CONTAINER_ID BACKEND_IMAGE_ID OLD_BACKEND_CONFIG_HASH BACKEND_RUNNING BACKEND_IMAGE_REF <<<"$BACKEND_SNAPSHOT"
    IFS='|' read -r OLD_WORKER_CONTAINER_ID WORKER_IMAGE_ID OLD_WORKER_CONFIG_HASH WORKER_RUNNING WORKER_IMAGE_REF <<<"$WORKER_SNAPSHOT"
    IFS='|' read -r OLD_FRONTEND_CONTAINER_ID FRONTEND_IMAGE_ID OLD_FRONTEND_CONFIG_HASH FRONTEND_RUNNING FRONTEND_IMAGE_REF <<<"$FRONTEND_SNAPSHOT"

    if [ -z "$OLD_BACKEND_CONTAINER_ID" ] || [ -z "$BACKEND_IMAGE_ID" ] || [ -z "$OLD_BACKEND_CONFIG_HASH" ] || [ -z "$BACKEND_IMAGE_REF" ] || [ "$BACKEND_RUNNING" != true ] || \
       [ -z "$OLD_WORKER_CONTAINER_ID" ] || [ -z "$WORKER_IMAGE_ID" ] || [ -z "$OLD_WORKER_CONFIG_HASH" ] || [ -z "$WORKER_IMAGE_REF" ] || [[ ! "$WORKER_RUNNING" =~ ^(true|false)$ ]] || \
       [ -z "$OLD_FRONTEND_CONTAINER_ID" ] || [ -z "$FRONTEND_IMAGE_ID" ] || [ -z "$OLD_FRONTEND_CONFIG_HASH" ] || [ -z "$FRONTEND_IMAGE_REF" ] || [ "$FRONTEND_RUNNING" != true ]; then
        echo "❌ Could not snapshot every exact running application identity tuple."
        false
    fi
    ROLLBACK_TAG_SHA="${RUNNING_RELEASE_SHA:0:12}"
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

# Build or consume images. Protected releases must consume the exact local
# image set that was hashed in the approval manifest; rebuilding after human
# approval would make the approved digest non-reproducible.
echo "🔨 Preparing Docker images..."
if [ "$USE_PREPARED_IMAGES" = true ]; then
    echo "📦 Consuming the already-approved immutable image set; no rebuild is permitted."
    NEW_BACKEND_IMAGE_ID="$PREPARED_BACKEND_IMAGE_ID"
    NEW_WORKER_IMAGE_ID="$PREPARED_WORKER_IMAGE_ID"
    NEW_FRONTEND_IMAGE_ID="$PREPARED_FRONTEND_IMAGE_ID"
else
    docker compose -f "$COMPOSE_FILE" build --no-cache
    NEW_BACKEND_IMAGE_ID="$(built_service_image_id backend)"
    NEW_WORKER_IMAGE_ID="$(built_service_image_id worker)"
    NEW_FRONTEND_IMAGE_ID="$(built_service_image_id frontend)"
fi
if [ -z "$NEW_BACKEND_IMAGE_ID" ] || [ -z "$NEW_WORKER_IMAGE_ID" ] || [ -z "$NEW_FRONTEND_IMAGE_ID" ]; then
    echo "❌ Could not snapshot exact newly built application image IDs."
    false
fi
verify_built_images_match_approved_manifest || false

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
validate_postgres_wal_archive_runtime || false

if [ "$BOOTSTRAP_EMPTY_HOST" = true ]; then
    echo "🔐 Provisioning least-privilege application database roles..."
    provision_app_database_roles || false
    echo "🗄️  Applying all migrations to the proved-empty database..."
    verify_deploy_environment_and_storage || false
    MIGRATION_STARTED=true
    DIRECT_URL="$MIGRATION_DATABASE_URL" docker compose -f "$COMPOSE_FILE" run --rm --no-deps \
        -e DIRECT_URL \
        backend npx prisma migrate deploy
else
  # Classify all exact quiescence migrations from owner-visible Prisma history. Human prose
  # from `prisma migrate status` is intentionally never parsed.
  if ! classify_email_migrations || ! classify_manual_approval_migration || ! classify_mobile_migrations; then
    echo "❌ Quiescence migration history is malformed or could not be classified."
    false
  fi
  if [ "$EMAIL_MIGRATION_ONE_STATE" = invalid ] || [ "$EMAIL_MIGRATION_TWO_STATE" = invalid ] ||
     [ "$MANUAL_APPROVAL_MIGRATION_STATE" = invalid ] || [ "$MOBILE_MIGRATION_STATE" = invalid ]; then
    echo "❌ Quiescence migration history is unresolved, duplicated, out of order, or checksum-invalid."
    false
  fi
  if [ "$EMAIL_MIGRATION_ONE_STATE" = pending ] && [ "$EMAIL_MIGRATION_TWO_STATE" = applied ]; then
    echo "❌ Hardening cannot be applied while its prerequisite migration is pending."
    false
  fi

  if [ "$EMAIL_MIGRATION_ONE_STATE" = pending ] || [ "$EMAIL_MIGRATION_TWO_STATE" = pending ] ||
     [ "$MANUAL_APPROVAL_MIGRATION_STATE" = pending ] || [ "$MOBILE_MIGRATION_STATE" = pending ]; then
    MAINTENANCE_MODE=true
    APP_REPLACEMENT_ATTEMPTED=true
    OLD_WRITERS_STOPPED=true
    echo "⏸️  Stopping exact old backend and worker containers for migration quiescence..."
    docker stop "$OLD_BACKEND_CONTAINER_ID" "$OLD_WORKER_CONTAINER_ID" >/dev/null

    # Fixed production safety boundary: never make this duration caller-controlled.
    sleep 120

    if ! verify_old_writer_tuple false false; then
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

    verify_deploy_environment_and_storage || false
    write_recovery_manifest || {
        echo "❌ Could not atomically persist owner-only forward-recovery state."
        false
    }

    echo "🗄️  Running database migrations across the fail-forward boundary..."
    verify_deploy_environment_and_storage || false
    # TOCTOU gate: nothing may run between this second app-role session proof
    # and the explicit migration-started boundary.
    require_zero_app_sessions || false
    MIGRATION_STARTED=true
    DIRECT_URL="$MIGRATION_DATABASE_URL" docker compose -f "$COMPOSE_FILE" run --rm --no-deps \
        -e DIRECT_URL \
        backend npx prisma migrate deploy
  else
    # All incompatible migrations are terminal-successful: preserve the established
    # zero-downtime migration/app replacement path and normal image rollback.
    echo "🗄️  Running database migrations..."
    verify_deploy_environment_and_storage || false
    DIRECT_URL="$MIGRATION_DATABASE_URL" docker compose -f "$COMPOSE_FILE" run --rm --no-deps \
        -e DIRECT_URL \
        backend npx prisma migrate deploy
  fi
fi

# Migrations execute with the owner credential and may create tables,
# sequences, or functions after the application role was first provisioned.
# Reapply the least-privilege grants on every deployment, not only an empty-host
# bootstrap, before any new backend or worker process can observe the schema.
echo "🔐 Reapplying application database grants after migrations..."
provision_app_database_roles || false

# Recreate only services whose image or configuration changed. This avoids a
# full-stack outage and preserves healthy database/Redis containers.
echo "🚀 Starting application services..."
verify_deploy_environment_and_storage || false
APP_REPLACEMENT_ATTEMPTED=true
docker compose -f "$COMPOSE_FILE" up -d --remove-orphans

# Remove known fixed worker URLs from the edge before the first health probe.
# This also covers URLs accidentally requested before their release existed.
if [ "$BOOTSTRAP_EMPTY_HOST" = false ]; then
    purge_cloudflare_service_worker_cache
fi

# Health check — never mask a failed deployment.
echo "🔍 Running health check..."
if [ "$BOOTSTRAP_EMPTY_HOST" = true ]; then
    if ! wait_for_local_application_health; then
        echo "❌ Fresh application did not become locally healthy within 60 seconds."
        false
    fi
else
    if ! wait_for_health "Application" 12 true true true \
        "$NEW_SHA" "$NEW_BACKEND_IMAGE_ID" "$NEW_WORKER_IMAGE_ID" "$NEW_FRONTEND_IMAGE_ID"; then
        echo "❌ Application did not become healthy within 60 seconds."
        false
    fi
fi
verify_new_runtime_images || {
    echo "❌ Running application containers do not match the immutable built image IDs."
    false
}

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
write_deployed_marker "$NEW_SHA"
DEPLOY_COMMITTED=true
finalize_release_image_manifest
if [ "$BOOTSTRAP_EMPTY_HOST" = false ]; then
    if ! run_monitor_bounded; then
        echo "❌ Release marker is committed, but the post-commit production monitor failed."
        false
    fi
fi
if [ "$MAINTENANCE_MODE" = true ]; then
    remove_recovery_manifest || {
        echo "❌ Committed marker is durable but recovery-manifest cleanup is incomplete; rerun the exact command."
        false
    }
fi
trap - ERR INT TERM HUP

echo ""
echo "✅ Deployment complete!"
if [ "$BOOTSTRAP_EMPTY_HOST" = true ]; then
    echo "   🧭 Local commissioning health passed; public edge cutover is still pending."
else
    echo "   🌐 Public health checks passed."
fi
echo "   🌿 ${DEPLOY_BRANCH} @ ${NEW_SHA}"
echo "   ↩️  Previous release: ${RUNNING_RELEASE_SHA}"
echo "   📊 Logs: docker compose -f docker-compose.prod.yml logs -f"
echo ""
