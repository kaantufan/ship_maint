#!/usr/bin/env node
'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { readRecord } = require('./guarded-password-reset-db.cjs');

function run(file, args, options) {
  const result = spawnSync(file, args, { stdio: 'inherit', ...options });
  if (result.error || result.status !== 0) process.exit(result.status || 1);
}

function main() {
  const recordPath = process.argv[2];
  const rawOutput = process.argv[3];
  if (!recordPath || !rawOutput || !path.isAbsolute(rawOutput)) {
    throw new Error('Password-reset phase requires an ownership record and absolute result path.');
  }
  const record = readRecord(recordPath);
  if (record.state !== 'ready') throw new Error('Password-reset phase requires an attested ready database.');
  const repoRoot = path.resolve(__dirname, '..');
  const backendRoot = path.join(repoRoot, 'backend');
  const databaseHelper = path.join(__dirname, 'guarded-password-reset-db.cjs');
  const networkPreload = path.join(__dirname, 'guarded-loopback-connect-only.cjs');
  const databaseUrl = `postgresql://${record.user}:${record.password}@127.0.0.1:${record.postgresPort}/${record.database}?schema=public`;
  const environment = {
    PATH: process.env.PATH || '',
    HOME: process.env.HOME || '',
    TMPDIR: process.env.TMPDIR || '/tmp',
    NODE_ENV: 'test',
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    DATABASE_URL: databaseUrl,
    DIRECT_URL: databaseUrl,
    NERYTH_PASSWORD_RESET_TEST_DATABASE_URL: databaseUrl,
    NERYTH_PASSWORD_RESET_TEST_ACK: record.ack,
    NERYTH_PASSWORD_RESET_TEST_SENTINEL: record.sentinel,
    NERYTH_PASSWORD_RESET_LIFECYCLE_ONLY: 'NERYTH_GUARDED_RELEASE',
    NERYTH_GUARDED_TEST_NETWORK: 'NERYTH_DISPOSABLE_RELEASE',
    NERYTH_GUARDED_LOOPBACK_PORTS: String(record.postgresPort),
    NODE_OPTIONS: `--require=${networkPreload}`,
    TURNSTILE_ALLOW_NON_PRODUCTION_BYPASS: 'true',
  };
  const helperEnvironment = {
    PATH: environment.PATH,
    HOME: environment.HOME,
    TMPDIR: environment.TMPDIR,
    NODE_ENV: environment.NODE_ENV,
    NERYTH_GUARDED_TEST_NETWORK: environment.NERYTH_GUARDED_TEST_NETWORK,
    NERYTH_GUARDED_LOOPBACK_PORTS: environment.NERYTH_GUARDED_LOOPBACK_PORTS,
    NODE_OPTIONS: environment.NODE_OPTIONS,
  };

  run(process.execPath, [databaseHelper, 'attest', recordPath], { env: helperEnvironment });
  run(process.execPath, [path.join(backendRoot, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], {
    cwd: backendRoot,
    env: environment,
  });
  run(process.execPath, [
    path.join(backendRoot, 'node_modules/vitest/vitest.mjs'),
    'run', 'src/routes/authPasswordReset.integration.test.ts',
    '--no-file-parallelism', '--maxWorkers=1',
    '--reporter=json', `--outputFile=${rawOutput}`,
  ], { cwd: backendRoot, env: environment });
}

try { main(); } catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : 'Password-reset phase failed.'}\n`);
  process.exit(1);
}
