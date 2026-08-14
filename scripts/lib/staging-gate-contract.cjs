#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const HEX_40 = /^[0-9a-f]{40}$/;
const HEX_64 = /^[0-9a-f]{64}$/;
const IMAGE_DIGEST = /^sha256:[0-9a-f]{64}$/;
const CLOUDFLARE_ACCOUNT_ID = /^[0-9a-f]{32}$/;
const SENTRY_PROJECT_ID = /^[1-9][0-9]{0,19}$/;
const OPENAI_PROJECT_ID = /^proj_[A-Za-z0-9]{20,64}$/;
const RUN_ID = /^[0-9]{8}T[0-9]{6}Z-[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SCOPE = 'neryth-production-like-staging';
const REHEARSAL_SCOPE = 'neryth-production-like-staging-rehearsal';
const ADAPTER_CONFIG_SCOPE = 'neryth-production-like-staging-adapter-config';
const CREDENTIAL_SCOPE = 'neryth-production-like-staging-credential-secret';
const ADAPTER_SCOPE = 'neryth-production-like-staging-adapter-evidence';
const CREDENTIAL_POLICY_SCOPE = 'neryth-production-like-staging-credential-policy';
const CLEANUP_EVIDENCE_SCOPE = 'neryth-production-like-staging-cleanup-evidence';
const NODE_VERSION = '22.13.0';
const TOOL_ROLE_KEYS = Object.freeze(['git', 'sshKeygen', 'docker', 'cloudflared', 'colima', 'ps']);
const IMAGE_ROLE_KEYS = Object.freeze([
  'backend', 'frontend', 'worker', 'postgres', 'redis', 'clamav', 'faultProxy',
]);
const SERVICE_ROLE_KEYS = Object.freeze(['api', 'frontend', 'postgres', 'redis', 'clamav', 'faultProxy']);
const CORE_DEPENDENCY_KEYS = Object.freeze(['contract', 'receiptVerifier', 'journal']);
const CLEANUP_COUNT_KEYS = Object.freeze([
  'journalPendingCount', 'localObjectCount', 'remoteObjectCount',
  'productFixtureCount', 'liveProcessGroupCount',
]);
const GIT_ENVIRONMENT = Object.freeze({
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  HOME: '/nonexistent',
  LANG: 'C',
  LC_ALL: 'C',
  PATH: '/usr/bin:/bin',
});
const REVIEWED_GIT_CANDIDATES = Object.freeze([
  '/usr/bin/git',
  '/usr/local/bin/git',
  '/opt/homebrew/bin/git',
  '/Library/Developer/CommandLineTools/usr/bin/git',
  '/Applications/Xcode.app/Contents/Developer/usr/bin/git',
]);

const GATE_DEFINITIONS = Object.freeze([
  Object.freeze({
    key: 'backupRestore', slug: 'backup-restore', inputKeys: Object.freeze(['databaseCredential']), assertions: Object.freeze([
      'backupSigned', 'isolatedRestoreVerified', 'integrityReadbackVerified', 'restoredFixturesRemoved',
    ]), observations: Object.freeze([
      'backupArtifactSha256', 'backupSignatureSha256', 'sourceInventorySha256',
      'restoredInventorySha256', 'restoredFixtureCount', 'residualFixtureCount',
    ]),
  }),
  Object.freeze({
    key: 'failedDeploy', slug: 'failed-deploy', inputKeys: Object.freeze(['deploymentCredential']), assertions: Object.freeze([
      'stagingTransactionFailureInjected', 'stagingTransactionRollbackVerified',
      'previousImageVerified', 'previousSourceVerified', 'healthReadbackVerified',
    ]), observations: Object.freeze([
      'baselineImageSetSha256', 'candidateImageSetSha256', 'rollbackImageSetSha256',
      'baselineSourceSha', 'candidateSourceSha', 'rollbackSourceSha',
      'failureReadbackSha256', 'healthReadbackSha256', 'failedTransactionCount',
    ]),
  }),
  Object.freeze({
    key: 'forwardFix', slug: 'forward-fix', inputKeys: Object.freeze(['migrationCredential']), assertions: Object.freeze([
      'failedMigrationObserved', 'forwardOnlyRecoveryVerified', 'migrationStateVerified',
      'writerStateVerified',
    ]), observations: Object.freeze([
      'failedMigrationSha256', 'repairMigrationSha256', 'schemaBeforeSha256',
      'schemaAfterFailureSha256', 'schemaAfterRepairSha256', 'failedMigrationCount',
      'pendingMigrationCount', 'writerReadbackSha256',
    ]),
  }),
  Object.freeze({
    key: 'redisOutage', slug: 'redis-outage', inputKeys: Object.freeze(['redisCredential']), assertions: Object.freeze([
      'boundedFailureVerified', 'recoveryVerified', 'queueDrainVerified',
      'durableWorkLossZero', 'durableWorkDuplicationZero',
    ]), observations: Object.freeze([
      'submittedCount', 'terminalCount', 'uniqueTerminalCount', 'waitingCount',
      'activeCount', 'delayedCount', 'failedCount', 'lostCount', 'duplicateCount',
    ]),
  }),
  Object.freeze({
    key: 'providerOutage', slug: 'provider-outage', inputKeys: Object.freeze([
      'mailApiCredential', 'aiApiCredential', 'storageSecretCredential', 'scannerWriterCredential',
    ]), assertions: Object.freeze([
      'mailScopeVerified', 'mailRouteVerified', 'mailOutageVerified', 'mailRecoveryVerified',
      'mailCleanupVerified', 'aiScopeVerified', 'aiChatModelVerified',
      'aiEmbeddingModelVerified', 'aiOutageVerified', 'aiRecoveryVerified', 'aiCleanupVerified',
      'storageScopeVerified', 'storageWriteReadDeleteVerified', 'storageOutageVerified',
      'storageRecoveryVerified', 'storageCleanupVerified', 'storageSignedUrlExpiryVerified', 'scannerImageDigestVerified',
      'scannerDefinitionsDigestVerified', 'scannerCleanVerdictVerified',
      'scannerInfectedVerdictVerified', 'scannerFailedVerdictVerified',
      'scannerRagExclusionVerified', 'scannerCleanupVerified', 'productionCredentialsExcluded',
    ]), observations: Object.freeze([
      'mailIdentitySha256', 'mailRouteReadbackSha256', 'mailRestoredRouteReadbackSha256', 'mailOutageCount', 'mailRecoveryCount', 'mailResidualCount',
      'aiIdentitySha256', 'aiChatReadbackSha256', 'aiEmbeddingReadbackSha256', 'aiOutageCount', 'aiRecoveryCount', 'aiResidualCount',
      'storageIdentitySha256', 'storageReadbackSha256', 'storageOutageCount', 'storageRecoveryCount', 'storageResidualCount',
      'preexistingSignedUrlCount', 'signedUrlMaxTtlSeconds', 'signedUrlDrainDurationSeconds',
      'signedUrlExpiredCount', 'signedUrlPostExpiryDeniedCount', 'signedUrlExpiryReadbackSha256',
      'scannerIdentitySha256', 'scannerImageDigest', 'scannerDefinitionsDigest', 'scannerCleanCount', 'scannerInfectedCount',
      'scannerFailedCount', 'scannerRagExcludedCount', 'scannerResidualCount', 'productionCredentialMatchCount',
    ]),
  }),
  Object.freeze({
    key: 'secretRotation', slug: 'secret-rotation', inputKeys: Object.freeze(['currentCredential', 'replacementCredential']), assertions: Object.freeze([
      'rotationVerified', 'oldCredentialRejected', 'newCredentialAccepted', 'revokedFixtureCleanupVerified',
    ]), observations: Object.freeze([
      'preCurrentAcceptedCount', 'preReplacementRejectedCount', 'overlapCurrentAcceptedCount',
      'overlapReplacementAcceptedCount', 'postCurrentRejectedCount', 'postReplacementAcceptedCount',
      'revokedFixtureResidualCount',
    ]),
  }),
  Object.freeze({
    key: 'sentry', slug: 'sentry', inputKeys: Object.freeze(['sentryApiCredential']), assertions: Object.freeze([
      'eventDelivered', 'releaseCorrelated', 'environmentCorrelated', 'hashedEvidenceOnly',
      'projectIdentityVerified', 'sourceMapReadbackVerified', 'productionProjectExcluded',
    ]), observations: Object.freeze([
      'sentryProjectSha256', 'releaseSha', 'environmentSha256', 'deliveredEventSha256',
      'sourceMapUploadSha256', 'sourceMapReadbackSha256', 'deliveredEventCount',
      'productionProjectMatchCount',
    ]),
  }),
  Object.freeze({
    key: 'cloudflareWaf', slug: 'cloudflare-waf', inputKeys: Object.freeze(['cloudflareApiCredential']), assertions: Object.freeze([
      'hostnameScopedWafVerified', 'accountZoneVerified', 'tunnelHostnameRouteVerified',
      'challengeVerified', 'blockVerified', 'allowVerified', 'productionRulesUnchanged',
      'temporaryRulesRemoved', 'rawResponseExcluded',
    ]), observations: Object.freeze([
      'baselineRulesetSha256', 'mutatedRulesetSha256', 'restoredRulesetSha256',
      'productionRulesetBeforeSha256', 'productionRulesetAfterSha256', 'tunnelRouteSha256',
      'challengeCount', 'blockCount', 'allowCount', 'temporaryRuleCountAfter',
    ]),
  }),
]);
const CREDENTIAL_ROLE_KEYS = Object.freeze(GATE_DEFINITIONS.flatMap((gate) => gate.inputKeys));
const CREDENTIAL_CLASSES = Object.freeze({
  databaseCredential: 'postgresql-password',
  deploymentCredential: 'deployment-secret',
  migrationCredential: 'postgresql-password',
  redisCredential: 'redis-password',
  mailApiCredential: 'provider-bearer',
  aiApiCredential: 'provider-bearer',
  storageSecretCredential: 'r2-secret-access-key',
  scannerWriterCredential: 'scanner-fixture-login-password',
  currentCredential: 'email-correlation-secret',
  replacementCredential: 'email-correlation-secret',
  sentryApiCredential: 'provider-bearer',
  cloudflareApiCredential: 'provider-bearer',
});

const FORBIDDEN_AMBIENT_SEGMENTS = new Set([
  'STAGING', 'DOCKER', 'COMPOSE', 'DATABASE', 'PROVIDER', 'CREDENTIAL', 'CREDENTIALS',
]);
const DUPLICATE_TARGET_SELECTOR_FIELDS = new Set([
  'target', 'environment', 'hostname', 'host', 'targetip', 'ip', 'ipv4', 'ipv6',
  'statedirectory', 'composeproject', 'cloudflareparentzone', 'sentryorganization',
  'cloudflareaccountid', 'sentryregion', 'sentryproject', 'sentryprojectid', 'externalproviders',
  'provider', 'accountid', 'senderaddress', 'testrecipientaddress', 'projectid',
  'projectname', 'chatmodel', 'embeddingmodel', 'accesskeyid', 'bucket', 'region',
  'imagedigest', 'definitionsdigest', 'writercontract', 'zone', 'zoneid', 'url',
  'uri', 'endpoint', 'origin', 'baseurl', 'address', 'databaseurl', 'databasedsn',
  'connectionstring',
  'dockercontext', 'profile', 'vmidentitysha256',
]);
const FORBIDDEN_SECRET_SELECTOR_WORDS = new Set([
  'account', 'cluster', 'compose', 'database', 'docker', 'dsn', 'endpoint',
  'host', 'hostname', 'ip', 'origin', 'prod', 'production', 'profile', 'project',
  'redis', 'server', 'target', 'uri', 'url', 'zone',
]);

class GuardError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GuardError';
    this.exitCode = 1;
  }
}

class BlockedExternalInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BlockedExternalInputError';
    this.exitCode = 78;
  }
}

function invariant(condition, message, ErrorType = GuardError) {
  if (!condition) throw new ErrorType(message);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value, keys) {
  return isPlainObject(value) && Object.keys(value).join('\0') === keys.join('\0');
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function canonicalBytes(value) {
  return Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
}

function modeBits(stat) {
  return stat.mode & 0o777n;
}

function sameMetadata(left, right) {
  return Boolean(left && right)
    && left.dev === right.dev
    && left.ino === right.ino
    && left.uid === right.uid
    && left.gid === right.gid
    && left.mode === right.mode
    && left.nlink === right.nlink
    && left.size === right.size
    && left.mtimeNs === right.mtimeNs
    && left.ctimeNs === right.ctimeNs;
}

function assertSecureAncestorChain(file, label) {
  invariant(typeof process.getuid === 'function', `${label} owner identity is unavailable`);
  const currentUid = BigInt(process.getuid());
  let current = path.dirname(file);
  while (true) {
    let stat;
    try { stat = fs.lstatSync(current, { bigint: true }); }
    catch { throw new GuardError(`${label} ancestor metadata is unavailable`); }
    invariant(stat.isDirectory() && !stat.isSymbolicLink(), `${label} ancestor must be a real directory`);
    invariant(
      stat.uid === 0n || stat.uid === currentUid,
      `${label} ancestor must be owned by root or the current user`,
    );
    const mode = stat.mode & 0o7777n;
    const writableByOthers = (mode & 0o022n) !== 0n;
    const trustedStickyRoot = stat.uid === 0n && (mode & 0o1000n) !== 0n;
    invariant(
      !writableByOthers || trustedStickyRoot,
      `${label} ancestor must not permit an untrusted rename or replacement`,
    );
    invariant(fs.realpathSync.native(current) === current, `${label} ancestor must be canonical`);
    if (current === path.parse(current).root) break;
    current = path.dirname(current);
  }
}

function requireCanonicalExistingPath(file, label) {
  invariant(typeof file === 'string' && path.isAbsolute(file), `${label} path must be absolute`);
  invariant(path.normalize(file) === file, `${label} path must be normalized`);
  let real;
  try {
    real = fs.realpathSync.native(file);
  } catch (error) {
    if (error?.code === 'ENOENT') throw new BlockedExternalInputError(`${label} is missing`);
    throw new GuardError(`${label} canonical path could not be resolved`);
  }
  invariant(real === file, `${label} path must be canonical and contain no symlink ancestor`);
  assertSecureAncestorChain(file, label);
}

function readExactBoundedDescriptor(descriptor, expectedSizeBigInt, label) {
  const expectedSize = Number(expectedSizeBigInt);
  invariant(Number.isSafeInteger(expectedSize) && expectedSize > 0, `${label} prebound size is unsafe`);
  const bytes = Buffer.allocUnsafe(expectedSize);
  let offset = 0;
  while (offset < expectedSize) {
    const length = Math.min(64 * 1024, expectedSize - offset);
    const count = fs.readSync(descriptor, bytes, offset, length, offset);
    if (count === 0) break;
    offset += count;
  }
  invariant(offset === expectedSize, `${label} byte count changed during read`);
  const probe = Buffer.allocUnsafe(1);
  invariant(fs.readSync(descriptor, probe, 0, 1, expectedSize) === 0, `${label} grew beyond its prebound size during read`);
  return bytes;
}

function readBoundFile(file, options = {}) {
  const {
    label = 'input',
    maxBytes = 1024 * 1024,
    mode = null,
    executable = false,
    allowRootOwner = false,
  } = options;
  invariant(Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= 256 * 1024 * 1024, `${label} maxBytes must be a safe bounded positive integer`);
  requireCanonicalExistingPath(file, label);
  let before;
  try {
    before = fs.lstatSync(file, { bigint: true });
  } catch (error) {
    if (error?.code === 'ENOENT') throw new BlockedExternalInputError(`${label} is missing`);
    throw new GuardError(`${label} metadata is unavailable`);
  }
  invariant(before.isFile() && !before.isSymbolicLink(), `${label} must be a regular non-symlink file`);
  invariant(typeof process.getuid === 'function', `${label} current owner identity is unavailable`);
  const currentUid = BigInt(process.getuid());
  invariant(
    before.uid === currentUid || (allowRootOwner && before.uid === 0n),
    `${label} must be owned by the current user${allowRootOwner ? ' or root' : ''}`,
  );
  invariant(before.nlink === 1n, `${label} must have exactly one link`);
  invariant(before.size > 0n && before.size <= BigInt(maxBytes), `${label} size is outside its byte bound`);
  if (mode !== null) invariant(modeBits(before) === BigInt(mode), `${label} must use exact mode 0${mode.toString(8)}`);
  invariant((modeBits(before) & 0o022n) === 0n, `${label} must not be group/world writable`);
  if (executable) {
    invariant((modeBits(before) & 0o100n) !== 0n, `${label} must be executable by its owner`);
  }

  let descriptor;
  let opened;
  let readback;
  let bytes;
  try {
    invariant(Boolean(fs.constants.O_NOFOLLOW), `${label} cannot be read without O_NOFOLLOW support`);
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    opened = fs.fstatSync(descriptor, { bigint: true });
    invariant(sameMetadata(before, opened), `${label} identity changed before read`);
    bytes = readExactBoundedDescriptor(descriptor, before.size, label);
    readback = fs.fstatSync(descriptor, { bigint: true });
  } catch (error) {
    if (error instanceof GuardError || error instanceof BlockedExternalInputError) throw error;
    throw new GuardError(`${label} could not be read safely: ${error?.code || 'read_failure'}`);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
  let after;
  try {
    after = fs.lstatSync(file, { bigint: true });
  } catch {
    throw new GuardError(`${label} disappeared during readback`);
  }
  invariant(bytes.length === Number(before.size), `${label} byte count changed during read`);
  invariant(sameMetadata(opened, readback) && sameMetadata(readback, after), `${label} changed during bound read`);
  invariant(fs.realpathSync.native(file) === file, `${label} path changed during bound read`);
  return Object.freeze({
    path: file,
    bytes: Buffer.from(bytes),
    sha256: sha256(bytes),
    metadata: before,
    options: Object.freeze({ label, maxBytes, mode, executable, allowRootOwner }),
  });
}

function reattestBoundFile(binding) {
  invariant(binding && Buffer.isBuffer(binding.bytes), 'bound file attestation is invalid');
  const current = readBoundFile(binding.path, binding.options);
  invariant(current.sha256 === binding.sha256 && current.bytes.equals(binding.bytes), `${binding.options.label} bytes changed after preflight`);
  invariant(sameMetadata(current.metadata, binding.metadata), `${binding.options.label} metadata changed after preflight`);
  return current;
}

function parseCanonicalJson(binding, label) {
  let value;
  try {
    value = JSON.parse(binding.bytes.toString('utf8'));
  } catch {
    throw new GuardError(`${label} JSON is invalid`);
  }
  invariant(binding.bytes.equals(canonicalBytes(value)), `${label} must be canonical JSON with one trailing newline`);
  return value;
}

function rejectAmbientEnvironment(environment = process.env) {
  for (const name of Object.keys(environment)) {
    const segments = name.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
    if (segments.some((segment) => FORBIDDEN_AMBIENT_SEGMENTS.has(segment))) {
      throw new GuardError(`Ambient environment variable is forbidden: ${name}`);
    }
  }
}

function validateProspectiveCanonicalDirectory(directory, label) {
  invariant(typeof directory === 'string' && path.isAbsolute(directory), `${label} must be absolute`);
  invariant(path.normalize(directory) === directory && path.resolve(directory) === directory, `${label} must be normalized`);
  const missing = [];
  let ancestor = directory;
  let stat;
  while (true) {
    try {
      stat = fs.lstatSync(ancestor, { bigint: true });
      break;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw new GuardError(`${label} identity could not be inspected`);
      const parent = path.dirname(ancestor);
      invariant(parent !== ancestor, `${label} has no existing ancestor`);
      missing.unshift(path.basename(ancestor));
      ancestor = parent;
    }
  }
  invariant(stat.isDirectory() && !stat.isSymbolicLink(), `${label} must have a real non-symlink ancestor`);
  const canonical = path.join(fs.realpathSync.native(ancestor), ...missing);
  invariant(canonical === directory, `${label} must be canonical and symlink-free`);
  return canonical;
}

function validateProspectiveCanonicalFile(file, parentDirectory, label) {
  invariant(typeof file === 'string' && path.isAbsolute(file), `${label} must be absolute`);
  invariant(path.normalize(file) === file && path.resolve(file) === file, `${label} must be normalized`);
  invariant(
    file.startsWith(`${parentDirectory}${path.sep}`) && path.dirname(file) === parentDirectory,
    `${label} must be a strict direct child of the staging state directory`,
  );
  validateProspectiveCanonicalDirectory(path.dirname(file), `${label} parent`);
  try {
    const stat = fs.lstatSync(file, { bigint: true });
    invariant(stat.isFile() && !stat.isSymbolicLink(), `${label} must be a regular non-symlink file`);
    invariant(stat.uid === BigInt(process.getuid()) && stat.nlink === 1n && modeBits(stat) === 0o600n, `${label} existing identity is unsafe`);
    invariant(fs.realpathSync.native(file) === file, `${label} existing path must be canonical`);
    return 'existing';
  } catch (error) {
    if (error?.code === 'ENOENT') return 'absent';
    if (error instanceof GuardError) throw error;
    throw new GuardError(`${label} identity could not be inspected`);
  }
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
  invariant(
    hasExactKeys(value, ['mail', 'ai', 'storage', 'scanner']),
    'rehearsal external providers must use the exact ordered schema',
  );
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
  return Object.freeze({
    mail: Object.freeze({ ...value.mail }),
    ai: Object.freeze({ ...value.ai }),
    storage: Object.freeze({ ...value.storage }),
    scanner: Object.freeze({ ...value.scanner }),
  });
}

function validateTarget(target) {
  invariant(hasExactKeys(target, [
    'environment', 'hostname', 'targetIp', 'stateDirectory', 'composeProject', 'cloudflareParentZone',
    'cloudflareAccountId', 'sentryOrganization', 'sentryRegion', 'sentryProject', 'sentryProjectId', 'externalProviders',
  ]), 'rehearsal target must use the exact schema');
  invariant(target.environment === 'staging', 'rehearsal target must be staging');
  const hostname = target.hostname;
  invariant(
    typeof hostname === 'string'
      && hostname.length <= 253
      && hostname === hostname.toLowerCase()
      && hostname.includes('.')
      && hostname.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
      && hostname.split('.').some((label) => label === 'staging' || label.startsWith('staging-'))
      && !['neryth.com', 'app.neryth.com', 'admin.neryth.com'].includes(hostname),
    'rehearsal target hostname must be a strict staging FQDN',
  );
  invariant(
    typeof target.cloudflareParentZone === 'string'
      && target.cloudflareParentZone.length <= 253
      && target.cloudflareParentZone === target.cloudflareParentZone.toLowerCase()
      && target.cloudflareParentZone.includes('.')
      && target.cloudflareParentZone.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)),
    'rehearsal Cloudflare parent zone must be a canonical FQDN',
  );
  invariant(
    hostname.endsWith(`.${target.cloudflareParentZone}`),
    'rehearsal target hostname must be a strict staging child of the Cloudflare parent zone',
  );
  invariant(
    typeof target.cloudflareAccountId === 'string'
      && CLOUDFLARE_ACCOUNT_ID.test(target.cloudflareAccountId),
    'rehearsal Cloudflare account ID must be canonical lowercase 32-hex',
  );
  invariant(
    target.targetIp === '127.0.0.1',
    'rehearsal target IP must be the exact loopback origin 127.0.0.1',
  );

  const stateDirectory = validateProspectiveCanonicalDirectory(target.stateDirectory, 'rehearsal state directory');
  const productionRoot = '/home/nerythdeploy/.local/state/neryth';
  invariant(
    stateDirectory !== productionRoot
      && !stateDirectory.startsWith(`${productionRoot}${path.sep}`)
      && !productionRoot.startsWith(`${stateDirectory}${path.sep}`),
    'rehearsal state directory must not overlap production',
  );
  const segments = stateDirectory.toLowerCase().split(path.sep).filter(Boolean);
  invariant(
    segments.some((segment) => segment.includes('staging'))
      && !segments.some((segment) => segment.includes('production') || /^(?:prod|production)$/.test(segment)),
    'rehearsal state directory must carry only a staging marker',
  );
  invariant(
    typeof target.composeProject === 'string'
      && /^neryth-staging-[a-z0-9][a-z0-9_-]{0,62}$/.test(target.composeProject)
      && !/prod(?:uction)?/i.test(target.composeProject),
    'rehearsal Compose project must be staging-only',
  );
  invariant(
    typeof target.sentryOrganization === 'string'
      && /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(target.sentryOrganization),
    'rehearsal Sentry organization must be a canonical slug',
  );
  invariant(target.sentryRegion === 'us' || target.sentryRegion === 'de', 'rehearsal Sentry region must be us or de');
  invariant(
    typeof target.sentryProject === 'string'
      && /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(target.sentryProject)
      && target.sentryProject.split('-').includes('staging')
      && !/(?:^|-)prod(?:uction)?(?:-|$)/.test(target.sentryProject),
    'rehearsal Sentry project must be staging-only',
  );
  invariant(
    typeof target.sentryProjectId === 'string' && SENTRY_PROJECT_ID.test(target.sentryProjectId),
    'rehearsal Sentry project ID must be a canonical positive decimal identifier',
  );
  const externalProviders = validateExternalProviders(target.externalProviders, target.cloudflareAccountId);
  return Object.freeze({ ...target, stateDirectory, externalProviders });
}

