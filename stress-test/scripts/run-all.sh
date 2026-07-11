#!/usr/bin/env bash
# Neryth load-test orchestrator. Defaults to a production-safe smoke profile.

set -euo pipefail
cd "$(dirname "$0")/../.."

K6=${K6:-"$HOME/bin/k6"}
REPORT_DIR=stress-test/reports
BASE_URL=${NERYTH_BASE_URL:-https://app.neryth.com}
PROFILE=${NERYTH_STRESS_PROFILE:-smoke}
RATE_LIMIT_MODE=${NERYTH_RATE_LIMIT_MODE:-shared}
ALLOW_PRODUCTION_LOAD=${NERYTH_ALLOW_PRODUCTION_LOAD:-}
CONTINUE_ON_FAILURE=${NERYTH_CONTINUE_ON_FAILURE:-0}
PRODUCTION_SMOKE_DURATION=${NERYTH_PRODUCTION_SMOKE_DURATION:-10s}

mkdir -p "$REPORT_DIR"

case "$PROFILE" in
  smoke|load|full) ;;
  *)
    echo "ERROR: NERYTH_STRESS_PROFILE must be smoke, load, or full." >&2
    exit 2
    ;;
esac

case "${BASE_URL%/}" in
  https://app.neryth.com|http://app.neryth.com) IS_PRODUCTION=1 ;;
  *) IS_PRODUCTION=0 ;;
esac

if [[ "$PROFILE" != "smoke" && "$RATE_LIMIT_MODE" != "isolated" ]]; then
  echo "ERROR: $PROFILE profile requires NERYTH_RATE_LIMIT_MODE=isolated." >&2
  echo "Use a staging target with an isolated/raised limiter; shared 500/15m buckets do not measure capacity." >&2
  exit 2
fi

if [[ "$IS_PRODUCTION" == "1" && "$PROFILE" != "smoke" && "$ALLOW_PRODUCTION_LOAD" != "I_UNDERSTAND" ]]; then
  echo "ERROR: Refusing $PROFILE profile against production." >&2
  echo "Prefer staging. An approved production run additionally requires NERYTH_ALLOW_PRODUCTION_LOAD=I_UNDERSTAND." >&2
  exit 2
fi

if [[ "$K6" == */* ]]; then
  if [[ ! -x "$K6" ]]; then
    echo "ERROR: k6 executable not found at $K6" >&2
    exit 127
  fi
elif ! command -v "$K6" >/dev/null 2>&1; then
  echo "ERROR: k6 executable not found: $K6" >&2
  exit 127
fi

echo "=========================================="
echo "Neryth Load Test — $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "BASE_URL=$BASE_URL"
echo "PROFILE=$PROFILE"
echo "RATE_LIMIT_MODE=$RATE_LIMIT_MODE"
if [[ -n "${NERYTH_TEST_TOKEN:-}" ]]; then echo "HAS_TOKEN=yes"; else echo "HAS_TOKEN=no"; fi
echo "=========================================="

run_k6() {
  local label=$1
  local script=$2
  echo ""
  echo "$label"
  if "$K6" run --quiet "$script"; then
    return 0
  fi

  echo "FAIL: $script breached a threshold or could not complete." >&2
  if [[ "$CONTINUE_ON_FAILURE" == "1" ]]; then
    echo "WARNING: continuing because NERYTH_CONTINUE_ON_FAILURE=1." >&2
    return 0
  fi
  return 1
}

# A production smoke run is intentionally short so it does not consume a
# material share of the shared 500-request/15-minute limiter bucket.
if [[ "$IS_PRODUCTION" == "1" && -z "${SMOKE_DURATION:-}" ]]; then
  export SMOKE_DURATION=$PRODUCTION_SMOKE_DURATION
fi

if ! run_k6 "[SMOKE] Readiness gate" stress-test/scripts/01-smoke.js; then
  echo "STOP: smoke gate failed; no later scenario was started." >&2
  exit 1
fi

if [[ "$PROFILE" == "load" || "$PROFILE" == "full" ]]; then
  if ! run_k6 "[LOAD] Sustained capacity" stress-test/scripts/02-load.js; then exit 1; fi
fi

if [[ "$PROFILE" == "full" ]]; then
  if ! run_k6 "[SPIKE] Sudden traffic" stress-test/scripts/04-spike.js; then exit 1; fi
  if ! run_k6 "[STRESS] Ramp to breaking point" stress-test/scripts/03-stress.js; then exit 1; fi

  if [[ -n "${NERYTH_TEST_TOKEN:-}" ]]; then
    if ! run_k6 "[RAG] Authenticated AI load" stress-test/scripts/05-rag-chat.js; then exit 1; fi
  else
    echo "[RAG] skipped (NERYTH_TEST_TOKEN is not set)"
  fi

  if [[ -n "${NERYTH_TENANT_TOKENS:-}" ]]; then
    if ! run_k6 "[MULTI-TENANT] Isolation load" stress-test/scripts/06-multi-tenant.js; then exit 1; fi
  else
    echo "[MULTI-TENANT] skipped (NERYTH_TENANT_TOKENS is not set)"
  fi
fi

if command -v lighthouse >/dev/null 2>&1; then
  echo ""
  echo "[LIGHTHOUSE]"
  lighthouse https://neryth.com --quiet --chrome-flags="--headless --no-sandbox" \
    --output=json --output=html --output-path="$REPORT_DIR/lighthouse-landing" || true
  lighthouse https://app.neryth.com/login --quiet --chrome-flags="--headless --no-sandbox" \
    --output=json --output=html --output-path="$REPORT_DIR/lighthouse-login" || true
else
  echo "[LIGHTHOUSE] skipped (not installed)"
fi

echo ""
echo "=========================================="
echo "Completed profile: $PROFILE"
echo "Artifacts: stress-test/reports/ (gitignored)"
echo "=========================================="
