#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
BACKEND_DIR="${REPO_ROOT}/backend"
TRANSCRIPT="${SCRIPT_DIR}/residual-toolchain-dev-smoke-output.txt"

CONTAINER_NAME=""
VOLUME_NAME=""
TEMP_DIR=""
EVIDENCE_TMP=""
BACKEND_LOG=""
MIGRATION_LOG=""
WATCHER_PID=""
DB_PORT=""
API_PORT=""
REDIS_PORT=""
CURRENT_STEP="preflight"

die() {
    echo "Smoke helper refused: $*" >&2
    return 1
}

record() {
    if [[ -n "${EVIDENCE_TMP}" && -f "${EVIDENCE_TMP}" ]]; then
        printf '%s\n' "$*" >> "${EVIDENCE_TMP}"
    fi
}

sanitized_log_tail() {
    local file="$1"
    [[ -f "${file}" ]] || return 0
    tail -n 80 "${file}" | awk \
        -v password="${DB_PASSWORD:-unused}" \
        -v user="${DB_USER:-unused}" \
        -v database="${DB_NAME:-unused}" \
        -v schema="${DB_SCHEMA:-unused}" \
        -v db_port="${DB_PORT:-unused}" \
        -v api_port="${API_PORT:-unused}" \
        -v redis_port="${REDIS_PORT:-unused}" '
        {
            gsub(password, "<disposable-password>")
            gsub(user, "<disposable-user>")
            gsub(database, "<disposable-database>")
            gsub(schema, "<disposable-schema>")
            gsub(db_port, "<db-port>")
            gsub(api_port, "<api-port>")
            gsub(redis_port, "<redis-port>")
            print
        }
    '
}

process_group_exists() {
    [[ -n "${WATCHER_PID}" ]] || return 1
    ps -axo pgid= | awk -v target="${WATCHER_PID}" '
        {
            gsub(/[[:space:]]/, "", $0)
            if ($0 == target) found = 1
        }
        END { exit found ? 0 : 1 }
    '
}

port_is_listening() {
    local port="$1"
    [[ "${port}" =~ ^[0-9]+$ ]] || return 1
    lsof -nP -iTCP:"${port}" -sTCP:LISTEN >/dev/null 2>&1
}

cleanup() {
    local status=$?
    local cleanup_failed=0
    local attempt
    trap - EXIT INT TERM ERR
    set +e

    if process_group_exists; then
        kill -TERM "-${WATCHER_PID}" >/dev/null 2>&1
        for attempt in $(seq 1 20); do
            process_group_exists || break
            sleep 0.25
        done
        if process_group_exists; then
            kill -KILL "-${WATCHER_PID}" >/dev/null 2>&1
        fi
    fi
    if [[ -n "${WATCHER_PID}" ]]; then
        wait "${WATCHER_PID}" >/dev/null 2>&1
    fi

    if [[ -n "${CONTAINER_NAME}" ]] && docker container inspect "${CONTAINER_NAME}" >/dev/null 2>&1; then
        docker rm --force "${CONTAINER_NAME}" >/dev/null 2>&1 || cleanup_failed=1
    fi
    if [[ -n "${VOLUME_NAME}" ]] && docker volume inspect "${VOLUME_NAME}" >/dev/null 2>&1; then
        docker volume rm "${VOLUME_NAME}" >/dev/null 2>&1 || cleanup_failed=1
    fi

    for attempt in $(seq 1 20); do
        if ! port_is_listening "${API_PORT}" && ! port_is_listening "${DB_PORT}"; then
            break
        fi
        sleep 0.25
    done

    process_group_exists && cleanup_failed=1
    port_is_listening "${API_PORT}" && cleanup_failed=1
    port_is_listening "${DB_PORT}" && cleanup_failed=1
    if [[ -n "${CONTAINER_NAME}" ]] && docker container inspect "${CONTAINER_NAME}" >/dev/null 2>&1; then
        cleanup_failed=1
    fi
    if [[ -n "${VOLUME_NAME}" ]] && docker volume inspect "${VOLUME_NAME}" >/dev/null 2>&1; then
        cleanup_failed=1
    fi

    if [[ "${cleanup_failed}" -eq 0 ]]; then
        record "CLEANUP=PASS container_absent volume_absent api_port_closed database_port_closed process_group_absent"
    else
        record "CLEANUP=FAIL"
        status=1
    fi
    if [[ "${status}" -eq 0 ]]; then
        record "SMOKE_RESULT=PASS"
    else
        record "SMOKE_RESULT=FAIL"
        case "${CURRENT_STEP}" in
            migration_*) sanitized_log_tail "${MIGRATION_LOG}" >&2 ;;
            development_*|bounded_http_health|backend_log_attestation)
                sanitized_log_tail "${BACKEND_LOG}" >&2
                ;;
        esac
    fi

    if [[ -n "${EVIDENCE_TMP}" && -f "${EVIDENCE_TMP}" ]]; then
        cp "${EVIDENCE_TMP}" "${TRANSCRIPT}" || status=1
    fi
    if [[ -n "${TEMP_DIR}" && -d "${TEMP_DIR}" ]]; then
        case "$(basename "${TEMP_DIR}")" in
            neryth-toolchain-smoke.*) rm -rf -- "${TEMP_DIR}" ;;
            *) status=1 ;;
        esac
    fi
    exit "${status}"
}

