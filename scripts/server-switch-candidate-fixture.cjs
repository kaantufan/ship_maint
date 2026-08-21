#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const net = require('node:net');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const HEX40 = /^[a-f0-9]{40}$/;
const NONCE = /^[a-f0-9]{32}$/;
const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const REPO = '/home/nerythdeploy/neryth';

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function canonicalBytes(value) {
  return Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
}

function uuidFrom(seed) {
  const bytes = crypto.createHash('sha256').update(seed).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function buildFixture({ expectedSha, runNonce }) {
  invariant(HEX40.test(expectedSha || ''), 'expected SHA is invalid');
  invariant(NONCE.test(runNonce || ''), 'fixture run nonce is invalid');
  const id = (label) => uuidFrom(`neryth-candidate-fixture-v1\0${expectedSha}\0${runNonce}\0${label}`);
  const fixture = {
    expectedSha, runNonce, viewerRole: 'VIEWER',
    companyAId: id('company-a'), companyBId: id('company-b'),
    viewerId: id('viewer-a'),
    facilityAId: id('facility-a'), facilityBId: id('facility-b'), facilityCId: id('facility-c'),
    assignmentId: id('assignment-a'),
    foreignFacilityWorkOrderId: id('work-order-facility-b'),
    foreignTenantWorkOrderId: id('work-order-company-b'),
  };
  fixture.stateDigest = sha256(canonicalBytes(fixture));
  return fixture;
}

function sqlLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function buildCreateSql(f) {
  const suffix = f.runNonce.slice(0, 12);
  return `\\set ON_ERROR_STOP on
BEGIN;
DO $$
BEGIN
  IF (SELECT count(*) FROM "companies") <> 0
    OR (SELECT count(*) FROM "users") <> 0
    OR (SELECT count(*) FROM "facilities") <> 0
    OR (SELECT count(*) FROM "work_orders") <> 0
    OR (SELECT count(*) FROM "refresh_tokens") <> 0 THEN
    RAISE EXCEPTION 'candidate DB must be tenant-empty before hostile fixture creation';
  END IF;
END $$;
INSERT INTO "companies" ("id","name","subdomain","status","plan","isActive","features","terminology","createdAt","updatedAt") VALUES
  (${sqlLiteral(f.companyAId)},'Candidate Fixture A',${sqlLiteral(`candidate-a-${suffix}`)},'active','basic',true,'{}'::jsonb,'{}'::jsonb,now(),now()),
  (${sqlLiteral(f.companyBId)},'Candidate Fixture B',${sqlLiteral(`candidate-b-${suffix}`)},'active','basic',true,'{}'::jsonb,'{}'::jsonb,now(),now());
INSERT INTO "users" ("id","email","passwordHash","name","role","status","isActive","securityVersion","emailVerified","companyId","createdAt","updatedAt") VALUES
  (${sqlLiteral(f.viewerId)},${sqlLiteral(`candidate-viewer-${suffix}@neryth.test`)},'!candidate-no-login!','Candidate Viewer','VIEWER','APPROVED',true,1,true,${sqlLiteral(f.companyAId)},now(),now());
INSERT INTO "facilities" ("id","name","identifier","sector","isActive","companyId","createdAt","updatedAt") VALUES
  (${sqlLiteral(f.facilityAId)},'Candidate Primary',${sqlLiteral(`CAND-A-${suffix}`)},'DEFAULT',true,${sqlLiteral(f.companyAId)},now(),now()),
  (${sqlLiteral(f.facilityBId)},'Candidate Foreign Facility',${sqlLiteral(`CAND-B-${suffix}`)},'DEFAULT',true,${sqlLiteral(f.companyAId)},now(),now()),
  (${sqlLiteral(f.facilityCId)},'Candidate Foreign Tenant',${sqlLiteral(`CAND-C-${suffix}`)},'DEFAULT',true,${sqlLiteral(f.companyBId)},now(),now());
INSERT INTO "facility_assignments" ("id","userId","facilityId","companyId","createdAt") VALUES
  (${sqlLiteral(f.assignmentId)},${sqlLiteral(f.viewerId)},${sqlLiteral(f.facilityAId)},${sqlLiteral(f.companyAId)},now());
INSERT INTO "work_orders" ("id","workOrderNumber","type","priority","status","title","facilityId","companyId","createdAt","updatedAt") VALUES
  (${sqlLiteral(f.foreignFacilityWorkOrderId)},${sqlLiteral(`CAND-F-${suffix}`)},'PLANNED','MEDIUM','OPEN','Candidate foreign facility',${sqlLiteral(f.facilityBId)},${sqlLiteral(f.companyAId)},now(),now()),
  (${sqlLiteral(f.foreignTenantWorkOrderId)},${sqlLiteral(`CAND-T-${suffix}`)},'PLANNED','MEDIUM','OPEN','Candidate foreign tenant',${sqlLiteral(f.facilityCId)},${sqlLiteral(f.companyBId)},now(),now());
COMMIT;
SELECT json_build_object(
  'companies',(SELECT count(*) FROM "companies"),
  'users',(SELECT count(*) FROM "users"),
  'facilities',(SELECT count(*) FROM "facilities"),
  'assignments',(SELECT count(*) FROM "facility_assignments"),
  'workOrders',(SELECT count(*) FROM "work_orders"),
  'refreshTokens',(SELECT count(*) FROM "refresh_tokens"),
  'foreignTenantWorkOrderExists',(SELECT count(*)=1 FROM "work_orders" WHERE "id"=${sqlLiteral(f.foreignTenantWorkOrderId)} AND "companyId"=${sqlLiteral(f.companyBId)}),
  'foreignFacilityWorkOrderExists',(SELECT count(*)=1 FROM "work_orders" WHERE "id"=${sqlLiteral(f.foreignFacilityWorkOrderId)} AND "companyId"=${sqlLiteral(f.companyAId)} AND "facilityId"=${sqlLiteral(f.facilityBId)}),
  'viewerAssignedOnlyPrimaryFacility',(SELECT count(*)=1 FROM "facility_assignments" WHERE "userId"=${sqlLiteral(f.viewerId)} AND "facilityId"=${sqlLiteral(f.facilityAId)}));
`;
}

function buildCleanupSql(f) {
  return `\\set ON_ERROR_STOP on
BEGIN;
DELETE FROM "companies" WHERE "id" IN (${sqlLiteral(f.companyAId)},${sqlLiteral(f.companyBId)});
COMMIT;
SELECT json_build_object(
  'companies',(SELECT count(*) FROM "companies"),
  'users',(SELECT count(*) FROM "users"),
  'facilities',(SELECT count(*) FROM "facilities"),
  'assignments',(SELECT count(*) FROM "facility_assignments"),
  'workOrders',(SELECT count(*) FROM "work_orders"),
  'refreshTokens',(SELECT count(*) FROM "refresh_tokens"));
`;
}

function validateAttestation(value, fixture) {
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-candidate-fixture-attestation'
    && value.result === 'READY' && value.expectedSha === fixture.expectedSha
    && value.runNonce === fixture.runNonce && value.stateDigest === fixture.stateDigest,
  'fixture attestation identity is invalid');
  const expected = { companies: 2, users: 1, facilities: 3, assignments: 1, workOrders: 2, refreshTokens: 0 };
  invariant(Object.entries(expected).every(([key, count]) => value.counts?.[key] === count),
    'fixture attestation counts are invalid');
  invariant(value.relations?.foreignTenantWorkOrderExists === true
    && value.relations?.foreignFacilityWorkOrderExists === true
    && value.relations?.viewerAssignedOnlyPrimaryFacility === true,
  'fixture attestation relation proof is invalid');
  return value;
}

