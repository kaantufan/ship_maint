#!/usr/bin/env bash
# Run the repo's Postgres-backed tests against a throwaway Postgres + Redis, all inside containers (the host needs no Node).
#
#   nohup bash /home/nerythdeploy/neryth-staging/ops/staging/dbtests.sh >/dev/null 2>&1 &
#   options: --all-postgres   every *.postgres.test.ts (27 files) instead of the 21-file isolation suite
#   env:     ONLY=<name part>  only that contract package, e.g. ONLY=mobile-work-order-review (implies --all-postgres)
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
# Nine test files check their own "disposable database" contract (exact sentinel values, database-name prefix, role, run
# nonce, manifest, marked tenants, fingerprint, own on/off variables). They are NOT run in the shared vitest call: each
# one gets its own database cut from a migrated template inside the same Postgres container (still --network none) and
# its own vitest call, with exactly the environment its guard asks for. The guards and the tests are untouched.
# Contracts and their CI/harness counterparts: kanit/2026-12-17/staging/DBTESTS-SOZLESME.md.
# Output: counts and failing file names only, then one PASS/FAIL block per package. Env: IGNORE_LIVE_BUSY=1
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"
ensure_deploy_user "$@"
ALL_PG=0
for arg in "$@"; do case "$arg" in --all-postgres) ALL_PG=1 ;; *) die "unknown argument: $arg" ;; esac; done
# ONLY=<part of a contract package's file name>: run just that package (no shared run), e.g. ONLY=mobile-work-order-review
ONLY="${ONLY:-}"
[[ -z "$ONLY" || "$ONLY" =~ ^[A-Za-z0-9._-]+$ ]] || die "ONLY may contain only letters, digits, . _ -"
[ -z "$ONLY" ] || ALL_PG=1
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
    trap - ERR  # the ERR trap assigns rc (dynamic scope): a harmless non-zero below turned a green run into exit 1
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
    stg_build dbtest
fi
live_guard "$BEFORE"

step "throwaway Postgres (no network) + Redis in the same namespace"
PGPW="$(openssl rand -hex 20)"; APPPW="$(openssl rand -hex 20)"; RDPW="$(openssl rand -hex 20)"; E2EPW="$(openssl rand -hex 32)"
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
# Migrated, empty template for the per-package databases (nothing has connected to neryth_test beyond the steps above)
# and the superuser role the mobile e2e-style suites expect (same as the POSTGRES_USER of their own harness container).
docker exec "$PGC" psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U postgres -d postgres -c "CREATE DATABASE neryth_tpl TEMPLATE neryth_test" >/dev/null
printf "CREATE ROLE neryth_e2e LOGIN SUPERUSER PASSWORD '%s'\n" "$E2EPW" | docker exec -i "$PGC" psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U postgres -d postgres >/dev/null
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
# Files that own a disposable-database contract: run one by one in run_package, never in the shared call below.
cat >"${TMP}/special.txt" <<'LIST'
src/__tests__/integration/mobile-account-authority.postgres.test.ts
src/__tests__/integration/mobile-push-revocation.postgres.test.ts
src/__tests__/integration/mobile-attachment-trigger.postgres.test.ts
src/__tests__/integration/compliance-evidence-lifecycle.postgres.test.ts
src/__tests__/integration/hostile-isolation-release-gate.postgres.test.ts
src/__tests__/integration/mobile-sync-conflicts.postgres.test.ts
src/__tests__/integration/mobile-sync-hostile.postgres.test.ts
src/__tests__/integration/mobile-work-order-review.postgres.test.ts
src/__tests__/integration/document-malware-reconciliation-lease.postgres.test.ts
LIST
grep -vxFf "${TMP}/special.txt" "${TMP}/files.txt" >"${TMP}/generic.txt" || true
grep -xFf "${TMP}/special.txt" "${TMP}/files.txt" >"${TMP}/pkgs.txt" || true
if [ -n "$ONLY" ]; then
    grep -F -- "$ONLY" "${TMP}/pkgs.txt" >"${TMP}/pkgs.only" || true
    [ -s "${TMP}/pkgs.only" ] || die "ONLY=${ONLY} matches no contract package; candidates: $(sed 's|.*/||; s|\.postgres\.test\.ts||' "${TMP}/special.txt" | tr '\n' ' ')"
    mv "${TMP}/pkgs.only" "${TMP}/pkgs.txt"; : >"${TMP}/generic.txt"
fi
log "$(wc -l <"${TMP}/generic.txt") file(s) in the shared run + $(wc -l <"${TMP}/pkgs.txt") contract package(s) run one by one; $(wc -l <"${TMP}/urlvars.txt") per-test database URL variable(s) point the shared run at the throwaway database"

