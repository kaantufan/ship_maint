#!/usr/bin/env bash
# Create a signed final source checkpoint or restore that exact checkpoint onto
# an empty, write-blocked target. This script never changes DNS or enables writes.

set +x +v
unset PS4
set -euo pipefail
umask 077
unset BASH_ENV ENV CDPATH GLOBIGNORE NODE_OPTIONS NODE_PATH LD_PRELOAD \
    DYLD_INSERT_LIBRARIES DYLD_LIBRARY_PATH
ORIGINAL_ARGUMENTS=("$@")

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
# shellcheck source=scripts/lib/load-env-file-without-eval.sh
source "${SCRIPT_DIR}/lib/load-env-file-without-eval.sh"
COMPOSE_FILE="${PROJECT_DIR}/docker-compose.prod.yml"
STATE_DIR="${NERYTH_STATE_DIR:-${HOME}/.local/state/neryth}"
MODE=""
EXPECTED_SHA=""
CHECKPOINT=""
APPLY=false
RESTORE_STARTED=false
RESTORE_COMPLETE=false
SOURCE_CAPTURE_STARTED=false
SOURCE_CAPTURE_COMPLETE=false
DB_TEMP=""
UPLOADS_TEMP=""
SOURCE_SCHEMA_PREFLIGHT=""
DOCKER_AUTHORITY_PREFLIGHT=""
DOCKER_AUTHORITY_ENV_BOUND=false
NERYTH_DOCKER_HOST='unix:///var/run/docker.sock'
OWNER_MAC_ACK_SLEEP_COMMAND=/bin/sleep
FINAL_BACKUP_SET_ID=""
FINAL_BACKUP_MANIFEST_SHA256=""
# Authorization must arrive in the invoking process. A stale value persisted in
# production .env is deliberately ignored as an action-time approval.
ACTION_TIME_APPROVAL="${SERVER_SWITCH_DB_TRANSFER_APPROVAL:-}"

usage() {
    cat <<'USAGE'
Usage:
  server-switch-db-transfer.sh --capture-source --expected-sha <40hex> [--apply]
  server-switch-db-transfer.sh --restore-target --expected-sha <40hex> --checkpoint <absolute.json> [--apply]

Without --apply the command performs the full read-only production preflight
and prints an attested action-time approval token.
USAGE
}

sha256_stdin() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum | awk '{print tolower($1)}'
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 | awk '{print tolower($1)}'
    else
        echo "sha256sum or shasum is required." >&2
        return 1
    fi
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --capture-source) MODE="capture-source" ;;
        --restore-target) MODE="restore-target" ;;
        --expected-sha) EXPECTED_SHA="${2:-}"; shift ;;
        --checkpoint) CHECKPOINT="${2:-}"; shift ;;
        --apply) APPLY=true ;;
        -h|--help) usage; exit 0 ;;
        *) usage >&2; exit 2 ;;
    esac
    shift
done

if [ "$MODE" != capture-source ] && [ "$MODE" != restore-target ]; then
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
if [ -n "${NERYTH_SERVER_SWITCH_FINALIZE:-}" ]; then
    [ "$NERYTH_SERVER_SWITCH_FINALIZE" = v1 ] \
        && [ "$MODE" = capture-source ] && [ "$APPLY" = true ] || {
            echo "Invalid server-switch finalization authority." >&2
            exit 1
        }
    /usr/bin/node "${SCRIPT_DIR}/lib/owner-mac-recovery-contract.cjs" \
        verify-inherited-backup-lock >/dev/null
    SOURCE_CAPTURE_STARTED=true
fi