on_error() {
    local status=$?
    trap - ERR
    record "FAILURE_STEP=${CURRENT_STEP}"
    exit "${status}"
}

static_self_test() {
    local trap_line
    local temp_line
    local docker_line
    local forbidden_prune="docker volume"" prune"
    local forbidden_resolve="migrate"" resolve"

    /bin/bash -n "${BASH_SOURCE[0]}"

    trap_line="$(grep -n 'trap cleanup EXIT' "${BASH_SOURCE[0]}" | head -n 1 | cut -d: -f1)"
    temp_line="$(grep -n 'TEMP_DIR=.*mktemp -d' "${BASH_SOURCE[0]}" | head -n 1 | cut -d: -f1)"
    docker_line="$(grep -n 'docker volume create' "${BASH_SOURCE[0]}" | head -n 1 | cut -d: -f1)"
    [[ "${trap_line}" =~ ^[0-9]+$ && "${temp_line}" =~ ^[0-9]+$ && "${docker_line}" =~ ^[0-9]+$ ]]
    [[ "${trap_line}" -lt "${temp_line}" && "${trap_line}" -lt "${docker_line}" ]]

    grep -q -- '--publish "127.0.0.1::5432"' "${BASH_SOURCE[0]}"
    grep -q 'HEALTH_BASE_URL="http://127.0.0.1:' "${BASH_SOURCE[0]}"
    grep -q 'backend/.env exists; refusing' "${BASH_SOURCE[0]}"
    [[ "$(grep -c 'env -i' "${BASH_SOURCE[0]}")" -ge 2 ]]

    ! grep -Fq "${forbidden_prune}" "${BASH_SOURCE[0]}"
    ! grep -Fq "${forbidden_resolve}" "${BASH_SOURCE[0]}"
    grep -q 'kill -TERM "-${WATCHER_PID}"' "${BASH_SOURCE[0]}"
    grep -q 'process_group_absent' "${BASH_SOURCE[0]}"

    grep -q 'DB_USER="neryth_toolchain_smoke_user_' "${BASH_SOURCE[0]}"
    grep -q 'DB_NAME="neryth_toolchain_smoke_db_' "${BASH_SOURCE[0]}"
    grep -q 'DB_SCHEMA="public"' "${BASH_SOURCE[0]}"
    grep -q 'expected 43 successful disposable migrations' "${BASH_SOURCE[0]}"

    printf '%s\n' \
        "STATIC_SELF_TEST=PASS checks=5" \
        "CHECK_1=bash_syntax" \
        "CHECK_2=trap_before_mutation" \
        "CHECK_3=loopback_and_clean_environment" \
        "CHECK_4=exact_cleanup_without_prune_or_resolve" \
        "CHECK_5=disposable_identity_migrations_and_process_group"
}

# The traps are installed before the first filesystem or Docker mutation.
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap on_error ERR

if [[ "$#" -eq 1 && "$1" == "--self-test" ]]; then
    static_self_test
    exit 0
fi
[[ "$#" -eq 0 ]] || die "arguments are not accepted"
[[ -f "${BACKEND_DIR}/package.json" && -f "${BACKEND_DIR}/prisma/schema.prisma" ]] \
    || die "backend workspace could not be resolved"
[[ ! -e "${BACKEND_DIR}/.env" ]] \
    || die "backend/.env exists; refusing a run that could load shared configuration"
command -v docker >/dev/null 2>&1 || die "docker is required"
command -v node >/dev/null 2>&1 || die "node is required"
command -v npm >/dev/null 2>&1 || die "npm is required"
command -v curl >/dev/null 2>&1 || die "curl is required"
command -v lsof >/dev/null 2>&1 || die "lsof is required"
command -v perl >/dev/null 2>&1 || die "perl is required"
docker info >/dev/null 2>&1 || die "docker daemon is unavailable"

