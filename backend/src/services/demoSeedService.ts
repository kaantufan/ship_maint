import { prisma } from '../config/database';
import {
    CriticalLevel,
    LogAction,
    NotificationType,
    Prisma,
    Sector,
    UserRole,
    UserStatus,
} from '@prisma/client';
import logger from '../config/logger';
import { getTenantPrisma } from '../config/tenantPrisma';
import {
    buildUserAuthorizationVersion,
    COMPANY_AUTHENTICATION_STATE_SELECT,
    isCompanyAuthenticationEligible,
    nextAuthorizationUpdatedAt,
    USER_AUTHORIZATION_STATE_SELECT,
} from '../utils/userAuthorizationVersion';
import { seedInventoryItemWithOpeningBalance } from './seedInventoryLedger';
import { runUsersAuthorizationMutation } from './authorizationBarrierService';
import { HttpError } from '../utils/errors';

export type DemoSector = 'MARITIME' | 'MANUFACTURING';

const daysFromNow = (d: number) => {
    const date = new Date();
    date.setDate(date.getDate() + d);
    return date;
};

// ============================================
// DEMO TEMPLATE DATA STRUCTURES
// ============================================

interface DemoFacilityTemplate {
    name: string;
    identifier: string;
    flag?: string;
    sector: Sector;
    /** which facilityType lookup group this facility uses ('primary' | 'secondary') */
    typeGroup: 'primary' | 'secondary';
}

interface DemoSystemTemplate {
    name: string;
    description: string;
    facilityIndex: number;
}

interface DemoPartTemplate {
    name: string;
    partNumber: string;
    description: string;
    criticality: CriticalLevel;
    maintenanceIntervalDays: number;
    warningDaysBefore: number;
    systemIndex: number;
    lastMaintenanceDateOffset: number;
    nextMaintenanceDateOffset: number;
}

interface DemoSupplierTemplate {
    name: string;
    contactInfo: string;
    email: string;
    phone: string;
    address: string;
}

interface DemoInventoryItemTemplate {
    name: string;
    partNumber: string;
    description: string;
    unit: string;
    openingStock: number;
    minimumStock: number;
    location: string;
    useSupplier: boolean;
    facilityIndex: number;
}

interface DemoChecklistItemTemplate {
    description: string;
    sortOrder: number;
    isCompleted?: boolean;
}

interface DemoWorkOrderTemplate {
    workOrderNumberSuffix: string;
    type: 'PLANNED' | 'CORRECTIVE';
    priority: 'HIGH' | 'CRITICAL' | 'MEDIUM';
    status: 'OPEN' | 'IN_PROGRESS' | 'DRAFT';
    title: string;
    description: string;
    scheduledDateOffset: number;
    dueDateOffset: number;
    estimatedHours: number;
    facilityIndex: number;
    systemIndex: number;
    partIndex: number;
    assignToUser: boolean;
    checklist?: DemoChecklistItemTemplate[];
}

interface DemoNotificationTemplate {
    title: string;
    message: string;
    type: NotificationType;
}

interface DemoCertificateTemplate {
    name: string;
    category: string;
    issuedBy: string;
    issuedDateOffset: number;
    expiryDateOffset: number;
    facilityIndex: number;
}

interface DemoTemplate {
    facilities: DemoFacilityTemplate[];
    systems: DemoSystemTemplate[];
    parts: DemoPartTemplate[];
    supplier: DemoSupplierTemplate;
    inventoryItems: DemoInventoryItemTemplate[];
    maintenanceRecords: {
        performedDateOffset: number;
        workDescription: string;
        notes: string;
        useCorrectiveType: boolean;
        partIndex: number;
        status: 'APPROVED' | 'PENDING';
    }[];
    workOrders: DemoWorkOrderTemplate[];
    notifications: DemoNotificationTemplate[];
    certificates?: DemoCertificateTemplate[];
}

