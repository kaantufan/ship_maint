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
    ]),
  }),
  Object.freeze({
    key: 'failedDeploy', slug: 'failed-deploy', inputKeys: Object.freeze(['deploymentCredential']), assertions: Object.freeze([
      'failureInjected', 'automaticRollbackVerified', 'previousImageVerified',
      'previousSourceVerified', 'healthReadbackVerified',
    ]),
  }),
  Object.freeze({
    key: 'forwardFix', slug: 'forward-fix', inputKeys: Object.freeze(['migrationCredential']), assertions: Object.freeze([
      'failedMigrationObserved', 'forwardOnlyRecoveryVerified', 'migrationStateVerified',
      'writerStateVerified',
    ]),
  }),
  Object.freeze({
    key: 'redisOutage', slug: 'redis-outage', inputKeys: Object.freeze(['redisCredential']), assertions: Object.freeze([
      'boundedFailureVerified', 'recoveryVerified', 'queueDrainVerified',
      'durableWorkLossZero', 'durableWorkDuplicationZero',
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
      'storageRecoveryVerified', 'storageCleanupVerified', 'scannerImageDigestVerified',
      'scannerDefinitionsDigestVerified', 'scannerCleanVerdictVerified',
      'scannerInfectedVerdictVerified', 'scannerFailedVerdictVerified',
      'scannerRagExclusionVerified', 'scannerCleanupVerified', 'productionCredentialsExcluded',
    ]),
  }),
  Object.freeze({
    key: 'secretRotation', slug: 'secret-rotation', inputKeys: Object.freeze(['currentCredential', 'replacementCredential']), assertions: Object.freeze([
      'rotationVerified', 'oldCredentialRejected', 'newCredentialAccepted', 'revokedFixtureCleanupVerified',
    ]),
  }),
  Object.freeze({
    key: 'sentry', slug: 'sentry', inputKeys: Object.freeze(['sentryApiCredential']), assertions: Object.freeze([
      'eventDelivered', 'releaseCorrelated', 'environmentCorrelated', 'hashedEvidenceOnly',
      'projectIdentityVerified', 'sourceMapReadbackVerified', 'productionProjectExcluded',
    ]),
  }),
  Object.freeze({
    key: 'cloudflareWaf', slug: 'cloudflare-waf', inputKeys: Object.freeze(['cloudflareApiCredential']), assertions: Object.freeze([
      'hostnameScopedWafVerified', 'accountZoneVerified', 'tunnelHostnameRouteVerified',
      'challengeVerified', 'blockVerified', 'allowVerified', 'productionRulesUnchanged',
      'temporaryRulesRemoved', 'rawResponseExcluded',
    ]),
  }),
]);
const CREDENTIAL_ROLE_KEYS = Object.freeze(GATE_DEFINITIONS.flatMap((gate) => gate.inputKeys));

