'use strict';

const crypto = require('node:crypto');
const {
  validateImageManifest,
  validateManifestShape,
  validateTarget,
} = require('./staging-gate-contract.cjs');

const CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_DURATION_MS = 12 * 60 * 60 * 1000;
const SCOPE = 'neryth-production-like-staging';
const REHEARSAL_SCOPE = 'neryth-production-like-staging-rehearsal';
const TOP_LEVEL_KEYS = [
  'schemaVersion', 'scope', 'runId', 'target', 'sourceSha', 'imageManifestSha256',
  'definitionsManifestSha256', 'credentialPolicySha256', 'rehearsalManifestSha256', 'approvalSha256',
  'startedAt', 'completedAt', 'gates', 'cleanupEvidenceSha256', 'journalSha256',
  'beforeInventorySha256', 'afterInventorySha256', 'cleanup', 'releaseAllowed',
  'externalGates', 'overall',
];
const TARGET_KEYS = ['environment', 'hostnameSha256', 'composeProject'];
const GATE_KEYS = [
  'backupRestore', 'failedDeploy', 'forwardFix', 'redisOutage',
  'providerOutage', 'secretRotation', 'sentry', 'cloudflareWaf',
];
const GATE_SLUGS = [
  'backup-restore', 'failed-deploy', 'forward-fix', 'redis-outage',
  'provider-outage', 'secret-rotation', 'sentry', 'cloudflare-waf',
];
const GATE_RESULT_KEYS = ['status', 'evidenceSha256'];
const CLEANUP_KEYS = ['journalPendingCount', 'localObjectCount', 'remoteObjectCount', 'productFixtureCount', 'liveProcessGroupCount'];
const EXTERNAL_GATE_KEYS = ['ownerReleaseApproval', 'mobileRelease'];
const EXTERNAL_GATE_RESULT_KEYS = ['status'];
const MANIFEST_KEYS = [
  'schemaVersion', 'scope', 'run', 'source', 'image', 'runtime', 'lifecycle',
  'target', 'adapters', 'credentialPolicy', 'signing',
];
const MANIFEST_RUNTIME_KEYS = [
  'sharedCore', 'coreDependencies', 'composition', 'infrastructure', 'applicationConfig',
  'executionConfig', 'isolation', 'node', 'tools',
];
const APPROVAL_KEYS = [
  'schemaVersion', 'decision', 'scope', 'target', 'sourceSha', 'runId',
  'rehearsalManifestSha256', 'gates',
];
const FORBIDDEN_FIELD_NAMES = new Set([
  'url', 'uri', 'token', 'accesstoken', 'refreshtoken', 'authorization',
  'secret', 'apikey', 'password', 'credential', 'credentials', 'dsn',
  'tenant', 'tenantid', 'tenantidentifier', 'companyid', 'facilityid',
  'database', 'databaseurl', 'databasedsn', 'databasestring',
  'databaseconnectionstring', 'dburl', 'dbdsn', 'dbstring', 'connectionstring',
  'zoneid', 'providerresponse', 'rawresponse', 'rawproviderresponse',
  'providerrawresponse', 'providerresponseraw', 'hostname', 'ip', 'body',
]);
const HEX_40 = /^[0-9a-f]{40}$/;
const HEX_64 = /^[0-9a-f]{64}$/;
const RUN_ID = /^[0-9]{8}T[0-9]{6}Z-[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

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

function canonicalBytes(value) {
  return Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
}

function parseCanonical(bytes, label) {
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); }
  catch { throw new Error(`${label} JSON is invalid`); }
  invariant(bytes.equals(canonicalBytes(value)), `${label} bytes are not exact canonical JSON with one trailing newline`);
  return value;
}

function isAbsoluteCanonicalPath(value) {
  return typeof value === 'string'
    && value.startsWith('/')
    && value.length > 1
    && !value.endsWith('/')
    && !value.includes('//')
    && !value.split('/').some((segment) => segment === '.' || segment === '..');
}

