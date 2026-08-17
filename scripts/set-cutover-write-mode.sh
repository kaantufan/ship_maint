#!/usr/bin/env bash
# Atomically switch the production write gate for one already-deployed exact SHA.

set -Eeuo pipefail
umask 077

for ambient_docker_variable in \
    COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES COMPOSE_PATH_SEPARATOR \
    DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY; do
    if [ "${!ambient_docker_variable+x}" = x ]; then
        printf 'ERROR: refusing inherited Docker/Compose routing variable: %s\n' "$ambient_docker_variable" >&2
        exit 1
    fi
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
COMPOSE_FILE="$PROJECT_DIR/docker-compose.prod.yml"
COMPOSE_PROJECT_NAME="$(basename "$PROJECT_DIR" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9_-]//g')"
[[ "$COMPOSE_PROJECT_NAME" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || {
    printf 'ERROR: canonical Compose project identity is unsafe or empty\n' >&2
    exit 1
}
export COMPOSE_PROJECT_NAME
ENV_FILE="$PROJECT_DIR/.env"
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
DEPLOYED_SHA_FILE="$STATE_DIR/deployed-sha"
RELEASE_IMAGE_DIGESTS_FILE="$STATE_DIR/release-image-digests.json"
APPROVAL_REQUEST_FILE="$STATE_DIR/cutover-write-mode-approval.json"
APPROVAL_TTL_SECONDS=900
EXPECTED_SHA=""
REQUESTED_MODE=""
EXECUTION_MODE=""
APPROVAL_TOKEN=""
BACKUP_FILE=""
STAGING_FILE=""
APPROVAL_STAGING=""
CUTOVER_OVERRIDE_FILE=""
ENV_APPLIED=false
ROLLBACK_RUNNING=false
PUBLIC_EDGE_SERVICE=frontend
PUBLIC_EDGE_STOPPED=false
IRREVERSIBLE_ACTIVATION_STARTED=false

fail() { printf 'ERROR: %s\n' "$1" >&2; exit 1; }
usage() {
    printf 'Usage: %s (--dry-run|--apply) --mode blocked|enabled --expected-sha <full-40-char-sha> [--approval-token <64-hex>]\n' "$0"
}

service_image() {
    local id
    id="$(docker compose -f "$COMPOSE_FILE" ps -q "$1")"
    [ -n "$id" ] || return 1
    docker inspect --format '{{.Image}}' "$id"
}

service_cutover_mode_matches() {
    docker compose -f "$COMPOSE_FILE" exec -T "$1" node -e \
        'process.exit(process.env.CUTOVER_WRITE_MODE === process.argv[1] ? 0 : 1)' "$2"
}

service_release_sha_matches() {
    docker compose -f "$COMPOSE_FILE" exec -T "$1" node -e \
        'process.exit(process.env.NERYTH_RELEASE_SHA === process.argv[1] ? 0 : 1)' "$EXPECTED_SHA"
}

wait_for_service_health() {
    local service="$1"
    local attempt id status
    for attempt in $(seq 1 12); do
        : "$attempt"
        id="$(docker compose -f "$COMPOSE_FILE" ps -q "$service" 2>/dev/null || true)"
        status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || true)"
        if [ -n "$id" ] && [ "$status" = healthy ]; then
            if [ "$service" != backend ] || docker compose -f "$COMPOSE_FILE" exec -T backend \
                wget --quiet --tries=1 --spider http://localhost:3001/api/health/live; then
                return 0
            fi
        fi
        sleep 5
    done
    return 1
}

pinned_compose_up() {
    docker compose -f "$COMPOSE_FILE" -f "$CUTOVER_OVERRIDE_FILE" \
        up -d --no-deps --force-recreate "$@"
}

restore_public_edge() {
    if [ "$PUBLIC_EDGE_STOPPED" = true ]; then
        docker compose -f "$COMPOSE_FILE" start "$PUBLIC_EDGE_SERVICE" >/dev/null || return 1
        PUBLIC_EDGE_STOPPED=false
    fi
}

verify_runtime_identity() {
    [ "$(service_image backend)" = "$BACKEND_IMAGE_BEFORE" ] || return 1
    [ "$(service_image worker)" = "$WORKER_IMAGE_BEFORE" ] || return 1
    [ "$(service_image frontend)" = "$FRONTEND_IMAGE_BEFORE" ] || return 1
    [ "$(tr -d '[:space:]' < "$DEPLOYED_SHA_FILE")" = "$EXPECTED_SHA" ] || return 1
    [ "$(sha256sum "$RELEASE_IMAGE_DIGESTS_FILE" | awk '{print $1}')" = "$RELEASE_MANIFEST_SHA_BEFORE" ] || return 1
}

verify_pre_worker_identity() {
    [ "$(service_image backend)" = "$BACKEND_IMAGE_BEFORE" ] || return 1
    [ "$(service_image frontend)" = "$FRONTEND_IMAGE_BEFORE" ] || return 1
    [ "$(tr -d '[:space:]' < "$DEPLOYED_SHA_FILE")" = "$EXPECTED_SHA" ] || return 1
    [ "$(sha256sum "$RELEASE_IMAGE_DIGESTS_FILE" | awk '{print $1}')" = "$RELEASE_MANIFEST_SHA_BEFORE" ] || return 1
}

wait_for_local_health() {
    if wait_for_service_health backend && wait_for_service_health worker; then
            return 0
    fi
    return 1
}

rollback_env() {
    local rollback_stage
    [ "$ENV_APPLIED" = true ] || return 0
    [ "$ROLLBACK_RUNNING" = false ] || return 1
    ROLLBACK_RUNNING=true
    printf 'Write-mode validation failed; restoring the owner-only environment backup.\n' >&2
    rollback_stage="$(mktemp "$PROJECT_DIR/.env.rollback.XXXXXX")" || return 1
    install -m 600 "$BACKUP_FILE" "$rollback_stage" || return 1
    mv -- "$rollback_stage" "$ENV_FILE" || return 1
    ENV_APPLIED=false
    pinned_compose_up backend worker >/dev/null || return 1
    wait_for_local_health || return 1
    service_cutover_mode_matches backend "$CURRENT_MODE" || return 1
    service_cutover_mode_matches worker "$CURRENT_MODE" || return 1
    service_release_sha_matches backend || return 1
    service_release_sha_matches worker || return 1
    verify_runtime_identity || return 1
    restore_public_edge || return 1
    printf 'Environment and backend/worker runtime rolled back successfully.\n' >&2
}

cleanup() {
    [ -z "$STAGING_FILE" ] || rm -f -- "$STAGING_FILE"
    [ -z "$APPROVAL_STAGING" ] || rm -f -- "$APPROVAL_STAGING"
    [ -z "$CUTOVER_OVERRIDE_FILE" ] || rm -f -- "$CUTOVER_OVERRIDE_FILE"
}

on_exit() {
    local status="$1"
    set +e
    if [ "$status" -ne 0 ] && [ "$ENV_APPLIED" = true ] && [ "$IRREVERSIBLE_ACTIVATION_STARTED" = false ]; then
        if ! rollback_env; then
            printf 'CRITICAL: environment rollback could not be proven; keep writes blocked and inspect %s without deleting it.\n' "$BACKUP_FILE" >&2
        fi
    elif [ "$status" -ne 0 ] && [ "$IRREVERSIBLE_ACTIVATION_STARTED" = true ]; then
        printf 'CRITICAL: enabled activation crossed the worker-write boundary; do not roll back automatically. Keep the public edge fenced and forward-fix.\n' >&2
    elif [ "$status" -ne 0 ] && [ "$PUBLIC_EDGE_STOPPED" = true ]; then
        if ! restore_public_edge; then
            printf 'CRITICAL: public edge could not be restored after a pre-mutation failure.\n' >&2
        fi
    fi
    cleanup
}

trap 'on_exit $?' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

while [ "$#" -gt 0 ]; do
    case "$1" in
        --dry-run|--apply)
            [ -z "$EXECUTION_MODE" ] || fail 'choose exactly one of --dry-run or --apply'
            EXECUTION_MODE="${1#--}"
            shift
            ;;
        --mode)
            [ "$#" -ge 2 ] || fail '--mode requires blocked or enabled'
            [ -z "$REQUESTED_MODE" ] || fail 'duplicate --mode'
            REQUESTED_MODE="$2"
            shift 2
            ;;
        --expected-sha)
            [ "$#" -ge 2 ] || fail '--expected-sha requires a value'
            [ -z "$EXPECTED_SHA" ] || fail 'duplicate --expected-sha'
            EXPECTED_SHA="$2"
            shift 2
            ;;
        --approval-token)
            [ "$#" -ge 2 ] || fail '--approval-token requires a value'
            [ -z "$APPROVAL_TOKEN" ] || fail 'duplicate --approval-token'
            APPROVAL_TOKEN="$2"
            shift 2
            ;;
        -h|--help) usage; exit 0 ;;
        *) fail 'unknown argument' ;;
    esac
