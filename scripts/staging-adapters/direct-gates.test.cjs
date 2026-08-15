'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  backupRestore,
  failedDeploy,
  forwardFix,
  redisOutage,
  secretRotation,
} = require('./direct-gates.cjs');
const { canonicalBytes, sha256 } = require('../lib/staging-gate-contract.cjs');

const SOURCE = 'a'.repeat(40);
const TARGET = 'b'.repeat(64);

function privateFile(file, bytes) {
  fs.writeFileSync(file, bytes, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return { path: file, sha256: sha256(bytes) };
}

function harness(t, gate) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-direct-gate-'));
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const journal = path.join(root, 'journal.json');
  fs.writeFileSync(journal, canonicalBytes({
    schemaVersion: 1,
    scope: 'neryth-production-like-staging-transaction-journal',
    runId: '20260815T010203Z-direct',
    sourceSha: SOURCE,
    rehearsalManifestSha256: 'c'.repeat(64),
    targetSha256: TARGET,
    phase: 'provisioned',
    status: 'pending-recovery',
    resources: { localObjects: [], remoteObjects: [], productFixtures: [], processGroups: [] },
  }), { mode: 0o600 });
  fs.chmodSync(journal, 0o600);
  const fixtures = {
    companyId: '11111111-1111-4111-8111-111111111111',
    facilityId: '22222222-2222-4222-8222-222222222222',
    adminUserId: '33333333-3333-4333-8333-333333333333',
    systemId: '77777777-7777-4777-8777-777777777777',
    partId: '88888888-8888-4888-8888-888888888888',
    testDocumentId: '44444444-4444-4444-8444-444444444444',
    workOrderId: '55555555-5555-4555-8555-555555555555',
    maintenanceRecordId: '66666666-6666-4666-8666-666666666666',
  };
  return {
    root,
    args: {
      runId: '20260815T010203Z-direct', sourceSha: SOURCE,
      rehearsalManifestSha256: 'c'.repeat(64), targetSha256: TARGET,
    },
    definition: { slug: gate },
    target: { composeProject: 'neryth-staging-direct' },
    manifest: {
      lifecycle: { journalPath: journal },
      signing: {
        privateKeyPath: path.join(root, 'signing-key'),
        allowedSignersPath: path.join(root, 'allowed_signers'),
        signerIdentity: 'neryth-staging-backup',
      },
      runtime: { tools: { sshKeygen: { path: '/opt/neryth/bin/ssh-keygen' } } },
    },
    imageManifest: {
      images: { backend: `sha256:${'1'.repeat(64)}`, frontend: `sha256:${'2'.repeat(64)}` },
      baseline: { sourceSha: 'f'.repeat(40), images: { backend: `sha256:${'8'.repeat(64)}`, frontend: `sha256:${'9'.repeat(64)}` } },
    },
    infrastructure: {
      ownership: {
        networkName: 'neryth-staging-direct-network',
        volumes: { uploads: 'neryth-staging-direct-uploads' },
      },
    },
    applicationConfig: {
      database: {
        databaseName: 'neryth_staging', ownerUsername: 'neryth_staging_owner',
        appUsername: 'neryth_staging_app', migrationUsername: 'neryth_staging_migration',
        providerUsername: 'neryth_staging_provider',
      },
      redis: { username: 'neryth-staging-app', database: 7 },
      http: { apiPort: 24100 },
      fixtures,
    },
    executionConfig: { runtimeMounts: {
      postgresPasswordTarget: '/run/neryth-staging-secrets/postgres-password',
      migrationPasswordTarget: '/run/neryth-staging-secrets/migration-password',
      providerDatabasePasswordTarget: '/run/neryth-staging-secrets/provider-database-password',
      secretsTmpfs: '/run/neryth-staging-secrets',
      uploadsTarget: '/app/uploads',
    } },
    credentials: {
      workloadAuthorizationCredential: { secret: Buffer.from('x'.repeat(64)) },
      rotationCurrentCredential: { secret: Buffer.from('c'.repeat(64)) },
      rotationReplacementCredential: { secret: Buffer.from('r'.repeat(64)) },
    },
  };
}

