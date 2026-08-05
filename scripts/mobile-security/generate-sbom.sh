#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 OUTPUT.cdx.json" >&2
  exit 2
fi
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
OUTPUT="$1"
SBOM_TEMP="$(mktemp)"
trap 'rm -f "$SBOM_TEMP"' EXIT

npm sbom --prefix "$REPO_ROOT/mobile" --sbom-format cyclonedx >"$SBOM_TEMP"
export SBOM_TEMP
node <<'NODE'
const { readFileSync } = require('node:fs');
const sbom = JSON.parse(readFileSync(process.env.SBOM_TEMP, 'utf8'));
if (sbom.bomFormat !== 'CycloneDX' || !Array.isArray(sbom.components) || sbom.components.length === 0) {
  console.error('FAIL: npm did not produce a non-empty CycloneDX SBOM');
  process.exit(1);
}
NODE
mkdir -p "$(dirname "$OUTPUT")"
mv "$SBOM_TEMP" "$OUTPUT"
trap - EXIT
chmod 600 "$OUTPUT"
echo "WROTE CycloneDX SBOM: $OUTPUT"