function rejectDuplicateTargetSelectors(value, location = '$.inputs') {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => rejectDuplicateTargetSelectors(entry, `${location}[${index}]`));
    return;
  }
  if (!isPlainObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    const normalized = key.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
    invariant(
      !DUPLICATE_TARGET_SELECTOR_FIELDS.has(normalized),
      `adapter config contains a second target selector at ${location}.${key}`,
    );
    rejectDuplicateTargetSelectors(child, `${location}.${key}`);
  }
}

function validateAdapterConfig(value, definition, manifestTarget) {
  invariant(
    definition && GATE_DEFINITIONS.includes(definition),
    'adapter config gate definition is invalid',
  );
  invariant(hasExactKeys(value, [
    'schemaVersion', 'scope', 'gate', 'target', 'inputs',
  ]), `${definition.slug} config must use the exact adapter config schema`);
  invariant(
    value.schemaVersion === 3 && value.scope === ADAPTER_CONFIG_SCOPE,
    `${definition.slug} config schemaVersion or scope is invalid`,
  );
  invariant(value.gate === definition.slug, `${definition.slug} config gate binding is invalid`);
  const configTarget = validateTarget(value.target);
  invariant(
    canonicalBytes(configTarget).equals(canonicalBytes(manifestTarget)),
    `${definition.slug} config target descriptor does not exactly match the rehearsal manifest`,
  );
  invariant(
    hasExactKeys(value.inputs, definition.inputKeys),
    `${definition.slug} config inputs must use the exact credential-only allowlist`,
  );
  rejectDuplicateTargetSelectors(value.inputs);
  for (const inputKey of definition.inputKeys) {
    const binding = value.inputs[inputKey];
    invariant(
      hasExactKeys(binding, ['path', 'sha256'])
        && typeof binding.path === 'string'
        && path.isAbsolute(binding.path)
        && path.normalize(binding.path) === binding.path
        && HEX_64.test(binding.sha256),
      `${definition.slug} config input ${inputKey} must be an exact absolute path/hash binding`,
    );
    const pathSegments = binding.path.toLowerCase().split(path.sep).filter(Boolean);
    invariant(
      pathSegments.some((segment) => segment.includes('staging'))
        && !pathSegments.some((segment) => /(?:^|[-_.])prod(?:uction)?(?:$|[-_.])/.test(segment)),
      `${definition.slug} config input ${inputKey} path must be staging-only`,
    );
  }
  return Object.freeze({ ...value, target: configTarget });
}

