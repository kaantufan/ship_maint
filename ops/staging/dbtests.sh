#!/usr/bin/env bash
# Run the repo's Postgres-backed tests against a throwaway Postgres + Redis, all inside containers (the host needs no Node).
#
#   nohup bash /home/nerythdeploy/neryth-staging/ops/staging/dbtests.sh >/dev/null 2>&1 &
#   options: --all-postgres   every *.postgres.test.ts (27 files) instead of the 21-file isolation suite
#
# scripts/rehearse-release.sh and run-guarded-predeploy-acceptance.sh are NOT reused: they need host Node/npm/prisma
# and a clean worktree on the machine running them, which this server deliberately does not have.
# Layout: Postgres runs with --network none; Redis and the test runner join ITS network namespace, so everything
# talks over 127.0.0.1 inside one namespace (several tests refuse any non-loopback database host) and nothing can
# reach the internet or any other container. No ports, no volumes (data lives in the container and is deleted on exit).
# Resources: ~2.3 GB RAM for the duration. Postgres and the runner are each capped at 1 CPU (--cpus 1) with low
# --cpu-shares 128 (live containers win when the CPU is contended), so at most 2 CPUs in total; both get --oom-score-adj 500
# and --memory limits; the runner has --init and a hard timeout (timeout -k 30 3000). The test-image build (first run only)
# is NOT throttled: nice/ionice only lower the priority of the `docker build` CLI, BuildKit inside dockerd ignores them.
# The goal is not to turn the live monitor red: it waits for live deploy/backup/PITR jobs first (max 10 min) and prints load.
# Output: counts and failing file names only. Env: IGNORE_LIVE_BUSY=1
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"
ensure_deploy_user "$@"
ALL_PG=0
for arg in "$@"; do case "$arg" in --all-postgres) ALL_PG=1 ;; *) die "unknown argument: $arg" ;; esac; done
init_log dbtests
wait_live_quiet
live_monitor_note
log_load "before"
RID="$(date -u +%m%d%H%M%S)"
PGC="neryth-dbtests-${RID}-pg"; RDC="neryth-dbtests-${RID}-redis"
LABEL="ops.neryth.dbtests=${RID}"
TMP="$(mktemp -d)"; chmod 700 "$TMP"
cleanup() {
    local rc=$?
    set +e
    docker rm -f -v "$RDC" "$PGC" >/dev/null 2>&1
    docker ps -aq --filter "label=${LABEL}" | xargs -r docker rm -f -v >/dev/null 2>&1 # runner/helper containers left by a timeout
    rm -rf "$TMP"
    log "cleanup done (containers ${PGC}, ${RDC} removed)"
    exit "$rc"
}
trap cleanup EXIT
need_cmd docker

step "live identity snapshot + preflight"
BEFORE="${TMP}/live-before.txt"; live_snapshot >"$BEFORE"
mem_avail_mb="$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)"
[ "$mem_avail_mb" -ge 4000 ] || die "only ${mem_avail_mb} MB available; the tests need ~2.2 GB"
load1="$(cut -d' ' -f1 /proc/loadavg)"
awk -v l="$load1" 'BEGIN { exit !(l > 2.5) }' && die "load average ${load1} is high; run this when the host is quiet"
DB_IMAGE_ID="$(docker inspect --format '{{.Image}}' "$(docker ps -q --filter "label=com.docker.compose.project=${LIVE_PROJECT}" --filter 'label=com.docker.compose.service=db' | head -n1)")"
REDIS_IMAGE_ID="$(docker inspect --format '{{.Image}}' "$(docker ps -q --filter "label=com.docker.compose.project=${LIVE_PROJECT}" --filter 'label=com.docker.compose.service=redis' | head -n1)")"
cd "$STG_DIR"
git cat-file -e "${CANDIDATE_SHA}^{commit}" 2>/dev/null || die "expected candidate ${CANDIDATE_SHA} is not in this clone"
git merge-base --is-ancestor "$CANDIDATE_SHA" HEAD || die "clone HEAD does not contain the expected candidate ${CANDIDATE_SHA}"
log "testing source tree: HEAD $(git rev-parse HEAD) (expected candidate ${CANDIDATE_SHA})"

step "test image (builder stage of Dockerfile.backend: dev dependencies + sources + vitest)"
if docker image inspect "$TEST_IMAGE_NAME" >/dev/null 2>&1; then
    log "image ${TEST_IMAGE_NAME} exists"
