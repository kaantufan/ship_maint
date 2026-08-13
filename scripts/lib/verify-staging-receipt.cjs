'use strict';

const crypto = require('node:crypto');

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

function invariant(condition, message) {
  if (!condition) throw new Error(message);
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
    invariant(!FORBIDDEN_FIELD_NAMES.has(normalized), `forbidden raw field at ${location}.${key}`);
    rejectForbiddenFields(child, `${location}.${key}`);
  }
}

function parseWholeSecondUtc(value, label) {
  invariant(
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value),
    `${label} must be a whole-second UTC timestamp`,
  );
  const parsed = Date.parse(value);
  invariant(
    Number.isFinite(parsed) && new Date(parsed).toISOString().replace('.000Z', 'Z') === value,
    `${label} is not a valid UTC timestamp`,
  );
  return parsed;
}

function requireBytes(value, label) {
  invariant(Buffer.isBuffer(value), `${label} must be supplied as bytes`);
  invariant(value.length > 0, `${label} must not be empty`);
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function validateStagingReceipt({
  receiptBytes,
  approvalBytes,
  imageManifestBytes,
  expectedSha,
  nowMs = Date.now(),
}) {
  requireBytes(receiptBytes, 'receipt');
  requireBytes(approvalBytes, 'approval');
  requireBytes(imageManifestBytes, 'image manifest');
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
  invariant(hasExactKeys(receipt.target, TARGET_KEYS), 'receipt target must use the exact canonical schema');
  invariant(hasExactKeys(receipt.gates, GATE_KEYS), 'receipt gate set must contain every canonical gate exactly once');
  invariant(hasExactKeys(receipt.cleanup, CLEANUP_KEYS), 'receipt cleanup must use the exact canonical schema');
  for (const gateName of GATE_KEYS) {
    const gate = receipt.gates[gateName];
    invariant(hasExactKeys(gate, GATE_RESULT_KEYS), `${gateName} must use the exact gate result schema`);
    invariant(
      gate.status === 'PASS' && HEX_64.test(gate.evidenceSha256),
      `${gateName} gate must be PASS with a lowercase SHA-256 evidence digest`,
    );
  }
  invariant(
    receipt.schemaVersion === 1 && receipt.scope === 'neryth-production-like-staging',
    'receipt schemaVersion or scope is invalid',
  );
  invariant(
    typeof receipt.runId === 'string'
      && /^\d{8}T\d{6}Z-[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(receipt.runId),
    'receipt runId is invalid',
  );
  invariant(
    receipt.target.environment === 'staging'
      && typeof receipt.target.composeProject === 'string'
      && /^neryth-staging-[a-z0-9][a-z0-9_-]{0,62}$/.test(receipt.target.composeProject)
      && !/prod(?:uction)?/i.test(receipt.target.composeProject)
      && HEX_64.test(receipt.target.hostnameSha256),
    'receipt must identify a hashed staging target and a staging-only Compose project',
  );
  invariant(
    HEX_40.test(receipt.sourceSha) && receipt.sourceSha === expectedSha,
    'receipt sourceSha does not match the expected SHA',
  );
  invariant(HEX_64.test(receipt.imageManifestSha256), 'receipt imageManifestSha256 is invalid');
  invariant(HEX_64.test(receipt.approvalSha256), 'receipt approvalSha256 is invalid');
  invariant(receipt.overall === 'PASS', 'receipt overall result must be PASS');
  for (const key of CLEANUP_KEYS) {
    invariant(receipt.cleanup[key] === true, `receipt cleanup ${key} must be true`);
  }

  const startedAt = parseWholeSecondUtc(receipt.startedAt, 'startedAt');
  const completedAt = parseWholeSecondUtc(receipt.completedAt, 'completedAt');
  invariant(
    startedAt <= nowMs + CLOCK_SKEW_MS && completedAt <= nowMs + CLOCK_SKEW_MS,
    'receipt timestamps are future-dated beyond the five-minute clock skew',
  );
  invariant(completedAt >= startedAt, 'receipt completedAt is before startedAt');
  invariant(completedAt - startedAt <= MAX_DURATION_MS, 'receipt duration exceeds the twelve-hour maximum time window');
  invariant(nowMs - completedAt <= MAX_AGE_MS, 'receipt is stale and not current within 24 hours');

  const canonicalBytes = Buffer.from(`${JSON.stringify(receipt)}\n`, 'utf8');
  invariant(receiptBytes.equals(canonicalBytes), 'receipt bytes are not exact canonical JSON with one trailing newline');
  invariant(
    sha256(approvalBytes) === receipt.approvalSha256,
    'approval hash does not match receipt approvalSha256',
  );
  invariant(
    sha256(imageManifestBytes) === receipt.imageManifestSha256,
    'image manifest hash does not match receipt imageManifestSha256',
  );

  return {
    sourceSha: receipt.sourceSha,
    runId: receipt.runId,
    ageSeconds: Math.max(0, Math.floor((nowMs - completedAt) / 1000)),
  };
}

module.exports = { validateStagingReceipt };
