#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXPECTED_SHA="${NERYTH_RELEASE_EXPECTED_SHA:-}"
SUITE="${NERYTH_RELEASE_SUITE:-}"
LOAD_PROFILE="${NERYTH_RELEASE_LOAD_PROFILE:-}"
TERM_GRACE_SECONDS=5

[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "Guarded release launcher requires an internal full SHA." >&2; exit 2; }
case "$SUITE" in focused|full|isolation|ai-rag|all) ;; *) echo "Guarded release launcher received an invalid suite." >&2; exit 2 ;; esac
[[ "$LOAD_PROFILE" == "none" ]] || { echo "Guarded release launcher refuses an unavailable load profile." >&2; exit 2; }

INITIAL_SHA="$(git -C "$ROOT_DIR" rev-parse HEAD)"
INITIAL_STATUS="$(git -C "$ROOT_DIR" status --porcelain --untracked-files=all)"
[[ "$INITIAL_SHA" == "$EXPECTED_SHA" && -z "$INITIAL_STATUS" ]] || {
  echo "Guarded release launcher requires the exact clean commit." >&2
  exit 2
}

RUN_DIR="$(mktemp -d "${TMPDIR:-/tmp}/neryth-release-rehearsal.XXXXXX")"
chmod 700 "$RUN_DIR"
if [[ "$(stat -f '%Lp' "$RUN_DIR" 2>/dev/null || stat -c '%a' "$RUN_DIR")" != 700 ]]; then
  echo "Release run directory is not mode 0700." >&2
  exit 2
fi

BOOTSTRAP_PATH="$RUN_DIR/runtime-bootstrap.json"
MANIFEST_PATH="$RUN_DIR/audit-launch.json"
FIXTURE_MANIFEST_PATH="$RUN_DIR/fixture-manifest.json"
PRELOAD_CONTROL_PATH="$RUN_DIR/loopback-preload-control.json"
BACKEND_LOG="$RUN_DIR/backend.log"
SIDECAR_LOG="$RUN_DIR/sidecar.log"
POSTGRES_ID=""
REDIS_ID=""
POSTGRES_PORT=""
REDIS_PORT=""
POSTGRES_USER=""
POSTGRES_PASSWORD=""
POSTGRES_DATABASE=""
BACKEND_PORT=""
SIDECAR_PORT=""
BACKEND_PID=""
BACKEND_PID_MARKER=""
SIDECAR_PID=""
SIDECAR_PID_MARKER=""
FIXTURE_CREATED=0
CLEANUP_RUNNING=0

AUDIT_USER_PASSWORD="$(openssl rand -hex 24)"
AUDIT_RUN_ID="$(date -u +%Y%m%d%H%M%S)-$(openssl rand -hex 4)"
AUDIT_COMPANY_ID="codex-audit-${AUDIT_RUN_ID}"
AUDIT_EMAIL_SUFFIX="$AUDIT_RUN_ID"
AUDIT_RUN_NONCE="$(openssl rand -hex 32)"
JWT_SECRET="$(openssl rand -hex 32)"
ADMIN_JWT_SECRET="$(openssl rand -hex 32)"
ADMIN_SESSION_HMAC_SECRET="$(openssl rand -hex 32)"
TURNSTILE_SECRET_KEY="$(openssl rand -hex 32)"
TURNSTILE_USER_TOKEN="$(openssl rand -hex 32)"
TURNSTILE_SITE_KEY="local-$(openssl rand -hex 16)"
PRELOAD_RUN_SENTINEL="$(openssl rand -hex 32)"

random_loopback_port() {
  env -i PATH="$PATH" HOME="${HOME:-}" node -e 'const n=require("node:net");const s=n.createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'
}

is_process_descendant() {
  local current="$1"
  local ancestor="$2"
  local parent=""
  while [[ "$current" =~ ^[0-9]+$ && "$current" -gt 1 ]]; do
    [[ "$current" == "$ancestor" ]] && return 0
    parent="$(ps -o ppid= -p "$current" 2>/dev/null | tr -d ' ')"
    [[ "$parent" =~ ^[0-9]+$ ]] || return 1
    current="$parent"
  done
  return 1
}

pid_marker() {
  ps -o lstart= -p "$1" 2>/dev/null | sed 's/^[[:space:]]*//;s/[[:space:]]*$//'
}

