'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  buildProviderApiPlan,
  parseFixedAdapterArguments,
  runGateWithDriver,
} = require('./adapter-core.cjs');
const {
  deriveColimaVmIdentitySha256,
  preflightProviderIdentity,
  productionExecute,
  productionPreflight,
  signedR2Head,
  validateCloudflareIdentity,
  validateOpenAiIdentity,
  validateOpenAiProject,
  validateSendGridIdentity,
  validateSentryIdentity,
} = require('./gate-operations.cjs');
const {
  buildCompositionPlan,
  runLifecycleWithDriver,
} = require('./lifecycle.cjs');
const { executeGate, validateRelationships } = require('./semantic-executor.cjs');
const { CLEANUP_COUNT_KEYS, GATE_DEFINITIONS } = require('../lib/staging-gate-contract.cjs');

const HEX40 = 'a'.repeat(40);
const HEX64 = 'b'.repeat(64);

function fixedArgs(gate, root) {
  return [
    '--phase', 'execute', '--gate', gate,
    '--run-id', '20260814T120000Z-test', '--source-sha', HEX40,
    '--rehearsal-manifest-sha256', HEX64,
    '--image-manifest-sha256', 'c'.repeat(64),
    '--credential-policy-sha256', 'd'.repeat(64),
    '--adapter-executable-sha256', 'e'.repeat(64),
    '--adapter-config-sha256', 'f'.repeat(64),
    '--target-sha256', '1'.repeat(64),
    '--rehearsal-manifest', path.join(root, 'manifest.json'),
    '--config', path.join(root, 'config.json'),
    '--output', path.join(root, 'evidence.json'),
  ];
}

test('adapter argv is exact, ordered and execute-only', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-staging-adapter-'));
  assert.equal(parseFixedAdapterArguments(fixedArgs('backup-restore', root), 'backup-restore').gate, 'backup-restore');
  assert.throws(() => parseFixedAdapterArguments([...fixedArgs('backup-restore', root), '--endpoint', 'https://evil.invalid'], 'backup-restore'), /exact fixed argument vector/);
  const preflight = fixedArgs('backup-restore', root);
  preflight[1] = 'preflight';
  assert.throws(() => parseFixedAdapterArguments(preflight, 'backup-restore'), /execute/);
});

test('provider API plan is derived only from exact staging identities', () => {
  const target = {
    environment: 'staging', hostname: 'staging-gate.neryth.com', targetIp: '127.0.0.1',
    stateDirectory: '/private/var/tmp/neryth-staging-test', composeProject: 'neryth-staging-test',
    cloudflareParentZone: 'neryth.com', cloudflareAccountId: '1'.repeat(32),
    sentryOrganization: 'neryth', sentryRegion: 'us', sentryProject: 'neryth-staging', sentryProjectId: '4501234567890123',
    externalProviders: {
      mail: { provider: 'sendgrid', accountId: '123456789', subuser: 'neryth-staging-gate', senderAddress: 'gate@staging.neryth.com', testRecipientAddress: 'receipt+staging@example.net', eventWebhookPublicKeySha256: '9'.repeat(64) },
      ai: { provider: 'openai', projectId: `proj_${'A'.repeat(20)}`, projectName: 'neryth-staging', chatModel: 'gpt-4o-mini', embeddingModel: 'text-embedding-3-small' },
      storage: { provider: 'cloudflare-r2', accountId: '1'.repeat(32), accessKeyId: 'A'.repeat(32), bucket: 'neryth-staging-gate', region: 'auto' },
      scanner: { provider: 'clamav', imageDigest: `sha256:${'2'.repeat(64)}`, definitionsDigest: `sha256:${'3'.repeat(64)}`, writerContract: 'document-malware-scan-v1' },
    },
  };
  const zoneId = '4'.repeat(32);
  const plan = buildProviderApiPlan(target, zoneId);
  assert.equal(plan.sendgrid.mail, 'https://api.sendgrid.com/v3/mail/send');
  assert.equal(plan.cloudflare.zoneLookup, `https://api.cloudflare.com/client/v4/zones?account.id=${'1'.repeat(32)}&name=neryth.com`);
  assert.equal(plan.cloudflare.rulesetBase, `https://api.cloudflare.com/client/v4/zones/${zoneId}/rulesets`);
  assert.equal(new URL(`${plan.cloudflare.rulesetBase}/${'5'.repeat(32)}`).pathname,
    `/client/v4/zones/${zoneId}/rulesets/${'5'.repeat(32)}`);
  assert.equal(plan.openai.models, 'https://api.openai.com/v1/models');
  assert.equal(plan.sentry.project, 'https://sentry.io/api/0/projects/neryth/neryth-staging/');
  assert.equal(plan.r2.origin, `https://${'1'.repeat(32)}.r2.cloudflarestorage.com`);
  assert.deepEqual(Object.keys(plan), ['sendgrid', 'cloudflare', 'openai', 'sentry', 'r2']);
  assert.throws(() => buildProviderApiPlan(target), /zone.*identity/i);
  assert.throws(() => buildProviderApiPlan(target, `${zoneId}/rulesets/foreign`), /zone.*identity/i);
});

