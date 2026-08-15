'use strict';

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const { spawnSync } = require('node:child_process');
const { createHmac } = require('node:crypto');

const {
  CLEANUP_COUNT_KEYS,
  GuardError,
  canonicalBytes,
  hasExactKeys,
  invariant,
  readBoundFile,
  sha256,
  writeExclusivePrivateFile,
} = require('../lib/staging-gate-contract.cjs');
const {
  readTransactionJournal,
  replaceBoundPrivateJson,
} = require('../lib/staging-transaction-journal.cjs');
const providerDirectGates = require('./provider-direct-gates.cjs');

const ZERO_CLEANUP = Object.freeze(Object.fromEntries(CLEANUP_COUNT_KEYS.map((key) => [key, 0])));
const MAX_BYTES = 16 * 1024 * 1024;

function run(executable, args, { input = null, allowedStatuses = [0], timeoutMs = 120_000 } = {}) {
  const result = spawnSync(executable, args, {
    input, encoding: null, timeout: timeoutMs, maxBuffer: MAX_BYTES,
    env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (result.error || !allowedStatuses.includes(result.status)) {
    throw new GuardError(`direct operation failed closed: ${result.status ?? result.error?.code}`);
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function docker(context, args, options) {
  return run(context.manifest.runtime.tools.docker.path, [
    '--context', context.manifest.runtime.isolation.dockerContext, ...args,
  ], options);
}

function request(url, { method = 'GET', headers = {}, body = null, timeoutMs = 60_000 } = {}) {
  const parsed = new URL(url);
  invariant((parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1') || parsed.protocol === 'https:',
    'direct gate request must use loopback HTTP or HTTPS');
  const client = parsed.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const call = client.request({
      protocol: parsed.protocol, hostname: parsed.hostname, port: parsed.port || undefined,
      path: `${parsed.pathname}${parsed.search}`, method, headers, timeout: timeoutMs,
    }, (response) => {
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BYTES) call.destroy(new GuardError('direct gate response exceeded its byte bound'));
        else chunks.push(chunk);
      });
      response.once('end', () => resolve({ status: response.statusCode, headers: response.headers, bytes: Buffer.concat(chunks) }));
    });
    call.once('timeout', () => call.destroy(new GuardError('direct gate request timed out')));
    call.once('error', reject);
    if (body) call.write(body);
    call.end();
  });
}

function json(response, statuses, label) {
  invariant(statuses.includes(response?.status), `${label} returned HTTP ${response?.status ?? 'none'}`);
  try { return JSON.parse(response.bytes.toString('utf8')); } catch { throw new GuardError(`${label} returned invalid JSON`); }
}

async function waitFor(label, probe, {
  timeoutMs = 120_000,
  intervalMs = 1_000,
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
} = {}) {
  const started = Date.now();
  while (Date.now() - started <= timeoutMs) {
    const value = await probe();
    if (value) return value;
    await sleep(intervalMs);
  }
  throw new GuardError(`${label} timed out`);
}

function multipartDocument(item, boundary) {
  invariant(item && Object.keys(item).join('\0') === 'fileName\0fileType\0fileBytesBase64'
    && /^neryth-staging-[a-z0-9._-]{1,96}$/.test(item.fileName)
    && item.fileType === 'text/plain'
    && typeof item.fileBytesBase64 === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(item.fileBytesBase64),
  'Redis durable document workload item is invalid');
  const bytes = Buffer.from(item.fileBytesBase64, 'base64');
  invariant(bytes.length > 0 && bytes.length <= 1024 * 1024
    && bytes.toString('base64') === item.fileBytesBase64,
  'Redis durable document workload bytes are invalid');
  return Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${item.fileName}"\r\nContent-Type: ${item.fileType}\r\n\r\n`),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
}

function container(context, role) {
  return `${context.target.composeProject}-${role}`;
}

function postgresAs(context, database, sql, {
  allowedStatuses = [0],
  username = context.applicationConfig.database.ownerUsername,
  passwordTarget = context.executionConfig.runtimeMounts.postgresPasswordTarget,
} = {}) {
  const result = docker(context, [
    'container', 'exec', '--interactive', '--env', `PGPASSFILE=${passwordTarget}`,
    container(context, 'postgres'), 'psql', '-X', '--no-psqlrc', '--set', 'ON_ERROR_STOP=1',
    '--tuples-only', '--no-align', '--username', username, '--dbname', database,
  ], { input: Buffer.from(sql), allowedStatuses });
  return result;
}

function postgres(context, database, sql, options = {}) {
  return postgresAs(context, database, sql, options);
}

function redis(context, args, { allowedStatuses = [0] } = {}) {
  return docker(context, [
    'container', 'exec', '--interactive', container(context, 'redis'), '/bin/sh', '-ceu',
    'IFS= read -r REDISCLI_AUTH; export REDISCLI_AUTH; exec redis-cli "$@"',
    'neryth-redis-probe', '--user', context.applicationConfig.redis.username,
    '--no-auth-warning', '--raw', '-n', String(context.applicationConfig.redis.database), ...args,
  ], {
    input: Buffer.concat([context.credentials.redisAclCredential.secret, Buffer.from('\n')]),
    allowedStatuses,
  });
}

function boundedId(value, label) {
  invariant(typeof value === 'string' && /^[A-Za-z0-9@+._:-]{1,253}$/.test(value), `${label} is invalid`);
  return value.replaceAll("'", "''");
}

function boundedStorageKey(value, label) {
  invariant(typeof value === 'string' && value.length > 0 && value.length <= 1024
    && /^[A-Za-z0-9/_.:@+-]+$/.test(value) && !value.includes('..')
    && !value.includes('//'), `${label} is invalid`);
  return value;
}