pid_matches_marker() {
  local pid="$1"
  local marker="$2"
  [[ -n "$pid" && -n "$marker" && "$(pid_marker "$pid")" == "$marker" ]]
}

listener_pid() {
  lsof -nP -iTCP@127.0.0.1:"$1" -sTCP:LISTEN -t 2>/dev/null | sort -u
}

terminate_attested_pid() {
  local pid="$1"
  local marker="$2"
  local port="$3"
  [[ -n "$pid" ]] || return 0
  kill -0 "$pid" 2>/dev/null || return 0
  local owned_listener
  owned_listener="$(listener_pid "$port" || true)"
  if [[ "$owned_listener" != "$pid" ]] || ! pid_matches_marker "$pid" "$marker"; then
    echo "Refusing to signal an unattested process on owned port $port." >&2
    return 1
  fi
  kill -TERM "$pid" 2>/dev/null || return 1
  local deadline=$((SECONDS + TERM_GRACE_SECONDS))
  while kill -0 "$pid" 2>/dev/null && (( SECONDS < deadline )); do sleep 0.1; done
  if kill -0 "$pid" 2>/dev/null; then
    if ! pid_matches_marker "$pid" "$marker"; then
      echo "PID identity changed during bounded shutdown; refusing KILL." >&2
      return 1
    fi
    kill -KILL "$pid" 2>/dev/null || return 1
  fi
  for _ in $(seq 1 50); do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.1
  done
  return 1
}

fixture_command() {
  local mode="$1"
  (
    cd "$ROOT_DIR/backend"
    env -i \
      PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" \
      NODE_ENV=production \
      ALLOW_RELEASE_REHEARSAL_FIXTURE=NERYTH_DISPOSABLE_RELEASE \
      NERYTH_RELEASE_EXPECTED_SHA="$EXPECTED_SHA" \
      DATABASE_URL="$DATABASE_URL" DIRECT_URL="$DIRECT_URL" \
      AUDIT_DB_FINGERPRINT="$AUDIT_DB_FINGERPRINT" \
      AUDIT_COMPANY_ID="$AUDIT_COMPANY_ID" \
      AUDIT_EMAIL_SUFFIX="$AUDIT_EMAIL_SUFFIX" \
      AUDIT_RUN_NONCE="$AUDIT_RUN_NONCE" \
      AUDIT_USER_PASSWORD="$AUDIT_USER_PASSWORD" \
      npx ts-node prisma/user-testing-fixture.ts "$mode"
  )
}

cleanup() {
  local original_exit=$?
  local cleanup_failed=0
  local zero_receipt="unavailable"
  [[ "$CLEANUP_RUNNING" == 0 ]] || exit "$original_exit"
  CLEANUP_RUNNING=1
  trap - EXIT INT TERM
  set +e

  terminate_attested_pid "$SIDECAR_PID" "$SIDECAR_PID_MARKER" "$SIDECAR_PORT" || cleanup_failed=1
  terminate_attested_pid "$BACKEND_PID" "$BACKEND_PID_MARKER" "$BACKEND_PORT" || cleanup_failed=1

  if [[ "$FIXTURE_CREATED" == 1 && -n "${DATABASE_URL:-}" && -n "${AUDIT_DB_FINGERPRINT:-}" ]]; then
    fixture_command cleanup >/dev/null 2>&1 || cleanup_failed=1
    zero_receipt="$(fixture_command verify-zero 2>/dev/null | tail -1)" || cleanup_failed=1
  fi

  if [[ -n "$REDIS_ID" ]]; then docker rm -f "$REDIS_ID" >/dev/null 2>&1 || cleanup_failed=1; fi
  if [[ -n "$POSTGRES_ID" ]]; then docker rm -f "$POSTGRES_ID" >/dev/null 2>&1 || cleanup_failed=1; fi
  for id in "$POSTGRES_ID" "$REDIS_ID"; do
    [[ -z "$id" ]] || ! docker inspect "$id" >/dev/null 2>&1 || cleanup_failed=1
  done
  for port in "$BACKEND_PORT" "$SIDECAR_PORT" "$POSTGRES_PORT" "$REDIS_PORT"; do
    [[ -z "$port" ]] || ! lsof -nP -iTCP@127.0.0.1:"$port" -sTCP:LISTEN -t >/dev/null 2>&1 || cleanup_failed=1
  done

  rm -rf "$RUN_DIR"
  [[ ! -e "$RUN_DIR" ]] || cleanup_failed=1
  [[ "$(git -C "$ROOT_DIR" rev-parse HEAD 2>/dev/null)" == "$INITIAL_SHA" ]] || cleanup_failed=1
  [[ -z "$(git -C "$ROOT_DIR" status --porcelain --untracked-files=all 2>/dev/null)" ]] || cleanup_failed=1

  if [[ "$cleanup_failed" == 0 ]]; then
    printf 'GUARDED_CLEANUP original_exit=%s global_zero=%s containers=0 owned_ports=0 attested_pids=0 temp_files=0 sha_unchanged=1 tree_clean=1\n' "$original_exit" "$zero_receipt"
    exit "$original_exit"
  fi
  printf 'GUARDED_CLEANUP_FAILED original_exit=%s cleanup_exit=91\n' "$original_exit" >&2
  exit 91
}
trap cleanup EXIT
trap 'exit 130' INT TERM