require_repository_and_owner_state() {
    local actual_sha env_mode env_uid state_mode state_uid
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
    load_env_file_without_eval "${PROJECT_DIR}/.env" \
        'STATE_DIR NERYTH_STATE_DIR MODE EXPECTED_SHA CHECKPOINT APPLY RESTORE_STARTED RESTORE_COMPLETE SOURCE_CAPTURE_STARTED SOURCE_CAPTURE_COMPLETE DB_TEMP UPLOADS_TEMP SOURCE_SCHEMA_PREFLIGHT ACTION_TIME_APPROVAL SERVER_SWITCH_DB_TRANSFER_APPROVAL DOCKER_AUTHORITY_PREFLIGHT DOCKER_AUTHORITY_ENV_BOUND NERYTH_DOCKER_HOST OWNER_MAC_ACK_SLEEP_COMMAND FINAL_BACKUP_SET_ID FINAL_BACKUP_MANIFEST_SHA256 NERYTH_SERVER_SWITCH_FINALIZE NERYTH_SERVER_SWITCH_BEFORE_STATE NERYTH_SERVER_SWITCH_FROZEN_SCHEMA NERYTH_SERVER_SWITCH_IDENTITY_PROOF NERYTH_SERVER_SWITCH_SET_ID NERYTH_SERVER_SWITCH_MANIFEST_SHA256 NERYTH_SERVER_SWITCH_APPROVED_PREFLIGHT_DIGEST NERYTH_SERVER_SWITCH_DOCKER_AUTHORITY NERYTH_SERVER_SWITCH_PROTECTED_MEDIA_SHA256 approved_preflight_digest PREFLIGHT_INPUT_DIGEST PROTECTED_MEDIA_PREFLIGHT_SHA256 required_approval set_id'
    if [ "$DOCKER_AUTHORITY_ENV_BOUND" = false ]; then
        if [ -n "${DOCKER_HOST:-}" ] || [ -n "${DOCKER_CONTEXT:-}" ] || [ -n "${DOCKER_CONFIG:-}" ]; then
            echo "Ambient Docker routing variables are forbidden for server switch." >&2
            return 1
        fi
        DOCKER_AUTHORITY_ENV_BOUND=true
    elif [ "${DOCKER_HOST:-}" != "$NERYTH_DOCKER_HOST" ] \
        || [ -n "${DOCKER_CONTEXT:-}" ] || [ -n "${DOCKER_CONFIG:-}" ]; then
        echo "Docker routing authority changed during server switch." >&2
        return 1
    fi
    export DOCKER_HOST="$NERYTH_DOCKER_HOST"
    unset DOCKER_CONTEXT DOCKER_CONFIG
    if [ "${CUTOVER_WRITE_MODE:-}" != blocked ]; then
        echo "CUTOVER_WRITE_MODE must be blocked on this host." >&2
        return 1
    fi
    if [ "${CUTOVER_CONTROL_PLANE_COMMISSIONING:-false}" != false ]; then
        echo "CUTOVER_CONTROL_PLANE_COMMISSIONING must be false during database transfer." >&2
        return 1
    fi
    [[ "${APP_DB_USER:-neryth_app}" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || {
        echo "APP_DB_USER is unsafe for database-session verification." >&2
        return 1
    }
    local required
    for required in curl docker flock git gpg jq tar; do
        command -v "$required" >/dev/null 2>&1 || {
            echo "${required} is required." >&2
            return 1
        }
    done
    if [ "${BACKUP_OFFSITE_MODE:-}" = b2 ] && ! command -v rclone >/dev/null 2>&1; then
        echo "rclone is required." >&2
        return 1
    fi
    [ -x "$OWNER_MAC_ACK_SLEEP_COMMAND" ] || {
        echo "The fixed owner-Mac acknowledgement sleep command is unavailable." >&2
        return 1
    }
    if ! command -v sha256sum >/dev/null 2>&1 \
        && ! command -v shasum >/dev/null 2>&1; then
        echo "sha256sum or shasum is required." >&2
        return 1
    fi
}

query_docker_authority() {
    local authority
    authority=$(docker info --format '{{json .}}') || return 1
    authority=$(jq -ceS '
      if (type == "object"
          and (.ID | type == "string" and length > 0)
          and (.Name | type == "string" and length > 0)
          and (.ServerVersion | type == "string" and test("^[0-9]+\\.[0-9]+\\.[0-9]+"))
          and .OSType == "linux"
          and (.Architecture == "x86_64" or .Architecture == "amd64")
          and (.DockerRootDir | type == "string" and startswith("/"))
          and (.SecurityOptions | type == "array"))
      then {ID,Name,ServerVersion,OSType,Architecture,DockerRootDir,
            SecurityOptions:(.SecurityOptions | sort)}
      else error("invalid Docker authority") end' <<< "$authority") || {
        echo "Docker daemon authority is invalid or not the expected Linux amd64 locus." >&2
        return 1
    }
    printf '%s' "${NERYTH_DOCKER_HOST}|${authority}" | sha256_stdin
}

assert_docker_authority_unchanged() {
    local current
    current=$(query_docker_authority) || return 1
    [ -n "$DOCKER_AUTHORITY_PREFLIGHT" ] && [ "$current" = "$DOCKER_AUTHORITY_PREFLIGHT" ] || {
        echo "Docker daemon authority changed during the server switch." >&2
        return 1
    }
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
    local probe
    require_runtime_write_freeze_configuration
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

require_runtime_write_freeze_configuration() {
    local service env_count commissioning_count
    for service in backend worker; do
        env_count=$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' \
            "$(docker compose -f "$COMPOSE_FILE" ps -aq "$service")" \
            | grep -Fxc 'CUTOVER_WRITE_MODE=blocked' || true)
        [ "$env_count" -eq 1 ] || {
            echo "${service} runtime is not exactly write-blocked." >&2
            return 1
        }
        commissioning_count=$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' \
            "$(docker compose -f "$COMPOSE_FILE" ps -aq "$service")" \
            | grep -Fxc 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false' || true)
        [ "$commissioning_count" -eq 1 ] || {
            echo "${service} runtime still permits control-plane commissioning." >&2
            return 1
        }
    done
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
    [ -z "$DB_TEMP" ] || rm -f -- "$DB_TEMP"
    [ -z "$UPLOADS_TEMP" ] || rm -f -- "$UPLOADS_TEMP"
    if [ "$SOURCE_CAPTURE_STARTED" = true ] && [ "$SOURCE_CAPTURE_COMPLETE" != true ]; then
        docker compose -f "$COMPOSE_FILE" stop backend worker >/dev/null 2>&1 || true
        echo "Source capture did not complete; source writes remain blocked and application writers are stopped." >&2
    fi
    if [ "$RESTORE_STARTED" = true ] && [ "$RESTORE_COMPLETE" != true ]; then
        docker compose -f "$COMPOSE_FILE" stop backend worker >/dev/null 2>&1 || true
        echo "Target restore did not complete; target writes remain blocked and application writers are stopped." >&2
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

query_database_schema_fingerprint() {
    local schema_sql catalog_json catalog_sha
    schema_sql=$(cat <<'SQL'
WITH
extension_rows AS (
  SELECT e.extname AS k1,
         jsonb_build_object('name', e.extname, 'schema', n.nspname, 'version', e.extversion) AS value
  FROM pg_catalog.pg_extension e
  JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
),
enum_rows AS (
  SELECT n.nspname AS k1, t.typname AS k2, e.enumsortorder AS k3,
         jsonb_build_object('schema', n.nspname, 'type', t.typname,
                            'label', e.enumlabel, 'sortOrder', e.enumsortorder) AS value
  FROM pg_catalog.pg_type t
  JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
  JOIN pg_catalog.pg_enum e ON e.enumtypid = t.oid
  WHERE n.nspname = 'public'
),
table_rows AS (
  SELECT n.nspname AS k1, c.relname AS k2,
         jsonb_build_object('schema', n.nspname, 'table', c.relname,
                            'kind', c.relkind, 'persistence', c.relpersistence,
                            'rowSecurity', c.relrowsecurity,
                            'forceRowSecurity', c.relforcerowsecurity) AS value
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
),
column_rows AS (
  SELECT n.nspname AS k1, c.relname AS k2, a.attnum AS k3,
         jsonb_build_object('schema', n.nspname, 'table', c.relname,
                            'position', a.attnum, 'name', a.attname,
                            'type', pg_catalog.format_type(a.atttypid, a.atttypmod),
                            'notNull', a.attnotnull, 'identity', a.attidentity,
                            'generated', a.attgenerated,
                            'default', CASE WHEN d.oid IS NULL THEN NULL
                                            ELSE pg_catalog.pg_get_expr(d.adbin, d.adrelid, false) END,
                            'collation', CASE WHEN a.attcollation = 0 THEN NULL
                                              ELSE cn.nspname || '.' || co.collname END) AS value
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  LEFT JOIN pg_catalog.pg_collation co ON co.oid = a.attcollation
  LEFT JOIN pg_catalog.pg_namespace cn ON cn.oid = co.collnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
    AND a.attnum > 0 AND NOT a.attisdropped
),
sequence_rows AS (
  SELECT n.nspname AS k1, c.relname AS k2,
         jsonb_build_object('schema', n.nspname, 'sequence', c.relname,
                            'type', pg_catalog.format_type(s.seqtypid, NULL),
                            'start', s.seqstart, 'increment', s.seqincrement,
                            'minimum', s.seqmin, 'maximum', s.seqmax,
                            'cache', s.seqcache, 'cycle', s.seqcycle) AS value
  FROM pg_catalog.pg_sequence s
  JOIN pg_catalog.pg_class c ON c.oid = s.seqrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
),
index_rows AS (
  SELECT n.nspname AS k1, tc.relname AS k2, ic.relname AS k3,
         jsonb_build_object('schema', n.nspname, 'table', tc.relname,
                            'index', ic.relname, 'unique', i.indisunique,
                            'primary', i.indisprimary, 'valid', i.indisvalid,
                            'ready', i.indisready,
                            'definition', pg_catalog.pg_get_indexdef(i.indexrelid, 0, false)) AS value
  FROM pg_catalog.pg_index i
  JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
  JOIN pg_catalog.pg_class tc ON tc.oid = i.indrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = tc.relnamespace
  WHERE n.nspname = 'public'
),
constraint_rows AS (
  SELECT n.nspname AS k1, c.relname AS k2, con.conname AS k3,
         jsonb_build_object('schema', n.nspname, 'table', c.relname,
                            'constraint', con.conname, 'type', con.contype,
                            'deferrable', con.condeferrable,
                            'initiallyDeferred', con.condeferred,
                            'validated', con.convalidated,
                            'definition', pg_catalog.pg_get_constraintdef(con.oid, false)) AS value
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
),
routine_rows AS (
  SELECT n.nspname AS k1, p.proname AS k2,
         pg_catalog.pg_get_function_identity_arguments(p.oid) AS k3,
         jsonb_build_object('schema', n.nspname, 'name', p.proname,
                            'identityArguments', pg_catalog.pg_get_function_identity_arguments(p.oid),
                            'kind', p.prokind, 'owner', pg_catalog.pg_get_userbyid(p.proowner),
                            'securityDefiner', p.prosecdef, 'leakproof', p.proleakproof,
                            'strict', p.proisstrict, 'volatility', p.provolatile,
                            'parallel', p.proparallel, 'acl', COALESCE(p.proacl::text, ''),
                            'configuration', COALESCE(to_jsonb(p.proconfig), '[]'::jsonb),
                            'definition', pg_catalog.pg_get_functiondef(p.oid)) AS value
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p')
),
trigger_rows AS (
  SELECT n.nspname AS k1, c.relname AS k2, t.tgname AS k3,
         jsonb_build_object('schema', n.nspname, 'table', c.relname,
                            'name', t.tgname, 'enabled', t.tgenabled,
                            'definition', pg_catalog.pg_get_triggerdef(t.oid, false)) AS value
  FROM pg_catalog.pg_trigger t
  JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND NOT t.tgisinternal
),
policy_rows AS (
  SELECT n.nspname AS k1, c.relname AS k2, p.polname AS k3,
         jsonb_build_object('schema', n.nspname, 'table', c.relname,
                            'name', p.polname, 'permissive', p.polpermissive,
                            'command', p.polcmd,
                            'roles', COALESCE((SELECT jsonb_agg(pg_catalog.pg_get_userbyid(role_oid)
                                                               ORDER BY pg_catalog.pg_get_userbyid(role_oid))
                                               FROM unnest(p.polroles) AS role_oid), '[]'::jsonb),
                            'using', CASE WHEN p.polqual IS NULL THEN NULL
                                          ELSE pg_catalog.pg_get_expr(p.polqual, p.polrelid, false) END,
                            'withCheck', CASE WHEN p.polwithcheck IS NULL THEN NULL
                                              ELSE pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid, false) END) AS value
  FROM pg_catalog.pg_policy p
  JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
),
view_rows AS (
  SELECT n.nspname AS k1, c.relname AS k2,
         jsonb_build_object('schema', n.nspname, 'name', c.relname,
                            'kind', c.relkind, 'definition', pg_catalog.pg_get_viewdef(c.oid, false)) AS value
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')
),
relation_authority_rows AS (
  SELECT n.nspname AS k1, c.relname AS k2,
         jsonb_build_object('schema', n.nspname, 'relation', c.relname,
                            'kind', c.relkind, 'owner', pg_catalog.pg_get_userbyid(c.relowner),
                            'acl', COALESCE(c.relacl::text, '')) AS value
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
),
schema_rows AS (
  SELECT n.nspname AS k1,
         jsonb_build_object('schema', n.nspname,
                            'owner', pg_catalog.pg_get_userbyid(n.nspowner),
                            'acl', COALESCE(n.nspacl::text, '')) AS value
  FROM pg_catalog.pg_namespace n
  WHERE n.nspname = 'public'
),
default_acl_rows AS (
  SELECT pg_catalog.pg_get_userbyid(d.defaclrole) AS k1,
         COALESCE(n.nspname, '') AS k2, d.defaclobjtype AS k3,
         jsonb_build_object('owner', pg_catalog.pg_get_userbyid(d.defaclrole),
                            'schema', n.nspname, 'objectType', d.defaclobjtype,
                            'acl', COALESCE(d.defaclacl::text, '')) AS value
  FROM pg_catalog.pg_default_acl d
  LEFT JOIN pg_catalog.pg_namespace n ON n.oid = d.defaclnamespace
  WHERE n.nspname = 'public' OR d.defaclnamespace = 0
),
role_rows AS (
  SELECT r.rolname AS k1,
         jsonb_build_object('name', r.rolname, 'superuser', r.rolsuper,
                            'inherit', r.rolinherit, 'createRole', r.rolcreaterole,
                            'createDb', r.rolcreatedb, 'canLogin', r.rolcanlogin,
                            'replication', r.rolreplication, 'bypassRls', r.rolbypassrls,
                            'connectionLimit', r.rolconnlimit,
                            'validUntil', COALESCE(r.rolvaliduntil::text, '')) AS value
  FROM pg_catalog.pg_roles r
  WHERE r.rolname !~ '^pg_'
),
role_membership_rows AS (
  SELECT parent.rolname AS k1, member.rolname AS k2, grantor.rolname AS k3,
         jsonb_build_object('role', parent.rolname, 'member', member.rolname,
                            'grantor', grantor.rolname, 'adminOption', m.admin_option,
                            'inheritOption', m.inherit_option,
                            'setOption', m.set_option) AS value
  FROM pg_catalog.pg_auth_members m
  JOIN pg_catalog.pg_roles parent ON parent.oid = m.roleid
  JOIN pg_catalog.pg_roles member ON member.oid = m.member
  JOIN pg_catalog.pg_roles grantor ON grantor.oid = m.grantor
  WHERE parent.rolname !~ '^pg_' OR member.rolname !~ '^pg_'
)
SELECT jsonb_build_object(
  'contract', 'neryth-schema-fingerprint-v2',
  'serverVersionNum', current_setting('server_version_num')::integer,
  'extensions', COALESCE((SELECT jsonb_agg(value ORDER BY k1) FROM extension_rows), '[]'::jsonb),
  'enums', COALESCE((SELECT jsonb_agg(value ORDER BY k1, k2, k3) FROM enum_rows), '[]'::jsonb),
  'tables', COALESCE((SELECT jsonb_agg(value ORDER BY k1, k2) FROM table_rows), '[]'::jsonb),
  'columns', COALESCE((SELECT jsonb_agg(value ORDER BY k1, k2, k3) FROM column_rows), '[]'::jsonb),
  'sequences', COALESCE((SELECT jsonb_agg(value ORDER BY k1, k2) FROM sequence_rows), '[]'::jsonb),
  'indexes', COALESCE((SELECT jsonb_agg(value ORDER BY k1, k2, k3) FROM index_rows), '[]'::jsonb),
  'constraints', COALESCE((SELECT jsonb_agg(value ORDER BY k1, k2, k3) FROM constraint_rows), '[]'::jsonb),
  'routines', COALESCE((SELECT jsonb_agg(value ORDER BY k1, k2, k3) FROM routine_rows), '[]'::jsonb),
  'triggers', COALESCE((SELECT jsonb_agg(value ORDER BY k1, k2, k3) FROM trigger_rows), '[]'::jsonb),
  'policies', COALESCE((SELECT jsonb_agg(value ORDER BY k1, k2, k3) FROM policy_rows), '[]'::jsonb),
  'views', COALESCE((SELECT jsonb_agg(value ORDER BY k1, k2) FROM view_rows), '[]'::jsonb),
  'relationAuthorities', COALESCE((SELECT jsonb_agg(value ORDER BY k1, k2) FROM relation_authority_rows), '[]'::jsonb),
  'schemas', COALESCE((SELECT jsonb_agg(value ORDER BY k1) FROM schema_rows), '[]'::jsonb),
  'defaultAcls', COALESCE((SELECT jsonb_agg(value ORDER BY k1, k2, k3) FROM default_acl_rows), '[]'::jsonb),
  'roles', COALESCE((SELECT jsonb_agg(value ORDER BY k1) FROM role_rows), '[]'::jsonb),
  'roleMemberships', COALESCE((SELECT jsonb_agg(value ORDER BY k1, k2, k3) FROM role_membership_rows), '[]'::jsonb)
)::text;
SQL
)
    catalog_json=$(docker compose -f "$COMPOSE_FILE" exec -T db \
        psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-neryth}" \
        -Atqc "$schema_sql")
    jq -e '
      type == "object"
      and .contract == "neryth-schema-fingerprint-v2"
      and (.serverVersionNum | type == "number" and . >= 160000 and floor == .)
      and ([.extensions,.enums,.tables,.columns,.sequences,.indexes,.constraints,
            .routines,.triggers,.policies,.views,.relationAuthorities,.schemas,
            .defaultAcls,.roles,.roleMemberships]
           | all(type == "array"))' <<< "$catalog_json" >/dev/null || {
        echo "Database schema fingerprint catalog is invalid." >&2
        return 1
    }
    catalog_sha=$(printf '%s' "$catalog_json" | sha256_stdin)
    jq -cn --arg sha "$catalog_sha" --argjson catalog "$catalog_json" '
      {version:2,sha256:$sha,server_version_num:$catalog.serverVersionNum,
       object_counts:{extensions:($catalog.extensions|length),enums:($catalog.enums|length),
         tables:($catalog.tables|length),columns:($catalog.columns|length),
         sequences:($catalog.sequences|length),indexes:($catalog.indexes|length),
         constraints:($catalog.constraints|length),routines:($catalog.routines|length),
         triggers:($catalog.triggers|length),policies:($catalog.policies|length),
         views:($catalog.views|length),relation_authorities:($catalog.relationAuthorities|length),
         schemas:($catalog.schemas|length),default_acls:($catalog.defaultAcls|length),
         roles:($catalog.roles|length),role_memberships:($catalog.roleMemberships|length)}}'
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
        | sha256_stdin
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
    local ready=false
    for _attempt in $(seq 1 24); do
        if curl --fail --silent --show-error --max-time 5 http://127.0.0.1/api/health/ready >/dev/null; then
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
        'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --no-auth-warning DBSIZE')
    [[ "$redis_size" =~ ^[0-9]+$ ]] && [ "$redis_size" -eq 0 ] || {
        echo "Target Redis contains state; refusing destructive restore." >&2
        return 1
    }
}

