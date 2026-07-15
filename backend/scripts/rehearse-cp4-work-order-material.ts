import crypto from 'node:crypto';
import {
    InventoryCommandStatus,
    StockMovementType,
    UserRole,
    WorkOrderPriority,
    WorkOrderStatus,
    WorkOrderType,
} from '@prisma/client';
import { prisma } from '../src/config/database';
import { getTenantPrisma } from '../src/config/tenantPrisma';
import {
    consumeWorkOrderMaterials,
    returnWorkOrderMaterial,
} from '../src/services/workOrderMaterialService';

const COMPANY_ID = 'codex-cp4-hostile';
const CONFIRMATION = 'NERYTH_DISPOSABLE_CP4';
const DATABASE_URL = process.env.DATABASE_URL ?? '';
const RUN_NONCE = process.env.CP4_FIXTURE_RUN_NONCE ?? '';

function assertSafeDatabaseUrl(): void {
    if (process.env.NODE_ENV !== 'development') throw new Error('CP4 work-order rehearsal requires NODE_ENV=development.');
    if (process.env.CP4_FIXTURE_CONFIRM !== CONFIRMATION) throw new Error(`Set CP4_FIXTURE_CONFIRM=${CONFIRMATION} explicitly.`);
    if (RUN_NONCE.length < 24 || !/^[A-Za-z0-9_-]+$/.test(RUN_NONCE)) throw new Error('CP4_FIXTURE_RUN_NONCE must contain at least 24 letters, numbers, _ or -.');
    let parsed: URL;
    try { parsed = new URL(DATABASE_URL); } catch { throw new Error('DATABASE_URL must be a valid PostgreSQL URL.'); }
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)
        || !['127.0.0.1', 'localhost'].includes(parsed.hostname)
        || parsed.port !== '55440'
        || parsed.pathname.replace(/^\//, '') !== 'neryth_cp4') {
        throw new Error('CP4 work-order rehearsal accepts only localhost:55440/neryth_cp4.');
    }
}