for control in "$BOOTSTRAP_PATH" "$MANIFEST_PATH" "$FIXTURE_MANIFEST_PATH" "$BACKEND_LOG" "$SIDECAR_LOG"; do
  : > "$control"
  chmod 600 "$control"
done

echo "Release rehearsal: build (one invocation)"
(
  cd "$ROOT_DIR"
  env -i PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" \
    VITE_TURNSTILE_SITE_KEY="$TURNSTILE_SITE_KEY" npm run build
)

env -i PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" \
  node "$ROOT_DIR/scripts/guarded-runtime-bootstrap.cjs" create "$BOOTSTRAP_PATH"
IFS=$'\t' read -r POSTGRES_ID POSTGRES_PORT POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DATABASE REDIS_ID REDIS_PORT < <(
  env -i PATH="$PATH" HOME="${HOME:-}" node -e 'const fs=require("node:fs");const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));console.log([p.postgresId,p.postgresPort,p.postgresUser,p.postgresPassword,p.postgresDatabase,p.redisId,p.redisPort].join("\t"))' "$BOOTSTRAP_PATH"
)
DATABASE_URL="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@127.0.0.1:${POSTGRES_PORT}/${POSTGRES_DATABASE}?schema=public"
DIRECT_URL="$DATABASE_URL"

echo "Release rehearsal: migrate owned PostgreSQL"
(
  cd "$ROOT_DIR/backend"
  env -i PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" DATABASE_URL="$DATABASE_URL" DIRECT_URL="$DIRECT_URL" npx prisma migrate deploy
)
AUDIT_DB_FINGERPRINT="$(
  cd "$ROOT_DIR/backend"
  env -i PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" DATABASE_URL="$DATABASE_URL" DIRECT_URL="$DIRECT_URL" \
    npx ts-node prisma/user-testing-fixture.ts fingerprint | tail -1
)"
[[ "$AUDIT_DB_FINGERPRINT" =~ ^[0-9a-f]{64}$ ]] || { echo "Owned DB fingerprint is invalid." >&2; exit 1; }

BACKEND_PORT="$(random_loopback_port)"
SIDECAR_PORT="$(random_loopback_port)"
while [[ "$BACKEND_PORT" == "$SIDECAR_PORT" || "$BACKEND_PORT" == "$POSTGRES_PORT" || "$BACKEND_PORT" == "$REDIS_PORT" || "$SIDECAR_PORT" == "$POSTGRES_PORT" || "$SIDECAR_PORT" == "$REDIS_PORT" ]]; do
  SIDECAR_PORT="$(random_loopback_port)"
done

