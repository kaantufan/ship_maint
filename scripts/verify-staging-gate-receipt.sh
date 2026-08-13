#!/usr/bin/env bash
# Verify a signed production-like staging receipt without mutating external state.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib/staging-receipt.sh
source "${SCRIPT_DIR}/lib/staging-receipt.sh"

readonly TEST_SENTINEL='NERYTH_STAGING_GATE_VERIFIER_TEST_ONLY'
EXPECTED_SHA=""
RECEIPT=""
SIGNATURE=""
ALLOWED_SIGNERS=""
IMAGE_MANIFEST=""
TEST_MODE=false

fail_argument() {
    printf 'STAGING_GATE_RECEIPT_INVALID_ARGUMENT: %s\n' "$1" >&2
    exit 2
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --expected-sha|--receipt|--signature|--allowed-signers|--test-allowed-signers|--image-manifest)
            [ "$#" -ge 2 ] || fail_argument "$1 requires a value."
            case "$1" in
                --expected-sha) EXPECTED_SHA="$2" ;;
                --receipt) RECEIPT="$2" ;;
                --signature) SIGNATURE="$2" ;;
                --allowed-signers)
                    [ -z "$ALLOWED_SIGNERS" ] || fail_argument 'Allowed-signers input was supplied more than once.'
                    ALLOWED_SIGNERS="$2"
                    ;;
                --test-allowed-signers)
                    [ -z "$ALLOWED_SIGNERS" ] || fail_argument 'Allowed-signers input was supplied more than once.'
                    [ "${NERYTH_STAGING_GATE_TEST_SENTINEL:-}" = "$TEST_SENTINEL" ] ||
                        fail_argument '--test-allowed-signers requires the disposable verifier test sentinel.'
                    ALLOWED_SIGNERS="$2"
                    TEST_MODE=true
                    ;;
                --image-manifest) IMAGE_MANIFEST="$2" ;;
            esac
            shift 2
            ;;
        *) fail_argument "Unknown argument: $1" ;;
    esac
done

[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || fail_argument '--expected-sha must be lowercase 40-hex.'
[ -n "$RECEIPT" ] || fail_argument '--receipt is required.'
[ -n "$SIGNATURE" ] || SIGNATURE="${RECEIPT}.sig"
[ -n "$ALLOWED_SIGNERS" ] || fail_argument '--allowed-signers is required.'
for evidence_path in "$RECEIPT" "$SIGNATURE" "$ALLOWED_SIGNERS"; do
    staging_receipt_require_absolute_path "$evidence_path" || fail_argument 'Evidence paths must be absolute.'
done
if [ -n "$IMAGE_MANIFEST" ]; then
    staging_receipt_require_absolute_path "$IMAGE_MANIFEST" || fail_argument 'Image manifest path must be absolute.'
fi
command -v node >/dev/null 2>&1 || fail_argument 'Node.js is required.'
command -v ssh-keygen >/dev/null 2>&1 || fail_argument 'ssh-keygen is required.'

node - "$EXPECTED_SHA" "$RECEIPT" "$SIGNATURE" "$ALLOWED_SIGNERS" "$IMAGE_MANIFEST" "$TEST_MODE" <<'NODE'
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const [expectedSha, receiptPath, signaturePath, allowedSignersPath, imageManifestPath, testMode] = process.argv.slice(2);
const RECEIPT_OWNER_UID = typeof process.getuid === 'function' ? process.getuid() : null;
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_DURATION_MS = 12 * 60 * 60 * 1000;
const TOP_LEVEL_KEYS = [
  'schemaVersion', 'scope', 'runId', 'target', 'sourceSha', 'imageManifestSha256',
  'approvalSha256', 'startedAt', 'completedAt', 'gates', 'cleanup', 'overall',
];
const TARGET_KEYS = ['environment', 'hostnameSha256', 'composeProject'];
const GATE_KEYS = [
  'backupRestore', 'failedDeploy', 'forwardFix', 'redisOutage',
  'providerOutage', 'secretRotation', 'sentry', 'cloudflareWaf',
];
const GATE_RESULT_KEYS = ['status', 'evidenceSha256'];
const CLEANUP_KEYS = ['ephemeralResourcesZero', 'stagingTestDataRemoved', 'providerFixturesRevoked'];
const FORBIDDEN_FIELD_NAMES = new Set([
  'url', 'uri', 'token', 'accesstoken', 'refreshtoken', 'authorization',
  'secret', 'apikey', 'password', 'credential', 'credentials', 'dsn',
  'tenant', 'tenantid', 'tenantidentifier', 'companyid', 'facilityid',
  'database', 'databaseurl', 'databasedsn', 'databasestring',
  'databaseconnectionstring', 'dburl', 'dbdsn', 'dbstring', 'connectionstring',
  'zoneid', 'providerresponse', 'rawresponse', 'rawproviderresponse',
  'providerrawresponse', 'providerresponseraw',
]);
const HEX_40 = /^[0-9a-f]{40}$/;
const HEX_64 = /^[0-9a-f]{64}$/;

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
  if (RECEIPT_OWNER_UID === null || stat.uid !== RECEIPT_OWNER_UID || mode(stat) !== 0o600) {
    fail(`${label} must be owned by the verifier user with mode 0600`);
  }
}

