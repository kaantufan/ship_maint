#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const {
  BlockedExternalInputError,
  CLEANUP_COUNT_KEYS,
  CREDENTIAL_ROLE_KEYS,
  GATE_DEFINITIONS,
  GuardError,
  PRODUCTION_CREDENTIAL_POLICY_PATH,
  canonicalBytes,
  deterministicFixtureId,
  hasExactKeys,
  invariant,
  parseCanonicalJson,
  readBoundFile,
  sha256,
  validateAdapterConfig,
  validateApplicationConfig,
  validateCredentialSecret,
  validateCredentialPolicy,
  validateExecutionConfig,
  validateImageManifest,
  validateTarget,
  writeExclusivePrivateFile,
} = require('../lib/staging-gate-contract.cjs');
const {
  appendResource,
  readTransactionJournal,
  removeResource,
  transitionJournal,
} = require('../lib/staging-transaction-journal.cjs');
const { buildCompositionPlan, runBoundCommand } = require('./composition.cjs');
const { buildProviderApiPlan } = require('./adapter-core.cjs');
const { deriveColimaVmIdentitySha256 } = require('./gate-operations.cjs');
const { providerDatabase, request: boundedRequest } = require('./direct-gates.cjs');
const {
  assertOwnedSentryRelease,
  confirmSentryReleaseAbsent,
  providerRunMarker,
  sentryReleaseVersion,
} = require('./provider-direct-gates.cjs');

const ARGUMENTS = Object.freeze([
  '--phase', '--run-id', '--source-sha', '--rehearsal-manifest-sha256', '--target-sha256',
  '--rehearsal-manifest', '--journal', '--cleanup-evidence', '--config',
  '--lifecycle-executable-sha256', '--lifecycle-config-sha256',
]);
const ZERO_COUNTS = Object.freeze(Object.fromEntries(CLEANUP_COUNT_KEYS.map((key) => [key, 0])));

function parseLifecycleArguments(argv) {
  invariant(Array.isArray(argv) && argv.length === ARGUMENTS.length * 2, 'lifecycle requires the exact fixed argument vector');
  const value = {};
  for (let index = 0; index < ARGUMENTS.length; index += 1) {
    invariant(argv[index * 2] === ARGUMENTS[index], 'lifecycle requires the exact fixed argument vector');
    value[ARGUMENTS[index].slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = argv[(index * 2) + 1];
  }
  invariant(['provision', 'recover', 'finalize'].includes(value.phase), 'lifecycle phase is invalid');
  return Object.freeze(value);
}

function loadLifecycleContext(args) {
  const activeExecutable = readBoundFile(fs.realpathSync.native(__filename), {
    label: 'active lifecycle executable', maxBytes: 16 * 1024 * 1024, executable: true,
  });
  invariant(activeExecutable.sha256 === args.lifecycleExecutableSha256,
    'active lifecycle executable hash changed');
  const manifestBinding = readBoundFile(args.rehearsalManifest, { label: 'lifecycle rehearsal manifest', maxBytes: 1024 * 1024, mode: 0o600 });
  invariant(manifestBinding.sha256 === args.rehearsalManifestSha256, 'lifecycle rehearsal manifest hash changed');
  const manifest = parseCanonicalJson(manifestBinding, 'lifecycle rehearsal manifest');
  invariant(manifest.schemaVersion === 6 && manifest.run.id === args.runId && manifest.source.sha === args.sourceSha,
    'lifecycle requires exact rehearsal v6 run/source binding');
  const configBinding = readBoundFile(args.config, { label: 'lifecycle config', maxBytes: 1024 * 1024, mode: 0o600 });
  invariant(configBinding.sha256 === args.lifecycleConfigSha256, 'lifecycle config hash changed');
  const config = parseCanonicalJson(configBinding, 'lifecycle config');
  invariant(config.schemaVersion === 3 && config.runId === args.runId && config.sourceSha === args.sourceSha
    && config.targetSha256 === args.targetSha256, 'lifecycle config v3 run/source/target binding is invalid');
  const target = validateTarget(manifest.target);
  invariant(sha256(canonicalBytes(target)) === args.targetSha256, 'lifecycle target hash binding is invalid');
  const infrastructureBinding = readBoundFile(manifest.runtime.infrastructure.path, { label: 'lifecycle infrastructure', maxBytes: 1024 * 1024, mode: 0o600 });
  const applicationConfigBinding = readBoundFile(manifest.runtime.applicationConfig.path, { label: 'lifecycle application config', maxBytes: 1024 * 1024, mode: 0o600 });
  const executionConfigBinding = readBoundFile(manifest.runtime.executionConfig.path, { label: 'lifecycle execution config', maxBytes: 1024 * 1024, mode: 0o600 });
  const imageBinding = readBoundFile(manifest.image.manifestPath, { label: 'lifecycle image manifest', maxBytes: 1024 * 1024, mode: 0o600 });
  invariant(infrastructureBinding.sha256 === config.artifacts.infrastructureSha256
    && applicationConfigBinding.sha256 === config.artifacts.applicationConfigSha256
    && executionConfigBinding.sha256 === config.artifacts.executionConfigSha256
    && imageBinding.sha256 === config.artifacts.imageManifestSha256,
  'lifecycle artifact hash chain is invalid');
  const infrastructure = parseCanonicalJson(infrastructureBinding, 'lifecycle infrastructure config');
  const applicationConfig = validateApplicationConfig(
    parseCanonicalJson(applicationConfigBinding, 'lifecycle application config'),
    { runId: args.runId, sourceSha: args.sourceSha, targetSha256: args.targetSha256, target, infrastructure },
  );
  const executionConfig = validateExecutionConfig(
    parseCanonicalJson(executionConfigBinding, 'lifecycle execution config'),
    {
      runId: args.runId, sourceSha: args.sourceSha, targetSha256: args.targetSha256, target,
      isolation: manifest.runtime.isolation, infrastructure,
    },
  );
  const imageManifest = parseCanonicalJson(imageBinding, 'lifecycle image manifest');
  validateImageManifest(imageManifest, args.sourceSha);
  const definitionsManifestBinding = readBoundFile(imageManifest.definitions.manifestPath, {
    label: 'lifecycle scanner definitions manifest', maxBytes: 256 * 1024, mode: 0o600,
  });
  invariant(definitionsManifestBinding.sha256 === imageManifest.definitions.manifestSha256,
    'lifecycle definitions manifest hash changed');
  const definitionsManifest = parseCanonicalJson(
    definitionsManifestBinding, 'lifecycle scanner definitions manifest',
  );
  invariant(hasExactKeys(definitionsManifest, [
    'schemaVersion', 'clamavImageDigest', 'definitionsArtifactPath',
    'definitionsArtifactSha256', 'definitionsDigest', 'capturedAt',
  ]) && definitionsManifest.schemaVersion === 1
    && definitionsManifest.clamavImageDigest === imageManifest.images.clamav
    && definitionsManifest.definitionsDigest === `sha256:${definitionsManifest.definitionsArtifactSha256}`,
  'lifecycle definitions manifest semantics changed');
  const definitionsArtifact = readBoundFile(definitionsManifest.definitionsArtifactPath, {
    label: 'lifecycle scanner definitions artifact', maxBytes: 256 * 1024 * 1024, mode: 0o600,
  });
  invariant(definitionsArtifact.sha256 === definitionsManifest.definitionsArtifactSha256,
    'lifecycle definitions artifact hash changed');
  const policyBinding = readBoundFile(manifest.credentialPolicy.path, {
    label: 'lifecycle credential policy', maxBytes: 64 * 1024,
    ...(manifest.credentialPolicy.path === PRODUCTION_CREDENTIAL_POLICY_PATH
      ? { mode: 0o644, ownerUid: 0, ancestorOwnerUid: 0 }
      : { mode: 0o600 }),
  });
  invariant(policyBinding.sha256 === manifest.credentialPolicy.sha256,
    'lifecycle credential policy hash changed');
  const credentialPolicy = validateCredentialPolicy(
    parseCanonicalJson(policyBinding, 'lifecycle credential policy'),
  );
  for (const [role, declared] of Object.entries(manifest.runtime.tools)) {
    const tool = readBoundFile(declared.path, {
      label: `lifecycle ${role} tool`, maxBytes: 256 * 1024 * 1024,
      executable: true, allowRootOwner: true,
    });
    invariant(tool.sha256 === declared.sha256, `lifecycle ${role} tool hash changed`);
  }
  const credentials = {};
  for (const definition of GATE_DEFINITIONS) {
    const declaration = manifest.adapters[definition.key];
    const adapterConfigBinding = readBoundFile(declaration.configPath, {
      label: `lifecycle ${definition.slug} adapter config`, maxBytes: 1024 * 1024, mode: 0o600,
    });
    invariant(adapterConfigBinding.sha256 === declaration.configSha256,
      `lifecycle ${definition.slug} adapter config hash changed`);
    const adapterConfig = validateAdapterConfig(
      parseCanonicalJson(adapterConfigBinding, `lifecycle ${definition.slug} adapter config`), definition, target,
    );
    for (const inputKey of definition.inputKeys) {
      invariant(!credentials[inputKey], `lifecycle credential role ${inputKey} is duplicated`);
      const declared = adapterConfig.inputs[inputKey];
      const binding = readBoundFile(declared.path, {
        label: `lifecycle ${inputKey}`, maxBytes: 256 * 1024, mode: 0o600,
      });
      invariant(binding.sha256 === declared.sha256, `lifecycle ${inputKey} hash changed`);
      const value = validateCredentialSecret(parseCanonicalJson(binding, `lifecycle ${inputKey}`), {
        definition, inputKey, targetSha256: args.targetSha256, runId: args.runId,
      });
      credentials[inputKey] = Object.freeze({ binding, value, secret: Buffer.from(value.secretMaterialBase64, 'base64') });
    }
  }
  invariant(Object.keys(credentials).length === CREDENTIAL_ROLE_KEYS.length,
    'lifecycle did not load the exact twenty-five credential roles');
  const credentialDigests = Object.values(credentials).map(({ secret }) => sha256(secret));
  invariant(new Set(credentialDigests).size === credentialDigests.length,
    'lifecycle credentials are not pairwise distinct');
  const forbidden = new Set(credentialPolicy.digests);
  invariant(credentialDigests.every((digest) => !forbidden.has(digest)),
    'lifecycle credential matches a forbidden production digest');
  invariant(sha256(credentials.turnstileCredential.secret) === applicationConfig.turnstile.secretSha256,
    'lifecycle Turnstile credential does not match its reviewed identity');
  return Object.freeze({
    args, manifestBinding, manifest, configBinding, config,
    target, infrastructureBinding, infrastructure, applicationConfigBinding, applicationConfig,
    executionConfigBinding, executionConfig, imageBinding, imageManifest,
    definitionsManifestBinding, definitionsManifest, definitionsArtifact,
    credentials: Object.freeze(credentials), policyBinding, credentialPolicy,
  });
}

async function runLifecycleWithDriver(phase, context, driver) {
  invariant(['provision', 'recover', 'finalize'].includes(phase), 'lifecycle driver phase is invalid');
  if (!driver) throw new BlockedExternalInputError('reviewed lifecycle driver is unavailable');
  if (phase === 'provision') {
    invariant(typeof driver.provision === 'function', 'lifecycle provision driver is unavailable');
    const provisioned = await driver.provision(context);
    invariant(provisioned?.status === 'PASS', 'lifecycle provisioning did not PASS');
    return { status: 'PASS', mutationPerformed: true, counts: provisioned.counts };
  }
  invariant(typeof driver.cleanup === 'function', 'lifecycle cleanup driver is unavailable');
  const beforeInventorySha256 = context.inventorySha256 || await driver.inventory?.(context);
  invariant(/^[0-9a-f]{64}$/.test(beforeInventorySha256), 'lifecycle baseline inventory digest is invalid');
  const cleaned = await driver.cleanup(context);
  const afterInventorySha256 = cleaned.inventorySha256 || await driver.inventory?.(context);
  invariant(beforeInventorySha256 === afterInventorySha256, 'lifecycle cleanup did not restore the baseline inventory');
  invariant(hasExactKeys(cleaned.counts, CLEANUP_COUNT_KEYS)
    && CLEANUP_COUNT_KEYS.every((key) => cleaned.counts[key] === 0), 'lifecycle cleanup counts are not zero');
  return { status: 'PASS', mutationPerformed: true, beforeInventorySha256, afterInventorySha256, counts: cleaned.counts };
}

function journalContext(context) {
  return {
    runId: context.args.runId, sourceSha: context.args.sourceSha,
    rehearsalManifestSha256: context.args.rehearsalManifestSha256,
    targetSha256: context.args.targetSha256,
  };
}

function readJournal(context) {
  return readTransactionJournal(context.args.journal, journalContext(context));
}

function ownedEntry(context, kind, identity) {
  return Object.freeze({
    kind, identity,
    ownershipSha256: sha256(canonicalBytes({
      runId: context.args.runId, targetSha256: context.args.targetSha256, kind, identity,
    })),
  });
}

function registerOwned(context, collection, kind, identity) {
  const entry = ownedEntry(context, kind, identity);
  appendResource(readJournal(context), collection, entry);
  return Object.freeze({ collection, entry });
}

function unregisterOwned(context, handle) {
  removeResource(readJournal(context), handle.collection, handle.entry);
}

function dockerCall(context, run, args, options = {}) {
  return run(context.manifest.runtime.tools.docker.path, [
    '--context', context.manifest.runtime.isolation.dockerContext, ...args,
  ], options);
}

function inventoryDigest(context, run = runBoundCommand) {
  const readback = [
    ['container', 'ls', '--all', '--no-trunc', '--format', '{{.ID}}|{{.Names}}|{{.Image}}|{{.Labels}}'],
    ['volume', 'ls', '--format', '{{.Name}}|{{.Driver}}|{{.Labels}}'],
    ['network', 'ls', '--no-trunc', '--format', '{{.ID}}|{{.Name}}|{{.Driver}}|{{.Labels}}'],
  ].map((args) => dockerCall(context, run, args).stdout
    .split('\n').filter(Boolean).sort());
  return sha256(canonicalBytes(readback));
}

function persistentInventoryDigest(context, run = runBoundCommand) {
  const vmIdentitySha256 = deriveColimaVmIdentitySha256(context, run);
  invariant(vmIdentitySha256 === context.manifest.runtime.isolation.vmIdentitySha256,
    'live Colima VM identity changed from the bound rehearsal identity');
  return sha256(canonicalBytes({
    schemaVersion: 1,
    persistentBaseline: context.executionConfig.persistentBaseline,
    vmIdentitySha256,
    dockerInventorySha256: inventoryDigest(context, run),
  }));
}

function compositionResource(step) {
  const kind = step.operation.startsWith('container-') ? 'container'
    : step.operation.startsWith('volume-') ? 'volume' : 'network';
  const identity = kind === 'container'
    ? step.args[step.args.indexOf('--name') + 1]
    : step.args.at(-1);
  invariant(typeof identity === 'string' && identity.length > 0,
    'composition resource identity is missing');
  return Object.freeze({ kind, identity });
}

function assertDockerResourceAbsent(context, run, resource) {
  const result = dockerCall(context, run, [resource.kind, 'inspect', resource.identity], {
    allowedStatuses: [0, 1],
  });
  invariant(result.status === 1, `refusing to overwrite preexisting ${resource.kind} ${resource.identity}`);
}

function assertDockerResourceOwned(context, run, resource) {
  const format = resource.kind === 'container'
    ? '{{index .Config.Labels "com.neryth.staging.run"}}|{{index .Config.Labels "com.neryth.staging.project"}}'
    : '{{index .Labels "com.neryth.staging.run"}}|{{index .Labels "com.neryth.staging.project"}}';
  const value = dockerCall(context, run, [resource.kind, 'inspect', '--format', format, resource.identity])
    .stdout.trim();
  invariant(value === `${context.args.runId}|${context.target.composeProject}`,
    `${resource.kind} ownership readback changed`);
}

function injectPrivateBytes(context, run, containerName, target, bytes, owner = '0:0') {
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 1024 * 1024,
    'runtime injection bytes are invalid');
  invariant(/^(?:0|1000|10001):(?:0|1000|10001)$/.test(owner),
    'runtime injection owner is not reviewed');
  const script = 'umask 077; target="$1"; owner="$2"; test ! -e "$target"; cat > "$target"; chmod 0600 "$target"; chown "$owner" "$target"; test "$(stat -c %u:%g "$target")" = "$owner"; sha256sum "$target"';
  const result = dockerCall(context, run, [
    'container', 'exec', '--interactive', '--user', '0:0', containerName, '/bin/sh', '-ceu', script,
    'neryth-inject', target, owner,
  ], { input: bytes });
  invariant(result.stdout.trim().split(/\s+/)[0] === sha256(bytes),
    `runtime injection readback changed for ${path.basename(target)}`);
  const readback = dockerCall(context, run, [
    'container', 'exec', '--user', owner, containerName, 'sha256sum', target,
  ]).stdout.trim().split(/\s+/)[0];
  invariant(readback === sha256(bytes),
    `runtime injection service-user readback changed for ${path.basename(target)}`);
}

