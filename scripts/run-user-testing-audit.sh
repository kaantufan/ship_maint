#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEV_PID=""
AUDIT_USER_PASSWORD="${AUDIT_USER_PASSWORD:-$(openssl rand -hex 24)}"
AUDIT_RUN_ID="${AUDIT_RUN_ID:-$(date -u +%Y%m%d%H%M%S)-$(openssl rand -hex 4)}"
AUDIT_COMPANY_ID="codex-audit-${AUDIT_RUN_ID}"
AUDIT_EMAIL_SUFFIX="$AUDIT_RUN_ID"
AUDIT_RUN_NONCE="$(openssl rand -hex 24)"
export AUDIT_USER_PASSWORD AUDIT_COMPANY_ID AUDIT_EMAIL_SUFFIX AUDIT_RUN_NONCE

cleanup() {
  local exit_code=$?
  if [[ -n "$DEV_PID" ]]; then
    kill "$DEV_PID" 2>/dev/null || true
    wait "$DEV_PID" 2>/dev/null || true
  fi
  (
    cd "$ROOT_DIR/backend"
    npm run test:fixture:cleanup
  ) || true
  exit "$exit_code"
}
trap cleanup EXIT INT TERM

if [[ "${NODE_ENV:-}" != "development" ]]; then
  echo "Set NODE_ENV=development explicitly before running the disposable audit." >&2
  exit 1
fi

if [[ "${ALLOW_AUDIT_FIXTURE:-}" != "NERYTH_DISPOSABLE_AUDIT" ]]; then
  echo "Set ALLOW_AUDIT_FIXTURE=NERYTH_DISPOSABLE_AUDIT as an explicit one-time acknowledgement." >&2
  exit 1
fi

if [[ -z "${AUDIT_DB_FINGERPRINT:-}" ]]; then
  echo "AUDIT_DB_FINGERPRINT is required. Obtain it read-only with: cd backend && npm run test:fixture:fingerprint" >&2
  exit 1
fi

if ! nc -z 127.0.0.1 5433; then
  echo "Database tunnel is closed. Open it with: ssh -fN -L 5433:localhost:5432 neryth" >&2
  exit 1
fi

cd "$ROOT_DIR/backend"
npm run test:fixture:create

if ! curl -fsS http://localhost:3001/api/health >/dev/null 2>&1 \
  || ! curl -fsS http://localhost:5173/ >/dev/null 2>&1; then
  cd "$ROOT_DIR"
  npm run dev >"${TMPDIR:-/tmp}/neryth-user-testing.log" 2>&1 &
  DEV_PID=$!
  for _ in {1..60}; do
    if curl -fsS http://localhost:3001/api/health >/dev/null 2>&1 \
      && curl -fsS http://localhost:5173/ >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
fi

curl -fsS http://localhost:3001/api/health >/dev/null
curl -fsS http://localhost:5173/ >/dev/null

cd "$ROOT_DIR"
E2E_ORGANIZATION="$AUDIT_COMPANY_ID" \
E2E_ADMIN_EMAIL="audit.admin.${AUDIT_EMAIL_SUFFIX}@neryth.test" \
E2E_ADMIN_PASSWORD="$AUDIT_USER_PASSWORD" \
E2E_TECH_EMAIL="audit.technician.${AUDIT_EMAIL_SUFFIX}@neryth.test" \
E2E_TECH_PASSWORD="$AUDIT_USER_PASSWORD" \
npm run test:e2e
