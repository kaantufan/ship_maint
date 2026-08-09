#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "Usage: $0 --artifact FILE --platform ios|android --version VERSION --build-number NUMBER --builder-id ID --workflow NAME --run-id ID --sbom FILE --output FILE [--verify-repo OWNER/REPO --signer-workflow OWNER/REPO/.github/workflows/FILE --source-ref REF --proof-output FILE]" >&2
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
VERIFY_REPO=""
SIGNER_WORKFLOW=""
SOURCE_REF=""
PROOF_OUTPUT=""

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
    --verify-repo) VERIFY_REPO="${2:-}"; shift 2 ;;
    --signer-workflow) SIGNER_WORKFLOW="${2:-}"; shift 2 ;;
    --source-ref) SOURCE_REF="${2:-}"; shift 2 ;;
    --proof-output) PROOF_OUTPUT="${2:-}"; shift 2 ;;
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

mkdir -p "$(dirname "$OUTPUT")"
if [[ -n "$PROOF_OUTPUT" ]]; then mkdir -p "$(dirname "$PROOF_OUTPUT")"; fi
export ATT_PATH_ARTIFACT="$ARTIFACT" ATT_PATH_SBOM="$SBOM" ATT_PATH_OUTPUT="$OUTPUT" ATT_PATH_PROOF="$PROOF_OUTPUT"
node <<'NODE'
const { existsSync, lstatSync, realpathSync } = require('node:fs');
const { dirname, relative, resolve } = require('node:path');
const inputs = [process.env.ATT_PATH_ARTIFACT, process.env.ATT_PATH_SBOM];
for (const path of inputs) {
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) {
    console.error('FAIL: artifact and SBOM paths must not be symbolic links');
    process.exit(2);
  }
}
for (const path of [process.env.ATT_PATH_OUTPUT, process.env.ATT_PATH_PROOF].filter(Boolean)) {
  if (existsSync(path)) {
    console.error('FAIL: record and proof outputs must be new paths');
    process.exit(2);
  }
}
const recordDirectory = realpathSync(dirname(resolve(process.env.ATT_PATH_OUTPUT)));
const sbom = realpathSync(process.env.ATT_PATH_SBOM);
const proof = process.env.ATT_PATH_PROOF ? resolve(process.env.ATT_PATH_PROOF) : null;
for (const [label, path] of [['SBOM', sbom], ...(proof ? [['proof', proof]] : [])]) {
  const logical = relative(recordDirectory, path);
  if (!logical || logical.startsWith('..') || resolve(recordDirectory, logical) !== path) {
    console.error(`FAIL: ${label} must be retained inside the record evidence directory`);
    process.exit(2);
  }
}
const paths = [realpathSync(process.env.ATT_PATH_ARTIFACT), sbom, resolve(process.env.ATT_PATH_OUTPUT), ...(proof ? [proof] : [])];
if (new Set(paths).size !== paths.length) {
  console.error('FAIL: artifact, SBOM, record output, and proof output paths must be distinct');
  process.exit(2);
}
NODE

EXPECTED_PRIVACY="$REPO_ROOT/docs/mobile-v1/privacy/PrivacyInfo.expected.xcprivacy"
NATIVE_PRIVACY="$REPO_ROOT/mobile/ios/NerythCMMS/PrivacyInfo.xcprivacy"
STORE_METADATA="$REPO_ROOT/docs/mobile-v1/store/metadata.json"
LOCK_ROOT="$REPO_ROOT/package-lock.json"
LOCK_SHARED="$REPO_ROOT/shared/package-lock.json"
LOCK_MOBILE="$REPO_ROOT/mobile/package-lock.json"

for path in "$ARTIFACT" "$SBOM" "$EXPECTED_PRIVACY" "$NATIVE_PRIVACY" "$STORE_METADATA" "$LOCK_ROOT" "$LOCK_SHARED" "$LOCK_MOBILE"; do
  if [[ ! -f "$path" || ! -s "$path" ]]; then
    echo "FAIL: required non-empty file is missing: $path" >&2
    exit 1
  fi
done
node "$SCRIPT_DIR/validate-sbom.mjs" "$SBOM"
ATT_COMMIT="$(git -C "$REPO_ROOT" rev-parse HEAD)"
ATT_REPOSITORY="$(git -C "$REPO_ROOT" remote get-url origin 2>/dev/null || echo local-unconfigured-repository)"
if [[ -n "$(git -C "$REPO_ROOT" status --porcelain --untracked-files=all)" ]]; then
  ATT_TREE_STATE="DIRTY"
