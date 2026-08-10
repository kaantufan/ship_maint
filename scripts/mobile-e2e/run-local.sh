#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
repository_root="$(cd "$script_dir/../.." && pwd -P)"
# shellcheck source=lib.sh
source "$script_dir/lib.sh"

pg_image_id='sha256:1d533553fefe4f12e5d80c7b80622ba0c382abb5758856f52983d8789179f0fb'
redis_image_id='sha256:6ab0b6e7381779332f97b8ca76193e45b0756f38d4c0dcda72dbb3c32061ab99'
run_nonce="$(openssl rand -hex 16)"
run_root="/private/tmp/neryth-mobile-e2e.$run_nonce"
pg_name="neryth-mobile-e2e-pg-$run_nonce"
redis_name="neryth-mobile-e2e-redis-$run_nonce"
api_pid=''
gateway_pid=''
fixture_created=0
cleanup_started=0
run_status='FAILED'
phase='initialize'
manifest_path="$run_root/manifest.json"
backend_log="$run_root/backend.log"
gateway_log="$run_root/gateway.log"
verification_log="$run_root/verification.json"
cleanup_log="$run_root/cleanup.json"

mkdir -m 700 "$run_root"
mkdir -m 700 "$run_root/secrets" "$run_root/storage"
umask 077
: > "$manifest_path"
: > "$backend_log"
: > "$gateway_log"
: > "$verification_log"
: > "$cleanup_log"
chmod 600 "$manifest_path" "$backend_log" "$gateway_log" "$verification_log" "$cleanup_log"

