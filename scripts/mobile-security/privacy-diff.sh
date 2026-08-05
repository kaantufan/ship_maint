#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
EXPECTED="${1:-$REPO_ROOT/docs/mobile-v1/privacy/PrivacyInfo.expected.xcprivacy}"
ACTUAL="${2:-$REPO_ROOT/mobile/ios/NerythCMMS/PrivacyInfo.xcprivacy}"

for path in "$EXPECTED" "$ACTUAL"; do
  if [[ ! -f "$path" ]]; then
    echo "FAIL: privacy manifest missing: $path" >&2
    exit 1
  fi
  plutil -lint "$path" >/dev/null
done

PRIVACY_TEMP_DIR="$(mktemp -d)"
trap 'rm -rf "$PRIVACY_TEMP_DIR"' EXIT
plutil -convert json -o "$PRIVACY_TEMP_DIR/expected.json" "$EXPECTED"
plutil -convert json -o "$PRIVACY_TEMP_DIR/actual.json" "$ACTUAL"

export PRIVACY_EXPECTED_JSON="$PRIVACY_TEMP_DIR/expected.json"
export PRIVACY_ACTUAL_JSON="$PRIVACY_TEMP_DIR/actual.json"
node <<'NODE'
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');

const expected = JSON.parse(readFileSync(process.env.PRIVACY_EXPECTED_JSON, 'utf8'));
const actual = JSON.parse(readFileSync(process.env.PRIVACY_ACTUAL_JSON, 'utf8'));
const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  return value;
};
const text = (value) => JSON.stringify(canonical(value));
const hash = (value) => createHash('sha256').update(text(value)).digest('hex');
const expectedCollected = expected.NSPrivacyCollectedDataTypes;
const actualCollected = actual.NSPrivacyCollectedDataTypes;
if (!Array.isArray(expectedCollected) || expectedCollected.length === 0) {
  console.error('FAIL: expected manifest must declare a non-empty collected-data inventory');
  process.exit(1);
}
if (!Array.isArray(actualCollected) || actualCollected.length === 0) {
  console.error('KNOWN RELEASE BLOCKER: generated native PrivacyInfo.xcprivacy has an empty collected-data inventory');
  console.error(`expected canonical sha256: ${hash(expected)}`);
  console.error(`actual canonical sha256:   ${hash(actual)}`);
  process.exit(1);
}
if (text(expected) !== text(actual)) {
  console.error('KNOWN RELEASE BLOCKER: native privacy manifest differs from the reviewed expected inventory');
  console.error(`expected canonical sha256: ${hash(expected)}`);
  console.error(`actual canonical sha256:   ${hash(actual)}`);
  process.exit(1);
}
console.log(`PASS: native privacy manifest matches expected inventory (${hash(actual)})`);
NODE