function decodeCanonicalSecret(value, label) {
  invariant(typeof value === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(value), `${label} must be canonical base64`);
  const decoded = Buffer.from(value, 'base64');
  invariant(decoded.length > 0 && decoded.toString('base64') === value, `${label} must be canonical base64`);
  return decoded;
}

function rejectSecretSelectors(text, label) {
  const lower = text.toLowerCase();
  const words = lower.split(/[^a-z0-9]+/).filter(Boolean);
  invariant(
    !words.some((word) => FORBIDDEN_SECRET_SELECTOR_WORDS.has(word))
      && !/(?:https?|redis|postgres(?:ql)?):\/\//i.test(text)
      && !/(?:^|[^0-9])(?:[0-9]{1,3}\.){3}[0-9]{1,3}(?:$|[^0-9])/.test(text)
      && !/(?:^|[._~:@/-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?=$|[._~:@/-])/i.test(text)
      && !/(?:dsn|database|hostname|endpoint|resource|bucket|zone|project|account)\s*[:=]/i.test(text),
    `${label} contains URL/URI/hostname/IP/DSN/resource-selector material`,
  );
}

function validateCredentialSecret(value, { definition, inputKey, targetSha256, runId }) {
  invariant(
    definition && GATE_DEFINITIONS.includes(definition) && definition.inputKeys.includes(inputKey),
    'credential gate/input binding is invalid',
  );
  invariant(hasExactKeys(value, [
    'schemaVersion', 'scope', 'runId', 'gate', 'input', 'targetSha256', 'credentialClass',
    'secretMaterialBase64',
  ]), `${definition.slug} ${inputKey} credential must use the exact secret-only schema`);
  invariant(
    value.schemaVersion === 2 && value.scope === CREDENTIAL_SCOPE,
    `${definition.slug} ${inputKey} credential schemaVersion or scope is invalid`,
  );
  invariant(value.runId === runId, `${definition.slug} ${inputKey} credential run binding is invalid`);
  invariant(
    value.gate === definition.slug && value.input === inputKey,
    `${definition.slug} ${inputKey} credential gate/input binding is invalid`,
  );
  invariant(
    value.targetSha256 === targetSha256,
    `${definition.slug} ${inputKey} credential target binding is invalid`,
  );
  invariant(
    value.credentialClass === CREDENTIAL_CLASSES[inputKey],
    `${definition.slug} ${inputKey} credential class is not the exact role-specific class`,
  );
  const label = `${definition.slug} ${inputKey} credential secret material`;
  const decoded = decodeCanonicalSecret(value.secretMaterialBase64, label);
  if (value.credentialClass === 'provider-bearer') {
    invariant(decoded.length >= 32 && decoded.length <= 4096, `${label} must be 32..4096 bytes`);
    const token = decoded.toString('ascii');
    invariant(Buffer.from(token, 'ascii').equals(decoded)
      && /^[A-Za-z0-9._~+/-]+={0,2}$/.test(token), `${label} must use the visible ASCII bearer-token character set`);
    rejectSecretSelectors(token, label);
  } else if (value.credentialClass === 'scanner-fixture-login-password') {
    invariant(decoded.length >= 32 && decoded.length <= 128 && /^[A-Za-z0-9]+$/.test(decoded.toString('latin1')), `${label} must be 32..128 ASCII alphanumeric bytes`);
  } else if (value.credentialClass === 'r2-secret-access-key') {
    const token = decoded.toString('latin1');
    invariant(decoded.length >= 32 && decoded.length <= 128 && (decoded.length === 64 && /^[0-9a-f]{64}$/.test(token) || /^[A-Za-z0-9+/]+={0,2}$/.test(token)), `${label} must be official lowercase 64-hex or canonical base64-compatible material`);
    rejectSecretSelectors(token, label);
  } else if (value.credentialClass === 'email-correlation-secret') {
    const token = decoded.toString('latin1');
    invariant(decoded.length >= 64 && decoded.length <= 512 && /^[A-Za-z0-9._~+/-]+={0,2}$/.test(token), `${label} must be a narrow 64..512 byte email correlation secret`);
  } else {
    const token = decoded.toString('latin1');
    invariant(decoded.length >= 32 && decoded.length <= 128 && /^[A-Za-z0-9._~-]+$/.test(token), `${label} must be a narrow 32..128 byte role secret`);
  }
  return Object.freeze({ ...value });
}

function validateCredentialPolicy(value) {
  invariant(
    hasExactKeys(value, ['schemaVersion', 'scope', 'roles'])
      && value.schemaVersion === 2
      && value.scope === CREDENTIAL_POLICY_SCOPE
      && hasExactKeys(value.roles, CREDENTIAL_ROLE_KEYS),
    'credential policy v2 must use the exact canonical credential role map in order',
  );
  const global = new Set();
  for (const role of CREDENTIAL_ROLE_KEYS) {
    const sets = value.roles[role];
    invariant(
      hasExactKeys(sets, ['active', 'previous', 'overlap']),
      `credential policy ${role} must cover active, previous and overlap sets in order`,
    );
    for (const setName of ['active', 'previous', 'overlap']) {
      const digests = sets[setName];
      invariant(Array.isArray(digests) && (setName !== 'active' || digests.length > 0), `credential policy ${role}.${setName} must be an array and active must be non-empty`);
      invariant(digests.every((digest) => typeof digest === 'string' && HEX_64.test(digest)), `credential policy ${role}.${setName} must contain lowercase SHA-256 digests`);
      invariant(digests.every((digest, index) => index === 0 || digests[index - 1] < digest), `credential policy ${role}.${setName} must be sorted and unique`);
      for (const digest of digests) global.add(digest);
    }
  }
  return Object.freeze({ ...value, digests: Object.freeze([...global]) });
}

function validateImageManifest(value, expectedSha) {
  invariant(hasExactKeys(value, ['schemaVersion', 'sourceSha', 'images', 'definitions', 'sourceMaps', 'baseline']), 'image manifest must use the exact v2 schema');
  invariant(value.schemaVersion === 2 && value.sourceSha === expectedSha, 'image manifest v2 source SHA binding is invalid');
  invariant(hasExactKeys(value.images, IMAGE_ROLE_KEYS), 'image manifest images must use the exact seven-role schema');
  invariant(Object.values(value.images).every((digest) => typeof digest === 'string' && IMAGE_DIGEST.test(digest)), 'image manifest digests are invalid');
  for (const [label, binding] of [['definitions', value.definitions], ['source-map', value.sourceMaps]]) {
    invariant(hasExactKeys(binding, label === 'definitions' ? ['manifestPath', 'manifestSha256'] : ['manifestPath', 'manifestSha256', 'servedJsSha256'])
      && path.isAbsolute(binding.manifestPath) && path.normalize(binding.manifestPath) === binding.manifestPath
      && HEX_64.test(binding.manifestSha256)
      && (label === 'definitions' || HEX_64.test(binding.servedJsSha256)), `image ${label} manifest binding is invalid`);
  }
  invariant(hasExactKeys(value.baseline, ['sourceSha', 'capturedAt', 'images']), 'image baseline metadata must be semantic and exact');
  invariant(HEX_40.test(value.baseline.sourceSha) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value.baseline.capturedAt), 'image baseline metadata is invalid');
  invariant(hasExactKeys(value.baseline.images, IMAGE_ROLE_KEYS) && Object.values(value.baseline.images).every((digest) => IMAGE_DIGEST.test(digest)), 'image baseline image set is invalid');
  invariant(value.baseline.sourceSha !== expectedSha
    && ['backend', 'frontend', 'worker'].some((role) => value.baseline.images[role] !== value.images[role]),
  'image baseline must differ from the candidate source and application image set');
}