function requireTrustedAllowedSigners(stat) {
  requireRegularFile(stat, 'trusted allowed-signers file');
  if (testMode === 'true') {
    if (RECEIPT_OWNER_UID === null || stat.uid !== RECEIPT_OWNER_UID || mode(stat) !== 0o600) {
      fail('test allowed-signers file must be owned by the verifier user with mode 0600');
    }
    return;
  }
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

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value, requiredKeys) {
  return isPlainObject(value) && Object.keys(value).join('\0') === requiredKeys.join('\0');
}

function rejectForbiddenFields(value, location = '$') {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => rejectForbiddenFields(entry, `${location}[${index}]`));
    return;
  }
  if (!isPlainObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    const normalized = key.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
    if (FORBIDDEN_FIELD_NAMES.has(normalized)) {
      fail(`forbidden raw field at ${location}.${key}`);
    }
    rejectForbiddenFields(child, `${location}.${key}`);
  }
}

function parseWholeSecondUtc(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) {
    fail(`${label} must be a whole-second UTC timestamp`);
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().replace('.000Z', 'Z') !== value) {
    fail(`${label} is not a valid UTC timestamp`);
  }
  return parsed;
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
const allowedSignersBytes = readBoundFile(
  allowedSignersPath,
  'trusted allowed-signers file',
  (stat) => requireTrustedAllowedSigners(stat),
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

let receipt;
try {
  receipt = JSON.parse(receiptBytes.toString('utf8'));
} catch {
  fail('receipt JSON is invalid');
}
rejectForbiddenFields(receipt);
if (!hasExactKeys(receipt, TOP_LEVEL_KEYS)) fail('receipt must use the exact canonical top-level schema and field order');
if (!hasExactKeys(receipt.target, TARGET_KEYS)) fail('receipt target must use the exact canonical schema');
if (!hasExactKeys(receipt.gates, GATE_KEYS)) fail('receipt gate set must contain every canonical gate exactly once');
if (!hasExactKeys(receipt.cleanup, CLEANUP_KEYS)) fail('receipt cleanup must use the exact canonical schema');
for (const gateName of GATE_KEYS) {
  const gate = receipt.gates[gateName];
  if (!hasExactKeys(gate, GATE_RESULT_KEYS)) fail(`${gateName} must use the exact gate result schema`);
  if (gate.status !== 'PASS' || !HEX_64.test(gate.evidenceSha256)) {
    fail(`${gateName} gate must be PASS with a lowercase SHA-256 evidence digest`);
  }
}
if (receipt.schemaVersion !== 1 || receipt.scope !== 'neryth-production-like-staging') {
  fail('receipt schemaVersion or scope is invalid');
}
if (typeof receipt.runId !== 'string' || !/^\d{8}T\d{6}Z-[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(receipt.runId)) {
  fail('receipt runId is invalid');
}
if (
  receipt.target.environment !== 'staging'
  || typeof receipt.target.composeProject !== 'string'
  || !/^neryth-staging-[a-z0-9][a-z0-9_-]{0,62}$/.test(receipt.target.composeProject)
  || /prod(?:uction)?/i.test(receipt.target.composeProject)
  || !HEX_64.test(receipt.target.hostnameSha256)
) {
  fail('receipt must identify a hashed staging target and a staging-only Compose project');
}
if (!HEX_40.test(receipt.sourceSha) || receipt.sourceSha !== expectedSha) {
  fail('receipt sourceSha does not match the expected SHA');
}
if (!HEX_64.test(receipt.imageManifestSha256)) fail('receipt imageManifestSha256 is invalid');
if (!HEX_64.test(receipt.approvalSha256)) fail('receipt approvalSha256 is invalid');
if (receipt.overall !== 'PASS') fail('receipt overall result must be PASS');
for (const key of CLEANUP_KEYS) {
  if (receipt.cleanup[key] !== true) fail(`receipt cleanup ${key} must be true`);
}

const startedAt = parseWholeSecondUtc(receipt.startedAt, 'startedAt');
const completedAt = parseWholeSecondUtc(receipt.completedAt, 'completedAt');
const now = Date.now();
if (startedAt > now + CLOCK_SKEW_MS || completedAt > now + CLOCK_SKEW_MS) {
  fail('receipt timestamps are future-dated beyond the five-minute clock skew');
}
if (completedAt < startedAt) fail('receipt completedAt is before startedAt');
if (completedAt - startedAt > MAX_DURATION_MS) fail('receipt duration exceeds the twelve-hour maximum time window');
if (now - completedAt > MAX_AGE_MS) fail('receipt is stale and not current within 24 hours');

const canonicalBytes = Buffer.from(`${JSON.stringify(receipt)}\n`, 'utf8');
if (!receiptBytes.equals(canonicalBytes)) fail('receipt bytes are not exact canonical JSON with one trailing newline');

if (imageManifestPath) {
  const imageManifestBytes = readBoundFile(imageManifestPath, 'image manifest', requirePrivateEvidence);
  const imageManifestHash = crypto.createHash('sha256').update(imageManifestBytes).digest('hex');
  if (imageManifestHash !== receipt.imageManifestSha256) {
    fail('image manifest hash does not match receipt imageManifestSha256');
  }
}

const ageSeconds = Math.max(0, Math.floor((now - completedAt) / 1000));
console.log(`STAGING_GATE_RECEIPT_VALID sourceSha=${receipt.sourceSha} runId=${receipt.runId} ageSeconds=${ageSeconds}`);
NODE
