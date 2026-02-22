import { prisma } from '../config/database';
import { CriticalLevel } from '@prisma/client';
import logger from '../config/logger';

/**
 * Seeds realistic demo data for a company so users can explore the product.
 * Creates: 2 facilities, systems, parts, maintenance records, work orders,
 * inventory items, certificates, and surveys.
 */
export async function seedDemoData(companyId: string, userId: string) {
    const daysFromNow = (d: number) => {
        const date = new Date();
        date.setDate(date.getDate() + d);
        return date;
    };

    // Get existing facility types, ranks, and maintenance types
    const facilityTypes = await prisma.facilityType.findMany({ where: { companyId } });
    const maintenanceTypes = await prisma.maintenanceType.findMany({ where: { companyId } });

    const vesselType = facilityTypes.find(ft => ft.name === 'Vessel') || facilityTypes.find(ft => ft.name === 'Gemi') || facilityTypes[0];
    const workshopType = facilityTypes.find(ft => ft.name === 'Workshop') || facilityTypes[1] || facilityTypes[0];
    const periodicType = maintenanceTypes.find(mt => mt.name === 'Periodic Maintenance') || maintenanceTypes.find(mt => mt.name === 'Periyodik Bakım') || maintenanceTypes[0];
    const correctiveType = maintenanceTypes.find(mt => mt.name === 'Corrective Maintenance') || maintenanceTypes.find(mt => mt.name === 'Arıza Giderme') || maintenanceTypes[1] || maintenanceTypes[0];

    if (!vesselType || !periodicType) {
        throw new Error('Default facility types or maintenance types not found. Please ensure defaults are seeded first.');
    }

    // ============================================
    // FACILITIES
    // ============================================
    const vessel = await prisma.facility.create({
        data: {
            name: 'MV Demo Star',
            identifier: 'IMO-1234567',
            flag: 'Turkey',
            companyId,
            facilityTypeId: vesselType.id,
        },
    });

    const workshop = await prisma.facility.create({
        data: {
            name: 'Main Workshop',
            identifier: 'WSH-DEMO-001',
            companyId,
            facilityTypeId: workshopType.id,
        },
    });

    // ============================================
    // SYSTEMS
    // ============================================
    const mainEngine = await prisma.system.create({
        data: {
            name: 'Main Engine System',
            description: 'Ship main propulsion system — MAN B&W 6S50MC-C',
            facilityId: vessel.id,
            companyId,
        },
    });

    const generator = await prisma.system.create({
        data: {
            name: 'Generator System',
            description: 'Power generation system — 3x Caterpillar C18',
            facilityId: vessel.id,
            companyId,
        },
    });

    const navigation = await prisma.system.create({
        data: {
            name: 'Navigation System',
            description: 'Radar, GPS, AIS and communication equipment',
            facilityId: vessel.id,
            companyId,
        },
    });

    const workshopSystem = await prisma.system.create({
        data: {
            name: 'CNC Lathe Machine',
            description: 'Hurth WF-600 CNC lathe',
            facilityId: workshop.id,
            companyId,
        },
    });

    // ============================================
    // PARTS
    // ============================================
    const parts = await Promise.all([
        prisma.part.create({
            data: {
                name: 'Oil Filter',
                partNumber: 'MAN-OF-001',
                description: 'Main engine oil filter',
                criticality: CriticalLevel.HIGH,
                maintenanceIntervalDays: 30,
                warningDaysBefore: 5,
                systemId: mainEngine.id,
                companyId,
                lastMaintenanceDate: daysFromNow(-27),
                nextMaintenanceDate: daysFromNow(3),
            },
        }),
        prisma.part.create({
            data: {
                name: 'Fuel Pump',
                partNumber: 'MAN-FP-001',
                description: 'High pressure fuel injection pump',
                criticality: CriticalLevel.CRITICAL,
                maintenanceIntervalDays: 90,
                warningDaysBefore: 14,
                systemId: mainEngine.id,
                companyId,
                lastMaintenanceDate: daysFromNow(-95),
                nextMaintenanceDate: daysFromNow(-5), // OVERDUE
            },
        }),
        prisma.part.create({
            data: {
                name: 'Cooling Water Pump',
                partNumber: 'MAN-CWP-001',
                description: 'Main engine cooling water circulation pump',
                criticality: CriticalLevel.MEDIUM,
                maintenanceIntervalDays: 60,
                warningDaysBefore: 7,
                systemId: mainEngine.id,
                companyId,
                lastMaintenanceDate: daysFromNow(-30),
                nextMaintenanceDate: daysFromNow(30),
            },
        }),
        prisma.part.create({
            data: {
                name: 'Generator Air Filter',
                partNumber: 'CAT-AF-001',
                description: 'Caterpillar generator air filter',
                criticality: CriticalLevel.MEDIUM,
                maintenanceIntervalDays: 45,
                warningDaysBefore: 7,
                systemId: generator.id,
                companyId,
                lastMaintenanceDate: daysFromNow(-40),
                nextMaintenanceDate: daysFromNow(5), // WARNING
            },
        }),
        prisma.part.create({
            data: {
                name: 'Radar Antenna',
                partNumber: 'NAV-RAD-001',
                description: 'X-Band marine radar antenna',
                criticality: CriticalLevel.HIGH,
                maintenanceIntervalDays: 180,
                warningDaysBefore: 30,
                systemId: navigation.id,
                companyId,
                lastMaintenanceDate: daysFromNow(-120),
                nextMaintenanceDate: daysFromNow(60),
            },
        }),
        prisma.part.create({
            data: {
                name: 'Cutting Insert Set',
                partNumber: 'WS-KU-001',
                description: 'CNC lathe cutting insert set',
                criticality: CriticalLevel.LOW,
                maintenanceIntervalDays: 14,
                warningDaysBefore: 3,
                systemId: workshopSystem.id,
                companyId,
                lastMaintenanceDate: daysFromNow(-10),
                nextMaintenanceDate: daysFromNow(4),
            },
        }),
    ]);

    // ============================================
    // SUPPLIER & INVENTORY
    // ============================================
    const supplier = await prisma.supplier.create({
        data: {
            name: 'Marine Spare Parts Inc.',
            contactInfo: 'Tuzla Shipyard Zone',
            email: 'info@marinespares.com',
            phone: '+90 216 555 0100',
            address: 'Tuzla, Istanbul',
            companyId,
        },
    });

    const inventoryItems = await Promise.all([
        prisma.inventoryItem.create({
            data: {
                name: 'Oil Filter (Spare)',
                partNumber: 'OF-001-SPR',
                description: 'Main engine oil filter spare',
                unit: 'pcs',
                currentStock: 5,
                minimumStock: 2,
                location: 'Store A - Shelf 1',
                companyId,
                supplierId: supplier.id,
            },
        }),
        prisma.inventoryItem.create({
            data: {
                name: 'Engine Oil 15W-40',
                partNumber: 'MY-15W40',
                description: 'Main engine oil',
                unit: 'litre',
                currentStock: 200,
                minimumStock: 50,
                location: 'Store B - Tank 1',
                companyId,
                supplierId: supplier.id,
            },
        }),
        prisma.inventoryItem.create({
            data: {
                name: 'Gasket Set',
                partNumber: 'CS-DEMO-001',
                description: 'Engine general gasket set',
                unit: 'pcs',
                currentStock: 1,
                minimumStock: 2, // LOW STOCK
                location: 'Store A - Shelf 3',
                companyId,
            },
        }),
    ]);

    // Stock movement
    await prisma.stockMovement.create({
        data: {
            type: 'IN',
            quantity: 5,
            previousStock: 0,
            newStock: 5,
            reason: 'Initial stock entry',
            inventoryItemId: inventoryItems[0].id,
            performedById: userId,
            companyId,
        },
    });

    // ============================================
    // MAINTENANCE RECORDS
    // ============================================
    await Promise.all([
        prisma.maintenanceRecord.create({
            data: {
                performedDate: daysFromNow(-27),
                workDescription: 'Periodic oil filter replacement completed. Old filter inspected, new filter installed.',
                notes: 'Filter used from stock.',
                maintenanceTypeId: periodicType.id,
                partId: parts[0].id,
                performedById: userId,
                companyId,
                status: 'APPROVED',
            },
        }),
        prisma.maintenanceRecord.create({
            data: {
                performedDate: daysFromNow(-30),
                workDescription: 'Cooling water pump periodic inspection and gasket replacement completed.',
                notes: 'Gasket used from gasket set stock, inventory updated.',
                maintenanceTypeId: periodicType.id,
                partId: parts[2].id,
                performedById: userId,
                companyId,
                status: 'APPROVED',
            },
        }),
        prisma.maintenanceRecord.create({
            data: {
                performedDate: daysFromNow(-2),
                workDescription: 'Pressure loss detected in high pressure fuel pump. Valve inspection in progress.',
                notes: 'Emergency repair required — parts ordered.',
                maintenanceTypeId: correctiveType.id,
                partId: parts[1].id,
                performedById: userId,
                companyId,
                status: 'PENDING',
            },
        }),
    ]);

    // ============================================
    // WORK ORDERS
    // ============================================
    const currentYear = new Date().getFullYear();

    await Promise.all([
        prisma.workOrder.create({
            data: {
                workOrderNumber: `WO-${currentYear}-D001`,
                type: 'PLANNED',
                priority: 'HIGH',
                status: 'OPEN',
                title: 'Oil Filter Periodic Maintenance',
                description: 'Main engine oil filter replacement and oil system inspection.',
                scheduledDate: daysFromNow(3),
                dueDate: daysFromNow(5),
                estimatedHours: 2,
                facilityId: vessel.id,
                systemId: mainEngine.id,
                partId: parts[0].id,
                assignedToId: userId,
                createdById: userId,
                companyId,
                checklist: {
                    create: [
                        { description: 'Remove old filter', sortOrder: 1, companyId },
                        { description: 'Clean gasket surface', sortOrder: 2, companyId },
                        { description: 'Install new filter', sortOrder: 3, companyId },
                        { description: 'Check oil level', sortOrder: 4, companyId },
                        { description: 'Perform leak test', sortOrder: 5, companyId },
                    ],
                },
            },
        }),
        prisma.workOrder.create({
            data: {
                workOrderNumber: `WO-${currentYear}-D002`,
                type: 'CORRECTIVE',
                priority: 'CRITICAL',
                status: 'IN_PROGRESS',
                title: 'Fuel Pump Emergency Repair',
                description: 'Pressure drop in high pressure fuel pump. Valve and gasket inspection.',
                scheduledDate: daysFromNow(-2),
                dueDate: daysFromNow(1),
                estimatedHours: 6,
                facilityId: vessel.id,
                systemId: mainEngine.id,
                partId: parts[1].id,
                assignedToId: userId,
                createdById: userId,
                companyId,
                checklist: {
                    create: [
                        { description: 'Disassemble pump', sortOrder: 1, isCompleted: true, completedById: userId, completedAt: new Date(), companyId },
                        { description: 'Inspect valves and gaskets', sortOrder: 2, companyId },
                        { description: 'Replace faulty parts', sortOrder: 3, companyId },
                        { description: 'Reassemble pump', sortOrder: 4, companyId },
                        { description: 'Perform pressure test', sortOrder: 5, companyId },
                    ],
                },
            },
        }),
        prisma.workOrder.create({
            data: {
                workOrderNumber: `WO-${currentYear}-D003`,
                type: 'PLANNED',
                priority: 'MEDIUM',
                status: 'DRAFT',
                title: 'Generator Air Filter Replacement',
                description: 'Caterpillar generator air filter periodic replacement.',
                scheduledDate: daysFromNow(5),
                dueDate: daysFromNow(7),
                estimatedHours: 1,
                facilityId: vessel.id,
                systemId: generator.id,
                partId: parts[3].id,
                createdById: userId,
                companyId,
            },
        }),
    ]);

    // ============================================
    // CERTIFICATES
    // ============================================
    try {
        await Promise.all([
            prisma.certificate.create({
                data: {
                    name: 'Safety Management Certificate (SMC)',
                    certificateNo: 'SMC-2024-001',
                    issuedBy: 'Turkish Lloyd',
                    issuedDate: daysFromNow(-365),
                    expiryDate: daysFromNow(30),  // Expiring soon
                    status: 'ACTIVE',
                    facilityId: vessel.id,
                    companyId,
                },
            }),
            prisma.certificate.create({
                data: {
                    name: 'International Tonnage Certificate (ITC)',
                    certificateNo: 'ITC-2023-001',
                    issuedBy: 'Turkish Lloyd',
                    issuedDate: daysFromNow(-730),
                    expiryDate: daysFromNow(365),
                    status: 'ACTIVE',
                    facilityId: vessel.id,
                    companyId,
                },
            }),
            prisma.certificate.create({
                data: {
                    name: 'MARPOL Certificate (IOPP)',
                    certificateNo: 'IOPP-2024-001',
                    issuedBy: 'Bureau Veritas',
                    issuedDate: daysFromNow(-200),
                    expiryDate: daysFromNow(-10), // EXPIRED
                    status: 'EXPIRED',
                    facilityId: vessel.id,
                    companyId,
                },
            }),
        ]);
    } catch (certError) {
        logger.warn('Demo certificates creation skipped (model may not exist)', { error: certError });
    }

    // ============================================
    // SURVEYS
    // ============================================
    try {
        await Promise.all([
            prisma.survey.create({
                data: {
                    description: 'Annual Class Survey',
                    surveyType: 'ANNUAL',
                    classSociety: 'TURKISH_LLOYD',
                    dueDate: daysFromNow(45),
                    status: 'SCHEDULED',
                    facilityId: vessel.id,
                    companyId,
                },
            }),
            prisma.survey.create({
                data: {
                    description: 'Intermediate Survey',
                    surveyType: 'INTERMEDIATE',
                    classSociety: 'BUREAU_VERITAS',
                    dueDate: daysFromNow(180),
                    status: 'SCHEDULED',
                    facilityId: vessel.id,
                    companyId,
                },
            }),
            prisma.survey.create({
                data: {
                    description: 'Bottom Survey',
                    surveyType: 'BOTTOM',
                    classSociety: 'TURKISH_LLOYD',
                    dueDate: daysFromNow(-5), // OVERDUE
                    status: 'OVERDUE',
                    facilityId: vessel.id,
                    companyId,
                },
            }),
        ]);
    } catch (surveyError) {
        logger.warn('Demo surveys creation skipped (model may not exist)', { error: surveyError });
    }

    // ============================================
    // NOTIFICATIONS
    // ============================================
    await Promise.all([
        prisma.notification.create({
            data: {
                title: 'Fuel Pump maintenance overdue!',
                message: 'MV Demo Star — Fuel Pump (MAN-FP-001) maintenance was due 5 days ago.',
                type: 'MAINTENANCE_OVERDUE',
                userId,
                companyId,
            },
        }),
        prisma.notification.create({
            data: {
                title: 'Oil Filter maintenance approaching',
                message: 'MV Demo Star — Oil Filter (MAN-OF-001) maintenance due in 3 days.',
                type: 'MAINTENANCE_DUE',
                userId,
                companyId,
            },
        }),
        prisma.notification.create({
            data: {
                title: 'Low stock warning',
                message: 'Gasket Set (CS-DEMO-001) stock level is below minimum.',
                type: 'LOW_STOCK',
                userId,
                companyId,
            },
        }),
    ]);

    logger.info('Demo data seeded successfully', { companyId });
    return {
        facilities: 2,
        systems: 4,
        parts: 6,
        workOrders: 3,
        inventoryItems: 3,
        maintenanceRecords: 3,
        certificates: 3,
        surveys: 3,
        notifications: 3,
    };
}