function providerDatabase(context, queryId, params) {
  invariant(params && typeof params === 'object' && !Array.isArray(params),
    'provider database parameters are invalid');
  const companyId = boundedId(params.companyId, 'provider company ID');
  const queries = {
    'provider-mail-status': () => {
      const recipientId = boundedId(params.recipientId, 'provider recipient ID');
      const email = boundedId(params.email, 'provider recipient email');
      return `SELECT json_build_object(
        'outageCount', count(*) FILTER (WHERE o.status IN ('PENDING','PROCESSING','FAILED','QUARANTINED') OR o."deliveryStatus" IN ('DEFERRED','SUBMISSION_UNKNOWN')),
        'recoveryCount', count(*) FILTER (WHERE o.status='SENT' OR o."deliveryStatus" IN ('SMTP_ACCEPTED','PROVIDER_DELIVERED','CONFIRMED')),
        'readbackRows', COALESCE(json_agg(json_build_array(o.id,o.status,o."deliveryStatus") ORDER BY o.id),'[]'::json)
      )::text FROM notification_outbox o
      WHERE o."companyId"='${companyId}' AND o."recipientId"='${recipientId}'
        AND lower(o."recipientEmailSnapshot")=lower('${email}');\n`;
    },
    'provider-document-status': () => {
      const documentId = boundedId(params.documentId, 'provider document ID');
      return `SELECT json_build_object(
        'malwareScanStatus', d."malwareScanStatus", 'ragStatus', d."ragStatus",
        'storageKey', d."filePath",
        'ragChunkCount', (SELECT count(*) FROM document_embeddings e WHERE e."companyId"=d."companyId" AND e."documentId"=d.id),
        'scannedSha256Matches', d."malwareScanStatus"='CLEAN' AND d."scannedSha256"=d."contentSha256"
      )::text FROM documents d WHERE d.id='${documentId}' AND d."companyId"='${companyId}' AND d."facilityId"='${boundedId(params.facilityId, 'provider facility ID')}';\n`;
    },
    'provider-cleanup': () => {
      const invitedUserId = params.invitedUserId ? boundedId(params.invitedUserId, 'provider invited user ID') : null;
      const documentIds = Array.isArray(params.documentIds) ? params.documentIds.map((id) => boundedId(id, 'provider document ID')) : [];
      const storageKeys = Array.isArray(params.storageKeys) ? params.storageKeys.map((key) => boundedStorageKey(key, 'provider storage key')) : [];
      const conversationId = params.conversationId ? boundedId(params.conversationId, 'provider conversation ID') : null;
      invariant(documentIds.length <= 3 && storageKeys.length <= 3
        && (documentIds.length === 0 || storageKeys.length >= documentIds.length),
      'provider cleanup storage-key inventory is incomplete or unbounded');
      const idsSql = documentIds.length ? documentIds.map((id) => `'${id}'`).join(',') : "''";
      const keysSql = storageKeys.length ? storageKeys.map((key) => `'${key}'`).join(',') : "''";
      return `BEGIN;
      ${conversationId ? `DELETE FROM rag_conversations WHERE "companyId"='${companyId}' AND id='${conversationId}';` : ''}
      ${invitedUserId ? `DELETE FROM email_delivery_events WHERE "companyId"='${companyId}' AND "outboxId" IN (SELECT id FROM notification_outbox WHERE "companyId"='${companyId}' AND "recipientId"='${invitedUserId}');\nDELETE FROM notification_outbox WHERE "companyId"='${companyId}' AND "recipientId"='${invitedUserId}';\nDELETE FROM users WHERE "companyId"='${companyId}' AND id='${invitedUserId}';` : ''}
      COMMIT;
      SELECT json_build_object('residualCount',
        (SELECT count(*) FROM documents WHERE "companyId"='${companyId}' AND id IN (${idsSql}))
        + (SELECT count(*) FROM storage_deletion_outbox WHERE "companyId"='${companyId}' AND "objectKey" IN (${keysSql}))
        + ${conversationId ? `(SELECT count(*) FROM rag_conversations WHERE "companyId"='${companyId}' AND id='${conversationId}')` : '0'}
        + ${invitedUserId ? `(SELECT count(*) FROM users WHERE "companyId"='${companyId}' AND id='${invitedUserId}') + (SELECT count(*) FROM notification_outbox WHERE "companyId"='${companyId}' AND "recipientId"='${invitedUserId}') + (SELECT count(*) FROM email_delivery_events WHERE "companyId"='${companyId}' AND "outboxId" IN (SELECT id FROM notification_outbox WHERE "companyId"='${companyId}' AND "recipientId"='${invitedUserId}'))` : '0'}
      )::text;\n`;
    },
    'provider-recovery-discover': () => {
      const runId = boundedId(params.runId, 'provider recovery run ID');
      const facilityId = boundedId(params.facilityId, 'provider recovery facility ID');
      const workOrderId = boundedId(params.workOrderId, 'provider recovery work-order ID');
      const adminUserId = boundedId(params.adminUserId, 'provider recovery admin user ID');
      const recipientEmail = boundedId(params.recipientEmail, 'provider recovery recipient email');
      const marker = providerDirectGates.providerRunMarker(runId);
      return `SELECT json_build_object(
        'documentIds', COALESCE((SELECT json_agg(id ORDER BY id) FROM documents WHERE "companyId"='${companyId}' AND "facilityId"='${facilityId}' AND "workOrderId"='${workOrderId}' AND "fileName" LIKE 'neryth-staging-${marker}-%'),'[]'::json),
        'storageKeys', COALESCE((SELECT json_agg("objectKey" ORDER BY "objectKey") FROM (SELECT "filePath" AS "objectKey" FROM documents WHERE "companyId"='${companyId}' AND "facilityId"='${facilityId}' AND "workOrderId"='${workOrderId}' AND "fileName" LIKE 'neryth-staging-${marker}-%' UNION SELECT "objectKey" FROM storage_deletion_outbox WHERE "companyId"='${companyId}' AND "objectKey" LIKE '%neryth-staging-${marker}-%') keys),'[]'::json),
        'invitedUserIds', COALESCE((SELECT json_agg(id ORDER BY id) FROM users WHERE "companyId"='${companyId}' AND name='Neryth Staging ${runId}' AND lower(email)=lower('${recipientEmail}')),'[]'::json),
        'conversationIds', COALESCE((SELECT json_agg(id ORDER BY id) FROM rag_conversations WHERE "companyId"='${companyId}' AND "facilityId"='${facilityId}' AND "userId"='${adminUserId}' AND messages::text LIKE '%${marker}%'),'[]'::json)
      )::text;\n`;
    },
  };
  invariant(Object.hasOwn(queries, queryId), 'provider database query ID is not allowlisted');
  const output = postgresAs(context, context.applicationConfig.database.databaseName, queries[queryId](), {
    username: context.applicationConfig.database.providerUsername,
    passwordTarget: context.executionConfig.runtimeMounts.providerDatabasePasswordTarget,
  }).stdout.toString().trim().split('\n').filter(Boolean).at(-1);
  let value;
  try { value = JSON.parse(output); } catch { throw new GuardError(`provider database ${queryId} returned invalid JSON`); }
  if (queryId === 'provider-mail-status') {
    value.readbackSha256 = sha256(canonicalBytes(value.readbackRows));
    delete value.readbackRows;
  }
  return Object.freeze(value);
}

