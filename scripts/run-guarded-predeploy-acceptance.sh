#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
for forbidden in DATABASE_URL DIRECT_URL REDIS_URL AUDIT_DB_FINGERPRINT AUDIT_COMPANY_ID AUDIT_EMAIL_SUFFIX AUDIT_RUN_NONCE AUDIT_USER_PASSWORD AUDIT_RUN_ID JWT_SECRET DOCKER_HOST DOCKER_CONTEXT GUARDED_POSTGRES_CONTAINER GUARDED_REDIS_CONTAINER GUARDED_POSTGRES_PORT GUARDED_REDIS_PORT; do
  if env | grep -q "^${forbidden}="; then
    echo "Caller-supplied runtime target/configuration is forbidden: $forbidden" >&2
    exit 1
  fi
done
BACKEND_PID=""
FRONTEND_PID=""
SIDECAR_PID=""
MANIFEST_PATH=""
BOOTSTRAP_PATH=""
POSTGRES_ID=""
REDIS_ID=""
POSTGRES_PORT=""
REDIS_PORT=""
FIXTURE_CREATED=0
AUDIT_USER_PASSWORD="$(openssl rand -hex 24)"
AUDIT_RUN_ID="$(date -u +%Y%m%d%H%M%S)-$(openssl rand -hex 4)"
AUDIT_COMPANY_ID="codex-audit-${AUDIT_RUN_ID}"
AUDIT_EMAIL_SUFFIX="$AUDIT_RUN_ID"
AUDIT_RUN_NONCE="$(openssl rand -hex 32)"
JWT_SECRET="$(openssl rand -hex 32)"
export AUDIT_USER_PASSWORD AUDIT_COMPANY_ID AUDIT_EMAIL_SUFFIX AUDIT_RUN_NONCE JWT_SECRET

random_loopback_port() {
  node -e 'const n=require("node:net");const s=n.createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'
}

kill_tree() {
  local pid="$1"
  [[ -n "$pid" ]] || return 0
  local child
  while read -r child; do
    [[ -n "$child" ]] && kill_tree "$child"
  done < <(pgrep -P "$pid" 2>/dev/null || true)
  kill "$pid" 2>/dev/null || true
}

is_process_descendant() {
  local current="$1"
  local ancestor="$2"
  local parent=""
  while [[ "$current" -gt 1 ]]; do
    [[ "$current" == "$ancestor" ]] && return 0
    parent="$(ps -o ppid= -p "$current" 2>/dev/null | tr -d ' ')"
    [[ "$parent" =~ ^[0-9]+$ ]] || return 1
    current="$parent"
  done
  return 1
}

cleanup() {
  local exit_code=$?
  local company_count="unknown"
  local outbox_count="unknown"
  set +e
  if [[ -n "$BOOTSTRAP_PATH" && -s "$BOOTSTRAP_PATH" && ( -z "$POSTGRES_ID" || -z "$REDIS_ID" ) ]]; then
    IFS=$'\t' read -r POSTGRES_ID POSTGRES_PORT REDIS_ID REDIS_PORT < <(
      node -e 'const fs=require("node:fs");const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));console.log([p.postgresId,p.postgresPort,p.redisId,p.redisPort].join("\t"))' "$BOOTSTRAP_PATH" 2>/dev/null
    )
  fi
  kill_tree "$SIDECAR_PID"
  kill_tree "$FRONTEND_PID"
  kill_tree "$BACKEND_PID"
  if [[ "$FIXTURE_CREATED" == 1 ]]; then
    (
      cd "$ROOT_DIR/backend"
      npm run -s test:fixture:cleanup
    ) >/dev/null 2>&1 || exit_code=91
    if [[ -n "$POSTGRES_ID" ]]; then
      company_count="$(docker exec -e PGPASSWORD="$POSTGRES_PASSWORD" "$POSTGRES_ID" psql -U "$POSTGRES_USER" -d "$POSTGRES_DATABASE" -Atc "SELECT count(*) FROM companies WHERE id='${AUDIT_COMPANY_ID}'" 2>/dev/null)"
      outbox_count="$(docker exec -e PGPASSWORD="$POSTGRES_PASSWORD" "$POSTGRES_ID" psql -U "$POSTGRES_USER" -d "$POSTGRES_DATABASE" -Atc "SELECT count(*) FROM notification_outbox WHERE \"companyId\"='${AUDIT_COMPANY_ID}'" 2>/dev/null)"
      [[ "$company_count" == 0 && "$outbox_count" == 0 ]] || exit_code=91
    fi
  fi
  [[ -n "$MANIFEST_PATH" ]] && rm -f "$MANIFEST_PATH"
  [[ -n "$BOOTSTRAP_PATH" ]] && rm -f "$BOOTSTRAP_PATH"
  [[ -n "$REDIS_ID" ]] && docker rm -f "$REDIS_ID" >/dev/null 2>&1
  [[ -n "$POSTGRES_ID" ]] && docker rm -f "$POSTGRES_ID" >/dev/null 2>&1
  for id in "$POSTGRES_ID" "$REDIS_ID"; do
    [[ -z "$id" ]] || ! docker inspect "$id" >/dev/null 2>&1 || exit_code=91
  done
  for port in "$POSTGRES_PORT" "$REDIS_PORT"; do
    [[ -z "$port" ]] || ! lsof -nP -iTCP@127.0.0.1:"$port" -sTCP:LISTEN -t >/dev/null 2>&1 || exit_code=91
  done
  [[ -z "$MANIFEST_PATH" || ! -e "$MANIFEST_PATH" ]] || exit_code=91
  [[ -z "$BOOTSTRAP_PATH" || ! -e "$BOOTSTRAP_PATH" ]] || exit_code=91
  if [[ "$company_count" != unknown ]]; then
    printf 'GUARDED_CLEANUP company=%s outbox=%s containers=0 owned_ports=0 temp_secrets=0\n' "$company_count" "$outbox_count"
  fi
  exit "$exit_code"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

