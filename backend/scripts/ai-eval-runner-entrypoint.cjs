#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const contract = require('./ai-eval-runner-contract.cjs');

const EVIDENCE_ROOT = '/opt/neryth/ai-eval-evidence';
const CONFIG_ROOT = '/run/neryth-ai-eval-config';
const SECRET_ROOT = '/run/neryth-ai-eval-secrets';
const STATE_ROOT = '/run/neryth-ai-eval-state';
const WORKSPACE_ROOT = '/workspace';
const SAFE_ID = /^[a-f0-9]{32}$/;
const SAFE_DB_ID = /^[a-z_][a-z0-9_]{0,62}$/;

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function exactKeys(value, keys, label) {
  invariant(value && typeof value === 'object' && !Array.isArray(value), `${label} must be an object`);
  invariant(Object.keys(value).join('\0') === keys.join('\0'), `${label} keys are not exact`);
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function hashNamed(values) {
  const hash = crypto.createHash('sha256').update('neryth-ai-eval-source-v1').update('\0');
  for (const key of Object.keys(values).sort()) {
    hash.update(key).update('\0').update(values[key]).update('\0');
  }
  return hash.digest('hex');
}

function readBoundFile(file, label, maxBytes = 1024 * 1024) {
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const before = fs.fstatSync(descriptor);
    invariant(before.isFile() && before.size > 0 && before.size <= maxBytes,
      `${label} size or type is invalid`);
    const bytes = fs.readFileSync(descriptor);
    const after = fs.fstatSync(descriptor);
    invariant(before.dev === after.dev && before.ino === after.ino
      && before.size === after.size && bytes.length === before.size,
    `${label} changed during readback`);
    return bytes;
  } finally {
    fs.closeSync(descriptor);
  }
}

function createPrismaEngineInventory() {
  const lockBytes = readBoundFile(
    path.join(WORKSPACE_ROOT, 'backend/scripts/ai-eval-prisma-engine-lock.json'),
    'Prisma engine lock',
    64 * 1024,
  );
  const lock = JSON.parse(lockBytes.toString('utf8'));
  exactKeys(lock, [
    'schemaVersion', 'scope', 'prismaVersion', 'engineCommit', 'platform', 'artifacts',
  ], 'Prisma engine lock');
  invariant(lock.schemaVersion === 1 && lock.scope === 'neryth-ai-eval-prisma-engines-v1'
    && lock.prismaVersion === contract.PRISMA_VERSION
    && lock.engineCommit === contract.PRISMA_ENGINE_COMMIT
    && lock.platform === contract.PRISMA_ENGINE_PLATFORM
    && Array.isArray(lock.artifacts) && lock.artifacts.length === 2,
  'Prisma engine lock identity is invalid');
  const engines = lock.artifacts.map((artifact, index) => {
    exactKeys(artifact, [
      'name', 'fileName', 'url', 'compressedSha256', 'expandedSha256',
      'compressedSize', 'expandedSize',
    ], `Prisma engine lock artifact ${index}`);
    const expectedName = index === 0 ? 'libquery-engine' : 'schema-engine';
    const expectedFileName = index === 0 ? 'libquery_engine.so.node' : 'schema-engine';
    invariant(artifact.name === expectedName && artifact.fileName === expectedFileName
      && artifact.url === `https://binaries.prisma.sh/all_commits/${contract.PRISMA_ENGINE_COMMIT}/${contract.PRISMA_ENGINE_PLATFORM}/${expectedFileName}.gz`
      && /^[0-9a-f]{64}$/.test(artifact.compressedSha256)
      && /^[0-9a-f]{64}$/.test(artifact.expandedSha256)
      && Number.isSafeInteger(artifact.compressedSize) && artifact.compressedSize > 0
      && Number.isSafeInteger(artifact.expandedSize) && artifact.expandedSize > 0,
    `Prisma engine lock artifact ${index} is invalid`);
    const enginePath = path.join('/opt/neryth-prisma-engines', expectedFileName);
    const engineBytes = readBoundFile(enginePath, `Prisma ${expectedName}`, 32 * 1024 * 1024);
    invariant(engineBytes.length === artifact.expandedSize
      && sha256(engineBytes) === artifact.expandedSha256,
    `Prisma ${expectedName} bytes do not match the independent lock`);
    return {
      name: expectedName,
      fileName: expectedFileName,
      path: enginePath,
      sha256: sha256(engineBytes),
      size: engineBytes.length,
    };
  });
  const inventory = {
    schemaVersion: 1,
    scope: 'neryth-ai-eval-prisma-engine-inventory-v1',
    prismaVersion: contract.PRISMA_VERSION,
    engineCommit: contract.PRISMA_ENGINE_COMMIT,
    platform: contract.PRISMA_ENGINE_PLATFORM,
    lockSha256: sha256(lockBytes),
    engines,
  };
  const inventoryBytes = contract.canonicalBytes(inventory);
  fs.writeFileSync(path.join(EVIDENCE_ROOT, 'prisma-engine-inventory.json'), inventoryBytes, {
    flag: 'wx', mode: 0o600,
  });
  return { lockBytes, inventoryBytes };
}

