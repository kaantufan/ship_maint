import {
    InventoryDisposition,
    MaterialRequestStatus,
    NotificationType,
    Prisma,
    PurchaseOrderStatus,
    PrismaClient,
    Sector,
    UserRole,
    UserStatus,
} from '@prisma/client';
import bcrypt from 'bcryptjs';

/**
 * Creates the opt-in CP4-F browser rehearsal data set.
 *
 * This script is intentionally much harder to run than a normal seed:
 * it accepts only a loopback PostgreSQL URL on the dedicated CP4 port and
 * requires an explicit confirmation token plus a run nonce.  The company is
 * marked with an ownership marker before any cleanup is attempted, so a
 * typo in DATABASE_URL cannot delete an unrelated tenant.
 */

const prisma = new PrismaClient();
const COMPANY_ID = 'codex-cp4-hostile';
const CONFIRMATION = 'NERYTH_DISPOSABLE_CP4';
const RUN_NONCE = process.env.CP4_FIXTURE_RUN_NONCE ?? '';
const PREVIOUS_RUN_NONCE = process.env.CP4_FIXTURE_PREVIOUS_NONCE ?? '';
const PASSWORD = process.env.CP4_FIXTURE_PASSWORD ?? 'CP4-Local-Only!2026';
const DATABASE_URL = process.env.DATABASE_URL ?? '';

type FixtureOutput = {
    companyId: string;
    users: Record<'admin' | 'manager' | 'technician' | 'requester', { email: string; password: string; id: string }>;
    facilities: { disabled: string; enabled: string };
    materialRequestId: string;
    purchaseOrderId: string;
    purchaseOrderItemId: string;
    inventoryItemIds: { disabled: string; enabled: string };
    env: Record<string, string>;
};

function assertSafeDatabaseUrl(): void {
    if (process.env.NODE_ENV !== 'development') {
        throw new Error('CP4 hostile fixtures require NODE_ENV=development.');
    }
    if (process.env.CP4_FIXTURE_CONFIRM !== CONFIRMATION) {
        throw new Error(`Set CP4_FIXTURE_CONFIRM=${CONFIRMATION} explicitly.`);
    }
    if (RUN_NONCE.length < 24 || !/^[A-Za-z0-9_-]+$/.test(RUN_NONCE)) {
        throw new Error('CP4_FIXTURE_RUN_NONCE must contain at least 24 letters, numbers, _ or -.');
    }
    if (PREVIOUS_RUN_NONCE && (PREVIOUS_RUN_NONCE.length < 24 || !/^[A-Za-z0-9_-]+$/.test(PREVIOUS_RUN_NONCE))) {
        throw new Error('CP4_FIXTURE_PREVIOUS_NONCE must contain at least 24 letters, numbers, _ or -.');
    }
    if (PREVIOUS_RUN_NONCE === RUN_NONCE) {
        throw new Error('CP4_FIXTURE_PREVIOUS_NONCE must differ from CP4_FIXTURE_RUN_NONCE.');
    }
    if (PASSWORD.length < 16) {
        throw new Error('CP4_FIXTURE_PASSWORD must contain at least 16 characters.');
    }
    let parsed: URL;
    try {
        parsed = new URL(DATABASE_URL);
    } catch {
        throw new Error('DATABASE_URL must be a valid PostgreSQL URL.');
    }
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
        throw new Error('CP4 fixture refuses non-PostgreSQL URLs.');
    }
    if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.port !== '55440') {
        throw new Error('CP4 fixture accepts only localhost:55440 (the disposable CP4 PostgreSQL instance).');
    }
    if (parsed.pathname.replace(/^\//, '') !== 'neryth_cp4') {
        throw new Error('CP4 fixture accepts only the neryth_cp4 database.');
    }
}

function ownedFixtureFeatures(): Record<string, unknown> {
    return { disposableCp4Fixture: true, runNonce: RUN_NONCE };
}