if [[ "${NODE_ENV:-}" != "development" ]]; then
  echo "Set NODE_ENV=development explicitly." >&2
  exit 1
fi
if [[ "${ALLOW_AUDIT_FIXTURE:-}" != "NERYTH_DISPOSABLE_AUDIT" ]]; then
  echo "Set ALLOW_AUDIT_FIXTURE=NERYTH_DISPOSABLE_AUDIT explicitly." >&2
  exit 1
fi
BOOTSTRAP_PATH="$(mktemp "${TMPDIR:-/tmp}/neryth-audit-bootstrap.XXXXXX")"
chmod 600 "$BOOTSTRAP_PATH"
node "$ROOT_DIR/scripts/guarded-runtime-bootstrap.cjs" create "$BOOTSTRAP_PATH"
IFS=$'\t' read -r POSTGRES_ID POSTGRES_PORT POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DATABASE REDIS_ID REDIS_PORT < <(
  node -e 'const fs=require("node:fs");const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));console.log([p.postgresId,p.postgresPort,p.postgresUser,p.postgresPassword,p.postgresDatabase,p.redisId,p.redisPort].join("\t"))' "$BOOTSTRAP_PATH"
)
DATABASE_URL="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@127.0.0.1:${POSTGRES_PORT}/${POSTGRES_DATABASE}?schema=public"
DIRECT_URL="$DATABASE_URL"
REDIS_URL="redis://127.0.0.1:${REDIS_PORT}"
export DATABASE_URL DIRECT_URL REDIS_URL

cd "$ROOT_DIR/backend"
npx prisma migrate deploy
AUDIT_DB_FINGERPRINT="$(npm run -s test:fixture:fingerprint | tail -1)"
export AUDIT_DB_FINGERPRINT

BACKEND_PORT="$(random_loopback_port)"
FRONTEND_PORT="$(random_loopback_port)"
SIDECAR_PORT="$(random_loopback_port)"
if [[ "$BACKEND_PORT" == "$FRONTEND_PORT" || "$BACKEND_PORT" == "$SIDECAR_PORT" || "$FRONTEND_PORT" == "$SIDECAR_PORT" ]]; then
  echo "Random listener ports collided; rerun." >&2
  exit 1
fi

cd "$ROOT_DIR/backend"
npm run -s test:fixture:create
FIXTURE_CREATED=1

env \
  NODE_ENV=development \
  PORT="$BACKEND_PORT" \
  JWT_SECRET="$JWT_SECRET" \
  DATABASE_URL="$DATABASE_URL" \
  DIRECT_URL="$DIRECT_URL" \
  APP_URL="http://127.0.0.1:${FRONTEND_PORT}" \
  ALLOWED_ORIGINS="http://127.0.0.1:${FRONTEND_PORT}" \
  RUN_BULLMQ_WORKERS=false \
  SENDGRID_INVITATION_SMTP_ENABLED=false \
  SENDGRID_EVENT_WEBHOOK_ENABLED=false \
  EMAIL_DELIVERY_WEBHOOK_ENABLED=false \
  TURNSTILE_SECRET_KEY= \
  TURNSTILE_ALLOW_NON_PRODUCTION_BYPASS=true \
  GUARDED_BACKEND_PORT="$BACKEND_PORT" \
  node -r ../scripts/force-guarded-loopback-listen.cjs -r ts-node/register/transpile-only src/index.ts \
  >"${TMPDIR:-/tmp}/neryth-guarded-backend.log" 2>&1 &
BACKEND_PID=$!

cd "$ROOT_DIR/frontend"
env VITE_API_URL="http://127.0.0.1:${BACKEND_PORT}/api" \
  npm run dev -- --host 127.0.0.1 --port "$FRONTEND_PORT" --strictPort \
  >"${TMPDIR:-/tmp}/neryth-guarded-frontend.log" 2>&1 &
FRONTEND_PID=$!

