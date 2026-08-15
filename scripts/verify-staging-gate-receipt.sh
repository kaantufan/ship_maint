#!/bin/bash -p
# Verify a signed production-like staging receipt without mutating external state.

set -euo pipefail
umask 077
PATH=/usr/bin:/bin
export PATH
[[ "$-" == *p* ]] || {
    printf 'STAGING_GATE_RECEIPT_INVALID_RUNTIME: privileged Bash bootstrap is required.\n' >&2
    exit 2
}

bootstrap_fail() {
    printf 'STAGING_GATE_RECEIPT_INVALID_RUNTIME: %s\n' "$1" >&2
    exit 2
}

NODE_BIN='/opt/neryth/bin/node-22.13.0'
NODE_DIGEST_FILE='/opt/neryth/bin/node-22.13.0.sha256'
NODE_OWNER_UID=0
TRUSTED_STAGING_ENGINE_ROOT='/opt/neryth/staging-gate'

trusted_stat() {
    case "$(/usr/bin/uname -s 2>/dev/null)" in
        Darwin) /usr/bin/stat -f '%u:%Lp:%l:%d:%i:%z:%m:%c' -- "$1" 2>/dev/null ;;
        Linux) /usr/bin/stat -c '%u:%a:%h:%d:%i:%s:%Y:%Z' -- "$1" 2>/dev/null ;;
        *) return 1 ;;
    esac
}

