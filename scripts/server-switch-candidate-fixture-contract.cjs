'use strict';

const crypto = require('node:crypto');

const HEX40 = /^[a-f0-9]{40}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const NONCE = /^[a-f0-9]{32}$/;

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

function buildFixture({ expectedSha, runNonce, requestSha256 }) {
  invariant(HEX40.test(expectedSha || ''), 'expected SHA is invalid');
  invariant(NONCE.test(runNonce || ''), 'fixture run nonce is invalid');
  invariant(HEX64.test(requestSha256 || ''), 'fixture request digest is invalid');
  const id = (label) => uuidFrom(`neryth-candidate-fixture-v1\0${expectedSha}\0${runNonce}\0${label}`);
  const fixture = {
    expectedSha, runNonce, requestSha256, viewerRole: 'VIEWER',
    companyAId: id('company-a'), companyBId: id('company-b'),
    viewerId: id('viewer-a'), technicianId: id('technician-a'), adminId: id('admin-a'),
    facilityAId: id('facility-a'), facilityBId: id('facility-b'), facilityCId: id('facility-c'),
    assignmentId: id('assignment-a'), technicianAssignmentId: id('assignment-technician-a'),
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
  (${sqlLiteral(f.viewerId)},${sqlLiteral(`candidate-viewer-${suffix}@neryth.test`)},'!candidate-no-login!','Candidate Viewer','VIEWER','APPROVED',true,1,true,${sqlLiteral(f.companyAId)},now(),now()),
  (${sqlLiteral(f.technicianId)},${sqlLiteral(`candidate-technician-${suffix}@neryth.test`)},'!candidate-no-login!','Candidate Technician','TECHNICIAN','APPROVED',true,1,true,${sqlLiteral(f.companyAId)},now(),now()),
  (${sqlLiteral(f.adminId)},${sqlLiteral(`candidate-admin-${suffix}@neryth.test`)},'!candidate-no-login!','Candidate Delete Admin','ADMIN','APPROVED',true,1,true,${sqlLiteral(f.companyAId)},now(),now());
INSERT INTO "facilities" ("id","name","identifier","sector","isActive","companyId","createdAt","updatedAt") VALUES
  (${sqlLiteral(f.facilityAId)},'Candidate Primary',${sqlLiteral(`CAND-A-${suffix}`)},'DEFAULT',true,${sqlLiteral(f.companyAId)},now(),now()),
  (${sqlLiteral(f.facilityBId)},'Candidate Foreign Facility',${sqlLiteral(`CAND-B-${suffix}`)},'DEFAULT',true,${sqlLiteral(f.companyAId)},now(),now()),
  (${sqlLiteral(f.facilityCId)},'Candidate Foreign Tenant',${sqlLiteral(`CAND-C-${suffix}`)},'DEFAULT',true,${sqlLiteral(f.companyBId)},now(),now());
INSERT INTO "facility_assignments" ("id","userId","facilityId","companyId","createdAt") VALUES
  (${sqlLiteral(f.assignmentId)},${sqlLiteral(f.viewerId)},${sqlLiteral(f.facilityAId)},${sqlLiteral(f.companyAId)},now()),
  (${sqlLiteral(f.technicianAssignmentId)},${sqlLiteral(f.technicianId)},${sqlLiteral(f.facilityAId)},${sqlLiteral(f.companyAId)},now());
INSERT INTO "work_orders" ("id","workOrderNumber","type","priority","status","title","facilityId","companyId","createdAt","updatedAt") VALUES
  (${sqlLiteral(f.foreignFacilityWorkOrderId)},${sqlLiteral(`CAND-F-${suffix}`)},'PLANNED','MEDIUM','OPEN','Candidate foreign facility',${sqlLiteral(f.facilityBId)},${sqlLiteral(f.companyAId)},now(),now()),
  (${sqlLiteral(f.foreignTenantWorkOrderId)},${sqlLiteral(`CAND-T-${suffix}`)},'PLANNED','MEDIUM','OPEN','Candidate foreign tenant',${sqlLiteral(f.facilityCId)},${sqlLiteral(f.companyBId)},now(),now());
COMMIT;
${buildVerifySql(f)}`;
}

function buildVerifySql(f) {
  return `\\set ON_ERROR_STOP on
SELECT json_build_object(
  'companies',(SELECT count(*) FROM "companies"),
  'users',(SELECT count(*) FROM "users"),
  'facilities',(SELECT count(*) FROM "facilities"),
  'assignments',(SELECT count(*) FROM "facility_assignments"),
  'workOrders',(SELECT count(*) FROM "work_orders"),
  'refreshTokens',(SELECT count(*) FROM "refresh_tokens"),
  'foreignTenantWorkOrderExists',(SELECT count(*)=1 FROM "work_orders" WHERE "id"=${sqlLiteral(f.foreignTenantWorkOrderId)} AND "companyId"=${sqlLiteral(f.companyBId)} AND "facilityId"=${sqlLiteral(f.facilityCId)}),
  'foreignFacilityWorkOrderExists',(SELECT count(*)=1 FROM "work_orders" WHERE "id"=${sqlLiteral(f.foreignFacilityWorkOrderId)} AND "companyId"=${sqlLiteral(f.companyAId)} AND "facilityId"=${sqlLiteral(f.facilityBId)}),
  'viewerAssignedOnlyPrimaryFacility',(SELECT count(*)=1 FROM "facility_assignments" WHERE "userId"=${sqlLiteral(f.viewerId)} AND "facilityId"=${sqlLiteral(f.facilityAId)} AND "companyId"=${sqlLiteral(f.companyAId)}),
  'technicianAssignedOnlyPrimaryFacility',(SELECT count(*)=1 FROM "facility_assignments" WHERE "userId"=${sqlLiteral(f.technicianId)} AND "facilityId"=${sqlLiteral(f.facilityAId)} AND "companyId"=${sqlLiteral(f.companyAId)}),
  'adminDeleteAuthorized',(SELECT count(*)=1 FROM "users" WHERE "id"=${sqlLiteral(f.adminId)} AND "companyId"=${sqlLiteral(f.companyAId)} AND "role"='ADMIN'),
  'postAuthorizedDeleteForeignTenantRowExists',(SELECT count(*)=1 FROM "work_orders" WHERE "id"=${sqlLiteral(f.foreignTenantWorkOrderId)} AND "companyId"=${sqlLiteral(f.companyBId)} AND "facilityId"=${sqlLiteral(f.facilityCId)}));
`;
}

function buildPostAuthorizedDeleteSql(f) {
  return `\\set ON_ERROR_STOP on
SELECT json_build_object(
  'postAuthorizedDeleteForeignTenantRowExists',(SELECT count(*)=1 FROM "work_orders" WHERE "id"=${sqlLiteral(f.foreignTenantWorkOrderId)} AND "companyId"=${sqlLiteral(f.companyBId)} AND "facilityId"=${sqlLiteral(f.facilityCId)}),
  'adminDeleteAuthorized',(SELECT count(*)=1 FROM "users" WHERE "id"=${sqlLiteral(f.adminId)} AND "companyId"=${sqlLiteral(f.companyAId)} AND "role"='ADMIN'));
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

function buildTokenScript() {
  return `'use strict';
const jwt=require('jsonwebtoken');
const {PrismaClient}=require('@prisma/client');
const {USER_AUTHORIZATION_STATE_SELECT,buildUserAuthorizationVersion}=require('/app/dist/utils/userAuthorizationVersion');
(async()=>{const prisma=new PrismaClient();try{const user=await prisma.user.findUnique({where:{id:process.argv[2]},select:USER_AUTHORIZATION_STATE_SELECT});if(!user)throw new Error('fixture user missing');const token=jwt.sign({userId:user.id,email:user.email,role:user.role,companyId:user.companyId,type:'user',authzVersion:buildUserAuthorizationVersion(user),securityVersion:user.securityVersion},process.env.JWT_SECRET,{algorithm:'HS256',expiresIn:'45m'});process.stdout.write(token+'\\n');}finally{await prisma.$disconnect();}})().catch(()=>process.exit(1));`;
}

module.exports = { buildCleanupSql, buildCreateSql, buildFixture, buildPostAuthorizedDeleteSql,
  buildTokenScript, buildVerifySql, canonicalBytes, sha256 };