function deterministicDatabaseFingerprintSql(fixtures) {
  return `SELECT jsonb_build_object(
  'catalog', (SELECT COALESCE(jsonb_agg(jsonb_build_array(n.nspname,c.relname,a.attname,a.atttypid::text,a.attnotnull) ORDER BY n.nspname,c.relname,a.attnum),'[]'::jsonb)
    FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE a.attnum>0 AND NOT a.attisdropped AND n.nspname NOT IN ('pg_catalog','information_schema')),
  'fixtures', jsonb_build_object(
    'company',(SELECT count(*) FROM companies WHERE id='${fixtures.companyId}'),
    'facility',(SELECT count(*) FROM facilities WHERE id='${fixtures.facilityId}'),
    'admin',(SELECT count(*) FROM users WHERE id='${fixtures.adminUserId}'),
    'system',(SELECT count(*) FROM systems WHERE id='${fixtures.systemId}'),
    'part',(SELECT count(*) FROM parts WHERE id='${fixtures.partId}'),
    'document',(SELECT count(*) FROM documents WHERE id='${fixtures.testDocumentId}'),
    'workOrder',(SELECT count(*) FROM work_orders WHERE id='${fixtures.workOrderId}'),
    'maintenanceRecord',(SELECT count(*) FROM maintenance_records WHERE id='${fixtures.maintenanceRecordId}')
  )
)::text;\n`;
}

function fixtureCountSql(fixtures) {
  return `SELECT (SELECT count(*) FROM companies WHERE id='${fixtures.companyId}')+(SELECT count(*) FROM facilities WHERE id='${fixtures.facilityId}')+(SELECT count(*) FROM users WHERE id='${fixtures.adminUserId}')+(SELECT count(*) FROM systems WHERE id='${fixtures.systemId}')+(SELECT count(*) FROM parts WHERE id='${fixtures.partId}')+(SELECT count(*) FROM documents WHERE id='${fixtures.testDocumentId}')+(SELECT count(*) FROM work_orders WHERE id='${fixtures.workOrderId}')+(SELECT count(*) FROM maintenance_records WHERE id='${fixtures.maintenanceRecordId}');\n`;
}

function databaseOwnershipComment(context, kind) {
  invariant(['backup-restore', 'forward-fix'].includes(kind),
    'database ownership comment kind is invalid');
  return `neryth-staging:${context.args.runId}:${context.args.targetSha256}:${kind}`;
}

function journalBinding(context) {
  return readTransactionJournal(context.manifest.lifecycle.journalPath, {
    runId: context.args.runId,
    sourceSha: context.args.sourceSha,
    rehearsalManifestSha256: context.args.rehearsalManifestSha256,
    targetSha256: context.args.targetSha256,
  });
}

function ownedEntry(context, kind, identity) {
  return {
    kind,
    identity,
    ownershipSha256: sha256(canonicalBytes({
      runId: context.args.runId,
      targetSha256: context.args.targetSha256,
      gate: context.definition.slug,
      kind,
      identity,
    })),
  };
}

function updateOwnedResource(context, collection, entry, operation) {
  invariant(['localObjects', 'remoteObjects', 'productFixtures'].includes(collection),
    'direct gate journal collection is invalid');
  const binding = journalBinding(context);
  const entries = binding.value.resources[collection];
  const matches = entries.filter((item) => item.kind === entry.kind && item.identity === entry.identity);
  if (operation === 'add') invariant(matches.length === 0, 'direct gate resource is already journaled');
  else invariant(matches.length === 1 && matches[0].ownershipSha256 === entry.ownershipSha256,
    'direct gate cleanup resource does not match its journal fence');
  const nextEntries = operation === 'add' ? [...entries, entry]
    : entries.filter((item) => !(item.kind === entry.kind && item.identity === entry.identity));
  const value = {
    ...binding.value,
    phase: 'executing',
    resources: { ...binding.value.resources, [collection]: nextEntries },
  };
  return replaceBoundPrivateJson(binding, value, 'staging transaction journal');
}

function assertOwnedResourcesRemoved(context, owned) {
  const binding = journalBinding(context);
  for (const { collection, entry } of owned) {
    invariant(!binding.value.resources[collection].some((item) => (
      item.kind === entry.kind && item.identity === entry.identity
    )), 'direct gate journal still contains a cleaned resource');
  }
  return { ...ZERO_CLEANUP };
}

function registerOwned(context, collection, kind, identity, owned) {
  const entry = ownedEntry(context, kind, identity);
  updateOwnedResource(context, collection, entry, 'add');
  owned.push({ collection, entry });
  return entry;
}

function unregisterOwned(context, item) {
  updateOwnedResource(context, item.collection, item.entry, 'remove');
}

function readPrivateArtifact(binding, label = 'direct gate artifact') {
  invariant(binding && typeof binding.path === 'string' && /^[0-9a-f]{64}$/.test(binding.sha256),
    `${label} binding is invalid`);
  const loaded = readBoundFile(binding.path, { label, maxBytes: MAX_BYTES, mode: 0o600 });
  invariant(loaded.sha256 === binding.sha256, `${label} hash changed`);
  return loaded;
}

