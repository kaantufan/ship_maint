#!/usr/bin/env bash
# Migration rehearsal on a COPY of the live database, entirely off the live stack's data path.
#
#   nohup bash /home/nerythdeploy/neryth-staging/ops/staging/rehearse-migrate.sh >/dev/null 2>&1 &
#
# What it does (all objects are named/labelled neryth-rehearse-<id> and removed on exit, success or not):
#   1. streams `pg_dump` (custom format) from the live db container straight into `pg_restore` in a throwaway
#      Postgres container: the dump is never written to disk. The live side is one read-only snapshot transaction;
#      pg_dump takes ACCESS SHARE locks and gives up after --lock-wait-timeout=10s instead of queueing behind a DDL
#      lock. `nice` only lowers the priority of the pg_dump CLIENT process: the work inside the live postgres server
#      (reading every table, I/O) is NOT throttled and does use CPU/IO on the live database for the whole copy.
#   2. runs the REAL `prisma migrate deploy` with the candidate image against the copy and times it.
#   3. prints COUNTS only (tenants per plan with min/max maxUsers, _prisma_migrations counts, pending list) before/after.
#   4. starts the image the LIVE backend is running now (the rollback target) against the migrated copy and checks
#      its health endpoint and a trivial Prisma read, to show the old code still boots on the new schema.
#   5. deletes the copy completely and verifies nothing is left. The live stack is compared before/after.
# Safety: the rehearsal network is --internal (no route to the internet or to any other container), no ports are
# published, the old backend gets throwaway secrets, a throwaway Redis, an unresolvable SMTP host, no worker, no S3.
# Row data is never printed (pg_restore stderr can contain row fragments, so it is reduced to a count).
# Waits (max 10 min) for a running live deploy / backup / PITR / WAL-archive job first; warns if the live monitor is red.
# Every container is limited (memory, cpu-shares), labelled, and gets oom_score_adj 500 (killed before the live stack).
# Env: IGNORE_LIVE_BUSY=1  REHEARSE_MAX_DB_MB (default 4096)  REHEARSE_DEBUG=1 (print filtered pg_restore errors)  SKIP_ROLLBACK_CHECK=1
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"
ensure_deploy_user "$@"
init_log rehearse-migrate
wait_live_quiet
live_monitor_note
log_load "before"
MAX_DB_MB="${REHEARSE_MAX_DB_MB:-4096}"
RID="$(date -u +%m%d%H%M%S)"
PFX="neryth-rehearse-${RID}"
NET="${PFX}-net"; RDB="${PFX}-db"; RREDIS="${PFX}-redis"; ROLD="${PFX}-old"; RVOL="${PFX}-data"
LABEL="ops.neryth.rehearsal=${RID}"
TMP="$(mktemp -d)"; chmod 700 "$TMP"
RC=0

cleanup() {
    local rc=$?
    set +e
    trap - ERR  # the ERR trap assigns rc (dynamic scope): a harmless non-zero below turned a green run into exit 1
    log "cleanup: removing every ${PFX}-* object"
    docker rm -f -v "$ROLD" "$RREDIS" "$RDB" >/dev/null 2>&1
    docker ps -aq --filter "label=${LABEL}" | xargs -r docker rm -f -v >/dev/null 2>&1
    docker volume rm "$RVOL" >/dev/null 2>&1
    docker network rm "$NET" >/dev/null 2>&1
    rm -rf "$TMP"
    left="$( { docker ps -a --format '{{.Names}}' | grep "^${PFX}" ; docker volume ls -q | grep "^${PFX}" ; docker network ls --format '{{.Name}}' | grep "^${PFX}"; } 2>/dev/null)"
    if [ -z "$left" ]; then log "cleanup verified: no rehearsal container, volume or network remains (the copy is gone)"; else warn "LEFTOVER objects: ${left}"; fi
    exit "$rc"
}
trap cleanup EXIT

need_cmd docker; need_cmd python3; need_cmd openssl
docker image inspect "$APP_IMAGE_NAME" >/dev/null 2>&1 || die "candidate image ${APP_IMAGE_NAME} not found; run up.sh first (it builds it)"