cleanup() {
  local original_status="$1"
  [[ "$cleanup_started" == 0 ]] || return "$original_status"
  cleanup_started=1
  set +e
  local fixture_cleanup_status=0 verify_zero_status=0 residual_status=0
  if ! mobile_e2e_stop_pid "$gateway_pid" 'https-gateway.mjs'; then residual_status=1; fi
  if ! mobile_e2e_stop_pid "$api_pid" 'dist/index.js'; then residual_status=1; fi
  if [[ "$fixture_created" == 1 ]]; then
    (cd "$repository_root" && npm --prefix backend run mobile:e2e:fixture:cleanup >/dev/null 2>>"$backend_log")
    fixture_cleanup_status="$?"
    (cd "$repository_root" && npm --prefix backend run mobile:e2e:fixture:verify-zero >"$cleanup_log" 2>>"$backend_log")
    verify_zero_status="$?"
    if [[ "${NERYTH_MOBILE_E2E_TEST_CLEANUP_FAILURE:-}" == 'NERYTH_DISPOSABLE_CLEANUP_FAILURE' ]]; then
      fixture_cleanup_status=97
      printf 'injected disposable cleanup status: 97\n' >>"$cleanup_log"
    fi
  fi
  if docker inspect "$pg_name" >/dev/null 2>&1; then docker logs "$pg_name" --tail 100 >>"$backend_log" 2>&1; fi
  if docker inspect "$redis_name" >/dev/null 2>&1; then docker logs "$redis_name" --tail 50 >>"$backend_log" 2>&1; fi
  mobile_e2e_remove_container "$redis_name" "$run_nonce"
  mobile_e2e_remove_container "$pg_name" "$run_nonce"
  local residual
  residual="$(docker ps -a --filter "label=com.neryth.mobile-e2e.run=$run_nonce" --format '{{.Names}}' 2>/dev/null)"
  if [[ -n "$residual" ]]; then
    printf 'run-owned containers remain: %s\n' "$residual" >>"$cleanup_log"
    residual_status=1
  fi
  local cleanup_specific_failed=0
  if [[ "$fixture_cleanup_status" -ne 0 || "$verify_zero_status" -ne 0 || "$residual_status" -ne 0 ]]; then
    cleanup_specific_failed=1
  fi
  if ! mobile_e2e_cleanup_exit_status "$original_status" "$fixture_cleanup_status" "$verify_zero_status" "$residual_status"; then
    original_status=1
    run_status='FAILED'
  fi
  if [[ "$cleanup_specific_failed" == 1 ]]; then
    phase='cleanup-failed'
    printf '{"fixtureCleanup":%s,"verifyZero":%s,"residualResources":%s}\n' \
      "$fixture_cleanup_status" "$verify_zero_status" "$residual_status" >>"$cleanup_log"
  fi
  local sha artifact_root artifact_dir
  sha="$(git -C "$repository_root" rev-parse --verify HEAD 2>/dev/null || printf precommit)"
  artifact_root="${NERYTH_MOBILE_E2E_ARTIFACT_ROOT:-/private/tmp/neryth-mobile-e2e-reports}"
  artifact_dir="$artifact_root/$sha/$run_nonce"
  mkdir -p "$artifact_dir"
  chmod 700 "$artifact_root" "$artifact_root/$sha" "$artifact_dir" 2>/dev/null || true
  sed -E 's#(Bearer|refreshToken|accessToken|password|cap|uploadId)[^ ,}\"]*#\1=[REDACTED]#g' "$backend_log" >"$artifact_dir/backend.redacted.log"
  sed -E 's#(cap|upload|expires)=[^& ]+#\1=[REDACTED]#g' "$gateway_log" >"$artifact_dir/gateway.redacted.log"
  cp "$verification_log" "$artifact_dir/verification.json" 2>/dev/null || true
  cp "$cleanup_log" "$artifact_dir/cleanup.json" 2>/dev/null || true
  mobile_e2e_write_receipt "$artifact_dir/receipt.json" "$run_nonce" "$run_status" "$phase" "$sha"
  chmod 600 "$artifact_dir"/* 2>/dev/null || true
  mobile_e2e_remove_run_root "$run_root" "$repository_root"
  if [[ "$original_status" -ne 0 ]]; then
    printf 'mobile E2E failed; redacted evidence: %s\n' "$artifact_dir" >&2
  else
    printf 'mobile E2E PASS; redacted evidence: %s\n' "$artifact_dir"
  fi
  return "$original_status"
}
trap 'original_status=$?; trap - EXIT; cleanup "$original_status"; exit $?' EXIT
trap 'exit 130' INT TERM

if [[ "${1:-}" == '--help' ]]; then
  printf 'usage: run-local.sh\nEnvironment: NERYTH_MOBILE_E2E_FAIL_AFTER=<phase>, NERYTH_MOBILE_E2E_ARTIFACT_ROOT=<external-dir>\n'
  run_status='HELP'
  exit 0
fi
[[ $# -eq 0 ]] || mobile_e2e_die 'run-local.sh accepts no positional arguments'
if [[ -n "${NERYTH_MOBILE_E2E_TEST_CLEANUP_FAILURE:-}"
    && "${NERYTH_MOBILE_E2E_TEST_CLEANUP_FAILURE}" != 'NERYTH_DISPOSABLE_CLEANUP_FAILURE' ]]; then
  mobile_e2e_die 'invalid disposable cleanup failure sentinel'
fi

cd "$repository_root"
phase='toolchain'
mobile_e2e_require_node_22
command -v docker >/dev/null || mobile_e2e_die 'Docker is required'
[[ "$(docker context show)" == 'colima' ]] || mobile_e2e_die 'Expected the isolated colima Docker context'

for image_id in "$pg_image_id" "$redis_image_id"; do
  observed="$(docker image inspect "$image_id" --format '{{.Id}} {{.Os}}/{{.Architecture}}')"
  [[ "$observed" == "$image_id linux/arm64" ]] || mobile_e2e_die "cached image identity mismatch: $image_id"
done

postgres_password="$(openssl rand -hex 32)"
capability_secret="$(openssl rand -hex 32)"
jwt_secret="$(openssl rand -hex 32)"
audit_password="$(openssl rand -base64 24 | tr -d '\n=/+')Aa1!"
printf '%s\n' "$postgres_password" >"$run_root/secrets/postgres_password"
printf '%s\n' "$capability_secret" >"$run_root/secrets/capability_secret"
printf '%s\n' "$jwt_secret" >"$run_root/secrets/jwt_secret"
printf '%s\n' "$audit_password" >"$run_root/secrets/audit_password"
chmod 600 "$run_root/secrets"/*

database_name="neryth_mobile_push_race_${run_nonce:0:12}"
printf 'POSTGRES_DB=%s\nPOSTGRES_USER=neryth_e2e\nPOSTGRES_PASSWORD=%s\n' \
  "$database_name" "$postgres_password" >"$run_root/secrets/postgres.env"
chmod 600 "$run_root/secrets/postgres.env"
docker run -d --name "$pg_name" \
  --label "com.neryth.mobile-e2e.run=$run_nonce" \
  --tmpfs /var/lib/postgresql/data:rw,noexec,nosuid,size=2g \
  --env-file "$run_root/secrets/postgres.env" \
  -p 127.0.0.1:0:5432 "$pg_image_id" >/dev/null
mobile_e2e_assert_container_owned "$pg_name" "$run_nonce"
phase='postgres-started'
mobile_e2e_failpoint after-postgres

docker run -d --name "$redis_name" \
  --label "com.neryth.mobile-e2e.run=$run_nonce" \
  -p 127.0.0.1:0:6379 "$redis_image_id" redis-server --save '' --appendonly no >/dev/null
mobile_e2e_assert_container_owned "$redis_name" "$run_nonce"
phase='redis-started'
mobile_e2e_failpoint after-redis

pg_port="$(mobile_e2e_wait_container_port "$pg_name" 5432)"
redis_port="$(mobile_e2e_wait_container_port "$redis_name" 6379)"
for _ in {1..200}; do
  [[ "$(docker inspect --format '{{.State.Running}}' "$pg_name" 2>/dev/null)" == 'true' ]] \
    || mobile_e2e_die 'Disposable PostgreSQL exited during startup'
  if docker logs "$pg_name" 2>&1 | rg -Fq 'PostgreSQL init process complete; ready for start up.' \
      && docker exec "$pg_name" pg_isready -U neryth_e2e -d "$database_name" >/dev/null 2>&1; then
    break
  fi
  sleep 0.1
done
docker exec "$pg_name" pg_isready -U neryth_e2e -d "$database_name" >/dev/null
for _ in {1..100}; do
  [[ "$(docker inspect --format '{{.State.Running}}' "$redis_name" 2>/dev/null)" == 'true' ]] \
    || mobile_e2e_die 'Disposable Redis exited during startup'
  [[ "$(docker exec "$redis_name" redis-cli ping 2>/dev/null || true)" == 'PONG' ]] && break
  sleep 0.1
done
[[ "$(docker exec "$redis_name" redis-cli ping 2>/dev/null)" == 'PONG' ]] || mobile_e2e_die 'Disposable Redis did not become ready'
phase='services-ready'

export DATABASE_URL="postgresql://neryth_e2e:$postgres_password@127.0.0.1:$pg_port/$database_name?schema=public"
export DIRECT_URL="$DATABASE_URL"
export NODE_ENV=development
export ALLOW_AUDIT_FIXTURE=NERYTH_DISPOSABLE_AUDIT
export NERYTH_MOBILE_E2E_MODE=NERYTH_DISPOSABLE_MOBILE_E2E
export NERYTH_MOBILE_E2E_RUN_NONCE="$run_nonce"
export NERYTH_MOBILE_E2E_MANIFEST="$manifest_path"
export NERYTH_MOBILE_E2E_STORAGE_ROOT="$run_root/storage"
export NERYTH_MOBILE_E2E_CAPABILITY_SECRET_FILE="$run_root/secrets/capability_secret"
export AUDIT_USER_PASSWORD="$audit_password"
export REDIS_HOST=127.0.0.1
export REDIS_PORT="$redis_port"
export RUN_BULLMQ_WORKERS=false
export JWT_SECRET="$jwt_secret"
export ADMIN_JWT_SECRET="$(openssl rand -hex 32)"
export ADMIN_SESSION_HMAC_SECRET="$(openssl rand -hex 32)"

phase='backend-build'
npm --prefix backend run build >>"$backend_log" 2>&1
phase='backend-built'
phase='database-migrate'
npm --prefix backend run db:migrate:deploy >>"$backend_log" 2>&1
phase='database-migrated'
mobile_e2e_failpoint after-migration

phase='database-fingerprint'
export AUDIT_DB_FINGERPRINT="$(npm --prefix backend run --silent mobile:e2e:fixture:fingerprint)"
phase='database-fingerprinted'
export AUDIT_COMPANY_ID="$(node -e 'const c=require("crypto"),n=process.env.NERYTH_MOBILE_E2E_RUN_NONCE,b=c.createHash("sha256").update(`${n}\0company`).digest().subarray(0,16);b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;const h=b.toString("hex");process.stdout.write(`${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`)')"

local_hostname="$(scutil --get LocalHostName 2>/dev/null || true)"
[[ "$local_hostname" =~ ^[A-Za-z0-9-]+$ ]] || local_hostname='neryth-mobile-e2e'
export NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME="${local_hostname}.local"
export NERYTH_MOBILE_E2E_GATEWAY_PORT="$(mobile_e2e_reserve_port)"
export NERYTH_MOBILE_E2E_BACKEND_PORT="$(mobile_e2e_reserve_port)"
export NERYTH_MOBILE_E2E_UPLOAD_ORIGIN="https://$NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME:$NERYTH_MOBILE_E2E_GATEWAY_PORT/"
export PORT="$NERYTH_MOBILE_E2E_BACKEND_PORT"
export MOBILE_ATTACHMENT_UPLOAD_HOSTS="$NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME"
export ALLOWED_ORIGINS="$NERYTH_MOBILE_E2E_UPLOAD_ORIGIN"

phase='certificates-generate'
"$script_dir/generate-certs.sh" "$run_root" "$NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME" >/dev/null
export NERYTH_MOBILE_E2E_CA_CERT_FILE="$run_root/tls/ca.cert.pem"
export NERYTH_MOBILE_E2E_TLS_CERT_FILE="$run_root/tls/leaf.cert.pem"
export NERYTH_MOBILE_E2E_TLS_KEY_FILE="$run_root/tls/leaf.key.pem"
mobile_e2e_failpoint after-certificates
phase='certificates-created'

phase='fixture-create'
npm --prefix backend run mobile:e2e:fixture:create >/dev/null
fixture_created=1
phase='fixture-created'
npm --prefix backend run --silent mobile:e2e:fixture:prove-foreign-cleanup-rejection >>"$backend_log" 2>&1
phase='fixture-hostile-cleanup-verified'
mobile_e2e_failpoint after-fixture

cd "$repository_root/backend"
node dist/index.js >>"$backend_log" 2>&1 &
api_pid="$!"
cd "$repository_root"
phase='backend-started'
mobile_e2e_failpoint after-backend
node "$script_dir/https-gateway.mjs" >>"$gateway_log" 2>&1 &
gateway_pid="$!"
phase='gateway-started'
mobile_e2e_failpoint after-gateway

for _ in {1..120}; do
  if curl --silent --fail "http://127.0.0.1:$NERYTH_MOBILE_E2E_BACKEND_PORT/api/health/ready" >/dev/null 2>&1; then break; fi
  kill -0 "$api_pid" >/dev/null 2>&1 || mobile_e2e_die 'Disposable backend exited during startup'
  sleep 0.25
done
curl --silent --fail "http://127.0.0.1:$NERYTH_MOBILE_E2E_BACKEND_PORT/api/health/ready" >/dev/null
for _ in {1..40}; do
  if curl --silent --fail --cacert "$NERYTH_MOBILE_E2E_CA_CERT_FILE" \
    --resolve "$NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME:$NERYTH_MOBILE_E2E_GATEWAY_PORT:127.0.0.1" \
    "${NERYTH_MOBILE_E2E_UPLOAD_ORIGIN%/}/api/health/live" >/dev/null 2>&1; then break; fi
  kill -0 "$gateway_pid" >/dev/null 2>&1 || mobile_e2e_die 'Disposable HTTPS gateway exited during startup'
  sleep 0.25
done
curl --silent --fail --cacert "$NERYTH_MOBILE_E2E_CA_CERT_FILE" \
  --resolve "$NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME:$NERYTH_MOBILE_E2E_GATEWAY_PORT:127.0.0.1" \
  "${NERYTH_MOBILE_E2E_UPLOAD_ORIGIN%/}/api/health/live" >/dev/null
mobile_e2e_failpoint after-readiness
phase='runtime-ready'

node "$script_dir/verify-backend.mjs" >"$verification_log"
phase='protocol-verified'
mobile_e2e_failpoint after-attachment

(cd "$repository_root/backend" && \
  NERYTH_MOBILE_PUSH_RACE_TEST_DATABASE_URL="$DATABASE_URL" \
  npx vitest run src/__tests__/integration/mobile-push-revocation.postgres.test.ts) >>"$backend_log" 2>&1
phase='postgres-race-verified'
mobile_e2e_failpoint after-integration

run_status='PASS'
phase='complete'