function validateApproval(value, { expectedSha, runId, rehearsalSha256 }) {
  invariant(hasExactKeys(value, [
    'schemaVersion', 'decision', 'scope', 'target', 'sourceSha', 'runId',
    'rehearsalManifestSha256', 'gates',
  ]), 'approval must use the exact v2 schema');
  invariant(value.schemaVersion === 2, 'approval schemaVersion must be 2');
  invariant(value.decision === 'STAGING_REHEARSAL_APPROVED' && value.scope === SCOPE && value.target === 'staging', 'approval decision or scope is invalid');
  invariant(value.sourceSha === expectedSha && value.runId === runId, 'approval run/source binding is invalid');
  invariant(value.rehearsalManifestSha256 === rehearsalSha256, 'approval rehearsal manifest hash binding is invalid');
  invariant(
    Array.isArray(value.gates)
      && value.gates.length === GATE_DEFINITIONS.length
      && value.gates.every((gate, index) => gate === GATE_DEFINITIONS[index].slug),
    'approval gates must contain every canonical gate exactly once in order',
  );
}

function validateManifestShape(value, { expectedSha, runId }) {
  invariant(hasExactKeys(value, [
    'schemaVersion', 'scope', 'run', 'source', 'image', 'runtime', 'lifecycle',
    'target', 'adapters', 'credentialPolicy', 'signing',
  ]), 'rehearsal manifest must use the exact ordered v4 schema');
  invariant(value.schemaVersion === 4 && value.scope === REHEARSAL_SCOPE, 'rehearsal manifest v4 schemaVersion or scope is invalid');
  invariant(hasExactKeys(value.run, ['id']) && value.run.id === runId, 'rehearsal manifest run binding is invalid');
  invariant(hasExactKeys(value.source, ['sha']) && value.source.sha === expectedSha, 'rehearsal manifest source binding is invalid');
  invariant(hasExactKeys(value.image, ['manifestPath', 'manifestSha256']) && path.isAbsolute(value.image.manifestPath) && HEX_64.test(value.image.manifestSha256), 'rehearsal manifest image binding is invalid');
  invariant(hasExactKeys(value.runtime, ['sharedCore', 'coreDependencies', 'composition', 'infrastructure', 'isolation', 'node', 'tools']), 'rehearsal runtime must use the exact ordered schema');
  for (const [label, binding] of [['shared core', value.runtime.sharedCore], ['composition', value.runtime.composition]]) {
    invariant(hasExactKeys(binding, ['path', 'sha256']) && path.isAbsolute(binding.path) && path.normalize(binding.path) === binding.path && HEX_64.test(binding.sha256), `${label} binding is invalid`);
  }
  invariant(hasExactKeys(value.runtime.coreDependencies, CORE_DEPENDENCY_KEYS), 'runtime core dependencies must use the exact ordered schema');
  for (const role of CORE_DEPENDENCY_KEYS) {
    const binding = value.runtime.coreDependencies[role];
    invariant(hasExactKeys(binding, ['path', 'sha256']) && path.isAbsolute(binding.path)
      && path.normalize(binding.path) === binding.path && HEX_64.test(binding.sha256),
    `runtime core dependency ${role} binding is invalid`);
  }
  invariant(hasExactKeys(value.runtime.infrastructure, ['path', 'sha256'])
    && path.isAbsolute(value.runtime.infrastructure.path) && path.normalize(value.runtime.infrastructure.path) === value.runtime.infrastructure.path
    && HEX_64.test(value.runtime.infrastructure.sha256), 'infrastructure binding is invalid');
  invariant(hasExactKeys(value.runtime.isolation, ['provider', 'profile', 'dockerContext', 'targetIp', 'vmIdentitySha256'])
    && value.runtime.isolation.provider === 'colima'
    && /^neryth-staging-[a-z0-9][a-z0-9_-]{0,62}$/.test(value.runtime.isolation.profile)
    && value.runtime.isolation.dockerContext === `colima-${value.runtime.isolation.profile}`
    && value.runtime.isolation.targetIp === '127.0.0.1'
    && HEX_64.test(value.runtime.isolation.vmIdentitySha256)
    && !/prod(?:uction)?/i.test(`${value.runtime.isolation.profile}:${value.runtime.isolation.dockerContext}`),
  'runtime isolation must bind an exact loopback-only staging Colima identity');
  invariant(hasExactKeys(value.runtime.node, ['path', 'sha256', 'version'])
    && path.isAbsolute(value.runtime.node.path) && path.normalize(value.runtime.node.path) === value.runtime.node.path
    && HEX_64.test(value.runtime.node.sha256) && value.runtime.node.version === NODE_VERSION,
  'runtime Node 22.13.0 binding is invalid');
  invariant(hasExactKeys(value.runtime.tools, TOOL_ROLE_KEYS), 'runtime tools must use the exact reviewed role order');
  for (const role of TOOL_ROLE_KEYS) {
    const binding = value.runtime.tools[role];
    invariant(hasExactKeys(binding, ['path', 'sha256'])
      && path.isAbsolute(binding.path) && path.normalize(binding.path) === binding.path
      && HEX_64.test(binding.sha256),
    `runtime ${role} tool binding is invalid`);
  }
  invariant(hasExactKeys(value.lifecycle, [
    'executablePath', 'executableSha256', 'configPath', 'configSha256', 'dependencies',
    'journalPath', 'cleanupEvidencePath',
  ]), 'lifecycle must use the exact executable/config/output schema');
  invariant(path.isAbsolute(value.lifecycle.executablePath) && HEX_64.test(value.lifecycle.executableSha256)
    && path.isAbsolute(value.lifecycle.configPath) && HEX_64.test(value.lifecycle.configSha256),
  'lifecycle executable/config binding is invalid');
  invariant(Array.isArray(value.lifecycle.dependencies) && value.lifecycle.dependencies.length <= 32
    && value.lifecycle.dependencies.every((binding) => hasExactKeys(binding, ['path', 'sha256'])
      && path.isAbsolute(binding.path) && path.normalize(binding.path) === binding.path && HEX_64.test(binding.sha256))
    && new Set(value.lifecycle.dependencies.map((binding) => binding.path)).size === value.lifecycle.dependencies.length,
  'lifecycle dependencies must be an exact bounded ordered binding array');
  invariant(hasExactKeys(value.adapters, GATE_DEFINITIONS.map((gate) => gate.key)), 'rehearsal manifest adapters must contain all eight canonical gates in order');
  for (const definition of GATE_DEFINITIONS) {
    const adapter = value.adapters[definition.key];
    invariant(hasExactKeys(adapter, [
      'executablePath', 'executableSha256', 'configPath', 'configSha256', 'dependencies',
    ]), `${definition.slug} adapter binding must use the exact schema`);
    invariant(path.isAbsolute(adapter.executablePath) && HEX_64.test(adapter.executableSha256), `${definition.slug} executable binding is invalid`);
    invariant(path.isAbsolute(adapter.configPath) && HEX_64.test(adapter.configSha256), `${definition.slug} config binding is invalid`);
    invariant(Array.isArray(adapter.dependencies) && adapter.dependencies.length > 0 && adapter.dependencies.length <= 32,
      `${definition.slug} dependencies must be a bounded non-empty ordered array`);
    invariant(adapter.dependencies.every((binding) => hasExactKeys(binding, ['path', 'sha256'])
      && path.isAbsolute(binding.path) && path.normalize(binding.path) === binding.path && HEX_64.test(binding.sha256)),
    `${definition.slug} dependency binding is invalid`);
    invariant(new Set(adapter.dependencies.map((binding) => binding.path)).size === adapter.dependencies.length,
      `${definition.slug} dependency paths must be unique`);
  }
  invariant(
    hasExactKeys(value.credentialPolicy, ['path', 'sha256'])
      && typeof value.credentialPolicy.path === 'string'
      && path.isAbsolute(value.credentialPolicy.path)
      && path.normalize(value.credentialPolicy.path) === value.credentialPolicy.path
      && HEX_64.test(value.credentialPolicy.sha256),
    'rehearsal credential policy binding is invalid',
  );
  invariant(
    hasExactKeys(value.signing, ['privateKeyPath', 'privateKeySha256'])
      && path.isAbsolute(value.signing.privateKeyPath)
      && HEX_64.test(value.signing.privateKeySha256),
    'rehearsal signing key binding is invalid',
  );
}