require_empty_target_stateful_volumes_read_only() {
    docker compose -f "$COMPOSE_FILE" exec -T backend /bin/sh -ec \
        'test -z "$(find /app/uploads -mindepth 1 -print -quit)"' || {
            echo "Target uploads volume is not empty." >&2
            return 1
        }
    local redis_size
    redis_size=$(docker compose -f "$COMPOSE_FILE" exec -T redis /bin/sh -ec \
        'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --no-auth-warning DBSIZE')
    [[ "$redis_size" =~ ^[0-9]+$ ]] && [ "$redis_size" -eq 0 ] || {
        echo "Target Redis contains state; refusing destructive restore." >&2
        return 1
    }
}

verify_exact_signature() {
    local signed_file="$1" signature_file="$2" status count fingerprint expected_fingerprint
    status=$(gpg --batch --status-fd=1 --verify "$signature_file" "$signed_file" 2>/dev/null) || return 1
    count=$(awk '$2 == "VALIDSIG" { count += 1 } END { print count + 0 }' <<< "$status")
    fingerprint=$(awk '$2 == "VALIDSIG" { print toupper($3) }' <<< "$status")
    expected_fingerprint=$(printf '%s' "$BACKUP_SIGNING_FINGERPRINT" | tr '[:lower:]' '[:upper:]')
    [ "$count" -eq 1 ] && [ "$fingerprint" = "$expected_fingerprint" ]
}