secure_ancestor_chain() {
    local current="$1" metadata owner mode
    while true; do
        [ -d "$current" ] && [ ! -L "$current" ] || return 1
        metadata="$(trusted_stat "$current")" || return 1
        IFS=: read -r owner mode _ <<<"$metadata"
        { [ "$owner" = 0 ] || [ "$owner" = "$NODE_OWNER_UID" ]; } || return 1
        [ $((8#$mode & 8#022)) -eq 0 ] || return 1
        [ "$current" != / ] || break
        current="${current%/*}"
        [ -n "$current" ] || current=/
    done
}

secure_node_file() {
    local file="$1" require_executable="$2" parent metadata owner mode links
    [ -f "$file" ] && [ ! -L "$file" ] || return 1
    parent="${file%/*}"
    [ "$(cd -P -- "$parent" 2>/dev/null && pwd)" = "$parent" ] || return 1
    secure_ancestor_chain "$parent" || return 1
    metadata="$(trusted_stat "$file")" || return 1
    IFS=: read -r owner mode links _ <<<"$metadata"
    [ "$owner" = "$NODE_OWNER_UID" ] && [ "$links" = 1 ] || return 1
    [ $((8#$mode & 8#022)) -eq 0 ] || return 1
    if [ "$require_executable" = true ]; then
        [ $((8#$mode & 8#100)) -ne 0 ] || return 1
    fi
}

node_sha256() {
    local output
    if [ -x /usr/bin/shasum ]; then
        output="$(/usr/bin/shasum -a 256 -- "$1" 2>/dev/null)" || return 1
    elif [ -x /usr/bin/sha256sum ]; then
        output="$(/usr/bin/sha256sum -- "$1" 2>/dev/null)" || return 1
    else
        return 1
    fi
    [[ "$output" =~ ^([0-9a-f]{64})[[:space:]] ]] || return 1
    printf '%s' "${BASH_REMATCH[1]}"
}

attest_node_runtime() {
    local expected_digest digest_size before after actual_digest
    secure_node_file "$NODE_BIN" true || return 1
    secure_node_file "$NODE_DIGEST_FILE" false || return 1
    digest_size="$(/usr/bin/wc -c <"$NODE_DIGEST_FILE" 2>/dev/null)" || return 1
    [ "$digest_size" -eq 65 ] || return 1
    expected_digest="$(<"$NODE_DIGEST_FILE")"
    [[ "$expected_digest" =~ ^[0-9a-f]{64}$ ]] || return 1
    before="$(trusted_stat "$NODE_BIN")" || return 1
    actual_digest="$(node_sha256 "$NODE_BIN")" || return 1
    after="$(trusted_stat "$NODE_BIN")" || return 1
    [ "$before" = "$after" ] && [ "$actual_digest" = "$expected_digest" ] || return 1
}

SCRIPT_SOURCE="${BASH_SOURCE[0]}"
case "$SCRIPT_SOURCE" in
    /*) ;;
    *) SCRIPT_SOURCE="${PWD}/${SCRIPT_SOURCE#./}" ;;
esac
[ ! -L "$SCRIPT_SOURCE" ] || bootstrap_fail 'verifier must not be invoked through a symlink.'
SCRIPT_PARENT="${SCRIPT_SOURCE%/*}"
SCRIPT_NAME="${SCRIPT_SOURCE##*/}"
SCRIPT_DIR="$(cd -P -- "$SCRIPT_PARENT" 2>/dev/null && pwd)" \
    || bootstrap_fail 'verifier directory is unavailable.'
[ -f "${SCRIPT_DIR}/${SCRIPT_NAME}" ] && [ ! -L "${SCRIPT_DIR}/${SCRIPT_NAME}" ] \
    || bootstrap_fail 'verifier source identity is unsafe.'
RECEIPT_LIBRARY="${SCRIPT_DIR}/lib/staging-receipt.sh"
VALIDATOR="${SCRIPT_DIR}/lib/verify-staging-receipt.cjs"
CONTRACT="${SCRIPT_DIR}/lib/staging-gate-contract.cjs"
[ "$SCRIPT_DIR" = "$TRUSTED_STAGING_ENGINE_ROOT" ] \
    || bootstrap_fail 'verifier must execute from the exact trusted staging engine root.'
secure_node_file "${SCRIPT_DIR}/${SCRIPT_NAME}" true \
    || bootstrap_fail 'verifier source is not owned by the trusted staging engine identity.'
secure_node_file "$RECEIPT_LIBRARY" false \
    || bootstrap_fail 'receipt library is not owned by the trusted staging engine identity.'
secure_node_file "$VALIDATOR" false \
    || bootstrap_fail 'receipt validator is not owned by the trusted staging engine identity.'
secure_node_file "$CONTRACT" false \
    || bootstrap_fail 'execution contract is not owned by the trusted staging engine identity.'
[ -f "$RECEIPT_LIBRARY" ] && [ ! -L "$RECEIPT_LIBRARY" ] \
    || bootstrap_fail 'receipt library identity is unsafe.'
[ -f "$VALIDATOR" ] && [ ! -L "$VALIDATOR" ] \
    || bootstrap_fail 'receipt validator identity is unsafe.'
[ -f "$CONTRACT" ] && [ ! -L "$CONTRACT" ] \
    || bootstrap_fail 'v6 execution contract identity is unsafe.'
# shellcheck source=scripts/lib/staging-receipt.sh
source "$RECEIPT_LIBRARY"

EXPECTED_SHA=""
RECEIPT=""
SIGNATURE=""
APPROVAL=""
REHEARSAL_MANIFEST=""
APPLICATION_CONFIG=""
IMAGE_MANIFEST=""
DEFINITIONS_MANIFEST=""
DEFINITIONS_ARTIFACT=""
CLEANUP_EVIDENCE=""
ALLOWED_SIGNERS=""
TRUSTED_ALLOWED_SIGNERS='/private/etc/neryth/staging-gate/allowed_signers'
SSH_KEYGEN="/usr/bin/ssh-keygen"
SEEN_OPTIONS='|'

fail_argument() {
    printf 'STAGING_GATE_RECEIPT_INVALID_ARGUMENT: %s\n' "$1" >&2
    exit 2
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --expected-sha|--receipt|--signature|--approval|--rehearsal-manifest|--application-config|--image-manifest|--definitions-manifest|--definitions-artifact|--cleanup-evidence|--allowed-signers)
            [ "$#" -ge 2 ] || fail_argument "$1 requires a value."
            case "$SEEN_OPTIONS" in
                *"|$1|"*) fail_argument "$1 may be supplied only once." ;;
            esac
            SEEN_OPTIONS="${SEEN_OPTIONS}${1}|"
            case "$1" in
                --expected-sha) EXPECTED_SHA="$2" ;;
                --receipt) RECEIPT="$2" ;;
                --signature) SIGNATURE="$2" ;;
                --approval) APPROVAL="$2" ;;
                --rehearsal-manifest) REHEARSAL_MANIFEST="$2" ;;
                --application-config) APPLICATION_CONFIG="$2" ;;
                --image-manifest) IMAGE_MANIFEST="$2" ;;
                --definitions-manifest) DEFINITIONS_MANIFEST="$2" ;;
                --definitions-artifact) DEFINITIONS_ARTIFACT="$2" ;;
                --cleanup-evidence) CLEANUP_EVIDENCE="$2" ;;
                --allowed-signers) ALLOWED_SIGNERS="$2" ;;
            esac
            shift 2
            ;;
        *) fail_argument "Unknown argument: $1" ;;
    esac