function loadExecutionContract({
  approvalPath,
  rehearsalManifestPath,
  expectedSha,
  runId,
  expectedSharedCorePath,
  expectedCoreDependencyPaths,
  recoveryOnly = false,
  environment = process.env,
} = {}) {
  invariant(typeof expectedSha === 'string' && HEX_40.test(expectedSha), 'expected SHA must be lowercase full 40-hex');
  invariant(typeof runId === 'string' && RUN_ID.test(runId), 'run ID is invalid');
  if (!recoveryOnly) rejectAmbientEnvironment(environment);
  const manifestBinding = readBoundFile(rehearsalManifestPath, { label: 'rehearsal manifest', maxBytes: 1024 * 1024, mode: 0o600 });
  const manifest = parseCanonicalJson(manifestBinding, 'rehearsal manifest');
  validateManifestShape(manifest, { expectedSha, runId });
  const activeSharedCorePath = expectedSharedCorePath ?? manifest.runtime.sharedCore.path;
  invariant(typeof activeSharedCorePath === 'string'
    && path.isAbsolute(activeSharedCorePath)
    && fs.realpathSync.native(activeSharedCorePath) === activeSharedCorePath
    && manifest.runtime.sharedCore.path === activeSharedCorePath,
  'shared core binding must name the exact canonical active runtime path');
  const approvalBinding = readBoundFile(approvalPath, { label: 'approval', maxBytes: 64 * 1024, mode: 0o600 });
  const approval = parseCanonicalJson(approvalBinding, 'approval');
  validateApproval(approval, { expectedSha, runId, rehearsalSha256: manifestBinding.sha256 });

  const target = validateTarget(manifest.target);
  const targetSha256 = sha256(canonicalBytes(target));
  const isolationSha256 = sha256(canonicalBytes(manifest.runtime.isolation));
  invariant(manifest.runtime.isolation.targetIp === target.targetIp, 'runtime isolation loopback target does not match the manifest target');
  const journalState = validateProspectiveCanonicalFile(manifest.lifecycle.journalPath, target.stateDirectory, 'staging transaction journal');
  const cleanupState = validateProspectiveCanonicalFile(manifest.lifecycle.cleanupEvidencePath, target.stateDirectory, 'staging cleanup evidence');
  const imageBinding = readBoundFile(manifest.image.manifestPath, { label: 'image manifest', maxBytes: 256 * 1024, mode: 0o600 });
  invariant(imageBinding.sha256 === manifest.image.manifestSha256, 'rehearsal image manifest hash binding is invalid');
  const image = parseCanonicalJson(imageBinding, 'image manifest');
  validateImageManifest(image, expectedSha);
  let definitionsBinding;
  let definitionsArtifact;
  let sourceMapsBinding;
  let sourceMapBundle;
  if (!recoveryOnly) {
  definitionsBinding = readBoundFile(image.definitions.manifestPath, {
    label: 'scanner definitions manifest', maxBytes: 256 * 1024, mode: 0o600,
  });
  invariant(definitionsBinding.sha256 === image.definitions.manifestSha256, 'definitions manifest hash binding is invalid');
  const definitions = parseCanonicalJson(definitionsBinding, 'scanner definitions manifest');
  invariant(hasExactKeys(definitions, [
    'schemaVersion', 'clamavImageDigest', 'definitionsArtifactPath',
    'definitionsArtifactSha256', 'definitionsDigest', 'capturedAt',
  ])
    && definitions.schemaVersion === 1
    && definitions.clamavImageDigest === image.images.clamav
    && typeof definitions.definitionsArtifactPath === 'string'
    && path.isAbsolute(definitions.definitionsArtifactPath)
    && path.normalize(definitions.definitionsArtifactPath) === definitions.definitionsArtifactPath
    && HEX_64.test(definitions.definitionsArtifactSha256)
    && definitions.definitionsDigest === `sha256:${definitions.definitionsArtifactSha256}`
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(definitions.capturedAt)
    && Number.isFinite(Date.parse(definitions.capturedAt))
    && Date.parse(definitions.capturedAt) <= Date.now() + 5 * 60 * 1000
    && Date.now() - Date.parse(definitions.capturedAt) <= 24 * 60 * 60 * 1000,
  'scanner definitions manifest semantic binding or 24-hour freshness is invalid');
  definitionsArtifact = readBoundFile(definitions.definitionsArtifactPath, {
    label: 'scanner definitions artifact', maxBytes: 256 * 1024 * 1024, mode: 0o600,
  });
  invariant(definitionsArtifact.sha256 === definitions.definitionsArtifactSha256, 'scanner definitions artifact hash binding is invalid');
  sourceMapsBinding = readBoundFile(image.sourceMaps.manifestPath, {
    label: 'hidden source-map manifest', maxBytes: 256 * 1024, mode: 0o600,
  });
  invariant(sourceMapsBinding.sha256 === image.sourceMaps.manifestSha256, 'hidden source-map manifest hash binding is invalid');
  const sourceMaps = parseCanonicalJson(sourceMapsBinding, 'hidden source-map manifest');
  invariant(hasExactKeys(sourceMaps, [
    'schemaVersion', 'sourceSha', 'frontendImageDigest', 'servedJsSetSha256',
    'hiddenSourceMapSetSha256', 'bundlePath', 'bundleSha256', 'mapsExcludedFromImage',
  ])
    && sourceMaps.schemaVersion === 2 && sourceMaps.sourceSha === expectedSha
    && sourceMaps.frontendImageDigest === image.images.frontend
    && sourceMaps.servedJsSetSha256 === image.sourceMaps.servedJsSha256
    && HEX_64.test(sourceMaps.hiddenSourceMapSetSha256)
    && typeof sourceMaps.bundlePath === 'string' && path.isAbsolute(sourceMaps.bundlePath)
    && path.normalize(sourceMaps.bundlePath) === sourceMaps.bundlePath
    && HEX_64.test(sourceMaps.bundleSha256)
    && sourceMaps.mapsExcludedFromImage === true,
  'source-map served-JS equality or semantic binding is invalid');
  sourceMapBundle = readBoundFile(sourceMaps.bundlePath, {
    label: 'hidden source-map bundle', maxBytes: 64 * 1024 * 1024, mode: 0o600,
  });
  invariant(sourceMapBundle.sha256 === sourceMaps.bundleSha256, 'hidden source-map bundle hash binding is invalid');
  invariant(target.externalProviders.scanner.imageDigest === image.images.clamav
    && target.externalProviders.scanner.definitionsDigest === definitions.definitionsDigest,
  'target scanner identity must equal the image and definitions manifests');
  }

  const sharedCore = readBoundFile(manifest.runtime.sharedCore.path, { label: 'shared core binding', maxBytes: 16 * 1024 * 1024 });
  invariant(sharedCore.sha256 === manifest.runtime.sharedCore.sha256, 'shared core binding hash is invalid');
  const coreDependencies = Object.freeze(Object.fromEntries(CORE_DEPENDENCY_KEYS.map((role) => {
    const declared = manifest.runtime.coreDependencies[role];
    const expectedPath = expectedCoreDependencyPaths?.[role] ?? declared.path;
    invariant(declared.path === expectedPath, `runtime core dependency ${role} is not the exact active path`);
    const binding = readBoundFile(declared.path, { label: `runtime core dependency ${role}`, maxBytes: 16 * 1024 * 1024 });
    invariant(binding.sha256 === declared.sha256, `runtime core dependency ${role} hash binding is invalid`);
    return [role, binding];
  })));
  const composition = readBoundFile(manifest.runtime.composition.path, { label: 'composition binding', maxBytes: 16 * 1024 * 1024, executable: true });
  invariant(composition.sha256 === manifest.runtime.composition.sha256, 'composition binding hash is invalid');
  const infrastructure = readBoundFile(manifest.runtime.infrastructure.path, { label: 'infrastructure binding', maxBytes: 16 * 1024 * 1024, mode: 0o600 });
  invariant(infrastructure.sha256 === manifest.runtime.infrastructure.sha256, 'infrastructure binding hash is invalid');
  const infrastructureValue = parseCanonicalJson(infrastructure, 'infrastructure binding');
  invariant(hasExactKeys(infrastructureValue, [
    'schemaVersion', 'scope', 'runId', 'sourceSha', 'targetSha256',
    'compositionSha256', 'imageManifestSha256', 'isolationSha256', 'compositionDriver',
    'services', 'ownership',
  ])
    && infrastructureValue.schemaVersion === 1
    && infrastructureValue.scope === 'neryth-production-like-staging-infrastructure'
    && infrastructureValue.runId === runId
    && infrastructureValue.sourceSha === expectedSha
    && infrastructureValue.targetSha256 === targetSha256
    && infrastructureValue.compositionSha256 === composition.sha256
    && infrastructureValue.imageManifestSha256 === imageBinding.sha256
    && infrastructureValue.isolationSha256 === isolationSha256
    && infrastructureValue.compositionDriver === 'docker-cli-primitives'
    && hasExactKeys(infrastructureValue.services, SERVICE_ROLE_KEYS)
    && SERVICE_ROLE_KEYS.every((role) => hasExactKeys(infrastructureValue.services[role], ['host', 'port', 'protocol'])
      && infrastructureValue.services[role].host === '127.0.0.1'
      && Number.isSafeInteger(infrastructureValue.services[role].port)
      && infrastructureValue.services[role].port >= 1024
      && infrastructureValue.services[role].port <= 65535
      && infrastructureValue.services[role].protocol === 'tcp')
    && new Set(SERVICE_ROLE_KEYS.map((role) => infrastructureValue.services[role].port)).size === SERVICE_ROLE_KEYS.length
    && hasExactKeys(infrastructureValue.ownership, ['composeProject', 'dockerContext', 'profile', 'networkName', 'volumes'])
    && infrastructureValue.ownership.composeProject === target.composeProject
    && infrastructureValue.ownership.dockerContext === manifest.runtime.isolation.dockerContext
    && infrastructureValue.ownership.profile === manifest.runtime.isolation.profile
    && typeof infrastructureValue.ownership.networkName === 'string'
    && infrastructureValue.ownership.networkName.startsWith(`${target.composeProject}-`)
    && hasExactKeys(infrastructureValue.ownership.volumes, ['postgres', 'redis', 'clamav'])
    && Object.values(infrastructureValue.ownership.volumes).every((name) => typeof name === 'string' && name.startsWith(`${target.composeProject}-`)),
  'infrastructure binding semantic parity is invalid');
  const activeNodePath = fs.realpathSync.native(process.execPath);
  const node = readBoundFile(manifest.runtime.node.path, { label: 'Node 22.13.0 runtime', maxBytes: 256 * 1024 * 1024, executable: true, allowRootOwner: true });
  invariant(node.sha256 === manifest.runtime.node.sha256, 'Node runtime hash binding is invalid');
  invariant(process.versions.node === NODE_VERSION
    && activeNodePath === node.path,
  'bound Node runtime is not the exact canonical executable running the staging contract');
  const tools = Object.freeze(Object.fromEntries(TOOL_ROLE_KEYS.map((role) => {
    const declared = manifest.runtime.tools[role];
    const binding = readBoundFile(declared.path, { label: `${role} toolchain binding`, maxBytes: 256 * 1024 * 1024, executable: true, allowRootOwner: true });
    invariant(binding.sha256 === declared.sha256, `${role} toolchain hash binding is invalid`);
    return [role, binding];
  })));
  const lifecycleExecutable = readBoundFile(manifest.lifecycle.executablePath, { label: 'staging lifecycle executable', maxBytes: 16 * 1024 * 1024, executable: true });
  invariant(lifecycleExecutable.sha256 === manifest.lifecycle.executableSha256, 'lifecycle executable hash binding is invalid');
  const lifecycleConfig = readBoundFile(manifest.lifecycle.configPath, { label: 'staging lifecycle config', maxBytes: 1024 * 1024, mode: 0o600 });
  invariant(lifecycleConfig.sha256 === manifest.lifecycle.configSha256, 'lifecycle config hash binding is invalid');
  const lifecycleConfigValue = parseCanonicalJson(lifecycleConfig, 'staging lifecycle config');
  invariant(hasExactKeys(lifecycleConfigValue, ['schemaVersion', 'scope', 'runId', 'sourceSha', 'targetSha256', 'artifacts'])
    && lifecycleConfigValue.schemaVersion === 1
    && lifecycleConfigValue.scope === 'neryth-production-like-staging-lifecycle-config'
    && lifecycleConfigValue.runId === runId
    && lifecycleConfigValue.sourceSha === expectedSha
    && lifecycleConfigValue.targetSha256 === targetSha256
    && hasExactKeys(lifecycleConfigValue.artifacts, ['infrastructureSha256', 'compositionSha256', 'imageManifestSha256', 'isolationSha256'])
    && lifecycleConfigValue.artifacts.infrastructureSha256 === infrastructure.sha256
    && lifecycleConfigValue.artifacts.compositionSha256 === composition.sha256
    && lifecycleConfigValue.artifacts.imageManifestSha256 === imageBinding.sha256
    && lifecycleConfigValue.artifacts.isolationSha256 === isolationSha256,
  'lifecycle config exact run/source/target/artifact binding is invalid');
  rejectDuplicateTargetSelectors(lifecycleConfigValue.artifacts, '$.lifecycle.artifacts');
  const lifecycleDependencies = Object.freeze(manifest.lifecycle.dependencies.map((dependency, index) => {
    const binding = readBoundFile(dependency.path, { label: `lifecycle dependency ${index}`, maxBytes: 16 * 1024 * 1024 });
    invariant(binding.sha256 === dependency.sha256, `lifecycle dependency ${index} hash binding is invalid`);
    return binding;
  }));

  if (recoveryOnly) {
    const bindings = Object.freeze([
      approvalBinding, manifestBinding, imageBinding,
      sharedCore, ...CORE_DEPENDENCY_KEYS.map((role) => coreDependencies[role]),
      composition, infrastructure, node,
      ...TOOL_ROLE_KEYS.map((role) => tools[role]), lifecycleExecutable, lifecycleConfig,
      ...lifecycleDependencies,
    ]);
    return Object.freeze({
      approval: Object.freeze({ ...approvalBinding, value: approval }),
      manifest: Object.freeze({ ...manifestBinding, value: manifest }),
      image: Object.freeze({ ...imageBinding, value: image }),
      runtime: Object.freeze({ sharedCore, coreDependencies, composition, infrastructure: Object.freeze({ ...infrastructure, value: infrastructureValue }), isolation: Object.freeze({ ...manifest.runtime.isolation, sha256: isolationSha256 }), node, tools }),
      lifecycle: Object.freeze({ executable: lifecycleExecutable, config: Object.freeze({ ...lifecycleConfig, value: lifecycleConfigValue }), dependencies: lifecycleDependencies, journalPath: manifest.lifecycle.journalPath, cleanupEvidencePath: manifest.lifecycle.cleanupEvidencePath, journalState, cleanupState }),
      adapters: Object.freeze([]),
      target,
      targetSha256,
      bindings,
    });
  }

  const credentialPolicyBinding = readBoundFile(manifest.credentialPolicy.path, {
    label: 'forbidden secret digest credential policy', maxBytes: 64 * 1024, mode: 0o600,
  });
  invariant(
    credentialPolicyBinding.sha256 === manifest.credentialPolicy.sha256,
    'rehearsal credential policy hash binding is invalid',
  );
  const credentialPolicyValue = parseCanonicalJson(credentialPolicyBinding, 'credential policy');
  const credentialPolicy = validateCredentialPolicy(credentialPolicyValue);

  const adapters = GATE_DEFINITIONS.map((definition) => {
    const declared = manifest.adapters[definition.key];
    const executable = readBoundFile(declared.executablePath, {
      label: `${definition.slug} executable`, maxBytes: 16 * 1024 * 1024, executable: true,
    });
    invariant(executable.sha256 === declared.executableSha256, `${definition.slug} executable hash binding is invalid`);
    const config = readBoundFile(declared.configPath, {
      label: `${definition.slug} config`, maxBytes: 1024 * 1024, mode: 0o600,
    });
    invariant(config.sha256 === declared.configSha256, `${definition.slug} config hash binding is invalid`);
    const configValue = parseCanonicalJson(config, `${definition.slug} config`);
    const validatedConfig = validateAdapterConfig(configValue, definition, target);
    const dependencies = Object.freeze(declared.dependencies.map((dependency, index) => {
      const binding = readBoundFile(dependency.path, {
        label: `${definition.slug} dependency ${index}`, maxBytes: 16 * 1024 * 1024,
      });
      invariant(binding.sha256 === dependency.sha256, `${definition.slug} dependency ${index} hash binding is invalid`);
      return binding;
    }));
    const inputs = Object.freeze(definition.inputKeys.map((inputKey) => {
      const declaredInput = validatedConfig.inputs[inputKey];
      const input = readBoundFile(declaredInput.path, {
        label: `${definition.slug} ${inputKey}`, maxBytes: 256 * 1024, mode: 0o600,
      });
      invariant(input.sha256 === declaredInput.sha256, `${definition.slug} ${inputKey} hash binding is invalid`);
      const credentialValue = parseCanonicalJson(input, `${definition.slug} ${inputKey} credential`);
      const validatedCredential = validateCredentialSecret(credentialValue, {
        definition, inputKey, targetSha256, runId,
      });
      return Object.freeze({
        key: inputKey,
        binding: Object.freeze({ ...input, value: validatedCredential }),
      });
    }));
    return Object.freeze({
      definition,
      executable,
      config: Object.freeze({ ...config, value: validatedConfig }),
      dependencies,
      inputs,
    });
  });
  const credentialSecretDigests = adapters.flatMap((adapter) => adapter.inputs.map((input) => (
    sha256(Buffer.from(input.binding.value.secretMaterialBase64, 'base64'))
  )));
  const forbiddenSecretDigests = new Set(credentialPolicy.digests);
  invariant(
    credentialSecretDigests.every((digest) => !forbiddenSecretDigests.has(digest)),
    'credential secret digest matches the forbidden production digest policy',
  );

  const signing = readBoundFile(manifest.signing.privateKeyPath, {
    label: 'staging receipt signing key', maxBytes: 64 * 1024, mode: 0o600,
  });
  invariant(signing.sha256 === manifest.signing.privateKeySha256, 'staging receipt signing key hash binding is invalid');
  const bindings = Object.freeze([
    approvalBinding, manifestBinding, imageBinding, definitionsBinding, definitionsArtifact,
    sourceMapsBinding, sourceMapBundle,
    sharedCore, ...CORE_DEPENDENCY_KEYS.map((role) => coreDependencies[role]), composition, infrastructure, node,
    ...TOOL_ROLE_KEYS.map((role) => tools[role]), lifecycleExecutable, lifecycleConfig, ...lifecycleDependencies,
    credentialPolicyBinding,
    ...adapters.flatMap((adapter) => [
      adapter.executable,
      adapter.config,
      ...adapter.dependencies,
      ...adapter.inputs.map((input) => input.binding),
    ]),
    signing,
  ]);
  return Object.freeze({
    approval: Object.freeze({ ...approvalBinding, value: approval }),
    manifest: Object.freeze({ ...manifestBinding, value: manifest }),
    image: Object.freeze({
      ...imageBinding,
      value: image,
      definitions: definitionsBinding,
      definitionsArtifact,
      sourceMaps: sourceMapsBinding,
      sourceMapBundle,
    }),
    runtime: Object.freeze({ sharedCore, coreDependencies, composition, infrastructure: Object.freeze({ ...infrastructure, value: infrastructureValue }), isolation: Object.freeze({ ...manifest.runtime.isolation, sha256: isolationSha256 }), node, tools }),
    lifecycle: Object.freeze({ executable: lifecycleExecutable, config: Object.freeze({ ...lifecycleConfig, value: lifecycleConfigValue }), dependencies: lifecycleDependencies, journalPath: manifest.lifecycle.journalPath, cleanupEvidencePath: manifest.lifecycle.cleanupEvidencePath, journalState, cleanupState }),
    credentialPolicy: Object.freeze({ ...credentialPolicyBinding, value: credentialPolicy }),
    adapters: Object.freeze(adapters),
    signing,
    target,
    targetSha256,
    bindings,
  });
}