async function removePreviousOwnedFixture(): Promise<void> {
    const existing = await prisma.company.findUnique({
        where: { id: COMPANY_ID },
        select: { features: true },
    });
    if (!existing) return;
    const features = existing.features as Record<string, unknown>;
    if (features.disposableCp4Fixture !== true) {
        throw new Error(`Refusing to delete ${COMPANY_ID}: ownership marker is missing.`);
    }
    const expectedNonce = PREVIOUS_RUN_NONCE || RUN_NONCE;
    if (features.runNonce !== expectedNonce) {
        throw new Error(`Refusing to delete ${COMPANY_ID}: CP4 fixture nonce does not match the supplied ${PREVIOUS_RUN_NONCE ? 'previous ' : ''}nonce.`);
    }
    // Several CP4 tables intentionally use RESTRICT FKs so production tenant
    // deletion cannot erase procurement history accidentally.  The fixture
    // owns only the rows below, therefore cleanup is explicit and ordered.
    await prisma.notification.deleteMany({ where: { companyId: COMPANY_ID } });
    await prisma.purchaseReceiptLine.deleteMany({ where: { companyId: COMPANY_ID } });
    await prisma.purchaseReceipt.deleteMany({ where: { companyId: COMPANY_ID } });
    await prisma.stockMovement.deleteMany({ where: { companyId: COMPANY_ID } });
    await prisma.inventoryCommand.deleteMany({ where: { companyId: COMPANY_ID } });
    await prisma.procurementCommand.deleteMany({ where: { companyId: COMPANY_ID } });
    await prisma.procurementAudit.deleteMany({ where: { companyId: COMPANY_ID } });
    await prisma.purchaseOrderItem.deleteMany({ where: { companyId: COMPANY_ID } });
    await prisma.purchaseOrder.deleteMany({ where: { companyId: COMPANY_ID } });
    await prisma.materialRequestItem.deleteMany({ where: { companyId: COMPANY_ID } });
    await prisma.materialRequest.deleteMany({ where: { companyId: COMPANY_ID } });
    await prisma.sLAConfig.deleteMany({ where: { companyId: COMPANY_ID } });
    await prisma.facilityAssignment.deleteMany({ where: { companyId: COMPANY_ID } });
    await prisma.inventoryItem.deleteMany({ where: { companyId: COMPANY_ID } });
    await prisma.user.deleteMany({ where: { companyId: COMPANY_ID } });
    await prisma.facility.deleteMany({ where: { companyId: COMPANY_ID } });
    await prisma.facilityType.deleteMany({ where: { companyId: COMPANY_ID } });
    await prisma.company.delete({ where: { id: COMPANY_ID } });
}