// ============================================
// MARITIME TEMPLATE (existing content, unchanged)
// ============================================
const MARITIME_TEMPLATE: DemoTemplate = {
    facilities: [
        { name: 'MV Demo Star', identifier: 'IMO-1234567', flag: 'Turkey', sector: Sector.MARITIME, typeGroup: 'primary' },
        { name: 'Main Workshop', identifier: 'WSH-DEMO-001', sector: Sector.DEFAULT, typeGroup: 'secondary' },
    ],
    systems: [
        { name: 'Main Engine System', description: 'Ship main propulsion system — MAN B&W 6S50MC-C', facilityIndex: 0 },
        { name: 'Generator System', description: 'Power generation system — 3x Caterpillar C18', facilityIndex: 0 },
        { name: 'Navigation System', description: 'Radar, GPS, AIS and communication equipment', facilityIndex: 0 },
        { name: 'CNC Lathe Machine', description: 'Hurth WF-600 CNC lathe', facilityIndex: 1 },
    ],
    parts: [
        {
            name: 'Oil Filter', partNumber: 'MAN-OF-001', description: 'Main engine oil filter',
            criticality: CriticalLevel.HIGH, maintenanceIntervalDays: 30, warningDaysBefore: 5, systemIndex: 0,
            lastMaintenanceDateOffset: -27, nextMaintenanceDateOffset: 3,
        },
        {
            name: 'Fuel Pump', partNumber: 'MAN-FP-001', description: 'High pressure fuel injection pump',
            criticality: CriticalLevel.CRITICAL, maintenanceIntervalDays: 90, warningDaysBefore: 14, systemIndex: 0,
            lastMaintenanceDateOffset: -95, nextMaintenanceDateOffset: -5, // OVERDUE
        },
        {
            name: 'Cooling Water Pump', partNumber: 'MAN-CWP-001', description: 'Main engine cooling water circulation pump',
            criticality: CriticalLevel.MEDIUM, maintenanceIntervalDays: 60, warningDaysBefore: 7, systemIndex: 0,
            lastMaintenanceDateOffset: -30, nextMaintenanceDateOffset: 30,
        },
        {
            name: 'Generator Air Filter', partNumber: 'CAT-AF-001', description: 'Caterpillar generator air filter',
            criticality: CriticalLevel.MEDIUM, maintenanceIntervalDays: 45, warningDaysBefore: 7, systemIndex: 1,
            lastMaintenanceDateOffset: -40, nextMaintenanceDateOffset: 5, // WARNING
        },
        {
            name: 'Radar Antenna', partNumber: 'NAV-RAD-001', description: 'X-Band marine radar antenna',
            criticality: CriticalLevel.HIGH, maintenanceIntervalDays: 180, warningDaysBefore: 30, systemIndex: 2,
            lastMaintenanceDateOffset: -120, nextMaintenanceDateOffset: 60,
        },
        {
            name: 'Cutting Insert Set', partNumber: 'WS-KU-001', description: 'CNC lathe cutting insert set',
            criticality: CriticalLevel.LOW, maintenanceIntervalDays: 14, warningDaysBefore: 3, systemIndex: 3,
            lastMaintenanceDateOffset: -10, nextMaintenanceDateOffset: 4,
        },
    ],
    supplier: {
        name: 'Marine Spare Parts Inc.',
        contactInfo: 'Tuzla Shipyard Zone',
        email: 'info@marinespares.com',
        phone: '+90 216 555 0100',
        address: 'Tuzla, Istanbul',
    },
    inventoryItems: [
        { name: 'Oil Filter (Spare)', partNumber: 'OF-001-SPR', description: 'Main engine oil filter spare', unit: 'pcs', openingStock: 5, minimumStock: 2, location: 'Store A - Shelf 1', useSupplier: true, facilityIndex: 0 },
        { name: 'Engine Oil 15W-40', partNumber: 'MY-15W40', description: 'Main engine oil', unit: 'litre', openingStock: 200, minimumStock: 50, location: 'Store B - Tank 1', useSupplier: true, facilityIndex: 0 },
        { name: 'Gasket Set', partNumber: 'CS-DEMO-001', description: 'Engine general gasket set', unit: 'pcs', openingStock: 0, minimumStock: 2, location: 'Store A - Shelf 3', useSupplier: false, facilityIndex: 1 }, // OUT OF STOCK
    ],
    maintenanceRecords: [
        { performedDateOffset: -27, workDescription: 'Periodic oil filter replacement completed. Old filter inspected, new filter installed.', notes: 'Filter used from stock.', useCorrectiveType: false, partIndex: 0, status: 'APPROVED' },
        { performedDateOffset: -30, workDescription: 'Cooling water pump periodic inspection and gasket replacement completed.', notes: 'Gasket used from gasket set stock, inventory updated.', useCorrectiveType: false, partIndex: 2, status: 'APPROVED' },
        { performedDateOffset: -2, workDescription: 'Pressure loss detected in high pressure fuel pump. Valve inspection in progress.', notes: 'Emergency repair required — parts ordered.', useCorrectiveType: true, partIndex: 1, status: 'PENDING' },
    ],
    workOrders: [
        {
            workOrderNumberSuffix: 'D001', type: 'PLANNED', priority: 'HIGH', status: 'OPEN',
            title: 'Oil Filter Periodic Maintenance',
            description: 'Main engine oil filter replacement and oil system inspection.',
            scheduledDateOffset: 3, dueDateOffset: 5, estimatedHours: 2,
            facilityIndex: 0, systemIndex: 0, partIndex: 0, assignToUser: true,
            checklist: [
                { description: 'Remove old filter', sortOrder: 1 },
                { description: 'Clean gasket surface', sortOrder: 2 },
                { description: 'Install new filter', sortOrder: 3 },
                { description: 'Check oil level', sortOrder: 4 },
                { description: 'Perform leak test', sortOrder: 5 },
            ],
        },
        {
            workOrderNumberSuffix: 'D002', type: 'CORRECTIVE', priority: 'CRITICAL', status: 'IN_PROGRESS',
            title: 'Fuel Pump Emergency Repair',
            description: 'Pressure drop in high pressure fuel pump. Valve and gasket inspection.',
            scheduledDateOffset: -2, dueDateOffset: 1, estimatedHours: 6,
            facilityIndex: 0, systemIndex: 0, partIndex: 1, assignToUser: true,
            checklist: [
                { description: 'Disassemble pump', sortOrder: 1, isCompleted: true },
                { description: 'Inspect valves and gaskets', sortOrder: 2 },
                { description: 'Replace faulty parts', sortOrder: 3 },
                { description: 'Reassemble pump', sortOrder: 4 },
                { description: 'Perform pressure test', sortOrder: 5 },
            ],
        },
        {
            workOrderNumberSuffix: 'D003', type: 'PLANNED', priority: 'MEDIUM', status: 'DRAFT',
            title: 'Generator Air Filter Replacement',
            description: 'Caterpillar generator air filter periodic replacement.',
            scheduledDateOffset: 5, dueDateOffset: 7, estimatedHours: 1,
            facilityIndex: 0, systemIndex: 1, partIndex: 3, assignToUser: false,
        },
    ],
    notifications: [
        { title: 'Fuel Pump maintenance overdue!', message: 'MV Demo Star — Fuel Pump (MAN-FP-001) maintenance was due 5 days ago.', type: 'MAINTENANCE_OVERDUE' },
        { title: 'Oil Filter maintenance approaching', message: 'MV Demo Star — Oil Filter (MAN-OF-001) maintenance due in 3 days.', type: 'MAINTENANCE_DUE' },
        { title: 'Low stock warning', message: 'Gasket Set (CS-DEMO-001) stock level is below minimum.', type: 'LOW_STOCK' },
    ],
    certificates: [
        { name: 'Safety Management Certificate (ISM)', category: 'statutory', issuedBy: 'Class Society', issuedDateOffset: -300, expiryDateOffset: 25, facilityIndex: 0 },
        { name: 'Load Line Certificate', category: 'statutory', issuedBy: 'Class Society', issuedDateOffset: -300, expiryDateOffset: 200, facilityIndex: 0 },
    ],
};