function validateApproval(approval, { expectedSha, runId, rehearsalManifestSha256 }) {
  invariant(hasExactKeys(approval, APPROVAL_KEYS), 'approval must use the exact v2 schema');
  invariant(
    approval.schemaVersion === 2
      && approval.decision === 'STAGING_REHEARSAL_APPROVED'
      && approval.scope === SCOPE
      && approval.target === 'staging',
    'approval v2 decision, scope or target is invalid',
  );
  invariant(approval.sourceSha === expectedSha && approval.runId === runId, 'approval v2 source/run binding is invalid');
  invariant(approval.rehearsalManifestSha256 === rehearsalManifestSha256, 'approval v2 rehearsal manifest hash binding is invalid');
  invariant(
    Array.isArray(approval.gates)
      && approval.gates.length === GATE_SLUGS.length
      && approval.gates.every((gate, index) => gate === GATE_SLUGS[index]),
    'approval v2 gate set must contain every canonical gate exactly once in order',
  );
}

function validateExecutionContractBindings(executionContract, {
  receipt,
  approvalBytes,
  rehearsalManifestBytes,
  rehearsalManifest,
  applicationConfigBytes,
  applicationConfig,
  imageManifestBytes,
  imageManifest,
  definitionsManifestBytes,
  definitionsArtifactPath,
  definitionsArtifactBytes,
}) {
  invariant(isPlainObject(executionContract), 'validated v6 execution contract is required');
  for (const [label, binding, bytes] of [
    ['approval', executionContract.approval, approvalBytes],
    ['rehearsal manifest', executionContract.manifest, rehearsalManifestBytes],
    ['application config', executionContract.runtime?.applicationConfig, applicationConfigBytes],
    ['image manifest', executionContract.image, imageManifestBytes],
    ['definitions manifest', executionContract.image?.definitions, definitionsManifestBytes],
    ['definitions artifact', executionContract.image?.definitionsArtifact, definitionsArtifactBytes],
  ]) {
    invariant(isPlainObject(binding) && Buffer.isBuffer(binding.bytes)
      && binding.bytes.equals(bytes) && binding.sha256 === sha256(bytes),
    `${label} does not match the validated v6 execution contract`);
  }
  invariant(hasExactKeys(rehearsalManifest, MANIFEST_KEYS)
    && rehearsalManifest.schemaVersion === 6
    && rehearsalManifest.scope === REHEARSAL_SCOPE
    && hasExactKeys(rehearsalManifest.runtime, MANIFEST_RUNTIME_KEYS),
  'rehearsal manifest must be the exact validated v6 schema');
  invariant(executionContract.manifest.value === rehearsalManifest
    || canonicalBytes(executionContract.manifest.value).equals(rehearsalManifestBytes),
  'rehearsal manifest parsed value does not match the validated v6 execution contract');
  invariant(executionContract.approval.sha256 === receipt.approvalSha256
    && executionContract.manifest.sha256 === receipt.rehearsalManifestSha256
    && executionContract.image.sha256 === receipt.imageManifestSha256
    && executionContract.image.definitions.sha256 === receipt.definitionsManifestSha256
    && executionContract.credentialPolicy?.sha256 === receipt.credentialPolicySha256,
  'receipt hashes do not match the validated v6 execution contract');
  invariant(executionContract.manifest.value.run?.id === receipt.runId
    && executionContract.manifest.value.source?.sha === receipt.sourceSha
    && executionContract.targetSha256 === sha256(canonicalBytes(rehearsalManifest.target))
    && canonicalBytes(executionContract.target).equals(canonicalBytes(rehearsalManifest.target)),
  'receipt run/source/target does not match the validated v6 execution contract');
  invariant(rehearsalManifest.image.manifestSha256 === executionContract.image.sha256
    && rehearsalManifest.runtime.applicationConfig.sha256 === executionContract.runtime.applicationConfig.sha256
    && rehearsalManifest.runtime.executionConfig.sha256 === executionContract.runtime.executionConfig.sha256
    && imageManifest.definitions.manifestSha256 === executionContract.image.definitions.sha256,
  'signed artifact bindings do not match the validated v6 execution contract');
  invariant(receipt.target.hostnameSha256 === sha256(Buffer.from(executionContract.target.hostname, 'utf8'))
    && receipt.target.composeProject === executionContract.target.composeProject
    && executionContract.target.environment === 'staging'
    && executionContract.target.targetIp === '127.0.0.1',
  'receipt target descriptor does not match the validated v6 execution contract');
  invariant(executionContract.runtime.applicationConfig.value === applicationConfig
    || canonicalBytes(executionContract.runtime.applicationConfig.value).equals(applicationConfigBytes),
  'application config parsed value does not match the validated v6 execution contract');
  invariant(executionContract.image.value === imageManifest
    || canonicalBytes(executionContract.image.value).equals(imageManifestBytes),
  'image manifest parsed value does not match the validated v6 execution contract');
  invariant(isPlainObject(executionContract.runtime.executionConfig)
    && isPlainObject(executionContract.runtime.executionConfig.value)
    && executionContract.runtime.executionConfig.value.schemaVersion === 2,
  'execution config is absent from the validated v6 execution contract');
  invariant(Array.isArray(executionContract.adapters) && executionContract.adapters.length === GATE_KEYS.length,
    'validated v6 execution contract does not bind all eight adapters');
  invariant(executionContract.image.definitionsArtifact.path === definitionsArtifactPath,
    'definitions artifact path does not match the validated v6 execution contract');
}

