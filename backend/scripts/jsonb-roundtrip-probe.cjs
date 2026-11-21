'use strict';

// Synthetic-only diagnostic. No application service, environment file or existing DB is used.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { PrismaClient, Prisma } = require('@prisma/client');
const { canonicalMobileJson } = require('@neryth/shared/mobile');

const ROOT = path.resolve(__dirname, '../..');
const IMAGE = 'sha256:1d533553fefe4f12e5d80c7b80622ba0c382abb5758856f52983d8789179f0fb';
const LABEL = 'com.neryth.jsonb-roundtrip.run';
const OUTPUT_ROOT = path.join(ROOT, 'docs/mobile-uiux/2026-09-22');
const digest = (value) => crypto.createHash('sha256').update(canonicalMobileJson(value)).digest('hex');
const fileDigest = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sqlLiteral = (value) => `'${String(value).replaceAll("'", "''")}'`;

function command(binary, args, options = {}) {
  const result = spawnSync(binary, args, {
    encoding: 'utf8', timeout: 30_000, maxBuffer: 4 * 1024 * 1024,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...options.env },
    input: options.input,
  });
  if (result.status !== 0 || result.error) throw new Error('PROBE_COMMAND_FAILED');
  return result.stdout.trim();
}
const docker = (args, options) => command('docker', ['--context', 'colima', ...args], options);

function assertOwner(metadata, nonce, id) {
  if (!/^[a-f0-9]{32}$/.test(nonce) || !/^[a-f0-9]{64}$/.test(id)
      || metadata.Id !== id || metadata.Name !== `/neryth-jsonb-roundtrip-${nonce}`
      || metadata.Config?.Labels?.[LABEL] !== nonce || metadata.Image !== IMAGE) {
    throw new Error('PROBE_OWNERSHIP_REJECTED');
  }
}

function describe(payload) {
  return { actualHours: payload.actualHours, canonical: canonicalMobileJson(payload), sha256: digest(payload) };
}

function findPayload(params) {
  for (let value of JSON.parse(params)) {
    if (typeof value === 'string') {
      try { value = JSON.parse(value); } catch { continue; }
    }
    if (value && typeof value === 'object' && Object.hasOwn(value, 'actualHours')) return value;
  }
  throw new Error('PROBE_SQL_PARAMETER_NOT_FOUND');
}

// Scalar-column mirror of the real generated model. Foreign keys, authorization and
// domain processing are intentionally absent; this experiment isolates serialization.
const DDL = `
CREATE TYPE "MobileSyncOperationStatus" AS ENUM ('ACCEPTED','PROCESSING','APPLIED','RETRYABLE','CONFLICT','REJECTED','QUARANTINED');
CREATE TABLE "mobile_sync_operations" (
  "id" TEXT PRIMARY KEY, "opId" TEXT NOT NULL, "batchId" TEXT NOT NULL,
  "companyId" TEXT NOT NULL, "facilityId" TEXT NOT NULL, "userId" TEXT NOT NULL,
  "deviceId" TEXT NOT NULL, "idempotencyKey" TEXT NOT NULL, "payloadHash" TEXT NOT NULL,
  "operationType" TEXT NOT NULL, "entityType" TEXT NOT NULL, "entityId" TEXT NOT NULL,
  "correctionForOperationId" TEXT, "baseVersion" TEXT, "batchOrder" INTEGER NOT NULL,
  "dependencyIds" JSONB NOT NULL, "payload" JSONB NOT NULL, "clientTimestamp" TIMESTAMP(3) NOT NULL,
  "status" "MobileSyncOperationStatus" NOT NULL DEFAULT 'ACCEPTED',
  "attemptCount" INTEGER NOT NULL DEFAULT 0, "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedAt" TIMESTAMP(3), "lockToken" TEXT, "processedAt" TIMESTAMP(3), "retryAfterSeconds" INTEGER,
  "serverVersion" TEXT, "errorCode" TEXT, "errorMessage" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);`;

