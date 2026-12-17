'use strict';
// Staging data seed. Runs inside the candidate backend image (compose service "seed"), as the DB owner.
// Idempotent: does nothing if the staging company already exists (down.sh + up.sh gives a clean slate).
// Reuses the product's own demo generator (dist/services/demoSeedService) for facilities, equipment,
// inventory, work orders, checklists and certificates, then adds the six role users and facility assignments.
const fs = require('node:fs');
const { createRequire } = require('node:module');
const appRequire = createRequire('/app/backend/package.json');
const { PrismaClient } = appRequire('@prisma/client');
const bcrypt = appRequire('bcryptjs');

const spec = JSON.parse(fs.readFileSync(process.env.TEST_USERS_FILE || '/opt/staging/test-users.json', 'utf8'));
const prisma = new PrismaClient();

async function main() {
  const existing = await prisma.company.findUnique({ where: { id: spec.company.id } });
  if (existing) { console.log('[seed] staging company already present, nothing to do'); return; }

  const company = await prisma.company.create({
    data: {
      id: spec.company.id, name: spec.company.name, subdomain: spec.company.subdomain,
      isActive: true, status: 'active', plan: spec.company.plan, maxUsers: 25, maxFacilities: 50,
    },
  });
  const cid = company.id;

  for (const [name, description] of [['Vessel', 'Maritime vessels'], ['Workshop', 'Maintenance workshop'], ['Facility', 'Onshore facility / plant']]) {
    await prisma.facilityType.create({ data: { name, description, companyId: cid } });
  }
  for (const [name, description, color] of [
    ['Periodic Maintenance', 'Planned periodic maintenance', '#3B82F6'],
    ['Corrective Maintenance', 'Maintenance due to breakdown', '#EF4444'],
    ['Overhaul', 'Comprehensive overhaul', '#F59E0B'],
    ['Emergency Repair', 'Emergency intervention', '#DC2626'],
  ]) {
    await prisma.maintenanceType.create({ data: { name, description, color, companyId: cid } });
  }

  const users = {};
  for (const u of spec.users) {
    users[u.role] = await prisma.user.create({
      data: {
        email: u.email, name: u.name, role: u.role, status: 'APPROVED', isActive: true,
        emailVerified: true, twoFactorEnabled: false, onboardingCompleted: true,
        passwordHash: await bcrypt.hash(u.password, 12), companyId: cid,
      },
    });
  }

  // demoSeedService needs an approved administrator as inventory actor and refuses a tenant that already has facilities.
  const { seedDemoData } = require('/app/backend/dist/services/demoSeedService.js');
  await seedDemoData(cid, users.ADMIN.id, 'MARITIME');

  // Non-admin roles only see assigned facilities; assign every facility to every non-admin role.
  const facilities = await prisma.facility.findMany({ where: { companyId: cid } });
  for (const role of ['MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER']) {
    for (const f of facilities) {
      await prisma.facilityAssignment.create({ data: { userId: users[role].id, facilityId: f.id, companyId: cid } });
    }
  }

  const sectors = [...new Set(facilities.map((f) => f.sector))];
  const [wo, parts] = await Promise.all([prisma.workOrder.count({ where: { companyId: cid } }), prisma.part.count({ where: { companyId: cid } })]);
  const checklists = await prisma.workOrderChecklist.count({ where: { companyId: cid } });
  console.log(`[seed] done: users=${spec.users.length} facilities=${facilities.length} sectors=${sectors.join('+')} equipment=${parts} workOrders=${wo} checklists=${checklists}`);
}

main().then(() => prisma.$disconnect()).catch(async (error) => {
  console.error('[seed] FAILED:', error && error.message ? error.message : error);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