done

[ -n "$EXECUTION_MODE" ] || fail 'choose exactly one of --dry-run or --apply'
[ "$EXECUTION_MODE" = apply ] || [ -z "$APPROVAL_TOKEN" ] || fail '--approval-token is valid only with --apply'
case "$REQUESTED_MODE" in blocked|enabled) ;; *) fail '--mode must be exactly blocked or enabled' ;; esac
EXPECTED_SHA="$(printf '%s' "$EXPECTED_SHA" | tr '[:upper:]' '[:lower:]')"
[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || fail '--expected-sha must be a full 40-character SHA'
export NERYTH_RELEASE_SHA="$EXPECTED_SHA"
command -v flock >/dev/null 2>&1 || fail 'flock is required'
command -v jq >/dev/null 2>&1 || fail 'jq is required'
command -v sha256sum >/dev/null 2>&1 || fail 'sha256sum is required'
command -v openssl >/dev/null 2>&1 || fail 'openssl is required'
[ -d "$STATE_DIR" ] && [ ! -L "$STATE_DIR" ] || fail 'state directory is missing or unsafe'
[ "$(stat -c '%u' "$STATE_DIR")" = "$(id -u)" ] || fail 'state directory must be deploy-user-owned'
[ ! -L "$STATE_DIR/cutover-write-mode.lock" ] || fail 'cutover lock path must not be a symlink'
exec 9>"/tmp/neryth-deploy.lock"
flock -n 9 || fail 'a production deploy or cutover mode change is already running'
exec 8>"$STATE_DIR/cutover-write-mode.lock"
flock -n 8 || fail 'another cutover write-mode change is running'

cd "$PROJECT_DIR"
[ "$(docker compose -f "$COMPOSE_FILE" config --services | grep -Fxc "$PUBLIC_EDGE_SERVICE")" -eq 1 ] || fail 'canonical public edge service is missing from Compose'
[ -f "$ENV_FILE" ] && [ ! -L "$ENV_FILE" ] || fail '.env must be a regular non-symlink file'
[ "$(stat -c '%u' "$ENV_FILE")" = "$(id -u)" ] || fail '.env must be deploy-user-owned'
[ "$(stat -c '%a' "$ENV_FILE")" = 600 ] || fail '.env mode must be 0600'
[ -f "$DEPLOYED_SHA_FILE" ] && [ ! -L "$DEPLOYED_SHA_FILE" ] || fail 'deployed marker is missing or unsafe'
[ "$(stat -c '%u' "$DEPLOYED_SHA_FILE")" = "$(id -u)" ] || fail 'deployed marker must be deploy-user-owned'
[ "$(stat -c '%a' "$DEPLOYED_SHA_FILE")" = 600 ] || fail 'deployed marker mode must be 0600'
[ "$(tr -d '[:space:]' < "$DEPLOYED_SHA_FILE")" = "$EXPECTED_SHA" ] || fail 'deployed marker does not match --expected-sha'
[ -f "$RELEASE_IMAGE_DIGESTS_FILE" ] && [ ! -L "$RELEASE_IMAGE_DIGESTS_FILE" ] || fail 'release image manifest is missing or unsafe'
[ "$(stat -c '%u' "$RELEASE_IMAGE_DIGESTS_FILE")" = "$(id -u)" ] || fail 'release image manifest must be deploy-user-owned'
[ "$(stat -c '%a' "$RELEASE_IMAGE_DIGESTS_FILE")" = 600 ] || fail 'release image manifest mode must be 0600'
jq -e --arg sha "$EXPECTED_SHA" '
  type == "object" and
  keys == ["images", "sha", "version"] and
  .version == 1 and
  .sha == $sha and
  (.images | type == "object" and keys == ["backend", "frontend", "worker"]) and
  ([.images.backend, .images.worker, .images.frontend] |
    all(type == "string" and test("^sha256:[0-9a-f]{64}$")))
' "$RELEASE_IMAGE_DIGESTS_FILE" >/dev/null || fail 'release image manifest is malformed or does not match --expected-sha'
[ "$(git rev-parse HEAD)" = "$EXPECTED_SHA" ] || fail 'checkout does not match --expected-sha'
[ -z "$(git status --porcelain --untracked-files=no)" ] || fail 'tracked working tree is dirty'

BACKEND_IMAGE_BEFORE="$(service_image backend)" || fail 'backend container identity is unavailable'
WORKER_IMAGE_BEFORE="$(service_image worker)" || fail 'worker container identity is unavailable'
FRONTEND_IMAGE_BEFORE="$(service_image frontend)" || fail 'frontend container identity is unavailable'
[ "$BACKEND_IMAGE_BEFORE" = "$(jq -er '.images.backend' "$RELEASE_IMAGE_DIGESTS_FILE")" ] || fail 'backend runtime image does not match the release image manifest'
[ "$WORKER_IMAGE_BEFORE" = "$(jq -er '.images.worker' "$RELEASE_IMAGE_DIGESTS_FILE")" ] || fail 'worker runtime image does not match the release image manifest'
[ "$FRONTEND_IMAGE_BEFORE" = "$(jq -er '.images.frontend' "$RELEASE_IMAGE_DIGESTS_FILE")" ] || fail 'frontend runtime image does not match the release image manifest'
CUTOVER_OVERRIDE_FILE="$(mktemp "$STATE_DIR/.cutover-images.XXXXXX.yml")"
cat > "$CUTOVER_OVERRIDE_FILE" <<EOF
services:
  backend:
    image: $BACKEND_IMAGE_BEFORE
  worker:
    image: $WORKER_IMAGE_BEFORE
EOF
chmod 600 "$CUTOVER_OVERRIDE_FILE"
RELEASE_MANIFEST_SHA_BEFORE="$(sha256sum "$RELEASE_IMAGE_DIGESTS_FILE" | awk '{print $1}')"
ENV_SHA_BEFORE="$(sha256sum "$ENV_FILE" | awk '{print $1}')"

KEY_COUNT="$(grep -Ec '^CUTOVER_WRITE_MODE=' "$ENV_FILE" || true)"
[ "$KEY_COUNT" -eq 1 ] || fail '.env must contain exactly one canonical CUTOVER_WRITE_MODE entry; duplicate or missing keys are forbidden'
CURRENT_MODE="$(sed -n 's/^CUTOVER_WRITE_MODE=//p' "$ENV_FILE")"
case "$CURRENT_MODE" in blocked|enabled) ;; *) fail 'current CUTOVER_WRITE_MODE is invalid' ;; esac
service_cutover_mode_matches backend "$CURRENT_MODE" || fail 'backend runtime write mode does not match .env'
service_cutover_mode_matches worker "$CURRENT_MODE" || fail 'worker runtime write mode does not match .env'
service_release_sha_matches backend || fail 'backend runtime release SHA does not match --expected-sha'
service_release_sha_matches worker || fail 'worker runtime release SHA does not match --expected-sha'
if [ "$CURRENT_MODE" = "$REQUESTED_MODE" ]; then
    printf '%s: CUTOVER_WRITE_MODE is already %s for %s; no restart required.\n' "$EXECUTION_MODE" "$REQUESTED_MODE" "$EXPECTED_SHA"
    exit 0