function validateStagingReceipt({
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
  nowMs = Date.now(),
}) {
  requireBytes(receiptBytes, 'receipt');
  requireBytes(approvalBytes, 'approval');
  requireBytes(rehearsalManifestBytes, 'rehearsal manifest');
  requireBytes(applicationConfigBytes, 'application config');
  requireBytes(imageManifestBytes, 'image manifest');
  requireBytes(definitionsManifestBytes, 'definitions manifest');
  invariant(isAbsoluteCanonicalPath(definitionsArtifactPath), 'definitions artifact path must be absolute and canonical');
  requireBytes(definitionsArtifactBytes, 'definitions artifact');
  requireBytes(cleanupEvidenceBytes, 'cleanup evidence');
  invariant(typeof expectedSha === 'string' && HEX_40.test(expectedSha), 'expected SHA must be lowercase 40-hex');
  invariant(Number.isFinite(nowMs) && nowMs >= 0, 'verification time is invalid');

  const receipt = parseCanonical(receiptBytes, 'receipt');
  rejectForbiddenFields(receipt);
  invariant(hasExactKeys(receipt, TOP_LEVEL_KEYS), 'receipt must use the exact canonical top-level schema and field order');
  invariant(hasExactKeys(receipt.target, TARGET_KEYS), 'receipt target must use the exact canonical schema');
  invariant(hasExactKeys(receipt.gates, GATE_KEYS), 'receipt gate set must contain every canonical gate exactly once');
  invariant(hasExactKeys(receipt.cleanup, CLEANUP_KEYS), 'receipt cleanup must use the exact canonical schema');
  invariant(hasExactKeys(receipt.externalGates, EXTERNAL_GATE_KEYS), 'receipt external gates must use the exact canonical schema and field order');
  invariant(hasExactKeys(receipt.externalGates.ownerReleaseApproval, EXTERNAL_GATE_RESULT_KEYS)
    && receipt.externalGates.ownerReleaseApproval.status === 'REQUIRED', 'receipt owner release approval must remain REQUIRED');
  invariant(hasExactKeys(receipt.externalGates.mobileRelease, EXTERNAL_GATE_RESULT_KEYS)
    && receipt.externalGates.mobileRelease.status === 'FROZEN_EXTERNAL', 'receipt mobile release gate must remain FROZEN_EXTERNAL');
  for (const gateName of GATE_KEYS) {
    const gate = receipt.gates[gateName];
    invariant(hasExactKeys(gate, GATE_RESULT_KEYS), `${gateName} must use the exact gate result schema`);
    invariant(gate.status === 'PASS' && HEX_64.test(gate.evidenceSha256), `${gateName} gate must be PASS with a lowercase SHA-256 evidence digest`);
  }
  invariant(receipt.schemaVersion === 2 && receipt.scope === SCOPE, 'receipt v2 schemaVersion or scope is invalid');
  invariant(typeof receipt.runId === 'string' && RUN_ID.test(receipt.runId), 'receipt runId is invalid');
  invariant(
    receipt.target.environment === 'staging'
      && typeof receipt.target.composeProject === 'string'
      && /^neryth-staging-[a-z0-9][a-z0-9_-]{0,62}$/.test(receipt.target.composeProject)
      && !/prod(?:uction)?/i.test(receipt.target.composeProject)
      && HEX_64.test(receipt.target.hostnameSha256),
    'receipt must identify a hashed staging target and a staging-only Compose project',
  );
  invariant(HEX_40.test(receipt.sourceSha) && receipt.sourceSha === expectedSha, 'receipt sourceSha does not match the expected SHA');
  invariant(HEX_64.test(receipt.imageManifestSha256), 'receipt imageManifestSha256 is invalid');
  invariant(HEX_64.test(receipt.definitionsManifestSha256), 'receipt definitionsManifestSha256 is invalid');
  invariant(HEX_64.test(receipt.credentialPolicySha256), 'receipt credentialPolicySha256 is invalid');
  invariant(HEX_64.test(receipt.rehearsalManifestSha256), 'receipt rehearsalManifestSha256 is invalid');
  invariant(HEX_64.test(receipt.approvalSha256), 'receipt approvalSha256 is invalid');
  invariant(receipt.overall === 'PASS', 'receipt overall result must be PASS');
  invariant(receipt.releaseAllowed === false, 'receipt releaseAllowed must be the immutable false value');
  for (const key of CLEANUP_KEYS) invariant(Number.isSafeInteger(receipt.cleanup[key]) && receipt.cleanup[key] === 0, `receipt cleanup ${key} must be the safe integer zero`);
  for (const key of ['cleanupEvidenceSha256', 'journalSha256', 'beforeInventorySha256', 'afterInventorySha256']) invariant(HEX_64.test(receipt[key]), `receipt ${key} is invalid`);
  invariant(receipt.beforeInventorySha256 === receipt.afterInventorySha256, 'receipt inventory digests must prove baseline restoration');

  const startedAt = parseWholeSecondUtc(receipt.startedAt, 'startedAt');
  const completedAt = parseWholeSecondUtc(receipt.completedAt, 'completedAt');
  invariant(startedAt <= nowMs + CLOCK_SKEW_MS && completedAt <= nowMs + CLOCK_SKEW_MS, 'receipt timestamps are future-dated beyond the five-minute clock skew');
  invariant(completedAt >= startedAt, 'receipt completedAt is before startedAt');
  invariant(completedAt - startedAt <= MAX_DURATION_MS, 'receipt duration exceeds the twelve-hour maximum time window');
  invariant(nowMs - completedAt <= MAX_AGE_MS, 'receipt is stale and not current within 24 hours');

  const approval = parseCanonical(approvalBytes, 'approval');
  const rehearsalManifest = parseCanonical(rehearsalManifestBytes, 'rehearsal manifest');
  const applicationConfig = parseCanonical(applicationConfigBytes, 'application config');
  const imageManifest = parseCanonical(imageManifestBytes, 'image manifest');
  const definitionsManifest = parseCanonical(definitionsManifestBytes, 'definitions manifest');
  const cleanupEvidence = parseCanonical(cleanupEvidenceBytes, 'cleanup evidence');
  invariant(sha256(approvalBytes) === receipt.approvalSha256, 'approval hash does not match receipt approvalSha256');
  invariant(sha256(rehearsalManifestBytes) === receipt.rehearsalManifestSha256, 'rehearsal manifest hash does not match receipt rehearsalManifestSha256');
  invariant(sha256(imageManifestBytes) === receipt.imageManifestSha256, 'image manifest hash does not match receipt imageManifestSha256');
  invariant(sha256(definitionsManifestBytes) === receipt.definitionsManifestSha256, 'definitions manifest hash does not match receipt definitionsManifestSha256');
  invariant(sha256(cleanupEvidenceBytes) === receipt.cleanupEvidenceSha256, 'cleanup evidence bytes do not match receipt cleanupEvidenceSha256');
  invariant(hasExactKeys(cleanupEvidence, [
    'schemaVersion', 'scope', 'runId', 'sourceSha', 'rehearsalManifestSha256',
    'targetSha256', 'journalSha256', 'beforeInventorySha256', 'afterInventorySha256', 'counts',
  ]), 'cleanup evidence must use the exact v1 schema');
  invariant(cleanupEvidence.schemaVersion === 1
    && cleanupEvidence.scope === 'neryth-production-like-staging-cleanup-evidence'
    && cleanupEvidence.runId === receipt.runId
    && cleanupEvidence.sourceSha === receipt.sourceSha
    && cleanupEvidence.rehearsalManifestSha256 === receipt.rehearsalManifestSha256
    && cleanupEvidence.journalSha256 === receipt.journalSha256
    && cleanupEvidence.beforeInventorySha256 === receipt.beforeInventorySha256
    && cleanupEvidence.afterInventorySha256 === receipt.afterInventorySha256
    && cleanupEvidence.beforeInventorySha256 === cleanupEvidence.afterInventorySha256
    && hasExactKeys(cleanupEvidence.counts, CLEANUP_KEYS), 'cleanup evidence receipt bindings are invalid');
  for (const key of CLEANUP_KEYS) invariant(Number.isSafeInteger(cleanupEvidence.counts[key])
    && cleanupEvidence.counts[key] >= 0
    && cleanupEvidence.counts[key] === 0
    && receipt.cleanup[key] === cleanupEvidence.counts[key], `cleanup evidence ${key} does not prove safe-integer zero`);
  validateApproval(approval, {
    expectedSha: receipt.sourceSha,
    runId: receipt.runId,
    rehearsalManifestSha256: receipt.rehearsalManifestSha256,
  });
  validateManifestShape(rehearsalManifest, {
    expectedSha: receipt.sourceSha,
    runId: receipt.runId,
    expectedAllowedSignersPath: executionContract?.signing?.allowedSigners?.path,
  });
  validateTarget(rehearsalManifest.target, { requireExistingStatePath: false });
  validateImageManifest(imageManifest, receipt.sourceSha);
  validateExecutionContractBindings(executionContract, {
    receipt,
    approvalBytes,
    rehearsalManifestBytes,
    rehearsalManifest,
    applicationConfigBytes,
    applicationConfig,
    imageManifestBytes,
    imageManifest,
    definitionsManifestBytes,
    definitionsArtifactPath,
    definitionsArtifactBytes,
  });
  invariant(cleanupEvidence.targetSha256 === sha256(canonicalBytes(rehearsalManifest.target)), 'cleanup evidence target binding is invalid');
  invariant(imageManifest.definitions.manifestSha256 === receipt.definitionsManifestSha256, 'image definitions binding does not match receipt definitionsManifestSha256');
  invariant(hasExactKeys(definitionsManifest, [
    'schemaVersion', 'clamavImageDigest', 'definitionsArtifactPath',
    'definitionsArtifactSha256', 'definitionsDigest', 'capturedAt',
  ])
    && definitionsManifest.schemaVersion === 1
    && definitionsManifest.clamavImageDigest === imageManifest.images.clamav
    && definitionsManifest.clamavImageDigest === rehearsalManifest.target.externalProviders.scanner.imageDigest
    && isAbsoluteCanonicalPath(definitionsManifest.definitionsArtifactPath)
    && HEX_64.test(definitionsManifest.definitionsArtifactSha256)
    && definitionsManifest.definitionsDigest === `sha256:${definitionsManifest.definitionsArtifactSha256}`
    && definitionsManifest.definitionsDigest === rehearsalManifest.target.externalProviders.scanner.definitionsDigest
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(definitionsManifest.capturedAt)
    && Number.isFinite(Date.parse(definitionsManifest.capturedAt))
    && Date.parse(definitionsManifest.capturedAt) <= nowMs + CLOCK_SKEW_MS
    && nowMs - Date.parse(definitionsManifest.capturedAt) <= MAX_AGE_MS,
  'definitions manifest scanner image/digest binding or freshness is invalid');
  invariant(definitionsArtifactPath === definitionsManifest.definitionsArtifactPath,
    'definitions artifact path does not match its signed manifest binding');
  invariant(sha256(definitionsArtifactBytes) === definitionsManifest.definitionsArtifactSha256,
    'definitions artifact hash does not match its signed manifest binding');

  return {
    sourceSha: receipt.sourceSha,
    runId: receipt.runId,
    ageSeconds: Math.max(0, Math.floor((nowMs - completedAt) / 1000)),
  };
}

module.exports = { validateStagingReceipt };