create_fixture() {
  FIXTURE_CREATED=1
  fixture_command create > "$FIXTURE_MANIFEST_PATH"
  chmod 600 "$FIXTURE_MANIFEST_PATH"
  IFS=$'\t' read -r CP4_MANAGER_EMAIL CP4_TECHNICIAN_EMAIL CP4_REQUESTER_EMAIL CP4_REQUEST_ID CP4_PURCHASE_ORDER_ID CP4_SECOND_FACILITY_ID CP4_SLA_DISABLED_ID CP4_SLA_ENABLED_ID < <(
    env -i PATH="$PATH" HOME="${HOME:-}" node -e 'const fs=require("node:fs");const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));const c=p.cp4;console.log([c.managerEmail,c.technicianEmail,c.requesterEmail,c.materialRequestId,c.purchaseOrderId,c.secondFacilityId,c.slaDisabledFacilityId,c.slaEnabledFacilityId].join("\t"))' "$FIXTURE_MANIFEST_PATH"
  )
  for value in "$CP4_MANAGER_EMAIL" "$CP4_TECHNICIAN_EMAIL" "$CP4_REQUESTER_EMAIL" "$CP4_REQUEST_ID" "$CP4_PURCHASE_ORDER_ID" "$CP4_SECOND_FACILITY_ID" "$CP4_SLA_DISABLED_ID" "$CP4_SLA_ENABLED_ID"; do
    [[ -n "$value" ]] || { echo "Bounded CP4 fixture manifest is incomplete." >&2; exit 1; }
  done
}

create_fixture

EMPTY_CWD="$RUN_DIR/empty-cwd"
mkdir "$EMPTY_CWD"
chmod 700 "$EMPTY_CWD"

write_preload_control() {
  env -i \
    PATH="$PATH" HOME="${HOME:-}" CONTROL_PATH="$PRELOAD_CONTROL_PATH" \
    EXPECTED_SHA="$EXPECTED_SHA" RUN_SENTINEL="$PRELOAD_RUN_SENTINEL" \
    BACKEND_PORT="$BACKEND_PORT" REPO_ROOT="$ROOT_DIR" \
    TURNSTILE_SECRET="$TURNSTILE_SECRET_KEY" TURNSTILE_TOKEN="$TURNSTILE_USER_TOKEN" \
    node -e '
const fs=require("node:fs");
const control={schemaVersion:1,expectedSha:process.env.EXPECTED_SHA,runSentinel:process.env.RUN_SENTINEL,backendPort:Number(process.env.BACKEND_PORT),repoRoot:fs.realpathSync(process.env.REPO_ROOT),turnstileAction:"user-login",turnstileHostname:"127.0.0.1",turnstileSecret:process.env.TURNSTILE_SECRET,turnstileToken:process.env.TURNSTILE_TOKEN};
fs.writeFileSync(process.env.CONTROL_PATH,`${JSON.stringify(control)}\n`,{flag:"wx",mode:0o600});
'
  chmod 600 "$PRELOAD_CONTROL_PATH"
}

write_backend_manifest() {
  env -i \
    PATH="$PATH" HOME="${HOME:-}" MANIFEST_PATH="$MANIFEST_PATH" \
    EXPECTED_SHA="$EXPECTED_SHA" \
    BACKEND_PID="$BACKEND_PID" BACKEND_PORT="$BACKEND_PORT" \
    AUDIT_COMPANY_ID="$AUDIT_COMPANY_ID" AUDIT_EMAIL_SUFFIX="$AUDIT_EMAIL_SUFFIX" AUDIT_RUN_NONCE="$AUDIT_RUN_NONCE" AUDIT_DB_FINGERPRINT="$AUDIT_DB_FINGERPRINT" \
    node -e '
const fs=require("node:fs");
const manifest={version:1,expectedSha:process.env.EXPECTED_SHA,backendHost:"127.0.0.1",backendPort:Number(process.env.BACKEND_PORT),frontendHost:"127.0.0.1",frontendPort:Number(process.env.BACKEND_PORT),backendPid:Number(process.env.BACKEND_PID),companyId:process.env.AUDIT_COMPANY_ID,emailSuffix:process.env.AUDIT_EMAIL_SUFFIX,runNonce:process.env.AUDIT_RUN_NONCE,databaseFingerprint:process.env.AUDIT_DB_FINGERPRINT,providerFlags:{SENDGRID_INVITATION_SMTP_ENABLED:"false",SENDGRID_EVENT_WEBHOOK_ENABLED:"false",EMAIL_DELIVERY_WEBHOOK_ENABLED:"false"},createdAt:Date.now()};
fs.writeFileSync(process.env.MANIFEST_PATH,JSON.stringify(manifest),{mode:0o600});
'
  chmod 600 "$MANIFEST_PATH"
}