require_owner_file() {
    local candidate="$1" mode uid
    [ -f "$candidate" ] && [ ! -L "$candidate" ] || return 1
    mode=$(stat -c '%a' "$candidate" 2>/dev/null || stat -f '%Lp' "$candidate")
    uid=$(stat -c '%u' "$candidate" 2>/dev/null || stat -f '%u' "$candidate")
    [ $((8#$mode & 077)) -eq 0 ] && [ "$uid" -eq "$(id -u)" ]
}

validate_backup_signer_and_wal() {
    local normalized_signing_fingerprint
    if [[ ! "${BACKUP_SIGNING_FINGERPRINT:-}" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]]; then
        echo "BACKUP_SIGNING_FINGERPRINT must be a pinned full fingerprint." >&2
        return 1
    fi
    normalized_signing_fingerprint=$(printf '%s' "$BACKUP_SIGNING_FINGERPRINT" | tr '[:lower:]' '[:upper:]')
    if ! _backup_manifest_has_exact_secret_key "$normalized_signing_fingerprint"; then
        echo "The pinned backup signing key is unavailable." >&2
        return 1
    fi
    resolve_backup_encryption_recipient \
        "${BACKUP_GPG_RECIPIENT:-}" \
        "${BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT:-}" >/dev/null
    "${SCRIPT_DIR}/wal-archive.sh" --status >/dev/null
}

run_storage_read_only_preflight() {
    case "${BACKUP_OFFSITE_MODE:-}" in
        b2)
            # backup.sh --verify-provider is the shared read-only B2
            # policy/key-scope boundary. It must never mutate provider state.
            "${SCRIPT_DIR}/backup.sh" --verify-provider >/dev/null
            ;;
        owner-mac-pull)
            if [ "$MODE" = capture-source ]; then
                # This verifier binds the marker to the signed manifest and
                # both encrypted artifacts without consulting a provider.
                "${SCRIPT_DIR}/describe-backup-for-pull.sh" >/dev/null
            fi
            # Target restore validates the exact local set against the signed
            # source checkpoint after its identity has been established.
            ;;
        local-only|"")
            echo "Database transfer requires b2 or owner-mac-pull off-site mode." >&2
            return 1
            ;;
        *)
            echo "Unknown database-transfer backup off-site mode." >&2
            return 1
            ;;
    esac
    docker compose -f "$COMPOSE_FILE" run --rm --no-deps --entrypoint node backend -e '
      const { validateStorageStartup } = require("./dist/config/storage");
      validateStorageStartup(process.env);
    ' >/dev/null
}

validate_capture_wal_commit_path_read_only() {
    [ "$MODE" = capture-source ] || return 0
    [ "${BACKUP_OFFSITE_MODE:-}" = owner-mac-pull ] || return 0
    if "${SCRIPT_DIR}/wal-archive.sh" --archive --dry-run >/dev/null; then
        return 0
    fi
    echo "NEEDS_CONTEXT: Owner-Mac source capture is blocked before writer freeze because a truthful owner-Mac WAL commit path is unavailable." >&2
    return 1
}