done

[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || fail_argument '--expected-sha must be lowercase 40-hex.'
[ -n "$RECEIPT" ] || fail_argument '--receipt is required.'
[ -n "$SIGNATURE" ] || SIGNATURE="${RECEIPT}.sig"
[ -n "$APPROVAL" ] || fail_argument '--approval is required.'
[ -n "$REHEARSAL_MANIFEST" ] || fail_argument '--rehearsal-manifest is required.'
[ -n "$APPLICATION_CONFIG" ] || fail_argument '--application-config is required.'
[ -n "$IMAGE_MANIFEST" ] || fail_argument '--image-manifest is required.'
[ -n "$DEFINITIONS_MANIFEST" ] || fail_argument '--definitions-manifest is required.'
[ -n "$DEFINITIONS_ARTIFACT" ] || fail_argument '--definitions-artifact is required.'
[ -n "$CLEANUP_EVIDENCE" ] || fail_argument '--cleanup-evidence is required.'
[ -n "$ALLOWED_SIGNERS" ] || fail_argument '--allowed-signers is required.'
[ "$ALLOWED_SIGNERS" = "$TRUSTED_ALLOWED_SIGNERS" ] \
    || fail_argument '--allowed-signers must equal the exact trusted path.'
for evidence_path in "$RECEIPT" "$SIGNATURE" "$APPROVAL" "$REHEARSAL_MANIFEST" "$APPLICATION_CONFIG" "$IMAGE_MANIFEST" "$DEFINITIONS_MANIFEST" "$DEFINITIONS_ARTIFACT" "$CLEANUP_EVIDENCE" "$ALLOWED_SIGNERS"; do
    staging_receipt_require_absolute_path "$evidence_path" || fail_argument 'Evidence paths must be absolute.'
done
if ! attest_node_runtime \
    || ! /usr/bin/env -i LANG=C LC_ALL=C PATH=/usr/bin:/bin TZ=UTC \
        "$NODE_BIN" -e 'process.exit(process.versions.node === "22.13.0" ? 0 : 1)' \
        </dev/null >/dev/null 2>&1 \
    || ! attest_node_runtime; then
    fail_argument 'pinned root-owned Node.js 22.13.0 is required and must match its trust digest.'
fi
[ -x "$SSH_KEYGEN" ] || fail_argument 'trusted ssh-keygen is required at /usr/bin/ssh-keygen.'

attest_node_runtime || bootstrap_fail 'pinned Node.js identity changed before execution.'
/usr/bin/env -i LANG=C LC_ALL=C PATH=/usr/bin:/bin TZ=UTC \
    "$NODE_BIN" - "$EXPECTED_SHA" "$RECEIPT" "$SIGNATURE" "$APPROVAL" "$REHEARSAL_MANIFEST" "$APPLICATION_CONFIG" "$IMAGE_MANIFEST" "$DEFINITIONS_MANIFEST" "$DEFINITIONS_ARTIFACT" "$CLEANUP_EVIDENCE" \
    "$ALLOWED_SIGNERS" "$VALIDATOR" "$CONTRACT" "$SSH_KEYGEN" <<'NODE'
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const [
  expectedSha,
  receiptPath,
  signaturePath,
  approvalPath,
  rehearsalManifestPath,
  applicationConfigPath,
  imageManifestPath,
  definitionsManifestPath,
  definitionsArtifactPath,
  cleanupEvidencePath,
  allowedSignersPath,
  validatorPath,
  contractPath,
  sshKeygenPath,
] = process.argv.slice(2);
const verifierUid = typeof process.getuid === 'function' ? BigInt(process.getuid()) : null;

function fail(message) {
  console.error(`STAGING_GATE_RECEIPT_INVALID: ${message}`);
  process.exit(1);
}

function mode(stat) {
  return stat.mode & 0o777n;
}

function lstatOrNull(file) {
  try {
    return fs.lstatSync(file, { bigint: true });
  } catch {
    return null;
  }
}

function requireCanonicalPath(file, label) {
  if (!path.isAbsolute(file) || path.normalize(file) !== file) {
    fail(`${label} path must be absolute and canonical`);
  }
  try {
    if (fs.realpathSync.native(file) !== file) fail(`${label} path must be canonical`);
  } catch {
    fail(`${label} canonical path could not be resolved`);
  }
}

function sameBoundFile(left, right) {
  return Boolean(left && right)
    && left.dev === right.dev
    && left.ino === right.ino
    && left.uid === right.uid
    && left.gid === right.gid
    && left.nlink === right.nlink
    && left.mode === right.mode
    && left.size === right.size
    && left.mtimeNs === right.mtimeNs
    && left.ctimeNs === right.ctimeNs;
}

function requireRegularFile(stat, label) {
  if (!stat || !stat.isFile() || stat.isSymbolicLink()) {
    fail(`${label} must be an absolute regular non-symlink file`);
  }
}

function requirePrivateEvidence(stat, label) {
  requireRegularFile(stat, label);
  if (stat.nlink !== 1n) fail(`${label} must have exactly one link`);
  if (verifierUid === null || stat.uid !== verifierUid || mode(stat) !== 0o600n) {
    fail(`${label} must be owned by the verifier user with mode 0600`);
  }
}

function requireTrustedAllowedSigners(stat, label) {
  requireRegularFile(stat, label);
  if (stat.nlink !== 1n) fail(`${label} must have exactly one link`);
  if (stat.uid !== 0n || (mode(stat) & 0o022n) !== 0n) {
    fail('trusted allowed-signers file must be root-owned and not group/world writable');
  }
}

function readExactBoundedDescriptor(descriptor, expectedSizeBigInt, label) {
  const expectedSize = Number(expectedSizeBigInt);
  if (!Number.isSafeInteger(expectedSize) || expectedSize <= 0) fail(`${label} prebound size is unsafe`);
  const bytes = Buffer.allocUnsafe(expectedSize);
  let offset = 0;
  while (offset < expectedSize) {
    const length = Math.min(64 * 1024, expectedSize - offset);
    const count = fs.readSync(descriptor, bytes, offset, length, offset);
    if (count === 0) break;
    offset += count;
  }
  if (offset !== expectedSize) fail(`${label} byte count changed during read`);
  const probe = Buffer.allocUnsafe(1);
  if (fs.readSync(descriptor, probe, 0, 1, expectedSize) !== 0) {
    fail(`${label} grew beyond its prebound size during read`);
  }
  return bytes;
}

function readBoundFile(file, label, validator, maxBytes) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) fail(`${label} byte bound is invalid`);
  requireCanonicalPath(file, label);
  const before = lstatOrNull(file);
  validator(before, label);
  if (before.size <= 0n || before.size > BigInt(maxBytes)) fail(`${label} size is outside its byte bound`);
  let descriptor;
  let openedBefore;
  let openedAfter;
  let bytes;
  try {
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    openedBefore = fs.fstatSync(descriptor, { bigint: true });
    validator(openedBefore, label);
    if (!sameBoundFile(before, openedBefore)) fail(`${label} inode or mode changed before read`);
    bytes = readExactBoundedDescriptor(descriptor, before.size, label);
    openedAfter = fs.fstatSync(descriptor, { bigint: true });
  } catch (error) {
    if (error && error.code === 'ELOOP') fail(`${label} must not be a symlink`);
    fail(`${label} could not be safely read`);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
  const after = lstatOrNull(file);
  validator(openedAfter, label);
  validator(after, label);
  if (!sameBoundFile(before, openedAfter) || !sameBoundFile(openedAfter, after)) {
    fail(`${label} inode, mode, owner, size, or timestamps changed during readback`);
  }
  if (bytes.length !== Number(before.size)) fail(`${label} byte count changed during read`);
  requireCanonicalPath(file, label);
  return bytes;
}