fi

if [ "$EXECUTION_MODE" = dry-run ]; then
    [ ! -L "$APPROVAL_REQUEST_FILE" ] || fail 'approval request path must not be a symlink'
    APPROVAL_TOKEN="$(openssl rand -hex 32)"
    [[ "$APPROVAL_TOKEN" =~ ^[0-9a-f]{64}$ ]] || fail 'could not generate a valid approval token'
    APPROVAL_ISSUED_AT="$(date -u +%s)"
    [[ "$APPROVAL_ISSUED_AT" =~ ^[1-9][0-9]*$ ]] || fail 'could not establish approval issue time'
    APPROVAL_EXPIRES_AT="$((APPROVAL_ISSUED_AT + APPROVAL_TTL_SECONDS))"
    APPROVAL_STAGING="$(mktemp "$STATE_DIR/.cutover-write-mode-approval.XXXXXX")"
    jq -n \
        --arg token "$APPROVAL_TOKEN" \
        --arg sha "$EXPECTED_SHA" \
        --arg requestedMode "$REQUESTED_MODE" \
        --arg currentMode "$CURRENT_MODE" \
        --arg envSha256 "$ENV_SHA_BEFORE" \
        --arg releaseManifestSha256 "$RELEASE_MANIFEST_SHA_BEFORE" \
        --argjson issuedAtEpoch "$APPROVAL_ISSUED_AT" \
        --argjson expiresAtEpoch "$APPROVAL_EXPIRES_AT" \
        '{version: 1, token: $token, sha: $sha, requestedMode: $requestedMode,
          currentMode: $currentMode, envSha256: $envSha256,
          releaseManifestSha256: $releaseManifestSha256,
          issuedAtEpoch: $issuedAtEpoch, expiresAtEpoch: $expiresAtEpoch}' \
        > "$APPROVAL_STAGING"
    chmod 600 "$APPROVAL_STAGING"
    mv -- "$APPROVAL_STAGING" "$APPROVAL_REQUEST_FILE"
    printf 'DRY_RUN_OK: runtime and exact-release preflight passed; no environment or service mutation was performed.\n'
    printf 'APPROVAL_TOKEN=%s\n' "$APPROVAL_TOKEN"
    printf 'After fresh action-time owner approval, run --apply with this token within %s seconds.\n' "$APPROVAL_TTL_SECONDS"
    exit 0