// ============================================
// MANUFACTURING TEMPLATE
// ============================================
const MANUFACTURING_TEMPLATE: DemoTemplate = {
    facilities: [
        { name: 'Demo Plant Alpha', identifier: 'PLANT-DEMO-001', sector: Sector.MANUFACTURING, typeGroup: 'primary' },
        { name: 'Central Maintenance Workshop', identifier: 'WSH-DEMO-002', sector: Sector.DEFAULT, typeGroup: 'secondary' },
    ],
    systems: [
        { name: 'CNC Machining Line', description: 'Automated CNC machining line — 4-axis precision machining', facilityIndex: 0 },
        { name: 'Air Compressor System', description: 'Central compressed air supply — Atlas Copco GA-90', facilityIndex: 0 },
        { name: 'Conveyor Line', description: 'Main production conveyor and sorting line', facilityIndex: 0 },
        { name: 'HVAC Unit', description: 'Facility heating, ventilation and air conditioning unit', facilityIndex: 1 },
    ],
    parts: [
        {
            name: 'Spindle Bearing', partNumber: 'CNC-SB-001', description: 'CNC machining line spindle bearing',
            criticality: CriticalLevel.HIGH, maintenanceIntervalDays: 30, warningDaysBefore: 5, systemIndex: 0,
            lastMaintenanceDateOffset: -27, nextMaintenanceDateOffset: 3,
        },
        {
            name: 'Hydraulic Filter', partNumber: 'CNC-HF-001', description: 'CNC hydraulic system filter',
            criticality: CriticalLevel.CRITICAL, maintenanceIntervalDays: 90, warningDaysBefore: 14, systemIndex: 0,
            lastMaintenanceDateOffset: -95, nextMaintenanceDateOffset: -5, // OVERDUE
        },
        {
            name: 'Drive Belt', partNumber: 'CNC-DB-001', description: 'Main drive belt for CNC machining line',
            criticality: CriticalLevel.MEDIUM, maintenanceIntervalDays: 60, warningDaysBefore: 7, systemIndex: 0,
            lastMaintenanceDateOffset: -30, nextMaintenanceDateOffset: 30,
        },
        {
            name: 'Compressor Air Filter', partNumber: 'ACS-AF-001', description: 'Air compressor intake filter',
            criticality: CriticalLevel.MEDIUM, maintenanceIntervalDays: 45, warningDaysBefore: 7, systemIndex: 1,
            lastMaintenanceDateOffset: -40, nextMaintenanceDateOffset: 5, // WARNING
        },
        {
            name: 'PLC Backup Battery', partNumber: 'CNV-BAT-001', description: 'Conveyor line PLC control backup battery',
            criticality: CriticalLevel.HIGH, maintenanceIntervalDays: 180, warningDaysBefore: 30, systemIndex: 2,
            lastMaintenanceDateOffset: -120, nextMaintenanceDateOffset: 60,
        },
        {
            name: 'Coolant Pump', partNumber: 'HVAC-CP-001', description: 'HVAC unit coolant circulation pump',
            criticality: CriticalLevel.LOW, maintenanceIntervalDays: 14, warningDaysBefore: 3, systemIndex: 3,
            lastMaintenanceDateOffset: -10, nextMaintenanceDateOffset: 4,
        },
    ],
    supplier: {
        name: 'Industrial Components Co.',
        contactInfo: 'Organized Industrial Zone',
        email: 'info@industrialcomponents.com',
        phone: '+90 212 555 0200',
        address: 'Organized Industrial Zone, Istanbul',
    },
    inventoryItems: [
        { name: 'Spindle Bearing (Spare)', partNumber: 'SB-001-SPR', description: 'CNC spindle bearing spare', unit: 'pcs', openingStock: 5, minimumStock: 2, location: 'Store A - Shelf 1', useSupplier: true, facilityIndex: 0 },
        { name: 'Hydraulic Oil ISO 46', partNumber: 'HYD-ISO46', description: 'Hydraulic system oil', unit: 'litre', openingStock: 200, minimumStock: 50, location: 'Store B - Tank 1', useSupplier: true, facilityIndex: 0 },
        { name: 'Gasket Set', partNumber: 'CS-DEMO-002', description: 'General purpose gasket set', unit: 'pcs', openingStock: 0, minimumStock: 2, location: 'Store A - Shelf 3', useSupplier: false, facilityIndex: 1 }, // OUT OF STOCK
    ],
    maintenanceRecords: [
        { performedDateOffset: -27, workDescription: 'Periodic spindle bearing inspection completed. Bearing lubricated and re-torqued.', notes: 'Lubricant used from stock.', useCorrectiveType: false, partIndex: 0, status: 'APPROVED' },
        { performedDateOffset: -30, workDescription: 'Drive belt periodic inspection and tension adjustment completed.', notes: 'Gasket used from gasket set stock, inventory updated.', useCorrectiveType: false, partIndex: 2, status: 'APPROVED' },
        { performedDateOffset: -2, workDescription: 'Pressure loss detected in hydraulic filter. Valve inspection in progress.', notes: 'Emergency repair required — parts ordered.', useCorrectiveType: true, partIndex: 1, status: 'PENDING' },
    ],
    workOrders: [
        {
            workOrderNumberSuffix: 'D001', type: 'PLANNED', priority: 'HIGH', status: 'OPEN',
            title: 'Spindle Bearing Replacement',
            description: 'CNC machining line spindle bearing replacement and lubrication check.',
            scheduledDateOffset: 3, dueDateOffset: 5, estimatedHours: 2,
            facilityIndex: 0, systemIndex: 0, partIndex: 0, assignToUser: true,
            checklist: [
                { description: 'Remove old bearing', sortOrder: 1 },
                { description: 'Clean housing surface', sortOrder: 2 },
                { description: 'Install new bearing', sortOrder: 3 },
                { description: 'Check lubrication level', sortOrder: 4 },
                { description: 'Perform run-out test', sortOrder: 5 },
            ],
        },
        {
            workOrderNumberSuffix: 'D002', type: 'CORRECTIVE', priority: 'CRITICAL', status: 'IN_PROGRESS',
            title: 'Hydraulic System Emergency Repair',
            description: 'Pressure drop in hydraulic filter. Valve and gasket inspection.',
            scheduledDateOffset: -2, dueDateOffset: 1, estimatedHours: 6,
            facilityIndex: 0, systemIndex: 0, partIndex: 1, assignToUser: true,
            checklist: [
                { description: 'Disassemble hydraulic unit', sortOrder: 1, isCompleted: true },
                { description: 'Inspect valves and gaskets', sortOrder: 2 },
                { description: 'Replace faulty parts', sortOrder: 3 },
                { description: 'Reassemble unit', sortOrder: 4 },
                { description: 'Perform pressure test', sortOrder: 5 },
            ],
        },
        {
            workOrderNumberSuffix: 'D003', type: 'PLANNED', priority: 'MEDIUM', status: 'DRAFT',
            title: 'Conveyor Belt Inspection',
            description: 'Conveyor line periodic belt and PLC backup battery inspection.',
            scheduledDateOffset: 5, dueDateOffset: 7, estimatedHours: 1,
            facilityIndex: 0, systemIndex: 2, partIndex: 4, assignToUser: false,
        },
    ],
    notifications: [
        { title: 'Hydraulic Filter maintenance overdue!', message: 'Demo Plant Alpha — Hydraulic Filter (CNC-HF-001) maintenance was due 5 days ago.', type: 'MAINTENANCE_OVERDUE' },
        { title: 'Spindle Bearing maintenance approaching', message: 'Demo Plant Alpha — Spindle Bearing (CNC-SB-001) maintenance due in 3 days.', type: 'MAINTENANCE_DUE' },
        { title: 'Low stock warning', message: 'Gasket Set (CS-DEMO-002) stock level is below minimum.', type: 'LOW_STOCK' },
    ],
};

