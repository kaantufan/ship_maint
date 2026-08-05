#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "Usage: $0 --artifact FILE --platform ios|android --version VERSION --build-number NUMBER --builder-id ID --workflow NAME --run-id ID --sbom FILE --output FILE [--verified-proof FILE]" >&2
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
ARTIFACT=""
PLATFORM=""
VERSION=""
BUILD_NUMBER=""
BUILDER_ID=""
WORKFLOW=""
RUN_ID=""
SBOM=""
OUTPUT=""
VERIFIED_PROOF=""

while (($#)); do
  case "$1" in
    --artifact) ARTIFACT="${2:-}"; shift 2 ;;
    --platform) PLATFORM="${2:-}"; shift 2 ;;
    --version) VERSION="${2:-}"; shift 2 ;;
    --build-number) BUILD_NUMBER="${2:-}"; shift 2 ;;
    --builder-id) BUILDER_ID="${2:-}"; shift 2 ;;
    --workflow) WORKFLOW="${2:-}"; shift 2 ;;
    --run-id) RUN_ID="${2:-}"; shift 2 ;;
    --sbom) SBOM="${2:-}"; shift 2 ;;
    --output) OUTPUT="${2:-}"; shift 2 ;;
    --verified-proof) VERIFIED_PROOF="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage; exit 2 ;;
  esac
done

for value in "$ARTIFACT" "$PLATFORM" "$VERSION" "$BUILD_NUMBER" "$BUILDER_ID" "$WORKFLOW" "$RUN_ID" "$SBOM" "$OUTPUT"; do
  if [[ -z "$value" ]]; then usage; exit 2; fi
done
if [[ "$PLATFORM" != "ios" && "$PLATFORM" != "android" ]]; then
  echo "FAIL: --platform must be ios or android" >&2
  exit 2
fi

EXPECTED_PRIVACY="$REPO_ROOT/docs/mobile-v1/privacy/PrivacyInfo.expected.xcprivacy"
NATIVE_PRIVACY="$REPO_ROOT/mobile/ios/NerythCMMS/PrivacyInfo.xcprivacy"
STORE_METADATA="$REPO_ROOT/docs/mobile-v1/store/metadata.json"
LOCK_ROOT="$REPO_ROOT/package-lock.json"
LOCK_MOBILE="$REPO_ROOT/mobile/package-lock.json"

for path in "$ARTIFACT" "$SBOM" "$EXPECTED_PRIVACY" "$NATIVE_PRIVACY" "$STORE_METADATA" "$LOCK_ROOT" "$LOCK_MOBILE"; do
  if [[ ! -f "$path" || ! -s "$path" ]]; then
    echo "FAIL: required non-empty file is missing: $path" >&2
    exit 1
  fi
done
if [[ -n "$VERIFIED_PROOF" && ( ! -f "$VERIFIED_PROOF" || ! -s "$VERIFIED_PROOF" ) ]]; then
  echo "FAIL: verified proof is missing or empty: $VERIFIED_PROOF" >&2
  exit 1
fi

ATT_COMMIT="$(git -C "$REPO_ROOT" rev-parse HEAD)"
ATT_REPOSITORY="$(git -C "$REPO_ROOT" remote get-url origin 2>/dev/null || echo local-unconfigured-repository)"
if [[ -n "$(git -C "$REPO_ROOT" status --porcelain --untracked-files=no)" ]]; then
  ATT_TREE_STATE="DIRTY"
else
  ATT_TREE_STATE="CLEAN"
fi
if [[ -n "$VERIFIED_PROOF" && "$ATT_TREE_STATE" == "CLEAN" ]]; then
  ATT_RECORD_STATE="VERIFIED_SIGNED_ATTESTATION"
  ATT_VERIFICATION_STATE="VERIFIED"
else
  ATT_RECORD_STATE="UNSIGNED_DRAFT"
  ATT_VERIFICATION_STATE="NOT_VERIFIED"
fi

export ATT_ARTIFACT="$ARTIFACT" ATT_PLATFORM="$PLATFORM" ATT_VERSION="$VERSION"
export ATT_BUILD_NUMBER="$BUILD_NUMBER" ATT_BUILDER_ID="$BUILDER_ID" ATT_WORKFLOW="$WORKFLOW" ATT_RUN_ID="$RUN_ID"
export ATT_SBOM="$SBOM" ATT_OUTPUT="$OUTPUT" ATT_VERIFIED_PROOF="$VERIFIED_PROOF"
export ATT_EXPECTED_PRIVACY="$EXPECTED_PRIVACY" ATT_NATIVE_PRIVACY="$NATIVE_PRIVACY" ATT_STORE_METADATA="$STORE_METADATA"
export ATT_LOCK_ROOT="$LOCK_ROOT" ATT_LOCK_MOBILE="$LOCK_MOBILE" ATT_COMMIT ATT_REPOSITORY ATT_TREE_STATE
export ATT_RECORD_STATE ATT_VERIFICATION_STATE

node <<'NODE'
const { createHash } = require('node:crypto');
const { basename, dirname, resolve } = require('node:path');
const { mkdirSync, readFileSync, statSync, writeFileSync } = require('node:fs');

const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const digestFile = (path) => ({ path: resolve(path), sha256: digest(path) });
const proof = process.env.ATT_VERIFIED_PROOF ? digestFile(process.env.ATT_VERIFIED_PROOF) : null;
const record = {
  schemaVersion: 1,
  recordState: process.env.ATT_RECORD_STATE,
  subject: {
    name: basename(process.env.ATT_ARTIFACT),
    sizeBytes: statSync(process.env.ATT_ARTIFACT).size,
    sha256: digest(process.env.ATT_ARTIFACT),
  },
  source: {
    repository: process.env.ATT_REPOSITORY,
    commit: process.env.ATT_COMMIT,
    treeState: process.env.ATT_TREE_STATE,
  },
  build: {
    platform: process.env.ATT_PLATFORM,
    version: process.env.ATT_VERSION,
    buildNumber: process.env.ATT_BUILD_NUMBER,
    builderId: process.env.ATT_BUILDER_ID,
    workflow: process.env.ATT_WORKFLOW,
    runId: process.env.ATT_RUN_ID,
    createdAt: new Date().toISOString(),
  },
  inputs: {
    lockfiles: [digestFile(process.env.ATT_LOCK_ROOT), digestFile(process.env.ATT_LOCK_MOBILE)],
    sbom: digestFile(process.env.ATT_SBOM),
    storeMetadata: digestFile(process.env.ATT_STORE_METADATA),
    expectedPrivacyManifest: digestFile(process.env.ATT_EXPECTED_PRIVACY),
    nativePrivacyManifest: digestFile(process.env.ATT_NATIVE_PRIVACY),
  },
  provenance: {
    provider: 'github-artifact-attestation',
    verificationState: process.env.ATT_VERIFICATION_STATE,
    proof,
  },
};
mkdirSync(dirname(resolve(process.env.ATT_OUTPUT)), { recursive: true });
writeFileSync(resolve(process.env.ATT_OUTPUT), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
console.log(`WROTE ${record.recordState}: ${resolve(process.env.ATT_OUTPUT)}`);
console.log(`subject sha256: ${record.subject.sha256}`);
if (record.recordState !== 'VERIFIED_SIGNED_ATTESTATION') {
  console.log('NOTICE: this record is inventory only and does not authorize upload or rollout');
}
NODE