test('provider preflight validators require exact bounded identity readbacks', () => {
  const mail = {
    provider: 'sendgrid', accountId: '123456789', parentUsername: 'neryth-parent',
    subuser: 'neryth-staging-gate', subuserId: 9876543,
    senderAddress: 'gate@staging.neryth.com', testRecipientAddress: 'receipt+staging@example.net',
    eventWebhookPublicKeySha256: '9'.repeat(64),
  };
  const webhookKey = 'staging-webhook-key';
  mail.eventWebhookPublicKeySha256 = require('node:crypto').createHash('sha256').update(webhookKey).digest('hex');
  const context = { target: {
    hostname: 'staging-gate.neryth.com',
    cloudflareParentZone: 'neryth.com', cloudflareAccountId: '1'.repeat(32),
    sentryOrganization: 'neryth', sentryProject: 'neryth-staging', sentryProjectId: '4501234567890123',
    externalProviders: {
      mail,
      ai: { projectId: `proj_${'A'.repeat(20)}`, projectName: 'neryth-staging', chatModel: 'gpt-4o-mini', embeddingModel: 'text-embedding-3-small' },
      storage: { accountId: '1'.repeat(32), accessKeyId: 'A'.repeat(32), bucket: 'neryth-staging-gate', region: 'auto' },
    },
  }, executionConfig: { gateCapabilities: { providerOutage: {
    sendgridWebhookId: 'webhook-staging-1',
    sendgridWebhookPath: '/api/v1/webhooks/sendgrid',
    sendgridWebhookEvents: ['bounce', 'deferred', 'delivered', 'dropped', 'processed', 'spam_report'],
  } } }, credentials: { r2SecretAccessKeyCredential: { secret: Buffer.from('s'.repeat(64)) } } };
  const response = (value, headers = {}) => ({ status: 200, headers, bytes: Buffer.from(JSON.stringify(value)) });
  const sendgridIdentity = validateSendGridIdentity(context, {
    parent: response({ username: mail.parentUsername }),
    subuser: response([{ id: mail.subuserId, username: mail.subuser }]),
    verifiedSenders: response({ results: [{
      id: 1234, nickname: 'Neryth staging gate', from_email: mail.senderAddress,
      from_name: 'Neryth Staging Gate', verified: true, locked: false,
    }] }),
    webhook: response({ id: 'webhook-staging-1', public_key: webhookKey }),
    settings: response({
      id: 'webhook-staging-1', enabled: true,
      url: 'https://staging-gate.neryth.com/api/v1/webhooks/sendgrid',
      public_key: webhookKey,
      bounce: true, deferred: true, delivered: true, dropped: true, processed: true, spam_report: true,
      click: false, group_resubscribe: false, group_unsubscribe: false, open: false, unsubscribe: false,
    }),
  });
  assert.deepEqual(Object.keys(sendgridIdentity), [
    'parentSha256', 'subuserSha256', 'verifiedSenderSha256', 'webhookSha256', 'settingsSha256',
  ]);
  assert.ok(Object.values(sendgridIdentity).every((value) => /^[0-9a-f]{64}$/.test(value)));
  assert.throws(() => validateSendGridIdentity(context, {
    parent: response({ username: mail.parentUsername }),
    subuser: response([{ id: mail.subuserId, username: mail.subuser }]),
    verifiedSenders: response({ results: [{ verified: true }] }),
    webhook: response({ id: 'webhook-staging-1', public_key: webhookKey }),
    settings: response({}),
  }), /verified sender.*identity/i);
  assert.match(validateOpenAiIdentity(context, response({ object: 'list', data: [{ id: 'gpt-4o-mini' }, { id: 'text-embedding-3-small' }] }, { 'openai-project': context.target.externalProviders.ai.projectId })), /^[0-9a-f]{64}$/);
  assert.match(validateOpenAiProject(context, response({
    id: context.target.externalProviders.ai.projectId,
    object: 'organization.project', name: context.target.externalProviders.ai.projectName,
    created_at: 1, archived_at: null, status: 'active',
  })), /^[0-9a-f]{64}$/);
  assert.match(validateSentryIdentity(context, response({
    id: context.target.sentryProjectId, slug: context.target.sentryProject,
    organization: { slug: context.target.sentryOrganization },
    access: ['event:admin', 'org:read', 'project:read', 'project:releases'],
  })), /^[0-9a-f]{64}$/);
  assert.match(validateCloudflareIdentity(context, response({ success: true, result: [{ name: context.target.cloudflareParentZone, account: { id: context.target.cloudflareAccountId } }] })), /^[0-9a-f]{64}$/);
  assert.throws(() => validateCloudflareIdentity(context, response({ success: true, result: [] })), /exactly one/);
  const signed = signedR2Head(context, new Date('2026-08-14T12:00:00Z'));
  assert.equal(signed.options.method, 'HEAD');
  assert.match(signed.options.headers.authorization, new RegExp(`Credential=${'A'.repeat(32)}/20260814/auto/s3/aws4_request`));
  assert.ok(!signed.options.headers.authorization.includes('s'.repeat(16)));
});