function buildProviderOperations(context, dependencies = {}) {
  const owned = [];
  return Object.freeze({
    request: dependencies.request || request,
    docker: dependencies.docker || ((args, options) => docker(context, args, options)),
    database: dependencies.database || ((queryId, params) => providerDatabase(context, queryId, params)),
    waitFor: dependencies.waitFor || waitFor,
    now: dependencies.now || (() => new Date()),
    monotonicNow: dependencies.monotonicNow
      || (() => Number(process.hrtime.bigint() / 1_000_000n)),
    sleep: dependencies.sleep || ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))),
    readArtifact: dependencies.readArtifact || ((binding) => readPrivateArtifact(binding, 'provider bound artifact')),
    registerResource: dependencies.registerResource || ((collection, kind, identity) => {
      registerOwned(context, collection, kind, identity, owned);
      return owned.at(-1);
    }),
    unregisterResource: dependencies.unregisterResource || ((handle) => {
      invariant(handle && typeof handle === 'object' && owned.includes(handle),
        'provider resource journal handle is not owned by this gate');
      unregisterOwned(context, handle);
      owned.splice(owned.indexOf(handle), 1);
    }),
  });
}

async function backupRestore(plan, context, _readiness, ops = {}) {
  const D = ops.docker || ((args, options) => docker(context, args, options));
  const P = ops.postgres || ((database, sql, options) => postgres(context, database, sql, options));
  const R = ops.run || run;
  const db = plan.database.databaseName;
  const restore = plan.capability.restoreDatabaseName;
  const owned = [];
  invariant(!fs.existsSync(plan.capability.backupArtifactPath)
    && !fs.existsSync(`${plan.capability.backupArtifactPath}.sig`),
  'backup artifact or signature path is already occupied');
  const restoreBefore = Number(P('postgres', `SELECT count(*) FROM pg_database WHERE datname='${restore}';\n`).stdout.toString().trim());
  invariant(restoreBefore === 0, 'restore database already exists and is not run-owned');
  const backupEntry = registerOwned(context, 'localObjects', 'backup-artifact', plan.capability.backupArtifactPath, owned);
  const restoreEntry = registerOwned(context, 'localObjects', 'postgres-database', restore, owned);
  const before = P(db, deterministicDatabaseFingerprintSql(context.applicationConfig.fixtures)).stdout;
  const dump = D([
    'container', 'exec', '--env', `PGPASSFILE=${context.executionConfig.runtimeMounts.postgresPasswordTarget}`,
    container(context, 'postgres'), 'pg_dump', '--format=custom', '--no-owner', '--no-acl',
    '--username', plan.database.ownerUsername, '--dbname', db,
  ]).stdout;
  const backup = writeExclusivePrivateFile(plan.capability.backupArtifactPath, dump, 'staging backup artifact');
  R(context.manifest.runtime.tools.sshKeygen.path, [
    '-Y', 'sign', '-f', context.manifest.signing.privateKeyPath,
    '-n', 'neryth-staging-backup', backup.path,
  ]);
  const signaturePath = `${backup.path}.sig`;
  fs.chmodSync(signaturePath, 0o600);
  const signatureEntry = registerOwned(context, 'localObjects', 'backup-signature', signaturePath, owned);
  const signature = readBoundFile(signaturePath, { label: 'staging backup signature', maxBytes: 64 * 1024, mode: 0o600 });
  R(context.manifest.runtime.tools.sshKeygen.path, [
    '-Y', 'verify', '-f', context.manifest.signing.allowedSignersPath,
    '-I', context.manifest.signing.signerIdentity, '-n', 'neryth-staging-backup',
    '-s', signaturePath,
  ], { input: dump });
  let restoreCreated = false;
  let primaryError = null;
  let cleanupError = null;
  let result = null;
  try {
    P('postgres', `CREATE DATABASE "${restore}";\nCOMMENT ON DATABASE "${restore}" IS '${databaseOwnershipComment(context, 'backup-restore')}';\n`);
    restoreCreated = true;
    D([
      'container', 'exec', '--interactive', '--env', `PGPASSFILE=${context.executionConfig.runtimeMounts.postgresPasswordTarget}`,
      container(context, 'postgres'), 'pg_restore', '--exit-on-error', '--no-owner', '--no-acl',
      '--username', plan.database.ownerUsername, '--dbname', restore,
    ], { input: dump });
    const after = P(restore, deterministicDatabaseFingerprintSql(context.applicationConfig.fixtures)).stdout;
    const fixtures = Number(P(restore, fixtureCountSql(context.applicationConfig.fixtures)).stdout.toString().trim());
    invariant(before.equals(after) && Number.isSafeInteger(fixtures) && fixtures === 8,
      'restored database fingerprint/fixtures did not match exactly');
    P('postgres', `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${restore}';\nDROP DATABASE "${restore}";\n`);
    restoreCreated = false;
    const residual = Number(P('postgres', `SELECT count(*) FROM pg_database WHERE datname='${restore}';\n`).stdout.toString().trim());
    invariant(residual === 0, 'restore database remained after verified cleanup');
    unregisterOwned(context, { collection: 'localObjects', entry: restoreEntry });
    fs.unlinkSync(signaturePath);
    unregisterOwned(context, { collection: 'localObjects', entry: signatureEntry });
    fs.unlinkSync(backup.path);
    unregisterOwned(context, { collection: 'localObjects', entry: backupEntry });
    result = { status: 'PASS', observations: {
      backupArtifactSha256: backup.sha256, backupSignatureSha256: signature.sha256,
      sourceInventorySha256: sha256(before), restoredInventorySha256: sha256(after),
      restoredFixtureCount: fixtures, residualFixtureCount: residual,
    }, cleanup: assertOwnedResourcesRemoved(context, owned) };
  } catch (error) {
    primaryError = error;
  } finally {
    const attemptCleanup = (operation) => {
      try { operation(); } catch (error) { if (!cleanupError) cleanupError = error; }
    };
    if (restoreCreated) {
      attemptCleanup(() => P('postgres', `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${restore}';\nDROP DATABASE "${restore}";\n`, { allowedStatuses: [0, 1] }));
    }
    for (const file of [signaturePath, backup.path]) {
      attemptCleanup(() => {
        try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      });
    }
  }
  if (cleanupError) {
    if (primaryError) {
      throw new GuardError(`${primaryError.message}; backup cleanup failed closed: ${cleanupError.message}`);
    }
    throw cleanupError;
  }
  if (primaryError) throw primaryError;
  return result;
}