function validateAllowedSigners(bytes) {
  const text = bytes.toString('utf8');
  if (Buffer.byteLength(text, 'utf8') !== bytes.length || text.includes('\0')) {
    fail('trusted allowed-signers file is not valid text');
  }
  const activeLines = text.split(/\r?\n/).filter((line) => line && !line.startsWith('#'));
  if (activeLines.length === 0 || !activeLines.every((line) => (
    /^neryth-staging-gate ssh-ed25519 [A-Za-z0-9+/]+={0,2}(?: [^\r\n]+)?$/.test(line)
  ))) {
    fail('trusted allowed-signers must contain only the pinned neryth-staging-gate Ed25519 principal contract');
  }
}

const receiptBytes = readBoundFile(receiptPath, 'receipt', requirePrivateEvidence, 256 * 1024);
const signatureBytes = readBoundFile(signaturePath, 'detached SSH signature', requirePrivateEvidence, 64 * 1024);
const approvalBytes = readBoundFile(approvalPath, 'approval', requirePrivateEvidence, 64 * 1024);
const rehearsalManifestBytes = readBoundFile(
  rehearsalManifestPath,
  'rehearsal manifest',
  requirePrivateEvidence,
  1024 * 1024,
);
const applicationConfigBytes = readBoundFile(applicationConfigPath, 'application config', requirePrivateEvidence, 1024 * 1024);
const imageManifestBytes = readBoundFile(imageManifestPath, 'image manifest', requirePrivateEvidence, 256 * 1024);
const definitionsManifestBytes = readBoundFile(definitionsManifestPath, 'definitions manifest', requirePrivateEvidence, 256 * 1024);
const definitionsArtifactBytes = readBoundFile(definitionsArtifactPath, 'definitions artifact', requirePrivateEvidence, 256 * 1024 * 1024);
const cleanupEvidenceBytes = readBoundFile(cleanupEvidencePath, 'cleanup evidence', requirePrivateEvidence, 256 * 1024);
const allowedSignersBytes = readBoundFile(
  allowedSignersPath,
  'trusted allowed-signers file',
  requireTrustedAllowedSigners,
  64 * 1024,
);
validateAllowedSigners(allowedSignersBytes);

