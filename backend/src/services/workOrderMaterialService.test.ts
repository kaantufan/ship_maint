import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma, UserRole, WorkOrderStatus } from '@prisma/client';
import {
    consumeWorkOrderMaterials,
    getWorkOrderMaterials,
    returnWorkOrderMaterial,
} from './workOrderMaterialService';
import { parseQuantityDecimalString } from '../lib/decimalString';

const facilityId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const workOrderId = 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33';
const itemId = 'd0eebc99-9c0b-4ef8-bb6d-6bb9bd380a44';
const actor = { id: 'tech-1', companyId: 'company-1', name: 'Technician', role: UserRole.TECHNICIAN };
const decimal = (value: number | string) => new Prisma.Decimal(String(value));
const quantity = (value: number | string) => parseQuantityDecimalString(String(value));

function mockDb() {
    const item = {
        id: itemId, name: 'Spark plug', partNumber: 'SP-1', unit: 'adet',
        currentStock: decimal(10), minimumStock: decimal(2), version: 1, facilityId,
    };
    const db: any = {
        workOrder: {
            findFirst: vi.fn().mockResolvedValue({
                id: workOrderId, companyId: actor.companyId, facilityId,
                status: WorkOrderStatus.IN_PROGRESS, assignedToId: actor.id, title: 'Engine service',
            }),
        },
        facilityAssignment: { findFirst: vi.fn().mockResolvedValue({ id: 'assignment-1' }) },
        inventoryCommand: {
            findFirst: vi.fn().mockImplementation(({ where }: any) => where?.id === 'command-1'
                ? { id: 'command-1', companyId: actor.companyId, status: 'PENDING', workOrderFacilityId: facilityId }
                : null),
            create: vi.fn().mockResolvedValue({ id: 'command-1' }),
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        inventoryItem: {
            findFirst: vi.fn().mockResolvedValue(item),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        stockMovement: {
            create: vi.fn().mockResolvedValue({ id: 'movement-1' }),
            findMany: vi.fn().mockResolvedValue([]),
        },
        workOrderMaterialLine: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({ id: 'line-1', issuedQuantity: decimal(2), returnedQuantity: decimal(0), version: 1 }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        user: { findMany: vi.fn().mockResolvedValue([]) },
        notification: { createMany: vi.fn().mockResolvedValue({ count: 0 }) },
        $transaction: vi.fn().mockImplementation(async (fn: (tx: any) => unknown) => fn(db)),
    };
    return db;
}

describe('work-order material ledger', () => {
    let db: ReturnType<typeof mockDb>;

    beforeEach(() => { db = mockDb(); });

    it('consumes stock, creates a ledger line, and links movement to one persisted command', async () => {
        const result = await consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(2), expectedVersion: 1 }],
            idempotencyKey: 'consume-001',
            reason: 'Used during engine service',
        }, actor);

        expect(result).toEqual(expect.objectContaining({ kind: 'WORK_ORDER_CONSUME', replayed: false }));
        expect(db.inventoryCommand.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ kind: 'WORK_ORDER_CONSUME', workOrderId, companyId: actor.companyId }),
        }));
        expect(db.stockMovement.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                workOrderId,
                inventoryCommandId: 'command-1',
                source: 'WORK_ORDER_USE',
                type: 'OUT',
                quantity: decimal(2),
            }),
        }));
        expect((result as any).movements[0]).toEqual(expect.objectContaining({
            id: 'movement-1', type: 'OUT', quantity: '2',
            inventoryItemId: itemId, facilityId, workOrderId,
            inventoryCommandId: 'command-1', companyId: actor.companyId,
        }));
        expect(db.workOrderMaterialLine.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ workOrderId, inventoryItemId: itemId, issuedQuantity: decimal(2), returnedQuantity: decimal(0) }),
        }));
    });

    it('replays a completed same-actor command without touching stock again', async () => {
        const first = await consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(2), expectedVersion: 1 }],
            idempotencyKey: 'consume-002',
        }, actor);
        const payloadHash = db.inventoryCommand.create.mock.calls[0][0].data.payloadHash;
        db.inventoryCommand.findFirst.mockResolvedValue({
            id: 'command-1', actorId: actor.id, kind: 'WORK_ORDER_CONSUME', payloadHash,
            status: 'COMPLETED', result: first,
        });
        const replay = await consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(2), expectedVersion: 1 }],
            idempotencyKey: 'consume-002',
        }, actor);
        expect(replay.replayed).toBe(true);
        expect(db.$transaction).toHaveBeenCalledTimes(1);
        expect(db.stockMovement.create).toHaveBeenCalledTimes(1);
    });

    it('rejects technicians who are not assigned to the work order', async () => {
        db.workOrder.findFirst.mockResolvedValue({
            id: workOrderId, companyId: actor.companyId, facilityId,
            status: WorkOrderStatus.IN_PROGRESS, assignedToId: 'other-tech', title: 'Engine service',
        });
        await expect(consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(1), expectedVersion: 1 }], idempotencyKey: 'consume-003',
        }, actor)).rejects.toMatchObject({ status: 403, code: 'MATERIAL_MUTATION_FORBIDDEN' });
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('returns stock only up to the unreturned issued quantity with line CAS', async () => {
        db.workOrderMaterialLine.findFirst.mockResolvedValue({
            id: 'line-1', companyId: actor.companyId, workOrderId, inventoryItemId: itemId,
            issuedQuantity: decimal(2), returnedQuantity: decimal(0), version: 1,
        });
        const result = await returnWorkOrderMaterial(db, workOrderId, {
            inventoryItemId: itemId,
            quantity: quantity(1),
            lineExpectedVersion: 1,
            inventoryExpectedVersion: 1,
            idempotencyKey: 'return-001',
            reason: 'Unused spark plug returned',
        }, actor);
        expect(result).toEqual(expect.objectContaining({ kind: 'WORK_ORDER_RETURN', replayed: false }));
        expect((result as any).movement).toEqual(expect.objectContaining({
            id: 'movement-1', type: 'IN', quantity: '1',
            inventoryItemId: itemId, facilityId, workOrderId,
            inventoryCommandId: 'command-1', companyId: actor.companyId,
        }));
        expect(db.stockMovement.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                type: 'IN',
                source: 'WORK_ORDER_RETURN',
                workOrderId,
                inventoryCommandId: 'command-1',
                quantity: decimal(1),
            }),
        }));
        expect(db.workOrderMaterialLine.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: 'line-1', version: 1 }),
            data: expect.objectContaining({ returnedQuantity: { increment: decimal(1) } }),
        }));
    });

    it('does not allow a return larger than the outstanding issued quantity', async () => {
        db.workOrderMaterialLine.findFirst.mockResolvedValue({
            id: 'line-1', companyId: actor.companyId, workOrderId, inventoryItemId: itemId,
            issuedQuantity: decimal(2), returnedQuantity: decimal(2), version: 3,
        });
        await expect(returnWorkOrderMaterial(db, workOrderId, {
            inventoryItemId: itemId, quantity: quantity(1), lineExpectedVersion: 3,
            inventoryExpectedVersion: 1, idempotencyKey: 'return-002', reason: 'Return',
        }, actor)).rejects.toMatchObject({ status: 409, code: 'MATERIAL_RETURN_EXCEEDS_ISSUED' });
        expect(db.stockMovement.create).not.toHaveBeenCalled();
    });

    it('lists material lines and immutable movements within the work-order facility', async () => {
        db.workOrderMaterialLine.findMany = vi.fn().mockResolvedValue([]);
        const data = await getWorkOrderMaterials(db, workOrderId, actor);
        expect(data.workOrder).toEqual(expect.objectContaining({ id: workOrderId, facilityId }));
        expect(db.workOrderMaterialLine.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { workOrderId } }));
        expect(db.stockMovement.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { workOrderId } }));
    });

    it('fails closed when the work-order facility is inactive or deleted', async () => {
        db.workOrder.findFirst.mockResolvedValue(null);

        await expect(getWorkOrderMaterials(db, workOrderId, actor)).rejects.toMatchObject({
            status: 404,
            code: 'WORK_ORDER_NOT_FOUND',
        });
        expect(db.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                id: workOrderId,
                deletedAt: null,
                facility: { deletedAt: null, isActive: true },
            },
        }));
    });
});
