'use strict';

const path = require('node:path');

const {
  ADAPTER_SCOPE,
  BlockedExternalInputError,
  CLEANUP_COUNT_KEYS,
  GATE_DEFINITIONS,
  PRODUCTION_CREDENTIAL_POLICY_PATH,
  canonicalBytes,
  hasExactKeys,
  invariant,
  parseCanonicalJson,
  readBoundFile,
  reattestBoundFile,
  sha256,
  validateAdapterConfig,
  validateApplicationConfig,
  validateExecutionConfig,
  validateImageManifest,
  validateCredentialSecret,
  validateCredentialPolicy,
  validateTarget,
  writeExclusivePrivateFile,
} = require('../lib/staging-gate-contract.cjs');

const ARGUMENT_NAMES = Object.freeze([
  '--phase', '--gate', '--run-id', '--source-sha',
  '--rehearsal-manifest-sha256', '--image-manifest-sha256',
  '--credential-policy-sha256', '--adapter-executable-sha256',
  '--adapter-config-sha256', '--target-sha256',
  '--rehearsal-manifest', '--config', '--output',
]);
const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const RUN_ID = /^[0-9]{8}T[0-9]{6}Z-[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function blocked(message) {
  const error = new BlockedExternalInputError(message);
  error.exitCode = 78;
  return error;
}

function parseFixedAdapterArguments(argv, expectedGate) {
  invariant(Array.isArray(argv) && argv.length === ARGUMENT_NAMES.length * 2,
    'adapter must receive the exact fixed argument vector');
  const values = {};
  for (let index = 0; index < ARGUMENT_NAMES.length; index += 1) {
    const name = ARGUMENT_NAMES[index];
    invariant(argv[index * 2] === name, 'adapter must receive the exact fixed argument vector');
    const value = argv[(index * 2) + 1];
    invariant(typeof value === 'string' && value.length > 0 && !value.includes('\0'),
      `${name} value is invalid`);
    values[name.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
  }
  invariant(values.phase === 'execute', 'adapter public phase must be execute');
  invariant(GATE_DEFINITIONS.some((definition) => definition.slug === expectedGate), 'adapter expected gate is invalid');
  invariant(values.gate === expectedGate, 'adapter gate does not match its reviewed executable');
  invariant(RUN_ID.test(values.runId), 'adapter run ID is invalid');
  invariant(HEX40.test(values.sourceSha), 'adapter source SHA is invalid');
  for (const key of [
    'rehearsalManifestSha256', 'imageManifestSha256', 'credentialPolicySha256',
    'adapterExecutableSha256', 'adapterConfigSha256', 'targetSha256',
  ]) invariant(HEX64.test(values[key]), `adapter ${key} binding is invalid`);
  for (const key of ['rehearsalManifest', 'config', 'output']) {
    invariant(path.isAbsolute(values[key]) && path.normalize(values[key]) === values[key],
      `adapter ${key} path must be canonical absolute syntax`);
  }
  return Object.freeze(values);
}

function buildProviderApiPlan(target, cloudflareZoneId) {
  invariant(/^[0-9a-f]{32}$/.test(cloudflareZoneId),
    'Cloudflare zone identity must be an exact lowercase 32-hex selector');
  const accountId = target.cloudflareAccountId;
  const zone = encodeURIComponent(target.cloudflareParentZone);
  const organization = encodeURIComponent(target.sentryOrganization);
  const project = encodeURIComponent(target.sentryProject);
  const sentryOrigin = target.sentryRegion === 'de' ? 'https://de.sentry.io' : 'https://sentry.io';
  return Object.freeze({
    sendgrid: Object.freeze({
      username: 'https://api.sendgrid.com/v3/user/username',
      subusers: `https://api.sendgrid.com/v3/subusers?username=${encodeURIComponent(target.externalProviders.mail.subuser)}`,
      verifiedSenders: 'https://api.sendgrid.com/v3/verified_senders',
      mail: 'https://api.sendgrid.com/v3/mail/send',
      eventWebhookSettingsBase: 'https://api.sendgrid.com/v3/user/webhooks/event/settings',
      eventWebhookBase: 'https://api.sendgrid.com/v3/user/webhooks/event/settings/signed',
    }),
    cloudflare: Object.freeze({
      zoneLookup: `https://api.cloudflare.com/client/v4/zones?account.id=${accountId}&name=${zone}`,
      account: `https://api.cloudflare.com/client/v4/accounts/${accountId}`,
      rulesetBase: `https://api.cloudflare.com/client/v4/zones/${cloudflareZoneId}/rulesets`,
    }),
    openai: Object.freeze({
      project: `https://api.openai.com/v1/organization/projects/${encodeURIComponent(target.externalProviders.ai.projectId)}`,
      models: 'https://api.openai.com/v1/models',
      chat: 'https://api.openai.com/v1/chat/completions',
      embeddings: 'https://api.openai.com/v1/embeddings',
    }),
    sentry: Object.freeze({
      project: `${sentryOrigin}/api/0/projects/${organization}/${project}/`,
      projectKeys: `${sentryOrigin}/api/0/projects/${organization}/${project}/keys/`,
      releases: `${sentryOrigin}/api/0/organizations/${organization}/releases/`,
    }),
    r2: Object.freeze({ origin: `https://${accountId}.r2.cloudflarestorage.com` }),
  });
}

function readAdapterContext(args, expectedGate) {
  const definition = GATE_DEFINITIONS.find((candidate) => candidate.slug === expectedGate);
  invariant(definition, 'adapter gate definition is unavailable');
  const manifestBinding = readBoundFile(args.rehearsalManifest, {
    label: `${expectedGate} rehearsal manifest`, maxBytes: 1024 * 1024, mode: 0o600,
  });
  invariant(manifestBinding.sha256 === args.rehearsalManifestSha256,
    'adapter rehearsal manifest hash changed');
  const manifest = parseCanonicalJson(manifestBinding, 'adapter rehearsal manifest');
  invariant(hasExactKeys(manifest, [
    'schemaVersion', 'scope', 'run', 'source', 'image', 'runtime', 'lifecycle',
    'target', 'adapters', 'credentialPolicy', 'signing',
  ]) && manifest.schemaVersion === 6, 'adapter requires rehearsal manifest v6');
  invariant(manifest.run?.id === args.runId && manifest.source?.sha === args.sourceSha,
    'adapter manifest run/source binding is invalid');
  invariant(manifest.image?.manifestSha256 === args.imageManifestSha256,
    'adapter image manifest binding is invalid');
  const imageManifestBinding = readBoundFile(manifest.image.manifestPath, {
    label: `${expectedGate} image manifest`, maxBytes: 1024 * 1024, mode: 0o600,
  });
  invariant(imageManifestBinding.sha256 === args.imageManifestSha256,
    'adapter image manifest hash changed');
  const imageManifest = parseCanonicalJson(imageManifestBinding, 'adapter image manifest');
  validateImageManifest(imageManifest, args.sourceSha);
  invariant(manifest.credentialPolicy?.sha256 === args.credentialPolicySha256,
    'adapter credential policy binding is invalid');
  const credentialPolicyBinding = readBoundFile(manifest.credentialPolicy.path, {
    label: `${expectedGate} credential policy`, maxBytes: 1024 * 1024,
    ...(manifest.credentialPolicy.path === PRODUCTION_CREDENTIAL_POLICY_PATH
      ? { mode: 0o644, ownerUid: 0, ancestorOwnerUid: 0 }
      : { mode: 0o600 }),
  });
  invariant(credentialPolicyBinding.sha256 === args.credentialPolicySha256,
    'adapter credential policy hash changed');
  const credentialPolicy = validateCredentialPolicy(
    parseCanonicalJson(credentialPolicyBinding, 'adapter credential policy'),
  );
  const declared = manifest.adapters?.[definition.key];
  invariant(declared?.executableSha256 === args.adapterExecutableSha256
    && declared?.configSha256 === args.adapterConfigSha256,
  'adapter executable/config declaration binding is invalid');
  const target = validateTarget(manifest.target);
  const targetSha256 = sha256(canonicalBytes(target));
  invariant(targetSha256 === args.targetSha256, 'adapter target binding is invalid');
  const applicationConfigBinding = readBoundFile(manifest.runtime.applicationConfig.path, {
    label: `${expectedGate} application config`, maxBytes: 1024 * 1024, mode: 0o600,
  });
  invariant(applicationConfigBinding.sha256 === manifest.runtime.applicationConfig.sha256,
    'adapter application config hash changed');
  const infrastructureBinding = readBoundFile(manifest.runtime.infrastructure.path, {
    label: `${expectedGate} infrastructure config`, maxBytes: 1024 * 1024, mode: 0o600,
  });
  invariant(infrastructureBinding.sha256 === manifest.runtime.infrastructure.sha256,
    'adapter infrastructure config hash changed');
  const infrastructure = parseCanonicalJson(infrastructureBinding, 'adapter infrastructure config');
  const applicationConfig = validateApplicationConfig(
    parseCanonicalJson(applicationConfigBinding, 'adapter application config'),
    { runId: args.runId, sourceSha: args.sourceSha, targetSha256, target, infrastructure },
  );
  const executionConfigBinding = readBoundFile(manifest.runtime.executionConfig.path, {
    label: `${expectedGate} execution config`, maxBytes: 1024 * 1024, mode: 0o600,
  });
  invariant(executionConfigBinding.sha256 === manifest.runtime.executionConfig.sha256,
    'adapter execution config hash changed');
  const executionConfig = validateExecutionConfig(
    parseCanonicalJson(executionConfigBinding, 'adapter execution config'),
    {
      runId: args.runId, sourceSha: args.sourceSha, targetSha256, target,
      isolation: manifest.runtime.isolation, infrastructure,
    },
  );

  const configBinding = readBoundFile(args.config, {
    label: `${expectedGate} adapter config`, maxBytes: 1024 * 1024, mode: 0o600,
  });
  invariant(configBinding.sha256 === args.adapterConfigSha256, 'adapter config hash changed');
  const config = validateAdapterConfig(
    parseCanonicalJson(configBinding, `${expectedGate} adapter config`), definition, target,
  );
  const credentials = Object.freeze(Object.fromEntries(definition.inputKeys.map((inputKey) => {
    const declaredInput = config.inputs[inputKey];
    const binding = readBoundFile(declaredInput.path, {
      label: `${expectedGate} ${inputKey}`, maxBytes: 256 * 1024, mode: 0o600,
    });
    invariant(binding.sha256 === declaredInput.sha256, `${expectedGate} ${inputKey} hash changed`);
    const value = validateCredentialSecret(parseCanonicalJson(binding, `${expectedGate} ${inputKey}`), {
      definition, inputKey, targetSha256, runId: args.runId,
    });
    return [inputKey, Object.freeze({ binding, value, secret: Buffer.from(value.secretMaterialBase64, 'base64') })];
  })));
  const signingKeyBinding = expectedGate === 'backup-restore' ? readBoundFile(manifest.signing.privateKeyPath, {
    label: 'backup signing key', maxBytes: 64 * 1024, mode: 0o600,
  }) : null;
  if (signingKeyBinding) invariant(signingKeyBinding.sha256 === manifest.signing.privateKeySha256,
    'backup signing key hash changed');
  const allowedSignersBinding = expectedGate === 'backup-restore' ? readBoundFile(manifest.signing.allowedSignersPath, {
    label: 'backup trust root', maxBytes: 64 * 1024, mode: 0o600, allowRootOwner: true,
  }) : null;
  if (allowedSignersBinding) invariant(allowedSignersBinding.sha256 === manifest.signing.allowedSignersSha256,
    'backup trust-root hash changed');
  return Object.freeze({
    args, definition, manifestBinding, manifest, imageManifestBinding, imageManifest,
    infrastructureBinding, infrastructure, applicationConfigBinding, applicationConfig,
    executionConfigBinding, executionConfig, configBinding, config, target, targetSha256,
    credentials, credentialPolicyBinding, credentialPolicy, signingKeyBinding, allowedSignersBinding,
  });
}

async function runGateWithDriver(gate, context, driver) {
  invariant(GATE_DEFINITIONS.some((definition) => definition.slug === gate), 'unknown staging gate');
  if (!driver || typeof driver.preflight !== 'function' || typeof driver.execute !== 'function') {
    throw blocked(`${gate} reviewed driver is unavailable`);
  }
  const readiness = await driver.preflight(gate, context);
  if (!readiness || readiness.ready !== true) {
    throw blocked(`${gate} exact staging identities or API preconditions are unavailable`);
  }
  const result = await driver.execute(gate, context, readiness);
  invariant(result && result.status === 'PASS', `${gate} driver did not return semantic PASS`);
  return result;
}

function buildEvidence(context, result) {
  const { args, definition } = context;
  invariant(hasExactKeys(result.assertions, definition.assertions), `${definition.slug} driver assertion schema is invalid`);
  invariant(definition.assertions.every((key) => result.assertions[key] === true), `${definition.slug} driver assertion is not true`);
  invariant(hasExactKeys(result.observations, definition.observations), `${definition.slug} driver observation schema is invalid`);
  invariant(hasExactKeys(result.cleanup, CLEANUP_COUNT_KEYS), `${definition.slug} cleanup schema is invalid`);
  invariant(CLEANUP_COUNT_KEYS.every((key) => result.cleanup[key] === 0), `${definition.slug} cleanup is not zero`);
  return {
    schemaVersion: 2,
    scope: ADAPTER_SCOPE,
    gate: definition.slug,
    runId: args.runId,
    sourceSha: args.sourceSha,
    rehearsalManifestSha256: args.rehearsalManifestSha256,
    imageManifestSha256: args.imageManifestSha256,
    credentialPolicySha256: args.credentialPolicySha256,
    adapterExecutableSha256: args.adapterExecutableSha256,
    adapterConfigSha256: args.adapterConfigSha256,
    targetSha256: args.targetSha256,
    targetDescriptorVerified: true,
    status: 'PASS',
    assertions: { ...result.assertions },
    observations: { ...result.observations },
    cleanup: { ...result.cleanup },
  };
}

async function mainForGate(expectedGate, argv = process.argv.slice(2), options = {}) {
  try {
    const args = parseFixedAdapterArguments(argv, expectedGate);
    const context = readAdapterContext(args, expectedGate);
    const factory = options.driverFactory || require('./gate-operations.cjs').createProductionDriver;
    const driver = await factory(context, options.dependencies || {});
    const result = await runGateWithDriver(expectedGate, context, driver);
    reattestBoundFile(context.manifestBinding);
    reattestBoundFile(context.imageManifestBinding);
    reattestBoundFile(context.applicationConfigBinding);
    reattestBoundFile(context.executionConfigBinding);
    reattestBoundFile(context.infrastructureBinding);
    reattestBoundFile(context.configBinding);
    reattestBoundFile(context.credentialPolicyBinding);
    for (const credential of Object.values(context.credentials)) reattestBoundFile(credential.binding);
    if (context.signingKeyBinding) reattestBoundFile(context.signingKeyBinding);
    if (context.allowedSignersBinding) reattestBoundFile(context.allowedSignersBinding);
    writeExclusivePrivateFile(args.output, canonicalBytes(buildEvidence(context, result)), `${expectedGate} evidence`);
    return 0;
  } catch (error) {
    const exitCode = error?.exitCode === 78 || error instanceof BlockedExternalInputError ? 78 : 1;
    const marker = exitCode === 78 ? 'EXTERNAL_PREREQUISITE_UNAVAILABLE' : 'STAGING_ADAPTER_FAILED';
    process.stderr.write(`${marker}: ${String(error?.message || 'unknown failure')}\n`);
    return exitCode;
  }
}

module.exports = {
  ARGUMENT_NAMES,
  blocked,
  buildEvidence,
  buildProviderApiPlan,
  mainForGate,
  parseFixedAdapterArguments,
  readAdapterContext,
  runGateWithDriver,
};