test('provider preflight scopes SendGrid webhook reads to the subuser and OpenAI models to the project', async () => {
  const webhookKey = 'staging-webhook-key';
  const projectId = `proj_${'A'.repeat(20)}`;
  const mail = {
    provider: 'sendgrid', parentUsername: 'neryth-parent', subuser: 'neryth-staging-gate',
    subuserId: 9876543, senderAddress: 'gate@staging.neryth.com',
    testRecipientAddress: 'receipt+staging@example.net',
    eventWebhookPublicKeySha256: require('node:crypto').createHash('sha256').update(webhookKey).digest('hex'),
  };
  const context = {
    definition: { slug: 'provider-outage' },
    target: {
      hostname: 'staging-gate.neryth.com', cloudflareParentZone: 'neryth.com',
      cloudflareAccountId: '1'.repeat(32), sentryOrganization: 'neryth',
      sentryRegion: 'us', sentryProject: 'neryth-staging',
      externalProviders: {
        mail,
        ai: { provider: 'openai', projectId, projectName: 'neryth-staging', chatModel: 'gpt-4o-mini', embeddingModel: 'text-embedding-3-small' },
        storage: { provider: 'cloudflare-r2', accountId: '1'.repeat(32), accessKeyId: 'A'.repeat(32), bucket: 'neryth-staging-gate', region: 'auto' },
        scanner: { provider: 'clamav', imageDigest: `sha256:${'2'.repeat(64)}`, definitionsDigest: `sha256:${'3'.repeat(64)}`, writerContract: 'document-malware-scan-v1' },
      },
    },
    executionConfig: { gateCapabilities: { providerOutage: {
      sendgridWebhookId: 'webhook-staging-1', sendgridWebhookPath: '/api/v1/webhooks/sendgrid',
      sendgridWebhookEvents: ['bounce', 'deferred', 'delivered', 'dropped', 'processed', 'spam_report'],
    }, cloudflareWaf: { zoneId: '4'.repeat(32) } } },
    credentials: {
      sendgridControlPlaneCredential: { secret: Buffer.from('SG.staging-control') },
      openaiAdminReadCredential: { secret: Buffer.from('sk-admin-staging') },
      openaiProjectServiceAccountCredential: { secret: Buffer.from('sk-project-staging') },
      r2SecretAccessKeyCredential: { secret: Buffer.from('r2-staging-secret') },
    },
    credentialPolicy: { digests: [] },
    manifest: { runtime: { tools: { docker: { path: '/opt/neryth/bin/docker' } }, isolation: { dockerContext: 'colima-neryth-staging' } } },
  };
  const calls = [];
  const json = (value, headers = {}) => ({ status: 200, headers, bytes: Buffer.from(JSON.stringify(value)) });
  const request = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith('/v3/user/username')) return json({ username: mail.parentUsername });
    if (url.includes('/v3/subusers?')) return json([{ id: mail.subuserId, username: mail.subuser }]);
    if (url.endsWith('/v3/verified_senders')) return json({ results: [{
      id: 1234, nickname: 'Neryth staging gate', from_email: mail.senderAddress,
      from_name: 'Neryth Staging Gate', verified: true, locked: false,
    }] });
    if (url.includes('/settings/signed/')) return json({ id: 'webhook-staging-1', public_key: webhookKey });
    if (url.includes('/settings/webhook-staging-1')) return json({
      id: 'webhook-staging-1', enabled: true, url: 'https://staging-gate.neryth.com/api/v1/webhooks/sendgrid',
      public_key: webhookKey, bounce: true, click: false, deferred: true, delivered: true,
      dropped: true, group_resubscribe: false, group_unsubscribe: false, open: false,
      processed: true, spam_report: true, unsubscribe: false,
    });
    if (url.includes('/v1/organization/projects/')) return json({
      id: projectId, object: 'organization.project', name: 'neryth-staging',
      created_at: 1, archived_at: null, status: 'active',
    });
    if (url.endsWith('/v1/models')) return json({
      object: 'list', data: [{ id: 'gpt-4o-mini' }, { id: 'text-embedding-3-small' }],
    }, { 'openai-project': projectId });
    if (url.includes('.r2.cloudflarestorage.com/')) return { status: 200, headers: {}, bytes: Buffer.alloc(0) };
    throw new Error(`unexpected request ${url}`);
  };
  await preflightProviderIdentity(context, {
    request, now: () => new Date('2026-08-14T12:00:00Z'),
    runTool: () => ({ stdout: context.target.externalProviders.scanner.imageDigest, stderr: '' }),
  });
  const webhookCalls = calls.filter((call) => call.url.includes('/user/webhooks/event/settings/'));
  assert.equal(webhookCalls.length, 2);
  assert.ok(webhookCalls.every((call) => call.options.headers['on-behalf-of'] === mail.subuser));
  const senderCall = calls.find((call) => call.url.endsWith('/v3/verified_senders'));
  assert.equal(senderCall.options.headers['on-behalf-of'], mail.subuser);
  const modelsCall = calls.find((call) => call.url.endsWith('/v1/models'));
  assert.equal(modelsCall.options.headers['OpenAI-Project'], projectId);
  assert.throws(() => validateOpenAiIdentity(context, json({
    object: 'list', data: [{ id: 'gpt-4o-mini' }, { id: 'text-embedding-3-small' }],
  })), /explicitly bound to the staging project/);
});