capture_final_backup_identity() {
    local marker normalized_signing_fingerprint
    marker="${STATE_DIR}/last-backup.json"
    normalized_signing_fingerprint=$(printf '%s' "$BACKUP_SIGNING_FINGERPRINT" | tr '[:lower:]' '[:upper:]')
    require_owner_file "$marker" || {
        echo "Final backup marker must be an owner-only regular file." >&2
        return 1
    }
    case "${BACKUP_OFFSITE_MODE:-}" in
        b2)
            jq -e --arg sha "$EXPECTED_SHA" --arg signingFingerprint "$normalized_signing_fingerprint" '
              .version == 2 and .kind == "predeploy" and .source_sha == $sha
              and .signing_fingerprint == $signingFingerprint
              and .offsite_committed == true and .offsite_provider == "b2"
              and (.set_id | test("^predeploy_[0-9]{8}_[0-9]{6}$"))
              and (.manifest_sha256 | test("^[a-f0-9]{64}$"))' "$marker" >/dev/null || {
                echo "Final B2 source backup marker is invalid or uncommitted." >&2
                return 1
            }
            ;;
        owner-mac-pull)
            jq -e --arg sha "$EXPECTED_SHA" --arg signingFingerprint "$normalized_signing_fingerprint" '
              .version == 2 and .kind == "predeploy" and .source_sha == $sha
              and .signing_fingerprint == $signingFingerprint
              and ((.offsite_committed == false and .offsite_provider == "owner-mac-pull-pending")
                or (.offsite_committed == true and .offsite_provider == "owner-mac-encrypted-pull"))
              and (.set_id | test("^predeploy_[0-9]{8}_[0-9]{6}$"))
              and (.manifest_sha256 | test("^[a-f0-9]{64}$"))' "$marker" >/dev/null || {
                echo "Final owner-Mac source backup marker is invalid." >&2
                return 1
            }
            ;;
        *)
            echo "Final source backup mode is not approved." >&2
            return 1
            ;;
    esac
    FINAL_BACKUP_SET_ID=$(jq -er '.set_id' "$marker")
    FINAL_BACKUP_MANIFEST_SHA256=$(jq -er '.manifest_sha256' "$marker")
}

verify_owner_mac_final_backup_evidence() {
    local marker marker_sha_before marker_sha_after evidence normalized_signing_fingerprint
    local manifest signature
    marker="${STATE_DIR}/last-backup.json"
    normalized_signing_fingerprint=$(printf '%s' "$BACKUP_SIGNING_FINGERPRINT" | tr '[:lower:]' '[:upper:]')
    require_owner_file "$marker" || {
        echo "Owner-Mac acknowledgement marker is missing or unsafe." >&2
        return 1
    }
    marker_sha_before=$(_backup_manifest_sha256 "$marker")
    jq -e \
        --arg sha "$EXPECTED_SHA" \
        --arg setId "$FINAL_BACKUP_SET_ID" \
        --arg manifestSha "$FINAL_BACKUP_MANIFEST_SHA256" \
        --arg signingFingerprint "$normalized_signing_fingerprint" '
          .version == 2 and .kind == "predeploy" and .source_sha == $sha
          and .set_id == $setId and .manifest_sha256 == $manifestSha
          and .signing_fingerprint == $signingFingerprint
          and .offsite_committed == true
          and .offsite_provider == "owner-mac-encrypted-pull"
          and .owner_mac_recovery_ack.version == 1
          and .owner_mac_recovery_ack.identity == "neryth-owner-mac-backup"
          and .owner_mac_recovery_ack.namespace == "neryth-owner-mac-recovery-ack-v1"' "$marker" >/dev/null || {
            echo "Owner-Mac acknowledgement does not bind the exact final backup set." >&2
            return 1
        }
    verify_owner_mac_recovery_evidence latest >/dev/null || {
        echo "Owner-Mac signed acknowledgement evidence is invalid." >&2
        return 1
    }
    evidence=$("${SCRIPT_DIR}/describe-backup-for-pull.sh") || {
        echo "Owner-Mac acknowledgement local-set verification failed." >&2
        return 1
    }
    marker_sha_after=$(_backup_manifest_sha256 "$marker")
    [ "$marker_sha_before" = "$marker_sha_after" ] || {
        echo "Owner-Mac acknowledgement marker changed during verification." >&2
        return 1
    }
    jq -e \
        --arg sha "$EXPECTED_SHA" \
        --arg setId "$FINAL_BACKUP_SET_ID" \
        --arg manifestSha "$FINAL_BACKUP_MANIFEST_SHA256" \
        --arg signingFingerprint "$normalized_signing_fingerprint" '
          .version == 2 and .source_sha == $sha and .set_id == $setId
          and .manifest_sha256 == $manifestSha
          and .signing_fingerprint == $signingFingerprint
          and .offsite_committed == true
          and .offsite_provider == "owner-mac-encrypted-pull"' <<< "$evidence" >/dev/null || {
            echo "Owner-Mac verifier returned mismatched evidence." >&2
            return 1
        }
    manifest="${PROJECT_DIR}/backups/backup_${FINAL_BACKUP_SET_ID}.manifest.json"
    signature="${manifest}.asc"
    [ "$(_backup_manifest_sha256 "$manifest")" = "$FINAL_BACKUP_MANIFEST_SHA256" ] || {
        echo "Owner-Mac verified manifest changed before checkpoint publication." >&2
        return 1
    }
    verify_exact_signature "$manifest" "$signature" || {
        echo "Owner-Mac verified backup signature is invalid." >&2
        return 1
    }
}

await_owner_mac_predeploy_acknowledgement() {
    local marker attempt
    marker="${STATE_DIR}/last-backup.json"
    echo "Waiting up to 15 minutes for the exact encrypted source set to be acknowledged on the owner Mac..."
    for ((attempt = 1; attempt <= 180; attempt += 1)); do
        require_owner_file "$marker" || {
            echo "Owner-Mac acknowledgement marker disappeared or became unsafe." >&2
            return 1
        }
        if jq -e \
            --arg sha "$EXPECTED_SHA" \
            --arg setId "$FINAL_BACKUP_SET_ID" \
            --arg manifestSha "$FINAL_BACKUP_MANIFEST_SHA256" '
              .version == 2 and .kind == "predeploy" and .source_sha == $sha
              and .set_id == $setId and .manifest_sha256 == $manifestSha
              and .offsite_committed == true
              and .offsite_provider == "owner-mac-encrypted-pull"
              and .owner_mac_recovery_ack.version == 1
              and .owner_mac_recovery_ack.identity == "neryth-owner-mac-backup"
              and .owner_mac_recovery_ack.namespace == "neryth-owner-mac-recovery-ack-v1"' "$marker" >/dev/null 2>&1; then
            verify_owner_mac_final_backup_evidence
            return
        fi
        jq -e \
            --arg sha "$EXPECTED_SHA" \
            --arg setId "$FINAL_BACKUP_SET_ID" \
            --arg manifestSha "$FINAL_BACKUP_MANIFEST_SHA256" '
              .version == 2 and .kind == "predeploy" and .source_sha == $sha
              and .set_id == $setId and .manifest_sha256 == $manifestSha
              and .offsite_committed == false
              and .offsite_provider == "owner-mac-pull-pending"' "$marker" >/dev/null 2>&1 || {
                echo "Owner-Mac acknowledgement marker was malformed or replaced." >&2
                return 1
            }
        "$OWNER_MAC_ACK_SLEEP_COMMAND" 5
    done
    if jq -e \
        --arg sha "$EXPECTED_SHA" \
        --arg setId "$FINAL_BACKUP_SET_ID" \
        --arg manifestSha "$FINAL_BACKUP_MANIFEST_SHA256" '
          .version == 2 and .kind == "predeploy" and .source_sha == $sha
          and .set_id == $setId and .manifest_sha256 == $manifestSha
          and .offsite_committed == true
          and .offsite_provider == "owner-mac-encrypted-pull"
          and .owner_mac_recovery_ack.version == 1
          and .owner_mac_recovery_ack.identity == "neryth-owner-mac-backup"
          and .owner_mac_recovery_ack.namespace == "neryth-owner-mac-recovery-ack-v1"' "$marker" >/dev/null 2>&1; then
        verify_owner_mac_final_backup_evidence
        return
    fi
    jq -e \
        --arg sha "$EXPECTED_SHA" \
        --arg setId "$FINAL_BACKUP_SET_ID" \
        --arg manifestSha "$FINAL_BACKUP_MANIFEST_SHA256" '
          .version == 2 and .kind == "predeploy" and .source_sha == $sha
          and .set_id == $setId and .manifest_sha256 == $manifestSha
          and .offsite_committed == false
          and .offsite_provider == "owner-mac-pull-pending"' "$marker" >/dev/null 2>&1 || {
            echo "Owner-Mac acknowledgement marker was malformed or replaced after the final wait." >&2
            return 1
        }
    echo "Timed out before the owner Mac acknowledged the exact final source backup." >&2
    return 1
}