function sqlLiteral(bytes) {
  const value = bytes.toString('utf8');
  invariant(Buffer.from(value).equals(bytes)
    && !value.includes('\0') && !value.includes('\r') && !value.includes('\n'),
    'database credential is not a single UTF-8 scalar');
  return value.replaceAll("'", "''");
}

function envValue(bytes) {
  const value = Buffer.isBuffer(bytes) ? bytes.toString('ascii') : String(bytes);
  invariant(/^[\x21-\x26\x28-\x7e]+$/.test(value), 'runtime environment value is invalid');
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function runtimeFiles(context, correlationCurrent = context.credentials.rotationCurrentCredential.secret,
  correlationPrevious = null) {
  const c = context.credentials;
  const app = context.applicationConfig;
  const mounts = context.executionConfig.runtimeMounts;
  const database = app.database;
  const provider = context.target.externalProviders;
  const publicKey = readBoundFile(
    context.executionConfig.gateCapabilities.providerOutage.sendgridWebhookPublicKey.path,
    { label: 'SendGrid public key runtime artifact', maxBytes: 64 * 1024, mode: 0o600 },
  ).bytes.toString('ascii').trim();
  const pgpass = (username, secret) => Buffer.from(`*:*:*:${username}:${secret.toString('utf8')}\n`);
  const postgresInit = Buffer.from(`CREATE ROLE ${database.appUsername} LOGIN PASSWORD '${sqlLiteral(c.databaseAppCredential.secret)}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;\nCREATE ROLE ${database.migrationUsername} LOGIN PASSWORD '${sqlLiteral(c.migrationOwnerCredential.secret)}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;\nCREATE ROLE ${database.providerUsername} LOGIN PASSWORD '${sqlLiteral(c.providerDatabaseAppCredential.secret)}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;\nALTER SCHEMA public OWNER TO ${database.migrationUsername};\nGRANT ${database.migrationUsername} TO ${database.ownerUsername};\nGRANT USAGE ON SCHEMA public TO ${database.appUsername}, ${database.providerUsername};\nREVOKE CREATE ON SCHEMA public FROM PUBLIC, ${database.appUsername}, ${database.providerUsername};\nALTER DEFAULT PRIVILEGES FOR ROLE ${database.migrationUsername} IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${database.appUsername};\nALTER DEFAULT PRIVILEGES FOR ROLE ${database.migrationUsername} IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${database.appUsername};\n`);
  const values = {
    NODE_ENV: 'production', CUTOVER_WRITE_MODE: 'enabled', CUTOVER_CONTROL_PLANE_COMMISSIONING: 'false', PORT: '3001',
    DATABASE_URL: `postgresql://${database.appUsername}:${encodeURIComponent(c.databaseAppCredential.secret.toString('utf8'))}@postgres:5432/${database.databaseName}?schema=public`,
    DIRECT_URL: `postgresql://${database.appUsername}:${encodeURIComponent(c.databaseAppCredential.secret.toString('utf8'))}@postgres:5432/${database.databaseName}?schema=public`,
    JWT_SECRET: c.deploymentCredential.secret,
    ADMIN_JWT_SECRET: c.adminJwtCredential.secret,
    ADMIN_SESSION_HMAC_SECRET: c.adminSessionHmacCredential.secret,
    SIGNED_URL_SECRET: c.signedUrlCredential.secret,
    APP_DOMAIN: context.target.cloudflareParentZone,
    APP_URL: `https://${context.target.hostname}`,
    FRONTEND_URL: `https://${context.target.hostname}`,
    ALLOWED_ORIGINS: `https://${context.target.hostname}`,
    COOKIE_DOMAIN: context.target.hostname,
    TURNSTILE_SECRET_KEY: c.turnstileCredential.secret,
    TURNSTILE_EXPECTED_HOSTNAME: app.turnstile.expectedHostname,
    TURNSTILE_EXPECTED_HOSTNAMES: app.turnstile.expectedHostname,
    TURNSTILE_EXPECTED_ACTION: app.turnstile.expectedAction,
    REDIS_HOST: 'redis', REDIS_PORT: '6379', REDIS_PASSWORD: c.redisAclCredential.secret,
    REDIS_URL: `redis://${app.redis.username}:${encodeURIComponent(c.redisAclCredential.secret.toString('utf8'))}@redis:6379/${app.redis.database}`,
    AI_PROVIDER: 'openai', OPENAI_API_KEY: c.openaiProjectServiceAccountCredential.secret,
    OPENAI_CHAT_MODEL: provider.ai.chatModel, OPENAI_EMBEDDING_MODEL: provider.ai.embeddingModel,
    SMTP_HOST: provider.mail.provider === 'sendgrid' ? 'smtp.sendgrid.net' : '', SMTP_PORT: '587', SMTP_SECURE: 'false', SMTP_USER: 'apikey', SMTP_PASS: c.defaultSmtpCredential.secret,
    EMAIL_FROM: provider.mail.senderAddress, EMAIL_DELIVERY_CORRELATION_SECRET: correlationCurrent,
    EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS: correlationPrevious || '',
    SENDGRID_EVENT_WEBHOOK_ENABLED: 'true', SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_CURRENT: publicKey,
    SENDGRID_INVITATION_SMTP_ENABLED: 'true', SENDGRID_INVITATION_SMTP_HOST: 'smtp.sendgrid.net',
    SENDGRID_INVITATION_SMTP_PORT: '587', SENDGRID_INVITATION_SMTP_USER: 'apikey',
    SENDGRID_INVITATION_SMTP_API_KEY: c.sendgridInvitationSmtpCredential.secret,
    SENDGRID_INVITATION_FROM_EMAIL: provider.mail.senderAddress,
    STORAGE_PROVIDER: 's3', S3_ACCESS_KEY_ID: provider.storage.accessKeyId,
    S3_SECRET_ACCESS_KEY: c.r2SecretAccessKeyCredential.secret, S3_BUCKET: provider.storage.bucket,
    S3_ENDPOINT: `https://${provider.storage.accountId}.r2.cloudflarestorage.com`, S3_REGION: provider.storage.region,
    B2_BUCKET: `${provider.storage.bucket}-backup`, UPLOAD_DIR: mounts.uploadsTarget,
    CLAMAV_HOST: 'faultProxy', CLAMAV_PORT: '3310', RUN_BULLMQ_WORKERS: 'false',
    NERYTH_RELEASE_SHA: context.args.sourceSha, LOG_TO_FILE: 'false',
    SENTRY_DSN: context.executionConfig.gateCapabilities.sentry.runtimeDsn,
  };
  const backendEnvironment = Buffer.from(`${Object.entries(values)
    .map(([key, value]) => `${key}=${value === '' ? "''" : envValue(value)}`).join('\n')}\n`);
  const redisConfig = Buffer.from(`bind 0.0.0.0\nprotected-mode yes\nuser default off\nuser ${app.redis.username} on >${c.redisAclCredential.secret.toString('ascii')} ~* &* +@all\n`);
  const frontendConfig = Buffer.from(`:80 {\n  handle /api/* { reverse_proxy api:3001 }\n  root * /usr/share/caddy\n  try_files {path} /index.html\n  file_server\n}\n`);
  return Object.freeze({
    [mounts.postgresBootstrapPasswordTarget]: c.databaseOwnerCredential.secret,
    [mounts.postgresInitTarget]: postgresInit,
    [mounts.postgresPasswordTarget]: pgpass(database.ownerUsername, c.databaseOwnerCredential.secret),
    [mounts.databaseAppPasswordTarget]: pgpass(database.appUsername, c.databaseAppCredential.secret),
    [mounts.migrationPasswordTarget]: pgpass(database.migrationUsername, c.migrationOwnerCredential.secret),
    [mounts.providerDatabasePasswordTarget]: pgpass(database.providerUsername, c.providerDatabaseAppCredential.secret),
    [mounts.redisConfigTarget]: redisConfig,
    [mounts.backendEnvironmentTarget]: backendEnvironment,
    [mounts.frontendConfigTarget]: frontendConfig,
    [mounts.faultProxyConfigTarget]: readBoundFile(context.executionConfig.faultProxy.config.path, {
      label: 'fault-proxy runtime config', maxBytes: 256 * 1024, mode: 0o600,
    }).bytes,
  });
}

function deriveScannerWriterPasswordHash(context, run = runBoundCommand) {
  const secret = context.credentials.scannerWriterCredential.secret;
  invariant(Buffer.isBuffer(secret) && secret.length >= 32 && secret.length <= 128
    && /^[A-Za-z0-9]+$/.test(secret.toString('ascii')),
  'scanner writer credential is invalid');
  const script = 'const c=[];process.stdin.on("data",b=>c.push(b));process.stdin.on("end",async()=>{const b=require("bcryptjs");const p=Buffer.concat(c).toString("ascii");if(!/^[A-Za-z0-9]{32,128}$/.test(p))process.exit(2);const h=await b.hash(p,12);if(!await b.compare(p,h))process.exit(3);process.stdout.write(h+"\\n")}).on("error",()=>process.exit(1));';
  const output = dockerCall(context, run, [
    'container', 'exec', '--interactive', '--user', '1000:1000',
    `${context.target.composeProject}-api`, 'node', '-e', script,
  ], { input: secret }).stdout;
  invariant(/^\$2[aby]\$12\$[./A-Za-z0-9]{53}\n$/.test(output)
    && !output.includes(secret.toString('ascii')),
  'scanner writer bcrypt derivation readback is invalid or leaked secret material');
  return output.slice(0, -1);
}

function fixtureSql(context, scannerWriterPasswordHash) {
  const f = context.applicationConfig.fixtures;
  const a = context.applicationConfig.authorization;
  const marker = context.args.runId.replaceAll("'", "''");
  invariant(/^\$2[aby]\$12\$[./A-Za-z0-9]{53}$/.test(scannerWriterPasswordHash),
    'scanner writer fixture requires an exact cost-12 bcrypt hash');
  const scannerUserId = deterministicFixtureId(context.args.runId, 'scanner-writer');
  const scannerAssignmentId = deterministicFixtureId(context.args.runId, 'scanner-writer-facility');
  const scannerUsername = context.applicationConfig.scanner.writerUsername;
  const statements = [
    'BEGIN;',
    `DO $$ BEGIN IF EXISTS (SELECT 1 FROM companies WHERE id='${f.companyId}') THEN RAISE EXCEPTION 'fixture collision'; END IF; END $$;`,
    `INSERT INTO companies (id,name,subdomain,"createdAt","updatedAt") VALUES ('${f.companyId}','Neryth Staging ${marker}','neryth-staging-${sha256(Buffer.from(context.args.runId)).slice(0, 12)}',TIMESTAMPTZ '${a.createdAt}',TIMESTAMPTZ '${a.updatedAt}');`,
    `INSERT INTO facilities (id,name,sector,"companyId","createdAt","updatedAt") VALUES ('${f.facilityId}','Staging Facility','MARITIME','${f.companyId}',TIMESTAMPTZ '${a.createdAt}',TIMESTAMPTZ '${a.updatedAt}');`,
    `INSERT INTO users (id,email,"passwordHash",name,role,status,"isActive","securityVersion","emailVerified","onboardingCompleted","companyId","createdAt","updatedAt") VALUES ('${f.adminUserId}','${a.email}','${a.passwordHash}','Staging Gate Admin','ADMIN','APPROVED',true,1,true,true,'${f.companyId}',TIMESTAMPTZ '${a.createdAt}',TIMESTAMPTZ '${a.updatedAt}');`,
    `INSERT INTO users (id,email,username,"passwordHash",name,role,status,"isActive","securityVersion","emailVerified","onboardingCompleted","companyId","createdAt","updatedAt") VALUES ('${scannerUserId}','${scannerUsername}@staging.invalid','${scannerUsername}','${scannerWriterPasswordHash}','Staging Scanner Writer','TECHNICIAN','APPROVED',true,1,true,true,'${f.companyId}',TIMESTAMPTZ '${a.createdAt}',TIMESTAMPTZ '${a.updatedAt}');`,
    `INSERT INTO facility_assignments (id,"userId","facilityId","companyId","createdAt") VALUES ('${scannerAssignmentId}','${scannerUserId}','${f.facilityId}','${f.companyId}',TIMESTAMPTZ '${a.createdAt}');`,
    `INSERT INTO systems (id,name,"facilityId","companyId","createdAt","updatedAt") VALUES ('${f.systemId}','Staging System','${f.facilityId}','${f.companyId}',TIMESTAMPTZ '${a.createdAt}',TIMESTAMPTZ '${a.updatedAt}');`,
    `INSERT INTO parts (id,name,"systemId","companyId","createdAt","updatedAt") VALUES ('${f.partId}','Staging Part','${f.systemId}','${f.companyId}',TIMESTAMPTZ '${a.createdAt}',TIMESTAMPTZ '${a.updatedAt}');`,
    `INSERT INTO work_orders (id,"workOrderNumber",title,"facilityId","systemId","partId","createdById","companyId","createdAt","updatedAt") VALUES ('${f.workOrderId}','STAGING-${sha256(Buffer.from(marker)).slice(0, 12)}','Staging Work Order','${f.facilityId}','${f.systemId}','${f.partId}','${f.adminUserId}','${f.companyId}',TIMESTAMPTZ '${a.createdAt}',TIMESTAMPTZ '${a.updatedAt}');`,
    `INSERT INTO maintenance_records (id,"performedDate","workDescription","partId","performedById","companyId","createdAt","updatedAt") VALUES ('${f.maintenanceRecordId}',TIMESTAMPTZ '${a.createdAt}','Staging maintenance','${f.partId}','${f.adminUserId}','${f.companyId}',TIMESTAMPTZ '${a.createdAt}',TIMESTAMPTZ '${a.updatedAt}');`,
    `INSERT INTO documents (id,"fileName","filePath","fileType","fileSize","facilityId","scanFacilityId","systemId","partId","uploadedById","companyId","workOrderId","createdAt") VALUES ('${f.testDocumentId}','neryth-staging-${marker}.txt','${context.executionConfig.runtimeMounts.uploadsTarget}/neryth-staging-${marker}.txt','text/plain',1,'${f.facilityId}','${f.facilityId}','${f.systemId}','${f.partId}','${f.adminUserId}','${f.companyId}','${f.workOrderId}',TIMESTAMPTZ '${a.createdAt}');`,
    'COMMIT;',
  ];
  return Buffer.from(`${statements.join('\n')}\n`);
}

function fixtureStorageKey(context) {
  return `${context.executionConfig.runtimeMounts.uploadsTarget}/neryth-staging-${context.args.runId}.txt`;
}

function parseAwsInstant(value) {
  invariant(/^\d{8}T\d{6}Z$/.test(value), 'baseline signed URL timestamp is invalid');
  const iso = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T${value.slice(9, 11)}:${value.slice(11, 13)}:${value.slice(13, 15)}.000Z`;
  const milliseconds = Date.parse(iso);
  invariant(Number.isSafeInteger(milliseconds) && new Date(milliseconds).toISOString() === iso,
    'baseline signed URL timestamp is not real');
  return milliseconds;
}

function issueBaselineSignedUrlReceipt(context, run) {
  const capability = context.executionConfig.gateCapabilities.providerOutage.signedUrlReceipt;
  invariant(!fs.existsSync(capability.path), 'baseline signed URL receipt path is occupied');
  registerOwned(context, 'localObjects', 'signed-url-receipt', capability.path);
  const documentId = context.applicationConfig.fixtures.testDocumentId;
  const route = capability.routeTemplate.replace('{documentId}', documentId);
  const issuerContainer = `${context.target.composeProject}-${context.executionConfig.gateCapabilities.failedDeploy.rollbackTransactionId}-probe`;
  const requestInput = canonicalBytes({
    url: `http://127.0.0.1:3001${route}`,
    token: context.credentials.workloadAuthorizationCredential.secret.toString('ascii'),
  });
  const script = 'const c=[];process.stdin.on("data",b=>c.push(b));process.stdin.on("end",async()=>{const i=JSON.parse(Buffer.concat(c));const r=await fetch(i.url,{headers:{authorization:`Bearer ${i.token}`},redirect:"manual"});const location=r.headers.get("location");process.stdout.write(JSON.stringify({status:r.status,location})+"\\n")}).on("error",()=>process.exit(1));';
  const response = dockerCall(context, run, [
    'container', 'exec', '--interactive', '--user', '1000:1000', issuerContainer,
    'node', '-e', script,
  ], { input: requestInput }).stdout;
  let value;
  try { value = JSON.parse(response); } catch { throw new GuardError('baseline signed URL issuance response is not JSON'); }
  invariant(Buffer.from(response).equals(canonicalBytes(value))
    && hasExactKeys(value, ['status', 'location']) && value.status === 302
    && typeof value.location === 'string',
  'baseline application did not issue an exact redirect Location');
  let signedUrl;
  try { signedUrl = new URL(value.location); } catch { throw new GuardError('baseline signed URL is invalid'); }
  const storage = context.target.externalProviders.storage;
  const expectedStorageKey = fixtureStorageKey(context);
  const expectedPath = `/${storage.bucket}/${expectedStorageKey}`;
  invariant(signedUrl.protocol === 'https:'
    && signedUrl.hostname === `${storage.accountId}.r2.cloudflarestorage.com`
    && decodeURIComponent(signedUrl.pathname) === expectedPath && signedUrl.search.length > 1
    && !signedUrl.username && !signedUrl.password && !signedUrl.hash,
  'baseline application signed URL does not use the exact staging R2 identity');
  const storageKey = expectedStorageKey;
  invariant(storageKey === fixtureStorageKey(context),
    'baseline application signed URL storage key differs from the seeded fixture');
  const issuedAtMs = parseAwsInstant(signedUrl.searchParams.get('X-Amz-Date') || '');
  const ttlSeconds = Number(signedUrl.searchParams.get('X-Amz-Expires'));
  invariant(Number.isSafeInteger(ttlSeconds) && ttlSeconds > 0
    && ttlSeconds <= capability.maxTtlSeconds,
  'baseline application signed URL TTL exceeds the exact drain bound');
  const issuedAt = new Date(issuedAtMs).toISOString();
  const expiresAt = new Date(issuedAtMs + (ttlSeconds * 1000)).toISOString();
  const locationSha256 = sha256(Buffer.from(value.location, 'utf8'));
  const receipt = {
    schemaVersion: 2, runId: context.args.runId,
    baselineSourceSha: context.imageManifest.baseline.sourceSha,
    baselineBackendImageDigest: context.imageManifest.baseline.images.backend,
    issuerContainer, route, fixtureDocumentId: documentId,
    storageKeySha256: sha256(Buffer.from(storageKey, 'utf8')),
    issuedAt, expiresAt,
    responseSha256: sha256(canonicalBytes({ status: 302, locationSha256 })),
    urls: [{ url: value.location, sha256: locationSha256 }],
  };
  writeExclusivePrivateFile(capability.path, canonicalBytes(receipt),
    'baseline signed URL issuance receipt');
}

