#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

process.umask(0o077);

const contract = require('./lib/staging-gate-contract.cjs');
const credentialPolicyAuthority = require('./staging-credential-policy-authority.cjs');
const imageProvenance = require('./staging-image-provenance-producer.cjs');

const {
  ADAPTER_CONFIG_SCOPE,
  APPLICATION_CONFIG_SCOPE,
  CREDENTIAL_CLASSES,
  CREDENTIAL_ROLE_KEYS,
  CREDENTIAL_SCOPE,
  EXECUTION_CONFIG_SCOPE,
  FAULT_PROXY_ARM64_BASE_DIGEST,
  GATE_DEFINITIONS,
  IMAGE_ROLE_KEYS,
  NODE_VERSION,
  PRODUCTION_ALLOWED_SIGNERS_PATH,
  PRODUCTION_CREDENTIAL_POLICY_PATH,
  PRODUCTION_RUNTIME_ROOT,
  REHEARSAL_SCOPE,
  RUN_ID,
  SCOPE,
  SERVICE_ROLE_KEYS,
  TOOL_ROLE_KEYS,
  GuardError,
  assertPrivateDirectory,
  canonicalBytes,
  deterministicFixtureAuthorization,
  deterministicFixtureId,
  fsyncPrivateDirectory,
  hasExactKeys,
  invariant,
  loadExecutionContract,
  parseCanonicalJson,
  readBoundFile,
  reattestBoundFile,
  sha256,
  validateCredentialPolicy,
  validateCredentialSecret,
  validateImageManifest,
  validateSourceMapArtifact,
  validateTarget,
  writeExclusivePrivateFile,
} = contract;

const SOURCE_ROOT = '/opt/neryth/source';
const OUTPUT_SCOPE = 'neryth-production-like-staging-input-package';
const PROVIDER_SCOPE = 'neryth-production-like-staging-provider-descriptor';
const IMAGE_INPUT_SCOPE = 'neryth-production-like-staging-image-input';
const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const IMAGE_DIGEST = /^sha256:[0-9a-f]{64}$/;
const IMPORTED_ROLES = Object.freeze([
  'defaultSmtpCredential',
  'sendgridControlPlaneCredential',
  'sendgridInvitationSmtpCredential',
  'openaiAdminReadCredential',
  'openaiProjectServiceAccountCredential',
  'r2SecretAccessKeyCredential',
  'turnstileCredential',
  'sentryApiCredential',
  'sentryIngestCredential',
  'cloudflareApiCredential',
  'cloudflareTunnelConnectorCredential',
]);
const LOCAL_ROLES = Object.freeze(CREDENTIAL_ROLE_KEYS.filter((role) => !IMPORTED_ROLES.includes(role)));
const ROLE_GATE = Object.freeze(Object.fromEntries(GATE_DEFINITIONS.flatMap((definition) => (
  definition.inputKeys.map((role) => [role, definition])
))));
const ENGINE_PATHS = Object.freeze({
  sharedCore: 'lib/staging-adapter-runtime.cjs',
  contract: 'lib/staging-gate-contract.cjs',
  receiptVerifier: 'lib/verify-staging-receipt.cjs',
  journal: 'lib/staging-transaction-journal.cjs',
  composition: 'staging-adapters/composition.cjs',
  lifecycle: 'staging-adapters/lifecycle.cjs',
  connectorSupervisor: 'staging-adapters/cloudflared-supervisor.cjs',
  faultProxyProducer: 'staging-adapters/fault-proxy-image.cjs',
  faultProxySource: 'staging-adapters/fault-proxy/fault-proxy.cjs',
  faultProxyDockerfile: 'staging-adapters/fault-proxy/Dockerfile',
});
const ENGINE_DEPENDENCIES = Object.freeze([
  'lib/staging-gate-contract.cjs',
  'lib/staging-transaction-journal.cjs',
  'staging-credential-policy-authority.cjs',
  'staging-production-secret-inventory.cjs',
  'staging-image-provenance-producer.cjs',
  'staging-adapters/adapter-core.cjs',
  'staging-adapters/direct-gates.cjs',
  'staging-adapters/gate-operations.cjs',
  'staging-adapters/provider-direct-gates.cjs',
  'staging-adapters/semantic-executor.cjs',
]);
const PRODUCTION_TOOLS = Object.freeze({
  git: '/opt/neryth/bin/git',
  sshKeygen: '/opt/neryth/bin/ssh-keygen',
  docker: '/opt/neryth/bin/docker-29.6.1',
  cloudflared: '/opt/neryth/bin/cloudflared-2026.7.3',
  ps: '/opt/neryth/bin/ps',
});

function safeMessage(error) {
  return String(error?.message || 'operation failed').replace(/[\r\n]/g, ' ').slice(0, 512);
}

function canonicalAbsolute(value, label) {
  invariant(typeof value === 'string' && path.isAbsolute(value)
    && path.normalize(value) === value && path.resolve(value) === value,
  `${label} must be canonical absolute syntax`);
  return value;
}

function assertStagingOutputRoot(root) {
  canonicalAbsolute(root, 'output root');
  const segments = root.toLowerCase().split(path.sep).filter(Boolean);
  invariant(segments.some((segment) => segment.includes('staging')),
    'output root must contain an explicit staging marker');
  invariant(!segments.some((segment) => /(?:^|[-_.])prod(?:uction)?(?:$|[-_.])/.test(segment)),
    'output root must not contain a production marker');
  const productionState = '/home/nerythdeploy/.local/state/neryth';
  invariant(root !== productionState && !root.startsWith(`${productionState}${path.sep}`)
    && !productionState.startsWith(`${root}${path.sep}`),
  'output root must not overlap production state');
  return root;
}

function createPrivateDirectory(directory, label) {
  canonicalAbsolute(directory, label);
  const parent = path.dirname(directory);
  let canonicalParent;
  try { canonicalParent = fs.realpathSync.native(parent); }
  catch (error) {
    if (error?.code === 'ENOENT') throw new GuardError(`${label} parent is missing`);
    throw error;
  }
  invariant(canonicalParent === parent, `${label} parent must be canonical and symlink-free`);
  contract.assertSecureAncestorChain(path.join(parent, '.neryth-staging-directory-probe'), `${label} parent`);
  try {
    fs.mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if (error?.code === 'EEXIST') throw new GuardError(`${label} already exists`);
    throw error;
  }
  fs.chmodSync(directory, 0o700);
  assertPrivateDirectory(directory, label);
  const descriptor = fs.openSync(directory, fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY || 0));
  let opened;
  try {
    opened = fs.fstatSync(descriptor, { bigint: true });
    fs.fsyncSync(descriptor);
  } finally { fs.closeSync(descriptor); }
  const after = fs.lstatSync(directory, { bigint: true });
  invariant(opened.dev === after.dev && opened.ino === after.ino && opened.nlink === after.nlink,
    `${label} identity changed after creation`);
  return Object.freeze({ path: directory, metadata: after });
}

function readCanonical(file, label, maxBytes = 1024 * 1024) {
  const binding = readBoundFile(canonicalAbsolute(file, `${label} path`), {
    label, maxBytes, mode: 0o600,
  });
  return Object.freeze({ binding, value: parseCanonicalJson(binding, label) });
}

function readMetadata(root) {
  assertStagingOutputRoot(root);
  assertPrivateDirectory(root, 'input package root');
  const { binding, value } = readCanonical(path.join(root, 'package.json'), 'input package metadata', 64 * 1024);
  invariant(hasExactKeys(value, ['schemaVersion', 'scope', 'runId', 'sourceSha', 'sourceRoot', 'target', 'provider'])
    && value.schemaVersion === 1 && value.scope === OUTPUT_SCOPE
    && RUN_ID.test(value.runId) && HEX40.test(value.sourceSha)
    && value.sourceRoot === SOURCE_ROOT,
  'input package metadata schema or identity is invalid');
  const target = validateTarget(value.target);
  const provider = validateProviderDescriptor(value.provider);
  const expectedTarget = targetFromProvider(root, value.runId, provider);
  invariant(canonicalBytes(target).equals(canonicalBytes(expectedTarget)),
    'input package target does not exactly match its root, run and provider descriptor');
  return Object.freeze({ binding, value, target, targetSha256: sha256(canonicalBytes(target)) });
}

