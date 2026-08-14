'use strict';

const crypto = require('node:crypto');

const CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_DURATION_MS = 12 * 60 * 60 * 1000;
const SCOPE = 'neryth-production-like-staging';
const REHEARSAL_SCOPE = 'neryth-production-like-staging-rehearsal';
const TOP_LEVEL_KEYS = [
  'schemaVersion', 'scope', 'runId', 'target', 'sourceSha', 'imageManifestSha256',
  'rehearsalManifestSha256', 'approvalSha256', 'startedAt', 'completedAt', 'gates',
  'cleanup', 'overall',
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
const CLEANUP_KEYS = ['ephemeralResourcesZero', 'stagingTestDataRemoved', 'providerFixturesRevoked'];
const MANIFEST_KEYS = [
  'schemaVersion', 'scope', 'run', 'source', 'image', 'target', 'adapters',
  'credentialPolicy', 'signing',
];
const MANIFEST_TARGET_KEYS = [
  'environment', 'hostname', 'targetIp', 'stateDirectory', 'composeProject', 'cloudflareParentZone',
  'cloudflareAccountId', 'sentryOrganization', 'sentryProject', 'sentryProjectId', 'externalProviders',
];
const ADAPTER_BINDING_KEYS = ['executablePath', 'executableSha256', 'configPath', 'configSha256'];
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
const IMAGE_DIGEST = /^sha256:[0-9a-f]{64}$/;
const CLOUDFLARE_ACCOUNT_ID = /^[0-9a-f]{32}$/;
const SENTRY_PROJECT_ID = /^[1-9][0-9]{0,19}$/;
const OPENAI_PROJECT_ID = /^proj_[A-Za-z0-9]{20,64}$/;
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

function isCanonicalEmailAddress(value) {
  if (typeof value !== 'string' || value.length > 254 || value !== value.toLowerCase()) return false;
  const separator = value.lastIndexOf('@');
  if (separator < 1 || separator > 64 || separator !== value.indexOf('@')) return false;
  const local = value.slice(0, separator);
  const domain = value.slice(separator + 1);
  return /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/.test(local)
    && !local.includes('..')
    && domain.includes('.')
    && domain.length <= 253
    && domain.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

function isStagingOnlyName(value) {
  return typeof value === 'string'
    && /(?:^|[-_.@+])staging(?:[-_.@+]|$)/.test(value)
    && !/(?:^|[-_.@+])prod(?:uction)?(?:[-_.@+]|$)/.test(value);
}

function validateExternalProviders(value, cloudflareAccountId) {
  invariant(hasExactKeys(value, ['mail', 'ai', 'storage', 'scanner']), 'rehearsal external providers must use the exact ordered schema');
  invariant(
    hasExactKeys(value.mail, ['provider', 'accountId', 'senderAddress', 'testRecipientAddress']),
    'rehearsal mail provider must use the exact schema without endpoint selectors',
  );
  invariant(
    value.mail.provider === 'cloudflare-email'
      && value.mail.accountId === cloudflareAccountId
      && isCanonicalEmailAddress(value.mail.senderAddress)
      && isStagingOnlyName(value.mail.senderAddress)
      && isCanonicalEmailAddress(value.mail.testRecipientAddress)
      && isStagingOnlyName(value.mail.testRecipientAddress)
      && value.mail.testRecipientAddress !== value.mail.senderAddress,
    'rehearsal mail provider identity, account, sender or test recipient is invalid or not staging-only',
  );
  invariant(
    hasExactKeys(value.ai, ['provider', 'projectId', 'projectName', 'chatModel', 'embeddingModel']),
    'rehearsal AI provider must use the exact schema without endpoint selectors',
  );
  invariant(
    value.ai.provider === 'openai'
      && typeof value.ai.projectId === 'string'
      && OPENAI_PROJECT_ID.test(value.ai.projectId)
      && typeof value.ai.projectName === 'string'
      && /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(value.ai.projectName)
      && isStagingOnlyName(value.ai.projectName)
      && value.ai.chatModel === 'gpt-4o-mini'
      && value.ai.embeddingModel === 'text-embedding-3-small',
    'rehearsal AI provider project or model identity is invalid or not staging-only',
  );
  invariant(
    hasExactKeys(value.storage, ['provider', 'accountId', 'accessKeyId', 'bucket', 'region']),
    'rehearsal storage provider must use the exact schema without endpoint selectors',
  );
  invariant(
    value.storage.provider === 'cloudflare-r2'
      && value.storage.accountId === cloudflareAccountId
      && typeof value.storage.accessKeyId === 'string'
      && /^[A-Za-z0-9]{16,64}$/.test(value.storage.accessKeyId)
      && typeof value.storage.bucket === 'string'
      && /^[a-z0-9](?:[a-z0-9.-]{1,61}[a-z0-9])$/.test(value.storage.bucket)
      && !value.storage.bucket.includes('..')
      && isStagingOnlyName(value.storage.bucket)
      && value.storage.region === 'auto',
    'rehearsal storage provider account, access-key identity, bucket or region is invalid or not staging-only',
  );
  invariant(
    hasExactKeys(value.scanner, ['provider', 'imageDigest', 'definitionsDigest', 'writerContract']),
    'rehearsal scanner provider must use the exact schema without endpoint selectors',
  );
  invariant(
    value.scanner.provider === 'clamav'
      && typeof value.scanner.imageDigest === 'string'
      && IMAGE_DIGEST.test(value.scanner.imageDigest)
      && typeof value.scanner.definitionsDigest === 'string'
      && IMAGE_DIGEST.test(value.scanner.definitionsDigest)
      && value.scanner.definitionsDigest !== value.scanner.imageDigest
      && value.scanner.writerContract === 'document-malware-scan-v1',
    'rehearsal scanner digest or writer contract identity is invalid',
  );
}

function validateImageManifest(image, expectedSha) {
  invariant(hasExactKeys(image, ['version', 'sha', 'images']), 'image manifest must use the exact schema');
  invariant(image.version === 1 && image.sha === expectedSha, 'image manifest source SHA binding is invalid');
  invariant(hasExactKeys(image.images, ['backend', 'frontend', 'worker']), 'image manifest images must use the exact schema');
  invariant(Object.values(image.images).every((digest) => typeof digest === 'string' && IMAGE_DIGEST.test(digest)), 'image manifest digests are invalid');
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

function validateManifestTarget(target, receiptTarget) {
  invariant(hasExactKeys(target, MANIFEST_TARGET_KEYS), 'rehearsal manifest target must use the exact schema');
  invariant(target.environment === 'staging', 'rehearsal manifest target must be staging');
  invariant(
    typeof target.hostname === 'string'
      && target.hostname.length <= 253
      && target.hostname === target.hostname.toLowerCase()
      && target.hostname.includes('.')
      && target.hostname.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
      && target.hostname.split('.').some((label) => label === 'staging' || label.startsWith('staging-'))
      && !['neryth.com', 'app.neryth.com', 'admin.neryth.com'].includes(target.hostname),
    'rehearsal manifest hostname must be staging-only',
  );
  invariant(
    typeof target.cloudflareParentZone === 'string'
      && target.cloudflareParentZone.length <= 253
      && target.cloudflareParentZone === target.cloudflareParentZone.toLowerCase()
      && target.cloudflareParentZone.includes('.')
      && target.cloudflareParentZone.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)),
    'rehearsal manifest Cloudflare parent zone must be a canonical FQDN',
  );
  invariant(
    target.hostname.endsWith(`.${target.cloudflareParentZone}`),
    'rehearsal manifest hostname must be a strict staging child of the Cloudflare parent zone',
  );
  invariant(
    typeof target.cloudflareAccountId === 'string'
      && CLOUDFLARE_ACCOUNT_ID.test(target.cloudflareAccountId),
    'rehearsal manifest Cloudflare account ID must be canonical lowercase 32-hex',
  );
  invariant(sha256(Buffer.from(target.hostname, 'utf8')) === receiptTarget.hostnameSha256, 'rehearsal target hostname hash does not match receipt');
  invariant(target.composeProject === receiptTarget.composeProject, 'rehearsal target Compose project does not match receipt');
  invariant(
    typeof target.composeProject === 'string'
      && /^neryth-staging-[a-z0-9][a-z0-9_-]{0,62}$/.test(target.composeProject)
      && !/prod(?:uction)?/i.test(target.composeProject),
    'rehearsal manifest Compose project must be staging-only',
  );
  invariant(
    target.targetIp === '127.0.0.1',
    'rehearsal manifest target IP must be the exact loopback origin 127.0.0.1',
  );
  const productionRoot = '/home/nerythdeploy/.local/state/neryth';
  const stateSegments = typeof target.stateDirectory === 'string'
    ? target.stateDirectory.toLowerCase().split('/').filter(Boolean)
    : [];
  invariant(
    isAbsoluteCanonicalPath(target.stateDirectory)
      && target.stateDirectory !== productionRoot
      && !target.stateDirectory.startsWith(`${productionRoot}/`)
      && !productionRoot.startsWith(`${target.stateDirectory}/`)
      && stateSegments.some((segment) => segment.includes('staging'))
      && !stateSegments.some((segment) => segment.includes('production') || segment === 'prod'),
    'rehearsal manifest state directory must be canonical and staging-only',
  );
  invariant(
    typeof target.sentryOrganization === 'string'
      && /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(target.sentryOrganization),
    'rehearsal manifest Sentry organization must be a canonical slug',
  );
  invariant(
    typeof target.sentryProject === 'string'
      && /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(target.sentryProject)
      && target.sentryProject.split('-').includes('staging')
      && !/(?:^|-)prod(?:uction)?(?:-|$)/.test(target.sentryProject),
    'rehearsal manifest Sentry project must be staging-only',
  );
  invariant(
    typeof target.sentryProjectId === 'string' && SENTRY_PROJECT_ID.test(target.sentryProjectId),
    'rehearsal manifest Sentry project ID must be a canonical positive decimal identifier',
  );
  validateExternalProviders(target.externalProviders, target.cloudflareAccountId);
}

function validateRehearsalManifest(manifest, { receipt, imageManifestSha256 }) {
  invariant(hasExactKeys(manifest, MANIFEST_KEYS), 'rehearsal manifest must use the exact v3 schema');
  invariant(manifest.schemaVersion === 3 && manifest.scope === REHEARSAL_SCOPE, 'rehearsal manifest schemaVersion or scope is invalid');
  invariant(hasExactKeys(manifest.run, ['id']) && manifest.run.id === receipt.runId, 'rehearsal manifest run binding is invalid');
  invariant(hasExactKeys(manifest.source, ['sha']) && manifest.source.sha === receipt.sourceSha, 'rehearsal manifest source binding is invalid');
  invariant(
    hasExactKeys(manifest.image, ['manifestPath', 'manifestSha256'])
      && isAbsoluteCanonicalPath(manifest.image.manifestPath)
      && manifest.image.manifestSha256 === imageManifestSha256,
    'rehearsal manifest image binding is invalid',
  );
  validateManifestTarget(manifest.target, receipt.target);
  invariant(hasExactKeys(manifest.adapters, GATE_KEYS), 'rehearsal manifest adapters must contain every canonical gate exactly once in order');
  for (const gateKey of GATE_KEYS) {
    const adapter = manifest.adapters[gateKey];
    invariant(hasExactKeys(adapter, ADAPTER_BINDING_KEYS), `${gateKey} adapter binding must use the exact schema`);
    invariant(
      isAbsoluteCanonicalPath(adapter.executablePath)
        && HEX_64.test(adapter.executableSha256)
        && isAbsoluteCanonicalPath(adapter.configPath)
        && HEX_64.test(adapter.configSha256),
      `${gateKey} adapter executable/config digest binding is invalid`,
    );
  }
  invariant(
    hasExactKeys(manifest.credentialPolicy, ['forbiddenSecretDigestsPath', 'forbiddenSecretDigestsSha256'])
      && isAbsoluteCanonicalPath(manifest.credentialPolicy.forbiddenSecretDigestsPath)
      && HEX_64.test(manifest.credentialPolicy.forbiddenSecretDigestsSha256),
    'rehearsal manifest credential policy binding is invalid',
  );
  invariant(
    hasExactKeys(manifest.signing, ['privateKeyPath', 'privateKeySha256'])
      && isAbsoluteCanonicalPath(manifest.signing.privateKeyPath)
      && HEX_64.test(manifest.signing.privateKeySha256),
    'rehearsal manifest signing binding is invalid',
  );
}

function validateStagingReceipt({
  receiptBytes,
  approvalBytes,
  rehearsalManifestBytes,
  imageManifestBytes,
  expectedSha,
  nowMs = Date.now(),
}) {
  requireBytes(receiptBytes, 'receipt');
  requireBytes(approvalBytes, 'approval');
  requireBytes(rehearsalManifestBytes, 'rehearsal manifest');
  requireBytes(imageManifestBytes, 'image manifest');
  invariant(typeof expectedSha === 'string' && HEX_40.test(expectedSha), 'expected SHA must be lowercase 40-hex');
  invariant(Number.isFinite(nowMs) && nowMs >= 0, 'verification time is invalid');

  const receipt = parseCanonical(receiptBytes, 'receipt');
  rejectForbiddenFields(receipt);
  invariant(hasExactKeys(receipt, TOP_LEVEL_KEYS), 'receipt must use the exact canonical top-level schema and field order');
  invariant(hasExactKeys(receipt.target, TARGET_KEYS), 'receipt target must use the exact canonical schema');
  invariant(hasExactKeys(receipt.gates, GATE_KEYS), 'receipt gate set must contain every canonical gate exactly once');
  invariant(hasExactKeys(receipt.cleanup, CLEANUP_KEYS), 'receipt cleanup must use the exact canonical schema');
  for (const gateName of GATE_KEYS) {
    const gate = receipt.gates[gateName];
    invariant(hasExactKeys(gate, GATE_RESULT_KEYS), `${gateName} must use the exact gate result schema`);
    invariant(gate.status === 'PASS' && HEX_64.test(gate.evidenceSha256), `${gateName} gate must be PASS with a lowercase SHA-256 evidence digest`);
  }
  invariant(receipt.schemaVersion === 1 && receipt.scope === SCOPE, 'receipt schemaVersion or scope is invalid');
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
  invariant(HEX_64.test(receipt.rehearsalManifestSha256), 'receipt rehearsalManifestSha256 is invalid');
  invariant(HEX_64.test(receipt.approvalSha256), 'receipt approvalSha256 is invalid');
  invariant(receipt.overall === 'PASS', 'receipt overall result must be PASS');
  for (const key of CLEANUP_KEYS) invariant(receipt.cleanup[key] === true, `receipt cleanup ${key} must be true`);

  const startedAt = parseWholeSecondUtc(receipt.startedAt, 'startedAt');
  const completedAt = parseWholeSecondUtc(receipt.completedAt, 'completedAt');
  invariant(startedAt <= nowMs + CLOCK_SKEW_MS && completedAt <= nowMs + CLOCK_SKEW_MS, 'receipt timestamps are future-dated beyond the five-minute clock skew');
  invariant(completedAt >= startedAt, 'receipt completedAt is before startedAt');
  invariant(completedAt - startedAt <= MAX_DURATION_MS, 'receipt duration exceeds the twelve-hour maximum time window');
  invariant(nowMs - completedAt <= MAX_AGE_MS, 'receipt is stale and not current within 24 hours');

  const approval = parseCanonical(approvalBytes, 'approval');
  const rehearsalManifest = parseCanonical(rehearsalManifestBytes, 'rehearsal manifest');
  const imageManifest = parseCanonical(imageManifestBytes, 'image manifest');
  invariant(sha256(approvalBytes) === receipt.approvalSha256, 'approval hash does not match receipt approvalSha256');
  invariant(sha256(rehearsalManifestBytes) === receipt.rehearsalManifestSha256, 'rehearsal manifest hash does not match receipt rehearsalManifestSha256');
  invariant(sha256(imageManifestBytes) === receipt.imageManifestSha256, 'image manifest hash does not match receipt imageManifestSha256');
  validateApproval(approval, {
    expectedSha: receipt.sourceSha,
    runId: receipt.runId,
    rehearsalManifestSha256: receipt.rehearsalManifestSha256,
  });
  validateRehearsalManifest(rehearsalManifest, {
    receipt,
    imageManifestSha256: receipt.imageManifestSha256,
  });
  validateImageManifest(imageManifest, receipt.sourceSha);

  return {
    sourceSha: receipt.sourceSha,
    runId: receipt.runId,
    ageSeconds: Math.max(0, Math.floor((nowMs - completedAt) / 1000)),
  };
}

module.exports = { validateStagingReceipt };