function validateCleanupReceipt(value, expected) {
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-candidate-fixture-cleanup'
    && value.result === 'CLEAN' && value.expectedSha === expected.expectedSha
    && value.runNonce === expected.runNonce && value.stateDigest === expected.stateDigest
    && value.attestationSha256 === expected.attestationSha256,
  'fixture cleanup receipt identity is invalid');
  invariant(['companies', 'users', 'facilities', 'assignments', 'workOrders', 'refreshTokens']
    .every((key) => value.zeros?.[key] === 0), 'fixture cleanup zero proof is invalid');
  invariant(value.tokenDenied === true, 'fixture cleanup token denial proof is missing');
  invariant(value.cacheInvalidationPublished === true, 'fixture cleanup cache invalidation proof is missing');
  invariant(value.tokenArtifactRemoved === true, 'fixture cleanup token artifact removal proof is missing');
  return value;
}

function isPublicIpv4(ip) {
  if (!net.isIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168));
}

function validateSecret(value, expectedSha) {
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-candidate-fixture-secret'
    && value.expectedSha === expectedSha && JWT.test(value.accessToken || ''), 'fixture secret identity is invalid');
  const rebuilt = buildFixture({ expectedSha, runNonce: value.fixture?.runNonce });
  invariant(JSON.stringify(value.fixture) === JSON.stringify(rebuilt), 'fixture secret state is not canonical');
  invariant(/^[A-Za-z0-9._-]+$/.test(value.sshAlias || '') && path.isAbsolute(value.knownHostsFile || '')
    && isPublicIpv4(value.targetIp), 'fixture secret target authority is invalid');
  assertOwnerOnlyPath(value.knownHostsFile, true);
  return value;
}