else
  ATT_TREE_STATE="CLEAN"
fi
ATT_RECORD_STATE="UNSIGNED_DRAFT"
ATT_VERIFICATION_STATE="NOT_VERIFIED"
ATT_PROVENANCE_PROVIDER="none"
VERIFIED_PROOF=""

verification_values=("$VERIFY_REPO" "$SIGNER_WORKFLOW" "$SOURCE_REF" "$PROOF_OUTPUT")
verification_count=0
for verification_value in "${verification_values[@]}"; do
  if [[ -n "$verification_value" ]]; then
    verification_count=$((verification_count + 1))
  fi
done
if (( verification_count > 0 && verification_count < 4 )); then
  echo "FAIL: verified mode requires --verify-repo, --signer-workflow, --source-ref, and --proof-output together" >&2
  exit 2
fi

if (( verification_count == 4 )); then
  if [[ "$ATT_TREE_STATE" != "CLEAN" ]]; then
    echo "FAIL: verified attestation requires a clean tracked and unignored worktree" >&2
    exit 1
  fi
  if [[ ! "$VERIFY_REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
    echo "FAIL: --verify-repo must be OWNER/REPO" >&2
    exit 2
  fi
  if [[ ! "$SIGNER_WORKFLOW" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/[.]github/workflows/[A-Za-z0-9_.-]+$ ]]; then
    echo "FAIL: --signer-workflow must identify an exact repository workflow path" >&2
    exit 2
  fi
  if [[ ! "$SOURCE_REF" =~ ^refs/(heads|tags)/[^[:space:]]+$ ]]; then
    echo "FAIL: --source-ref must be an exact refs/heads/* or refs/tags/* value" >&2
    exit 2
  fi
  if ! command -v gh >/dev/null 2>&1; then
    echo "FAIL: verified mode requires GitHub CLI with attestation support" >&2
    exit 1
  fi
  if [[ -e "$OUTPUT" || -L "$OUTPUT" || -e "$PROOF_OUTPUT" || -L "$PROOF_OUTPUT" ]]; then
    echo "FAIL: verified record and proof outputs must be new non-symlink paths" >&2
    exit 1
  fi
  "$SCRIPT_DIR/privacy-diff.sh"

  ATT_TEMP_DIR="$(mktemp -d)"
  trap 'rm -rf -- "$ATT_TEMP_DIR"' EXIT
  ATT_ARTIFACT_SNAPSHOT="$ATT_TEMP_DIR/artifact.snapshot"
  ATT_SBOM_SNAPSHOT="$ATT_TEMP_DIR/sbom.snapshot.json"
  ATT_ARTIFACT_VERIFICATION_TEMP="$ATT_TEMP_DIR/github-artifact-verification.json"
  ATT_SBOM_VERIFICATION_TEMP="$ATT_TEMP_DIR/github-sbom-verification.json"
  ATT_VERIFICATION_TEMP="$ATT_TEMP_DIR/github-verification-bundle.json"
  ATT_ARTIFACT_PRE_SHA="$(shasum -a 256 "$ARTIFACT" | awk '{print $1}')"
  ATT_SBOM_PRE_SHA="$(shasum -a 256 "$SBOM" | awk '{print $1}')"
  install -m 400 "$ARTIFACT" "$ATT_ARTIFACT_SNAPSHOT"
  install -m 400 "$SBOM" "$ATT_SBOM_SNAPSHOT"
  if [[ "$(shasum -a 256 "$ATT_ARTIFACT_SNAPSHOT" | awk '{print $1}')" != "$ATT_ARTIFACT_PRE_SHA" || "$(shasum -a 256 "$ATT_SBOM_SNAPSHOT" | awk '{print $1}')" != "$ATT_SBOM_PRE_SHA" ]]; then
    echo "FAIL: artifact or SBOM changed while creating the verification snapshot" >&2
    exit 1
  fi
  gh attestation verify "$ATT_ARTIFACT_SNAPSHOT" \
    --repo "$VERIFY_REPO" \
    --signer-workflow "$SIGNER_WORKFLOW" \
    --source-ref "$SOURCE_REF" \
    --source-digest "$ATT_COMMIT" \
    --deny-self-hosted-runners \
    --predicate-type "https://slsa.dev/provenance/v1" \
    --format json >"$ATT_ARTIFACT_VERIFICATION_TEMP"
  gh attestation verify "$ATT_SBOM_SNAPSHOT" \
    --repo "$VERIFY_REPO" \
    --signer-workflow "$SIGNER_WORKFLOW" \
    --source-ref "$SOURCE_REF" \
    --source-digest "$ATT_COMMIT" \
    --deny-self-hosted-runners \
    --predicate-type "https://slsa.dev/provenance/v1" \
    --format json >"$ATT_SBOM_VERIFICATION_TEMP"

  export ATT_ARTIFACT_VERIFICATION_TEMP ATT_SBOM_VERIFICATION_TEMP ATT_ARTIFACT_SNAPSHOT ATT_SBOM_SNAPSHOT ATT_VERIFICATION_TEMP
  node <<'NODE'
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const verify = (evidencePath, subjectPath, label) => {
  const digest = createHash('sha256').update(readFileSync(subjectPath)).digest('hex');
  const results = JSON.parse(readFileSync(evidencePath, 'utf8'));
  if (!Array.isArray(results) || results.length === 0) throw new Error(`GitHub returned no verified ${label} attestations`);
  const matched = results.some((result) => {
    const statement = result?.verificationResult?.statement;
    return statement?.predicateType === 'https://slsa.dev/provenance/v1'
      && Array.isArray(statement.subject)
      && statement.subject.some((subject) => subject?.digest?.sha256 === digest);
  });
  if (!matched) throw new Error(`Verified attestation does not bind the exact ${label} SHA-256`);
  return results;
};
const artifactVerification = verify(process.env.ATT_ARTIFACT_VERIFICATION_TEMP, process.env.ATT_ARTIFACT_SNAPSHOT, 'artifact');
const sbomVerification = verify(process.env.ATT_SBOM_VERIFICATION_TEMP, process.env.ATT_SBOM_SNAPSHOT, 'SBOM');
writeFileSync(process.env.ATT_VERIFICATION_TEMP, `${JSON.stringify({ artifactVerification, sbomVerification })}\n`, { mode: 0o600 });
NODE

  if [[ "$(shasum -a 256 "$ARTIFACT" | awk '{print $1}')" != "$ATT_ARTIFACT_PRE_SHA" || "$(shasum -a 256 "$SBOM" | awk '{print $1}')" != "$ATT_SBOM_PRE_SHA" ]]; then
    echo "FAIL: artifact or SBOM changed after cryptographic verification" >&2
    exit 1
  fi

  mkdir -p "$(dirname "$PROOF_OUTPUT")"
  install -m 600 "$ATT_VERIFICATION_TEMP" "$PROOF_OUTPUT"
  VERIFIED_PROOF="$PROOF_OUTPUT"
  ATT_RECORD_STATE="VERIFIED_SIGNED_ATTESTATION"
  ATT_VERIFICATION_STATE="VERIFIED"
  ATT_PROVENANCE_PROVIDER="github-artifact-attestation"
fi

export ATT_ARTIFACT="$ARTIFACT" ATT_PLATFORM="$PLATFORM" ATT_VERSION="$VERSION"
export ATT_BUILD_NUMBER="$BUILD_NUMBER" ATT_BUILDER_ID="$BUILDER_ID" ATT_WORKFLOW="$WORKFLOW" ATT_RUN_ID="$RUN_ID"
export ATT_SBOM="$SBOM" ATT_OUTPUT="$OUTPUT" ATT_VERIFIED_PROOF="$VERIFIED_PROOF"
export ATT_EXPECTED_PRIVACY="$EXPECTED_PRIVACY" ATT_NATIVE_PRIVACY="$NATIVE_PRIVACY" ATT_STORE_METADATA="$STORE_METADATA"
export ATT_LOCK_ROOT="$LOCK_ROOT" ATT_LOCK_SHARED="$LOCK_SHARED" ATT_LOCK_MOBILE="$LOCK_MOBILE" ATT_COMMIT ATT_REPOSITORY ATT_TREE_STATE
export ATT_RECORD_STATE ATT_VERIFICATION_STATE ATT_PROVENANCE_PROVIDER VERIFY_REPO SIGNER_WORKFLOW SOURCE_REF
export ATT_VERIFIED_ARTIFACT_SHA="${ATT_ARTIFACT_PRE_SHA:-}" ATT_VERIFIED_SBOM_SHA="${ATT_SBOM_PRE_SHA:-}"

node <<'NODE'
const { createHash } = require('node:crypto');
const { basename, dirname, relative, resolve } = require('node:path');
const { mkdirSync, readFileSync, statSync, writeFileSync } = require('node:fs');

const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const recordDirectory = dirname(resolve(process.env.ATT_OUTPUT));
const repoFile = (logicalPath, actualPath) => ({ path: logicalPath, sha256: digest(actualPath) });
const bundleFile = (path) => {
  const logicalPath = relative(recordDirectory, resolve(path));
  if (!logicalPath || logicalPath.startsWith('..') || resolve(recordDirectory, logicalPath) !== resolve(path)) {
    throw new Error('SBOM and proof must be retained inside the record evidence directory');
  }
  return { path: logicalPath, sha256: digest(path) };
};
const proof = process.env.ATT_VERIFIED_PROOF ? bundleFile(process.env.ATT_VERIFIED_PROOF) : null;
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
    verificationState: 'UNVERIFIED_LABELS',
    platform: process.env.ATT_PLATFORM,
    version: process.env.ATT_VERSION,
    buildNumber: process.env.ATT_BUILD_NUMBER,
    builderId: process.env.ATT_BUILDER_ID,
    workflow: process.env.ATT_WORKFLOW,
    runId: process.env.ATT_RUN_ID,
    createdAt: new Date().toISOString(),
  },
  inputs: {
    lockfiles: [
      repoFile('package-lock.json', process.env.ATT_LOCK_ROOT),
      repoFile('shared/package-lock.json', process.env.ATT_LOCK_SHARED),
      repoFile('mobile/package-lock.json', process.env.ATT_LOCK_MOBILE),
    ],
    sbom: bundleFile(process.env.ATT_SBOM),
    storeMetadata: repoFile('docs/mobile-v1/store/metadata.json', process.env.ATT_STORE_METADATA),
    expectedPrivacyManifest: repoFile('docs/mobile-v1/privacy/PrivacyInfo.expected.xcprivacy', process.env.ATT_EXPECTED_PRIVACY),
    nativePrivacyManifest: repoFile('mobile/ios/NerythCMMS/PrivacyInfo.xcprivacy', process.env.ATT_NATIVE_PRIVACY),
  },
  provenance: {
    provider: process.env.ATT_PROVENANCE_PROVIDER,
    verificationState: process.env.ATT_VERIFICATION_STATE,
    proof,
    policy: proof ? {
      repository: process.env.VERIFY_REPO,
      signerWorkflow: process.env.SIGNER_WORKFLOW,
      sourceRef: process.env.SOURCE_REF,
      sourceDigest: process.env.ATT_COMMIT,
      predicateType: 'https://slsa.dev/provenance/v1',
      denySelfHostedRunners: true,
    } : null,
  },
};
if (process.env.ATT_VERIFIED_ARTIFACT_SHA && record.subject.sha256 !== process.env.ATT_VERIFIED_ARTIFACT_SHA) throw new Error('artifact changed after verified snapshot');
if (process.env.ATT_VERIFIED_SBOM_SHA && record.inputs.sbom.sha256 !== process.env.ATT_VERIFIED_SBOM_SHA) throw new Error('SBOM changed after verified snapshot');
mkdirSync(dirname(resolve(process.env.ATT_OUTPUT)), { recursive: true });
writeFileSync(resolve(process.env.ATT_OUTPUT), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
console.log(`WROTE ${record.recordState}: ${resolve(process.env.ATT_OUTPUT)}`);
console.log(`subject sha256: ${record.subject.sha256}`);
if (record.recordState !== 'VERIFIED_SIGNED_ATTESTATION') {
  console.log('NOTICE: this record is inventory only and does not authorize upload or rollout');
}
NODE

if [[ "$ATT_RECORD_STATE" == "VERIFIED_SIGNED_ATTESTATION" ]]; then
  node "$SCRIPT_DIR/validate-artifact-attestation.mjs" "$OUTPUT" "$ARTIFACT" \
    --verify-repo "$VERIFY_REPO" \
    --signer-workflow "$SIGNER_WORKFLOW" \
    --source-ref "$SOURCE_REF"
fi
