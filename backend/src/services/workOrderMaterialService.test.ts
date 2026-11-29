import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InventoryCommandKind, InventoryCommandStatus, Prisma, UserRole, WorkOrderStatus } from '@prisma/client';
import {
    applyBomToWorkOrder,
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
                status: WorkOrderStatus.IN_PROGRESS, assignedToId: actor.id, title: 'Engine service', partId: 'part-1',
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
        part: {
            findFirst: vi.fn().mockResolvedValue({ id: 'part-1', system: { facilityId } }),
        },
        billOfMaterial: {
            findMany: vi.fn().mockResolvedValue([{
                id: 'bom-1',
                quantity: decimal(2),
                inventoryItem: {
                    id: itemId,
                    companyId: actor.companyId,
                    facilityId,
                    deletedAt: null,
                    name: 'Spark plug',
                    partNumber: 'SP-1',
                    unit: 'adet',
                    version: 1,
                    facility: { id: facilityId, companyId: actor.companyId, deletedAt: null, isActive: true },
                },
            }]),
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

    it('converts an active same-facility BOM into one explicit consume command', async () => {
        const result = await applyBomToWorkOrder(db, workOrderId, {
            idempotencyKey: 'apply-bom-001',
        }, actor);

        expect(result).toEqual(expect.objectContaining({ kind: 'WORK_ORDER_CONSUME', replayed: false }));
        expect(db.part.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: 'part-1', companyId: actor.companyId }),
        }));
        expect(db.billOfMaterial.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                companyId: actor.companyId,
                partId: 'part-1',
            }),
        }));
        expect(db.inventoryCommand.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                idempotencyKey: 'apply-bom-001',
                kind: 'WORK_ORDER_CONSUME',
                workOrderId,
                workOrderFacilityId: facilityId,
            }),
        }));
        expect(db.stockMovement.create).toHaveBeenCalledTimes(1);
        expect(db.stockMovement.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ quantity: decimal(2), source: 'WORK_ORDER_USE' }),
        }));
    });

    it('replays an Apply BOM command with the same key without another movement', async () => {
        const first = await applyBomToWorkOrder(db, workOrderId, {
            idempotencyKey: 'apply-bom-002',
        }, actor);
        const payloadHash = db.inventoryCommand.create.mock.calls[0][0].data.payloadHash;
        db.inventoryCommand.findFirst.mockImplementation(({ where }: any) => {
            if (where?.id === 'command-1') {
                return { id: 'command-1', companyId: actor.companyId, status: 'PENDING', workOrderFacilityId: facilityId };
            }
            if (where?.idempotencyKey === 'apply-bom-002') {
                return {
                    id: 'command-1', actorId: actor.id, kind: 'WORK_ORDER_CONSUME', payloadHash,
                    status: 'COMPLETED', result: first, workOrderId, workOrderFacilityId: facilityId,
                };
            }
            return null;
        });
        db.part.findFirst.mockResolvedValue(null);

        const replay = await applyBomToWorkOrder(db, workOrderId, {
            idempotencyKey: 'apply-bom-002',
        }, actor);

        expect(replay.replayed).toBe(true);
        expect(db.$transaction).toHaveBeenCalledTimes(2);
        expect(db.stockMovement.create).toHaveBeenCalledTimes(1);
        expect(db.billOfMaterial.findMany).toHaveBeenCalledTimes(1);
    });

    it('rejects an Apply BOM key that was already used by manual consumption', async () => {
        db.inventoryCommand.findFirst.mockImplementation(({ where }: any) => where?.idempotencyKey === 'shared-key-001'
            ? {
                id: 'manual-command', actorId: actor.id, kind: 'WORK_ORDER_CONSUME',
                status: 'COMPLETED', result: { kind: 'WORK_ORDER_CONSUME', commandId: 'manual-command' },
                workOrderId, workOrderFacilityId: facilityId,
            }
            : null);

        await expect(applyBomToWorkOrder(db, workOrderId, {
            idempotencyKey: 'shared-key-001',
        }, actor)).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
        expect(db.part.findFirst).not.toHaveBeenCalled();
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('rejects a second Apply BOM key for the same work order without another movement', async () => {
        db.inventoryCommand.findFirst.mockImplementation(({ where }: any) => where?.result
            ? { id: 'bom-command-1' }
            : null);

        await expect(applyBomToWorkOrder(db, workOrderId, {
            idempotencyKey: 'apply-bom-new-key',
        }, actor)).rejects.toMatchObject({ status: 409, code: 'BOM_ALREADY_APPLIED' });
        expect(db.$transaction).not.toHaveBeenCalled();
        expect(db.billOfMaterial.findMany).not.toHaveBeenCalled();
    });

    it('rejects when the work-order part changes between BOM resolution and consumption', async () => {
        db.workOrder.findFirst
            .mockResolvedValueOnce({
                id: workOrderId, companyId: actor.companyId, facilityId,
                status: WorkOrderStatus.IN_PROGRESS, assignedToId: actor.id, title: 'Engine service', partId: 'part-1',
            })
            .mockResolvedValueOnce({
                id: workOrderId, companyId: actor.companyId, facilityId,
                status: WorkOrderStatus.IN_PROGRESS, assignedToId: actor.id, title: 'Engine service', partId: 'part-2',
            });

        await expect(applyBomToWorkOrder(db, workOrderId, {
            idempotencyKey: 'apply-bom-race-1',
        }, actor)).rejects.toMatchObject({ status: 409, code: 'WORK_ORDER_PART_CONFLICT' });
        expect(db.$transaction).not.toHaveBeenCalled();
        expect(db.stockMovement.create).not.toHaveBeenCalled();
    });

    it('rechecks the one-time BOM guard after the work-order lock', async () => {
        let bomGuardChecks = 0;
        const existingBomCommand = { id: 'previous-bom-command' };
        db.inventoryCommand.findFirst.mockImplementation(({ where }: any) => {
            if (where?.result?.path?.[0] === 'commandSource') {
                bomGuardChecks += 1;
                return existingBomCommand;
            }
            return null;
        });

        await expect(consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(2), expectedVersion: 1 }],
            idempotencyKey: 'apply-bom-race-001',
            reason: 'Planned BOM consumption',
        }, actor, { commandSource: 'BOM_APPLY', expectedPartId: 'part-1' })).rejects.toMatchObject({ code: 'BOM_ALREADY_APPLIED' });
        expect(bomGuardChecks).toBe(1);
        expect(db.inventoryCommand.create).not.toHaveBeenCalled();
    });

    it('fails closed when a BOM item belongs to another facility', async () => {
        db.billOfMaterial.findMany.mockResolvedValue([{
            id: 'bom-foreign',
            quantity: decimal(1),
            inventoryItem: {
                id: itemId,
                companyId: actor.companyId,
                facilityId: 'foreign-facility',
                deletedAt: null,
                name: 'Foreign item',
                partNumber: 'F-1',
                unit: 'adet',
                version: 1,
                facility: { id: 'foreign-facility', companyId: actor.companyId, deletedAt: null, isActive: true },
            },
        }]);

        await expect(applyBomToWorkOrder(db, workOrderId, {
            idempotencyKey: 'apply-bom-003',
        }, actor)).rejects.toMatchObject({ status: 409, code: 'BOM_SCOPE_CONFLICT' });
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('replays a completed same-actor command without touching stock again', async () => {
        const first = await consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(2), expectedVersion: 1 }],
            idempotencyKey: 'consume-002',
        }, actor);
        const payloadHash = db.inventoryCommand.create.mock.calls[0][0].data.payloadHash;
        db.inventoryCommand.findFirst.mockResolvedValue({
            id: 'command-1', actorId: actor.id, kind: 'WORK_ORDER_CONSUME', payloadHash,
            status: 'COMPLETED', result: first, workOrderId, workOrderFacilityId: facilityId,
        });
        const replay = await consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(2), expectedVersion: 1 }],
            idempotencyKey: 'consume-002',
        }, actor);
        expect(replay.replayed).toBe(true);
        expect(db.$transaction).toHaveBeenCalledTimes(3);
        expect(db.stockMovement.create).toHaveBeenCalledTimes(1);
    });

    it('rechecks the live facility before replaying a P2002 winner', async () => {
        const seed = await consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(1), expectedVersion: 1 }],
            idempotencyKey: 'p2002-seed',
        }, actor);
        const payloadHash = db.inventoryCommand.create.mock.calls[0][0].data.payloadHash;
        let workOrderReads = 0;
        db.workOrder.findFirst.mockImplementation(async () => {
            workOrderReads += 1;
            return {
                id: workOrderId,
                companyId: actor.companyId,
                facilityId: workOrderReads === 1 ? facilityId : 'facility-2',
                status: WorkOrderStatus.IN_PROGRESS,
                assignedToId: actor.id,
                title: 'Engine service',
                partId: 'part-1',
            };
        });
        let keyLookups = 0;
        db.inventoryCommand.findFirst.mockImplementation(({ where }: any) => {
            if (where?.idempotencyKey !== 'p2002-live-facility') return null;
            keyLookups += 1;
            if (keyLookups === 1) return null;
            return {
                id: 'command-winner',
                actorId: actor.id,
                kind: InventoryCommandKind.WORK_ORDER_CONSUME,
                payloadHash,
                status: InventoryCommandStatus.COMPLETED,
                result: { ...seed, commandId: 'command-winner' },
                workOrderId,
                workOrderFacilityId: 'facility-2',
            };
        });
        db.$transaction
            .mockImplementationOnce(async (fn: (tx: any) => unknown) => fn(db))
            .mockRejectedValueOnce({ code: 'P2002' })
            .mockImplementationOnce(async (fn: (tx: any) => unknown) => fn(db));

        const result = await consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(1), expectedVersion: 1 }],
            idempotencyKey: 'p2002-live-facility',
        }, actor);

        expect(result).toEqual(expect.objectContaining({ replayed: true, commandId: 'command-winner' }));
        expect(workOrderReads).toBe(3);
        expect(keyLookups).toBe(2);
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
        db.workOrderMaterialLine.findMany = vi.fn().mockResolvedValue([{
            id: 'line-1', issuedQuantity: decimal(2), returnedQuantity: decimal(0),
            inventoryItem: { id: itemId, name: 'Spark plug', unit: 'adet', currentStock: decimal(8) },
        }]);
        db.stockMovement.findMany.mockResolvedValue([{
            id: 'movement-1', quantity: decimal(2), previousStock: decimal(10), newStock: decimal(8),
        }]);
        const data = await getWorkOrderMaterials(db, workOrderId, actor);
        expect(data.workOrder).toEqual(expect.objectContaining({ id: workOrderId, facilityId }));
        expect(data.lines[0]).toEqual(expect.objectContaining({ issuedQuantity: '2', returnedQuantity: '0' }));
        expect(data.movements[0]).toEqual(expect.objectContaining({ quantity: '2', previousStock: '10', newStock: '8' }));
        expect(db.workOrderMaterialLine.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { workOrderId } }));
        expect(db.stockMovement.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { workOrderId } }));
    });

    it('hides who performed each stock movement from REQUESTER but not from other roles', async () => {
        db.workOrderMaterialLine.findMany = vi.fn().mockResolvedValue([]);
        db.stockMovement.findMany.mockResolvedValue([{
            id: 'movement-1', quantity: decimal(2), previousStock: decimal(10), newStock: decimal(8),
            performedById: 'tech-7', performedByNameSnapshot: 'Ada Tech', performedBy: { id: 'tech-7', name: 'Ada Tech' },
        }]);

        const requester = await getWorkOrderMaterials(db, workOrderId, { ...actor, id: 'req-1', role: UserRole.REQUESTER });
        const viewer = await getWorkOrderMaterials(db, workOrderId, { ...actor, id: 'view-1', role: UserRole.VIEWER });

        expect(JSON.stringify(requester)).not.toMatch(/Ada Tech|tech-7|performedBy/);
        expect(requester.movements[0]).toEqual(expect.objectContaining({ quantity: '2', newStock: '8' }));
        expect(viewer.movements[0]).toEqual(expect.objectContaining({ performedById: 'tech-7', performedByNameSnapshot: 'Ada Tech' }));
    });

    it('projects persisted BOM application state so a reload cannot offer a duplicate action', async () => {
        db.workOrderMaterialLine.findMany = vi.fn().mockResolvedValue([]);
        db.inventoryCommand.findFirst.mockResolvedValueOnce({ completedAt: new Date('2026-07-15T08:00:00.000Z') });
        const data = await getWorkOrderMaterials(db, workOrderId, actor);
        expect(data.bomApplied).toBe(true);
        expect(data.bomAppliedAt).toBe('2026-07-15T08:00:00.000Z');
        expect(db.inventoryCommand.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ workOrderId, workOrderFacilityId: facilityId, kind: InventoryCommandKind.WORK_ORDER_CONSUME }),
        }));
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

    it('rejects malformed commands, duplicate lines, unsafe keys, and unauthorized roles', async () => {
        await expect(consumeWorkOrderMaterials(db, workOrderId, {}, actor)).rejects.toMatchObject({ code: 'INVALID_MATERIAL_COMMAND' });
        await expect(consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(1), expectedVersion: 1 }], idempotencyKey: 'short',
        }, actor)).rejects.toMatchObject({ code: 'INVALID_MATERIAL_COMMAND' });
        await expect(consumeWorkOrderMaterials(db, workOrderId, {
            items: [
                { inventoryItemId: itemId, quantity: quantity(1), expectedVersion: 1 },
                { inventoryItemId: itemId, quantity: quantity(1), expectedVersion: 1 },
            ], idempotencyKey: 'consume-duplicate',
        }, actor)).rejects.toMatchObject({ code: 'INVALID_MATERIAL_COMMAND' });
        await expect(consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(1), expectedVersion: 1 }], idempotencyKey: 'consume-viewer',
        }, { ...actor, role: UserRole.VIEWER })).rejects.toMatchObject({ code: 'MATERIAL_MUTATION_FORBIDDEN' });

        db.workOrder.findFirst.mockResolvedValueOnce({
            id: workOrderId, companyId: actor.companyId, facilityId, status: WorkOrderStatus.COMPLETED, assignedToId: actor.id, title: 'Engine service',
        });
        await expect(consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(1), expectedVersion: 1 }], idempotencyKey: 'consume-complete',
        }, actor)).rejects.toMatchObject({ code: 'WORK_ORDER_NOT_MATERIAL_READY' });
    });

    it('fails closed for missing facility scope and idempotency key reuse', async () => {
        db.workOrder.findFirst.mockResolvedValueOnce({ id: workOrderId, companyId: actor.companyId, facilityId: null, status: WorkOrderStatus.OPEN, assignedToId: actor.id, title: 'No facility' });
        await expect(getWorkOrderMaterials(db, workOrderId, actor)).rejects.toMatchObject({ code: 'WORK_ORDER_FACILITY_REQUIRED' });

        db.workOrder.findFirst.mockResolvedValueOnce({ id: workOrderId, companyId: 'other-company', facilityId, status: WorkOrderStatus.OPEN, assignedToId: actor.id, title: 'Foreign' });
        await expect(getWorkOrderMaterials(db, workOrderId, actor)).rejects.toMatchObject({ code: 'WORK_ORDER_FORBIDDEN' });

        db.inventoryCommand.findFirst.mockResolvedValueOnce({ id: 'old-command', actorId: 'other-tech', kind: InventoryCommandKind.WORK_ORDER_CONSUME, payloadHash: 'other', status: InventoryCommandStatus.COMPLETED, result: {} });
        await expect(consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(1), expectedVersion: 1 }], idempotencyKey: 'consume-reuse',
        }, actor)).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    });

    it('accepts a versioned, audited return on a cancelled work order', async () => {
        db.workOrder.findFirst.mockResolvedValue({ id: workOrderId, companyId: actor.companyId, facilityId, status: WorkOrderStatus.CANCELLED, assignedToId: actor.id, title: 'Cancelled' });
        db.workOrderMaterialLine.findFirst.mockResolvedValue({
            id: 'line-1', companyId: actor.companyId, workOrderId, inventoryItemId: itemId,
            issuedQuantity: decimal(2), returnedQuantity: decimal(0), version: 1,
        });

        const result = await returnWorkOrderMaterial(db, workOrderId, {
            inventoryItemId: itemId, quantity: quantity(1), lineExpectedVersion: 1, inventoryExpectedVersion: 1,
            idempotencyKey: 'return-after-cancel', reason: 'Not fitted',
        }, actor);

        expect(result).toEqual(expect.objectContaining({ kind: 'WORK_ORDER_RETURN', replayed: false }));
        expect(db.stockMovement.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ type: 'IN', source: 'WORK_ORDER_RETURN', inventoryCommandId: 'command-1' }),
        }));
    });

    it('still refuses to consume on a cancelled work order', async () => {
        db.workOrder.findFirst.mockResolvedValue({ id: workOrderId, companyId: actor.companyId, facilityId, status: WorkOrderStatus.CANCELLED, assignedToId: actor.id, title: 'Cancelled' });
        await expect(consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(1), expectedVersion: 1 }], idempotencyKey: 'consume-cancelled',
        }, actor)).rejects.toMatchObject({ status: 409, code: 'WORK_ORDER_NOT_MATERIAL_READY' });
    });

    it('maps return line and CAS conflicts before stock mutation', async () => {
        await expect(returnWorkOrderMaterial(db, workOrderId, {
            inventoryItemId: itemId, quantity: quantity(1), lineExpectedVersion: 1, inventoryExpectedVersion: 1,
            idempotencyKey: 'return-missing', reason: 'Return',
        }, actor)).rejects.toMatchObject({ code: 'MATERIAL_LINE_NOT_FOUND' });

        db.workOrderMaterialLine.findFirst.mockResolvedValue({ id: 'line-1', companyId: actor.companyId, workOrderId, inventoryItemId: itemId, issuedQuantity: decimal(2), returnedQuantity: decimal(0), version: 2 });
        await expect(returnWorkOrderMaterial(db, workOrderId, {
            inventoryItemId: itemId, quantity: quantity(1), lineExpectedVersion: 1, inventoryExpectedVersion: 1,
            idempotencyKey: 'return-version', reason: 'Return',
        }, actor)).rejects.toMatchObject({ code: 'MATERIAL_LINE_VERSION_CONFLICT' });
    });

    it('handles missing inventory, existing material lines, and low-stock notifications', async () => {
        db.inventoryItem.findFirst.mockResolvedValueOnce(null);
        await expect(consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(1), expectedVersion: 1 }], idempotencyKey: 'consume-missing',
        }, actor)).rejects.toMatchObject({ code: 'INVENTORY_ITEM_NOT_FOUND' });

        db.inventoryItem.findFirst.mockResolvedValue({
            id: itemId, name: 'Spark plug', partNumber: 'SP-1', unit: 'adet',
            currentStock: decimal(3), minimumStock: decimal(2), version: 1, facilityId,
        });
        db.workOrderMaterialLine.findFirst.mockResolvedValue({ id: 'line-1', issuedQuantity: decimal(1), returnedQuantity: decimal(0), version: 1 });
        db.workOrderMaterialLine.updateMany.mockResolvedValue({ count: 1 });
        db.workOrderMaterialLine.findFirst.mockResolvedValueOnce({ id: 'line-1', issuedQuantity: decimal(1), returnedQuantity: decimal(0), version: 1 });
        db.user.findMany.mockResolvedValue([{ id: 'admin-1' }]);
        const result = await consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(2), expectedVersion: 1 }], idempotencyKey: 'consume-low-stock', reason: 'Service',
        }, actor);
        expect(result).toEqual(expect.objectContaining({ kind: 'WORK_ORDER_CONSUME' }));
        expect(db.notification.createMany).toHaveBeenCalled();
    });

    it('rejects malformed decimal, version, reason, and unsupported-field inputs', async () => {
        await expect(consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: 'not-a-decimal' as any, expectedVersion: 1 }],
            idempotencyKey: 'consume-invalid-quantity',
        }, actor)).rejects.toMatchObject({ code: 'INVALID_MATERIAL_COMMAND' });

        await expect(consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(1), expectedVersion: 0 }],
            idempotencyKey: 'consume-invalid-version',
        }, actor)).rejects.toMatchObject({ code: 'INVALID_MATERIAL_COMMAND' });

        await expect(returnWorkOrderMaterial(db, workOrderId, {
            inventoryItemId: itemId, quantity: quantity(1), lineExpectedVersion: 1,
            inventoryExpectedVersion: 1, idempotencyKey: 'return-no-reason', reason: '',
        }, actor)).rejects.toMatchObject({ code: 'INVALID_MATERIAL_COMMAND' });

        await expect(applyBomToWorkOrder(db, workOrderId, {
            idempotencyKey: 'apply-unsupported', unexpected: true,
        } as any, actor)).rejects.toMatchObject({ code: 'INVALID_MATERIAL_COMMAND' });

        await expect(consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(1), expectedVersion: 1 }],
            idempotencyKey: 42,
        } as any, actor)).rejects.toMatchObject({ code: 'INVALID_MATERIAL_COMMAND' });

        await expect(returnWorkOrderMaterial(db, workOrderId, {
            inventoryItemId: itemId, quantity: quantity(1), lineExpectedVersion: 1,
            inventoryExpectedVersion: 1, idempotencyKey: 'return-invalid-reason', reason: 123,
        } as any, actor)).rejects.toMatchObject({ code: 'INVALID_MATERIAL_COMMAND' });

        await expect(applyBomToWorkOrder(db, workOrderId, null as any, actor))
            .rejects.toMatchObject({ code: 'INVALID_MATERIAL_COMMAND' });
    });

    it('fails closed when the work order has no active BOM parent or BOM rows', async () => {
        db.workOrder.findFirst.mockResolvedValueOnce({
            id: workOrderId, companyId: actor.companyId, facilityId,
            status: WorkOrderStatus.IN_PROGRESS, assignedToId: actor.id, title: 'Engine service', partId: null,
        });
        await expect(applyBomToWorkOrder(db, workOrderId, {
            idempotencyKey: 'apply-no-part-001',
        }, actor)).rejects.toMatchObject({ status: 422, code: 'WORK_ORDER_PART_REQUIRED' });

        db.workOrder.findFirst.mockResolvedValueOnce({
            id: workOrderId, companyId: actor.companyId, facilityId,
            status: WorkOrderStatus.IN_PROGRESS, assignedToId: actor.id, title: 'Engine service', partId: 'part-1',
        });
        db.billOfMaterial.findMany.mockResolvedValueOnce([]);
        await expect(applyBomToWorkOrder(db, workOrderId, {
            idempotencyKey: 'apply-no-bom-001',
        }, actor)).rejects.toMatchObject({ status: 422, code: 'BOM_NOT_DEFINED' });
    });

    it('fails closed for a deleted or cross-facility active BOM parent', async () => {
        db.part.findFirst.mockResolvedValueOnce(null);
        await expect(applyBomToWorkOrder(db, workOrderId, {
            idempotencyKey: 'apply-parent-missing-001',
        }, actor)).rejects.toMatchObject({ status: 404, code: 'BOM_PARENT_NOT_FOUND' });

        db.part.findFirst.mockResolvedValueOnce({ id: 'part-1', system: { facilityId: 'foreign-facility' } });
        await expect(applyBomToWorkOrder(db, workOrderId, {
            idempotencyKey: 'apply-parent-foreign-001',
        }, actor)).rejects.toMatchObject({ status: 404, code: 'BOM_PARENT_NOT_FOUND' });
    });

    it('rejects non-object command bodies and malformed item identifiers before any database write', async () => {
        await expect(consumeWorkOrderMaterials(db, workOrderId, null, actor))
            .rejects.toMatchObject({ code: 'INVALID_MATERIAL_COMMAND' });
        await expect(returnWorkOrderMaterial(db, workOrderId, [], actor))
            .rejects.toMatchObject({ code: 'INVALID_MATERIAL_COMMAND' });
        await expect(applyBomToWorkOrder(db, workOrderId, [], actor))
            .rejects.toMatchObject({ code: 'INVALID_MATERIAL_COMMAND' });
        await expect(consumeWorkOrderMaterials(db, workOrderId, {
            items: [null], idempotencyKey: 'consume-null-item',
        }, actor)).rejects.toMatchObject({ code: 'INVALID_MATERIAL_COMMAND' });
        await expect(consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: 42, quantity: quantity(1), expectedVersion: 1 }], idempotencyKey: 'consume-bad-item-id',
        }, actor)).rejects.toMatchObject({ code: 'INVALID_MATERIAL_COMMAND' });
        await expect(returnWorkOrderMaterial(db, workOrderId, {
            inventoryItemId: 42, quantity: quantity(1), lineExpectedVersion: 1,
            inventoryExpectedVersion: 1, idempotencyKey: 'return-bad-item-id', reason: 'Return',
        }, actor)).rejects.toMatchObject({ code: 'INVALID_MATERIAL_COMMAND' });
        await expect(applyBomToWorkOrder(db, workOrderId, {
            idempotencyKey: 'apply-bad-reason', reason: 42,
        } as any, actor)).rejects.toMatchObject({ code: 'INVALID_MATERIAL_COMMAND' });
    });

    it('locks and revalidates the live work-order actor and facility scope', async () => {
        db.$queryRaw = vi.fn().mockResolvedValue([]);
        db.user.findFirst = vi.fn().mockResolvedValue({ id: actor.id, role: actor.role });
        const result = await consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(1), expectedVersion: 1 }],
            idempotencyKey: 'consume-live-locks',
        }, actor);
        expect(result).toEqual(expect.objectContaining({ kind: InventoryCommandKind.WORK_ORDER_CONSUME }));
        expect(db.$queryRaw).toHaveBeenCalledTimes(8);
        expect(db.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: actor.id, companyId: actor.companyId, isActive: true }),
        }));
    });

    it('replays only a complete, integrity-valid material command', async () => {
        const first = await consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(1), expectedVersion: 1 }],
            idempotencyKey: 'consume-integrity-check',
        }, actor);
        const payloadHash = db.inventoryCommand.create.mock.calls[0][0].data.payloadHash;
        db.inventoryCommand.findFirst.mockResolvedValue({
            id: 'command-1', actorId: actor.id, kind: InventoryCommandKind.WORK_ORDER_CONSUME,
            payloadHash, status: InventoryCommandStatus.PENDING, result: null,
            workOrderId, workOrderFacilityId: facilityId,
        });
        await expect(consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(1), expectedVersion: 1 }],
            idempotencyKey: 'consume-integrity-check',
        }, actor)).rejects.toMatchObject({ code: 'MATERIAL_COMMAND_IN_PROGRESS' });

        db.inventoryCommand.findFirst.mockResolvedValue({
            id: 'command-1', actorId: actor.id, kind: InventoryCommandKind.WORK_ORDER_CONSUME,
            payloadHash, status: InventoryCommandStatus.COMPLETED, result: { ...first, commandId: 'wrong-command' },
            workOrderId, workOrderFacilityId: facilityId,
        });
        await expect(consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(1), expectedVersion: 1 }],
            idempotencyKey: 'consume-integrity-check',
        }, actor)).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    });

    it('maps a line-create P2002 race to a deterministic material-line conflict', async () => {
        db.workOrderMaterialLine.create.mockRejectedValueOnce({ code: 'P2002' });
        await expect(consumeWorkOrderMaterials(db, workOrderId, {
            items: [{ inventoryItemId: itemId, quantity: quantity(1), expectedVersion: 1 }],
            idempotencyKey: 'consume-line-race',
        }, actor)).rejects.toMatchObject({ code: 'MATERIAL_LINE_CONFLICT' });
    });

    it('replays a return command after a duplicate-key race without another movement', async () => {
        db.workOrderMaterialLine.findFirst.mockResolvedValue({
            id: 'line-1', companyId: actor.companyId, workOrderId, inventoryItemId: itemId,
            issuedQuantity: decimal(2), returnedQuantity: decimal(0), version: 1,
        });
        const seed = await returnWorkOrderMaterial(db, workOrderId, {
            inventoryItemId: itemId, quantity: quantity(1), lineExpectedVersion: 1,
            inventoryExpectedVersion: 1, idempotencyKey: 'return-p2002-winner', reason: 'Return',
        }, actor);
        const payloadHash = db.inventoryCommand.create.mock.calls[0][0].data.payloadHash;
        let lookups = 0;
        db.inventoryCommand.findFirst.mockImplementation(({ where }: any) => {
            if (where?.idempotencyKey !== 'return-p2002-winner') return null;
            lookups += 1;
            if (lookups === 1) return null;
            return {
                id: 'winner-return', actorId: actor.id, kind: InventoryCommandKind.WORK_ORDER_RETURN,
                payloadHash, status: InventoryCommandStatus.COMPLETED,
                result: { ...seed, commandId: 'winner-return' }, workOrderId, workOrderFacilityId: facilityId,
            };
        });
        db.$transaction
            .mockImplementationOnce(async (fn: (tx: any) => unknown) => fn(db))
            .mockRejectedValueOnce({ code: 'P2002' })
            .mockImplementationOnce(async (fn: (tx: any) => unknown) => fn(db));
        const replay = await returnWorkOrderMaterial(db, workOrderId, {
            inventoryItemId: itemId, quantity: quantity(1), lineExpectedVersion: 1,
            inventoryExpectedVersion: 1, idempotencyKey: 'return-p2002-winner', reason: 'Return',
        }, actor);
        expect(replay).toEqual(expect.objectContaining({ replayed: true, commandId: 'winner-return' }));
        expect(db.stockMovement.create).toHaveBeenCalledTimes(1);
    });
});
