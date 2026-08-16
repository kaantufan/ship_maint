'use strict';

const crypto = require('node:crypto');
const https = require('node:https');
const { spawnSync } = require('node:child_process');

const {
  BlockedExternalInputError,
  GuardError,
  canonicalBytes,
  hasExactKeys,
  invariant,
  sha256,
} = require('../lib/staging-gate-contract.cjs');
const { buildProviderApiPlan } = require('./adapter-core.cjs');

function request(url, { method = 'GET', headers = {}, body = null, timeoutMs = 20_000 } = {}) {
  invariant(typeof url === 'string' && url.startsWith('https://'), 'provider request must use a reviewed HTTPS API');
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const call = https.request({
      protocol: 'https:', hostname: parsed.hostname, port: 443,
      path: `${parsed.pathname}${parsed.search}`, method,
      headers: { accept: 'application/json', ...headers }, timeout: timeoutMs,
    }, (response) => {
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > 1024 * 1024) return call.destroy(new GuardError('provider response exceeded its byte bound'));
        chunks.push(chunk);
      });
      response.once('end', () => resolve({ status: response.statusCode, headers: response.headers, bytes: Buffer.concat(chunks) }));
    });
    call.once('timeout', () => call.destroy(new BlockedExternalInputError('provider API timed out')));
    call.once('error', reject);
    if (body) call.write(body);
    call.end();
  });
}

function bearer(secret) {
  return `Bearer ${secret.toString('ascii')}`;
}

function hmac(key, value, encoding) {
  return crypto.createHmac('sha256', key).update(value).digest(encoding);
}

