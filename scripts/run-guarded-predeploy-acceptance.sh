#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_PID=""
FRONTEND_PID=""
SIDECAR_PID=""
MANIFEST_PATH=""
FIXTURE_CREATED=0
AUDIT_USER_PASSWORD="${AUDIT_USER_PASSWORD:-$(openssl rand -hex 24)}"
AUDIT_RUN_ID="${AUDIT_RUN_ID:-$(date -u +%Y%m%d%H%M%S)-$(openssl rand -hex 4)}"
AUDIT_COMPANY_ID="codex-audit-${AUDIT_RUN_ID}"
AUDIT_EMAIL_SUFFIX="$AUDIT_RUN_ID"
AUDIT_RUN_NONCE="$(openssl rand -hex 32)"
JWT_SECRET="${JWT_SECRET:-$(openssl rand -hex 32)}"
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
  set +e
  kill_tree "$SIDECAR_PID"
  kill_tree "$FRONTEND_PID"
  kill_tree "$BACKEND_PID"
  if [[ "$FIXTURE_CREATED" == 1 ]]; then
    (
      cd "$ROOT_DIR/backend"
      npm run -s test:fixture:cleanup
    ) >/dev/null 2>&1
  fi
  [[ -n "$MANIFEST_PATH" ]] && rm -f "$MANIFEST_PATH"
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
if [[ ! "${AUDIT_DB_FINGERPRINT:-}" =~ ^[a-f0-9]{64}$ ]]; then
  echo "AUDIT_DB_FINGERPRINT must be the live disposable DB fingerprint." >&2
  exit 1
fi
if [[ -z "${DATABASE_URL:-}" || -z "${DIRECT_URL:-}" ]]; then
  echo "DATABASE_URL and DIRECT_URL are required." >&2
  exit 1
fi

node -e '
const allowed = new Set(["localhost", "127.0.0.1", "::1"]);
const database = new URL(process.env.DATABASE_URL);
const direct = new URL(process.env.DIRECT_URL);
if (!allowed.has(database.hostname) || !allowed.has(direct.hostname) || database.href !== direct.href) process.exit(1);
' || { echo "Guarded acceptance requires one identical loopback disposable DATABASE_URL/DIRECT_URL." >&2; exit 1; }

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