fi

[[ "$APPROVAL_TOKEN" =~ ^[0-9a-f]{64}$ ]] || fail '--apply requires the 64-hex token from a fresh --dry-run'
[ -f "$APPROVAL_REQUEST_FILE" ] && [ ! -L "$APPROVAL_REQUEST_FILE" ] || fail 'fresh dry-run approval request is missing or unsafe'
[ "$(stat -c '%u' "$APPROVAL_REQUEST_FILE")" = "$(id -u)" ] || fail 'approval request must be deploy-user-owned'
[ "$(stat -c '%a' "$APPROVAL_REQUEST_FILE")" = 600 ] || fail 'approval request mode must be 0600'
APPROVAL_NOW="$(date -u +%s)"
APPROVAL_ISSUED_AT="$(jq -er '.issuedAtEpoch' "$APPROVAL_REQUEST_FILE")" || fail 'approval request issue time is invalid'
APPROVAL_EXPIRES_AT="$(jq -er '.expiresAtEpoch' "$APPROVAL_REQUEST_FILE")" || fail 'approval request expiry is invalid'
[[ "$APPROVAL_NOW" =~ ^[1-9][0-9]*$ ]] && [[ "$APPROVAL_ISSUED_AT" =~ ^[1-9][0-9]*$ ]] && \
    [[ "$APPROVAL_EXPIRES_AT" =~ ^[1-9][0-9]*$ ]] || fail 'approval request timestamps are invalid'