async function failedDeploy(plan, context, _readiness, ops = {}) {
  const D = ops.docker || ((args, options) => docker(context, args, options));
  const api = `${context.target.composeProject}-${plan.capability.rollbackTransactionId}-probe`;
  const rollbackName = `${context.target.composeProject}-${plan.capability.rollbackTransactionId}`;
  const owned = [];
  for (const name of [rollbackName, `${context.target.composeProject}-${plan.capability.candidateTransactionId}`]) {
    const occupied = D(['container', 'ls', '--all', '--filter', `name=^/${name}$`, '--format', '{{.Names}}']).stdout.toString().trim();
    invariant(occupied === '', 'failed-deploy transaction container name is already occupied');
  }
  const transaction = registerOwned(
    context, 'localObjects', 'container-transaction', plan.capability.candidateTransactionId, owned,
  );
  const baselineReadback = D([
    'container', 'inspect', '--format', '{{.Image}}|{{index .Config.Labels "com.neryth.source-sha"}}', api,
  ]).stdout.toString().trim();
  const [baselineImage, baselineSource] = baselineReadback.split('|');
  invariant(baselineImage === context.imageManifest.baseline.images.backend
    && baselineSource === context.imageManifest.baseline.sourceSha,
  'failed-deploy baseline container does not match the bound baseline image/source');
  let rollbackRenamed = false;
  let candidatePresent = false;
  let baselineStopped = false;
  try {
    D(['container', 'stop', '--time', '15', api]);
    baselineStopped = true;
    D(['container', 'rename', api, rollbackName]);
    rollbackRenamed = true;
    baselineStopped = false;
    D(['container', 'create', '--name', api,
      '--label', `com.neryth.staging.run=${context.args.runId}`,
      '--label', `com.neryth.source-sha=${context.args.sourceSha}`,
      '--label', `com.neryth.staging.failure=${plan.capability.failureInjectionId}`,
      '--network', context.infrastructure.ownership.networkName,
      '--mount', `type=volume,src=${context.infrastructure.ownership.volumes.uploads},dst=${context.executionConfig.runtimeMounts.uploadsTarget}`,
      '--mount', `type=tmpfs,dst=${context.executionConfig.runtimeMounts.secretsTmpfs},tmpfs-mode=0700`,
      '--env', `NERYTH_STAGING_FAILURE_INJECTION_ID=${plan.capability.failureInjectionId}`,
      '--entrypoint', '/bin/sh', context.imageManifest.images.backend,
      '-ceu', 'test "$NERYTH_STAGING_FAILURE_INJECTION_ID" != ""; exit 70',
    ]);
    candidatePresent = true;
    D(['container', 'start', api]);
    const waited = D(['container', 'wait', api]).stdout.toString().trim();
    invariant(waited === '70', 'failed-deploy candidate did not fail through the reviewed injection');
    const failureReadback = D([
      'container', 'inspect', '--format', '{{.State.ExitCode}}|{{.Image}}|{{index .Config.Labels "com.neryth.source-sha"}}|{{index .Config.Labels "com.neryth.staging.failure"}}', api,
    ]).stdout;
    invariant(failureReadback.toString().trim() === `70|${context.imageManifest.images.backend}|${context.args.sourceSha}|${plan.capability.failureInjectionId}`,
      'failed-deploy candidate inspect readback did not match its bound transaction');
    D(['container', 'rm', api]);
    candidatePresent = false;
    D(['container', 'rename', rollbackName, api]);
    rollbackRenamed = false;
    D(['container', 'start', api]);
    baselineStopped = false;
    const rollbackReadback = D([
      'container', 'inspect', '--format', '{{.Image}}|{{index .Config.Labels "com.neryth.source-sha"}}', api,
    ]).stdout.toString().trim();
    invariant(rollbackReadback === baselineReadback, 'failed-deploy rollback image/source readback changed');
    const health = ops.healthProbe ? await ops.healthProbe(api) : D([
      'container', 'exec', api, 'node', '-e',
      'fetch("http://127.0.0.1:3001/api/health/live").then(async r=>{const b=Buffer.from(await r.arrayBuffer());process.stdout.write(b);process.exit(r.status===200?0:1)}).catch(()=>process.exit(1))',
    ]);
    const healthBytes = health.bytes || health.stdout;
    invariant(Buffer.isBuffer(healthBytes) && JSON.parse(healthBytes.toString('utf8'))?.status === 'alive',
      'rollback API health readback failed');
    unregisterOwned(context, { collection: 'localObjects', entry: transaction });
    return { status: 'PASS', observations: {
      baselineImageSetSha256: sha256(canonicalBytes(context.imageManifest.baseline.images)),
      candidateImageSetSha256: sha256(canonicalBytes(context.imageManifest.images)),
      rollbackImageSetSha256: sha256(canonicalBytes(context.imageManifest.baseline.images)),
      baselineSourceSha: context.imageManifest.baseline.sourceSha,
      candidateSourceSha: context.args.sourceSha,
      rollbackSourceSha: context.imageManifest.baseline.sourceSha,
      failureReadbackSha256: sha256(failureReadback), healthReadbackSha256: sha256(healthBytes), failedTransactionCount: 1,
    }, cleanup: assertOwnedResourcesRemoved(context, owned) };
  } finally {
    if (candidatePresent) D(['container', 'rm', '--force', api], { allowedStatuses: [0, 1] });
    if (rollbackRenamed) {
      D(['container', 'rename', rollbackName, api], { allowedStatuses: [0, 1] });
      D(['container', 'start', api], { allowedStatuses: [0, 1] });
    } else if (baselineStopped) {
      D(['container', 'start', api], { allowedStatuses: [0, 1] });
    }
  }
}

