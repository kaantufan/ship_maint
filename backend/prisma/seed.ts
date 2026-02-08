import { PrismaClient, UserRole, PersonnelRank, CriticalLevel } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
    console.log('🌱 Seeding database...');

    // Şirket oluştur
    const company = await prisma.company.upsert({
        where: { id: 'demo-company' },
        update: {},
        create: {
            id: 'demo-company',
            name: 'Demo Denizcilik A.Ş.',
            isActive: true
        }
    });

    // Admin kullanıcı oluştur
    const adminPassword = await bcrypt.hash('admin123', 10);
    const admin = await prisma.user.upsert({
        where: { email: 'admin@demo.com' },
        update: {},
        create: {
            email: 'admin@demo.com',
            passwordHash: adminPassword,
            name: 'Sistem Yöneticisi',
            role: UserRole.SYSTEM_ADMIN,
            companyId: company.id
        }
    });

    // Personel kullanıcılar
    const chiefPassword = await bcrypt.hash('chief123', 10);
    const chief = await prisma.user.upsert({
        where: { email: 'chief@demo.com' },
        update: {},
        create: {
            email: 'chief@demo.com',
            passwordHash: chiefPassword,
            name: 'Ahmet Yılmaz',
            role: UserRole.PERSONNEL,
            rank: PersonnelRank.CHIEF_ENGINEER,
            companyId: company.id
        }
    });

    const engineerPassword = await bcrypt.hash('engineer123', 10);
    const engineer = await prisma.user.upsert({
        where: { email: 'engineer@demo.com' },
        update: {},
        create: {
            email: 'engineer@demo.com',
            passwordHash: engineerPassword,
            name: 'Mehmet Kaya',
            role: UserRole.PERSONNEL,
            rank: PersonnelRank.SECOND_ENGINEER,
            companyId: company.id
        }
    });

    // Demo Gemi
    const vessel = await prisma.vessel.upsert({
        where: { imoNumber: '9876543' },
        update: {},
        create: {
            name: 'MV Marmara Star',
            imoNumber: '9876543',
            flag: 'Turkey',
            vesselType: 'Bulk Carrier',
            companyId: company.id
        }
    });

    // Sistem: Ana Makine Sistemi
    const mainEngineSystem = await prisma.system.create({
        data: {
            name: 'Ana Makine Sistemi',
            description: 'Geminin ana tahrik sistemi',
            vesselId: vessel.id
        }
    });

    // Sistem: Jeneratör Sistemi
    const generatorSystem = await prisma.system.create({
        data: {
            name: 'Jeneratör Sistemi',
            description: 'Elektrik üretim sistemi',
            vesselId: vessel.id
        }
    });

    // Makine: Ana Motor
    const mainEngine = await prisma.machine.create({
        data: {
            name: 'Ana Motor',
            manufacturer: 'MAN B&W',
            model: '6S50MC-C',
            serialNumber: 'ME-2024-001',
            description: 'Ana tahrik motoru',
            systemId: mainEngineSystem.id
        }
    });

    // Makine: Jeneratör 1
    const generator1 = await prisma.machine.create({
        data: {
            name: 'Jeneratör 1',
            manufacturer: 'Caterpillar',
            model: 'CAT 3512',
            serialNumber: 'GEN-2024-001',
            description: 'Ana jeneratör 1',
            systemId: generatorSystem.id
        }
    });

    // Parçalar - Ana Motor
    const oilFilter = await prisma.part.create({
        data: {
            name: 'Yağ Filtresi',
            partNumber: 'OF-001',
            description: 'Ana motor yağ filtresi',
            criticality: CriticalLevel.HIGH,
            maintenanceIntervalDays: 30,
            warningDaysBefore: 5,
            machineId: mainEngine.id
        }
    });

    const fuelPump = await prisma.part.create({
        data: {
            name: 'Yakıt Pompası',
            partNumber: 'FP-001',
            description: 'Yüksek basınç yakıt pompası',
            criticality: CriticalLevel.CRITICAL,
            maintenanceIntervalDays: 90,
            warningDaysBefore: 14,
            machineId: mainEngine.id
        }
    });

    const coolingFan = await prisma.part.create({
        data: {
            name: 'Soğutma Fanı',
            partNumber: 'CF-001',
            description: 'Motor soğutma fanı',
            criticality: CriticalLevel.MEDIUM,
            maintenanceIntervalDays: 60,
            warningDaysBefore: 7,
            machineId: mainEngine.id
        }
    });

    // Parçalar - Jeneratör
    const genFilter = await prisma.part.create({
        data: {
            name: 'Hava Filtresi',
            partNumber: 'AF-001',
            description: 'Jeneratör hava filtresi',
            criticality: CriticalLevel.MEDIUM,
            maintenanceIntervalDays: 45,
            warningDaysBefore: 7,
            machineId: generator1.id
        }
    });

    // Personel atamalar
    await prisma.vesselAssignment.create({
        data: {
            userId: chief.id,
            vesselId: vessel.id
        }
    });

    await prisma.vesselAssignment.create({
        data: {
            userId: engineer.id,
            vesselId: vessel.id
        }
    });

    // Parça atamaları
    await prisma.partAssignment.createMany({
        data: [
            { userId: chief.id, partId: oilFilter.id },
            { userId: chief.id, partId: fuelPump.id },
            { userId: chief.id, partId: coolingFan.id },
            { userId: chief.id, partId: genFilter.id },
            { userId: engineer.id, partId: oilFilter.id },
            { userId: engineer.id, partId: coolingFan.id }
        ]
    });

    // Belge şablonu
    await prisma.documentTemplate.create({
        data: {
            name: 'Bakım Raporu Şablonu',
            description: 'Standart bakım raporu formu',
            filePath: 'templates/maintenance-report.pdf',
            fileType: 'application/pdf'
        }
    });

    console.log('✅ Database seeded successfully!');
    console.log(`
Demo Kullanıcılar:
- Admin: admin@demo.com / admin123
- Chief Engineer: chief@demo.com / chief123
- 2nd Engineer: engineer@demo.com / engineer123

Demo Gemi: MV Marmara Star (IMO: 9876543)
- Ana Makine Sistemi → Ana Motor → 3 parça
- Jeneratör Sistemi → Jeneratör 1 → 1 parça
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