[ "$APPROVAL_EXPIRES_AT" -eq "$((APPROVAL_ISSUED_AT + APPROVAL_TTL_SECONDS))" ] || fail 'approval request TTL is invalid'
[ "$APPROVAL_ISSUED_AT" -le "$APPROVAL_NOW" ] && [ "$APPROVAL_NOW" -le "$APPROVAL_EXPIRES_AT" ] || fail 'approval request is stale or from the future'
jq -e \
    --arg token "$APPROVAL_TOKEN" \
    --arg sha "$EXPECTED_SHA" \
    --arg requestedMode "$REQUESTED_MODE" \
    --arg currentMode "$CURRENT_MODE" \
    --arg envSha256 "$ENV_SHA_BEFORE" \
    --arg releaseManifestSha256 "$RELEASE_MANIFEST_SHA_BEFORE" \
    'type == "object" and
     keys == ["currentMode", "envSha256", "expiresAtEpoch", "issuedAtEpoch", "releaseManifestSha256", "requestedMode", "sha", "token", "version"] and
     .version == 1 and .token == $token and .sha == $sha and
     .requestedMode == $requestedMode and .currentMode == $currentMode and
     .envSha256 == $envSha256 and .releaseManifestSha256 == $releaseManifestSha256 and
     (.issuedAtEpoch | type == "number" and floor == .) and
     (.expiresAtEpoch | type == "number" and floor == .)' \
    "$APPROVAL_REQUEST_FILE" >/dev/null || fail 'approval request does not match the exact dry-run state'