async function main(): Promise<void> {
    assertSafeDatabaseUrl();
    const company = await prisma.company.findUnique({ where: { id: COMPANY_ID }, select: { id: true, features: true } });
    const features = (company?.features ?? {}) as Record<string, unknown>;
    if (!company || features.disposableCp4Fixture !== true || features.runNonce !== RUN_NONCE) {
        throw new Error('Refusing work-order rehearsal: owned disposable CP4 fixture is missing or nonce-mismatched.');
    }

    const db = getTenantPrisma(COMPANY_ID);
    const [technician, facility, inventory] = await Promise.all([
        db.user.findFirst({ where: { companyId: COMPANY_ID, email: 'cp4.technician@codex.test', role: UserRole.TECHNICIAN, isActive: true, deletedAt: null }, select: { id: true, companyId: true, name: true, role: true } }),
        db.facility.findFirst({ where: { companyId: COMPANY_ID, identifier: 'CP4-DISABLED', isActive: true, deletedAt: null }, select: { id: true } }),
        db.inventoryItem.findFirst({ where: { companyId: COMPANY_ID, partNumber: 'CP4-SPARK-01', deletedAt: null }, select: { id: true, facilityId: true, version: true, currentStock: true } }),
    ]);
    if (!technician || !facility || !inventory || inventory.facilityId !== facility.id) throw new Error('CP4 work-order fixture entities are incomplete or cross-scoped.');

    const suffix = crypto.randomUUID();
    const workOrder = await db.workOrder.create({
        data: {
            workOrderNumber: `CP4-WO-${suffix.slice(0, 12)}`,
            type: WorkOrderType.CORRECTIVE,
            priority: WorkOrderPriority.MEDIUM,
            status: WorkOrderStatus.OPEN,
            title: `CP4 work-order material rehearsal ${suffix}`,
            description: 'Disposable Decimal inventory integration rehearsal',
            facilityId: facility.id,
            facilityNameSnapshot: 'CP4 Disabled SLA Site',
            assignedToId: technician.id,
            assignedToNameSnapshot: technician.name,
            createdById: technician.id,
            createdByNameSnapshot: technician.name,
            companyId: COMPANY_ID,
        },
        select: { id: true, facilityId: true },
    });
    const actor = { id: technician.id, companyId: COMPANY_ID, name: technician.name, role: technician.role };
    const originalStock = inventory.currentStock.toString();
    const expectedAfterConsume = inventory.currentStock.minus(0.5).toString();
    const originalVersion = inventory.version;
    const consumeKey = `cp4-wo-consume-${suffix}`;
    const returnKey = `cp4-wo-return-${suffix}`;

    try {
        const consumed = await consumeWorkOrderMaterials(db, workOrder.id, {
            items: [{ inventoryItemId: inventory.id, quantity: '0.5', expectedVersion: originalVersion }],
            idempotencyKey: consumeKey,
            reason: 'CP4 Decimal stock consumption',
        }, actor);
        const consumedReplay = await consumeWorkOrderMaterials(db, workOrder.id, {
            items: [{ inventoryItemId: inventory.id, quantity: '0.5', expectedVersion: originalVersion }],
            idempotencyKey: consumeKey,
            reason: 'CP4 Decimal stock consumption',
        }, actor);
        if (!consumedReplay.replayed || consumedReplay.commandId !== consumed.commandId) throw new Error('Consume idempotency replay did not return the original command.');

        const line = await db.workOrderMaterialLine.findFirst({ where: { companyId: COMPANY_ID, workOrderId: workOrder.id, inventoryItemId: inventory.id }, select: { id: true, version: true, issuedQuantity: true, returnedQuantity: true } });
        const afterConsume = await db.inventoryItem.findFirst({ where: { companyId: COMPANY_ID, id: inventory.id }, select: { currentStock: true, version: true } });
        if (!line || !afterConsume || line.issuedQuantity.toString() !== '0.5' || afterConsume.currentStock.toString() !== expectedAfterConsume) throw new Error('Decimal consume did not persist the expected line or stock balance.');

        const returned = await returnWorkOrderMaterial(db, workOrder.id, {
            inventoryItemId: inventory.id,
            quantity: '0.5',
            lineExpectedVersion: line.version,
            inventoryExpectedVersion: afterConsume.version,
            idempotencyKey: returnKey,
            reason: 'CP4 Decimal stock return',
        }, actor);
        const returnedReplay = await returnWorkOrderMaterial(db, workOrder.id, {
            inventoryItemId: inventory.id,
            quantity: '0.5',
            lineExpectedVersion: line.version,
            inventoryExpectedVersion: afterConsume.version,
            idempotencyKey: returnKey,
            reason: 'CP4 Decimal stock return',
        }, actor);
        if (!returnedReplay.replayed || returnedReplay.commandId !== returned.commandId) throw new Error('Return idempotency replay did not return the original command.');

        const finalLine = await db.workOrderMaterialLine.findFirst({ where: { companyId: COMPANY_ID, id: line.id }, select: { issuedQuantity: true, returnedQuantity: true } });
        const finalInventory = await db.inventoryItem.findFirst({ where: { companyId: COMPANY_ID, id: inventory.id }, select: { currentStock: true, version: true } });
        const movements = await db.stockMovement.findMany({ where: { companyId: COMPANY_ID, workOrderId: workOrder.id }, select: { type: true, quantity: true, source: true } });
        const commands = await db.inventoryCommand.findMany({ where: { companyId: COMPANY_ID, workOrderId: workOrder.id }, select: { kind: true, status: true } });
        if (!finalLine || !finalInventory || finalLine.issuedQuantity.toString() !== '0.5' || finalLine.returnedQuantity.toString() !== '0.5' || finalInventory.currentStock.toString() !== originalStock || finalInventory.version !== originalVersion + 2) {
            throw new Error('Decimal return did not restore the original inventory balance/version.');
        }
        if (movements.length !== 2 || movements.some((movement) => movement.type !== StockMovementType.OUT && movement.type !== StockMovementType.IN) || movements.some((movement) => !['WORK_ORDER_USE', 'WORK_ORDER_RETURN'].includes(movement.source))) {
            throw new Error(`Unexpected work-order movement ledger: ${JSON.stringify(movements)}`);
        }
        if (commands.length !== 2 || commands.some((command) => command.status !== InventoryCommandStatus.COMPLETED)) throw new Error(`Unexpected inventory command state: ${JSON.stringify(commands)}`);

        console.log(JSON.stringify({
            fixture: COMPANY_ID,
            workOrderId: workOrder.id,
            consumeCommandId: consumed.commandId,
            returnCommandId: returned.commandId,
            originalStock,
            finalStock: finalInventory.currentStock.toString(),
            movements,
            commands,
            line: { issuedQuantity: finalLine.issuedQuantity.toString(), returnedQuantity: finalLine.returnedQuantity.toString() },
        }, null, 2));
    } finally {
        await db.stockMovement.deleteMany({ where: { companyId: COMPANY_ID, workOrderId: workOrder.id } });
        await db.inventoryCommand.deleteMany({ where: { companyId: COMPANY_ID, workOrderId: workOrder.id } });
        await db.workOrderMaterialLine.deleteMany({ where: { companyId: COMPANY_ID, workOrderId: workOrder.id } });
        await db.workOrder.deleteMany({ where: { companyId: COMPANY_ID, id: workOrder.id } });
    }
}

main()
    .catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    })
    .finally(async () => { await prisma.$disconnect(); });