function writeBuildReceipt() {
  invariant(process.version === contract.NODE_VERSION, 'runner Node version drifted');
  const prismaEngineEvidence = createPrismaEngineInventory();
  const inventoryBytes = readBoundFile(
    path.join(EVIDENCE_ROOT, 'dependency-inventory.json'),
    'dependency inventory',
    32 * 1024 * 1024,
  );
  const sbomBytes = readBoundFile(
    path.join(EVIDENCE_ROOT, 'sbom.cdx.json'),
    'CycloneDX SBOM',
    64 * 1024 * 1024,
  );
  const sbom = JSON.parse(sbomBytes.toString('utf8'));
  const apkInventoryBytes = readBoundFile(
    path.join(EVIDENCE_ROOT, 'apk-installed.txt'),
    'APK installed inventory',
    4 * 1024 * 1024,
  );
  const sourceFiles = Object.fromEntries(contract.RUNNER_SOURCE_FILES.map((fileName) => [
    fileName,
    sha256(readBoundFile(path.join(WORKSPACE_ROOT, fileName), `runner source ${fileName}`, 64 * 1024 * 1024)),
  ]));
  const packageLockSha256 = sha256(readBoundFile(
    path.join(WORKSPACE_ROOT, 'backend/package-lock.json'),
    'backend package lock',
    16 * 1024 * 1024,
  ));
  invariant(packageLockSha256 === process.env.NERYTH_AI_EVAL_PACKAGE_LOCK_SHA256,
    'runner package-lock build argument drifted');
  invariant(hashNamed(sourceFiles) === process.env.NERYTH_AI_EVAL_SOURCE_MANIFEST_SHA256,
    'runner source-manifest build argument drifted');
  const receipt = {
    schemaVersion: 1,
    scope: 'neryth-ai-evaluation-image-build-v1',
    candidateSha: process.env.NERYTH_AI_EVAL_SOURCE_SHA,
    platform: contract.RUNNER_PLATFORM,
    baseImage: contract.RUNNER_BASE_IMAGE,
    node: process.version,
    npm: contract.NPM_VERSION,
    packageLockSha256,
    sourceFiles,
    sourceManifestSha256: hashNamed(sourceFiles),
    dockerfileSha256: sourceFiles[contract.RUNNER_DOCKERFILE],
    apkLockSha256: sourceFiles['backend/scripts/ai-eval-apk-lock.json'],
    prismaEngineLockSha256: sha256(prismaEngineEvidence.lockBytes),
    prismaEngineInventorySha256: sha256(prismaEngineEvidence.inventoryBytes),
    apkInstalledSha256: sha256(apkInventoryBytes),
    dependencyInventorySha256: sha256(inventoryBytes),
    sbomSha256: sha256(sbomBytes),
    sbomComponentCount: Array.isArray(sbom.components) ? sbom.components.length : 0,
  };
  invariant(/^[0-9a-f]{40}$/.test(receipt.candidateSha ?? '')
    && receipt.sbomComponentCount > 0, 'runner build receipt input is invalid');
  const destination = path.join(EVIDENCE_ROOT, 'image-build-receipt.json');
  fs.writeFileSync(destination, contract.canonicalBytes(receipt), { flag: 'wx', mode: 0o600 });
}

