#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const MAX_RECEIPT_BYTES = 1024 * 1024;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const HEX_40 = /^[0-9a-f]{40}$/;
const HEX_64 = /^[0-9a-f]{64}$/;
const PROVENANCE_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,127}$/;

const SCENARIO_KEYS = [
  'loginRefreshRevoke',
  'biometricSuccessFallback',
  'encryptedLocalStorage',
  'qrCameraAllowDeny',
  'offlineWorkCommentEvidence',
  'airplaneModeReconnect',
  'duplicateReplayConflict',
  'lateAttachmentResult',
  'deviceRemoval',
  'deepLinkPush',
  'arabicRtl',
  'accessibility',
  'logoutWipe',
  'attachmentReplay',
];

const CLEANUP_KEYS = [
  'simulatorsRemoved',
  'testAccountsRevoked',
  'testDataRemoved',
  'deviceRegistrationsRevoked',
  'localEvidenceSanitized',
];

const TOP_LEVEL_KEYS = [
  'schemaVersion', 'kind', 'productSha', 'completedAt', 'releaseAllowed',
  'platforms', 'artifacts', 'scenarios', 'environment', 'store', 'cleanup', 'overall',
];
const PLATFORM_KEYS = ['android', 'ios'];
const PLATFORM_EVIDENCE_KEYS = ['virtualDevice', 'physicalDevice'];
const PASS_EVIDENCE_KEYS = ['status', 'evidenceSha256'];
const PHYSICAL_DEVICE_KEYS = ['status', 'evidenceSha256', 'deviceAliasSha256'];
const ARTIFACT_KEYS = [
  'kind', 'sha256', 'signatureVerified', 'signingProvenanceId',
  'signingProvenanceSha256', 'signingIdentitySha256', 'sbomSha256', 'effectiveManifest',
];
const EFFECTIVE_MANIFEST_KEYS = [
  'status', 'evidenceSha256', 'cleartextAllowed', 'debuggable',
];
const SCENARIO_RESULT_KEYS = ['status', 'evidenceSha256', 'platforms'];
const ENVIRONMENT_KEYS = [
  'productionApiOriginSha256', 'privacyUrlSha256',
  'configurationEvidenceSha256', 'signedArtifactEnvironmentVerified',
];
const STORE_PLATFORM_KEYS = ['build', 'submission', 'readiness'];
const SUBMISSION_KEYS = ['status', 'evidenceSha256'];
const FORBIDDEN_FIELD_NAMES = new Set([
  'udid', 'serial', 'serialnumber', 'deviceid', 'deviceidentifier',
  'token', 'accesstoken', 'refreshtoken', 'password', 'secret', 'apikey',
  'credential', 'credentials', 'privatekey', 'signingkey', 'keymaterial',
  'rawdeviceidentifier', 'rawproviderresponse', 'providerresponse',
  'apiurl', 'apiuri', 'databaseurl', 'connectionstring',
]);

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value, keys) {
  return isPlainObject(value) && Object.keys(value).join('\0') === keys.join('\0');
}

function rejectForbiddenFields(value, location = '$') {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => rejectForbiddenFields(entry, `${location}[${index}]`));
    return;
  }
  if (!isPlainObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    const normalized = key.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
    invariant(!FORBIDDEN_FIELD_NAMES.has(normalized), `forbidden raw field at ${location}.${key}`);
    rejectForbiddenFields(child, `${location}.${key}`);
  }
}

function assertPassEvidence(value, label) {
  invariant(hasExactKeys(value, PASS_EVIDENCE_KEYS), `${label} must use the exact evidence schema`);
  invariant(
    value.status === 'PASS' && HEX_64.test(value.evidenceSha256),
    `${label} must be PASS with a lowercase SHA-256 evidence digest`,
  );
}

function assertPlatformEvidence(value, label) {
  invariant(hasExactKeys(value, PLATFORM_EVIDENCE_KEYS), `${label} platform evidence must be exact`);
  assertPassEvidence(value.virtualDevice, `${label} virtual device`);
  invariant(
    hasExactKeys(value.physicalDevice, PHYSICAL_DEVICE_KEYS),
    `${label} physical device evidence must be exact`,
  );
  invariant(
    value.physicalDevice.status === 'PASS'
      && HEX_64.test(value.physicalDevice.evidenceSha256)
      && HEX_64.test(value.physicalDevice.deviceAliasSha256),
    `${label} physical device evidence must be PASS with hashed identity and evidence`,
  );
}

