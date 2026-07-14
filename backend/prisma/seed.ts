import { PrismaClient, UserRole, UserStatus, CriticalLevel, Department, AdminRole } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
    console.log('🌱 Seeding database...');

    // ============================================
    // PLATFORM ADMIN (Super Admin)
    // ============================================
    const platformAdminPassword = await bcrypt.hash('NerythSuper!2026', 10);
    await prisma.adminUser.upsert({
        where: { email: 'platform.admin@neryth.com' },
        update: {},
        create: {
            email: 'platform.admin@neryth.com',
            passwordHash: platformAdminPassword,
            name: 'Neryth Platform Admin',
            role: AdminRole.PLATFORM_ADMIN,
            isActive: true
        }
    });
    console.log('  ✅ Platform Admin created: platform.admin@neryth.com / NerythSuper!2026');

    // ============================================
    // DEMO COMPANY 1
    // ============================================
    const company = await prisma.company.upsert({
        where: { id: 'demo-company' },
        update: {},
        create: {
            id: 'demo-company',
            name: 'Demo Maritime Co.',
            subdomain: 'demo',
            isActive: true,
            status: 'active',
            plan: 'enterprise',
            maxUsers: 50,
            maxFacilities: 20
        }
    });

    // ============================================
    // DEMO COMPANY 2 (Cross-tenant test)
    // ============================================
    const company2 = await prisma.company.upsert({
        where: { id: 'test-company' },
        update: {},
        create: {
            id: 'test-company',
            name: 'Test Logistics Ltd.',
            subdomain: 'test',
            isActive: true,
            status: 'active',
            plan: 'basic',
            maxUsers: 10,
            maxFacilities: 5
        }
    });

    // Company 2 admin
    const company2AdminPassword = await bcrypt.hash('TestAdmin!2026', 10);
    await prisma.user.upsert({
        where: { email_companyId: { email: 'admin@test.com', companyId: company2.id } },
        update: { emailVerified: true },
        create: {
            email: 'admin@test.com',
            passwordHash: company2AdminPassword,
            name: 'Test Operations Admin',
            role: UserRole.ADMIN,
            status: UserStatus.APPROVED,
            emailVerified: true,
            companyId: company2.id
        }
    });
    console.log('  ✅ Test Company created: test.yourdomain.com — admin@test.com / TestAdmin!2026');

    // ============================================
    // FACILITY TYPES
    // ============================================
    const vesselType = await prisma.facilityType.upsert({
        where: { name_companyId: { name: 'Vessel', companyId: company.id } },
        update: {},
        create: { name: 'Vessel', description: 'Maritime vessels', companyId: company.id }
    });
    const workshopType = await prisma.facilityType.upsert({
        where: { name_companyId: { name: 'Workshop', companyId: company.id } },
        update: {},
        create: { name: 'Workshop', description: 'Maintenance workshop', companyId: company.id }
    });
    await prisma.facilityType.upsert({
        where: { name_companyId: { name: 'Facility', companyId: company.id } },
        update: {},
        create: { name: 'Facility', description: 'Onshore facility / plant', companyId: company.id }
    });

    // ============================================
    // DYNAMIC RANKS
    // ============================================
    const chiefRank = await prisma.rank.upsert({
        where: { name_companyId: { name: 'Chief Engineer', companyId: company.id } },
        update: {},
        create: {
            name: 'Chief Engineer',
            level: 1,
            canApprove: true,
            department: Department.TECHNICAL,
            canManagePersonnel: true,
            maxManageableLevel: 5,
            canAssignPermissions: true,
            canCreateRanks: false,
            permissions: [
                'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE', 'MAINTENANCE_APPROVE',
                'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE', 'WORK_ORDER_MANAGE',
                'INVENTORY_VIEW', 'INVENTORY_MANAGE',
                'DOCUMENT_MANAGE',
                'PERSONNEL_VIEW', 'PERSONNEL_CREATE', 'PERSONNEL_UPDATE',
                'RANK_VIEW'
            ],
            companyId: company.id
        }
    });
    const secondRank = await prisma.rank.upsert({
        where: { name_companyId: { name: '2nd Engineer', companyId: company.id } },
        update: {},
        create: {
            name: '2nd Engineer',
            level: 2,
            canApprove: false,
            department: Department.TECHNICAL,
            canManagePersonnel: false,
            maxManageableLevel: null,
            canAssignPermissions: false,
            canCreateRanks: false,
            permissions: [
                'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE',
                'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE',
                'INVENTORY_VIEW',
                'PERSONNEL_VIEW'
            ],
            companyId: company.id
        }
    });
    await prisma.rank.upsert({
        where: { name_companyId: { name: '3rd Engineer', companyId: company.id } },
        update: {},
        create: {
            name: '3rd Engineer',
            level: 3,
            canApprove: false,
            department: Department.TECHNICAL,
            permissions: [
                'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE',
                'WORK_ORDER_VIEW',
                'INVENTORY_VIEW'
            ],
            companyId: company.id
        }
    });
    await prisma.rank.upsert({
        where: { name_companyId: { name: 'ETO', companyId: company.id } },
        update: {},
        create: {
            name: 'ETO',
            level: 4,
            canApprove: false,
            department: Department.TECHNICAL,
            permissions: [
                'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE',
                'WORK_ORDER_VIEW',
                'INVENTORY_VIEW'
            ],
            companyId: company.id
        }
    });
    await prisma.rank.upsert({
        where: { name_companyId: { name: 'Cadet Engineer', companyId: company.id } },
        update: {},
        create: {
            name: 'Cadet Engineer',
            level: 5,
            canApprove: false,
            department: Department.TECHNICAL,
            permissions: [
                'MAINTENANCE_VIEW',
                'WORK_ORDER_VIEW',
                'INVENTORY_VIEW'
            ],
            companyId: company.id
        }
    });

    // ============================================
    // MAINTENANCE TYPES
    // ============================================
    const periodicType = await prisma.maintenanceType.upsert({
        where: { name_companyId: { name: 'Periodic Maintenance', companyId: company.id } },
        update: {},
        create: { name: 'Periodic Maintenance', description: 'Planned periodic maintenance', color: '#3B82F6', companyId: company.id }
    });
    await prisma.maintenanceType.upsert({
        where: { name_companyId: { name: 'Corrective Maintenance', companyId: company.id } },
        update: {},
        create: { name: 'Corrective Maintenance', description: 'Maintenance due to breakdown', color: '#EF4444', companyId: company.id }
    });
    await prisma.maintenanceType.upsert({
        where: { name_companyId: { name: 'Overhaul', companyId: company.id } },
        update: {},
        create: { name: 'Overhaul', description: 'Comprehensive overhaul', color: '#F59E0B', companyId: company.id }
    });
    await prisma.maintenanceType.upsert({
        where: { name_companyId: { name: 'Emergency Repair', companyId: company.id } },
        update: {},
        create: { name: 'Emergency Repair', description: 'Emergency intervention', color: '#DC2626', companyId: company.id }
    });

    // ============================================
    // USERS
    // ============================================
    const adminPassword = await bcrypt.hash('DemoAdmin!2026', 10);
    const admin = await prisma.user.upsert({
        where: { email_companyId: { email: 'ops.admin@demo.com', companyId: company.id } },
        update: { emailVerified: true },
        create: {
            email: 'ops.admin@demo.com',
            passwordHash: adminPassword,
            name: 'Demo Operations Admin',
            role: UserRole.ADMIN,
            status: UserStatus.APPROVED,
            emailVerified: true,
            companyId: company.id
        }
    });

    const chiefPassword = await bcrypt.hash('ChiefDemo!2026', 10);
    const chief = await prisma.user.upsert({
        where: { email_companyId: { email: 'chief.eng@demo.com', companyId: company.id } },
        update: { emailVerified: true },
        create: {
            email: 'chief.eng@demo.com',
            passwordHash: chiefPassword,
            name: 'Deniz Aras',
            role: UserRole.MANAGER,
            status: UserStatus.APPROVED,
            emailVerified: true,
            rankId: chiefRank.id,
            companyId: company.id
        }
    });

    const engineerPassword = await bcrypt.hash('SecondDemo!2026', 10);
    const engineer = await prisma.user.upsert({
        where: { email_companyId: { email: 'second.eng@demo.com', companyId: company.id } },
        update: { emailVerified: true },
        create: {
            email: 'second.eng@demo.com',
            passwordHash: engineerPassword,
            name: 'Mert Kaan',
            role: UserRole.TECHNICIAN,
            status: UserStatus.APPROVED,
            emailVerified: true,
            rankId: secondRank.id,
            companyId: company.id
        }
    });

    // ============================================
    // FACILITIES
    // ============================================
    const facility = await prisma.facility.upsert({
        where: { identifier_companyId: { identifier: '9876543', companyId: company.id } },
        update: {},
        create: {
            name: 'MV Marmara Star',
            identifier: '9876543',
            flag: 'Turkey',
            companyId: company.id,
            facilityTypeId: vesselType.id
        }
    });

    const workshop = await prisma.facility.upsert({
        where: { identifier_companyId: { identifier: 'WSH-001', companyId: company.id } },
        update: {},
        create: {
            name: 'Istanbul Maintenance Workshop',
            identifier: 'WSH-001',
            companyId: company.id,
            facilityTypeId: workshopType.id
        }
    });

    // ============================================
    // SYSTEMS
    // ============================================
    const mainEngineSystem = await prisma.system.create({
        data: {
            name: 'Main Engine System',
            description: 'Main propulsion system',
            facilityId: facility.id,
            companyId: company.id
        }
    });

    const generatorSystem = await prisma.system.create({
        data: {
            name: 'Generator System',
            description: 'Power generation system',
            facilityId: facility.id,
            companyId: company.id
        }
    });

    const workshopSystem = await prisma.system.create({
        data: {
            name: 'Lathe Machine',
            description: 'CNC lathe machine',
            facilityId: workshop.id,
            companyId: company.id
        }
    });

    // ============================================
    // PARTS
    // ============================================
    const daysFromNow = (d: number) => {
        const date = new Date();
        date.setDate(date.getDate() + d);
        return date;
    };

    const oilFilter = await prisma.part.create({
        data: {
            name: 'Oil Filter',
            partNumber: 'OF-001',
            description: 'Main engine oil filter',
            criticality: CriticalLevel.HIGH,
            maintenanceIntervalDays: 30,
            warningDaysBefore: 5,
            systemId: mainEngineSystem.id,
            companyId: company.id,
            lastMaintenanceDate: daysFromNow(-27),
            nextMaintenanceDate: daysFromNow(3)
        }
    });

    const fuelPump = await prisma.part.create({
        data: {
            name: 'Fuel Pump',
            partNumber: 'FP-001',
            description: 'High pressure fuel pump',
            criticality: CriticalLevel.CRITICAL,
            maintenanceIntervalDays: 90,
            warningDaysBefore: 14,
            systemId: mainEngineSystem.id,
            companyId: company.id,
            lastMaintenanceDate: daysFromNow(-95),
            nextMaintenanceDate: daysFromNow(-5) // 5 days OVERDUE!
        }
    });

    const coolingFan = await prisma.part.create({
        data: {
            name: 'Cooling Fan',
            partNumber: 'CF-001',
            description: 'Engine cooling fan',
            criticality: CriticalLevel.MEDIUM,
            maintenanceIntervalDays: 60,
            warningDaysBefore: 7,
            systemId: mainEngineSystem.id,
            companyId: company.id,
            lastMaintenanceDate: daysFromNow(-30),
            nextMaintenanceDate: daysFromNow(30)
        }
    });

    const genFilter = await prisma.part.create({
        data: {
            name: 'Air Filter',
            partNumber: 'AF-001',
            description: 'Generator air filter',
            criticality: CriticalLevel.MEDIUM,
            maintenanceIntervalDays: 45,
            warningDaysBefore: 7,
            systemId: generatorSystem.id,
            companyId: company.id,
            lastMaintenanceDate: daysFromNow(-40),
            nextMaintenanceDate: daysFromNow(5) // 5 days - WARNING
        }
    });

    await prisma.part.create({
        data: {
            name: 'Cutting Tool Set',
            partNumber: 'KU-001',
            description: 'CNC lathe cutting inserts',
            criticality: CriticalLevel.HIGH,
            maintenanceIntervalDays: 14,
            warningDaysBefore: 3,
            systemId: workshopSystem.id,
            companyId: company.id,
            lastMaintenanceDate: daysFromNow(-10),
            nextMaintenanceDate: daysFromNow(4)
        }
    });

    // ============================================
    // PERSONNEL ASSIGNMENTS
    // ============================================
    await prisma.facilityAssignment.upsert({
        where: { userId_facilityId: { userId: chief.id, facilityId: facility.id } },
        update: {},
        create: { userId: chief.id, facilityId: facility.id, companyId: company.id }
    });
    await prisma.facilityAssignment.upsert({
        where: { userId_facilityId: { userId: engineer.id, facilityId: facility.id } },
        update: {},
        create: { userId: engineer.id, facilityId: facility.id, companyId: company.id }
    });
    await prisma.facilityAssignment.upsert({
        where: { userId_facilityId: { userId: chief.id, facilityId: workshop.id } },
        update: {},
        create: { userId: chief.id, facilityId: workshop.id, companyId: company.id }
    });

    // Part assignments
    await prisma.partAssignment.createMany({
        data: [
            { userId: chief.id, partId: oilFilter.id, companyId: company.id },
            { userId: chief.id, partId: fuelPump.id, companyId: company.id },
            { userId: chief.id, partId: coolingFan.id, companyId: company.id },
            { userId: chief.id, partId: genFilter.id, companyId: company.id },
            { userId: engineer.id, partId: oilFilter.id, companyId: company.id },
            { userId: engineer.id, partId: coolingFan.id, companyId: company.id }
        ]
    });

    // ============================================
    // INVENTORY ITEMS
    // ============================================
    const supplier = await prisma.supplier.create({
        data: {
            name: 'Maritime Spare Parts Co.',
            contactInfo: 'Tuzla Shipyard District',
            email: 'info@denizyedek.com',
            phone: '+90 216 555 0100',
            address: 'Tuzla, İstanbul',
            companyId: company.id
        }
    });

    const invOilFilter = await prisma.inventoryItem.create({
        data: {
            name: 'Oil Filter (Spare)',
            partNumber: 'OF-001-SPR',
            description: 'Main engine oil filter spare part',
            unit: 'pcs',
            currentStock: 5,
            minimumStock: 2,
            location: 'Warehouse A - Shelf 1',
            companyId: company.id,
            supplierId: supplier.id
        }
    });

    await prisma.inventoryItem.create({
        data: {
            name: 'Air Filter (Spare)',
            partNumber: 'AF-001-SPR',
            description: 'Generator air filter spare part',
            unit: 'pcs',
            currentStock: 3,
            minimumStock: 2,
            location: 'Warehouse A - Shelf 2',
            companyId: company.id,
            supplierId: supplier.id
        }
    });

    await prisma.inventoryItem.create({
        data: {
            name: 'Engine Oil 15W-40',
            partNumber: 'MY-15W40',
            description: 'Main engine oil',
            unit: 'litre',
            currentStock: 200,
            minimumStock: 50,
            location: 'Warehouse B - Tank 1',
            companyId: company.id,
            supplierId: supplier.id
        }
    });

    await prisma.inventoryItem.create({
        data: {
            name: 'Gasket Set',
            partNumber: 'CS-001',
            description: 'Engine general gasket set',
            unit: 'pcs',
            currentStock: 1,
            minimumStock: 2, // Should trigger LOW STOCK alert
            location: 'Warehouse A - Shelf 3',
            companyId: company.id
        }
    });

    // Demo stock movement
    await prisma.stockMovement.create({
        data: {
            type: 'IN',
            quantity: 5,
            previousStock: 0,
            newStock: 5,
            reason: 'Initial stock entry',
            inventoryItemId: invOilFilter.id,
            performedById: admin.id,
            companyId: company.id
        }
    });

    // Document template (global — companyId null)
    await prisma.documentTemplate.create({
        data: {
            name: 'Maintenance Report Template',
            description: 'Standard maintenance report form',
            filePath: 'templates/maintenance-report.pdf',
            fileType: 'application/pdf'
        }
    });

    // ============================================
    // WORK ORDERS
    // ============================================
    const currentYear = new Date().getFullYear();

    await prisma.workOrder.upsert({
        where: { workOrderNumber_companyId: { workOrderNumber: `WO-${currentYear}-0001`, companyId: company.id } },
        update: {},
        create: {
            workOrderNumber: `WO-${currentYear}-0001`,
            type: 'PLANNED',
            priority: 'HIGH',
            status: 'OPEN',
            title: 'Oil Filter Periodic Maintenance',
            description: 'Main engine oil filter periodic replacement and inspection',
            scheduledDate: daysFromNow(3),
            dueDate: daysFromNow(5),
            estimatedHours: 2,
            facilityId: facility.id,
            systemId: mainEngineSystem.id,
            partId: oilFilter.id,
            assignedToId: chief.id,
            createdById: admin.id,
            companyId: company.id,
            checklist: {
                create: [
                    { description: 'Remove old filter', sortOrder: 1, companyId: company.id },
                    { description: 'Clean gasket surface', sortOrder: 2, companyId: company.id },
                    { description: 'Install new filter', sortOrder: 3, companyId: company.id },
                    { description: 'Check oil level', sortOrder: 4, companyId: company.id },
                    { description: 'Perform leak test', sortOrder: 5, companyId: company.id }
                ]
            }
        }
    });

    await prisma.workOrder.upsert({
        where: { workOrderNumber_companyId: { workOrderNumber: `WO-${currentYear}-0002`, companyId: company.id } },
        update: {},
        create: {
            workOrderNumber: `WO-${currentYear}-0002`,
            type: 'CORRECTIVE',
            priority: 'CRITICAL',
            status: 'IN_PROGRESS',
            title: 'Fuel Pump Corrective Maintenance',
            description: 'Pressure drop detected in high pressure fuel pump',
            scheduledDate: daysFromNow(-2),
            dueDate: daysFromNow(1),
            estimatedHours: 6,
            facilityId: facility.id,
            systemId: mainEngineSystem.id,
            partId: fuelPump.id,
            assignedToId: engineer.id,
            createdById: chief.id,
            companyId: company.id,
            checklist: {
                create: [
                    { description: 'Disassemble pump', sortOrder: 1, isCompleted: true, completedById: engineer.id, completedAt: new Date(), companyId: company.id },
                    { description: 'Inspect valves and gaskets', sortOrder: 2, companyId: company.id },
                    { description: 'Replace faulty parts', sortOrder: 3, companyId: company.id },
                    { description: 'Reassemble pump', sortOrder: 4, companyId: company.id },
                    { description: 'Perform pressure test', sortOrder: 5, companyId: company.id }
                ]
            }
        }
    });

    await prisma.workOrder.upsert({
        where: { workOrderNumber_companyId: { workOrderNumber: `WO-${currentYear}-0003`, companyId: company.id } },
        update: {},
        create: {
            workOrderNumber: `WO-${currentYear}-0003`,
            type: 'PLANNED',
            priority: 'MEDIUM',
            status: 'DRAFT',
            title: 'Generator Air Filter Replacement',
            description: 'Periodic air filter replacement',
            scheduledDate: daysFromNow(5),
            dueDate: daysFromNow(7),
            estimatedHours: 1,
            facilityId: facility.id,
            systemId: generatorSystem.id,
            partId: genFilter.id,
            createdById: admin.id,
            companyId: company.id
        }
    });

    // ============================================
    // GOD USER (Platform Owner)
    // ============================================
    const platformOwnerPassword = process.env.SEED_PLATFORM_OWNER_PASSWORD;
    if (!platformOwnerPassword || platformOwnerPassword.length < 16) {
        throw new Error('SEED_PLATFORM_OWNER_PASSWORD must be set to at least 16 characters');
    }
    const godUser = await prisma.adminUser.upsert({
        where: { email: 'kaantufan48@gmail.com' },
        update: {},
        create: {
            email: 'kaantufan48@gmail.com',
            passwordHash: await bcrypt.hash(platformOwnerPassword, 12),
            name: 'Kaan.Dobra',
            role: 'PLATFORM_ADMIN',
            isActive: true,
        },
    });
    console.log('  ✅ God user seeded:', godUser.email);

    console.log('✅ Database seeded successfully!');
    console.log(`
✅ Database seeded successfully!

God User (Platform Owner):
- Email: kaantufan48@gmail.com
- Password: supplied through SEED_PLATFORM_OWNER_PASSWORD (never printed)

Demo Users:
Platform Admin: platform.admin@neryth.com / NerythSuper!2026

Demo Company (demo.yourdomain.com):
- Admin: ops.admin@demo.com / DemoAdmin!2026
- Chief Engineer: chief.eng@demo.com / ChiefDemo!2026
- 2nd Engineer: second.eng@demo.com / SecondDemo!2026

Test Company (test.yourdomain.com):
- Admin: admin@test.com / TestAdmin!2026

Demo Facilities:
- MV Marmara Star (Vessel, ID: 9876543)
  ├─ Main Engine System → 3 parts
  └─ Generator System → 1 part
- Istanbul Maintenance Workshop (Workshop, ID: WSH-001)
  └─ Lathe Machine → 1 part

Facility Types: Vessel, Workshop, Facility
Ranks: Chief Engineer (approval auth), 2nd Engineer, 3rd Engineer, ETO, Cadet Engineer
Maintenance Types: Periodic Maintenance, Corrective Maintenance, Overhaul, Emergency Repair
Inventory: 4 items (1 low stock)
Work Orders: 3 total (1 Open, 1 In Progress, 1 Draft)
    `);
}

main()
    .catch((e) => {
        console.error(e);
        process.exit(1);
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
