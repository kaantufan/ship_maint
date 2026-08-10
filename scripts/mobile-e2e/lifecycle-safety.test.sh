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