finalize_source_capture_under_shared_lock() {
    local expected_set expected_manifest before_state frozen_schema identity_proof
    local after_state after_schema set_id manifest_hash manifest signature
    local checkpoint checkpoint_signature checkpoint_temp

    expected_set="${NERYTH_SERVER_SWITCH_SET_ID:-}"
    expected_manifest="${NERYTH_SERVER_SWITCH_MANIFEST_SHA256:-}"
    before_state="${NERYTH_SERVER_SWITCH_BEFORE_STATE:-}"
    frozen_schema="${NERYTH_SERVER_SWITCH_FROZEN_SCHEMA:-}"
    identity_proof="${NERYTH_SERVER_SWITCH_IDENTITY_PROOF:-}"
    [ "${#before_state}" -le 1048576 ] \
        && [ "${#frozen_schema}" -le 1048576 ] \
        && [ "${#identity_proof}" -le 1048576 ] || {
            echo "Finalization evidence exceeds the bounded environment contract." >&2
            return 1
        }
    [[ "$expected_set" =~ ^predeploy_[0-9]{8}_[0-9]{6}$ ]] || {
        echo "Finalization recovery-set identity is invalid." >&2
        return 1
    }
    [[ "$expected_manifest" =~ ^[a-f0-9]{64}$ ]] || {
        echo "Finalization manifest identity is invalid." >&2
        return 1
    }
    validate_database_state <<< "$before_state" || {
        echo "Finalization source database state is invalid." >&2
        return 1
    }
    validate_identity_invalidation_proof <<< "$identity_proof" || {
        echo "Finalization identity proof is invalid." >&2
        return 1
    }
    [ -n "$frozen_schema" ] && [ "$frozen_schema" = "$SOURCE_SCHEMA_PREFLIGHT" ] || {
        echo "Finalization source schema differs from the locked preflight." >&2
        return 1
    }

    capture_final_backup_identity
    [ "$FINAL_BACKUP_SET_ID" = "$expected_set" ] \
        && [ "$FINAL_BACKUP_MANIFEST_SHA256" = "$expected_manifest" ] || {
            echo "Final backup marker changed before locked checkpoint finalization." >&2
            return 1
        }
    require_zero_app_sessions
    after_state=$(query_database_state)
    validate_database_state <<< "$after_state" || {
        echo "Source database state is invalid after backup." >&2
        return 1
    }
    after_schema=$(query_database_schema_fingerprint)
    [ "$after_schema" = "$frozen_schema" ] || {
        echo "Source database schema changed during the final backup." >&2
        return 1
    }
    if [ "$(jq -c 'del(.source_lsn)' <<< "$before_state")" \
        != "$(jq -c 'del(.source_lsn)' <<< "$after_state")" ]; then
        echo "Source row counts or database write counters changed during the final backup; write freeze is not effective." >&2
        return 1
    fi
    "${SCRIPT_DIR}/wal-archive.sh" --archive
    set_id="$FINAL_BACKUP_SET_ID"
    manifest_hash="$FINAL_BACKUP_MANIFEST_SHA256"
    manifest="${PROJECT_DIR}/backups/backup_${set_id}.manifest.json"
    signature="${manifest}.asc"
    [ "$(_backup_manifest_sha256 "$manifest")" = "$manifest_hash" ] || {
        echo "Final backup marker does not bind the local manifest." >&2
        return 1
    }
    verify_exact_signature "$manifest" "$signature" || {
        echo "Final backup signature is invalid." >&2
        return 1
    }
    if [ "${BACKUP_OFFSITE_MODE:-}" = owner-mac-pull ]; then
        verify_owner_mac_final_backup_evidence
    fi
    /usr/bin/node "${SCRIPT_DIR}/lib/owner-mac-recovery-contract.cjs" \
        verify-inherited-backup-lock >/dev/null
    assert_docker_authority_unchanged

    checkpoint="${STATE_DIR}/server-switch-source-${set_id}.json"
    checkpoint_signature="${checkpoint}.asc"
    [ ! -e "$checkpoint" ] && [ ! -e "$checkpoint_signature" ] || {
        echo "Refusing to overwrite an existing source checkpoint." >&2
        return 1
    }
    checkpoint_temp=$(mktemp "${STATE_DIR}/.server-switch-source.XXXXXX")
    jq -cn \
        --arg sha "$EXPECTED_SHA" --arg setId "$set_id" --arg manifestSha "$manifest_hash" \
        --arg capturedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --argjson state "$after_state" \
        --argjson identityProof "$identity_proof" --argjson schemaProof "$after_schema" \
        '{version:3,kind:"server-switch-source-checkpoint",release_sha:$sha,backup_set_id:$setId,
          backup_manifest_sha256:$manifestSha,captured_at:$capturedAt,write_mode:"blocked",
          source_lsn:$state.source_lsn,
          source_write_counters:{inserted:$state.tup_inserted,updated:$state.tup_updated,deleted:$state.tup_deleted},
          counts:($state|{companies,users,facilities,work_orders,documents,photos,admin_users,migration_rows}),
          database_schema_fingerprint:$schemaProof,
          identity_invalidation:$identityProof}' \
        > "$checkpoint_temp"
    chmod 600 "$checkpoint_temp"
    mv "$checkpoint_temp" "$checkpoint"
    sign_backup_manifest "$checkpoint" "$checkpoint_signature" "$BACKUP_SIGNING_FINGERPRINT"
    docker compose -f "$COMPOSE_FILE" up -d backend worker
    wait_for_local_readiness || {
        echo "Source did not return to blocked read readiness." >&2
        return 1
    }
    require_runtime_write_freeze
    assert_docker_authority_unchanged
    SOURCE_CAPTURE_COMPLETE=true
    echo "Signed source checkpoint committed: ${checkpoint}"
    echo "Keep the old origin write-blocked until rollback or retirement is explicitly approved."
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
    PROTECTED_MEDIA_PREFLIGHT_SHA256=$(printf '%s\n' "$summary" | sha256_stdin)
}

