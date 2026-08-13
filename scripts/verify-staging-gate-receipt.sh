#!/usr/bin/env bash
# Verify a signed production-like staging receipt without mutating external state.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib/staging-receipt.sh
source "${SCRIPT_DIR}/lib/staging-receipt.sh"

EXPECTED_SHA=""
RECEIPT=""
SIGNATURE=""
APPROVAL=""
IMAGE_MANIFEST=""
ALLOWED_SIGNERS=""

fail_argument() {
    printf 'STAGING_GATE_RECEIPT_INVALID_ARGUMENT: %s\n' "$1" >&2
    exit 2
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --expected-sha|--receipt|--signature|--approval|--image-manifest|--allowed-signers)
            [ "$#" -ge 2 ] || fail_argument "$1 requires a value."
            case "$1" in
                --expected-sha) EXPECTED_SHA="$2" ;;
                --receipt) RECEIPT="$2" ;;
                --signature) SIGNATURE="$2" ;;
                --approval) APPROVAL="$2" ;;
                --image-manifest) IMAGE_MANIFEST="$2" ;;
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
[ -n "$IMAGE_MANIFEST" ] || fail_argument '--image-manifest is required.'
[ -n "$ALLOWED_SIGNERS" ] || fail_argument '--allowed-signers is required.'
for evidence_path in "$RECEIPT" "$SIGNATURE" "$APPROVAL" "$IMAGE_MANIFEST" "$ALLOWED_SIGNERS"; do
    staging_receipt_require_absolute_path "$evidence_path" || fail_argument 'Evidence paths must be absolute.'
done
command -v node >/dev/null 2>&1 || fail_argument 'Node.js is required.'
command -v ssh-keygen >/dev/null 2>&1 || fail_argument 'ssh-keygen is required.'

node - "$EXPECTED_SHA" "$RECEIPT" "$SIGNATURE" "$APPROVAL" "$IMAGE_MANIFEST" \
    "$ALLOWED_SIGNERS" "${SCRIPT_DIR}/lib/verify-staging-receipt.cjs" <<'NODE'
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
  imageManifestPath,
  allowedSignersPath,
  validatorPath,
] = process.argv.slice(2);
const verifierUid = typeof process.getuid === 'function' ? process.getuid() : null;

function fail(message) {
  console.error(`STAGING_GATE_RECEIPT_INVALID: ${message}`);
  process.exit(1);
}

function mode(stat) {
  return stat.mode & 0o777;
}

function lstatOrNull(file) {
  try {
    return fs.lstatSync(file);
  } catch {
    return null;
  }
}

function sameBoundFile(left, right) {
  return Boolean(left && right)
    && left.dev === right.dev
    && left.ino === right.ino
    && left.uid === right.uid
    && left.gid === right.gid
    && left.nlink === right.nlink
    && mode(left) === mode(right)
    && left.size === right.size
    && left.mtimeMs === right.mtimeMs
    && left.ctimeMs === right.ctimeMs;
}

function requireRegularFile(stat, label) {
  if (!stat || !stat.isFile() || stat.isSymbolicLink()) {
    fail(`${label} must be an absolute regular non-symlink file`);
  }
}

function requirePrivateEvidence(stat, label) {
  requireRegularFile(stat, label);
  if (verifierUid === null || stat.uid !== verifierUid || mode(stat) !== 0o600) {
    fail(`${label} must be owned by the verifier user with mode 0600`);
  }
}

function requireTrustedAllowedSigners(stat, label) {
  requireRegularFile(stat, label);
  if (stat.uid !== 0 || (mode(stat) & 0o022) !== 0) {
    fail('trusted allowed-signers file must be root-owned and not group/world writable');
  }
}

function readBoundFile(file, label, validator) {
  if (!path.isAbsolute(file)) fail(`${label} path must be absolute`);
  const before = lstatOrNull(file);
  validator(before, label);
  let descriptor;
  let openedBefore;
  let openedAfter;
  let bytes;
  try {
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    openedBefore = fs.fstatSync(descriptor);
    validator(openedBefore, label);
    if (!sameBoundFile(before, openedBefore)) fail(`${label} inode or mode changed before read`);
    bytes = fs.readFileSync(descriptor);
    openedAfter = fs.fstatSync(descriptor);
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

const receiptBytes = readBoundFile(receiptPath, 'receipt', requirePrivateEvidence);
const signatureBytes = readBoundFile(signaturePath, 'detached SSH signature', requirePrivateEvidence);
const approvalBytes = readBoundFile(approvalPath, 'approval', requirePrivateEvidence);
const imageManifestBytes = readBoundFile(imageManifestPath, 'image manifest', requirePrivateEvidence);
const allowedSignersBytes = readBoundFile(
  allowedSignersPath,
  'trusted allowed-signers file',
  requireTrustedAllowedSigners,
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
    'ssh-keygen',
    ['-Y', 'verify', '-f', safeAllowedSigners, '-I', 'neryth-staging-gate', '-n', 'neryth-staging-gate', '-s', safeSignature],
    { input: receiptBytes, encoding: 'utf8' },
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
  const { validateStagingReceipt } = require(validatorPath);
  result = validateStagingReceipt({
    receiptBytes,
    approvalBytes,
    imageManifestBytes,
    expectedSha,
  });
} catch (error) {
  fail(error instanceof Error ? error.message : 'receipt validation failed');
}
console.log(
  `STAGING_GATE_RECEIPT_VALID sourceSha=${result.sourceSha} runId=${result.runId} ageSeconds=${result.ageSeconds}`,
);
NODE