const DEMO_TEMPLATES: Record<DemoSector, DemoTemplate> = {
    MARITIME: MARITIME_TEMPLATE,
    MANUFACTURING: MANUFACTURING_TEMPLATE,
};

const FACILITY_TYPE_NAME_CANDIDATES: Record<DemoSector, string[]> = {
    MARITIME: ['Vessel', 'Gemi'],
    MANUFACTURING: ['Plant', 'Fabrika', 'Factory'],
};

/**
 * Seeds realistic demo data for a company so users can explore the product.
 * Creates: 2 facilities, systems, parts, maintenance records, work orders,
 * inventory items. Sector-parametric — MARITIME (default) or MANUFACTURING.
 */
export async function seedDemoData(companyId: string, userId: string, sector: DemoSector = 'MARITIME') {
    const template = DEMO_TEMPLATES[sector];

    // Get existing facility types, ranks, and maintenance types
    const facilityTypes = await prisma.facilityType.findMany({ where: { companyId } });
    const maintenanceTypes = await prisma.maintenanceType.findMany({ where: { companyId } });

    const primaryCandidates = FACILITY_TYPE_NAME_CANDIDATES[sector];
    const primaryType = primaryCandidates
        .map(name => facilityTypes.find(ft => ft.name === name))
        .find(Boolean) || facilityTypes[0];
    const workshopType = facilityTypes.find(ft => ft.name === 'Workshop') || facilityTypes[1] || facilityTypes[0];
    const periodicType = maintenanceTypes.find(mt => mt.name === 'Periodic Maintenance') || maintenanceTypes.find(mt => mt.name === 'Periyodik Bakım') || maintenanceTypes[0];
    const correctiveType = maintenanceTypes.find(mt => mt.name === 'Corrective Maintenance') || maintenanceTypes.find(mt => mt.name === 'Arıza Giderme') || maintenanceTypes[1] || maintenanceTypes[0];

    if (!primaryType || !periodicType) {
        throw new Error('Default facility types or maintenance types not found. Please ensure defaults are seeded first.');
    }

    // ============================================
    // FACILITIES
    // ============================================
    const facilities = await Promise.all(
        template.facilities.map(f =>
            prisma.facility.create({
                data: {
                    name: f.name,
                    identifier: f.identifier,
                    ...(f.flag ? { flag: f.flag } : {}),
                    sector: f.sector,
                    companyId,
                    facilityTypeId: f.typeGroup === 'primary' ? primaryType.id : workshopType.id,
                },
            })
        )
    );

    // ============================================
    // SYSTEMS
    // ============================================
    const systems = await Promise.all(
        template.systems.map(s =>
            prisma.system.create({
                data: {
                    name: s.name,
                    description: s.description,
                    facilityId: facilities[s.facilityIndex].id,
                    companyId,
                },
            })
        )
    );

    // ============================================
    // PARTS
    // ============================================
    const parts = await Promise.all(
        template.parts.map(p =>
            prisma.part.create({
                data: {
                    name: p.name,
                    partNumber: p.partNumber,
                    description: p.description,
                    criticality: p.criticality,
                    maintenanceIntervalDays: p.maintenanceIntervalDays,
                    warningDaysBefore: p.warningDaysBefore,
                    systemId: systems[p.systemIndex].id,
                    companyId,
                    lastMaintenanceDate: daysFromNow(p.lastMaintenanceDateOffset),
                    nextMaintenanceDate: daysFromNow(p.nextMaintenanceDateOffset),
                },
            })
        )
    );

    // ============================================
    // SUPPLIER & INVENTORY
    // ============================================
    const supplier = await prisma.supplier.create({
        data: {
            name: template.supplier.name,
            contactInfo: template.supplier.contactInfo,
            email: template.supplier.email,
            phone: template.supplier.phone,
            address: template.supplier.address,
            companyId,
        },
    });

    const inventoryActor = await prisma.user.findFirst({
        where: {
            id: userId,
            companyId,
            deletedAt: null,
            isActive: true,
            status: 'APPROVED',
            role: { in: ['ADMIN', 'SUPER_ADMIN'] },
        },
        select: { id: true, name: true, role: true },
    });
    if (!inventoryActor) {
        throw new Error('Demo inventory seed requires an active approved administrator');
    }

    const inventoryItems = [];
    for (const item of template.inventoryItems) {
        const facility = facilities[item.facilityIndex];
        if (!facility) throw new Error(`Demo inventory facilityIndex is invalid: ${item.facilityIndex}`);
        inventoryItems.push(await seedInventoryItemWithOpeningBalance(prisma, {
            companyId,
            facilityId: facility.id,
            actorId: inventoryActor.id,
            actorName: inventoryActor.name,
            name: item.name,
            partNumber: item.partNumber,
            description: item.description,
            unit: item.unit,
            openingStock: item.openingStock,
            minimumStock: item.minimumStock,
            location: item.location,
            supplierId: item.useSupplier ? supplier.id : null,
        }));
    }

    // ============================================
    // MAINTENANCE RECORDS
    // ============================================
    await Promise.all(
        template.maintenanceRecords.map(m =>
            prisma.maintenanceRecord.create({
                data: {
                    performedDate: daysFromNow(m.performedDateOffset),
                    workDescription: m.workDescription,
                    notes: m.notes,
                    maintenanceTypeId: m.useCorrectiveType ? correctiveType.id : periodicType.id,
                    partId: parts[m.partIndex].id,
                    performedById: userId,
                    companyId,
                    status: m.status,
                },
            })
        )
    );

    // ============================================
    // WORK ORDERS
    // ============================================
    const currentYear = new Date().getFullYear();

    await Promise.all(
        template.workOrders.map(wo =>
            prisma.workOrder.create({
                data: {
                    workOrderNumber: `WO-${currentYear}-${wo.workOrderNumberSuffix}`,
                    type: wo.type,
                    priority: wo.priority,
                    status: wo.status,
                    title: wo.title,
                    description: wo.description,
                    scheduledDate: daysFromNow(wo.scheduledDateOffset),
                    dueDate: daysFromNow(wo.dueDateOffset),
                    estimatedHours: wo.estimatedHours,
                    facilityId: facilities[wo.facilityIndex].id,
                    systemId: systems[wo.systemIndex].id,
                    partId: parts[wo.partIndex].id,
                    ...(wo.assignToUser ? { assignedToId: userId } : {}),
                    createdById: userId,
                    companyId,
                    ...(wo.checklist ? {
                        checklist: {
                            create: wo.checklist.map(c => ({
                                description: c.description,
                                sortOrder: c.sortOrder,
                                companyId,
                                ...(c.isCompleted ? { isCompleted: true, completedById: userId, completedAt: new Date() } : {}),
                            })),
                        },
                    } : {}),
                },
            })
        )
    );

    // ============================================
    // NOTIFICATIONS
    // ============================================
    await Promise.all(
        template.notifications.map(n =>
            prisma.notification.create({
                data: {
                    title: n.title,
                    message: n.message,
                    type: n.type,
                    userId,
                    companyId,
                },
            })
        )
    );

    // ============================================
    // CERTIFICATES (optional per template)
    // ============================================
    if (template.certificates) {
        await Promise.all(
            template.certificates.map(c =>
                prisma.certificate.create({
                    data: {
                        name: c.name,
                        category: c.category,
                        issuedBy: c.issuedBy,
                        issuedDate: daysFromNow(c.issuedDateOffset),
                        expiryDate: daysFromNow(c.expiryDateOffset),
                        facilityId: facilities[c.facilityIndex].id,
                        companyId,
                    },
                })
            )
        );
    }

    logger.info('Demo data seeded successfully', { companyId, sector });
    return {
        facilities: facilities.length,
        systems: systems.length,
        parts: parts.length,
        workOrders: template.workOrders.length,
        inventoryItems: inventoryItems.length,
        maintenanceRecords: template.maintenanceRecords.length,
        notifications: template.notifications.length,
        sector,
    };
}