validate_source_checkpoint_read_only() {
    local checkpoint_signature identity
    checkpoint_signature="${CHECKPOINT}.asc"
    for artifact in "$CHECKPOINT" "$checkpoint_signature"; do
        if ! require_owner_file "$artifact"; then
            echo "Checkpoint and detached signature must be owner-owned, owner-only regular files." >&2
            return 1
        fi
    done
    verify_exact_signature "$CHECKPOINT" "$checkpoint_signature" || {
        echo "Source checkpoint signature is invalid." >&2
        return 1
    }
    jq -e --arg sha "$EXPECTED_SHA" '
      .version == 3 and .kind == "server-switch-source-checkpoint" and .release_sha == $sha
      and .write_mode == "blocked"
      and (.backup_set_id | test("^predeploy_[0-9]{8}_[0-9]{6}$"))
      and (.backup_manifest_sha256 | test("^[a-f0-9]{64}$"))
      and (.source_lsn | test("^[0-9A-F]+/[0-9A-F]+$"))
      and ([.source_write_counters.inserted,.source_write_counters.updated,.source_write_counters.deleted]
           | all(type == "number" and . >= 0 and . <= 9007199254740991 and floor == .))
      and ([.counts.companies,.counts.users,.counts.facilities,.counts.work_orders,.counts.documents,
            .counts.photos,.counts.admin_users,.counts.migration_rows]
           | all(type == "number" and . >= 0 and . <= 9007199254740991 and floor == .))
      and .database_schema_fingerprint.version == 2
      and (.database_schema_fingerprint.sha256 | test("^[a-f0-9]{64}$"))
      and (.database_schema_fingerprint.server_version_num
           | type == "number" and . >= 160000 and floor == .)
      and ([.database_schema_fingerprint.object_counts.extensions,
            .database_schema_fingerprint.object_counts.enums,
            .database_schema_fingerprint.object_counts.tables,
            .database_schema_fingerprint.object_counts.columns,
            .database_schema_fingerprint.object_counts.sequences,
            .database_schema_fingerprint.object_counts.indexes,
            .database_schema_fingerprint.object_counts.constraints,
            .database_schema_fingerprint.object_counts.routines,
            .database_schema_fingerprint.object_counts.triggers,
            .database_schema_fingerprint.object_counts.policies,
            .database_schema_fingerprint.object_counts.views,
            .database_schema_fingerprint.object_counts.relation_authorities,
            .database_schema_fingerprint.object_counts.schemas,
            .database_schema_fingerprint.object_counts.default_acls,
            .database_schema_fingerprint.object_counts.roles,
            .database_schema_fingerprint.object_counts.role_memberships]
           | all(type == "number" and . >= 0 and . <= 9007199254740991 and floor == .))' \
        "$CHECKPOINT" >/dev/null || {
        echo "Source checkpoint schema or release identity is invalid." >&2
        return 1
    }
    identity=$(jq -c '.identity_invalidation' "$CHECKPOINT")
    validate_identity_invalidation_proof <<< "$identity" || {
        echo "Source checkpoint identity/session proof is invalid." >&2
        return 1
    }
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
    if [ "${BACKUP_OFFSITE_MODE:-}" = owner-mac-pull ]; then
        echo "Owner-Mac restore requires the exact encrypted set to be present locally." >&2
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

compute_preflight_input_digest() {
    local environment_hash release_hash compose_hash wal_marker_hash checkpoint_hash runtime_identity
    environment_hash=$(_backup_manifest_sha256 "${PROJECT_DIR}/.env")
    release_hash=$(_backup_manifest_sha256 "${STATE_DIR}/release-image-digests.json")
    compose_hash=$(_backup_manifest_sha256 "$COMPOSE_FILE")
    wal_marker_hash=$(_backup_manifest_sha256 "${STATE_DIR}/last-wal-archive.json")
    checkpoint_hash=none
    if [ "$MODE" = restore-target ]; then
        checkpoint_hash=$(_backup_manifest_sha256 "$CHECKPOINT")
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
        printf 'environment=%s\nrelease_marker=%s\ncompose=%s\nwal_marker=%s\n' \
            "$environment_hash" "$release_hash" "$compose_hash" "$wal_marker_hash"
        printf 'checkpoint=%s\nprotected_media=%s\nschema=%s\nset_id=%s\n' \
            "$checkpoint_hash" "$PROTECTED_MEDIA_PREFLIGHT_SHA256" \
            "${SOURCE_SCHEMA_PREFLIGHT:-none}" "${set_id:-none}"
        printf 'docker_authority=%s\n' "$DOCKER_AUTHORITY_PREFLIGHT"
        printf '%s\n' "$runtime_identity"
    } | sha256_stdin
}

run_locked_source_finalization_preflight() {
    local approved_digest expected_docker_authority protected_media_sha
    approved_digest="${NERYTH_SERVER_SWITCH_APPROVED_PREFLIGHT_DIGEST:-}"
    expected_docker_authority="${NERYTH_SERVER_SWITCH_DOCKER_AUTHORITY:-}"
    protected_media_sha="${NERYTH_SERVER_SWITCH_PROTECTED_MEDIA_SHA256:-}"
    [[ "$approved_digest" =~ ^[a-f0-9]{64}$ ]] \
        && [[ "$expected_docker_authority" =~ ^[a-f0-9]{64}$ ]] \
        && [[ "$protected_media_sha" =~ ^[a-f0-9]{64}$ ]] || {
            echo "Locked source-finalization preflight authority is invalid." >&2
            return 1
        }
    [ "$ACTION_TIME_APPROVAL" = "capture-source:${EXPECTED_SHA}:${approved_digest}" ] || {
        echo "Locked source-finalization approval no longer matches the approved preflight." >&2
        return 1
    }

    require_repository_and_owner_state
    load_owner_environment
    for marker in \
        "${STATE_DIR}/deployed-sha" \
        "${STATE_DIR}/release-image-digests.json" \
        "${STATE_DIR}/last-wal-archive.json"; do
        require_owner_file "$marker" || {
            echo "Release/WAL attestation markers changed before locked finalization." >&2
            return 1
        }
    done
    validate_release_digest_marker
    validate_runtime_release
    require_runtime_write_freeze_configuration
    validate_identity_schema_read_only
    validate_backup_signer_and_wal

    DOCKER_AUTHORITY_PREFLIGHT="$expected_docker_authority"
    PROTECTED_MEDIA_PREFLIGHT_SHA256="$protected_media_sha"
    SOURCE_SCHEMA_PREFLIGHT="${NERYTH_SERVER_SWITCH_FROZEN_SCHEMA:-}"
    set_id=""
    assert_docker_authority_unchanged
    PREFLIGHT_INPUT_DIGEST=$(compute_preflight_input_digest)
    [ "$PREFLIGHT_INPUT_DIGEST" = "$approved_digest" ] || {
        echo "Attested server-switch inputs changed before locked finalization." >&2
        return 1
    }
}