function validateFaultProxyReadback(context, bytes) {
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 64 * 1024,
    'fault-proxy startup readback bytes are invalid');
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); } catch {
    throw new GuardError('fault-proxy startup readback is not JSON');
  }
  invariant(bytes.equals(canonicalBytes(value)) && hasExactKeys(value, [
    'schemaVersion', 'interface', 'adminPort', 'upstreamResolver', 'listenerCount', 'routes',
  ]) && value.schemaVersion === 1 && value.interface === 'neryth-fault-proxy-v1'
    && value.adminPort === 8474
    && canonicalBytes(value.upstreamResolver)
      .equals(canonicalBytes(context.executionConfig.faultProxy.upstreamResolver))
    && value.listenerCount === 3
    && Array.isArray(value.routes) && value.routes.length === 4,
  'fault-proxy startup readback schema is invalid');
  const expected = Object.values(context.executionConfig.faultProxy.routes);
  for (const [index, route] of value.routes.entries()) {
    invariant(hasExactKeys(route, [
      'route', 'protocol', 'listenPort', 'upstreamHost', 'upstreamPort', 'sni', 'state', 'activeCount',
    ]) && canonicalBytes({
      route: route.route, protocol: route.protocol, listenPort: route.listenPort,
      upstreamHost: route.upstreamHost, upstreamPort: route.upstreamPort, sni: route.sni,
    }).equals(canonicalBytes(expected[index])) && route.state === 'clear' && route.activeCount === 0,
    'fault-proxy route startup readback changed');
  }
  invariant(value.routes.filter((route) => route.listenPort === 443).length === 2
    && new Set(value.routes.filter((route) => route.listenPort === 443)
      .map((route) => route.sni)).size === 2,
  'fault-proxy HTTPS routes are not one exact SNI-multiplex listener');
  return value;
}

