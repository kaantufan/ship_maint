#!/usr/bin/env bash
# Create a signed final source checkpoint or restore that exact checkpoint onto
# an empty, write-blocked target. This script never changes DNS or enables writes.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
PRIVATE_TEMP_ROOT="${TMPDIR:-/tmp}"
PRIVATE_TEMP_ROOT="${PRIVATE_TEMP_ROOT%/}"
MODE=""
EXPECTED_SHA=""
CHECKPOINT=""
APPLY=false
RESTORE_STARTED=false
RESTORE_COMPLETE=false
RESTORE_RUNTIME_PHASE=preflight
RESET_STARTED=false
RESET_COMPLETE=false
SOURCE_CAPTURE_STARTED=false
SOURCE_CAPTURE_COMPLETE=false
DB_TEMP=""
UPLOADS_TEMP=""
RESTORE_TEMP_DIR=""
TARGET_EVIDENCE=""
TARGET_EVIDENCE_DIGEST=""
TARGET_EVIDENCE_CREATED=false
TARGET_EVIDENCE_DIGEST_CREATED=false
SOURCE_RELEASE_SHA=""
BACKUP_ENCRYPTION_FINGERPRINT=""
RELEASE_EVIDENCE_FINGERPRINT=""
SOURCE_CHECKPOINT_MAX_AGE_SECONDS=86400
# Authorization must arrive in the invoking process. A stale value persisted in
# production .env is deliberately ignored as an action-time approval.
ACTION_TIME_APPROVAL="${SERVER_SWITCH_DB_TRANSFER_APPROVAL:-}"
# This separately acknowledges that the target contains no real user data. It
# may waive only the target's own WAL freshness status; capture it once and
# remove the exported name before any child process can inherit it.
NO_REAL_DATA_APPROVAL="${SERVER_SWITCH_NO_REAL_DATA_APPROVAL:-}"
unset SERVER_SWITCH_NO_REAL_DATA_APPROVAL
TARGET_WAL_FRESHNESS_SKIP_APPROVED=false

usage() {
    cat <<'USAGE'
Usage:
  server-switch-db-transfer.sh --capture-source --expected-sha <40hex> [--apply]
  server-switch-db-transfer.sh --reset-target --expected-sha <40hex> [--apply]
  server-switch-db-transfer.sh --restore-target --expected-sha <40hex> --checkpoint <absolute.json> [--apply]

Without --apply the command performs the full read-only production preflight
and prints an attested action-time approval token.

Target reset/restore additionally requires the process-only exact approval:
  SERVER_SWITCH_NO_REAL_DATA_APPROVAL=CONFIRM_NO_REAL_USER_DATA_SKIP_TARGET_WAL:<target-sha>
USAGE
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --capture-source) MODE="capture-source" ;;
        --reset-target) MODE="reset-target" ;;
        --restore-target) MODE="restore-target" ;;
        --expected-sha) EXPECTED_SHA="${2:-}"; shift ;;
        --checkpoint) CHECKPOINT="${2:-}"; shift ;;
        --apply) APPLY=true ;;
        -h|--help) usage; exit 0 ;;
        *) usage >&2; exit 2 ;;
    esac
    shift
done

if [ "$MODE" != capture-source ] && [ "$MODE" != reset-target ] && [ "$MODE" != restore-target ]; then
    usage >&2
    exit 2
fi
if [[ ! "$EXPECTED_SHA" =~ ^[a-f0-9]{40}$ ]]; then
    echo "--expected-sha must be a full lowercase Git SHA." >&2
    exit 2
fi
if [ "$MODE" = restore-target ] && [[ ! "$CHECKPOINT" =~ ^/ ]]; then
    echo "--checkpoint must be an absolute path for target restore." >&2
    exit 2
fi
expected_no_real_data_approval="CONFIRM_NO_REAL_USER_DATA_SKIP_TARGET_WAL:${EXPECTED_SHA}"
if [ "$MODE" = capture-source ]; then
    if [ -n "$NO_REAL_DATA_APPROVAL" ]; then
        echo "SERVER_SWITCH_NO_REAL_DATA_APPROVAL cannot be used for source capture." >&2
        exit 1
    fi
elif [ "$NO_REAL_DATA_APPROVAL" != "$expected_no_real_data_approval" ]; then
    echo "Exact process-only no-real-data approval is required for target WAL waiver: ${expected_no_real_data_approval}" >&2
    exit 1
else
    TARGET_WAL_FRESHNESS_SKIP_APPROVED=true
fi

