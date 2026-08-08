#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const RESET_DATABASE = 'neryth_reset_test';
const RESET_USER = 'neryth_reset_test';
const COMMENT_PREFIX = 'NERYTH_DISPOSABLE_PASSWORD_RESET:';
const ACK = 'NERYTH_DISPOSABLE_PASSWORD_RESET';
const POSTGRES_IMAGE = 'pgvector/pgvector:0.8.2-pg16-bookworm';

function privateRecord(recordPath) {
  const stat = fs.lstatSync(recordPath);
  const parent = fs.lstatSync(path.dirname(recordPath));
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o600) {
    throw new Error('Password-reset ownership record must be a mode-0600 regular file.');
  }
  if (!parent.isDirectory() || parent.isSymbolicLink() || (parent.mode & 0o077) !== 0) {
    throw new Error('Password-reset ownership record parent must be private.');
  }
  if (typeof process.getuid === 'function' && (stat.uid !== process.getuid() || parent.uid !== process.getuid())) {
    throw new Error('Password-reset ownership record must be owner-controlled.');
  }
}

function readRecord(recordPath) {
  privateRecord(recordPath);
  const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
  if (record.schemaVersion !== 1 || !['intent', 'creating', 'ready', 'dropped'].includes(record.state)) {
    throw new Error('Password-reset ownership record has an invalid state.');
  }
  if (!/^[a-f0-9]{64}$/.test(record.postgresId ?? '')
    || !/^[a-f0-9]{48}$/.test(record.bootstrapLabel ?? '')
    || !/^[a-f0-9]{64}$/.test(record.password ?? '')
    || !/^[a-f0-9]{64}$/.test(record.sentinel ?? '')
    || !Number.isInteger(record.postgresPort)
    || record.postgresPort < 1
    || record.postgresPort > 65535
    || record.postgresUser?.match(/^[A-Za-z0-9_]+$/)?.[0] !== record.postgresUser
    || record.postgresDatabase?.match(/^[A-Za-z0-9_]+$/)?.[0] !== record.postgresDatabase
    || record.database !== RESET_DATABASE
    || record.user !== RESET_USER
    || record.ack !== ACK) {
    throw new Error('Password-reset ownership record is invalid.');
  }
  return record;
}

function docker(args, input) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    input,
    maxBuffer: 1024 * 1024,
  });
  if (result.status !== 0) throw new Error('Password-reset owned database command failed.');
  return result.stdout.trim();
}

function attestContainer(record) {
  const inspect = JSON.parse(docker(['inspect', record.postgresId]))[0];
  assertContainerIdentity(inspect, record);
}

function assertContainerIdentity(inspect, record) {
  const binding = inspect?.NetworkSettings?.Ports?.['5432/tcp']?.[0];
  if (inspect?.Id !== record.postgresId
    || inspect?.Config?.Image !== POSTGRES_IMAGE
    || inspect?.Config?.Labels?.['com.neryth.guard'] !== record.bootstrapLabel
    || binding?.HostIp !== '127.0.0.1'
    || binding?.HostPort !== String(record.postgresPort)) {
    throw new Error('Password-reset PostgreSQL container attestation failed.');
  }
}

function psql(record, sql, tuplesOnly = false, database = record.postgresDatabase) {
  const args = [
    'exec', '-i', record.postgresId,
    'psql', '-X', '-v', 'ON_ERROR_STOP=1',
    '-U', record.postgresUser, '-d', database,
  ];
  if (tuplesOnly) args.push('-A', '-t');
  return docker(args, sql);
}

function expectedComment(record) {
  return `${COMMENT_PREFIX}${record.sentinel}`;
}

function quoteLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function readIdentity(record) {
  const output = psql(record, `
SELECT json_build_object(
  'database', COALESCE((
    SELECT d.datname || '|' || r.rolname || '|' || COALESCE(shobj_description(d.oid, 'pg_database'), '')
    FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
    WHERE d.datname = '${RESET_DATABASE}'
  ), ''),
  'role', COALESCE((
    SELECT rolname || '|' || COALESCE(shobj_description(oid, 'pg_authid'), '')
    FROM pg_roles WHERE rolname = '${RESET_USER}'
  ), '')
)::text;
`, true);
  const identity = JSON.parse(output);
  if (typeof identity?.database !== 'string' || typeof identity?.role !== 'string') {
    throw new Error('Password-reset sibling database identity query was invalid.');
  }
  return identity;
}

function assertReadyIdentity(record) {
  const identity = readIdentity(record);
  const comment = expectedComment(record);
  if (identity.database !== `${RESET_DATABASE}|${RESET_USER}|${comment}`
    || identity.role !== `${RESET_USER}|${comment}`) {
    throw new Error('Password-reset sibling database identity attestation failed.');
  }
}