function assertPrivateDirectory(directory, label = 'directory') {
  requireCanonicalExistingPath(directory, label);
  const stat = fs.lstatSync(directory, { bigint: true });
  invariant(stat.isDirectory() && !stat.isSymbolicLink(), `${label} must be a real non-symlink directory`);
  invariant(typeof process.getuid === 'function' && stat.uid === BigInt(process.getuid()), `${label} must be owned by the current user`);
  invariant(modeBits(stat) === 0o700n, `${label} must use exact mode 0700`);
  return stat;
}

function fsyncPrivateDirectory(directory, label = 'directory') {
  const before = assertPrivateDirectory(directory, label);
  let descriptor;
  try {
    descriptor = fs.openSync(directory, fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY || 0));
    const opened = fs.fstatSync(descriptor, { bigint: true });
    invariant(sameMetadata(before, opened), `${label} identity changed before directory fsync`);
    fs.fsyncSync(descriptor);
    const readback = fs.fstatSync(descriptor, { bigint: true });
    invariant(sameMetadata(opened, readback), `${label} identity changed during directory fsync`);
  } catch (error) {
    if (error instanceof GuardError) throw error;
    throw new GuardError(`${label} directory fsync failed closed`);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function assertPathAbsent(file, label = 'output') {
  invariant(typeof file === 'string' && path.isAbsolute(file) && path.normalize(file) === file, `${label} path must be absolute and normalized`);
  try {
    fs.lstatSync(file);
    throw new GuardError(`${label} already exists`);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
}

function writeExclusivePrivateFile(file, bytes, label = 'output') {
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0, `${label} bytes are invalid`);
  assertPathAbsent(file, label);
  assertPrivateDirectory(path.dirname(file), `${label} parent`);
  let descriptor;
  let opened;
  let created = false;
  try {
    descriptor = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    created = true;
    opened = fs.fstatSync(descriptor, { bigint: true });
    invariant(opened.isFile() && opened.nlink === 1n && modeBits(opened) === 0o600n, `${label} output identity is unsafe`);
    fs.writeFileSync(descriptor, bytes);
    fs.fsyncSync(descriptor);
    opened = fs.fstatSync(descriptor, { bigint: true });
    fs.closeSync(descriptor);
    descriptor = undefined;
    const final = fs.lstatSync(file, { bigint: true });
    invariant(sameMetadata(opened, final), `${label} changed while publishing`);
    fsyncPrivateDirectory(path.dirname(file), `${label} parent`);
    return readBoundFile(file, { label, maxBytes: bytes.length, mode: 0o600 });
  } catch (error) {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch { /* already closed */ }
    }
    if (created && opened) {
      try {
        const current = fs.lstatSync(file, { bigint: true });
        if (current.dev === opened.dev && current.ino === opened.ino) {
          fs.unlinkSync(file);
          fsyncPrivateDirectory(path.dirname(file), `${label} rollback parent`);
        }
      } catch (cleanupError) {
        if (cleanupError?.code !== 'ENOENT') {
          throw new GuardError(`${error.message}; ${label} rollback failed closed: ${cleanupError.message}`);
        }
      }
    }
    throw error;
  }
}