let temporaryDirectory;
let signatureVerification;
let signaturePreparationFailed = false;
try {
  temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-staging-gate-verify-'));
  fs.chmodSync(temporaryDirectory, 0o700);
  const safeSignature = path.join(temporaryDirectory, 'receipt.sig');
  const safeAllowedSigners = path.join(temporaryDirectory, 'allowed_signers');
  fs.writeFileSync(safeSignature, signatureBytes, { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(safeAllowedSigners, allowedSignersBytes, { mode: 0o600, flag: 'wx' });
  signatureVerification = spawnSync(
    sshKeygenPath,
    ['-Y', 'verify', '-f', safeAllowedSigners, '-I', 'neryth-staging-gate', '-n', 'neryth-staging-gate', '-s', safeSignature],
    {
      input: receiptBytes,
      encoding: 'utf8',
      env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' },
    },
  );
} catch {
  signaturePreparationFailed = true;
} finally {
  if (temporaryDirectory) fs.rmSync(temporaryDirectory, { recursive: true, force: true });
}
if (signaturePreparationFailed) {
  fail('detached SSH signature could not be safely prepared for verification');
}
if (signatureVerification.error || signatureVerification.status !== 0) {
  fail('detached SSH signature did not verify against the trusted allowed-signers contract');
}

let result;
try {
  const receiptCandidate = JSON.parse(receiptBytes.toString('utf8'));
  const { loadExecutionContract } = require(contractPath);
  const executionContract = loadExecutionContract({
    approvalPath,
    rehearsalManifestPath,
    expectedSha,
    runId: receiptCandidate.runId,
    expectedSharedCorePath: path.join(path.dirname(contractPath), 'staging-adapter-runtime.cjs'),
    expectedCoreDependencyPaths: {
      contract: contractPath,
      receiptVerifier: validatorPath,
      journal: path.join(path.dirname(contractPath), 'staging-transaction-journal.cjs'),
    },
    expectedAllowedSignersPath: allowedSignersPath,
    environment: {},
  });
  const explicitBindings = [
    ['approval', executionContract.approval.path, approvalPath],
    ['rehearsal manifest', executionContract.manifest.path, rehearsalManifestPath],
    ['application config', executionContract.runtime.applicationConfig.path, applicationConfigPath],
    ['image manifest', executionContract.image.path, imageManifestPath],
    ['definitions manifest', executionContract.image.definitions.path, definitionsManifestPath],
    ['definitions artifact', executionContract.image.definitionsArtifact.path, definitionsArtifactPath],
  ];
  for (const [label, contractedPath, explicitPath] of explicitBindings) {
    if (contractedPath !== explicitPath) throw new Error(`${label} path does not match the validated v6 execution contract`);
  }
  const { validateStagingReceipt } = require(validatorPath);
  result = validateStagingReceipt({
    receiptBytes,
    approvalBytes,
    rehearsalManifestBytes,
    applicationConfigBytes,
    imageManifestBytes,
    definitionsManifestBytes,
    definitionsArtifactPath,
    definitionsArtifactBytes,
    cleanupEvidenceBytes,
    executionContract,
    expectedSha,
  });
} catch (error) {
  fail(error instanceof Error ? error.message : 'receipt validation failed');
}
console.log(
  `STAGING_GATE_RECEIPT_VALID sourceSha=${result.sourceSha} runId=${result.runId} ageSeconds=${result.ageSeconds}`,
);
NODE