function validateProviderDescriptor(value) {
  invariant(hasExactKeys(value, [
    'schemaVersion', 'scope', 'cloudflare', 'sentry', 'mail', 'ai', 'storage',
    'scanner', 'turnstile', 'signing',
  ]) && value.schemaVersion === 1 && value.scope === PROVIDER_SCOPE,
  'provider descriptor must use the exact ordered non-secret schema');
  invariant(hasExactKeys(value.cloudflare, [
    'accountId', 'parentZone', 'zoneId', 'dnsRecordId', 'tunnelId',
    'tunnelConfigurationSha256', 'rulesetId',
  ]) && /^[0-9a-f]{32}$/.test(value.cloudflare.accountId)
    && value.cloudflare.parentZone === 'neryth.com'
    && [value.cloudflare.zoneId, value.cloudflare.dnsRecordId, value.cloudflare.rulesetId]
      .every((item) => /^[0-9a-f]{32}$/.test(item))
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.cloudflare.tunnelId)
    && HEX64.test(value.cloudflare.tunnelConfigurationSha256),
  'provider descriptor Cloudflare identity is invalid');
  invariant(hasExactKeys(value.sentry, ['organization', 'region', 'project', 'projectId', 'ingestHost'])
    && /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(value.sentry.organization)
    && ['us', 'de'].includes(value.sentry.region)
    && /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(value.sentry.project)
    && value.sentry.project.split('-').includes('staging')
    && !/(?:^|-)prod(?:uction)?(?:-|$)/.test(value.sentry.project)
    && /^[1-9][0-9]{0,19}$/.test(value.sentry.projectId)
    && (value.sentry.region === 'de'
      ? /^[a-z0-9.-]+\.ingest\.de\.sentry\.io$/.test(value.sentry.ingestHost)
      : /^[a-z0-9.-]+\.ingest(?:\.us)?\.sentry\.io$/.test(value.sentry.ingestHost)),
  'provider descriptor Sentry identity is invalid');
  invariant(hasExactKeys(value.mail, [
    'provider', 'parentUsername', 'subuser', 'subuserId', 'senderAddress',
    'testRecipientAddress', 'eventWebhookPublicKeySha256', 'eventWebhookId',
  ]) && value.mail.provider === 'sendgrid'
    && /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9])?$/.test(value.mail.parentUsername)
    && /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(value.mail.subuser)
    && value.mail.subuser.includes('staging')
    && Number.isSafeInteger(value.mail.subuserId) && value.mail.subuserId > 0
    && HEX64.test(value.mail.eventWebhookPublicKeySha256)
    && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value.mail.eventWebhookId),
  'provider descriptor SendGrid identity is invalid');
  invariant(hasExactKeys(value.ai, ['provider', 'projectId', 'projectName', 'chatModel', 'embeddingModel'])
    && value.ai.provider === 'openai' && /^proj_[A-Za-z0-9]{20,64}$/.test(value.ai.projectId)
    && value.ai.projectName === 'neryth-staging'
    && value.ai.chatModel === 'gpt-4o-mini'
    && value.ai.embeddingModel === 'text-embedding-3-small',
  'provider descriptor OpenAI identity is invalid');
  invariant(hasExactKeys(value.storage, ['provider', 'accountId', 'accessKeyId', 'bucket', 'region'])
    && value.storage.provider === 'cloudflare-r2'
    && value.storage.accountId === value.cloudflare.accountId
    && /^[A-Za-z0-9]{16,64}$/.test(value.storage.accessKeyId)
    && value.storage.bucket === 'neryth-staging-gate' && value.storage.region === 'auto',
  'provider descriptor R2 identity is invalid');
  invariant(hasExactKeys(value.scanner, ['provider', 'imageDigest', 'definitionsDigest', 'writerContract', 'writerUsername'])
    && value.scanner.provider === 'clamav'
    && IMAGE_DIGEST.test(value.scanner.imageDigest) && IMAGE_DIGEST.test(value.scanner.definitionsDigest)
    && value.scanner.imageDigest !== value.scanner.definitionsDigest
    && value.scanner.writerContract === 'document-malware-scan-v1'
    && /^[a-z][a-z0-9_-]{2,62}$/.test(value.scanner.writerUsername)
    && value.scanner.writerUsername.includes('staging'),
  'provider descriptor scanner identity is invalid');
  invariant(hasExactKeys(value.turnstile, ['siteKey'])
    && /^[A-Za-z0-9_-]{10,128}$/.test(value.turnstile.siteKey),
  'provider descriptor Turnstile identity is invalid');
  invariant(hasExactKeys(value.signing, ['signerIdentity'])
    && /^[a-z][a-z0-9._@-]{2,127}$/.test(value.signing.signerIdentity),
  'provider descriptor signing identity is invalid');
  return value;
}

function targetFromProvider(root, runId, provider) {
  const label = `neryth-staging-${sha256(Buffer.from(runId)).slice(0, 12)}`;
  const mail = {
    provider: provider.mail.provider,
    parentUsername: provider.mail.parentUsername,
    subuser: provider.mail.subuser,
    subuserId: provider.mail.subuserId,
    senderAddress: provider.mail.senderAddress,
    testRecipientAddress: provider.mail.testRecipientAddress,
    eventWebhookPublicKeySha256: provider.mail.eventWebhookPublicKeySha256,
  };
  const scanner = {
    provider: provider.scanner.provider,
    imageDigest: provider.scanner.imageDigest,
    definitionsDigest: provider.scanner.definitionsDigest,
    writerContract: provider.scanner.writerContract,
  };
  return validateTarget({
    environment: 'staging',
    hostname: `${label}.${provider.cloudflare.parentZone}`,
    targetIp: '127.0.0.1',
    stateDirectory: path.join(root, 'state'),
    composeProject: label,
    cloudflareParentZone: provider.cloudflare.parentZone,
    cloudflareAccountId: provider.cloudflare.accountId,
    sentryOrganization: provider.sentry.organization,
    sentryRegion: provider.sentry.region,
    sentryProject: provider.sentry.project,
    sentryProjectId: provider.sentry.projectId,
    externalProviders: { mail, ai: provider.ai, storage: provider.storage, scanner },
  });
}