step "live identity snapshot + sizing"
BEFORE="${TMP}/live-before.txt"; live_snapshot >"$BEFORE"
LIVE_DB="$(docker ps -q --filter "label=com.docker.compose.project=${LIVE_PROJECT}" --filter 'label=com.docker.compose.service=db' | head -n1)"
LIVE_BACKEND="$(docker ps -q --filter "label=com.docker.compose.project=${LIVE_PROJECT}" --filter 'label=com.docker.compose.service=backend' | head -n1)"
[ -n "$LIVE_DB" ] && [ -n "$LIVE_BACKEND" ] || die "live db/backend containers not found"
IFS='|' read -r PGUSER PGDB < <(docker exec "$LIVE_DB" sh -c 'printf "%s|%s\n" "$POSTGRES_USER" "$POSTGRES_DB"')
[ -n "$PGUSER" ] && [ -n "$PGDB" ] || die "could not read the live database user/name"
DB_MB="$(docker exec "$LIVE_DB" psql -U "$PGUSER" -d "$PGDB" -qAt -c 'select (pg_database_size(current_database())/1024/1024)::int')"
disk_free_mb="$(df -BM --output=avail / | tail -n1 | tr -dc '0-9')"
mem_avail_mb="$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)"
log "live database size: ${DB_MB} MB; host free disk ${disk_free_mb} MB; MemAvailable ${mem_avail_mb} MB"
[ "$DB_MB" -le "$MAX_DB_MB" ] || die "live DB is ${DB_MB} MB (> REHEARSE_MAX_DB_MB=${MAX_DB_MB}); raise the limit deliberately"
[ "$disk_free_mb" -ge $(( DB_MB * 3 + 4096 )) ] || die "not enough free disk for a 3x copy (restore + WAL + indexes)"
[ "$mem_avail_mb" -ge 3000 ] || die "need ~2 GB of free memory for the rehearsal containers"
DB_IMAGE_ID="$(docker inspect --format '{{.Image}}' "$LIVE_DB")"
REDIS_IMAGE_ID="$(docker inspect --format '{{.Image}}' "$(docker ps -q --filter "label=com.docker.compose.project=${LIVE_PROJECT}" --filter 'label=com.docker.compose.service=redis' | head -n1)")"
OLD_IMAGE_ID="$(docker inspect --format '{{.Image}}' "$LIVE_BACKEND")"
log "rollback target (image of the running live backend): ${OLD_IMAGE_ID:0:19}"

step "isolated copy target: --internal network, unpublished Postgres"
docker network create --internal --label "$LABEL" "$NET" >/dev/null
docker volume create --label "$LABEL" "$RVOL" >/dev/null
RPW="$(openssl rand -hex 24)"
POSTGRES_PASSWORD="$RPW" docker run -d --name "$RDB" --network "$NET" --label "$LABEL" -v "${RVOL}:/var/lib/postgresql/data" \
    --memory 768m --cpu-shares 128 --oom-score-adj 500 -e POSTGRES_PASSWORD -e "POSTGRES_USER=${PGUSER}" -e "POSTGRES_DB=${PGDB}" \
    "$DB_IMAGE_ID" postgres -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c max_wal_size=2GB >/dev/null
for _ in $(seq 1 60); do docker exec "$RDB" pg_isready -U "$PGUSER" -d "$PGDB" >/dev/null 2>&1 && break; sleep 2; done
docker exec "$RDB" pg_isready -U "$PGUSER" -d "$PGDB" >/dev/null || die "rehearsal Postgres did not start"
rpsql() { docker exec -i "$RDB" psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U "$PGUSER" -d "$PGDB" "$@"; }
APPPW="$(openssl rand -hex 24)"
provision() { APP_DB_USER=neryth_app APP_DB_PASSWORD="$APPPW" docker exec -i -e APP_DB_USER -e APP_DB_PASSWORD "$RDB" \
    psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U "$PGUSER" -d "$PGDB" <"${SCRIPT_DIR}/sql/provision-roles.sql" >/dev/null; }
rpsql -c "CREATE ROLE app_tenant_role NOLOGIN" >/dev/null 2>&1 || true
rpsql -c "CREATE ROLE neryth_app LOGIN PASSWORD '${APPPW}'" >/dev/null 2>&1 || true

step "copy: pg_dump | pg_restore (no dump file on disk)"
T0=$(date +%s)
set +e
docker exec "$LIVE_DB" nice -n 15 pg_dump -U "$PGUSER" -d "$PGDB" --format=custom --no-password --lock-wait-timeout=10s 2>"${TMP}/dump.err" \
    | docker exec -i "$RDB" pg_restore -U "$PGUSER" -d "$PGDB" --single-transaction --exit-on-error --no-password 2>"${TMP}/restore.err"
pipe_rc=("${PIPESTATUS[@]}")
set -e
log "pg_dump exit=${pipe_rc[0]} pg_restore exit=${pipe_rc[1]} in $(( $(date +%s) - T0 )) s; dump stderr lines=$(wc -l <"${TMP}/dump.err"), restore stderr lines=$(wc -l <"${TMP}/restore.err")"
if [ "${pipe_rc[0]}" != "0" ] || [ "${pipe_rc[1]}" != "0" ]; then
    [ "${REHEARSE_DEBUG:-0}" = "1" ] && grep -E '^pg_(dump|restore): (error|warning)' "${TMP}/restore.err" "${TMP}/dump.err" | cut -c1-200 | head -n 10
    die "copy failed (re-run with REHEARSE_DEBUG=1 for the filtered error lines; row data is never printed otherwise)"