step "vitest (serial; output reduced to counts and failing files)"
{
    echo "NODE_ENV=test"; echo "RUN_POSTGRES_INTEGRATION=1"
    echo "REDIS_HOST=127.0.0.1"; echo "REDIS_PORT=6379"; echo "REDIS_PASSWORD=${RDPW}"; echo "REDIS_URL=redis://:${RDPW}@127.0.0.1:6379"
    echo "JWT_SECRET=$(openssl rand -hex 32)"; echo "ADMIN_JWT_SECRET=$(openssl rand -hex 32)"
} >"${TMP}/common.env"
{
    cat "${TMP}/common.env"
    echo "DATABASE_URL=${APP_URL_DB}"; echo "DIRECT_URL=${OWNER_URL_DB}"
    echo "NERYTH_TASK4_COMPLAINT_SCHEMA=${SCHEMA}"
    while read -r v; do [ -n "$v" ] && echo "${v}=${APP_URL_DB}"; done <"${TMP}/urlvars.txt"
} >"${TMP}/test.env"
chmod 600 "${TMP}/test.env"
T0=$(date +%s)
set +e
if [ -s "${TMP}/generic.txt" ]; then
# shellcheck disable=SC2046
timeout -k 30 3000 docker run --rm --init --network "container:${PGC}" --memory 1536m --cpus 1 --cpu-shares 128 --oom-score-adj 500 --label "$LABEL" -w /app/backend --env-file "${TMP}/test.env" \
    "$TEST_IMAGE_NAME" npx vitest run $(tr '\n' ' ' <"${TMP}/generic.txt") --no-file-parallelism --maxWorkers=1 >"${TMP}/vitest.out" 2>&1
VRC=$?
else : >"${TMP}/vitest.out"; VRC=0; log "ONLY=${ONLY}: shared run skipped"; fi
set -e
log "vitest exit=${VRC} after $(( $(date +%s) - T0 )) s"
sed 's/\x1b\[[0-9;]*m//g' "${TMP}/vitest.out" | grep -E '^ *(Test Files|Tests|Duration) ' | sed 's/^/    /' || true # ONLY runs have no shared output
echo "    failing files:"
sed 's/\x1b\[[0-9;]*m//g' "${TMP}/vitest.out" | grep -E '^ *(FAIL|❯) .*\.test\.ts' | sed -E 's/ >.*//' | sort -u | head -n 40 | sed 's/^/      /' || true # a green run has no failing file: grep exits 1
[ "$VRC" = "0" ] || warn "some tests failed or could not run; compare the failing file list above with a run on a quiet host before judging the candidate"

