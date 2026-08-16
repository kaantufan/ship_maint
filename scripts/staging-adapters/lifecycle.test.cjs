'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { buildCompositionPlan } = require('./composition.cjs');
const {
  applyAndVerifyDatabaseGrants,
  deriveScannerWriterPasswordHash,
  fixtureSql,
  persistentInventoryDigest,
  recoverRemoteResource,
  runtimeFiles,
} = require('./lifecycle.cjs');
const {
  providerRunMarker,
  sentryEventJournalIdentity,
  sentryReleaseJournalIdentity,
  sentryReleaseVersion,
} = require('./provider-direct-gates.cjs');

const jsonResponse = (status, value) => ({
  status,
  headers: {},
  bytes: Buffer.from(JSON.stringify(value), 'utf8'),
});

function privateFile(root, name, bytes) {
  const file = path.join(root, name);
  fs.writeFileSync(file, bytes, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return file;
}

function sentryRecoveryContext() {
  return {
    args: {
      runId: '20260815T120000Z-recovery',
      sourceSha: 'a'.repeat(40),
    },
    target: {
      cloudflareAccountId: '1'.repeat(32),
      cloudflareParentZone: 'neryth.com',
      sentryOrganization: 'neryth',
      sentryRegion: 'us',
      sentryProject: 'neryth-staging',
      sentryProjectId: '4501234567890123',
      externalProviders: {
        mail: { subuser: 'neryth-staging' },
        ai: { projectId: `proj_${'A'.repeat(20)}` },
        storage: { accountId: '1'.repeat(32) },
      },
    },
    credentials: {
      sentryApiCredential: { secret: Buffer.from(`sntrys_${'A'.repeat(40)}`) },
    },
    executionConfig: { gateCapabilities: { cloudflareWaf: { zoneId: '4'.repeat(32) } } },
  };
}

test('Sentry recovery deletes only an exact project-bound release and rejects cross-project issues', async () => {
  const context = sentryRecoveryContext();
  const releaseVersion = sentryReleaseVersion(context);
  const releaseEntry = {
    kind: 'sentry-release',
    identity: sentryReleaseJournalIdentity(context, releaseVersion),
  };
  const releaseCalls = [];
  await recoverRemoteResource(context, null, releaseEntry, async (_url, options = {}) => {
    const method = options.method || 'GET';
    releaseCalls.push(method);
    if (method === 'DELETE') return jsonResponse(204, {});
    if (releaseCalls.length === 1) {
      return jsonResponse(200, {
        version: releaseVersion,
        projects: [{ id: context.target.sentryProjectId, slug: context.target.sentryProject }],
      });
    }
    return jsonResponse(404, { detail: 'Not found' });
  });
  assert.deepEqual(releaseCalls, ['GET', 'DELETE', 'GET']);

  let consistencyMilliseconds = 0;
  let delayedReadCount = 0;
  let delayedDeleteCount = 0;
  await assert.rejects(() => recoverRemoteResource(
    context,
    null,
    releaseEntry,
    async (_url, options = {}) => {
      if (options.method === 'DELETE') delayedDeleteCount += 1;
      delayedReadCount += 1;
      return delayedReadCount < 3
        ? jsonResponse(404, { detail: 'Not found' })
        : jsonResponse(200, {
          version: releaseVersion,
          projects: [{ id: context.target.sentryProjectId, slug: context.target.sentryProject }],
        });
    },
    {
      monotonicNow: () => consistencyMilliseconds,
      sleep: async (delay) => { consistencyMilliseconds += delay; },
    },
  ), /appeared during the consistency-window absence proof/);
  assert.equal(delayedReadCount, 3);
  assert.equal(delayedDeleteCount, 0,
    'a delayed release must remain journaled instead of being deleted or falsely declared absent');

  const eventId = 'b'.repeat(32);
  const eventEntry = {
    kind: 'sentry-event-issue',
    identity: sentryEventJournalIdentity(context, eventId),
  };
  let eventDeleteCount = 0;
  await assert.rejects(() => recoverRemoteResource(context, null, eventEntry, async (_url, options = {}) => {
    if (options.method === 'DELETE') eventDeleteCount += 1;
    return jsonResponse(200, {
      event: { eventID: eventId },
      groupId: '9001',
      organizationSlug: context.target.sentryOrganization,
      projectSlug: 'foreign-staging',
    });
  }), /event recovery resolution identity changed/);
  assert.equal(eventDeleteCount, 0);
  assert.equal(releaseVersion.endsWith(`-${providerRunMarker(context.args.runId)}`), true);
});

test('runtime files preserve empty previous correlation, bind runtime Sentry and proxy all outage routes', () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'neryth-lifecycle-runtime-'));
  fs.chmodSync(root, 0o700);
  const webhookKey = privateFile(root, 'sendgrid-public-key', Buffer.from('staging-public-key\n'));
  const faultConfig = privateFile(root, 'fault-proxy.json', Buffer.from('{"schemaVersion":1}\n'));
  const mounts = {
    secretsTmpfs: '/run/secrets/neryth', uploadsTarget: '/srv/uploads',
    postgresBootstrapPasswordTarget: '/run/secrets/neryth/postgres-bootstrap',
    postgresInitTarget: '/run/secrets/neryth/postgres-init.sql',
    postgresPasswordTarget: '/run/secrets/neryth/postgres-owner.pgpass',
    databaseAppPasswordTarget: '/run/secrets/neryth/postgres-app.pgpass',
    migrationPasswordTarget: '/run/secrets/neryth/postgres-migration.pgpass',
    providerDatabasePasswordTarget: '/run/secrets/neryth/postgres-provider.pgpass',
    redisConfigTarget: '/run/secrets/neryth/redis.conf',
    backendEnvironmentTarget: '/run/secrets/neryth/backend.env',
    frontendConfigTarget: '/run/secrets/neryth/Caddyfile',
    faultProxyConfigTarget: '/run/secrets/neryth/fault-proxy.json',
  };
  const credentials = new Proxy({}, {
    get: (_target, property) => ({ secret: Buffer.from(`neryth-staging-${String(property)}-secret`) }),
  });
  const context = {
    args: { sourceSha: 'a'.repeat(40) }, credentials,
    applicationConfig: {
      database: {
        databaseName: 'neryth_staging_test', ownerUsername: 'neryth_staging_owner',
        appUsername: 'neryth_staging_app', migrationUsername: 'neryth_staging_migration',
        providerUsername: 'neryth_staging_provider',
      },
      redis: { username: 'neryth-staging-app', database: 7 },
      turnstile: { expectedHostname: 'neryth-staging-test.neryth.com', expectedAction: 'admin-login' },
    },
    target: {
      hostname: 'neryth-staging-test.neryth.com', cloudflareParentZone: 'neryth.com',
      externalProviders: {
        mail: { provider: 'sendgrid', senderAddress: 'gate@staging.neryth.com' },
        ai: { chatModel: 'gpt-4o-mini', embeddingModel: 'text-embedding-3-small' },
        storage: { accountId: '1'.repeat(32), accessKeyId: 'A'.repeat(32), bucket: 'neryth-staging-test', region: 'auto' },
      },
    },
    executionConfig: {
      runtimeMounts: mounts, faultProxy: { config: { path: faultConfig } },
      gateCapabilities: {
        providerOutage: { sendgridWebhookPublicKey: { path: webhookKey } },
        sentry: { runtimeDsn: `https://sentry-public-key@o1.ingest.sentry.io/${'4'.repeat(16)}` },
      },
    },
  };
  const files = runtimeFiles(context);
  const environment = files[mounts.backendEnvironmentTarget].toString('utf8');
  assert.match(environment, /^EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS=''$/m);
  assert.match(environment, /^SENTRY_DSN='https:\/\/sentry-public-key@o1\.ingest\.sentry\.io\/[0-9]{16}'$/m);
  assert.match(environment, /^SMTP_HOST='smtp\.sendgrid\.net'$/m);
  assert.match(environment, /^S3_ENDPOINT='https:\/\/[1]{32}\.r2\.cloudflarestorage\.com'$/m);
  assert.match(environment, /^CLAMAV_HOST='faultProxy'$/m);
  assert.match(environment, /^APP_DOMAIN='neryth\.com'$/m);
  assert.deepEqual(files[mounts.faultProxyConfigTarget], Buffer.from('{"schemaVersion":1}\n'));
});

