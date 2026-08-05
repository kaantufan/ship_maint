#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

node "$SCRIPT_DIR/validate-task7-artifacts.mjs"
node "$SCRIPT_DIR/validate-store-metadata.mjs"
node "$REPO_ROOT/stress-test/mobile-v1/validate-harness.mjs"
bash -n "$SCRIPT_DIR"/*.sh "$REPO_ROOT/stress-test/mobile-v1/run.sh"
plutil -lint "$REPO_ROOT/docs/mobile-v1/privacy/PrivacyInfo.expected.xcprivacy"
node -e "const fs=require('node:fs'); JSON.parse(fs.readFileSync(process.argv[1],'utf8'));" "$REPO_ROOT/docs/mobile-v1/security/hardening/hardening.json"
"$SCRIPT_DIR/scan-secrets.sh"
"$SCRIPT_DIR/dependency-audit.sh"
if ! command -v k6 >/dev/null 2>&1; then
  echo "BLOCKED: k6 is required to parse the committed harness" >&2
  exit 1
fi
k6 inspect "$REPO_ROOT/stress-test/mobile-v1/mobile-capacity.js" >/dev/null
"$SCRIPT_DIR/privacy-diff.sh"
