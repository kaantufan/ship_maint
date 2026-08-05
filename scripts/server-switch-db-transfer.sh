#!/usr/bin/env bash
# Create a signed final source checkpoint or restore that exact checkpoint onto
# an empty, write-blocked target. This script never changes DNS or enables writes.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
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
# Authorization must arrive in the invoking process. A stale value persisted in
# production .env is deliberately ignored as an action-time approval.
ACTION_TIME_APPROVAL="${SERVER_SWITCH_DB_TRANSFER_APPROVAL:-}"

usage() {
    cat <<'USAGE'
Usage:
  server-switch-db-transfer.sh --capture-source --expected-sha <40hex> [--apply]
  server-switch-db-transfer.sh --restore-target --expected-sha <40hex> --checkpoint <absolute.json> [--apply]

Without --apply the command performs only repository-level preflight and prints the approval token.
USAGE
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

actual_sha=$(git -C "$PROJECT_DIR" rev-parse HEAD)
if [ "$actual_sha" != "$EXPECTED_SHA" ]; then
    echo "Repository HEAD does not match --expected-sha." >&2
    exit 1
fi
if [ "$APPLY" != true ]; then
    if [ "$MODE" = capture-source ]; then
        echo "DRY RUN: source must be exact-SHA and write-blocked; migrate legacy protected media, create signed off-site backup, force WAL archive, prove stable counts, and sign checkpoint."
        echo "Approval token: capture-source:${EXPECTED_SHA}"
    else
        echo "DRY RUN: target must be exact-SHA, empty, and write-blocked; verify signed checkpoint/backup, restore, migrate protected media, compare counts, and keep writes blocked."
        echo "Approval token is restore-target:${EXPECTED_SHA}:<checkpoint-set-id> after checkpoint verification."
    fi
    exit 0
fi

if [ -n "$(git -C "$PROJECT_DIR" status --porcelain --untracked-files=no)" ]; then
    echo "Tracked worktree changes make a database transfer unsafe." >&2
    exit 1
fi

if [ ! -f "${PROJECT_DIR}/.env" ] || [ -L "${PROJECT_DIR}/.env" ]; then
    echo "Owner-only production .env is required." >&2
    exit 1
fi
env_mode=$(stat -c '%a' "${PROJECT_DIR}/.env" 2>/dev/null || stat -f '%Lp' "${PROJECT_DIR}/.env")
if [ $((8#$env_mode & 077)) -ne 0 ]; then
    echo "Production .env must not grant group or other permissions." >&2
    exit 1
fi
# shellcheck disable=SC1091
set -a; source "${PROJECT_DIR}/.env"; set +a

if [ "${CUTOVER_WRITE_MODE:-}" != blocked ]; then
    echo "CUTOVER_WRITE_MODE must be blocked on this host." >&2
    exit 1
fi
[[ "${APP_DB_USER:-neryth_app}" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || {
    echo "APP_DB_USER is unsafe for database-session verification." >&2
    exit 1
}
for required in curl docker git gpg jq sha256sum tar; do
    command -v "$required" >/dev/null 2>&1 || { echo "${required} is required." >&2; exit 1; }
done
if [ -L "$STATE_DIR" ] || { [ -e "$STATE_DIR" ] && [ ! -d "$STATE_DIR" ]; }; then
    echo "Neryth state path must be a real directory." >&2
    exit 1
fi
mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"
if [ ! -f "${STATE_DIR}/deployed-sha" ] || [ "$(tr -d '[:space:]' < "${STATE_DIR}/deployed-sha")" != "$EXPECTED_SHA" ]; then
    echo "Deployed SHA marker does not match the requested release." >&2
    exit 1
fi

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
validate_runtime_release

require_runtime_write_freeze() {
    local service env_count probe
    for service in backend worker; do
        env_count=$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' \
            "$(docker compose -f "$COMPOSE_FILE" ps -aq "$service")" \
            | grep -Fxc 'CUTOVER_WRITE_MODE=blocked' || true)
        [ "$env_count" -eq 1 ] || {
            echo "${service} runtime is not exactly write-blocked." >&2
            return 1
        }
    done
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
require_runtime_write_freeze
if ! jq -e --arg sha "$EXPECTED_SHA" \
    '.version == 1 and .sha == $sha
     and (.images.backend | test("^sha256:[a-f0-9]{64}$"))
     and (.images.worker | test("^sha256:[a-f0-9]{64}$"))
     and (.images.frontend | test("^sha256:[a-f0-9]{64}$"))' \
    "${STATE_DIR}/release-image-digests.json" >/dev/null; then
    echo "Release image digest marker is missing or does not match the requested release." >&2
    exit 1
fi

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
        'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning DBSIZE')
    [[ "$redis_size" =~ ^[0-9]+$ ]] && [ "$redis_size" -eq 0 ] || {
        echo "Target Redis contains state; refusing destructive restore." >&2
        return 1
    }
}

verify_exact_signature() {
    local signed_file="$1" signature_file="$2" status count fingerprint
    status=$(gpg --batch --status-fd=1 --verify "$signature_file" "$signed_file" 2>/dev/null) || return 1
    count=$(awk '$2 == "VALIDSIG" { count += 1 } END { print count + 0 }' <<< "$status")
    fingerprint=$(awk '$2 == "VALIDSIG" { print toupper($3) }' <<< "$status")
    [ "$count" -eq 1 ] && [ "$fingerprint" = "${BACKUP_SIGNING_FINGERPRINT^^}" ]
}

require_owner_file() {
    local candidate="$1" mode uid
    [ -f "$candidate" ] && [ ! -L "$candidate" ] || return 1
    mode=$(stat -c '%a' "$candidate" 2>/dev/null || stat -f '%Lp' "$candidate")
    uid=$(stat -c '%u' "$candidate" 2>/dev/null || stat -f '%u' "$candidate")
    [ $((8#$mode & 077)) -eq 0 ] && [ "$uid" -eq "$(id -u)" ]
}

if [[ ! "${BACKUP_SIGNING_FINGERPRINT:-}" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]]; then
    echo "BACKUP_SIGNING_FINGERPRINT must be a pinned full fingerprint." >&2
    exit 1
fi

if [ "$MODE" = capture-source ]; then
    required_approval="capture-source:${EXPECTED_SHA}"
    if [ "$ACTION_TIME_APPROVAL" != "$required_approval" ]; then
        echo "Source capture requires action-time approval token: ${required_approval}" >&2
        exit 1
    fi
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
    verify_exact_signature "$manifest" "$signature" || { echo "Final backup signature is invalid." >&2; exit 1; }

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
        '{version:1,kind:"server-switch-source-checkpoint",release_sha:$sha,backup_set_id:$setId,
          backup_manifest_sha256:$manifestSha,captured_at:$capturedAt,write_mode:"blocked",
          source_lsn:$state.source_lsn,
          source_write_counters:{inserted:$state.tup_inserted,updated:$state.tup_updated,deleted:$state.tup_deleted},
          counts:($state|{companies,users,facilities,work_orders,documents,photos,admin_users,migration_rows})}' \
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

checkpoint_signature="${CHECKPOINT}.asc"
for artifact in "$CHECKPOINT" "$checkpoint_signature"; do
    if ! require_owner_file "$artifact"; then
        echo "Checkpoint and detached signature must be owner-owned, owner-only regular files." >&2
        exit 1
    fi
done
verify_exact_signature "$CHECKPOINT" "$checkpoint_signature" || {
    echo "Source checkpoint signature is invalid." >&2
    exit 1
}
jq -e --arg sha "$EXPECTED_SHA" '
  .version == 1 and .kind == "server-switch-source-checkpoint" and .release_sha == $sha
  and .write_mode == "blocked"
  and (.backup_set_id | test("^predeploy_[0-9]{8}_[0-9]{6}$"))
  and (.backup_manifest_sha256 | test("^[a-f0-9]{64}$"))
  and (.source_lsn | test("^[0-9A-F]+/[0-9A-F]+$"))
  and ([.source_write_counters.inserted,.source_write_counters.updated,.source_write_counters.deleted]
       | all(type == "number" and . >= 0 and floor == .))
  and ([.counts.companies,.counts.users,.counts.facilities,.counts.work_orders,.counts.documents,
        .counts.photos,.counts.admin_users,.counts.migration_rows]
       | all(type == "number" and . >= 0 and floor == .))' "$CHECKPOINT" >/dev/null || {
    echo "Source checkpoint schema or release identity is invalid." >&2
    exit 1
}
set_id=$(jq -er '.backup_set_id' "$CHECKPOINT")
required_approval="restore-target:${EXPECTED_SHA}:${set_id}"
if [ "$ACTION_TIME_APPROVAL" != "$required_approval" ]; then
    echo "Target restore requires action-time approval token: ${required_approval}" >&2
    exit 1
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
docker compose -f "$COMPOSE_FILE" exec -T db psql -U "${POSTGRES_USER:-postgres}" \
    -d "${POSTGRES_DB:-neryth}" -Atqc \
    "SELECT extname FROM pg_extension WHERE extname IN ('vector','pgcrypto') ORDER BY extname;" \
    | grep -Fxq vector || { echo "Required vector extension is unavailable after restore." >&2; exit 1; }

docker compose -f "$COMPOSE_FILE" up -d backend worker
wait_for_local_readiness || { echo "Restored target did not become ready while write-blocked." >&2; exit 1; }
require_runtime_write_freeze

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
    '{version:1,kind:"server-switch-target-restore",release_sha:$sha,backup_set_id:$setId,
      source_checkpoint_sha256:$checkpointSha,restored_at:$restoredAt,write_mode:"blocked",counts:$counts,
      protected_media_migration:"passed",application_readiness:"passed"}' > "$evidence_temp"
chmod 600 "$evidence_temp"; mv "$evidence_temp" "$evidence"
sign_backup_manifest "$evidence" "$evidence_signature" "$BACKUP_SIGNING_FINGERPRINT"
RESTORE_COMPLETE=true
echo "Target restore verified and signed: ${evidence}"
echo "Writes remain blocked. DNS cutover still requires a separate explicit approval."