const DEMO_CLEAR_MAX_ATTEMPTS = 3;

export interface DemoClearContext {
    actorId: string;
    actorAuthorizationVersion?: string;
    ipAddress?: string | null;
    requestId?: string | null;
    allowNonTrialTenant?: boolean;
}

interface DemoClearCandidateUser {
    id: string;
    rankId: string | null;
    updatedAt: Date;
    facilityAssignments: { id: string }[];
    partAssignments: { id: string }[];
}

interface DemoClearCandidates {
    users: DemoClearCandidateUser[];
    affectedUserIds: string[];
    rankIds: string[];
    facilityIds: string[];
    partIds: string[];
    systemIds: string[];
}

function sortedUniqueIds(ids: string[]): string[] {
    return [...new Set(ids)].sort();
}

function sameIds(left: string[], right: string[]): boolean {
    return left.length === right.length && left.every((id, index) => id === right[index]);
}

function sameCandidateUsers(
    left: DemoClearCandidateUser[],
    right: DemoClearCandidateUser[],
): boolean {
    if (left.length !== right.length) return false;
    return left.every((user, index) => {
        const candidate = right[index];
        return user.id === candidate.id
            && user.rankId === candidate.rankId
            && user.updatedAt.getTime() === candidate.updatedAt.getTime()
            && sameIds(
                sortedUniqueIds(user.facilityAssignments.map(({ id }) => id)),
                sortedUniqueIds(candidate.facilityAssignments.map(({ id }) => id)),
            )
            && sameIds(
                sortedUniqueIds(user.partAssignments.map(({ id }) => id)),
                sortedUniqueIds(candidate.partAssignments.map(({ id }) => id)),
            );
    });
}