test('production preflight rederives the exact live Colima VM identity through the bound Docker CLI', async () => {
  const dockerContext = 'colima-neryth-staging';
  const isolation = {
    provider: 'colima', profile: 'neryth-staging', dockerContext,
    targetIp: '127.0.0.1', vmIdentitySha256: '',
  };
  const calls = [];
  const runTool = (_executable, args) => {
    calls.push(args);
    if (args.includes('context') && args.includes('inspect')) {
      return { stdout: 'unix:///Users/operator/.colima/neryth-staging/docker.sock\n', stderr: '' };
    }
    if (args.includes('info')) {
      return { stdout: '"colima"\n"/var/lib/docker"\n"overlay2"\n"Ubuntu 24.04 LTS"\n"linux"\n"aarch64"\n3\n6442450944\n"29.0.0"\n', stderr: '' };
    }
    throw new Error(`unexpected Docker readback ${args.join(' ')}`);
  };
  const base = {
    definition: { slug: 'backup-restore', key: 'backupRestore' },
    args: { runId: '20260814T120000Z-test', sourceSha: HEX40 },
    target: {
      composeProject: 'neryth-staging-test', cloudflareAccountId: '1'.repeat(32),
      cloudflareParentZone: 'neryth.com', sentryOrganization: 'neryth', sentryRegion: 'us',
      sentryProject: 'neryth-staging', sentryProjectId: '4501234567890123',
      externalProviders: {
        mail: { subuser: 'neryth-staging-gate' },
        ai: { projectId: `proj_${'A'.repeat(20)}` },
        storage: { accountId: '1'.repeat(32) },
      },
    },
    manifest: {
      image: { manifestPath: '/private/var/tmp/neryth-image.json' },
      runtime: { tools: { docker: { path: '/opt/neryth/bin/docker' } }, isolation },
    },
    applicationConfig: {
      database: { databaseName: 'neryth_staging_test' }, redis: {}, http: {}, fixtures: {},
    },
    executionConfig: { gateCapabilities: {
      backupRestore: { restoreDatabaseName: 'neryth_staging_restore' },
      cloudflareWaf: { zoneId: '4'.repeat(32) },
    } },
    infrastructure: { services: { clamav: { port: 3310 } } },
  };
  isolation.vmIdentitySha256 = deriveColimaVmIdentitySha256(base, runTool);
  const readiness = await productionPreflight('backup-restore', base, { runTool });
  assert.equal(readiness.vmIdentitySha256, isolation.vmIdentitySha256);
  assert.equal(calls.filter((args) => args.includes('context') && args.includes('inspect')).length, 2);
  assert.deepEqual(await productionExecute('backup-restore', base, readiness, {
    runTool,
    semanticExecutor: async () => ({ status: 'PASS' }),
  }), { status: 'PASS' });
  assert.equal(calls.filter((args) => args.includes('context') && args.includes('inspect')).length, 3);
  const driftedRunTool = (executable, args) => {
    const result = runTool(executable, args);
    return args.includes('info')
      ? { ...result, stdout: result.stdout.replace('"29.0.0"', '"29.0.1"') }
      : result;
  };
  await assert.rejects(() => productionExecute('backup-restore', base, readiness, {
    runTool: driftedRunTool,
    semanticExecutor: async () => ({ status: 'PASS' }),
  }), /Colima VM identity changed between preflight and execute/);
  const changed = { ...base, manifest: { runtime: { ...base.manifest.runtime,
    isolation: { ...isolation, vmIdentitySha256: '0'.repeat(64) } } } };
  await assert.rejects(() => productionPreflight('backup-restore', changed, { runTool }),
    /Colima VM identity.*bound/i);
});

