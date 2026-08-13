#!/usr/bin/env bash
set -euo pipefail

PROFILE="${1:-dry-run}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
CREDS="${NERYTH_MOBILE_CREDENTIALS_FILE:-}"
DNS_RECEIPT="${NERYTH_DNS_RECEIPT_FILE:-}"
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
export NERYTH_RUNNER_CREDS="$CREDS"
node <<'NODE'
const { lstatSync } = require('node:fs');
const stat = lstatSync(process.env.NERYTH_RUNNER_CREDS);
if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('credential path must be a regular non-symlink file');
if ((stat.mode & 0o077) !== 0) throw new Error('credential file must not be group/world accessible');
NODE
if [[ -e "$RESULT" || -L "$RESULT" ]]; then
  echo "FAIL: summary output must be a new non-symlink path" >&2
  exit 2
fi
REPO_REAL="$(realpath "$REPO_ROOT")"
CREDS_REAL="$(realpath "$CREDS")"
mkdir -p "$(dirname "$RESULT")"
RESULT_DIR_REAL="$(realpath "$(dirname "$RESULT")")"
RESULT_REAL="$RESULT_DIR_REAL/$(basename "$RESULT")"
if [[ "$CREDS_REAL" == "$RESULT_REAL" ]]; then
  echo "FAIL: credential and summary paths must be distinct" >&2
  exit 2