step "contract packages (own database + exact environment per test file; one vitest call each)"
PSQL_IMAGE_NAME="${TEST_IMAGE_NAME}-psql" # test image + the psql client mobile-attachment-trigger spawns (one small apk download, like linuxgates.sh)
RUNNER_FLAGS=(--rm --init --network "container:${PGC}" --memory 1536m --cpus 1 --cpu-shares 128 --oom-score-adj 500 --label "$LABEL" -w /app/backend)
PKG_PASS=0; PKG_FAIL=0; PKG_SKIP=0
run_package() { # $1 = test file (relative to /app/backend)
    local f="$1" base n db prefix user pw url image="$TEST_IMAGE_NAME" cmd out rc counts passed
    local mounts=()
    base="$(basename "$f" .postgres.test.ts)"; out="${TMP}/pkg-${base}.out"
    n="$(openssl rand -hex 16)"; user=neryth_app; pw="$APPPW"; cmd=(npx vitest run "$f" --no-file-parallelism --maxWorkers=1)
    case "$base" in
        mobile-account-authority) prefix=neryth_mobile_account_authority ;;
        mobile-push-revocation | mobile-sync-* | mobile-work-order-review) prefix=neryth_mobile_push_race; user=neryth_e2e; pw="$E2EPW" ;;
        *) prefix=neryth_mobile_attachment_trigger ;; # attachment-trigger, compliance-evidence, hostile-isolation, reconciliation-lease
    esac
    case "$base" in
        mobile-sync-* | mobile-work-order-review) mounts=(-v "${SCRIPT_DIR}/dbtests:/opt/staging/dbtests:ro"); cmd=(node /opt/staging/dbtests/sync-prep.cjs "$f") ;;
        mobile-attachment-trigger) image="$PSQL_IMAGE_NAME" ;;
    esac
    if [ "$image" = "$PSQL_IMAGE_NAME" ] && ! { docker image inspect "$image" >/dev/null 2>&1 || stg_build dbtest-psql; }; then
        PKG_SKIP=$((PKG_SKIP + 1)); echo "  NOT RUN  ${base}: the psql client image could not be built (apk download failed?); the test spawns psql"; return 0
    fi
    db="${prefix}_${n:0:12}"; url="postgresql://${user}:${pw}@127.0.0.1:5432/${db}?schema=public"
    docker exec "$PGC" psql --no-psqlrc -v ON_ERROR_STOP=1 -qAt -U postgres -d postgres -c "CREATE DATABASE \"${db}\" TEMPLATE neryth_tpl OWNER postgres" >/dev/null \
        || { PKG_SKIP=$((PKG_SKIP + 1)); echo "  NOT RUN  ${base}: could not create database ${db} from the template"; return 0; }
    {
        cat "${TMP}/common.env"
        echo "DATABASE_URL=${url}"; echo "DIRECT_URL=${url}"
        case "$base" in
            mobile-account-authority) echo "NERYTH_MOBILE_ACCOUNT_AUTHORITY_TEST_DATABASE_URL=${url}"; echo "NERYTH_MOBILE_ACCOUNT_AUTHORITY_TEST_SENTINEL=DISPOSABLE_MOBILE_ACCOUNT_AUTHORITY_V1" ;;
            mobile-push-revocation) echo "NERYTH_MOBILE_PUSH_RACE_TEST_DATABASE_URL=${url}" ;;
            mobile-attachment-trigger) echo "NERYTH_MOBILE_ATTACHMENT_TRIGGER_TEST_DATABASE_URL=${url}" ;;
            compliance-evidence-lifecycle) echo "NERYTH_COMPLIANCE_EVIDENCE_TEST_DATABASE_URL=${url}" ;;
            hostile-isolation-release-gate) echo "NERYTH_HOSTILE_ISOLATION_RELEASE_GATE_DATABASE_URL=${url}" ;;
            document-malware-reconciliation-lease) echo "RUN_DOCUMENT_MALWARE_RECONCILIATION_POSTGRES=1"; echo "NERYTH_DOCUMENT_MALWARE_RECONCILIATION_TEST_DATABASE_URL=${url}" ;;
            mobile-sync-conflicts) echo "NERYTH_MOBILE_SYNC_CONFLICT_TEST_DATABASE_URL=${url}"; echo "NERYTH_MOBILE_SYNC_CONFLICT_TEST_SENTINEL=NERYTH_DISPOSABLE_MOBILE_SYNC_CONFLICTS" ;;
            mobile-sync-hostile | mobile-work-order-review) echo "NERYTH_MOBILE_SYNC_HOSTILE_TEST_DATABASE_URL=${url}"; echo "NERYTH_MOBILE_SYNC_HOSTILE_TEST_SENTINEL=NERYTH_DISPOSABLE_MOBILE_SYNC_HOSTILE" ;;
        esac
        case "$base" in
            mobile-sync-* | mobile-work-order-review)
                echo "NERYTH_MOBILE_SYNC_TEST_MODE=NERYTH_DISPOSABLE_MOBILE_E2E"; echo "NERYTH_MOBILE_SYNC_TEST_RUN_NONCE=${n}"
                echo "NERYTH_MOBILE_SYNC_TEST_MANIFEST=/tmp/neryth-mobile-e2e.${n}/manifest.json" ;;
        esac
    } >"${TMP}/pkg.env"
    chmod 600 "${TMP}/pkg.env"
    set +e
    timeout -k 30 600 docker run "${RUNNER_FLAGS[@]}" --env-file "${TMP}/pkg.env" "${mounts[@]}" "$image" "${cmd[@]}" >"$out" 2>&1
    rc=$?
    set -e
    sed -i 's/\x1b\[[0-9;]*m//g' "$out"
    counts="$(grep -E '^ *Tests ' "$out" | head -n1 | sed -E 's/^ *Tests +//' || true)"
    passed="$(printf '%s' "$counts" | grep -oE '[0-9]+ passed' | head -n1 | cut -d' ' -f1 || true)"
    if [ "$rc" = "0" ] && [ "${passed:-0}" -gt 0 ]; then
        PKG_PASS=$((PKG_PASS + 1)); echo "  PASS  ${base}  (db ${db}; tests: ${counts})"
    else
        PKG_FAIL=$((PKG_FAIL + 1)); echo "  FAIL  ${base}  (db ${db}; exit ${rc}; tests: ${counts:-none reported})"
        # first error lines; connection strings, passwords and row values (DETAIL / Key (...)) are dropped
        grep -E 'Error|error:|Command failed|sync-prep failed|FAIL ' "$out" | grep -Ev 'postgresql://|redis://|PASSWORD|password=|DETAIL|Key \(' | head -n 4 | cut -c1-240 | sed 's/^/      /' || true
    fi
}
mapfile -t PKGS <"${TMP}/pkgs.txt"
for pkg_file in "${PKGS[@]}"; do run_package "$pkg_file"; done
log "PACKAGES: ${#PKGS[@]} listed -> ${PKG_PASS} PASS, ${PKG_FAIL} FAIL, ${PKG_SKIP} NOT RUN"

step "live stack comparison"
log_load "end"
live_guard "$BEFORE"
[ "$VRC" = "0" ] && [ "$PKG_FAIL" = "0" ] && [ "$PKG_SKIP" = "0" ] && log "DB TESTS PASSED" || die "DB TESTS NOT CLEAN (shared run exit ${VRC}; packages ${PKG_FAIL} failed, ${PKG_SKIP} not run)"
