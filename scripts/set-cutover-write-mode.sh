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
EVIDENCE_MAX_AGE_SECONDS=86400
EXPECTED_SHA=""
REQUESTED_MODE=""
EXECUTION_MODE=""
APPROVAL_TOKEN=""
TARGET_IP=""
TARGET_RESTORE_EVIDENCE=""
TARGET_RESTORE_SIGNATURE=""
CANDIDATE_RECEIPT=""
CANDIDATE_SIGNATURE=""
TARGET_RESTORE_EVIDENCE_SHA256=""
TARGET_RESTORE_SIGNATURE_SHA256=""
CANDIDATE_RECEIPT_SHA256=""
CANDIDATE_SIGNATURE_SHA256=""
BACKUP_FILE=""
STAGING_FILE=""
APPROVAL_STAGING=""
CUTOVER_OVERRIDE_FILE=""
ENV_APPLIED=false
ROLLBACK_RUNNING=false
CADDY_STOPPED=false
IRREVERSIBLE_ACTIVATION_STARTED=false

fail() { printf 'ERROR: %s\n' "$1" >&2; exit 1; }
usage() {
    printf 'Usage: %s (--dry-run|--apply) --mode blocked|enabled --expected-sha <full-40-char-sha> [--approval-token <64-hex>]\n' "$0"
    printf 'Enabled mode additionally requires: --target-ip <ipv4> --target-restore-evidence <absolute.json> --target-restore-signature <absolute.asc> --candidate-receipt <absolute.json> --candidate-signature <absolute.asc>\n'
}

validate_ipv4() {
    local value="$1" octet extra
    local -a octets
    IFS=. read -r -a octets <<< "$value"
    [ "${#octets[@]}" -eq 4 ] || return 1
    for octet in "${octets[@]}"; do
        [[ "$octet" =~ ^(0|[1-9][0-9]{0,2})$ ]] || return 1
        [ "$octet" -le 255 ] || return 1
    done
    IFS=. read -r _ _ _ _ extra <<< "$value"
    [ -z "${extra:-}" ]
}