start_backend() {
  write_preload_control
  (
    cd "$EMPTY_CWD"
    exec env -i \
      PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" \
      NODE_ENV=production PORT="$BACKEND_PORT" \
      ALLOW_RELEASE_REHEARSAL_FIXTURE=NERYTH_DISPOSABLE_RELEASE \
      NERYTH_RELEASE_EXPECTED_SHA="$EXPECTED_SHA" NERYTH_RELEASE_RUN_SENTINEL="$PRELOAD_RUN_SENTINEL" \
      NERYTH_RELEASE_TURNSTILE_TOKEN="$TURNSTILE_USER_TOKEN" \
      NERYTH_RELEASE_CONTROL_FILE="$PRELOAD_CONTROL_PATH" \
      DATABASE_URL="$DATABASE_URL" DIRECT_URL="$DIRECT_URL" \
      REDIS_HOST=127.0.0.1 REDIS_PORT="$REDIS_PORT" REDIS_DB=0 \
      JWT_SECRET="$JWT_SECRET" ADMIN_JWT_SECRET="$ADMIN_JWT_SECRET" ADMIN_SESSION_HMAC_SECRET="$ADMIN_SESSION_HMAC_SECRET" \
      TURNSTILE_SECRET_KEY="$TURNSTILE_SECRET_KEY" TURNSTILE_EXPECTED_HOSTNAME=127.0.0.1 TURNSTILE_EXPECTED_ACTION=user-login \
      APP_URL="http://127.0.0.1:${BACKEND_PORT}" ALLOWED_ORIGINS="http://127.0.0.1:${BACKEND_PORT}" \
      APP_DOMAIN=127.0.0.1 RUN_BULLMQ_WORKERS=false \
      EMAIL_FROM="Neryth Release Rehearsal <rehearsal@neryth.test>" \
      SENDGRID_INVITATION_SMTP_ENABLED=false SENDGRID_EVENT_WEBHOOK_ENABLED=false EMAIL_DELIVERY_WEBHOOK_ENABLED=false \
      AI_PROVIDER=ollama OLLAMA_BASE_URL="http://127.0.0.1:1" \
      GUARDED_BACKEND_PORT="$BACKEND_PORT" \
      node -r "$ROOT_DIR/scripts/force-guarded-loopback-listen.cjs" "$ROOT_DIR/backend/dist/index.js"
  ) >>"$BACKEND_LOG" 2>&1 &
  BACKEND_LAUNCH_PID=$!

  for _ in $(seq 1 90); do
    curl -fsS "http://127.0.0.1:${BACKEND_PORT}/api/health" >/dev/null 2>&1 && curl -fsS "http://127.0.0.1:${BACKEND_PORT}/" >/dev/null 2>&1 && break
    sleep 1
  done
  curl -fsS "http://127.0.0.1:${BACKEND_PORT}/api/health" >/dev/null
  curl -fsS "http://127.0.0.1:${BACKEND_PORT}/" >/dev/null
  BACKEND_PID="$(listener_pid "$BACKEND_PORT")"
  [[ "$(printf '%s\n' "$BACKEND_PID" | sed '/^$/d' | wc -l | tr -d ' ')" == 1 ]] || { echo "Backend port does not have exactly one listener." >&2; exit 1; }
  is_process_descendant "$BACKEND_PID" "$BACKEND_LAUNCH_PID" || { echo "Backend listener lineage attestation failed." >&2; exit 1; }
  BACKEND_PID_MARKER="$(pid_marker "$BACKEND_PID")"
  write_backend_manifest
}

restart_attested_backend() {
  terminate_attested_pid "$BACKEND_PID" "$BACKEND_PID_MARKER" "$BACKEND_PORT"
  wait "$BACKEND_LAUNCH_PID" 2>/dev/null || true
  BACKEND_PID=""
  BACKEND_PID_MARKER=""
  BACKEND_LAUNCH_PID=""
  start_backend
}

echo "Release rehearsal: start production backend and built SPA"
start_backend

(
  cd "$EMPTY_CWD"
  exec env -i PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" DATABASE_URL="$DATABASE_URL" \
    AUDIT_LAUNCH_MANIFEST="$MANIFEST_PATH" AUDIT_SIDECAR_PORT="$SIDECAR_PORT" \
    node "$ROOT_DIR/scripts/guarded-audit-sidecar.cjs"
) >"$SIDECAR_LOG" 2>&1 &
SIDECAR_LAUNCH_PID=$!
for _ in $(seq 1 60); do
  [[ -n "$(listener_pid "$SIDECAR_PORT" || true)" ]] && break
  sleep 0.2