const FORBIDDEN_AMBIENT_SEGMENTS = new Set([
  'STAGING', 'DOCKER', 'COMPOSE', 'DATABASE', 'PROVIDER', 'CREDENTIAL', 'CREDENTIALS',
]);
const DUPLICATE_TARGET_SELECTOR_FIELDS = new Set([
  'target', 'environment', 'hostname', 'host', 'targetip', 'ip', 'ipv4', 'ipv6',
  'statedirectory', 'composeproject', 'cloudflareparentzone', 'sentryorganization',
  'cloudflareaccountid', 'sentryproject', 'sentryprojectid', 'externalproviders',
  'provider', 'accountid', 'senderaddress', 'testrecipientaddress', 'projectid',
  'projectname', 'chatmodel', 'embeddingmodel', 'accesskeyid', 'bucket', 'region',
  'imagedigest', 'definitionsdigest', 'writercontract', 'zone', 'zoneid', 'url',
  'uri', 'endpoint', 'origin', 'baseurl', 'address', 'databaseurl', 'databasedsn',
  'connectionstring',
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

function readBoundFile(file, options = {}) {
  const {
    label = 'input',
    maxBytes = 1024 * 1024,
    mode = null,
    executable = false,
  } = options;
  requireCanonicalExistingPath(file, label);
  let before;
  try {
    before = fs.lstatSync(file, { bigint: true });
  } catch (error) {
    if (error?.code === 'ENOENT') throw new BlockedExternalInputError(`${label} is missing`);
    throw new GuardError(`${label} metadata is unavailable`);
  }
  invariant(before.isFile() && !before.isSymbolicLink(), `${label} must be a regular non-symlink file`);
  invariant(typeof process.getuid === 'function' && before.uid === BigInt(process.getuid()), `${label} must be owned by the current user`);
  invariant(before.nlink === 1n, `${label} must have exactly one link`);
  invariant(before.size > 0n && before.size <= BigInt(maxBytes), `${label} size is outside its byte bound`);
  if (mode !== null) invariant(modeBits(before) === BigInt(mode), `${label} must use exact mode 0${mode.toString(8)}`);
  if (executable) {
    invariant((modeBits(before) & 0o100n) !== 0n, `${label} must be executable by its owner`);
    invariant((modeBits(before) & 0o022n) === 0n, `${label} must not be group/world writable`);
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
    bytes = fs.readFileSync(descriptor);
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
    options: Object.freeze({ label, maxBytes, mode, executable }),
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
    'cloudflareAccountId', 'sentryOrganization', 'sentryProject', 'sentryProjectId', 'externalProviders',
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

function validateCredentialSecret(value, { definition, inputKey, targetSha256 }) {
  invariant(
    definition && GATE_DEFINITIONS.includes(definition) && definition.inputKeys.includes(inputKey),
    'credential gate/input binding is invalid',
  );
  invariant(hasExactKeys(value, [
    'schemaVersion', 'scope', 'gate', 'input', 'targetSha256', 'credentialClass',
    'secretMaterialBase64',
  ]), `${definition.slug} ${inputKey} credential must use the exact secret-only schema`);
  invariant(
    value.schemaVersion === 1 && value.scope === CREDENTIAL_SCOPE,
    `${definition.slug} ${inputKey} credential schemaVersion or scope is invalid`,
  );
  invariant(
    value.gate === definition.slug && value.input === inputKey,
    `${definition.slug} ${inputKey} credential gate/input binding is invalid`,
  );
  invariant(
    value.targetSha256 === targetSha256,
    `${definition.slug} ${inputKey} credential target binding is invalid`,
  );
  invariant(
    value.credentialClass === 'staging-only-opaque-token',
    `${definition.slug} ${inputKey} credential class must be staging-only opaque token`,
  );
  invariant(
    typeof value.secretMaterialBase64 === 'string'
      && /^[A-Za-z0-9+/]+={0,2}$/.test(value.secretMaterialBase64),
    `${definition.slug} ${inputKey} credential secret material must be canonical base64`,
  );
  let decoded;
  try { decoded = Buffer.from(value.secretMaterialBase64, 'base64'); }
  catch { throw new GuardError(`${definition.slug} ${inputKey} credential secret material is invalid`); }
  invariant(
    decoded.length >= 32
      && decoded.length <= 512
      && decoded.toString('base64') === value.secretMaterialBase64,
    `${definition.slug} ${inputKey} credential secret material must be a canonical 32-512 byte token`,
  );
  const token = decoded.toString('ascii');
  const roleCompatibleCharset = inputKey === 'storageSecretCredential'
    ? /^[A-Za-z0-9._~+\/-]+={0,2}$/
    : /^[A-Za-z0-9._~-]+$/;
  invariant(
    Buffer.from(token, 'ascii').equals(decoded) && roleCompatibleCharset.test(token),
    `${definition.slug} ${inputKey} credential token must use the role-compatible opaque character set`,
  );
  const lower = token.toLowerCase();
  const words = lower.split(/[^a-z0-9]+/).filter(Boolean);
  invariant(
    !words.some((word) => FORBIDDEN_SECRET_SELECTOR_WORDS.has(word))
      && !lower.includes('production')
      && !lower.includes('prod')
      && !/(?:^|[^0-9])(?:[0-9]{1,3}\.){3}[0-9]{1,3}(?:$|[^0-9])/.test(lower)
      && !/(?:^|[._~-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?:$|[._~-])/.test(lower),
    `${definition.slug} ${inputKey} credential token contains a target/resource selector`,
  );
  return Object.freeze({ ...value });
}

function validateCredentialPolicy(value) {
  invariant(
    hasExactKeys(value, CREDENTIAL_ROLE_KEYS),
    'credential policy must use the exact canonical credential role map in order',
  );
  for (const role of CREDENTIAL_ROLE_KEYS) {
    invariant(
      typeof value[role] === 'string' && HEX_64.test(value[role]),
      `credential policy forbidden secret digest for ${role} must be lowercase SHA-256`,
    );
  }
  return Object.freeze({ ...value });
}

function validateImageManifest(value, expectedSha) {
  invariant(hasExactKeys(value, ['version', 'sha', 'images']), 'image manifest must use the exact schema');
  invariant(value.version === 1 && value.sha === expectedSha, 'image manifest source SHA binding is invalid');
  invariant(hasExactKeys(value.images, ['backend', 'frontend', 'worker']), 'image manifest images must use the exact schema');
  invariant(Object.values(value.images).every((digest) => typeof digest === 'string' && IMAGE_DIGEST.test(digest)), 'image manifest digests are invalid');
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
    'schemaVersion', 'scope', 'run', 'source', 'image', 'target', 'adapters', 'credentialPolicy', 'signing',
  ]), 'rehearsal manifest must use the exact v3 schema');
  invariant(value.schemaVersion === 3 && value.scope === REHEARSAL_SCOPE, 'rehearsal manifest schemaVersion or scope is invalid');
  invariant(hasExactKeys(value.run, ['id']) && value.run.id === runId, 'rehearsal manifest run binding is invalid');
  invariant(hasExactKeys(value.source, ['sha']) && value.source.sha === expectedSha, 'rehearsal manifest source binding is invalid');
  invariant(hasExactKeys(value.image, ['manifestPath', 'manifestSha256']) && path.isAbsolute(value.image.manifestPath) && HEX_64.test(value.image.manifestSha256), 'rehearsal manifest image binding is invalid');
  invariant(hasExactKeys(value.adapters, GATE_DEFINITIONS.map((gate) => gate.key)), 'rehearsal manifest adapters must contain all eight canonical gates in order');
  for (const definition of GATE_DEFINITIONS) {
    const adapter = value.adapters[definition.key];
    invariant(hasExactKeys(adapter, [
      'executablePath', 'executableSha256', 'configPath', 'configSha256',
    ]), `${definition.slug} adapter binding must use the exact schema`);
    invariant(path.isAbsolute(adapter.executablePath) && HEX_64.test(adapter.executableSha256), `${definition.slug} executable binding is invalid`);
    invariant(path.isAbsolute(adapter.configPath) && HEX_64.test(adapter.configSha256), `${definition.slug} config binding is invalid`);
  }
  invariant(
    hasExactKeys(value.credentialPolicy, ['forbiddenSecretDigestsPath', 'forbiddenSecretDigestsSha256'])
      && typeof value.credentialPolicy.forbiddenSecretDigestsPath === 'string'
      && path.isAbsolute(value.credentialPolicy.forbiddenSecretDigestsPath)
      && path.normalize(value.credentialPolicy.forbiddenSecretDigestsPath) === value.credentialPolicy.forbiddenSecretDigestsPath
      && HEX_64.test(value.credentialPolicy.forbiddenSecretDigestsSha256),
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
  environment = process.env,
} = {}) {
  invariant(typeof expectedSha === 'string' && HEX_40.test(expectedSha), 'expected SHA must be lowercase full 40-hex');
  invariant(typeof runId === 'string' && RUN_ID.test(runId), 'run ID is invalid');
  rejectAmbientEnvironment(environment);
  const manifestBinding = readBoundFile(rehearsalManifestPath, { label: 'rehearsal manifest', maxBytes: 1024 * 1024, mode: 0o600 });
  const manifest = parseCanonicalJson(manifestBinding, 'rehearsal manifest');
  validateManifestShape(manifest, { expectedSha, runId });
  const approvalBinding = readBoundFile(approvalPath, { label: 'approval', maxBytes: 64 * 1024, mode: 0o600 });
  const approval = parseCanonicalJson(approvalBinding, 'approval');
  validateApproval(approval, { expectedSha, runId, rehearsalSha256: manifestBinding.sha256 });

  const target = validateTarget(manifest.target);
  const targetSha256 = sha256(canonicalBytes(target));
  const imageBinding = readBoundFile(manifest.image.manifestPath, { label: 'image manifest', maxBytes: 256 * 1024, mode: 0o600 });
  invariant(imageBinding.sha256 === manifest.image.manifestSha256, 'rehearsal image manifest hash binding is invalid');
  const image = parseCanonicalJson(imageBinding, 'image manifest');
  validateImageManifest(image, expectedSha);
  const credentialPolicyBinding = readBoundFile(manifest.credentialPolicy.forbiddenSecretDigestsPath, {
    label: 'forbidden secret digest credential policy', maxBytes: 64 * 1024, mode: 0o600,
  });
  invariant(
    credentialPolicyBinding.sha256 === manifest.credentialPolicy.forbiddenSecretDigestsSha256,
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
    const inputs = Object.freeze(definition.inputKeys.map((inputKey) => {
      const declaredInput = validatedConfig.inputs[inputKey];
      const input = readBoundFile(declaredInput.path, {
        label: `${definition.slug} ${inputKey}`, maxBytes: 256 * 1024, mode: 0o600,
      });
      invariant(input.sha256 === declaredInput.sha256, `${definition.slug} ${inputKey} hash binding is invalid`);
      const credentialValue = parseCanonicalJson(input, `${definition.slug} ${inputKey} credential`);
      const validatedCredential = validateCredentialSecret(credentialValue, {
        definition, inputKey, targetSha256,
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
      inputs,
    });
  });
  const credentialSecretDigests = adapters.flatMap((adapter) => adapter.inputs.map((input) => (
    sha256(Buffer.from(input.binding.value.secretMaterialBase64, 'base64'))
  )));
  invariant(
    new Set(credentialSecretDigests).size === credentialSecretDigests.length,
    'decoded credential secret digests must be globally distinct',
  );
  const forbiddenSecretDigests = new Set(Object.values(credentialPolicy));
  invariant(
    credentialSecretDigests.every((digest) => !forbiddenSecretDigests.has(digest)),
    'credential secret digest matches the forbidden production digest policy',
  );

  const signing = readBoundFile(manifest.signing.privateKeyPath, {
    label: 'staging receipt signing key', maxBytes: 64 * 1024, mode: 0o600,
  });
  invariant(signing.sha256 === manifest.signing.privateKeySha256, 'staging receipt signing key hash binding is invalid');
  const bindings = Object.freeze([
    approvalBinding, manifestBinding, imageBinding, credentialPolicyBinding,
    ...adapters.flatMap((adapter) => [
      adapter.executable,
      adapter.config,
      ...adapter.inputs.map((input) => input.binding),
    ]),
    signing,
  ]);
  return Object.freeze({
    approval: Object.freeze({ ...approvalBinding, value: approval }),
    manifest: Object.freeze({ ...manifestBinding, value: manifest }),
    image: Object.freeze({ ...imageBinding, value: image }),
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
    return readBoundFile(file, { label, maxBytes: bytes.length, mode: 0o600 });
  } catch (error) {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch { /* already closed */ }
    }
    if (created && opened) {
      try {
        const current = fs.lstatSync(file, { bigint: true });
        if (current.dev === opened.dev && current.ino === opened.ino) fs.unlinkSync(file);
      } catch { /* retain unrelated replacements; never unlink an unbound path */ }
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
  CREDENTIAL_SCOPE,
  CREDENTIAL_ROLE_KEYS,
  BlockedExternalInputError,
  GATE_DEFINITIONS,
  GIT_ENVIRONMENT,
  GuardError,
  REHEARSAL_SCOPE,
  REVIEWED_GIT_CANDIDATES,
  RUN_ID,
  SCOPE,
  assertPathAbsent,
  assertPrivateDirectory,
  assertSecureAncestorChain,
  canonicalBytes,
  findGitExecutable,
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
  validateCredentialSecret,
  validateCredentialPolicy,
  writeExclusivePrivateFile,
};