fi
provision
COUNT_SQL_PLAN="select coalesce(plan,'(null)') as plan, count(*) as tenants, min(\"maxUsers\") as min_max_users, max(\"maxUsers\") as max_max_users from companies group by plan order by plan"
COUNT_SQL_MIG="select count(*) as total, count(*) filter (where finished_at is not null and rolled_back_at is null) as finished, count(*) filter (where finished_at is null and rolled_back_at is null) as unfinished, count(*) filter (where rolled_back_at is not null) as rolled_back from _prisma_migrations"
report() { # label
    echo "  -- ${1}: tenants per plan (plan | tenants | min maxUsers | max maxUsers)"
    rpsql -F ' | ' -c "$COUNT_SQL_PLAN" | sed 's/^/     /'
    echo "  -- ${1}: _prisma_migrations (total | finished | unfinished | rolled_back)"
    rpsql -F ' | ' -c "$COUNT_SQL_MIG" | sed 's/^/     /'
    rpsql -c "select migration_name from _prisma_migrations where finished_at is not null and rolled_back_at is null order by 1" >"${TMP}/applied-${1}.txt"
}
CAND_DIRS="${TMP}/candidate-migrations.txt"
docker run --rm --network none --label "$LABEL" --oom-score-adj 500 --memory 128m --entrypoint sh "$APP_IMAGE_NAME" -c 'ls /app/backend/prisma/migrations' | grep -v '\.toml$' | sort >"$CAND_DIRS"
step "BEFORE migration (counts only)"
report before
echo "  -- pending migrations (in candidate image, not yet applied):"
comm -23 "$CAND_DIRS" <(sort "${TMP}/applied-before.txt") | sed 's/^/     /'
PENDING_N="$(comm -23 "$CAND_DIRS" <(sort "${TMP}/applied-before.txt") | wc -l | tr -d ' ')"

step "prisma migrate deploy (candidate image) on the copy"
T1=$(date +%s)
set +e
DATABASE_URL="postgresql://${PGUSER}:${RPW}@${RDB}:5432/${PGDB}?schema=public" DIRECT_URL="postgresql://${PGUSER}:${RPW}@${RDB}:5432/${PGDB}?schema=public" \
    docker run --rm --network "$NET" --label "$LABEL" --memory 512m --cpu-shares 128 --oom-score-adj 500 -e DATABASE_URL -e DIRECT_URL -e CHECKPOINT_DISABLE=1 -e PRISMA_HIDE_UPDATE_MESSAGE=1 \
    -w /app/backend "$APP_IMAGE_NAME" npx prisma migrate deploy >"${TMP}/migrate.out" 2>&1
mig_rc=$?
set -e
MIG_S=$(( $(date +%s) - T1 ))
grep -Ev 'postgresql://|DETAIL|Key \(' "${TMP}/migrate.out" | tail -n 30 | sed 's/^/     /'
log "prisma migrate deploy exit=${mig_rc}, duration ${MIG_S} s, ${PENDING_N} migration(s) were pending"
[ "$mig_rc" = "0" ] || { RC=1; die "migrate deploy FAILED on the copy of live data: the release must not be deployed until this is understood"; }
provision

step "AFTER migration (counts only)"
report after
echo "  -- pending after migrate (must be empty):"
comm -23 "$CAND_DIRS" <(sort "${TMP}/applied-after.txt") | sed 's/^/     /'
echo "  -- newly applied: $(comm -13 <(sort "${TMP}/applied-before.txt") <(sort "${TMP}/applied-after.txt") | wc -l | tr -d ' ')"

if [ "${SKIP_ROLLBACK_CHECK:-0}" = "1" ]; then
    log "rollback check skipped (SKIP_ROLLBACK_CHECK=1)"