else
    log_load "before test-image build (BuildKit in dockerd is not throttled by nice/ionice)"
    DOCKER_BUILDKIT=1 ionice -c3 nice -n 19 docker build --pull=false --target builder -f Dockerfile.backend -t "$TEST_IMAGE_NAME" "$STG_DIR"
fi
live_guard "$BEFORE"

step "throwaway Postgres (no network) + Redis in the same namespace"
PGPW="$(openssl rand -hex 20)"; APPPW="$(openssl rand -hex 20)"; RDPW="$(openssl rand -hex 20)"
POSTGRES_PASSWORD="$PGPW" docker run -d --name "$PGC" --network none --label "$LABEL" --memory 768m --cpus 1 --cpu-shares 128 --oom-score-adj 500 \
    -e POSTGRES_PASSWORD -e POSTGRES_DB=neryth_test "$DB_IMAGE_ID" postgres -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c max_connections=200 >/dev/null
for _ in $(seq 1 60); do docker exec "$PGC" pg_isready -U postgres -d neryth_test >/dev/null 2>&1 && break; sleep 2; done
docker exec "$PGC" pg_isready -U postgres -d neryth_test >/dev/null || die "test Postgres did not start"
REDIS_PASSWORD="$RDPW" docker run -d --name "$RDC" --network "container:${PGC}" --label "$LABEL" --memory 160m --oom-score-adj 500 \
    -e REDIS_PASSWORD "$REDIS_IMAGE_ID" sh -c 'exec redis-server --save "" --appendonly no --requirepass "$REDIS_PASSWORD" --bind 127.0.0.1 --maxmemory 128mb --maxmemory-policy noeviction' >/dev/null
sleep 2
docker exec "$RDC" redis-cli -a "$RDPW" --no-auth-warning ping | grep -q PONG || die "test Redis did not start"

APP_URL_DB="postgresql://neryth_app:${APPPW}@127.0.0.1:5432/neryth_test?schema=public"
OWNER_URL_DB="postgresql://postgres:${PGPW}@127.0.0.1:5432/neryth_test?schema=public"
provision() { APP_DB_USER=neryth_app APP_DB_PASSWORD="$APPPW" docker exec -i -e APP_DB_USER -e APP_DB_PASSWORD "$PGC" \
    psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U postgres -d neryth_test <"${SCRIPT_DIR}/sql/provision-roles.sql" >/dev/null; }

run_runner() { # extra docker args..., then command
    docker run --rm --init --network "container:${PGC}" --memory 1536m --cpus 1 --cpu-shares 128 --oom-score-adj 500 --label "$LABEL" -w /app/backend "$@"
}

step "schema: roles, prisma migrate deploy, grants"
provision
DATABASE_URL="$OWNER_URL_DB" DIRECT_URL="$OWNER_URL_DB" run_runner -e DATABASE_URL -e DIRECT_URL -e CHECKPOINT_DISABLE=1 \
    -e PRISMA_HIDE_UPDATE_MESSAGE=1 "$TEST_IMAGE_NAME" npx prisma migrate deploy 2>&1 | grep -Ev 'postgresql://|DETAIL|Key \(' | tail -n 5
provision
SCHEMA="task4_complaint_$(openssl rand -hex 12)"
docker exec "$PGC" psql --no-psqlrc -qAt -U postgres -d neryth_test -c "CREATE SCHEMA ${SCHEMA}" -c "GRANT USAGE, CREATE ON SCHEMA ${SCHEMA} TO neryth_app" >/dev/null

step "select test files"
docker run --rm --network none --label "$LABEL" --oom-score-adj 500 --memory 256m --entrypoint sh "$TEST_IMAGE_NAME" -c \
    "cd /app/backend && grep -rhoE '(NERYTH_[A-Z0-9_]*DATABASE_URL|PM_TEST_DATABASE_URL)' src | sort -u" >"${TMP}/urlvars.txt"
if [ "$ALL_PG" = "1" ]; then
    docker run --rm --network none --label "$LABEL" --oom-score-adj 500 --memory 256m --entrypoint sh "$TEST_IMAGE_NAME" -c "cd /app/backend && find src -name '*.postgres.test.ts' | sort" >"${TMP}/files.txt"
else
    # The isolation suite of scripts/run-guarded-predeploy-acceptance.sh.
    cat >"${TMP}/names.txt" <<'LIST'
