#!/usr/bin/env bash

set -uo pipefail

ROOT_DIR=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT_DIR"

MODE=${1:-fast}
FAILURES=0

run_gate() {
  local label=$1
  shift
  echo "[security-gate] START $label"
  if "$@"; then
    echo "[security-gate] PASS  $label"
  else
    local status=$?
    echo "[security-gate] FAIL  $label (exit $status)" >&2
    FAILURES=$((FAILURES + 1))
  fi
}

require_command() {
  local command_name=$1
  if command -v "$command_name" >/dev/null 2>&1; then
    return 0
  fi
  echo "ERROR: required security tool is unavailable: $command_name" >&2
  return 127
}

run_fast() {
  run_gate "route inventory parser" node --test scripts/security/route-security-inventory.test.cjs
  run_gate "route security inventory" npm run check:route-security
  run_gate "tenant raw SQL scope" npm run check:raw-sql
  run_gate "tenant upsert scope" npm run check:upsert
  run_gate "API contract" npm run check:api-contract
  run_gate "operations contract" npm run check:ops-security
  run_gate "production artifact contract" npm run check:production-artifacts
  run_gate "Gitleaks availability" require_command gitleaks
  if command -v gitleaks >/dev/null 2>&1; then
    run_gate "working-tree secret scan" bash scripts/security/secret-surface-scan.sh working-tree
  fi
  run_gate "focused tenant/auth/security tests" npm --prefix backend exec -- vitest run \
    src/__tests__/security/securityLab.test.ts \
    src/__tests__/security/securityHttpIsolation.test.ts \
    src/middleware/auth.test.ts \
    src/middleware/facilityAccess.test.ts \
    src/services/personnelAuthorizationService.test.ts \
    src/config/logger.security.test.ts \
    src/utils/fileContentValidation.test.ts \
    src/utils/safeOutboundRequest.test.ts
}

run_full() {
  run_fast
  run_gate "reachable-history secret scan" bash scripts/security/secret-surface-scan.sh history
  run_gate "root dependency audit" npm audit --audit-level=high
  run_gate "backend dependency audit" npm --prefix backend audit --audit-level=high
  run_gate "frontend dependency audit" npm --prefix frontend audit --audit-level=high
  run_gate "backend full tests" npm --prefix backend test -- --reporter=dot
  run_gate "frontend full tests" npm --prefix frontend test -- --reporter=dot
  run_gate "backend build" npm --prefix backend run build
  run_gate "frontend build" npm --prefix frontend run build
  run_gate "backend lint" npm --prefix backend run lint
  run_gate "frontend lint" npm --prefix frontend run lint
  run_gate "Trivy availability" require_command trivy
  if command -v trivy >/dev/null 2>&1; then
    run_gate "filesystem vulnerability/secret/config scan" trivy fs \
      --scanners vuln,secret,misconfig \
      --severity HIGH,CRITICAL \
      --ignore-unfixed \
      --skip-dirs node_modules \
      --skip-dirs backend/node_modules \
      --skip-dirs frontend/node_modules \
      --skip-dirs god-dashboard/node_modules \
      --skip-dirs landing_page/node_modules \
      --skip-dirs dist \
      --skip-dirs output \
      --exit-code 1 .
  fi
}

run_staging() {
  if [[ "${NERYTH_BASE_URL:-}" != "https://security-staging.neryth.com" ]]; then
    echo "ERROR: staging mode requires the exact signed https://security-staging.neryth.com target." >&2
    FAILURES=$((FAILURES + 1))
    return
  fi
  run_gate "authenticated Playwright security suite" npx playwright test -c tests/security/playwright.config.ts
  run_gate "bounded bot/auth/resource corpus" env \
    NERYTH_STRESS_PROFILE=security \
    NERYTH_RATE_LIMIT_MODE=isolated \
    stress-test/scripts/run-all.sh
}

run_performance() {
  if [[ "${NERYTH_BASE_URL:-}" != "https://security-staging.neryth.com" ]]; then
    echo "ERROR: performance mode requires the exact signed https://security-staging.neryth.com target." >&2
    FAILURES=$((FAILURES + 1))
    return
  fi
  run_gate "bounded protection-overhead sample" env \
    NERYTH_STRESS_PROFILE=protection-overhead \
    NERYTH_RATE_LIMIT_MODE=isolated \
    stress-test/scripts/run-all.sh
  echo "[security-gate] Collect five alternating control/candidate samples, then run performance-compare.mjs."
}

case "$MODE" in
  fast) run_fast ;;
  full) run_full ;;
  staging) run_staging ;;
  performance) run_performance ;;
  *)
    echo "ERROR: mode must be fast, full, staging, or performance." >&2
    exit 2
    ;;
esac

if (( FAILURES > 0 )); then
  echo "[security-gate] HOLD: $FAILURES gate(s) failed." >&2
  exit 1
fi

echo "[security-gate] PASS: all $MODE gates passed."
