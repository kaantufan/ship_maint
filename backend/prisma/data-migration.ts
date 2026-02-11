/**
 * Data Migration Script — Multi-Tenant denormalization
 * 
 * Bu script mevcut verilerde companyId alanlarını doldurur.
 * Schema migration'dan sonra çalıştırılmalıdır.
 * 
 * Usage: npx ts-node prisma/data-migration.ts
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function migrateData() {
    console.log('🔄 Starting data migration for multi-tenant denormalization...');

    // 1. Systems — companyId from facility
    const systems = await prisma.system.findMany({
        where: { companyId: '' }, // Only unmigrated
        include: { facility: { select: { companyId: true } } }
    });
    for (const system of systems) {
        if (system.facility.companyId) {
            await prisma.system.update({
                where: { id: system.id },
                data: { companyId: system.facility.companyId }
            });
        }
    }
    console.log(`  ✅ Systems migrated: ${systems.length}`);

    // 2. Parts — companyId from system→facility
    const parts = await prisma.part.findMany({
        where: { companyId: '' },
        include: { system: { include: { facility: { select: { companyId: true } } } } }
    });
    for (const part of parts) {
        if (part.system.facility.companyId) {
            await prisma.part.update({
                where: { id: part.id },
                data: { companyId: part.system.facility.companyId }
            });
        }
    }
    console.log(`  ✅ Parts migrated: ${parts.length}`);

    // 3. MaintenanceRecords — companyId from part→system→facility
    const records = await prisma.maintenanceRecord.findMany({
        where: { companyId: '' },
        include: { part: { include: { system: { include: { facility: { select: { companyId: true } } } } } } }
    });
    for (const record of records) {
        if (record.part.system.facility.companyId) {
            await prisma.maintenanceRecord.update({
                where: { id: record.id },
                data: { companyId: record.part.system.facility.companyId }
            });
        }
    }
    console.log(`  ✅ MaintenanceRecords migrated: ${records.length}`);

    // 4. Notifications — companyId from user
    const notifications = await prisma.notification.findMany({
        where: { companyId: '' },
        include: { user: { select: { companyId: true } } }
    });
    for (const notif of notifications) {
        if (notif.user.companyId) {
            await prisma.notification.update({
                where: { id: notif.id },
                data: { companyId: notif.user.companyId }
            });
        }
    }
    console.log(`  ✅ Notifications migrated: ${notifications.length}`);

    // 5. ActivityLogs — companyId from user
    const logs = await prisma.activityLog.findMany({
        where: { companyId: '' },
        include: { user: { select: { companyId: true } } }
    });
    for (const log of logs) {
        if (log.user.companyId) {
            await prisma.activityLog.update({
                where: { id: log.id },
                data: { companyId: log.user.companyId }
            });
        }
    }
    console.log(`  ✅ ActivityLogs migrated: ${logs.length}`);

    // 6. Photos — companyId from maintenanceRecord chain
    const photos = await prisma.photo.findMany({
        where: { companyId: '' },
        include: { maintenanceRecord: { include: { part: { include: { system: { include: { facility: { select: { companyId: true } } } } } } } } }
    });
    for (const photo of photos) {
        if (photo.maintenanceRecord.part.system.facility.companyId) {
            await prisma.photo.update({
                where: { id: photo.id },
                data: { companyId: photo.maintenanceRecord.part.system.facility.companyId }
            });
        }
    }
    console.log(`  ✅ Photos migrated: ${photos.length}`);

    // 7. StockMovements — companyId from inventoryItem
    const movements = await prisma.stockMovement.findMany({
        where: { companyId: '' },
        include: { inventoryItem: { select: { companyId: true } } }
    });
    for (const movement of movements) {
        if (movement.inventoryItem.companyId) {
            await prisma.stockMovement.update({
                where: { id: movement.id },
                data: { companyId: movement.inventoryItem.companyId }
            });
        }
    }
    console.log(`  ✅ StockMovements migrated: ${movements.length}`);

    // 8. WorkOrderChecklists — companyId from workOrder
    const checklists = await prisma.workOrderChecklist.findMany({
        where: { companyId: '' },
        include: { workOrder: { select: { companyId: true } } }
    });
    for (const checklist of checklists) {
        if (checklist.workOrder.companyId) {
            await prisma.workOrderChecklist.update({
                where: { id: checklist.id },
                data: { companyId: checklist.workOrder.companyId }
            });
        }
    }
    console.log(`  ✅ WorkOrderChecklists migrated: ${checklists.length}`);

    // 9. FacilityAssignments — companyId from user
    const facilityAssignments = await prisma.facilityAssignment.findMany({
        where: { companyId: '' },
        include: { user: { select: { companyId: true } } }
    });
    for (const fa of facilityAssignments) {
        if (fa.user.companyId) {
            await prisma.facilityAssignment.update({
                where: { id: fa.id },
                data: { companyId: fa.user.companyId }
            });
        }
    }
    console.log(`  ✅ FacilityAssignments migrated: ${facilityAssignments.length}`);

    // 10. PartAssignments — companyId from user
    const partAssignments = await prisma.partAssignment.findMany({
        where: { companyId: '' },
        include: { user: { select: { companyId: true } } }
    });
    for (const pa of partAssignments) {
        if (pa.user.companyId) {
            await prisma.partAssignment.update({
                where: { id: pa.id },
                data: { companyId: pa.user.companyId }
            });
        }
    }
    console.log(`  ✅ PartAssignments migrated: ${partAssignments.length}`);

    console.log('✅ Data migration complete!');
}

migrateData()
    .catch(console.error)
    .finally(() => prisma.$disconnect());