require_private_artifact() {
    local artifact="$1" mode owner canonical
    [[ "$artifact" == /* ]] || fail 'Cutover evidence artifacts must use absolute paths'
    [ -f "$artifact" ] && [ ! -L "$artifact" ] && [ -s "$artifact" ] ||
        fail 'Cutover evidence artifacts must be non-empty regular non-symlink files'
    canonical="$(realpath "$artifact")" || fail 'Cutover evidence artifact path is not canonical'
    [ "$canonical" = "$artifact" ] || fail 'Cutover evidence artifact paths must not traverse symlinks or dot segments'
    mode="$(stat -c '%a' "$artifact" 2>/dev/null || stat -f '%Lp' "$artifact")" ||
        fail 'Cutover evidence artifact mode is unavailable'
    owner="$(stat -c '%u' "$artifact" 2>/dev/null || stat -f '%u' "$artifact")" ||
        fail 'Cutover evidence artifact owner is unavailable'
    [ "$owner" = "$(id -u)" ] || fail 'Cutover evidence artifacts must be deploy-user-owned'
    [ $((8#$mode & 077)) -eq 0 ] || fail 'Cutover evidence artifacts must be owner-only'
}

verify_exact_signature() {
    local signed_file="$1" signature_file="$2" expected="$3" status count actual
    status="$(gpg --batch --status-fd 1 --verify "$signature_file" "$signed_file" 2>/dev/null)" ||
        fail 'Cutover evidence signature verification failed'
    count="$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" { count += 1 } END { print count + 0 }' <<< "$status")"
    actual="$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" { print toupper($3) }' <<< "$status")"
    [ "$count" -eq 1 ] && [ "$actual" = "$expected" ] ||
        fail 'Cutover evidence signature fingerprint mismatch'
}

verify_enable_evidence() {
    local backup_fingerprint release_fingerprint now restore_epoch candidate_epoch set_id expected_restore_path release_images

    validate_ipv4 "$TARGET_IP" || fail 'Enabled cutover target IP must be an exact canonical IPv4 address'
    [ "$TARGET_RESTORE_SIGNATURE" = "${TARGET_RESTORE_EVIDENCE}.asc" ] ||
        fail 'Target restore signature must be the detached .asc sibling of its evidence'
    [ "$CANDIDATE_SIGNATURE" = "${CANDIDATE_RECEIPT}.asc" ] ||
        fail 'Candidate signature must be the detached .asc sibling of its receipt'
    for artifact in "$TARGET_RESTORE_EVIDENCE" "$TARGET_RESTORE_SIGNATURE" "$CANDIDATE_RECEIPT" "$CANDIDATE_SIGNATURE"; do
        require_private_artifact "$artifact"
    done

    backup_fingerprint="$(printf '%s' "${BACKUP_SIGNING_FINGERPRINT:-}" | tr '[:lower:]' '[:upper:]')"
    release_fingerprint="$(printf '%s' "${RELEASE_EVIDENCE_SIGNING_FINGERPRINT:-}" | tr '[:lower:]' '[:upper:]')"
    [[ "$backup_fingerprint" =~ ^([0-9A-F]{40}|[0-9A-F]{64})$ ]] ||
        fail 'BACKUP_SIGNING_FINGERPRINT must pin the full target-restore signer fingerprint'
    [[ "$release_fingerprint" =~ ^[0-9A-F]{40}$ ]] ||
        fail 'RELEASE_EVIDENCE_SIGNING_FINGERPRINT must pin the full candidate signer fingerprint'
    verify_exact_signature "$TARGET_RESTORE_EVIDENCE" "$TARGET_RESTORE_SIGNATURE" "$backup_fingerprint"
    verify_exact_signature "$CANDIDATE_RECEIPT" "$CANDIDATE_SIGNATURE" "$release_fingerprint"

    now="$(date -u +%s)"
    [[ "$now" =~ ^[1-9][0-9]*$ ]] || fail 'Could not establish cutover evidence verification time'
    restore_epoch="$(jq -er '.restored_at | fromdateiso8601' "$TARGET_RESTORE_EVIDENCE")" ||
        fail 'Target restore evidence timestamp is invalid'
    candidate_epoch="$(jq -er '.createdAt | fromdateiso8601' "$CANDIDATE_RECEIPT")" ||
        fail 'Candidate receipt timestamp is invalid'
    [ "$restore_epoch" -le "$now" ] && [ "$((now - restore_epoch))" -le "$EVIDENCE_MAX_AGE_SECONDS" ] ||
        fail 'Target restore evidence is stale or future-dated'
    [ "$candidate_epoch" -le "$now" ] && [ "$((now - candidate_epoch))" -le "$EVIDENCE_MAX_AGE_SECONDS" ] ||
        fail 'Candidate receipt is stale or future-dated'
    [ "$candidate_epoch" -ge "$restore_epoch" ] ||
        fail 'Candidate receipt must postdate the verified target restore'

    set_id="$(jq -er '.backup_set_id | select(test("^predeploy_[0-9]{8}_[0-9]{6}$"))' "$TARGET_RESTORE_EVIDENCE")" ||
        fail 'Target restore evidence backup set is invalid'
    expected_restore_path="${STATE_DIR}/server-switch-target-${set_id}.json"
    [ "$TARGET_RESTORE_EVIDENCE" = "$expected_restore_path" ] ||
        fail 'Target restore evidence must be the canonical artifact in the current state directory'
    jq -e --arg sha "$EXPECTED_SHA" '
      type == "object"
      and keys == ["application_readiness","backup_set_id","counts","existing_secret_encryption","identity_invalidation","kind","protected_media_migration","release_sha","restored_at","source_checkpoint_sha256","source_release_sha","version","write_mode"]
      and .version == 3 and .kind == "server-switch-target-restore"
      and .release_sha == $sha and .write_mode == "blocked"
      and (.source_release_sha | test("^[a-f0-9]{40}$"))
      and (.backup_set_id | test("^predeploy_[0-9]{8}_[0-9]{6}$"))
      and (.source_checkpoint_sha256 | test("^[a-f0-9]{64}$"))
      and .application_readiness == "passed" and .protected_media_migration == "passed"
      and (.counts | keys == ["admin_users","companies","documents","facilities","migration_rows","photos","users","work_orders"])
      and ([.counts[]] | all(type == "number" and . >= 0 and floor == .))
      and (.identity_invalidation | keys == ["access_tokens","admin_sessions","counts_and_epoch_hash","device_sessions","refresh_tokens"])
      and .identity_invalidation.access_tokens == "security_version_epoch_verified"
      and .identity_invalidation.refresh_tokens == "zero_active"
      and .identity_invalidation.device_sessions == "zero_active"
      and .identity_invalidation.admin_sessions == "zero_active"
      and (.identity_invalidation.counts_and_epoch_hash
        | keys == ["active_admin_sessions","active_device_sessions","active_refresh_tokens","admin_access_epochs_below_initial","identity_epoch_sha256","inactive_device_sessions","revoked_admin_sessions","revoked_refresh_tokens","total_admin_users","total_users","user_access_epochs_below_cutover"])
      and ([.identity_invalidation.counts_and_epoch_hash.active_admin_sessions,
            .identity_invalidation.counts_and_epoch_hash.active_device_sessions,
            .identity_invalidation.counts_and_epoch_hash.active_refresh_tokens,
            .identity_invalidation.counts_and_epoch_hash.admin_access_epochs_below_initial,
            .identity_invalidation.counts_and_epoch_hash.user_access_epochs_below_cutover] | all(. == 0))
      and ([.identity_invalidation.counts_and_epoch_hash.inactive_device_sessions,
            .identity_invalidation.counts_and_epoch_hash.revoked_admin_sessions,
            .identity_invalidation.counts_and_epoch_hash.revoked_refresh_tokens,
            .identity_invalidation.counts_and_epoch_hash.total_admin_users,
            .identity_invalidation.counts_and_epoch_hash.total_users]
           | all(type == "number" and . >= 0 and floor == .))
      and (.identity_invalidation.counts_and_epoch_hash.identity_epoch_sha256 | test("^[a-f0-9]{64}$"))
      and (.existing_secret_encryption
        | keys == ["externalIntegrationsEncrypted","kind","plaintextRemaining","version","webhookSubscriptionsEncrypted"])
      and .existing_secret_encryption.version == 1
      and .existing_secret_encryption.kind == "existing-secret-encryption"
      and .existing_secret_encryption.plaintextRemaining == 0
      and ([.existing_secret_encryption.externalIntegrationsEncrypted,
            .existing_secret_encryption.webhookSubscriptionsEncrypted]
           | all(type == "number" and . >= 0 and floor == .))
    ' "$TARGET_RESTORE_EVIDENCE" >/dev/null || fail 'Target restore evidence schema or security proof is invalid'

    release_images="$(jq -c '.images' "$RELEASE_IMAGE_DIGESTS_FILE")"
    jq -e --arg sha "$EXPECTED_SHA" --arg ip "$TARGET_IP" \
        --arg projectDir "$PROJECT_DIR" --arg stateDir "$STATE_DIR" --argjson images "$release_images" '
      type == "object"
      and keys == ["createdAt","expectedSha","hostile","images","inputs","kind","metrics","profile","resources","result","schedule","schemaVersion","target","workload"]
      and .schemaVersion == 1 and .kind == "server-switch-candidate-gate"
      and .profile == "server-switch-candidate-100vu" and .result == "PASS" and .expectedSha == $sha
      and (.target | keys == ["deployUser","hostname","ip","origin","repoPath","sshAlias","stateDir"])
      and .target.ip == $ip and .target.deployUser == "nerythdeploy"
      and .target.repoPath == $projectDir and .target.stateDir == $stateDir
      and (.target.sshAlias | type == "string" and test("^[A-Za-z0-9._-]+$"))
      and (.target.hostname | type == "string" and test("^[a-z0-9.-]+$"))
      and (.target.origin == ("https://" + .target.hostname) or .target.origin == ("https://" + .target.hostname + "/"))
      and .images == $images
      and .workload == {virtualUsers:100,soakDurationSeconds:1800,staticPaths:["/","/login"],apiHealthVirtualUser:0,apiHealthEveryIterations:10}
      and (.schedule | keys == ["hostOverride","observedRunDurationMs","soakDurationSeconds","vus"])
      and .schedule.vus == 100 and .schedule.soakDurationSeconds == 1800
      and .schedule.observedRunDurationMs >= 1800000 and .schedule.hostOverride == true
      and (.metrics | keys == ["droppedIterations","failureRate","httpFailureRate","p95Ms","responses429"])
      and .metrics.p95Ms < 400 and .metrics.failureRate < 0.005 and .metrics.httpFailureRate < 0.005
      and .metrics.responses429 == 0 and .metrics.droppedIterations == 0
      and (.hostile | keys == ["facilityAttempts","facilityFailures","rbacAttempts","rbacFailures","tenantAttempts","tenantFailures"])
      and .hostile.tenantAttempts == 1 and .hostile.tenantFailures == 0
      and .hostile.facilityAttempts == 1 and .hostile.facilityFailures == 0
      and .hostile.rbacAttempts == 1 and .hostile.rbacFailures == 0
      and (.resources | keys == ["maxContainerMemoryUsedPercent","maxDiskUsedPercent","maxLoad1PerCore","maxMemoryUsedPercent","observedSpanSeconds","samples"])
      and .resources.samples >= 118 and .resources.observedSpanSeconds >= 1780
      and .resources.maxLoad1PerCore < 0.85 and .resources.maxMemoryUsedPercent < 85
      and .resources.maxDiskUsedPercent < 80 and .resources.maxContainerMemoryUsedPercent < 80
      and (.inputs | keys == ["loadResultSha256","manifestSha256","resourceEvidenceSha256"])
      and ([.inputs[]] | all(type == "string" and test("^[a-f0-9]{64}$")))
    ' "$CANDIDATE_RECEIPT" >/dev/null || fail 'Candidate receipt schema, target, runtime, or 100 VU proof is invalid'

    TARGET_RESTORE_EVIDENCE_SHA256="$(sha256sum "$TARGET_RESTORE_EVIDENCE" | awk '{print tolower($1)}')"
    TARGET_RESTORE_SIGNATURE_SHA256="$(sha256sum "$TARGET_RESTORE_SIGNATURE" | awk '{print tolower($1)}')"
    CANDIDATE_RECEIPT_SHA256="$(sha256sum "$CANDIDATE_RECEIPT" | awk '{print tolower($1)}')"
    CANDIDATE_SIGNATURE_SHA256="$(sha256sum "$CANDIDATE_SIGNATURE" | awk '{print tolower($1)}')"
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

wait_for_service_health() {
    local service="$1"
    local attempt id status
    for attempt in $(seq 1 12); do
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
    if [ "$CADDY_STOPPED" = true ]; then
        docker compose -f "$COMPOSE_FILE" start caddy >/dev/null || return 1
        CADDY_STOPPED=false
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
    elif [ "$status" -ne 0 ] && [ "$CADDY_STOPPED" = true ]; then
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
        --target-ip)
            [ "$#" -ge 2 ] || fail '--target-ip requires a value'
            [ -z "$TARGET_IP" ] || fail 'duplicate --target-ip'
            TARGET_IP="$2"
            shift 2
            ;;
        --target-restore-evidence)
            [ "$#" -ge 2 ] || fail '--target-restore-evidence requires a value'
            [ -z "$TARGET_RESTORE_EVIDENCE" ] || fail 'duplicate --target-restore-evidence'
            TARGET_RESTORE_EVIDENCE="$2"
            shift 2
            ;;
        --target-restore-signature)
            [ "$#" -ge 2 ] || fail '--target-restore-signature requires a value'
            [ -z "$TARGET_RESTORE_SIGNATURE" ] || fail 'duplicate --target-restore-signature'
            TARGET_RESTORE_SIGNATURE="$2"
            shift 2
            ;;
        --candidate-receipt)
            [ "$#" -ge 2 ] || fail '--candidate-receipt requires a value'
            [ -z "$CANDIDATE_RECEIPT" ] || fail 'duplicate --candidate-receipt'
            CANDIDATE_RECEIPT="$2"
            shift 2
            ;;
        --candidate-signature)
            [ "$#" -ge 2 ] || fail '--candidate-signature requires a value'
            [ -z "$CANDIDATE_SIGNATURE" ] || fail 'duplicate --candidate-signature'
            CANDIDATE_SIGNATURE="$2"
            shift 2
            ;;
        -h|--help) usage; exit 0 ;;
        *) fail 'unknown argument' ;;
    esac
done

[ -n "$EXECUTION_MODE" ] || fail 'choose exactly one of --dry-run or --apply'
[ "$EXECUTION_MODE" = apply ] || [ -z "$APPROVAL_TOKEN" ] || fail '--approval-token is valid only with --apply'
case "$REQUESTED_MODE" in blocked|enabled) ;; *) fail '--mode must be exactly blocked or enabled' ;; esac
if [ "$REQUESTED_MODE" = enabled ]; then
    [ -n "$TARGET_IP" ] && [ -n "$TARGET_RESTORE_EVIDENCE" ] && [ -n "$TARGET_RESTORE_SIGNATURE" ] && \
        [ -n "$CANDIDATE_RECEIPT" ] && [ -n "$CANDIDATE_SIGNATURE" ] ||
        fail 'enabled mode requires exact target restore and signed 100 VU candidate evidence arguments'
elif [ -n "$TARGET_IP$TARGET_RESTORE_EVIDENCE$TARGET_RESTORE_SIGNATURE$CANDIDATE_RECEIPT$CANDIDATE_SIGNATURE" ]; then
    fail 'cutover evidence arguments are valid only with --mode enabled'
fi
EXPECTED_SHA="$(printf '%s' "$EXPECTED_SHA" | tr '[:upper:]' '[:lower:]')"
[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || fail '--expected-sha must be a full 40-character SHA'
command -v flock >/dev/null 2>&1 || fail 'flock is required'
command -v jq >/dev/null 2>&1 || fail 'jq is required'
command -v sha256sum >/dev/null 2>&1 || fail 'sha256sum is required'
command -v openssl >/dev/null 2>&1 || fail 'openssl is required'
command -v realpath >/dev/null 2>&1 || fail 'realpath is required'
if [ "$REQUESTED_MODE" = enabled ]; then
    command -v gpg >/dev/null 2>&1 || fail 'gpg is required to verify cutover evidence'
fi
[ -d "$STATE_DIR" ] && [ ! -L "$STATE_DIR" ] || fail 'state directory is missing or unsafe'
[ "$(stat -c '%u' "$STATE_DIR")" = "$(id -u)" ] || fail 'state directory must be deploy-user-owned'
[ ! -L "$STATE_DIR/cutover-write-mode.lock" ] || fail 'cutover lock path must not be a symlink'
exec 9>"/tmp/neryth-deploy.lock"
flock -n 9 || fail 'a production deploy or cutover mode change is already running'
exec 8>"$STATE_DIR/cutover-write-mode.lock"
flock -n 8 || fail 'another cutover write-mode change is running'

cd "$PROJECT_DIR"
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
if [ "$REQUESTED_MODE" = enabled ]; then
    verify_enable_evidence
fi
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
        --arg targetIp "$TARGET_IP" \
        --arg envSha256 "$ENV_SHA_BEFORE" \
        --arg releaseManifestSha256 "$RELEASE_MANIFEST_SHA_BEFORE" \
        --arg targetRestoreEvidenceSha256 "$TARGET_RESTORE_EVIDENCE_SHA256" \
        --arg targetRestoreSignatureSha256 "$TARGET_RESTORE_SIGNATURE_SHA256" \
        --arg candidateReceiptSha256 "$CANDIDATE_RECEIPT_SHA256" \
        --arg candidateSignatureSha256 "$CANDIDATE_SIGNATURE_SHA256" \
        --argjson issuedAtEpoch "$APPROVAL_ISSUED_AT" \
        --argjson expiresAtEpoch "$APPROVAL_EXPIRES_AT" \
        '{version: 2, token: $token, sha: $sha, requestedMode: $requestedMode,
          currentMode: $currentMode, targetIp: $targetIp, envSha256: $envSha256,
          releaseManifestSha256: $releaseManifestSha256,
          targetRestoreEvidenceSha256: $targetRestoreEvidenceSha256,
          targetRestoreSignatureSha256: $targetRestoreSignatureSha256,
          candidateReceiptSha256: $candidateReceiptSha256,
          candidateSignatureSha256: $candidateSignatureSha256,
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
    --arg targetIp "$TARGET_IP" \
    --arg envSha256 "$ENV_SHA_BEFORE" \
    --arg releaseManifestSha256 "$RELEASE_MANIFEST_SHA_BEFORE" \
    --arg targetRestoreEvidenceSha256 "$TARGET_RESTORE_EVIDENCE_SHA256" \
    --arg targetRestoreSignatureSha256 "$TARGET_RESTORE_SIGNATURE_SHA256" \
    --arg candidateReceiptSha256 "$CANDIDATE_RECEIPT_SHA256" \
    --arg candidateSignatureSha256 "$CANDIDATE_SIGNATURE_SHA256" \
    'type == "object" and
     keys == ["candidateReceiptSha256", "candidateSignatureSha256", "currentMode", "envSha256", "expiresAtEpoch", "issuedAtEpoch", "releaseManifestSha256", "requestedMode", "sha", "targetIp", "targetRestoreEvidenceSha256", "targetRestoreSignatureSha256", "token", "version"] and
     .version == 2 and .token == $token and .sha == $sha and
     .requestedMode == $requestedMode and .currentMode == $currentMode and
     .targetIp == $targetIp and .envSha256 == $envSha256 and
     .releaseManifestSha256 == $releaseManifestSha256 and
     .targetRestoreEvidenceSha256 == $targetRestoreEvidenceSha256 and
     .targetRestoreSignatureSha256 == $targetRestoreSignatureSha256 and
     .candidateReceiptSha256 == $candidateReceiptSha256 and
     .candidateSignatureSha256 == $candidateSignatureSha256 and
     (.issuedAtEpoch | type == "number" and floor == .) and
     (.expiresAtEpoch | type == "number" and floor == .)' \
    "$APPROVAL_REQUEST_FILE" >/dev/null || fail 'approval request does not match the exact dry-run state'
[ "$(sha256sum "$ENV_FILE" | awk '{print $1}')" = "$ENV_SHA_BEFORE" ] || fail '.env changed after the approved dry-run'
[ "$(sha256sum "$RELEASE_IMAGE_DIGESTS_FILE" | awk '{print $1}')" = "$RELEASE_MANIFEST_SHA_BEFORE" ] || fail 'release image manifest changed after the approved dry-run'
if [ "$REQUESTED_MODE" = enabled ]; then
    [ "$(sha256sum "$TARGET_RESTORE_EVIDENCE" | awk '{print tolower($1)}')" = "$TARGET_RESTORE_EVIDENCE_SHA256" ] ||
        fail 'target restore evidence changed after verification'
    [ "$(sha256sum "$TARGET_RESTORE_SIGNATURE" | awk '{print tolower($1)}')" = "$TARGET_RESTORE_SIGNATURE_SHA256" ] ||
        fail 'target restore signature changed after verification'
    [ "$(sha256sum "$CANDIDATE_RECEIPT" | awk '{print tolower($1)}')" = "$CANDIDATE_RECEIPT_SHA256" ] ||
        fail 'candidate receipt changed after verification'
    [ "$(sha256sum "$CANDIDATE_SIGNATURE" | awk '{print tolower($1)}')" = "$CANDIDATE_SIGNATURE_SHA256" ] ||
        fail 'candidate signature changed after verification'
fi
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
docker compose -f "$COMPOSE_FILE" stop caddy >/dev/null
CADDY_STOPPED=true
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
verify_pre_worker_identity || fail 'runtime identity changed before worker activation'

if [ "$REQUESTED_MODE" = enabled ]; then
    # Starting the enabled worker is the explicit irreversible write boundary.
    # All public traffic remains fenced until that exact pinned worker is green.
    IRREVERSIBLE_ACTIVATION_STARTED=true
fi
pinned_compose_up worker >/dev/null
wait_for_service_health worker || fail 'worker did not become locally healthy after mode change'
service_cutover_mode_matches worker "$REQUESTED_MODE" || fail 'worker runtime write mode did not apply'
verify_runtime_identity || fail 'runtime identity changed during cutover switch'
restore_public_edge || fail 'public edge could not be restored after validated activation'

ENV_APPLIED=false
printf 'CUTOVER_WRITE_MODE=%s is healthy at exact release %s. Backup: %s\n' "$REQUESTED_MODE" "$EXPECTED_SHA" "$BACKUP_FILE"
