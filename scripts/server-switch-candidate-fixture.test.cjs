const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  buildFixture,
  buildCreateSql,
  buildCleanupSql,
  validateAttestation,
  validateCleanupReceipt,
  validateSecret,
  writeOwnerOnlyExclusive,
} = require('./server-switch-candidate-fixture.cjs');

const sha = 'a'.repeat(40);

test('fixture proves a real foreign tenant row, same-tenant foreign facility row, and viewer RBAC identity', () => {
  const fixture = buildFixture({ expectedSha: sha, runNonce: 'b'.repeat(32) });
  assert.notEqual(fixture.companyAId, fixture.companyBId);
  assert.notEqual(fixture.facilityAId, fixture.facilityBId);
  assert.equal(fixture.viewerRole, 'VIEWER');
  const sql = buildCreateSql(fixture);
  assert.match(sql, /INSERT INTO "companies"/);
  assert.match(sql, /INSERT INTO "facility_assignments"/);
  assert.match(sql, /INSERT INTO "work_orders"/);
  assert.match(sql, /candidate DB must be tenant-empty/);
  assert.doesNotMatch(sql, /admin_users|admin_sessions|provider_/);
});

test('cleanup is exact-run scoped, cascades fixture companies, and proves global tenant zeroes', () => {
  const fixture = buildFixture({ expectedSha: sha, runNonce: 'c'.repeat(32) });
  const sql = buildCleanupSql(fixture);
  assert.match(sql, /DELETE FROM "companies"/);
  assert.match(sql, /companies.*users.*facilities.*facility_assignments.*work_orders.*refresh_tokens/s);
  assert.doesNotMatch(sql, /TRUNCATE|DROP|admin_/);
});

test('attestation and cleanup contracts bind SHA, nonce, state digest, zero proof, and token denial', () => {
  const fixture = buildFixture({ expectedSha: sha, runNonce: 'd'.repeat(32) });
  const attestation = {
    schemaVersion: 1, kind: 'server-switch-candidate-fixture-attestation', expectedSha: sha,
    result: 'READY', runNonce: fixture.runNonce, stateDigest: fixture.stateDigest,
    counts: { companies: 2, users: 1, facilities: 3, assignments: 1, workOrders: 2, refreshTokens: 0 },
    relations: { foreignTenantWorkOrderExists: true, foreignFacilityWorkOrderExists: true, viewerAssignedOnlyPrimaryFacility: true },
  };
  validateAttestation(attestation, fixture);
  const cleanup = {
    schemaVersion: 1, kind: 'server-switch-candidate-fixture-cleanup', expectedSha: sha,
    result: 'CLEAN', runNonce: fixture.runNonce, stateDigest: fixture.stateDigest,
    attestationSha256: 'e'.repeat(64),
    zeros: { companies: 0, users: 0, facilities: 0, assignments: 0, workOrders: 0, refreshTokens: 0 },
    tokenDenied: true, cacheInvalidationPublished: true, tokenArtifactRemoved: true,
  };
  validateCleanupReceipt(cleanup, { expectedSha: sha, runNonce: fixture.runNonce, stateDigest: fixture.stateDigest, attestationSha256: 'e'.repeat(64) });
  assert.throws(() => validateCleanupReceipt({ ...cleanup, tokenDenied: false }, { expectedSha: sha, runNonce: fixture.runNonce, stateDigest: fixture.stateDigest, attestationSha256: 'e'.repeat(64) }), /token denial/);
  assert.throws(() => validateCleanupReceipt({ ...cleanup, tokenArtifactRemoved: false }, { expectedSha: sha, runNonce: fixture.runNonce, stateDigest: fixture.stateDigest, attestationSha256: 'e'.repeat(64) }), /artifact removal/);
});

test('secret authority rejects non-canonical fixture state before SSH or token use', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-known-hosts-'));
  fs.chmodSync(dir, 0o700);
  const knownHostsFile = path.join(dir, 'known-hosts');
  fs.writeFileSync(knownHostsFile, 'candidate key\n', { mode: 0o600 });
  const fixture = buildFixture({ expectedSha: sha, runNonce: 'f'.repeat(32) });
  const secret = { schemaVersion: 1, kind: 'server-switch-candidate-fixture-secret', expectedSha: sha,
    fixture, accessToken: 'a.b.c', sshAlias: 'neryth-candidate', knownHostsFile, targetIp: '203.0.113.44' };
  validateSecret(secret, sha);
  assert.throws(() => validateSecret({ ...secret, fixture: { ...fixture, companyAId: 'attacker' } }, sha),
    /not canonical/);
});

test('secret and evidence outputs are exclusive owner-only files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-fixture-'));
  fs.chmodSync(dir, 0o700);
  const file = path.join(dir, 'secret.json');
  writeOwnerOnlyExclusive(file, Buffer.from('{}\n'));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.throws(() => writeOwnerOnlyExclusive(file, Buffer.from('{}\n')), /exists|EEXIST/);
});