async function forwardFix(plan, context, _readiness, ops = {}) {
  const D = ops.docker || ((args, options) => docker(context, args, options));
  const P = ops.postgres || ((database, sql, options) => postgres(context, database, sql, options));
  const migrationOptions = {
    username: context.applicationConfig.database.migrationUsername,
    passwordTarget: context.executionConfig.runtimeMounts.migrationPasswordTarget,
  };
  const sourceDatabase = plan.database.databaseName;
  const recoveryDatabase = plan.capability.recoveryDatabaseName;
  const owned = [];
  const recoveryBefore = Number(P('postgres', `SELECT count(*) FROM pg_database WHERE datname='${recoveryDatabase}';\n`).stdout.toString().trim());
  invariant(recoveryBefore === 0, 'forward-fix recovery database already exists and is not run-owned');
  const databaseEntry = registerOwned(context, 'localObjects', 'postgres-database', recoveryDatabase, owned);
  const failed = readBoundFile(plan.capability.failedMigration.path, { label: 'failed migration', maxBytes: MAX_BYTES, mode: 0o600 });
  const repair = readBoundFile(plan.capability.repairMigration.path, { label: 'repair migration', maxBytes: MAX_BYTES, mode: 0o600 });
  const dump = D([
    'container', 'exec', '--env', `PGPASSFILE=${context.executionConfig.runtimeMounts.postgresPasswordTarget}`,
    container(context, 'postgres'), 'pg_dump', '--format=custom', '--no-owner', '--no-acl',
    '--username', plan.database.ownerUsername, '--dbname', sourceDatabase,
  ]).stdout;
  let recoveryCreated = false;
  try {
    P('postgres', `CREATE DATABASE "${recoveryDatabase}";\nCOMMENT ON DATABASE "${recoveryDatabase}" IS '${databaseOwnershipComment(context, 'forward-fix')}';\n`);
    recoveryCreated = true;
    D([
      'container', 'exec', '--interactive', '--env', `PGPASSFILE=${context.executionConfig.runtimeMounts.postgresPasswordTarget}`,
      container(context, 'postgres'), 'pg_restore', '--exit-on-error', '--no-owner', '--no-acl',
      '--username', plan.database.ownerUsername, '--dbname', recoveryDatabase,
    ], { input: dump });
    const before = P(recoveryDatabase, deterministicDatabaseFingerprintSql(context.applicationConfig.fixtures), migrationOptions).stdout;
    const failure = P(recoveryDatabase, failed.bytes, { ...migrationOptions, allowedStatuses: [1, 2, 3] });
    invariant(failure.status !== 0, 'failed migration unexpectedly succeeded');
    const afterFailure = P(recoveryDatabase, deterministicDatabaseFingerprintSql(context.applicationConfig.fixtures), migrationOptions).stdout;
    invariant(!before.equals(afterFailure), 'failed migration did not leave the reviewed partial forward state');
    const failedCount = Number(P(recoveryDatabase,
      'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NULL AND rolled_back_at IS NULL;\n', migrationOptions).stdout.toString().trim());
    invariant(Number.isSafeInteger(failedCount) && failedCount === 1,
      'failed migration registry did not contain exactly one unresolved entry');
    P(recoveryDatabase, repair.bytes, migrationOptions);
    const afterRepair = P(recoveryDatabase, deterministicDatabaseFingerprintSql(context.applicationConfig.fixtures), migrationOptions).stdout;
    invariant(!afterRepair.equals(afterFailure), 'repair migration did not advance the partial schema state');
    const pending = Number(P(recoveryDatabase,
      'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NULL AND rolled_back_at IS NULL;\n', migrationOptions).stdout.toString().trim());
    invariant(pending === 0, 'repair migration left unresolved migration registry entries');
    const writer = P(recoveryDatabase, `SET ROLE "${context.applicationConfig.database.appUsername}";\nINSERT INTO neryth_staging_forward_fix_probe ("companyId","runId") VALUES ('${context.applicationConfig.fixtures.companyId}','${context.args.runId}') ON CONFLICT ("companyId","runId") DO UPDATE SET "runId"=EXCLUDED."runId";\nSELECT "companyId"::text||':'||"runId" FROM neryth_staging_forward_fix_probe WHERE "companyId"='${context.applicationConfig.fixtures.companyId}' AND "runId"='${context.args.runId}';\nRESET ROLE;\n`).stdout;
    invariant(writer.toString().trim() === `${context.applicationConfig.fixtures.companyId}:${context.args.runId}`,
      'forward-fix tenant app writer readback did not match the run-owned probe');
    P('postgres', `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${recoveryDatabase}';\nDROP DATABASE "${recoveryDatabase}";\n`);
    recoveryCreated = false;
    const residual = Number(P('postgres', `SELECT count(*) FROM pg_database WHERE datname='${recoveryDatabase}';\n`).stdout.toString().trim());
    invariant(residual === 0, 'forward-fix disposable database remained after cleanup');
    unregisterOwned(context, { collection: 'localObjects', entry: databaseEntry });
    return { status: 'PASS', observations: {
      failedMigrationSha256: failed.sha256, repairMigrationSha256: repair.sha256,
      schemaBeforeSha256: sha256(before), schemaAfterFailureSha256: sha256(afterFailure), schemaAfterRepairSha256: sha256(afterRepair),
      failedMigrationCount: failedCount, pendingMigrationCount: pending, writerReadbackSha256: sha256(writer),
    }, cleanup: assertOwnedResourcesRemoved(context, owned) };
  } finally {
    if (recoveryCreated) P('postgres', `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${recoveryDatabase}';\nDROP DATABASE "${recoveryDatabase}";\n`, { allowedStatuses: [0, 1] });
  }
}

