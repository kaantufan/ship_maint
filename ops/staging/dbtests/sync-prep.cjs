'use strict';
// Builds the context that mobile-sync-{hostile,conflicts}.postgres.test.ts and mobile-work-order-review.postgres.test.ts
// validate before they start (backend/src/__tests__/integration/mobileSyncHostileTestSupport.ts), then runs vitest on one file.
// Runs INSIDE the throwaway test container, after dbtests.sh created an empty migrated database named
// neryth_mobile_push_race_<nonce[:12]> and exported DATABASE_URL, DIRECT_URL and NERYTH_MOBILE_SYNC_TEST_* for it.
// What the tests demand and what is created here (nothing is relaxed; the tests' own checks run unchanged):
//   - exactly two companies: PRIMARY and DECOY, marked in `features`, with the paid account graph of the repo's own
//     src/testing/mobileE2eAccountContract.ts (so readMobileAccountAuthority sees a SCOPED active account)
//   - the primary tenant's facility (every suite assigns its users to it)
//   - a schema-one manifest in the run-owned directory /tmp/neryth-mobile-e2e.<nonce> (0700, file 0600)
//   - AUDIT_COMPANY_ID / AUDIT_DB_FINGERPRINT, the fingerprint being computed exactly as the tests do
const crypto = require('node:crypto');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');

const req = createRequire('/app/backend/package.json');
req('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'commonjs' } });
const contract = req('/app/backend/src/testing/mobileE2eAccountContract.ts');
const { PrismaClient } = req('@prisma/client');

const nonce = process.env.NERYTH_MOBILE_SYNC_TEST_RUN_NONCE || '';
const testFile = process.argv[2] || '';
if (!/^[0-9a-f]{32,64}$/.test(nonce) || !testFile) throw new Error('usage: NERYTH_MOBILE_SYNC_TEST_RUN_NONCE=<hex> node sync-prep.cjs <test file>');
const uuid = (label) => contract.deterministicMobileE2eUuid(nonce, label);
const prisma = new PrismaClient();

async function main() {
  const companyId = uuid('company');
  const decoyCompanyId = uuid('decoy-company');
  const facilityId = uuid('facility');
  const tenants = [
    ['PRIMARY', companyId, 'Neryth Mobile Disposable E2E', 6, 3],
    ['DECOY', decoyCompanyId, 'Neryth Mobile Disposable Decoy', 2, 1],
  ].map(([role, id, name, maxUsers, maxFacilities]) => ({ role, id, name, maxUsers, maxFacilities, account: contract.buildMobileE2ePaidAccountFixture(nonce, id, role) }));
  await prisma.$transaction(async (tx) => {
    for (const t of tenants) {
      await tx.company.create({
        data: {
          id: t.id, name: t.name, subdomain: t.id, plan: 'enterprise', maxUsers: t.maxUsers, maxFacilities: t.maxFacilities,
          features: { disposableMobileE2e: true, runNonce: nonce, mobileE2eTenantRole: t.role }, ...t.account.companyMirror,
        },
      });
    }
    for (const t of tenants) await tx.subscription.create({ data: t.account.subscription });
  });
  await prisma.facility.create({ data: { id: facilityId, companyId, name: 'MV Disposable Evidence', sector: 'MARITIME', isActive: true } });
  // The review suite probes a foreign facility and expects the decoy tenant to have one (run-local.sh gets it from the e2e fixture).
  if (testFile.includes('mobile-work-order-review')) {
    await prisma.facility.create({ data: { id: uuid('decoy-facility'), companyId: decoyCompanyId, name: 'MV Tenant Decoy', sector: 'MARITIME', isActive: true } });
  }

  const [identity] = await prisma.$queryRaw`SELECT current_database() AS database, current_user AS username,
      inet_server_addr()::text AS "serverAddress", inet_server_port() AS "serverPort"`;
  const databaseFingerprint = crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  await prisma.$disconnect();

  const root = `/tmp/neryth-mobile-e2e.${nonce}`;
  fs.mkdirSync(root, { mode: 0o700 });
  fs.chmodSync(root, 0o700);
  fs.writeFileSync(`${root}/manifest.json`, JSON.stringify({ schemaVersion: 1, runNonce: nonce, companyId, databaseFingerprint, fixture: { facilityId } }), { mode: 0o600, flag: 'wx' });

  const result = spawnSync('npx', ['vitest', 'run', testFile, '--no-file-parallelism', '--maxWorkers=1'], {
    cwd: '/app/backend', stdio: 'inherit',
    env: { ...process.env, AUDIT_COMPANY_ID: companyId, AUDIT_DB_FINGERPRINT: databaseFingerprint },
  });
  process.exit(result.status === null ? 1 : result.status);
}
main().catch((error) => { console.error(`sync-prep failed: ${String(error && error.message).split('\n')[0]}`); process.exit(2); });