function readRuntimeConfig() {
  const bytes = readBoundFile(path.join(CONFIG_ROOT, 'config.json'), 'runner config', 64 * 1024);
  const config = JSON.parse(bytes.toString('utf8'));
  invariant(config && typeof config === 'object'
    && ['worker', 'quality-gate', 'database-probe'].includes(config.mode),
    'runner mode is invalid');
  invariant(/^[0-9a-f]{40}$/.test(config.expectedSha ?? ''), 'runner expected SHA is invalid');
  return config;
}

function fixedEnvironment(entries) {
  return {
    HOME: '/tmp',
    LANG: 'C',
    LC_ALL: 'C',
    PATH: '/usr/local/bin:/usr/bin:/bin',
    TZ: 'UTC',
    ...entries,
  };
}

async function run(file, args, options) {
  await new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      ...options,
      shell: false,
      stdio: 'inherit',
    });
    const forwardSigint = () => child.kill('SIGINT');
    const forwardSigterm = () => child.kill('SIGTERM');
    process.once('SIGINT', forwardSigint);
    process.once('SIGTERM', forwardSigterm);
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      process.removeListener('SIGINT', forwardSigint);
      process.removeListener('SIGTERM', forwardSigterm);
      if (code === 0) resolve();
      else reject(new Error(`runner child failed with ${code ?? signal}`));
    });
  });
}

function databaseUrl(config, owner) {
  const identity = owner ? config.database.owner : config.database.application;
  invariant(SAFE_DB_ID.test(identity.user) && typeof identity.password === 'string'
    && identity.password.length >= 32 && SAFE_DB_ID.test(config.database.name),
  'runner database identity is invalid');
  return `postgresql://${encodeURIComponent(identity.user)}:${encodeURIComponent(identity.password)}`
    + `@${config.database.host}:5432/${config.database.name}?schema=public`;
}

function buildMigrationEnvironment(config) {
  const ownerUrl = databaseUrl(config, true);
  return fixedEnvironment({
    NODE_ENV: 'development',
    DATABASE_URL: ownerUrl,
    DIRECT_URL: ownerUrl,
  });
}

function buildWorkerEnvironment(config, input) {
  invariant(input && /^sk-[A-Za-z0-9_-]{16,}$/.test(input.openAiKey)
    && SAFE_ID.test(input.runNonce) && /^[0-9a-f]{40}$/.test(input.expectedSha)
    && input.postgresHost === config.database.host
    && /^neryth-ai-eval-redis-[a-f0-9]{12}$/.test(input.redisHost),
  'runner worker environment input is invalid');
  return fixedEnvironment({
    NODE_ENV: 'development',
    AI_PROVIDER: 'openai',
    OPENAI_API_KEY: input.openAiKey,
    DATABASE_URL: databaseUrl(config, false),
    REDIS_URL: `redis://${input.redisHost}:6379`,
    NERYTH_RAG_EVAL_ACK: 'NERYTH_DISPOSABLE_RAG_EVAL',
    NERYTH_RAG_EVAL_WORKER: '1',
    NERYTH_AI_EVAL_TRUSTED_RUNNER: '1',
    NERYTH_RAG_EVAL_RUN_NONCE: input.runNonce,
    NERYTH_RAG_EVAL_ARTIFACT_DIR: '/artifacts',
    NERYTH_RAG_EVAL_PDF_DIR: `/tmp/neryth-ai-eval-pdfs-${input.runNonce}`,
    NERYTH_RAG_EVAL_OWNERSHIP_PROOF: path.join(STATE_ROOT, 'worker-ownership.json'),
    NERYTH_RAG_EVAL_RUNTIME_JOURNAL: path.join(STATE_ROOT, 'runtime.json'),
    NERYTH_RAG_EVAL_OWNERSHIP_TOKEN: config.ownershipToken,
    NERYTH_AI_EVAL_RUNNER_RECEIPT: '/artifacts/runner-runtime-receipt.json',
    NERYTH_AI_EVAL_EXPECTED_SHA: input.expectedSha,
    NERYTH_AI_EVAL_POSTGRES_HOST: input.postgresHost,
    NERYTH_AI_EVAL_REDIS_HOST: input.redisHost,
    HTTPS_PROXY: 'http://neryth-ai-eval-proxy:3128',
    NERYTH_RAG_EVAL_USE_SEED_CACHE: 'NERYTH_EXPLICIT_SEED_CACHE',
    NERYTH_RAG_EVAL_SEED_PDF_DIR: config.seedPdfDirectory,
  });
}

