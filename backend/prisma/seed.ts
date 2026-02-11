import { PrismaClient, UserRole, CriticalLevel, Department, AdminRole } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
    console.log('🌱 Seeding database...');

    // ============================================
    // PLATFORM ADMIN (Super Admin)
    // ============================================
    const platformAdminPassword = await bcrypt.hash('superadmin123', 10);
    await prisma.adminUser.upsert({
        where: { email: 'admin@platform.com' },
        update: {},
        create: {
            email: 'admin@platform.com',
            passwordHash: platformAdminPassword,
            name: 'Platform Admin',
            role: AdminRole.PLATFORM_ADMIN,
            isActive: true
        }
    });
    console.log('  ✅ Platform Admin created: admin@platform.com / superadmin123');

    // ============================================
    // DEMO ŞİRKET 1
    // ============================================
    const company = await prisma.company.upsert({
        where: { id: 'demo-company' },
        update: {},
        create: {
            id: 'demo-company',
            name: 'Demo Denizcilik A.Ş.',
            subdomain: 'demo',
            isActive: true,
            status: 'active',
            plan: 'enterprise',
            maxUsers: 50,
            maxFacilities: 20
        }
    });

    // ============================================
    // DEMO ŞİRKET 2 (Cross-tenant test için)
    // ============================================
    const company2 = await prisma.company.upsert({
        where: { id: 'test-company' },
        update: {},
        create: {
            id: 'test-company',
            name: 'Test Lojistik Ltd.',
            subdomain: 'test',
            isActive: true,
            status: 'active',
            plan: 'basic',
            maxUsers: 10,
            maxFacilities: 5
        }
    });

    // Company 2 admin
    const company2AdminPassword = await bcrypt.hash('admin123', 10);
    await prisma.user.upsert({
        where: { email_companyId: { email: 'admin@test.com', companyId: company2.id } },
        update: {},
        create: {
            email: 'admin@test.com',
            passwordHash: company2AdminPassword,
            name: 'Test Şirket Admini',
            role: UserRole.SYSTEM_ADMIN,
            companyId: company2.id
        }
    });
    console.log('  ✅ Test Company created: test.yourdomain.com — admin@test.com / admin123');

    // ============================================
    // TESİS TİPLERİ
    // ============================================
    const vesselType = await prisma.facilityType.upsert({
        where: { name_companyId: { name: 'Gemi', companyId: company.id } },
        update: {},
        create: { name: 'Gemi', description: 'Deniz taşıtları', companyId: company.id }
    });
    const workshopType = await prisma.facilityType.upsert({
        where: { name_companyId: { name: 'Workshop', companyId: company.id } },
        update: {},
        create: { name: 'Workshop', description: 'Bakım atölyesi', companyId: company.id }
    });
    await prisma.facilityType.upsert({
        where: { name_companyId: { name: 'Tesis', companyId: company.id } },
        update: {},
        create: { name: 'Tesis', description: 'Kara tesisi / fabrika', companyId: company.id }
    });

    // ============================================
    // DİNAMİK RÜTBELER
    // ============================================
    const chiefRank = await prisma.rank.upsert({
        where: { name_companyId: { name: 'Baş Mühendis', companyId: company.id } },
        update: {},
        create: {
            name: 'Baş Mühendis',
            level: 1,
            canApprove: true,
            department: Department.TECHNICAL,
            permissions: [
                'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE', 'MAINTENANCE_APPROVE',
                'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE', 'WORK_ORDER_MANAGE',
                'INVENTORY_VIEW', 'INVENTORY_MANAGE',
                'DOCUMENT_MANAGE'
            ],
            companyId: company.id
        }
    });
    const secondRank = await prisma.rank.upsert({
        where: { name_companyId: { name: '2. Mühendis', companyId: company.id } },
        update: {},
        create: {
            name: '2. Mühendis',
            level: 2,
            canApprove: false,
            department: Department.TECHNICAL,
            permissions: [
                'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE',
                'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE',
                'INVENTORY_VIEW'
            ],
            companyId: company.id
        }
    });
    await prisma.rank.upsert({
        where: { name_companyId: { name: '3. Mühendis', companyId: company.id } },
        update: {},
        create: {
            name: '3. Mühendis',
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
        where: { name_companyId: { name: 'Stajyer Mühendis', companyId: company.id } },
        update: {},
        create: {
            name: 'Stajyer Mühendis',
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
    // BAKIM TİPLERİ
    // ============================================
    const periodicType = await prisma.maintenanceType.upsert({
        where: { name_companyId: { name: 'Periyodik Bakım', companyId: company.id } },
        update: {},
        create: { name: 'Periyodik Bakım', description: 'Planlı periyodik bakım', color: '#3B82F6', companyId: company.id }
    });
    await prisma.maintenanceType.upsert({
        where: { name_companyId: { name: 'Arıza Giderme', companyId: company.id } },
        update: {},
        create: { name: 'Arıza Giderme', description: 'Arıza nedeniyle yapılan bakım', color: '#EF4444', companyId: company.id }
    });
    await prisma.maintenanceType.upsert({
        where: { name_companyId: { name: 'Revizyon', companyId: company.id } },
        update: {},
        create: { name: 'Revizyon', description: 'Kapsamlı revizyon bakımı', color: '#F59E0B', companyId: company.id }
    });
    await prisma.maintenanceType.upsert({
        where: { name_companyId: { name: 'Acil Müdahale', companyId: company.id } },
        update: {},
        create: { name: 'Acil Müdahale', description: 'Acil durum müdahalesi', color: '#DC2626', companyId: company.id }
    });

    // ============================================
    // KULLANICILAR
    // ============================================
    const adminPassword = await bcrypt.hash('admin123', 10);
    const admin = await prisma.user.upsert({
        where: { email_companyId: { email: 'admin@demo.com', companyId: company.id } },
        update: {},
        create: {
            email: 'admin@demo.com',
            passwordHash: adminPassword,
            name: 'Sistem Yöneticisi',
            role: UserRole.SYSTEM_ADMIN,
            companyId: company.id
        }
    });

    const chiefPassword = await bcrypt.hash('chief123', 10);
    const chief = await prisma.user.upsert({
        where: { email_companyId: { email: 'chief@demo.com', companyId: company.id } },
        update: {},
        create: {
            email: 'chief@demo.com',
            passwordHash: chiefPassword,
            name: 'Ahmet Yılmaz',
            role: UserRole.PERSONNEL,
            rankId: chiefRank.id,
            companyId: company.id
        }
    });

    const engineerPassword = await bcrypt.hash('engineer123', 10);
    const engineer = await prisma.user.upsert({
        where: { email_companyId: { email: 'engineer@demo.com', companyId: company.id } },
        update: {},
        create: {
            email: 'engineer@demo.com',
            passwordHash: engineerPassword,
            name: 'Mehmet Kaya',
            role: UserRole.PERSONNEL,
            rankId: secondRank.id,
            companyId: company.id
        }
    });

    // ============================================
    // TESİSLER (eski Vessel)
    // ============================================
    const facility = await prisma.facility.create({
        data: {
            name: 'MV Marmara Star',
            identifier: '9876543',
            flag: 'Turkey',
            companyId: company.id,
            facilityTypeId: vesselType.id
        }
    });

    const workshop = await prisma.facility.create({
        data: {
            name: 'İstanbul Bakım Atölyesi',
            identifier: 'WSH-001',
            companyId: company.id,
            facilityTypeId: workshopType.id
        }
    });

    // ============================================
    // SİSTEMLER (direkt facility'ye bağlı)
    // ============================================
    const mainEngineSystem = await prisma.system.create({
        data: {
            name: 'Ana Makine Sistemi',
            description: 'Geminin ana tahrik sistemi',
            facilityId: facility.id,
            companyId: company.id
        }
    });

    const generatorSystem = await prisma.system.create({
        data: {
            name: 'Jeneratör Sistemi',
            description: 'Elektrik üretim sistemi',
            facilityId: facility.id,
            companyId: company.id
        }
    });

    const workshopSystem = await prisma.system.create({
        data: {
            name: 'Torna Tezgahı',
            description: 'CNC torna tezgahı',
            facilityId: workshop.id,
            companyId: company.id
        }
    });

    // ============================================
    // PARÇALAR (direkt sisteme bağlı, makine kaldırıldı)
    // ============================================
    const daysFromNow = (d: number) => {
        const date = new Date();
        date.setDate(date.getDate() + d);
        return date;
    };

    const oilFilter = await prisma.part.create({
        data: {
            name: 'Yağ Filtresi',
            partNumber: 'OF-001',
            description: 'Ana motor yağ filtresi',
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
            name: 'Yakıt Pompası',
            partNumber: 'FP-001',
            description: 'Yüksek basınç yakıt pompası',
            criticality: CriticalLevel.CRITICAL,
            maintenanceIntervalDays: 90,
            warningDaysBefore: 14,
            systemId: mainEngineSystem.id,
            companyId: company.id,
            lastMaintenanceDate: daysFromNow(-95),
            nextMaintenanceDate: daysFromNow(-5) // 5 gün GECİKMİŞ!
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
            systemId: mainEngineSystem.id,
            companyId: company.id,
            lastMaintenanceDate: daysFromNow(-30),
            nextMaintenanceDate: daysFromNow(30)
        }
    });

    const genFilter = await prisma.part.create({
        data: {
            name: 'Hava Filtresi',
            partNumber: 'AF-001',
            description: 'Jeneratör hava filtresi',
            criticality: CriticalLevel.MEDIUM,
            maintenanceIntervalDays: 45,
            warningDaysBefore: 7,
            systemId: generatorSystem.id,
            companyId: company.id,
            lastMaintenanceDate: daysFromNow(-40),
            nextMaintenanceDate: daysFromNow(5) // 5 gün sonra - UYARI
        }
    });

    await prisma.part.create({
        data: {
            name: 'Kesici Uç Seti',
            partNumber: 'KU-001',
            description: 'CNC torna kesici uçları',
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
    // PERSONEL ATAMALARI
    // ============================================
    await prisma.facilityAssignment.create({
        data: { userId: chief.id, facilityId: facility.id, companyId: company.id }
    });
    await prisma.facilityAssignment.create({
        data: { userId: engineer.id, facilityId: facility.id, companyId: company.id }
    });
    await prisma.facilityAssignment.create({
        data: { userId: chief.id, facilityId: workshop.id, companyId: company.id }
    });

    // Parça atamaları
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
    // ENVANTER ÖĞELERİ
    // ============================================
    const supplier = await prisma.supplier.create({
        data: {
            name: 'Deniz Yedek Parça A.Ş.',
            contactInfo: 'Tuzla Tersane Bölgesi',
            email: 'info@denizyedek.com',
            phone: '+90 216 555 0100',
            address: 'Tuzla, İstanbul',
            companyId: company.id
        }
    });

    const invOilFilter = await prisma.inventoryItem.create({
        data: {
            name: 'Yağ Filtresi (Yedek)',
            partNumber: 'OF-001-SPR',
            description: 'Ana motor yağ filtresi yedek parçası',
            unit: 'adet',
            currentStock: 5,
            minimumStock: 2,
            location: 'Depo A - Raf 1',
            companyId: company.id,
            supplierId: supplier.id
        }
    });

    await prisma.inventoryItem.create({
        data: {
            name: 'Hava Filtresi (Yedek)',
            partNumber: 'AF-001-SPR',
            description: 'Jeneratör hava filtresi yedek parçası',
            unit: 'adet',
            currentStock: 3,
            minimumStock: 2,
            location: 'Depo A - Raf 2',
            companyId: company.id,
            supplierId: supplier.id
        }
    });

    await prisma.inventoryItem.create({
        data: {
            name: 'Motor Yağı 15W-40',
            partNumber: 'MY-15W40',
            description: 'Ana motor yağı',
            unit: 'litre',
            currentStock: 200,
            minimumStock: 50,
            location: 'Depo B - Tank 1',
            companyId: company.id,
            supplierId: supplier.id
        }
    });

    await prisma.inventoryItem.create({
        data: {
            name: 'Conta Seti',
            partNumber: 'CS-001',
            description: 'Motor genel conta seti',
            unit: 'adet',
            currentStock: 1,
            minimumStock: 2, // DÜŞÜK STOK uyarısı tetiklemeli
            location: 'Depo A - Raf 3',
            companyId: company.id
        }
    });

    // Demo stok hareketi
    await prisma.stockMovement.create({
        data: {
            type: 'IN',
            quantity: 5,
            previousStock: 0,
            newStock: 5,
            reason: 'İlk stok girişi',
            inventoryItemId: invOilFilter.id,
            performedById: admin.id,
            companyId: company.id
        }
    });

    // Belge şablonu (global — companyId null)
    await prisma.documentTemplate.create({
        data: {
            name: 'Bakım Raporu Şablonu',
            description: 'Standart bakım raporu formu',
            filePath: 'templates/maintenance-report.pdf',
            fileType: 'application/pdf'
        }
    });

    // ============================================
    // İŞ EMİRLERİ (Work Orders)
    // ============================================
    const currentYear = new Date().getFullYear();

    await prisma.workOrder.create({
        data: {
            workOrderNumber: `WO-${currentYear}-0001`,
            type: 'PLANNED',
            priority: 'HIGH',
            status: 'OPEN',
            title: 'Yağ Filtresi Periyodik Bakım',
            description: 'Ana motor yağ filtresi periyodik değişimi ve kontrolü',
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
                    { description: 'Eski filtreyi sök', sortOrder: 1, companyId: company.id },
                    { description: 'Conta yüzeyini temizle', sortOrder: 2, companyId: company.id },
                    { description: 'Yeni filtreyi tak', sortOrder: 3, companyId: company.id },
                    { description: 'Yağ seviyesini kontrol et', sortOrder: 4, companyId: company.id },
                    { description: 'Sızdırmazlık testi yap', sortOrder: 5, companyId: company.id }
                ]
            }
        }
    });

    await prisma.workOrder.create({
        data: {
            workOrderNumber: `WO-${currentYear}-0002`,
            type: 'CORRECTIVE',
            priority: 'CRITICAL',
            status: 'IN_PROGRESS',
            title: 'Yakıt Pompası Arıza Giderme',
            description: 'Yüksek basınç yakıt pompasında basınç düşümü tespit edildi',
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
                    { description: 'Pompayı sök', sortOrder: 1, isCompleted: true, completedById: engineer.id, completedAt: new Date(), companyId: company.id },
                    { description: 'Valf ve contaları kontrol et', sortOrder: 2, companyId: company.id },
                    { description: 'Arızalı parçaları değiştir', sortOrder: 3, companyId: company.id },
                    { description: 'Pompayı geri monte et', sortOrder: 4, companyId: company.id },
                    { description: 'Basınç testini gerçekleştir', sortOrder: 5, companyId: company.id }
                ]
            }
        }
    });

    await prisma.workOrder.create({
        data: {
            workOrderNumber: `WO-${currentYear}-0003`,
            type: 'PLANNED',
            priority: 'MEDIUM',
            status: 'DRAFT',
            title: 'Jenöratör Hava Filtresi Değişimi',
            description: 'Periyodik hava filtresi değişimi',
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

    console.log('✅ Database seeded successfully!');
    console.log(`
Demo Kullanıcılar:
Platform Admin: admin@platform.com / superadmin123

Demo Şirket (demo.yourdomain.com):
- Admin: admin@demo.com / admin123
- Baş Mühendis: chief@demo.com / chief123
- 2. Mühendis: engineer@demo.com / engineer123

Test Şirket (test.yourdomain.com):
- Admin: admin@test.com / admin123

Demo Tesisler:
- MV Marmara Star (Gemi, ID: 9876543)
  ├─ Ana Makine Sistemi → 3 parça
  └─ Jeneratör Sistemi → 1 parça
- İstanbul Bakım Atölyesi (Workshop, ID: WSH-001)
  └─ Torna Tezgahı → 1 parça

Tesis Tipleri: Gemi, Workshop, Tesis
Rütbeler: Baş Mühendis (onay yetkili), 2. Mühendis, 3. Mühendis, ETO, Stajyer Mühendis
Bakım Tipleri: Periyodik Bakım, Arıza Giderme, Revizyon, Acil Müdahale
Envanter: 4 kalem (1 düşük stoklu)
İş Emirleri: 3 adet (1 Açık, 1 Devam Eden, 1 Taslak)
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