test('all eight gates are implemented behind deterministic fail-closed drivers', async () => {
  const calls = [];
  const driver = {
    preflight: async (gate) => { calls.push(`preflight:${gate}`); return { ready: true }; },
    execute: async (gate) => { calls.push(`execute:${gate}`); return { status: 'PASS', assertions: {}, observations: {}, cleanup: {} }; },
  };
  for (const gate of ['backup-restore', 'failed-deploy', 'forward-fix', 'redis-outage', 'provider-outage', 'secret-rotation', 'sentry', 'cloudflare-waf']) {
    assert.equal((await runGateWithDriver(gate, {}, driver)).status, 'PASS');
  }
  assert.equal(calls.length, 16);
  await assert.rejects(
    () => runGateWithDriver('sentry', {}, {
      preflight: async () => ({ ready: false }), execute: async () => ({ status: 'PASS' }),
    }),
    (error) => error?.exitCode === 78 && /exact staging identities or API preconditions/.test(error.message),
  );
});

test('composition is loopback-only and lifecycle restores owned inventory', async () => {
  const manifest = {
    run: { id: '20260814T120000Z-test' },
    target: { targetIp: '127.0.0.1', composeProject: 'neryth-staging-test' },
    runtime: { isolation: { provider: 'colima', profile: 'neryth-staging-test', dockerContext: 'colima-neryth-staging-test', targetIp: '127.0.0.1' } },
  };
  const infrastructure = {
    services: Object.fromEntries(['api', 'frontend', 'postgres', 'redis', 'clamav', 'faultProxy'].map((role, index) => [role, { host: '127.0.0.1', port: 21000 + index, protocol: 'tcp' }])),
    ownership: { composeProject: 'neryth-staging-test', dockerContext: 'colima-neryth-staging-test', profile: 'neryth-staging-test', networkName: 'neryth-staging-test-net', volumes: { postgres: 'neryth-staging-test-postgres', redis: 'neryth-staging-test-redis', clamav: 'neryth-staging-test-clamav', uploads: 'neryth-staging-test-uploads' } },
  };
  const applicationConfig = { database: { databaseName: 'neryth_staging_test', ownerUsername: 'neryth_staging_owner' } };
  const executionConfig = {
    runtimeMounts: {
      secretsTmpfs: '/run/secrets/neryth', uploadsTarget: '/srv/uploads',
      postgresBootstrapPasswordTarget: '/run/secrets/neryth/postgres-bootstrap',
      databaseAppPasswordTarget: '/run/secrets/neryth/database-app-password',
      postgresInitTarget: '/run/secrets/neryth/postgres-init.sql',
      redisConfigTarget: '/run/secrets/neryth/redis.conf',
      backendEnvironmentTarget: '/run/secrets/neryth/backend.env',
      frontendConfigTarget: '/run/secrets/neryth/Caddyfile',
      faultProxyConfigTarget: '/run/secrets/neryth/fault-proxy.json',
    },
    faultProxy: {
      config: { path: '/private/var/tmp/neryth-staging-test/fault-proxy.json' },
      routes: {
        mail: { upstreamHost: 'mail-fault.staging.internal' },
        ai: { upstreamHost: 'ai-fault.staging.internal' },
        storage: { upstreamHost: 'storage-fault.staging.internal' },
      },
    },
    gateCapabilities: { failedDeploy: { rollbackTransactionId: 'neryth-staging-rollback' } },
  };
  const imageManifest = {
    sourceSha: HEX40,
    images: { backend: `sha256:${'1'.repeat(64)}`, frontend: `sha256:${'2'.repeat(64)}`, worker: `sha256:${'3'.repeat(64)}`, postgres: `sha256:${'4'.repeat(64)}`, redis: `sha256:${'5'.repeat(64)}`, clamav: `sha256:${'6'.repeat(64)}`, faultProxy: `sha256:${'7'.repeat(64)}` },
    baseline: { sourceSha: 'c'.repeat(40), images: { backend: `sha256:${'8'.repeat(64)}` } },
  };
  const plan = buildCompositionPlan(manifest, infrastructure, imageManifest, applicationConfig, executionConfig);
  assert.ok(plan.every((step) => !JSON.stringify(step).includes('0.0.0.0')));
  assert.ok(plan.every((step) => step.args.includes('--context') && step.args.includes('colima-neryth-staging-test')));
  assert.equal(plan.find((step) => step.operation === 'container-create-postgres').args.includes('--publish'), false);
  assert.ok(plan.find((step) => step.operation === 'container-create-api').args.includes('127.0.0.1:21000:3001'));
  assert.ok(plan.find((step) => step.operation === 'container-create-frontend').args.includes('127.0.0.1:21001:80'));
  assert.equal(plan.find((step) => step.operation === 'container-create-worker').args.includes('--publish'), false);

  const phases = [];
  const lifecycle = await runLifecycleWithDriver('finalize', { inventorySha256: '8'.repeat(64) }, {
    cleanup: async () => { phases.push('cleanup'); return { counts: { journalPendingCount: 0, localObjectCount: 0, remoteObjectCount: 0, productFixtureCount: 0, liveProcessGroupCount: 0 }, inventorySha256: '8'.repeat(64) }; },
  });
  assert.equal(lifecycle.beforeInventorySha256, lifecycle.afterInventorySha256);
  assert.deepEqual(phases, ['cleanup']);
});