UNIQUE_SUFFIX="$(date +%s)_$$"
RESOURCE_SUFFIX="$(printf '%s' "${UNIQUE_SUFFIX}" | tr '_' '-')"
CONTAINER_NAME="neryth-toolchain-smoke-${RESOURCE_SUFFIX}"
VOLUME_NAME="${CONTAINER_NAME}-data"
DB_USER="neryth_toolchain_smoke_user_${UNIQUE_SUFFIX}"
DB_NAME="neryth_toolchain_smoke_db_${UNIQUE_SUFFIX}"
DB_SCHEMA="public"
DB_PASSWORD="NerythSmoke_${UNIQUE_SUFFIX}_LocalOnly"
JWT_SECRET="neryth_toolchain_smoke_jwt_${UNIQUE_SUFFIX}_local_only_1234567890"

[[ "${CONTAINER_NAME}" =~ ^neryth-toolchain-smoke-[0-9]+-[0-9]+$ ]] \
    || die "container name is outside the disposable namespace"
[[ "${VOLUME_NAME}" =~ ^neryth-toolchain-smoke-[0-9]+-[0-9]+-data$ ]] \
    || die "volume name is outside the disposable namespace"
[[ "${DB_USER}" =~ ^neryth_toolchain_smoke_user_[0-9]+_[0-9]+$ ]] \
    || die "database user is outside the disposable namespace"
[[ "${DB_NAME}" =~ ^neryth_toolchain_smoke_db_[0-9]+_[0-9]+$ ]] \
    || die "database name is outside the disposable namespace"
[[ "${DB_SCHEMA}" == "public" ]] \
    || die "disposable database must use the production-representative public schema"
docker container inspect "${CONTAINER_NAME}" >/dev/null 2>&1 \
    && die "unique disposable container already exists"
docker volume inspect "${VOLUME_NAME}" >/dev/null 2>&1 \
    && die "unique disposable volume already exists"

CURRENT_STEP="temporary_evidence_setup"
TEMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/neryth-toolchain-smoke.XXXXXX")"
EVIDENCE_TMP="${TEMP_DIR}/sanitized-output.txt"
BACKEND_LOG="${TEMP_DIR}/backend.log"
MIGRATION_LOG="${TEMP_DIR}/migration.log"
: > "${EVIDENCE_TMP}"
record "SMOKE_HELPER_VERSION=1"
record "TARGET_GUARD=PASS literal_loopback unique_database unique_user fresh_volume disposable_public_schema no_env_file"

CURRENT_STEP="disposable_database_start"
docker volume create "${VOLUME_NAME}" >/dev/null
docker run --detach \
    --name "${CONTAINER_NAME}" \
    --label "com.neryth.purpose=residual-toolchain-smoke" \
    --label "com.neryth.instance=${CONTAINER_NAME}" \
    --publish "127.0.0.1::5432" \
    --env "POSTGRES_DB=${DB_NAME}" \
    --env "POSTGRES_USER=${DB_USER}" \
    --env "POSTGRES_PASSWORD=${DB_PASSWORD}" \
    --volume "${VOLUME_NAME}:/var/lib/postgresql/data" \
    pgvector/pgvector:pg16 >/dev/null

DB_ENDPOINT="$(docker port "${CONTAINER_NAME}" 5432/tcp | head -n 1)"
[[ "${DB_ENDPOINT}" =~ ^127\.0\.0\.1:([0-9]+)$ ]] \
    || die "database endpoint is not literal IPv4 loopback"
DB_PORT="${BASH_REMATCH[1]}"

CURRENT_STEP="disposable_database_readiness"
for attempt in $(seq 1 60); do
    if docker exec "${CONTAINER_NAME}" pg_isready \
        --username "${DB_USER}" \
        --dbname "${DB_NAME}" >/dev/null 2>&1; then
        break
    fi
    [[ "${attempt}" -lt 60 ]] || die "database readiness timed out"
    sleep 1
done

CURRENT_STEP="loopback_target_guards"
API_PORT="$(node -e '
    const server = require("node:net").createServer();
    server.listen(0, "127.0.0.1", () => {
        process.stdout.write(String(server.address().port));
        server.close();
    });
')"
REDIS_PORT="$(node -e '
    const server = require("node:net").createServer();
    server.listen(0, "127.0.0.1", () => {
        process.stdout.write(String(server.address().port));
        server.close();
    });
')"
[[ "${API_PORT}" =~ ^[0-9]+$ && "${REDIS_PORT}" =~ ^[0-9]+$ ]] \
    || die "loopback port allocation failed"
[[ "${API_PORT}" != "${DB_PORT}" && "${REDIS_PORT}" != "${DB_PORT}" && "${REDIS_PORT}" != "${API_PORT}" ]] \
    || die "disposable ports collided"
port_is_listening "${API_PORT}" && die "API port is already listening"
port_is_listening "${REDIS_PORT}" && die "Redis fail-soft port is already listening"