test('persistent baseline digest binds the declared baseline to live pre/post Docker and Colima inventory', () => {
  const isolation = {
    provider: 'colima', profile: 'neryth-staging', dockerContext: 'colima-neryth-staging',
    targetIp: '127.0.0.1', vmIdentitySha256: '',
  };
  const context = {
    manifest: { runtime: { tools: { docker: { path: '/opt/neryth/bin/docker' } }, isolation } },
    executionConfig: { persistentBaseline: [{
      kind: 'colima-profile', identity: 'neryth-staging',
      identitySha256: require('node:crypto').createHash('sha256').update('neryth-staging').digest('hex'),
    }] },
  };
  const live = { containers: 'container-a', suffix: '' };
  const run = (_executable, args) => {
    if (args.includes('context') && args.includes('inspect')) return {
      stdout: 'unix:///Users/operator/.colima/neryth-staging/docker.sock\n', stderr: '', status: 0,
    };
    if (args.includes('info')) return {
      stdout: '"colima"\n"/var/lib/docker"\n"overlay2"\n"Ubuntu 24.04 LTS"\n"linux"\n"aarch64"\n3\n6442450944\n"29.0.0"\n', stderr: '', status: 0,
    };
    if (args[2] === 'container') return { stdout: `${live.containers}${live.suffix}\n`, stderr: '', status: 0 };
    return { stdout: '', stderr: '', status: 0 };
  };
  const { deriveColimaVmIdentitySha256 } = require('./gate-operations.cjs');
  isolation.vmIdentitySha256 = deriveColimaVmIdentitySha256(context, run);
  const before = persistentInventoryDigest(context, run);
  live.suffix = '-foreign';
  const after = persistentInventoryDigest(context, run);
  assert.notEqual(before, after);
  context.executionConfig.persistentBaseline[0].identity = 'changed-staging-profile';
  const declarationChanged = persistentInventoryDigest(context, run);
  assert.notEqual(after, declarationChanged);
});