[ "$(sha256sum "$ENV_FILE" | awk '{print $1}')" = "$ENV_SHA_BEFORE" ] || fail '.env changed after the approved dry-run'
[ "$(sha256sum "$RELEASE_IMAGE_DIGESTS_FILE" | awk '{print $1}')" = "$RELEASE_MANIFEST_SHA_BEFORE" ] || fail 'release image manifest changed after the approved dry-run'
[ "$(service_image backend)" = "$BACKEND_IMAGE_BEFORE" ] || fail 'backend runtime image changed after the approved dry-run'
[ "$(service_image worker)" = "$WORKER_IMAGE_BEFORE" ] || fail 'worker runtime image changed after the approved dry-run'
[ "$(service_image frontend)" = "$FRONTEND_IMAGE_BEFORE" ] || fail 'frontend runtime image changed after the approved dry-run'
rm -f -- "$APPROVAL_REQUEST_FILE"

BACKUP_FILE="$STATE_DIR/env-before-cutover-${EXPECTED_SHA:0:12}-$(date -u +%Y%m%dT%H%M%SZ).env"
[ ! -e "$BACKUP_FILE" ] && [ ! -L "$BACKUP_FILE" ] || fail 'environment backup path already exists'
install -m 600 "$ENV_FILE" "$BACKUP_FILE"

# Fence public traffic before changing the runtime. On enabled activation the
# worker is also stopped, so every reversible postcheck completes before any
# external request or queued job can commit against the new mode.
docker compose -f "$COMPOSE_FILE" stop "$PUBLIC_EDGE_SERVICE" >/dev/null
PUBLIC_EDGE_STOPPED=true
if [ "$REQUESTED_MODE" = enabled ]; then
    docker compose -f "$COMPOSE_FILE" stop worker >/dev/null
fi

STAGING_FILE="$(mktemp "$PROJECT_DIR/.env.cutover.XXXXXX")"
awk -v mode="$REQUESTED_MODE" '
  /^CUTOVER_WRITE_MODE=/ { print "CUTOVER_WRITE_MODE=" mode; next }
  { print }
' "$ENV_FILE" > "$STAGING_FILE"
chmod 600 "$STAGING_FILE"
mv -- "$STAGING_FILE" "$ENV_FILE"
STAGING_FILE=""
ENV_APPLIED=true

pinned_compose_up backend >/dev/null
wait_for_service_health backend || fail 'backend did not become locally healthy after mode change'
service_cutover_mode_matches backend "$REQUESTED_MODE" || fail 'backend runtime write mode did not apply'
service_release_sha_matches backend || fail 'backend runtime release SHA changed during mode switch'
verify_pre_worker_identity || fail 'runtime identity changed before worker activation'

if [ "$REQUESTED_MODE" = enabled ]; then
    # Starting the enabled worker is the explicit irreversible write boundary.
    # All public traffic remains fenced until that exact pinned worker is green.
    IRREVERSIBLE_ACTIVATION_STARTED=true
fi
pinned_compose_up worker >/dev/null
wait_for_service_health worker || fail 'worker did not become locally healthy after mode change'
service_cutover_mode_matches worker "$REQUESTED_MODE" || fail 'worker runtime write mode did not apply'
service_release_sha_matches worker || fail 'worker runtime release SHA changed during mode switch'
verify_runtime_identity || fail 'runtime identity changed during cutover switch'
restore_public_edge || fail 'public edge could not be restored after validated activation'

ENV_APPLIED=false
printf 'CUTOVER_WRITE_MODE=%s is healthy at exact release %s. Backup: %s\n' "$REQUESTED_MODE" "$EXPECTED_SHA" "$BACKUP_FILE"
