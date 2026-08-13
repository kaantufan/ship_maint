#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
nonce="$(openssl rand -hex 16)"
run_root="/private/tmp/neryth-mobile-e2e.$nonce"
parent_serial='/private/tmp/neryth-mobile-e2e.srl'

[[ ! -e "$parent_serial" && ! -L "$parent_serial" ]] || {
  echo 'unexpected parent-level mobile E2E CA serial exists before certificate test' >&2
  exit 1
}
mkdir -m 700 "$run_root"
cleanup() {
  rm -rf -- "$run_root"
}
trap cleanup EXIT INT TERM

"$script_dir/generate-certs.sh" "$run_root" 'neryth-certificate-test.local' >/dev/null
openssl x509 -in "$run_root/tls/leaf.cert.pem" -text -noout | rg -F 'IP Address:127.0.0.1' >/dev/null
[[ -f "$run_root/tls/ca.srl" && ! -L "$run_root/tls/ca.srl" ]]
[[ ! -e "$parent_serial" && ! -L "$parent_serial" ]]

echo 'mobile E2E certificate serial containment: PASS'