test('scanner writer credential is consumed through stdin and only its verified bcrypt hash enters product fixtures', () => {
  const secret = Buffer.from('ScannerFixturePassword0123456789ABCD');
  const bcryptHash = '$2b$12$AAAAAAAAAAAAAAAAAAAAA.O7lYgVZyWqBmXQ2fXz7a1KpTwCMwN1u';
  const context = {
    args: { runId: '20260815T120000Z-scanner' },
    target: { composeProject: 'neryth-staging-test' },
    manifest: { runtime: {
      tools: { docker: { path: '/opt/neryth/bin/docker' } },
      isolation: { dockerContext: 'colima-neryth-staging' },
    } },
    credentials: { scannerWriterCredential: { secret } },
    applicationConfig: {
      scanner: { writerUsername: 'scanner-staging-writer' },
      database: {},
      fixtures: {
        companyId: '11111111-1111-4111-8111-111111111111',
        facilityId: '22222222-2222-4222-8222-222222222222',
        adminUserId: '33333333-3333-4333-8333-333333333333',
        systemId: '44444444-4444-4444-8444-444444444444',
        partId: '55555555-5555-4555-8555-555555555555',
        testDocumentId: '66666666-6666-4666-8666-666666666666',
        workOrderId: '77777777-7777-4777-8777-777777777777',
        maintenanceRecordId: '88888888-8888-4888-8888-888888888888',
      },
      authorization: {
        email: 'admin@staging.invalid', passwordHash: '$2b$12$fixture',
        createdAt: '2026-08-15T12:00:00.000Z', updatedAt: '2026-08-15T12:00:00.000Z',
      },
    },
    executionConfig: { runtimeMounts: { uploadsTarget: '/srv/uploads' } },
  };
  const calls = [];
  const run = (_executable, args, options = {}) => {
    calls.push({ args, input: options.input });
    return { stdout: `${bcryptHash}\n`, stderr: '', status: 0 };
  };
  const derived = deriveScannerWriterPasswordHash(context, run);
  assert.equal(derived, bcryptHash);
  assert.deepEqual(calls[0].input, secret);
  assert.equal(calls[0].args.join(' ').includes(secret.toString('ascii')), false);
  const sql = fixtureSql(context, derived).toString('utf8');
  assert.match(sql, /scanner-staging-writer/);
  assert.ok(sql.includes(bcryptHash));
  assert.equal(sql.includes(secret.toString('ascii')), false);
  assert.throws(() => fixtureSql(context, secret.toString('ascii')), /bcrypt/i);
});