function attestSourceCheckout(sourceSha) {
  let root;
  try { root = fs.realpathSync.native(SOURCE_ROOT); }
  catch (error) {
    if (error?.code === 'ENOENT') throw new contract.BlockedExternalInputError('production source checkout is unavailable');
    throw error;
  }
  invariant(root === SOURCE_ROOT, 'production source checkout must be the exact /opt/neryth/source path');
  const rootStat = fs.lstatSync(root, { bigint: true });
  invariant(rootStat.isDirectory() && !rootStat.isSymbolicLink() && rootStat.uid === 0n
    && (rootStat.mode & 0o022n) === 0n,
  'production source checkout root must be root-owned and not group/world writable');
  const git = readBoundFile(PRODUCTION_TOOLS.git, {
    label: 'production source Git', maxBytes: 256 * 1024 * 1024, executable: true, allowRootOwner: true,
  });
  const run = (args, label) => {
    const result = spawnSync(git.path, ['-c', `safe.directory=${root}`, ...args], {
      encoding: 'utf8', timeout: 30_000, maxBuffer: 32 * 1024 * 1024,
      env: contract.GIT_ENVIRONMENT, stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.error?.code === 'ENOENT') throw new contract.BlockedExternalInputError(`${label} is unavailable`);
    invariant(!result.error && result.status === 0, `${label} failed closed`);
    return result.stdout;
  };
  invariant(run(['-C', root, 'rev-parse', '--show-toplevel'], 'source root readback').trim() === root,
    'production source checkout top-level identity is invalid');
  invariant(run(['-C', root, 'rev-parse', '--verify', 'HEAD'], 'source SHA readback').trim() === sourceSha,
    'production source checkout HEAD does not equal the requested source SHA');
  invariant(run(['-C', root, 'status', '--porcelain=v1', '--untracked-files=all'], 'source cleanliness readback').length === 0,
    'production source checkout must be clean');
  const tracked = Buffer.from(run(['-C', root, 'ls-files', '-z'], 'source inventory readback'), 'utf8')
    .toString('utf8').split('\0').filter(Boolean);
  invariant(tracked.length > 0, 'production source checkout tracked inventory is empty');
  for (const relative of tracked) {
    invariant(!path.isAbsolute(relative) && !relative.split('/').includes('..'),
      'production source checkout contains an unsafe tracked path');
    const candidate = path.join(root, relative);
    const stat = fs.lstatSync(candidate, { bigint: true });
    invariant(stat.uid === 0n && !stat.isSymbolicLink() && (stat.mode & 0o022n) === 0n,
      'production source checkout contains an untrusted tracked object');
  }
}

function initPackage({ outputRoot, runId, sourceSha, providerDescriptorPath }, dependencies = {}) {
  const root = assertStagingOutputRoot(outputRoot);
  invariant(RUN_ID.test(runId), 'run ID is invalid');
  invariant(HEX40.test(sourceSha), 'source SHA must be lowercase full 40-hex');
  (dependencies.attestSourceCheckout || attestSourceCheckout)(sourceSha);
  const providerInput = readCanonical(providerDescriptorPath, 'provider descriptor', 256 * 1024);
  const provider = validateProviderDescriptor(providerInput.value);
  const rootBinding = createPrivateDirectory(root, 'input package root');
  const directoryBindings = [];
  const fileBindings = [];
  let complete = false;
  try {
    for (const name of ['state', 'credentials']) {
      directoryBindings.push(createPrivateDirectory(path.join(root, name), `${name} directory`));
    }
    const target = targetFromProvider(root, runId, provider);
    fileBindings.push(writeExclusivePrivateFile(path.join(root, 'package.json'), canonicalBytes({
      schemaVersion: 1,
      scope: OUTPUT_SCOPE,
      runId,
      sourceSha,
      sourceRoot: SOURCE_ROOT,
      target,
      provider,
    }), 'input package metadata'));
    complete = true;
    return Object.freeze({ root, hostname: target.hostname });
  } finally {
    if (!complete) {
      rollbackBindings(fileBindings, 'incomplete input package files');
      rollbackEmptyDirectories([...directoryBindings].reverse(), 'incomplete input package directories');
      rollbackEmptyDirectories([rootBinding], 'incomplete input package root');
    }
  }
}

function credentialPath(root, role) {
  return path.join(root, 'credentials', `${String(CREDENTIAL_ROLE_KEYS.indexOf(role) + 1).padStart(2, '0')}-${role}.json`);
}

function credentialValue(metadata, role, material) {
  const definition = ROLE_GATE[role];
  invariant(definition && CREDENTIAL_CLASSES[role], 'credential role is invalid');
  const value = {
    schemaVersion: 2,
    scope: CREDENTIAL_SCOPE,
    runId: metadata.value.runId,
    gate: definition.slug,
    input: role,
    targetSha256: metadata.targetSha256,
    credentialClass: CREDENTIAL_CLASSES[role],
    secretMaterialBase64: Buffer.from(material).toString('base64'),
  };
  validateCredentialSecret(value, {
    definition, inputKey: role, targetSha256: metadata.targetSha256, runId: metadata.value.runId,
  });
  return value;
}

function importCredential({ outputRoot, role, secretBytes }) {
  const metadata = readMetadata(outputRoot);
  invariant(IMPORTED_ROLES.includes(role), 'role is not an imported credential role');
  invariant(Buffer.isBuffer(secretBytes) && secretBytes.length >= 1 && secretBytes.length <= 4096,
    'credential stdin is empty or outside its byte bound');
  invariant(!secretBytes.includes(0x00) && !secretBytes.includes(0x0a) && !secretBytes.includes(0x0d),
    'credential stdin must be exact secret bytes without NUL or newline');
  const value = credentialValue(metadata, role, secretBytes);
  return writeExclusivePrivateFile(credentialPath(outputRoot, role), canonicalBytes(value), `${role} credential`);
}

function randomRoleMaterial(role, randomBytes) {
  if (role === 'scannerWriterCredential') return Buffer.from(randomBytes(48).toString('hex').slice(0, 64), 'ascii');
  if (['rotationCurrentCredential', 'rotationReplacementCredential'].includes(role)) {
    return Buffer.from(randomBytes(64).toString('base64url'), 'ascii');
  }
  return Buffer.from(randomBytes(48).toString('base64url'), 'ascii');
}

function workloadJwt(role, metadata, deploymentSecret) {
  const fixtures = fixtureIds(metadata.value.runId);
  const authorization = deterministicFixtureAuthorization(metadata.value.runId, fixtures, metadata.target.hostname);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const iat = Date.parse(authorization.createdAt) / 1000;
  const payload = Buffer.from(JSON.stringify({
    userId: fixtures.adminUserId,
    email: authorization.email,
    role: authorization.role,
    companyId: fixtures.companyId,
    type: 'user',
    authzVersion: authorization.authzVersion,
    securityVersion: authorization.securityVersion,
    jti: sha256(Buffer.from(`${metadata.value.runId}\0${role}`)),
    iat,
    exp: iat + 900,
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', deploymentSecret)
    .update(`${header}.${payload}`, 'ascii').digest('base64url');
  return Buffer.from(`${header}.${payload}.${signature}`, 'ascii');
}

function generateLocal({ outputRoot }, dependencies = {}) {
  const metadata = readMetadata(outputRoot);
  const randomBytes = dependencies.randomBytes || crypto.randomBytes;
  const created = [];
  try {
    const materials = new Map();
    for (const role of LOCAL_ROLES) {
      if (!['workloadAuthorizationCredential', 'providerWorkloadAuthorizationCredential'].includes(role)) {
        materials.set(role, randomRoleMaterial(role, randomBytes));
      }
    }
    const deployment = materials.get('deploymentCredential');
    invariant(Buffer.isBuffer(deployment), 'deployment credential generation failed');
    for (const role of ['workloadAuthorizationCredential', 'providerWorkloadAuthorizationCredential']) {
      materials.set(role, workloadJwt(role, metadata, deployment));
    }
    invariant(new Set([...materials.values()].map((bytes) => sha256(bytes))).size === materials.size,
      'generated local credentials are not pairwise distinct');
    for (const role of LOCAL_ROLES) {
      const file = credentialPath(outputRoot, role);
      const binding = writeExclusivePrivateFile(file, canonicalBytes(
        credentialValue(metadata, role, materials.get(role)),
      ), `${role} credential`);
      created.push(binding);
    }
    return Object.freeze({ count: created.length });
  } catch (error) {
    rollbackBindings(created, 'local credential generation');
    throw error;
  }
}

function fixtureIds(runId) {
  return {
    companyId: deterministicFixtureId(runId, 'company'),
    facilityId: deterministicFixtureId(runId, 'facility'),
    adminUserId: deterministicFixtureId(runId, 'admin'),
    systemId: deterministicFixtureId(runId, 'system'),
    partId: deterministicFixtureId(runId, 'part'),
    testDocumentId: deterministicFixtureId(runId, 'test-document'),
    workOrderId: deterministicFixtureId(runId, 'work-order'),
    maintenanceRecordId: deterministicFixtureId(runId, 'maintenance-record'),
  };
}

function readAllCredentials(metadata) {
  const output = new Map();
  const root = path.dirname(metadata.value.target.stateDirectory);
  for (const role of CREDENTIAL_ROLE_KEYS) {
    const { binding, value } = readCanonical(credentialPath(root, role), `${role} credential`, 256 * 1024);
    validateCredentialSecret(value, {
      definition: ROLE_GATE[role], inputKey: role,
      targetSha256: metadata.targetSha256, runId: metadata.value.runId,
    });
    output.set(role, Object.freeze({ binding, value, material: Buffer.from(value.secretMaterialBase64, 'base64') }));
  }
  invariant(new Set([...output.values()].map(({ material }) => sha256(material))).size === CREDENTIAL_ROLE_KEYS.length,
    'all twenty-five credentials must use pairwise-distinct secret bytes');
  return output;
}

function validateImageInput(value, sourceSha) {
  invariant(hasExactKeys(value, ['schemaVersion', 'scope', 'provenance', 'candidateImages', 'baseline'])
    && value.schemaVersion === 2 && value.scope === IMAGE_INPUT_SCOPE
    && hasExactKeys(value.provenance, ['receiptPath', 'receiptSha256', 'signaturePath', 'signatureSha256'])
    && path.isAbsolute(value.provenance.receiptPath)
    && path.normalize(value.provenance.receiptPath) === value.provenance.receiptPath
    && HEX64.test(value.provenance.receiptSha256)
    && path.isAbsolute(value.provenance.signaturePath)
    && path.normalize(value.provenance.signaturePath) === value.provenance.signaturePath
    && HEX64.test(value.provenance.signatureSha256)
    && hasExactKeys(value.candidateImages, IMAGE_ROLE_KEYS)
    && Object.values(value.candidateImages).every((digest) => IMAGE_DIGEST.test(digest))
    && hasExactKeys(value.baseline, ['sourceSha', 'capturedAt', 'images'])
    && HEX40.test(value.baseline.sourceSha) && value.baseline.sourceSha !== sourceSha
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value.baseline.capturedAt)
    && hasExactKeys(value.baseline.images, IMAGE_ROLE_KEYS)
    && Object.values(value.baseline.images).every((digest) => IMAGE_DIGEST.test(digest)),
  'image input must contain exact operator-supplied candidate and baseline digests');
  invariant(['backend', 'frontend', 'worker'].some((role) => (
    value.candidateImages[role] !== value.baseline.images[role]
  )), 'candidate application images must differ from the baseline');
  return value;
}

function bindFile(file, label, options = {}) {
  const binding = readBoundFile(file, { label, maxBytes: 256 * 1024 * 1024, allowRootOwner: true, ...options });
  const declared = { path: binding.path, sha256: binding.sha256 };
  Object.defineProperty(declared, 'attestation', { value: binding, enumerable: false });
  return Object.freeze(declared);
}

function engineBinding(runtime, relative, label, options = {}) {
  return bindFile(path.join(runtime.engineRoot, relative), label, options);
}

function runtimeDefaults(overrides = {}) {
  return Object.freeze({
    engineRoot: overrides.engineRoot || PRODUCTION_RUNTIME_ROOT,
    sourceRoot: overrides.sourceRoot || SOURCE_ROOT,
    allowedSignersPath: overrides.allowedSignersPath || PRODUCTION_ALLOWED_SIGNERS_PATH,
    credentialPolicyPath: overrides.credentialPolicyPath || PRODUCTION_CREDENTIAL_POLICY_PATH,
    authorityPublicMode: overrides.authorityPublicMode ?? 0o644,
    authorityOwnerUid: overrides.authorityOwnerUid ?? 0,
    authorityAncestorOwnerUid: Object.hasOwn(overrides, 'authorityAncestorOwnerUid')
      ? overrides.authorityAncestorOwnerUid : 0,
    nodePath: overrides.nodePath || '/opt/neryth/bin/node-22.13.0',
    toolPaths: Object.freeze({ ...PRODUCTION_TOOLS, ...(overrides.toolPaths || {}) }),
  });
}

function deriveVmIdentity(runtime, isolation) {
  const modulePath = path.join(runtime.engineRoot, 'staging-adapters/gate-operations.cjs');
  engineBinding(runtime, 'staging-adapters/gate-operations.cjs', 'Colima identity derivation module');
  const gateOperations = require(modulePath);
  invariant(typeof gateOperations.deriveColimaVmIdentitySha256 === 'function',
    'trusted staging engine does not export the reviewed Colima identity derivation');
  return gateOperations.deriveColimaVmIdentitySha256({
    manifest: { runtime: { isolation, tools: { docker: { path: runtime.toolPaths.docker } } } },
  });
}

function privateArtifact(directory, name, bytes, label) {
  return writeExclusivePrivateFile(path.join(directory, name), bytes, label);
}

function infrastructureValue(metadata, imageSha, compositionSha, isolation) {
  const target = metadata.target;
  const services = Object.fromEntries(SERVICE_ROLE_KEYS.map((role, index) => [role, {
    host: '127.0.0.1', port: 24100 + index, protocol: 'tcp',
  }]));
  return {
    schemaVersion: 1,
    scope: 'neryth-production-like-staging-infrastructure',
    runId: metadata.value.runId,
    sourceSha: metadata.value.sourceSha,
    targetSha256: metadata.targetSha256,
    compositionSha256: compositionSha,
    imageManifestSha256: imageSha,
    isolationSha256: sha256(canonicalBytes(isolation)),
    compositionDriver: 'docker-cli-primitives',
    services,
    ownership: {
      composeProject: target.composeProject,
      dockerContext: isolation.dockerContext,
      profile: isolation.profile,
      networkName: `${target.composeProject}-network`,
      volumes: {
        postgres: `${target.composeProject}-postgres`,
        redis: `${target.composeProject}-redis`,
        clamav: `${target.composeProject}-clamav`,
        uploads: `${target.composeProject}-uploads`,
      },
    },
  };
}

function applicationValue(metadata, infrastructure, credentials) {
  const fixtures = fixtureIds(metadata.value.runId);
  const authorization = deterministicFixtureAuthorization(metadata.value.runId, fixtures, metadata.target.hostname);
  const suffix = sha256(Buffer.from(metadata.value.runId)).slice(0, 12);
  return {
    schemaVersion: 1,
    scope: APPLICATION_CONFIG_SCOPE,
    runId: metadata.value.runId,
    sourceSha: metadata.value.sourceSha,
    targetSha256: metadata.targetSha256,
    database: {
      host: '127.0.0.1', port: infrastructure.services.postgres.port,
      databaseName: `neryth_staging_${suffix}`,
      appUsername: `neryth_staging_app_${suffix}`,
      ownerUsername: `neryth_staging_owner_${suffix}`,
      migrationUsername: `neryth_staging_migration_${suffix}`,
      providerUsername: `neryth_staging_provider_${suffix}`,
    },
    redis: { host: '127.0.0.1', port: infrastructure.services.redis.port, database: 7, username: `neryth-staging-${suffix}` },
    http: { host: '127.0.0.1', apiPort: infrastructure.services.api.port, frontendPort: infrastructure.services.frontend.port },
    fixtures,
    authorization,
    scanner: { writerUsername: metadata.value.provider.scanner.writerUsername },
    mail: metadata.target.externalProviders.mail,
    turnstile: {
      siteKey: metadata.value.provider.turnstile.siteKey,
      expectedHostname: metadata.target.hostname,
      expectedAction: 'admin-login',
      secretSha256: sha256(credentials.get('turnstileCredential').material),
    },
  };
}

function persistentBaseline(metadata) {
  const provider = metadata.value.provider;
  return [
    ['colima-profile', 'neryth-staging'],
    ['provider-account', `cloudflare:${provider.cloudflare.accountId}`],
    ['provider-account', `openai:${provider.ai.projectId}`],
    ['provider-account', `r2:${provider.storage.accountId}:${provider.storage.accessKeyId}`],
    ['provider-account', `sendgrid:${provider.mail.parentUsername}`],
    ['provider-account', `sentry:${provider.sentry.organization}/${provider.sentry.project}/${provider.sentry.projectId}`],
  ].map(([kind, identity]) => ({ kind, identity, identitySha256: sha256(Buffer.from(identity)) }))
    .sort((left, right) => {
      const a = `${left.kind}:${left.identity}`;
      const b = `${right.kind}:${right.identity}`;
      return a < b ? -1 : a > b ? 1 : 0;
    });
}

function executionValue({ metadata, infrastructure, runtime, artifacts, sourceMapArtifact, faultProxyManifest, credentials }) {
  const state = metadata.target.stateDirectory;
  const provider = metadata.value.provider;
  const frontendPort = infrastructure.services.frontend.port;
  const routeNames = {
    mail: 'neryth-staging-mail', ai: 'neryth-staging-openai',
    storage: 'neryth-staging-storage', scanner: 'neryth-staging-scanner',
  };
  const storageHost = `${provider.storage.accountId}.r2.cloudflarestorage.com`;
  const routes = {
    mail: { route: routeNames.mail, protocol: 'tcp', listenPort: 587, upstreamHost: 'smtp.sendgrid.net', upstreamPort: 587, sni: null },
    ai: { route: routeNames.ai, protocol: 'tls-sni', listenPort: 443, upstreamHost: 'api.openai.com', upstreamPort: 443, sni: 'api.openai.com' },
    storage: { route: routeNames.storage, protocol: 'tls-sni', listenPort: 443, upstreamHost: storageHost, upstreamPort: 443, sni: storageHost },
    scanner: { route: routeNames.scanner, protocol: 'tcp', listenPort: 3310, upstreamHost: 'clamav', upstreamPort: 3310, sni: null },
  };
  const connectorSupervisor = engineBinding(runtime, ENGINE_PATHS.connectorSupervisor, 'cloudflared connector supervisor', { executable: true });
  const faultProxySupply = {
    platform: 'linux/arm64',
    baseImageDigest: FAULT_PROXY_ARM64_BASE_DIGEST,
    producer: engineBinding(runtime, ENGINE_PATHS.faultProxyProducer, 'fault-proxy producer', { executable: true }),
    source: engineBinding(runtime, ENGINE_PATHS.faultProxySource, 'fault-proxy source', { executable: true }),
    dockerfile: engineBinding(runtime, ENGINE_PATHS.faultProxyDockerfile, 'fault-proxy Dockerfile'),
    imageManifest: { path: faultProxyManifest.path, sha256: faultProxyManifest.sha256 },
  };
  invariant(faultProxyManifest.value.sourceSha256 === faultProxySupply.source.sha256
    && faultProxyManifest.value.dockerfileSha256 === faultProxySupply.dockerfile.sha256,
  'fault-proxy producer output does not bind the installed reviewed source and Dockerfile');
  const publicKey = credentials.get('sentryIngestCredential').material.toString('ascii');
  return {
    schemaVersion: 2,
    scope: EXECUTION_CONFIG_SCOPE,
    runId: metadata.value.runId,
    sourceSha: metadata.value.sourceSha,
    targetSha256: metadata.targetSha256,
    executionLocus: { kind: 'host-controller', dockerContext: 'colima-neryth-staging', targetIp: '127.0.0.1' },
    persistentBaseline: persistentBaseline(metadata),
    faultProxy: {
      schemaVersion: 1, interface: 'neryth-fault-proxy-v1', adminPort: 8474,
      upstreamResolver: { protocol: 'udp', host: '1.1.1.1', port: 53 },
      config: { path: artifacts.faultProxyConfig.path, sha256: artifacts.faultProxyConfig.sha256 },
      supplyChain: faultProxySupply,
      routes,
    },
    cloudflaredConnector: {
      schemaVersion: 1, interface: 'neryth-cloudflared-connector-v1', supervisor: connectorSupervisor,
      tokenFilePath: path.join(state, 'cloudflared-token'), readyFilePath: path.join(state, 'cloudflared-ready.json'),
      metricsPort: 60123, maxLifetimeSeconds: 7200, tunnelId: provider.cloudflare.tunnelId,
      hostname: metadata.target.hostname, origin: `http://127.0.0.1:${frontendPort}`,
    },
    runtimeMounts: {
      secretsTmpfs: '/run/neryth-staging-secrets', uploadsTarget: '/app/uploads',
      postgresPasswordTarget: '/run/neryth-staging-secrets/postgres-password',
      postgresInitTarget: '/run/neryth-staging-secrets/postgres-init.sql',
      postgresBootstrapPasswordTarget: '/run/neryth-staging-secrets/postgres-bootstrap-password',
      databaseAppPasswordTarget: '/run/neryth-staging-secrets/database-app-password',
      migrationPasswordTarget: '/run/neryth-staging-secrets/migration-password',
      providerDatabasePasswordTarget: '/run/neryth-staging-secrets/provider-database-password',
      redisConfigTarget: '/run/neryth-staging-secrets/redis.conf',
      backendEnvironmentTarget: '/run/neryth-staging-secrets/backend.env',
      frontendConfigTarget: '/run/neryth-staging-secrets/Caddyfile',
      faultProxyConfigTarget: '/run/neryth-staging-secrets/fault-proxy.json',
    },
    gateCapabilities: {
      backupRestore: { backupArtifactPath: path.join(state, 'backup.dump'), restoreDatabaseName: 'neryth_staging_restore' },
      failedDeploy: { candidateTransactionId: 'neryth-staging-candidate', rollbackTransactionId: 'neryth-staging-rollback', failureInjectionId: 'neryth-staging-failure' },
      forwardFix: { failedMigration: artifacts.failedMigration, repairMigration: artifacts.repairMigration, recoveryDatabaseName: 'neryth_staging_forward_fix' },
      redisOutage: { workload: artifacts.durableWorkload, submitPath: '/api/v1/documents/upload/wo', statusPath: '/api/v1/documents' },
      providerOutage: {
        faultRoutes: routeNames, sendgridWebhookId: provider.mail.eventWebhookId,
        sendgridWebhookPath: '/api/v1/webhooks/sendgrid',
        sendgridWebhookEvents: ['bounce', 'deferred', 'delivered', 'dropped', 'processed', 'spam_report'],
        sendgridWebhookPublicKey: artifacts.sendgridWebhookPublicKey,
        signedUrlReceipt: { path: path.join(state, 'signed-url-issuance-receipt.json'), routeTemplate: '/api/v1/documents/{documentId}/download', responseMode: 'redirect-location-v1', maxTtlSeconds: 600 },
      },
      secretRotation: { boundary: 'email-delivery-correlation', containerRole: 'api', currentVariable: 'EMAIL_DELIVERY_CORRELATION_SECRET', previousVariable: 'EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS' },
      sentry: { sourceMapArtifact, runtimeDsn: `https://${publicKey}@${provider.sentry.ingestHost}/${provider.sentry.projectId}` },
      cloudflareWaf: {
        zoneId: provider.cloudflare.zoneId, dnsRecordId: provider.cloudflare.dnsRecordId,
        tunnelId: provider.cloudflare.tunnelId, tunnelRouteHostname: metadata.target.hostname,
        tunnelConfigurationSha256: provider.cloudflare.tunnelConfigurationSha256,
        tunnelOrigin: `http://127.0.0.1:${frontendPort}`, rulesetId: provider.cloudflare.rulesetId,
        wafPhase: 'http_request_firewall_custom', wafEntrypoint: 'entry_point_ruleset',
      },
    },
  };
}

function rollbackBindings(bindings, label) {
  let failure = null;
  for (const binding of [...bindings].reverse()) {
    try {
      const current = fs.lstatSync(binding.path, { bigint: true });
      invariant(current.dev === binding.metadata.dev && current.ino === binding.metadata.ino
        && current.nlink === 1n, `${label} rollback identity changed`);
      fs.unlinkSync(binding.path);
      fsyncPrivateDirectory(path.dirname(binding.path), `${label} rollback parent`);
    } catch (error) { failure ||= error; }
  }
  if (failure) throw new GuardError(`${label} rollback failed closed: ${safeMessage(failure)}`);
}

function rollbackEmptyDirectories(bindings, label) {
  let failure = null;
  for (const binding of bindings) {
    try {
      const current = fs.lstatSync(binding.path, { bigint: true });
      invariant(current.isDirectory() && !current.isSymbolicLink()
        && current.dev === binding.metadata.dev && current.ino === binding.metadata.ino,
      `${label} rollback identity changed`);
      fs.rmdirSync(binding.path);
      fsyncPrivateDirectory(path.dirname(binding.path), `${label} rollback parent`);
    } catch (error) {
      if (error?.code !== 'ENOENT') failure ||= error;
    }
  }
  if (failure) throw new GuardError(`${label} rollback failed closed: ${safeMessage(failure)}`);
}

function verifySigningIdentity({ signingKey, allowedSigners, identity, sshKeygenPath, directory }) {
  const sshKeygen = bindFile(sshKeygenPath, 'signing-key verification tool', { executable: true });
  const attest = (binding) => reattestBoundFile(binding.attestation || binding);
  const probe = Buffer.from(`neryth-staging-signing-key-probe-v1\0${crypto.randomBytes(32).toString('hex')}`);
  const common = {
    env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' },
    encoding: null, timeout: 15_000, maxBuffer: 1024 * 1024,
  };
  for (const binding of [sshKeygen, signingKey, allowedSigners]) attest(binding);
  const sign = spawnSync(sshKeygen.path, ['-Y', 'sign', '-f', signingKey.path, '-n', 'neryth-staging-backup'], {
    ...common, input: probe, stdio: ['pipe', 'pipe', 'pipe'],
  });
  invariant(!sign.error && sign.status === 0 && Buffer.isBuffer(sign.stdout)
    && sign.stdout.includes(Buffer.from('BEGIN SSH SIGNATURE')),
  'staging receipt signing key could not sign the fixed namespace probe');
  for (const binding of [sshKeygen, signingKey, allowedSigners]) attest(binding);
  const signature = writeExclusivePrivateFile(path.join(directory, 'signing-key-probe.sig'), sign.stdout,
    'signing-key probe signature');
  try {
    for (const binding of [sshKeygen, signingKey, allowedSigners]) attest(binding);
    const verify = spawnSync(sshKeygen.path, [
      '-Y', 'verify', '-f', allowedSigners.path, '-I', identity,
      '-n', 'neryth-staging-backup', '-s', signature.path,
    ], { ...common, input: probe, stdio: ['pipe', 'pipe', 'pipe'] });
    invariant(!verify.error && verify.status === 0,
      'staging receipt signing key does not match the exact allowed-signers identity');
    for (const binding of [sshKeygen, signingKey, allowedSigners]) attest(binding);
  } finally {
    rollbackBindings([signature], 'signing-key probe');
  }
}

function sealPackage(args, dependencies = {}) {
  const metadata = readMetadata(args.outputRoot);
  const runtime = runtimeDefaults(dependencies.runtime);
  invariant(runtime.sourceRoot === SOURCE_ROOT, 'production source root must remain /opt/neryth/source');
  invariant(args.credentialPolicyPath === runtime.credentialPolicyPath,
    'credential policy must use the exact trusted authority path');
  (dependencies.attestSourceCheckout || attestSourceCheckout)(metadata.value.sourceSha);
  const credentials = readAllCredentials(metadata);
  const imageInput = readCanonical(args.imageDescriptorPath, 'image input descriptor', 256 * 1024);
  validateImageInput(imageInput.value, metadata.value.sourceSha);
  const provenanceReceiptInput = readBoundFile(imageInput.value.provenance.receiptPath, {
    label: 'signed image provenance receipt', maxBytes: 1024 * 1024, mode: 0o600,
  });
  const provenanceSignatureInput = readBoundFile(imageInput.value.provenance.signaturePath, {
    label: 'signed image provenance receipt signature', maxBytes: 64 * 1024, mode: 0o600,
  });
  invariant(provenanceReceiptInput.sha256 === imageInput.value.provenance.receiptSha256
    && provenanceSignatureInput.sha256 === imageInput.value.provenance.signatureSha256,
  'image input provenance receipt or signature hash binding is invalid');
  const verifiedImageProvenance = (
    dependencies.verifyImageProvenance || imageProvenance.verifySignedImageProvenanceReceipt
  )({
    receiptPath: provenanceReceiptInput.path,
    signaturePath: provenanceSignatureInput.path,
    allowedSignersPath: runtime.allowedSignersPath,
    dockerPath: runtime.toolPaths.docker,
    expectedSourceSha: metadata.value.sourceSha,
    nowMs: Date.now(),
  });
  invariant(verifiedImageProvenance?.sourceSha === metadata.value.sourceSha
    && verifiedImageProvenance.rollbackBaselineSourceSha === imageInput.value.baseline.sourceSha
    && canonicalBytes(verifiedImageProvenance.candidateImages)
      .equals(canonicalBytes(imageInput.value.candidateImages))
    && canonicalBytes(verifiedImageProvenance.rollbackBaselineImages)
      .equals(canonicalBytes(imageInput.value.baseline.images)),
  'image input digests are not derived from the exact signed provenance authorities');
  const policyBinding = readBoundFile(args.credentialPolicyPath, {
    label: 'credential policy authority', maxBytes: 64 * 1024, mode: runtime.authorityPublicMode,
    ownerUid: runtime.authorityOwnerUid, ancestorOwnerUid: runtime.authorityAncestorOwnerUid,
  });
  const policy = validateCredentialPolicy(parseCanonicalJson(policyBinding, 'credential policy authority'));
  if (args.credentialPolicyPath === PRODUCTION_CREDENTIAL_POLICY_PATH) {
    const verifiedAuthority = (
      dependencies.verifyCredentialPolicyAuthority
      || credentialPolicyAuthority.verifyAuthorityReceipt
    )({ policyPath: args.credentialPolicyPath });
    invariant(verifiedAuthority?.policySha256 === policyBinding.sha256,
      'credential policy authority receipt does not bind the exact loaded policy');
  }
  const credentialDigests = [...credentials.values()].map(({ material }) => sha256(material));
  invariant(credentialDigests.every((digest) => !policy.digests.includes(digest)),
    'staging credential digest overlaps the supplied production digest policy');
  const definitionsInput = readCanonical(args.definitionsManifestPath, 'scanner definitions manifest', 256 * 1024);
  const sourceMapsInput = readCanonical(args.sourceMapManifestPath, 'source-map manifest', 256 * 1024);
  const faultProxyInput = readCanonical(args.faultProxyImageManifestPath, 'fault-proxy image manifest', 256 * 1024);
  const webhookKeyInput = readBoundFile(args.sendgridWebhookPublicKeyPath, {
    label: 'SendGrid webhook public key', maxBytes: 64 * 1024, mode: 0o600,
  });
  const signingKeyInput = readBoundFile(args.signingPrivateKeyPath, {
    label: 'staging receipt signing key', maxBytes: 64 * 1024, mode: 0o600,
  });
  invariant(hasExactKeys(definitionsInput.value, [
    'schemaVersion', 'clamavImageDigest', 'definitionsArtifactPath',
    'definitionsArtifactSha256', 'definitionsDigest', 'capturedAt',
  ]) && definitionsInput.value.schemaVersion === 1
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(definitionsInput.value.capturedAt)
    && Number.isFinite(Date.parse(definitionsInput.value.capturedAt))
    && Date.parse(definitionsInput.value.capturedAt) <= Date.now() + (5 * 60 * 1000)
    && Date.now() - Date.parse(definitionsInput.value.capturedAt) <= 24 * 60 * 60 * 1000,
  'scanner definitions manifest schema or 24-hour freshness is invalid');
  invariant(hasExactKeys(sourceMapsInput.value, [
    'schemaVersion', 'sourceSha', 'frontendImageDigest', 'servedJsSetSha256',
    'hiddenSourceMapSetSha256', 'sourceMapArtifact', 'mapsExcludedFromImage',
  ]) && sourceMapsInput.value.schemaVersion === 3
    && hasExactKeys(sourceMapsInput.value.sourceMapArtifact, ['path', 'sha256'])
    && HEX64.test(sourceMapsInput.value.sourceMapArtifact.sha256),
  'source-map producer manifest must use the exact v3 schema');

  const finalDirectory = path.join(args.outputRoot, 'sealed');
  try { fs.lstatSync(finalDirectory); throw new GuardError('sealed package already exists'); } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const temporaryDirectory = finalDirectory;
  const temporaryDirectoryBinding = createPrivateDirectory(temporaryDirectory, 'seal transaction directory');
  const ownedBindings = [];
  const createArtifact = (name, bytes, label) => {
    const binding = privateArtifact(temporaryDirectory, name, bytes, label);
    ownedBindings.push(binding);
    return binding;
  };
  let published = false;
  try {
    const definitionsArtifactInput = readBoundFile(definitionsInput.value.definitionsArtifactPath, {
      label: 'scanner definitions artifact', maxBytes: 256 * 1024 * 1024, mode: 0o600,
    });
    invariant(definitionsInput.value.definitionsArtifactSha256 === definitionsArtifactInput.sha256
      && definitionsInput.value.definitionsDigest === `sha256:${definitionsArtifactInput.sha256}`
      && definitionsInput.value.clamavImageDigest === metadata.target.externalProviders.scanner.imageDigest
      && definitionsInput.value.definitionsDigest === metadata.target.externalProviders.scanner.definitionsDigest,
    'scanner definitions producer output does not match the provider identity and artifact');
    ownedBindings.push(writeExclusivePrivateFile(
      path.join(temporaryDirectory, 'scanner-definitions.bin'), definitionsArtifactInput.bytes,
      'sealed scanner definitions artifact',
    ));
    const finalDefinitionsArtifactPath = path.join(finalDirectory, 'scanner-definitions.bin');
    const definitions = {
      ...definitionsInput.value,
      definitionsArtifactPath: finalDefinitionsArtifactPath,
    };
    const definitionsBinding = createArtifact('scanner-definitions.json', canonicalBytes(definitions), 'sealed scanner definitions manifest');

    const provenanceReceipt = createArtifact(
      'image-provenance-receipt.json', provenanceReceiptInput.bytes,
      'sealed signed image provenance receipt',
    );
    const provenanceSignature = createArtifact(
      'image-provenance-receipt.json.sig', provenanceSignatureInput.bytes,
      'sealed signed image provenance receipt signature',
    );

    const sourceMapArtifactInput = readCanonical(sourceMapsInput.value.sourceMapArtifact.path, 'source-map artifact', 64 * 1024 * 1024);
    invariant(sourceMapsInput.value.sourceMapArtifact.sha256 === sourceMapArtifactInput.binding.sha256
      && sourceMapsInput.value.sourceSha === metadata.value.sourceSha
      && sourceMapsInput.value.frontendImageDigest === imageInput.value.candidateImages.frontend
      && sourceMapsInput.value.mapsExcludedFromImage === true,
    'source-map producer output does not match the exact candidate');
    validateSourceMapArtifact(sourceMapArtifactInput.value, {
      sourceSha: metadata.value.sourceSha,
      servedJsSetSha256: sourceMapsInput.value.servedJsSetSha256,
      hiddenSourceMapSetSha256: sourceMapsInput.value.hiddenSourceMapSetSha256,
    });
    const sourceMapArtifact = createArtifact('source-map-artifact.json', sourceMapArtifactInput.binding.bytes, 'sealed source-map artifact');
    const sourceMapManifest = {
      ...sourceMapsInput.value,
      sourceMapArtifact: { path: path.join(finalDirectory, 'source-map-artifact.json'), sha256: sourceMapArtifact.sha256 },
    };
    const sourceMapManifestBinding = createArtifact('source-map-manifest.json', canonicalBytes(sourceMapManifest), 'sealed source-map manifest');

    const faultProxyManifest = faultProxyInput.value;
    invariant(hasExactKeys(faultProxyManifest, [
      'schemaVersion', 'scope', 'sourceSha', 'platform', 'baseImageDigest', 'imageDigest',
      'sourceSha256', 'dockerfileSha256', 'dockerClientSha256', 'dockerContext',
      'faultctlPath', 'daemonPath',
    ]) && faultProxyManifest.schemaVersion === 1
      && faultProxyManifest.scope === 'neryth-staging-fault-proxy-image'
      && faultProxyManifest.sourceSha === metadata.value.sourceSha
      && faultProxyManifest.imageDigest === imageInput.value.candidateImages.faultProxy
      && faultProxyManifest.baseImageDigest === FAULT_PROXY_ARM64_BASE_DIGEST
      && faultProxyManifest.platform === 'linux/arm64'
      && faultProxyManifest.dockerContext === 'colima-neryth-staging',
    'fault-proxy producer output is not the exact candidate binding');
    const faultProxyManifestBinding = createArtifact('fault-proxy-image.json', faultProxyInput.binding.bytes, 'sealed fault-proxy image manifest');
    const faultProxyManifestFinal = Object.freeze({
      path: path.join(finalDirectory, 'fault-proxy-image.json'),
      sha256: faultProxyManifestBinding.sha256,
      value: faultProxyManifest,
    });

    const webhookText = webhookKeyInput.bytes.toString('ascii').trim();
    invariant(/^[A-Za-z0-9+/]+={0,2}$/.test(webhookText)
      && sha256(Buffer.from(webhookText)) === metadata.value.provider.mail.eventWebhookPublicKeySha256,
    'SendGrid webhook public key does not match the provider descriptor');
    let webhookPublicKey;
    try { webhookPublicKey = crypto.createPublicKey({ key: Buffer.from(webhookText, 'base64'), format: 'der', type: 'spki' }); }
    catch { throw new GuardError('SendGrid webhook public key is not DER SPKI'); }
    invariant(webhookPublicKey.asymmetricKeyType === 'ec'
      && webhookPublicKey.asymmetricKeyDetails?.namedCurve === 'prime256v1',
    'SendGrid webhook public key must be EC P-256');
    const webhookKey = createArtifact('sendgrid-webhook-public-key.txt', Buffer.from(`${webhookText}\n`), 'sealed SendGrid webhook public key');

    const signingKey = createArtifact('receipt-signing-key', signingKeyInput.bytes, 'sealed signing key');
    const allowedSigners = bindFile(runtime.allowedSignersPath, 'staging allowed signers', {
      mode: runtime.authorityPublicMode,
    });
    (dependencies.verifySigningIdentity || verifySigningIdentity)({
      signingKey, allowedSigners, identity: metadata.value.provider.signing.signerIdentity,
      sshKeygenPath: runtime.toolPaths.sshKeygen, directory: temporaryDirectory,
    });

    const composition = engineBinding(runtime, ENGINE_PATHS.composition, 'composition executable', { executable: true });
    const node = bindFile(runtime.nodePath, 'Node 22.13.0 runtime', { executable: true });
    const tools = Object.fromEntries(TOOL_ROLE_KEYS.map((role) => [role, bindFile(runtime.toolPaths[role], `${role} tool`, { executable: true })]));
    const isolationIdentity = {
      provider: 'colima', profile: 'neryth-staging', dockerContext: 'colima-neryth-staging', targetIp: '127.0.0.1',
    };
    const vmIdentitySha256 = (dependencies.deriveVmIdentity || deriveVmIdentity)(runtime, isolationIdentity);
    invariant(HEX64.test(vmIdentitySha256), 'live Colima VM identity derivation did not return SHA-256');
    const isolation = { ...isolationIdentity, vmIdentitySha256 };
    invariant(faultProxyManifest.dockerClientSha256 === tools.docker.sha256,
      'fault-proxy producer output does not bind the exact Docker tool');
    const imageValue = {
      schemaVersion: 3,
      sourceSha: metadata.value.sourceSha,
      images: imageInput.value.candidateImages,
      definitions: { manifestPath: path.join(finalDirectory, 'scanner-definitions.json'), manifestSha256: definitionsBinding.sha256 },
      sourceMaps: { manifestPath: path.join(finalDirectory, 'source-map-manifest.json'), manifestSha256: sourceMapManifestBinding.sha256, servedJsSha256: sourceMapsInput.value.servedJsSetSha256 },
      baseline: imageInput.value.baseline,
      provenance: {
        receiptPath: path.join(finalDirectory, 'image-provenance-receipt.json'),
        receiptSha256: provenanceReceipt.sha256,
        signaturePath: path.join(finalDirectory, 'image-provenance-receipt.json.sig'),
        signatureSha256: provenanceSignature.sha256,
      },
    };
    validateImageManifest(imageValue, metadata.value.sourceSha);
    const imageBinding = createArtifact('image-manifest.json', canonicalBytes(imageValue), 'sealed image manifest');
    const infrastructure = infrastructureValue(metadata, imageBinding.sha256, composition.sha256, isolation);
    const infrastructureBinding = createArtifact('infrastructure.json', canonicalBytes(infrastructure), 'sealed infrastructure config');
    const application = applicationValue(metadata, infrastructure, credentials);
    const applicationBinding = createArtifact('application-config.json', canonicalBytes(application), 'sealed application config');

    const failedMigration = createArtifact('failed-migration.sql', Buffer.from('BEGIN;\nSELECT 1/0;\n'), 'failed migration artifact');
    const repairMigration = createArtifact('repair-migration.sql', Buffer.from('BEGIN;\nSELECT 1;\nCOMMIT;\n'), 'repair migration artifact');
    const durableWorkload = createArtifact('durable-workload.json', canonicalBytes([{
      fileName: 'neryth-staging-redis-probe.txt', fileType: 'text/plain',
      fileBytesBase64: Buffer.from('neryth staging redis outage queue probe').toString('base64'),
    }]), 'durable workload artifact');
    const storageHost = `${metadata.value.provider.storage.accountId}.r2.cloudflarestorage.com`;
    const faultRoutes = {
      mail: { route: 'neryth-staging-mail', protocol: 'tcp', listenPort: 587, upstreamHost: 'smtp.sendgrid.net', upstreamPort: 587, sni: null },
      ai: { route: 'neryth-staging-openai', protocol: 'tls-sni', listenPort: 443, upstreamHost: 'api.openai.com', upstreamPort: 443, sni: 'api.openai.com' },
      storage: { route: 'neryth-staging-storage', protocol: 'tls-sni', listenPort: 443, upstreamHost: storageHost, upstreamPort: 443, sni: storageHost },
      scanner: { route: 'neryth-staging-scanner', protocol: 'tcp', listenPort: 3310, upstreamHost: 'clamav', upstreamPort: 3310, sni: null },
    };
    const faultProxyConfig = createArtifact('fault-proxy.json', canonicalBytes({
      schemaVersion: 1, interface: 'neryth-fault-proxy-v1', adminPort: 8474,
      upstreamResolver: { protocol: 'udp', host: '1.1.1.1', port: 53 }, routes: faultRoutes,
    }), 'fault-proxy config artifact');
    const finalArtifact = (binding, name) => ({ path: path.join(finalDirectory, name), sha256: binding.sha256 });
    const execution = executionValue({
      metadata, infrastructure, runtime,
      artifacts: {
        failedMigration: finalArtifact(failedMigration, 'failed-migration.sql'),
        repairMigration: finalArtifact(repairMigration, 'repair-migration.sql'),
        durableWorkload: finalArtifact(durableWorkload, 'durable-workload.json'),
        faultProxyConfig: finalArtifact(faultProxyConfig, 'fault-proxy.json'),
        sendgridWebhookPublicKey: finalArtifact(webhookKey, 'sendgrid-webhook-public-key.txt'),
      },
      sourceMapArtifact: finalArtifact(sourceMapArtifact, 'source-map-artifact.json'),
      faultProxyManifest: faultProxyManifestFinal,
      credentials,
    });
    const executionBinding = createArtifact('execution-config.json', canonicalBytes(execution), 'sealed execution config');
    const lifecycleExecutable = engineBinding(runtime, ENGINE_PATHS.lifecycle, 'lifecycle executable', { executable: true });
    const lifecycleValue = {
      schemaVersion: 3,
      scope: 'neryth-production-like-staging-lifecycle-config',
      runId: metadata.value.runId,
      sourceSha: metadata.value.sourceSha,
      targetSha256: metadata.targetSha256,
      artifacts: {
        infrastructureSha256: infrastructureBinding.sha256,
        applicationConfigSha256: applicationBinding.sha256,
        executionConfigSha256: executionBinding.sha256,
        compositionSha256: composition.sha256,
        imageManifestSha256: imageBinding.sha256,
        isolationSha256: sha256(canonicalBytes(isolation)),
      },
    };
    const lifecycleBinding = createArtifact('lifecycle-config.json', canonicalBytes(lifecycleValue), 'sealed lifecycle config');
    const engineDependencies = ENGINE_DEPENDENCIES.map((relative) => engineBinding(runtime, relative, `engine dependency ${relative}`));
    const adapters = {};
    for (const definition of GATE_DEFINITIONS) {
      const inputs = Object.fromEntries(definition.inputKeys.map((role) => {
        const credential = credentials.get(role).binding;
        return [role, { path: credential.path, sha256: credential.sha256 }];
      }));
      const configValue = { schemaVersion: 3, scope: ADAPTER_CONFIG_SCOPE, gate: definition.slug, target: metadata.target, inputs };
      const configBinding = createArtifact(`${definition.slug}.config.json`, canonicalBytes(configValue), `${definition.slug} adapter config`);
      const executable = engineBinding(runtime, `staging-adapters/${definition.slug}.cjs`, `${definition.slug} adapter executable`, { executable: true });
      adapters[definition.key] = {
        executablePath: executable.path, executableSha256: executable.sha256,
        configPath: path.join(finalDirectory, `${definition.slug}.config.json`), configSha256: configBinding.sha256,
        dependencies: engineDependencies,
      };
    }
    const coreDependencies = {
      contract: engineBinding(runtime, ENGINE_PATHS.contract, 'contract dependency'),
      receiptVerifier: engineBinding(runtime, ENGINE_PATHS.receiptVerifier, 'receipt verifier dependency'),
      journal: engineBinding(runtime, ENGINE_PATHS.journal, 'journal dependency'),
    };
    const sharedCore = engineBinding(runtime, ENGINE_PATHS.sharedCore, 'shared runtime core');
    const rehearsalValue = {
      schemaVersion: 6,
      scope: REHEARSAL_SCOPE,
      run: { id: metadata.value.runId },
      source: { sha: metadata.value.sourceSha },
      image: { manifestPath: path.join(finalDirectory, 'image-manifest.json'), manifestSha256: imageBinding.sha256 },
      runtime: {
        sharedCore,
        coreDependencies,
        composition,
        infrastructure: { path: path.join(finalDirectory, 'infrastructure.json'), sha256: infrastructureBinding.sha256 },
        applicationConfig: { path: path.join(finalDirectory, 'application-config.json'), sha256: applicationBinding.sha256 },
        executionConfig: { path: path.join(finalDirectory, 'execution-config.json'), sha256: executionBinding.sha256 },
        isolation,
        node: { path: node.path, sha256: node.sha256, version: NODE_VERSION },
        tools,
      },
      lifecycle: {
        executablePath: lifecycleExecutable.path, executableSha256: lifecycleExecutable.sha256,
        configPath: path.join(finalDirectory, 'lifecycle-config.json'), configSha256: lifecycleBinding.sha256,
        dependencies: engineDependencies,
        journalPath: path.join(metadata.target.stateDirectory, 'staging-transaction-journal.json'),
        cleanupEvidencePath: path.join(metadata.target.stateDirectory, 'staging-cleanup-evidence.json'),
      },
      target: metadata.target,
      adapters,
      credentialPolicy: { path: policyBinding.path, sha256: policyBinding.sha256 },
      signing: {
        privateKeyPath: path.join(finalDirectory, 'receipt-signing-key'), privateKeySha256: signingKey.sha256,
        allowedSignersPath: allowedSigners.path, allowedSignersSha256: allowedSigners.sha256,
        signerIdentity: metadata.value.provider.signing.signerIdentity,
      },
    };
    const rehearsalBinding = createArtifact('rehearsal-manifest.json', canonicalBytes(rehearsalValue), 'sealed rehearsal manifest');
    createArtifact('seal.json', canonicalBytes({
      schemaVersion: 1, scope: OUTPUT_SCOPE, runId: metadata.value.runId,
      sourceSha: metadata.value.sourceSha, rehearsalManifestSha256: rehearsalBinding.sha256,
    }), 'seal record');
    if (dependencies.beforePublish) dependencies.beforePublish({ temporaryDirectory, finalDirectory });
    fsyncPrivateDirectory(args.outputRoot, 'input package root');
    published = true;
    return Object.freeze({ rehearsalManifestPath: path.join(finalDirectory, 'rehearsal-manifest.json') });
  } finally {
    if (!published) {
      rollbackBindings(ownedBindings, 'seal transaction files');
      rollbackEmptyDirectories([temporaryDirectoryBinding], 'seal transaction directory');
    }
  }
}

function approvePackage({ outputRoot, decision }) {
  const metadata = readMetadata(outputRoot);
  invariant(decision === 'STAGING_REHEARSAL_APPROVED', 'owner decision must be STAGING_REHEARSAL_APPROVED');
  const seal = readCanonical(path.join(outputRoot, 'sealed', 'seal.json'), 'seal record', 64 * 1024);
  const rehearsal = readBoundFile(path.join(outputRoot, 'sealed', 'rehearsal-manifest.json'), {
    label: 'sealed rehearsal manifest', maxBytes: 1024 * 1024, mode: 0o600,
  });
  invariant(hasExactKeys(seal.value, [
    'schemaVersion', 'scope', 'runId', 'sourceSha', 'rehearsalManifestSha256',
  ]) && seal.value.schemaVersion === 1 && seal.value.scope === OUTPUT_SCOPE
    && seal.value.runId === metadata.value.runId && seal.value.sourceSha === metadata.value.sourceSha
    && seal.value.rehearsalManifestSha256 === rehearsal.sha256,
  'seal record does not bind the complete immutable rehearsal package');
  return writeExclusivePrivateFile(path.join(outputRoot, 'approval.json'), canonicalBytes({
    schemaVersion: 2,
    decision,
    scope: SCOPE,
    target: 'staging',
    sourceSha: metadata.value.sourceSha,
    runId: metadata.value.runId,
    rehearsalManifestSha256: rehearsal.sha256,
    gates: GATE_DEFINITIONS.map((definition) => definition.slug),
  }), 'owner approval');
}

function verifyPackage({ outputRoot }, dependencies = {}) {
  const metadata = readMetadata(outputRoot);
  const runtime = runtimeDefaults(dependencies.runtime);
  return loadExecutionContract({
    approvalPath: path.join(outputRoot, 'approval.json'),
    rehearsalManifestPath: path.join(outputRoot, 'sealed', 'rehearsal-manifest.json'),
    expectedSha: metadata.value.sourceSha,
    runId: metadata.value.runId,
    expectedSharedCorePath: path.join(runtime.engineRoot, ENGINE_PATHS.sharedCore),
    expectedCoreDependencyPaths: {
      contract: path.join(runtime.engineRoot, ENGINE_PATHS.contract),
      receiptVerifier: path.join(runtime.engineRoot, ENGINE_PATHS.receiptVerifier),
      journal: path.join(runtime.engineRoot, ENGINE_PATHS.journal),
    },
    expectedAllowedSignersPath: runtime.allowedSignersPath,
    environment: {},
  });
}

const CLI = Object.freeze({
  init: ['--output-root', '--run-id', '--source-sha', '--provider-descriptor'],
  'import-credential': ['--output-root', '--role'],
  'generate-local': ['--output-root'],
  seal: [
    '--output-root', '--image-descriptor', '--definitions-manifest', '--source-map-manifest',
    '--fault-proxy-image-manifest', '--credential-policy', '--sendgrid-webhook-public-key',
    '--signing-private-key',
  ],
  approve: ['--output-root', '--decision'],
  verify: ['--output-root'],
});

function parseFixed(argv) {
  invariant(Array.isArray(argv) && argv.length >= 1 && Object.hasOwn(CLI, argv[0]),
    'input-package command is invalid');
  const phase = argv[0];
  const names = CLI[phase];
  invariant(argv.length === 1 + (names.length * 2), 'input-package command requires the exact fixed argument vector');
  const values = {};
  names.forEach((name, index) => {
    invariant(argv[1 + (index * 2)] === name, 'input-package command requires the exact fixed argument vector');
    const value = argv[2 + (index * 2)];
    invariant(typeof value === 'string' && value.length > 0 && !value.includes('\0'),
      'input-package argument value is invalid');
    values[name.slice(2).replace(/-([a-z])/g, (_, character) => character.toUpperCase())] = value;
  });
  return Object.freeze({ phase, values: Object.freeze(values) });
}

function readStdin(maxBytes = 4096) {
  const chunks = [];
  let length = 0;
  const buffer = Buffer.allocUnsafe(1024);
  while (true) {
    const count = fs.readSync(0, buffer, 0, buffer.length, null);
    if (count === 0) break;
    length += count;
    invariant(length <= maxBytes, 'credential stdin exceeds its byte bound');
    chunks.push(Buffer.from(buffer.subarray(0, count)));
  }
  return Buffer.concat(chunks);
}

async function main(argv = process.argv.slice(2)) {
  try {
    const { phase, values } = parseFixed(argv);
    if (phase === 'init') initPackage({
      outputRoot: values.outputRoot, runId: values.runId, sourceSha: values.sourceSha,
      providerDescriptorPath: values.providerDescriptor,
    });
    else if (phase === 'import-credential') importCredential({
      outputRoot: values.outputRoot, role: values.role, secretBytes: readStdin(),
    });
    else if (phase === 'generate-local') generateLocal({ outputRoot: values.outputRoot });
    else if (phase === 'seal') sealPackage({
      outputRoot: values.outputRoot,
      imageDescriptorPath: values.imageDescriptor,
      definitionsManifestPath: values.definitionsManifest,
      sourceMapManifestPath: values.sourceMapManifest,
      faultProxyImageManifestPath: values.faultProxyImageManifest,
      credentialPolicyPath: values.credentialPolicy,
      sendgridWebhookPublicKeyPath: values.sendgridWebhookPublicKey,
      signingPrivateKeyPath: values.signingPrivateKey,
    });
    else if (phase === 'approve') approvePackage({ outputRoot: values.outputRoot, decision: values.decision });
    else verifyPackage({ outputRoot: values.outputRoot });
    process.stdout.write(`STAGING_INPUT_PACKAGE_OK: ${phase}\n`);
    return 0;
  } catch (error) {
    const blocked = error?.exitCode === 78;
    process.stderr.write(`${blocked ? 'BLOCKED_EXTERNAL_INPUT' : 'STAGING_INPUT_PACKAGE_FAILED'}: ${safeMessage(error)}\n`);
    return blocked ? 78 : 1;
  }
}

if (require.main === module) main().then((code) => { process.exitCode = code; });

module.exports = {
  CLI,
  ENGINE_DEPENDENCIES,
  ENGINE_PATHS,
  IMAGE_INPUT_SCOPE,
  IMPORTED_ROLES,
  LOCAL_ROLES,
  OUTPUT_SCOPE,
  PRODUCTION_TOOLS,
  PROVIDER_SCOPE,
  SOURCE_ROOT,
  approvePackage,
  credentialPath,
  generateLocal,
  importCredential,
  initPackage,
  main,
  parseFixed,
  readMetadata,
  sealPackage,
  targetFromProvider,
  validateImageInput,
  validateProviderDescriptor,
  verifyPackage,
  workloadJwt,
};