function assertAbsentIdentity(identity) {
  if (identity.database || identity.role) {
    throw new Error('Password-reset sibling database or role already exists.');
  }
}

function assertDroppableIdentity(record, identity) {
  const comment = expectedComment(record);
  const allowedDatabaseIdentities = record.state === 'creating'
    ? new Set([`${RESET_DATABASE}|${RESET_USER}|`, `${RESET_DATABASE}|${RESET_USER}|${comment}`])
    : new Set([`${RESET_DATABASE}|${RESET_USER}|${comment}`]);
  const allowedRoleIdentities = record.state === 'creating'
    ? new Set([`${RESET_USER}|`, `${RESET_USER}|${comment}`])
    : new Set([`${RESET_USER}|${comment}`]);
  if (identity.database && !allowedDatabaseIdentities.has(identity.database)) {
    throw new Error('Refusing to drop an unattested password-reset database.');
  }
  if (identity.role && !allowedRoleIdentities.has(identity.role)) {
    throw new Error('Refusing to drop an unattested password-reset role.');
  }
}

function writeRecord(recordPath, record) {
  const temporary = `${recordPath}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, `${JSON.stringify(record)}\n`, { flag: 'wx', mode: 0o600 });
  fs.renameSync(temporary, recordPath);
  fs.chmodSync(recordPath, 0o600);
}

function create(recordPath, record) {
  if (record.state !== 'intent') throw new Error('Password-reset create requires an intent record.');
  attestContainer(record);
  const identity = readIdentity(record);
  assertAbsentIdentity(identity);
  writeRecord(recordPath, { ...record, state: 'creating' });
  const comment = quoteLiteral(expectedComment(record));
  psql(record, `
CREATE ROLE ${RESET_USER} LOGIN PASSWORD ${quoteLiteral(record.password)};
COMMENT ON ROLE ${RESET_USER} IS ${comment};
CREATE DATABASE ${RESET_DATABASE} OWNER ${RESET_USER};
COMMENT ON DATABASE ${RESET_DATABASE} IS ${comment};
`);
  psql(record, 'CREATE EXTENSION IF NOT EXISTS "vector";', false, RESET_DATABASE);
  assertReadyIdentity(record);
  writeRecord(recordPath, { ...record, state: 'ready' });
  process.stdout.write('PASSWORD_RESET_DB_READY\n');
}

function drop(recordPath, record) {
  attestContainer(record);
  const identity = readIdentity(record);
  if (record.state === 'intent') {
    if (identity.database || identity.role) {
      throw new Error('Refusing password-reset cleanup before ownership was established.');
    }
    writeRecord(recordPath, { ...record, state: 'dropped', password: '0'.repeat(64) });
    process.stdout.write('PASSWORD_RESET_DB_ZERO databases=0 roles=0\n');
    return;
  }
  assertDroppableIdentity(record, identity);
  psql(record, `
SELECT pg_terminate_backend(pid) FROM pg_stat_activity
WHERE datname = '${RESET_DATABASE}' AND pid <> pg_backend_pid();
DROP DATABASE IF EXISTS ${RESET_DATABASE};
DROP ROLE IF EXISTS ${RESET_USER};
`);
  const residue = readIdentity(record);
  if (residue.database || residue.role) throw new Error('Password-reset sibling database cleanup left residue.');
  writeRecord(recordPath, { ...record, state: 'dropped', password: '0'.repeat(64) });
  process.stdout.write('PASSWORD_RESET_DB_ZERO databases=0 roles=0\n');
}

function main() {
  const operation = process.argv[2];
  const recordPath = process.argv[3];
  if (!['create', 'attest', 'drop'].includes(operation) || !recordPath) {
    throw new Error('Usage: guarded-password-reset-db.cjs <create|attest|drop> <ownership-record>');
  }
  const record = readRecord(recordPath);
  if (operation === 'create') return create(recordPath, record);
  if (operation === 'attest') {
    if (record.state !== 'ready') throw new Error('Password-reset attestation requires a ready record.');
    attestContainer(record);
    assertReadyIdentity(record);
    process.stdout.write('PASSWORD_RESET_DB_ATTESTED\n');
    return;
  }
  drop(recordPath, record);
}

module.exports = {
  assertAbsentIdentity,
  assertContainerIdentity,
  assertDroppableIdentity,
  assertReadyIdentity,
  expectedComment,
  readRecord,
};
if (require.main === module) {
  try { main(); } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'Password-reset database operation failed.'}\n`);
    process.exit(1);
  }
}