async function collectDemoClearCandidates(
    db: any,
    companyId: string,
    actorId: string,
): Promise<DemoClearCandidates> {
    const users: DemoClearCandidateUser[] = await db.user.findMany({
        where: {
            companyId,
            OR: [
                { id: actorId },
                { facilityAssignments: { some: {} } },
                { partAssignments: { some: {} } },
            ],
        },
        select: {
            id: true,
            rankId: true,
            updatedAt: true,
            facilityAssignments: { select: { id: true }, orderBy: { id: 'asc' } },
            partAssignments: { select: { id: true }, orderBy: { id: 'asc' } },
        },
        orderBy: { id: 'asc' },
    });
    const facilities = await db.facility.findMany({
        where: { companyId },
        select: { id: true },
        orderBy: { id: 'asc' },
    });
    const parts = await db.part.findMany({
        where: { companyId },
        select: { id: true },
        orderBy: { id: 'asc' },
    });
    const systems = await db.system.findMany({
        where: { companyId },
        select: { id: true },
        orderBy: { id: 'asc' },
    });

    const affectedUserIds = users
        .filter((user) => user.facilityAssignments.length > 0 || user.partAssignments.length > 0)
        .map(({ id }) => id);
    return {
        users,
        affectedUserIds: sortedUniqueIds(affectedUserIds),
        rankIds: sortedUniqueIds(users.flatMap(({ rankId }) => rankId ? [rankId] : [])),
        facilityIds: facilities.map(({ id }: { id: string }) => id),
        partIds: parts.map(({ id }: { id: string }) => id),
        systemIds: systems.map(({ id }: { id: string }) => id),
    };
}

