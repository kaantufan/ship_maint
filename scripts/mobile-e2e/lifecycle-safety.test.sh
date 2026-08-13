#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=lib.sh
source "$script_dir/lib.sh"

for phase in after-postgres after-redis after-migration after-certificates after-fixture after-backend after-gateway after-readiness after-attachment after-integration; do
  if NERYTH_MOBILE_E2E_FAIL_AFTER="$phase" mobile_e2e_failpoint "$phase" >/dev/null 2>&1; then
    echo "failpoint did not fail: $phase" >&2
    exit 1
  fi
done

if mobile_e2e_cleanup_exit_status 0 1 0 0; then
  echo 'fixture cleanup failure was false-green' >&2
  exit 1
fi
if mobile_e2e_cleanup_exit_status 0 0 1 0; then
  echo 'verify-zero failure was false-green' >&2
  exit 1
fi
if ! mobile_e2e_cleanup_exit_status 0 0 0 0; then
  echo 'clean teardown was rejected' >&2
  exit 1
fi

(
  mock_started='Mon Aug 10 10:00:00 2026'
  kill() { [[ "$1" == '-0' ]] && return 0; return 0; }
  ps() {
    case "$*" in
      *'command='*) printf 'node /tmp/https-gateway.mjs\n' ;;
      *'lstart='*) printf '%s\n' "$mock_started" ;;
      *'pgid='*) printf '4242\n' ;;
      *) return 1 ;;
    esac
  }
  sleep() { :; }
  wait() { return 0; }
  identity="$(mobile_e2e_pid_identity 4242 'https-gateway.mjs')"
  if mobile_e2e_stop_pid 4242 "$identity" 'https-gateway.mjs' >/dev/null 2>&1; then
    echo 'live-after-KILL process was false-green' >&2
    exit 1
  fi
)

(
  mock_started='Mon Aug 10 10:00:00 2026'
  kill() { [[ "$1" == '-0' ]] && return 0; return 0; }
  ps() {
    case "$*" in
      *'command='*) printf 'node /tmp/dist/index.js\n' ;;
      *'lstart='*) printf '%s\n' "$mock_started" ;;
      *'pgid='*) printf '5252\n' ;;
      *) return 1 ;;
    esac
  }
  identity="$(mobile_e2e_pid_identity 5252 'dist/index.js')"
  mock_started='Mon Aug 10 10:00:01 2026'
  if mobile_e2e_stop_pid 5252 "$identity" 'dist/index.js' >/dev/null 2>&1; then
    echo 'PID reuse/start-token mismatch was accepted' >&2
    exit 1
  fi
)

(
  docker() {
    case "$1" in
      ps) printf 'neryth-mobile-e2e-pg-test\n' ;;
      inspect) printf 'test\n' ;;
      rm) return 1 ;;
      *) return 1 ;;
    esac
  }
  if mobile_e2e_remove_container neryth-mobile-e2e-pg-test test >/dev/null 2>&1; then
    echo 'docker rm failure was false-green' >&2
    exit 1
  fi
)

(
  docker() { return 1; }
  if mobile_e2e_inventory_owned_containers test >/dev/null 2>&1; then
    echo 'docker inventory failure was false-green' >&2
    exit 1
  fi
)

root_failure_nonce='dddddddddddddddddddddddddddddddd'
root_failure="/private/tmp/neryth-mobile-e2e.$root_failure_nonce"
mkdir -m 700 "$root_failure"
if (rm() { return 1; }; mobile_e2e_remove_run_root "$root_failure" "$(cd "$script_dir/../.." && pwd -P)") >/dev/null 2>&1; then
  echo 'run-root removal failure was false-green' >&2
  exit 1
fi
command rm -rf -- "$root_failure"

receipt_root="$(mktemp -d /private/tmp/neryth-mobile-receipt.XXXXXX)"
receipt_path="$receipt_root/receipt.json"
mobile_e2e_write_receipt "$receipt_path" "$(printf 'e%.0s' {1..32})" FAILED cleanup-failed precommit
rg -F '"status":"FAILED"' "$receipt_path" >/dev/null
rg -F '"phase":"cleanup-failed"' "$receipt_path" >/dev/null
rm -f "$receipt_path"
rmdir "$receipt_root"

rg -F "NERYTH_DISPOSABLE_CLEANUP_FAILURE" "$script_dir/run-local.sh" >/dev/null

if rg -n 'docker (system )?prune|compose +down|pkill|docker rm[^\n]*\*' "$script_dir/run-local.sh" "$script_dir/lib.sh" >/dev/null; then
  echo 'forbidden broad cleanup primitive found' >&2
  exit 1
fi

nonce='eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
owned_root="/private/tmp/neryth-mobile-e2e.$nonce"
unrelated_root="$(mktemp -d /private/tmp/neryth-mobile-unrelated.XXXXXX)"
mkdir -m 700 "$owned_root"
touch "$owned_root/owned" "$unrelated_root/unrelated"
mobile_e2e_remove_run_root "$owned_root" "$(cd "$script_dir/../.." && pwd -P)"
[[ ! -e "$owned_root" && -f "$unrelated_root/unrelated" ]]
rm -f "$unrelated_root/unrelated"
rmdir "$unrelated_root"

echo 'mobile E2E lifecycle safety: PASS'