async function runProbe(output, requireExact = false) {
  output = path.resolve(output);
  if (path.dirname(output) !== OUTPUT_ROOT || fs.realpathSync(OUTPUT_ROOT) !== OUTPUT_ROOT
      || !/^jsonb-roundtrip-[a-z0-9-]+\.json$/.test(path.basename(output))) throw new Error('PROBE_OUTPUT_REJECTED');
  for (const file of ['.env', 'backend/.env', 'backend/prisma/.env']) {
    if (fs.existsSync(path.join(ROOT, file))) throw new Error('PROBE_ENV_FILE_PRESENT');
  }
  if (process.version !== 'v22.13.0' || process.platform !== 'darwin' || process.arch !== 'arm64'
      || Prisma.prismaVersion.client !== '5.22.0'
      || Prisma.prismaVersion.engine !== '605197351a3c8bdd595af2d2a9bc3025bca48ea2') throw new Error('PROBE_VERSION_REJECTED');
  const nonce = crypto.randomBytes(16).toString('hex');
  const database = `neryth_jsonb_${nonce}`;
  const name = `neryth-jsonb-roundtrip-${nonce}`;
  const password = crypto.randomBytes(32).toString('hex');
  const report = {
    schemaVersion: 1, sourceSha: command('git', ['-C', ROOT, 'rev-parse', 'HEAD']),
    dirty: command('git', ['-C', ROOT, 'status', '--porcelain']).length > 0,
    scriptSha256: fileDigest(__filename), node: process.version, prisma: Prisma.prismaVersion,
    schemaSha256: fileDigest(path.join(ROOT, 'backend/prisma/schema.prisma')),
    platform: `${process.platform}/${process.arch}`,
    engineBinarySha256: fileDigest(require.resolve('.prisma/client/libquery_engine-darwin-arm64.dylib.node', { paths: [path.join(ROOT, 'backend')] })),
    image: IMAGE, runNonce: nonce, startedAt: new Date().toISOString(),
    scope: 'Fresh tmpfs PostgreSQL; synthetic scalar table only; no migration, app service or customer data',
    limits: ['No RBAC, foreign-key, trigger or HTTP acceptance test', 'Synthetic values, not historical native payload values', 'No production fix or integrity-gate relaxation'],
    cases: [], cleanup: 'NOT_STARTED', integrityStatus: 'NOT_TESTED',
  };
  let containerId;
  let client;
  let unhookedClient;
  let phase = 'preflight';
  let failure = false;
  const fd = fs.openSync(output, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {
    const endpoint = docker(['context', 'inspect', 'colima', '--format', '{{.Endpoints.docker.Host}}']);
    if (!endpoint.startsWith('unix://') || !endpoint.includes('/.colima/')) throw new Error('PROBE_CONTEXT_REJECTED');
    if (docker(['image', 'inspect', IMAGE, '--format', '{{.Id}} {{.Os}}/{{.Architecture}}']) !== `${IMAGE} linux/arm64`) {
      throw new Error('PROBE_IMAGE_REJECTED');
    }
    phase = 'create-owned-container';
    containerId = docker(['run', '--pull=never', '-d', '--name', name, '--label', `${LABEL}=${nonce}`,
      '--tmpfs', '/var/lib/postgresql/data:rw,noexec,nosuid,size=256m',
      '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB', '-p', '127.0.0.1::5432', IMAGE,
      '-c', 'statement_timeout=5000'], { env: { POSTGRES_PASSWORD: password, POSTGRES_DB: database } });
    assertOwner(JSON.parse(docker(['inspect', containerId]))[0], nonce, containerId);
    const portText = docker(['port', containerId, '5432/tcp']);
    if (!/^127\.0\.0\.1:\d+$/.test(portText)) throw new Error('PROBE_PORT_REJECTED');
    const psql = (sql) => docker(['exec', '-i', containerId, 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1',
      '-U', 'postgres', '-d', database], { input: sql });
    phase = 'postgres-ready';
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        if (psql('SELECT 1;') === '1') { ready = true; break; }
      } catch { /* The new owned database is still initializing. */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!ready) throw new Error('PROBE_POSTGRES_TIMEOUT');
    report.postgres = psql('SHOW server_version;');
    phase = 'synthetic-table';
    psql(DDL);
    phase = 'prisma-connect';
    client = new PrismaClient({ datasources: { db: {
      url: `postgresql://postgres:${password}@${portText}/${database}?schema=public&connection_limit=1&connect_timeout=5&pool_timeout=5`,
    } }, log: [{ emit: 'event', level: 'query' }] });
    let engineInput = null;
    let enginePayloadEncoding = null;
    let engineNumberToken = null;
    let sqlParameters = null;
    client.$on('query', (event) => {
      if (event.query.startsWith('INSERT INTO') && event.query.includes('mobile_sync_operations')) {
        sqlParameters = findPayload(event.params);
      }
    });
    await client.$connect();
    unhookedClient = new PrismaClient({ datasources: { db: {
      url: `postgresql://postgres:${password}@${portText}/${database}?schema=public&connection_limit=1&connect_timeout=5&pool_timeout=5`,
    } }, log: [] });
    await unhookedClient.$connect();
    const native = client._engine.engine;
    if (!native || typeof native.query !== 'function') throw new Error('PROBE_ENGINE_SEAM_UNAVAILABLE');
    if (native === unhookedClient._engine.engine) throw new Error('PROBE_ENGINE_NOT_INDEPENDENT');
    const nativeQuery = native.query.bind(native);
    native.query = (request, ...rest) => {
      const value = JSON.parse(request);
      if (value.modelName === 'MobileSyncOperation' && value.action === 'createOne') {
        const payload = value.query.arguments.data.payload;
        enginePayloadEncoding = payload?.$type === 'Json' ? 'tagged-json-string' : 'object';
        engineNumberToken = request.match(/"actualHours":([^,}]+)/)?.[1] ?? null;
        engineInput = payload?.$type === 'Json' ? JSON.parse(payload.value) : payload;
      }
      return nativeQuery(request, ...rest);
    };
    phase = 'roundtrips';
    const samples = [0, 0.5, 101, 0.1, 1 / 3600, 48 / 3600, 95 / 3600, 1.2345678901234567]
      .map((actualHours) => ({ kind: 'completion-number', payload: {
        expectedVersion: 1, workDescription: 'Synthetic completion', actualHours, notes: 'Synthetic only',
      } }));
    samples.push({ kind: 'minimal-number', payload: { actualHours: 48 / 3600 } });
    samples.push({ kind: 'string-type-control-not-api-payload', payload: { actualHours: String(48 / 3600) } });
    for (const [sample, { kind, payload }] of samples.entries()) {
      const canonicalBefore = canonicalMobileJson(payload);
      const originalHash = digest(payload);
      const directText = psql(`SELECT ${sqlLiteral(JSON.stringify(payload))}::jsonb::text;`);
      const direct = JSON.parse(directText);
      // Text-parameter control traverses the same Prisma engine without a JSON-number input argument.
      const [control] = await client.$queryRaw`SELECT ${JSON.stringify(payload)}::jsonb::text AS "payloadText"`;
      const textControl = JSON.parse(control.payloadText);
      const id = crypto.randomUUID();
      const scope = '00000000-0000-4000-8000-000000000001';
      engineInput = null;
      enginePayloadEncoding = null;
      engineNumberToken = null;
      sqlParameters = null;
      const data = {
        id, opId: crypto.randomUUID(), batchId: scope, companyId: scope, facilityId: scope,
        userId: scope, deviceId: scope, idempotencyKey: crypto.randomUUID(), payloadHash: originalHash,
        operationType: 'WORK_ORDER_COMPLETION_SUBMIT', entityType: 'WorkOrder', entityId: scope,
        baseVersion: '1', batchOrder: sample, dependencyIds: [], payload,
        clientTimestamp: new Date('2026-09-22T00:00:00.000Z'),
      };
      const created = await client.mobileSyncOperation.create({ data, select: { payload: true, payloadHash: true } });
      if (!engineInput || !sqlParameters) throw new Error('PROBE_BOUNDARY_CAPTURE_MISSING');
      const rawRow = JSON.parse(psql(`SELECT json_build_object('payloadText', "payload"::text, 'payloadHash', "payloadHash")::text FROM "mobile_sync_operations" WHERE "companyId"=${sqlLiteral(scope)} AND "id"=${sqlLiteral(id)};`));
      const rawText = rawRow.payloadText;
      const stored = JSON.parse(rawText);
      const reread = await client.mobileSyncOperation.findFirstOrThrow({ where: { id, companyId: scope }, select: { payload: true } });
      const independentId = crypto.randomUUID();
      const independent = await unhookedClient.$transaction((tx) => tx.mobileSyncOperation.create({
        data: { ...data, id: independentId, opId: crypto.randomUUID(), idempotencyKey: crypto.randomUUID() },
        select: { payload: true },
      }));
      const independentText = psql(`SELECT "payload"::text FROM "mobile_sync_operations" WHERE "companyId"=${sqlLiteral(scope)} AND "id"=${sqlLiteral(independentId)};`);
      const independentStored = JSON.parse(independentText);
      // Separate control row: direct SQL writes exact JSON text, then the unmodified ORM reads it.
      // This is an experimental mirror table without production immutability triggers, not a fix.
      psql(`UPDATE "mobile_sync_operations" SET "payload"=${sqlLiteral(JSON.stringify(payload))}::jsonb WHERE "companyId"=${sqlLiteral(scope)} AND "id"=${sqlLiteral(independentId)};`);
      const directSqlRead = await unhookedClient.mobileSyncOperation.findFirstOrThrow({
        where: { id: independentId, companyId: scope }, select: { payload: true },
      });
      if (canonicalMobileJson(payload) !== canonicalBefore || created.payloadHash !== originalHash) throw new Error('PROBE_INPUT_MUTATED');
      report.cases.push({
        sample, kind, accepted: describe(payload), engineInput: describe(engineInput), enginePayloadEncoding, engineNumberToken,
        engineSqlParameters: describe(sqlParameters), postgresDirect: describe(direct),
        prismaTextParameterControl: describe(textControl), storedJsonbText: rawText, stored: describe(stored),
        prismaCreateReturn: describe(created.payload), prismaReadReturn: describe(reread.payload), storedPayloadHash: rawRow.payloadHash,
        unhookedTransactionStored: describe(independentStored),
        unhookedTransactionReturn: describe(independent.payload),
        prismaReadOfDirectSqlWrite: describe(directSqlRead.payload),
        checks: {
          acceptedEqualsEngineInput: originalHash === digest(engineInput),
          directPostgresPreservesHash: originalHash === digest(direct),
          prismaTextParameterPreservesHash: originalHash === digest(textControl),
          sqlParametersMatchStored: digest(sqlParameters) === digest(stored),
          storedMatchesAccepted: originalHash === digest(stored),
          storedHashUnchanged: rawRow.payloadHash === originalHash,
          createReturnMatchesStored: digest(created.payload) === digest(stored),
          readReturnMatchesStored: digest(reread.payload) === digest(stored),
          unhookedTransactionMatchesStored: digest(independentStored) === digest(stored),
          readOfDirectSqlWritePreservesHash: digest(directSqlRead.payload) === originalHash,
        },
      });
    }
    report.integrityStatus = report.cases.every((entry) => entry.checks.storedMatchesAccepted) ? 'EXACT' : 'MISMATCH';
  } catch (error) {
    failure = true;
    const message = error instanceof Error ? error.message : '';
    const safeCode = /^PROBE_[A-Z_]+$/.test(message) ? message : 'PROBE_STAGE_FAILED';
    report.failure = { phase, code: safeCode };
  } finally {
    if (unhookedClient) {
      try { await unhookedClient.$disconnect(); } catch { failure = true; }
    }
    if (client) {
      try { await client.$disconnect(); } catch { failure = true; }
    }
    try {
      if (containerId) {
        assertOwner(JSON.parse(docker(['inspect', containerId]))[0], nonce, containerId);
        docker(['rm', '--force', '--volumes', containerId]);
      }
      if (docker(['ps', '-a', '-q', '--filter', `label=${LABEL}=${nonce}`])) throw new Error('PROBE_CLEANUP_FAILED');
      report.cleanup = 'VERIFIED';
    } catch {
      failure = true;
      report.cleanup = 'FAILED_PRESERVED_FOR_OWNER';
    }
    report.completedAt = new Date().toISOString();
    fs.writeFileSync(fd, `${JSON.stringify(report, null, 2)}\n`);
    fs.closeSync(fd);
  }
  console.log(JSON.stringify({ integrityStatus: report.integrityStatus, cases: report.cases.length,
    mismatches: report.cases.filter((entry) => !entry.checks.storedMatchesAccepted).length,
    cleanup: report.cleanup, failure: report.failure ?? null, output }));
  return failure || (requireExact && report.integrityStatus !== 'EXACT') ? 1 : 0;
}

module.exports = { assertOwner, digest, findPayload, DDL, runProbe };
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2 || args.length > 3 || args[0] !== '--output'
      || (args.length === 3 && args[2] !== '--require-exact')) {
    console.error('Usage: jsonb-roundtrip-probe.cjs --output <new-owned-json-path> [--require-exact]');
    process.exitCode = 1;
  } else {
    runProbe(args[1], args[2] === '--require-exact').then((code) => { process.exitCode = code; })
      .catch(() => { console.error('PROBE_PREFLIGHT_REJECTED'); process.exitCode = 1; });
  }
}