done
SIDECAR_PID="$(listener_pid "$SIDECAR_PORT")"
[[ "$(printf '%s\n' "$SIDECAR_PID" | sed '/^$/d' | wc -l | tr -d ' ')" == 1 ]] || { echo "Sidecar port does not have exactly one listener." >&2; exit 1; }
is_process_descendant "$SIDECAR_PID" "$SIDECAR_LAUNCH_PID" || { echo "Sidecar listener lineage attestation failed." >&2; exit 1; }
SIDECAR_PID_MARKER="$(pid_marker "$SIDECAR_PID")"

run_playwright_phase() {
  local phase="$1"
  shift
  local raw="$RUN_DIR/${phase}-playwright-raw.json"
  local envelope="$RUN_DIR/${phase}-playwright-envelope.json"
  local runner_exit=0
  : > "$raw"
  chmod 600 "$raw"
  set +e
  (
    cd "$ROOT_DIR"
    env -i \
      PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" \
      NODE_ENV=development ALLOW_AUDIT_FIXTURE=NERYTH_DISPOSABLE_AUDIT \
      ALLOW_RELEASE_REHEARSAL_FIXTURE=NERYTH_DISPOSABLE_RELEASE \
      NERYTH_RELEASE_EXPECTED_SHA="$EXPECTED_SHA" AUDIT_LAUNCH_MANIFEST="$MANIFEST_PATH" \
      E2E_GUARDED_TURNSTILE_TOKEN="$TURNSTILE_USER_TOKEN" E2E_GUARDED_TURNSTILE_SITE_KEY="$TURNSTILE_SITE_KEY" \
      AUDIT_DB_FINGERPRINT="$AUDIT_DB_FINGERPRINT" AUDIT_COMPANY_ID="$AUDIT_COMPANY_ID" AUDIT_EMAIL_SUFFIX="$AUDIT_EMAIL_SUFFIX" AUDIT_RUN_NONCE="$AUDIT_RUN_NONCE" \
      AUDIT_ATTESTATION_URL="http://127.0.0.1:${SIDECAR_PORT}/attest" AUDIT_BACKEND_API_URL="http://127.0.0.1:${BACKEND_PORT}/api" \
      E2E_BASE_URL="http://127.0.0.1:${BACKEND_PORT}" \
      E2E_ADMIN_EMAIL="audit.admin.${AUDIT_EMAIL_SUFFIX}@neryth.test" E2E_ADMIN_PASSWORD="$AUDIT_USER_PASSWORD" \
      E2E_MANAGER_EMAIL="$CP4_MANAGER_EMAIL" E2E_MANAGER_PASSWORD="$AUDIT_USER_PASSWORD" \
      E2E_TECH_EMAIL="$CP4_TECHNICIAN_EMAIL" E2E_TECH_PASSWORD="$AUDIT_USER_PASSWORD" \
      E2E_REQUESTER_EMAIL="$CP4_REQUESTER_EMAIL" E2E_REQUESTER_PASSWORD="$AUDIT_USER_PASSWORD" \
      E2E_ENABLE_CP4_HOSTILE=1 E2E_CP4_EXPECT_PENDING_APPROVALS=1 E2E_CP4_MATERIAL_CREATE=1 \
      E2E_CP4_REQUEST_ID="$CP4_REQUEST_ID" E2E_CP4_PURCHASE_ORDER_ID="$CP4_PURCHASE_ORDER_ID" E2E_CP4_PARTIAL_RECEIPT_QUANTITY=0.5 \
      E2E_CP4_DENIED_EMAIL="$CP4_REQUESTER_EMAIL" E2E_CP4_DENIED_PASSWORD="$AUDIT_USER_PASSWORD" \
      E2E_CP4_SECOND_FACILITY_ID="$CP4_SECOND_FACILITY_ID" E2E_CP4_SLA_DISABLED_ID="$CP4_SLA_DISABLED_ID" E2E_CP4_SLA_ENABLED_ID="$CP4_SLA_ENABLED_ID" \
      SENDGRID_INVITATION_SMTP_ENABLED=false SENDGRID_EVENT_WEBHOOK_ENABLED=false EMAIL_DELIVERY_WEBHOOK_ENABLED=false \
      npx playwright test "$@" --workers=1 --retries=0 --forbid-only --reporter=json --output="$RUN_DIR/playwright-${phase}" > "$raw"
  )
  runner_exit=$?
  set -e
  [[ -s "$raw" ]] || { echo "Playwright did not produce machine-readable results for $phase." >&2; return 70; }
  node "$ROOT_DIR/scripts/verify-playwright-release-results.cjs" --wrap --raw "$raw" --output "$envelope" --expected-sha "$EXPECTED_SHA" --suite "$SUITE" --phase "$phase" --runner playwright
  node "$ROOT_DIR/scripts/verify-playwright-release-results.cjs" --manifest "$ROOT_DIR/tests/e2e/release-suite-manifest.json" --result "$envelope" --expected-sha "$EXPECTED_SHA" --suite "$SUITE" --phase "$phase"
  [[ "$runner_exit" == 0 ]] || return "$runner_exit"
}