test('composition hardens every container, publishes only UI origins and runs clamd without freshclam', () => {
  const project = 'neryth-staging-test';
  const context = 'colima-neryth-staging';
  const volumes = Object.fromEntries(['postgres', 'redis', 'clamav', 'uploads'].map((name) => [name, `${project}-${name}`]));
  const services = Object.fromEntries(['api', 'frontend', 'postgres', 'redis', 'clamav', 'faultProxy']
    .map((role, index) => [role, { host: '127.0.0.1', port: 24000 + index, protocol: 'tcp' }]));
  const mounts = {
    secretsTmpfs: '/run/secrets/neryth', uploadsTarget: '/srv/uploads',
    postgresBootstrapPasswordTarget: '/run/secrets/neryth/bootstrap', postgresInitTarget: '/run/secrets/neryth/init.sql',
    redisConfigTarget: '/run/secrets/neryth/redis.conf', backendEnvironmentTarget: '/run/secrets/neryth/backend.env',
    frontendConfigTarget: '/run/secrets/neryth/Caddyfile', faultProxyConfigTarget: '/run/secrets/neryth/fault-proxy.json',
  };
  const images = Object.fromEntries(['backend', 'frontend', 'worker', 'postgres', 'redis', 'clamav', 'faultProxy']
    .map((role, index) => [role, `sha256:${String(index + 1).repeat(64)}`]));
  const plan = buildCompositionPlan({
    run: { id: '20260815T120000Z-test' }, target: { targetIp: '127.0.0.1', composeProject: project },
    runtime: { isolation: { provider: 'colima', profile: 'neryth-staging', dockerContext: context, targetIp: '127.0.0.1' } },
  }, {
    services, ownership: { composeProject: project, dockerContext: context, profile: 'neryth-staging', networkName: `${project}-net`, volumes },
  }, {
    sourceSha: 'a'.repeat(40), images,
    baseline: { sourceSha: 'b'.repeat(40), images: { backend: `sha256:${'9'.repeat(64)}` } },
  }, {
    database: { databaseName: 'neryth_staging_test', ownerUsername: 'neryth_staging_owner' },
  }, {
    runtimeMounts: mounts,
    faultProxy: { routes: {
      mail: { upstreamHost: 'smtp.sendgrid.net' }, ai: { upstreamHost: 'api.openai.com' },
      storage: { upstreamHost: `${'1'.repeat(32)}.r2.cloudflarestorage.com` },
    } },
    gateCapabilities: { failedDeploy: { rollbackTransactionId: 'neryth-staging-rollback' } },
  });
  const containers = plan.filter((step) => step.operation.startsWith('container-create-'));
  assert.ok(containers.length >= 10);
  for (const step of containers) {
    assert.ok(step.args.includes('--read-only'), step.operation);
    assert.equal(step.args[step.args.indexOf('--cap-drop') + 1], 'ALL', step.operation);
    assert.equal(step.args[step.args.indexOf('--security-opt') + 1], 'no-new-privileges', step.operation);
  }
  const published = containers.filter((step) => step.args.includes('--publish'))
    .map((step) => step.operation).sort();
  assert.deepEqual(published, ['container-create-api', 'container-create-frontend']);
  const clamav = containers.find((step) => step.operation === 'container-create-clamav');
  assert.equal(clamav.args[clamav.args.indexOf('--entrypoint') + 1], 'clamd');
  assert.ok(clamav.args.includes('--foreground'));
  assert.ok(clamav.args.some((value) => value.includes('dst=/var/lib/clamav,readonly')));
  const faultProxy = containers.find((step) => step.operation === 'container-create-faultProxy');
  assert.ok(faultProxy.args.some((value) => value.includes('uid=10001,gid=10001')));
  assert.ok(!faultProxy.args.some((value) => value.includes('type=bind')));
  const api = containers.find((step) => step.operation === 'container-create-api');
  assert.ok(api.args.includes(images.backend));
  assert.ok(!api.args.includes(`sha256:${'9'.repeat(64)}`));
});