function assertArtifact(value, platform, kind) {
  invariant(hasExactKeys(value, ARTIFACT_KEYS), `${platform} artifact evidence must be exact`);
  invariant(value.kind === kind, `${platform} artifact kind must be ${kind}`);
  invariant(HEX_64.test(value.sha256), `${platform} artifact SHA-256 is invalid`);
  invariant(value.signatureVerified === true, `${platform} artifact signature must be verified`);
  invariant(
    typeof value.signingProvenanceId === 'string' && PROVENANCE_ID.test(value.signingProvenanceId),
    `${platform} signing provenance ID is invalid`,
  );
  invariant(
    HEX_64.test(value.signingProvenanceSha256),
    `${platform} signing provenance evidence hash is invalid`,
  );
  invariant(HEX_64.test(value.signingIdentitySha256), `${platform} signing identity hash is invalid`);
  invariant(HEX_64.test(value.sbomSha256), `${platform} SBOM hash is invalid`);
  invariant(
    hasExactKeys(value.effectiveManifest, EFFECTIVE_MANIFEST_KEYS),
    `${platform} effective signed artifact manifest evidence must be exact`,
  );
  invariant(
    value.effectiveManifest.status === 'PASS'
      && HEX_64.test(value.effectiveManifest.evidenceSha256)
      && value.effectiveManifest.cleartextAllowed === false
      && value.effectiveManifest.debuggable === false,
    `${platform} effective signed artifact manifest must be PASS, non-debuggable and forbid cleartext`,
  );
}

function parseCompletedAt(value, nowMs) {
  invariant(
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value),
    'completedAt must be a whole-second UTC timestamp',
  );
  const completedAt = Date.parse(value);
  invariant(
    Number.isFinite(completedAt) && new Date(completedAt).toISOString().replace('.000Z', 'Z') === value,
    'completedAt is invalid',
  );
  invariant(completedAt <= nowMs + CLOCK_SKEW_MS, 'receipt completedAt is future-dated');
  invariant(nowMs - completedAt <= MAX_AGE_MS, 'receipt is stale beyond seven days');
  return value;
}