MANIFEST_PATH="$(mktemp "${TMPDIR:-/tmp}/neryth-audit-launch.XXXXXX")"
chmod 600 "$MANIFEST_PATH"
env \
  MANIFEST_PATH="$MANIFEST_PATH" \
  BACKEND_PID="$BACKEND_PID" \
  BACKEND_PORT="$BACKEND_PORT" \
  FRONTEND_PORT="$FRONTEND_PORT" \
  node -e '
const fs = require("node:fs");
const manifest = {
  version: 1,
  backendHost: "127.0.0.1",
  backendPort: Number(process.env.BACKEND_PORT),
  frontendHost: "127.0.0.1",
  frontendPort: Number(process.env.FRONTEND_PORT),
  backendPid: Number(process.env.BACKEND_PID),
  companyId: process.env.AUDIT_COMPANY_ID,
  emailSuffix: process.env.AUDIT_EMAIL_SUFFIX,
  runNonce: process.env.AUDIT_RUN_NONCE,
  databaseFingerprint: process.env.AUDIT_DB_FINGERPRINT,
  providerFlags: {
    SENDGRID_INVITATION_SMTP_ENABLED: "false",
    SENDGRID_EVENT_WEBHOOK_ENABLED: "false",
    EMAIL_DELIVERY_WEBHOOK_ENABLED: "false"
  },
  createdAt: Date.now()
};
fs.writeFileSync(process.env.MANIFEST_PATH, JSON.stringify(manifest), { mode: 0o600 });
'

cd "$ROOT_DIR"
env \
  DATABASE_URL="$DATABASE_URL" \
  AUDIT_LAUNCH_MANIFEST="$MANIFEST_PATH" \
  AUDIT_SIDECAR_PORT="$SIDECAR_PORT" \
  node scripts/guarded-audit-sidecar.cjs \
  >"${TMPDIR:-/tmp}/neryth-guarded-sidecar.log" 2>&1 &
SIDECAR_PID=$!

for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:${BACKEND_PORT}/api/health" >/dev/null 2>&1 \
    && curl -fsS "http://127.0.0.1:${FRONTEND_PORT}/" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
curl -fsS "http://127.0.0.1:${BACKEND_PORT}/api/health" >/dev/null
curl -fsS "http://127.0.0.1:${FRONTEND_PORT}/" >/dev/null

LISTENER_PIDS="$(lsof -nP -iTCP@127.0.0.1:"${BACKEND_PORT}" -sTCP:LISTEN -t 2>/dev/null | sort -u || true)"
if [[ "$(printf '%s\n' "$LISTENER_PIDS" | sed '/^$/d' | wc -l | tr -d ' ')" != 1 ]]; then
  echo "Guarded backend port must have exactly one owned listener." >&2
  exit 1
fi
BACKEND_LISTENER_PID="$LISTENER_PIDS"
if ! is_process_descendant "$BACKEND_LISTENER_PID" "$BACKEND_PID"; then
  echo "Guarded backend listener is not the launched backend process or its descendant." >&2
  exit 1
fi
env MANIFEST_PATH="$MANIFEST_PATH" BACKEND_LISTENER_PID="$BACKEND_LISTENER_PID" node -e '
const fs = require("node:fs");
const manifest = JSON.parse(fs.readFileSync(process.env.MANIFEST_PATH, "utf8"));
manifest.backendPid = Number(process.env.BACKEND_LISTENER_PID);
fs.writeFileSync(process.env.MANIFEST_PATH, JSON.stringify(manifest), { mode: 0o600 });
'

env \
  NODE_ENV=development \
  ALLOW_AUDIT_FIXTURE=NERYTH_DISPOSABLE_AUDIT \
  AUDIT_DB_FINGERPRINT="$AUDIT_DB_FINGERPRINT" \
  AUDIT_COMPANY_ID="$AUDIT_COMPANY_ID" \
  AUDIT_EMAIL_SUFFIX="$AUDIT_EMAIL_SUFFIX" \
  AUDIT_RUN_NONCE="$AUDIT_RUN_NONCE" \
  AUDIT_ATTESTATION_URL="http://127.0.0.1:${SIDECAR_PORT}/attest" \
  AUDIT_BACKEND_API_URL="http://127.0.0.1:${BACKEND_PORT}/api" \
  E2E_BASE_URL="http://127.0.0.1:${FRONTEND_PORT}" \
  E2E_ADMIN_EMAIL="audit.admin.${AUDIT_EMAIL_SUFFIX}@neryth.test" \
  E2E_ADMIN_PASSWORD="$AUDIT_USER_PASSWORD" \
  SENDGRID_INVITATION_SMTP_ENABLED=false \
  SENDGRID_EVENT_WEBHOOK_ENABLED=false \
  EMAIL_DELIVERY_WEBHOOK_ENABLED=false \
  npx playwright test \
    tests/e2e/08-selected-facility-assets.spec.ts \
    tests/e2e/09-personnel-invitation-delivery.spec.ts