function assertOwnerOnlyPath(file, mustExist = true) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file, 'artifact path must be canonical and absolute');
  const target = mustExist ? file : path.dirname(file);
  const stat = fs.lstatSync(target);
  invariant((mustExist ? stat.isFile() : stat.isDirectory()) && !stat.isSymbolicLink(), 'artifact path is unsafe');
  invariant(stat.uid === process.getuid() && (stat.mode & 0o077) === 0, 'artifact path must be owner-only');
}

function writeOwnerOnlyExclusive(file, bytes) {
  assertOwnerOnlyPath(file, false);
  let descriptor;
  try {
    descriptor = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    fs.writeFileSync(descriptor, bytes);
    fs.fsyncSync(descriptor);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function readOwnerOnlyJson(file) {
  assertOwnerOnlyPath(file, true);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function trustedExecutable(name) {
  for (const directory of String(process.env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(directory)) continue;
    const candidate = path.join(directory, name);
    try {
      const resolved = fs.realpathSync(candidate);
      const stat = fs.statSync(resolved);
      if (stat.isFile() && (stat.mode & 0o111) !== 0 && (stat.mode & 0o022) === 0
        && (stat.uid === 0 || stat.uid === process.getuid())) return resolved;
    } catch { /* keep searching */ }
  }
  throw new Error(`trusted executable is unavailable: ${name}`);
}

function sshArguments(config, command) {
  return [
    '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${config.knownHostsFile}`,
    '-o', 'PermitLocalCommand=no', '-o', 'ProxyCommand=none', '-o', 'ProxyJump=none',
    config.sshAlias, command,
  ];
}

function runRemote(config, command, input) {
  const ssh = trustedExecutable('ssh');
  const result = spawnSync(ssh, sshArguments(config, command), {
    input, encoding: 'utf8', timeout: 120000, env: { PATH: process.env.PATH, HOME: process.env.HOME || '' },
  });
  invariant(result.status === 0, `candidate fixture remote command failed: ${String(result.stderr).trim().slice(0, 300)}`);
  return result.stdout;
}

const PSQL_COMMAND = `cd ${REPO} && /usr/bin/docker compose -f docker-compose.prod.yml exec -T db /bin/sh -ceu 'exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'`;
const TOKEN_SCRIPT = `'use strict';
const jwt=require('jsonwebtoken');
const {PrismaClient}=require('@prisma/client');
const {USER_AUTHORIZATION_STATE_SELECT,buildUserAuthorizationVersion}=require('/app/dist/utils/userAuthorizationVersion');
(async()=>{const prisma=new PrismaClient();try{const user=await prisma.user.findUnique({where:{id:process.argv[2]},select:USER_AUTHORIZATION_STATE_SELECT});if(!user)throw new Error('fixture user missing');const token=jwt.sign({userId:user.id,email:user.email,role:user.role,companyId:user.companyId,type:'user',authzVersion:buildUserAuthorizationVersion(user),securityVersion:user.securityVersion},process.env.JWT_SECRET,{algorithm:'HS256',expiresIn:'45m'});process.stdout.write(token+'\\n');}finally{await prisma.$disconnect();}})().catch(()=>process.exit(1));`;

function lastJson(output) {
  const line = String(output).trim().split(/\r?\n/).reverse().find((item) => item.trim().startsWith('{'));
  invariant(line, 'candidate fixture database proof is missing');
  return JSON.parse(line);
}

function createFixture(args) {
  const fixture = buildFixture(args);
  assertOwnerOnlyPath(args.secretOut, false);
  assertOwnerOnlyPath(args.attestationOut, false);
  invariant(args.secretOut !== args.attestationOut && !fs.existsSync(args.secretOut) && !fs.existsSync(args.attestationOut),
    'fixture output paths must be distinct and absent');
  try {
    const proof = lastJson(runRemote(args, PSQL_COMMAND, buildCreateSql(fixture)));
    const attestation = {
      schemaVersion: 1, kind: 'server-switch-candidate-fixture-attestation', expectedSha: fixture.expectedSha,
      result: 'READY', runNonce: fixture.runNonce, stateDigest: fixture.stateDigest,
      counts: { companies: proof.companies, users: proof.users, facilities: proof.facilities,
        assignments: proof.assignments, workOrders: proof.workOrders, refreshTokens: proof.refreshTokens },
      relations: { foreignTenantWorkOrderExists: proof.foreignTenantWorkOrderExists,
        foreignFacilityWorkOrderExists: proof.foreignFacilityWorkOrderExists,
        viewerAssignedOnlyPrimaryFacility: proof.viewerAssignedOnlyPrimaryFacility },
    };
    validateAttestation(attestation, fixture);
    const tokenCommand = `cd ${REPO} && /usr/bin/docker compose -f docker-compose.prod.yml exec -T backend /usr/local/bin/node - ${fixture.viewerId}`;
    const token = String(runRemote(args, tokenCommand, TOKEN_SCRIPT)).trim().split(/\r?\n/).find((line) => JWT.test(line));
    invariant(JWT.test(token || ''), 'fixture access token issuance failed');
    const secret = { schemaVersion: 1, kind: 'server-switch-candidate-fixture-secret', expectedSha: fixture.expectedSha,
      fixture, accessToken: token, sshAlias: args.sshAlias, knownHostsFile: args.knownHostsFile, targetIp: args.targetIp };
    validateSecret(secret, fixture.expectedSha);
    writeOwnerOnlyExclusive(args.attestationOut, canonicalBytes(attestation));
    writeOwnerOnlyExclusive(args.secretOut, canonicalBytes(secret));
    return attestation;
  } catch (error) {
    try {
      const rollback = lastJson(runRemote(args, PSQL_COMMAND, buildCleanupSql(fixture)));
      invariant(['companies', 'users', 'facilities', 'assignments', 'workOrders', 'refreshTokens']
        .every((key) => rollback[key] === 0), 'fixture create rollback did not restore tenant zeroes');
    } catch (rollbackError) {
      throw new Error(`${error.message}; fixture create rollback failed: ${rollbackError.message}`, { cause: rollbackError });
    }
    throw error;
  }
}

function probeTokenDenied(targetIp, token) {
  return new Promise((resolve, reject) => {
    let tlsVerified = false;
    const request = https.request({ hostname: 'app.neryth.com', servername: 'app.neryth.com', path: '/api/v1/api-keys',
      method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, timeout: 5000,
      lookup: (_host, _options, callback) => callback(null, targetIp, 4) }, (response) => {
      response.resume();
      response.once('end', () => resolve(tlsVerified && response.statusCode === 401));
    });
    request.once('socket', (socket) => socket.once('secureConnect', () => { tlsVerified = socket.authorized; }));
    request.once('timeout', () => request.destroy(new Error('token denial probe timed out')));
    request.once('error', reject);
    request.end();
  });
}

async function cleanupFixture(args) {
  const secret = validateSecret(readOwnerOnlyJson(args.secret), args.expectedSha);
  assertOwnerOnlyPath(args.attestation, true);
  const attestationBytes = fs.readFileSync(args.attestation);
  const attestationSha256 = sha256(attestationBytes);
  validateAttestation(JSON.parse(attestationBytes), secret.fixture);
  const proof = lastJson(runRemote(secret, PSQL_COMMAND, buildCleanupSql(secret.fixture)));
  const publishCommand = `cd ${REPO} && /usr/bin/docker compose -f docker-compose.prod.yml exec -T redis /bin/sh -ceu 'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning publish user-cache:invalidate "$1"' sh ${secret.fixture.viewerId}`;
  const published = Number(String(runRemote(secret, publishCommand)).trim().split(/\s+/).pop()) >= 1;
  await new Promise((resolve) => setTimeout(resolve, 11000));
  const tokenDenied = await probeTokenDenied(secret.targetIp, secret.accessToken);
  const receipt = {
    schemaVersion: 1, kind: 'server-switch-candidate-fixture-cleanup', expectedSha: args.expectedSha,
    result: 'CLEAN', runNonce: secret.fixture.runNonce, stateDigest: secret.fixture.stateDigest,
    attestationSha256, zeros: { companies: proof.companies, users: proof.users, facilities: proof.facilities,
      assignments: proof.assignments, workOrders: proof.workOrders, refreshTokens: proof.refreshTokens },
    tokenDenied, cacheInvalidationPublished: published, tokenArtifactRemoved: true,
  };
  validateCleanupReceipt(receipt, { expectedSha: args.expectedSha, runNonce: secret.fixture.runNonce,
    stateDigest: secret.fixture.stateDigest, attestationSha256 });
  fs.unlinkSync(args.secret);
  invariant(!fs.existsSync(args.secret), 'fixture secret token artifact was not removed');
  writeOwnerOnlyExclusive(args.receiptOut, canonicalBytes(receipt));
  return receipt;
}

function parseCli(argv) {
  const values = {};
  let mode;
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (key === '--create' || key === '--cleanup') { invariant(!mode, 'choose one fixture mode'); mode = key.slice(2); continue; }
    invariant(key.startsWith('--') && index + 1 < argv.length, 'fixture argument is invalid');
    values[key.slice(2).replace(/-([a-z])/g, (_m, c) => c.toUpperCase())] = argv[++index];
  }
  invariant(mode && HEX40.test(values.expectedSha || ''), 'fixture mode or expected SHA is invalid');
  if (mode === 'create') {
    invariant(NONCE.test(values.runNonce || '') && /^[A-Za-z0-9._-]+$/.test(values.sshAlias || '')
      && isPublicIpv4(values.targetIp) && path.isAbsolute(values.knownHostsFile || '')
      && path.isAbsolute(values.secretOut || '') && path.isAbsolute(values.attestationOut || ''), 'fixture create arguments are invalid');
  } else {
    invariant(path.isAbsolute(values.secret || '') && path.isAbsolute(values.attestation || '')
      && path.isAbsolute(values.receiptOut || ''), 'fixture cleanup arguments are invalid');
  }
  return { mode, ...values };
}

async function main() {
  try {
    const args = parseCli(process.argv.slice(2));
    if (args.mode === 'create') createFixture(args);
    else await cleanupFixture(args);
    process.stdout.write(`SERVER_SWITCH_CANDIDATE_FIXTURE mode=${args.mode} result=PASS sha=${args.expectedSha}\n`);
  } catch (error) {
    process.stderr.write(`ERROR: ${String(error.message).replace(/[\r\n]/g, ' ')}\n`);
    process.exitCode = 1;
  }
}

if (require.main === module) void main();

module.exports = { buildCleanupSql, buildCreateSql, buildFixture, canonicalBytes, cleanupFixture,
  createFixture, probeTokenDenied, sha256, validateAttestation, validateCleanupReceipt, validateSecret,
  writeOwnerOnlyExclusive };