function journalEntry(context, kind, identity) {
  return {
    kind, identity,
    ownershipSha256: sha256(canonicalBytes({
      runId: context.args.runId, targetSha256: context.args.targetSha256, kind, identity,
    })),
  };
}

test('backup verifies the detached signature and proves the disposable restore database is absent', async (t) => {
  const context = harness(t, 'backup-restore');
  const backupPath = path.join(context.root, 'backup.dump');
  const calls = [];
  const result = await backupRestore({
    database: context.applicationConfig.database,
    capability: { backupArtifactPath: backupPath, restoreDatabaseName: 'neryth_staging_restore' },
  }, context, {}, {
    docker: (args) => ({ status: 0, stdout: args.includes('pg_dump') ? Buffer.from('dump-bytes') : Buffer.alloc(0), stderr: Buffer.alloc(0) }),
    postgres: (_database, sql) => {
      calls.push(sql);
      if (sql.includes('jsonb_build_object')) return { status: 0, stdout: Buffer.from('deterministic-fingerprint\n') };
      if (sql.includes('FROM companies')) return { status: 0, stdout: Buffer.from('8\n') };
      if (sql.includes('FROM pg_database')) return { status: 0, stdout: Buffer.from('0\n') };
      return { status: 0, stdout: Buffer.alloc(0) };
    },
    run: (_executable, args, options = {}) => {
      calls.push(args.join(' '));
      if (args.includes('sign')) fs.writeFileSync(`${backupPath}.sig`, 'signature', { mode: 0o600 });
      if (args.includes('verify')) assert.deepEqual(options.input, Buffer.from('dump-bytes'));
      return { status: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
    },
  });
  assert.equal(result.observations.restoredFixtureCount, 8);
  assert.equal(result.observations.residualFixtureCount, 0);
  assert.ok(calls.some((value) => String(value).includes('-Y verify')));
  assert.ok(calls.some((value) => String(value).includes('FROM pg_database')));
  assert.equal(fs.existsSync(backupPath), false);
});

test('failed deploy replaces the bound API name, observes injected exit 70 and restores exact baseline', async (t) => {
  const context = harness(t, 'failed-deploy');
  const api = 'neryth-staging-direct-neryth-staging-rollback-probe';
  const baseline = `${context.imageManifest.baseline.images.backend}|${context.imageManifest.baseline.sourceSha}`;
  const failure = `70|${context.imageManifest.images.backend}|${SOURCE}|neryth-staging-failure`;
  const calls = [];
  let inspectCount = 0;
  const result = await failedDeploy({ capability: {
    candidateTransactionId: 'neryth-staging-candidate',
    rollbackTransactionId: 'neryth-staging-rollback',
    failureInjectionId: 'neryth-staging-failure',
  } }, context, {}, {
    docker: (args) => {
      calls.push(args);
      if (args[1] === 'inspect' && args.includes('{{.Image}}|{{index .Config.Labels "com.neryth.source-sha"}}')) {
        inspectCount += 1;
        return { status: 0, stdout: Buffer.from(`${baseline}\n`) };
      }
      if (args[1] === 'inspect' && args.some((value) => String(value).includes('.State.ExitCode'))) return { status: 0, stdout: Buffer.from(`${failure}\n`) };
      if (args[1] === 'wait') return { status: 0, stdout: Buffer.from('70\n') };
      return { status: 0, stdout: Buffer.alloc(0) };
    },
    healthProbe: async () => ({ status: 0, bytes: canonicalBytes({ status: 'alive' }) }),
  });
  assert.equal(inspectCount, 2);
  assert.equal(result.observations.rollbackSourceSha, context.imageManifest.baseline.sourceSha);
  const create = calls.find((args) => args[1] === 'create');
  assert.ok(create.includes(context.imageManifest.images.backend));
  assert.ok(create.includes('/bin/sh'));
  assert.ok(calls.some((args) => args.join(' ').includes(`rename ${api} neryth-staging-direct-neryth-staging-rollback`)));
  assert.ok(calls.some((args) => args.join(' ').includes(`rename neryth-staging-direct-neryth-staging-rollback ${api}`)));
});

test('forward fix mutates only a disposable clone and verifies real migration registry and app-role writer', async (t) => {
  const context = harness(t, 'forward-fix');
  const failed = privateFile(path.join(context.root, 'failed.sql'), Buffer.from('partial migration'));
  const repair = privateFile(path.join(context.root, 'repair.sql'), Buffer.from('forward repair'));
  let fingerprints = 0;
  let registryReads = 0;
  const databases = [];
  const sqlSeen = [];
  const result = await forwardFix({
    database: context.applicationConfig.database,
    capability: { failedMigration: failed, repairMigration: repair, recoveryDatabaseName: 'neryth_staging_forward_fix' },
  }, context, {}, {
    docker: (args) => ({ status: 0, stdout: args.includes('pg_dump') ? Buffer.from('clone-dump') : Buffer.alloc(0) }),
    postgres: (database, sql) => {
      databases.push(database); sqlSeen.push(sql.toString());
      if (sql.toString().includes('jsonb_build_object')) {
        fingerprints += 1;
        return { status: 0, stdout: Buffer.from(`schema-${fingerprints}\n`) };
      }
      if (Buffer.isBuffer(sql) && sql.toString() === 'partial migration') return { status: 1, stdout: Buffer.alloc(0) };
      if (sql.toString().includes('finished_at IS NULL')) {
        registryReads += 1;
        return { status: 0, stdout: Buffer.from(registryReads === 1 ? '1\n' : '0\n') };
      }
      if (sql.toString().includes('neryth_staging_forward_fix_probe')) return { status: 0, stdout: Buffer.from(`${context.applicationConfig.fixtures.companyId}:${context.args.runId}\n`) };
      if (sql.toString().includes('FROM pg_database')) return { status: 0, stdout: Buffer.from('0\n') };
      return { status: 0, stdout: Buffer.alloc(0) };
    },
  });
  assert.notEqual(result.observations.schemaBeforeSha256, result.observations.schemaAfterFailureSha256);
  assert.equal(result.observations.pendingMigrationCount, 0);
  assert.ok(databases.includes('neryth_staging_forward_fix'));
  assert.equal(sqlSeen.filter((sql) => sql === 'partial migration').length, 1);
  assert.equal(sqlSeen.filter((sql) => sql === 'forward repair').length, 1);
  assert.ok(sqlSeen.some((sql) => sql.includes('SET ROLE "neryth_staging_app"')));
});

test('Redis outage persists failed malware intent during outage, retries after recovery, drains and deletes exactly once', async (t) => {
  const context = harness(t, 'redis-outage');
  const bytes = Buffer.from('neryth staging redis outage queue probe');
  const workload = privateFile(path.join(context.root, 'workload.json'), canonicalBytes([{
    fileName: 'neryth-staging-redis-probe.txt', fileType: 'text/plain', fileBytesBase64: bytes.toString('base64'),
  }]));
  const id = '77777777-7777-4777-8777-777777777777';
  let deleted = false;
  let redisRunning = true;
  const requests = [];
  const result = await redisOutage({ capability: {
    workload, submitPath: '/api/v1/documents/upload/wo', statusPath: '/api/v1/documents',
  } }, context, {}, {
    docker: (args) => {
      if (args[1] === 'stop') redisRunning = false;
      if (args[1] === 'start') redisRunning = true;
      return { status: 0, stdout: Buffer.from(args[1] === 'inspect' ? `${redisRunning}\n` : '') };
    },
    redis: (args) => ({ status: 0, stdout: Buffer.from(args[0] === 'PING' ? 'PONG\n' : '0\n') }),
    waitFor: async (_label, probe) => {
      const value = await probe();
      assert.ok(value);
      return value;
    },
    request: async (url, options = {}) => {
      requests.push({ url, method: options.method || 'GET' });
      if (url.endsWith('/upload/wo/55555555-5555-4555-8555-555555555555')) return { status: 201, bytes: canonicalBytes({ data: { id, malwareScanStatus: 'FAILED', malwareScanErrorCode: 'QUEUE_UNAVAILABLE' } }), headers: {} };
      if (url.endsWith(`/${id}/malware-scan-retry`)) return { status: 202, bytes: canonicalBytes({ success: true, data: { malwareScanStatus: 'PENDING' } }), headers: {} };
      if (options.method === 'DELETE') { deleted = true; return { status: 200, bytes: canonicalBytes({ success: true }), headers: {} }; }
      if (deleted) return { status: 404, bytes: canonicalBytes({ error: 'not found' }), headers: {} };
      return { status: 200, bytes, headers: {} };
    },
  });
  assert.equal(result.observations.submittedCount, 1);
  assert.equal(result.observations.terminalCount, 1);
  assert.equal(result.observations.duplicateCount, 0);
  assert.ok(requests.some((entry) => entry.url.endsWith('/malware-scan-retry')));
  assert.ok(requests.some((entry) => entry.method === 'DELETE'));
});

test('backup and forward-fix preserve preexisting files and databases before journaling mutations', async (t) => {
  const backupContext = harness(t, 'backup-restore');
  const backupPath = path.join(backupContext.root, 'occupied.dump');
  fs.writeFileSync(backupPath, 'owner-data', { mode: 0o600 });
  await assert.rejects(() => backupRestore({
    database: backupContext.applicationConfig.database,
    capability: { backupArtifactPath: backupPath, restoreDatabaseName: 'neryth_staging_restore' },
  }, backupContext, {}, {}), /already occupied/);
  assert.equal(fs.readFileSync(backupPath, 'utf8'), 'owner-data');

  const forwardContext = harness(t, 'forward-fix');
  const failed = privateFile(path.join(forwardContext.root, 'occupied-failed.sql'), Buffer.from('partial'));
  const repair = privateFile(path.join(forwardContext.root, 'occupied-repair.sql'), Buffer.from('repair'));
  const sql = [];
  await assert.rejects(() => forwardFix({
    database: forwardContext.applicationConfig.database,
    capability: { failedMigration: failed, repairMigration: repair, recoveryDatabaseName: 'neryth_staging_forward_fix' },
  }, forwardContext, {}, {
    postgres: (_database, statement) => {
      sql.push(statement.toString());
      return { status: 0, stdout: Buffer.from('1\n') };
    },
  }), /already exists/);
  assert.equal(sql.some((statement) => statement.includes('DROP DATABASE')), false);
});

test('failed-deploy rename failure restarts the exact baseline API without touching a collision', async (t) => {
  const context = harness(t, 'failed-deploy');
  const calls = [];
  await assert.rejects(() => failedDeploy({ capability: {
    candidateTransactionId: 'neryth-staging-candidate',
    rollbackTransactionId: 'neryth-staging-rollback',
    failureInjectionId: 'neryth-staging-failure',
  } }, context, {}, {
    docker: (args) => {
      calls.push(args);
      if (args[1] === 'ls') return { status: 0, stdout: Buffer.alloc(0) };
      if (args[1] === 'inspect') return { status: 0, stdout: Buffer.from(`${context.imageManifest.baseline.images.backend}|${context.imageManifest.baseline.sourceSha}\n`) };
      if (args[1] === 'rename') throw new Error('forced rename failure');
      return { status: 0, stdout: Buffer.alloc(0) };
    },
  }), /forced rename failure/);
  assert.ok(calls.some((args) => args.join(' ') === 'container start neryth-staging-direct-neryth-staging-rollback-probe'));
});

test('Redis failure recovery restores running state and authenticated PING before retiring outage intent', async (t) => {
  const context = harness(t, 'redis-outage');
  const workload = privateFile(path.join(context.root, 'failure-workload.json'), canonicalBytes([{
    fileName: 'neryth-staging-redis-failure.txt', fileType: 'text/plain', fileBytesBase64: Buffer.from('failure').toString('base64'),
  }]));
  let running = true;
  await assert.rejects(() => redisOutage({ capability: {
    workload, submitPath: '/api/v1/documents/upload/wo', statusPath: '/api/v1/documents',
  } }, context, {}, {
    docker: (args) => {
      if (args[1] === 'stop') running = false;
      if (args[1] === 'start') running = true;
      return { status: 0, stdout: Buffer.from(args[1] === 'inspect' ? `${running}\n` : '') };
    },
    redis: () => ({ status: 0, stdout: Buffer.from('PONG\n') }),
    request: async () => { throw new Error('forced request failure'); },
  }), /forced request failure/);
  assert.equal(running, true);
  const journal = JSON.parse(fs.readFileSync(context.manifest.lifecycle.journalPath, 'utf8'));
  assert.equal(journal.resources.localObjects.some((entry) => entry.kind === 'redis-outage-state'), false);
});

test('secret rotation recreates the API through current, overlap and replacement-only containers', async (t) => {
  const context = harness(t, 'secret-rotation');
  const project = context.target.composeProject;
  const journal = JSON.parse(fs.readFileSync(context.manifest.lifecycle.journalPath, 'utf8'));
  journal.resources.localObjects = ['api', 'rotation-overlap', 'rotation-replacement']
    .map((suffix) => journalEntry(context, 'container', `${project}-${suffix}`));
  fs.writeFileSync(context.manifest.lifecycle.journalPath, canonicalBytes(journal), { mode: 0o600 });
  const states = new Map([
    [`${project}-api`, 'current'],
    [`${project}-rotation-overlap`, 'overlap'],
    [`${project}-rotation-replacement`, 'replacement'],
  ]);
  const docker = (args) => {
    const [kind, operation, ...rest] = args;
    assert.equal(kind, 'container');
    if (operation === 'inspect') {
      const name = rest.at(-1);
      return { status: states.has(name) ? 0 : 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
    }
    if (operation === 'exec') {
      const name = rest.includes('--interactive') ? rest[rest.indexOf('--interactive') + 1] : rest[0];
      const state = states.get(name);
      const isCorrelation = rest.includes('--interactive');
      return { status: 0, stdout: isCorrelation ? canonicalBytes({
        current: state === 'current' || state === 'overlap',
        replacement: state === 'overlap' || state === 'replacement',
      }) : Buffer.alloc(0), stderr: Buffer.alloc(0) };
    }
    if (operation === 'rename') {
      const [from, to] = rest;
      assert.ok(states.has(from)); assert.ok(!states.has(to));
      states.set(to, states.get(from)); states.delete(from);
    } else if (operation === 'rm') {
      states.delete(rest.at(-1));
    }
    return { status: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  };
  const result = await secretRotation({ capability: {
    boundary: 'email-delivery-correlation', containerRole: 'api',
    currentVariable: 'EMAIL_DELIVERY_CORRELATION_SECRET',
    previousVariable: 'EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS',
  } }, context, { ready: true }, { docker });
  assert.equal(result.status, 'PASS');
  assert.equal(states.get(`${project}-api`), 'replacement');
  assert.equal(states.size, 1);
  const after = JSON.parse(fs.readFileSync(context.manifest.lifecycle.journalPath, 'utf8'));
  assert.deepEqual(after.resources.localObjects.map(({ identity }) => identity), [`${project}-api`]);
});