run_read_only_preflight() {
    require_repository_and_owner_state
    load_owner_environment
    DOCKER_AUTHORITY_PREFLIGHT=$(query_docker_authority)
    for marker in \
        "${STATE_DIR}/deployed-sha" \
        "${STATE_DIR}/release-image-digests.json" \
        "${STATE_DIR}/last-wal-archive.json"; do
        require_owner_file "$marker" || {
            echo "Release/WAL attestation markers must be owner-owned, owner-only regular files." >&2
            return 1
        }
    done
    validate_release_digest_marker
    validate_runtime_release
    require_runtime_write_freeze
    validate_identity_schema_read_only
    validate_backup_signer_and_wal
    run_storage_read_only_preflight
    validate_capture_wal_commit_path_read_only
    run_protected_media_read_only_preflight
    if [ "$MODE" = capture-source ]; then
        SOURCE_SCHEMA_PREFLIGHT=$(query_database_schema_fingerprint)
    else
        SOURCE_SCHEMA_PREFLIGHT=""
        validate_source_checkpoint_read_only
        require_restore_set_available_read_only
        require_empty_target_database
        require_empty_target_stateful_volumes_read_only
    fi
    PREFLIGHT_INPUT_DIGEST=$(compute_preflight_input_digest)
}

if [ "${NERYTH_SERVER_SWITCH_FINALIZE:-}" = v1 ]; then
    run_locked_source_finalization_preflight
    finalize_source_capture_under_shared_lock
    exit 0
fi

run_read_only_preflight
if [ "$MODE" = capture-source ]; then
    required_approval="capture-source:${EXPECTED_SHA}:${PREFLIGHT_INPUT_DIGEST}"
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
    frozen_schema=$(query_database_schema_fingerprint)
    if [ "$frozen_schema" != "$SOURCE_SCHEMA_PREFLIGHT" ]; then
        echo "Source database schema changed after the approved preflight." >&2
        exit 1
    fi
    before_state=$(query_database_state)
    validate_database_state <<< "$before_state" || { echo "Source database state is invalid." >&2; exit 1; }

    previous_backup_marker_sha=""
    marker="${STATE_DIR}/last-backup.json"
    if [ -e "$marker" ] || [ -L "$marker" ]; then
        require_owner_file "$marker" || {
            echo "Existing final-backup marker is unsafe." >&2
            exit 1
        }
        previous_backup_marker_sha=$(_backup_manifest_sha256 "$marker")
    fi
    BACKUP_KIND=predeploy BACKUP_SOURCE_RELEASE_SHA="$EXPECTED_SHA" "${SCRIPT_DIR}/backup.sh"
    capture_final_backup_identity
    current_backup_marker_sha=$(_backup_manifest_sha256 "$marker")
    if [ -n "$previous_backup_marker_sha" ] \
        && [ "$previous_backup_marker_sha" = "$current_backup_marker_sha" ]; then
        echo "Final backup did not publish a new exact-set marker." >&2
        exit 1
    fi
    if [ "${BACKUP_OFFSITE_MODE:-}" = owner-mac-pull ]; then
        await_owner_mac_predeploy_acknowledgement
    fi
    export NERYTH_SERVER_SWITCH_BEFORE_STATE="$before_state"
    export NERYTH_SERVER_SWITCH_FROZEN_SCHEMA="$frozen_schema"
    export NERYTH_SERVER_SWITCH_IDENTITY_PROOF="$identity_proof"
    export NERYTH_SERVER_SWITCH_SET_ID="$FINAL_BACKUP_SET_ID"
    export NERYTH_SERVER_SWITCH_MANIFEST_SHA256="$FINAL_BACKUP_MANIFEST_SHA256"
    export NERYTH_SERVER_SWITCH_APPROVED_PREFLIGHT_DIGEST="$approved_preflight_digest"
    export NERYTH_SERVER_SWITCH_DOCKER_AUTHORITY="$DOCKER_AUTHORITY_PREFLIGHT"
    export NERYTH_SERVER_SWITCH_PROTECTED_MEDIA_SHA256="$PROTECTED_MEDIA_PREFLIGHT_SHA256"
    exec /usr/bin/node "${SCRIPT_DIR}/lib/owner-mac-recovery-contract.cjs" \
        run-with-backup-lock server-switch-finalize "${ORIGINAL_ARGUMENTS[@]}"
fi

if [ "${BACKUP_OFFSITE_MODE:-}" = owner-mac-pull ]; then
    require_restore_set_available_read_only || {
        echo "Owner-Mac target restore lost the exact local restore set after approval; refusing to stop writers." >&2
        exit 1
    }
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
if [ ! -f "$db_cipher" ] && [ ! -f "$uploads_cipher" ] && [ ! -f "$backup_manifest" ] && [ ! -f "$backup_signature" ]; then
    if [ "${BACKUP_OFFSITE_MODE:-}" = owner-mac-pull ]; then
        echo "Owner-Mac target restore requires the exact local restore set; provider fallback is forbidden." >&2
        exit 1
    fi
    "${SCRIPT_DIR}/restore-offsite.sh" "$set_id"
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

DB_TEMP=$(mktemp "${backup_root}/.server-switch-db.XXXXXX")
UPLOADS_TEMP=$(mktemp "${backup_root}/.server-switch-uploads.XXXXXX")
gpg --batch --yes --output "$DB_TEMP" --decrypt "$db_cipher"
gpg --batch --yes --output "$UPLOADS_TEMP" --decrypt "$uploads_cipher"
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
expected_schema=$(jq -c '.database_schema_fingerprint' "$CHECKPOINT")
restored_schema=$(query_database_schema_fingerprint)
if [ "$restored_schema" != "$expected_schema" ]; then
    echo "Restored database schema fingerprint does not match the signed source checkpoint." >&2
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
require_runtime_write_freeze
assert_docker_authority_unchanged

evidence="${STATE_DIR}/server-switch-target-${set_id}.json"
evidence_signature="${evidence}.asc"
[ ! -e "$evidence" ] && [ ! -e "$evidence_signature" ] || {
    echo "Refusing to overwrite target restore evidence." >&2
    exit 1
}
evidence_temp=$(mktemp "${STATE_DIR}/.server-switch-target.XXXXXX")
jq -cn --arg sha "$EXPECTED_SHA" --arg setId "$set_id" \
    --arg checkpointSha "$(_backup_manifest_sha256 "$CHECKPOINT")" \
    --arg restoredAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --argjson counts "$expected_counts" \
    --argjson identityProof "$restored_identity" --argjson schemaProof "$restored_schema" \
    '{version:3,kind:"server-switch-target-restore",release_sha:$sha,backup_set_id:$setId,
      source_checkpoint_sha256:$checkpointSha,restored_at:$restoredAt,write_mode:"blocked",counts:$counts,
      database_schema_fingerprint:$schemaProof,
      identity_invalidation:{access_tokens:"security_version_epoch_verified",
        refresh_tokens:"zero_active",device_sessions:"zero_active",admin_sessions:"zero_active",
        counts_and_epoch_hash:$identityProof},
      protected_media_migration:"passed",application_readiness:"passed"}' > "$evidence_temp"
chmod 600 "$evidence_temp"; mv "$evidence_temp" "$evidence"
sign_backup_manifest "$evidence" "$evidence_signature" "$BACKUP_SIGNING_FINGERPRINT"
RESTORE_COMPLETE=true
echo "Target restore verified and signed: ${evidence}"
echo "Writes remain blocked. DNS cutover still requires a separate explicit approval."