/**
 * Clears all demo/generated data for a company, keeping the company, admin user, and defaults.
 */
export async function clearDemoData(companyId: string) {
    // Delete in dependency order (most dependent first)
    await prisma.stockMovement.deleteMany({ where: { companyId } });
    await prisma.notification.deleteMany({ where: { companyId } });
    await prisma.activityLog.deleteMany({ where: { companyId } });
    await prisma.workOrderChecklist.deleteMany({ where: { companyId } });
    await prisma.workOrder.deleteMany({ where: { companyId } });
    await prisma.maintenanceRecord.deleteMany({ where: { companyId } });
    await prisma.runningHoursLog.deleteMany({ where: { companyId } });
    await prisma.billOfMaterial.deleteMany({ where: { companyId } });
    await prisma.partAssignment.deleteMany({ where: { companyId } });
    await prisma.facilityAssignment.deleteMany({ where: { companyId } });

    // Try certificate/survey (may not exist)
    try {
        await prisma.certificate.deleteMany({ where: { companyId } });
        await prisma.survey.deleteMany({ where: { companyId } });
    } catch { /* models may not exist */ }

    await prisma.photo.deleteMany({ where: { companyId } });
    await prisma.document.deleteMany({ where: { companyId } });
    await prisma.inventoryItem.deleteMany({ where: { companyId } });
    await prisma.supplier.deleteMany({ where: { companyId } });
    await prisma.part.deleteMany({ where: { companyId } });
    await prisma.system.deleteMany({ where: { companyId } });
    await prisma.facility.deleteMany({ where: { companyId } });

    logger.info('Demo data cleared', { companyId });
}