async function lockDemoClearCandidates(
    tx: any,
    companyId: string,
    candidates: DemoClearCandidates,
): Promise<void> {
    const userIds = candidates.users.map(({ id }) => id);
    if (userIds.length > 0) {
        await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "users"
            WHERE "companyId" = ${companyId}
              AND "id" IN (${Prisma.join(userIds)})
            ORDER BY "id" FOR UPDATE
        `);
    }
    if (candidates.rankIds.length > 0) {
        await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "ranks"
            WHERE "companyId" = ${companyId}
              AND "id" IN (${Prisma.join(candidates.rankIds)})
            ORDER BY "id" FOR UPDATE
        `);
    }
    if (candidates.facilityIds.length > 0) {
        await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "facilities"
            WHERE "companyId" = ${companyId}
              AND "id" IN (${Prisma.join(candidates.facilityIds)})
            ORDER BY "id" FOR UPDATE
        `);
    }
    if (candidates.partIds.length > 0) {
        await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "parts"
            WHERE "companyId" = ${companyId}
              AND "id" IN (${Prisma.join(candidates.partIds)})
            ORDER BY "id" FOR UPDATE
        `);
    }
    if (candidates.systemIds.length > 0) {
        await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "systems"
            WHERE "companyId" = ${companyId}
              AND "id" IN (${Prisma.join(candidates.systemIds)})
            ORDER BY "id" FOR UPDATE
        `);
    }
    await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "companies"
        WHERE "id" = ${companyId}
        FOR UPDATE
    `);
}

function sameDemoClearCandidates(
    left: DemoClearCandidates,
    right: DemoClearCandidates,
): boolean {
    return sameCandidateUsers(left.users, right.users)
        && sameIds(left.affectedUserIds, right.affectedUserIds)
        && sameIds(left.rankIds, right.rankIds)
        && sameIds(left.facilityIds, right.facilityIds)
        && sameIds(left.partIds, right.partIds)
        && sameIds(left.systemIds, right.systemIds);
}

function demoClearCandidatesChanged(): HttpError {
    return Object.assign(
        new HttpError(
            409,
            'DEMO_CLEAR_CONCURRENT_CHANGE',
            'Demo data changed while the clear was starting; retry the request',
        ),
        { retryDemoClear: true },
    );
}

function isRetryableDemoClear(error: unknown): boolean {
    return (error as { retryDemoClear?: boolean })?.retryDemoClear === true;
}

/**
 * Clears demo/generated tenant data while preserving the company, personnel,
 * defaults, and the complete security audit history.
 */