DATABASE_URL="postgresql://${DB_USER}:${DB_PASSWORD}@127.0.0.1:${DB_PORT}/${DB_NAME}?schema=${DB_SCHEMA}"
HEALTH_BASE_URL="http://127.0.0.1:${API_PORT}"
node - "${DATABASE_URL}" "${DB_USER}" "${DB_NAME}" "${DB_SCHEMA}" <<'NODE'
const [databaseUrl, expectedUser, expectedDatabase, expectedSchema] = process.argv.slice(2);
const parsed = new URL(databaseUrl);
if (
    parsed.protocol !== 'postgresql:'
    || parsed.hostname !== '127.0.0.1'
    || parsed.username !== expectedUser
    || parsed.pathname !== `/${expectedDatabase}`
    || parsed.searchParams.get('schema') !== expectedSchema
    || !/^neryth_toolchain_smoke_user_[0-9]+_[0-9]+$/.test(expectedUser)
    || !/^neryth_toolchain_smoke_db_[0-9]+_[0-9]+$/.test(expectedDatabase)
    || expectedSchema !== 'public'
    || expectedDatabase === expectedUser
) {
    throw new Error('Disposable database URL guard rejected the target');
}
NODE
[[ "${HEALTH_BASE_URL}" =~ ^http://127\.0\.0\.1:[0-9]+$ ]] \
    || die "health target is not literal loopback"

CURRENT_STEP="migration_deploy"
(
    cd "${BACKEND_DIR}"
    env -i \
        PATH="${PATH}" \
        HOME="${HOME}" \
        TMPDIR="${TMPDIR:-/tmp}" \
        DATABASE_URL="${DATABASE_URL}" \
        DIRECT_URL="${DATABASE_URL}" \
        npm run db:migrate:deploy
) > "${MIGRATION_LOG}" 2>&1

CURRENT_STEP="migration_attestation"
MIGRATION_COUNT="$(docker exec \
    --env "PGPASSWORD=${DB_PASSWORD}" \
    "${CONTAINER_NAME}" \
    psql \
    --username "${DB_USER}" \
    --dbname "${DB_NAME}" \
    --tuples-only \
    --no-align \
    --command "SELECT COUNT(*) FROM \"${DB_SCHEMA}\".\"_prisma_migrations\" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;" \
    | tr -d '[:space:]')"
[[ "${MIGRATION_COUNT}" == "43" ]] \
    || die "expected 43 successful disposable migrations, got ${MIGRATION_COUNT:-none}"
record "MIGRATIONS=PASS applied=43"

CURRENT_STEP="development_watcher_start"
(
    cd "${BACKEND_DIR}"
    exec perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' -- \
        env -i \
        PATH="${PATH}" \
        HOME="${HOME}" \
        TMPDIR="${TMPDIR:-/tmp}" \
        NODE_ENV=development \
        PORT="${API_PORT}" \
        DATABASE_URL="${DATABASE_URL}" \
        DIRECT_URL="${DATABASE_URL}" \
        JWT_SECRET="${JWT_SECRET}" \
        APP_URL="${HEALTH_BASE_URL}" \
        ALLOWED_ORIGINS="${HEALTH_BASE_URL}" \
        REDIS_HOST=127.0.0.1 \
        REDIS_PORT="${REDIS_PORT}" \
        RUN_BULLMQ_WORKERS=false \
        npm run dev
) > "${BACKEND_LOG}" 2>&1 &
WATCHER_PID=$!

CURRENT_STEP="bounded_http_health"
LIVE_BODY=""
DATABASE_BODY=""
for attempt in $(seq 1 90); do
    kill -0 "${WATCHER_PID}" >/dev/null 2>&1 \
        || die "development watcher exited before health verification"
    LIVE_BODY="$(curl --fail --silent --connect-timeout 1 --max-time 2 \
        "${HEALTH_BASE_URL}/api/health/live" 2>/dev/null || true)"
    DATABASE_BODY="$(curl --fail --silent --connect-timeout 1 --max-time 2 \
        "${HEALTH_BASE_URL}/api/health" 2>/dev/null || true)"
    if [[ "${LIVE_BODY}" == '{"status":"alive"}' && "${DATABASE_BODY}" == '{"status":"ok"}' ]]; then
        break
    fi
    [[ "${attempt}" -lt 90 ]] || die "bounded health wait timed out"
    sleep 1
done

CURRENT_STEP="backend_log_attestation"
grep -q 'Database connected' "${BACKEND_LOG}" \
    || die "backend log did not confirm database connection"
grep -q 'Server running on port' "${BACKEND_LOG}" \
    || die "backend log did not confirm HTTP listen"
record 'HTTP_LIVE=PASS body={"status":"alive"}'
record 'HTTP_DATABASE=PASS body={"status":"ok"}'
record "WATCHER=PASS npm_run_dev_process_group"
CURRENT_STEP="completed"
