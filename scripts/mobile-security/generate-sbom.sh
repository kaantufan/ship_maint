#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 OUTPUT.cdx.json" >&2
  exit 2
fi
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
OUTPUT="$1"
if [[ -e "$OUTPUT" || -L "$OUTPUT" ]]; then
  echo "FAIL: SBOM output must be a new non-symlink path" >&2
  exit 2
fi
NPM_VERSION="$(npm --version)"
if [[ "$NPM_VERSION" != "10.9.2" ]]; then
  echo "FAIL: SBOM generation requires npm 10.9.2 (found $NPM_VERSION); invoke with an explicitly pinned npm 10.9.2" >&2
  exit 2
fi
mkdir -p "$(dirname "$OUTPUT")"
SBOM_RAW="$(mktemp "$(dirname "$OUTPUT")/.mobile-sbom-raw.XXXXXX")"
SBOM_TEMP="$(mktemp "$(dirname "$OUTPUT")/.mobile-sbom.XXXXXX")"
trap 'rm -f "$SBOM_RAW" "$SBOM_TEMP"' EXIT

npm --prefix "$REPO_ROOT/mobile" sbom --sbom-format cyclonedx >"$SBOM_RAW"
node "$SCRIPT_DIR/normalize-sbom.mjs" "$SBOM_RAW" >"$SBOM_TEMP"
node "$SCRIPT_DIR/validate-sbom.mjs" "$SBOM_TEMP"
mv "$SBOM_TEMP" "$OUTPUT"
rm -f "$SBOM_RAW"
trap - EXIT
chmod 600 "$OUTPUT"
echo "WROTE CycloneDX SBOM: $OUTPUT"