export async function clearDemoData(
    companyId: string,
    context: DemoClearContext,
): Promise<{ affectedUserIds: string[] }> {
    const db = getTenantPrisma(companyId);

    for (let attempt = 1; attempt <= DEMO_CLEAR_MAX_ATTEMPTS; attempt += 1) {
        const candidates = await collectDemoClearCandidates(db, companyId, context.actorId);
        try {
            const affectedUserIds = await runUsersAuthorizationMutation(
                db,
                companyId,
                async (tx, beginBarriers) => {
                    await lockDemoClearCandidates(tx, companyId, candidates);
                    const stableCandidates = await collectDemoClearCandidates(
                        tx,
                        companyId,
                        context.actorId,
                    );
                    if (!sameDemoClearCandidates(candidates, stableCandidates)) {
                        throw demoClearCandidatesChanged();
                    }

                    const actor = await tx.user.findFirst({
                        where: { id: context.actorId, _includeDeleted: true },
                        select: { ...USER_AUTHORIZATION_STATE_SELECT, name: true },
                    });
                    const company = await tx.company.findFirst({
                        where: { id: companyId },
                        select: COMPANY_AUTHENTICATION_STATE_SELECT,
                    });
                    if (
                        !actor
                        || actor.companyId !== companyId
                        || actor.deletedAt !== null
                        || !actor.isActive
                        || actor.status !== UserStatus.APPROVED
                        || !actor.emailVerified
                        || ![UserRole.ADMIN, UserRole.SUPER_ADMIN].includes(actor.role)
                    ) {
                        throw new HttpError(
                            403,
                            'DEMO_CLEAR_ACTOR_FORBIDDEN',
                            'An active approved administrator is required to clear demo data',
                        );
                    }
                    if (!context.actorAuthorizationVersion) {
                        throw new HttpError(
                            403,
                            'DEMO_CLEAR_ACTOR_VERSION_REQUIRED',
                            'A current administrator authorization version is required',
                        );
                    }
                    if (buildUserAuthorizationVersion(actor) !== context.actorAuthorizationVersion) {
                        throw new HttpError(
                            409,
                            'DEMO_CLEAR_ACTOR_AUTHORIZATION_STALE',
                            'Administrator authorization changed; authenticate again before clearing demo data',
                        );
                    }
                    if (
                        !company
                        || !isCompanyAuthenticationEligible(company)
                        || (company.status !== 'trial' && !context.allowNonTrialTenant)
                    ) {
                        throw new HttpError(
                            403,
                            'DEMO_CLEAR_TENANT_FORBIDDEN',
                            'Demo clear is only allowed on an eligible trial tenant',
                        );
                    }

                    if (stableCandidates.affectedUserIds.length > 0) {
                        await beginBarriers(stableCandidates.affectedUserIds);
                    }

                    // Delete in dependency order. Assignment deletion, user
                    // revision bumps, and the durable audit record commit together.
                    await tx.stockMovement.deleteMany({ where: { companyId } });
                    await tx.inventoryCommand.deleteMany({ where: { companyId } });
                    await tx.notification.deleteMany({ where: { companyId } });
                    await tx.workOrderChecklist.deleteMany({ where: { companyId } });
                    await tx.workOrder.deleteMany({ where: { companyId } });
                    await tx.maintenanceRecord.deleteMany({ where: { companyId } });
                    await tx.runningHoursLog.deleteMany({ where: { companyId } });
                    await tx.billOfMaterial.deleteMany({ where: { companyId } });
                    await tx.partAssignment.deleteMany({ where: { companyId } });
                    await tx.facilityAssignment.deleteMany({ where: { companyId } });
                    await tx.certificate.deleteMany({ where: { companyId } });
                    await tx.survey.deleteMany({ where: { companyId } });
                    await tx.photo.deleteMany({ where: { companyId } });
                    await tx.document.deleteMany({ where: { companyId } });
                    await tx.inventoryItem.deleteMany({ where: { companyId } });
                    await tx.supplier.deleteMany({ where: { companyId } });
                    await tx.part.deleteMany({ where: { companyId } });
                    await tx.system.deleteMany({ where: { companyId } });
                    await tx.facility.deleteMany({ where: { companyId } });

                    const affectedUserIdSet = new Set(stableCandidates.affectedUserIds);
                    const affectedUsers = stableCandidates.users.filter(({ id }) => (
                        affectedUserIdSet.has(id)
                    ));
                    for (const user of affectedUsers) {
                        const touched = await tx.user.updateMany({
                            where: { id: user.id, updatedAt: user.updatedAt },
                            data: { updatedAt: nextAuthorizationUpdatedAt(user.updatedAt) },
                        });
                        if (touched.count !== 1) {
                            throw new HttpError(
                                409,
                                'DEMO_CLEAR_AUTHORIZATION_CHANGED',
                                'Personnel authorization changed during demo clear',
                            );
                        }
                    }
                    const revokedAt = new Date();
                    if (stableCandidates.affectedUserIds.length > 0) {
                        await tx.refreshToken.updateMany({
                            where: {
                                companyId,
                                userId: { in: stableCandidates.affectedUserIds },
                                revokedAt: null,
                            },
                            data: { revokedAt },
                        });
                        await tx.deviceSession.updateMany({
                            where: {
                                companyId,
                                userId: { in: stableCandidates.affectedUserIds },
                                isActive: true,
                            },
                            data: { isActive: false },
                        });
                    }

                    // This must remain the final write in the transaction. Never
                    // delete tenant-wide activity history during a demo clear.
                    await tx.activityLog.create({
                        data: {
                            action: LogAction.DELETE,
                            entityType: 'CompanyDemoData',
                            entityId: companyId,
                            description: 'Demo tenant data cleared',
                            metadata: {
                                affectedUserCount: stableCandidates.affectedUserIds.length,
                                facilityCount: stableCandidates.facilityIds.length,
                                partCount: stableCandidates.partIds.length,
                                systemCount: stableCandidates.systemIds.length,
                                overrideUsed: company.status !== 'trial'
                                    && context.allowNonTrialTenant === true,
                            },
                            userId: actor.id,
                            userNameSnapshot: actor.name,
                            companyId,
                            ipAddress: context.ipAddress ?? null,
                            requestId: context.requestId ?? null,
                            eventCode: 'DEMO_DATA_CLEARED',
                            category: 'AUTHORIZATION',
                            outcome: 'committed',
                        },
                    });

                    return {
                        changedUserIds: stableCandidates.affectedUserIds,
                        value: stableCandidates.affectedUserIds,
                    };
                },
                { transactionOptions: { timeout: 30_000 } },
            );

            logger.info('Demo data cleared', {
                companyId,
                affectedUserCount: affectedUserIds.length,
            });
            return { affectedUserIds };
        } catch (error) {
            if (isRetryableDemoClear(error) && attempt < DEMO_CLEAR_MAX_ATTEMPTS) continue;
            throw error;
        }
    }

    throw demoClearCandidatesChanged();
}
