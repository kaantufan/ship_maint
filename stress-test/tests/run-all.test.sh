#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
RUN_ALL="$ROOT/stress-test/scripts/run-all.sh"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

cat >"$TMP/k6" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$K6_LOG"
exit "${K6_EXIT_CODE:-0}"
EOF
chmod +x "$TMP/k6"

# Production defaults to the bounded smoke profile.
: >"$TMP/production.log"
K6="$TMP/k6" K6_LOG="$TMP/production.log" \
  NERYTH_BASE_URL=https://app.neryth.com \
  bash "$RUN_ALL" >"$TMP/production.out"
grep -q 'stress-test/scripts/01-smoke.js' "$TMP/production.log"
if grep -q 'stress-test/scripts/02-load.js' "$TMP/production.log"; then
  echo 'production default unexpectedly ran load test' >&2
  exit 1
fi

# Heavy profiles must declare an isolated limiter.
if K6="$TMP/k6" K6_LOG="$TMP/rejected.log" \
  NERYTH_BASE_URL=https://staging.neryth.example NERYTH_STRESS_PROFILE=full \
  bash "$RUN_ALL" >"$TMP/rejected.out" 2>&1; then
  echo 'full profile unexpectedly accepted a shared limiter' >&2
  exit 1
fi

# Non-smoke production traffic is refused even when the limiter is isolated.
if K6="$TMP/k6" K6_LOG="$TMP/rejected-production.log" \
  NERYTH_BASE_URL=https://app.neryth.com NERYTH_STRESS_PROFILE=load \
  NERYTH_RATE_LIMIT_MODE=isolated bash "$RUN_ALL" >"$TMP/rejected-production.out" 2>&1; then
  echo 'production load unexpectedly ran without explicit approval' >&2
  exit 1
fi

# Security profiles refuse arbitrary staging hosts before any k6 request.
if K6="$TMP/k6" K6_LOG="$TMP/security-rejected.log" \
  NERYTH_BASE_URL=https://staging.neryth.example NERYTH_STRESS_PROFILE=security \
  NERYTH_RATE_LIMIT_MODE=isolated bash "$RUN_ALL" >"$TMP/security-rejected.out" 2>&1; then
  echo 'security profile unexpectedly accepted an unverified staging host' >&2
  exit 1
fi
if [[ -s "$TMP/security-rejected.log" ]]; then
  echo 'security profile reached k6 before staging verification' >&2
  exit 1
fi

# Even the exact staging hostname needs a valid signed attestation.
: >"$TMP/security-no-attestation.log"
if K6="$TMP/k6" K6_LOG="$TMP/security-no-attestation.log" \
  NERYTH_BASE_URL=https://security-staging.neryth.com NERYTH_STRESS_PROFILE=security \
  NERYTH_RATE_LIMIT_MODE=isolated NERYTH_SECURITY_RUN_ID=security-aaaaaaaaaaaaaaaaaaaaaaaa \
  bash "$RUN_ALL" >"$TMP/security-no-attestation.out" 2>&1; then
  echo 'security profile unexpectedly ran without signed staging attestation' >&2
  exit 1
fi
if [[ -s "$TMP/security-no-attestation.log" ]]; then
  echo 'security profile reached k6 before signed attestation verification' >&2
  exit 1
fi

# Security gates can never be converted into warnings.
if K6="$TMP/k6" K6_LOG="$TMP/security-continue.log" \
  NERYTH_BASE_URL=https://security-staging.neryth.com NERYTH_STRESS_PROFILE=security \
  NERYTH_RATE_LIMIT_MODE=isolated NERYTH_CONTINUE_ON_FAILURE=1 \
  bash "$RUN_ALL" >"$TMP/security-continue.out" 2>&1; then
  echo 'security profile unexpectedly accepted continue-on-failure' >&2
  exit 1
fi

# An isolated staging full profile runs all unauthenticated read scenarios.
: >"$TMP/staging.log"
K6="$TMP/k6" K6_LOG="$TMP/staging.log" \
  NERYTH_BASE_URL=https://staging.neryth.example NERYTH_STRESS_PROFILE=full \
  NERYTH_RATE_LIMIT_MODE=isolated bash "$RUN_ALL" >"$TMP/staging.out"
for script in 01-smoke.js 02-load.js 04-spike.js 03-stress.js; do
  grep -q "stress-test/scripts/$script" "$TMP/staging.log"
done

# A threshold failure stops the sequence before the next stage.
: >"$TMP/failure.log"
if K6="$TMP/k6" K6_LOG="$TMP/failure.log" K6_EXIT_CODE=1 \
  NERYTH_BASE_URL=https://staging.neryth.example NERYTH_STRESS_PROFILE=full \
  NERYTH_RATE_LIMIT_MODE=isolated bash "$RUN_ALL" >"$TMP/failure.out" 2>&1; then
  echo 'failed smoke gate unexpectedly returned success' >&2
  exit 1
fi
grep -q 'stress-test/scripts/01-smoke.js' "$TMP/failure.log"
if grep -q 'stress-test/scripts/02-load.js' "$TMP/failure.log"; then
  echo 'load test ran after a failed smoke gate' >&2
  exit 1
fi

echo 'run-all safety tests passed'