async function runWorker(config) {
  invariant(config.runNonce && SAFE_ID.test(config.runNonce), 'runner nonce is invalid');
  invariant(config.database?.host === config.postgresContainer
    && config.redis?.host === config.redisContainer
    && config.proxyHost === 'neryth-ai-eval-proxy'
    && config.seedPdfDirectory === '/workspace/tmp/pdfs', 'runner service binding is invalid');
  const migrationEnv = buildMigrationEnvironment(config);
  await run(
    '/usr/local/bin/node',
    ['node_modules/prisma/build/index.js', 'migrate', 'deploy'],
    { cwd: '/workspace/backend', env: migrationEnv },
  );
  const openAiKey = readBoundFile(
    path.join(SECRET_ROOT, 'openai-api-key'),
    'OpenAI runner credential',
    16 * 1024,
  ).toString('utf8').trim();
  invariant(/^sk-[A-Za-z0-9_-]{16,}$/.test(openAiKey), 'OpenAI runner credential is invalid');
  const workerEnv = buildWorkerEnvironment(config, {
    openAiKey, redisHost: config.redis.host, runNonce: config.runNonce,
    expectedSha: config.expectedSha, postgresHost: config.database.host,
  });
  await run(
    '/usr/local/bin/node',
    [
      '-r', './scripts/ai-eval-proxy-bootstrap.cjs',
      '-r', 'ts-node/register/transpile-only',
      'scripts/run-manual-rag-eval.ts', '--worker',
    ],
    { cwd: '/workspace/backend', env: workerEnv },
  );
}

async function runQualityGate(config) {
  invariant(config.signatureFile === 'attestation.sig', 'runner signature binding is invalid');
  await run(
    '/usr/local/bin/node',
    [
      '-r', 'ts-node/register/transpile-only', 'scripts/run-manual-rag-eval.ts',
      '--quality-gate', '/artifacts', '--expected-sha', config.expectedSha,
      '--signature', path.join(CONFIG_ROOT, config.signatureFile),
    ],
    {
      cwd: '/workspace/backend',
      env: fixedEnvironment({
        NODE_ENV: 'production',
        NERYTH_AI_EVAL_TRUSTED_RUNNER: '1',
        NERYTH_AI_EVAL_RUNNER_RECEIPT: '/artifacts/runner-runtime-receipt.json',
        NERYTH_AI_EVAL_EXPECTED_SHA: config.expectedSha,
        NERYTH_AI_EVAL_OUTER_SOURCE_ATTESTED: '1',
      }),
    },
  );
}

async function runDatabaseProbe(config) {
  invariant(config.database?.host === config.postgresContainer,
    'database probe host binding is invalid');
  const { Client } = require('pg');
  const client = new Client({ connectionString: databaseUrl(config, false) });
  await client.connect();
  try {
    const result = await client.query('SELECT current_user AS "user", current_database() AS "database"');
    invariant(result.rowCount === 1
      && result.rows[0]?.user === config.database.application.user
      && result.rows[0]?.database === config.database.name,
    'database application-role readback drifted');
    process.stdout.write(`${JSON.stringify({ status: 'database-role-verified' })}\n`);
  } finally {
    await client.end();
  }
}

async function main() {
  if (process.argv.length === 3 && process.argv[2] === '--write-build-receipt') {
    writeBuildReceipt();
    return;
  }
  invariant(process.argv.length === 2, 'runner entrypoint does not accept caller argv');
  invariant(!process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT,
    'runner refuses Docker authority environment');
  const config = readRuntimeConfig();
  if (config.mode === 'worker') await runWorker(config);
  else if (config.mode === 'database-probe') await runDatabaseProbe(config);
  else await runQualityGate(config);
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`AI eval runner failed: ${String(error?.message || 'unknown').slice(0, 512)}\n`);
    process.exitCode = 1;
  });
}

module.exports = Object.freeze({ buildMigrationEnvironment, buildWorkerEnvironment, databaseUrl });