function validateMobileReleaseReceipt({ receiptBytes, expectedSha, nowMs = Date.now() }) {
  invariant(Buffer.isBuffer(receiptBytes) && receiptBytes.length > 0, 'receipt must be supplied as bytes');
  invariant(receiptBytes.length <= MAX_RECEIPT_BYTES, 'receipt exceeds the one MiB limit');
  invariant(typeof expectedSha === 'string' && HEX_40.test(expectedSha), 'expected SHA must be lowercase 40-hex');
  invariant(Number.isFinite(nowMs) && nowMs >= 0, 'verification time is invalid');

  let receipt;
  try {
    receipt = JSON.parse(receiptBytes.toString('utf8'));
  } catch {
    throw new Error('receipt JSON is invalid');
  }
  rejectForbiddenFields(receipt);
  invariant(hasExactKeys(receipt, TOP_LEVEL_KEYS), 'receipt must use the exact canonical top-level schema and field order');
  invariant(
    receipt.schemaVersion === 1 && receipt.kind === 'neryth-mobile-device-signing-store-receipt',
    'receipt schemaVersion or kind is invalid',
  );
  invariant(receipt.productSha === expectedSha, 'receipt productSha does not match the expected SHA');
  parseCompletedAt(receipt.completedAt, nowMs);
  invariant(receipt.releaseAllowed === false, 'receipt may not grant release approval');

  invariant(hasExactKeys(receipt.platforms, PLATFORM_KEYS), 'platforms must contain Android and iOS exactly');
  assertPlatformEvidence(receipt.platforms.android, 'Android');
  assertPlatformEvidence(receipt.platforms.ios, 'iOS');

  invariant(hasExactKeys(receipt.artifacts, PLATFORM_KEYS), 'artifacts must contain Android and iOS exactly');
  assertArtifact(receipt.artifacts.android, 'Android', 'AAB');
  assertArtifact(receipt.artifacts.ios, 'iOS', 'IPA');

  invariant(hasExactKeys(receipt.scenarios, SCENARIO_KEYS), 'scenario set must contain every canonical scenario exactly once');
  for (const scenario of SCENARIO_KEYS) {
    const value = receipt.scenarios[scenario];
    invariant(hasExactKeys(value, SCENARIO_RESULT_KEYS), `${scenario} scenario evidence must be exact`);
    invariant(
      value.status === 'PASS' && HEX_64.test(value.evidenceSha256),
      `${scenario} scenario must be PASS with a lowercase SHA-256 evidence digest`,
    );
    invariant(
      Array.isArray(value.platforms)
        && value.platforms.length === 2
        && value.platforms[0] === 'ANDROID'
        && value.platforms[1] === 'IOS',
      `${scenario} scenario must pass on Android and iOS`,
    );
  }

  invariant(hasExactKeys(receipt.environment, ENVIRONMENT_KEYS), 'environment evidence must be exact');
  for (const field of ENVIRONMENT_KEYS.slice(0, 3)) {
    invariant(HEX_64.test(receipt.environment[field]), `environment ${field} must be a lowercase SHA-256 digest`);
  }
  invariant(
    receipt.environment.signedArtifactEnvironmentVerified === true,
    'signed artifact environment must be verified',
  );

  invariant(hasExactKeys(receipt.store, PLATFORM_KEYS), 'store evidence must contain Android and iOS exactly');
  for (const [platform, label] of [['android', 'Android'], ['ios', 'iOS']]) {
    const value = receipt.store[platform];
    invariant(hasExactKeys(value, STORE_PLATFORM_KEYS), `${label} store evidence must be exact`);
    assertPassEvidence(value.build, `${label} store build`);
    invariant(hasExactKeys(value.submission, SUBMISSION_KEYS), `${label} submission evidence must be exact`);
    invariant(
      ['NOT_SUBMITTED', 'SUBMITTED', 'PROCESSED'].includes(value.submission.status)
        && HEX_64.test(value.submission.evidenceSha256),
      `${label} submission status or evidence is invalid`,
    );
    assertPassEvidence(value.readiness, `${label} store readiness`);
  }

  invariant(hasExactKeys(receipt.cleanup, CLEANUP_KEYS), 'cleanup evidence must contain every canonical cleanup exactly once');
  for (const cleanup of CLEANUP_KEYS) assertPassEvidence(receipt.cleanup[cleanup], cleanup);
  invariant(receipt.overall === 'PASS', 'receipt overall result must be PASS');

  const canonicalBytes = Buffer.from(`${JSON.stringify(receipt)}\n`, 'utf8');
  invariant(
    receiptBytes.equals(canonicalBytes),
    'receipt bytes must be exact canonical JSON with one trailing newline',
  );

  return {
    productSha: receipt.productSha,
    completedAt: receipt.completedAt,
    externalEvidence: 'PASS',
    releaseAllowed: false,
    approval: 'REQUIRED',
  };
}

function assertPrivateDirectory(directory) {
  const stat = fs.lstatSync(directory, { bigint: true });
  invariant(stat.isDirectory() && !stat.isSymbolicLink(), 'receipt directory is unsafe');
  invariant(
    fs.realpathSync(directory) === path.resolve(directory),
    'receipt directory path may not traverse a symlink',
  );
  if (typeof process.getuid === 'function') {
    invariant(stat.uid === BigInt(process.getuid()), 'receipt directory must be owned by the verifier user');
  }
  invariant((stat.mode & 0o777n) === 0o700n, 'receipt directory must use owner-only mode 0700');
  return stat;
}

const FILE_STABILITY_FIELDS = [
  'dev', 'ino', 'mode', 'uid', 'gid', 'nlink', 'size', 'mtimeNs', 'ctimeNs',
];

function assertPrivateReceiptStat(stat, label) {
  invariant(stat.isFile() && !stat.isSymbolicLink(), `${label} must be a regular non-symlink file`);
  if (typeof process.getuid === 'function') {
    invariant(stat.uid === BigInt(process.getuid()), `${label} must be owned by the verifier user`);
  }
  invariant((stat.mode & 0o777n) === 0o600n, `${label} must use owner-only mode 0600`);
  invariant(stat.nlink === 1n, `${label} must have a single link count`);
  invariant(
    stat.size > 0n && stat.size <= BigInt(MAX_RECEIPT_BYTES),
    `${label} size is unsafe`,
  );
}