async function redisOutage(plan, context, _readiness, ops = {}) {
  const D = ops.docker || ((args, options) => docker(context, args, options));
  const Redis = ops.redis || ((args, options) => redis(context, args, options));
  const workload = readBoundFile(plan.capability.workload.path, { label: 'durable workload', maxBytes: MAX_BYTES, mode: 0o600 });
  const items = JSON.parse(workload.bytes.toString('utf8'));
  invariant(Array.isArray(items) && items.length > 0 && items.length <= 10, 'durable workload artifact must be a bounded array');
  const origin = `http://127.0.0.1:${context.applicationConfig.http.apiPort}`;
  const api = `${origin}${plan.capability.submitPath}/${context.applicationConfig.fixtures.workOrderId}`;
  const auth = context.credentials.workloadAuthorizationCredential.secret.toString('ascii');
  const ids = [];
  const owned = [];
  const outageState = registerOwned(context, 'localObjects', 'redis-outage-state', container(context, 'redis'), owned);
  D(['container', 'stop', '--time', '1', container(context, 'redis')]);
  const stopped = D(['container', 'inspect', '--format', '{{.State.Running}}', container(context, 'redis')]).stdout.toString().trim();
  invariant(stopped === 'false', 'Redis outage did not reach the bound stopped state');
  try {
    for (const [index, item] of items.entries()) {
      const boundary = `neryth-staging-${sha256(Buffer.from(`${context.args.runId}:${index}`)).slice(0, 32)}`;
      const body = multipartDocument(item, boundary);
      const response = await (ops.request || request)(api, { method: 'POST', headers: {
        authorization: `Bearer ${auth}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
        'content-length': String(body.length),
        'x-facility-id': context.applicationConfig.fixtures.facilityId,
      }, body });
      const created = json(response, [201], 'document queue workload submission');
      invariant(typeof created?.data?.id === 'string' && /^[0-9a-f-]{36}$/.test(created.data.id)
        && created.data.malwareScanStatus === 'FAILED'
        && ['QUEUE_UNAVAILABLE', 'QUEUE_ENQUEUE_FAILED'].includes(created.data.malwareScanErrorCode),
      'Redis outage did not persist a bounded failed durable scan intent');
      ids.push(created.data.id);
      registerOwned(context, 'productFixtures', 'document', created.data.id, owned);
    }
    D(['container', 'start', container(context, 'redis')]);
    await (ops.waitFor || waitFor)('Redis PING recovery', async () => (
      Redis(['PING'], { allowedStatuses: [0, 1] }).stdout.toString().trim() === 'PONG'
    ), { sleep: ops.sleep });
    for (const id of ids) {
      const retry = await (ops.request || request)(`${origin}${plan.capability.statusPath}/${id}/malware-scan-retry`, {
        method: 'POST', headers: { authorization: `Bearer ${auth}`, 'content-type': 'application/json', 'content-length': '2', 'x-facility-id': context.applicationConfig.fixtures.facilityId }, body: Buffer.from('{}'),
      });
      json(retry, [202], 'document malware retry');
    }
    const terminal = new Set();
    for (const [index, id] of ids.entries()) {
      const expected = Buffer.from(items[index].fileBytesBase64, 'base64');
      await (ops.waitFor || waitFor)(`document ${id} terminal readback`, async () => {
        const response = await (ops.request || request)(`${origin}${plan.capability.statusPath}/${id}`, {
          headers: { authorization: `Bearer ${auth}`, 'x-facility-id': context.applicationConfig.fixtures.facilityId },
        });
        if (response.status === 423) return false;
        invariant(response.status === 200 && response.bytes.equals(expected),
          'recovered malware workload returned changed or non-clean bytes');
        terminal.add(id);
        return true;
      }, { timeoutMs: 180_000, sleep: ops.sleep });
    }
    const queueCounts = {};
    for (const [key, command, redisKey] of [
      ['waitingCount', 'LLEN', 'bull:document-malware-scan:wait'],
      ['activeCount', 'LLEN', 'bull:document-malware-scan:active'],
      ['delayedCount', 'ZCARD', 'bull:document-malware-scan:delayed'],
      ['failedCount', 'ZCARD', 'bull:document-malware-scan:failed'],
    ]) queueCounts[key] = Number(Redis([command, redisKey]).stdout.toString().trim());
    invariant(Object.values(queueCounts).every((count) => Number.isSafeInteger(count) && count === 0),
      'document malware queue did not drain to exact zero');
    for (const id of ids) {
      const deleted = await (ops.request || request)(`${origin}${plan.capability.statusPath}/${id}`, {
        method: 'DELETE', headers: { authorization: `Bearer ${auth}`, 'x-facility-id': context.applicationConfig.fixtures.facilityId },
      });
      json(deleted, [200], 'document workload cleanup');
      const absent = await (ops.request || request)(`${origin}${plan.capability.statusPath}/${id}`, {
        headers: { authorization: `Bearer ${auth}`, 'x-facility-id': context.applicationConfig.fixtures.facilityId },
      });
      invariant(absent.status === 404, 'document workload remained reachable after cleanup');
      const item = owned.find(({ entry }) => entry.identity === id);
      unregisterOwned(context, item);
    }
    const uniqueTerminalCount = new Set(ids).size;
    const lostCount = ids.length - terminal.size;
    const duplicateCount = ids.length - uniqueTerminalCount;
    invariant(lostCount === 0 && duplicateCount === 0, 'Redis recovery lost or duplicated durable work');
    unregisterOwned(context, { collection: 'localObjects', entry: outageState });
    return { status: 'PASS', observations: {
      submittedCount: ids.length, terminalCount: terminal.size, uniqueTerminalCount,
      ...queueCounts, lostCount, duplicateCount,
    }, cleanup: assertOwnedResourcesRemoved(context, owned) };
  } finally {
    D(['container', 'start', container(context, 'redis')], { allowedStatuses: [0, 1] });
    const running = D(['container', 'inspect', '--format', '{{.State.Running}}', container(context, 'redis')]).stdout.toString().trim();
    invariant(running === 'true', 'Redis cleanup did not restore the running container state');
    invariant(Redis(['PING'], { allowedStatuses: [0, 1] }).stdout.toString().trim() === 'PONG',
      'Redis cleanup did not restore authenticated PING');
    const item = owned.find(({ entry }) => entry.kind === 'redis-outage-state');
    if (item && journalBinding(context).value.resources.localObjects.some((entry) => entry.ownershipSha256 === item.entry.ownershipSha256)) {
      unregisterOwned(context, item);
    }
  }
}

async function providerOutage(plan, context, readiness, ops) {
  const result = await providerDirectGates.providerOutage(
    plan, context, readiness, buildProviderOperations(context, ops),
  );
  invariant(result?.status === 'PASS', 'direct provider probe did not PASS');
  return result;
}

async function secretRotation(plan, context, readiness, ops) {
  const D = ops.docker || ((args, options) => docker(context, args, options));
  const project = context.target.composeProject;
  const api = `${project}-api`;
  const old = `${project}-rotation-current-old`;
  const overlap = `${project}-rotation-overlap`;
  const overlapUsed = `${project}-rotation-overlap-used`;
  const replacement = `${project}-rotation-replacement`;
  const currentSecret = context.credentials.rotationCurrentCredential.secret;
  const replacementSecret = context.credentials.rotationReplacementCredential.secret;
  const payload = Buffer.concat([
    Buffer.from(context.applicationConfig.fixtures.companyId.replaceAll('-', ''), 'hex'),
    Buffer.from(context.applicationConfig.fixtures.testDocumentId.replaceAll('-', ''), 'hex'),
  ]).toString('base64url');
  const token = (secret) => `${payload}.${createHmac('sha256', secret)
    .update('neryth-email-correlation-v1\n', 'utf8').update(payload, 'utf8').digest('base64url')}`;
  const currentToken = token(currentSecret);
  const replacementToken = token(replacementSecret);
  const occupied = D(['container', 'inspect', old], { allowedStatuses: [0, 1] });
  invariant(occupied.status === 1, 'secret-rotation rollback container name is occupied');
  const probe = (name) => {
    const script = `let b='';process.stdin.on('data',c=>b+=c);process.stdin.on('end',()=>{const p=JSON.parse(b);const m=require('./dist/services/emailDeliveryCorrelation.js');process.stdout.write(JSON.stringify({current:Boolean(m.verifyEmailDeliveryCorrelation(p.current)),replacement:Boolean(m.verifyEmailDeliveryCorrelation(p.replacement))})+'\\n')})`;
    const result = D(['container', 'exec', '--interactive', name, 'node', '-e', script], {
      input: canonicalBytes({ current: currentToken, replacement: replacementToken }),
    });
    const value = JSON.parse(result.stdout.toString('utf8'));
    invariant(hasExactKeys(value, ['current', 'replacement'])
      && typeof value.current === 'boolean' && typeof value.replacement === 'boolean',
    'secret-rotation correlation readback is invalid');
    return value;
  };
  const health = (name) => D(['container', 'exec', name, 'node', '-e',
    'fetch("http://127.0.0.1:3001/api/health/live").then(r=>process.exit(r.status===200?0:1)).catch(()=>process.exit(1))']);
  const owned = [];
  const transaction = registerOwned(context, 'localObjects', 'container-transaction', 'secret-rotation', owned);
  let stage = 'pre';
  try {
    const pre = probe(api);
    invariant(pre.current && !pre.replacement, 'secret-rotation pre state is invalid');
    D(['container', 'stop', '--time', '15', api]);
    D(['container', 'rename', api, old]);
    stage = 'old-renamed';
    D(['container', 'rename', overlap, api]);
    stage = 'overlap-renamed';
    D(['container', 'start', api]); health(api);
    const during = probe(api);
    invariant(during.current && during.replacement, 'secret-rotation overlap state is invalid');
    D(['container', 'stop', '--time', '15', api]);
    D(['container', 'rename', api, overlapUsed]);
    stage = 'overlap-used';
    D(['container', 'rename', replacement, api]);
    stage = 'replacement-renamed';
    D(['container', 'start', api]); health(api);
    const post = probe(api);
    invariant(!post.current && post.replacement, 'secret-rotation post state is invalid');
    D(['container', 'rm', '--force', old]);
    D(['container', 'rm', '--force', overlapUsed]);
    const journal = journalBinding(context);
    for (const identity of [overlap, replacement]) {
      const entry = journal.value.resources.localObjects.find((candidate) => (
        candidate.kind === 'container' && candidate.identity === identity
      ));
      invariant(entry, `secret-rotation ${identity} lifecycle ownership is missing`);
      unregisterOwned(context, { collection: 'localObjects', entry });
    }
    unregisterOwned(context, { collection: 'localObjects', entry: transaction });
    return { status: 'PASS', observations: {
      preCurrentAcceptedCount: 1, preReplacementRejectedCount: 1,
      overlapCurrentAcceptedCount: 1, overlapReplacementAcceptedCount: 1,
      postCurrentRejectedCount: 1, postReplacementAcceptedCount: 1,
      revokedFixtureResidualCount: 0,
    }, cleanup: assertOwnedResourcesRemoved(context, owned) };
  } catch (error) {
    if (['replacement-renamed'].includes(stage)) {
      D(['container', 'rm', '--force', api], { allowedStatuses: [0, 1] });
      D(['container', 'rename', overlapUsed, overlap], { allowedStatuses: [0, 1] });
    } else if (stage === 'overlap-used') {
      D(['container', 'rename', overlapUsed, overlap], { allowedStatuses: [0, 1] });
    } else if (stage === 'overlap-renamed') {
      D(['container', 'rm', '--force', api], { allowedStatuses: [0, 1] });
    }
    if (['old-renamed', 'overlap-renamed', 'overlap-used', 'replacement-renamed'].includes(stage)) {
      D(['container', 'rename', old, api], { allowedStatuses: [0, 1] });
      D(['container', 'start', api], { allowedStatuses: [0, 1] });
    }
    throw error;
  }
}

async function sentry(plan, context, readiness, ops) {
  return providerDirectGates.sentry(plan, context, readiness, buildProviderOperations(context, ops));
}

async function cloudflareWaf(plan, context, readiness, ops) {
  return providerDirectGates.cloudflareWaf(
    plan, context, readiness, buildProviderOperations(context, ops),
  );
}

const HANDLERS = Object.freeze({
  'backup-restore': backupRestore,
  'failed-deploy': failedDeploy,
  'forward-fix': forwardFix,
  'redis-outage': redisOutage,
  'provider-outage': providerOutage,
  'secret-rotation': secretRotation,
  sentry,
  'cloudflare-waf': cloudflareWaf,
});

async function executeDirectGate(plan, context, readiness, dependencies = {}) {
  const handler = HANDLERS[plan.gate];
  invariant(typeof handler === 'function', 'direct gate handler is unavailable');
  return handler(plan, context, readiness, dependencies);
}

module.exports = {
  HANDLERS,
  ZERO_CLEANUP,
  backupRestore,
  buildProviderOperations,
  cloudflareWaf,
  docker,
  executeDirectGate,
  failedDeploy,
  forwardFix,
  providerOutage,
  redisOutage,
  request,
  run,
  secretRotation,
  sentry,
  providerDatabase,
};
