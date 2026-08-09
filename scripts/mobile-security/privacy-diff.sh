#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
EXPECTED="${1:-$REPO_ROOT/docs/mobile-v1/privacy/PrivacyInfo.expected.xcprivacy}"
ACTUAL="${2:-$REPO_ROOT/mobile/ios/NerythCMMS/PrivacyInfo.xcprivacy}"

for manifest_path in "$EXPECTED" "$ACTUAL"; do
  if [[ ! -f "$manifest_path" || ! -s "$manifest_path" || -L "$manifest_path" ]]; then
    echo "FAIL: privacy manifest must be a non-empty regular non-symlink file: $manifest_path" >&2
    exit 1
  fi
done

if command -v plutil >/dev/null 2>&1; then
  plutil -lint "$EXPECTED" >/dev/null
  plutil -lint "$ACTUAL" >/dev/null
fi

export PRIVACY_EXPECTED_PLIST="$EXPECTED"
export PRIVACY_ACTUAL_PLIST="$ACTUAL"
export PRIVACY_MOBILE_PACKAGE="$REPO_ROOT/mobile/package.json"
node <<'NODE'
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');

const requireFromMobile = createRequire(process.env.PRIVACY_MOBILE_PACKAGE);
const plistModule = requireFromMobile('@expo/plist');
const plist = plistModule.default ?? plistModule;
const parseManifest = (file) => {
  try {
    return plist.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    console.error(`FAIL: invalid privacy manifest ${file}: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
};
const expected = parseManifest(process.env.PRIVACY_EXPECTED_PLIST);
const actual = parseManifest(process.env.PRIVACY_ACTUAL_PLIST);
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