function assertStableReceiptStat(expected, observed, label) {
  for (const field of FILE_STABILITY_FIELDS) {
    invariant(observed[field] === expected[field], `${label} metadata changed at ${field}`);
  }
}

function readPrivateReceipt(receiptPath) {
  invariant(typeof receiptPath === 'string' && path.isAbsolute(receiptPath), 'receipt path must be absolute');
  const parentPath = path.dirname(receiptPath);
  const before = fs.lstatSync(receiptPath, { bigint: true });
  const parentBefore = assertPrivateDirectory(parentPath);
  assertPrivateReceiptStat(before, 'receipt');

  const descriptor = fs.openSync(receiptPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let bytes;
  try {
    const opened = fs.fstatSync(descriptor, { bigint: true });
    assertPrivateReceiptStat(opened, 'opened receipt');
    assertStableReceiptStat(before, opened, 'receipt changed while opening');
    bytes = fs.readFileSync(descriptor);
    const openedAfterRead = fs.fstatSync(descriptor, { bigint: true });
    assertPrivateReceiptStat(openedAfterRead, 'read receipt');
    assertStableReceiptStat(opened, openedAfterRead, 'receipt changed through descriptor while reading');
    invariant(BigInt(bytes.length) === openedAfterRead.size, 'receipt byte count changed while reading');
  } finally {
    fs.closeSync(descriptor);
  }
  const after = fs.lstatSync(receiptPath, { bigint: true });
  assertPrivateReceiptStat(after, 'receipt after read');
  assertStableReceiptStat(before, after, 'receipt pathname changed while reading');
  const parentAfter = fs.lstatSync(parentPath, { bigint: true });
  invariant(
    parentAfter.isDirectory() && !parentAfter.isSymbolicLink()
      && parentAfter.dev === parentBefore.dev
      && parentAfter.ino === parentBefore.ino
      && parentAfter.mode === parentBefore.mode
      && parentAfter.uid === parentBefore.uid
      && parentAfter.gid === parentBefore.gid,
    'receipt directory changed while reading',
  );
  return bytes;
}

function currentHead(root = ROOT) {
  return execFileSync('/usr/bin/git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function output(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function blocked(reason = 'MOBILE_RELEASE_RECEIPT_REQUIRED') {
  return {
    schemaVersion: 1,
    kind: 'neryth-mobile-release-verification',
    status: 'BLOCKED_EXTERNAL_INPUT',
    releaseAllowed: false,
    reason,
  };
}

function main(argv = process.argv.slice(2)) {
  if (argv.length === 0) {
    output(blocked());
    return 3;
  }
  if (argv.length !== 2 || argv[0] !== '--receipt' || !argv[1]) {
    output({
      schemaVersion: 1,
      kind: 'neryth-mobile-release-verification',
      status: 'FAILED_GUARD',
      releaseAllowed: false,
      reason: 'Usage: node scripts/verify-mobile-release-receipt.cjs --receipt ABSOLUTE_PATH',
    });
    return 2;
  }
  try {
    const receiptBytes = readPrivateReceipt(argv[1]);
    const result = validateMobileReleaseReceipt({ receiptBytes, expectedSha: currentHead() });
    output({
      schemaVersion: 1,
      kind: 'neryth-mobile-release-verification',
      status: 'PASS',
      releaseAllowed: false,
      productSha: result.productSha,
      completedAt: result.completedAt,
      approval: 'REQUIRED',
    });
    return 0;
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      output(blocked('MOBILE_RELEASE_RECEIPT_NOT_FOUND'));
      return 3;
    }
    output({
      schemaVersion: 1,
      kind: 'neryth-mobile-release-verification',
      status: 'FAILED_GUARD',
      releaseAllowed: false,
      reason: 'MOBILE_RELEASE_RECEIPT_INVALID',
    });
    return 2;
  }
}

if (require.main === module) process.exitCode = main();

module.exports = {
  SCENARIO_KEYS,
  CLEANUP_KEYS,
  validateMobileReleaseReceipt,
  readPrivateReceipt,
  currentHead,
  main,
};