function validateFaultProxyProbes(context, bytes) {
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 64 * 1024,
    'fault-proxy route probe bytes are invalid');
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); } catch {
    throw new GuardError('fault-proxy route probe is not JSON');
  }
  invariant(bytes.equals(canonicalBytes(value))
    && hasExactKeys(value, ['schemaVersion', 'results']) && value.schemaVersion === 1
    && Array.isArray(value.results) && value.results.length === 4,
  'fault-proxy route probe schema is invalid');
  const expectedRoutes = Object.values(context.executionConfig.faultProxy.routes).map(({ route }) => route);
  invariant(value.results.every((result, index) => hasExactKeys(result, ['route', 'reachable'])
    && result.route === expectedRoutes[index] && result.reachable === true),
  'fault-proxy route probe did not prove all four clear upstreams');
}

function postgresExec(context, run, sql, username = context.applicationConfig.database.ownerUsername,
  passwordTarget = context.executionConfig.runtimeMounts.postgresPasswordTarget) {
  return dockerCall(context, run, [
    'container', 'exec', '--interactive', '--env', `PGPASSFILE=${passwordTarget}`,
    `${context.target.composeProject}-postgres`, 'psql', '-X', '--no-psqlrc',
    '--set', 'ON_ERROR_STOP=1', '--tuples-only', '--no-align', '--username', username,
    '--dbname', context.applicationConfig.database.databaseName,
  ], { input: sql });
}

function migrationEnvironment(context) {
  const database = context.applicationConfig.database;
  const password = context.credentials.migrationOwnerCredential.secret.toString('utf8');
  const url = `postgresql://${database.migrationUsername}:${encodeURIComponent(password)}@postgres:5432/${database.databaseName}?schema=public`;
  return Buffer.from([
    'NODE_ENV=production',
    `DATABASE_URL=${envValue(url)}`,
    `DIRECT_URL=${envValue(url)}`,
    '',
  ].join('\n'));
}

function executeMigrationContainer(context, run) {
  const project = context.target.composeProject;
  const name = `${project}-migration`;
  const mounts = context.executionConfig.runtimeMounts;
  const resource = Object.freeze({ kind: 'container', identity: name });
  assertDockerResourceAbsent(context, run, resource);
  const handle = registerOwned(context, 'localObjects', resource.kind, resource.identity);
  dockerCall(context, run, [
    'container', 'create', '--name', name,
    '--label', `com.neryth.staging.run=${context.args.runId}`,
    '--label', `com.neryth.staging.project=${project}`,
    '--label', `com.neryth.source-sha=${context.args.sourceSha}`,
    '--network', context.infrastructure.ownership.networkName,
    '--mount', `type=tmpfs,dst=${mounts.secretsTmpfs},tmpfs-mode=0700`,
    '--entrypoint', '/bin/sh', context.imageManifest.images.backend, '-ceu',
    `while [ ! -s ${mounts.backendEnvironmentTarget} ]; do sleep 0.1; done; set -a; . ${mounts.backendEnvironmentTarget}; set +a; exec ./node_modules/.bin/prisma migrate deploy`,
  ]);
  assertDockerResourceOwned(context, run, resource);
  dockerCall(context, run, ['container', 'start', name]);
  injectPrivateBytes(context, run, name, mounts.backendEnvironmentTarget, migrationEnvironment(context));
  const exitStatus = dockerCall(context, run, ['container', 'wait', name]).stdout.trim();
  invariant(exitStatus === '0', 'candidate migration container did not exit successfully');
  const readback = dockerCall(context, run, [
    'container', 'inspect', '--format',
    '{{.State.ExitCode}}|{{.Image}}|{{index .Config.Labels "com.neryth.source-sha"}}', name,
  ]).stdout.trim();
  invariant(readback === `0|${context.imageManifest.images.backend}|${context.args.sourceSha}`,
    'candidate migration container image/source/exit readback changed');
  dockerCall(context, run, ['container', 'rm', name]);
  const absent = dockerCall(context, run, ['container', 'inspect', name], { allowedStatuses: [0, 1] });
  invariant(absent.status === 1, 'candidate migration container remained after cleanup');
  unregisterOwned(context, handle);
}