fi
if [[ "$PROFILE" == "distributed" && "$CREDS_REAL" == "$REPO_REAL"/* ]]; then
  echo "FAIL: distributed credentials must live outside the repository" >&2
  exit 2
fi
if [[ "$PROFILE" == "distributed" && "$RESULT_REAL" == "$REPO_REAL"/* ]]; then
  echo "FAIL: distributed summaries must live outside the repository" >&2
  exit 2
fi
if [[ -n "$DNS_RECEIPT" ]]; then
  if [[ ! -f "$DNS_RECEIPT" || -L "$DNS_RECEIPT" ]]; then
    echo "FAIL: NERYTH_DNS_RECEIPT_FILE must name a regular non-symlink file" >&2
    exit 2
  fi
  export NERYTH_RUNNER_DNS_RECEIPT="$DNS_RECEIPT"
  node <<'NODE'
const { lstatSync } = require('node:fs');
const stat = lstatSync(process.env.NERYTH_RUNNER_DNS_RECEIPT);
if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('DNS receipt path must be a regular non-symlink file');
if ((stat.mode & 0o077) !== 0) throw new Error('DNS receipt file must not be group/world accessible');
NODE
  DNS_RECEIPT_REAL="$(realpath "$DNS_RECEIPT")"
  if [[ "$PROFILE" == "distributed" && "$DNS_RECEIPT_REAL" == "$REPO_REAL"/* ]]; then
    echo "FAIL: distributed DNS resolution receipt must live outside the repository" >&2
    exit 2
  fi
  export NERYTH_DNS_RECEIPT_SHA256="$(shasum -a 256 "$DNS_RECEIPT" | awk '{print $1}')"
elif [[ "$PROFILE" == "distributed" ]]; then
  echo "FAIL: distributed execution requires NERYTH_DNS_RECEIPT_FILE external-manual evidence" >&2
  exit 2
fi

export NERYTH_MOBILE_LOAD_PROFILE="$PROFILE"
export NERYTH_LOAD_RUN_ID="${NERYTH_LOAD_RUN_ID:-dry-local}"
export NERYTH_LOAD_SEGMENT_ID="${NERYTH_LOAD_SEGMENT_ID:-dry-local}"
if [[ "$PROFILE" == "distributed" ]]; then
  if ! [[ "$NERYTH_LOAD_RUN_ID" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$ ]]; then
    echo "FAIL: distributed execution requires a retained NERYTH_LOAD_RUN_ID" >&2
    exit 2
  fi
  if ! [[ "$NERYTH_LOAD_SEGMENT_ID" =~ ^[a-z][a-z0-9-]{2,31}$ ]]; then
    echo "FAIL: distributed execution requires a stable NERYTH_LOAD_SEGMENT_ID" >&2
    exit 2
  fi
  if [[ -n "$(git -C "$REPO_ROOT" status --porcelain --untracked-files=all)" ]]; then
    echo "FAIL: distributed evidence requires a clean tracked and unignored checkout" >&2
    exit 2
  fi
fi
SEGMENT_VALUE="${NERYTH_EXECUTION_SEGMENT:-0:1}"
SEQUENCE_VALUE="${NERYTH_EXECUTION_SEGMENT_SEQUENCE:-0,1}"
export NERYTH_EXECUTION_IDENTITY_SHA256="$(printf '%s\0%s' "$SEGMENT_VALUE" "$SEQUENCE_VALUE" | shasum -a 256 | awk '{print $1}')"
export NERYTH_SOURCE_COMMIT="$(git -C "$REPO_ROOT" rev-parse HEAD)"
export NERYTH_K6_VERSION_SHA256="$(k6 version | shasum -a 256 | awk '{print $1}')"
export NERYTH_HARNESS_REPO_ROOT="$REPO_ROOT"
export NERYTH_COMMITTED_HARNESS_CONTRACT_SHA256="$(node <<'NODE'
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const files = [
  'stress-test/mobile-v1/mobile-capacity.js',
  'stress-test/mobile-v1/credential-contract.mjs',
  'stress-test/mobile-v1/credentials.schema.json',
  'stress-test/mobile-v1/run.sh',
  'stress-test/mobile-v1/analyze-summary.mjs',
  'stress-test/mobile-v1/validate-reconciliation.mjs',
  'stress-test/mobile-v1/reconciliation.schema.json',
  'stress-test/mobile-v1/target-guard.mjs',
  'stress-test/mobile-v1/dns-resolution-receipt.schema.json',
];
const commit = process.env.NERYTH_SOURCE_COMMIT;
const root = process.env.NERYTH_HARNESS_REPO_ROOT;
const hash = createHash('sha256');
files.forEach((file, index) => {
  const value = execFileSync('git', ['-C', root, 'show', `${commit}:${file}`], {
    encoding: null,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (index > 0) hash.update('\0');
  hash.update(value);
});
process.stdout.write(hash.digest('hex'));
NODE
)"
ARGS=(run --summary-export "$RESULT")
if [[ -n "${NERYTH_EXECUTION_SEGMENT:-}" || -n "${NERYTH_EXECUTION_SEGMENT_SEQUENCE:-}" ]]; then
  if [[ -z "${NERYTH_EXECUTION_SEGMENT:-}" || -z "${NERYTH_EXECUTION_SEGMENT_SEQUENCE:-}" ]]; then
    echo "FAIL: both NERYTH_EXECUTION_SEGMENT and NERYTH_EXECUTION_SEGMENT_SEQUENCE are required" >&2
    exit 2
  fi
  for minimum in NERYTH_MIN_WS_ACCEPTED NERYTH_MIN_SUBSCRIBE_ACKS NERYTH_MIN_REALTIME_DELIVERIES NERYTH_MIN_RECONNECT_ATTEMPTS NERYTH_MIN_RUN_DURATION_MINUTES; do
    if ! [[ "${!minimum:-}" =~ ^[1-9][0-9]*$ ]]; then
      echo "FAIL: segmented execution requires an explicit positive $minimum" >&2
      exit 2
    fi
  done
  ARGS+=(--execution-segment "$NERYTH_EXECUTION_SEGMENT" --execution-segment-sequence "$NERYTH_EXECUTION_SEGMENT_SEQUENCE")
fi
ARGS+=("$SCRIPT_DIR/mobile-capacity.js")
k6 "${ARGS[@]}"
node "$SCRIPT_DIR/analyze-summary.mjs" "$RESULT" "$PROFILE"