test('database grants use each steady-state PGPASS identity and distinguish permission denial from auth failure', () => {
  const database = {
    databaseName: 'neryth_staging_test', ownerUsername: 'neryth_staging_owner',
    appUsername: 'neryth_staging_app', migrationUsername: 'neryth_staging_migration',
    providerUsername: 'neryth_staging_provider',
  };
  const mounts = {
    postgresPasswordTarget: '/run/secrets/neryth/owner.pgpass',
    databaseAppPasswordTarget: '/run/secrets/neryth/app.pgpass',
    providerDatabasePasswordTarget: '/run/secrets/neryth/provider.pgpass',
  };
  const context = {
    manifest: { runtime: { tools: { docker: { path: '/opt/neryth/bin/docker' } }, isolation: { dockerContext: 'colima-neryth-staging' } } },
    target: { composeProject: 'neryth-staging-test' }, applicationConfig: { database },
    executionConfig: { runtimeMounts: mounts },
  };
  const calls = [];
  const providerTables = [
    'document_embeddings', 'documents', 'email_delivery_events',
    'notification_outbox', 'rag_conversations', 'storage_deletion_outbox', 'users',
  ];
  const expectedProvider = providerTables.flatMap((table) => [`${table}:DELETE`, `${table}:SELECT`]).join(',');
  const run = (_executable, args, options = {}) => {
    const sql = options.input?.toString('utf8') || '';
    calls.push({ args, sql });
    if (sql.includes('information_schema.tables')) return { status: 0, stdout: '0\n', stderr: '' };
    if (sql.includes('information_schema.sequences')) return { status: 0, stdout: '0\n', stderr: '' };
    if (sql.includes('role_table_grants')) return { status: 0, stdout: `${expectedProvider}\n`, stderr: '' };
    if (sql.includes('concat_ws')) return { status: 0, stdout: 'false|false|false|false|false\nfalse|false|false|false|false\n', stderr: '' };
    if (sql.includes('CREATE TABLE') && args.includes(database.appUsername)) return { status: 3, stdout: '', stderr: 'ERROR: permission denied for schema public\n' };
    if (sql.includes('CREATE TABLE') && args.includes(database.providerUsername)) return { status: 3, stdout: '', stderr: 'ERROR: permission denied for schema public\n' };
    if (sql.includes('CREATE ROLE')) return { status: 3, stdout: '', stderr: 'ERROR: permission denied to create role\n' };
    return { status: 0, stdout: '', stderr: '' };
  };
  applyAndVerifyDatabaseGrants(context, run);
  const appDeny = calls.find((call) => call.sql.includes('forbidden_app_ddl'));
  const providerDeny = calls.find((call) => call.sql.includes('forbidden_provider_ddl'));
  const roleDeny = calls.find((call) => call.sql.includes('CREATE ROLE'));
  assert.ok(appDeny.args.includes(`PGPASSFILE=${mounts.databaseAppPasswordTarget}`));
  assert.ok(providerDeny.args.includes(`PGPASSFILE=${mounts.providerDatabasePasswordTarget}`));
  assert.ok(roleDeny.args.includes(`PGPASSFILE=${mounts.databaseAppPasswordTarget}`));
  const authFailure = (_executable, args, options = {}) => {
    const sql = options.input?.toString('utf8') || '';
    if (sql.includes('information_schema.tables')) return { status: 0, stdout: '0\n', stderr: '' };
    if (sql.includes('information_schema.sequences')) return { status: 0, stdout: '0\n', stderr: '' };
    if (sql.includes('role_table_grants')) return { status: 0, stdout: `${expectedProvider}\n`, stderr: '' };
    if (sql.includes('concat_ws')) return { status: 0, stdout: 'false|false|false|false|false\nfalse|false|false|false|false\n', stderr: '' };
    if (sql.includes('CREATE TABLE') || sql.includes('CREATE ROLE')) return { status: 3, stdout: '', stderr: 'FATAL: password authentication failed\n' };
    return { status: 0, stdout: '', stderr: '' };
  };
  assert.throws(() => applyAndVerifyDatabaseGrants(context, authFailure),
    /exact schema-permission failure/);
});