function executeClamavDefinitionsLoader(context, run) {
  const project = context.target.composeProject;
  const name = `${project}-clamav-definitions-loader`;
  const resource = Object.freeze({ kind: 'container', identity: name });
  const expectedFiles = 'bytecode.cvd\ndaily.cld\nfreshclam.dat\nmain.cvd';
  const expectedListSha256 = sha256(Buffer.from(`${expectedFiles}\n`));
  assertDockerResourceAbsent(context, run, resource);
  const handle = registerOwned(context, 'localObjects', resource.kind, resource.identity);
  dockerCall(context, run, [
    'container', 'create', '--name', name,
    '--label', `com.neryth.staging.run=${context.args.runId}`,
    '--label', `com.neryth.staging.project=${project}`,
    '--label', `com.neryth.source-sha=${context.args.sourceSha}`,
    '--network', 'none', '--user', '1000:1000', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--pids-limit', '64',
    '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777',
    '--mount', `type=bind,src=${context.definitionsArtifact.path},dst=/input/definitions.tar,readonly`,
    '--mount', `type=volume,src=${context.infrastructure.ownership.volumes.clamav},dst=/var/lib/clamav`,
    '--entrypoint', '/bin/sh', context.imageManifest.images.clamav, '-ceu',
    'artifact="$1"; expected_sha="$2"; expected_list="$3"; expected_list_sha="$4"; test "$(sha256sum "$artifact" | cut -d" " -f1)" = "$expected_sha"; test "$(tar -tf "$artifact" | sha256sum | cut -d" " -f1)" = "$expected_list_sha"; tar -xf "$artifact" -C /var/lib/clamav; test "$(ls -1 /var/lib/clamav)" = "$expected_list"; find /var/lib/clamav -maxdepth 1 -type f -exec chmod 0444 {} +; printf "artifact=%s\\nfiles=%s\\n" "$expected_sha" "$expected_list_sha"',
    'neryth-clamav-definitions', '/input/definitions.tar', context.definitionsArtifact.sha256,
    expectedFiles, expectedListSha256,
  ]);
  assertDockerResourceOwned(context, run, resource);
  dockerCall(context, run, ['container', 'start', name]);
  const exitStatus = dockerCall(context, run, ['container', 'wait', name]).stdout.trim();
  invariant(exitStatus === '0', 'ClamAV definitions loader did not exit successfully');
  const logs = dockerCall(context, run, ['container', 'logs', name]).stdout;
  invariant(logs === `artifact=${context.definitionsArtifact.sha256}\nfiles=${expectedListSha256}\n`,
    'ClamAV definitions extraction readback changed');
  dockerCall(context, run, ['container', 'rm', name]);
  const absent = dockerCall(context, run, ['container', 'inspect', name], { allowedStatuses: [0, 1] });
  invariant(absent.status === 1, 'ClamAV definitions loader remained after cleanup');
  unregisterOwned(context, handle);
}

const PROVIDER_DATABASE_TABLES = Object.freeze([
  'document_embeddings', 'documents', 'email_delivery_events',
  'notification_outbox', 'rag_conversations', 'storage_deletion_outbox', 'users',
]);

function postgresAsRole(context, run, sql, username, passwordTarget, allowedStatuses = [0]) {
  return dockerCall(context, run, [
    'container', 'exec', '--interactive', '--env', `PGPASSFILE=${passwordTarget}`,
    `${context.target.composeProject}-postgres`, 'psql', '-X', '--no-psqlrc',
    '--set', 'ON_ERROR_STOP=1', '--tuples-only', '--no-align', '--username', username,
    '--dbname', context.applicationConfig.database.databaseName,
  ], { input: sql, allowedStatuses });
}