function findGitExecutable() {
  const { spawnSync } = require('node:child_process');
  for (const candidate of REVIEWED_GIT_CANDIDATES) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      const probe = spawnSync(candidate, ['--version'], {
        encoding: 'utf8',
        env: { ...GIT_ENVIRONMENT },
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 5_000,
      });
      if (!probe.error && probe.status === 0 && /^git version /m.test(probe.stdout)) return candidate;
    } catch { /* try the next immutable candidate */ }
  }
  throw new BlockedExternalInputError('Git executable is unavailable');
}

module.exports = {
  ADAPTER_CONFIG_SCOPE,
  ADAPTER_SCOPE,
  CLEANUP_COUNT_KEYS,
  CLEANUP_EVIDENCE_SCOPE,
  CORE_DEPENDENCY_KEYS,
  CREDENTIAL_CLASSES,
  CREDENTIAL_POLICY_SCOPE,
  CREDENTIAL_SCOPE,
  CREDENTIAL_ROLE_KEYS,
  BlockedExternalInputError,
  GATE_DEFINITIONS,
  GIT_ENVIRONMENT,
  GuardError,
  IMAGE_ROLE_KEYS,
  SERVICE_ROLE_KEYS,
  NODE_VERSION,
  REHEARSAL_SCOPE,
  REVIEWED_GIT_CANDIDATES,
  RUN_ID,
  SCOPE,
  TOOL_ROLE_KEYS,
  assertPathAbsent,
  assertPrivateDirectory,
  assertSecureAncestorChain,
  canonicalBytes,
  findGitExecutable,
  fsyncPrivateDirectory,
  hasExactKeys,
  invariant,
  isPlainObject,
  loadExecutionContract,
  parseCanonicalJson,
  readBoundFile,
  reattestBoundFile,
  rejectAmbientEnvironment,
  sameMetadata,
  sha256,
  validateTarget,
  validateAdapterConfig,
  validateCredentialPolicy,
  validateCredentialSecret,
  validateImageManifest,
  validateProspectiveCanonicalFile,
  writeExclusivePrivateFile,
};