async function createFixture(): Promise<FixtureOutput> {
    const now = new Date();
    const passwordHash = await bcrypt.hash(PASSWORD, 12);
    const company = await prisma.company.create({
        data: {
            id: COMPANY_ID,
            name: 'Codex CP4 Hostile Browser Fixture',
            subdomain: COMPANY_ID,
            status: 'trial',
            plan: 'enterprise',
            maxUsers: 20,
            maxFacilities: 4,
            features: ownedFixtureFeatures(),
        },
    });

    const facilityType = await prisma.facilityType.create({
        data: {
            name: 'CP4 Fixture Site',
            description: 'Disposable local browser rehearsal site',
            companyId: company.id,
        },
    });
    const disabledFacility = await prisma.facility.create({
        data: {
            name: 'CP4 Disabled SLA Site',
            identifier: 'CP4-DISABLED',
            sector: Sector.DEFAULT,
            slaEnabled: false,
            companyId: company.id,
            facilityTypeId: facilityType.id,
        },
    });
    const enabledFacility = await prisma.facility.create({
        data: {
            name: 'CP4 Enabled SLA Site',
            identifier: 'CP4-ENABLED',
            sector: Sector.DEFAULT,
            slaEnabled: true,
            companyId: company.id,
            facilityTypeId: facilityType.id,
        },
    });

    const userSpecs = [
        { key: 'admin' as const, email: 'cp4.admin@codex.test', username: 'cp4_admin', name: 'CP4 Fixture Admin', role: UserRole.ADMIN },
        { key: 'manager' as const, email: 'cp4.manager@codex.test', username: 'cp4_manager', name: 'CP4 Fixture Manager', role: UserRole.MANAGER },
        { key: 'technician' as const, email: 'cp4.technician@codex.test', username: 'cp4_technician', name: 'CP4 Fixture Technician', role: UserRole.TECHNICIAN },
        { key: 'requester' as const, email: 'cp4.requester@codex.test', username: 'cp4_requester', name: 'CP4 Fixture Requester', role: UserRole.REQUESTER },
    ];
    const users = {} as FixtureOutput['users'];
    for (const spec of userSpecs) {
        const user = await prisma.user.create({
            data: {
                email: spec.email,
                username: spec.username,
                passwordHash,
                name: spec.name,
                role: spec.role,
                status: UserStatus.APPROVED,
                isActive: true,
                emailVerified: true,
                onboardingCompleted: true,
                companyId: company.id,
            },
        });
        users[spec.key] = { email: spec.email, password: PASSWORD, id: user.id };
    }

    const manager = users.manager;
    const technician = users.technician;
    const requester = users.requester;
    await prisma.facilityAssignment.createMany({
        data: [
            { userId: manager.id, facilityId: disabledFacility.id, companyId: company.id },
            { userId: manager.id, facilityId: enabledFacility.id, companyId: company.id },
            { userId: technician.id, facilityId: disabledFacility.id, companyId: company.id },
            { userId: requester.id, facilityId: disabledFacility.id, companyId: company.id },
            { userId: requester.id, facilityId: enabledFacility.id, companyId: company.id },
        ],
    });

    const disabledInventory = await prisma.inventoryItem.create({
        data: {
            name: 'CP4 Disposable Spark Plug',
            partNumber: 'CP4-SPARK-01',
            unit: 'pcs',
            currentStock: new Prisma.Decimal('12.000'),
            minimumStock: new Prisma.Decimal('2.000'),
            facilityId: disabledFacility.id,
            companyId: company.id,
        },
    });
    const enabledInventory = await prisma.inventoryItem.create({
        data: {
            name: 'CP4 Enabled Air Filter',
            partNumber: 'CP4-FILTER-01',
            unit: 'pcs',
            currentStock: new Prisma.Decimal('8.000'),
            minimumStock: new Prisma.Decimal('1.000'),
            facilityId: enabledFacility.id,
            companyId: company.id,
        },
    });

    const materialRequest = await prisma.materialRequest.create({
        data: {
            companyId: company.id,
            facilityId: disabledFacility.id,
            requestedById: requester.id,
            status: MaterialRequestStatus.PENDING_APPROVAL,
            reason: 'CP4 hostile-browser pending approval fixture',
            submittedAt: now,
            version: 2,
            items: {
                create: {
                    inventoryItemId: disabledInventory.id,
                    quantity: new Prisma.Decimal('2.000'),
                    unitSnapshot: disabledInventory.unit,
                    itemNameSnapshot: disabledInventory.name,
                    partNumberSnapshot: disabledInventory.partNumber,
                },
            },
        },
    });
    await prisma.notification.create({
        data: {
            userId: manager.id,
            companyId: company.id,
            type: NotificationType.MATERIAL_REQUEST_SUBMITTED,
            title: 'Material request needs approval',
            message: 'CP4 Fixture Requester submitted a material request',
            metadata: { materialRequestId: materialRequest.id, facilityId: disabledFacility.id },
        },
    });

    const purchaseOrder = await prisma.purchaseOrder.create({
        data: {
            companyId: company.id,
            facilityId: disabledFacility.id,
            poNumber: 'CP4-PO-001',
            vendorName: 'CP4 Disposable Supplier',
            vendorEmail: 'supplier@codex.test',
            status: PurchaseOrderStatus.SENT,
            totalAmount: 15,
            currency: 'USD',
            notes: 'Fractional quantity receipt rehearsal',
            createdById: technician.id,
            createdByNameSnapshot: 'CP4 Fixture Technician',
            submittedById: technician.id,
            submittedByNameSnapshot: 'CP4 Fixture Technician',
            approvedById: manager.id,
            approvedByNameSnapshot: 'CP4 Fixture Manager',
            approvedAt: now,
        },
    });
    const purchaseOrderItem = await prisma.purchaseOrderItem.create({
        data: {
            purchaseOrderId: purchaseOrder.id,
            description: disabledInventory.name,
            quantity: null,
            unitPrice: 10,
            totalPrice: 15,
            receivedQty: null,
            companyId: company.id,
            facilityId: disabledFacility.id,
            quantityDecimal: new Prisma.Decimal('1.500'),
            unitPriceDecimal: new Prisma.Decimal('10.0000'),
            totalPriceDecimal: new Prisma.Decimal('15.0000'),
            receivedQuantityDecimal: new Prisma.Decimal('0.000'),
            inventoryItemId: disabledInventory.id,
            inventoryDisposition: InventoryDisposition.STOCK,
        },
    });

    await prisma.sLAConfig.create({
        data: {
            name: 'CP4 Enabled Facility SLA',
            responseTimeMin: 120,
            resolutionTimeMin: 1440,
            escalation1Pct: 75,
            escalation2Pct: 100,
            escalation3Pct: 150,
            facilityId: enabledFacility.id,
            companyId: company.id,
        },
    });

    return {
        companyId: company.id,
        users,
        facilities: { disabled: disabledFacility.id, enabled: enabledFacility.id },
        materialRequestId: materialRequest.id,
        purchaseOrderId: purchaseOrder.id,
        purchaseOrderItemId: purchaseOrderItem.id,
        inventoryItemIds: { disabled: disabledInventory.id, enabled: enabledInventory.id },
        env: {
            E2E_BASE_URL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
            E2E_ENABLE_CP4_HOSTILE: '1',
            E2E_ADMIN_EMAIL: users.admin.email,
            E2E_ADMIN_PASSWORD: PASSWORD,
            E2E_MANAGER_EMAIL: users.manager.email,
            E2E_MANAGER_PASSWORD: PASSWORD,
            E2E_TECH_EMAIL: users.technician.email,
            E2E_TECH_PASSWORD: PASSWORD,
            E2E_REQUESTER_EMAIL: users.requester.email,
            E2E_REQUESTER_PASSWORD: PASSWORD,
            E2E_CP4_EXPECT_PENDING_APPROVALS: '1',
            E2E_CP4_MATERIAL_CREATE: '1',
            E2E_CP4_REQUEST_ID: materialRequest.id,
            E2E_CP4_PURCHASE_ORDER_ID: purchaseOrder.id,
            E2E_CP4_PARTIAL_RECEIPT_QUANTITY: '0.5',
            E2E_CP4_DENIED_EMAIL: users.requester.email,
            E2E_CP4_DENIED_PASSWORD: PASSWORD,
            E2E_CP4_SECOND_FACILITY_ID: enabledFacility.id,
            E2E_CP4_SLA_DISABLED_ID: disabledFacility.id,
            E2E_CP4_SLA_ENABLED_ID: enabledFacility.id,
        },
    };
}

async function main(): Promise<void> {
    assertSafeDatabaseUrl();
    await prisma.$queryRaw`SELECT 1`;
    await removePreviousOwnedFixture();
    const output = await createFixture();
    console.log(JSON.stringify(output, null, 2));
    console.log('\n# eval this in a shell to run the opt-in browser rehearsal:');
    console.log(Object.entries(output.env).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(' '));
}

main()
    .catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