test('semantic executor delegates to direct execution and validates current semantic readbacks', async () => {
  assert.equal(typeof validateRelationships, 'function');
  const definition = GATE_DEFINITIONS.find((candidate) => candidate.slug === 'backup-restore');
  const inventorySha256 = '4'.repeat(64);
  const observations = {
    backupArtifactSha256: '1'.repeat(64),
    backupSignatureSha256: '2'.repeat(64),
    sourceInventorySha256: inventorySha256,
    restoredInventorySha256: inventorySha256,
    restoredFixtureCount: 1,
    residualFixtureCount: 0,
  };
  const cleanup = Object.fromEntries(CLEANUP_COUNT_KEYS.map((key) => [key, 0]));
  const context = { definition, args: { sourceSha: HEX40 }, target: {} };
  const directGateRunner = async () => ({ status: 'PASS', observations, cleanup });
  const result = await executeGate({ gate: definition.slug }, context, { ready: true }, { directGateRunner });
  assert.equal(result.status, 'PASS');
  assert.deepEqual(result.observations, observations);
  assert.deepEqual(result.cleanup, cleanup);
  assert.deepEqual(result.assertions, Object.fromEntries(definition.assertions.map((key) => [key, true])));
  await assert.rejects(
    () => executeGate({ gate: definition.slug }, context, { ready: true }, {
      directGateRunner: async () => ({ status: 'FAIL', observations, cleanup }),
    }),
    /direct semantic operation did not PASS/,
  );
});