function applyAndVerifyDatabaseGrants(context, run) {
  const database = context.applicationConfig.database;
  const providerTables = PROVIDER_DATABASE_TABLES.join(', ');
  postgresExec(context, run, Buffer.from(
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${database.appUsername};\n`
    + `GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${database.appUsername};\n`
    + `GRANT SELECT, DELETE ON TABLE ${providerTables} TO ${database.providerUsername};\n`,
  ));
  const appMissing = postgresExec(context, run, Buffer.from(
    `SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND NOT (has_table_privilege('${database.appUsername}',format('%I.%I',table_schema,table_name),'SELECT') AND has_table_privilege('${database.appUsername}',format('%I.%I',table_schema,table_name),'INSERT') AND has_table_privilege('${database.appUsername}',format('%I.%I',table_schema,table_name),'UPDATE') AND has_table_privilege('${database.appUsername}',format('%I.%I',table_schema,table_name),'DELETE'));\n`,
  )).stdout.trim();
  invariant(appMissing === '0', 'application role is missing required table DML grants');
  const sequenceMissing = postgresExec(context, run, Buffer.from(
    `SELECT count(*) FROM information_schema.sequences WHERE sequence_schema='public' AND NOT (has_sequence_privilege('${database.appUsername}',format('%I.%I',sequence_schema,sequence_name),'USAGE') AND has_sequence_privilege('${database.appUsername}',format('%I.%I',sequence_schema,sequence_name),'SELECT') AND has_sequence_privilege('${database.appUsername}',format('%I.%I',sequence_schema,sequence_name),'UPDATE'));\n`,
  )).stdout.trim();
  invariant(sequenceMissing === '0', 'application role is missing required sequence grants');
  const providerGrants = postgresExec(context, run, Buffer.from(
    `SELECT COALESCE(string_agg(table_name||':'||privilege_type,',' ORDER BY table_name,privilege_type),'') FROM information_schema.role_table_grants WHERE table_schema='public' AND grantee='${database.providerUsername}';\n`,
  )).stdout.trim();
  const expectedProviderGrants = PROVIDER_DATABASE_TABLES
    .flatMap((table) => [`${table}:DELETE`, `${table}:SELECT`]).join(',');
  invariant(providerGrants === expectedProviderGrants,
    'provider database role grants exceed or miss the exact cleanup/readback allowlist');
  const roleFlags = postgresExec(context, run, Buffer.from(
    `SELECT concat_ws('|',rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls) FROM pg_roles WHERE rolname IN ('${database.appUsername}','${database.providerUsername}') ORDER BY rolname;\n`,
  )).stdout.trim().split('\n');
  invariant(roleFlags.length === 2 && roleFlags.every((value) => value === 'false|false|false|false|false'),
    'steady-state database roles have privileged role attributes');
  const denyAppDdl = postgresAsRole(context, run,
    Buffer.from('CREATE TABLE neryth_staging_forbidden_app_ddl(id integer);\n'),
    database.appUsername, context.executionConfig.runtimeMounts.databaseAppPasswordTarget, [0, 3]);
  invariant(denyAppDdl.status !== 0, 'application database role unexpectedly acquired schema DDL');
  invariant(/permission denied for schema public/i.test(denyAppDdl.stderr),
    'application DDL denial was not the exact schema-permission failure');
  const denyProviderDdl = postgresAsRole(context, run,
    Buffer.from('CREATE TABLE neryth_staging_forbidden_provider_ddl(id integer);\n'),
    database.providerUsername, context.executionConfig.runtimeMounts.providerDatabasePasswordTarget, [0, 3]);
  invariant(denyProviderDdl.status !== 0, 'provider database role unexpectedly acquired schema DDL');
  invariant(/permission denied for schema public/i.test(denyProviderDdl.stderr),
    'provider DDL denial was not the exact schema-permission failure');
  const denyCreateRole = postgresAsRole(context, run,
    Buffer.from('CREATE ROLE neryth_staging_forbidden_role;\n'),
    database.appUsername, context.executionConfig.runtimeMounts.databaseAppPasswordTarget, [0, 3]);
  invariant(denyCreateRole.status !== 0, 'application database role unexpectedly acquired CREATEROLE');
  invariant(/permission denied to create role/i.test(denyCreateRole.stderr),
    'CREATEROLE denial was not the exact role-permission failure');
}

function verifyClamavRuntime(context, run) {
  const container = `${context.target.composeProject}-faultProxy`;
  const script = String.raw`const net=require('node:net');const connect=(payload)=>new Promise((resolve,reject)=>{const chunks=[];const socket=net.connect({host:'clamav',port:3310},()=>socket.write(payload));socket.setTimeout(5000,()=>socket.destroy(new Error('timeout')));socket.on('data',b=>chunks.push(b));socket.on('end',()=>resolve(Buffer.concat(chunks).toString('utf8').replace(/\0/g,'')));socket.on('error',reject)});const stream=(bytes)=>{const header=Buffer.alloc(4);header.writeUInt32BE(bytes.length);return Buffer.concat([Buffer.from('zINSTREAM\0'),header,bytes,Buffer.alloc(4)])};const retry=async(payload)=>{let last;for(let i=0;i<60;i++){try{const value=await connect(payload);if(value)return value}catch(e){last=e}await new Promise(r=>setTimeout(r,1000))}throw last||new Error('empty scan')};(async()=>{const safe=await retry(stream(Buffer.from('neryth-staging-safe-probe')));const version=await connect(Buffer.from('zVERSION\0'));const eicar=Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');const infected=await connect(stream(eicar));process.stdout.write(JSON.stringify({version:version.trim(),safeOk:/OK/.test(safe),eicarFound:/FOUND/.test(infected)})+'\n')})().catch(()=>process.exit(1));`;
  const output = dockerCall(context, run, [
    'container', 'exec', '--user', '10001:10001', container, 'node', '-e', script,
  ]).stdout;
  let value;
  try { value = JSON.parse(output); } catch { throw new GuardError('ClamAV runtime probe is not JSON'); }
  invariant(Buffer.from(output).equals(canonicalBytes(value))
    && hasExactKeys(value, ['version', 'safeOk', 'eicarFound'])
    && /^ClamAV 1\.4\.5\//.test(value.version)
    && value.safeOk === true && value.eicarFound === true,
  'ClamAV runtime did not prove exact version, safe scan and EICAR detection');
}

async function verifyRuntimeSentryIdentity(context, apiRequest = boundedRequest) {
  const api = buildProviderApiPlan(
    context.target, context.executionConfig.gateCapabilities.cloudflareWaf.zoneId,
  );
  const authorization = `Bearer ${context.credentials.sentryApiCredential.secret.toString('ascii')}`;
  const response = await apiRequest(api.sentry.projectKeys, { headers: { authorization } });
  const keys = responseJson(response, [200], 'lifecycle Sentry project keys');
  const publicKey = context.credentials.sentryIngestCredential.secret.toString('ascii');
  const matches = Array.isArray(keys) ? keys.filter((entry) => entry?.public === publicKey) : [];
  invariant(matches.length === 1 && matches[0]?.dsn?.public === context.executionConfig.gateCapabilities.sentry.runtimeDsn,
    'lifecycle Sentry runtime DSN is not the exact management-API project key readback');
}

function verifyWorkerReadiness(context, run) {
  const worker = `${context.target.composeProject}-worker`;
  dockerCall(context, run, ['container', 'exec', '--user', '1000:1000', worker, 'node', '-e',
    'const fs=require("node:fs");const p="/tmp/neryth-worker-ready";const s=fs.lstatSync(p);const v=Number(fs.readFileSync(p,"utf8"));const age=Date.now()-v;const cmd=fs.readFileSync("/proc/1/cmdline","utf8");process.exit(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&(s.mode&0o777)===0o600&&Number.isSafeInteger(v)&&age>=0&&age<=120000&&cmd.includes("dist/workers/index.js")?0:1)']);
}

function createProductionLifecycleDriver(context, dependencies = {}) {
  const run = dependencies.runCommand || runBoundCommand;
  const plan = buildCompositionPlan(
    context.manifest, context.infrastructure, context.imageManifest,
    context.applicationConfig, context.executionConfig,
  );
  return {
    inventory: async () => {
      const baseline = readJournal(context).value.resources.localObjects
        .find((entry) => entry.kind === 'baseline-inventory');
      return baseline?.identity || persistentInventoryDigest(context, run);
    },
    provision: async () => {
      await verifyRuntimeSentryIdentity(context, dependencies.request || boundedRequest);
      const baseline = persistentInventoryDigest(context, run);
      registerOwned(context, 'localObjects', 'baseline-inventory', baseline);
      for (const step of plan) {
        const resource = compositionResource(step);
        assertDockerResourceAbsent(context, run, resource);
        registerOwned(context, 'localObjects', resource.kind, resource.identity);
        dockerCall(context, run, step.args.slice(2));
        assertDockerResourceOwned(context, run, resource);
      }
      const files = runtimeFiles(context);
      const project = context.target.composeProject;
      const start = (role) => dockerCall(context, run, ['container', 'start', `${project}-${role}`]);
      start('postgres');
      for (const target of [
        context.executionConfig.runtimeMounts.postgresBootstrapPasswordTarget,
        context.executionConfig.runtimeMounts.postgresInitTarget,
        context.executionConfig.runtimeMounts.postgresPasswordTarget,
        context.executionConfig.runtimeMounts.databaseAppPasswordTarget,
        context.executionConfig.runtimeMounts.migrationPasswordTarget,
        context.executionConfig.runtimeMounts.providerDatabasePasswordTarget,
      ]) injectPrivateBytes(context, run, `${project}-postgres`, target, files[target]);
      dockerCall(context, run, ['container', 'exec', `${project}-postgres`, 'pg_isready',
        '--username', context.applicationConfig.database.ownerUsername,
        '--dbname', context.applicationConfig.database.databaseName]);
      const roleCount = postgresExec(context, run, Buffer.from(`SELECT count(*) FROM pg_roles WHERE rolname IN ('${context.applicationConfig.database.appUsername}','${context.applicationConfig.database.migrationUsername}','${context.applicationConfig.database.providerUsername}');\n`)).stdout.trim();
      invariant(roleCount === '3', 'Postgres role bootstrap did not create the exact three steady-state roles');
      executeMigrationContainer(context, run);
      applyAndVerifyDatabaseGrants(context, run);
      executeClamavDefinitionsLoader(context, run);
      start('redis');
      injectPrivateBytes(context, run, `${project}-redis`, context.executionConfig.runtimeMounts.redisConfigTarget,
        files[context.executionConfig.runtimeMounts.redisConfigTarget]);
      start('clamav'); start('faultProxy');
      injectPrivateBytes(context, run, `${project}-faultProxy`,
        context.executionConfig.runtimeMounts.faultProxyConfigTarget,
        files[context.executionConfig.runtimeMounts.faultProxyConfigTarget], '10001:10001');
      verifyClamavRuntime(context, run);
      const routeReadback = dockerCall(context, run, ['container', 'exec', `${project}-faultProxy`,
        '/neryth-faultctl', 'status', '--json']).stdout;
      validateFaultProxyReadback(context, Buffer.from(routeReadback));
      const routeProbes = dockerCall(context, run, ['container', 'exec', `${project}-faultProxy`,
        '/neryth-faultctl', 'probe', '--all', '--json']).stdout;
      validateFaultProxyProbes(context, Buffer.from(routeProbes));
      for (const role of ['api', 'worker', 'frontend']) {
        start(role);
        const target = role === 'frontend'
          ? context.executionConfig.runtimeMounts.frontendConfigTarget
          : context.executionConfig.runtimeMounts.backendEnvironmentTarget;
        injectPrivateBytes(context, run, `${project}-${role}`, target, files[target],
          role === 'frontend' ? '0:0' : '1000:1000');
      }
      const rollbackRole = `${context.executionConfig.gateCapabilities.failedDeploy.rollbackTransactionId}-probe`;
      start(rollbackRole);
      injectPrivateBytes(context, run, `${project}-${rollbackRole}`,
        context.executionConfig.runtimeMounts.backendEnvironmentTarget,
        files[context.executionConfig.runtimeMounts.backendEnvironmentTarget], '1000:1000');
      for (const phase of ['overlap', 'replacement']) {
        const rotation = `${project}-rotation-${phase}`;
        start(`rotation-${phase}`);
        const rotationFiles = phase === 'overlap'
          ? runtimeFiles(context, context.credentials.rotationReplacementCredential.secret,
            context.credentials.rotationCurrentCredential.secret)
          : runtimeFiles(context, context.credentials.rotationReplacementCredential.secret, null);
        injectPrivateBytes(context, run, rotation,
          context.executionConfig.runtimeMounts.backendEnvironmentTarget,
          rotationFiles[context.executionConfig.runtimeMounts.backendEnvironmentTarget], '1000:1000');
        dockerCall(context, run, ['container', 'stop', '--time', '15', rotation]);
      }
      const fixtureHandle = registerOwned(context, 'productFixtures', 'baseline-fixture-set', context.args.runId);
      const scannerWriterPasswordHash = deriveScannerWriterPasswordHash(context, run);
      postgresExec(context, run, fixtureSql(context, scannerWriterPasswordHash));
      const count = postgresExec(context, run, Buffer.from(`SELECT count(*) FROM companies WHERE id='${context.applicationConfig.fixtures.companyId}';\n`)).stdout.trim();
      invariant(count === '1', 'baseline fixture transaction readback failed');
      void fixtureHandle;
      issueBaselineSignedUrlReceipt(context, run);
      for (const role of ['api', 'frontend']) {
        const port = role === 'api' ? 3001 : 80;
        dockerCall(context, run, ['container', 'exec', `${project}-${role}`, role === 'api' ? 'node' : 'wget',
          ...(role === 'api' ? ['-e', 'fetch("http://127.0.0.1:3001/api/health/live").then(r=>process.exit(r.status===200?0:1)).catch(()=>process.exit(1))']
            : ['--quiet', '--tries=1', '--spider', `http://127.0.0.1:${port}/`])]);
      }
      verifyWorkerReadiness(context, run);
      transitionJournal(readJournal(context), 'provisioned');
      const current = readJournal(context).value.resources;
      return { status: 'PASS', counts: {
        ...ZERO_COUNTS,
        localObjectCount: current.localObjects.length,
        productFixtureCount: current.productFixtures.length,
      } };
    },
    cleanup: async () => cleanupOwnedResources(context, run),
  };
}

function responseJson(response, statuses, label) {
  invariant(response && statuses.includes(response.status) && Buffer.isBuffer(response.bytes),
    `${label} returned HTTP ${response?.status ?? 'none'}`);
  try { return JSON.parse(response.bytes.toString('utf8')); } catch {
    throw new GuardError(`${label} returned invalid JSON`);
  }
}

async function recoverRemoteResource(context, run, entry, apiRequest = boundedRequest, timing = {}) {
  if (entry.kind === 'provider-fault-route') {
    const response = dockerCall(context, run, ['container', 'exec', `${context.target.composeProject}-faultProxy`,
      '/neryth-faultctl', 'clear', entry.identity]);
    const readback = JSON.parse(response.stdout);
    invariant(canonicalBytes(readback).equals(Buffer.from(response.stdout))
      && hasExactKeys(readback, ['schemaVersion', 'route', 'action', 'state'])
      && readback.schemaVersion === 1 && readback.route === entry.identity
      && readback.action === 'clear' && readback.state === 'clear',
    'provider fault recovery readback changed');
    return;
  }
  const api = buildProviderApiPlan(
    context.target, context.executionConfig.gateCapabilities.cloudflareWaf.zoneId,
  );
  if (entry.kind === 'sentry-release') {
    const [organization, project, releaseVersion, marker, ...extra] = entry.identity.split('/');
    invariant(organization === context.target.sentryOrganization
      && project === context.target.sentryProject && extra.length === 0
      && marker === providerRunMarker(context.args.runId)
      && releaseVersion === sentryReleaseVersion(context),
      'Sentry release recovery identity is invalid');
    const url = `${api.sentry.releases}${encodeURIComponent(releaseVersion)}/`;
    const headers = { authorization: `Bearer ${context.credentials.sentryApiCredential.secret.toString('ascii')}` };
    const current = await apiRequest(url, { headers });
    if (current.status === 404) {
      await confirmSentryReleaseAbsent({
        initialResponse: current,
        request: apiRequest,
        url,
        headers,
        sleep: timing.sleep,
        monotonicNow: timing.monotonicNow,
      });
      return;
    }
    assertOwnedSentryRelease(current, context, 'Sentry release recovery readback');
    const deleted = await apiRequest(url, { method: 'DELETE', headers });
    invariant(deleted.status === 204, 'Sentry release recovery delete failed');
    const absent = await apiRequest(url, { headers });
    invariant(absent.status === 404, 'Sentry release remained after recovery');
    return;
  }
  if (entry.kind === 'sentry-event-issue') {
    const [organization, project, eventId, ...extra] = entry.identity.split('/');
    invariant(organization === context.target.sentryOrganization
      && project === context.target.sentryProject && extra.length === 0
      && /^[0-9a-f]{32}$/.test(eventId),
      'Sentry event recovery identity is invalid');
    const organizationUrl = new URL('../', api.sentry.releases).toString();
    const headers = { authorization: `Bearer ${context.credentials.sentryApiCredential.secret.toString('ascii')}` };
    let groupId = null;
    let absenceCount = 0;
    for (let attempt = 0; attempt < 12 && groupId === null && absenceCount < 3; attempt += 1) {
      const resolved = await apiRequest(`${organizationUrl}eventids/${eventId}/`, { headers });
      if (resolved.status === 404) absenceCount += 1;
      else {
        const body = responseJson(resolved, [200], 'Sentry event recovery resolution');
        invariant(body?.event?.eventID === eventId
          && body?.organizationSlug === context.target.sentryOrganization
          && body?.projectSlug === context.target.sentryProject
          && /^[1-9][0-9]{0,19}$/.test(String(body?.groupId)),
          'Sentry event recovery resolution identity changed');
        groupId = String(body.groupId);
      }
      if (groupId === null && absenceCount < 3) await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
    if (groupId !== null) {
      const issueUrl = `${organizationUrl}issues/${groupId}/`;
      const deleted = await apiRequest(issueUrl, { method: 'DELETE', headers });
      invariant([202, 404].includes(deleted.status), 'Sentry issue recovery delete failed');
      const absent = await apiRequest(issueUrl, { headers });
      invariant(absent.status === 404, 'Sentry event issue remained after recovery');
    } else invariant(absenceCount >= 3, 'Sentry event ambiguity did not reach bounded absence proof');
    return;
  }
  if (entry.kind === 'cloudflare-waf-rule') {
    const separator = entry.identity.indexOf('/');
    const rulesetId = entry.identity.slice(0, separator);
    const description = entry.identity.slice(separator + 1);
    invariant(rulesetId === context.executionConfig.gateCapabilities.cloudflareWaf.rulesetId
      && description.startsWith(`neryth-staging-gate:${context.args.runId}:`),
    'Cloudflare WAF recovery identity is invalid');
    const rulesetUrl = `${api.cloudflare.rulesetBase}/${rulesetId}`;
    const headers = { authorization: `Bearer ${context.credentials.cloudflareApiCredential.secret.toString('ascii')}` };
    const body = responseJson(await apiRequest(rulesetUrl, { headers }), [200], 'Cloudflare ruleset recovery readback');
    invariant(body?.success === true && Array.isArray(body?.result?.rules),
      'Cloudflare ruleset recovery body is invalid');
    const matches = body.result.rules.filter((rule) => rule.description === description);
    invariant(matches.length <= 1, 'Cloudflare recovery found ambiguous run-owned rules');
    if (matches.length === 1) {
      const rule = matches[0];
      const action = description.endsWith(':challenge') ? 'managed_challenge' : 'block';
      const header = description.endsWith(':challenge') ? 'challenge' : 'block';
      const expression = `(http.host eq "${context.target.hostname}" and http.request.uri.path eq "/api/health/live" and http.request.headers["x-neryth-staging-gate-action"][0] eq "${header}")`;
      invariant(/^[0-9a-f]{32}$/.test(rule.id) && rule.action === action
        && rule.expression === expression && rule.enabled !== false,
      'Cloudflare recovery refused a changed rule');
      const deleted = await apiRequest(`${rulesetUrl}/rules/${rule.id}`, { method: 'DELETE', headers });
      invariant(deleted.status === 200, 'Cloudflare recovery rule delete failed');
    }
    const after = responseJson(await apiRequest(rulesetUrl, { headers }), [200], 'Cloudflare recovery absence readback');
    invariant(after?.success === true
      && after.result.rules.every((rule) => rule.description !== description),
    'Cloudflare run-owned rule remained after recovery');
    return;
  }
  throw new GuardError(`unsupported remote recovery kind ${entry.kind}`);
}

async function deleteProviderDocument(context, documentId, apiRequest = boundedRequest) {
  const response = await apiRequest(
    `http://127.0.0.1:${context.applicationConfig.http.apiPort}/api/v1/documents/${encodeURIComponent(documentId)}`,
    {
      method: 'DELETE',
      headers: {
        authorization: `Bearer ${context.credentials.providerWorkloadAuthorizationCredential.secret.toString('ascii')}`,
        'x-facility-id': context.applicationConfig.fixtures.facilityId,
        host: context.target.hostname,
      },
    },
  );
  invariant([200, 202, 204, 404].includes(response?.status),
    `provider fixture recovery DELETE returned HTTP ${response?.status ?? 'none'}`);
}

async function recoverProviderFixtures(context, dependencies = {}) {
  const params = {
    companyId: context.applicationConfig.fixtures.companyId,
    facilityId: context.applicationConfig.fixtures.facilityId,
    workOrderId: context.applicationConfig.fixtures.workOrderId,
    adminUserId: context.applicationConfig.fixtures.adminUserId,
    recipientEmail: context.target.externalProviders.mail.testRecipientAddress,
    runId: context.args.runId,
  };
  const found = providerDatabase(context, 'provider-recovery-discover', params);
  invariant(['documentIds', 'storageKeys', 'invitedUserIds', 'conversationIds'].every((key) => Array.isArray(found[key]))
    && found.documentIds.length <= 3 && found.invitedUserIds.length <= 1
    && found.storageKeys.length <= 3 && found.conversationIds.length <= 1
    && new Set(found.storageKeys).size === found.storageKeys.length,
  'provider fixture recovery discovery is ambiguous or unbounded');
  const inventorySha256 = sha256(canonicalBytes(found));
  void inventorySha256;
  const invitedUserId = found.invitedUserIds[0] || null;
  const conversationId = found.conversationIds[0] || null;
  for (const documentId of found.documentIds) {
    await deleteProviderDocument(context, documentId, dependencies.request || boundedRequest);
  }
  const sleep = dependencies.sleep || ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  let cleaned;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    cleaned = providerDatabase(context, 'provider-cleanup', {
      companyId: params.companyId, documentIds: found.documentIds,
      storageKeys: found.storageKeys, invitedUserId, conversationId,
    });
    if (cleaned.residualCount === 0) break;
    await sleep(1_000);
  }
  invariant(cleaned?.residualCount === 0,
    'provider fixture recovery object/outbox/row residual is nonzero');
}

function cleanupRunFile(context, entry) {
  const backupPath = context.executionConfig.gateCapabilities.backupRestore.backupArtifactPath;
  const expectedPaths = {
    'backup-artifact': backupPath,
    'backup-signature': `${backupPath}.sig`,
    'cloudflared-token': context.executionConfig.cloudflaredConnector.tokenFilePath,
    'cloudflared-ready': context.executionConfig.cloudflaredConnector.readyFilePath,
    'signed-url-receipt': context.executionConfig.gateCapabilities.providerOutage.signedUrlReceipt.path,
  };
  const expected = expectedPaths[entry.kind];
  invariant(expected, 'run file recovery kind is not allowlisted');
  invariant(entry.identity === expected && path.dirname(expected) === context.target.stateDirectory,
    'run file recovery identity is outside the exact state directory');
  let stat;
  try { stat = fs.lstatSync(expected); } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  invariant(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1
    && (stat.mode & 0o777) === 0o600 && stat.uid === process.getuid(),
  'run file recovery refused changed ownership, type, mode or link count');
  invariant(fs.realpathSync.native(path.dirname(expected)) === context.target.stateDirectory,
    'run file recovery state directory is not canonical');
  fs.unlinkSync(expected);
  invariant(!fs.existsSync(expected), 'run file remained after recovery');
}

function databaseRecoveryKind(context, identity) {
  const gates = context.executionConfig.gateCapabilities;
  if (identity === gates.backupRestore.restoreDatabaseName) return 'backup-restore';
  if (identity === gates.forwardFix.recoveryDatabaseName) return 'forward-fix';
  throw new GuardError('Postgres recovery database identity is not allowlisted');
}

function cleanupRunDatabase(context, run, entry) {
  const kind = databaseRecoveryKind(context, entry.identity);
  const expectedComment = `neryth-staging:${context.args.runId}:${context.args.targetSha256}:${kind}`;
  const identity = entry.identity;
  const exists = postgresExec(context, run, Buffer.from(`SELECT count(*) FROM pg_database WHERE datname='${identity}';\n`)).stdout.trim();
  invariant(exists === '0' || exists === '1', 'Postgres recovery catalog count is invalid');
  if (exists === '0') return;
  const comment = postgresExec(context, run, Buffer.from(`SELECT COALESCE(shobj_description(oid,'pg_database'),'') FROM pg_database WHERE datname='${identity}';\n`)).stdout.trim();
  invariant(comment === expectedComment, 'Postgres recovery refused a database without exact run ownership');
  postgresExec(context, run, Buffer.from(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${identity}';\nDROP DATABASE "${identity}";\n`));
  const residual = postgresExec(context, run, Buffer.from(`SELECT count(*) FROM pg_database WHERE datname='${identity}';\n`)).stdout.trim();
  invariant(residual === '0', 'Postgres recovery database remained after drop');
}

function inspectTransactionContainer(context, run, identity) {
  const result = dockerCall(context, run, [
    'container', 'inspect', '--format',
    '{{.State.Running}}|{{.Image}}|{{index .Config.Labels "com.neryth.staging.run"}}|{{index .Config.Labels "com.neryth.staging.project"}}|{{index .Config.Labels "com.neryth.source-sha"}}|{{index .Config.Labels "com.neryth.staging.rotation"}}|{{index .Config.Labels "com.neryth.staging.failure"}}',
    identity,
  ], { allowedStatuses: [0, 1] });
  if (result.status === 1) return null;
  const [running, image, runId, project, sourceSha, rotation, failure] = result.stdout.trim().split('|');
  invariant(['true', 'false'].includes(running) && image && sourceSha,
    'transaction container readback is invalid');
  return Object.freeze({ running: running === 'true', image, runId, project, sourceSha, rotation, failure });
}

function assertCandidateContainer(context, value, { rotation = null, failure = null } = {}) {
  invariant(value && value.runId === context.args.runId
    && value.image === context.imageManifest.images.backend
    && value.sourceSha === context.args.sourceSha
    && (value.project === context.target.composeProject || (failure && value.project === ''))
    && value.rotation === (rotation || '') && value.failure === (failure || ''),
  'transaction recovery refused a changed candidate container');
}

function assertBaselineContainer(context, value) {
  invariant(value && value.runId === context.args.runId
    && value.project === context.target.composeProject
    && value.image === context.imageManifest.baseline.images.backend
    && value.sourceSha === context.imageManifest.baseline.sourceSha,
  'failed-deploy recovery refused a changed baseline container');
}

function recoverFailedDeployTransaction(context, run) {
  const capability = context.executionConfig.gateCapabilities.failedDeploy;
  const probe = `${context.target.composeProject}-${capability.rollbackTransactionId}-probe`;
  const rollback = `${context.target.composeProject}-${capability.rollbackTransactionId}`;
  let current = inspectTransactionContainer(context, run, probe);
  const previous = inspectTransactionContainer(context, run, rollback);
  if (previous) {
    assertBaselineContainer(context, previous);
    if (current) {
      assertCandidateContainer(context, current, { failure: capability.failureInjectionId });
      dockerCall(context, run, ['container', 'rm', '--force', probe]);
    }
    dockerCall(context, run, ['container', 'rename', rollback, probe]);
    current = inspectTransactionContainer(context, run, probe);
  }
  assertBaselineContainer(context, current);
  if (!current.running) dockerCall(context, run, ['container', 'start', probe]);
  const health = dockerCall(context, run, ['container', 'exec', probe, 'node', '-e',
    'fetch("http://127.0.0.1:3001/api/health/live").then(async r=>{const b=await r.json();process.exit(r.status===200&&b.status==="alive"?0:1)}).catch(()=>process.exit(1))']);
  void health;
  invariant(inspectTransactionContainer(context, run, rollback) === null,
    'failed-deploy rollback container remained after recovery');
}

function removeRotationContainer(context, run, identity, phase) {
  const value = inspectTransactionContainer(context, run, identity);
  if (!value) return false;
  assertCandidateContainer(context, value, { rotation: phase });
  dockerCall(context, run, ['container', 'rm', '--force', identity]);
  invariant(inspectTransactionContainer(context, run, identity) === null,
    'secret-rotation transient container remained after recovery');
  return true;
}

function unregisterCompositionContainerIfPresent(context, identity) {
  const entry = readJournal(context).value.resources.localObjects.find((candidate) => (
    candidate.kind === 'container' && candidate.identity === identity
  ));
  if (entry) unregisterOwned(context, { collection: 'localObjects', entry });
}

function recoverSecretRotationTransaction(context, run) {
  const project = context.target.composeProject;
  const api = `${project}-api`;
  const old = `${project}-rotation-current-old`;
  const overlap = `${project}-rotation-overlap`;
  const overlapUsed = `${project}-rotation-overlap-used`;
  const replacement = `${project}-rotation-replacement`;
  const previous = inspectTransactionContainer(context, run, old);
  let current = inspectTransactionContainer(context, run, api);
  if (previous) {
    assertCandidateContainer(context, previous);
    if (current) {
      invariant(['overlap', 'replacement'].includes(current.rotation),
        'secret-rotation current container is not an exact transient');
      const phase = current.rotation;
      assertCandidateContainer(context, current, { rotation: phase });
      dockerCall(context, run, ['container', 'rm', '--force', api]);
      unregisterCompositionContainerIfPresent(context, phase === 'overlap' ? overlap : replacement);
    }
    dockerCall(context, run, ['container', 'rename', old, api]);
    const restored = inspectTransactionContainer(context, run, api);
    assertCandidateContainer(context, restored);
  } else if (current?.rotation === 'replacement') {
    assertCandidateContainer(context, current, { rotation: 'replacement' });
    unregisterCompositionContainerIfPresent(context, replacement);
  } else assertCandidateContainer(context, current);
  if (removeRotationContainer(context, run, overlapUsed, 'overlap')) {
    unregisterCompositionContainerIfPresent(context, overlap);
  }
  for (const [identity, phase] of [[overlap, 'overlap'], [replacement, 'replacement']]) {
    const value = inspectTransactionContainer(context, run, identity);
    if (value) assertCandidateContainer(context, value, { rotation: phase });
  }
  current = inspectTransactionContainer(context, run, api);
  invariant(current, 'secret-rotation API container is absent after recovery');
  if (!current.running) dockerCall(context, run, ['container', 'start', api]);
  dockerCall(context, run, ['container', 'exec', api, 'node', '-e',
    'fetch("http://127.0.0.1:3001/api/health/live").then(r=>process.exit(r.status===200?0:1)).catch(()=>process.exit(1))']);
  invariant(inspectTransactionContainer(context, run, old) === null,
    'secret-rotation old container remained after recovery');
}

function recoverRedisOutage(context, run, entry) {
  invariant(entry.identity === `${context.target.composeProject}-redis`,
    'Redis outage recovery identity is invalid');
  const state = inspectTransactionContainer(context, run, entry.identity);
  invariant(state && state.runId === context.args.runId && state.project === context.target.composeProject,
    'Redis outage recovery refused a changed container');
  if (!state.running) dockerCall(context, run, ['container', 'start', entry.identity]);
  const secret = Buffer.concat([context.credentials.redisAclCredential.secret, Buffer.from('\n')]);
  const ping = dockerCall(context, run, [
    'container', 'exec', '--interactive', entry.identity, '/bin/sh', '-ceu',
    'IFS= read -r REDISCLI_AUTH; export REDISCLI_AUTH; exec redis-cli "$@"',
    'neryth-redis-recovery', '--user', context.applicationConfig.redis.username,
    '--no-auth-warning', '--raw', '-n', String(context.applicationConfig.redis.database), 'PING',
  ], { input: secret }).stdout.trim();
  invariant(ping === 'PONG', 'Redis outage recovery did not restore authenticated PING');
}

async function cleanupOwnedResources(context, run) {
  transitionJournal(readJournal(context), 'finalizing');
  let journal = readJournal(context);
  const baseline = journal.value.resources.localObjects.find((entry) => entry.kind === 'baseline-inventory');
  invariant(baseline, 'cleanup baseline inventory binding is missing');
  for (const entry of [...journal.value.resources.remoteObjects].reverse()) {
    await recoverRemoteResource(context, run, entry);
    unregisterOwned(context, { collection: 'remoteObjects', entry });
  }
  journal = readJournal(context);
  for (const entry of [...journal.value.resources.productFixtures].reverse()) {
    if (entry.kind === 'provider-outage-fixtures') await recoverProviderFixtures(context);
    else if (entry.kind === 'baseline-fixture-set') {
      postgresExec(context, run, Buffer.from(`DELETE FROM companies WHERE id='${context.applicationConfig.fixtures.companyId}';\n`));
      const residual = postgresExec(context, run, Buffer.from(`SELECT count(*) FROM companies WHERE id='${context.applicationConfig.fixtures.companyId}';\n`)).stdout.trim();
      invariant(residual === '0', 'baseline fixture cleanup residual is nonzero');
    } else if (entry.kind === 'document') {
      const state = providerDatabase(context, 'provider-document-status', {
        companyId: context.applicationConfig.fixtures.companyId,
        facilityId: context.applicationConfig.fixtures.facilityId,
        documentId: entry.identity,
      });
      invariant(typeof state.storageKey === 'string' && state.storageKey.length > 0,
        'document recovery storage key is unavailable');
      await deleteProviderDocument(context, entry.identity);
      const cleaned = providerDatabase(context, 'provider-cleanup', {
        companyId: context.applicationConfig.fixtures.companyId,
        documentIds: [entry.identity], storageKeys: [state.storageKey],
        invitedUserId: null, conversationId: null,
      });
      invariant(cleaned.residualCount === 0, 'document recovery residual is nonzero');
    } else throw new GuardError(`unsupported product recovery kind ${entry.kind}`);
    unregisterOwned(context, { collection: 'productFixtures', entry });
  }
  journal = readJournal(context);
  for (const entry of [...journal.value.resources.localObjects].reverse()) {
    if (entry.kind === 'baseline-inventory') continue;
    if (!readJournal(context).value.resources.localObjects.some((candidate) => (
      candidate.kind === entry.kind && candidate.identity === entry.identity
        && candidate.ownershipSha256 === entry.ownershipSha256
    ))) continue;
    if (['backup-artifact', 'backup-signature', 'cloudflared-token', 'cloudflared-ready', 'signed-url-receipt'].includes(entry.kind)) {
      cleanupRunFile(context, entry);
      unregisterOwned(context, { collection: 'localObjects', entry });
    } else if (entry.kind === 'postgres-database') {
      cleanupRunDatabase(context, run, entry);
      unregisterOwned(context, { collection: 'localObjects', entry });
    } else if (entry.kind === 'container-transaction') {
      if (entry.identity === context.executionConfig.gateCapabilities.failedDeploy.candidateTransactionId) {
        recoverFailedDeployTransaction(context, run);
      } else if (entry.identity === 'secret-rotation') {
        recoverSecretRotationTransaction(context, run);
      } else throw new GuardError('container transaction recovery identity is not allowlisted');
      unregisterOwned(context, { collection: 'localObjects', entry });
    } else if (entry.kind === 'redis-outage-state') {
      recoverRedisOutage(context, run, entry);
      unregisterOwned(context, { collection: 'localObjects', entry });
    } else if (entry.kind === 'container' || entry.kind === 'volume' || entry.kind === 'network') {
      const resource = { kind: entry.kind, identity: entry.identity };
      assertDockerResourceOwned(context, run, resource);
      dockerCall(context, run, [entry.kind, 'rm', ...(entry.kind === 'container' ? ['--force'] : []), entry.identity]);
      const absent = dockerCall(context, run, [entry.kind, 'inspect', entry.identity], { allowedStatuses: [0, 1] });
      invariant(absent.status === 1, `${entry.kind} remained after cleanup`);
      unregisterOwned(context, { collection: 'localObjects', entry });
    } else {
      throw new GuardError(`unsupported local recovery kind ${entry.kind}`);
    }
  }
  invariant(persistentInventoryDigest(context, run) === baseline.identity,
    'cleanup did not restore the exact pre-provision persistent inventory');
  unregisterOwned(context, { collection: 'localObjects', entry: baseline });
  const final = readJournal(context);
  invariant(Object.values(final.value.resources).every((entries) => entries.length === 0),
    'cleanup journal still owns resources');
  const counts = {
    journalPendingCount: Object.values(final.value.resources).some((entries) => entries.length > 0) ? 1 : 0,
    localObjectCount: final.value.resources.localObjects.length,
    remoteObjectCount: final.value.resources.remoteObjects.length,
    productFixtureCount: final.value.resources.productFixtures.length,
    liveProcessGroupCount: final.value.resources.processGroups.length,
  };
  invariant(canonicalBytes(counts).equals(canonicalBytes(ZERO_COUNTS)),
    'cleanup measured residual counts are nonzero');
  transitionJournal(final, 'finalized', 'cleanup-verified');
  return { counts, inventorySha256: baseline.identity };
}

function updateJournalForPhase(context, phase) {
  if (phase === 'provision') return readJournal(context);
  return readTransactionJournal(context.args.journal, journalContext(context), { finalized: true });
}

async function main(argv = process.argv.slice(2)) {
  try {
    const args = parseLifecycleArguments(argv);
    const context = loadLifecycleContext(args);
    const driver = createProductionLifecycleDriver(context);
    const result = await runLifecycleWithDriver(args.phase, context, driver);
    updateJournalForPhase(context, args.phase);
    const output = {
      schemaVersion: 1, scope: 'neryth-production-like-staging-lifecycle-result', phase: args.phase,
      runId: args.runId, sourceSha: args.sourceSha, rehearsalManifestSha256: args.rehearsalManifestSha256,
      targetSha256: args.targetSha256, status: result.status, mutationPerformed: result.mutationPerformed,
      ...(args.phase === 'recover' || args.phase === 'finalize' ? {
        beforeInventorySha256: result.beforeInventorySha256, afterInventorySha256: result.afterInventorySha256,
      } : {}),
      counts: result.counts,
    };
    process.stdout.write(canonicalBytes(output));
    return 0;
  } catch (error) {
    const code = error instanceof BlockedExternalInputError ? 78 : 1;
    process.stderr.write(`${code === 78 ? 'EXTERNAL_PREREQUISITE_UNAVAILABLE' : 'STAGING_LIFECYCLE_FAILED'}: ${error?.message || 'unknown failure'}\n`);
    return code;
  }
}

if (require.main === module) main().then((code) => { process.exitCode = code; });

module.exports = {
  ARGUMENTS,
  ZERO_COUNTS,
  buildCompositionPlan,
  createProductionLifecycleDriver,
  loadLifecycleContext,
  parseLifecycleArguments,
  runLifecycleWithDriver,
  cleanupOwnedResources,
  applyAndVerifyDatabaseGrants,
  deriveScannerWriterPasswordHash,
  executeClamavDefinitionsLoader,
  fixtureSql,
  inventoryDigest,
  persistentInventoryDigest,
  issueBaselineSignedUrlReceipt,
  recoverRemoteResource,
  runtimeFiles,
  validateFaultProxyReadback,
  verifyClamavRuntime,
  verifyWorkerReadiness,
};