else
    step "rollback proof: the OLD (currently live) backend image against the migrated copy"
    ROLLPW="$(openssl rand -hex 24)"
    docker run -d --name "$RREDIS" --network "$NET" --label "$LABEL" --memory 96m --oom-score-adj 500 -e "REDIS_PASSWORD=${ROLLPW}" "$REDIS_IMAGE_ID" \
        sh -c 'exec redis-server --save "" --appendonly no --requirepass "$REDIS_PASSWORD" --maxmemory 64mb --maxmemory-policy noeviction' >/dev/null
    r() { openssl rand -hex 32; }
    {
        echo "NODE_ENV=production"; echo "PORT=3001"; echo "RUN_BULLMQ_WORKERS=false"
        echo "DATABASE_URL=postgresql://neryth_app:${APPPW}@${RDB}:5432/${PGDB}?schema=public"
        echo "DIRECT_URL=postgresql://neryth_app:${APPPW}@${RDB}:5432/${PGDB}?schema=public"
        echo "JWT_SECRET=$(r)"; echo "ADMIN_JWT_SECRET=$(r)"; echo "ADMIN_SESSION_HMAC_SECRET=$(r)"; echo "SECRET_ENCRYPTION_KEY=$(r)"
        echo "SIGNED_URL_SECRET=$(r)"; echo "SELF_REGISTRATION_HMAC_SECRET=$(r)"; echo "EMAIL_DELIVERY_CORRELATION_SECRET=$(r)"
        echo "APP_DOMAIN=neryth.com"; echo "APP_URL=https://rehearsal.invalid"; echo "FRONTEND_URL=https://rehearsal.invalid"; echo "ALLOWED_ORIGINS=https://rehearsal.invalid"
        echo "COOKIE_DOMAIN="
        echo "TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA"; echo "TURNSTILE_EXPECTED_HOSTNAME=rehearsal.invalid"
        echo "TURNSTILE_EXPECTED_HOSTNAMES=rehearsal.invalid"; echo "TURNSTILE_EXPECTED_ACTION=user-login"
        echo "REDIS_HOST=${RREDIS}"; echo "REDIS_PORT=6379"; echo "REDIS_PASSWORD=${ROLLPW}"; echo "REDIS_URL=redis://:${ROLLPW}@${RREDIS}:6379"
        echo "SMTP_HOST=smtp.rehearsal.invalid"; echo "SMTP_PORT=587"; echo "SMTP_USER=none"; echo "SMTP_PASS=$(r)"
        echo "EMAIL_FROM=noreply@rehearsal.invalid"; echo "TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE=default"
        echo "STORAGE_PROVIDER=local"; echo "LOCAL_STORAGE_PRODUCTION_ENABLED=true"; echo "UPLOAD_DIR=/app/uploads"
        echo "AI_ENABLED=false"; echo "LOG_TO_FILE=false"; echo "CUTOVER_WRITE_MODE=blocked"; echo "SELF_REGISTRATION_MODE=disabled"
    } >"${TMP}/old.env"
    chmod 600 "${TMP}/old.env"
    # The live image was built by `docker compose build`, so it carries com.docker.compose.project=<live project>; a plain
    # `docker run` inherits that label and the container would look like a member of the live compose project.
    docker run -d --name "$ROLD" --network "$NET" --label "$LABEL" --label "com.docker.compose.project=${PFX}" --label "com.docker.compose.service=rehearse-old" --memory 512m --cpu-shares 128 --oom-score-adj 500 --env-file "${TMP}/old.env" "$OLD_IMAGE_ID" >/dev/null
    ok_live=0
    for _ in $(seq 1 45); do
        if docker exec "$ROLD" wget -q -O - --timeout=3 http://127.0.0.1:3001/api/health/live >"${TMP}/live.out" 2>/dev/null; then ok_live=1; break; fi
        [ "$(docker inspect --format '{{.State.Running}}' "$ROLD")" = "true" ] || break
        sleep 2
    done
    if [ "$ok_live" = "1" ]; then
        log "OLD image /api/health/live answered: $(head -c 120 "${TMP}/live.out")"
        if docker exec "$ROLD" wget -q -O - --timeout=5 http://127.0.0.1:3001/api/health/ready >"${TMP}/ready.out" 2>/dev/null; then
            log "OLD image /api/health/ready answered: $(head -c 160 "${TMP}/ready.out")"
        else
            warn "OLD image /api/health/ready did not answer 200 (it also checks Redis/ClamAV/queues the rehearsal does not provide); inspect only if /live also failed"
        fi
        docker exec "$ROLD" node -e "const {PrismaClient}=require('@prisma/client');const p=new PrismaClient();p.company.count().then(c=>{console.log('OLD prisma client reads companies on the new schema: '+c+' rows');return p.\$disconnect()}).catch(e=>{console.log('OLD prisma client read FAILED: '+String(e.message).split('\n')[0].slice(0,140));process.exit(2)})" \
            || { RC=1; warn "old client could not read the migrated schema"; }
        log "ROLLBACK CHECK PASSED: the image that is live now boots and reads the migrated schema (code rollback is safe with respect to schema; data written by new code is out of scope)"
    else
        RC=1
        warn "old backend did not become live; last log lines (secret-free config validation messages):"
        docker logs --tail 15 "$ROLD" 2>&1 | grep -Ev 'postgresql://|redis://' | cut -c1-200 | sed 's/^/     /'
    fi
fi

step "live stack comparison"
log_load "end"
live_guard "$BEFORE"
[ "$RC" = "0" ] || die "rehearsal finished with problems (see above)"
log "REHEARSAL OK: ${PENDING_N} pending migration(s) applied to a copy of live data in ${MIG_S} s; copy will now be deleted"