require_repository_and_owner_state() {
    local actual_sha env_mode env_uid state_mode state_uid persisted_approval_count
    actual_sha=$(git -C "$PROJECT_DIR" rev-parse HEAD)
    if [ "$actual_sha" != "$EXPECTED_SHA" ]; then
        echo "Repository HEAD does not match --expected-sha." >&2
        return 1
    fi
    if [ -n "$(git -C "$PROJECT_DIR" status --porcelain --untracked-files=no)" ]; then
        echo "Tracked worktree changes make a database transfer unsafe." >&2
        return 1
    fi
    if [ ! -f "${PROJECT_DIR}/.env" ] || [ -L "${PROJECT_DIR}/.env" ]; then
        echo "Owner-only production .env is required." >&2
        return 1
    fi
    env_mode=$(stat -c '%a' "${PROJECT_DIR}/.env" 2>/dev/null || stat -f '%Lp' "${PROJECT_DIR}/.env")
    env_uid=$(stat -c '%u' "${PROJECT_DIR}/.env" 2>/dev/null || stat -f '%u' "${PROJECT_DIR}/.env")
    if [ $((8#$env_mode & 077)) -ne 0 ] || [ "$env_uid" -ne "$(id -u)" ]; then
        echo "Production .env must be owner-owned and grant no group or other permissions." >&2
        return 1
    fi
    persisted_approval_count=$(grep -Ec '^SERVER_SWITCH_NO_REAL_DATA_APPROVAL=' "${PROJECT_DIR}/.env" || true)
    if [ "$persisted_approval_count" -ne 0 ]; then
        echo "SERVER_SWITCH_NO_REAL_DATA_APPROVAL must be process-only and absent from production .env." >&2
        return 1
    fi
    if [ ! -d "$STATE_DIR" ] || [ -L "$STATE_DIR" ]; then
        echo "Neryth state path must be an existing real directory." >&2
        return 1
    fi
    state_mode=$(stat -c '%a' "$STATE_DIR" 2>/dev/null || stat -f '%Lp' "$STATE_DIR")
    state_uid=$(stat -c '%u' "$STATE_DIR" 2>/dev/null || stat -f '%u' "$STATE_DIR")
    if [ $((8#$state_mode & 077)) -ne 0 ] || [ "$state_uid" -ne "$(id -u)" ]; then
        echo "Neryth state path must be owner-owned and grant no group or other permissions." >&2
        return 1
    fi
    if [ ! -f "${STATE_DIR}/deployed-sha" ] \
        || [ "$(tr -d '[:space:]' < "${STATE_DIR}/deployed-sha")" != "$EXPECTED_SHA" ]; then
        echo "Deployed SHA marker does not match the requested release." >&2
        return 1
    fi
}

load_owner_environment() {
    # shellcheck disable=SC1091
    set -a; source "${PROJECT_DIR}/.env"; set +a
    if [ "${CUTOVER_WRITE_MODE:-}" != blocked ]; then
        echo "CUTOVER_WRITE_MODE must be blocked on this host." >&2
        return 1
    fi
    if [ "${CUTOVER_CONTROL_PLANE_COMMISSIONING:-false}" != false ]; then
        echo "CUTOVER_CONTROL_PLANE_COMMISSIONING must be false during database transfer." >&2
        return 1
    fi
    local required
    [[ "${APP_DB_USER:-neryth_app}" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || {
        echo "APP_DB_USER is unsafe for database-session verification." >&2
        return 1
    }
    for required in curl docker git gpg jq rclone sha256sum tar; do
        command -v "$required" >/dev/null 2>&1 || {
            echo "${required} is required." >&2
            return 1
        }
    done
}

require_target_secret_encryption_key() {
    local secret_key_bytes=0
    if [ -n "${SECRET_ENCRYPTION_KEY:-}" ]; then
        secret_key_bytes=$(LC_ALL=C printf '%s' "$SECRET_ENCRYPTION_KEY" | wc -c | tr -d '[:space:]')
    fi
    if [ "$secret_key_bytes" -lt 32 ]; then
        echo "SECRET_ENCRYPTION_KEY must be a dedicated 32+ byte secret during target restore." >&2
        return 1
    fi
}

validate_runtime_release() {
    local service expected container actual
    for service in backend worker frontend; do
        expected=$(jq -er --arg service "$service" '.images[$service]' "${STATE_DIR}/release-image-digests.json")
        container=$(docker compose -f "$COMPOSE_FILE" ps -aq "$service")
        [ -n "$container" ] || { echo "${service} container is missing from the exact release." >&2; return 1; }
        actual=$(docker inspect --format '{{.Image}}' "$container")
        [ "$actual" = "$expected" ] || {
            echo "${service} runtime image does not match the recorded release state." >&2
            return 1
        }
    done
}

require_runtime_write_freeze() {
    local service container env_count commissioning_count probe running
    for service in backend worker; do
        container=$(docker compose -f "$COMPOSE_FILE" ps -aq "$service")
        env_count=$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' \
            "$container" \
            | grep -Fxc 'CUTOVER_WRITE_MODE=blocked' || true)
        [ "$env_count" -eq 1 ] || {
            echo "${service} runtime is not exactly write-blocked." >&2
            return 1
        }
        commissioning_count=$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' \
            "$container" \
            | grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false' || true)
        [ "$commissioning_count" -eq 1 ] || {
            echo "${service} runtime still permits control-plane commissioning." >&2
            return 1
        }
        if [ "$MODE" = restore-target ] && [ "$RESTORE_RUNTIME_PHASE" = preflight ]; then
            running=$(docker inspect --format '{{.State.Running}}' "$container")
            [ "$running" = false ] || {
                echo "${service} must remain stopped after the attested target reset." >&2
                return 1
            }
        fi
    done
    if [ "$MODE" = restore-target ] && [ "$RESTORE_RUNTIME_PHASE" = preflight ]; then
        return 0
    fi
    probe=$(docker compose -f "$COMPOSE_FILE" exec -T backend node -e '
      fetch("http://127.0.0.1:3001/api/health", { method: "POST" })
        .then(async (response) => {
          const body = await response.json().catch(() => ({}));
          process.stdout.write(`${response.status}:${body?.error?.code ?? ""}`);
        })
        .catch(() => process.exit(2));
    ')
    [ "$probe" = '503:CUTOVER_WRITES_BLOCKED' ] || {
        echo "Runtime mutation probe did not prove the canonical write freeze." >&2
        return 1
    }
}

validate_release_digest_marker() {
    if ! jq -e --arg sha "$EXPECTED_SHA" \
        '.version == 1 and .sha == $sha
         and (.images.backend | test("^sha256:[a-f0-9]{64}$"))
         and (.images.worker | test("^sha256:[a-f0-9]{64}$"))
         and (.images.frontend | test("^sha256:[a-f0-9]{64}$"))' \
        "${STATE_DIR}/release-image-digests.json" >/dev/null; then
        echo "Release image digest marker is missing or does not match the requested release." >&2
        return 1
    fi
}

validate_identity_schema_read_only() {
    local identity_schema
    identity_schema=$(docker compose -f "$COMPOSE_FILE" exec -T db \
        psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" -Atqc \
        "SELECT CASE WHEN
          to_regclass('public.users') IS NOT NULL
          AND to_regclass('public.refresh_tokens') IS NOT NULL
          AND to_regclass('public.device_sessions') IS NOT NULL
          AND to_regclass('public.admin_users') IS NOT NULL
          AND to_regclass('public.admin_sessions') IS NOT NULL
          AND EXISTS (SELECT 1 FROM information_schema.columns
                      WHERE table_schema = 'public' AND table_name = 'users'
                        AND column_name = 'securityVersion')
          AND EXISTS (SELECT 1 FROM information_schema.columns
                      WHERE table_schema = 'public' AND table_name = 'admin_users'
                        AND column_name = 'securityVersion')
          THEN 'identity-schema-v2' ELSE 'identity-schema-missing' END;")
    [ "$identity_schema" = identity-schema-v2 ] || {
        echo "Identity/session schema is not ready for the server switch." >&2
        return 1
    }
}

# shellcheck disable=SC1091
source "${SCRIPT_DIR}/lib/backup-manifest.sh"

cleanup() {
    if [ -n "$RESTORE_TEMP_DIR" ]; then
        case "$RESTORE_TEMP_DIR" in
            "${PRIVATE_TEMP_ROOT}"/neryth-server-switch-restore.*) rm -rf -- "$RESTORE_TEMP_DIR" ;;
            *) echo "Refusing unsafe server-switch temporary cleanup path." >&2 ;;
        esac
    fi
    if [ "$TARGET_EVIDENCE_CREATED" = true ] && [ "$RESTORE_COMPLETE" != true ]; then
        rm -f -- "$TARGET_EVIDENCE"
    fi
    if [ "$TARGET_EVIDENCE_DIGEST_CREATED" = true ] && [ "$RESTORE_COMPLETE" != true ]; then
        rm -f -- "$TARGET_EVIDENCE_DIGEST"
    fi
    if [ "$SOURCE_CAPTURE_STARTED" = true ] && [ "$SOURCE_CAPTURE_COMPLETE" != true ]; then
        docker compose -f "$COMPOSE_FILE" stop backend worker >/dev/null 2>&1 || true
        echo "Source capture did not complete; source writes remain blocked and application writers are stopped." >&2
    fi
    if [ "$RESTORE_STARTED" = true ] && [ "$RESTORE_COMPLETE" != true ]; then
        docker compose -f "$COMPOSE_FILE" stop backend worker >/dev/null 2>&1 || true
        echo "Target restore did not complete; target writes remain blocked and application writers are stopped." >&2
    fi
    if [ "$RESET_STARTED" = true ]; then
        docker compose -f "$COMPOSE_FILE" stop backend worker >/dev/null 2>&1 || true
        sudo -n systemctl stop neryth-monitor.timer neryth-monitor.service \
            neryth-wal-archive.timer neryth-wal-archive.service >/dev/null 2>&1 || true
        if [ "$RESET_COMPLETE" != true ]; then
            echo "Target reset did not complete; target writes, application writers, monitor, and WAL timers remain stopped." >&2
        fi
    fi
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

query_database_state() {
    docker compose -f "$COMPOSE_FILE" exec -T db \
        psql -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" -Atqc \
        "SELECT json_build_object(
          'companies', (SELECT count(*) FROM companies),
          'users', (SELECT count(*) FROM users),
          'facilities', (SELECT count(*) FROM facilities),
          'work_orders', (SELECT count(*) FROM work_orders),
          'documents', (SELECT count(*) FROM documents),
          'photos', (SELECT count(*) FROM photos),
          'admin_users', (SELECT count(*) FROM admin_users),
          'migration_rows', (SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL),
          'tup_inserted', (SELECT tup_inserted FROM pg_stat_database WHERE datname = current_database()),
          'tup_updated', (SELECT tup_updated FROM pg_stat_database WHERE datname = current_database()),
          'tup_deleted', (SELECT tup_deleted FROM pg_stat_database WHERE datname = current_database()),
          'source_lsn', pg_current_wal_lsn()::text
        )::text;"
}

validate_database_state() {
    jq -e '
      type == "object"
      and ([.companies,.users,.facilities,.work_orders,.documents,.photos,.admin_users,.migration_rows,
            .tup_inserted,.tup_updated,.tup_deleted]
           | all(type == "number" and . >= 0 and floor == .))
      and (.source_lsn | type == "string" and test("^[0-9A-F]+/[0-9A-F]+$"))' >/dev/null
}

require_zero_app_sessions() {
    local active
    active=$(docker compose -f "$COMPOSE_FILE" exec -T db \
        psql -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" -Atqc \
        "SELECT count(*) FROM pg_stat_activity
         WHERE datname = current_database()
           AND usename = '${APP_DB_USER:-neryth_app}'
           AND pid <> pg_backend_pid();")
    [[ "$active" =~ ^[0-9]+$ ]] && [ "$active" -eq 0 ] || {
        echo "Application database sessions remain after writer stop." >&2
        return 1
    }
}

invalidate_identity_sessions() {
    docker compose -f "$COMPOSE_FILE" exec -T db \
        psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" -Atq <<'SQL'
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '5min';
LOCK TABLE "users", "refresh_tokens", "device_sessions", "admin_users", "admin_sessions"
    IN SHARE ROW EXCLUSIVE MODE;

CREATE TEMP TABLE server_switch_identity_result(payload jsonb) ON COMMIT DROP;

DO $neryth_identity_invalidation$
DECLARE
  invalidated_at timestamptz := clock_timestamp();
  users_bumped bigint;
  refresh_tokens_revoked bigint;
  device_sessions_deactivated bigint;
  admin_users_bumped bigint;
  admin_sessions_revoked bigint;
BEGIN
  UPDATE "users"
  SET "securityVersion" = "securityVersion" + 1,
      "updatedAt" = GREATEST("updatedAt" + interval '1 millisecond', invalidated_at);
  GET DIAGNOSTICS users_bumped = ROW_COUNT;

  UPDATE "refresh_tokens"
  SET "revokedAt" = invalidated_at
  WHERE "revokedAt" IS NULL;
  GET DIAGNOSTICS refresh_tokens_revoked = ROW_COUNT;

  UPDATE "device_sessions"
  SET "isActive" = false,
      "refreshTokenId" = NULL,
      "deleteConfirmToken" = NULL,
      "deleteConfirmExpires" = NULL
  WHERE "isActive" = true;
  GET DIAGNOSTICS device_sessions_deactivated = ROW_COUNT;

  UPDATE "admin_users"
  SET "securityVersion" = "securityVersion" + 1,
      "updatedAt" = GREATEST("updatedAt" + interval '1 millisecond', invalidated_at);
  GET DIAGNOSTICS admin_users_bumped = ROW_COUNT;

  UPDATE "admin_sessions"
  SET "revokedAt" = invalidated_at,
      "revokeReason" = 'server_switch_source_capture',
      "updatedAt" = invalidated_at
  WHERE "revokedAt" IS NULL;
  GET DIAGNOSTICS admin_sessions_revoked = ROW_COUNT;

  IF EXISTS (SELECT 1 FROM "refresh_tokens" WHERE "revokedAt" IS NULL)
     OR EXISTS (SELECT 1 FROM "device_sessions" WHERE "isActive" = true)
     OR EXISTS (SELECT 1 FROM "admin_sessions" WHERE "revokedAt" IS NULL) THEN
    RAISE EXCEPTION 'SERVER_SWITCH_ACTIVE_SESSION_REMAINS';
  END IF;

  INSERT INTO server_switch_identity_result(payload)
  VALUES (jsonb_build_object(
    'users_security_version_bumped', users_bumped,
    'refresh_tokens_revoked', refresh_tokens_revoked,
    'device_sessions_deactivated', device_sessions_deactivated,
    'admin_users_security_version_bumped', admin_users_bumped,
    'admin_sessions_revoked', admin_sessions_revoked
  ));
END
$neryth_identity_invalidation$;

SELECT payload::text FROM server_switch_identity_result;
COMMIT;
SQL
}

query_identity_epoch_sha256() {
    docker compose -f "$COMPOSE_FILE" exec -T db \
        psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" \
        -Atq -F '|' <<'SQL' \
        | sha256sum | awk '{print $1}'
SELECT 'admin', '', "id", "securityVersion"::text
FROM "admin_users"
UNION ALL
SELECT 'user', "companyId", "id", "securityVersion"::text
FROM "users"
ORDER BY 1, 2, 3;
SQL
}

query_identity_session_state() {
    local counts epoch_hash
    counts=$(docker compose -f "$COMPOSE_FILE" exec -T db \
        psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" -Atqc \
        "SELECT json_build_object(
          'total_users', (SELECT count(*) FROM users),
          'total_admin_users', (SELECT count(*) FROM admin_users),
          'user_access_epochs_below_cutover',
            (SELECT count(*) FROM users WHERE \"securityVersion\" < 2),
          'admin_access_epochs_below_initial',
            (SELECT count(*) FROM admin_users WHERE \"securityVersion\" < 1),
          'active_refresh_tokens', (SELECT count(*) FROM refresh_tokens WHERE \"revokedAt\" IS NULL),
          'revoked_refresh_tokens', (SELECT count(*) FROM refresh_tokens WHERE \"revokedAt\" IS NOT NULL),
          'active_device_sessions', (SELECT count(*) FROM device_sessions WHERE \"isActive\" = true),
          'inactive_device_sessions', (SELECT count(*) FROM device_sessions WHERE \"isActive\" = false),
          'active_admin_sessions', (SELECT count(*) FROM admin_sessions WHERE \"revokedAt\" IS NULL),
          'revoked_admin_sessions', (SELECT count(*) FROM admin_sessions WHERE \"revokedAt\" IS NOT NULL)
        )::text;")
    epoch_hash=$(query_identity_epoch_sha256)
    jq -cn --argjson counts "$counts" --arg epochHash "$epoch_hash" \
        '$counts + {identity_epoch_sha256:$epochHash}'
}

validate_identity_invalidation_proof() {
    jq -e '
      type == "object"
      and ([.users_security_version_bumped,.refresh_tokens_revoked,
            .device_sessions_deactivated,.admin_users_security_version_bumped,
            .admin_sessions_revoked,.total_users,.total_admin_users,
            .user_access_epochs_below_cutover,.admin_access_epochs_below_initial,
            .active_refresh_tokens,.revoked_refresh_tokens,.active_device_sessions,
            .inactive_device_sessions,.active_admin_sessions,.revoked_admin_sessions]
           | all(type == "number" and . >= 0 and . <= 9007199254740991 and floor == .))
      and .users_security_version_bumped == .total_users
      and .admin_users_security_version_bumped == .total_admin_users
      and .user_access_epochs_below_cutover == 0
      and .admin_access_epochs_below_initial == 0
      and .refresh_tokens_revoked <= .revoked_refresh_tokens
      and .device_sessions_deactivated <= .inactive_device_sessions
      and .admin_sessions_revoked <= .revoked_admin_sessions
      and .active_refresh_tokens == 0
      and .active_device_sessions == 0
      and .active_admin_sessions == 0
      and (.identity_epoch_sha256 | type == "string" and test("^[a-f0-9]{64}$"))' >/dev/null
}

verify_restored_identity_invalidation() {
    local expected="$1" actual="$2"
    jq -en --argjson expected "$expected" --argjson actual "$actual" '
      $expected.total_users == $actual.total_users
      and $expected.total_admin_users == $actual.total_admin_users
      and $expected.user_access_epochs_below_cutover == 0
      and $actual.user_access_epochs_below_cutover == 0
      and $expected.admin_access_epochs_below_initial == 0
      and $actual.admin_access_epochs_below_initial == 0
      and $expected.active_refresh_tokens == 0
      and $actual.active_refresh_tokens == 0
      and $expected.revoked_refresh_tokens == $actual.revoked_refresh_tokens
      and $expected.active_device_sessions == 0
      and $actual.active_device_sessions == 0
      and $expected.inactive_device_sessions == $actual.inactive_device_sessions
      and $expected.active_admin_sessions == 0
      and $actual.active_admin_sessions == 0
      and $expected.revoked_admin_sessions == $actual.revoked_admin_sessions
      and $expected.identity_epoch_sha256 == $actual.identity_epoch_sha256
      and $expected.users_security_version_bumped == $actual.total_users
      and $expected.admin_users_security_version_bumped == $actual.total_admin_users
      and $expected.refresh_tokens_revoked <= $actual.revoked_refresh_tokens
      and $expected.device_sessions_deactivated <= $actual.inactive_device_sessions
      and $expected.admin_sessions_revoked <= $actual.revoked_admin_sessions'
}

wait_for_local_readiness() {
    local ready=false probe
    for _attempt in $(seq 1 24); do
        probe=$(docker compose -f "$COMPOSE_FILE" exec -T backend node -e '
          fetch("http://127.0.0.1:3001/api/health/ready", {
            signal: AbortSignal.timeout(4000),
          })
            .then(async (response) => {
              const body = await response.json().catch(() => ({}));
              if (response.status !== 200 || body?.status !== "ready") process.exit(1);
              process.stdout.write("ready");
            })
            .catch(() => process.exit(2));
        ' 2>/dev/null) || probe=''
        if [ "$probe" = ready ]; then
            ready=true
            break
        fi
        sleep 5
    done
    [ "$ready" = true ]
}

require_empty_target_database() {
    docker compose -f "$COMPOSE_FILE" exec -T db \
        psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" <<'SQL'
DO $neryth_empty_target$
DECLARE
  candidate record;
  occupied boolean;
BEGIN
  FOR candidate IN
    SELECT schemaname, tablename
    FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
    ORDER BY tablename
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I LIMIT 1)', candidate.schemaname, candidate.tablename)
      INTO occupied;
    IF occupied THEN
      RAISE EXCEPTION 'TARGET_DOMAIN_TABLE_NOT_EMPTY:%', candidate.tablename;
    END IF;
  END LOOP;
END
$neryth_empty_target$;
SQL
}

require_empty_target_stateful_volumes() {
    docker compose -f "$COMPOSE_FILE" run --rm --no-deps --entrypoint /bin/sh backend -ec \
        'test -z "$(find /app/uploads -mindepth 1 -print -quit)"' || {
            echo "Target uploads volume is not empty." >&2
            return 1
        }
    local redis_size
    redis_size=$(docker compose -f "$COMPOSE_FILE" exec -T redis /bin/sh -ec \
        'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning DBSIZE')
    [[ "$redis_size" =~ ^[0-9]+$ ]] && [ "$redis_size" -eq 0 ] || {
        echo "Target Redis contains state; refusing destructive restore." >&2
        return 1
    }
}

require_empty_target_stateful_volumes_read_only() {
    # A successful target reset deliberately leaves backend/worker stopped.
    # Inspect the uploads volume through an ephemeral, no-dependency container
    # so restore preflight does not depend on a running application service.
    docker compose -f "$COMPOSE_FILE" run --rm --no-deps --entrypoint /bin/sh backend -ec \
        'test -z "$(find /app/uploads -mindepth 1 -print -quit)"' || {
            echo "Target uploads volume is not empty." >&2
            return 1
        }
    local redis_size
    redis_size=$(docker compose -f "$COMPOSE_FILE" exec -T redis /bin/sh -ec \
        'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning DBSIZE')
    [[ "$redis_size" =~ ^[0-9]+$ ]] && [ "$redis_size" -eq 0 ] || {
        echo "Target Redis contains state; refusing destructive restore." >&2
        return 1
    }
}

verify_exact_signature() {
    local signed_file="$1" signature_file="$2" expected_fingerprint="$3" status count fingerprint
    status=$(gpg --batch --status-fd=1 --verify "$signature_file" "$signed_file" 2>/dev/null) || return 1
    count=$(awk '$2 == "VALIDSIG" { count += 1 } END { print count + 0 }' <<< "$status")
    fingerprint=$(awk '$2 == "VALIDSIG" { print toupper($3) }' <<< "$status")
    expected_fingerprint=$(printf '%s' "$expected_fingerprint" | tr '[:lower:]' '[:upper:]')
    [ "$count" -eq 1 ] && [ "$fingerprint" = "$expected_fingerprint" ]
}

has_exact_public_key() {
    local expected="$1" listing
    listing=$(gpg --batch --with-colons --fixed-list-mode --fingerprint \
        --list-keys "$expected" 2>/dev/null) || return 1
    awk -F: -v expected="$expected" '
      $1 == "pub" || $1 == "sub" { awaiting = 1; next }
      awaiting && $1 == "fpr" {
        if (toupper($10) == expected) found += 1
        awaiting = 0
      }
      END { exit(found == 1 ? 0 : 1) }
    ' <<< "$listing"
}

require_owner_file() {
    local candidate="$1" mode uid
    [ -f "$candidate" ] && [ ! -L "$candidate" ] || return 1
    mode=$(stat -c '%a' "$candidate" 2>/dev/null || stat -f '%Lp' "$candidate")
    uid=$(stat -c '%u' "$candidate" 2>/dev/null || stat -f '%u' "$candidate")
    [ $((8#$mode & 077)) -eq 0 ] && [ "$uid" -eq "$(id -u)" ]
}

validate_backup_signer_and_wal() {
    local normalized_signing_fingerprint recipient_info
    if [[ ! "${BACKUP_SIGNING_FINGERPRINT:-}" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]]; then
        echo "BACKUP_SIGNING_FINGERPRINT must be a pinned full fingerprint." >&2
        return 1
    fi
    normalized_signing_fingerprint=$(printf '%s' "$BACKUP_SIGNING_FINGERPRINT" | tr '[:lower:]' '[:upper:]')
    if ! has_exact_public_key "$normalized_signing_fingerprint"; then
        echo "The pinned backup signing public key is unavailable." >&2
        return 1
    fi
    if [ "$MODE" = capture-source ] \
        && ! _backup_manifest_has_exact_secret_key "$normalized_signing_fingerprint"; then
        echo "The pinned source backup signing secret key is unavailable." >&2
        return 1
    fi
    recipient_info=$(resolve_backup_encryption_recipient \
        "${BACKUP_GPG_RECIPIENT:-}" \
        "${BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT:-}") || return 1
    IFS=$'\t' read -r _backup_primary BACKUP_ENCRYPTION_FINGERPRINT <<< "$recipient_info"
    if [ "$MODE" != capture-source ]; then
        RELEASE_EVIDENCE_FINGERPRINT=$(printf '%s' \
            "${RELEASE_EVIDENCE_SIGNING_FINGERPRINT:-}" | tr '[:lower:]' '[:upper:]')
        [[ "$RELEASE_EVIDENCE_FINGERPRINT" =~ ^[A-F0-9]{40}$ ]] || {
            echo "RELEASE_EVIDENCE_SIGNING_FINGERPRINT must be a pinned full 40-character fingerprint on the target." >&2
            return 1
        }
        [ "$RELEASE_EVIDENCE_FINGERPRINT" != "$normalized_signing_fingerprint" ] || {
            echo "Target release evidence and source backup trust must use distinct signers." >&2
            return 1
        }
        has_exact_public_key "$RELEASE_EVIDENCE_FINGERPRINT" || {
            echo "The pinned release-evidence signing public key is unavailable." >&2
            return 1
        }
    fi
    if [ "$MODE" != capture-source ] && [ "$TARGET_WAL_FRESHNESS_SKIP_APPROVED" = true ]; then
        return 0
    fi
    "${SCRIPT_DIR}/wal-archive.sh" --status >/dev/null
}

run_storage_read_only_preflight() {
    # backup.sh --verify-provider is the shared read-only B2 policy/key-scope
    # boundary. It must never upload, delete, or mutate provider configuration.
    "${SCRIPT_DIR}/backup.sh" --verify-provider >/dev/null
    docker compose -f "$COMPOSE_FILE" run --rm --no-deps --entrypoint node backend -e '
      const { validateStorageStartup } = require("./dist/config/storage");
      validateStorageStartup(process.env);
    ' >/dev/null
}

run_protected_media_read_only_preflight() {
    local output summary
    output=$(docker compose -f "$COMPOSE_FILE" run --rm --no-deps backend \
        npm run migrate:protected-media -- --dry-run --source-root /app/uploads)
    summary=$(awk 'NF { line = $0 } END { print line }' <<< "$output")
    jq -e '
      .mode == "dry-run"
      and ([.companiesScanned,.candidates,.migrated,.alreadyMigrated,.sourceDeleted]
           | all(type == "number" and . >= 0 and floor == .))
      and .migrated == 0 and .sourceDeleted == 0
      and (.failures | type == "array" and length == 0)' <<< "$summary" >/dev/null || {
        echo "Protected-media read-only preflight failed." >&2
        return 1
    }
    PROTECTED_MEDIA_PREFLIGHT_SHA256=$(printf '%s\n' "$summary" | sha256sum | awk '{print $1}')
}

validate_source_checkpoint_read_only() {
    local checkpoint_signature identity now captured_epoch
    checkpoint_signature="${CHECKPOINT}.asc"
    for artifact in "$CHECKPOINT" "$checkpoint_signature"; do
        if ! require_owner_file "$artifact"; then
            echo "Checkpoint and detached signature must be owner-owned, owner-only regular files." >&2
            return 1
        fi
    done
    verify_exact_signature "$CHECKPOINT" "$checkpoint_signature" "$BACKUP_SIGNING_FINGERPRINT" || {
        echo "Source checkpoint signature is invalid." >&2
        return 1
    }
    jq -e '
      type == "object"
      and keys == ["backup_manifest_sha256","backup_set_id","captured_at","counts","identity_invalidation","kind","release_sha","source_lsn","source_write_counters","version","write_mode"]
      and .version == 2 and .kind == "server-switch-source-checkpoint"
      and (.release_sha | test("^[a-f0-9]{40}$"))
      and .write_mode == "blocked"
      and (.backup_set_id | test("^predeploy_[0-9]{8}_[0-9]{6}$"))
      and (.backup_manifest_sha256 | test("^[a-f0-9]{64}$"))
      and (.captured_at | fromdateiso8601 | type == "number")
      and (.source_lsn | test("^[0-9A-F]+/[0-9A-F]+$"))
      and (.source_write_counters | keys == ["deleted","inserted","updated"])
      and ([.source_write_counters.inserted,.source_write_counters.updated,.source_write_counters.deleted]
           | all(type == "number" and . >= 0 and . <= 9007199254740991 and floor == .))
      and (.counts | keys == ["admin_users","companies","documents","facilities","migration_rows","photos","users","work_orders"])
      and ([.counts.companies,.counts.users,.counts.facilities,.counts.work_orders,.counts.documents,
            .counts.photos,.counts.admin_users,.counts.migration_rows]
           | all(type == "number" and . >= 0 and . <= 9007199254740991 and floor == .))' \
        "$CHECKPOINT" >/dev/null || {
        echo "Source checkpoint schema or release identity is invalid." >&2
        return 1
    }
    now=$(date -u +%s)
    captured_epoch=$(jq -er '.captured_at | fromdateiso8601' "$CHECKPOINT")
    [ "$captured_epoch" -le "$now" ] \
        && [ "$((now - captured_epoch))" -le "$SOURCE_CHECKPOINT_MAX_AGE_SECONDS" ] || {
        echo "Source checkpoint is stale or future-dated." >&2
        return 1
    }
    identity=$(jq -c '.identity_invalidation' "$CHECKPOINT")
    validate_identity_invalidation_proof <<< "$identity" || {
        echo "Source checkpoint identity/session proof is invalid." >&2
        return 1
    }
    SOURCE_RELEASE_SHA=$(jq -er '.release_sha' "$CHECKPOINT")
    set_id=$(jq -er '.backup_set_id' "$CHECKPOINT")
}

require_restore_set_available_read_only() {
    local backup_root db_cipher uploads_cipher manifest signature local_count
    local remote_db remote_uploads remote_manifests expected count
    backup_root="${PROJECT_DIR}/backups"
    db_cipher="${backup_root}/db_${set_id}.dump.gpg"
    uploads_cipher="${backup_root}/uploads_${set_id}.tar.gz.gpg"
    manifest="${backup_root}/backup_${set_id}.manifest.json"
    signature="${manifest}.asc"
    local_count=0
    for artifact in "$db_cipher" "$uploads_cipher" "$manifest" "$signature"; do
        if [ -e "$artifact" ] || [ -L "$artifact" ]; then
            local_count=$((local_count + 1))
        fi
    done
    if [ "$local_count" -eq 4 ]; then
        for artifact in "$db_cipher" "$uploads_cipher" "$manifest" "$signature"; do
            [ -f "$artifact" ] && [ ! -L "$artifact" ] || {
                echo "Local restore set contains an unsafe artifact." >&2
                return 1
            }
        done
        [ "$(_backup_manifest_sha256 "$manifest")" = "$(jq -er '.backup_manifest_sha256' "$CHECKPOINT")" ] || {
            echo "Local restore manifest does not match the source checkpoint." >&2
            return 1
        }
        verify_backup_manifest "$manifest" "$signature" "$BACKUP_SIGNING_FINGERPRINT" \
            "$set_id" "$db_cipher" "$uploads_cipher"
        return
    fi
    if [ "$local_count" -ne 0 ]; then
        echo "Partial local restore set requires operator review." >&2
        return 1
    fi

    remote_db=$(rclone lsf "${B2_REMOTE_NAME}:${B2_BUCKET}/db/" --files-only)
    remote_uploads=$(rclone lsf "${B2_REMOTE_NAME}:${B2_BUCKET}/uploads/" --files-only)
    remote_manifests=$(rclone lsf "${B2_REMOTE_NAME}:${B2_BUCKET}/manifests/" --files-only)
    for expected in \
        "db:db_${set_id}.dump.gpg" \
        "uploads:uploads_${set_id}.tar.gz.gpg" \
        "manifests:backup_${set_id}.manifest.json" \
        "manifests:backup_${set_id}.manifest.json.asc"; do
        case "$expected" in
            db:*) count=$(grep -Fxc "${expected#db:}" <<< "$remote_db" || true) ;;
            uploads:*) count=$(grep -Fxc "${expected#uploads:}" <<< "$remote_uploads" || true) ;;
            manifests:*) count=$(grep -Fxc "${expected#manifests:}" <<< "$remote_manifests" || true) ;;
        esac
        [ "$count" -eq 1 ] || {
            echo "Exact encrypted restore artifact is unavailable off-site." >&2
            return 1
        }
    done
}

query_target_table_counts_sha256() {
    docker compose -f "$COMPOSE_FILE" exec -T db \
        psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" -Atq <<'SQL' \
        | sha256sum | awk '{print $1}'
SELECT format(
  'SELECT %L || ''|'' || count(*)::text FROM %I.%I;',
  tablename, schemaname, tablename
)
FROM pg_tables
WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
ORDER BY tablename;
\gexec
SQL
}

target_reset_marker_path() {
    printf '%s/server-switch-target-reset-%s.json\n' "$STATE_DIR" "$EXPECTED_SHA"
}

require_target_reset_candidate_read_only() {
    local reset_marker
    reset_marker=$(target_reset_marker_path)
    [ ! -e "$reset_marker" ] && [ ! -L "$reset_marker" ] || {
        echo "A target reset marker already exists for this exact release." >&2
        return 1
    }
    command -v sudo >/dev/null 2>&1 && command -v systemctl >/dev/null 2>&1 || {
        echo "sudo and systemctl are required for target reset quiescence." >&2
        return 1
    }
    sudo -n true || {
        echo "Passwordless bounded sudo is required to quiesce target schedules." >&2
        return 1
    }
    for unit in neryth-monitor.timer neryth-monitor.service \
        neryth-wal-archive.timer neryth-wal-archive.service; do
        sudo -n systemctl status "$unit" >/dev/null 2>&1 \
            || [ "$(sudo -n systemctl show -p LoadState --value "$unit" 2>/dev/null)" = loaded ] || {
                echo "Required target reset schedule unit is unavailable: ${unit}." >&2
                return 1
            }
    done
    TARGET_TABLE_COUNTS_SHA256=$(query_target_table_counts_sha256)
    [[ "$TARGET_TABLE_COUNTS_SHA256" =~ ^[a-f0-9]{64}$ ]] || {
        echo "Could not bind target table occupancy into reset approval." >&2
        return 1
    }
}

validate_target_reset_marker() {
    local marker now reset_epoch
    marker=$(target_reset_marker_path)
    require_owner_file "$marker" || {
        echo "Canonical target reset evidence is missing or unsafe." >&2
        return 1
    }
    jq -e --arg sha "$EXPECTED_SHA" '
      type == "object"
      and keys == ["completed_at","kind","post_reset_table_counts_sha256","release_sha","snapshot","version","writers"]
      and .version == 1 and .kind == "server-switch-target-reset"
      and .release_sha == $sha
      and (.completed_at | fromdateiso8601 | type == "number")
      and (.post_reset_table_counts_sha256 | test("^[a-f0-9]{64}$"))
      and .writers == "stopped"
      and (.snapshot | keys == ["cipher_sha256","file"])
      and (.snapshot.file | test("^server-switch-target-reset-[a-f0-9]{40}-[0-9]{8}_[0-9]{6}\\.dump\\.gpg$"))
      and (.snapshot.cipher_sha256 | test("^[a-f0-9]{64}$"))' "$marker" >/dev/null || {
        echo "Canonical target reset evidence is invalid." >&2
        return 1
    }
    now=$(date -u +%s)
    reset_epoch=$(jq -er '.completed_at | fromdateiso8601' "$marker")
    [ "$reset_epoch" -le "$now" ] && [ "$((now - reset_epoch))" -le 86400 ] || {
        echo "Canonical target reset evidence is stale or future-dated." >&2
        return 1
    }
    local snapshot_file snapshot_hash
    snapshot_file="${STATE_DIR}/$(jq -er '.snapshot.file' "$marker")"
    require_owner_file "$snapshot_file" || {
        echo "Encrypted pre-reset snapshot is missing or unsafe." >&2
        return 1
    }
    snapshot_hash=$(_backup_manifest_sha256 "$snapshot_file")
    [ "$snapshot_hash" = "$(jq -er '.snapshot.cipher_sha256' "$marker")" ] || {
        echo "Encrypted pre-reset snapshot does not match reset evidence." >&2
        return 1
    }
    [ "$(query_target_table_counts_sha256)" = "$(jq -er '.post_reset_table_counts_sha256' "$marker")" ] || {
        echo "Target table occupancy changed after the reset evidence was committed." >&2
        return 1
    }
}

compute_preflight_input_digest() {
    local environment_hash release_hash compose_hash wal_marker_hash checkpoint_hash runtime_identity reset_hash
    environment_hash=$(_backup_manifest_sha256 "${PROJECT_DIR}/.env")
    release_hash=$(_backup_manifest_sha256 "${STATE_DIR}/release-image-digests.json")
    compose_hash=$(_backup_manifest_sha256 "$COMPOSE_FILE")
    wal_marker_hash=$(_backup_manifest_sha256 "${STATE_DIR}/last-wal-archive.json")
    checkpoint_hash=none
    reset_hash=none
    if [ "$MODE" = restore-target ]; then
        checkpoint_hash=$(_backup_manifest_sha256 "$CHECKPOINT")
        reset_hash=$(_backup_manifest_sha256 "$(target_reset_marker_path)")
    elif [ "$MODE" = reset-target ]; then
        reset_hash="$TARGET_TABLE_COUNTS_SHA256"
    fi
    runtime_identity=$(
        local service container image
        for service in backend worker frontend; do
            container=$(docker compose -f "$COMPOSE_FILE" ps -aq "$service")
            image=$(docker inspect --format '{{.Image}}' "$container")
            printf '%s|%s|%s\n' "$service" "$container" "$image"
        done
    )
    {
        printf 'contract=server-switch-preflight-v3\nmode=%s\nrelease=%s\n' "$MODE" "$EXPECTED_SHA"
        printf 'no_real_data_approval=%s\n' "${NO_REAL_DATA_APPROVAL:-none}"
        printf 'environment=%s\nrelease_marker=%s\ncompose=%s\nwal_marker=%s\n' \
            "$environment_hash" "$release_hash" "$compose_hash" "$wal_marker_hash"
        printf 'checkpoint=%s\nprotected_media=%s\nset_id=%s\n' \
            "$checkpoint_hash" "$PROTECTED_MEDIA_PREFLIGHT_SHA256" "${set_id:-none}"
        printf 'target_reset=%s\n' "$reset_hash"
        printf '%s\n' "$runtime_identity"
    } | sha256sum | awk '{print $1}'
}

run_read_only_preflight() {
    require_repository_and_owner_state
    load_owner_environment
    if [ "$MODE" = restore-target ]; then
        require_target_secret_encryption_key
    fi
    for marker in \
        "${STATE_DIR}/deployed-sha" \
        "${STATE_DIR}/release-image-digests.json" \
        "${STATE_DIR}/last-wal-archive.json"; do
        require_owner_file "$marker" || {
            echo "Release/WAL attestation markers must be owner-owned, owner-only regular files." >&2
            return 1
        }
    done
    if [ "$MODE" = restore-target ]; then
        validate_target_reset_marker
    fi
    validate_release_digest_marker
    validate_runtime_release
    require_runtime_write_freeze
    validate_identity_schema_read_only
    validate_backup_signer_and_wal
    run_storage_read_only_preflight
    run_protected_media_read_only_preflight
    if [ "$MODE" = reset-target ]; then
        require_target_reset_candidate_read_only
        require_empty_target_stateful_volumes_read_only
    elif [ "$MODE" = restore-target ]; then
        validate_source_checkpoint_read_only
        require_restore_set_available_read_only
        require_empty_target_database
        require_empty_target_stateful_volumes_read_only
    fi
    PREFLIGHT_INPUT_DIGEST=$(compute_preflight_input_digest)
}

run_read_only_preflight
if [ "$MODE" = capture-source ]; then
    required_approval="capture-source:${EXPECTED_SHA}:${PREFLIGHT_INPUT_DIGEST}"
elif [ "$MODE" = reset-target ]; then
    required_approval="reset-target:${EXPECTED_SHA}:${PREFLIGHT_INPUT_DIGEST}"
else
    required_approval="restore-target:${EXPECTED_SHA}:${set_id}:${PREFLIGHT_INPUT_DIGEST}"
fi

if [ "$APPLY" != true ]; then
    echo "READ-ONLY PREFLIGHT PASSED: ${PREFLIGHT_INPUT_DIGEST}"
    echo "Approval token: ${required_approval}"
    exit 0
fi
if [ "$ACTION_TIME_APPROVAL" != "$required_approval" ]; then
    echo "Action-time approval token is required: ${required_approval}" >&2
    exit 1
fi
approved_preflight_digest="$PREFLIGHT_INPUT_DIGEST"
run_read_only_preflight
if [ "$PREFLIGHT_INPUT_DIGEST" != "$approved_preflight_digest" ]; then
    echo "Attested server-switch inputs changed after approval; rerun dry-run." >&2
    exit 1
fi

if [ "$MODE" = capture-source ]; then
    # The old origin must remain a complete pre-write rollback target. Move its
    # legacy manual/photo rows to the shared private object store before the
    # final checkpoint; the migration is idempotent and retains local plaintext.
    SOURCE_CAPTURE_STARTED=true
    docker compose -f "$COMPOSE_FILE" stop backend worker
    require_zero_app_sessions
    docker compose -f "$COMPOSE_FILE" run --rm --no-deps backend \
        npm run migrate:protected-media -- --dry-run --source-root /app/uploads
    docker compose -f "$COMPOSE_FILE" run --rm --no-deps backend \
        npm run migrate:protected-media -- --apply --source-root /app/uploads
    require_zero_app_sessions
    identity_action=$(invalidate_identity_sessions)
    identity_state=$(query_identity_session_state)
    identity_proof=$(jq -cn --argjson action "$identity_action" --argjson state "$identity_state" \
        '$action + $state')
    validate_identity_invalidation_proof <<< "$identity_proof" || {
        echo "Source identity/session invalidation proof is invalid." >&2
        exit 1
    }
    before_state=$(query_database_state)
    validate_database_state <<< "$before_state" || { echo "Source database state is invalid." >&2; exit 1; }

    BACKUP_KIND=predeploy "${SCRIPT_DIR}/backup.sh"

    require_zero_app_sessions
    after_state=$(query_database_state)
    validate_database_state <<< "$after_state" || { echo "Source database state is invalid after backup." >&2; exit 1; }
    if [ "$(jq -c 'del(.source_lsn)' <<< "$before_state")" != "$(jq -c 'del(.source_lsn)' <<< "$after_state")" ]; then
        echo "Source row counts or database write counters changed during the final backup; write freeze is not effective." >&2
        exit 1
    fi
    "${SCRIPT_DIR}/wal-archive.sh" --archive
    marker="${STATE_DIR}/last-backup.json"
    set_id=$(jq -er '.set_id | select(test("^predeploy_[0-9]{8}_[0-9]{6}$"))' "$marker")
    offsite=$(jq -er '.offsite_committed' "$marker")
    manifest_hash=$(jq -er '.manifest_sha256 | select(test("^[a-f0-9]{64}$"))' "$marker")
    [ "$offsite" = true ] || { echo "Final source backup was not committed off-site." >&2; exit 1; }
    manifest="${PROJECT_DIR}/backups/backup_${set_id}.manifest.json"
    signature="${manifest}.asc"
    [ "$(_backup_manifest_sha256 "$manifest")" = "$manifest_hash" ] || {
        echo "Final backup marker does not bind the local manifest." >&2
        exit 1
    }
    verify_exact_signature "$manifest" "$signature" "$BACKUP_SIGNING_FINGERPRINT" \
        || { echo "Final backup signature is invalid." >&2; exit 1; }

    checkpoint="${STATE_DIR}/server-switch-source-${set_id}.json"
    checkpoint_signature="${checkpoint}.asc"
    [ ! -e "$checkpoint" ] && [ ! -e "$checkpoint_signature" ] || {
        echo "Refusing to overwrite an existing source checkpoint." >&2
        exit 1
    }
    checkpoint_temp=$(mktemp "${STATE_DIR}/.server-switch-source.XXXXXX")
    jq -cn \
        --arg sha "$EXPECTED_SHA" --arg setId "$set_id" --arg manifestSha "$manifest_hash" \
        --arg capturedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --argjson state "$after_state" \
        --argjson identityProof "$identity_proof" \
        '{version:2,kind:"server-switch-source-checkpoint",release_sha:$sha,backup_set_id:$setId,
          backup_manifest_sha256:$manifestSha,captured_at:$capturedAt,write_mode:"blocked",
          source_lsn:$state.source_lsn,
          source_write_counters:{inserted:$state.tup_inserted,updated:$state.tup_updated,deleted:$state.tup_deleted},
          counts:($state|{companies,users,facilities,work_orders,documents,photos,admin_users,migration_rows}),
          identity_invalidation:$identityProof}' \
        > "$checkpoint_temp"
    chmod 600 "$checkpoint_temp"
    mv "$checkpoint_temp" "$checkpoint"
    sign_backup_manifest "$checkpoint" "$checkpoint_signature" "$BACKUP_SIGNING_FINGERPRINT"
    docker compose -f "$COMPOSE_FILE" up -d backend worker
    wait_for_local_readiness || { echo "Source did not return to blocked read readiness." >&2; exit 1; }
    require_runtime_write_freeze
    SOURCE_CAPTURE_COMPLETE=true
    echo "Signed source checkpoint committed: ${checkpoint}"
    echo "Keep the old origin write-blocked until rollback or retirement is explicitly approved."
    exit 0
fi

if [ "$MODE" = reset-target ]; then
    RESET_STARTED=true
    sudo -n systemctl stop neryth-monitor.timer neryth-monitor.service \
        neryth-wal-archive.timer neryth-wal-archive.service
    docker compose -f "$COMPOSE_FILE" stop backend worker
    require_zero_app_sessions
    require_empty_target_stateful_volumes

    [ -d "$PRIVATE_TEMP_ROOT" ] && [ ! -L "$PRIVATE_TEMP_ROOT" ] || {
        echo "Private target-reset temporary root is unsafe." >&2
        exit 1
    }
    RESTORE_TEMP_DIR=$(mktemp -d "${PRIVATE_TEMP_ROOT}/neryth-server-switch-restore.XXXXXX")
    chmod 700 "$RESTORE_TEMP_DIR"
    reset_timestamp=$(date -u +%Y%m%d_%H%M%S)
    reset_snapshot_name="server-switch-target-reset-${EXPECTED_SHA}-${reset_timestamp}.dump.gpg"
    reset_snapshot="${STATE_DIR}/${reset_snapshot_name}"
    [ ! -e "$reset_snapshot" ] && [ ! -L "$reset_snapshot" ] || {
        echo "Refusing to overwrite an existing target-reset snapshot." >&2
        exit 1
    }
    reset_snapshot_temp="${RESTORE_TEMP_DIR}/database.dump.gpg"
    docker compose -f "$COMPOSE_FILE" exec -T db \
        pg_dump -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" \
        --format=custom --no-owner --no-privileges \
        | gpg --batch --yes --trust-model always --encrypt \
            -r "${BACKUP_ENCRYPTION_FINGERPRINT}!" -o "$reset_snapshot_temp"
    [ -s "$reset_snapshot_temp" ] || {
        echo "Encrypted pre-reset database snapshot is empty." >&2
        exit 1
    }
    chmod 600 "$reset_snapshot_temp"
    if ! mv -n -- "$reset_snapshot_temp" "$reset_snapshot" || [ -e "$reset_snapshot_temp" ]; then
        echo "Target-reset snapshot destination appeared concurrently." >&2
        exit 1
    fi

    docker compose -f "$COMPOSE_FILE" exec -T db \
        psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d postgres \
        -v target_db="${POSTGRES_DB:-neryth}" -v target_owner="${POSTGRES_USER:-postgres}" <<'SQL'
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE datname = :'target_db' AND pid <> pg_backend_pid();
SELECT format('DROP DATABASE %I', :'target_db') \gexec
SELECT format('CREATE DATABASE %I OWNER %I TEMPLATE template0 ENCODING ''UTF8''', :'target_db', :'target_owner') \gexec
SQL

    MIGRATION_DATABASE_URL="postgresql://${POSTGRES_USER:-postgres}:${POSTGRES_PASSWORD_URL:-${POSTGRES_PASSWORD}}@db:5432/${POSTGRES_DB:-neryth}?schema=public"
    DIRECT_URL="$MIGRATION_DATABASE_URL" docker compose -f "$COMPOSE_FILE" run --rm --no-deps \
        -e DIRECT_URL backend npx prisma migrate deploy
    docker compose -f "$COMPOSE_FILE" exec -T db \
        psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" \
        -v app_user="${APP_DB_USER:-neryth_app}" <<'SQL'
TRUNCATE TABLE "platform_provider_signals", "platform_provider_incidents", "platform_provider_states" CASCADE;
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'app_user') \gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'app_user') \gexec
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', :'app_user') \gexec
SELECT format('GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO %I', :'app_user') \gexec
SELECT format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO %I', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO %I', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO %I', :'app_user') \gexec
SQL
    require_empty_target_database
    require_empty_target_stateful_volumes
    post_reset_counts=$(query_target_table_counts_sha256)
    [[ "$post_reset_counts" =~ ^[a-f0-9]{64}$ ]] || {
        echo "Target reset could not attest empty table counts." >&2
        exit 1
    }
    reset_snapshot_hash=$(_backup_manifest_sha256 "$reset_snapshot")
    reset_marker=$(target_reset_marker_path)
    [ ! -e "$reset_marker" ] && [ ! -L "$reset_marker" ] || {
        echo "Refusing to overwrite target reset evidence." >&2
        exit 1
    }
    reset_marker_temp=$(mktemp "${STATE_DIR}/.server-switch-target-reset.XXXXXX")
    jq -cn --arg sha "$EXPECTED_SHA" --arg completedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
        --arg snapshotFile "$reset_snapshot_name" --arg snapshotSha "$reset_snapshot_hash" \
        --arg postResetCounts "$post_reset_counts" \
        '{version:1,kind:"server-switch-target-reset",release_sha:$sha,completed_at:$completedAt,
          snapshot:{file:$snapshotFile,cipher_sha256:$snapshotSha},
          post_reset_table_counts_sha256:$postResetCounts,writers:"stopped"}' > "$reset_marker_temp"
    chmod 600 "$reset_marker_temp"
    if ! mv -n -- "$reset_marker_temp" "$reset_marker" || [ -e "$reset_marker_temp" ]; then
        rm -f -- "$reset_marker_temp"
        echo "Target reset evidence destination appeared concurrently." >&2
        exit 1
    fi
    RESET_COMPLETE=true
    echo "Target reset completed with an encrypted snapshot and zero domain state."
    echo "Application writers, monitor, and WAL schedules remain stopped for the signed restore."
    exit 0
fi

RESTORE_STARTED=true
docker compose -f "$COMPOSE_FILE" stop backend worker
require_zero_app_sessions
target_state=$(query_database_state)
validate_database_state <<< "$target_state" || { echo "Target database state is invalid." >&2; exit 1; }
require_empty_target_database || { echo "Target database is not empty; refusing a destructive server-switch restore." >&2; exit 1; }
require_empty_target_stateful_volumes

backup_root="${PROJECT_DIR}/backups"
db_cipher="${backup_root}/db_${set_id}.dump.gpg"
uploads_cipher="${backup_root}/uploads_${set_id}.tar.gz.gpg"
backup_manifest="${backup_root}/backup_${set_id}.manifest.json"
backup_signature="${backup_manifest}.asc"
for plaintext_artifact in \
    "${backup_root}/db_${set_id}.dump" "${backup_root}/uploads_${set_id}.tar.gz"; do
    if [ -e "$plaintext_artifact" ] || [ -L "$plaintext_artifact" ]; then
        echo "Persistent plaintext restore artifacts are forbidden on the server-switch target." >&2
        exit 1
    fi
done
if [ ! -f "$db_cipher" ] && [ ! -f "$uploads_cipher" ] && [ ! -f "$backup_manifest" ] && [ ! -f "$backup_signature" ]; then
    "${SCRIPT_DIR}/restore-offsite.sh" "$set_id" --ciphertext-only
fi
for artifact in "$db_cipher" "$uploads_cipher" "$backup_manifest" "$backup_signature"; do
    [ -f "$artifact" ] && [ ! -L "$artifact" ] || { echo "Verified encrypted restore set is incomplete." >&2; exit 1; }
done
checkpoint_manifest_hash=$(jq -er '.backup_manifest_sha256' "$CHECKPOINT")
[ "$(_backup_manifest_sha256 "$backup_manifest")" = "$checkpoint_manifest_hash" ] || {
    echo "Downloaded backup manifest does not match the signed source checkpoint." >&2
    exit 1
}
verify_backup_manifest "$backup_manifest" "$backup_signature" "$BACKUP_SIGNING_FINGERPRINT" \
    "$set_id" "$db_cipher" "$uploads_cipher"

[ -d "$PRIVATE_TEMP_ROOT" ] && [ ! -L "$PRIVATE_TEMP_ROOT" ] || {
    echo "Private restore temporary root is unsafe." >&2
    exit 1
}
RESTORE_TEMP_DIR=$(mktemp -d "${PRIVATE_TEMP_ROOT}/neryth-server-switch-restore.XXXXXX")
chmod 700 "$RESTORE_TEMP_DIR"
DB_TEMP="${RESTORE_TEMP_DIR}/database.dump"
UPLOADS_TEMP="${RESTORE_TEMP_DIR}/uploads.tar.gz"
gpg --batch --yes --output "$DB_TEMP" --decrypt "$db_cipher"
gpg --batch --yes --output "$UPLOADS_TEMP" --decrypt "$uploads_cipher"
chmod 600 "$DB_TEMP" "$UPLOADS_TEMP"
docker compose -f "$COMPOSE_FILE" exec -T db pg_restore --list < "$DB_TEMP" >/dev/null
tar -tzf "$UPLOADS_TEMP" | awk '
  BEGIN { count=0 }
  { count+=1; if ($0 != "app/uploads" && $0 != "app/uploads/" && index($0,"app/uploads/") != 1) exit 1;
    if ($0 ~ /^\// || $0 ~ /\/\//) exit 1; n=split($0,s,"/"); for(i=1;i<=n;i++) if(s[i]==".." || s[i]==".") exit 1 }
  END { if(count==0) exit 1 }' || { echo "Uploads archive path policy failed." >&2; exit 1; }
tar -tvzf "$UPLOADS_TEMP" | awk '{ if (substr($1,1,1) != "-" && substr($1,1,1) != "d") exit 1 }' || {
    echo "Uploads archive contains an unsafe entry type." >&2
    exit 1
}

docker compose -f "$COMPOSE_FILE" exec -T db \
    pg_restore -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" \
    --clean --if-exists --exit-on-error --no-owner < "$DB_TEMP"

MIGRATION_DATABASE_URL="postgresql://${POSTGRES_USER:-postgres}:${POSTGRES_PASSWORD_URL:-${POSTGRES_PASSWORD}}@db:5432/${POSTGRES_DB:-neryth}?schema=public"
DIRECT_URL="$MIGRATION_DATABASE_URL" docker compose -f "$COMPOSE_FILE" run --rm --no-deps \
    -e DIRECT_URL backend npx prisma migrate deploy

# pg_restore --no-owner intentionally restores provider-managed pg-boss objects
# as the database owner. Re-bind only the isolated pgboss namespace to the
# unprivileged application role so pg-boss can apply its own version upgrades;
# tenant tables and the public schema keep their existing ownership boundary.
docker compose -f "$COMPOSE_FILE" exec -T db \
    psql --no-psqlrc -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" \
    -v app_user="${APP_DB_USER:-neryth_app}" <<'SQL'
SELECT format('ALTER SCHEMA %I OWNER TO %I', n.nspname, :'app_user')
FROM pg_namespace n WHERE n.nspname = 'pgboss' \gexec
SELECT format('ALTER TABLE %I.%I OWNER TO %I', n.nspname, c.relname, :'app_user')
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'pgboss' AND c.relkind IN ('r', 'p') ORDER BY c.relname \gexec
SELECT format('ALTER SEQUENCE %I.%I OWNER TO %I', n.nspname, c.relname, :'app_user')
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'pgboss' AND c.relkind = 'S' ORDER BY c.relname \gexec
SELECT format('ALTER FUNCTION %I.%I(%s) OWNER TO %I', n.nspname, p.proname,
              pg_get_function_identity_arguments(p.oid), :'app_user')
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'pgboss' ORDER BY p.proname, p.oid \gexec
SELECT format('ALTER TYPE %I.%I OWNER TO %I', n.nspname, t.typname, :'app_user')
FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
WHERE n.nspname = 'pgboss' AND t.typtype IN ('e', 'd') ORDER BY t.typname \gexec
SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'pgboss') OR EXISTS (
    SELECT 1 FROM (
      SELECT n.nspowner AS owner_oid FROM pg_namespace n WHERE n.nspname = 'pgboss'
      UNION ALL
      SELECT c.relowner FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'pgboss' AND c.relkind IN ('r', 'p', 'S')
      UNION ALL
      SELECT p.proowner FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'pgboss'
      UNION ALL
      SELECT t.typowner FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'pgboss' AND t.typtype IN ('e', 'd')
    ) owned JOIN pg_roles r ON r.oid = owned.owner_oid
    WHERE r.rolname <> :'app_user'
  ) THEN 1 ELSE 0 END AS pgboss_owner_mismatch \gset
\if :pgboss_owner_mismatch
\echo 'pgboss ownership repair did not converge'
\quit 1
\endif
SQL

# The restored tables are still unreachable by application writers here. Use
# the same owner credential as Prisma migrations, encrypt every legacy secret
# in one locked transaction, and require a machine-verifiable zero-plaintext
# proof before any backend/worker activation or target evidence signing.
secret_migration_output=$(
    DATABASE_URL="$MIGRATION_DATABASE_URL" DIRECT_URL="$MIGRATION_DATABASE_URL" \
        docker compose -f "$COMPOSE_FILE" run --rm --no-deps \
        -e DATABASE_URL -e DIRECT_URL -e SECRET_ENCRYPTION_KEY backend \
        npm run migrate:encrypt-existing-secrets
)
secret_migration_summary=$(awk 'NF { line = $0 } END { print line }' <<< "$secret_migration_output")
jq -e '
  .version == 1 and .kind == "existing-secret-encryption"
  and ([.externalIntegrationsEncrypted,.webhookSubscriptionsEncrypted]
       | all(type == "number" and . >= 0 and floor == .))
  and .plaintextRemaining == 0' <<< "$secret_migration_summary" >/dev/null || {
    echo "Existing-secret encryption migration did not prove zero plaintext rows." >&2
    exit 1
}

docker compose -f "$COMPOSE_FILE" run --rm --no-deps --entrypoint /bin/sh backend \
    -ec 'tar xzf - -C /' < "$UPLOADS_TEMP"
docker compose -f "$COMPOSE_FILE" run --rm --no-deps backend \
    npm run migrate:protected-media -- --apply --source-root /app/uploads

restored_state=$(query_database_state)
validate_database_state <<< "$restored_state" || { echo "Restored database state is invalid." >&2; exit 1; }
expected_counts=$(jq -c '.counts' "$CHECKPOINT")
actual_counts=$(jq -c '{companies,users,facilities,work_orders,documents,photos,admin_users,migration_rows}' <<< "$restored_state")
if [ "$actual_counts" != "$expected_counts" ]; then
    echo "Restored database counts do not match the signed source checkpoint." >&2
    exit 1
fi
expected_identity=$(jq -c '.identity_invalidation' "$CHECKPOINT")
restored_identity=$(query_identity_session_state)
if ! verify_restored_identity_invalidation "$expected_identity" "$restored_identity"; then
    echo "Restored target did not preserve the source access/session invalidation boundary." >&2
    exit 1
fi
docker compose -f "$COMPOSE_FILE" exec -T db psql -U "${POSTGRES_USER:-postgres}" \
    -d "${POSTGRES_DB:-neryth}" -Atqc \
    "SELECT extname FROM pg_extension WHERE extname IN ('vector','pgcrypto') ORDER BY extname;" \
    | grep -Fxq vector || { echo "Required vector extension is unavailable after restore." >&2; exit 1; }

docker compose -f "$COMPOSE_FILE" up -d backend worker
wait_for_local_readiness || { echo "Restored target did not become ready while write-blocked." >&2; exit 1; }
RESTORE_RUNTIME_PHASE=post-restore
require_runtime_write_freeze

TARGET_EVIDENCE="${STATE_DIR}/server-switch-target-${set_id}.json"
evidence_signature="${TARGET_EVIDENCE}.asc"
TARGET_EVIDENCE_DIGEST="${TARGET_EVIDENCE}.sha256"
[ ! -e "$TARGET_EVIDENCE" ] && [ ! -e "$evidence_signature" ] \
    && [ ! -e "$TARGET_EVIDENCE_DIGEST" ] || {
    echo "Refusing to overwrite target restore evidence." >&2
    exit 1
}
evidence_temp=$(mktemp "${STATE_DIR}/.server-switch-target.XXXXXX")
jq -cn --arg sha "$EXPECTED_SHA" --arg sourceSha "$SOURCE_RELEASE_SHA" --arg setId "$set_id" \
    --arg checkpointSha "$(_backup_manifest_sha256 "$CHECKPOINT")" \
    --arg manifestSha "$checkpoint_manifest_hash" \
    --arg evidenceFingerprint "$RELEASE_EVIDENCE_FINGERPRINT" \
    --arg restoredAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --argjson counts "$expected_counts" \
    --argjson identityProof "$restored_identity" --argjson secretEncryption "$secret_migration_summary" \
    '{version:4,kind:"server-switch-target-restore",release_sha:$sha,source_release_sha:$sourceSha,backup_set_id:$setId,
      source_checkpoint_sha256:$checkpointSha,source_backup_manifest_sha256:$manifestSha,
      evidence_signing_requirement:{scheme:"openpgp-detached",fingerprint:$evidenceFingerprint},
      restored_at:$restoredAt,write_mode:"blocked",counts:$counts,
      identity_invalidation:{access_tokens:"security_version_epoch_verified",
        refresh_tokens:"zero_active",device_sessions:"zero_active",admin_sessions:"zero_active",
        counts_and_epoch_hash:$identityProof},
      existing_secret_encryption:$secretEncryption,
      protected_media_migration:"passed",application_readiness:"passed"}' > "$evidence_temp"
chmod 600 "$evidence_temp"
if ! mv -n -- "$evidence_temp" "$TARGET_EVIDENCE" || [ -e "$evidence_temp" ]; then
    rm -f -- "$evidence_temp"
    echo "Target restore evidence destination appeared concurrently." >&2
    exit 1
fi
TARGET_EVIDENCE_CREATED=true
evidence_hash=$(_backup_manifest_sha256 "$TARGET_EVIDENCE")
digest_temp=$(mktemp "${STATE_DIR}/.server-switch-target-digest.XXXXXX")
printf '%s  %s\n' "$evidence_hash" "$(basename -- "$TARGET_EVIDENCE")" > "$digest_temp"
chmod 600 "$digest_temp"
if ! mv -n -- "$digest_temp" "$TARGET_EVIDENCE_DIGEST" || [ -e "$digest_temp" ]; then
    rm -f -- "$digest_temp"
    echo "Target restore evidence digest destination appeared concurrently." >&2
    exit 1
fi
TARGET_EVIDENCE_DIGEST_CREATED=true
RESTORE_COMPLETE=true
echo "Target restore verified; external release-evidence signature required: ${TARGET_EVIDENCE}"
echo "Verify ${TARGET_EVIDENCE_DIGEST}, sign the JSON with the pinned release-evidence key on the trusted runner, then return its owner-only .asc sibling."
echo "Writes remain blocked. DNS cutover still requires a separate explicit approval."