src/__tests__/integration/auth-email-lifecycle.postgres.test.ts
src/services/tenantAccessInvitationMigration.test.ts
src/services/emailDeliveryWebhook.integration.test.ts
src/services/emailSubmissionQuarantineMigration.test.ts
src/services/securityEventOutboxService.integration.test.ts
src/services/sendgridDeliverabilityMonitor.integration.test.ts
src/__tests__/workOrderMaterialCommandGuardMigrationContract.test.ts
src/__tests__/integration/part-update.postgres.test.ts
src/__tests__/integration/inventory-supplier-concurrency.postgres.test.ts
src/__tests__/integration/material-request-po-receipt.postgres.test.ts
src/__tests__/integration/procurement-lifecycle.postgres.test.ts
src/__tests__/integration/purchase-order-cancel-receipt.postgres.test.ts
src/__tests__/integration/work-order-completion.postgres.test.ts
src/__tests__/integration/work-execution-lifecycle.postgres.test.ts
src/__tests__/integration/pm-thresholds.postgres.test.ts
src/__tests__/integration/shift-handover.postgres.test.ts
src/__tests__/integration/compliance-evidence-lifecycle.postgres.test.ts
src/__tests__/integration/notification-report-lifecycle.postgres.test.ts
src/__tests__/integration/operations-authorization-races.postgres.test.ts
src/__tests__/integration/mobile-attachment-trigger.postgres.test.ts
src/__tests__/integration/hostile-isolation-release-gate.postgres.test.ts
LIST
    docker run --rm -i --network none --label "$LABEL" --oom-score-adj 500 --memory 256m --entrypoint sh "$TEST_IMAGE_NAME" -c "cd /app/backend && for f in \$(cat); do [ -f \"\$f\" ] && echo \"\$f\" || echo \"MISSING \$f\" >&2; done" \
        <"${TMP}/names.txt" >"${TMP}/files.txt" 2>"${TMP}/missing.txt" || true
    [ ! -s "${TMP}/missing.txt" ] || warn "listed but not found in this candidate: $(wc -l <"${TMP}/missing.txt") file(s): $(tr '\n' ' ' <"${TMP}/missing.txt" | cut -c1-300)"
fi
log "$(wc -l <"${TMP}/files.txt") test file(s); $(wc -l <"${TMP}/urlvars.txt") per-test database URL variable(s) all pointing at the throwaway database"

step "vitest (serial; output reduced to counts and failing files)"
{
    echo "NODE_ENV=test"; echo "RUN_POSTGRES_INTEGRATION=1"
    echo "DATABASE_URL=${APP_URL_DB}"; echo "DIRECT_URL=${OWNER_URL_DB}"
    echo "REDIS_HOST=127.0.0.1"; echo "REDIS_PORT=6379"; echo "REDIS_PASSWORD=${RDPW}"; echo "REDIS_URL=redis://:${RDPW}@127.0.0.1:6379"
    echo "JWT_SECRET=$(openssl rand -hex 32)"; echo "ADMIN_JWT_SECRET=$(openssl rand -hex 32)"
    echo "NERYTH_TASK4_COMPLAINT_SCHEMA=${SCHEMA}"
    while read -r v; do [ -n "$v" ] && echo "${v}=${APP_URL_DB}"; done <"${TMP}/urlvars.txt"
} >"${TMP}/test.env"
chmod 600 "${TMP}/test.env"
T0=$(date +%s)
set +e
# shellcheck disable=SC2046
timeout -k 30 3000 docker run --rm --init --network "container:${PGC}" --memory 1536m --cpus 1 --cpu-shares 128 --oom-score-adj 500 --label "$LABEL" -w /app/backend --env-file "${TMP}/test.env" \
    "$TEST_IMAGE_NAME" npx vitest run $(tr '\n' ' ' <"${TMP}/files.txt") --no-file-parallelism --maxWorkers=1 >"${TMP}/vitest.out" 2>&1
VRC=$?
set -e
log "vitest exit=${VRC} after $(( $(date +%s) - T0 )) s"
sed 's/\x1b\[[0-9;]*m//g' "${TMP}/vitest.out" | grep -E '^ *(Test Files|Tests|Duration) ' | sed 's/^/    /'
echo "    failing files:"
sed 's/\x1b\[[0-9;]*m//g' "${TMP}/vitest.out" | grep -E '^ *(FAIL|❯) .*\.test\.ts' | sed -E 's/ >.*//' | sort -u | head -n 40 | sed 's/^/      /'
[ "$VRC" = "0" ] || warn "some tests failed or could not run; compare the failing file list above with a run on a quiet host before judging the candidate"

step "live stack comparison"
log_load "end"
live_guard "$BEFORE"
[ "$VRC" = "0" ] && log "DB TESTS PASSED" || die "DB TESTS NOT CLEAN (exit ${VRC})"