function signedR2Head(context, now = new Date()) {
  const identity = context.target.externalProviders.storage;
  const secret = context.credentials.r2SecretAccessKeyCredential.secret.toString('ascii');
  const date = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = date.slice(0, 8);
  const host = `${identity.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${encodeURIComponent(identity.bucket)}`;
  const payloadHash = sha256(Buffer.alloc(0));
  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${date}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = `HEAD\n${canonicalUri}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const scope = `${dateStamp}/${identity.region}/s3/aws4_request`;
  const stringToSign = `AWS4-HMAC-SHA256\n${date}\n${scope}\n${sha256(Buffer.from(canonicalRequest))}`;
  const kDate = hmac(Buffer.from(`AWS4${secret}`), dateStamp);
  const kRegion = hmac(kDate, identity.region);
  const kService = hmac(kRegion, 's3');
  const signingKey = hmac(kService, 'aws4_request');
  const signature = hmac(signingKey, stringToSign, 'hex');
  return Object.freeze({
    url: `https://${host}${canonicalUri}`,
    options: Object.freeze({
      method: 'HEAD',
      headers: Object.freeze({
        authorization: `AWS4-HMAC-SHA256 Credential=${identity.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
        'x-amz-content-sha256': payloadHash,
        'x-amz-date': date,
      }),
    }),
  });
}

function successful(response, label) {
  if (!response || !Number.isSafeInteger(response.status)
    || response.status < 200 || response.status >= 300) {
    throw new BlockedExternalInputError(`${label} API readback failed`);
  }
  return response;
}

function responseJson(response, label) {
  successful(response, label);
  try {
    return JSON.parse(response.bytes.toString('utf8'));
  } catch {
    throw new BlockedExternalInputError(`${label} API readback was not bounded JSON`);
  }
}

function headerValue(response, name) {
  const value = response?.headers?.[name] ?? response?.headers?.[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function validateSendGridIdentity(context, responses) {
  const identity = context.target.externalProviders.mail;
  const parent = responseJson(responses.parent, 'SendGrid parent username');
  const subusers = responseJson(responses.subuser, 'SendGrid subuser');
  const verifiedSenders = responseJson(responses.verifiedSenders, 'SendGrid verified senders');
  const webhook = responseJson(responses.webhook, 'SendGrid signed event webhook');
  const settings = responseJson(responses.settings, 'SendGrid event webhook settings');
  const capability = context.executionConfig.gateCapabilities.providerOutage;
  invariant(hasExactKeys(parent, ['username']) && parent.username === identity.parentUsername,
    'SendGrid parent username readback did not match the bound staging parent');
  invariant(Array.isArray(subusers) && subusers.length === 1
    && subusers[0]?.username === identity.subuser && subusers[0]?.id === identity.subuserId,
  'SendGrid subuser readback was not the single bound staging identity');
  invariant(hasExactKeys(verifiedSenders, ['results']) && Array.isArray(verifiedSenders.results),
    'SendGrid verified sender readback schema is invalid');
  const matchingSenders = verifiedSenders.results.filter((sender) => (
    sender && sender.from_email === identity.senderAddress
  ));
  invariant(matchingSenders.length === 1
    && Number.isSafeInteger(matchingSenders[0].id) && matchingSenders[0].id > 0
    && typeof matchingSenders[0].nickname === 'string' && matchingSenders[0].nickname.length > 0
    && typeof matchingSenders[0].from_name === 'string' && matchingSenders[0].from_name.length > 0
    && matchingSenders[0].verified === true && matchingSenders[0].locked === false,
  'SendGrid verified sender readback did not prove the exact bound staging sender identity');
  invariant(webhook?.id === capability.sendgridWebhookId
    && typeof webhook?.public_key === 'string'
    && sha256(Buffer.from(webhook.public_key, 'utf8')) === identity.eventWebhookPublicKeySha256,
  'SendGrid webhook public-key readback did not match the bound staging digest');
  const allWebhookEvents = [
    'bounce', 'click', 'deferred', 'delivered', 'dropped', 'group_resubscribe',
    'group_unsubscribe', 'open', 'processed', 'spam_report', 'unsubscribe',
  ];
  invariant(settings?.id === capability.sendgridWebhookId && settings.enabled === true
    && settings.url === `https://${context.target.hostname}${capability.sendgridWebhookPath}`
    && typeof settings.public_key === 'string'
    && sha256(Buffer.from(settings.public_key, 'utf8')) === identity.eventWebhookPublicKeySha256
    && allWebhookEvents.every((event) => settings[event] === capability.sendgridWebhookEvents.includes(event)),
  'SendGrid webhook settings did not match the bound staging route, signature key and exact event set');
  return Object.freeze({
    parentSha256: sha256(canonicalBytes(parent)),
    subuserSha256: sha256(canonicalBytes(subusers[0])),
    verifiedSenderSha256: sha256(canonicalBytes(matchingSenders[0])),
    webhookSha256: sha256(canonicalBytes(webhook)),
    settingsSha256: sha256(canonicalBytes(settings)),
  });
}

function validateOpenAiIdentity(context, response) {
  const identity = context.target.externalProviders.ai;
  const body = responseJson(response, 'OpenAI project-scoped model');
  invariant(headerValue(response, 'openai-project') === identity.projectId,
    'OpenAI model readback was not explicitly bound to the staging project');
  invariant(hasExactKeys(body, ['object', 'data']) && body.object === 'list' && Array.isArray(body.data),
    'OpenAI model readback schema is invalid');
  const ids = new Set(body.data.map((entry) => entry?.id));
  invariant(ids.has(identity.chatModel) && ids.has(identity.embeddingModel),
    'OpenAI project cannot read both bound staging models');
  return sha256(canonicalBytes({ models: [identity.chatModel, identity.embeddingModel] }));
}

function validateOpenAiProject(context, response) {
  const identity = context.target.externalProviders.ai;
  const body = responseJson(response, 'OpenAI admin project');
  invariant(hasExactKeys(body, ['id', 'object', 'name', 'created_at', 'archived_at', 'status'])
    && body.id === identity.projectId && body.object === 'organization.project'
    && body.name === identity.projectName && body.status === 'active'
    && Number.isSafeInteger(body.created_at) && body.created_at > 0
    && (body.archived_at === null || Number.isSafeInteger(body.archived_at)),
  'OpenAI admin project readback did not match the bound active staging project');
  return sha256(canonicalBytes(body));
}

function validateSentryIdentity(context, response) {
  const body = responseJson(response, 'Sentry project');
  const requiredAccess = ['event:admin', 'org:read', 'project:read', 'project:releases'];
  invariant(body?.slug === context.target.sentryProject
    && String(body?.id) === context.target.sentryProjectId
    && body?.organization?.slug === context.target.sentryOrganization
    && Array.isArray(body?.access)
    && requiredAccess.every((scope) => body.access.includes(scope)),
  'Sentry project readback did not match the bound region/project identity or required cleanup scopes');
  return sha256(canonicalBytes(body));
}

function validateCloudflareIdentity(context, response) {
  const body = responseJson(response, 'Cloudflare zone');
  invariant(body?.success === true && Array.isArray(body.result) && body.result.length === 1,
    'Cloudflare zone lookup did not return exactly one staging parent zone');
  const zone = body.result[0];
  invariant(zone?.name === context.target.cloudflareParentZone
    && zone?.account?.id === context.target.cloudflareAccountId,
  'Cloudflare zone/account readback did not match the bound staging identity');
  return sha256(canonicalBytes(zone));
}

function runTool(executable, args, timeoutMs = 30_000) {
  const result = spawnSync(executable, args, {
    encoding: 'utf8', env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' },
    stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs, maxBuffer: 1024 * 1024,
  });
  if (result.error?.code === 'ENOENT') throw new BlockedExternalInputError('reviewed staging tool is unavailable');
  if (result.error || result.status !== 0) throw new BlockedExternalInputError('reviewed staging tool preflight did not PASS');
  return { stdout: result.stdout, stderr: result.stderr };
}

const COLIMA_INFO_FORMAT = [
  '{{json .Name}}', '{{json .DockerRootDir}}', '{{json .Driver}}',
  '{{json .OperatingSystem}}', '{{json .OSType}}', '{{json .Architecture}}',
  '{{.NCPU}}', '{{.MemTotal}}', '{{json .ServerVersion}}',
].join('\n');

function deriveColimaVmIdentitySha256(context, run = runTool) {
  const isolation = context.manifest?.runtime?.isolation;
  const docker = context.manifest?.runtime?.tools?.docker?.path;
  invariant(isolation?.provider === 'colima'
    && isolation.profile === 'neryth-staging'
    && isolation.dockerContext === 'colima-neryth-staging'
    && typeof docker === 'string' && docker.length > 0,
  'Colima VM identity requires the exact bound staging profile, context and Docker CLI');
  const prefix = ['--context', isolation.dockerContext];
  const endpointOutput = run(docker, [
    ...prefix, 'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}', isolation.dockerContext,
  ]).stdout;
  invariant(typeof endpointOutput === 'string' && endpointOutput.endsWith('\n')
    && !endpointOutput.slice(0, -1).includes('\n'),
  'Colima Docker endpoint readback was not one exact line');
  const endpoint = endpointOutput.slice(0, -1);
  const expectedSuffix = `/.colima/${isolation.profile}/docker.sock`;
  invariant(endpoint.startsWith('unix:///') && endpoint.endsWith(expectedSuffix)
    && !endpoint.includes('/../') && !endpoint.includes('/./'),
  'Colima Docker endpoint readback did not match the exact staging profile socket');
  const infoOutput = run(docker, [...prefix, 'info', '--format', COLIMA_INFO_FORMAT]).stdout;
  invariant(typeof infoOutput === 'string' && infoOutput.endsWith('\n'),
    'Colima Docker info readback is invalid');
  const fields = infoOutput.slice(0, -1).split('\n');
  invariant(fields.length === 9, 'Colima Docker info readback did not use the exact fixed schema');
  let name; let dockerRootDir; let driver; let operatingSystem; let osType; let architecture; let serverVersion;
  try {
    [name, dockerRootDir, driver, operatingSystem, osType, architecture] = fields.slice(0, 6).map(JSON.parse);
    serverVersion = JSON.parse(fields[8]);
  } catch { throw new GuardError('Colima Docker info string fields are not canonical JSON scalars'); }
  const ncpu = Number(fields[6]);
  const memTotal = Number(fields[7]);
  invariant([name, dockerRootDir, driver, operatingSystem, osType, architecture, serverVersion]
    .every((value) => typeof value === 'string' && value.length > 0 && /^[\x20-\x7e]+$/.test(value))
    && dockerRootDir.startsWith('/') && osType === 'linux'
    && ['aarch64', 'arm64', 'x86_64', 'amd64'].includes(architecture)
    && /^[1-9][0-9]*$/.test(fields[6]) && ncpu <= 256
    && /^[1-9][0-9]*$/.test(fields[7]) && Number.isSafeInteger(memTotal),
  'Colima Docker info readback failed the exact live VM bounds');
  return sha256(canonicalBytes({
    schemaVersion: 1,
    provider: isolation.provider,
    profile: isolation.profile,
    dockerContext: isolation.dockerContext,
    endpoint,
    server: {
      name, dockerRootDir, driver, operatingSystem, osType, architecture,
      ncpu, memTotal, serverVersion,
    },
  }));
}

function exactGatePlan(context) {
  const { definition, applicationConfig, executionConfig, infrastructure, manifest, target } = context;
  const dockerContext = manifest.runtime.isolation.dockerContext;
  const project = target.composeProject;
  const common = { gate: definition.slug, runId: context.args.runId, sourceSha: context.args.sourceSha };
  const capability = executionConfig.gateCapabilities[definition.key];
  const providerApi = buildProviderApiPlan(
    target, executionConfig.gateCapabilities.cloudflareWaf.zoneId,
  );
  const cloudflareApi = definition.slug === 'cloudflare-waf' ? Object.freeze({
    ...providerApi.cloudflare,
    tunnel: `https://api.cloudflare.com/client/v4/accounts/${target.cloudflareAccountId}/cfd_tunnel/${capability.tunnelId}`,
    tunnelConfiguration: `https://api.cloudflare.com/client/v4/accounts/${target.cloudflareAccountId}/cfd_tunnel/${capability.tunnelId}/configurations`,
    dnsRecord: `https://api.cloudflare.com/client/v4/zones/${capability.zoneId}/dns_records/${capability.dnsRecordId}`,
    ruleset: `${providerApi.cloudflare.rulesetBase}/${capability.rulesetId}`,
  }) : providerApi.cloudflare;
  const plans = {
    'backup-restore': { ...common, protocol: 'postgres-backup-restore-v2', capability, database: applicationConfig.database, container: `${project}-postgres` },
    'failed-deploy': { ...common, protocol: 'docker-transaction-rollback-v2', capability, dockerContext, project, baseline: manifest.image.manifestPath },
    'forward-fix': { ...common, protocol: 'postgres-forward-fix-v2', capability, database: applicationConfig.database, fixtureIds: applicationConfig.fixtures },
    'redis-outage': { ...common, protocol: 'redis-durable-drain-v2', capability, redis: applicationConfig.redis, apiPort: applicationConfig.http.apiPort, fixtureIds: applicationConfig.fixtures },
    'provider-outage': { ...common, protocol: 'provider-outage-recovery-v3', capability, providers: target.externalProviders, api: providerApi, scannerPort: infrastructure.services.clamav.port, fixtureIds: applicationConfig.fixtures },
    'secret-rotation': { ...common, protocol: 'staging-secret-overlap-v2', capability, apiPort: applicationConfig.http.apiPort, fixtureIds: applicationConfig.fixtures },
    sentry: { ...common, protocol: 'sentry-release-event-sourcemap-v2', capability, api: providerApi.sentry, project: { organization: target.sentryOrganization, region: target.sentryRegion, project: target.sentryProject, projectId: target.sentryProjectId } },
    'cloudflare-waf': { ...common, protocol: 'cloudflare-hostname-waf-restore-v2', capability, api: cloudflareApi, hostname: target.hostname, parentZone: target.cloudflareParentZone, accountId: target.cloudflareAccountId },
  };
  return Object.freeze(plans[definition.slug]);
}

async function preflightProviderIdentity(context, dependencies = {}) {
  const apiRequest = dependencies.request || request;
  const api = buildProviderApiPlan(
    context.target, context.executionConfig.gateCapabilities.cloudflareWaf.zoneId,
  );
  if (context.definition.slug === 'provider-outage') {
    const mail = context.credentials.sendgridControlPlaneCredential.secret;
    const aiAdmin = context.credentials.openaiAdminReadCredential.secret;
    const aiProject = context.credentials.openaiProjectServiceAccountCredential.secret;
    const r2Head = signedR2Head(context, dependencies.now?.() || new Date());
    const subuserHeaders = { authorization: bearer(mail), 'on-behalf-of': context.target.externalProviders.mail.subuser };
    const [sendgridAccount, sendgridSubuser, sendgridVerifiedSenders, sendgridWebhook,
      sendgridSettings, openAiProject, openAiModels, r2Bucket] = await Promise.all([
      apiRequest(api.sendgrid.username, { headers: { authorization: bearer(mail) } }),
      apiRequest(api.sendgrid.subusers, { headers: { authorization: bearer(mail) } }),
      apiRequest(api.sendgrid.verifiedSenders, { headers: subuserHeaders }),
      apiRequest(`${api.sendgrid.eventWebhookBase}/${context.executionConfig.gateCapabilities.providerOutage.sendgridWebhookId}`, { headers: subuserHeaders }),
      apiRequest(`${api.sendgrid.eventWebhookSettingsBase}/${context.executionConfig.gateCapabilities.providerOutage.sendgridWebhookId}`, { headers: subuserHeaders }),
      apiRequest(api.openai.project, { headers: { authorization: bearer(aiAdmin) } }),
      apiRequest(api.openai.models, { headers: {
        authorization: bearer(aiProject),
        'OpenAI-Project': context.target.externalProviders.ai.projectId,
      } }),
      apiRequest(r2Head.url, r2Head.options),
    ]);
    const mailIdentity = validateSendGridIdentity(context, {
      parent: sendgridAccount, subuser: sendgridSubuser, webhook: sendgridWebhook,
      verifiedSenders: sendgridVerifiedSenders, settings: sendgridSettings,
    });
    const aiProjectIdentitySha256 = validateOpenAiProject(context, openAiProject);
    const aiModelAvailabilitySha256 = validateOpenAiIdentity(context, openAiModels);
    successful(r2Bucket, 'R2 staging bucket');
    const dockerReadback = (dependencies.runTool || runTool)(
      context.manifest.runtime.tools.docker.path,
      ['--context', context.manifest.runtime.isolation.dockerContext, 'image', 'inspect', context.target.externalProviders.scanner.imageDigest],
    );
    invariant(dockerReadback.stdout.includes(context.target.externalProviders.scanner.imageDigest.slice(7)),
      'ClamAV image readback did not match the bound staging digest');
    const productionCredentialMatchCount = Object.values(context.credentials)
      .map((credential) => sha256(credential.secret))
      .filter((digest) => context.credentialPolicy.digests.includes(digest)).length;
    invariant(productionCredentialMatchCount === 0,
      'provider gate credential matched the forbidden production digest policy');
    return Object.freeze({
      mailIdentity,
      aiProjectIdentitySha256,
      aiModelAvailabilitySha256,
      r2IdentitySha256: sha256(canonicalBytes({
        accountId: context.target.externalProviders.storage.accountId,
        accessKeyId: context.target.externalProviders.storage.accessKeyId,
        bucket: context.target.externalProviders.storage.bucket,
        region: context.target.externalProviders.storage.region,
      })),
      scannerIdentitySha256: sha256(canonicalBytes({
        imageDigest: context.target.externalProviders.scanner.imageDigest,
        definitionsDigest: context.target.externalProviders.scanner.definitionsDigest,
      })),
      productionCredentialMatchCount,
    });
  }
  if (context.definition.slug === 'sentry') {
    const authorization = bearer(context.credentials.sentryApiCredential.secret);
    const [readback, keysReadback] = await Promise.all([
      apiRequest(api.sentry.project, { headers: { authorization } }),
      apiRequest(api.sentry.projectKeys, { headers: { authorization } }),
    ]);
    const sentryIdentitySha256 = validateSentryIdentity(context, readback);
    const publicKey = context.credentials.sentryIngestCredential.secret.toString('ascii');
    const keys = responseJson(keysReadback, 'Sentry project keys');
    invariant(Array.isArray(keys), 'Sentry project keys readback must be an array');
    const matches = keys.filter((entry) => entry?.public === publicKey);
    invariant(matches.length === 1 && typeof matches[0]?.dsn?.public === 'string',
      'Sentry project key did not match exactly one bound public ingest key');
    let dsn;
    try { dsn = new URL(matches[0].dsn.public); } catch { throw new GuardError('Sentry project DSN readback is invalid'); }
    const allowedHost = context.target.sentryRegion === 'de'
      ? dsn.hostname.endsWith('.ingest.de.sentry.io')
      : dsn.hostname.endsWith('.ingest.sentry.io') || dsn.hostname.endsWith('.ingest.us.sentry.io');
    invariant(dsn.protocol === 'https:' && dsn.username === publicKey && !dsn.password
      && allowedHost && dsn.pathname === `/${context.target.sentryProjectId}`
      && !dsn.search && !dsn.hash,
    'Sentry project DSN does not match the bound region/project/public key');
    invariant(dsn.toString() === context.executionConfig.gateCapabilities.sentry.runtimeDsn,
      'Sentry management readback DSN differs from the runtime SDK binding');
    const ingestUrl = `https://${dsn.hostname}/api/${context.target.sentryProjectId}/store/?sentry_key=${encodeURIComponent(publicKey)}&sentry_version=7`;
    return Object.freeze({
      sentryIdentitySha256,
      ingestUrl,
      ingestUrlSha256: sha256(Buffer.from(ingestUrl, 'utf8')),
    });
  }
  if (context.definition.slug === 'cloudflare-waf') {
    const token = { authorization: bearer(context.credentials.cloudflareApiCredential.secret) };
    const plan = exactGatePlan(context);
    const [zoneReadback, tunnelReadback, tunnelConfigurationReadback, dnsReadback, rulesetReadback] = await Promise.all([
      apiRequest(plan.api.zoneLookup, { headers: token }),
      apiRequest(plan.api.tunnel, { headers: token }),
      apiRequest(plan.api.tunnelConfiguration, { headers: token }),
      apiRequest(plan.api.dnsRecord, { headers: token }),
      apiRequest(plan.api.ruleset, { headers: token }),
    ]);
    const cloudflareIdentitySha256 = validateCloudflareIdentity(context, zoneReadback);
    const tunnel = responseJson(tunnelReadback, 'Cloudflare tunnel').result;
    const configurationEnvelope = responseJson(tunnelConfigurationReadback, 'Cloudflare tunnel configuration');
    const configuration = configurationEnvelope?.result?.config;
    const dns = responseJson(dnsReadback, 'Cloudflare DNS route').result;
    const ruleset = responseJson(rulesetReadback, 'Cloudflare WAF ruleset').result;
    const capability = context.executionConfig.gateCapabilities.cloudflareWaf;
    invariant(tunnel?.id === capability.tunnelId
      && dns?.id === capability.dnsRecordId && dns?.name === capability.tunnelRouteHostname
      && dns?.content === `${capability.tunnelId}.cfargotunnel.com`
      && ruleset?.id === capability.rulesetId && ruleset?.phase === capability.wafPhase
      && ruleset?.kind === 'zone',
    'Cloudflare tunnel/DNS/WAF readback did not match the bound staging route');
    invariant(configuration && sha256(canonicalBytes(configuration)) === capability.tunnelConfigurationSha256
      && Array.isArray(configuration.ingress) && configuration.ingress.length === 2
      && configuration.ingress[0]?.hostname === capability.tunnelRouteHostname
      && configuration.ingress[0]?.service === capability.tunnelOrigin
      && !Object.hasOwn(configuration.ingress[1] || {}, 'hostname')
      && configuration.ingress[1]?.service === 'http_status:404',
    'Cloudflare tunnel configuration did not match the exact bound hostname/origin/fallback');
    return Object.freeze({
      cloudflareIdentitySha256,
      tunnelRouteSha256: sha256(canonicalBytes({ tunnel, configuration, dns })),
      rulesetSha256: sha256(canonicalBytes(ruleset)),
    });
  }
  return Object.freeze({});
}

async function productionPreflight(gate, context, dependencies = {}) {
  invariant(gate === context.definition.slug, 'gate preflight identity mismatch');
  const run = dependencies.runTool || runTool;
  const vmIdentitySha256 = deriveColimaVmIdentitySha256(context, run);
  invariant(vmIdentitySha256 === context.manifest.runtime.isolation.vmIdentitySha256,
    'live Colima VM identity did not match the bound rehearsal identity');
  const providerIdentity = ['provider-outage', 'sentry', 'cloudflare-waf'].includes(gate)
    ? await preflightProviderIdentity(context, dependencies) : {};
  return {
    ready: true,
    planSha256: sha256(canonicalBytes(exactGatePlan(context))),
    vmIdentitySha256,
    providerIdentity,
  };
}

async function productionExecute(gate, context, readiness, dependencies = {}) {
  const plan = exactGatePlan(context);
  invariant(readiness?.planSha256 === sha256(canonicalBytes(plan)), `${gate} preflight plan binding changed before execute`);
  const liveVmIdentitySha256 = deriveColimaVmIdentitySha256(
    context, dependencies.runTool || runTool,
  );
  invariant(readiness?.vmIdentitySha256 === context.manifest.runtime.isolation.vmIdentitySha256
    && liveVmIdentitySha256 === readiness.vmIdentitySha256,
  `${gate} Colima VM identity changed between preflight and execute`);
  const executor = dependencies.semanticExecutor || require('./semantic-executor.cjs').executeGate;
  const result = await executor(plan, context, readiness, dependencies);
  if (!result || result.status !== 'PASS') throw new GuardError(`${gate} semantic executor did not produce verified PASS readbacks`);
  return result;
}

function createProductionDriver(context, dependencies = {}) {
  return {
    preflight: (gate, suppliedContext) => productionPreflight(gate, suppliedContext, dependencies),
    execute: (gate, suppliedContext, readiness) => productionExecute(gate, suppliedContext, readiness, dependencies),
  };
}

module.exports = {
  bearer,
  buildProviderApiPlan,
  createProductionDriver,
  deriveColimaVmIdentitySha256,
  exactGatePlan,
  headerValue,
  preflightProviderIdentity,
  productionExecute,
  productionPreflight,
  request,
  responseJson,
  runTool,
  signedR2Head,
  successful,
  validateCloudflareIdentity,
  validateOpenAiIdentity,
  validateOpenAiProject,
  validateSendGridIdentity,
  validateSentryIdentity,
};