run_vitest_phase() {
  local phase="$1"
  shift
  local raw="$RUN_DIR/${phase}-vitest-raw.json"
  local envelope="$RUN_DIR/${phase}-vitest-envelope.json"
  local runner_exit=0
  : > "$raw"
  chmod 600 "$raw"
  set +e
  (
    cd "$ROOT_DIR/backend"
    env -i \
      PATH="$PATH" HOME="${HOME:-}" TMPDIR="${TMPDIR:-/tmp}" NODE_ENV=test \
      DATABASE_URL="$DATABASE_URL" DIRECT_URL="$DIRECT_URL" \
      NERYTH_TASK5_INTEGRATION_DATABASE_URL="$DATABASE_URL" \
      NERYTH_SECURITY_OUTBOX_TEST_DATABASE_URL="$DATABASE_URL" \
      npx vitest run "$@" --reporter=json --outputFile="$raw"
  )
  runner_exit=$?
  set -e
  [[ -s "$raw" ]] || { echo "Vitest did not produce machine-readable results for $phase." >&2; return 70; }
  node "$ROOT_DIR/scripts/verify-playwright-release-results.cjs" --wrap --raw "$raw" --output "$envelope" --expected-sha "$EXPECTED_SHA" --suite "$SUITE" --phase "$phase" --runner vitest
  node "$ROOT_DIR/scripts/verify-playwright-release-results.cjs" --manifest "$ROOT_DIR/tests/e2e/release-suite-manifest.json" --result "$envelope" --expected-sha "$EXPECTED_SHA" --suite "$SUITE" --phase "$phase"
  [[ "$runner_exit" == 0 ]] || return "$runner_exit"
}

reset_fixture() {
  fixture_command cleanup >/dev/null
  env -i PATH="$PATH" HOME="${HOME:-}" docker exec "$REDIS_ID" redis-cli FLUSHDB >/dev/null
  create_fixture
}

if [[ "$SUITE" == focused || "$SUITE" == all ]]; then
  echo "Release rehearsal phase: focused"
  run_playwright_phase focused tests/e2e/08-selected-facility-assets.spec.ts tests/e2e/09-personnel-invitation-delivery.spec.ts
fi
if [[ "$SUITE" == all ]]; then
  echo "Release rehearsal phase: fixture-reset"
  reset_fixture
  echo "Release rehearsal phase: backend-restart"
  restart_attested_backend
fi
if [[ "$SUITE" == full || "$SUITE" == all ]]; then
  echo "Release rehearsal phase: full"
  run_playwright_phase full
fi
if [[ "$SUITE" == isolation || "$SUITE" == all ]]; then
  echo "Release rehearsal phase: isolation"
  run_vitest_phase isolation src/services/emailDeliveryWebhook.integration.test.ts src/services/securityEventOutboxService.integration.test.ts
fi
if [[ "$SUITE" == ai-rag || "$SUITE" == all ]]; then
  echo "Release rehearsal phase: ai-rag"
  run_vitest_phase ai-rag src/__tests__/integration/ai-rag-security.test.ts
fi

echo "RELEASE_REHEARSAL_PASS sha=$EXPECTED_SHA suite=$SUITE load_profile=$LOAD_PROFILE"
