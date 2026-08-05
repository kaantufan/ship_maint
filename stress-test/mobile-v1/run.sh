#!/usr/bin/env bash
set -euo pipefail

PROFILE="${1:-dry-run}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
CREDS="${NERYTH_MOBILE_CREDENTIALS_FILE:-}"
RESULT="${NERYTH_MOBILE_SUMMARY_PATH:-$SCRIPT_DIR/results/summary-${PROFILE}.json}"

if [[ "$PROFILE" != "dry-run" && "$PROFILE" != "distributed" ]]; then
  echo "FAIL: profile must be dry-run or distributed" >&2
  exit 2
fi
if ! command -v k6 >/dev/null 2>&1; then
  echo "BLOCKED: k6 is not installed" >&2
  exit 127
fi
if [[ -z "$CREDS" || ! -f "$CREDS" ]]; then
  echo "FAIL: NERYTH_MOBILE_CREDENTIALS_FILE must name an ephemeral credential file" >&2
  exit 2
fi
if [[ "$PROFILE" == "distributed" && "$CREDS" == "$REPO_ROOT"/* ]]; then
  echo "FAIL: distributed credentials must live outside the repository" >&2
  exit 2
fi

mkdir -p "$(dirname "$RESULT")"
export NERYTH_MOBILE_LOAD_PROFILE="$PROFILE"
ARGS=(run --summary-export "$RESULT")
if [[ -n "${NERYTH_EXECUTION_SEGMENT:-}" || -n "${NERYTH_EXECUTION_SEGMENT_SEQUENCE:-}" ]]; then
  if [[ -z "${NERYTH_EXECUTION_SEGMENT:-}" || -z "${NERYTH_EXECUTION_SEGMENT_SEQUENCE:-}" ]]; then
    echo "FAIL: both NERYTH_EXECUTION_SEGMENT and NERYTH_EXECUTION_SEGMENT_SEQUENCE are required" >&2
    exit 2
  fi
  ARGS+=(--execution-segment "$NERYTH_EXECUTION_SEGMENT" --execution-segment-sequence "$NERYTH_EXECUTION_SEGMENT_SEQUENCE")
fi
ARGS+=("$SCRIPT_DIR/mobile-capacity.js")
k6 "${ARGS[@]}"
node "$SCRIPT_DIR/analyze-summary.mjs" "$RESULT"
